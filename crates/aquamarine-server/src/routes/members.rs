//! `/settings/members` and `/settings/invitations`
//! (`Api::V1::Settings::MembersController` and `InvitationsController`).
//! Both answer the whole member and invitation list. The invitation email
//! (`InvitationMailer.invite`) is not sent yet (see docs/server-routes.md).
use std::sync::LazyLock;

use axum::extract::{FromRequest, Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use regex::Regex;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct MembersController;

impl Controller for MembersController {
    const PATH: &'static str = "settings/members";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub struct InvitationsController;

impl Controller for InvitationsController {
    const PATH: &'static str = "settings/invitations";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/members", get(index))
        .route("/settings/members/{id}", delete(destroy_member))
        .route("/settings/invitations", post(invite))
        .route("/settings/invitations/{id}", delete(destroy_invitation))
}

/// `Membership` roles by their stored number.
const ROLES: &[&str] = &["member", "admin", "owner"];
const OWNER: i32 = 2;

/// `URI::MailTo::EMAIL_REGEXP`.
static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\A[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\z",
    )
    .unwrap()
});

/// `has_secure_token`'s alphabet (`SecureRandom.base58`).
const BASE58: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/// `Settings::BaseController#require_manager`: an admin or the owner.
async fn require_manager<C>(conn: &mut PgConnection, ctx: &Ctx<C>) -> Result<(), ApiError> {
    let role: Option<i32> =
        sqlx::query_scalar("SELECT role FROM memberships WHERE user_id = $1 AND account_id = $2")
            .bind(ctx.user.id)
            .bind(ctx.account.id)
            .fetch_optional(&mut *conn)
            .await?;
    if matches!(role, Some(1 | OWNER)) {
        Ok(())
    } else {
        Err(ApiError::forbidden("Only workspace admins can do that."))
    }
}

/// `Settings::BaseController#members_payload`.
async fn payload<C>(conn: &mut PgConnection, ctx: &Ctx<C>) -> Result<Value, ApiError> {
    let rows = sqlx::query(
        "SELECT m.id, m.role, m.user_id, m.created_at, u.name, i.email_address FROM memberships m \
         JOIN users u ON u.id = m.user_id JOIN identities i ON i.id = u.identity_id \
         WHERE m.account_id = $1 ORDER BY m.created_at",
    )
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut members = Vec::with_capacity(rows.len());
    for row in rows {
        let role: i32 = row.try_get("role")?;
        let user_id: Uuid = row.try_get("user_id")?;
        members.push(json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "role": usize::try_from(role).ok().and_then(|r| ROLES.get(r)),
            "user_id": user_id.to_string(),
            "created_at": time::json(row.try_get("created_at")?, ctx.zone),
            "name": row.try_get::<String, _>("name")?,
            "email_address": row.try_get::<String, _>("email_address")?,
            "you": user_id == ctx.user.id,
        }));
    }
    let rows = sqlx::query(
        "SELECT id, email_address, created_at FROM invitations \
         WHERE account_id = $1 AND accepted_at IS NULL ORDER BY created_at",
    )
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut invitations = Vec::with_capacity(rows.len());
    for row in rows {
        invitations.push(json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "email_address": row.try_get::<String, _>("email_address")?,
            "created_at": time::json(row.try_get("created_at")?, ctx.zone),
        }));
    }
    Ok(json!({ "members": members, "invitations": invitations }))
}

/// `GET /settings/members`: any member may list them.
async fn index(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(payload(&mut conn, &ctx).await?))
}

