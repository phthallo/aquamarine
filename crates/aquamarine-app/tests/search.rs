//! The Search screen against a fake server: typing searches once it
//! pauses, results open their note or task, Ask shows an answer with its
//! sources, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, SearchState, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::ComponentHandle;
use slint::platform::Key;

use common::{
    FakeServer, TempDir, key, match_references, page, recorded_task, signed_in_with, wait_until,
};

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

fn task(id: &str, title: &str) -> Value {
    let mut task = recorded_task();
    for (key, value) in json!({
        "id": id, "title": title, "status": "inbox", "due_on": null, "scheduled_at": null,
        "duration_minutes": null, "recurrence": null, "location": null, "project_id": null,
        "parent_id": null, "tags": [], "subtasks": [],
    })
    .as_object()
    .unwrap()
    {
        task[key] = value.clone();
    }
    task
}

fn listed(task: &Value) -> Value {
    let mut task = task.clone();
    task.as_object_mut().unwrap().remove("subtasks");
    task
}

fn notes() -> Value {
    json!([
        page("n-budget", "page", "Garden budget", None, 0),
        page("n-seeds", "page", "Seed order", None, 1),
    ])
}

/// What `GET /search` finds for "bud": two notes, a task, a project and a
/// routine.
fn found() -> Value {
    let notes = notes();
    let mut project = recorded("search_show")["projects"][0].clone();
    project["name"] = json!("Budget");
    let mut routine = recorded("routines_index")[0].clone();
    routine["name"] = json!("Budget check");
    json!({
        "query": "bud",
        "pages": [notes[0], notes[1]],
        "tasks": [listed(&task("t-review", "Review the budget"))],
        "projects": [project],
        "routines": [routine],
    })
}

fn nothing(query: &str) -> Value {
    json!({ "query": query, "pages": [], "tasks": [], "projects": [], "routines": [] })
}

fn answer() -> Value {
    json!({
        "answer": "## Pricing\n\nWe chose **monthly** plans, billed in [euros](https://example.com).\n\n- Starter at 5\n- Team at 12",
        "sources": [{ "id": "n-budget", "title": "Garden budget", "icon": null }],
    })
}

fn server() -> FakeServer {
    FakeServer {
        pages: Some(notes()),
        tasks: Some(vec![task("t-review", "Review the budget")]),
        search: Some(found()),
        ask: Some((200, answer())),
        ..FakeServer::default()
    }
}

fn opened(name: &str, server: FakeServer) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server);
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

/// Opens `route` and draws it, so the box takes focus.
fn go(app: &Live<App>, route: &str) {
    let window = &app.component.window;
    window.global::<ShellState>().invoke_go(route.into());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

fn searches(server: &FakeServer) -> Vec<String> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == Method::Get && p.starts_with("/search"))
        .map(|(_, p, _)| p.clone())
        .collect()
}

fn wait_for_results(app: &Live<App>, query: &str) {
    wait_until("the results", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        let g = app.component.window.global::<SearchState>();
        g.get_results_for() == query && !g.get_searching()
    });
}

fn row(window: &AppWindow, title: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, title)
        .find(|e| e.accessible_role() == Some(AccessibleRole::ListItem) && e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no row {title:?}"))
}

fn shown(window: &AppWindow, label: &str) -> bool {
    ElementHandle::find_by_accessible_label(window, label).any(|e| e.size().height > 0.0)
}

fn type_text(window: &AppWindow, text: &str) {
    for c in text.chars() {
        key(window, c.to_string());
    }
}

