//! `/attachments[/:id]`: files added to notes, found by `![[name]]`. The
//! bytes go to the file store (`crate::files`), the rest to `attachments`.
//! In a workspace whose pages are end-to-end encrypted the device sends the
//! bytes encrypted and the name, type and file key sealed under the pages
//! key, so the server sees only the size.
use std::collections::{HashMap, HashSet};

use axum::Router;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::extension_records::uuid_text;
use super::sealed;
use crate::auth::{Controller, Ctx, Rule, Storage};
use crate::changes::Changes;
use crate::files::{Files, PutError};
use crate::params;
use crate::{ApiError, AppState, time};

pub struct AttachmentsController;

impl Controller for AttachmentsController {
    const PATH: &'static str = "attachments";
    const READ: Rule = Rule::All(&["read:notes"]);
    const WRITE: Rule = Rule::All(&["write:notes"]);
    // Plain uploads are refused while pages are encrypted, below.
    const STORAGE: Storage = Storage::Sealed;
}

type AttachmentCtx = Ctx<AttachmentsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/attachments",
            get(index)
                .post(create)
                // The file store stops at `Files::max_bytes`.
                .layer(DefaultBodyLimit::disable()),
        )
        .route("/attachments/{id}", get(show).delete(destroy))
}

pub(crate) const COLUMNS: &str =
    "id, name, content_type, size, sha256, sealed, key_version, ciphertext, created_by, created_at";

const MAX_NAME_CHARS: usize = 200;
const OCTET_STREAM: &str = "application/octet-stream";

/// Raster images a browser shows without running anything in them. SVG is
/// left out: it can hold scripts.
const INLINE_TYPES: &[&str] = &[
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/bmp",
];

/// The images among `names` that `account` keeps unsealed, which a
/// published note may show, by name in lower case.
pub(crate) async fn public_images(
    conn: &mut PgConnection,
    account: Uuid,
    names: &[String],
) -> Result<HashMap<String, Uuid>, sqlx::Error> {
    let lower: Vec<String> = names.iter().map(|n| n.to_lowercase()).collect();
    sqlx::query_as(
        "SELECT lower(name), id FROM attachments WHERE account_id = $1 AND NOT sealed \
         AND lower(name) = ANY($2) AND content_type = ANY($3)",
    )
    .bind(account)
    .bind(&lower)
    .bind(INLINE_TYPES)
    .fetch_all(conn)
    .await
    .map(|found: Vec<(String, Uuid)>| found.into_iter().collect())
}

/// Those of `ids` that are still images a published note may show.
pub(crate) async fn still_public(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[Uuid],
) -> Result<HashSet<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT id FROM attachments WHERE account_id = $1 AND NOT sealed \
         AND id = ANY($2) AND content_type = ANY($3)",
    )
    .bind(account)
    .bind(ids)
    .bind(INLINE_TYPES)
    .fetch_all(conn)
    .await
    .map(|found: Vec<Uuid>| found.into_iter().collect())
}

/// The attachment `id` of `account` while it is an image a published note
/// may show.
pub(crate) async fn public_image(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<PgRow>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {COLUMNS} FROM attachments WHERE account_id = $1 AND NOT sealed \
         AND id = $2 AND content_type = ANY($3)"
    ))
    .bind(account)
    .bind(id)
    .bind(INLINE_TYPES)
    .fetch_optional(conn)
    .await
}

/// `name` as one percent-encoded path segment.
pub(crate) fn path_segment(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub(crate) fn json(row: &PgRow, zone: Tz) -> Result<Value, sqlx::Error> {
    let created_at: NaiveDateTime = row.try_get("created_at")?;
    let sealed: bool = row.try_get("sealed")?;
    let mut out = json!({
        "id": row.try_get::<Uuid, _>("id")?.to_string(),
        "name": row.try_get::<Option<String>, _>("name")?,
        "content_type": row.try_get::<String, _>("content_type")?,
        "size": row.try_get::<i64, _>("size")?,
        "sha256": row.try_get::<String, _>("sha256")?,
        "sealed": sealed,
        "created_by": row.try_get::<Option<Uuid>, _>("created_by")?.map(|id| id.to_string()),
        "created_at": time::json(created_at, zone),
    });
    if sealed {
        out["ciphertext"] = json!(row.try_get::<Option<String>, _>("ciphertext")?);
        out["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
    }
    Ok(out)
}

/// The workspace's attachments with these ids, for the change feed.
pub(crate) async fn by_ids(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    ids: &[Uuid],
) -> Result<Vec<(Uuid, Value)>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM attachments WHERE id = ANY($1) AND account_id = $2"
    ))
    .bind(ids)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| Ok((row.try_get("id")?, json(row, zone)?)))
        .collect()
}

