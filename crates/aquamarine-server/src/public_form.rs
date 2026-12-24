//! What the forms anyone can post without signing in share: requests for an
//! account and the homepage's launch list. Both answer every address the
//! same, so neither shows which addresses it already holds. Also what a
//! visitor sends through a published note: a booking request or a form's
//! answers.
pub(crate) mod booking;
pub(crate) mod form;

use std::net::IpAddr;
use std::time::Duration;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};

use crate::params::Params;
use crate::{ApiError, AppState, params};

/// The kinds a note may be published as besides itself.
pub(crate) const VISITOR_KINDS: &[&str] = &[booking::KIND, form::KIND, GALLERY];

/// A note whose embedded images show as a grid after its text. It takes no
/// visitor input and has no settings.
pub(crate) const GALLERY: &str = "gallery";

/// The publisher's settings for a note of `account` published as `kind`,
/// checked. `stored` when they are the ones the publication already has.
pub(crate) async fn options(
    conn: &mut sqlx::PgConnection,
    account: uuid::Uuid,
    kind: &str,
    sent: &Value,
    stored: bool,
) -> Result<Value, ApiError> {
    let empty = Map::new();
    let sent = sent.as_object().unwrap_or(&empty);
    match kind {
        booking::KIND => booking::Options::checked(sent).map_err(|e| params::invalid(&e)),
        form::KIND => form::checked(conn, account, sent, stored).await,
        _ => Ok(json!({})),
    }
}

/// A field people never see. A value in it came from a script filling in
/// every field, so the post is answered as if it worked and nothing is kept.
pub(crate) const HONEYPOT: &str = "website";

pub(crate) const HONEYPOT_FIELD: &str = r#"<input class="sr-only" type="text" name="website" value="" tabindex="-1" autocomplete="off" aria-hidden="true">"#;

/// `rate_limit to: 10, within: 3.minutes` per IP, counted under `name`:
/// the 429 once a visitor is past it. A published note's forms count each
/// page apart with [`limited_on`] as well.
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

/// Whether a visitor sent more than 5 posts to one published page in 10
/// minutes, or anyone sent more than 60, so neither one visitor nor many
/// can fill a member's Needs you or a collection from one page.
pub(crate) fn limited_on(
    state: &AppState,
    name: &'static str,
    ip: Option<IpAddr>,
    publication: uuid::Uuid,
) -> bool {
    let within = Duration::from_secs(600);
    state
        .rate_limits
        .exceeded_for(name, ip, Some(publication), 5, within)
        || state
            .rate_limits
            .exceeded_for(name, None, Some(publication), 60, within)
}

/// Whether the honeypot field was filled in.
pub(crate) fn caught(params: &Params) -> bool {
    !params.text(HONEYPOT).trim().is_empty()
}
