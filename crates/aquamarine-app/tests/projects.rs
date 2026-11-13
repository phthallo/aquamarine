//! The projects and tag screens against a fake server: creating and
//! archiving a project, renaming a tag, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, ShellState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Duration, Local, SecondsFormat, Utc};
use i_slint_backend_testing::ElementHandle;
use serde_json::{Value, json};
use slint::platform::{Key, PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{
    FakeServer, TempDir, element, fill, key, match_references, press, recorded_task,
    signed_in_with, wait_until,
};

const GARDEN_TAG: &str = "7fe0f739-e85c-49c7-b4a2-2ae91e0c9464";

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn task(id: &str, title: &str, project: &str, tags: &[&str], due: Option<i64>) -> Value {
    let mut task = recorded_task();
    task.as_object_mut().unwrap().remove("subtasks");
    let fields = json!({
        "id": id, "title": title, "status": "planned", "priority": 0,
        "duration_minutes": null, "scheduled_at": null, "scheduled_end": null,
        "location": null, "record_refs": [], "project_id": project, "parent_id": null,
        "tags": tags, "completed_at": null,
        "due_on": due.map(|d| (Local::now().date_naive() + Duration::days(d)).to_string()),
    });
    for (key, value) in fields.as_object().unwrap() {
        task[key] = value.clone();
    }
    task
}

fn project(id: &str, name: &str, color: &str, position: i64, archived: bool) -> Value {
    json!({
        "id": id, "name": name, "color": color, "keyword": null, "page_id": null,
        "position": position, "archived_at": archived.then(now), "updated_at": now(),
    })
}

/// Garden with two open tasks and one done, Admin with one open task, and
/// an archived Moving project.
fn server() -> FakeServer {
    let mut weeded = task("weed", "Weed the beds", "garden", &["garden"], None);
    weeded["status"] = json!("done");
    weeded["completed_at"] = json!(now());
    let recorded: Value = serde_json::from_str(include_str!(
        "../../aquamarine-core/tests/api/settings_tags_index.json"
    ))
    .unwrap();
    FakeServer {
        pages: Some(json!([])),
        tasks: Some(vec![
            task("seedlings", "Buy seedlings", "garden", &["garden"], Some(1)),
            task("fence", "Fix the fence", "garden", &[], Some(-1)),
            weeded,
            task("taxes", "File taxes", "admin", &["work"], Some(5)),
        ]),
        projects: Some(json!([
            project("garden", "Garden", "green", 1, false),
            project("admin", "Admin", "blue", 2, false),
            project("moving", "Moving", "orange", 3, true),
        ])),
        tags: Some(recorded["response"].clone()),
        ..FakeServer::default()
    }
}

fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(server());
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

fn go(app: &Live<App>, route: &str) {
    let window = &app.component.window;
    window.global::<ShellState>().invoke_go(route.into());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

/// The calls under `path` other than reads: method, path and body.
fn calls(server: &FakeServer, path: &str) -> Vec<(Method, String, Value)> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(method, p, _)| *method != Method::Get && p.starts_with(path))
        .map(|(method, p, body)| {
            let body = serde_json::from_str(body).unwrap_or(Value::Null);
            (*method, p.clone(), body)
        })
        .collect()
}

fn shown(app: &Live<App>, label: &str) -> bool {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, label)
        .any(|e| e.size().height > 0.0)
}

fn restores(app: &Live<App>) -> usize {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, "Restore")
        .filter(|e| e.size().height > 0.0)
        .count()
}

fn click(app: &Live<App>, element: &ElementHandle) {
    let (at, size) = (element.absolute_position(), element.size());
    let position = LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0);
    let button = PointerEventButton::Left;
    let window = app.component.window.window();
    window.dispatch_event(WindowEvent::PointerPressed { position, button });
    window.dispatch_event(WindowEvent::PointerReleased { position, button });
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

#[test]
fn saving_a_new_project_sends_it_and_opens_it() {
    let (_dir, server, app) = opened("projects-create");
    let window = &app.component.window;
    go(&app, "projects");

    press(window, "New project");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    fill(window, "Name", "  Kitchen  ");
    press(window, "Save");

    wait_until("the create", || !calls(&server, "/projects").is_empty());
    let sent = calls(&server, "/projects");
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!((sent[0].0, sent[0].1.as_str()), (Method::Post, "/projects"));
    assert_eq!(sent[0].2["name"], "Kitchen");
    assert_eq!(sent[0].2["color"], "blue", "a new project is blue");
    wait_until("the new project", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        window.global::<ShellState>().get_title() == "Kitchen"
    });
}

#[test]
fn archiving_a_project_moves_it_out_of_the_list() {
    let (_dir, server, app) = opened("projects-archive");
    let window = &app.component.window;
    go(&app, "projects");
    assert!(shown(&app, "Edit Garden"));

    let archived = restores(&app);

    press(window, "Edit Garden");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    press(window, "Archive");

    assert!(
        !shown(&app, "Edit Garden"),
        "an archived project has no card"
    );
    assert!(restores(&app) > archived, "Garden is under Archived");
    wait_until("the archive", || {
        !calls(&server, "/projects/garden/archive").is_empty()
    });
}

#[test]
fn renaming_a_tag_sends_the_new_name_once() {
    let (_dir, server, app) = opened("projects-tag-rename");
    let window = &app.component.window;
    go(&app, "tag/garden");
    wait_until("the tag", || shown(&app, "Delete tag"));

    let name = element(window, "Name");
    click(&app, &name);
    name.set_accessible_value("  yard ");
    // Enter, then the focus leaving as the screen changes.
    key(window, Key::Return);

    let path = format!("/settings/tags/{GARDEN_TAG}");
    wait_until("the rename", || !calls(&server, &path).is_empty());
    wait_until("the renamed tag", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        window.global::<ShellState>().get_title() == "#yard"
    });
    let sent = calls(&server, &path);
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(sent[0].0, Method::Patch);
    assert_eq!(sent[0].2, json!({ "name": "yard" }));
}

#[test]
fn renders_match_the_references() {
    let mut shots = Vec::new();
    let mut shoot = |name: &str, app: &Live<App>| {
        for (size, frame) in [("desktop", DESKTOP), ("phone", PHONE)] {
            shots.push((
                format!("projects-{name}-{size}"),
                app.render(State::Default, frame, 1.0).unwrap(),
            ));
        }
    };

    let (_dir, _server, app) = opened("projects-render");
    go(&app, "projects");
    shoot("list", &app);

    go(&app, "project/garden");
    shoot("tasks", &app);

    go(&app, "tag/garden");
    wait_until("the tag", || shown(&app, "Delete tag"));
    shoot("tag", &app);

    go(&app, "projects");
    press(&app.component.window, "Edit Garden");
    shoot("dialog", &app);

    let shots: Vec<(&str, image::RgbImage)> = shots
        .iter()
        .map(|(name, image)| (name.as_str(), image.clone()))
        .collect();
    match_references("projects-references", &shots);
}
