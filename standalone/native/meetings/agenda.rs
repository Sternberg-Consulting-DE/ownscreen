// Use calendar clients configured by the user. Credentials stay in their own clients.
use super::{check, now, refresh, Meetings};
use ownscreen_meetings::{find_link, Event};
use serde_json::{json, Value};
use std::{process::Stdio, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Google,
    Outlook,
}
impl Source {
    fn id(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Outlook => "outlook",
        }
    }
    fn field(self, google: &'static str, outlook: &'static str) -> &'static str {
        match self {
            Self::Google => google,
            Self::Outlook => outlook,
        }
    }
}

fn instant(value: &Value) -> Option<i64> {
    let date = value["dateTime"].as_str()?;
    let parse = |s: &str| {
        OffsetDateTime::parse(s, &Rfc3339)
            .ok()
            .map(|d| d.unix_timestamp())
    };
    parse(date).or_else(|| {
        if value["timeZone"] == "UTC" {
            parse(&format!("{date}Z"))
        } else {
            None
        }
    })
}

// Prefer provider-supplied video entry points over links pasted in a
// description, which may include other rooms or an old forwarded invitation.
fn meeting_link(item: &Value) -> Option<String> {
    let video = item["conferenceData"]["entryPoints"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| entry["entryPointType"] == "video")
        .map(|entry| &entry["uri"]);
    let locations = item["locations"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|location| [&location["locationUri"], &location["displayName"]]);
    // A text preview can stop in the middle of a valid-looking room ID.
    // Only consult a preview when the provider omitted the complete body.
    let body = item["body"]["content"]
        .as_str()
        .or_else(|| item["bodyPreview"].as_str());
    [
        &item["onlineMeeting"]["joinUrl"],
        &item["onlineMeetingUrl"],
        &item["hangoutLink"],
    ]
    .into_iter()
    .chain(video)
    .chain([
        &item["location"]["locationUri"],
        &item["location"]["displayName"],
        &item["location"],
    ])
    .chain(locations)
    .chain([&item["description"]])
    .filter_map(Value::as_str)
    .chain(body)
    .find_map(find_link)
}

fn event(source: Source, item: &Value) -> Option<Event> {
    if item["status"] == "cancelled"
        || item["isCancelled"] == true
        || item["isAllDay"] == true
        || item["responseStatus"]["response"] == "declined"
        || item["attendees"].as_array().is_some_and(|list| {
            list.iter()
                .any(|a| a["self"] == true && a["responseStatus"] == "declined")
        })
    {
        return None;
    }
    let start = instant(&item["start"])?;
    let end = instant(&item["end"])?;
    if end <= start {
        return None;
    }
    let link = meeting_link(item)?;
    let title = item[source.field("summary", "subject")]
        .as_str()
        .unwrap_or("Meeting")
        .chars()
        .filter(|ch| !ch.is_control())
        .take(180)
        .collect();
    Some(Event {
        profile: source.id().into(),
        title,
        link,
        start,
        end,
    })
}

fn decode(source: Source, bytes: &[u8]) -> Result<Vec<Event>, String> {
    let page: Value = serde_json::from_slice(bytes).map_err(|_| "Invalid calendar response")?;
    let items = page[source.field("items", "value")]
        .as_array()
        .ok_or("Missing calendar events")?;
    Ok(items.iter().filter_map(|v| event(source, v)).collect())
}

const GRAPH: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Import-Module Microsoft.Graph.Authentication
if ((Get-MgContext).Account -ne $env:OWNSCREEN_ACCOUNT) { exit 2 }
Invoke-MgGraphRequest -Method GET -Uri $env:OWNSCREEN_VIEW -OutputType Json
"#;

fn google_query(account: &str, from: &str, to: &str) -> String {
    json!({"calendarId":account,"singleEvents":true,"orderBy":"startTime","maxResults":2500,
        "timeMin":from,"timeMax":to,"fields":"items(summary,start,end,status,hangoutLink,conferenceData(entryPoints(entryPointType,uri)),location,description,attendees(self,responseStatus))"}).to_string()
}

