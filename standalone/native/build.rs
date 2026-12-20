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
    tauri_build::build()
}
