//! macOS CoreAudio process metadata. No audio streams, taps or samples are opened.
mod streams;
use crate::CallSignal;
use std::{
    collections::HashSet,
    ffi::{c_char, c_void, CStr},
    ptr,
    sync::{
        mpsc::{sync_channel, RecvTimeoutError, SyncSender},
        OnceLock,
    },
    time::{Duration, Instant},
};
use streams::{Snapshot, Tracker};
const SYSTEM: u32 = 1;
const LIST: u32 = u32::from_be_bytes(*b"prs#");
const BUNDLE: u32 = u32::from_be_bytes(*b"pbid");
const INPUT: u32 = u32::from_be_bytes(*b"piri");
const OUTPUT: u32 = u32::from_be_bytes(*b"piro");
#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}
fn addr(selector: u32) -> Address {
    Address {
        selector,
        scope: u32::from_be_bytes(*b"glob"),
        element: 0,
    }
}
type Callback = extern "C" fn(u32, u32, *const Address, *mut c_void) -> i32;
#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(
        id: u32,
        addr: *const Address,
        n: u32,
        q: *const c_void,
        size: *mut u32,
    ) -> i32;
    fn AudioObjectGetPropertyData(
        id: u32,
        addr: *const Address,
        n: u32,
        q: *const c_void,
        size: *mut u32,
        value: *mut c_void,
    ) -> i32;
    fn AudioObjectAddPropertyListener(
        id: u32,
        addr: *const Address,
        cb: Callback,
        context: *mut c_void,
    ) -> i32;
    fn AudioObjectRemovePropertyListener(
        id: u32,
        addr: *const Address,
        cb: Callback,
        context: *mut c_void,
    ) -> i32;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringGetCString(s: *const c_void, buf: *mut c_char, len: isize, encoding: u32) -> u8;
    fn CFRelease(value: *const c_void);
}

fn read(id: u32, selector: u32, bytes: &mut [u8]) -> Option<usize> {
    let mut size = u32::try_from(bytes.len()).ok()?;
    // SAFETY: the buffer owns at least size bytes and no qualifier is used.
    let result = unsafe {
        AudioObjectGetPropertyData(
            id,
            &addr(selector),
            0,
            ptr::null(),
            &mut size,
            bytes.as_mut_ptr().cast(),
        )
    };
    (result == 0 && (size as usize) <= bytes.len()).then_some(size as usize)
}
fn running(id: u32, selector: u32) -> Option<bool> {
    let mut bytes = [0; 4];
    (read(id, selector, &mut bytes) == Some(4)).then(|| u32::from_ne_bytes(bytes) != 0)
}
fn application(id: u32) -> Option<&'static str> {
    let mut value: *const c_void = ptr::null();
    let mut size = std::mem::size_of_val(&value) as u32;
    let mut name = [0 as c_char; 512];
    // SAFETY: pbid returns an owned CFStringRef. Read into a bounded UTF-8
    // buffer and release exactly once before returning a static label.
    unsafe {
        if AudioObjectGetPropertyData(
            id,
            &addr(BUNDLE),
            0,
            ptr::null(),
            &mut size,
            (&mut value as *mut *const c_void).cast(),
        ) != 0
            || value.is_null()
        {
            return None;
        }
        let ok = CFStringGetCString(value, name.as_mut_ptr(), name.len() as isize, 0x08000100);
        CFRelease(value);
        if ok == 0 {
            return None;
        }
        match CStr::from_ptr(name.as_ptr()).to_str().ok()? {
            "com.microsoft.teams2" | "com.microsoft.teams" => Some("Microsoft Teams"),
            "us.zoom.xos" => Some("Zoom"),
            "com.tinyspeck.slackmacgap" => Some("Slack"),
            "com.apple.FaceTime" => Some("FaceTime"),
            "com.cisco.webex2" => Some("Webex"),
            "com.hnc.Discord" => Some("Discord"),
            _ => None,
        }
    }
}
fn processes() -> Option<HashSet<u32>> {
    let mut size = 0;
    // SAFETY: this selector takes no qualifier and writes one UInt32.
    if unsafe { AudioObjectGetPropertyDataSize(SYSTEM, &addr(LIST), 0, ptr::null(), &mut size) }
        != 0
        || size > 1_048_576
    {
        return None;
    }
    let mut bytes = vec![0; size as usize];
    let count = read(SYSTEM, LIST, &mut bytes)?;
    Some(
        bytes[..count]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|chunk| u32::from_ne_bytes(*chunk))
            .collect(),
    )
}

