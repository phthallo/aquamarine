//! The command palette (docs/behaviour/shell/command-palette.md): app
//! commands with their shortcuts, then this device's pages, projects,
//! routines and open tasks, matched by name. With few local matches the
//! server's search adds more.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::api::pages::FoundTitle;
use aquamarine_core::api::workspace::Search;
use aquamarine_kit::IconName;
use slint::{ComponentHandle, ModelRc, Timer, TimerMode, VecModel};

use crate::route::{NAV, Route};
use crate::screens;
use crate::shell::{self, GO_ACTIONS};
use crate::task_editor::{self, TaskTarget};
use crate::{AppState, AppWindow, PaletteRow, PaletteState, notifications};

/// At most this many rows show, plus "Search everything".
const SHOWN: usize = 20;
/// Below this many local matches the server is asked too.
const LOCAL_ENOUGH: usize = 4;
const SERVER_AFTER: Duration = Duration::from_millis(250);

/// What a row does once picked.
#[derive(Clone)]
pub(crate) enum Action {
    Go(Route),
    Sync,
    NewTask,
    Capture,
    Notifications,
    OpenTask(String),
    /// Starts a focus session, or stops the running one.
    Focus,
    AskAi,
    /// A running extension's command.
    Command {
        extension: String,
        id: String,
    },
}

#[derive(Clone)]
struct Row {
    label: String,
    kind: &'static str,
    icon: IconName,
    /// The shortcut registry action that does the same.
    shortcut: Option<&'static str>,
    /// Other words that find it.
    aliases: &'static [&'static str],
    /// Found only when the query appears in the label as typed, not by its
    /// letters in order.
    whole: bool,
    action: Action,
}

impl Row {
    fn new(label: impl Into<String>, kind: &'static str, icon: IconName, action: Action) -> Row {
        Row {
            label: label.into(),
            kind,
            icon,
            shortcut: None,
            aliases: &[],
            whole: false,
            action,
        }
    }

    fn keys(mut self, action: &'static str) -> Row {
        self.shortcut = Some(action);
        self
    }

    fn aliases(mut self, aliases: &'static [&'static str]) -> Row {
        self.aliases = aliases;
        self
    }

    fn same(&self, other: &Row) -> bool {
        self.kind == other.kind && self.label == other.label
    }
}

#[derive(Default)]
pub(crate) struct Palette {
    /// What each shown row runs, in order.
    shown: RefCell<Vec<Action>>,
    local: RefCell<Vec<Row>>,
    found: RefCell<Vec<Row>>,
    query: RefCell<String>,
    /// Changes with each keystroke, so an older server answer is dropped.
    generation: Cell<u64>,
    timer: Timer,
}

pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let g = window.global::<PaletteState>();
    let weak = Rc::downgrade(state);
    g.on_searched(move |text| {
        if let Some(state) = weak.upgrade() {
            searched(&state, &text);
        }
    });
    let weak = Rc::downgrade(state);
    g.on_picked(move |index| {
        let Some(state) = weak.upgrade() else { return };
        let action = usize::try_from(index)
            .ok()
            .and_then(|i| state.shell.palette.shown.borrow().get(i).cloned());
        if let Some(action) = action {
            run(&state, action);
        }
    });
}

/// Opens the palette, from its shortcut.
pub(crate) fn open(state: &AppState) {
    raise(state, |g| {
        g.set_open_requests(g.get_open_requests().wrapping_add(1))
    });
}

fn raise(state: &AppState, f: impl FnOnce(&PaletteState)) {
    if let Some(window) = state.window.upgrade() {
        f(&window.global::<PaletteState>());
    }
}

fn run(state: &Rc<AppState>, action: Action) {
    match action {
        Action::Go(route) => shell::navigate(state, route),
        Action::Sync => shell::sync(state),
        Action::Capture => shell::open_capture(state),
        Action::Notifications => notifications::open(state),
        Action::AskAi => shell::ask_ai(state, false),
        Action::Command { extension, id } => crate::extensions::run_command(state, &extension, &id),
        Action::Focus => {
            let Some(cx) = shell::context(state) else {
                return;
            };
            if screens::focus_running(&cx) {
                screens::stop_focus(&cx);
            } else {
                screens::focus_now(&cx);
            }
        }
        Action::NewTask | Action::OpenTask(_) => {
            let Some(cx) = shell::context(state) else {
                return;
            };
            let target = match action {
                Action::OpenTask(id) => TaskTarget::Existing(id),
                _ => TaskTarget::New(Box::default()),
            };
            task_editor::open(&cx, target);
        }
    }
}

