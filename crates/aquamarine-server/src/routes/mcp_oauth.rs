//! OAuth 2.1 sign-in for `/mcp`, for clients that cannot send a token
//! header, such as claude.ai's connectors: protected-resource and
//! authorization-server metadata, dynamic client registration (RFC 7591),
//! a consent page and the code exchange with S256 PKCE.
//!
//! The access token is a plain device token bound to one workspace, so it
//! is listed and signed out in Settings, Account. It has no end date, only
//! `sessions.idle_days`, so there is no refresh grant.
//!
//! A client id is the signed registration itself, so nothing is stored per
//! client and registrations survive a deploy. Codes stay in memory for ten
//! minutes; a restart drops codes in flight, and the client starts over.
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Bytes;
use axum::extract::{RawQuery, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::access::{AREAS, Access, Area, Level};
use crate::browser::{Browser, esc, html, redirect};
use crate::params::Params;
use crate::verifier::Verifier;
use crate::{ApiError, AppState, auth, site, time, token};

/// The main levels the consent page offers. A token made here has the scopes
/// of the level and its exceptions (`access.rs`).
const LEVELS: &[(Level, &str)] = &[
    (Level::Read, "Read"),
    (Level::Suggest, "Suggest"),
    (Level::Change, "Change"),
];
/// Also turns on Share context for the token, so `context_now` answers.
const CONTEXT_SCOPE: &str = "read:workspace";
const CLIENT_PURPOSE: &str = "mcp_oauth_client";
/// A client id carries no real expiry; the verifier needs one.
const CLIENT_LIFETIME: Duration = Duration::from_secs(50 * 365 * 24 * 3600);
const CODE_LIFETIME: Duration = Duration::from_secs(600);
const TOKEN_LENGTH: usize = 36;
const MAX_REDIRECT_URIS: usize = 10;
const MAX_URI_LENGTH: usize = 2000;
const DEFAULT_NAME: &str = "MCP client";

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/.well-known/oauth-protected-resource",
            get(resource_metadata),
        )
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(resource_metadata),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(server_metadata),
        )
        .route("/oauth/register", post(register))
        .route("/oauth/authorize", get(authorize).post(decide))
        .route("/oauth/token", post(exchange))
}

fn resource_metadata_url(base: &str) -> String {
    format!("{base}/.well-known/oauth-protected-resource/mcp")
}

/// A `/mcp` refusal. A 401 also names the resource metadata, which is how
/// an OAuth client finds where to sign in.
pub(crate) fn challenge(headers: &HeaderMap, error: ApiError) -> Response {
    let unauthenticated = error.status() == StatusCode::UNAUTHORIZED;
    let mut response = error.into_response();
    if unauthenticated {
        let base = site::request_origin(headers);
        let value = format!(
            "Bearer resource_metadata=\"{}\"",
            resource_metadata_url(&base)
        );
        if let Ok(value) = HeaderValue::from_str(&value) {
            response
                .headers_mut()
                .insert(header::WWW_AUTHENTICATE, value);
        }
    }
    response
}

/// The areas a client may be given here.
fn offered() -> impl Iterator<Item = &'static Area> {
    AREAS
        .iter()
        .filter(|area| !matches!(area.key, "browser" | "workspace" | "settings"))
}

fn scopes_supported() -> Vec<String> {
    let mut scopes: Vec<String> = Vec::new();
    for level in [Level::Read, Level::Suggest, Level::Change] {
        let areas = offered()
            .filter(|area| area.levels().contains(&level))
            .map(|area| (area.key.to_string(), level))
            .collect();
        let all = Access {
            level: Level::None,
            areas,
        };
        for scope in all.scopes(&[], false).unwrap_or_default() {
            if !scopes.contains(&scope) {
                scopes.push(scope);
            }
        }
    }
    scopes.push(CONTEXT_SCOPE.into());
    scopes
}

