//! The build's version and request ids. The Image workflow sets
//! `AQUAMARINE_GIT_SHA` and `AQUAMARINE_BUILT_AT` when it compiles the
//! server, and `AQUAMARINE_RELEASE_TAG` when it builds from a release tag;
//! a local build reports commit "dev".
use axum::Json;
use axum::extract::Request;
use axum::http::{HeaderName, HeaderValue, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use uuid::Uuid;

use crate::routes::web_app;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The source repository, which the site links for source, issues and
/// releases.
pub const REPO: &str = "https://github.com/phthallo/aquamarine";

const X_REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");
const X_VERSION: HeaderName = HeaderName::from_static("x-aquamarine-version");

/// The commit's first 7 characters, as the client shows its own.
pub fn commit() -> &'static str {
    match full_commit() {
        Some(sha) => sha.get(..7).unwrap_or(sha),
        None => "dev",
    }
}

pub fn full_commit() -> Option<&'static str> {
    option_env!("AQUAMARINE_GIT_SHA").filter(|sha| !sha.is_empty())
}

/// The release tag the build was made from, such as `v0.2.0`.
pub fn release_tag() -> Option<&'static str> {
    option_env!("AQUAMARINE_RELEASE_TAG").filter(|tag| !tag.is_empty())
}

fn built_at() -> Option<&'static str> {
    option_env!("AQUAMARINE_BUILT_AT").filter(|at| !at.is_empty())
}

/// `GET /version`: this server's build and the commit of the web app build
/// it serves, which the Image workflow may reuse from an earlier commit.
pub async fn show() -> Response {
    let web_commit = tokio::fs::read(web_app::dist().join("version.json"))
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|v| v.get("commit").and_then(Value::as_str).map(str::to_string));
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "version": VERSION,
            "commit": commit(),
            "built_at": built_at(),
            "web_commit": web_commit,
        })),
    )
        .into_response()
}

/// Gives every request an `x-request-id`, the caller's when it is a plain
/// token, and answers it in the response with the server's version.
pub async fn request_id(mut request: Request, next: Next) -> Response {
    let id = request
        .headers()
        .get(&X_REQUEST_ID)
        .and_then(|v| v.to_str().ok())
        .filter(|v| plain_id(v))
        .and_then(|v| HeaderValue::from_str(v).ok())
        .unwrap_or_else(|| {
            HeaderValue::from_str(&Uuid::new_v4().to_string()).expect("a uuid is a header value")
        });
    request.headers_mut().insert(X_REQUEST_ID, id.clone());
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(X_REQUEST_ID, id);
    headers.insert(X_VERSION, version_header().clone());
    response
}

fn version_header() -> &'static HeaderValue {
    static VALUE: std::sync::LazyLock<HeaderValue> = std::sync::LazyLock::new(|| {
        HeaderValue::from_str(&format!("{VERSION}+{}", commit()))
            .expect("the version is a header value")
    });
    &VALUE
}

/// Logged and echoed as is, so only short ids of safe characters pass.
fn plain_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}
