pub mod agenda;
pub(crate) mod handoff;
use ownscreen_meetings::CallSignal;
// Commands are registered by the desktop host. Invitation URLs never enter the popup.
use ownscreen_meetings::reminders::{Card, Decision, Reminders};
use std::{
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
pub struct Meetings(
    pub Mutex<Reminders>,
    #[cfg(target_os = "macos")] Mutex<(u64, Option<std::sync::mpsc::Sender<()>>)>,
);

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
        let state = app.state::<Meetings>();
        let version = {
            let mut subscription = state.1.lock().map_err(|e| e.to_string())?;
            subscription.0 += 1;
            subscription.0
        };
        let accounts = profiles.clone();
        let events = tauri::async_runtime::spawn_blocking(move || {
            ownscreen_meetings::calendar::read(&accounts, time)
        })
        .await
        .map_err(|e| e.to_string())?;
        let mut subscription = state.1.lock().map_err(|e| e.to_string())?;
        if subscription.0 != version {
            return Ok(None);
        }
        if profiles.is_empty() || events.is_err() {
            subscription.1 = None;
        } else if subscription.1.is_none() {
            let handle = app.clone();
            subscription.1 = Some(ownscreen_meetings::calendar::observe(move || {
                if let Some(studio) = handle.get_webview_window("main") {
                    let _ = studio
                        .eval("window.dispatchEvent(new Event('ownscreen-calendar-changed'))");
                }
            }));
        }
        let mut schedule = state.0.lock().map_err(|e| e.to_string())?;
        let error = events.as_ref().err().cloned();
        schedule.replace_local(profiles, events.unwrap_or_default());
        drop(schedule);
        drop(subscription);
        let deadline = refresh(&app)?;
        error.map_or(Ok(deadline), Err)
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

// One sleeping native worker for the next reminder. Hidden webviews can throttle
// JS timers. A revised calendar or snooze replaces the deadline immediately.
fn arm(app: &AppHandle, wake: Option<i64>) {
    use std::sync::{
        mpsc::{channel, RecvTimeoutError, Sender},
        OnceLock,
    };
    static TIMER: OnceLock<Sender<Option<i64>>> = OnceLock::new();
    if wake.is_none() && TIMER.get().is_none() {
        return;
    }
    let queue = TIMER.get_or_init(|| {
        let (tx, rx) = channel::<Option<i64>>();
        let handle = app.clone();
        std::thread::spawn(move || {
            let mut deadline = None;
            loop {
                deadline = match deadline {
                    None => match rx.recv() {
                        Ok(value) => value,
                        Err(_) => break,
                    },
                    Some(t) => match rx.recv_timeout(std::time::Duration::from_secs(
                        (t - now()).clamp(0, 30) as u64,
                    )) {
                        Ok(value) => value,
                        Err(RecvTimeoutError::Disconnected) => break,
                        Err(RecvTimeoutError::Timeout) if now() < t => Some(t),
                        Err(RecvTimeoutError::Timeout) => {
                            let _ = refresh(&handle);
                            None
                        }
                    },
                };
            }
        });
        tx
    });
    let _ = queue.send(wake);
}

fn refresh(app: &AppHandle) -> Result<Option<i64>, String> {
    let time = now();
    let state = app.state::<Meetings>();
    let mut schedule = state.0.lock().map_err(|e| e.to_string())?;

    let card = schedule.refresh(time, crate::active(app.state()));
    let wake = schedule.next_wake(time);
    arm(app, wake);
    drop(schedule);
    if card.is_none() {
        hide(app);
        return Ok(wake);
    }
    if let Some(win) = app.get_webview_window("meeting") {
        win.eval("window.dispatchEvent(new Event('ownscreen-card-refresh'))")
            .map_err(|e| e.to_string())?;
        return Ok(wake);
    }
    let mut builder =
        WebviewWindowBuilder::new(app, "meeting", WebviewUrl::App("meeting.html".into()))
            .title("OwnScreen")
            .inner_size(440., 448.)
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
    let handle = app.clone();
    let action_is_join = action == "join";
    let automatic = action == "auto";
    let (decision, platform, code) = tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<Meetings>();
        let mut scheduler = state.0.lock().map_err(|e| e.to_string())?;
        let platform = scheduler
            .details()
            .map(|card| card.platform)
            .unwrap_or_default();
        let code = scheduler.meet_code(id);
        if automatic && code.is_none() {
            return Err("Automatic start requires a scheduled Google Meet room.".to_owned());
        }
        let action = if automatic { "record" } else { action.as_str() };
        scheduler
            .decide_with(id, action, now(), |url| {
                #[cfg(target_os = "macos")]
                return std::process::Command::new("/usr/bin/open")
                    .arg(url)
                    .status()
                    .is_ok_and(|status| status.success());
                #[cfg(target_os = "linux")]
                return std::process::Command::new("xdg-open")
                    .arg(url)
                    .status()
                    .is_ok_and(|status| status.success());
                #[cfg(target_os = "windows")]
                {
                    use windows::{
                        core::HSTRING,
                        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
                    };
                    // SAFETY: validated HTTPS room only, passed directly to the system URL handler.
                    let result = unsafe {
                        ShellExecuteW(
                            None,
                            &HSTRING::from("open"),
                            &HSTRING::from(url),
                            None,
                            None,
                            SW_SHOWNORMAL,
                        )
                    };
                    result.0 as isize > 32
                }
            })
            .map(|decision| (decision, platform, code))
            .map_err(str::to_owned)
    })
    .await
    .map_err(|e| e.to_string())??;
    let arm = match decision {
        Decision::Open { arm, url } => {
            handoff::joined(app, &url, arm && automatic);
            arm
        }
        Decision::AskToRecord => true,
        Decision::Close => false,
    };
    if let Some(studio) = app.get_webview_window("main") {
        if !arm && action_is_join {
            let _ = studio.eval("window.dispatchEvent(new Event('ownscreen-cancel-meet'))");
        }
        if arm && !crate::active(app.state()) {
            studio.show().map_err(|e| e.to_string())?;
            studio.unminimize().map_err(|e| e.to_string())?;
            studio.set_focus().map_err(|e| e.to_string())?;
            let detail = match code {
                Some(code) => {
                    serde_json::json!({"platform": platform, "meetCode": code, "automatic": automatic})
                }
                None => serde_json::json!(platform),
            };
            studio
                .eval(format!("window.dispatchEvent(new CustomEvent('ownscreen-meeting-armed',{{detail:{detail}}}))"))
                .map_err(|e| e.to_string())?;
        }
        studio
            .eval("window.dispatchEvent(new Event('ownscreen-meeting-changed'))")
            .map_err(|e| e.to_string())?;
    }
    window.destroy().map_err(|e| e.to_string())?;
    refresh(app).map(|_| ())
}

