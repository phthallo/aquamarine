//! /routines and /routines/:id/runs.
use serde::{Deserialize, Serialize};

use super::{Empty, NO_BODY, nullable};
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport, is_local};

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

/// A step as the change feed sends it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RoutineStep {
    pub id: String,
    pub routine_id: String,
    pub name: String,
    pub icon: Option<String>,
    pub estimated_seconds: i64,
    pub optional: bool,
    pub position: i64,
    pub page_id: Option<String>,
}

/// `POST /routines` and `PATCH /routines/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RoutineInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub icon: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// "HH:MM"; null or "" clears it.
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub finish_by: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub halfway_cue: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps_attributes: Option<Vec<StepInput>>,
}

/// A step change: with `id` it updates that step (or removes it with
/// `_destroy`), without one it adds a step.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct StepInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub icon: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_seconds: Option<i64>,
    /// Used only when `estimated_seconds` is not sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_minutes: Option<serde_json::Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub optional: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub position: Option<i64>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub page_id: Option<Option<String>>,
    #[serde(rename = "_destroy", default, skip_serializing_if = "Option::is_none")]
    pub destroy: Option<bool>,
}

// Routine writes go through the outbox; runs do not, as a run only makes
// sense with the server.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `GET /routines/:id`: the routine with its running run's id.
    pub async fn routine_detail(&self, id: &str) -> Result<RoutineDetail, ApiError> {
        let path = format!("/routines/{}", self.server_id(id));
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    /// The routine's run in progress, on any device, or else a new run
    /// with its first step started (routine-runs.md "Starting"). A
    /// routine the server has not taken yet cannot run.
    pub async fn open_run(&self, routine_id: &str) -> Result<RoutineRun, ApiError> {
        if is_local(&self.server_id(routine_id)) {
            return Err(ApiError {
                status: 0,
                message: "This routine has not reached the server yet.".into(),
            });
        }
        match self.routine_detail(routine_id).await?.running_run_id {
            Some(run_id) => self.routine_run(routine_id, &run_id).await,
            None => self.start_run(routine_id, &StartRun::default()).await,
        }
    }

    pub async fn start_run(
        &self,
        routine_id: &str,
        start: &StartRun,
    ) -> Result<RoutineRun, ApiError> {
        let path = format!("/routines/{}/runs", self.server_id(routine_id));
        self.request(Method::Post, &path, &[], Some(start)).await
    }

    pub async fn routine_run(
        &self,
        routine_id: &str,
        run_id: &str,
    ) -> Result<RoutineRun, ApiError> {
        let path = format!("/routines/{}/runs/{run_id}", self.server_id(routine_id));
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    /// Ends the current step with `advance.outcome` and starts the next.
    pub async fn advance_run(
        &self,
        routine_id: &str,
        run_id: &str,
        advance: &Advance,
    ) -> Result<RoutineRun, ApiError> {
        self.run_action(routine_id, run_id, "advance", Some(advance))
            .await
    }

    /// Moves the current step to the end of the run.
    pub async fn defer_run(&self, routine_id: &str, run_id: &str) -> Result<RoutineRun, ApiError> {
        self.run_action(routine_id, run_id, "defer", Some(&Empty {}))
            .await
    }

    pub async fn abandon_run(
        &self,
        routine_id: &str,
        run_id: &str,
    ) -> Result<RoutineRun, ApiError> {
        self.run_action(routine_id, run_id, "abandon", Some(&Empty {}))
            .await
    }

    async fn run_action<B: Serialize>(
        &self,
        routine_id: &str,
        run_id: &str,
        action: &str,
        body: Option<&B>,
    ) -> Result<RoutineRun, ApiError> {
        let path = format!(
            "/routines/{}/runs/{run_id}/{action}",
            self.server_id(routine_id)
        );
        self.request(Method::Post, &path, &[], body).await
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

/// `POST /routines/:id/runs`: an optional finish time for this run.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct StartRun {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finish_by: Option<String>,
}

/// `POST /routines/:id/runs/:run_id/advance`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Advance {
    /// "done" (the default) or "skipped".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
}
