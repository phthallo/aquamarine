//! The shell (docs/behaviour/shell): navigation between routes, the
//! shortcuts it owns, the command palette, and sync with its footer line.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::{Clock, Event, SYNC_EVERY_MS, Status, Write};
use aquamarine_kit::IconName;
use aquamarine_kit::shortcuts::{
    BindingHandle, KeyEvent, Os, Registry, ScopeHandle, ScopeId, ScopeKind, SlintModifiers,
};
use serde_json::json;
use slint::{ComponentHandle, Model, ModelRc, Timer, TimerMode, VecModel};

use crate::drops::Drops;
use crate::models::Models;
use crate::notifications::{self, Notifications};
use crate::onboarding;
use crate::palette::{self, Palette};
use crate::route::{NAV, Route};
use crate::screens::{self, Context, Shown};
use crate::sidebar::page_tree::Panel;
use crate::{
    AiBarState, AppState, AppStore, AppWindow, CaptureState, KitShortcuts, NavEntry, ShellState,
    SyncTone, SystemClock, ToastKind, capture, gate, look,
};

/// Where the sidebar width is kept on this device.
const LAYOUT_FILE: &str = "layout";
/// Per workspace: its custom CSS was carried over on this device.
const CSS_CARRIED_FILE: &str = "custom-css-carried";

/// The kit shortcut action for each entry of `NAV`, in the same order.
pub(crate) const GO_ACTIONS: [&str; 5] = [
    "go.today",
    "go.tasks",
    "go.calendar",
    "go.routines",
    "go.pages",
];

pub(crate) struct Shell {
    pub(crate) registry: Registry,
    handles: RefCell<Vec<BindingHandle>>,
    drawer: RefCell<Option<ScopeHandle>>,
    route: RefCell<Route>,
    shown: RefCell<Option<Box<dyn Shown>>>,
    status: RefCell<Status>,
    /// The last sync had a write refused; cleared by the next one that
    /// finishes without a refusal.
    failed: Cell<bool>,
    timer: Timer,
    pub(crate) palette: Palette,
    pub(crate) notifications: Notifications,
    models: Rc<Models<AppStore>>,
    pages: RefCell<Option<Rc<Panel>>>,
    drops: Rc<Drops>,
    pub(crate) workspace: crate::workspace::Workspace,
    history: crate::platform::History,
}

impl Shell {
    pub(crate) fn new(os: Os) -> Shell {
        Shell {
            history: crate::platform::History::new(),
            registry: Registry::new(os),
            handles: RefCell::new(Vec::new()),
            drawer: RefCell::new(None),
            route: RefCell::new(Route::Today),
            shown: RefCell::new(None),
            status: RefCell::new(Status::default()),
            failed: Cell::new(false),
            timer: Timer::default(),
            palette: Palette::default(),
            notifications: Notifications::default(),
            models: Rc::default(),
            pages: RefCell::new(None),
            drops: Rc::default(),
            workspace: Default::default(),
        }
    }
}

pub(crate) fn icon(route: &Route) -> IconName {
    match route {
        Route::Today => IconName::Home,
        Route::Tasks { .. } => IconName::Inbox,
        Route::Calendar => IconName::Calendar,
        Route::Routines(_) => IconName::Clock,
        _ => IconName::File,
    }
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let shell = window.global::<ShellState>();
    let nav: Vec<NavEntry> = NAV
        .iter()
        .map(|(route, label)| NavEntry {
            route: route.path().into(),
            label: (*label).into(),
            icon: icon(route),
        })
        .collect();
    shell.set_nav(ModelRc::new(VecModel::from(nav)));
    shell.set_scope(ScopeId::GLOBAL.raw());
    if let Some(width) = state
        .files
        .get(LAYOUT_FILE)
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("sidebar_width")?.as_f64())
    {
        shell.set_sidebar_width(width.clamp(200.0, 480.0) as f32);
    }

    bind_shortcuts(state, window);
    state.shell.drops.connect(window);

    let weak = Rc::downgrade(state);
    shell.on_go(move |path| {
        if let Some(state) = weak.upgrade() {
            navigate(&state, Route::parse(&path));
        }
    });
    let weak = Rc::downgrade(state);
    state.shell.history.listen(move |route| {
        if let Some(state) = weak.upgrade() {
            navigate(&state, route);
        }
    });
    let weak = Rc::downgrade(state);
    shell.on_sync_now(move || {
        if let Some(state) = weak.upgrade() {
            sync(&state);
        }
    });
    let weak = Rc::downgrade(state);
    shell.on_sidebar_resized(move |width| {
        if let Some(state) = weak.upgrade() {
            let layout = json!({ "sidebar_width": width });
            let _ = state.files.set(LAYOUT_FILE, &layout.to_string());
        }
    });
    palette::connect(state, window);
    notifications::connect(state, window);
    let weak = Rc::downgrade(state);
    state.folder.set_after(Rc::new(move || {
        if let Some(state) = weak.upgrade() {
            deliver(&state, false);
        }
    }));
}

