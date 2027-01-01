//! `/profile` and `/accounts` (`Api::V1::ProfilesController` and
//! `Api::V1::AccountsController`): the first sign-in's user and personal
//! workspace, more workspaces, and deleting one.
use aquamarine_core::api::AccountRef;
use aquamarine_core::api::session::{Profile, UserRef};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::ai::{actions, left_off, sources};
use super::members::lock_account;
use super::notifications;
use super::pages::link;
use super::sessions::accounts_of;
use crate::auth::{Controller, Rule, Signed};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, preferences, signups, time, zones};

pub struct ProfilesController;

impl Controller for ProfilesController {
    const PATH: &'static str = "profiles";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub struct AccountsController;

impl Controller for AccountsController {
    const PATH: &'static str = "accounts";
    const READ: Rule = Rule::All(&["read:workspace"]);
    const WRITE: Rule = Rule::All(&["write:workspace"]);
}

/// Invitations to other workspaces waiting for the signed-in person. No
/// scoped token joins a workspace.
pub struct PendingInvitationsController;

impl Controller for PendingInvitationsController {
    const PATH: &'static str = "invitations";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/profile", post(create_profile).delete(destroy_profile))
        .route("/accounts", post(create))
        .route("/accounts/{id}", delete(destroy).patch(update))
        .route("/invitations/{id}", delete(decline_invitation))
        .route("/invitations/{id}/accept", post(accept_invitation))
}

/// `POST /invitations/:id/accept`: joins the workspace of a pending
/// invitation sent to the caller's address.
async fn accept_invitation(
    ctx: Signed<PendingInvitationsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user = ctx
        .user
        .ok_or_else(|| ApiError::forbidden("profile incomplete"))?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let account = accept_invited(&mut tx, id, &ctx.email_address, user.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let (name, onboarded, setup_pending): (String, bool, bool) = sqlx::query_as(
        "SELECT a.name, a.onboarded_at IS NOT NULL, \
         a.onboarded_at IS NOT NULL AND coalesce(m.setup->'done' = 'false'::jsonb, false) \
         FROM accounts a JOIN memberships m ON m.account_id = a.id \
         WHERE a.id = $1 AND m.user_id = $2",
    )
    .bind(account)
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(AccountRef {
        id: account.to_string(),
        name,
        onboarded,
        setup_pending,
    })
    .into_response())
}

/// `DELETE /invitations/:id`: declines a pending invitation sent to the
/// caller's address.
async fn decline_invitation(
    ctx: Signed<PendingInvitationsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if ctx.user.is_none() {
        return Err(ApiError::forbidden("profile incomplete"));
    }
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    if !decline_invited(&mut *state.pool.acquire().await?, id, &ctx.email_address).await? {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The pending invitations sent to `email` for workspaces `user` is not in
/// yet, oldest first: their ids and workspace names.
pub(crate) async fn pending_invitations(
    conn: &mut PgConnection,
    email: &str,
    user: Uuid,
) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT i.id, a.name FROM invitations i JOIN accounts a ON a.id = i.account_id \
         WHERE i.accepted_at IS NULL AND i.email_address = $1 AND NOT EXISTS \
         (SELECT 1 FROM memberships m WHERE m.account_id = i.account_id AND m.user_id = $2) \
         ORDER BY i.created_at, i.id",
    )
    .bind(email)
    .bind(user)
    .fetch_all(&mut *conn)
    .await
}

/// Accepts the pending invitation `id` sent to `email` and makes `user` a
/// member: the workspace, or `None` when there is no such invitation.
pub(crate) async fn accept_invited(
    conn: &mut PgConnection,
    id: Uuid,
    email: &str,
    user: Uuid,
) -> Result<Option<Uuid>, ApiError> {
    let account: Option<Uuid> = sqlx::query_scalar(
        "UPDATE invitations SET accepted_at = $3, updated_at = $3 \
         WHERE id = $1 AND email_address = $2 AND accepted_at IS NULL RETURNING account_id",
    )
    .bind(id)
    .bind(email)
    .bind(time::now())
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(account) = account {
        add_member(conn, account, user, MEMBER).await?;
    }
    Ok(account)
}

/// Deletes the pending invitation `id` sent to `email`; false when there
/// was none.
pub(crate) async fn decline_invited(
    conn: &mut PgConnection,
    id: Uuid,
    email: &str,
) -> Result<bool, sqlx::Error> {
    let deleted = sqlx::query(
        "DELETE FROM invitations WHERE id = $1 AND email_address = $2 AND accepted_at IS NULL",
    )
    .bind(id)
    .bind(email)
    .execute(&mut *conn)
    .await?;
    Ok(deleted.rows_affected() > 0)
}

const OWNER: i32 = 2;
const MEMBER: i32 = 0;

/// `POST /profile` (`User.set_up!`): the user, their personal workspace,
/// and the workspaces of invitations waiting for the email address. A
/// timezone ActiveSupport does not know becomes UTC.
async fn create_profile(
    ctx: Signed<ProfilesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    if ctx.user.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "profile already set up",
        ));
    }
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct NewProfile {
        name: Option<String>,
        timezone: Option<String>,
        workspace: Option<String>,
    }
    let p: NewProfile = params.parse()?;
    let name = p.name.unwrap_or_default();
    let mut tx = state.pool.begin().await?;
    let user = set_up(
        &mut tx,
        ctx.session.identity_id,
        &ctx.email_address,
        &name,
        &p.timezone.unwrap_or_default(),
        &p.workspace.unwrap_or_default(),
    )
    .await?
    .map_err(|errors| params::invalid(&errors))?;
    let accounts = accounts_of(&mut tx, &user.to_string()).await?;
    tx.commit().await?;
    let body = Profile {
        user: UserRef {
            id: user.to_string(),
            name,
        },
        accounts,
    };
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

