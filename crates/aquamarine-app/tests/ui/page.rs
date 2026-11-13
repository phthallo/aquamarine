//! The note screen against a fake server holding a workspace: saving,
//! "Linked from", the daily note, a locked note, and renders.

use std::collections::HashMap;
use std::rc::Rc;

use aquamarine_app::{App, AppWindow, PageState, PageTreeState, PageView, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use image::{Rgb, RgbImage};
use serde_json::{Value, json};
use slint::{ComponentHandle, Model};

use crate::common::{
    FakeServer, TempDir, key, match_references, page, press, signed_in_with, wait_until,
};

fn workspace() -> Value {
    let mut log = page("n-log", "page", "Weekly log", None, 1);
    log["links"] = json!(["Garden plan"]);
    let mut secret = page("n-secret", "page", "", None, 4);
    secret["title"] = Value::Null;
    secret["key_version"] = json!(1);
    json!([
        page("n-plan", "page", "Garden plan", None, 0),
        log,
        page("n-seeds", "page", "Seeds", None, 2),
        page("n-seeds-copy", "page", "Seeds (conflict copy)", None, 3),
        secret,
    ])
}

/// The footer shows the body's character count, so the picture's path is
/// padded with extra slashes to one length whatever the target directory is.
const PICTURE_PATH_LEN: usize = 200;

fn bodies(dir: &TempDir) -> HashMap<String, String> {
    let dir = dir.0.display().to_string();
    let pad = PICTURE_PATH_LEN
        .checked_sub(dir.len() + "/bed.png".len())
        .expect("the temp dir fits in the padded picture path");
    let picture = format!("{dir}{}/bed.png", "/".repeat(pad));
    let plan = format!(
        "---\ntags: [garden, spring]\ncategory: outdoor\ndate: 2026-11-12\n---\n\
         Beds go along the south fence. Order from [[Seeds]] before March.\n\n\
         ![Bed layout]({picture})\n\n- [ ] Dig the beds\n- [x] Measure the fence\n"
    );
    HashMap::from([
        ("n-plan".to_string(), plan),
        (
            "n-log".to_string(),
            "Planted the first row from [[Garden plan]].\n".to_string(),
        ),
        (
            "n-seeds".to_string(),
            "Tomatoes, beans and peas.\n".to_string(),
        ),
    ])
}

/// A small picture for the image line, written where the note points.
fn picture(dir: &TempDir) {
    std::fs::create_dir_all(&dir.0).unwrap();
    let image = RgbImage::from_fn(160, 90, |x, y| {
        if (x / 20 + y / 15) % 2 == 0 {
            Rgb([94, 140, 72])
        } else {
            Rgb([132, 98, 64])
        }
    });
    image.save(dir.0.join("bed.png")).unwrap();
}

fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    picture(&dir);
    let server = Rc::new(FakeServer {
        pages: Some(workspace()),
        bodies: bodies(&dir),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn go(window: &AppWindow, route: &str) {
    window.global::<ShellState>().invoke_go(route.into());
}

fn wait_for_view(window: &AppWindow, wanted: PageView) {
    wait_until(&format!("the {wanted:?} view"), || {
        window.global::<PageState>().get_view() == wanted
    });
}

fn shown(window: &AppWindow, label: &str) -> bool {
    ElementHandle::find_by_accessible_label(window, label).any(|e| e.size().height > 0.0)
}

fn sent(server: &FakeServer, method: Method, path: &str, has: &str) -> bool {
    server
        .log
        .borrow()
        .iter()
        .any(|(m, p, body)| *m == method && p == path && body.contains(has))
}

#[test]
fn an_edit_saves_once_typing_stops() {
    let (_dir, server, app) = opened("page-autosave");
    let window = &app.component.window;
    go(window, "page/n-seeds");
    wait_for_view(window, PageView::Note);
    press(window, "Edit");
    key(window, slint::platform::Key::End);
    for c in [" ", "a", "n", "d", " ", "k", "a", "l", "e"] {
        key(window, c);
    }
    window.global::<ShellState>().invoke_sync_now();
    wait_until("the sync", || !window.global::<ShellState>().get_syncing());
    assert!(
        !sent(&server, Method::Patch, "/pages/n-seeds", "kale"),
        "saved before the pause"
    );

    app.render(State::Default, DESKTOP, 1.0).unwrap();
    window.global::<ShellState>().invoke_sync_now();
    wait_until("the saved body", || {
        sent(&server, Method::Patch, "/pages/n-seeds", "and kale")
    });
    assert_eq!(window.global::<PageState>().get_save_state(), "Saved");
}

#[test]
fn linked_from_lists_the_linking_note_and_opens_it() {
    let (_dir, _server, app) = opened("page-backlinks");
    let window = &app.component.window;
    go(window, "page/n-plan");
    wait_for_view(window, PageView::Note);
    let list = ElementHandle::find_by_accessible_label(window, "Linked from")
        .next()
        .expect("the note lists what links to it");
    let row = list
        .query_descendants()
        .match_predicate(|e| {
            e.accessible_label().as_deref() == Some("Weekly log")
                && e.accessible_role() != Some(AccessibleRole::ListItem)
        })
        .find_first()
        .expect("Weekly log links to the plan");

    row.invoke_accessible_default_action();
    wait_until("the linking note", || {
        window.global::<PageState>().get_title() == "Weekly log"
            && window.global::<PageState>().get_view() == PageView::Note
    });
    assert_eq!(window.global::<ShellState>().get_title(), "Weekly log");
}

#[test]
fn the_daily_note_is_made_for_today() {
    let (_dir, server, app) = opened("page-daily");
    let window = &app.component.window;
    press(window, "Daily note");
    wait_until("today's note", || {
        window.global::<PageState>().get_title() == "2026-11-12"
            && window.global::<PageState>().get_view() == PageView::Note
    });

    // The server cannot be reached for writes, so the folder is the first
    // create sent and the note waits for its id.
    window.global::<ShellState>().invoke_sync_now();
    wait_until("the folder sent", || {
        sent(&server, Method::Post, "/pages", "Daily notes")
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(shown(window, "Daily notes"));

    press(window, "Daily note");
    wait_until("the note again", || {
        window.global::<PageState>().get_title() == "2026-11-12"
            && window.global::<PageState>().get_view() == PageView::Note
    });
    let rows: Vec<_> = window
        .global::<PageTreeState>()
        .get_items()
        .iter()
        .collect();
    let folder = rows
        .iter()
        .find(|row| row.label == "Daily notes")
        .expect("the folder is in the tree");
    let dailies = if folder.expanded {
        rows.iter().filter(|row| row.label == "2026-11-12").count()
    } else {
        folder.count.parse().unwrap()
    };
    assert_eq!(dailies, 1, "a second daily note was made");
}

#[test]
fn a_locked_note_shows_why_and_no_text() {
    let (_dir, server, app) = opened("page-locked");
    let window = &app.component.window;
    go(window, "page/n-secret");
    wait_for_view(window, PageView::Locked);
    assert!(shown(
        window,
        "This note is end-to-end encrypted and this device has no key for it. Approve this device under Settings, Account key."
    ));
    assert!(
        !ElementHandle::find_by_accessible_label(window, "Untitled")
            .any(|e| e.accessible_role() == Some(AccessibleRole::TextInput)),
        "the locked note has an editor"
    );
    assert!(!shown(window, "Mode"));
    assert!(!sent(&server, Method::Get, "/pages/n-secret", ""));
}

#[test]
fn renders() {
    let (_dir, _server, app) = opened("page-render");
    let window = &app.component.window;
    let mut shots = Vec::new();
    for (name, route, title, view) in [
        ("note", "page/n-plan", "Garden plan", PageView::Note),
        ("conflict", "page/n-seeds", "Seeds", PageView::Note),
        ("locked", "page/n-secret", "", PageView::Locked),
    ] {
        go(window, route);
        wait_until(name, || {
            let state = window.global::<PageState>();
            state.get_view() == view && state.get_title() == title
        });
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        shots.push((
            format!("page-{name}-desktop"),
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ));
        shots.push((
            format!("page-{name}-phone"),
            app.render(State::Default, PHONE, 1.0).unwrap(),
        ));
    }
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    press(window, "Daily note");
    wait_until("today's note", || {
        window.global::<PageState>().get_title() == "2026-11-12"
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    shots.push((
        "page-daily-desktop".into(),
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    shots.push((
        "page-daily-phone".into(),
        app.render(State::Default, PHONE, 1.0).unwrap(),
    ));
    let shots: Vec<(&str, RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("page-references", &shots);
}
