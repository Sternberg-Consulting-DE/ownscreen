use super::*;
use crate::library::{encoder, export, Part};
fn level(samples: &[f64], hz: f64) -> f64 {
    let component = |shift: f64| {
        samples
            .iter()
            .enumerate()
            .map(|(i, s)| s * (std::f64::consts::TAU * hz * i as f64 / 8000. + shift).sin())
            .sum::<f64>()
    };
    component(0.).hypot(component(std::f64::consts::FRAC_PI_2)) / samples.len() as f64
}

#[test]
fn music_export() {
    if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    let track = dir.join("song.wav");
    assert!(encoder()
        .unwrap()
        .args(["-f", "lavfi", "-i", "sine=frequency=880:duration=0.25"])
        .arg(&track)
        .status()
        .unwrap()
        .success());
    let id = remember(Track::read(&track).unwrap()).unwrap();
    let mut effects = crate::effects::Effects {
        music: Some(Music {
            id,
            level: 50,
            duck: false,
        }),
        ..Default::default()
    };
    for (name, sound, webm) in [
        ("clip.mp4", true, false),
        ("silent.mp4", false, true),
        ("duck.mp4", true, true),
    ] {
        let mut cmd = encoder().unwrap();
        cmd.args([
            "-f",
            "lavfi",
            "-i",
            "color=green:size=160x90:rate=30:duration=4",
        ]);
        if sound {
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=4",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=660:duration=4",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "2:a",
                "-c:a",
                "aac",
            ]);
        }
        assert!(cmd
            .args(["-c:v", "libx264"])
            .arg(dir.join(name))
            .status()
            .unwrap()
            .success());
        let parts = if webm {
            vec![Part { start: 0., end: 1. }, Part { start: 2., end: 4. }]
        } else {
            vec![Part { start: 0., end: 4. }]
        };
        effects.speed = Some(if webm { 1.5 } else { 1. });
        effects.music.as_mut().unwrap().duck = webm;
        let output = export(
            dir,
            name,
            &parts,
            &[Part { start: 2., end: 3. }],
            &effects,
            webm,
        )
        .unwrap();
        let decode = encoder()
            .unwrap()
            .arg("-i")
            .arg(dir.join(&output))
            .args([
                "-map", "0:a:0", "-ar", "8000", "-ac", "1", "-f", "f32le", "pipe:1",
            ])
            .output()
            .unwrap();
        assert!(decode.status.success());
        let samples = decode
            .stdout
            .as_chunks::<4>()
            .0
            .iter()
            .map(|s| f32::from_le_bytes(*s) as f64)
            .collect::<Vec<_>>();
        let seconds = samples.len() as f64 / 8000.;
        let early = &samples[2400..4400];
        let muted = if webm {
            &samples[8400..10400]
        } else {
            &samples[18400..20400]
        };
        eprintln!(
            "{name}: {seconds:.3}s, original {:.5}, music {:.5}, during mute {:.5}",
            level(early, 440.),
            level(early, 880.),
            level(muted, 880.)
        );
        assert!((seconds - if webm { 2. } else { 4. }).abs() < 0.08);
        assert_eq!(level(early, 440.) > 0.01, sound);
        assert!(level(early, 660.) < 0.001 && level(muted, 440.) < 0.001);
        assert!(level(muted, 880.) > 0.01 && level(&samples[samples.len() - 1800..], 880.) > 0.001);
        if webm && sound {
            assert!(level(early, 880.) < level(muted, 880.) * 0.8);
        }
        if !webm {
            let video = |p: &str| {
                encoder()
                    .unwrap()
                    .arg("-i")
                    .arg(dir.join(p))
                    .args(["-map", "0:v", "-c:v", "copy", "-f", "h264", "pipe:1"])
                    .output()
                    .unwrap()
                    .stdout
            };
            let bytes = video(name);
            assert!(!bytes.is_empty());
            assert_eq!(bytes, video(&output));
        }
    }
    // An overlay adds another FFmpeg input. The graph must not read its image
    // from the music input or select the isolated second recording track.
    use base64::{engine::general_purpose::STANDARD, Engine};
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
    effects.layers.push(crate::layers::Layer {
        motion: vec![],
        start: 0.,
        end: 4.,
        png: STANDARD.encode(png.stdout),
    });
    effects.speed = None;
    effects.fade = 0.1;
    effects.music.as_mut().unwrap().duck = false;
    let render = |fx: &crate::effects::Effects| {
        export(
            dir,
            "clip.mp4",
            &[Part { start: 0., end: 4. }],
            &[],
            fx,
            false,
        )
    };
    let layer_file = render(&effects).unwrap();
    let pixels = encoder()
        .unwrap()
        .args(["-ss", "1", "-i"])
        .arg(dir.join(layer_file))
        .args([
            "-frames:v",
            "1",
            "-vf",
            "scale=1:1",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(pixels.status.success() && pixels.stdout[0] > 180 && pixels.stdout[1] < 70);
    effects.music.as_mut().unwrap().level = 101;
    assert!(render(&effects).is_err());
    effects.music.as_mut().unwrap().level = 20;
    std::fs::write(track, b"replacement").unwrap();
    assert!(render(&effects).is_err());
}
