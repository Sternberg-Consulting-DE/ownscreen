// Immutable multilingual whisper.cpp weights. Only these public files can be
// fetched. The download never receives recording names, audio or credentials.
use crate::assistant::program;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
};
use tauri::{Manager, WebviewWindow};
use tokio::{io::AsyncReadExt, task::AbortHandle};

const REV: &str = "5359861c739e955e79d9a303bcbc70fb988958b1";
struct Model {
    id: &'static str,
    bytes: u64,
    digest: &'static str,
}
const MODELS: [Model; 3] = [
    Model {
        id: "tiny",
        bytes: 77691713,
        digest: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21",
    },
    Model {
        id: "base",
        bytes: 147951465,
        digest: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    },
    Model {
        id: "small",
        bytes: 487601967,
        digest: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    },
];
static DOWNLOAD: Mutex<Option<AbortHandle>> = Mutex::new(None);
const MISSING: &str = "Choose a local speech model in Settings.";
const BUSY: &str = "Wait for transcription or the current download to finish.";
fn lookup(id: &str) -> Result<&'static Model, String> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| "Unknown speech model".into())
}
fn directory(window: &WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let dir = window
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("speech-models");
    if let Ok(info) = dir.symlink_metadata() {
        if !info.is_dir() {
            return Err("Invalid speech model folder".into());
        }
    }
    Ok(dir)
}
fn selected(dir: &Path) -> Result<Option<&'static Model>, String> {
    let file = dir.join("selected");
    match file.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && m.len() <= 16 => {
            lookup(&fs::read_to_string(file).map_err(|_| MISSING)?).map(Some)
        }
        _ => Err(MISSING.into()),
    }
}
pub(super) fn resolve(window: &WebviewWindow, library: &Path) -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("OWNSCREEN_WHISPER_MODEL") {
        return Ok(path.into());
    }
    let dir = directory(window)?;
    if let Some(model) = selected(&dir)? {
        if !model.installed(&dir) {
            return Err(MISSING.into());
        }
        return Ok(model.file(&dir));
    }
    Ok(library.join("ggml.bin"))
}

fn checksum(digest: Sha256) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(64);
    for byte in digest.finalize() {
        write!(result, "{byte:02x}").unwrap();
    }
    result
}

