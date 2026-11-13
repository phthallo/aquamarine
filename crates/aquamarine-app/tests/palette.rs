//! The command palette and the notifications popover against a fake
//! server: typing filters, the arrow keys and Enter pick, a notification
//! is marked read when opened, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, NotificationsState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::ComponentHandle;
use slint::platform::Key;

use common::{
    FakeServer, TempDir, chord, key, match_references, page, press, recorded_task, signed_in_with,
    wait_until,
};

fn task(id: &str, title: &str) -> Value {
    let mut task = recorded_task();
    for (key, value) in json!({
        "id": id, "title": title, "status": "inbox", "due_on": null, "scheduled_at": null,
        "project_id": null, "parent_id": null, "tags": [], "subtasks": [],
    })
    .as_object()
    .unwrap()
    {
        task[key] = value.clone();
    }
    task
}

/// Made `hours` ago, so the rows' times read the same on every run.
fn notification(
    id: &str,
    title: &str,
    body: Option<&str>,
    path: &str,
    hours: i64,
    read: bool,
) -> Value {
    let at = |h: i64| {
        (chrono::Utc::now() - chrono::Duration::hours(h))
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    };
    json!({
        "id": id, "kind": "integration_error", "title": title, "body": body, "path": path,
        "read_at": if read { Some(at(0)) } else { None }, "created_at": at(hours),
    })
}

fn server(notifications: Value) -> FakeServer {
    let read = |n: &Value| {
        let mut n = n.clone();
        n["read_at"] = json!("2026-11-13T09:00:00Z");
        n
    };
    let answers = notifications
        .as_array()
        .unwrap()
        .iter()
        .map(|n| {
            let path = format!("/notifications/{}", n["id"].as_str().unwrap());
            (Method::Patch, path, 200, read(n))
        })
        .chain([(
            Method::Get,
            "/notifications".to_string(),
            200,
            notifications.clone(),
        )])
        .collect();
    FakeServer {
        pages: Some(json!([
            page("n-tax", "page", "Tax return", None, 0),
            page("n-seeds", "page", "Seed order", None, 1),
        ])),
        tasks: Some(vec![
            task("t-bins", "Take out the bins"),
            task("t-plant", "Plant tomatoes"),
        ]),
        answers: std::cell::RefCell::new(answers),
        ..FakeServer::default()
    }
}

fn some_notifications() -> Value {
    json!([
        notification(
            "n-old",
            "Weekly review is ready",
            None,
            "/a1/today",
            26,
            true
        ),
        notification(
            "n-sync",
            "Calendar sync failed",
            Some("The calendar feed answered 403."),
            "/a1/pages/n-tax",
            2,
            false
        ),
    ])
}

fn opened(name: &str, notifications: Value) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server(notifications));
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn open_palette(app: &Live<App>) {
    chord(&app.component.window, Key::Alt, "k");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

/// Types `text` into the palette; drawing the window runs its timers, so
/// the rows follow the typing.
fn type_text(app: &Live<App>, text: &str, viewport: Viewport) {
    for c in text.chars() {
        key(&app.component.window, c.to_string());
    }
    app.render(State::Default, viewport, 1.0).unwrap();
}

/// The palette's rows as "label (kind)".
fn rows(app: &Live<App>) -> Vec<String> {
    ElementHandle::find_by_accessible_label(&app.component.window, "Results")
        .next()
        .expect("the palette list")
        .query_descendants()
        .match_accessible_role(AccessibleRole::ListItem)
        .find_all()
        .iter()
        .map(|e| {
            let label = e.accessible_label().unwrap_or_default();
            let kind = e.accessible_description().unwrap_or_default();
            let kind = kind.split(',').next().unwrap_or_default().to_string();
            format!("{label} ({kind})")
        })
        .collect()
}

#[test]
fn typing_filters_the_rows_and_enter_runs_the_first() {
    let (_dir, _server, app) = opened("palette-typing", json!([]));
    let window = &app.component.window;
    open_palette(&app);

    type_text(&app, "tsk", DESKTOP);
    assert_eq!(
        rows(&app),
        [
            "Tasks (Go)",
            "New task (Do)",
            "Search everything for “tsk” (Search)"
        ]
    );
    key(window, Key::Return);
    assert_eq!(window.global::<ShellState>().get_current(), "tasks");
}

#[test]
fn the_arrow_keys_move_the_highlight_that_enter_runs() {
    let (_dir, _server, app) = opened("palette-arrows", json!([]));
    let window = &app.component.window;
    open_palette(&app);

    // Today, Tasks, Calendar: down twice, back up once, stopping at the top.
    key(window, Key::UpArrow);
    key(window, Key::DownArrow);
    key(window, Key::DownArrow);
    key(window, Key::UpArrow);
    key(window, Key::Return);
    assert_eq!(window.global::<ShellState>().get_current(), "tasks");
}

#[test]
fn opening_a_notification_marks_it_read_sends_the_write_and_follows_its_link() {
    let (_dir, server, app) = opened("notifications-open", some_notifications());
    let window = &app.component.window;
    let g = window.global::<NotificationsState>();
    assert_eq!(g.get_unread(), 1);

    press(window, "Notifications");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(window, "Calendar sync failed")
        .find(|e| e.accessible_role() == Some(AccessibleRole::ListItem))
        .expect("the unread row")
        .invoke_accessible_default_action();

    assert_eq!(g.get_unread(), 0, "read on this device at once");
    assert_eq!(window.global::<ShellState>().get_screen(), "page");
    wait_until("the read write", || {
        server
            .log
            .borrow()
            .iter()
            .any(|(m, p, _)| *m == Method::Patch && p == "/notifications/n-sync")
    });
}

/// In a narrow window the palette's "Notifications" opens the drawer and
/// the bell's popover in it.
fn from_palette_on_a_phone(app: &Live<App>) -> image::RgbImage {
    let window = &app.component.window;
    app.render(State::Default, PHONE, 1.0).unwrap();
    chord(window, Key::Alt, "k");
    app.render(State::Default, PHONE, 1.0).unwrap();
    type_text(app, "notif", PHONE);
    key(window, Key::Return);
    app.render(State::Default, PHONE, 1.0).unwrap();
    app.render(State::Default, PHONE, 1.0).unwrap()
}

/// The palette with a query and with none, and the notifications popover
/// with rows and empty, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("palette-render", some_notifications());
    let window = &app.component.window;
    let mut shots = Vec::new();

    open_palette(&app);
    shots.push((
        "palette-empty-desktop",
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    shots.push((
        "palette-empty-phone",
        app.render(State::Default, PHONE, 1.0).unwrap(),
    ));
    type_text(&app, "ta", DESKTOP);
    shots.push((
        "palette-query-desktop",
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    shots.push((
        "palette-query-phone",
        app.render(State::Default, PHONE, 1.0).unwrap(),
    ));
    key(window, Key::Escape);

    press(window, "Notifications");
    shots.push((
        "notifications-desktop",
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    key(window, Key::Escape);
    shots.push(("notifications-phone", from_palette_on_a_phone(&app)));
    drop(app);

    let (_dir, _server, app) = opened("notifications-empty", json!([]));
    press(&app.component.window, "Notifications");
    shots.push((
        "notifications-empty-desktop",
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    key(&app.component.window, Key::Escape);
    shots.push(("notifications-empty-phone", from_palette_on_a_phone(&app)));

    match_references("palette-references", &shots);
}
