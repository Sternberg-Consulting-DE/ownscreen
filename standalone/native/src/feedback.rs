// Feedback is handed to the user's mail app. No service receives a request here.
use tauri::WebviewWindow;

#[tauri::command]
pub fn feedback_info(window: WebviewWindow) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    Ok(format!(
        "OwnScreen Desktop {} · {} · {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    ))
}

fn draft(text: &str) -> Result<String, String> {
    if text.trim().is_empty()
        || text.len() > 4000
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err("Check the message or copy it manually.".into());
    }
    let mut url = tauri::Url::parse(&["mailto:feedback", "sternberg-consulting.com"].join("@"))
        .map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("subject", "OwnScreen Desktop feedback")
        .append_pair("body", &text.replace("\r\n", "\n").replace('\n', "\r\n"));
    let value = url.as_str().replace('+', "%20");
    if value.len() > 1900 {
        return Err("Message too long for a mail link. Copy the report instead.".into());
    }
    Ok(value)
}

#[tauri::command]
pub async fn feedback_draft(window: WebviewWindow, text: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    open_draft(draft(&text)?).await
}

pub(crate) async fn open_draft(url: String) -> Result<(), String> {
    if !url.starts_with("mailto:") || url.len() > 1900 || url.chars().any(char::is_control) {
        return Err("Cannot open this draft. Copy the link manually.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(not(target_os = "windows"))]
        let opened = std::process::Command::new(if cfg!(target_os = "macos") {
            "/usr/bin/open"
        } else {
            "xdg-open"
        })
        .arg(url)
        .status()
        .is_ok_and(|s| s.success());
        #[cfg(target_os = "windows")]
        let opened = {
            use windows::{
                core::HSTRING,
                Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
            };
            // SAFETY: validated mail recipient and encoded body, no command shell.
            let result = unsafe {
                ShellExecuteW(
                    None,
                    &HSTRING::from("open"),
                    &HSTRING::from(url.as_str()),
                    None,
                    None,
                    SW_SHOWNORMAL,
                )
            };
            result.0 as isize > 32
        };
        if opened {
            Ok(())
        } else {
            Err("Cannot open mail. Copy the text instead.".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[test]
fn draft_has_fixed_recipient_and_only_one_body() {
    let value = draft("Grüße + &bcc=other\n?subject=again #").unwrap();
    assert!(value.ends_with("Gr%C3%BC%C3%9Fe%20%2B%20%26bcc%3Dother%0D%0A%3Fsubject%3Dagain%20%23"));
    let url = tauri::Url::parse(&value).unwrap();
    assert_eq!(
        url.path(),
        ["feedback", "sternberg-consulting.com"].join("@")
    );
    assert_eq!(url.query_pairs().count(), 2);
    for invalid in [" ", "x\0", &"ü".repeat(600)] {
        assert!(draft(invalid).is_err());
    }
}
