//! `GET /integrations/mcp/start` and `/integrations/mcp/callback`
//! (`Integrations::McpController`): OAuth sign-in to a user's MCP server,
//! carried by the browser. The flow is the mcp gem's
//! `MCP::Client::OAuth::Flow` for a provider with no callback handler:
//! discovery, dynamic client registration, PKCE and the code exchange, with
//! the pending sign-in kept encrypted on the server row
//! (`RemoteMcpServer::OauthStorage`).
//!
//! Nothing here logs a secret. The code, PKCE verifier, state, client secret
//! and tokens only go to the authorization server and the encrypted columns.
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError, Weak};
use std::time::Duration;

use axum::extract::{RawQuery, State};
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection, PgPool, Row};
use uuid::Uuid;

use super::catalog::{self, Service};
use super::servers::{self, first, secure_url};
use super::{decrypt, http_config, internal, mcp};
use crate::browser::{Browser, redirect};
use crate::routes::integrations::{app_path, member, web_app_path};
use crate::{ApiError, AppState, auth, encryption, params, site, time};

/// `Provider::DEFAULT_PENDING_AUTHORIZATION_MAX_AGE`, in seconds.
const PENDING_MAX_AGE: i64 = 600;
/// `Flow::CALLBACK_STATE_MAX_LENGTH`, in bytes.
const STATE_MAX_LENGTH: usize = 128;
/// `BoundedBody::MAX_RESPONSE_BYTES`.
const MAX_BODY: u64 = 4 * 1024 * 1024;
const UNKNOWN_PENDING: &str = "Authorization callback `state` matches no pending authorization; it is unknown, already used, or expired.";

/// `GET /integrations/mcp/start?token=`: checks the token from
/// `POST /ai/servers/:id/sign_in`, starts the flow and sends the browser
/// to the authorization server.
pub(crate) async fn start(
    mut b: Browser,
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Response {
    let r: Result<Response, ApiError> = async {
        let user = match signed_in_user(&mut b, &state).await? {
            Ok(user) => user,
            Err(response) => return Ok(response),
        };
        let token = servers::read_start_token(&query(raw.as_deref(), "token").unwrap_or_default());
        let web = token.as_ref().is_some_and(|t| t.web);
        let (server, account) = match &token {
            Some(token) if token.user_id == user.id => (
                owned_server(&state.pool, user.id, Some(token.server_id)).await?,
                member(&state, user.id, token.account_id)
                    .await?
                    .then_some(token.account_id),
            ),
            _ => (None, None),
        };
        let (Some(server), Some(account)) = (server, account) else {
            return Ok(expired(&mut b));
        };
        if server.auth_kind != "oauth" || !user.ai_enabled {
            return Ok(expired(&mut b));
        }
        match begin(&state.pool, &server).await? {
            Ok(started) => {
                b.set_value(
                    "mcp_oauth",
                    json!({
                        "server_id": server.id.to_string(),
                        "account_id": account.to_string(),
                        "state": started.state,
                        "web": web,
                    }),
                );
                Ok(redirect(&started.url))
            }
            Err(message) => {
                last_error(
                    &state.pool,
                    server.id,
                    &format!("Sign-in could not start: {}", first(&message, 200)),
                )
                .await?;
                b.flash(
                    "alert",
                    &format!("{} sign-in could not start.", server.name),
                );
                Ok(redirect(&back_to_app(
                    account,
                    web,
                    server.preset.as_deref(),
                )))
            }
        }
    }
    .await;
    b.finish(r)
}

/// `GET /integrations/mcp/callback`: finishes the sign-in this browser
/// started, then refreshes the server's tools.
pub(crate) async fn callback(
    mut b: Browser,
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Response {
    let r: Result<Response, ApiError> = async {
        let user = match signed_in_user(&mut b, &state).await? {
            Ok(user) => user,
            Err(response) => return Ok(response),
        };
        let pending = b.take_value("mcp_oauth").unwrap_or(Value::Null);
        let id = |key: &str| {
            pending
                .get(key)
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok())
        };
        let server = owned_server(&state.pool, user.id, id("server_id")).await?;
        let account = match id("account_id") {
            Some(account) if member(&state, user.id, account).await? => Some(account),
            _ => None,
        };
        let expected = pending.get("state").map(params::to_s).unwrap_or_default();
        let sent = query(raw.as_deref(), "state").unwrap_or_default();
        let matches = !params::blank(&expected)
            && auth::constant_time_eq(expected.as_bytes(), sent.as_bytes());
        let (Some(server), Some(account)) = (server, account) else {
            return Ok(mismatch(&mut b));
        };
        if !user.ai_enabled || !matches {
            return Ok(mismatch(&mut b));
        }
        let callback_params = query_parameters(raw.as_deref());
        match finish(&state.pool, &server, &callback_params).await? {
            Ok(()) => {
                let mut conn = state.pool.acquire().await?;
                if let Some((stored, _)) = servers::load(&mut conn, server.id).await? {
                    drop(conn);
                    // A failed refresh is saved as the server's last error.
                    let _ = servers::refresh_tools(&state.pool, stored).await?;
                }
                b.flash("notice", &format!("Signed in to {}.", server.name));
            }
            Err(message) => {
                last_error(
                    &state.pool,
                    server.id,
                    &format!("Sign-in failed: {}", first(&message, 200)),
                )
                .await?;
                b.flash("alert", &format!("Signing in to {} failed.", server.name));
            }
        }
        let web = pending.get("web") == Some(&Value::Bool(true));
        Ok(redirect(&back_to_app(
            account,
            web,
            server.preset.as_deref(),
        )))
    }
    .await;
    b.finish(r)
}

/// Where a sign-in ends: the web app's settings for the service or for MCP
/// servers when the web app started it, else the app.
fn back_to_app(account: Uuid, web: bool, preset: Option<&str>) -> String {
    match preset {
        _ if !web => app_path(account),
        Some(key) => web_app_path(account, &format!("settings/integrations/{key}")),
        None => web_app_path(account, "settings/models-and-tools/mcp-servers"),
    }
}

/// `require_authentication` and `require_profile`.
async fn signed_in_user(
    b: &mut Browser,
    state: &AppState,
) -> Result<Result<auth::User, Response>, ApiError> {
    let Some(identity) = b.signed_in.as_ref().map(|s| s.identity_id) else {
        return Ok(Err(b.request_authentication()));
    };
    let (_, user) = auth::identity_user(&state.pool, identity).await?;
    Ok(user.ok_or_else(|| redirect("/profile/new")))
}

fn expired(b: &mut Browser) -> Response {
    b.flash(
        "alert",
        "The sign-in link has expired. Start again from the app.",
    );
    redirect("/accounts")
}

fn mismatch(b: &mut Browser) -> Response {
    b.flash("alert", "The sign-in attempt did not match. Try again.");
    redirect("/accounts")
}

/// The last value of `key` in the query string, as `params[key]` reads it.
fn query(raw: Option<&str>, key: &str) -> Option<String> {
    form_urlencoded::parse(raw.unwrap_or("").as_bytes())
        .filter(|(k, _)| k == key)
        .last()
        .map(|(_, v)| v.into_owned())
}

/// `request.query_parameters`: the last value of each name.
fn query_parameters(raw: Option<&str>) -> Map<String, Value> {
    form_urlencoded::parse(raw.unwrap_or("").as_bytes())
        .map(|(k, v)| (k.into_owned(), Value::String(v.into_owned())))
        .collect()
}

/// A server of the user's, with what the flow needs. Holds the clear
/// client secret, so it has no `Debug`.
struct Server {
    id: Uuid,
    name: String,
    url: String,
    auth_kind: String,
    preset: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
}

impl Server {
    /// The listed service this server is, `None` for a custom URL. A key
    /// that is no longer listed must not sign in as a custom URL would.
    fn service(&self) -> Result<Option<&'static Service>, String> {
        self.preset
            .as_deref()
            .map(|key| {
                catalog::service(key).ok_or_else(|| format!("{} is no longer offered.", self.name))
            })
            .transpose()
    }

    /// The client a sign-in uses, from what `oauth_client_information` holds.
    fn client_information(
        &self,
        service: Option<&Service>,
        stored: Option<Value>,
    ) -> Option<Value> {
        match service {
            Some(service) => service.client_information(
                self.client_id.as_deref(),
                self.client_secret.as_deref(),
                stored,
            ),
            None => stored,
        }
    }
}

/// `Current.user.remote_mcp_servers.find_by(id:)`.
async fn owned_server(
    pool: &PgPool,
    user: Uuid,
    id: Option<Uuid>,
) -> Result<Option<Server>, ApiError> {
    let Some(id) = id else { return Ok(None) };
    let row = sqlx::query(
        "SELECT id, name, url, auth_kind, preset, oauth_client_id, oauth_client_secret \
         FROM remote_mcp_servers WHERE user_id = $1 AND id = $2",
    )
    .bind(user)
    .bind(id)
    .fetch_optional(pool)
    .await?;
    row.map(|row| {
        Ok(Server {
            id: row.try_get("id")?,
            name: row
                .try_get::<Option<String>, _>("name")?
                .unwrap_or_default(),
            url: row.try_get("url")?,
            auth_kind: row
                .try_get::<Option<String>, _>("auth_kind")?
                .unwrap_or_default(),
            preset: row.try_get("preset")?,
            client_id: row.try_get("oauth_client_id")?,
            client_secret: decrypt(row.try_get("oauth_client_secret")?)?,
        })
    })
    .transpose()
}

