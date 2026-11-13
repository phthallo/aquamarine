//! The focus screen against a fake server: starting a session, the bare
//! keys while one runs, completing it, and renders.

mod common;

use std::path::Path;
use std::rc::Rc;

use aquamarine_app::{App, AppWindow, FocusMode, FocusState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::compare::{self, Tolerance};
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Duration, Local, SecondsFormat, TimeZone, Utc};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::Key;
use slint::{ComponentHandle, Model};

use common::{
    FakeServer, TempDir, chord, key, match_references, recorded_task, signed_in_with, wait_until,
};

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

/// Two open tasks with no schedule, so "Up next" lists them whatever the
/// time of day: "Call the bank" first, then "Plant tomatoes".
fn tasks() -> Vec<Value> {
    let mut seeds = task(
        "seeds",
        "Buy seeds",
        json!({ "status": "done", "parent_id": "tomatoes" }),
    );
    seeds.as_object_mut().unwrap().remove("subtasks");
    vec![
        task(
            "tomatoes",
            "Plant tomatoes",
            json!({ "duration_minutes": 50, "subtasks": [seeds] }),
        ),
        task("bank", "Call the bank", json!({})),
    ]
}

fn iso(at: chrono::DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A local time on 2026-11-10, two days before the fixtures' date.
fn earlier(hour: u32, minute: u32) -> chrono::DateTime<Utc> {
    Local
        .with_ymd_and_hms(2026, 11, 10, hour, minute, 0)
        .single()
        .unwrap()
        .with_timezone(&Utc)
}

fn session(
    id: &str,
    task: Option<(&str, &str)>,
    started: chrono::DateTime<Utc>,
    fields: Value,
) -> Value {
    let mut session = json!({
        "id": id, "task_id": task.map(|t| t.0), "started_at": iso(started),
        "ended_at": null, "planned_minutes": 25, "outcome": null,
        "auto_extend": false, "task_title": task.map(|t| t.1),
        "task_scheduled_at": null,
    });
    for (key, value) in fields.as_object().unwrap() {
        session[key] = value.clone();
    }
    session
}

fn history() -> Value {
    json!([
        session(
            "old-tomatoes",
            Some(("tomatoes", "Plant tomatoes")),
            earlier(9, 0),
            json!({ "ended_at": iso(earlier(9, 25)), "outcome": "finished" }),
        ),
        session(
            "old-free",
            None,
            earlier(14, 0),
            json!({ "ended_at": iso(earlier(14, 12) + Duration::seconds(30)), "outcome": "stopped" }),
        ),
    ])
}

/// The server's session for "Plant tomatoes", begun ten minutes ago with
/// 50 minutes planned, and its finished copy.
fn running() -> (Value, Value) {
    let started = Utc::now() - Duration::minutes(10);
    let tomatoes = Some(("tomatoes", "Plant tomatoes"));
    let running = session("s1", tomatoes, started, json!({ "planned_minutes": 50 }));
    let finished = session(
        "s1",
        tomatoes,
        started,
        json!({ "planned_minutes": 50, "ended_at": iso(Utc::now()), "outcome": "finished" }),
    );
    (running, finished)
}

/// Signed in with the focus history read, then on the focus screen.
fn opened(
    name: &str,
    answers: Vec<(Method, &str, u16, Value)>,
) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let mut all = vec![(Method::Get, "/focus_sessions".to_string(), 200, history())];
    all.extend(
        answers
            .into_iter()
            .map(|(m, p, s, b)| (m, p.to_string(), s, b)),
    );
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        tasks: Some(tasks()),
        answers: all.into(),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    let shell = app.component.window.global::<ShellState>();
    shell.invoke_palette_searched("Focus".into());
    let index = shell
        .get_palette_items()
        .iter()
        .position(|item| item.label == "Focus")
        .expect("Focus in the palette");
    shell.invoke_palette_picked(index as i32);
    wait_until("the focus screen", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        let focus = app.component.window.global::<FocusState>();
        focus.get_history().row_count() == 2 && focus.get_up_next().row_count() == 2
    });
    (dir, server, app)
}

/// The bodies sent, without the times the outbox stamps on them.
fn calls(server: &FakeServer, method: Method, path: &str) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == method && p == path)
        .map(|(_, _, body)| {
            let mut body: Value = serde_json::from_str(body).unwrap_or(Value::Null);
            if let Some(fields) = body.as_object_mut() {
                fields.remove("started_at");
                fields.remove("ended_at");
            }
            body
        })
        .collect()
}

fn button(window: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.accessible_role() == Some(AccessibleRole::Button) && e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no {label:?} button"))
}

fn mode(app: &Live<App>) -> FocusMode {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    app.component.window.global::<FocusState>().get_mode()
}

#[test]
fn start_focus_without_a_task_sends_the_start() {
    let (_dir, server, app) = opened("focus-start", vec![]);
    let window = &app.component.window;
    assert_eq!(
        window.global::<FocusState>().get_title(),
        "Focus without a task"
    );

    button(window, "Start focus").invoke_accessible_default_action();

    assert_eq!(
        mode(&app),
        FocusMode::Running,
        "running before the server answers"
    );
    wait_until("the start", || {
        !calls(&server, Method::Post, "/focus_sessions").is_empty()
    });
    assert_eq!(
        calls(&server, Method::Post, "/focus_sessions")[0],
        json!({ "planned_minutes": 25 })
    );
}

