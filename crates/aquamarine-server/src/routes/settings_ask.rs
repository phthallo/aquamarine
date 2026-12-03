//! `/settings/ask` (`Api::V1::Settings::AsksController`): whether Ask is
//! on, its model, and the API key, which never leaves the server; answers
//! show only its last four characters.
use aquamarine_core::api::settings::AskSettings;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, encryption, preferences, time};

pub struct AsksController;

impl Controller for AsksController {
    const PATH: &'static str = "settings/asks";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new().route("/settings/ask", get(show).patch(update).put(update))
}

/// The decrypted `accounts.ai_api_key`.
async fn api_key(conn: &mut PgConnection, account: Uuid) -> Result<Option<String>, ApiError> {
    let stored: Option<String> =
        sqlx::query_scalar("SELECT ai_api_key FROM accounts WHERE id = $1")
            .bind(account)
            .fetch_one(&mut *conn)
            .await?;
    Ok(stored.map(|s| encryption::decrypt(&s)).transpose()?)
}

fn payload(preferences: &Value, key: Option<&str>) -> AskSettings {
    let key = key.filter(|k| !params::blank(k));
    AskSettings {
        ai_enabled: preferences::get(preferences, "ai_enabled") == Value::Bool(true),
        ai_model: Some(preferences::text(&preferences::get(
            preferences,
            "ai_model",
        ))),
        key_set: key.is_some(),
        key_hint: key.map(|k| {
            let chars: Vec<char> = k.chars().collect();
            let last: String = chars[chars.len().saturating_sub(4)..].iter().collect();
            format!("…{last}")
        }),
    }
}

async fn show(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
) -> Result<Json<AskSettings>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let key = api_key(&mut conn, ctx.account.id).await?;
    Ok(Json(payload(&ctx.account.preferences, key.as_deref())))
}

/// `PATCH` and `PUT /settings/ask`: `ai_enabled`, `ai_model` and
/// `ai_api_key`; a blank key leaves the saved one, `clear_key` removes it.
async fn update(
    ctx: Ctx<AsksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<AskSettings>, ApiError> {
    let mut tx = state.pool.begin().await?;
    super::require_manager(&mut tx, &ctx).await?;
    let before = api_key(&mut tx, ctx.account.id).await?;
    let mut key = before.clone();
    if let Some(value) = params.scalar("ai_api_key")
        && params::present(value)
    {
        key = params::string(value);
    }
    if params.get("clear_key").and_then(params::boolean) == Some(true) {
        key = None;
    }
    let (workspace, _) = preferences::split(&ctx.account.preferences);
    let mut stored = match &workspace {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    };
    if let Some(value) = params.scalar("ai_enabled") {
        stored.insert(
            "ai_enabled".into(),
            Value::Bool(preferences::boolean(value)),
        );
    }
    if let Some(value) = params.scalar("ai_model") {
        stored.insert("ai_model".into(), Value::String(preferences::text(value)));
    }
    let stored = Value::Object(stored);
    let model = preferences::text(&preferences::get(&stored, "ai_model"));
    let mut errors = Vec::new();
    if model.is_empty()
        || !model
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    {
        errors.push("Ai model is invalid".to_string());
    }
    if model.chars().count() > 80 {
        errors.push("Ai model is too long (maximum is 80 characters)".to_string());
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let key_changed = key != before;
    if stored != workspace || key_changed {
        let encrypted = match &key {
            Some(key) if key_changed => Some(encryption::encrypt(key)?),
            _ => None,
        };
        sqlx::query(
            "UPDATE accounts SET preferences = $2, \
             ai_api_key = CASE WHEN $3 THEN $4 ELSE ai_api_key END, updated_at = $5 WHERE id = $1",
        )
        .bind(ctx.account.id)
        .bind(&stored)
        .bind(key_changed)
        .bind(encrypted)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(payload(&stored, key.as_deref())))
}
