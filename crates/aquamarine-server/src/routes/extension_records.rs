//! `/extensions/:extension_id/records/:collection` (`Api::V1::ExtensionRecordsController`):
//! the records of a collection an extension declares. `data` is encrypted
//! at rest, so filters and searches run here after decrypting, not in SQL.
//!
//! A client without an end-to-end encrypted collection's key gets and sends
//! `ciphertext` and `key_version` instead of `data`. A token that carries
//! the key reads and writes `data`, which is sealed under the collection's
//! current key on save.
use std::collections::HashMap;

use axum::extract::{FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use base64::alphabet::URL_SAFE;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use chrono::NaiveDateTime;
use serde_json::{Map, Value, json};
use sqlx::postgres::{PgArguments, PgRow};
use sqlx::query::Query;
use sqlx::{PgConnection, Postgres, Row};
use uuid::Uuid;

use super::extensions::{self, Install};
use crate::auth::{Controller, Ctx, Rule, read_verb};
use crate::changes::Changes;
use crate::json_schema::{self, ruby_eq, ruby_to_s};
use crate::key_ring::Keys;
use crate::params::{self, Params};
use crate::{ApiError, AppState, at_rest, preferences, time};

pub struct ExtensionRecordsController;

impl Controller for ExtensionRecordsController {
    const PATH: &'static str = "extension_records";
    // `ExtensionDataAccess` replaces the scope check (see `Access`).
    const READ: Rule = Rule::Own;
    const WRITE: Rule = Rule::Own;
    const KEY_TOKENS: bool = true;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/extensions/{extension_id}/records/{collection}",
            get(index).post(create),
        )
        .route(
            "/extensions/{extension_id}/records/{collection}/{id}",
            get(show).patch(update).delete(destroy),
        )
}

const RECORD: &str = "ExtensionRecord";
const MAX_BYTES: usize = 256 * 1024;
const MAX_CIPHERTEXT_BYTES: usize = MAX_BYTES * 4 / 3 + 64;
const MAX_PER_COLLECTION: i64 = 5000;
const LIST_LIMIT: i64 = 500;
/// `SealedRows::BATCH` and `MAX_STAMPS`.
const BATCH: usize = 100;
const MAX_STAMPS: i64 = 20_000;

const COLUMNS: &str =
    "id, extension_id, collection, data, ciphertext, key_version, created_at, updated_at";

/// The request after `set_install` and `require_collection_key`: who asks,
/// for which extension's collection, and the record id when there is one.
struct Access {
    ctx: Ctx<ExtensionRecordsController>,
    install: Install,
    collection: String,
    id: Option<String>,
    /// The collection's keys an aqm_ token carries.
    keys: Option<Keys>,
}

impl Access {
    /// The current key version when the request can seal data under it.
    fn sealing_version(&self) -> Option<i32> {
        let current = self
            .install
            .key_version(&self.collection)
            .and_then(Value::as_i64)
            .and_then(|v| i32::try_from(v).ok());
        self.keys
            .as_ref()
            .filter(|keys| keys.holds(current))
            .and(current)
    }
}

impl FromRequestParts<AppState> for Access {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let Path(mut segments) = Path::<HashMap<String, String>>::from_request_parts(parts, state)
            .await
            .map_err(|_| ApiError::not_found())?;
        let extension_id = segments.remove("extension_id").unwrap_or_default();
        let collection = segments.remove("collection").unwrap_or_default();
        if !extensions::routable(&extension_id) {
            return Err(ApiError::not_found());
        }
        let ctx = Ctx::<ExtensionRecordsController>::from_request_parts(parts, state).await?;
        require_extension_data_scope(&ctx, &extension_id, read_verb(&parts.method))?;

        let mut conn = state.pool.acquire().await?;
        // The core install's collections are pages and calendar events,
        // which their own routes serve.
        let install = extensions::find(&mut conn, ctx.account.id, &extension_id)
            .await?
            .filter(|i| !i.core() && i.collection(&collection))
            .ok_or_else(ApiError::not_found)?;

