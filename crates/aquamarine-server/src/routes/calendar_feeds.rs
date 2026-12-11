//! `/calendar_feeds`: calendars subscribed to by ICS or webcal link
//! (`crate::integrations::feeds` fetches and stores them). Adding and
//! refreshing fetch the feed during the request, so a link that is not a
//! calendar is refused at once. Answers name the feed's host, never its
//! URL, which may be a secret address.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::integrations::feeds::{self, COLOURS, COLUMNS, Feed, Fetched, Refreshed};
use crate::params::{self, Params, Patch};
use crate::{ApiError, AppState, encryption, time};

pub struct CalendarFeedsController;

impl Controller for CalendarFeedsController {
    const PATH: &'static str = "calendar_feeds";
    const READ: Rule = Rule::All(&["read:calendar"]);
    const WRITE: Rule = Rule::All(&["write:calendar"]);
}

type FeedCtx = Ctx<CalendarFeedsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/calendar_feeds", get(index).post(create))
        .route(
            "/calendar_feeds/{id}",
            patch(update).put(update).delete(destroy),
        )
        .route("/calendar_feeds/{id}/refresh", post(refresh))
}

const NAME_LIMIT: usize = 100;
const DUPLICATE: &str = "That calendar is already added.";

fn unprocessable(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

async fn find(conn: &mut PgConnection, ctx: &FeedCtx, id: &str) -> Result<Feed, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    Feed::load(conn, ctx.account.id, id)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// `GET /calendar_feeds`, oldest first.
async fn index(ctx: FeedCtx, State(state): State<AppState>) -> Result<Json<Vec<Value>>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM calendar_feeds WHERE account_id = $1 ORDER BY created_at, id"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let feeds = rows
        .iter()
        .map(Feed::from_row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(feeds.iter().map(|f| f.json(ctx.zone)).collect()))
}

/// `POST /calendar_feeds` with `url`: fetches the feed, then keeps it with
/// its occurrences, named by the calendar or else by its host.
async fn create(
    ctx: FeedCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let account = ctx.account.id;
    super::require_manager(&mut *state.pool.acquire().await?, &ctx).await?;
    let url = feeds::normalize_url(&params.text("url"))
        .filter(|url| url.len() <= 2000)
        .ok_or_else(|| {
            unprocessable("Paste a calendar link that starts with https:// or webcal://.")
        })?;
    let digest = feeds::digest(&url);
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM calendar_feeds WHERE account_id = $1 AND url_digest = $2)",
    )
    .bind(account)
    .bind(&digest)
    .fetch_one(&state.pool)
    .await?;
    if exists {
        return Err(unprocessable(DUPLICATE));
    }
    // No connection is held while the feed is fetched.
    let (text, etag, last_modified) = match feeds::fetch(url.clone(), (None, None)).await {
        Ok(Fetched::Body {
            text,
            etag,
            last_modified,
        }) => (text, etag, last_modified),
        Ok(Fetched::NotModified) => return Err(unprocessable(feeds::NOT_A_CALENDAR)),
        Err(message) => return Err(unprocessable(message)),
    };
    let calendar = feeds::parse(
        &text,
        feeds::window(time::today(ctx.zone), ctx.zone),
        ctx.zone,
    )
    .map_err(unprocessable)?;
    let name: String = calendar
        .name
        .unwrap_or_else(|| feeds::host(&url))
        .chars()
        .take(NAME_LIMIT)
        .collect();
    let mut tx = state.pool.begin().await?;
    let count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM calendar_feeds WHERE account_id = $1")
            .bind(account)
            .fetch_one(&mut *tx)
            .await?;
    let colour = COLOURS[usize::try_from(count).unwrap_or(0) % COLOURS.len()];
    let now = time::now();
    let id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO calendar_feeds (account_id, name, url, url_digest, colour, etag, \
         last_modified, synced_at, checked_at, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $8, $8) \
         ON CONFLICT (account_id, url_digest) DO NOTHING RETURNING id",
    )
    .bind(account)
    .bind(&name)
    .bind(encryption::encrypt(&url)?)
    .bind(&digest)
    .bind(colour)
    .bind(etag)
    .bind(last_modified)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let id = id.ok_or_else(|| unprocessable(DUPLICATE))?;
    feeds::replace_rows(&mut tx, account, id, &calendar.occurrences).await?;
    let feed = Feed::load(&mut tx, account, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(feed.json(ctx.zone))))
}

