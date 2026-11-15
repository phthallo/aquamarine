//! The app headless against a fake server, shared by the test files.
#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use aquamarine_app::api::{Backend, Reply};
use aquamarine_app::browser::Browser;
use aquamarine_app::keychain::{Keychain, MemoryKeychain};
use aquamarine_app::picker::{Picked, PickedFile, Picker};
use aquamarine_app::storage::Files;
use aquamarine_app::{App, AppWindow, Config, GateState, GateStep, ShellState};
use aquamarine_core::store::{Method, Request, Response, Unreachable};
use aquamarine_kit::shortcuts::Os;
use aquamarine_kit_render::compare::{self, Tolerance};
use aquamarine_kit_render::{DESKTOP, Live, State};
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use image::RgbImage;
use serde_json::{Map, Value, json};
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
    /// Tasks as `GET /tasks/:id` gives them, each with its `subtasks`. With
    /// them the server lists them and accepts task writes.
    pub tasks: Option<Vec<Value>>,
    /// Note id to body, for `GET /pages/<id>` of a listed page.
    pub bodies: HashMap<String, String>,
    /// What `POST /parse` reads from any text. With it the server also
    /// accepts captures, making one inbox task with the id "captured" from
    /// these fields.
    pub parse: Option<Value>,
    /// `GET /today` in place of the recorded one.
    pub today: Option<Value>,
    /// `GET /report`; without it the report is unreachable.
    pub report: Option<Value>,
    /// Active projects for `GET /projects`.
    pub projects: Option<Value>,
    /// Plain events for `GET /calendar`, which lays them and `tasks` on
    /// the days asked for (the week of 2026-11-12 without dates). With them
    /// the server accepts event writes; a created event gets the id
    /// "created-event".
    pub events: Option<Vec<Value>>,
    /// Laid over the recorded account preferences of `GET /me`; `PATCH /me`
    /// adds to it.
    pub preferences: RefCell<Map<String, Value>>,
    /// `GET /search` for any query; without it search is unreachable.
    pub search: Option<Value>,
    /// The status and body of `POST /ask`.
    pub ask: Option<(u16, Value)>,
    /// `GET /extensions`; without it the workspace encrypts nothing.
    pub extensions: Option<Value>,
    /// `GET /settings/tags`. With it `PATCH /settings/tags/<id>` answers
    /// the listed tag with the sent fields.
    pub tags: Option<Value>,
    /// Routines as `GET /routines` lists them; one with a `running_run_id`
    /// has a run in progress. With them the server accepts routine writes;
    /// a created routine gets the id "created-routine".
    pub routines: Option<Vec<Value>>,
    /// The answer to every run call.
    pub run: Option<Value>,
    /// Each call after the gate: method, path and body.
    pub log: RefCell<Vec<(Method, String, String)>>,
    /// Each call after the gate: method, path and bearer token.
    pub tokens: RefCell<Vec<(Method, String, String)>>,
    /// Status and body for a method and path, ahead of everything else.
    /// Several for one call answer in turn; the last repeats.
    pub answers: RefCell<Vec<(Method, String, u16, Value)>>,
    /// Each web address the app opened in the browser.
    pub opened: RefCell<Vec<String>>,
    /// What the file dialogs answer; empty or `None` is a cancel.
    pub picked_files: RefCell<Vec<PathBuf>>,
    pub picked_folder: RefCell<Option<PathBuf>>,
    /// The name the save dialog answers.
    pub save_as: RefCell<Option<String>>,
    /// The bytes of each file saved.
    pub saved: RefCell<Vec<Vec<u8>>>,
    /// The title of each dialog opened.
    pub dialogs: RefCell<Vec<String>>,
    /// Web address to text, for reads outside the API such as an extension
    /// index; any other address is unreachable.
    pub web: HashMap<String, String>,
}

impl Browser for FakeServer {
    fn open(&self, url: &str) -> Result<(), String> {
        self.opened.borrow_mut().push(url.to_string());
        Ok(())
    }
}

impl Picker for FakeServer {
    fn files(&self, title: &str, _extensions: &[&str]) -> Picked<Result<Vec<PickedFile>, String>> {
        self.dialogs.borrow_mut().push(title.to_string());
        let picked = self
            .picked_files
            .borrow()
            .iter()
            .map(|path| {
                Ok(PickedFile {
                    name: path.file_name().unwrap().to_string_lossy().into_owned(),
                    mime: String::new(),
                    bytes: std::fs::read(path).map_err(|e| e.to_string())?,
                })
            })
            .collect();
        Box::pin(async move { picked })
    }

