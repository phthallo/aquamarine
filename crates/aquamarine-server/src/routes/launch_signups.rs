//! `POST /launch_signups`: the homepage's "Notify me" form. A 404 unless an
//! operator has turned the form on from Server stats. Every valid address gets the same
//! answer, whether or not it is already on the list.
//!
//! The homepage sends it with `fetch` and `Accept: application/json`, which
//! gets 202, or 422 for an address that is not one. Without scripts the form
//! posts as usual and comes back to the homepage with `launch=thanks` or
//! `launch=invalid` and `at`, the form it came from.
use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;

use crate::browser::{Browser, redirect};
use crate::params::Params;
use crate::routes::sessions::EMAIL_INVALID;
use crate::{ApiError, AppState, launch_signups, public_form};

pub fn router() -> Router<AppState> {
    Router::new().route("/launch_signups", post(create))
}

/// The homepage's two forms: the hero's and the closing band's.
pub(crate) const PLACES: [&str; 2] = ["hero", "close"];

async fn create(
    mut b: Browser,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Response {
    let r = async {
        let mut conn = state.pool.acquire().await?;
        if !launch_signups::enabled(&mut conn).await? {
            return Err(ApiError::not_found());
        }
        if let Some(refused) = public_form::limited(&state, "launch_signups", b.ip) {
            return Ok(refused);
        }
        let params = params?;
        let stored = public_form::caught(&params)
            || launch_signups::add(&mut conn, &params.text("email_address")).await?;
        if b.wants_json() {
            return if stored {
                Ok(StatusCode::ACCEPTED.into_response())
            } else {
                Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    EMAIL_INVALID,
                ))
            };
        }
        let at = params.text("at");
        let at = PLACES.iter().find(|p| **p == at).unwrap_or(&PLACES[0]);
        let outcome = if stored { "thanks" } else { "invalid" };
        Ok(redirect(&format!("/?launch={outcome}&at={at}#launch-{at}")))
    }
    .await;
    b.finish(r)
}