/// The app's own rows, in list order: screens, then commands.
fn commands(state: &Rc<AppState>) -> Vec<Row> {
    let focusing = shell::context(state).is_some_and(|cx| screens::focus_running(&cx));
    let mut rows: Vec<Row> = NAV
        .iter()
        .zip(GO_ACTIONS)
        .map(|((route, label), action)| {
            Row::new(*label, "Go", shell::icon(route), Action::Go(route.clone())).keys(action)
        })
        .collect();
    rows.extend([
        Row::new(
            "Projects",
            "Go",
            IconName::Folder,
            Action::Go(Route::Projects),
        ),
        Row::new(
            "Settings",
            "Go",
            IconName::More,
            Action::Go(Route::Settings(None)),
        ),
        Row::new(
            "Search",
            "Go",
            IconName::Search,
            Action::Go(Route::Search(None)),
        ),
        Row::new(
            "Inbox",
            "Go",
            IconName::Inbox,
            Action::Go(Route::parse("inbox")),
        )
        .aliases(&["unscheduled"]),
        Row::new(
            "Focus",
            "Go",
            IconName::Clock,
            Action::Go(Route::Focus(None)),
        ),
        Row::new("Notifications", "Go", IconName::Dot, Action::Notifications),
        Row::new("Capture", "Do", IconName::Plus, Action::Capture)
            .keys("capture.open")
            .aliases(&["quick add"]),
        Row::new("New task", "Do", IconName::Check, Action::NewTask).aliases(&["add task"]),
        Row::new(
            "Daily note",
            "Do",
            IconName::File,
            Action::Go(Route::Page("daily".into())),
        )
        .aliases(&["journal", "today's note"]),
        Row::new(
            if focusing {
                "Stop focus session"
            } else {
                "Start focus session"
            },
            "Do",
            IconName::Clock,
            Action::Focus,
        ),
        Row::new("Sync now", "Do", IconName::ArrowRight, Action::Sync).keys("sync.now"),
    ]);
    let ai = state
        .store()
        .and_then(|store| store.me())
        .is_some_and(|me| me.user.ai_enabled);
    if ai {
        rows.push(
            Row::new("Ask AI", "Do", IconName::Search, Action::AskAi)
                .keys("ai.ask")
                .aliases(&["assistant"]),
        );
    }
    for (route, name, icon) in crate::extensions::views(state) {
        rows.push(Row::new(name, "Go", icon, Action::Go(Route::parse(&route))));
    }
    for (extension, id, name) in crate::extensions::commands(state) {
        rows.push(Row::new(
            name,
            "Do",
            IconName::ArrowRight,
            Action::Command { extension, id },
        ));
    }
    rows
}

/// A row per settings tab. Listed only once something is typed, so the
/// empty palette keeps room for pages.
fn settings_tabs() -> impl Iterator<Item = Row> {
    screens::SETTINGS_TABS.iter().map(|tab| Row {
        whole: true,
        ..Row::new(
            format!("Settings: {tab}"),
            "Go",
            IconName::More,
            Action::Go(Route::Settings(Some(tab.to_lowercase()))),
        )
    })
}

/// This device's records: notes (most recently changed first), projects,
/// routines and open tasks.
fn records(state: &AppState) -> Vec<Row> {
    let Some(store) = state.store() else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    let mut pages: Vec<_> = store
        .pages()
        .into_iter()
        .filter(|p| p.is_note() && p.fields.archived_at.is_none())
        .filter_map(|p| {
            let title = p.title().filter(|t| !t.is_empty())?.to_string();
            Some((p.fields.updated_at.clone(), p.fields.id.clone(), title))
        })
        .collect();
    pages.sort_by(|a, b| b.0.cmp(&a.0));
    rows.extend(pages.into_iter().map(|(_, id, title)| {
        Row::new(title, "Page", IconName::File, Action::Go(Route::Page(id)))
    }));
    let mut projects: Vec<_> = store
        .projects()
        .into_iter()
        .filter(|p| p.archived_at.is_none())
        .collect();
    projects.sort_by_key(|p| p.position);
    rows.extend(projects.into_iter().map(|p| {
        Row::new(
            p.name,
            "Project",
            IconName::Folder,
            Action::Go(Route::Project(p.id)),
        )
    }));
    let mut routines: Vec<_> = store
        .routines()
        .into_iter()
        .filter(|r| r.archived_at.is_none())
        .collect();
    routines.sort_by_key(|r| r.position);
    rows.extend(routines.into_iter().map(|r| {
        Row::new(
            r.name,
            "Routine",
            IconName::Clock,
            Action::Go(Route::Routines(Some(r.id))),
        )
    }));
    let mut tasks: Vec<_> = store
        .tasks()
        .into_iter()
        .filter(|t| t.status != "done")
        .collect();
    tasks.sort_by_key(|t| t.position);
    rows.extend(
        tasks
            .into_iter()
            .map(|t| Row::new(t.title, "Task", IconName::Check, Action::OpenTask(t.id))),
    );
    rows
}

/// How well `text` matches `query` (lowercase): starts with it, a later
/// word starts with it, contains it, has its letters in order; 0 for no
/// match.
fn rank(text: &str, query: &str) -> u8 {
    let text = text.to_lowercase();
    if text.starts_with(query) {
        return 4;
    }
    if text.contains(&format!(" {query}")) {
        return 3;
    }
    if text.contains(query) {
        return 2;
    }
    let mut wanted = query.chars().peekable();
    for c in text.chars() {
        if wanted.peek() == Some(&c) {
            wanted.next();
        }
    }
    u8::from(wanted.peek().is_none())
}

