//! `/settings/connections` (`Api::V1::Settings::ConnectionsController`)
//! and the provider registry (`Integrations`). OAuth has to run in the
//! browser, so `create` answers a start URL; `routes::integrations` runs
//! the flow, and the browser's callback stores the connection.
use std::sync::OnceLock;
use std::time::Duration;

use aquamarine_core::api::settings::{Connection, ConnectionSetting, ConnectionState, Redirect};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{NaiveDateTime, Utc};
use chrono_tz::Tz;
use hmac::{Hmac, Mac};
use serde_json::{Map, Value, json};
use sha2::Sha256;
use sqlx::Row;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use super::ai::{left_off, sources};
use crate::auth::{self, Controller, Ctx, Rule};
use crate::integrations::google;
use crate::params::{self, Params};
use crate::{ApiError, AppState, encryption, time, verifier};

pub struct ConnectionsController;

impl Controller for ConnectionsController {
    const PATH: &'static str = "settings/connections";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/connections", get(index).post(create))
        .route(
            "/settings/connections/{provider}",
            patch(update).put(update).delete(destroy),
        )
        .route("/settings/connections/{provider}/sync", post(sync))
        .route("/settings/connections/{provider}/jobs", post(jobs_chosen))
}

pub(crate) enum Kind {
    Text(&'static str),
    Boolean(bool),
}

pub(crate) struct Setting {
    key: &'static str,
    label: &'static str,
    kind: Kind,
}

/// One entry of `Integrations::DESCRIPTIONS`.
pub(crate) struct Provider {
    pub key: &'static str,
    pub name: &'static str,
    summary: &'static str,
    settings: &'static [Setting],
}

/// `Integrations::PROVIDERS`, in its order.
pub(crate) const PROVIDERS: &[Provider] = &[
    Provider {
        key: "slack",
        name: "Slack",
        summary: "React to a message to send it to your inbox. Post today's plan to a channel.",
        settings: &[
            Setting {
                key: "emoji",
                label: "Capture emoji",
                kind: Kind::Text("white_check_mark"),
            },
            Setting {
                key: "plan_channel",
                label: "Channel for the daily plan",
                kind: Kind::Text(""),
            },
            Setting {
                key: "reply_on_done",
                label: "Reply in the thread when a captured task is done",
                kind: Kind::Boolean(true),
            },
        ],
    },
    Provider {
        key: "google_calendar",
        name: "Google Calendar",
        summary: "Events show in your calendar. Scheduled tasks become events.",
        settings: &[
            Setting {
                key: "push_tasks",
                label: "Add scheduled tasks to the calendar",
                kind: Kind::Boolean(true),
            },
            Setting {
                key: "push_events",
                label: "Send calendar events to Google",
                kind: Kind::Boolean(false),
            },
            Setting {
                key: "calendar_id",
                label: "Calendar",
                kind: Kind::Text("primary"),
            },
        ],
    },
    Provider {
        key: "todoist",
        name: "Todoist",
        summary: "Tasks and projects sync both ways.",
        settings: &[Setting {
            key: "push_tasks",
            label: "Send new Aquamarine tasks to Todoist",
            kind: Kind::Boolean(true),
        }],
    },
];

pub(crate) fn provider(key: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|p| p.key == key)
}

/// `Aquamarine.provider(name)`: the OAuth client from
/// `AQUAMARINE_<NAME>_CLIENT_ID` and `_CLIENT_SECRET`, both present, and an
/// optional `_SIGNING_SECRET`. No `Debug`, so it cannot end up in a log.
pub(crate) struct Credentials {
    pub client_id: String,
    pub client_secret: String,
    pub signing_secret: Option<String>,
}

pub(crate) fn credentials(provider: &str) -> Option<Credentials> {
    let prefix = format!("AQUAMARINE_{}", provider.to_uppercase());
    let get = |suffix: &str| {
        std::env::var(format!("{prefix}_{suffix}"))
            .ok()
            .filter(|v| !params::blank(v))
    };
    Some(Credentials {
        client_id: get("CLIENT_ID")?,
        client_secret: get("CLIENT_SECRET")?,
        signing_secret: get("SIGNING_SECRET"),
    })
}