        let keys = Keys::load(
            &mut conn,
            &ctx.session,
            ctx.account.id,
            &extension_id,
            &collection,
        )
        .await?;
        let access = Self {
            ctx,
            install,
            collection,
            id: segments.remove("id"),
            keys,
        };
        // A token that carries keys reaches only the collections it has
        // the current key for.
        if access.keys.is_some()
            && !(access.install.encrypted(&access.collection) && access.sealing_version().is_some())
        {
            return Err(ApiError::forbidden(format!(
                "this token does not carry the key for {extension_id}'s {}",
                access.collection
            )));
        }
        Ok(access)
    }
}

/// `ExtensionDataAccess#require_extension_data_scope`.
pub(crate) fn require_extension_data_scope<C>(
    ctx: &Ctx<C>,
    extension_id: &str,
    read: bool,
) -> Result<(), ApiError> {
    let session = &ctx.session;
    if session.full() {
        return Ok(());
    }
    if session.kind() == "extension" {
        if session.extension_id() == Some(extension_id) {
            return Ok(());
        }
        return Err(ApiError::forbidden(
            "an extension's token reaches only its own records and files",
        ));
    }
    let scope = if read {
        "read:extensions"
    } else {
        "write:extensions"
    };
    if session.allows(scope) {
        return Ok(());
    }
    Err(ApiError::with(
        StatusCode::FORBIDDEN,
        json!({ "error": format!("scope {scope} required"), "scopes": [scope] }),
    ))
}

/// `ExtensionRecord::Locked`.
fn locked(access: &Access) -> ApiError {
    ApiError::forbidden(format!(
        "{}'s {} are end-to-end encrypted, and this token does not carry their key",
        access.install.extension_id, access.collection
    ))
}

fn unprocessable(message: &str) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

/// `UUID` in the controller: 8-4-4-4-12 hex digits.
pub(crate) fn uuid_text(text: &str) -> bool {
    let groups: Vec<&str> = text.split('-').collect();
    groups.len() == 5
        && groups
            .iter()
            .zip([8, 4, 4, 4, 12])
            .all(|(g, n)| g.len() == n && g.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Ruby's `to_i` on a parameter.
fn to_i(value: &Value) -> i64 {
    match value {
        Value::Number(_) | Value::String(_) => preferences::integer(value),
        _ => 0,
    }
}

struct Record {
    id: Uuid,
    extension_id: String,
    collection: String,
    data: Option<String>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
}

impl Record {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            extension_id: row.try_get("extension_id")?,
            collection: row.try_get("collection")?,
            data: row.try_get("data")?,
            ciphertext: row.try_get("ciphertext")?,
            key_version: row.try_get("key_version")?,
            created_at: row.try_get("created_at")?,
            updated_at: row.try_get("updated_at")?,
        })
    }

    fn sealed(&self) -> bool {
        self.ciphertext.as_deref().is_some_and(|c| !c.is_empty())
    }

    /// Whether the request can read the record's data: a plain record, or
    /// one sealed under a key the request's token carries.
    fn readable(&self, access: &Access) -> bool {
        !self.sealed()
            || access
                .keys
                .as_ref()
                .is_some_and(|keys| keys.holds(self.key_version))
    }

    /// `payload`: the data, decrypted at rest or opened with the token's key.
    fn payload(&self, access: &Access, key: &at_rest::Key) -> Result<Value, ApiError> {
        if self.sealed() {
            let clear = match (&access.keys, &self.ciphertext) {
                (Some(keys), Some(ciphertext)) => keys.open(self.id, self.key_version, ciphertext),
                _ => None,
            };
            let Some(clear) = clear else {
                return Err(locked(access));
            };
            return serde_json::from_str(&clear)
                .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error"));
        }
        let Some(stored) = self.data.as_deref().filter(|d| !d.is_empty()) else {
            return Ok(Value::Object(Map::new()));
        };
        let clear = key.decrypt(stored).map_err(|_| {
            tracing::error!(record = %self.id, "extension record data does not decrypt");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        serde_json::from_str(&clear).map_err(|_| {
            tracing::error!(record = %self.id, "extension record data is not JSON");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })
    }

    fn json(&self, access: &Access, key: &at_rest::Key) -> Result<Value, ApiError> {
        let zone = access.ctx.zone;
        let mut json = json!({
            "id": self.id.to_string(),
            "extension_id": self.extension_id,
            "collection": self.collection,
            "created_at": time::json(self.created_at, zone),
            "updated_at": time::json(self.updated_at, zone),
        });
        if self.readable(access) {
            json["data"] = self.payload(access, key)?;
        } else {
            json["ciphertext"] = json!(self.ciphertext);
            json["key_version"] = json!(self.key_version);
        }
        Ok(json)
    }
}

fn many(rows: &[PgRow], access: &Access, key: &at_rest::Key) -> Result<Vec<Value>, ApiError> {
    rows.iter()
        .map(|row| Record::from(row)?.json(access, key))
        .collect()
}

/// `records.find(params[:id])`.
async fn find(conn: &mut PgConnection, access: &Access) -> Result<Record, ApiError> {
    let id = access
        .id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(ApiError::not_found)?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM extension_records \
         WHERE account_id = $1 AND extension_id = $2 AND collection = $3 AND id = $4"
    ))
    .bind(access.ctx.account.id)
    .bind(&access.install.extension_id)
    .bind(&access.collection)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Record::from(&row)?)
}

