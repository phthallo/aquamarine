//! `/integrations` outside the API: the browser half of provider OAuth
//! (`Integrations::StartsController`, `CallbacksController`) and the
//! providers' webhook deliveries (`Integrations::InboundController` and its
//! subclasses).
//!
//! The OAuth routes recognise a plain bearer token, else the browser
//! session cookie (`auth::browser_session`). Rails keeps the pending attempt in its session cookie; here the cookie
//! holds a random handle and the attempt stays in memory, so a restart
//! drops attempts in flight.
//!
//! Deliveries are stored as `inbound_events` rows and queued for
//! `Integrations::ProcessInboundEventJob` in the same transaction.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{FromRequest, Path, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hmac::{Hmac, Mac};
use serde_json::{Map, Value, json};
use sha2::Sha256;
use sqlx::Row;
use uuid::Uuid;

use super::connections::{self, credentials};
use crate::auth;
use crate::browser::{Browser, cookie, redirect};
use crate::params::{self, Params};
use crate::queue::{self, Job};
use crate::{ApiError, AppState, jobs, time};

pub mod oauth;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/integrations/mcp/start", get(super::ai::oauth::start))
        .route(
            "/integrations/mcp/callback",
            get(super::ai::oauth::callback),
        )
        .route("/integrations/{provider}/start", get(start))
        .route("/integrations/{provider}/callback", get(callback))
        .route("/integrations/slack/events", post(slack_event))
        .route("/integrations/slack/commands", post(slack_command))
        .route(
            "/integrations/google_calendar/notifications",
            post(google_notification),
        )
        .route("/integrations/todoist/webhooks", post(todoist_webhook))
}

/// A browser OAuth attempt between its start and its callback
/// (`session[:oauth]`). No `Debug`: it holds the state and the PKCE
/// verifier.
struct Pending {
    provider: String,
    state: String,
    account_id: Uuid,
    user_id: Uuid,
    verifier: String,
    /// The web app started it, so the callback lands on its settings.
    web: bool,
    started: Instant,
}

const COOKIE: &str = "aquamarine_oauth";
const PENDING_LIFETIME: Duration = Duration::from_secs(3600);

fn pending() -> &'static Mutex<HashMap<String, Pending>> {
    static PENDING: std::sync::OnceLock<Mutex<HashMap<String, Pending>>> =
        std::sync::OnceLock::new();
    PENDING.get_or_init(Mutex::default)
}

/// Keeps `attempt` for the browser and answers the handle its cookie
/// carries.
fn hold(attempt: Pending) -> String {
    let handle = auth::random_urlsafe(32);
    let mut pending = pending().lock().unwrap_or_else(|e| e.into_inner());
    pending.retain(|_, p| p.started.elapsed() < PENDING_LIFETIME);
    pending.insert(handle.clone(), attempt);
    handle
}

/// `session.delete(:oauth)`: the attempt this browser started, once.
fn take(parts: &Parts) -> Option<Pending> {
    let handle = cookie(&parts.headers, COOKIE)?;
    let mut pending = pending().lock().unwrap_or_else(|e| e.into_inner());
    pending
        .remove(&handle)
        .filter(|p| p.started.elapsed() < PENDING_LIFETIME)
}

fn set_cookie(value: &str, max_age: Option<u64>) -> String {
    let secure = if crate::site::origin().starts_with("https:") {
        "; Secure"
    } else {
        ""
    };
    let age = max_age.map_or(String::new(), |s| format!("; Max-Age={s}"));
    format!("{COOKIE}={value}; Path=/integrations; HttpOnly; SameSite=Lax{age}{secure}")
}

/// The last value of `key` in the query string, as `params[key]` reads it.
fn query(parts: &Parts, key: &str) -> Option<String> {
    form_urlencoded::parse(parts.uri.query().unwrap_or("").as_bytes())
        .filter(|(k, _)| k == key)
        .last()
        .map(|(_, v)| v.into_owned())
}

/// The signed-in user, or what `Authentication` and `require_profile` answer
/// instead: 401 for a bearer token or a JSON request, else a redirect to
/// sign in or to set up the profile.
async fn browser_user(parts: &Parts, state: &AppState) -> Result<Result<Uuid, Response>, ApiError> {
    auth::refuse_token_in_query(parts)?;
    match auth::resume_browser(parts, state).await? {
        Some(Some(user)) => Ok(Ok(user.id)),
        Some(None) => Ok(Err(redirect("/profile/new"))),
        None => {
            let bearer = parts
                .headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .is_some_and(|t| !t.is_empty());
            let json = parts
                .headers
                .get(header::ACCEPT)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(',').next())
                .is_some_and(|first| {
                    first.split(';').next().map(str::trim) == Some("application/json")
                });
            if bearer || json {
                Ok(Err(ApiError::unauthenticated().into_response()))
            } else {
                Ok(Err(redirect("/session/new")))
            }
        }
    }
}

