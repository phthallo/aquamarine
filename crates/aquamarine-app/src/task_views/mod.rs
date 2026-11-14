//! The tasks screen's views and filter (docs/behaviour/tasks/task-views.md,
//! task-filters.md, drag-tasks.md). [`Views`] fills `TaskViewsState` and
//! writes what the user does on a card or a column.

mod columns;
mod filter;

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::{Task, TaskInput};
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{Collection, Event, TaskAction, Write};
use aquamarine_kit::{DragItem, IconName, OptionItem};
use serde_json::{Map, Value, json};
use slint::{Color, ComponentHandle, ModelRc, SharedString, Timer, VecModel};

use crate::drops::OnDrop;
use crate::fields::colors::{COLORS, index_of};
use crate::screens::Context;
use crate::task_editor::{self, TaskTarget};
use crate::task_line::{project, today};
use crate::{Date, TaskColumn, TaskLayout, TaskLine, TaskViewsState, TasksState};

pub(crate) use columns::View;
use columns::{Drop as Target, Settings, columns};
use filter::{Filter, PRIORITIES, STATUSES, tag_names};

/// How long after the last filter change it is saved.
const SAVE_AFTER: Duration = Duration::from_millis(400);
/// The DropZone names of the columns, followed by the column's index.
const TARGET: &str = "tasks:";

pub(crate) struct Views {
    cx: Context,
    view: Cell<View>,
    filter: RefCell<Filter>,
    anchor: Cell<Day>,
    /// The shown columns' drop targets and starting fields, by index.
    targets: RefCell<Vec<Option<Target>>>,
    adds: RefCell<Vec<Option<TaskInput>>>,
    /// The "Tag" and "Project" choices, by index.
    tags: RefCell<Vec<String>>,
    projects: RefCell<Vec<String>>,
    save: Timer,
    on_drop: Rc<OnDrop>,
}

impl Views {
    /// `view` is the route's; `None` opens the `task_view` preference.
    pub(crate) fn open(cx: &Context, view: Option<View>) -> Rc<Views> {
        let saved = preferences(cx);
        let view = view
            .or_else(|| {
                saved
                    .get("task_view")
                    .and_then(Value::as_str)
                    .and_then(View::parse)
            })
            .unwrap_or(View::List);
        let views = Rc::new_cyclic(|weak: &std::rc::Weak<Views>| {
            let weak = weak.clone();
            let on_drop: Rc<OnDrop> = Rc::new(move |item: &DragItem, target: &str, _index: i32| {
                if let Some(views) = weak.upgrade() {
                    views.dropped(item, target);
                }
            });
            Views {
                cx: cx.clone(),
                view: Cell::new(view),
                filter: RefCell::new(Filter::read(saved.get("task_filter"))),
                anchor: Cell::new(today()),
                targets: RefCell::default(),
                adds: RefCell::default(),
                tags: RefCell::default(),
                projects: RefCell::default(),
                save: Timer::default(),
                on_drop,
            }
        });
        cx.drops.route(TARGET, &views.on_drop);
        if let Some(window) = cx.window.upgrade() {
            views.bind(&window);
        }
        views.show();
        views
    }

    fn bind(self: &Rc<Self>, window: &crate::AppWindow) {
        let g = window.global::<TaskViewsState>();
        g.set_views(model(View::ALL.iter().map(|v| option(v.name()))));
        g.set_statuses(model(STATUSES.iter().map(|(_, label)| option(label))));
        g.set_priorities(model(PRIORITIES.iter().map(|(_, label)| option(label))));
        let weak = Rc::downgrade(self);
        g.on_view_picked(move |index| {
            if let Some(views) = weak.upgrade() {
                views.picked(index);
            }
        });
        let weak = Rc::downgrade(self);
        g.on_filter_changed(move || {
            if let Some(views) = weak.upgrade() {
                views.filter_changed();
            }
        });
        let weak = Rc::downgrade(self);
        g.on_cleared(move || {
            if let Some(views) = weak.upgrade() {
                *views.filter.borrow_mut() = Filter::default();
                views.schedule_save();
                views.show();
            }
        });
        let weak = Rc::downgrade(self);
        g.on_added(move |index| {
            if let Some(views) = weak.upgrade() {
                views.added(index);
            }
        });
        let weak = Rc::downgrade(self);
        g.on_stepped(move |delta| {
            if let Some(views) = weak.upgrade() {
                let view = views.view.get();
                views.anchor.set(match delta {
                    0 => today(),
                    d => columns::step(view, views.anchor.get(), d),
                });
                views.show();
            }
        });
        let cx = self.cx.clone();
        g.on_toggled(move |id, done| toggle(&cx, &id, done));
    }

