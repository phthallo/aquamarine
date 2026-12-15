//! `/notifications` (`Api::V1::NotificationsController` and the
//! `Notification` model). A notification is for one member, or for every
//! member when `user_id` is null; each member marks it read for themselves
//! in `notification_reads`.
use aquamarine_core::api::notifications::Notification;
use axum::extract::{Path, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::webhooks::Events;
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

/// A task's reminder (`crate::reminders`).
pub(crate) const TASK_REMINDER: &str = "task_reminder";
/// An invited person joined; sent to the owner and admins (`accounts`).
pub(crate) const MEMBER_JOINED: &str = "member_joined";

/// An installed extension's new version (`extensions::update`).
pub(crate) const EXTENSION_UPDATED: &str = "extension_updated";

const KINDS: &[&str] = &[
    MEMBER_JOINED,
    EXTENSION_UPDATED,
    "routine_due",
    "sync_error",
    TASK_REMINDER,
    "workflow_failed",
    "workflow_fallback",
    "workflow_key",
    "workflow_key_ending",
    "workflow_key_removed",
    "workflow_key_saved",
    "workflow_key_search",
    "workflow_limit",
    "workflow_loop",
    "workflow_proposed",
    "workflow_review",
    "workflow_waiting",
];

/// What a notification for one member says.
pub(crate) struct ForMember<'a> {
    pub(crate) account: Uuid,
    pub(crate) user: Uuid,
    pub(crate) kind: &'a str,
    pub(crate) title: &'a str,
    pub(crate) body: Option<&'a str>,
    pub(crate) path: &'a str,
}

/// Saves a notification only `user` sees, and answers its id. A row without
/// `user_id` is shown to every member ([`VISIBLE`]). Call it in a
/// transaction.
pub(crate) async fn notify_member(
    conn: &mut PgConnection,
    n: ForMember<'_>,
) -> Result<Uuid, sqlx::Error> {
    insert(
        conn,
        n.account,
        Some(n.user),
        n.kind,
        n.title,
        n.body,
        n.path,
    )
    .await
}

/// Saves a notification every member of `account` sees. Call it in a
/// transaction.
pub(crate) async fn notify_all(
    conn: &mut PgConnection,
    account: Uuid,
    kind: &str,
    title: &str,
    body: Option<&str>,
    path: &str,
) -> Result<Uuid, sqlx::Error> {
    insert(conn, account, None, kind, title, body, path).await
}

/// The first 200 characters, as many as a title or body holds.
fn cut(text: &str) -> String {
    text.chars().take(200).collect()
}

async fn insert(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    kind: &str,
    title: &str,
    body: Option<&str>,
    path: &str,
) -> Result<Uuid, sqlx::Error> {
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO notifications (account_id, user_id, kind, title, body, path, created_at, \
         updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id",
    )
    .bind(account)
    .bind(user)
    .bind(kind)
    .bind(cut(title))
    .bind(body.map(cut))
    .bind(path)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    logged(conn, account, id).await?;
    Ok(id)
}

/// Gives a notification a new title, logged as `logged` logs a new one.
pub(crate) async fn retitle(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
    title: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE notifications SET title = $2, updated_at = $3 WHERE id = $1")
        .bind(id)
        .bind(cut(title))
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    let mut changes = Changes::new(account);
    changes.updated("Notification", id);
    let _ = changes.save(conn).await?;
    Ok(())
}

/// Logs a new notification in `changes`, so that a client that syncs shows
/// it without reloading. No workflow watches notifications.
pub(crate) async fn logged(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let mut changes = Changes::new(account);
    changes.created("Notification", id);
    // A notification causes no webhook event and no provider push.
    let _ = changes.save(conn).await?;
    Ok(())
}

/// The notifications member `$2` of workspace `$1` sees, with their own
/// `read_at`.
pub(crate) const VISIBLE: &str = "SELECT n.id, n.kind, n.title, n.body, n.path, n.data, \
     r.read_at, n.created_at FROM notifications n LEFT JOIN notification_reads r \
     ON r.notification_id = n.id AND r.user_id = $2 \
     WHERE n.account_id = $1 AND (n.user_id IS NULL OR n.user_id = $2)";

