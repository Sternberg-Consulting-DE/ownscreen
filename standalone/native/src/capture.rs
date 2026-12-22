// Capture stays on a single worker thread, away from the webview and its IPC.
use crate::{Config, Source};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use pinray::{
    AudioCapture, AudioData, AudioFrame, CaptureEvent, CaptureSession, CaptureSource, CursorMode,
    FrameData, PinrayError, PixelFormat, SampleFormat, VideoCaptureTarget, VideoFrame,
};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::{channel, sync_channel, Receiver, Sender, TryRecvError},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn ffmpeg() -> Command {
    let mut cmd = Command::new("ffmpeg");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-n"]);
    cmd
}

fn targets() -> Result<Vec<(Source, VideoCaptureTarget)>> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return Ok(vec![(
            Source {
                id: "portal".into(),
                name: "Choose in system dialog".into(),
            },
            VideoCaptureTarget::Display(pinray::SourceId::new("auto")),
        )]);
    }
    let mut items = Vec::new();
    for item in pinray::enumerate_sources()? {
        match item {
            CaptureSource::Display(d) => items.push((
                Source {
                    id: format!("display-{}", d.id.0),
                    name: format!("{} · {} × {}", d.name, d.width, d.height),
                },
                VideoCaptureTarget::Display(d.id),
            )),
            CaptureSource::Window(w) if !w.title.is_empty() => items.push((
                Source {
                    id: format!("window-{}", w.id.0),
                    name: w.title,
                },
                VideoCaptureTarget::Window(w.id),
            )),
            _ => {}
        }
    }
    Ok(items)
}
pub fn sources() -> Result<Vec<Source>> {
    Ok(targets()?.into_iter().map(|(s, _)| s).collect())
}
pub struct Session {
    cancel: Sender<()>,
    worker: JoinHandle<std::result::Result<(), String>>,
}
impl Session {
    pub fn start(
        options: &Config,
        path: &Path,
        notify: impl Fn(String) + Send + 'static,
    ) -> Result<Self> {
        let (cancel, stop) = channel();
        let (ready, started) = channel();
        let opts = options.clone();
        let output = path.to_owned();
        let worker = thread::spawn(move || {
            let result = record(opts, &output, stop, &ready).map_err(|e| e.to_string());
            if let Err(ref error) = result {
                let _ = ready.send(Err(error.clone()));
            }
            notify(result.as_ref().err().cloned().unwrap_or_default());
            result
        });
        started.recv_timeout(Duration::from_secs(120))??;
        Ok(Self { cancel, worker })
    }
    pub fn stop(self) -> Result<()> {
        let _ = self.cancel.send(());
        self.worker
            .join()
            .map_err(|_| "Capture worker stopped unexpectedly")??;
        Ok(())
    }
}

struct Track {
    path: PathBuf,
    format: &'static str,
    rate: u32,
    channels: u16,
    offset: f64,
    file: BufWriter<File>,
}
impl Track {
    fn new(
        path: PathBuf,
        format: &'static str,
        rate: u32,
        channels: u16,
        offset: f64,
    ) -> Result<Self> {
        let file = BufWriter::new(File::create_new(&path)?);
        Ok(Self {
            path,
            format,
            rate,
            channels,
            offset,
            file,
        })
    }
    fn input(&mut self, cmd: &mut Command) -> Result<()> {
        self.file.flush()?;
        if self.file.get_ref().metadata()?.len() == 0 {
            return Err("Requested audio track is empty".into());
        }
        cmd.args([
            "-itsoffset",
            &self.offset.to_string(),
            "-f",
            self.format,
            "-ar",
            &self.rate.to_string(),
            "-ac",
            &self.channels.to_string(),
            "-i",
        ])
        .arg(&self.path);
        Ok(())
    }
}

fn system(track: &mut Option<Track>, frame: AudioFrame, path: &Path) -> Result<()> {
    let format = match frame.sample_format {
        SampleFormat::F32 => "f32le",
        SampleFormat::I16 => "s16le",
        SampleFormat::I32 => "s32le",
        SampleFormat::F64 => "f64le",
    };
    if track.is_none() {
        *track = Some(Track::new(
            path.with_extension("system.pcm"),
            format,
            frame.sample_rate,
            frame.channels,
            frame.stream_time_ns as f64 / 1e9,
        )?);
    }
    let t = track.as_mut().unwrap();
    if (t.rate, t.channels, t.format) != (frame.sample_rate, frame.channels, format) {
        return Err("System audio format changed".into());
    }
    let AudioData::Interleaved(bytes) = frame.data else {
        return Err("Interleaved audio required".into());
    };
    t.file.write_all(&bytes)?;
    Ok(())
}

