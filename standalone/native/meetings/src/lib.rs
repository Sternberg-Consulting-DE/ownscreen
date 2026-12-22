//! Meeting signals are metadata. No device or media access is needed to decide when to ask.
use std::collections::{HashMap, HashSet};
use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CallSignal {
    Playback,
    PlaybackStopped,
    Duplex,
    Ended,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Room(String);

impl Room {
    // Only the public room code may be passed to Studio for title matching.
    pub fn meet_code(&self) -> Option<&str> {
        self.0.strip_prefix("meet/")
    }

    pub fn match_key(&self) -> &str {
        &self.0
    }
    // Drop authentication and tracking queries for matching only. Open the original URL.
    pub fn from_link(link: &str) -> Option<Self> {
        let url = Self::https(link)?;
        let host = url.host_str()?;
        if host == "safelinks.protection.outlook.com"
            || host.ends_with(".safelinks.protection.outlook.com")
        {
            // Parse one layer locally for matching only. The browser still opens
            // the complete protected invitation, never the decoded destination.
            if url.path() != "/" {
                return None;
            }
            let mut targets = url
                .query_pairs()
                .filter(|(name, _)| name.eq_ignore_ascii_case("url"));
            let (name, target) = targets.next()?;
            if name != "url" || targets.next().is_some() {
                return None;
            }
            return Self::direct(&Self::https(&target)?);
        }
        Self::direct(&url)
    }
    fn https(link: &str) -> Option<Url> {
        if link.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return None;
        }
        let url = Url::parse(link).ok()?;
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return None;
        }
        Some(url)
    }
    fn direct(url: &Url) -> Option<Self> {
        let host = url.host_str()?;
        let path: Vec<_> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
        let numeric = |text: &str| !text.is_empty() && text.bytes().all(|c| c.is_ascii_digit());
        match (host, path.as_slice()) {
            ("meet.google.com", [code])
                if code.split('-').map(str::len).eq([3, 4, 3])
                    && code.bytes().all(|c| c == b'-' || c.is_ascii_lowercase()) =>
            {
                Some(Self(format!("meet/{code}")))
            }
            (domain, ["j" | "wc", id, ..])
                if (domain == "zoom.us" || domain.ends_with(".zoom.us")) && numeric(id) =>
            {
                Some(Self(format!("zoom/{id}")))
            }
            ("teams.microsoft.com" | "teams.cloud.microsoft", ["l", "meetup-join", id, ..])
                if id.len() > 8 =>
            {
                Some(Self(format!("teams/{id}")))
            }
            ("teams.microsoft.com" | "teams.cloud.microsoft" | "teams.live.com", ["meet", id])
                if numeric(id) =>
            {
                Some(Self(format!("teams/{id}")))
            }
            (_, [site, "j.php"]) if host.ends_with(".webex.com") => {
                // Scheduled invitations identify the meeting in MTID. A series
                // can also name a specific instance with a numeric suffix.
                if !site
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                {
                    return None;
                }
                let mut ids = url
                    .query_pairs()
                    .filter(|(key, _)| key.eq_ignore_ascii_case("MTID"));
                let (key, id) = ids.next()?;
                if key != "MTID" || ids.next().is_some() {
                    return None;
                }
                let hash = match id.split_once("_I_") {
                    Some((hash, instance)) if numeric(instance) => hash,
                    Some(_) => return None,
                    None => &id,
                };
                let hash = hash.strip_prefix('M').unwrap_or(hash);
                if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                Some(Self(format!("webex/{host}/{site}/{id}")))
            }
            (_, ["meet", user]) if host.ends_with(".webex.com") => {
                Some(Self(format!("{host}/{user}")))
            }
            _ => None,
        }
    }
}

#[derive(Clone)]
pub struct Event {
    pub profile: String,
    pub title: String,
    pub link: String,
    pub start: i64,
    pub end: i64,
}
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Occurrence {
    room: Room,
    start: i64,
}
impl Event {
    pub fn key(&self) -> Option<Occurrence> {
        Some(Occurrence {
            room: Room::from_link(&self.link)?,
            start: self.start,
        })
    }
}

