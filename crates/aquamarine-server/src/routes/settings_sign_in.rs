//! `GET /settings/sign_in_methods`: what Settings lists as the person's
//! ways to sign in, and which providers it lets them disconnect.
//! Connecting and disconnecting happen on the browser routes
//! (`/session/github`, `/session/google`).
use aquamarine_core::api::settings::{LinkedProvider, SignInMethodList};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};

use super::sessions::{self, Provider, WaysIn};
use crate::auth::{Controller, Rule, Signed};
use crate::{ApiError, AppState};

pub struct SignInMethodsController;

impl Controller for SignInMethodsController {
    const PATH: &'static str = "settings/sign_in_methods";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/settings/sign_in_methods", get(show))
}

async fn show(
    ctx: Signed<SignInMethodsController>,
    State(state): State<AppState>,
) -> Result<Json<SignInMethodList>, ApiError> {
    let identity = ctx.session.identity_id;
    let mut conn = state.pool.acquire().await?;
    let (passkeys, github_login, github_linked, google_email, google_linked): (
        i64,
        Option<String>,
        bool,
        Option<String>,
        bool,
    ) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM passkeys WHERE identity_id = $1), \
         github_login, github_id IS NOT NULL, google_email, google_sub IS NOT NULL \
         FROM identities WHERE id = $1",
    )
    .bind(identity)
    .fetch_one(&mut *conn)
    .await?;
    let ways = WaysIn::of(&mut conn, identity).await?;
    let provider = |provider: Provider, linked: bool, account: Option<String>| LinkedProvider {
        offered: provider.offered(),
        linked,
        account: account.filter(|_| linked),
        can_disconnect: linked && ways.without(provider),
    };
    Ok(Json(SignInMethodList {
        email_address: ctx.email_address,
        email_codes: sessions::mail_configured(),
        passkeys,
        github: provider(Provider::Github, github_linked, github_login),
        google: provider(Provider::Google, google_linked, google_email),
    }))
}
