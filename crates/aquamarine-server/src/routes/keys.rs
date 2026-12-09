//! `/identity_key` and `/collection_keys` (`Api::V1::IdentityKeysController`,
//! `CollectionKeysController` and `CollectionKeyGrants`). The server stores
//! and hands out public keys, signatures and wrapped keys as clients send
//! them. It checks that public keys parse and signatures verify, as the
//! Rails models do, and never opens a wrapped value.
use aquamarine_core::{IdentityKey, crypto, messages};
use axum::extract::{FromRequest, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, preferences, time};

pub struct IdentityKeysController;

impl Controller for IdentityKeysController {
    const PATH: &'static str = "identity_keys";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
    /// A runner reads its grant; it approves, rotates and signs nothing.
    const RUNNER_READ: Rule = Rule::Own;
}

pub struct CollectionKeysController;

impl Controller for CollectionKeysController {
    const PATH: &'static str = "collection_keys";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
    const RUNNER_READ: Rule = Rule::Own;
}

/// `PUT /collection_keys/device`, which a runner uses to register its key.
pub struct DeviceKeyController;

impl Controller for DeviceKeyController {
    const PATH: &'static str = CollectionKeysController::PATH;
    const READ: Rule = CollectionKeysController::READ;
    const WRITE: Rule = CollectionKeysController::WRITE;
    const RUNNER_WRITE: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/identity_key", get(show).post(create).delete(destroy))
        .route("/identity_key/rotate", put(rotate))
        .route("/identity_key/grants", post(grants))
        .route("/identity_key/signatures", post(signatures))
        .route("/collection_keys", get(index).post(create_collection_keys))
        .route("/collection_keys/device", put(device))
        .route("/collection_keys/countersign", post(countersign))
}

const GRANT_FIELDS: &[&str] = &[
    "ephemeral_public_key",
    "wrapped_key",
    "wrapped_signing_key",
    "certificate",
];
const COLLECTION_FIELDS: &[&str] = &[
    "session_id",
    "token_public_key",
    "identity_key_id",
    "extension_id",
    "collection",
    "key_version",
    "ephemeral_public_key",
    "wrapped_key",
    "signature",
];
const KEY_COLUMNS: &str = "id, identity_id, version, encryption_public_key, signing_public_key, \
    recovery_public_key, self_signature, rotation_signature, recovery_check, retired_at";
const GRANT_COLUMNS: &str = "id, identity_key_id, session_id, ephemeral_public_key, wrapped_key, wrapped_signing_key, certificate";
const COLLECTION_COLUMNS: &str = "id, session_id, identity_key_id, account_id, extension_id, \
    collection, key_version, ephemeral_public_key, wrapped_key, signer_id, signature";
const SESSION_COLUMNS: &str = "id, identity_id, kind, name, user_agent, ip_address, last_used_at, \
    last_used_ip, created_at, expires_at, scopes, extension_id, public_key, token_certificate, \
    token_signer_id, secret_digest";

/// `CollectionKeyGrants::Invalid` and the other refusals these
/// controllers render as 422.
pub(crate) fn refuse(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

fn blank(text: Option<&str>) -> bool {
    text.is_none_or(params::blank)
}

fn public_key(text: Option<&str>) -> bool {
    text.is_some_and(|t| crypto::public_key(t).is_ok())
}

fn well_formed(text: Option<&str>) -> bool {
    crypto::well_formed(text.unwrap_or(""))
}

fn verifies(public: &str, signature: Option<&str>, message: &str) -> bool {
    signature.is_some_and(|s| crypto::verify(public, s, message))
}

fn is_unique_violation(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|e| e.code())
        .is_some_and(|code| code == "23505")
}

/// What a text column stores for a parameter (`ActiveModel::Type::String`).
fn text(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::Array(_) | Value::Object(_) => value.map(Value::to_string),
        other => params::string(other),
    }
}

/// Ruby's `to_s`, for lookups and messages.
fn to_s(value: Option<&Value>) -> String {
    value.map(params::to_s).unwrap_or_default()
}

pub(crate) fn uuid_of(value: Option<&Value>) -> Option<Uuid> {
    value
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
}

/// Ruby's `Array(value)`: nil is empty, a hash becomes its pairs and any
/// other scalar a list of one.
pub(crate) fn array(value: Option<&Value>) -> Vec<Value> {
    match value {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(items)) => items.clone(),
        Some(Value::Object(map)) => map.iter().map(|(k, v)| json!([k, v])).collect(),
        Some(other) => vec![other.clone()],
    }
}

/// `raw.to_unsafe_h.slice(*fields)`, or `message` when it is not a hash.
fn slice(raw: &Value, fields: &[&str], message: &str) -> Result<Map<String, Value>, ApiError> {
    let map = raw.as_object().ok_or_else(|| refuse(message))?;
    Ok(fields
        .iter()
        .filter_map(|f| map.get(*f).map(|v| ((*f).to_string(), v.clone())))
        .collect())
}

fn at(value: Option<NaiveDateTime>, zone: Tz) -> Value {
    value.map_or(Value::Null, |t| json!(time::json(t, zone)))
}

fn id(row: &PgRow, column: &str) -> Result<Option<String>, sqlx::Error> {
    Ok(row
        .try_get::<Option<Uuid>, _>(column)?
        .map(|u| u.to_string()))
}

/// `with_lock` on the signed-in identity: one key change at a time.
async fn lock_identity(conn: &mut PgConnection, identity: Uuid) -> Result<(), ApiError> {
    sqlx::query("SELECT id FROM identities WHERE id = $1 FOR UPDATE")
        .bind(identity)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// One version of a person's account key.
pub(crate) struct Key {
    pub(crate) id: Uuid,
    identity_id: Uuid,
    version: i32,
    encryption_public_key: String,
    signing_public_key: String,
    recovery_public_key: String,
    self_signature: String,
    rotation_signature: Option<String>,
    recovery_check: Option<String>,
    retired_at: Option<NaiveDateTime>,
}

impl Key {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            identity_id: row.try_get("identity_id")?,
            version: row.try_get("version")?,
            encryption_public_key: row.try_get("encryption_public_key")?,
            signing_public_key: row.try_get("signing_public_key")?,
            recovery_public_key: row.try_get("recovery_public_key")?,
            self_signature: row.try_get("self_signature")?,
            rotation_signature: row.try_get("rotation_signature")?,
            recovery_check: row.try_get("recovery_check")?,
            retired_at: row.try_get("retired_at")?,
        })
    }

    fn json(&self, zone: Tz) -> Value {
        json!({
            "id": self.id.to_string(),
            "identity_id": self.identity_id.to_string(),
            "version": self.version,
            "encryption_public_key": self.encryption_public_key,
            "signing_public_key": self.signing_public_key,
            "recovery_public_key": self.recovery_public_key,
            "self_signature": self.self_signature,
            "rotation_signature": self.rotation_signature,
            "recovery_check": self.recovery_check,
            "retired_at": at(self.retired_at, zone),
        })
    }

    fn signed(&self, signature: Option<&str>, message: &str) -> bool {
        verifies(&self.signing_public_key, signature, message)
    }

    /// The core type, for the messages it signs.
    fn core(&self) -> IdentityKey {
        IdentityKey {
            id: self.id.to_string(),
            identity_id: self.identity_id.to_string(),
            version: u32::try_from(self.version).unwrap_or(0),
            encryption_public_key: self.encryption_public_key.clone(),
            signing_public_key: self.signing_public_key.clone(),
            recovery_public_key: self.recovery_public_key.clone(),
            self_signature: self.self_signature.clone(),
            rotation_signature: self.rotation_signature.clone(),
            recovery_check: self.recovery_check.clone(),
            retired_at: None,
        }
    }
}

pub(crate) async fn current_key(
    conn: &mut PgConnection,
    identity: Uuid,
) -> Result<Option<Key>, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {KEY_COLUMNS} FROM identity_keys WHERE identity_id = $1 AND retired_at IS NULL"
    ))
    .bind(identity)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.as_ref().map(Key::from).transpose()?)
}

/// `IdentityKey#full_grant_for?`: a grant to the session with the signing
/// half too.
pub(crate) async fn full_grant(
    conn: &mut PgConnection,
    key: Uuid,
    session: Uuid,
) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM identity_key_grants WHERE identity_key_id = $1 \
         AND session_id = $2 AND wrapped_signing_key IS NOT NULL)",
    )
    .bind(key)
    .bind(session)
    .fetch_one(&mut *conn)
    .await?)
}

