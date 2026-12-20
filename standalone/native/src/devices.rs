// Keep only one encoded chunk in transit. Finalize the private recording before
// publishing a new file in the library. A failed remux retains the original.
use crate::{library, Recorder};
use std::{
    fs::{self, File},
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, WebviewWindow,
};

struct Capture {
    file: File,
    input: PathBuf,
    destination: PathBuf,
    audio: bool,
    webm: bool,
}
static BUSY: AtomicBool = AtomicBool::new(false);
static STREAM: Mutex<Option<Capture>> = Mutex::new(None);
pub fn active() -> bool {
    BUSY.load(Ordering::Acquire)
}

fn prepare(dir: PathBuf, name: String, audio: bool, webm: bool) -> Result<Capture, String> {
    library::encoder()?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis();
    let mut destination = crate::take::destination(&dir, &name, stamp)?;
    if audio {
        destination.set_extension("m4a");
    }
    let tmp = tempfile::Builder::new()
        .prefix("Recovery-")
        .tempdir_in(dir)
        .map_err(|e| e.to_string())?;
    let input = tmp
        .path()
        .join(if webm { "input.webm" } else { "input.mp4" });
    let file = File::create_new(&input).map_err(|e| e.to_string())?;
    let _ = tmp.keep();
    Ok(Capture {
        file,
        input,
        destination,
        audio,
        webm,
    })
}
#[tauri::command]
pub async fn device_begin(
    window: WebviewWindow,
    name: String,
    audio: bool,
    webm: bool,
) -> Result<(), String> {
    let dir = library::root(&window)?;
    let state = window.state::<Recorder>();
    let guard = state.0.try_lock().map_err(|_| "Recorder busy")?;
    if guard.is_some() || active() {
        return Err("Already recording".into());
    }
    *STREAM.lock().map_err(|_| "Recorder unavailable")? = Some(prepare(dir, name, audio, webm)?);
    BUSY.store(true, Ordering::Release);
    drop(guard);
    crate::meetings::hide(window.app_handle());
    Ok(())
}
#[tauri::command]
pub fn device_append(window: WebviewWindow, request: Request<'_>) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected media".into());
    };
    if data.is_empty() || data.len() > 32 * 1024 * 1024 {
        return Err("Invalid chunk size".into());
    }
    let mut stream = STREAM.lock().map_err(|_| "Recorder unavailable")?;
    stream
        .as_mut()
        .ok_or("Recording closed")?
        .file
        .write_all(data)
        .map_err(|e| e.to_string())
}
fn finish(take: Capture, discard: bool) -> Result<String, String> {
    let Capture {
        file,
        input,
        destination,
        audio,
        webm,
    } = take;
    drop(file);
    let dir = input.parent().ok_or("Missing folder")?;
    if !discard {
        let output = dir.join(if audio { "audio.m4a" } else { "video.mp4" });
        let mut cmd = library::encoder()?;
        cmd.args([
            "-protocol_whitelist",
            "file",
            "-f",
            if webm { "webm" } else { "mov" },
            "-i",
        ])
        .arg(&input);
        if audio {
            cmd.args(["-vn", "-map", "0:a:0"]);
        } else {
            cmd.args(["-map", "0:v:0", "-map", "0:a:0?"]);
            if webm {
                cmd.args([
                    "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
                ]);
            } else {
                cmd.args(["-c:v", "copy"]);
            }
        }
        cmd.args(["-c:a", "aac", "-movflags", "+faststart"])
            .arg(&output);
        if !cmd.status().is_ok_and(|s| s.success()) || !output.metadata().is_ok_and(|m| m.len() > 0)
        {
            return Err(format!(
                "Cannot finalize recording. Source retained at {}",
                input.display()
            ));
        }
        fs::hard_link(&output, &destination)
            .map_err(|e| format!("{e}. Files retained at {}", dir.display()))?;
        let _ = fs::remove_file(output);
    }
    fs::remove_file(input.as_path()).map_err(|e| e.to_string())?;
    let _ = fs::remove_dir(dir);
    Ok(if discard {
        String::new()
    } else {
        destination.display().to_string()
    })
}
#[tauri::command]
pub async fn device_finish(window: WebviewWindow, discard: bool) -> Result<String, String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let take = STREAM
        .lock()
        .map_err(|_| "Recorder unavailable")?
        .take()
        .ok_or("Not recording")?;
    let result = tauri::async_runtime::spawn_blocking(move || finish(take, discard)).await;
    BUSY.store(false, Ordering::Release);
    result.map_err(|e| e.to_string())?
}

#[test]
fn finalize_camera_and_microphone() {
    if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    for audio in [true, false] {
        for webm in [true, false] {
            let mut capture = prepare(dir.path().into(), "Test".into(), audio, webm).unwrap();
            let mut cmd = library::encoder().unwrap();
            if !audio {
                cmd.args([
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=320x240:rate=15:duration=1",
                ]);
            }
            cmd.args(["-f", "lavfi", "-i", "sine=frequency=440:duration=1"]);
            if !webm {
                cmd.args(["-movflags", "frag_keyframe+empty_moov"]);
            }
            let bytes = cmd
                .args(["-f", if webm { "webm" } else { "mp4" }, "-"])
                .output()
                .unwrap();
            assert!(bytes.status.success());
            for chunk in bytes.stdout.chunks(1024) {
                capture.file.write_all(chunk).unwrap();
            }
            let path = finish(capture, false).unwrap();
            assert!(path.ends_with(if audio { ".m4a" } else { ".mp4" }));
            let pcm = library::encoder()
                .unwrap()
                .args([
                    "-i", &path, "-map", "0:a:0", "-ar", "8000", "-ac", "1", "-f", "s16le", "-",
                ])
                .output()
                .unwrap();
            assert!(pcm.status.success() && (15000..18000).contains(&pcm.stdout.len()));
            assert!(pcm.stdout.iter().any(|b| *b != 0));
            assert!(library::encoder()
                .unwrap()
                .args(["-xerror", "-i", &path, "-f", "null", "-"])
                .status()
                .unwrap()
                .success());
        }
    }
    let take = prepare(dir.path().into(), "Discard".into(), true, false).unwrap();
    let path = take.input.clone();
    finish(take, true).unwrap();
    assert!(!path.exists());
}
