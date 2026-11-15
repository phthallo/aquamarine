//! The extension runtime. Each running extension has a QuickJS runtime on a
//! thread of its own, limited to `MEMORY_LIMIT` and to a deadline per
//! request. Its code sees only the `aquamarine` object; every
//! `aquamarine.*` call is checked against the manifest's scopes here before
//! the app's `Host` answers it. Renders come back as kit trees, validated by
//! `aquamarine_kit::extension::Node`, never HTML.

mod manifest;
mod methods;
mod sandbox;

use std::fmt;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use aquamarine_kit::extension::{Event, Node};
use serde_json::{Value, json};

pub use manifest::{Manifest, SCOPES, parse_version};
pub use methods::{METHODS, SETTINGS_LIMIT};

/// The app version manifests' `minAppVersion` is compared with.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Memory one extension's runtime may allocate.
pub const MEMORY_LIMIT: usize = 32 * 1024 * 1024;
/// Native stack QuickJS may use, which bounds recursion.
pub const STACK_LIMIT: usize = 1024 * 1024;
const THREAD_STACK: usize = 4 * 1024 * 1024;

/// Running the code at its top level.
pub const LOAD_TIME: Duration = Duration::from_secs(5);
/// A widget's render.
pub const WIDGET_TIME: Duration = Duration::from_secs(5);
/// A view's render, which usually reads records from the server first.
pub const VIEW_TIME: Duration = Duration::from_secs(20);
/// An action or command, which may read every note.
pub const COMMAND_TIME: Duration = Duration::from_secs(120);
/// Event handlers.
pub const EVENT_TIME: Duration = Duration::from_secs(5);

/// An extension's code.
pub const CODE_LIMIT: usize = 512 * 1024;
/// One render's tree, as JSON.
pub const RENDER_LIMIT: usize = 200 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    Manifest(String),
    CodeTooLarge,
    /// The code failed while it ran at its top level.
    Load(String),
    /// It ran past its deadline and was interrupted.
    TimedOut,
    /// It threw, or answered something unusable; out of memory is one.
    Failed(String),
    /// A render was not a valid kit tree.
    Tree(String),
    RenderTooLarge,
    Stopped,
    Io(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Manifest(m) => write!(f, "{m}"),
            Error::CodeTooLarge => write!(f, "the code is larger than 512 KB"),
            Error::Load(m) => write!(f, "the code failed to start: {m}"),
            Error::TimedOut => write!(f, "the extension did not answer in time"),
            Error::Failed(m) => write!(f, "{m}"),
            Error::Tree(m) => write!(f, "the extension drew something the app cannot show: {m}"),
            Error::RenderTooLarge => write!(f, "the extension drew more than 200 KB"),
            Error::Stopped => write!(f, "the extension was stopped"),
            Error::Io(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for Error {}

/// One `aquamarine.*` call that passed the scope checks.
#[derive(Clone, Debug)]
pub struct Call {
    pub extension: String,
    pub method: String,
    pub args: Vec<Value>,
    /// When the request that made the call ends; answer before it.
    pub deadline: Instant,
}

/// The app's side of the API. It is called on the extension's thread and
/// may block until it has the answer.
pub trait Host: Send + Sync + 'static {
    /// The value the call answers, or an error message for the extension.
    fn call(&self, call: Call) -> Result<Value, String>;
}

/// A widget, view or command the extension added.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Registered {
    pub id: String,
    pub name: String,
    /// Views only: one of chef-hat, users, book, heart, star, box.
    pub icon: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Registrations {
    pub widgets: Vec<Registered>,
    pub views: Vec<Registered>,
    pub commands: Vec<Registered>,
}

/// The size class of the pane showing a widget or view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Size {
    Compact,
    Medium,
    Full,
}

impl Size {
    fn name(self) -> &'static str {
        match self {
            Size::Compact => "compact",
            Size::Medium => "medium",
            Size::Full => "full",
        }
    }
}

/// What the active tab shows.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct View {
    pub route: String,
    pub page_id: Option<String>,
}

impl View {
    fn json(&self) -> Value {
        json!({ "route": self.route, "pageId": self.page_id })
    }
}

/// What a widget's render gets. `view` reaches it only with
/// `read:workspace`, `note` only with `read:notes`.
#[derive(Clone, Debug)]
pub struct WidgetContext {
    pub view: View,
    /// The open page as the API answers it, with its body.
    pub note: Option<Value>,
    pub size: Size,
}

/// What an action or command asks the app to do next.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Outcome {
    /// A path of the view to show.
    pub go: Option<String>,
    /// Text for the status line.
    pub toast: Option<String>,
}

