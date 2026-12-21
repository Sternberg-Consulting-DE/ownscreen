// Aggregate by recognized client before deciding whether a call started or
// stopped. A client can move input and output between CoreAudio processes.
use crate::CallSignal;
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

type App = &'static str;
const STABLE: Duration = Duration::from_millis(700);
#[derive(Default, Clone, Copy)]
struct Audio {
    input: bool,
    output: bool,
    uncertain: bool,
}
#[derive(Default)]
pub(super) struct Snapshot(BTreeMap<App, Audio>);
impl Snapshot {
    pub fn add(&mut self, app: App, input: Option<bool>, output: Option<bool>) {
        let state = self.0.entry(app).or_default();
        state.input |= input == Some(true);
        state.output |= output == Some(true);
        state.uncertain |= input.is_none() || output.is_none();
    }
    pub fn needs_retry(&self) -> bool {
        self.0
            .values()
            .any(|s| s.uncertain && !(s.input && s.output))
    }
    pub fn active(&self, app: &str) -> Option<bool> {
        let state = self.0.get(app).copied().unwrap_or_default();
        if state.input || state.output {
            Some(true)
        } else if state.uncertain {
            None
        } else {
            Some(false)
        }
    }
}
#[derive(Default)]
struct Client {
    announced: bool,
    hinted: bool,
    pending: Option<(CallSignal, Instant)>,
}
impl Client {
    fn sample(&mut self, s: Audio, now: Instant) -> Option<CallSignal> {
        if s.uncertain && !(s.input && s.output) {
            self.pending = None;
            return None;
        }
        if !s.output {
            self.hinted = false;
        }
        let next = if self.announced {
            (!s.output && !s.input).then_some(CallSignal::Ended)
        } else if s.input && s.output {
            Some(CallSignal::Duplex)
        } else if s.output && !self.hinted {
            Some(CallSignal::Playback)
        } else {
            None
        };
        let Some(signal) = next else {
            self.pending = None;
            return None;
        };
        match self.pending {
            Some((prior, at)) if prior == signal => {
                if now < at {
                    return None;
                }
                self.pending = None;
                match signal {
                    CallSignal::Playback => self.hinted = true,
                    CallSignal::PlaybackStopped => self.hinted = false,
                    CallSignal::Duplex => self.announced = true,
                    CallSignal::Ended => self.announced = false,
                }
                Some(signal)
            }
            _ => {
                self.pending = Some((signal, now + STABLE));
                None
            }
        }
    }
}
#[derive(Default)]
pub(super) struct Tracker(BTreeMap<App, Client>);
impl Tracker {
    // A playback shortcut is provisional. Withdrawing it must never be
    // reported as the end of a confirmed call.
    pub fn lost_hints<'a>(&'a self, snapshot: &'a Snapshot) -> impl Iterator<Item = App> + 'a {
        self.0.iter().filter_map(|(&app, client)| {
            let s = snapshot.0.get(app).copied().unwrap_or_default();
            (client.hinted && !client.announced && !s.output && !s.uncertain).then_some(app)
        })
    }
    pub fn observe(
        &mut self,
        snapshot: Snapshot,
        now: Instant,
        mut report: impl FnMut(App, CallSignal),
    ) {
        for app in snapshot.0.keys() {
            self.0.entry(app).or_default();
        }
        self.0.retain(|app, client| {
            let streams = snapshot.0.get(app).copied().unwrap_or_default();
            if let Some(signal) = client.sample(streams, now) {
                report(app, signal)
            }
            client.announced || client.hinted || client.pending.is_some()
        });
    }
    pub fn next(&self) -> Option<Instant> {
        self.0
            .values()
            .filter_map(|c| c.pending.map(|(_, due)| due))
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(rows: &[(App, bool, bool)]) -> Snapshot {
        let mut state = Snapshot::default();
        for &(app, mic, speaker) in rows {
            state.add(app, Some(mic), Some(speaker));
        }
        state
    }
    #[test]
    fn split_streams_move_between_processes_without_duplicate_calls() {
        let start = Instant::now();
        let mut tracker = Tracker::default();
        let mut signals = Vec::new();
        let split = || sample(&[("Zoom", true, false), ("Zoom", false, true)]);
        assert_eq!(split().active("Zoom"), Some(true));
        tracker.observe(split(), start, |_, _| panic!());
        assert_eq!(tracker.next(), Some(start + STABLE));
        for (ms, state) in [
            (700, split()),
            (800, sample(&[("Zoom", false, true)])),
            (900, Snapshot::default()),
            (1200, split()),
            (2000, split()),
            (2100, Snapshot::default()),
            (2800, Snapshot::default()),
        ] {
            tracker.observe(state, start + Duration::from_millis(ms), |app, signal| {
                signals.push((app, signal))
            });
        }
        assert_eq!(
            signals,
            [("Zoom", CallSignal::Duplex), ("Zoom", CallSignal::Ended)]
        );
        assert!(tracker.next().is_none());
    }
    #[test]
    fn separate_apps_and_short_device_tests_do_not_start_calls() {
        let mut tracker = Tracker::default();
        let start = Instant::now();
        let separate = || sample(&[("Zoom", true, false), ("Slack", false, true)]);
        tracker.observe(separate(), start, |_, _| panic!());
        let mut hints = Vec::new();
        tracker.observe(separate(), start + STABLE, |a, s| hints.push((a, s)));
        assert_eq!(hints, [("Slack", CallSignal::Playback)]);
        tracker.observe(
            sample(&[("Zoom", true, true)]),
            start + STABLE,
            |_, _| panic!(),
        );
        tracker.observe(
            Snapshot::default(),
            start + STABLE + Duration::from_millis(500),
            |_, _| panic!(),
        );
        assert!(tracker.next().is_none());
    }
    #[test]
    fn withdraw_only_playback_hints_on_reliable_silence() {
        let mut tracker = Tracker::default();
        let start = Instant::now();
        for t in [start, start + STABLE] {
            tracker.observe(
                sample(&[("Zoom", false, true), ("Slack", false, true)]),
                t,
                |_, s| assert_eq!(s, CallSignal::Playback),
            );
        }
        let mut uncertain = Snapshot::default();
        uncertain.add("Zoom", None, Some(false));
        uncertain.add("Slack", Some(false), Some(true));
        assert_eq!(tracker.lost_hints(&uncertain).count(), 0);
        tracker.observe(uncertain, start + STABLE, |_, _| panic!());
        let joined = || sample(&[("Slack", true, true)]);
        assert_eq!(tracker.lost_hints(&joined()).collect::<Vec<_>>(), ["Zoom"]);
        tracker.observe(joined(), start + STABLE, |_, _| panic!());
        tracker.observe(joined(), start + STABLE * 2, |app, s| {
            assert_eq!((app, s), ("Slack", CallSignal::Duplex))
        });
        assert_eq!(tracker.lost_hints(&Snapshot::default()).count(), 0);
    }
    #[test]
    fn failed_read_never_confirms_a_hangup() {
        let mut tracker = Tracker::default();
        let start = Instant::now();
        for t in [start, start + STABLE] {
            tracker.observe(sample(&[("Zoom", true, true)]), t, |_, s| {
                assert_eq!(s, CallSignal::Duplex)
            });
        }
        tracker.observe(Snapshot::default(), start + STABLE, |_, _| panic!());
        let mut unknown = Snapshot::default();
        unknown.add("Zoom", None, Some(false));
        assert!(unknown.needs_retry());
        assert_eq!(unknown.active("Zoom"), None);
        tracker.observe(unknown, start + STABLE * 2, |_, _| panic!());
        tracker.observe(
            sample(&[("Zoom", true, true)]),
            start + STABLE * 3,
            |_, _| panic!(),
        );
        assert!(tracker.next().is_none());
    }
}

#[cfg(test)]
#[test]
fn simultaneous_clients_keep_independent_confirmation_times() {
    let start = Instant::now();
    let mut tracker = Tracker::default();
    let mut result = vec![];
    for ms in [0, 400, 700, 1100] {
        let mut state = Snapshot::default();
        state.add("Slack", Some(true), Some(true));
        if ms >= 400 {
            state.add("Zoom", Some(true), Some(true));
        }
        assert!(!state.needs_retry());
        tracker.observe(state, start + Duration::from_millis(ms), |app, signal| {
            result.push((ms, app, signal))
        });
    }
    assert_eq!(
        result,
        [
            (700, "Slack", CallSignal::Duplex),
            (1100, "Zoom", CallSignal::Duplex)
        ]
    );
    assert!(tracker.next().is_none());
}
