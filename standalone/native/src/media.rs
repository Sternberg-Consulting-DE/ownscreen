// File actions are confined to regular media in the selected library directory.
use crate::library::{root, valid};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{ipc::Response, WebviewWindow};

pub fn picture(name: &str) -> bool {
    [".png", ".jpg", ".jpeg", ".webp"].iter().any(|ext| {
        name.strip_suffix(ext)
            .is_some_and(|stem| valid(&format!("{stem}.mp4")))
    })
}
pub(crate) fn file(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !(valid(name) || picture(name)) {
        return Err("Invalid media name".into());
    }
    let path = dir.join(name);
    if !path
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() > 0)
    {
        return Err("File unavailable".into());
    }
    Ok(path)
}
fn bin(dir: &Path) -> Result<PathBuf, String> {
    let path = dir.join(".OwnScreen-Trash");
    if let Err(e) = fs::create_dir(&path) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(e.to_string());
        }
    }
    if !path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("Trash unavailable".into());
    }
    Ok(path)
}
fn relocate(source: &Path, target: &Path) -> Result<(), String> {
    fs::hard_link(source, target).map_err(|e| {
        format!("Cannot create destination. Check for duplicate names or unsupported drives. {e}")
    })?;
    if let Err(error) = fs::remove_file(source) {
        return Err(format!("Both copies kept. {error}"));
    }
    Ok(())
}
pub(crate) fn change(
    dir: &Path,
    name: &str,
    action: &str,
    new_name: &str,
) -> Result<String, String> {
    match action {
        "trash" => relocate(&file(dir, name)?, &bin(dir)?.join(name))?,
        "restore" => relocate(&file(&bin(dir)?, name)?, &dir.join(name))?,
        "rename" => {
            let source = file(dir, name)?;
            let title = new_name.trim();
            if title.is_empty() || title.ends_with('.') || title.len() > 180 {
                return Err("Invalid title".into());
            }
            let new = format!("{title}.{}", source.extension().unwrap().to_string_lossy());
            if !(valid(&new) || picture(&new)) {
                return Err("Invalid title".into());
            }
            if new != name {
                relocate(&source, &dir.join(&new))?;
            }
            return Ok(new);
        }
        "reveal" => {
            let path = file(dir, name)?;
            #[cfg(target_os = "macos")]
            let result = Command::new("/usr/bin/open").arg("-R").arg(path).status();
            #[cfg(target_os = "windows")]
            let result = Command::new("explorer.exe")
                .arg("/select,")
                .arg(path)
                .spawn();
            #[cfg(target_os = "linux")]
            let result = Command::new("xdg-open")
                .arg(path.parent().unwrap())
                .status();
            result.map_err(|e| e.to_string())?;
        }
        _ => return Err("Unknown action".into()),
    }
    Ok(name.into())
}

#[tauri::command]
pub async fn media_action(
    window: WebviewWindow,
    name: String,
    action: String,
    title: Option<String>,
) -> Result<String, String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        change(&dir, &name, &action, title.as_deref().unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn library_image(window: WebviewWindow, name: String) -> Result<Response, String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !picture(&name) {
            return Err("Select an image".into());
        }
        let path = file(&dir, &name)?;
        if path.metadata().map_err(|e| e.to_string())?.len() > 100_000_000 {
            return Err("Image too large".into());
        }
        let data = fs::read(path).map_err(|e| e.to_string())?;
        crate::images::kind(&data)?;
        Ok(Response::new(data))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn trash_items(window: WebviewWindow) -> Result<Vec<crate::library::Recording>, String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || crate::library::scan(&bin(&dir)?))
        .await
        .map_err(|e| e.to_string())?
}
#[test]
fn recover_files_without_overwrite() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join("demo.jpg"), b"first").unwrap();
    assert!(change(dir, "demo.jpg", "rename", "../escape").is_err());
    let name = change(dir, "demo.jpg", "rename", "New").unwrap();
    assert_eq!(name, "New.jpg");
    change(dir, &name, "trash", "").unwrap();
    fs::write(dir.join(&name), b"second").unwrap();
    assert!(change(dir, &name, "restore", "").is_err());
    assert!(change(dir, &name, "trash", "").is_err());
    change(dir, &name, "rename", "Other").unwrap();
    change(dir, &name, "restore", "").unwrap();
    assert_eq!(fs::read(dir.join(name)).unwrap(), b"first");
    assert_eq!(fs::read(dir.join("Other.jpg")).unwrap(), b"second");
    assert!(!picture("../x.png"));
    assert!(!picture(".png"));
    assert!(!picture("file.svg"));
    assert!(picture("From Chrome.webp"));
}

// Apply the display name only after the original is safely published. A name
// collision or disconnected folder must never prevent capture from finishing.
#[tauri::command]
pub async fn name_saved_take(
    window: WebviewWindow,
    path: PathBuf,
    title: String,
) -> Result<String, String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if path.parent() != Some(dir.as_path()) {
            return Err("The library changed.".into());
        }
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid recording")?;
        let updated = change(&dir, name, "rename", &title)?;
        Ok(dir.join(updated).display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
