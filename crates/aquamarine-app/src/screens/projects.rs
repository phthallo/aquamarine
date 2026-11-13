//! The projects screen (docs/behaviour/tasks/projects.md): every project
//! with its progress (`projects`), one project's tasks (`project/<id>`),
//! and the dialog that creates, edits, archives and deletes a project.

use std::cell::RefCell;
use std::cmp::Reverse;
use std::rc::Rc;

use aquamarine_core::api::projects::{Project, ProjectInput};
use aquamarine_core::api::tasks::{Task, TaskInput};
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{Collection, Event, Shelf, Write};
use slint::{ComponentHandle, ModelRc, VecModel};

use crate::fields::colors::{color_of, index_of, name_at, swatches};
use crate::fields::notes::{NEW_PAGE, NoteSearch, linked_page};
use crate::fields::values::{ValuePicker, known_tags};
use crate::fields::{Ask, confirm};
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_editor::{self, TaskTarget};
use crate::task_line::{Facts, today};
use crate::task_views::toggle;
use crate::{ProjectLine, ProjectsState, ShellState, TaskLine};

/// The server keeps this many characters of a name.
const NAME_MAX: usize = 80;

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let one = match route {
        Route::Project(id) => Some(id.clone()),
        _ => None,
    };
    let screen = Rc::new(Projects {
        cx: cx.clone(),
        one,
        editing: RefCell::default(),
        keyword: ValuePicker::new(
            known_tags(&cx.store),
            state(cx, |g, on| g.set_keyword_searching(on)),
        ),
        pages: NoteSearch::new(state(cx, |g, on| g.set_page_searching(on))),
        page: RefCell::default(),
    });
    screen.bind();
    screen.show();
    Box::new(ProjectsScreen(screen))
}

/// A searching flag setter for the dialog's pickers.
fn state(cx: &Context, set: fn(&ProjectsState, bool)) -> impl Fn(bool) + 'static {
    let window = cx.window.clone();
    move |on| {
        if let Some(window) = window.upgrade() {
            set(&window.global::<ProjectsState>(), on);
        }
    }
}

struct ProjectsScreen(Rc<Projects>);

impl Shown for ProjectsScreen {
    fn changed(&self, events: &[Event]) {
        let redraw = events.iter().any(|e| match e {
            Event::Changed { collection, .. }
            | Event::Removed { collection, .. }
            | Event::Adopted { collection, .. } => {
                matches!(collection, Collection::Tasks | Collection::Projects)
            }
            Event::Reloaded => true,
            _ => false,
        });
        if redraw {
            self.0.show();
        }
    }
}

/// The project the dialog edits: `None` for a new one.
#[derive(Default)]
struct Editing {
    id: Option<String>,
}

struct Projects {
    cx: Context,
    /// The project of a `project/<id>` route.
    one: Option<String>,
    editing: RefCell<Editing>,
    keyword: ValuePicker,
    pages: NoteSearch,
    /// The dialog's page: an id, `NEW_PAGE` or "".
    page: RefCell<String>,
}

impl Projects {
    fn bind(self: &Rc<Self>) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<ProjectsState>();
        g.set_swatches(swatches());
        g.set_keyword_suggestions(self.keyword.model());
        g.set_page_suggestions(self.pages.model());

        let on = |f: fn(&Rc<Projects>)| {
            let weak = Rc::downgrade(self);
            move || {
                if let Some(p) = weak.upgrade() {
                    f(&p);
                }
            }
        };
        let with_text = |f: fn(&Rc<Projects>, &str)| {
            let weak = Rc::downgrade(self);
            move |text: slint::SharedString| {
                if let Some(p) = weak.upgrade() {
                    f(&p, &text);
                }
            }
        };

        g.on_opened(with_text(|p, id| p.go(Route::Project(id.to_string()))));
        g.on_restored(with_text(|p, id| {
            p.write(Write::Project {
                id: id.to_string(),
                action: Shelf::Restore,
            });
        }));
        g.on_edit(with_text(|p, id| p.edit((!id.is_empty()).then_some(id))));
        g.on_add_task(on(|p| p.add_task()));
        g.on_open_page(on(|p| {
            if let Some(page) = p.project().and_then(|pr| pr.page_id) {
                p.go(Route::Page(page));
            }
        }));
        g.on_all_projects(on(|p| p.go(Route::Projects)));
        let cx = self.cx.clone();
        g.on_toggled(move |id, done| toggle(&cx, &id, done));

