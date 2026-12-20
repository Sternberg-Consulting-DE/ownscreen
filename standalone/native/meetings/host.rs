// Commands are registered by the desktop host. Invitation URLs never enter the popup.
use ownscreen_meetings::reminders::{Card, Decision, Reminders};
use std::{
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
pub struct Meetings(pub Mutex<Reminders>);

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn check(window: &WebviewWindow, label: &str) -> Result<(), String> {
    if window.label() != label {
        return Err("Unexpected window".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn calendar_connect(window: WebviewWindow) -> Result<Vec<(String, String)>, String> {
    check(&window, "main")?;
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(ownscreen_meetings::calendar::connect)
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    Err("Native calendar access is currently available on macOS.".into())
}

#[tauri::command]
pub async fn calendar_sync(
    window: WebviewWindow,
    profiles: Vec<String>,
) -> Result<Option<i64>, String> {
    check(&window, "main")?;
    #[cfg(target_os = "macos")]
    {
        let app = window.app_handle().clone();
        let time = now();
        let accounts = profiles.clone();
        let events = tauri::async_runtime::spawn_blocking(move || {
            ownscreen_meetings::calendar::read(&accounts, time)
        })
        .await
        .map_err(|e| e.to_string())??;
        let state = app.state::<Meetings>();
        let mut schedule = state.0.lock().map_err(|e| e.to_string())?;
        schedule.replace(profiles, events);
        drop(schedule);
        refresh(&app)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = profiles;
        Ok(None)
    }
}

pub fn hide(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("meeting") {
        let _ = win.destroy();
    }
}

fn refresh(app: &AppHandle) -> Result<Option<i64>, String> {
    let time = now();
    let state = app.state::<Meetings>();
    let mut schedule = state.0.lock().map_err(|e| e.to_string())?;
    let old = schedule.details().map(|c| c.id);
    let card = schedule.refresh(time, crate::active(app.state()));
    let wake = schedule.next_wake(time);
    drop(schedule);
    if card.is_none() {
        hide(app);
        return Ok(wake);
    }
    if let Some(win) = app.get_webview_window("meeting") {
        if old != card.map(|c| c.id) {
            win.eval("location.reload()").map_err(|e| e.to_string())?;
        }
        return Ok(wake);
    }
    let mut builder =
        WebviewWindowBuilder::new(app, "meeting", WebviewUrl::App("meeting.html".into()))
            .title("OwnScreen")
            .inner_size(440., 392.)
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .focused(false)
            .skip_taskbar(true);
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let factor = monitor.scale_factor();
        let area = monitor.work_area();
        let x = (area.position.x as f64 + area.size.width as f64) / factor - 460.;
        let y = area.position.y as f64 / factor + 18.;
        builder = builder.position(x, y);
    }
    builder.build().map_err(|e| e.to_string())?;
    Ok(wake)
}

#[tauri::command]
pub async fn meeting_refresh(window: WebviewWindow) -> Result<Option<i64>, String> {
    check(&window, "main")?;
    refresh(window.app_handle())
}
#[tauri::command]
pub fn meeting_details(window: WebviewWindow, state: State<'_, Meetings>) -> Result<Card, String> {
    check(&window, "meeting")?;
    state
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .details()
        .ok_or_else(|| "This meeting is no longer available.".into())
}
#[tauri::command]
pub async fn meeting_action(window: WebviewWindow, id: u64, action: String) -> Result<(), String> {
    check(&window, "meeting")?;
    let app = window.app_handle();
    let state = app.state::<Meetings>();
    let decision = state
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .decide(id, &action, now())?;
    let arm = match decision {
        Decision::Open { url, arm } => {
            #[cfg(target_os = "macos")]
            std::process::Command::new("/usr/bin/open")
                .arg(url)
                .spawn()
                .map_err(|e| e.to_string())?;
            #[cfg(not(target_os = "macos"))]
            {
                let _ = url;
                return Err("No calendar provider configured".into());
            }
            arm
        }
        Decision::AskToRecord => true,
        Decision::Close => false,
    };
    if let Some(studio) = app.get_webview_window("main") {
        if arm && !crate::active(app.state()) {
            studio.show().map_err(|e| e.to_string())?;
            studio.set_focus().map_err(|e| e.to_string())?;
            studio
                .eval("window.dispatchEvent(new Event('ownscreen-meeting-armed'))")
                .map_err(|e| e.to_string())?;
        }
        studio
            .eval("window.dispatchEvent(new Event('ownscreen-meeting-changed'))")
            .map_err(|e| e.to_string())?;
    }
    window.destroy().map_err(|e| e.to_string())
}
