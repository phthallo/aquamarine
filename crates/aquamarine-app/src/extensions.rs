//! Installed extensions: started from the data folder when a workspace
//! opens, answering their `aquamarine.*` calls from the store, and shown in
//! panes as `ext:<extension>:<widget>` widgets through the kit's extension
//! renderer.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::rc::{Rc, Weak};
use std::sync::{Arc, Mutex, PoisonError, mpsc};
use std::time::Instant;

use aquamarine_core::crypto;
use aquamarine_core::store::{Encryption, Keys, Method, uuid};
use aquamarine_ext::{Bundle, Call, Error, Extension, Host, Size, View, WidgetContext};
use aquamarine_kit::extension::{Event, ExtensionHost, Node};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use zeroize::Zeroizing;

use crate::keychain::Keychain;
use crate::route::Route;
use crate::{AppState, AppStore, AppWindow};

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
    later: Later,
    /// Taken by [`connect`], which runs what [`Later`] sends.
    jobs: RefCell<Option<UnboundedReceiver<Job>>>,
}

type Job = Box<dyn FnOnce(&Rc<AppState>) + Send>;

/// Sends work from the extensions' threads to the event loop, where the app
/// lives.
#[derive(Clone)]
struct Later(UnboundedSender<Job>);

impl Later {
    /// Runs `f` on the event loop with the app, if it is still open.
    fn run(&self, f: impl FnOnce(&Rc<AppState>) + Send + 'static) {
        let _ = self.0.unbounded_send(Box::new(f));
    }
}

struct Drawn {
    key: String,
    view: Option<i32>,
}

