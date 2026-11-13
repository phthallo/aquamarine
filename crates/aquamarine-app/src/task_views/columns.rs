//! How each view groups tasks (docs/behaviour/tasks/task-views.md), what a
//! task made in a group starts with, and what a drop on a group writes
//! (drag-tasks.md). Days are this device's, as in `task_line`.

use std::cmp::Ordering;

use aquamarine_core::api::projects::Project;
use aquamarine_core::api::tasks::{Task, TaskInput};
use aquamarine_core::recurrence::Day;
use aquamarine_core::store::{TaskAction, Write};
use chrono::{DateTime, Local, NaiveDate, SecondsFormat, TimeZone, Utc};

use crate::task_editor::values::minutes;
use crate::task_line::{day, local_day};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum View {
    Inbox,
    List,
    Kanban,
    Grid,
    Planner,
    Skyline,
    Stream,
    Workload,
    Matrix,
    Calendar,
}

impl View {
    /// In the "View" drop-down's order.
    pub(crate) const ALL: [View; 10] = [
        View::Inbox,
        View::List,
        View::Kanban,
        View::Grid,
        View::Planner,
        View::Skyline,
        View::Stream,
        View::Workload,
        View::Matrix,
        View::Calendar,
    ];

    /// The route and preference value.
    pub(crate) fn id(self) -> &'static str {
        match self {
            View::Inbox => "inbox",
            View::List => "list",
            View::Kanban => "kanban",
            View::Grid => "grid",
            View::Planner => "planner",
            View::Skyline => "skyline",
            View::Stream => "stream",
            View::Workload => "workload",
            View::Matrix => "matrix",
            View::Calendar => "calendar",
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            View::Inbox => "Inbox",
            View::List => "List",
            View::Kanban => "Kanban",
            View::Grid => "Grid",
            View::Planner => "Planner",
            View::Skyline => "Skyline",
            View::Stream => "Stream",
            View::Workload => "Workload",
            View::Matrix => "Matrix",
            View::Calendar => "Calendar",
        }
    }

    pub(crate) fn parse(id: &str) -> Option<View> {
        View::ALL.into_iter().find(|v| v.id() == id)
    }
}

/// What a view needs besides the tasks.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Settings {
    pub today: Day,
    /// "Week starts" is Sunday.
    pub sunday: bool,
    /// The first day Planner shows; Calendar shows its month.
    pub anchor: Day,
}

impl Settings {
    /// The last day of this week.
    fn week_end(&self) -> Day {
        let last = if self.sunday { 5 } else { 6 };
        let weekday = i64::from(self.today.weekday());
        self.today.add_days((last - weekday).rem_euclid(7))
    }

    /// The "Week starts" day as 0 for Sunday, 1 for Monday.
    pub(crate) fn week_start(&self) -> i32 {
        if self.sunday { 0 } else { 1 }
    }
}

/// What a drop on a group sets.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Drop {
    Column(i64),
    Project(Option<String>),
    Day(Day),
    Matrix { important: bool, urgent: bool },
}

/// One group, column, cell or calendar day.
pub(crate) struct Column<'a> {
    pub title: String,
    /// Workload's total length.
    pub detail: String,
    pub tasks: Vec<&'a Task>,
    /// What a task made here starts with; `None` has no add control.
    pub add: Option<TaskInput>,
    pub drop: Option<Drop>,
    /// The cards show their day.
    pub show_day: bool,
    pub today: bool,
    /// A calendar day of another month.
    pub outside: bool,
}

impl<'a> Column<'a> {
    fn new(title: impl Into<String>, tasks: Vec<&'a Task>) -> Self {
        Column {
            title: title.into(),
            detail: String::new(),
            tasks,
            add: None,
            drop: None,
            show_day: true,
            today: false,
            outside: false,
        }
    }

    fn add(mut self, input: TaskInput) -> Self {
        self.add = Some(input);
        self
    }

    fn drop(mut self, drop: Drop) -> Self {
        self.drop = Some(drop);
        self
    }

    fn no_day(mut self) -> Self {
        self.show_day = false;
        self
    }
}

const BOARD: [&str; 4] = ["Backlog", "Next", "Doing", "Done"];
const WORKLOAD: [(&str, i64); 5] = [("XS", 15), ("S", 30), ("M", 60), ("L", 120), ("XL", 240)];
const WEEKDAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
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

/// A task's day: its due date, else the day it is scheduled on.
pub(crate) fn task_day(task: &Task) -> Option<Day> {
    task.due_on
        .as_deref()
        .and_then(Day::parse)
        .or_else(|| task.scheduled_at.as_deref().and_then(local_day))
}

