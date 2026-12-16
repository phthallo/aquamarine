//! Requests for an account while sign-ups are closed, from the apps: the
//! signed-in identity's own (`/access_request`), and a typed address from
//! someone not signed in (`/access_requests`). The web pages for the same
//! are in `sign_in.rs`.
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;

use crate::auth::{Controller, Rule, Signed, Visitor};
use crate::params::{self, Params};
use crate::signups::{self, Access, Refused};
use crate::{ApiError, AppState, public_form};

pub struct AccessRequestsController;

impl Controller for AccessRequestsController {
    const PATH: &'static str = "access_requests";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/access_request", post(create_own).get(show))
        .route("/access_requests", post(create))
}

/// `GET /access_request`: whether the signed-in identity may make its
/// account, and the address a request from it would name. `status` is
/// `admitted`, `pending` or `closed`.
async fn show(
    ctx: Signed<AccessRequestsController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    let status = if ctx.user.is_some() {
        Access::Admitted
    } else {
        let mut conn = state.pool.acquire().await?;
        signups::access(&mut conn, &ctx.email_address).await?
    };
    Ok(Json(json!({ "status": status.name(), "email": ctx.email_address })).into_response())
}

fn note(params: &Params) -> String {
    params
        .get("note")
        .filter(|v| params::present(v))
        .map(params::to_s)
        .unwrap_or_default()
}

fn refused(why: Refused) -> ApiError {
    let message = match why {
        Refused::Invalid => crate::routes::sessions::EMAIL_INVALID.to_string(),
        Refused::NoteTooLong => format!(
            "Note is too long (maximum is {} characters)",
            signups::NOTE_MAX
        ),
    };
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

/// `POST /access_request`: a request from the signed-in identity, whose
/// address sign-in proved. Answers the new `status`.
async fn create_own(
    ctx: Signed<AccessRequestsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    if ctx.user.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "profile already set up",
        ));
    }
    let mut tx = state.pool.begin().await?;
    signups::request(&mut tx, &ctx.email_address, &note(&params), true)
        .await?
        .map_err(refused)?;
    let status = signups::access(&mut tx, &ctx.email_address).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "status": status.name(), "email": ctx.email_address })),
    )
        .into_response())
}

/// `POST /access_requests`: a typed address, from someone not signed in.
/// Every valid address gets the same answer, whether or not it has an
/// account or a request.
async fn create(
    visitor: Visitor,
    State(state): State<AppState>,
    params: Result<Params, ApiError>,
) -> Result<Response, ApiError> {
    if let Some(refused) = public_form::limited(&state, "access_requests", visitor.ip) {
        return Ok(refused);
    }
    let params = params?;
    let email = params::to_s(params.require("email_address")?);
    if public_form::caught(&params) {
        return Ok(StatusCode::ACCEPTED.into_response());
    }
    let mut tx = state.pool.begin().await?;
    signups::request(&mut tx, &email, &note(&params), false)
        .await?
        .map_err(refused)?;
    tx.commit().await?;
    Ok(StatusCode::ACCEPTED.into_response())
}
