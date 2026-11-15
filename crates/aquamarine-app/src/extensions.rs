//! Installed extensions: started from the data folder when a workspace
//! opens, answering their `aquamarine.*` calls from the store, and shown
//! through the kit's extension renderer, in panes as
//! `ext:<extension>:<widget>` widgets and on the ext screen as
//! `ext/<extension>/<view>/<path>` routes.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::rc::{Rc, Weak};
use std::sync::{Arc, Mutex, PoisonError, mpsc};
use std::time::Instant;

use aquamarine_core::crypto;
use aquamarine_core::store::{Encryption, Keys, Method, uuid};
use aquamarine_ext::{
    Bundle, Call, Error, Extension, Host, Notice, Outcome, Size, View, WidgetContext,
};
use aquamarine_kit::IconName;
use aquamarine_kit::extension::{Event, ExtensionHost, Node};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use futures_channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use slint::ComponentHandle;
use zeroize::Zeroizing;

use crate::keychain::Keychain;
use crate::route::Route;
use crate::{AppState, AppStore, AppWindow, ExtScreenState, TileSize, ToastKind};

/// The widget kind prefix of an extension's widgets.
pub(crate) const PREFIX: &str = "ext:";

thread_local! {
    /// The app the extensions' threads reach through the event loop.
    static STATE: RefCell<Weak<AppState>> = const { RefCell::new(Weak::new()) };
}

pub(crate) struct Extensions {
    pub(crate) dir: PathBuf,
    running: RefCell<Vec<Extension>>,
    /// The running extensions whose code has finished loading.
    loaded: RefCell<HashSet<String>>,
    /// Extension id to why it did not start, since the last start.
    failed: RefCell<HashMap<String, String>>,
    renderer: RefCell<Option<ExtensionHost>>,
    /// Per pane: what its extension widget was last asked to draw, and the
    /// renderer's view number once it has drawn.
    panes: RefCell<HashMap<u64, Drawn>>,
    /// The view the ext screen shows.
    page: RefCell<Option<Page>>,
    /// The ext screen's size class, as last measured.
    page_size: Cell<Size>,
    /// How many times the ext screen opened.
    openings: Cell<u64>,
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
    size: Size,
    view: Option<i32>,
}

struct Page {
    /// Tells this opening of the screen from later ones.
    serial: u64,
    extension: String,
    view: String,
    /// The part of the route after the view.
    path: String,
    /// Counts the draw requests, so only the latest answer shows.
    asked: u64,
    /// The renderer's view number once it has drawn.
    drawn: Option<i32>,
}

impl Extensions {
    pub(crate) fn new(dir: PathBuf) -> Extensions {
        let (later, jobs) = unbounded();
        Extensions {
            dir,
            running: RefCell::default(),
            loaded: RefCell::default(),
            failed: RefCell::default(),
            renderer: RefCell::default(),
            panes: RefCell::default(),
            page: RefCell::default(),
            page_size: Cell::new(Size::Full),
            openings: Cell::new(0),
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
    state.extensions.loaded.borrow_mut().clear();
    let renderer = state.extensions.renderer.borrow();
    for (_, drawn) in state.extensions.panes.borrow_mut().drain() {
        if let (Some(renderer), Some(view)) = (renderer.as_ref(), drawn.view) {
            renderer.remove(view);
        }
    }
    if let Some(page) = state.extensions.page.borrow_mut().as_mut()
        && let (Some(renderer), Some(view)) = (renderer.as_ref(), page.drawn.take())
    {
        renderer.remove(view);
        screen(state, |g| g.set_view(-1));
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
                    let running = state.extensions.find(&loaded).is_some();
                    match result {
                        Err(e) => {
                            eprintln!("aquamarine: the extension {loaded} failed to start: {e}");
                            state
                                .extensions
                                .failed
                                .borrow_mut()
                                .insert(loaded.clone(), e.to_string());
                        }
                        Ok(()) if running => {
                            state.extensions.loaded.borrow_mut().insert(loaded.clone());
                        }
                        Ok(()) => {}
                    }
                    if showing(state, &loaded) {
                        draw_view(state);
                    }
                    crate::workspace::extensions_changed(state);
                });
            });
            state.extensions.running.borrow_mut().push(extension);
            if showing(state, &id) {
                screen(state, |g| {
                    g.set_problem("".into());
                    g.set_view(-1);
                });
            }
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
    state.extensions.loaded.borrow_mut().remove(id);
    state.extensions.running.borrow_mut().retain(|e| {
        let keep = e.manifest().id != id;
        if !keep {
            e.stop();
        }
        keep
    });
    if showing(state, id) {
        draw_view(state);
    }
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

