// Camera chunks are private to one screen take. The webview never chooses a
// destination. Only the composed MP4 is published in the recording library.
use crate::{library, Recorder};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{
    ipc::{InvokeBody, Request},
    State, WebviewWindow,
};

#[derive(Clone, Copy, Deserialize)]
pub struct Placement {
    x: u8,
    y: u8,
    size: u8,
    radius: u8,
    mirror: bool,
}
struct Clip {
    segment: usize,
    start: u64,
    end: u64,
    webm: bool,
    path: PathBuf,
    placement: Placement,
}
#[derive(Default)]
pub struct Camera {
    clips: Vec<Clip>,
    current: Option<(Clip, File)>,
}
impl Camera {
    pub fn begin(
        &mut self,
        dir: &Path,
        segment: usize,
        start: u64,
        webm: bool,
        placement: Placement,
    ) -> Result<(), String> {
        if self.current.is_some()
            || placement.x > 100
            || placement.y > 100
            || !(10..=50).contains(&placement.size)
            || placement.radius > 50
        {
            return Err("Invalid camera position or state".into());
        }
        probe()?;
        let path = dir.join(format!(
            "camera-{}.{}",
            self.clips.len(),
            if webm { "webm" } else { "mp4" }
        ));
        let file = File::create_new(&path).map_err(|e| e.to_string())?;
        self.current = Some((
            Clip {
                segment,
                start,
                end: start,
                webm,
                path,
                placement,
            },
            file,
        ));
        Ok(())
    }
    pub fn append(&mut self, data: &[u8]) -> Result<(), String> {
        if data.is_empty() || data.len() > 32 * 1024 * 1024 {
            return Err("Invalid camera chunk".into());
        }
        self.current
            .as_mut()
            .ok_or("Camera is off")?
            .1
            .write_all(data)
            .map_err(|e| e.to_string())
    }
    pub fn end(&mut self, end: u64, discard: bool) -> Result<(), String> {
        if let Some((mut clip, mut file)) = self.current.take() {
            file.flush().map_err(|e| e.to_string())?;
            let empty = file.metadata().map_err(|e| e.to_string())?.len() == 0;
            drop(file);
            if discard || empty || end <= clip.start {
                fs::remove_file(&clip.path).map_err(|e| e.to_string())?;
                if !discard && empty {
                    return Err("Camera returned no frames.".into());
                }
            } else {
                clip.end = end;
                self.clips.push(clip);
            }
        }
        Ok(())
    }
    pub fn has_clips(&self) -> bool {
        !self.clips.is_empty()
    }
    pub fn clean(self) -> Result<(), String> {
        for clip in self.clips {
            fs::remove_file(clip.path).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    pub fn compose(
        &self,
        dir: &Path,
        count: usize,
        screen: &Path,
        output: &Path,
    ) -> Result<(), String> {
        let mut offsets = vec![0.0];
        let mut side = 0;
        for n in 1..=count {
            let (width, height, duration) = geometry(&dir.join(format!("{n}.mp4")))?;
            let scale = width.min(height);
            if n == 1 {
                side = scale;
            }
            if side != scale {
                return Err("Recording dimensions changed between pauses".into());
            }
            offsets.push(offsets[n - 1] + duration);
        }
        let mut cmd = library::encoder()?;
        cmd.args([
            "-filter_complex_threads",
            "2",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-i",
        ])
        .arg(screen);
        let mut graph = String::new();
        let mut base = String::from("0:v:0");
        let masks = tempfile::tempdir_in(dir).map_err(|e| e.to_string())?;
        let mut input = 0;
        for (i, clip) in self.clips.iter().enumerate() {
            let p = clip.placement;
            let size = (side * u32::from(p.size) / 100).max(2) & !1;
            let offset = offsets[clip.segment - 1];
            let start = offset + clip.start as f64 / 1000.;
            let end = (offset + clip.end as f64 / 1000.).min(offsets[clip.segment]);
            if start >= end {
                continue;
            }
            input += 1;
            cmd.args([
                "-threads",
                "1",
                "-protocol_whitelist",
                "file",
                "-f",
                if clip.webm { "webm" } else { "mov" },
                "-i",
            ])
            .arg(&clip.path);
            let mirror = if p.mirror { ",hflip" } else { "" };
            graph.push_str(&format!("[{input}:v:0]setpts=PTS-STARTPTS,crop='min(iw,ih)':'min(iw,ih)',scale={size}:{size},setsar=1{mirror}"));
            if p.radius != 0 {
                let file = masks.path().join(format!("{i}.pgm"));
                mask(&file, size, p.radius)?;
                cmd.args([
                    "-threads",
                    "1",
                    "-f",
                    "image2",
                    "-pattern_type",
                    "none",
                    "-i",
                ])
                .arg(file);
                input += 1;
                graph.push_str(&format!("[square{i}];[square{i}][{input}:v:0]alphamerge"));
            }
            graph.push_str(&format!(",setpts=PTS+{start:.6}/TB[cam{i}];[{base}][cam{i}]overlay=x=(W-w)*{}/100:y=(H-h)*{}/100:eof_action=pass:repeatlast=0:enable='gte(t,{start:.6})*lt(t,{end:.6})'[out{i}];",p.x,p.y));
            base = format!("out{i}");
        }
        if graph.is_empty() {
            return Err("No camera frames overlapped the screen".into());
        }
        let rendered = dir.join("composed.mp4");
        cmd.args([
            "-filter_complex",
            graph.trim_end_matches(';'),
            "-map",
            &format!("[{base}]"),
            "-map",
            "0:a?",
            "-c:a",
            "copy",
            "-pix_fmt",
            "yuv420p",
            "-fps_mode",
            "vfr",
            "-movflags",
            "+faststart",
        ]);
        // Keep the same input graph for a software retry if the hardware session is busy.
        let mut accelerated = false;
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            let hardware = dir.join("composed-hw.mp4");
            accelerated = Command::new(cmd.get_program())
                .args(cmd.get_args())
                .args(["-c:v", "h264_videotoolbox", "-q:v", "65", "-allow_sw", "0"])
                .arg(&hardware)
                .status()
                .is_ok_and(|s| s.success());
            if accelerated {
                fs::rename(hardware, &rendered).map_err(|e| e.to_string())?;
            } else {
                let _ = fs::remove_file(hardware);
            }
        }
        if !accelerated
            && !cmd
                .args([
                    "-c:v", "libx264", "-threads", "4", "-preset", "veryfast", "-crf", "18",
                ])
                .arg(&rendered)
                .status()
                .map_err(|e| e.to_string())?
                .success()
        {
            return Err("Could not compose camera and screen".into());
        }
        fs::hard_link(&rendered, output).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(rendered);
        Ok(())
    }
}

fn probe() -> Result<Command, String> {
    let encoder = library::encoder()?;
    let path = Path::new(encoder.get_program()).with_file_name(if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    });
    if !path.is_file() {
        return Err("Camera overlay requires ffprobe alongside FFmpeg.".into());
    }
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-v", "error", "-protocol_whitelist", "file", "-f", "mov"]);
    Ok(cmd)
}
fn geometry(path: &Path) -> Result<(u32, u32, f64), String> {
    let result = probe()?
        .args([
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height:format=duration",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    let invalid = "Invalid screen segment";
    if !result.status.success() {
        return Err(invalid.into());
    }
    let info: serde_json::Value = serde_json::from_slice(&result.stdout).map_err(|_| invalid)?;
    let video = &info["streams"][0];
    let dimension = |key: &str| {
        video[key]
            .as_u64()
            .filter(|v| (2..=16384).contains(v))
            .map(|v| v as u32)
            .ok_or(invalid)
    };
    let duration = info["format"]["duration"]
        .as_str()
        .and_then(|d| d.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.)
        .ok_or(invalid)?;
    Ok((dimension("width")?, dimension("height")?, duration))
}

// Generate one reusable gray alpha mask per clip rather than evaluating a
// rounded rectangle expression for every pixel in every video frame.
fn mask(path: &Path, size: u32, percent: u8) -> Result<(), String> {
    let mut bytes = format!("P5\n{size} {size}\n255\n").into_bytes();
    bytes.reserve((size * size) as usize);
    let r = size as f64 * f64::from(percent) / 100.;
    let delta = |v: u32| (r - v.min(size - 1 - v) as f64 - 0.5).max(0.);
    for y in 0..size {
        let dy = delta(y);
        for x in 0..size {
            bytes.push(((r + 0.5 - delta(x).hypot(dy)).clamp(0., 1.) * 255.) as u8);
        }
    }
    fs::write(path, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn face_begin(
    window: WebviewWindow,
    state: State<'_, Recorder>,
    webm: bool,
    placement: Placement,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    state
        .0
        .try_lock()
        .map_err(|_| "Recorder busy")?
        .as_mut()
        .ok_or("No screen recording")?
        .face_begin(webm, placement)
}
#[tauri::command]
pub fn face_append(
    window: WebviewWindow,
    state: State<'_, Recorder>,
    request: Request<'_>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected camera media".into());
    };
    state
        .0
        .try_lock()
        .map_err(|_| "Recorder busy")?
        .as_mut()
        .ok_or("No screen recording")?
        .camera
        .append(data)
}
#[tauri::command]
pub fn face_end(
    window: WebviewWindow,
    state: State<'_, Recorder>,
    discard: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Studio only".into());
    }
    state
        .0
        .try_lock()
        .map_err(|_| "Recorder busy")?
        .as_mut()
        .ok_or("No screen recording")?
        .face_end(discard)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn placement() -> Placement {
        Placement {
            x: 0,
            y: 0,
            size: 40,
            radius: 50,
            mirror: false,
        }
    }
    #[test]
    fn reject_invalid_camera_state() {
        let tmp = tempfile::tempdir().unwrap();
        let mut camera = Camera::default();
        assert!(camera.append(&[1]).is_err());
        for p in [
            Placement {
                x: 101,
                ..placement()
            },
            Placement {
                size: 51,
                ..placement()
            },
            Placement {
                radius: 51,
                ..placement()
            },
        ] {
            assert!(camera.begin(tmp.path(), 1, 0, true, p).is_err());
        }
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
    }
    fn fixture(path: &Path, source: &str, webm: bool, audio: bool) {
        let mut cmd = library::encoder().unwrap();
        cmd.args(["-f", "lavfi", "-i", source]);
        if audio {
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=880:duration=1",
                "-map",
                "0:v",
            ]);
            crate::tracks::map(&mut cmd);
        }
        assert!(cmd
            .args(["-c:v", if webm { "libvpx" } else { "libx264" }])
            .arg(path)
            .status()
            .unwrap()
            .success());
    }
    fn frame(path: &Path, time: &str) -> Vec<u8> {
        let result = library::encoder()
            .unwrap()
            .args(["-ss", time, "-i"])
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(result.status.success());
        assert_eq!(result.stdout.len(), 320 * 200 * 3);
        result.stdout
    }
    fn red(frame: &[u8], x: usize, y: usize) -> bool {
        frame[(y * 320 + x) * 3] > 180
    }
    #[test]
    fn camera_pixels_across_pause() {
        if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fixture(
            &dir.join("1.mp4"),
            "color=black:size=320x200:rate=30:duration=1",
            false,
            true,
        );
        fs::copy(dir.join("1.mp4"), dir.join("2.mp4")).unwrap();
        let screen = dir.join("screen.mp4");
        crate::take::merge(dir, 2, &screen).unwrap();
        let mut camera = Camera::default();
        for segment in 1..=2 {
            let webm = segment == 1;
            let path = dir.join(if webm { "test.webm" } else { "test.mp4" });
            fixture(&path,"color=blue:size=128x96:rate=25:duration=1,drawbox=x=0:y=0:w=64:h=96:color=red:t=fill",webm,false);
            let place = if webm {
                placement()
            } else {
                Placement {
                    x: 100,
                    y: 100,
                    size: 30,
                    radius: 0,
                    mirror: true,
                }
            };
            camera.begin(dir, segment, 200, webm, place).unwrap();
            assert!(camera.begin(dir, segment, 200, webm, place).is_err());
            let bytes = fs::read(path).unwrap();
            for chunk in bytes.chunks(512) {
                camera.append(chunk).unwrap();
            }
            camera.end(800, false).unwrap();
        }
        let output = dir.join("result.mp4");
        camera.compose(dir, 2, &screen, &output).unwrap();
        let first = frame(&output, "0.5");
        assert!(!red(&first, 4, 4));
        assert!(red(&first, 20, 40));
        assert!(!red(&first, 60, 40));
        let second = frame(&output, "1.5");
        assert!(!red(&second, 20, 40));
        assert!(red(&second, 315, 195));
        assert!(!red(&second, 272, 166));
        for t in ["0.1", "0.9", "1.1", "1.9"] {
            assert!(
                frame(&output, t).iter().all(|v| *v < 35),
                "Unexpected camera frame at {t}"
            );
        }
        let audio = probe()
            .unwrap()
            .args([
                "-select_streams",
                "a",
                "-show_entries",
                "stream_tags=handler_name",
                "-of",
                "csv=p=0",
            ])
            .arg(&output)
            .output()
            .unwrap();
        assert_eq!(
            String::from_utf8(audio.stdout)
                .unwrap()
                .lines()
                .collect::<Vec<_>>(),
            ["OwnScreen Mix", "OwnScreen System", "OwnScreen Microphone"]
        );
        camera.begin(dir, 2, 850, true, placement()).unwrap();
        camera.append(b"discard").unwrap();
        camera.end(900, true).unwrap();
        camera.clean().unwrap();
        assert!(!fs::read_dir(dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("camera-")));
    }
}
