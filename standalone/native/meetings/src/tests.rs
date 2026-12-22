use super::*;

#[test]
fn studio_room_hint_excludes_query_parameters_and_other_platforms() {
    for link in [
        "https://meet.google.com/abc-defg-hij?authuser=1",
        "https://nam01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fmeet.google.com%2Fabc-defg-hij%3Fauthuser%3D1&data=x",
    ] {
        assert_eq!(Room::from_link(link).unwrap().meet_code(), Some("abc-defg-hij"));
    }
    assert_eq!(
        Room::from_link("https://zoom.us/j/123?pwd=x")
            .unwrap()
            .meet_code(),
        None
    );
}

#[test]
fn studio_room_hint_only_for_the_current_invitation() {
    let mut r = reminders::Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    let card = r.refresh(1100, false).unwrap();
    assert_eq!(r.meet_code(card.id).as_deref(), Some("abc-defg-hij"));
    assert_eq!(r.meet_code(card.id + 1), None);
    r.replace(vec![], vec![]);
    r.refresh(1101, false);
    assert_eq!(r.meet_code(card.id), None);
}

fn invite(profile: &str) -> Event {
    Event {
        profile: profile.into(),
        title: "Demo".into(),
        link: "https://meet.google.com/abc-defg-hij?authuser=1".into(),
        start: 1200,
        end: 1500,
    }
}
fn room() -> Room {
    invite("one").key().unwrap().room
}
#[test]
fn trusted_links_only() {
    for link in [
        "https://meet.google.com.fake.invalid/abc-defg-hij",
        "http://meet.google.com/abc-defg-hij",
        "https://a@zoom.us/j/123",
        "https://zoom.us:9090/j/123",
        "https://teams.microsoft.com/",
        "javascript:alert(1)",
        "https://notzoom.us/j/123",
    ] {
        assert!(Room::from_link(link).is_none(), "{link}");
    }
    assert_eq!(
        Room::from_link("https://us01.zoom.us/j/123?pwd=hello").unwrap(),
        Room::from_link("https://zoom.us/wc/123/join").unwrap()
    );
    assert_eq!(
        Room::from_link("https://teams.microsoft.com/meet/234?p=1").unwrap(),
        Room::from_link("https://teams.cloud.microsoft/meet/234?p=2").unwrap()
    );
}
#[test]
fn dismissal_is_per_occurrence_and_preferred_profile_wins() {
    let mut s = Schedule::default();
    let profiles = ["two".into(), "one".into()];
    let a = invite("one");
    let mut b = invite("two");
    b.link = "https://meet.google.com/abc-defg-hij".into();
    s.replace("one", vec![a.clone()]);
    s.replace("two", vec![b.clone()]);
    assert!(s.upcoming(1079, 120, &profiles).is_empty());
    assert_eq!(s.next_wake(1000, 120), Some(1080));
    let items = s.upcoming(1080, 120, &profiles);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].profile, "two");
    s.snooze(a.key().unwrap(), 1100);
    assert!(s.upcoming(1090, 120, &profiles).is_empty());
    assert_eq!(s.next_wake(1090, 120), Some(1100));
    assert_eq!(s.upcoming(1100, 120, &profiles).len(), 1);
    s.dismiss(a.key().unwrap());
    assert!(s.upcoming(1200, 120, &profiles).is_empty());
    b.start = 1300;
    s.replace("two", vec![b]);
    assert_eq!(s.upcoming(1200, 120, &profiles).len(), 1);
    s.replace("two", vec![]);
    assert!(s.upcoming(1200, 120, &profiles).is_empty());
}
#[test]
fn wrong_profile_and_invalid_times_are_ignored() {
    let mut s = Schedule::default();
    let mut e = invite("one");
    e.end = e.start;
    s.replace("one", vec![invite("two"), e]);
    assert_eq!(s.next_wake(1000, 120), None);
}
#[test]
fn no_auto_start_without_matching_unexpired_intent() {
    let mut s = State::default();
    assert_eq!(s.joined(room(), 0), Action::Ask);
    assert_eq!(s.arm(room(), 10), Action::Join);
    assert_eq!(s.joined(Room("other".into()), 20), Action::None);
    assert_eq!(s.joined(room(), 310), Action::Ask);
    assert_eq!(s.arm(room(), 350), Action::Join);
    assert_eq!(s.joined(room(), 351), Action::Start);
    assert_eq!(s.joined(room(), 352), Action::None);
}
#[test]
fn stop_requires_confirmed_departure_and_grace_period() {
    let mut s = State::default();
    s.started(room());
    assert_eq!(s.tick(10000), Action::None);
    assert_eq!(s.left(&Room("other".into()), 10000), Action::None);
    assert_eq!(s.left(&room(), 10001), Action::Warn);
    assert_eq!(s.tick(10010), Action::None);
    assert_eq!(s.joined(room(), 10010), Action::None);
    assert_eq!(s.tick(10011), Action::None);
    assert_eq!(s.left(&room(), 10012), Action::Warn);
    assert_eq!(s.tick(10022), Action::Stop);
    assert_eq!(s.tick(10023), Action::None);
}
#[test]
fn keep_recording_disables_automatic_stop() {
    let mut s = State::default();
    s.started(room());
    s.left(&room(), 10);
    s.keep_recording();
    assert_eq!(s.left(&room(), 20), Action::None);
    assert_eq!(s.tick(1000), Action::None);
}
#[test]
fn invitation_extraction_keeps_passcodes_for_joining() {
    assert_eq!(find_link("Agenda https://example.com\nJoin <a href=\"https://us02.zoom.us/j/123?pwd=test&amp;lang=en\">Meet</a>").unwrap(),"https://us02.zoom.us/j/123?pwd=test&lang=en");
    assert_eq!(
        find_link("Call (https://meet.google.com/abc-defg-hij).").unwrap(),
        "https://meet.google.com/abc-defg-hij"
    );
    assert_eq!(
        find_link("https://attacker.invalid/?redirect=https://meet.google.com/abc-defg-hij"),
        None
    );
}

