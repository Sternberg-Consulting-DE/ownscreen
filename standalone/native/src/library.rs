use crate::{folder, Recorder};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::UNIX_EPOCH,
};
use tauri::{Manager, WebviewWindow};

#[derive(Serialize)]
pub struct Recording {
    name: String,
    size: u64,
    modified: u64,
}

pub(crate) fn root(window: &WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let path = folder(window.app_handle())?;
    if !path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("Invalid recordings folder".into());
    }
    Ok(path)
}
pub(crate) fn valid(name: &str) -> bool {
    (name.ends_with(".mp4") || name.ends_with(".m4a"))
        && !name.starts_with('.')
        && name.len() > 4
        && name.len() <= 240
        && !name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
}
pub(crate) fn resolve(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let path = dir.join(name);
    if !valid(name)
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
    {
        return Err("Recording unavailable".into());
    }
    Ok(path)
}
pub(crate) fn scan(dir: &Path) -> Result<Vec<Recording>, String> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !valid(&name) && !crate::media::picture(&name) {
            continue;
        }
        let Ok(m) = entry.path().symlink_metadata() else {
            continue;
        };
        if !m.is_file() || m.len() == 0 {
            continue;
        }
        let modified = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .unwrap_or_default()
            .as_secs();
        files.push(Recording {
            name,
            size: m.len(),
            modified,
        });
    }
    files.sort_by(|a, b| b.modified.cmp(&a.modified).then(a.name.cmp(&b.name)));
    Ok(files)
}
#[tauri::command]
pub async fn recordings(window: WebviewWindow) -> Result<Vec<Recording>, String> {
    let dir = root(&window)?;
    let current = window
        .state::<Recorder>()
        .0
        .try_lock()
        .map_err(|_| "Recorder busy")?
        .as_ref()
        .map(|take| take.output.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let mut list = scan(&dir)?;
        list.retain(|item| Some(&dir.join(&item.name)) != current.as_ref());
        Ok(list)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn playback(window: WebviewWindow, name: String) -> Result<String, String> {
    let path = resolve(&root(&window)?, &name)?;
    window
        .asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

#[derive(Clone, Copy, Deserialize)]
pub struct Part {
    start: f64,
    end: f64,
}

fn filters(parts: &[Part], mutes: &[Part]) -> Result<(String, String), String> {
    for list in [parts, mutes] {
        let mut previous = 0.;
        if list.len() > 80 {
            return Err("Too many edits".into());
        }
        for part in list {
            if !part.start.is_finite()
                || !part.end.is_finite()
                || part.start < previous
                || part.end - part.start < 0.049
                || part.end > 604800.
            {
                return Err("Invalid timeline".into());
            }
            previous = part.end;
        }
    }
    let first = parts.first().ok_or("Nothing to export")?;
    // Keep a single decoder pass. Subtract gaps from timestamps to preserve variable frame rates.
    let condition = |list: &[Part]| {
        list.iter()
            .map(|p| format!("gte(t,{:.6})*lt(t,{:.6})", p.start, p.end))
            .collect::<Vec<_>>()
            .join("+")
    };
    let keep = condition(parts);
    let mut pts = format!("PTS-{:.6}/TB", first.start);
    for pair in parts.windows(2) {
        pts.push_str(&format!(
            "-gte(PTS*TB,{:.6})*{:.6}/TB",
            pair[1].start,
            pair[1].start - pair[0].end
        ));
    }
    let mute = if mutes.is_empty() {
        String::new()
    } else {
        format!("volume=0:enable='{}',", condition(mutes))
    };
    // Trim audio at sample boundaries. Some FFmpeg builds pass every packet
    // through aselect, which would leave sound from removed sections in exports.
    let mut audio = mute;
    if parts.len() > 1 {
        audio.push_str(&format!("asplit={}", parts.len()));
        for i in 0..parts.len() {
            audio.push_str(&format!("[a{i}]"));
        }
        audio.push(';');
    }
    for (i, part) in parts.iter().enumerate() {
        if parts.len() > 1 {
            audio.push_str(&format!("[a{i}]"));
        }
        audio.push_str(&format!(
            "atrim=start={:.6}:end={:.6},asetpts=PTS-STARTPTS",
            part.start, part.end
        ));
        if parts.len() > 1 {
            audio.push_str(&format!("[out{i}];"));
        }
    }
    if parts.len() > 1 {
        for i in 0..parts.len() {
            audio.push_str(&format!("[out{i}]"));
        }
        audio.push_str(&format!("concat=n={}:v=0:a=1", parts.len()));
    }
    Ok((format!("select='{keep}',setpts='{pts}'"), audio))
}

pub(crate) fn encoder() -> Result<Command, String> {
    let executable = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    #[allow(unused_mut)]
    let mut dirs =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
    #[cfg(target_os = "macos")]
    dirs.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]);
    let path = dirs
        .into_iter()
        .filter(|d| d.is_absolute())
        .map(|d| d.join(executable))
        .find(|p| p.is_file())
        .ok_or("Install FFmpeg with libx264 to export edits.")?;
    let mut command = Command::new(path);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-n"]);
    Ok(command)
}

#[cfg(test)]
fn render(dir: &Path, name: &str, parts: &[Part], mutes: &[Part]) -> Result<String, String> {
    render_with(dir, name, parts, mutes, &Default::default())
}
fn render_with(
    dir: &Path,
    name: &str,
    parts: &[Part],
    mutes: &[Part],
    effects: &crate::effects::Effects,
) -> Result<String, String> {
    let source = resolve(dir, name)?;
    let (mut video, mut audio) = filters(parts, mutes)?;
    effects.apply(
        &mut video,
        &mut audio,
        parts.iter().map(|p| p.end - p.start).sum(),
    )?;
    let end = parts.last().unwrap().end;
    let start = parts[0].start;
    let stamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let output = format!("Edit-{stamp}.mp4");
    let temp = dir.join(format!(".render-{stamp}"));
    fs::create_dir(&temp).map_err(|e| e.to_string())?;
    let file = temp.join("result.mp4");
    let result = (|| {
        let status = encoder()?
            .args([
                "-protocol_whitelist",
                "file",
                "-f",
                "mov",
                "-ss",
                &start.to_string(),
                "-t",
                &(end - start).to_string(),
                "-i",
            ])
            .arg(source)
            .args([
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-vf",
                &format!("setpts=PTS+{start:.6}/TB,{video}"),
                "-af",
                &format!("asetpts=PTS+{start:.6}/TB,{audio}"),
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "18",
                "-fps_mode",
                "vfr",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                "-map_metadata",
                "-1",
            ])
            .arg(&file)
            .stdin(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(
                "Could not export this video. Check FFmpeg and available disk space.".into(),
            );
        }
        fs::hard_link(&file, dir.join(&output)).map_err(|e| e.to_string())?;
        Ok(output)
    })();
    let _ = fs::remove_file(&file);
    let _ = fs::remove_dir(temp);
    result
}
static EXPORT: std::sync::Mutex<()> = std::sync::Mutex::new(());
pub fn exporting() -> bool {
    EXPORT.try_lock().is_err()
}

#[tauri::command]
pub async fn export_video(
    window: WebviewWindow,
    name: String,
    parts: Vec<Part>,
    mutes: Vec<Part>,
    effects: Option<crate::effects::Effects>,
) -> Result<String, String> {
    let dir = root(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = EXPORT
            .try_lock()
            .map_err(|_| "An export is already running")?;
        render_with(&dir, &name, &parts, &mutes, &effects.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_and_ranges() {
        for name in [
            "../a.mp4",
            "a/b.mp4",
            "a\\b.mp4",
            ".hidden.mp4",
            "a:bad.mp4",
            "a.mp3",
        ] {
            assert!(!valid(name))
        }
        assert!(valid("Sitzung März.mp4"));
        let a = Part {
            start: 0.5,
            end: 1.0,
        };
        assert!(filters(&[], &[]).is_err());
        assert!(filters(&[a, a], &[]).is_err());
        assert!(filters(
            &[a],
            &[Part {
                start: f64::NAN,
                end: 1.
            }]
        )
        .is_err());
        assert!(filters(&[a], &[a]).unwrap().1.contains("volume=0"));
    }

    #[test]
    fn exports_with_gaps_and_silence() {
        if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("ownscreen-edit-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        for audio in [true, false] {
            let name = if audio { "sound.mp4" } else { "silent.mp4" };
            let input = dir.join(name);
            let mut cmd = encoder().unwrap();
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=320x240:rate=30:duration=4",
            ]);
            if audio {
                cmd.args(["-f", "lavfi", "-i", "sine=frequency=440:duration=4"]);
            }
            assert!(cmd.arg(&input).status().unwrap().success());
            let original = fs::read(&input).unwrap();
            let result = render(
                &dir,
                name,
                &[
                    Part {
                        start: 0.5,
                        end: 1.5,
                    },
                    Part {
                        start: 2.5,
                        end: 3.5,
                    },
                ],
                &[Part {
                    start: 2.5,
                    end: 3.5,
                }],
            )
            .unwrap();
            let file = dir.join(result);
            let probe = Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "csv=p=0",
                ])
                .arg(&file)
                .output()
                .unwrap();
            let duration = String::from_utf8(probe.stdout)
                .unwrap()
                .trim()
                .parse::<f64>()
                .unwrap();
            assert!((duration - 2.0).abs() < 0.1, "duration {duration}");
            if audio {
                let pcm = encoder()
                    .unwrap()
                    .arg("-i")
                    .arg(&file)
                    .args(["-ar", "8000", "-ac", "1", "-f", "s16le", "-"])
                    .output()
                    .unwrap()
                    .stdout;
                assert!(pcm[2000..14000].iter().any(|b| *b != 0));
                assert!(pcm[18500..28500].iter().all(|b| *b == 0));
            }
            assert_eq!(original, fs::read(input).unwrap());
        }
        assert_eq!(scan(&dir).unwrap().len(), 4);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("sound.mp4"), dir.join("link.mp4")).unwrap();
            assert!(resolve(&dir, "link.mp4").is_err());
            assert_eq!(scan(&dir).unwrap().len(), 4);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn export_effects_sync() {
    if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("test.mp4");
    assert!(encoder()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x240:rate=30:duration=5",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=5"
        ])
        .arg(file)
        .status()
        .unwrap()
        .success());
    let effects = crate::effects::Effects {
        left: 20,
        top: 10,
        right: 20,
        bottom: 10,
        speed: Some(1.5),
        volume: Some(0.8),
        fade: 0.3,
        normalize: true,
        highpass: true,
    };
    let output = render_with(
        dir.path(),
        "test.mp4",
        &[
            Part {
                start: 0.,
                end: 1.5,
            },
            Part {
                start: 2.,
                end: 3.5,
            },
        ],
        &[],
        &effects,
    )
    .unwrap();
    let probe = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=duration,width,height",
            "-of",
            "json",
        ])
        .arg(dir.path().join(output))
        .output()
        .unwrap();
    let data: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = data["streams"].as_array().unwrap();
    assert_eq!(streams.len(), 2);
    assert_eq!(streams[0]["width"], 280);
    assert_eq!(streams[0]["height"], 220);
    let times: Vec<f64> = streams
        .iter()
        .map(|v| v["duration"].as_str().unwrap().parse().unwrap())
        .collect();
    assert!(
        (times[0] - 2.).abs() < 0.08 && (times[0] - times[1]).abs() < 0.08,
        "{times:?}"
    );
}
