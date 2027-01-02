// The Chrome extension can use this library as well. Tags, collections and names travel in one
// small file per app, in a hidden folder that Chrome creates in the library its user picked.
// The rules are in chrome-extension/library-sync.js. Without that folder nothing is written.
use crate::library::root;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::WebviewWindow;

const LIMIT: u64 = 20_000_000;

fn exchange(dir: &Path) -> Option<PathBuf> {
    let path = dir.join(".OwnScreen-Sync");
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir())
        .then_some(path)
}
fn valid(client: &str) -> bool {
    (1..=64).contains(&client.len())
        && client
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
// Every app's name and content, or nothing while the library is not shared.
fn read(dir: &Path) -> Result<Option<Vec<(String, String)>>, String> {
    let Some(path) = exchange(dir) else {
        return Ok(None);
    };
    let mut files = Vec::new();
    for entry in fs::read_dir(path).map_err(|e| e.to_string())?.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Some(client) = name.strip_suffix(".json").filter(|client| valid(client)) else {
            continue;
        };
        let regular = entry
            .path()
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= LIMIT);
        if let (true, Ok(content)) = (regular, fs::read_to_string(entry.path())) {
            files.push((client.to_owned(), content));
        }
    }
    files.sort();
    Ok(Some(files))
}
fn write(dir: &Path, client: &str, content: &str) -> Result<(), String> {
    let path = exchange(dir).ok_or("This library is not shared with Chrome.")?;
    if !valid(client) || content.len() as u64 > LIMIT {
        return Err("Invalid sync file".into());
    }
    // Chrome reads either the old or the new content, never a part.
    let mut file = tempfile::NamedTempFile::new_in(&path).map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|e| e.to_string())?;
    file.persist(path.join(format!("{client}.json")))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn sync_read(window: WebviewWindow) -> Result<Option<Vec<(String, String)>>, String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || read(&dir))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn sync_write(
    window: WebviewWindow,
    client: String,
    content: String,
) -> Result<(), String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || write(&dir, &client, &content))
        .await
        .map_err(|e| e.to_string())?
}

#[test]
fn details_are_exchanged_only_in_a_shared_library() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    assert_eq!(read(dir).unwrap(), None);
    assert!(write(dir, "desktop-1", "{}").is_err());
    assert!(fs::read_dir(dir).unwrap().next().is_none());

    let folder = dir.join(".OwnScreen-Sync");
    fs::create_dir(&folder).unwrap();
    assert_eq!(read(dir).unwrap(), Some(vec![]));
    write(dir, "desktop-1", "{\"a\":1}").unwrap();
    write(dir, "desktop-1", "{\"a\":2}").unwrap();
    fs::write(folder.join("chrome-1.json"), "{}").unwrap();
    for other in ["notes.txt", "Upper.json", ".json", "x.json.crswap"] {
        fs::write(folder.join(other), "no").unwrap();
    }
    fs::write(folder.join("broken.json"), [0xff, 0xfe]).unwrap();
    fs::create_dir(folder.join("folder.json")).unwrap();
    assert_eq!(
        read(dir).unwrap().unwrap(),
        [
            ("chrome-1".to_owned(), "{}".to_owned()),
            ("desktop-1".to_owned(), "{\"a\":2}".to_owned())
        ]
    );
    for client in ["", "../escape", "a/b", "A", "a.b", &"x".repeat(65)] {
        assert!(write(dir, client, "{}").is_err(), "{client}");
    }
    assert!(!dir.join("escape.json").exists());
}
#[cfg(unix)]
#[test]
fn a_linked_folder_is_not_used() {
    let tmp = tempfile::tempdir().unwrap();
    let (library, other) = (tmp.path().join("library"), tmp.path().join("other"));
    fs::create_dir(&library).unwrap();
    fs::create_dir(&other).unwrap();
    std::os::unix::fs::symlink(&other, library.join(".OwnScreen-Sync")).unwrap();
    assert_eq!(read(&library).unwrap(), None);
    assert!(write(&library, "desktop-1", "{}").is_err());
}
