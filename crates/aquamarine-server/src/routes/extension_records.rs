//! `/extensions/:extension_id/records/:collection` (`Api::V1::ExtensionRecordsController`):
//! the records of a collection an extension declares. `data` is encrypted
//! at rest, so filters and searches run here after decrypting, not in SQL.
//!
//! A client without an end-to-end encrypted collection's key gets and sends
//! `ciphertext` and `key_version` instead of `data`. A token that carries
//! the key reads and writes `data`, which is sealed under the collection's
//! current key on save.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use aquamarine_core::identity::{self, Merges};
use axum::extract::{FromRequestParts, Path, State};
use axum::http::request::Parts;
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use base64::alphabet::URL_SAFE;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use futures_util::TryStreamExt;
use serde_json::{Map, Value, json};
use sqlx::postgres::{PgArguments, PgRow};
use sqlx::query::Query;
use sqlx::{FromRow, PgConnection, Postgres, Row};
use tokio::sync::{Semaphore, mpsc};
use uuid::Uuid;

use super::collections;
use super::extensions::{self, Install};
use super::goal_keeper;
use super::identity::deleted::bring_back;
use super::identity::{self as merges, RECORD_SHOWN};
use crate::auth::{Controller, Ctx, Rule, Storage, read_verb, reads_decrypted_notes};
use crate::changes::Changes;
use crate::json_schema::{self, ruby_eq, ruby_to_s};
use crate::key_ring::Keys;
use crate::params::{self, Params};
use crate::{ApiError, AppState, at_rest, encryption, preferences, tags, time};

pub struct ExtensionRecordsController;

impl Controller for ExtensionRecordsController {
    const PATH: &'static str = "extension_records";
    // `ExtensionDataAccess` replaces the scope check (see `Access`).
    const READ: Rule = Rule::Own;
    const WRITE: Rule = Rule::Own;
    const KEY_TOKENS: bool = true;
    // `Access` checks the collection.
    const STORAGE: Storage = Storage::Sealed;
    // `Access` lets a runner read end-to-end encrypted collections only.
    const RUNNER_READ: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/extensions/{extension_id}/records/{collection}",
            get(index).post(create_record),
        )
        .route(
            "/extensions/{extension_id}/records/{collection}/{id}",
            get(show).patch(update).delete(destroy_record),
        )
}

use crate::changes::EXTENSION_RECORD as RECORD;
const MAX_BYTES: usize = 256 * 1024;
const MAX_CIPHERTEXT_BYTES: usize = MAX_BYTES * 4 / 3 + 64;
const MAX_PER_COLLECTION: i64 = 5000;
pub(crate) const LIST_LIMIT: i64 = 500;
/// `SealedRows::BATCH` and `MAX_STAMPS`.
const BATCH: usize = 100;
const MAX_STAMPS: i64 = 20_000;

macro_rules! tag_names {
    () => {
        "ARRAY(SELECT t.name::text FROM taggings tg JOIN tags t ON t.id = tg.tag_id \
         WHERE tg.taggable_type = 'ExtensionRecord' AND tg.taggable_id = extension_records.id \
         ORDER BY tg.created_at, tg.id) AS tags"
    };
}

/// A record's tag names, oldest first. Tags stay out of the sealed data, as
/// a page's do, so they are listed and counted with the workspace's others.
pub(crate) const TAG_NAMES: &str = tag_names!();

const COLUMNS: &str = concat!(
    "id, extension_id, collection, data, ciphertext, key_version, created_at, updated_at, \
     untrusted, ",
    tag_names!()
);

/// `$4`, when not null, keeps the records carrying the tag of that name.
const TAGGED: &str = "AND ($4::text IS NULL OR id IN (SELECT tg.taggable_id FROM taggings tg \
    JOIN tags t ON t.id = tg.tag_id WHERE tg.taggable_type = 'ExtensionRecord' \
    AND t.account_id = $1 AND t.name = $4))";

/// One collection of an install as a request or an MCP tool reaches it:
/// `install.records(collection)` with the request's key ring.
pub(crate) struct Records {
    pub(crate) account_id: Uuid,
    pub(crate) zone: Tz,
    pub(crate) install: Install,
    pub(crate) collection: String,
    /// The collection's keys an aqm_ token carries.
    pub(crate) keys: Option<Keys>,
    pub(crate) at_rest: at_rest::Key,
    /// The workspace's merges, which what is read here follows. Empty where
    /// only stored data or a title is read.
    pub(crate) merges: Arc<Merges>,
}

impl Records {
    /// The collection's current key version.
    pub(crate) fn current_version(&self) -> Option<i32> {
        self.install
            .key_version(&self.collection)
            .and_then(Value::as_i64)
            .and_then(|v| i32::try_from(v).ok())
    }

    /// The current key version when the request can seal data under it.
    pub(crate) fn sealing_version(&self) -> Option<i32> {
        let current = self.current_version();
        self.keys
            .as_ref()
            .filter(|keys| keys.holds(current))
            .and(current)
    }

    /// A query on the collection, `$1` to `$3` bound to its account,
    /// extension and name.
    fn scoped<'q>(&'q self, sql: &'q str) -> Query<'q, Postgres, PgArguments> {
        sqlx::query(sql)
            .bind(self.account_id)
            .bind(&self.install.extension_id)
            .bind(&self.collection)
    }
}

