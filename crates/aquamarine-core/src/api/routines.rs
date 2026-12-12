//! /routines and /routines/:id/runs.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Routine {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub color: String,
    /// Weekday names in full, such as "monday".
    pub days: Vec<String>,
    pub position: i64,
    pub archived_at: Option<String>,
    pub updated_at: String,
    /// "HH:MM".
    pub finish_by: Option<String>,
    /// From the runs so far, or the steps' estimates.
    pub predicted_seconds: i64,
    pub steps: Vec<Step>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Step {
    pub id: String,
    pub name: String,
    pub icon: Option<String>,
    pub estimated_seconds: i64,
    pub optional: bool,
    pub position: i64,
    pub page_id: Option<String>,
    pub predicted_seconds: i64,
}

/// `GET /routines/:id`: the routine and its running run, if any.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RoutineDetail {
    #[serde(flatten)]
    pub routine: Routine,
    pub running_run_id: Option<String>,
}

/// Where a run of a routine stands.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Running,
    Finished,
    Abandoned,
}

impl RunStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Finished => "finished",
            Self::Abandoned => "abandoned",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "running" => Some(Self::Running),
            "finished" => Some(Self::Finished),
            "abandoned" => Some(Self::Abandoned),
            _ => None,
        }
    }
}

/// How a step of a run ended.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StepOutcome {
    Done,
    Skipped,
}

impl StepOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Skipped => "skipped",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "done" => Some(Self::Done),
            "skipped" => Some(Self::Skipped),
            _ => None,
        }
    }
}

/// A run of a routine.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RoutineRun {
    pub id: String,
    pub routine_id: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub target_finish_at: Option<String>,
    pub status: RunStatus,
    /// Null unless running.
    pub predicted_finish_at: Option<String>,
    /// Null unless running; negative when ahead.
    pub behind_seconds: Option<i64>,
    pub current_step_run_id: Option<String>,
    pub steps: Vec<StepRun>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct StepRun {
    pub id: String,
    pub step_id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub optional: bool,
    pub position: i64,
    pub predicted_seconds: i64,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub outcome: Option<StepOutcome>,
    pub elapsed_seconds: i64,
}
