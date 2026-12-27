//! `/settings/members` and `/settings/invitations`
//! (`Api::V1::Settings::MembersController` and `InvitationsController`).
//! Both answer the whole member and invitation list.
use aquamarine_core::memory;
use axum::extract::{FromRequest, Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::sync::LazyLock;
use uuid::Uuid;

use super::ai::actions;
use super::{ADMIN, OWNER, ROLES, require_manager};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::queue::{self, Job};
use crate::webhooks::Events;
use crate::{ApiError, AppState, jobs, time};

/// Per user, in any workspace: invitations they created or mailed in the
/// last hour, each counted once.
const INVITATIONS_PER_HOUR: i64 = 20;

/// Inviting the same address again within this answers as usual but mails
/// nothing.
const REMAIL_GAP: chrono::TimeDelta = chrono::TimeDelta::minutes(10);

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
        .route(
            "/settings/members/{id}",
            delete(destroy_member).patch(update_member),
        )
        .route("/settings/membership", delete(leave))
        .route("/settings/agents", post(create_agent))
        .route(
            "/settings/agents/{id}",
            delete(destroy_agent).patch(update_agent),
        )
        .route("/settings/invitations", post(invite))
        .route("/settings/invitations/{id}", delete(destroy_invitation))
}

/// `URI::MailTo::EMAIL_REGEXP`.
static EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\A[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\z",
    )
    .unwrap()
});

/// `Settings::BaseController#members_payload`, with the bytes the
/// workspace's files take and its limit.
async fn payload<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    files: &crate::files::Files,
) -> Result<Value, ApiError> {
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
    let used = super::attachments::stored_bytes(conn, ctx.account.id).await?;
    Ok(json!({
        "members": members,
        "agents": agents_json(conn, ctx).await?,
        "invitations": invitations,
        "files": { "used": used, "limit": files.workspace_bytes },
    }))
}

/// The workspace's agents, oldest first. Each member sees their names and
/// owners; only the owner sees an agent's model and instructions.
async fn agents_json<C>(conn: &mut PgConnection, ctx: &Ctx<C>) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query(
        "SELECT a.id, a.name, a.owner_id, o.name AS owner_name, a.ai_provider_id, \
         a.ai_instructions, a.memory_page_id, a.created_at FROM users a \
         JOIN users o ON o.id = a.owner_id WHERE a.account_id = $1 AND a.is_agent \
         ORDER BY a.created_at, a.id",
    )
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut agents = Vec::with_capacity(rows.len());
    for row in rows {
        let owner: Uuid = row.try_get("owner_id")?;
        let mut agent = json!({
            "user_id": row.try_get::<Uuid, _>("id")?.to_string(),
            "name": row.try_get::<String, _>("name")?,
            "owner_id": owner.to_string(),
            "owner_name": row.try_get::<String, _>("owner_name")?,
            "yours": owner == ctx.user.id,
            "memory_page_id": row.try_get::<Option<Uuid>, _>("memory_page_id")?.map(|id| id.to_string()),
            "created_at": time::json(row.try_get("created_at")?, ctx.zone),
        });
        if owner == ctx.user.id {
            agent["provider_id"] = json!(
                row.try_get::<Option<Uuid>, _>("ai_provider_id")?
                    .map(|id| id.to_string())
            );
            agent["instructions"] = json!(row.try_get::<Option<String>, _>("ai_instructions")?);
        }
        agents.push(agent);
    }
    Ok(agents)
}

/// `GET /settings/members`: any member may list them.
async fn index(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(payload(&mut conn, &ctx, &state.files).await?))
}