/// `GET .../records/:collection`: `stamps` lists every encrypted record's
/// id and updated_at, `ids` reads only those records, and otherwise the
/// newest first, narrowed by `query` and `filter`.
async fn index(
    access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let scope =
        "FROM extension_records WHERE account_id = $1 AND extension_id = $2 AND collection = $3";
    if params.present("stamps") {
        let rows = scoped(
            &access,
            &format!(
                "SELECT id, updated_at {scope} AND ciphertext IS NOT NULL AND ciphertext <> '' \
             ORDER BY id LIMIT {MAX_STAMPS}"
            ),
        )
        .fetch_all(&state.pool)
        .await?;
        let stamps = rows
            .iter()
            .map(|row| {
                let at: NaiveDateTime = row.try_get("updated_at")?;
                Ok(json!({
                    "id": row.try_get::<Uuid, _>("id")?.to_string(),
                    "updated_at": at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string(),
                }))
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        return Ok(Json(Value::Array(stamps)));
    }
    if params.has("ids") {
        let text = params.get("ids").map(ruby_to_s).unwrap_or_default();
        let ids: Vec<Uuid> = text
            .split(',')
            .filter(|id| uuid_text(id))
            .take(BATCH)
            .filter_map(|id| Uuid::parse_str(id).ok())
            .collect();
        let rows = scoped(
            &access,
            &format!("SELECT {COLUMNS} {scope} AND id = ANY($4)"),
        )
        .bind(&ids)
        .fetch_all(&state.pool)
        .await?;
        return Ok(Json(Value::Array(many(&rows, &access, &state.at_rest)?)));
    }

    let filter = if params.present("filter") {
        let bad = || ApiError::new(StatusCode::BAD_REQUEST, "filter must be a JSON object");
        let text = params
            .get("filter")
            .and_then(Value::as_str)
            .ok_or_else(bad)?;
        match serde_json::from_str::<Value>(text).map_err(|_| bad())? {
            Value::Null => None,
            Value::Object(map) => Some(map),
            _ => return Err(bad()),
        }
    } else {
        None
    };
    let query = params.get("query").filter(|q| params::present(q));
    let ciphertext_only = access.install.encrypted(&access.collection) && access.keys.is_none();
    if ciphertext_only && (filter.is_some() || query.is_some()) {
        return Err(unprocessable(
            "an end-to-end encrypted collection is searched on the device",
        ));
    }

    let needle = query
        .map(|q| params::strip(&ruby_to_s(q)).to_lowercase())
        .filter(|n| !n.is_empty());
    let offset = params
        .get("offset")
        .map_or(0, to_i)
        .clamp(0, MAX_PER_COLLECTION);
    let limit = match params.get("limit") {
        None | Some(Value::Null | Value::Bool(false)) => LIST_LIMIT,
        Some(value) => to_i(value),
    }
    .clamp(1, LIST_LIMIT);
    let filter = filter.filter(|f| !f.is_empty());
    let order = "ORDER BY updated_at DESC, id DESC";
    if needle.is_none() && filter.is_none() {
        let rows = scoped(
            &access,
            &format!("SELECT {COLUMNS} {scope} {order} OFFSET $4 LIMIT $5"),
        )
        .bind(offset)
        .bind(limit.min(MAX_PER_COLLECTION - offset))
        .fetch_all(&state.pool)
        .await?;
        return Ok(Json(Value::Array(many(&rows, &access, &state.at_rest)?)));
    }

    let rows = scoped(
        &access,
        &format!("SELECT {COLUMNS} {scope} {order} LIMIT {MAX_PER_COLLECTION}"),
    )
    .fetch_all(&state.pool)
    .await?;
    let wanted = filter.map(Value::Object);
    let mut found = Vec::new();
    let mut skipped = 0;
    for row in &rows {
        let record = Record::from(row)?;
        let payload = record.payload(&access, &state.at_rest)?;
        if wanted.as_ref().is_some_and(|w| !contains(&payload, w)) {
            continue;
        }
        if let Some(needle) = &needle {
            let mut texts = Vec::new();
            strings(&payload, &mut texts);
            if !texts.iter().any(|t| t.to_lowercase().contains(needle)) {
                continue;
            }
        }
        if skipped < offset {
            skipped += 1;
            continue;
        }
        let mut json = json!({
            "id": record.id.to_string(),
            "extension_id": record.extension_id,
            "collection": record.collection,
            "created_at": time::json(record.created_at, access.ctx.zone),
            "updated_at": time::json(record.updated_at, access.ctx.zone),
        });
        json["data"] = payload;
        found.push(json);
        if found.len() as i64 == limit {
            break;
        }
    }
    Ok(Json(Value::Array(found)))
}

/// A query on the collection, `$1` to `$3` bound to its account,
/// extension and name.
fn scoped<'q>(access: &'q Access, sql: &'q str) -> Query<'q, Postgres, PgArguments> {
    sqlx::query(sql)
        .bind(access.ctx.account.id)
        .bind(&access.install.extension_id)
        .bind(&access.collection)
}

/// `ExtensionRecord.values`: every string in the data.
fn strings<'a>(node: &'a Value, out: &mut Vec<&'a str>) {
    match node {
        Value::Object(map) => map.values().for_each(|v| strings(v, out)),
        Value::Array(items) => items.iter().for_each(|v| strings(v, out)),
        Value::String(s) => out.push(s),
        _ => {}
    }
}

/// `ExtensionRecord.contains?`: Postgres's `@>`, where a list matches when
/// it holds every wanted item.
fn contains(value: &Value, wanted: &Value) -> bool {
    match wanted {
        Value::Object(wanted) => value.as_object().is_some_and(|value| {
            wanted
                .iter()
                .all(|(k, w)| value.get(k).is_some_and(|v| contains(v, w)))
        }),
        Value::Array(wanted) => value
            .as_array()
            .is_some_and(|items| wanted.iter().all(|w| items.iter().any(|v| contains(v, w)))),
        _ => ruby_eq(value, wanted),
    }
}

async fn show(access: Access, State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let record = find(&mut conn, &access).await?;
    Ok(Json(record.json(&access, &state.at_rest)?))
}

/// The controller's `data`: the `data` parameter, which must be an object.
fn data(params: &Params) -> Result<Map<String, Value>, ApiError> {
    match params.get("data") {
        Some(Value::Object(map)) => Ok(map.clone()),
        _ => Err(params::bad_request()),
    }
}

/// `ciphertext_is_acceptable`, as full messages.
fn ciphertext_problems(access: &Access, ciphertext: &str, key_version: i64) -> Option<String> {
    let install = &access.install;
    let collection = &access.collection;
    if !install.encrypted(collection) {
        return Some("Ciphertext is only for an end-to-end encrypted collection".into());
    }
    let current = install.key_version(collection).unwrap_or(&Value::Null);
    if current.as_i64() != Some(key_version) {
        return Some(format!(
            "Key version must be {}, the collection's current key",
            ruby_to_s(current)
        ));
    }
    if ciphertext.len() > MAX_CIPHERTEXT_BYTES {
        return Some("Ciphertext is larger than 256 KB".into());
    }
    if !well_formed(ciphertext) {
        return Some("Ciphertext is not an encrypted value".into());
    }
    None
}

/// `CollectionCrypto.well_formed?`: "v1.", a 12-byte IV and a body longer
/// than the 16-byte tag, each in URL-safe Base64.
pub(crate) fn well_formed(value: &str) -> bool {
    let decode = |text: &str| {
        let mut text = text.to_string();
        if !text.ends_with('=') && !text.len().is_multiple_of(4) {
            text.push_str(&"=".repeat(4 - text.len() % 4));
        }
        let engine = GeneralPurpose::new(
            &URL_SAFE,
            GeneralPurposeConfig::new()
                .with_decode_allow_trailing_bits(true)
                .with_decode_padding_mode(DecodePaddingMode::RequireCanonical),
        );
        engine.decode(text).ok().map(|bytes| bytes.len())
    };
    let mut parts = value.splitn(3, '.');
    let (version, iv, body) = (
        parts.next().unwrap_or(""),
        parts.next().unwrap_or(""),
        parts.next().unwrap_or(""),
    );
    version == "v1" && decode(iv) == Some(12) && decode(body).is_some_and(|n| n > 16)
}

/// `data_matches_schema` for data being saved, as full messages.
fn data_problems(access: &Access, payload: &Map<String, Value>) -> Vec<String> {
    let payload = Value::Object(payload.clone());
    if payload.to_string().len() > MAX_BYTES {
        return vec!["Data is larger than 256 KB".into()];
    }
    let schema = access
        .install
        .schema_for(&access.collection)
        .unwrap_or(&Value::Null);
    json_schema::problems(schema, &payload)
        .into_iter()
        .take(3)
        .map(|p| format!("Data {p}"))
        .collect()
}

/// `collection_has_room`.
async fn room_problem(
    conn: &mut PgConnection,
    access: &Access,
) -> Result<Option<String>, ApiError> {
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM extension_records \
         WHERE account_id = $1 AND extension_id = $2 AND collection = $3",
    )
    .bind(access.ctx.account.id)
    .bind(&access.install.extension_id)
    .bind(&access.collection)
    .fetch_one(&mut *conn)
    .await?;
    Ok((count >= MAX_PER_COLLECTION)
        .then(|| format!("Collection holds {MAX_PER_COLLECTION} records already")))
}

