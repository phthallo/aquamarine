//! The focus screen (docs/behaviour/focus/focus-sessions.md): the offer of
//! what to work on, the running session with its clock, the finished card
//! and "Recent". `focus` shows the running session or the offer;
//! `focus/<id>` shows that session.
//!
//! The clock is worked out from the session's start time on each tick of a
//! one-second timer, so a session keeps its true time while the screen is
//! closed. Keys are the `focus` screen scope of the shortcut registry.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::api::focus::{FinishFocus, FocusSession, StartFocus, UpdateFocus};
use aquamarine_core::api::tasks::{Task, TaskInput};
use aquamarine_core::store::{Clock, TaskAction, Write};
use aquamarine_kit::shortcuts::{BindingHandle, ScopeHandle, ScopeId, ScopeKind};
use aquamarine_kit::{IconName, OptionItem, RowItem};
use chrono::{DateTime, Local, TimeZone, Timelike};
use slint::{Color, ComponentHandle, ModelRc, SharedString, Timer, TimerMode, VecModel};

use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_editor::{self, TaskTarget};
use crate::task_line::{day_month, local_day, project, today};
use crate::task_views::color;
use crate::{FocusMode, FocusState, MenuEntry, MenuKind, SubtaskItem, SystemClock};

/// What +, - and auto-extend add or take away, in minutes.
const STEP: i64 = 15;
const MAX_MINUTES: i64 = 240;
const DEFAULT_MINUTES: i64 = 25;
/// A scheduled task without a length or end is a block this long.
const BLOCK_MINUTES: i64 = 30;
const EXTEND_STEPS: [i64; 6] = [5, 10, 15, 30, 60, 120];

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let scope = cx
        .registry
        .scope(ScopeId::GLOBAL, ScopeKind::Screen, "focus")
        .expect("a screen scope nests in the app");
    let shown = match route {
        Route::Focus(id) => id.clone(),
        _ => None,
    };
    let focus = Rc::new(Focus {
        cx: cx.clone(),
        shown: RefCell::new(shown),
        scope,
        keys: RefCell::default(),
        timer: Timer::default(),
        up_next: RefCell::default(),
        now_task: RefCell::default(),
        next: RefCell::default(),
        history: RefCell::default(),
        picking: RefCell::default(),
        subtasks: RefCell::default(),
    });
    focus.connect();
    focus.bind_keys();
    focus.show();
    let weak = Rc::downgrade(&focus);
    focus
        .timer
        .start(TimerMode::Repeated, Duration::from_secs(1), move || {
            if let Some(focus) = weak.upgrade() {
                focus.tick();
            }
        });
    Box::new(Screen(focus))
}

struct Screen(Rc<Focus>);

/// What a focus shortcut does.
type Run = Box<dyn Fn(&Rc<Focus>)>;

impl Shown for Screen {
    fn changed(&self, _events: &[aquamarine_core::store::Event]) {
        self.0.show();
    }
}

struct Subtasks {
    /// The task they belong to.
    task: String,
    list: Vec<(Option<String>, String, bool)>,
}

struct Focus {
    cx: Context,
    /// The session `focus/<id>` names, or the one finished here last.
    /// `None` shows the running session or the offer.
    shown: RefCell<Option<String>>,
    scope: ScopeHandle,
    keys: RefCell<Vec<BindingHandle>>,
    timer: Timer,
    /// Task ids of the numbered "Up next" rows.
    up_next: RefCell<Vec<String>>,
    /// The task scheduled now, which "Start focus" starts on.
    now_task: RefCell<Option<String>>,
    /// The first suggestion, for "Next: <title>".
    next: RefCell<Option<String>>,
    history: RefCell<Vec<String>>,
    picking: RefCell<Vec<String>>,
    subtasks: RefCell<Option<Subtasks>>,
}

