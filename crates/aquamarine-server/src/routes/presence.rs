//! `GET /presence`: the member's own presence ([`crate::presence`]). The
//! app reports use with `GET /changes?active=1`, so presence costs no
//! request of its own.
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::{ai, notifications};
use crate::auth::{Controller, Ctx, Rule};
use crate::{ApiError, AppState, presence, time};

pub struct PresenceController;

impl Controller for PresenceController {
    const PATH: &'static str = "presence";
    const READ: Rule = Rule::All(&["read:workspace"]);
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/presence", get(show))
        .route("/presence/away", get(away))
}

/// `GET /presence/away`: what waited for the member since `away_since`,
/// for the welcome-back card on Today: notifications kept from them, by
/// reason ([`notifications::held_since`]), and the changes their workflows
/// saved that wait for one of their devices to encrypt them. Empty while
/// they have not been away. Others' changes come from `/activity?away=1`.
async fn away(
    ctx: Ctx<PresenceController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let now = time::now();
    let p = presence::of(&mut conn, ctx.account.id, ctx.user.id, now).await?;
    let Some(since) = p.away_since else {
        return Ok(Json(
            json!({ "away_since": null, "held": [], "waiting_for_device": 0 }),
        ));
    };
    let held: Vec<Value> = notifications::held_since(&mut conn, ctx.account.id, ctx.user.id, since)
        .await?
        .into_iter()
        .map(|(reason, count)| json!({ "reason": reason, "count": count }))
        .collect();
    let waiting: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM ai_actions a JOIN ai_runs made ON made.id = a.ai_run_id \
         JOIN workflows w ON w.id = made.workflow_id \
         WHERE a.status = 'proposed' AND w.account_id = $1 AND w.user_id = $2 AND {}",
        ai::agent::auto_apply_sql()
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Json(json!({
        "away_since": time::json(since, ctx.zone),
        "held": held,
        "waiting_for_device": waiting,
    })))
}

async fn show(
    ctx: Ctx<PresenceController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let now = time::now();
    let p = presence::of(&mut conn, ctx.account.id, ctx.user.id, now).await?;
    Ok(Json(json!({
        "state": p.state.as_str(),
        "last_seen_at": p.last_seen_at.map(|at| time::json(at, ctx.zone)),
        "idle_minutes": p.idle_minutes,
        "away_since": p.away_since.map(|at| time::json(at, ctx.zone)),
    })))
}
