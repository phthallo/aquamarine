//! `/ink`: handwriting on a note's text or a task's notes, one row per
//! group of strokes, kept for the whole workspace with the member who drew
//! it.
//!
//! The group is `data` ({anchor, strokes, ...}, see aquamarine-core's `ink`),
//! plain like a page's body. While the workspace's pages are end-to-end
//! encrypted the device seals it under the pages key instead, whatever the
//! target, so the server never holds the anchored words or the strokes. A
//! move to a new pages key re-seals it with the pages (see
//! `super::extension_encryptions`).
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
use super::suggestion_decisions::{Payload, payload};
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct InkController;

impl Controller for InkController {
    const PATH: &'static str = "ink";
    // The scope depends on the target: notes for a page, tasks for a task.
    const READ: Rule = Rule::Own;
    const WRITE: Rule = Rule::Own;
    const KEY_TOKENS: bool = true;
    const STORAGE: Storage = Storage::Sealed;
}

type InkCtx = Ctx<InkController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ink", get(index).post(create))
        .route("/ink/{id}", patch(update).put(update).delete(destroy))
}

const SEALED: &str = "pages";
/// A group of strokes, as JSON.
const MAX_DATA_BYTES: usize = 64 * 1024;
/// Groups kept per target; a create past it is refused rather than
/// dropping older ink.
const LIMIT: i64 = 2000;
const PAGE_SIZE: i64 = 50;
const MAX_PAGE_SIZE: i64 = 200;

const COLUMNS: &str = "id, user_id, target_kind, target_id, field, data, ciphertext, key_version, \
                       created_at, updated_at";

/// What ink can be on.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Page,
    Task,
}

impl Kind {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "page" => Some(Self::Page),
            "task" => Some(Self::Task),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::Task => "task",
        }
    }

    fn table(self) -> &'static str {
        match self {
            Self::Page => "pages",
            Self::Task => "tasks",
        }
    }

    /// The scope family the target is read and written under.
    fn family(self) -> &'static str {
        match self {
            Self::Page => "notes",
            Self::Task => "tasks",
        }
    }

    /// The text field the ink is on.
    fn field(self) -> &'static str {
        match self {
            Self::Page => "body",
            Self::Task => "notes",
        }
    }

    /// `changes.record_type`, one per target kind so a token that reads
    /// only notes is never sent task ink.
    pub(crate) fn record_type(self) -> &'static str {
        match self {
            Self::Page => PAGE_INK,
            Self::Task => TASK_INK,
        }
    }
}

pub(crate) const PAGE_INK: &str = "PageInk";
pub(crate) const TASK_INK: &str = "TaskInk";

fn allow(ctx: &InkCtx, verb: &str, kind: Kind) -> Result<(), ApiError> {
    let scope = format!("{verb}:{}", kind.family());
    if ctx.session.allows(&scope) {
        Ok(())
    } else {
        Err(ApiError::forbidden(format!(
            "this token needs {scope} for ink on a {}",
            kind.name()
        )))
    }
}

fn kind_param(params: &Params) -> Result<Kind, ApiError> {
    Kind::parse(&params.text("target_kind"))
        .ok_or_else(|| params::invalid(&["Target kind must be page or task".into()]))
}

fn uuid_param(params: &Params, key: &str) -> Result<Option<Uuid>, ApiError> {
    let text = params.text(key);
    if params::blank(&text) {
        return Ok(None);
    }
    Uuid::parse_str(&text)
        .map(Some)
        .map_err(|_| params::bad_request())
}

/// The target in the request's workspace, else 404.
async fn target(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    id: Uuid,
) -> Result<Uuid, ApiError> {
    sqlx::query_scalar(&format!(
        "SELECT id FROM {} WHERE account_id = $1 AND id = $2",
        kind.table()
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

struct Group {
    id: Uuid,
    user_id: Option<Uuid>,
    kind: Kind,
    target_id: Uuid,
    field: String,
    data: Option<Value>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
}

impl Group {
    fn from_row(row: &PgRow) -> Result<Self, sqlx::Error> {
        let kind: String = row.try_get("target_kind")?;
        Ok(Self {
            id: row.try_get("id")?,
            user_id: row.try_get("user_id")?,
            kind: Kind::parse(&kind).unwrap_or(Kind::Page),
            target_id: row.try_get("target_id")?,
            field: row.try_get("field")?,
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
            "user_id": self.user_id.map(|u| u.to_string()),
            "target_kind": self.kind.name(),
            "target_id": self.target_id.to_string(),
            "field": self.field,
            "data": self.data,
            "ciphertext": self.ciphertext,
            "key_version": self.key_version,
            "created_at": time::json(self.created_at, zone),
            "updated_at": time::json(self.updated_at, zone),
        })
    }
}

/// The workspace's ink groups with these ids, for the change feed.
pub(crate) async fn by_ids(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    ids: &[Uuid],
) -> Result<Vec<(Uuid, Value)>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ink WHERE id = ANY($1) AND account_id = $2"
    ))
    .bind(ids)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| {
            let group = Group::from_row(row)?;
            Ok((group.id, group.json(zone)))
        })
        .collect()
}

async fn find(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Group, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ink WHERE id = $1 AND account_id = $2 FOR UPDATE"
    ))
    .bind(id)
    .bind(account)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Group::from_row(&row)?)
}

