//! The editor's field values, as read from a task and from the dialog, and
//! the write they make.

use aquamarine_core::api::tasks::{Task, TaskInput};
use aquamarine_core::recurrence::{Recurrence, rule_edit};

/// The "Duration" choices, in minutes.
pub(super) const DURATIONS: [i64; 8] = [15, 30, 45, 60, 90, 120, 180, 240];

pub(crate) const PRIORITIES: [&str; 4] = [
    "No priority",
    "Low priority",
    "Medium priority",
    "High priority",
];

/// What the fields hold. Empty text is no value.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Values {
    pub title: String,
    pub scheduled_date: String,
    pub scheduled_time: String,
    pub duration: Option<i64>,
    pub recurrence: Option<Recurrence>,
    pub due: String,
    pub priority: i64,
    pub project: Option<String>,
    pub category: String,
    pub tags: Vec<String>,
    pub location: String,
    /// A page id, `fields::notes::NEW_PAGE`, or "".
    pub page: String,
    pub refs: Vec<String>,
    pub notes: String,
}

/// A field that parsing the title may fill.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Parsable {
    Scheduled,
    Duration,
    Recurrence,
    Due,
    Priority,
    Project,
    Tags,
    Location,
}

impl Values {
    pub fn of_task(task: &Task) -> Values {
        let (scheduled_date, scheduled_time) = split_scheduled(task.scheduled_at.as_deref());
        Values {
            title: task.title.clone(),
            scheduled_date,
            scheduled_time,
            duration: task.duration_minutes,
            recurrence: task.recurrence.as_deref().and_then(Recurrence::parse),
            due: task.due_on.clone().unwrap_or_default(),
            priority: task.priority,
            project: task.project_id.clone(),
            category: task.category.clone().unwrap_or_default(),
            tags: task.tags.clone(),
            location: task.location.clone().unwrap_or_default(),
            page: task.page_id.clone().unwrap_or_default(),
            refs: task.record_refs.clone(),
            notes: task.notes.clone(),
        }
    }

    /// A new task's starting fields, given by the control that opened it.
    pub fn of_input(input: &TaskInput) -> Values {
        let flat = |v: &Option<Option<String>>| v.clone().flatten().unwrap_or_default();
        let (scheduled_date, scheduled_time) =
            split_scheduled(input.scheduled_at.clone().flatten().as_deref());
        Values {
            title: input.title.clone().unwrap_or_default(),
            scheduled_date,
            scheduled_time,
            duration: input.duration_minutes.flatten(),
            recurrence: input
                .recurrence
                .clone()
                .flatten()
                .as_deref()
                .and_then(Recurrence::parse),
            due: flat(&input.due_on),
            priority: input.priority.unwrap_or(0),
            project: input.project_id.clone().flatten(),
            category: flat(&input.category),
            tags: input.tags.clone().unwrap_or_default(),
            location: flat(&input.location),
            page: flat(&input.page_id),
            refs: input.record_refs.clone().unwrap_or_default(),
            notes: input.notes.clone().unwrap_or_default(),
        }
    }

    /// The fields of `start` a view's add control set, which count as set
    /// by hand.
    pub fn given(start: &TaskInput) -> Vec<Parsable> {
        let mut given = Vec::new();
        let mut give = |set: bool, field| {
            if set {
                given.push(field);
            }
        };
        give(start.scheduled_at.is_some(), Parsable::Scheduled);
        give(start.duration_minutes.is_some(), Parsable::Duration);
        give(start.recurrence.is_some(), Parsable::Recurrence);
        give(start.due_on.is_some(), Parsable::Due);
        give(start.priority.is_some(), Parsable::Priority);
        give(start.project_id.is_some(), Parsable::Project);
        give(start.tags.is_some(), Parsable::Tags);
        give(start.location.is_some(), Parsable::Location);
        given
    }

    /// Whether `field` differs between `self` and `other`.
    pub fn differs(&self, other: &Values, field: Parsable) -> bool {
        match field {
            Parsable::Scheduled => {
                (&self.scheduled_date, &self.scheduled_time)
                    != (&other.scheduled_date, &other.scheduled_time)
            }
            Parsable::Duration => self.duration != other.duration,
            Parsable::Recurrence => self.recurrence != other.recurrence,
            Parsable::Due => self.due != other.due,
            Parsable::Priority => self.priority != other.priority,
            Parsable::Project => self.project != other.project,
            Parsable::Tags => self.tags != other.tags,
            Parsable::Location => self.location != other.location,
        }
    }

