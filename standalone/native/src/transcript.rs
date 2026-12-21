// Audio stays in a private, temporary workspace and is decoded ten minutes at a time.
use crate::{
    assistant::program,
    library::{resolve, root},
};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::time::timeout;

fn timestamped(srt: &str, offset: u64) -> Result<String, String> {
    let mut entries = Vec::new();
    for block in srt
        .replace("\r\n", "\n")
        .split("\n\n")
        .filter(|b| !b.trim().is_empty())
    {
        let mut lines = block.trim().lines();
        let invalid = "Invalid speech timestamps";
        lines.next().ok_or(invalid)?;
        let (start, _) = lines
            .next()
            .and_then(|line| line.split_once(" --> "))
            .ok_or(invalid)?;
        let (clock, fraction) = start.split_once(',').ok_or(invalid)?;
        let parts = clock
            .split(':')
            .map(str::parse::<u64>)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| invalid)?;
        let [hours, minutes, seconds] = parts.as_slice() else {
            return Err(invalid.into());
        };
        if *hours != 0
            || *minutes > 10
            || *seconds >= 60
            || fraction.len() != 3
            || !fraction.bytes().all(|c| c.is_ascii_digit())
        {
            return Err(invalid.into());
        }
        let t = offset + minutes * 60 + seconds;
        let words = lines.collect::<Vec<_>>().join(" ");
        if !words.trim().is_empty() {
            entries.push(format!(
                "[{:02}:{:02}:{:02}.{}] {}",
                t / 3600,
                (t / 60) % 60,
                t % 60,
                fraction,
                words.trim()
            ));
        }
    }
    Ok(entries.join("\n"))
}

async fn transcribe(
    path: &Path,
    model: &Path,
    language: &str,
    timestamps: bool,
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
                "0:a:0",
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
        let chunk = if timestamps {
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
    if text.trim().is_empty() {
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
) -> Result<String, String> {
    let dir = root(&window)?;
    let path = resolve(&dir, &name)?;
    let model = std::env::var_os("OWNSCREEN_WHISPER_MODEL")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dir.join("ggml.bin"));
    timeout(Duration::from_secs(7200), transcribe(&path, &model, language.as_deref().unwrap_or("auto"),timestamps.unwrap_or_default(),|offset|{
        let _=window.eval(format!("window.dispatchEvent(new CustomEvent('ownscreen-transcribing',{{detail:{offset}}}))"));
    }))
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
        let text = runtime
            .block_on(super::transcribe(
                &dir.join("fixture.mp4"),
                &dir.join("tiny.bin"),
                "auto",
                false,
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
