//! The task editor dialog (docs/behaviour/tasks/task-editor.md, subtasks.md
//! and recurrence.md). The window hosts it once (`TaskEditorHost` in
//! app.slint). Open it with [`open`], or from Slint with
//! `TaskEditorState.open-task(id)` and `TaskEditorState.new-task()`.

pub(crate) mod values;

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::api::focus::StartFocus;
use aquamarine_core::api::tasks::{Parsed, Task, TaskInput};
use aquamarine_core::links::{CoreKind, CoreRef, core_label};
use aquamarine_core::recurrence::Recurrence;
use aquamarine_core::store::{TaskAction, Write, is_local};
use aquamarine_kit::{Action, Collapse, IconName, OptionItem};
use slint::{ComponentHandle, Model, ModelRc, SharedString, Timer, TimerMode, VecModel};

use crate::fields::notes::{NEW_PAGE, NoteSearch, linked_page};
use crate::fields::record_links::RecordLinks;
use crate::fields::values::{
    TagsInput, ValuePicker, known_categories, known_locations, known_tags,
};
use crate::fields::{Ask, confirm};
use crate::route::Route;
use crate::screens::Context;
use crate::{AppState, AppWindow, SubtaskItem, TaskEditorState};

use values::{PRIORITIES, Parsable, Values, durations, minutes};

/// How long after the last keystroke the title is parsed.
const PARSE_AFTER: Duration = Duration::from_millis(300);
const EXAMPLE: &str = "Try “call mum tomorrow 5pm @ home #family”";

/// What the editor opens on.
#[derive(Clone, Debug, PartialEq)]
pub enum TaskTarget {
    Existing(String),
    /// A new task with the starting fields a view's add control gives it,
    /// such as a due date; they count as set by hand.
    New(Box<TaskInput>),
}

/// Connects the window's `TaskEditorState` openers to the shell's context.
pub(crate) fn connect(state: &Rc<AppState>, window: &AppWindow) {
    let editor = window.global::<TaskEditorState>();
    let weak = Rc::downgrade(state);
    editor.on_open_task(move |id| {
        if let Some(cx) = weak.upgrade().and_then(|s| crate::shell::context(&s)) {
            open(&cx, TaskTarget::Existing(id.into()));
        }
    });
    let weak = Rc::downgrade(state);
    editor.on_new_task(move || {
        if let Some(cx) = weak.upgrade().and_then(|s| crate::shell::context(&s)) {
            open(&cx, TaskTarget::New(Box::default()));
        }
    });
}

/// Opens the dialog, in place of one already open.
pub fn open(cx: &Context, target: TaskTarget) {
    let Some(window) = cx.window.upgrade() else {
        return;
    };
    let editor = Editor::new(cx, &window, target);
    editor.show(&window);
    bind(&editor, &window);
    let g = window.global::<TaskEditorState>();
    g.set_open_requests(g.get_open_requests().wrapping_add(1));
    editor.load_subtasks();
}

#[derive(Clone, Debug)]
struct Subtask {
    /// `None` until a new task's line is made on save.
    id: Option<String>,
    title: String,
    done: bool,
}

struct Editor {
    cx: Context,
    /// The task being edited; `None` for a new one.
    task: Option<Task>,
    missing: bool,
    start: TaskInput,
    /// The values the editor last put in the fields; a field that differs
    /// from them was changed by hand.
    shown: RefCell<Values>,
    by_hand: RefCell<HashSet<Parsable>>,
    projects: Vec<String>,
    durations: Vec<i64>,
    tags: TagsInput,
    category: ValuePicker,
    location: ValuePicker,
    pages: NoteSearch,
    links: RecordLinks,
    subtasks: RefCell<Vec<Subtask>>,
    rows: Rc<VecModel<SubtaskItem>>,
    timer: Timer,
    /// The title the server last parsed and its answer.
    parsed: RefCell<Option<(String, Parsed)>>,
    saving: Cell<bool>,
    closed: Cell<bool>,
}