fn json(row: &PgRow, zone: Tz) -> Result<Notification, sqlx::Error> {
    Ok(Notification {
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        kind: row.try_get("kind")?,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        path: row.try_get("path")?,
        data: row.try_get("data")?,
        read_at: row
            .try_get::<Option<NaiveDateTime>, _>("read_at")?
            .map(|t| time::json(t, zone)),
        created_at: time::json(row.try_get("created_at")?, zone),
    })
}

/// Unread first, then newest.
pub(crate) async fn list(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<Notification>, sqlx::Error> {
    sqlx::query(&format!(
        "{VISIBLE} ORDER BY r.read_at IS NULL DESC, n.created_at DESC LIMIT 50"
    ))
    .bind(account)
    .bind(user)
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

/// Marks `row` read or unread for `user`. The update is logged either way.
async fn set_read_at(
    conn: &mut PgConnection,
    changes: &mut Changes,
    row: &PgRow,
    user: Uuid,
    read_at: Option<NaiveDateTime>,
) -> Result<(), ApiError> {
    validate(row)?;
    let id: Uuid = row.try_get("id")?;
    changes.updated("Notification", id);
    if row.try_get::<Option<NaiveDateTime>, _>("read_at")? == read_at {
        return Ok(());
    }
    match read_at {
        Some(at) => {
            sqlx::query(
                "INSERT INTO notification_reads (notification_id, user_id, read_at) \
                 VALUES ($1, $2, $3) ON CONFLICT (notification_id, user_id) \
                 DO UPDATE SET read_at = EXCLUDED.read_at",
            )
            .bind(id)
            .bind(user)
            .bind(at)
            .execute(&mut *conn)
            .await?;
        }
        None => {
            sqlx::query(
                "DELETE FROM notification_reads WHERE notification_id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

async fn index(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Notification>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        list(&mut conn, ctx.account.id, ctx.user.id, ctx.zone).await?,
    ))
}

async fn find(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    id: Uuid,
) -> Result<Option<PgRow>, sqlx::Error> {
    sqlx::query(&format!("{VISIBLE} AND n.id = $3"))
        .bind(account)
        .bind(user)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct UpdateParams {
    /// Cast like a boolean column, so "0" and "false" count.
    read: Patch<Value>,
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
    let row = find(&mut tx, ctx.account.id, ctx.user.id, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    // `params.fetch(:read, true)`: a key sent as null reads as false.
    let read = params
        .parse::<UpdateParams>()?
        .read
        .sent()
        .is_none_or(|read| read.as_ref().and_then(params::boolean) == Some(true));
    let read_at = if read {
        Some(
            row.try_get::<Option<NaiveDateTime>, _>("read_at")?
                .unwrap_or_else(time::now),
        )
    } else {
        None
    };
    let mut changes = Changes::new(ctx.account.id);
    set_read_at(&mut tx, &mut changes, &row, ctx.user.id, read_at).await?;
    let events = changes.save(&mut tx).await?;
    let row = find(&mut tx, ctx.account.id, ctx.user.id, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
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
    let mut tx = state.pool.begin().await?;
    let events = mark_read(&mut tx, ctx.account.id, ctx.user.id, None).await?;
    let body = list(&mut tx, ctx.account.id, ctx.user.id, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// Marks `user`'s unread notifications read: the one `id` names, or all of
/// them. Row by row, so each change reaches the change feed.
pub(crate) async fn mark_read(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    id: Option<Uuid>,
) -> Result<Events, ApiError> {
    let now = time::now();
    let unread = sqlx::query(&format!(
        "{VISIBLE} AND r.read_at IS NULL AND ($3::uuid IS NULL OR n.id = $3) ORDER BY n.id"
    ))
    .bind(account)
    .bind(user)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let mut changes = Changes::new(account);
    for row in &unread {
        set_read_at(conn, &mut changes, row, user, Some(now)).await?;
    }
    Ok(changes.save(conn).await?)
}
