//! Which tasks a view shows (docs/behaviour/tasks/task-filters.md), kept as
//! the `task_filter` preference.

use aquamarine_core::api::tasks::Task;
use serde_json::{Map, Value, json};

use super::columns::task_day;

/// Status values and their labels, in the "Status" drop-down's order.
pub(crate) const STATUSES: [(&str, &str); 5] = [
    ("open", "Open"),
    ("all", "All"),
    ("inbox", "Inbox"),
    ("planned", "Planned"),
    ("done", "Done"),
];

/// "Priority" choices after "Any priority": the lowest priority each keeps.
pub(crate) const PRIORITIES: [(i64, &str); 3] =
    [(1, "Low and up"), (2, "Medium and up"), (3, "High")];

/// The server keeps this many characters of each part.
const PART_MAX: usize = 200;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Filter {
    pub status: String,
    pub tag: String,
    pub project_id: String,
    pub from: String,
    pub to: String,
    pub priority: String,
    pub text: String,
}

impl Default for Filter {
    fn default() -> Self {
        Filter {
            status: "open".into(),
            tag: String::new(),
            project_id: String::new(),
            from: String::new(),
            to: String::new(),
            priority: String::new(),
            text: String::new(),
        }
    }
}

impl Filter {
    /// A stored filter, repaired: an unknown status is "open" and a
    /// missing or non-text part is empty.
    pub(crate) fn read(value: Option<&Value>) -> Filter {
        let given = value.and_then(Value::as_object);
        let part = |key: &str| {
            given
                .and_then(|g| g.get(key))
                .and_then(|v| match v {
                    Value::String(s) => Some(s.clone()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .unwrap_or_default()
        };
        let mut filter = Filter {
            status: part("status"),
            tag: part("tag"),
            project_id: part("project_id"),
            from: part("from"),
            to: part("to"),
            priority: part("priority"),
            text: part("text"),
        };
        if !STATUSES.iter().any(|(id, _)| *id == filter.status) {
            filter.status = "open".into();
        }
        filter
    }

    pub(crate) fn to_json(&self) -> Value {
        let cut = |s: &str| s.chars().take(PART_MAX).collect::<String>();
        let mut map = Map::new();
        for (key, value) in [
            ("status", &self.status),
            ("tag", &self.tag),
            ("project_id", &self.project_id),
            ("from", &self.from),
            ("to", &self.to),
            ("priority", &self.priority),
            ("text", &self.text),
        ] {
            map.insert(key.into(), json!(cut(value)));
        }
        Value::Object(map)
    }

    pub(crate) fn keeps(&self, task: &Task) -> bool {
        let done = task.status == "done";
        let status = match self.status.as_str() {
            "open" => !done,
            "all" => true,
            s => task.status == s,
        };
        if !status {
            return false;
        }
        if !self.tag.is_empty() && !task.tags.contains(&self.tag) {
            return false;
        }
        if !self.project_id.is_empty() && task.project_id.as_deref() != Some(&self.project_id) {
            return false;
        }
        let priority: i64 = self.priority.parse().unwrap_or(0);
        if priority > 0 && task.priority < priority {
            return false;
        }
        if !self.from.is_empty() || !self.to.is_empty() {
            let Some(day) = task_day(task).map(|d| d.to_string()) else {
                return false;
            };
            if (!self.from.is_empty() && day < self.from) || (!self.to.is_empty() && day > self.to)
            {
                return false;
            }
        }
        let text = self.text.trim().to_lowercase();
        text.is_empty() || haystack(task).contains(&text)
    }
}

fn haystack(task: &Task) -> String {
    [
        Some(task.title.as_str()),
        Some(task.notes.as_str()),
        task.location.as_deref(),
        task.category.as_deref(),
    ]
    .into_iter()
    .flatten()
    .chain(task.tags.iter().map(String::as_str))
    .collect::<Vec<_>>()
    .join("\n")
    .to_lowercase()
}

/// Every tag on any of `tasks`, sorted.
pub(crate) fn tag_names(tasks: &[Task]) -> Vec<String> {
    let mut names: Vec<String> = tasks.iter().flat_map(|t| t.tags.clone()).collect();
    names.sort();
    names.dedup();
    names
}