impl Extensions {
    pub(crate) fn new(dir: PathBuf) -> Extensions {
        let (later, jobs) = unbounded();
        Extensions {
            dir,
            running: RefCell::default(),
            failed: RefCell::default(),
            renderer: RefCell::default(),
            panes: RefCell::default(),
            later: Later(later),
            jobs: RefCell::new(Some(jobs)),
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
    if let Some(mut jobs) = state.extensions.jobs.take() {
        let app = Rc::downgrade(state);
        state.spawn(async move {
            while let Ok(job) = jobs.recv().await {
                let Some(state) = app.upgrade() else { return };
                job(&state);
            }
        });
    }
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
    let later = state.extensions.later.clone();
    let host = AppHost {
        later: later.clone(),
        keychain: state.keychain.borrow().clone(),
        slot: state
            .store()
            .and_then(|s| s.account())
            .map(|account| token_slot(&account, &id)),
        token: Mutex::default(),
    };
    match Extension::start(bundle, Arc::new(host)) {
        Ok(extension) => {
            let loaded = id.clone();
            extension.loaded(move |result| {
                later.run(move |state| {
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

/// Removes the extension's registration and its tools from the server,
/// best effort; one already gone counts as removed.
pub(crate) async fn unregister(store: &AppStore, id: &str) {
    match store.uninstall_extension(id).await {
        Err(e) if e.status != 404 => {
            eprintln!(
                "aquamarine: the server did not unregister the extension {id}: {}",
                e.message
            );
        }
        _ => {}
    }
}

/// Before the session goes: stops the extensions and forgets their grants,
/// then the returned work revokes each extension token's session,
/// unregisters the extension and clears its keychain slot, best effort.
pub(crate) fn sign_out(state: &AppState) -> impl Future<Output = ()> + 'static {
    stop(state);
    let grants = grants(state);
    let store = state.store();
    let account = store.as_ref().and_then(|s| s.account());
    if let Some(account) = &account
        && !grants.is_empty()
    {
        state.files.remove(&grants_key(account));
    }
    let keychain = state.keychain.borrow().clone();
    async move {
        let (Some(store), Some(account)) = (store, account) else {
            return;
        };
        let slots: Vec<String> = grants.keys().map(|id| token_slot(&account, id)).collect();
        std::thread::spawn(move || {
            for slot in slots {
                let _ = keychain.delete(&slot);
            }
        });
        for (id, grant) in &grants {
            match store.delete_device(&grant.session).await {
                Err(e) if e.status != 404 => {
                    eprintln!(
                        "aquamarine: the extension {id}'s session was not revoked: {}",
                        e.message
                    );
                }
                _ => {}
            }
            unregister(&store, id).await;
        }
    }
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
        let later = state.extensions.later.clone();
        extension.render_widget(widget, &context, move |tree| {
            later.run(move |state| show(state, pane, &key, &name, tree));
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
                let later = state.extensions.later.clone();
                drawn.view = Some(renderer.show(&tree, move |event| {
                    let (kind, widget) = (kind.clone(), widget.clone());
                    later.run(move |state| used(state, pane, &kind, &widget, &event));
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
    let later = state.extensions.later.clone();
    extension.widget_event(widget, event, SIZE, move |result| {
        later.run(move |state| {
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

/// Methods answered from the device's copy of the workspace. The rest go
/// to the server with the extension's own token.
const LOCAL: &[&str] = &[
    "notes.list",
    "notes.get",
    "notes.search",
    "tasks.list",
    "tasks.get",
    "routines.list",
    "routines.get",
    "tags.list",
    "workspace.info",
    "workspace.layout",
    "workspace.view",
    "workspace.open",
    "settings.get",
    "settings.set",
];

/// Answers calls on the event loop, where the store lives, and waits for
/// the answer on the extension's thread.
struct AppHost {
    later: Later,
    keychain: Arc<dyn Keychain>,
    /// The extension's keychain slot; `None` when no workspace was open.
    slot: Option<String>,
    /// Read from the keychain on the first call that needs it.
    token: Mutex<Option<Zeroizing<String>>>,
}

impl AppHost {
    /// Runs on the extension's thread, since the keychain may wait to be
    /// unlocked.
    fn token(&self) -> Result<Zeroizing<String>, String> {
        let mut cached = self.token.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(token) = cached.as_ref() {
            return Ok(token.clone());
        }
        let missing = "This extension has no token on this device. Turn it off and on again under Settings, Extensions.";
        let slot = self.slot.as_deref().ok_or(missing)?;
        let token = self
            .keychain
            .get(slot)
            .map_err(|e| e.message().to_string())?
            .map(Zeroizing::new)
            .ok_or(missing)?;
        *cached = Some(token.clone());
        Ok(token)
    }
}

impl Host for AppHost {
    fn call(&self, call: Call) -> Result<Value, String> {
        let deadline = call.deadline;
        let token = if LOCAL.contains(&call.method.as_str()) {
            None
        } else {
            Some(self.token()?)
        };
        let (tx, rx) = mpsc::channel();
        self.later.run(move |state| {
            let app = state.clone();
            state.spawn(async move {
                let _ = tx.send(answer(&app, call, token).await);
            });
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

fn arg(call: &Call, i: usize) -> &Value {
    call.args.get(i).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, what: &str) -> Result<&'a str, String> {
    value
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("{what} must be a non-empty string"))
}

fn object<'a>(value: &'a Value, what: &str) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("{what} must be an object"))
}

/// The fields of object `value` named in `keys`.
fn pick(value: &Value, keys: &[&str], what: &str) -> Result<Map<String, Value>, String> {
    let source = object(value, what)?;
    Ok(keys
        .iter()
        .filter_map(|k| source.get(*k).map(|v| (k.to_string(), v.clone())))
        .collect())
}

/// Ids go into request paths, so only a UUID passes.
fn record_id(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| is_uuid(s))
        .ok_or_else(|| "id must be a record id".into())
}

fn is_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

const NOT_FOUND: &str = "not found";
const SEALED_NOTES: &str = "This workspace encrypts its notes end to end, which extensions cannot write in this version of the app yet.";
const SEALED_EVENTS: &str = "This workspace encrypts its calendar end to end, which extensions cannot write in this version of the app yet.";
const SEALED_RECORDS: &str = "This collection is encrypted end to end, which extensions cannot open in this version of the app yet.";
const TASK_FIELDS: &[&str] = &[
    "title",
    "notes",
    "due_on",
    "scheduled_at",
    "priority",
    "project_id",
    "tags",
];
const EVENT_FIELDS: &[&str] = &[
    "title",
    "starts_at",
    "ends_at",
    "all_day",
    "location",
    "meeting_url",
    "recurrence",
    "record_id",
    "tags",
];
/// Writes the device's copy of the workspace also holds, so a sync follows.
const SYNCED: &[&str] = &[
    "notes.create",
    "notes.update",
    "tasks.create",
    "tasks.update",
    "tasks.complete",
    "tasks.reopen",
    "routines.start",
    "calendar.create",
    "calendar.update",
    "calendar.delete",
];
const IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_FILE_BYTES: usize = 1024 * 1024;

async fn answer(
    state: &Rc<AppState>,
    call: Call,
    token: Option<Zeroizing<String>>,
) -> Result<Value, String> {
    let store = state.store().ok_or("no workspace is open")?;
    let Some(token) = token else {
        return local(state, &store, &call);
    };
    let server = Server {
        store: &store,
        token: &token,
    };
    let answer = remote(state, &server, &call).await;
    if answer.is_ok() && SYNCED.contains(&call.method.as_str()) {
        crate::shell::sync(state);
    }
    answer
}

/// The server, as one extension: every request carries its token.
struct Server<'a> {
    store: &'a AppStore,
    token: &'a str,
}

impl Server<'_> {
    async fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, String> {
        let query: Vec<(&str, &str)> = query.iter().map(|(k, v)| (*k, v.as_str())).collect();
        self.store
            .request_as(self.token, method, path, &query, body.as_ref())
            .await
            .map_err(|e| {
                if e.status == 404 {
                    NOT_FOUND.to_string()
                } else {
                    e.message
                }
            })
    }
}

async fn remote(state: &AppState, server: &Server<'_>, call: &Call) -> Result<Value, String> {
    let ext = call.extension.as_str();
    let a = |i| arg(call, i);
    let records = || format!("/extensions/{ext}/records/{}", a(0).as_str().unwrap_or(""));
    let files = format!("/extensions/{ext}/files");
    match call.method.as_str() {
        "notes.mentioning" => {
            let reference = format!("{ext}/{}", record_id(a(0))?);
            let mut pages = server
                .send(Method::Get, "/pages", &[("reference", reference)], None)
                .await?;
            for page in pages.as_array_mut().into_iter().flatten() {
                if let Some(page) = page.as_object_mut() {
                    page.remove("body");
                }
            }
            Ok(pages)
        }
        "notes.create" => {
            plain(state.keys.pages(), SEALED_NOTES)?;
            let note = pick(a(0), &["title", "body"], "note")?;
            let title = text(note.get("title").unwrap_or(&Value::Null), "title")?;
            let body = note.get("body").and_then(Value::as_str).unwrap_or("");
            let page = json!({ "title": title, "body": body });
            server.send(Method::Post, "/pages", &[], Some(page)).await
        }
        "notes.update" => {
            plain(state.keys.pages(), SEALED_NOTES)?;
            let path = format!("/pages/{}", record_id(a(0))?);
            let changes = pick(a(1), &["title", "body", "tag_names"], "changes")?;
            let changes = Some(Value::Object(changes));
            server.send(Method::Patch, &path, &[], changes).await
        }
        "tasks.create" => {
            let task = pick(a(0), TASK_FIELDS, "task")?;
            text(task.get("title").unwrap_or(&Value::Null), "title")?;
            let task = Some(Value::Object(task));
            server.send(Method::Post, "/tasks", &[], task).await
        }
        "tasks.update" => {
            let path = format!("/tasks/{}", record_id(a(0))?);
            let changes = Some(Value::Object(pick(a(1), TASK_FIELDS, "changes")?));
            server.send(Method::Patch, &path, &[], changes).await
        }
        "tasks.complete" | "tasks.reopen" => {
            let action = call.method.trim_start_matches("tasks.");
            let path = format!("/tasks/{}/{action}", record_id(a(0))?);
            server.send(Method::Post, &path, &[], None).await
        }
        "routines.start" => {
            let path = format!("/routines/{}/runs", record_id(a(0))?);
            server.send(Method::Post, &path, &[], None).await
        }
        "calendar.list" => {
            let mut query = vec![("extension_id", ext.to_string())];
            if !a(0).is_null() {
                let options = object(a(0), "options")?;
                if let Some(record) = options.get("record_id").filter(|v| !v.is_null()) {
                    query.push(("record_id", record_id(record)?.to_string()));
                }
            }
            server
                .send(Method::Get, "/calendar_events", &query, None)
                .await
        }
        "calendar.create" => {
            plain(state.keys.events(), SEALED_EVENTS)?;
            let mut event = event_attrs(a(0))?;
            text(event.get("title").unwrap_or(&Value::Null), "title")?;
            for field in ["location", "meeting_url"] {
                event.entry(field).or_insert_with(|| json!(""));
            }
            event.insert("extension_id".into(), json!(ext));
            let event = Some(Value::Object(event));
            server
                .send(Method::Post, "/calendar_events", &[], event)
                .await
        }
        "calendar.update" | "calendar.delete" => {
            let id = record_id(a(0))?;
            let path = format!("/calendar_events/{id}");
            let answer = if call.method == "calendar.delete" {
                server.send(Method::Delete, &path, &[], None).await
            } else {
                plain(state.keys.events(), SEALED_EVENTS)?;
                let changes = Some(Value::Object(event_attrs(a(1))?));
                server.send(Method::Patch, &path, &[], changes).await
            };
            answer.map_err(|e| {
                if e == NOT_FOUND {
                    format!("{ext} has no event \"{id}\"")
                } else {
                    e
                }
            })
        }
        "records.list" => {
            let mut query = Vec::new();
            if !a(1).is_null() {
                let options = object(a(1), "options")?;
                if let Some(q) = options.get("query").and_then(Value::as_str) {
                    query.push(("query", q.to_string()));
                }
                if let Some(filter) = options.get("filter").filter(|v| !v.is_null()) {
                    let filter = Value::Object(object(filter, "filter")?.clone());
                    query.push(("filter", filter.to_string()));
                }
                for key in ["limit", "offset"] {
                    if let Some(n) = options.get(key).and_then(Value::as_i64) {
                        query.push((key, n.to_string()));
                    }
                }
            }
            let rows = server.send(Method::Get, &records(), &query, None).await?;
            let mut listed = rows.as_array().into_iter().flatten();
            if listed.any(|row| row.get("ciphertext").is_some()) {
                return Err(SEALED_RECORDS.into());
            }
            Ok(rows)
        }
        "records.get" => {
            let path = format!("{}/{}", records(), record_id(a(1))?);
            opened(server.send(Method::Get, &path, &[], None).await?)
        }
        "records.create" => {
            let data = json!({ "data": object(a(1), "data")? });
            opened(
                server
                    .send(Method::Post, &records(), &[], Some(data))
                    .await?,
            )
        }
        "records.update" => {
            let path = format!("{}/{}", records(), record_id(a(1))?);
            let data = json!({ "data": object(a(2), "data")? });
            opened(server.send(Method::Patch, &path, &[], Some(data)).await?)
        }
        "records.delete" => {
            let path = format!("{}/{}", records(), record_id(a(1))?);
            server.send(Method::Delete, &path, &[], None).await?;
            Ok(Value::Null)
        }
        "files.put" => {
            let (id, ciphertext, handle) = seal_image(ext, a(0))?;
            let file = json!({ "id": id, "ciphertext": ciphertext });
            server.send(Method::Post, &files, &[], Some(file)).await?;
            Ok(json!(handle))
        }
        "files.get" => {
            let (id, key) = file_handle(a(0))?;
            let path = format!("{files}/{id}");
            let row = server.send(Method::Get, &path, &[], None).await?;
            open_image(ext, &id, &key, &row).map(Value::String)
        }
        "files.delete" => {
            let (id, _) = file_handle(a(0))?;
            let path = format!("{files}/{id}");
            server.send(Method::Delete, &path, &[], None).await?;
            Ok(Value::Null)
        }
        method => Err(format!(
            "{method} is not available in this version of the app yet"
        )),
    }
}

fn plain<T>(encryption: Encryption<T>, sealed: &str) -> Result<(), String> {
    match encryption {
        Encryption::Plain => Ok(()),
        Encryption::Sealed(_) => Err(sealed.into()),
    }
}

/// A record row, unless the device would have to open it.
fn opened(row: Value) -> Result<Value, String> {
    if row.get("ciphertext").is_some() {
        Err(SEALED_RECORDS.into())
    } else {
        Ok(row)
    }
}

fn event_attrs(value: &Value) -> Result<Map<String, Value>, String> {
    let event = pick(value, EVENT_FIELDS, "event")?;
    match event.get("recurrence") {
        None | Some(Value::Null) => {}
        Some(Value::String(r)) if r == "yearly" => {}
        Some(_) => return Err("recurrence must be \"yearly\" or null".into()),
    }
    if let Some(record) = event.get("record_id").filter(|v| !v.is_null()) {
        record_id(record)?;
    }
    Ok(event)
}

fn file_aad(extension: &str, id: &str) -> String {
    format!("file|{extension}|{id}")
}

/// Images are encrypted under a key of their own, which lives only in the
/// handle `<file id>#<key>` the extension keeps.
fn seal_image(extension: &str, image: &Value) -> Result<(String, String, String), String> {
    let bad = "the image must be a base64 data: URL of a PNG, JPEG, WebP or GIF";
    let (mime, data) = image
        .as_str()
        .and_then(|s| s.strip_prefix("data:"))
        .and_then(|s| s.split_once(";base64,"))
        .filter(|(mime, _)| IMAGE_TYPES.contains(mime))
        .ok_or(bad)?;
    let body = STANDARD.decode(data).map_err(|_| bad)?;
    if body.len() > MAX_FILE_BYTES {
        return Err("the image is larger than 1 MB".into());
    }
    let mut plain = Zeroizing::new(format!("{mime}\n").into_bytes());
    plain.extend_from_slice(&body);
    let id = uuid();
    let key = crypto::random::<{ crypto::KEY_BYTES }>();
    let ciphertext = crypto::encrypt(&*key, &plain, &file_aad(extension, &id))
        .map_err(|_| "the image could not be encrypted")?;
    let handle = format!("{id}#{}", crypto::encode(&*key));
    Ok((id, ciphertext, handle))
}

fn file_handle(value: &Value) -> Result<(String, Zeroizing<Vec<u8>>), String> {
    let bad = || "not a file handle from files.put".to_string();
    let (id, key) = value
        .as_str()
        .and_then(|h| h.split_once('#'))
        .ok_or_else(bad)?;
    let key = crypto::decode(key).map_err(|_| bad())?;
    if !is_uuid(id) || key.len() != crypto::KEY_BYTES {
        return Err(bad());
    }
    Ok((id.to_lowercase(), Zeroizing::new(key)))
}

fn open_image(extension: &str, id: &str, key: &[u8], row: &Value) -> Result<String, String> {
    let not_image = "the file is not an image";
    let ciphertext = row
        .get("ciphertext")
        .and_then(Value::as_str)
        .ok_or(not_image)?;
    let plain = crypto::decrypt(key, ciphertext, &file_aad(extension, id))
        .map_err(|_| "the file could not be opened")?;
    let split = plain.iter().position(|b| *b == b'\n').ok_or(not_image)?;
    let mime = std::str::from_utf8(&plain[..split])
        .ok()
        .filter(|m| IMAGE_TYPES.contains(m))
        .ok_or(not_image)?;
    Ok(format!(
        "data:{mime};base64,{}",
        STANDARD.encode(&plain[split + 1..])
    ))
}

/// What the device's copy of the workspace answers.
fn local(state: &Rc<AppState>, store: &AppStore, call: &Call) -> Result<Value, String> {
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
            let id = text(arg(call, 0), "id")?;
            notes()
                .find(|p| p.id() == id)
                .map(|p| note(&p, true))
                .ok_or_else(|| NOT_FOUND.into())
        }
        "notes.search" => {
            let query = text(arg(call, 0), "query")?.to_lowercase();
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
        "tasks.list" => {
            let (done, open): (Vec<_>, Vec<_>) =
                store.tasks().into_iter().partition(|t| t.status == "done");
            Ok(to_json(&[open, done].concat()))
        }
        "tasks.get" => store
            .task(text(arg(call, 0), "id")?)
            .map(|t| to_json(&t))
            .ok_or_else(|| "no such task".into()),
        "routines.list" => Ok(to_json(&store.routines())),
        "routines.get" => {
            let id = text(arg(call, 0), "id")?;
            store
                .routines()
                .into_iter()
                .find(|r| r.id == id)
                .map(|r| to_json(&r))
                .ok_or_else(|| "no such routine".into())
        }
        "tags.list" => {
            let mut counts: BTreeMap<String, u64> = BTreeMap::new();
            let tasks = store.tasks().into_iter().flat_map(|t| t.tags);
            for tag in notes().flat_map(|p| p.fields.tags).chain(tasks) {
                *counts.entry(tag).or_default() += 1;
            }
            let mut counts: Vec<_> = counts.into_iter().collect();
            // Stable, so equal counts stay in name order.
            counts.sort_by(|a, b| b.1.cmp(&a.1));
            Ok(counts
                .into_iter()
                .map(|(name, count)| json!({ "name": name, "count": count }))
                .collect())
        }
        "workspace.layout" => Ok(store
            .me()
            .and_then(|me| me.account.preferences.get("layout").cloned())
            .unwrap_or(Value::Null)),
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
            crate::shell::navigate(state, Route::parse(text(arg(call, 0), "route")?));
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

/// The community extensions run in the real runtime with this host, signed
/// in against a fake server.
#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::rc::Rc;
    use std::sync::{Arc, mpsc};
    use std::time::{Duration, Instant};

    use aquamarine_core::store::{Method, Request, Response, Unreachable};
    use aquamarine_kit::extension::Event;
    use serde_json::{Value, json};

    use crate::api::{Backend, Reply};
    use crate::browser::Browser;
    use crate::keychain::{Keychain, MemoryKeychain};
    use crate::picker::{Picked, PickedFile, Picker};
    use crate::storage::Files;
    use crate::{App, Config};

    const SERVER: &str = "https://notes.test";
    const PERSON: &str = "0b5c3a52-7d1e-4f0a-9c55-3f1d2e4a6b70";
    const RECIPE: &str = "5e2f8c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b";

    /// Answers the paths in `answers`; anything else, such as the shell's
    /// sync, is unreachable.
    struct Server {
        answers: Vec<(Method, String, Value)>,
        /// Each answered request's method, path and bearer token.
        log: RefCell<Vec<(Method, String, String)>>,
    }

    impl Backend for Server {
        fn send(&self, server: &str, request: Request) -> Reply {
            let found = self
                .answers
                .iter()
                .find(|(m, p, _)| *m == request.method && *p == request.path)
                .filter(|_| server == SERVER);
            let answer = match found {
                Some((_, _, body)) => {
                    self.log
                        .borrow_mut()
                        .push((request.method, request.path, request.token));
                    Ok(Response {
                        status: 200,
                        body: body.to_string(),
                    })
                }
                None => Err(Unreachable),
            };
            Box::pin(async move { answer })
        }

        fn get(&self, _url: &str) -> Reply {
            Box::pin(async { Err(Unreachable) })
        }
    }

    struct Nothing;

    impl Browser for Nothing {
        fn open(&self, _url: &str) -> Result<(), String> {
            Ok(())
        }
    }

    impl Picker for Nothing {
        fn files(&self, _: &str, _: &[&str]) -> Picked<Result<Vec<PickedFile>, String>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn folder(&self, _: &str) -> Picked<Option<PathBuf>> {
            Box::pin(async { None })
        }
        fn save_bytes(
            &self,
            _: &str,
            _: &str,
            _: Vec<u8>,
        ) -> Picked<Result<Option<String>, String>> {
            Box::pin(async { Ok(None) })
        }
    }

    struct Dir(PathBuf);

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The app signed in to workspace "a1" with community extension `id`
    /// installed and turned on with the token "ext-token-<id>".
    fn running(
        id: &str,
        answers: Vec<(Method, String, Value)>,
    ) -> (Dir, Rc<Server>, aquamarine_kit_render::Live<App>) {
        let dir =
            std::env::temp_dir().join(format!("aquamarine-ext-host-{id}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let dir = Dir(dir);
        let community = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../community");
        let folder = dir.0.join("extensions").join(id);
        std::fs::create_dir_all(&folder).unwrap();
        for file in ["manifest.json", "main.js"] {
            std::fs::copy(community.join(id).join(file), folder.join(file)).unwrap();
        }
        let manifest: Value =
            serde_json::from_str(&std::fs::read_to_string(folder.join("manifest.json")).unwrap())
                .unwrap();
        let files = Files::new(&dir.0);
        let server_file = json!({ "address": SERVER, "github": false, "email": true });
        files.set("server", &server_file.to_string()).unwrap();
        let grants = json!({ id: { "session": "s1", "scopes": manifest["scopes"] } });
        files
            .set("extensions_enabled_a1", &grants.to_string())
            .unwrap();
        let keychain = MemoryKeychain::default();
        let session = json!({ "token": "device-token", "account": "a1" });
        keychain.set("session", &session.to_string()).unwrap();
        keychain
            .set(&super::token_slot("a1", id), &format!("ext-token-{id}"))
            .unwrap();
        let server = Rc::new(Server {
            answers,
            log: RefCell::default(),
        });
        let backend = server.clone();
        let app = aquamarine_kit_render::live(|| {
            App::new(Config {
                data_dir: dir.0.clone(),
                files,
                backend,
                keychain: Arc::new(keychain),
                browser: Rc::new(Nothing),
                picker: Rc::new(Nothing),
                os: aquamarine_kit::shortcuts::Os::Linux,
            })
        })
        .unwrap();
        wait("the extension to load", || {
            super::app()
                .and_then(|state| state.extensions.find(id))
                .is_some_and(|e| !e.registrations().views.is_empty())
        });
        (dir, server, app)
    }

    fn wait(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done() {
            aquamarine_kit_render::run_pending().unwrap();
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// Waits for `rx` while the event loop answers the extension's calls.
    fn answered<T>(rx: mpsc::Receiver<T>) -> T {
        let mut answer = None;
        wait("the extension", || {
            answer = answer.take().or_else(|| rx.try_recv().ok());
            answer.is_some()
        });
        answer.unwrap()
    }

    fn rendered(id: &str, view: &str, path: &str) -> String {
        let extension = super::app().unwrap().extensions.find(id).unwrap();
        let (tx, rx) = mpsc::channel();
        extension.render_view(view, path, aquamarine_ext::Size::Medium, move |tree| {
            let _ = tx.send(tree.map(|t| format!("{t:?}")).map_err(|e| e.to_string()));
        });
        answered(rx).unwrap()
    }

    fn path(method: Method, path: &str) -> (Method, String) {
        (method, path.to_string())
    }

    #[test]
    fn people_saves_a_person_and_reads_their_calendar_with_its_own_token() {
        let created = json!({
            "id": PERSON, "extension_id": "people", "collection": "people",
            "created_at": "2026-11-14T09:00:00Z", "updated_at": "2026-11-14T09:00:00Z",
            "data": { "name": "Ada" },
        });
        let events = format!("/calendar_events?extension_id=people&record_id={PERSON}");
        let (_dir, server, _app) = running(
            "people",
            vec![
                (
                    Method::Get,
                    "/extensions/people/records/people".into(),
                    json!([]),
                ),
                (
                    Method::Post,
                    "/extensions/people/records/people".into(),
                    created,
                ),
                (Method::Get, events.clone(), json!([])),
            ],
        );
        rendered("people", "people", "new");

        let extension = super::app().unwrap().extensions.find("people").unwrap();
        let save = Event {
            node: "/form".into(),
            action: "save".into(),
            value: json!({ "full_name": "Ada" }).to_string(),
        };
        let (tx, rx) = mpsc::channel();
        extension.view_event("people", "new", &save, move |outcome| {
            let _ = tx.send(outcome.map(|o| o.go).map_err(|e| e.to_string()));
        });
        assert_eq!(answered(rx).unwrap().as_deref(), Some(PERSON));

        let log = server.log.borrow();
        let sent: Vec<(Method, String)> = log.iter().map(|(m, p, _)| (*m, p.clone())).collect();
        assert!(sent.contains(&path(Method::Post, "/extensions/people/records/people")));
        assert!(sent.contains(&path(Method::Get, &events)));
        assert!(
            log.iter().all(|(_, _, token)| token == "ext-token-people"),
            "every call carries the extension's token, not the app's session"
        );
    }

    #[test]
    fn recipes_lists_its_records() {
        let soup = json!({
            "id": RECIPE, "extension_id": "recipes", "collection": "recipes",
            "created_at": "2026-11-14T09:00:00Z", "updated_at": "2026-11-14T09:00:00Z",
            "data": { "name": "Tomato soup", "steps": [{ "instruction": "Simmer" }] },
        });
        let (_dir, server, _app) = running(
            "recipes",
            vec![(
                Method::Get,
                "/extensions/recipes/records/recipes".into(),
                json!([soup]),
            )],
        );
        assert!(rendered("recipes", "recipes", "").contains("Tomato soup"));
        assert!(server.log.borrow().iter().any(|(m, p, t)| *m == Method::Get
            && p == "/extensions/recipes/records/recipes"
            && t == "ext-token-recipes"));
    }
}
