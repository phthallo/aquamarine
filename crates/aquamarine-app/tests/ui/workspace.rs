//! The workspace around the main view against a fake server: tabs, the
//! widget tray, panes and the saved `layout` preference, and renders.

use std::cell::RefCell;
use std::rc::Rc;

use aquamarine_app::{App, AppWindow, ShellState, WorkspaceState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::ElementHandle;
use serde_json::{Map, Value, json};
use slint::platform::Key;
use slint::{ComponentHandle, Model};

use crate::common::{
    FakeServer, TempDir, chord, element, match_references, page, press, signed_in_with, wait_until,
};

fn opened(name: &str, saved: Option<Value>) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let mut preferences = Map::new();
    if let Some(layout) = saved {
        preferences.insert("layout".into(), layout);
    }
    let server = Rc::new(FakeServer {
        pages: Some(json!([
            page("plan", "note", "Plan", None, 0),
            page("ideas", "note", "Ideas", None, 1),
        ])),
        bodies: [
            (
                "plan".to_string(),
                "# Goals\nSee [[Ideas]].\n## Later".to_string(),
            ),
            ("ideas".to_string(), "Some ideas".to_string()),
        ]
        .into(),
        preferences: RefCell::new(preferences),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn tabs(window: &AppWindow) -> Vec<String> {
    let g = window.global::<WorkspaceState>();
    g.get_tabs().iter().map(|t| t.label.to_string()).collect()
}

/// The last layout sent to the server.
fn sent_layout(server: &FakeServer) -> Option<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(method, path, _)| *method == Method::Patch && path == "/me")
        .filter_map(|(_, _, body)| {
            let body: Value = serde_json::from_str(body).ok()?;
            body.pointer("/preferences/layout")
                .or_else(|| body.get("layout"))
                .cloned()
        })
        .next_back()
}

fn shown(window: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no {label:?} shown"))
}

#[test]
fn opens_switches_and_closes_tabs_saving_the_layout() {
    let (_dir, server, app) = opened("workspace-tabs", None);
    let window = &app.component.window;
    assert_eq!(tabs(window), ["Today"]);

    press(window, "New tab");
    assert_eq!(tabs(window), ["Today", "Today"]);
    assert_eq!(window.global::<WorkspaceState>().get_active(), 1);

    window.global::<ShellState>().invoke_go("calendar".into());
    assert_eq!(tabs(window), ["Today", "Calendar"]);

    chord(window, Key::Control, "\t");
    assert_eq!(window.global::<WorkspaceState>().get_active(), 0);
    assert_eq!(window.global::<ShellState>().get_screen(), "today");

    chord(window, Key::Control, "w");
    assert_eq!(tabs(window), ["Calendar"]);
    assert_eq!(window.global::<ShellState>().get_screen(), "calendar");

    // A render moves the clock on, past the save delay.
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    wait_until("the layout saved", || sent_layout(&server).is_some());
    assert_eq!(
        sent_layout(&server).unwrap(),
        json!({ "tabs": [{ "route": "calendar" }], "active": 0, "root": { "type": "main" } })
    );
}

#[test]
fn opens_the_saved_active_tab_and_repairs_an_old_layout() {
    let saved = json!({
        "tabs": [{ "route": "today" }, { "route": "inbox" }, { "route": "page/plan" }],
        "active": 1,
        "panes": { "right": { "widgets": [{ "kind": "links" }], "size": 300 } },
    });
    let (_dir, _server, app) = opened("workspace-saved", Some(saved));
    let window = &app.component.window;
    wait_until("the saved tab", || {
        window.global::<ShellState>().get_screen() == "tasks"
    });
    assert_eq!(tabs(window), ["Today", "Inbox", "Plan"]);
    let g = window.global::<WorkspaceState>();
    assert_eq!(g.get_panes().row_count(), 1);
    assert_eq!(g.get_panes().row_data(0).unwrap().name, "Links");
}

#[test]
fn adds_resizes_and_removes_a_widget_from_the_tray() {
    let (_dir, server, app) = opened("workspace-tray", None);
    let window = &app.component.window;
    let g = window.global::<WorkspaceState>();

    window.global::<ShellState>().invoke_go("page/plan".into());
    press(window, "Widgets");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    shown(window, "Links").invoke_accessible_default_action();
    assert_eq!(g.get_panes().row_count(), 1);
    assert_eq!(g.get_main_w(), 0.5);
    wait_until("the linked note", || {
        g.get_panes().row_data(0).unwrap().heading == "Links out 1"
    });

    app.render(State::Default, DESKTOP, 1.0).unwrap();
    element(window, "Resize panes").invoke_accessible_increment_action();
    assert!((g.get_main_w() - 0.55).abs() < 0.001, "{}", g.get_main_w());

    press(window, "Remove Links");
    assert_eq!(g.get_panes().row_count(), 0);
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    wait_until("the layout saved", || {
        sent_layout(&server).is_some_and(|l| l["root"] == json!({ "type": "main" }))
    });
}

#[test]
fn a_narrow_window_shows_one_pane_picked_by_its_label() {
    let saved = json!({
        "tabs": [{ "route": "today" }],
        "active": 0,
        "root": { "type": "split", "dir": "row", "sizes": [0.7, 0.3], "children": [
            { "type": "main" },
            { "type": "leaf", "widgets": [{ "kind": "counts" }, { "kind": "recent" }], "active": 0 },
        ] },
    });
    let (_dir, _server, app) = opened("workspace-narrow", Some(saved));
    let window = &app.component.window;
    let g = window.global::<WorkspaceState>();
    app.render(State::Default, PHONE, 1.0).unwrap();
    let labels: Vec<String> = g.get_labels().iter().map(|t| t.label.to_string()).collect();
    assert_eq!(labels, ["Today", "Counts", "Recent pages"]);
    assert_eq!(g.get_shown(), g.get_main_id());

    shown(window, "Recent pages").invoke_accessible_default_action();
    let pane = g.get_panes().row_data(0).unwrap();
    assert_eq!(g.get_shown(), pane.id);
    assert_eq!(pane.active, 1);
}

#[test]
fn renders_match_the_references() {
    let saved = json!({
        "tabs": [{ "route": "page/plan" }, { "route": "calendar" }],
        "active": 0,
        "root": { "type": "split", "dir": "row", "sizes": [0.65, 0.35], "children": [
            { "type": "main" },
            { "type": "split", "dir": "col", "sizes": [0.5, 0.5], "children": [
                { "type": "leaf", "widgets": [{ "kind": "toc" }, { "kind": "links" }], "active": 0 },
                { "type": "leaf", "widgets": [{ "kind": "counts" }], "active": 0 },
            ] },
        ] },
    });
    let (_dir, _server, app) = opened("workspace-renders", Some(saved));
    let window = &app.component.window;
    let g = window.global::<WorkspaceState>();
    wait_until("the headings", || {
        g.get_panes()
            .row_data(0)
            .is_some_and(|p| p.rows.row_count() == 2)
    });
    let desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    app.render(State::Default, PHONE, 1.0).unwrap();
    let phone = app.render(State::Default, PHONE, 1.0).unwrap();
    match_references(
        "workspace",
        &[("workspace-desktop", desktop), ("workspace-phone", phone)],
    );
}