    fn folder(&self, title: &str) -> Picked<Option<PathBuf>> {
        self.dialogs.borrow_mut().push(title.to_string());
        let picked = self.picked_folder.borrow().clone();
        Box::pin(async move { picked })
    }

    fn save_bytes(
        &self,
        title: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Picked<Result<Option<String>, String>> {
        self.dialogs.borrow_mut().push(format!("{title}: {name}"));
        let picked = self.save_as.borrow().clone();
        if picked.is_some() {
            self.saved.borrow_mut().push(bytes);
        }
        Box::pin(async move { Ok(picked) })
    }
}

fn reply(status: u16, body: &str) -> Result<Response, Unreachable> {
    Ok(Response {
        status,
        body: body.to_string(),
    })
}

/// The recorded `GET /me`, as the account the gate signs in to.
fn me(saved: &Map<String, Value>) -> String {
    let recorded: Value = serde_json::from_str(include_str!(
        "../../../../aquamarine-core/tests/api/me_show.json"
    ))
    .unwrap();
    let mut me = recorded["response"].clone();
    me["user"]["id"] = json!("u1");
    me["account"]["id"] = json!("a1");
    me["account"]["name"] = json!("Home");
    for (key, value) in saved {
        me["account"]["preferences"][key] = value.clone();
    }
    me.to_string()
}

/// The recorded `GET /today`, dated 2026-11-12.
fn today() -> String {
    let recorded: Value = serde_json::from_str(include_str!(
        "../../../../aquamarine-core/tests/api/today_show.json"
    ))
    .unwrap();
    recorded["response"].to_string()
}

impl FakeServer {
    fn answer(&self, request: &Request) -> Option<Result<Response, Unreachable>> {
        let mut answers = self.answers.borrow_mut();
        let matches =
            |a: &(Method, String, u16, Value)| a.0 == request.method && a.1 == request.path;
        let first = answers.iter().position(matches)?;
        let (_, _, status, body) = if answers.iter().filter(|a| matches(a)).count() > 1 {
            answers.remove(first)
        } else {
            answers[first].clone()
        };
        Some(reply(status, &body.to_string()))
    }