async fn index(ctx: AttachmentCtx, State(state): State<AppState>) -> Result<Response, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM attachments WHERE account_id = $1 ORDER BY created_at, id"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let list = rows
        .iter()
        .map(|row| json(row, ctx.zone))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(axum::Json(json!({ "attachments": list })).into_response())
}

#[derive(Deserialize)]
struct Upload {
    id: Option<String>,
    name: Option<String>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    replaces: Option<String>,
}

/// `POST /attachments?id=<uuid>&name=<file name>` with the file as the
/// body and its type as `Content-Type`; sealed, `ciphertext` and
/// `key_version` in place of the name. The device names the id, so a retry
/// after a lost answer gets the attachment it already made. `replaces=<id>`
/// names a plain attachment of the workspace the upload is a copy of: its
/// bytes do not count against the quota for this upload, and nothing else
/// changes (the device deletes it after checking the copy).
async fn create(
    ctx: AttachmentCtx,
    State(state): State<AppState>,
    Query(upload): Query<Upload>,
    request: Request,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    let id = upload
        .id
        .as_deref()
        .filter(|id| uuid_text(id))
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(params::bad_request)?;
    let files = &state.files;
    let declared = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|size| size > files.max_bytes) {
        return Err(too_large(files));
    }

    let mut conn = state.pool.acquire().await?;
    if let Some(row) = find(&mut conn, account, id).await? {
        return Ok((StatusCode::OK, axum::Json(json(&row, ctx.zone)?)).into_response());
    }
    let replaces = match upload.replaces.as_deref().filter(|r| !r.is_empty()) {
        None => None,
        Some(raw) => {
            let replaced = Uuid::parse_str(raw).map_err(|_| params::bad_request())?;
            let plain: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM attachments WHERE id = $1 AND account_id = $2 \
                 AND NOT sealed)",
            )
            .bind(replaced)
            .bind(account)
            .fetch_one(&mut *conn)
            .await?;
            if !plain {
                return Err(params::invalid(&[
                    "Replaces must name a plain attachment in this workspace".into(),
                ]));
            }
            Some(replaced)
        }
    };
    // Refused before the body is read when its declared size cannot fit,
    // unless a file of that size may be one the workspace holds already.
    // Counted again under the quota lock once the bytes are in.
    if let Some(size) = declared {
        let used = stored_bytes(&mut conn, account).await?;
        let freed = freed_by(&mut conn, account, replaces).await?;
        let same_size: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM attachments WHERE account_id = $1 AND size = $2)",
        )
        .bind(account)
        .bind(i64::try_from(size).unwrap_or(i64::MAX))
        .fetch_one(&mut *conn)
        .await?;
        if !same_size {
            check_quota(used.saturating_sub(freed), size, files.workspace_bytes)?;
        }
    }
    let current = sealed::current_version(&mut conn, account, "pages").await?;
    let kind = match (&upload.ciphertext, current) {
        (Some(ciphertext), _) => {
            let version = upload.key_version.ok_or_else(params::bad_request)?;
            if let Some(problem) =
                sealed::ciphertext_problem("pages", current, ciphertext, version)?
            {
                return Err(params::invalid(&[problem]));
            }
            Kind::Sealed {
                ciphertext: ciphertext.clone(),
                key_version: version,
            }
        }
        (None, Some(_)) => {
            return Err(super::pages::locked(
                "notes are end-to-end encrypted, so attachments must be encrypted on the device",
            ));
        }
        (None, None) => {
            let name = upload
                .name
                .as_deref()
                .and_then(clean_name)
                .ok_or_else(|| params::invalid(&["Name can't be blank".into()]))?;
            Kind::Plain {
                name,
                content_type: content_type(request.headers()),
            }
        }
    };
    drop(conn);

    let stored = match files
        .put(account, request.into_body().into_data_stream())
        .await
    {
        Ok(stored) => stored,
        Err(PutError::TooLarge) => return Err(too_large(files)),
        Err(PutError::Body) => return Err(params::bad_request()),
        Err(PutError::Store(e)) => return Err(store_error(e)),
    };
    let saved = save(&state, &ctx, id, &kind, &stored, replaces).await;
    // Gone already when it was promoted.
    let _ = files.discard(&stored).await;
    let row = saved?;
    Ok((StatusCode::CREATED, axum::Json(json(&row, ctx.zone)?)).into_response())
}

