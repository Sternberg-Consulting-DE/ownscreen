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
        separate: false,
        mic: false,
        audio: false,
        cursor: false,
        height: 720,
        fps: 30,
        bitrate: Default::default(),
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
        if std::env::var_os("OWNSCREEN_SPEECH_TEST").is_some() {
            return speech(app, &dir);
        }
        let overlays = std::env::var_os("OWNSCREEN_LAYER_TEST").is_some();
        for _ in 0..80 {
            std::thread::sleep(Duration::from_millis(200));
            if let Some(window) = app.get_webview_window("main") {
                if overlays {
                    let _ = window.eval("window.testOverlays=true");
                }
                let _=window.eval(r##"(()=>{
                    if (!document.getElementById("browse")?.onclick) return;
                    if (!document.getElementById("library").open) return document.getElementById("browse").click();
                    const button=document.querySelector("#results button");
                    if (!document.getElementById("files").hidden) {
                        const frame=button?.querySelector(".filePreview canvas");
                        if (!frame || frame.width>320 || frame.height>180) return;
                        return button.click();
                    }
                    const save=document.getElementById("exportVideo");
                    if (!save.disabled && !window.testStarted) {
                        if (window.testOverlays) {
                            const panel=document.getElementById("layers");
                            panel.open=true;
                            const apply=document.getElementById("layerApply");
                            if (!apply.onclick) return;
                            const fields=document.getElementById("layerFields").elements;
                            fields.text.value="OwnScreen";
                            fields.fontSize.value="110";
                            fields.start.value="0.25";
                            fields.end.value="1";
                            apply.click();
                            fields.type.value="highlight";
                            fields.type.dispatchEvent(new Event("change"));
                            fields.y.value="10";
                            fields.color.value="#ff0000";
                            fields.start.value="0.5";
                            fields.end.value="1.25";
                            apply.click();
                            if(document.querySelectorAll("#layerList .row").length!==2) return;
                        }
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

#[cfg(target_os = "macos")]
pub fn compact(app: tauri::AppHandle, dir: PathBuf, pid: u32) {
    assert!(dir.is_absolute() && std::fs::read_dir(&dir).unwrap().next().is_none());
    std::thread::spawn(move || {
        let face = std::env::var_os("OWNSCREEN_FACE_FIXTURE").is_some();
        let mut small = false;
        let mut original = None;
        for _ in 0..180 {
            std::thread::sleep(Duration::from_millis(150));
            let Some(win) = app.get_webview_window("main") else {
                continue;
            };
            let size = win.inner_size().unwrap();
            let logical = size.to_logical::<u32>(win.scale_factor().unwrap());
            if logical.width >= 520 && original.is_none() {
                original = Some(size);
            }
            if logical.width == 420
                && logical.height == 116
                && win.is_always_on_top().unwrap()
                && !small
            {
                println!("Compact and pinned: {logical:?}");
                small = true;
            }
            let script=r#"(()=>{
                if(typeof phase==='undefined')return;
                const b=id=>document.getElementById(id);
                const step=window.testStep||0;
                if(!step && phase==='idle'){
                    const choice=Array.from(b('source').options).find(o=>o.value.startsWith('window-PID-')&&o.text.endsWith(' · OwnScreen Benchmark'));
                    if(!choice)return;
                    b('source').value=choice.value;b('source').onchange();
                    for(const id of ['mic','audio','askStorage'])b(id).checked=false;
                    b('countdown').value='0';b('height').value='720';
                    FACE_FIXTURE
                    window.testStep=1;b('record').click();
                }else if(step===1 && phase==='live'){
                    window.testStep=2;b('compact').click();
                }else if(step===2 && document.body.classList.contains('compact') && innerWidth===420 && b('timer').value==='00:02'){
                    window.testStep=3;b('pause').click();
                }else if(step===3 && phase==='paused' && document.body.classList.contains('compact')){
                    if(b('faceEnabled').checked){
                        b('faceX').value=b('faceY').value=100;
                        b('faceMirror').checked=true;
                    }
                    window.testStep=4;setTimeout(()=>b('pause').click(),1000);
                }else if(step===4 && phase==='live' && b('timer').value==='00:04'){
                    window.testStep=5;b('record').click();
                }
            })()"#.replace("PID",&pid.to_string()).replace("FACE_FIXTURE",if face{include_str!("face_fixture.js")}else{""});
            let _ = win.eval(script);
            if small
                && original == Some(size)
                && !win.is_always_on_top().unwrap()
                && std::fs::read_dir(&dir)
                    .unwrap()
                    .flatten()
                    .any(|item| item.path().extension().is_some_and(|e| e == "mp4"))
            {
                println!("Recording saved and Studio restored: {logical:?}");
                app.exit(0);
                return;
            }
        }
        eprintln!("Compact recording timed out");
        app.exit(1)
    });
}

// Only the dedicated smoke build can exercise the native bridge in this way.
// DOM changes are ephemeral. Never change user settings or download a model.
fn speech(app: tauri::AppHandle, dir: &std::path::Path) {
    let file = serde_json::to_string(&dir.join("fixture.mp4")).unwrap();
    for _ in 0..300 {
        std::thread::sleep(Duration::from_millis(200));
        let Some(window) = app.get_webview_window("main") else {
            continue;
        };
        if let Some(copy) = std::fs::read_dir(dir)
            .unwrap()
            .flatten()
            .find(|e| e.file_name().to_string_lossy().starts_with("Notes-"))
        {
            let saved = std::fs::read_to_string(dir.join("fixture.mp4.transcript.txt")).unwrap();
            let (_, body) = saved.split_once("\n\n").unwrap();
            let notes = std::fs::read_to_string(copy.path()).unwrap();
            if !notes.trim().ends_with(body.trim()) {
                continue;
            }
            if !body.starts_with("[00:00:") || !body.to_lowercase().contains("monday") {
                break;
            }
            println!("Local speech, automatic save and Notes readback passed");
            app.exit(0);
            return;
        }
        let script=r##"(async()=>{
            if(!window.automaticSpeech || !window.openNotes || window.testSpeech) return;
            window.testSpeech=true;
            const get=id=>document.getElementById(id);
            try {
                const state=await window.__TAURI__.core.invoke("speech_models");
                if(!state.external || !state.whisper || !state.ffmpeg || state.items.length!==3) throw Error();
                get("autoSpeech").value="meetings";
                get("captureMode").value="screen";
                get("mic").checked=get("audio").checked=get("speechTimes").checked=true;
                get("speechLanguage").value="en";
                window.automaticSpeech.begin();
                await window.automaticSpeech.saved(FIXTURE_PATH);
                if(!get("autoSpeechStatus").textContent.includes("Transcript saved")) throw Error();
                window.openNotes("fixture.mp4");
                await get("readSpeech").onclick();
                const body=get("transcript").value;
                if (!body.startsWith("[00:00:") || !body.toLowerCase().includes("monday")) throw Error();
                await get("saveNotes").onclick();
            } catch { document.title="Speech failed"; }
        })()"##.replace("FIXTURE_PATH",&file);
        let _ = window.eval(&script);
    }
    eprintln!("Local speech smoke test failed or timed out");
    app.exit(1);
}

