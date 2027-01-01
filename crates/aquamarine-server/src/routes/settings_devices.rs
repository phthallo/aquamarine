//! `/settings/devices` (`Api::V1::Settings::DevicesController`): every
//! session of the signed-in identity. A new token is in the create answer
//! only.
use std::collections::HashMap;
use std::net::SocketAddr;

use aquamarine_core::api::keys::HeldKey;
use aquamarine_core::api::settings::{NewSession, Session};
use axum::extract::{ConnectInfo, FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use aquamarine_core::{crypto, messages};

use super::ai::actions;
use super::keys;
use crate::access::{Access, Edit};
use crate::auth::{
    CAPTURE, Controller, Ctx, IDLE_CHOICES, IDLE_DAYS, IDLE_SQL, Rule, WEB_APP_NAME, covers,
    extension_scope, known_scope, scopes_message,
};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time, token};

pub struct DevicesController;

impl Controller for DevicesController {
    const PATH: &'static str = "settings/devices";
    /// A scoped token may mint a narrower one, but not list or sign out
    /// other devices.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/devices", get(index).post(create))
        .route("/settings/devices/{id}", delete(destroy).patch(update))
}

const COLUMNS: &str = "id, kind, name, user_agent, ip_address, last_used_at, last_used_ip, \
                       created_at, expires_at, scopes, extension_id, public_key, \
                       token_certificate, token_signer_id, secret_digest, share_context, interactive, \
                       idle_days, access";
const TOKEN_LENGTH: usize = 36;

/// `Current.user_agent` and `Current.ip_address`, which a new session keeps.
pub struct RequestDetails {
    pub(crate) user_agent: Option<String>,
    pub(crate) ip_address: Option<String>,
}

impl FromRequestParts<AppState> for RequestDetails {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &AppState) -> Result<Self, ApiError> {
        Ok(Self {
            user_agent: parts
                .headers
                .get("user-agent")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
            ip_address: parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|ConnectInfo(addr)| addr.ip().to_string()),
        })
    }
}

/// A session as `COLUMNS` reads it.
#[derive(sqlx::FromRow)]
struct Device {
    id: Uuid,
    kind: String,
    name: Option<String>,
    user_agent: Option<String>,
    ip_address: Option<String>,
    last_used_at: Option<NaiveDateTime>,
    last_used_ip: Option<String>,
    created_at: NaiveDateTime,
    expires_at: Option<NaiveDateTime>,
    scopes: Option<Vec<String>>,
    extension_id: Option<String>,
    public_key: Option<String>,
    token_certificate: Option<String>,
    token_signer_id: Option<Uuid>,
    secret_digest: Option<String>,
    share_context: bool,
    interactive: bool,
    idle_days: Option<i32>,
    access: Option<Value>,
}

impl Device {
    /// Whether this is an outside agent's token, whose level the member may
    /// change: not one of the app's own sessions, a runner's or an
    /// extension's.
    fn agent(&self) -> bool {
        self.kind == "device"
            && !self.interactive
            && self.extension_id.is_none()
            && self.name.as_deref() != Some(WEB_APP_NAME)
    }

    fn carries_keys(&self) -> bool {
        self.secret_digest
            .as_deref()
            .is_some_and(|d| !params::blank(d))
    }

    fn shown_access(&self, scopes: &[String]) -> Access {
        let set = self.access.clone();
        let set = set.and_then(|set| serde_json::from_value(set).ok());
        Access::shown(set, scopes, self.carries_keys())
    }

    fn access(&self) -> Option<Value> {
        self.agent().then(|| match &self.scopes {
            Some(scopes) => json!(self.shown_access(scopes)),
            None => json!({ "level": FULL, "areas": {} }),
        })
    }

