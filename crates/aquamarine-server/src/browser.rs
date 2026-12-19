//! The browser half of `ApplicationController` for the pages this server
//! renders: Rails' encrypted session cookie and the flash it carries, the
//! signed `session_token` cookie, CSRF tokens, `Authentication`'s
//! redirects, Rails' default security headers and the public layout.
//!
//! Both cookies use Rails' formats and keys from `SECRET_KEY_BASE`, so a
//! browser signed in by one server stays signed in on the other.
use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::Utc;
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::auth::{self, Session};
use crate::params::{self, Params};
use crate::routes::site_assets::versioned;
use crate::verifier::{self, Verifier};
use crate::{ApiError, AppState, site, time, token};

pub const SESSION_COOKIE: &str = "_aquamarine_session";
pub const TOKEN_COOKIE: &str = "session_token";
const SESSION_SALT: &[u8] = b"authenticated encrypted cookie";
/// `20.years`, which `cookies.permanent` sets.
const PERMANENT: Duration = Duration::from_secs(631_138_519);
const CSRF_LEN: usize = 32;
const IV_LEN: usize = 12;
const TAG_LEN: usize = 16;
/// The policy for server-rendered pages (sign-in, settings, docs).
const DEFAULT_POLICY: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
     img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; \
     base-uri 'self'; frame-ancestors 'none'";

/// The first value of cookie `name`, unescaped as Rack reads it.
pub fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, _)| *key == name)
        .map(|(_, value)| String::from_utf8_lossy(&unescape(value)).into_owned())
}

/// `Rack::Utils.unescape`.
pub(crate) fn unescape(value: &str) -> Vec<u8> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes
            .get(i + 1..i + 3)
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (b'+', _) => {
                out.push(b' ');
                i += 1;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    out
}

fn escape(value: &str) -> String {
    form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// Whether cookies get `Secure`: the configured origin is https.
fn secure() -> &'static str {
    if site::origin().starts_with("https:") {
        "; Secure"
    } else {
        ""
    }
}

fn signed_cookies() -> &'static Verifier {
    static VERIFIER: OnceLock<Verifier> = OnceLock::new();
    VERIFIER.get_or_init(|| Verifier::new("signed cookie"))
}

/// `cookies.signed[:session_token]`.
pub fn signed_session_token(headers: &HeaderMap) -> Option<String> {
    let value = cookie(headers, TOKEN_COOKIE)?;
    match signed_cookies().verified_for(&value, Some("cookie.session_token"))? {
        Value::String(token) => Some(token),
        _ => None,
    }
}

fn session_cipher() -> &'static Aes256Gcm {
    static CIPHER: OnceLock<Aes256Gcm> = OnceLock::new();
    CIPHER.get_or_init(|| {
        let mut key = [0u8; 32];
        verifier::pbkdf2_sha256(verifier::secret_key_base(), SESSION_SALT, 1000, &mut key);
        Aes256Gcm::new_from_slice(&key).expect("a 32-byte key")
    })
}

/// The session `ActionDispatch::Session::CookieStore` wrote.
fn open_session(value: &str) -> Option<Map<String, Value>> {
    match open_encrypted(value, SESSION_COOKIE)? {
        Value::Object(data) => Some(data),
        _ => None,
    }
}

/// `cookies.encrypted[name]`: `base64(ciphertext)--base64(iv)--base64(tag)`
/// around `{"_rails":{"data":...,"exp":...,"pur":"cookie.<name>"}}`. An
/// expired or misdirected value reads as unset.
fn open_encrypted(value: &str, name: &str) -> Option<Value> {
    let mut fields = value.split("--").map(|f| STANDARD.decode(f).ok());
    let (Some(Some(mut sealed)), Some(Some(iv)), Some(Some(tag)), None) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    else {
        return None;
    };
    if iv.len() != IV_LEN || tag.len() != TAG_LEN {
        return None;
    }
    sealed.extend_from_slice(&tag);
    let clear = session_cipher()
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &sealed,
                aad: b"",
            },
        )
        .ok()?;
    let message: Value = serde_json::from_slice(&clear).ok()?;
    let envelope = message.get("_rails")?;
    if envelope.get("pur").and_then(Value::as_str) != Some(&format!("cookie.{name}")) {
        return None;
    }
    let expired = envelope
        .get("exp")
        .and_then(Value::as_str)
        .and_then(|exp| chrono::DateTime::parse_from_rfc3339(exp).ok())
        .is_some_and(|exp| exp <= Utc::now());
    if expired {
        return None;
    }
    envelope.get("data").cloned()
}

