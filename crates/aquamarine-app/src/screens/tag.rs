//! The tag screen (`tag/<name>`): the tasks and notes on this device that
//! carry the tag, and the tag's name, colour and Delete as on the Tags
//! settings tab (docs/behaviour/settings/tags.md). Tag changes go straight
//! to the server and are not queued.

use std::cell::RefCell;
use std::cmp::Reverse;
use std::rc::Rc;

use aquamarine_core::api::projects::Project;
use aquamarine_core::api::settings::{TagInput, TagUse};
use aquamarine_core::api::tasks::Task;
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{Collection, Event};
use aquamarine_kit::{IconName, RowItem};
use slint::{Color, ComponentHandle, ModelRc, VecModel};

use crate::fields::colors::{color_of, index_of, name_at, swatches};
use crate::fields::{Ask, confirm};
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_line::{Facts, day_month, local_day, project, today};
use crate::task_views::toggle;
use crate::{TagState, TaskLine, ToastKind};

/// The server keeps this many characters of a tag name.
const NAME_MAX: usize = 40;

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let name = match route {
        Route::Tag(name) => name.clone(),
        _ => String::new(),
    };
    let screen = Rc::new(Tag {
        cx: cx.clone(),
        name,
        tag: RefCell::default(),
        sending: RefCell::default(),
        pages: RefCell::default(),
    });
    screen.bind();
    screen.show();
    screen.load();
    Box::new(TagScreen(screen))
}

struct TagScreen(Rc<Tag>);

impl Shown for TagScreen {
    fn changed(&self, events: &[Event]) {
        let redraw = events.iter().any(|e| match e {
            Event::Changed { collection, .. }
            | Event::Removed { collection, .. }
            | Event::Adopted { collection, .. } => matches!(
                collection,
                Collection::Tasks | Collection::Pages | Collection::Projects
            ),
            Event::Reloaded => true,
            _ => false,
        });
        if redraw {
            self.0.show();
        }
    }
}

struct Tag {
    cx: Context,
    name: String,
    /// The server's tag, once read.
    tag: RefCell<Option<TagUse>>,
    /// The name of a rename the server has not answered yet, so Enter
    /// and the focus leaving send it once.
    sending: RefCell<Option<String>>,
    /// The id of each row under "Pages".
    pages: RefCell<Vec<String>>,
}

impl Tag {
    fn bind(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<TagState>();
        g.set_name(self.name.as_str().into());
        g.set_swatches(swatches());
        let weak = Rc::downgrade(self);
        g.on_renamed(move |text| {
            if let Some(tag) = weak.upgrade() {
                tag.rename(&text);
            }
        });
        let weak = Rc::downgrade(self);
        g.on_recolored(move |index| {
            if let Some(tag) = weak.upgrade() {
                tag.recolor(index);
            }
        });
        let weak = Rc::downgrade(self);
        g.on_delete(move || {
            if let Some(tag) = weak.upgrade() {
                tag.delete();
            }
        });
        let weak = Rc::downgrade(self);
        g.on_page_opened(move |index| {
            let Some(tag) = weak.upgrade() else { return };
            let id = usize::try_from(index)
                .ok()
                .and_then(|i| tag.pages.borrow().get(i).cloned());
            if let Some(id) = id {
                tag.go(Route::Page(id));
            }
        });
        let cx = self.cx.clone();
        g.on_toggled(move |id, done| toggle(&cx, &id, done));
    }