    /// `serialize(session)`; `collection_keys` are its keys in this workspace.
    fn json(self, current: Uuid, keys: &mut HashMap<Uuid, Vec<HeldKey>>, zone: Tz) -> Session {
        let at = |at: Option<NaiveDateTime>| at.map(|t| time::json(t, zone));
        let access = self.access();
        let carries_keys = self.carries_keys();
        Session {
            id: self.id.to_string(),
            kind: self.kind,
            // As the session reads it (`auth::session_from`).
            name: self
                .name
                .and_then(|name| crate::auth::token_name(&name).ok()),
            user_agent: self.user_agent,
            ip_address: self.ip_address,
            last_used_at: at(self.last_used_at),
            last_used_ip: self.last_used_ip,
            created_at: time::json(self.created_at, zone),
            expires_at: at(self.expires_at),
            scopes: self.scopes,
            extension_id: self.extension_id,
            public_key: self.public_key,
            token_certificate: self.token_certificate,
            token_signer_id: self.token_signer_id.map(|id| id.to_string()),
            current: self.id == current,
            carries_keys,
            collection_keys: keys.remove(&self.id).unwrap_or_default(),
            share_context: self.share_context,
            access,
            idle_days: self.idle_days,
            allowed: Vec::new(),
        }
    }
}

/// A collection key a session holds, as `HELD` reads it.
#[derive(sqlx::FromRow)]
struct Held {
    session_id: Uuid,
    extension_id: String,
    collection: String,
    key_version: i32,
}

const HELD: &str = "SELECT session_id, extension_id, collection, key_version FROM collection_keys";

/// The keys each of `sessions` holds in `account`, oldest first.
async fn held(
    conn: &mut PgConnection,
    sessions: &[Uuid],
    account: Uuid,
) -> Result<HashMap<Uuid, Vec<HeldKey>>, sqlx::Error> {
    let rows: Vec<Held> = sqlx::query_as(&format!(
        "{HELD} WHERE session_id = ANY($1) AND account_id = $2 ORDER BY created_at, id"
    ))
    .bind(sessions)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut keys: HashMap<Uuid, Vec<HeldKey>> = HashMap::new();
    for row in rows {
        keys.entry(row.session_id).or_default().push(HeldKey {
            extension_id: row.extension_id,
            collection: row.collection,
            key_version: u32::try_from(row.key_version).unwrap_or(0),
        });
    }
    Ok(keys)
}

async fn index(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Session>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    // A capture box's token goes with the app's session that made it.
    let devices: Vec<Device> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM sessions WHERE identity_id = $2 AND kind <> '{CAPTURE}' \
         AND NOT {IDLE_SQL} ORDER BY created_at DESC"
    ))
    .bind(time::now())
    .bind(ctx.session.identity_id)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = devices.iter().map(|d| d.id).collect();
    let mut keys = held(&mut conn, &ids, ctx.account.id).await?;
    let mut allowed =
        super::agent_access::settings(&mut conn, ctx.account.id, &ids, ctx.zone).await?;
    let sessions = devices
        .into_iter()
        .map(|device| {
            let allowed = allowed.remove(&device.id).unwrap_or_default();
            let session = device.json(ctx.session.id, &mut keys, ctx.zone);
            Session { allowed, ..session }
        })
        .collect();
    Ok(Json(sessions))
}

/// The kind and extension of a token made by `parent`: an extension token
/// makes only extension tokens, and a token made for an extension makes
/// only tokens for that extension.
fn inherit(
    parent_kind: &str,
    parent_extension: Option<&str>,
    kind: &'static str,
    extension_id: Option<String>,
) -> Result<(&'static str, Option<String>), ApiError> {
    let kind = if parent_kind == "extension" {
        "extension"
    } else {
        kind
    };
    let Some(parent_extension) = parent_extension else {
        return Ok((kind, extension_id));
    };
    match extension_id {
        Some(requested) if requested != parent_extension => Err(ApiError::forbidden(format!(
            "this token cannot grant access to {requested}'s records"
        ))),
        _ => Ok((kind, Some(parent_extension.to_string()))),
    }
}

/// When a token made by `parent` ends. A plain device token made by an
/// unrestricted session, as Settings → Account does, keeps no end; every
/// other child, such as an extension's token, ends no later than its parent.
fn child_ends_at(
    parent_unrestricted: bool,
    parent_ends_at: Option<NaiveDateTime>,
    kind: &str,
    extension_id: Option<&str>,
) -> Option<NaiveDateTime> {
    if parent_unrestricted && kind == "device" && extension_id.is_none() {
        None
    } else {
        parent_ends_at
    }
}

