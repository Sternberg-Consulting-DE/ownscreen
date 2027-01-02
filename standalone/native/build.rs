fn main() {
    for (source, target) in [
        ("tokens.css", "tokens.css"),
        ("icons/recorder.svg", "recorder.svg"),
    ] {
        let input = format!("../../chrome-extension/{source}");
        println!("cargo:rerun-if-changed={input}");
        std::fs::copy(input, format!("ui/{target}")).expect("shared OwnScreen assets");
    }
    let png = "../../chrome-extension/icons/recorder-128.png";
    println!("cargo:rerun-if-changed={png}");
    // Single 128x128 PNG image in a Windows ICO directory.
    let data = std::fs::read(png).expect("recorder icon");
    let mut ico = vec![0, 0, 1, 0, 1, 0, 128, 128, 0, 0, 1, 0, 32, 0];
    ico.extend_from_slice(&(data.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes());
    ico.extend_from_slice(&data);
    std::fs::create_dir_all("icons").unwrap();
    std::fs::write("icons/icon.ico", ico).unwrap();
    println!("cargo:rerun-if-changed=meetings/ui");
    for file in ["meeting.css", "meeting.js", "meeting.html"] {
        std::fs::copy(format!("meetings/ui/{file}"), format!("ui/{file}"))
            .expect("meeting resources");
    }
    let shared = "ui/shared";
    std::fs::create_dir_all(format!("{shared}/icons")).unwrap();
    for file in [
        "library-share-collection.js",
        "share-contacts.js",
        "video-audio.js",
        "video-text.js",
        "video-motion.js",
        "transcript-core.js",
        "image-drawing.js",
        "video-trimmer.js",
        "video-timeline.js",
        "audio-windows.js",
        "capture-core.js",
        "folder-handle.js",
        "library-sync.js",
        // Stage, dock, cards and pills of the extension's Studio.
        "studio.css",
        "icons/scissors.svg",
        "icons/volume-x.svg",
        "icons/play-filled.svg",
        "icons/undo-2.svg",
        "icons/redo-2.svg",
        "icons/x.svg",
        "icons/trash-2.svg",
    ] {
        let input = format!("../../chrome-extension/{file}");
        println!("cargo:rerun-if-changed={input}");
        std::fs::copy(input, format!("{shared}/{file}")).expect("timeline assets");
    }
    // Every icon named in icons.css.
    println!("cargo:rerun-if-changed=ui/icons.css");
    let icons = std::fs::read_to_string("ui/icons.css").unwrap();
    for (name, _) in icons
        .split("url(shared/icons/")
        .skip(1)
        .filter_map(|rest| rest.split_once(".svg"))
    {
        let input = format!("../../chrome-extension/icons/{name}.svg");
        println!("cargo:rerun-if-changed={input}");
        std::fs::copy(&input, format!("{shared}/icons/{name}.svg")).expect("icons");
    }
    println!("cargo:rerun-if-changed=../../chrome-extension/editor.css");
    let styles = std::fs::read_to_string("../../chrome-extension/editor.css").unwrap();
    let (_, timeline) = styles.split_once("/* Video timeline:").unwrap();
    let (_, timeline) = timeline.split_once("*/").unwrap();
    let (timeline, _) = timeline.split_once("/* Video crop:").unwrap();
    std::fs::write(
        format!("{shared}/timeline.css"),
        timeline.replace("url(icons/", "url(/shared/icons/"),
    )
    .unwrap();
    tauri_build::build()
}
