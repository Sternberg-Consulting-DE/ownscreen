// The WebView can request sharing only for the last completed upload. It
// never supplies a remote path, link arguments or account credentials.
use super::{accounts, program, resolve, root, Remote};
use serde::Deserialize;
use std::{path::PathBuf, process::Stdio, sync::Mutex, time::Duration};
use tauri::WebviewWindow;
use tokio::time::timeout;

#[derive(Clone)]
struct Upload {
    source: PathBuf,
    name: String,
    remote: Remote,
    relative: String,
}
static LAST: Mutex<(u64, Option<Upload>)> = Mutex::new((0, None));

pub(super) fn remember(
    source: PathBuf,
    name: String,
    remote: Remote,
    relative: String,
) -> Result<u64, String> {
    let mut last = LAST.lock().map_err(|e| e.to_string())?;
    last.0 += 1;
    last.1 = Some(Upload {
        source,
        name,
        remote,
        relative,
    });
    Ok(last.0)
}
fn lookup(id: u64) -> Result<Upload, String> {
    let last = LAST.lock().map_err(|e| e.to_string())?;
    last.1
        .as_ref()
        .filter(|_| last.0 == id)
        .cloned()
        .ok_or_else(|| "Upload this file again before sharing.".into())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Organization,
    Anyone,
}

fn target(upload: &Upload, access: Access) -> Result<String, String> {
    // Connection-string options override stored defaults, including edit links.
    let options = match (upload.remote.kind.as_str(), access) {
        ("onedrive", Access::Organization) => "link_scope=organization,link_type=view",
        ("onedrive", Access::Anyone) => "link_scope=anonymous,link_type=view",
        ("drive", Access::Anyone) => "skip_shortcuts=true",
        _ => return Err("This account does not support the selected access.".into()),
    };
    Ok(format!(
        "{},{options}:{}",
        upload.remote.name, upload.relative
    ))
}

const CHECK: &str =
    "Could not verify the uploaded file. Check its name, contents and account before retrying.";
const DENIED: &str = "No link confirmed. Check sharing permissions and existing links in your cloud account before retrying.";

