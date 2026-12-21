// The release verification key is pinned at compile time. No runtime key,
// download URL, installer path or executable command comes from the webview.
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};

const RELEASES: &str = "https://github.com/Sternberg-Consulting-DE/ownscreen/releases";
const MAX_PACKAGE: u64 = 512 * 1024 * 1024;
const MAX_MANIFEST: usize = 16384;
const INVALID: &str = "The desktop release signature or metadata is invalid.";
const NETWORK: &str =
    "Cannot retrieve the desktop release. Check your connection or try again later.";
const DISABLED: &str = "This build has no trusted update key. Signed updates are disabled.";
const DAMAGED: &str = "Installer verification failed. The download was discarded.";
const DISK: &str = "Cannot save the installer in Downloads. Check access and free space.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    product: String,
    version: String,
    packages: BTreeMap<String, Package>,
}
#[derive(Deserialize, Serialize, Clone, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
struct Package {
    bytes: u64,
    sha256: String,
}
#[derive(Serialize, PartialEq, Debug)]
pub struct Offer {
    version: String,
    filename: String,
    package: Package,
}

fn key(encoded: Option<&str>) -> Result<VerifyingKey, String> {
    let bytes: [u8; 32] = STANDARD
        .decode(encoded.ok_or(DISABLED)?)
        .map_err(|_| DISABLED)?
        .try_into()
        .map_err(|_| DISABLED)?;
    let key = VerifyingKey::from_bytes(&bytes).map_err(|_| DISABLED)?;
    if key.is_weak() {
        return Err(DISABLED.into());
    }
    Ok(key)
}

fn platform(os: &str, arch: &str) -> Result<String, String> {
    let ext = match os {
        "macos" => "dmg",
        "linux" => "deb",
        "windows" => "exe",
        _ => return Err(INVALID.into()),
    };
    let cpu = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err(INVALID.into()),
    };
    Ok(format!("{os}-{cpu}.{ext}"))
}

fn verify(
    bytes: &[u8],
    public: &VerifyingKey,
    target: &str,
    current: &str,
) -> Result<Option<Offer>, String> {
    if bytes.len() > MAX_MANIFEST {
        return Err(INVALID.into());
    }
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    let data = STANDARD.decode(envelope.payload).map_err(|_| INVALID)?;
    let signature =
        Signature::from_slice(&STANDARD.decode(envelope.signature).map_err(|_| INVALID)?)
            .map_err(|_| INVALID)?;
    public
        .verify_strict(&data, &signature)
        .map_err(|_| INVALID)?;
    let release: Release = serde_json::from_slice(&data).map_err(|_| INVALID)?;
    let version = Version::parse(&release.version).map_err(|_| INVALID)?;
    if release.product != "com.sternberg-consulting.ownscreen"
        || !version.pre.is_empty()
        || !version.build.is_empty()
    {
        return Err(INVALID.into());
    }
    if version <= Version::parse(current).map_err(|_| INVALID)? {
        return Ok(None);
    }
    let package = release
        .packages
        .get(target)
        .ok_or("No installer for this computer in this release.")?;
    if !(1..=MAX_PACKAGE).contains(&package.bytes)
        || package.sha256.len() != 64
        || !package
            .sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(INVALID.into());
    }
    Ok(Some(Offer {
        version: version.to_string(),
        filename: format!("OwnScreen-v{version}-{target}"),
        package: package.clone(),
    }))
}

async fn get(client: &reqwest::Client, url: String) -> Result<reqwest::Response, String> {
    let response = client.get(url).send().await.map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK.into());
    }
    Ok(response)
}
async fn check() -> Result<Option<Offer>, String> {
    let public = key(option_env!("OWNSCREEN_UPDATE_PUBLIC_KEY"))?;
    let target = platform(std::env::consts::OS, std::env::consts::ARCH)?;
    read_release(
        &client(20)?,
        RELEASES,
        &public,
        &target,
        env!("CARGO_PKG_VERSION"),
    )
    .await
}

async fn read_release(
    client: &reqwest::Client,
    base: &str,
    public: &VerifyingKey,
    target: &str,
    current: &str,
) -> Result<Option<Offer>, String> {
    let mut response = get(
        client,
        format!("{base}/latest/download/OwnScreen-desktop.json"),
    )
    .await?;
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if data.len() + chunk.len() > MAX_MANIFEST {
            return Err(INVALID.into());
        }
        data.extend_from_slice(&chunk);
    }
    verify(&data, public, target, current)
}

fn client(seconds: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(seconds))
        .redirect(reqwest::redirect::Policy::limited(5))
        .user_agent(concat!("OwnScreen/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| NETWORK.into())
}

struct Download {
    file: tempfile::NamedTempFile,
    hash: Sha256,
    size: u64,
}
impl Download {
    fn new(dir: &Path) -> Result<Self, String> {
        Ok(Self {
            file: tempfile::NamedTempFile::new_in(dir).map_err(|_| DISK)?,
            hash: Sha256::new(),
            size: 0,
        })
    }
    fn append(&mut self, data: &[u8], limit: u64) -> Result<(), String> {
        self.size += data.len() as u64;
        if self.size > limit {
            return Err(DAMAGED.into());
        }
        self.file.write_all(data).map_err(|_| DISK)?;
        self.hash.update(data);
        Ok(())
    }
    fn finish(self, dir: &Path, offer: &Offer) -> Result<PathBuf, String> {
        let expected = &offer.package;
        if self.size != expected.bytes
            || self
                .hash
                .finalize()
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
                != expected.sha256
        {
            return Err(DAMAGED.into());
        }
        let dest = dir.join(&offer.filename);
        self.file.as_file().sync_all().map_err(|_| DISK)?;
        self.file
            .persist_noclobber(&dest)
            .map_err(|_| "Cannot save the installer. Existing files are never overwritten.")?;
        Ok(dest)
    }
}

#[tauri::command]
pub async fn check_update(window: WebviewWindow) -> Result<Option<Offer>, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    check().await
}

#[tauri::command]
pub async fn download_update(
    window: WebviewWindow,
    version: String,
    sha256: String,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let dir = window.path().download_dir().map_err(|_| DISK)?;
    save_release(
        &client(300)?,
        RELEASES,
        dir,
        check().await?,
        version,
        sha256,
    )
    .await
}
async fn save_release(
    client: &reqwest::Client,
    base: &str,
    dir: PathBuf,
    offer: Option<Offer>,
    version: String,
    sha256: String,
) -> Result<String, String> {
    let changed = "The release changed. Check for updates again.";
    let offer = offer.ok_or(changed)?;
    if offer.version != version || offer.package.sha256 != sha256 {
        return Err(changed.into());
    }
    if fs2::available_space(&dir).map_err(|_| DISK)? < offer.package.bytes + 16_777_216 {
        return Err(DISK.into());
    }
    let mut tmp = Download::new(&dir)?;
    let url = format!("{base}/download/v{}/{}", offer.version, offer.filename);
    let mut response = get(client, url).await?;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        tmp.append(&chunk, offer.package.bytes)?;
    }
    let saved = tauri::async_runtime::spawn_blocking(move || tmp.finish(&dir, &offer))
        .await
        .map_err(|_| DISK)??;
    Ok(saved.display().to_string())
}

#[cfg(test)]
mod tests;
