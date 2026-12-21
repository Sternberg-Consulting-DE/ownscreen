// Read only the public CLI protocol. Never forward account IDs, tokens or CLI logs.
use super::*;
use serde_json::json;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

const UNAVAILABLE: &str = "Usage unavailable. Open Codex and run /status.";
const LOGOUT_ERROR: &str = "Cannot confirm sign-out. Check the account in your CLI.";

fn snapshot(result: &Value) -> Result<Value, String> {
    let limits = &result["rateLimits"];
    let windows: Vec<_> = ["primary", "secondary"]
        .iter()
        .filter_map(|&name| {
            let window = &limits[name];
            let used = window["usedPercent"].as_u64().filter(|n| *n <= 100)?;
            let minutes = window["windowDurationMins"].as_u64().filter(|n| *n > 0);
            let reset = window["resetsAt"]
                .as_u64()
                .filter(|n| (1..253402300800).contains(n));
            Some(json!({"used":used,"minutes":minutes,"reset":reset}))
        })
        .collect();
    let allowed = result["ordinaryUsageAllowed"].as_bool();
    if windows.is_empty() && allowed.is_none() {
        return Err(UNAVAILABLE.into());
    }
    Ok(json!({"windows":windows,"allowed":allowed}))
}

async fn read_usage(mut cmd: Command) -> Result<Value, String> {
    let dir = tempfile::tempdir().map_err(|_| UNAVAILABLE)?;
    cmd.current_dir(dir.path())
        .args(["app-server", "--listen", "stdio://"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|_| UNAVAILABLE)?;
    let mut input = child.stdin.take().ok_or(UNAVAILABLE)?;
    let mut lines =
        BufReader::new(child.stdout.take().ok_or(UNAVAILABLE)?.take(1024 * 1024)).lines();
    const INIT: &[u8] = concat!(
        r#"{"id":1,"method":"initialize","params":{"clientInfo":{"name":"ownscreen","version":""#,
        env!("CARGO_PKG_VERSION"),
        r#""}}}"#,
        "\n"
    )
    .as_bytes();
    const READ: &[u8] = concat!(
        r#"{"method":"initialized"}"#,
        "\n",
        r#"{"id":2,"method":"account/rateLimits/read","params":{}}"#,
        "\n"
    )
    .as_bytes();
    let response = timeout(Duration::from_secs(15), async {
        input.write_all(INIT).await.map_err(|_| UNAVAILABLE)?;
        let mut expected = 1;
        while let Some(line) = lines.next_line().await.map_err(|_| UNAVAILABLE)? {
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if event["id"] != expected {
                continue;
            }
            if !event["result"].is_object() {
                return Err(UNAVAILABLE.to_string());
            }
            if expected == 2 {
                return snapshot(&event["result"]);
            }
            expected = 2;
            input.write_all(READ).await.map_err(|_| UNAVAILABLE)?;
        }
        Err(UNAVAILABLE.to_string())
    })
    .await;
    drop(input);
    if timeout(Duration::from_millis(400), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    response.map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub async fn codex_usage(window: WebviewWindow) -> Result<Value, String> {
    check(&window)?;
    crate::local_ai::allow_online(&window)?;
    let provider = Provider::Codex;
    subscription(provider, &provider.status().await?)?;
    crate::local_ai::allow_online(&window)?;
    read_usage(provider.tool()?).await
}

fn logout_args(provider: Provider, confirmed: bool) -> Result<&'static [&'static str], String> {
    if !confirmed {
        return Err("Confirm signing out of the shared CLI first.".into());
    }
    Ok(match provider {
        Provider::Codex => &["logout"],
        Provider::Claude => &["auth", "logout"],
    })
}
#[tauri::command]
pub async fn assistant_logout(
    window: WebviewWindow,
    provider: Provider,
    confirmed: bool,
) -> Result<(), String> {
    check(&window)?;
    let args = logout_args(provider, confirmed)?;
    crate::local_ai::allow_online(&window)?;
    subscription(provider, &provider.status().await?)?;
    crate::local_ai::allow_online(&window)?;
    let mut cmd = provider.tool()?;
    cmd.args(args);
    let output = run(cmd, "", 20).await.map_err(|_| LOGOUT_ERROR)?;
    if !output.status.success() {
        return Err(LOGOUT_ERROR.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_public_windows_and_explicit_permission() {
        let data = json!({"accountId":"private","ordinaryUsageAllowed":false,"rateLimits":{"primary":{"usedPercent":41,"windowDurationMins":300,"resetsAt":1800000000},"secondary":{"usedPercent":100},"credits":{"balance":"private"}}});
        assert_eq!(
            snapshot(&data).unwrap(),
            json!({"allowed":false,"windows":[{"used":41,"minutes":300,"reset":1800000000},{"used":100,"minutes":null,"reset":null}]})
        );
        assert!(snapshot(&json!({"rateLimits":{"primary":{"usedPercent":101}}})).is_err());
        assert_eq!(
            snapshot(&json!({"rateLimits":{"secondary":{"usedPercent":0}}})).unwrap()["allowed"],
            Value::Null
        );
        assert!(logout_args(Provider::Claude, false).is_err());
        assert!(logout_args(Provider::Codex, false).is_err());
        assert_eq!(
            logout_args(Provider::Claude, true).unwrap(),
            ["auth", "logout"]
        );
        assert_eq!(logout_args(Provider::Codex, true).unwrap(), ["logout"]);
    }
    #[test]
    fn installed_codex_usage_when_requested() {
        if std::env::var_os("OWNSCREEN_TEST_CODEX_USAGE").is_none() {
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let provider = Provider::Codex;
            subscription(provider, &provider.status().await.unwrap()).unwrap();
            let result = read_usage(provider.tool().unwrap()).await.unwrap();
            assert!(result["windows"].is_array());
        });
    }
    #[cfg(unix)]
    #[test]
    fn stdio_exchange_without_an_account() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut cmd = Command::new("/bin/sh");
            cmd.args([
                "-c",
                r#"read -r init
case "$init" in *initialize*) ;; *) exit 1;; esac
echo '{"id":1,"result":{}}'
read -r ready
read -r request
case "$request" in *account/rateLimits/read*) ;; *) exit 1;; esac
echo '{"method":"notice"}'
echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":9}}}}'"#,
            ]);
            assert_eq!(read_usage(cmd).await.unwrap()["windows"][0]["used"], 9);
            let mut fail = Command::new("/bin/sh");
            fail.args(["-c", "echo '{\"id\":1,\"error\":\"private\"}'"]);
            assert_eq!(read_usage(fail).await.unwrap_err(), UNAVAILABLE);
        });
    }
}