#[test]
fn changed_link_cannot_be_opened_from_stale_card() {
    use crate::reminders::*;
    let mut r = Reminders::default();
    let mut e = invite("a");
    r.replace(vec!["a".into()], vec![e.clone()]);
    let old = r.refresh(1100, false).unwrap();
    e.link = "https://zoom.us/j/345?pwd=test".into();
    r.replace(vec!["a".into()], vec![e.clone()]);
    let new = r.refresh(1101, false).unwrap();
    assert!(r.decide(old.id, "record", 1101).is_err());
    assert_eq!(
        r.decide(new.id, "record", 1101).unwrap(),
        Decision::Open {
            url: e.link,
            arm: true
        }
    );
    assert!(r.refresh(1110, false).is_none());
}
#[test]
fn later_closes_without_arm_and_recording_suppresses_prompts() {
    use crate::reminders::*;
    let mut r = Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    assert!(r.refresh(1090, true).is_none());
    let old = r.refresh(1100, false).unwrap();
    assert_eq!(r.decide(old.id, "later", 1100).unwrap(), Decision::Close);
    assert_eq!(r.next_wake(1100), Some(1160));
    assert!(r.refresh(1159, false).is_none());
    let current = r.refresh(1160, false).unwrap();
    assert!(matches!(
        r.decide(current.id, "join", 1160),
        Ok(Decision::Open { arm: false, .. })
    ));
}

#[test]
fn active_call_is_only_a_prompt_and_expires() {
    use crate::reminders::*;
    let mut r = Reminders::default();
    r.call("Zoom", 100);
    let card = r.refresh(100, false).unwrap();
    assert!(card.joined);
    assert!(r.decide(card.id, "join", 101).is_err());
    assert_eq!(
        r.decide(card.id, "record", 102).unwrap(),
        Decision::AskToRecord
    );
    r.call("Zoom", 120);
    assert!(r.refresh(180, false).is_none());
    r.call("Zoom", 200);
    assert!(r.refresh(201, true).is_none());
}