/// The signed-in session's own row, for the checks that need its public
/// key.
struct Device {
    id: Uuid,
    identity_id: Uuid,
    name: Option<String>,
    public_key: Option<String>,
    key_token: bool,
    account_id: Option<Uuid>,
    runner: bool,
}

async fn find_session(conn: &mut PgConnection, id: Uuid) -> Result<Option<Device>, ApiError> {
    let row = sqlx::query(
        "SELECT id, identity_id, name, public_key, secret_digest, account_id, kind FROM sessions WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let digest: Option<String> = row.try_get("secret_digest")?;
    Ok(Some(Device {
        id: row.try_get("id")?,
        identity_id: row.try_get("identity_id")?,
        name: row.try_get("name")?,
        public_key: row.try_get("public_key")?,
        key_token: !blank(digest.as_deref()),
        account_id: row.try_get("account_id")?,
        runner: row.try_get::<String, _>("kind")? == crate::auth::RUNNER,
    }))
}

/// `require_device`: only the person's own full app sessions with a
/// registered key manage the account key. A runner passes too, but its
/// rules let it read only (`RUNNER_READ`).
async fn require_device<C>(conn: &mut PgConnection, ctx: &Ctx<C>) -> Result<(), ApiError> {
    let device = find_session(conn, ctx.session.id).await?;
    let ok = (ctx.session.full() || ctx.session.runner())
        && device.is_some_and(|d| !d.key_token && !blank(d.public_key.as_deref()));
    if ok {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "only a signed-in device with a registered key can manage the account key",
        ))
    }
}

fn grant_json(row: &PgRow) -> Result<Value, sqlx::Error> {
    Ok(json!({
        "id": id(row, "id")?,
        "identity_key_id": id(row, "identity_key_id")?,
        "session_id": id(row, "session_id")?,
        "ephemeral_public_key": row.try_get::<String, _>("ephemeral_public_key")?,
        "wrapped_key": row.try_get::<String, _>("wrapped_key")?,
        "wrapped_signing_key": row.try_get::<Option<String>, _>("wrapped_signing_key")?,
        "certificate": row.try_get::<Option<String>, _>("certificate")?,
    }))
}

/// A stored collection key. `/identity_key` lists it with its workspace,
/// `/collection_keys` with its session.
pub(crate) struct CollectionKey {
    id: Uuid,
    pub(crate) session_id: Option<Uuid>,
    pub(crate) identity_key_id: Option<Uuid>,
    account_id: Uuid,
    extension_id: String,
    collection: String,
    key_version: i32,
    ephemeral_public_key: String,
    wrapped_key: String,
    signer_id: Option<Uuid>,
    signature: Option<String>,
}

impl CollectionKey {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            session_id: row.try_get("session_id")?,
            identity_key_id: row.try_get("identity_key_id")?,
            account_id: row.try_get("account_id")?,
            extension_id: row.try_get("extension_id")?,
            collection: row.try_get("collection")?,
            key_version: row.try_get("key_version")?,
            ephemeral_public_key: row.try_get("ephemeral_public_key")?,
            wrapped_key: row.try_get("wrapped_key")?,
            signer_id: row.try_get("signer_id")?,
            signature: row.try_get("signature")?,
        })
    }

    /// `IdentityKeysController#collection_key_json`.
    fn with_account(&self) -> Value {
        json!({
            "id": self.id.to_string(),
            "identity_key_id": self.identity_key_id.map(|u| u.to_string()),
            "account_id": self.account_id.to_string(),
            "extension_id": self.extension_id,
            "collection": self.collection,
            "key_version": self.key_version,
            "ephemeral_public_key": self.ephemeral_public_key,
            "wrapped_key": self.wrapped_key,
            "signer_id": self.signer_id.map(|u| u.to_string()),
            "signature": self.signature,
        })
    }

    /// `CollectionKeysController#grant_json`.
    fn with_session(&self) -> Value {
        json!({
            "id": self.id.to_string(),
            "session_id": self.session_id.map(|u| u.to_string()),
            "identity_key_id": self.identity_key_id.map(|u| u.to_string()),
            "extension_id": self.extension_id,
            "collection": self.collection,
            "key_version": self.key_version,
            "ephemeral_public_key": self.ephemeral_public_key,
            "wrapped_key": self.wrapped_key,
            "signer_id": self.signer_id.map(|u| u.to_string()),
            "signature": self.signature,
        })
    }

    fn held(&self) -> Value {
        json!({
            "extension_id": self.extension_id,
            "collection": self.collection,
            "key_version": self.key_version,
        })
    }

    fn same_version(&self, other: &CollectionKey) -> bool {
        self.account_id == other.account_id
            && self.extension_id == other.extension_id
            && self.collection == other.collection
            && self.key_version == other.key_version
    }
}

async fn collection_keys(
    conn: &mut PgConnection,
    filter: &str,
    id: Uuid,
    account: Option<Uuid>,
) -> Result<Vec<CollectionKey>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLLECTION_COLUMNS} FROM collection_keys WHERE {filter} = $1 \
         AND ($2::uuid IS NULL OR account_id = $2) ORDER BY created_at, id"
    ))
    .bind(id)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .iter()
        .map(CollectionKey::from)
        .collect::<Result<_, _>>()?)
}

/// A new account key's columns from `key_params`, then its validations
/// (`IdentityKey`), with `previous` the version before it.
struct NewKey {
    identity_id: Uuid,
    version: i32,
    encryption_public_key: Option<String>,
    signing_public_key: Option<String>,
    recovery_public_key: Option<String>,
    self_signature: Option<String>,
    recovery_check: Option<String>,
    rotation_signature: Option<String>,
    rotation: bool,
}

impl NewKey {
    /// `params.require(:key)` sliced to the key fields. A first key or a
    /// reset drops the rotation signature; a rotation keeps both, since it
    /// may set a new recovery key.
    fn from(
        params: &Params,
        identity: Uuid,
        version: i32,
        rotation: bool,
    ) -> Result<Self, ApiError> {
        let raw = params.require("key")?;
        let raw = raw
            .as_object()
            .ok_or_else(|| refuse("key must be an object"))?;
        let field = |name: &str| text(raw.get(name));
        Ok(Self {
            identity_id: identity,
            version,
            encryption_public_key: field("encryption_public_key"),
            signing_public_key: field("signing_public_key"),
            recovery_public_key: field("recovery_public_key"),
            self_signature: field("self_signature"),
            recovery_check: field("recovery_check"),
            rotation_signature: if rotation {
                field("rotation_signature")
            } else {
                None
            },
            rotation,
        })
    }

    fn message(&self) -> String {
        messages::identity_key(&IdentityKey {
            id: String::new(),
            identity_id: self.identity_id.to_string(),
            version: u32::try_from(self.version).unwrap_or(0),
            encryption_public_key: self.encryption_public_key.clone().unwrap_or_default(),
            signing_public_key: self.signing_public_key.clone().unwrap_or_default(),
            recovery_public_key: self.recovery_public_key.clone().unwrap_or_default(),
            self_signature: String::new(),
            rotation_signature: None,
            recovery_check: None,
            retired_at: None,
        })
    }

    fn errors(&self, previous: Option<&Key>) -> Vec<String> {
        let mut errors = Vec::new();
        for (field, label) in [
            (&self.encryption_public_key, "Encryption public key"),
            (&self.signing_public_key, "Signing public key"),
            (&self.recovery_public_key, "Recovery public key"),
        ] {
            if !public_key(field.as_deref()) {
                errors.push(format!("{label} is not a P-256 public key"));
            }
        }
        if !errors.is_empty() {
            return errors;
        }
        let message = self.message();
        let signing = self.signing_public_key.as_deref().unwrap_or_default();
        if !verifies(signing, self.self_signature.as_deref(), &message) {
            errors.push("Self signature does not verify".into());
        }
        let checked = !blank(self.recovery_check.as_deref());
        if !self.rotation {
            if !checked && self.version == 1 {
                errors.push("Recovery check is required on a first key".into());
            } else if !checked {
                errors.push(
                    "Rotation signature does not verify with the previous version's key".into(),
                );
            }
            return errors;
        }
        let rotation = format!("rotate|{message}");
        if !previous.is_some_and(|p| p.signed(self.rotation_signature.as_deref(), &rotation)) {
            errors
                .push("Rotation signature does not verify with the previous version's key".into());
        }
        // Recovery finds the code's check on the newest version that has
        // one, so a check goes exactly where the recovery key changes.
        let replaces = previous.is_some_and(|p| {
            self.recovery_public_key.as_deref() != Some(p.recovery_public_key.as_str())
        });
        if replaces && !checked {
            errors.push("Recovery check is required when the recovery key changes".into());
        } else if !replaces && checked {
            errors
                .push("Recovery check belongs only on a key that changes the recovery key".into());
        }
        errors
    }

