//! The widgets a pane can hold (clients/app/src/screens/widgets.tsx): the
//! tray's catalogue, each widget's name, and its body as plain rows, text
//! or a month, with what each row opens.

use aquamarine_core::api::tasks::Task;
use aquamarine_core::links::LinkIndex;
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::NotePage;
use aquamarine_kit::{IconName, RowItem};
use serde_json::{Map, Value, json};

use super::layout::{Widget, field, kind};
use super::tabs;
use crate::AppStore;
use crate::route::Route;
use crate::task_line::{Facts, day, project, today, written_day};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Needs {
    Page,
    Task,
    Routine,
}

/// The tray's tiles, in order: kind, name, and the record it needs.
pub const TRAY: [(&str, &str, Option<Needs>); 10] = [
    ("toc", "Table of contents", None),
    ("links", "Links", None),
    ("tags", "Tags", None),
    ("calendar", "Calendar", None),
    ("tasks", "Task list", None),
    ("note", "Note", Some(Needs::Page)),
    ("task", "Task", Some(Needs::Task)),
    ("routine", "Routine", Some(Needs::Routine)),
    ("counts", "Counts", None),
    ("recent", "Recent pages", None),
];

/// A whole screen shown as a widget, from a dragged tab.
pub const SCREEN: &str = "screen";

const RECENT: usize = 8;
const TASKS: usize = 50;
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

pub fn needs(kind: &str) -> Option<Needs> {
    TRAY.iter().find(|t| t.0 == kind).and_then(|t| t.2)
}

pub fn widget(kind: &str, fields: &[(&str, &str)]) -> Widget {
    let mut w = Map::new();
    w.insert("kind".into(), json!(kind));
    for (key, value) in fields {
        w.insert((*key).into(), json!(value));
    }
    w
}

/// The name on a widget's tab.
pub fn name(store: &AppStore, w: &Widget) -> String {
    let id = |key: &str| field(w, key).unwrap_or("");
    match kind(w) {
        SCREEN => tabs::name(
            store,
            &super::layout::Tab::new(field(w, "route").unwrap_or("today")),
        ),
        "tasks" => match w.get("filter").and_then(Value::as_object) {
            Some(filter) if !filter.is_empty() => tabs::name(
                store,
                &super::layout::Tab {
                    route: "tasks/list".into(),
                    filter: Some(filter.clone()),
                },
            ),
            _ => "Task list".into(),
        },
        "note" => store
            .page(id("page_id"))
            .and_then(|p| p.title().filter(|t| !t.is_empty()).map(str::to_string))
            .unwrap_or_else(|| "Note".into()),
        "task" => store
            .task(id("task_id"))
            .map(|t| t.title)
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| "Task".into()),
        "routine" => store
            .routines()
            .into_iter()
            .find(|r| r.id == id("routine_id"))
            .map(|r| r.name)
            .unwrap_or_else(|| "Routine".into()),
        other => TRAY
            .iter()
            .find(|t| t.0 == other)
            .map_or_else(|| other.to_string(), |t| t.1.to_string()),
    }
}

/// What a widget shows. Rows and buttons say where they lead.
#[derive(Default)]
pub struct Body {
    pub message: String,
    pub text: String,
    pub heading: String,
    pub rows: Vec<RowItem>,
    pub opens: Vec<Option<Route>>,
    pub heading_2: String,
    pub rows_2: Vec<RowItem>,
    pub opens_2: Vec<Option<Route>>,
    pub empty: String,
    pub tasks: Vec<Task>,
    pub month: Option<Month>,
    pub action: Option<(String, Route)>,
    /// A note whose body this device has not fetched yet.
    pub load: Option<String>,
}

pub struct Month {
    pub year: i32,
    pub month: u8,
    pub today: u8,
    pub busy: Vec<bool>,
}

impl Month {
    pub fn label(&self) -> String {
        format!("{} {}", MONTHS[usize::from(self.month - 1)], self.year)
    }
}

pub fn message(text: &str) -> Body {
    Body {
        message: text.into(),
        ..Body::default()
    }
}

