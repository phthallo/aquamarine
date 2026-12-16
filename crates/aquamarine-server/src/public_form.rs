//! What the forms anyone can post without signing in share: requests for an
//! account and the homepage's launch list. Both answer every address the
//! same, so neither shows which addresses it already holds.
use std::net::IpAddr;
use std::time::Duration;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

use crate::AppState;
use crate::params::Params;

/// A field people never see. A value in it came from a script filling in
/// every field, so the post is answered as if it worked and nothing is kept.
pub(crate) const HONEYPOT: &str = "website";

pub(crate) const HONEYPOT_FIELD: &str = r#"<input class="sr-only" type="text" name="website" value="" tabindex="-1" autocomplete="off" aria-hidden="true">"#;

/// `rate_limit to: 10, within: 3.minutes` per IP, counted under `name`:
/// the 429 once a visitor is past it.
pub(crate) fn limited(
    state: &AppState,
    name: &'static str,
    ip: Option<IpAddr>,
) -> Option<Response> {
    state
        .rate_limits
        .exceeded(name, ip, 10, Duration::from_secs(180))
        .then(|| StatusCode::TOO_MANY_REQUESTS.into_response())
}

/// Whether the honeypot field was filled in.
pub(crate) fn caught(params: &Params) -> bool {
    !params.text(HONEYPOT).trim().is_empty()
}
