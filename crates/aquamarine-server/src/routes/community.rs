//! The community extension index: `/extensions/*` serves the files in
//! `community/` (Rails' `public/extensions` links to it), the index, each
//! entry's manifest.json and main file, as Rails' static file server does,
//! with the CORS headers config/initializers/cors.rb adds to them. The
//! folder is read from `AQUAMARINE_COMMUNITY_DIR` (default `community`) on
//! each request.
use std::path::PathBuf;

use axum::Router;
use axum::extract::Path;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use super::web_app::{content_type, safe_path, send_file};
use crate::{ApiError, AppState, site};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/extensions/{*path}", get(file))
        .method_not_allowed_fallback(super::not_found)
}

fn dir() -> PathBuf {
    std::env::var("AQUAMARINE_COMMUNITY_DIR")
        .unwrap_or_else(|_| "community".into())
        .into()
}

/// `config.public_file_server.headers` for the environment; development
/// sets none unless `rails dev:cache` is on.
fn cache_control() -> Option<&'static str> {
    match site::environment().as_str() {
        "production" => Some("public, max-age=31556952"),
        "test" => Some("public, max-age=3600"),
        _ => None,
    }
}

/// `GET /extensions/*path`.
async fn file(Path(path): Path<String>, headers: HeaderMap) -> Response {
    let mut response = if safe_path(&path) {
        send_file(&dir().join(&path), &headers, content_type(&path)).await
    } else {
        ApiError::not_found().into_response()
    };
    let ok = response.status().is_success();
    let out = response.headers_mut();
    if ok && let Some(cache) = cache_control() {
        out.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    }
    // rack-cors: `origins "*"`, GET and OPTIONS, no credentials.
    if headers.contains_key(header::ORIGIN) {
        out.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
        out.insert(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            HeaderValue::from_static("GET, OPTIONS"),
        );
        out.insert(
            header::ACCESS_CONTROL_MAX_AGE,
            HeaderValue::from_static("7200"),
        );
    }
    out.append(header::VARY, HeaderValue::from_static("Origin"));
    response
}