/// `POST /accounts`: a workspace, which they own, in `timezone` (the app
/// sends the device's) or else the user's.
async fn create(
    ctx: Signed<AccountsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    ctx.session.require_unrestricted()?;
    let user = ctx
        .user
        .ok_or_else(|| ApiError::forbidden("profile incomplete"))?;
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct NewAccount {
        name: Option<String>,
        timezone: Option<String>,
    }
    let p: NewAccount = params.parse()?;
    let mut tx = state.pool.begin().await?;
    let timezone = match p.timezone.filter(|t| zones::known(t)) {
        Some(zone) => zone,
        None => {
            sqlx::query_scalar("SELECT timezone FROM users WHERE id = $1")
                .bind(user.id)
                .fetch_one(&mut *tx)
                .await?
        }
    };
    let name = p.name.unwrap_or_default();
    let account = create_account(&mut tx, &name, &timezone, user.id)
        .await?
        .map_err(|errors| params::invalid(&errors))?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(account)).into_response())
}

/// `User.set_up!` inside the caller's transaction: the user, their
/// personal workspace, and the workspaces of invitations waiting for the
/// email address. A timezone ActiveSupport does not know becomes UTC. A
/// blank `workspace` names the workspace after the user. The inner error is
/// the user's validation messages. While sign-ups are closed, an address
/// they do not admit is refused with 403 ([`signups::access`]).
pub(crate) async fn set_up(
    conn: &mut PgConnection,
    identity: Uuid,
    email_address: &str,
    name: &str,
    timezone: &str,
    workspace: &str,
) -> Result<Result<Uuid, Vec<String>>, ApiError> {
    if signups::access(conn, email_address).await? != signups::Access::Admitted {
        return Err(ApiError::new(StatusCode::FORBIDDEN, signups::CLOSED));
    }
    let timezone = if zones::known(timezone) {
        timezone
    } else {
        "UTC"
    };
    let mut errors = Vec::new();
    if params::blank(name) {
        errors.push("Name can't be blank".to_string());
    }
    if name.chars().count() > 80 {
        errors.push("Name is too long (maximum is 80 characters)".to_string());
    }
    if !zones::valid(timezone) {
        errors.push("Timezone is not included in the list".to_string());
    }
    if !errors.is_empty() {
        return Ok(Err(errors));
    }
    let now = time::now();
    let user: Uuid = sqlx::query_scalar(
        "INSERT INTO users (identity_id, name, timezone, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $4) RETURNING id",
    )
    .bind(identity)
    .bind(name)
    .bind(timezone)
    .bind(now)
    .fetch_one(&mut *conn)
    .await?;
    let workspace = if params::blank(workspace) {
        format!("{name}'s workspace")
    } else {
        workspace.trim().to_string()
    };
    if let Err(errors) = create_account(conn, &workspace, timezone, user).await? {
        return Ok(Err(errors));
    }
    let invitations: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT id, account_id FROM invitations \
         WHERE accepted_at IS NULL AND email_address = $1 ORDER BY id",
    )
    .bind(email_address)
    .fetch_all(&mut *conn)
    .await?;
    for (invitation, account) in invitations {
        add_member(conn, account, user, MEMBER).await?;
        let now = time::now();
        sqlx::query("UPDATE invitations SET accepted_at = $2, updated_at = $2 WHERE id = $1")
            .bind(invitation)
            .bind(now)
            .execute(&mut *conn)
            .await?;
    }
    signups::forget(conn, email_address).await?;
    Ok(Ok(user))
}