#[test]
fn disabling_call_detection_restores_calendar_and_revocation_clears_it() {
    use crate::reminders::*;
    let mut r = Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    let old = r.refresh(1100, false).unwrap();
    r.call("Zoom", 1101);
    assert!(r.refresh(1102, false).unwrap().joined);
    r.clear_call();
    assert_eq!(r.refresh(1103, false).unwrap().id, old.id);
    r.replace(vec![], vec![]);
    assert!(r.refresh(1104, false).is_none());
    assert!(r.decide(old.id, "record", 1105).is_err());
}

#[test]
fn failed_launch_keeps_the_invitation_available() {
    use crate::reminders::*;
    let mut r = Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    let id = r.refresh(1100, false).unwrap().id;
    assert!(r.decide_with(id, "record", 1101, |_| false).is_err());
    assert!(matches!(
        r.decide(id, "join", 1102),
        Ok(Decision::Open { arm: false, .. })
    ));
}

#[test]
fn expired_card_yields_to_next_meeting_and_join_does_not_silence_other_apps() {
    let mut reminders = reminders::Reminders::default();
    let mut first = invite("one");
    first.end = 5000;
    let mut second = invite("one");
    second.start = 1610;
    second.end = 2100;
    second.title = "Next".into();
    reminders.replace(vec!["one".into()], vec![first, second]);
    let old = reminders.refresh(1100, false).unwrap();
    assert_eq!(reminders.next_wake(1490), Some(1501));
    assert!(reminders.decide(old.id, "join", 1501).is_err());
    let next = reminders.refresh(1501, false).unwrap();
    assert_eq!(next.title, "Next");
    reminders.decide(next.id, "join", 1501).unwrap();
    reminders.call("Google Meet", 1502);
    assert!(reminders.refresh(1502, false).is_none());
    reminders.call("Zoom", 1503);
    assert_eq!(reminders.refresh(1503, false).unwrap().platform, "Zoom");
}

#[test]
fn output_is_only_a_shortcut_for_a_matching_invitation() {
    use crate::reminders::*;
    let mut r = Reminders::default();
    assert!(!r.output_only("Zoom", 1100));
    let mut event = invite("a");
    event.link = "https://zoom.us/j/123".into();
    r.replace(vec!["a".into()], vec![event]);
    let id = r.refresh(1100, false).unwrap().id;
    assert!(!r.output_only("Microsoft Teams", 1101));
    assert!(r.decide(id, "already", 1102).is_err());
    assert!(r.output_only("Zoom", 1103));
    assert!(!r.output_only("Zoom", 1104));
    let card = r.refresh(1105, false).unwrap();
    assert!(card.possible && !card.joined);
    r.clear_call();
    assert!(r.decide(id, "already", 1106).is_err());
    assert!(r.output_only("Zoom", 1107));
    assert_eq!(
        r.decide_with(id, "already", 1108, |_| panic!("must not reopen link"))
            .unwrap(),
        Decision::AskToRecord
    );
    assert!(r.refresh(1109, false).is_none());
}

#[test]
fn meeting_label_does_not_need_a_space() {
    assert_eq!(find_link("javascript:https://zoom.us/j/12"), None);
    assert_eq!(
        find_link("Beitreten:https://zoom.us/j/12?pwd=keep").unwrap(),
        "https://zoom.us/j/12?pwd=keep"
    );
    assert_eq!(
        find_link("https://example.invalid/next:https://zoom.us/j/12"),
        None
    );
    assert_eq!(find_link("Join:https://zoom.us.example.invalid/j/12"), None);
}