#[tauri::command]
pub async fn call_present(window: WebviewWindow, platform: String) -> Result<bool, String> {
    check(&window, "main")?;
    #[cfg(target_os = "macos")]
    let active =
        tauri::async_runtime::spawn_blocking(move || ownscreen_meetings::calls::active(&platform))
            .await
            .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let active = crate::activity::snapshot().await.map(|(input, output)| {
        input.contains(platform.as_str()) || output.contains(platform.as_str())
    });
    active.ok_or_else(|| "Audio activity unavailable".into())
}

#[tauri::command]
pub async fn meeting_detection(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    check(&window, "main")?;
    let app = window.app_handle().clone();
    if !enabled {
        app.state::<Meetings>()
            .0
            .lock()
            .map_err(|e| e.to_string())?
            .clear_call();
        refresh(&app)?;
    }
    let report = move |platform: &'static str, signal: CallSignal| {
        // A ringtone ending must neither stop a recording nor cancel a pending stop.
        if signal == CallSignal::PlaybackStopped {
            let changed = app
                .state::<Meetings>()
                .0
                .lock()
                .is_ok_and(|mut reminders| reminders.clear_hint(platform));
            if changed {
                let _ = refresh(&app);
            }
            return;
        }
        // Only a previously confirmed duplex session can send an end event.
        if crate::active(app.state()) {
            if let Some(studio) = app.get_webview_window("main") {
                let event = if signal == CallSignal::Ended {
                    "ownscreen-call-ended"
                } else {
                    "ownscreen-call-returned"
                };
                let _ = studio.eval(format!(
                    "window.dispatchEvent(new CustomEvent('{event}',{{detail:{platform:?}}}))"
                ));
            }
            return;
        }
        if let Ok(mut reminders) = app.state::<Meetings>().0.lock() {
            match signal {
                CallSignal::Duplex => reminders.call(platform, now()),
                CallSignal::Ended if reminders.end_call(platform) => (),
                CallSignal::Playback if reminders.output_only(platform, now()) => (),
                _ => return,
            }
        }
        let _ = refresh(&app);
    };
    #[cfg(target_os = "macos")]
    ownscreen_meetings::calls::enable(enabled, report);
    #[cfg(not(target_os = "macos"))]
    crate::activity::enable(enabled, report).await?;
    Ok(())
}

