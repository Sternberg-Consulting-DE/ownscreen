use serde::Deserialize;
use std::{fs, path::Path, process::Command};

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub enum Rate {
    #[default]
    Auto,
    Compact,
    Standard,
    High,
}

impl Rate {
    fn select(self, cmd: &mut Command, auto: [&str; 2]) {
        match self {
            Self::Auto => cmd.args(auto),
            Self::Compact => cmd.args(["-b:v", "2500k"]),
            Self::Standard => cmd.args(["-b:v", "4000k"]),
            Self::High => cmd.args(["-b:v", "8000k"]),
        };
    }
    #[cfg(any(not(target_os = "macos"), test))]
    pub fn live(self, cmd: &mut Command) {
        self.select(cmd, ["-crf", "20"]);
    }
    // The compositor already encodes the output. Apply the target in that pass.
    pub fn render(self, mut cmd: Command, dir: &Path, output: &Path) -> Result<(), String> {
        let rendered = dir.join("composed.mp4");
        let mut accelerated = false;
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            let hardware = dir.join("composed-hw.mp4");
            let mut fast = Command::new(cmd.get_program());
            fast.args(cmd.get_args())
                .args(["-c:v", "h264_videotoolbox", "-allow_sw", "0"]);
            self.select(&mut fast, ["-q:v", "65"]);
            accelerated = fast.arg(&hardware).status().is_ok_and(|s| s.success());
            if accelerated {
                fs::rename(hardware, &rendered).map_err(|e| e.to_string())?;
            } else {
                let _ = fs::remove_file(hardware);
            }
        }
        if !accelerated {
            cmd.args(["-c:v", "libx264", "-threads", "4", "-preset", "veryfast"]);
            self.select(&mut cmd, ["-crf", "18"]);
            if !cmd
                .arg(&rendered)
                .status()
                .map_err(|e| e.to_string())?
                .success()
            {
                return Err("Could not encode the final video".into());
            }
        }
        fs::hard_link(&rendered, output).map_err(|e| e.to_string())?;
        let _ = fs::remove_file(rendered);
        Ok(())
    }
    // ScreenCaptureKit controls the live encoder. Only explicit targets need a final pass.
    #[cfg(any(target_os = "macos", test))]
    pub fn convert(self, dir: &Path, screen: &Path, output: &Path) -> Result<(), String> {
        let mut cmd = crate::library::encoder()?;
        cmd.arg("-i").arg(screen).args([
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:a",
            "copy",
            "-fps_mode",
            "vfr",
            "-movflags",
            "+faststart",
        ]);
        self.render(cmd, dir, output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_targets_replace_quality_mode() {
        for (rate, expected) in [
            (Rate::Auto, ["-crf", "20"]),
            (Rate::Compact, ["-b:v", "2500k"]),
            (Rate::Standard, ["-b:v", "4000k"]),
            (Rate::High, ["-b:v", "8000k"]),
        ] {
            let mut cmd = Command::new("ffmpeg");
            rate.live(&mut cmd);
            assert_eq!(cmd.get_args().collect::<Vec<_>>(), expected);
        }
        assert!(serde_json::from_str::<Rate>("123").is_err());
    }
    #[test]
    fn higher_target_gives_more_video_bits_and_keeps_both_tracks() {
        if std::env::var_os("OWNSCREEN_TEST_FFMPEG").is_none() {
            return;
        }
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path();
        let source = dir.join("input.mp4");
        assert!(crate::library::encoder()
            .unwrap()
            .args([
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=1280x720:rate=30:duration=4",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=4",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-map",
                "1:a",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-threads",
                "4",
                "-crf",
                "12",
                "-c:a",
                "aac"
            ])
            .arg(&source)
            .status()
            .unwrap()
            .success());
        let measure = |rate: Rate| {
            let output = dir.join(format!("{rate:?}.mp4"));
            rate.convert(dir, &source, &output).unwrap();
            let probe = Command::new("ffprobe")
                .args([
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_type,bit_rate",
                    "-of",
                    "json",
                ])
                .arg(output)
                .output()
                .unwrap();
            let data: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
            let streams = data["streams"].as_array().unwrap();
            assert_eq!(
                streams
                    .iter()
                    .filter(|s| s["codec_type"] == "audio")
                    .count(),
                2
            );
            let bits = streams[0]["bit_rate"]
                .as_str()
                .unwrap()
                .parse::<u64>()
                .unwrap();
            eprintln!("{rate:?} {bits} bps");
            bits
        };
        let compact = measure(Rate::Compact);
        assert!(compact > 0 && measure(Rate::High) > compact * 3 / 2);
    }
}