#[test]
fn protected_invitation_matches_direct_room_and_opens_original() {
    use crate::reminders::*;
    for direct in [
        "https://meet.google.com/abc-defg-hij?authuser=1",
        "https://teams.microsoft.com/l/meetup-join/19%3ameeting_test%40thread.v2/0?context=%7B%7D",
        "https://teams.cloud.microsoft/meet/123456?p=keep",
        "https://us01.zoom.us/j/12345?pwd=keep&lang=en",
        "https://demo.webex.com/meet/user",
        "https://demo.webex.com/demo/j.php?MTID=11112222333344445555666677778888_I_123456",
    ] {
        let mut protected = Url::parse("https://eur01.safelinks.protection.outlook.com/").unwrap();
        protected
            .query_pairs_mut()
            .append_pair("url", direct)
            .append_pair("data", "a+b")
            .append_pair("sdata", "test");
        let mut event = invite("a");
        event.link = find_link(&format!(
            "<a href=\"{}\">Join</a>",
            protected.as_str().replace('&', "&amp;")
        ))
        .unwrap();
        assert_eq!(event.link, protected.as_str());
        let mut copy = invite("b");
        copy.link = direct.into();
        assert!(event.key().is_some());
        assert_eq!(event.key(), copy.key());
        let mut reminders = Reminders::default();
        reminders.replace(vec!["a".into()], vec![event]);
        let card = reminders.refresh(1100, false).unwrap();
        let decision = reminders
            .decide_with(card.id, "record", 1100, |url| {
                assert_eq!(url, protected.as_str());
                true
            })
            .unwrap();
        assert_eq!(
            decision,
            Decision::Open {
                url: protected.into(),
                arm: true
            }
        );
        reminders.replace(vec!["b".into()], vec![copy]);
        assert!(reminders.refresh(1101, false).is_none());
    }
}
#[test]
fn unsupported_wrappers_are_not_meeting_rooms() {
    for link in [
        "https://safelinks.protection.outlook.com.invalid/?url=https%3A%2F%2Fzoom.us%2Fj%2F123",
        "https://notsafelinks.protection.outlook.com/?url=https://zoom.us/j/123",
        "https://safelinks.protection.outlook.com/other?url=https://zoom.us/j/123",
        "https://safelinks.protection.outlook.com/?url=https://zoom.us/j/123&URL=https://example.org",
        "https://safelinks.protection.outlook.com/?url=https://zoom.us/j/123&url=https://zoom.us/j/456",
        "https://safelinks.protection.outlook.com/?url=https://safelinks.protection.outlook.com/?url=https://zoom.us/j/123",
        "https://safelinks.protection.outlook.com/?url=https://zoom.us.invalid/j/123",
        "https://safelinks.protection.outlook.com/?url=http://zoom.us/j/123",
        "https://safelinks.protection.outlook.com/?url=https://user@zoom.us/j/123",
        "https://safelinks.protection.outlook.com/?url=https://zoom.us/j/123%0A",
        "https://safelinks.protection.outlook.com/?url=javascript:alert",
    ] {assert_eq!(find_link(link),None,"{link}");}
}

#[test]
fn ended_call_restores_invitation_without_stale_actions() {
    let mut r = reminders::Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    let id = r.refresh(1100, false).unwrap().id;
    assert!(r.output_only("Google Meet", 1101));
    r.call("Google Meet", 1102);
    let live = r.details().unwrap().id;
    assert!(!r.end_call("Zoom"));
    assert_eq!(r.details().unwrap().id, live);
    assert!(r.end_call("Google Meet"));
    let restored = r.refresh(1103, false).unwrap();
    assert_eq!(restored.id, id);
    assert!(!restored.possible && !restored.joined);
    assert!(r.decide(live, "record", 1104).is_err());
    assert!(r.decide(id, "already", 1104).is_err());
    assert!(r.decide(id, "join", 1104).is_ok());
}

#[test]
fn reconnect_cooldowns_are_independent_and_expire() {
    let mut r = reminders::Reminders::default();
    for (app, action) in [("Zoom", "dismiss"), ("Microsoft Teams", "record")] {
        r.call(app, 100);
        r.decide(r.details().unwrap().id, action, 101).unwrap();
        assert!(!r.end_call(app));
    }
    r.call("Zoom", 130);
    r.call("Microsoft Teams", 130);
    assert!(r.details().is_none());
    r.call("Zoom", 131);
    assert_eq!(r.details().unwrap().platform, "Zoom");
    assert!(r.end_call("Zoom"));
    assert!(r.refresh(132, false).is_none());
}

