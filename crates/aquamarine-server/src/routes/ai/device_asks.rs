//! Ask in place (`workspace::in_place`) where notes are end-to-end
//! encrypted. The server can read neither the selection nor the member's
//! words about it, so the app runs the agent's loop: it is told the agent's
//! instructions, asks the member's model itself, and sends each change
//! sealed. The run is offered no other tool, as the arguments of a call
//! would tell the server what the note says.
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::actions::ActionsController;
use super::rule_passes::REPLACE_LINE;
use super::sealed_changes::{self, Sealed};
use super::workspace::{self, in_place};
use super::{agent, left_off, runs};
use crate::auth::Ctx;
use crate::params;
use crate::routes::agents::AgentsController;
use crate::routes::{sealed, workflows};
use crate::{ApiError, AppState, time};

const TOOLS: [&str; 2] = [REPLACE_LINE, in_place::INSERT_AFTER];
/// As many as a run's requests make at 20 calls each.
const CHANGES: i64 = 200;
const BODY_LIMIT: usize = 256 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/agents/{id}/asks/device", post(start))
        .route(
            "/ai/runs/{id}/asked_changes",
            post(propose).layer(DefaultBodyLimit::max(BODY_LIMIT)),
        )
}

/// Whether the app runs the ask itself. The server keeps no text of it.
pub(super) fn on_device(context: &Value) -> bool {
    context.get("in_place").is_some() && context.get("device_loop") == Some(&json!(true))
}

/// Unknown fields are refused, so that no text gets here by mistake.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asked {
    page_id: Uuid,
    block_from: usize,
    block_to: usize,
}

/// `POST /agents/:id/asks/device { page_id, block_from, block_to }`: starts
/// the run of an ask that the app drives, and answers what the app needs.
async fn start(
    ctx: Ctx<AgentsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let sent: Asked = serde_json::from_slice(&body)
        .map_err(|_| params::invalid(&["The ask does not fit".to_string()]))?;
    super::require_ai_enabled(&ctx.user)?;
    if !ctx.session.app() {
        return Err(ApiError::forbidden("Only the app runs these."));
    }
    runs::rate_limited(&state, ctx.user.id)?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    left_off::lock_accounts(&mut tx, &[account]).await?;
    if sealed::current_version(&mut tx, account, "pages")
        .await?
        .is_none()
    {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Notes here are not end-to-end encrypted.",
        ));
    }
    let kind: Option<String> = sqlx::query_scalar(
        "SELECT kind FROM pages WHERE id = $1 AND account_id = $2 AND archived_at IS NULL",
    )
    .bind(sent.page_id)
    .bind(account)
    .fetch_optional(&mut *tx)
    .await?;
    match kind.as_deref() {
        None => return Err(ApiError::not_found()),
        Some("canvas") => {
            return Err(params::invalid(&[
                "A canvas has no lines to ask about".to_string()
            ]));
        }
        Some(_) => {}
    }
    let asked = in_place::InPlace {
        page_id: sent.page_id,
        block_from: sent.block_from,
        block_to: sent.block_to,
        ask: None,
        edit: false,
        lines: String::new(),
        title: String::new(),
    };
    let driven = workflows::DeviceLoop::of_ask();
    let device = workflows::FromDevice::Loop(ctx.session.id, &driven);
    let started = workflows::ask_in_place(&mut tx, account, ctx.user.id, id, &asked, device).await;
    // A run that could not start is kept as failed, with its reason.
    tx.commit().await?;
    let run = started?;
    let mut offer = agent::device_offer(&state.pool, run).await?;
    offer["run_id"] = json!(run.to_string());
    offer["tools"] = workspace::tools()
        .into_iter()
        .filter(|t| TOOLS.contains(&t.name))
        .map(|t| json!({ "name": t.name, "description": t.description, "input_schema": t.input_schema }))
        .collect();
    Ok((StatusCode::CREATED, Json(offer)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    tool: String,
    sealed: Sealed,
}

/// `POST /ai/runs/:id/asked_changes { tool, sealed }`: a change the agent
/// proposes, which waits in the margin of the note asked about. Answers its
/// id.
async fn propose(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let sent: Change = serde_json::from_slice(&body)
        .map_err(|_| params::invalid(&["The change does not fit".to_string()]))?;
    if !ctx.session.app() {
        return Err(ApiError::forbidden("Only the app sends these."));
    }
    super::require_ai_enabled(&ctx.user)?;
    if !TOOLS.contains(&sent.tool.as_str()) {
        return Err(params::invalid(&["Tool is not one of an ask".to_string()]));
    }
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    // Removing a member locks the workspace before its runs.
    left_off::lock_accounts(&mut tx, &[ctx.account.id]).await?;
    // Also keeps the run from being taken for one whose app was closed.
    let context: Option<Value> = sqlx::query_scalar(
        "UPDATE ai_runs SET updated_at = $4 WHERE id = $1 AND account_id = $2 AND user_id = $3 \
         AND status = 'running' RETURNING context",
    )
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let ended = || {
        ApiError::with(
            StatusCode::CONFLICT,
            json!({ "error": "This run has ended.", "code": "ended" }),
        )
    };
    let context = context.ok_or_else(ended)?;
    let asked = in_place::InPlace::of(&context)
        .filter(|_| on_device(&context))
        .ok_or_else(ApiError::not_found)?;
    let made: i64 = sqlx::query_scalar("SELECT count(*) FROM ai_actions WHERE ai_run_id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if made >= CHANGES {
        return Err(params::invalid(&[
            "The run made too many changes".to_string()
        ]));
    }
    let args = json!({ "id": asked.page_id.to_string() });
    let by = (id, ctx.user.id, ctx.account.id);
    let action = sealed_changes::propose(&mut tx, by, &sent.tool, args, &sent.sealed, now).await?;
    // `agent::propose` keeps it in the note's margin, as any ask's.
    sqlx::query("UPDATE ai_actions SET waits_for_member = true WHERE id = $1")
        .bind(action)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": action.to_string() })),
    ))
}
