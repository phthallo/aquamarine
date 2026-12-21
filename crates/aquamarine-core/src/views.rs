//! Saved views: the task filter a view narrows its tasks with, read the
//! same way on the server (the view's calendar feed) and on the device
//! (`clients/app/src/views/task_filters.tsx`). Both are checked against the
//! cases in `views_cases.json`.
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
    /// The first and last day, `YYYY-MM-DD`, of the task's day.
    pub from: String,
    pub to: String,
    /// `1` to `3`: that priority and up.
    pub priority: String,
    pub text: String,
    /// `agents`: only tasks an agent's token made.
    pub made_by: String,
}

const STATUSES: [&str; 5] = ["open", "all", "inbox", "planned", "done"];

impl TaskFilter {
    /// The filter `value` holds. Unknown keys are left out, values that are
    /// not strings are read as text, and an unknown status is `open`.
    pub fn read(value: &Value) -> Self {
        let text = |key: &str| match value.get(key) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
        };
        let status = text("status");
        Self {
            status: if STATUSES.contains(&status.as_str()) {
                status
            } else {
                "open".into()
            },
            tag: text("tag"),
            project_id: text("project_id"),
            from: text("from"),
            to: text("to"),
            priority: text("priority"),
            text: text("text"),
            made_by: text("made_by"),
        }
    }

    /// Whether `task` passes. `day` is the task's day in the workspace's
    /// zone: the day it is scheduled for, else the day it is due.
    pub fn matches(&self, task: &Task, day: Option<&str>) -> bool {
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
        if !self.from.is_empty() || !self.to.is_empty() {
            let Some(day) = day else { return false };
            if (!self.from.is_empty() && day < self.from.as_str())
                || (!self.to.is_empty() && day > self.to.as_str())
            {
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
            let task: Task = serde_json::from_value(task).unwrap();
            let day = task.due_on.clone();
            let got = TaskFilter::read(&case["filter"]).matches(&task, day.as_deref());
            assert_eq!(got, case["pass"].as_bool().unwrap(), "{}", case["name"]);
        }
    }
}