#[test]
fn reconnect_does_not_hide_the_next_invitation() {
    let mut r = reminders::Reminders::default();
    r.call("Google Meet", 1098);
    r.decide(r.details().unwrap().id, "dismiss", 1099).unwrap();
    r.replace(vec!["a".into()], vec![invite("a")]);
    r.call("Google Meet", 1100);
    let card = r.refresh(1100, false).unwrap();
    assert!(!card.joined);
    assert!(r.output_only("Google Meet", 1101));
    r.call("Zoom", 1102);
    assert!(r.end_call("Google Meet"));
    assert_eq!(r.details().unwrap().platform, "Zoom");
    assert!(r.end_call("Zoom"));
    assert!(!r.details().unwrap().possible);
}

#[test]
fn ringtone_stops_without_dismissing_invitation_or_live_prompt() {
    let mut r = reminders::Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    let id = r.refresh(1100, false).unwrap().id;
    assert!(r.output_only("Google Meet", 1101));
    assert!(!r.clear_hint("Zoom"));
    assert!(r.details().unwrap().possible);
    assert!(r.clear_hint("Google Meet"));
    assert!(!r.clear_hint("Google Meet"));
    assert!(r.decide(id, "already", 1102).is_err());
    assert!(r.output_only("Google Meet", 1103));
    r.call("Google Meet", 1104);
    assert!(r.clear_hint("Google Meet"));
    assert!(r.details().unwrap().joined);
    assert!(r.end_call("Google Meet"));
    assert_eq!(r.refresh(1105, false).unwrap().id, id);
    assert!(r.decide(id, "join", 1106).is_ok());
}

#[test]
fn invitation_clock_wakes_at_label_changes_and_skips_elapsed_deadlines() {
    let mut reminders = reminders::Reminders::default();
    let mut event = invite("a");
    event.end = 1800;
    reminders.replace(vec!["a".into()], vec![event.clone()]);
    assert_eq!(reminders.next_wake(1079), Some(1080));
    let id = reminders.refresh(1080, false).unwrap().id;
    assert_eq!(reminders.next_wake(1080), Some(1140));
    assert_eq!(reminders.refresh(1140, false).unwrap().id, id);
    assert_eq!(reminders.next_wake(1140), Some(1200));
    assert_eq!(reminders.refresh(1200, false).unwrap().id, id);
    assert_eq!(reminders.next_wake(1200), Some(1501));
    event.start = 1317;
    reminders.replace(vec!["a".into()], vec![event]);
    assert_ne!(reminders.refresh(1201, false).unwrap().id, id);
    assert_eq!(reminders.next_wake(1201), Some(1257));
    assert_eq!(reminders.next_wake(1269), Some(1317));
    assert_eq!(reminders.next_wake(1330), Some(1618));
    reminders.refresh(1330, true);
    assert_eq!(reminders.next_wake(1330), Some(1800));
}

#[test]
fn live_prompt_drops_revoked_calendar_title_and_keeps_the_call() {
    let mut r = reminders::Reminders::default();
    r.replace(vec!["a".into()], vec![invite("a")]);
    r.refresh(1100, false).unwrap();
    r.call("Google Meet", 1101);
    let call = r.details().unwrap();
    assert_eq!(call.title, "Demo");
    r.replace(vec![], vec![]);
    assert_eq!(r.details().unwrap().title, "Google Meet");
    let current = r.refresh(1102, false).unwrap();
    assert_eq!(current.id, call.id);
    assert!(current.joined);
    assert_eq!(
        r.decide(current.id, "record", 1103),
        Ok(reminders::Decision::AskToRecord)
    );
}