fn earlier(a: Option<NaiveDateTime>, b: Option<NaiveDateTime>) -> Option<NaiveDateTime> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}

/// The new token's `name`, or `default` when none or a blank one is sent.
fn name_param(params: &Params, default: &str) -> Result<String, ApiError> {
    match params
        .get("name")
        .filter(|v| params::present(v))
        .and_then(params::string)
    {
        Some(name) => crate::auth::new_token_name(&name).map_err(|e| params::invalid(&[e.into()])),
        None => Ok(default.into()),
    }
}

/// `Array(params[:scopes]).map(&:to_s)`.
pub(crate) fn scope_list(value: &Value) -> Vec<String> {
    match value {
        Value::Null => Vec::new(),
        Value::Array(items) => items
            .iter()
            .filter(|v| !v.is_null())
            .map(params::to_s)
            .collect(),
        other => vec![params::to_s(other)],
    }
}

async fn create(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
    details: RequestDetails,
    params: Params,
) -> Result<(StatusCode, Json<NewSession>), ApiError> {
    let session = &ctx.session;
    let access: Option<Access> = params
        .has("access")
        .then(|| sent_access(&params))
        .transpose()?;
    let scopes = match params.get("scopes") {
        _ if let Some(access) = &access => {
            let scopes = access
                .scopes(&[], false)
                .map_err(|e| params::invalid(&[e]))?;
            if scopes.is_empty() {
                return Err(params::invalid(&[
                    "Choose at least one kind of access".into()
                ]));
            }
            Some(scopes)
        }
        Some(value) => Some(scope_list(value)),
        None => session.scopes().map(<[String]>::to_vec),
    };
    if let Some(scopes) = &scopes
        && !scopes.iter().all(|s| session.allows(s))
    {
        let missing: Vec<&str> = scopes
            .iter()
            .filter(|s| !session.allows(s))
            .map(String::as_str)
            .collect();
        return Err(ApiError::forbidden(format!(
            "this token cannot grant {}",
            missing.join(" ")
        )));
    }
    let requested_kind = if params.text("kind") == "extension" {
        "extension"
    } else {
        "device"
    };
    let requested_extension = params
        .get("extension_id")
        .filter(|v| params::present(v))
        .and_then(params::string);
    if let Some(extension_id) = &requested_extension
        && !(session.allows(&extension_scope("read:extensions", extension_id))
            && session.allows(&extension_scope("write:extensions", extension_id)))
        && session.extension_id() != Some(extension_id.as_str())
    {
        return Err(ApiError::forbidden(format!(
            "this token cannot grant access to {extension_id}'s records"
        )));
    }
    let (kind, extension_id) = inherit(
        session.kind(),
        session.extension_id(),
        requested_kind,
        requested_extension,
    )?;
    // Without scopes a token made for an extension would be a full one,
    // whatever its kind.
    if (kind == "extension" || extension_id.is_some())
        && (scopes.is_none() || extension_id.is_none())
    {
        return Err(params::invalid(&[
            "An extension's token needs its scopes and extension_id".to_string(),
        ]));
    }
    // As an extension's install refuses them: these scopes are for outside
    // clients.
    if extension_id.is_some()
        && scopes
            .iter()
            .flatten()
            .any(|s| crate::auth::outside_scope(s))
    {
        return Err(params::invalid(&[
            "An extension's token cannot run or propose workflows, or suggest changes".to_string(),
        ]));
    }
    let expires_at = child_ends_at(
        session.unrestricted(),
        session.ends_at(),
        kind,
        extension_id.as_deref(),
    );
    let account = match scopes {
        None => session.account_id(),
        Some(_) => Some(ctx.account.id),
    };
    if params.has("key_token") {
        let device = create_key_token(&ctx, &state, &details, &params, scopes).await?;
        return Ok((
            StatusCode::CREATED,
            Json(NewSession {
                session: device,
                token: None,
            }),
        ));
    }
    if let Some(scopes) = &scopes
        && !scopes.iter().all(|s| known_scope(s))
    {
        return Err(params::invalid(&[scopes_message()]));
    }
    let name = name_param(&params, "Device")?;
    let token = token::secure_token(TOKEN_LENGTH)?;
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let device: Device = sqlx::query_as(&format!(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         extension_id, account_id, expires_at, created_at, updated_at, idle_days, access, client) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, $12, $13, $14) RETURNING {COLUMNS}"
    ))
    .bind(session.identity_id)
    .bind(crate::auth::token_digest(&token))
    .bind(kind)
    .bind(&name)
    .bind(&details.user_agent)
    .bind(&details.ip_address)
    .bind(&scopes)
    .bind(&extension_id)
    .bind(account)
    .bind(expires_at)
    .bind(now)
    .bind((kind == "device" && extension_id.is_none() && scopes.is_some()).then_some(IDLE_DAYS))
    .bind(access.map(|access| json!(access)))
    .bind(session.outside().then(|| session.client()))
    .fetch_one(&mut *tx)
    .await?;
    let mut changes = Changes::new(ctx.account.id);
    if extension_id.is_none() {
        // Open apps ask for `/me` again, whose `channels` may have changed.
        changes.updated("Account", ctx.account.id);
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((
        StatusCode::CREATED,
        Json(NewSession {
            session: device.json(session.id, &mut HashMap::new(), ctx.zone),
            token: Some(token),
        }),
    ))
}