impl Focus {
    fn state(&self, f: impl FnOnce(&FocusState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<FocusState>());
        }
    }

    fn connect(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<FocusState>();
        g.set_scope(self.scope.id().raw());
        let w = Rc::downgrade(self);
        let with = move |f: &dyn Fn(&Rc<Focus>)| {
            if let Some(focus) = w.upgrade() {
                f(&focus);
            }
        };
        let w = with.clone();
        g.on_action(move |id| w(&|f| f.action(&id)));
        let w = with.clone();
        g.on_up_next_chosen(move |i| w(&|f| f.start_up_next(i as usize)));
        let w = with.clone();
        g.on_history_opened(move |i| {
            w(&|f| {
                let id = f.history.borrow().get(i as usize).cloned();
                if let Some(id) = id {
                    (f.cx.navigate)(Route::Focus(Some(id)));
                }
            })
        });
        let w = with.clone();
        g.on_picker_searched(move |text| w(&|f| f.list_picker(&text)));
        let w = with.clone();
        g.on_picked(move |i| {
            w(&|f| {
                let id = f.picking.borrow().get(i as usize).cloned();
                if let Some(id) = id {
                    f.start(Some(&id));
                }
            })
        });
        let w = with.clone();
        g.on_subtask_toggled(move |i, done| w(&|f| f.subtask_toggled(i as usize, done)));
        g.on_subtask_added(move |text| with(&|f| f.subtask_added(&text)));
    }

    fn bind_keys(self: &Rc<Self>) {
        let mut keys = Vec::new();
        let mut bind = |action: &str, run: Run| {
            let weak = Rc::downgrade(self);
            let bound = self
                .cx
                .registry
                .bind_default(self.scope.id(), action, move || {
                    if let Some(focus) = weak.upgrade() {
                        run(&focus);
                    }
                });
            match bound {
                Ok(handle) => keys.push(handle),
                Err(e) => eprintln!("aquamarine: focus shortcut {action}: {e}"),
            }
        };
        for n in 1..=9 {
            bind(
                &format!("focus.start-{n}"),
                Box::new(move |f| {
                    if f.running().is_none() {
                        f.start_up_next(n - 1);
                    }
                }),
            );
        }
        let idle = |run: fn(&Rc<Focus>)| -> Run {
            Box::new(move |f| {
                if f.running().is_none() {
                    run(f);
                }
            })
        };
        let running = |id: &'static str| -> Run {
            Box::new(move |f| {
                if f.running().is_some() {
                    f.action(id);
                }
            })
        };
        bind("focus.start", idle(|f| f.action("start")));
        bind("focus.pick", idle(|f| f.action("pick")));
        bind(
            "focus.finish",
            Box::new(|f| {
                let has_task = f.running().is_some_and(|s| s.task_id.is_some());
                f.action(if has_task { "complete" } else { "stop" });
            }),
        );
        bind("focus.finish-now", running("complete-now"));
        bind("focus.add-subtask", running("add-subtask"));
        bind("focus.extend", running("extend"));
        bind("focus.shorten", running("shorten"));
        bind("focus.auto-extend", running("auto-extend"));
        bind("focus.actions", running("actions"));
        bind("focus.pause", running("pause"));
        bind("focus.edit-task", running("edit-task"));
        *self.keys.borrow_mut() = keys;
    }

    /// The session the screen shows: the one named, else the running one.
    fn session(&self) -> Option<FocusSession> {
        let sessions = self.cx.store.focus_sessions();
        match self.shown.borrow().as_deref() {
            Some(id) => {
                let id = self.cx.store.server_id(id);
                sessions.into_iter().find(|s| s.id == id)
            }
            None => sessions.into_iter().find(|s| s.ended_at.is_none()),
        }
    }

    fn running(&self) -> Option<FocusSession> {
        self.session().filter(|s| s.ended_at.is_none())
    }

    fn write(&self, write: Write) -> Option<String> {
        send(&self.cx, write)
    }

    // Actions -------------------------------------------------------------

    fn action(self: &Rc<Self>, id: &str) {
        if let Some(minutes) = id.strip_prefix("extend-").and_then(|m| m.parse().ok()) {
            return self.stretch(minutes);
        }
        let task = self.session().and_then(|s| s.task_id);
        match id {
            "start" => {
                let task = self.now_task.borrow().clone();
                self.start(task.as_deref());
            }
            "pick" => {
                self.list_picker("");
                self.state(|g| g.set_picker_requests(g.get_picker_requests() + 1));
            }
            "resume" => self.start(task.as_deref()),
            "next" => {
                let next = self.next.borrow().clone();
                self.start(next.as_deref());
            }
            "start-another" => {
                self.shown.borrow_mut().take();
                self.show();
            }
            "complete" => self.finish(Some("done")),
            "complete-now" => self.finish(Some("done_now")),
            "pause" if task.is_some() => self.finish(Some("pause")),
            "stop" => self.finish(None),
            "extend" => self.stretch(STEP),
            "shorten" => self.stretch(-STEP),
            "auto-extend" => {
                if let Some(s) = self.running() {
                    self.write(Write::UpdateFocus {
                        id: s.id,
                        input: UpdateFocus {
                            auto_extend: Some(!s.auto_extend),
                            ..UpdateFocus::default()
                        },
                    });
                }
            }
            "actions" => self.state(|g| g.set_actions_requests(g.get_actions_requests() + 1)),
            "add-subtask" if task.is_some() => {
                self.state(|g| g.set_subtask_requests(g.get_subtask_requests() + 1))
            }
            "edit-task" => {
                if let Some(id) = task {
                    task_editor::open(&self.cx, TaskTarget::Existing(id));
                }
            }
            "move-to-inbox" => {
                self.finish(None);
                if let Some(id) = task {
                    self.write(Write::Task {
                        id,
                        action: TaskAction::Unschedule,
                    });
                }
            }
            _ => {}
        }
    }

    fn start(self: &Rc<Self>, task: Option<&str>) {
        if self.running().is_some() {
            return;
        }
        self.shown.borrow_mut().take();
        start(&self.cx, task);
        self.show();
    }

    fn start_up_next(self: &Rc<Self>, index: usize) {
        let id = self.up_next.borrow().get(index).cloned();
        if let Some(id) = id {
            self.start(Some(&id));
        }
    }

    /// Ends the running session: `then` "done" or "done_now" finish it and
    /// complete the task, "pause" stops it and pauses the task, `None`
    /// stops it.
    fn finish(&self, then: Option<&str>) {
        let Some(s) = self.running() else { return };
        let outcome = match then {
            Some("done" | "done_now") => "finished",
            _ => "stopped",
        };
        *self.shown.borrow_mut() = Some(s.id.clone());
        self.write(Write::FinishFocus {
            id: s.id,
            input: FinishFocus {
                outcome: Some(outcome.into()),
                then: then.map(str::to_string),
                ended_at: None,
            },
        });
    }

    fn stretch(&self, minutes: i64) {
        let Some(s) = self.running() else { return };
        let planned = (s.planned_minutes + minutes).clamp(1, MAX_MINUTES);
        if planned == s.planned_minutes {
            return;
        }
        self.write(Write::UpdateFocus {
            id: s.id,
            input: UpdateFocus {
                delta: Some(minutes),
                ..UpdateFocus::default()
            },
        });
    }

    // The picker ----------------------------------------------------------

    fn list_picker(&self, query: &str) {
        let query = query.trim().to_lowercase();
        let found: Vec<Task> = self
            .cx
            .store
            .tasks()
            .into_iter()
            .filter(|t| t.status != "done" && t.parent_id.is_none())
            .filter(|t| query.is_empty() || t.title.to_lowercase().contains(&query))
            .collect();
        *self.picking.borrow_mut() = found.iter().map(|t| t.id.clone()).collect();
        let items: Vec<OptionItem> = found
            .into_iter()
            .map(|t| OptionItem {
                label: t.title.into(),
                icon: IconName::Check,
                ..OptionItem::default()
            })
            .collect();
        self.state(|g| g.set_picker_items(ModelRc::new(VecModel::from(items))));
    }

    // Subtasks ------------------------------------------------------------

    /// Loads the subtasks of the running session's task from the server
    /// when the task changes. Offline the list shows those added here.
    fn load_subtasks(self: &Rc<Self>, task: Option<&str>) {
        let current = self.subtasks.borrow().as_ref().map(|s| s.task.clone());
        let Some(task) = task else {
            self.subtasks.borrow_mut().take();
            return;
        };
        if current.as_deref() == Some(task) {
            return;
        }
        *self.subtasks.borrow_mut() = Some(Subtasks {
            task: task.to_string(),
            list: Vec::new(),
        });
        let weak = Rc::downgrade(self);
        let store = self.cx.store.clone();
        let task = task.to_string();
        spawn(async move {
            let Ok(detail) = store.task_detail(&task).await else {
                return;
            };
            let Some(focus) = weak.upgrade() else { return };
            {
                let mut subtasks = focus.subtasks.borrow_mut();
                let Some(subtasks) = subtasks.as_mut().filter(|s| s.task == task) else {
                    return;
                };
                let mut loaded: Vec<_> = detail
                    .subtasks
                    .into_iter()
                    .map(|s| (Some(s.id), s.title, s.status == "done"))
                    .collect();
                subtasks.list.retain(|(id, ..)| {
                    let id = id.as_deref().map(|i| store.server_id(i));
                    !loaded.iter().any(|(l, ..)| *l == id)
                });
                loaded.append(&mut subtasks.list);
                subtasks.list = loaded;
            }
            focus.show_subtasks();
        });
    }

    fn show_subtasks(&self) {
        let rows: Vec<SubtaskItem> = self
            .subtasks
            .borrow()
            .iter()
            .flat_map(|s| s.list.iter())
            .map(|(id, title, done)| SubtaskItem {
                title: title.as_str().into(),
                done: *done,
                pending: id.is_none(),
            })
            .collect();
        self.state(|g| g.set_subtasks(ModelRc::new(VecModel::from(rows))));
    }

    fn subtask_added(&self, text: &str) {
        let title = text.trim();
        let Some(task) = self.running().and_then(|s| s.task_id) else {
            return;
        };
        if title.is_empty() {
            return;
        }
        let id = self.write(Write::CreateTask {
            id: String::new(),
            input: TaskInput {
                title: Some(title.to_string()),
                parent_id: Some(Some(task)),
                ..TaskInput::default()
            },
        });
        if let Some(subtasks) = self.subtasks.borrow_mut().as_mut() {
            subtasks.list.push((id, title.to_string(), false));
        }
        self.state(|g| g.set_subtask_text(SharedString::new()));
        self.show_subtasks();
    }

    /// Checking off the last open subtask completes the task and finishes
    /// the session.
    fn subtask_toggled(&self, index: usize, done: bool) {
        let id = {
            let mut subtasks = self.subtasks.borrow_mut();
            let Some(row) = subtasks.as_mut().and_then(|s| s.list.get_mut(index)) else {
                return;
            };
            row.2 = done;
            row.0.clone()
        };
        let Some(id) = id else { return };
        self.write(Write::Task {
            id,
            action: if done {
                TaskAction::Complete
            } else {
                TaskAction::Reopen
            },
        });
        let all_done = self
            .subtasks
            .borrow()
            .as_ref()
            .is_some_and(|s| s.list.iter().all(|(.., done)| *done));
        if all_done {
            self.finish(Some("done"));
        }
        self.show_subtasks();
    }

    // Drawing -------------------------------------------------------------

    fn show(self: &Rc<Self>) {
        let now = now_ms();
        let session = self.session();
        let store = &self.cx.store;
        let tasks = store.tasks();
        let current = session.as_ref().and_then(|s| s.task_id.clone());
        let task = current.as_deref().and_then(|id| store.task(id));

        let suggested = suggestions(&tasks, current.as_deref(), now);
        let now_task = suggested
            .first()
            .filter(|t| block(t).is_some_and(|(start, _)| start <= now));
        let up_next: Vec<&Task> = suggested
            .iter()
            .filter(|t| Some(t.id.as_str()) != now_task.map(|n| n.id.as_str()))
            .take(3)
            .collect();
        let twelve = self.twelve_hour();
        let up_rows: Vec<RowItem> = up_next
            .iter()
            .enumerate()
            .map(|(i, t)| RowItem {
                title: t.title.as_str().into(),
                trailing: match t.scheduled_at.as_deref().and_then(ms) {
                    Some(at) => clock(at, twelve),
                    None => t.duration_minutes.map(minutes_label).unwrap_or_default(),
                }
                .into(),
                initials: (i + 1).to_string().into(),
                ..RowItem::default()
            })
            .collect();
        *self.up_next.borrow_mut() = up_next.iter().map(|t| t.id.clone()).collect();
        *self.now_task.borrow_mut() = now_task.map(|t| t.id.clone());
        *self.next.borrow_mut() = suggested.first().map(|t| t.id.clone());

        let mut finished: Vec<FocusSession> = store
            .focus_sessions()
            .into_iter()
            .filter(|s| s.ended_at.is_some())
            .collect();
        finished.sort_by(|a, b| b.started_at.cmp(&a.started_at));
        let history: Vec<RowItem> = finished
            .iter()
            .map(|s| {
                let took = match (ms(&s.started_at), s.ended_at.as_deref().and_then(ms)) {
                    (Some(from), Some(to)) => clock_time((to - from) / 1000),
                    _ => String::new(),
                };
                RowItem {
                    title: s.task_title.as_deref().unwrap_or("No task").into(),
                    trailing: format!("{took} · {}", relative(&s.started_at, now)).into(),
                    icon: if s.outcome.as_deref() == Some("finished") {
                        IconName::Check
                    } else {
                        IconName::Minus
                    },
                    ..RowItem::default()
                }
            })
            .collect();
        *self.history.borrow_mut() = finished.into_iter().map(|s| s.id).collect();

        let running = session.as_ref().is_some_and(|s| s.ended_at.is_none());
        self.load_subtasks(if running { current.as_deref() } else { None });
        self.state(|g| {
            g.set_up_next(ModelRc::new(VecModel::from(up_rows)));
            g.set_history(ModelRc::new(VecModel::from(history)));
            match &session {
                None => {
                    g.set_mode(FocusMode::Offer);
                    g.set_eyebrow(
                        if now_task.is_some() {
                            "Scheduled now"
                        } else {
                            "Nothing scheduled now"
                        }
                        .into(),
                    );
                    g.set_title(
                        now_task
                            .map_or("Focus without a task", |t| t.title.as_str())
                            .into(),
                    );
                    let length = match now_task.and_then(block) {
                        Some((_, end)) => format!("Until {}", clock(end, twelve)),
                        None => minutes_label(DEFAULT_MINUTES),
                    };
                    g.set_detail(length.into());
                }
                Some(s) if s.ended_at.is_some() => {
                    let paused = task.as_ref().is_some_and(|t| t.paused_at.is_some());
                    g.set_mode(FocusMode::Ended);
                    g.set_eyebrow(
                        if s.outcome.as_deref() == Some("finished") {
                            "Done"
                        } else if paused {
                            "Paused"
                        } else {
                            "Stopped"
                        }
                        .into(),
                    );
                    g.set_title(s.task_title.as_deref().unwrap_or("No task").into());
                    let elapsed = timing(s, task.as_ref(), now).map_or(0, |t| t.elapsed);
                    g.set_detail(format!("{} in total", clock_time(elapsed)).into());
                    g.set_can_resume(paused && s.task_id.is_some());
                    let next = suggested.first().map_or("", |t| t.title.as_str());
                    g.set_next_title(next.into());
                }
                Some(s) => {
                    g.set_mode(FocusMode::Running);
                    g.set_has_task(s.task_id.is_some());
                    g.set_title(s.task_title.as_deref().unwrap_or("Focus").into());
                    let projects = store.projects();
                    let project = project(
                        &projects,
                        task.as_ref().and_then(|t| t.project_id.as_deref()),
                    );
                    let name = match (project, &s.task_id) {
                        (Some(p), _) => p.name.as_str(),
                        (None, Some(_)) => "Task",
                        (None, None) => "Focus",
                    };
                    g.set_project(name.into());
                    g.set_project_color(project.map_or(Color::default(), |p| color(&p.color)));
                    g.set_auto_extend(s.auto_extend);
                    g.set_can_extend(s.planned_minutes < MAX_MINUTES);
                    let extend: Vec<MenuEntry> = EXTEND_STEPS
                        .iter()
                        .map(|m| entry(&format!("extend-{m}"), &format!("+{}", minutes_label(*m))))
                        .collect();
                    g.set_extend_items(ModelRc::new(VecModel::from(extend)));
                    g.set_actions(ModelRc::new(VecModel::from(self.actions(s))));
                }
            }
        });
        self.show_subtasks();
        self.draw_clock();
    }

    fn actions(&self, s: &FocusSession) -> Vec<MenuEntry> {
        let shortcut = |action: &str| -> SharedString {
            self.cx.registry.label(action).unwrap_or_default().into()
        };
        let keyed = |id: &str, label: &str, action: &str| MenuEntry {
            shortcut: shortcut(action),
            ..entry(id, label)
        };
        let separator = |id: &str| MenuEntry {
            kind: MenuKind::Separator,
            ..entry(id, "")
        };
        let mut items = Vec::new();
        if s.task_id.is_some() {
            items.push(keyed("complete", "Complete", "focus.finish"));
            items.push(keyed("complete-now", "Complete now", "focus.finish-now"));
            items.push(keyed("pause", "Pause", "focus.pause"));
            items.push(separator("tasks-end"));
        }
        items.push(MenuEntry {
            kind: MenuKind::Submenu,
            disabled: s.planned_minutes >= MAX_MINUTES,
            ..entry("extend-menu", "Extend")
        });
        for m in EXTEND_STEPS {
            items.push(MenuEntry {
                parent: "extend-menu".into(),
                ..entry(&format!("extend-{m}"), &format!("+{}", minutes_label(m)))
            });
        }
        items.push(MenuEntry {
            disabled: s.planned_minutes <= 1,
            ..keyed("shorten", &format!("Shorten by {STEP} min"), "focus.shorten")
        });
        let auto = if s.auto_extend {
            "Turn off auto-extend"
        } else {
            "Auto-extend"
        };
        items.push(keyed("auto-extend", auto, "focus.auto-extend"));
        if s.task_id.is_some() {
            items.push(separator("task-start"));
            items.push(keyed("add-subtask", "Add subtask", "focus.add-subtask"));
            items.push(keyed("edit-task", "Edit task", "focus.edit-task"));
            items.push(entry("move-to-inbox", "Move to inbox"));
        }
        items.push(separator("stop-start"));
        items.push(entry("stop", "Stop session"));
        items
    }

    /// Adds time when auto-extend is on and the planned time has run out,
    /// then draws the clock. Only the timer calls this: a write from
    /// `show` would redraw the screen while it is being drawn.
    fn tick(&self) {
        let Some(s) = self.running() else { return };
        let task = s.task_id.as_deref().and_then(|id| self.cx.store.task(id));
        let Some(t) = timing(&s, task.as_ref(), now_ms()) else {
            return;
        };
        if s.auto_extend && t.left <= 0 && s.planned_minutes < MAX_MINUTES {
            self.stretch(STEP);
        }
        self.draw_clock();
    }

    fn draw_clock(&self) {
        let Some(s) = self.running() else { return };
        let task = s.task_id.as_deref().and_then(|id| self.cx.store.task(id));
        let Some(t) = timing(&s, task.as_ref(), now_ms()) else {
            return;
        };
        let twelve = self.twelve_hour();
        self.state(|g| {
            g.set_over(t.left < 0);
            g.set_total(minutes_label(t.total).into());
            g.set_used(t.used);
            g.set_left(left_label(t.left).into());
            g.set_range(format!("{} – {}", clock(t.from, twelve), clock(t.end, twelve)).into());
        });
    }

    fn twelve_hour(&self) -> bool {
        self.cx.store.me().is_some_and(|me| {
            me.account
                .preferences
                .get("time_format")
                .and_then(|v| v.as_str())
                == Some("12h")
        })
    }
}

