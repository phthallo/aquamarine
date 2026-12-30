//! Saved views: the task filter a view narrows its tasks with, read the
//! same way on the server (the view's calendar feed) and on the device
//! (`clients/app/src/views/task_filters.tsx`). Both are checked against the
//! cases in `views_cases.json`.
use chrono::{DateTime, Datelike, Days, Months, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::Value;

use crate::api::tasks::Task;

/// A task filter as the preference keeps it: every value a string, blank
/// for "any".
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct TaskFilter {
    /// `open` (the default), `all`, `inbox`, `planned` or `done`, which
    /// also takes won't-do tasks.
    pub status: String,
    pub tag: String,
    pub project_id: String,
    /// Days that move with the calendar, one of `WHEN`; blank for `from`
    /// and `to`.
    pub when: String,
    /// The first and last day, `YYYY-MM-DD`.
    pub from: String,
    pub to: String,
    /// `due`: the days are of the due date; blank for the task's day.
    pub by: String,
    /// `1` to `3`: that priority and up.
    pub priority: String,
    pub text: String,
    /// `agents`: only tasks an agent's token made.
    pub made_by: String,
}

const STATUSES: [&str; 5] = ["open", "all", "inbox", "planned", "done"];
const WHEN: [&str; 7] = [
    "overdue",
    "today",
    "tomorrow",
    "this_week",
    "next_week",
    "this_month",
    "next_month",
];

/// When a filter is read.
#[derive(Clone, Copy, Debug)]
pub struct Clock {
    pub now: DateTime<Utc>,
    /// The day it is in the workspace's zone.
    pub today: NaiveDate,
    /// The member's weeks start on Sunday, not Monday.
    pub sunday: bool,
}

impl Clock {
    /// The first and last day of `when`; none for an end that is open or
    /// for a value that is not one of `WHEN`.
    fn days(&self, when: &str) -> (Option<NaiveDate>, Option<NaiveDate>) {
        let today = self.today;
        let week = |ahead: u64| {
            let back = if self.sunday {
                today.weekday().num_days_from_sunday()
            } else {
                today.weekday().num_days_from_monday()
            };
            let first = today - Days::new(back.into()) + Days::new(ahead);
            (Some(first), Some(first + Days::new(6)))
        };
        let month = |ahead: u32| {
            let first = today - Days::new(today.day0().into()) + Months::new(ahead);
            (Some(first), Some(first + Months::new(1) - Days::new(1)))
        };
        let tomorrow = today + Days::new(1);
        match when {
            "overdue" => (None, Some(today - Days::new(1))),
            "today" => (Some(today), Some(today)),
            "tomorrow" => (Some(tomorrow), Some(tomorrow)),
            "this_week" => week(0),
            "next_week" => week(7),
            "this_month" => month(0),
            "next_month" => month(1),
            _ => (None, None),
        }
    }
}

impl TaskFilter {
    /// The filter `value` holds. Unknown keys are left out, values that are
    /// not strings are read as text, an unknown status is `open` and an
    /// unknown `when` or `by` is blank. `when` takes the place of `from`
    /// and `to`.
    pub fn read(value: &Value) -> Self {
        let text = |key: &str| match value.get(key) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
        };
        let status = text("status");
        let known = |key: &str, values: &[&str]| {
            Some(text(key))
                .filter(|v| values.contains(&v.as_str()))
                .unwrap_or_default()
        };
        let when = known("when", &WHEN);
        let date = |key: &str| {
            if when.is_empty() {
                text(key)
            } else {
                String::new()
            }
        };
        Self {
            status: if STATUSES.contains(&status.as_str()) {
                status
            } else {
                "open".into()
            },
            tag: text("tag"),
            project_id: text("project_id"),
            from: date("from"),
            to: date("to"),
            by: known("by", &["due"]),
            when,
            priority: text("priority"),
            text: text("text"),
            made_by: text("made_by"),
        }
    }

    /// The first and last day that pass at `clock`, blank for an open end.
    pub fn days(&self, clock: &Clock) -> (String, String) {
        if self.when.is_empty() {
            return (self.from.clone(), self.to.clone());
        }
        let (from, to) = clock.days(&self.when);
        let text = |day: Option<NaiveDate>| day.map_or(String::new(), |d| d.to_string());
        (text(from), text(to))
    }

    /// Whether `task` passes at `clock`. `day` is the task's day in the
    /// workspace's zone: the day it is scheduled for, else the day it is due.
    pub fn matches(&self, task: &Task, day: Option<&str>, clock: &Clock) -> bool {
        let status_ok = match self.status.as_str() {
            "open" => !task.status.closed(),
            "all" => true,
            // Won't-do tasks show with the done ones.
            "done" => task.status.closed(),
            other => task.status.as_str() == other,
        };
        if !status_ok {
            return false;
        }
        // A snoozed task shows only under `all` until it wakes.
        if self.status != "all" && !task.status.closed() && snoozed(task, clock.now) {
            return false;
        }
        if self.when == "overdue" && task.status.closed() {
            return false;
        }
        if !self.tag.is_empty() && !task.tags.contains(&self.tag) {
            return false;
        }
        if !self.project_id.is_empty() && task.project_id.as_deref() != Some(&self.project_id) {
            return false;
        }
        let priority: i64 = self.priority.trim().parse().unwrap_or(0);
        if priority != 0 && task.priority < priority {
            return false;
        }
        if self.made_by == "agents" && task.created_by.as_deref().is_none_or(str::is_empty) {
            return false;
        }
        let (from, to) = self.days(clock);
        if !from.is_empty() || !to.is_empty() {
            let day = if self.by == "due" {
                task.due_on.as_deref()
            } else {
                day
            };
            let Some(day) = day else { return false };
            if (!from.is_empty() && day < from.as_str()) || (!to.is_empty() && day > to.as_str()) {
                return false;
            }
        }
        let text = self.text.trim().to_lowercase();
        if !text.is_empty() && !haystack(task).contains(&text) {
            return false;
        }
        true
    }
}