/// `match_current_key`: re-reads the collection's key version under a
/// share lock, so a write racing a move to a new key fails instead of
/// storing plain text or ciphertext under a dropped key.
async fn match_current_key(
    conn: &mut PgConnection,
    access: &Access,
    key_version: Option<i64>,
) -> Result<(), ApiError> {
    let current: Option<Option<Value>> = sqlx::query_scalar(
        "SELECT encrypted_collections -> $3 FROM extension_installs \
         WHERE account_id = $1 AND extension_id = $2 FOR SHARE",
    )
    .bind(access.ctx.account.id)
    .bind(&access.install.extension_id)
    .bind(&access.collection)
    .fetch_optional(&mut *conn)
    .await?;
    let current = current.flatten().filter(|v| !v.is_null());
    let matches = match (&current, key_version) {
        (Some(current), Some(version)) => current.as_i64() == Some(version),
        (Some(_), None) => false,
        (None, version) => version.is_none(),
    };
    if matches {
        return Ok(());
    }
    Err(ApiError::forbidden(format!(
        "{}'s {} moved to a new key while this was saved; read them again and retry",
        access.install.extension_id, access.collection
    )))
}

/// The ciphertext and key version a keyless client sends.
fn sealed(params: &Params) -> (String, i64) {
    let ciphertext = params.get("ciphertext").map(ruby_to_s).unwrap_or_default();
    let key_version = params.get("key_version").map_or(0, to_i);
    (ciphertext, key_version)
}

