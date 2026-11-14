//! The Workspace tab's members and the Account tab's passkeys and devices
//! against a fake server: the requests each control sends, what shows after,
//! and renders.

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, ConfirmState, DevicesState, MembersState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, State, Viewport};
use chrono::{Duration, Utc};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use crate::common::{FakeServer, TempDir, key, match_references, page, signed_in_with, wait_until};

const ANA: &str = "/settings/members/8c7f7af6-0abd-448f-ac20-39a65a6bb794";
const ZOE: &str = "/settings/invitations/fbb0f1a3-d833-4db8-a07d-47fb412278ac";
const BLUE_KEY: &str = "/settings/passkeys/8038e808-13ad-4df3-b626-2347d681ae6d";
const LAPTOP: &str = "/settings/devices/64525edf-3826-4996-a905-b952de1d3b62";

/// Tall enough to show the Account tab down to the account key's "Start".
const DESKTOP_TALL: Viewport = Viewport {
    name: "desktop-tall",
    width: 1280,
    height: 960,
};

/// A recorded answer, with its times moved to a fixed distance from now so
/// "added 3 d ago" reads the same on every run.
fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut answer = recorded["response"].clone();
    settle_times(&mut answer);
    answer
}

fn settle_times(value: &mut Value) {
    match value {
        Value::Array(items) => items.iter_mut().for_each(settle_times),
        Value::Object(fields) => {
            for (name, field) in fields.iter_mut() {
                let at = match name.as_str() {
                    "created_at" => Some(Utc::now() - Duration::days(3)),
                    "last_used_at" if !field.is_null() => Some(Utc::now() - Duration::hours(2)),
                    _ => None,
                };
                match at {
                    Some(at) => *field = json!(at.to_rfc3339()),
                    None if name == "expires_at" && !field.is_null() => {
                        *field = json!("2027-06-01T12:00:00Z");
                    }
                    None => settle_times(field),
                }
            }
        }
        _ => {}
    }
}

fn server(answers: Vec<(Method, &str, u16, Value)>) -> FakeServer {
    FakeServer {
        pages: Some(json!([page("n1", "page", "Garden plan", None, 0)])),
        extensions: Some(json!([])),
        answers: answers
            .into_iter()
            .map(|(m, p, s, b)| (m, p.to_string(), s, b))
            .collect::<Vec<_>>()
            .into(),
        ..FakeServer::default()
    }
}

fn opened(name: &str, server: FakeServer, route: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server);
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.component
        .window
        .global::<ShellState>()
        .invoke_go(route.into());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn find(window: &AppWindow, label: &str, role: AccessibleRole) -> Option<ElementHandle> {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0)
}

fn shown(app: &Live<App>, label: &str, role: AccessibleRole) -> ElementHandle {
    let mut found = None;
    wait_until(&format!("{role:?} {label:?}"), || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        found = find(&app.component.window, label, role);
        found.is_some()
    });
    found.unwrap()
}

/// The shown button labelled `label` whose description is `description`.
fn button(app: &Live<App>, label: &str, description: &str) -> Option<ElementHandle> {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label).find(|e| {
        e.accessible_role() == Some(AccessibleRole::Button)
            && e.accessible_description().as_deref() == Some(description)
            && e.size().height > 0.0
    })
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

fn wait_for_sent(server: &FakeServer, method: Method, path: &str, count: usize) -> Vec<Value> {
    wait_until(&format!("{method:?} {path}"), || {
        sent(server, method, path).len() >= count
    });
    sent(server, method, path)
}

/// Waits for the confirmation `title`, then answers it.
fn confirm(window: &AppWindow, asked: i32, title: &str, yes: bool) {
    let state = window.global::<ConfirmState>();
    wait_until("the question", || state.get_asked() != asked);
    assert_eq!(state.get_title(), title);
    state.invoke_answered(yes);
}