/// Starts a session on `task`, or without one, unless one is running.
/// The planned length is the time left in the task's block when the block
/// is under way, else the task's length, else 25 minutes.
pub(crate) fn start(cx: &Context, task: Option<&str>) {
    let task = task.and_then(|id| cx.store.task(id));
    let now = now_ms();
    let left = task
        .as_ref()
        .and_then(block)
        .filter(|(start, end)| *start <= now && *end > now)
        .map(|(_, end)| (end - now + 59_999) / 60_000);
    let minutes = left
        .or_else(|| task.as_ref().and_then(|t| t.duration_minutes))
        .unwrap_or(DEFAULT_MINUTES)
        .clamp(1, MAX_MINUTES);
    send(
        cx,
        Write::StartFocus {
            id: String::new(),
            input: StartFocus {
                task_id: task.map(|t| t.id),
                planned_minutes: Some(minutes),
                started_at: None,
            },
        },
    );
}

/// The calendar's and the palette's "Focus": starts on the task whose
/// block is under way, or without a task, and opens the screen.
pub(crate) fn start_now(cx: &Context) {
    let now = now_ms();
    let under_way = cx
        .store
        .tasks()
        .into_iter()
        .filter(|t| t.status != "done" && t.parent_id.is_none())
        .find(|t| block(t).is_some_and(|(start, end)| start <= now && end > now));
    start(cx, under_way.as_ref().map(|t| t.id.as_str()));
    (cx.navigate)(Route::Focus(None));
}