fn outlook_query(from: &str, to: &str) -> String {
    // Fetch once per sync. A forwarded invite often has only an HTML anchor.
    // Body content is discarded after constructing Event records.
    let fields="subject,start,end,isCancelled,isAllDay,responseStatus,onlineMeeting,onlineMeetingUrl,location,locations,body";
    format!("https://graph.microsoft.com/v1.0/me/calendar/calendarView?startDateTime={from}&endDateTime={to}&$top=1000&$orderby=start/dateTime&$select={fields}")
}

async fn load(source: Source, account: &str) -> Result<Vec<Event>, String> {
    let stamp = |time| {
        OffsetDateTime::from_unix_timestamp(time)
            .ok()
            .and_then(|d| d.format(&Rfc3339).ok())
            .ok_or("Invalid system time")
    };
    let time = now();
    let from = stamp(time - 3600)?;
    let to = stamp(time + 86400)?;
    let mut cmd = crate::assistant::program(source.field("gws", "pwsh"))?;
    match source {
        Source::Google => {
            cmd.args([
                "calendar",
                "events",
                "list",
                "--format",
                "json",
                "--params",
                &google_query(account, &from, &to),
            ]);
        }
        Source::Outlook => {
            let view = outlook_query(&from, &to);
            cmd.env("OWNSCREEN_VIEW", view)
                .env("OWNSCREEN_ACCOUNT", account)
                .args(["-NoProfile", "-NonInteractive", "-Command", GRAPH]);
        }
    }
    let output = tokio::time::timeout(
        Duration::from_secs(30),
        cmd.stdin(Stdio::null()).stderr(Stdio::null()).output(),
    )
    .await
    .map_err(|_| "Calendar refresh timed out")?
    .map_err(|_| "Cannot start calendar client")?;
    if !output.status.success() {
        return Err("Check the calendar address, signed-in account and read permission.".into());
    }
    decode(source, &output.stdout)
}

// Recheck before the two-minute reminder, leaving time for the calendar client.
// No polling increase for idle calendars. Failures back off independently.
#[derive(Default)]
struct Refresh {
    failures: u8,
}
impl Refresh {
    fn next(&mut self, response: &Result<Vec<Event>, String>, now: i64) -> Duration {
        let seconds = match response {
            Ok(events) => {
                self.failures = 0;
                events
                    .iter()
                    .map(|event| event.start.saturating_sub(now))
                    .filter(|until| *until > 150)
                    .map(|until| (until - 150).clamp(30, 300) as u64)
                    .min()
                    .unwrap_or(300)
            }
            Err(_) => {
                self.failures = self.failures.saturating_add(1);
                match self.failures {
                    1 => 30,
                    2 => 60,
                    3 => 120,
                    _ => 300,
                }
            }
        };
        Duration::from_secs(seconds)
    }
}

#[derive(Default)]
struct Job {
    revision: u64,
    worker: Option<tokio::task::AbortHandle>,
}
#[derive(Default)]
pub struct Jobs {
    google: Mutex<Job>,
    outlook: Mutex<Job>,
}
fn job(state: &Jobs, source: Source) -> &Mutex<Job> {
    match source {
        Source::Google => &state.google,
        Source::Outlook => &state.outlook,
    }
}
fn update(
    app: &AppHandle,
    source: Source,
    revision: u64,
    data: Result<Vec<Event>, String>,
) -> Result<(), String> {
    let jobs = app.state::<Jobs>();
    let guard = job(&jobs, source).lock().map_err(|e| e.to_string())?;
    if guard.revision != revision {
        return Ok(());
    }
    let result = data.and_then(|events| {
        app.state::<Meetings>()
            .0
            .lock()
            .map_err(|e| e.to_string())?
            .update_source(source.id(), events);
        Ok(())
    });
    let status = if result.is_ok() { "updated" } else { "failed" };
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.eval(format!(
            "window.dispatchEvent(new Event('ownscreen-{}-{status}'))",
            source.id()
        ));
    }
    drop(guard);
    refresh(app)?;
    result
}