#[test]
fn expired_or_replaced_invitation_cannot_label_an_existing_call() {
    let mut r = reminders::Reminders::default();
    let mut event = invite("a");
    event.end = 1210;
    r.replace(vec!["a".into()], vec![event.clone()]);
    r.refresh(1201, false).unwrap();
    r.call("Google Meet", 1202);
    assert_eq!(r.details().unwrap().title, "Demo");
    assert_eq!(r.refresh(1210, false).unwrap().title, "Google Meet");
    r.end_call("Google Meet");
    event.end = 1500;
    r.replace(vec!["a".into()], vec![event.clone()]);
    r.refresh(1211, false).unwrap();
    r.call("Google Meet", 1212);
    event.title = "Replacement".into();
    r.replace(vec!["a".into()], vec![event]);
    let live = r.refresh(1213, false).unwrap();
    assert_eq!(live.title, "Google Meet");
    r.decide(live.id, "dismiss", 1214).unwrap();
    assert_eq!(r.refresh(1215, false).unwrap().title, "Replacement");
    r.call("Zoom", 1216);
    assert_eq!(r.details().unwrap().title, "Zoom");
}

#[test]
#[ignore = "manual release-mode calendar lookup benchmark"]
fn benchmark_upcoming_calendar_lookup() {
    use std::{hint::black_box, time::Instant};
    let profiles = vec!["a".to_owned()];
    for count in [100, 1_000, 10_000] {
        let mut schedule = Schedule::default();
        let events = (0..count)
            .map(|index| {
                let start = 1_200 + (index - count / 2) * 900;
                Event {
                    start,
                    end: start + 600,
                    ..invite("a")
                }
            })
            .collect();
        schedule.replace("a", events);
        let mut samples = vec![];
        for _ in 0..101 {
            let start = Instant::now();
            let result = black_box(schedule.upcoming(black_box(1_100), 120, &profiles));
            samples.push(start.elapsed().as_nanos());
            assert_eq!(result.len(), 1);
            assert_eq!(result[0].start, 1_200);
        }
        samples.sort_unstable();
        println!(
            "calendar entries={count} median_ns={} p95_ns={}",
            samples[50], samples[95]
        );
    }
}

#[test]
fn reminder_lookup_includes_exact_lead_and_excludes_exact_end() {
    let mut schedule = Schedule::default();
    let profiles = vec!["a".to_owned()];
    schedule.replace("a", vec![invite("a")]);
    assert!(schedule.upcoming(1079, 120, &profiles).is_empty());
    assert_eq!(schedule.upcoming(1080, 120, &profiles).len(), 1);
    assert_eq!(schedule.upcoming(1499, 120, &profiles).len(), 1);
    assert!(schedule.upcoming(1500, 120, &profiles).is_empty());
    assert!(schedule.upcoming(1199, 0, &profiles).is_empty());
    assert_eq!(schedule.upcoming(1200, 0, &profiles).len(), 1);
}

#[test]
#[ignore = "manual release-mode source refresh benchmark"]
fn benchmark_source_refresh() {
    use std::{hint::black_box, time::Instant};
    for count in [100, 1000, 10000] {
        let mut r = reminders::Reminders::default();
        r.update_source("outlook", vec![invite("outlook"); count]);
        let mut samples = Vec::new();
        for _ in 0..101 {
            let source = vec![invite("google")];
            let start = Instant::now();
            black_box(&mut r).update_source("google", source);
            samples.push(start.elapsed().as_nanos());
        }
        samples.sort_unstable();
        println!(
            "unchanged={count} median_ns={} p95_ns={}",
            samples[50], samples[95]
        );
        r.update_source("google", vec![]);
        assert!(r.refresh(1100, false).is_some());
    }
}

#[test]
fn partial_refresh_cannot_inject_or_replace_another_accounts_invitation() {
    let mut r = reminders::Reminders::default();
    r.update_source("outlook", vec![invite("outlook")]);
    let first = r.refresh(1100, false).unwrap();
    let mut foreign = invite("outlook");
    foreign.title = "Wrong account".into();
    r.update_source("google", vec![foreign.clone()]);
    r.replace_local(vec!["local".into(), "outlook".into()], vec![foreign]);
    assert_eq!(r.refresh(1101, false).unwrap().id, first.id);
    assert_eq!(r.details().unwrap().title, "Demo");
    r.update_source("outlook", vec![]);
    assert!(r.refresh(1102, false).is_none());
    assert_eq!(r.next_wake(1102), None);
}