fn row(title: impl Into<String>, icon: IconName) -> RowItem {
    RowItem {
        title: title.into().into(),
        icon,
        ..RowItem::default()
    }
}

/// The note open in the main view, for the widgets that follow it.
/// The error is the message the widget shows instead.
fn followed(store: &AppStore, open: Option<&str>) -> Result<NotePage, &'static str> {
    let Some(id) = open else {
        return Err("Open a note to see it here.");
    };
    let Some(page) = store.page(id) else {
        return Err("This note was deleted.");
    };
    if page.locked() {
        return Err("This note is locked. Open it to unlock.");
    }
    Ok(page)
}

/// `open` is the note open in the main view; `months` how many months the
/// calendar widget is moved from this one.
pub fn body(store: &AppStore, w: &Widget, open: Option<&str>, months: i32) -> Body {
    let id = |key: &str| field(w, key).unwrap_or("").to_string();
    match kind(w) {
        "toc" => match followed(store, open) {
            Err(text) => message(text),
            Ok(page) => match page.body() {
                None => Body {
                    load: Some(page.id().to_string()),
                    ..message("Loading")
                },
                Some(text) => {
                    let rows: Vec<RowItem> = headings(text)
                        .into_iter()
                        .map(|(level, text)| {
                            row(
                                format!("{}{text}", "  ".repeat(level.saturating_sub(1))),
                                IconName::None,
                            )
                        })
                        .collect();
                    Body {
                        opens: vec![None; rows.len()],
                        rows,
                        empty: "No headings".into(),
                        ..Body::default()
                    }
                }
            },
        },
        "links" => match followed(store, open) {
            Err(text) => message(text),
            Ok(page) => {
                let pages = store.pages();
                let index = LinkIndex::new(&pages);
                let title = |id: &str| {
                    store
                        .page(id)
                        .and_then(|p| p.title().map(str::to_string))
                        .unwrap_or_else(|| "Locked note".into())
                };
                let out = index.outgoing(page.id());
                let back = index.backlinks(page.id());
                Body {
                    heading: format!("Links out {}", out.len()),
                    rows: out
                        .iter()
                        .map(|o| {
                            let mut r = row(o.name.clone(), IconName::File);
                            r.disabled = o.target.is_none();
                            r
                        })
                        .collect(),
                    opens: out
                        .iter()
                        .map(|o| o.target.clone().map(Route::Page))
                        .collect(),
                    empty: "No links".into(),
                    heading_2: format!("Linked from {}", back.len()),
                    rows_2: back
                        .iter()
                        .map(|id| row(title(id), IconName::File))
                        .collect(),
                    opens_2: back
                        .iter()
                        .map(|id| Some(Route::Page(id.clone())))
                        .collect(),
                    ..Body::default()
                }
            }
        },
        "tags" => match followed(store, open) {
            Err(text) => message(text),
            Ok(page) => Body {
                rows: page
                    .fields
                    .tags
                    .iter()
                    .map(|t| row(format!("#{t}"), IconName::Hash))
                    .collect(),
                opens: page
                    .fields
                    .tags
                    .iter()
                    .map(|t| Some(Route::Tag(t.clone())))
                    .collect(),
                empty: "No tags".into(),
                ..Body::default()
            },
        },
        "calendar" => {
            let now = today();
            let shifted = (now.year() * 12 + i32::from(now.month()) - 1) + months;
            let (year, month) = (shifted.div_euclid(12), (shifted.rem_euclid(12) + 1) as u8);
            let mut busy = vec![false; 31];
            for t in open_tasks(store) {
                if let Some(d) = task_day(&t)
                    && d.year() == year
                    && d.month() == month
                {
                    busy[usize::from(d.day() - 1)] = true;
                }
            }
            Body {
                month: Some(Month {
                    year,
                    month,
                    today: if now.year() == year && now.month() == month {
                        now.day()
                    } else {
                        0
                    },
                    busy,
                }),
                ..Body::default()
            }
        }
        "tasks" => {
            let filter = w.get("filter").and_then(Value::as_object);
            let wanted = |key: &str| filter.and_then(|f| f.get(key)).and_then(Value::as_str);
            let mut tasks: Vec<Task> = open_tasks(store)
                .into_iter()
                .filter(|t| wanted("status").is_none_or(|s| t.status == s))
                .filter(|t| wanted("project_id").is_none_or(|p| t.project_id.as_deref() == Some(p)))
                .filter(|t| wanted("tag").is_none_or(|tag| t.tags.iter().any(|x| x == tag)))
                .collect();
            tasks.truncate(TASKS);
            Body {
                message: if tasks.is_empty() {
                    "No open tasks".into()
                } else {
                    String::new()
                },
                tasks,
                ..Body::default()
            }
        }
        "note" => {
            let page_id = id("page_id");
            let Some(page) = store.page(&page_id) else {
                return message("This note was deleted.");
            };
            if page.locked() {
                return message("This note is locked. Open it to unlock.");
            }
            let open = Some(("Open".into(), Route::Page(page_id.clone())));
            match page.body() {
                None => Body {
                    load: Some(page_id),
                    action: open,
                    ..message("Loading")
                },
                Some(text) => Body {
                    text: if text.trim().is_empty() {
                        "This note is empty.".into()
                    } else {
                        text.to_string()
                    },
                    action: open,
                    ..Body::default()
                },
            }
        }
        "task" => match store.task(&id("task_id")).filter(|t| t.status != "done") {
            None => message("This task is done or was deleted."),
            Some(task) => Body {
                tasks: vec![task],
                ..Body::default()
            },
        },
        "routine" => {
            let routine_id = id("routine_id");
            let Some(routine) = store.routines().into_iter().find(|r| r.id == routine_id) else {
                return message("This routine was deleted.");
            };
            let rows: Vec<RowItem> = routine
                .steps
                .iter()
                .map(|s| {
                    let mut r = row(s.name.clone(), IconName::Dot);
                    r.trailing = minutes(s.estimated_seconds).into();
                    r
                })
                .collect();
            Body {
                opens: vec![None; rows.len()],
                rows,
                empty: "No steps".into(),
                action: Some(("Start".into(), Route::Routines(Some(routine_id)))),
                ..Body::default()
            }
        }
        "counts" => {
            let date = today();
            let open = open_tasks(store);
            let pages = store.pages().iter().filter(|p| p.is_note()).count();
            let counts = [
                (
                    open.iter().filter(|t| t.status == "inbox").count(),
                    "Inbox",
                    Route::parse("inbox"),
                ),
                (
                    open.iter().filter(|t| task_day(t) == Some(date)).count(),
                    "Today",
                    Route::parse("tasks/list"),
                ),
                (
                    open.iter()
                        .filter(|t| task_day(t).is_some_and(|d| d < date))
                        .count(),
                    "Overdue",
                    Route::parse("tasks/list"),
                ),
                (open.len(), "Open", Route::parse("tasks/list")),
                (pages, "Pages", Route::Pages),
            ];
            Body {
                rows: counts
                    .iter()
                    .map(|(n, label, _)| {
                        let mut r = row(*label, IconName::None);
                        r.trailing = n.to_string().into();
                        r
                    })
                    .collect(),
                opens: counts
                    .into_iter()
                    .map(|(_, _, route)| Some(route))
                    .collect(),
                ..Body::default()
            }
        }
        "recent" => {
            let date = today();
            let mut pages: Vec<NotePage> =
                store.pages().into_iter().filter(|p| p.is_note()).collect();
            pages.sort_by(|a, b| b.fields.updated_at.cmp(&a.fields.updated_at));
            pages.truncate(RECENT);
            Body {
                rows: pages
                    .iter()
                    .map(|p| {
                        let mut r = row(p.title().unwrap_or("Locked note"), IconName::File);
                        r.trailing = written_day(&p.fields.updated_at)
                            .map(|d| day(&d.to_string(), date))
                            .unwrap_or_default()
                            .into();
                        r
                    })
                    .collect(),
                opens: pages
                    .iter()
                    .map(|p| Some(Route::Page(p.id().to_string())))
                    .collect(),
                empty: "No notes yet".into(),
                ..Body::default()
            }
        }
        SCREEN => {
            let route = Route::parse(field(w, "route").unwrap_or("today"));
            Body {
                action: Some(("Open in a tab".into(), route)),
                ..Body::default()
            }
        }
        _ => message("This widget is not available here."),
    }
}