/// The request after `set_install` and `require_collection_key`: the
/// collection, and the record id when there is one.
struct Access {
    records: Records,
    id: Option<String>,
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
        let runner = ctx.session.runner();
        if !runner {
            require_extension_data_scope(&ctx, &extension_id, read_verb(&parts.method))?;
        }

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
        let records = Records {
            account_id: ctx.account.id,
            zone: ctx.zone,
            install,
            collection,
            keys,
            at_rest: state.at_rest.clone(),
            merges: Arc::new(merges::standing(&mut conn, ctx.account.id).await?),
        };
        // A runner opens records itself, so it gets only ciphertext.
        if runner && !records.install.encrypted(&records.collection) {
            return Err(ApiError::forbidden(
                "a runner reads only end-to-end encrypted records",
            ));
        }
        if matches!(parts.method, Method::POST | Method::PATCH)
            && records.install.waits_for_key(&records.collection)
        {
            return Err(locked(&records));
        }
        // A token that carries keys reaches only the collections it has
        // the current key for.
        if records.keys.is_some()
            && !(records.install.encrypted(&records.collection)
                && records.sealing_version().is_some())
        {
            return Err(ApiError::forbidden(format!(
                "this token does not carry the key for {extension_id}'s {}",
                records.collection
            )));
        }
        if matches!(parts.method, Method::POST | Method::PATCH)
            && !records.install.encrypted(&records.collection)
            && reads_decrypted_notes(&mut conn, &ctx.session, ctx.account.id).await?
        {
            return Err(ApiError::forbidden(format!(
                "notes are end-to-end encrypted, so {extension_id}'s {} must be encrypted before this token writes to it",
                records.collection
            )));
        }
        Ok(Self {
            records,
            id: segments.remove("id"),
        })
    }
}

/// `ExtensionDataAccess#require_extension_data_scope`.
pub(crate) fn require_extension_data_scope<C>(
    ctx: &Ctx<C>,
    extension_id: &str,
    read: bool,
) -> Result<(), ApiError> {
    let session = &ctx.session;
    // Before `full()`, so that an extension's token without scopes still
    // reaches only its own records.
    if session.kind() == "extension" {
        if session.extension_id() == Some(extension_id) {
            return Ok(());
        }
        return Err(ApiError::forbidden(
            "an extension's token reaches only its own records and files",
        ));
    }
    if session.full() {
        return Ok(());
    }
    let scope = if read {
        "read:extensions"
    } else {
        "write:extensions"
    };
    let narrow = crate::auth::extension_scope(scope, extension_id);
    match session.grant(&narrow) {
        crate::auth::Grant::Allowed => return Ok(()),
        crate::auth::Grant::Suggest => return Err(session.refusal(&[&narrow])),
        crate::auth::Grant::Denied => {}
    }
    Err(ApiError::with(
        StatusCode::FORBIDDEN,
        json!({ "error": format!("scope {scope} required"), "scopes": [scope] }),
    ))
}

/// `ExtensionRecord::Locked`.
fn locked(records: &Records) -> ApiError {
    if records.install.waits_for_key(&records.collection) {
        return ApiError::forbidden(records.install.waiting());
    }
    ApiError::forbidden(format!(
        "{}'s {} are end-to-end encrypted, and this token does not carry their key",
        records.install.extension_id, records.collection
    ))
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
pub(crate) fn to_i(value: &Value) -> i64 {
    match value {
        Value::Number(_) | Value::String(_) => preferences::integer(value),
        _ => 0,
    }
}

/// The first `BATCH` well-formed ids of a comma-separated list.
pub(crate) fn batch_ids(text: &str) -> Vec<Uuid> {
    text.split(',')
        .filter(|id| uuid_text(id))
        .take(BATCH)
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect()
}

/// Each row's id and `updated_at` to the microsecond, as `stamps` lists
/// sealed rows.
pub(crate) fn stamps(rows: &[PgRow]) -> Result<Value, sqlx::Error> {
    let stamps = rows
        .iter()
        .map(|row| {
            let at: NaiveDateTime = row.try_get("updated_at")?;
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?.to_string(),
                "updated_at": at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string(),
            }))
        })
        .collect::<Result<_, sqlx::Error>>()?;
    Ok(Value::Array(stamps))
}

#[derive(sqlx::FromRow)]
pub(crate) struct Record {
    pub(crate) id: Uuid,
    pub(crate) extension_id: String,
    pub(crate) collection: String,
    data: Option<String>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    created_at: NaiveDateTime,
    pub(crate) updated_at: NaiveDateTime,
    /// Filled in by a visitor on a public form: outside text.
    pub(crate) untrusted: bool,
    pub(crate) tags: Vec<String>,
}

impl Record {
    pub(crate) fn sealed(&self) -> bool {
        self.ciphertext.as_deref().is_some_and(|c| !c.is_empty())
    }

    /// Whether the request can read the record's data: a plain record, or
    /// one sealed under a key the request's token carries.
    pub(crate) fn readable(&self, records: &Records) -> bool {
        !self.sealed()
            || records
                .keys
                .as_ref()
                .is_some_and(|keys| keys.holds(self.key_version))
    }

    /// `payload`: the data, decrypted at rest or opened with the token's key,
    /// without what an own collection keeps of removed fields.
    pub(crate) fn payload(&self, records: &Records) -> Result<Value, ApiError> {
        let mut data = self.stored(records)?;
        records.install.hide_removed(&records.collection, &mut data);
        Ok(data)
    }

    /// What [`Record::payload`] leaves out of an own collection's record.
    pub(crate) fn hidden(&self, records: &Records) -> Result<Map<String, Value>, ApiError> {
        let shown = self.payload(records)?;
        let mut data = self.stored(records)?;
        let mut data = data.as_object_mut().map(std::mem::take).unwrap_or_default();
        data.retain(|field, _| shown.get(field).is_none());
        Ok(data)
    }

    fn stored(&self, records: &Records) -> Result<Value, ApiError> {
        if self.sealed() {
            let clear = match (&records.keys, &self.ciphertext) {
                (Some(keys), Some(ciphertext)) => keys.open(self.id, self.key_version, ciphertext),
                _ => None,
            };
            let Some(clear) = clear else {
                return Err(locked(records));
            };
            return serde_json::from_str(&clear).map_err(|_| ApiError::internal());
        }
        let Some(stored) = self.data.as_deref().filter(|d| !d.is_empty()) else {
            return Ok(Value::Object(Map::new()));
        };
        json_of(self.id, &clear_text(self.id, stored, &records.at_rest)?)
    }