impl Editor {
    fn new(cx: &Context, window: &AppWindow, target: TaskTarget) -> Rc<Editor> {
        let store = &cx.store;
        let (task, start, missing) = match target {
            TaskTarget::Existing(id) => match store.task(&id) {
                Some(task) => (Some(task), TaskInput::default(), false),
                None => (None, TaskInput::default(), true),
            },
            TaskTarget::New(start) => (None, *start, false),
        };
        let values = task
            .as_ref()
            .map_or_else(|| Values::of_input(&start), Values::of_task);
        let mut projects: Vec<_> = store
            .projects()
            .into_iter()
            .filter(|p| p.archived_at.is_none() || values.project.as_ref() == Some(&p.id))
            .collect();
        projects.sort_by(|a, b| (a.position, &a.name).cmp(&(b.position, &b.name)));
        let searching = |set: fn(&TaskEditorState, bool)| {
            let weak = window.as_weak();
            move |on| {
                if let Some(w) = weak.upgrade() {
                    set(&w.global::<TaskEditorState>(), on);
                }
            }
        };
        let own = task.as_ref().map(|t| {
            CoreRef {
                kind: CoreKind::Task,
                id: t.id.clone(),
            }
            .to_string()
        });
        let editor = Rc::new(Editor {
            cx: cx.clone(),
            missing,
            by_hand: RefCell::new(Values::given(&start).into_iter().collect()),
            start,
            durations: durations(values.duration),
            projects: projects.iter().map(|p| p.id.clone()).collect(),
            tags: TagsInput::new(
                known_tags(store),
                searching(|g, on| g.set_tag_searching(on)),
            ),
            category: ValuePicker::new(
                known_categories(store),
                searching(|g, on| g.set_category_searching(on)),
            ),
            location: ValuePicker::new(
                known_locations(store, &[]),
                searching(|g, on| g.set_location_searching(on)),
            ),
            pages: NoteSearch::new(searching(|g, on| g.set_page_searching(on))),
            links: RecordLinks::new(own, searching(|g, on| g.set_link_searching(on))),
            subtasks: RefCell::default(),
            rows: Rc::new(VecModel::default()),
            timer: Timer::default(),
            parsed: RefCell::default(),
            saving: Cell::new(false),
            closed: Cell::new(false),
            shown: RefCell::new(values),
            task,
        });
        let g = window.global::<TaskEditorState>();
        let names: Vec<OptionItem> = projects.iter().map(|p| option(&p.name)).collect();
        g.set_projects(ModelRc::new(VecModel::from(names)));
        editor
    }

    /// Fills the dialog with the starting values.
    fn show(&self, window: &AppWindow) {
        let g = window.global::<TaskEditorState>();
        let values = self.shown.borrow().clone();
        g.set_heading(
            if self.task.is_some() || self.missing {
                "Task"
            } else {
                "New task"
            }
            .into(),
        );
        g.set_missing(self.missing);
        g.set_saving(false);
        g.set_status(SharedString::new());
        g.set_title(values.title.as_str().into());
        g.set_title_hint(if values.title.is_empty() { EXAMPLE } else { "" }.into());
        let durations: Vec<OptionItem> = self
            .durations
            .iter()
            .map(|m| option(&minutes(*m)))
            .collect();
        g.set_durations(ModelRc::new(VecModel::from(durations)));
        let repeats: Vec<OptionItem> = Recurrence::CHOICES.iter().map(|(_, l)| option(l)).collect();
        g.set_repeats(ModelRc::new(VecModel::from(repeats)));
        let priorities: Vec<OptionItem> = PRIORITIES.iter().map(|l| option(l)).collect();
        g.set_priorities(ModelRc::new(VecModel::from(priorities)));
        self.put(&g, &values, &ALL);
        g.set_category(values.category.as_str().into());
        g.set_category_suggestions(self.category.model());
        g.set_location_suggestions(self.location.model());
        g.set_tag_suggestions(self.tags.suggestions());
        g.set_tag_chips(self.tags.chips());
        g.set_tag_text(SharedString::new());
        g.set_page_suggestions(self.pages.model());
        self.show_page(&g, &values.page);
        self.links.set(&self.cx.store, values.refs.clone());
        g.set_link_chips(self.links.chips());
        g.set_link_suggestions(self.links.suggestions());
        g.set_link_text(SharedString::new());
        g.set_notes(values.notes.as_str().into());
        g.set_subtasks(ModelRc::from(self.rows.clone()));
        g.set_subtask_text(SharedString::new());
        g.set_actions(ModelRc::new(VecModel::from(self.actions())));
    }

