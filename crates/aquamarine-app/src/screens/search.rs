//! The Search screen (docs/behaviour/search/search.md) and Ask (ask.md).
//! Typing searches the server, or this device's records while it is
//! unreachable; Enter asks the notes instead.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use aquamarine_core::api::ai::{Answer, Source};
use aquamarine_core::api::pages::FoundTitle;
use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::Task;
use aquamarine_core::api::workspace::Search;
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{ApiError, Event, TaskAction, Write};
use aquamarine_kit::{IconName, RowItem};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};

use crate::fields::colors::color_of;
use crate::route::Route;
use crate::screens::{Context, Shown};
use crate::task_line::{Facts, day_month, local_day, project, today};
use crate::{AnswerBlock, FoundRow, FoundTask, SearchState};

pub fn open(cx: &Context, route: &Route) -> Box<dyn Shown> {
    let query = match route {
        Route::Search(Some(query)) => query.clone(),
        _ => String::new(),
    };
    let screen = Rc::new(SearchScreen {
        cx: cx.clone(),
        generation: Cell::new(0),
        searched: RefCell::new(String::new()),
        tasks: Rc::new(VecModel::default()),
    });
    screen.connect(&query);
    screen.search(&query);
    Box::new(Showing(screen))
}

struct Showing(Rc<SearchScreen>);

impl Shown for Showing {
    fn changed(&self, events: &[Event]) {
        self.0.changed(events);
    }
}

struct SearchScreen {
    cx: Context,
    /// Only the newest query's answer is shown.
    generation: Cell<u64>,
    /// The trimmed text last searched for.
    searched: RefCell<String>,
    tasks: Rc<VecModel<FoundTask>>,
}