/// Something that happened in the app, for `aquamarine.events.on`.
#[derive(Clone, Debug)]
pub enum Notice {
    /// The synced records changed.
    Changed,
    /// The active tab changed; sent only with `read:workspace`.
    View(View),
}

/// An installed extension: its checked manifest and code.
#[derive(Clone, Debug)]
pub struct Bundle {
    pub manifest: Manifest,
    manifest_json: String,
    pub code: String,
}

impl Bundle {
    pub fn new(manifest_json: &str, code: String) -> Result<Bundle, Error> {
        if code.len() > CODE_LIMIT {
            return Err(Error::CodeTooLarge);
        }
        Ok(Bundle {
            manifest: Manifest::parse(manifest_json)?,
            manifest_json: manifest_json.to_string(),
            code,
        })
    }
}

/// Saves `bundle` in `dir` as `<id>/manifest.json` and its code, replacing
/// an installed copy of the same id.
pub fn install(dir: &Path, bundle: &Bundle) -> Result<(), Error> {
    let io = |e: std::io::Error| Error::Io(e.to_string());
    let folder = dir.join(&bundle.manifest.id);
    std::fs::create_dir_all(&folder).map_err(io)?;
    let write = |name: &str, text: &str| -> Result<(), Error> {
        let partial = folder.join(format!("{name}.partial"));
        std::fs::write(&partial, text).map_err(io)?;
        std::fs::rename(&partial, folder.join(name)).map_err(io)
    };
    write(&bundle.manifest.main, &bundle.code)?;
    write("manifest.json", &bundle.manifest_json)
}

/// The extensions installed in `dir`, each read and checked again; one that
/// no longer passes comes back as its folder name and the error.
pub fn installed(dir: &Path) -> Vec<Result<Bundle, (String, Error)>> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| manifest::is_id(name))
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|name| {
            let folder = dir.join(&name);
            let read = |file: &str| {
                std::fs::read_to_string(folder.join(file)).map_err(|e| Error::Io(e.to_string()))
            };
            let bundle = read("manifest.json").and_then(|json| {
                let manifest = Manifest::parse(&json)?;
                if manifest.id != name {
                    return Err(Error::Manifest(format!(
                        "the folder {name} holds the extension {}",
                        manifest.id
                    )));
                }
                Bundle::new(&json, read(&manifest.main)?)
            });
            bundle.map_err(|e| (name, e))
        })
        .collect()
}

