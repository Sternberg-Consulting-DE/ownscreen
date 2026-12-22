use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};

// Minimal Linux desktops may have no XDG user directories configured.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn linux_default<E>(
    configured: Result<PathBuf, E>,
    home: impl FnOnce() -> Result<PathBuf, E>,
) -> Result<PathBuf, E> {
    configured.or_else(|_| home().map(|dir| dir.join("Videos")))
}

fn settings(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("library.json"))
}
fn load(file: &Path) -> Result<Option<PathBuf>, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| "Choose the recordings folder again in Settings.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
fn save(file: &Path, dir: Option<&Path>) -> Result<(), String> {
    let parent = file.parent().ok_or("Missing configuration directory")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(&serde_json::to_vec(&dir).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    tmp.persist(file).map_err(|e| e.to_string())?;
    Ok(())
}
fn accessible(dir: PathBuf) -> Result<PathBuf, String> {
    if !dir.is_absolute() || !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err(
            "Recordings folder unavailable. Reconnect the drive or select a folder in Settings."
                .into(),
        );
    }
    Ok(dir)
}
pub fn chosen(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    load(&settings(app)?)?.map(accessible).transpose()
}
#[tauri::command]
pub async fn storage_folder(
    window: WebviewWindow,
    action: String,
) -> Result<Option<(String, u64, bool)>, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let app = window.app_handle();
    let path = match action.as_str() {
        "status" => None,
        "choose" => {
            let Some(folder) = rfd::AsyncFileDialog::new()
                .set_title("Select a folder for the OwnScreen library")
                .pick_folder()
                .await
            else {
                return Ok(None);
            };
            Some(Some(folder.path().to_owned()))
        }
        "default" => Some(None),
        _ => return Err("Unknown folder action".into()),
    };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(dir) = path {
            let state = app.state::<crate::Recorder>();
            let guard = state.0.try_lock().map_err(|_| "Recorder busy")?;
            if guard.is_some() || crate::devices::active() || crate::library::exporting() {
                return Err("Finish recording and exporting before switching folders.".into());
            }
            let selected = if let Some(path) = dir {
                let path = accessible(path)?;
                let dir = if path.ends_with("OwnScreen") {
                    path
                } else {
                    path.join("OwnScreen")
                };
                if !dir.exists() {
                    fs::create_dir(&dir).map_err(|e| e.to_string())?;
                }
                let dir = accessible(dir)?;
                let test = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
                fs::hard_link(test.path(), test.path().with_extension("link-test")).map_err(
                    |_| {
                        "This drive does not support safe file publishing. Choose another folder."
                            .to_owned()
                    },
                )?;
                fs::remove_file(test.path().with_extension("link-test"))
                    .map_err(|e| e.to_string())?;
                Some(dir)
            } else {
                None
            };
            save(&settings(&app)?, selected.as_deref())?;
        }
        let dir = crate::folder(&app)?;
        let remaining = fs2::available_space(&dir).map_err(|e| e.to_string())?;
        Ok(Some((
            dir.display().to_string(),
            remaining,
            load(&settings(&app)?)?.is_some(),
        )))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linux_without_xdg_uses_home_videos_only_as_a_last_resort() {
        let configured = PathBuf::from("/media/Filme");
        assert_eq!(
            linux_default::<()>(Ok(configured.clone()), || panic!()).unwrap(),
            configured
        );
        let home = tempfile::tempdir().unwrap();
        assert_eq!(
            linux_default(Err("no XDG folders"), || Ok(home.path().to_owned())).unwrap(),
            home.path().join("Videos")
        );
        assert_eq!(
            linux_default(Err("no XDG folders"), || Err("no home")),
            Err("no home")
        );
    }

    #[test]
    fn missing_drive_never_recreated() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("preferences/library.json");
        assert!(load(&config).unwrap().is_none());
        let removed = dir.path().join("missing");
        save(&config, Some(&removed)).unwrap();
        assert!(accessible(load(&config).unwrap().unwrap()).is_err());
        assert!(!removed.exists());
        save(&config, None).unwrap();
        assert!(load(&config).unwrap().is_none());
        fs::write(&config, b"invalid").unwrap();
        assert!(load(&config).is_err());
    }
}
