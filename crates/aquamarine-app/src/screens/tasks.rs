//! The tasks screen (docs/behaviour/tasks). For now it shows the inbox
//! (inbox.md): every open top-level task with no scheduled time, then the
//! inbox tasks done today, where the check button reopens them
//! (complete-pause-and-reopen.md). Other views (task-views.md) go beside
//! [`Inbox`].

use std::cell::RefCell;
use std::cmp::Reverse;
use std::rc::Rc;

use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::Task;
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{Collection, Event, TaskAction, Write};
use slint::{Color, ComponentHandle};

use crate::fields::colors::{COLORS, index_of};
use crate::models::RecordList;
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_line::{Facts, local_day, project, today};
use crate::{TaskLine, TasksState};

pub fn open(cx: &Context, _route: &Route) -> Box<dyn Shown> {
    Box::new(TasksScreen {
        inbox: Inbox::open(cx),
    })
}

struct TasksScreen {
    inbox: Rc<Inbox>,
}

impl Shown for TasksScreen {
    fn changed(&self, events: &[Event]) {
        self.inbox.changed(events);
    }
}

/// Due day first, tasks with no due day last, then the user's order.
type OpenOrder = (String, i64, String);
/// Latest completed first.
type DoneOrder = Reverse<String>;

struct Lists {
    open: Rc<RecordList<Task, TaskLine, OpenOrder>>,
    done: Rc<RecordList<Task, TaskLine, DoneOrder>>,
}

struct Inbox {
    cx: Context,
    lists: RefCell<Lists>,
}

impl Inbox {
    fn open(cx: &Context) -> Rc<Inbox> {
        let inbox = Rc::new(Inbox {
            cx: cx.clone(),
            lists: RefCell::new(lists(cx)),
        });
        if let Some(window) = cx.window.upgrade() {
            let g = window.global::<TasksState>();
            g.set_heading("Inbox".into());
            let weak = Rc::downgrade(&inbox);
            g.on_toggled(move |id, done| {
                if let Some(inbox) = weak.upgrade() {
                    inbox.toggled(&id, done);
                }
            });
        }
        inbox.show();
        inbox
    }

    fn show(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TasksState>();
        let lists = self.lists.borrow();
        g.set_open(lists.open.rows());
        g.set_done(lists.done.rows());
    }

    /// The rows show project names and colours: a project change draws
    /// them again.
    fn changed(&self, events: &[Event]) {
        let projects = events.iter().any(|e| match e {
            Event::Changed { collection, .. }
            | Event::Removed { collection, .. }
            | Event::Adopted { collection, .. } => *collection == Collection::Projects,
            _ => false,
        });
        if projects {
            *self.lists.borrow_mut() = lists(&self.cx);
            self.show();
        }
    }

    fn toggled(&self, id: &str, done: bool) {
        let action = if done {
            TaskAction::Complete
        } else {
            TaskAction::Reopen
        };
        self.cx.store.write(Write::Task {
            id: id.to_string(),
            action,
        });
        (self.cx.changed)();
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
    }
}

fn lists(cx: &Context) -> Lists {
    let projects = Rc::new(cx.store.projects());
    let today = today();
    let row = move |projects: Rc<Vec<Project>>| move |task: &Task| line(task, &projects, today);
    let open = RecordList::new(
        &cx.store,
        |t: &Task| t.status == "inbox" && t.parent_id.is_none(),
        |t: &Task| {
            (
                t.due_on.clone().unwrap_or_else(|| "9999".into()),
                t.position,
                t.created_at.clone(),
            )
        },
        row(projects.clone()),
    );
    let done = RecordList::new(
        &cx.store,
        move |t: &Task| {
            t.status == "done"
                && t.parent_id.is_none()
                && t.scheduled_at.is_none()
                && t.completed_at.as_deref().and_then(local_day) == Some(today)
        },
        |t: &Task| Reverse(t.completed_at.clone().unwrap_or_default()),
        row(projects),
    );
    let lists = Lists {
        open: Rc::new(open),
        done: Rc::new(done),
    };
    cx.models.add(&lists.open);
    cx.models.add(&lists.done);
    lists
}

fn line(task: &Task, projects: &[Project], today: Day) -> TaskLine {
    let done = task.status == "done";
    let meta = Facts {
        due_on: task.due_on.as_deref(),
        duration_minutes: task.duration_minutes,
        tags: &task.tags,
        ..Facts::default()
    }
    .parts(today)
    .join(" · ");
    let project = project(projects, task.project_id.as_deref());
    TaskLine {
        id: task.id.as_str().into(),
        title: task.title.as_str().into(),
        meta: meta.into(),
        project: project.map_or_else(Default::default, |p| p.name.as_str().into()),
        project_color: project.map_or_else(Color::default, |p| color(&p.color)),
        done,
        overdue: !done
            && task
                .due_on
                .as_deref()
                .is_some_and(|d| d < today.to_string().as_str()),
    }
}

fn color(name: &str) -> Color {
    let (_, _, rgb) = COLORS[index_of(name) as usize];
    Color::from_rgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