fn seal_session(data: &Map<String, Value>) -> String {
    seal_encrypted(&Value::Object(data.clone()), SESSION_COOKIE, None)
}

/// The value `cookies.encrypted[name] = { value:, expires: }` writes.
fn seal_encrypted(data: &Value, name: &str, expires: Option<chrono::DateTime<Utc>>) -> String {
    let mut envelope = json!({ "data": data, "pur": format!("cookie.{name}") });
    if let Some(at) = expires {
        envelope["exp"] = json!(at.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string());
    }
    let message = json!({ "_rails": envelope });
    let mut iv = [0u8; IV_LEN];
    getrandom::getrandom(&mut iv).expect("the system random source failed");
    let mut sealed = session_cipher()
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: message.to_string().as_bytes(),
                aad: b"",
            },
        )
        .expect("AES-GCM encrypts any session this server writes");
    let tag = sealed.split_off(sealed.len() - TAG_LEN);
    format!(
        "{}--{}--{}",
        STANDARD.encode(&sealed),
        STANDARD.encode(iv),
        STANDARD.encode(tag)
    )
}

/// A request to one of the browser controllers: the Rails session, the
/// signed-in session if there is one, and the cookies the answer sets.
pub struct Browser {
    pub signed_in: Option<Session>,
    pub ip: Option<IpAddr>,
    pub user_agent: Option<String>,
    data: Map<String, Value>,
    changed: bool,
    set_cookies: Vec<String>,
    headers: HeaderMap,
    method: Method,
    fullpath: String,
}

impl FromRequestParts<AppState> for Browser {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Response> {
        auth::refuse_token_in_query(parts).map_err(IntoResponse::into_response)?;
        let signed_in = auth::browser_session(parts, state)
            .await
            .map_err(IntoResponse::into_response)?;
        Ok(Self::build(parts, signed_in))
    }
}

/// A request to a page anyone may see and that never signs in
/// (`ActionController::Base`): the Rails session and cookies, no sign-in
/// lookup.
pub struct Visitor(pub Browser);

impl<S: Send + Sync> FromRequestParts<S> for Visitor {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        Ok(Self(Browser::build(parts, None)))
    }
}

impl Browser {
    fn build(parts: &Parts, signed_in: Option<Session>) -> Self {
        let data = cookie(&parts.headers, SESSION_COOKIE)
            .and_then(|value| open_session(&value))
            .unwrap_or_default();
        Self {
            signed_in,
            ip: auth::remote_ip(parts),
            user_agent: parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
            data,
            changed: false,
            set_cookies: Vec::new(),
            headers: parts.headers.clone(),
            method: parts.method.clone(),
            fullpath: parts
                .uri
                .path_and_query()
                .map_or_else(|| parts.uri.path().to_string(), |p| p.to_string()),
        }
    }

    /// `cookies.encrypted[name]`.
    pub fn encrypted_cookie(&self, name: &str) -> Option<Value> {
        open_encrypted(&cookie(&self.headers, name)?, name)
    }

    /// `cookies.encrypted[name] = { value:, expires:, path:, httponly: true,
    /// same_site: :lax, secure: request.ssl? }`.
    pub fn set_encrypted_cookie(&mut self, name: &str, value: &Value, path: &str, for_: Duration) {
        let at = Utc::now() + for_;
        let secure = if self.base_url().starts_with("https:") {
            "; Secure"
        } else {
            ""
        };
        self.set_cookies.push(format!(
            "{name}={}; Path={path}; Expires={}; HttpOnly; SameSite=Lax{secure}",
            escape(&seal_encrypted(value, name, Some(at))),
            at.format("%a, %d %b %Y %H:%M:%S GMT"),
        ));
    }

