//! `/ai/settings` (`Api::V1::Ai::SettingsController`): whether the user
//! turned AI on, and their providers, MCP servers and web search.
use aquamarine_core::api::ai::{AiSettings, McpServer, McpTool, TestResult, WorkflowUsage};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::decision::Saved;
use super::{decrypt, internal, old_instructions, providers, require_ai_enabled, web_search};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::routes::workflow_starts;
use crate::{ApiError, AppState, time};

pub struct SettingsController;

impl Controller for SettingsController {
    const PATH: &'static str = "ai/settings";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/settings", get(show).patch(update).put(update))
        .route("/ai/decision/test", post(test_decision))
}

/// `POST /ai/decision/test`: one question to the saved decision model.
/// Answers `ok`, 422 with what failed, or 404 when none is saved.
async fn test_decision(
    ctx: Ctx<SettingsController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let decision = {
        let mut conn = state.pool.acquire().await?;
        Saved::load(&mut conn, ctx.user.id).await?.model_to_ask()
    };
    let Some(decision) = decision else {
        return Ok(StatusCode::NOT_FOUND.into_response());
    };
    let result = tokio::task::spawn_blocking(move || decision.check())
        .await
        .map_err(|_| internal("the decision model test panicked"))?;
    let (status, ok, error) = match result {
        Ok(()) => (StatusCode::OK, true, None),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            false,
            Some(format!("The decision model gave {error}.")),
        ),
    };
    Ok((
        status,
        Json(TestResult {
            ok,
            reply: None,
            count: None,
            error,
        }),
    )
        .into_response())
}

async fn payload(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    ai_enabled: bool,
    zone: Tz,
) -> Result<AiSettings, ApiError> {
    let providers = providers::all(conn, user, zone).await?;
    let decision = Saved::load(conn, user).await?;
    Ok(AiSettings {
        ai_enabled,
        // `ai_ready?`: a provider is selected or, failing that, the first.
        ready: ai_enabled && !providers.is_empty(),
        providers,
        servers: servers(conn, user, zone).await?,
        web_search: web_search::find(conn, user).await?.map(|s| s.json()),
        ai_instructions: saved_instructions(conn, user).await?.unwrap_or_default(),
        ai_instructions_default: DEFAULT_INSTRUCTIONS.to_string(),
        ai_about_me: about_me(conn, user).await?,
        decision_format: decision.format().to_string(),
        decision_base_url: decision.base_url().map(str::to_string),
        decision_model: decision.model().map(str::to_string),
        decision_key_set: decision.key_set(),
        workflow_triggers: workflow_starts::TRIGGERS
            .iter()
            .map(|kind| (*kind).to_string())
            .collect(),
        workflow_blocks: workflow_starts::blocks(conn, account).await?,
        workflow_usage_today: {
            let (runs, tokens, unreported) =
                crate::routes::workflows::used_today(conn, account, user, time::now(), zone)
                    .await?;
            WorkflowUsage {
                runs,
                tokens,
                unreported,
            }
        },
    })
}

pub(super) async fn saved_instructions(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT ai_instructions FROM users WHERE id = $1")
        .bind(user)
        .fetch_one(&mut *conn)
        .await
}

/// The instructions the user saved, or the default ones when they saved
/// none or cleared the field.
pub(super) async fn instructions(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<String, sqlx::Error> {
    Ok(saved_instructions(conn, user)
        .await?
        .filter(|text| !params::blank(text))
        .unwrap_or_else(|| DEFAULT_INSTRUCTIONS.to_string()))
}

/// What the user wrote about themselves, or "".
pub(super) async fn about_me(conn: &mut PgConnection, user: Uuid) -> Result<String, sqlx::Error> {
    let saved: Option<String> = sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1")
        .bind(user)
        .fetch_one(&mut *conn)
        .await?;
    Ok(saved.unwrap_or_default())
}

pub(super) const DEFAULT_INSTRUCTIONS: &str = include_str!("default_instructions.txt");
const INSTRUCTIONS_LIMIT: usize = 10_000;
pub(crate) const ABOUT_ME_LIMIT: usize = 2_000;

async fn show(
    ctx: Ctx<SettingsController>,
    State(state): State<AppState>,
) -> Result<Json<AiSettings>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        payload(
            &mut conn,
            ctx.user.id,
            ctx.account.id,
            ctx.user.ai_enabled,
            ctx.zone,
        )
        .await?,
    ))
}

