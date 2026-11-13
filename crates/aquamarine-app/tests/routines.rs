//! The Routines screen against a fake server: making a routine, running
//! one, reordering steps, and renders.

mod common;

use std::rc::Rc;

use aquamarine_app::{App, AppWindow, RoutineRunState};
use aquamarine_core::store::Method;
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::{DESKTOP, Live, PHONE, State};
use chrono::{Local, SecondsFormat, TimeZone};
use i_slint_backend_testing::ElementHandle;
use serde_json::{Value, json};
use slint::platform::WindowEvent;
use slint::{ComponentHandle, LogicalPosition};

use common::{FakeServer, TempDir, match_references, signed_in_with, wait_until};

const MORNING: &str = "e23dff87-a26d-46e0-8c34-d88169d079b4";
const RUN: &str = "bf210d15-fa52-402e-93b4-974f5c5a9f46";

fn recorded(name: &str) -> Value {
    let path = format!(
        "{}/../aquamarine-core/tests/api/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let recorded: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    recorded["response"].clone()
}

/// Morning as recorded (Stretch well, Journal, Tea), Evening, and an
/// archived Weekend.
fn routines() -> Vec<Value> {
    let morning = recorded("routines_index")[0].clone();
    let mut evening = morning.clone();
    evening["id"] = json!("evening");
    evening["name"] = json!("Evening");
    evening["icon"] = json!(null);
    evening["color"] = json!("violet");
    evening["position"] = json!(1);
    evening["predicted_seconds"] = json!(900);
    evening["steps"] = json!([{
        "id": "dishes", "name": "Dishes", "icon": null, "estimated_seconds": 900,
        "optional": false, "position": 0, "page_id": null, "predicted_seconds": 900,
    }]);
    let mut weekend = evening.clone();
    weekend["id"] = json!("weekend");
    weekend["name"] = json!("Weekend");
    weekend["position"] = json!(2);
    weekend["archived_at"] = json!("2026-11-01T09:00:00Z");
    vec![morning, evening, weekend]
}

/// The recorded run, with Stretch well done and Tea started at 09:00 on a
/// day after any test run, so the clock shows the whole prediction.
fn run() -> Value {
    let mut run = recorded("routine_runs_show");
    let started = Local
        .with_ymd_and_hms(2030, 1, 7, 9, 0, 0)
        .single()
        .unwrap()
        .to_rfc3339_opts(SecondsFormat::Millis, true);
    run["steps"][0]["elapsed_seconds"] = json!(280);
    run["steps"][1]["started_at"] = json!(started);
    run
}

fn opened(name: &str) -> (TempDir, Rc<FakeServer>, Live<App>) {
    let dir = TempDir::new(name);
    let server = Rc::new(FakeServer {
        pages: Some(json!([])),
        routines: Some(routines()),
        run: Some(run()),
        ..FakeServer::default()
    });
    let app = signed_in_with(&dir, Os::Linux, server.clone());
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    shown(&app.component.window, "Routines")[0].invoke_accessible_default_action();
    wait_until("the routines", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        !shown(&app.component.window, "Evening").is_empty()
    });
    (dir, server, app)
}

fn shown(window: &AppWindow, label: &str) -> Vec<ElementHandle> {
    ElementHandle::find_by_accessible_label(window, label)
        .filter(|e| e.size().height > 0.0)
        .collect()
}

fn press(app: &Live<App>, label: &str) {
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    shown(&app.component.window, label)
        .first()
        .unwrap_or_else(|| panic!("no {label:?} shown"))
        .invoke_accessible_default_action();
    app.render(State::Default, DESKTOP, 1.0).unwrap();
}

/// Opens the routine dialog with the row or button labelled `label`.
fn open_editor(app: &Live<App>, label: &str) {
    press(app, label);
    wait_until("the routine dialog", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        !shown(&app.component.window, "Step name").is_empty()
    });
}

/// Scrolls the routine dialog to its end and presses "Save".
fn save(app: &Live<App>) {
    let window = app.component.window.window();
    let at = window.size().to_logical(window.scale_factor());
    window.dispatch_event(WindowEvent::PointerScrolled {
        position: LogicalPosition::new(at.width / 2.0, at.height / 2.0),
        delta_x: 0.0,
        delta_y: -4000.0,
    });
    press(app, "Save");
}

