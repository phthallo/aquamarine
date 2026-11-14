//! `/settings/devices` (`Api::V1::Settings::DevicesController`): every
//! session of the signed-in identity. A new token is in the create answer
//! only.
use std::collections::HashMap;
use std::net::SocketAddr;

use aquamarine_core::api::keys::HeldKey;
use aquamarine_core::api::settings::{NewSession, Session};
use axum::extract::{ConnectInfo, FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono_tz::Tz;
use serde_json::Value;
use sqlx::Row;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use crate::auth::{ALL_SCOPES, Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time, token};

pub struct DevicesController;

impl Controller for DevicesController {
    const PATH: &'static str = "settings/devices";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/devices", get(index).post(create))
        .route("/settings/devices/{id}", delete(destroy))
}

const COLUMNS: &str = "id, kind, name, user_agent, ip_address, last_used_at, last_used_ip, \
                       created_at, expires_at, scopes, extension_id, public_key, \
                       token_certificate, token_signer_id, secret_digest";
const TOKEN_LENGTH: usize = 36;

/// `Current.user_agent` and `Current.ip_address`, which a new session keeps.
pub struct RequestDetails {
    user_agent: Option<String>,
    ip_address: Option<String>,
}

impl FromRequestParts<AppState> for RequestDetails {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &AppState) -> Result<Self, ApiError> {
        Ok(Self {
            user_agent: parts
                .headers
                .get("user-agent")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
            ip_address: parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|ConnectInfo(addr)| addr.ip().to_string()),
        })
    }
}

/// `serialize(session)`; `collection_keys` are its keys in this workspace.
fn serialize(
    row: &PgRow,
    current: Uuid,
    keys: &mut HashMap<Uuid, Vec<HeldKey>>,
    zone: Tz,
) -> Result<Session, sqlx::Error> {
    let id: Uuid = row.try_get("id")?;
    let at = |column: &str| -> Result<Option<String>, sqlx::Error> {
        Ok(row
            .try_get::<Option<chrono::NaiveDateTime>, _>(column)?
            .map(|t| time::json(t, zone)))
    };
    Ok(Session {
        id: id.to_string(),
        kind: row.try_get("kind")?,
        name: row.try_get("name")?,
        user_agent: row.try_get("user_agent")?,
        ip_address: row.try_get("ip_address")?,
        last_used_at: at("last_used_at")?,
        last_used_ip: row.try_get("last_used_ip")?,
        created_at: time::json(row.try_get("created_at")?, zone),
        expires_at: at("expires_at")?,
        scopes: row.try_get("scopes")?,
        extension_id: row.try_get("extension_id")?,
        public_key: row.try_get("public_key")?,
        token_certificate: row.try_get("token_certificate")?,
        token_signer_id: row
            .try_get::<Option<Uuid>, _>("token_signer_id")?
            .map(|id| id.to_string()),
        current: id == current,
        carries_keys: row
            .try_get::<Option<String>, _>("secret_digest")?
            .is_some_and(|d| !params::blank(&d)),
        collection_keys: keys.remove(&id).unwrap_or_default(),
    })
}

