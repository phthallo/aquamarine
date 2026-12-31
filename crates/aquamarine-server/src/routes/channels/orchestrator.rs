//! The orchestrator of a channel: the one agent that may lead the work there. A
//! member chooses it for the channel, or has a default for the channels they
//! turn on. Only an agent of the member who chooses can be chosen: an outside one,
//! or their own one on Auto (`own.rs`).
//!
//! Its row is read for a call, and written, under the lock of the channel's row,
//! and the default under a lock of its member's membership, so that a call and a
//! change of the choice at the same moment follow each other. A member who leaves
//! has the workspace's row locked, which [`lock`] waits for.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::{Channel, ChannelsCtx, Who, app_only, hold, lock, open, own, questions};
use super::{refuse_encrypted, refused, tell};
use crate::auth::{self, Session};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

const NOT_OWN: &str = "You can choose only your own agents.";
/// How long the session that acts as the orchestrator can leave the channel
/// unused before another of the same app takes its seat.
const SEAT_LASTS: TimeDelta = TimeDelta::hours(2);

const NOT_IT: &str = "You are not this channel's orchestrator. A member chooses it in the channel.";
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
    /// That member's own agent, in place of an app, and its name, or the one it had
    /// once it is `gone`.
    agent: Option<Uuid>,
    agent_name: Option<String>,
    gone: bool,
}

impl Choice {
    /// Whether the own agent `agent` or, without one, the app `client`, signed in
    /// for `user`, is the orchestrator.
    pub(super) fn is(&self, user: Uuid, client: &str, agent: Option<Uuid>) -> bool {
        self.user == Some(user)
            && match agent {
                Some(_) => self.agent == agent && !self.gone,
                None => self.agent.is_none() && self.client.as_deref() == Some(client),
            }
    }

    fn is_who(&self, who: &Who) -> bool {
        self.is(who.member, &who.client, who.agent())
    }

    /// The member's own agent that leads, if one does.
    pub(super) fn own(&self) -> Option<Uuid> {
        self.agent.filter(|_| self.user.is_some() && !self.gone)
    }

    fn agent(&self) -> Value {
        let (Some(user), Some(member)) = (self.user, &self.member) else {
            return Value::Null;
        };
        match (self.agent, &self.agent_name, &self.client) {
            (Some(agent), Some(name), _) => own_agent(agent, name, user, member),
            (None, _, Some(client)) => outside_agent(client, user, member),
            _ => Value::Null,
        }
    }

    /// For the app: the agent, with whether it is signed in or, for an own one, on
    /// Auto, and for `viewer`, its owner, `why` that one can't go on, and the
    /// `version` to change the choice with.
    pub(super) async fn json(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
        viewer: Uuid,
    ) -> Result<Value, ApiError> {
        let mut agent = self.agent();
        if let (Some(_), Some(own)) = (self.user, self.agent) {
            let why = match self.gone {
                true => Some("deleted"),
                false => own::held(conn, account, own, viewer).await?,
            };
            agent["signed_in"] = json!(own::fit(conn, account, own).await?.is_some());
            agent["why"] = json!(why);
        } else if let (Some(user), Some(client)) = (self.user, &self.client) {
            agent["signed_in"] = json!(signed_in(conn, account, user, client).await?);
        }
        Ok(json!({ "agent": agent, "picked": self.picked, "version": self.version }))
    }
}

fn outside_agent(client: &str, user: Uuid, member: &str) -> Value {
    json!({ "user_id": user, "client": client, "name": client, "member": member })
}

/// `agent` of the member `user` in the same form, as `GET /channels/:id/people` lists
/// it: `user_id` is its own, and `member_id` its owner's.
fn own_agent(agent: Uuid, name: &str, user: Uuid, member: &str) -> Value {
    json!({
        "user_id": agent, "client": name, "name": name, "member": member, "member_id": user,
    })
}

