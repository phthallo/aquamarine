//! Cross-origin access, as Rails' config/initializers/cors.rb set it up with
//! rack-cors: any origin, no credentials, for the API, the extension files,
//! the MCP endpoint and `/version`. The desktop app and the browser
//! extension call these from their own origins. Other paths get no CORS
//! headers.
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

const EXPOSE: &str = "X-Aquamarine-Cursor, Content-Disposition, x-request-id, x-aquamarine-version, WWW-Authenticate";

/// The allowed methods for a path, or `None` when it is not shared.
/// rack-cors compiles `/api/*` to `^/api/?(.*?)$`, a plain prefix.
fn methods(path: &str) -> Option<&'static str> {
    if path.starts_with("/api") {
        Some("GET, POST, PATCH, PUT, DELETE, OPTIONS")
    } else if path.starts_with("/extensions") {
        Some("GET, OPTIONS")
    } else if path == "/mcp" {
        Some("GET, POST, DELETE, OPTIONS")
    } else if path.starts_with("/.well-known/oauth-") {
        Some("GET, OPTIONS")
    } else if path == "/oauth/token" || path == "/oauth/register" {
        Some("POST, OPTIONS")
    } else if path == "/version" {
        Some("GET, OPTIONS")
    } else {
        None
    }
}

fn shared_headers(out: &mut HeaderMap, methods: &'static str) {
    for (name, value) in [
        (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        (header::ACCESS_CONTROL_ALLOW_METHODS, methods),
        (header::ACCESS_CONTROL_EXPOSE_HEADERS, EXPOSE),
        (header::ACCESS_CONTROL_MAX_AGE, "7200"),
    ] {
        // rack-cors lets the app's own value win.
        out.entry(name).or_insert(HeaderValue::from_static(value));
    }
}

pub async fn cors(request: Request, next: Next) -> Response {
    let path = request.uri().path().to_owned();
    let allowed = methods(&path);
    let has_origin = request.headers().contains_key(header::ORIGIN);
    let asked = request
        .headers()
        .get(header::ACCESS_CONTROL_REQUEST_METHOD)
        .and_then(|v| v.to_str().ok())
        .map(str::to_ascii_uppercase);

    // A preflight never reaches the routes: 200 with the CORS headers when
    // the path allows the method, and without them otherwise.
    if has_origin
        && request.method() == Method::OPTIONS
        && let Some(asked) = asked
    {
        let mut response = StatusCode::OK.into_response();
        if let Some(allowed) = allowed
            && allowed.split(", ").any(|m| m == asked)
        {
            let out = response.headers_mut();
            shared_headers(out, allowed);
            // `headers: :any` echoes what the browser asked for.
            if let Some(requested) = request
                .headers()
                .get(header::ACCESS_CONTROL_REQUEST_HEADERS)
            {
                out.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, requested.clone());
            }
        }
        return response;
    }

    let mut response = next.run(request).await;
    if let Some(allowed) = allowed {
        let out = response.headers_mut();
        if has_origin {
            shared_headers(out, allowed);
        }
        let varies = out
            .get_all(header::VARY)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .any(|v| v.trim().eq_ignore_ascii_case("origin"));
        if !varies {
            out.append(header::VARY, HeaderValue::from_static("Origin"));
        }
    }
    response
}
