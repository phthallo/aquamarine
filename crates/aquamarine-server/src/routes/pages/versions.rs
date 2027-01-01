//! `GET /pages/:id/versions` and `GET /pages/:id/versions/:version_id`:
//! earlier text of a page. A save that changes the title or body keeps the
//! text it replaces, at most once per `PAUSE`, so a burst of saves while
//! typing keeps one version. A save sent with `keep_version` keeps it
//! whatever the time, but for an API client at most once per `PAUSE`
//! (`due`), and so does one by a member after a run or another app
//! wrote, or the other way round: `facts` tells their lines apart by that. A
//! page keeps its newest `KEPT` versions, as many again that came within
//! `PAUSE` of the one before, and up to `NAMED` more that have a name. The
//! version that a save restores (`restored_version`) is not the one deleted
//! to make room. POST names the text the page holds now; PATCH names a
//! version, renames it or removes its name.
//!
//! A version of a sealed page keeps the page's ciphertext, sealed for the
//! page's id under its key version; it is answered opened only to a request
//! whose keys open the page. Its name is sealed under the same key, for the
//! version's id. Moving pages to a new key drops the old key, so it
//! re-seals the named versions and drops the others
//! (`extension_encryptions`).
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::get;
use chrono::{Duration, NaiveDateTime};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{
    PageCtx, PageRow, SEALED, base_updated_at, find, json_response, lock, locked, refuse_changed,
    ring, sealed,
};
use crate::changes::{BY_OTHERS, Changes, current_made_for, current_writer};
use crate::key_ring::Keys;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

const PAUSE: Duration = Duration::minutes(10);
const KEPT: i64 = 50;
const NAMED: i64 = 20;
const NAME_MAX: usize = 100;
pub(crate) const NAME_MAX_CIPHERTEXT_BYTES: usize = 4 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/pages/{id}/versions", get(index).post(create))
        .route("/pages/{id}/versions/{version_id}", get(show).patch(rename))
}

/// Whether the change `c` of a page can have changed its text.
pub(crate) const WROTE: &str = "(c.action <> 'updated' OR c.fields IS NULL \
     OR c.fields && '{body,encrypted_text}')";

/// Whether the page's columns hold no text. Where pages are sealed, such a
/// page has no key version, which a version's sealed name needs.
fn blank(page: &PageRow) -> bool {
    page.title.is_empty() && page.body.is_empty() && page.ciphertext.is_none()
}

/// What a save asks of the page's history.
#[derive(Clone, Copy, Default)]
pub(super) struct Asked {
    /// `keep_version=`: the replaced text becomes a version even when one
    /// was kept a moment ago, as often as [`due`] allows.
    keep: bool,
    /// `restored_version=`: the version whose text this save puts back. The
    /// server can't tell it by its text where pages are sealed.
    restored: Option<Uuid>,
}

impl Asked {
    pub(super) fn of(params: &Params) -> Self {
        Self {
            keep: params
                .get("keep_version")
                .and_then(params::boolean)
                .unwrap_or(false),
            restored: params
                .get("restored_version")
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok()),
        }
    }
}

/// The session that makes the request, and the extension it makes it for.
type Client = (Uuid, Option<String>);

/// The id of the version that `keep_version` made for `client` at `stamp`, by
/// which a later save finds it.
fn asked_id(page: Uuid, client: &Client, stamp: NaiveDateTime) -> Uuid {
    let (session, extension) = client;
    let extension = extension.as_deref().unwrap_or_default();
    let micros = stamp.and_utc().timestamp_micros();
    let digest = Sha256::digest(format!("{page}|{session}|{extension}|{micros}"));
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest[..16]);
    uuid::Builder::from_custom_bytes(bytes).into_uuid()
}

/// Whether `keep_version` from `client` keeps a version now: it made none
/// within `PAUSE`, or something else wrote the page's text last. Run with the
/// page locked.
async fn due(
    conn: &mut PgConnection,
    account: Uuid,
    page: Uuid,
    client: &Client,
    stamp: NaiveDateTime,
) -> Result<bool, ApiError> {
    let recent: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, created_at FROM page_versions WHERE page_id = $1 AND created_at > $2",
    )
    .bind(page)
    .bind(stamp - PAUSE)
    .fetch_all(&mut *conn)
    .await?;
    if !recent
        .iter()
        .any(|(id, at)| *id == asked_id(page, client, *at))
    {
        return Ok(true);
    }
    let own: Option<bool> = sqlx::query_scalar(&format!(
        "SELECT c.origin IS NULL AND c.writer_id IS NOT DISTINCT FROM $3 \
         AND c.client IS NOT DISTINCT FROM $4 \
         FROM changes c WHERE c.account_id = $1 AND c.record_id = $2 \
         AND {WROTE} ORDER BY c.id DESC LIMIT 1"
    ))
    .bind(account)
    .bind(page)
    .bind(client.0)
    .bind(&client.1)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(own != Some(true))
}