/// `create_key_token`: a token that carries collection keys. The device
/// made its secret, key pair and wrapped keys; the server keeps the
/// secret's digest, the public key, the private key encrypted under the
/// secret and the wrapped keys, and answers the session the device builds
/// the token from.
async fn create_key_token(
    ctx: &Ctx<DevicesController>,
    state: &AppState,
    details: &RequestDetails,
    params: &Params,
    scopes: Option<Vec<String>>,
) -> Result<Session, ApiError> {
    if !ctx.session.full()
        || ctx.session.kind() == "extension"
        || ctx.session.extension_id().is_some()
    {
        return Err(ApiError::forbidden(
            "only the app's own sessions can make a token that carries keys",
        ));
    }
    let mut tx = state.pool.begin().await?;
    let identity = ctx.session.identity_id;
    let signer = keys::current_key(&mut tx, identity).await?;
    let full = match &signer {
        Some(key) => keys::full_grant(&mut tx, key.id, ctx.session.id).await?,
        None => false,
    };
    if !full {
        return Err(ApiError::forbidden(
            "only a desktop device that holds the whole account key can make a token that carries keys",
        ));
    }
    let key = params.require("key_token")?;
    let field = |name: &str| key.get(name).filter(|v| !v.is_null());
    let grants = match field("grants") {
        Some(Value::Object(_)) => vec![key["grants"].clone()],
        other => keys::array(other),
    };
    if !scopes
        .as_ref()
        .is_some_and(|s| s.iter().any(|s| s.starts_with("read:")))
    {
        return Err(keys::refuse("a token that carries keys needs a read scope"));
    }
    if grants.is_empty() {
        return Err(keys::refuse(
            "a token that carries keys needs at least one key",
        ));
    }
    if !grants.iter().all(Value::is_object) {
        return Err(keys::refuse("each grant must be an object"));
    }
    let text = |name: &str| field(name).and_then(params::string);
    let secret_digest = text("secret_digest");
    let public_key = text("public_key");
    let encrypted_private_key = text("encrypted_private_key");
    let certificate = text("certificate");
    let signer_id = field("signer_id")
        .map(params::to_s)
        .and_then(|s| Uuid::parse_str(&s).ok());
    let expires_at = field("expires_at")
        .map(params::to_s)
        .and_then(|t| time::parse_time(&t, Tz::UTC));
    let scopes = scopes.unwrap_or_default();
    let mut errors = Vec::new();
    if !scopes.iter().all(|s| known_scope(s)) {
        errors.push(scopes_message());
    }
    let blank = |s: &Option<String>| s.as_deref().is_none_or(params::blank);
    if blank(&secret_digest) {
        // Without a digest it is no key token, and only the grants refuse it.
        if !blank(&public_key) && !public_key_ok(public_key.as_deref()) {
            errors.push("Public key is not a P-256 public key".into());
        }
    } else {
        let digest = secret_digest.as_deref().unwrap_or_default();
        if !(digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit())) {
            errors.push("Secret digest must be a SHA-256 hex digest".into());
        }
        if !(scopes.iter().any(|s| s.starts_with("read:"))
            && scopes
                .iter()
                .all(|s| KEY_TOKEN_SCOPES.iter().any(|k| covers(k, s))))
        {
            errors.push(format!(
                "Scopes must be from {}, with at least one read scope, for a token that carries keys",
                KEY_TOKEN_SCOPES.join(", ")
            ));
        }
        if !public_key_ok(public_key.as_deref()) {
            errors.push("Public key is not a P-256 public key".into());
        }
        if !crypto::well_formed(encrypted_private_key.as_deref().unwrap_or_default()) {
            errors.push("Encrypted private key is not an encrypted value".into());
        }
        let now = time::now();
        match expires_at {
            None => errors.push("Expires at is required for a token that carries keys".into()),
            Some(at) if at <= now || at > now + chrono::Duration::days(366) => {
                errors.push("Expires at must be within the next 365 days".into())
            }
            Some(_) => {}
        }
        let signing_key: Option<String> = match signer_id {
            Some(id) => {
                sqlx::query_scalar(
                    "SELECT signing_public_key FROM identity_keys WHERE id = $1 \
                     AND identity_id = $2 AND retired_at IS NULL",
                )
                .bind(id)
                .bind(identity)
                .fetch_optional(&mut *tx)
                .await?
            }
            None => None,
        };
        let message = messages::key_token(
            &ctx.account.id.to_string(),
            public_key.as_deref().unwrap_or_default(),
        );
        let certified = signing_key.is_some_and(|signing| {
            certificate
                .as_deref()
                .is_some_and(|c| crypto::verify(&signing, c, &message))
        });
        if !certified {
            errors.push("Token certificate does not verify with your account key".into());
        }
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let name = name_param(params, "MCP client")?;
    let token = token::secure_token(TOKEN_LENGTH)?;
    let now = time::now();
    let device: Device = sqlx::query_as(&format!(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         account_id, secret_digest, public_key, encrypted_private_key, expires_at, \
         token_certificate, token_signer_id, created_at, updated_at, idle_days, client) \
         VALUES ($1, $2, 'device', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14, $15, $16) \
         RETURNING {COLUMNS}"
    ))
    .bind(identity)
    .bind(crate::auth::token_digest(&token))
    .bind(&name)
    .bind(&details.user_agent)
    .bind(&details.ip_address)
    .bind(&scopes)
    .bind(ctx.account.id)
    .bind(&secret_digest)
    .bind(&public_key)
    .bind(&encrypted_private_key)
    .bind(earlier(expires_at, ctx.session.ends_at()))
    .bind(&certificate)
    .bind(signer_id)
    .bind(now)
    .bind(IDLE_DAYS)
    .bind(ctx.session.outside().then(|| ctx.session.client()))
    .fetch_one(&mut *tx)
    .await?;
    let raws: Vec<Value> = grants
        .into_iter()
        .map(|mut grant| {
            grant["session_id"] = Value::String(device.id.to_string());
            grant
        })
        .collect();
    keys::Grants {
        account: ctx.account.id,
        identity,
        granter: Some(ctx.session.id),
        signer: signer.as_ref(),
        tokens: &[],
    }
    .add(&mut tx, &raws)
    .await?;
    let mut keys = held(&mut tx, &[device.id], ctx.account.id).await?;
    let session = device.json(ctx.session.id, &mut keys, ctx.zone);
    tx.commit().await?;
    Ok(session)
}