/// The access chosen on the consent page. A form without a level gets the
/// one the page selects first.
fn chosen(params: &Params) -> Access {
    let level = Level::parse(&params.text("level"))
        .filter(|level| LEVELS.iter().any(|(offered, _)| offered == level))
        .unwrap_or(Level::Suggest);
    let areas = offered()
        .filter_map(|area| {
            let sent = Level::parse(&params.text(&format!("area_{}", area.key)))?;
            Some((area.key.to_string(), sent))
        })
        .collect();
    Access { level, areas }
}

/// RFC 9728 protected-resource metadata for `/mcp`.
async fn resource_metadata(headers: HeaderMap) -> Response {
    let base = site::request_origin(&headers);
    axum::Json(json!({
        "resource": format!("{base}/mcp"),
        "authorization_servers": [base],
        "scopes_supported": scopes_supported(),
        "bearer_methods_supported": ["header"],
        "resource_name": "Aquamarine",
    }))
    .into_response()
}

/// RFC 8414 authorization-server metadata. Only what is built here is
/// listed: public clients, codes with S256, no refresh tokens.
async fn server_metadata(headers: HeaderMap) -> Response {
    let base = site::request_origin(&headers);
    axum::Json(json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/oauth/authorize"),
        "token_endpoint": format!("{base}/oauth/token"),
        "registration_endpoint": format!("{base}/oauth/register"),
        "scopes_supported": scopes_supported(),
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code"],
        "token_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "authorization_response_iss_parameter_supported": true,
    }))
    .into_response()
}

/// An RFC 6749 error answer, never cached.
fn oauth_error(status: StatusCode, code: &str, description: &str) -> Response {
    tracing::warn!(code, description, "MCP OAuth request refused");
    no_store(
        status,
        json!({ "error": code, "error_description": description }),
    )
}

fn no_store(status: StatusCode, body: Value) -> Response {
    (
        status,
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::PRAGMA, "no-cache"),
        ],
        axum::Json(body),
    )
        .into_response()
}

fn verifier() -> &'static Verifier {
    static VERIFIER: OnceLock<Verifier> = OnceLock::new();
    VERIFIER.get_or_init(|| Verifier::new(CLIENT_PURPOSE))
}

/// A registered client, as its id carries it.
#[derive(Debug, PartialEq)]
struct Client {
    name: String,
    redirect_uris: Vec<String>,
}

impl Client {
    fn id(&self) -> String {
        let signed = verifier().generate(
            json!({ "n": self.name, "r": self.redirect_uris }),
            CLIENT_LIFETIME,
        );
        URL_SAFE_NO_PAD.encode(signed)
    }

    fn from_id(id: &str) -> Option<Self> {
        let signed = String::from_utf8(URL_SAFE_NO_PAD.decode(id).ok()?).ok()?;
        let data = verifier().verified(&signed)?;
        // Cleaned again: a client id signed before names were checked
        // carries its name as sent.
        let name =
            client_name(Some(data.get("n")?.as_str()?)).unwrap_or_else(|_| DEFAULT_NAME.into());
        Some(Self {
            name,
            redirect_uris: data
                .get("r")?
                .as_array()?
                .iter()
                .map(|uri| uri.as_str().map(str::to_string))
                .collect::<Option<_>>()?,
        })
    }

    /// Whether `uri` is one of the registered redirects. A loopback
    /// redirect matches on any port (RFC 8252 7.3), since a native client
    /// such as Claude Code listens on a port it picks at sign-in.
    fn redirects_to(&self, uri: &str) -> bool {
        self.redirect_uris
            .iter()
            .any(|registered| redirect_matches(registered, uri))
    }
}