    /// `session[key]` as a string, if it is one.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.data.get(key).and_then(Value::as_str)
    }

    pub fn set(&mut self, key: &str, value: impl Into<String>) {
        self.data.insert(key.into(), Value::String(value.into()));
        self.changed = true;
    }

    /// `session.delete(key)`.
    pub fn take(&mut self, key: &str) -> Option<String> {
        let value = self.data.remove(key)?;
        self.changed = true;
        match value {
            Value::String(text) => Some(text),
            Value::Null => None,
            other => Some(params::to_s(&other)),
        }
    }

    /// `session[key] = value` for a value that is not a string.
    pub fn set_value(&mut self, key: &str, value: Value) {
        self.data.insert(key.into(), value);
        self.changed = true;
    }

    /// `session.delete(key)`, as stored.
    pub fn take_value(&mut self, key: &str) -> Option<Value> {
        let value = self.data.remove(key)?;
        self.changed = true;
        Some(value)
    }

    /// `redirect_to path, alert:` or `notice:`: the flash the next page
    /// shows, replacing any the request came with.
    pub fn flash(&mut self, kind: &str, message: &str) {
        self.data.insert(
            "flash".into(),
            json!({ "discard": [], "flashes": { kind: message } }),
        );
        self.changed = true;
    }

    /// The flash a rendered page shows and so uses up.
    pub fn take_flashes(&mut self) -> Vec<(String, String)> {
        let Some(flash) = self.data.remove("flash") else {
            return Vec::new();
        };
        self.changed = true;
        flash
            .get("flashes")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter(|(_, message)| params::present(message))
            .map(|(kind, message)| (kind.clone(), params::to_s(message)))
            .collect()
    }

    /// `after_sign_in_path`.
    pub fn after_sign_in_path(&mut self) -> String {
        self.take("return_to")
            .filter(|path| !params::blank(path))
            .unwrap_or_else(|| "/accounts".into())
    }

    /// `request.base_url`.
    pub fn base_url(&self) -> String {
        site::request_origin(&self.headers)
    }

    /// Whether the client asked for JSON (`request.format.json?`).
    pub fn wants_json(&self) -> bool {
        let first = |name: header::HeaderName| {
            self.headers
                .get(name)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.split(',').next())
                .and_then(|v| v.split(';').next())
                .map(|v| v.trim().to_ascii_lowercase())
        };
        first(header::ACCEPT).as_deref() == Some("application/json")
    }

    /// `request_authentication` for a request with no session: 401 for an
    /// API-style request, else back to the sign-in page, remembering a GET.
    pub fn request_authentication(&mut self) -> Response {
        if self.wants_json() || auth::bearer_token(&self.headers).is_some() {
            return ApiError::unauthenticated().into_response();
        }
        if self.method == Method::GET {
            let path = self.fullpath.clone();
            self.set("return_to", path);
        }
        redirect("/session/new")
    }

    /// The token this session's CSRF checks compare against, made on first
    /// use (`real_csrf_token`).
    fn real_csrf_token(&mut self) -> Vec<u8> {
        if let Some(raw) = self.stored_csrf_token() {
            return raw;
        }
        let raw = random(CSRF_LEN);
        self.set("_csrf_token", URL_SAFE_NO_PAD.encode(&raw));
        raw
    }

    /// `session[:_csrf_token]`, which Rails keeps as unpadded urlsafe
    /// base64.
    fn stored_csrf_token(&self) -> Option<Vec<u8>> {
        self.get("_csrf_token")
            .and_then(|t| URL_SAFE_NO_PAD.decode(t.trim_end_matches('=')).ok())
            .filter(|raw| raw.len() == CSRF_LEN)
    }

    /// `form_authenticity_token`: the session's token under a one-time pad.
    pub fn csrf_token(&mut self) -> String {
        let raw = self.real_csrf_token();
        let pad = random(CSRF_LEN);
        let mut masked = pad.clone();
        masked.extend(pad.iter().zip(&raw).map(|(p, r)| p ^ r));
        URL_SAFE_NO_PAD.encode(masked)
    }

    /// `verify_authenticity_token`: a GET or HEAD passes; anything else
    /// needs a matching `Origin`, if it sends one, and the session's token
    /// in `authenticity_token` or `X-CSRF-Token`. A refusal is Rails'
    /// `InvalidAuthenticityToken` page.
    pub fn csrf_refusal(&mut self, params: Option<&Params>) -> Option<Response> {
        if auth::read_verb(&self.method) {
            return None;
        }
        let origin_ok = match self.headers.get(header::ORIGIN).map(|v| v.to_str()) {
            None => true,
            Some(Ok(origin)) => origin == site::request_origin(&self.headers),
            Some(Err(_)) => false,
        };
        let sent = [
            params.map(|p| p.text("authenticity_token")),
            self.headers
                .get("x-csrf-token")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string),
        ];
        let token_ok = self.stored_csrf_token().is_some_and(|real| {
            sent.iter()
                .flatten()
                .any(|token| unmask(token).is_some_and(|raw| auth::constant_time_eq(&raw, &real)))
        });
        if origin_ok && token_ok {
            return None;
        }
        Some(if self.wants_json() {
            ApiError::with(
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({ "status": 422, "error": "Unprocessable Content" }),
            )
            .into_response()
        } else {
            (StatusCode::UNPROCESSABLE_ENTITY, html(REJECTED.to_string())).into_response()
        })
    }

    /// `start_new_session_for`: a browser session for the identity and the
    /// signed cookie that carries its token. The cookie session starts over,
    /// keeping only `return_to`, so nothing planted in it before sign-in
    /// carries over.
    pub async fn start_session(
        &mut self,
        conn: &mut sqlx::PgConnection,
        identity: Uuid,
    ) -> Result<(), ApiError> {
        let return_to = self.data.remove("return_to");
        self.data.clear();
        if let Some(return_to) = return_to {
            self.data.insert("return_to".into(), return_to);
        }
        self.changed = true;
        let token = token::secure_token(36)?;
        let now = time::now();
        sqlx::query(
            "INSERT INTO sessions (identity_id, token, kind, user_agent, ip_address, interactive, \
             created_at, updated_at) VALUES ($1, $2, 'browser', $3, $4, true, $5, $5)",
        )
        .bind(identity)
        .bind(crate::auth::token_digest(&token))
        .bind(&self.user_agent)
        .bind(self.ip.map(|ip| ip.to_string()))
        .bind(now)
        .execute(&mut *conn)
        .await?;
        let signed = signed_cookies().generate_for(
            Value::String(token),
            PERMANENT,
            Some("cookie.session_token"),
        );
        let expires = (Utc::now() + PERMANENT).format("%a, %d %b %Y %H:%M:%S GMT");
        self.set_cookies.push(format!(
            "{TOKEN_COOKIE}={}; Path=/; Expires={expires}; HttpOnly; SameSite=Lax{}",
            escape(&signed),
            secure()
        ));
        Ok(())
    }

    /// `terminate_session`: the session row goes, whatever carried it, with
    /// the web app token derived from it and the cookie.
    pub async fn terminate(&mut self, pool: &sqlx::PgPool) -> Result<(), ApiError> {
        if let Some(session) = self.signed_in.take() {
            sqlx::query("DELETE FROM sessions WHERE id = $1 OR browser_session_id = $1")
                .bind(session.id)
                .execute(pool)
                .await?;
        }
        self.set_cookies.push(format!(
            "{TOKEN_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax{}",
            secure()
        ));
        Ok(())
    }

    /// A page in the public layout (layouts/public.html.erb), with the
    /// flash it uses up and the CSRF meta tags.
    pub fn page(&mut self, title: &str, width: Option<&str>, body: &str) -> String {
        self.public_page(&format!("{title} · Aquamarine"), width, body, None)
    }

    /// [`Self::page`] with `title` as the whole `<title>`, and the
    /// `csp_meta_tag` of a page whose policy has a script nonce.
    pub fn public_page(
        &mut self,
        title: &str,
        width: Option<&str>,
        body: &str,
        nonce: Option<&str>,
    ) -> String {
        let token = self.csrf_token();
        let nonce = nonce
            .map(|n| format!("\n    <meta name=\"csp-nonce\" content=\"{n}\" />"))
            .unwrap_or_default();
        let flashes: String = self
            .take_flashes()
            .iter()
            .map(|(kind, message)| {
                crate::routes::home::notice(
                    crate::routes::home::NoticeKind::of_flash(kind),
                    &esc(message),
                )
            })
            .collect();
        format!(
            r#"<!DOCTYPE html>
<html lang="en" data-theme="system" data-accent="orange" data-font="sans">
  <head>
    <title>{title}</title>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light dark">
    <meta name="csrf-param" content="authenticity_token" />
<meta name="csrf-token" content="{token}" />{nonce}
    <link rel="icon" href="{icon}" type="image/svg+xml">
    <link rel="stylesheet" href="{app_css}" />
    <script src="{public_js}" defer="defer"></script>
    <script src="{dusk_js}" defer="defer"></script>
  </head>
  <body>
    <main class="public">
      <canvas class="public-dusk" data-dusk aria-hidden="true"></canvas>
      <div class="card" style="max-width:{width}">
        <span class="wordmark">{logo}Aquamarine</span>
        {flashes}
        {body}
      </div>
    </main>
  </body>
</html>
"#,
            title = esc(title),
            width = width.unwrap_or("400px"),
            logo = logo(22),
            icon = versioned("/icon.svg"),
            app_css = versioned("/assets/app.css"),
            public_js = versioned("/assets/public.js"),
            dusk_js = versioned("/assets/dusk.js"),
        )
    }

    /// The hidden field `form_with` adds.
    pub fn csrf_field(&mut self) -> String {
        format!(
            r#"<input type="hidden" name="authenticity_token" value="{}" autocomplete="off" />"#,
            self.csrf_token()
        )
    }

    /// The answer with the session cookie, if the session changed, the
    /// other cookies set on the way, and Rails' default headers.
    pub fn finish(&mut self, response: Result<Response, ApiError>) -> Response {
        let mut response = response.unwrap_or_else(IntoResponse::into_response);
        let headers = response.headers_mut();
        if self.changed {
            let value = format!(
                "{SESSION_COOKIE}={}; Path=/; HttpOnly; SameSite=Lax{}",
                escape(&seal_session(&self.data)),
                secure()
            );
            if let Ok(value) = HeaderValue::from_str(&value) {
                headers.append(header::SET_COOKIE, value);
            }
        }
        for value in self.set_cookies.drain(..) {
            if let Ok(value) = HeaderValue::from_str(&value) {
                headers.append(header::SET_COOKIE, value);
            }
        }
        for (name, value) in [
            ("x-frame-options", "SAMEORIGIN"),
            ("x-xss-protection", "0"),
            ("x-content-type-options", "nosniff"),
            ("x-permitted-cross-domain-policies", "none"),
            ("referrer-policy", "strict-origin-when-cross-origin"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        // The web app, the site and published pages set their own. No
        // form-action: OAuth starts are forms that redirect to the provider.
        if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
            headers.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(DEFAULT_POLICY),
            );
        }
        response
    }
}