    /// [`Record::payload`] as every reader gets it: its links name the kept
    /// record where they were made to one that a merge hides.
    pub(crate) fn followed(&self, records: &Records) -> Result<Value, ApiError> {
        let mut data = self.payload(records)?;
        records.merges.follow(&self.id.to_string(), &mut data);
        Ok(data)
    }

    /// The record's data, `before`, with the fields of `sent`, of which a null
    /// one goes. A link that `followed` changed is kept as it was stored.
    pub(crate) fn changed(
        &self,
        records: &Records,
        before: &Value,
        sent: Map<String, Value>,
    ) -> Map<String, Value> {
        let mut data = before.as_object().cloned().unwrap_or_default();
        data.extend(sent);
        let mut data = Value::Object(data);
        let own = self.id.to_string();
        records.merges.unfollow(&own, before, &mut data);
        let mut data = data.as_object().cloned().unwrap_or_default();
        // A null for a removed field still clears it (`Shape::settle`).
        data.retain(|_, value| !value.is_null() || records.install.own());
        data
    }

    /// `Api::V1::Serializer.serialize(record)`.
    pub(crate) fn json(&self, records: &Records) -> Result<Value, ApiError> {
        let mut json = self.base_json(records.zone);
        if self.readable(records) {
            json["data"] = self.followed(records)?;
        } else {
            json["ciphertext"] = json!(self.ciphertext);
            json["key_version"] = json!(self.key_version);
        }
        Ok(json)
    }

    /// Adds to `json`, the record as its reader gets it, each field that names a
    /// record that a merge hides as it is `stored`. The app puts that back when
    /// Undo of a delete makes the record again.
    fn add_stored(&self, records: &Records, json: &mut Value) -> Result<(), ApiError> {
        if records.merges.is_empty() || !self.readable(records) {
            return Ok(());
        }
        let mut stored = self.payload(records)?;
        if let Some(fields) = stored.as_object_mut() {
            fields.retain(|field, value| json["data"].get(field) != Some(value));
            if !fields.is_empty() {
                json["stored"] = stored;
            }
        }
        Ok(())
    }

    fn base_json(&self, zone: Tz) -> Value {
        let mut json = json!({
            "id": self.id.to_string(),
            "extension_id": self.extension_id,
            "collection": self.collection,
            "created_at": time::json(self.created_at, zone),
            "updated_at": time::json(self.updated_at, zone),
            "tags": self.tags,
        });
        if self.untrusted {
            json["untrusted"] = json!(true);
        }
        json
    }
}

fn clear_text(id: Uuid, stored: &str, at_rest: &at_rest::Key) -> Result<String, ApiError> {
    at_rest.decrypt(stored).map_err(|_| {
        tracing::error!(record = %id, "extension record data does not decrypt");
        ApiError::internal()
    })
}

fn json_of(id: Uuid, clear: &str) -> Result<Value, ApiError> {
    serde_json::from_str(clear).map_err(|_| {
        tracing::error!(record = %id, "extension record data is not JSON");
        ApiError::internal()
    })
}

fn many(rows: &[PgRow], records: &Records, stored: bool) -> Result<Vec<Value>, ApiError> {
    rows.iter()
        .map(|row| {
            let record = Record::from_row(row)?;
            let mut json = record.json(records)?;
            if stored {
                record.add_stored(records, &mut json)?;
            }
            Ok(json)
        })
        .collect()
}

const SCOPE: &str =
    "FROM extension_records WHERE account_id = $1 AND extension_id = $2 AND collection = $3";

/// `records.find(id)`.
pub(crate) async fn find(
    conn: &mut PgConnection,
    records: &Records,
    id: Option<&str>,
) -> Result<Record, ApiError> {
    let id = id
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(ApiError::not_found)?;
    let row = records
        .scoped(&format!("SELECT {COLUMNS} {SCOPE} AND id = $4"))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(Record::from_row(&row)?)
}

/// What `search` keeps: text any field or tag contains, lowercased, data
/// that contains `filter`, and records carrying the tag named `tag`.
#[derive(Default)]
pub(crate) struct Narrow {
    pub(crate) needle: Option<String>,
    pub(crate) filter: Option<Value>,
    pub(crate) tag: Option<String>,
    /// With the records that a merge hides, as a move to a new key needs.
    pub(crate) merged: bool,
    /// With the links as they are stored ([`Record::add_stored`]).
    pub(crate) stored: bool,
}

/// Leaves out what a merge hides, unless `merged`.
fn shown(merged: bool) -> String {
    if merged {
        String::new()
    } else {
        format!("AND {RECORD_SHOWN}")
    }
}

/// `ExtensionRecord.search`: the newest first, narrowed by `narrow`.
pub(crate) async fn search(
    conn: &mut PgConnection,
    records: &Records,
    narrow: Narrow,
    limit: i64,
    offset: i64,
) -> Result<Vec<Value>, ApiError> {
    let Narrow {
        needle,
        filter,
        tag,
        merged,
        stored,
    } = narrow;
    let shown = shown(merged);
    let offset = offset.clamp(0, MAX_PER_COLLECTION);
    let limit = limit.clamp(1, LIST_LIMIT);
    let order = "ORDER BY updated_at DESC, id DESC";
    if needle.is_none() && filter.is_none() {
        let rows = records
            .scoped(&format!(
                "SELECT {COLUMNS} {SCOPE} {TAGGED} {shown} {order} OFFSET $5 LIMIT $6"
            ))
            .bind(tag)
            .bind(offset)
            .bind(limit.min(MAX_PER_COLLECTION - offset))
            .fetch_all(&mut *conn)
            .await?;
        return many(&rows, records, stored);
    }

    let rows = records
        .scoped(&format!(
            "SELECT {COLUMNS} {SCOPE} {TAGGED} {shown} {order} LIMIT {MAX_PER_COLLECTION}"
        ))
        .bind(tag)
        .fetch_all(&mut *conn)
        .await?;
    // A filter on one record's id finds what links any that it stands for.
    let filter = filter.map(|mut wanted| {
        records.merges.follow("", &mut wanted);
        wanted
    });
    let mut found = Vec::new();
    let mut skipped = 0;
    for row in &rows {
        let record = Record::from_row(row)?;
        let payload = record.followed(records)?;
        if filter.as_ref().is_some_and(|w| !contains(&payload, w)) {
            continue;
        }
        if let Some(needle) = &needle {
            let mut texts: Vec<&str> = record.tags.iter().map(String::as_str).collect();
            strings(&payload, &mut texts);
            if !texts.iter().any(|t| t.to_lowercase().contains(needle)) {
                continue;
            }
        }
        if skipped < offset {
            skipped += 1;
            continue;
        }
        let mut json = record.base_json(records.zone);
        json["data"] = payload;
        if stored {
            record.add_stored(records, &mut json)?;
        }
        found.push(json);
        if found.len() as i64 == limit {
            break;
        }
    }
    Ok(found)
}