fn size(tile: TileSize) -> Size {
    match tile {
        TileSize::Compact => Size::Compact,
        TileSize::Medium => Size::Medium,
        _ => Size::Full,
    }
}

/// The renderer's view number for pane `pane`'s extension widget `kind`, or
/// `None` until it has drawn. Asks the extension to draw again when the
/// widget, the open page or the pane's size class changed, or after
/// `redraw`.
pub(crate) fn widget_view(
    state: &AppState,
    pane: u64,
    kind: &str,
    open: Option<&str>,
    tile: TileSize,
) -> Result<Option<i32>, &'static str> {
    let not_running = "This widget's extension is not running.";
    let (id, widget) = split(kind).ok_or(not_running)?;
    let extension = state.extensions.find(id).ok_or(not_running)?;
    let size = size(tile);
    let key = format!("{kind}|{}|{size:?}", open.unwrap_or(""));
    let mut panes = state.extensions.panes.borrow_mut();
    let drawn = panes.entry(pane).or_insert(Drawn {
        key: String::new(),
        size,
        view: None,
    });
    if drawn.key != key {
        drawn.key = key.clone();
        drawn.size = size;
        let context = widget_context(state, open, size);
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

/// Every extension widget draws again on its next layout, and the shown
/// view now.
pub(crate) fn redraw(state: &AppState) {
    for drawn in state.extensions.panes.borrow_mut().values_mut() {
        drawn.key.clear();
    }
    for extension in state.extensions.running.borrow().iter() {
        extension.notify(&Notice::Changed);
    }
    draw_view(state);
}

/// The main view moved to `route`: extensions with `read:workspace` hear
/// of it.
pub(crate) fn navigated(state: &AppState, route: &Route) {
    let view = View {
        route: route.path(),
        page_id: match route {
            Route::Page(id) => Some(id.clone()),
            _ => None,
        },
    };
    for extension in state.extensions.running.borrow().iter() {
        extension.notify(&Notice::View(view.clone()));
    }
}

fn widget_context(state: &AppState, open: Option<&str>, size: Size) -> WidgetContext {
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
        size,
    }
}

/// The tree, or a notice of why the render failed.
fn or_notice(tree: Result<Node, Error>) -> Node {
    tree.unwrap_or_else(|e| {
        let text = json!({ "notice": { "kind": "error", "text": e.to_string() } });
        Node::from_value(&text).unwrap_or_else(|_| fallback())
    })
}