enum Event {
    Enable(bool),
    Changed,
}
static QUEUE: OnceLock<SyncSender<Event>> = OnceLock::new();
extern "C" fn changed(_: u32, _: u32, _: *const Address, _: *mut c_void) -> i32 {
    if let Some(sender) = QUEUE.get() {
        let _ = sender.try_send(Event::Changed);
    }
    0
}
fn listen(id: u32, selector: u32, on: bool) {
    // SAFETY: callback has static lifetime and never dereferences context.
    unsafe {
        if on {
            AudioObjectAddPropertyListener(id, &addr(selector), changed, ptr::null_mut());
        } else {
            AudioObjectRemovePropertyListener(id, &addr(selector), changed, ptr::null_mut());
        }
    }
}
fn snapshot(ids: &HashSet<u32>) -> Snapshot {
    let mut state = Snapshot::default();
    for &id in ids {
        if let Some(app) = application(id) {
            state.add(app, running(id, INPUT), running(id, OUTPUT));
        }
    }
    state
}

pub fn active(platform: &str) -> Option<bool> {
    let ids = processes()?;
    if ids.is_empty() {
        return None;
    }
    snapshot(&ids).active(platform)
}

// Wait indefinitely in the steady state. A change that may start or end a
// call arms a single deadline, shared by all clients awaiting confirmation.
pub fn enable(on: bool, report: impl Fn(&'static str, CallSignal) + Send + 'static) {
    let tx = QUEUE.get_or_init(|| {
        let (tx, rx) = sync_channel(32);
        std::thread::spawn(move || {
            let mut watched = HashSet::new();
            let mut tracker = Tracker::default();
            let mut enabled = false;
            let mut deadline: Option<Instant> = None;
            let mut attempts = 0;
            loop {
                let event = match deadline.take() {
                    None => match rx.recv() {
                        Ok(event) => event,
                        Err(_) => break,
                    },
                    Some(due) => {
                        match rx.recv_timeout(due.saturating_duration_since(Instant::now())) {
                            Ok(event) => event,
                            Err(RecvTimeoutError::Timeout) => Event::Changed,
                            Err(RecvTimeoutError::Disconnected) => break,
                        }
                    }
                };
                if let Event::Enable(flag) = event {
                    if enabled != flag {
                        enabled = flag;
                        listen(SYSTEM, LIST, enabled);
                    }
                }
                let ids = if enabled {
                    let Some(ids) = processes().filter(|v| !v.is_empty()) else {
                        // CoreAudio may briefly expose an empty list while devices change.
                        if attempts < 3 {
                            attempts += 1;
                            deadline = Some(Instant::now() + Duration::from_millis(250));
                        }
                        continue;
                    };
                    ids
                } else {
                    HashSet::new()
                };
                for id in watched.symmetric_difference(&ids) {
                    for selector in [INPUT, OUTPUT] {
                        listen(*id, selector, ids.contains(id));
                    }
                }
                watched = ids;
                if !enabled {
                    attempts = 0;
                    tracker = Tracker::default();
                    continue;
                }
                let state = snapshot(&watched);
                let retry = state.needs_retry();
                let now = Instant::now();
                for app in tracker.lost_hints(&state) {
                    report(app, CallSignal::PlaybackStopped);
                }
                tracker.observe(state, now, &report);
                deadline = tracker.next();
                if !retry {
                    attempts = 0;
                } else if attempts < 3 {
                    attempts += 1;
                    let due = now + Duration::from_millis(250);
                    deadline = Some(deadline.map_or(due, |time| time.min(due)));
                }
            }
        });
        tx
    });
    let _ = tx.send(Event::Enable(on));
}

#[test]
#[ignore = "metadata-only smoke check on a Mac running CoreAudio"]
fn local_audio_metadata() {
    let start = Instant::now();
    for _ in 0..100 {
        let ids = processes().expect("CoreAudio process list");
        assert!(!ids.is_empty());
        std::hint::black_box(snapshot(&ids));
    }
    println!("100 CoreAudio metadata scans: {:?}", start.elapsed());
}