    /// Tasks, projects and the "Week starts" preference change what is shown.
    pub(crate) fn changed(&self, events: &[Event]) {
        let redraw = events.iter().any(|e| match e {
            Event::Changed { collection, .. }
            | Event::Removed { collection, .. }
            | Event::Adopted { collection, .. } => {
                matches!(collection, Collection::Tasks | Collection::Projects)
            }
            Event::Reloaded | Event::ProfileChanged => true,
            _ => false,
        });
        if redraw {
            self.show();
        }
    }

    fn picked(&self, index: i32) {
        let Some(view) = usize::try_from(index).ok().and_then(|i| View::ALL.get(i)) else {
            return;
        };
        if *view == self.view.get() {
            return;
        }
        self.view.set(*view);
        self.anchor.set(today());
        // The inbox is a route of its own, not a saved view.
        if *view != View::Inbox
            && preferences(&self.cx)
                .get("task_view")
                .and_then(Value::as_str)
                != Some(view.id())
        {
            self.save_preference("task_view", json!(view.id()));
        }
        self.show();
    }

    fn filter_changed(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TaskViewsState>();
        let pick = |list: &RefCell<Vec<String>>, index: i32| {
            usize::try_from(index)
                .ok()
                .and_then(|i| list.borrow().get(i).cloned())
                .unwrap_or_default()
        };
        let next = Filter {
            status: usize::try_from(g.get_status())
                .ok()
                .and_then(|i| STATUSES.get(i))
                .map_or("open", |(id, _)| id)
                .to_string(),
            tag: pick(&self.tags, g.get_tag()),
            project_id: pick(&self.projects, g.get_project()),
            from: if g.get_has_from() {
                iso(g.get_from())
            } else {
                String::new()
            },
            to: if g.get_has_to() {
                iso(g.get_to())
            } else {
                String::new()
            },
            priority: usize::try_from(g.get_priority())
                .ok()
                .and_then(|i| PRIORITIES.get(i))
                .map(|(p, _)| p.to_string())
                .unwrap_or_default(),
            text: g.get_text().to_string(),
        };
        if next != *self.filter.borrow() {
            *self.filter.borrow_mut() = next;
            self.schedule_save();
            self.show();
        }
    }

    fn schedule_save(&self) {
        let filter = self.filter.borrow().to_json();
        let cx = self.cx.clone();
        self.save
            .start(slint::TimerMode::SingleShot, SAVE_AFTER, move || {
                cx.store.write(Write::Preferences {
                    preferences: Map::from_iter([("task_filter".to_string(), filter.clone())]),
                });
                send(&cx);
            });
    }

    fn save_preference(&self, key: &str, value: Value) {
        self.cx.store.write(Write::Preferences {
            preferences: Map::from_iter([(key.to_string(), value)]),
        });
        send(&self.cx);
    }

    fn added(&self, index: i32) {
        let input = usize::try_from(index)
            .ok()
            .and_then(|i| self.adds.borrow().get(i).cloned().flatten());
        if let Some(input) = input {
            task_editor::open(&self.cx, TaskTarget::New(Box::new(input)));
        }
    }