/// A task row's meta line and project name.
pub fn task_line(store: &AppStore, task: &Task) -> (String, String, bool) {
    let date = today();
    let facts = Facts {
        due_on: task.due_on.as_deref(),
        scheduled_at: task.scheduled_at.as_deref(),
        duration_minutes: task.duration_minutes,
        recurrence: task.recurrence.as_deref(),
        location: task.location.as_deref(),
        tags: &task.tags,
    };
    let projects = store.projects();
    let project = project(&projects, task.project_id.as_deref())
        .map(|p| p.name.clone())
        .unwrap_or_default();
    let overdue = task_day(task).is_some_and(|d| d < date);
    (facts.parts(date).join(" · "), project, overdue)
}

fn open_tasks(store: &AppStore) -> Vec<Task> {
    store
        .tasks()
        .into_iter()
        .filter(|t| t.parent_id.is_none() && t.status != "done")
        .collect()
}

fn task_day(t: &Task) -> Option<Day> {
    t.scheduled_at
        .as_deref()
        .and_then(written_day)
        .or_else(|| t.due_on.as_deref().and_then(Day::parse))
}

fn minutes(seconds: i64) -> String {
    if seconds <= 0 {
        return String::new();
    }
    format!("{} min", (seconds + 59) / 60)
}

/// The Markdown headings of a note, with their level, outside code blocks.
pub fn headings(text: &str) -> Vec<(usize, String)> {
    let mut fenced = false;
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let level = trimmed.chars().take_while(|c| *c == '#').count();
        if (1..=6).contains(&level) {
            let rest = &trimmed[level..];
            if rest.starts_with(' ') && !rest.trim().is_empty() {
                out.push((level, rest.trim().trim_end_matches('#').trim().to_string()));
            }
        }
    }
    out
}