/// `require_key_for_payload`: data for an end-to-end encrypted collection
/// is sealed under its current key, which the request must carry. Answers
/// that key version, or `None` for a plain collection.
fn sealing(access: &Access) -> Result<Option<i32>, ApiError> {
    if !access.install.encrypted(&access.collection) {
        return Ok(None);
    }
    access
        .sealing_version()
        .map(Some)
        .ok_or_else(|| locked(access))
}

/// `encrypt_payload`.
fn seal(access: &Access, id: Uuid, version: i32, payload: &str) -> Result<String, ApiError> {
    let keys = access.keys.as_ref().ok_or_else(|| locked(access))?;
    keys.seal(id, version, payload)
}

fn key_version_column(version: i64) -> Result<i32, ApiError> {
    i32::try_from(version)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error"))
}

/// `POST .../records/:collection`: `data`, or `ciphertext` and
/// `key_version` with the record's `id`.
async fn create(
    access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let mut tx = state.pool.begin().await?;
    let row = if params.has("ciphertext") {
        let id = params.get("id").map(ruby_to_s).unwrap_or_default();
        if !uuid_text(&id) {
            return Err(params::bad_request());
        }
        let id = Uuid::parse_str(&id).map_err(|_| params::bad_request())?;
        let (ciphertext, key_version) = sealed(&params);
        let mut errors: Vec<String> = ciphertext_problems(&access, &ciphertext, key_version)
            .into_iter()
            .collect();
        errors.extend(room_problem(&mut tx, &access).await?);
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        match_current_key(&mut tx, &access, Some(key_version)).await?;
        let now = time::now();
        sqlx::query(&format!(
            "INSERT INTO extension_records (id, account_id, extension_id, collection, ciphertext, \
             key_version, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $7) \
             ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
        ))
        .bind(id)
        .bind(access.ctx.account.id)
        .bind(&access.install.extension_id)
        .bind(&access.collection)
        .bind(&ciphertext)
        .bind(key_version_column(key_version)?)
        .bind(now)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| {
            ApiError::new(StatusCode::CONFLICT, "a record with that id already exists")
        })?
    } else {
        let payload = data(&params)?;
        let sealing = sealing(&access)?;
        let mut errors = data_problems(&access, &payload);
        errors.extend(room_problem(&mut tx, &access).await?);
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let id = Uuid::new_v4();
        let payload = Value::Object(payload).to_string();
        let (data, ciphertext, key_version) = match sealing {
            Some(version) => (
                None,
                Some(seal(&access, id, version, &payload)?),
                Some(version),
            ),
            None => (Some(state.at_rest.encrypt(&payload)), None, None),
        };
        match_current_key(&mut tx, &access, key_version.map(i64::from)).await?;
        let now = time::now();
        sqlx::query(&format!(
            "INSERT INTO extension_records (id, account_id, extension_id, collection, data, \
             ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING {COLUMNS}"
        ))
        .bind(id)
        .bind(access.ctx.account.id)
        .bind(&access.install.extension_id)
        .bind(&access.collection)
        .bind(data)
        .bind(ciphertext)
        .bind(key_version)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?
    };
    let record = Record::from(&row)?;
    let mut changes = Changes::new(access.ctx.account.id);
    changes.created(RECORD, record.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((
        StatusCode::CREATED,
        Json(record.json(&access, &state.at_rest)?),
    ))
}