    async fn insert(&self, conn: &mut PgConnection) -> Result<Key, ApiError> {
        let previous = sqlx::query(&format!(
            "SELECT {KEY_COLUMNS} FROM identity_keys WHERE identity_id = $1 AND version = $2"
        ))
        .bind(self.identity_id)
        .bind(self.version - 1)
        .fetch_optional(&mut *conn)
        .await?;
        let previous = previous.as_ref().map(Key::from).transpose()?;
        let errors = self.errors(previous.as_ref());
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let stamp = time::now();
        let row = sqlx::query(&format!(
            "INSERT INTO identity_keys (identity_id, version, encryption_public_key, signing_public_key, \
             recovery_public_key, self_signature, recovery_check, rotation_signature, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING {KEY_COLUMNS}"
        ))
        .bind(self.identity_id)
        .bind(self.version)
        .bind(&self.encryption_public_key)
        .bind(&self.signing_public_key)
        .bind(&self.recovery_public_key)
        .bind(&self.self_signature)
        .bind(&self.recovery_check)
        .bind(&self.rotation_signature)
        .bind(stamp)
        .fetch_one(&mut *conn)
        .await?;
        Ok(Key::from(&row)?)
    }
}

/// `IdentityKeyGrant` validations and insert. `session` is `None` for the
/// recovery grant.
async fn insert_grant(
    conn: &mut PgConnection,
    key: &Key,
    raw: &Map<String, Value>,
    session: Option<&Device>,
) -> Result<Value, ApiError> {
    let ephemeral = text(raw.get("ephemeral_public_key"));
    let wrapped = text(raw.get("wrapped_key"));
    let wrapped_signing = text(raw.get("wrapped_signing_key"));
    let certificate = text(raw.get("certificate"));
    let signing = !blank(wrapped_signing.as_deref());
    let mut errors = Vec::new();
    if !public_key(ephemeral.as_deref()) {
        errors.push("Ephemeral public key is not a P-256 public key".to_string());
    }
    if !well_formed(wrapped.as_deref()) {
        errors.push("Wrapped key is not an encrypted value".into());
    }
    if signing && !well_formed(wrapped_signing.as_deref()) {
        errors.push("Wrapped signing key is not an encrypted value".into());
    }
    if signing && session.is_some_and(|d| d.runner) {
        errors.push("A runner gets only the decrypting half of the account key".into());
    }
    match session {
        None if !signing => {
            errors.push("Wrapped signing key is required for the recovery key".into())
        }
        None => {}
        Some(device) => {
            let public = device.public_key.as_deref().filter(|p| !params::blank(p));
            match public {
                Some(public) if device.identity_id == key.identity_id && !device.key_token => {
                    let message = messages::device(
                        &key.identity_id.to_string(),
                        u32::try_from(key.version).unwrap_or(0),
                        &device.id.to_string(),
                        public,
                        signing,
                    );
                    if !key.signed(certificate.as_deref(), &message) {
                        errors.push("Certificate does not verify with the account key".into());
                    }
                }
                _ => errors
                    .push("Session must be a device of the same person with a public key".into()),
            }
        }
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let stamp = time::now();
    let row = sqlx::query(&format!(
        "INSERT INTO identity_key_grants (identity_key_id, session_id, ephemeral_public_key, wrapped_key, \
         wrapped_signing_key, certificate, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING {GRANT_COLUMNS}"
    ))
    .bind(key.id)
    .bind(session.map(|s| s.id))
    .bind(&ephemeral)
    .bind(&wrapped)
    .bind(&wrapped_signing)
    .bind(&certificate)
    .bind(stamp)
    .fetch_one(&mut *conn)
    .await;
    match row {
        Ok(row) => Ok(grant_json(&row)?),
        Err(e) if is_unique_violation(&e) => Err(refuse("that device is already approved")),
        Err(e) => Err(e.into()),
    }
}

/// `add_grants`: each raw grant names one of the person's sessions.
async fn add_grants(
    conn: &mut PgConnection,
    identity: Uuid,
    key: &Key,
    raws: &[Map<String, Value>],
) -> Result<Vec<Value>, ApiError> {
    let mut made = Vec::with_capacity(raws.len());
    for raw in raws {
        let device = match uuid_of(raw.get("session_id")) {
            Some(id) => find_session(conn, id)
                .await?
                .filter(|d| d.identity_id == identity),
            None => None,
        };
        let device = device
            .ok_or_else(|| refuse(format!("unknown device {}", to_s(raw.get("session_id")))))?;
        let approved: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM identity_key_grants WHERE identity_key_id = $1 AND session_id = $2)",
        )
        .bind(key.id)
        .bind(device.id)
        .fetch_one(&mut *conn)
        .await?;
        if approved {
            let name = device.name.as_deref().unwrap_or("that device");
            return Err(refuse(format!("{name} is already approved")));
        }
        made.push(insert_grant(conn, key, raw, Some(&device)).await?);
    }
    Ok(made)
}

fn grant_params(raw: &Value) -> Result<Map<String, Value>, ApiError> {
    let mut fields = GRANT_FIELDS.to_vec();
    fields.push("session_id");
    slice(raw, &fields, "each grant must be an object")
}

/// `add_recovery_grant`: the key wrapped to the recovery key, with no
/// session and no certificate.
async fn add_recovery_grant(
    conn: &mut PgConnection,
    params: &Params,
    key: &Key,
) -> Result<(), ApiError> {
    let raw = slice(
        params.require("recovery_grant")?,
        GRANT_FIELDS,
        "each grant must be an object",
    )?;
    let mut raw = raw;
    raw.remove("certificate");
    insert_grant(conn, key, &raw, None).await?;
    Ok(())
}