/// The palette's "Stop focus session".
pub(crate) fn stop(cx: &Context) {
    let running = cx
        .store
        .focus_sessions()
        .into_iter()
        .find(|s| s.ended_at.is_none());
    if let Some(s) = running {
        send(
            cx,
            Write::FinishFocus {
                id: s.id,
                input: FinishFocus {
                    outcome: Some("stopped".into()),
                    ..FinishFocus::default()
                },
            },
        );
    }
}

pub(crate) fn is_running(cx: &Context) -> bool {
    cx.store
        .focus_sessions()
        .iter()
        .any(|s| s.ended_at.is_none())
}

fn send(cx: &Context, write: Write) -> Option<String> {
    let id = cx.store.write(write);
    (cx.changed)();
    let store = cx.store.clone();
    let changed = cx.changed.clone();
    spawn(async move {
        store.flush().await;
        changed();
    });
    id
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}

fn now_ms() -> i64 {
    SystemClock.now_ms()
}

fn ms(iso: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(iso)
        .ok()
        .map(|d| d.timestamp_millis())
}

/// A task's calendar block in milliseconds, when it is scheduled.
fn block(task: &Task) -> Option<(i64, i64)> {
    let start = ms(task.scheduled_at.as_deref()?)?;
    let end = match (task.duration_minutes, task.scheduled_end.as_deref().and_then(ms)) {
        (Some(minutes), _) => start + minutes * 60_000,
        (None, Some(end)) => end,
        (None, None) => start + BLOCK_MINUTES * 60_000,
    };
    Some((start, end))
}

