// Invoke the provider clients only after a click. Keep tokens, callback URLs
// and client diagnostics out of the webview and logs.
use super::{agenda::Source, check};
use std::{process::Stdio, sync::Mutex, time::Duration};
use tauri::{State, WebviewWindow};
use tokio::{process::Command, task::AbortHandle};

#[derive(Default)]
pub struct Logins {
    google: Mutex<Option<AbortHandle>>,
    outlook: Mutex<Option<AbortHandle>>,
}

#[tauri::command]
pub async fn calendar_accounts(window: WebviewWindow) -> Result<(), String> {
    check(&window, "main")?;
    #[cfg(target_os = "macos")]
    if Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension")
        .status()
        .await
        .is_ok_and(|status| status.success())
    {
        return Ok(());
    }
    Err("Open Internet Accounts in System Settings and enable Calendars.".into())
}

const GRAPH_LOGIN: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Import-Module Microsoft.Graph.Authentication
Connect-MgGraph -Scopes 'Calendars.Read' -ContextScope CurrentUser -NoWelcome | Out-Null
$context = Get-MgContext
if (!$context.Account -or $context.Scopes -notcontains 'Calendars.Read') {exit 2}
[Console]::Write($context.Account)
"#;
const SCOPE: &str = "https://www.googleapis.com/auth/calendar.readonly";

fn address(source: Source, bytes: &[u8]) -> Result<String, String> {
    let email = match source {
        Source::Google => serde_json::from_slice::<serde_json::Value>(bytes)
            .ok()
            .and_then(|v| v["account"].as_str().map(str::to_owned)),
        Source::Outlook => std::str::from_utf8(bytes).ok().map(|s| s.trim().to_owned()),
    };
    email.filter(|s| valid_address(s)).ok_or_else(|| {
        "Cannot identify the signed-in calendar. Check the account and calendar permissions.".into()
    })
}

pub(super) fn valid_address(s: &str) -> bool {
    s.len() <= 254
        && s.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && !domain.is_empty() && !domain.contains('@')
        })
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".+@_-".contains(&c))
}

async fn execute(mut cmd: Command, seconds: u64) -> Result<Vec<u8>, String> {
    let result = tokio::time::timeout(
        Duration::from_secs(seconds),
        cmd.kill_on_drop(true)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| "Sign-in timed out. Try again.")?
    .map_err(|_| "Cannot start the calendar client.")?;
    if !result.status.success() {
        return Err(
            "Sign-in cancelled or unavailable. Check the calendar client and read access.".into(),
        );
    }
    Ok(result.stdout)
}

fn google_url(line: &str) -> bool {
    let Ok(url) = tauri::Url::parse(line) else {
        return false;
    };
    if url.scheme() != "https"
        || url.host_str() != Some("accounts.google.com")
        || !matches!(url.path(), "/o/oauth2/auth" | "/o/oauth2/v2/auth")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let mut readonly = false;
    let mut loopback = false;
    for (key, value) in url.query_pairs() {
        match key.as_ref() {
            "scope" if !readonly => {
                for scope in value.split_whitespace() {
                    match scope {
                        SCOPE => readonly = true,
                        "openid" | "email" | "https://www.googleapis.com/auth/userinfo.email" => (),
                        _ => return false,
                    }
                }
            }
            "redirect_uri" if !loopback => {
                let Ok(callback) = tauri::Url::parse(&value) else {
                    return false;
                };
                loopback = callback.scheme() == "http"
                    && matches!(
                        callback.host_str(),
                        Some("localhost" | "127.0.0.1" | "[::1]")
                    )
                    && callback.port().is_some()
                    && callback.username().is_empty()
                    && callback.password().is_none();
                if !loopback {
                    return false;
                }
            }
            "scope" | "redirect_uri" => return false,
            _ => (),
        }
    }
    readonly && loopback
}

async fn google_login(mut cmd: Command, open: fn(&str) -> bool) -> Result<Vec<u8>, String> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let failed = "Google sign-in did not finish. Check gws OAuth setup and calendar access.";
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| failed)?;
    let mut lines = BufReader::new(child.stderr.take().ok_or(failed)?).lines();
    let mut opened = false;
    while let Some(line) = lines.next_line().await.map_err(|_| failed)? {
        let line = line.trim();
        if !opened && line.starts_with("https://") {
            if !google_url(line) {
                return Err("Unexpected Google sign-in URL or permissions.".into());
            }
            let target = line.to_owned();
            opened = tauri::async_runtime::spawn_blocking(move || open(&target))
                .await
                .unwrap_or(false);
            if !opened {
                return Err("Cannot open the Google sign-in page.".into());
            }
        }
    }
    let output = child.wait_with_output().await.map_err(|_| failed)?;
    if !output.status.success() {
        return Err(failed.into());
    }
    Ok(output.stdout)
}

