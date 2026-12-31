//! The `Sealed` concern for the built-in collections a device encrypts end
//! to end under the workspace's `aquamarine` install: pages and calendar
//! events. A sealed row keeps its text fields as JSON in `ciphertext`,
//! bound to the row like an extension record (`CollectionCrypto.record_aad`).
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::extension_records::{uuid_text, well_formed};
pub(crate) use super::extensions::CORE;
use super::pages::locked;
use crate::key_ring::{KeySource, Keys};
use crate::params::{self, Params};
use crate::{ApiError, preferences};

const MAX_CIPHERTEXT_BYTES: usize = 8 * 1024 * 1024;

/// `core_key_version`: the collection's current key, or `None` while the
/// workspace keeps it plain.
pub(crate) async fn current_version(
    conn: &mut PgConnection,
    account: Uuid,
    collection: &str,
) -> Result<Option<i64>, ApiError> {
    version(conn, account, collection, "").await
}

/// Waits for a move of a built-in collection to a new key and keeps another
/// from starting until the transaction ends.
pub(crate) async fn hold_key(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "SELECT 1 FROM extension_installs WHERE account_id = $1 AND extension_id = '{CORE}' \
         FOR SHARE"
    ))
    .bind(account)
    .execute(conn)
    .await?;
    Ok(())
}

async fn version(
    conn: &mut PgConnection,
    account: Uuid,
    collection: &str,
    lock: &str,
) -> Result<Option<i64>, ApiError> {
    let version: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT encrypted_collections -> $2::text FROM extension_installs \
         WHERE account_id = $1 AND extension_id = '{CORE}' {lock}"
    ))
    .bind(account)
    .bind(collection)
    .fetch_optional(&mut *conn)
    .await?
    .flatten();
    Ok(version
        .filter(|v| !v.is_null())
        .map(|v| preferences::integer(&v)))
}

/// The collection keys `source` holds: the request's aqm_ token's, if it is
/// one, or a keyed workflow run's copy.
pub(crate) async fn keys(
    conn: &mut PgConnection,
    source: KeySource<'_>,
    account: Uuid,
    collection: &str,
) -> Result<Option<Keys>, ApiError> {
    Keys::from_source(conn, source, account, CORE, collection).await
}

pub(crate) fn locked_message(collection: &str) -> String {
    format!(
        "{} are end-to-end encrypted, and this request does not carry their key",
        collection.replace('_', " ")
    )
}

/// `open_sealed`: the sealed fields, or `None` when the request holds no
/// key for the row or it does not open.
pub(crate) fn open(
    keys: Option<&Keys>,
    id: Uuid,
    version: Option<i32>,
    ciphertext: Option<&str>,
) -> Option<Map<String, Value>> {
    let clear = keys?.open(id, version, ciphertext.filter(|c| !params::blank(c))?)?;
    match serde_json::from_str(&clear) {
        Ok(Value::Object(fields)) => Some(fields),
        _ => None,
    }
}

/// A field as `open_sealed` writes it back: `values[field].to_s`.
pub(crate) fn field(fields: &Map<String, Value>, name: &str) -> Option<String> {
    fields.get(name).map(preferences::text)
}

/// `seal_fields`: the fields as JSON, sealed under `version`.
pub(crate) fn seal(
    keys: Option<&Keys>,
    collection: &str,
    id: Uuid,
    version: i32,
    fields: &[(&str, &str)],
) -> Result<String, ApiError> {
    let keys = keys.ok_or_else(|| locked(&locked_message(collection)))?;
    let json: Map<String, Value> = fields
        .iter()
        .map(|(name, value)| ((*name).to_string(), Value::from(*value)))
        .collect();
    keys.seal(id, version, &Value::Object(json).to_string())
}

/// `assign_sealed` in the controllers: the ciphertext and key version a
/// device sent, refusing a request that also sends a sealed field.
pub(crate) fn client_ciphertext(
    params: &Params,
    fields: &[&str],
) -> Result<Option<(String, i32)>, ApiError> {
    if !params.present("ciphertext") {
        return Ok(None);
    }
    if fields.iter().any(|f| params.has(f)) {
        return Err(params::bad_request());
    }
    let version = preferences::integer(params.require("key_version")?);
    let version = i32::try_from(version).map_err(|_| params::bad_request())?;
    Ok(Some((params.text("ciphertext"), version)))
}

/// `sealed_id`: a device sealing a new row picks its id, which the
/// ciphertext is bound to.
pub(crate) fn client_id(params: &Params) -> Result<Uuid, ApiError> {
    let id = params.text("id");
    if !uuid_text(&id) {
        return Err(params::bad_request());
    }
    Uuid::parse_str(&id).map_err(|_| params::bad_request())
}

/// `ciphertext_is_acceptable` as a full message; an older key raises Locked.
pub(crate) fn ciphertext_problem(
    collection: &str,
    current: Option<i64>,
    ciphertext: &str,
    key_version: i32,
) -> Result<Option<String>, ApiError> {
    let Some(current) = current else {
        return Ok(Some(format!(
            "Ciphertext is only for end-to-end encrypted {}",
            collection.replace('_', " ")
        )));
    };
    if i64::from(key_version) < current {
        return Err(locked(&format!(
            "sealed under key {key_version}; the current key is {current}"
        )));
    }
    if i64::from(key_version) != current {
        return Ok(Some(format!(
            "Key version must be {current}, the current key"
        )));
    }
    if ciphertext.len() > MAX_CIPHERTEXT_BYTES {
        return Ok(Some("Ciphertext is larger than 8 MB".into()));
    }
    if !well_formed(ciphertext) {
        return Ok(Some("Ciphertext is not an encrypted value".into()));
    }
    Ok(None)
}

/// `match_current_key`: re-reads the collection's key version under a share
/// lock, so a save racing a move to a new key fails instead of storing
/// plain text or a ciphertext under a key that was just dropped. `plain`
/// is whether every sealed column being written is empty.
pub(crate) async fn match_current_key(
    conn: &mut PgConnection,
    account: Uuid,
    collection: &str,
    ciphertext: Option<&str>,
    key_version: Option<i32>,
    plain: bool,
) -> Result<(), ApiError> {
    let current = version(conn, account, collection, "FOR SHARE").await?;
    let sealed = ciphertext.is_some_and(|c| !params::blank(c));
    let matches = match current {
        Some(current) => {
            (sealed && key_version.map(i64::from) == Some(current)) || (!sealed && plain)
        }
        None => !sealed,
    };
    if matches {
        return Ok(());
    }
    Err(locked(&format!(
        "{} moved to a new key while this was saved; read them again and retry",
        collection.replace('_', " ")
    )))
}
