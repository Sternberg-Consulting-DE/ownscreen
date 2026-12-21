use super::Result;
use screencapturekit::prelude::*;
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex, OnceLock},
};

#[derive(Clone, Copy, PartialEq)]
struct Format {
    rate: u32,
    channels: usize,
    bytes: usize,
}

struct Audio {
    file: BufWriter<File>,
    format: Option<Format>,
    start: Option<f64>,
    frames: usize,
    scratch: Vec<u8>,
    failure: Option<String>,
}

impl Audio {
    fn append(&mut self, sample: CMSampleBuffer) -> Result<()> {
        let frames = usize::try_from(sample.num_samples())?;
        if frames == 0 {
            return Ok(());
        }
        let info = sample.format_description().ok_or("Missing audio format")?;
        let bytes = match (info.audio_is_float(), info.audio_bits_per_channel()) {
            (true, Some(32)) => 4,
            (false, Some(16)) => 2,
            _ => return Err("Unsupported audio encoding".into()),
        };
        let format = Format {
            rate: info.audio_sample_rate().unwrap_or_default() as u32,
            channels: info.audio_channel_count().unwrap_or_default() as usize,
            bytes,
        };
        if info.audio_is_big_endian()
            || !(8000..=192000).contains(&format.rate)
            || !(1..=2).contains(&format.channels)
            || frames > format.rate as usize * 2
            || *self.format.get_or_insert(format) != format
        {
            return Err("Unsupported or changed audio format".into());
        }
        let time = sample
            .presentation_timestamp()
            .as_seconds()
            .ok_or("Missing audio timestamp")?;
        let list = sample
            .audio_buffer_list()
            .map_err(|_| "Missing audio data")?;
        let first = list.get(0).ok_or("Missing channel")?.data();
        let second = list.get(1).map(|b| b.data());
        self.write(format, time, frames, first, second)
    }

    fn write(
        &mut self,
        format: Format,
        time: f64,
        frames: usize,
        first: &[u8],
        second: Option<&[u8]>,
    ) -> Result<()> {
        let width = format.channels * format.bytes;
        let expected = ((time - *self.start.get_or_insert(time)) * format.rate as f64).round();
        let gap = expected - self.frames as f64;
        if !gap.is_finite() || gap.abs() > 60.0 * format.rate as f64 {
            return Err("Audio timestamp discontinuity".into());
        }
        // Some devices suspend callbacks during silence.
        if gap > format.rate as f64 * 0.005 {
            let missing = gap as usize;
            std::io::copy(
                &mut std::io::Read::take(std::io::repeat(0), (missing * width) as u64),
                &mut self.file,
            )?;
            self.frames += missing;
        }
        if let Some(right) = second {
            if format.channels != 2
                || first.len() != frames * format.bytes
                || first.len() != right.len()
            {
                return Err("Invalid stereo buffer".into());
            }
            self.scratch.clear();
            for (l, r) in first
                .chunks_exact(format.bytes)
                .zip(right.chunks_exact(format.bytes))
            {
                self.scratch.extend_from_slice(l);
                self.scratch.extend_from_slice(r);
            }
            self.file.write_all(&self.scratch)?;
        } else {
            if first.len() != frames * width {
                return Err("Invalid audio buffer".into());
            }
            self.file.write_all(first)?;
        }
        self.frames += frames;
        Ok(())
    }
}

pub(super) struct Split {
    video: PathBuf,
    start: Arc<OnceLock<f64>>,
    inputs: Vec<(PathBuf, Arc<Mutex<Audio>>)>,
    dir: tempfile::TempDir,
    cmd: Command,
}
impl Split {
    pub(super) fn attach(stream: &mut SCStream, video: &Path) -> Result<Self> {
        let cmd = crate::library::encoder()?;
        let dir = tempfile::tempdir_in(video.parent().ok_or("Missing recording folder")?)?;
        let start = Arc::new(OnceLock::new());
        let clock = start.clone();
        stream.add_output_handler(
            move |sample: CMSampleBuffer, _| {
                if clock.get().is_none() {
                    if let Some(t) = sample.presentation_timestamp().as_seconds() {
                        let _ = clock.set(t);
                    }
                }
            },
            SCStreamOutputType::Screen,
        )?;
        let mut inputs = Vec::new();
        for (name, kind) in [
            ("system", SCStreamOutputType::Audio),
            ("mic", SCStreamOutputType::Microphone),
        ] {
            let path = dir.path().join(name);
            let audio = Arc::new(Mutex::new(Audio {
                file: BufWriter::with_capacity(65536, File::create(&path)?),
                format: None,
                start: None,
                frames: 0,
                scratch: Vec::new(),
                failure: None,
            }));
            inputs.push((path, audio.clone()));
            stream.add_output_handler(
                move |sample: CMSampleBuffer, _| {
                    if let Ok(mut track) = audio.lock() {
                        if track.failure.is_none() {
                            if let Err(e) = track.append(sample) {
                                track.failure = Some(e.to_string());
                            }
                        }
                    }
                },
                kind,
            )?;
        }
        Ok(Self {
            video: video.to_owned(),
            start,
            inputs,
            dir,
            cmd,
        })
    }
    pub(super) fn finish(mut self) -> Result<()> {
        self.cmd.arg("-i").arg(&self.video);
        let start = self.start.get().ok_or("Missing video timestamp")?;
        for (path, audio) in &self.inputs {
            let mut audio = audio.lock().map_err(|_| "Audio stream interrupted")?;
            if let Some(e) = audio.failure.take() {
                return Err(e.into());
            }
            let format = audio.format.ok_or("No audio received from one source")?;
            let delay = audio.start.ok_or("Missing start time")? - start;
            if !delay.is_finite() || delay.abs() > 60. {
                return Err("Invalid audio offset".into());
            }
            audio.file.flush()?;
            self.cmd
                .args([
                    "-itsoffset",
                    &delay.to_string(),
                    "-f",
                    if format.bytes == 4 { "f32le" } else { "s16le" },
                    "-ar",
                    &format.rate.to_string(),
                    "-ac",
                    &format.channels.to_string(),
                    "-i",
                ])
                .arg(path);
        }
        self.cmd.args(["-map", "0:v:0", "-c:v", "copy"]);
        crate::tracks::map(&mut self.cmd);
        let output = self.dir.path().join("tracks.mp4");
        if !self.cmd.arg(&output).status()?.success() {
            return Err("Could not save separate audio tracks".into());
        }
        std::fs::rename(output, self.video)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn planar_stereo_and_missing_callbacks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test");
        let mut audio = Audio {
            file: BufWriter::new(File::create(&path).unwrap()),
            format: None,
            start: None,
            frames: 0,
            scratch: Vec::new(),
            failure: None,
        };
        let format = Format {
            rate: 8000,
            channels: 2,
            bytes: 2,
        };
        audio
            .write(format, 1., 2, &[1, 2, 3, 4], Some(&[5, 6, 7, 8]))
            .unwrap();
        audio
            .write(format, 1.01, 1, &[9, 10, 11, 12], None)
            .unwrap();
        audio.file.flush().unwrap();
        let bytes = std::fs::read(path).unwrap();
        assert_eq!(&bytes[..8], &[1, 2, 5, 6, 3, 4, 7, 8]);
        assert_eq!(&bytes[8..320], &[0; 312]);
        assert_eq!(&bytes[320..], &[9, 10, 11, 12]);
        assert!(audio.write(format, 1.02, 1, &[0], None).is_err());
        assert!(audio.write(format, 1000., 1, &[0; 4], None).is_err());
    }
}
