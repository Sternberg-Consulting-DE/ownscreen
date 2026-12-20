use super::{Event, Room, Schedule};
use serde::Serialize;

#[derive(Clone, Serialize)]
pub struct Card {
    pub id: u64,
    pub title: String,
    pub platform: &'static str,
    pub start: i64,
    pub end: i64,
    pub joined: bool,
    pub detail: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    Close,
    Open { url: String, arm: bool },
    AskToRecord,
}

#[derive(Default)]
pub struct Reminders {
    schedule: Schedule,
    priority: Vec<String>,
    current: Option<(u64, Event, bool)>,
    next: u64,
}

impl Reminders {
    pub fn replace(&mut self, profiles: Vec<String>, events: Vec<Event>) {
        for id in &self.priority {
            self.schedule.replace(id, Vec::new());
        }
        for id in &profiles {
            self.schedule.replace(
                id,
                events
                    .iter()
                    .filter(|e| e.profile == *id)
                    .cloned()
                    .collect(),
            );
        }
        self.priority = profiles;
        if let Some((_, event, false)) = &self.current {
            if !events.iter().any(|item| {
                item.profile == event.profile
                    && item.key() == event.key()
                    && item.link == event.link
                    && item.title == event.title
                    && item.end == event.end
            }) || !self.priority.contains(&event.profile)
            {
                self.current = None;
            }
        }
    }
    pub fn next_wake(&self, now: i64) -> Option<i64> {
        self.schedule.next_wake(now, 120)
    }
    pub fn refresh(&mut self, now: i64, recording: bool) -> Option<Card> {
        if recording {
            self.current = None;
            return None;
        }
        if self
            .current
            .as_ref()
            .is_some_and(|(_, event, joined)| !joined && event.end <= now)
        {
            self.current = None;
        }
        if self.current.is_none() {
            let event = self
                .schedule
                .upcoming(now, 120, &self.priority)
                .into_iter()
                .find(|e| e.start >= now - 300)?
                .clone();
            self.next += 1;
            self.current = Some((self.next, event, false));
        }
        self.details()
    }
    pub fn details(&self) -> Option<Card> {
        let (id, event, joined) = self.current.as_ref()?;
        let room = Room::from_link(&event.link)?;
        let platform = match room.0.split('/').next()? {
            "meet" => "Google Meet",
            "teams" => "Microsoft Teams",
            "zoom" => "Zoom",
            _ => "Webex",
        };
        Some(Card {
            id: *id,
            title: event.title.clone(),
            platform,
            start: event.start,
            end: event.end,
            joined: *joined,
            detail: String::new(),
        })
    }
    pub fn decide(&mut self, id: u64, action: &str, now: i64) -> Result<Decision, &'static str> {
        let (current, event, joined) = self.current.as_ref().ok_or("No pending meeting")?;
        if id != *current || (!joined && now >= event.end) {
            return Err("Meeting has changed");
        }
        let key = event.key().ok_or("Invalid meeting")?;
        let decision = match action {
            "later" => {
                self.schedule.snooze(key, now + 60);
                self.current = None;
                return Ok(Decision::Close);
            }
            "dismiss" => Decision::Close,
            "record" if *joined => Decision::AskToRecord,
            "join" | "record" if !joined => Decision::Open {
                url: event.link.clone(),
                arm: action == "record",
            },
            _ => return Err("Unknown action"),
        };
        self.schedule.dismiss(key);
        self.current = None;
        Ok(decision)
    }
}
