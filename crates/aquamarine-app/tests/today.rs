//! The Today screen against a fake server: the day's tasks and completing
//! one, the week report's figures, a count opening its screen, and
//! renders.

mod common;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use aquamarine_app::{App, AppWindow, ShellState, TodayState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Local, SecondsFormat, TimeZone};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::{ComponentHandle, Model};

use common::{
    FakeServer, TempDir, match_references, page, recorded_task, signed_in_with, wait_until,
};

const DATE: &str = "2026-11-12";

/// A time on the fixture's day in this machine's timezone, so the clock
/// the screen shows does not depend on where the tests run.
fn at(hour: u32, minute: u32) -> String {
    Local
        .with_ymd_and_hms(2026, 11, 12, hour, minute, 0)
        .single()
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn task(id: &str, title: &str, fields: Value) -> Value {
    let mut task = recorded_task();
    let defaults = json!({
        "id": id, "title": title, "status": "inbox", "priority": 0,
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

/// Two scheduled tasks, one due today and one overdue.
fn tasks() -> Vec<Value> {
    vec![
        task(
            "tomatoes",
            "Plant tomatoes",
            json!({ "status": "planned", "scheduled_at": at(9, 0), "duration_minutes": 50, "tags": ["garden"] }),
        ),
        task(
            "bank",
            "Call the bank",
            json!({ "status": "planned", "scheduled_at": at(13, 30), "duration_minutes": 30 }),
        ),
        task("passport", "Renew passport", json!({ "due_on": DATE })),
        task("gas", "Pay the gas bill", json!({ "due_on": "2026-11-10" })),
    ]
}

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

fn event(
    id: &str,
    title: &str,
    starts: String,
    ends: String,
    all_day: bool,
    location: Value,
) -> Value {
    let mut event = recorded("today_show")["events"][0].clone();
    let event_fields = event.as_object_mut().unwrap();
    event_fields.remove("ciphertext");
    event_fields.remove("key_version");
    for (key, value) in json!({
        "id": id, "title": title, "starts_at": starts, "ends_at": ends,
        "all_day": all_day, "location": location, "record_refs": [], "tags": [],
    })
    .as_object()
    .unwrap()
    {
        event[key] = value.clone();
    }
    event
}

/// `GET /today` for [`tasks`], with a meeting, a birthday and a routine.
fn day() -> Value {
    let mut day = recorded("today_show");
    let tasks = tasks();
    let listed = |i: usize| {
        let mut task = tasks[i].clone();
        task.as_object_mut().unwrap().remove("subtasks");
        task
    };
    let mut routine = day["routines"][0].clone();
    routine["icon"] = json!(null);
    day["date"] = json!(DATE);
    day["scheduled"] = json!([listed(0), listed(1)]);
    day["due"] = json!([listed(2)]);
    day["overdue"] = json!([listed(3)]);
    day["events"] = json!([
        event(
            "standup",
            "Standup",
            at(10, 0),
            at(10, 30),
            false,
            json!("Room 2")
        ),
        event(
            "birthday",
            "Sam's birthday",
            at(0, 0),
            at(23, 59),
            true,
            json!(null)
        ),
    ]);
    day["routines"] = json!([routine]);
    day["next_task"] = listed(0);
    day["inbox_count"] = json!(2);
    day
}

fn empty_day() -> Value {
    let mut day = recorded("today_show");
    day["date"] = json!(DATE);
    for list in ["scheduled", "due", "overdue", "events", "routines"] {
        day[list] = json!([]);
    }
    day["next_task"] = json!(null);
    day["inbox_count"] = json!(0);
    day
}

/// A week with focus time, a project and a routine run.
fn report() -> Value {
    let mut report = recorded("report_show");
    let minutes = [40, 75, 0, 45, 0, 0, 0];
    for (i, m) in minutes.iter().enumerate() {
        report["by_day"][i]["focus_minutes"] = json!(m);
        report["by_day"][i]["tasks_done"] = json!(i % 3 + 1);
    }
    for (key, value) in json!({
        "focus_minutes": 160, "flow_sessions": 3, "tasks_done": 11,
        "flow_efficiency": 18, "routines_finished": 2, "peak_day": "2026-11-10",
        "by_project": [
            { "name": "Garden", "minutes": 100, "tasks": 4 },
            { "name": "No project", "minutes": 60, "tasks": 1 },
        ],
        "routine_runs": [{
            "id": "run1", "routine_id": "morning", "name": "Morning", "icon": null,
            "finished_at": Local.with_ymd_and_hms(2026, 11, 10, 8, 20, 0).single().unwrap()
                .to_rfc3339_opts(SecondsFormat::Millis, true),
            "actual_seconds": 1080,
        }],
    })
    .as_object()
    .unwrap()
    {
        report[key] = value.clone();
    }
    report
}

fn cards(cards: Value) -> Option<Value> {
    Some(json!({ "today_dashboard": { "cards": cards } }))
}

/// Signed in on Today, with the day read.
fn opened(name: &str, server: FakeServer) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: server.pages.clone().or_else(|| Some(json!([]))),
        ..server
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    wait_until("the day", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        !labelled(&app.component.window, "Today actions").is_empty()
            && server
                .log
                .borrow()
                .iter()
                .any(|(_, path, _)| path == "/today")
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn labelled(window: &AppWindow, label: &str) -> Vec<ElementHandle> {
    ElementHandle::find_by_accessible_label(window, label)
        .filter(|e| e.size().height > 0.0)
        .collect()
}

fn rows(app: &Live<App>, title: &str) -> Vec<ElementHandle> {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    labelled(&app.component.window, title)
        .into_iter()
        .filter(|e| e.accessible_role() == Some(AccessibleRole::ListItem))
        .collect()
}

fn calls(server: &FakeServer, path: &str) -> Vec<(Method, String)> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(method, p, _)| *method != Method::Get && p == path)
        .map(|(method, p, _)| (*method, p.clone()))
        .collect()
}

fn with_day(cards_shown: Option<Value>) -> FakeServer {
    FakeServer {
        tasks: Some(tasks()),
        today: Some(day()),
        report: Some(report()),
        preferences: RefCell::new(
            cards_shown
                .and_then(|p| p.as_object().cloned())
                .unwrap_or_default(),
        ),
        ..FakeServer::default()
    }
}

#[test]
fn today_lists_the_days_tasks_and_completing_one_marks_it_done() {
    let (_dir, server, app) = opened(
        "today-complete",
        with_day(cards(json!([
            { "kind": "schedule", "wide": true },
            { "kind": "due", "wide": true },
            { "kind": "overdue", "wide": true },
        ]))),
    );
    let window = &app.component.window;

    for title in [
        "Plant tomatoes",
        "Call the bank",
        "Renew passport",
        "Pay the gas bill",
    ] {
        assert_eq!(rows(&app, title).len(), 1, "{title} is listed once");
    }
    let done = |app: &Live<App>| rows(app, "Renew passport")[0].accessible_checked();
    assert_eq!(done(&app), Some(false));

    ElementHandle::find_by_accessible_label(window, "Renew passport")
        .find(|e| e.accessible_role() == Some(AccessibleRole::Checkbox))
        .expect("the check button")
        .invoke_accessible_default_action();

    assert_eq!(
        done(&app),
        Some(true),
        "done at once, before the server answers"
    );
    wait_until("the completion", || {
        !calls(&server, "/tasks/passport/complete").is_empty()
    });
    assert_eq!(done(&app), Some(true));
    assert_eq!(calls(&server, "/tasks/passport/complete").len(), 1);
}

#[test]
fn the_week_card_shows_the_reports_figures() {
    let (_dir, _server, app) = opened(
        "today-week",
        with_day(cards(json!([{ "kind": "week", "wide": true }]))),
    );
    let window = &app.component.window;
    wait_until("the report", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        !labelled(window, "focused").is_empty()
    });

    let figure = |label: &str| {
        labelled(window, label)
            .first()
            .and_then(ElementHandle::accessible_value)
            .unwrap_or_else(|| panic!("no figure {label:?}"))
            .to_string()
    };
    assert_eq!(figure("focused"), "2 h 40 min");
    assert_eq!(figure("flow sessions (25 min+)"), "3");
    assert_eq!(figure("tasks done"), "11");
    assert_eq!(figure("of work hours in flow"), "18%");
    assert_eq!(figure("routines finished"), "2");
    assert!(
        !labelled(window, "Week of 9 Nov").is_empty(),
        "the week is named by its first day"
    );
}

#[test]
fn the_inbox_count_opens_the_inbox() {
    let (_dir, _server, app) = opened("today-open", with_day(None));
    let window = &app.component.window;
    assert_eq!(window.global::<ShellState>().get_screen(), "today");

    labelled(window, "Inbox")
        .into_iter()
        .find(|e| e.accessible_role() == Some(AccessibleRole::Button))
        .expect("the Inbox count")
        .invoke_accessible_default_action();

    wait_until("the inbox", || {
        window.global::<ShellState>().get_screen() == "tasks"
    });
}

/// Today with the day's tasks, events, the daily note and the summary; an
/// empty day; and the week report, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let shown = cards(json!([
        { "kind": "summary", "wide": true },
        { "kind": "schedule", "wide": false },
        { "kind": "note", "wide": false, "page_id": "daily" },
        { "kind": "next", "wide": true },
        { "kind": "due", "wide": false },
        { "kind": "overdue", "wide": false },
        { "kind": "routines", "wide": false },
    ]));
    let (_dir, _server, app) = opened(
        "today-render",
        FakeServer {
            pages: Some(json!([page("daily", "note", DATE, None, 0)])),
            bodies: HashMap::from([(
                "daily".to_string(),
                "Slept well. Garden first, then the bank.\n\n- Ask about the card fee".to_string(),
            )]),
            ..with_day(shown)
        },
    );
    wait_until("the note", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        app.component
            .window
            .global::<TodayState>()
            .get_cards()
            .iter()
            .any(|c| c.kind == "note" && !c.text.is_empty())
    });
    let day_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let day_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    let (_empty_dir, _empty_server, empty) = opened(
        "today-render-empty",
        FakeServer {
            today: Some(empty_day()),
            ..FakeServer::default()
        },
    );
    let empty_desktop = empty.render(State::Default, DESKTOP, 1.0).unwrap();
    let empty_phone = empty.render(State::Default, PHONE, 1.0).unwrap();

    let (_week_dir, _week_server, week) = opened(
        "today-render-week",
        with_day(cards(json!([{ "kind": "week", "wide": true }]))),
    );
    wait_until("the report", || {
        week.render(State::Default, DESKTOP, 1.0).unwrap();
        !labelled(&week.component.window, "focused").is_empty()
    });
    let week_desktop = week.render(State::Default, DESKTOP, 1.0).unwrap();
    let week_phone = week.render(State::Default, PHONE, 1.0).unwrap();

    match_references(
        "today",
        &[
            ("today-desktop", day_desktop),
            ("today-phone", day_phone),
            ("today-empty-desktop", empty_desktop),
            ("today-empty-phone", empty_phone),
            ("today-week-desktop", week_desktop),
            ("today-week-phone", week_phone),
        ],
    );
}