fn bind_shortcuts(state: &Rc<AppState>, window: &AppWindow) {
    let shell = &state.shell;
    let registry = &shell.registry;
    let mut handles = Vec::new();
    let bind = |scope: ScopeId, action: &str, run: Box<dyn Fn()>| {
        registry
            .bind_default(scope, action, run)
            .unwrap_or_else(|e| panic!("shell shortcut {action}: {e:?}"))
    };
    let weak = Rc::downgrade(state);
    let on = move |f: fn(&Rc<AppState>)| -> Box<dyn Fn()> {
        let weak = weak.clone();
        Box::new(move || {
            if let Some(state) = weak.upgrade() {
                f(&state);
            }
        })
    };
    handles.push(bind(
        ScopeId::GLOBAL,
        "palette.open",
        on(|s| palette::open(s)),
    ));
    handles.push(bind(ScopeId::GLOBAL, "sync.now", on(sync)));
    handles.push(bind(ScopeId::GLOBAL, "capture.open", on(open_capture)));
    handles.push(bind(ScopeId::GLOBAL, "ai.ask", on(|s| ask_ai(s, false))));
    handles.push(bind(
        ScopeId::GLOBAL,
        "ai.ask-selection",
        on(|s| ask_ai(s, true)),
    ));
    for ((route, _), action) in NAV.iter().zip(GO_ACTIONS) {
        let weak = Rc::downgrade(state);
        let route = route.clone();
        let run = Box::new(move || {
            if let Some(state) = weak.upgrade() {
                navigate(&state, route.clone());
            }
        });
        handles.push(bind(ScopeId::GLOBAL, action, run));
    }
    let drawer = registry
        .scope(ScopeId::GLOBAL, ScopeKind::Component, "drawer")
        .expect("the drawer scope nests in the app");
    handles.push(bind(
        drawer.id(),
        "drawer.close",
        on(|s| {
            raise(s, |g| {
                g.set_drawer_close_requests(g.get_drawer_close_requests() + 1)
            });
        }),
    ));
    window
        .global::<ShellState>()
        .set_drawer_scope(drawer.id().raw());
    *shell.drawer.borrow_mut() = Some(drawer);
    *shell.handles.borrow_mut() = handles;

    let label = registry.label("palette.open").unwrap_or_default();
    window
        .global::<ShellState>()
        .set_palette_shortcut(label.into());
    let label = registry.label("capture.open").unwrap_or_default();
    window.global::<CaptureState>().set_shortcut(label.into());

    let os = registry.os();
    let weak = Rc::downgrade(state);
    window
        .global::<KitShortcuts>()
        .on_key_pressed(move |press, scope| {
            let Some(state) = weak.upgrade() else {
                return false;
            };
            let mods = SlintModifiers {
                control: press.control,
                alt: press.alt,
                shift: press.shift,
                meta: press.meta,
            };
            KeyEvent::from_slint(&press.text, mods, press.composing, os).is_some_and(|event| {
                state
                    .shell
                    .registry
                    .key_pressed(&event, ScopeId::from_raw(scope))
            })
        });
}

pub(crate) fn open_capture(state: &Rc<AppState>) {
    if let Some(cx) = context(state) {
        capture::open(&cx);
    }
}