        g.on_name_edited(with_text(|p, text| {
            p.with_state(|g| g.set_can_save(!text.trim().is_empty()));
        }));
        g.on_keyword_query(with_text(|p, text| p.keyword.query(text)));
        g.on_page_query(with_text(|p, text| {
            p.pages.query(&p.cx.store, text, None);
        }));
        let weak = Rc::downgrade(self);
        g.on_page_picked(move |index| {
            let Some(p) = weak.upgrade() else { return };
            let note = usize::try_from(index)
                .ok()
                .and_then(|i| p.pages.picked(i));
            if let Some(note) = note {
                p.show_page(&note.id);
            }
        });
        g.on_page_new(on(|p| p.show_page(NEW_PAGE)));
        // Saves first; the page opens only once the project is saved.
        g.on_page_open(on(|p| {
            let page = p.page.borrow().clone();
            if page.is_empty() || page == NEW_PAGE {
                return;
            }
            if p.save(false).is_some() {
                p.go(Route::Page(page));
            }
        }));
        g.on_save(on(|p| {
            p.save(true);
        }));
        g.on_archive(on(|p| p.archive()));
        g.on_delete(on(|p| p.delete()));
    }

    fn with_state(&self, f: impl FnOnce(&ProjectsState)) {
        if let Some(window) = self.cx.window.upgrade() {
            f(&window.global::<ProjectsState>());
        }
    }

    /// Navigates once the current callback returns: the next screen sets
    /// ProjectsState's callbacks, which Slint refuses while one runs.
    fn go(&self, route: Route) {
        let navigate = self.cx.navigate.clone();
        spawn(async move { navigate(route) });
    }

    /// Writes `write`, shows it, and sends it. Answers a created id.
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

    fn find(&self, id: &str) -> Option<Project> {
        let id = self.cx.store.server_id(id);
        self.cx.store.projects().into_iter().find(|p| p.id == id)
    }

    /// The project of a `project/<id>` route, if it still exists.
    fn project(&self) -> Option<Project> {
        self.find(self.one.as_deref()?)
    }

    fn show(&self) {
        let tasks: Vec<Task> = self
            .cx
            .store
            .tasks()
            .into_iter()
            .filter(|t| t.parent_id.is_none())
            .collect();
        match &self.one {
            None => self.show_list(&tasks),
            Some(_) => self.show_one(&tasks),
        }
    }

    fn show_list(&self, tasks: &[Task]) {
        let mut projects = self.cx.store.projects();
        projects.sort_by(|a, b| (a.position, &a.name).cmp(&(b.position, &b.name)));
        let (archived, active): (Vec<Project>, Vec<Project>) =
            projects.into_iter().partition(|p| p.archived_at.is_some());
        let lines = |list: &[Project]| model(list.iter().map(|p| line(p, tasks)).collect());
        self.with_state(|g| {
            g.set_one(false);
            g.set_active(lines(&active));
            g.set_archived(lines(&archived));
        });
    }

    fn show_one(&self, tasks: &[Task]) {
        let Some(project) = self.project() else {
            self.with_state(|g| {
                g.set_one(true);
                g.set_missing(true);
                g.set_open(model(Vec::new()));
                g.set_done(model(Vec::new()));
            });
            return;
        };
        let mut open: Vec<&Task> = tasks
            .iter()
            .filter(|t| t.project_id.as_deref() == Some(&project.id) && t.status != "done")
            .collect();
        open.sort_by_key(|t| {
            (
                t.due_on.clone().unwrap_or_else(|| "9999".into()),
                t.position,
                t.created_at.clone(),
            )
        });
        let mut done: Vec<&Task> = tasks
            .iter()
            .filter(|t| t.project_id.as_deref() == Some(&project.id) && t.status == "done")
            .collect();
        done.sort_by_key(|t| Reverse(t.completed_at.clone()));
        let today = today();
        let rows = |list: &[&Task]| model(list.iter().map(|t| task_line(t, today)).collect());
        if let Some(window) = self.cx.window.upgrade() {
            window
                .global::<ShellState>()
                .set_title(project.name.as_str().into());
        }
        self.with_state(|g| {
            g.set_one(true);
            g.set_missing(false);
            g.set_project(line(&project, tasks));
            g.set_has_page(project.page_id.is_some());
            g.set_open(rows(&open));
            g.set_done(rows(&done));
        });
    }

    fn add_task(&self) {
        let Some(project) = self.project() else {
            return;
        };
        let input = TaskInput {
            project_id: Some(Some(project.id)),
            ..TaskInput::default()
        };
        task_editor::open(&self.cx, TaskTarget::New(Box::new(input)));
    }

    // The dialog -----------------------------------------------------------

    /// Opens the dialog on project `id`, or on a new project.
    fn edit(&self, id: Option<&str>) {
        let project = id.and_then(|id| self.find(id));
        self.keyword.set_known(known_tags(&self.cx.store));
        *self.editing.borrow_mut() = Editing {
            id: project.as_ref().map(|p| p.id.clone()),
        };
        let page = project
            .as_ref()
            .and_then(|p| p.page_id.clone())
            .unwrap_or_default();
        self.with_state(|g| {
            g.set_heading(if id.is_some() { "Edit project" } else { "New project" }.into());
            g.set_existing(project.is_some());
            g.set_gone(id.is_some() && project.is_none());
            let name = project.as_ref().map_or("", |p| p.name.as_str());
            g.set_name(name.into());
            g.set_can_save(!name.trim().is_empty());
            g.set_color(index_of(project.as_ref().map_or("blue", |p| p.color.as_str())));
            g.set_keyword(
                project
                    .as_ref()
                    .and_then(|p| p.keyword.as_deref())
                    .unwrap_or("")
                    .into(),
            );
        });
        self.show_page(&page);
        self.with_state(|g| g.set_dialog_requests(g.get_dialog_requests() + 1));
    }

    fn show_page(&self, page: &str) {
        let text = match page {
            "" => String::new(),
            NEW_PAGE => "New page".to_string(),
            id => self
                .cx
                .store
                .page(id)
                .and_then(|p| p.title().map(str::to_string))
                .unwrap_or_else(|| "Unavailable".to_string()),
        };
        self.with_state(|g| {
            g.set_page_text(text.into());
            g.set_page_linked(!page.is_empty());
            g.set_page_can_open(!page.is_empty() && page != NEW_PAGE);
        });
        *self.page.borrow_mut() = page.to_string();
    }

    fn close(&self) {
        self.with_state(|g| g.set_close_requests(g.get_close_requests() + 1));
    }

    /// Saves the dialog's values and closes it. A new project opens with
    /// `open_new`. Answers the project's id, or `None` for a blank name.
    fn save(&self, open_new: bool) -> Option<String> {
        let window = self.cx.window.upgrade()?;
        let g = window.global::<ProjectsState>();
        let name: String = g.get_name().trim().chars().take(NAME_MAX).collect();
        if name.is_empty() {
            return None;
        }
        let keyword = g
            .get_keyword()
            .trim()
            .trim_start_matches('#')
            .trim()
            .to_lowercase();
        // The page picker's text is the page's title until it is cleared.
        let page = if g.get_page_text().is_empty() {
            String::new()
        } else {
            self.page.borrow().clone()
        };
        let page_id = linked_page(&self.cx.store, &page, &name);
        let input = ProjectInput {
            name: Some(name),
            color: Some(name_at(g.get_color()).unwrap_or("blue").to_string()),
            keyword: Some((!keyword.is_empty()).then_some(keyword)),
            page_id: Some(page_id),
        };
        let editing = self.editing.borrow().id.clone();
        let id = match editing {
            Some(id) => {
                self.write(Write::UpdateProject {
                    id: id.clone(),
                    input,
                });
                id
            }
            None => {
                let id = self.write(Write::CreateProject {
                    id: String::new(),
                    input,
                })?;
                self.editing.borrow_mut().id = Some(id.clone());
                if open_new && self.one.as_deref() != Some(&id) {
                    self.go(Route::Project(id.clone()));
                }
                id
            }
        };
        self.close();
        Some(id)
    }

    fn archive(&self) {
        let Some(id) = self.editing.borrow().id.clone() else {
            return;
        };
        self.write(Write::Project {
            id,
            action: Shelf::Archive,
        });
        self.close();
    }

    fn delete(self: &Rc<Self>) {
        let Some(id) = self.editing.borrow().id.clone() else {
            return;
        };
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let name = self.find(&id).map(|p| p.name).unwrap_or_default();
        let asked = confirm(
            &window,
            Ask {
                title: format!("Delete {name}?"),
                body: "Its tasks stay, without a project.".into(),
                action: "Delete".into(),
                danger: true,
            },
        );
        let weak = Rc::downgrade(self);
        spawn(async move {
            if !asked.await {
                return;
            }
            let Some(p) = weak.upgrade() else { return };
            let shown = p.project().is_some_and(|shown| shown.id == id);
            p.write(Write::DeleteProject { id });
            p.close();
            if shown {
                p.go(Route::Projects);
            }
        });
    }
}

/// A project's row: its open and done top-level tasks.
fn line(project: &Project, tasks: &[Task]) -> ProjectLine {
    let mine = tasks
        .iter()
        .filter(|t| t.project_id.as_deref() == Some(&project.id));
    let (done, open): (Vec<&Task>, Vec<&Task>) = mine.partition(|t| t.status == "done");
    ProjectLine {
        id: project.id.as_str().into(),
        name: project.name.as_str().into(),
        color: color_of(&project.color),
        open: open.len() as i32,
        done: done.len() as i32,
        archived: project.archived_at.is_some(),
    }
}

fn task_line(task: &Task, today: Day) -> TaskLine {
    let done = task.status == "done";
    let meta = Facts {
        due_on: task.due_on.as_deref(),
        scheduled_at: task.scheduled_at.as_deref(),
        duration_minutes: task.duration_minutes,
        tags: &task.tags,
        ..Facts::default()
    }
    .parts(today)
    .join(" · ");
    TaskLine {
        id: task.id.as_str().into(),
        title: task.title.as_str().into(),
        meta: meta.into(),
        project: Default::default(),
        project_color: Default::default(),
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