type Samples = std::result::Result<Vec<u8>, String>;
struct Microphone {
    stream: cpal::Stream,
    input: Receiver<Samples>,
    track: Track,
    overflow: std::sync::Arc<std::sync::atomic::AtomicBool>,
}
impl Microphone {
    fn start(path: &Path, time: Instant) -> Result<Self> {
        let device = cpal::default_host()
            .default_input_device()
            .ok_or("No microphone available")?;
        let config = device.default_input_config()?;
        let format = match config.sample_format() {
            cpal::SampleFormat::F32 => "f32le",
            cpal::SampleFormat::I16 => "s16le",
            cpal::SampleFormat::I32 => "s32le",
            _ => return Err("Unsupported microphone format".into()),
        };
        let (send, input) = sync_channel(128);
        let error = send.clone();
        let overflow = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let full = overflow.clone();
        let stream = device.build_input_stream_raw(
            &config.config(),
            config.sample_format(),
            move |d, _| {
                if send.try_send(Ok(d.bytes().to_vec())).is_err() {
                    full.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            },
            move |e| {
                let _ = error.try_send(Err(e.to_string()));
            },
            None,
        )?;
        let track = Track::new(
            path.with_extension("mic.pcm"),
            format,
            config.sample_rate().0,
            config.channels(),
            time.elapsed().as_secs_f64(),
        )?;
        stream.play()?;
        Ok(Self {
            stream,
            input,
            track,
            overflow,
        })
    }
    fn drain(&mut self) -> Result<()> {
        if self.overflow.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("Microphone buffer exhausted".into());
        }
        for bytes in self.input.try_iter() {
            self.track.file.write_all(&bytes?)?;
        }
        Ok(())
    }
}

// Restrict raw BGRA data before it crosses the encoder pipe. Keep full-width
// contiguous frames zero-copy and batch short rows in the reusable writer.
struct Pixels {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}
impl Pixels {
    fn new(
        id: &str,
        region: Option<crate::region::Region>,
        width: u32,
        height: u32,
    ) -> Result<Self> {
        let (x, y, width, height) = if let Some(r) = region {
            let r = r.checked(id, width, height)?;
            (r.x, r.y, r.width, r.height)
        } else {
            (0, 0, width, height)
        };
        if width == 0 || height == 0 {
            return Err("Empty frame".into());
        }
        Ok(Self {
            x: x as usize,
            y: y as usize,
            width: width as usize,
            height: height as usize,
        })
    }
    fn size(&self) -> String {
        format!("{}x{}", self.width, self.height)
    }
    fn write(&self, bytes: &[u8], stride: usize, out: &mut impl Write) -> Result<()> {
        let row = self.width * 4;
        let left = self.x * 4;
        if stride < left + row || bytes.len() / stride < self.y + self.height {
            return Err("Incomplete video frame".into());
        }
        let data = &bytes[stride * self.y..stride * (self.y + self.height)];
        if stride == row {
            out.write_all(data)?;
        } else {
            for line in data.chunks_exact(stride) {
                out.write_all(&line[left..left + row])?;
            }
        }
        Ok(())
    }
    fn send(&self, frame: &VideoFrame, out: &mut impl Write) -> Result<()> {
        if frame.pixel_format != PixelFormat::Bgra8888
            || (frame.stride as usize) < frame.width as usize * 4
        {
            return Err("Capture size or format changed".into());
        }
        let FrameData::Host(bytes) = &frame.data else {
            return Err("CPU video frame expected".into());
        };
        self.write(bytes, frame.stride as usize, out)?;
        out.flush()?;
        Ok(())
    }
}
struct Encoder {
    pixels: Pixels,
    input: Option<BufWriter<std::process::ChildStdin>>,
    child: Child,
    size: (u32, u32),
}
// x264 queues full frames per worker. On many-core systems its automatic
// thread count can cost hundreds of MiB even for a single 720p stream.
// Leave extra parallelism for high frame rates and larger output frames.
fn encoder_threads(width: u32, height: u32, fps: u32, available: usize) -> usize {
    let cap = if fps > 30 || width * height > 1920 * 1080 {
        6
    } else {
        4
    };
    available.clamp(1, cap)
}

