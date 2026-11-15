//! The Extensions group of the Integrations tab against a fake server and
//! the community index: install, enable with a scoped token, disable,
//! uninstall, a held update, and renders.

use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use aquamarine_app::keychain::{Keychain, MemoryKeychain};
use aquamarine_app::storage::Files;
use aquamarine_app::{App, AppWindow, ConfirmState, SettingsNote, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{Live, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::ComponentHandle;

use crate::common::{
    FakeServer, GOOD_CODE, TempDir, match_references, open_with, page, sign_in, wait_until,
};

const INDEX: &str = "https://notes.test/extensions/index.json";
const FOLDER: &str = "https://notes.test/extensions/word-count/";
const SLOT: &str = "extension_token_a1_word-count";

/// Tall enough to show the group below Connections and Webhooks.
const DESKTOP_TALL: Viewport = Viewport {
    name: "desktop-tall",
    width: 1280,
    height: 1100,
};
const PHONE_TALL: Viewport = Viewport {
    name: "phone-tall",
    width: 390,
    height: 1500,
};

const WORD_COUNT_MANIFEST: &str = include_str!("../../../../community/word-count/manifest.json");
const WORD_COUNT_MAIN: &str = include_str!("../../../../community/word-count/main.js");

/// Word count's manifest at `version`, asking for `scopes`.
fn manifest(version: &str, scopes: &[&str]) -> String {
    let mut manifest: Value = serde_json::from_str(WORD_COUNT_MANIFEST).unwrap();
    manifest["version"] = json!(version);
    manifest["scopes"] = json!(scopes);
    manifest.to_string()
}

/// The community index with Word count's folder holding `manifest`.
fn web(index: &str, manifest: String) -> HashMap<String, String> {
    HashMap::from([
        (INDEX.to_string(), index.to_string()),
        (format!("{FOLDER}manifest.json"), manifest),
        (format!("{FOLDER}main.js"), WORD_COUNT_MAIN.to_string()),
    ])
}

/// `POST /settings/devices` for an extension token.
fn token(id: &str, scopes: &[&str]) -> Value {
    json!({
        "id": id, "kind": "extension", "name": "Word count extension", "user_agent": null,
        "ip_address": null, "last_used_at": null, "last_used_ip": null,
        "created_at": "2026-11-12T09:00:00Z", "expires_at": null, "scopes": scopes,
        "extension_id": "word-count", "public_key": null, "token_certificate": null,
        "token_signer_id": null, "current": false, "carries_keys": false,
        "collection_keys": [], "token": format!("secret-{id}"),
    })
}

fn registered(version: &str) -> Value {
    json!({
        "extension_id": "word-count", "name": "Word count", "version": version,
        "updated_at": "2026-11-12T09:00:00Z", "encrypted_collections": {},
        "collections": [], "tools": [],
    })
}

fn server(web: HashMap<String, String>, answers: Vec<(Method, &str, u16, Value)>) -> FakeServer {
    let mut answers: Vec<(Method, String, u16, Value)> = answers
        .into_iter()
        .map(|(m, p, s, b)| (m, p.to_string(), s, b))
        .collect();
    answers.push((Method::Get, "/settings/connections".into(), 200, json!([])));
    answers.push((Method::Get, "/settings/webhooks".into(), 200, json!([])));
    FakeServer {
        pages: Some(json!([page("n1", "page", "Garden plan", None, 0)])),
        answers: answers.into(),
        web,
        ..FakeServer::default()
    }
}

/// Word count `version` installed in the data folder and turned on with
/// `scopes` granted to the session "s-old".
fn installed(dir: &TempDir, version: &str, scopes: &[&str]) {
    let folder = dir.0.join("extensions/word-count");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("manifest.json"), manifest(version, scopes)).unwrap();
    std::fs::write(folder.join("main.js"), WORD_COUNT_MAIN).unwrap();
    let grants = json!({ "word-count": { "session": "s-old", "scopes": scopes } });
    Files::new(&dir.0)
        .set("extensions_enabled_a1", &grants.to_string())
        .unwrap();
}

fn opened(dir: &TempDir, server: FakeServer) -> (Rc<FakeServer>, Arc<MemoryKeychain>, Live<App>) {
    let server = Rc::new(server);
    let keychain = Arc::new(MemoryKeychain::default());
    let app = open_with(dir, keychain.clone(), Os::Linux, server.clone());
    sign_in(&app.component.window, GOOD_CODE);
    wait_until("the shell", || app.component.window.get_signed_in());
    wait_until("the first sync", || {
        !app.component.window.global::<ShellState>().get_syncing()
    });
    app.component
        .window
        .global::<ShellState>()
        .invoke_go("settings/integrations".into());
    (server, keychain, app)
}

/// Draws until the button `label` for `row` shows, and answers it.
fn button(app: &Live<App>, label: &str, row: &str) -> ElementHandle {
    let mut found = None;
    wait_until(&format!("{label:?} for {row:?}"), || {
        app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
        found = ElementHandle::find_by_accessible_label(&app.component.window, label).find(|e| {
            e.accessible_role() == Some(AccessibleRole::Button)
                && e.accessible_description().as_deref() == Some(row)
                && e.size().height > 0.0
        });
        found.is_some()
    });
    found.unwrap()
}

fn shows(app: &Live<App>, label: &str) -> bool {
    app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .any(|e| e.size().height > 0.0)
}

/// The bodies sent with `method` to `path`, once there are `count`.
fn sent(server: &FakeServer, method: Method, path: &str, count: usize) -> Vec<Value> {
    let bodies = || -> Vec<Value> {
        server
            .log
            .borrow()
            .iter()
            .filter(|(m, p, _)| *m == method && p == path)
            .map(|(_, _, body)| serde_json::from_str(body).unwrap_or(Value::Null))
            .collect()
    };
    wait_until(&format!("{method:?} {path}"), || bodies().len() >= count);
    bodies()
}

/// Waits for the confirmation `title` and confirms it; answers its body.
fn confirm(window: &AppWindow, title: &str) -> String {
    let state = window.global::<ConfirmState>();
    wait_until(title, || state.get_title() == title);
    let body = state.get_body().to_string();
    state.invoke_answered(true);
    body
}

#[test]
fn installs_from_the_index_enables_with_a_scoped_token_then_disables_and_uninstalls() {
    let dir = TempDir::new("settings-extensions-lifecycle");
    let index = include_str!("../../../../community/index.json");
    let (server, keychain, app) = opened(
        &dir,
        server(
            web(index, WORD_COUNT_MANIFEST.into()),
            vec![
                (
                    Method::Put,
                    "/extensions/word-count",
                    200,
                    registered("2.0.0"),
                ),
                (
                    Method::Post,
                    "/settings/devices",
                    201,
                    token("s-new", &["read:notes"]),
                ),
                (Method::Delete, "/settings/devices/s-new", 204, Value::Null),
                (Method::Delete, "/extensions/word-count", 204, Value::Null),
                // Disable already unregistered it.
                (
                    Method::Delete,
                    "/extensions/word-count",
                    404,
                    json!({ "error": "not found" }),
                ),
            ],
        ),
    );
    let window = &app.component.window;
    assert!(
        shows(&app, "None installed"),
        "nothing is installed at first"
    );

    button(&app, "Install", "Word count 2.0.0").invoke_accessible_default_action();
    button(&app, "Enable", "Word count 2.0.0");
    let folder = dir.0.join("extensions/word-count");
    assert!(folder.join("manifest.json").exists() && folder.join("main.js").exists());
    assert!(
        server
            .log
            .borrow()
            .iter()
            .all(|(m, p, _)| !(*m == Method::Put && p.starts_with("/extensions"))),
        "installing only saves it on this device"
    );

    button(&app, "Enable", "Word count 2.0.0").invoke_accessible_default_action();
    assert_eq!(
        confirm(window, "Enable Word count?"),
        "It asks to: read:notes. It gets a token with only these scopes."
    );
    assert_eq!(
        sent(&server, Method::Put, "/extensions/word-count", 1)[0]["version"],
        "2.0.0"
    );
    assert_eq!(
        sent(&server, Method::Post, "/settings/devices", 1),
        [json!({
            "name": "Word count extension", "scopes": ["read:notes"],
            "kind": "extension", "extension_id": "word-count",
        })]
    );
    button(&app, "Disable", "Word count 2.0.0");
    assert_eq!(keychain.get(SLOT).unwrap().as_deref(), Some("secret-s-new"));

    button(&app, "Disable", "Word count 2.0.0").invoke_accessible_default_action();
    sent(&server, Method::Delete, "/settings/devices/s-new", 1);
    sent(&server, Method::Delete, "/extensions/word-count", 1);
    button(&app, "Enable", "Word count 2.0.0");
    assert_eq!(keychain.get(SLOT).unwrap(), None, "the token is dropped");

    Files::new(&dir.0)
        .set("ext_settings_a1_word-count", r#"{"lastTotal":3}"#)
        .unwrap();
    let uninstall = ElementHandle::find_by_accessible_label(window, "Uninstall")
        .find(|e| e.size().height > 0.0)
        .expect("an Uninstall button");
    uninstall.invoke_accessible_default_action();
    assert_eq!(
        confirm(window, "Uninstall Word count?"),
        "Its token is revoked and its settings on this device are removed."
    );
    button(&app, "Install", "Word count 2.0.0");
    sent(&server, Method::Delete, "/extensions/word-count", 2);
    assert!(shows(&app, "None installed"));
    assert!(!folder.exists());
    assert_eq!(Files::new(&dir.0).get("ext_settings_a1_word-count"), None);
}

#[test]
fn an_update_asking_for_more_is_held_until_access_is_allowed() {
    let dir = TempDir::new("settings-extensions-update");
    installed(&dir, "1.0.0", &["read:notes"]);
    let index = json!([
        { "id": "word-count", "name": "Word count", "version": "2.0.0", "url": "word-count/" },
        { "id": "impostor", "name": "Impostor", "version": "1.0.0", "url": "word-count/" },
    ]);
    let (server, keychain, app) = opened(
        &dir,
        server(
            web(
                &index.to_string(),
                manifest("2.0.0", &["read:notes", "write:tasks"]),
            ),
            vec![
                (
                    Method::Put,
                    "/extensions/word-count",
                    200,
                    registered("2.0.0"),
                ),
                (Method::Delete, "/settings/devices/s-old", 204, Value::Null),
                (
                    Method::Post,
                    "/settings/devices",
                    201,
                    token("s-new", &["read:notes", "write:tasks"]),
                ),
            ],
        ),
    );
    let window = &app.component.window;

    button(&app, "Install", "Impostor 1.0.0").invoke_accessible_default_action();
    let note = window.global::<SettingsNote>();
    wait_until("the refusal", || note.get_requests() > 0);
    assert_eq!(
        note.get_message(),
        "The index entry impostor holds the extension word-count."
    );

    button(&app, "Update to 2.0.0", "Word count 1.0.0").invoke_accessible_default_action();
    button(&app, "Allow access", "Word count 2.0.0");
    assert!(shows(&app, "This version also asks to: write:tasks."));

    button(&app, "Allow access", "Word count 2.0.0").invoke_accessible_default_action();
    assert_eq!(
        confirm(window, "Enable Word count?"),
        "It asks to: read:notes, write:tasks. It gets a token with only these scopes."
    );
    sent(&server, Method::Delete, "/settings/devices/s-old", 1);
    assert_eq!(
        sent(&server, Method::Post, "/settings/devices", 1)[0]["scopes"],
        json!(["read:notes", "write:tasks"])
    );
    button(&app, "Disable", "Word count 2.0.0");
    assert_eq!(keychain.get(SLOT).unwrap().as_deref(), Some("secret-s-new"));
}

#[test]
fn an_update_within_the_granted_scopes_registers_the_new_version() {
    let dir = TempDir::new("settings-extensions-update-covered");
    installed(&dir, "1.0.0", &["read:notes"]);
    let index = json!([
        { "id": "word-count", "name": "Word count", "version": "2.0.0", "url": "word-count/" },
    ]);
    let (server, _keychain, app) = opened(
        &dir,
        server(
            web(&index.to_string(), manifest("2.0.0", &["read:notes"])),
            vec![(
                Method::Put,
                "/extensions/word-count",
                200,
                registered("2.0.0"),
            )],
        ),
    );

    button(&app, "Update to 2.0.0", "Word count 1.0.0").invoke_accessible_default_action();
    let sent = sent(&server, Method::Put, "/extensions/word-count", 1);
    assert_eq!(sent[0]["version"], "2.0.0");
    assert_eq!(sent[0]["name"], "Word count");
    button(&app, "Disable", "Word count 2.0.0");
}

#[test]
fn renders_match_the_references() {
    let index = include_str!("../../../../community/index.json");
    let mut shots = Vec::new();
    for viewport in [DESKTOP_TALL, PHONE_TALL] {
        let dir = TempDir::new(&format!("settings-extensions-render-{}", viewport.name));
        installed(&dir, "1.0.0", &["read:notes"]);
        let (_server, _keychain, app) =
            opened(&dir, server(web(index, WORD_COUNT_MANIFEST.into()), vec![]));
        button(&app, "Install", "Recipes 2.0.0");
        button(&app, "Update to 2.0.0", "Word count 1.0.0");
        shots.push((
            format!("settings-extensions-{}", viewport.name),
            app.render(State::Default, viewport, 1.0).unwrap(),
        ));
    }
    let shots: Vec<(&str, image::RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("settings-extensions-references", &shots);
}