#[derive(Deserialize)]
struct Info {
    #[serde(rename = "IsDir")]
    directory: bool,
    #[serde(rename = "Size")]
    size: u64,
    #[serde(rename = "Hashes")]
    hashes: std::collections::HashMap<String, String>,
    #[serde(rename = "Name")]
    name: String,
}
fn info(data: &[u8], name: &str) -> Result<Info, String> {
    let file: Info = serde_json::from_slice(data).map_err(|_| CHECK)?;
    if file.directory || file.name != name || file.size == 0 {
        return Err(CHECK.into());
    }
    Ok(file)
}
fn fingerprint(file: &Info) -> Result<(&str, &str), String> {
    for (algorithm, len) in [("sha256", 64), ("sha1", 40), ("md5", 32), ("quickxor", 40)] {
        if let Some(value) = file.hashes.get(algorithm) {
            if value.len() == len && value.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Ok((algorithm, value));
            }
        }
    }
    Err(CHECK.into())
}
async fn run(args: &[&str], seconds: u64, reason: &str) -> Result<Vec<u8>, String> {
    let output = timeout(
        Duration::from_secs(seconds),
        program("rclone")?
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output(),
    )
    .await
    .map_err(|_| reason)?
    .map_err(|_| reason)?;
    if !output.status.success() {
        return Err(reason.into());
    }
    Ok(output.stdout)
}
fn link(bytes: &[u8], provider: &str) -> Result<String, String> {
    let raw = std::str::from_utf8(bytes).map_err(|_| DENIED)?.trim();
    let url = tauri::Url::parse(raw).map_err(|_| DENIED)?;
    let host = url.host_str().unwrap_or_default();
    let allowed = match provider {
        "drive" => host == "drive.google.com",
        "onedrive" => {
            matches!(host, "1drv.ms" | "onedrive.live.com" | "api.onedrive.com")
                || host.ends_with(".sharepoint.com")
                || host.ends_with(".1drv.ms")
        }
        _ => false,
    };
    if !allowed
        || url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
        || url.path() == "/"
    {
        return Err(DENIED.into());
    }
    Ok(raw.to_owned())
}
#[tauri::command]
pub async fn cloud_link(window: WebviewWindow, id: u64, access: Access) -> Result<String, String> {
    let dir = root(&window)?;
    let upload = lookup(id)?;

    if resolve(&dir, &upload.name)? != upload.source || !accounts().await?.contains(&upload.remote)
    {
        return Err(CHECK.into());
    }
    grant(&upload, id, access, run).await
}
async fn grant(
    upload: &Upload,
    id: u64,
    access: Access,
    execute: impl AsyncFn(&[&str], u64, &str) -> Result<Vec<u8>, String>,
) -> Result<String, String> {
    let destination = target(upload, access)?;
    let dest = destination.as_str();
    // Hash the local original only on an explicit share request. Refuse folders,
    // missing hashes, replacements and account changes before granting access.
    let remote_args = [
        "lsjson",
        "--stat",
        "--hash",
        "--ask-password=false",
        "--",
        dest,
    ];
    let remote = info(&execute(&remote_args, 45, CHECK).await?, &upload.name)?;
    let (algorithm, expected) = fingerprint(&remote)?;
    let path = upload.source.to_str().ok_or(CHECK)?;
    let local = info(
        &execute(
            &[
                "lsjson",
                "--stat",
                "--hash-type",
                algorithm,
                "--ask-password=false",
                "--",
                path,
            ],
            1800,
            CHECK,
        )
        .await?,
        &upload.name,
    )?;
    if local.size != remote.size || fingerprint(&local)? != (algorithm, expected) {
        return Err(CHECK.into());
    }
    // Large files take time to read. Check the remote again immediately before
    // the permission change so a replacement during hashing fails closed.
    let current = info(&execute(&remote_args, 45, CHECK).await?, &upload.name)?;
    if current.size != remote.size || fingerprint(&current)? != (algorithm, expected) {
        return Err(CHECK.into());
    }
    lookup(id)?;
    // Repeat critical options as CLI flags. An older rclone that does not
    // understand organization scope must fail instead of using its public default.
    let mut args = vec!["link"];
    if upload.remote.kind == "onedrive" {
        args.push(match access {
            Access::Organization => "--onedrive-link-scope=organization",
            Access::Anyone => "--onedrive-link-scope=anonymous",
        });
        args.push("--onedrive-link-type=view");
    } else {
        args.push("--drive-skip-shortcuts");
    }
    args.extend([
        "--ask-password=false",
        "--retries",
        "1",
        "--low-level-retries",
        "1",
        "--",
        dest,
    ]);
    let output = execute(&args, 60, DENIED).await?;
    link(&output, &upload.remote.kind)
}

fn mail_link(recipient: &str, url: &str) -> Result<String, String> {
    let invalid = "Enter one email address without a display name.";
    let (user, domain) = recipient.split_once('@').ok_or(invalid)?;
    if recipient.len() > 254
        || user.is_empty()
        || user.len() > 64
        || user.starts_with('.')
        || user.ends_with('.')
        || user.contains("..")
        || !user
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
        || !domain.contains('.')
        || domain.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
    {
        return Err(invalid.into());
    }
    let checked = link(url.as_bytes(), "drive").or_else(|_| link(url.as_bytes(), "onedrive"))?;
    let mut draft = tauri::Url::parse(&format!("mailto:{recipient}")).map_err(|_| invalid)?;
    draft
        .query_pairs_mut()
        .append_pair("subject", "OwnScreen recording")
        .append_pair("body", &checked);
    let (to, query) = draft.as_str().split_once('?').ok_or(invalid)?;
    Ok(format!("{to}?{}", query.replace('+', "%20")))
}

