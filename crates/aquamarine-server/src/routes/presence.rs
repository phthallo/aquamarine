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

/// `GET /presence/away`: what waited for the member since `away_since`:
/// notifications kept from them, by reason ([`notifications::held_since`]),
/// the changes their workflows saved that wait for one of their devices to
/// encrypt them, and with AI on the Daily brief agent's line from its newest
/// run since then, which Activity shows for "While you were away". Empty
/// while they have not been away. Others' changes come from
/// `/activity?away=1`.
async fn away(
    ctx: Ctx<PresenceController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let now = time::now();
    let p = presence::of(&mut conn, ctx.account.id, ctx.user.id, now).await?;
    let Some(since) = p.away_since else {
        return Ok(Json(
            json!({ "away_since": null, "held": [], "waiting_for_device": 0, "brief": null }),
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
    let brief: Option<String> = sqlx::query_scalar(
        "SELECT r.reply FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         JOIN users agent ON agent.id = w.agent_id JOIN users me ON me.id = $2 \
         WHERE w.account_id = $1 AND agent.owner_id = $2 AND agent.agent_slug = $3 \
         AND me.ai_enabled AND r.status = 'done' AND r.created_at >= $4 \
         ORDER BY r.created_at DESC LIMIT 1",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(DAILY_BRIEF)
    .bind(since)
    .fetch_optional(&mut *conn)
    .await?
    .flatten();
    Ok(Json(json!({
        "away_since": time::json(since, ctx.zone),
        "held": held,
        "waiting_for_device": waiting,
        "brief": brief.as_deref().and_then(brief_line),
    })))
}

/// The standing agent whose runs write the card's summary line.
const DAILY_BRIEF: &str = "daily-brief";

/// The first non-blank line of a Daily brief reply, at most 200 characters.
fn brief_line(reply: &str) -> Option<String> {
    reply
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(200).collect())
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