    fn dropped(&self, item: &DragItem, target: &str) {
        let Some(index) = target
            .strip_prefix(TARGET)
            .and_then(|i| i.parse::<usize>().ok())
        else {
            return;
        };
        let Some(to) = self.targets.borrow().get(index).cloned().flatten() else {
            return;
        };
        let Some(task) = (item.kind == "task")
            .then(|| self.cx.store.task(&item.id))
            .flatten()
        else {
            return;
        };
        apply(&self.cx, columns::drop_writes(&task, &to, today()));
    }

    /// Draws the shown view again from the store.
    fn show(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TaskViewsState>();
        let view = self.view.get();
        let saved = preferences(&self.cx);
        let today = today();
        let settings = Settings {
            today,
            sunday: saved.get("week_start").and_then(Value::as_str) == Some("sunday"),
            anchor: self.anchor.get(),
        };
        let all: Vec<Task> = self
            .cx
            .store
            .tasks()
            .into_iter()
            .filter(|t| t.parent_id.is_none())
            .collect();
        let mut projects: Vec<Project> = self
            .cx
            .store
            .projects()
            .into_iter()
            .filter(|p| p.archived_at.is_none())
            .collect();
        projects.sort_by(|a, b| (a.position, &a.name).cmp(&(b.position, &b.name)));

        let filter = self.filter.borrow().clone();
        let kept: Vec<Task> = all.iter().filter(|t| filter.keeps(t)).cloned().collect();
        let groups = columns(view, &kept, &projects, &settings);
        let mut targets = Vec::new();
        let mut adds = Vec::new();
        let rows: Vec<TaskColumn> = groups
            .into_iter()
            .enumerate()
            .map(|(i, c)| {
                let cards: Vec<TaskLine> = c
                    .tasks
                    .iter()
                    .map(|t| line(t, &projects, c.show_day, today))
                    .collect();
                let row = TaskColumn {
                    title: c.title.into(),
                    detail: c.detail.into(),
                    cards: model(cards.into_iter()),
                    addable: c.add.is_some(),
                    target: c
                        .drop
                        .as_ref()
                        .map_or_else(SharedString::new, |_| format!("{TARGET}{i}").into()),
                    today: c.today,
                    outside: c.outside,
                };
                targets.push(c.drop);
                adds.push(c.add);
                row
            })
            .collect();
        *self.targets.borrow_mut() = targets;
        *self.adds.borrow_mut() = adds;

        g.set_view(View::ALL.iter().position(|v| *v == view).unwrap_or(0) as i32);
        g.set_layout(match view {
            View::List | View::Inbox => TaskLayout::List,
            View::Matrix => TaskLayout::Matrix,
            View::Calendar => TaskLayout::Calendar,
            _ => TaskLayout::Board,
        });
        g.set_columns(model(rows.into_iter()));
        g.set_shown(kept.iter().filter(|t| t.status != "done").count() as i32);
        g.set_range(columns::range(view, &settings).into());
        g.set_step_label(
            if view == View::Calendar {
                "Month"
            } else {
                "Week"
            }
            .into(),
        );
        let mut names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].to_vec();
        if settings.sunday {
            names.rotate_right(1);
        }
        g.set_weekdays(model(names.into_iter().map(SharedString::from)));
        window.global::<TasksState>().set_heading(
            if view == View::Inbox {
                "Inbox"
            } else {
                "Tasks"
            }
            .into(),
        );

