//! The web app (`AppController`): `/:account_id/app` and its deep links
//! serve the client build's index.html with a "Web app" device token in a
//! boot script, and `/client/*` serves the build's files (Rails'
//! `public/client` links to it). The build is read from `AQUAMARINE_WEB_DIST`
//! (default `clients/app/dist`) on each request, so the client can be
//! rebuilt without restarting the server.
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::LazyLock;

use axum::body::Body;
use axum::extract::{ConnectInfo, FromRequestParts, Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use super::home::nonce;
use super::integrations::member;
use crate::browser::{Browser, html, redirect};
use crate::{ApiError, AppState, auth, site, time};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{account_id}/app", get(show))
        .route("/{account_id}/app/", get(show))
        .route("/{account_id}/app/{*rest}", get(show_route))
        .route("/demo", get(demo))
        // Older builds left tabs on /client/#/route, which reloads here.
        .route("/client", get(to_accounts))
        .route("/client/", get(to_accounts))
        .route("/client/{*path}", get(asset))
        .method_not_allowed_fallback(super::not_found)
}

/// `RELAY_HASH`: the script of the hidden frame extension workers start
/// from (clients/app/src/extensions/sandbox.ts), allowed by hash.
static RELAY_HASH: LazyLock<String> = LazyLock::new(|| {
    let relay = include_str!("../../../../clients/app/src/extensions/relay.js");
    format!(
        "'sha256-{}'",
        STANDARD.encode(Sha256::digest(relay.trim().as_bytes()))
    )
});

/// The session key of the workspace whose web app this browser opened last.
pub(crate) const LAST_WORKSPACE: &str = "last_workspace";

pub(crate) fn dist() -> PathBuf {
    std::env::var("AQUAMARINE_WEB_DIST")
        .unwrap_or_else(|_| "clients/app/dist".into())
        .into()
}

async fn to_accounts(mut b: Browser) -> Response {
    b.finish(Ok(redirect("/accounts")))
}

/// `GET /:account_id/app`.
async fn show(b: Browser, State(state): State<AppState>, Path(account): Path<String>) -> Response {
    page(b, state, account).await
}

/// `GET /:account_id/app/*path`: the same page, for reloads and deep links;
/// the client reads the route from the address.
async fn show_route(
    b: Browser,
    State(state): State<AppState>,
    Path((account, _)): Path<(String, String)>,
) -> Response {
    page(b, state, account).await
}

