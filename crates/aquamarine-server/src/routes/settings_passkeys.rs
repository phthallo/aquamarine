//! `/settings/passkeys` (`Api::V1::Settings::PasskeysController`).
//! Registration is two requests: `options` answers the WebAuthn creation
//! options and a `challenge_token` signed as Rails'
//! `message_verifier("webauthn_registration")` signs it, and `create` takes
//! the attestation back with that token.
use std::time::Duration;

use aquamarine_core::api::settings::Passkey;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::verifier::Verifier;
use crate::webauthn::{self, Refusal, RelyingParty};
use crate::{ApiError, AppState, time};

pub struct PasskeysController;

impl Controller for PasskeysController {
    const PATH: &'static str = "settings/passkeys";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/passkeys", get(index).post(create))
        .route("/settings/passkeys/options", post(options))
        .route(
            "/settings/passkeys/{id}",
            patch(update).put(update).delete(destroy),
        )
}

const CHALLENGE_LIFETIME: Duration = Duration::from_secs(5 * 60);
const PURPOSE: &str = "webauthn_registration";
const NAME_MAX: usize = 80;

fn serialize(row: &PgRow, zone: Tz) -> Result<Passkey, sqlx::Error> {
    Ok(Passkey {
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        name: row
            .try_get::<Option<String>, _>("name")?
            .unwrap_or_default(),
        created_at: time::json(row.try_get("created_at")?, zone),
    })
}

/// `name.presence || "Passkey"`.
fn name(value: Option<&Value>) -> String {
    value
        .and_then(params::string)
        .filter(|n| !params::blank(n))
        .unwrap_or_else(|| "Passkey".into())
}

/// `Passkey`'s validations that a request can fail, in Rails' order.
fn validate(external_id_blank: bool, name: &str) -> Result<(), ApiError> {
    let mut errors = Vec::new();
    if external_id_blank {
        errors.push("External can't be blank".to_string());
    }
    if name.chars().count() > NAME_MAX {
        errors.push(format!(
            "Name is too long (maximum is {NAME_MAX} characters)"
        ));
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(params::invalid(&errors))
    }
}

async fn find(conn: &mut PgConnection, identity: Uuid, id: &str) -> Result<PgRow, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query("SELECT id, name, created_at FROM passkeys WHERE identity_id = $1 AND id = $2")
        .bind(identity)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)
}

async fn index(
    ctx: Ctx<PasskeysController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Passkey>>, ApiError> {
    let rows = sqlx::query(
        "SELECT id, name, created_at FROM passkeys WHERE identity_id = $1 ORDER BY created_at",
    )
    .bind(ctx.session.identity_id)
    .fetch_all(&state.pool)
    .await?;
    let passkeys = rows
        .iter()
        .map(|row| serialize(row, ctx.zone))
        .collect::<Result<_, _>>()?;
    Ok(Json(passkeys))
}

/// `POST /settings/passkeys/options`: `Passkey.registration_options` as
/// webauthn-ruby writes them, with the signed challenge.
async fn options(
    ctx: Ctx<PasskeysController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let exclude: Vec<String> =
        sqlx::query_scalar("SELECT external_id FROM passkeys WHERE identity_id = $1")
            .bind(ctx.session.identity_id)
            .fetch_all(&state.pool)
            .await?;
    let rp = RelyingParty::current();
    let challenge = webauthn::new_challenge().map_err(|_| {
        tracing::error!("no system randomness for a passkey challenge");
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
    })?;
    let token =
        Verifier::new(PURPOSE).generate(Value::String(challenge.clone()), CHALLENGE_LIFETIME);
    let user_id = Sha256::digest(format!("aquamarine-passkey-{}", ctx.session.identity_id));
    let user_id: String = user_id.iter().map(|b| format!("{b:02x}")).collect();
    let params: Vec<Value> = webauthn::ALGORITHMS
        .iter()
        .map(|alg| json!({ "type": "public-key", "alg": alg }))
        .collect();
    let exclude: Vec<Value> = exclude
        .into_iter()
        .map(|id| json!({ "type": "public-key", "id": id }))
        .collect();
    Ok(Json(json!({
        "challenge": challenge,
        "timeout": webauthn::TIMEOUT_MS,
        "extensions": {},
        "rp": { "name": webauthn::RP_NAME, "id": rp.id },
        "user": { "name": ctx.email_address, "id": user_id, "displayName": ctx.user.name },
        "pubKeyCredParams": params,
        "authenticatorSelection": { "residentKey": "preferred", "userVerification": "preferred" },
        "excludeCredentials": exclude,
        "challenge_token": token,
    })))
}

async fn create(
    ctx: Ctx<PasskeysController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Passkey>), ApiError> {
    let challenge = Verifier::new(PURPOSE).verified(&params.text("challenge_token"));
    let challenge = match challenge {
        None | Some(Value::Null) | Some(Value::Bool(false)) => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "The registration request expired. Start again.",
            ));
        }
        Some(Value::String(challenge)) => challenge,
        Some(_) => {
            tracing::error!("a signed passkey challenge is not a string");
            return Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal error",
            ));
        }
    };
    let credential = params.require("credential")?;
    if !credential.is_object() {
        tracing::error!("a passkey credential is not an object");
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal error",
        ));
    }
    let registered = webauthn::register(&RelyingParty::current(), credential, &challenge).map_err(
        |refusal| match refusal {
            Refusal::Error(message) => ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("Registration failed: {message}"),
            ),
            Refusal::Crash(why) => {
                tracing::error!("passkey registration raised: {why}");
                ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
            }
        },
    )?;
    let name = name(params.get("name"));
    validate(params::blank(&registered.external_id), &name)?;
    let now = time::now();
    // A credential stored before (or a replay of this registration) breaks
    // the unique index on external_id, which Rails answers with a 500.
    let row = sqlx::query(
        "INSERT INTO passkeys (identity_id, external_id, public_key, sign_count, name, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id, name, created_at",
    )
    .bind(ctx.session.identity_id)
    .bind(&registered.external_id)
    .bind(&registered.public_key)
    .bind(registered.sign_count)
    .bind(&name)
    .bind(now)
    .fetch_one(&state.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(serialize(&row, ctx.zone)?)))
}

/// `PATCH` and `PUT /settings/passkeys/:id`.
async fn update(
    ctx: Ctx<PasskeysController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Passkey>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.session.identity_id, &id).await?;
    let name = name(Some(params.require("name")?));
    validate(false, &name)?;
    let row = if before.try_get::<Option<String>, _>("name")?.as_deref() == Some(name.as_str()) {
        before
    } else {
        sqlx::query(
            "UPDATE passkeys SET name = $2, updated_at = $3 WHERE id = $1 RETURNING id, name, created_at",
        )
        .bind(before.try_get::<Uuid, _>("id")?)
        .bind(&name)
        .bind(time::now())
        .fetch_one(&mut *tx)
        .await?
    };
    tx.commit().await?;
    Ok(Json(serialize(&row, ctx.zone)?))
}

async fn destroy(
    ctx: Ctx<PasskeysController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let row = find(&mut tx, ctx.session.identity_id, &id).await?;
    sqlx::query("DELETE FROM passkeys WHERE id = $1")
        .bind(row.try_get::<Uuid, _>("id")?)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
