//! `GET /pages/:id/versions` and `GET /pages/:id/versions/:version_id`:
//! earlier text of a page. A save that changes the title or body keeps the
//! text it replaces, at most once per `PAUSE`, so a burst of saves while
//! typing keeps one version. A page keeps its newest `KEPT` versions.
//!
//! A version of a sealed page keeps the page's ciphertext, sealed for the
//! page's id under its key version; it is answered opened only to a request
//! whose keys open the page. Moving pages to a new key drops the old key,
//! so it also drops every version (`extension_encryptions`).
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use chrono::{Duration, NaiveDateTime};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{PageCtx, PageRow, find, json_response, ring};
use crate::{ApiError, AppState, time};

const PAUSE: Duration = Duration::minutes(10);
const KEPT: i64 = 50;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/pages/{id}/versions", get(index))
        .route("/pages/{id}/versions/{version_id}", get(show))
}

/// Keeps `before`, the page's columns as they were, when its text changed
/// and the page has no version from the last `PAUSE`.
pub(super) async fn keep(
    conn: &mut PgConnection,
    account: Uuid,
    before: &PageRow,
    after: &PageRow,
    stamp: NaiveDateTime,
) -> Result<(), ApiError> {
    let changed = (&before.title, &before.body, &before.ciphertext)
        != (&after.title, &after.body, &after.ciphertext);
    let blank = before.title.is_empty() && before.body.is_empty() && before.ciphertext.is_none();
    if !changed || blank {
        return Ok(());
    }
    let kept = sqlx::query(
        "INSERT INTO page_versions (account_id, page_id, title, body, ciphertext, key_version, \
         saved_at, created_at) \
         SELECT $1, $2, $3, $4, $5, $6, $7, $8 WHERE NOT EXISTS \
         (SELECT 1 FROM page_versions WHERE page_id = $2 AND created_at > $9)",
    )
    .bind(account)
    .bind(before.id)
    .bind(&before.title)
    .bind(&before.body)
    .bind(&before.ciphertext)
    .bind(before.key_version)
    .bind(before.updated_at)
    .bind(stamp)
    .bind(stamp - PAUSE)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if kept > 0 {
        sqlx::query(
            "DELETE FROM page_versions WHERE page_id = $1 AND id NOT IN \
             (SELECT id FROM page_versions WHERE page_id = $1 ORDER BY created_at DESC LIMIT $2)",
        )
        .bind(before.id)
        .bind(KEPT)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Newest first, without their text.
async fn index(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let page = find(&mut conn, ctx.account.id, &id).await?;
    let rows = sqlx::query(
        "SELECT id, saved_at FROM page_versions WHERE page_id = $1 ORDER BY created_at DESC",
    )
    .bind(page.id)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|row| {
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?,
                "saved_at": time::json(row.try_get("saved_at")?, ctx.zone),
            }))
        })
        .collect::<Result<Vec<Value>, sqlx::Error>>()?;
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

async fn show(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path((id, version_id)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let page = find(&mut conn, ctx.account.id, &id).await?;
    let version_id = Uuid::parse_str(&version_id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(
        "SELECT title, body, ciphertext, key_version, saved_at FROM page_versions \
         WHERE page_id = $1 AND id = $2",
    )
    .bind(page.id)
    .bind(version_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let mut version = PageRow {
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        ciphertext: row.try_get("ciphertext")?,
        key_version: row.try_get("key_version")?,
        stored: None,
        ..page
    };
    let keys = ring(&mut conn, &ctx).await?;
    version.open(keys.as_ref());
    let saved_at = time::json(row.try_get("saved_at")?, ctx.zone);
    let out = match (&version.stored, &version.ciphertext) {
        (None, Some(ciphertext)) => json!({
            "id": version_id,
            "page_id": version.id,
            "saved_at": saved_at,
            "ciphertext": ciphertext,
            "key_version": version.key_version,
        }),
        _ => json!({
            "id": version_id,
            "page_id": version.id,
            "saved_at": saved_at,
            "title": version.title,
            "body": version.body,
        }),
    };
    Ok(json_response(StatusCode::OK, out))
}