/// `retire`: the key stops being current and loses its grants, and unless
/// kept, the collection keys wrapped to it and the signatures it made.
async fn retire(
    conn: &mut PgConnection,
    key: &Key,
    keep_signatures: bool,
    keep_collection_keys: bool,
) -> Result<(), ApiError> {
    let stamp = time::now();
    sqlx::query("UPDATE identity_keys SET retired_at = $2, updated_at = $2 WHERE id = $1")
        .bind(key.id)
        .bind(stamp)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM identity_key_grants WHERE identity_key_id = $1")
        .bind(key.id)
        .execute(&mut *conn)
        .await?;
    if !keep_collection_keys {
        sqlx::query("DELETE FROM collection_keys WHERE identity_key_id = $1")
            .bind(key.id)
            .execute(&mut *conn)
            .await?;
    }
    if !keep_signatures {
        sqlx::query("DELETE FROM identity_key_signatures WHERE signer_id = $1")
            .bind(key.id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// `add_collection_keys`: grants wrapped to `key`, grouped by the
/// workspace each names, which must be one of the user's.
async fn add_collection_keys(
    conn: &mut PgConnection,
    user: Uuid,
    identity: Uuid,
    key: &Key,
    raws: Option<&Value>,
    granter: Option<Uuid>,
) -> Result<Vec<CollectionKey>, ApiError> {
    let mut groups: Vec<(String, Vec<Value>)> = Vec::new();
    for raw in array(raws) {
        let Value::Object(map) = &raw else {
            return Err(refuse("each grant must be an object"));
        };
        let account = to_s(map.get("account_id"));
        match groups.iter_mut().find(|(a, _)| *a == account) {
            Some((_, grants)) => grants.push(raw),
            None => groups.push((account, vec![raw])),
        }
    }
    let mut added = Vec::new();
    for (account, raws) in groups {
        let workspace: Option<Uuid> = match Uuid::parse_str(&account) {
            Ok(id) => {
                sqlx::query_scalar(
                    "SELECT account_id FROM memberships WHERE user_id = $1 AND account_id = $2",
                )
                .bind(user)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?
            }
            Err(_) => None,
        };
        let workspace = workspace.ok_or_else(|| refuse(format!("unknown workspace {account}")))?;
        let raws: Vec<Value> = raws
            .into_iter()
            .map(|mut raw| {
                raw["identity_key_id"] = json!(key.id.to_string());
                raw
            })
            .collect();
        let grants = Grants {
            account: workspace,
            identity,
            granter,
            signer: Some(key),
            tokens: &[],
        };
        added.extend(grants.add(conn, &raws).await?);
    }
    Ok(added)
}

/// `CollectionKeyGrants`: checks and stores wrapped collection keys for key
/// holders in one workspace.
pub(crate) struct Grants<'a> {
    pub(crate) account: Uuid,
    pub(crate) identity: Uuid,
    /// Every grant must be for a key this session holds.
    pub(crate) granter: Option<Uuid>,
    /// Signs grants to an identity key.
    pub(crate) signer: Option<&'a Key>,
    /// Other members' tokens a grant may name by `token_public_key`.
    pub(crate) tokens: &'a [Uuid],
}

enum Holder {
    Key(Key),
    Session(Device),
}

impl Grants<'_> {
    pub(crate) async fn add(
        &self,
        conn: &mut PgConnection,
        raws: &[Value],
    ) -> Result<Vec<CollectionKey>, ApiError> {
        let mut made = Vec::with_capacity(raws.len());
        for raw in raws {
            made.push(self.build(conn, raw).await?);
        }
        Ok(made)
    }

    async fn build(&self, conn: &mut PgConnection, raw: &Value) -> Result<CollectionKey, ApiError> {
        let attrs = slice(raw, COLLECTION_FIELDS, "each grant must be an object")?;
        let holder = self.holder_for(conn, &attrs).await?;
        let extension_id = to_s(attrs.get("extension_id"));
        let collection = to_s(attrs.get("collection"));
        let current = self
            .current_version(conn, &extension_id, &collection)
            .await?;
        let asked = attrs.get("key_version").map_or(0, preferences::integer);
        if asked != current {
            return Err(refuse(format!(
                "key version must be {current}, the collection's current key"
            )));
        }
        if let Some(granter) = self.granter
            && !holds(
                conn,
                granter,
                self.identity,
                self.account,
                &extension_id,
                &collection,
                current,
            )
            .await?
        {
            return Err(refuse("this device can only pass on keys it holds"));
        }
        self.save(conn, &attrs, holder, current).await
    }

    /// A disabled extension has no install but keeps its keys, so its
    /// newest stored key stays current.
    async fn current_version(
        &self,
        conn: &mut PgConnection,
        extension_id: &str,
        collection: &str,
    ) -> Result<i64, ApiError> {
        let install = install_version(conn, self.account, extension_id, collection).await?;
        let version = match install {
            Some(version) => version,
            None => sqlx::query_scalar::<_, Option<i32>>(
                "SELECT max(key_version) FROM collection_keys WHERE account_id = $1 \
                 AND extension_id = $2 AND collection = $3",
            )
            .bind(self.account)
            .bind(extension_id)
            .bind(collection)
            .fetch_one(&mut *conn)
            .await?
            .map(i64::from),
        };
        version.ok_or_else(|| {
            refuse(format!(
                "{extension_id}'s {collection} is not end-to-end encrypted"
            ))
        })
    }

    async fn holder_for(
        &self,
        conn: &mut PgConnection,
        attrs: &Map<String, Value>,
    ) -> Result<Holder, ApiError> {
        let present = |name: &str| attrs.get(name).is_some_and(params::present);
        if present("identity_key_id") {
            if present("session_id") {
                return Err(refuse("a key has exactly one holder"));
            }
            // Shared lock: a reset or rotation cannot retire the key
            // between this check and the insert.
            let row = match uuid_of(attrs.get("identity_key_id")) {
                Some(id) => sqlx::query(&format!(
                    "SELECT {KEY_COLUMNS} FROM identity_keys WHERE id = $1 AND retired_at IS NULL FOR SHARE"
                ))
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?,
                None => None,
            };
            let key = row.as_ref().map(Key::from).transpose()?.ok_or_else(|| {
                refuse(format!(
                    "unknown or retired account key {}",
                    to_s(attrs.get("identity_key_id"))
                ))
            })?;
            let member: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id \
                 WHERE m.account_id = $1 AND u.identity_id = $2)",
            )
            .bind(self.account)
            .bind(key.identity_id)
            .fetch_one(&mut *conn)
            .await?;
            if !member {
                return Err(refuse(
                    "that account key's owner is not a member of this workspace",
                ));
            }
            return Ok(Holder::Key(key));
        }
        if present("session_id") && present("token_public_key") {
            return Err(refuse("a key has exactly one holder"));
        }
        // Rails names another member's token by its public key but, outside
        // a re-key, looks it up among the signed-in person's own sessions,
        // so `tokens` is empty and none is found.
        let session = if present("token_public_key") {
            let id: Option<Uuid> = sqlx::query_scalar(
                "SELECT id FROM sessions WHERE id = ANY($1) AND identity_id <> $2 AND public_key = $3 LIMIT 1",
            )
            .bind(self.tokens)
            .bind(self.identity)
            .bind(to_s(attrs.get("token_public_key")))
            .fetch_optional(&mut *conn)
            .await?;
            match id {
                Some(id) => find_session(conn, id).await?,
                None => None,
            }
        } else {
            match uuid_of(attrs.get("session_id")) {
                Some(id) => find_session(conn, id)
                    .await?
                    .filter(|d| d.identity_id == self.identity),
                None => None,
            }
        };
        let session = session.ok_or_else(|| {
            let named = match attrs.get("session_id") {
                None | Some(Value::Null) => "token".to_string(),
                other => to_s(other),
            };
            refuse(format!("unknown key holder {named}"))
        })?;
        if !session.key_token {
            return Err(refuse(
                "only a token that carries keys can hold them itself; devices hold them through the account key",
            ));
        }
        if session.account_id.is_some_and(|a| a != self.account) {
            return Err(refuse(
                "a token bound to another workspace cannot hold this workspace's keys",
            ));
        }
        Ok(Holder::Session(session))
    }

    /// `CollectionKey` validations, then the insert.
    async fn save(
        &self,
        conn: &mut PgConnection,
        attrs: &Map<String, Value>,
        holder: Holder,
        version: i64,
    ) -> Result<CollectionKey, ApiError> {
        let extension_id = text(attrs.get("extension_id"));
        let collection = text(attrs.get("collection"));
        let ephemeral = text(attrs.get("ephemeral_public_key"));
        let wrapped = text(attrs.get("wrapped_key"));
        let signature = text(attrs.get("signature"));
        let mut errors = Vec::new();
        if blank(extension_id.as_deref()) {
            errors.push("Extension can't be blank".to_string());
        }
        if blank(collection.as_deref()) {
            errors.push("Collection can't be blank".into());
        }
        if version <= 0 {
            errors.push("Key version must be greater than 0".into());
        }
        if !well_formed(wrapped.as_deref()) {
            errors.push("Wrapped key is not an encrypted value".into());
        }
        if !public_key(ephemeral.as_deref()) {
            errors.push("Ephemeral public key is not a P-256 public key".into());
        }
        let (session_id, identity_key_id, signer_id) = match &holder {
            Holder::Session(device) => {
                if blank(device.public_key.as_deref()) {
                    errors.push("Session has no public key".into());
                }
                (Some(device.id), None, None)
            }
            Holder::Key(key) => {
                let message = grant_message(
                    self.account,
                    extension_id.as_deref().unwrap_or_default(),
                    collection.as_deref().unwrap_or_default(),
                    version,
                    &key.encryption_public_key,
                    ephemeral.as_deref().unwrap_or_default(),
                    wrapped.as_deref().unwrap_or_default(),
                );
                if !self
                    .signer
                    .is_some_and(|s| s.signed(signature.as_deref(), &message))
                {
                    errors.push("Signature does not verify with the signer's account key".into());
                }
                (None, Some(key.id), self.signer.map(|s| s.id))
            }
        };
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let version = i32::try_from(version).map_err(|_| refuse("Key version is not a number"))?;
        let stamp = time::now();
        let row = sqlx::query(&format!(
            "INSERT INTO collection_keys (session_id, identity_key_id, account_id, extension_id, collection, \
             key_version, ephemeral_public_key, wrapped_key, signer_id, signature, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING {COLLECTION_COLUMNS}"
        ))
        .bind(session_id)
        .bind(identity_key_id)
        .bind(self.account)
        .bind(&extension_id)
        .bind(&collection)
        .bind(version)
        .bind(&ephemeral)
        .bind(&wrapped)
        .bind(signer_id)
        .bind(&signature)
        .bind(stamp)
        .fetch_one(&mut *conn)
        .await;
        match row {
            Ok(row) => Ok(CollectionKey::from(&row)?),
            Err(e) if is_unique_violation(&e) => Err(refuse("a key holder already has that key")),
            Err(e) => Err(e.into()),
        }
    }
}