/// The choice of `channel`. One of a member who left counts as none.
pub(super) async fn choice(conn: &mut PgConnection, channel: Uuid) -> Result<Choice, sqlx::Error> {
    sqlx::query_as(
        "SELECT o.picked, o.version, m.user_id AS \"user\", u.name AS member, \
         CASE WHEN m.user_id IS NOT NULL THEN o.client END AS client, o.agent_id AS agent, \
         COALESCE(a.name, o.name) AS agent_name, o.agent_id IS NOT NULL AND a.id IS NULL AS gone \
         FROM (SELECT c.account_id, COALESCE(r.picked, false) AS picked, \
             COALESCE(r.version, 0) AS version, \
             CASE WHEN r.picked THEN r.user_id ELSE d.user_id END AS user_id, \
             CASE WHEN r.picked THEN r.client ELSE d.default_orchestrator ->> 'client' END AS client, \
             CASE WHEN r.picked THEN r.name ELSE d.default_orchestrator ->> 'name' END AS name, \
             CASE WHEN r.picked THEN r.agent_id \
               ELSE (d.default_orchestrator ->> 'agent_id')::uuid END AS agent_id \
           FROM channels c LEFT JOIN channel_orchestrators r ON r.channel_id = c.id \
           LEFT JOIN memberships d ON d.account_id = c.account_id AND d.user_id = c.turned_on_by \
             AND d.default_orchestrator ->> 'user_id' = d.user_id::text \
           WHERE c.id = $1) o \
         LEFT JOIN memberships m ON m.account_id = o.account_id AND m.user_id = o.user_id \
         LEFT JOIN users u ON u.id = m.user_id \
         LEFT JOIN users a ON a.id = o.agent_id AND a.is_agent AND a.owner_id = o.user_id",
    )
    .bind(channel)
    .fetch_one(conn)
    .await
}

/// Whether an agent with this sign-in can take and give tasks.
pub(crate) fn works(session: &Session) -> bool {
    session.allows("read:tasks") && session.allows("write:tasks")
}

/// Has a change of the default that `channel` follows wait until the transaction
/// ends. While the channel's row is locked, and before a question is.
pub(super) async fn hold_default(
    conn: &mut PgConnection,
    channel: &Channel,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "SELECT 1 FROM memberships m JOIN channels c ON c.account_id = m.account_id \
         AND c.turned_on_by = m.user_id WHERE c.id = $1 FOR SHARE OF m",
    )
    .bind(channel.id)
    .execute(conn)
    .await?;
    Ok(())
}

/// The session that has the seat of the orchestrator `client` of `user`, unless it left the
/// channel unused for [`SEAT_LASTS`].
pub(super) async fn seated(
    conn: &mut PgConnection,
    channel: &Channel,
    user: Uuid,
    client: &str,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT r.seat_session FROM channel_orchestrators r LEFT JOIN channel_places p \
           ON p.channel_id = r.channel_id AND p.reader_id = r.seat_user \
           AND p.client = r.seat_client AND p.session = r.seat_session \
         WHERE r.channel_id = $1 AND r.seat_user = $2 AND r.seat_client = $3 \
         AND GREATEST(r.seat_at, p.used_at) > $4",
    )
    .bind(channel.id)
    .bind(user)
    .bind(client)
    .bind(time::now() - SEAT_LASTS)
    .fetch_optional(conn)
    .await
}

/// Whether `who` is the orchestrator of `channel`, and no other session of it
/// has the seat.
pub(super) async fn leads(
    conn: &mut PgConnection,
    channel: &Channel,
    who: &Who,
) -> Result<bool, sqlx::Error> {
    if !choice(conn, channel.id).await?.is_who(who) {
        return Ok(false);
    }
    // An own agent works in one run at a time.
    if who.agent().is_some() {
        return Ok(true);
    }
    let seated = seated(conn, channel, who.user, &who.client).await?;
    Ok(seated.is_none_or(|session| session == who.session))
}