fn done(task: &Task) -> bool {
    task.status == "done"
}

fn due(day: Day) -> TaskInput {
    TaskInput {
        due_on: Some(Some(day.to_string())),
        ..TaskInput::default()
    }
}

/// By day (no day last), then scheduled time, then position.
fn by_day(a: &&Task, b: &&Task) -> Ordering {
    let key = |t: &Task| {
        (
            task_day(t).map_or_else(|| "9999".to_string(), |d| d.to_string()),
            t.scheduled_at.clone().unwrap_or_default(),
            t.position,
        )
    };
    key(a).cmp(&key(b))
}

fn open_by_day(tasks: &[Task]) -> Vec<&Task> {
    let mut open: Vec<&Task> = tasks.iter().filter(|t| !done(t)).collect();
    open.sort_by(by_day);
    open
}

fn recently_done(tasks: &[Task], limit: usize) -> Vec<&Task> {
    let mut list: Vec<&Task> = tasks.iter().filter(|t| done(t)).collect();
    list.sort_by(|a, b| b.completed_at.cmp(&a.completed_at));
    list.truncate(limit);
    list
}

/// Today or overdue, or within the next two days.
fn urgent(task: &Task, today: Day) -> bool {
    task_day(task).is_some_and(|d| d <= today.add_days(2))
}

fn important(task: &Task) -> bool {
    task.priority >= 2
}

/// Kanban's column: done tasks are in "Done", and an open task is in
/// "Doing" at the furthest.
fn board_column(task: &Task) -> usize {
    if done(task) {
        3
    } else {
        task.board_column.clamp(0, 2) as usize
    }
}