async fn page(mut b: Browser, state: AppState, account_id: String) -> Response {
    let r: Result<Response, ApiError> = async {
        // The page hands out a full token, so only a full session opens it.
        let Some(identity) = b
            .signed_in
            .as_ref()
            .filter(|s| s.unrestricted())
            .map(|s| s.identity_id)
        else {
            return Ok(b.request_authentication());
        };
        let (_, user) = auth::identity_user(&state.pool, identity).await?;
        let Some(user) = user else {
            return Ok(redirect("/profile/new"));
        };
        // `find` casts the id to a uuid first, so case and braces do not
        // matter.
        let account = match Uuid::parse_str(&account_id) {
            Ok(id) if member(&state, user.id, id).await? => id,
            _ => {
                b.flash("alert", "That workspace is not available. Pick one below.");
                return Ok(redirect("/accounts"));
            }
        };
        // A bare /app opens this one next (home.rs `start`).
        if b.get(LAST_WORKSPACE) != Some(account.to_string().as_str()) {
            b.set(LAST_WORKSPACE, account.to_string());
        }
        let Ok(page) = std::fs::read_to_string(dist().join("index.html")) else {
            let mut response = (
                StatusCode::SERVICE_UNAVAILABLE,
                [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
                "The client is not built. Run pnpm build in clients/app.",
            )
                .into_response();
            set_policy(&mut response, None);
            return Ok(response);
        };
        let token = web_app_token(&state, &b).await?;
        let flashes: Vec<serde_json::Value> = b
            .take_flashes()
            .into_iter()
            .map(|(kind, message)| serde_json::json!({ "kind": kind, "message": message }))
            .collect();
        let flash = if flashes.is_empty() {
            String::new()
        } else {
            format!(r#","flash":{}"#, serde_json::Value::Array(flashes))
        };
        let boot = format!(
            r#"{{"server":{},"token":{},"account":{},"person":{}{flash}}}"#,
            serde_json::Value::String(b.base_url()),
            serde_json::Value::String(token.clone()),
            serde_json::Value::String(account.to_string()),
            serde_json::Value::String(user.id.to_string()),
        );
        let me = boot_me(&state, &b, &token, account)
            .await
            .map(|me| {
                format!(
                    r#"<script type="application/json" id="boot-me">{}</script>"#,
                    json_escape(&me)
                )
            })
            .unwrap_or_default();
        let nonce = nonce();
        // Signing out ends this cookie session with `DELETE /session`,
        // which needs the CSRF token.
        let head = format!(
            "<head><base href=\"/client/\"><script nonce=\"{nonce}\">\n//<![CDATA[\n{}\n//]]>\n</script>{me}<meta name=\"csrf-token\" content=\"{}\">",
            bootstrap(&json_escape(&boot)),
            b.csrf_token()
        );
        let mut response = html(page.replacen("<head>", &head, 1));
        // The boot script holds a device token.
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        set_policy(&mut response, Some(&nonce));
        Ok(response)
    }
    .await;
    b.finish(r)
}

/// `GET /demo`: the build's demo.html, the web app on a stand-in server kept
/// in the browser (clients/app/src/demo/). Anyone may open it: it reads no
/// session and holds no token, and its policy lets it fetch only from this
/// server, which it asks for nothing but the build's files.
async fn demo() -> Response {
    let Ok(page) = std::fs::read_to_string(dist().join("demo.html")) else {
        let mut response = (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            "The client is not built. Run pnpm build in clients/app.",
        )
            .into_response();
        set_demo_policy(&mut response);
        return response;
    };
    let mut response = html(page.replacen("<head>", "<head><base href=\"/client/\">", 1));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    set_demo_policy(&mut response);
    response
}

/// The web app's policy without `https:` in `connect-src`, inline scripts
/// or the extension relay: the demo's extensions are part of its build, and
/// it talks to no server but its own.
fn set_demo_policy(response: &mut Response) {
    let policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; \
                  connect-src 'self'; img-src 'self' data: blob:; \
                  style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; \
                  base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(policy),
    );
    // The headers `Browser::finish` adds to every page; the demo answers
    // without a `Browser` so that it reads no session.
    for (name, value) in [
        ("x-frame-options", "SAMEORIGIN"),
        ("x-xss-protection", "0"),
        ("x-content-type-options", "nosniff"),
        ("x-permitted-cross-domain-policies", "none"),
        ("referrer-policy", "strict-origin-when-cross-origin"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
}

/// What `GET /me` answers the page's own token in `account`, so the client's
/// first refresh starts without that round trip. It goes through the same
/// extractor and handler as the request would, so it holds nothing more.
/// Nothing when that fails: the client then asks itself.
async fn boot_me(state: &AppState, b: &Browser, token: &str, account: Uuid) -> Option<String> {
    let mut request = axum::http::Request::get("/api/v1/me")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header("x-aquamarine-account", account.to_string())
        .header(crate::activity::CLIENT_HEADER, "web")
        .body(())
        .ok()?;
    if let Some(ip) = b.ip {
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::new(ip, 0)));
    }
    let (mut parts, ()) = request.into_parts();
    let ctx = auth::Ctx::<super::MeController>::from_request_parts(&mut parts, state)
        .await
        .ok()?;
    let Json(me) = super::me(ctx, State(state.clone())).await.ok()?;
    serde_json::to_string(&me).ok()
}

/// `bootstrap`: keeps the cached snapshot when the same person reopens the
/// same workspace. A new token or server clears the client's storage except
/// who last used each workspace (`last_person:*`), the unsent writes
/// (`outbox:*`) of known people, those kept before the person was known when
/// the person signing in last used that workspace, and the held-writes
/// notice when it counts the person signing in. The old session's `session_mark` goes, so a new sign-in never
/// takes writes kept before their person was known.
fn bootstrap(boot: &str) -> String {
    include_str!("web_boot.js").replacen("__BOOT__", boot, 1)
}

/// The "Web app" device token of the session that loaded the page. It is
/// derived from that session's token, so each reload hands back the same
/// one, and it ends when that session does.
async fn web_app_token(state: &AppState, b: &Browser) -> Result<String, ApiError> {
    let Some((signed_in, parent)) = b.signed_in.as_ref().and_then(|s| Some((s, s.presented()?)))
    else {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "the signed-in session has no token",
        ));
    };
    if signed_in.web_app() {
        return Ok(parent.to_string());
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(parent.as_bytes())
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "bad key"))?;
    mac.update(b"web app");
    let mut token = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    token.truncate(36);
    sqlx::query(
        // A bearer token can sign this page in too, so the web app's
        // session is the app's own only when the session it came from is.
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, \
         browser_session_id, expires_at, interactive, client, created_at, updated_at) \
         VALUES ($1, $2, 'device', $3, $4, $5, $6, $7, $9, $10, $8, $8) \
         ON CONFLICT (token) DO UPDATE SET expires_at = EXCLUDED.expires_at, \
         updated_at = EXCLUDED.updated_at, client = EXCLUDED.client \
         WHERE sessions.identity_id = EXCLUDED.identity_id",
    )
    .bind(signed_in.identity_id)
    .bind(auth::token_digest(&token))
    .bind(auth::WEB_APP_NAME)
    .bind(&b.user_agent)
    .bind(b.ip.map(|ip| ip.to_string()))
    .bind(signed_in.id)
    .bind(signed_in.ends_at())
    .bind(time::now())
    .bind(signed_in.interactive())
    .bind(signed_in.outside().then(|| signed_in.client()))
    .execute(&state.pool)
    .await?;
    Ok(token)
}

