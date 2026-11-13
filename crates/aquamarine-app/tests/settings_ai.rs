//! The AI settings tab and the Ask tab's key row against a fake server:
//! "Use AI" off reaches the AI bar, a model is added and edited without
//! resending its key, a header server is added and connected, signing in
//! reads the servers again once the window is back, the Ask key
//! is saved and removed, a conversation is deleted after asking, and
//! renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{AiBarState, App, AppWindow, ConfirmState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State, Viewport};
use chrono::{Local, SecondsFormat, TimeZone};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::ComponentHandle;
use slint::platform::WindowEvent;

use common::{FakeServer, TempDir, match_references, signed_in_with, wait_until};

const PROVIDER: &str = "9cab6c06-8ffc-4209-8707-e30032135fde";
const SERVER: &str = "212540ad-7e37-4cc1-bbb8-80e04a7c23a6";
const CONVERSATION: &str = "5aab2e3f-1407-4a20-8056-94e7f5d21b5b";

/// Tall enough to show the whole AI tab.
const DESKTOP_TALL: Viewport = Viewport {
    name: "desktop-tall",
    width: 1280,
    height: 2600,
};
const PHONE_TALL: Viewport = Viewport {
    name: "phone-tall",
    width: 390,
    height: 4200,
};

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

/// The recorded conversation, started at 09:11 local time so its hint
/// reads the same in any time zone.
fn conversations() -> Value {
    let mut list = recorded("ai_runs_index");
    let started = Local
        .with_ymd_and_hms(2026, 11, 12, 9, 11, 0)
        .single()
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    list[0]["created_at"] = json!(started);
    list
}

/// The recorded AI settings, conversations and Ask settings, after
/// `answers`.
fn opened(
    name: &str,
    answers: Vec<(Method, String, u16, Value)>,
) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let mut all = answers;
    all.extend([
        (
            Method::Get,
            "/ai/settings".into(),
            200,
            recorded("ai_settings_show"),
        ),
        (Method::Get, "/ai/runs".into(), 200, conversations()),
        (
            Method::Get,
            "/settings/ask".into(),
            200,
            recorded("settings_ask_show"),
        ),
    ]);
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        answers: all.into(),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

/// Opens `route` and waits for the AI tab's history or the Ask key row.
fn go(app: &Live<App>, route: &str, ready: &str) {
    app.component
        .window
        .global::<ShellState>()
        .invoke_go(route.into());
    wait_until(ready, || shown(app, ready));
}

/// Drawn tall, as rows below the window's height are not in the tree.
fn shown(app: &Live<App>, label: &str) -> bool {
    app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .any(|e| e.size().height > 0.0)
}

/// The `n`th element labelled `label` with `role`, in tree order.
fn nth(window: &AppWindow, label: &str, role: AccessibleRole, n: usize) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .filter(|e| e.accessible_role() == Some(role) && e.size().height > 0.0)
        .nth(n)
        .unwrap_or_else(|| panic!("no {role:?} {label:?} #{n}"))
}

fn type_into(window: &AppWindow, label: &str, n: usize, text: &str) {
    nth(window, label, AccessibleRole::TextInput, n).set_accessible_value(text);
}

fn button(app: &Live<App>, label: &str) {
    nth(&app.component.window, label, AccessibleRole::Button, 0).invoke_accessible_default_action();
    app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
}

/// Opens the drop-down labelled `select` and picks `option`.
fn choose(app: &Live<App>, select: &str, option: &str) {
    let window = &app.component.window;
    nth(window, select, AccessibleRole::Combobox, 0).invoke_accessible_expand_action();
    app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(window, option)
        .find(|e| e.accessible_role() == Some(AccessibleRole::ListItem) && e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no {option:?} in {select:?}"))
        .invoke_accessible_default_action();
    app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
}

fn calls(server: &FakeServer, method: Method, path: &str) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == method && p == path)
        .map(|(_, _, body)| serde_json::from_str(body).unwrap_or(Value::Null))
        .collect()
}

fn wait_for_call(server: &FakeServer, method: Method, path: &str, count: usize) -> Vec<Value> {
    wait_until(&format!("{method:?} {path}"), || {
        calls(server, method, path).len() >= count
    });
    calls(server, method, path)
}