fn show(state: &Rc<AppState>, pane: u64, key: &str, widget: &str, tree: Result<Node, Error>) {
    let tree = or_notice(tree);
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
    Node::from_json(r#"{ "text": { "text": "This could not be shown." } }"#).expect("a valid tree")
}

fn used(state: &Rc<AppState>, pane: u64, kind: &str, widget: &str, event: &Event) {
    let Some((id, _)) = split(kind) else { return };
    let Some(extension) = state.extensions.find(id) else {
        return;
    };
    let size = state
        .extensions
        .panes
        .borrow()
        .get(&pane)
        .map_or(Size::Full, |d| d.size);
    let later = state.extensions.later.clone();
    let id = id.to_string();
    extension.widget_event(widget, event, size, move |result| {
        later.run(move |state| finish(state, &id, None, result));
    });
}

/// After an action or command of extension `id`: shows its toast, goes
/// where it said and draws its widgets and view again. A `go` from a view
/// is a path of that view; from a widget or command, of the extension's
/// first view.
fn finish(state: &Rc<AppState>, id: &str, view: Option<&str>, result: Result<Outcome, Error>) {
    let outcome = match result {
        Ok(outcome) => outcome,
        Err(e) => {
            eprintln!("aquamarine: the extension {id}'s action failed: {e}");
            crate::shell::toast(state, &e.to_string(), ToastKind::Error);
            Outcome::default()
        }
    };
    let prefix = format!("{PREFIX}{id}:");
    for drawn in state.extensions.panes.borrow_mut().values_mut() {
        if drawn.key.starts_with(&prefix) {
            drawn.key.clear();
        }
    }
    let view = view.map(str::to_string).or_else(|| {
        let extension = state.extensions.find(id)?;
        extension
            .registrations()
            .views
            .first()
            .map(|v| v.id.clone())
    });
    match (outcome.go, view) {
        (Some(go), Some(view)) => {
            let path = go.trim_matches('/');
            let rest = if path.is_empty() {
                format!("{id}/{view}")
            } else {
                format!("{id}/{view}/{path}")
            };
            crate::shell::navigate(state, Route::Extension(rest));
        }
        _ if showing(state, id) => draw_view(state),
        _ => {}
    }
    if let Some(text) = outcome.toast {
        crate::shell::toast(state, &text, ToastKind::Info);
    }
    crate::workspace::extensions_changed(state);
}

/// The ext screen shows a view of extension `id`.
fn showing(state: &AppState, id: &str) -> bool {
    state
        .extensions
        .page
        .borrow()
        .as_ref()
        .is_some_and(|p| p.extension == id)
}

fn screen(state: &AppState, f: impl FnOnce(&ExtScreenState)) {
    if let Some(window) = state.window.upgrade() {
        f(&window.global::<ExtScreenState>());
    }
}

/// The views of the running extensions, as routes, names and icons.
pub(crate) fn views(state: &AppState) -> Vec<(String, String, IconName)> {
    state
        .extensions
        .running
        .borrow()
        .iter()
        .flat_map(|e| {
            let id = e.manifest().id.clone();
            e.registrations().views.into_iter().map(move |v| {
                // The kit has no glyphs for most view icons yet.
                let icon = match v.icon.as_str() {
                    "box" => IconName::Folder,
                    _ => IconName::File,
                };
                (format!("ext/{id}/{}", v.id), v.name, icon)
            })
        })
        .collect()
}

/// The commands of the running extensions, as extension ids, command ids
/// and names.
pub(crate) fn commands(state: &AppState) -> Vec<(String, String, String)> {
    state
        .extensions
        .running
        .borrow()
        .iter()
        .flat_map(|e| {
            let id = e.manifest().id.clone();
            e.registrations()
                .commands
                .into_iter()
                .map(move |c| (id.clone(), c.id, c.name))
        })
        .collect()
}

/// Runs command `command` of extension `id`, chosen in the palette.
pub(crate) fn run_command(state: &Rc<AppState>, id: &str, command: &str) {
    let Some(extension) = state.extensions.find(id) else {
        return;
    };
    let later = state.extensions.later.clone();
    let id = id.to_string();
    extension.run_command(command, move |result| {
        later.run(move |state| finish(state, &id, None, result));
    });
}

/// Shows the view `<extension>/<view>/<path>`; answers the opening's
/// serial for `close_view`.
pub(crate) fn open_view(state: &AppState, rest: &str) -> u64 {
    let mut parts = rest.splitn(3, '/');
    let mut part = || parts.next().unwrap_or("").to_string();
    let serial = state.extensions.openings.get() + 1;
    state.extensions.openings.set(serial);
    let page = Page {
        serial,
        extension: part(),
        view: part(),
        path: part(),
        asked: 0,
        drawn: None,
    };
    let open = state.extensions.page.borrow().as_ref().map(|p| p.serial);
    if let Some(open) = open {
        close_view(state, open);
    }
    *state.extensions.page.borrow_mut() = Some(page);
    screen(state, |g| {
        g.set_problem("".into());
        g.set_label("".into());
    });
    draw_view(state);
    serial
}

/// The ext screen of opening `serial` closed. The next route's screen
/// opens before the last one closes, so a later opening is left alone.
pub(crate) fn close_view(state: &AppState, serial: u64) {
    let mut page = state.extensions.page.borrow_mut();
    if page.as_ref().is_none_or(|p| p.serial != serial) {
        return;
    }
    let drawn = page.take().and_then(|p| p.drawn);
    drop(page);
    if let (Some(view), Some(renderer)) = (drawn, state.extensions.renderer.borrow().as_ref()) {
        renderer.remove(view);
    }
    screen(state, |g| g.set_view(-1));
}

/// The ext screen measured its size class; the view draws again for a new
/// one.
pub(crate) fn view_sized(state: &AppState, tile: TileSize) {
    if state.extensions.page_size.replace(size(tile)) != size(tile) {
        draw_view(state);
    }
}

/// Asks the shown view's extension to render it, or says why it cannot.
fn draw_view(state: &AppState) {
    let mut page = state.extensions.page.borrow_mut();
    let Some(page) = page.as_mut() else { return };
    let id = page.extension.as_str();
    let failed = state.extensions.failed.borrow().get(id).cloned();
    let extension = state.extensions.find(id);
    let problem = match (&extension, failed) {
        (_, Some(e)) => Some(format!("This view's extension did not start: {e}")),
        (None, None) => Some("This view's extension is not running.".to_string()),
        (Some(_), None) => None,
    };
    if let Some(problem) = problem {
        screen(state, |g| g.set_problem(problem.into()));
        return;
    }
    let Some(extension) = extension else { return };
    if !state.extensions.loaded.borrow().contains(id) {
        screen(state, |g| g.set_problem("".into()));
        return;
    }
    let registrations = extension.registrations();
    let Some(registered) = registrations.views.iter().find(|v| v.id == page.view) else {
        screen(state, |g| {
            g.set_problem("This extension has no such view.".into());
        });
        return;
    };
    let name = registered.name.clone();
    screen(state, |g| {
        g.set_problem("".into());
        g.set_label(name.as_str().into());
    });
    if let Some(window) = state.window.upgrade() {
        window
            .global::<crate::ShellState>()
            .set_title(name.as_str().into());
    }
    page.asked += 1;
    let (serial, asked) = (page.serial, page.asked);
    let later = state.extensions.later.clone();
    let size = state.extensions.page_size.get();
    extension.render_view(&page.view, &page.path, size, move |tree| {
        later.run(move |state| view_drawn(state, serial, asked, tree));
    });
}

fn view_drawn(state: &Rc<AppState>, serial: u64, asked: u64, tree: Result<Node, Error>) {
    let tree = or_notice(tree);
    let renderer = state.extensions.renderer.borrow();
    let Some(renderer) = renderer.as_ref() else {
        return;
    };
    let mut page = state.extensions.page.borrow_mut();
    // A newer request, or the screen closed.
    let Some(page) = page
        .as_mut()
        .filter(|p| p.serial == serial && p.asked == asked)
    else {
        return;
    };
    let view = match page.drawn {
        Some(view) => {
            renderer.replace(view, &tree);
            view
        }
        None => {
            let later = state.extensions.later.clone();
            let view = renderer.show(&tree, move |event| {
                later.run(move |state| view_used(state, serial, &event));
            });
            page.drawn = Some(view);
            view
        }
    };
    screen(state, |g| g.set_view(view));
}

/// A person used the shown view's tree; `serial` is the page it was drawn
/// for.
fn view_used(state: &Rc<AppState>, serial: u64, event: &Event) {
    let (id, view, path) = {
        let page = state.extensions.page.borrow();
        let Some(page) = page.as_ref().filter(|p| p.serial == serial) else {
            return;
        };
        (page.extension.clone(), page.view.clone(), page.path.clone())
    };
    let Some(extension) = state.extensions.find(&id) else {
        return;
    };
    let later = state.extensions.later.clone();
    let shown = view.clone();
    extension.view_event(&view, &path, event, move |result| {
        later.run(move |state| finish(state, &id, Some(&shown), result));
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
            counts.sort_by_key(|&(_, count)| std::cmp::Reverse(count));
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