/// Search's matches in a collection the server can read: the records whose
/// `field` is text that `wanted` accepts, alone or followed by the record's
/// other names, newest first, each with that text as its title and with the
/// other names. Reads at most the `scanned` newest records, changed within
/// `days` when given. Sealed records are skipped.
pub(crate) async fn titled(
    conn: &mut PgConnection,
    records: &Records,
    field: &str,
    wanted: impl Fn(&str) -> bool,
    days: Option<u32>,
    scanned: i64,
) -> Result<Vec<(Value, String, String)>, ApiError> {
    let changed = days.map_or(String::new(), |days| {
        format!(" AND updated_at >= (now() AT TIME ZONE 'UTC') - interval '{days} days'")
    });
    let rows = records
        .scoped(&format!(
            "SELECT {COLUMNS} {SCOPE} AND (ciphertext IS NULL OR ciphertext = ''){changed} \
             AND {RECORD_SHOWN} \
             ORDER BY updated_at DESC, id DESC LIMIT {scanned}"
        ))
        .fetch_all(&mut *conn)
        .await?;
    let mut found = Vec::new();
    for row in &rows {
        let record = Record::from_row(row)?;
        let payload = record.payload(records)?;
        let Some(title) = payload.get(field).and_then(Value::as_str) else {
            continue;
        };
        let others: Vec<&str> = identity::other_names(&payload).collect();
        let others = others.join("\n");
        if wanted(&format!("{title}\n{others}")) {
            found.push((record.base_json(records.zone), title.to_string(), others));
        }
    }
    Ok(found)
}

/// A record of a collection the server can read, as `scan` opens it.
pub(crate) struct Opened {
    pub(crate) id: Uuid,
    pub(crate) updated_at: NaiveDateTime,
    pub(crate) untrusted: bool,
    pub(crate) data: Value,
}

/// The scans that decrypt at once in the server.
static SCANS: Semaphore = Semaphore::const_new(2);
/// Rows read ahead of a scan.
const ROWS_AHEAD: usize = 64;

/// What `pick` makes of each record in a collection that isn't sealed and
/// that no merge hides, or of those in `ids`, with its links followed. With
/// `holding`, a record whose data has none of those texts is passed over
/// before it is parsed. The decrypting runs on a blocking thread.
pub(crate) async fn scan<T: Send + 'static>(
    conn: &mut PgConnection,
    records: &Records,
    ids: Option<&[Uuid]>,
    holding: Option<Vec<String>>,
    mut pick: impl FnMut(Opened) -> Option<T> + Send + 'static,
) -> Result<Vec<T>, ApiError> {
    let place = SCANS.acquire().await.ok();
    let (sender, mut read) = mpsc::channel::<PgRow>(ROWS_AHEAD);
    let at_rest = records.at_rest.clone();
    let merges = records.merges.clone();
    let install = records.install.clone();
    let collection = records.collection.clone();
    let scanning = tokio::task::spawn_blocking(move || {
        let _place = place;
        let mut found = Vec::new();
        while let Some(row) = read.blocking_recv() {
            let id: Uuid = row.try_get("id")?;
            let stored: String = row.try_get("data")?;
            let clear = clear_text(id, &stored, &at_rest)?;
            let holds = |texts: &Vec<String>| texts.iter().any(|text| clear.contains(text));
            if holding.as_ref().is_some_and(|texts| !holds(texts)) {
                continue;
            }
            let mut data = json_of(id, &clear)?;
            install.hide_removed(&collection, &mut data);
            merges.follow(&id.to_string(), &mut data);
            found.extend(pick(Opened {
                id,
                updated_at: row.try_get("updated_at")?,
                untrusted: row.try_get("untrusted")?,
                data,
            }));
        }
        Ok(found)
    });
    let sql = format!(
        "SELECT id, data, updated_at, untrusted {SCOPE} \
         AND (ciphertext IS NULL OR ciphertext = '') AND data <> '' \
         AND (id = ANY($4) OR $4::uuid[] IS NULL AND {RECORD_SHOWN})"
    );
    let mut rows = records.scoped(&sql).bind(ids).fetch(conn);
    while let Some(row) = rows.try_next().await? {
        if sender.send(row).await.is_err() {
            break;
        }
    }
    drop(sender);
    scanning.await.map_err(|_| ApiError::internal())?
}

