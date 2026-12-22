//! `/push`: the web push subscription of the device a session belongs to
//! (`crate::push`). Only the app itself has one, never an API token.
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use crate::auth::{Controller, Ctx, Rule, token_digest};
use crate::outbound::Unusable;
use crate::params::Params;
use crate::{ApiError, AppState, encryption, push, time};

pub struct PushController;

impl Controller for PushController {
    const PATH: &'static str = "push";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type PushCtx = Ctx<PushController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/push/key", get(key))
        .route("/push/subscription", put(subscribe).delete(unsubscribe))
}

const ENDPOINT_LIMIT: usize = 2048;

fn unprocessable(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

fn only_the_app(ctx: &PushCtx) -> Result<(), ApiError> {
    if ctx.session.app() {
        Ok(())
    } else {
        Err(ApiError::forbidden("only the app receives notifications"))
    }
}

/// `GET /push/key`: the key a device subscribes with, null when the server
/// has push off.
async fn key(ctx: PushCtx) -> Result<Json<Value>, ApiError> {
    only_the_app(&ctx)?;
    let key = push::configured().map(push::Vapid::public_key);
    Ok(Json(json!({ "public_key": key })))
}

/// `PUT /push/subscription`, with a browser's `PushSubscription` as JSON:
/// notifications of this workspace go to this device, in place of what its
/// session had before.
async fn subscribe(
    ctx: PushCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    only_the_app(&ctx)?;
    if push::configured().is_none() {
        return Err(unprocessable("this server does not send notifications"));
    }
    let endpoint = params.text("endpoint");
    if endpoint.len() > ENDPOINT_LIMIT {
        return Err(unprocessable("endpoint is too long"));
    }
    let bytes = |name: &str| {
        params
            .get("keys")
            .and_then(|keys| keys.get(name))
            .and_then(Value::as_str)
            .and_then(|text| URL_SAFE_NO_PAD.decode(text.trim_end_matches('=')).ok())
    };
    let device = bytes("p256dh")
        .filter(|key| push::device_key(key).is_some())
        .ok_or_else(|| unprocessable("keys.p256dh is not a P-256 public key"))?;
    let auth = bytes("auth")
        .filter(|auth| auth.len() == push::AUTH_LENGTH)
        .ok_or_else(|| unprocessable("keys.auth is not 16 bytes"))?;
    let checked = endpoint.clone();
    tokio::task::spawn_blocking(move || push::addresses(&checked))
        .await
        .map_err(|_| ApiError::internal())?
        .map_err(|refused| match refused {
            Unusable::Url(problem) => unprocessable(format!("endpoint {problem}")),
            Unusable::Host => unprocessable("endpoint has a host this server cannot send to"),
        })?;

    let digest = token_digest(&endpoint);
    let mut tx = state.pool.begin().await?;
    // The same browser under an older session.
    sqlx::query("DELETE FROM push_subscriptions WHERE endpoint_digest = $1 AND session_id <> $2")
        .bind(&digest)
        .bind(ctx.session.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO push_subscriptions (session_id, account_id, user_id, endpoint, \
         endpoint_digest, p256dh, auth, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) \
         ON CONFLICT (session_id) DO UPDATE SET account_id = EXCLUDED.account_id, \
         user_id = EXCLUDED.user_id, endpoint = EXCLUDED.endpoint, \
         endpoint_digest = EXCLUDED.endpoint_digest, p256dh = EXCLUDED.p256dh, \
         auth = EXCLUDED.auth",
    )
    .bind(ctx.session.id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(encryption::encrypt(&endpoint)?)
    .bind(&digest)
    .bind(URL_SAFE_NO_PAD.encode(device))
    .bind(encryption::encrypt(&URL_SAFE_NO_PAD.encode(auth))?)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /push/subscription`: this device gets no more notifications.
/// Answers the same when it had no subscription.
async fn unsubscribe(ctx: PushCtx, State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    only_the_app(&ctx)?;
    sqlx::query("DELETE FROM push_subscriptions WHERE session_id = $1")
        .bind(ctx.session.id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