pub(crate) async fn member(state: &AppState, user: Uuid, account: Uuid) -> Result<bool, ApiError> {
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT a.id FROM accounts a JOIN memberships m ON m.account_id = a.id \
         WHERE m.user_id = $1 AND a.id = $2",
    )
    .bind(user)
    .bind(account)
    .fetch_optional(&state.pool)
    .await?;
    Ok(found.is_some())
}

pub(crate) fn app_path(account: Uuid) -> String {
    format!("/{account}/app")
}

/// `account_app_route_path(account, path:)`: a screen of the web app.
pub(crate) fn web_app_path(account: Uuid, path: &str) -> String {
    format!("/{account}/app/{path}")
}

/// `GET /integrations/:provider/start?token=`: checks the token a client
/// got from `POST /settings/connections` and sends the browser to the
/// provider.
async fn start(
    State(state): State<AppState>,
    Path(provider): Path<String>,
    request: Request,
) -> Result<Response, ApiError> {
    let (parts, _) = request.into_parts();
    let user = match browser_user(&parts, &state).await? {
        Ok(user) => user,
        Err(response) => return Ok(response),
    };
    let token = connections::read_start_token(&query(&parts, "token").unwrap_or_default());
    let account = match &token {
        Some(t) if member(&state, user, t.account_id).await? => Some(t.account_id),
        _ => None,
    };
    let known = connections::provider(&provider);
    let (Some(token), Some(account), Some(known)) = (token, account, known) else {
        return Ok(redirect("/accounts"));
    };
    if token.provider != provider || token.user_id != user {
        return Ok(redirect("/accounts"));
    }
    let Some(credentials) = credentials(known.key) else {
        return Ok(redirect(&app_path(account)));
    };
    let attempt = Pending {
        provider: known.key.into(),
        state: auth::random_hex(16),
        account_id: account,
        user_id: user,
        verifier: auth::random_urlsafe(48),
        web: token.web,
        started: Instant::now(),
    };
    let url = oauth::authorize_url(known.key, &credentials, &attempt.state, &attempt.verifier);
    let handle = hold(attempt);
    let mut response = redirect(&url);
    if let Ok(value) = HeaderValue::from_str(&set_cookie(&handle, None)) {
        response.headers_mut().insert(header::SET_COOKIE, value);
    }
    Ok(response)
}

/// `GET /integrations/:provider/callback`: the provider sends the browser
/// back with a code, which is exchanged for the tokens.
async fn callback(
    State(state): State<AppState>,
    Path(provider): Path<String>,
    mut b: Browser,
    request: Request,
) -> Result<Response, ApiError> {
    let (parts, _) = request.into_parts();
    let user = match browser_user(&parts, &state).await? {
        Ok(user) => user,
        Err(response) => return Ok(response),
    };
    let attempt = take(&parts);
    let response = finish(&state, &parts, &mut b, &provider, user, attempt).await;
    let mut response = b.finish(response);
    if let Ok(value) = HeaderValue::from_str(&set_cookie("", Some(0))) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
    Ok(response)
}

async fn finish(
    state: &AppState,
    parts: &Parts,
    b: &mut Browser,
    provider: &str,
    user: Uuid,
    attempt: Option<Pending>,
) -> Result<Response, ApiError> {
    const MISMATCH: &str = "The connection attempt did not match. Try again.";
    let sent_state = query(parts, "state").unwrap_or_default();
    let attempt = match attempt {
        Some(a) if member(state, user, a.account_id).await? => a,
        _ => {
            b.flash("alert", MISMATCH);
            return Ok(redirect("/accounts"));
        }
    };
    let matches = attempt.provider == provider
        && attempt.user_id == user
        && !attempt.state.is_empty()
        && auth::constant_time_eq(attempt.state.as_bytes(), sent_state.as_bytes());
    if !matches {
        b.flash("alert", MISMATCH);
        return Ok(redirect("/accounts"));
    }
    let app = if attempt.web {
        web_app_path(attempt.account_id, "settings/integrations")
    } else {
        app_path(attempt.account_id)
    };
    let name = connections::provider(provider).map_or(provider, |p| p.name);
    if query(parts, "error").is_some_and(|e| !params::blank(&e)) {
        b.flash("alert", &format!("{name} declined the connection."));
        return Ok(redirect(&app));
    }
    let code = query(parts, "code").unwrap_or_default();
    match oauth::complete(
        &state.pool,
        provider,
        attempt.account_id,
        code,
        attempt.verifier,
    )
    .await
    {
        Ok(connection) => {
            let job = Job::new(jobs::SYNC, json!({ "connection_id": connection }));
            if let Err(error) = queue::enqueue_now(&state.pool, job).await {
                tracing::error!(%error, provider, "enqueueing the first sync");
            }
            b.flash("notice", &format!("{name} connected."));
        }
        Err(failure) => {
            failure.log(provider);
            let message = if matches!(failure, oauth::Failure::NotConfigured) {
                format!("{name} is not configured on this server.")
            } else {
                format!("{name} could not be connected. Try again.")
            };
            b.flash("alert", &message);
        }
    }
    Ok(redirect(&app))
}

