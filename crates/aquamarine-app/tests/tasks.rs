//! The tasks screen's inbox and quick capture against a fake server: what a
//! capture sends, completing and reopening from a row, opening a row, and
//! renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Duration, Local, SecondsFormat, Utc};
use i_slint_backend_testing::{AccessibleRole, ElementHandle, ElementQuery};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{
    FakeServer, TempDir, chord, match_references, pick, press, recorded_task, signed_in_with,
    wait_until,
};

/// An inbox task due `due` days from today (none for `None`).
fn task(id: &str, title: &str, due: Option<i64>, tags: &[&str]) -> Value {
    let mut task = recorded_task();
    let fields = json!({
        "id": id, "title": title, "status": "inbox", "priority": 0,
        "duration_minutes": null, "scheduled_at": null, "scheduled_end": null,
        "location": null, "record_refs": [], "project_id": null, "subtasks": [],
        "tags": tags,
        "due_on": due.map(|d| (Local::now().date_naive() + Duration::days(d)).to_string()),
    });
    for (key, value) in fields.as_object().unwrap() {
        task[key] = value.clone();
    }
    task
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Five inbox tasks, one of them paused and one done today, and one
/// planned task, which the inbox leaves out.
fn workspace() -> Vec<Value> {
    let mut dentist = task("dentist", "Call the dentist", Some(0), &["home"]);
    dentist["duration_minutes"] = json!(15);
    let mut book = task("book", "Read chapter 4", None, &[]);
    book["paused_at"] = json!(now());
    let mut sam = task("sam", "Email Sam", None, &["work"]);
    sam["status"] = json!("done");
    sam["completed_at"] = json!(now());
    let mut planned = task("planned", "Plant tomatoes", None, &[]);
    planned["status"] = json!("planned");
    planned["scheduled_at"] = json!(now());
    vec![
        dentist,
        task("passport", "Renew passport", Some(-1), &["admin"]),
        task(
            "seedlings",
            "Buy seedlings",
            Some(1),
            &["garden", "outside"],
        ),
        book,
        sam,
        planned,
    ]
}

fn opened(name: &str, server: FakeServer) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        ..server
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    press(&app.component.window, "Tasks");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    pick(&app, "View", "Inbox");
    (dir, server, app)
}

fn with_tasks(tasks: Vec<Value>) -> FakeServer {
    FakeServer {
        tasks: Some(tasks),
        ..FakeServer::default()
    }
}

/// The non-GET calls under `path` the server got: method, path and body.
fn calls(server: &FakeServer, path: &str) -> Vec<(Method, String, Value)> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(method, p, _)| *method != Method::Get && p.starts_with(path))
        .map(|(method, p, body)| {
            let body = serde_json::from_str(body).unwrap_or(Value::Null);
            (*method, p.clone(), body)
        })
        .collect()
}

/// The row of the task titled `title`, if it is on screen.
fn row(app: &Live<App>, title: &str) -> Option<ElementHandle> {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, title)
        .find(|e| e.accessible_role() == Some(AccessibleRole::ListItem) && e.size().height > 0.0)
}

fn check_button(window: &AppWindow, title: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, title)
        .find(|e| e.accessible_role() == Some(AccessibleRole::Checkbox))
        .unwrap_or_else(|| panic!("no check button for {title:?}"))
}

fn capture_box(window: &AppWindow) -> ElementHandle {
    ElementQuery::from_root(window)
        .match_descendants()
        .match_accessible_role(AccessibleRole::TextInput)
        .match_predicate(|e| {
            e.accessible_placeholder_text().as_deref()
                == Some("Call the dentist tomorrow 15m #home")
        })
        .find_first()
        .expect("the capture box")
}