/// `Account.new(name:, timezone:).save` and `add_member(user, role:
/// :owner)`. The inner error is the account's validation messages.
pub(crate) async fn create_account(
    conn: &mut PgConnection,
    name: &str,
    timezone: &str,
    owner: Uuid,
) -> Result<Result<AccountRef, Vec<String>>, ApiError> {
    let mut stored = json!({});
    preferences::write(&mut stored, "timezone", Value::String(timezone.into()));
    let mut errors = preferences::errors(&stored);
    errors.extend(account_errors(name));
    if !errors.is_empty() {
        return Ok(Err(errors));
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO accounts (name, preferences, created_at, updated_at) \
         VALUES ($1, $2, $3, $3) RETURNING id",
    )
    .bind(name)
    .bind(&stored)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;
    add_member(conn, id, owner, OWNER).await?;
    Ok(Ok(AccountRef {
        id: id.to_string(),
        name: name.into(),
        onboarded: false,
        setup_pending: false,
    }))
}

/// `Account`'s own validations of its name, after the preferences'.
pub(crate) fn account_errors(name: &str) -> Vec<String> {
    let mut errors = Vec::new();
    if params::blank(name) {
        errors.push("Name can't be blank".to_string());
    }
    if name.chars().count() > 100 {
        errors.push("Name is too long (maximum is 100 characters)".to_string());
    }
    errors
}

/// `Account#add_member`: under the account's lock, the membership if there
/// is none.
async fn add_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    role: i32,
) -> Result<(), ApiError> {
    lock_account(&mut *conn, account).await?;
    // Joining a workspace that finished onboarding leaves the member's own
    // steps to do: an explicit `done: false`, where `{}` means nothing is owed.
    let joined = sqlx::query(
        "INSERT INTO memberships (user_id, account_id, role, created_at, updated_at, setup) \
         SELECT $1, $2, $3, $4, $4, \
                CASE WHEN onboarded_at IS NULL THEN '{}'::jsonb ELSE '{\"done\": false}'::jsonb END \
         FROM accounts WHERE id = $2 \
         ON CONFLICT (user_id, account_id) DO NOTHING",
    )
    .bind(user)
    .bind(account)
    .bind(role)
    .bind(time::now())
    .execute(&mut *conn)
    .await?
    .rows_affected()
        > 0;
    if joined && role == MEMBER {
        tell_managers(conn, account, user).await?;
        // Open apps ask for `/me` again, which has the other members. No
        // webhook or provider hears of it.
        let mut changes = Changes::new(account);
        changes.updated("Account", account);
        let _ = changes.save(conn).await?;
    }
    Ok(())
}

/// Tells the workspace's owner and admins that `user` joined from an
/// invitation, since they are the ones who share keys and set roles.
async fn tell_managers(conn: &mut PgConnection, account: Uuid, user: Uuid) -> Result<(), ApiError> {
    let (name, workspace): (String, String) = sqlx::query_as(
        "SELECT u.name, a.name FROM users u, accounts a WHERE u.id = $1 AND a.id = $2",
    )
    .bind(user)
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    let managers: Vec<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM memberships WHERE account_id = $1 AND role >= $2 AND user_id <> $3",
    )
    .bind(account)
    .bind(super::ADMIN)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    // In a sealed workspace the newcomer reads nothing until a manager
    // verifies them, which is done in Settings, Encryption.
    let sealed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs \
         WHERE account_id = $1 AND encrypted_collections <> '{}'::jsonb)",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    let title = format!("{name} joined {workspace}");
    let (body, path) = if sealed {
        (
            Some(format!("Verify {name} so they can read encrypted notes.")),
            format!("/{account}/settings/encryption"),
        )
    } else {
        (None, format!("/{account}/settings/workspace"))
    };
    for manager in managers {
        notifications::notify_member(
            conn,
            notifications::ForMember {
                account,
                user: manager,
                kind: notifications::MEMBER_JOINED,
                title: &title,
                body: body.as_deref(),
                path: &path,
            },
        )
        .await?;
    }
    Ok(())
}