/// Tasks scheduled later today that have not ended, by start, then open
/// tasks with no schedule; at most four, without `current`.
fn suggestions(tasks: &[Task], current: Option<&str>, now: i64) -> Vec<Task> {
    let today = today();
    let open: Vec<&Task> = tasks
        .iter()
        .filter(|t| t.status != "done" && t.parent_id.is_none() && Some(t.id.as_str()) != current)
        .collect();
    let mut scheduled: Vec<(i64, &Task)> = open
        .iter()
        .filter_map(|t| {
            let (start, end) = block(t)?;
            let on_today = t.scheduled_at.as_deref().and_then(local_day) == Some(today);
            (end > now && on_today).then_some((start, *t))
        })
        .collect();
    scheduled.sort_by_key(|(start, _)| *start);
    scheduled
        .into_iter()
        .map(|(_, t)| t)
        .chain(open.iter().copied().filter(|t| t.scheduled_at.is_none()))
        .take(4)
        .cloned()
        .collect()
}

struct Timing {
    /// Where the range starts: the block's start when the session began
    /// during the block.
    from: i64,
    end: i64,
    /// Seconds left; below zero once over.
    left: i64,
    elapsed: i64,
    /// Minutes from `from` to `end`.
    total: i64,
    /// The share of the range used; above 1 once over.
    used: f32,
}

