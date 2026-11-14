//! `/settings/webhooks` (`Api::V1::Settings::WebhooksController`). The
//! signing secret is in the create answer only; crate::webhooks sends them.
use aquamarine_core::api::settings::Webhook;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::outbound::{self, Uri};
use crate::params::{self, Params};
use crate::webhooks::EVENTS;
use crate::{ApiError, AppState, time};

pub struct WebhooksController;

impl Controller for WebhooksController {
    const PATH: &'static str = "settings/webhooks";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/webhooks", get(index).post(create))
        .route(
            "/settings/webhooks/{id}",
            patch(update).put(update).delete(destroy),
        )
}

const COLUMNS: &str = "id, url, events, enabled, last_delivered_at, last_status, created_at";

/// A webhook as stored, or as a request left it before validation.
#[derive(Clone)]
struct Stored {
    id: Uuid,
    url: Option<String>,
    /// `None` items are elements the string array cast to nil.
    events: Vec<Option<String>>,
    enabled: Option<bool>,
    last_delivered_at: Option<NaiveDateTime>,
    last_status: Option<i32>,
    created_at: NaiveDateTime,
}

impl Stored {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            url: row.try_get("url")?,
            events: row
                .try_get::<Vec<String>, _>("events")?
                .into_iter()
                .map(Some)
                .collect(),
            enabled: row.try_get("enabled")?,
            last_delivered_at: row.try_get("last_delivered_at")?,
            last_status: row.try_get("last_status")?,
            created_at: row.try_get("created_at")?,
        })
    }

    /// `params.permit(:url, :enabled, events: [])`, assigned.
    fn assign(&mut self, params: &Params) {
        if let Some(url) = params.scalar("url") {
            self.url = params::string(url);
        }
        if let Some(enabled) = params.scalar("enabled") {
            self.enabled = params::boolean(enabled);
        }
        if let Some(events) = params.list("events") {
            // Rails' deep_munge drops nils from arrays in the request.
            self.events = events
                .iter()
                .filter(|e| !e.is_null())
                .map(params::string)
                .collect();
        }
    }

    /// `Webhook`'s validations, in the order Rails runs them.
    fn validate(&self) -> Result<(), ApiError> {
        let url = self.url.as_deref().unwrap_or("");
        let mut errors = Vec::new();
        if params::blank(url) {
            errors.push("Url can't be blank".to_string());
        }
        if url.chars().count() > 2000 {
            errors.push("Url is too long (maximum is 2000 characters)".to_string());
        }
        match outbound::parse(url) {
            Uri::Http { .. } => {}
            Uri::Other => errors.push("Url must start with http:// or https://".to_string()),
            Uri::Invalid => errors.push("Url is not a valid address".to_string()),
        }
        if self
            .events
            .iter()
            .any(|e| !e.as_deref().is_some_and(|e| EVENTS.contains(&e)))
        {
            errors.push("Events contains an unknown event".to_string());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// The columns to write; a null `enabled` breaks the NOT NULL
    /// constraint, which Rails answers with a 500.
    fn columns(&self) -> Result<(&str, Vec<&str>, bool), ApiError> {
        let enabled = self.enabled.ok_or_else(|| {
            tracing::error!("webhook enabled is null");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        let events = self.events.iter().flatten().map(String::as_str).collect();
        Ok((self.url.as_deref().unwrap_or(""), events, enabled))
    }

    fn json(&self, zone: Tz) -> Webhook {
        Webhook {
            id: self.id.to_string(),
            url: self.url.clone().unwrap_or_default(),
            events: self.events.iter().flatten().cloned().collect(),
            enabled: self.enabled.unwrap_or(false),
            last_delivered_at: self.last_delivered_at.map(|t| time::json(t, zone)),
            last_status: self.last_status.map(i64::from),
            created_at: time::json(self.created_at, zone),
            secret: None,
        }
    }
}

/// `has_secure_token`: 24 base58 characters.
fn secure_token() -> Result<String, ApiError> {
    const ALPHABET: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut token = String::with_capacity(24);
    let mut buf = [0u8; 64];
    while token.len() < 24 {
        getrandom::getrandom(&mut buf).map_err(|_| {
            tracing::error!("no system randomness for a webhook secret");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        // 58 * 4 = 232: bytes past it would favour the first characters.
        for b in buf.iter().filter(|&&b| b < 232) {
            if token.len() == 24 {
                break;
            }
            token.push(char::from(ALPHABET[usize::from(b % 58)]));
        }
    }
    Ok(token)
}

async fn find(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Stored, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM webhooks WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Stored::from(&row)?)
}

async fn index(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Webhook>>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM webhooks WHERE account_id = $1 ORDER BY created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let hooks = rows
        .iter()
        .map(|row| Ok(Stored::from(row)?.json(ctx.zone)))
        .collect::<Result<_, sqlx::Error>>()?;
    Ok(Json(hooks))
}

async fn create(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Webhook>), ApiError> {
    let now = time::now();
    let mut hook = Stored {
        id: Uuid::nil(),
        url: None,
        events: Vec::new(),
        enabled: Some(true),
        last_delivered_at: None,
        last_status: None,
        created_at: now,
    };
    hook.assign(&params);
    hook.validate()?;
    let (url, events, enabled) = hook.columns()?;
    let secret = secure_token()?;
    let row = sqlx::query(&format!(
        "INSERT INTO webhooks (account_id, url, secret, events, enabled, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING {COLUMNS}"
    ))
    .bind(ctx.account.id)
    .bind(url)
    .bind(&secret)
    .bind(events)
    .bind(enabled)
    .bind(now)
    .fetch_one(&state.pool)
    .await?;
    let mut json = Stored::from(&row)?.json(ctx.zone);
    json.secret = Some(secret);
    Ok((StatusCode::CREATED, Json(json)))
}

/// `PATCH` and `PUT /settings/webhooks/:id`.
async fn update(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Webhook>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.account.id, &id).await?;
    let mut hook = before.clone();
    hook.assign(&params);
    hook.validate()?;
    let (url, events, enabled) = hook.columns()?;
    let changed =
        hook.url != before.url || hook.events != before.events || hook.enabled != before.enabled;
    if changed {
        sqlx::query(
            "UPDATE webhooks SET url = $2, events = $3, enabled = $4, updated_at = $5 WHERE id = $1",
        )
        .bind(hook.id)
        .bind(url)
        .bind(events)
        .bind(enabled)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(hook.json(ctx.zone)))
}

async fn destroy(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let hook = find(&mut tx, ctx.account.id, &id).await?;
    sqlx::query("DELETE FROM webhooks WHERE id = $1")
        .bind(hook.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