/// `GET .../records/:collection`: `stamps` lists every encrypted record's
/// id and updated_at, `ids` reads only those records, and otherwise the
/// newest first, narrowed by `query` and `filter`. Records that a merge
/// hides are listed only with `merged` or by their `ids`.
async fn index(
    access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let records = &access.records;
    let merged = params.present("merged");
    if params.present("stamps") {
        let rows = records
            .scoped(&format!(
                "SELECT id, updated_at {SCOPE} AND ciphertext IS NOT NULL AND ciphertext <> '' \
                 {} ORDER BY id LIMIT {MAX_STAMPS}",
                shown(merged)
            ))
            .fetch_all(&state.pool)
            .await?;
        return Ok(Json(stamps(&rows)?));
    }
    if params.has("ids") {
        let ids = batch_ids(&params.get("ids").map(ruby_to_s).unwrap_or_default());
        let rows = records
            .scoped(&format!("SELECT {COLUMNS} {SCOPE} AND id = ANY($4)"))
            .bind(&ids)
            .fetch_all(&state.pool)
            .await?;
        return Ok(Json(Value::Array(many(&rows, records, false)?)));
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
    let ciphertext_only = records.install.encrypted(&records.collection) && records.keys.is_none();
    if ciphertext_only && (filter.is_some() || query.is_some()) {
        return Err(ApiError::unprocessable(
            "an end-to-end encrypted collection is searched on the device",
        ));
    }

    let needle = query
        .map(|q| params::strip(&ruby_to_s(q)).to_lowercase())
        .filter(|n| !n.is_empty());
    let offset = params.get("offset").map_or(0, to_i);
    let limit = match params.get("limit") {
        None | Some(Value::Null | Value::Bool(false)) => LIST_LIMIT,
        Some(value) => to_i(value),
    };
    let filter = filter.filter(|f| !f.is_empty()).map(Value::Object);
    let tag = Some(tags::normalize(&params.text("tag"))).filter(|t| !t.is_empty());
    let mut conn = state.pool.acquire().await?;
    let narrow = Narrow {
        needle,
        filter,
        tag,
        merged,
        stored: true,
    };
    let found = search(&mut conn, records, narrow, limit, offset).await?;
    Ok(Json(Value::Array(found)))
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
pub(crate) fn contains(value: &Value, wanted: &Value) -> bool {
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
    let record = find(&mut conn, &access.records, access.id.as_deref()).await?;
    let mut json = record.json(&access.records)?;
    record.add_stored(&access.records, &mut json)?;
    Ok(Json(json))
}

/// The controller's `data`: the `data` parameter, which must be an object.
fn data(params: &Params) -> Result<Map<String, Value>, ApiError> {
    match params.get("data") {
        Some(Value::Object(map)) => Ok(map.clone()),
        _ => Err(params::bad_request()),
    }
}

/// `ciphertext_is_acceptable`, as full messages.
pub(super) fn ciphertext_problems(
    (install, collection): (&Install, &str),
    ciphertext: &str,
    key_version: i64,
) -> Option<String> {
    if install.waits_for_key(collection) {
        return Some(install.waiting());
    }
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
pub(crate) fn data_problems(records: &Records, payload: &Map<String, Value>) -> Vec<String> {
    let payload = Value::Object(payload.clone());
    if payload.to_string().len() > MAX_BYTES {
        return vec!["Data is larger than 256 KB".into()];
    }
    let schema = records
        .install
        .schema_for(&records.collection)
        .unwrap_or(&Value::Null);
    json_schema::problems(schema, &payload)
        .into_iter()
        .take(3)
        .map(|p| format!("Data {p}"))
        .collect()
}

/// Before a transaction touches a record of an own collection: locks its
/// install against a change of its fields, which locks that row and then the
/// records, and reads the fields again.
pub(crate) async fn hold(conn: &mut PgConnection, records: &mut Records) -> Result<(), ApiError> {
    if records.install.own() {
        let id = &records.install.extension_id;
        records.install = extensions::find_locked(conn, records.account_id, id, "FOR SHARE")
            .await?
            .ok_or_else(ApiError::not_found)?;
    }
    Ok(())
}

/// `payload` as an own collection's record that holds `stored` keeps it.
async fn settled(
    conn: &mut PgConnection,
    records: &Records,
    stored: &Value,
    payload: Map<String, Value>,
) -> Result<Map<String, Value>, ApiError> {
    let Some(shape) = records.install.shape() else {
        return Ok(payload);
    };
    // Only a value under an earlier id is converted, and reading everyone takes
    // too long for each record of a call.
    let late = payload.keys().any(|id| shape.removed().contains_key(id));
    let names = match late && shape.converts_people() {
        true => collections::people(conn, records.account_id, &records.at_rest).await?,
        false => HashMap::new(),
    };
    let none = Map::new();
    shape
        .settle(stored.as_object().unwrap_or(&none), payload, &|reference| {
            Some(names.get(reference)?.0.clone())
        })
        .map_err(|wrong| params::invalid(&wrong[..wrong.len().min(3)]))
}

/// `collection_has_room`.
async fn room_problem(
    conn: &mut PgConnection,
    records: &Records,
) -> Result<Option<String>, ApiError> {
    let count: i64 = sqlx::query_scalar(&format!("SELECT count(*) {SCOPE}"))
        .bind(records.account_id)
        .bind(&records.install.extension_id)
        .bind(&records.collection)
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
    records: &Records,
    key_version: Option<i64>,
) -> Result<(), ApiError> {
    let current: Option<Option<Value>> = sqlx::query_scalar(
        "SELECT encrypted_collections -> $3 FROM extension_installs \
         WHERE account_id = $1 AND extension_id = $2 FOR SHARE",
    )
    .bind(records.account_id)
    .bind(&records.install.extension_id)
    .bind(&records.collection)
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
        records.install.extension_id, records.collection
    )))
}

/// The ciphertext and key version a keyless client sends.
fn sealed(params: &Params) -> (String, i64) {
    let ciphertext = params.get("ciphertext").map(ruby_to_s).unwrap_or_default();
    let key_version = params.get("key_version").map_or(0, to_i);
    (ciphertext, key_version)
}

