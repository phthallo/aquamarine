//! The orchestrator of a channel: the one agent that may lead the work there. A
//! member chooses it for the channel, or has a default for the channels they
//! turn on. Only an outside agent of the member who chooses can be chosen.
//!
//! Its row is read for a call, and written, under the lock of the channel's row,
//! and the default under a lock of its member's membership, so that a call and a
//! change of the choice at the same moment follow each other. A member who leaves
//! has the workspace's row locked, which [`lock`] waits for.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::{ChannelsCtx, Who, app_only, lock, open, refuse_encrypted, refused, tell};
use crate::auth::{self, Session};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

const NOT_OWN: &str = "You can choose only your own agents.";
const NOT_HERE: &str = "This agent isn't signed in for you with access to change tasks.";

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/channels/orchestrator",
            get(own_default).put(choose_default),
        )
        .route("/channels/{id}/orchestrator", put(choose))
}

/// What a channel's choice is now, whoever made it.
#[derive(FromRow)]
pub(super) struct Choice {
    picked: bool,
    version: i64,
    /// The member that the agent is signed in for, and that member's name. None
    /// of these when the channel has no orchestrator.
    user: Option<Uuid>,
    member: Option<String>,
    client: Option<String>,
}

impl Choice {
    /// Whether `client`, signed in for `user`, is the orchestrator.
    pub(super) fn is(&self, user: Uuid, client: &str) -> bool {
        self.user == Some(user) && self.client.as_deref() == Some(client)
    }

    fn agent(&self) -> Value {
        match (self.user, &self.client) {
            (Some(user), Some(client)) => {
                json!({ "user_id": user, "client": client, "name": client, "member": self.member })
            }
            _ => Value::Null,
        }
    }

    /// For the app: the agent, with whether it is signed in, and the `version` to
    /// change the choice with.
    pub(super) async fn json(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
    ) -> Result<Value, sqlx::Error> {
        let mut agent = self.agent();
        if let (Some(user), Some(client)) = (self.user, &self.client) {
            agent["signed_in"] = json!(signed_in(conn, account, user, client).await?);
        }
        Ok(json!({ "agent": agent, "picked": self.picked, "version": self.version }))
    }
}

/// The choice of `channel`. One of a member who left counts as none.
pub(super) async fn choice(conn: &mut PgConnection, channel: Uuid) -> Result<Choice, sqlx::Error> {
    sqlx::query_as(
        "SELECT o.picked, o.version, m.user_id AS \"user\", u.name AS member, \
         CASE WHEN m.user_id IS NOT NULL THEN o.client END AS client \
         FROM (SELECT c.account_id, COALESCE(r.picked, false) AS picked, \
             COALESCE(r.version, 0) AS version, \
             CASE WHEN r.picked THEN r.user_id ELSE d.user_id END AS user_id, \
             CASE WHEN r.picked THEN r.client ELSE d.default_orchestrator ->> 'client' END AS client \
           FROM channels c LEFT JOIN channel_orchestrators r ON r.channel_id = c.id \
           LEFT JOIN memberships d ON d.account_id = c.account_id AND d.user_id = c.turned_on_by \
             AND d.default_orchestrator ->> 'user_id' = d.user_id::text \
           WHERE c.id = $1) o \
         LEFT JOIN memberships m ON m.account_id = o.account_id AND m.user_id = o.user_id \
         LEFT JOIN users u ON u.id = m.user_id",
    )
    .bind(channel)
    .fetch_one(conn)
    .await
}

/// Whether an agent with this sign-in can take and give tasks.
pub(super) fn works(session: &Session) -> bool {
    session.allows("read:tasks") && session.allows("write:tasks")
}

async fn signed_in(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    client: &str,
) -> Result<bool, sqlx::Error> {
    let agents = auth::agents_of(conn, account, user).await?;
    Ok(agents.iter().any(|s| s.client() == client && works(s)))
}

/// The app that `sent` names, `None` for no orchestrator. It is
/// `{user_id, client}` or null.
fn wanted(user: Uuid, sent: Option<&Value>) -> Result<Option<String>, ApiError> {
    let sent = sent.ok_or_else(params::bad_request)?;
    if sent.is_null() {
        return Ok(None);
    }
    let client = sent["client"].as_str().ok_or_else(params::bad_request)?;
    if sent["user_id"] != json!(user) {
        return Err(ApiError::forbidden(NOT_OWN));
    }
    Ok(Some(client.to_string()))
}

/// Refuses an agent that isn't signed in for `user`.
async fn check(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    wanted: Option<&str>,
) -> Result<(), ApiError> {
    match wanted {
        Some(client) if !signed_in(conn, account, user, client).await? => Err(refused(NOT_HERE)),
        _ => Ok(()),
    }
}