enum Kind {
    Plain {
        name: String,
        content_type: String,
    },
    Sealed {
        ciphertext: String,
        key_version: i32,
    },
}

async fn save(
    state: &AppState,
    ctx: &AttachmentCtx,
    id: Uuid,
    kind: &Kind,
    stored: &crate::files::Upload,
    replaces: Option<Uuid>,
) -> Result<PgRow, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &stored.sha256).await?;
    // Bytes the workspace stores already take no more room.
    let kept: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM attachments WHERE account_id = $1 AND sha256 = $2)",
    )
    .bind(account)
    .bind(&stored.sha256)
    .fetch_one(&mut *tx)
    .await?;
    reserve_freeing(
        &mut tx,
        &state.files,
        account,
        if kept { 0 } else { stored.size },
        replaces,
    )
    .await?;
    // A plain name is sealed data too, so a plain upload fails once pages
    // are encrypted.
    let (ciphertext, key_version) = match kind {
        Kind::Sealed {
            ciphertext,
            key_version,
        } => (Some(ciphertext.as_str()), Some(*key_version)),
        Kind::Plain { .. } => (None, None),
    };
    sealed::match_current_key(&mut tx, account, "pages", ciphertext, key_version, false).await?;
    state
        .files
        .promote(account, stored)
        .await
        .map_err(store_error)?;
    let size = i64::try_from(stored.size).map_err(|_| params::bad_request())?;
    let now = time::now();
    let row = match kind {
        Kind::Sealed {
            ciphertext,
            key_version,
        } => sqlx::query(&format!(
            "INSERT INTO attachments (id, account_id, content_type, size, sha256, sealed, \
             key_version, ciphertext, created_by, created_at) \
             VALUES ($1, $2, $3, $4, $5, true, $6, $7, $8, $9) \
             ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
        ))
        .bind(id)
        .bind(account)
        .bind(OCTET_STREAM)
        .bind(size)
        .bind(&stored.sha256)
        .bind(key_version)
        .bind(ciphertext)
        .bind(ctx.user.id)
        .bind(now)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(taken_id)?,
        Kind::Plain { name, content_type } => {
            insert_plain(&mut tx, ctx, id, name, content_type, size, &stored.sha256).await?
        }
    };
    let mut changes = Changes::new(account);
    changes.created("Attachment", id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(row)
}

/// Inserts under the first free name: `photo.png`, then `photo 1.png`,
/// `photo 2.png`, as Obsidian names pasted files.
async fn insert_plain(
    tx: &mut PgConnection,
    ctx: &AttachmentCtx,
    id: Uuid,
    name: &str,
    content_type: &str,
    size: i64,
    sha256: &str,
) -> Result<PgRow, ApiError> {
    let account = ctx.account.id;
    // Names are unique per workspace, so two uploads with one name wait
    // for each other here.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("attachment-names:{account}"))
        .execute(&mut *tx)
        .await?;
    let taken: Vec<String> = sqlx::query_scalar(
        "SELECT lower(name) FROM attachments WHERE account_id = $1 AND name IS NOT NULL",
    )
    .bind(account)
    .fetch_all(&mut *tx)
    .await?;
    let name = free_name(name, |candidate| taken.contains(&candidate.to_lowercase()));
    sqlx::query(&format!(
        "INSERT INTO attachments (id, account_id, name, content_type, size, sha256, sealed, \
         created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8) \
         ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(account)
    .bind(&name)
    .bind(content_type)
    .bind(size)
    .bind(sha256)
    .bind(ctx.user.id)
    .bind(time::now())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(taken_id)
}

fn taken_id() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "an attachment with that id already exists",
    )
}

fn too_large(files: &Files) -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        format!(
            "Files can be at most {} MB",
            files.max_bytes / (1024 * 1024)
        ),
    )
}

