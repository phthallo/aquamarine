//! "Make tasks" under a calendar event's meeting notes: `POST
//! /pages/:id/action_items` makes the tasks that the tool `meetings_tasks`
//! makes, for the member who pressed it. It needs no AI and leaves no change
//! in the list of what AI and clients did, so the answer has its `undo`, signed
//! here, which the app sends back to `POST /pages/:id/action_items/undo`.
use std::sync::OnceLock;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, Mac};
use serde_json::{Map, Value, json};
use sha2::Sha256;

use super::executor::{self, Failure};
use super::workspace::{self, Writes};
use crate::auth::{self, Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::Params;
use crate::routes::tasks::Ws;
use crate::{ApiError, AppState, params, verifier};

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

/// The signature of an undo: only one that this server answered to this member
/// for this note is run.
fn mac(ctx: &Ctx<ActionItemsController>, page: &str, undo: &str) -> String {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    let key = KEY.get_or_init(|| verifier::signing_key("action_items_undo"));
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("any key length");
    let page = page.to_lowercase();
    mac.update(format!("{}.{}.{page}.{undo}", ctx.account.id, ctx.user.id).as_bytes());
    auth::hex(&mac.finalize().into_bytes())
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
    let events = writes.changes.save(&mut tx).await?;
    made["undo"] = match links {
        Some(mut undo) => {
            undo["stamps"] = json!(executor::task_stamps(&mut tx, &ws, &undo).await?);
            let undo = URL_SAFE_NO_PAD.encode(undo.to_string());
            json!(format!("{undo}.{}", mac(&ctx, &id, &undo)))
        }
        None => Value::Null,
    };
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(made)))
}

/// `undo` that [`create`] answered. Refused once one of the tasks was changed
/// or has a subtask, and then all of them stay.
async fn undo(
    ctx: Ctx<ActionItemsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let ws = Ws::of(&ctx);
    let undo: Value = params
        .get("undo")
        .and_then(Value::as_str)
        .and_then(|sent| sent.rsplit_once('.'))
        .filter(|(undo, sent)| {
            auth::constant_time_eq(mac(&ctx, &id, undo).as_bytes(), sent.as_bytes())
        })
        .and_then(|(undo, _)| URL_SAFE_NO_PAD.decode(undo).ok())
        .and_then(|undo| serde_json::from_slice(&undo).ok())
        .ok_or_else(params::bad_request)?;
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
