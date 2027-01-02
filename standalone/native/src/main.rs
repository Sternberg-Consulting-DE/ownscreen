#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[cfg(any(not(target_os = "macos"), test))]
mod activity;
mod assistant;
mod bitrate;
mod browser;
mod cloud;
mod compact;
mod devices;
mod effects;
mod facecam;
mod feedback;
mod images;
mod ink;
mod layers;
mod library;
mod local_ai;
mod media;
#[path = "../meetings/host.rs"]
mod meetings;
mod music;
mod pauses;
mod region;
mod retention;
mod setup;
mod storage;
mod sync;
mod take;
mod tracks;
mod transcript;
mod tray;
mod updates;
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};
use tauri::{ipc::Channel, Manager, State};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as capture;
#[cfg(any(target_os = "linux", target_os = "windows"))]
mod capture;

#[derive(Serialize)]
struct Source {
    id: String,
    name: String,
}
#[derive(Deserialize, Clone)]
struct Config {
    region: Option<region::Region>,
    id: String,
    #[serde(default)]
    separate: bool,
    mic: bool,
    audio: bool,
    cursor: bool,
    height: u32,
    fps: u32,
    #[serde(default)]
    bitrate: bitrate::Rate,
}

fn dimensions(width: u32, height: u32, limit: u32) -> Result<(u32, u32), String> {
    if width < 2 || height < 2 || !matches!(limit, 720 | 1080 | 2160) {
        return Err("Unsupported dimensions".into());
    }
    let ratio = (limit as f64 / height as f64)
        .min(3840.0 / width as f64)
        .min(1.0);
    let scale = |x| ((x as f64 * ratio) as u32 & !1).max(2);
    Ok((scale(width), scale(height)))
}

#[derive(Default)]
struct Recorder(Mutex<Option<take::Take>>);

