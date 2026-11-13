//! The AI bar against a fake server: a prompt starts a run with what is on
//! screen and continues its conversation, accepting an action applies it,
//! skipping one writes nothing else, Primary+J and the palette open it, the bar stays shut for a user
//! with AI off, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{AiBarState, App};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{
    FakeServer, TempDir, chord, key, match_references, press, signed_in_with, wait_until,
};

const RUN: &str = "13f84a6a-3a97-449d-923d-dbd1bd06d780";
const CONVERSATION: &str = "5aab2e3f-1407-4a20-8056-94e7f5d21b5b";
const WATER: &str = "039640e7-c523-402b-b400-0f45fa4601fe";
const WEED: &str = "3a13a58a-9528-477a-8daa-d3aeefebcd5d";

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

fn action(id: &str, summary: &str, arguments: Value) -> Value {
    let mut action = recorded("ai_actions_apply");
    action["id"] = json!(id);
    action["summary"] = json!(summary);
    action["arguments"] = arguments;
    action["status"] = json!("proposed");
    action["result"] = Value::Null;
    action["applied_at"] = Value::Null;
    action
}

/// The recorded run, as `status` with `reply`, proposing `actions` and
/// asking nothing.
fn run(status: &str, reply: Option<&str>, actions: Vec<Value>) -> Value {
    let mut run = recorded("ai_runs_show");
    run["prompt"] = json!("Plan the watering");
    run["status"] = json!(status);
    run["reply"] = json!(reply);
    run["question"] = Value::Null;
    run["actions"] = json!(actions);
    run
}

fn proposals() -> Vec<Value> {
    vec![
        action(
            WATER,
            "Create task Water beds",
            json!({ "title": "Water beds", "due_on": "2026-11-14" }),
        ),
        action(WEED, "Create task Weed", json!({ "title": "Weed" })),
    ]
}

fn server(answers: Vec<(Method, String, u16, Value)>) -> FakeServer {
    FakeServer {
        pages: Some(json!([])),
        answers: answers.into(),
        ..FakeServer::default()
    }
}

/// The run starts running and is done when asked for again.
fn finishing(done: Value) -> FakeServer {
    server(vec![
        (
            Method::Post,
            "/ai/runs".into(),
            202,
            run("running", None, vec![]),
        ),
        (Method::Get, format!("/ai/runs/{RUN}"), 200, done),
    ])
}

