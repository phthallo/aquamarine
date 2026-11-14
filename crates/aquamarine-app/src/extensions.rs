//! Installed extensions: started from the data folder when a workspace
//! opens, answering their `aquamarine.*` calls from the store, and shown in
//! panes as `ext:<extension>:<widget>` widgets through the kit's extension
//! renderer.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::rc::{Rc, Weak};
use std::sync::{Arc, mpsc};
use std::time::Instant;

use aquamarine_ext::{Bundle, Call, Error, Extension, Host, Size, View, WidgetContext};
use aquamarine_kit::extension::{Event, ExtensionHost, Node};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::route::Route;
use crate::{AppState, AppWindow};

/// The widget kind prefix of an extension's widgets.
pub(crate) const PREFIX: &str = "ext:";

/// Panes do not report their tile size to Rust yet, so widgets draw for
/// the medium size.
const SIZE: Size = Size::Medium;

thread_local! {
    /// The app the extensions' threads reach through the event loop.
    static STATE: RefCell<Weak<AppState>> = const { RefCell::new(Weak::new()) };
}

pub(crate) struct Extensions {
    pub(crate) dir: PathBuf,
    running: RefCell<Vec<Extension>>,
    /// Extension id to why it did not start, since the last start.
    failed: RefCell<HashMap<String, String>>,
    renderer: RefCell<Option<ExtensionHost>>,
    /// Per pane: what its extension widget was last asked to draw, and the
    /// renderer's view number once it has drawn.
    panes: RefCell<HashMap<u64, Drawn>>,
}

struct Drawn {
    key: String,
    view: Option<i32>,
}

impl Extensions {
    pub(crate) fn new(dir: PathBuf) -> Extensions {
        Extensions {
            dir,
            running: RefCell::default(),
            failed: RefCell::default(),
            renderer: RefCell::default(),
            panes: RefCell::default(),
        }
    }

    fn find(&self, id: &str) -> Option<Extension> {
        self.running
            .borrow()
            .iter()
            .find(|e| e.manifest().id == id)
            .cloned()
    }
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    STATE.with(|s| *s.borrow_mut() = Rc::downgrade(state));
    *state.extensions.renderer.borrow_mut() = Some(ExtensionHost::install(window));
}

/// What turning an extension on in a workspace granted, kept on this
/// device. The token itself is in the keychain under [`token_slot`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(crate) struct Grant {
    /// The extension token's session, to revoke it.
    pub session: String,
    pub scopes: Vec<String>,
}

impl Grant {
    /// The manifest asks for no more than this grant allows.
    pub(crate) fn covers(&self, manifest: &aquamarine_ext::Manifest) -> bool {
        manifest.scopes.iter().all(|s| self.scopes.contains(s))
    }
}

pub(crate) fn token_slot(account: &str, id: &str) -> String {
    format!("extension_token_{account}_{id}")
}

/// Where `settings.get` and `settings.set` keep an extension's settings.
pub(crate) fn settings_key(account: &str, id: &str) -> String {
    format!("ext_settings_{account}_{id}")
}

fn grants_key(account: &str) -> String {
    format!("extensions_enabled_{account}")
}

