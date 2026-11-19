//! `/notifications` (`Api::V1::NotificationsController` and the
//! `Notification` model).
use aquamarine_core::api::notifications::Notification;
use axum::extract::{Path, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct NotificationsController;

impl Controller for NotificationsController {
    const PATH: &'static str = "notifications";
    const READ: Rule = Rule::All(&["read:notifications"]);
    const WRITE: Rule = Rule::All(&["write:notifications"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/notifications", get(index))
        .route("/notifications/read_all", post(read_all))
        .route("/notifications/{id}", patch(update).put(update))
}

const KINDS: &[&str] = &[
    "routine_due",
    "task_due",
    "sync_error",
    "daily_report",
    "weekly_report",
];

const COLUMNS: &str = "id, kind, title, body, path, read_at, created_at";

fn json(row: &PgRow, zone: Tz) -> Result<Notification, sqlx::Error> {
    Ok(Notification {
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        kind: row.try_get("kind")?,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        path: row.try_get("path")?,
        read_at: row
            .try_get::<Option<NaiveDateTime>, _>("read_at")?
            .map(|t| time::json(t, zone)),
        created_at: time::json(row.try_get("created_at")?, zone),
    })
}

/// Unread first, then newest.
async fn list(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
) -> Result<Vec<Notification>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {COLUMNS} FROM notifications WHERE account_id = $1 \
         ORDER BY read_at IS NULL DESC, created_at DESC LIMIT 50"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| json(row, zone))
    .collect()
}

/// `Notification`'s validations, which every `update!` runs.
fn validate(row: &PgRow) -> Result<(), ApiError> {
    let kind: String = row.try_get("kind")?;
    let title: String = row.try_get("title")?;
    let mut errors = Vec::new();
    if !KINDS.contains(&kind.as_str()) {
        errors.push("Kind is not included in the list".to_string());
    }
    if params::blank(&title) {
        errors.push("Title can't be blank".to_string());
    }
    if title.chars().count() > 200 {
        errors.push("Title is too long (maximum is 200 characters)".to_string());
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(params::invalid(&errors))
    }
}

/// `update!(read_at:)`: `updated_at` moves only when `read_at` changed, and
/// the update is logged either way.
async fn set_read_at(
    conn: &mut PgConnection,
    changes: &mut Changes,
    row: &PgRow,
    read_at: Option<NaiveDateTime>,
) -> Result<(), ApiError> {
    validate(row)?;
    let id: Uuid = row.try_get("id")?;
    changes.updated("Notification", id);
    if row.try_get::<Option<NaiveDateTime>, _>("read_at")? != read_at {
        sqlx::query("UPDATE notifications SET read_at = $2, updated_at = $3 WHERE id = $1")
            .bind(id)
            .bind(read_at)
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

async fn index(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Notification>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(list(&mut conn, ctx.account.id, ctx.zone).await?))
}

/// `PATCH` and `PUT /notifications/:id`: marks it read, or unread again
/// with `read: false`.
async fn update(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Notification>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM notifications WHERE account_id = $1 AND id = $2"
    ))
    .bind(ctx.account.id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    // `params.fetch(:read, true)`: a key sent as null reads as false.
    let read = params
        .get("read")
        .map_or(Some(true), params::boolean)
        .unwrap_or(false);
    let read_at = if read {
        Some(
            row.try_get::<Option<NaiveDateTime>, _>("read_at")?
                .unwrap_or_else(time::now),
        )
    } else {
        None
    };
    let mut changes = Changes::new(ctx.account.id);
    set_read_at(&mut tx, &mut changes, &row, read_at).await?;
    let events = changes.save(&mut tx).await?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM notifications WHERE id = $1"
    ))
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let body = json(&row, ctx.zone)?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `POST /notifications/read_all`: row by row, so each change reaches the
/// change feed.
async fn read_all(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Notification>>, ApiError> {
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let unread = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM notifications WHERE account_id = $1 AND read_at IS NULL ORDER BY id"
    ))
    .bind(ctx.account.id)
    .fetch_all(&mut *tx)
    .await?;
    let mut changes = Changes::new(ctx.account.id);
    for row in &unread {
        set_read_at(&mut tx, &mut changes, row, Some(now)).await?;
    }
    let events = changes.save(&mut tx).await?;
    let body = list(&mut tx, ctx.account.id, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}