fn type_and_enter(app: &Live<App>, field: &ElementHandle, text: &str) {
    let (at, size) = (field.absolute_position(), field.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let window = app.component.window.window();
    let button = PointerEventButton::Left;
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
    aquamarine_kit_render::run_pending().unwrap();
    field.set_accessible_value(text);
    key(&app.component.window, Key::Return);
}

fn account_answers(identity: Value) -> Vec<(Method, &'static str, u16, Value)> {
    let mut renamed = recorded("settings_passkeys_update");
    renamed["name"] = json!("Yubikey");
    vec![
        (
            Method::Get,
            "/settings/passkeys",
            200,
            recorded("settings_passkeys_index"),
        ),
        (Method::Patch, BLUE_KEY, 200, renamed),
        (Method::Delete, BLUE_KEY, 204, Value::Null),
        (
            Method::Get,
            "/settings/devices",
            200,
            recorded("settings_devices_index"),
        ),
        (
            Method::Post,
            "/settings/devices",
            201,
            recorded("settings_devices_create"),
        ),
        (Method::Delete, LAPTOP, 204, Value::Null),
        (Method::Get, "/identity_key", 200, identity),
    ]
}

#[test]
fn an_owner_invites_withdraws_and_removes_but_not_themself() {
    let (_dir, server, app) = opened(
        "settings-members",
        server(vec![
            (Method::Get, "/publishing_domains", 200, json!([])),
            (
                Method::Get,
                "/settings/members",
                200,
                recorded("settings_members_index"),
            ),
            (
                Method::Post,
                "/settings/invitations",
                201,
                recorded("settings_invitations_create"),
            ),
            (Method::Delete, ZOE, 204, Value::Null),
            (Method::Delete, ANA, 204, Value::Null),
        ]),
        "settings/workspace",
    );
    let window = &app.component.window;

    let address = shown(&app, "Invite", AccessibleRole::TextInput);
    assert!(
        button(&app, "Remove", "Kim").is_none(),
        "the owner can remove themself"
    );
    type_and_enter(&app, &address, "  zoe@example.com ");
    assert_eq!(
        wait_for_sent(&server, Method::Post, "/settings/invitations", 1),
        [json!({ "email_address": "zoe@example.com" })]
    );
    wait_until("the invitation", || {
        button(&app, "Withdraw", "zoe@example.com").is_some()
    });
    assert_eq!(window.global::<MembersState>().get_email(), "");

    button(&app, "Withdraw", "zoe@example.com")
        .unwrap()
        .invoke_accessible_default_action();
    wait_for_sent(&server, Method::Delete, ZOE, 1);
    wait_until("the invitation to go", || {
        button(&app, "Withdraw", "zoe@example.com").is_none()
    });

    let asked = window.global::<ConfirmState>().get_asked();
    button(&app, "Remove", "Ana")
        .unwrap()
        .invoke_accessible_default_action();
    confirm(window, asked, "Remove Ana from Home?", true);
    wait_for_sent(&server, Method::Delete, ANA, 1);
    wait_until("Ana to go", || button(&app, "Remove", "Ana").is_none());
}

#[test]
fn a_member_sees_the_list_without_controls() {
    let mut list = recorded("settings_members_index");
    list["members"][0]["you"] = json!(false);
    list["members"][1]["you"] = json!(true);
    let (_dir, _server, app) = opened(
        "settings-members-member",
        server(vec![
            (Method::Get, "/publishing_domains", 200, json!([])),
            (Method::Get, "/settings/members", 200, list),
        ]),
        "settings/workspace",
    );
    shown(&app, "Ana (you)", AccessibleRole::Groupbox);
    assert!(button(&app, "Remove", "Bo").is_none());
    assert!(find(&app.component.window, "Invite", AccessibleRole::TextInput).is_none());
}

#[test]
fn passkeys_rename_and_remove_and_devices_get_tokens_and_sign_out() {
    let (_dir, server, app) = opened(
        "settings-account",
        server(account_answers(recorded("identity_key_show"))),
        "settings/account",
    );
    let window = &app.component.window;

    let name = shown(&app, "Passkey name", AccessibleRole::TextInput);
    type_and_enter(&app, &name, "  Yubikey ");
    assert_eq!(
        wait_for_sent(&server, Method::Patch, BLUE_KEY, 1),
        [json!({ "name": "Yubikey" })]
    );
    key(window, Key::Tab);
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(
        sent(&server, Method::Patch, BLUE_KEY).len(),
        1,
        "leaving the accepted name sent it again"
    );

    let asked = window.global::<ConfirmState>().get_asked();
    wait_until("the new name", || {
        button(&app, "Remove", "Yubikey").is_some()
    });
    button(&app, "Remove", "Yubikey")
        .unwrap()
        .invoke_accessible_default_action();
    confirm(window, asked, "Remove Yubikey?", true);
    wait_for_sent(&server, Method::Delete, BLUE_KEY, 1);
    shown(&app, "No passkeys", AccessibleRole::Groupbox);

    shown(&app, "New device token", AccessibleRole::TextInput).set_accessible_value("Raycast");
    shown(&app, "Create", AccessibleRole::Button).invoke_accessible_default_action();
    assert_eq!(
        wait_for_sent(&server, Method::Post, "/settings/devices", 1),
        [json!({ "name": "Raycast" })]
    );
    let state = window.global::<DevicesState>();
    wait_until("the token", || state.get_token() == "fake-token");
    assert_eq!(state.get_name(), "");

    assert!(
        button(&app, "Sign out", "Desktop").is_none(),
        "this device can be signed out"
    );
    let asked = window.global::<ConfirmState>().get_asked();
    button(&app, "Sign out", "Laptop")
        .unwrap()
        .invoke_accessible_default_action();
    confirm(window, asked, "Sign out Laptop?", true);
    wait_for_sent(&server, Method::Delete, LAPTOP, 1);
    wait_until("Laptop to go", || {
        button(&app, "Sign out", "Laptop").is_none()
    });
}

/// The Workspace tab's members and the Account tab with this device not
/// approved for the account key and no device key yet.
#[test]
fn renders_match_the_references() {
    let mut shots = Vec::new();
    let (_dir, _server, app) = opened(
        "settings-render-members",
        server(vec![
            (Method::Get, "/publishing_domains", 200, json!([])),
            (
                Method::Get,
                "/settings/members",
                200,
                recorded("settings_invitations_create"),
            ),
        ]),
        "settings/workspace",
    );
    shown(&app, "zoe@example.com", AccessibleRole::Groupbox);
    shots.push((
        "settings-members-desktop",
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));

    let mut waiting = recorded("identity_key_show");
    waiting["devices"][0]["approved"] = json!(false);
    waiting["devices"][0]["signing"] = json!(false);
    let (_dir, _server, app) = opened(
        "settings-render-account",
        server(account_answers(waiting)),
        "settings/account",
    );
    shown(&app, "Blue key", AccessibleRole::Groupbox);
    // The account key group starts below an 800 px window, and a row that
    // is never drawn is never made.
    wait_until("Button \"Start\"", || {
        app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
        find(&app.component.window, "Start", AccessibleRole::Button).is_some()
    });
    shots.push((
        "settings-account-desktop",
        app.render(State::Default, DESKTOP_TALL, 1.0).unwrap(),
    ));
    match_references("settings-account-references", &shots);
}
