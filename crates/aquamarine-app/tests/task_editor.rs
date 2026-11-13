//! The task editor dialog against a fake server holding one task with
//! subtasks: what a save sends, subtasks, the repeat rule, Escape, and
//! renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, PaletteState, ShellState, TaskEditorState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle, ElementQuery};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{
    FakeServer, TempDir, element, key, match_references, press, recorded_task, signed_in_with,
    wait_until,
};

const TASK: &str = "0544e2d8-8106-4d79-b2b2-9f117cf3e8ed";

/// Tall enough that the whole dialog is on screen: fields scrolled out of
/// the dialog are not in the accessibility tree.
const TALL: Viewport = Viewport {
    name: "tall",
    width: 1280,
    height: 1600,
};

/// "Plant tomatoes", due 2026-11-20 and repeating weekly, with the subtasks
/// "Buy seedlings" and "Water".
fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let mut task = recorded_task();
    task["recurrence"] = json!("weekly");
    task["due_on"] = json!("2026-11-20");
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        tasks: Some(vec![task]),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, TALL, 1.0).unwrap();
    (dir, server, app)
}

fn open_task(app: &Live<App>) {
    let window = &app.component.window;
    window
        .global::<TaskEditorState>()
        .invoke_open_task(TASK.into());
    wait_until("the subtasks", || shown(app, "Complete Buy seedlings"));
}

/// Lays the window out, then looks for `label` on screen.
fn shown(app: &Live<App>, label: &str) -> bool {
    app.render(State::Default, TALL, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .any(|e| e.size().height > 0.0)
}

fn click(window: &AppWindow, label: &str) {
    let field = element(window, label);
    let (at, size) = (field.absolute_position(), field.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    let window = window.window();
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
    aquamarine_kit_render::run_pending().unwrap();
}

/// Chooses `label` in the open list.
fn choose(window: &AppWindow, label: &str) {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no entry {label:?}"))
        .invoke_accessible_default_action();
    aquamarine_kit_render::run_pending().unwrap();
}

/// The task calls the server got: method, path and body.
fn task_calls(server: &FakeServer) -> Vec<(Method, String, Value)> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(method, path, _)| *method != Method::Get && path.starts_with("/tasks"))
        .map(|(method, path, body)| {
            let body = serde_json::from_str(body).unwrap_or(Value::Null);
            (*method, path.clone(), body)
        })
        .collect()
}

#[test]
fn saving_sends_only_the_changed_title_and_due_date() {
    let (_dir, server, app) = opened("editor-save");
    let window = &app.component.window;
    open_task(&app);

    element(window, "Title").set_accessible_value("Plant cherry tomatoes");
    element(window, "Due").invoke_accessible_expand_action();
    app.render(State::Default, TALL, 1.0).unwrap();
    press(window, "Toggle selection mode");
    app.render(State::Default, TALL, 1.0).unwrap();
    ElementQuery::from_root(window)
        .match_descendants()
        .match_accessible_role(AccessibleRole::TextInput)
        .match_predicate(|e| e.accessible_placeholder_text().as_deref() == Some("mm/dd/yyyy"))
        .find_first()
        .expect("the typed date box")
        .set_accessible_value("11/14/2026");
    press(window, "OK");
    press(window, "Save");

    wait_until("the edit to reach the server", || {
        !task_calls(&server).is_empty()
    });
    assert_eq!(
        task_calls(&server),
        [(
            Method::Patch,
            format!("/tasks/{TASK}"),
            json!({ "title": "Plant cherry tomatoes", "due_on": "2026-11-14" })
        )]
    );
    assert!(!shown(&app, "Title"), "the dialog closes");
}

#[test]
fn a_subtask_is_added_with_enter_and_completed() {
    let (_dir, server, app) = opened("editor-subtask");
    let window = &app.component.window;
    open_task(&app);

    click(window, "Add a subtask");
    element(window, "Add a subtask").set_accessible_value("Water seedlings");
    key(window, Key::Return);
    wait_until("the new subtask", || {
        shown(&app, "Complete Water seedlings")
    });
    assert_eq!(
        element(window, "Add a subtask")
            .accessible_value()
            .as_deref(),
        Some("")
    );
    assert!(
        shown(&app, "Title"),
        "Enter in the subtask box does not save"
    );

    press(window, "Complete Water seedlings");
    assert_eq!(
        element(window, "Complete Water seedlings").accessible_checked(),
        Some(true)
    );
    wait_until("the completion to reach the server", || {
        task_calls(&server).len() == 2
    });
    assert_eq!(
        task_calls(&server),
        [
            (
                Method::Post,
                "/tasks".to_string(),
                json!({ "title": "Water seedlings", "parent_id": TASK })
            ),
            (
                Method::Post,
                "/tasks/created-Water-seedlings/complete".to_string(),
                Value::Null
            ),
        ]
    );
}

#[test]
fn changing_the_repeat_rule_sends_the_new_rule() {
    let (_dir, server, app) = opened("editor-repeat");
    let window = &app.component.window;
    open_task(&app);
    assert_eq!(
        element(window, "Repeat").accessible_value().as_deref(),
        Some("Every week")
    );

    press(window, "Repeat");
    app.render(State::Default, TALL, 1.0).unwrap();
    choose(window, "Every month");
    press(window, "Save");

    wait_until("the edit to reach the server", || {
        !task_calls(&server).is_empty()
    });
    assert_eq!(
        task_calls(&server),
        [(
            Method::Patch,
            format!("/tasks/{TASK}"),
            json!({ "recurrence": "monthly" })
        )]
    );
}

#[test]
fn escape_discards_the_changes_without_asking() {
    let (_dir, server, app) = opened("editor-escape");
    let window = &app.component.window;
    open_task(&app);

    element(window, "Title").set_accessible_value("Plant cherry tomatoes");
    key(window, Key::Escape);
    aquamarine_kit_render::run_pending().unwrap();
    assert!(!shown(&app, "Title"), "the dialog closes without asking");

    window.global::<ShellState>().invoke_sync_now();
    wait_until("the sync", || !window.global::<ShellState>().get_syncing());
    assert_eq!(task_calls(&server), []);
    open_task(&app);
    assert_eq!(
        element(window, "Title").accessible_value().as_deref(),
        Some("Plant tomatoes")
    );
}

/// An existing task and a new one from the palette, at desktop and phone
/// sizes, against tests/reference; the tall render shows the subtasks and
/// actions below the fold.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("editor-render");
    let window = &app.component.window;
    open_task(&app);
    let existing_tall = app.render(State::Default, TALL, 1.0).unwrap();
    let existing_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let existing_phone = app.render(State::Default, PHONE, 1.0).unwrap();
    key(window, Key::Escape);

    let palette = window.global::<PaletteState>();
    palette.invoke_searched("New task".into());
    palette.invoke_picked(0);
    let new_phone = app.render(State::Default, PHONE, 1.0).unwrap();
    let new_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert_eq!(
        element(window, "Title").accessible_description().as_deref(),
        Some("Try “call mum tomorrow 5pm @ home #family”")
    );

    match_references(
        "task-editor",
        &[
            ("task-editor-existing-tall", existing_tall),
            ("task-editor-existing-desktop", existing_desktop),
            ("task-editor-existing-phone", existing_phone),
            ("task-editor-new-desktop", new_desktop),
            ("task-editor-new-phone", new_phone),
        ],
    );
}
