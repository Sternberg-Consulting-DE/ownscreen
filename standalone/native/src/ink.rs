// The OS composites the ink onto the captured display. No frame copies or
// export pass. The overlay has no access to the recording or its file path.
use crate::Recorder;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Clone, Copy, Default, serde::Serialize)]
pub struct Mode {
    draw: bool,
    halo: bool,
}
#[derive(Default)]
pub struct Ink(Mutex<Mode>);

impl Mode {
    fn change(&mut self, action: &str) -> Result<(), String> {
        match action {
            "draw" => self.draw = !self.draw,
            "pass" => self.draw = false,
            "halo" => self.halo = !self.halo,
            "undo" | "clear" | "ready" => (),
            _ => return Err("Unknown drawing action.".into()),
        }
        Ok(())
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn display(window: &WebviewWindow, id: &str) -> Result<Monitor, String> {
    let mut monitors = window.available_monitors().map_err(err)?;
    if monitors.len() == 1 {
        return Ok(monitors.remove(0));
    }
    #[cfg(target_os = "macos")]
    {
        let d = screencapturekit::prelude::SCShareableContent::get()
            .map_err(err)?
            .displays()
            .into_iter()
            .find(|d| format!("display-{}", d.display_id()) == id)
            .ok_or("Selected display disconnected.")?;
        let origin = d.frame().origin;
        monitors.retain(|m| {
            let p = m.position().to_logical::<f64>(m.scale_factor());
            (p.x - origin.x).abs() < 1. && (p.y - origin.y).abs() < 1.
        });
    }
    #[cfg(not(target_os = "macos"))]
    monitors.retain(|m| {
        m.name()
            .is_some_and(|n| format!("display-display:{n}") == id)
    });
    if monitors.len() != 1 {
        return Err("Cannot identify the recorded display for drawing.".into());
    }
    Ok(monitors.remove(0))
}

#[cfg(target_os = "linux")]
fn check_compositor(window: &WebviewWindow) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(gdk::Screen::default().is_some_and(|s| s.is_composited()));
        })
        .map_err(err)?;
    if !rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap_or(false)
    {
        return Err("Live drawing requires a composited X11 desktop.".into());
    }
    Ok(())
}

fn create(studio: &WebviewWindow, id: &str) -> Result<WebviewWindow, String> {
    #[cfg(target_os = "linux")]
    check_compositor(studio)?;
    let m = display(studio, id)?;
    let win = WebviewWindowBuilder::new(
        studio.app_handle(),
        "ink",
        WebviewUrl::App("ink.html".into()),
    )
    .title("OwnScreen Drawing")
    .decorations(false)
    .resizable(false)
    .skip_taskbar(true)
    .shadow(false)
    .always_on_top(true)
    .transparent(true)
    .focused(false)
    .visible(false)
    .build()
    .map_err(err)?;
    if let Err(e) = win
        .set_position(*m.position())
        .and_then(|_| win.set_size(*m.size()))
    {
        let _ = win.destroy();
        return Err(err(e));
    }
    Ok(win)
}

fn notify(app: &AppHandle, mode: Mode) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!("window.inkState?.({},{})", mode.draw, mode.halo));
    }
}

pub fn close(app: &AppHandle) {
    if let Ok(mut state) = app.state::<Ink>().0.lock() {
        *state = Mode::default();
    }
    if let Some(win) = app.get_webview_window("ink") {
        let _ = win.destroy();
        notify(app, Mode::default());
    }
}

fn source(app: &AppHandle) -> Result<String, String> {
    app.state::<Recorder>()
        .0
        .try_lock()
        .map_err(err)?
        .as_ref()
        .and_then(|take| take.drawing_source())
        .map(str::to_owned)
        .ok_or_else(|| "Start a display recording to draw.".into())
}

#[tauri::command]
pub async fn ink_control(window: WebviewWindow, action: String) -> Result<Mode, String> {
    let app = window.app_handle();
    match (window.label(), action.as_str()) {
        ("main", "draw" | "halo" | "undo" | "clear" | "close")
        | ("ink", "pass" | "ready" | "close") => (),
        _ => return Err("Unavailable drawing action.".into()),
    }
    if action == "close" {
        close(app);
        return Ok(Mode::default());
    }
    let id = source(app)?;
    let existing = app.get_webview_window("ink");
    if existing.is_none() && !matches!(action.as_str(), "draw" | "halo") {
        return Err("Drawing layer closed.".into());
    }
    let state = app.state::<Ink>();
    let mode = {
        let mut mode = state.0.lock().map_err(err)?;
        mode.change(&action)?;
        *mode
    };
    let result = (|| -> Result<(), String> {
        if let Some(win) = existing {
            if action == "ready" {
                win.set_ignore_cursor_events(!mode.draw).map_err(err)?;
                win.show().map_err(err)?;
            } else {
                win.set_ignore_cursor_events(!mode.draw).map_err(err)?;
                win.eval(format!(
                    "window.applyInk?.({},{},'{action}')",
                    mode.draw, mode.halo
                ))
                .map_err(err)?;
            }
            if mode.draw {
                win.set_focus().map_err(err)?;
            }
        } else {
            create(&window, &id)?;
            // Stop may have arrived while the native window was being built.
            if source(app)? != id {
                return Err("Recording changed.".into());
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        close(app);
        return Err(e);
    }
    notify(app, mode);
    Ok(mode)
}

// Queried only when the ring is enabled and the canvas is click-through.
#[tauri::command]
pub fn ink_cursor(window: WebviewWindow) -> Result<(f64, f64), String> {
    if window.label() != "ink" {
        return Err("Drawing layer only.".into());
    }
    let point = window.cursor_position().map_err(err)?;
    let origin = window.inner_position().map_err(err)?;
    let scale = window.scale_factor().map_err(err)?;
    Ok((
        (point.x - f64::from(origin.x)) / scale,
        (point.y - f64::from(origin.y)) / scale,
    ))
}

#[test]
fn pass_through_keeps_highlight() {
    let mut mode = Mode::default();
    for action in ["draw", "halo", "undo", "clear"] {
        mode.change(action).unwrap();
    }
    assert!(mode.draw && mode.halo);
    mode.change("pass").unwrap();
    assert!(!mode.draw && mode.halo);
    assert!(mode.change("unknown").is_err());
    mode.change("halo").unwrap();
    assert!(!mode.draw && !mode.halo);
}
