// Detect quiet windows on the original recording mix, before cuts or manual mutes.
use crate::library::{self, Part};
use std::{path::Path, process::Stdio, time::Duration};
use tauri::WebviewWindow;
use tokio::io::{AsyncBufReadExt, BufReader};

static JOB: tokio::sync::Mutex<Option<(u32, tokio::sync::oneshot::Sender<()>)>> =
    tokio::sync::Mutex::const_new(None);

#[tauri::command]
pub async fn cancel_pauses(window: WebviewWindow, id: u32) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let mut slot = JOB.lock().await;
    if slot.as_ref().is_some_and(|job| job.0 == id) {
        if let Some((_, cancel)) = slot.take() {
            let _ = cancel.send(());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn find_pauses(
    window: WebviewWindow,
    name: String,
    id: u32,
) -> Result<Vec<Part>, String> {
    let path = library::resolve(&library::root(&window)?, &name)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    *JOB.lock().await = Some((id, tx));
    let result = tokio::time::timeout(Duration::from_secs(3600), scan(&path, rx)).await;
    let mut slot = JOB.lock().await;
    if slot.as_ref().is_some_and(|job| job.0 == id) {
        slot.take();
    }
    result.map_err(|_| "Pause detection timed out.")?
}

async fn scan(
    path: &Path,
    mut cancel: tokio::sync::oneshot::Receiver<()>,
) -> Result<Vec<Part>, String> {
    let mut child = crate::assistant::program("ffmpeg")?
        .args([
            "-nostdin",
            "-hide_banner",
            "-nostats",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file",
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
            "-map",
            "0:a:0",
            "-vn",
            "-af",
            "silencedetect=noise=-45dB:d=1,ametadata=mode=print:file=-",
            "-f",
            "null",
            "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Cannot start FFmpeg.")?;
    let mut lines =
        BufReader::new(child.stdout.take().ok_or("Audio analysis unavailable.")?).lines();
    let mut pauses = Vec::new();
    let mut start = None;
    // Periodically poll for cancellation even on hours of uninterrupted speech.
    loop {
        if !matches!(
            cancel.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Empty)
        ) {
            return Err("Analysis cancelled.".into());
        }
        let next = tokio::time::timeout(Duration::from_millis(250), lines.next_line()).await;
        let Ok(next) = next else { continue };
        let Some(line) = next.map_err(|e| e.to_string())? else {
            break;
        };
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let Ok(time) = value.parse::<f64>() else {
            continue;
        };
        if key == "lavfi.silence_start" {
            start = Some(time);
        }
        if key == "lavfi.silence_end" {
            if let Some(from) = start.take() {
                // Preserve 160 ms on each side, including breaths and soft consonants.
                let begin = (from * 100.).ceil() / 100. + 0.16;
                let end = (time * 100.).floor() / 100. - 0.16;
                if end > begin + 0.1 {
                    pauses.push(Part { start: begin, end });
                }
            }
        }
    }
    if !child.wait().await.map_err(|e| e.to_string())?.success() {
        return Err("No readable audio mix. Check the recording and FFmpeg.".into());
    }
    Ok(pauses)
}

// Map source intervals onto the joined timeline. The stream remains continuous
// through cuts, so every 20 ms of quiet audio contributes exactly 10 ms.
pub fn compress(
    parts: &[Part],
    pauses: &[Part],
    video: &mut String,
    audio: &mut String,
) -> Result<f64, String> {
    let mut cursor = 0.;
    let mut saved = 0.;
    let mut windows = Vec::new();
    let mut until = 0.;
    for p in pauses {
        if !p.start.is_finite()
            || !p.end.is_finite()
            || p.start < until
            || p.end - p.start < 0.1
            || p.end > 604800.
        {
            return Err("Invalid pause timing.".into());
        }
        until = p.end;
    }
    for part in parts {
        for p in pauses
            .iter()
            .filter(|p| p.end > part.start && p.start < part.end)
        {
            let start =
                ((cursor + p.start.max(part.start) - part.start) * 100. - 1e-6).ceil() as u64;
            let end = ((cursor + p.end.min(part.end) - part.start) * 100. + 1e-6).floor() as u64;
            let len = (end.saturating_sub(start)) & !1;
            if len < 10 {
                continue;
            }
            if windows.len() >= 120 {
                return Err("Too many pauses in this section. Select a shorter section or turn off pause acceleration.".into());
            }
            windows.push((start, len));
            saved += len as f64 / 200.;
        }
        cursor += part.end - part.start;
    }
    if windows.is_empty() {
        return Ok(cursor);
    }
    let mut clock = String::from("PTS");
    let mut ranges = Vec::new();
    let mut last = 0;
    for (start, len) in windows {
        clock.push_str(&format!(
            "-clip(PTS*TB-{:.2},0,{:.2})/2/TB",
            start as f64 / 100.,
            len as f64 / 100.
        ));
        if start > last {
            ranges.push((last * 480, Some(start * 480), false));
        }
        last = start + len;
        ranges.push((start * 480, Some(last * 480), true));
    }
    if last as f64 / 100. < cursor - 1e-6 {
        ranges.push((last * 480, None, false));
    }
    video.push_str(&format!(",settb=AVTB,setpts='{clock}'"));
    // aselect can pass every packet on some builds. Use exact sample boundaries
    // and resample only the quiet interiors. Speech is never rate-converted here.
    let count = ranges.len();
    audio.push_str(&format!(",aresample=48000,asplit={count}"));
    for i in 0..count {
        audio.push_str(&format!("[q{i}]"));
    }
    for (i, (from, to, fast)) in ranges.into_iter().enumerate() {
        audio.push_str(&format!(";[q{i}]atrim=start_sample={from}"));
        if let Some(end) = to {
            audio.push_str(&format!(":end_sample={end}"));
        }
        if fast {
            audio.push_str(",asetrate=96000,aresample=48000");
        }
        audio.push_str(&format!(",asetpts=N/SR/TB[r{i}]"));
    }
    audio.push(';');
    for i in 0..count {
        audio.push_str(&format!("[r{i}]"));
    }
    audio.push_str(&format!("concat=n={count}:v=0:a=1"));
    Ok(cursor - saved)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_pauses_and_invalid_ranges() {
        let parts = [Part { start: 1., end: 2. }, Part { start: 3., end: 5. }];
        let run = |gaps: &[Part]| compress(&parts, gaps, &mut String::new(), &mut String::new());
        assert_eq!(run(&[]).unwrap(), 3.);
        assert_eq!(
            run(&[Part {
                start: 1.5,
                end: 3.5
            }])
            .unwrap(),
            2.5
        );
        assert_eq!(run(&[Part { start: 2., end: 3. }]).unwrap(), 3.);
        assert!(run(&[Part {
            start: 1.,
            end: f64::NAN
        }])
        .is_err());
        assert!(run(&[Part { start: 1., end: 3. }; 2]).is_err());
    }
    #[test]
    fn detect_and_export() {
        if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
            return;
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let path = dir.join("gap.mp4");
        assert!(library::encoder().unwrap().args(["-f","lavfi","-i","color=black:size=160x90:rate=30:duration=5,drawbox=color=white:t=fill:enable='gte(t,3)'","-f","lavfi","-i","sine=frequency=440:duration=5:sample_rate=48000","-af","volume=0:enable='between(t,1,3)'","-c:v","libx264","-c:a","aac"]).arg(&path).status().unwrap().success());
        let (tx, rx) = tokio::sync::oneshot::channel();
        let gaps = runtime.block_on(scan(&path, rx)).unwrap();
        drop(tx);
        eprintln!("Detected {gaps:?}");
        assert_eq!(gaps.len(), 1);
        assert!((gaps[0].start - 1.16).abs() < 0.06 && (gaps[0].end - 2.84).abs() < 0.06);
        let effects = crate::effects::Effects {
            pauses: gaps,
            ..Default::default()
        };
        for webm in [false, true] {
            let parts = if webm {
                vec![
                    Part {
                        start: 0.5,
                        end: 1.7,
                    },
                    Part {
                        start: 2.2,
                        end: 4.5,
                    },
                ]
            } else {
                vec![Part { start: 0., end: 5. }]
            };
            let out = library::export(dir, "gap.mp4", &parts, &[], &effects, webm).unwrap();
            let decode = |args: &[&str]| {
                let result = library::encoder()
                    .unwrap()
                    .arg("-i")
                    .arg(dir.join(&out))
                    .args(args)
                    .arg("pipe:1")
                    .output()
                    .unwrap();
                assert!(result.status.success());
                result.stdout
            };
            let sound = decode(&["-map", "0:a", "-ar", "8000", "-ac", "1", "-f", "s16le"]);
            let video = decode(&[
                "-map",
                "0:v",
                "-vf",
                "fps=30,scale=1:1",
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
            ]);
            let second = video.iter().position(|pixel| *pixel > 160).unwrap() as f64 / 30.;
            let samples = sound.as_chunks::<2>().0;
            let tone = samples
                .iter()
                .enumerate()
                .skip(9600)
                .find(|(_, s)| i16::from_le_bytes(**s).unsigned_abs() > 1000)
                .unwrap()
                .0 as f64
                / 8000.;
            let duration = samples.len() as f64 / 8000.;
            eprintln!(
                "webm={webm} video={} audio={duration} transition={second} tone={tone}",
                video.len() as f64 / 30.
            );
            assert!((duration - if webm { 2.91 } else { 4.16 }).abs() < 0.07);
            assert!((second - tone).abs() < 0.065);
            assert!((second - if webm { 1.41 } else { 2.16 }).abs() < 0.07);
            assert!((video.len() as f64 / 30. - duration).abs() < 0.07);
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        tx.send(()).unwrap();
        assert_eq!(
            runtime.block_on(scan(&path, rx)).unwrap_err(),
            "Analysis cancelled."
        );
    }
}
