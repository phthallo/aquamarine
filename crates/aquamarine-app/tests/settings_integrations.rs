//! The Tags and Integrations tabs of Settings against a fake server: the
//! writes each control sends, connecting through the browser, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, ConfirmState, SettingsNote, ShellState, WebhooksState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{FakeServer, TempDir, key, match_references, page, signed_in_with, wait_until};

const GARDEN: &str = "/settings/tags/7fe0f739-e85c-49c7-b4a2-2ae91e0c9464";
const FRIENDS: &str = "/settings/tags/0e1de0b6-66b9-4a36-b998-81c74b8f81de";
const PRIVATE: &str = "/settings/tags/26d74586-2ceb-406c-87a7-e33e88ae44d5";
const WEBHOOK: &str = "/settings/webhooks/95e50c73-b2b0-44da-8e58-e8bb94dddfb7";

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

/// The recorded providers, with Todoist set up on the server and, when
/// `connected`, connected to the team "Home".
fn providers(connected: bool) -> Value {
    let mut list = recorded("settings_connections_index");
    let todoist = &mut list[2];
    todoist["configured"] = json!(true);
    todoist["connection"] = if connected {
        json!({
            "status": "connected", "connected": true, "team_name": "Home",
            "last_synced_at": null, "last_error": null, "settings": { "push_tasks": true },
        })
    } else {
        Value::Null
    };
    list
}

fn server(answers: Vec<(Method, &str, u16, Value)>) -> FakeServer {
    FakeServer {
        pages: Some(json!([page("n1", "page", "Garden plan", None, 0)])),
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

/// The shown element labelled `label` with `role`.
fn find(window: &AppWindow, label: &str, role: AccessibleRole) -> Option<ElementHandle> {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0)
}

/// Draws until `label` with `role` shows, and answers it.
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
fn button(app: &Live<App>, label: &str, description: &str) -> ElementHandle {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .find(|e| {
            e.accessible_role() == Some(AccessibleRole::Button)
                && e.accessible_description().as_deref() == Some(description)
                && e.size().height > 0.0
        })
        .unwrap_or_else(|| panic!("no {label:?} button for {description:?}"))
}

/// The bodies sent with `method` to `path`.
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

#[test]
fn tag_changes_are_sent_and_a_refused_rename_keeps_the_typed_name() {
    let (_dir, server, app) = opened(
        "settings-tags",
        FakeServer {
            tags: Some(recorded("settings_tags_index")),
            ..server(vec![
                (
                    Method::Patch,
                    FRIENDS,
                    422,
                    json!({ "error": "Name has already been taken" }),
                ),
                (Method::Delete, PRIVATE, 204, Value::Null),
            ])
        },
        "settings/tags",
    );
    let window = &app.component.window;

    let garden = shown(&app, "Name of #garden", AccessibleRole::TextInput);
    type_and_enter(&app, &garden, "  plants ");
    assert_eq!(
        wait_for_sent(&server, Method::Patch, GARDEN, 1),
        [json!({ "name": "plants" })]
    );
    let plants = shown(&app, "Name of #plants", AccessibleRole::TextInput);
    key(window, Key::Tab);
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(
        sent(&server, Method::Patch, GARDEN).len(),
        1,
        "leaving the accepted name sent it again"
    );
    assert_eq!(plants.accessible_value().as_deref(), Some("plants"));

    let colours = shown(&app, "Colour of #plants", AccessibleRole::RadioGroup);
    colours
        .query_descendants()
        .match_predicate(|e| e.accessible_label().as_deref() == Some("Rose"))
        .find_first()
        .expect("a Rose swatch")
        .invoke_accessible_default_action();
    assert_eq!(
        wait_for_sent(&server, Method::Patch, GARDEN, 2)[1],
        json!({ "color": "rose" })
    );

    let friends = shown(&app, "Name of #friends", AccessibleRole::TextInput);
    type_and_enter(&app, &friends, "work");
    wait_for_sent(&server, Method::Patch, FRIENDS, 1);
    wait_until("the error note", || {
        window.global::<SettingsNote>().get_message() == "Name has already been taken"
    });
    let friends = shown(&app, "Name of #friends", AccessibleRole::TextInput);
    assert_eq!(friends.accessible_value().as_deref(), Some("work"));

    let asked = window.global::<ConfirmState>().get_asked();
    button(&app, "Delete", "Delete #private").invoke_accessible_default_action();
    confirm(window, asked, "Delete #private from 1 item?", true);
    wait_for_sent(&server, Method::Delete, PRIVATE, 1);
    wait_until("the row to go", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        find(window, "Name of #private", AccessibleRole::TextInput).is_none()
    });
}

