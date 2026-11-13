//! The task views and filter against a fake server: the filter narrows
//! every view and is saved, a drag on Kanban sends the column, a card opens
//! the editor, and renders of each view.

mod common;

use std::rc::Rc;

use aquamarine_app::App;
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Duration, Local, NaiveTime, SecondsFormat, TimeZone, Utc};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use serde_json::{Value, json};
use slint::platform::{PointerEventButton, WindowEvent};
use slint::{ComponentHandle, LogicalPosition};

use common::{
    FakeServer, TempDir, match_references, pick, press, recorded_task, signed_in_with, wait_until,
};

fn day(offset: i64) -> String {
    (Local::now().date_naive() + Duration::days(offset)).to_string()
}

fn task(id: &str, title: &str, fields: Value) -> Value {
    let mut task = recorded_task();
    let defaults = json!({
        "id": id, "title": title, "status": "inbox", "priority": 0, "board_column": 0,
        "duration_minutes": null, "due_on": null, "scheduled_at": null, "scheduled_end": null,
        "location": null, "record_refs": [], "project_id": null, "subtasks": [], "tags": [],
        "completed_at": null,
    });
    for (key, value) in defaults
        .as_object()
        .unwrap()
        .iter()
        .chain(fields.as_object().unwrap())
    {
        task[key] = value.clone();
    }
    task
}

/// Today at 09:00 on this device, as the server writes times.
fn nine_today() -> String {
    let at = Local::now()
        .date_naive()
        .and_time(NaiveTime::from_hms_opt(9, 0, 0).unwrap());
    Local
        .from_local_datetime(&at)
        .earliest()
        .unwrap()
        .with_timezone(&Utc)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Six tasks over yesterday, today and tomorrow, two projects, one in
/// Doing, one in Next and one done.
fn server() -> FakeServer {
    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let tasks = vec![
        task(
            "dentist",
            "Call the dentist",
            json!({ "due_on": day(0), "tags": ["home"], "duration_minutes": 15, "priority": 3 }),
        ),
        task(
            "passport",
            "Renew passport",
            json!({ "due_on": day(-1), "tags": ["admin"], "priority": 2, "project_id": "admin" }),
        ),
        task(
            "seedlings",
            "Buy seedlings",
            json!({
                "due_on": day(1), "tags": ["garden"], "duration_minutes": 45,
                "project_id": "garden", "board_column": 2, "status": "planned",
            }),
        ),
        task(
            "book",
            "Read chapter 4",
            json!({ "duration_minutes": 120, "board_column": 1 }),
        ),
        task(
            "tomatoes",
            "Plant tomatoes",
            json!({
                "status": "planned", "scheduled_at": nine_today(), "duration_minutes": 60,
                "project_id": "garden",
            }),
        ),
        task(
            "sam",
            "Email Sam",
            json!({ "status": "done", "completed_at": now }),
        ),
    ];
    let project = |id: &str, name: &str, color: &str, position: i64| {
        json!({
            "id": id, "name": name, "color": color, "keyword": null, "page_id": null,
            "position": position, "archived_at": null, "updated_at": now,
        })
    };
    FakeServer {
        tasks: Some(tasks),
        projects: Some(json!([
            project("garden", "Garden", "green", 1),
            project("admin", "Admin", "blue", 2),
        ])),
        ..FakeServer::default()
    }
}

fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        ..server()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    press(&app.component.window, "Tasks");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    (dir, server, app)
}

/// The card of the task titled `title`, if it is on screen.
fn card(app: &Live<App>, title: &str) -> Option<ElementHandle> {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(&app.component.window, title)
        .find(|e| e.accessible_role() == Some(AccessibleRole::ListItem) && e.size().height > 0.0)
}

/// The tasks a view shows, of those in `server()`.
fn shown(app: &Live<App>) -> Vec<&'static str> {
    [
        "Call the dentist",
        "Renew passport",
        "Buy seedlings",
        "Read chapter 4",
        "Plant tomatoes",
        "Email Sam",
    ]
    .into_iter()
    .filter(|title| card(app, title).is_some())
    .collect()
}

fn centre(e: &ElementHandle) -> LogicalPosition {
    let (at, size) = (e.absolute_position(), e.size());
    LogicalPosition::new(at.x + size.width / 2.0, at.y + size.height / 2.0)
}

fn pointer(app: &Live<App>, event: WindowEvent) {
    app.component.window.window().dispatch_event(event);
    aquamarine_kit_render::run_pending().unwrap();
}

/// The bodies of the calls `method path` the server got.
fn bodies(server: &FakeServer, method: Method, path: &str) -> Vec<Value> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(m, p, _)| *m == method && p == path)
        .map(|(_, _, body)| serde_json::from_str(body).unwrap_or(Value::Null))
        .collect()
}