/// `PATCH` and `PUT /ai/settings`: `ai_enabled`, `ai_instructions`,
/// `ai_about_me`, and the decision model's fields (see `Saved::update`).
async fn update(
    ctx: Ctx<SettingsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<AiSettings>, ApiError> {
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        #[serde(deserialize_with = "super::scalar")]
        ai_instructions: Option<Value>,
        #[serde(deserialize_with = "super::scalar")]
        ai_about_me: Option<Value>,
        #[serde(deserialize_with = "super::scalar")]
        ai_enabled: Option<Value>,
    }
    let sent: Sent = params.parse()?;
    let instructions = sent.ai_instructions.as_ref().and_then(params::string);
    if instructions
        .as_ref()
        .is_some_and(|text| text.chars().count() > INSTRUCTIONS_LIMIT)
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("Ai instructions is too long (maximum is {INSTRUCTIONS_LIMIT} characters)"),
        ));
    }
    let about_me = sent.ai_about_me.as_ref().and_then(params::string);
    if about_me
        .as_ref()
        .is_some_and(|text| text.chars().count() > ABOUT_ME_LIMIT)
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("About me is too long (maximum is {ABOUT_ME_LIMIT} characters)"),
        ));
    }
    let mut conn = state.pool.acquire().await?;
    Saved::load(&mut conn, ctx.user.id)
        .await?
        .update(&mut conn, ctx.user.id, &params)
        .await?;
    if let Some(text) = instructions {
        old_instructions::save(&mut conn, ctx.user.id, &text).await?;
    }
    if let Some(text) = about_me {
        sqlx::query("UPDATE users SET ai_about_me = $2, updated_at = $3 WHERE id = $1")
            .bind(ctx.user.id)
            .bind(text)
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
    }
    let mut enabled = ctx.user.ai_enabled;
    // A null or "" casts to nil, which the NOT NULL column refuses with a
    // 500 in Rails; here it changes nothing.
    if let Some(value) = sent.ai_enabled.as_ref().and_then(params::boolean)
        && value != enabled
    {
        let mut tx = sqlx::Connection::begin(&mut *conn).await?;
        sqlx::query("UPDATE users SET ai_enabled = $2, updated_at = $3 WHERE id = $1")
            .bind(ctx.user.id)
            .bind(value)
            .bind(time::now())
            .execute(&mut *tx)
            .await?;
        if !value {
            crate::routes::workflow_keys::delete_of_user(&mut tx, ctx.user.id).await?;
        }
        tx.commit().await?;
        enabled = value;
    }
    Ok(Json(
        payload(&mut conn, ctx.user.id, ctx.account.id, enabled, ctx.zone).await?,
    ))
}

/// `RemoteMcpServer#as_json` for each of the user's servers, oldest first.
pub(super) async fn servers(
    conn: &mut PgConnection,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<McpServer>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {SERVER_COLUMNS} FROM remote_mcp_servers WHERE user_id = $1 ORDER BY created_at, id"
    ))
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter().map(|row| server(row, zone)).collect()
}

/// `RemoteMcpServer#as_json` for one server, read back after a write.
pub(super) async fn one_server(
    conn: &mut PgConnection,
    id: Uuid,
    zone: Tz,
) -> Result<McpServer, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {SERVER_COLUMNS} FROM remote_mcp_servers WHERE id = $1"
    ))
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    server(&row, zone)
}

const SERVER_COLUMNS: &str = "id, name, url, preset, enabled, auth_kind, header_name, header_value, \
                              oauth_client_id, oauth_client_secret, oauth_tokens, tools, \
                              allowed_tools, tools_refreshed_at, last_error, created_at";

fn server(row: &sqlx::postgres::PgRow, zone: Tz) -> Result<McpServer, ApiError> {
    let present = |value: Option<String>| value.is_some_and(|v| !params::blank(&v));
    let enabled: bool = row.try_get("enabled")?;
    let auth_kind: String = row.try_get("auth_kind")?;
    let last_error: Option<String> = row.try_get("last_error")?;
    let authorized = auth_kind != "oauth" || {
        let tokens = decrypt(row.try_get("oauth_tokens")?)?;
        tokens
            .filter(|t| !params::blank(t))
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|t| t.get("access_token").cloned())
            .is_some_and(|t| params::present(&t))
    };
    let status = if !enabled {
        "disabled"
    } else if !authorized {
        "needs_sign_in"
    } else if last_error.as_deref().is_some_and(|e| !params::blank(e)) {
        "error"
    } else {
        "ready"
    };
    let allowed: Value = row.try_get("allowed_tools")?;
    let allowed = allowed.as_array().cloned().unwrap_or_default();
    let tools: Value = row.try_get("tools")?;
    let tools = tools
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .map(|tool| {
            let name = tool.get("name").cloned().unwrap_or(Value::Null);
            McpTool {
                name: name.as_str().unwrap_or_default().to_string(),
                description: tool
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                read_only: tool.get("read_only").and_then(Value::as_bool),
                allowed: allowed.contains(&name),
            }
        })
        .collect();
    Ok(McpServer {
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        name: row.try_get("name")?,
        url: row.try_get("url")?,
        preset: row.try_get("preset")?,
        enabled,
        auth_kind,
        header_name: row.try_get("header_name")?,
        header_set: present(decrypt(row.try_get("header_value")?)?),
        oauth_client_id: row.try_get("oauth_client_id")?,
        oauth_client_secret_set: present(decrypt(row.try_get("oauth_client_secret")?)?),
        status: status.into(),
        last_error,
        tools,
        tools_refreshed_at: row
            .try_get::<Option<chrono::NaiveDateTime>, _>("tools_refreshed_at")?
            .map(|t| time::json(t, zone)),
        created_at: time::json(row.try_get("created_at")?, zone),
    })
}
