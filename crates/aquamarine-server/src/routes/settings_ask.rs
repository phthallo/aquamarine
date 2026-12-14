//! `GET /settings/ask` (`Api::V1::Settings::AsksController`): whether the
//! signed-in member can ask on the Search page, and which of their own
//! models answers. The pick is the member preference `ask_model`.
use aquamarine_core::api::settings::{AskModel, AskSettings};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};

use crate::auth::{Controller, Ctx, Rule};
use crate::routes::ai::ask::answering;
use crate::{ApiError, AppState};

pub struct AsksController;

impl Controller for AsksController {
    const PATH: &'static str = "settings/asks";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new().route("/settings/ask", get(show))
}

async fn show(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
) -> Result<Json<AskSettings>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let answering = answering(&mut conn, &ctx).await?.map(|p| AskModel {
        id: p.id.to_string(),
        name: p.name().to_string(),
        model: p.model().to_string(),
    });
    Ok(Json(AskSettings {
        ai_enabled: ctx.user.ai_enabled,
        answering,
    }))
}