/// The bytes a workspace's files take: each distinct attachment once (a
/// file uploaded twice is stored once), sealed or not, plus its extension
/// files' ciphertext. Counted against `Files::workspace_bytes`.
pub(crate) async fn stored_bytes(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT (SELECT COALESCE(sum(size), 0) FROM \
           (SELECT DISTINCT ON (sha256) size FROM attachments WHERE account_id = $1) a)::bigint \
         + (SELECT COALESCE(sum(byte_size), 0) FROM extension_files WHERE account_id = $1)::bigint",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await
}

/// Takes the workspace's file quota lock until the transaction ends, so
/// uploads that would each fit alone are counted one after another, and
/// answers the 413 when `adding` more bytes would pass the limit.
pub(crate) async fn reserve(
    tx: &mut PgConnection,
    files: &Files,
    account: Uuid,
    adding: u64,
) -> Result<(), ApiError> {
    reserve_freeing(tx, files, account, adding, None).await
}

/// [`reserve`], less the bytes the plain attachment `replaces` takes, as
/// the workspace will once the device deletes it.
async fn reserve_freeing(
    tx: &mut PgConnection,
    files: &Files,
    account: Uuid,
    adding: u64,
    replaces: Option<Uuid>,
) -> Result<(), ApiError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("workspace-files:{account}"))
        .execute(&mut *tx)
        .await?;
    let used = stored_bytes(tx, account).await?;
    let freed = freed_by(tx, account, replaces).await?;
    check_quota(used.saturating_sub(freed), adding, files.workspace_bytes)
}

/// The bytes deleting the plain attachment `replaces` would free: its size,
/// unless another attachment of the workspace holds the same bytes.
async fn freed_by(
    conn: &mut PgConnection,
    account: Uuid,
    replaces: Option<Uuid>,
) -> Result<i64, sqlx::Error> {
    let Some(replaces) = replaces else {
        return Ok(0);
    };
    sqlx::query_scalar(
        "SELECT COALESCE((SELECT a.size FROM attachments a WHERE a.id = $1 AND a.account_id = $2 \
         AND NOT a.sealed AND NOT EXISTS (SELECT 1 FROM attachments b WHERE b.account_id = $2 \
         AND b.sha256 = a.sha256 AND b.id <> a.id)), 0)::bigint",
    )
    .bind(replaces)
    .bind(account)
    .fetch_one(&mut *conn)
    .await
}

/// The 413 for a workspace whose files, `used` bytes, would pass `limit`
/// with `adding` more.
fn check_quota(used: i64, adding: u64, limit: u64) -> Result<(), ApiError> {
    if u64::try_from(used).unwrap_or(0).saturating_add(adding) <= limit {
        return Ok(());
    }
    const MB: u64 = 1024 * 1024;
    let size = if limit.is_multiple_of(1024 * MB) {
        format!("{} GB", limit / (1024 * MB))
    } else {
        format!("{} MB", limit / MB)
    };
    Err(ApiError::with(
        StatusCode::PAYLOAD_TOO_LARGE,
        json!({
            "error": format!(
                "This workspace's files would pass its {size} limit. Delete some files to make room."
            ),
            "used": used,
            "limit": limit,
        }),
    ))
}

fn store_error(e: object_store::Error) -> ApiError {
    tracing::error!(error = %e, "file store");
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "file storage is unavailable; try again later",
    )
}

/// Serialises writes to one stored object: an upload making it and a
/// delete removing it.
async fn lock(conn: &mut PgConnection, account: Uuid, sha256: &str) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("attachment:{account}:{sha256}"))
        .execute(&mut *conn)
        .await?;
    Ok(())
}

async fn find(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<PgRow>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {COLUMNS} FROM attachments WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
}

fn path_id(id: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(id).map_err(|_| ApiError::not_found())
}

/// The file itself.
async fn show(
    ctx: AttachmentCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let row = find(&mut conn, ctx.account.id, path_id(&id)?)
        .await?
        .ok_or_else(ApiError::not_found)?;
    drop(conn);
    serve(&state.files, ctx.account.id, &row).await
}