/// `PATCH .../records/:collection/:id`: merges the given fields into the
/// data, a field sent as null being removed. Ciphertext replaces the whole
/// record.
async fn update(
    access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let record = find(&mut tx, &access).await?;
    let now = time::now();
    let row = if params.has("ciphertext") {
        let (ciphertext, key_version) = sealed(&params);
        if let Some(error) = ciphertext_problems(&access, &ciphertext, key_version) {
            return Err(params::invalid(&[error]));
        }
        let same = record.data.is_none()
            && record.ciphertext.as_deref() == Some(ciphertext.as_str())
            && record.key_version.map(i64::from) == Some(key_version);
        if same {
            None
        } else {
            match_current_key(&mut tx, &access, Some(key_version)).await?;
            Some(
                sqlx::query(&format!(
                    "UPDATE extension_records SET data = NULL, ciphertext = $2, key_version = $3, \
                     updated_at = $4 WHERE id = $1 RETURNING {COLUMNS}"
                ))
                .bind(record.id)
                .bind(&ciphertext)
                .bind(key_version_column(key_version)?)
                .bind(now)
                .fetch_one(&mut *tx)
                .await?,
            )
        }
    } else {
        let before = record.payload(&access, &state.at_rest)?;
        let mut payload = match &before {
            Value::Object(map) => map.clone(),
            _ => Map::new(),
        };
        payload.extend(data(&params)?);
        payload.retain(|_, v| !v.is_null());
        let sealing = sealing(&access)?;
        let errors = data_problems(&access, &payload);
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let payload = Value::Object(payload);
        if let Some(version) = sealing {
            // Sealed data is saved again under a fresh IV, changed or not.
            let ciphertext = seal(&access, record.id, version, &payload.to_string())?;
            match_current_key(&mut tx, &access, Some(i64::from(version))).await?;
            Some(
                sqlx::query(&format!(
                    "UPDATE extension_records SET data = NULL, ciphertext = $2, key_version = $3, \
                     updated_at = $4 WHERE id = $1 RETURNING {COLUMNS}"
                ))
                .bind(record.id)
                .bind(ciphertext)
                .bind(version)
                .bind(now)
                .fetch_one(&mut *tx)
                .await?,
            )
        } else if payload == before {
            None
        } else {
            match_current_key(&mut tx, &access, None).await?;
            Some(
                sqlx::query(&format!(
                    "UPDATE extension_records SET data = $2, updated_at = $3 WHERE id = $1 \
                     RETURNING {COLUMNS}"
                ))
                .bind(record.id)
                .bind(state.at_rest.encrypt(&payload.to_string()))
                .bind(now)
                .fetch_one(&mut *tx)
                .await?,
            )
        }
    };
    let record = match row {
        Some(row) => Record::from(&row)?,
        None => record,
    };
    let mut changes = Changes::new(access.ctx.account.id);
    changes.updated(RECORD, record.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(record.json(&access, &state.at_rest)?))
}