/// `InboundEvent.receive!`: stored once per provider and delivery id and
/// queued for `Integrations::ProcessInboundEventJob`; a repeated delivery
/// is dropped.
async fn receive(
    state: &AppState,
    provider: &str,
    payload: &Value,
    external_id: Option<String>,
) -> Result<(), ApiError> {
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    let stored: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO inbound_events (provider, payload, external_id, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $4) \
         ON CONFLICT (provider, external_id) WHERE external_id IS NOT NULL DO NOTHING \
         RETURNING id",
    )
    .bind(provider)
    .bind(payload)
    .bind(external_id)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(id) = stored {
        let job = Job::new(jobs::PROCESS_INBOUND, json!({ "inbound_event_id": id }));
        queue::enqueue(&mut tx, job).await?;
    }
    tx.commit().await?;
    Ok(())
}

fn header_text<'h>(headers: &'h HeaderMap, name: &str) -> &'h [u8] {
    headers.get(name).map_or(&[], HeaderValue::as_bytes)
}

fn header_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .map(|v| String::from_utf8_lossy(v.as_bytes()).into_owned())
}

fn hmac_sha256(secret: &str, parts: &[&[u8]]) -> [u8; 32] {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes()).expect("any key length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().into()
}

/// Ruby's `String#to_i`: leading blanks, a sign and digits; anything
/// else reads as 0.
fn ruby_to_i(text: &str) -> i128 {
    let text = text.trim_start();
    let (negative, digits) = match text.as_bytes().first() {
        Some(b'-') => (true, &text[1..]),
        Some(b'+') => (false, &text[1..]),
        _ => (false, text),
    };
    let value = digits
        .bytes()
        .take_while(u8::is_ascii_digit)
        .fold(0i128, |n, d| {
            n.saturating_mul(10).saturating_add(i128::from(d - b'0'))
        });
    if negative { -value } else { value }
}

/// `SlackEventsController#verify_signature`: the signing secret's
/// HMAC-SHA256 of `v0:<timestamp>:<body>`, sent within five minutes.
fn slack_signed(headers: &HeaderMap, body: &[u8]) -> bool {
    let Some(secret) = credentials("slack").and_then(|c| c.signing_secret) else {
        return false;
    };
    let timestamp = String::from_utf8_lossy(header_text(headers, "x-slack-request-timestamp"));
    if params::blank(&timestamp)
        || (i128::from(chrono::Utc::now().timestamp()) - ruby_to_i(&timestamp)).abs() > 300
    {
        return false;
    }
    let digest = hmac_sha256(&secret, &[b"v0:", timestamp.as_bytes(), b":", body]);
    let expected = format!("v0={}", hex(&digest));
    auth::constant_time_eq(
        expected.as_bytes(),
        header_text(headers, "x-slack-signature"),
    )
}

/// `TodoistWebhooksController#verify_signature`: the base64 HMAC-SHA256 of
/// the body under the client secret.
fn todoist_signed(headers: &HeaderMap, body: &[u8]) -> bool {
    let Some(credentials) = credentials("todoist") else {
        return false;
    };
    let expected = STANDARD.encode(hmac_sha256(&credentials.client_secret, &[body]));
    auth::constant_time_eq(
        expected.as_bytes(),
        header_text(headers, "x-todoist-hmac-sha256"),
    )
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `POST /integrations/slack/events`: Slack's URL check, else an event.
/// A JSON body that is not an object answers 400; Rails answers 500 for an
/// array and stores other values.
async fn slack_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    if !slack_signed(&headers, &body) {
        return Ok(StatusCode::UNAUTHORIZED.into_response());
    }
    let Ok(Value::Object(payload)) = serde_json::from_slice::<Value>(&body) else {
        return Ok(StatusCode::BAD_REQUEST.into_response());
    };
    if payload.get("type") == Some(&json!("url_verification")) {
        let challenge = payload
            .get("challenge")
            .map(params::to_s)
            .unwrap_or_default();
        return Ok((
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            challenge,
        )
            .into_response());
    }
    let external_id = payload.get("event_id").and_then(params::string);
    receive(&state, "slack", &Value::Object(payload), external_id).await?;
    Ok(StatusCode::OK.into_response())
}

