//! EventKit accounts configured on this Mac. Access only after an explicit user action.
use super::{find_link, Event};
use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_event_kit::{EKAuthorizationStatus, EKEntityType, EKEventStatus, EKEventStore};
use objc2_foundation::{NSArray, NSDate, NSError};
use std::{sync::mpsc::sync_channel, time::Duration};

fn allowed() -> bool {
    // SAFETY: query a defined entity type. No access is requested here.
    unsafe {
        EKEventStore::authorizationStatusForEntityType(EKEntityType::Event)
            == EKAuthorizationStatus::FullAccess
    }
}

// Call on a worker thread. The OS presents its own permission sheet.
pub fn connect() -> Result<Vec<(String, String)>, String> {
    // SAFETY: the callback captures a thread-safe sender. EventKit copies the block
    // for async delivery. No Objective-C objects cross threads.
    unsafe {
        let store = EKEventStore::new();
        if !allowed() {
            let (tx, rx) = sync_channel(1);
            let block = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
                let _ = tx.try_send(granted.as_bool());
            });
            store.requestFullAccessToEventsWithCompletion(RcBlock::as_ptr(&block) as *mut _);
            if !rx.recv_timeout(Duration::from_secs(120)).unwrap_or(false) {
                return Err("Calendar access is disabled. Check System Settings.".into());
            }
        }
        Ok(store
            .calendarsForEntityType(EKEntityType::Event)
            .iter()
            .map(|cal| {
                let name = cal.title().to_string();
                let title = match cal.source().map(|source| source.title().to_string()) {
                    Some(source) if !source.is_empty() && source != name => {
                        format!("{source} · {name}")
                    }
                    _ => name,
                };
                (cal.calendarIdentifier().to_string(), title)
            })
            .collect())
    }
}

pub fn read(profiles: &[String], now: i64) -> Result<Vec<Event>, String> {
    if profiles.is_empty() {
        return Ok(vec![]);
    }
    if !allowed() {
        return Err("Calendar access is disabled.".into());
    }
    // SAFETY: calendars and predicates all belong to this one store. Copy only
    // meeting fields into Rust. Never retain invitation contents or notes.
    unsafe {
        let store = EKEventStore::new();
        let selected: Vec<_> = store
            .calendarsForEntityType(EKEntityType::Event)
            .iter()
            .filter(|c| profiles.contains(&c.calendarIdentifier().to_string()))
            .collect();
        if selected.is_empty() {
            return Ok(vec![]);
        }
        let calendars = NSArray::from_retained_slice(&selected);
        let start = NSDate::dateWithTimeIntervalSince1970(now as f64 - 3600.);
        let end = NSDate::dateWithTimeIntervalSince1970(now as f64 + 86400.);
        let predicate =
            store.predicateForEventsWithStartDate_endDate_calendars(&start, &end, Some(&calendars));
        let mut meetings = vec![];
        for item in store.eventsMatchingPredicate(&predicate).iter() {
            if item.isAllDay() || item.status() == EKEventStatus::Canceled {
                continue;
            }
            let Some(cal) = item.calendar() else { continue };
            let link = item
                .URL()
                .and_then(|u| u.absoluteString())
                .and_then(|s| find_link(&s.to_string()))
                .or_else(|| item.location().and_then(|s| find_link(&s.to_string())))
                .or_else(|| item.notes().and_then(|s| find_link(&s.to_string())));
            if let Some(link) = link {
                meetings.push(Event {
                    profile: cal.calendarIdentifier().to_string(),
                    title: item.title().to_string(),
                    link,
                    start: item.startDate().timeIntervalSince1970() as i64,
                    end: item.endDate().timeIntervalSince1970() as i64,
                });
            }
        }
        Ok(meetings)
    }
}

// Keep one store alive while subscribed. All Objective-C objects stay on the
// worker thread. Dropping the sender removes the observer and releases the store.
pub fn observe(changed: impl Fn() + Send + Sync + 'static) -> std::sync::mpsc::Sender<()> {
    use objc2_foundation::NSNotificationCenter;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        if !allowed() {
            return;
        }
        // SAFETY: the callback owns only a thread-safe closure and ignores the
        // borrowed notification. Unregister before releasing the store and block.
        unsafe {
            let store = EKEventStore::new();
            let center = NSNotificationCenter::defaultCenter();
            let block = RcBlock::new(move |_| changed());
            let token = center.addObserverForName_object_queue_usingBlock(
                Some(objc2_event_kit::EKEventStoreChangedNotification),
                Some(&store),
                None,
                &block,
            );
            let _ = rx.recv();
            center.removeObserver((*token).as_ref());
        }
    });
    tx
}
