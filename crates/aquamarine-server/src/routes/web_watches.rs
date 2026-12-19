//! The pages a member watches for the Page watchers agent (G30), and the
//! Question queue's discarded questions (G28).
//! - `GET /web/watches`: the member's watches.
//! - `POST /web/watches`: watch `{url}`; 200 with the watch already there.
//! - `DELETE /web/watches/:id`.
//! - `POST /agent_questions/discard`: `{page_id, hash}`, never asked again.
//!
//! The agent reads a page through `web_fetch`, as `POST /web/read` does:
//! https only, no private or local address, at most 1 MB.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
use crate::routes::ai::research;
use crate::{ApiError, AppState, time};

pub struct WebWatchesController;

impl Controller for WebWatchesController {
    const PATH: &'static str = "web/watches";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["write:notes"]);
}

pub struct AgentQuestionsController;

impl Controller for AgentQuestionsController {
    const PATH: &'static str = "agent_questions";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["write:notes"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/web/watches", get(index).post(create))
        .route("/web/watches/{id}", delete(destroy))
        .route("/agent_questions/discard", post(discard))
}

/// The most pages a member watches.
pub(crate) const MAX_WATCHES: i64 = 50;
/// Failed reads in a row after which a watch shows in Needs you.
pub(crate) const FAILING_AFTER: i32 = 3;
const DEFAULT_EVERY_HOURS: i32 = 24;
const MIN_EVERY_HOURS: i32 = 6;
const MAX_URL_CHARS: usize = 2_000;

#[derive(sqlx::FromRow)]
struct Watch {
    id: Uuid,
    url: String,
    site: String,
    page_id: Option<Uuid>,
    every_hours: i32,
    checked_at: Option<NaiveDateTime>,
    changed_at: Option<NaiveDateTime>,
    failures: i32,
}

const COLUMNS: &str = "id, url, site, page_id, every_hours, checked_at, changed_at, failures";

impl Watch {
    fn json(&self, zone: chrono_tz::Tz) -> Value {
        json!({
            "id": self.id.to_string(),
            "url": self.url,
            "site": self.site,
            "page_id": self.page_id.map(|id| id.to_string()),
            "every_hours": self.every_hours,
            "checked_at": self.checked_at.map(|at| time::json(at, zone)),
            "changed_at": self.changed_at.map(|at| time::json(at, zone)),
            "failures": self.failures,
            "failing": self.failures >= FAILING_AFTER,
        })
    }
}

fn refused(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message.into())
}

/// The site a watch is named after: the host without `www.`.
pub(crate) fn site_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?;
    Some(host.strip_prefix("www.").unwrap_or(host).to_string())
}

async fn index(
    ctx: Ctx<WebWatchesController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let watches: Vec<Watch> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM web_watches WHERE account_id = $1 AND user_id = $2 \
         ORDER BY site, url"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(watches.iter().map(|w| w.json(ctx.zone)).collect()))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    url: String,
    every_hours: Option<i32>,
}

async fn create(
    ctx: Ctx<WebWatchesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let sent: Sent = params.parse()?;
    let url = sent.url.trim().to_string();
    if url.chars().count() > MAX_URL_CHARS {
        return Err(refused("The address is too long"));
    }
    let site = site_of(&url).ok_or_else(|| refused("Only https pages can be watched"))?;
    let every = sent.every_hours.unwrap_or(DEFAULT_EVERY_HOURS);
    if every < MIN_EVERY_HOURS {
        return Err(refused(format!(
            "A page is read at most every {MIN_EVERY_HOURS} hours"
        )));
    }
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut tx = state.pool.begin().await?;
    crate::routes::client_ids::xact_lock(&mut tx, &format!("web-watches:{account}:{user}")).await?;
    let existing: Option<Watch> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM web_watches WHERE account_id = $1 AND user_id = $2 AND url = $3"
    ))
    .bind(account)
    .bind(user)
    .bind(&url)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(watch) = existing {
        return Ok((StatusCode::OK, Json(watch.json(ctx.zone))));
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM web_watches WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    if count >= MAX_WATCHES {
        return Err(refused(format!(
            "You can watch at most {MAX_WATCHES} pages"
        )));
    }
    let watch: Watch = sqlx::query_as(&format!(
        "INSERT INTO web_watches (account_id, user_id, url, site, every_hours, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING {COLUMNS}"
    ))
    .bind(account)
    .bind(user)
    .bind(&url)
    .bind(&site)
    .bind(every)
    .bind(time::now())
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(watch.json(ctx.zone))))
}

async fn destroy(
    ctx: Ctx<WebWatchesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let gone =
        sqlx::query("DELETE FROM web_watches WHERE id = $1 AND account_id = $2 AND user_id = $3")
            .bind(id)
            .bind(ctx.account.id)
            .bind(ctx.user.id)
            .execute(&state.pool)
            .await?;
    if gone.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Discarded {
    page_id: String,
    hash: String,
}

async fn discard(
    ctx: Ctx<AgentQuestionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let sent: Discarded = params.parse()?;
    let page = Uuid::parse_str(sent.page_id.trim()).map_err(|_| ApiError::not_found())?;
    let hash = sent.hash.trim();
    if hash.len() != 16 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(refused("Hash must be 16 hex digits"));
    }
    let mut conn = state.pool.acquire().await?;
    let there: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pages WHERE id = $1 AND account_id = $2)")
            .bind(page)
            .bind(ctx.account.id)
            .fetch_one(&mut *conn)
            .await?;
    if !there {
        return Err(ApiError::not_found());
    }
    research::mark_question(&mut conn, ctx.account.id, page, hash, "discarded").await?;
    Ok(StatusCode::NO_CONTENT)
}