/// The escaping ActiveSupport's `to_json` applies inside strings.
fn json_escape(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    for c in json.chars() {
        match c {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c => out.push(c),
        }
    }
    out
}

/// `AppController`'s policy: the desktop app's (tauri.conf.json), except
/// that the web app only talks to its own server and an extension index
/// over https, allows inline styles for the custom CSS preference, and
/// registers its service worker from `/client/sw.js`. The
/// script nonce is added only when the page used one, as Rails does.
fn set_policy(response: &mut Response, nonce: Option<&str>) {
    let nonce = nonce.map_or_else(String::new, |n| format!(" 'nonce-{n}'"));
    let policy = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob: {}{nonce}; worker-src 'self' blob:; \
         connect-src 'self' https:; img-src 'self' data: blob: http: https:; media-src 'self' blob:; \
         style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; \
         base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
        *RELAY_HASH
    );
    if let Ok(value) = HeaderValue::from_str(&policy) {
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, value);
    }
}

/// `config.public_file_server.headers` for the environment; development
/// sets none unless `rails dev:cache` is on.
pub(super) fn public_cache_control() -> Option<&'static str> {
    match site::environment().as_str() {
        "production" => Some("public, max-age=31556952"),
        "test" => Some("public, max-age=3600"),
        _ => None,
    }
}

/// Whether the build names `path` by its content hash, as Vite does every
/// file in the app's and the demo's asset folders.
fn hashed_name(path: &str) -> bool {
    path.starts_with("assets/") || path.starts_with("demo-assets/")
}

/// Whether `path` is the script that runs a simulation's code
/// (`simulation_worker.ts`). A worker follows the policy sent with its own
/// script and not the page's, so this file needs one.
fn simulation_worker(path: &str) -> bool {
    hashed_name(path) && path.contains("/simulation_worker-")
}

/// [`public_cache_control`] for a file of the build: in production a file
/// with a [`hashed_name`] never changes.
fn build_cache_control(path: &str) -> Option<&'static str> {
    if site::production() && hashed_name(path) {
        Some("public, max-age=31536000, immutable")
    } else {
        public_cache_control()
    }
}

/// `Rack::Mime.mime_type` for the files a build holds; anything else is
/// plain text, as Rails answers.
pub(super) fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit_once('.').map_or("", |(_, ext)| ext);
    match ext.to_ascii_lowercase().as_str() {
        "wasm" => "application/wasm",
        "js" | "mjs" => "text/javascript",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "css" => "text/css",
        "html" | "htm" => "text/html",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/vnd.microsoft.icon",
        _ => "text/plain",
    }
}

/// The types it looks for `.br` and `.gz` copies of:
/// `ActionDispatch::FileHandler`'s defaults, plus wasm and JSON.
pub(super) fn compressible(content_type: &str) -> bool {
    content_type.starts_with("text/")
        || matches!(
            content_type,
            "application/javascript" | "application/wasm" | "application/json" | "image/svg+xml"
        )
}

/// Whether `Accept-Encoding` names `encoding`, by word as Rails matches it.
pub(super) fn accepts(headers: &HeaderMap, encoding: &str) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|entry| entry.split(';').next())
        .flat_map(|name| name.split(|c: char| !c.is_ascii_alphanumeric() && c != '_'))
        .any(|word| word.eq_ignore_ascii_case(encoding))
}

/// Whether `If-None-Match` names `etag`, by weak comparison as RFC 9110
/// asks for GET.
pub(super) fn if_none_match(headers: &HeaderMap, etag: &str) -> bool {
    let bare = |tag: &str| tag.trim().trim_start_matches("W/").to_string();
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|tag| tag.trim() == "*" || bare(tag) == bare(etag))
}

