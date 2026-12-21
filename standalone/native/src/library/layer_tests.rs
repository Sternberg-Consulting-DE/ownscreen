use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

#[test]
fn timed_layers_follow_cuts_speed_and_audio() {
    if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let png = encoder()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "color=red:size=160x90,format=rgba",
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-c:v",
            "png",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(png.status.success());
    let file = dir.join("source.mp4");
    assert!(encoder()
        .unwrap()
        .args([
            "-f",
            "lavfi",
            "-i",
            "color=black:size=160x90:duration=5:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=5",
            "-c:v",
            "libx264",
            "-c:a",
            "aac"
        ])
        .arg(&file)
        .status()
        .unwrap()
        .success());
    let parts = [Part { start: 1., end: 2. }, Part { start: 3., end: 5. }];
    let mut effects = crate::effects::Effects {
        layers: vec![crate::layers::Layer {
            start: 1.5,
            end: 4.,
            png: STANDARD.encode(png.stdout),
        }],
        speed: Some(2.),
        ..Default::default()
    };
    for webm in [false, true] {
        let output = export(dir, "source.mp4", &parts, &[], &effects, webm).unwrap();
        let path = dir.join(output);
        let frames = encoder()
            .unwrap()
            .arg("-i")
            .arg(&path)
            .args([
                "-vf",
                "fps=10,scale=1:1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(frames.status.success());
        let reds: Vec<_> = frames
            .stdout
            .as_chunks::<3>()
            .0
            .iter()
            .map(|rgb| rgb[0])
            .collect();
        assert!((14..=16).contains(&reds.len()), "{reds:?}");
        assert!(
            reds[0] < 30 && reds[3] > 200 && reds[8] > 200 && reds[12] < 30,
            "{reds:?}"
        );
        let sound = encoder()
            .unwrap()
            .arg("-i")
            .arg(path)
            .args([
                "-map", "0:a", "-ar", "8000", "-ac", "1", "-f", "s16le", "pipe:1",
            ])
            .output()
            .unwrap();
        assert!((22000..26000).contains(&sound.stdout.len()));
    }
    effects.layers[0].end = 1.0;
    assert!(export(dir, "source.mp4", &parts, &[], &effects, false).is_err());
    assert_eq!(fs::read_dir(dir).unwrap().count(), 3);
}
