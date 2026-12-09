//! `/settings/runners`: the member's self-hosted runners in the open
//! workspace. A runner's token is a session of kind `runner`, bound to the
//! workspace and holding no scopes; it reaches only the routes whose
//! controllers set `RUNNER_READ` or `RUNNER_WRITE`. It registers its own
//! device key with `PUT /collection_keys/device`, and a whole-key desktop
//! approves it with `POST /identity_key/grants`, the decrypting half only.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use super::keys;
use super::settings_devices::RequestDetails;
use crate::auth::{Controller, Ctx, RUNNER, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time, token};

pub struct RunnersController;

impl Controller for RunnersController {
    const PATH: &'static str = "settings/runners";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/runners", get(index).post(create))
        .route("/settings/runners/{id}", delete(destroy))
}

const TOKEN_LENGTH: usize = 36;
const NAME_LIMIT: usize = 100;
const COLUMNS: &str = "s.id, s.name, s.public_key, s.created_at, s.last_used_at, s.capabilities";

/// `{ id, name, registered, approved, created_at, last_used_at,
/// runs_workflows }`. `approved`: the current account key is granted to it.
fn runner_json(row: &PgRow, zone: chrono_tz::Tz) -> Result<Value, sqlx::Error> {
    let at = |column: &str| -> Result<Option<String>, sqlx::Error> {
        Ok(row
            .try_get::<Option<chrono::NaiveDateTime>, _>(column)?
            .map(|t| time::json(t, zone)))
    };
    let capabilities: Option<Value> = row.try_get("capabilities")?;
    Ok(json!({
        "id": row.try_get::<Uuid, _>("id")?.to_string(),
        "name": row.try_get::<Option<String>, _>("name")?,
        "registered": row.try_get::<Option<String>, _>("public_key")?.is_some_and(|k| !params::blank(&k)),
        "approved": row.try_get::<bool, _>("approved")?,
        "created_at": time::json(row.try_get("created_at")?, zone),
        "last_used_at": at("last_used_at")?,
        "runs_workflows": capabilities
            .as_ref()
            .and_then(|c| c.get("runs_workflows"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }))
}

fn select(condition: &str) -> String {
    format!(
        "SELECT {COLUMNS}, EXISTS (SELECT 1 FROM identity_key_grants g JOIN identity_keys k \
         ON k.id = g.identity_key_id AND k.retired_at IS NULL WHERE g.session_id = s.id) AS approved \
         FROM sessions s WHERE s.identity_id = $1 AND s.account_id = $2 AND s.kind = '{RUNNER}' \
         {condition}"
    )
}

/// Only the member's own app sessions manage runners, not a scoped token,
/// a key token, an extension's token or a runner.
fn require_app<C>(ctx: &Ctx<C>) -> Result<(), ApiError> {
    let session = &ctx.session;
    if session.full()
        && !session.key_token()
        && session.kind() != "extension"
        && session.extension_id().is_none()
    {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "only the app's own sessions can manage runners",
        ))
    }
}

/// `GET /settings/runners`, oldest first.
async fn index(
    ctx: Ctx<RunnersController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    require_app(&ctx)?;
    let rows = sqlx::query(&select("ORDER BY s.created_at, s.id"))
        .bind(ctx.session.identity_id)
        .bind(ctx.account.id)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(
        rows.iter()
            .map(|row| runner_json(row, ctx.zone))
            .collect::<Result<_, _>>()?,
    ))
}

/// `POST /settings/runners` `{ name }`: answers `{ runner, token }` with
/// 201; the token is in this answer only. Made from a desktop that holds
/// the whole account key, which is also the device that approves it.
async fn create(
    ctx: Ctx<RunnersController>,
    State(state): State<AppState>,
    details: RequestDetails,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    require_app(&ctx)?;
    let mut tx = state.pool.begin().await?;
    let whole = match keys::current_key(&mut tx, ctx.session.identity_id).await? {
        Some(key) => keys::full_grant(&mut tx, key.id, ctx.session.id).await?,
        None => false,
    };
    if !whole {
        return Err(ApiError::forbidden(
            "only a desktop device that holds the whole account key can add a runner",
        ));
    }
    let name = params::strip(&params.text("name")).to_string();
    let mut errors = Vec::new();
    if name.is_empty() {
        errors.push("Name can't be blank".to_string());
    } else if name.chars().count() > NAME_LIMIT {
        errors.push(format!(
            "Name is too long (maximum is {NAME_LIMIT} characters)"
        ));
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let token = token::secure_token(TOKEN_LENGTH)?;
    let now = time::now();
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         account_id, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, '{}', $7, $8, $8) RETURNING id",
    )
    .bind(ctx.session.identity_id)
    .bind(crate::auth::token_digest(&token))
    .bind(RUNNER)
    .bind(&name)
    .bind(&details.user_agent)
    .bind(&details.ip_address)
    .bind(ctx.account.id)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    let row = sqlx::query(&select("AND s.id = $3"))
        .bind(ctx.session.identity_id)
        .bind(ctx.account.id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let runner = runner_json(&row, ctx.zone)?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "runner": runner, "token": token })),
    ))
}

/// `DELETE /settings/runners/:id`: signs out a runner that was never
/// approved. One that holds a grant of the account key may keep the keys it
/// opened, so it is refused with 409: the app revokes it with
/// `PUT /identity_key/rotate` and `revoke_session_ids`, as for any approved
/// device, which moves the collections to new keys and deletes the session.
async fn destroy(
    ctx: Ctx<RunnersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    require_app(&ctx)?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let deleted = sqlx::query(&format!(
        "DELETE FROM sessions s WHERE s.identity_id = $1 AND s.account_id = $2 \
         AND s.kind = '{RUNNER}' AND s.id = $3 \
         AND NOT EXISTS (SELECT 1 FROM identity_key_grants g WHERE g.session_id = s.id)"
    ))
    .bind(ctx.session.identity_id)
    .bind(ctx.account.id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if deleted.rows_affected() == 0 {
        let exists: bool = sqlx::query_scalar(&format!(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE identity_id = $1 AND account_id = $2 \
             AND kind = '{RUNNER}' AND id = $3)"
        ))
        .bind(ctx.session.identity_id)
        .bind(ctx.account.id)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        return Err(if exists {
            ApiError::new(StatusCode::CONFLICT, HOLDS_KEY)
        } else {
            ApiError::not_found()
        });
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

const HOLDS_KEY: &str = "This runner holds your account key. Remove it by replacing the account key, which also moves your encrypted data to new keys.";