/// Refuses with 409 a ciphertext that a device made for other `fields` than
/// the own collection has now. The server can't bring it up to date, as it
/// does with plain data (`Shape::settle`), so the device does and retries.
fn require_same_fields(records: &Records, params: &Params) -> Result<(), ApiError> {
    let (Some(shape), Some(sent)) = (records.install.shape(), params.list("fields")) else {
        return Ok(());
    };
    let now: HashSet<&str> = shape.order().iter().map(String::as_str).collect();
    if sent
        .iter()
        .filter_map(Value::as_str)
        .collect::<HashSet<_>>()
        == now
    {
        return Ok(());
    }
    Err(ApiError::with(
        StatusCode::CONFLICT,
        json!({
            "error": format!("The fields of {} changed. Read them again and retry.", shape.name),
            "fields_changed": true,
        }),
    ))
}

/// `require_key_for_payload`: data for an end-to-end encrypted collection
/// is sealed under its current key, which the request must carry. Answers
/// that key version, or `None` for a plain collection.
fn sealing(records: &Records) -> Result<Option<i32>, ApiError> {
    if !records.install.encrypted(&records.collection) {
        return Ok(None);
    }
    records
        .sealing_version()
        .map(Some)
        .ok_or_else(|| locked(records))
}

/// `encrypt_payload`.
fn seal(records: &Records, id: Uuid, version: i32, payload: &str) -> Result<String, ApiError> {
    let keys = records.keys.as_ref().ok_or_else(|| locked(records))?;
    keys.seal(id, version, payload)
}

/// The `key_version` column's value; 400 for one past `integer`, which no
/// collection key has, as `sealed_event` answers.
fn key_version_column(version: i64) -> Result<i32, ApiError> {
    i32::try_from(version).map_err(|_| params::bad_request())
}

/// `records.create!(payload:)`, under `id` when one is given: the data
/// checked against the collection's schema, then sealed under the
/// collection's key or encrypted at rest.
pub(crate) async fn create(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    payload: Map<String, Value>,
    id: Option<Uuid>,
) -> Result<Record, ApiError> {
    create_over(conn, records, changes, &Value::Null, payload, id).await
}

/// [`create`] of a deleted record of an own collection, which held `hidden`
/// of removed fields. One that was put back since is seen again.
pub(crate) async fn create_over(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    hidden: &Value,
    mut payload: Map<String, Value>,
    id: Option<Uuid>,
) -> Result<Record, ApiError> {
    let sealing = sealing(records)?;
    if let (Some(shape), Some(hidden)) = (records.install.shape(), hidden.as_object()) {
        for (field, value) in hidden {
            if shape.kind(field).is_ok() && !payload.contains_key(field) {
                payload.insert(field.clone(), value.clone());
            }
        }
    }
    let payload = settled(conn, records, hidden, payload).await?;
    let mut errors = data_problems(records, &payload);
    errors.extend(room_problem(conn, records).await?);
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let id = id.unwrap_or_else(Uuid::new_v4);
    let payload = Value::Object(payload).to_string();
    let (data, ciphertext, key_version) = match sealing {
        Some(version) => (
            None,
            Some(seal(records, id, version, &payload)?),
            Some(i64::from(version)),
        ),
        None => (Some(records.at_rest.encrypt(&payload)), None, None),
    };
    insert(conn, records, changes, id, data, ciphertext, key_version).await
}

/// The data of each record of the collection that the request can read, but
/// those of `group`, as text.
pub(crate) async fn others(
    conn: &mut PgConnection,
    records: &Records,
    group: &[Uuid],
) -> Result<Vec<String>, ApiError> {
    let rows = records
        .scoped(&format!("SELECT {COLUMNS} {SCOPE} AND id <> ALL($4)"))
        .bind(group)
        .fetch_all(conn)
        .await?;
    let mut texts = Vec::with_capacity(rows.len());
    for row in &rows {
        let record = Record::from_row(row)?;
        if record.readable(records) {
            texts.push(record.payload(records)?.to_string());
        }
    }
    Ok(texts)
}

/// Marks a record as filled in by a visitor on a public form.
pub(crate) async fn mark_untrusted(conn: &mut PgConnection, id: Uuid) -> Result<(), ApiError> {
    sqlx::query("UPDATE extension_records SET untrusted = true WHERE id = $1")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}

/// Stores a new record once the collection's key still matches `key_version`.
async fn insert(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    id: Uuid,
    data: Option<String>,
    ciphertext: Option<String>,
    key_version: Option<i64>,
) -> Result<Record, ApiError> {
    match_current_key(conn, records, key_version).await?;
    let record: Record = sqlx::query_as(&format!(
        "INSERT INTO extension_records (id, account_id, extension_id, collection, data, \
         ciphertext, key_version, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) \
         ON CONFLICT (id) DO NOTHING RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(records.account_id)
    .bind(&records.install.extension_id)
    .bind(&records.collection)
    .bind(data)
    .bind(ciphertext)
    .bind(key_version.map(key_version_column).transpose()?)
    .bind(time::now())
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "a record with that id already exists"))?;
    changes.created(RECORD, record.id);
    Ok(record)
}

/// A record a device sealed under the collection's current key, stored
/// under the id the ciphertext is bound to.
pub(crate) async fn create_sealed(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    id: Uuid,
    ciphertext: &str,
    key_version: i64,
) -> Result<Record, ApiError> {
    let mut errors: Vec<String> = ciphertext_problems(
        (&records.install, &records.collection),
        ciphertext,
        key_version,
    )
    .into_iter()
    .collect();
    errors.extend(room_problem(conn, records).await?);
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let ciphertext = Some(ciphertext.to_string());
    insert(
        conn,
        records,
        changes,
        id,
        None,
        ciphertext,
        Some(key_version),
    )
    .await
}

