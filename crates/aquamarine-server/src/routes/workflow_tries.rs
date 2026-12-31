//! A workflow's try: "Try on last week" replays what the changes of the last
//! 7 days would have started, and "Try on this record" runs it once as if
//! one record had changed. A try runs on the server as a workflow run marked
//! `replay` in its context. It reads no change cursor and starts no time,
//! counts toward no limit, loop or failure, and notifies nobody. Each change
//! it makes is saved as `tried`, which nothing applies, accepts or lists as
//! waiting; the member sees them as the try's change set. A workflow keeps
//! only its latest try, and the job deletes tries after a day.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::TimeDelta;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::ai::{require_ai_enabled, runs};
use super::workflows::{self, Started, WorkflowsController};
use crate::auth::Ctx;
use crate::params::{self, Params};
use crate::{ApiError, AppState, queue, time};

/// How far back "Try on last week" reads changes.
const REPLAY_DAYS: i64 = 7;
/// How long a try is kept after it was made.
const KEPT_FOR: TimeDelta = TimeDelta::days(1);

pub fn router() -> Router<AppState> {
    Router::new().route("/workflows/{id}/try", get(show).post(create))
}

/// What `POST /workflows/:id/try` sends.
#[derive(Deserialize, Default)]
#[serde(default)]
struct TrySent {
    /// `last_week` or `record`.
    on: String,
    /// With `record`: `Task`, `Page` or `CalendarEvent`.
    record: Option<String>,
    id: Option<String>,
}

/// The workflow's latest try, or null.
async fn show(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    workflows::one(&mut conn, &ctx, id).await?;
    let tried = runs::last_try(&mut conn, id, ctx.zone).await?;
    Ok(Json(tried.unwrap_or(Value::Null)))
}

/// Starts a try and answers `{ run_id }`, or `{ error, run_id }` when the
/// run was saved as failed at once.
async fn create(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    params: Params,
) -> Result<Response, ApiError> {
    let sent: TrySent = params.parse()?;
    let mut tx = state.pool.begin().await?;
    let workflow = workflows::one(&mut tx, &ctx, id).await?;
    if workflow["tool"].is_null() {
        require_ai_enabled(&ctx.user)?;
    }
    // A device calls the model itself, so nothing on the server could hold
    // its writes back as a try's.
    if workflow["runs_on"] == json!("device") {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "A workflow that runs on your devices can't be tried. Turn off \"Run on this \
             device\" to try it on the server.",
        ));
    }
    let now = time::now();
    let records = match sent.on.as_str() {
        "last_week" => {
            let since = now - TimeDelta::days(REPLAY_DAYS);
            match workflows::replayed(&mut tx, (id, ctx.account.id), since, now).await? {
                None => {
                    return Err(params::invalid(&[
                        "This workflow has no change start, so there is nothing to replay. Try \
                         it on a record instead."
                            .to_string(),
                    ]));
                }
                Some(records) if records.is_empty() => {
                    return Err(params::invalid(&[
                        "No change in the last 7 days would have started this workflow."
                            .to_string(),
                    ]));
                }
                Some(records) => records,
            }
        }
        "record" => vec![record(&mut tx, ctx.account.id, &sent).await?],
        _ => {
            return Err(params::invalid(&[
                "On must be last_week or record".to_string()
            ]));
        }
    };
    runs::rate_limited(&state, ctx.user.id)?;
    sqlx::query(
        "DELETE FROM ai_runs WHERE workflow_id = $1 AND context ? 'replay' \
         AND status <> 'running'",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let started = workflows::tried(&mut tx, id, now, &records).await?;
    tx.commit().await?;
    queue::wake_now();
    let unprocessable = |body: Value| (StatusCode::UNPROCESSABLE_ENTITY, Json(body));
    Ok(match started {
        Started::Run(run) => (
            StatusCode::CREATED,
            Json(json!({ "run_id": run.to_string() })),
        )
            .into_response(),
        Started::AlreadyRunning => {
            unprocessable(json!({ "error": "A try of this workflow is already running." }))
                .into_response()
        }
        Started::Failed { run, error } => {
            unprocessable(json!({ "error": error, "run_id": run.to_string() })).into_response()
        }
    })
}

/// The one record a try on a record names, as a change start would list it.
async fn record(
    conn: &mut PgConnection,
    account: Uuid,
    sent: &TrySent,
) -> Result<(String, String, Uuid), ApiError> {
    let id = sent
        .id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| params::invalid(&["Id must be a record's id".to_string()]))?;
    let table = match sent.record.as_deref() {
        Some("Task") => "tasks",
        Some("Page") => "pages",
        Some("CalendarEvent") => "calendar_events",
        _ => {
            return Err(params::invalid(&[
                "Record must be Task, Page or CalendarEvent".to_string(),
            ]));
        }
    };
    let found: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM {table} WHERE account_id = $1 AND id = $2)"
    ))
    .bind(account)
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    if !found {
        return Err(ApiError::not_found());
    }
    let kind = sent.record.clone().unwrap_or_default();
    Ok((kind, "updated".to_string(), id))
}

/// Deletes the tries made more than a day ago, with their changes.
pub(crate) async fn forget_old(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM ai_runs WHERE context ? 'replay' AND status <> 'running' \
         AND created_at < $1",
    )
    .bind(time::now() - KEPT_FOR)
    .execute(&mut *conn)
    .await?;
    Ok(())
}