/// The extensions turned on in the open workspace, by id.
pub(crate) fn grants(state: &AppState) -> BTreeMap<String, Grant> {
    state
        .store()
        .and_then(|s| s.account())
        .and_then(|account| state.files.get(&grants_key(&account)))
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub(crate) fn set_grants(state: &AppState, grants: &BTreeMap<String, Grant>) -> Result<(), String> {
    let account = state
        .store()
        .and_then(|s| s.account())
        .ok_or("no workspace is open")?;
    let text = serde_json::to_string(grants).map_err(|e| e.to_string())?;
    state
        .files
        .set(&grants_key(&account), &text)
        .map_err(|e| e.0)
}

/// Why `id` did not start, if it did not.
pub(crate) fn failure(state: &AppState, id: &str) -> Option<String> {
    state.extensions.failed.borrow().get(id).cloned()
}

/// The app, for the Extensions settings group.
pub(crate) fn app() -> Option<Rc<AppState>> {
    STATE.with(|s| s.borrow().upgrade())
}

/// Starts the installed extensions turned on in the open workspace whose
/// manifests ask for no more than was granted; one that no longer loads is
/// recorded as failed.
pub(crate) fn start(state: &AppState) {
    stop(state);
    state.extensions.failed.borrow_mut().clear();
    let grants = grants(state);
    for bundle in aquamarine_ext::installed(&state.extensions.dir) {
        match bundle {
            Ok(bundle) => {
                let granted = grants.get(&bundle.manifest.id);
                if granted.is_some_and(|g| g.covers(&bundle.manifest)) {
                    run(state, bundle);
                }
            }
            Err((id, e)) => {
                eprintln!("aquamarine: the extension {id} did not load: {e}");
                state
                    .extensions
                    .failed
                    .borrow_mut()
                    .insert(id, e.to_string());
            }
        }
    }
}

/// Stops every extension and clears what they drew.
pub(crate) fn stop(state: &AppState) {
    for extension in state.extensions.running.borrow_mut().drain(..) {
        extension.stop();
    }
    let renderer = state.extensions.renderer.borrow();
    for (_, drawn) in state.extensions.panes.borrow_mut().drain() {
        if let (Some(renderer), Some(view)) = (renderer.as_ref(), drawn.view) {
            renderer.remove(view);
        }
    }
}

/// Starts `bundle`, replacing a running copy; one that fails to start or
/// throws while loading is recorded as failed.
pub(crate) fn run(state: &AppState, bundle: Bundle) {
    let id = bundle.manifest.id.clone();
    halt(state, &id);
    match Extension::start(bundle, Arc::new(AppHost)) {
        Ok(extension) => {
            let loaded = id.clone();
            extension.loaded(move |result| {
                later(move |state| {
                    if let Err(e) = result {
                        eprintln!("aquamarine: the extension {loaded} failed to start: {e}");
                        state
                            .extensions
                            .failed
                            .borrow_mut()
                            .insert(loaded, e.to_string());
                    }
                    crate::workspace::extensions_changed(state);
                });
            });
            state.extensions.running.borrow_mut().push(extension);
        }
        Err(e) => {
            eprintln!("aquamarine: the extension {id} did not start: {e}");
            state
                .extensions
                .failed
                .borrow_mut()
                .insert(id, e.to_string());
        }
    }
}

/// Stops `id` if it runs; its widgets show it is not running.
pub(crate) fn halt(state: &AppState, id: &str) {
    state.extensions.failed.borrow_mut().remove(id);
    state.extensions.running.borrow_mut().retain(|e| {
        let keep = e.manifest().id != id;
        if !keep {
            e.stop();
        }
        keep
    });
}

/// The widgets running extensions offer, as tray kinds and names.
pub(crate) fn tray(state: &AppState) -> Vec<(String, String)> {
    state
        .extensions
        .running
        .borrow()
        .iter()
        .flat_map(|e| {
            let id = e.manifest().id.clone();
            e.registrations()
                .widgets
                .into_iter()
                .map(move |w| (format!("{PREFIX}{id}:{}", w.id), w.name))
        })
        .collect()
}

fn split(kind: &str) -> Option<(&str, &str)> {
    kind.strip_prefix(PREFIX)?.split_once(':')
}

/// An extension widget's name, while its extension runs.
pub(crate) fn widget_name(state: &AppState, kind: &str) -> Option<String> {
    let (id, widget) = split(kind)?;
    let extension = state.extensions.find(id)?;
    extension
        .registrations()
        .widgets
        .into_iter()
        .find(|w| w.id == widget)
        .map(|w| w.name)
}

/// The renderer's view number for pane `pane`'s extension widget `kind`, or
/// `None` until it has drawn. Asks the extension to draw again when the
/// widget or the open page changed, or after `redraw`.
pub(crate) fn widget_view(
    state: &AppState,
    pane: u64,
    kind: &str,
    open: Option<&str>,
) -> Result<Option<i32>, &'static str> {
    let not_running = "This widget's extension is not running.";
    let (id, widget) = split(kind).ok_or(not_running)?;
    let extension = state.extensions.find(id).ok_or(not_running)?;
    let key = format!("{kind}|{}", open.unwrap_or(""));
    let mut panes = state.extensions.panes.borrow_mut();
    let drawn = panes.entry(pane).or_insert(Drawn {
        key: String::new(),
        view: None,
    });
    if drawn.key != key {
        drawn.key = key.clone();
        let context = widget_context(state, open);
        let name = widget.to_string();
        extension.render_widget(widget, &context, move |tree| {
            later(move |state| show(state, pane, &key, &name, tree));
        });
    }
    Ok(drawn.view)
}