#[test]
fn a_new_webhook_shows_its_secret_then_toggles_and_is_removed() {
    let created = recorded("settings_webhooks_create");
    let mut disabled = created.clone();
    disabled.as_object_mut().unwrap().remove("secret");
    disabled["enabled"] = json!(false);
    let (_dir, server, app) = opened(
        "settings-webhooks",
        server(vec![
            (Method::Get, "/settings/connections", 200, providers(false)),
            (Method::Get, "/settings/webhooks", 200, json!([])),
            (Method::Post, "/settings/webhooks", 201, created),
            (Method::Patch, WEBHOOK, 200, disabled),
            (Method::Delete, WEBHOOK, 204, Value::Null),
        ]),
        "settings/integrations",
    );
    let window = &app.component.window;

    let address = shown(&app, "New webhook", AccessibleRole::TextInput);
    address.set_accessible_value("https://hooks.example.com/aq");
    for event in [
        "task.updated",
        "task.completed",
        "routine_run.finished",
        "focus_session.finished",
    ] {
        shown(&app, event, AccessibleRole::Checkbox).invoke_accessible_default_action();
    }
    shown(&app, "Add webhook", AccessibleRole::Button).invoke_accessible_default_action();
    assert_eq!(
        wait_for_sent(&server, Method::Post, "/settings/webhooks", 1),
        [json!({
            "url": "https://hooks.example.com/aq",
            "events": ["task.created", "page.updated"],
        })]
    );
    let state = window.global::<WebhooksState>();
    wait_until("the secret", || state.get_secret() == "fake-secret");
    assert_eq!(state.get_address(), "", "the address was not cleared");

    button(&app, "Disable", "https://hooks.example.com/aq").invoke_accessible_default_action();
    assert_eq!(
        wait_for_sent(&server, Method::Patch, WEBHOOK, 1),
        [json!({ "enabled": false })]
    );
    shown(&app, "Enable", AccessibleRole::Button);

    let asked = window.global::<ConfirmState>().get_asked();
    shown(&app, "Remove", AccessibleRole::Button).invoke_accessible_default_action();
    confirm(window, asked, "Remove this webhook?", true);
    wait_for_sent(&server, Method::Delete, WEBHOOK, 1);
    wait_until("the row to go", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        find(window, "Enable", AccessibleRole::Button).is_none()
    });
}