/// `Session::KEY_TOKEN_SCOPES`.
const KEY_TOKEN_SCOPES: &[&str] = &[
    "read:extensions",
    "write:extensions",
    "read:notes",
    "write:notes",
    "read:calendar",
    "write:calendar",
];

/// `CollectionCrypto.public_key?`.
fn public_key_ok(text: Option<&str>) -> bool {
    text.is_some_and(|t| crypto::public_key(t).is_ok())
}

/// The session making the request signs out through `DELETE /session`.
async fn destroy(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !ctx.session.full() {
        return Err(ApiError::forbidden(
            "this needs a signed-in device, not a scoped token",
        ));
    }
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    actions::lock_of_session(&mut tx, id).await?;
    let found: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM sessions WHERE identity_id = $1 AND id = $2 FOR UPDATE")
            .bind(ctx.session.identity_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let id = found.ok_or_else(ApiError::not_found)?;
    if id == ctx.session.id {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "This device is the one you are using. Sign out instead.",
        ));
    }
    // collection_keys and identity_key_grants go with it (ON DELETE CASCADE).
    sqlx::query("DELETE FROM sessions WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The level of a token without a scope list, which has every scope in every
/// workspace.
const FULL: &str = "full";

/// The `access` parameter: `{level, areas}`, of which an [`Edit`] names what
/// it changes.
fn sent_access<T: serde::de::DeserializeOwned>(params: &Params) -> Result<T, ApiError> {
    params
        .get("access")
        .filter(|sent| sent.as_object().is_some_and(|sent| !sent.is_empty()))
        .and_then(|sent| serde_json::from_value(sent.clone()).ok())
        .ok_or_else(|| {
            params::invalid(&[
                "Access needs a level of none, read, suggest or change, and the areas that differ"
                    .into(),
            ])
        })
}

/// Changes what an outside agent may do, from its next request on. What the
/// edit doesn't name stays as it is here, whatever the sender's screen shows.
async fn change_access(
    ctx: &Ctx<DevicesController>,
    state: &AppState,
    id: Uuid,
    params: &Params,
) -> Result<Json<Session>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let device: Device = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM sessions WHERE identity_id = $2 AND id = $3 AND NOT {IDLE_SQL} \
         FOR UPDATE"
    ))
    .bind(time::now())
    .bind(ctx.session.identity_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .filter(Device::agent)
    .ok_or_else(ApiError::not_found)?;
    let sent = params.get("access").unwrap_or(&Value::Null);
    let keys = device.carries_keys();
    let (access, scopes) = if sent["level"] == FULL && !keys {
        (None, None)
    } else {
        let edit: Edit = sent_access(params)?;
        let current = device.scopes.as_deref().unwrap_or_default();
        let access = match (&device.scopes, edit.level) {
            (Some(_), _) => device.shown_access(current),
            (None, Some(level)) => Access {
                level,
                areas: Default::default(),
            },
            (None, None) => {
                return Err(params::invalid(&[
                    "This token has full access. Choose another level first".into(),
                ]));
            }
        }
        .edited(edit);
        let scopes = access
            .scopes(current, keys)
            .map_err(|e| params::invalid(&[e]))?;
        (Some(json!(access)), Some(scopes))
    };
    // A token without a scope list works in every workspace and stays signed
    // in; one with a list only in its own, and until it is left unused.
    let device: Device = sqlx::query_as(&format!(
        "UPDATE sessions SET scopes = $3, access = $7, updated_at = $5, \
         account_id = CASE WHEN $3::varchar[] IS NULL THEN NULL ELSE COALESCE(account_id, $4) END, \
         idle_days = CASE WHEN $3::varchar[] IS NULL THEN NULL \
           WHEN scopes IS NULL THEN $6 ELSE idle_days END \
         WHERE identity_id = $1 AND id = $2 RETURNING {COLUMNS}"
    ))
    .bind(ctx.session.identity_id)
    .bind(id)
    .bind(&scopes)
    .bind(ctx.account.id)
    .bind(time::now())
    .bind(IDLE_DAYS)
    .bind(&access)
    .fetch_one(&mut *tx)
    .await?;
    let mut keys = held(&mut tx, &[id], ctx.account.id).await?;
    tx.commit().await?;
    Ok(Json(device.json(ctx.session.id, &mut keys, ctx.zone)))
}