fn snoozed(task: &Task, now: DateTime<Utc>) -> bool {
    task.snoozed_until
        .as_deref()
        .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
        .is_some_and(|until| until > now)
}

fn haystack(task: &Task) -> String {
    let mut parts: Vec<&str> = vec![&task.title, &task.notes];
    parts.extend(task.location.as_deref());
    parts.extend(task.category.as_deref());
    parts.extend(task.tags.iter().map(String::as_str));
    parts
        .into_iter()
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filter_cases_shared_with_the_app() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("views_cases.json")).unwrap();
        for case in cases {
            let mut task = json!({
                "id": "t1", "title": "Write report", "notes": "", "status": "inbox", "priority": 0,
                "duration_minutes": null, "due_on": null, "scheduled_at": null, "recurrence": null,
                "board_column": 0, "location": null, "category": null, "record_refs": [],
                "project_id": null, "parent_id": null, "page_id": null, "completed_at": null,
                "paused_at": null, "position": 0, "created_at": "", "updated_at": "", "tags": [],
                "scheduled_end": null
            });
            for (k, v) in case["task"].as_object().unwrap() {
                task[k] = v.clone();
            }
            let now = case["now"].as_str().unwrap_or("2026-12-19T12:00:00Z");
            let now: DateTime<Utc> = now.parse().unwrap();
            let clock = Clock {
                now,
                today: now.date_naive(),
                sunday: case["week_start"] == "sunday",
            };
            let day = crate::ics::task_day(&task).map(|d| d.to_string());
            let task: Task = serde_json::from_value(task).unwrap();
            let got = TaskFilter::read(&case["filter"]).matches(&task, day.as_deref(), &clock);
            assert_eq!(got, case["pass"].as_bool().unwrap(), "{}", case["name"]);
        }
    }
}