fn loopback(url: &url::Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

fn redirect_matches(registered: &str, given: &str) -> bool {
    if registered == given {
        return true;
    }
    let (Ok(registered), Ok(given)) = (url::Url::parse(registered), url::Url::parse(given)) else {
        return false;
    };
    registered.scheme() == "http"
        && given.scheme() == "http"
        && loopback(&registered)
        && registered.host_str() == given.host_str()
        && registered.path() == given.path()
        && registered.query() == given.query()
}

/// A redirect a client may register: https, or http to this machine for a
/// native client. No fragment, as RFC 6749 3.1.2 requires.
fn allowed_redirect(uri: &str) -> bool {
    if uri.len() > MAX_URI_LENGTH {
        return false;
    }
    let Ok(url) = url::Url::parse(uri) else {
        return false;
    };
    url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match url.scheme() {
            "https" => url.host_str().is_some(),
            "http" => loopback(&url),
            _ => false,
        }
}

/// The name the token is listed under in Settings, Account. The web app's
/// own token is recognised by its name, so a client cannot take it. A
/// client that sends no name, or a blank one, gets the default.
fn client_name(raw: Option<&str>) -> Result<String, &'static str> {
    let Some(raw) = raw.filter(|name| !name.trim().is_empty()) else {
        return Ok(DEFAULT_NAME.into());
    };
    let name = auth::token_name(raw)?;
    if name.eq_ignore_ascii_case(auth::WEB_APP_NAME) {
        Ok(DEFAULT_NAME.into())
    } else {
        Ok(name)
    }
}

/// `POST /oauth/register` (RFC 7591).
async fn register(body: Bytes) -> Response {
    let invalid =
        |code: &str, description: &str| oauth_error(StatusCode::BAD_REQUEST, code, description);
    let Ok(Value::Object(metadata)) = serde_json::from_slice::<Value>(&body) else {
        return invalid("invalid_client_metadata", "the body must be a JSON object");
    };
    let uris: Option<Vec<String>> = metadata
        .get("redirect_uris")
        .and_then(Value::as_array)
        .and_then(|uris| {
            uris.iter()
                .map(|uri| uri.as_str().map(str::to_string))
                .collect()
        });
    let uris = match uris {
        Some(uris) if !uris.is_empty() && uris.len() <= MAX_REDIRECT_URIS => uris,
        _ => {
            return invalid(
                "invalid_redirect_uri",
                "redirect_uris must list 1 to 10 URLs",
            );
        }
    };
    if let Some(bad) = uris.iter().find(|uri| !allowed_redirect(uri)) {
        return invalid(
            "invalid_redirect_uri",
            &format!("{bad} must be https, or http to localhost"),
        );
    }
    let method = metadata
        .get("token_endpoint_auth_method")
        .and_then(Value::as_str)
        .unwrap_or("none");
    if method != "none" {
        return invalid(
            "invalid_client_metadata",
            "only public clients (token_endpoint_auth_method none) are supported",
        );
    }
    let grants_ok = metadata
        .get("grant_types")
        .and_then(Value::as_array)
        .is_none_or(|grants| grants.iter().any(|g| g == "authorization_code"));
    if !grants_ok {
        return invalid(
            "invalid_client_metadata",
            "grant_types must include authorization_code",
        );
    }
    let name = match client_name(metadata.get("client_name").and_then(Value::as_str)) {
        Ok(name) => name,
        Err(refusal) => return invalid("invalid_client_metadata", refusal),
    };
    let client = Client {
        name,
        redirect_uris: uris,
    };
    no_store(
        StatusCode::CREATED,
        json!({
            "client_id": client.id(),
            "client_id_issued_at": chrono::Utc::now().timestamp(),
            "client_name": client.name,
            "redirect_uris": client.redirect_uris,
            "grant_types": ["authorization_code"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        }),
    )
}

/// A code between consent and exchange. No `Debug`: it binds a sign-in.
struct Grant {
    client_id: String,
    redirect_uri: String,
    challenge: String,
    identity_id: Uuid,
    account_id: Uuid,
    scopes: Vec<String>,
    name: String,
    /// The client that approved this, when it was not the person.
    client: Option<String>,
    user_agent: Option<String>,
    ip: Option<String>,
    issued: Instant,
}

/// Codes by their SHA-256, so a dump of the map holds no usable code.
fn grants() -> &'static Mutex<HashMap<String, Grant>> {
    static GRANTS: OnceLock<Mutex<HashMap<String, Grant>>> = OnceLock::new();
    GRANTS.get_or_init(Mutex::default)
}