/// Replaces `record`'s data with a ciphertext a device sealed under the
/// collection's current key. With `base`, the `updated_at` the device merged
/// on, a record saved since then is refused with 409.
pub(crate) async fn save_sealed(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    record: Record,
    ciphertext: &str,
    key_version: i64,
    base: Option<chrono::NaiveDateTime>,
) -> Result<Record, ApiError> {
    merges::refuse_hidden(conn, records.account_id, RECORD, record.id).await?;
    if let Some(error) = ciphertext_problems(
        (&records.install, &records.collection),
        ciphertext,
        key_version,
    ) {
        return Err(params::invalid(&[error]));
    }
    let same = record.data.is_none()
        && record.ciphertext.as_deref() == Some(ciphertext)
        && record.key_version.map(i64::from) == Some(key_version);
    let record = if same {
        record
    } else {
        match_current_key(conn, records, Some(key_version)).await?;
        sqlx::query_as(&format!(
            "UPDATE extension_records SET data = NULL, ciphertext = $2, key_version = $3, \
             updated_at = $4 WHERE id = $1 AND ($5::timestamp IS NULL \
             OR date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', $5::timestamp)) \
             RETURNING {COLUMNS}"
        ))
        .bind(record.id)
        .bind(ciphertext)
        .bind(key_version_column(key_version)?)
        .bind(time::now())
        .bind(base)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::CONFLICT,
                "This record changed since your device read it. Read it again and retry.",
            )
        })?
    };
    changes.updated(RECORD, record.id);
    Ok(record)
}