async fn index(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Session>>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM sessions WHERE identity_id = $1 ORDER BY created_at DESC"
    ))
    .bind(ctx.session.identity_id)
    .fetch_all(&state.pool)
    .await?;
    let ids = rows
        .iter()
        .map(|row| row.try_get("id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let mut keys: HashMap<Uuid, Vec<HeldKey>> = HashMap::new();
    let key_rows = sqlx::query(
        "SELECT session_id, extension_id, collection, key_version FROM collection_keys \
         WHERE session_id = ANY($1) AND account_id = $2",
    )
    .bind(&ids)
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    for row in key_rows {
        keys.entry(row.try_get("session_id")?)
            .or_default()
            .push(HeldKey {
                extension_id: row.try_get("extension_id")?,
                collection: row.try_get("collection")?,
                key_version: u32::try_from(row.try_get::<i32, _>("key_version")?).unwrap_or(0),
            });
    }
    let sessions = rows
        .iter()
        .map(|row| serialize(row, ctx.session.id, &mut keys, ctx.zone))
        .collect::<Result<_, _>>()?;
    Ok(Json(sessions))
}

/// `Array(params[:scopes]).map(&:to_s)`.
fn scope_list(value: &Value) -> Vec<String> {
    match value {
        Value::Null => Vec::new(),
        Value::Array(items) => items
            .iter()
            .filter(|v| !v.is_null())
            .map(params::to_s)
            .collect(),
        other => vec![params::to_s(other)],
    }
}

async fn create(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
    details: RequestDetails,
    params: Params,
) -> Result<(StatusCode, Json<NewSession>), ApiError> {
    let session = &ctx.session;
    let scopes = match params.get("scopes") {
        Some(value) => Some(scope_list(value)),
        None => session.scopes().map(<[String]>::to_vec),
    };
    if let Some(scopes) = &scopes
        && !scopes.iter().all(|s| session.allows(s))
    {
        let missing: Vec<&str> = scopes
            .iter()
            .filter(|s| !session.allows(s))
            .map(String::as_str)
            .collect();
        return Err(ApiError::forbidden(format!(
            "this token cannot grant {}",
            missing.join(" ")
        )));
    }
    let kind = if params.text("kind") == "extension" {
        "extension"
    } else {
        "device"
    };
    let extension_id = params
        .get("extension_id")
        .filter(|v| params::present(v))
        .and_then(params::string);
    if let Some(extension_id) = &extension_id
        && !(session.allows("read:extensions") && session.allows("write:extensions"))
        && session.extension_id() != Some(extension_id.as_str())
    {
        return Err(ApiError::forbidden(format!(
            "this token cannot grant access to {extension_id}'s records"
        )));
    }
    let account = match scopes {
        None => session.account_id(),
        Some(_) => Some(ctx.account.id),
    };
    if params.has("key_token") {
        return create_key_token(&ctx, &state).await;
    }
    if let Some(scopes) = &scopes
        && !scopes.iter().all(|s| ALL_SCOPES.contains(&s.as_str()))
    {
        return Err(params::invalid(&[format!(
            "Scopes must be from {}",
            ALL_SCOPES.join(", ")
        )]));
    }
    let name = params
        .get("name")
        .filter(|v| params::present(v))
        .and_then(params::string)
        .unwrap_or_else(|| "Device".into());
    let token = token::secure_token(TOKEN_LENGTH)?;
    let now = time::now();
    let row = sqlx::query(&format!(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         extension_id, account_id, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING {COLUMNS}"
    ))
    .bind(session.identity_id)
    .bind(&token)
    .bind(kind)
    .bind(&name)
    .bind(&details.user_agent)
    .bind(&details.ip_address)
    .bind(&scopes)
    .bind(&extension_id)
    .bind(account)
    .bind(now)
    .fetch_one(&state.pool)
    .await?;
    let device = serialize(&row, session.id, &mut HashMap::new(), ctx.zone)?;
    Ok((
        StatusCode::CREATED,
        Json(NewSession {
            session: device,
            token: Some(token),
        }),
    ))
}

/// `create_key_token`'s refusals. Making the token stores wrapped
/// collection keys and checks a certificate against the account key, which
/// come with the identity key routes.
async fn create_key_token(
    ctx: &Ctx<DevicesController>,
    state: &AppState,
) -> Result<(StatusCode, Json<NewSession>), ApiError> {
    if !ctx.session.full() {
        return Err(ApiError::forbidden(
            "only the app's own sessions can make a token that carries keys",
        ));
    }
    let full_grant: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM identity_key_grants WHERE session_id = $2 \
         AND wrapped_signing_key IS NOT NULL AND identity_key_id = \
         (SELECT id FROM identity_keys WHERE identity_id = $1 AND retired_at IS NULL ORDER BY id LIMIT 1))",
    )
    .bind(ctx.session.identity_id)
    .bind(ctx.session.id)
    .fetch_one(&state.pool)
    .await?;
    if !full_grant {
        return Err(ApiError::forbidden(
            "only a desktop device that holds the whole account key can make a token that carries keys",
        ));
    }
    Err(ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "this server cannot make a token that carries keys yet",
    ))
}

/// The session making the request signs out through `DELETE /session`.
async fn destroy(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let found: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE identity_id = $1 AND id = $2 FOR UPDATE")
            .bind(ctx.session.identity_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let id = found.ok_or_else(ApiError::not_found)?;
    if id == ctx.session.id {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "This device is the one you are using. Sign out instead.",
        ));
    }
    // collection_keys and identity_key_grants go with it (ON DELETE CASCADE).
    sqlx::query("DELETE FROM sessions WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