/// The groups of `view` over `tasks`, which are the root tasks the filter
/// keeps. `projects` are the active ones, in order.
pub(crate) fn columns<'a>(
    view: View,
    tasks: &'a [Task],
    projects: &[Project],
    s: &Settings,
) -> Vec<Column<'a>> {
    let today = s.today;
    match view {
        View::Inbox => Vec::new(),
        View::List => list(tasks, s),
        View::Kanban => (0..4)
            .map(|n| {
                let mut cards: Vec<&Task> = tasks.iter().filter(|t| board_column(t) == n).collect();
                cards.sort_by(|a, b| (a.position, &a.created_at).cmp(&(b.position, &b.created_at)));
                let column = n as i64;
                Column::new(BOARD[n], cards)
                    .add(TaskInput {
                        board_column: Some(column),
                        ..TaskInput::default()
                    })
                    .drop(Drop::Column(column))
            })
            .collect(),
        View::Grid => {
            let open = open_by_day(tasks);
            let mut columns: Vec<Column> = projects
                .iter()
                .map(|p| {
                    let cards = open
                        .iter()
                        .copied()
                        .filter(|t| t.project_id.as_deref() == Some(p.id.as_str()))
                        .collect();
                    Column::new(p.name.clone(), cards)
                        .add(TaskInput {
                            project_id: Some(Some(p.id.clone())),
                            ..TaskInput::default()
                        })
                        .drop(Drop::Project(Some(p.id.clone())))
                })
                .collect();
            let loose = open
                .iter()
                .copied()
                .filter(|t| {
                    !projects
                        .iter()
                        .any(|p| t.project_id.as_deref() == Some(p.id.as_str()))
                })
                .collect();
            columns.push(
                Column::new("No project", loose)
                    .add(TaskInput::default())
                    .drop(Drop::Project(None)),
            );
            columns
        }
        View::Planner => (0..7)
            .map(|i| {
                let d = s.anchor.add_days(i);
                let mut cards: Vec<&Task> =
                    tasks.iter().filter(|t| task_day(t) == Some(d)).collect();
                cards.sort_by(by_day);
                let title = format!("{} {}", WEEKDAYS[usize::from(d.weekday())], d.day());
                let mut column = Column::new(title, cards)
                    .add(due(d))
                    .drop(Drop::Day(d))
                    .no_day();
                column.today = d == today;
                column
            })
            .collect(),
        View::Skyline => {
            let open = open_by_day(tasks);
            let names = ["Today", "This week", "This month", "This year", "Someday"];
            let next_month = (today.month() != 12)
                .then(|| Day::new(today.year(), today.month() + 1, 1))
                .flatten();
            let starts = [
                Some(today),
                Some(today.add_days(1)),
                Some(s.week_end().add_days(1)),
                next_month,
                None,
            ];
            names
                .iter()
                .enumerate()
                .map(|(i, name)| {
                    let cards = open
                        .iter()
                        .copied()
                        .filter(|t| skyline_bucket(t, s) == i)
                        .collect();
                    let column =
                        Column::new(*name, cards).add(starts[i].map(due).unwrap_or_default());
                    if i == 0 { column.no_day() } else { column }
                })
                .collect()
        }
        View::Stream => {
            let open = open_by_day(tasks);
            let missed = open
                .iter()
                .copied()
                .filter(|t| task_day(t).is_some_and(|d| d < today))
                .collect();
            let upcoming = open
                .iter()
                .copied()
                .filter(|t| task_day(t).is_some_and(|d| d >= today))
                .collect();
            vec![
                Column::new("Missed", missed),
                Column::new("Upcoming", upcoming).add(due(today)),
                Column::new("Completed", recently_done(tasks, 30)).no_day(),
            ]
        }
        View::Workload => {
            let open = open_by_day(tasks);
            (0..6)
                .map(|i| {
                    let cards: Vec<&Task> = open
                        .iter()
                        .copied()
                        .filter(|t| workload_bucket(t) == i)
                        .collect();
                    let total: i64 = cards.iter().filter_map(|t| t.duration_minutes).sum();
                    let (name, input) = match WORKLOAD.get(i) {
                        Some((name, length)) => (
                            *name,
                            TaskInput {
                                duration_minutes: Some(Some(*length)),
                                ..TaskInput::default()
                            },
                        ),
                        None => ("Unsized", TaskInput::default()),
                    };
                    let mut column = Column::new(name, cards).add(input);
                    if total > 0 {
                        column.detail = minutes(total);
                    }
                    column
                })
                .collect()
        }
        View::Matrix => {
            let open = open_by_day(tasks);
            [
                ("Urgent and important", true, true),
                ("Important", true, false),
                ("Urgent", false, true),
                ("Neither", false, false),
            ]
            .into_iter()
            .map(|(name, imp, urg)| {
                let cards = open
                    .iter()
                    .copied()
                    .filter(|t| important(t) == imp && urgent(t, today) == urg)
                    .collect();
                let add = TaskInput {
                    priority: imp.then_some(2),
                    due_on: urg.then(|| Some(today.to_string())),
                    ..TaskInput::default()
                };
                Column::new(name, cards).add(add).drop(Drop::Matrix {
                    important: imp,
                    urgent: urg,
                })
            })
            .collect()
        }
        View::Calendar => {
            let first = Day::new(s.anchor.year(), s.anchor.month(), 1).unwrap_or(s.anchor);
            // Monday is 0 in `weekday`; the grid starts on "Week starts".
            let lead = (i64::from(first.weekday()) + 1 - i64::from(s.week_start())).rem_euclid(7);
            let start = first.add_days(-lead);
            let mut sorted: Vec<&Task> = tasks.iter().collect();
            sorted.sort_by(by_day);
            (0..42)
                .map(|i| {
                    let d = start.add_days(i);
                    let cards = sorted
                        .iter()
                        .copied()
                        .filter(|t| task_day(t) == Some(d))
                        .collect();
                    let mut column = Column::new(d.day().to_string(), cards)
                        .add(due(d))
                        .drop(Drop::Day(d))
                        .no_day();
                    column.today = d == today;
                    column.outside = d.month() != first.month();
                    column
                })
                .collect()
        }
    }
}

fn list<'a>(tasks: &'a [Task], s: &Settings) -> Vec<Column<'a>> {
    let today = s.today;
    let week_end = s.week_end();
    let tomorrow = today.add_days(1);
    let mut rest = open_by_day(tasks);
    let mut take = |test: &dyn Fn(Option<Day>) -> bool| {
        let (hit, left): (Vec<&Task>, Vec<&Task>) = std::mem::take(&mut rest)
            .into_iter()
            .partition(|t| test(task_day(t)));
        rest = left;
        hit
    };
    let overdue = take(&|d| d.is_some_and(|d| d < today));
    let on_today = take(&|d| d == Some(today));
    let week = take(&|d| d.is_some_and(|d| d <= week_end));
    let later = take(&|d| d.is_some());
    let none = take(&|_| true);
    let groups = [
        Column::new("Overdue", overdue),
        Column::new("Today", on_today).add(due(today)),
        Column::new("This week", week).add(due(if tomorrow <= week_end {
            tomorrow
        } else {
            today
        })),
        Column::new("Later", later).add(due(week_end.add_days(1))),
        Column::new("No date", none).add(TaskInput::default()),
    ];
    let mut shown: Vec<Column> = groups.into_iter().filter(|g| !g.tasks.is_empty()).collect();
    // With nothing open there is still one place to add a task.
    if shown.is_empty() {
        shown.push(Column::new("No date", Vec::new()).add(TaskInput::default()));
    }
    let finished = recently_done(tasks, 20);
    if !finished.is_empty() {
        shown.push(Column::new("Done", finished));
    }
    shown
}