#[test]
fn typing_searches_once_it_pauses_and_lists_the_results_by_kind() {
    let (_dir, server, app) = opened("search-typing", server());
    let window = &app.component.window;
    go(&app, "search");

    type_text(window, "bud");
    aquamarine_kit_render::run_pending().unwrap();
    assert!(searches(&server).is_empty(), "searched before the pause");

    wait_for_results(&app, "bud");
    assert_eq!(searches(&server), ["/search?q=bud"]);
    for (section, rows) in [
        ("Pages", &["Garden budget", "Seed order"][..]),
        ("Tasks", &["Review the budget"]),
        ("Projects", &["Budget"]),
        ("Routines", &["Budget check"]),
    ] {
        assert!(shown(window, section), "no {section} section");
        for title in rows {
            row(window, title);
        }
    }
}

#[test]
fn a_note_result_opens_the_note_and_a_task_result_opens_the_editor() {
    let (_dir, _server, app) = opened("search-open", server());
    let window = &app.component.window;
    let shell = window.global::<ShellState>();

    go(&app, "search/bud");
    wait_for_results(&app, "bud");
    row(window, "Garden budget").invoke_accessible_default_action();
    wait_until("the note", || shell.get_screen() == "page");

    go(&app, "search/bud");
    wait_for_results(&app, "bud");
    row(window, "Review the budget").invoke_accessible_default_action();
    wait_until("the editor", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        ElementHandle::find_by_accessible_label(window, "Title")
            .any(|e| e.accessible_value().as_deref() == Some("Review the budget"))
    });
}

#[test]
fn enter_asks_and_shows_the_answer_with_the_pages_it_came_from() {
    let (_dir, server, app) = opened("search-ask", server());
    let window = &app.component.window;
    go(&app, "search");

    type_text(window, "pricing?");
    key(window, Key::Return);
    wait_until("the answer", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        window.global::<SearchState>().get_answered()
    });

    let asked: Vec<String> = server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == Method::Post && p == "/ask")
        .map(|(_, _, body)| body.clone())
        .collect();
    assert_eq!(asked, [json!({ "question": "pricing?" }).to_string()]);
    for text in [
        "Pricing",
        "We chose monthly plans, billed in euros.",
        "• Starter at 5",
        "• Team at 12",
        "From",
    ] {
        assert!(shown(window, text), "{text:?} is not shown");
    }
    row(window, "Garden budget").invoke_accessible_default_action();
    wait_until("the source", || {
        window.global::<ShellState>().get_screen() == "page"
    });
}

/// Results by kind, no results, an answer with its sources, and an
/// encrypted workspace without a key, at desktop and phone sizes.
#[test]
fn renders_match_the_references() {
    let mut shots = Vec::new();
    let mut shoot = |name: &str, app: &Live<App>| {
        shots.push((
            format!("search-{name}-desktop"),
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ));
        shots.push((
            format!("search-{name}-phone"),
            app.render(State::Default, PHONE, 1.0).unwrap(),
        ));
    };

    let (_dir, _server, app) = opened("search-render", server());
    go(&app, "search/bud");
    wait_for_results(&app, "bud");
    shoot("results", &app);

    let (_none_dir, _none_server, none) = opened(
        "search-render-none",
        FakeServer {
            search: Some(nothing("zebra")),
            ..server()
        },
    );
    go(&none, "search/zebra");
    wait_for_results(&none, "zebra");
    shoot("none", &none);

    let window = &app.component.window;
    go(&app, "search");
    type_text(window, "pricing?");
    key(window, Key::Return);
    wait_until("the answer", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        window.global::<SearchState>().get_answered()
    });
    shoot("answer", &app);

    let (_sealed_dir, _sealed_server, sealed) = opened(
        "search-render-sealed",
        FakeServer {
            extensions: Some(json!([{
                "extension_id": "aquamarine", "name": "Aquamarine", "version": "1",
                "updated_at": "2026-11-12T09:00:00Z", "encrypted_collections": { "pages": 1 },
                "collections": [], "tools": [],
            }])),
            ..server()
        },
    );
    go(&sealed, "search/bud");
    wait_for_results(&sealed, "bud");
    shoot("sealed", &sealed);

    let shots: Vec<(&str, image::RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("search-references", &shots);
}
