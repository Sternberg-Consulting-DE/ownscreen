// Rclone owns the credentials. Only account labels and provider types reach the UI.
use crate::{
    assistant::program,
    library::{resolve, root},
};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::time::timeout;
#[derive(Deserialize, Serialize, PartialEq, Debug)]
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
async fn copy(path: &Path, target: &str) -> Result<(), String> {
    let status = timeout(
        Duration::from_secs(7200),
        program("rclone")?
            .args([
                "copyto",
                "--immutable",
                "--checksum",
                "--ask-password=false",
                "--",
            ])
            .arg(path)
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status(),
    )
    .await
    .map_err(|_| "Upload timed out. Check the destination.")?
    .map_err(|_| "Cannot start rclone.")?;
    if !status.success() {
        return Err("Upload failed. Check the connection, access and whether a different file already exists.".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn upload_recording(
    window: WebviewWindow,
    name: String,
    remote: Remote,
    folder: String,
) -> Result<(), String> {
    let path = resolve(&root(&window)?, &name)?;
    let relative = destination(&folder, &name)?;
    if !accounts().await?.contains(&remote) {
        return Err("Choose an available account.".into());
    }
    copy(&path, &format!("{}:{relative}", remote.name)).await
}
#[cfg(test)]
mod tests {
    use super::*;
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
            copy(&path, target.to_str().unwrap()).await.unwrap();
            assert_eq!(std::fs::read(&target).unwrap(), b"fixture");
            std::fs::write(&path, b"changed").unwrap();
            assert!(copy(&path, target.to_str().unwrap()).await.is_err());
            assert_eq!(std::fs::read(&target).unwrap(), b"fixture");
        });
    }
}