async fn destroy(access: Access, State(state): State<AppState>) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let record = find(&mut tx, &access).await?;
    sqlx::query("DELETE FROM extension_records WHERE id = $1")
        .bind(record.id)
        .execute(&mut *tx)
        .await?;
    let mut changes = Changes::new(access.ctx.account.id);
    changes.deleted(RECORD, record.id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_match_like_postgres_containment() {
        let data =
            json!({ "name": "Lee", "tags": ["a", "b"], "age": 30, "home": { "city": "Oslo" } });
        assert!(contains(&data, &json!({ "tags": ["b"] })));
        assert!(contains(&data, &json!({ "age": 30.0, "home": {} })));
        assert!(!contains(&data, &json!({ "tags": ["c"] })));
        assert!(!contains(&data, &json!({ "missing": null })));
    }

    #[test]
    fn ciphertext_must_look_like_collection_crypto_output() {
        let iv = "AAAAAAAAAAAAAAAA";
        let body = "AAAAAAAAAAAAAAAAAAAAAAAA";
        assert!(well_formed(&format!("v1.{iv}.{body}")));
        assert!(!well_formed(&format!("v2.{iv}.{body}")));
        assert!(!well_formed(&format!("v1.{iv}.AAAAAAAAAAAAAAAAAAAAAA")));
        assert!(!well_formed("v1"));
        assert!(uuid_text("0f8fad5b-d9cb-469f-a165-70867728950E"));
        assert!(!uuid_text("0f8fad5bd9cb469fa16570867728950e"));
    }
}
