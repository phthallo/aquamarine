//! `/ink`: handwriting on a note's text, a task's notes, a calendar event, a
//! calendar day or an extension record, one row per group of strokes, kept
//! for the whole workspace with the member who drew it.
//!
//! The group is `data` ({anchor, strokes, ...}, see aquamarine-core's `ink`),
//! plain like its target. While the target's collection is end-to-end
//! encrypted the device seals it under that collection's key instead: the
//! pages key for notes and tasks, the calendar key for events and days, and
//! the record's own collection key for an extension record. The server then
//! never holds the anchored words or the strokes. A move to a new key
//! re-seals it with its collection (see `super::extension_encryptions`).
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

/// A group of strokes, as JSON.
const MAX_DATA_BYTES: usize = 64 * 1024;
/// Groups kept per target; a create past it is refused rather than
/// dropping older ink.
const LIMIT: i64 = 2000;
const PAGE_SIZE: i64 = 50;
const MAX_PAGE_SIZE: i64 = 200;

const COLUMNS: &str = "id, user_id, target_kind, target_id, field, data, ciphertext, key_version, \
                       created_at, updated_at, (SELECT ARRAY[r.extension_id::text, r.collection::text] \
                       FROM extension_records r WHERE r.id = ink.target_id \
                       AND ink.target_kind = 'record') AS record_of";

/// What ink can be on.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Page,
    Task,
    Event,
    /// A calendar day, which has no row: its ink is on the workspace, and
    /// `field` is the date.
    Day,
    Record,
}

impl Kind {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "page" => Some(Self::Page),
            "task" => Some(Self::Task),
            "event" => Some(Self::Event),
            "day" => Some(Self::Day),
            "record" => Some(Self::Record),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::Task => "task",
            Self::Event => "event",
            Self::Day => "day",
            Self::Record => "record",
        }
    }

    /// The name with its article, for messages.
    fn a_name(self) -> String {
        let article = if self == Self::Event { "an" } else { "a" };
        format!("{article} {}", self.name())
    }

    fn table(self) -> &'static str {
        match self {
            Self::Page => "pages",
            Self::Task => "tasks",
            Self::Event => "calendar_events",
            Self::Day => "accounts",
            Self::Record => "extension_records",
        }
    }

    /// The scope family the target is read and written under.
    fn family(self) -> &'static str {
        match self {
            Self::Page => "notes",
            Self::Task => "tasks",
            Self::Event | Self::Day => "calendar",
            Self::Record => "extensions",
        }
    }

    /// `changes.record_type`, one per target kind so a token that reads
    /// only notes is never sent task ink.
    pub(crate) fn record_type(self) -> &'static str {
        match self {
            Self::Page => PAGE_INK,
            Self::Task => TASK_INK,
            Self::Event => EVENT_INK,
            Self::Day => DAY_INK,
            Self::Record => RECORD_INK,
        }
    }

    /// The part of the target the ink is on, from the request's `field`:
    /// the text of a note or a task; an event's block or description, with
    /// `@` and the date of one occurrence of a repeating event; a day's
    /// date; a record's part of a view.
    fn field(self, sent: &str) -> Result<String, ApiError> {
        let date =
            |d: &str| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok() && d.len() == 10;
        let field = match self {
            Self::Page => "body".to_owned(),
            Self::Task => "notes".to_owned(),
            Self::Event => {
                let sent = if params::blank(sent) { "block" } else { sent };
                let (part, on) = sent
                    .split_once('@')
                    .map_or((sent, None), |(p, d)| (p, Some(d)));
                if !matches!(part, "block" | "description") || on.is_some_and(|d| !date(d)) {
                    return Err(params::invalid(&[
                        "Field must be block or description, with @ and a date for one occurrence"
                            .into(),
                    ]));
                }
                sent.to_owned()
            }
            Self::Day => {
                if !date(sent) {
                    return Err(params::invalid(&[
                        "Field must be the day as YYYY-MM-DD".into()
                    ]));
                }
                sent.to_owned()
            }
            Self::Record => {
                let sent = if params::blank(sent) { "record" } else { sent };
                if sent.len() > 64
                    || !sent
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "_.:/-".contains(c))
                {
                    return Err(params::invalid(&[
                        "Field must be at most 64 letters, digits and _ . : / -".into(),
                    ]));
                }
                sent.to_owned()
            }
        };
        Ok(field)
    }
}

