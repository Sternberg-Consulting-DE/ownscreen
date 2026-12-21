// The webview can only select files from a recent native preview. Neither the
// library nor backup directory can be supplied in a request from JavaScript.
use crate::{library, media, Recorder};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Serialize)]
struct Item {
    name: String,
    size: u64,
    modified: u64,
    #[serde(skip)]
    stamp: SystemTime,
}
#[derive(Clone, Serialize)]
pub struct Preview {
    id: u64,
    folder: String,
    items: Vec<Item>,
    #[serde(skip)]
    library: PathBuf,
    #[serde(skip)]
    backup: PathBuf,
    #[serde(skip)]
    cutoff: u64,
}
#[derive(Default)]
pub struct Review {
    version: AtomicU64,
    latest: Mutex<Option<Preview>>,
}
impl Review {
    fn reset(&self) -> Result<u64, String> {
        let mut saved = self.latest.lock().map_err(|e| e.to_string())?;
        *saved = None;
        Ok(self.version.fetch_add(1, Ordering::SeqCst) + 1)
    }
    fn current(&self, id: u64) -> bool {
        self.version.load(Ordering::SeqCst) == id
    }
}
fn deadline(days: u32, now: u64) -> Result<u64, String> {
    if !matches!(days, 7 | 30 | 90) {
        return Err("Choose 7, 30 or 90 days.".into());
    }
    Ok(now.saturating_sub(u64::from(days) * 86400))
}
fn directories(root: &Path, backup: &Path) -> Result<(), String> {
    let folder = |path: &Path| {
        if !path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err("Folder unavailable.".to_string());
        }
        path.canonicalize().map_err(|e| e.to_string())
    };
    let a = folder(root)?;
    let b = folder(backup)?;
    if b.starts_with(&a) || same_file::is_same_file(&a, &b).unwrap_or(true) {
        return Err("Choose an independent backup folder outside this library.".into());
    }
    Ok(())
}
fn candidate(path: &Path, cutoff: u64) -> Option<Item> {
    let name = path.file_name()?.to_str()?;
    if !library::valid(name) || !(name.ends_with(".mp4") || name.ends_with(".webm")) {
        return None;
    }
    let m = path.symlink_metadata().ok()?;
    let stamp = m.modified().ok()?;
    let modified = stamp.duration_since(UNIX_EPOCH).ok()?.as_secs();
    (m.is_file() && m.len() > 0 && modified > 0 && modified < cutoff).then(|| Item {
        name: name.into(),
        modified,
        stamp,
        size: m.len(),
    })
}
fn verified(plan: &Preview, item: &Item, keep_going: &impl Fn() -> bool) -> bool {
    let a = plan.library.join(&item.name);
    let b = plan.backup.join(&item.name);
    if !candidate(&a, plan.cutoff).is_some_and(|c| c.size == item.size && c.stamp == item.stamp)
        || !b
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == item.size)
        || same_file::is_same_file(&a, &b).unwrap_or(true)
    {
        return false;
    }
    // Compare sequentially with bounded memory, including the final short block.
    let (Ok(mut left), Ok(mut right)) = (File::open(&a), File::open(&b)) else {
        return false;
    };
    let Ok(backup_stamp) = right.metadata().and_then(|m| m.modified()) else {
        return false;
    };
    let (mut x, mut y) = (vec![0; 262144], vec![0; 262144]);
    let mut remaining = item.size;
    while remaining > 0 {
        let len = remaining.min(x.len() as u64) as usize;
        if !keep_going()
            || left.read_exact(&mut x[..len]).is_err()
            || right.read_exact(&mut y[..len]).is_err()
            || x[..len] != y[..len]
        {
            return false;
        }
        remaining -= len as u64;
    }
    let unchanged = |path: &Path, file: File, stamp: SystemTime| {
        let Ok(meta) = path.symlink_metadata() else {
            return false;
        };
        let (Ok(original), Ok(current)) = (
            same_file::Handle::from_file(file),
            same_file::Handle::from_path(path),
        ) else {
            return false;
        };
        meta.is_file()
            && meta.len() == item.size
            && meta.modified().ok() == Some(stamp)
            && original == current
    };
    unchanged(&a, left, item.stamp) && unchanged(&b, right, backup_stamp)
}
fn inspect(mut plan: Preview, keep_going: impl Fn() -> bool) -> Result<Preview, String> {
    directories(&plan.library, &plan.backup)?;
    for entry in fs::read_dir(&plan.library)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        if !keep_going() {
            return Err("Review cancelled.".into());
        }
        if let Some(item) = candidate(&entry.path(), plan.cutoff) {
            if verified(&plan, &item, &keep_going) {
                plan.items.push(item);
            }
        }
    }
    plan.items.sort_by_key(|i| std::cmp::Reverse(i.size));
    Ok(plan)
}
fn apply(
    plan: &Preview,
    names: Vec<String>,
    keep_going: impl Fn() -> bool,
) -> Result<Vec<String>, String> {
    directories(&plan.library, &plan.backup)?;
    let selected: HashSet<_> = names.into_iter().collect();
    if selected.is_empty()
        || plan
            .items
            .iter()
            .filter(|i| selected.contains(&i.name))
            .count()
            != selected.len()
    {
        return Err("Select recordings from the current review.".into());
    }
    let mut moved = Vec::new();
    for item in &plan.items {
        if !keep_going() {
            break;
        }
        if selected.contains(&item.name)
            && verified(plan, item, &keep_going)
            && keep_going()
            && media::change(&plan.library, &item.name, "trash", "").is_ok()
        {
            moved.push(item.name.clone());
        }
    }
    Ok(moved)
}
fn idle(window: &WebviewWindow) -> bool {
    !crate::active(window.state::<Recorder>())
        && !library::exporting()
        && !crate::transcript::automatic::busy()
}
#[tauri::command]
pub fn cancel_review(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    window.state::<Review>().reset().map(|_| ())
}
#[tauri::command]
pub async fn review_copies(window: WebviewWindow, days: u32) -> Result<Option<Preview>, String> {
    let library = library::root(&window)?;
    let id = window.state::<Review>().reset()?;
    let cutoff = deadline(
        days,
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    )?;
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("Choose a folder containing independent backup copies")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    let backup = folder.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Review>();
        let plan = inspect(
            Preview {
                id,
                folder: backup.display().to_string(),
                items: Vec::new(),
                library,
                backup,
                cutoff,
            },
            || state.current(id) && idle(&window),
        )?;
        let mut guard = state.latest.lock().map_err(|e| e.to_string())?;
        if !state.current(id) {
            return Ok(None);
        }
        *guard = Some(plan.clone());
        Ok(Some(plan))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn archive_copies(
    window: WebviewWindow,
    id: u64,
    names: Vec<String>,
) -> Result<Vec<String>, String> {
    let dir = library::root(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Review>();
        let plan = state
            .latest
            .lock()
            .map_err(|e| e.to_string())?
            .take()
            .filter(|p| p.id == id && p.library == dir)
            .ok_or("Review the current recordings again.")?;
        apply(&plan, names, || state.current(id) && idle(&window))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    fn setup() -> (tempfile::TempDir, Preview) {
        let temp = tempfile::tempdir().unwrap();
        let library = temp.path().join("library");
        let backup = temp.path().join("backup");
        for dir in [&library, &backup] {
            fs::create_dir(dir).unwrap();
        }
        (
            temp,
            Preview {
                id: 7,
                folder: "Test".into(),
                library,
                backup,
                cutoff: 1_700_000_000,
                items: vec![],
            },
        )
    }
    fn put(plan: &Preview, name: &str, age: u64) {
        let path = plan.library.join(name);
        fs::write(&path, b"test video").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(plan.cutoff - age))
            .unwrap();
        fs::copy(path, plan.backup.join(name)).unwrap();
    }
    #[test]
    fn review_excludes_recent_missing_linked_and_changed_copies() {
        let (_temp, p) = setup();
        for name in [
            "valid.mp4",
            "audio.m4a",
            "empty.webm",
            "hard.mp4",
            "missing.mp4",
            "unrelated.mp4",
            "pic.png",
        ] {
            put(&p, name, 1);
        }
        put(&p, "boundary.mp4", 0);
        fs::write(p.library.join("empty.webm"), []).unwrap();
        fs::remove_file(p.backup.join("missing.mp4")).unwrap();
        fs::remove_file(p.backup.join("hard.mp4")).unwrap();
        fs::hard_link(p.library.join("hard.mp4"), p.backup.join("hard.mp4")).unwrap();
        fs::write(p.backup.join("unrelated.mp4"), b"other data").unwrap();
        #[cfg(unix)]
        {
            put(&p, "alias.mp4", 1);
            fs::remove_file(p.backup.join("alias.mp4")).unwrap();
            std::os::unix::fs::symlink(p.library.join("alias.mp4"), p.backup.join("alias.mp4"))
                .unwrap();
        }
        assert!(directories(&p.library, &p.library).is_err());
        assert!(inspect(p.clone(), || false).is_err());
        let reviewed = inspect(p, || true).unwrap();
        assert_eq!(reviewed.items.len(), 1);
        assert_eq!(reviewed.items[0].name, "valid.mp4");
        assert!(reviewed.library.join("valid.mp4").is_file());
    }
    #[test]
    fn confirm_rechecks_each_copy_and_preserves_backups_and_restore() {
        let (_temp, p) = setup();
        for name in ["changed.mp4", "keep.webm", "move.mp4", "missing.webm"] {
            put(&p, name, 86400);
        }
        let plan = inspect(p, || true).unwrap();
        fs::write(plan.backup.join("changed.mp4"), b"other data").unwrap();
        fs::remove_file(plan.backup.join("missing.webm")).unwrap();
        assert!(apply(&plan, vec!["../unreviewed.mp4".into()], || true).is_err());
        assert!(apply(&plan, vec!["move.mp4".into()], || false)
            .unwrap()
            .is_empty());
        let result = apply(
            &plan,
            vec![
                "changed.mp4".into(),
                "move.mp4".into(),
                "missing.webm".into(),
            ],
            || true,
        )
        .unwrap();
        assert_eq!(result, ["move.mp4"]);
        for name in ["changed.mp4", "keep.webm", "missing.webm"] {
            assert!(plan.library.join(name).exists());
        }
        assert_eq!(
            fs::read(plan.backup.join("move.mp4")).unwrap(),
            b"test video"
        );
        media::change(&plan.library, "move.mp4", "restore", "").unwrap();
        assert_eq!(
            fs::read(plan.library.join("move.mp4")).unwrap(),
            b"test video"
        );
    }
    #[test]
    fn age_options_and_cancellation() {
        for days in [7, 30, 90] {
            assert_eq!(
                deadline(days, 10000000).unwrap(),
                10000000 - u64::from(days) * 86400
            );
        }
        assert!(deadline(0, 1).is_err());
        let state = Review::default();
        let id = state.reset().unwrap();
        assert!(state.current(id));
        state.reset().unwrap();
        assert!(!state.current(id));
    }

    #[test]
    fn partial_blocks_and_collisions_preserve_originals() {
        let (_temp, p) = setup();
        let name = "long.mp4";
        let path = p.library.join(name);
        let mut data = vec![41; 524289];
        fs::write(&path, &data).unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(p.cutoff - 1))
            .unwrap();
        *data.last_mut().unwrap() = 42;
        fs::write(p.backup.join(name), &data).unwrap();
        assert!(inspect(p.clone(), || true).unwrap().items.is_empty());
        fs::copy(&path, p.backup.join(name)).unwrap();
        let count = std::cell::Cell::new(0);
        assert!(inspect(p.clone(), || {
            count.set(count.get() + 1);
            count.get() < 4
        })
        .unwrap()
        .items
        .is_empty());
        let reviewed = inspect(p, || true).unwrap();
        assert_eq!(reviewed.items.len(), 1);
        let bin = reviewed.library.join(".OwnScreen-Trash");
        fs::create_dir(&bin).unwrap();
        fs::write(bin.join(name), b"keep").unwrap();
        assert!(apply(&reviewed, vec![name.into()], || true)
            .unwrap()
            .is_empty());
        assert_eq!(fs::read(bin.join(name)).unwrap(), b"keep");
        assert!(path.exists());
    }
}