/// `masked_token?`: the one-time pad and the token under it.
fn unmask(token: &str) -> Option<Vec<u8>> {
    let masked = URL_SAFE_NO_PAD
        .decode(token.trim_end_matches('='))
        .ok()
        .filter(|m| m.len() == CSRF_LEN * 2)?;
    let (pad, sealed) = masked.split_at(CSRF_LEN);
    Some(pad.iter().zip(sealed).map(|(p, s)| p ^ s).collect())
}

pub(crate) fn random(len: usize) -> Vec<u8> {
    let mut bytes = vec![0u8; len];
    getrandom::getrandom(&mut bytes).expect("the system random source failed");
    bytes
}

/// A 302 to a path on this server or an absolute URL.
pub fn redirect(location: &str) -> Response {
    let mut response = StatusCode::FOUND.into_response();
    if let Ok(value) = HeaderValue::from_str(location) {
        response.headers_mut().insert(header::LOCATION, value);
    }
    response
}

/// An HTML answer; Rails marks rendered pages private.
pub fn html(body: String) -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "max-age=0, private, must-revalidate"),
        ],
        body,
    )
        .into_response()
}

/// `ERB::Util.html_escape`.
pub fn esc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// `logo_tag(size:)`.
pub(crate) fn logo(size: u32) -> String {
    format!(
        r#"<svg class="logo" viewBox="0 0 512 512" width="{size}" height="{size}" aria-hidden="true"><rect class="logo-tile" width="512" height="512" rx="112"></rect><path class="logo-wave" d="M96 300c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36"></path><path class="logo-wave back" d="M96 196c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36"></path></svg>"#
    )
}

