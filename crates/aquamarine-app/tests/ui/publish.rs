//! The Publish panel and custom domains against a fake server: publishing,
//! unpublishing a linked note, adding a domain, and renders.

use std::rc::Rc;

use aquamarine_app::{
    App, AppWindow, ConfirmState, DomainsState, PageState, PageView, PublishState, ShellState,
};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, State, Viewport};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use image::RgbImage;
use serde_json::{Value, json};
use slint::{ComponentHandle, Model};

use crate::common::{
    FakeServer, TempDir, fill, match_references, page, signed_in_with, wait_until,
};

const PLAN: &str = "/pages/n-plan/publication";

const TALL: Viewport = Viewport {
    name: "desktop-tall",
    width: 1280,
    height: 1200,
};

/// A recorded response, with `published_at` set to now so the panel's
/// "ago" text stays the same.
fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut response = recorded["response"].clone();
    if response.get("published_at").is_some() {
        response["published_at"] = json!(chrono::Utc::now().to_rfc3339());
    }
    response
}

fn opened(
    name: &str,
    published: bool,
    answers: Vec<(Method, &str, u16, Value)>,
) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let mut plan = page("n-plan", "page", "Garden plan", None, 0);
    if published {
        let full = recorded("publication_show");
        plan["publication"] = json!({
            "path": full["path"], "domain": null, "live": true, "stale": false,
            "published_at": full["published_at"],
        });
    }
    let server = Rc::new(FakeServer {
        pages: Some(json!([plan, page("n-seeds", "page", "Seeds", None, 1)])),
        bodies: [("n-plan".to_string(), "Order from [[Seeds]].\n".to_string())].into(),
        answers: answers
            .into_iter()
            .map(|(m, path, status, body)| (m, path.to_string(), status, body))
            .collect::<Vec<_>>()
            .into(),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    let window = &app.component.window;
    window
        .global::<ShellState>()
        .invoke_go("page/n-plan".into());
    wait_until("the note", || {
        let state = window.global::<PageState>();
        state.get_view() == PageView::Note && state.get_title() == "Garden plan"
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

/// Opens the panel from the note's action menu, as the person would.
fn open_panel(app: &Live<App>) {
    let window = &app.component.window;
    let actions = window.global::<PageState>().get_actions();
    let entry = actions
        .iter()
        .find(|a| a.id == "publish")
        .expect("a publish action");
    window
        .global::<PageState>()
        .invoke_action_chosen(entry.id.clone());
    wait_until("the check", || {
        !window.global::<PublishState>().get_checking()
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

fn button(window: &AppWindow, label: &str) {
    ElementHandle::find_by_accessible_label(window, label)
        .find(|e| e.accessible_role() == Some(AccessibleRole::Button) && e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no {label:?} button"))
        .invoke_accessible_default_action();
}

fn calls(server: &FakeServer, method: Method, path: &str) -> Vec<String> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == method && p == path)
        .map(|(_, _, body)| body.clone())
        .collect()
}

fn no_check() -> (Method, &'static str, u16, Value) {
    (
        Method::Get,
        "/pages/n-plan/publication/check",
        200,
        json!({ "items": [] }),
    )
}

#[test]
fn publishing_sends_the_note_and_shows_its_public_link() {
    let answers = vec![
        no_check(),
        (Method::Put, PLAN, 200, recorded("publication_publish")),
    ];
    let (_dir, server, app) = opened("publish-publish", false, answers);
    let window = &app.component.window;
    open_panel(&app);
    assert_eq!(
        window.global::<PublishState>().get_state_label(),
        "Not published"
    );

    button(window, "Publish");
    wait_until("the link", || {
        window.global::<PublishState>().get_url() == "https://notes.test/p/ideas-haflew"
    });
    assert_eq!(calls(&server, Method::Put, PLAN).len(), 1);
    assert_eq!(
        window.global::<PublishState>().get_state_label(),
        "Published"
    );
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(
        ElementHandle::find_by_accessible_label(window, "Unpublish")
            .next()
            .is_some()
    );
}

#[test]
fn unpublishing_a_linked_note_asks_then_sends() {
    let linked = json!({
        "error": "Published pages link here.",
        "publications": [],
        "linked_from": [{ "title": "Weekly log", "path": "/p/weekly-log", "url": "https://notes.test/p/weekly-log" }],
    });
    let answers = vec![
        no_check(),
        (Method::Get, PLAN, 200, recorded("publication_show")),
        (Method::Delete, PLAN, 409, linked),
        (Method::Delete, PLAN, 200, recorded("publication_unpublish")),
    ];
    let (_dir, server, app) = opened("publish-unpublish", true, answers);
    let window = &app.component.window;
    open_panel(&app);
    assert_eq!(
        window.global::<PublishState>().get_state_label(),
        "Published"
    );

    let asked = window.global::<ConfirmState>().get_asked();
    button(window, "Unpublish");
    wait_until("the question", || {
        window.global::<ConfirmState>().get_asked() != asked
    });
    let confirm = window.global::<ConfirmState>();
    assert_eq!(confirm.get_title(), "Unpublish “Garden plan”?");
    assert!(
        confirm
            .get_body()
            .contains("Links to it from “Weekly log” turn grey.")
    );
    let sent = calls(&server, Method::Delete, PLAN);
    assert_eq!(sent.len(), 1);
    assert!(!sent[0].contains("confirm_takedown"));

    confirm.invoke_answered(true);
    wait_until("not published", || {
        window.global::<PublishState>().get_state_label() == "Not published"
    });
    let sent = calls(&server, Method::Delete, PLAN);
    assert_eq!(sent.len(), 2);
    assert!(sent[1].contains("\"confirm_takedown\":true"));
}

#[test]
fn adding_a_domain_shows_its_dns_records() {
    let answers = vec![
        no_check(),
        (Method::Get, "/publishing_domains", 200, json!([])),
        (
            Method::Post,
            "/publishing_domains",
            201,
            recorded("publishing_domains_create"),
        ),
    ];
    let (_dir, server, app) = opened("publish-domain", false, answers);
    let window = &app.component.window;
    open_panel(&app);
    button(window, "Custom domains");
    wait_until("the list", || {
        !window.global::<DomainsState>().get_loading()
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();

    fill(window, "Add a domain", "notes.example.org");
    button(window, "Add domain");
    wait_until("the row", || {
        window.global::<DomainsState>().get_rows().row_count() == 1
    });
    assert!(calls(&server, Method::Post, "/publishing_domains")[0].contains("notes.example.org"));
    let row = window
        .global::<DomainsState>()
        .get_rows()
        .row_data(0)
        .unwrap();
    assert_eq!(row.status_label, "Waiting for DNS");
    let records: Vec<Vec<String>> = row
        .records
        .iter()
        .map(|r| r.iter().map(|c| c.to_string()).collect())
        .collect();
    assert_eq!(records[0], ["CNAME", "notes.example.org", "localhost"]);
    assert_eq!(records[1][..2], ["TXT", "_aquamarine.notes.example.org"]);
    assert!(records[1][2].starts_with("aquamarine-verify="));
    assert_eq!(window.global::<DomainsState>().get_host(), "");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    assert!(
        ElementHandle::find_by_accessible_label(window, "Add these DNS records")
            .any(|e| e.size().height > 0.0)
    );
}

#[test]
fn renders() {
    let check = json!({ "items": [
        { "kind": "link", "title": "Seeds", "reason": "private", "blocking": true },
    ]});
    let mut pending = recorded("publishing_domains_create");
    pending["failure"] = json!("No TXT record found at _aquamarine.notes.example.org.");
    let answers = vec![
        (Method::Get, "/pages/n-plan/publication/check", 200, check),
        (Method::Get, "/publishing_domains", 200, json!([pending])),
        (Method::Put, PLAN, 200, recorded("publication_publish")),
    ];
    let (_dir, _server, app) = opened("publish-render", false, answers);
    let window = &app.component.window;
    let mut shots: Vec<(&str, RgbImage)> = Vec::new();
    let shoot = |shots: &mut Vec<_>, name: &'static str| {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        shots.push((name, app.render(State::Default, DESKTOP, 1.0).unwrap()));
    };

    open_panel(&app);
    assert_eq!(
        window.global::<PublishState>().get_action_label(),
        "Publish anyway"
    );
    shoot(&mut shots, "publish-unpublished-desktop");

    button(window, "Publish anyway");
    wait_until("the link", || {
        window.global::<PublishState>().get_url() != ""
    });
    shoot(&mut shots, "publish-published-desktop");

    // "Custom domains" sits below the panel's fold at 800 px, and a row that
    // is never drawn is never made.
    app.render(State::Default, TALL, 1.0).unwrap();
    button(window, "Custom domains");
    wait_until("the list", || {
        window.global::<DomainsState>().get_rows().row_count() == 1
    });
    shoot(&mut shots, "domains-pending-desktop");
    match_references("publish-references", &shots);
}
