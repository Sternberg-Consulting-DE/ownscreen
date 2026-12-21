#[cfg(target_os = "linux")]
mod pulse;
// Output alone is only a hint for an existing calendar reminder.
// No audio samples, document names or window titles are collected.
#[cfg(not(target_os = "macos"))]
use ownscreen_meetings::CallSignal;
use std::collections::BTreeSet;
type Apps = BTreeSet<&'static str>;

fn platform(binary: &str) -> Option<&'static str> {
    let lower = binary.to_ascii_lowercase();
    match lower.trim_end_matches(".exe") {
        "ms-teams" | "teams" | "teams-for-linux" => Some("Microsoft Teams"),
        "zoom" | "zoom.us" => Some("Zoom"),
        "slack" => Some("Slack"),
        "webex" | "ciscocollabhost" | "atmgr" => Some("Webex"),
        "discord" => Some("Discord"),
        _ => None,
    }
}
#[derive(Default)]
struct Detector {
    previous: Apps,
    reported: Apps,
    output: Apps,
    hinted: Apps,
}
impl Detector {
    fn departed(&self, input: &Apps, output: &Apps) -> Apps {
        self.reported
            .iter()
            .copied()
            .filter(|app| !input.contains(app) && !output.contains(app))
            .collect()
    }
    fn lost_hints<'a>(&'a self, output: &'a Apps) -> impl Iterator<Item = &'static str> + 'a {
        self.hinted
            .difference(output)
            .copied()
            .filter(|app| !self.reported.contains(app))
    }
    fn hints(&mut self, input: &Apps, output: &Apps) -> Apps {
        self.hinted.retain(|app| output.contains(app));
        let hints = output
            .intersection(&self.output)
            .copied()
            .filter(|app| {
                !input.contains(app) && !self.reported.contains(app) && self.hinted.insert(*app)
            })
            .collect();
        self.output = output.clone();
        hints
    }
    fn sample(&mut self, input: &Apps, output: &Apps) -> Apps {
        self.reported
            .retain(|app| input.contains(app) || output.contains(app));
        let active: Apps = input.intersection(output).copied().collect();
        let new = active
            .intersection(&self.previous)
            .copied()
            .filter(|app| self.reported.insert(*app))
            .collect();
        self.previous = active;
        new
    }
}