/// `Integrations.setting`: the stored value, the default when it is
/// missing or null, booleans cast as ActiveModel casts them.
fn setting(stored: &Value, setting: &Setting) -> Value {
    let value = stored.get(setting.key).filter(|v| !v.is_null());
    match (&setting.kind, value) {
        (Kind::Text(default), None) => json!(default),
        (Kind::Boolean(default), None) => json!(default),
        (Kind::Text(_), Some(value)) => value.clone(),
        (Kind::Boolean(_), Some(value)) => json!(params::boolean(value)),
    }
}

/// `Connection#setting(key)`: a registered setting with its default and
/// cast, anything else as stored.
pub(crate) fn setting_of(provider: &str, stored: &Value, key: &str) -> Value {
    let known = self::provider(provider).and_then(|p| p.settings.iter().find(|s| s.key == key));
    match known {
        Some(known) => setting(stored, known),
        None => stored.get(key).cloned().unwrap_or(Value::Null),
    }
}

/// A connection's columns that the answer shows.
struct Stored {
    id: Uuid,
    status: String,
    settings: Value,
    last_synced_at: Option<NaiveDateTime>,
    last_error: Option<String>,
    /// The member who connected it, until they chose what it does.
    offers_jobs_to: Option<Uuid>,
}

const COLUMNS: &str = "id, provider, status, settings, last_synced_at, last_error, offers_jobs_to";

impl Stored {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            status: row.try_get("status")?,
            settings: row.try_get("settings")?,
            last_synced_at: row.try_get("last_synced_at")?,
            last_error: row.try_get("last_error")?,
            offers_jobs_to: row.try_get("offers_jobs_to")?,
        })
    }
}

/// The controller's `entry`.
fn entry(provider: &Provider, connection: Option<&Stored>, user: Uuid, zone: Tz) -> Connection {
    Connection {
        provider: provider.key.into(),
        name: provider.name.into(),
        summary: provider.summary.into(),
        configured: credentials(provider.key).is_some(),
        settings: provider
            .settings
            .iter()
            .map(|s| ConnectionSetting {
                key: s.key.into(),
                label: s.label.into(),
                kind: match s.kind {
                    Kind::Text(_) => "text".into(),
                    Kind::Boolean(_) => "boolean".into(),
                },
                default: match s.kind {
                    Kind::Text(default) => json!(default),
                    Kind::Boolean(default) => json!(default),
                },
            })
            .collect(),
        connection: connection.map(|c| ConnectionState {
            status: c.status.clone(),
            connected: c.status == "connected",
            team_name: c
                .settings
                .get("team_name")
                .filter(|v| !v.is_null())
                .map(params::to_s),
            last_synced_at: c.last_synced_at.map(|t| time::json(t, zone)),
            last_error: c.last_error.clone(),
            settings: provider
                .settings
                .iter()
                .map(|s| (s.key.to_string(), setting(&c.settings, s)))
                .collect(),
            offers_jobs: c.offers_jobs_to == Some(user),
        }),
    }
}

/// `set_connection`: the workspace's connection to `provider`, or 404.
async fn find(state: &AppState, account: Uuid, provider: &str) -> Result<Stored, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM connections WHERE account_id = $1 AND provider = $2"
    ))
    .bind(account)
    .bind(provider)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Stored::from(&row)?)
}

async fn index(
    ctx: Ctx<ConnectionsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Connection>>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM connections WHERE account_id = $1"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let mut stored = Vec::new();
    for row in &rows {
        stored.push((row.try_get::<String, _>("provider")?, Stored::from(row)?));
    }
    let entries = PROVIDERS
        .iter()
        .map(|p| {
            let connection = stored.iter().find(|(key, _)| key == p.key).map(|(_, c)| c);
            entry(p, connection, ctx.user.id, ctx.zone)
        })
        .collect();
    Ok(Json(entries))
}

