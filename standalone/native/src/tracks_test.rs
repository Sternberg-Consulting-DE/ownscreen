use super::*;
fn audio(path: &Path) -> Vec<serde_json::Value> {
    let probe = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_streams",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .unwrap();
    assert!(probe.status.success());
    serde_json::from_slice::<serde_json::Value>(&probe.stdout).unwrap()["streams"]
        .as_array()
        .unwrap()
        .clone()
}

fn tones(path: &Path, index: usize, time: &str) -> [bool; 2] {
    let pcm = encoder()
        .unwrap()
        .arg("-i")
        .arg(path)
        .args([
            "-ss",
            time,
            "-t",
            "0.25",
            "-map",
            &format!("0:a:{index}"),
            "-ac",
            "1",
            "-ar",
            "8000",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(pcm.status.success());
    assert_eq!(pcm.stdout.len(), 2000 * 4);
    [440., 880.].map(|hz| {
        let (x, y) = pcm.stdout.as_chunks::<4>().0.iter().enumerate().fold(
            (0., 0.),
            |(x, y), (i, bytes)| {
                let v = f32::from_le_bytes(*bytes) as f64;
                let (s, c) = (std::f64::consts::TAU * hz * i as f64 / 8000.).sin_cos();
                (x + v * s, y + v * c)
            },
        );
        x.hypot(y) / 2000. > 0.005
    })
}

#[test]
fn separate_tracks_survive_pause_and_edits_keep_only_mix() {
    if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let mut cmd = encoder().unwrap();
    cmd.args([
        "-f",
        "lavfi",
        "-i",
        "color=size=160x90:rate=30:duration=1",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=1",
        "-itsoffset",
        "0.4",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=880:duration=0.6",
        "-map",
        "0:v",
        "-c:v",
        "libx264",
    ]);
    crate::tracks::map(&mut cmd);
    assert!(cmd.arg(dir.join("1.mp4")).status().unwrap().success());
    fs::copy(dir.join("1.mp4"), dir.join("2.mp4")).unwrap();
    let original = dir.join("session.mp4");
    crate::take::merge(dir, 2, &original).unwrap();
    let streams = audio(&original);
    assert_eq!(streams.len(), 3);
    for (i, label) in ["Mix", "System", "Microphone"].iter().enumerate() {
        assert_eq!(
            streams[i]["tags"]["handler_name"],
            format!("OwnScreen {label}")
        );
        assert_eq!(streams[i]["disposition"]["default"], usize::from(i == 0));
    }
    for time in ["0.55", "1.51"] {
        assert_eq!(tones(&original, 0, time), [true, true]);
        assert_eq!(tones(&original, 1, time), [true, false]);
        assert_eq!(tones(&original, 2, time), [false, true]);
    }
    assert_eq!(tones(&original, 2, "0.04"), [false, false]);
    for end in [1.8, 2.2] {
        let name = render(
            dir,
            "session.mp4",
            &[Part { start: 0., end }],
            &[Part {
                start: 0.5,
                end: 0.95,
            }],
        )
        .unwrap();
        let edited = dir.join(name);
        assert_eq!(audio(&edited).len(), 1);
        assert_eq!(tones(&edited, 0, "0.6"), [false, false]);
        assert_eq!(tones(&edited, 0, "1.51"), [true, true]);
    }
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "Only via tools/test/native-sources.sh in an isolated container"]
fn virtual_audio_sources() {
    use crate::{capture, Config};
    use std::{thread, time::Duration};
    assert_eq!(
        std::env::var("OWNSCREEN_AUDIO_FIXTURE").as_deref(),
        Ok("isolated")
    );
    assert!(!Path::new("/dev/snd").exists());
    assert_eq!(
        std::env::var("PULSE_SOURCE").as_deref(),
        Ok("voice.monitor")
    );
    assert_eq!(
        std::env::var("OWNSCREEN_XVFB_DISPLAY").unwrap(),
        std::env::var("DISPLAY").unwrap()
    );
    let src = capture::sources()
        .unwrap()
        .into_iter()
        .find(|s| s.id.starts_with("display-"))
        .unwrap();
    assert!(src.name.contains("1280 × 1024"));
    let dir = tempfile::tempdir().unwrap();
    let movie = dir.path().join("sources.mp4");
    let cfg = Config {
        id: src.id,
        region: None,
        fps: 30,
        bitrate: Default::default(),
        height: 720,
        separate: true,
        mic: true,
        audio: true,
        cursor: false,
    };
    let session = capture::Session::start(&cfg, &movie, |e| println!("{e}")).unwrap();
    thread::sleep(Duration::from_secs(3));
    session.stop().unwrap();
    let streams = audio(&movie);
    assert_eq!(streams.len(), 3);
    for (i, label) in ["Mix", "System", "Microphone"].iter().enumerate() {
        assert_eq!(
            streams[i]["tags"]["handler_name"],
            format!("OwnScreen {label}")
        );
        let seconds = streams[i]["duration"]
            .as_str()
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!((2.4..4.5).contains(&seconds), "{label} lasted {seconds}s");
    }
    for time in ["0.75", "1.75"] {
        assert_eq!(tones(&movie, 0, time), [true, true]);
        assert_eq!(tones(&movie, 1, time), [true, false]);
        assert_eq!(tones(&movie, 2, time), [false, true]);
    }
}
