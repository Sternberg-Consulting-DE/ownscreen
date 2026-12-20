use serde::Deserialize;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    source_width: u32,
    source_height: u32,
}

impl Region {
    pub fn checked(self, id: &str, width: u32, height: u32) -> Result<Self, String> {
        if !id.starts_with("display-")
            || (width, height) != (self.source_width, self.source_height)
            || self.width < 2
            || self.height < 2
            || self.width > width
            || self.height > height
            || self.x > width - self.width
            || self.y > height - self.height
        {
            return Err("Display or selection changed. Preview and select the area again.".into());
        }
        Ok(self)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuse_stale_or_invalid_crops() {
        let r = Region {
            x: 100,
            y: 80,
            width: 900,
            height: 720,
            source_width: 1000,
            source_height: 800,
        };
        assert!(r.checked("display-1", 1000, 800).is_ok());
        assert!(r.checked("display-1", 2000, 1600).is_err());
        assert!(r.checked("window-1", 1000, 800).is_err());
        for invalid in [
            Region { x: u32::MAX, ..r },
            Region {
                width: u32::MAX,
                ..r
            },
            Region { height: 1, ..r },
            Region { y: 81, ..r },
        ] {
            assert!(invalid.checked("display-1", 1000, 800).is_err());
        }
    }
}