/// 0 today or overdue, 1 this week, 2 this month, 3 this year, 4 later or
/// no day.
fn skyline_bucket(task: &Task, s: &Settings) -> usize {
    let Some(d) = task_day(task) else { return 4 };
    let today = s.today;
    if d <= today {
        0
    } else if d <= s.week_end() {
        1
    } else if (d.year(), d.month()) == (today.year(), today.month()) {
        2
    } else if d.year() == today.year() {
        3
    } else {
        4
    }
}

/// 0 XS (15 minutes or less) to 4 XL, 5 unsized.
fn workload_bucket(task: &Task) -> usize {
    match task.duration_minutes.filter(|m| *m > 0) {
        None => 5,
        Some(m) => WORKLOAD
            .iter()
            .take(4)
            .position(|(_, max)| m <= *max)
            .unwrap_or(4),
    }
}

/// The header of a ranged view: "Today to 18 Nov" or "November 2026".
pub(crate) fn range(view: View, s: &Settings) -> String {
    match view {
        View::Planner => format!(
            "{} to {}",
            day_label(s.anchor, s.today),
            day_label(s.anchor.add_days(6), s.today)
        ),
        View::Calendar => format!(
            "{} {}",
            MONTHS[usize::from(s.anchor.month() - 1)],
            s.anchor.year()
        ),
        _ => String::new(),
    }
}

/// The anchor `step` ranges away: a week in Planner, a month in Calendar.
pub(crate) fn step(view: View, anchor: Day, step: i32) -> Day {
    match view {
        View::Calendar => {
            let first = Day::new(anchor.year(), anchor.month(), 1).unwrap_or(anchor);
            let mut month = first;
            if step > 0 {
                month = first.add_days(31);
            } else if step < 0 {
                month = first.add_days(-1);
            }
            Day::new(month.year(), month.month(), 1).unwrap_or(month)
        }
        _ => anchor.add_days(7 * i64::from(step)),
    }
}

