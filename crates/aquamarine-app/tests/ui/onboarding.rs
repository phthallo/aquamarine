//! Onboarding against a fake server: a workspace `GET /me` reports as not
//! onboarded walks through "Your workday", "Look" and "First projects"
//! over the shell, resumes at the step the server recorded, keeps the step
//! on a refusal, asks for the workspace folder first when this device has
//! none, and renders.

use std::rc::Rc;

use aquamarine_app::{App, OnboardingState, OnboardingStep};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::ComponentHandle;
use slint::platform::Key;

use crate::common::{self, FakeServer, TempDir, key, match_references, signed_in_with, wait_until};

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

/// A server whose workspace "Home" has not finished onboarding and last
/// reached `step`; `patch` answers each `PATCH /onboarding`.
fn server(step: &str, patch: (u16, Value)) -> FakeServer {
    let mut me = recorded("me_show");
    me["user"]["id"] = json!("u1");
    me["account"]["id"] = json!("a1");
    me["account"]["name"] = json!("Home");
    me["account"]["onboarded"] = json!(false);
    let mut onboarding = recorded("onboarding_show");
    onboarding["done"] = json!(false);
    onboarding["step"] = json!(step);
    FakeServer {
        pages: Some(json!([])),
        answers: vec![
            (Method::Get, "/me".into(), 200, me),
            (Method::Get, "/onboarding".into(), 200, onboarding),
            (Method::Patch, "/onboarding".into(), patch.0, patch.1),
        ]
        .into(),
        ..FakeServer::default()
    }
}

fn accepted() -> (u16, Value) {
    (200, recorded("onboarding_update"))
}

/// Signed in to "Home", which has a workspace folder on this device
/// unless `folder` is false.
fn opened_with(
    name: &str,
    server: FakeServer,
    folder: bool,
) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    std::fs::create_dir_all(&dir.0).unwrap();
    if folder {
        std::fs::write(
            dir.0.join("workspace_folders.json"),
            json!({ "a1": { "path": dir.0.join("Home"), "name": "Home" } }).to_string(),
        )
        .unwrap();
    }
    let server = Rc::new(server);
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    wait_until("onboarding", || {
        let g = app.component.window.global::<OnboardingState>();
        g.get_shown() && !g.get_loading()
    });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn opened(name: &str, server: FakeServer) -> (TempDir, Rc<FakeServer>, Live<App>) {
    opened_with(name, server, true)
}

fn state(app: &Live<App>) -> OnboardingState<'_> {
    app.component.window.global::<OnboardingState>()
}

fn press(app: &Live<App>, label: &str, role: AccessibleRole) {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .find(|e| e.accessible_role() == Some(role) && e.size().height > 0.0)
        .unwrap_or_else(|| panic!("no {role:?} {label:?}"))
        .invoke_accessible_default_action();
    aquamarine_kit_render::run_pending().unwrap();
}

/// The bodies of each `PATCH /onboarding`.
fn sent(server: &FakeServer) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == Method::Patch && p == "/onboarding")
        .map(|(_, _, body)| serde_json::from_str(body).unwrap())
        .collect()
}

fn wait_for_sent(server: &FakeServer, body: Value) {
    wait_until(&format!("PATCH /onboarding {body}"), || {
        sent(server).contains(&body)
    });
}

#[test]
fn a_new_workspace_walks_through_the_three_steps_to_the_main_window() {
    let (_dir, server, app) = opened("onboarding-walk", server("workday", accepted()));
    assert_eq!(state(&app).get_step(), OnboardingStep::Workday);
    assert_eq!(state(&app).get_workspace(), "Home");

    press(&app, "Fri", AccessibleRole::Checkbox);
    press(&app, "Next", AccessibleRole::Button);
    wait_until("the workday", || !sent(&server).is_empty());
    let workday = sent(&server).remove(0);
    assert_eq!(workday["step"], "workday");
    assert_eq!(workday["at"], "look");
    assert_eq!(
        workday["preferences"]["work_days"],
        json!(["monday", "tuesday", "wednesday", "thursday", "friday"])
    );
    wait_until("the look step", || {
        state(&app).get_step() == OnboardingStep::Look
    });

    press(&app, "Serif", AccessibleRole::RadioButton);
    wait_for_sent(
        &server,
        json!({ "step": "look", "preferences": { "font": "serif" } }),
    );

    press(&app, "Next", AccessibleRole::Button);
    assert_eq!(state(&app).get_step(), OnboardingStep::First);
    wait_for_sent(&server, json!({ "at": "first" }));

    app.render(State::Default, DESKTOP, 1.0).unwrap();
    common::fill(&app.component.window, "Project 1", "  Garden ");
    common::fill(&app.component.window, "Project 3", "Taxes");
    press(
        &app,
        "Add a sample page, routine and two tasks",
        AccessibleRole::Checkbox,
    );
    press(&app, "Open workspace", AccessibleRole::Button);
    wait_for_sent(
        &server,
        json!({ "step": "first", "projects": ["Garden", "Taxes"], "starter": false }),
    );
    wait_until("the main window", || !state(&app).get_shown());
}