fn issue(grant: Grant) -> String {
    let code = auth::random_urlsafe(32);
    let mut grants = grants().lock().unwrap_or_else(|e| e.into_inner());
    grants.retain(|_, g| g.issued.elapsed() < CODE_LIFETIME);
    grants.insert(auth::token_digest(&code), grant);
    code
}

/// The grant for `code`, once: a code is gone after its first use, even
/// when the exchange then fails.
fn redeem(code: &str) -> Option<Grant> {
    let mut grants = grants().lock().unwrap_or_else(|e| e.into_inner());
    grants
        .remove(&auth::token_digest(code))
        .filter(|g| g.issued.elapsed() < CODE_LIFETIME)
}

/// The authorization request, as both the consent page and its form carry
/// it.
struct Request {
    client: Client,
    client_id: String,
    redirect_uri: String,
    state: Option<String>,
    challenge: String,
}

enum Refusal {
    /// The client or redirect is unknown: answered here, never redirected.
    Page(&'static str),
    /// Sent back to the client's redirect.
    Redirect(String, &'static str, &'static str),
}

fn read_request(get: impl Fn(&str) -> Option<String>) -> Result<Request, Refusal> {
    const BAD_LINK: &str =
        "This sign-in link is not valid. Start again from the app you are connecting.";
    let client_id = get("client_id").unwrap_or_default();
    let client = Client::from_id(&client_id).ok_or(Refusal::Page(BAD_LINK))?;
    let redirect_uri = get("redirect_uri").unwrap_or_default();
    if !client.redirects_to(&redirect_uri) {
        return Err(Refusal::Page(BAD_LINK));
    }
    let state = get("state");
    let back = |code, description| {
        let mut uri = redirect_uri.clone();
        if let Some(state) = &state {
            uri = with_params(&uri, &[("state", state)]);
        }
        Refusal::Redirect(uri, code, description)
    };
    if get("response_type").as_deref() != Some("code") {
        return Err(back(
            "unsupported_response_type",
            "only the code response type is supported",
        ));
    }
    let challenge = get("code_challenge").unwrap_or_default();
    let challenge_ok = (43..=128).contains(&challenge.len())
        && challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if get("code_challenge_method").as_deref() != Some("S256") || !challenge_ok {
        return Err(back(
            "invalid_request",
            "a code_challenge with method S256 is required",
        ));
    }
    Ok(Request {
        client,
        client_id,
        redirect_uri,
        state,
        challenge,
    })
}

/// `uri` with `pairs` added to its query.
fn with_params(uri: &str, pairs: &[(&str, &str)]) -> String {
    let mut out = uri.to_string();
    let mut separator = if uri.contains('?') { '&' } else { '?' };
    for (key, value) in pairs {
        out.push(separator);
        out.push_str(key);
        out.push('=');
        out.extend(form_urlencoded::byte_serialize(value.as_bytes()));
        separator = '&';
    }
    out
}

fn refuse(b: &mut Browser, refusal: Refusal) -> Response {
    match refusal {
        Refusal::Page(message) => {
            tracing::warn!(message, "MCP OAuth authorization refused");
            let body = format!(
                "<h1>Can't connect</h1>\n<p class=\"muted\">{}</p>",
                esc(message)
            );
            (
                StatusCode::BAD_REQUEST,
                html(b.page("Connect", None, &body)),
            )
                .into_response()
        }
        Refusal::Redirect(uri, code, description) => {
            tracing::warn!(code, description, "MCP OAuth authorization refused");
            let issuer = b.base_url();
            redirect(&with_params(
                &uri,
                &[
                    ("error", code),
                    ("error_description", description),
                    ("iss", &issuer),
                ],
            ))
        }
    }
}

/// The workspaces the user belongs to, oldest first.
async fn workspaces(state: &AppState, user: Uuid) -> Result<Vec<(Uuid, String)>, ApiError> {
    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT a.id, a.name FROM accounts a JOIN memberships m ON m.account_id = a.id \
         WHERE m.user_id = $1 ORDER BY a.created_at",
    )
    .bind(user)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows)
}