/// What a feed write may set.
#[derive(Deserialize, Default)]
#[serde(default)]
struct FeedPatch {
    name: Patch<String>,
    colour: Patch<String>,
    visible: Patch<bool>,
}

/// `PATCH /calendar_feeds/:id`: its name, colour, and whether it shows. A
/// hidden feed keeps no events; showing it again fetches them.
async fn update(
    ctx: FeedCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let account = ctx.account.id;
    let p: FeedPatch = params.parse()?;
    let mut tx = state.pool.begin().await?;
    super::require_manager(&mut tx, &ctx).await?;
    let feed = find(&mut tx, &ctx, &id).await?;
    let mut errors = Vec::new();
    let name = match p.name.sent() {
        None => feed.name.clone(),
        Some(name) => {
            let name = name.unwrap_or_default().trim().to_string();
            if params::blank(&name) {
                errors.push("Name can't be blank".to_string());
            }
            if name.chars().count() > NAME_LIMIT {
                errors.push(format!(
                    "Name is too long (maximum is {NAME_LIMIT} characters)"
                ));
            }
            name
        }
    };
    let colour = match p.colour.sent() {
        None => feed.colour.clone(),
        Some(colour) => {
            let colour = colour.unwrap_or_default();
            if !COLOURS.contains(&colour.as_str()) {
                errors.push("Colour is not included in the list".to_string());
            }
            colour
        }
    };
    let visible = match p.visible.sent() {
        None => feed.visible,
        Some(Some(visible)) => visible,
        Some(None) => {
            errors.push("Visible must be true or false".to_string());
            feed.visible
        }
    };
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    sqlx::query(
        "UPDATE calendar_feeds SET name = $2, colour = $3, visible = $4, updated_at = $5 \
         WHERE id = $1",
    )
    .bind(feed.id)
    .bind(&name)
    .bind(&colour)
    .bind(visible)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    if !visible {
        feeds::clear_rows(&mut tx, account, feed.id).await?;
    }
    tx.commit().await?;
    if visible && !feed.visible {
        let shown = Feed {
            visible,
            synced_at: None,
            ..feed
        };
        // A failure is kept on the feed, which the answer shows.
        feeds::refresh(&state.pool, &shown, ctx.zone).await?;
    }
    let mut conn = state.pool.acquire().await?;
    let feed = find(&mut conn, &ctx, &id).await?;
    Ok(Json(feed.json(ctx.zone)))
}

/// `DELETE /calendar_feeds/:id`, with its events.
async fn destroy(
    ctx: FeedCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    super::require_manager(&mut tx, &ctx).await?;
    let feed = find(&mut tx, &ctx, &id).await?;
    sqlx::query("DELETE FROM calendar_feeds WHERE id = $1")
        .bind(feed.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /calendar_feeds/:id/refresh`: fetches it now. A failure answers
/// 422 with what went wrong, and counts towards the feed's failures.
async fn refresh(
    ctx: FeedCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let feed = {
        let mut conn = state.pool.acquire().await?;
        super::require_manager(&mut conn, &ctx).await?;
        find(&mut conn, &ctx, &id).await?
    };
    if !feed.visible {
        return Err(unprocessable("Show the calendar to refresh it."));
    }
    if let Refreshed::Failed(message) = feeds::refresh(&state.pool, &feed, ctx.zone).await? {
        return Err(unprocessable(message));
    }
    let mut conn = state.pool.acquire().await?;
    let feed = find(&mut conn, &ctx, &id).await?;
    Ok(Json(feed.json(ctx.zone)))
}