/// Forgets what panes other than `panes` drew, after they closed or
/// switched to an app widget.
pub(crate) fn keep(state: &AppState, panes: &[u64]) {
    let renderer = state.extensions.renderer.borrow();
    state.extensions.panes.borrow_mut().retain(|pane, drawn| {
        let kept = panes.contains(pane);
        if let (false, Some(renderer), Some(view)) = (kept, renderer.as_ref(), drawn.view) {
            renderer.remove(view);
        }
        kept
    });
}

/// Every extension widget draws again on its next layout.
pub(crate) fn redraw(state: &AppState) {
    for drawn in state.extensions.panes.borrow_mut().values_mut() {
        drawn.key.clear();
    }
    for extension in state.extensions.running.borrow().iter() {
        extension.notify(&aquamarine_ext::Notice::Changed);
    }
}

fn widget_context(state: &AppState, open: Option<&str>) -> WidgetContext {
    let note = open
        .and_then(|id| state.store()?.page(id))
        .filter(|p| !p.locked())
        .map(|p| note(&p, true));
    WidgetContext {
        view: View {
            route: open.map_or(String::new(), |id| format!("page/{id}")),
            page_id: open.map(str::to_string),
        },
        note,
        size: SIZE,
    }
}

fn show(state: &Rc<AppState>, pane: u64, key: &str, widget: &str, tree: Result<Node, Error>) {
    let tree = tree.unwrap_or_else(|e| {
        let text = json!({ "notice": { "kind": "error", "text": e.to_string() } });
        Node::from_value(&text).unwrap_or_else(|_| fallback())
    });
    {
        let renderer = state.extensions.renderer.borrow();
        let Some(renderer) = renderer.as_ref() else {
            return;
        };
        let mut panes = state.extensions.panes.borrow_mut();
        // A newer request for this pane, or the pane went.
        let Some(drawn) = panes.get_mut(&pane).filter(|d| d.key == key) else {
            return;
        };
        match drawn.view {
            Some(view) => {
                renderer.replace(view, &tree);
            }
            None => {
                let kind = key.split('|').next().unwrap_or("").to_string();
                let widget = widget.to_string();
                drawn.view = Some(renderer.show(&tree, move |event| {
                    let (kind, widget) = (kind.clone(), widget.clone());
                    later(move |state| used(state, pane, &kind, &widget, &event));
                }));
            }
        }
    }
    crate::workspace::extensions_changed(state);
}