/// `POST /settings/connections`: the URL the client opens in the browser.
async fn create(
    ctx: Ctx<ConnectionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Redirect>, ApiError> {
    super::require_manager(&mut *state.pool.acquire().await?, &ctx).await?;
    let key = params
        .get("provider")
        .filter(|v| params::present(v) || **v == Value::Bool(false))
        .map(params::to_s)
        .ok_or_else(params::bad_request)?;
    let unprocessable = |message: String| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message);
    let provider = provider(&key).ok_or_else(|| unprocessable("Unknown provider.".into()))?;
    if credentials(provider.key).is_none() {
        return Err(unprocessable(format!(
            "{} is not configured on this server.",
            provider.name
        )));
    }
    let token = start_token(
        provider.key,
        ctx.account.id,
        ctx.user.id,
        ctx.session.web_app(),
    );
    Ok(Json(Redirect {
        url: format!(
            "{}/integrations/{}/start?token={token}",
            crate::site::origin(),
            provider.key
        ),
    }))
}

/// `PATCH` and `PUT /settings/connections/:provider`: merges the
/// provider's own settings into the stored ones.
async fn update(
    ctx: Ctx<ConnectionsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
    params: Params,
) -> Result<Json<Connection>, ApiError> {
    super::require_manager(&mut *state.pool.acquire().await?, &ctx).await?;
    let mut connection = find(&state, ctx.account.id, &key).await?;
    let provider = provider(&key).ok_or_else(|| {
        tracing::error!("a stored connection names an unknown provider");
        ApiError::internal()
    })?;
    let sent = match params.get("settings") {
        None => Map::new(),
        Some(Value::Object(sent)) => sent.clone(),
        // Rails calls `permit` on it and answers 500.
        Some(_) => return Err(params::bad_request()),
    };
    let mut changed = Map::new();
    for setting in provider.settings {
        if let Some(value) = sent
            .get(setting.key)
            .filter(|v| !matches!(v, Value::Array(_) | Value::Object(_)))
            .filter(|v| connection.settings.get(setting.key) != Some(v))
        {
            changed.insert(setting.key.into(), value.clone());
        }
    }
    if !changed.is_empty() {
        // Merged in the database, as a sync may be saving keys of its own.
        connection.settings = sqlx::query_scalar(
            "UPDATE connections SET settings = settings || $2, updated_at = $3 WHERE id = $1 \
             RETURNING settings",
        )
        .bind(connection.id)
        .bind(Value::Object(changed))
        .bind(time::now())
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(ApiError::not_found)?;
    }
    Ok(Json(entry(
        provider,
        Some(&connection),
        ctx.user.id,
        ctx.zone,
    )))
}

/// `POST /settings/connections/:provider/sync`: enqueues
/// `Integrations::SyncJob`.
async fn sync(
    ctx: Ctx<ConnectionsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<StatusCode, ApiError> {
    super::require_manager(&mut *state.pool.acquire().await?, &ctx).await?;
    let connection = find(&state, ctx.account.id, &key).await?;
    if let Some(wait) = crate::integrations::waits(&connection.settings) {
        let name = provider(&key).map_or(key.as_str(), |p| p.name);
        let minutes = wait.as_secs().div_ceil(60);
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            match minutes {
                1 => format!("{name} asked to wait. Try again in 1 minute."),
                _ => format!("{name} asked to wait. Try again in {minutes} minutes."),
            },
        ));
    }
    crate::queue::enqueue_now(
        &state.pool,
        crate::queue::Job::new(crate::jobs::SYNC, json!({ "connection_id": connection.id })),
    )
    .await?;
    Ok(StatusCode::ACCEPTED)
}