/// `Account#lock!` / `with_lock`: a re-key holds this row while it checks
/// who gets the new key.
async fn lock_account(conn: &mut PgConnection, account: Uuid) -> Result<(), ApiError> {
    sqlx::query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// `DELETE /settings/members/:id`. The member's collection keys go, and
/// each collection they held a key for is listed for re-keying
/// (`Membership` `after_destroy`).
async fn destroy_member(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    require_manager(&mut tx, &ctx).await?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(
        "SELECT m.role, u.identity_id FROM memberships m JOIN users u ON u.id = m.user_id \
         WHERE m.account_id = $1 AND m.id = $2",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if row.try_get::<i32, _>("role")? == OWNER {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "The owner cannot be removed.",
        ));
    }
    let identity: Uuid = row.try_get("identity_id")?;
    lock_account(&mut tx, account).await?;
    sqlx::query("DELETE FROM memberships WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let theirs = "account_id = $1 AND (identity_key_id IN (SELECT id FROM identity_keys WHERE identity_id = $2) \
                  OR session_id IN (SELECT id FROM sessions WHERE identity_id = $2))";
    let held = sqlx::query(&format!(
        "SELECT DISTINCT extension_id, collection FROM collection_keys WHERE {theirs}"
    ))
    .bind(account)
    .bind(identity)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query(&format!("DELETE FROM collection_keys WHERE {theirs}"))
        .bind(account)
        .bind(identity)
        .execute(&mut *tx)
        .await?;
    let mut rekey: Value =
        sqlx::query_scalar("SELECT collections_to_rekey FROM accounts WHERE id = $1")
            .bind(account)
            .fetch_one(&mut *tx)
            .await?;
    let list = match &mut rekey {
        Value::Array(list) => list,
        other => {
            *other = json!([]);
            other.as_array_mut().expect("an array")
        }
    };
    // `|` keeps the listed ones first and adds each new pair once.
    for row in held {
        let pair = json!({
            "extension_id": row.try_get::<String, _>("extension_id")?,
            "collection": row.try_get::<String, _>("collection")?,
        });
        if !list.contains(&pair) {
            list.push(pair);
        }
    }
    // `update_columns`: no `updated_at`, no change row.
    sqlx::query("UPDATE accounts SET collections_to_rekey = $2 WHERE id = $1")
        .bind(account)
        .bind(&rekey)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /settings/invitations`: an address that already has a profile
/// joins straight away; any other gets a pending invitation.
async fn invite(
    ctx: Ctx<InvitationsController>,
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let account = ctx.account.id;
    {
        let mut conn = state.pool.acquire().await?;
        require_manager(&mut conn, &ctx).await?;
    }
    // Rails reads the body only once the manager check has passed.
    let params = Params::from_request(request, &state).await?;
    // `params.require`: absent or blank is a 400, but `false` passes.
    let email = match params.get("email_address") {
        Some(value) if params::present(value) || *value == Value::Bool(false) => {
            params::to_s(value)
        }
        _ => return Err(params::bad_request()),
    };
    let normalized = params::strip(&email).to_lowercase();
    let mut tx = state.pool.begin().await?;
    let user: Option<Uuid> = sqlx::query_scalar(
        "SELECT u.id FROM identities i JOIN users u ON u.identity_id = i.id WHERE i.email_address = $1",
    )
    .bind(&normalized)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(user) = user {
        // `Account#add_member`: `find_or_create_by!` under the account lock.
        lock_account(&mut tx, account).await?;
        let stamp = time::now();
        sqlx::query(
            "INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) \
             SELECT $1, $2, 0, $3, $3 WHERE NOT EXISTS \
             (SELECT 1 FROM memberships WHERE user_id = $1 AND account_id = $2)",
        )
        .bind(user)
        .bind(account)
        .bind(stamp)
        .execute(&mut *tx)
        .await?;
    } else {
        if params::blank(&normalized) || !EMAIL.is_match(&normalized) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "That email address does not look right.",
            ));
        }
        let stamp = time::now();
        sqlx::query(
            "INSERT INTO invitations (account_id, email_address, token, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $4)",
        )
        .bind(account)
        .bind(&normalized)
        .bind(secure_token()?)
        .bind(stamp)
        .execute(&mut *tx)
        .await?;
    }
    let out = payload(&mut tx, &ctx).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

/// `has_secure_token`: 24 base58 characters. Rails stores it as is, and
/// no route reads it back; an invitation is accepted by its email address.
fn secure_token() -> Result<String, ApiError> {
    let mut token = String::with_capacity(24);
    let mut buf = [0u8; 64];
    while token.len() < 24 {
        getrandom::getrandom(&mut buf)
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error"))?;
        // 232 is the largest multiple of 58 under 256, so each pick is even.
        for byte in buf.iter().copied().filter(|b| *b < 232) {
            if token.len() == 24 {
                break;
            }
            token.push(BASE58[usize::from(byte % 58)] as char);
        }
    }
    Ok(token)
}

/// `DELETE /settings/invitations/:id`: pending ones only.
async fn destroy_invitation(
    ctx: Ctx<InvitationsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut conn = state.pool.acquire().await?;
    require_manager(&mut conn, &ctx).await?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let deleted = sqlx::query(
        "DELETE FROM invitations WHERE account_id = $1 AND id = $2 AND accepted_at IS NULL",
    )
    .bind(ctx.account.id)
    .bind(id)
    .execute(&mut *conn)
    .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_24_base58_characters() {
        let token = secure_token().unwrap();
        assert_eq!(token.len(), 24);
        assert!(token.bytes().all(|b| BASE58.contains(&b)));
        assert_ne!(token, secure_token().unwrap());
    }

    #[test]
    fn email_format_matches_uri_mailto() {
        assert!(EMAIL.is_match("new@aquamarine.test"));
        assert!(!EMAIL.is_match("nope"));
        assert!(!EMAIL.is_match("a@-b.test"));
    }
}
