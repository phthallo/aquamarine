//! `GET /presence`: the member's own presence ([`crate::presence`]). The
//! app reports use with `GET /changes?active=1`, so presence costs no
//! request of its own.
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::auth::{Controller, Ctx, Rule};
use crate::{ApiError, AppState, presence, time};

pub struct PresenceController;

impl Controller for PresenceController {
    const PATH: &'static str = "presence";
    const READ: Rule = Rule::All(&["read:workspace"]);
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/presence", get(show))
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
