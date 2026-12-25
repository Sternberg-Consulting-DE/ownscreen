// Reuse Studio so the recording, device streams and timer never change owners.
use std::sync::Mutex;
use tauri::{LogicalSize, Manager, Monitor, PhysicalPosition, State, WebviewWindow};

#[derive(Default)]
pub struct Layout(Mutex<Option<Studio>>);
struct Studio {
    position: Option<PhysicalPosition<i32>>,
    size: LogicalSize<f64>,
    maximized: bool,
    pinned: bool,
}

fn wayland() -> bool {
    cfg!(target_os = "linux") && std::env::var_os("WAYLAND_DISPLAY").is_some()
}

fn corner(origin: i32, extent: u32, size: u32, inset: u32) -> i32 {
    origin.saturating_add(extent.saturating_sub(size).saturating_sub(inset) as i32)
}

fn place(window: &WebviewWindow, monitor: &Monitor) -> tauri::Result<()> {
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let margin = (16.0 * scale).round() as u32;
    let size = window
        .outer_size()?
        .to_logical::<f64>(window.scale_factor()?)
        .to_physical::<u32>(scale);
    window.set_position(PhysicalPosition::new(
        corner(area.position.x, area.size.width, size.width, margin),
        corner(area.position.y, area.size.height, size.height, margin),
    ))
}

/// The compact bar keeps a separate title bar to drag. Studio draws its header in its place.
#[cfg(target_os = "macos")]
fn title_bar(window: &WebviewWindow, separate: bool) -> tauri::Result<()> {
    use tauri::TitleBarStyle::{Overlay, Transparent};
    window.set_title_bar_style(if separate { Transparent } else { Overlay })
}

impl Studio {
    fn read(window: &WebviewWindow) -> tauri::Result<Self> {
        Ok(Self {
            position: if wayland() {
                None
            } else {
                Some(window.outer_position()?)
            },
            size: window.inner_size()?.to_logical(window.scale_factor()?),
            maximized: window.is_maximized()?,
            pinned: window.is_always_on_top()?,
        })
    }
    fn restore(&self, window: &WebviewWindow) -> tauri::Result<()> {
        window.set_always_on_top(self.pinned)?;
        #[cfg(target_os = "macos")]
        title_bar(window, false)?;
        window.set_min_size(Some(LogicalSize::new(520., 550.)))?;
        window.set_size(self.size)?;
        if let Some(origin) = self.position {
            // A monitor may have been disconnected while the bar was on another screen.
            if window.available_monitors()?.iter().any(|m| {
                let area = m.work_area();
                let x = i64::from(origin.x) - i64::from(area.position.x);
                let y = i64::from(origin.y) - i64::from(area.position.y);
                x >= 0
                    && y >= 0
                    && x + 100 < i64::from(area.size.width)
                    && y + 40 < i64::from(area.size.height)
            }) {
                window.set_position(origin)?;
            } else {
                window.center()?;
            }
        }
        if self.maximized {
            window.maximize()?;
        }
        Ok(())
    }
}

fn shrink(window: &WebviewWindow, original: &Studio) -> tauri::Result<()> {
    let monitor = if wayland() {
        None
    } else {
        window.current_monitor()?
    };
    if original.maximized {
        window.unmaximize()?;
    }
    #[cfg(target_os = "macos")]
    title_bar(window, true)?;
    let size = LogicalSize::new(420., 116.);
    window.set_min_size(Some(size))?;
    window.set_size(size)?;
    if !wayland() {
        window.set_always_on_top(true)?;
    }
    if let Some(m) = monitor {
        place(window, &m)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn compact_controls(
    window: WebviewWindow,
    state: State<'_, Layout>,
    action: String,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let layout = &mut *state.0.try_lock().map_err(|_| "Controls are busy")?;
    let err = |e: tauri::Error| e.to_string();
    match action.as_str() {
        "restore" => {
            if let Some(saved) = layout.as_ref() {
                saved.restore(&window).map_err(err)?;
                *layout = None;
            }
            Ok(false)
        }
        "collapse" => {
            if !crate::active(window.state()) {
                return Err("No active recording.".into());
            }
            if window.is_fullscreen().map_err(err)? {
                return Err("Exit full screen to use compact controls.".into());
            }
            if layout.is_none() {
                let saved = Studio::read(&window).map_err(err)?;
                if let Err(e) = shrink(&window, &saved) {
                    saved.restore(&window).map_err(err)?;
                    return Err(e.to_string());
                }
                *layout = Some(saved);
            }
            Ok(!wayland())
        }
        "move" if layout.is_some() && !wayland() => {
            let monitors = window.available_monitors().map_err(err)?;
            let current = window
                .current_monitor()
                .map_err(err)?
                .ok_or("Display unavailable")?;
            let index = monitors
                .iter()
                .position(|m| m.position() == current.position())
                .ok_or("Display changed. Try again.")?;
            let next = monitors
                .iter()
                .cycle()
                .skip(index + 1)
                .take(monitors.len())
                .find(|m| m.position() != current.position())
                .ok_or("Connect another display or drag the title bar.")?;
            place(&window, next).map_err(err)?;
            Ok(true)
        }
        _ => Err("Not available in this window mode.".into()),
    }
}

#[test]
fn corner_respects_negative_origins_and_small_displays() {
    assert_eq!(corner(-1920, 1920, 420, 16), -436);
    assert_eq!(corner(1920, 2560, 840, 32), 3608);
    assert_eq!(corner(-400, 400, 420, 16), -400);
}