/// `update_columns(last_error:, updated_at:)`.
async fn last_error(pool: &PgPool, id: Uuid, message: &str) -> Result<(), ApiError> {
    sqlx::query("UPDATE remote_mcp_servers SET last_error = $2, updated_at = $3 WHERE id = $1")
        .bind(id)
        .bind(message)
        .bind(time::now())
        .execute(pool)
        .await?;
    Ok(())
}

/// One of the server's encrypted JSON columns (`OauthStorage#read`).
fn read_json(stored: Option<String>) -> Result<Result<Option<Value>, String>, ApiError> {
    let Some(clear) = decrypt(stored)?.filter(|c| !params::blank(c)) else {
        return Ok(Ok(None));
    };
    Ok(serde_json::from_str(&clear)
        .map(Some)
        .map_err(|e| e.to_string()))
}

fn encrypt_json(value: &Value) -> Result<String, ApiError> {
    Ok(encryption::encrypt(&value.to_string())?)
}

/// `RemoteMcpServer.callback_url`.
pub(super) fn callback_url() -> String {
    format!("{}/integrations/mcp/callback", site::origin())
}

/// What `run!` wrote to the server's storage on the way, kept even when it
/// then fails, as Rails saves each write as it goes.
#[derive(Default)]
pub(super) struct Writes {
    /// `save_client_information`: `Some(None)` clears it.
    client_information: Option<Option<Value>>,
    /// `save_tokens`: `Some(None)` is `clear_tokens!`.
    tokens: Option<Option<Value>>,
    /// Every token set the session held before `tokens`. The row may have any
    /// of them, as another session may have saved one meanwhile.
    replaced: Vec<Value>,
    /// Its refreshes, held until `tokens` are saved.
    renewals: Vec<Renewal>,
    /// `save_pending_authorization`: the `{state, pending}` entry.
    pending: Option<Value>,
}

impl Writes {
    /// The tokens of a refresh in this session.
    pub(super) fn renewed(&self) -> Option<Value> {
        self.tokens.clone()?
    }
}

/// A started sign-in: where the browser goes, and the state it carries.
struct Started {
    url: String,
    state: String,
}

/// `Flow#run!` for the server, with its storage writes saved: the
/// authorization URL, or the error message the controller rescues.
async fn begin(pool: &PgPool, server: &Server) -> Result<Result<Started, String>, ApiError> {
    let redirect_uri = callback_url();
    if !secure_url(&redirect_uri) {
        return Ok(Err(format!(
            "redirect_uri {redirect_uri:?} must use https or be a loopback http URL \
             (localhost, 127.0.0.0/8, or ::1) per the MCP authorization Communication Security requirement."
        )));
    }
    let stored: Option<String> =
        sqlx::query_scalar("SELECT oauth_client_information FROM remote_mcp_servers WHERE id = $1")
            .bind(server.id)
            .fetch_one(pool)
            .await?;
    let stored = match read_json(stored)? {
        Ok(stored) => stored,
        Err(message) => return Ok(Err(message)),
    };
    let service = match server.service() {
        Ok(service) => service,
        Err(message) => return Ok(Err(message)),
    };
    let stored = server.client_information(service, stored);
    let url = server.url.clone();
    let with_secret = server
        .client_secret
        .as_deref()
        .is_some_and(|s| !params::blank(s));
    let (result, writes) = tokio::task::spawn_blocking(move || {
        let mut writes = Writes::default();
        let result = run(
            &url,
            &redirect_uri,
            service,
            with_secret,
            stored,
            None,
            None,
            &mut writes,
        );
        (result, writes)
    })
    .await
    .map_err(|_| internal("the MCP sign-in panicked"))?;
    save(&mut *pool.acquire().await?, server.id, &writes).await?;
    Ok(result.map_err(Error::message))
}

/// How long renewed tokens that could not be saved wait for the next try.
const SAVE_AGAIN: Duration = Duration::from_secs(2);

/// [`save`] for a session that has ended, whose answer a failure must not
/// lose. Renewed tokens that can't be saved now, such as when no connection
/// frees up, are kept until they are: the service may not take the refresh
/// token in the row again. Meanwhile [`renewal`] gives them to the sessions
/// that read the row.
pub(super) async fn save_or_keep(pool: &PgPool, id: Uuid, mut writes: Writes) -> Option<Value> {
    let error = match save_with(pool, id, &writes).await {
        Ok(newer) => return newer,
        Err(error) => error,
    };
    if writes.renewed().is_none() {
        tracing::warn!(server = %id, %error, "what an MCP session changed in its sign-in was not saved");
        return None;
    }
    tracing::warn!(server = %id, %error, "renewed tokens can't be saved yet and are kept in memory");
    // A sign-in started meanwhile must not be written over.
    writes.client_information = None;
    writes.pending = None;
    let pool = pool.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(SAVE_AGAIN).await;
            if save_with(&pool, id, &writes).await.is_ok() {
                break;
            }
        }
        tracing::info!(server = %id, "the renewed tokens kept in memory, or newer ones, are saved");
    });
    None
}

async fn save_with(pool: &PgPool, id: Uuid, writes: &Writes) -> Result<Option<Value>, sqlx::Error> {
    save(&mut *pool.acquire().await?, id, writes).await
}