    /// Puts `values` of the `fields` that parsing may fill in the dialog.
    fn put(&self, g: &TaskEditorState, values: &Values, fields: &[Parsable]) {
        for field in fields {
            match field {
                Parsable::Scheduled => {
                    g.set_scheduled_date(values.scheduled_date.as_str().into());
                    g.set_scheduled_time(values.scheduled_time.as_str().into());
                }
                Parsable::Duration => g.set_duration(
                    values
                        .duration
                        .and_then(|m| self.durations.iter().position(|d| *d == m))
                        .map_or(-1, |i| i as i32),
                ),
                Parsable::Recurrence => g.set_repeat(
                    Recurrence::CHOICES
                        .iter()
                        .position(|(r, _)| *r == values.recurrence)
                        .unwrap_or(0) as i32,
                ),
                Parsable::Due => g.set_due(values.due.as_str().into()),
                Parsable::Priority => g.set_priority(values.priority.clamp(0, 3) as i32),
                Parsable::Project => g.set_project(
                    values
                        .project
                        .as_ref()
                        .and_then(|p| self.projects.iter().position(|id| id == p))
                        .map_or(-1, |i| i as i32),
                ),
                Parsable::Tags => self.tags.set(values.tags.clone()),
                Parsable::Location => g.set_location(values.location.as_str().into()),
            }
        }
    }

    fn show_page(&self, g: &TaskEditorState, page: &str) {
        let text = match page {
            "" => String::new(),
            NEW_PAGE => "New page".to_string(),
            id => CoreRef::parse(&format!("aquamarine/note-{id}"))
                .and_then(|r| core_label(&self.cx.store, &r))
                .unwrap_or_else(|| "Unavailable".to_string()),
        };
        g.set_page_text(text.into());
        g.set_page_linked(!page.is_empty());
        g.set_page_can_open(!page.is_empty() && page != NEW_PAGE);
        self.shown.borrow_mut().page = page.to_string();
    }

    /// What the dialog holds now.
    fn read(&self) -> Option<Values> {
        let window = self.cx.window.upgrade()?;
        let g = window.global::<TaskEditorState>();
        let index = |i: i32| usize::try_from(i).ok();
        let shown = self.shown.borrow();
        // The page picker's text is the page's title until it is cleared.
        let page = if g.get_page_text().is_empty() {
            String::new()
        } else {
            shown.page.clone()
        };
        Some(Values {
            title: g.get_title().trim().to_string(),
            scheduled_date: g.get_scheduled_date().into(),
            scheduled_time: g.get_scheduled_time().into(),
            duration: index(g.get_duration()).and_then(|i| self.durations.get(i).copied()),
            recurrence: index(g.get_repeat())
                .and_then(|i| Recurrence::CHOICES.get(i))
                .and_then(|(r, _)| *r),
            due: g.get_due().into(),
            priority: i64::from(g.get_priority().max(0)),
            // A project this device has not synced yet is not in the list;
            // the task keeps it.
            project: match index(g.get_project()) {
                Some(i) => self.projects.get(i).cloned(),
                None => shown.project.clone().filter(|p| !self.projects.contains(p)),
            },
            category: g.get_category().into(),
            tags: self.tags.tags(),
            location: g.get_location().into(),
            page,
            refs: self.links.refs(),
            notes: g.get_notes().into(),
        })
    }

