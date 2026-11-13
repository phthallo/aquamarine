//! The account key group of Settings' Account tab against a fake server
//! holding a key: approving another device, a wrong recovery code, and
//! renders.

mod common;

use std::rc::Rc;
use std::sync::Arc;

use aquamarine_app::keychain::{Keychain, MemoryKeychain};
use aquamarine_app::{App, ConfirmState, SettingsNote, ShellState};
use aquamarine_core::keys::{identity_grant, new_key};
use aquamarine_core::store::Method;
use aquamarine_core::{IdentityKey, crypto, messages, trust};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use chrono::{Duration, Utc};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::ComponentHandle;

use common::{
    FakeServer, GOOD_CODE, TempDir, match_references, open_with, page, sign_in, wait_until,
};

/// The same key pair on every run, so the pairing codes in the renders do
/// not change. Test keys only.
fn seeded(letter: char) -> (String, Vec<u8>, String) {
    let seed: String = std::iter::repeat_n(letter, 32).collect();
    let (secret, _) = crypto::recovery_keys(&seed).unwrap();
    (
        seed,
        crypto::pkcs8(&secret).to_vec(),
        crypto::public_key_of(&secret),
    )
}

struct Account {
    key: IdentityKey,
    /// This device's key, as the keychain holds it.
    device: Vec<u8>,
    device_public_key: String,
    phone_public_key: String,
    grant: Value,
}

fn account() -> Account {
    let secret = |letter| crypto::recovery_keys(&seeded(letter).0).unwrap().0;
    let (encryption, signing) = (secret('E'), secret('S'));
    let mut key = new_key("me", 1, &encryption, &signing, seeded('R').2);
    key.id = "me-v1".into();
    key.recovery_check = Some("check".into());
    let (_, device, device_public_key) = seeded('D');
    let grant = identity_grant(
        &key,
        &encryption,
        Some(&signing),
        &signing,
        &device_public_key,
        Some("s-desktop"),
    )
    .unwrap();
    Account {
        key,
        device,
        device_public_key,
        phone_public_key: seeded('P').2,
        grant: json!(grant),
    }
}

fn device(id: &str, name: &str, public_key: &str, current: bool, grant: Option<&Value>) -> Value {
    json!({
        "id": id, "kind": "device", "name": name, "user_agent": null,
        "public_key": public_key, "created_at": "2026-11-12T09:00:00Z",
        "last_used_at": null, "current": current, "approved": grant.is_some(),
        "signing": grant.is_some_and(|g| !g["wrapped_signing_key"].is_null()),
        "certificate": grant.map(|g| g["certificate"].clone()),
    })
}

/// The device's session, as the Devices group lists it. Made three days ago
/// whenever the test runs, so the render's "added 3 d ago" stays put.
fn session(id: &str, name: &str, current: bool) -> Value {
    let created = (Utc::now() - Duration::days(3)).to_rfc3339();
    json!({
        "id": id, "kind": "device", "name": name, "user_agent": null,
        "ip_address": null, "last_used_at": null, "last_used_ip": null,
        "created_at": created, "expires_at": null, "scopes": null,
        "extension_id": null, "public_key": null, "token_certificate": null,
        "token_signer_id": null, "current": current, "carries_keys": false,
        "collection_keys": [],
    })
}

/// The server's answers for this device, approved or not.
fn server(account: &Account, approved: bool) -> FakeServer {
    let grant = approved.then_some(&account.grant);
    let identity = json!({
        "identity_id": "me",
        "keys": [account.key],
        "grant": grant,
        "recovery_grant": null,
        "devices": [
            device("s-desktop", "Framework", &account.device_public_key, true, grant),
            device("s-phone", "Pixel", &account.phone_public_key, false, None),
        ],
        "members": [],
        "collection_keys": [],
    });
    let collections = json!({
        "public_key": account.device_public_key,
        "identity_key_id": account.key.id,
        "keys": [], "holders": [], "people": [], "member_tokens": [],
        "collections_to_rekey": [],
    });
    let answers = vec![
        (
            Method::Get,
            "/collection_keys".to_string(),
            200,
            collections,
        ),
        (Method::Get, "/identity_key".to_string(), 200, identity),
        (
            Method::Get,
            "/settings/devices".to_string(),
            200,
            json!([
                session("s-desktop", "Framework", true),
                session("s-phone", "Pixel", false),
            ]),
        ),
        (
            Method::Get,
            "/settings/passkeys".to_string(),
            200,
            json!([]),
        ),
        (
            Method::Post,
            "/identity_key/grants".to_string(),
            201,
            json!([]),
        ),
    ];
    FakeServer {
        pages: Some(json!([page("n1", "page", "Garden plan", None, 0)])),
        extensions: Some(json!([])),
        answers: answers.into(),
        ..FakeServer::default()
    }
}