/// `record.update!(payload:)`: replaces the data of `record`, whose data
/// was `before`.
pub(crate) async fn save(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    record: Record,
    before: &Value,
    payload: Map<String, Value>,
) -> Result<Record, ApiError> {
    merges::refuse_hidden(conn, records.account_id, RECORD, record.id).await?;
    let sealing = sealing(records)?;
    let stored;
    let (before, payload) = if records.install.own() {
        stored = record.stored(records)?;
        (&stored, settled(conn, records, &stored, payload).await?)
    } else {
        (before, payload)
    };
    let errors = data_problems(records, &payload);
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let payload = Value::Object(payload);
    let Some(version) = sealing else {
        if payload == *before {
            changes.resaved(RECORD, record.id);
            return Ok(record);
        }
        return replace(conn, records, changes, record.id, &payload).await;
    };
    // Sealed data is saved again under a fresh IV, changed or not.
    let ciphertext = seal(records, record.id, version, &payload.to_string())?;
    match_current_key(conn, records, Some(i64::from(version))).await?;
    let saved = sqlx::query_as(&format!(
        "UPDATE extension_records SET data = NULL, ciphertext = $2, key_version = $3, \
         updated_at = $4 WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(record.id)
    .bind(ciphertext)
    .bind(version)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    changes.updated(RECORD, record.id);
    Ok(saved)
}

/// Replaces the data of a record in a plain collection, without the checks
/// of [`save`].
pub(crate) async fn replace(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    id: Uuid,
    payload: &Value,
) -> Result<Record, ApiError> {
    match_current_key(conn, records, None).await?;
    let saved: Record = sqlx::query_as(&format!(
        "UPDATE extension_records SET data = $2, updated_at = $3 WHERE id = $1 \
         RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(records.at_rest.encrypt(&payload.to_string()))
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    changes.updated(RECORD, id);
    let kind = (saved.extension_id.as_str(), saved.collection.as_str());
    goal_keeper::saved(conn, kind, id, Some(payload)).await?;
    Ok(saved)
}

/// Sets `record`'s tags to `names` when given. A change moves `updated_at`,
/// which devices compare to refresh their copy of a sealed record.
pub(crate) async fn retag(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    mut record: Record,
    names: Option<Vec<String>>,
) -> Result<Record, ApiError> {
    let Some(names) = names else {
        return Ok(record);
    };
    let mut wanted: Vec<String> = names.iter().map(|n| tags::normalize(n)).collect();
    wanted.sort();
    wanted.dedup();
    let mut current = record.tags.clone();
    current.sort();
    if wanted == current {
        return Ok(record);
    }
    merges::refuse_hidden(conn, records.account_id, RECORD, record.id).await?;
    record.tags =
        tags::set_names(conn, changes, records.account_id, RECORD, record.id, &names).await?;
    record.updated_at = sqlx::query_scalar(
        "UPDATE extension_records SET updated_at = $2 WHERE id = $1 RETURNING updated_at",
    )
    .bind(record.id)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    changes.updated(RECORD, record.id);
    Ok(record)
}

/// `record.destroy!`, with the records merged into it. `files`: theirs, which
/// the device says where only it can read them.
pub(crate) async fn destroy(
    conn: &mut PgConnection,
    records: &Records,
    changes: &mut Changes,
    id: Uuid,
    files: &[Uuid],
) -> Result<(), ApiError> {
    let group = merges::group(conn, changes.account(), RECORD, id).await?;
    let undo = Some((records, files));
    merges::forget(conn, changes.account(), RECORD, id, &group, undo).await?;
    for id in group {
        tags::remove_all(conn, RECORD, id).await?;
        let gone: Option<(String, String, Option<String>)> = sqlx::query_as(
            "DELETE FROM extension_records WHERE id = $1 RETURNING extension_id, collection, \
             CASE WHEN ciphertext IS NULL AND NOT untrusted THEN data END",
        )
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
        match gone {
            Some((extension_id, collection, data)) => {
                changes.deleted_extension_record(id, &extension_id, &collection);
                let key = encryption::key()?;
                let title = data
                    .and_then(|data| key.decrypt(&data).ok())
                    .and_then(|data| super::activity::record_title(&data));
                changes.was_called(RECORD, id, title.map(|title| key.encrypt(&title)));
                goal_keeper::saved(conn, (&extension_id, &collection), id, None).await?;
            }
            None => changes.deleted(RECORD, id),
        }
    }
    Ok(())
}

/// What the answer to a delete holds for its Undo: the values that the record
/// of a plain own collection kept of removed fields, and whether it is outside
/// text, encrypted at rest and bound to the record and its collection. The
/// server keeps nothing of them. `None` where there is neither, and for an
/// end-to-end encrypted record, whose device has the values.
fn kept(records: &Records, record: &Record) -> Option<String> {
    if !records.install.own() || record.sealed() {
        return None;
    }
    let hidden = record.hidden(records).ok()?;
    if hidden.is_empty() && !record.untrusted {
        return None;
    }
    let bound = json!({
        "account": records.account_id, "extension": record.extension_id, "record": record.id,
        "hidden": hidden, "untrusted": record.untrusted,
    });
    Some(records.at_rest.encrypt(&bound.to_string()))
}

/// What [`kept`] gave for the record `id`; null for any other text.
fn given_back(records: &Records, params: &Params, id: Option<Uuid>) -> Value {
    let opened = || {
        let clear = records
            .at_rest
            .decrypt(params.get("kept")?.as_str()?)
            .ok()?;
        let bound: Value = serde_json::from_str(&clear).ok()?;
        let same = bound["account"] == json!(records.account_id)
            && bound["extension"] == json!(records.install.extension_id)
            && bound["record"] == json!(id?);
        same.then_some(bound)
    };
    opened().unwrap_or_default()
}

/// `POST .../records/:collection`: `data`, or `ciphertext` and
/// `key_version` with the record's `id`. Plain data may name an `id` too,
/// so Undo after a delete brings the record back under the same id, with
/// `kept` as the delete answered it and with what was merged into it:
/// `merged` says how many records.
async fn create_record(
    mut access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let mut tx = state.pool.begin().await?;
    hold(&mut tx, &mut access.records).await?;
    let records = &access.records;
    let mut changes = Changes::new(records.account_id);
    let id = match params.get("id").filter(|v| !v.is_null()).map(ruby_to_s) {
        Some(id) if uuid_text(&id) => {
            Some(Uuid::parse_str(&id).map_err(|_| params::bad_request())?)
        }
        Some(_) => return Err(params::bad_request()),
        None => None,
    };
    let record = if params.has("ciphertext") {
        let id = id.ok_or_else(params::bad_request)?;
        require_same_fields(records, &params)?;
        let (ciphertext, key_version) = sealed(&params);
        create_sealed(&mut tx, records, &mut changes, id, &ciphertext, key_version).await?
    } else {
        let payload = data(&params)?;
        let was = given_back(records, &params, id);
        let mut record =
            create_over(&mut tx, records, &mut changes, &was["hidden"], payload, id).await?;
        if was["untrusted"] == true {
            mark_untrusted(&mut tx, record.id).await?;
            record.untrusted = true;
        }
        record
    };
    let merged = bring_back(&mut tx, records, &mut changes, record.id).await?;
    let record = retag(
        &mut tx,
        records,
        &mut changes,
        record,
        tags::requested(&params),
    )
    .await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    let mut json = record.json(records)?;
    if merged > 0 {
        json["merged"] = json!(merged);
    }
    Ok((StatusCode::CREATED, Json(json)))
}

/// `PATCH .../records/:collection/:id`: merges the given fields into the
/// data, a field sent as null being removed. Ciphertext replaces the whole
/// record; with `base_updated_at`, the `updated_at` the device merged on,
/// a record saved since then is refused with 409.
/// Tries once more after a deadlock, as `destroy_record` does: a goal's end
/// also takes back what the Goal keeper has waiting for it.
async fn update(
    mut access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    match update_once(&mut access, &state, &params).await {
        Err(error) if error.deadlock() => {
            goal_keeper::again(update_once(&mut access, &state, &params).await)
        }
        done => done,
    }
}

async fn update_once(
    access: &mut Access,
    state: &AppState,
    params: &Params,
) -> Result<Json<Value>, ApiError> {
    let zone = access.records.zone;
    let base = match params.get("base_updated_at").filter(|v| params::present(v)) {
        Some(value) => Some(
            value
                .as_str()
                .and_then(|text| time::parse_time(text, zone))
                .ok_or_else(params::bad_request)?,
        ),
        None => None,
    };
    let mut tx = state.pool.begin().await?;
    hold(&mut tx, &mut access.records).await?;
    let records = &access.records;
    // The merge below reads the data and writes it back whole, so a PATCH
    // from another device waits for this one rather than losing its fields.
    if let Some(id) = access.id.as_deref().and_then(|id| Uuid::parse_str(id).ok()) {
        records
            .scoped(&format!("SELECT 1 {SCOPE} AND id = $4 FOR UPDATE"))
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    let record = find(&mut tx, records, access.id.as_deref()).await?;
    let mut changes = Changes::new(records.account_id);
    let names = tags::requested(params);
    let record = if names.is_some() && !params.has("ciphertext") && !params.has("data") {
        record
    } else if params.has("ciphertext") {
        require_same_fields(records, params)?;
        let (ciphertext, key_version) = sealed(params);
        save_sealed(
            &mut tx,
            records,
            &mut changes,
            record,
            &ciphertext,
            key_version,
            base,
        )
        .await?
    } else {
        let before = record.payload(records)?;
        let payload = record.changed(records, &before, data(params)?);
        save(&mut tx, records, &mut changes, record, &before, payload).await?
    };
    let record = retag(&mut tx, records, &mut changes, record, names).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(record.json(records)?))
}

/// `DELETE .../records/:collection/:id`. `files`: the ids of the files that
/// a sealed record and those merged into it name, which only the device knows.
async fn destroy_record(
    access: Access,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let files = batch_ids(&params.text("files"));
    match destroy_once(&access, &state, &files).await {
        Err(error) if error.deadlock() => {
            goal_keeper::again(destroy_once(&access, &state, &files).await)
        }
        done => done,
    }
}

async fn destroy_once(
    access: &Access,
    state: &AppState,
    files: &[Uuid],
) -> Result<Response, ApiError> {
    let records = &access.records;
    let mut tx = state.pool.begin().await?;
    let record = find(&mut tx, records, access.id.as_deref()).await?;
    let kept = kept(records, &record);
    let mut changes = Changes::new(records.account_id);
    destroy(&mut tx, records, &mut changes, record.id, files).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(match kept {
        Some(kept) => Json(json!({ "kept": kept })).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    })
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