#[cfg(target_os = "linux")]
pub fn drawing(app: tauri::AppHandle, dir: PathBuf) {
    assert!(dir.is_absolute() && std::fs::read_dir(&dir).unwrap().next().is_none());
    assert_eq!(
        std::env::var("DISPLAY").unwrap(),
        std::env::var("OWNSCREEN_XVFB_DISPLAY").unwrap()
    );
    assert!(std::env::var_os("WAYLAND_DISPLAY").is_none());
    assert!(std::process::Command::new("xdotool")
        .args([
            "search",
            "--onlyvisible",
            "--name",
            "^OwnScreen Synthetic Fixture$"
        ])
        .status()
        .unwrap()
        .success());
    std::thread::spawn(move || {
        let main = app.get_webview_window("main").unwrap();
        let mut seen = false;
        for _ in 0..160 {
            std::thread::sleep(Duration::from_millis(250));
            let _=main.eval(r#"(()=>{
                const field=id=>document.getElementById(id);
                const src=field('source');
                const option=src && [...src.options].find(o=>o.value.startsWith('display-')&&o.textContent.includes('1280 × 720'));
                if(!option||!src.onchange||window.inkTest)return;
                window.inkTest=true;
                src.value=option.value;src.onchange();
                for(const id of ['mic','audio','askStorage','autoCompact'])field(id).checked=false;
                field('countdown').value='0';
                field('record').click();
                const timer=setInterval(()=>{
                    if(phase!=='live')return;
                    clearInterval(timer);
                    const target=document.createElement('button');
                    target.textContent='Synthetic target';
                    target.style.cssText='position:fixed;inset:0 auto auto 0;width:250px;height:190px;z-index:1000;background:blue';
                    target.onclick=()=>field('halo').click();
                    document.body.append(target);
                    field('pen').click();
                },100);
            })()"#);
            if !seen && app.get_webview_window("ink").is_some() {
                seen = true;
                println!("Drawing layer created");
            }
            if seen && dir.join("finish").exists() && active(app.state()) {
                let _ = main.eval("if(phase==='live')document.getElementById('record').click()");
            }
            if seen && !active(app.state()) && app.get_webview_window("ink").is_none() {
                println!("Drawing layer removed");
                app.exit(0);
                return;
            }
        }
        app.exit(1);
    });
}

#[cfg(target_os = "linux")]
pub fn shortcuts(app: tauri::AppHandle, dir: PathBuf) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    assert!(dir.is_absolute() && std::fs::read_dir(&dir).unwrap().next().is_none());
    assert_eq!(
        std::env::var("OWNSCREEN_XVFB_DISPLAY").unwrap(),
        std::env::var("DISPLAY").unwrap()
    );
    assert!(std::env::var_os("WAYLAND_DISPLAY").is_none());
    std::thread::spawn(move || {
        let win = app.get_webview_window("main").unwrap();
        for _ in 0..160 {
            std::thread::sleep(Duration::from_millis(250));
            let _ = win.eval(r#"(()=>{
                const field=id=>document.getElementById(id);
                const src=field('source');
                const option=src && [...src.options].find(o=>o.value.startsWith('display-')&&o.textContent.includes('1280 × 720'));
                if(!option||!src.onchange||!field('pauseShortcut').onchange||window.keyTest)return;
                window.keyTest=true;
                src.value=option.value;src.onchange();
                for(const id of ['mic','audio','askStorage','autoCompact','warnAudio'])field(id).checked=false;
                field('countdown').value='0';
                for(const [id,letter] of [['shortcut','T'],['pauseShortcut','P']]){
                    field(id+'Key').value='Alt+Shift+'+letter;
                    field(id).click();
                }
            })()"#);
            if ["Alt+Shift+T", "Alt+Shift+P"]
                .iter()
                .all(|key| app.global_shortcut().is_registered(*key))
            {
                std::fs::write(dir.join("ready"), "").unwrap();
                return;
            }
        }
        app.exit(1)
    });
}