    fn sync(&self, request: &Request) -> Result<Response, Unreachable> {
        let Some(pages) = &self.pages else {
            return Err(Unreachable);
        };
        if let Some(answer) = self.answer(request) {
            return answer;
        }
        if let Some(tasks) = &self.tasks
            && let Some(answer) = task_call(tasks, request)
        {
            return answer;
        }
        if let Some(events) = &self.events
            && let Some(answer) = calendar_call(events, self.tasks.as_deref(), request)
        {
            return answer;
        }
        if let Some(routines) = &self.routines
            && let Some(answer) = routine_call(routines, self.run.as_ref(), request)
        {
            return answer;
        }
        if let Some(parsed) = &self.parse
            && request.method == Method::Post
        {
            match request.path.as_str() {
                "/parse" => return reply(200, &parsed.to_string()),
                "/captures" => {
                    let mut task = recorded_task();
                    task.as_object_mut().unwrap().remove("subtasks");
                    for (key, value) in parsed.as_object().unwrap() {
                        task[key] = value.clone();
                    }
                    task["id"] = json!("captured");
                    task["status"] = json!("inbox");
                    return reply(201, &json!({ "tasks": [task] }).to_string());
                }
                _ => {}
            }
        }
        if request.method == Method::Patch && request.path == "/me" {
            let body: Value =
                serde_json::from_str(request.body.as_deref().unwrap_or("{}")).unwrap_or_default();
            if let Some(changed) = body["preferences"].as_object() {
                self.preferences.borrow_mut().extend(changed.clone());
            }
            return reply(200, &me(&self.preferences.borrow()));
        }
        if let Some((status, answer)) = &self.ask
            && request.method == Method::Post
            && request.path == "/ask"
        {
            return reply(*status, &answer.to_string());
        }
        if let Some(tags) = &self.tags
            && request.path.starts_with("/settings/tags")
        {
            let id = request.path.strip_prefix("/settings/tags/");
            return match (request.method, id) {
                (Method::Get, None) => reply(200, &tags.to_string()),
                (Method::Patch, Some(id)) => {
                    let mut tag = tags
                        .as_array()
                        .and_then(|all| all.iter().find(|t| t["id"] == id))
                        .ok_or(Unreachable)?
                        .clone();
                    let body: Value = serde_json::from_str(request.body.as_deref().unwrap_or("{}"))
                        .unwrap_or_default();
                    for (key, value) in body.as_object().into_iter().flatten() {
                        tag[key] = value.clone();
                    }
                    reply(200, &tag.to_string())
                }
                _ => Err(Unreachable),
            };
        }
        if request.method != Method::Get {
            return Err(Unreachable);
        }
        if request.path.starts_with("/search?") {
            let found = self.search.as_ref().ok_or(Unreachable)?;
            return reply(200, &found.to_string());
        }
        if request.path == "/extensions" {
            let installs = self.extensions.as_ref().ok_or(Unreachable)?;
            return reply(200, &installs.to_string());
        }
        if request.path.starts_with("/report") {
            let report = self.report.as_ref().ok_or(Unreachable)?;
            return reply(200, &report.to_string());
        }
        match request.path.as_str() {
            "/me" => reply(200, &me(&self.preferences.borrow())),
            "/projects?archived=1" if self.projects.is_some() => {
                reply(200, &self.projects.as_ref().unwrap().to_string())
            }
            "/tasks"
            | "/projects?archived=1"
            | "/routines?archived=1"
            | "/focus_sessions"
            | "/notifications" => reply(200, "[]"),
            "/pages?archived=1" => reply(200, &pages.to_string()),
            "/settings/members" => reply(
                200,
                &json!({
                    "members": [{
                        "id": "m1", "role": "owner", "user_id": "u1", "name": "Ada",
                        "email_address": "ada@example.com", "you": true,
                        "created_at": "2026-11-01T09:00:00Z",
                    }],
                    "invitations": [],
                })
                .to_string(),
            ),
            "/today" => match &self.today {
                Some(day) => reply(200, &day.to_string()),
                None => reply(200, &today()),
            },
            path => {
                let id = path.strip_prefix("/pages/").ok_or(Unreachable)?;
                let body = self.bodies.get(id).ok_or(Unreachable)?;
                let mut page = pages
                    .as_array()
                    .and_then(|pages| pages.iter().find(|p| p["id"] == id))
                    .ok_or(Unreachable)?
                    .clone();
                page["body"] = json!(body);
                reply(200, &page.to_string())
            }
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
                    self.tokens.borrow_mut().push((
                        request.method,
                        request.path.clone(),
                        request.token.clone(),
                    ));
                    self.sync(&request)
                }
            }
        };
        Box::pin(async move { answer })
    }

    fn get(&self, url: &str) -> Reply {
        let answer = match self.web.get(url) {
            Some(text) => reply(200, text),
            None => Err(Unreachable),
        };
        Box::pin(async move { answer })
    }
}

