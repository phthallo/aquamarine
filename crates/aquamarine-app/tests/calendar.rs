//! The Calendar screen against a fake server: making an event, dropping a
//! task on a day, stepping weeks, opening an event, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, CalendarState, EventEditorState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Local, SecondsFormat, TimeZone};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{
    FakeServer, TempDir, match_references, press, recorded_task, signed_in_with, wait_until,
};

/// A time on a November 2026 day in this machine's timezone, so where a
/// block is drawn does not depend on where the tests run.
fn at(day: u32, hour: u32, minute: u32) -> String {
    Local
        .with_ymd_and_hms(2026, 11, day, hour, minute, 0)
        .single()
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn task(id: &str, title: &str, fields: Value) -> Value {
    let mut task = recorded_task();
    let defaults = json!({
        "id": id, "title": title, "status": "planned", "priority": 0,
        "duration_minutes": null, "due_on": null, "scheduled_at": null,
        "scheduled_end": null, "recurrence": null, "location": null,
        "record_refs": [], "project_id": null, "parent_id": null,
        "completed_at": null, "paused_at": null, "subtasks": [], "tags": [],
    });
    for (key, value) in defaults
        .as_object()
        .unwrap()
        .iter()
        .chain(fields.as_object().unwrap())
    {
        task[key] = value.clone();
    }
    task
}

fn event(id: &str, title: &str, starts: String, ends: String, fields: Value) -> Value {
    let mut event = json!({
        "id": id, "title": title, "starts_at": starts, "ends_at": ends,
        "all_day": false, "location": null, "meeting_url": null,
        "source": "aquamarine", "task_id": null, "extension_id": null,
        "record_id": null, "recurrence": null,
        "updated_at": "2026-11-12T09:00:00.000Z", "tags": [], "record_refs": [],
    });
    for (key, value) in fields.as_object().unwrap() {
        event[key] = value.clone();
    }
    event
}

/// The week of 9 November: timed events, two of them overlapping, an
/// all-day birthday, one from a connected calendar, two scheduled tasks
/// and one due.
fn server() -> FakeServer {
    FakeServer {
        pages: Some(json!([])),
        tasks: Some(vec![
            task(
                "seedlings",
                "Buy seedlings",
                json!({ "scheduled_at": at(10, 9, 0), "duration_minutes": 60 }),
            ),
            task(
                "tomatoes",
                "Plant tomatoes",
                json!({ "scheduled_at": at(12, 9, 0), "duration_minutes": 50 }),
            ),
            task(
                "passport",
                "Renew passport",
                json!({ "status": "inbox", "due_on": "2026-11-12" }),
            ),
        ]),
        events: Some(vec![
            event(
                "planning",
                "Team planning",
                at(9, 10, 0),
                at(9, 11, 30),
                json!({ "location": "Room 2" }),
            ),
            event(
                "dentist",
                "Dentist",
                at(10, 14, 0),
                at(10, 15, 0),
                json!({ "source": "google_calendar" }),
            ),
            event(
                "birthday",
                "Sam's birthday",
                at(11, 0, 0),
                at(12, 0, 0),
                json!({ "all_day": true }),
            ),
            event(
                "standup",
                "Standup",
                at(12, 10, 0),
                at(12, 10, 30),
                json!({ "location": "Room 2" }),
            ),
            event(
                "lunch",
                "Lunch with Lee",
                at(12, 12, 0),
                at(12, 13, 0),
                json!({ "location": "Café Lune", "tags": ["social"] }),
            ),
            event(
                "ana",
                "Call with Ana",
                at(12, 12, 30),
                at(12, 13, 15),
                json!({}),
            ),
            event("yoga", "Yoga", at(13, 18, 0), at(13, 19, 0), json!({})),
        ]),
        ..FakeServer::default()
    }
}

/// Signed in on the Calendar, with the week drawn.
fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server());
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    press(&app.component.window, "Calendar");
    wait_until("the week", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        !shown(&app.component.window, "Standup").is_empty()
    });
    (dir, server, app)
}

fn shown(window: &AppWindow, label: &str) -> Vec<ElementHandle> {
    ElementHandle::find_by_accessible_label(window, label)
        .filter(|e| e.size().height > 0.0)
        .collect()
}

fn centre(e: &ElementHandle) -> LogicalPosition {
    let (at, size) = (e.absolute_position(), e.size());
    LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0)
}

fn pointer(app: &Live<App>, event: WindowEvent) {
    app.component.window.window().dispatch_event(event);
    aquamarine_kit_render::run_pending().unwrap();
}

fn bodies(server: &FakeServer, method: Method, path: &str) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == method && p == path)
        .map(|(_, _, body)| serde_json::from_str(body).unwrap_or(Value::Null))
        .collect()
}

fn asked(server: &FakeServer, path: &str) -> bool {
    server
        .log
        .borrow()
        .iter()
        .any(|(m, p, _)| *m == Method::Get && p == path)
}