/// Opens the AI bar on the current route, with the screen's selected text
/// when `with_selection`.
pub(crate) fn ask_ai(state: &AppState, with_selection: bool) {
    let selection = with_selection
        .then(|| state.shell.shown.borrow().as_ref().map(|s| s.selection()))
        .flatten()
        .unwrap_or_default();
    let route = state.shell.route.borrow().path();
    if let Some(window) = state.window.upgrade() {
        window
            .global::<AiBarState>()
            .invoke_open(route.into(), selection.into());
    }
}

fn raise(state: &AppState, f: impl FnOnce(&ShellState)) {
    if let Some(window) = state.window.upgrade() {
        f(&window.global::<ShellState>());
    }
}

/// Shows the shell for the store's workspace and starts syncing.
pub(crate) fn open(state: &Rc<AppState>) {
    let Some(window) = state.window.upgrade() else {
        return;
    };
    window.set_signed_in(true);
    workspace_changed(state);
    onboarding::check(state);
    open_pages(state, &window);
    let route = crate::workspace::opened(state);
    navigate(state, state.shell.history.start().unwrap_or(route));
    crate::extensions::start(state);
    set_views(state);
    start_sync(state);
    #[cfg(target_arch = "wasm32")]
    show_flash(state);
}

/// Back to sign-in after the server signed this device out.
fn close(state: &Rc<AppState>) {
    state.shell.timer.stop();
    state.shell.shown.borrow_mut().take();
    state.shell.pages.borrow_mut().take();
    crate::extensions::stop(state);
    set_views(state);
    crate::workspace::reset(state);
    onboarding::hide(state);
    if let Some(window) = state.window.upgrade() {
        window.set_signed_in(false);
    }
    gate::signed_out_by_server(state);
}

/// The sidebar's page tree, which lives as long as the shell.
fn open_pages(state: &Rc<AppState>, window: &AppWindow) {
    let Some(store) = state.store() else { return };
    let to = Rc::downgrade(state);
    let after_write = Rc::downgrade(state);
    let panel = Panel::open(
        window,
        &state.shell.drops,
        store,
        state.files.clone(),
        ScopeId::GLOBAL.raw(),
        Rc::new(move |route| {
            if let Some(state) = to.upgrade() {
                navigate(&state, route);
            }
        }),
        Rc::new(move || {
            if let Some(state) = after_write.upgrade() {
                deliver(&state, false);
            }
        }),
    );
    state.shell.models.add(&panel);
    *state.shell.pages.borrow_mut() = Some(panel);
}

impl Shell {
    /// What the main view shows.
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub(crate) fn route(&self) -> Route {
        self.route.borrow().clone()
    }
}

pub(crate) fn navigate(state: &Rc<AppState>, route: Route) {
    let Some(cx) = context(state) else { return };
    // The old screen goes before the new one opens.
    state.shell.shown.borrow_mut().take();
    *state.shell.route.borrow_mut() = route.clone();
    let pages = state.shell.pages.borrow().clone();
    if let Some(pages) = pages {
        pages.show_route(&route);
    }
    // An extension view's sidebar entry is `ext/<extension>/<view>`.
    let current = match &route {
        Route::Extension(rest) => {
            let view: Vec<&str> = rest.splitn(3, '/').take(2).collect();
            format!("ext/{}", view.join("/"))
        }
        _ => route.nav().unwrap_or("").to_string(),
    };
    raise(state, |g| {
        g.set_current(current.into());
        g.set_screen(route.screen().into());
        g.set_title(route.title().into());
    });
    // Before the screen opens, so an extension view renders after its
    // extension heard of the route.
    crate::extensions::navigated(state, &route);
    *state.shell.shown.borrow_mut() = screens::open(&cx, &route);
    crate::workspace::navigated(state, &route);
    state.shell.history.shown(&route);
}

/// Shows `text` in the toast over every screen.
pub(crate) fn toast(state: &AppState, text: &str, kind: ToastKind) {
    raise(state, |g| {
        g.set_note(text.into());
        g.set_note_kind(kind);
        g.set_note_requests(g.get_note_requests() + 1);
    });
}

