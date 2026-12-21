// Explicit opt-in test binary, never compiled into normal installations.
use super::*;
use std::time::Duration;

#[cfg(target_os = "macos")]
#[link(name = "AppKit", kind = "framework")]
extern "C" {
    fn NSApplicationLoad() -> bool;
}

#[cfg(target_os = "macos")]
pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    use std::env;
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
    if env::var_os("OWNSCREEN_TEST_SHOT").is_some() {
        return capture::screenshot(&source.id, false, &path, None, true);
    }
    let options = Config {
        region: None,
        id: source.id,
        mic: false,
        audio: false,
        cursor: false,
        height: 720,
        fps: 30,
    };
    if env::var_os("OWNSCREEN_TEST_PAUSE").is_some() {
        let mut recording = take::Take::new(
            path.parent().unwrap().to_owned(),
            options,
            "Fixture".into(),
            Channel::new(|_| Ok(())),
        )?;
        std::thread::sleep(Duration::from_secs(2));
        recording.pause()?;
        std::thread::sleep(Duration::from_secs(2));
        recording.resume(Channel::new(|_| Ok(())))?;
        std::thread::sleep(Duration::from_secs(2));
        let result = recording.finish(false)?;
        std::fs::hard_link(&result, &path)?;
        std::fs::remove_file(result)?;
        return Ok(());
    }
    let session = capture::Session::start(&options, &path, |_| {})?;
    std::thread::sleep(Duration::from_secs(4));
    session.stop()?;
    Ok(())
}

pub fn library(app: tauri::AppHandle, dir: PathBuf) {
    assert!(
        dir.is_absolute()
            && dir.join("fixture.mp4").is_file()
            && std::fs::read_dir(&dir).unwrap().count() == 1
    );
    std::thread::spawn(move || {
        for _ in 0..80 {
            std::thread::sleep(Duration::from_millis(200));
            if let Some(window) = app.get_webview_window("main") {
                let _=window.eval(r##"(()=>{
                    if (!document.getElementById("browse")?.onclick) return;
                    if (!document.getElementById("library").open) return document.getElementById("browse").click();
                    const button=document.querySelector("#results button");
                    if (!document.getElementById("files").hidden) return button?.click();
                    const save=document.getElementById("exportVideo");
                    if (!save.disabled && !window.testStarted) {
                        window.testStarted=true;
                        const input=document.getElementById("videoTrimEnd");
                        input.value="1.5";
                        input.dispatchEvent(new Event("change"));
                        save.click();
                    }
                })()"##);
                if std::fs::read_dir(&dir)
                    .unwrap()
                    .flatten()
                    .any(|entry| entry.file_name().to_string_lossy().starts_with("Edit-"))
                {
                    println!("Desktop playback and edit passed");
                    app.exit(0);
                    return;
                }
            }
        }
        eprintln!(
            "Desktop edit timed out: {:?}",
            app.get_webview_window("main").unwrap().title()
        );
        app.exit(1);
    });
}