#[tauri::command]
pub async fn link_draft(
    window: WebviewWindow,
    recipient: String,
    url: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    crate::feedback::open_draft(mail_link(&recipient, &url)?).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn mail_recipient_and_link_are_separate() {
        let link = "https://drive.google.com/open?id=abc+xyz&bcc=other";
        let draft = super::mail_link("test+demo@example.org", link).unwrap();
        let parsed = tauri::Url::parse(&draft).unwrap();
        assert_eq!(parsed.path(), "test+demo@example.org");
        assert_eq!(parsed.query_pairs().count(), 2);
        assert_eq!(parsed.query_pairs().last().unwrap().1, link);
        for address in [
            "a@example.org,b@example.org",
            "a@a.example?bcc=other",
            "a%0d@example.org",
            "user@example.org\n",
            "a@a..org",
            "@example.org",
            "a@-b.net",
        ] {
            assert!(super::mail_link(address, link).is_err());
        }
        assert!(super::mail_link("a@example.org", "https://example.org/other").is_err());
    }

    use super::*;
    #[test]
    fn validate_provider_results() {
        for raw in [
            "http://drive.google.com/open?id=1",
            "https://drive.google.com.evil.example/a",
            "https://name@drive.google.com/open?id=1",
            "https://drive.google.com/a\nwarning",
            "https://example.sharepoint.com/foo",
        ] {
            assert_eq!(link(raw.as_bytes(), "drive").unwrap_err(), DENIED);
        }
        assert!(link(b"https://drive.google.com/open?id=abc\n", "drive").is_ok());
        assert!(link(b"https://example.sharepoint.com/demo", "onedrive").is_ok());
        assert!(link(b"https://1drv.ms/v/demo", "onedrive").is_ok());
        assert!(link(b"https://fake-sharepoint.com/a", "onedrive").is_err());
        for value in [
            r#"{"Name":"a.mp4","IsDir":true,"Size":8,"Hashes":{}}"#,
            r#"{"Name":"b.mp4","IsDir":false,"Size":8,"Hashes":{}}"#,
            "bad",
        ] {
            assert!(info(value.as_bytes(), "a.mp4").is_err());
        }
    }
    #[test]
    fn share_only_verified_last_upload() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async{
            let remote=Remote{name:"Test Drive".into(),kind:"onedrive".into()};
            let id=remember("/demo/a.mp4".into(),"a.mp4".into(),remote,"Work/a.mp4".into()).unwrap();
            assert!(lookup(id-1).is_err());
            let mut item=lookup(id).unwrap();
            let dest=target(&item,Access::Organization).unwrap();
            assert_eq!(dest,"Test Drive,link_scope=organization,link_type=view:Work/a.mp4");
            assert!(target(&item,Access::Anyone).unwrap().contains("link_scope=anonymous,link_type=view"));
            for failure in ["local","replaced","nohash","denied","success"] {
                let count=std::cell::Cell::new(0);
                let result=grant(&item,id,Access::Organization,async |args,_,reason|{
                    let step=count.get()+1;
                    count.set(step);
                    if step==4{
                        assert_eq!(args[0],"link");
                        assert!(args.contains(&"--onedrive-link-scope=organization"));
                        assert!(args.contains(&"--onedrive-link-type=view"));
                        assert_eq!(args.last(),Some(&dest.as_str()));
                        assert_eq!(reason,DENIED);
                        if failure=="denied" {return Err(reason.to_string());}
                        return Ok(b"https://example.sharepoint.com/view/demo".to_vec());
                    }
                    assert_eq!(args[0],"lsjson");
                    if step==2 {
                        assert_eq!(args.last(),Some(&"/demo/a.mp4"));
                        assert!(args.contains(&"quickxor"));
                    }else{
                        assert_eq!(args.last(),Some(&dest.as_str()));
                    }
                    let hash=match (step,failure) {
                        (1,"nohash")=>String::new(),
                        (2,"local")|(3,"replaced")=>"b".repeat(40),
                        _=>"a".repeat(40)
                    };
                    Ok(serde_json::to_vec(&serde_json::json!({"IsDir":false,"Size":8,"Name":"a.mp4","Hashes":{"quickxor":hash}})).unwrap())
                }).await;
                assert_eq!(count.get(),match failure {"nohash"=>1,"local"=>2,"replaced"=>3,_=>4});
                if failure=="success" {assert_eq!(result.unwrap(),"https://example.sharepoint.com/view/demo");}
                else {assert_eq!(result.unwrap_err(),if failure=="denied"{DENIED}else{CHECK});}
            }
            item.remote.kind="drive".into();
            assert!(target(&item,Access::Organization).is_err());
            assert_eq!(target(&item,Access::Anyone).unwrap(),"Test Drive,skip_shortcuts=true:Work/a.mp4");
        });
    }
}