impl Model {
    fn file(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.bin", self.id))
    }
    fn receipt(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.sha256", self.id))
    }
    fn installed(&self, dir: &Path) -> bool {
        self.file(dir)
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == self.bytes)
            && self
                .receipt(dir)
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() == 64)
            && fs::read_to_string(self.receipt(dir)).is_ok_and(|s| s == self.digest)
    }
    fn activate(&self, dir: &Path) -> Result<(), String> {
        if !self.installed(dir) {
            return Err(MISSING.into());
        }
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        tmp.write_all(self.id.as_bytes())
            .map_err(|e| e.to_string())?;
        tmp.persist(dir.join("selected"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    fn remove(&self, dir: &Path) -> Result<(), String> {
        if !self.installed(dir) {
            return Err("Only installed OwnScreen models can be removed.".into());
        }
        let mut source = fs::File::open(self.file(dir)).map_err(|e| e.to_string())?;
        let mut digest = Sha256::new();
        let mut buffer = vec![0; 65536];
        loop {
            let n = std::io::Read::read(&mut source, &mut buffer).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            digest.update(&buffer[..n]);
        }
        if checksum(digest) != self.digest {
            return Err("Model changed. No file removed.".into());
        }
        drop(source);
        if selected(dir)?.is_some_and(|m| m.id == self.id) {
            fs::remove_file(dir.join("selected")).map_err(|e| e.to_string())?;
        }
        fs::remove_file(self.file(dir)).map_err(|e| e.to_string())?;
        fs::remove_file(self.receipt(dir)).map_err(|e| e.to_string())
    }
    async fn download(&self, dir: &Path, progress: impl Fn(u64)) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        if self.file(dir).try_exists().map_err(|e| e.to_string())?
            || self.receipt(dir).try_exists().map_err(|e| e.to_string())?
        {
            return Err("Model files already exist. Nothing was replaced.".into());
        }
        if fs2::available_space(dir).map_err(|e| e.to_string())? < self.bytes + 16_777_216 {
            return Err("Insufficient disk space for this model.".into());
        }
        let url = format!(
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/{REV}/ggml-{}.bin",
            self.id
        );
        let mut child = program("curl")?
            .args([
                "-q",
                "--silent",
                "--fail",
                "--location",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--connect-timeout",
                "20",
                "--max-time",
                "1800",
                "--max-filesize",
                &self.bytes.to_string(),
                &url,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Cannot start curl")?;
        let mut pipe = child.stdout.take().ok_or("No model data")?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        let mut digest = Sha256::new();
        let mut buffer = vec![0; 65536];
        let mut count = 0u64;
        let mut reported = 0;
        loop {
            let n = pipe.read(&mut buffer).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            count += n as u64;
            if count > self.bytes {
                return Err("Unexpected model size".into());
            }
            digest.update(&buffer[..n]);
            tmp.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
            let percent = count * 100 / self.bytes;
            if percent > reported {
                reported = percent;
                progress(percent);
            }
        }
        if !child.wait().await.map_err(|e| e.to_string())?.success() || count != self.bytes {
            return Err("Incomplete model download. Check your connection and retry.".into());
        }
        if checksum(digest) != self.digest {
            return Err("Model checksum mismatch.".into());
        }
        let mut receipt = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        receipt
            .write_all(self.digest.as_bytes())
            .map_err(|e| e.to_string())?;
        tmp.persist_noclobber(self.file(dir))
            .map_err(|e| e.to_string())?;
        if let Err(e) = receipt.persist_noclobber(self.receipt(dir)) {
            let _ = fs::remove_file(self.file(dir));
            return Err(e.to_string());
        }
        self.activate(dir)
    }
}

#[tauri::command]
pub fn speech_models(window: WebviewWindow) -> Result<serde_json::Value, String> {
    let dir = directory(&window)?;
    let selected = selected(&dir)?.map(|m| m.id);
    let external = std::env::var_os("OWNSCREEN_WHISPER_MODEL").is_some();
    let items = MODELS
        .iter()
        .map(|m| serde_json::json!({"id":m.id,"bytes":m.bytes,"installed":m.installed(&dir)}))
        .collect::<Vec<_>>();
    Ok(
        serde_json::json!({"items":items,"selected":selected,"external":external,"whisper":program("whisper-cli").is_ok(),"ffmpeg":program("ffmpeg").is_ok()}),
    )
}

#[tauri::command]
pub async fn manage_speech_model(
    window: WebviewWindow,
    action: String,
    id: String,
    progress: tauri::ipc::Channel<u64>,
) -> Result<(), String> {
    let dir = directory(&window)?;
    let model = lookup(&id)?;
    let task = {
        let mut download = DOWNLOAD.lock().map_err(|_| BUSY)?;
        if action == "cancel" {
            if let Some(task) = download.as_ref() {
                task.abort();
            }
            return Ok(());
        }
        if download.as_ref().is_some_and(|job| !job.is_finished()) {
            return Err(BUSY.into());
        }
        if std::env::var_os("OWNSCREEN_WHISPER_MODEL").is_some() && action != "remove" {
            return Err("A custom model is configured.".into());
        }
        let task = match action.as_str() {
            "download" => tokio::spawn(async move {
                model
                    .download(&dir, |n| {
                        let _ = progress.send(n);
                    })
                    .await
            }),
            "activate" => return model.activate(&dir),
            "remove" => tokio::task::spawn_blocking(move || {
                let _guard = super::ENGINE.try_lock().map_err(|_| BUSY)?;
                if super::automatic::busy() {
                    return Err(BUSY.into());
                }
                model.remove(&dir)
            }),
            _ => return Err("Unknown model action".into()),
        };
        *download = Some(task.abort_handle());
        task
    };
    task.await.map_err(|_| "Model operation cancelled.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserve_external_and_modified_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let model = Model {
            id: "test",
            bytes: 3,
            digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        assert!(lookup("../ggml").is_err());
        assert!(selected(dir).unwrap().is_none());
        fs::write(model.file(dir), "abc").unwrap();
        assert!(model.remove(dir).is_err());
        assert!(model.activate(dir).is_err());
        fs::write(model.receipt(dir), model.digest).unwrap();
        fs::write(model.file(dir), "xyz").unwrap();
        assert!(model.remove(dir).is_err());
        assert_eq!(fs::read(model.file(dir)).unwrap(), b"xyz");
        fs::write(model.file(dir), "abc").unwrap();
        model.remove(dir).unwrap();
        assert!(!model.file(dir).exists());
    }

    #[test]
    fn download_verify_use_and_remove() {
        if std::env::var_os("OWNSCREEN_TEST_DOWNLOAD").is_none() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let model = lookup("tiny").unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            model.download(dir, |_| {}).await.unwrap();
            assert!(model.installed(dir));
            assert_eq!(selected(dir).unwrap().unwrap().id, "tiny");
            assert!(model.download(dir, |_| {}).await.is_err());
            let path = PathBuf::from(std::env::var_os("OWNSCREEN_TEST_SPEECH").unwrap())
                .join("fixture.mp4");
            let text = super::super::transcribe(
                &path,
                &model.file(dir),
                "en",
                false,
                super::super::Input::Mix,
                |_| {},
            )
            .await
            .unwrap();
            assert!(text.to_lowercase().contains("monday"));
            model.remove(dir).unwrap();
            assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
        });
    }
}
