use super::*;

#[test]
fn source_pixels_survive_4k_and_odd_crop_boundaries() {
    let area = serde_json::from_str(
        r#"{"x":2999,"y":1657,"width":841,"height":503,"sourceWidth":3840,"sourceHeight":2160}"#,
    )
    .unwrap();
    let full = Pixels::new("display-1", None, 3840, 2160).unwrap();
    assert_eq!(full.size(), "3840x2160");
    let crop = Pixels::new("display-1", Some(area), 3840, 2160).unwrap();
    assert_eq!(crop.size(), "841x503");
    assert!(Pixels::new("display-1", Some(area), 1920, 1080).is_err());
    // Include alignment padding after each physical row.
    let stride = 3840 * 4 + 128;
    let mut input = vec![0; stride * 2160];
    input[stride * 1657 + 2999 * 4] = 17;
    input[stride * 2159 + 3839 * 4 + 3] = 99;
    let mut out = Vec::new();
    crop.write(&input, stride, &mut out).unwrap();
    assert_eq!(out.len(), 841 * 503 * 4);
    assert_eq!(out[0], 17);
    assert_eq!(out.last(), Some(&99));
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires a dedicated 2560x1440 Xvfb display at 192 dpi"]
fn double_density_png() {
    assert_eq!(std::env::var("OWNSCREEN_TEST_XVFB").as_deref(), Ok("1"));
    assert_eq!(std::env::var("GDK_SCALE").as_deref(), Ok("2"));
    let src = sources()
        .unwrap()
        .into_iter()
        .find(|s| s.id.starts_with("display-"))
        .unwrap();
    assert!(src.name.contains("2560 × 1440"));
    let dir = tempfile::tempdir().unwrap();
    let area = serde_json::from_str(
        r#"{"x":1719,"y":937,"width":841,"height":503,"sourceWidth":2560,"sourceHeight":1440}"#,
    )
    .unwrap();
    for (region, expected) in [(None, "2560x1440"), (Some(area), "841x503")] {
        let file = dir.path().join(format!("{expected}.png"));
        screenshot(&src.id, false, &file, region, true).unwrap();
        let info = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=width,height",
                "-of",
                "csv=p=0:s=x",
            ])
            .arg(file)
            .output()
            .unwrap();
        assert!(info.status.success());
        let actual = String::from_utf8(info.stdout).unwrap();
        assert_eq!(actual.trim(), expected);
        println!("Verified source pixels {expected}");
    }
}
