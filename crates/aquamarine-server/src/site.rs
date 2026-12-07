//! `Aquamarine.host` and `Aquamarine.origin` (lib/aquamarine.rb), from
//! `AQUAMARINE_SCHEME`, `AQUAMARINE_HOST` and `AQUAMARINE_PORT` with Rails'
//! defaults: http, localhost and 3000, or https and no port in production.
//! An empty port leaves it out.
use axum::http::HeaderMap;

use crate::params;

/// `AQUAMARINE_ENV`, Rust's `RAILS_ENV`: production, development (the
/// default) or test.
pub fn environment() -> String {
    std::env::var("AQUAMARINE_ENV").unwrap_or_else(|_| "development".into())
}

pub fn production() -> bool {
    environment() == "production"
}

/// Whether the server runs as the test environment, as the contract suite
/// runs it. A production server never does.
pub fn test() -> bool {
    environment() == "test"
}

pub fn host() -> String {
    std::env::var("AQUAMARINE_HOST").unwrap_or_else(|_| "localhost".into())
}

/// `AQUAMARINE_PUBLIC_IPV4`: the address a bare custom domain's `A` record
/// points at. Unset, blank or not an IPv4 address reads as none.
pub fn public_ipv4() -> Option<std::net::Ipv4Addr> {
    std::env::var("AQUAMARINE_PUBLIC_IPV4")
        .ok()?
        .trim()
        .parse()
        .ok()
}

/// `AQUAMARINE_PUBLIC_IPV6`, as [`public_ipv4`] for the `AAAA` record.
pub fn public_ipv6() -> Option<std::net::Ipv6Addr> {
    std::env::var("AQUAMARINE_PUBLIC_IPV6")
        .ok()?
        .trim()
        .parse()
        .ok()
}

/// The scheme and host the client reached, as Rails' URL helpers and
/// `request.base_url` read them, or [`origin`] without a Host header.
pub fn request_origin(headers: &HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let Some(host) = header("host").filter(|h| !h.is_empty()) else {
        return origin();
    };
    let https = header("x-forwarded-proto")
        .and_then(|p| p.split(',').next())
        .is_some_and(|p| p.trim().eq_ignore_ascii_case("https"));
    format!("{}://{host}", if https { "https" } else { "http" })
}

/// Production defaults to https with no port, as Rails does.
pub fn origin() -> String {
    let production = production();
    let scheme = std::env::var("AQUAMARINE_SCHEME")
        .unwrap_or_else(|_| if production { "https" } else { "http" }.into());
    let host = host();
    let port = std::env::var("AQUAMARINE_PORT")
        .unwrap_or_else(|_| if production { "" } else { "3000" }.into());
    let default_port = (scheme == "https" && port == "443") || (scheme == "http" && port == "80");
    if params::blank(&port) || default_port {
        format!("{scheme}://{host}")
    } else {
        format!("{scheme}://{host}:{port}")
    }
}