/// `CollectionKey#message`. The version is written as Ruby interpolates
/// it, so a version below 1 still makes a message to check against.
fn grant_message(
    account: Uuid,
    extension_id: &str,
    collection: &str,
    version: i64,
    public_key: &str,
    ephemeral: &str,
    wrapped: &str,
) -> String {
    match u32::try_from(version) {
        Ok(version) => messages::collection_grant(
            &account.to_string(),
            extension_id,
            collection,
            version,
            public_key,
            ephemeral,
            wrapped,
        ),
        Err(_) => format!(
            "collection-key|{account}|{extension_id}|{collection}|{version}|{public_key}|{ephemeral}|{wrapped}"
        ),
    }
}

/// The installed extension's key version for a collection: `None` when
/// the extension is not installed, `Some(None)` when the collection is not
/// end-to-end encrypted.
async fn install_version(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    collection: &str,
) -> Result<Option<Option<i64>>, ApiError> {
    let encrypted: Option<Value> = sqlx::query_scalar(
        "SELECT encrypted_collections FROM extension_installs WHERE account_id = $1 AND extension_id = $2",
    )
    .bind(account)
    .bind(extension_id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(encrypted.map(|e| match e.get(collection) {
        None | Some(Value::Null) => None,
        Some(v) => Some(preferences::integer(v)),
    }))
}

/// `CollectionKeyGrants.holds?`: the session holds the key itself, or
/// through its person's current account key once that key is granted to
/// it.
pub(crate) async fn holds(
    conn: &mut PgConnection,
    session: Uuid,
    identity: Uuid,
    account: Uuid,
    extension_id: &str,
    collection: &str,
    version: i64,
) -> Result<bool, ApiError> {
    let Ok(version) = i32::try_from(version) else {
        return Ok(false);
    };
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM collection_keys c WHERE c.account_id = $1 AND c.extension_id = $2 \
         AND c.collection = $3 AND c.key_version = $4 AND (c.session_id = $5 OR c.identity_key_id = \
         (SELECT k.id FROM identity_keys k WHERE k.identity_id = $6 AND k.retired_at IS NULL \
         AND EXISTS (SELECT 1 FROM identity_key_grants g WHERE g.identity_key_id = k.id AND g.session_id = $5))))",
    )
    .bind(account)
    .bind(extension_id)
    .bind(collection)
    .bind(version)
    .bind(session)
    .bind(identity)
    .fetch_one(&mut *conn)
    .await?)
}

/// `add_signatures`: `key` signs other members' current keys, replacing
/// any signature it made on them before.
async fn add_signatures<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    key: &Key,
    raws: Option<&Value>,
) -> Result<Vec<Value>, ApiError> {
    let mut made = Vec::new();
    for raw in array(raws) {
        let raw = raw
            .as_object()
            .ok_or_else(|| refuse("each signature must be an object"))?;
        let row =
            match uuid_of(raw.get("subject_id")) {
                Some(id) => sqlx::query(&format!(
                    "SELECT {KEY_COLUMNS} FROM identity_keys WHERE id = $1 AND retired_at IS NULL"
                ))
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?,
                None => None,
            };
        let subject = row.as_ref().map(Key::from).transpose()?.ok_or_else(|| {
            refuse(format!(
                "unknown account key {}",
                to_s(raw.get("subject_id"))
            ))
        })?;
        let shared: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM memberships mine JOIN memberships theirs \
             ON theirs.account_id = mine.account_id JOIN users u ON u.id = theirs.user_id \
             WHERE mine.user_id = $1 AND u.identity_id = $2)",
        )
        .bind(ctx.user.id)
        .bind(subject.identity_id)
        .fetch_one(&mut *conn)
        .await?;
        if !shared {
            return Err(refuse(
                "you can only sign the keys of people you share a workspace with",
            ));
        }
        sqlx::query("DELETE FROM identity_key_signatures WHERE signer_id = $1 AND subject_id = $2")
            .bind(key.id)
            .bind(subject.id)
            .execute(&mut *conn)
            .await?;
        let signature = text(raw.get("signature"));
        if key.identity_id == subject.identity_id {
            return Err(refuse("Subject must be another person's key"));
        }
        let message = messages::verification(&subject.core());
        if !key.signed(signature.as_deref(), &message) {
            return Err(refuse("Signature does not verify with the signer's key"));
        }
        let stamp = time::now();
        let row = sqlx::query(
            "INSERT INTO identity_key_signatures (signer_id, subject_id, signature, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $4) RETURNING id, signer_id, subject_id, signature",
        )
        .bind(key.id)
        .bind(subject.id)
        .bind(&signature)
        .bind(stamp)
        .fetch_one(&mut *conn)
        .await;
        let row = match row {
            Ok(row) => row,
            Err(e) if is_unique_violation(&e) => {
                return Err(refuse(
                    "that key was signed at the same time; reload and try again",
                ));
            }
            Err(e) => return Err(e.into()),
        };
        made.push(json!({
            "id": id(&row, "id")?,
            "signer_id": id(&row, "signer_id")?,
            "subject_id": id(&row, "subject_id")?,
            "signature": row.try_get::<String, _>("signature")?,
        }));
    }
    Ok(made)
}

/// `GET /identity_key`: every version, this device's grant, the person's
/// devices, the workspace's other members' keys and the collection keys
/// wrapped to the current key.
async fn show(
    ctx: Ctx<IdentityKeysController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    require_device(&mut conn, &ctx).await?;
    let identity = ctx.session.identity_id;
    let zone = ctx.zone;
    let keys = sqlx::query(&format!(
        "SELECT {KEY_COLUMNS} FROM identity_keys WHERE identity_id = $1 ORDER BY version"
    ))
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(Key::from)
    .collect::<Result<Vec<_>, _>>()?;
    let current = keys.iter().find(|k| k.retired_at.is_none());
    let mut grant = Value::Null;
    let mut recovery_grant = Value::Null;
    let mut approvals: Vec<(Uuid, bool, Option<String>)> = Vec::new();
    let mut held = Vec::new();
    if let Some(current) = current {
        let rows = sqlx::query(&format!(
            "SELECT {GRANT_COLUMNS} FROM identity_key_grants WHERE identity_key_id = $1 ORDER BY created_at, id"
        ))
        .bind(current.id)
        .fetch_all(&mut *conn)
        .await?;
        // A runner gets its own grant and its workspace's keys, never the
        // recovery grant or another workspace's keys.
        let runner = ctx.session.runner();
        for row in &rows {
            match row.try_get::<Option<Uuid>, _>("session_id")? {
                None if recovery_grant.is_null() && !runner => recovery_grant = grant_json(row)?,
                None => {}
                Some(session) => {
                    if session == ctx.session.id {
                        grant = grant_json(row)?;
                    }
                    let signing: Option<String> = row.try_get("wrapped_signing_key")?;
                    approvals.push((
                        session,
                        !blank(signing.as_deref()),
                        row.try_get("certificate")?,
                    ));
                }
            }
        }
        let account = runner.then_some(ctx.account.id);
        held = collection_keys(&mut conn, "identity_key_id", current.id, account).await?;
    }
    let devices = sqlx::query(
        "SELECT id, kind, name, user_agent, public_key, created_at, last_used_at FROM sessions \
         WHERE identity_id = $1 AND secret_digest IS NULL AND public_key IS NOT NULL ORDER BY created_at",
    )
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        let id: Uuid = row.try_get("id")?;
        let approval = approvals.iter().find(|(s, _, _)| *s == id);
        Ok(json!({
            "id": id.to_string(),
            "kind": row.try_get::<String, _>("kind")?,
            "name": row.try_get::<Option<String>, _>("name")?,
            "user_agent": row.try_get::<Option<String>, _>("user_agent")?,
            "public_key": row.try_get::<Option<String>, _>("public_key")?,
            "created_at": time::json(row.try_get("created_at")?, zone),
            "last_used_at": at(row.try_get("last_used_at")?, zone),
            "current": id == ctx.session.id,
            "approved": approval.is_some(),
            "signing": approval.is_some_and(|(_, signing, _)| *signing),
            "certificate": approval.and_then(|(_, _, c)| c.clone()),
        }))
    })
    .collect::<Result<Vec<_>, sqlx::Error>>()?;
    let members = members(&mut conn, &ctx).await?;
    Ok(Json(json!({
        "identity_id": identity.to_string(),
        "keys": keys.iter().map(|k| k.json(zone)).collect::<Vec<_>>(),
        "grant": grant,
        "recovery_grant": recovery_grant,
        "devices": devices,
        "members": members,
        "collection_keys": held.iter().map(CollectionKey::with_account).collect::<Vec<_>>(),
    })))
}

