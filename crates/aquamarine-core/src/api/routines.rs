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
    pub halfway_cue: bool,
    pub sound: bool,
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

/// A run of a routine.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RoutineRun {
    pub id: String,
    pub routine_id: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub target_finish_at: Option<String>,
    /// "running", "finished" or "abandoned".
    pub status: String,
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
    /// "done" or "skipped".
    pub outcome: Option<String>,
    pub elapsed_seconds: i64,
}
