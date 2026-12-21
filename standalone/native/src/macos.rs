mod isolated;
use crate::{Config, Source};
use screencapturekit::{
    prelude::*,
    recording_output::{
        RecordingCallbacks, SCRecordingOutput, SCRecordingOutputCodec,
        SCRecordingOutputConfiguration, SCRecordingOutputFileType,
    },
};
use std::{
    path::Path,
    sync::mpsc::{channel, Receiver},
    time::Duration,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn sources() -> Result<Vec<Source>> {
    let content = SCShareableContent::get()?;
    let mut sources = Vec::new();
    for (index, d) in content.displays().iter().enumerate() {
        sources.push(Source {
            id: format!("display-{}", d.display_id()),
            name: format!("Display {} · {} × {}", index + 1, d.width(), d.height()),
        });
    }
    for w in content.windows() {
        let Some(app) = w.owning_application() else {
            continue;
        };
        if !w.is_on_screen()
            || app.process_id() == std::process::id() as i32
            || w.window_layer() != 0
        {
            continue;
        }
        if let Some(title) = w.title().filter(|t| !t.trim().is_empty()) {
            sources.push(Source {
                id: format!("window-{}-{}", app.process_id(), w.window_id()),
                name: format!("{} · {}", app.application_name(), title),
            });
        }
    }
    Ok(sources)
}

pub struct Session {
    stream: SCStream,
    split: Option<isolated::Split>,
    _output: SCRecordingOutput,
    events: Receiver<std::result::Result<bool, String>>,
}
impl Session {
    pub fn start(
        options: &Config,
        path: &Path,
        notify: impl Fn(String) + Send + Sync + 'static,
    ) -> Result<Self> {
        let (filter, width, height) = source(&options.id)?;
        let mut config = SCStreamConfiguration::new();
        let (width, height) = if let Some(region) = options.region {
            let r = region.checked(&options.id, width, height)?;
            config.set_source_rect(CGRect::new(
                r.x.into(),
                r.y.into(),
                r.width.into(),
                r.height.into(),
            ));
            (r.width, r.height)
        } else {
            (width, height)
        };
        let (width, height) = crate::dimensions(width, height, options.height)?;
        let config = config
            .with_width(width)
            .with_height(height)
            .with_fps(options.fps)
            .with_shows_cursor(options.cursor)
            .with_captures_audio(options.audio)
            .with_excludes_current_process_audio(true)
            .with_captures_microphone(options.mic)?;
        let mut stream = SCStream::new(&filter, &config)?;
        let split = if options.separate {
            Some(isolated::Split::attach(&mut stream, path)?)
        } else {
            None
        };
        let output = SCRecordingOutputConfiguration::new()?
            .with_output_url(path)?
            .with_video_codec(SCRecordingOutputCodec::H264)
            .with_output_file_type(SCRecordingOutputFileType::MP4);
        let (send, events) = channel();
        let start = send.clone();
        let end = send.clone();
        let notify = std::sync::Arc::new(notify);
        let ended = notify.clone();
        let callbacks = RecordingCallbacks::new()
            .on_start(move || {
                let _ = start.send(Ok(false));
            })
            .on_finish(move || {
                let _ = end.send(Ok(true));
                ended(String::new());
            })
            .on_fail(move |err| {
                let _ = send.send(Err(err.clone()));
                notify(err);
            });
        let recording =
            SCRecordingOutput::new_with_delegate(&output, callbacks).ok_or("macOS 15 required")?;
        stream.add_recording_output(&recording)?;
        stream.start_capture()?;
        let session = Self {
            stream,
            split,
            _output: recording,
            events,
        };
        if let Err(err) = session.wait(false) {
            let _ = session.stream.stop_capture();
            return Err(err);
        }
        Ok(session)
    }
    fn wait(&self, finish: bool) -> Result<()> {
        if self.events.recv_timeout(Duration::from_secs(10))?? != finish {
            return Err("Unexpected recording state".into());
        }
        Ok(())
    }
    pub fn stop(self) -> Result<()> {
        if let Ok(event) = self.events.try_recv() {
            if !event? {
                return Err("Unexpected start notification".into());
            }
        } else {
            self.stream.stop_capture()?;
            self.wait(true)?;
        }
        drop(self.stream);
        drop(self._output);
        if let Some(split) = self.split {
            split.finish()?;
        }
        Ok(())
    }
}

fn source(id: &str) -> Result<(SCContentFilter, u32, u32)> {
    let content = SCShareableContent::get()?;
    let windows = content.windows();
    let (filter, width, height) = if let Some(d) = content
        .displays()
        .into_iter()
        .find(|d| format!("display-{}", d.display_id()) == id)
    {
        let own: Vec<_> = windows
            .iter()
            .filter(|w| {
                w.owning_application()
                    .is_some_and(|app| app.process_id() == std::process::id() as i32)
            })
            .collect();
        (
            SCContentFilter::create()
                .with_display(&d)
                .with_excluding_windows(&own)
                .build()?,
            d.width(),
            d.height(),
        )
    } else {
        let w = windows
            .iter()
            .find(|w| {
                w.owning_application().is_some_and(|app| {
                    app.process_id() != std::process::id() as i32
                        && format!("window-{}-{}", app.process_id(), w.window_id()) == id
                })
            })
            .ok_or("Source closed. Select another window.")?;
        let size = w.frame().size;
        (
            SCContentFilter::create().with_window(w).build()?,
            size.width as u32,
            size.height as u32,
        )
    };

    Ok((filter, width, height))
}
pub fn screenshot(
    id: &str,
    cursor: bool,
    path: &Path,
    region: Option<crate::region::Region>,
    native_pixels: bool,
) -> Result<()> {
    let (filter, width, height) = source(id)?;
    let mut config = SCStreamConfiguration::new();
    let (width, height) = if let Some(selection) = region {
        let r = selection.checked(id, width, height)?;
        config.set_source_rect(CGRect::new(
            r.x.into(),
            r.y.into(),
            r.width.into(),
            r.height.into(),
        ));
        (r.width, r.height)
    } else {
        (width, height)
    };
    // Preview coordinates stay in points, as required by ScreenCaptureKit's source rect.
    let scale = if native_pixels {
        filter.point_pixel_scale().max(1.0)
    } else {
        1.0
    };
    let config = config
        .with_width((width as f32 * scale).round() as u32)
        .with_height((height as f32 * scale).round() as u32)
        .with_shows_cursor(cursor);
    let image =
        screencapturekit::screenshot_manager::SCScreenshotManager::capture_image(&filter, &config)?;
    image.save_png(path)?;
    Ok(())
}
