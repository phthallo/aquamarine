//! `/pages/:id/ai_comments`: answers to questions the signed-in person asked
//! about words in a note, kept per person and page until they dismiss one.
//!
//! The comment is `data` ({quote, question, answer, run_id, ...}), plain
//! like a page's body. While the workspace's pages are end-to-end encrypted
//! the device seals it under the pages key instead, and a move to a new
//! pages key re-seals it with the pages (see `super::extension_encryptions`).
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, patch};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::pages::json_response;
use super::sealed;
use super::suggestion_decisions::{Owner, Payload, owner, payload};
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct PageAiCommentsController;

impl Controller for PageAiCommentsController {
    const PATH: &'static str = "ai_comments";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["write:notes"]);
    const KEY_TOKENS: bool = true;
    const STORAGE: Storage = Storage::Sealed;
}

type CommentCtx = Ctx<PageAiCommentsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/pages/{id}/ai_comments", get(index).post(create))
        .route(
            "/pages/{id}/ai_comments/{comment_id}",
            patch(update).put(update).delete(destroy),
        )
}

const SEALED: &str = "pages";
const MAX_DATA_BYTES: usize = 64 * 1024;
/// Comments kept per person and page; a create past it is refused rather
/// than dropping an older one the person has not dismissed.
const LIMIT: i64 = 100;

const COLUMNS: &str = "id, page_id, data, ciphertext, key_version, created_at, updated_at";

struct Comment {
    id: Uuid,
    page_id: Uuid,
    data: Option<Value>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
}

impl Comment {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            page_id: row.try_get("page_id")?,
            data: row.try_get("data")?,
            ciphertext: row.try_get("ciphertext")?,
            key_version: row.try_get("key_version")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
        })
    }

    fn json(&self, zone: Tz) -> Value {
        json!({
            "id": self.id.to_string(),
            "page_id": self.page_id.to_string(),
            "data": self.data,
            "ciphertext": self.ciphertext,
            "key_version": self.key_version,
            "created_at": time::json(self.created_at, zone),
            "updated_at": time::json(self.updated_at, zone),
        })
    }
}

async fn find(conn: &mut PgConnection, owner: &Owner, id: &str) -> Result<Comment, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM page_ai_comments \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 AND page_id = $4 FOR UPDATE"
    ))
    .bind(id)
    .bind(owner.account)
    .bind(owner.user)
    .bind(owner.page)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Comment::from_row(&row)?)
}

/// `GET /pages/:id/ai_comments`: the person's comments on the page, oldest
/// first.
async fn index(
    ctx: CommentCtx,
    State(state): State<AppState>,
    Path(page): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let owner = owner(&mut conn, ctx.account.id, ctx.user.id, &page).await?;
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM page_ai_comments \
         WHERE account_id = $1 AND user_id = $2 AND page_id = $3 \
         ORDER BY created_at, id LIMIT {LIMIT}"
    ))
    .bind(owner.account)
    .bind(owner.user)
    .bind(owner.page)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|row| Ok(Comment::from_row(row)?.json(ctx.zone)))
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// `POST /pages/:id/ai_comments`. A device sealing the comment picks the
/// row's `id`, which the ciphertext is bound to.
async fn create(
    ctx: CommentCtx,
    State(state): State<AppState>,
    Path(page): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let owner = owner(&mut tx, ctx.account.id, ctx.user.id, &page).await?;
    // Serialises creates on the page so two cannot both pass the count.
    sqlx::query("SELECT id FROM pages WHERE id = $1 FOR UPDATE")
        .bind(owner.page)
        .execute(&mut *tx)
        .await?;
    let id = if params.has("id") || params.present("ciphertext") {
        sealed::client_id(&params)?
    } else {
        Uuid::new_v4()
    };
    let current = sealed::current_version(&mut tx, owner.account, SEALED).await?;
    let (data, ciphertext, key_version) = match payload(&params, current, MAX_DATA_BYTES)? {
        Some(Payload::Plain(data)) => (Some(data), None, None),
        Some(Payload::Sealed(ciphertext, version)) => (None, Some(ciphertext), Some(version)),
        None if current.is_some() => {
            return Err(params::invalid(&[
                "Ciphertext is required while pages are end-to-end encrypted".into(),
            ]));
        }
        None => return Err(params::invalid(&["Data can't be blank".into()])),
    };
    sealed::match_current_key(
        &mut tx,
        owner.account,
        SEALED,
        ciphertext.as_deref(),
        key_version,
        data.is_none(),
    )
    .await?;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM page_ai_comments WHERE account_id = $1 AND user_id = $2 AND page_id = $3",
    )
    .bind(owner.account)
    .bind(owner.user)
    .bind(owner.page)
    .fetch_one(&mut *tx)
    .await?;
    if count >= LIMIT {
        return Err(params::invalid(&[format!(
            "A note keeps at most {LIMIT} answers; dismiss one first"
        )]));
    }
    let stamp = time::now();
    let row = sqlx::query(&format!(
        "INSERT INTO page_ai_comments (id, account_id, user_id, page_id, data, ciphertext, \
         key_version, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) \
         ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(owner.account)
    .bind(owner.user)
    .bind(owner.page)
    .bind(&data)
    .bind(&ciphertext)
    .bind(key_version)
    .bind(stamp)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| params::invalid(&["Id has already been taken".into()]))?;
    let saved = Comment::from_row(&row)?;
    tx.commit().await?;
    Ok(json_response(StatusCode::CREATED, saved.json(ctx.zone)))
}

/// `PATCH /pages/:id/ai_comments/:comment_id`: the comment, as when its
/// answer arrives.
async fn update(
    ctx: CommentCtx,
    State(state): State<AppState>,
    Path((page, id)): Path<(String, String)>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let owner = owner(&mut tx, ctx.account.id, ctx.user.id, &page).await?;
    let mut row = find(&mut tx, &owner, &id).await?;
    let current = sealed::current_version(&mut tx, owner.account, SEALED).await?;
    let Some(payload) = payload(&params, current, MAX_DATA_BYTES)? else {
        return Err(params::invalid(&["Data can't be blank".into()]));
    };
    (row.data, row.ciphertext, row.key_version) = match payload {
        Payload::Plain(data) => (Some(data), None, None),
        Payload::Sealed(ciphertext, version) => (None, Some(ciphertext), Some(version)),
    };
    sealed::match_current_key(
        &mut tx,
        owner.account,
        SEALED,
        row.ciphertext.as_deref(),
        row.key_version,
        row.data.is_none(),
    )
    .await?;
    row.updated_at = time::now();
    sqlx::query(
        "UPDATE page_ai_comments SET data = $2, ciphertext = $3, key_version = $4, \
         updated_at = $5 WHERE id = $1",
    )
    .bind(row.id)
    .bind(&row.data)
    .bind(&row.ciphertext)
    .bind(row.key_version)
    .bind(row.updated_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(json_response(StatusCode::OK, row.json(ctx.zone)))
}

/// `DELETE /pages/:id/ai_comments/:comment_id`: dismissing it.
async fn destroy(
    ctx: CommentCtx,
    State(state): State<AppState>,
    Path((page, id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let owner = owner(&mut tx, ctx.account.id, ctx.user.id, &page).await?;
    let row = find(&mut tx, &owner, &id).await?;
    sqlx::query("DELETE FROM page_ai_comments WHERE id = $1")
        .bind(row.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