#[tauri::command]
async fn sources(window: tauri::WebviewWindow) -> Result<Vec<Source>, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    #[cfg(feature = "smoke")]
    if std::env::var_os("OWNSCREEN_EDIT_FIXTURE").is_some() {
        return Ok(vec![]);
    }
    #[cfg(target_os = "macos")]
    if setup::mac::blocked_at_launch() {
        return Err(setup::DENIED.into());
    }
    tauri::async_runtime::spawn_blocking(|| capture::sources().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
fn folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    #[cfg(all(feature = "smoke", target_os = "linux"))]
    if let Some(dir) =
        std::env::var_os("OWNSCREEN_INK_DIR").or_else(|| std::env::var_os("OWNSCREEN_KEYS_DIR"))
    {
        return Ok(dir.into());
    }
    #[cfg(feature = "smoke")]
    if let Some(dir) = std::env::var_os("OWNSCREEN_EDIT_FIXTURE") {
        return Ok(dir.into());
    }
    #[cfg(all(feature = "smoke", target_os = "macos"))]
    if let Some(dir) = std::env::var_os("OWNSCREEN_COMPACT_DIR") {
        return Ok(dir.into());
    }
    if let Some(selected) = storage::chosen(app)? {
        return Ok(selected);
    }
    let root = app
        .path()
        .video_dir()
        .or_else(|_| app.path().document_dir());
    #[cfg(target_os = "linux")]
    let root = storage::linux_default(root, || app.path().home_dir());
    let root = root.map_err(|e| e.to_string())?;
    let folder = root.join("OwnScreen");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    Ok(folder)
}
#[tauri::command]
async fn start(
    window: tauri::WebviewWindow,
    name: Option<String>,
    meeting_ticket: Option<u64>,
    options: Config,
    ended: Channel<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let app = window.app_handle().clone();
    if !matches!(options.fps, 30 | 60) {
        return Err("Unsupported frame rate".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Recorder>();
        let mut active = state.0.lock().map_err(|e| e.to_string())?;
        if active.is_some() || devices::active() {
            return Err("Recording already active".into());
        }
        let destination = folder(&app)?;
        if meeting_ticket.is_some_and(|ticket| !meetings::handoff::AUTO_START.claim(ticket)) {
            return Err("Automatic start cancelled. Start manually when ready.".into());
        }
        *active = Some(take::Take::new(
            destination,
            options,
            name.unwrap_or_default(),
            ended,
        )?);
        drop(active);
        meetings::hide(&app);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
async fn stop(window: tauri::WebviewWindow, discard: Option<bool>) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let app = window.app_handle().clone();
    ink::close(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Recorder>();
        let mut active = state.0.lock().map_err(|e| e.to_string())?;
        let take = active.take().ok_or("No active recording")?;
        take.finish(discard.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
fn active(state: State<'_, Recorder>) -> bool {
    devices::active() || state.0.try_lock().map_or(true, |guard| guard.is_some())
}
#[cfg(feature = "smoke")]
mod smoke;
fn main() {
    #[cfg(all(target_os = "macos", feature = "smoke"))]
    if std::env::var_os("OWNSCREEN_FIXTURE_PID").is_some() {
        smoke::run().expect("native recording smoke test");
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(assistant::api::Keys::default())
        .manage(browser::Pending::default())
        .manage(tray::Desktop::default())
        .manage(compact::Layout::default())
        .setup(|_app| {
            #[cfg(all(feature = "smoke", target_os = "linux"))]
            if let Some(dir) = std::env::var_os("OWNSCREEN_INK_DIR") {
                smoke::drawing(_app.handle().clone(), dir.into());
            }
            #[cfg(all(feature = "smoke", target_os = "linux"))]
            if let Some(dir) = std::env::var_os("OWNSCREEN_KEYS_DIR") {
                smoke::shortcuts(_app.handle().clone(), dir.into());
            }
            #[cfg(all(feature = "smoke", target_os = "macos"))]
            if let Some(dir) = std::env::var_os("OWNSCREEN_COMPACT_DIR") {
                smoke::compact(
                    _app.handle().clone(),
                    dir.into(),
                    std::env::var("OWNSCREEN_COMPACT_PID")?.parse()?,
                );
            }
            if tray::install(_app.handle()).is_err() {
                eprintln!("System tray unavailable");
            }
            #[cfg(feature = "smoke")]
            if let Some(dir) = std::env::var_os("OWNSCREEN_EDIT_FIXTURE") {
                smoke::library(_app.handle().clone(), dir.into());
            }
            #[cfg(feature = "smoke")]
            if std::env::var_os("OWNSCREEN_MEETING_FIXTURE").is_some() {
                meetings::simulate(_app.handle().clone());
            }
            Ok(())
        })
        .manage(Recorder::default())
        .manage(retention::Review::default())
        .manage(images::Ocr::default())
        .manage(ink::Ink::default())
        .manage(meetings::Meetings::default())
        .manage(meetings::agenda::Jobs::default())
        .manage(meetings::calendar_login::Logins::default())
        .manage(assistant::login::Logins::default())
        .invoke_handler(tauri::generate_handler![
            compact::compact_controls,
            tray::desktop_info,
            storage::storage_folder,
            sync::sync_read,
            sync::sync_write,
            tray::desktop_setting,
            devices::device_begin,
            facecam::face_begin,
            facecam::face_append,
            facecam::face_end,
            devices::device_append,
            devices::device_finish,
            sources,
            images::screenshot,
            images::save_image,
            images::ocr,
            images::cancel_ocr,
            images::save_ocr,
            library::recordings,
            media::library_image,
            media::media_action,
            retention::review_copies,
            retention::archive_copies,
            retention::cancel_review,
            media::name_saved_take,
            media::trash_items,
            local_ai::local_only,
            local_ai::local_models,
            local_ai::local_summary,
            browser::browser_capture,
            setup::setup_status,
            setup::setup_allow,
            setup::setup_restart,
            setup::setup_install,
            assistant::assistant_status,
            assistant::login::assistant_plans,
            assistant::login::assistant_login,
            assistant::plans::codex_usage,
            assistant::plans::assistant_logout,
            assistant::api::api_key,
            assistant::api::api_summary,
            assistant::vision::analyze_image,
            cloud::cloud_accounts,
            cloud::upload_recording,
            cloud::share::cloud_link,
            cloud::share::link_draft,
            transcript::automatic::automatic_transcript,
            transcript::automatic::cancel_automatic,
            transcript::automatic::read_automatic,
            transcript::models::speech_models,
            transcript::models::manage_speech_model,
            transcript::local_transcript,
            transcript::online::speech_clip,
            transcript::save_notes,
            transcript::save_captions,
            assistant::summarize,
            library::playback,
            music::choose_music,
            pauses::find_pauses,
            feedback::feedback_info,
            updates::check_update,
            updates::download_update,
            feedback::feedback_draft,
            pauses::cancel_pauses,
            library::export_video,
            start,
            stop,
            active,
            take::take_state,
            take::pause,
            take::resume,
            ink::ink_control,
            ink::ink_cursor,
            meetings::handoff::wait_for_meet,
            meetings::call_present,
            meetings::meeting_detection,
            meetings::meeting_action,
            meetings::meeting_details,
            meetings::calendar_connect,
            meetings::agenda::agenda_set,
            meetings::calendar_login::calendar_login,
            meetings::calendar_login::calendar_accounts,
            meetings::calendar_sync,
            meetings::meeting_refresh
        ])
        .on_window_event(|win, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if win.label() == "ink" {
                    api.prevent_close();
                    ink::close(win.app_handle());
                    return;
                }
                if win.label() == "main" && tray::background(win.app_handle()) {
                    api.prevent_close();
                    if let Some(studio) = win.get_webview_window("main") {
                        let _ = studio
                            .eval("window.dispatchEvent(new Event('ownscreen-stop-preview'))");
                    }
                    let _ = win.hide();
                } else if active(win.state())
                    || library::exporting()
                    || transcript::automatic::busy()
                {
                    api.prevent_close();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("OwnScreen")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                tray::show(app, "open");
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if active(app.state()) || library::exporting() || transcript::automatic::busy() {
                    api.prevent_exit()
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encoding_sizes() {
        assert_eq!(dimensions(3840, 2160, 1080), Ok((1920, 1080)));
        assert_eq!(dimensions(901, 601, 720), Ok((900, 600)));
        assert_eq!(dimensions(7680, 2160, 2160), Ok((3840, 1080)));
        assert!(dimensions(0, 500, 720).is_err());
        assert!(dimensions(999, 999, 10).is_err());
    }
}