#[derive(Default)]
pub struct Schedule {
    // Profiles remain separate even when the same meeting appears in two calendars.
    calendars: HashMap<String, Vec<Event>>,
    dismissed: HashSet<Occurrence>,
    snoozed: HashMap<Occurrence, i64>,
}
impl Schedule {
    pub fn replace(&mut self, profile: &str, events: Vec<Event>) {
        self.calendars.insert(
            profile.to_string(),
            events
                .into_iter()
                .filter(|event| {
                    event.profile == profile && event.end > event.start && event.key().is_some()
                })
                .collect(),
        );
    }
    pub fn dismiss(&mut self, key: Occurrence) {
        self.dismissed.insert(key);
    }
    pub fn snooze(&mut self, key: Occurrence, until: i64) {
        self.snoozed.insert(key, until);
    }
    pub fn upcoming(&self, now: i64, lead: u32, profiles: &[String]) -> Vec<&Event> {
        self.upcoming_since(now, lead, profiles, i64::MIN)
    }
    fn upcoming_since(
        &self,
        now: i64,
        lead: u32,
        profiles: &[String],
        earliest: i64,
    ) -> Vec<&Event> {
        let mut seen = HashSet::new();
        let mut events: Vec<_> = profiles
            .iter()
            .filter_map(|id| self.calendars.get(id))
            .flatten()
            .filter(|e| {
                // Skip URL parsing and allocation outside the reminder window.
                if e.start < earliest || e.start.saturating_sub(lead.into()) > now || now >= e.end {
                    return false;
                }
                let Some(key) = e.key() else { return false };
                !self.dismissed.contains(&key)
                    && self.snoozed.get(&key).is_none_or(|until| *until <= now)
                    && seen.insert(key)
            })
            .collect();
        events.sort_by_key(|e| e.start);
        events
    }
    pub fn next_wake(&self, now: i64, lead: u32) -> Option<i64> {
        self.calendars
            .values()
            .flatten()
            .flat_map(|event| [event.start.saturating_sub(lead.into()), event.end])
            .chain(self.snoozed.values().copied())
            .filter(|t| *t > now)
            .min()
    }
}

#[derive(Default, Debug, PartialEq, Eq)]
pub enum State {
    #[default]
    Idle,
    Waiting(Room, i64),
    Confirmed(Room),
    Recording(Room),
    Ending(Room, i64),
    Continued(Room),
}
#[derive(PartialEq, Debug)]
pub enum Action {
    None,
    Join,
    Ask,
    Start,
    Warn,
    Stop,
}
impl State {
    // Only a user action arms a single room. Joining is not evidence of consent
    // from attendees. The UI must complete that check before arming.
    pub fn arm(&mut self, room: Room, now: i64) -> Action {
        if !matches!(self, Self::Idle) {
            return Action::None;
        }
        *self = Self::Waiting(room, now.saturating_add(300));
        Action::Join
    }
    pub fn joined(&mut self, room: Room, now: i64) -> Action {
        if matches!(self,Self::Waiting(_,expiry) if now>=*expiry) {
            *self = Self::Idle;
        }
        match self {
            Self::Waiting(key, _) if *key == room => {
                *self = Self::Confirmed(room);
                Action::Start
            }
            Self::Ending(key, _) if *key == room => {
                *self = Self::Recording(room);
                Action::None
            }
            Self::Idle => Action::Ask,
            _ => Action::None,
        }
    }
    pub fn started(&mut self, room: Room) {
        *self = Self::Recording(room);
    }
    pub fn left(&mut self, room: &Room, now: i64) -> Action {
        if matches!(self,Self::Recording(key) if key==room) {
            *self = Self::Ending(room.clone(), now.saturating_add(10));
            Action::Warn
        } else {
            Action::None
        }
    }
    pub fn keep_recording(&mut self) {
        if let Self::Ending(key, _) = self {
            *self = Self::Continued(key.clone());
        }
    }
    pub fn tick(&mut self, now: i64) -> Action {
        if matches!(self,Self::Waiting(_,expiry) if now>=*expiry) {
            *self = Self::Idle;
        }
        if matches!(self,Self::Ending(_,until) if now>=*until) {
            *self = Self::Idle;
            Action::Stop
        } else {
            Action::None
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(target_os = "macos")]
pub mod calendar;

pub fn find_link(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '(' | '['))
        .find_map(|word| {
            // Most tokens in a long HTML invitation are ordinary text. Only
            // parse standalone URLs and known labels, never nested redirects.
            let (prefix, rest) = word.split_once(':')?;
            let candidate = if prefix.eq_ignore_ascii_case("https") {
                word
            } else if rest.starts_with("https://")
                && [
                    "link",
                    "join",
                    "meeting",
                    "beitreten",
                    "teilnehmen",
                    "zoom",
                    "teams",
                    "webex",
                    "url",
                ]
                .iter()
                .any(|label| prefix.eq_ignore_ascii_case(label))
            {
                rest
            } else {
                return None;
            };
            let candidate = candidate.trim_end_matches(['.', ',', ')', ']', ';']);
            if candidate.contains("&amp;") {
                let plain = candidate.replace("&amp;", "&");
                Room::from_link(&plain).map(|_| plain)
            } else {
                Room::from_link(candidate).map(|_| candidate.to_owned())
            }
        })
}

pub mod reminders;

#[cfg(target_os = "macos")]
pub mod calls;