fn click(window: &AppWindow, element: &ElementHandle) {
    let (at, size) = (element.absolute_position(), element.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    let window = window.window();
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
    aquamarine_kit_render::run_pending().unwrap();
}

/// What the server reads from "Call the dentist tomorrow 15m #home".
fn dentist_parsed() -> Value {
    let tomorrow = (Local::now().date_naive() + Duration::days(1)).to_string();
    json!({
        "title": "Call the dentist", "due_on": tomorrow, "scheduled_at": null,
        "duration_minutes": 15, "priority": 0, "tags": ["home"], "recurrence": null,
        "location": null, "project_id": null,
    })
}

#[test]
fn a_capture_sends_the_text_once_and_shows_the_parsed_task() {
    let (_dir, server, app) = opened(
        "tasks-capture",
        FakeServer {
            parse: Some(dentist_parsed()),
            ..FakeServer::default()
        },
    );
    let window = &app.component.window;
    let line = "Call the dentist tomorrow 15m #home";

    chord(window, Key::Control, "n");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    capture_box(window).set_accessible_value(line);
    press(window, "Add to inbox");

    wait_until("the parsed task", || {
        row(&app, "Call the dentist").is_some()
    });
    let captures = calls(&server, "/captures");
    assert_eq!(captures.len(), 1, "{captures:?}");
    assert_eq!(captures[0].0, Method::Post);
    assert_eq!(captures[0].2["text"], line);
    assert!(
        row(&app, line).is_none(),
        "the parsed task replaces the line"
    );
}

#[test]
fn the_check_button_completes_a_task_and_reopens_it_to_the_inbox() {
    let tasks = vec![task("dentist", "Call the dentist", Some(0), &[])];
    let (_dir, server, app) = opened("tasks-complete", with_tasks(tasks));
    let window = &app.component.window;
    let checked = |app: &Live<App>| row(app, "Call the dentist").map(|r| r.accessible_checked());

    check_button(window, "Call the dentist").invoke_accessible_default_action();
    assert_eq!(
        checked(&app),
        Some(Some(true)),
        "done at once, under Done today"
    );
    wait_until("the completion", || {
        !calls(&server, "/tasks/dentist/complete").is_empty()
    });

    check_button(window, "Call the dentist").invoke_accessible_default_action();
    wait_until("the reopen", || {
        !calls(&server, "/tasks/dentist/reopen").is_empty()
    });
    assert_eq!(
        checked(&app),
        Some(Some(false)),
        "back among the open tasks"
    );
    assert_eq!(
        calls(&server, "/tasks")
            .into_iter()
            .map(|(method, path, _)| (method, path))
            .collect::<Vec<_>>(),
        [
            (Method::Post, "/tasks/dentist/complete".to_string()),
            (Method::Post, "/tasks/dentist/reopen".to_string()),
        ]
    );
}

#[test]
fn clicking_a_row_opens_its_task_in_the_editor() {
    let (_dir, _server, app) = opened("tasks-open", with_tasks(workspace()));
    let window = &app.component.window;

    click(window, &row(&app, "Renew passport").expect("the row"));

    wait_until("the editor", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        ElementHandle::find_by_accessible_label(window, "Title")
            .any(|e| e.accessible_value().as_deref() == Some("Renew passport"))
    });
}

/// The inbox with tasks, the empty inbox, and quick capture with what the
/// server read, at desktop and phone sizes, against tests/reference.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("tasks-render", with_tasks(workspace()));
    let inbox_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let inbox_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    let (_empty_dir, _empty_server, empty) = opened(
        "tasks-render-empty",
        FakeServer {
            parse: Some(dentist_parsed()),
            ..FakeServer::default()
        },
    );
    let empty_desktop = empty.render(State::Default, DESKTOP, 1.0).unwrap();
    let empty_phone = empty.render(State::Default, PHONE, 1.0).unwrap();

    let window = &empty.component.window;
    chord(window, Key::Control, "n");
    empty.render(State::Default, DESKTOP, 1.0).unwrap();
    capture_box(window).set_accessible_value("Call the dentist tomorrow 15m #home");
    // The first render runs the preview's timer, the second shows its answer.
    empty.render(State::Default, DESKTOP, 1.0).unwrap();
    let capture_desktop = empty.render(State::Default, DESKTOP, 1.0).unwrap();
    let capture_phone = empty.render(State::Default, PHONE, 1.0).unwrap();

    match_references(
        "tasks",
        &[
            ("tasks-inbox-desktop", inbox_desktop),
            ("tasks-inbox-phone", inbox_phone),
            ("tasks-empty-desktop", empty_desktop),
            ("tasks-empty-phone", empty_phone),
            ("tasks-capture-desktop", capture_desktop),
            ("tasks-capture-phone", capture_phone),
        ],
    );
}