fn calls(server: &FakeServer) -> Vec<(Method, String)> {
    server
        .log
        .borrow()
        .iter()
        .filter(|(_, p, _)| p.starts_with("/routines/"))
        .map(|(m, p, _)| (*m, p.clone()))
        .collect()
}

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
fn a_new_routine_is_saved_and_sent() {
    let (_dir, server, app) = opened("routines-create");
    let window = &app.component.window;

    open_editor(&app, "New routine");
    shown(window, "Name")[0].set_accessible_value("Bedtime");
    shown(window, "Step name")[0].set_accessible_value("Brush teeth");
    shown(window, "Minutes")[0].set_accessible_value("2.5");
    shown(window, "Step name")[1].set_accessible_value("Read");
    shown(window, "Minutes")[1].set_accessible_value("");
    save(&app);

    wait_until("the routine", || {
        !bodies(&server, Method::Post, "/routines").is_empty()
    });
    let sent = &bodies(&server, Method::Post, "/routines")[0];
    assert_eq!(sent["name"], "Bedtime");
    assert_eq!(sent["color"], "blue");
    assert_eq!(sent["finish_by"], Value::Null);
    assert_eq!(
        sent["days"],
        json!(["monday", "tuesday", "wednesday", "thursday", "friday"])
    );
    let steps: Vec<(String, i64, i64)> = sent["steps_attributes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["name"].as_str().unwrap().to_string(),
                s["estimated_seconds"].as_i64().unwrap(),
                s["position"].as_i64().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        steps,
        [
            ("Brush teeth".to_string(), 150, 0),
            ("Read".to_string(), 300, 1)
        ]
    );
}

#[test]
fn starting_a_run_and_finishing_a_step_sends_the_calls() {
    let (_dir, server, app) = opened("routines-run");
    let window = &app.component.window;

    // Morning is the first routine.
    press(&app, "Start");
    wait_until("the run", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        window.global::<RoutineRunState>().get_phase() == 1
    });
    assert_eq!(window.global::<RoutineRunState>().get_clock(), "2:00");
    press(&app, "Done");
    let advance = format!("/routines/{MORNING}/runs/{RUN}/advance");
    wait_until("the advance", || {
        !bodies(&server, Method::Post, &advance).is_empty()
    });

    assert_eq!(
        bodies(&server, Method::Post, &advance)[0]["outcome"],
        "done"
    );
    assert_eq!(
        calls(&server),
        [
            (Method::Get, format!("/routines/{MORNING}")),
            (Method::Post, format!("/routines/{MORNING}/runs")),
            (Method::Post, advance),
        ]
    );
}

#[test]
fn moving_a_step_saves_the_new_order() {
    let (_dir, server, app) = opened("routines-reorder");

    open_editor(&app, "Morning");
    // Tea, the third step, goes first.
    let up = |i: usize| shown(&app.component.window, "Move up")[i].clone();
    up(2).invoke_accessible_default_action();
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    up(1).invoke_accessible_default_action();
    save(&app);

    let path = format!("/routines/{MORNING}");
    wait_until("the routine", || {
        !bodies(&server, Method::Patch, &path).is_empty()
    });
    let sent = &bodies(&server, Method::Patch, &path)[0];
    let order: Vec<(&str, i64)> = sent["steps_attributes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["name"].as_str().unwrap(), s["position"].as_i64().unwrap()))
        .collect();
    assert_eq!(order, [("Tea", 0), ("Stretch well", 1), ("Journal", 2)]);
}

#[test]
fn renders_match_the_references() {
    let (_dir, _server, app) = opened("routines-render");
    let window = &app.component.window;
    let settled = |viewport| {
        app.render(State::Default, viewport, 1.0).unwrap();
        app.render(State::Default, viewport, 1.0).unwrap()
    };
    let list_desktop = settled(DESKTOP);
    let list_phone = settled(PHONE);

    open_editor(&app, "Morning");
    let editor_desktop = settled(DESKTOP);
    let editor_phone = settled(PHONE);
    press(&app, "Close");

    press(&app, "Start");
    wait_until("the run", || {
        app.render(State::Default, DESKTOP, 1.0).unwrap();
        window.global::<RoutineRunState>().get_phase() == 1
    });
    let run_desktop = settled(DESKTOP);
    let run_phone = settled(PHONE);

    match_references(
        "routines",
        &[
            ("routines-list-desktop", list_desktop),
            ("routines-list-phone", list_phone),
            ("routines-editor-desktop", editor_desktop),
            ("routines-editor-phone", editor_phone),
            ("routines-run-desktop", run_desktop),
            ("routines-run-phone", run_phone),
        ],
    );
}