        // A tag or project the filter names stays a choice while no task
        // has it.
        let mut tags = tag_names(&all);
        if !filter.tag.is_empty() && !tags.contains(&filter.tag) {
            tags.push(filter.tag.clone());
        }
        let mut ids: Vec<String> = projects.iter().map(|p| p.id.clone()).collect();
        let mut names: Vec<String> = projects.iter().map(|p| p.name.clone()).collect();
        if !filter.project_id.is_empty() && !ids.contains(&filter.project_id) {
            ids.push(filter.project_id.clone());
            names.push("Archived project".into());
        }
        g.set_tags(model(tags.iter().map(|t| option(&format!("#{t}")))));
        g.set_projects(model(names.iter().map(|n| option(n))));
        let index = |list: &[String], value: &str| {
            list.iter()
                .position(|v| v == value)
                .map_or(-1, |i| i as i32)
        };
        g.set_status(
            STATUSES
                .iter()
                .position(|(id, _)| *id == filter.status)
                .unwrap_or(0) as i32,
        );
        g.set_tag(index(&tags, &filter.tag));
        g.set_project(index(&ids, &filter.project_id));
        g.set_priority(
            PRIORITIES
                .iter()
                .position(|(p, _)| p.to_string() == filter.priority)
                .map_or(-1, |i| i as i32),
        );
        if g.get_text() != filter.text.as_str() {
            g.set_text(filter.text.as_str().into());
        }
        let from = crate::fields::date::parse(&filter.from);
        g.set_has_from(from.is_some());
        g.set_from(from.unwrap_or_default());
        let to = crate::fields::date::parse(&filter.to);
        g.set_has_to(to.is_some());
        g.set_to(to.unwrap_or_default());
        g.set_filter_count(filter_count(&filter));
        *self.tags.borrow_mut() = tags;
        *self.projects.borrow_mut() = ids;
    }
}

impl Drop for Views {
    /// A filter change still waiting to be saved is saved now.
    fn drop(&mut self) {
        if self.save.running() {
            self.save.stop();
            let filter = self.filter.borrow().to_json();
            self.save_preference("task_filter", filter);
        }
    }
}

/// How many parts of `filter` differ from the default.
fn filter_count(filter: &Filter) -> i32 {
    let d = Filter::default();
    [
        filter.status != d.status,
        !filter.tag.is_empty(),
        !filter.project_id.is_empty(),
        !filter.from.is_empty() || !filter.to.is_empty(),
        !filter.priority.is_empty(),
        !filter.text.trim().is_empty(),
    ]
    .into_iter()
    .filter(|b| *b)
    .count() as i32
}

fn preferences(cx: &Context) -> Map<String, Value> {
    cx.store
        .me()
        .map(|me| me.account.preferences)
        .unwrap_or_default()
}

fn line(task: &Task, projects: &[Project], show_day: bool, today: Day) -> TaskLine {
    let project = project(projects, task.project_id.as_deref());
    TaskLine {
        id: task.id.as_str().into(),
        title: task.title.as_str().into(),
        meta: columns::meta(task, show_day, today).into(),
        project: project.map_or_else(Default::default, |p| p.name.as_str().into()),
        project_color: project.map_or_else(Color::default, |p| color(&p.color)),
        done: task.status == "done",
        overdue: columns::late(task, show_day, today),
    }
}

/// Completes or reopens a task from its check button.
pub(crate) fn toggle(cx: &Context, id: &str, done: bool) {
    let action = if done {
        TaskAction::Complete
    } else {
        TaskAction::Reopen
    };
    apply(
        cx,
        vec![Write::Task {
            id: id.to_string(),
            action,
        }],
    );
}

/// Writes `writes`, shows them, and sends them.
fn apply(cx: &Context, writes: Vec<Write>) {
    if writes.is_empty() {
        return;
    }
    for write in writes {
        cx.store.write(write);
    }
    (cx.changed)();
    send(cx);
}

/// Sends the queued writes, then shows what the server answered.
fn send(cx: &Context) {
    let store = cx.store.clone();
    let changed = cx.changed.clone();
    if let Err(e) = slint::spawn_local(async move {
        store.flush().await;
        changed();
    }) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}

pub(crate) fn color(name: &str) -> Color {
    let (_, _, rgb) = COLORS[index_of(name) as usize];
    Color::from_rgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

fn iso(date: Date) -> String {
    format!("{:04}-{:02}-{:02}", date.year, date.month, date.day)
}

fn option(label: &str) -> OptionItem {
    OptionItem {
        label: label.into(),
        detail: Default::default(),
        icon: IconName::None,
        disabled: false,
    }
}

fn model<T: Clone + 'static>(items: impl Iterator<Item = T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items.collect::<Vec<_>>()))
}