/// `PATCH /accounts/:id`: the owner or an admin renames a workspace.
async fn update(
    ctx: Signed<AccountsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<AccountRef>, ApiError> {
    ctx.session.require_unrestricted()?;
    let user = ctx
        .user
        .ok_or_else(|| ApiError::forbidden("profile incomplete"))?;
    let account = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Rename {
        name: Option<String>,
    }
    let p: Rename = params.parse()?;
    let mut tx = state.pool.begin().await?;
    match super::role(&mut tx, user.id, account).await? {
        None => return Err(ApiError::not_found()),
        Some(super::ADMIN | OWNER) => {}
        Some(_) => return Err(super::managers_only()),
    }
    let name = p.name.unwrap_or_default().trim().to_string();
    let errors = account_errors(&name);
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let onboarded: bool = sqlx::query_scalar(
        "UPDATE accounts SET name = $2, updated_at = $3 WHERE id = $1 \
         RETURNING onboarded_at IS NOT NULL",
    )
    .bind(account)
    .bind(&name)
    .bind(time::now())
    .fetch_one(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    changes.updated("Account", account);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(AccountRef {
        id: account.to_string(),
        name,
        onboarded,
        // The response renames; the caller's own steps are in `/me`.
        setup_pending: false,
    }))
}

/// `DELETE /accounts/:id`: the owner deletes a workspace and everything in
/// it. Live publications go offline only with `confirm_takedown`.
async fn destroy(
    ctx: Signed<AccountsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    ctx.session.require_unrestricted()?;
    let user = ctx
        .user
        .ok_or_else(|| ApiError::forbidden("profile incomplete"))?;
    let account = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let member: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM memberships WHERE account_id = $1 AND user_id = $2)",
    )
    .bind(account)
    .bind(user.id)
    .fetch_one(&mut *tx)
    .await?;
    if !member {
        return Err(ApiError::not_found());
    }
    actions::lock_all_of(&mut tx, &[account]).await?;
    lock_account(&mut tx, account).await?;
    let owner: Option<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM memberships WHERE account_id = $1 AND role = $2 ORDER BY id LIMIT 1",
    )
    .bind(account)
    .bind(OWNER)
    .fetch_optional(&mut *tx)
    .await?;
    if owner != Some(user.id) {
        return Err(ApiError::forbidden(
            "Only the owner can delete a workspace.",
        ));
    }
    let confirmed = params
        .get("confirm_takedown")
        .is_some_and(preferences::boolean);
    guard(&mut tx, account, confirmed).await?;
    let grants = grants_of(&mut tx, account).await?;
    delete_account(&mut tx, account).await?;
    tx.commit().await?;
    after_delete(&state, account, grants);
    Ok(StatusCode::NO_CONTENT)
}

type Grant = (String, Option<String>, Option<String>);

/// Read before the rows go, and revoked once the delete has committed, so
/// that a refused delete leaves the connections working.
async fn grants_of(conn: &mut PgConnection, account: Uuid) -> Result<Vec<Grant>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT provider, access_token, refresh_token FROM connections WHERE account_id = $1",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?)
}

/// Off the request, so that a client that goes away cannot stop it. A
/// server that stops now leaves the rest: the daily file sweep removes the
/// files in production, and nothing revokes the grants later.
fn after_delete(state: &AppState, account: Uuid, grants: Vec<Grant>) {
    let files = state.files.clone();
    tokio::spawn(async move {
        let mut revoking = tokio::task::JoinSet::new();
        for (provider, access, refresh) in grants {
            revoking.spawn(async move {
                let revoke = super::integrations::oauth::revoke(&provider, access, refresh);
                if tokio::time::timeout(REVOKE_TIMEOUT, revoke).await.is_err() {
                    tracing::info!(%account, %provider, "revoking a deleted workspace's grant timed out");
                }
            });
        }
        super::attachments::delete_workspace_files(&files, account).await;
        // Dropping the set would abort the revocations still running.
        while revoking.join_next().await.is_some() {}
    });
}