#[test]
fn a_new_event_is_saved_and_sent() {
    let (_dir, server, app) = opened("calendar-create");
    let window = &app.component.window;

    shown(window, "New event")[0].invoke_accessible_default_action();
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    shown(window, "Title")[0].set_accessible_value("Book club");
    shown(window, "Save")[0].invoke_accessible_default_action();

    wait_until("the event", || {
        !bodies(&server, Method::Post, "/calendar_events").is_empty()
    });
    let sent = &bodies(&server, Method::Post, "/calendar_events")[0];
    assert_eq!(sent["title"], "Book club");
    let today = Local::now().date_naive();
    let nine = Local
        .from_local_datetime(&today.and_hms_opt(9, 0, 0).unwrap())
        .single()
        .unwrap();
    let written = |key: &str| {
        chrono::DateTime::parse_from_rfc3339(sent[key].as_str().unwrap())
            .unwrap()
            .timestamp()
    };
    assert_eq!(
        written("starts_at"),
        nine.timestamp(),
        "at the workday's start"
    );
    assert_eq!(written("ends_at"), nine.timestamp() + 3600, "for an hour");
}

#[test]
fn a_task_dropped_on_a_day_is_scheduled_there() {
    let (_dir, server, app) = opened("calendar-drop");
    let window = &app.component.window;
    let block = shown(window, "Buy seedlings")
        .into_iter()
        .find(|e| e.accessible_role() == Some(AccessibleRole::Button))
        .expect("the seedlings block");
    let thursday = shown(window, "Thursday 12 November")
        .into_iter()
        .next()
        .expect("Thursday's column");
    let from = centre(&block);
    let to = LogicalPosition::new(centre(&thursday).x, from.y);

    let button = PointerEventButton::Left;
    pointer(&app, WindowEvent::PointerMoved { position: from });
    pointer(
        &app,
        WindowEvent::PointerPressed {
            position: from,
            button,
        },
    );
    for x in [from.x + 10.0, to.x - 4.0, to.x] {
        let position = LogicalPosition::new(x, from.y);
        pointer(&app, WindowEvent::PointerMoved { position });
    }
    pointer(
        &app,
        WindowEvent::PointerReleased {
            position: to,
            button,
        },
    );

    wait_until("the move", || {
        !bodies(&server, Method::Patch, "/tasks/seedlings").is_empty()
    });
    let sent = &bodies(&server, Method::Patch, "/tasks/seedlings")[0];
    let scheduled = chrono::DateTime::parse_from_rfc3339(sent["scheduled_at"].as_str().unwrap())
        .unwrap()
        .with_timezone(&Local);
    assert_eq!(
        scheduled.date_naive().to_string(),
        "2026-11-12",
        "on the day dropped on"
    );
    assert_eq!(
        scheduled.format("%H:%M").to_string(),
        "09:30",
        "at the quarter hour under the block's middle"
    );
    assert!(sent.get("duration_minutes").is_none(), "its length is kept");
}

#[test]
fn the_arrows_step_a_week_at_a_time() {
    let (_dir, server, app) = opened("calendar-step");
    let window = &app.component.window;
    let heading = || window.global::<CalendarState>().get_heading().to_string();
    assert_eq!(heading(), "9 – 15 November 2026");

    press(window, "Next week");
    wait_until("the next week", || {
        asked(&server, "/calendar?from=2026-11-16&to=2026-11-22")
    });
    wait_until("the next week drawn", || {
        heading() == "16 – 22 November 2026"
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(shown(window, "Standup").is_empty());

    press(window, "Previous week");
    press(window, "Previous week");
    wait_until("the week before", || heading() == "2 – 8 November 2026");
    assert!(asked(&server, "/calendar?from=2026-11-02&to=2026-11-08"));
}

#[test]
fn clicking_an_event_opens_it() {
    let (_dir, _server, app) = opened("calendar-open");
    let window = &app.component.window;

    press(window, "Lunch with Lee");
    app.render(State::Default, DESKTOP, 1.0).unwrap();

    let editor = window.global::<EventEditorState>();
    assert_eq!(editor.get_heading(), "Event");
    assert_eq!(editor.get_title(), "Lunch with Lee");
    assert_eq!(editor.get_location(), "Café Lune");
    assert_eq!(editor.get_start_date(), "2026-11-12");
    assert_eq!(editor.get_start_time(), "12:00");
    assert_eq!(editor.get_end_time(), "13:00");
    assert!(!shown(window, "Delete").is_empty(), "the dialog is open");
}

/// The week with timed and all-day events and tasks, the day view, and
/// the event dialog, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("calendar-render");
    let window = &app.component.window;
    // A phone fits fewer days, which reads a shorter range.
    let settled = |viewport| {
        wait_until("the range", || {
            app.render(State::Default, viewport, 1.0).unwrap();
            !window.global::<CalendarState>().get_loading()
        });
        app.render(State::Default, viewport, 1.0).unwrap()
    };
    let week_desktop = settled(DESKTOP);
    let week_phone = settled(PHONE);

    press(window, "Day");
    let day_desktop = settled(DESKTOP);
    assert_eq!(
        window.global::<CalendarState>().get_heading(),
        "Thursday 12 November 2026"
    );
    let day_phone = settled(PHONE);

    press(window, "Lunch with Lee");
    let dialog_desktop = settled(DESKTOP);
    let dialog_phone = settled(PHONE);

    match_references(
        "calendar",
        &[
            ("calendar-week-desktop", week_desktop),
            ("calendar-week-phone", week_phone),
            ("calendar-day-desktop", day_desktop),
            ("calendar-day-phone", day_phone),
            ("calendar-event-desktop", dialog_desktop),
            ("calendar-event-phone", dialog_phone),
        ],
    );
}