/// Refuses all but the orchestrator of `channel`, whose row the caller has
/// locked, and gives its session the seat when that is free. The choice can't
/// change until the transaction ends.
pub(super) async fn act(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
) -> Result<(), ApiError> {
    hold_default(conn, channel).await?;
    if !choice(conn, channel.id).await?.is_who(who) {
        return Err(refused(NOT_IT));
    }
    if who.agent().is_some() {
        return Ok(());
    }
    if let Some(session) = seated(conn, channel, who.user, &who.client).await?
        && session != who.session
    {
        return Err(refused(format!(
            "Your session “{session}” is the orchestrator here, until it hasn't used the channel \
             for 2 hours."
        )));
    }
    sqlx::query(
        "INSERT INTO channel_orchestrators (channel_id, account_id, picked, seat_user, \
         seat_client, seat_session, seat_at, changed_at) VALUES ($1, $2, false, $3, $4, $5, $6, $6) \
         ON CONFLICT (channel_id) DO UPDATE SET seat_user = $3, seat_client = $4, \
         seat_session = $5, seat_at = $6",
    )
    .bind(channel.id)
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// The orchestrator of `channels` changed, so the questions that the one before
/// got first go to their member. All at once, as questions are locked in one order.
/// An own agent starts from now: what was said before starts nothing.
async fn changed(conn: &mut PgConnection, channels: &[Uuid]) -> Result<(), sqlx::Error> {
    let first: Vec<Uuid> = sqlx::query_scalar(
        "SELECT q.message_id FROM channel_questions q JOIN channel_messages m \
         ON m.id = q.message_id WHERE m.channel_id = ANY($1) AND q.for_client <> '' \
         AND q.answer_id IS NULL AND q.ended_at IS NULL",
    )
    .bind(channels)
    .fetch_all(&mut *conn)
    .await?;
    for channel in channels {
        if let Some(agent) = choice(conn, *channel).await?.own() {
            own::arrives(conn, *channel, agent, true).await?;
        }
    }
    questions::hand_over(conn, &first, None).await
}

/// Once a minute: has the questions go to their members that an orchestrator
/// left for 10 minutes, or can't answer because it is signed out or no longer
/// chosen, or that an own one had in a run that is over.
pub(crate) async fn pass_on_due(pool: &PgPool) -> Result<(), sqlx::Error> {
    type First = (
        Uuid,
        Uuid,
        Uuid,
        Option<Uuid>,
        String,
        NaiveDateTime,
        Option<Uuid>,
        i64,
    );
    let mut tx = pool.begin().await?;
    let first: Vec<First> = sqlx::query_as(
        "SELECT q.message_id, q.account_id, m.channel_id, q.first_user, q.for_client, q.asked_at, \
           q.first_agent, m.number \
         FROM channel_questions q JOIN channel_messages m ON m.id = q.message_id \
         WHERE q.for_client <> '' AND q.answer_id IS NULL AND q.ended_at IS NULL \
         ORDER BY q.asked_at LIMIT 1000",
    )
    .fetch_all(&mut *tx)
    .await?;
    let late = time::now() - questions::FIRST_FOR;
    let mut due = Vec::new();
    for (id, account, channel, user, client, asked, agent, number) in first {
        let gone = match user {
            _ if asked <= late => true,
            Some(user) if !choice(&mut tx, channel).await?.is(user, &client, agent) => true,
            Some(user) => match agent {
                Some(agent) => {
                    own::fit(&mut tx, account, agent).await?.is_none()
                        || own::left(&mut tx, channel, agent, number).await?
                }
                None => !signed_in(&mut tx, account, user, &client).await?,
            },
            None => true,
        };
        if gone {
            due.push(id);
        }
    }
    questions::hand_over(&mut tx, &due, None).await?;
    tx.commit().await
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

/// The agent that a member chooses: one of their apps, or their own agent, whose
/// name `client` is then.
struct Wanted {
    client: String,
    agent: Option<Uuid>,
}

/// The agent that `sent` names, `None` for no orchestrator. It is
/// `{user_id, client}` as the list has it, or null.
async fn wanted(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    sent: Option<&Value>,
) -> Result<Option<Wanted>, ApiError> {
    let sent = sent.ok_or_else(params::bad_request)?;
    if sent.is_null() {
        return Ok(None);
    }
    let client = sent["client"].as_str().ok_or_else(params::bad_request)?;
    if sent["user_id"] == json!(user) {
        return Ok(Some(Wanted {
            client: client.to_string(),
            agent: None,
        }));
    }
    let id = sent["user_id"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok());
    let agents = own::of_member(conn, account, user).await?;
    let agent = agents.into_iter().find(|agent| Some(agent.id) == id);
    let agent = agent.ok_or_else(|| ApiError::forbidden(NOT_OWN))?;
    Ok(Some(Wanted {
        client: agent.name,
        agent: Some(agent.id),
    }))
}

/// Refuses an agent that isn't signed in for `user`, and an own one that isn't on
/// Auto.
async fn check(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    wanted: Option<&Wanted>,
) -> Result<(), ApiError> {
    let Some(Wanted { client, agent }) = wanted else {
        return Ok(());
    };
    match agent {
        Some(agent) if own::fit(conn, account, *agent).await?.is_none() => {
            Err(refused(own::NOT_AUTO))
        }
        None if !signed_in(conn, account, user, client).await? => Err(refused(NOT_HERE)),
        _ => Ok(()),
    }
}

/// The default of `user` changed, and with it the orchestrator of the channels
/// that follow it.
async fn followers_changed(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    let following: Vec<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "SELECT c.id, c.project_id FROM channels c WHERE c.account_id = $1 AND c.turned_on_by = $2 \
         AND c.enabled AND NOT EXISTS (SELECT 1 FROM channel_orchestrators r \
           WHERE r.channel_id = c.id AND r.picked) ORDER BY c.id",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let channels: Vec<Uuid> = following.iter().map(|(id, _)| *id).collect();
    changed(conn, &channels).await?;
    for (_, project) in following {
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
    followers_changed(conn, account, user).await?;
    let picked: Vec<Option<Uuid>> = sqlx::query_scalar(
        "UPDATE channel_orchestrators r SET user_id = NULL, client = NULL, name = NULL, \
         agent_id = NULL, \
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
    let chosen: Value = sqlx::query_scalar(
        "SELECT COALESCE(default_orchestrator, 'null') FROM memberships \
         WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    let own = own::of_member(conn, account, user).await?;
    let id = chosen["agent_id"].as_str();
    let chosen = match (chosen["name"].as_str(), chosen["client"].as_str()) {
        (Some(was), _) if let Some(id) = id.and_then(|id| Uuid::parse_str(id).ok()) => {
            let now = own.iter().find(|agent| agent.id == id);
            let mut chosen = own_agent(id, now.map_or(was, |now| &now.name), user, name);
            chosen["signed_in"] = json!(now.is_some_and(|now| now.why().is_none()));
            chosen["why"] = json!(now.map_or(Some("deleted"), own::Own::why));
            chosen
        }
        (_, Some(client)) => {
            let mut chosen = outside_agent(client, user, name);
            chosen["signed_in"] = json!(apps.iter().any(|app| app == client));
            chosen
        }
        _ => Value::Null,
    };
    let mut agents: Vec<Value> = apps
        .iter()
        .map(|client| outside_agent(client, user, name))
        .collect();
    agents.extend(own.iter().map(|agent| {
        let mut listed = own_agent(agent.id, &agent.name, user, name);
        listed["why"] = json!(agent.why());
        listed
    }));
    Ok(json!({ "agent": chosen, "agents": agents }))
}

/// `GET /channels/orchestrator`: the member's default, `agent`, and `agents`,
/// those of theirs that can be chosen, here and for a channel. An own agent that
/// can't be has `why`: 'asks' or 'off'.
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
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &Who::member(&ctx)).await?;
    refuse_encrypted(&mut tx, account).await?;
    let wanted = wanted(&mut tx, account, user, params.get("agent")).await?;
    check(&mut tx, account, user, wanted.as_ref()).await?;
    // An older server takes one without `client` for none.
    let chosen = wanted.map(|Wanted { client, agent }| match agent {
        Some(agent) => json!({ "user_id": user, "agent_id": agent, "name": client }),
        None => json!({ "user_id": user, "client": client, "name": client }),
    });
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
        followers_changed(&mut tx, account, user).await?;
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
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &Who::member(&ctx)).await?;
    let wanted = wanted(&mut tx, account, user, params.get("agent")).await?;
    let channel = open(&mut tx, account, &id, true).await?;
    hold(&mut tx, &channel).await?;
    let now = choice(&mut tx, channel.id).await?;
    let same = match &wanted {
        Some(Wanted { client, agent }) => now.is(user, client, *agent),
        None => now.user.is_none(),
    };
    if now.picked && same {
        return Ok(Json(now.json(&mut tx, account, user).await?));
    }
    if now.version != version {
        let error = "Someone else changed the orchestrator. Look at it again.";
        let now = now.json(&mut tx, account, user).await?;
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({ "error": error, "code": "moved_on", "orchestrator": now }),
        ));
    }
    check(&mut tx, account, user, wanted.as_ref()).await?;
    sqlx::query(
        "INSERT INTO channel_orchestrators AS r (channel_id, account_id, picked, user_id, client, \
         name, version, changed_at, agent_id) \
         VALUES ($1, $2, true, $3, CASE WHEN $6::uuid IS NULL THEN $4 END, $4, 1, $5, $6) \
         ON CONFLICT (channel_id) DO UPDATE SET picked = true, user_id = $3, \
         client = EXCLUDED.client, name = $4, agent_id = $6, version = r.version + 1, \
         changed_at = $5",
    )
    .bind(channel.id)
    .bind(account)
    .bind(wanted.is_some().then_some(user))
    .bind(wanted.as_ref().map(|wanted| &wanted.client))
    .bind(time::now())
    .bind(wanted.as_ref().and_then(|wanted| wanted.agent))
    .execute(&mut *tx)
    .await?;
    changed(&mut tx, &[channel.id]).await?;
    tell(&mut tx, account, channel.project).await?;
    let chosen = choice(&mut tx, channel.id).await?;
    let chosen = chosen.json(&mut tx, account, user).await?;
    tx.commit().await?;
    Ok(Json(chosen))
}