/// `DELETE /profile`: the signed-in person deletes their account, confirmed
/// with a fresh sign-in code (`code`) sent to their address, with the
/// `pending` token `POST /session/code` answered. Refused while
/// they own a workspace with other members. A workspace they own alone is
/// deleted as `DELETE /accounts/:id` deletes it (`confirm_takedown` as
/// there); every other workspace they leave as `DELETE
/// /settings/membership` does, refused with 409 as there unless
/// `confirm_unopened_keys`. Then their user, AI settings and runs, and
/// their identity with its sessions, keys, passkeys and codes go.
async fn destroy_profile(
    ctx: Signed<ProfilesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    ctx.session.require_unrestricted()?;
    let identity = ctx.session.identity_id;
    let mut tx = state.pool.begin().await?;
    // Codes are found by the session's own address, so a right one is
    // always this identity's.
    let redeemed = super::sessions::redeem_magic_link(
        &mut tx,
        &params.text("code"),
        &ctx.email_address,
        &params.text("pending"),
    )
    .await?;
    // The app that asked for the code sends its token, so a code without
    // one is not "for another device" here.
    let redeemed = match redeemed {
        super::sessions::Redeemed::Elsewhere => super::sessions::Redeemed::Expired,
        other => other,
    };
    if let Err(message) = redeemed.identity() {
        // A wrong guess counts against the code.
        tx.commit().await?;
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message));
    }
    sqlx::query("SELECT id FROM identities WHERE id = $1 FOR UPDATE")
        .bind(identity)
        .execute(&mut *tx)
        .await?;
    let mut deleted = Vec::new();
    let mut events = Vec::new();
    if let Some(user) = &ctx.user {
        let mut going: Vec<Uuid> = sqlx::query_scalar(
            "SELECT account_id FROM memberships WHERE user_id = $1 AND role = $2",
        )
        .bind(user.id)
        .bind(OWNER)
        .fetch_all(&mut *tx)
        .await?;
        going.push(user.id);
        actions::lock_all_of(&mut tx, &going).await?;
        let memberships: Vec<(Uuid, Uuid, i32, String)> = sqlx::query_as(
            "SELECT m.id, m.account_id, m.role, a.name FROM memberships m \
             JOIN accounts a ON a.id = m.account_id WHERE m.user_id = $1 \
             ORDER BY a.id FOR UPDATE OF a",
        )
        .bind(user.id)
        .fetch_all(&mut *tx)
        .await?;
        let confirmed = params
            .get("confirm_takedown")
            .is_some_and(preferences::boolean);
        for (_, account, role, name) in &memberships {
            if *role != OWNER {
                continue;
            }
            let others: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM memberships WHERE account_id = $1 AND user_id <> $2)",
            )
            .bind(account)
            .bind(user.id)
            .fetch_one(&mut *tx)
            .await?;
            if others {
                return Err(ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    format!(
                        "You own {name}, which has other members. Remove them or delete that workspace first."
                    ),
                ));
            }
            guard(&mut tx, *account, confirmed).await?;
        }
        if !super::members::confirmed(&params) {
            let mut unopened = 0;
            for (_, account, role, _) in &memberships {
                if *role != OWNER {
                    unopened += super::members::unopened_keys(&mut tx, *account, identity).await?;
                }
            }
            super::members::unopened_refusal(unopened)?;
        }
        // Other members' runs can have read a task that one of these wrote.
        let servers: Vec<Uuid> =
            sqlx::query_scalar("DELETE FROM remote_mcp_servers WHERE user_id = $1 RETURNING id")
                .bind(user.id)
                .fetch_all(&mut *tx)
                .await?;
        for server in servers {
            left_off::forget_service(&mut tx, server, sources::Of::Member(user.id)).await?;
        }
        for (membership, account, role, _) in memberships {
            if role == OWNER {
                let grants = grants_of(&mut tx, account).await?;
                delete_account(&mut tx, account).await?;
                deleted.push((account, grants));
            } else {
                events.push(
                    super::members::remove(&mut tx, account, membership, user.id, identity).await?,
                );
            }
        }
        // Rows of theirs not bound to a workspace they own.
        for table in [
            "ai_actions",
            "ai_runs",
            "ai_providers",
            "web_search_providers",
        ] {
            sqlx::query(&format!("DELETE FROM {table} WHERE user_id = $1"))
                .bind(user.id)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("DELETE FROM users WHERE id = $1")
            .bind(user.id)
            .execute(&mut *tx)
            .await?;
    }
    for table in ["magic_links", "passkeys", "sessions"] {
        sqlx::query(&format!("DELETE FROM {table} WHERE identity_id = $1"))
            .bind(identity)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM identities WHERE id = $1")
        .bind(identity)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    for sent in events {
        sent.send(&state.pool);
    }
    for (account, grants) in deleted {
        after_delete(&state, account, grants);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// How long each of a deleted workspace's grants has to be revoked.
const REVOKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// `Publication.guard!(account.publications.to_a, confirm_takedown)`.
async fn guard(conn: &mut PgConnection, account: Uuid, confirmed: bool) -> Result<(), ApiError> {
    let now = time::now();
    type Live = (Uuid, Option<Uuid>, String, String, Option<String>);
    let live: Vec<Live> = sqlx::query_as(
        "SELECT p.id, p.page_id, p.slug, p.title, d.host FROM publications p \
         LEFT JOIN publishing_domains d ON d.id = p.domain_id \
         WHERE p.account_id = $1 AND p.taken_down_at IS NULL \
         AND (p.expires_at IS NULL OR p.expires_at > $2) ORDER BY p.created_at, p.id",
    )
    .bind(account)
    .bind(now)
    .fetch_all(&mut *conn)
    .await?;
    if live.is_empty() || confirmed {
        return Ok(());
    }
    let mut ids = Vec::new();
    let mut page_ids = Vec::new();
    let mut publications = Vec::new();
    for (id, page, slug, title, host) in &live {
        ids.push(*id);
        page_ids.extend(*page);
        publications.push(link(title, slug, host.as_deref()));
    }
    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT p.slug, p.title, d.host FROM publications p \
         LEFT JOIN publishing_domains d ON d.id = p.domain_id \
         WHERE p.taken_down_at IS NULL AND (p.expires_at IS NULL OR p.expires_at > $1) \
         AND p.linked_page_ids && $2::uuid[] AND NOT (p.id = ANY($3)) ORDER BY p.created_at, p.id",
    )
    .bind(now)
    .bind(&page_ids)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let linked_from: Vec<Value> = rows
        .iter()
        .map(|(slug, title, host)| link(title, slug, host.as_deref()))
        .collect();
    let pages = match live.len() {
        1 => "a published page".to_string(),
        n => format!("{n} published pages"),
    };
    Err(ApiError::with(
        StatusCode::CONFLICT,
        json!({
            "error": format!("This takes {pages} offline."),
            "publications": publications,
            "linked_from": linked_from,
        }),
    ))
}

/// `account.destroy!`. The records go without change rows: Rails skips
/// "deleted" for an account that no longer exists and deletes the change
/// log itself. Sessions and collection keys go by cascade.
async fn delete_account(conn: &mut PgConnection, account: Uuid) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE published_slugs SET released_at = $2 WHERE released_at IS NULL \
         AND publication_id IN (SELECT id FROM publications WHERE account_id = $1)",
    )
    .bind(account)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    for table in [
        "ai_actions",
        "ai_runs",
        "publications",
        "publishing_domains",
        "extension_records",
        "extension_files",
        "extension_installs",
        "removed_collections",
        "invitations",
        "memberships",
        "calendar_events",
        "captures",
        "changes",
        "connections",
        "focus_sessions",
        "notifications",
        "page_links",
        "routine_step_runs",
        "routine_runs",
        "routine_steps",
        "routines",
        "sync_links",
        "taggings",
        "tags",
        "tasks",
        "projects",
        "pages",
        "webhooks",
    ] {
        sqlx::query(&format!("DELETE FROM {table} WHERE account_id = $1"))
            .bind(account)
            .execute(&mut *conn)
            .await?;
    }
    sqlx::query("DELETE FROM accounts WHERE id = $1")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    Ok(())
}
