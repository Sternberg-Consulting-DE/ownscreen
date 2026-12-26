// Sign in to the user's own ChatGPT or Claude plan through its installed CLI.
// The CLI keeps the tokens. Sign-in addresses, callbacks and CLI output stay here.
use super::*;
use serde::Serialize;
use serde_json::json;
use std::sync::Mutex;
use tauri::State;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader},
    task::AbortHandle,
};

const UNFINISHED: &str = "Sign-in was not finished. Try again.";
const LIMIT: Duration = Duration::from_secs(300);

#[derive(Default)]
pub struct Logins {
    codex: Mutex<Option<AbortHandle>>,
    claude: Mutex<Option<AbortHandle>>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Plan {
    Ready,
    SignedOut,
    OtherBilling,
    Missing,
}

fn plan(installed: bool, provider: Provider, account: Result<String, String>) -> Plan {
    match account {
        _ if !installed => Plan::Missing,
        Err(_) => Plan::SignedOut,
        Ok(name) if subscription(provider, &name).is_ok() => Plan::Ready,
        Ok(_) => Plan::OtherBilling,
    }
}

/// Whether each plan can be used right now. Nothing is sent to a provider.
#[tauri::command]
pub async fn assistant_plans(window: WebviewWindow) -> Result<Value, String> {
    check(&window)?;
    crate::local_ai::allow_online(&window)?;
    let state = |provider: Provider| async move {
        plan(provider.tool().is_ok(), provider, provider.status().await)
    };
    let codex = tokio::spawn(state(Provider::Codex));
    let claude = state(Provider::Claude).await;
    Ok(json!({ "codex": codex.await.map_err(|e| e.to_string())?, "claude": claude }))
}

fn openai_url(value: &str) -> bool {
    tauri::Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("auth.openai.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

// The documented app-server protocol returns the sign-in page and reports the result.
async fn codex(
    mut input: impl tokio::io::AsyncWrite + Unpin,
    output: impl AsyncRead + Unpin,
    open: fn(&str) -> bool,
) -> Result<(), String> {
    let mut lines = BufReader::new(output.take(1024 * 1024)).lines();
    let mut send = async |message: Value| {
        input
            .write_all(format!("{message}\n").as_bytes())
            .await
            .map_err(|_| UNFINISHED)
    };
    send(json!({"id":1,"method":"initialize","params":{"clientInfo":
        {"name":"ownscreen","version":env!("CARGO_PKG_VERSION")}}}))
    .await?;
    while let Some(line) = lines.next_line().await.map_err(|_| UNFINISHED)? {
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if event["id"] == 1 {
            send(json!({"method":"initialized"})).await?;
            send(json!({"id":2,"method":"account/login/start","params":{"type":"chatgpt"}}))
                .await?;
        } else if event["id"] == 2 {
            let page = event["result"]["authUrl"]
                .as_str()
                .filter(|url| openai_url(url))
                .ok_or("Update Codex and try again.")?
                .to_owned();
            if !tauri::async_runtime::spawn_blocking(move || open(&page))
                .await
                .unwrap_or(false)
            {
                return Err("Cannot open the sign-in page.".into());
            }
        } else if event["method"] == "account/login/completed" {
            return if event["params"]["success"] == true {
                Ok(())
            } else {
                Err(UNFINISHED.into())
            };
        }
    }
    Err(UNFINISHED.into())
}

async fn sign_in(provider: Provider) -> Result<(), String> {
    let mut cmd = provider.tool()?;
    let dir = tempfile::tempdir().map_err(|_| "Temporary folder unavailable")?;
    cmd.current_dir(dir.path())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    match provider {
        Provider::Codex => {
            let mut child = cmd
                .args(["app-server", "--listen", "stdio://"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .map_err(|_| UNFINISHED)?;
            let input = child.stdin.take().ok_or(UNFINISHED)?;
            let output = child.stdout.take().ok_or(UNFINISHED)?;
            let result = codex(input, output, crate::meetings::open_verified_url).await;
            let _ = child.kill().await;
            result
        }
        // Claude Code opens its own sign-in page and waits for the answer.
        Provider::Claude => cmd
            .args(["auth", "login", "--claudeai"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .status()
            .await
            .ok()
            .filter(|status| status.success())
            .map(|_| ())
            .ok_or_else(|| UNFINISHED.into()),
    }
}

#[tauri::command]
pub async fn assistant_login(
    window: WebviewWindow,
    state: State<'_, Logins>,
    provider: Provider,
    cancel: bool,
) -> Result<(), String> {
    check(&window)?;
    let slot = match provider {
        Provider::Codex => &state.codex,
        Provider::Claude => &state.claude,
    };
    if !cancel {
        crate::local_ai::allow_online(&window)?;
    }
    let task = {
        let mut pending = slot.lock().map_err(|_| UNFINISHED)?;
        if let Some(old) = pending.take() {
            old.abort();
        }
        if cancel {
            return Ok(());
        }
        let task = tokio::spawn(async move {
            timeout(LIMIT, sign_in(provider))
                .await
                .map_err(|_| "Sign-in timed out. Try again.")??;
            subscription(provider, &provider.status().await?)
        });
        *pending = Some(task.abort_handle());
        task
    };
    task.await.map_err(|_| "Sign-in cancelled.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait<T>(work: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(work)
    }

    #[test]
    fn plans_are_told_apart_from_missing_tools_and_paid_api_access() {
        let state = |installed, account| plan(installed, Provider::Codex, account);
        assert_eq!(state(true, Ok("ChatGPT".into())), Plan::Ready);
        assert_eq!(state(true, Err("No login".into())), Plan::SignedOut);
        assert_eq!(state(false, Err("Install".into())), Plan::Missing);
        assert_eq!(
            state(true, Ok("Codex • other billing".into())),
            Plan::OtherBilling
        );
        assert_eq!(serde_json::to_value(Plan::SignedOut).unwrap(), "signed-out");
    }

    #[test]
    fn only_the_openai_sign_in_page_is_opened() {
        assert!(openai_url(
            "https://auth.openai.com/oauth/authorize?state=x"
        ));
        for bad in [
            "http://auth.openai.com/",
            "https://auth.openai.com.example.org/",
            "https://user@auth.openai.com/",
            "https://auth.openai.com:8443/",
            "file:///etc/hosts",
        ] {
            assert!(!openai_url(bad));
        }
    }

    #[test]
    fn a_sign_in_ends_with_the_result_the_client_reports() {
        let answers = |success: bool, url: &str| {
            format!(
                "{}\nnoise\n{}\n{}\n",
                json!({"id":1,"result":{}}),
                json!({"id":2,"result":{"authUrl":url}}),
                json!({"method":"account/login/completed","params":{"success":success}})
            )
        };
        let page = "https://auth.openai.com/oauth/authorize";
        let mut sent = Vec::new();
        wait(codex(&mut sent, answers(true, page).as_bytes(), |url| {
            url.starts_with("https://auth.openai.com/")
        }))
        .unwrap();
        assert!(String::from_utf8(sent)
            .unwrap()
            .contains("account/login/start"));
        let run = |text: String| wait(codex(Vec::new(), text.as_bytes(), |_| true));
        assert!(run(answers(false, page)).is_err());
        assert!(run(answers(true, "https://example.org/")).is_err());
        assert!(run(String::new()).is_err());
        assert!(wait(codex(Vec::new(), answers(true, page).as_bytes(), |_| false)).is_err());
    }
}