/// The workspace's other members, each with every version of their key and
/// the signatures the signed-in person's keys made on them.
async fn members<C>(conn: &mut PgConnection, ctx: &Ctx<C>) -> Result<Vec<Value>, ApiError> {
    let identity = ctx.session.identity_id;
    let users = sqlx::query(
        "SELECT u.identity_id, u.name, i.email_address FROM users u \
         JOIN memberships m ON m.user_id = u.id JOIN identities i ON i.id = u.identity_id \
         WHERE m.account_id = $1 AND u.identity_id <> $2 ORDER BY u.created_at",
    )
    .bind(ctx.account.id)
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?;
    let signatures = sqlx::query(
        "SELECT signer_id, subject_id, signature FROM identity_key_signatures \
         WHERE signer_id IN (SELECT id FROM identity_keys WHERE identity_id = $1) ORDER BY created_at, id",
    )
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?;
    let ids = users
        .iter()
        .map(|user| user.try_get::<Uuid, _>("identity_id"))
        .collect::<Result<Vec<_>, _>>()?;
    let all_keys = sqlx::query(&format!(
        "SELECT {KEY_COLUMNS} FROM identity_keys WHERE identity_id = ANY($1) ORDER BY version"
    ))
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(Key::from)
    .collect::<Result<Vec<_>, _>>()?;
    let mut out = Vec::with_capacity(users.len());
    for (user, member) in users.iter().zip(ids) {
        let keys: Vec<&Key> = all_keys
            .iter()
            .filter(|k| k.identity_id == member)
            .collect();
        let mut theirs = Vec::new();
        for key in &keys {
            for row in &signatures {
                if row.try_get::<Uuid, _>("subject_id")? == key.id {
                    theirs.push(json!({
                        "signer_id": id(row, "signer_id")?,
                        "subject_id": id(row, "subject_id")?,
                        "signature": row.try_get::<String, _>("signature")?,
                    }));
                }
            }
        }
        out.push(json!({
            "identity_id": member.to_string(),
            "name": user.try_get::<String, _>("name")?,
            "email_address": user.try_get::<String, _>("email_address")?,
            "keys": keys.iter().map(|k| k.json(ctx.zone)).collect::<Vec<_>>(),
            "signatures": theirs,
        }));
    }
    Ok(out)
}

/// `POST /identity_key`: the person's first key, or a new one after a
/// reset. Keys this device held itself move to the new key.
async fn create(
    ctx: Ctx<IdentityKeysController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    {
        let mut conn = state.pool.acquire().await?;
        require_device(&mut conn, &ctx).await?;
    }
    let params = Params::from_request(request, &state).await?;
    let identity = ctx.session.identity_id;
    let mut tx = state.pool.begin().await?;
    lock_identity(&mut tx, identity).await?;
    if current_key(&mut tx, identity).await?.is_some() {
        return Err(refuse("an account key already exists; reset it first"));
    }
    let latest: Option<i32> =
        sqlx::query_scalar("SELECT max(version) FROM identity_keys WHERE identity_id = $1")
            .bind(identity)
            .fetch_one(&mut *tx)
            .await?;
    let key = NewKey::from(&params, identity, latest.unwrap_or(0) + 1, false)?
        .insert(&mut tx)
        .await?;
    let mut grant = grant_params(params.require("grant")?)?;
    grant.insert("session_id".into(), json!(ctx.session.id.to_string()));
    add_grants(&mut tx, identity, &key, &[grant]).await?;
    add_recovery_grant(&mut tx, &params, &key).await?;
    if !full_grant(&mut tx, key.id, ctx.session.id).await? {
        return Err(refuse("the first device must hold the whole key"));
    }
    let moved = add_collection_keys(
        &mut tx,
        ctx.user.id,
        identity,
        &key,
        params.get("collection_keys"),
        Some(ctx.session.id),
    )
    .await?;
    for grant in &moved {
        sqlx::query(
            "DELETE FROM collection_keys WHERE session_id = $1 AND account_id = $2 \
             AND extension_id = $3 AND collection = $4 AND key_version = $5",
        )
        .bind(ctx.session.id)
        .bind(grant.account_id)
        .bind(&grant.extension_id)
        .bind(&grant.collection)
        .bind(grant.key_version)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(key.json(ctx.zone))).into_response())
}

/// `DELETE /identity_key`: the reset. Retires the key and every collection
/// key wrapped to it.
async fn destroy(
    ctx: Ctx<IdentityKeysController>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    require_device(&mut tx, &ctx).await?;
    let identity = ctx.session.identity_id;
    lock_identity(&mut tx, identity).await?;
    let Some(key) = current_key(&mut tx, identity).await? else {
        return Ok(StatusCode::NO_CONTENT);
    };
    // Any signed-in device could otherwise throw away a key the person
    // still holds on another device.
    if !full_grant(&mut tx, key.id, ctx.session.id).await? {
        let held: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM identity_key_grants WHERE identity_key_id = $1 \
             AND session_id IS NOT NULL AND wrapped_signing_key IS NOT NULL)",
        )
        .bind(key.id)
        .fetch_one(&mut *tx)
        .await?;
        if held {
            return Err(refuse(
                "a device that holds the account key is still signed in; reset from it, or sign it out first",
            ));
        }
    }
    retire(&mut tx, &key, false, false).await?;
    super::workflow_keys::delete_of_identity(&mut tx, identity).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `PUT /identity_key/rotate`: the next version, signed by the current
/// one, granted to the devices that stay and holding every collection key
/// the old one signed.
async fn rotate(
    ctx: Ctx<IdentityKeysController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    {
        let mut conn = state.pool.acquire().await?;
        require_device(&mut conn, &ctx).await?;
    }
    let params = Params::from_request(request, &state).await?;
    let identity = ctx.session.identity_id;
    let mut tx = state.pool.begin().await?;
    lock_identity(&mut tx, identity).await?;
    let old = current_key(&mut tx, identity)
        .await?
        .ok_or_else(|| refuse("there is no account key to replace"))?;
    if !full_grant(&mut tx, old.id, ctx.session.id).await? {
        return Err(refuse("this device does not hold the account key"));
    }
    let asked: Vec<Uuid> = array(params.get("revoke_session_ids"))
        .iter()
        .filter_map(|v| uuid_of(Some(v)))
        .collect();
    let revoked: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE identity_id = $1 AND id = ANY($2)")
            .bind(identity)
            .bind(&asked)
            .fetch_all(&mut *tx)
            .await?;
    if revoked.contains(&ctx.session.id) {
        return Err(refuse(
            "the session making this change cannot revoke itself",
        ));
    }
    // A device opens only keys its own account key signed, so only those
    // can be asked of it again.
    let held: Vec<CollectionKey> = collection_keys(&mut tx, "identity_key_id", old.id, None)
        .await?
        .into_iter()
        .filter(|k| k.signer_id == Some(old.id))
        .collect();
    let signed: Vec<(Uuid, Uuid)> =
        sqlx::query("SELECT id, subject_id FROM identity_key_signatures WHERE signer_id = $1")
            .bind(old.id)
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .map(|row| Ok((row.try_get("id")?, row.try_get("subject_id")?)))
            .collect::<Result<_, sqlx::Error>>()?;
    // Its collection keys stay until the new ones are in: a disabled
    // extension's current key version is read from them.
    retire(&mut tx, &old, true, true).await?;
    let key = NewKey::from(&params, identity, old.version + 1, true)?
        .insert(&mut tx)
        .await?;
    let grants = array(Some(params.require("grants")?))
        .iter()
        .map(grant_params)
        .collect::<Result<Vec<_>, _>>()?;
    add_grants(&mut tx, identity, &key, &grants).await?;
    add_recovery_grant(&mut tx, &params, &key).await?;
    if !full_grant(&mut tx, key.id, ctx.session.id).await? {
        return Err(refuse("the new key must be granted to this device"));
    }
    let added = add_collection_keys(
        &mut tx,
        ctx.user.id,
        identity,
        &key,
        params.get("collection_keys"),
        None,
    )
    .await?;
    let mut missing: Vec<String> = Vec::new();
    for h in held
        .iter()
        .filter(|h| !added.iter().any(|a| a.same_version(h)))
    {
        let install =
            install_version(&mut tx, h.account_id, &h.extension_id, &h.collection).await?;
        if install == Some(Some(i64::from(h.key_version))) {
            let name = format!("{}'s {}", h.extension_id, h.collection);
            if !missing.contains(&name) {
                missing.push(name);
            }
        }
    }
    if !missing.is_empty() {
        return Err(refuse(format!(
            "the new key must also hold {}",
            missing.join(", ")
        )));
    }
    sqlx::query("DELETE FROM collection_keys WHERE identity_key_id = $1")
        .bind(old.id)
        .execute(&mut *tx)
        .await?;
    let resigned: Vec<Uuid> = add_signatures(&mut tx, &ctx, &key, params.get("signatures"))
        .await?
        .iter()
        .filter_map(|s| uuid_of(s.get("subject_id")))
        .collect();
    // Members of other workspaces were not listed to the device, so the old
    // key's signatures on them stay until the device signs them again.
    let dropped: Vec<Uuid> = signed
        .iter()
        .filter(|(_, subject)| resigned.contains(subject))
        .map(|(id, _)| *id)
        .collect();
    sqlx::query("DELETE FROM identity_key_signatures WHERE id = ANY($1)")
        .bind(&dropped)
        .execute(&mut *tx)
        .await?;
    // Grants and collection keys to these sessions go with them (foreign
    // keys cascade, as `Session` `dependent: :delete_all` does).
    sqlx::query("DELETE FROM sessions WHERE id = ANY($1)")
        .bind(&revoked)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(key.json(ctx.zone)).into_response())
}

