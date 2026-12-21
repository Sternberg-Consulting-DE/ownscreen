// Rclone owns the credentials. Only account labels and provider types reach the UI.
pub mod share;
use crate::{assistant::program, library::root, media::file as resolve};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::time::timeout;
#[derive(Clone, Deserialize, Serialize, PartialEq, Debug)]
pub struct Remote {
    name: String,
    #[serde(rename = "type")]
    kind: String,
}
fn accounts_json(bytes: &[u8]) -> Result<Vec<Remote>, String> {
    let mut items: Vec<Remote> = serde_json::from_slice(bytes)
        .map_err(|_| "Update rclone to support JSON account lists.")?;
    items.retain(|item| {
        matches!(item.kind.as_str(), "drive" | "onedrive")
            && !item.name.is_empty()
            && !item.name.starts_with('-')
            && item
                .name
                .chars()
                .all(|c| c.is_alphanumeric() || " _-.".contains(c))
    });
    Ok(items)
}
async fn accounts() -> Result<Vec<Remote>, String> {
    let out = timeout(
        Duration::from_secs(15),
        program("rclone")?
            .args(["listremotes", "--json", "--ask-password=false"])
            .stdin(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| "Account check timed out.")?
    .map_err(|_| "Cannot start rclone.")?;
    if !out.status.success() {
        return Err("Check your rclone configuration.".into());
    }
    accounts_json(&out.stdout)
}
#[tauri::command]
pub async fn cloud_accounts(window: WebviewWindow) -> Result<Vec<Remote>, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    accounts().await
}
fn destination(folder: &str, name: &str) -> Result<String, String> {
    if folder.len() > 320
        || folder.split('/').any(|part| {
            part.is_empty()
                || matches!(part, "." | "..")
                || part.trim() != part
                || part
                    .chars()
                    .any(|c| c.is_control() || r#"\:*?"<>|"#.contains(c))
        })
    {
        return Err("Choose a relative folder such as OwnScreen/Meetings.".into());
    }
    Ok(format!("{folder}/{name}"))
}
// rclone logs may contain private paths and account information. Only a
// percentage crosses IPC. Reserve completion for a successful process exit.
fn percent(line: &[u8]) -> Option<u8> {
    let log: serde_json::Value = serde_json::from_slice(line).ok()?;
    let stats = log.get("stats")?;
    let size = stats.get("totalBytes")?.as_u64()?;
    let bytes = stats.get("bytes")?.as_u64()?;
    if size == 0 {
        return None;
    }
    Some(((u128::from(bytes) * 100 / u128::from(size)).min(99)) as u8)
}
async fn copy(path: &Path, target: &str, mut report: impl FnMut(u8)) -> Result<(), String> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let mut child = program("rclone")?
        .args([
            "copyto",
            "--immutable",
            "--checksum",
            "--ask-password=false",
            "--stats=1s",
            "--stats-log-level=NOTICE",
            "--use-json-log",
            "--",
        ])
        .arg(path)
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Cannot start rclone.")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Cannot read upload statistics.")?;
    let status = timeout(Duration::from_secs(7200), async {
        let mut lines = BufReader::new(stderr).split(b'\n');
        let mut last = None;
        while let Some(line) = lines.next_segment().await? {
            if let Some(value) = percent(&line) {
                if last != Some(value) {
                    report(value);
                    last = Some(value);
                }
            }
        }
        child.wait().await
    })
    .await
    .map_err(|_| "Upload timed out. Check the destination.")?
    .map_err(|_| "Could not verify the upload.")?;
    if !status.success() {
        return Err("Upload failed. Check the connection, access and whether a different file already exists.".into());
    }
    Ok(())
}
#[derive(Deserialize)]
pub struct Selection {
    size: u64,
    modified: u64,
}
impl Selection {
    fn verify(&self, path: &Path) -> Result<(), String> {
        let meta = path.symlink_metadata().map_err(|_| "File unavailable")?;
        let stamp = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        if !meta.is_file() || meta.len() != self.size || stamp != Some(self.modified) {
            return Err("The file changed since selection. Review it in the library.".into());
        }
        Ok(())
    }
}
#[tauri::command]
pub async fn upload_recording(
    window: WebviewWindow,
    name: String,
    remote: Remote,
    folder: String,
    progress: tauri::ipc::Channel<u8>,
    selection: Option<Selection>,
) -> Result<u64, String> {
    let path = resolve(&root(&window)?, &name)?;
    let relative = destination(&folder, &name)?;
    if !accounts().await?.contains(&remote) {
        return Err("Choose an available account.".into());
    }
    if let Some(item) = &selection {
        item.verify(&path)?;
    }
    copy(&path, &format!("{}:{relative}", remote.name), |n| {
        let _ = progress.send(n);
    })
    .await?;
    if let Some(item) = &selection {
        item.verify(&path)?;
    }
    share::remember(path, name, remote, relative)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn collection_checks_local_media_before_sharing() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["test.mp4", "photo.png", "sound.m4a", "test.webm"] {
            let path = dir.path().join(name);
            std::fs::write(&path, b"sample").unwrap();
            let file = resolve(dir.path(), name).unwrap();
            let stamp = file
                .metadata()
                .unwrap()
                .modified()
                .unwrap()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs();
            let mut item = Selection {
                size: 6,
                modified: stamp,
            };
            item.verify(&file).unwrap();
            item.modified += 1;
            assert!(item.verify(&file).is_err());
            item.modified = stamp;
            std::fs::write(&file, b"changed").unwrap();
            assert!(item.verify(&file).is_err());
            std::fs::remove_file(&file).unwrap();
            assert!(item.verify(&file).is_err());
        }
        for invalid in ["../x.mp4", "private.txt", ".hidden.png"] {
            assert!(resolve(dir.path(), invalid).is_err());
        }
    }
    #[test]
    fn restrict_destination() {
        for path in [
            "/root", "../a", "a/../b", "a:b", "./x", "a\\b", "x//y", "x/",
        ] {
            assert!(destination(path, "a.mp4").is_err())
        }
        assert_eq!(
            destination("OwnScreen/März 2027", "a.mp4").unwrap(),
            "OwnScreen/März 2027/a.mp4"
        );
        let items=accounts_json(br#"[{"type":"drive","name":"My Drive","description":"secret"},{"name":"two","type":"onedrive"},{"name":"local","type":"local"},{"name":":local:","type":"drive"}]"#).unwrap();
        assert_eq!(items.len(), 2);
        assert!(!serde_json::to_string(&items).unwrap().contains("secret"));
    }
    #[test]
    fn progress_ignores_unknown_totals_and_diagnostics() {
        assert_eq!(
            percent(br#"{"msg":"secret","stats":{"bytes":13,"totalBytes":20}}"#),
            Some(65)
        );
        assert_eq!(
            percent(br#"{"stats":{"bytes":15,"totalBytes":10}}"#),
            Some(99)
        );
        assert_eq!(percent(br#"{"stats":{"bytes":0,"totalBytes":0}}"#), None);
        assert_eq!(percent(br#"{"msg":"unrelated"}"#), None);
        assert_eq!(percent(b"invalid"), None);
    }
    #[test]
    fn local_copy_only() {
        if std::env::var_os("OWNSCREEN_TEST_RCLONE").is_none() {
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            assert_eq!(accounts().await.unwrap().len(), 2);
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("a.mp4");
            std::fs::write(&path, b"fixture").unwrap();
            let target = dir.path().join("folder/b.mp4");
            let mut updates = Vec::new();
            copy(&path, target.to_str().unwrap(), |n| updates.push(n))
                .await
                .unwrap();
            assert_eq!(updates.last(), Some(&99));
            assert_eq!(std::fs::read(&target).unwrap(), b"fixture");
            std::fs::write(&path, b"changed").unwrap();
            assert!(copy(&path, target.to_str().unwrap(), |_| {}).await.is_err());
            assert_eq!(std::fs::read(&target).unwrap(), b"fixture");
        });
    }
}