    /// The `scheduled_at` to send: the date and time in the offset `like`
    /// is written in, or with no offset (the server reads it in the
    /// workspace's time zone). A date without a time starts at 09:00.
    pub fn scheduled_at(&self, like: Option<&str>) -> Option<String> {
        if self.scheduled_date.is_empty() {
            return None;
        }
        let time = if self.scheduled_time.is_empty() {
            "09:00"
        } else {
            &self.scheduled_time
        };
        let offset = like.map(offset_of).unwrap_or_default();
        Some(format!("{}T{time}:00{offset}", self.scheduled_date))
    }

    /// The edit of `task` that brings it to these values: only the fields
    /// that changed.
    pub fn edit(&self, task: &Task) -> TaskInput {
        let was = Values::of_task(task);
        let some = |s: &str| (!s.is_empty()).then(|| s.trim().to_string());
        let mut input = TaskInput::default();
        if self.title != was.title {
            input.title = Some(self.title.clone());
        }
        if self.notes != was.notes {
            input.notes = Some(self.notes.clone());
        }
        if self.differs(&was, Parsable::Scheduled) {
            input.scheduled_at = Some(self.scheduled_at(task.scheduled_at.as_deref()));
        }
        if self.duration != was.duration {
            input.duration_minutes = Some(self.duration);
        }
        input.recurrence = rule_edit(task.recurrence.as_deref(), self.recurrence);
        if self.due != was.due {
            input.due_on = Some(some(&self.due));
        }
        if self.priority != was.priority {
            input.priority = Some(self.priority);
        }
        if self.project != was.project {
            input.project_id = Some(self.project.clone());
        }
        if self.category.trim() != was.category {
            input.category = Some(some(&self.category));
        }
        if self.tags != was.tags {
            input.tags = Some(self.tags.clone());
        }
        if self.location.trim() != was.location {
            input.location = Some(some(&self.location));
        }
        if self.page != was.page {
            input.page_id = Some(some(&self.page));
        }
        if self.refs != was.refs {
            input.record_refs = Some(self.refs.clone());
        }
        input
    }

    /// A new task with these values over the starting fields `start`.
    pub fn create(&self, start: &TaskInput) -> TaskInput {
        let some = |s: &str| (!s.trim().is_empty()).then(|| s.trim().to_string());
        let mut input = start.clone();
        input.title = Some(self.title.clone());
        input.notes = Some(self.notes.clone()).filter(|n| !n.is_empty());
        input.scheduled_at = Some(self.scheduled_at(None)).filter(Option::is_some);
        input.duration_minutes = self.duration.map(Some);
        input.recurrence = self.recurrence.map(|r| Some(r.as_str().to_string()));
        input.due_on = some(&self.due).map(Some);
        input.priority = Some(self.priority).filter(|p| *p != 0);
        input.project_id = self.project.clone().map(Some);
        input.category = some(&self.category).map(Some);
        input.tags = Some(self.tags.clone()).filter(|t| !t.is_empty());
        input.location = some(&self.location).map(Some);
        input.page_id = some(&self.page).map(Some);
        input.record_refs = Some(self.refs.clone()).filter(|r| !r.is_empty());
        input
    }
}

/// The date and `HH:MM` of a `scheduled_at`, as written (the workspace's
/// time zone).
fn split_scheduled(at: Option<&str>) -> (String, String) {
    match at.and_then(|at| Some((at.get(..10)?, at.get(11..16)?))) {
        Some((date, time)) => (date.to_string(), time.to_string()),
        None => Default::default(),
    }
}

/// "+11:00", "Z" or "" from a time such as "2026-11-12T09:00:00.000+11:00".
fn offset_of(at: &str) -> &str {
    at.get(19..)
        .and_then(|rest| rest.find(['Z', '+', '-']).map(|i| &rest[i..]))
        .unwrap_or("")
}

/// "15 min", "1 hr", "1 hr 30 min".
pub(crate) fn minutes(m: i64) -> String {
    match (m / 60, m % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} hr"),
        (h, m) => format!("{h} hr {m} min"),
    }
}

/// The "Duration" choices: the presets, plus `own` when it is none of them.
pub(super) fn durations(own: Option<i64>) -> Vec<i64> {
    let mut list = DURATIONS.to_vec();
    if let Some(own) = own.filter(|m| *m > 0 && !DURATIONS.contains(m)) {
        list.push(own);
        list.sort_unstable();
    }
    list
}
