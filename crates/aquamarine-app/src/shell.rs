//! The shell (docs/behaviour/shell): navigation between routes, the
//! shortcuts it owns, the command palette, and sync with its footer line.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::store::{Clock, Event, SYNC_EVERY_MS, Status};
use aquamarine_kit::shortcuts::{
    BindingHandle, KeyEvent, Os, Registry, ScopeHandle, ScopeId, ScopeKind, SlintModifiers,
};
use aquamarine_kit::{IconName, OptionItem};
use serde_json::json;
use slint::{ComponentHandle, ModelRc, SharedString, Timer, TimerMode, VecModel};

use crate::drops::Drops;
use crate::models::Models;
use crate::route::{NAV, Route};
use crate::screens::{self, Context, Shown};
use crate::sidebar::page_tree::Panel;
use crate::task_editor::{self, TaskTarget};
use crate::{
    AppState, AppStore, AppWindow, CaptureState, KitShortcuts, NavEntry, ShellState, SyncTone,
    SystemClock, capture, gate,
};

/// Where the sidebar width is kept on this device.
const LAYOUT_FILE: &str = "layout";

/// The kit shortcut action for each entry of `NAV`, in the same order.
const GO_ACTIONS: [&str; 5] = [
    "go.today",
    "go.tasks",
    "go.calendar",
    "go.routines",
    "go.pages",
];

pub(crate) struct Shell {
    registry: Registry,
    handles: RefCell<Vec<BindingHandle>>,
    drawer: RefCell<Option<ScopeHandle>>,
    route: RefCell<Route>,
    shown: RefCell<Option<Box<dyn Shown>>>,
    status: RefCell<Status>,
    /// The last sync had a write refused; cleared by the next one that
    /// finishes without a refusal.
    failed: Cell<bool>,
    timer: Timer,
    commands: RefCell<Vec<Command>>,
    models: Rc<Models<AppStore>>,
    pages: RefCell<Option<Rc<Panel>>>,
    drops: Rc<Drops>,
}

#[derive(Clone)]
enum Command {
    Go(Route),
    Sync,
    NewTask,
    Capture,
    Focus,
}

impl Shell {
    pub(crate) fn new(os: Os) -> Shell {
        Shell {
            registry: Registry::new(os),
            handles: RefCell::new(Vec::new()),
            drawer: RefCell::new(None),
            route: RefCell::new(Route::Today),
            shown: RefCell::new(None),
            status: RefCell::new(Status::default()),
            failed: Cell::new(false),
            timer: Timer::default(),
            commands: RefCell::new(Vec::new()),
            models: Rc::default(),
            pages: RefCell::new(None),
            drops: Rc::default(),
        }
    }
}

fn icon(route: &Route) -> IconName {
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
    let weak = Rc::downgrade(state);
    shell.on_palette_searched(move |query| {
        if let Some(state) = weak.upgrade() {
            search(&state, &query);
        }
    });
    let weak = Rc::downgrade(state);
    shell.on_palette_picked(move |index| {
        let Some(state) = weak.upgrade() else { return };
        let command = usize::try_from(index)
            .ok()
            .and_then(|i| state.shell.commands.borrow().get(i).cloned());
        match command {
            Some(Command::Go(route)) => navigate(&state, route),
            Some(Command::Sync) => sync(&state),
            Some(Command::NewTask) => {
                if let Some(cx) = context(&state) {
                    task_editor::open(&cx, TaskTarget::New(Box::default()));
                }
            }
            Some(Command::Capture) => open_capture(&state),
            Some(Command::Focus) => {
                if let Some(cx) = context(&state) {
                    if screens::focus_running(&cx) {
                        screens::stop_focus(&cx);
                    } else {
                        screens::focus_now(&cx);
                    }
                }
            }
            None => {}
        }
    });
    search(state, "");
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
        on(|s| {
            raise(s, |g| g.set_palette_requests(g.get_palette_requests() + 1));
        }),
    ));
    handles.push(bind(ScopeId::GLOBAL, "sync.now", on(sync)));
    handles.push(bind(ScopeId::GLOBAL, "capture.open", on(open_capture)));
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