#[test]
fn turning_use_ai_off_saves_it_and_the_ai_bar_then_stays_shut() {
    let mut off = recorded("ai_settings_show");
    off["ai_enabled"] = json!(false);
    let (_dir, server, app) = opened(
        "settings-ai-off",
        vec![(Method::Patch, "/ai/settings".into(), 200, off)],
    );
    go(&app, "settings/ai", "Plan my garden week");

    nth(&app.component.window, "Use AI", AccessibleRole::Switch, 0)
        .invoke_accessible_default_action();
    let sent = wait_for_call(&server, Method::Patch, "/ai/settings", 1);
    assert_eq!(sent, [json!({ "ai_enabled": false })]);

    app.component
        .window
        .global::<AiBarState>()
        .invoke_open("settings/ai".into(), "".into());
    assert!(!shown(&app, "Ask AI"));
}

#[test]
fn a_model_is_added_and_editing_one_keeps_its_key_when_left_blank() {
    let mut added = recorded("ai_providers_create");
    added["id"] = json!("5f0e4c1a-2b7d-4e8f-9a61-0c3d2e1f4a5b");
    let provider = format!("/ai/providers/{PROVIDER}");
    let (_dir, server, app) = opened(
        "settings-ai-models",
        vec![
            (Method::Post, "/ai/providers".into(), 201, added),
            (
                Method::Patch,
                provider.clone(),
                200,
                recorded("ai_providers_update"),
            ),
        ],
    );
    go(&app, "settings/ai", "Plan my garden week");
    let window = &app.component.window;

    choose(&app, "API", "OpenAI-compatible");
    type_into(window, "Name", 0, " Local ");
    type_into(window, "Model", 0, "llama3");
    type_into(window, "Base URL", 0, "http://127.0.0.1:9/v1");
    type_into(window, "API key", 0, " sk-local ");
    button(&app, "Add model");
    let sent = wait_for_call(&server, Method::Post, "/ai/providers", 1);
    assert_eq!(
        sent,
        [json!({
            "kind": "openai",
            "name": "Local",
            "base_url": "http://127.0.0.1:9/v1",
            "model": "llama3",
            "api_key": "sk-local",
        })]
    );

    button(&app, "Edit");
    type_into(window, "Model", 0, "claude-opus-4-1");
    button(&app, "Save changes");
    let sent = wait_for_call(&server, Method::Patch, &provider, 1);
    assert_eq!(
        sent,
        [json!({
            "kind": "anthropic",
            "name": "Claude",
            "base_url": "",
            "model": "claude-opus-4-1",
        })]
    );
}

#[test]
fn adding_a_header_server_sends_its_header_and_connects_to_it() {
    let refresh = format!("/ai/servers/{SERVER}/refresh");
    let (_dir, server, app) = opened(
        "settings-ai-server",
        vec![
            (
                Method::Post,
                "/ai/servers".into(),
                201,
                recorded("ai_servers_create"),
            ),
            (
                Method::Post,
                refresh.clone(),
                422,
                recorded("ai_servers_refresh"),
            ),
        ],
    );
    go(&app, "settings/ai", "Plan my garden week");
    let window = &app.component.window;

    type_into(window, "Server name", 0, "Local tools");
    type_into(window, "Server URL", 0, "http://127.0.0.1:9/mcp");
    choose(&app, "Sign-in", "Header or token");
    type_into(window, "Header name", 0, "X-Key");
    type_into(window, "Header value", 0, "fake");
    button(&app, "Add server");

    let sent = wait_for_call(&server, Method::Post, "/ai/servers", 1);
    assert_eq!(
        sent,
        [json!({
            "name": "Local tools",
            "url": "http://127.0.0.1:9/mcp",
            "auth_kind": "header",
            "header_name": "X-Key",
            "header_value": "fake",
        })]
    );
    wait_for_call(&server, Method::Post, &refresh, 1);
    assert!(
        calls(
            &server,
            Method::Post,
            &format!("/ai/servers/{SERVER}/sign_in")
        )
        .is_empty()
    );
}