/// Shows the page's flash messages as toasts, one after another, once.
#[cfg(target_arch = "wasm32")]
fn show_flash(state: &Rc<AppState>) {
    fn next(state: std::rc::Weak<AppState>, mut rest: std::vec::IntoIter<crate::Flash>) {
        let (Some(flash), Some(strong)) = (rest.next(), state.upgrade()) else {
            return;
        };
        toast(&strong, &flash.message, flash.kind);
        // How long the kit's Toast stays up for each kind (overlays.slint).
        let shown = if flash.kind == ToastKind::Info {
            2500
        } else {
            6000
        };
        Timer::single_shot(Duration::from_millis(shown), move || next(state, rest));
    }
    let (state, flash) = (Rc::downgrade(state), state.flash.take().into_iter());
    // The shell's toast is created on its first frame and misses any
    // request raised before.
    Timer::single_shot(Duration::from_millis(300), move || next(state, flash));
}

/// The sidebar's entries for the running extensions' views.
pub(crate) fn set_views(state: &AppState) {
    let views: Vec<NavEntry> = crate::extensions::views(state)
        .into_iter()
        .map(|(route, label, icon)| NavEntry {
            route: route.into(),
            label: label.into(),
            icon,
        })
        .collect();
    raise(state, |g| {
        if !g.get_views().iter().eq(views.iter().cloned()) {
            g.set_views(ModelRc::new(VecModel::from(views)));
        }
    });
}

/// What a screen or dialog gets to write and move between routes; `None`
/// before a workspace is open.
pub(crate) fn context(state: &Rc<AppState>) -> Option<Context> {
    let store = state.store()?;
    let weak = Rc::downgrade(state);
    let after_write = Rc::downgrade(state);
    Some(Context {
        window: state.window.clone(),
        store,
        registry: state.shell.registry.clone(),
        navigate: Rc::new(move |route| {
            if let Some(state) = weak.upgrade() {
                navigate(&state, route);
            }
        }),
        models: state.shell.models.clone(),
        drops: state.shell.drops.clone(),
        changed: Rc::new(move || {
            if let Some(state) = after_write.upgrade() {
                deliver(&state, false);
            }
        }),
        browser: state.browser.clone(),
        picker: state.picker.clone(),
        folder: state.folder.clone(),
    })
}

fn workspace_changed(state: &Rc<AppState>) {
    let Some(store) = state.store() else { return };
    carry_custom_css(state, &store);
    let Some(me) = store.me() else {
        return;
    };
    state.apply_preferences(&me.account.preferences);
    raise(state, |g| g.set_workspace(me.account.name.as_str().into()));
}

/// The first time this device opens a workspace, carries the custom CSS
/// the web client ran over to theme preferences and says what did not
/// carry over (docs/rust-slint-rewrite.md, Themes). The CSS is kept.
fn carry_custom_css(state: &Rc<AppState>, store: &Rc<AppStore>) {
    let (Some(account), Some(me)) = (store.account(), store.me()) else {
        return;
    };
    let done = format!("{CSS_CARRIED_FILE}-{account}");
    if state.files.get(&done).is_some() {
        return;
    }
    // Written first: the preference write below changes the profile again.
    if let Err(e) = state.files.set(&done, "true") {
        eprintln!("aquamarine: {}", e.0);
        return;
    }
    let saved = &me.account.preferences;
    let Some(css) = saved.get("custom_css").and_then(|v| v.as_str()) else {
        return;
    };
    let carry = look::carry_css(css);
    // Other devices may have edited the theme since; only gaps are filled.
    let changes = look::carried_prefs(saved, &carry, false);
    let changed = !changes.is_empty();
    if changed {
        store.write(Write::Preferences {
            preferences: changes,
        });
        let (state, store) = (state.clone(), store.clone());
        state.clone().spawn(async move {
            store.flush().await;
            deliver(&state, false);
        });
    }
    let mut text = match carry.skipped.len() {
        0 => String::new(),
        1 => "1 rule of your custom CSS did not carry over. ".to_string(),
        n => format!("{n} rules of your custom CSS did not carry over. "),
    };
    if changed {
        text.push_str("The colours, radius and font it set are now theme settings. ");
    } else if text.is_empty() {
        return;
    }
    text.push_str("Your CSS is kept as it was.");
    let skipped = !carry.skipped.is_empty();
    raise(state, |g| {
        g.set_css_carried(text.into());
        g.set_css_skipped(skipped);
    });
}