#[test]
fn a_filter_narrows_the_view_and_is_saved() {
    let (_dir, server, app) = opened("views-filter");
    assert_eq!(
        shown(&app),
        [
            "Call the dentist",
            "Renew passport",
            "Buy seedlings",
            "Read chapter 4",
            "Plant tomatoes"
        ],
        "the saved view is List, and the filter keeps open tasks"
    );

    press(&app.component.window, "Filter");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    pick(&app, "Project", "Garden");
    assert_eq!(shown(&app), ["Buy seedlings", "Plant tomatoes"]);

    wait_until("the saved filter", || {
        bodies(&server, Method::Patch, "/me")
            .iter()
            .any(|b| b["preferences"]["task_filter"]["project_id"] == "garden")
    });
}

#[test]
fn switching_views_keeps_the_filter() {
    let (_dir, _server, app) = opened("views-switch");
    let window = &app.component.window;
    press(window, "Filter");
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(window, "Search tasks")
        .next()
        .expect("the search box")
        .set_accessible_value("SEED");
    assert_eq!(shown(&app), ["Buy seedlings"]);

    for view in ["Kanban", "Workload", "Matrix", "Planner"] {
        pick(&app, "View", view);
        assert_eq!(shown(&app), ["Buy seedlings"], "{view}");
    }
}

#[test]
fn dropping_a_card_on_a_kanban_column_sends_the_column() {
    let (_dir, server, app) = opened("views-drag");
    pick(&app, "View", "Kanban");

    let from = centre(&card(&app, "Call the dentist").expect("the dentist card"));
    // The card already in Doing.
    let to = centre(&card(&app, "Buy seedlings").expect("the seedlings card"));
    let button = PointerEventButton::Left;
    pointer(&app, WindowEvent::PointerMoved { position: from });
    pointer(
        &app,
        WindowEvent::PointerPressed {
            position: from,
            button,
        },
    );
    for (x, y) in [(from.x, from.y + 10.0), (to.x, to.y - 4.0), (to.x, to.y)] {
        let position = LogicalPosition::new(x, y);
        pointer(&app, WindowEvent::PointerMoved { position });
    }
    pointer(
        &app,
        WindowEvent::PointerReleased {
            position: to,
            button,
        },
    );
    app.render(State::Default, DESKTOP, 1.0).unwrap();

    wait_until("the column change", || {
        !bodies(&server, Method::Patch, "/tasks/dentist").is_empty()
    });
    assert_eq!(
        bodies(&server, Method::Patch, "/tasks/dentist"),
        [json!({ "board_column": 2 })]
    );
}

#[test]
fn clicking_a_card_opens_its_task_in_the_editor() {
    let (_dir, _server, app) = opened("views-open");
    pick(&app, "View", "Kanban");
    let at = centre(&card(&app, "Renew passport").expect("the card"));
    let button = PointerEventButton::Left;
    pointer(
        &app,
        WindowEvent::PointerPressed {
            position: at,
            button,
        },
    );
    pointer(
        &app,
        WindowEvent::PointerReleased {
            position: at,
            button,
        },
    );

    wait_until("the editor", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        ElementHandle::find_by_accessible_label(&app.component.window, "Title")
            .any(|e| e.accessible_value().as_deref() == Some("Renew passport"))
    });
}

/// Every view at desktop size and the main ones at phone size. Skyline,
/// Planner and Calendar show the date or bucket by weekday, so their
/// renders are written for looking at but not held to references.
#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("views-render");
    let mut checked = Vec::new();
    let mut dated = Vec::new();
    for view in [
        "List", "Kanban", "Grid", "Planner", "Skyline", "Stream", "Workload", "Matrix", "Calendar",
    ] {
        pick(&app, "View", view);
        let name = format!("task-views-{}", view.to_lowercase());
        let desktop = app.render(State::Default, DESKTOP, 1.0).unwrap();
        let phone = ["List", "Kanban", "Matrix", "Calendar"]
            .contains(&view)
            .then(|| app.render(State::Default, PHONE, 1.0).unwrap());
        let shots = if ["Planner", "Skyline", "Calendar"].contains(&view) {
            &mut dated
        } else {
            &mut checked
        };
        shots.push((format!("{name}-desktop"), desktop));
        if let Some(phone) = phone {
            shots.push((format!("{name}-phone"), phone));
        }
    }
    pick(&app, "View", "List");
    press(&app.component.window, "Filter");
    let filter = app.render(State::Default, DESKTOP, 1.0).unwrap();
    checked.push(("task-views-filter-desktop".into(), filter));
    let filter_phone = app.render(State::Default, PHONE, 1.0).unwrap();
    checked.push(("task-views-filter-phone".into(), filter_phone));

    let out = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("task-views");
    for (name, image) in &dated {
        aquamarine_kit_render::compare::save_png(image, &out.join(format!("{name}.png"))).unwrap();
    }
    let shots: Vec<(&str, _)> = checked
        .iter()
        .map(|(n, i)| (n.as_str(), i.clone()))
        .collect();
    match_references("task-views", &shots);
}