/// `POST /identity_key/grants`: approves devices.
async fn grants(
    ctx: Ctx<IdentityKeysController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    {
        let mut conn = state.pool.acquire().await?;
        require_device(&mut conn, &ctx).await?;
    }
    let params = Params::from_request(request, &state).await?;
    let identity = ctx.session.identity_id;
    let mut tx = state.pool.begin().await?;
    lock_identity(&mut tx, identity).await?;
    let key = current_key(&mut tx, identity)
        .await?
        .ok_or_else(|| refuse("there is no account key"))?;
    let raws = array(Some(params.require("grants")?))
        .iter()
        .map(grant_params)
        .collect::<Result<Vec<_>, _>>()?;
    let made = add_grants(&mut tx, identity, &key, &raws).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(made)).into_response())
}

/// `POST /identity_key/signatures`: signs other members' keys.
async fn signatures(
    ctx: Ctx<IdentityKeysController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    {
        let mut conn = state.pool.acquire().await?;
        require_device(&mut conn, &ctx).await?;
    }
    let params = Params::from_request(request, &state).await?;
    let identity = ctx.session.identity_id;
    let mut tx = state.pool.begin().await?;
    lock_identity(&mut tx, identity).await?;
    let key = current_key(&mut tx, identity)
        .await?
        .ok_or_else(|| refuse("there is no account key"))?;
    let raws = params.require("signatures")?.clone();
    let made = add_signatures(&mut tx, &ctx, &key, Some(&raws)).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(made)).into_response())
}

/// The serializer's `Session` answer, with the collection key versions it
/// holds in the open workspace.
async fn session_json<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    row: &PgRow,
) -> Result<Value, ApiError> {
    let session: Uuid = row.try_get("id")?;
    let held = collection_keys(conn, "session_id", session, Some(ctx.account.id)).await?;
    let digest: Option<String> = row.try_get("secret_digest")?;
    let zone = ctx.zone;
    Ok(json!({
        "id": session.to_string(),
        "kind": row.try_get::<String, _>("kind")?,
        "name": row.try_get::<Option<String>, _>("name")?,
        "user_agent": row.try_get::<Option<String>, _>("user_agent")?,
        "ip_address": row.try_get::<Option<String>, _>("ip_address")?,
        "last_used_at": at(row.try_get("last_used_at")?, zone),
        "last_used_ip": row.try_get::<Option<String>, _>("last_used_ip")?,
        "created_at": time::json(row.try_get("created_at")?, zone),
        "expires_at": at(row.try_get("expires_at")?, zone),
        "scopes": row.try_get::<Option<Vec<String>>, _>("scopes")?,
        "extension_id": row.try_get::<Option<String>, _>("extension_id")?,
        "public_key": row.try_get::<Option<String>, _>("public_key")?,
        "token_certificate": row.try_get::<Option<String>, _>("token_certificate")?,
        "token_signer_id": id(row, "token_signer_id")?,
        "current": session == ctx.session.id,
        "carries_keys": !blank(digest.as_deref()),
        "collection_keys": held.iter().map(CollectionKey::held).collect::<Vec<_>>(),
    }))
}

/// `GET /collection_keys`: the keys this session can open, the person's
/// key-carrying tokens, the members' account keys, other members' tokens
/// for a re-key, and the collections to re-key since a member left.
async fn index(
    ctx: Ctx<CollectionKeysController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let account = ctx.account.id;
    let identity = ctx.session.identity_id;
    let key = current_key(&mut conn, identity).await?;
    let approved = match &key {
        Some(key) => sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM identity_key_grants WHERE identity_key_id = $1 AND session_id = $2)",
        )
        .bind(key.id)
        .bind(ctx.session.id)
        .fetch_one(&mut *conn)
        .await?,
        None => false,
    };
    let mut own = collection_keys(&mut conn, "session_id", ctx.session.id, Some(account)).await?;
    if let (true, Some(key)) = (approved, &key) {
        own.extend(collection_keys(&mut conn, "identity_key_id", key.id, Some(account)).await?);
    }
    let public_key: Option<String> =
        sqlx::query_scalar("SELECT public_key FROM sessions WHERE id = $1")
            .bind(ctx.session.id)
            .fetch_one(&mut *conn)
            .await?;
    let token_rows = sqlx::query(&format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE identity_id = $1 AND secret_digest IS NOT NULL ORDER BY created_at"
    ))
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?;
    let mut holders = Vec::with_capacity(token_rows.len());
    for row in &token_rows {
        holders.push(session_json(&mut conn, &ctx, row).await?);
    }
    let people_rows = sqlx::query(
        "SELECT id, identity_id, encryption_public_key FROM identity_keys WHERE retired_at IS NULL \
         AND identity_id IN (SELECT u.identity_id FROM users u JOIN memberships m ON m.user_id = u.id \
         WHERE m.account_id = $1) ORDER BY created_at, id",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut people = Vec::with_capacity(people_rows.len());
    for row in &people_rows {
        let id: Uuid = row.try_get("id")?;
        let held = collection_keys(&mut conn, "identity_key_id", id, Some(account)).await?;
        people.push(json!({
            "id": id.to_string(),
            "identity_id": row.try_get::<Uuid, _>("identity_id")?.to_string(),
            "encryption_public_key": row.try_get::<String, _>("encryption_public_key")?,
            "collection_keys": held.iter().map(CollectionKey::held).collect::<Vec<_>>(),
        }));
    }
    let member_tokens = match &key {
        Some(key) if full_grant(&mut conn, key.id, ctx.session.id).await? => {
            member_tokens(&mut conn, account, identity, &own).await?
        }
        _ => vec![],
    };
    let rekey: Value =
        sqlx::query_scalar("SELECT collections_to_rekey FROM accounts WHERE id = $1")
            .bind(account)
            .fetch_one(&mut *conn)
            .await?;
    Ok(Json(json!({
        "public_key": public_key,
        "identity_key_id": if approved { key.as_ref().map(|k| k.id.to_string()) } else { None },
        "keys": own.iter().map(CollectionKey::with_session).collect::<Vec<_>>(),
        "holders": holders,
        "people": people,
        "member_tokens": member_tokens,
        "collections_to_rekey": rekey,
    })))
}

/// Other members' key-carrying tokens that hold one of the workspace's
/// keys, each with the versions this device holds too. Listed by public
/// key alone: a re-key names them by it.
async fn member_tokens(
    conn: &mut PgConnection,
    account: Uuid,
    identity: Uuid,
    own: &[CollectionKey],
) -> Result<Vec<Value>, ApiError> {
    let mine: Vec<Value> = own.iter().map(CollectionKey::held).collect();
    let rows = sqlx::query(
        "SELECT id, public_key, token_certificate, token_signer_id FROM sessions \
         WHERE identity_id IN (SELECT u.identity_id FROM users u JOIN memberships m ON m.user_id = u.id \
         WHERE m.account_id = $1) AND identity_id <> $2 \
         AND id IN (SELECT session_id FROM collection_keys WHERE account_id = $1) \
         AND secret_digest IS NOT NULL AND public_key IS NOT NULL ORDER BY created_at, id",
    )
    .bind(account)
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::new();
    for row in &rows {
        let session: Uuid = row.try_get("id")?;
        let mut held: Vec<Value> = Vec::new();
        for key in collection_keys(conn, "session_id", session, Some(account)).await? {
            let tuple = key.held();
            if mine.contains(&tuple) && !held.contains(&tuple) {
                held.push(tuple);
            }
        }
        if !held.is_empty() {
            out.push(json!({
                "public_key": row.try_get::<String, _>("public_key")?,
                "certificate": row.try_get::<Option<String>, _>("token_certificate")?,
                "signer_id": id(row, "token_signer_id")?,
                "collection_keys": held,
            }));
        }
    }
    Ok(out)
}