#[tauri::command]
pub async fn agenda_set(
    window: WebviewWindow,
    source: Source,
    account: String,
) -> Result<(), String> {
    check(&window, "main")?;
    let account = account.trim().to_owned();
    if !account.is_empty() && !super::calendar_login::valid_address(&account) {
        return Err("Use a calendar email address.".into());
    }
    let app = window.app_handle().clone();
    let jobs = app.state::<Jobs>();
    let revision = {
        let mut guard = job(&jobs, source).lock().map_err(|e| e.to_string())?;
        guard.revision += 1;
        if let Some(handle) = guard.worker.take() {
            handle.abort();
        }
        app.state::<Meetings>()
            .0
            .lock()
            .map_err(|e| e.to_string())?
            .update_source(source.id(), vec![]);
        guard.revision
    };
    refresh(&app)?;
    if account.is_empty() {
        return Ok(());
    }
    let initial = load(source, &account).await;
    let mut schedule = Refresh::default();
    let mut delay = schedule.next(&initial, now());
    let result = update(&app, source, revision, initial);
    let mut guard = job(&jobs, source).lock().map_err(|e| e.to_string())?;
    if guard.revision == revision {
        let handle = app.clone();
        guard.worker = Some(
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(delay).await;
                    let data = load(source, &account).await;
                    delay = schedule.next(&data, now());
                    let _ = update(&handle, source, revision, data);
                }
            })
            .abort_handle(),
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn calendar_rechecks_upcoming_rooms_and_backs_off_on_failures() {
        let mut schedule = Refresh::default();
        let mut delay = |times: &[i64]| {
            let events = times
                .iter()
                .map(|start| Event {
                    profile: "demo".into(),
                    title: "Demo".into(),
                    link: "https://zoom.us/j/123".into(),
                    start: *start,
                    end: *start + 600,
                })
                .collect();
            schedule.next(&Ok(events), 1000).as_secs()
        };
        assert_eq!(delay(&[]), 300);
        assert_eq!(delay(&[900, 1150, 1600]), 300);
        assert_eq!(delay(&[1400, 1200, 1300]), 50);
        assert_eq!(delay(&[1151]), 30);
        for seconds in [30, 60, 120, 300, 300] {
            assert_eq!(
                schedule.next(&Err("offline".into()), 1000).as_secs(),
                seconds
            );
        }
        assert_eq!(schedule.next(&Ok(vec![]), 1000).as_secs(), 300);
        assert_eq!(schedule.next(&Err("offline".into()), 1000).as_secs(), 30);
    }
    #[test]
    fn video_entry_precedes_old_link_and_skips_non_video_entries() {
        let fields = google_query("test", "start", "end");
        assert!(fields.contains("conferenceData(entryPoints(entryPointType,uri))"));
        let mut item = json!({"conferenceData":{"entryPoints":[
            {"entryPointType":"phone","uri":"https://zoom.us/j/11"},
            {"entryPointType":"video","uri":"https://invalid.example/j/123"},
            {"entryPointType":"video","uri":"https://zoom.us/j/33?pwd=keep"}
        ]},"description":"https://zoom.us/j/22"});
        assert_eq!(
            meeting_link(&item).unwrap(),
            "https://zoom.us/j/33?pwd=keep"
        );
        item["conferenceData"] = Value::Null;
        assert_eq!(meeting_link(&item).unwrap(), "https://zoom.us/j/22");
    }
    #[test]
    fn outlook_checks_all_locations_and_prefers_join_url() {
        let mut item = json!({"location":{"displayName":"Office"},"locations":[
            {"locationUri":"https://example.invalid/?url=https://zoom.us/j/11"},
            {"locationUri":"https://teams.microsoft.com/meet/123456?p=keep"}
        ]});
        assert_eq!(
            meeting_link(&item).unwrap(),
            "https://teams.microsoft.com/meet/123456?p=keep"
        );
        item["onlineMeeting"] = json!({"joinUrl":"https://zoom.us/j/44"});
        assert_eq!(meeting_link(&item).unwrap(), "https://zoom.us/j/44");
    }
    #[test]
    fn google_offsets_declines_and_repeat_instances() {
        let mut item = json!({"summary":"Demo","hangoutLink":"https://meet.google.com/abc-defg-hij","start":{"dateTime":"2027-03-28T03:00:00+02:00"},"end":{"dateTime":"2027-03-28T03:30:00+02:00"}});
        let e = event(Source::Google, &item).unwrap();
        assert_eq!(e.end - e.start, 1800);
        assert_eq!(
            e.start,
            instant(&json!({"dateTime":"2027-03-28T01:00:00.0000000","timeZone":"UTC"})).unwrap()
        );
        item["attendees"] = json!([{"self":true,"responseStatus":"declined"}]);
        assert!(event(Source::Google, &item).is_none());
        item["attendees"] = json!([]);
        item["status"] = json!("cancelled");
        assert!(event(Source::Google, &item).is_none());
    }
    #[test]
    fn outlook_links_and_cancellation() {
        let mut item = json!({"subject":"Demo","onlineMeeting":{"joinUrl":"https://teams.microsoft.com/meet/12345678?p=abc"},"start":{"dateTime":"2027-03-28T03:00:00.0000000","timeZone":"UTC"},"end":{"dateTime":"2027-03-28T03:30:00.0000000","timeZone":"UTC"}});
        assert_eq!(
            event(Source::Outlook, &item).unwrap().link,
            "https://teams.microsoft.com/meet/12345678?p=abc"
        );
        item["isCancelled"] = json!(true);
        assert!(event(Source::Outlook, &item).is_none());
        assert!(decode(Source::Outlook, br#"{"error":"denied"}"#).is_err());
        assert!(decode(Source::Google, br#"{"items":[]}"#)
            .unwrap()
            .is_empty());
    }
    #[test]
    fn outlook_prefers_authoritative_room_and_never_joins_a_cut_off_preview() {
        let query = outlook_query("start", "end");
        assert!(query.ends_with(",body") && !query.contains("bodyPreview"));
        assert!(query.contains(",onlineMeetingUrl,"));
        let mut item = json!({
            "bodyPreview":"https://teams.microsoft.com/meet/123",
            "body":{"contentType":"html","content":"<a href='https://teams.microsoft.com/meet/123456?p=keep&amp;ref=x'>Join</a>"}
        });
        assert_eq!(
            meeting_link(&item).as_deref(),
            Some("https://teams.microsoft.com/meet/123456?p=keep&ref=x")
        );
        item["body"]["content"] = json!("https://teams.microsoft.com.example.org/meet/123");
        assert_eq!(meeting_link(&item), None);
        item["body"] = Value::Null;
        assert_eq!(
            meeting_link(&item).as_deref(),
            Some("https://teams.microsoft.com/meet/123")
        );
        item["onlineMeetingUrl"] = json!("https://teams.cloud.microsoft/meet/987654");
        assert_eq!(
            meeting_link(&item).as_deref(),
            Some("https://teams.cloud.microsoft/meet/987654")
        );
        item["onlineMeeting"] = json!({"joinUrl":"https://teams.microsoft.com/meet/999999"});
        assert_eq!(
            meeting_link(&item).as_deref(),
            Some("https://teams.microsoft.com/meet/999999")
        );
    }

    #[test]
    fn forwarded_teams_invitation_refreshes_then_cancels_before_join() {
        use ownscreen_meetings::reminders::Reminders;
        let link="https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fteams.microsoft.com%2Fmeet%2F123456%3Fp%3Dkeep&data=abc";
        let html = format!(
            "<html><p>{}</p><a href=\"{}\">Join now</a></html>",
            "Agenda ".repeat(512),
            link.replace('&', "&amp;")
        );
        let mut item = json!({"subject":"Planning","body":{"contentType":"html","content":html},
            "start":{"dateTime":"2027-04-15T10:30:00.0000000","timeZone":"UTC"},
            "end":{"dateTime":"2027-04-15T11:30:00.0000000","timeZone":"UTC"}});
        let read = |item: &Value| {
            decode(
                Source::Outlook,
                &serde_json::to_vec(&json!({"value":[item]})).unwrap(),
            )
            .unwrap()
        };
        let events = read(&item);
        assert_eq!(events[0].link, link);
        let now = events[0].start - 120;
        let mut reminders = Reminders::default();
        reminders.update_source("outlook", events);
        let first = reminders.refresh(now, false).unwrap();
        assert_eq!(first.platform, "Microsoft Teams");
        item["start"]["dateTime"] = json!("2027-04-15T10:45:00");
        reminders.update_source("outlook", read(&item));
        assert!(reminders.refresh(now, false).is_none());
        let next = reminders.refresh(now + 900, false).unwrap();
        assert_ne!(next.id, first.id);
        item["isCancelled"] = json!(true);
        reminders.update_source("outlook", read(&item));
        assert!(reminders.refresh(now + 901, false).is_none());
        assert!(reminders
            .decide_with(next.id, "join", now + 901, |_| panic!(
                "opened a cancelled call"
            ))
            .is_err());
    }
}