pub(crate) const PAGE_INK: &str = "PageInk";
pub(crate) const TASK_INK: &str = "TaskInk";
pub(crate) const EVENT_INK: &str = "EventInk";
pub(crate) const DAY_INK: &str = "DayInk";
pub(crate) const RECORD_INK: &str = "RecordInk";

/// The key a target's ink is sealed under: an install and its collection.
struct SealedBy {
    extension_id: String,
    collection: String,
}

impl SealedBy {
    fn core(collection: &str) -> Self {
        Self {
            extension_id: sealed::CORE.to_owned(),
            collection: collection.to_owned(),
        }
    }
}

fn allow(ctx: &InkCtx, verb: &str, kind: Kind) -> Result<(), ApiError> {
    let scope = format!("{verb}:{}", kind.family());
    if ctx.session.allows(&scope) {
        Ok(())
    } else if ctx.session.grant(&scope) == crate::auth::Grant::Suggest {
        Err(ctx.session.refusal(&[&scope]))
    } else {
        Err(ApiError::forbidden(format!(
            "this token needs {scope} for ink on {}",
            kind.a_name()
        )))
    }
}

fn kind_param(params: &Params) -> Result<Kind, ApiError> {
    Kind::parse(&params.text("target_kind")).ok_or_else(|| {
        params::invalid(&["Target kind must be page, task, event, day or record".into()])
    })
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
    if kind == Kind::Day {
        return if id == account {
            Ok(id)
        } else {
            Err(ApiError::not_found())
        };
    }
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

/// The key ink on the target is sealed under. A record's ink goes with
/// the record's own collection.
async fn sealed_by(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    id: Uuid,
) -> Result<SealedBy, ApiError> {
    Ok(match kind {
        Kind::Page | Kind::Task => SealedBy::core("pages"),
        Kind::Event | Kind::Day => SealedBy::core("calendar_events"),
        Kind::Record => {
            let (extension_id, collection): (String, String) = sqlx::query_as(
                "SELECT extension_id, collection FROM extension_records \
                 WHERE account_id = $1 AND id = $2",
            )
            .bind(account)
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or_else(ApiError::not_found)?;
            SealedBy {
                extension_id,
                collection,
            }
        }
    })
}

/// The collection's current key version, or `None` while it is plain.
/// `lock` holds it until the transaction ends.
async fn key_version(
    conn: &mut PgConnection,
    account: Uuid,
    by: &SealedBy,
    lock: bool,
) -> Result<Option<i64>, ApiError> {
    let version: Option<Option<Value>> = sqlx::query_scalar(&format!(
        "SELECT encrypted_collections -> $3::text FROM extension_installs \
         WHERE account_id = $1 AND extension_id = $2{}",
        if lock { " FOR SHARE" } else { "" }
    ))
    .bind(account)
    .bind(&by.extension_id)
    .bind(&by.collection)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(version
        .flatten()
        .filter(|v| !v.is_null())
        .map(|v| crate::preferences::integer(&v)))
}

struct Group {
    id: Uuid,
    user_id: Option<Uuid>,
    /// A record's extension and collection.
    record_of: Option<Vec<String>>,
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
            record_of: row.try_get("record_of")?,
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
        let mut out = json!({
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
        });
        // A record's ink is sealed under the record's collection key, which
        // the device finds by these, as with the record itself.
        if let Some([extension_id, collection]) = self.record_of.as_deref() {
            out["extension_id"] = json!(extension_id);
            out["collection"] = json!(collection);
        }
        out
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
    // Record ink of one extension's records, for its views.
    let extension =
        Some(params.text("extension_id")).filter(|e| kind == Kind::Record && !params::blank(e));
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ink WHERE account_id = $1 AND target_kind = $2 \
         AND ($3::uuid IS NULL OR target_id = $3) AND ($4::uuid IS NULL OR id > $4) \
         AND ($6::text IS NULL OR target_id IN (SELECT id FROM extension_records \
         WHERE account_id = $1 AND extension_id = $6)) \
         ORDER BY id LIMIT $5"
    ))
    .bind(ctx.account.id)
    .bind(kind.name())
    .bind(target_id)
    .bind(after)
    .bind(limit)
    .bind(extension)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|row| Ok(Group::from_row(row)?.json(ctx.zone)))
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// The sealed or plain group a write sends, refusing the other kind for
/// the collection the target's ink is sealed under.
async fn content(
    conn: &mut PgConnection,
    account: Uuid,
    by: &SealedBy,
    params: &Params,
) -> Result<(Option<Value>, Option<String>, Option<i32>), ApiError> {
    let what = by.collection.replace('_', " ");
    let current = key_version(&mut *conn, account, by, false).await?;
    if current.is_some() && params.has("data") && !params.present("ciphertext") {
        return Err(params::invalid(&[format!(
            "Data must be sent as a ciphertext while {what} are end-to-end encrypted"
        )]));
    }
    let (data, ciphertext, version) = match payload(params, current, MAX_DATA_BYTES)? {
        Some(Payload::Plain(data)) => (Some(data), None, None),
        Some(Payload::Sealed(ciphertext, version)) => (None, Some(ciphertext), Some(version)),
        None if current.is_some() => {
            return Err(params::invalid(&[format!(
                "Ciphertext is required while {what} are end-to-end encrypted"
            )]));
        }
        None => return Err(params::invalid(&["Data can't be blank".into()])),
    };
    // Read again under a share lock, so a write racing a move to a new key
    // fails rather than storing plain text or a dropped key's ciphertext.
    let locked = key_version(&mut *conn, account, by, true).await?;
    let matches = match locked {
        Some(locked) => version.map(i64::from) == Some(locked),
        None => ciphertext.is_none(),
    };
    if !matches {
        return Err(super::pages::locked(&format!(
            "{what} moved to a new key while this was saved; read them again and retry"
        )));
    }
    Ok((data, ciphertext, version))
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
    let field = kind.field(&params.text("field"))?;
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
    let by = sealed_by(&mut tx, ctx.account.id, kind, target_id).await?;
    // A record's ink names the record's extension and collection, so an
    // extension's view cannot put ink on another extension's records.
    if kind == Kind::Record
        && (params.text("extension_id") != by.extension_id
            || params.text("collection") != by.collection)
    {
        return Err(ApiError::not_found());
    }
    let (data, ciphertext, key_version) = content(&mut tx, ctx.account.id, &by, &params).await?;
    // A day's ink is all on the workspace, so its days are counted apart.
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM ink WHERE account_id = $1 AND target_kind = $2 AND target_id = $3 \
         AND ($4::text IS NULL OR field = $4)",
    )
    .bind(ctx.account.id)
    .bind(kind.name())
    .bind(target_id)
    .bind((kind == Kind::Day).then_some(&field))
    .fetch_one(&mut *tx)
    .await?;
    if count >= LIMIT {
        let mut what = kind.a_name();
        what[..1].make_ascii_uppercase();
        return Err(params::invalid(&[format!(
            "{what} keeps at most {LIMIT} groups of ink; erase some first"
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
    .bind(&field)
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
    let by = sealed_by(&mut tx, ctx.account.id, group.kind, group.target_id).await?;
    (group.data, group.ciphertext, group.key_version) =
        content(&mut tx, ctx.account.id, &by, &params).await?;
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
