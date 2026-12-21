use serde::Deserialize;

#[derive(Deserialize, Default, Debug, PartialEq)]
#[serde(default)]
pub struct Effects {
    // Edges are pixels in the original recording, before scaling or edits.
    pub left: u32,
    pub top: u32,
    pub right: u32,
    pub bottom: u32,
    pub speed: Option<f64>,
    pub volume: Option<f64>,
    pub fade: f64,
    pub normalize: bool,
    pub highpass: bool,
    pub pauses: Vec<crate::library::Part>,
    pub music: Option<crate::music::Music>,
    pub layers: Vec<crate::layers::Layer>,
}
impl Effects {
    pub fn apply(
        &self,
        video: &mut String,
        audio: &mut String,
        duration: f64,
    ) -> Result<(), String> {
        let speed = self.speed.unwrap_or(1.);
        let volume = self.volume.unwrap_or(1.);
        if !(0.5..=2.).contains(&speed)
            || !(0.0..=3.).contains(&volume)
            || !(0.0..=5.).contains(&self.fade)
            || self.fade * 2. > duration / speed
        {
            return Err("Check the speed, volume and fade duration. Fades cannot overlap.".into());
        }
        let edges = [self.left, self.top, self.right, self.bottom];
        if edges.iter().any(|v| *v > 16384 || *v % 2 != 0) {
            return Err("Use even numbers of pixels for the crop.".into());
        }
        if edges != [0; 4] {
            video.push_str(&format!(
                ",crop=iw-{}:ih-{}:{}:{}:exact=1",
                self.left + self.right,
                self.top + self.bottom,
                self.left,
                self.top
            ));
        }
        if self.highpass {
            audio.push_str(",highpass=f=90");
        }
        if speed != 1. {
            video.push_str(&format!(",settb=AVTB,setpts=PTS/{speed:.6}"));
            audio.push_str(&format!(",atempo={speed:.6}"));
        }
        if self.normalize {
            audio.push_str(
                ",loudnorm=I=-16:TP=-1.5:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo",
            );
        }
        if volume != 1. {
            audio.push_str(&format!(",volume={volume:.6}"));
        }
        if self.fade > 0. {
            for (kind, start) in [("in", 0.), ("out", duration / speed - self.fade)] {
                let settings = format!("t={kind}:st={start:.6}:d={:.6}", self.fade);
                video.push_str(&format!(",fade={settings}"));
                audio.push_str(&format!(",afade={settings}"));
            }
        }
        Ok(())
    }
}

#[test]
fn validate_effects() {
    for effects in [
        Effects {
            speed: Some(0.),
            ..Default::default()
        },
        Effects {
            volume: Some(f64::NAN),
            ..Default::default()
        },
        Effects {
            left: 3,
            ..Default::default()
        },
        Effects {
            fade: 1.1,
            ..Default::default()
        },
    ] {
        assert!(effects
            .apply(&mut String::new(), &mut String::new(), 2.)
            .is_err());
    }
}