/// The answer to a task call, or `None` for any other path. Writes answer
/// with the task as the body would leave it; a created one gets the id
/// "created-<title with dashes>".
fn task_call(tasks: &[Value], request: &Request) -> Option<Result<Response, Unreachable>> {
    let body: Value = request
        .body
        .as_deref()
        .and_then(|b| serde_json::from_str(b).ok())
        .unwrap_or_else(|| json!({}));
    let find = |id: &str| tasks.iter().find(|t| t["id"] == id).cloned();
    let without_subtasks = |mut task: Value| {
        task.as_object_mut()?.remove("subtasks");
        Some(task)
    };
    let edited = |mut task: Value| {
        for (key, value) in body.as_object().into_iter().flatten() {
            task[key] = value.clone();
        }
        without_subtasks(task).map(|t| reply(200, &t.to_string()))
    };
    let path = request.path.as_str();
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    match (request.method, segments.as_slice()) {
        (Method::Get, ["tasks"]) => {
            let list: Vec<Value> = tasks.iter().cloned().filter_map(without_subtasks).collect();
            Some(reply(200, &Value::from(list).to_string()))
        }
        (Method::Get, ["tasks", id]) => Some(match find(id) {
            Some(task) => reply(200, &task.to_string()),
            None => reply(404, r#"{"error":"Not found"}"#),
        }),
        (Method::Post, ["tasks"]) => {
            let mut task = tasks.first()?.clone();
            for key in ["location", "category", "due_on", "scheduled_at"] {
                task[key] = json!(null);
            }
            task["notes"] = json!("");
            let title = body["title"].as_str()?.replace(' ', "-");
            task["id"] = json!(format!("created-{title}"));
            task["status"] = json!("inbox");
            task["tags"] = json!([]);
            task["record_refs"] = json!([]);
            task["project_id"] = json!(null);
            task["parent_id"] = json!(null);
            let created = edited(task)?.ok()?;
            Some(reply(201, &created.body))
        }
        (Method::Patch, ["tasks", id]) => edited(find(id)?),
        (Method::Post, ["tasks", id, action]) => {
            let mut task = find(id).unwrap_or_else(|| tasks[0].clone());
            task["id"] = json!(id);
            match *action {
                "complete" => {
                    task["status"] = json!("done");
                    task["completed_at"] = json!(
                        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
                    );
                }
                "reopen" => {
                    task["status"] = json!("inbox");
                    task["completed_at"] = json!(null);
                }
                _ => {}
            }
            without_subtasks(task).map(|t| reply(200, &t.to_string()))
        }
        (Method::Delete, ["tasks", _]) => Some(reply(204, "")),
        _ => None,
    }
}

/// The answer to a calendar call, or `None` for any other path. Days hold
/// the events and tasks whose times are written on that date.
fn calendar_call(
    events: &[Value],
    tasks: Option<&[Value]>,
    request: &Request,
) -> Option<Result<Response, Unreachable>> {
    let body: Value = request
        .body
        .as_deref()
        .and_then(|b| serde_json::from_str(b).ok())
        .unwrap_or_else(|| json!({}));
    let edited = |mut event: Value| {
        for (key, value) in body.as_object().into_iter().flatten() {
            event[key] = value.clone();
        }
        event
    };
    let (path, query) = request
        .path
        .split_once('?')
        .unwrap_or((request.path.as_str(), ""));
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    match (request.method, segments.as_slice()) {
        (Method::Get, ["calendar"]) => {
            let asked = |key: &str| {
                query
                    .split('&')
                    .find_map(|pair| pair.strip_prefix(&format!("{key}=")))
                    .and_then(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
            };
            let monday = chrono::NaiveDate::from_ymd_opt(2026, 11, 9).unwrap();
            let from = asked("from").unwrap_or(monday);
            let to = asked("to").unwrap_or(monday + chrono::Duration::days(6));
            let on = |at: &Value, date: &str| at.as_str().is_some_and(|a| a.starts_with(date));
            let tasks = tasks.unwrap_or_default();
            let days: Vec<Value> = from
                .iter_days()
                .take_while(|d| *d <= to)
                .map(|d| {
                    let date = d.format("%Y-%m-%d").to_string();
                    let listed = |keep: &dyn Fn(&Value) -> bool| {
                        let list: Vec<Value> = tasks
                            .iter()
                            .filter(|t| keep(t))
                            .map(|t| {
                                let mut t = t.clone();
                                t.as_object_mut().unwrap().remove("subtasks");
                                t
                            })
                            .collect();
                        list
                    };
                    json!({
                        "date": date,
                        "events": events.iter().filter(|e| on(&e["starts_at"], &date)).collect::<Vec<_>>(),
                        "scheduled": listed(&|t| on(&t["scheduled_at"], &date)),
                        "due": listed(&|t| t["scheduled_at"].is_null() && t["status"] != "done" && t["due_on"] == date.as_str()),
                    })
                })
                .collect();
            let calendar = json!({
                "from": from.format("%Y-%m-%d").to_string(),
                "to": to.format("%Y-%m-%d").to_string(),
                "today": "2026-11-12",
                "hours": (8..=17).collect::<Vec<u32>>(),
                "days": days,
            });
            Some(reply(200, &calendar.to_string()))
        }
        (Method::Post, ["calendar_events"]) => {
            let mut event = edited(events.first()?.clone());
            event["id"] = json!("created-event");
            event["source"] = json!("aquamarine");
            Some(reply(201, &event.to_string()))
        }
        (Method::Patch, ["calendar_events", id]) => {
            let event = events.iter().find(|e| e["id"] == *id)?.clone();
            Some(reply(200, &edited(event).to_string()))
        }
        (Method::Delete, ["calendar_events", _]) => Some(reply(204, "")),
        _ => None,
    }
}

/// The answer to a routine or run call, or `None` for any other path.
/// Writes answer with the routine as the body would leave it.
fn routine_call(
    routines: &[Value],
    run: Option<&Value>,
    request: &Request,
) -> Option<Result<Response, Unreachable>> {
    let body: Value = request
        .body
        .as_deref()
        .and_then(|b| serde_json::from_str(b).ok())
        .unwrap_or_else(|| json!({}));
    let find = |id: &str| routines.iter().find(|r| r["id"] == id).cloned();
    let edited = |mut routine: Value| {
        for (key, value) in body.as_object().into_iter().flatten() {
            if key != "steps_attributes" {
                routine[key] = value.clone();
            }
        }
        if let Some(sent) = body["steps_attributes"].as_array() {
            let kept = sent.iter().filter(|s| s["_destroy"] != json!(true));
            let steps: Vec<Value> = kept
                .enumerate()
                .map(|(i, s)| {
                    json!({
                        "id": s.get("id").cloned().unwrap_or_else(|| json!(format!("step-{i}"))),
                        "name": s["name"], "icon": s["icon"], "optional": s["optional"],
                        "estimated_seconds": s["estimated_seconds"], "position": i,
                        "page_id": s["page_id"], "predicted_seconds": s["estimated_seconds"],
                    })
                })
                .collect();
            routine["steps"] = json!(steps);
        }
        routine
    };
    let segments: Vec<&str> = request.path.trim_start_matches('/').split('/').collect();
    let answer = match (request.method, segments.as_slice()) {
        (Method::Get, ["routines?archived=1"]) => reply(200, &json!(routines).to_string()),
        (Method::Post, ["routines"]) => {
            let mut routine = edited(routines.first()?.clone());
            routine["id"] = json!("created-routine");
            reply(201, &routine.to_string())
        }
        (Method::Patch, ["routines", id]) => reply(200, &edited(find(id)?).to_string()),
        (Method::Post, ["routines", id, shelf @ ("archive" | "restore")]) => {
            let mut routine = find(id)?;
            routine["archived_at"] = match *shelf {
                "archive" => json!("2026-11-12T10:00:00Z"),
                _ => Value::Null,
            };
            reply(200, &routine.to_string())
        }
        (Method::Delete, ["routines", _]) => reply(204, ""),
        (Method::Get, ["routines", id]) => {
            let mut routine = find(id)?;
            if routine.get("running_run_id").is_none() {
                routine["running_run_id"] = Value::Null;
            }
            reply(200, &routine.to_string())
        }
        (Method::Post, ["routines", _, "runs"]) => reply(201, &run?.to_string()),
        (_, ["routines", _, "runs", ..]) => reply(200, &run?.to_string()),
        _ => return None,
    };
    Some(answer)
}

/// The recorded `GET /tasks/:id`: "Plant tomatoes", with one subtask.
pub fn recorded_task() -> Value {
    let recorded: Value = serde_json::from_str(include_str!(
        "../../../../aquamarine-core/tests/api/tasks_show.json"
    ))
    .unwrap();
    recorded["response"].clone()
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
    /// Every test file runs in one process, so `name` must be unique across
    /// all of them, not just within its file.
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
            browser: server.clone(),
            picker: server.clone(),
            data_dir: dir.0.clone(),
            files: Files::new(&dir.0),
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

/// Opens the drop-down labelled `select` and picks `option`, drawing the
/// window at desktop size.
pub fn pick(app: &Live<App>, select: &str, option: &str) {
    let window = &app.component.window;
    let shown = |e: &ElementHandle| e.size().height > 0.0;
    ElementHandle::find_by_accessible_label(window, select)
        .find(|e| e.accessible_role() == Some(AccessibleRole::Combobox))
        .unwrap_or_else(|| panic!("no {select:?} drop-down"))
        .invoke_accessible_expand_action();
    app.render(State::Default, DESKTOP, 1.0).unwrap();
    ElementHandle::find_by_accessible_label(window, option)
        .find(|e| e.accessible_role() == Some(AccessibleRole::ListItem) && shown(e))
        .unwrap_or_else(|| panic!("no {option:?} in {select:?}"))
        .invoke_accessible_default_action();
    app.render(State::Default, DESKTOP, 1.0).unwrap();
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