const COMMAND_KEYS: &[&str] = &[
    "team_id",
    "user_id",
    "text",
    "channel_id",
    "response_url",
    "trigger_id",
];

/// `POST /integrations/slack/commands`: a slash command, answered at once
/// and stored for the job.
async fn slack_command(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let (parts, body) = request.into_parts();
    let body = axum::body::to_bytes(body, 2 * 1024 * 1024)
        .await
        .map_err(|_| params::bad_request())?;
    if !slack_signed(&parts.headers, &body) {
        return Ok(StatusCode::UNAUTHORIZED.into_response());
    }
    let params = Params::from_request(Request::from_parts(parts, Body::from(body)), &state).await?;
    let command: Map<String, Value> = COMMAND_KEYS
        .iter()
        .filter_map(|key| params.get(key).map(|v| (key.to_string(), v.clone())))
        .collect();
    let external_id = params.get("trigger_id").and_then(params::string);
    let payload = json!({ "type": "slash_command", "command": command });
    receive(&state, "slack", &payload, external_id).await?;
    Ok(axum::Json(json!({
        "response_type": "ephemeral",
        "text": "Added to your Aquamarine inbox."
    }))
    .into_response())
}

/// `POST /integrations/google_calendar/notifications`. Google signs
/// nothing: the channel id and token must match a stored connection.
async fn google_notification(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let channel = String::from_utf8_lossy(header_text(&headers, "x-goog-channel-id")).into_owned();
    let token = header_text(&headers, "x-goog-channel-token");
    let stored: Option<Value> = sqlx::query(
        "SELECT settings FROM connections WHERE provider = 'google_calendar' \
         AND settings->>'channel_id' = $1 ORDER BY id LIMIT 1",
    )
    .bind(&channel)
    .fetch_optional(&state.pool)
    .await?
    .map(|row| row.try_get("settings"))
    .transpose()?;
    let verified = stored.is_some_and(|settings| {
        let expected = settings
            .get("channel_token")
            .map(params::to_s)
            .unwrap_or_default();
        auth::constant_time_eq(expected.as_bytes(), token)
    });
    if !verified {
        return Ok(StatusCode::UNAUTHORIZED.into_response());
    }
    let resource_state = header_value(&headers, "x-goog-resource-state");
    if resource_state.as_deref() == Some("sync") {
        return Ok(StatusCode::OK.into_response());
    }
    let message = header_value(&headers, "x-goog-message-number").unwrap_or_default();
    let payload = json!({
        "channel_id": header_value(&headers, "x-goog-channel-id"),
        "resource_id": header_value(&headers, "x-goog-resource-id"),
        "state": resource_state,
    });
    receive(
        &state,
        "google_calendar",
        &payload,
        Some(format!("{channel}:{message}")),
    )
    .await?;
    Ok(StatusCode::OK.into_response())
}

/// `POST /integrations/todoist/webhooks`: any JSON value is stored, as
/// Rails stores it.
async fn todoist_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    if !todoist_signed(&headers, &body) {
        return Ok(StatusCode::UNAUTHORIZED.into_response());
    }
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        return Ok(StatusCode::BAD_REQUEST.into_response());
    };
    let delivery = header_value(&headers, "x-todoist-delivery-id").filter(|d| !params::blank(d));
    receive(&state, "todoist", &payload, delivery).await?;
    Ok(StatusCode::OK.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    // The contract suite keeps Todoist unconfigured, since deleting a
    // configured Todoist connection calls Todoist; this is the only proof of
    // the signed path.
    #[test]
    fn todoist_deliveries_need_the_base64_hmac_of_the_body() {
        // SAFETY: no other test in this binary reads these variables.
        unsafe {
            std::env::set_var("AQUAMARINE_TODOIST_CLIENT_ID", "contract-todoist-id");
            std::env::set_var(
                "AQUAMARINE_TODOIST_CLIENT_SECRET",
                "contract-todoist-secret",
            );
        }
        let body = br#"{"event_name":"item:added","user_id":"7"}"#;
        let signed = |signature: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(
                "x-todoist-hmac-sha256",
                HeaderValue::from_str(signature).unwrap(),
            );
            todoist_signed(&headers, body)
        };
        // `openssl dgst -sha256 -hmac contract-todoist-secret -binary | base64`
        assert!(signed("qNPEfe0s0HgsO5YRv4mY3tJI50hiq/OKgAhoJfxeVJA="));
        assert!(!signed("qNPEfe0s0HgsO5YRv4mY3tJI50hiq/OKgAhoJfxeVJB="));
        assert!(!signed(""));
    }
}