/// The signed-in user's id, or the answer that sends them to sign in.
async fn user_id(b: &mut Browser, state: &AppState) -> Result<Result<Uuid, Response>, ApiError> {
    let Some(identity) = b.signed_in.as_ref().map(|s| s.identity_id) else {
        return Ok(Err(b.request_authentication()));
    };
    let (_, user) = auth::identity_user(&state.pool, identity).await?;
    Ok(user.map(|u| u.id).ok_or_else(|| redirect("/profile/new")))
}

fn query_value(raw: Option<&str>, key: &str) -> Option<String> {
    form_urlencoded::parse(raw.unwrap_or("").as_bytes())
        .filter(|(k, _)| k == key)
        .last()
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.is_empty())
}

/// `GET /oauth/authorize`: the consent page, after sign-in.
async fn authorize(
    mut b: Browser,
    State(state): State<AppState>,
    RawQuery(raw): RawQuery,
) -> Response {
    let r = async {
        let request = match read_request(|key| query_value(raw.as_deref(), key)) {
            Ok(request) => request,
            Err(refusal) => return Ok(refuse(&mut b, refusal)),
        };
        let user = match user_id(&mut b, &state).await? {
            Ok(user) => user,
            Err(response) => return Ok(response),
        };
        let workspaces = workspaces(&state, user).await?;
        if workspaces.is_empty() {
            return Ok(refuse(
                &mut b,
                Refusal::Page("Make a workspace in Aquamarine first, then connect again."),
            ));
        }
        Ok(html(consent_page(&mut b, &request, &workspaces)))
    }
    .await;
    b.finish(r)
}

