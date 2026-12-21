// An empty file carries only the requested mode. The extension consumes it on
// demand in the selected profile. No listener or tab inventory is needed.
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{Manager, State, WebviewWindow};
use tempfile::TempPath;
#[derive(Default)]
pub struct Pending(Mutex<Option<TempPath>>);

fn queue(dir: &Path, mode: &str) -> Result<TempPath, String> {
    if !matches!(mode, "tab" | "visible" | "fullpage") {
        return Err("Choose a browser capture mode.".into());
    }
    if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("Install the OwnScreen helper on this computer first.".into());
    }
    tempfile::Builder::new()
        .prefix(&format!("capture-{mode}-"))
        .tempfile_in(dir)
        .map(|file| file.into_temp_path())
        .map_err(|_| "Cannot prepare the browser request.".into())
}
#[tauri::command]
pub fn browser_capture(
    window: WebviewWindow,
    state: State<'_, Pending>,
    mode: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let mut current = state.0.lock().map_err(|_| "Browser request unavailable.")?;
    *current = None;
    let Some(mode) = mode else { return Ok(()) };
    let folder = window
        .path()
        .local_data_dir()
        .map_err(|_| "Cannot locate the helper.")?
        .join(if cfg!(target_os = "linux") {
            "ownscreen"
        } else {
            "OwnScreen"
        });
    let pending = queue(&folder, &mode)?;
    let path = pending.to_path_buf();
    *current = Some(pending);
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(120)).await;
        let state = app.state::<Pending>();
        if let Ok(mut current) = state.0.lock() {
            if current
                .as_ref()
                .is_some_and(|item| item.to_path_buf() == path)
            {
                *current = None;
            }
        };
    });
    Ok(())
}
#[test]
fn only_empty_mode_requests_survive_until_cancellation() {
    let dir = tempfile::tempdir().unwrap();
    assert!(queue(&dir.path().join("missing"), "tab").is_err());
    assert!(queue(dir.path(), "../tab").is_err());
    for mode in ["tab", "visible", "fullpage"] {
        let request = queue(dir.path(), mode).unwrap();
        let path = request.to_path_buf();
        assert!(path
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with(&format!("capture-{mode}-")));
        assert_eq!(path.metadata().unwrap().len(), 0);
        drop(request);
        assert!(!path.exists());
    }
}
