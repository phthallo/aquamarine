//! The sidebar's page tree against a fake server holding a workspace:
//! keyboard use, its menu, inline rename, delete and restore, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, PageTreeState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::ElementHandle;
use serde_json::{Value, json};
use slint::LogicalPosition;
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, Model};

use common::{
    FakeServer, TempDir, element, key, match_references, page, press, signed_in_with, wait_until,
};

const LONG: &str = "Meeting notes from the quarterly planning review with every team lead";

/// Two folders and two notes at the top level, a folder inside a folder,
/// a section holding a folder and a note, and an empty section.
fn workspace() -> Value {
    let mut inbox = page("n-inbox", "page", "Inbox", None, 0);
    inbox["icon"] = json!("📥");
    json!([
        page("f-projects", "folder", "Projects", None, 0),
        page("f-recipes", "folder", "Recipes", None, 1),
        inbox,
        page("n-long", "page", LONG, None, 1),
        page("f-drafts", "folder", "Drafts", Some("f-projects"), 0),
        page("n-draft", "page", "First draft", Some("f-drafts"), 0),
        page("n-roadmap", "page", "Roadmap", Some("f-projects"), 0),
        page(
            "n-launch",
            "page",
            "Launch checklist",
            Some("f-projects"),
            1
        ),
        page("n-pancakes", "page", "Pancakes", Some("f-recipes"), 0),
        page("s-work", "section", "Work", None, 0),
        page("f-clients", "folder", "Clients", Some("s-work"), 0),
        page("n-acme", "page", "Acme", Some("f-clients"), 0),
        page("n-standup", "page", "Standup notes", Some("s-work"), 1),
        page("s-later", "section", "Later", None, 1),
    ])
}

fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(workspace()),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    // Sizes the window, so rows can be clicked.
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

/// Whether the tree shows a row titled `label`; the open note also shows
/// its title.
fn shown(window: &AppWindow, label: &str) -> bool {
    window
        .global::<PageTreeState>()
        .get_items()
        .iter()
        .any(|row| row.label == label)
}

/// Clicks the row, which opens a note and leaves keyboard focus on it.
fn click(window: &AppWindow, label: &str) {
    let row = element(window, label);
    let (at, size) = (row.absolute_position(), row.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    let window = window.window();
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
    aquamarine_kit_render::run_pending().unwrap();
}

/// Chooses `label` in the open menu or sub-menu.
fn choose(window: &AppWindow, label: &str) {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no menu entry {label:?}"))
        .invoke_accessible_default_action();
    aquamarine_kit_render::run_pending().unwrap();
}

#[test]
fn the_arrow_keys_walk_the_tree_and_open_a_folder() {
    let (_dir, _server, app) = opened("tree-keys");
    let window = &app.component.window;
    assert!(!shown(window, "Pancakes"), "folders start closed");

    click(window, "📥 Inbox");
    key(window, Key::UpArrow);
    key(window, Key::RightArrow);
    assert_eq!(element(window, "Recipes").accessible_expanded(), Some(true));
    key(window, Key::DownArrow);
    key(window, Key::Return);

    assert_eq!(
        element(window, "Pancakes").accessible_item_selected(),
        Some(true)
    );
    assert_eq!(window.global::<ShellState>().get_current(), "pages");
}

#[test]
fn move_to_in_the_menu_sends_the_move() {
    let (_dir, server, app) = opened("tree-move");
    let window = &app.component.window;

    click(window, "📥 Inbox");
    key(window, Key::Menu);
    choose(window, "Move to");
    choose(window, "Work / Clients");
    assert_eq!(element(window, "Clients").accessible_expanded(), Some(true));

    window.global::<ShellState>().invoke_sync_now();
    wait_until("the move to reach the server", || {
        server.log.borrow().iter().any(|(method, path, body)| {
            *method == Method::Patch
                && path == "/pages/n-inbox"
                && serde_json::from_str::<Value>(body).is_ok_and(|b| b["parent_id"] == "f-clients")
        })
    });
}

#[test]
fn renaming_a_row_in_place_changes_its_title() {
    let (_dir, _server, app) = opened("tree-rename");
    let window = &app.component.window;

    click(window, "Standup notes");
    key(window, Key::F2);
    element(window, "Name").set_accessible_value("Standup log");
    key(window, Key::Return);

    wait_until("the new title", || shown(window, "Standup log"));
    assert!(!shown(window, "Standup notes"));
}

#[test]
fn a_deleted_page_comes_back_with_restore() {
    let (_dir, _server, app) = opened("tree-delete");
    let window = &app.component.window;

    click(window, LONG);
    key(window, Key::Menu);
    choose(window, "Delete");
    assert!(!shown(window, LONG), "the row goes");

    // The next frame shows the note with its button.
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    press(window, "Restore");
    wait_until("the row to come back", || shown(window, LONG));
}

/// The tree at desktop size and in the phone drawer, with one folder
/// opened, against the PNGs in tests/reference.
#[test]
fn the_page_tree_matches_its_references() {
    let (_dir, _server, app) = opened("tree-render");
    let window = &app.component.window;
    press(window, "Projects");
    let mut shots = vec![(
        "page-tree-desktop",
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    )];
    app.render(State::Default, PHONE, 1.0).unwrap();
    press(window, "Open sidebar");
    shots.push((
        "page-tree-phone-drawer",
        app.render(State::Default, PHONE, 1.0).unwrap(),
    ));
    match_references("page-tree-references", &shots);
}