#[cfg(target_os = "windows")]
mod windows_activity {
    use super::*;
    use windows::{
        core::{Interface, PWSTR},
        Win32::{
            Foundation::CloseHandle,
            Media::Audio::*,
            System::{Com::*, Threading::*},
        },
    };
    fn name(pid: u32) -> Option<&'static str> {
        if pid == 0 {
            return None;
        }
        // SAFETY: request only limited query rights and close the handle on all paths.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buffer = [0u16; 1024];
            let mut size = buffer.len() as u32;
            let result = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &mut size,
            );
            let _ = CloseHandle(handle);
            result.ok()?;
            let path = String::from_utf16_lossy(&buffer[..size as usize]);
            platform(path.rsplit('\\').next()?)
        }
    }
    fn scan(flow: EDataFlow) -> windows::core::Result<Apps> {
        let mut apps = Apps::new();
        // SAFETY: COM is initialized on the calling worker. Enumerate only metadata
        // from live sessions and release all COM interfaces before uninitializing.
        unsafe {
            let devices: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let list = devices.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE)?;
            for i in 0..list.GetCount()? {
                let Ok(device) = list.Item(i) else { continue };
                let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                    continue;
                };
                let Ok(sessions) = manager.GetSessionEnumerator() else {
                    continue;
                };
                for j in 0..sessions.GetCount()? {
                    let Ok(session) = sessions.GetSession(j) else {
                        continue;
                    };
                    if session.GetState().ok() != Some(AudioSessionStateActive) {
                        continue;
                    }
                    if let Some(app) = session
                        .cast::<IAudioSessionControl2>()
                        .ok()
                        .and_then(|s| s.GetProcessId().ok())
                        .and_then(name)
                    {
                        apps.insert(app);
                    }
                }
            }
        }
        Ok(apps)
    }
    pub fn snapshot() -> Option<(Apps, Apps)> {
        // SAFETY: pair every successful initialization with one uninitialize on this thread.
        unsafe {
            CoInitializeEx(None, COINIT_MULTITHREADED).ok().ok()?;
            let result = scan(eCapture).ok().zip(scan(eRender).ok());
            CoUninitialize();
            result
        }
    }
}
#[cfg(any(target_os = "linux", test))]
fn parse(bytes: &[u8]) -> Option<Apps> {
    let items: Vec<serde_json::Value> = serde_json::from_slice(bytes).ok()?;
    Some(
        items
            .iter()
            .filter(|v| v["corked"] == false)
            .filter_map(|v| {
                v["properties"]["application.process.binary"]
                    .as_str()
                    .and_then(platform)
            })
            .collect(),
    )
}
#[cfg(target_os = "linux")]
async fn streams(kind: &str) -> Option<Apps> {
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        crate::assistant::program("pactl")
            .ok()?
            .args(["--format=json", "list", kind])
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    parse(&output.stdout)
}
#[cfg(target_os = "linux")]
pub(crate) async fn snapshot() -> Option<(Apps, Apps)> {
    Some((
        streams("source-outputs").await?,
        streams("sink-inputs").await?,
    ))
}
#[cfg(target_os = "windows")]
pub(crate) async fn snapshot() -> Option<(Apps, Apps)> {
    tokio::task::spawn_blocking(windows_activity::snapshot)
        .await
        .ok()?
}