    fn actions(&self) -> Vec<Action> {
        let Some(task) = &self.task else {
            return Vec::new();
        };
        let done = task.status == "done";
        let paused = task.paused_at.is_some();
        let action = |id: &str, label: &str, icon, collapse, danger| Action {
            id: id.into(),
            label: label.into(),
            icon,
            collapse,
            primary: false,
            danger,
            disabled: false,
        };
        let mut list = vec![if done {
            action(
                "reopen",
                "Reopen",
                IconName::ArrowLeft,
                Collapse::Never,
                false,
            )
        } else {
            action("done", "Done", IconName::Check, Collapse::Never, false)
        }];
        if !done && !is_local(&task.id) {
            list.push(action(
                "focus",
                "Focus",
                IconName::Clock,
                Collapse::Compact,
                false,
            ));
        }
        if !done {
            list.push(if paused {
                action(
                    "resume",
                    "Resume",
                    IconName::ArrowRight,
                    Collapse::Compact,
                    false,
                )
            } else {
                action("pause", "Pause", IconName::Minus, Collapse::Compact, false)
            });
        }
        if task.scheduled_at.is_some() {
            list.push(action(
                "unschedule",
                "Unschedule",
                IconName::Calendar,
                Collapse::Compact,
                false,
            ));
        }
        list.push(action(
            "delete",
            "Delete",
            IconName::Trash,
            Collapse::Compact,
            true,
        ));
        list
    }