/// Saves what a session wrote. GitHub accepts a refresh token once, so of
/// two sessions that refresh with the same one, the second is refused. Its
/// tokens, or that it has none left, are saved only over ones it held
/// itself: any others are newer, from another session or a sign-in. They
/// stay, and are answered to a session left with none, to go on with.
///
/// Another server process may be the one refused, and empty the row first.
/// It leaves [`refusal`] there, over which the tokens that the same refresh
/// token brought are saved. A reset of the sign-in leaves NULL, and tokens
/// from before it are dropped.
async fn save(
    conn: &mut PgConnection,
    id: Uuid,
    writes: &Writes,
) -> Result<Option<Value>, sqlx::Error> {
    let mut tx = conn.begin().await?;
    let mut newer = None;
    let mut tokens = writes.tokens.as_ref();
    let mut restored = false;
    if let Some(ours) = tokens {
        let stored: Option<String> = sqlx::query_scalar(
            "SELECT oauth_tokens FROM remote_mcp_servers WHERE id = $1 FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten();
        let stored = read_json(stored).ok().and_then(Result::ok).flatten();
        let refused = stored.as_ref().is_some_and(|t| t.get(REFUSED).is_some());
        let held = |t: &Value| match refused {
            true => refusal(t) == stored,
            false => Some(t) == stored.as_ref(),
        };
        if !writes.replaced.iter().any(held) {
            tokens = None;
            newer = stored.filter(|_| ours.is_none() && !refused);
        }
        restored = refused && tokens.is_some_and(Option::is_some);
    }
    if writes.client_information.is_none() && tokens.is_none() && writes.pending.is_none() {
        tx.commit().await?;
        return Ok(newer);
    }
    let encrypt = |value: &Value| {
        encryption::encrypt(&value.to_string())
            .map_err(|_| sqlx::Error::Protocol("there is no encryption key".into()))
    };
    let encrypted = |value: Option<&Value>| value.map(encrypt).transpose();
    let left = match tokens {
        Some(None) => writes.replaced.last().and_then(refusal),
        tokens => tokens.cloned().flatten(),
    };
    let pending = writes.pending.as_ref().map(encrypt).transpose()?;
    sqlx::query(
        "UPDATE remote_mcp_servers SET \
         oauth_client_information = CASE WHEN $2 THEN $3 ELSE oauth_client_information END, \
         oauth_tokens = CASE WHEN $4 THEN $5 ELSE oauth_tokens END, \
         oauth_pending = CASE WHEN $6 THEN $7 ELSE oauth_pending END, \
         last_error = CASE WHEN $9 AND last_error IN ('Sign in to ' || name || ' first.', \
         name || ' needs you to sign in again.') THEN NULL ELSE last_error END, \
         updated_at = $8 WHERE id = $1",
    )
    .bind(id)
    .bind(writes.client_information.is_some())
    .bind(encrypted(
        writes.client_information.as_ref().and_then(Option::as_ref),
    )?)
    .bind(tokens.is_some())
    .bind(encrypted(left.as_ref())?)
    .bind(writes.pending.is_some())
    .bind(pending)
    .bind(time::now())
    .bind(restored)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(newer)
}

const REFUSED: &str = "refused";

/// What stands in the row for `tokens` whose refresh token was refused. It
/// names that token by its digest and holds no access token, so the server
/// shows as signed out.
fn refusal(tokens: &Value) -> Option<Value> {
    let token = tokens.get("refresh_token").filter(|t| params::present(t))?;
    Some(json!({ REFUSED: auth::token_digest(&params::to_s(token)) }))
}

/// `Flow#finish!` for the server: the pending sign-in is checked and used
/// up under a row lock, the code exchanged and the tokens saved.
async fn finish(
    pool: &PgPool,
    server: &Server,
    callback: &Map<String, Value>,
) -> Result<Result<(), String>, ApiError> {
    macro_rules! fail {
        ($message:expr) => {
            return Ok(Err($message.into()))
        };
    }
    let Some(state) = callback_param(callback, "state") else {
        fail!("Authorization callback carried no `state`.");
    };
    let stored: Option<String> =
        sqlx::query_scalar("SELECT oauth_pending FROM remote_mcp_servers WHERE id = $1")
            .bind(server.id)
            .fetch_one(pool)
            .await?;
    let pending = match read_json(stored)? {
        Ok(entry) if state.len() <= STATE_MAX_LENGTH => pending_for(entry, &state),
        Ok(_) => None,
        Err(message) => fail!(message),
    };
    let Some(pending) = pending.filter(valid_pending) else {
        fail!(UNKNOWN_PENDING);
    };
    let server_url = match canonicalize(&server.url, "MCP server URL") {
        Ok(url) => url,
        Err(error) => fail!(error.message()),
    };
    if Some(server_url.as_str()) != pending["server_url"].as_str() {
        fail!("The pending authorization was started for a different MCP server.");
    }
    let metadata = &pending["authorization_server_metadata"];
    if let Err(error) = ensure_secure_endpoints(metadata, &server_url) {
        fail!(error.message());
    }
    let issuer = metadata.get("issuer").unwrap_or(&Value::Null);
    if let Err(error) =
        validate_response_issuer(metadata, callback_param(callback, "iss").as_deref())
    {
        fail!(error.message());
    }

    // `delete_pending_authorization` under `with_lock`, which reloads the
    // row, so the client information read here is the current one.
    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        "SELECT oauth_pending, oauth_client_information FROM remote_mcp_servers \
         WHERE id = $1 FOR UPDATE",
    )
    .bind(server.id)
    .fetch_one(&mut *tx)
    .await?;
    let consumed = match read_json(row.try_get("oauth_pending")?)? {
        Ok(entry) => pending_for(entry, &state),
        Err(message) => fail!(message),
    };
    if consumed.is_some() {
        sqlx::query(
            "UPDATE remote_mcp_servers SET oauth_pending = NULL, updated_at = $2 WHERE id = $1",
        )
        .bind(server.id)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if !consumed.as_ref().is_some_and(valid_pending) {
        fail!(UNKNOWN_PENDING);
    }
    let client_information = match read_json(row.try_get("oauth_client_information")?)? {
        Ok(info) => info,
        Err(message) => fail!(message),
    };
    let service = match server.service() {
        Ok(service) => service,
        Err(message) => fail!(message),
    };
    let client_information = server.client_information(service, client_information);

    if let Some(error) = callback_param(callback, "error") {
        let error = bounded(&error, 128);
        let description = callback_param(callback, "error_description")
            .as_deref()
            .and_then(|d| bounded(d, 512));
        let detail: Vec<String> = error.into_iter().chain(description).collect();
        let mut message =
            "The authorization server returned an error to the authorization callback.".to_string();
        if !detail.is_empty() {
            message = format!("{message} {}", detail.join(": "));
        }
        fail!(message);
    }
    let Some(code) = callback_param(callback, "code") else {
        fail!("Authorization callback carried no authorization code.");
    };
    let issuer_text = (!issuer.is_null()).then(|| params::to_s(issuer));
    let client = client_information.filter(|info| {
        info.is_object()
            && required(info, "client_id").as_deref() == pending["client_id"].as_str()
            && required(info, "issuer") == issuer_text
    });
    let Some(client) = client else {
        fail!(
            "The client registration changed after the authorization began; start a new authorization."
        );
    };
    let mut form = vec![
        ("grant_type".to_string(), "authorization_code".to_string()),
        ("code".to_string(), code),
        (
            "redirect_uri".to_string(),
            params::to_s(&pending["redirect_uri"]),
        ),
        (
            "code_verifier".to_string(),
            params::to_s(&pending["code_verifier"]),
        ),
    ];
    if let Some(resource) = pending["resource"].as_str() {
        form.push(("resource".into(), resource.into()));
    }
    let metadata = metadata.clone();
    let issuer = issuer.clone();
    let tokens =
        tokio::task::spawn_blocking(move || post_to_token_endpoint(&metadata, &client, form))
            .await
            .map_err(|_| internal("the MCP sign-in panicked"))?;
    let mut tokens = match tokens {
        Ok(tokens) => tokens,
        Err(error) => fail!(error.message()),
    };
    // Google shows a checkbox for each permission.
    if let Some(service) = service.filter(|s| s.google) {
        let granted = tokens
            .get("scope")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let missing = |scope: &&str| !granted.split_whitespace().any(|g| g == *scope);
        if service.scopes.iter().any(missing) {
            fail!(format!(
                "{} needs both permissions. Sign in again and select each one.",
                service.name
            ));
        }
    }
    if !issuer.is_null() {
        tokens.insert("issuer".into(), issuer);
    }
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE remote_mcp_servers SET oauth_tokens = $2, \
         account = jsonb_build_object('signed_in_at', $3), updated_at = $3, \
         offers_jobs = offers_jobs OR tools_refreshed_at IS NULL WHERE id = $1",
    )
    .bind(server.id)
    .bind(encrypt_json(&Value::Object(tokens))?)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    // It can be another account, and Gmail doesn't say which. What was given
    // stays known by its ids, so the same account is given nothing twice. A
    // tool always allowed by an offer was allowed for the account before.
    if let Some(service) = service {
        super::tool_offer::signed_in(&mut tx, server.id, service).await?;
    }
    super::past_failures::reconnected(&mut tx, server.id).await?;
    sqlx::query("DELETE FROM workflow_positions WHERE server_id = $1")
        .bind(server.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Ok(()))
}

/// `OauthStorage#pending_authorization`: the entry's pending sign-in if
/// its state matches and it is not older than the limit.
fn pending_for(entry: Option<Value>, state: &str) -> Option<Value> {
    let entry = entry?;
    let stored = entry.get("state").map(params::to_s).unwrap_or_default();
    if !auth::constant_time_eq(stored.as_bytes(), state.as_bytes()) {
        return None;
    }
    let pending = entry.get("pending").filter(|p| !p.is_null())?.clone();
    if let Some(created) = pending.get("created_at").and_then(Value::as_i64)
        && chrono::Utc::now().timestamp() - created > PENDING_MAX_AGE
    {
        return None;
    }
    Some(pending)
}

/// `valid_pending_authorization?`.
fn valid_pending(pending: &Value) -> bool {
    let text = |key: &str| {
        pending
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
    };
    ["code_verifier", "server_url", "redirect_uri", "client_id"]
        .iter()
        .all(|key| text(key))
        && (pending.get("resource").is_none_or(Value::is_null) || text("resource"))
        && pending
            .get("authorization_server_metadata")
            .is_some_and(Value::is_object)
        && pending
            .get("created_at")
            .is_some_and(|c| c.is_i64() || c.is_u64())
}

/// `callback_param`: a non-empty string or nothing.
fn callback_param(params: &Map<String, Value>, key: &str) -> Option<String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// `client_info_required_value`: a value that is not blank, as text.
fn required(info: &Value, key: &str) -> Option<String> {
    match info.get(key)? {
        Value::Null => None,
        Value::String(s) if s.trim().is_empty() => None,
        value => Some(params::to_s(value)),
    }
}

/// The flow's errors, by the class the gem raises: the callers rescue
/// some and not others.
pub(super) enum Error {
    /// `MetadataNotPublishedError`: no candidate URL published metadata.
    NotPublished(String),
    /// `InvalidGrantError`: the token endpoint answered `invalid_grant`.
    InvalidGrant(String),
    /// Any other `AuthorizationError`.
    Authorization(String),
    /// Anything else the controller rescues (`OutboundUrl::Refused`,
    /// `ArgumentError`).
    Other(String),
}

impl Error {
    fn message(self) -> String {
        match self {
            Self::NotPublished(m)
            | Self::InvalidGrant(m)
            | Self::Authorization(m)
            | Self::Other(m) => m,
        }
    }
}

fn authorization(message: impl Into<String>) -> Error {
    Error::Authorization(message.into())
}