/// `POST /settings/connections/:provider/jobs`: the member who connected it
/// chose what it does for them, so its page asks no more. The jobs are agents
/// that the app adds.
async fn jobs_chosen(
    ctx: Ctx<ConnectionsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<StatusCode, ApiError> {
    sqlx::query(
        "UPDATE connections SET offers_jobs_to = NULL WHERE account_id = $1 AND provider = $2 \
         AND offers_jobs_to = $3",
    )
    .bind(ctx.account.id)
    .bind(key)
    .bind(ctx.user.id)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /settings/connections/:provider`: has Google stop its
/// notifications and tells the provider to revoke the token, ignoring any
/// failure, then deletes the connection and its sync links.
async fn destroy(
    ctx: Ctx<ConnectionsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<StatusCode, ApiError> {
    super::require_manager(&mut *state.pool.acquire().await?, &ctx).await?;
    let connection = find(&state, ctx.account.id, &key).await?;
    if key == google::KEY {
        google::stop_channel(&state.pool, connection.id).await?;
    }
    // After that, as it can have fetched a new token.
    let tokens = sqlx::query("SELECT access_token, refresh_token FROM connections WHERE id = $1")
        .bind(connection.id)
        .fetch_one(&state.pool)
        .await?;
    let access: Option<String> = tokens.try_get("access_token")?;
    let refresh: Option<String> = tokens.try_get("refresh_token")?;
    super::integrations::oauth::revoke(&key, access, refresh).await;
    let mut tx = state.pool.begin().await?;
    let of = sources::Of::Account(ctx.account.id);
    left_off::lock_accounts_of(&mut tx, of).await?;
    // The connection before its links, as a sync that writes several links does.
    // This lock lets an event that is in Google be saved meanwhile.
    sqlx::query("SELECT 1 FROM connections WHERE id = $1 FOR NO KEY UPDATE")
        .bind(connection.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sync_links WHERE connection_id = $1")
        .bind(connection.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM connections WHERE id = $1")
        .bind(connection.id)
        .execute(&mut *tx)
        .await?;
    left_off::forget_service(&mut tx, connection.id, of).await?;
    sources::forget(&mut tx, &key, of).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// An encrypted token column's clear text, `None` when it is empty or does
/// not decrypt; callers that only revoke ignore the difference.
pub(crate) fn decrypt(stored: Option<String>) -> Option<String> {
    encryption::decrypt(&stored?).ok()
}

const START_LIFETIME: Duration = Duration::from_secs(600);

/// The signing key for start tokens (`verifier::signing_key`).
fn start_key() -> &'static [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| verifier::signing_key("oauth_start"))
}

fn start_mac(payload: &str) -> String {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(start_key()).expect("any key length");
    mac.update(payload.as_bytes());
    auth::hex(&mac.finalize().into_bytes())
}

/// `OauthStart.token_for`: names the provider, workspace and user for ten
/// minutes, and whether the web app started the flow. Made of hex, digits
/// and the provider key only, so it never contains "aqm_", which the start
/// route would refuse in a query.
fn start_token(provider: &str, account: Uuid, user: Uuid, web: bool) -> String {
    let expires = Utc::now().timestamp() + START_LIFETIME.as_secs() as i64;
    let payload = format!(
        "{provider}.{}.{}.{expires}.{}",
        account.simple(),
        user.simple(),
        u8::from(web)
    );
    let mac = start_mac(&payload);
    format!("{payload}.{mac}")
}

pub(crate) struct StartToken {
    pub provider: String,
    pub account_id: Uuid,
    pub user_id: Uuid,
    /// The callback goes back to the web app's Integrations settings.
    pub web: bool,
}

/// `OauthStart.read_token`: `None` for a token this process did not sign
/// or that has expired.
pub(crate) fn read_start_token(token: &str) -> Option<StartToken> {
    let (payload, mac) = token.rsplit_once('.')?;
    if !auth::constant_time_eq(start_mac(payload).as_bytes(), mac.as_bytes()) {
        return None;
    }
    let mut parts = payload.split('.');
    let (provider, account, user, expires, web) = (
        parts.next()?,
        parts.next()?,
        parts.next()?,
        parts.next()?,
        parts.next()?,
    );
    if parts.next().is_some() || expires.parse::<i64>().ok()? <= Utc::now().timestamp() {
        return None;
    }
    Some(StartToken {
        provider: provider.into(),
        account_id: Uuid::parse_str(account).ok()?,
        user_id: Uuid::parse_str(user).ok()?,
        web: web == "1",
    })
}