    fn state(&self, f: impl FnOnce(&TaskEditorState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<TaskEditorState>());
        }
    }

    fn close(&self) {
        self.closed.set(true);
        self.timer.stop();
        self.state(|g| {
            g.set_saving(false);
            g.set_close_requests(g.get_close_requests().wrapping_add(1));
        });
    }

    /// Applies `write` here and sends it in the background.
    fn write(&self, write: Write) -> Option<String> {
        let id = self.cx.store.write(write);
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
        id
    }

    // The title ------------------------------------------------------------

    fn title_edited(self: &Rc<Self>, text: &str) {
        self.parsed.borrow_mut().take();
        self.state(|g| g.set_title_hint(if text.trim().is_empty() { EXAMPLE } else { "" }.into()));
        let weak = Rc::downgrade(self);
        self.timer
            .start(TimerMode::SingleShot, PARSE_AFTER, move || {
                if let Some(editor) = weak.upgrade() {
                    spawn(async move { editor.parse().await });
                }
            });
    }

    /// Parses the typed title and fills the fields not set by hand. Does
    /// nothing for a title that was not changed, or that already parsed.
    async fn parse(self: &Rc<Self>) {
        let Some(raw) = self.read().map(|v| v.title) else {
            return;
        };
        let unchanged = self.task.as_ref().is_some_and(|t| t.title == raw);
        let done = self
            .parsed
            .borrow()
            .as_ref()
            .is_some_and(|(r, _)| *r == raw);
        if raw.is_empty() || unchanged || done {
            return;
        }
        // Offline, the fields are left to fill by hand.
        let Ok(parsed) = self.cx.store.parse_capture(&raw).await else {
            return;
        };
        if self.closed.get() || self.read().is_none_or(|v| v.title != raw) {
            return;
        }
        self.apply(&parsed);
        let hint = if parsed.title != raw {
            format!("Saved as “{}”", parsed.title)
        } else {
            String::new()
        };
        self.state(|g| g.set_title_hint(hint.into()));
        *self.parsed.borrow_mut() = Some((raw, parsed));
    }

    fn apply(&self, parsed: &Parsed) {
        let Some(now) = self.read() else { return };
        let mut next = self.shown.borrow().clone();
        let mut fields = Vec::new();
        {
            let shown = self.shown.borrow();
            let mut by_hand = self.by_hand.borrow_mut();
            let mut fill = |field: Parsable, found: bool, set: &mut dyn FnMut(&mut Values)| {
                if now.differs(&shown, field) {
                    by_hand.insert(field);
                }
                if found && !by_hand.contains(&field) {
                    set(&mut next);
                    fields.push(field);
                }
            };
            fill(
                Parsable::Scheduled,
                parsed.scheduled_at.is_some(),
                &mut |v| {
                    let at = parsed.scheduled_at.as_deref().unwrap_or_default();
                    v.scheduled_date = at.get(..10).unwrap_or_default().to_string();
                    v.scheduled_time = at.get(11..16).unwrap_or_default().to_string();
                },
            );
            fill(
                Parsable::Duration,
                parsed.duration_minutes.is_some(),
                &mut |v| {
                    v.duration = parsed.duration_minutes;
                },
            );
            fill(Parsable::Priority, parsed.priority != 0, &mut |v| {
                v.priority = parsed.priority;
            });
            fill(Parsable::Project, parsed.project_id.is_some(), &mut |v| {
                v.project = parsed.project_id.clone();
            });
            fill(
                Parsable::Recurrence,
                parsed.recurrence.is_some(),
                &mut |v| {
                    v.recurrence = parsed.recurrence.as_deref().and_then(Recurrence::parse);
                },
            );
            fill(Parsable::Due, parsed.due_on.is_some(), &mut |v| {
                v.due = parsed.due_on.clone().unwrap_or_default();
            });
            fill(Parsable::Location, parsed.location.is_some(), &mut |v| {
                v.location = parsed.location.clone().unwrap_or_default();
            });
            fill(Parsable::Tags, !parsed.tags.is_empty(), &mut |v| {
                let mut tags = v.tags.clone();
                for tag in &parsed.tags {
                    if !tags.contains(tag) {
                        tags.push(tag.clone());
                    }
                }
                v.tags = tags;
            });
        }
        // A parsed length that is not a choice is not offered.
        if next.duration.is_some_and(|m| !self.durations.contains(&m)) {
            next.duration = self.shown.borrow().duration;
        }
        *self.shown.borrow_mut() = next.clone();
        self.state(|g| self.put(g, &next, &fields));
    }

    // Saving ---------------------------------------------------------------

    /// From Save, Enter or Ctrl+Enter. False with a blank title.
    fn save(self: &Rc<Self>, then: Option<Route>) -> bool {
        if self.read().is_none_or(|v| v.title.is_empty()) {
            return false;
        }
        if self.saving.replace(true) {
            return true;
        }
        self.timer.stop();
        self.state(|g| {
            g.set_saving(true);
            g.set_status("Saving".into());
        });
        let editor = self.clone();
        spawn(async move {
            // Enter inside the wait still fills the fields from the title.
            editor.parse().await;
            if !editor.closed.get() {
                editor.commit();
                if let Some(route) = then {
                    (editor.cx.navigate)(route);
                }
            }
        });
        true
    }

    fn commit(&self) {
        let Some(mut values) = self.read() else {
            return;
        };
        if let Some((raw, parsed)) = self.parsed.borrow().as_ref()
            && *raw == values.title
        {
            values.title = parsed.title.clone();
        }
        let store = &self.cx.store;
        values.page = linked_page(store, &values.page, &values.title).unwrap_or_default();
        match &self.task {
            Some(task) => {
                let input = values.edit(task);
                if input != TaskInput::default() {
                    self.write(Write::UpdateTask {
                        id: task.id.clone(),
                        input,
                    });
                }
            }
            None => {
                let id = self.write(Write::CreateTask {
                    id: String::new(),
                    input: values.create(&self.start),
                });
                for line in self.subtasks.borrow().iter().filter(|s| s.id.is_none()) {
                    self.write(Write::CreateTask {
                        id: String::new(),
                        input: TaskInput {
                            title: Some(line.title.clone()),
                            parent_id: Some(id.clone()),
                            ..TaskInput::default()
                        },
                    });
                }
            }
        }
        self.close();
    }

    fn action(self: &Rc<Self>, id: &str) {
        let Some(task) = self.task.clone() else {
            return;
        };
        let act = |action| Write::Task {
            id: task.id.clone(),
            action,
        };
        match id {
            "done" => self.write(act(TaskAction::Complete)),
            "reopen" => self.write(act(TaskAction::Reopen)),
            "pause" => self.write(act(TaskAction::Pause)),
            "resume" => self.write(act(TaskAction::Resume)),
            "unschedule" => self.write(act(TaskAction::Unschedule)),
            "focus" => {
                self.write(Write::StartFocus {
                    id: String::new(),
                    input: StartFocus {
                        task_id: Some(task.id.clone()),
                        ..StartFocus::default()
                    },
                });
                self.close();
                (self.cx.navigate)(Route::Focus(None));
                return;
            }
            "delete" => {
                let Some(window) = self.cx.window.upgrade() else {
                    return;
                };
                let asked = confirm(
                    &window,
                    Ask {
                        title: format!("Delete “{}”?", task.title),
                        body: "Its subtasks are deleted too.".into(),
                        action: "Delete".into(),
                        danger: true,
                    },
                );
                let editor = self.clone();
                spawn(async move {
                    if asked.await && !editor.closed.get() {
                        editor.write(Write::DeleteTask { id: task.id });
                        editor.close();
                    }
                });
                return;
            }
            _ => return,
        };
        self.close();
    }

    // Subtasks -------------------------------------------------------------

    /// The subtasks of an existing task, from the server. Offline the list
    /// shows only those added here.
    fn load_subtasks(self: &Rc<Self>) {
        let Some(task) = &self.task else { return };
        let id = task.id.clone();
        let editor = self.clone();
        spawn(async move {
            let Ok(detail) = editor.cx.store.task_detail(&id).await else {
                return;
            };
            if editor.closed.get() {
                return;
            }
            let mut loaded: Vec<Subtask> = detail
                .subtasks
                .into_iter()
                .map(|s| Subtask {
                    done: s.status == "done",
                    id: Some(s.id),
                    title: s.title,
                })
                .collect();
            let mut list = editor.subtasks.borrow_mut();
            let store = &editor.cx.store;
            list.retain(|added| {
                let id = added.id.as_deref().map(|i| store.server_id(i));
                !loaded.iter().any(|l| l.id == id)
            });
            loaded.append(&mut list);
            *list = loaded;
            drop(list);
            editor.redraw_subtasks();
        });
    }

    fn redraw_subtasks(&self) {
        let rows: Vec<SubtaskItem> = self
            .subtasks
            .borrow()
            .iter()
            .map(|s| SubtaskItem {
                title: s.title.as_str().into(),
                done: s.done,
                pending: s.id.is_none(),
            })
            .collect();
        self.rows.set_vec(rows);
    }

    fn subtask_added(&self, text: &str) {
        let title = text.trim();
        if title.is_empty() {
            return;
        }
        let id = self.task.as_ref().and_then(|task| {
            self.write(Write::CreateTask {
                id: String::new(),
                input: TaskInput {
                    title: Some(title.to_string()),
                    parent_id: Some(Some(task.id.clone())),
                    ..TaskInput::default()
                },
            })
        });
        self.subtasks.borrow_mut().push(Subtask {
            id,
            title: title.to_string(),
            done: false,
        });
        self.state(|g| g.set_subtask_text(SharedString::new()));
        self.redraw_subtasks();
    }

    fn subtask_toggled(&self, index: usize, done: bool) {
        let Some(id) = self.subtasks.borrow().get(index).and_then(|s| s.id.clone()) else {
            return;
        };
        let action = if done {
            TaskAction::Complete
        } else {
            TaskAction::Reopen
        };
        self.write(Write::Task { id, action });
        if let Some(s) = self.subtasks.borrow_mut().get_mut(index) {
            s.done = done;
        }
        if let Some(mut row) = self.rows.row_data(index) {
            row.done = done;
            self.rows.set_row_data(index, row);
        }
    }

    fn subtask_removed(&self, index: usize) {
        if index >= self.subtasks.borrow().len() {
            return;
        }
        let removed = self.subtasks.borrow_mut().remove(index);
        if let Some(id) = removed.id {
            self.write(Write::DeleteTask { id });
        }
        self.rows.remove(index);
    }
}