/// The bytes of a stored attachment with headers that keep a browser from
/// running them: only raster images are shown inline, everything else is
/// a download, never sniffed and sandboxed if opened.
pub(crate) async fn serve(files: &Files, account: Uuid, row: &PgRow) -> Result<Response, ApiError> {
    let sha256: String = row.try_get("sha256")?;
    let size: i64 = row.try_get("size")?;
    let stream = files
        .get(account, &sha256)
        .await
        .map_err(store_error)?
        .ok_or_else(ApiError::not_found)?;
    let stored_type: String = row.try_get("content_type")?;
    let name = row
        .try_get::<Option<String>, _>("name")?
        .unwrap_or_else(|| {
            row.try_get::<Uuid, _>("id")
                .map(|id| id.to_string())
                .unwrap_or_default()
        });
    let inline = INLINE_TYPES.contains(&stored_type.as_str());
    let mut response = Body::from_stream(stream).into_response();
    let headers = response.headers_mut();
    let shown_type = if stored_type.starts_with("text/") || stored_type.contains("html") {
        // Text is shown as text, never as a page of this origin.
        "text/plain; charset=utf-8".to_owned()
    } else {
        stored_type
    };
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&shown_type).unwrap_or(HeaderValue::from_static(OCTET_STREAM)),
    );
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(size));
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&disposition(inline, &name))
            .unwrap_or(HeaderValue::from_static("attachment")),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    // An attachment's bytes never change under its id.
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    Ok(response)
}

async fn destroy(
    ctx: AttachmentCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let account = ctx.account.id;
    let id = path_id(&id)?;
    let mut tx = state.pool.begin().await?;
    let sha256: String =
        sqlx::query_scalar("SELECT sha256 FROM attachments WHERE account_id = $1 AND id = $2")
            .bind(account)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::not_found)?;
    lock(&mut tx, account, &sha256).await?;
    let deleted = sqlx::query("DELETE FROM attachments WHERE account_id = $1 AND id = $2")
        .bind(account)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    let shared: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM attachments WHERE account_id = $1 AND sha256 = $2)",
    )
    .bind(account)
    .bind(&sha256)
    .fetch_one(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    changes.deleted("Attachment", id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    // After the commit: bytes left without a row are better than a row
    // without bytes. One left behind here goes in the next sweep.
    if !shared && let Err(e) = delete_unused(&state.pool, &state.files, account, &sha256).await {
        tracing::warn!(error = %e, "attachment bytes left for the sweep");
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes the stored bytes unless an attachment names them, under the
/// lock an upload of the same bytes takes.
async fn delete_unused(
    pool: &PgPool,
    files: &Files,
    account: Uuid,
    sha256: &str,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    lock(&mut tx, account, sha256)
        .await
        .map_err(|e| e.to_string())?;
    let named: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM attachments WHERE account_id = $1 AND sha256 = $2)",
    )
    .bind(account)
    .bind(sha256)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if !named {
        files
            .delete(account, sha256)
            .await
            .map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())
}

/// How old an upload's temporary object must be before the sweep takes
/// it: far longer than any upload runs.
const STALE_UPLOAD_HOURS: i64 = 24;

/// Deletes stored bytes no attachment names (a delete whose clean-up
/// failed, a workspace that is gone) and uploads that never finished.
pub(crate) async fn sweep(pool: &PgPool, files: &Files) -> Result<(), String> {
    let stale = chrono::Utc::now() - chrono::TimeDelta::hours(STALE_UPLOAD_HOURS);
    for (key, written) in files.list(None).await.map_err(|e| e.to_string())? {
        let mut parts = key.splitn(2, '/');
        let (Some(account), Some(rest)) = (parts.next(), parts.next()) else {
            continue;
        };
        let Ok(account) = Uuid::parse_str(account) else {
            continue;
        };
        let result = if rest.starts_with("uploads/") {
            if written >= stale {
                continue;
            }
            files.remove(&key).await.map_err(|e| e.to_string())
        } else {
            delete_unused(pool, files, account, rest).await
        };
        if let Err(e) = result {
            tracing::warn!(error = %e, key, "file sweep");
        }
    }
    Ok(())
}

/// Deletes every stored object of a workspace that was just deleted.
pub(crate) async fn delete_workspace_files(files: &Files, account: Uuid) {
    let keys = match files.list(Some(account)).await {
        Ok(keys) => keys,
        Err(e) => {
            tracing::warn!(error = %e, "workspace files left for the sweep");
            return;
        }
    };
    for (key, _) in keys {
        if let Err(e) = files.remove(&key).await {
            tracing::warn!(error = %e, key, "workspace file left for the sweep");
        }
    }
}

/// A file name `![[name]]` can find: characters links and file systems
/// cannot hold become `-`, no leading dot, at most 200 characters.
fn clean_name(name: &str) -> Option<String> {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '[' | ']' | '#' | '^' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim_start_matches('.').trim();
    if cleaned.is_empty() {
        return None;
    }
    let (stem, ext) = split_extension(cleaned);
    let room = MAX_NAME_CHARS.saturating_sub(ext.chars().count());
    let stem: String = stem.chars().take(room).collect();
    Some(format!("{}{ext}", stem.trim_end()))
}

/// `("photo", ".png")`; the extension is empty when there is none.
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 && name.len() - at <= 10 => name.split_at(at),
        _ => (name, ""),
    }
}