/// Signed in on a desktop that holds the device key and, when `approved`,
/// trusts the account key, with the Account tab open.
fn opened(name: &str, account: &Account, approved: bool) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server(account, approved));
    let keychain = MemoryKeychain::default();
    keychain
        .set_secret("collection_device_key", &account.device)
        .unwrap();
    if approved {
        let pin = serde_json::to_vec(&trust::Pin::of(&account.key)).unwrap();
        keychain.set_secret("identity_pin_me", &pin).unwrap();
    }
    let app = open_with(&dir, Arc::new(keychain), Os::Linux, server.clone());
    sign_in(&app.component.window, GOOD_CODE);
    wait_until("the shell", || app.component.window.get_signed_in());
    wait_until("the first sync", || {
        !app.component.window.global::<ShellState>().get_syncing()
    });
    app.component
        .window
        .global::<ShellState>()
        .invoke_go("settings/account".into());
    (dir, server, app)
}

/// Tall enough that the Account key group, below Passkeys and Devices, is
/// on screen without scrolling; its dialogs do not open from off screen.
const TALL: Viewport = Viewport {
    name: "tall",
    width: 1280,
    height: 1600,
};

/// Draws until `label` with `role` shows, and answers it.
fn shown(app: &Live<App>, label: &str, role: AccessibleRole) -> ElementHandle {
    let mut found = None;
    wait_until(&format!("{role:?} {label:?}"), || {
        app.render(State::Default, TALL, 1.0).unwrap();
        found = ElementHandle::find_by_accessible_label(&app.component.window, label)
            .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0);
        found.is_some()
    });
    found.unwrap()
}

fn sent(server: &FakeServer, method: Method, path: &str) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == method && p == path)
        .map(|(_, _, body)| serde_json::from_str(body).unwrap_or(Value::Null))
        .collect()
}

#[test]
fn approving_a_device_asks_with_its_pairing_code_and_sends_a_certified_grant() {
    let account = account();
    let (_dir, server, app) = opened("account-key-approve", &account, true);
    let window = &app.component.window;
    shown(&app, "Approve to read and write", AccessibleRole::Button);
    let approve = ElementHandle::find_by_accessible_label(window, "Approve to read and write")
        .find(|e| e.accessible_description().as_deref() == Some("Pixel"))
        .expect("an approve button for the phone");

    let confirm = window.global::<ConfirmState>();
    let asked = confirm.get_asked();
    approve.invoke_accessible_default_action();
    wait_until("the question", || confirm.get_asked() != asked);
    assert_eq!(confirm.get_title(), "Approve a device?");
    let code = trust::pairing_code(&account.key.signing_public_key, &account.phone_public_key);
    assert!(confirm.get_body().contains(code.as_str()));
    confirm.invoke_answered(true);

    let path = "/identity_key/grants";
    wait_until("the grant", || {
        !sent(&server, Method::Post, path).is_empty()
    });
    let grant = &sent(&server, Method::Post, path)[0]["grants"][0];
    assert_eq!(grant["session_id"], "s-phone");
    assert!(
        grant["wrapped_signing_key"].is_null(),
        "read and write only"
    );
    let message = messages::device("me", 1, "s-phone", &account.phone_public_key, false);
    assert!(crypto::verify(
        &account.key.signing_public_key,
        grant["certificate"].as_str().unwrap(),
        &message
    ));
}

#[test]
fn a_wrong_recovery_code_says_so_and_approves_nothing() {
    let account = account();
    let (_dir, server, app) = opened("account-key-recover", &account, false);
    shown(&app, "Enter recovery code", AccessibleRole::Button).invoke_accessible_default_action();
    shown(&app, "Recovery code", AccessibleRole::TextInput)
        .set_accessible_value(crypto::recovery_code().as_str());
    shown(&app, "Recover", AccessibleRole::Button).invoke_accessible_default_action();

    let note = app.component.window.global::<SettingsNote>();
    wait_until("the error", || {
        note.get_message().contains("does not match")
    });
    assert!(sent(&server, Method::Post, "/identity_key/grants").is_empty());
    shown(&app, "Check again", AccessibleRole::Button);
}

#[test]
fn renders_match_the_references() {
    let account = account();
    let (_dir, _server, app) = opened("render-account-key", &account, true);
    shown(&app, "Approve to read and write", AccessibleRole::Button);
    let shots = [
        (
            "settings-account-key-desktop",
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ),
        (
            "settings-account-key-phone",
            app.render(State::Default, PHONE, 1.0).unwrap(),
        ),
    ];
    match_references("settings-account-key-references", &shots);
}
