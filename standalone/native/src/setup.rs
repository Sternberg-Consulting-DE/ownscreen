// What the setup guide shows and starts. Every request and install follows a click.
use crate::assistant::program;
use serde::{Deserialize, Serialize};
use std::{process::Stdio, time::Duration};
use tauri::{State, WebviewWindow};

/// Shown in place of a source list while macOS blocks screen recording.
pub const DENIED: &str = "declined TCC";

#[derive(Serialize)]
pub struct Status {
    /// None where the system has no such permission.
    screen: Option<bool>,
    microphone: Option<bool>,
    /// Whether missing tools can be installed with one click.
    installer: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission {
    Screen,
    Microphone,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Codex,
    Claude,
    Speech,
}
impl Tool {
    fn packages(self) -> &'static [&'static str] {
        match self {
            Self::Codex => &["--cask", "codex"],
            Self::Claude => &["--cask", "claude-code"],
            Self::Speech => &["ffmpeg", "whisper-cpp"],
        }
    }
    fn page(self) -> &'static str {
        match self {
            Self::Codex => "https://developers.openai.com/codex/cli",
            Self::Claude => "https://code.claude.com/docs/en/setup",
            Self::Speech => "https://github.com/ggml-org/whisper.cpp/releases",
        }
    }
}

fn check(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub mod mac {
    use super::Permission;
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};
    use std::sync::atomic::{AtomicBool, Ordering};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }
    static ASKED: AtomicBool = AtomicBool::new(false);

    pub fn screen() -> bool {
        // SAFETY: a query without arguments. It never shows a prompt.
        unsafe { CGPreflightScreenCaptureAccess() }
    }
    /// The list read at launch must not raise the system prompt before the guide
    /// has explained it. Every later request follows a click and may ask.
    pub fn blocked_at_launch() -> bool {
        !ASKED.swap(true, Ordering::Relaxed) && !screen()
    }
    fn microphone_status() -> Option<AVAuthorizationStatus> {
        // SAFETY: the audio media type is a constant of the framework.
        unsafe {
            AVMediaTypeAudio.map(|kind| AVCaptureDevice::authorizationStatusForMediaType(kind))
        }
    }
    pub fn microphone() -> bool {
        microphone_status() == Some(AVAuthorizationStatus::Authorized)
    }
    /// Asks once. A second request opens the matching page of System Settings,
    /// because macOS shows its own prompt only the first time.
    pub fn allow(item: Permission) {
        let pane = match item {
            Permission::Screen => {
                static PROMPTED: AtomicBool = AtomicBool::new(false);
                ASKED.store(true, Ordering::Relaxed);
                // SAFETY: a request without arguments, after an explicit click.
                if unsafe { CGRequestScreenCaptureAccess() }
                    || !PROMPTED.swap(true, Ordering::Relaxed)
                {
                    return;
                }
                "Privacy_ScreenCapture"
            }
            Permission::Microphone => {
                if microphone_status() == Some(AVAuthorizationStatus::NotDetermined) {
                    let (tx, rx) = std::sync::mpsc::sync_channel(1);
                    let block = RcBlock::new(move |granted: Bool| {
                        let _ = tx.try_send(granted.as_bool());
                    });
                    // SAFETY: AVFoundation copies the block, which owns a thread-safe sender.
                    unsafe {
                        if let Some(kind) = AVMediaTypeAudio {
                            AVCaptureDevice::requestAccessForMediaType_completionHandler(
                                kind, &block,
                            );
                        }
                    }
                    let _ = rx.recv_timeout(std::time::Duration::from_secs(120));
                    return;
                }
                "Privacy_Microphone"
            }
        };
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(format!(
                "x-apple.systempreferences:com.apple.preference.security?{pane}"
            ))
            .status();
    }
}

fn status() -> Status {
    #[cfg(target_os = "macos")]
    let (screen, microphone) = (Some(mac::screen()), Some(mac::microphone()));
    #[cfg(not(target_os = "macos"))]
    let (screen, microphone) = (None, None);
    Status {
        screen,
        microphone,
        installer: cfg!(target_os = "macos") && program("brew").is_ok(),
    }
}

#[tauri::command]
pub async fn setup_status(window: WebviewWindow) -> Result<Status, String> {
    check(&window)?;
    tauri::async_runtime::spawn_blocking(status)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_allow(window: WebviewWindow, item: Permission) -> Result<Status, String> {
    check(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        mac::allow(item);
        #[cfg(not(target_os = "macos"))]
        let _ = item;
        status()
    })
    .await
    .map_err(|e| e.to_string())
}

/// macOS applies a new screen permission when the app opens again.
#[tauri::command]
pub fn setup_restart(
    window: WebviewWindow,
    state: State<'_, crate::Recorder>,
) -> Result<(), String> {
    use tauri::Manager;
    check(&window)?;
    if crate::active(state) || crate::library::exporting() || crate::transcript::automatic::busy() {
        return Err("Finish recording or saving first.".into());
    }
    window.app_handle().restart()
}

/// Installs a missing tool with Homebrew, or opens its download page.
/// Returns whether it was installed here.
#[tauri::command]
pub async fn setup_install(window: WebviewWindow, tool: Tool) -> Result<bool, String> {
    check(&window)?;
    let brew = cfg!(target_os = "macos")
        .then(|| program("brew").ok())
        .flatten();
    let Some(mut brew) = brew else {
        let opened = tauri::async_runtime::spawn_blocking(move || {
            crate::meetings::open_verified_url(tool.page())
        });
        return match opened.await {
            Ok(true) => Ok(false),
            _ => Err(format!("Open {} in your browser.", tool.page())),
        };
    };
    brew.arg("install")
        .args(tool.packages())
        .env("NONINTERACTIVE", "1")
        .env("HOMEBREW_NO_ENV_HINTS", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let done = tokio::time::timeout(Duration::from_secs(1200), brew.status())
        .await
        .map_err(|_| "The installation took too long. Try again.")?
        .map_err(|_| "Cannot start Homebrew.")?;
    if !done.success() {
        return Err(format!(
            "The installation did not finish. In Terminal, run: brew install {}",
            tool.packages().join(" ")
        ));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_tools_are_installed_from_fixed_sources() {
        for tool in [Tool::Codex, Tool::Claude, Tool::Speech] {
            assert!(tool.page().starts_with("https://"));
            assert!(tool
                .packages()
                .iter()
                .all(|name| name.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')));
        }
        assert!(serde_json::from_str::<Tool>("\"--force\"").is_err());
        assert_eq!(
            serde_json::from_str::<Tool>("\"speech\"").unwrap(),
            Tool::Speech
        );
    }
    #[test]
    fn a_status_query_never_asks_for_access() {
        let status = serde_json::to_value(status()).unwrap();
        assert_eq!(status["screen"].is_boolean(), cfg!(target_os = "macos"));
        assert_eq!(status["microphone"].is_boolean(), cfg!(target_os = "macos"));
    }
}