/// Keeps `before`, the page's columns as they were, when its text changed
/// and the page has no version from the last `PAUSE` (which `asked.keep` skips, as
/// does a member who writes after something else did, or the reverse) and no
/// named version of the same text.
pub(super) async fn keep(
    conn: &mut PgConnection,
    changes: &Changes,
    before: &PageRow,
    after: &PageRow,
    stamp: NaiveDateTime,
    asked: Asked,
) -> Result<(), ApiError> {
    let changed = (&before.title, &before.body, &before.ciphertext)
        != (&after.title, &after.body, &after.ciphertext);
    if !changed || blank(before) {
        return Ok(());
    }
    let account = changes.account();
    let mut id = Uuid::new_v4();
    let mut always = asked.keep;
    // A restore in the app is the member's own press.
    if always
        && let Some(writer) = current_writer()
        && let client = (writer.id, current_made_for())
        && !(writer.app && client.1.is_none())
    {
        always = due(conn, account, before.id, &client, stamp).await?;
        if always {
            id = asked_id(before.id, &client, stamp);
        }
    }
    // Nobody reads the lines of an encrypted page.
    if !always && before.ciphertext.is_none() && after.ciphertext.is_none() {
        let others: Option<bool> = sqlx::query_scalar(&format!(
            "SELECT {BY_OTHERS} FROM changes c WHERE c.account_id = $1 AND c.record_id = $2 \
             AND {WROTE} ORDER BY c.id DESC LIMIT 1"
        ))
        .bind(account)
        .bind(before.id)
        .fetch_optional(&mut *conn)
        .await?;
        always = others.is_some_and(|others| others != changes.by_others());
    }
    let kept = sqlx::query(
        "INSERT INTO page_versions (account_id, page_id, title, body, ciphertext, key_version, \
         saved_at, created_at, id) \
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $10 WHERE NOT EXISTS \
         (SELECT 1 FROM page_versions WHERE page_id = $2 AND (created_at > $9 OR \
         (named_at IS NOT NULL AND title = $3 AND body = $4 AND ciphertext IS NOT DISTINCT FROM $5)))",
    )
    .bind(account)
    .bind(before.id)
    .bind(&before.title)
    .bind(&before.body)
    .bind(&before.ciphertext)
    .bind(before.key_version)
    .bind(before.updated_at)
    .bind(stamp)
    .bind(if always { stamp } else { stamp - PAUSE })
    .bind(id)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if kept > 0 {
        // One kept within `PAUSE` of the one before it takes no other's place.
        sqlx::query(
            "DELETE FROM page_versions WHERE id IN (SELECT id FROM \
             (SELECT id, row_number() OVER (PARTITION BY soon \
                ORDER BY id IS NOT DISTINCT FROM $4 DESC, created_at DESC) AS place \
              FROM (SELECT id, created_at, COALESCE(created_at - lag(created_at) \
                OVER (ORDER BY created_at) < $3, false) AS soon \
                FROM page_versions WHERE page_id = $1 AND named_at IS NULL) kept) placed \
             WHERE place > $2)",
        )
        .bind(before.id)
        .bind(KEPT)
        .bind(PAUSE)
        .bind(asked.restored)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// A version's name as its columns hold it.
enum Name {
    Plain(String),
    Sealed(String),
}

impl Name {
    /// The name a request sends, or `None` for a blank one. Run after
    /// [`hold`], so the key version stays the one checked here.
    async fn sent(
        conn: &mut PgConnection,
        account: Uuid,
        params: &Params,
    ) -> Result<Option<Self>, ApiError> {
        let current = sealed::current_version(conn, account, SEALED).await?;
        if let Some((ciphertext, version)) = sealed::client_ciphertext(params, &["name"])? {
            if let Some(problem) =
                sealed::ciphertext_problem(SEALED, current, &ciphertext, version)?
            {
                return Err(params::invalid(&[problem]));
            }
            if ciphertext.len() > NAME_MAX_CIPHERTEXT_BYTES {
                return Err(params::invalid(&["Name is too long".into()]));
            }
            return Ok(Some(Self::Sealed(ciphertext)));
        }
        if !params.has("name") {
            return Err(params::bad_request());
        }
        let name = params.text("name").trim().to_string();
        if name.is_empty() {
            return Ok(None);
        }
        if current.is_some() {
            return Err(locked(&sealed::locked_message(SEALED)));
        }
        if name.chars().count() > NAME_MAX {
            return Err(params::invalid(&[format!(
                "Name is too long (maximum is {NAME_MAX} characters)"
            )]));
        }
        Ok(Some(Self::Plain(name)))
    }

    fn columns(&self) -> (Option<&str>, Option<&str>) {
        match self {
            Self::Plain(name) => (Some(name), None),
            Self::Sealed(ciphertext) => (None, Some(ciphertext)),
        }
    }
}

/// The columns [`listed`] reads.
const LISTED: &str = "id, saved_at, name, name_ciphertext, key_version";

/// A version without its text.
fn listed(row: &PgRow, keys: Option<&Keys>, zone: chrono_tz::Tz) -> Result<Value, ApiError> {
    let id: Uuid = row.try_get("id")?;
    let mut out = json!({
        "id": id,
        "saved_at": time::json(row.try_get("saved_at")?, zone),
    });
    let name: Option<String> = row.try_get("name")?;
    let ciphertext: Option<String> = row.try_get("name_ciphertext")?;
    let key_version: Option<i32> = row.try_get("key_version")?;
    let opened = sealed::open(keys, id, key_version, ciphertext.as_deref())
        .and_then(|fields| sealed::field(&fields, "name"));
    if let Some(name) = name.or(opened) {
        out["name"] = json!(name);
    } else if ciphertext.is_some() {
        out["ciphertext"] = json!(ciphertext);
        out["key_version"] = json!(key_version);
    }
    Ok(out)
}

/// Newest first, without their text.
async fn index(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let page = find(&mut conn, ctx.account.id, &id).await?;
    let keys = ring(&mut conn, &ctx).await?;
    let rows = sqlx::query(&format!(
        "SELECT {LISTED} FROM page_versions WHERE page_id = $1 ORDER BY created_at DESC"
    ))
    .bind(page.id)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|row| listed(row, keys.as_ref(), ctx.zone))
        .collect::<Result<Vec<Value>, ApiError>>()?;
    Ok(json_response(StatusCode::OK, Value::Array(out)))
}

/// Locks the collection's key version and then the page, the order a move
/// to a new key locks them in.
async fn hold(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<PageRow, ApiError> {
    sealed::match_current_key(conn, account, SEALED, None, None, true).await?;
    lock(conn, account, id).await?;
    find(conn, account, id).await
}

/// 422 when the page has `NAMED` named versions. Run with the page locked.
async fn room_for_name(conn: &mut PgConnection, page: Uuid) -> Result<(), ApiError> {
    let named: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM page_versions WHERE page_id = $1 AND named_at IS NOT NULL",
    )
    .bind(page)
    .fetch_one(&mut *conn)
    .await?;
    if named >= NAMED {
        return Err(params::invalid(&[format!(
            "This note has {NAMED} named versions. Remove a name to save another."
        )]));
    }
    Ok(())
}

/// Keeps the text the page holds now as a named version. A sealed name is
/// bound to the version's id, so the device picks it. With
/// `base_updated_at`, a page saved since then is refused as by
/// `PATCH /pages/:id`.
async fn create(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let base = base_updated_at(&params, ctx.zone)?;
    let mut tx = state.pool.begin().await?;
    let page = hold(&mut tx, account, &id).await?;
    refuse_changed(&mut tx, &page, base, ctx.zone).await?;
    let name = Name::sent(&mut tx, account, &params)
        .await?
        .ok_or_else(|| params::invalid(&["Name can't be blank".into()]))?;
    if blank(&page) {
        return Err(params::invalid(&["This note is blank".into()]));
    }
    let version = match name {
        Name::Sealed(_) => sealed::client_id(&params)?,
        Name::Plain(_) => Uuid::new_v4(),
    };
    room_for_name(&mut tx, page.id).await?;
    let (plain, ciphertext) = name.columns();
    let row = sqlx::query(&format!(
        "INSERT INTO page_versions (id, account_id, page_id, title, body, ciphertext, key_version, \
         saved_at, created_at, name, name_ciphertext, named_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $8) \
         ON CONFLICT (id) DO NOTHING RETURNING {LISTED}"
    ))
    .bind(version)
    .bind(account)
    .bind(page.id)
    .bind(&page.title)
    .bind(&page.body)
    .bind(&page.ciphertext)
    .bind(page.key_version)
    .bind(time::now())
    .bind(plain)
    .bind(ciphertext)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| params::invalid(&["Id has already been taken".into()]))?;
    let keys = ring(&mut tx, &ctx).await?;
    let out = listed(&row, keys.as_ref(), ctx.zone)?;
    tx.commit().await?;
    Ok(json_response(StatusCode::CREATED, out))
}

