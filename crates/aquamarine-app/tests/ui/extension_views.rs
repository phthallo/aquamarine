//! Extension views, commands and actions in the shell against a fake
//! server: Recipes and People through their views, a palette command, a
//! view action's toast and go, and renders.

use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;

use aquamarine_app::keychain::{Keychain, MemoryKeychain};
use aquamarine_app::storage::Files;
use aquamarine_app::{App, PaletteState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Map, Value, json};
use slint::platform::Key;
use slint::{ComponentHandle, Model};

use crate::common::{
    FakeServer, GOOD_CODE, TempDir, chord, match_references, open_with, page, sign_in, wait_until,
};

const PERSON: &str = "0b5c3a52-7d1e-4f0a-9c55-3f1d2e4a6b70";
const RECIPE: &str = "5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b";

/// A view that shows its path, with a button whose action moves to "there".
const JUMP_MANIFEST: &str = r#"{
  "id": "jump", "name": "Jump", "version": "1.0.0", "minAppVersion": "0.1.0",
  "description": "Moves along.", "author": "Tests", "scopes": [], "main": "main.js"
}"#;
const JUMP_MAIN: &str = r#"
const ui = aquamarine.ui;
aquamarine.views.register({
  id: "home",
  name: "Moves",
  icon: "box",
  render({ path }) {
    return ui.stack([ui.text(`At ${path || "the start"}`), ui.button({ label: "Jump", action: "jump" })]);
  },
  action(name) {
    if (name === "jump") return { go: "there", toast: "Jumped" };
  }
});
"#;

/// The community extension `id` as its manifest and main script.
fn community(id: &str) -> (String, String) {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../community")
        .join(id);
    let read = |file: &str| std::fs::read_to_string(folder.join(file)).unwrap();
    (read("manifest.json"), read("main.js"))
}

fn record(id: &str, collection: &str, data: Value) -> Value {
    json!({
        "id": id, "extension_id": collection, "collection": collection,
        "created_at": "2026-11-14T09:00:00Z", "updated_at": "2026-11-14T09:00:00Z",
        "data": data,
    })
}

/// Signs in with each of `extensions` (manifest, main script) installed,
/// turned on with every scope it asks for and holding its own token.
fn opened(
    name: &str,
    extensions: &[(String, String)],
    answers: Vec<(Method, String, u16, Value)>,
) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let keychain = Arc::new(MemoryKeychain::default());
    let mut grants = Map::new();
    for (manifest, main) in extensions {
        let parsed: Value = serde_json::from_str(manifest).unwrap();
        let id = parsed["id"].as_str().unwrap();
        let folder = dir.0.join("extensions").join(id);
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("manifest.json"), manifest).unwrap();
        std::fs::write(folder.join("main.js"), main).unwrap();
        grants.insert(
            id.into(),
            json!({ "session": format!("s-{id}"), "scopes": parsed["scopes"] }),
        );
        keychain
            .set(
                &format!("extension_token_a1_{id}"),
                &format!("ext-token-{id}"),
            )
            .unwrap();
    }
    Files::new(&dir.0)
        .set("extensions_enabled_a1", &Value::Object(grants).to_string())
        .unwrap();
    let server = Rc::new(FakeServer {
        pages: Some(json!([page("n1", "page", "Garden plan", None, 0)])),
        answers: answers.into(),
        ..FakeServer::default()
    });
    let app = open_with(&dir, keychain, Os::Linux, server.clone());
    let window = &app.component.window;
    sign_in(window, GOOD_CODE);
    wait_until("the shell", || window.get_signed_in());
    wait_until("the first sync", || {
        !window.global::<ShellState>().get_syncing()
    });
    (dir, server, app)
}

/// Tall enough for People's whole form; elements below the window are
/// not found.
const DESKTOP_TALL: Viewport = Viewport {
    name: "desktop-tall",
    width: 1280,
    height: 2000,
};

/// Draws until `label` shows with `role`, and answers it.
fn find(app: &Live<App>, label: &str, role: AccessibleRole) -> ElementHandle {
    let mut found = None;
    wait_until(&format!("{label:?}"), || {
        app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
        found = ElementHandle::find_by_accessible_label(&app.component.window, label)
            .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0);
        found.is_some()
    });
    found.unwrap()
}

/// Draws until the text `label` shows.
fn showing(app: &Live<App>, label: &str) {
    wait_until(&format!("{label:?} shown"), || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        ElementHandle::find_by_accessible_label(&app.component.window, label)
            .any(|e| e.size().height > 0.0)
    });
}

/// The tokens sent with `method` to `path`, once there is one.
fn tokens(server: &FakeServer, method: Method, path: &str) -> Vec<String> {
    let sent = || -> Vec<String> {
        server
            .tokens
            .borrow()
            .iter()
            .filter(|(m, p, _)| *m == method && p == path)
            .map(|(_, _, token)| token.clone())
            .collect()
    };
    wait_until(&format!("{method:?} {path}"), || !sent().is_empty());
    sent()
}

fn recipes() -> Vec<(Method, String, u16, Value)> {
    let soup = record(
        RECIPE,
        "recipes",
        json!({ "name": "Tomato soup", "steps": [{ "instruction": "Simmer" }] }),
    );
    vec![
        (
            Method::Get,
            "/extensions/recipes/records/recipes".into(),
            200,
            json!([soup]),
        ),
        (
            Method::Get,
            format!("/extensions/recipes/records/recipes/{RECIPE}"),
            200,
            soup,
        ),
    ]
}