impl Encoder {
    fn start(options: &Config, frame: &VideoFrame, path: &Path) -> Result<Self> {
        let pixels = Pixels::new(&options.id, options.region, frame.width, frame.height)?;
        let (width, height) =
            crate::dimensions(pixels.width as u32, pixels.height as u32, options.height)?;
        let input = pixels.size();
        let threads = encoder_threads(
            width,
            height,
            options.fps,
            thread::available_parallelism().map_or(4, usize::from),
        );
        let mut cmd = ffmpeg();
        cmd.args(["-filter_threads", &threads.min(2).to_string()]);
        cmd.args([
            "-f",
            "rawvideo",
            "-pixel_format",
            "bgra",
            "-video_size",
            &input,
            "-framerate",
            &options.fps.to_string(),
            "-use_wallclock_as_timestamps",
            "1",
            "-i",
            "pipe:0",
            "-vf",
            &format!("scale={width}:{height},format=yuv420p"),
            "-fps_mode",
            "vfr",
            "-c:v",
            "libx264",
            "-threads:v",
            &threads.to_string(),
            "-preset",
            "veryfast",
            "-movflags",
            "+frag_keyframe+empty_moov",
            "-g",
            &(options.fps * 2).to_string(),
        ]);
        options.bitrate.live(&mut cmd);
        let mut child = cmd.arg(path).stdin(Stdio::piped()).spawn()?;
        let input = child
            .stdin
            .take()
            .map(|stream| BufWriter::with_capacity(65536, stream));
        Ok(Self {
            child,
            size: (frame.width, frame.height),
            pixels,
            input,
        })
    }
    fn push(&mut self, frame: &VideoFrame) -> Result<()> {
        if self.size != (frame.width, frame.height) {
            return Err("Capture size changed".into());
        }
        self.pixels
            .send(frame, self.input.as_mut().ok_or("Encoder closed")?)
    }
    fn finish(&mut self) -> Result<()> {
        drop(self.input.take());
        if !self.child.wait()?.success() {
            return Err("Video encoding failed".into());
        }
        Ok(())
    }
}
impl Drop for Encoder {
    fn drop(&mut self) {
        drop(self.input.take());
        let _ = self.child.wait();
    }
}

// Pinray can keep its clock running across sessions. CPAL timestamps here
// are relative to the current segment. Never subtract one epoch from the other.
struct VideoStart {
    stream: f64,
    local: f64,
}
impl VideoStart {
    fn align(&self, system: Option<&mut Track>, microphone: Option<&mut Track>) {
        if let Some(track) = system {
            track.offset -= self.stream;
        }
        if let Some(track) = microphone {
            track.offset -= self.local;
        }
    }
}

