//! /focus_sessions.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FocusSession {
    pub id: String,
    pub task_id: Option<String>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub planned_minutes: i64,
    /// "finished" or "stopped"; null while running.
    pub outcome: Option<String>,
    pub auto_extend: bool,
    pub task_title: Option<String>,
    pub task_scheduled_at: Option<String>,
}

/// `POST /focus_sessions`. Answers the running session (200) if there is
/// one, else starts one (201).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct StartFocus {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planned_minutes: Option<i64>,
    /// When the session started on the device; the server takes the earlier
    /// of this and its own time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
}

/// `PATCH /focus_sessions/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct UpdateFocus {
    /// Minutes added to the plan; negative to shorten it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delta: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_extend: Option<bool>,
}

/// `POST /focus_sessions/:id/finish`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct FinishFocus {
    /// "finished" or "stopped" (the default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    /// What happens to the task: "done", "done_now" (also ends its
    /// scheduled block now) or "pause".
    #[serde(rename = "then", default, skip_serializing_if = "Option::is_none")]
    pub then: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
}
