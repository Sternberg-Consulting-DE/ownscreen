// Native messaging can only start the browser helper. Leave a short-lived,
// empty marker for it after a successful join. Never store invitation URLs.
use sha2::{Digest, Sha256};
use std::{fmt::Write, path::Path, time::Duration};
use tauri::Manager;

fn marker(folder: &Path, link: &str, purpose: &str) -> Option<tempfile::TempPath> {
    let room = ownscreen_meetings::Room::from_link(link)?;
    let mut prefix = String::from("joined-");
    for byte in Sha256::digest(room.match_key().as_bytes()) {
        write!(prefix, "{byte:02x}").ok()?;
    }
    prefix.push('-');
    if purpose != "joined" {
        prefix.push_str(purpose);
        prefix.push('-');
    }
    // Do not create a helper directory for users without the helper.
    tempfile::Builder::new()
        .prefix(&prefix)
        .tempfile_in(folder)
        .ok()
        .map(|file| file.into_temp_path())
}

pub(super) fn joined(app: &tauri::AppHandle, link: &str, arm: bool) {
    let Ok(base) = app.path().local_data_dir() else {
        return;
    };
    let folder = base.join(if cfg!(target_os = "linux") {
        "ownscreen"
    } else {
        "OwnScreen"
    });
    if let Some(path) = marker(&folder, link, if arm { "record" } else { "joined" }) {
        let _ = std::thread::Builder::new()
            .name("meeting-expiry".into())
            .spawn(move || {
                std::thread::sleep(Duration::from_secs(120));
                drop(path);
            });
    }
}

#[test]
fn join_marker_is_private_and_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let link = "https://meet.google.com/abc-defg-hij?authuser=private";
    assert!(marker(&dir.path().join("missing"), link, "joined").is_none());
    assert!(marker(dir.path(), "https://example.com/abc-defg-hij", "joined").is_none());
    let file = marker(dir.path(), link, "joined").unwrap();
    assert!(file
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("joined-0fda202ad6af59e44672bc80b3f23d612692f0e7d7baa524fcb1abce0122fbae-"));
    assert_eq!(file.metadata().unwrap().len(), 0);
    drop(file);
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
}

// A new private file per request. A stale response from another session cannot
// authorize a new wait, even for another meeting at the same URL.
static WAIT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
pub async fn wait_for_meet(
    window: tauri::WebviewWindow,
    code: Option<String>,
) -> Result<bool, String> {
    use std::sync::atomic::Ordering;
    super::check(&window, "main")?;
    let ticket = WAIT.fetch_add(1, Ordering::SeqCst) + 1;
    let Some(code) = code else { return Ok(false) };
    let link = format!("https://meet.google.com/{code}");
    if !ownscreen_meetings::Room::from_link(&link)
        .is_some_and(|room| room.meet_code() == Some(&code))
    {
        return Ok(false);
    }
    let folder = window
        .app_handle()
        .path()
        .local_data_dir()
        .map_err(|e| e.to_string())?
        .join(if cfg!(target_os = "linux") {
            "ownscreen"
        } else {
            "OwnScreen"
        });
    let path = marker(&folder, &link, "wait")
        .ok_or("Install the OwnScreen helper to confirm your meeting.")?;
    let started = std::time::Instant::now();
    while started.elapsed() < Duration::from_secs(90) && WAIT.load(Ordering::SeqCst) == ticket {
        if confirmed(&path) {
            return Ok(true);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(false)
}

fn confirmed(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|info| {
        info.is_file()
            && info.len() == 1
            && info
                .modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age < Duration::from_secs(3))
    }) && std::fs::read(path).is_ok_and(|data| data == b"1")
}

#[test]
fn confirmation_is_one_wait_only() {
    let folder = tempfile::tempdir().unwrap();
    let link = "https://meet.google.com/abc-defg-hij";
    let a = marker(folder.path(), link, "wait").unwrap();
    let b = marker(folder.path(), link, "wait").unwrap();
    assert!(!confirmed(&a));
    std::fs::write(&a, b"0").unwrap();
    assert!(!confirmed(&a));
    std::fs::write(&a, b"1").unwrap();
    assert!(confirmed(&a));
    assert!(!confirmed(&b));
}

#[test]
fn chrome_helper_confirms_the_rust_request_over_native_messaging() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let home = tempfile::tempdir().unwrap();
    let folder = home.path().join(if cfg!(target_os = "macos") {
        "Library/Application Support/OwnScreen"
    } else if cfg!(target_os = "windows") {
        "OwnScreen"
    } else {
        "ownscreen"
    });
    std::fs::create_dir_all(&folder).unwrap();
    let link = "https://meet.google.com/abc-defg-hij?authuser=private";
    let _record = marker(&folder, link, "record").unwrap();
    let wait = marker(&folder, link, "wait").unwrap();
    let mut helper = Command::new("node")
        .arg("../../helper/ownscreen-helper.mjs")
        .env("HOME", home.path())
        .env("LOCALAPPDATA", home.path())
        .env("XDG_DATA_HOME", home.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = helper.stdin.take().unwrap();
    let digest = "0fda202ad6af59e44672bc80b3f23d612692f0e7d7baa524fcb1abce0122fbae";
    let request =
        serde_json::to_vec(&serde_json::json!({"type":"meeting.confirm", "digest": digest}))
            .unwrap();
    input
        .write_all(&(request.len() as u32).to_le_bytes())
        .unwrap();
    input.write_all(&request).unwrap();
    drop(input);
    let output = helper.wait_with_output().unwrap();
    assert!(output.status.success());
    let answer: serde_json::Value = serde_json::from_slice(&output.stdout[4..]).unwrap();
    assert_eq!(answer, serde_json::json!({"ok":true,"joined":true}));
    assert!(confirmed(&wait));
}

// Odd generations authorize one automatic start. Join only must invalidate it
// before handing the link to a potentially slow or failing system URL handler.
#[derive(Default)]
pub(crate) struct AutoStart(std::sync::atomic::AtomicU64);
pub(crate) static AUTO_START: AutoStart = AutoStart(std::sync::atomic::AtomicU64::new(0));

impl AutoStart {
    pub(crate) fn choose(&self, action: &str) -> Option<u64> {
        use std::sync::atomic::Ordering::SeqCst;
        if !matches!(action, "auto" | "join" | "record" | "already") {
            return None;
        }
        let automatic = action == "auto";
        let next = |n: u64| (n | 1).wrapping_add(1) + u64::from(automatic);
        let previous = self
            .0
            .fetch_update(SeqCst, SeqCst, |n| Some(next(n)))
            .unwrap();
        automatic.then(|| next(previous))
    }

    pub(crate) fn claim(&self, ticket: u64) -> bool {
        use std::sync::atomic::Ordering::SeqCst;
        ticket % 2 == 1
            && self
                .0
                .compare_exchange(ticket, ticket - 1, SeqCst, SeqCst)
                .is_ok()
    }
}

#[test]
fn join_only_revokes_pending_starts_and_old_tickets_never_cancel_new_ones() {
    let gate = AutoStart::default();
    assert!(!gate.claim(0));
    for action in ["join", "record", "already"] {
        let pending = gate.choose("auto").unwrap();
        assert_eq!(gate.choose(action), None);
        assert!(!gate.claim(pending));
    }
    let old = gate.choose("auto").unwrap();
    let new = gate.choose("auto").unwrap();
    assert!(!gate.claim(old));
    gate.choose("later");
    gate.choose("dismiss");
    assert!(gate.claim(new));
    assert!(!gate.claim(new));
}