#[test]
fn partial_refresh_removes_missing_local_profiles_and_keeps_the_active_one() {
    let mut r = reminders::Reminders::default();
    let mut later = invite("b");
    later.start += 30;
    r.replace_local(
        vec!["a".into(), "b".into()],
        vec![invite("a"), later.clone()],
    );
    let first = r.refresh(1100, false).unwrap();
    r.replace_local(vec!["a".into()], vec![invite("a")]);
    assert_eq!(r.refresh(1101, false).unwrap().id, first.id);
    r.replace_local(vec!["b".into()], vec![later]);
    assert!(r.refresh(1102, false).is_none());
    assert_eq!(r.next_wake(1102), Some(1110));
    assert_ne!(r.refresh(1110, false).unwrap().id, first.id);
}

#[test]
fn scheduled_webex_invitation_preserves_link_and_distinguishes_sites_and_instances() {
    use crate::reminders::{Decision, Reminders};
    let link = "https://demo.webex.com/demo/j.php?MTID=M11112222333344445555666677778888&lang=de";
    let room = Room::from_link(link).unwrap();
    assert_eq!(
        Room::from_link(&link.replace("lang=de", "lang=en")).unwrap(),
        room
    );
    for other in [
        link.replace("demo.webex", "other.webex"),
        link.replace("/demo/", "/other/"),
        link.replace("1111", "2222"),
        link.replace("8888", "8888_I_123456"),
        "https://demo.webex.com/meet/demo".to_owned(),
    ] {
        assert_ne!(Room::from_link(&other).unwrap(), room);
    }
    let mut event = invite("a");
    event.link = find_link(&format!("Webex:{}", link.replace('&', "&amp;"))).unwrap();
    let mut r = Reminders::default();
    r.update_source("a", vec![event]);
    let card = r.refresh(1100, false).unwrap();
    assert_eq!(card.platform, "Webex");
    assert!(r.output_only("Webex", 1101));
    assert_eq!(
        r.decide(card.id, "record", 1102),
        Ok(Decision::Open {
            url: link.into(),
            arm: true
        })
    );
}

#[test]
fn scheduled_webex_rejects_ambiguous_ids_and_lookalikes() {
    let base = "https://demo.webex.com/demo/j.php";
    let id = "M11112222333344445555666677778888";
    for link in [
        base.to_owned(),
        format!("{base}?MTID="),
        format!("{base}?MTID=1234"),
        format!("{base}?MTID={id}&mtid={id}"),
        format!("{base}?MTID={id}_I_"),
        format!("{base}?MTID={id}_I_other"),
        format!("{base}?MTID={id}%2F"),
        format!("{base}/redirect?MTID={id}"),
        format!("https://demo.webex.com.invalid/demo/j.php?MTID={id}"),
        format!("https://demo.webex.com/%2F/j.php?MTID={id}"),
    ] {
        assert!(Room::from_link(&link).is_none(), "{link}");
    }
}

#[test]
fn long_invite_skips_non_links_and_rejects_embedded_urls() {
    let notes = "<p style='margin:0'>Notes: weekly sync</p>".repeat(2000);
    for prefix in ["https://redirect.invalid/?q=", "mailto:", "unknown:"] {
        assert!(find_link(&format!(
            "{notes} {prefix}https://teams.microsoft.com/meet/123"
        ))
        .is_none());
    }
    let url = "HTTPS://teams.microsoft.com/meet/123?p=demo";
    assert_eq!(find_link(&format!("{notes} {url}")).as_deref(), Some(url));
    assert_eq!(
        find_link("Teilnehmen:https://teams.microsoft.com/meet/456").as_deref(),
        Some("https://teams.microsoft.com/meet/456")
    );
}