fn open_capture(state: &Rc<AppState>) {
    if let Some(cx) = context(state) {
        capture::open(&cx);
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
    open_pages(state, &window);
    navigate(state, Route::Today);
    start_sync(state);
}

/// Back to sign-in after this device was signed out.
fn close(state: &Rc<AppState>) {
    state.shell.timer.stop();
    state.shell.shown.borrow_mut().take();
    state.shell.pages.borrow_mut().take();
    if let Some(window) = state.window.upgrade() {
        window.set_signed_in(false);
    }
    gate::sign_out(state);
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

pub(crate) fn navigate(state: &Rc<AppState>, route: Route) {
    let Some(cx) = context(state) else { return };
    // The old screen goes before the new one opens.
    state.shell.shown.borrow_mut().take();
    *state.shell.route.borrow_mut() = route.clone();
    let pages = state.shell.pages.borrow().clone();
    if let Some(pages) = pages {
        pages.show_route(&route);
    }
    raise(state, |g| {
        g.set_current(route.nav().unwrap_or("").into());
        g.set_screen(route.screen().into());
        g.set_title(route.title().into());
    });
    *state.shell.shown.borrow_mut() = screens::open(&cx, &route);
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
    })
}

fn search(state: &AppState, text: &str) {
    let text = text.trim();
    let query = text.to_lowercase();
    let registry = &state.shell.registry;
    let mut all: Vec<(Command, OptionItem)> = NAV
        .iter()
        .zip(GO_ACTIONS)
        .map(|((route, label), action)| {
            let item = OptionItem {
                label: (*label).into(),
                detail: registry.label(action).unwrap_or_default().into(),
                icon: icon(route),
                disabled: false,
            };
            (Command::Go(route.clone()), item)
        })
        .collect();
    all.push((
        Command::Go(Route::Page("daily".into())),
        OptionItem {
            label: "Daily note".into(),
            detail: SharedString::new(),
            icon: IconName::File,
            disabled: false,
        },
    ));
    all.push((
        Command::Go(Route::Search(None)),
        OptionItem {
            label: "Search".into(),
            detail: SharedString::new(),
            icon: IconName::Search,
            disabled: false,
        },
    ));
    all.push((
        Command::Go(Route::Projects),
        OptionItem {
            label: "Projects".into(),
            detail: SharedString::new(),
            icon: IconName::Folder,
            disabled: false,
        },
    ));
    all.push((
        Command::Go(Route::Settings(None)),
        OptionItem {
            label: "Settings".into(),
            detail: SharedString::new(),
            icon: IconName::More,
            disabled: false,
        },
    ));
    all.push((
        Command::Capture,
        OptionItem {
            label: "Capture".into(),
            detail: registry.label("capture.open").unwrap_or_default().into(),
            icon: IconName::Inbox,
            disabled: false,
        },
    ));
    let running = state
        .store()
        .is_some_and(|store| store.focus_sessions().iter().any(|s| s.ended_at.is_none()));
    all.push((
        Command::Go(Route::Focus(None)),
        OptionItem {
            label: "Focus".into(),
            detail: SharedString::new(),
            icon: IconName::Clock,
            disabled: false,
        },
    ));
    all.push((
        Command::Focus,
        OptionItem {
            label: if running {
                "Stop focus session"
            } else {
                "Start focus session"
            }
            .into(),
            detail: SharedString::new(),
            icon: IconName::Clock,
            disabled: false,
        },
    ));
    all.push((
        Command::NewTask,
        OptionItem {
            label: "New task".into(),
            detail: SharedString::new(),
            icon: IconName::Plus,
            disabled: false,
        },
    ));
    all.push((
        Command::Sync,
        OptionItem {
            label: "Sync now".into(),
            detail: registry.label("sync.now").unwrap_or_default().into(),
            icon: IconName::ArrowRight,
            disabled: false,
        },
    ));
    let (mut commands, mut items): (Vec<Command>, Vec<OptionItem>) = all
        .into_iter()
        .filter(|(_, item)| item.label.to_lowercase().contains(&query))
        .unzip();
    if !text.is_empty() {
        commands.push(Command::Go(Route::Search(Some(text.to_string()))));
        items.push(OptionItem {
            label: format!("Search everything for “{text}”").into(),
            detail: SharedString::new(),
            icon: IconName::Search,
            disabled: false,
        });
    }
    *state.shell.commands.borrow_mut() = commands;
    raise(state, |g| {
        g.set_palette_items(ModelRc::new(VecModel::from(items)))
    });
}

fn workspace_changed(state: &AppState) {
    let Some(me) = state.store().and_then(|s| s.me()) else {
        return;
    };
    state.apply_preferences(&me.account.preferences);
    raise(state, |g| g.set_workspace(me.account.name.as_str().into()));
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
            store.unlock();
        }
        store.start().await;
        workspace_changed(&state);
        drain(&state);
    });
}

fn sync(state: &Rc<AppState>) {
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
    *state.shell.status.borrow_mut() = store.status();
    if synced || refused {
        state.shell.failed.set(refused);
    }
    show_status(state);
    state.shell.models.apply(&store, &events);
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