/// `Flow#run!` up to the redirect: blocks on DNS and HTTP.
/// `resource_metadata_url` and `scope` come from a `WWW-Authenticate`
/// challenge. A listed service's own permissions replace every other source
/// of a scope.
#[allow(clippy::too_many_arguments)]
fn run(
    server_url: &str,
    redirect_uri: &str,
    service: Option<&Service>,
    with_secret: bool,
    stored: Option<Value>,
    resource_metadata_url: Option<&str>,
    scope: Option<&str>,
    writes: &mut Writes,
) -> Result<Started, Error> {
    if let Some(url) = resource_metadata_url {
        ensure_challenge_url(url, server_url)?;
    }
    let (prm, authorization_server) =
        locate_authorization_server(server_url, resource_metadata_url)?;
    let resource = canonical_resource(server_url, prm.as_ref().and_then(|p| p.get("resource")))?;
    let metadata = authorization_server_metadata(&authorization_server, prm.is_none(), server_url)?;
    let s256 = metadata
        .get("code_challenge_methods_supported")
        .and_then(Value::as_array)
        .is_some_and(|m| m.contains(&json!("S256")));
    if !s256 {
        return Err(authorization(
            "Authorization server does not advertise S256 PKCE support; refusing to proceed.",
        ));
    }
    let scope = if let Some(service) = service {
        service.scope()
    } else {
        let scope = scope
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                prm.as_ref()
                    .and_then(|p| p.get("scopes_supported"))
                    .and_then(Value::as_array)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.iter().map(params::to_s).collect::<Vec<_>>().join(" "))
            });
        offline_access(scope, &metadata)
    };
    let Some(endpoint) = metadata
        .get("authorization_endpoint")
        .filter(|e| !e.is_null())
    else {
        return Err(authorization(
            "Authorization server metadata is missing `authorization_endpoint`.",
        ));
    };
    let endpoint = params::to_s(endpoint);
    let (endpoint_base, endpoint_query, fragment) = split_url(&endpoint);
    let endpoint_params: Vec<(String, String)> = form_urlencoded::parse(endpoint_query.as_bytes())
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    if scope.is_none() && endpoint_params.iter().filter(|(k, _)| k == "scope").count() > 1 {
        return Err(authorization(
            "Authorization endpoint contains repeated `scope` parameters.",
        ));
    }
    let client = match service {
        Some(service) if service.app() => app_client(&metadata, service, stored, writes)?,
        _ => ensure_client_registered(&metadata, redirect_uri, with_secret, stored, writes)?,
    };
    let client_id = required(&client, "client_id").unwrap_or_default();

    let verifier = auth::random_urlsafe(64);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = auth::random_urlsafe(32);
    let mut own = vec![
        ("response_type", "code".to_string()),
        ("client_id", client_id.clone()),
        ("redirect_uri", redirect_uri.to_string()),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256".to_string()),
        ("state", state.clone()),
    ];
    if let Some(scope) = &scope {
        own.push(("scope", scope.clone()));
    }
    let resource = service.is_none_or(|s| s.names_resource).then_some(resource);
    if let Some(resource) = &resource {
        own.push(("resource", resource.clone()));
    }
    if let Some(service) = service {
        for &(key, value) in service.authorize_params {
            own.push((key, value.to_string()));
        }
    }
    let dropped: Vec<&str> = own
        .iter()
        .map(|(k, _)| *k)
        .chain(["request", "request_uri"])
        .chain(service.map(|_| "scope"))
        .collect();
    let mut query = form_urlencoded::Serializer::new(String::new());
    for (key, value) in endpoint_params
        .iter()
        .filter(|(k, _)| !dropped.contains(&k.as_str()))
    {
        query.append_pair(key, value);
    }
    for (key, value) in &own {
        query.append_pair(key, value);
    }
    let url = format!("{endpoint_base}?{}{fragment}", query.finish());
    writes.pending = Some(json!({
        "state": state,
        "pending": {
            "code_verifier": verifier,
            "server_url": canonicalize(server_url, "MCP server URL")?,
            "resource": resource,
            "redirect_uri": redirect_uri,
            "client_id": client_id,
            "authorization_server_metadata": metadata,
            "created_at": chrono::Utc::now().timestamp(),
        },
    }));
    Ok(Started { url, state })
}

/// The tokens that one refresh brought, empty until it ends.
type Renewal = Arc<Mutex<Option<Value>>>;

/// The refresh of the tokens in `spent` (server, access token, refresh
/// token), shared by the sessions that hold them. A session saves its tokens
/// when it ends, so one that meets it can't read them from the row yet, and
/// GitHub refuses the same refresh token a second time. It is forgotten once
/// `save` has stored the tokens.
fn renewal(spent: [String; 3]) -> Renewal {
    type Shared = HashMap<[String; 3], Weak<Mutex<Option<Value>>>>;
    static RENEWALS: LazyLock<Mutex<Shared>> = LazyLock::new(Mutex::default);
    let mut renewals = RENEWALS.lock().unwrap_or_else(PoisonError::into_inner);
    renewals.retain(|_, renewal| renewal.strong_count() > 0);
    if let Some(shared) = renewals.get(&spent).and_then(Weak::upgrade) {
        return shared;
    }
    let renewal = Renewal::default();
    renewals.insert(spent, Arc::downgrade(&renewal));
    renewal
}

/// `RemoteMcpServer#oauth_provider` for one MCP session: the stored tokens
/// and client information as the flow last left them, and what it wrote.
/// Holds clear tokens, so it has no `Debug`.
pub(super) struct Provider {
    server_url: String,
    /// A listed service, whose sign-in only starts from its settings page.
    preset: bool,
    /// Whether a refresh names the server as its `resource`.
    names_resource: bool,
    with_secret: bool,
    tokens: Option<Value>,
    client_information: Option<Value>,
    pub(super) writes: Writes,
}

impl Provider {
    pub(super) fn new(
        server_url: &str,
        preset: bool,
        names_resource: bool,
        with_secret: bool,
        tokens: Option<Value>,
        client_information: Option<Value>,
    ) -> Self {
        Self {
            server_url: server_url.to_string(),
            preset,
            names_resource,
            with_secret,
            tokens,
            client_information,
            writes: Writes::default(),
        }
    }

    /// `access_token`, which goes out as the bearer token.
    pub(super) fn access_token(&self) -> Option<String> {
        match self.tokens.as_ref()?.get("access_token")? {
            Value::Null | Value::Bool(false) => None,
            token => Some(params::to_s(token)),
        }
    }

    /// `read_token`: a stored token field that is not empty.
    fn token(&self, key: &str) -> Option<String> {
        let value = self.tokens.as_ref()?.get(key)?;
        let text = if value.is_null() {
            String::new()
        } else {
            params::to_s(value)
        };
        (!text.is_empty()).then_some(text)
    }

    fn save_tokens(&mut self, tokens: Option<Value>) {
        let before = std::mem::replace(&mut self.tokens, tokens.clone());
        self.writes.replaced.extend(before);
        self.writes.tokens = Some(tokens);
    }

    /// `HTTP#run_oauth_flow!` after a 401: `Ok` once a refreshed token is
    /// stored to retry with. Otherwise a new sign-in is left pending, which
    /// ends in an error since nobody is at a browser.
    pub(super) fn unauthorized(&mut self, challenge: &Map<String, Value>) -> Result<(), Error> {
        let metadata_url = challenge.get("resource_metadata").and_then(Value::as_str);
        if self.attempt_refresh(metadata_url)? {
            return Ok(());
        }
        // Nothing can renew this token, so the service shows as signed out.
        if self.preset && self.token("refresh_token").is_none() {
            self.save_tokens(None);
        }
        let scope = challenge.get("scope").and_then(Value::as_str);
        self.authorize(metadata_url, scope)
    }

    /// `HTTP#run_step_up_flow!` after a 403 `insufficient_scope`: a new
    /// sign-in for the granted scopes and the ones the challenge asks for.
    pub(super) fn step_up(&mut self, challenge: &Map<String, Value>) -> Result<(), Error> {
        let granted = self
            .tokens
            .as_ref()
            .and_then(|t| t.get("scope"))
            .filter(|s| !s.is_null())
            .map(params::to_s);
        let asked = challenge.get("scope").and_then(Value::as_str);
        let mut scopes: Vec<&str> = Vec::new();
        for scope in granted.iter().map(String::as_str).chain(asked) {
            for token in scope.split_whitespace() {
                if !scopes.contains(&token) {
                    scopes.push(token);
                }
            }
        }
        let scope = (!scopes.is_empty()).then(|| scopes.join(" "));
        let metadata_url = challenge.get("resource_metadata").and_then(Value::as_str);
        self.authorize(metadata_url, scope.as_deref())
    }

    /// `run_full_authorization_flow!`: `run!` saves a pending sign-in, and
    /// the request cannot be retried until the browser finishes it. A listed
    /// service asks for its own permissions only, so what a challenge names
    /// starts nothing.
    fn authorize(
        &mut self,
        resource_metadata_url: Option<&str>,
        scope: Option<&str>,
    ) -> Result<(), Error> {
        if self.preset {
            return Err(authorization("Authorization is needed."));
        }
        run(
            &self.server_url,
            &callback_url(),
            None,
            self.with_secret,
            self.client_information.clone(),
            resource_metadata_url,
            scope,
            &mut self.writes,
        )?;
        Err(authorization("Authorization is pending."))
    }