/// The wave colour on the brand gradient tile.
pub(crate) const BRAND_WAVE: &str = "#f4ede4";

/// The app icon as a standalone SVG (`logoSvg` in logo.ts, assets/site/icon.svg):
/// a tile in `fill`, or the brand gradient when there is none.
pub(crate) fn icon_svg(fill: Option<&str>, ink: &str) -> String {
    let (defs, fill) = match fill {
        Some(fill) => (String::new(), fill.to_string()),
        None => (
            "<defs><linearGradient id=\"dusk\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\">\
             <stop offset=\"0\" stop-color=\"#0a1633\"/><stop offset=\"0.45\" stop-color=\"#1e3d6e\"/>\
             <stop offset=\"0.68\" stop-color=\"#8294a8\"/><stop offset=\"0.84\" stop-color=\"#ebae7e\"/>\
             <stop offset=\"1\" stop-color=\"#e66c27\"/></linearGradient></defs>"
                .to_string(),
            "url(#dusk)".to_string(),
        ),
    };
    let wave =
        format!("fill=\"none\" stroke=\"{ink}\" stroke-width=\"40\" stroke-linecap=\"round\"");
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 512 512\">{defs}\
         <rect width=\"512\" height=\"512\" rx=\"112\" fill=\"{fill}\"/>\
         <path d=\"M96 300c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36\" {wave}/>\
         <path d=\"M96 196c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36\" {wave} stroke-opacity=\"0.55\"/></svg>"
    )
}