#[test]
fn onboarding_resumes_at_the_recorded_step_and_a_refusal_keeps_it() {
    let refused = (422, json!({ "error": "Validation failed" }));
    let (_dir, server, app) = opened("onboarding-resume", server("first", refused));
    assert_eq!(state(&app).get_step(), OnboardingStep::First);

    press(&app, "Open workspace", AccessibleRole::Button);
    wait_until("the refusal", || {
        state(&app).get_error() == "Validation failed"
    });
    assert_eq!(state(&app).get_step(), OnboardingStep::First);
    assert!(state(&app).get_shown());
    assert_eq!(
        sent(&server),
        [json!({ "step": "first", "projects": [], "starter": true })]
    );
}

/// The shell is out of reach while onboarding shows: its page tree
/// button "New folder" is not in the tree, and Tab goes round the six
/// controls of "First projects" and back to "Project 1".
#[test]
fn onboarding_keeps_the_shell_out_of_reach() {
    let (_dir, _server, app) = opened("onboarding-modal", server("first", accepted()));
    let window = &app.component.window;
    assert!(
        ElementHandle::find_by_accessible_label(window, "New folder")
            .all(|e| e.accessible_role() != Some(AccessibleRole::Button)),
        "a shell button is reachable behind onboarding"
    );

    let project = || {
        ElementHandle::find_by_accessible_label(window, "Project 1")
            .find(|e| e.accessible_role() == Some(AccessibleRole::TextInput))
            .unwrap()
            .accessible_value()
            .unwrap()
    };
    key(window, Key::Tab);
    key(window, "a");
    assert_eq!(project(), "a");
    for _ in 0..6 {
        key(window, Key::Tab);
    }
    key(window, "b");
    assert_eq!(project(), "b", "Tab came back round to Project 1");
}

#[test]
fn a_workspace_without_a_folder_chooses_one_before_onboarding_resumes() {
    let (dir, server, app) = opened_with("onboarding-folder", server("look", accepted()), false);
    assert_eq!(state(&app).get_step(), OnboardingStep::Folder);

    *server.picked_folder.borrow_mut() = None;
    press(&app, "Use existing folder", AccessibleRole::Button);
    wait_until("the dialog cancelled", || !state(&app).get_busy());
    assert_eq!(state(&app).get_step(), OnboardingStep::Folder);

    *server.picked_folder.borrow_mut() = Some(dir.0.join("picked"));
    press(&app, "New folder", AccessibleRole::Button);
    wait_until("the look step", || {
        state(&app).get_step() == OnboardingStep::Look
    });
    assert!(dir.0.join("picked/Home").is_dir());
    assert_eq!(
        *server.dialogs.borrow(),
        [
            "Choose the workspace folder",
            "Choose where to make the workspace folder",
        ]
    );
}

/// The workspace folder screen, "Your workday" and "Look".
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("onboarding-render", server("workday", accepted()));
    let mut shots = Vec::new();
    for step in ["workday", "look", "folder"] {
        match step {
            "look" => state(&app).set_step(OnboardingStep::Look),
            "folder" => state(&app).set_step(OnboardingStep::Folder),
            _ => {}
        }
        shots.push((
            format!("onboarding-{step}-desktop"),
            app.render(State::Default, DESKTOP, 1.0).unwrap(),
        ));
    }
    let shots: Vec<(&str, image::RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("onboarding-references", &shots);
}