/// Tells open apps and waiting agents of the channels on that follow the
/// default of `user`.
async fn tell_followers(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    let following: Vec<Option<Uuid>> = sqlx::query_scalar(
        "SELECT c.project_id FROM channels c WHERE c.account_id = $1 AND c.turned_on_by = $2 \
         AND c.enabled AND NOT EXISTS (SELECT 1 FROM channel_orchestrators r \
           WHERE r.channel_id = c.id AND r.picked)",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    for project in following {
        tell(conn, account, project).await?;
    }
    Ok(())
}

/// Takes the agents of a member who leaves out of the choice: a channel where
/// one was picked has none from now on. Their default went with the membership.
pub(super) async fn member_left(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    tell_followers(conn, account, user).await?;
    let picked: Vec<Option<Uuid>> = sqlx::query_scalar(
        "UPDATE channel_orchestrators r SET user_id = NULL, client = NULL, name = NULL, \
         version = r.version + 1, changed_at = $3 FROM channels c \
         WHERE c.id = r.channel_id AND r.account_id = $1 AND r.user_id = $2 \
         RETURNING c.project_id",
    )
    .bind(account)
    .bind(user)
    .bind(time::now())
    .fetch_all(&mut *conn)
    .await?;
    for project in picked {
        tell(conn, account, project).await?;
    }
    Ok(())
}

/// The orchestrator of `channel` for the export, null for none.
pub(super) async fn exported(conn: &mut PgConnection, channel: Uuid) -> Result<Value, sqlx::Error> {
    Ok(choice(conn, channel).await?.agent())
}

// ---------------------------------------------------------------------------
// Routes

/// The member's default, and which of their agents they can choose.
async fn defaults(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    name: &str,
) -> Result<Value, sqlx::Error> {
    let mut apps: Vec<String> = auth::agents_of(conn, account, user)
        .await?
        .iter()
        .filter(|session| works(session))
        .map(|session| session.client().to_string())
        .collect();
    apps.sort();
    apps.dedup();
    let agent =
        |client: &str| json!({ "user_id": user, "client": client, "name": client, "member": name });
    let chosen: Option<String> = sqlx::query_scalar(
        "SELECT default_orchestrator ->> 'client' FROM memberships \
         WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_one(conn)
    .await?;
    let chosen = chosen.map(|client| {
        let mut chosen = agent(&client);
        chosen["signed_in"] = json!(apps.contains(&client));
        chosen
    });
    let agents: Vec<Value> = apps.iter().map(|client| agent(client)).collect();
    Ok(json!({ "agent": chosen, "agents": agents }))
}

/// `GET /channels/orchestrator`: the member's default, `agent`, and `agents`,
/// those of theirs that can be chosen, here and for a channel.
async fn own_default(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    refuse_encrypted(&mut conn, ctx.account.id).await?;
    let (account, user) = (ctx.account.id, &ctx.user);
    Ok(Json(
        defaults(&mut conn, account, user.id, &user.name).await?,
    ))
}

/// `PUT /channels/orchestrator` with `agent`, one of `agents` or null: the
/// member's default. It is the orchestrator at once in every channel that they
/// turned on and where nobody chose another.
async fn choose_default(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let (account, user) = (ctx.account.id, ctx.user.id);
    let wanted = wanted(user, params.get("agent"))?;
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &Who::member(&ctx)).await?;
    refuse_encrypted(&mut tx, account).await?;
    check(&mut tx, account, user, wanted.as_deref()).await?;
    let chosen = wanted.map(|client| json!({ "user_id": user, "client": client, "name": client }));
    let changed = sqlx::query(
        "UPDATE memberships SET default_orchestrator = $3 WHERE account_id = $1 AND user_id = $2 \
         AND default_orchestrator IS DISTINCT FROM $3",
    )
    .bind(account)
    .bind(user)
    .bind(chosen)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() > 0 {
        tell_followers(&mut tx, account, user).await?;
    }
    let answer = defaults(&mut tx, account, user, &ctx.user.name).await?;
    tx.commit().await?;
    Ok(Json(answer))
}

/// `PUT /channels/:id/orchestrator` with `agent`, one of the member's own or null
/// for none, and the `version` that the member saw: the choice, as
/// `GET /channels/:id/people` has it. Any member can change it. 409 with the
/// choice as it is now when it changed since, unless it is this one already.
async fn choose(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let (account, user) = (ctx.account.id, ctx.user.id);
    let version = params.get("version").and_then(params::integer);
    let version = version.ok_or_else(params::bad_request)?;
    let wanted = wanted(user, params.get("agent"))?;
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &Who::member(&ctx)).await?;
    let channel = open(&mut tx, account, &id, true).await?;
    sqlx::query("SELECT 1 FROM channels WHERE id = $1 FOR NO KEY UPDATE")
        .bind(channel.id)
        .execute(&mut *tx)
        .await?;
    let now = choice(&mut tx, channel.id).await?;
    let same = match &wanted {
        Some(client) => now.is(user, client),
        None => now.user.is_none(),
    };
    if now.picked && same {
        return Ok(Json(now.json(&mut tx, account).await?));
    }
    if now.version != version {
        let error = "Someone else changed the orchestrator. Look at it again.";
        let now = now.json(&mut tx, account).await?;
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({ "error": error, "code": "moved_on", "orchestrator": now }),
        ));
    }
    check(&mut tx, account, user, wanted.as_deref()).await?;
    sqlx::query(
        "INSERT INTO channel_orchestrators AS r (channel_id, account_id, picked, user_id, client, \
         name, version, changed_at) VALUES ($1, $2, true, $3, $4, $4, 1, $5) \
         ON CONFLICT (channel_id) DO UPDATE SET picked = true, user_id = $3, client = $4, \
         name = $4, version = r.version + 1, changed_at = $5",
    )
    .bind(channel.id)
    .bind(account)
    .bind(wanted.is_some().then_some(user))
    .bind(&wanted)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    tell(&mut tx, account, channel.project).await?;
    let chosen = choice(&mut tx, channel.id).await?;
    let chosen = chosen.json(&mut tx, account).await?;
    tx.commit().await?;
    Ok(Json(chosen))
}