impl SearchScreen {
    fn connect(self: &Rc<Self>, query: &str) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<SearchState>();
        g.set_query(query.into());
        g.set_searching(false);
        g.set_results_for(SharedString::new());
        g.set_pages(ModelRc::default());
        g.set_tasks(ModelRc::from(self.tasks.clone()));
        g.set_projects(ModelRc::default());
        g.set_routines(ModelRc::default());
        g.set_problem(SharedString::new());
        g.set_asking(false);
        g.set_answered(false);
        g.set_answer(ModelRc::default());
        g.set_sources(ModelRc::default());
        g.set_not_set_up(false);
        self.show_status();
        let weak = Rc::downgrade(self);
        let with = move |f: &dyn Fn(&Rc<SearchScreen>)| {
            if let Some(s) = weak.upgrade() {
                f(&s);
            }
        };
        let w = with.clone();
        g.on_search(move |text| w(&|s| s.search(&text)));
        let w = with.clone();
        g.on_ask(move |text| w(&|s| s.ask(&text)));
        let w = with.clone();
        g.on_opened(move |path| w(&|s| (s.cx.navigate)(Route::parse(&path))));
        g.on_toggled(move |id, done| with(&|s| s.toggled(&id, done)));
    }

    fn changed(&self, events: &[Event]) {
        if events.iter().any(|e| matches!(e, Event::Status(_))) {
            self.show_status();
        }
    }

    /// Whether Ask can reach the server, and whether sealed notes can be
    /// searched here; the keys load while the shell starts.
    fn show_status(&self) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<SearchState>();
        g.set_offline(self.cx.store.status().offline);
        g.set_locked_notes(!self.cx.store.can_write_pages());
    }

    fn search(self: &Rc<Self>, text: &str) {
        let query = text.trim().to_string();
        if *self.searched.borrow() == query {
            return;
        }
        *self.searched.borrow_mut() = query.clone();
        let generation = self.generation.get() + 1;
        self.generation.set(generation);
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<SearchState>();
        g.set_answered(false);
        g.set_problem(SharedString::new());
        if query.is_empty() {
            g.set_searching(false);
            self.show_results(Search {
                query,
                pages: Vec::new(),
                tasks: Vec::new(),
                projects: Vec::new(),
                routines: Vec::new(),
            });
            return;
        }
        g.set_searching(true);
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let answer = store.search(&query).await;
            let Some(s) = weak.upgrade() else { return };
            if s.generation.get() != generation {
                return;
            }
            match answer {
                Ok(found) => s.show_results(found),
                Err(e) if unreachable(&e) => s.show_results(store.search_here(&query)),
                Err(e) => s.show_problem(&e.message),
            }
            if let Some(window) = s.cx.window.upgrade() {
                window.global::<SearchState>().set_searching(false);
            }
        });
    }

    fn show_results(&self, found: Search) {
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<SearchState>();
        let projects = self.cx.store.projects();
        let today = today();
        let pages: Vec<FoundRow> = found
            .pages
            .iter()
            .map(|p| {
                let title = match &p.title {
                    FoundTitle::Plain(title) => title.as_str(),
                    FoundTitle::Sealed { title, .. } => title.as_deref().unwrap_or(""),
                };
                FoundRow {
                    path: format!("page/{}", p.fields.id).into(),
                    item: row(
                        title,
                        local_day(&p.fields.updated_at).map(day_month),
                        IconName::File,
                    ),
                }
            })
            .collect();
        let tasks: Vec<FoundTask> = found
            .tasks
            .iter()
            .map(|t| task_row(t, &projects, today))
            .collect();
        let projects: Vec<FoundRow> = found
            .projects
            .iter()
            .map(|p| FoundRow {
                // There is no task list filtered to one project yet.
                path: "tasks/list".into(),
                item: row(&p.name, None, IconName::Folder),
            })
            .collect();
        let routines: Vec<FoundRow> = found
            .routines
            .iter()
            .map(|r| FoundRow {
                path: format!("routines/{}", r.id).into(),
                item: row(&r.name, None, IconName::Clock),
            })
            .collect();
        self.tasks.set_vec(tasks);
        g.set_pages(ModelRc::new(VecModel::from(pages)));
        g.set_projects(ModelRc::new(VecModel::from(projects)));
        g.set_routines(ModelRc::new(VecModel::from(routines)));
        g.set_results_for(found.query.as_str().into());
    }

    fn show_problem(&self, message: &str) {
        if let Some(window) = self.cx.window.upgrade() {
            window
                .global::<SearchState>()
                .set_problem(message.into());
        }
    }

    /// Offline only means the last sync failed, so Enter still tries; a
    /// failed request shows its error.
    fn ask(self: &Rc<Self>, text: &str) {
        let question = text.trim().to_string();
        let Some(window) = self.cx.window.upgrade() else {
            return;
        };
        let g = window.global::<SearchState>();
        if question.is_empty() || g.get_asking() || g.get_not_set_up() {
            return;
        }
        g.set_asking(true);
        g.set_answered(false);
        g.set_problem(SharedString::new());
        let store = self.cx.store.clone();
        let weak = Rc::downgrade(self);
        spawn(async move {
            let answer = store.ask(&question).await;
            let Some(s) = weak.upgrade() else { return };
            let Some(window) = s.cx.window.upgrade() else {
                return;
            };
            let g = window.global::<SearchState>();
            g.set_asking(false);
            match answer {
                Ok(Answer {
                    answer: Some(text),
                    sources,
                    ..
                }) => {
                    g.set_answer(ModelRc::new(VecModel::from(blocks(&text))));
                    g.set_sources(ModelRc::new(VecModel::from(
                        sources.iter().map(source).collect::<Vec<_>>(),
                    )));
                    g.set_answered(true);
                }
                Ok(Answer { error, .. }) => {
                    s.show_problem(error.as_deref().unwrap_or("No answer came back."));
                }
                Err(e) if e.status == 403 => g.set_not_set_up(true),
                Err(e) => s.show_problem(&e.message),
            }
        });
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
        if let Some(i) = self.tasks.iter().position(|t| t.id == id) {
            let mut task = self.tasks.row_data(i).expect("the row is there");
            task.done = done;
            self.tasks.set_row_data(i, task);
        }
        let store = self.cx.store.clone();
        let changed = self.cx.changed.clone();
        spawn(async move {
            store.flush().await;
            changed();
        });
    }
}