    /// `HTTP#attempt_refresh`: whether a refreshed token is stored. A
    /// refused grant clears the tokens; any other authorization error
    /// keeps them for the next attempt.
    fn attempt_refresh(&mut self, resource_metadata_url: Option<&str>) -> Result<bool, Error> {
        if self.token("refresh_token").is_none() {
            return Ok(false);
        }
        let renewal = renewal([
            self.server_url.clone(),
            self.token("access_token").unwrap_or_default(),
            self.token("refresh_token").unwrap_or_default(),
        ]);
        self.writes.renewals.push(renewal.clone());
        let mut renewed = renewal.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(tokens) = renewed.clone() {
            self.save_tokens(Some(tokens));
            return Ok(true);
        }
        match self.refresh(resource_metadata_url) {
            Ok(tokens) => {
                *renewed = Some(tokens.clone());
                self.save_tokens(Some(tokens));
                Ok(true)
            }
            Err(Error::InvalidGrant(_)) => {
                self.save_tokens(None);
                Ok(false)
            }
            Err(Error::NotPublished(_) | Error::Authorization(_)) => Ok(false),
            Err(other) => Err(other),
        }
    }

    /// `Flow#refresh!`: the new tokens, with the refresh token kept when
    /// the answer has none and the issuer recorded.
    fn refresh(&self, resource_metadata_url: Option<&str>) -> Result<Value, Error> {
        let refresh_token = self.token("refresh_token").ok_or_else(|| {
            authorization("Cannot refresh: no refresh_token in provider storage.")
        })?;
        let client = self
            .client_information
            .clone()
            .filter(|c| c.is_object() && required(c, "client_id").is_some())
            .ok_or_else(|| {
                authorization("Cannot refresh: no client_information in provider storage.")
            })?;
        let server_url = self.server_url.as_str();
        if let Some(url) = resource_metadata_url {
            ensure_challenge_url(url, server_url)?;
        }
        let (prm, authorization_server) =
            locate_authorization_server(server_url, resource_metadata_url)?;
        let resource =
            canonical_resource(server_url, prm.as_ref().and_then(|p| p.get("resource")))?;
        let metadata =
            authorization_server_metadata(&authorization_server, prm.is_none(), server_url)?;
        let issuer = metadata.get("issuer").unwrap_or(&Value::Null);
        if let Some(stored) = self.token("issuer")
            && issuer.as_str() != Some(stored.as_str())
        {
            return Err(authorization(
                "Cannot refresh: the stored tokens were issued by a different authorization \
                 server; re-authorization is required.",
            ));
        }
        if let Some(stored) = required(&client, "issuer")
            && issuer.as_str() != Some(stored.as_str())
            && !required(&client, "client_id")
                .is_some_and(|id| client_id_metadata_document_url(&id))
        {
            return Err(authorization(
                "Cannot refresh: stored client credentials were issued by a different \
                 authorization server; re-registration is required (SEP-2352).",
            ));
        }
        let mut form = vec![
            ("grant_type".to_string(), "refresh_token".to_string()),
            ("refresh_token".to_string(), refresh_token.clone()),
        ];
        if self.names_resource {
            form.push(("resource".to_string(), resource));
        }
        let mut tokens = post_to_token_endpoint(&metadata, &client, form)?;
        if matches!(
            tokens.get("refresh_token"),
            None | Some(Value::Null | Value::Bool(false))
        ) {
            tokens.insert("refresh_token".into(), Value::String(refresh_token));
        }
        // Whose token it is, which a refresh may leave out.
        if !tokens.contains_key("user_id")
            && let Some(user) = self.token("user_id")
        {
            tokens.insert("user_id".into(), Value::String(user));
        }
        if !matches!(issuer, Value::Null | Value::Bool(false)) {
            tokens.insert("issuer".into(), issuer.clone());
        }
        Ok(Value::Object(tokens))
    }
}

/// `Discovery.parse_www_authenticate`: the Bearer challenge's parameters,
/// names lowercased and quoted values unescaped.
pub(super) fn parse_www_authenticate(header: &str) -> Map<String, Value> {
    static BEARER: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)(?:\A|,)\s*Bearer(?:\s+|\z)").unwrap());
    static SEPARATOR: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"\A\s*,?\s*").unwrap());
    static PARAM: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"\A([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))"#).unwrap()
    });
    static ESCAPE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"\\(.)").unwrap());
    let mut params = Map::new();
    let Some(found) = BEARER.find(header) else {
        return params;
    };
    let mut rest = &header[found.end()..];
    loop {
        rest = &rest[SEPARATOR.find(rest).map_or(0, |m| m.end())..];
        let Some(captures) = PARAM.captures(rest) else {
            break;
        };
        let value = match (captures.get(2), captures.get(3)) {
            (Some(quoted), _) => ESCAPE.replace_all(quoted.as_str(), "$1").into_owned(),
            (None, Some(bare)) => bare.as_str().to_string(),
            (None, None) => String::new(),
        };
        params.insert(captures[1].to_lowercase(), Value::String(value));
        rest = &rest[captures.get(0).map_or(0, |m| m.end())..];
    }
    params
}

/// The `resource_metadata` URL of a challenge is the first thing fetched,
/// so it must be secure and on the MCP server's origin.
fn ensure_challenge_url(url: &str, server_url: &str) -> Result<(), Error> {
    let label = "WWW-Authenticate resource_metadata URL";
    ensure_secure_url(url, label)?;
    let origin = |url: &str| {
        url::Url::parse(url).ok().and_then(|u| {
            let host = u.host_str().filter(|h| !h.is_empty())?.to_lowercase();
            Some((u.scheme().to_string(), host, u.port_or_known_default()))
        })
    };
    if origin(url).is_some() && origin(url) == origin(server_url) {
        return Ok(());
    }
    Err(authorization(format!(
        "{label} {:?} is not on the MCP server origin {:?}; refusing to fetch it.",
        origin_and_path(url),
        origin_and_path(server_url)
    )))
}

/// The URL before its query, the query, and the fragment with its "#".
fn split_url(url: &str) -> (&str, &str, &str) {
    let (rest, fragment) = match url.find('#') {
        Some(at) => url.split_at(at),
        None => (url, ""),
    };
    let (base, query) = rest.split_once('?').unwrap_or((rest, ""));
    (base, query, fragment)
}

/// `normalize_offline_access_scope`: asked for when the server offers it,
/// since the client wants a refresh token, and dropped when it does not.
fn offline_access(scope: Option<String>, metadata: &Value) -> Option<String> {
    let mut scopes: Vec<String> = scope
        .unwrap_or_default()
        .split_whitespace()
        .map(str::to_string)
        .collect();
    let offered = metadata
        .get("scopes_supported")
        .and_then(Value::as_array)
        .is_some_and(|s| s.contains(&json!("offline_access")));
    if offered {
        if !scopes.iter().any(|s| s == "offline_access") {
            scopes.push("offline_access".into());
        }
    } else {
        scopes.retain(|s| s != "offline_access");
    }
    (!scopes.is_empty()).then(|| scopes.join(" "))
}

/// `locate_authorization_server`: the protected resource metadata and its
/// first authorization server, or, when the server publishes none, its
/// origin as the legacy authorization base.
fn locate_authorization_server(
    server_url: &str,
    resource_metadata_url: Option<&str>,
) -> Result<(Option<Value>, String), Error> {
    let url = parse_url(server_url)?;
    let path = path_or_empty(&url);
    let base = base_of(&url);
    let mut urls: Vec<String> = resource_metadata_url
        .map(str::to_string)
        .into_iter()
        .collect();
    for candidate in [
        format!("{base}/.well-known/oauth-protected-resource{path}"),
        format!("{base}/.well-known/oauth-protected-resource"),
    ] {
        if !urls.contains(&candidate) {
            urls.push(candidate);
        }
    }
    match fetch_metadata_json(&urls, "protected resource metadata") {
        Ok(prm) => {
            let label = "PRM `authorization_servers` entry";
            let server = first_authorization_server(&prm)?;
            ensure_secure_url(&server, label)?;
            ensure_routable_destination(&server, label, server_url)?;
            Ok((Some(prm), server))
        }
        Err(Error::NotPublished(_)) => {
            if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
                return Err(authorization(format!(
                    "Cannot derive a legacy authorization base URL from MCP server URL {server_url:?}."
                )));
            }
            ensure_secure_url(&base, "MCP server origin (legacy authorization base URL)")?;
            Ok((None, base))
        }
        Err(other) => Err(other),
    }
}

fn first_authorization_server(prm: &Value) -> Result<String, Error> {
    let servers = prm.get("authorization_servers").unwrap_or(&Value::Null);
    let Some(servers) = servers.as_array() else {
        return Err(authorization(format!(
            "Protected resource metadata `authorization_servers` is not an array (got {}).",
            ruby_class(servers)
        )));
    };
    match servers.first() {
        None => Err(authorization(
            "Protected resource metadata has no authorization_servers.",
        )),
        Some(Value::String(server)) if !server.is_empty() => Ok(server.clone()),
        Some(_) => Err(authorization(
            "Protected resource metadata `authorization_servers[0]` is not a non-empty string.",
        )),
    }
}

