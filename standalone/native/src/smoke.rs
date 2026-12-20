// Explicit opt-in test binary, never compiled into normal installations.
use super::*;
use std::{env, time::Duration};

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    fn NSApplicationLoad() -> bool;
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    // SAFETY: Called once on the main thread, before using AppKit.
    if !unsafe { NSApplicationLoad() } {
        return Err("AppKit unavailable".into());
    }
    let pid = env::var("OWNSCREEN_FIXTURE_PID")?.parse::<u32>()?;
    let source = capture::sources()?
        .into_iter()
        .find(|s| {
            s.id.starts_with(&format!("window-{pid}-"))
                && s.name.ends_with(" · OwnScreen Benchmark")
        })
        .ok_or("Expected synthetic window")?;
    let path = PathBuf::from(env::var("OWNSCREEN_FIXTURE_OUTPUT")?);
    if !path.is_absolute() || path.exists() {
        return Err("New output required".into());
    }
    let options = Config {
        id: source.id,
        mic: false,
        audio: false,
        cursor: false,
        height: 720,
        fps: 30,
    };
    let session = capture::Session::start(&options, &path, |_| {})?;
    std::thread::sleep(Duration::from_secs(4));
    session.stop()?;
    Ok(())
}
