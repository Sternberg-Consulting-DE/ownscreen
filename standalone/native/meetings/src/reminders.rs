use super::{Event, Room, Schedule};
use serde::Serialize;

const LATE_SECONDS: i64 = 300;

#[derive(Clone, Serialize)]
pub struct Card {
    pub id: u64,
    pub title: String,
    pub platform: &'static str,
    pub start: i64,
    pub end: i64,
    pub joined: bool,
    pub possible: bool,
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
    live: Option<Card>,
    possible_id: Option<u64>,
    suppress_until: std::collections::HashMap<&'static str, i64>,
}

impl Reminders {
    pub fn update_source(&mut self, id: &str, events: Vec<Event>) {
        self.replace_group(vec![id.to_owned()], events, |profile| profile == id);
    }
    pub fn replace_local(&mut self, profiles: Vec<String>, events: Vec<Event>) {
        self.replace_group(profiles, events, |profile| {
            !matches!(profile, "google" | "outlook")
        });
    }
    fn replace_group(
        &mut self,
        mut profiles: Vec<String>,
        events: Vec<Event>,
        selected: impl Fn(&str) -> bool,
    ) {
        // Keep other accounts' validated events in place. Only accept events
        // from profiles belonging to this refresh, even for malformed input.
        profiles.retain(|id| selected(id));
        let mut groups = std::collections::HashMap::new();
        for id in &profiles {
            groups.insert(id.as_str(), Vec::new());
        }
        for event in events {
            if let Some(group) = groups.get_mut(event.profile.as_str()) {
                group.push(event);
            }
        }
        self.schedule.calendars.retain(|id, _| !selected(id));
        for (id, group) in groups {
            self.schedule.replace(id, group);
        }
        profiles.extend(self.priority.drain(..).filter(|id| !selected(id)));
        self.priority = profiles;
        if let Some((_, event, false)) = &self.current {
            if selected(&event.profile)
                && !self
                    .schedule
                    .calendars
                    .get(&event.profile)
                    .is_some_and(|items| {
                        items.iter().any(|item| {
                            item.start == event.start
                                && item.end == event.end
                                && item.link == event.link
                                && item.title == event.title
                        })
                    })
            {
                self.current = None;
            }
        }
    }
    pub fn replace(&mut self, profiles: Vec<String>, events: Vec<Event>) {
        self.replace_group(profiles, events, |_| true);
    }
    pub fn call(&mut self, platform: &'static str, now: i64) {
        if self
            .suppress_until
            .get(platform)
            .is_some_and(|until| *until > now)
            || self.live.is_some()
        {
            return;
        }
        self.next += 1;
        self.live = Some(Card {
            id: self.next,
            platform,
            title: platform.into(),
            start: 0,
            end: now + 60,
            joined: true,
            possible: false,
            detail: String::new(),
        });
    }
    // Output alone could be a ringtone. Offer a manual shortcut only on the
    // matching invitation. Keep its join link, snooze and normal expiry intact.
    pub fn output_only(&mut self, platform: &str, now: i64) -> bool {
        let Some(card) = self.details() else {
            return false;
        };
        if card.joined
            || card.possible
            || card.platform != platform
            || card.end <= now
            || card.start > now + 120
            || card.start < now.saturating_sub(LATE_SECONDS)
        {
            return false;
        }
        self.possible_id = Some(card.id);
        true
    }
    pub fn end_call(&mut self, platform: &str) -> bool {
        let ended = self.live.as_ref().is_some_and(|c| c.platform == platform);
        if ended {
            self.live = None;
        }
        self.clear_hint(platform) || ended
    }
    pub fn clear_hint(&mut self, platform: &str) -> bool {
        // Another app's live card can be covering a calendar shortcut.
        if self.possible_id.is_some()
            && self
                .invitation()
                .is_some_and(|c| c.possible && c.platform == platform)
        {
            self.possible_id = None;
            return true;
        }
        false
    }
    pub fn clear_call(&mut self) {
        self.possible_id = None;
        self.live = None;
    }
    pub fn next_wake(&self, now: i64) -> Option<i64> {
        self.schedule
            .next_wake(now, 120)
            .into_iter()
            .chain(self.live.as_ref().map(|c| c.end))
            .chain(
                self.current
                    .iter()
                    // The card opens at most two minutes early. Update the label
                    // only at its two transitions, then expire the invitation.
                    .flat_map(|(_, event, _)| {
                        [
                            event.start.saturating_sub(60),
                            event.start,
                            event.start.saturating_add(LATE_SECONDS + 1),
                        ]
                    })
                    .filter(|t| *t > now),
            )
            .min()
    }
    pub fn refresh(&mut self, now: i64, recording: bool) -> Option<Card> {
        // Keep dismissals through brief calendar outages, but never carry room
        // identifiers past the last instant the occurrence could reappear.
        let earliest = now.saturating_sub(LATE_SECONDS);
        self.schedule.dismissed.retain(|key| key.start >= earliest);
        self.schedule
            .snoozed
            .retain(|key, until| key.start >= earliest && *until > now);
        if recording || self.live.as_ref().is_some_and(|c| c.end <= now) {
            self.live = None;
        }
        if recording {
            self.current = None;
            return None;
        }
        if self.current.as_ref().is_some_and(|(_, event, joined)| {
            !joined && (event.end <= now || event.start < earliest)
        }) {
            self.current = None;
        }
        if self.current.is_none() && self.live.is_none() {
            let event = self
                .schedule
                .upcoming_since(now, 120, &self.priority, earliest)
                .into_iter()
                .next()?
                .clone();
            self.next += 1;
            self.current = Some((self.next, event, false));
        }
        self.details()
    }
    pub fn meet_code(&self, id: u64) -> Option<String> {
        let (current, event, _) = self.current.as_ref()?;
        if *current != id || self.live.is_some() {
            return None;
        }
        Room::from_link(&event.link)?.meet_code().map(str::to_owned)
    }

