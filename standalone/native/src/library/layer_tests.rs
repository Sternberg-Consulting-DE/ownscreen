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
            motion: vec![],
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

#[test]
fn moving_cover_follows_source_after_cut_and_speed_change() {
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
            "color=red:size=20x20,format=rgba",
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
            "color=lime:size=20x20:duration=5:rate=30",
            "-filter_complex",
            "[0:v][1:v]overlay=x='25.6*t':y=50",
            "-c:v",
            "libx264"
        ])
        .arg(dir.join("test.mp4"))
        .status()
        .unwrap()
        .success());
    let parts = [Part { start: 1., end: 2. }, Part { start: 3., end: 5. }];
    let mut effects = crate::effects::Effects {
        layers: vec![crate::layers::Layer {
            start: 0.,
            end: 5.,
            png: STANDARD.encode(png.stdout),
            motion: (0..=160)
                .map(|i| crate::layers::Offset {
                    time: i as f64 / 32.,
                    x: i as f64 / 2.,
                    y: 10.,
                })
                .collect(),
        }],
        speed: Some(2.),
        ..Default::default()
    };
    for webm in [false, true] {
        let output = export(dir, "test.mp4", &parts, &[], &effects, webm).unwrap();
        let frames = encoder()
            .unwrap()
            .arg("-i")
            .arg(dir.join(output))
            .args([
                "-vf", "fps=10", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(frames.status.success());
        let centers: Vec<_> = frames
            .stdout
            .as_chunks::<{ 160 * 90 * 3 }>()
            .0
            .iter()
            .map(|frame| {
                let red: Vec<_> = frame
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .enumerate()
                    .filter_map(|(i, p)| (p[0] > 160).then_some(i % 160))
                    .collect();
                assert!(!red.is_empty());
                let center = red.iter().sum::<usize>() / red.len();
                let green: Vec<_> = frame
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .enumerate()
                    .filter_map(|(i, p)| (p[1] > 160).then_some(i % 160))
                    .collect();
                assert!(!green.is_empty());
                let reference = green.iter().sum::<usize>() / green.len();
                assert!(
                    center.abs_diff(reference) <= 2,
                    "cover {center} vs source {reference}"
                );
                center
            })
            .collect();
        assert!(
            (32..=43).contains(&centers[0])
                && (14..=16).contains(&centers.len())
                && (89..=102).contains(&centers[6])
                && (128..=140).contains(centers.last().unwrap()),
            "{centers:?}"
        );
    }
    effects.layers[0].motion[5].time = 0.;
    assert!(export(dir, "test.mp4", &parts, &[], &effects, false).is_err());
    assert_eq!(fs::read_dir(dir).unwrap().count(), 3);
}
