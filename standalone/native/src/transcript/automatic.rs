// A saved recording can be renamed, deleted or moved while waiting for Whisper.
// Only publish if both the original path and the recording stamp still match.
use super::{resolve, root, timeout, transcribe, Duration, Path, WebviewWindow, ENGINE};
use std::{fs, io::Write, path::PathBuf, sync::Mutex, time::UNIX_EPOCH};
use tokio::task::AbortHandle;

static JOBS: Mutex<Vec<AbortHandle>> = Mutex::new(Vec::new());

pub fn busy() -> bool {
    JOBS.lock()
        .is_ok_and(|jobs| jobs.iter().any(|job| !job.is_finished()))
}

#[tauri::command]
pub fn cancel_automatic(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    for job in JOBS.lock().map_err(|_| "Queue unavailable")?.iter() {
        job.abort();
    }
    Ok(())
}

struct Recording {
    path: PathBuf,
    output: PathBuf,
    header: String,
}
impl Recording {
    fn new(dir: &Path, path: PathBuf) -> Result<Self, String> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid recording")?;
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir())
            || path.parent() != Some(dir)
            || resolve(dir, name)? != path
        {
            return Err("The recordings folder changed.".into());
        }
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        let stamp = meta
            .modified()
            .map_err(|e| e.to_string())?
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let output = dir.join(format!("{name}.transcript.txt"));
        let header = format!("OwnScreen · {name} · {} · {stamp}\n\n", meta.len());
        Ok(Self {
            path,
            output,
            header,
        })
    }
    fn check(&self) -> Result<(), String> {
        let current = Self::new(
            self.path.parent().ok_or("Missing directory")?,
            self.path.clone(),
        )?;
        if current.header != self.header {
            return Err("Recording changed during transcription.".into());
        }
        if self.output.try_exists().map_err(|e| e.to_string())? {
            return Err("A transcript with this name already exists.".into());
        }
        Ok(())
    }
    fn publish(&self, text: &str) -> Result<String, String> {
        if text.trim().is_empty() || text.len() > 4_000_000 {
            return Err("Empty or oversized transcript.".into());
        }
        let mut tmp =
            tempfile::NamedTempFile::new_in(self.path.parent().ok_or("Missing directory")?)
                .map_err(|e| e.to_string())?;
        writeln!(tmp, "{}{text}", self.header).map_err(|e| e.to_string())?;
        self.check()?;
        tmp.persist_noclobber(&self.output)
            .map_err(|e| e.to_string())?;
        Ok(self.output.display().to_string())
    }
    fn read(&self) -> Result<String, String> {
        let invalid = "No matching automatic transcript found.";
        if !self
            .output
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 4_001_024)
        {
            return Err(invalid.into());
        }
        let saved = fs::read_to_string(&self.output).map_err(|_| invalid)?;
        saved
            .strip_prefix(&self.header)
            .map(|body| body.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| invalid.into())
    }
}

#[tauri::command]
pub async fn read_automatic(window: WebviewWindow, name: String) -> Result<String, String> {
    let dir = root(&window)?;
    Recording::new(&dir, dir.join(name))?.read()
}

async fn run(
    recording: Recording,
    model: PathBuf,
    language: String,
    timestamps: bool,
    progress: impl Fn(u64),
) -> Result<String, String> {
    let _engine = ENGINE.lock().await;
    recording.check()?;
    let text = timeout(
        Duration::from_secs(7200),
        transcribe(
            &recording.path,
            &model,
            &language,
            timestamps,
            super::Input::Background,
            progress,
        ),
    )
    .await
    .map_err(|_| "Transcription timed out")??;
    recording.publish(&text)
}

#[tauri::command]
pub async fn automatic_transcript(
    window: WebviewWindow,
    path: PathBuf,
    language: String,
    timestamps: bool,
    progress: tauri::ipc::Channel<u64>,
) -> Result<String, String> {
    let dir = root(&window)?;
    let recording = Recording::new(&dir, path)?;
    let model = super::models::resolve(&window, &dir)?;
    let job = {
        let mut jobs = JOBS.lock().map_err(|_| "Queue unavailable")?;
        jobs.retain(|j| !j.is_finished());
        if jobs.len() >= 32 {
            return Err("Transcription queue full. Use Notes to retry.".into());
        }
        let job = tokio::spawn(run(recording, model, language, timestamps, move |offset| {
            let _ = progress.send(offset);
        }));
        jobs.push(job.abort_handle());
        job
    };
    job.await.map_err(|e| {
        if e.is_cancelled() {
            "Transcription cancelled."
        } else {
            "Transcription interrupted."
        }
    })?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protect_recording_and_existing_text() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join("sample.m4a");
        fs::write(&path, b"original").unwrap();
        let item = Recording::new(dir, path.clone()).unwrap();
        assert!(Recording::new(&dir.join("other"), path.clone()).is_err());
        assert!(item.publish(" ").is_err());
        assert!(item.read().is_err());
        fs::write(&item.output, "personal notes").unwrap();
        assert!(item.publish("replacement").is_err());
        assert!(item.read().is_err());
        assert_eq!(fs::read_to_string(&item.output).unwrap(), "personal notes");
        fs::remove_file(&item.output).unwrap();
        fs::write(&path, b"different recording").unwrap();
        assert!(item.publish("old text").is_err());
        let item = Recording::new(dir, path.clone()).unwrap();
        item.publish("review this").unwrap();
        assert_eq!(item.read().unwrap(), "review this");
        assert!(item.publish("new").is_err());
        fs::write(&path, b"moved").unwrap();
        assert!(Recording::new(dir, path).unwrap().read().is_err());
    }

    #[test]
    fn local_queue_and_saved_transcript() {
        let Some(folder) = std::env::var_os("OWNSCREEN_TEST_SPEECH") else {
            return;
        };
        let fixture = PathBuf::from(folder);
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join("session.mp4");
        fs::copy(fixture.join("fixture.mp4"), &path).unwrap();
        let model = fixture.join("tiny.bin");
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let engine = ENGINE.lock().await;
            let blocked = tokio::spawn(run(
                Recording::new(dir, path.clone()).unwrap(),
                model.clone(),
                "en".into(),
                true,
                |_| panic!("bypassed queue"),
            ));
            tokio::task::yield_now().await;
            assert!(!blocked.is_finished());
            blocked.abort();
            assert!(blocked.await.unwrap_err().is_cancelled());
            drop(engine);
            let result = run(
                Recording::new(dir, path.clone()).unwrap(),
                model,
                "en".into(),
                true,
                |n| assert_eq!(n, 0),
            )
            .await
            .unwrap();
            let saved = Recording::new(dir, path).unwrap();
            assert_eq!(Path::new(&result), saved.output);
            let text = saved.read().unwrap();
            assert!(text.starts_with("[00:00:") && text.to_lowercase().contains("monday"));
            assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
        });
    }
}