    pub fn details(&self) -> Option<Card> {
        if let Some(card) = self.live.as_ref() {
            // Never retain a calendar title in the independent audio prompt.
            // The invitation can expire or be revoked while the call continues.
            let mut live = card.clone();
            if let Some(invite) = self.invitation().filter(|c| c.platform == live.platform) {
                live.title = invite.title;
            }
            return Some(live);
        }
        self.invitation()
    }
    fn invitation(&self) -> Option<Card> {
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
            possible: self.possible_id == Some(*id),
            detail: String::new(),
        })
    }
    #[cfg(test)]
    pub fn decide(&mut self, id: u64, action: &str, now: i64) -> Result<Decision, &'static str> {
        self.decide_with(id, action, now, |_| true)
    }
    pub fn decide_with(
        &mut self,
        id: u64,
        action: &str,
        now: i64,
        open: impl FnOnce(&str) -> bool,
    ) -> Result<Decision, &'static str> {
        if let Some(card) = self.live.as_ref() {
            if card.id != id || now >= card.end {
                return Err("Call has changed");
            }
            let decision = match action {
                "record" => Decision::AskToRecord,
                "dismiss" => Decision::Close,
                _ => return Err("Invalid action"),
            };
            let platform = card.platform;
            // A short device switch can look like a new call. Calendar cards
            // are scheduled independently and remain available during this gap.
            self.suppress_until.insert(platform, now + 30);
            self.live = None;
            if self.details().is_some_and(|c| c.platform == platform) {
                if let Some((_, event, _)) = self.current.take() {
                    if let Some(key) = event.key() {
                        self.schedule.dismiss(key);
                    }
                }
            }
            return Ok(decision);
        }
        let (current, event, joined) = self.current.as_ref().ok_or("No pending meeting")?;
        if id != *current
            || (!joined && (now >= event.end || event.start < now.saturating_sub(LATE_SECONDS)))
        {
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
            "already" if self.possible_id == Some(id) => Decision::AskToRecord,
            "record" if *joined => Decision::AskToRecord,
            "join" | "record" if !joined => Decision::Open {
                url: event.link.clone(),
                arm: action == "record",
            },
            _ => return Err("Unknown action"),
        };
        if let Decision::Open { url, .. } = &decision {
            if !open(url) {
                return Err("Could not open the meeting link. Please retry.");
            }
        }
        if let Some(card) = self.details() {
            self.suppress_until.insert(card.platform, now + 120);
        }
        self.schedule.dismiss(key);
        self.current = None;
        Ok(decision)
    }
}

#[test]
fn calendar_updates_are_isolated_and_deduplicated() {
    let mut r = Reminders::default();
    let event = |profile: &str| Event {
        profile: profile.into(),
        title: "Shared".into(),
        link: "https://meet.google.com/abc-defg-hij".into(),
        start: 120,
        end: 300,
    };
    r.update_source("google", vec![event("google")]);
    r.update_source("outlook", vec![event("outlook")]);
    r.replace_local(vec!["local".into()], vec![event("local")]);
    r.replace_local(vec![], vec![]);
    r.update_source("outlook", vec![]);
    let card = r.refresh(20, false).unwrap();
    r.decide(card.id, "dismiss", 21).unwrap();
    r.update_source("outlook", vec![event("outlook")]);
    assert!(r.refresh(22, false).is_none());
}

#[test]
fn reminder_history_expires_without_resurfacing_dismissed_calls() {
    let event = Event {
        profile: "local".into(),
        title: "Demo".into(),
        link: "https://meet.google.com/abc-defg-hij".into(),
        start: 1200,
        end: 3000,
    };
    let mut r = Reminders::default();
    r.update_source("local", vec![event.clone()]);
    let card = r.refresh(1100, false).unwrap();
    r.decide(card.id, "later", 1100).unwrap();
    assert!(r.refresh(1159, false).is_none());
    assert_eq!(r.schedule.snoozed.len(), 1);
    let card = r.refresh(1160, false).unwrap();
    assert!(r.schedule.snoozed.is_empty());
    r.decide(card.id, "dismiss", 1160).unwrap();
    r.update_source("local", vec![]);
    r.refresh(1300, false);
    r.update_source("local", vec![event.clone()]);
    assert!(r.refresh(1500, false).is_none());
    assert_eq!(r.schedule.dismissed.len(), 1);
    assert!(r.refresh(1501, true).is_none());
    assert!(r.schedule.dismissed.is_empty());
    assert!(r.refresh(1502, false).is_none());
    let mut next = event.clone();
    next.start = 1600;
    r.update_source("local", vec![event, next]);
    assert_eq!(r.refresh(1503, false).unwrap().start, 1600);
}

#[test]
#[ignore = "manual release-mode benchmark for long-running meetings"]
fn benchmark_late_reminders() {
    use std::{hint::black_box, time::Instant};
    let mut r = Reminders::default();
    let event = Event {
        profile: "local".into(),
        title: "Demo".into(),
        link: "https://meet.google.com/abc-defg-hij".into(),
        start: 1200,
        end: 50000,
    };
    let events = (0..10000)
        .map(|i| Event {
            start: event.start + i,
            ..event.clone()
        })
        .collect();
    r.update_source("local", events);
    let mut samples = Vec::new();
    for _ in 0..101 {
        let start = Instant::now();
        assert!(black_box(&mut r).refresh(12000, false).is_none());
        samples.push(start.elapsed().as_nanos());
    }
    samples.sort_unstable();
    println!(
        "late reminders median_ns={} p95_ns={}",
        samples[50], samples[95]
    );
}