/// `PATCH /settings/devices/:id` with `share_context`: whether the token
/// may call `context_now`, with `access`: what an outside agent may do, or
/// with `idle_days`: after how many days without use its token is signed
/// out. Only the signed-in app changes them.
async fn update(
    ctx: Ctx<DevicesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    // Not any full token: it could make a child token and share through it.
    if !ctx.session.app() {
        return Err(ApiError::forbidden(if params.has("access") {
            "An agent's access is changed in the app, not with a token"
        } else if params.has("idle_days") {
            "When an agent is signed out is changed in the app, not with a token"
        } else {
            "Share context is changed in the app, not with a token"
        }));
    }
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    if params.has("access") {
        let changed = change_access(&ctx, &state, id, &params).await?;
        return Ok(changed.into_response());
    }
    if let Some(days) = params.get("idle_days") {
        let days = days.as_i64().and_then(|days| i32::try_from(days).ok());
        let Some(days) = days.filter(|days| IDLE_CHOICES.contains(days)) else {
            return Err(params::invalid(&[
                "Idle days must be 30, 90, 365 or 0 for never".into(),
            ]));
        };
        let changed = sqlx::query(&format!(
            "UPDATE sessions SET idle_days = $4, updated_at = $1 \
             WHERE identity_id = $2 AND id = $3 AND idle_days IS NOT NULL AND NOT {IDLE_SQL}"
        ))
        .bind(time::now())
        .bind(ctx.session.identity_id)
        .bind(id)
        .bind(days)
        .execute(&state.pool)
        .await?;
        if changed.rows_affected() == 0 {
            return Err(ApiError::not_found());
        }
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    let Some(Value::Bool(share)) = params.get("share_context") else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "share_context must be true or false",
        ));
    };
    let changed = sqlx::query(
        "UPDATE sessions SET share_context = $3, updated_at = $4 WHERE identity_id = $1 AND id = $2",
    )
    .bind(ctx.session.identity_id)
    .bind(id)
    .bind(share)
    .bind(time::now())
    .execute(&state.pool)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_child_token_keeps_its_parents_kind_and_extension() {
        let ext = Some("com.example.ext");
        let cases = [
            ("extension", ext, "device", None, ("extension", ext)),
            ("extension", ext, "device", ext, ("extension", ext)),
            ("device", ext, "device", None, ("device", ext)),
            ("device", None, "extension", ext, ("extension", ext)),
            ("browser", None, "device", None, ("device", None)),
        ];
        for (parent_kind, parent_ext, kind, requested, (want_kind, want_ext)) in cases {
            let (got_kind, got_ext) =
                inherit(parent_kind, parent_ext, kind, requested.map(str::to_string)).unwrap();
            assert_eq!((got_kind, got_ext.as_deref()), (want_kind, want_ext));
        }
        let other = Some("com.example.other".to_string());
        let other = inherit("extension", ext, "extension", other);
        assert_eq!(other.unwrap_err().status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn a_child_token_ends_with_its_parent_unless_made_in_settings() {
        let at = |day| {
            chrono::NaiveDate::from_ymd_opt(2026, 12, day)
                .unwrap()
                .and_hms_opt(0, 0, 0)
                .unwrap()
        };
        assert_eq!(earlier(Some(at(20)), Some(at(10))), Some(at(10)));
        assert_eq!(earlier(Some(at(20)), None), Some(at(20)));
        assert_eq!(earlier(None, Some(at(10))), Some(at(10)));
        let ext = Some("com.example.ext");
        let parent = Some(at(10));
        let cases = [
            (false, "device", None, parent),
            (true, "extension", ext, parent),
            (true, "device", ext, parent),
            (true, "device", None, None),
        ];
        for (unrestricted, kind, extension, want) in cases {
            assert_eq!(
                child_ends_at(unrestricted, parent, kind, extension),
                want,
                "{unrestricted} {kind} {extension:?}"
            );
        }
    }
}