fn timing(s: &FocusSession, task: Option<&Task>, now: i64) -> Option<Timing> {
    let started = ms(&s.started_at)?;
    let end = started + s.planned_minutes * 60_000;
    let block = match task {
        Some(t) => block(t),
        None => s
            .task_scheduled_at
            .as_deref()
            .and_then(ms)
            .map(|start| (start, end)),
    };
    let from = match block {
        Some((start, block_end)) if start <= started && block_end > started => start,
        _ => started,
    };
    let at = s.ended_at.as_deref().and_then(ms).unwrap_or(now);
    let span = (end - from).max(1);
    Some(Timing {
        from,
        end,
        left: ((end - at) as f64 / 1000.0).round() as i64,
        elapsed: ((at - started) / 1000).max(0),
        total: ((end - from) as f64 / 60_000.0).round() as i64,
        used: ((at - from) as f64 / span as f64).max(0.0) as f32,
    })
}

/// "0:42 remaining" in the last minute, "35 min remaining" before it and
/// "5 min over" after.
fn left_label(left: i64) -> String {
    let minutes = (left.abs() + 59) / 60;
    if (0..60).contains(&left) {
        format!("{} remaining", clock_time(left))
    } else if left < 0 {
        format!("{} over", minutes_label(minutes))
    } else {
        format!("{} remaining", minutes_label(minutes))
    }
}

