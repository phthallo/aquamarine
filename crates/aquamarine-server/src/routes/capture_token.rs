//! `POST /settings/capture_token`: the token that the phone's capture box
//! sends entries with while the app is closed. It is a session of kind
//! `capture`, bound to the workspace and holding no scopes; it reaches only
//! the routes whose controllers set `CAPTURE_WRITE`. It ends with the app's
//! session that made it.
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{Value, json};

use super::members::lock_account;
use super::settings_devices::RequestDetails;
use crate::auth::{CAPTURE, Controller, Ctx, Rule};
use crate::{ApiError, AppState, time, token};

pub struct CaptureTokenController;

impl Controller for CaptureTokenController {
    const PATH: &'static str = "settings/capture_token";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/settings/capture_token", post(create))
}

const TOKEN_LENGTH: usize = 36;

/// Answers `{ token }` with 201, in this answer only. A session has one
/// token for each workspace, so this replaces the one it made before.
async fn create(
    ctx: Ctx<CaptureTokenController>,
    State(state): State<AppState>,
    details: RequestDetails,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if !ctx.session.app() {
        return Err(ApiError::forbidden(
            "only the app's own sessions can make a capture token",
        ));
    }
    let token = token::secure_token(TOKEN_LENGTH)?;
    let mut tx = state.pool.begin().await?;
    // Removing a member deletes their tokens under this lock, so one can't be
    // added after that.
    lock_account(&mut tx, ctx.account.id).await?;
    let member: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM memberships WHERE account_id = $1 AND user_id = $2)",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_one(&mut *tx)
    .await?;
    if !member {
        return Err(ApiError::not_found());
    }
    sqlx::query(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         account_id, parent_session_id, expires_at, created_at, updated_at) \
         VALUES ($1, $2, $3, 'Capture', $4, $5, '{}', $6, $7, $8, $9, $9) \
         ON CONFLICT (parent_session_id, account_id) DO UPDATE SET token = EXCLUDED.token, \
         user_agent = EXCLUDED.user_agent, ip_address = EXCLUDED.ip_address, \
         expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at",
    )
    .bind(ctx.session.identity_id)
    .bind(crate::auth::token_digest(&token))
    .bind(CAPTURE)
    .bind(&details.user_agent)
    .bind(&details.ip_address)
    .bind(ctx.account.id)
    .bind(ctx.session.id)
    .bind(ctx.session.ends_at())
    .bind(time::now())
    .execute(&mut *tx)
    .await
    .map_err(|error| match error.as_database_error() {
        // The app signed out meanwhile.
        Some(e) if e.is_foreign_key_violation() => ApiError::unauthenticated(),
        _ => error.into(),
    })?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "token": token }))))
}