/// `GET /ink?target_kind=page&target_id=…`: the target's groups, or with no
/// `target_id` every group on that kind of target, by id. Pages by keyset:
/// `after` is the last id of the page before, `limit` 50 at most 200.
async fn index(
    ctx: InkCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let kind = kind_param(&params)?;
    allow(&ctx, "read", kind)?;
    let limit = params
        .get("limit")
        .map_or(PAGE_SIZE, crate::preferences::integer)
        .clamp(1, MAX_PAGE_SIZE);
    let after = uuid_param(&params, "after")?;
    let mut conn = state.pool.acquire().await?;
    let target_id = match uuid_param(&params, "target_id")? {
        Some(id) => Some(target(&mut conn, ctx.account.id, kind, id).await?),
        None => None,
    };
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ink WHERE account_id = $1 AND target_kind = $2 \
         AND ($3::uuid IS NULL OR target_id = $3) AND ($4::uuid IS NULL OR id > $4) \
         ORDER BY id LIMIT $5"
    ))
    .bind(ctx.account.id)
    .bind(kind.name())
    .bind(target_id)
    .bind(after)
    .bind(limit)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|row| Ok(Group::from_row(row)?.json(ctx.zone)))
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// The sealed or plain group a write sends, refusing the other kind for
/// the workspace's pages.
async fn content(
    conn: &mut PgConnection,
    account: Uuid,
    params: &Params,
) -> Result<(Option<Value>, Option<String>, Option<i32>), ApiError> {
    let current = sealed::current_version(&mut *conn, account, SEALED).await?;
    let (data, ciphertext, key_version) = match payload(params, current, MAX_DATA_BYTES)? {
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
        &mut *conn,
        account,
        SEALED,
        ciphertext.as_deref(),
        key_version,
        data.is_none(),
    )
    .await?;
    Ok((data, ciphertext, key_version))
}

/// `POST /ink`. A device sealing the group picks the row's `id`, which the
/// ciphertext is bound to.
async fn create(
    ctx: InkCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let kind = kind_param(&params)?;
    allow(&ctx, "write", kind)?;
    let target_id = uuid_param(&params, "target_id")?
        .ok_or_else(|| params::invalid(&["Target can't be blank".into()]))?;
    let mut tx = state.pool.begin().await?;
    let target_id = target(&mut tx, ctx.account.id, kind, target_id).await?;
    // Serialises creates on the target so two cannot both pass the count.
    sqlx::query(&format!(
        "SELECT id FROM {} WHERE id = $1 FOR UPDATE",
        kind.table()
    ))
    .bind(target_id)
    .execute(&mut *tx)
    .await?;
    let id = if params.has("id") || params.present("ciphertext") {
        sealed::client_id(&params)?
    } else {
        Uuid::new_v4()
    };
    let (data, ciphertext, key_version) = content(&mut tx, ctx.account.id, &params).await?;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ink WHERE account_id = $1 AND target_kind = $2 AND target_id = $3",
    )
    .bind(ctx.account.id)
    .bind(kind.name())
    .bind(target_id)
    .fetch_one(&mut *tx)
    .await?;
    if count >= LIMIT {
        return Err(params::invalid(&[format!(
            "A {} keeps at most {LIMIT} groups of ink; erase some first",
            kind.name()
        )]));
    }
    let stamp = time::now();
    let row = sqlx::query(&format!(
        "INSERT INTO ink (id, account_id, user_id, target_kind, target_id, field, data, ciphertext, \
         key_version, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) \
         ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(kind.name())
    .bind(target_id)
    .bind(kind.field())
    .bind(&data)
    .bind(&ciphertext)
    .bind(key_version)
    .bind(stamp)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| params::invalid(&["Id has already been taken".into()]))?;
    let saved = Group::from_row(&row)?;
    let mut changes = Changes::new(ctx.account.id);
    changes.created(kind.record_type(), saved.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::CREATED, saved.json(ctx.zone)))
}

/// `PATCH /ink/:id`: the group with strokes erased from it.
async fn update(
    ctx: InkCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let mut group = find(&mut tx, ctx.account.id, &id).await?;
    allow(&ctx, "write", group.kind)?;
    (group.data, group.ciphertext, group.key_version) =
        content(&mut tx, ctx.account.id, &params).await?;
    group.updated_at = time::now();
    sqlx::query("UPDATE ink SET data = $2, ciphertext = $3, key_version = $4, updated_at = $5 WHERE id = $1")
        .bind(group.id)
        .bind(&group.data)
        .bind(&group.ciphertext)
        .bind(group.key_version)
        .bind(group.updated_at)
        .execute(&mut *tx)
        .await?;
    let mut changes = Changes::new(ctx.account.id);
    changes.updated(group.kind.record_type(), group.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(json_response(StatusCode::OK, group.json(ctx.zone)))
}

/// `DELETE /ink/:id`: the whole group erased.
async fn destroy(
    ctx: InkCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let group = find(&mut tx, ctx.account.id, &id).await?;
    allow(&ctx, "write", group.kind)?;
    sqlx::query("DELETE FROM ink WHERE id = $1")
        .bind(group.id)
        .execute(&mut *tx)
        .await?;
    let mut changes = Changes::new(ctx.account.id);
    changes.deleted(group.kind.record_type(), group.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}