#[cfg(not(target_os = "macos"))]
pub async fn enable(
    enabled: bool,
    notify: impl Fn(&'static str, CallSignal) + Send + 'static,
) -> Result<(), String> {
    use std::time::Duration;
    use tokio::sync::Mutex;
    static TASK: Mutex<Option<tokio::task::AbortHandle>> = Mutex::const_new(None);
    let mut worker = TASK.lock().await;
    if let Some(task) = worker.take() {
        task.abort();
    }
    if !enabled {
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    let mut subscription = pulse::Subscription::open()?;
    let (input, output) = snapshot()
        .await
        .ok_or("Audio session information is unavailable.")?;
    let task = tokio::spawn(async move {
        let mut detector = Detector::default();
        detector.sample(&input, &output);
        detector.hints(&input, &output);
        #[cfg(target_os = "linux")]
        let mut retry_snapshot = false;
        #[cfg(target_os = "linux")]
        let mut retry_delay = 1u64;
        loop {
            #[cfg(target_os = "linux")]
            if !retry_snapshot
                && detector.previous.is_subset(&detector.reported)
                && detector
                    .output
                    .iter()
                    .all(|a| detector.reported.contains(a) || detector.hinted.contains(a))
            {
                subscription.wait_for_change().await;
            }
            tokio::time::sleep(Duration::from_millis(if cfg!(windows) {
                2000
            } else {
                800
            }))
            .await;
            let Some((input, output)) = snapshot().await else {
                #[cfg(target_os = "linux")]
                {
                    // A failed read is not an empty device list. Retry without
                    // waiting for a second event which may never arrive.
                    retry_snapshot = true;
                    tokio::time::sleep(Duration::from_secs(retry_delay)).await;
                    retry_delay = (retry_delay * 2).min(30);
                    subscription.repair_if_closed().await;
                }
                continue;
            };
            #[cfg(target_os = "linux")]
            {
                retry_snapshot = false;
                retry_delay = 1;
            }
            for app in detector.lost_hints(&output) {
                notify(app, CallSignal::PlaybackStopped);
            }
            for app in detector.departed(&input, &output) {
                notify(app, CallSignal::Ended);
            }
            for app in detector.sample(&input, &output) {
                notify(app, CallSignal::Duplex);
            }
            for app in detector.hints(&input, &output) {
                notify(app, CallSignal::Playback);
            }
        }
    });
    *worker = Some(task.abort_handle());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stopped_ringtone_is_not_a_hangup_and_does_not_clear_confirmed_clients() {
        let mut detector = Detector::default();
        let both = Apps::from(["Zoom", "Slack"]);
        let silent = Apps::new();
        let zoom = Apps::from(["Zoom"]);
        detector.hints(&silent, &both);
        assert_eq!(detector.hints(&silent, &both), both);
        assert_eq!(detector.lost_hints(&zoom).collect::<Vec<_>>(), ["Slack"]);
        assert!(detector.departed(&silent, &zoom).is_empty());
        detector.hints(&silent, &zoom);
        assert_eq!(detector.lost_hints(&zoom).count(), 0);
        detector.sample(&zoom, &zoom);
        assert_eq!(detector.sample(&zoom, &zoom), zoom);
        assert_eq!(detector.lost_hints(&silent).count(), 0);
        assert_eq!(detector.departed(&silent, &silent), zoom);
    }
    #[test]
    fn departure_needs_confirmed_call_and_loss_of_both_streams() {
        let mut d = Detector::default();
        let apps = Apps::from(["Zoom", "Slack"]);
        let zoom = Apps::from(["Zoom"]);
        let silent = Apps::new();
        d.sample(&apps, &apps);
        assert!(d.departed(&silent, &silent).is_empty());
        d.sample(&apps, &apps);
        assert_eq!(d.departed(&zoom, &silent), Apps::from(["Slack"]));
        assert_eq!(d.departed(&silent, &zoom), Apps::from(["Slack"]));
        d.sample(&silent, &zoom);
        assert_eq!(d.departed(&silent, &silent), zoom);
        d.sample(&silent, &silent);
        assert!(d.departed(&silent, &silent).is_empty());
    }
    #[test]
    fn require_two_samples_and_both_directions() {
        let mut d = Detector::default();
        let zoom = Apps::from(["Zoom"]);
        let silent = Apps::new();
        assert!(d.sample(&zoom, &silent).is_empty());
        assert!(d.sample(&zoom, &zoom).is_empty());
        assert_eq!(d.sample(&zoom, &zoom), zoom);
        assert!(d.sample(&silent, &zoom).is_empty());
        assert!(d.sample(&zoom, &zoom).is_empty());
        assert!(d.sample(&zoom, &zoom).is_empty());
        d.sample(&silent, &silent);
        d.sample(&zoom, &zoom);
        assert_eq!(d.sample(&zoom, &zoom), zoom);
    }
    #[test]
    fn muted_hint_requires_stable_playback_and_allows_later_confirmation() {
        let mut d = Detector::default();
        let zoom = Apps::from(["Zoom"]);
        let silent = Apps::new();
        assert!(d.hints(&silent, &zoom).is_empty());
        assert!(d.hints(&silent, &silent).is_empty());
        assert!(d.hints(&silent, &zoom).is_empty());
        assert_eq!(d.hints(&silent, &zoom), zoom);
        assert!(d.hints(&silent, &zoom).is_empty());
        assert!(d.sample(&zoom, &zoom).is_empty());
        assert_eq!(d.sample(&zoom, &zoom), zoom);
    }
    #[test]
    fn known_clients_only() {
        let rows=br#"[{"corked":false,"properties":{"application.process.binary":"zoom"}},{"corked":true,"properties":{"application.process.binary":"Slack"}},{"corked":false,"properties":{"application.process.binary":"chrome"}}]"#;
        assert_eq!(parse(rows).unwrap(), Apps::from(["Zoom"]));
        assert_eq!(platform("MS-Teams.exe"), Some("Microsoft Teams"));
        assert_eq!(platform("FakeZoom.exe"), None);
        assert!(parse(b"invalid").is_none());
    }
}