#[cfg(feature = "smoke")]
pub fn simulate(app: AppHandle) {
    use ownscreen_meetings::Event;
    std::thread::spawn(move || {
        let fixture = std::env::var("OWNSCREEN_MEETING_FIXTURE").unwrap_or_default();
        let countdown = fixture == "countdown";
        let webex = fixture == "webex";
        let profile = "fixture".to_string();
        let time = now();
        let e = Event {
            profile: profile.clone(),
            title: "OwnScreen fixture".into(),
            link: if webex {
                ownscreen_meetings::find_link("Webex: https://demo.webex.com/demo/j.php?MTID=M11112222333344445555666677778888").unwrap()
            } else {
                "https://meet.google.com/abc-defg-hij".into()
            },
            start: time + if countdown { 6 } else { 122 },
            end: time + 900,
        };
        app.state::<Meetings>()
            .0
            .lock()
            .unwrap()
            .replace(vec![profile], vec![e]);
        app.get_webview_window("main").unwrap().hide().unwrap();
        let mut presented = false;
        refresh(&app).expect("schedule meeting window");
        for _ in 0..60 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            if let Some(win) = app.get_webview_window("meeting") {
                presented = true;
                let script = if webex {
                    r#"(() => {
                        const stage = value => { document.title = "Fixture " + value; };
                        if (document.querySelector('#title')?.textContent !== 'OwnScreen fixture' ||
                            document.querySelector('#platform')?.textContent !== 'Webex')
                            return stage("waiting for title and platform, " + document.readyState);
                        stage("checking buttons");
                        for (const id of ['record', 'join', 'later']) {
                            const button = document.getElementById(id);
                            if (!button || button.disabled || !button.textContent.trim()) return stage(id + " unavailable");
                            const box = button.getBoundingClientRect();
                            if (!box.width || !box.height || box.left < 0 || box.top < 0 ||
                                box.right > innerWidth || box.bottom > innerHeight)
                                return stage(id + " outside " + innerWidth + "x" + innerHeight + " " + JSON.stringify(box));
                        }
                        stage("snoozing");
                        document.querySelector('#later').click();
                    })()"#
                } else if countdown {
                    r#"(() => {
                        if (document.querySelector('#title')?.textContent !== 'OwnScreen fixture') return;
                        const when = document.querySelector('#when').textContent;
                        const initial = new Intl.RelativeTimeFormat(reminderLocale()).format(1, 'minute');
                        if (when === initial) window.seenUpcoming = true;
                        if (window.seenUpcoming && ['Now','Jetzt','Maintenant','Ahora'].includes(when))
                            document.querySelector('#later').click();
                    })()"#
                } else {
                    "if(document.querySelector('#title')?.textContent==='OwnScreen fixture'){document.querySelector('#later').click()}"
                };
                let _ = win.eval(script);
            } else if presented
                && app
                    .state::<Meetings>()
                    .0
                    .lock()
                    .unwrap()
                    .details()
                    .is_none()
            {
                println!("Native meeting fixture snoozed");
                app.exit(0);
                return;
            }
        }
        let stage = app.get_webview_window("meeting").map(|win| win.title());
        eprintln!("Reminder timed out: presented={presented}, stage={stage:?}");
        app.exit(1);
    });
}