/// "25 min", "1 h", "1 h 5 min".
fn minutes_label(minutes: i64) -> String {
    match (minutes / 60, minutes % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

/// "4:05" or "1:02:10".
fn clock_time(seconds: i64) -> String {
    let s = seconds.abs();
    let sign = if seconds < 0 { "-" } else { "" };
    match s / 3600 {
        0 => format!("{sign}{}:{:02}", s / 60, s % 60),
        h => format!("{sign}{h}:{:02}:{:02}", s / 60 % 60, s % 60),
    }
}

/// The time on this device: "09:30", or "9:30 am".
fn clock(at: i64, twelve_hour: bool) -> String {
    let Some(local) = Local.timestamp_millis_opt(at).single() else {
        return String::new();
    };
    if !twelve_hour {
        return local.format("%H:%M").to_string();
    }
    let suffix = if local.hour() < 12 { "am" } else { "pm" };
    let hour = match local.hour() % 12 {
        0 => 12,
        h => h,
    };
    format!("{hour}:{:02} {suffix}", local.minute())
}

/// "just now", "12 min ago", "3 h ago", then the date.
fn relative(iso: &str, now: i64) -> String {
    let Some(at) = ms(iso) else {
        return String::new();
    };
    let minutes = ((now - at) as f64 / 60_000.0).round() as i64;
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
    match local_day(iso) {
        Some(day) if day.year() == today().year() => day_month(day),
        Some(day) => format!("{} {}", day_month(day), day.year()),
        None => String::new(),
    }
}

fn entry(id: &str, label: &str) -> MenuEntry {
    MenuEntry {
        id: id.into(),
        label: label.into(),
        icon: IconName::None,
        ..MenuEntry::default()
    }
}