/// `authorization_server_metadata`: the issuer's metadata, which must name
/// the same issuer. A legacy server that publishes none gets the default
/// endpoints under its origin.
fn authorization_server_metadata(
    authorization_server: &str,
    legacy: bool,
    server_url: &str,
) -> Result<Value, Error> {
    let fetched = fetch_authorization_server_metadata(authorization_server);
    let metadata = if legacy {
        match fetched {
            Ok(fetched) => {
                let returned = fetched.get("issuer").unwrap_or(&Value::Null);
                if returned.as_str() != Some(&format!("{authorization_server}/")) {
                    ensure_issuer_matches(authorization_server, returned)?;
                }
                fetched
            }
            Err(Error::NotPublished(_) | Error::Authorization(_)) => json!({
                "issuer": authorization_server,
                "authorization_endpoint": format!("{authorization_server}/authorize"),
                "token_endpoint": format!("{authorization_server}/token"),
                "registration_endpoint": format!("{authorization_server}/register"),
                "code_challenge_methods_supported": ["S256"],
            }),
            Err(other) => return Err(other),
        }
    } else {
        let fetched = fetched?;
        ensure_issuer_matches(
            authorization_server,
            fetched.get("issuer").unwrap_or(&Value::Null),
        )?;
        fetched
    };
    ensure_secure_endpoints(&metadata, server_url)?;
    Ok(metadata)
}

fn fetch_authorization_server_metadata(issuer: &str) -> Result<Value, Error> {
    let url = parse_url(issuer)?;
    let path = path_or_empty(&url);
    let base = base_of(&url);
    let urls = if path.is_empty() {
        vec![
            format!("{base}/.well-known/oauth-authorization-server"),
            format!("{base}/.well-known/openid-configuration"),
        ]
    } else {
        vec![
            format!("{base}/.well-known/oauth-authorization-server{path}"),
            format!("{base}/.well-known/openid-configuration{path}"),
            format!("{base}{path}/.well-known/openid-configuration"),
        ]
    };
    fetch_metadata_json(&urls, "authorization server metadata")
}

/// `url` without the slash after a host; a slash after a path stays.
fn bare_root(url: &str) -> &str {
    match url.strip_suffix('/') {
        Some(root) if root.matches('/').count() == 2 => root,
        _ => url,
    }
}

fn ensure_issuer_matches(expected: &str, returned: &Value) -> Result<(), Error> {
    if matches!(returned, Value::Null | Value::Bool(false)) {
        return Err(authorization(
            "Authorization server metadata is missing the `issuer` field.",
        ));
    }
    // Google's MCP server names "https://accounts.google.com/", whose
    // metadata has no slash at the end.
    if bare_root(&params::to_s(returned)) == bare_root(expected) {
        return Ok(());
    }
    Err(authorization(format!(
        "Authorization server metadata `issuer` does not match the discovery URL \
         (expected {expected:?}, got {}).",
        ruby_inspect(returned)
    )))
}

/// `fetch_metadata_json`: the first candidate that answers a JSON object.
/// When every candidate answered a plain refusal, the metadata is not
/// published; a network error, a 5xx or a 429 makes the answer unknown.
fn fetch_metadata_json(urls: &[String], label: &str) -> Result<Value, Error> {
    let mut failures = Vec::new();
    let mut inconclusive = false;
    for url in urls {
        let reported = reported_url(url);
        let (status, body) = match send(url, |agent| {
            agent.get(url).header("Accept", "application/json").call()
        })? {
            Sent::Answer(status, body) => (status, body),
            Sent::Failed(how) => {
                failures.push(format!("GET {reported} {how}"));
                inconclusive = true;
                continue;
            }
        };
        if !(200..300).contains(&status) {
            failures.push(format!("GET {reported} returned {status}"));
            inconclusive |= status >= 500 || status == 429;
            continue;
        }
        match serde_json::from_slice::<Value>(&body) {
            Err(e) => failures.push(format!(
                "GET {reported} returned a body that is not JSON: {}",
                bounded(&e.to_string(), 128).unwrap_or_else(|| "JSON::ParserError".into())
            )),
            Ok(Value::Object(map)) => return Ok(Value::Object(map)),
            Ok(other) => failures.push(format!(
                "GET {reported} returned a body that is not a JSON object (got {})",
                ruby_class(&other)
            )),
        }
    }
    let message = format!("Failed to fetch {label}: {}.", failures.join("; "));
    Err(if inconclusive {
        Error::Authorization(message)
    } else {
        Error::NotPublished(message)
    })
}

/// The app of a service that registers none. Its secret stays where the
/// member or the operator set it: only its id and issuer are written.
fn app_client(
    metadata: &Value,
    service: &Service,
    client: Option<Value>,
    writes: &mut Writes,
) -> Result<Value, Error> {
    let Some(mut client) = client else {
        return Err(authorization(format!(
            "{} is not set up on this server.",
            service.name
        )));
    };
    let issuer = metadata.get("issuer").cloned().unwrap_or(Value::Null);
    match required(&client, "issuer") {
        Some(stored) if issuer.as_str() != Some(stored.as_str()) => {
            return Err(authorization(format!(
                "The sign-in server of {} changed. Disconnect it, then connect again.",
                service.name
            )));
        }
        Some(_) => {}
        None => {
            writes.client_information = Some(Some(json!({
                "client_id": client["client_id"],
                "issuer": issuer,
            })));
            client["issuer"] = issuer;
        }
    }
    Ok(client)
}

/// `ensure_client_registered`: the stored client for this issuer, or one
/// registered with the authorization server.
fn ensure_client_registered(
    metadata: &Value,
    redirect_uri: &str,
    with_secret: bool,
    stored: Option<Value>,
    writes: &mut Writes,
) -> Result<Value, Error> {
    let issuer = metadata.get("issuer").cloned().unwrap_or(Value::Null);
    if let Some(mut existing) =
        stored.filter(|s| s.is_object() && required(s, "client_id").is_some())
    {
        let stored_issuer = required(&existing, "issuer");
        let same = match (&stored_issuer, &issuer) {
            (None, Value::Null) => true,
            (Some(stored), Value::String(issuer)) => stored == issuer,
            _ => false,
        };
        if same {
            return Ok(existing);
        }
        let metadata_url =
            required(&existing, "client_id").is_some_and(|id| client_id_metadata_document_url(&id));
        if stored_issuer.is_none() || metadata_url {
            existing["issuer"] = issuer;
            writes.client_information = Some(Some(existing.clone()));
            return Ok(existing);
        }
        writes.client_information = Some(None);
        writes.tokens = Some(None);
    }
    let Some(endpoint) = metadata
        .get("registration_endpoint")
        .filter(|e| !e.is_null())
    else {
        return Err(authorization(
            "Authorization server has no registration_endpoint and no pre-registered client information was provided.",
        ));
    };
    let endpoint = params::to_s(endpoint);
    let body = json!({
        "client_name": "Aquamarine",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": if with_secret { "client_secret_post" } else { "none" },
        "application_type": if native_redirect_uri(redirect_uri) { "native" } else { "web" },
    })
    .to_string();
    let (status, answer) = match send(&endpoint, |agent| {
        agent
            .post(&endpoint)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .send(body.as_str())
    })? {
        Sent::Answer(status, answer) => (status, answer),
        Sent::Failed(how) => {
            return Err(authorization(format!(
                "Dynamic client registration failed: the request {how}."
            )));
        }
    };
    if !(200..300).contains(&status) {
        return Err(authorization(registration_refused(status, &answer)));
    }
    let mut info: Value = serde_json::from_slice(&answer).map_err(|e| {
        authorization(format!(
            "Failed to parse dynamic client registration response: {e}."
        ))
    })?;
    if !info.is_object() || required(&info, "client_id").is_none() {
        return Err(authorization(
            "Dynamic client registration response is missing `client_id`.",
        ));
    }
    let answered = info.clone();
    info["issuer"] = issuer;
    writes.client_information = Some(Some(info));
    Ok(answered)
}

/// What a member reads when a service won't register Aquamarine. Of the
/// answer only an error code RFC 7591 defines is repeated.
fn registration_refused(status: u16, answer: &[u8]) -> String {
    const CODES: &[&str] = &[
        "invalid_redirect_uri",
        "invalid_client_metadata",
        "invalid_software_statement",
        "unapproved_software_statement",
    ];
    let answer: Value = serde_json::from_slice(answer).unwrap_or_default();
    let code = answer["error"].as_str().filter(|c| CODES.contains(c));
    match code {
        Some(code) => {
            format!("the service refused to register Aquamarine (status {status}, {code}).")
        }
        None => format!("the service refused to register Aquamarine (status {status})."),
    }
}

/// `Discovery.client_id_metadata_document_url?`: an https URL with a path
/// and no query, fragment, user info or dot segments.
fn client_id_metadata_document_url(id: &str) -> bool {
    let Ok(url) = url::Url::parse(id) else {
        return false;
    };
    let raw_path = id
        .split_once("://")
        .and_then(|(_, rest)| rest.find('/').map(|at| &rest[at..]))
        .unwrap_or("");
    url.scheme() == "https"
        && url.host_str().is_some_and(|h| !h.is_empty())
        && !id.contains(['?', '#'])
        && url.username().is_empty()
        && url.password().is_none()
        && !raw_path.is_empty()
        && raw_path != "/"
        && !raw_path
            .replace("%2e", ".")
            .replace("%2E", ".")
            .split('/')
            .any(|segment| segment == "." || segment == "..")
}