const ALL: [Parsable; 8] = [
    Parsable::Scheduled,
    Parsable::Duration,
    Parsable::Recurrence,
    Parsable::Due,
    Parsable::Priority,
    Parsable::Project,
    Parsable::Tags,
    Parsable::Location,
];

/// Connects the dialog's callbacks to `editor`, replacing the last one's.
fn bind(editor: &Rc<Editor>, window: &AppWindow) {
    let g = window.global::<TaskEditorState>();
    let on = |f: fn(&Rc<Editor>)| {
        let editor = editor.clone();
        move || f(&editor)
    };
    let with_text = |f: fn(&Rc<Editor>, &str)| {
        let editor = editor.clone();
        move |text: SharedString| f(&editor, &text)
    };
    let with_index = |f: fn(&Rc<Editor>, usize)| {
        let editor = editor.clone();
        move |index: i32| {
            if let Ok(index) = usize::try_from(index) {
                f(&editor, index);
            }
        }
    };
    let e = editor.clone();
    g.on_save(move || e.save(None));
    g.on_dismissed(on(|e| {
        e.closed.set(true);
        e.timer.stop();
    }));
    g.on_title_edited(with_text(|e, text| e.title_edited(text)));
    g.on_action(with_text(|e, id| e.action(id)));
    g.on_category_query(with_text(|e, text| e.category.query(text)));
    g.on_location_query(with_text(|e, text| e.location.query(text)));
    g.on_tag_query(with_text(|e, text| e.tags.query(text)));
    g.on_tag_picked(with_index(|e, i| {
        e.tags.picked(i);
        e.state(|g| g.set_tag_text(SharedString::new()));
    }));
    g.on_tag_added(with_text(|e, text| {
        e.tags.added(text);
        e.state(|g| g.set_tag_text(SharedString::new()));
    }));
    g.on_tag_removed(with_index(|e, i| {
        e.tags.removed(i);
    }));
    g.on_page_query(with_text(|e, text| e.pages.query(&e.cx.store, text, None)));
    g.on_page_picked(with_index(|e, i| {
        if let Some(note) = e.pages.picked(i) {
            e.state(|g| e.show_page(g, &note.id));
        }
    }));
    g.on_page_new(on(|e| e.state(|g| e.show_page(g, NEW_PAGE))));
    // Saves first; a blank title cannot save, so the page does not open.
    g.on_page_open(on(|e| {
        let page = e.shown.borrow().page.clone();
        if !page.is_empty() && page != NEW_PAGE {
            e.save(Some(Route::Page(page)));
        }
    }));
    g.on_link_query(with_text(|e, text| e.links.query(&e.cx.store, text)));
    g.on_link_picked(with_index(|e, i| {
        e.links.picked(i);
        e.state(|g| g.set_link_text(SharedString::new()));
    }));
    g.on_link_removed(with_index(|e, i| {
        e.links.removed(i);
    }));
    g.on_subtask_added(with_text(|e, text| e.subtask_added(text)));
    let e = editor.clone();
    g.on_subtask_toggled(move |index, done| {
        if let Ok(index) = usize::try_from(index) {
            e.subtask_toggled(index, done);
        }
    });
    g.on_subtask_removed(with_index(|e, i| e.subtask_removed(i)));
}

fn option(label: &str) -> OptionItem {
    OptionItem {
        label: label.into(),
        detail: SharedString::new(),
        icon: IconName::None,
        disabled: false,
    }
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
