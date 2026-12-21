// Audio stays in a private, temporary workspace and is decoded ten minutes at a time.
use crate::{
    assistant::program,
    library::{resolve, root},
};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::time::timeout;
pub mod automatic;

// Share one inference slot across manual and automatic jobs.
static ENGINE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn model(dir: &Path) -> std::path::PathBuf {
    std::env::var_os("OWNSCREEN_WHISPER_MODEL")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dir.join("ggml.bin"))
}

#[derive(serde::Serialize)]
struct Segment {
    start: f64,
    end: f64,
    text: String,
}

fn seconds(clock: &str, offset: u64) -> Result<f64, String> {
    let invalid = "Invalid speech timestamps";
    let (clock, fraction) = clock.split_once(',').ok_or(invalid)?;
    let parts = clock
        .split(':')
        .map(str::parse::<u64>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| invalid)?;
    let [0, minutes, seconds] = parts.as_slice() else {
        return Err(invalid.into());
    };
    if *minutes > 10
        || *seconds >= 60
        || fraction.len() != 3
        || !fraction.bytes().all(|c| c.is_ascii_digit())
    {
        return Err(invalid.into());
    }
    Ok((offset + minutes * 60 + seconds) as f64
        + fraction.parse::<u32>().map_err(|_| invalid)? as f64 / 1000.)
}

fn segments(srt: &str, offset: u64) -> Result<Vec<Segment>, String> {
    let mut entries = Vec::new();
    for block in srt
        .replace("\r\n", "\n")
        .split("\n\n")
        .filter(|b| !b.trim().is_empty())
    {
        let mut lines = block.trim().lines();
        let invalid = "Invalid speech timestamps";
        lines.next().ok_or(invalid)?;
        let (start, end) = lines
            .next()
            .and_then(|line| line.split_once(" --> "))
            .ok_or(invalid)?;
        let start = seconds(start, offset)?;
        let end = seconds(end, offset)?;
        if end < start {
            return Err(invalid.into());
        }
        let text = lines.collect::<Vec<_>>().join(" ").trim().to_owned();
        if !text.is_empty() {
            entries.push(Segment { start, end, text });
        }
    }
    Ok(entries)
}

fn timestamped(srt: &str, offset: u64) -> Result<String, String> {
    Ok(segments(srt, offset)?
        .into_iter()
        .map(|item| {
            let ms = (item.start * 1000.).round() as u64;
            let t = ms / 1000;
            format!(
                "[{:02}:{:02}:{:02}.{:03}] {}",
                t / 3600,
                (t / 60) % 60,
                t % 60,
                ms % 1000,
                item.text
            )
        })
        .collect::<Vec<_>>()
        .join("\n"))
}

async fn verify_sources(path: &Path) -> Result<(), String> {
    let invalid="Choose an original with separate microphone and system tracks, or turn off speaker labels.";
    if !path.extension().is_some_and(|v| v == "mp4") {
        return Err(invalid.into());
    }
    let result = program("ffprobe")?
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-select_streams",
            "a",
            "-show_entries",
            "stream_tags=handler_name",
            "-of",
            "json",
            "-i",
        ])
        .arg(path)
        .output()
        .await
        .map_err(|_| "Cannot start ffprobe")?;
    if !result.status.success() {
        return Err(invalid.into());
    }
    let info: serde_json::Value = serde_json::from_slice(&result.stdout).map_err(|_| invalid)?;
    let tracks = info["streams"].as_array().ok_or(invalid)?;
    if tracks.len() != 3
        || tracks
            .iter()
            .zip(["OwnScreen Mix", "OwnScreen System", "OwnScreen Microphone"])
            .any(|(track, name)| track["tags"]["handler_name"] != name)
    {
        return Err(invalid.into());
    }
    Ok(())
}

enum Input<'a> {
    Mix,
    Background,
    Speaker(&'a str, &'a mut Vec<Segment>),
}