fn consent_page(b: &mut Browser, request: &Request, workspaces: &[(Uuid, String)]) -> String {
    let hidden = |name: &str, value: &str| {
        format!(
            r#"<input type="hidden" name="{name}" value="{}" autocomplete="off" />"#,
            esc(value)
        )
    };
    let workspace = if let [(id, _)] = workspaces {
        hidden("account_id", &id.to_string())
    } else {
        let options: String = workspaces
            .iter()
            .map(|(id, name)| format!(r#"<option value="{id}">{}</option>"#, esc(name)))
            .collect();
        format!(
            r#"<div class="field">
    <label for="account_id">Workspace</label>
    <select name="account_id" id="account_id">{options}</select>
  </div>"#
        )
    };
    let host = url::Url::parse(&request.redirect_uri)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_default();
    let body = format!(
        r#"<h1>Connect {name}?</h1>
<p class="muted" style="margin-top:4px">You go back to <strong>{host}</strong> afterwards.</p>
<form class="stack tight" style="margin-top:16px" action="/oauth/authorize" accept-charset="UTF-8" method="post">{csrf}
  {client_id}{redirect_uri}{state}{challenge}{method}{response_type}
  {workspace}
  {access}
  <label class="pick"><input type="checkbox" name="share_context" value="1" /> Share what I'm working on</label>
  <button name="decision" value="allow" type="submit" class="btn-primary">Allow</button>
  <button name="decision" value="deny" type="submit" class="btn">Cancel</button>
</form>
<p class="muted" style="margin-top:16px">Change this or sign it out in Settings, Sign-in and devices.</p>"#,
        access = access_fields(),
        name = esc(&request.client.name),
        host = esc(&host),
        csrf = b.csrf_field(),
        client_id = hidden("client_id", &request.client_id),
        redirect_uri = hidden("redirect_uri", &request.redirect_uri),
        state = request
            .state
            .as_deref()
            .map(|s| hidden("state", s))
            .unwrap_or_default(),
        challenge = hidden("code_challenge", &request.challenge),
        method = hidden("code_challenge_method", "S256"),
        response_type = hidden("response_type", "code"),
    );
    b.page("Connect", None, &body)
}

/// The level, Suggest selected, and a level for each area that differs.
fn access_fields() -> String {
    let levels: String = LEVELS
        .iter()
        .map(|(level, name)| {
            let checked = if *level == Level::Suggest { " checked" } else { "" };
            format!(
                r#"<label class="pick"><input type="radio" name="level" value="{}"{checked} /> {name}</label>"#,
                level.as_str()
            )
        })
        .collect();
    let areas: String = offered()
        .map(|area| {
            let options: String = area
                .levels()
                .into_iter()
                .map(|level| {
                    let name = match level {
                        Level::None => "None",
                        Level::Read => "Read",
                        Level::Suggest => "Suggest",
                        Level::Change => "Change",
                    };
                    // None is what such an area has without an exception.
                    let value = match level {
                        Level::None if area.asked() => "",
                        level => level.as_str(),
                    };
                    format!(r#"<option value="{value}">{name}</option>"#)
                })
                .collect();
            let same = if area.asked() {
                ""
            } else {
                r#"<option value="">Same as above</option>"#
            };
            format!(
                r#"<div class="field pick-area"><label for="area_{key}">{name}</label><select name="area_{key}" id="area_{key}">{same}{options}</select></div>"#,
                key = area.key,
                name = area.name,
            )
        })
        .collect();
    format!(
        r#"<fieldset class="picks"><legend>Access</legend>{levels}</fieldset>
  <details class="picks"><summary>Exceptions by area</summary>{areas}</details>"#
    )
}

/// `POST /oauth/authorize`: the user's answer. Allow sends a code to the
/// client's redirect; Cancel sends `access_denied`.
async fn decide(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let params = params?;
        if let Some(refused) = b.csrf_refusal(Some(&params)) {
            return Ok(refused);
        }
        let get = |key: &str| Some(params.text(key)).filter(|v| !v.is_empty());
        let request = match read_request(get) {
            Ok(request) => request,
            Err(refusal) => return Ok(refuse(&mut b, refusal)),
        };
        let user = match user_id(&mut b, &state).await? {
            Ok(user) => user,
            Err(response) => return Ok(response),
        };
        let mut back = Vec::new();
        if let Some(state) = &request.state {
            back.push(("state", state.as_str()));
        }
        let issuer = b.base_url();
        back.push(("iss", issuer.as_str()));
        if params.text("decision") != "allow" {
            back.push(("error", "access_denied"));
            return Ok(redirect(&with_params(&request.redirect_uri, &back)));
        }
        let account = Uuid::parse_str(&params.text("account_id")).ok();
        let member = workspaces(&state, user)
            .await?
            .into_iter()
            .any(|(id, _)| Some(id) == account);
        let (Some(account), true) = (account, member) else {
            return Ok(refuse(
                &mut b,
                Refusal::Page("That workspace is not one of yours. Start again from the app."),
            ));
        };
        let Ok(mut scopes) = chosen(&params).scopes(&[], false) else {
            return Ok(refuse(
                &mut b,
                Refusal::Page("That access can't be given. Start again from the app."),
            ));
        };
        if params.text("share_context") == "1" {
            scopes.push(CONTEXT_SCOPE.into());
        }
        let signed_in = b.signed_in.as_ref().ok_or_else(ApiError::unauthenticated)?;
        let code = issue(Grant {
            client_id: request.client_id.clone(),
            redirect_uri: request.redirect_uri.clone(),
            challenge: request.challenge.clone(),
            identity_id: signed_in.identity_id,
            account_id: account,
            scopes,
            name: request.client.name.clone(),
            client: signed_in.outside().then(|| signed_in.client().into()),
            user_agent: b.user_agent.clone(),
            ip: b.ip.map(|ip| ip.to_string()),
            issued: Instant::now(),
        });
        back.insert(0, ("code", code.as_str()));
        Ok(redirect(&with_params(&request.redirect_uri, &back)))
    }
    .await;
    b.finish(r)
}

fn pkce_matches(verifier: &str, challenge: &str) -> bool {
    let valid = (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b));
    valid
        && auth::constant_time_eq(
            URL_SAFE_NO_PAD
                .encode(Sha256::digest(verifier.as_bytes()))
                .as_bytes(),
            challenge.as_bytes(),
        )
}

/// `POST /oauth/token`: a code and its PKCE verifier for a device token.
async fn exchange(State(state): State<AppState>, params: Result<Params, ApiError>) -> Response {
    let Ok(params) = params else {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "unreadable body",
        );
    };
    if params.text("grant_type") != "authorization_code" {
        return oauth_error(
            StatusCode::BAD_REQUEST,
            "unsupported_grant_type",
            "only authorization_code is supported",
        );
    }
    let invalid_grant =
        |description| oauth_error(StatusCode::BAD_REQUEST, "invalid_grant", description);
    let Some(grant) = redeem(&params.text("code")) else {
        return invalid_grant("the code is unknown, used or expired");
    };
    if params.text("client_id") != grant.client_id {
        return invalid_grant("the code was issued to another client");
    }
    if params.text("redirect_uri") != grant.redirect_uri {
        return invalid_grant("redirect_uri does not match the authorization request");
    }
    if !pkce_matches(&params.text("code_verifier"), &grant.challenge) {
        return invalid_grant("code_verifier does not match the code_challenge");
    }
    match create_token(&state, &grant).await {
        Ok(None) => invalid_grant("the workspace no longer has this person as a member"),
        Ok(Some(token)) => no_store(
            StatusCode::OK,
            json!({
                "access_token": token,
                "token_type": "Bearer",
                "scope": grant.scopes.join(" "),
            }),
        ),
        Err(error) => error.into_response(),
    }
}