#[test]
fn recipes_opens_from_the_sidebar_lists_with_its_token_and_opens_a_recipe() {
    let (_dir, server, app) = opened("ext-views-recipes", &[community("recipes")], recipes());
    let window = &app.component.window;

    find(&app, "Recipes", AccessibleRole::Button).invoke_accessible_default_action();
    assert_eq!(
        window.global::<ShellState>().get_current(),
        "ext/recipes/recipes"
    );
    find(&app, "Tomato soup", AccessibleRole::ListItem).invoke_accessible_default_action();
    let path = format!("/extensions/recipes/records/recipes/{RECIPE}");
    assert_eq!(tokens(&server, Method::Get, &path), ["ext-token-recipes"]);
    assert!(
        tokens(&server, Method::Get, "/extensions/recipes/records/recipes")
            .iter()
            .all(|t| t == "ext-token-recipes")
    );
}

#[test]
fn people_saves_a_person_from_its_form_and_opens_them_with_its_own_token() {
    let events = format!("/calendar_events?extension_id=people&record_id={PERSON}");
    let ada = record(PERSON, "people", json!({ "name": "Ada" }));
    let (_dir, server, app) = opened(
        "ext-views-people",
        &[community("people")],
        vec![
            (
                Method::Get,
                "/extensions/people/records/people".into(),
                200,
                json!([]),
            ),
            (
                Method::Post,
                "/extensions/people/records/people".into(),
                201,
                ada.clone(),
            ),
            (
                Method::Get,
                format!("/extensions/people/records/people/{PERSON}"),
                200,
                ada,
            ),
            (Method::Get, events.clone(), 200, json!([])),
        ],
    );
    let window = &app.component.window;

    window
        .global::<ShellState>()
        .invoke_go("ext/people/people/new".into());
    find(&app, "Name", AccessibleRole::TextInput).set_accessible_value("Ada");
    find(&app, "Save", AccessibleRole::Button).invoke_accessible_default_action();

    tokens(&server, Method::Post, "/extensions/people/records/people");
    let created = server
        .log
        .borrow()
        .iter()
        .find(|(m, p, _)| *m == Method::Post && p == "/extensions/people/records/people")
        .map(|(_, _, body)| serde_json::from_str::<Value>(body).unwrap())
        .unwrap();
    assert_eq!(created["data"]["name"], "Ada");
    // The save's go opens the person.
    let path = format!("/extensions/people/records/people/{PERSON}");
    assert_eq!(tokens(&server, Method::Get, &path)[0], "ext-token-people");
    assert!(
        server
            .tokens
            .borrow()
            .iter()
            .filter(|(_, p, _)| p.starts_with("/extensions/people") || p.starts_with("/calendar"))
            .all(|(_, _, t)| t == "ext-token-people"),
        "every extension call carries its token, not the app's session"
    );
    assert!(!tokens(&server, Method::Get, &events).is_empty());
}

#[test]
fn a_palette_command_runs_in_its_extension_and_shows_its_toast() {
    let manifest = include_str!("../../../../community/word-count/manifest.json");
    let main = include_str!("../../../../community/word-count/main.js");
    let (_dir, _server, app) = opened(
        "ext-views-palette",
        &[(manifest.into(), main.into())],
        vec![],
    );
    let window = &app.component.window;
    let shell = window.global::<ShellState>();
    let palette = window.global::<PaletteState>();

    chord(window, Key::Alt, "k");
    // The command joins the palette once the extension has loaded.
    let mut row = None;
    wait_until("the command row", || {
        palette.invoke_searched("count every".into());
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        row = palette
            .get_items()
            .iter()
            .position(|r| r.label == "Count every note" && r.kind == "Do");
        row.is_some()
    });
    palette.invoke_picked(row.unwrap() as i32);
    wait_until("the toast", || shell.get_note_requests() > 0);
    assert_eq!(shell.get_note(), "0 words in 1 note");
}

#[test]
fn a_view_action_shows_its_toast_and_goes_to_its_path() {
    let (_dir, _server, app) = opened(
        "ext-views-jump",
        &[(JUMP_MANIFEST.into(), JUMP_MAIN.into())],
        vec![],
    );
    let shell = app.component.window.global::<ShellState>();

    shell.invoke_go("ext/jump/home".into());
    showing(&app, "At the start");
    find(&app, "Jump", AccessibleRole::Button).invoke_accessible_default_action();
    showing(&app, "At there");
    assert_eq!(shell.get_note(), "Jumped");
    assert_eq!(shell.get_current(), "ext/jump/home");
}

#[test]
fn renders_match_the_references() {
    let mut shots = Vec::new();
    for viewport in [DESKTOP, PHONE] {
        let (_dir, _server, app) = opened(
            &format!("ext-views-render-{}", viewport.name),
            &[community("recipes")],
            recipes(),
        );
        app.component
            .window
            .global::<ShellState>()
            .invoke_go("ext/recipes/recipes".into());
        showing(&app, "Tomato soup");
        // The view draws again for the viewport's size class; the shot is
        // taken once the frames stop changing.
        let mut last = app.render(State::Default, viewport, 1.0).unwrap();
        let mut same = 0;
        wait_until("a settled frame", || {
            let frame = app.render(State::Default, viewport, 1.0).unwrap();
            same = if frame == last { same + 1 } else { 0 };
            last = frame;
            same >= 20
        });
        shots.push((format!("extension-view-{}", viewport.name), last));
    }
    let shots: Vec<(&str, _)> = shots.iter().map(|(n, i)| (n.as_str(), i.clone())).collect();
    match_references("extension-views", &shots);
}