/// `Account#lock!` / `with_lock`: holds the workspace's row until the
/// transaction ends, so checks across the workspace (who gets a new key,
/// a cap on creates) run one at a time.
pub(crate) async fn lock_account(conn: &mut PgConnection, account: Uuid) -> Result<(), ApiError> {
    sqlx::query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// `DELETE /settings/members/:id`. The member's collection keys go, and
/// each collection they held a key for is listed for re-keying
/// (`Membership` `after_destroy`). Their tokens bound to the workspace are
/// signed out. Refused with 409 while other members' devices have not
/// opened a key they signed, unless `confirm_unopened_keys`.
async fn destroy_member(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    require_manager(&mut tx, &ctx).await?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(
        "SELECT m.role, m.user_id, u.identity_id FROM memberships m JOIN users u ON u.id = m.user_id \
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
    refuse_unopened_keys(&mut tx, account, identity, confirmed(&params)).await?;
    let events = remove(&mut tx, account, id, row.try_get("user_id")?, identity).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /settings/membership`: the signed-in member leaves the
/// workspace, with the same clean-up as being removed. The owner cannot
/// leave; alone, they delete the workspace instead.
async fn leave(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    if !ctx.session.full() {
        return Err(ApiError::forbidden(
            "Only a full sign-in can leave a workspace.",
        ));
    }
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let (id, role): (Uuid, i32) =
        sqlx::query_as("SELECT id, role FROM memberships WHERE account_id = $1 AND user_id = $2")
            .bind(account)
            .bind(ctx.user.id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(ApiError::not_found)?;
    if role == OWNER {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            OWNER_CANNOT_LEAVE,
        ));
    }
    let identity = ctx.session.identity_id;
    refuse_unopened_keys(&mut tx, account, identity, confirmed(&params)).await?;
    let events = remove(&mut tx, account, id, ctx.user.id, identity).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

const OWNER_CANNOT_LEAVE: &str =
    "The owner cannot leave the workspace. Delete it instead, once it has no other members.";

/// Whether the request sends `confirm_unopened_keys`.
pub(crate) fn confirmed(params: &Params) -> bool {
    params
        .get("confirm_unopened_keys")
        .is_some_and(crate::preferences::boolean)
}

/// How many collections of `account` have a current key that the member
/// with `identity` wrapped and signed for another member, whose device has
/// not countersigned it yet (`POST /collection_keys/countersign`). Once the
/// signer is gone, that member's devices no longer trust the copy.
pub(crate) async fn unopened_keys(
    conn: &mut PgConnection,
    account: Uuid,
    identity: Uuid,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COUNT(DISTINCT (k.extension_id, k.collection)) FROM collection_keys k \
         JOIN identity_keys s ON s.id = k.signer_id \
         JOIN identity_keys h ON h.id = k.identity_key_id \
         WHERE k.account_id = $1 AND s.identity_id = $2 AND h.identity_id <> $2 \
         AND EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id \
         WHERE m.account_id = $1 AND u.identity_id = h.identity_id) \
         AND k.key_version = (SELECT MAX(c.key_version) FROM collection_keys c \
         WHERE c.account_id = k.account_id AND c.extension_id = k.extension_id \
         AND c.collection = k.collection)",
    )
    .bind(account)
    .bind(identity)
    .fetch_one(&mut *conn)
    .await
}

/// Refuses with 409 when the member with `identity` leaving `account` would
/// leave keys that other members' devices have not opened, unless
/// `confirmed`.
pub(crate) async fn refuse_unopened_keys(
    conn: &mut PgConnection,
    account: Uuid,
    identity: Uuid,
    confirmed: bool,
) -> Result<(), ApiError> {
    if confirmed {
        return Ok(());
    }
    unopened_refusal(unopened_keys(conn, account, identity).await?)
}

/// The 409 for `n` collections with unopened keys, if any, with
/// `code: "unopened_keys"` and the count for clients to read.
pub(crate) fn unopened_refusal(n: i64) -> Result<(), ApiError> {
    if n == 0 {
        return Ok(());
    }
    let (collections, have) = if n == 1 {
        ("collection", "has")
    } else {
        ("collections", "have")
    };
    Err(ApiError::with(
        StatusCode::CONFLICT,
        serde_json::json!({
            "error": format!(
                "{n} encrypted {collections} {have} a key the other members' devices haven't \
                 opened yet. They open it the next time they use the app."
            ),
            "code": "unopened_keys",
            "count": n,
        }),
    ))
}

/// What removing a member does (`Membership` `after_destroy`), with the
/// account row locked: the membership and the workflows and proposals they
/// made here go (their key copies with them); their collection keys here
/// go, each collection listed for re-keying; and their tokens bound to this
/// workspace (scoped, MCP, key and extension tokens) are signed out, which
/// takes the key grants to those sessions with them. Their tasks become
/// unassigned; the answer is the events of those changes, to send once
/// the transaction commits.
pub(crate) async fn remove(
    tx: &mut PgConnection,
    account: Uuid,
    membership: Uuid,
    user: Uuid,
    identity: Uuid,
) -> Result<Events, ApiError> {
    actions::lock_all_of(&mut *tx, &[user]).await?;
    lock_account(&mut *tx, account).await?;
    sqlx::query("DELETE FROM memberships WHERE id = $1")
        .bind(membership)
        .execute(&mut *tx)
        .await?;
    let mut changes = Changes::new(account);
    unassign(&mut *tx, account, user, &mut changes).await?;
    // Their agents here go with them.
    let agents: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM users WHERE account_id = $1 AND is_agent AND owner_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *tx)
    .await?;
    for agent in agents {
        delete_agent(&mut *tx, account, agent, &mut changes).await?;
    }
    let events = changes.save(&mut *tx).await?;
    super::workflows::delete_of_member(&mut *tx, account, user).await?;
    sqlx::query("DELETE FROM left_off_items WHERE account_id = $1 AND user_id = $2")
        .bind(account)
        .bind(user)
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
    // Their tokens bound to this workspace (scoped, MCP and key tokens) go
    // too, so that being invited back does not bring them back. Grants and
    // collection keys to them go by cascade. After the re-key list, which
    // reads those collection keys.
    sqlx::query("DELETE FROM sessions WHERE identity_id = $1 AND account_id = $2")
        .bind(identity)
        .bind(account)
        .execute(&mut *tx)
        .await?;
    Ok(events)
}

/// Takes `user` off every task of `account` assigned to them, logged as
/// changes so that other members' devices see the tasks again.
async fn unassign(
    tx: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    changes: &mut Changes,
) -> Result<(), ApiError> {
    let unassigned: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE tasks SET assignee_id = NULL, updated_at = $3 \
         WHERE id IN (SELECT id FROM tasks WHERE account_id = $1 AND assignee_id = $2 \
         ORDER BY id FOR UPDATE) RETURNING id",
    )
    .bind(account)
    .bind(user)
    .bind(time::now())
    .fetch_all(&mut *tx)
    .await?;
    for task in unassigned {
        changes.updated("Task", task);
        changes.changed_fields("Task", task, &["assignee_id"]);
    }
    Ok(())
}

/// `PATCH /settings/members/:id`: the owner makes a member an admin or an
/// admin a member. Answers the member and invitation list.
async fn update_member(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    if super::role(&mut tx, ctx.user.id, account).await? != Some(OWNER) {
        return Err(ApiError::forbidden(
            "Only the workspace owner can change roles.",
        ));
    }
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let current: i32 = sqlx::query_scalar(
        "SELECT role FROM memberships WHERE account_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if current == OWNER {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "The owner's role cannot be changed.",
        ));
    }
    let role = match params.get("role").and_then(Value::as_str) {
        Some("admin") => ADMIN,
        Some("member") => 0,
        _ => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Role must be admin or member.",
            ));
        }
    };
    if role != current {
        let user: Uuid = sqlx::query_scalar(
            "UPDATE memberships SET role = $2, updated_at = $3 WHERE id = $1 RETURNING user_id",
        )
        .bind(id)
        .bind(role)
        .bind(time::now())
        .fetch_one(&mut *tx)
        .await?;
        // Only an owner or admin may hold a workflow key in a shared workspace.
        if role < ADMIN {
            super::workflow_keys::delete_of_member(&mut tx, account, user).await?;
        }
    }
    let out = payload(&mut tx, &ctx, &state.files).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// `POST /settings/invitations`: every address that is not a member yet
/// gets a pending invitation, people with a profile too; they join only
/// when they accept it in the app.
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
    lock_account(&mut tx, account).await?;
    // Two invites at once from one member are counted one after the other,
    // whichever workspaces they are in, and the second reads the first's
    // invitation as already mailed.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('invitations:' || $1::text))")
        .bind(ctx.user.id)
        .execute(&mut *tx)
        .await?;
    let member: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM identities i JOIN users u ON u.identity_id = i.id \
         JOIN memberships m ON m.user_id = u.id WHERE i.email_address = $1 AND m.account_id = $2)",
    )
    .bind(&normalized)
    .bind(account)
    .fetch_one(&mut *tx)
    .await?;
    if !member {
        if params::blank(&normalized) || !EMAIL.is_match(&normalized) {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "That email address does not look right.",
            ));
        }
        let pending: Option<(Uuid, Option<NaiveDateTime>)> = sqlx::query_as(
            "SELECT id, mailed_at FROM invitations \
             WHERE account_id = $1 AND email_address = $2 AND accepted_at IS NULL",
        )
        .bind(account)
        .bind(&normalized)
        .fetch_optional(&mut *tx)
        .await?;
        let now = time::now();
        let mails = match pending {
            Some((_, Some(mailed))) => mailed + REMAIL_GAP <= now,
            _ => true,
        };
        if mails {
            // Counted from the mails sent, which deleting or declining an
            // invitation leaves, by this member anywhere and in this
            // workspace by anyone.
            let (by_member, in_workspace): (i64, i64) = sqlx::query_as(
                "SELECT count(*) FILTER (WHERE sent_by = $1), count(*) FILTER (WHERE account_id = $2) \
                 FROM invitation_mails WHERE (sent_by = $1 OR account_id = $2) AND sent_at > $3",
            )
            .bind(ctx.user.id)
            .bind(account)
            .bind(now - chrono::TimeDelta::hours(1))
            .fetch_one(&mut *tx)
            .await?;
            if by_member >= INVITATIONS_PER_HOUR {
                return Err(ApiError::new(
                    StatusCode::TOO_MANY_REQUESTS,
                    format!(
                        "You can send {INVITATIONS_PER_HOUR} invitations an hour. Try again later."
                    ),
                ));
            }
            if in_workspace >= INVITATIONS_PER_HOUR {
                return Err(ApiError::new(
                    StatusCode::TOO_MANY_REQUESTS,
                    format!(
                        "This workspace can send {INVITATIONS_PER_HOUR} invitations an hour. Try again later."
                    ),
                ));
            }
        }
        let invitation = match pending {
            Some((id, _)) => {
                if mails {
                    sqlx::query(
                        "UPDATE invitations SET mailed_by = $2, mailed_at = $3 WHERE id = $1",
                    )
                    .bind(id)
                    .bind(ctx.user.id)
                    .bind(now)
                    .execute(&mut *tx)
                    .await?;
                }
                id
            }
            None => {
                sqlx::query_scalar(
                    "INSERT INTO invitations (account_id, email_address, token, created_at, \
                     updated_at, created_by, mailed_by, mailed_at) \
                     VALUES ($1, $2, $3, $4, $4, $5, $5, $4) RETURNING id",
                )
                .bind(account)
                .bind(&normalized)
                .bind(crate::token::secure_token(24)?)
                .bind(now)
                .bind(ctx.user.id)
                .fetch_one(&mut *tx)
                .await?
            }
        };
        if mails {
            // Only the last hour counts, so older rows of this member and
            // this workspace go.
            sqlx::query(
                "DELETE FROM invitation_mails WHERE (sent_by = $1 OR account_id = $2) AND sent_at < $3",
            )
            .bind(ctx.user.id)
            .bind(account)
            .bind(now - chrono::TimeDelta::days(1))
            .execute(&mut *tx)
            .await?;
            sqlx::query(
                "INSERT INTO invitation_mails (account_id, sent_by, sent_at) VALUES ($1, $2, $3)",
            )
            .bind(account)
            .bind(ctx.user.id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
            let job = Job::new(
                jobs::INVITATION_MAIL,
                json!({ "invitation_id": invitation }),
            )
            .attempts(3);
            queue::enqueue(&mut tx, job).await?;
        }
    }
    let out = payload(&mut tx, &ctx, &state.files).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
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

/// Per workspace.
const MAX_AGENTS: i64 = 10;
const AGENT_NAME_LIMIT: usize = 40;
const AGENT_INSTRUCTIONS_LIMIT: usize = 4_000;
/// The folder in "System" that holds the agents' memory notes.
const AGENTS_FOLDER: &str = "Agents";
/// The most of a memory note a run is sent.
const MEMORY_CHARS: usize = 8_000;
const AGENTS_FULL_ONLY: &str = "Only a full sign-in can add, change or remove agents.";
const NOT_YOUR_AGENT: &str = "Only the member who made an agent can change it.";

/// What a write to an agent may set.
#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct AgentPatch {
    name: Option<String>,
    instructions: params::Patch<String>,
    provider_id: params::Patch<String>,
    /// The standing agent (`community/agents/`) it is installed from. Only
    /// on create.
    slug: Option<String>,
    /// When the name or its first word is taken, add it under a free one
    /// ([`other_names`]) instead of refusing. Only on create.
    free_name: bool,
}

const AGENT_SLUG_LIMIT: usize = 40;

/// `POST /settings/agents`: a member with AI on adds an agent to the
/// workspace. It gets a memory note in "System/Agents" when notes are not
/// end-to-end encrypted, and a workflow that runs, as "Ask me first", when
/// a task is assigned to it. A standing agent (`slug`) gets no workflow:
/// its pack brings its own, and a member has at most one of each. Answers
/// the member list.
async fn create_agent(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if !ctx.session.full() {
        return Err(ApiError::forbidden(AGENTS_FULL_ONLY));
    }
    super::ai::require_ai_enabled(&ctx.user)?;
    let sent: AgentPatch = params.parse()?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    lock_account(&mut tx, account).await?;
    let mut errors = Vec::new();
    let name = sent.name.unwrap_or_default();
    let mut name = params::strip(&name).to_string();
    if sent.free_name && agent_name_taken(&mut tx, account, None, &name).await? {
        for other in other_names(&name, &ctx.user.name) {
            if agent_name_problem(&mut tx, account, None, &other)
                .await?
                .is_none()
            {
                name = other;
                break;
            }
        }
    }
    errors.extend(agent_name_problem(&mut tx, account, None, &name).await?);
    let instructions = agent_instructions(sent.instructions.sent().flatten(), &mut errors);
    let provider = match sent.provider_id.sent().flatten() {
        Some(id) => own_provider(&mut tx, ctx.user.id, &id, &mut errors).await?,
        None => None,
    };
    if super::agents::workspace_count(&mut tx, account).await? >= MAX_AGENTS {
        errors.push(format!(
            "A workspace can have at most {MAX_AGENTS} agents. Remove one first."
        ));
    }
    let slug = sent
        .slug
        .map(|s| params::strip(&s).to_string())
        .filter(|s| !s.is_empty());
    if let Some(slug) = &slug {
        if !agent_slug_ok(slug) {
            errors.push(
                "Slug must be lowercase letters, digits and dashes, starting with a letter"
                    .to_string(),
            );
        } else if sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM users WHERE account_id = $1 AND owner_id = $2 \
             AND agent_slug = $3)",
        )
        .bind(account)
        .bind(ctx.user.id)
        .bind(slug)
        .fetch_one(&mut *tx)
        .await?
        {
            errors.push("You already have this agent".to_string());
        }
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let now = time::now();
    let id = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO users (id, identity_id, name, timezone, created_at, updated_at, ai_enabled, \
         is_agent, owner_id, account_id, ai_provider_id, ai_instructions, agent_slug) \
         SELECT $1, NULL, $2, timezone, $3, $3, true, true, id, $4, $5, $6, $8 FROM users \
         WHERE id = $7",
    )
    .bind(id)
    .bind(&name)
    .bind(now)
    .bind(account)
    .bind(provider)
    .bind(&instructions)
    .bind(ctx.user.id)
    .bind(&slug)
    .execute(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    if let Some(note) = make_memory_note(&mut tx, account, &name, &mut changes).await? {
        sqlx::query("UPDATE users SET memory_page_id = $2 WHERE id = $1")
            .bind(id)
            .bind(note)
            .execute(&mut *tx)
            .await?;
    }
    if slug.is_none() {
        super::workflows::add_for_agent(&mut tx, account, ctx.user.id, ctx.zone, id, &name).await?;
    }
    let events = changes.save(&mut tx).await?;
    let out = payload(&mut tx, &ctx, &state.files).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(out)))
}

/// `PATCH /settings/agents/:id`: its owner renames it, which renames its
/// memory note, or changes its instructions or model. A null model is the
/// owner's chosen one. Answers the member list.
async fn update_agent(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    if !ctx.session.full() {
        return Err(ApiError::forbidden(AGENTS_FULL_ONLY));
    }
    let sent: AgentPatch = params.parse()?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    lock_account(&mut tx, account).await?;
    let (agent, owner, memory) = find_agent(&mut tx, account, &id).await?;
    if owner != ctx.user.id {
        return Err(ApiError::forbidden(NOT_YOUR_AGENT));
    }
    let mut errors = Vec::new();
    let name = match sent.name {
        Some(name) => {
            let name = params::strip(&name).to_string();
            errors.extend(agent_name_problem(&mut tx, account, Some(agent), &name).await?);
            Some(name)
        }
        None => None,
    };
    let instructions = sent
        .instructions
        .sent()
        .map(|text| agent_instructions(text, &mut errors));
    let provider = match sent.provider_id.sent() {
        Some(Some(id)) if !params::blank(&id) => {
            Some(own_provider(&mut tx, ctx.user.id, &id, &mut errors).await?)
        }
        Some(_) => Some(None),
        None => None,
    };
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    sqlx::query(
        "UPDATE users SET name = COALESCE($2, name), \
         ai_instructions = CASE WHEN $3 THEN $4 ELSE ai_instructions END, \
         ai_provider_id = CASE WHEN $5 THEN $6 ELSE ai_provider_id END, updated_at = $7 \
         WHERE id = $1",
    )
    .bind(agent)
    .bind(&name)
    .bind(instructions.is_some())
    .bind(instructions.flatten())
    .bind(provider.is_some())
    .bind(provider.flatten())
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    if let (Some(name), Some(memory)) = (&name, memory)
        && !notes_sealed(&mut tx, account).await?
    {
        let mut attrs = serde_json::Map::new();
        attrs.insert("title".into(), json!(name));
        super::pages::save_page(
            &mut tx,
            account,
            &mut changes,
            None,
            Some(&memory.to_string()),
            &Params(attrs),
        )
        .await?;
    }
    let events = changes.save(&mut tx).await?;
    let out = payload(&mut tx, &ctx, &state.files).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(out))
}

/// `DELETE /settings/agents/:id`: its owner, or a workspace admin, removes
/// an agent. Its tasks become unassigned and its workflows go; its memory
/// note stays.
async fn destroy_agent(
    ctx: Ctx<MembersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !ctx.session.full() {
        return Err(ApiError::forbidden(AGENTS_FULL_ONLY));
    }
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let here: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM users WHERE id = $1 AND account_id = $2")
            .bind(Uuid::parse_str(&id).ok())
            .bind(account)
            .fetch_all(&mut *tx)
            .await?;
    actions::lock_all_of(&mut tx, &here).await?;
    lock_account(&mut tx, account).await?;
    let (agent, owner, _) = find_agent(&mut tx, account, &id).await?;
    if owner != ctx.user.id {
        require_manager(&mut tx, &ctx).await?;
    }
    let mut changes = Changes::new(account);
    delete_agent(&mut tx, account, agent, &mut changes).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// The agent `id` names in `account`: its id, its owner and its memory note.
async fn find_agent(
    conn: &mut PgConnection,
    account: Uuid,
    id: &str,
) -> Result<(Uuid, Uuid, Option<Uuid>), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_as(
        "SELECT id, owner_id, memory_page_id FROM users \
         WHERE id = $1 AND account_id = $2 AND is_agent FOR UPDATE",
    )
    .bind(id)
    .bind(account)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// Removes an agent: unassigns its tasks, deletes the workflows that act
/// for it, then its row.
async fn delete_agent(
    tx: &mut PgConnection,
    account: Uuid,
    agent: Uuid,
    changes: &mut Changes,
) -> Result<(), ApiError> {
    unassign(&mut *tx, account, agent, changes).await?;
    super::workflows::delete_of_agent(&mut *tx, agent).await?;
    sqlx::query("DELETE FROM users WHERE id = $1 AND is_agent")
        .bind(agent)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

/// Whether `agent` is an agent of `owner`'s in `account`.
pub(crate) async fn owns_agent(
    conn: &mut PgConnection,
    account: Uuid,
    owner: Uuid,
    agent: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND is_agent \
         AND owner_id = $2 AND account_id = $3)",
    )
    .bind(agent)
    .bind(owner)
    .bind(account)
    .fetch_one(&mut *conn)
    .await
}

/// What is wrong with `name` for an agent of `account`: blank, too long,
/// unfit for a note's title, or a name a member or another agent already
/// answers to, in full or by first name, as "@name" reads them.
/// A standing agent's slug, as `community/agents/index.json` names it.
fn agent_slug_ok(slug: &str) -> bool {
    slug.len() <= AGENT_SLUG_LIMIT
        && slug.starts_with(|c: char| c.is_ascii_lowercase())
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

async fn agent_name_problem(
    conn: &mut PgConnection,
    account: Uuid,
    except: Option<Uuid>,
    name: &str,
) -> Result<Option<String>, ApiError> {
    if name.is_empty() {
        return Ok(Some("Name can't be blank".to_string()));
    }
    if name.chars().count() > AGENT_NAME_LIMIT {
        return Ok(Some(format!(
            "Name is too long (maximum is {AGENT_NAME_LIMIT} characters)"
        )));
    }
    if name.contains(['/', '\\', '[', ']', '|', '#']) {
        return Ok(Some("Name can't contain / \\ [ ] | or #".to_string()));
    }
    // The member's own memory note is the note titled "Memory".
    if name.eq_ignore_ascii_case("memory") {
        return Ok(Some("Name can't be Memory".to_string()));
    }
    let taken = agent_name_taken(conn, account, except, name).await?;
    Ok(taken.then(|| {
        "Someone in this workspace already goes by that name or its first word".to_string()
    }))
}

/// Names for the agent `name` of the member `owner` where that one is taken,
/// the best first: "Lee's goal keeper", and "Goal-keeper-Lee" when Lee has
/// such an agent already, as "Lee's" is then a first word too.
fn other_names(name: &str, owner: &str) -> Vec<String> {
    let owner: String = owner.split_whitespace().next().unwrap_or_default().into();
    let owner = owner.replace(['/', '\\', '[', ']', '|', '#'], "");
    let room = AGENT_NAME_LIMIT.saturating_sub(name.chars().count() + 4);
    let owner: String = owner.chars().take(room).collect();
    let mut one_word = name.split_whitespace().collect::<Vec<_>>().join("-");
    let mut names = Vec::new();
    if !owner.is_empty() {
        let mut letters = name.chars();
        let first = letters.next().map(|c| c.to_lowercase().to_string());
        let lower = first.unwrap_or_default() + letters.as_str();
        names.push(format!("{owner}'s {lower}"));
        one_word = format!("{one_word}-{owner}");
        names.push(one_word.clone());
    }
    names.extend((2..=MAX_AGENTS + 1).map(|n| format!("{one_word}-{n}")));
    names
}

/// Whether a member or another agent already answers to `name`.
async fn agent_name_taken(
    conn: &mut PgConnection,
    account: Uuid,
    except: Option<Uuid>,
    name: &str,
) -> Result<bool, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM users u WHERE u.id IS DISTINCT FROM $3 \
         AND (u.account_id = $1 AND u.is_agent \
         OR EXISTS (SELECT 1 FROM memberships m WHERE m.account_id = $1 AND m.user_id = u.id)) \
         AND (lower(btrim(u.name)) = lower($2) \
         OR lower(split_part(btrim(u.name), ' ', 1)) = lower(split_part($2, ' ', 1))))",
    )
    .bind(account)
    .bind(name)
    .bind(except)
    .fetch_one(&mut *conn)
    .await?)
}

/// Sent instructions, blank as none.
fn agent_instructions(sent: Option<String>, errors: &mut Vec<String>) -> Option<String> {
    let text = sent
        .map(|text| params::strip(&text).to_string())
        .filter(|text| !text.is_empty())?;
    if text.chars().count() > AGENT_INSTRUCTIONS_LIMIT {
        errors.push(format!(
            "Instructions is too long (maximum is {AGENT_INSTRUCTIONS_LIMIT} characters)"
        ));
    }
    Some(text)
}

/// The id of `owner`'s provider that `id` names, or an error added.
async fn own_provider(
    conn: &mut PgConnection,
    owner: Uuid,
    id: &str,
    errors: &mut Vec<String>,
) -> Result<Option<Uuid>, ApiError> {
    let found: Option<Uuid> = match Uuid::parse_str(id) {
        Ok(id) => {
            sqlx::query_scalar("SELECT id FROM ai_providers WHERE id = $1 AND user_id = $2")
                .bind(id)
                .bind(owner)
                .fetch_optional(&mut *conn)
                .await?
        }
        Err(_) => None,
    };
    if found.is_none() {
        errors.push("Model must be one of your models".to_string());
    }
    Ok(found)
}

pub(crate) async fn notes_sealed(conn: &mut PgConnection, account: Uuid) -> Result<bool, ApiError> {
    Ok(super::sealed::current_version(conn, account, "pages")
        .await?
        .is_some())
}

/// The agent's memory note, made empty in "System/Agents" and titled with
/// its name. None while notes are end-to-end encrypted.
async fn make_memory_note(
    conn: &mut PgConnection,
    account: Uuid,
    name: &str,
    changes: &mut Changes,
) -> Result<Option<Uuid>, ApiError> {
    system_note(conn, account, AGENTS_FOLDER, name, changes).await
}

/// A new empty note titled `title` in the folder `folder` of "System",
/// which is made when missing. None while notes are end-to-end encrypted:
/// the server can neither find the folder by its title nor write a sealed
/// note.
pub(crate) async fn system_note(
    conn: &mut PgConnection,
    account: Uuid,
    folder_title: &str,
    title: &str,
    changes: &mut Changes,
) -> Result<Option<Uuid>, ApiError> {
    if notes_sealed(conn, account).await? {
        return Ok(None);
    }
    let system = super::pages::system_folder(conn, account, None, changes).await?;
    let folder: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM pages WHERE account_id = $1 AND parent_id = $2 AND kind = 'folder' \
         AND template = false AND archived_at IS NULL AND title = $3 \
         ORDER BY created_at, id LIMIT 1",
    )
    .bind(account)
    .bind(system)
    .bind(folder_title)
    .fetch_optional(&mut *conn)
    .await?;
    let folder = match folder {
        Some(folder) => folder,
        None => {
            let mut attrs = serde_json::Map::new();
            attrs.insert("title".into(), json!(folder_title));
            attrs.insert("kind".into(), json!("folder"));
            attrs.insert("parent_id".into(), json!(system.to_string()));
            super::pages::save_page(conn, account, changes, None, None, &Params(attrs)).await?
        }
    };
    let mut attrs = serde_json::Map::new();
    attrs.insert("title".into(), json!(title));
    attrs.insert("parent_id".into(), json!(folder.to_string()));
    let note = super::pages::save_page(conn, account, changes, None, None, &Params(attrs)).await?;
    Ok(Some(note))
}

/// What a workflow run that acts for an agent takes from it.
pub(crate) struct AgentRun {
    name: String,
    instructions: Option<String>,
    /// The agent's model, while it is still one of its owner's.
    pub(crate) provider: Option<Uuid>,
    /// Its memory note, with the note's text unless notes are end-to-end
    /// encrypted.
    memory: Option<(Uuid, Option<String>)>,
}

impl AgentRun {
    /// The agent, when it is still `owner`'s in `account`.
    pub(crate) async fn load(
        conn: &mut PgConnection,
        account: Uuid,
        owner: Uuid,
        agent: Uuid,
    ) -> Result<Option<Self>, ApiError> {
        let row = sqlx::query(
            "SELECT a.name, a.ai_instructions, p.id AS provider, n.id AS memory, n.body \
             FROM users a LEFT JOIN ai_providers p ON p.id = a.ai_provider_id AND p.user_id = a.owner_id \
             LEFT JOIN pages n ON n.id = a.memory_page_id AND n.account_id = a.account_id \
             AND n.archived_at IS NULL \
             WHERE a.id = $1 AND a.is_agent AND a.owner_id = $2 AND a.account_id = $3",
        )
        .bind(agent)
        .bind(owner)
        .bind(account)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let sealed = notes_sealed(conn, account).await?;
        let memory = row.try_get::<Option<Uuid>, _>("memory")?.map(|id| {
            let body = row.try_get::<Option<String>, _>("body").ok().flatten();
            (
                id,
                if sealed {
                    None
                } else {
                    Some(body.unwrap_or_default())
                },
            )
        });
        Ok(Some(Self {
            name: row.try_get("name")?,
            instructions: row.try_get("ai_instructions")?,
            provider: row.try_get("provider")?,
            memory,
        }))
    }

    /// What leads the run's prompt: who it is, its own instructions and its
    /// memory note. `keeps`: the run has the tools that read and write it.
    /// A note over `MEMORY_CHARS` gives the parts that fit `request`.
    pub(crate) fn preamble(&self, keeps: bool, request: &str) -> String {
        let mut out = format!("You are {}, an agent in this workspace.", self.name);
        if let Some(instructions) = &self.instructions {
            out.push('\n');
            out.push_str(instructions);
        }
        match &self.memory {
            Some((_, Some(body))) if !keeps && !body.trim().is_empty() => {
                let body = memory::fitted(body, request, MEMORY_CHARS);
                out.push_str(&format!(
                    "\n\nYour memory note holds:\n<memory>\n{}\n</memory>",
                    body.trim()
                ));
            }
            _ if !keeps => {}
            Some((id, Some(body))) if body.trim().is_empty() => out.push_str(&format!(
                "\n\nYour memory note has the id {id} and is empty. Keep what you learn there \
                 with notes_upsert on that id."
            )),
            Some((id, Some(body))) => {
                let body = memory::fitted(body, request, MEMORY_CHARS);
                out.push_str(&format!(
                    "\n\nYour memory note has the id {id}. It holds:\n<memory>\n{}\n</memory>\n\
                     Keep what you learn there with notes_upsert on that id.",
                    body.trim()
                ));
            }
            Some((id, None)) => out.push_str(&format!(
                "\n\nYour memory note has the id {id}. Read it with notes_get, and keep what \
                 you learn there with notes_upsert on that id."
            )),
            None => {}
        }
        out.push_str("\n\n");
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_format_matches_uri_mailto() {
        assert!(EMAIL.is_match("new@aquamarine.test"));
        assert!(!EMAIL.is_match("nope"));
        assert!(!EMAIL.is_match("a@-b.test"));
    }

    #[test]
    fn agent_preamble_carries_the_memory_note() {
        let id = Uuid::from_u128(7);
        let run = |memory| AgentRun {
            name: "Scout".into(),
            instructions: Some("Find flights.".into()),
            provider: None,
            memory,
        };
        let head = "You are Scout, an agent in this workspace.\nFind flights.\n\n";
        for (memory, rest) in [
            (None, ""),
            (
                Some((id, None)),
                "Your memory note has the id 00000000-0000-0000-0000-000000000007. Read it with \
                 notes_get, and keep what you learn there with notes_upsert on that id.\n\n",
            ),
            (
                Some((id, Some(" \n".into()))),
                "Your memory note has the id 00000000-0000-0000-0000-000000000007 and is empty. \
                 Keep what you learn there with notes_upsert on that id.\n\n",
            ),
            (
                Some((id, Some("Prefers aisle seats.\n".into()))),
                "Your memory note has the id 00000000-0000-0000-0000-000000000007. It holds:\n\
                 <memory>\nPrefers aisle seats.\n</memory>\nKeep what you learn there with \
                 notes_upsert on that id.\n\n",
            ),
        ] {
            assert_eq!(run(memory).preamble(true, ""), format!("{head}{rest}"));
        }
        let long = format!(
            "{}\n## Seats\n- Never book a middle seat.\n",
            "## Trip\nA quiet week by the sea.\n".repeat(400)
        );
        let sent = run(Some((id, Some(long)))).preamble(true, "Find flights");
        assert!(sent.contains("Seats: Never book a middle seat."));
        assert!(sent.chars().count() < MEMORY_CHARS + 400);
        // A run without the tools for it is told only what it holds.
        for (memory, rest) in [
            (None, ""),
            (Some((id, None)), ""),
            (Some((id, Some(" \n".into()))), ""),
            (
                Some((id, Some("Prefers aisle seats.\n".into()))),
                "Your memory note holds:\n<memory>\nPrefers aisle seats.\n</memory>\n\n",
            ),
        ] {
            assert_eq!(run(memory).preamble(false, ""), format!("{head}{rest}"));
        }
    }

    #[test]
    fn another_name_for_an_agent_says_whose_it_is_and_fits() {
        assert_eq!(
            other_names("Goal keeper", "Lee Chen")[..3],
            ["Lee's goal keeper", "Goal-keeper-Lee", "Goal-keeper-Lee-2"]
        );
        assert_eq!(other_names("Reviewer", " ")[..1], ["Reviewer-2"]);
        let long = other_names("Meeting prep and recap", &"[é".repeat(60));
        assert_eq!(long.len(), 12);
        for name in long {
            assert!(name.chars().count() <= AGENT_NAME_LIMIT, "{name}");
            assert!(!name.contains('['), "{name}");
        }
    }
}