/// A match on the name beats the same kind of match on an alias.
fn score(row: &Row, query: &str) -> u8 {
    let name = match rank(&row.label, query) {
        1 if row.whole => 0,
        r => r * 2,
    };
    let alias = row
        .aliases
        .iter()
        .map(|a| (rank(a, query) * 2).saturating_sub(1))
        .max()
        .unwrap_or(0);
    name.max(alias)
}

fn matching(rows: Vec<Row>, query: &str) -> Vec<Row> {
    if query.is_empty() {
        return rows;
    }
    let mut scored: Vec<(u8, Row)> = rows
        .into_iter()
        .map(|r| (score(&r, query), r))
        .filter(|(s, _)| *s > 0)
        .collect();
    // Stable, so equal scores keep the list's order.
    scored.sort_by_key(|r| std::cmp::Reverse(r.0));
    scored.into_iter().map(|(_, r)| r).collect()
}

fn searched(state: &Rc<AppState>, text: &str) {
    let palette = &state.shell.palette;
    let text = text.trim().to_string();
    let query = text.to_lowercase();
    let generation = palette.generation.get() + 1;
    palette.generation.set(generation);
    palette.timer.stop();
    palette.found.borrow_mut().clear();
    let mut rows = commands(state);
    if !query.is_empty() {
        rows.extend(settings_tabs());
    }
    rows.extend(records(state));
    let local = matching(rows, &query);
    let ask = text.chars().count() >= 2 && local.len() < LOCAL_ENOUGH;
    *palette.local.borrow_mut() = local;
    *palette.query.borrow_mut() = text.clone();
    show(state);
    raise(state, |g| g.set_searching(false));
    let Some(store) = state.store().filter(|_| ask) else {
        return;
    };
    let weak = Rc::downgrade(state);
    palette
        .timer
        .start(TimerMode::SingleShot, SERVER_AFTER, move || {
            let Some(state) = weak.upgrade() else { return };
            raise(&state, |g| g.set_searching(true));
            let store = store.clone();
            let text = text.clone();
            state.clone().spawn(async move {
                let answer = store.search(&text).await;
                let palette = &state.shell.palette;
                if palette.generation.get() != generation {
                    return;
                }
                // Local rows stand on their own when the server fails.
                if let Ok(found) = answer {
                    *palette.found.borrow_mut() = found_rows(found);
                    show(&state);
                }
                raise(&state, |g| g.set_searching(false));
            });
        });
}

fn found_rows(found: Search) -> Vec<Row> {
    let mut rows: Vec<Row> = found
        .pages
        .into_iter()
        .map(|p| {
            let title = match p.title {
                FoundTitle::Plain(title) => title,
                FoundTitle::Sealed { title, .. } => title.unwrap_or_default(),
            };
            Row::new(
                title,
                "Page",
                IconName::File,
                Action::Go(Route::Page(p.fields.id)),
            )
        })
        .collect();
    rows.extend(found.tasks.into_iter().map(|t| {
        let kind = if t.status == "done" { "Done" } else { "Task" };
        Row::new(t.title, kind, IconName::Check, Action::OpenTask(t.id))
    }));
    rows.extend(found.routines.into_iter().map(|r| {
        Row::new(
            r.name,
            "Routine",
            IconName::Clock,
            Action::Go(Route::Routines(Some(r.id))),
        )
    }));
    rows.extend(found.projects.into_iter().map(|p| {
        Row::new(
            p.name,
            "Project",
            IconName::Folder,
            Action::Go(Route::Project(p.id)),
        )
    }));
    rows.retain(|r| !r.label.is_empty());
    rows
}

/// The local rows, then the server's that are not already listed, then
/// "Search everything" once there is a query.
fn show(state: &AppState) {
    let palette = &state.shell.palette;
    let mut rows = palette.local.borrow().clone();
    for row in palette.found.borrow().iter() {
        if !rows.iter().any(|r| r.same(row)) {
            rows.push(row.clone());
        }
    }
    rows.truncate(SHOWN);
    let query = palette.query.borrow().clone();
    if !query.is_empty() {
        rows.push(Row::new(
            format!("Search everything for “{query}”"),
            "Search",
            IconName::Search,
            Action::Go(Route::Search(Some(query))),
        ));
    }
    let registry = &state.shell.registry;
    let items: Vec<PaletteRow> = rows
        .iter()
        .map(|r| PaletteRow {
            label: r.label.as_str().into(),
            kind: r.kind.into(),
            shortcut: r
                .shortcut
                .and_then(|a| registry.label(a))
                .unwrap_or_default()
                .into(),
            icon: r.icon,
        })
        .collect();
    *palette.shown.borrow_mut() = rows.into_iter().map(|r| r.action).collect();
    raise(state, |g| g.set_items(ModelRc::new(VecModel::from(items))));
}