/// "Today", "Tomorrow", "Yesterday" or "18 Nov".
pub(crate) fn day_label(d: Day, today: Day) -> String {
    let text = day(&d.to_string(), today);
    let mut chars = text.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// The text under a card's title: "!" for medium and "!!" for high
/// priority, day and clock time, length and tags.
pub(crate) fn meta(task: &Task, show_day: bool, today: Day) -> String {
    let mut parts = Vec::new();
    match task.priority {
        2 => parts.push("!".to_string()),
        p if p >= 3 => parts.push("!!".to_string()),
        _ => {}
    }
    if show_day && let Some(d) = task_day(task) {
        let mut text = day_label(d, today);
        if let Some(at) = task.scheduled_at.as_deref().and_then(local) {
            text.push_str(&at.format(" %H:%M").to_string());
        }
        parts.push(text);
    }
    if let Some(m) = task.duration_minutes.filter(|m| *m > 0) {
        parts.push(minutes(m));
    }
    parts.extend(task.tags.iter().map(|t| format!("#{t}")));
    parts.join(" · ")
}

/// Late: open, shown with its day, and the day is before today.
pub(crate) fn late(task: &Task, show_day: bool, today: Day) -> bool {
    show_day && !done(task) && task_day(task).is_some_and(|d| d < today)
}

fn local(iso: &str) -> Option<DateTime<Local>> {
    Some(
        DateTime::parse_from_rfc3339(iso)
            .ok()?
            .with_timezone(&Local),
    )
}

/// The fields that move `task` to `to`: a scheduled task keeps its clock
/// time, and its due date moves too if it had one.
fn move_to_day(task: &Task, to: Day) -> TaskInput {
    let at = task.scheduled_at.as_deref().and_then(local);
    match at {
        Some(at) => {
            let date =
                NaiveDate::from_ymd_opt(to.year(), u32::from(to.month()), u32::from(to.day()));
            let moved = date
                .map(|d| d.and_time(at.time()))
                .and_then(|t| Local.from_local_datetime(&t).earliest())
                .map(|t| {
                    t.with_timezone(&Utc)
                        .to_rfc3339_opts(SecondsFormat::Millis, true)
                });
            TaskInput {
                scheduled_at: moved.map(Some),
                due_on: Some(task.due_on.as_ref().map(|_| to.to_string())),
                ..TaskInput::default()
            }
        }
        None => due(to),
    }
}

/// The writes a drop of `task` on a group with `drop` makes.
pub(crate) fn drop_writes(task: &Task, drop: &Drop, today: Day) -> Vec<Write> {
    let id = task.id.clone();
    let update = |input: TaskInput| Write::UpdateTask {
        id: id.clone(),
        input,
    };
    match drop {
        Drop::Column(3) if !done(task) => vec![Write::Task {
            id: id.clone(),
            action: TaskAction::Complete,
        }],
        Drop::Column(n) if done(task) && *n < 3 => vec![
            Write::Task {
                id: id.clone(),
                action: TaskAction::Reopen,
            },
            update(TaskInput {
                board_column: Some(*n),
                ..TaskInput::default()
            }),
        ],
        Drop::Column(n) => vec![update(TaskInput {
            board_column: Some(*n),
            ..TaskInput::default()
        })],
        Drop::Project(project) => vec![update(TaskInput {
            project_id: Some(project.clone()),
            ..TaskInput::default()
        })],
        Drop::Day(d) => vec![update(move_to_day(task, *d))],
        Drop::Matrix {
            important,
            urgent: wanted,
        } => {
            let mut input = if *wanted && !urgent(task, today) {
                move_to_day(task, today)
            } else if !*wanted && urgent(task, today) {
                move_to_day(task, today.add_days(7))
            } else {
                TaskInput::default()
            };
            input.priority = Some(if *important {
                task.priority.max(2)
            } else {
                task.priority.min(1)
            });
            vec![update(input)]
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn task(fields: Value) -> Task {
        let mut task = json!({
            "id": "t", "title": "T", "notes": "", "status": "inbox", "priority": 1,
            "duration_minutes": null, "due_on": null, "scheduled_at": null,
            "recurrence": null, "board_column": 0, "location": null, "category": null,
            "record_refs": [], "project_id": null, "parent_id": null, "page_id": null,
            "completed_at": null, "paused_at": null, "position": 0,
            "created_at": "2026-11-01T00:00:00Z", "updated_at": "2026-11-01T00:00:00Z",
            "tags": [], "scheduled_end": null,
        });
        for (key, value) in fields.as_object().unwrap() {
            task[key] = value.clone();
        }
        serde_json::from_value(task).unwrap()
    }

    fn writes(task: &Task, drop: Drop, today: Day) -> Value {
        serde_json::to_value(drop_writes(task, &drop, today)).unwrap()
    }

    /// drag-tasks.md: what a drop on each kind of group writes.
    #[test]
    fn a_drop_writes_what_its_group_sets() {
        let today = Day::parse("2026-11-13").unwrap();
        let open = task(json!({}));
        let done = task(json!({ "status": "done" }));
        let dated = task(json!({ "due_on": "2026-11-20", "priority": 3 }));
        let update = |input: Value| json!({ "kind": "update_task", "id": "t", "input": input });
        let action = |a: &str| json!({ "kind": "task", "id": "t", "action": a });

        let cases = [
            (&open, Drop::Column(3), json!([action("complete")])),
            (
                &done,
                Drop::Column(1),
                json!([action("reopen"), update(json!({ "board_column": 1 }))]),
            ),
            (
                &open,
                Drop::Column(2),
                json!([update(json!({ "board_column": 2 }))]),
            ),
            (
                &open,
                Drop::Project(None),
                json!([update(json!({ "project_id": null }))]),
            ),
            (
                &open,
                Drop::Day(today),
                json!([update(json!({ "due_on": "2026-11-13" }))]),
            ),
            // Urgent but not important: due today, priority at most low.
            (
                &dated,
                Drop::Matrix {
                    important: false,
                    urgent: true,
                },
                json!([update(json!({ "due_on": "2026-11-13", "priority": 1 }))]),
            ),
            (
                &open,
                Drop::Matrix {
                    important: true,
                    urgent: false,
                },
                json!([update(json!({ "priority": 2 }))]),
            ),
        ];
        for (task, drop, expected) in cases {
            assert_eq!(writes(task, drop.clone(), today), expected, "{drop:?}");
        }
    }
}