fn record(
    opts: Config,
    path: &Path,
    stop: Receiver<()>,
    ready: &Sender<std::result::Result<(), String>>,
) -> Result<()> {
    if !ffmpeg()
        .arg("-version")
        .stdout(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
    {
        return Err("FFmpeg is required for this preview.".into());
    }
    let (_, target) = targets()?
        .into_iter()
        .find(|(s, _)| s.id == opts.id)
        .ok_or("Source closed")?;
    let mut builder = CaptureSession::builder()
        .video_target(target)
        .frame_rate(Some(opts.fps))
        .cursor_mode(if opts.cursor {
            CursorMode::Embedded
        } else {
            CursorMode::Hidden
        });
    if opts.audio {
        builder = builder.audio(AudioCapture::SystemMix);
    }
    let mut capture = builder.build()?;
    capture.start()?;
    let clock = Instant::now();
    let mut mic = if opts.mic {
        Some(Microphone::start(path, clock)?)
    } else {
        None
    };
    let video = path.with_extension("video.mp4");
    let mut encoder = None;
    let mut system_track = None;
    let mut first_video = None;
    let mut last = None;
    while matches!(stop.try_recv(), Err(TryRecvError::Empty)) {
        if let Some(m) = mic.as_mut() {
            m.drain()?;
        }
        match capture.next_event(Some(Duration::from_millis(50))) {
            Ok(CaptureEvent::Video(frame)) => {
                if encoder.is_none() {
                    first_video = Some(VideoStart {
                        stream: frame.stream_time_ns as f64 / 1e9,
                        local: clock.elapsed().as_secs_f64(),
                    });
                    encoder = Some(Encoder::start(&opts, &frame, &video)?);
                }
                encoder.as_mut().unwrap().push(&frame)?;
                if last.is_none() {
                    ready.send(Ok(()))?;
                }
                last = Some(frame);
            }
            Ok(CaptureEvent::Audio(frame)) => system(&mut system_track, frame, path)?,
            Ok(CaptureEvent::End) => break,
            Ok(CaptureEvent::Gap(_)) | Err(PinrayError::Timeout(_)) => {}
            Err(error) => return Err(error.into()),
        }
    }
    // Stop accepting microphone samples before waiting for video finalisation.
    let mut microphone = if let Some(mut m) = mic {
        m.stream.pause()?;
        m.drain()?;
        Some(m.track)
    } else {
        None
    };
    capture.stop()?;
    let mut encoder = encoder.ok_or("No frames received")?;
    if let Some(frame) = last {
        encoder.push(&frame)?;
    }
    encoder.finish()?;
    first_video
        .ok_or("No frames received")?
        .align(system_track.as_mut(), microphone.as_mut());
    let mut tracks = Vec::new();
    if opts.audio {
        tracks.push(system_track.ok_or("System audio unavailable")?);
    }
    tracks.extend(microphone);
    let mut mux = ffmpeg();
    mux.arg("-i").arg(&video);
    for t in &mut tracks {
        t.input(&mut mux)?;
    }
    mux.args(["-map", "0:v", "-c:v", "copy"]);
    match tracks.len() {
        2 if opts.separate => crate::tracks::map(&mut mux),
        2 => {
            mux.args([
                "-filter_complex",
                "[1:a][2:a]amix=inputs=2:duration=longest[mix]",
                "-map",
                "[mix]",
                "-c:a",
                "aac",
            ]);
        }
        1 => {
            mux.args(["-map", "1:a", "-c:a", "aac"]);
        }
        _ => {}
    }
    if !mux.arg(path).status()?.success() {
        return Err("Could not finalize recording. Intermediate files retained.".into());
    }
    for t in tracks {
        drop(t.file);
        let _ = fs::remove_file(t.path);
    }
    let _ = fs::remove_file(video);
    Ok(())
}

pub fn screenshot(
    id: &str,
    cursor: bool,
    path: &Path,
    region: Option<crate::region::Region>,
    _native_pixels: bool,
) -> Result<()> {
    let (_, target) = targets()?
        .into_iter()
        .find(|(item, _)| item.id == id)
        .ok_or("Source closed")?;
    let mut session = CaptureSession::builder()
        .video_target(target)
        .cursor_mode(if cursor {
            CursorMode::Embedded
        } else {
            CursorMode::Hidden
        })
        .build()?;
    session.start()?;
    let started = Instant::now();
    let frame = loop {
        if started.elapsed() > Duration::from_secs(30) {
            return Err("No screenshot received".into());
        }
        match session.next_event(Some(Duration::from_millis(100))) {
            Ok(CaptureEvent::Video(frame)) => break frame,
            Ok(CaptureEvent::End) => return Err("Source closed".into()),
            Ok(_) | Err(PinrayError::Timeout(_)) => {}
            Err(e) => return Err(e.into()),
        }
    };
    session.stop()?;
    let pixels = Pixels::new(id, region, frame.width, frame.height)?;
    let mut child = crate::library::encoder()?
        .args([
            "-f",
            "rawvideo",
            "-pixel_format",
            "bgra",
            "-video_size",
            &pixels.size(),
            "-i",
            "pipe:0",
            "-frames:v",
            "1",
            "-pix_fmt",
            "rgb24",
        ])
        .arg(path)
        .stdin(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().ok_or("Encoder unavailable")?;
    let result = pixels.send(&frame, &mut BufWriter::with_capacity(65536, &mut input));
    drop(input);
    let status = child.wait()?;
    result?;
    if !status.success() {
        return Err("Screenshot encoding failed".into());
    }
    Ok(())
}

#[cfg(all(target_os = "linux", test))]
#[test]
#[ignore = "only inside an isolated Xvfb display"]
fn virtual_display() {
    assert_eq!(std::env::var("OWNSCREEN_TEST_XVFB").as_deref(), Ok("1"));
    let src = sources()
        .unwrap()
        .into_iter()
        .find(|s| s.id.starts_with("display-"))
        .unwrap();
    assert!(src.name.contains("1280 × 1024"));
    let dir = tempfile::tempdir().unwrap();
    let area = serde_json::from_str(
        r#"{"x":10,"y":10,"width":500,"height":400,"sourceWidth":1280,"sourceHeight":1024}"#,
    )
    .unwrap();
    let photo = dir.path().join("area.png");
    screenshot(&src.id, false, &photo, Some(area), true).unwrap();
    let movie = dir.path().join("area.mp4");
    let cfg = Config {
        id: src.id,
        region: Some(area),
        fps: 30,
        bitrate: Default::default(),
        height: 720,
        separate: false,
        mic: false,
        audio: false,
        cursor: false,
    };
    let session = Session::start(&cfg, &movie, |e| println!("{e}")).unwrap();
    thread::sleep(Duration::from_secs(3));
    session.stop().unwrap();
    for (file, video) in [(photo, false), (movie, true)] {
        let info = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=width,height,duration,nb_frames",
                "-of",
                "csv=p=0",
            ])
            .arg(file)
            .output()
            .unwrap();
        let line = String::from_utf8(info.stdout).unwrap();
        println!("{line}");
        assert!(line.starts_with("500,400,"));
        if video {
            let duration: f64 = line.split(',').nth(2).unwrap().parse().unwrap();
            assert!((2.5..4.5).contains(&duration));
        }
    }
}