fn free_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.to_owned();
    }
    let (stem, ext) = split_extension(name);
    (1..)
        .map(|n| format!("{stem} {n}{ext}"))
        .find(|candidate| !taken(candidate))
        .unwrap_or_default()
}

/// The request's `Content-Type` without parameters, if it names a type.
fn content_type(headers: &HeaderMap) -> String {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            v.split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
        })
        .filter(|v| {
            let mut parts = v.splitn(2, '/');
            let ok = |s: Option<&str>| {
                s.is_some_and(|s| {
                    !s.is_empty()
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b))
                })
            };
            ok(parts.next()) && ok(parts.next())
        })
        .unwrap_or_else(|| OCTET_STREAM.to_owned())
}

/// RFC 6266, with an ASCII fallback for older clients.
fn disposition(inline: bool, name: &str) -> String {
    let kind = if inline { "inline" } else { "attachment" };
    let ascii: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() && c != '"' && c != '\\' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded: String = name
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"!#$&+-.^_`|~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    format!("{kind}; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned_for_wikilinks() {
        assert_eq!(clean_name("  photo.png ").as_deref(), Some("photo.png"));
        assert_eq!(
            clean_name("a/b:c|d[1]#x^.png").as_deref(),
            Some("a-b-c-d-1--x-.png")
        );
        assert_eq!(clean_name(".env").as_deref(), Some("env"));
        assert_eq!(clean_name("..."), None);
        assert_eq!(clean_name("   "), None);
        let long = format!("{}.jpeg", "x".repeat(300));
        let cleaned = clean_name(&long).unwrap();
        assert_eq!(cleaned.chars().count(), 200);
        assert!(cleaned.ends_with("x.jpeg"));
    }

    #[test]
    fn a_clash_gets_the_next_number_before_the_extension() {
        let taken = ["photo.png", "photo 1.png", "notes"];
        let is_taken = |n: &str| taken.contains(&n);
        assert_eq!(free_name("photo.png", is_taken), "photo 2.png");
        assert_eq!(free_name("notes", is_taken), "notes 1");
        assert_eq!(free_name("other.png", is_taken), "other.png");
        assert_eq!(
            free_name("archive.tar.gz", |n| n == "archive.tar.gz"),
            "archive.tar 1.gz"
        );
    }

    #[test]
    fn content_type_keeps_only_a_media_type() {
        let with = |value: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_str(value).unwrap());
            content_type(&headers)
        };
        assert_eq!(with("Image/PNG"), "image/png");
        assert_eq!(with("text/plain; charset=utf-8"), "text/plain");
        assert_eq!(with("image/svg+xml"), "image/svg+xml");
        assert_eq!(with("nonsense"), OCTET_STREAM);
        assert_eq!(with("a/b c"), OCTET_STREAM);
        assert_eq!(content_type(&HeaderMap::new()), OCTET_STREAM);
    }

    #[test]
    fn only_raster_images_are_inline() {
        assert!(INLINE_TYPES.contains(&"image/png"));
        assert!(!INLINE_TYPES.contains(&"image/svg+xml"));
        assert!(!INLINE_TYPES.contains(&"text/html"));
        assert_eq!(
            disposition(true, "photo 1.png"),
            "inline; filename=\"photo 1.png\"; filename*=UTF-8''photo%201.png"
        );
        assert_eq!(
            disposition(false, "résumé \"v2\".pdf"),
            "attachment; filename=\"r_sum_ _v2_.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22v2%22.pdf"
        );
    }
}
