//! "Make tasks" under a calendar event's meeting notes: `POST
//! /pages/:id/action_items` makes the tasks that the tool `meetings_tasks`
//! makes, for the member who pressed it. It needs no AI and leaves no change
//! in the list of what AI and clients did, so the answer has its `undo`,
//! which the app sends back to `POST /pages/:id/action_items/undo`.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Map, Value, json};

use super::executor::{self, Failure};
use super::workspace::{self, Writes};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::Params;
use crate::routes::tasks::Ws;
use crate::{ApiError, AppState};

pub struct ActionItemsController;

impl Controller for ActionItemsController {
    const PATH: &'static str = "pages/action_items";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["read:notes", "write:notes", "write:tasks"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/pages/{id}/action_items", post(create))
        .route("/pages/{id}/action_items/undo", post(undo))
}

/// Answers `created`, `skipped` and `undo`, which is null when it made none.
async fn create(
    ctx: Ctx<ActionItemsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let ws = Ws::of(&ctx);
    let mut tx = state.pool.begin().await?;
    let mut writes = Writes::of(ws.account_id, ctx.user.id);
    let mut made = workspace::meetings_tasks(&mut tx, &ws, None, &mut writes, &id).await?;
    let note = Map::from_iter([("page_id".to_string(), made["page_id"].clone())]);
    let links =
        executor::meeting_links(&mut tx, ws.account_id, &mut writes, &note, Some(&made)).await?;
    made["undo"] = json!(links);
    let events = writes.changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(made)))
}

/// `ids` and `lines` of the `undo` that [`create`] answered. Refused once one
/// of the tasks has a subtask, and then all of them stay.
async fn undo(
    ctx: Ctx<ActionItemsController>,
    State(state): State<AppState>,
    Path(_): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let ws = Ws::of(&ctx);
    let undo = json!({
        "kind": "destroy_tasks",
        "ids": params.get("ids"),
        "lines": params.get("lines"),
    });
    let mut tx = state.pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    match executor::undo_meeting_tasks(&mut tx, &ws, &mut changes, &undo).await {
        Ok(()) => {}
        Err(Failure::Refused(why)) => return Err(ApiError::new(StatusCode::CONFLICT, why)),
        Err(Failure::Api(error)) => return Err(error),
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}
