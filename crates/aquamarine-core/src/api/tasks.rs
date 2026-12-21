//! /tasks and /captures.
use serde::{Deserialize, Serialize};

/// Where a task stands. An open task is planned once it has a time. A
/// won't-do task is closed like a done one but never counts as finished.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Inbox,
    Planned,
    Done,
    #[serde(rename = "wont_do")]
    WontDo,
}

impl Status {
    /// The status of an open task.
    pub fn open(scheduled: bool) -> Self {
        if scheduled {
            Self::Planned
        } else {
            Self::Inbox
        }
    }

    /// Done or won't do: off every list of open tasks.
    pub fn closed(self) -> bool {
        matches!(self, Self::Done | Self::WontDo)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Inbox => "inbox",
            Self::Planned => "planned",
            Self::Done => "done",
            Self::WontDo => "wont_do",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "inbox" => Some(Self::Inbox),
            "planned" => Some(Self::Planned),
            "done" => Some(Self::Done),
            "wont_do" => Some(Self::WontDo),
            _ => None,
        }
    }
}

/// A task as the server sends it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub notes: String,
    pub status: Status,
    pub priority: i64,
    pub duration_minutes: Option<i64>,
    /// The last length the person set, which Autoplan and focus never change.
    #[serde(default)]
    pub estimated_minutes: Option<i64>,
    /// How long the person says the done task took.
    #[serde(default)]
    pub actual_minutes: Option<i64>,
    pub due_on: Option<String>,
    pub scheduled_at: Option<String>,
    pub recurrence: Option<String>,
    /// The next occurrence counts from the completion day, not the due date.
    #[serde(default)]
    pub repeat_from_completion: bool,
    /// Minutes before the task's time that a reminder is sent.
    #[serde(default)]
    pub reminder_minutes: Option<i64>,
    /// The user id of the member the task is for; none is everyone's.
    #[serde(default)]
    pub assignee_id: Option<String>,
    /// Until then the task stays out of Today, the task lists and autoplan.
    #[serde(default)]
    pub snoozed_until: Option<String>,
    /// The ids of the tasks to finish before this one.
    #[serde(default)]
    pub blocked_by: Vec<String>,
    pub board_column: i64,
    pub location: Option<String>,
    pub category: Option<String>,
    pub record_refs: Vec<String>,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    pub page_id: Option<String>,
    /// The `HH:MM` stamp of the journal entry in `page_id` the task came from.
    #[serde(default)]
    pub source_anchor: Option<String>,
    /// The name of the agent that made the task, when one did:
    /// `Workflow: <name>` for a workflow.
    #[serde(default)]
    pub created_by: Option<String>,
    /// `client` or `workflow`, set with `created_by`. Tell a workflow's
    /// task by this, not by the text of `created_by`.
    #[serde(default)]
    pub created_by_kind: Option<String>,
    /// The extension whose own token made the task; only that token may
    /// delete it. Left out for every other task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_id: Option<String>,
    /// How many of the task's subtasks are done, and how many it has.
    #[serde(default)]
    pub subtasks_done: i64,
    #[serde(default)]
    pub subtasks_total: i64,
    pub completed_at: Option<String>,
    pub paused_at: Option<String>,
    pub position: i64,
    pub created_at: String,
    pub updated_at: String,
    /// Tag names.
    pub tags: Vec<String>,
    /// `scheduled_at` plus the task's duration, or the default duration.
    pub scheduled_end: Option<String>,
}

/// `GET /tasks/:id`: the task and its subtasks.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TaskDetail {
    #[serde(flatten)]
    pub task: Task,
    pub subtasks: Vec<Task>,
}
