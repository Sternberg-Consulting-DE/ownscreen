// Exercise the real capture worker and its separate encoder on an isolated
// Xvfb display only. Neither process receives microphone or speaker access.
use super::*;

fn rss(pid: &str) -> u64 {
    let status = fs::read_to_string(format!("/proc/{pid}/status")).unwrap();
    status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap()
}

fn encoder_pid() -> String {
    let result = Command::new("pgrep")
        .args(["-P", &std::process::id().to_string(), "-x", "ffmpeg"])
        .output()
        .unwrap();
    assert!(result.status.success(), "No active encoder");
    let pid = String::from_utf8(result.stdout).unwrap();
    assert_eq!(pid.lines().count(), 1);
    pid.trim().to_owned()
}

#[test]
#[ignore = "run tools/test/native-endurance.sh in an isolated Linux test container"]
fn synthetic_recording_memory() {
    let seconds: u64 = std::env::var("OWNSCREEN_SOAK_SECONDS")
        .unwrap()
        .parse()
        .unwrap();
    assert!((60..=28800).contains(&seconds));
    assert_eq!(
        std::env::var("OWNSCREEN_XVFB_DISPLAY").unwrap(),
        std::env::var("DISPLAY").unwrap()
    );
    assert!(std::env::var_os("WAYLAND_DISPLAY").is_none());
    let sources = sources().unwrap();
    // Bare Xvfb has no window manager to populate the EWMH client list.
    // Verify the actual fixture window with X11 before capturing the display.
    assert!(Command::new("xdotool")
        .args([
            "search",
            "--onlyvisible",
            "--name",
            "^OwnScreen Synthetic Fixture$"
        ])
        .status()
        .unwrap()
        .success());
    let src = sources
        .into_iter()
        .find(|s| s.id.starts_with("display-"))
        .unwrap();
    assert!(src.name.contains("1280 × 720"));
    let dir = tempfile::tempdir().unwrap();
    let movie = dir.path().join("fixture.mp4");
    let config = Config {
        id: src.id,
        region: None,
        fps: 30,
        bitrate: Default::default(),
        height: 720,
        separate: false,
        mic: false,
        audio: false,
        cursor: false,
    };
    let session = Session::start(&config, &movie, |e| println!("{e}")).unwrap();
    let clock = Instant::now();
    thread::sleep(Duration::from_secs(1));
    let encoder = encoder_pid();
    println!("seconds,recorder_kib,encoder_kib");
    let mut baseline = None;
    let mut max_growth = [0; 2];
    for second in (10..=seconds).step_by(10) {
        thread::sleep(Duration::from_secs(second).saturating_sub(clock.elapsed()));
        let sample = [rss("self"), rss(&encoder)];
        println!("{second},{},{}", sample[0], sample[1]);
        if second >= 30 {
            let start = baseline.get_or_insert(sample);
            for i in 0..2 {
                max_growth[i] = max_growth[i].max(sample[i].saturating_sub(start[i]));
            }
        }
    }
    thread::sleep(Duration::from_secs(seconds).saturating_sub(clock.elapsed()));
    session.stop().unwrap();
    let result = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=duration,nb_frames",
            "-of",
            "json",
        ])
        .arg(&movie)
        .output()
        .unwrap();
    assert!(result.status.success());
    let data: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    let stream = &data["streams"][0];
    let duration: f64 = stream["duration"].as_str().unwrap().parse().unwrap();
    let frames: u64 = stream["nb_frames"].as_str().unwrap().parse().unwrap();
    println!("duration={duration}s frames={frames} max_growth_kib={max_growth:?}");
    assert!((duration - seconds as f64).abs() < 2.0);
    assert!(frames > seconds, "Synthetic source stalled");
    // Alert on substantial growth after warm-up. This is a regression guard,
    // not a proof of constant memory or a bound on absolute working set.
    assert!(max_growth.into_iter().all(|growth| growth < 64 * 1024));
}
