//! `/settings/webhooks` (`Api::V1::Settings::WebhooksController`). The
//! signing secret is in the create answer only; crate::webhooks sends them.
use aquamarine_core::api::settings::Webhook;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::outbound::{self, Refused, Uri};
use crate::params::{self, Params, Patch};
use crate::webhooks::EVENTS;
use crate::{ApiError, AppState, encryption, time, token};

/// What a webhook write may set; nulls among the events are dropped.
#[derive(Deserialize, Default)]
#[serde(default)]
struct WebhookPatch {
    url: Patch<String>,
    enabled: Patch<bool>,
    events: Option<Vec<Option<String>>>,
}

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
    fn assign(&mut self, params: &Params) -> Result<(), ApiError> {
        let p: WebhookPatch = params.parse()?;
        p.url.set(&mut self.url);
        p.enabled.set(&mut self.enabled);
        if let Some(events) = p.events {
            self.events = events.into_iter().flatten().map(Some).collect();
        }
        Ok(())
    }

    /// `Webhook`'s validations, in the order Rails runs them, then the
    /// private address check delivery also makes. `private` is whether the
    /// URL's host resolves to a private or local address.
    fn validate(&self, private: bool) -> Result<(), ApiError> {
        let url = self.url.as_deref().unwrap_or("");
        let mut errors = Vec::new();
        if params::blank(url) {
            errors.push("Url can't be blank".to_string());
        }
        if url.chars().count() > 2000 {
            errors.push("Url is too long (maximum is 2000 characters)".to_string());
        }
        match outbound::parse(url) {
            Uri::Http { .. } if private => {
                errors.push(format!("Url {}", Refused::Private.problem()))
            }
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

/// Whether `url`'s host resolves to a private or local address. A host that
/// does not resolve passes: delivery retries it. Blocks on DNS.
fn private_address(url: &str) -> bool {
    match outbound::parse(url) {
        Uri::Http { host, .. } => outbound::resolve(host) == Err(Refused::Private),
        _ => false,
    }
}

/// [`private_address`] off the async workers, skipped when private hosts
/// are allowed.
async fn private(url: Option<&str>) -> Result<bool, ApiError> {
    let Some(url) = url.map(str::to_owned) else {
        return Ok(false);
    };
    if outbound::webhook_private_hosts_allowed() {
        return Ok(false);
    }
    tokio::task::spawn_blocking(move || private_address(&url))
        .await
        .map_err(|_| {
            tracing::error!("webhook URL check panicked");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })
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
    super::require_manager(&mut *state.pool.acquire().await?, &ctx).await?;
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
    hook.assign(&params)?;
    hook.validate(private(hook.url.as_deref()).await?)?;
    let (url, events, enabled) = hook.columns()?;
    let secret = token::secure_token(24)?;
    let row = sqlx::query(&format!(
        "INSERT INTO webhooks (account_id, url, secret, events, enabled, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING {COLUMNS}"
    ))
    .bind(ctx.account.id)
    .bind(url)
    .bind(encryption::encrypt(&secret)?)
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
    super::require_manager(&mut tx, &ctx).await?;
    let before = find(&mut tx, ctx.account.id, &id).await?;
    let mut hook = before.clone();
    hook.assign(&params)?;
    let moved = hook.url != before.url;
    hook.validate(moved && private(hook.url.as_deref()).await?)?;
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
    super::require_manager(&mut tx, &ctx).await?;
    let hook = find(&mut tx, ctx.account.id, &id).await?;
    sqlx::query("DELETE FROM webhooks WHERE id = $1")
        .bind(hook.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(url: &str) -> Result<(), ApiError> {
        let hook = Stored {
            id: Uuid::nil(),
            url: Some(url.to_string()),
            events: Vec::new(),
            enabled: Some(true),
            last_delivered_at: None,
            last_status: None,
            created_at: time::now(),
        };
        hook.validate(private_address(url))
    }

    #[test]
    fn private_and_loopback_urls_are_refused_at_save() {
        for url in [
            "http://127.0.0.1/hook",
            "https://10.0.0.5/hook",
            "https://[::1]:8080/hook",
        ] {
            let refused = saved(url).expect_err(url);
            assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY, "{url}");
            assert_eq!(
                refused.body()["error"],
                "Url points at a private or local address",
                "{url}"
            );
        }
        assert!(saved("https://93.184.216.34/hook").is_ok());
    }
}