/// `Discovery.infer_application_type` for one redirect URI: native when
/// it is a loopback http(s) URL or a custom scheme.
fn native_redirect_uri(uri: &str) -> bool {
    match url::Url::parse(uri) {
        Ok(url) if matches!(url.scheme(), "http" | "https") => {
            url.host_str().is_some_and(loopback_host)
        }
        Ok(_) => true,
        Err(_) => false,
    }
}

/// `post_to_token_endpoint`: the token endpoint's JSON object, with the
/// client authenticated as its stored information says.
fn post_to_token_endpoint(
    metadata: &Value,
    client: &Value,
    mut form: Vec<(String, String)>,
) -> Result<Map<String, Value>, Error> {
    let Some(client_id) = required(client, "client_id") else {
        return Err(authorization(
            "Cannot post to token endpoint: client_information is missing `client_id`.",
        ));
    };
    let secret = required(client, "client_secret");
    let method = client
        .get("token_endpoint_auth_method")
        .and_then(Value::as_str);
    let mut basic = None;
    match method {
        Some("private_key_jwt") => {
            return Err(authorization(
                "token_endpoint_auth_method is private_key_jwt but the provider does not \
                 implement `client_assertion(audience:)`.",
            ));
        }
        Some("client_secret_post") => {
            form.push(("client_id".into(), client_id));
            if let Some(secret) = secret {
                form.push(("client_secret".into(), secret));
            }
        }
        _ => match secret {
            Some(secret) if method != Some("none") => {
                let encode =
                    |s: &str| form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
                basic = Some(format!(
                    "Basic {}",
                    STANDARD.encode(format!("{}:{}", encode(&client_id), encode(&secret)))
                ));
            }
            _ => form.push(("client_id".into(), client_id)),
        },
    }
    let Some(endpoint) = metadata.get("token_endpoint").filter(|e| !e.is_null()) else {
        return Err(authorization(
            "Authorization server metadata is missing `token_endpoint`.",
        ));
    };
    let endpoint = params::to_s(endpoint);
    let body = form_urlencoded::Serializer::new(String::new())
        .extend_pairs(&form)
        .finish();
    let (status, answer) = match send(&endpoint, |agent| {
        let mut request = agent
            .post(&endpoint)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .header("Accept", "application/json");
        if let Some(basic) = &basic {
            request = request.header("Authorization", basic);
        }
        request.send(body.as_str())
    })? {
        Sent::Answer(status, answer) => (status, answer),
        Sent::Failed(how) => {
            return Err(authorization(format!(
                "Token request to {} failed: the request {how}.",
                redact_url(&endpoint)
            )));
        }
    };
    if !(200..300).contains(&status) {
        let mut message = format!("Token endpoint returned status {status}.");
        let mut invalid_grant = false;
        if let Ok(Value::Object(parsed)) = serde_json::from_slice::<Value>(&answer) {
            invalid_grant = parsed.get("error").and_then(Value::as_str) == Some("invalid_grant");
            let text = |key: &str, limit| {
                parsed
                    .get(key)
                    .and_then(Value::as_str)
                    .and_then(|s| bounded(s, limit))
            };
            let detail: Vec<String> = text("error", 128)
                .into_iter()
                .chain(text("error_description", 512))
                .collect();
            if !detail.is_empty() {
                message = format!("{message} {}", detail.join(": "));
            }
        }
        return Err(if invalid_grant {
            Error::InvalidGrant(message)
        } else {
            authorization(message)
        });
    }
    match serde_json::from_slice::<Value>(&answer) {
        Ok(Value::Object(tokens)) => with_access_token(tokens),
        Ok(other) => Err(authorization(format!(
            "Token endpoint response is not a JSON object (got {}).",
            ruby_class(&other)
        ))),
        Err(e) => Err(authorization(format!(
            "Failed to parse token endpoint response: {e}."
        ))),
    }
}

/// The tokens of a 2xx answer. Slack answers 200 with `ok: false` and an
/// error code, and GitHub 200 with an error code, which must not replace the
/// stored tokens.
fn with_access_token(tokens: Map<String, Value>) -> Result<Map<String, Value>, Error> {
    if tokens.get("ok") != Some(&Value::Bool(false))
        && tokens.get("access_token").is_some_and(params::present)
    {
        return Ok(tokens);
    }
    let code = tokens
        .get("error")
        .and_then(Value::as_str)
        .and_then(|error| bounded(error, 128));
    let message = match &code {
        Some(code) => format!("Token endpoint returned an error: {code}."),
        None => "Token endpoint response has no `access_token`.".to_string(),
    };
    Err(match code.as_deref() {
        Some(
            "invalid_grant"
            | "invalid_refresh_token"
            | "bad_refresh_token"
            | "token_expired"
            | "token_revoked",
        ) => Error::InvalidGrant(message),
        _ => authorization(message),
    })
}

/// How one request to the OAuth endpoints went.
enum Sent {
    Answer(u16, Vec<u8>),
    /// A network error, worded for the end of "GET <url> ...".
    Failed(&'static str),
}

/// One request through `OutboundUrl`'s guard: a refused URL ends the flow,
/// as `OutboundUrl::Refused` does, and a body over the limit is an
/// authorization error. The transport error itself is dropped unlogged.
fn send(
    url: &str,
    request: impl FnOnce(&ureq::Agent) -> Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Result<Sent, Error> {
    let agent = crate::outbound::agent(url, http_config(mcp::TIMEOUT, mcp::OPEN_TIMEOUT))
        .map_err(Error::Other)?;
    let mut response = match request(&agent) {
        Ok(response) => response,
        Err(ureq::Error::Timeout(_)) => return Ok(Sent::Failed("timed out")),
        Err(_) => return Ok(Sent::Failed("could not connect")),
    };
    let status = response.status().as_u16();
    match response
        .body_mut()
        .with_config()
        .limit(MAX_BODY)
        .read_to_vec()
    {
        Ok(body) => Ok(Sent::Answer(status, body)),
        Err(ureq::Error::BodyExceedsLimit(_)) => Err(authorization(format!(
            "Response body from the OAuth endpoint exceeds {MAX_BODY} bytes."
        ))),
        Err(ureq::Error::Timeout(_)) => Ok(Sent::Failed("timed out")),
        Err(_) => Ok(Sent::Failed("could not connect")),
    }
}

/// `validate_authorization_response_issuer!` for a callback (RFC 9207).
fn validate_response_issuer(metadata: &Value, iss: Option<&str>) -> Result<(), Error> {
    let expected = metadata.get("issuer").unwrap_or(&Value::Null);
    if let Some(iss) = iss {
        if iss == params::to_s(expected) {
            return Ok(());
        }
        return Err(authorization(format!(
            "Authorization response `iss` does not match the authorization server issuer \
             (expected {}, got {iss:?}) (RFC 9207); refusing to exchange the authorization code.",
            ruby_inspect(expected)
        )));
    }
    if metadata.get("authorization_response_iss_parameter_supported") == Some(&Value::Bool(true)) {
        return Err(authorization(
            "Authorization server advertises `authorization_response_iss_parameter_supported` but \
             the authorization response carried no `iss` parameter (RFC 9207 Section 2.4); \
             refusing to exchange the authorization code.",
        ));
    }
    Ok(())
}

/// `ensure_secure_endpoints!`: each endpoint the metadata names is https or
/// loopback, and inside a private network only when the MCP server is.
fn ensure_secure_endpoints(metadata: &Value, server_url: &str) -> Result<(), Error> {
    for key in [
        "authorization_endpoint",
        "token_endpoint",
        "registration_endpoint",
    ] {
        let Some(endpoint) = metadata
            .get(key)
            .filter(|e| !matches!(e, Value::Null | Value::Bool(false)))
        else {
            continue;
        };
        let label = format!("Authorization server {key}");
        let endpoint = params::to_s(endpoint);
        ensure_secure_url(&endpoint, &label)?;
        ensure_routable_destination(&endpoint, &label, server_url)?;
    }
    Ok(())
}

fn ensure_secure_url(url: &str, label: &str) -> Result<(), Error> {
    if secure_url(url) {
        return Ok(());
    }
    Err(authorization(format!(
        "{label} {url:?} is not over HTTPS; refusing to use it (MCP authorization Communication Security)."
    )))
}

fn ensure_routable_destination(url: &str, label: &str, server_url: &str) -> Result<(), Error> {
    if !private_network_url(url) || private_network_url(server_url) {
        return Ok(());
    }
    Err(authorization(format!(
        "{label} {:?} points into a private network range, which the MCP server at {:?} \
         is not on; refusing to contact it.",
        origin_and_path(url),
        origin_and_path(server_url)
    )))
}

fn private_network_url(url: &str) -> bool {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .is_some_and(|host| private_network_host(&host))
}

/// `Discovery.private_network_host?`.
fn private_network_host(host: &str) -> bool {
    use std::net::IpAddr;
    let host = host.to_ascii_lowercase();
    if host == "localhost" {
        return true;
    }
    let literal = host.trim_start_matches('[').trim_end_matches(']');
    let Ok(ip) = literal.parse::<IpAddr>() else {
        return numeric_ipv4_spelling(literal);
    };
    let ip = match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), IpAddr::V4),
        v4 => v4,
    };
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            a == 0
                || a == 10
                || (a == 100 && (64..128).contains(&b))
                || a == 127
                || (a == 169 && b == 254)
                || (a == 172 && (16..32).contains(&b))
                || (a == 192 && b == 168)
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            s[..6].iter().all(|&x| x == 0) || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