#[test]
fn connecting_opens_the_browser_and_coming_back_reads_the_list_again() {
    let start = "https://notes.test/integrations/todoist/start?state=abc";
    let (_dir, server, app) = opened(
        "settings-connections",
        server(vec![
            (Method::Get, "/settings/webhooks", 200, json!([])),
            (Method::Get, "/settings/connections", 200, providers(false)),
            (Method::Get, "/settings/connections", 200, providers(true)),
            (
                Method::Post,
                "/settings/connections",
                201,
                json!({ "url": start }),
            ),
            (
                Method::Patch,
                "/settings/connections/todoist",
                200,
                providers(true)[2].clone(),
            ),
            (
                Method::Post,
                "/settings/connections/todoist/sync",
                202,
                Value::Null,
            ),
            (
                Method::Delete,
                "/settings/connections/todoist",
                204,
                Value::Null,
            ),
        ]),
        "settings/integrations",
    );
    let window = &app.component.window;

    shown(&app, "Connect", AccessibleRole::Button).invoke_accessible_default_action();
    wait_until("the browser", || server.opened.borrow().len() == 1);
    assert_eq!(server.opened.borrow()[0], start);
    assert_eq!(
        sent(&server, Method::Post, "/settings/connections"),
        [json!({ "provider": "todoist" })]
    );

    window
        .window()
        .dispatch_event(WindowEvent::WindowActiveChanged(false));
    window
        .window()
        .dispatch_event(WindowEvent::WindowActiveChanged(true));
    let reads = || sent(&server, Method::Get, "/settings/connections").len();
    wait_until("the list read again", || reads() == 2);
    shown(&app, "Todoist (connected)", AccessibleRole::Groupbox);
    window
        .window()
        .dispatch_event(WindowEvent::WindowActiveChanged(false));
    window
        .window()
        .dispatch_event(WindowEvent::WindowActiveChanged(true));
    aquamarine_kit_render::run_pending().unwrap();
    assert_eq!(reads(), 2, "a later return read the list again");

    shown(
        &app,
        "Send new Aquamarine tasks to Todoist",
        AccessibleRole::Checkbox,
    )
    .invoke_accessible_default_action();
    assert_eq!(
        wait_for_sent(&server, Method::Patch, "/settings/connections/todoist", 1),
        [json!({ "settings": { "push_tasks": false } })]
    );

    shown(&app, "Sync now", AccessibleRole::Button).invoke_accessible_default_action();
    wait_for_sent(
        &server,
        Method::Post,
        "/settings/connections/todoist/sync",
        1,
    );
    wait_until("the note", || {
        window.global::<SettingsNote>().get_message() == "Sync started"
    });

    let asked = window.global::<ConfirmState>().get_asked();
    shown(&app, "Disconnect", AccessibleRole::Button).invoke_accessible_default_action();
    confirm(window, asked, "Disconnect Todoist?", true);
    wait_for_sent(&server, Method::Delete, "/settings/connections/todoist", 1);
    shown(&app, "Connect", AccessibleRole::Button);
}

/// The Tags tab, empty and with tags, and the Integrations tab with a new
/// secret, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let created = recorded("settings_webhooks_create");
    let mut shots = Vec::new();
    for (state, tags) in [
        ("tags", recorded("settings_tags_index")),
        ("tags-empty", json!([])),
    ] {
        let (_dir, _server, app) = opened(
            &format!("settings-render-{state}"),
            FakeServer {
                tags: Some(tags),
                ..server(vec![])
            },
            "settings/tags",
        );
        wait_until("the list", || {
            app.render(State::Default, DESKTOP, 1.0).unwrap();
            find(
                &app.component.window,
                "Name of #garden",
                AccessibleRole::TextInput,
            )
            .is_some()
                || ElementHandle::find_by_accessible_label(
                    &app.component.window,
                    "Add #tags to tasks and pages and they appear here.",
                )
                .next()
                .is_some()
        });
        shots.push((
            format!("settings-{state}-desktop"),
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ));
        shots.push((
            format!("settings-{state}-phone"),
            app.render(State::Default, PHONE, 1.0).unwrap(),
        ));
    }
    let (_dir, _server, app) = opened(
        "settings-render-integrations",
        server(vec![
            (Method::Get, "/settings/connections", 200, providers(true)),
            (Method::Get, "/settings/webhooks", 200, json!([])),
            (Method::Post, "/settings/webhooks", 201, created),
        ]),
        "settings/integrations",
    );
    shown(&app, "New webhook", AccessibleRole::TextInput)
        .set_accessible_value("https://hooks.example.com/aq");
    shown(&app, "Add webhook", AccessibleRole::Button).invoke_accessible_default_action();
    let secret = || app.component.window.global::<WebhooksState>().get_secret() == "fake-secret";
    wait_until("the secret", secret);
    shown(&app, "Todoist (connected)", AccessibleRole::Groupbox);
    shots.push((
        "settings-integrations-desktop".into(),
        app.render(State::Default, DESKTOP, 1.0).unwrap(),
    ));
    shots.push((
        "settings-integrations-phone".into(),
        app.render(State::Default, PHONE, 1.0).unwrap(),
    ));
    let shots: Vec<(&str, image::RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("settings-integrations-references", &shots);
}
