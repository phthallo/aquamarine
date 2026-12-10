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
/// `request.base_url` read them, or [`origin`] without a valid Host header.
/// Pages put the host into templates that are substituted again, so a
/// host holding `{` or `}` could expand into placeholders.
pub fn request_origin(headers: &HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let valid = |h: &&str| {
        !h.is_empty()
            && h.len() <= 255
            && h.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b".-_:[]".contains(&c))
    };
    let Some(host) = header("host").filter(valid) else {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn with_host(host: &str) -> String {
        let mut headers = HeaderMap::new();
        headers.insert("host", host.parse().unwrap());
        request_origin(&headers)
    }

    #[test]
    fn request_origin_uses_only_plain_hosts() {
        assert_eq!(
            with_host("notes.example.com:8080"),
            "http://notes.example.com:8080"
        );
        assert_eq!(with_host("[::1]:3000"), "http://[::1]:3000");
        assert_eq!(
            with_host("aquamarine_app:8080"),
            "http://aquamarine_app:8080"
        );
        for hostile in ["a{origin}{host}", "a\"><b>", "a b", &"a".repeat(256)] {
            assert_eq!(with_host(hostile), origin(), "{hostile}");
        }
    }
}
