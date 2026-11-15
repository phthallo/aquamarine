//! The Slint web app (`AppController` with `AQUAMARINE_WEB_CLIENT=slint`):
//! `/:account_id/app` and its deep links serve the build's index.html with a
//! "Web app" device token in it, and `/app-assets` serves the build's hashed
//! files (config/initializers/web_client.rb). The build is read from
//! `AQUAMARINE_WEB_DIST` (default `clients/web/dist`) on each request, so the
//! client can be rebuilt without restarting the server.
use std::path::PathBuf;
use std::sync::LazyLock;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use regex::Regex;
use sha2::{Digest, Sha256};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use super::home::nonce;
use super::integrations::member;
use crate::browser::{Browser, html, redirect};
use crate::{ApiError, AppState, auth, time, token};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{account_id}/app", get(show))
        .route("/{account_id}/app/{*rest}", get(show_route))
        .route("/app-assets/{*path}", get(asset))
        .method_not_allowed_fallback(super::not_found)
}

/// The tag the build's page starts its module script with; the boot JSON
/// goes in front of it and the script gets the nonce.
const MODULE_SCRIPT: &str = r#"<script type="module">"#;
/// `1.year.to_i`, as the Rails middleware sends it.
const ASSET_CACHE: &str = "public, max-age=31556952, immutable";

/// Whether `/:account_id/app` serves the Slint build (`Aquamarine.web_client`).
/// The Solid build is not ported, so without it the route is not found.
fn slint() -> bool {
    std::env::var("AQUAMARINE_WEB_CLIENT").is_ok_and(|v| v == "slint")
}

fn dist() -> PathBuf {
    std::env::var("AQUAMARINE_WEB_DIST")
        .unwrap_or_else(|_| "clients/web/dist".into())
        .into()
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
    if !slint() {
        return ApiError::not_found().into_response();
    }
    let r: Result<Response, ApiError> = async {
        let Some(identity) = b.signed_in.as_ref().map(|s| s.identity_id) else {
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
                b.flash("alert", "That workspace is not available.");
                return Ok(redirect("/accounts"));
            }
        };
        let page = std::fs::read_to_string(dist().join("index.html")).ok();
        let Some(page) = page.filter(|p| p.contains(MODULE_SCRIPT)) else {
            return Ok((
                StatusCode::SERVICE_UNAVAILABLE,
                [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
                "The web app is not built. Run script/web-build.sh.",
            )
                .into_response());
        };
        let token = web_app_token(&state, &b, identity).await?;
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
            r#"{{"server":{},"token":{},"account":{}{flash}}}"#,
            serde_json::Value::String(b.base_url()),
            serde_json::Value::String(token),
            serde_json::Value::String(account.to_string()),
        );
        let nonce = nonce();
        let csrf = format!(
            "<meta name=\"csrf-param\" content=\"authenticity_token\" />\n<meta name=\"csrf-token\" content=\"{}\" />",
            b.csrf_token()
        );
        let body = page.replacen("<head>", &format!("<head>{csrf}"), 1).replacen(
            MODULE_SCRIPT,
            &format!(
                "<script type=\"application/json\" id=\"boot\">{}</script>\n<script type=\"module\" nonce=\"{nonce}\">",
                json_escape(&boot)
            ),
            1,
        );
        let mut response = html(body);
        let headers = response.headers_mut();
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        if let Ok(value) = HeaderValue::from_str(&policy(&page, &nonce)) {
            headers.insert(header::CONTENT_SECURITY_POLICY, value);
        }
        Ok(response)
    }
    .await;
    b.finish(r)
}

/// `identity.sessions.devices.find_or_create_by!(name: "Web app")`.
async fn web_app_token(state: &AppState, b: &Browser, identity: Uuid) -> Result<String, ApiError> {
    let found: Option<String> = sqlx::query_scalar(
        "SELECT token FROM sessions WHERE identity_id = $1 AND kind = 'device' AND name = $2 LIMIT 1",
    )
    .bind(identity)
    .bind(auth::WEB_APP_NAME)
    .fetch_optional(&state.pool)
    .await?;
    if let Some(token) = found {
        return Ok(token);
    }
    let token = token::secure_token(36)?;
    sqlx::query(
        "INSERT INTO sessions (identity_id, token, kind, name, user_agent, ip_address, created_at, updated_at) \
         VALUES ($1, $2, 'device', $3, $4, $5, $6, $6)",
    )
    .bind(identity)
    .bind(&token)
    .bind(auth::WEB_APP_NAME)
    .bind(&b.user_agent)
    .bind(b.ip.map(|ip| ip.to_string()))
    .bind(time::now())
    .execute(&state.pool)
    .await?;
    Ok(token)
}

/// `ERB::Util.json_escape`, over JSON whose strings ActiveSupport already
/// wrote with `<`, `>` and `&` escaped.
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

/// The page's policy: wasm compiles, only this server is reached, and the
/// page's own `<style>` blocks are allowed by hash so a style nonce does not
/// turn off the canvas's CSSOM writes.
fn policy(page: &str, nonce: &str) -> String {
    static STYLE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?s)<style>(.*?)</style>").expect("a valid pattern"));
    let styles: String = STYLE
        .captures_iter(page)
        .map(|c| format!(" 'sha256-{}'", STANDARD.encode(Sha256::digest(&c[1]))))
        .collect();
    format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-{nonce}'; connect-src 'self'; \
         img-src 'self' data: blob:; style-src 'self'{styles}; font-src 'self'; object-src 'none'; \
         base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    )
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

/// The types that have `.br` and `.gz` copies next to them.
fn compressible(content_type: &str) -> bool {
    matches!(
        content_type,
        "application/wasm" | "text/javascript" | "font/ttf"
    )
}

/// Whether `Accept-Encoding` names `encoding`, by word as Rails matches it.
fn accepts(headers: &HeaderMap, encoding: &str) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|entry| entry.split(';').next())
        .flat_map(|name| name.split(|c: char| !c.is_ascii_alphanumeric() && c != '_'))
        .any(|word| word.eq_ignore_ascii_case(encoding))
}

/// `GET /app-assets/*path`: a file of the build, as its `.br` or `.gz` copy
/// when the browser takes one.
async fn asset(Path(path): Path<String>, headers: HeaderMap) -> Response {
    if !safe_path(&path) {
        return ApiError::not_found().into_response();
    }
    let file = dist().join("app-assets").join(&path);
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
    let mut response = send_file(&file, &headers, content_type).await;
    if response.status() != StatusCode::OK {
        return response;
    }
    let out = response.headers_mut();
    out.insert(header::CACHE_CONTROL, HeaderValue::from_static(ASSET_CACHE));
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