fn unreachable(e: &ApiError) -> bool {
    e.status == 0
}

fn row(title: &str, trailing: Option<String>, icon: IconName) -> RowItem {
    RowItem {
        title: (if title.is_empty() { "Untitled" } else { title }).into(),
        trailing: trailing.unwrap_or_default().into(),
        icon,
        ..RowItem::default()
    }
}

fn source(page: &Source) -> FoundRow {
    FoundRow {
        path: format!("page/{}", page.id).into(),
        item: row(&page.title, None, IconName::File),
    }
}

fn task_row(task: &Task, projects: &[Project], today: Day) -> FoundTask {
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
    FoundTask {
        id: task.id.as_str().into(),
        title: task.title.as_str().into(),
        meta: meta.into(),
        project: project.map_or_else(Default::default, |p| p.name.as_str().into()),
        project_color: project.map_or_else(Default::default, |p| color_of(&p.color)),
        done,
        overdue: !done
            && task
                .due_on
                .as_deref()
                .is_some_and(|d| d < today.to_string().as_str()),
    }
}

/// The answer's Markdown as headings and paragraphs of plain text, list
/// items as "• " lines. Markup is dropped, never drawn as HTML.
fn blocks(markdown: &str) -> Vec<AnswerBlock> {
    let mut blocks = Vec::new();
    let mut paragraph: Vec<&str> = Vec::new();
    let flush = |paragraph: &mut Vec<&str>, blocks: &mut Vec<AnswerBlock>| {
        if !paragraph.is_empty() {
            blocks.push(AnswerBlock {
                heading: false,
                text: inline(&paragraph.join(" ")).into(),
            });
            paragraph.clear();
        }
    };
    for line in markdown.lines().map(str::trim) {
        let heading = line.trim_start_matches('#');
        let item = ["- ", "* ", "+ "]
            .iter()
            .find_map(|marker| line.strip_prefix(marker))
            .map(|rest| format!("• {}", inline(rest.trim())))
            .or_else(|| numbered(line).then(|| inline(line)));
        if line.is_empty() || line.starts_with("```") {
            flush(&mut paragraph, &mut blocks);
        } else if line.starts_with('#') && heading.starts_with(' ') {
            flush(&mut paragraph, &mut blocks);
            blocks.push(AnswerBlock {
                heading: true,
                text: inline(heading.trim()).into(),
            });
        } else if let Some(item) = item {
            flush(&mut paragraph, &mut blocks);
            blocks.push(AnswerBlock {
                heading: false,
                text: item.into(),
            });
        } else {
            paragraph.push(line);
        }
    }
    flush(&mut paragraph, &mut blocks);
    blocks
}

/// "1. Text", an item of a numbered list.
fn numbered(line: &str) -> bool {
    let digits = line.find(|c: char| !c.is_ascii_digit()).unwrap_or(0);
    digits > 0 && line[digits..].starts_with(". ")
}

/// Text without emphasis and code marks; links keep their text.
fn inline(text: &str) -> String {
    let mut out = text.replace("**", "").replace("__", "").replace('`', "");
    while let Some(close) = out.find("](") {
        let Some(start) = out[..close].rfind('[') else {
            break;
        };
        let Some(end) = out[close..].find(')').map(|i| close + i) else {
            break;
        };
        let label = out[start + 1..close].to_string();
        out.replace_range(start..=end, &label);
    }
    out.replace("[[", "").replace("]]", "")
}

fn spawn(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(e) = slint::spawn_local(future) {
        eprintln!("aquamarine: could not start a task: {e}");
    }
}
