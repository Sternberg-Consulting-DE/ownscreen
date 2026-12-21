// A pause closes the capture device. Resume opens a fresh segment. Completed
// files stay recoverable until the final copy is safely published.
use crate::{capture, library, Config, Recorder};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, Manager, WebviewWindow};

pub struct Take {
    pub(crate) camera: crate::facecam::Camera,
    session: Option<capture::Session>,
    options: Config,
    dir: PathBuf,
    count: usize,
    pub output: PathBuf,
    elapsed: u64,
    started: Instant,
}
pub(crate) fn destination(root: &Path, name: &str, stamp: u128) -> Result<PathBuf, String> {
    let base = name.trim().trim_end_matches(".mp4").trim();
    if base.len() > 150
        || base.ends_with('.')
        || (!base.is_empty() && !library::valid(&format!("{base}.mp4")))
    {
        return Err("Choose a shorter recording name without special characters.".into());
    }
    Ok(root.join(format!(
        "{}-{stamp}.mp4",
        if base.is_empty() { "OwnScreen" } else { base }
    )))
}
pub(crate) fn merge(dir: &Path, count: usize, output: &Path) -> Result<(), String> {
    let source = if count == 1 {
        dir.join("1.mp4")
    } else {
        let list = (1..=count)
            .map(|n| format!("file '{n}.mp4'\n"))
            .collect::<String>();
        fs::write(dir.join("parts.txt"), list).map_err(|e| e.to_string())?;
        let result = library::encoder()?
            .current_dir(dir)
            .args([
                "-f",
                "concat",
                "-safe",
                "1",
                "-i",
                "parts.txt",
                "-map",
                "0",
                "-c",
                "copy",
                "joined.mp4",
            ])
            .status()
            .map_err(|e| e.to_string())?;
        if !result.success() {
            return Err("Cannot join the segments".into());
        }
        dir.join("joined.mp4")
    };
    if !source.metadata().is_ok_and(|m| m.len() > 0) {
        return Err("No video saved".into());
    }
    fs::hard_link(source, output).map_err(|e| e.to_string())
}
impl Take {
    pub fn new(
        root: PathBuf,
        options: Config,
        name: String,
        ended: Channel<String>,
    ) -> Result<Self, String> {
        if options.separate && !(options.mic && options.audio) {
            return Err("Separate tracks require microphone and system audio.".into());
        }
        #[cfg(target_os = "macos")]
        if options.bitrate != crate::bitrate::Rate::Auto {
            library::encoder()?;
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_millis();
        let output = destination(&root, &name, stamp)?;
        if output.try_exists().map_err(|e| e.to_string())? {
            return Err("Output already exists".into());
        }
        let dir = tempfile::Builder::new()
            .prefix("Recovery-")
            .tempdir_in(root)
            .map_err(|e| e.to_string())?
            .keep();
        let mut take = Self {
            camera: Default::default(),
            session: None,
            options,
            dir,
            count: 0,
            output,
            elapsed: 0,
            started: Instant::now(),
        };
        if let Err(error) = take.resume(ended) {
            let _ = fs::remove_dir(&take.dir);
            return Err(error);
        }
        Ok(take)
    }
    pub(crate) fn resume(&mut self, ended: Channel<String>) -> Result<(), String> {
        if self.count > 0 {
            library::encoder()?;
        }
        if self.session.is_some() {
            return Err("Already recording".into());
        }
        let file = self.dir.join(format!("{}.mp4", self.count + 1));
        if file.exists() {
            return Err(
                "A previous attempt left a partial recording. Save before restarting.".into(),
            );
        }
        let session = capture::Session::start(&self.options, &file, move |message| {
            let _ = ended.send(message);
        })
        .map_err(|e| e.to_string())?;
        self.session = Some(session);
        self.count += 1;
        self.started = Instant::now();
        Ok(())
    }
    fn elapsed(&self) -> u64 {
        self.elapsed
            + if self.session.is_some() {
                self.started.elapsed().as_millis() as u64
            } else {
                0
            }
    }
    pub(crate) fn drawing_source(&self) -> Option<&str> {
        (self.session.is_some() && self.options.id.starts_with("display-"))
            .then_some(&self.options.id)
    }
    pub(crate) fn face_begin(
        &mut self,
        webm: bool,
        placement: crate::facecam::Placement,
    ) -> Result<(), String> {
        if self.session.is_none() {
            return Err("Recording paused".into());
        }
        self.camera.begin(
            &self.dir,
            self.count,
            self.started.elapsed().as_millis() as u64,
            webm,
            placement,
        )
    }
    pub(crate) fn face_end(&mut self, discard: bool) -> Result<(), String> {
        self.camera
            .end(self.started.elapsed().as_millis() as u64, discard)
    }
    pub(crate) fn pause(&mut self) -> Result<(), String> {
        let elapsed = self.elapsed();
        let session = self.session.take().ok_or("Already paused")?;
        self.elapsed = elapsed;
        session
            .stop()
            .map_err(|e| format!("{e}. Check {}", self.dir.display()))
    }
    pub fn finish(mut self, discard: bool) -> Result<String, String> {
        if self.session.is_some() {
            self.pause()?
        }
        self.face_end(true)?;
        if !discard {
            let retained = |e: String| format!("{e}. Segments retained at {}", self.dir.display());
            let overlay = self.camera.has_clips();
            if overlay
                || (cfg!(target_os = "macos") && self.options.bitrate != crate::bitrate::Rate::Auto)
            {
                let screen = self.dir.join("screen.mp4");
                merge(&self.dir, self.count, &screen).map_err(retained)?;
                if overlay {
                    self.camera
                        .compose(
                            &self.dir,
                            self.count,
                            &screen,
                            &self.output,
                            self.options.bitrate,
                        )
                        .map_err(retained)?;
                } else {
                    #[cfg(target_os = "macos")]
                    self.options
                        .bitrate
                        .convert(&self.dir, &screen, &self.output)
                        .map_err(retained)?;
                }
                let _ = fs::remove_file(screen);
            } else {
                merge(&self.dir, self.count, &self.output).map_err(retained)?;
            }
        }
        self.camera
            .clean()
            .map_err(|e| format!("{e}. Check {}", self.dir.display()))?;
        for n in 1..=self.count {
            let _ = fs::remove_file(self.dir.join(format!("{n}.mp4")));
        }
        for file in ["parts.txt", "joined.mp4"] {
            let _ = fs::remove_file(self.dir.join(file));
        }
        if discard {
            fs::remove_dir(&self.dir).map_err(|e| format!("{e}. Check {}", self.dir.display()))?;
            return Ok(String::new());
        }
        let _ = fs::remove_dir(&self.dir);
        Ok(self.output.display().to_string())
    }
}

#[tauri::command]
pub async fn pause(window: WebviewWindow) -> Result<u64, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    crate::ink::close(window.app_handle());
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Recorder>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let take = guard.as_mut().ok_or("No active recording")?;
        if take.session.is_none() {
            return Err("Already paused".into());
        }
        if let Err(e) = take.pause() {
            guard.take();
            return Err(e);
        }
        Ok(take.elapsed)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn resume(window: WebviewWindow, ended: Channel<String>) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Recorder>();
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        guard.as_mut().ok_or("No active recording")?.resume(ended)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn take_state(state: tauri::State<Recorder>) -> Option<(bool, u64)> {
    state
        .0
        .lock()
        .ok()?
        .as_ref()
        .map(|take| (take.session.is_none(), take.elapsed()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_are_safe() {
        assert!(destination(Path::new("."), "../video", 1).is_err());
        assert_eq!(
            destination(Path::new("."), "Demo.mp4", 1).unwrap(),
            Path::new("./Demo-1.mp4")
        );
    }
    #[test]
    fn join_without_overwrite() {
        if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join("final.mp4");
        for i in 1..=2 {
            assert!(library::encoder()
                .unwrap()
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=320x240:duration=1:rate=30"
                ])
                .arg(dir.join(format!("{i}.mp4")))
                .status()
                .unwrap()
                .success());
        }
        merge(dir, 2, &path).unwrap();
        assert!(merge(dir, 1, &path).is_err());
        let output = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
            ])
            .arg(path)
            .output()
            .unwrap();
        assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), "2.000000");
    }
}