async fn transcribe(
    path: &Path,
    model: &Path,
    language: &str,
    timestamps: bool,
    mut source: Input<'_>,
    progress: impl Fn(u64),
) -> Result<String, String> {
    if !matches!(
        language,
        "auto" | "en" | "de" | "fr" | "es" | "it" | "pt" | "nl" | "ja" | "zh" | "tl"
    ) {
        return Err("Unsupported transcription language.".into());
    }
    if !model.is_file() {
        return Err(format!(
            "Place a whisper.cpp model at {} or set OWNSCREEN_WHISPER_MODEL.",
            model.display()
        ));
    }
    let dir = tempfile::tempdir().map_err(|_| "Cannot create a temporary folder")?;
    let wav = dir.path().join("audio.wav");
    let prefix = dir.path().join("text");
    let result = prefix.with_extension(if timestamps { "srt" } else { "txt" });
    let mut text = String::new();
    let mut offset = 0u64;
    loop {
        let mut whisper = program("whisper-cli")?;
        if matches!(source, Input::Background) {
            // Leave capacity for a new recording, especially on smaller machines.
            let cores = std::thread::available_parallelism().map_or(1, usize::from);
            whisper.args(["--threads", &(cores / 2).clamp(1, 4).to_string()]);
        }
        let status = program("ffmpeg")?
            .args([
                "-nostdin",
                "-loglevel",
                "error",
                "-protocol_whitelist",
                "file",
                "-ss",
                &offset.to_string(),
                "-f",
                if path.extension().is_some_and(|ext| ext == "webm") {
                    "webm"
                } else {
                    "mov"
                },
                "-i",
            ])
            .arg(path)
            .args([
                "-t",
                "600",
                "-map",
                match &source {
                    Input::Speaker(stream, _) => stream,
                    _ => "0:a:0",
                },
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
                "-y",
            ])
            .arg(&wav)
            .stderr(Stdio::null())
            .stdout(Stdio::null())
            .status()
            .await
            .map_err(|_| "Cannot start FFmpeg")?;
        if !status.success() {
            return Err("No readable audio track. Check the recording and FFmpeg.".into());
        }
        let size = wav.metadata().map_err(|_| "Audio decoding failed")?.len();
        if size < 512 {
            break;
        }
        progress(offset);
        let status = whisper
            .arg("-m")
            .arg(model)
            .arg("-f")
            .arg(&wav)
            .args([
                "-l",
                language,
                "-np",
                if timestamps { "-osrt" } else { "-otxt" },
                "-of",
            ])
            .arg(&prefix)
            .current_dir(dir.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .map_err(|_| "Cannot run whisper-cli")?;
        if !status.success() {
            return Err("Transcription failed. Check whisper-cli and the model.".into());
        }
        let chunk = std::fs::read_to_string(&result).map_err(|_| "No transcript returned")?;
        std::fs::remove_file(&result).map_err(|_| "Temporary transcript is locked")?;
        let chunk = if let Input::Speaker(_, entries) = &mut source {
            entries.extend(segments(&chunk, offset)?);
            String::new()
        } else if timestamps {
            timestamped(&chunk, offset)?
        } else {
            chunk
        };
        text.push_str(chunk.trim());
        text.push('\n');
        if size < 600 * 32000 {
            break;
        }
        offset += 600;
    }
    if !matches!(source, Input::Speaker(..)) && text.trim().is_empty() {
        return Err("No speech recognized.".into());
    }
    Ok(text.trim().to_string())
}

#[tauri::command]
pub async fn local_transcript(
    window: WebviewWindow,
    name: String,
    language: Option<String>,
    timestamps: Option<bool>,
    speakers: Option<bool>,
) -> Result<serde_json::Value, String> {
    let dir = root(&window)?;
    let path = resolve(&dir, &name)?;
    let model = model(&dir);
    let _engine = ENGINE.lock().await;
    let language = language.as_deref().unwrap_or("auto");
    let work = async {
        let progress = |offset: u64, track: u8| {
            let _=window.eval(format!("window.dispatchEvent(new CustomEvent('ownscreen-transcribing',{{detail:{{offset:{offset},track:{track}}}}}))"));
        };
        if speakers.unwrap_or_default() {
            verify_sources(&path).await?;
            let mut others = Vec::new();
            let mut me = Vec::new();
            transcribe(
                &path,
                &model,
                language,
                true,
                Input::Speaker("0:a:1", &mut others),
                |n| progress(n, 1),
            )
            .await?;
            transcribe(
                &path,
                &model,
                language,
                true,
                Input::Speaker("0:a:2", &mut me),
                |n| progress(n, 2),
            )
            .await?;
            if me.is_empty() && others.is_empty() {
                return Err("No speech recognized.".to_string());
            }
            Ok(serde_json::json!({"me":me,"others":others}))
        } else {
            transcribe(
                &path,
                &model,
                language,
                timestamps.unwrap_or_default(),
                Input::Mix,
                |n| progress(n, 0),
            )
            .await
            .map(serde_json::Value::String)
        }
    };
    timeout(Duration::from_secs(7200), work)
        .await
        .map_err(|_| "Transcription timed out")?
}

#[tauri::command]
pub fn save_notes(
    window: WebviewWindow,
    name: String,
    transcript: String,
    summary: String,
) -> Result<String, String> {
    let dir = root(&window)?;
    resolve(&dir, &name)?;
    if transcript.trim().is_empty() || transcript.len() + summary.len() > 4000000 {
        return Err("Invalid notes".into());
    }
    let mut file = tempfile::Builder::new()
        .prefix("Notes-")
        .suffix(".txt")
        .tempfile_in(&dir)
        .map_err(|e| e.to_string())?;
    use std::io::Write;
    writeln!(
        file,
        "{name}\n\n{}\n\n{}",
        summary.trim(),
        transcript.trim()
    )
    .map_err(|e| e.to_string())?;
    let (_, path) = file.keep().map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn chunk_time_is_absolute() {
        assert_eq!(
            super::timestamped(
                "1\r\n00:00:05,420 --> 00:00:06,300\r\nTest\r\nwords\r\n",
                4200
            )
            .unwrap(),
            "[01:10:05.420] Test words"
        );
        assert!(super::timestamped("1\ninvalid", 0).is_err());
    }
    #[test]
    fn synthetic_speech() {
        let Some(folder) = std::env::var_os("OWNSCREEN_TEST_SPEECH") else {
            return;
        };
        let dir = std::path::PathBuf::from(folder);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let fixture = dir.join("fixture.mp4");
        assert!(runtime.block_on(super::verify_sources(&fixture)).is_err());
        let tmp = tempfile::tempdir().unwrap();
        let original = tmp.path().join("original.mp4");
        let mut cmd = crate::library::encoder().unwrap();
        for _ in 0..3 {
            cmd.arg("-i").arg(&fixture);
        }
        cmd.args(["-map", "0:v:0?", "-c:v", "copy"]);
        crate::tracks::map(&mut cmd);
        assert!(cmd.arg(&original).status().unwrap().success());
        runtime.block_on(super::verify_sources(&original)).unwrap();
        for track in ["0:a:1", "0:a:2"] {
            let mut segments = Vec::new();
            runtime
                .block_on(super::transcribe(
                    &original,
                    &dir.join("tiny.bin"),
                    "en",
                    true,
                    super::Input::Speaker(track, &mut segments),
                    |_| {},
                ))
                .unwrap();
            assert!(segments
                .iter()
                .any(|s| s.text.to_lowercase().contains("monday") && s.end > s.start));
        }
        let text = runtime
            .block_on(super::transcribe(
                &dir.join("fixture.mp4"),
                &dir.join("tiny.bin"),
                "auto",
                false,
                super::Input::Mix,
                |_| {},
            ))
            .unwrap()
            .to_lowercase();
        assert!(text.contains("monday") && text.contains("report") && text.contains("tomorrow"));
        let stamped = runtime
            .block_on(super::transcribe(
                &dir.join("fixture.mp4"),
                &dir.join("tiny.bin"),
                "en",
                true,
                super::Input::Mix,
                |offset| assert_eq!(offset, 0),
            ))
            .unwrap();
        assert!(stamped.starts_with("[00:00:") && stamped.to_lowercase().contains("monday"));
    }
}

#[tauri::command]
pub async fn save_captions(
    window: WebviewWindow,
    name: String,
    format: String,
    data: String,
) -> Result<String, String> {
    let dir = root(&window)?;
    resolve(&dir, &name)?;
    tauri::async_runtime::spawn_blocking(move || write_captions(&dir, &name, &format, &data))
        .await
        .map_err(|e| e.to_string())?
}
fn write_captions(dir: &Path, name: &str, format: &str, data: &str) -> Result<String, String> {
    use std::io::Write;
    if !matches!(format, "srt" | "vtt")
        || data.len() > 4_000_000
        || !data.contains(" --> ")
        || (format == "vtt" && !data.starts_with("WEBVTT\n"))
    {
        return Err("Invalid captions".into());
    }
    let prefix: String = name.chars().take(40).collect();
    let mut file = tempfile::Builder::new()
        .prefix(&format!("{prefix}-"))
        .suffix(&format!(".{format}"))
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    file.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    let (_, path) = file.keep().map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}
#[test]
fn caption_files_do_not_overwrite() {
    let dir = tempfile::tempdir().unwrap();
    let save = |ext| {
        write_captions(
            dir.path(),
            "Test.mp4",
            ext,
            "1\n00:00:01,000 --> 00:00:02,000\nHi",
        )
    };
    assert_ne!(save("srt").unwrap(), save("srt").unwrap());
    assert!(save("vtt").is_err());
    assert!(save("../other").is_err());
}