#[test]
fn signing_in_to_a_server_opens_the_browser_and_reads_the_servers_once_back() {
    let sign_in = "/ai/servers/dfce5f6a-07a4-454c-aaa3-4bc5df963195/sign_in";
    let (_dir, server, app) = opened(
        "settings-ai-sign-in",
        vec![(
            Method::Post,
            sign_in.into(),
            200,
            recorded("ai_servers_sign_in"),
        )],
    );
    go(&app, "settings/ai", "Plan my garden week");
    let window = app.component.window.window();

    button(&app, "Sign in");
    wait_until("the browser", || server.opened.borrow().len() == 1);
    assert_eq!(
        server.opened.borrow()[0],
        "http://127.0.0.1:3998/integrations/mcp/start?token=fake"
    );

    let reads = || calls(&server, Method::Get, "/ai/settings").len();
    window.dispatch_event(WindowEvent::WindowActiveChanged(false));
    window.dispatch_event(WindowEvent::WindowActiveChanged(true));
    wait_until("the servers read again", || reads() == 2);
    window.dispatch_event(WindowEvent::WindowActiveChanged(false));
    window.dispatch_event(WindowEvent::WindowActiveChanged(true));
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(reads(), 2, "a later return read the servers again");
}

#[test]
fn the_ask_key_is_saved_trimmed_and_removed_without_asking() {
    let mut removed = recorded("settings_ask_update");
    removed["key_set"] = json!(false);
    removed["key_hint"] = Value::Null;
    let (_dir, server, app) = opened(
        "settings-ask-key",
        vec![
            (
                Method::Patch,
                "/settings/ask".into(),
                200,
                recorded("settings_ask_update"),
            ),
            (Method::Patch, "/settings/ask".into(), 200, removed),
        ],
    );
    go(&app, "settings/ask", "Anthropic API key");
    let window = &app.component.window;
    wait_until("the saved key", || shown(&app, "Remove"));
    let asked = window.global::<ConfirmState>().get_asked();

    type_into(window, "Anthropic API key", 0, "  sk-ant-new  ");
    button(&app, "Save");
    wait_for_call(&server, Method::Patch, "/settings/ask", 1);
    button(&app, "Remove");
    let sent = wait_for_call(&server, Method::Patch, "/settings/ask", 2);

    assert_eq!(
        sent,
        [
            json!({ "ai_api_key": "sk-ant-new" }),
            json!({ "clear_key": true })
        ]
    );
    assert_eq!(window.global::<ConfirmState>().get_asked(), asked);
}

#[test]
fn a_conversation_is_deleted_only_once_confirmed() {
    let run = format!("/ai/runs/{CONVERSATION}");
    let (_dir, server, app) = opened(
        "settings-ai-history",
        vec![(Method::Delete, run.clone(), 200, json!({}))],
    );
    go(&app, "settings/ai", "Plan my garden week");
    let confirm = app.component.window.global::<ConfirmState>();

    let window = &app.component.window;
    let row = nth(window, "Delete", AccessibleRole::Button, 0).absolute_position();

    let asked = confirm.get_asked();
    button(&app, "Delete");
    wait_until("the question", || confirm.get_asked() != asked);
    assert_eq!(confirm.get_title(), "Delete this conversation?");
    button(&app, "Cancel");
    assert!(calls(&server, Method::Delete, &run).is_empty());

    let asked = confirm.get_asked();
    button(&app, "Delete");
    wait_until("the question", || confirm.get_asked() != asked);
    ElementHandle::find_by_accessible_label(window, "Delete")
        .find(|e| {
            e.accessible_role() == Some(AccessibleRole::Button)
                && e.size().height > 0.0
                && e.absolute_position() != row
        })
        .expect("the dialog's Delete")
        .invoke_accessible_default_action();
    wait_for_call(&server, Method::Delete, &run, 1);
    wait_until("the row gone", || !shown(&app, "Plan my garden week"));
}

/// The whole AI tab with a conversation open, and the Ask tab's key row.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened(
        "settings-ai-render",
        vec![(
            Method::Get,
            format!("/ai/runs/{CONVERSATION}/conversation"),
            200,
            recorded("ai_runs_conversation"),
        )],
    );
    go(&app, "settings/ai", "Plan my garden week");
    button(&app, "Show");
    wait_until("the runs", || shown(&app, "Hide"));
    let ai_desktop = app.render(State::Default, DESKTOP_TALL, 1.0).unwrap();
    let ai_phone = app.render(State::Default, PHONE_TALL, 1.0).unwrap();

    go(&app, "settings/ask", "Anthropic API key");
    wait_until("the saved key", || shown(&app, "Remove"));
    let ask_desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
    let ask_phone = app.render(State::Default, PHONE, 1.0).unwrap();

    match_references(
        "settings-ai-references",
        &[
            ("settings-ai-desktop", ai_desktop),
            ("settings-ai-phone", ai_phone),
            ("settings-ask-key-desktop", ask_desktop),
            ("settings-ask-key-phone", ask_phone),
        ],
    );
}
