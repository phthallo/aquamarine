//! The Settings screen against a fake server: routes open their tab, the
//! last tab stays chosen, controls save their preference as they change,
//! and renders.

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use crate::common::{FakeServer, TempDir, key, match_references, page, signed_in_with, wait_until};

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

fn server() -> FakeServer {
    FakeServer {
        pages: Some(json!([page("n1", "page", "Garden plan", None, 0)])),
        ..FakeServer::default()
    }
}

fn opened(name: &str, server: FakeServer) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server);
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn go(app: &Live<App>, route: &str) {
    app.component
        .window
        .global::<ShellState>()
        .invoke_go(route.into());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

/// The shown element labelled `label` with `role`.
fn find(window: &AppWindow, label: &str, role: AccessibleRole) -> Option<ElementHandle> {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0)
}

fn get(window: &AppWindow, label: &str, role: AccessibleRole) -> ElementHandle {
    find(window, label, role).unwrap_or_else(|| panic!("no {role:?} {label:?}"))
}

fn click(app: &Live<App>, e: &ElementHandle) {
    let (at, size) = (e.absolute_position(), e.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let window = app.component.window.window();
    let button = PointerEventButton::Left;
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
    aquamarine_kit_render::run_pending().unwrap();
}

/// The preferences sent in each `PATCH /me`, leaving out the `layout` that
/// each route change saves 400 ms later (docs/behaviour/shell/tabs.md).
fn sent(server: &FakeServer) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == Method::Patch && p == "/me")
        .filter_map(|(_, _, body)| {
            let mut preferences =
                serde_json::from_str::<Value>(body).unwrap()["preferences"].take();
            preferences.as_object_mut()?.remove("layout");
            (preferences != json!({})).then_some(preferences)
        })
        .collect()
}

fn wait_for_sent(server: &FakeServer, key: &str, value: Value) {
    wait_until(&format!("{key} = {value}"), || {
        sent(server).iter().any(|p| p[key] == value)
    });
}

#[test]
fn a_route_opens_its_tab_and_the_last_tab_chosen_stays_chosen() {
    let (_dir, _server, app) = opened("settings-tabs", server());
    let window = &app.component.window;

    go(&app, "settings/WORKDAY");
    assert!(find(window, "Focus length", AccessibleRole::TextInput).is_some());
    assert!(find(window, "Density", AccessibleRole::RadioGroup).is_none());

    get(window, "Notifications", AccessibleRole::Tab).invoke_accessible_default_action();
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(find(window, "Sync integrations every", AccessibleRole::TextInput).is_some());

    go(&app, "today");
    go(&app, "settings");
    assert!(
        find(window, "Sync integrations every", AccessibleRole::TextInput).is_some(),
        "Settings did not open on the last tab"
    );
    assert_eq!(
        window.global::<ShellState>().get_screen(),
        "settings",
        "choosing a tab changed the route"
    );
}

#[test]
fn each_control_saves_its_preference_as_it_changes() {
    let (_dir, server, app) = opened("settings-save", server());
    let window = &app.component.window;

    go(&app, "settings/appearance");
    get(window, "Compact", AccessibleRole::RadioButton).invoke_accessible_default_action();
    wait_for_sent(&server, "density", json!("compact"));

    go(&app, "settings/workday");
    get(window, "Tue", AccessibleRole::Checkbox).invoke_accessible_default_action();
    wait_for_sent(
        &server,
        "work_days",
        json!(["monday", "wednesday", "thursday", "friday"]),
    );

    let focus = get(window, "Focus length", AccessibleRole::TextInput);
    click(&app, &focus);
    focus.set_accessible_value("40");
    key(window, Key::Return);
    wait_for_sent(&server, "focus_minutes", json!(40));

    go(&app, "settings/notifications");
    get(
        window,
        "Email the weekly report on Sunday",
        AccessibleRole::Switch,
    )
    .invoke_accessible_default_action();
    wait_for_sent(&server, "weekly_report_email", json!(false));

    let count = sent(&server).len();
    go(&app, "settings/workday");
    let focus = get(window, "Focus length", AccessibleRole::TextInput);
    assert_eq!(focus.accessible_value().as_deref(), Some("40"));
    click(&app, &focus);
    key(window, Key::Return);
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(sent(&server).len(), count, "an unchanged field was sent");
}

/// The Appearance, Workday and Workspace tabs.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened(
        "settings-render",
        FakeServer {
            answers: vec![(
                Method::Get,
                "/publishing_domains".into(),
                200,
                json!([recorded("publishing_domains_create")]),
            )]
            .into(),
            ..server()
        },
    );
    let mut shots = Vec::new();
    for tab in ["appearance", "workday", "workspace"] {
        go(&app, &format!("settings/{tab}"));
        wait_until("the tab", || {
            app.render(State::Default, DESKTOP, 1.0).unwrap();
            tab != "workspace"
                || ElementHandle::find_by_accessible_label(&app.component.window, "Remove")
                    .any(|e| e.size().height > 0.0)
        });
        shots.push((
            format!("settings-{tab}-desktop"),
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ));
    }
    let shots: Vec<(&str, image::RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("settings-references", &shots);
}
