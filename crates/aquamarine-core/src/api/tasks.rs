//! /tasks, /parse and /captures.
use serde::{Deserialize, Serialize};

use super::{NO_BODY, nullable};
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

// Task writes and captures go through the outbox.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `GET /tasks/:id`: the task with its subtasks.
    pub async fn task_detail(&self, id: &str) -> Result<TaskDetail, ApiError> {
        let path = format!("/tasks/{}", self.server_id(id));
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    /// `GET /tasks?reference=`: tasks that refer to an extension record,
    /// "<extension>/<record id>".
    pub async fn tasks_linking(&self, reference: &str) -> Result<Vec<Task>, ApiError> {
        self.request(Method::Get, "/tasks", &[("reference", reference)], NO_BODY)
            .await
    }

    /// `POST /tasks/autoplan`. The tasks it schedules arrive on the next
    /// sync.
    pub async fn autoplan(&self, request: &AutoplanRequest) -> Result<Autoplan, ApiError> {
        self.request(Method::Post, "/tasks/autoplan", &[], Some(request))
            .await
    }

    /// Autoplan from a screen (docs/behaviour/tasks/autoplan.md): schedules
    /// the open unscheduled tasks into the free time of the days from
    /// `from` to `to` (today when `None`; the server plans at most 31
    /// days), then syncs so the tasks it placed are on this device.
    /// Answers how many it placed; [`planned_note`] words it.
    pub async fn plan_unscheduled(
        &self,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<i64, ApiError> {
        let request = AutoplanRequest {
            from: from.map(str::to_string),
            to: to.map(str::to_string),
            ..AutoplanRequest::default()
        };
        let plan = self.autoplan(&request).await?;
        self.sync().await;
        Ok(plan.planned)
    }

    /// `POST /parse`: what quick capture would read from `text`, without
    /// saving.
    pub async fn parse_capture(&self, text: &str) -> Result<Parsed, ApiError> {
        let body = CaptureText {
            text: text.into(),
            source: None,
        };
        self.request(Method::Post, "/parse", &[], Some(&body)).await
    }
}

/// The note shown after Autoplan.
pub fn planned_note(planned: i64) -> String {
    match planned {
        0 => "Nothing left to plan.".to_string(),
        1 => "Planned 1 task".to_string(),
        n => format!("Planned {n} tasks"),
    }
}

/// A task as the server sends it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub notes: String,
    /// "inbox", "planned" or "done".
    pub status: String,
    pub priority: i64,
    pub duration_minutes: Option<i64>,
    pub due_on: Option<String>,
    pub scheduled_at: Option<String>,
    pub recurrence: Option<String>,
    pub board_column: i64,
    pub location: Option<String>,
    pub category: Option<String>,
    pub record_refs: Vec<String>,
    pub project_id: Option<String>,
    pub parent_id: Option<String>,
    pub page_id: Option<String>,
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

/// `POST /tasks` and `PATCH /tasks/:id`. A field left `None` is not sent and
/// keeps its value.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct TaskInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub project_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub page_id: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<i64>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub duration_minutes: Option<Option<i64>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub due_on: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub scheduled_at: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub recurrence: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_column: Option<i64>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub location: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub category: Option<Option<String>>,
    /// Replaces the task's tags; the server prefers it to `tag_names`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    /// Comma-separated tag names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag_names: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record_refs: Option<Vec<String>>,
}

/// `POST /tasks/autoplan`. Without `from` the server plans today; `date`
/// is the older name of `from`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AutoplanRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// Work out the plan without saving it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<bool>,
    /// Save only these tasks' placements; the rest of the plan is still
    /// worked out, so they land where a preview showed them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ids: Option<Vec<String>>,
    /// Save these tasks at these times, as a preview showed them; one whose
    /// time is no longer free is planned again. Without `ids`, these are
    /// the tasks kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placements: Option<Vec<PlacementTime>>,
}

/// A kept task and the time a preview gave it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PlacementTime {
    pub id: String,
    pub scheduled_at: String,
}

/// `POST /tasks/autoplan`: the tasks given a time, or that would be with
/// `preview`, and the ones left unscheduled.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Autoplan {
    /// The same as `from`.
    pub date: String,
    pub from: String,
    pub to: String,
    pub preview: bool,
    /// Every day asked for is before today, so nothing was considered.
    pub past: bool,
    /// The length of `placements`.
    pub planned: i64,
    /// Placements sent in the request whose time was taken, so they were
    /// planned again at another time.
    pub moved: i64,
    pub placements: Vec<Placement>,
    pub unplaced: Vec<Unplaced>,
}

/// A task Autoplan schedules.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Placement {
    pub id: String,
    pub title: String,
    pub scheduled_at: String,
    pub duration_minutes: i64,
}

/// A task Autoplan could not schedule.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Unplaced {
    pub id: String,
    pub title: String,
    pub duration_minutes: i64,
    /// "too_long" (longer than the work hours of every day in the range)
    /// or "no_room" (no free gap that long).
    pub reason: String,
}

/// `POST /parse` and `POST /captures`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CaptureText {
    pub text: String,
    /// Captures only: where the text came from, such as "api" or "email".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// `POST /parse`: what quick capture reads from one line, without saving.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Parsed {
    pub title: String,
    pub due_on: Option<String>,
    pub scheduled_at: Option<String>,
    pub duration_minutes: Option<i64>,
    pub priority: i64,
    pub tags: Vec<String>,
    pub recurrence: Option<String>,
    pub location: Option<String>,
    pub project_id: Option<String>,
}

/// `POST /captures` (201): the tasks made, one per line.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Captured {
    pub tasks: Vec<Task>,
}