#[test]
fn selected_pixels_exclude_neighboring_content_and_padding() {
    let bytes: Vec<u8> = (0..80).collect();
    let pixels = Pixels {
        x: 1,
        y: 1,
        width: 2,
        height: 2,
    };
    let mut out = Vec::new();
    pixels.write(&bytes, 20, &mut out).unwrap();
    assert_eq!(out, [&bytes[24..32], &bytes[44..52]].concat());
    assert!(pixels.write(&bytes[..59], 20, &mut out).is_err());
    assert!(pixels.write(&bytes, 8, &mut out).is_err());
    out.clear();
    Pixels::new("display-1", None, 4, 5)
        .unwrap()
        .write(&bytes, 16, &mut out)
        .unwrap();
    assert_eq!(out, bytes);
}

#[cfg(all(test, target_os = "linux"))]
mod endurance;

#[test]
fn encoder_pool_is_bounded_by_output_and_cpu_budget() {
    assert_eq!(encoder_threads(1280, 720, 30, 14), 4);
    assert_eq!(encoder_threads(1920, 1080, 30, 64), 4);
    assert_eq!(encoder_threads(1920, 1080, 60, 14), 6);
    assert_eq!(encoder_threads(3840, 2160, 30, 14), 6);
    assert_eq!(encoder_threads(3840, 2160, 60, 3), 3);
    assert_eq!(encoder_threads(640, 360, 30, 1), 1);
}

#[cfg(test)]
mod hidpi;

#[test]
fn resumed_microphone_uses_the_segment_clock_even_if_video_time_keeps_running() {
    let dir = tempfile::tempdir().unwrap();
    let track =
        |name: &str, offset| Track::new(dir.path().join(name), "f32le", 48000, 2, offset).unwrap();
    let video = VideoStart {
        stream: 147.25,
        local: 0.025,
    };
    let mut system = track("system", 147.31);
    let mut mic = track("mic", 0.02);
    video.align(Some(&mut system), Some(&mut mic));
    assert!((system.offset - 0.06).abs() < 1e-9);
    assert!((mic.offset + 0.005).abs() < 1e-9);
    let mut late = track("late", 0.075);
    video.align(None, Some(&mut late));
    assert!((late.offset - 0.05).abs() < 1e-9);
}
