//! /focus_sessions.
use serde::{Deserialize, Serialize};

/// How a focus session ended.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FocusOutcome {
    Finished,
    Stopped,
}

impl FocusOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Finished => "finished",
            Self::Stopped => "stopped",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "finished" => Some(Self::Finished),
            "stopped" => Some(Self::Stopped),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FocusSession {
    pub id: String,
    pub task_id: Option<String>,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub planned_minutes: i64,
    /// Null while running.
    pub outcome: Option<FocusOutcome>,
    pub auto_extend: bool,
    pub task_title: Option<String>,
    pub task_scheduled_at: Option<String>,
}