fn fallback() -> Node {
    Node::from_json(r#"{ "text": { "text": "This widget could not be shown." } }"#)
        .expect("a valid tree")
}

fn used(state: &Rc<AppState>, pane: u64, kind: &str, widget: &str, event: &Event) {
    let Some((id, _)) = split(kind) else { return };
    let Some(extension) = state.extensions.find(id) else {
        return;
    };
    extension.widget_event(widget, event, SIZE, move |result| {
        later(move |state| {
            if let Err(e) = result {
                eprintln!("aquamarine: an extension's action failed: {e}");
            }
            if let Some(drawn) = state.extensions.panes.borrow_mut().get_mut(&pane) {
                drawn.key.clear();
            }
            crate::workspace::extensions_changed(state);
        });
    });
}

/// Runs `f` on the event loop with the app, if it is still open.
fn later(f: impl FnOnce(&Rc<AppState>) + Send + 'static) {
    let _ = slint::invoke_from_event_loop(move || {
        if let Some(state) = STATE.with(|s| s.borrow().upgrade()) {
            f(&state);
        }
    });
}

/// Answers calls on the event loop, where the store lives, and waits for
/// the answer on the extension's thread.
struct AppHost;

impl Host for AppHost {
    fn call(&self, call: Call) -> Result<Value, String> {
        let deadline = call.deadline;
        let (tx, rx) = mpsc::channel();
        later(move |state| {
            let _ = tx.send(answer(state, call));
        });
        let wait = deadline.saturating_duration_since(Instant::now());
        rx.recv_timeout(wait)
            .unwrap_or_else(|_| Err("the app did not answer in time".into()))
    }
}

fn note(page: &aquamarine_core::store::NotePage, with_body: bool) -> Value {
    let mut value = json!({
        "id": page.id(),
        "title": page.title().unwrap_or(""),
        "tags": page.fields.tags,
        "updated_at": page.fields.updated_at,
    });
    if with_body {
        value["body"] = page.body().map_or(Value::Null, |b| Value::String(b.into()));
    }
    value
}

fn arg(call: &Call, i: usize) -> Result<&str, String> {
    call.args
        .get(i)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{} needs a text argument", call.method))
}

/// The methods this app answers so far; the rest fail with a message.
fn answer(state: &Rc<AppState>, call: Call) -> Result<Value, String> {
    let store = state.store().ok_or("no workspace is open")?;
    let notes = || {
        store
            .pages()
            .into_iter()
            .filter(|p| p.is_note() && !p.locked())
    };
    let settings_key = || settings_key(&store.account().unwrap_or_default(), &call.extension);
    match call.method.as_str() {
        "notes.list" => Ok(Value::Array(notes().map(|p| note(&p, false)).collect())),
        "notes.get" => {
            let id = arg(&call, 0)?;
            notes()
                .find(|p| p.id() == id)
                .map(|p| note(&p, true))
                .ok_or_else(|| "not found".into())
        }
        "notes.search" => {
            let query = arg(&call, 0)?.to_lowercase();
            Ok(Value::Array(
                notes()
                    .filter(|p| {
                        p.title().unwrap_or("").to_lowercase().contains(&query)
                            || p.body().unwrap_or("").to_lowercase().contains(&query)
                    })
                    .map(|p| note(&p, false))
                    .collect(),
            ))
        }
        "tasks.list" => Ok(to_json(&store.tasks())),
        "tasks.get" => store
            .task(arg(&call, 0)?)
            .map(|t| to_json(&t))
            .ok_or_else(|| "not found".into()),
        "workspace.info" => {
            let me = store.me().ok_or("the workspace has not loaded yet")?;
            Ok(
                json!({ "name": me.account.name, "user": me.user.name, "timezone": me.account.preferences.get("timezone") }),
            )
        }
        "workspace.view" => {
            let route = state.shell.route();
            let page = match &route {
                Route::Page(id) => Some(id.clone()),
                _ => None,
            };
            Ok(json!({ "route": route.path(), "pageId": page }))
        }
        "workspace.open" => {
            crate::shell::navigate(state, Route::parse(arg(&call, 0)?));
            Ok(Value::Null)
        }
        "settings.get" => Ok(state
            .files
            .get(&settings_key())
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_else(|| json!({}))),
        "settings.set" => {
            let values = call.args.first().cloned().unwrap_or_else(|| json!({}));
            state
                .files
                .set(&settings_key(), &values.to_string())
                .map_err(|e| e.0)?;
            Ok(values)
        }
        method => Err(format!(
            "{method} is not available in this version of the app yet"
        )),
    }
}

fn to_json(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}