/// `PUT /collection_keys/device`: registers this session's public key,
/// once. Sending the registered key again succeeds.
async fn device(
    ctx: Ctx<DeviceKeyController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let params = Params::from_request(request, &state).await?;
    let sent = match params.require("public_key")? {
        value @ (Value::Array(_) | Value::Object(_)) => value.to_string(),
        value => params::to_s(value),
    };
    let mut tx = state.pool.begin().await?;
    let stored: Option<String> =
        sqlx::query_scalar("SELECT public_key FROM sessions WHERE id = $1 FOR UPDATE")
            .bind(ctx.session.id)
            .fetch_one(&mut *tx)
            .await?;
    match stored.as_deref() {
        Some(stored) if !params::blank(stored) => {
            if stored != sent {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "this session already has a public key",
                ));
            }
        }
        _ => {
            if !params::blank(&sent) && !public_key(Some(&sent)) {
                return Err(params::invalid(&[
                    "Public key is not a P-256 public key".into()
                ]));
            }
            sqlx::query("UPDATE sessions SET public_key = $2, updated_at = $3 WHERE id = $1")
                .bind(ctx.session.id)
                .bind(&sent)
                .bind(time::now())
                .execute(&mut *tx)
                .await?;
        }
    }
    let row = sqlx::query(&format!(
        "SELECT {SESSION_COLUMNS} FROM sessions WHERE id = $1"
    ))
    .bind(ctx.session.id)
    .fetch_one(&mut *tx)
    .await?;
    let out = session_json(&mut tx, &ctx, &row).await?;
    tx.commit().await?;
    Ok(Json(out).into_response())
}

/// `POST /collection_keys`: wrapped keys for key holders, from a desktop
/// that holds the whole account key and the keys it passes on.
async fn create_collection_keys(
    ctx: Ctx<CollectionKeysController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let identity = ctx.session.identity_id;
    let key = current_key(&mut tx, identity).await?;
    let full = match &key {
        Some(key) => full_grant(&mut tx, key.id, ctx.session.id).await?,
        None => false,
    };
    if !full {
        return Err(ApiError::forbidden(
            "only a desktop device that holds the whole account key can pass on keys",
        ));
    }
    let params = Params::from_request(request, &state).await?;
    let raws = array(Some(params.require("grants")?));
    let grants = Grants {
        account: ctx.account.id,
        identity,
        granter: Some(ctx.session.id),
        signer: key.as_ref(),
        tokens: &[],
    };
    let made = grants.add(&mut tx, &raws).await?;
    tx.commit().await?;
    let out: Vec<Value> = made.iter().map(CollectionKey::with_session).collect();
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

/// `POST /collection_keys/countersign`: re-signs keys another member
/// wrapped to the signed-in person's key with that person's own key.
async fn countersign(
    ctx: Ctx<CollectionKeysController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    let key = current_key(&mut tx, ctx.session.identity_id).await?;
    let key = match key {
        Some(key) if full_grant(&mut tx, key.id, ctx.session.id).await? => key,
        _ => {
            return Err(ApiError::forbidden(
                "only a desktop device that holds the whole account key can countersign",
            ));
        }
    };
    let params = Params::from_request(request, &state).await?;
    let mut signed = Vec::new();
    for raw in array(Some(params.require("signatures")?)) {
        let row = match uuid_of(raw.get("id")) {
            Some(id) => sqlx::query(&format!(
                "SELECT {COLLECTION_COLUMNS} FROM collection_keys WHERE id = $1 AND identity_key_id = $2"
            ))
            .bind(id)
            .bind(key.id)
            .fetch_optional(&mut *tx)
            .await?,
            None => None,
        };
        let grant = row
            .as_ref()
            .map(CollectionKey::from)
            .transpose()?
            .ok_or_else(ApiError::not_found)?;
        let signature = text(raw.get("signature"));
        let mut errors = Vec::new();
        if !well_formed(Some(&grant.wrapped_key)) {
            errors.push("Wrapped key is not an encrypted value".to_string());
        }
        if !public_key(Some(&grant.ephemeral_public_key)) {
            errors.push("Ephemeral public key is not a P-256 public key".into());
        }
        let message = grant_message(
            grant.account_id,
            &grant.extension_id,
            &grant.collection,
            i64::from(grant.key_version),
            &key.encryption_public_key,
            &grant.ephemeral_public_key,
            &grant.wrapped_key,
        );
        if !key.signed(signature.as_deref(), &message) {
            errors.push("Signature does not verify with the signer's account key".into());
        }
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let row = sqlx::query(&format!(
            "UPDATE collection_keys SET signer_id = $2, signature = $3, updated_at = $4 WHERE id = $1 \
             RETURNING {COLLECTION_COLUMNS}"
        ))
        .bind(grant.id)
        .bind(key.id)
        .bind(&signature)
        .bind(time::now())
        .fetch_one(&mut *tx)
        .await?;
        signed.push(CollectionKey::from(&row)?.with_session());
    }
    tx.commit().await?;
    Ok(Json(signed).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aquamarine_core::keys;
    use p256::SecretKey;
    use p256::elliptic_curve::Generate;

    fn public() -> String {
        crypto::public_key_of(&SecretKey::generate())
    }

    fn stored(key: &IdentityKey) -> Key {
        Key {
            id: Uuid::new_v4(),
            identity_id: Uuid::parse_str(&key.identity_id).unwrap(),
            version: i32::try_from(key.version).unwrap(),
            encryption_public_key: key.encryption_public_key.clone(),
            signing_public_key: key.signing_public_key.clone(),
            recovery_public_key: key.recovery_public_key.clone(),
            self_signature: key.self_signature.clone(),
            rotation_signature: key.rotation_signature.clone(),
            recovery_check: key.recovery_check.clone(),
            retired_at: None,
        }
    }

    /// Version 2 after `previous`, with `recovery` as its recovery key and
    /// its rotation signed by `signer`, as PUT /identity_key/rotate gets it.
    fn rotation(
        previous: &IdentityKey,
        signer: &SecretKey,
        recovery: String,
        check: bool,
    ) -> NewKey {
        let mut key = keys::new_key(
            &previous.identity_id,
            2,
            &SecretKey::generate(),
            &SecretKey::generate(),
            recovery,
        );
        key.rotation_signature = Some(crypto::sign(signer, &messages::rotation(&key)));
        NewKey {
            identity_id: Uuid::parse_str(&key.identity_id).unwrap(),
            version: 2,
            encryption_public_key: Some(key.encryption_public_key),
            signing_public_key: Some(key.signing_public_key),
            recovery_public_key: Some(key.recovery_public_key),
            self_signature: Some(key.self_signature),
            recovery_check: check.then(|| "check".to_string()),
            rotation_signature: key.rotation_signature,
            rotation: true,
        }
    }

    #[test]
    fn a_rotation_changes_the_recovery_key_only_with_a_check_and_the_previous_signature() {
        let signing = SecretKey::generate();
        let v1 = keys::new_key(
            &Uuid::new_v4().to_string(),
            1,
            &SecretKey::generate(),
            &signing,
            public(),
        );
        let previous = stored(&v1);
        let errors = |key: NewKey| key.errors(Some(&previous));
        let kept = || v1.recovery_public_key.clone();

        assert!(errors(rotation(&v1, &signing, public(), true)).is_empty());
        assert!(errors(rotation(&v1, &signing, kept(), false)).is_empty());
        assert_eq!(
            errors(rotation(&v1, &SecretKey::generate(), public(), true)),
            ["Rotation signature does not verify with the previous version's key"]
        );
        assert_eq!(
            errors(rotation(&v1, &signing, public(), false)),
            ["Recovery check is required when the recovery key changes"]
        );
        assert_eq!(
            errors(rotation(&v1, &signing, kept(), true)),
            ["Recovery check belongs only on a key that changes the recovery key"]
        );

        let mut unsigned = rotation(&v1, &signing, public(), true);
        unsigned.rotation_signature = None;
        assert_eq!(
            errors(unsigned),
            ["Rotation signature does not verify with the previous version's key"],
            "a check does not make a rotation a new root"
        );
    }
}
