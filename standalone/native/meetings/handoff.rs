// Native messaging can only start the browser helper. Leave a short-lived,
// empty marker for it after a successful join. Never store invitation URLs.
use sha2::{Digest, Sha256};
use std::{fmt::Write, path::Path, time::Duration};
use tauri::Manager;

fn marker(folder: &Path, link: &str) -> Option<tempfile::TempPath> {
    let room = ownscreen_meetings::Room::from_link(link)?;
    let mut prefix = String::from("joined-");
    for byte in Sha256::digest(room.match_key().as_bytes()) {
        write!(prefix, "{byte:02x}").ok()?;
    }
    prefix.push('-');
    // Do not create a helper directory for users without the helper.
    tempfile::Builder::new()
        .prefix(&prefix)
        .tempfile_in(folder)
        .ok()
        .map(|file| file.into_temp_path())
}

pub(super) fn joined(app: &tauri::AppHandle, link: &str) {
    let Ok(base) = app.path().local_data_dir() else {
        return;
    };
    let folder = base.join(if cfg!(target_os = "linux") {
        "ownscreen"
    } else {
        "OwnScreen"
    });
    if let Some(path) = marker(&folder, link) {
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
    assert!(marker(&dir.path().join("missing"), link).is_none());
    assert!(marker(dir.path(), "https://example.com/abc-defg-hij").is_none());
    let file = marker(dir.path(), link).unwrap();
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