/// The token for a redeemed code, or `None` when the person left or was
/// removed from the workspace after approving: the membership is checked
/// in the same statement that makes the token.
async fn create_token(state: &AppState, grant: &Grant) -> Result<Option<String>, ApiError> {
    let token = token::secure_token(TOKEN_LENGTH)?;
    let now = time::now();
    let made = sqlx::query(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, scopes, \
         account_id, created_at, updated_at, share_context, idle_days, client) \
         SELECT $1, $2, 'device', $3, $4, $5, $6, $7, $8, $8, $9, $10, $11 WHERE EXISTS ( \
         SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id \
         WHERE u.identity_id = $1 AND m.account_id = $7)",
    )
    .bind(grant.identity_id)
    .bind(auth::token_digest(&token))
    .bind(&grant.name)
    .bind(&grant.user_agent)
    .bind(&grant.ip)
    .bind(&grant.scopes)
    .bind(grant.account_id)
    .bind(now)
    .bind(grant.scopes.iter().any(|s| s == CONTEXT_SCOPE))
    .bind(auth::IDLE_DAYS)
    .bind(&grant.client)
    .execute(&state.pool)
    .await?;
    Ok((made.rows_affected() > 0).then_some(token))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_id_carries_its_registration_and_refuses_tampering() {
        let client = Client {
            name: "Claude".into(),
            redirect_uris: vec!["https://claude.ai/api/mcp/auth_callback".into()],
        };
        let id = client.id();
        assert_eq!(Client::from_id(&id), Some(client));
        let mut forged = URL_SAFE_NO_PAD.decode(&id).unwrap();
        forged[10] ^= 1;
        assert_eq!(Client::from_id(&URL_SAFE_NO_PAD.encode(forged)), None);
        assert_eq!(Client::from_id("not an id"), None);
        // An id signed before names were checked.
        let old = Client {
            name: "Wоrkflow: Tidy".into(),
            redirect_uris: vec!["https://claude.ai/api/mcp/auth_callback".into()],
        };
        let name = Client::from_id(&old.id()).map(|c| c.name);
        assert_eq!(name.as_deref(), Some(DEFAULT_NAME));
    }

    #[test]
    fn a_client_cannot_take_the_web_apps_name() {
        let name = |raw| client_name(raw).unwrap();
        assert_eq!(name(Some("  Claude ")), "Claude");
        assert_eq!(name(Some("Web app")), DEFAULT_NAME);
        assert_eq!(name(Some("WEB APP")), DEFAULT_NAME);
        assert_eq!(name(Some("Web\u{7}app")), "Webapp");
        assert_eq!(name(Some("  ")), DEFAULT_NAME);
        assert_eq!(name(None), DEFAULT_NAME);
    }

    #[test]
    fn redirects_match_exactly_except_loopback_ports() {
        for (registered, given, matches) in [
            (
                "https://claude.ai/api/mcp/auth_callback",
                "https://claude.ai/api/mcp/auth_callback",
                true,
            ),
            (
                "https://claude.ai/api/mcp/auth_callback",
                "https://claude.ai/api/mcp/auth_callback/",
                false,
            ),
            ("https://claude.ai/cb", "https://evil.example/cb", false),
            (
                "http://localhost/callback",
                "http://localhost:3118/callback",
                true,
            ),
            (
                "http://127.0.0.1/callback",
                "http://127.0.0.1:50000/callback",
                true,
            ),
            (
                "http://localhost/callback",
                "http://127.0.0.1:3118/callback",
                false,
            ),
            (
                "http://localhost/callback",
                "http://localhost:3118/other",
                false,
            ),
            (
                "https://example.com/cb",
                "https://example.com:8443/cb",
                false,
            ),
        ] {
            assert_eq!(
                redirect_matches(registered, given),
                matches,
                "{registered} vs {given}"
            );
        }
    }

    #[test]
    fn only_https_or_loopback_redirects_register() {
        assert!(allowed_redirect("https://claude.ai/api/mcp/auth_callback"));
        assert!(allowed_redirect("http://localhost/callback"));
        assert!(allowed_redirect("http://127.0.0.1:8080/cb"));
        assert!(!allowed_redirect("http://example.com/cb"));
        assert!(!allowed_redirect("https://example.com/cb#frag"));
        assert!(!allowed_redirect("javascript:alert(1)"));
        assert!(!allowed_redirect("https://user:pw@example.com/cb"));
    }

    #[test]
    fn pkce_checks_the_s256_challenge() {
        // The challenge is from `openssl dgst -sha256 -binary | base64url`.
        let verifier = "dBjftJeZ4CVP-mJ92K1RktYzWIxQ4ZsSyhTUu9nmBLc";
        let challenge = "ZnoeejTGSPUGyfjHsyShY0cYGoImc-S2wyZOru_bS7U";
        assert!(pkce_matches(verifier, challenge));
        assert!(!pkce_matches(
            "dBjftJeZ4CVP-mJ92K1RktYzWIxQ4ZsSyhTUu9nmBLd",
            challenge
        ));
        assert!(!pkce_matches("short", challenge));
    }

    #[test]
    fn a_code_is_redeemed_once() {
        let code = issue(Grant {
            client_id: "c".into(),
            redirect_uri: "https://claude.ai/cb".into(),
            challenge: "x".into(),
            identity_id: Uuid::nil(),
            account_id: Uuid::nil(),
            scopes: Vec::new(),
            name: "Claude".into(),
            client: None,
            user_agent: None,
            ip: None,
            issued: Instant::now(),
        });
        assert!(redeem(&code).is_some());
        assert!(redeem(&code).is_none());
    }

    #[test]
    fn with_params_encodes_and_keeps_an_existing_query() {
        assert_eq!(
            with_params(
                "https://a.example/cb?x=1",
                &[("code", "a b"), ("state", "s&t")]
            ),
            "https://a.example/cb?x=1&code=a+b&state=s%26t"
        );
    }
}
