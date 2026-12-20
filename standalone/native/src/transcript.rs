// Audio stays in a private, temporary workspace and is decoded ten minutes at a time.
use crate::{
    assistant::program,
    library::{resolve, root},
};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::time::timeout;

async fn transcribe(path: &Path, model: &Path) -> Result<String, String> {
    if !model.is_file() {
        return Err(format!(
            "Place a whisper.cpp model at {} or set OWNSCREEN_WHISPER_MODEL.",
            model.display()
        ));
    }
    let dir = tempfile::tempdir().map_err(|_| "Cannot create a temporary folder")?;
    let wav = dir.path().join("audio.wav");
    let prefix = dir.path().join("text");
    let result = prefix.with_extension("txt");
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
                "mov",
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
        let status = whisper
            .arg("-m")
            .arg(model)
            .arg("-f")
            .arg(&wav)
            .args(["-l", "auto", "-nt", "-np", "-otxt", "-of"])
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
pub async fn local_transcript(window: WebviewWindow, name: String) -> Result<String, String> {
    let dir = root(&window)?;
    let path = resolve(&dir, &name)?;
    let model = std::env::var_os("OWNSCREEN_WHISPER_MODEL")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| dir.join("ggml.bin"));
    timeout(Duration::from_secs(7200), transcribe(&path, &model))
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
            ))
            .unwrap()
            .to_lowercase();
        assert!(text.contains("monday") && text.contains("report") && text.contains("tomorrow"));
    }
}