/// An IPv4 address in one of the spellings `inet_aton` takes.
fn numeric_ipv4_spelling(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    !parts.is_empty()
        && parts.len() <= 4
        && parts.iter().all(|part| {
            if let Some(hex) = part.strip_prefix("0x") {
                !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
            } else if let Some(octal) = part.strip_prefix('0') {
                octal.bytes().all(|b| (b'0'..=b'7').contains(&b))
            } else {
                !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())
            }
        })
}

fn loopback_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let literal = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost"
        || literal
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// `canonical_resource`: the server's canonical URL, or the metadata's
/// `resource` when it covers the server.
fn canonical_resource(server_url: &str, prm_resource: Option<&Value>) -> Result<String, Error> {
    let server = canonicalize(server_url, "MCP server URL")?;
    let Some(prm) = prm_resource.filter(|r| !matches!(r, Value::Null | Value::Bool(false))) else {
        return Ok(server);
    };
    let prm = canonicalize(&params::to_s(prm), "PRM `resource`")?;
    if resource_covers(&prm, &server) {
        return Ok(prm);
    }
    Err(authorization(format!(
        "Protected resource metadata `resource` does not match the MCP server URL \
         (server={server}, prm={prm})."
    )))
}

/// `Discovery.resource_covers?`: the same origin, a path that is the
/// server's or a parent of it, and the same query if it has one.
fn resource_covers(prm: &str, server: &str) -> bool {
    let (Ok(p), Ok(s)) = (url::Url::parse(prm), url::Url::parse(server)) else {
        return false;
    };
    if p.scheme() != s.scheme()
        || p.host_str() != s.host_str()
        || p.port_or_known_default() != s.port_or_known_default()
    {
        return false;
    }
    let (prm_path, server_path) = (path_or_empty(&p), path_or_empty(&s));
    let covers = server_path == prm_path || server_path.starts_with(&format!("{prm_path}/"));
    covers && (p.query().is_none() || p.query() == s.query())
}

/// `Discovery.canonicalize_url`: no fragment or user info, lower-case
/// scheme and host, no default port, no dot segments, no lone "/" path,
/// and a sorted query.
fn canonicalize(url: &str, label: &str) -> Result<String, Error> {
    let parsed = url::Url::parse(url)
        .map_err(|e| authorization(format!("{label} {url:?} is not a valid URI: {e}.")))?;
    let mut out = format!("{}:", parsed.scheme());
    if let Some(host) = parsed.host_str() {
        out.push_str("//");
        out.push_str(host);
        if let Some(port) = parsed.port() {
            out.push_str(&format!(":{port}"));
        }
    }
    out.push_str(path_or_empty(&parsed));
    if let Some(query) = parsed.query().and_then(normalize_query) {
        out.push('?');
        out.push_str(&query);
    }
    Ok(out)
}

/// `normalize_query`: each plain name once, with its last value, then the
/// `[]` names in order, all sorted by name.
fn normalize_query(query: &str) -> Option<String> {
    let mut scalars: Vec<(String, Option<String>)> = Vec::new();
    let mut arrays: Vec<(String, Option<String>)> = Vec::new();
    for segment in query.split('&').filter(|s| !s.is_empty()) {
        let (name, value) = match segment.split_once('=') {
            Some((name, value)) => (decode_component(name), Some(decode_component(value))),
            None => (decode_component(segment), None),
        };
        if name.is_empty() {
            continue;
        }
        if name.ends_with("[]") {
            arrays.push((name, value));
        } else if let Some(entry) = scalars.iter_mut().find(|(n, _)| *n == name) {
            entry.1 = value;
        } else {
            scalars.push((name, value));
        }
    }
    let mut combined: Vec<(String, Option<String>)> = scalars.into_iter().chain(arrays).collect();
    if combined.is_empty() {
        return None;
    }
    combined.sort_by(|a, b| a.0.cmp(&b.0));
    let encode = |s: &str| form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
    Some(
        combined
            .iter()
            .map(|(name, value)| match value {
                Some(value) => format!("{}={}", encode(name), encode(value)),
                None => encode(name),
            })
            .collect::<Vec<_>>()
            .join("&"),
    )
}

/// `URI.decode_www_form_component`.
fn decode_component(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len()
                && bytes[i + 1].is_ascii_hexdigit()
                && bytes[i + 2].is_ascii_hexdigit() =>
            {
                let digit = |b: u8| (b as char).to_digit(16).unwrap_or(0) as u8;
                out.push(digit(bytes[i + 1]) * 16 + digit(bytes[i + 2]));
                i += 2;
            }
            byte => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_url(url: &str) -> Result<url::Url, Error> {
    url::Url::parse(url).map_err(|e| Error::Other(format!("bad URI(is not URI?): {url:?} ({e})")))
}

/// The URL's path, "" for "/".
fn path_or_empty(url: &url::Url) -> &str {
    match url.path() {
        "/" => "",
        path => path,
    }
}

/// `scheme://host[:port]`, the port only when it is not the default.
fn base_of(url: &url::Url) -> String {
    let host = url.host_str().unwrap_or("");
    match url.port() {
        Some(port) => format!("{}://{host}:{port}", url.scheme()),
        None => format!("{}://{host}", url.scheme()),
    }
}

/// `reported_url`: the URL without query, fragment or user info, cut to
/// 2048 characters.
fn reported_url(url: &str) -> String {
    bounded(&redact_url(url), 2048).unwrap_or_default()
}

/// `Discovery.redact_url`.
fn redact_url(url: &str) -> String {
    let url = &url[..url.find(['?', '#']).unwrap_or(url.len())];
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
            let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
            format!("{scheme}://{host}{path}")
        }
        None => url.to_string(),
    }
}

/// `Discovery.canonicalize_origin_and_path`, close enough for a message.
fn origin_and_path(url: &str) -> String {
    canonicalize(&redact_url(url), "")
        .map(|c| c.split('?').next().unwrap_or("").to_string())
        .unwrap_or_else(|_| url.to_string())
}

/// `bounded_diagnostic`: printable ASCII without quotes or backslashes,
/// trimmed, and cut to `limit` characters.
fn bounded(value: &str, limit: usize) -> Option<String> {
    let clean: String = value
        .chars()
        .map(|c| match c {
            '\x20'..='\x21' | '\x23'..='\x5b' | '\x5d'..='\x7e' => c,
            _ => ' ',
        })
        .collect();
    let clean = clean.trim();
    if clean.is_empty() {
        return None;
    }
    if clean.len() > limit {
        return Some(format!("{}...", &clean[..limit - 3]));
    }
    Some(clean.to_string())
}

/// The Ruby class `JSON.parse` gives a value, for messages.
fn ruby_class(value: &Value) -> &'static str {
    match value {
        Value::Null => "NilClass",
        Value::Bool(true) => "TrueClass",
        Value::Bool(false) => "FalseClass",
        Value::Number(n) if n.is_f64() => "Float",
        Value::Number(_) => "Integer",
        Value::String(_) => "String",
        Value::Array(_) => "Array",
        Value::Object(_) => "Hash",
    }
}

/// `inspect` of a scalar from JSON, for messages.
fn ruby_inspect(value: &Value) -> String {
    match value {
        Value::Null => "nil".into(),
        Value::String(s) => format!("{s:?}"),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalizes_as_the_gem_does() {
        let c = |url| canonicalize(url, "").ok().unwrap();
        assert_eq!(
            c("HTTPS://User:pw@Example.COM:443/a/./b/../c?z=1&a=2&a=3#f"),
            "https://example.com/a/c?a=3&z=1"
        );
        assert_eq!(c("http://127.0.0.1:3960/"), "http://127.0.0.1:3960");
        assert_eq!(
            c("http://h/x?b[]=2&a=1&b[]=1"),
            "http://h/x?a=1&b%5B%5D=2&b%5B%5D=1"
        );
    }

    #[test]
    fn a_resource_covers_its_own_path_and_below() {
        assert!(resource_covers("https://h/mcp", "https://h/mcp/v1"));
        assert!(resource_covers("https://h", "https://h/mcp"));
        assert!(!resource_covers("https://h/mc", "https://h/mcp"));
        assert!(!resource_covers("https://h/mcp?a=1", "https://h/mcp"));
        assert!(!resource_covers("https://h:8443/mcp", "https://h/mcp"));
    }

    #[test]
    fn private_hosts_follow_the_gem_ranges() {
        for host in [
            "localhost",
            "10.1.2.3",
            "100.64.0.1",
            "[::1]",
            "[fd00::1]",
            "[::ffff:192.168.0.1]",
            "0x7f.1",
            "017700000001",
        ] {
            assert!(private_network_host(host), "{host}");
        }
        for host in ["example.com", "8.8.8.8", "[2001:db8::1]", "100.128.0.1"] {
            assert!(!private_network_host(host), "{host}");
        }
    }
}