/// Records a picker offers for a widget that needs one: id and option.
pub fn picks(store: &AppStore, needs: Needs) -> Vec<(String, String, String)> {
    match needs {
        Needs::Page => {
            let mut pages: Vec<NotePage> =
                store.pages().into_iter().filter(|p| p.is_note()).collect();
            pages.sort_by(|a, b| b.fields.updated_at.cmp(&a.fields.updated_at));
            pages
                .iter()
                .map(|p| {
                    (
                        p.id().to_string(),
                        p.title()
                            .filter(|t| !t.is_empty())
                            .unwrap_or("Locked note")
                            .to_string(),
                        String::new(),
                    )
                })
                .collect()
        }
        Needs::Task => {
            let projects = store.projects();
            open_tasks(store)
                .into_iter()
                .map(|t| {
                    let project = project(&projects, t.project_id.as_deref())
                        .map(|p| p.name.clone())
                        .unwrap_or_default();
                    (t.id, t.title, project)
                })
                .collect()
        }
        Needs::Routine => store
            .routines()
            .into_iter()
            .filter(|r| r.archived_at.is_none())
            .map(|r| (r.id, r.name, String::new()))
            .collect(),
    }
}

/// The field a picked record goes in.
pub fn record_field(needs: Needs) -> &'static str {
    match needs {
        Needs::Page => "page_id",
        Needs::Task => "task_id",
        Needs::Routine => "routine_id",
    }
}

#[cfg(test)]
mod tests {
    use super::headings;

    #[test]
    fn reads_headings_outside_code() {
        let text = "# One\ntext\n## Two ##\n```\n# not\n```\n#nope\n### Three";
        assert_eq!(
            headings(text),
            [(1, "One".into()), (2, "Two".into()), (3, "Three".into())]
        );
    }
}