#[test]
fn bare_keys_act_while_running_but_not_while_typing_a_subtask() {
    let (running, _) = running();
    let mut extended = running.clone();
    extended["planned_minutes"] = json!(65);
    let (_dir, server, app) = opened(
        "focus-keys",
        vec![
            (Method::Post, "/focus_sessions", 201, running),
            (Method::Patch, "/focus_sessions/s1", 200, extended),
        ],
    );
    let window = &app.component.window;

    key(window, "2");
    wait_until("the start", || {
        !calls(&server, Method::Post, "/focus_sessions").is_empty()
    });
    assert_eq!(
        calls(&server, Method::Post, "/focus_sessions"),
        [json!({ "task_id": "tomatoes", "planned_minutes": 50 })],
        "2 starts the second task of Up next for its length"
    );
    assert_eq!(mode(&app), FocusMode::Running);

    key(window, "+");
    wait_until("the extension", || {
        !calls(&server, Method::Patch, "/focus_sessions/s1").is_empty()
    });
    assert_eq!(
        calls(&server, Method::Patch, "/focus_sessions/s1"),
        [json!({ "delta": 15 })]
    );

    chord(window, Key::Control, "s");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    for typed in ["e", " ", "-"] {
        key(window, typed);
    }
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(window.global::<FocusState>().get_subtask_text(), "e -");
    assert_eq!(mode(&app), FocusMode::Running, "E and Space only typed");
    assert_eq!(calls(&server, Method::Patch, "/focus_sessions/s1").len(), 1);
    assert!(
        server
            .log
            .borrow()
            .iter()
            .all(|(_, path, _)| !path.ends_with("/finish")),
        "nothing finished the session"
    );
}

#[test]
fn complete_finishes_the_session_and_the_task() {
    let (running, finished) = running();
    let (_dir, server, app) = opened(
        "focus-complete",
        vec![
            (Method::Post, "/focus_sessions", 201, running),
            (Method::Post, "/focus_sessions/s1/finish", 200, finished),
        ],
    );
    let window = &app.component.window;
    key(window, "2");
    wait_until("the start", || {
        !calls(&server, Method::Post, "/focus_sessions").is_empty()
    });

    button(window, "Complete").invoke_accessible_default_action();

    assert_eq!(mode(&app), FocusMode::Ended);
    assert_eq!(window.global::<FocusState>().get_eyebrow(), "Done");
    wait_until("the finish", || {
        !calls(&server, Method::Post, "/focus_sessions/s1/finish").is_empty()
    });
    assert_eq!(
        calls(&server, Method::Post, "/focus_sessions/s1/finish"),
        [json!({ "outcome": "finished", "then": "done" })]
    );
}

/// The offer with Up next and Recent, a running session with a task and
/// its subtask, and the finished card, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let (running, finished) = running();
    let (_dir, server, app) = opened(
        "focus-render",
        vec![
            (Method::Post, "/focus_sessions", 201, running),
            (Method::Post, "/focus_sessions/s1/finish", 200, finished),
        ],
    );
    let window = &app.component.window;
    let offer_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let offer_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    key(window, "2");
    wait_until("the session and its subtask", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        !calls(&server, Method::Post, "/focus_sessions").is_empty()
            && window.global::<FocusState>().get_subtasks().row_count() == 1
    });
    let running_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let running_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    button(window, "Complete").invoke_accessible_default_action();
    wait_until("the finish", || {
        !calls(&server, Method::Post, "/focus_sessions/s1/finish").is_empty()
    });
    let ended_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let ended_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    // The running card shows the session's times of day, which follow the
    // real clock; the pixels allowed cover that one line of text.
    let out = Path::new(env!("CARGO_TARGET_TMPDIR")).join("focus");
    let loose = Tolerance {
        channel: 8,
        pixels: 1500,
    };
    let mut failed = Vec::new();
    for (name, image) in [
        ("focus-running-desktop", &running_desktop),
        ("focus-running-phone", &running_phone),
        ("focus-ended-desktop", &ended_desktop),
        ("focus-ended-phone", &ended_phone),
    ] {
        let file = format!("{name}.png");
        compare::save_png(image, &out.join(&file)).unwrap();
        let reference = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/reference")
            .join(&file);
        match compare::check(
            image,
            &reference,
            &out.join(format!("{name}-diff.png")),
            loose,
        ) {
            Ok(result) if result.passed() => {}
            Ok(result) => failed.push(format!("{file}: {} pixels differ", result.differing_pixels)),
            Err(e) => failed.push(format!("{file}: {e}")),
        }
    }
    match_references(
        "focus",
        &[
            ("focus-offer-desktop", offer_desktop),
            ("focus-offer-phone", offer_phone),
        ],
    );
    assert!(
        failed.is_empty(),
        "{failed:#?}; renders are in {}",
        out.display()
    );
}