fn opened(name: &str, server: FakeServer) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server);
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn open_bar(app: &Live<App>, route: &str, selection: &str) {
    let g = app.component.window.global::<AiBarState>();
    g.invoke_open(route.into(), selection.into());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

/// Types `prompt` into the bar's box and presses Enter.
fn ask(app: &Live<App>, prompt: &str) {
    let window = &app.component.window;
    let input = ElementHandle::find_by_accessible_label(window, "Ask AI")
        .find(|e| e.accessible_role() == Some(AccessibleRole::TextInput))
        .expect("the bar's box");
    let (at, size) = (input.absolute_position(), input.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    window
        .window()
        .dispatch_event(WindowEvent::PointerPressed { position, button });
    window
        .window()
        .dispatch_event(WindowEvent::PointerReleased { position, button });
    input.set_accessible_value(prompt);
    key(window, Key::Return);
}

fn shown(app: &Live<App>, label: &str) -> bool {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .any(|e| e.size().height > 0.0)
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

/// Opens the bar on a finished run proposing `proposals`.
fn proposed(
    name: &str,
    after: Vec<(Method, String, u16, Value)>,
) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let mut answers = vec![
        (
            Method::Post,
            "/ai/runs".into(),
            202,
            run("running", None, vec![]),
        ),
        (
            Method::Get,
            format!("/ai/runs/{RUN}"),
            200,
            run("done", Some("Two tasks would do it."), proposals()),
        ),
    ];
    answers.extend(after);
    let (dir, server, app) = opened(name, server(answers));
    open_bar(&app, "tasks", "");
    ask(&app, "Plan the watering");
    wait_until("the proposed actions", || shown(&app, "Create task Weed"));
    (dir, server, app)
}

#[test]
fn a_prompt_starts_a_run_with_what_is_on_screen_and_a_reply_continues_its_conversation() {
    let (_dir, server, app) = opened(
        "ai-prompt",
        finishing(run(
            "done",
            Some("Mondays and Thursdays suit the beds."),
            vec![],
        )),
    );

    open_bar(&app, "page/n-garden", "Water the beds");
    assert!(shown(&app, "With selected text, this page"));
    ask(&app, "Plan the watering");
    wait_until("the reply", || {
        shown(&app, "Mondays and Thursdays suit the beds.")
    });
    ask(&app, "Only Mondays");
    wait_until("the follow-up", || {
        calls(&server, Method::Post, "/ai/runs").len() == 2
    });

    let sent = calls(&server, Method::Post, "/ai/runs");
    assert_eq!(
        sent[0],
        json!({
            "prompt": "Plan the watering",
            "context": { "selection": "Water the beds", "page_id": "n-garden", "screen": "page" },
        })
    );
    assert_eq!(sent[1]["prompt"], "Only Mondays");
    assert_eq!(sent[1]["conversation_id"], CONVERSATION);
}

#[test]
fn accepting_an_action_applies_it_on_the_server() {
    let mut applied = action(
        WATER,
        "Create task Water beds",
        json!({ "title": "Water beds", "due_on": "2026-11-14" }),
    );
    applied["status"] = json!("applied");
    applied["undoable"] = json!(true);
    let apply = format!("/ai/actions/{WATER}/apply");
    let (_dir, server, app) = proposed(
        "ai-accept",
        vec![(Method::Post, apply.clone(), 200, applied)],
    );

    press(&app.component.window, "Accept");
    wait_until("the applied action", || shown(&app, "Undo"));

    assert_eq!(calls(&server, Method::Post, &apply).len(), 1);
    assert!(shown(&app, "Done"));
}

#[test]
fn skipping_an_action_applies_nothing() {
    let mut skipped = action(
        WATER,
        "Create task Water beds",
        json!({ "title": "Water beds", "due_on": "2026-11-14" }),
    );
    skipped["status"] = json!("rejected");
    let reject = format!("/ai/actions/{WATER}/reject");
    let (_dir, server, app) = proposed(
        "ai-skip",
        vec![(Method::Post, reject.clone(), 200, skipped)],
    );
    let before = server.log.borrow().len();

    press(&app.component.window, "Skip");
    wait_until("the skipped action", || shown(&app, "Skipped"));
    app.render(State::Default, DESKTOP, 1.0).unwrap();

    let writes: Vec<_> = server.log.borrow()[before..]
        .iter()
        .filter(|(m, _, _)| *m != Method::Get)
        .map(|(m, p, _)| (*m, p.clone()))
        .collect();
    assert_eq!(writes, [(Method::Post, reject)]);
}

#[test]
fn primary_j_and_the_palettes_ask_ai_row_open_the_bar_on_the_route_shown() {
    let (_dir, server, app) = opened("ai-entry", finishing(run("done", Some("Mondays."), vec![])));
    let window = &app.component.window;

    chord(window, Key::Control, "j");
    assert!(shown(&app, "Ask AI"), "Primary+J opens the bar");
    key(window, Key::Escape);
    assert!(!shown(&app, "Ask AI"));

    chord(window, Key::Alt, "k");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    for c in "assistant".chars() {
        key(window, c.to_string());
    }
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    key(window, Key::Return);
    assert!(shown(&app, "Ask AI"), "the palette row opens the bar");
    ask(&app, "Plan the watering");
    wait_until("the run", || {
        !calls(&server, Method::Post, "/ai/runs").is_empty()
    });
    assert_eq!(
        calls(&server, Method::Post, "/ai/runs")[0]["context"],
        json!({ "screen": "today" })
    );
}

#[test]
fn the_bar_does_not_open_for_a_user_with_ai_off() {
    let mut me = recorded("me_show");
    me["user"]["id"] = json!("u1");
    me["account"]["id"] = json!("a1");
    me["account"]["name"] = json!("Home");
    me["user"]["ai_enabled"] = json!(false);
    let (_dir, server, app) = opened("ai-off", server(vec![(Method::Get, "/me".into(), 200, me)]));

    open_bar(&app, "today", "");

    assert!(!shown(&app, "Ask AI"));
    assert!(calls(&server, Method::Post, "/ai/runs").is_empty());
}

/// The empty bar, a run in progress, a finished run with proposed actions
/// and a question, and the notice when no model is set up.
#[test]
fn renders_match_the_references() {
    let shots = |app: &Live<App>| {
        (
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
            app.render(State::Default, PHONE, 1.0).unwrap(),
        )
    };

    let (_d1, _s1, empty) = opened("ai-render-empty", server(vec![]));
    open_bar(&empty, "page/n-garden", "");
    let (empty_desktop, empty_phone) = shots(&empty);

    let (_d2, _s2, working) = opened("ai-render-working", finishing(run("running", None, vec![])));
    open_bar(&working, "tasks", "");
    ask(&working, "Plan the watering");
    wait_until("the run", || shown(&working, "Plan the watering"));
    let (working_desktop, working_phone) = shots(&working);

    let mut remote = action(
        "b6c1f0d2-7a43-4c55-9e1a-2f6d8a0c9b11",
        "Post “Watering plan” to Garden club",
        json!({ "channel": "garden", "text": "Mondays and Thursdays" }),
    );
    remote["remote"] = json!(true);
    remote["server"] = json!("Garden club");
    remote["tool"] = json!("post_message");
    let mut done = run(
        "done",
        Some("Two tasks would do it. Which days suit you?"),
        [proposals(), vec![remote]].concat(),
    );
    done["question"] = json!({ "text": "Which days?", "options": ["Mon", "Thu"] });
    let (_d3, _s3, result) = opened("ai-render-result", finishing(done));
    open_bar(&result, "tasks", "");
    ask(&result, "Plan the watering");
    wait_until("the result", || shown(&result, "New conversation"));
    let (result_desktop, result_phone) = shots(&result);

    let (_d4, _s4, failed) = opened(
        "ai-render-not-set-up",
        server(vec![(
            Method::Post,
            "/ai/runs".into(),
            422,
            json!({ "error": "Add an AI provider in Settings > AI first." }),
        )]),
    );
    open_bar(&failed, "today", "");
    ask(&failed, "Plan the watering");
    wait_until("the notice", || {
        shown(&failed, "Add an AI provider in Settings > AI first.")
    });
    let (failed_desktop, failed_phone) = shots(&failed);

    match_references(
        "ai_bar",
        &[
            ("ai-empty-desktop", empty_desktop),
            ("ai-empty-phone", empty_phone),
            ("ai-working-desktop", working_desktop),
            ("ai-working-phone", working_phone),
            ("ai-result-desktop", result_desktop),
            ("ai-result-phone", result_phone),
            ("ai-not-set-up-desktop", failed_desktop),
            ("ai-not-set-up-phone", failed_phone),
        ],
    );
}