/// Removes an installed extension's folder.
pub fn uninstall(dir: &Path, id: &str) -> Result<(), Error> {
    if !manifest::is_id(id) {
        return Err(Error::Manifest(format!("\"{id}\" is not an extension id")));
    }
    match std::fs::remove_dir_all(dir.join(id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(Error::Io(e.to_string())),
        _ => Ok(()),
    }
}

/// A running extension. Requests are answered on its thread, in order;
/// each `done` is called there, so hand results to the UI thread from it.
/// Dropping the last clone stops it.
#[derive(Clone)]
pub struct Extension {
    manifest: Arc<Manifest>,
    shared: Arc<sandbox::Shared>,
    jobs: mpsc::Sender<sandbox::Job>,
}

impl Extension {
    /// Starts `bundle`'s code. It runs at its top level before any request.
    pub fn start(bundle: Bundle, host: Arc<dyn Host>) -> Result<Extension, Error> {
        let manifest = Arc::new(bundle.manifest);
        let shared = Arc::new(sandbox::Shared::new());
        let jobs = sandbox::spawn(manifest.clone(), bundle.code, host, shared.clone())?;
        Ok(Extension {
            manifest,
            shared,
            jobs,
        })
    }

    pub fn manifest(&self) -> &Manifest {
        &self.manifest
    }

    /// Why the code failed to start, once it has.
    pub fn load_error(&self) -> Option<Error> {
        self.shared.load_error.lock().unwrap().clone()
    }

    pub fn registrations(&self) -> Registrations {
        self.shared.registrations.lock().unwrap().clone()
    }

    /// Interrupts the running code and refuses further requests.
    pub fn stop(&self) {
        self.shared.stopped.store(true, Ordering::SeqCst);
    }

    /// Calls `done` once the code has run at its top level, with its error
    /// if it failed.
    pub fn loaded(&self, done: impl FnOnce(Result<(), Error>) + Send + 'static) {
        let error = self.load_error();
        self.send(
            sandbox::READY,
            Value::Null,
            Duration::ZERO,
            false,
            move |r| {
                done(match (r, error) {
                    (_, Some(e)) | (Err(e), None) => Err(e),
                    (Ok(_), None) => Ok(()),
                })
            },
        );
    }

    pub fn render_widget(
        &self,
        widget: &str,
        context: &WidgetContext,
        done: impl FnOnce(Result<Node, Error>) + Send + 'static,
    ) {
        let view = if self.manifest.has_scope("read:workspace") {
            context.view.clone()
        } else {
            View::default()
        };
        let note = if self.manifest.has_scope("read:notes") {
            context.note.clone()
        } else {
            None
        };
        let payload = json!({
            "id": widget,
            "ctx": { "view": view.json(), "note": note, "size": context.size.name() },
        });
        self.send("widget", payload, WIDGET_TIME, false, move |r| {
            done(r.and_then(|json| tree(&json)))
        });
    }

    /// A person used widget `widget`'s tree. Its `action`, or else the
    /// command named like the event's action, runs as started by them.
    pub fn widget_event(
        &self,
        widget: &str,
        event: &Event,
        size: Size,
        done: impl FnOnce(Result<Outcome, Error>) + Send + 'static,
    ) {
        let payload = json!({
            "id": widget,
            "name": event.action,
            "data": event_data(event),
            "ctx": { "size": size.name() },
        });
        self.send("widget-action", payload, COMMAND_TIME, true, move |r| {
            done(r.map(|json| outcome(&json)))
        });
    }

    /// Renders view `view` at `path`, the part of the route after it.
    pub fn render_view(
        &self,
        view: &str,
        path: &str,
        size: Size,
        done: impl FnOnce(Result<Node, Error>) + Send + 'static,
    ) {
        let payload = json!({ "id": view, "ctx": { "path": path, "size": size.name() } });
        self.send("view", payload, VIEW_TIME, false, move |r| {
            done(r.and_then(|json| tree(&json)))
        });
    }

    /// A person used view `view`'s tree; its `action(name, data, { path })`
    /// runs. A form's submit gives its fields as `data`, anything else
    /// `{ value }`.
    pub fn view_event(
        &self,
        view: &str,
        path: &str,
        event: &Event,
        done: impl FnOnce(Result<Outcome, Error>) + Send + 'static,
    ) {
        let payload = json!({
            "id": view,
            "name": event.action,
            "data": event_data(event),
            "ctx": { "path": path },
        });
        self.send("action", payload, COMMAND_TIME, true, move |r| {
            done(r.map(|json| outcome(&json)))
        });
    }

    /// Runs command `id`, which the person chose.
    pub fn run_command(
        &self,
        id: &str,
        done: impl FnOnce(Result<Outcome, Error>) + Send + 'static,
    ) {
        self.send(
            "command",
            json!({ "id": id }),
            COMMAND_TIME,
            true,
            move |r| done(r.map(|json| outcome(&json))),
        );
    }

    /// Tells the extension's `events.on` handlers.
    pub fn notify(&self, notice: &Notice) {
        let (name, data) = match notice {
            Notice::Changed => ("change", Value::Null),
            Notice::View(view) if self.manifest.has_scope("read:workspace") => {
                ("view", view.json())
            }
            Notice::View(_) => return,
        };
        let payload = json!({ "name": name, "data": data });
        self.send("event", payload, EVENT_TIME, false, |_| {});
    }

    fn send(
        &self,
        kind: &'static str,
        payload: Value,
        limit: Duration,
        command: bool,
        answer: impl FnOnce(Result<String, Error>) + Send + 'static,
    ) {
        let job = sandbox::Job {
            kind,
            payload,
            limit,
            command,
            answer: Box::new(answer),
        };
        if self.shared.stopped.load(Ordering::SeqCst) {
            (job.answer)(Err(Error::Stopped));
        } else if let Err(mpsc::SendError(job)) = self.jobs.send(job) {
            (job.answer)(Err(Error::Stopped));
        }
    }
}

fn tree(json: &str) -> Result<Node, Error> {
    if json.len() > RENDER_LIMIT {
        return Err(Error::RenderTooLarge);
    }
    Node::from_json(json).map_err(|e| Error::Tree(e.to_string()))
}

fn event_data(event: &Event) -> Value {
    if event.node.ends_with("/form") || event.node == "/form" {
        if let Ok(fields @ Value::Object(_)) = serde_json::from_str(&event.value) {
            return fields;
        }
    }
    json!({ "value": event.value })
}

fn outcome(json: &str) -> Outcome {
    let value: Value = serde_json::from_str(json).unwrap_or(Value::Null);
    let text = |v: &Value| v.as_str().map(str::to_string);
    Outcome {
        go: value.get("go").and_then(text),
        toast: value
            .get("toast")
            .and_then(|t| text(t).or_else(|| t.get("text").and_then(text))),
    }
}
