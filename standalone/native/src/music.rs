use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::SystemTime,
};
use tauri::{Manager, WebviewWindow};

#[derive(Debug, PartialEq, Deserialize)]
pub struct Music {
    id: u64,
    level: u8,
    duck: bool,
}

#[derive(Clone, PartialEq)]
struct Track {
    path: PathBuf,
    format: &'static str,
    modified: SystemTime,
    size: u64,
}
impl Track {
    fn read(path: &Path) -> Result<Self, String> {
        let format = match path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "mp3" => "mp3",
            "m4a" => "mov",
            "wav" => "wav",
            "flac" => "flac",
            "ogg" => "ogg",
            _ => return Err("Choose an MP3, M4A, WAV, FLAC or Ogg audio file.".into()),
        };
        let metadata = path.symlink_metadata().map_err(|e| e.to_string())?;
        if !metadata.is_file() || metadata.len() == 0 {
            return Err("Choose a nonempty local audio file.".into());
        }
        Ok(Self {
            path: path.to_owned(),
            format,
            modified: metadata.modified().map_err(|e| e.to_string())?,
            size: metadata.len(),
        })
    }
}
// The renderer can refer only to the most recent native picker selection.
static SELECTED: Mutex<(u64, Option<Track>)> = Mutex::new((0, None));
fn remember(track: Track) -> Result<u64, String> {
    let mut selected = SELECTED.lock().map_err(|e| e.to_string())?;
    selected.0 += 1;
    selected.1 = Some(track);
    Ok(selected.0)
}

#[tauri::command]
pub async fn choose_music(window: WebviewWindow) -> Result<Option<(u64, String, String)>, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("Music", &["mp3", "m4a", "wav", "flac", "ogg"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path();
    let track = Track::read(path)?;
    window
        .asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .ok_or("Missing filename")?
        .to_string_lossy()
        .to_string();
    Ok(Some((remember(track)?, path.display().to_string(), name)))
}

fn has_audio(source: &Path) -> Result<bool, String> {
    let encoder = crate::library::encoder()?;
    let exe = Path::new(encoder.get_program()).with_file_name(if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    });
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let probe = cmd
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            if source.extension().is_some_and(|v| v == "webm") {
                "webm"
            } else {
                "mov"
            },
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
        ])
        .arg(source)
        .output()
        .map_err(|_| "Music mixing requires ffprobe alongside FFmpeg.")?;
    if !probe.status.success() {
        return Err("Cannot check the recording audio.".into());
    }
    Ok(!probe.stdout.is_empty())
}

impl Music {
    pub fn attach(
        &self,
        cmd: &mut Command,
        source: &Path,
        duration: f64,
        start: f64,
        audio: &str,
        fade: f64,
    ) -> Result<String, String> {
        let track = {
            let selected = SELECTED.lock().map_err(|e| e.to_string())?;
            selected
                .1
                .clone()
                .filter(|_| self.id == selected.0)
                .ok_or("Select the music file again.")?
        };
        if self.level > 100 || Track::read(&track.path)? != track {
            return Err("Check the music file and volume, then select it again.".into());
        }
        cmd.args([
            "-protocol_whitelist",
            "file",
            "-stream_loop",
            "-1",
            "-t",
            &format!("{duration:.6}"),
            "-f",
            track.format,
            "-i",
        ])
        .arg(track.path);
        let mut graph=format!("[1:a:0]aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB,atrim=duration={duration:.6},volume={:.4}",f64::from(self.level)/100.);
        if fade > 0. {
            graph.push_str(&format!(
                ",afade=t=in:d={fade:.6},afade=t=out:st={:.6}:d={fade:.6}",
                duration - fade
            ));
        }
        if has_audio(source)? {
            graph.push_str(&format!("[music];[0:a:0]asetpts=PTS+{start:.6}/TB,{audio},aresample=48000,aformat=channel_layouts=stereo"));
            if self.duck {
                graph.push_str(",asplit=2[original][key];[music][key]sidechaincompress=threshold=0.025:ratio=6:attack=15:release=350[bed];[original][bed]");
            } else {
                graph.push_str("[original];[original][music]");
            }
            graph.push_str(
                "amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.97:latency=1",
            );
        }
        graph.push_str("[mixed]");
        Ok(graph)
    }
}

#[cfg(test)]
#[path = "library/music_tests.rs"]
mod tests;