fn start_sync(state: &Rc<AppState>) {
    let Some(store) = state.store() else { return };
    let (token, address) = state.gate.borrow().session();
    let api = state.api(&address);
    let weak = Rc::downgrade(state);
    state.shell.timer.start(
        TimerMode::Repeated,
        Duration::from_millis(SYNC_EVERY_MS as u64),
        move || {
            if let Some(state) = weak.upgrade() {
                sync(&state);
            }
        },
    );
    syncing(state);
    let state = state.clone();
    state.clone().spawn(async move {
        if let Some(account) = store.account() {
            state.keys.load(&api, &token, &account).await;
            state.keys.open(&store).await;
            store.unlock();
        }
        store.start().await;
        workspace_changed(&state);
        drain(&state);
    });
}

pub(crate) fn sync(state: &Rc<AppState>) {
    let Some(store) = state.store() else { return };
    syncing(state);
    let state = state.clone();
    state.clone().spawn(async move {
        store.sync().await;
        drain(&state);
    });
}

fn syncing(state: &AppState) {
    state.shell.status.borrow_mut().syncing = true;
    show_status(state);
}

/// Handles what the store reported since the last call.
fn drain(state: &Rc<AppState>) {
    deliver(state, true);
}

/// `synced`: a sync just ended, so a sync with no refusal clears "Sync
/// failed". Between syncs a refusal can only raise it.
fn deliver(state: &Rc<AppState>, synced: bool) {
    let Some(store) = state.store() else { return };
    let events = store.take_events();
    let mut refused = false;
    for event in &events {
        match event {
            Event::Refused { .. } => refused = true,
            Event::ProfileChanged | Event::Reloaded => workspace_changed(state),
            Event::SignedOut { .. } => return close(state),
            Event::StorageFailed { message } => eprintln!("aquamarine: {message}"),
            _ => {}
        }
    }
    if events
        .iter()
        .any(|e| matches!(e, Event::ProfileChanged | Event::Reloaded))
    {
        onboarding::check(state);
    }
    *state.shell.status.borrow_mut() = store.status();
    if synced || refused {
        state.shell.failed.set(refused);
    }
    show_status(state);
    // After each sync too, so the rows' times stay current.
    if synced || events.iter().any(notifications::concerns) {
        notifications::refresh(state);
    }
    state.shell.models.apply(&store, &events);
    if synced || !events.is_empty() {
        state.folder.schedule(&store);
    }
    crate::workspace::changed(state, &events);
    if let Some(shown) = state.shell.shown.borrow().as_ref() {
        shown.changed(&events);
    }
}

fn show_status(state: &AppState) {
    let status = state.shell.status.borrow().clone();
    let (text, tone) = sync_line(&status, state.shell.failed.get(), SystemClock.now_ms());
    raise(state, |g| {
        g.set_sync_text(text.into());
        g.set_sync_tone(tone);
        g.set_syncing(status.syncing);
    });
}

/// The footer's sync line (sync-status.md).
fn sync_line(status: &Status, failed: bool, now_ms: i64) -> (String, SyncTone) {
    let waiting = if status.unsent > 0 {
        format!(" · {} waiting", status.unsent)
    } else {
        String::new()
    };
    if status.offline {
        return (format!("Offline{waiting}"), SyncTone::Offline);
    }
    if failed {
        return ("Sync failed".into(), SyncTone::Failed);
    }
    if status.syncing {
        return ("Syncing".into(), SyncTone::Normal);
    }
    match status.synced_at {
        Some(at) => (
            format!("Synced {}{waiting}", relative(now_ms - at)),
            SyncTone::Normal,
        ),
        None => (String::new(), SyncTone::Normal),
    }
}

pub(crate) fn relative(ago_ms: i64) -> String {
    let minutes = (ago_ms as f64 / 60_000.0).round() as i64;
    if minutes < 1 {
        return "just now".into();
    }
    if minutes < 60 {
        return format!("{minutes} min ago");
    }
    let hours = (minutes as f64 / 60.0).round() as i64;
    if hours < 24 {
        return format!("{hours} h ago");
    }
    format!("{} d ago", (hours as f64 / 24.0).round() as i64)
}