/// What public/422.html says.
const REJECTED: &str = r#"<!doctype html>
<html lang="en">
  <head>
    <title>The change you wanted was rejected (422 Unprocessable Entity)</title>
    <meta charset="utf-8">
    <meta name="viewport" content="initial-scale=1, width=device-width">
    <meta name="robots" content="noindex, nofollow">
  </head>
  <body>
    <main>
      <h1>The change you wanted was rejected. Maybe you tried to change something you didn't have access to. If you're the application owner check the logs for more information.</h1>
    </main>
  </body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sessions_refuse_a_swapped_ciphertext() {
        let data = Map::from_iter([("return_to".to_string(), json!("/accounts?x=1"))]);
        let sealed = seal_session(&data);
        assert_eq!(open_session(&sealed), Some(data));
        let mut fields: Vec<&str> = sealed.split("--").collect();
        let other = seal_session(&Map::new());
        fields[0] = other.split("--").next().unwrap();
        assert_eq!(open_session(&fields.join("--")), None);
        assert_eq!(open_session("not--a--session"), None);
    }

    #[test]
    fn a_flash_shows_once_as_the_page_notice() {
        let mut b = Browser {
            signed_in: None,
            ip: None,
            user_agent: None,
            data: Map::new(),
            changed: false,
            set_cookies: Vec::new(),
            headers: HeaderMap::new(),
            method: Method::GET,
            fullpath: "/".into(),
        };
        for (kind, line) in [
            (
                "alert",
                r#"<p class="notice failed" role="alert"><span>No &lt;b&gt;</span></p>"#,
            ),
            (
                "notice",
                r#"<p class="notice done" role="status"><span>No &lt;b&gt;</span></p>"#,
            ),
        ] {
            b.flash(kind, "No <b>");
            assert!(b.page("Sign in", None, "").contains(line));
            assert!(!b.page("Sign in", None, "").contains("notice"));
        }
    }
}