    fn with_state(&self, f: impl FnOnce(&TagState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<TagState>());
        }
    }

    fn go(&self, route: Route) {
        let navigate = self.cx.navigate.clone();
        spawn(async move { navigate(route) });
    }

    fn note(&self, message: &str) {
        self.with_state(|g| {
            g.set_note(message.into());
            g.set_note_kind(ToastKind::Error);
            g.set_note_requests(g.get_note_requests() + 1);
        });
    }

    /// Reads the server's tag list for this tag.
    fn load(self: &Rc<Self>) {
        self.with_state(|g| {
            g.set_loading(true);
            g.set_problem("".into());
            g.set_found(false);
        });
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let read = store.tag_uses().await;
            let Some(tag) = weak.upgrade() else { return };
            match read {
                Ok(all) => {
                    let found = all.into_iter().find(|t| t.name == tag.name);
                    tag.show_tag(found);
                }
                Err(e) => tag.with_state(|g| {
                    g.set_loading(false);
                    g.set_problem(e.message.as_str().into());
                }),
            }
        });
    }

    fn show_tag(&self, found: Option<TagUse>) {
        self.with_state(|g| {
            g.set_loading(false);
            g.set_found(found.is_some());
            if let Some(t) = &found {
                g.set_name_text(t.name.as_str().into());
                g.set_color(index_of(&t.color));
                g.set_uses(uses(t.uses).into());
            }
        });
        *self.tag.borrow_mut() = found;
    }

    /// Draws the tasks and notes with the tag from the store.
    fn show(&self) {
        let projects = self.cx.store.projects();
        let today = today();
        let mut tasks: Vec<Task> = self
            .cx
            .store
            .tasks()
            .into_iter()
            .filter(|t| t.tags.contains(&self.name))
            .collect();
        tasks.sort_by_key(|t| {
            (
                t.due_on.clone().unwrap_or_else(|| "9999".into()),
                t.position,
                t.created_at.clone(),
            )
        });
        let (mut done, open): (Vec<Task>, Vec<Task>) =
            tasks.into_iter().partition(|t| t.status == "done");
        done.sort_by_key(|t| Reverse(t.completed_at.clone()));
        let lines = |list: &[Task]| {
            model(
                list.iter()
                    .map(|t| task_line(t, &projects, today))
                    .collect(),
            )
        };

        let mut pages: Vec<_> = self
            .cx
            .store
            .pages()
            .into_iter()
            .filter(|p| {
                p.is_note() && p.fields.archived_at.is_none() && p.fields.tags.contains(&self.name)
            })
            .collect();
        pages.sort_by_key(|p| Reverse(p.fields.updated_at.clone()));
        let rows: Vec<RowItem> = pages
            .iter()
            .map(|p| RowItem {
                title: p.title().filter(|t| !t.is_empty()).unwrap_or("Untitled").into(),
                subtitle: local_day(&p.fields.updated_at)
                    .map(day_month)
                    .unwrap_or_default()
                    .into(),
                icon: IconName::File,
                ..RowItem::default()
            })
            .collect();
        *self.pages.borrow_mut() = pages.iter().map(|p| p.id().to_string()).collect();

        self.with_state(|g| {
            g.set_open(lines(&open));
            g.set_done(lines(&done));
            g.set_pages(model(rows));
        });
    }

    /// From Enter or the name field losing focus. A blank or unchanged
    /// name sends nothing.
    fn rename(self: &Rc<Self>, text: &str) {
        let name: String = text.trim().chars().take(NAME_MAX).collect();
        let Some(tag) = self.tag.borrow().clone() else {
            return;
        };
        if name.is_empty() || name == tag.name || self.sending.borrow().as_deref() == Some(&name)
        {
            return;
        }
        *self.sending.borrow_mut() = Some(name.clone());
        let input = TagInput {
            name: Some(name),
            color: None,
        };
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let saved = store.update_tag(&tag.id, &input).await;
            let Some(screen) = weak.upgrade() else { return };
            *screen.sending.borrow_mut() = None;
            match saved {
                Ok(saved) => {
                    let route = Route::Tag(saved.name.clone());
                    *screen.tag.borrow_mut() = Some(saved);
                    // The tasks carry the new name after a sync.
                    store.sync().await;
                    changed();
                    screen.go(route);
                }
                Err(e) => screen.note(&e.message),
            }
        });
    }

    fn recolor(self: &Rc<Self>, index: i32) {
        let (Some(tag), Some(color)) = (self.tag.borrow().clone(), name_at(index)) else {
            return;
        };
        let input = TagInput {
            name: None,
            color: Some(color.to_string()),
        };
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let saved = store.update_tag(&tag.id, &input).await;
            let Some(screen) = weak.upgrade() else { return };
            match saved {
                Ok(saved) => *screen.tag.borrow_mut() = Some(saved),
                Err(e) => {
                    screen.with_state(|g| g.set_color(index_of(&tag.color)));
                    screen.note(&e.message);
                }
            }
        });
    }

    fn delete(self: &Rc<Self>) {
        let Some(tag) = self.tag.borrow().clone() else {
            return;
        };
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let items = if tag.uses == 1 {
            "1 item".to_string()
        } else {
            format!("{} items", tag.uses)
        };
        let asked = confirm(
            &window,
            Ask {
                title: format!("Delete #{} from {items}?", tag.name),
                body: String::new(),
                action: "Delete".into(),
                danger: true,
            },
        );
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            if !asked.await {
                return;
            }
            let deleted = store.delete_tag(&tag.id).await;
            let Some(screen) = weak.upgrade() else { return };
            match deleted {
                Ok(()) => {
                    store.sync().await;
                    changed();
                    screen.go(Route::Today);
                }
                Err(e) => screen.note(&e.message),
            }
        });
    }
}

fn uses(n: i64) -> String {
    if n == 1 {
        "1 use".into()
    } else {
        format!("{n} uses")
    }
}

fn task_line(task: &Task, projects: &[Project], today: Day) -> TaskLine {
    let done = task.status == "done";
    let meta = Facts {
        due_on: task.due_on.as_deref(),
        scheduled_at: task.scheduled_at.as_deref(),
        duration_minutes: task.duration_minutes,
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
        project_color: project.map_or_else(Color::default, |p| color_of(&p.color)),
        done,
        overdue: !done
            && task
                .due_on
                .as_deref()
                .is_some_and(|d| d < today.to_string().as_str()),
    }
}

fn model<T: Clone + 'static>(items: Vec<T>) -> ModelRc<T> {
    ModelRc::new(VecModel::from(items))
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
