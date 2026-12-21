use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, WebviewWindow,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Default)]
pub struct Desktop {
    available: AtomicBool,
    background: AtomicBool,
}
pub fn background(app: &AppHandle) -> bool {
    app.state::<Desktop>().background.load(Ordering::Relaxed)
}
pub fn show(app: &AppHandle, action: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let script = match action {
            "open" => "window.dispatchEvent(new Event('ownscreen-restore'))",
            "library" => "document.getElementById('browse')?.click()",
            "settings" => "document.getElementById('settingsButton')?.click()",
            "toggle" => "window.dispatchEvent(new Event('ownscreen-toggle'))",
            "stop" => "window.dispatchEvent(new Event('ownscreen-stop'))",
            _ => return,
        };
        let _ = win.eval(script);
    }
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    for (id, label) in [
        ("open", "Open OwnScreen"),
        ("library", "Recordings"),
        ("stop", "Stop and save"),
        ("settings", "Settings"),
        ("quit", "Quit OwnScreen"),
    ] {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    let mut tray = TrayIconBuilder::with_id("studio")
        .tooltip("OwnScreen")
        .menu(&menu);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        if id == "quit" {
            if crate::active(app.state())
                || crate::library::exporting()
                || crate::transcript::automatic::busy()
            {
                show(app, "open");
            } else {
                app.exit(0)
            }
        } else {
            show(app, id)
        }
    })
    .build(app)?;
    app.state::<Desktop>()
        .available
        .store(true, Ordering::Relaxed);
    Ok(())
}
fn studio(window: &WebviewWindow) -> Result<&AppHandle, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    Ok(window.app_handle())
}
#[tauri::command]
pub fn desktop_info(window: WebviewWindow) -> Result<(bool, bool), String> {
    let app = studio(&window)?;
    Ok((
        app.state::<Desktop>().available.load(Ordering::Relaxed),
        app.autolaunch().is_enabled().unwrap_or(false),
    ))
}
#[tauri::command]
pub async fn desktop_setting(
    window: WebviewWindow,
    setting: String,
    enabled: bool,
) -> Result<(), String> {
    let app = studio(&window)?;
    match setting.as_str() {
        "background" => {
            let desktop = app.state::<Desktop>();
            if enabled && !desktop.available.load(Ordering::Relaxed) {
                return Err("System tray unavailable".into());
            }
            desktop.background.store(enabled, Ordering::Relaxed);
        }
        "login" => {
            let launch = app.autolaunch();
            if enabled {
                launch.enable()
            } else {
                launch.disable()
            }
            .map_err(|e| e.to_string())?;
        }
        "shortcut" => {
            let shortcut = "Alt+Shift+R";
            let keys = app.global_shortcut();
            if enabled {
                if !keys.is_registered(shortcut) {
                    keys.on_shortcut(shortcut, |app, _, event| {
                        if event.state == ShortcutState::Pressed {
                            show(app, "toggle")
                        }
                    })
                    .map_err(|_| "Shortcut is unavailable or already in use.".to_string())?;
                }
            } else if keys.is_registered(shortcut) {
                keys.unregister(shortcut).map_err(|e| e.to_string())?;
            }
        }
        _ => return Err("Unknown preference".into()),
    }
    Ok(())
}