/// `GET /client/*path`: a file of the build, as Rails' static file server
/// sends `public/client`, with a `.br` or `.gz` copy when there is one and
/// the browser takes it.
async fn asset(Path(path): Path<String>, headers: HeaderMap) -> Response {
    if !safe_path(&path) {
        return ApiError::not_found().into_response();
    }
    let file = dist().join(&path);
    let content_type = content_type(&path);
    let mut vary = false;
    let mut chosen = None;
    if compressible(content_type) {
        for (encoding, ext) in [("br", "br"), ("gzip", "gz")] {
            let candidate = PathBuf::from(format!("{}.{ext}", file.display()));
            if candidate.is_file() {
                vary = true;
                if accepts(&headers, encoding) {
                    chosen = Some((candidate, Some(encoding)));
                    break;
                }
            }
        }
    }
    let Some((file, encoding)) = chosen.or_else(|| file.is_file().then_some((file, None))) else {
        return ApiError::not_found().into_response();
    };
    // The other files keep their names across builds (index.html,
    // site.html, version.json), so they are revalidated on every use.
    let etag = if hashed_name(&path) {
        None
    } else {
        let Ok(bytes) = tokio::fs::read(&file).await else {
            return ApiError::not_found().into_response();
        };
        let suffix = encoding.map_or(String::new(), |e| format!("-{e}"));
        Some(format!(
            "\"{}{suffix}\"",
            crate::auth::hex(&Sha256::digest(&bytes)[..8])
        ))
    };
    let mut response = match &etag {
        Some(etag) if if_none_match(&headers, etag) => StatusCode::NOT_MODIFIED.into_response(),
        _ => send_file(&file, &headers, content_type).await,
    };
    let status = response.status();
    if status != StatusCode::OK && status != StatusCode::NOT_MODIFIED {
        return response;
    }
    let out = response.headers_mut();
    if let Some(etag) = etag.as_deref().and_then(|e| HeaderValue::from_str(e).ok()) {
        out.insert(header::ETAG, etag);
        out.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    } else if let Some(cache) = build_cache_control(&path) {
        out.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    }
    // The web app's service worker answers for /:account_id/app as well as
    // /client, so it registers with scope "/".
    if path == "sw.js" {
        out.insert(
            header::HeaderName::from_static("service-worker-allowed"),
            HeaderValue::from_static("/"),
        );
    }
    if simulation_worker(&path) {
        out.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; script-src 'wasm-unsafe-eval'"),
        );
    }
    if status == StatusCode::NOT_MODIFIED {
        if vary {
            out.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
        }
        return response;
    }
    if vary {
        out.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    }
    if let Some(encoding) = encoding {
        out.insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
    }
    response
}

/// Path segments only: nothing that leaves the directory it is joined to.
pub(super) fn safe_path(path: &str) -> bool {
    path.split('/')
        .all(|segment| !matches!(segment, "" | "." | "..") && !segment.contains(['\\', '\0']))
}

/// A static file as `ActionDispatch::Static` sends it: its body, type,
/// length and `Last-Modified`, or 304 when `If-Modified-Since` equals that
/// time. A file that cannot be opened is this server's 404.
pub(super) async fn send_file(
    file: &std::path::Path,
    request: &HeaderMap,
    content_type: &'static str,
) -> Response {
    let Ok(opened) = tokio::fs::File::open(file).await else {
        return ApiError::not_found().into_response();
    };
    let Ok(metadata) = opened.metadata().await else {
        return ApiError::not_found().into_response();
    };
    if !metadata.is_file() {
        return ApiError::not_found().into_response();
    }
    let modified = metadata
        .modified()
        .map(|at| {
            DateTime::<Utc>::from(at)
                .format("%a, %d %b %Y %H:%M:%S GMT")
                .to_string()
        })
        .unwrap_or_default();
    let since = request
        .get(header::IF_MODIFIED_SINCE)
        .and_then(|v| v.to_str().ok());
    if !modified.is_empty() && since == Some(modified.as_str()) {
        return StatusCode::NOT_MODIFIED.into_response();
    }
    let mut response = Body::from_stream(ReaderStream::new(opened)).into_response();
    let out = response.headers_mut();
    if let Ok(value) = HeaderValue::from_str(&modified) {
        out.insert(header::LAST_MODIFIED, value);
    }
    out.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    out.insert(header::CONTENT_LENGTH, HeaderValue::from(metadata.len()));
    response
}