/// Sets the version's name; a blank one removes it.
async fn rename(
    ctx: PageCtx,
    State(state): State<AppState>,
    Path((id, version_id)): Path<(String, String)>,
    params: Params,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let version_id = Uuid::parse_str(&version_id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let page = hold(&mut tx, account, &id).await?;
    let named: bool = sqlx::query_scalar(
        "SELECT named_at IS NOT NULL FROM page_versions WHERE page_id = $1 AND id = $2",
    )
    .bind(page.id)
    .bind(version_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let name = Name::sent(&mut tx, account, &params).await?;
    if name.is_some() && !named {
        room_for_name(&mut tx, page.id).await?;
    }
    let (plain, ciphertext) = name.as_ref().map(Name::columns).unwrap_or_default();
    let row = sqlx::query(&format!(
        "UPDATE page_versions SET name = $2, name_ciphertext = $3, named_at = $4 WHERE id = $1 \
         RETURNING {LISTED}"
    ))
    .bind(version_id)
    .bind(plain)
    .bind(ciphertext)
    .bind(name.is_some().then(time::now))
    .fetch_one(&mut *tx)
    .await?;
    let keys = ring(&mut tx, &ctx).await?;
    let out = listed(&row, keys.as_ref(), ctx.zone)?;
    tx.commit().await?;
    Ok(json_response(StatusCode::OK, out))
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
