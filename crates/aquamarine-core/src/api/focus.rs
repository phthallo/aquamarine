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
