//! `/extensions/:extension_id/files[/:id]` (`Api::V1::ExtensionFilesController`):
//! files an extension stores, such as a person's photo. The device encrypts
//! each one, so the server keeps and returns the ciphertext as sent, in the
//! `extension_files` table, and never reads it.
use aquamarine_core::crypto;
use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use super::extension_records::require_extension_data_scope;
use super::extensions;
use super::identity::deleted::needs_file;
use crate::auth::{Controller, Ctx, Rule, Storage, read_verb};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct ExtensionFilesController;

impl Controller for ExtensionFilesController {
    const PATH: &'static str = "extension_files";
    // `ExtensionDataAccess` replaces the scope check, so key tokens get
    // through too.
    const READ: Rule = Rule::Own;
    const WRITE: Rule = Rule::Own;
    const KEY_TOKENS: bool = true;
    // The device sends only ciphertext.
    const STORAGE: Storage = Storage::Sealed;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/extensions/{extension_id}/files",
            post(create).layer(DefaultBodyLimit::max(MAX_CIPHERTEXT_BYTES + 4096)),
        )
        .route(
            "/extensions/{extension_id}/files/{id}",
            get(show).delete(destroy),
        )
}

/// 10 MB, as `files.put` in `clients/app/src/extensions/host.ts` allows.
const MAX_BYTES: usize = 10 * 1024 * 1024;
/// Base64 adds a third, plus the version, IV, tag and the image's type.
const MAX_CIPHERTEXT_BYTES: usize = MAX_BYTES * 4 / 3 + 256;
const MAX_PER_EXTENSION: i64 = 5000;

/// The request after `require_extension_data_scope` and `set_install`.
struct Access {
    ctx: Ctx<ExtensionFilesController>,
    extension_id: String,
    id: Option<String>,
}

impl FromRequestParts<AppState> for Access {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let Path(mut segments) =
            Path::<std::collections::HashMap<String, String>>::from_request_parts(parts, state)
                .await
                .map_err(|_| ApiError::not_found())?;
        let extension_id = segments.remove("extension_id").unwrap_or_default();
        if !extensions::routable(&extension_id) {
            return Err(ApiError::not_found());
        }
        let ctx = Ctx::<ExtensionFilesController>::from_request_parts(parts, state).await?;
        require_extension_data_scope(&ctx, &extension_id, read_verb(&parts.method))?;
        let mut conn = state.pool.acquire().await?;
        let install = extensions::find(&mut conn, ctx.account.id, &extension_id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        if install.own() {
            return Err(ApiError::unprocessable(
                "a collection made without an extension keeps no files",
            ));
        }
        Ok(Self {
            ctx,
            extension_id,
            id: segments.remove("id"),
        })
    }
}

fn json(row: &PgRow, access: &Access, ciphertext: bool) -> Result<Value, sqlx::Error> {
    let created_at: NaiveDateTime = row.try_get("created_at")?;
    let mut out = json!({
        "id": row.try_get::<Uuid, _>("id")?.to_string(),
        "byte_size": row.try_get::<i32, _>("byte_size")?,
        "created_at": time::json(created_at, access.ctx.zone),
    });
    if ciphertext {
        out["ciphertext"] = json!(row.try_get::<String, _>("ciphertext")?);
    }
    Ok(out)
}

/// `files.find(params[:id])`.
fn file_id(access: &Access) -> Result<Uuid, ApiError> {
    access
        .id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(ApiError::not_found)
}

async fn show(access: Access, State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let row = sqlx::query(
        "SELECT id, byte_size, created_at, ciphertext FROM extension_files \
         WHERE account_id = $1 AND extension_id = $2 AND id = $3",
    )
    .bind(access.ctx.account.id)
    .bind(&access.extension_id)
    .bind(file_id(&access)?)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Json(json(&row, &access, true)?))
}

/// `POST .../files`: the device names the id, which the ciphertext is
/// bound to.
async fn create(
    access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let id = super::sealed::client_id(&params)?;
    let ciphertext = params::to_s(params.require("ciphertext")?);

    let mut tx = state.pool.begin().await?;
    // A retry with an id already taken answers as one, even when the
    // extension or the workspace is full by now.
    let taken: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM extension_files WHERE id = $1)")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if taken {
        return Err(taken_id());
    }
    let mut errors = Vec::new();
    if ciphertext.len() > MAX_CIPHERTEXT_BYTES {
        errors.push("Ciphertext is larger than 10 MB".to_string());
    } else if !crypto::well_formed(&ciphertext) {
        errors.push("Ciphertext is not an encrypted value".to_string());
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM extension_files WHERE account_id = $1 AND extension_id = $2",
    )
    .bind(access.ctx.account.id)
    .bind(&access.extension_id)
    .fetch_one(&mut *tx)
    .await?;
    if count >= MAX_PER_EXTENSION {
        errors.push(format!("Extension holds {MAX_PER_EXTENSION} files already"));
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    super::attachments::reserve(
        &mut tx,
        &state.files,
        access.ctx.account.id,
        ciphertext.len() as u64,
    )
    .await?;
    let byte_size = i32::try_from(ciphertext.len()).map_err(|_| params::bad_request())?;
    let now = time::now();
    // The id is the primary key across every workspace, as in Rails.
    let row = sqlx::query(
        "INSERT INTO extension_files (id, account_id, extension_id, ciphertext, byte_size, \
         created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6) \
         ON CONFLICT (id) DO NOTHING RETURNING id, byte_size, created_at",
    )
    .bind(id)
    .bind(access.ctx.account.id)
    .bind(&access.extension_id)
    .bind(&ciphertext)
    .bind(byte_size)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(taken_id)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json(&row, &access, false)?)))
}

fn taken_id() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "a file with that id already exists")
}

/// `DELETE .../files/:id`. A file that Undo of a delete may still need goes
/// with what is kept for that Undo.
async fn destroy(access: Access, State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    let id = file_id(&access)?;
    let (account, extension) = (access.ctx.account.id, &access.extension_id);
    let mut conn = state.pool.acquire().await?;
    if needs_file(&mut conn, account, extension, id).await? {
        return Ok(StatusCode::NO_CONTENT);
    }
    let deleted = sqlx::query(
        "DELETE FROM extension_files WHERE account_id = $1 AND extension_id = $2 AND id = $3",
    )
    .bind(account)
    .bind(extension)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}
