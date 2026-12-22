//! `GET /workflows/:id/versions`: earlier settings of one of the member's
//! workflows, newest first. A save that changes a workflow's settings keeps
//! the settings it replaces; a workflow keeps its newest `KEPT` versions.
//! Restoring one is a save of its settings, so the settings it replaces
//! are kept in turn and the restore can be undone the same way.
use axum::extract::{Path, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::{ApiError, AppState, time};

pub struct WorkflowVersionsController;

impl Controller for WorkflowVersionsController {
    const PATH: &'static str = "workflows";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

const KEPT: i64 = 50;

/// Keys of the answered workflow that are its state, not its settings.
const STATE: &[&str] = &[
    "id",
    "level",
    "enabled",
    "auto_since",
    "warning",
    "next_run_at",
    "failures",
    "may_loop",
    "last_run",
    "waiting",
    "week",
    "device_context",
    "waiting_for_device",
    "due",
    "writers",
    "full_access_clients",
    "full_access_integrations",
    "key",
    "conditions_gone",
    "proposed_by",
    "proposed_saves",
    "proposed_fetches",
    "extension",
];

pub fn router() -> Router<AppState> {
    Router::new().route("/workflows/{id}/versions", get(index))
}

/// A workflow's settings: the workflow as answered, without its state, and
/// its starts without the ids a write does not read.
pub(crate) fn settings(workflow: &Value) -> Value {
    let mut out: Map<String, Value> = workflow
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(key, _)| !STATE.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    if let Some(Value::Array(starts)) = out.get_mut("starts") {
        for start in starts {
            if let Some(start) = start.as_object_mut() {
                start.remove("id");
                start.remove("missing");
            }
        }
    }
    Value::Object(out)
}

/// Keeps `before`'s settings when the save that made `after` changed them.
/// Only a save from the member's own full session keeps a version: a
/// proposal's edits are the client's until the member saves it.
pub(crate) async fn keep(
    conn: &mut PgConnection,
    account: Uuid,
    workflow: Uuid,
    before: &Value,
    after: &Value,
    full: bool,
) -> Result<(), ApiError> {
    let kept = settings(before);
    if !full || kept == settings(after) {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO workflow_versions (account_id, workflow_id, settings, created_at) \
         VALUES ($1, $2, $3, $4)",
    )
    .bind(account)
    .bind(workflow)
    .bind(&kept)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM workflow_versions WHERE workflow_id = $1 AND id NOT IN \
         (SELECT id FROM workflow_versions WHERE workflow_id = $1 \
         ORDER BY created_at DESC, id DESC LIMIT $2)",
    )
    .bind(workflow)
    .bind(KEPT)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// `[{ id, replaced_at, settings }]`, newest first.
async fn index(
    ctx: Ctx<WorkflowVersionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut conn = state.pool.acquire().await?;
    let own: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM workflows WHERE id = $1 AND account_id = $2 \
         AND user_id = $3)",
    )
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_one(&mut *conn)
    .await?;
    if !own {
        return Err(ApiError::not_found());
    }
    let rows = sqlx::query(
        "SELECT id, settings, created_at FROM workflow_versions WHERE workflow_id = $1 \
         ORDER BY created_at DESC, id DESC",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|row| {
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?.to_string(),
                "replaced_at": time::json(row.try_get("created_at")?, ctx.zone),
                "settings": row.try_get::<Value, _>("settings")?,
            }))
        })
        .collect::<Result<Vec<Value>, sqlx::Error>>()?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_leave_out_run_state_and_start_ids() {
        let answered = json!({
            "id": "w1",
            "name": "Weekly review",
            "enabled": true,
            "last_run": { "status": "done" },
            "next_run_at": "2026-12-20T09:00:00+11:00",
            "waiting": 2,
            "week": { "done": 4, "dismissed": 1, "kept": 80 },
            "starts": [{ "id": "s1", "kind": "schedule", "days": "fri", "missing": false }],
            "steps": [{ "tool": "notify_me" }],
        });
        assert_eq!(
            settings(&answered),
            json!({
                "name": "Weekly review",
                "starts": [{ "kind": "schedule", "days": "fri" }],
                "steps": [{ "tool": "notify_me" }],
            })
        );
        let paused = json!({ "id": "w1", "name": "Weekly review", "enabled": false, "waiting": 0,
            "starts": [{ "id": "s2", "kind": "schedule", "days": "fri" }], "steps": [{ "tool": "notify_me" }] });
        assert_eq!(
            settings(&answered),
            settings(&paused),
            "pausing is not a new version"
        );
    }
}
