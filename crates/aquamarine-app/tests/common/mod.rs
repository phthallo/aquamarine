//! The app headless against a fake server, shared by the test files.
#![allow(dead_code)]

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use aquamarine_app::api::{Backend, Reply};
use aquamarine_app::keychain::{Keychain, MemoryKeychain};
use aquamarine_app::{App, AppWindow, Config, GateState, GateStep, ShellState};
use aquamarine_core::store::{Method, Request, Response, Unreachable};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::Live;
use aquamarine_kit_render::compare::{self, Tolerance};
use i_slint_backend_testing::ElementHandle;
use image::RgbImage;
use serde_json::{Value, json};
use slint::ComponentHandle;
use slint::platform::{Key, WindowEvent};

pub const SERVER: &str = "https://notes.test";
pub const GOOD_CODE: &str = "K7Q2M9XA";

/// Answers the gate's calls. With `pages` it also answers the first full
/// sync for a workspace holding them; every other call is unreachable, so
/// the shell then runs offline with its writes queued.
#[derive(Default)]
pub struct FakeServer {
    pub pages: Option<Value>,
    /// Each call after the gate: method, path and body.
    pub log: RefCell<Vec<(Method, String, String)>>,
}

fn reply(status: u16, body: &str) -> Result<Response, Unreachable> {
    Ok(Response {
        status,
        body: body.to_string(),
    })
}

/// The recorded `GET /me`, as the account the gate signs in to.
fn me() -> String {
    let recorded: Value = serde_json::from_str(include_str!(
        "../../../aquamarine-core/tests/api/me_show.json"
    ))
    .unwrap();
    let mut me = recorded["response"].clone();
    me["user"]["id"] = json!("u1");
    me["account"]["id"] = json!("a1");
    me["account"]["name"] = json!("Home");
    me.to_string()
}

impl FakeServer {
    fn sync(&self, request: &Request) -> Result<Response, Unreachable> {
        let Some(pages) = &self.pages else {
            return Err(Unreachable);
        };
        if request.method != Method::Get {
            return Err(Unreachable);
        }
        match request.path.as_str() {
            "/me" => reply(200, &me()),
            "/tasks"
            | "/projects?archived=1"
            | "/routines?archived=1"
            | "/focus_sessions"
            | "/notifications" => reply(200, "[]"),
            "/pages?archived=1" => reply(200, &pages.to_string()),
            _ => Err(Unreachable),
        }
    }
}

impl Backend for FakeServer {
    fn send(&self, server: &str, request: Request) -> Reply {
        let answer = if server != SERVER {
            Err(Unreachable)
        } else {
            match (request.method, request.path.as_str()) {
                (Method::Get, "/server") => reply(
                    200,
                    r#"{"name":"Aquamarine","origin":"https://notes.test","sign_in":{"github":false,"email":true}}"#,
                ),
                (Method::Post, "/session/code") => reply(202, ""),
                (Method::Post, "/session")
                    if request.body.as_deref().unwrap_or("").contains(GOOD_CODE) =>
                {
                    reply(
                        201,
                        r#"{"token":"device-token","user":{"id":"u1","name":"Ada"},"accounts":[{"id":"a1","name":"Home"}]}"#,
                    )
                }
                (Method::Post, "/session") => reply(
                    401,
                    r#"{"error":"That code has expired. Request a new one."}"#,
                ),
                _ => {
                    self.log.borrow_mut().push((
                        request.method,
                        request.path.clone(),
                        request.body.clone().unwrap_or_default(),
                    ));
                    self.sync(&request)
                }
            }
        };
        Box::pin(async move { answer })
    }
}

/// A page as `GET /pages` lists it.
pub fn page(id: &str, kind: &str, title: &str, parent: Option<&str>, position: i64) -> Value {
    json!({
        "id": id, "kind": kind, "title": title, "icon": null, "parent_id": parent,
        "position": position, "template": false, "favorite": false, "archived_at": null,
        "updated_at": "2026-11-12T09:00:00Z", "tags": [], "links": [], "aliases": [],
        "category": null, "date": null, "publication": null,
    })
}

pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(name: &str) -> TempDir {
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("app-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        TempDir(dir)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub fn open(dir: &TempDir, keychain: Arc<dyn Keychain>, os: Os) -> Live<App> {
    open_with(dir, keychain, os, Rc::new(FakeServer::default()))
}

pub fn open_with(
    dir: &TempDir,
    keychain: Arc<dyn Keychain>,
    os: Os,
    server: Rc<FakeServer>,
) -> Live<App> {
    aquamarine_kit_render::live(|| {
        App::new(Config {
            data_dir: dir.0.clone(),
            backend: server,
            keychain,
            os,
        })
    })
    .unwrap()
}

/// Runs queued work until `done`, giving threads (the keychain) time to
/// answer.
pub fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        aquamarine_kit_render::run_pending().unwrap();
        if done() {
            return;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn step(window: &AppWindow) -> GateStep {
    window.global::<GateState>().get_step()
}

pub fn wait_for_step(window: &AppWindow, wanted: GateStep) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while step(window) != wanted {
        aquamarine_kit_render::run_pending().unwrap();
        let gate = window.global::<GateState>();
        assert!(
            Instant::now() < deadline,
            "waiting for {wanted:?}, still at {:?} with error {:?}",
            gate.get_step(),
            gate.get_error()
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn element(window: &AppWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(window, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

pub fn fill(window: &AppWindow, label: &str, text: &str) {
    element(window, label).set_accessible_value(text);
}

pub fn press(window: &AppWindow, label: &str) {
    element(window, label).invoke_accessible_default_action();
}

/// Signs in through the gate with an emailed code; `code` decides whether
/// the fake server accepts it.
pub fn sign_in(window: &AppWindow, code: &str) {
    wait_for_step(window, GateStep::Server);
    fill(window, "Server", SERVER);
    press(window, "Continue");
    wait_for_step(window, GateStep::Email);
    fill(window, "Email", "ada@example.com");
    press(window, "Send code");
    wait_for_step(window, GateStep::Code);
    fill(window, "Code", code);
    press(window, "Sign in");
}

pub fn signed_in(dir: &TempDir, os: Os) -> Live<App> {
    signed_in_with(dir, os, Rc::new(FakeServer::default()))
}

pub fn signed_in_with(dir: &TempDir, os: Os, server: Rc<FakeServer>) -> Live<App> {
    let app = open_with(dir, Arc::new(MemoryKeychain::default()), os, server);
    sign_in(&app.component.window, GOOD_CODE);
    wait_until("the shell", || app.component.window.get_signed_in());
    wait_until("the first sync", || {
        !app.component.window.global::<ShellState>().get_syncing()
    });
    app
}

pub fn chord(window: &AppWindow, modifier: Key, text: &str) {
    let window = window.window();
    let modifier: slint::SharedString = modifier.into();
    window.dispatch_event(WindowEvent::KeyPressed {
        text: modifier.clone(),
    });
    window.dispatch_event(WindowEvent::KeyPressed { text: text.into() });
    window.dispatch_event(WindowEvent::KeyReleased { text: text.into() });
    window.dispatch_event(WindowEvent::KeyReleased { text: modifier });
}

pub fn key(window: &AppWindow, key: impl Into<slint::SharedString>) {
    let text = key.into();
    let window = window.window();
    window.dispatch_event(WindowEvent::KeyPressed { text: text.clone() });
    window.dispatch_event(WindowEvent::KeyReleased { text });
}

/// Compares each render with tests/reference/<name>.png. Every render is
/// also written to the target folder `out`.
pub fn match_references(out: &str, shots: &[(&str, RgbImage)]) {
    let out = Path::new(env!("CARGO_TARGET_TMPDIR")).join(out);
    let mut failed = Vec::new();
    for (name, image) in shots {
        let file = format!("{name}.png");
        compare::save_png(image, &out.join(&file)).unwrap();
        let reference = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/reference")
            .join(&file);
        let diff = out.join(format!("{name}-diff.png"));
        match compare::check(image, &reference, &diff, Tolerance::default()) {
            Ok(result) if result.passed() => {}
            Ok(result) => failed.push(format!("{file}: {} pixels differ", result.differing_pixels)),
            Err(e) => failed.push(format!("{file}: {e}")),
        }
    }
    assert!(
        failed.is_empty(),
        "{failed:#?}; renders are in {}",
        out.display()
    );
}
