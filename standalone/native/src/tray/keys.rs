use super::*;
use std::sync::Mutex;

#[derive(Default)]
pub(super) struct Bindings(Mutex<[Option<String>; 2]>);

fn valid(key: &str) -> bool {
    key.strip_prefix("Alt+Shift+")
        .or_else(|| key.strip_prefix("Control+Alt+"))
        .is_some_and(|letter| letter.len() == 1 && letter.as_bytes()[0].is_ascii_uppercase())
}

fn change(
    slots: &mut [Option<String>; 2],
    index: usize,
    next: Option<&str>,
    register: impl FnOnce(&str) -> Result<(), String>,
    unregister: impl Fn(&str) -> Result<(), String>,
) -> Result<(), String> {
    if let Some(key) = next {
        if !valid(key) {
            return Err("Choose a listed shortcut.".into());
        }
        if slots[1 - index].as_deref() == Some(key) {
            return Err("The other recording action already uses this shortcut.".into());
        }
    }
    let current = slots[index].as_deref();
    if current == next {
        return Ok(());
    }
    // Register first so an OS conflict leaves the original shortcut working.
    if let Some(key) = next {
        register(key)?;
    }
    if let Some(old) = current {
        if let Err(error) = unregister(old) {
            if let Some(key) = next {
                unregister(key)?;
            }
            return Err(error);
        }
    }
    slots[index] = next.map(str::to_owned);
    Ok(())
}

pub(super) fn configure(
    app: &AppHandle,
    pause: bool,
    enabled: bool,
    binding: Option<&str>,
) -> Result<(), String> {
    let desktop = app.state::<Desktop>();
    let mut slots = desktop.bindings.0.lock().map_err(|e| e.to_string())?;
    let default = if pause { "Alt+Shift+P" } else { "Alt+Shift+R" };
    let keys = app.global_shortcut();
    change(
        &mut slots,
        usize::from(pause),
        enabled.then_some(binding.unwrap_or(default)),
        |key| {
            keys.on_shortcut(key, move |app, _, event| {
                if event.state == ShortcutState::Pressed {
                    if pause {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.eval("window.dispatchEvent(new Event('ownscreen-pause'))");
                        }
                    } else {
                        show(app, "toggle")
                    }
                }
            })
            .map_err(|_| "Shortcut is unavailable or already in use.".to_string())
        },
        |key| keys.unregister(key).map_err(|e| e.to_string()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conflicting_or_invalid_changes_preserve_previous_bindings() {
        let mut slots = [Some("Alt+Shift+R".into()), Some("Alt+Shift+P".into())];
        for invalid in [
            "R",
            "Alt+Shift+RR",
            "Alt+Shift+r",
            "Control+Alt+1",
            "Alt+Shift+P",
        ] {
            assert!(change(&mut slots, 0, Some(invalid), |_| panic!(), |_| panic!()).is_err());
        }
        assert!(change(
            &mut slots,
            0,
            Some("Control+Alt+X"),
            |_| Err("busy".into()),
            |_| panic!()
        )
        .is_err());
        assert_eq!(slots[0].as_deref(), Some("Alt+Shift+R"));
        let released = std::cell::RefCell::new(Vec::new());
        assert!(change(
            &mut slots,
            0,
            Some("Control+Alt+X"),
            |_| Ok(()),
            |key| {
                released.borrow_mut().push(key.to_owned());
                if key.ends_with('R') {
                    Err("locked".into())
                } else {
                    Ok(())
                }
            }
        )
        .is_err());
        assert_eq!(*released.borrow(), ["Alt+Shift+R", "Control+Alt+X"]);
        assert_eq!(slots[0].as_deref(), Some("Alt+Shift+R"));
    }
    #[test]
    fn pause_can_be_rebound_and_disabled_independently() {
        let mut slots = [Some("Alt+Shift+R".into()), None];
        change(&mut slots, 1, Some("Alt+Shift+P"), |_| Ok(()), |_| panic!()).unwrap();
        change(
            &mut slots,
            1,
            Some("Alt+Shift+P"),
            |_| panic!(),
            |_| panic!(),
        )
        .unwrap();
        change(
            &mut slots,
            1,
            Some("Control+Alt+Y"),
            |_| Ok(()),
            |k| {
                assert_eq!(k, "Alt+Shift+P");
                Ok(())
            },
        )
        .unwrap();
        change(
            &mut slots,
            1,
            None,
            |_| panic!(),
            |k| {
                assert_eq!(k, "Control+Alt+Y");
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(slots, [Some("Alt+Shift+R".into()), None]);
    }
}