async fn login(source: Source) -> Result<String, String> {
    use crate::assistant::program;
    let output = match source {
        Source::Outlook => {
            let mut cmd = program("pwsh")?;
            cmd.args(["-NoProfile", "-NonInteractive", "-Command", GRAPH_LOGIN]);
            execute(cmd, 180).await?
        }
        Source::Google => {
            let mut cmd = program("gws")?;
            cmd.args(["auth", "login", "--scopes", SCOPE]);
            tokio::time::timeout(
                Duration::from_secs(180),
                google_login(cmd, super::open_verified_url),
            )
            .await
            .map_err(|_| "Google sign-in timed out. Try again.")??
        }
    };
    address(source, &output)
}

#[tauri::command]
pub async fn calendar_login(
    window: WebviewWindow,
    state: State<'_, Logins>,
    source: Source,
    cancel: bool,
) -> Result<String, String> {
    check(&window, "main")?;
    let slot = match source {
        Source::Google => &state.google,
        Source::Outlook => &state.outlook,
    };
    let handle = {
        let mut pending = slot.lock().map_err(|e| e.to_string())?;
        if let Some(old) = pending.take() {
            old.abort();
        }
        if cancel {
            return Ok(String::new());
        }
        let handle = tokio::spawn(login(source));
        *pending = Some(handle.abort_handle());
        handle
    };
    handle.await.map_err(|_| "Sign-in cancelled.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn google_client_opens_the_prompt_and_returns_only_the_selected_address() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut client=Command::new("node");
            client.args(["-e",r#"
                console.error('Open this URL in your browser to authenticate:');
                console.error('  https://accounts.google.com/o/oauth2/auth?scope=https://www.googleapis.com/auth/calendar.readonly%20openid&redirect_uri=http://localhost:6543');
                console.log(JSON.stringify({account:'demo@example.org',credentials_file:'private'}));
            "#]);
            let answer=google_login(client, |url|url.starts_with("https://accounts.google.com/")).await.unwrap();
            assert_eq!(address(Source::Google,&answer).unwrap(),"demo@example.org");
            let mut denied=Command::new("node");
            denied.args(["-e","console.error('https://example.org/private');"]);
            let error=google_login(denied, |_|panic!("Unexpected browser launch")).await.unwrap_err();
            assert!(!error.contains("private"));
        });
    }

    #[test]
    fn google_login_opens_only_calendar_read_with_local_callback() {
        let url=format!("https://accounts.google.com/o/oauth2/auth?scope={SCOPE}%20openid%20https://www.googleapis.com/auth/userinfo.email&redirect_uri=http%3A%2F%2Flocalhost%3A43210");
        assert!(google_url(&url));
        for bad in [
            url.replace("localhost", "example.org"),
            url.replace("accounts.google.com", "accounts.google.com.example.org"),
            url.replace(".readonly", ""),
            format!("{url}&scope=email"),
            format!("{url}&redirect_uri=http://localhost:8888"),
            url.replace("openid", "drive"),
        ] {
            assert!(!google_url(&bad));
        }
    }

    #[test]
    fn return_only_a_single_calendar_email() {
        assert_eq!(
            address(
                Source::Google,
                br#"{"account":"test+demo@example.org","summary":"private"}"#
            )
            .unwrap(),
            "test+demo@example.org"
        );
        assert_eq!(
            address(Source::Outlook, b" demo@example.org\r\n").unwrap(),
            "demo@example.org"
        );
        for invalid in ["@host", "demo@", "a@b@c", "note\na@b", "token", "<a@b>"] {
            assert!(address(Source::Outlook, invalid.as_bytes()).is_err());
        }
        assert!(address(Source::Google, br#"{"error":"private"}"#).is_err());
        assert!(GRAPH_LOGIN.contains("-Scopes 'Calendars.Read'"));
        assert!(SCOPE.ends_with("/calendar.readonly"));
    }
}
