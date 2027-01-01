//! `/channels`: a channel of messages for each project and one, General, for
//! the workspace, where members and their agents write to each other. These
//! routes are for the app's own session; an outside agent has the MCP tools of
//! `ai/endpoint/channel_tools.rs`, which use the same functions.
//!
//! A project's channel is off until a member turns it on, and is read only
//! while the project is archived. Where notes are end-to-end encrypted every
//! channel is off, because the server can read the messages.
//!
//! Locks are always taken in this order: the writer's own and the workspace's
//! row ([`lock`]), a task, its project, a claim, a brief with its check, the
//! channel, the membership whose default orchestrator the channel follows, a
//! waiter, a place, a question, and the change log's. A transaction that
//! changes claims without their tasks' locks passes over those that are locked
//! instead of waiting (`claims::news`, [`member_left`] and the trigger
//! `end_project_claims`). One that locks several questions takes them in the
//! order of their messages. Only `claims::step` and `checks::check` lock places
//! before the channel: its own session's, which nobody else who holds the
//! channel waits for.
use std::collections::{HashMap, HashSet};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post as posted, put};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::identity::{self, PROJECT_SHOWN};
use super::{client_ids, live, sealed, tasks};
use crate::auth::{self, Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub(crate) mod briefs;
pub(crate) mod checks;
pub(crate) mod claims;
pub(crate) mod given;
mod left;
pub(crate) mod orchestrator;
pub(crate) mod own;
pub(crate) mod questions;
mod subagents;
pub(crate) mod waiters;

pub struct ChannelsController;

impl Controller for ChannelsController {
    const PATH: &'static str = "channels";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type ChannelsCtx = Ctx<ChannelsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/channels", get(index))
        .route("/channels/{id}", put(switch))
        .route("/channels/{id}/messages", get(messages).post(write))
        .route("/channels/{id}/read", posted(mark_read))
        .route("/channels/{id}/people", get(people))
        .route("/channels/claims", get(claims::index))
        .merge(checks::router())
        .merge(given::router())
        .merge(orchestrator::router())
        .merge(questions::router())
        .merge(waiters::router())
}

/// What the workspace's own channel is called in place of a project's id.
const GENERAL: &str = "general";
const MAX_CHARS: usize = 8_000;
const MAX_REQUEST_ID: usize = 100;
const MAX_QUOTE: usize = 300;
/// The messages one agent may post in a minute, in all its sessions.
const PER_MINUTE: i64 = 30;
/// The messages that agents may post in a thread with no member between them.
const AGENTS_ALONE: i64 = 20;
const PAGE: i64 = 50;
/// The characters after which a page ends, so that a full one stays readable.
const PAGE_CHARS: usize = 60_000;
/// The most unread messages that are counted.
const MAX_UNREAD: i64 = 100;
const MAX_MENTIONS: usize = 20;
/// How long an outside agent can be mentioned after it last used a channel, and
/// its place there is kept.
const PLACE_LASTS: TimeDelta = TimeDelta::days(30);
/// The places one app has in a channel for one member. An agent that never sends
/// its session makes a new one with each call.
const PLACES: i64 = 500;

const ENCRYPTED: &str = "Channels are off in this workspace because its notes are encrypted.";
const OFF: &str = "This project's channel is off. A member can turn it on in Aquamarine.";
const GENERAL_OFF: &str = "The General channel is off. A member can turn it on in Aquamarine.";
const READ_ONLY: &str = "This project is archived, so its channel is read only.";
const TOO_FAST: &str = "You posted 30 messages in the last minute. Wait a minute, then try again.";
const ALONE: &str = "Agents have posted 20 messages in this thread with no member between them. \
     You can post here again after a member writes.";

pub(crate) fn refused(message: impl Into<String>) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

/// How a channel is named to clients: its project's id, or [`GENERAL`].
pub(crate) fn key(project: Option<Uuid>) -> String {
    project.map_or_else(|| GENERAL.to_string(), |id| id.to_string())
}

/// Who writes or reads, always taken from the session.
pub(crate) struct Who {
    /// `channel_messages.author_kind`.
    pub(crate) kind: &'static str,
    /// The member, the agent Aquamarine runs, or the member that an outside
    /// agent is signed in for.
    pub(crate) user: Uuid,
    /// The member whose agent it is, or the member.
    pub(crate) member: Uuid,
    pub(crate) name: String,
    /// An outside agent's app; empty for the others.
    pub(crate) client: String,
    pub(crate) session: String,
    /// Whether it may see the titles of tasks.
    pub(crate) reads_tasks: bool,
}

impl Who {
    /// The agent that Aquamarine runs, if it is one.
    pub(crate) fn agent(&self) -> Option<Uuid> {
        (self.kind == "agent").then_some(self.user)
    }

    /// Whether it is the own agent `agent` or, without one, the app `client` of
    /// `member`.
    fn is(&self, member: Uuid, client: &str, agent: Option<Uuid>) -> bool {
        match agent {
            Some(_) => self.agent() == agent,
            None => self.kind == "client" && self.user == member && self.client == client,
        }
    }

    fn member(ctx: &ChannelsCtx) -> Self {
        Self {
            kind: "member",
            user: ctx.user.id,
            member: ctx.user.id,
            name: ctx.user.name.clone(),
            client: String::new(),
            session: String::new(),
            reads_tasks: true,
        }
    }
}

/// Has a writer's writes follow each other, so that two at the same moment
/// count one another and a repeat finds the first. Then has removing a member
/// wait, which locks the workspace's row before its tasks and channels.
pub(crate) async fn lock(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
) -> Result<(), sqlx::Error> {
    let key = format!("channels:{account}:{}:{}", who.user, who.client);
    client_ids::xact_lock(conn, &key).await?;
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE")
        .bind(account)
        .execute(conn)
        .await?;
    Ok(())
}

pub(crate) async fn refuse_encrypted(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<(), ApiError> {
    match sealed::current_version(conn, account, "pages").await? {
        Some(_) => Err(refused(ENCRYPTED)),
        None => Ok(()),
    }
}

/// A channel that is on.
pub(crate) struct Channel {
    pub(crate) id: Uuid,
    pub(crate) project: Option<Uuid>,
    last_number: i64,
}

/// The project that `key` names, `None` for General, and whether it is
/// archived. Held until the transaction ends, so that archiving it waits.
async fn project_of(
    conn: &mut PgConnection,
    account: Uuid,
    key: &str,
) -> Result<Option<(Uuid, bool)>, ApiError> {
    if key == GENERAL {
        return Ok(None);
    }
    let id = Uuid::parse_str(key).map_err(|_| ApiError::not_found())?;
    let id = identity::project_for_task(conn, account, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let archived: Option<bool> = sqlx::query_scalar(
        "SELECT archived_at IS NOT NULL FROM projects WHERE account_id = $1 AND id = $2 FOR SHARE",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    Ok(Some((id, archived.ok_or_else(ApiError::not_found)?)))
}

/// The channel `key` of `account`, when it is on and, for a write, not read
/// only.
pub(crate) async fn open(
    conn: &mut PgConnection,
    account: Uuid,
    key: &str,
    writes: bool,
) -> Result<Channel, ApiError> {
    refuse_encrypted(conn, account).await?;
    let project = project_of(conn, account, key).await?;
    if project.is_none() {
        sqlx::query(
            "INSERT INTO channels (account_id, enabled, created_at) \
             SELECT $1, true, $2 WHERE NOT EXISTS \
             (SELECT 1 FROM channels WHERE account_id = $1 AND project_id IS NULL) \
             ON CONFLICT DO NOTHING",
        )
        .bind(account)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    }
    let found: Option<(Uuid, i64)> = sqlx::query_as(
        "SELECT id, last_number FROM channels WHERE account_id = $1 \
         AND project_id IS NOT DISTINCT FROM $2 AND enabled",
    )
    .bind(account)
    .bind(project.map(|(id, _)| id))
    .fetch_optional(conn)
    .await?;
    let Some((id, last_number)) = found else {
        return Err(refused(if project.is_some() { OFF } else { GENERAL_OFF }));
    };
    if writes && project.is_some_and(|(_, archived)| archived) {
        return Err(refused(READ_ONLY));
    }
    Ok(Channel {
        id,
        project: project.map(|(id, _)| id),
        last_number,
    })
}

/// Locks the row of `channel` as a new message does, so that messages and changes
/// of its orchestrator wait until the transaction ends.
async fn hold(conn: &mut PgConnection, channel: &Channel) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM channels WHERE id = $1 FOR NO KEY UPDATE")
        .bind(channel.id)
        .execute(conn)
        .await?;
    Ok(())
}

/// Tells open apps and waiting agents, once the transaction commits.
async fn tell(
    conn: &mut PgConnection,
    account: Uuid,
    project: Option<Uuid>,
) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_notify($1, $2)")
        .bind(live::CHANNEL)
        .bind(json!({ "kind": "channel", "account": account, "project": project }).to_string())
        .execute(conn)
        .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Messages

/// `$1`, `$2` and `$3` are the reader's user, app and session.
const OWN: &str = "(m.author_id, m.client, m.session) IS NOT DISTINCT FROM ($1, $2, $3)";
/// Whether a message concerns the reader: it names them, or it is in a thread
/// that they wrote in before.
const CONCERNS: &str = "(EXISTS (SELECT 1 FROM channel_mentions x WHERE x.message_id = m.id \
       AND x.user_id = $1 AND x.client = $2 AND (x.session IS NULL OR x.session = $3)) \
     OR (m.thread_id IS NOT NULL AND EXISTS (SELECT 1 FROM channel_messages w \
       WHERE w.channel_id = m.channel_id AND (w.id = m.thread_id OR w.thread_id = m.thread_id) \
       AND w.number < m.number AND w.author_id = $1 AND w.client = $2 AND w.session = $3)))";

#[derive(FromRow)]
struct Message {
    id: Uuid,
    channel_id: Uuid,
    project_id: Option<Uuid>,
    number: i64,
    author_kind: String,
    author_id: Option<Uuid>,
    author_name: String,
    client: String,
    session: String,
    body: String,
    thread_id: Option<Uuid>,
    task_id: Option<Uuid>,
    created_at: NaiveDateTime,
    mentions: Vec<String>,
    concerns: bool,
    /// What it asks, when it is a question.
    question: Option<Value>,
    /// The question it answers, and whether the words are one of its choices.
    answers: Option<Uuid>,
    picked: bool,
    /// What the member picked on its sheet, and left open.
    picks: Option<Value>,
    /// Whether it approves the plan that it answers.
    approved: Option<bool>,
    /// Whether the session that asked has this answer.
    settled: bool,
    #[sqlx(json(nullable))]
    subagent: Option<subagents::Subagent>,
    /// The words of an agent's message that a member writes about.
    quote: Option<Value>,
}

/// The messages that `rest` picks, which may bind from `$4` on. `answered` is
/// the question that a message answers.
fn select(rest: &str) -> String {
    format!(
        "SELECT m.id, m.channel_id, c.project_id, m.number, m.author_kind, m.author_id, \
         m.author_name, m.client, m.session, m.body, m.thread_id, m.task_id, m.created_at, \
         ARRAY(SELECT n.name FROM channel_mentions n WHERE n.message_id = m.id ORDER BY n.name) \
           AS mentions, \
         NOT ({OWN}) AND {CONCERNS} AS concerns, \
         CASE WHEN asks.message_id IS NOT NULL THEN jsonb_build_object('text', asks.question, \
           'reason', asks.reason, 'choices', asks.choices, 'facts', asks.facts, 'sheet', asks.sheet, \
           'suggested', asks.choices[asks.suggested + 1], 'standing', asks.standing) END \
           AS question, \
         answered.message_id AS answers, COALESCE(answered.picked, false) AS picked, \
         answered.picks, \
         CASE WHEN answered.kind = 'plan' THEN COALESCE(answered.picked, false) END AS approved, \
         answered.given_at IS NOT NULL AND answered.read_at IS NOT NULL AS settled, \
         CASE WHEN sub.message_id IS NOT NULL THEN jsonb_build_object('waiter', sub.waiter_id, \
           'id', sub.agent_id, 'name', sub.name, 'user', sub.user_id, 'client', sub.client, \
           'session', sub.session, 'answers', sub.answers, 'ended', sub.answers IS NULL \
           AND {}) END AS subagent, \
         CASE WHEN m.quote IS NOT NULL THEN jsonb_build_object('message', m.quote_of, \
           'text', m.quote, 'name', CASE WHEN quoted.author_kind = 'agent' \
             THEN quoted.author_name ELSE quoted.client END, \
           'yours', (quoted.author_id, quoted.client, quoted.session) \
             IS NOT DISTINCT FROM ($1, $2, $3)) END AS quote \
         FROM channel_messages m JOIN channels c ON c.id = m.channel_id \
         LEFT JOIN channel_questions asks ON asks.message_id = m.id \
         LEFT JOIN channel_questions answered ON answered.answer_id = m.id \
         LEFT JOIN channel_messages quoted ON quoted.id = m.quote_of \
         LEFT JOIN channel_subagent_messages sub ON sub.message_id = m.id {rest}",
        subagents::ENDED_FIRST
    )
}

impl Message {
    fn json(&self, zone: Tz) -> Value {
        let mut author = if self.author_kind == "client" {
            json!({ "kind": "agent", "name": self.client, "member": self.author_name })
        } else {
            json!({ "kind": self.author_kind, "name": self.author_name })
        };
        author["user_id"] = json!(self.author_id);
        if !self.session.is_empty() {
            author["session"] = json!(self.session);
        }
        let mut message = json!({
            "id": self.id,
            "channel": key(self.project_id),
            "number": self.number,
            "author": author,
            "text": self.body,
            "thread": self.thread_id,
            "task_id": self.task_id,
            "mentions": self.mentions,
            "concerns_you": self.concerns,
            "at": time::json(self.created_at, zone),
        });
        if let Some(question) = &self.question {
            message["question"] = question.clone();
            message["question"]["sheet"] = match &question["sheet"] {
                Value::Null => Value::Null,
                sheet => super::ai::sheet::plain(sheet),
            };
        }
        if let Some(question) = self.answers {
            message["answers"] = json!(question);
            message["picked"] = json!(self.picked);
        }
        if let Some(subagent) = &self.subagent {
            message["subagent"] = subagent.json();
        }
        if let Some(quote) = &self.quote {
            message["quote"] = quote.clone();
        }
        message
    }

    /// For the agent that `who` is.
    fn for_agent(&self, who: &Who, zone: Tz) -> Value {
        let mut message = self.json(zone);
        if self.answers.is_some() {
            // An orchestrator can answer too, signed in for the same member.
            let member = self.author_kind == "member";
            message["by_your_member"] = json!(member && self.author_id == Some(who.member));
        }
        if let Some(picks) = &self.picks {
            message["picks"] = picks["picks"].clone();
            message["open"] = picks["open"].clone();
        }
        if let Some(approved) = self.approved {
            message["approved"] = json!(approved);
            if !approved {
                message["approved_note"] = json!(questions::NOT_APPROVED);
            }
        }
        if let Some(subagent) = &self.subagent {
            subagent.tell(&mut message, who, &self.author_name, &self.body);
        }
        message
    }
}

async fn message(conn: &mut PgConnection, who: &Who, id: Uuid) -> Result<Message, sqlx::Error> {
    sqlx::query_as(&select("WHERE m.id = $4"))
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(id)
        .fetch_one(conn)
        .await
}

#[derive(Default)]
pub(crate) struct Draft {
    pub(crate) text: String,
    /// A message of the thread, or a task.
    pub(crate) thread: Option<Uuid>,
    pub(crate) task: Option<Uuid>,
    pub(crate) request_id: Option<String>,
    /// The subagent that it is for, by its [`subagents::KEY`].
    subagent: Option<String>,
    /// A message of the thread by an agent, and the words of it.
    quote: Option<(Uuid, String)>,
    /// Its words aren't the writer's, so an "@Name" in them is only text.
    names_nobody: bool,
}

impl Draft {
    pub(crate) fn new(
        text: &str,
        thread: Option<&Value>,
        task: Option<&Value>,
        request_id: Option<&Value>,
    ) -> Result<Self, ApiError> {
        // Postgres keeps no NUL in text.
        let text = text.replace('\0', "").trim().to_string();
        if text.is_empty() {
            return Err(refused("Write a message."));
        }
        if text.chars().count() > MAX_CHARS {
            return Err(refused("A message can have at most 8,000 characters."));
        }
        let request_id = request_id
            .map(params::to_s)
            .map(|id| id.replace('\0', ""))
            .filter(|id| !id.trim().is_empty());
        if request_id
            .as_ref()
            .is_some_and(|id| id.chars().count() > MAX_REQUEST_ID)
        {
            return Err(refused("request_id can have at most 100 characters."));
        }
        Ok(Self {
            text,
            thread: id_in(thread, "thread")?,
            task: id_in(task, "task")?,
            request_id,
            subagent: None,
            quote: None,
            names_nobody: false,
        })
    }
}

/// The id in an argument that may be left out.
pub(crate) fn id_in(sent: Option<&Value>, name: &str) -> Result<Option<Uuid>, ApiError> {
    let text = sent.map(params::to_s).unwrap_or_default();
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    Uuid::parse_str(text)
        .map(Some)
        .map_err(|_| refused(format!("{name} is not an id.")))
}

/// Whether a message in `channel` may be about `task`: any of the workspace's
/// in General, else one of the project's.
async fn has_task(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    task: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND id = $2 \
         AND ($3::uuid IS NULL OR project_id = $3))",
    )
    .bind(account)
    .bind(task)
    .bind(channel.project)
    .fetch_one(conn)
    .await
}

/// Adds a message to `channel`, which [`open`] answered for a write, after
/// [`lock`]. The answer says whether it is new: a `request_id` sent again
/// answers the message it made first.
pub(crate) async fn post(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
    draft: Draft,
    zone: Tz,
) -> Result<(Value, bool), ApiError> {
    if draft.request_id.is_some() {
        let first: Option<(Uuid, Uuid)> = sqlx::query_as(
            "SELECT id, channel_id FROM channel_messages WHERE account_id = $1 AND author_id = $2 \
             AND client = $3 AND session = $4 AND request_id = $5",
        )
        .bind(account)
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(&draft.request_id)
        .fetch_optional(&mut *conn)
        .await?;
        match first {
            Some((id, at)) if at == channel.id => {
                return Ok((message(conn, who, id).await?.json(zone), false));
            }
            Some(_) => {
                return Err(refused("You used this request_id in another channel."));
            }
            None => {}
        }
    }
    let target = match &draft.subagent {
        Some(key) => Some(subagents::find(conn, account, channel, who, key).await?),
        None => None,
    };
    let now = time::now();
    let agent = who.kind != "member";
    if agent {
        let posted: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM channel_messages WHERE author_id = $1 AND client = $2 \
             AND created_at > $3 AND account_id = $4",
        )
        .bind(who.user)
        .bind(&who.client)
        .bind(now - TimeDelta::minutes(1))
        .bind(account)
        .fetch_one(&mut *conn)
        .await?;
        if posted >= PER_MINUTE {
            return Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, TOO_FAST));
        }
    }
    let mut task = draft.task;
    let thread = match draft.thread {
        None => None,
        Some(id) => {
            let root: Option<Uuid> = sqlx::query_scalar(
                "SELECT COALESCE(thread_id, id) FROM channel_messages \
                 WHERE channel_id = $1 AND id = $2",
            )
            .bind(channel.id)
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
            if root.is_none() {
                if !has_task(conn, account, channel, id).await? {
                    return Err(refused("This channel has no such thread."));
                }
                task = task.or(Some(id));
            }
            Some(root.unwrap_or(id))
        }
    };
    if let Some(id) = task
        && !has_task(conn, account, channel, id).await?
    {
        return Err(refused("This channel's project has no such task."));
    }
    if let Some((of, _)) = &draft.quote {
        let there: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM channel_messages WHERE channel_id = $1 AND id = $2 \
             AND COALESCE(thread_id, id) = $3 AND author_kind <> 'member')",
        )
        .bind(channel.id)
        .bind(of)
        .bind(thread)
        .fetch_one(&mut *conn)
        .await?;
        if !there {
            return Err(refused("This thread has no such message by an agent."));
        }
    }
    // Held until the message commits: a reader who sees a number has seen
    // every lower one.
    let number: i64 = sqlx::query_scalar(
        "UPDATE channels SET last_number = last_number + 1 WHERE id = $1 RETURNING last_number",
    )
    .bind(channel.id)
    .fetch_one(&mut *conn)
    .await?;
    if agent && let Some(thread) = thread {
        let alone: i64 = sqlx::query_scalar(
            "WITH thread AS (SELECT number, author_kind FROM channel_messages \
               WHERE channel_id = $1 AND (id = $2 OR thread_id = $2)) \
             SELECT count(*) FROM thread WHERE number > \
               COALESCE((SELECT max(number) FROM thread WHERE author_kind = 'member'), 0)",
        )
        .bind(channel.id)
        .bind(thread)
        .fetch_one(&mut *conn)
        .await?;
        if alone >= AGENTS_ALONE {
            return Err(refused(ALONE));
        }
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO channel_messages (account_id, channel_id, number, author_kind, author_id, \
         author_name, client, session, body, thread_id, task_id, request_id, created_at, \
         quote_of, quote) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id",
    )
    .bind(account)
    .bind(channel.id)
    .bind(number)
    .bind(who.kind)
    .bind(who.user)
    .bind(&who.name)
    .bind(&who.client)
    .bind(&who.session)
    .bind(&draft.text)
    .bind(thread)
    .bind(task)
    .bind(&draft.request_id)
    .bind(now)
    .bind(draft.quote.as_ref().map(|(of, _)| of))
    .bind(draft.quote.as_ref().map(|(_, words)| words))
    .fetch_one(&mut *conn)
    .await?;
    let handles = if draft.names_nobody {
        Vec::new()
    } else {
        handles(conn, account, channel, who).await?
    };
    let mut named = mentioned(&draft.text, &handles);
    if let Some(target) = &target {
        subagents::keep(conn, id, target).await?;
        let to = &target.agent;
        let has = |h: &&Handle| {
            (h.user, &h.client) == (to.user, &to.client)
                && (h.session.is_none() || h.session == to.session)
        };
        if !named.iter().any(has) {
            named.push(to);
        }
    } else if let Some(to) = draft.thread.filter(|_| agent) {
        subagents::answers(conn, id, who, to).await?;
    }
    for named in named {
        sqlx::query(
            "INSERT INTO channel_mentions (message_id, user_id, client, session, name) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(named.user)
        .bind(&named.client)
        .bind(&named.session)
        .bind(&named.name)
        .execute(&mut *conn)
        .await?;
    }
    if agent {
        place(conn, channel, who).await?;
    }
    tell(conn, account, channel.project).await?;
    Ok((message(conn, who, id).await?.json(zone), true))
}

// ---------------------------------------------------------------------------
// Mentions

/// Someone whom `@name` names.
struct Handle {
    name: String,
    user: Uuid,
    client: String,
    session: Option<String>,
}

/// The names that a message in `channel` may mention: the workspace's members
/// and agents, then the outside agents that used the channel in the last 30
/// days, as `@App` or `@App/session`. A name that two share names nobody,
/// except that an app signed in for several members is the writer's own.
async fn handles(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
) -> Result<Vec<Handle>, sqlx::Error> {
    let members = tasks::members(conn, account).await?;
    let mut handles: Vec<Handle> = Vec::new();
    for member in &members {
        let first = member.name.split_whitespace().next().unwrap_or_default();
        for name in [member.name.trim(), first] {
            let names = tasks::member_named(&members, name);
            if names.is_some_and(|named| named.user_id == member.user_id)
                && !handles.iter().any(|h| folded(&h.name) == folded(name))
            {
                handles.push(Handle {
                    name: name.to_string(),
                    user: member.user_id,
                    client: String::new(),
                    session: None,
                });
            }
        }
    }
    let apps: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT reader_id, client, session FROM channel_places \
         WHERE channel_id = $1 AND client <> '' AND used_at > $2 \
         ORDER BY reader_id <> $3, reader_id, client, session",
    )
    .bind(channel.id)
    .bind(time::now() - PLACE_LASTS)
    .bind(who.member)
    .fetch_all(conn)
    .await?;
    let people: HashSet<String> = handles.iter().map(|h| folded(&h.name)).collect();
    let mut users: HashMap<String, HashSet<Uuid>> = HashMap::new();
    for (user, client, _) in &apps {
        users.entry(folded(client)).or_default().insert(*user);
    }
    let mut taken = people.clone();
    for (user, client, session) in &apps {
        let app = folded(client);
        // The writer's own come first.
        let shared = *user != who.member && users[&app].len() > 1;
        // An app can't take a member's or an agent's name.
        if shared || people.contains(&app) {
            continue;
        }
        let whole = (client.clone(), None);
        let one = (format!("{client}/{session}"), Some(session.clone()));
        for (name, session) in [whole, one] {
            let empty = session.as_deref() == Some("");
            if !empty && taken.insert(folded(&name)) {
                handles.push(Handle {
                    name,
                    user: *user,
                    client: client.clone(),
                    session,
                });
            }
        }
    }
    // The longest first, so that "@Ana Lima" is not "@Ana".
    handles.sort_by_key(|h| std::cmp::Reverse(h.name.chars().count()));
    Ok(handles)
}

/// `name` without its case, as [`after`] compares it.
fn folded(name: &str) -> String {
    name.chars().flat_map(char::to_lowercase).collect()
}

/// What follows `name` in `text` when `text` starts with it, in any case.
fn after<'t>(text: &'t str, name: &str) -> Option<&'t str> {
    let mut rest = text.chars();
    for wanted in name.chars() {
        if !rest.next()?.to_lowercase().eq(wanted.to_lowercase()) {
            return None;
        }
    }
    Some(rest.as_str())
}

fn mentioned<'h>(text: &str, handles: &'h [Handle]) -> Vec<&'h Handle> {
    let mut found: Vec<&Handle> = Vec::new();
    let mut before = ' ';
    for (at, c) in text.char_indices() {
        let starts = c == '@' && !before.is_alphanumeric();
        before = c;
        if !starts {
            continue;
        }
        let named = handles.iter().find(|h| {
            after(&text[at + 1..], &h.name).is_some_and(|rest| {
                let mut rest = rest.chars();
                match rest.next() {
                    // "@App/other" names a session that isn't here.
                    Some('/') => !rest.next().is_some_and(char::is_alphanumeric),
                    Some(next) => !next.is_alphanumeric(),
                    None => true,
                }
            })
        });
        if let Some(named) = named
            && !found.iter().any(|h| std::ptr::eq(*h, named))
            && found.len() < MAX_MENTIONS
        {
            found.push(named);
        }
    }
    found
}

// ---------------------------------------------------------------------------
// Reading

/// The reader's place in `channel`, held until the transaction ends. A new
/// one starts [`PAGE`] messages back, is told of none of them, and has the
/// app's places go that nobody used for [`PLACE_LASTS`], and here those over
/// [`PLACES`].
async fn place(conn: &mut PgConnection, channel: &Channel, who: &Who) -> Result<i64, sqlx::Error> {
    let now = time::now();
    let (read_to, new): (i64, bool) = sqlx::query_as(
        "INSERT INTO channel_places (channel_id, reader_id, client, session, read_to, heard_to, \
         used_at) VALUES ($1, $2, $3, $4, GREATEST($5 - $6, 0), $5, $7) \
         ON CONFLICT (channel_id, reader_id, client, session) DO UPDATE SET used_at = $7 \
         RETURNING read_to, xmax = 0",
    )
    .bind(channel.id)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(channel.last_number)
    .bind(PAGE)
    .bind(now)
    .fetch_one(&mut *conn)
    .await?;
    if new && !who.client.is_empty() {
        sqlx::query(
            "DELETE FROM channel_places WHERE (channel_id, reader_id, client, session) IN \
             (SELECT r.channel_id, r.reader_id, r.client, r.session FROM channel_places r \
              JOIN channels c ON c.id = r.channel_id \
              WHERE c.account_id = (SELECT account_id FROM channels WHERE id = $1) \
              AND r.reader_id = $2 AND r.client = $3 \
              AND (r.used_at < $4 OR (r.channel_id = $1 AND r.used_at < \
                (SELECT n.used_at FROM channel_places n WHERE n.channel_id = $1 \
                 AND n.reader_id = $2 AND n.client = $3 \
                 ORDER BY n.used_at DESC OFFSET $6 LIMIT 1))) \
              AND NOT EXISTS (SELECT 1 FROM task_claims t WHERE t.account_id = c.account_id \
                AND t.holder_id = $2 AND t.client = $3 AND t.session = r.session \
                AND t.ended_at IS NULL AND t.expires_at > $5) \
              AND NOT EXISTS (SELECT 1 FROM channel_questions q JOIN channel_messages m \
                ON m.id = q.message_id WHERE q.account_id = c.account_id AND m.author_id = $2 \
                AND m.client = $3 AND m.session = r.session AND q.read_at IS NULL \
                AND q.ended_at IS NULL AND q.asked_at > $4) \
              FOR UPDATE OF r SKIP LOCKED)",
        )
        .bind(channel.id)
        .bind(who.user)
        .bind(&who.client)
        .bind(now - PLACE_LASTS)
        .bind(now)
        .bind(PLACES)
        .execute(conn)
        .await?;
    }
    Ok(read_to)
}

/// Notes that `who` is in use now, in every channel it has a place in, and
/// answers whether it has one. Places are locked in the order of their
/// channels, here and wherever one transaction locks several.
pub(crate) async fn used(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
) -> Result<bool, sqlx::Error> {
    let places = sqlx::query(
        "UPDATE channel_places SET used_at = $5 WHERE reader_id = $2 AND client = $3 \
         AND session = $4 AND channel_id IN (SELECT r.channel_id FROM channel_places r \
           JOIN channels c ON c.id = r.channel_id WHERE c.account_id = $1 AND r.reader_id = $2 \
           AND r.client = $3 AND r.session = $4 ORDER BY r.channel_id FOR UPDATE OF r)",
    )
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(places.rows_affected() > 0)
}

/// Notes that `who` waits until `until`, or no longer, and tells open apps of the
/// channels where that is new.
pub(crate) async fn waits(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    until: Option<NaiveDateTime>,
) -> Result<(), sqlx::Error> {
    let places: Vec<(Option<Uuid>, bool)> = sqlx::query_as(
        "WITH place AS (SELECT r.channel_id, c.project_id, COALESCE(r.waits_until > $5, false) \
             AS waited FROM channel_places r JOIN channels c ON c.id = r.channel_id \
           WHERE c.account_id = $1 AND r.reader_id = $2 AND r.client = $3 AND r.session = $4 \
           ORDER BY r.channel_id FOR UPDATE OF r) \
         UPDATE channel_places r SET waits_until = $6 FROM place \
         WHERE r.channel_id = place.channel_id AND r.reader_id = $2 AND r.client = $3 \
         AND r.session = $4 RETURNING place.project_id, place.waited",
    )
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now())
    .bind(until)
    .fetch_all(&mut *conn)
    .await?;
    for (project, waited) in places {
        if waited != until.is_some() {
            tell(conn, account, project).await?;
        }
    }
    Ok(())
}

/// An agent starts to wait. One that has used no channel gets its place in
/// General, when that is on, so that it can be mentioned there.
pub(crate) async fn arrive(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
) -> Result<(), ApiError> {
    refuse_encrypted(conn, account).await?;
    if used(conn, account, who).await? {
        return Ok(());
    }
    match open(conn, account, GENERAL, false).await {
        Ok(general) => {
            place(conn, &general, who).await?;
            Ok(())
        }
        Err(error) if error.status().is_client_error() => Ok(()),
        Err(error) => Err(error),
    }
}

/// Where a page starts: after a message's number, or before one.
enum Start {
    After(i64),
    Before(i64),
}

/// How many messages the chat looks through before it asks for each thread's
/// first one instead.
const LOOKED_AT: i64 = 1_000;

/// The numbers on one `side` of `number` that the chat shows: of messages
/// outside threads, and of the first in each task's thread. Where threads are
/// short they are among the next messages. Where they are long, few threads
/// make up a channel, and one step in the index finds the first of each.
async fn chat_numbers(
    conn: &mut PgConnection,
    channel: Uuid,
    number: i64,
    side: &str,
    order: &str,
    limit: i64,
) -> Result<Vec<i64>, sqlx::Error> {
    // A task's thread is one that no message has the id of.
    const OF_TASK: &str = "NOT EXISTS (SELECT 1 FROM channel_messages r WHERE r.id = m.thread_id)";
    let (looked, near): (i64, Vec<i64>) = sqlx::query_as(&format!(
        "WITH m AS MATERIALIZED (SELECT number, thread_id FROM channel_messages \
           WHERE channel_id = $1 AND number {side} $2 ORDER BY number {order} LIMIT {LOOKED_AT}) \
         SELECT (SELECT count(*) FROM m), ARRAY(SELECT number FROM m WHERE thread_id IS NULL \
           OR (NOT EXISTS (SELECT 1 FROM channel_messages f WHERE f.channel_id = $1 \
             AND f.thread_id = m.thread_id AND f.number < m.number) AND {OF_TASK}) \
           ORDER BY number {order} LIMIT $3)"
    ))
    .bind(channel)
    .bind(number)
    .bind(limit)
    .fetch_one(&mut *conn)
    .await?;
    if looked < LOOKED_AT || near.len() >= usize::try_from(limit).unwrap_or(0) {
        return Ok(near);
    }
    sqlx::query_scalar(&format!(
        "WITH RECURSIVE m AS ((SELECT thread_id, number FROM channel_messages \
             WHERE channel_id = $1 AND thread_id IS NOT NULL ORDER BY thread_id, number LIMIT 1) \
           UNION ALL SELECT n.thread_id, n.number FROM m CROSS JOIN LATERAL \
             (SELECT c.thread_id, c.number FROM channel_messages c WHERE c.channel_id = $1 \
              AND c.thread_id > m.thread_id ORDER BY c.thread_id, c.number LIMIT 1) n) \
         SELECT number FROM ((SELECT number FROM channel_messages WHERE channel_id = $1 \
             AND thread_id IS NULL AND number {side} $2 ORDER BY number {order} LIMIT $3) \
           UNION ALL (SELECT number FROM m WHERE number {side} $2 AND {OF_TASK} \
             ORDER BY number {order} LIMIT $3)) shown ORDER BY number {order} LIMIT $3"
    ))
    .bind(channel)
    .bind(number)
    .bind(limit)
    .fetch_all(conn)
    .await
}

/// Which of a channel's messages a page has.
#[derive(Clone, Copy)]
enum Part<'a> {
    All,
    Thread(Uuid),
    /// What was written to a subagent, by its waiter and id, and the answers.
    Subagent(Uuid, &'a str),
    Chat,
}

/// At most `limit` messages of `channel`, oldest first, the last one's number
/// and whether there are more in that direction.
async fn page(
    conn: &mut PgConnection,
    channel: &Channel,
    who: &Who,
    from: Start,
    part: Part<'_>,
    limit: i64,
) -> Result<(Vec<Message>, bool), sqlx::Error> {
    let (number, side, order) = match from {
        Start::After(number) => (number, ">", "ASC"),
        Start::Before(number) => (number, "<", "DESC"),
    };
    let limit = limit.clamp(1, PAGE);
    let mut found: Vec<Message> = if let Part::Chat = part {
        let numbers = chat_numbers(conn, channel.id, number, side, order, limit + 1).await?;
        sqlx::query_as(&select(&format!(
            "WHERE m.channel_id = $4 AND m.number = ANY($5) ORDER BY m.number {order}"
        )))
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(channel.id)
        .bind(numbers)
        .fetch_all(conn)
        .await?
    } else {
        let thread = match part {
            Part::Thread(id) => Some(id),
            _ => None,
        };
        let subagent = match part {
            Part::Subagent(waiter, id) => Some((waiter, id)),
            _ => None,
        };
        sqlx::query_as(&select(&format!(
            "WHERE m.channel_id = $4 AND m.number {side} $5 \
             AND ($6::uuid IS NULL OR m.id = $6 OR m.thread_id = $6) \
             AND ($8::uuid IS NULL OR (sub.waiter_id = $8 AND sub.agent_id = $9)) \
             ORDER BY m.number {order} LIMIT $7"
        )))
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(channel.id)
        .bind(number)
        .bind(thread)
        .bind(limit + 1)
        .bind(subagent.map(|(waiter, _)| waiter))
        .bind(subagent.map(|(_, id)| id))
        .fetch_all(conn)
        .await?
    };
    let mut chars = 0;
    let fits = found
        .iter()
        .take(usize::try_from(limit).unwrap_or(1))
        .take_while(|m| {
            chars += m.body.chars().count();
            chars <= PAGE_CHARS
        })
        .count();
    let more = found.len() > fits;
    found.truncate(fits);
    if side == "<" {
        found.reverse();
    }
    Ok((found, more))
}

fn limit_of(sent: Option<&Value>) -> i64 {
    sent.and_then(params::integer).unwrap_or(PAGE)
}

fn listed(found: &[Message], who: &Who, zone: Tz) -> Vec<Value> {
    found.iter().map(|m| m.for_agent(who, zone)).collect()
}

/// An agent's read of `channel`: from its place, which moves past what the
/// answer holds, or after the number it sends, which also moves it there. A
/// thread is read whole and moves nothing.
pub(crate) async fn read(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
    args: &Map<String, Value>,
    zone: Tz,
) -> Result<Value, ApiError> {
    given::arrives(conn, account, who).await?;
    let place = place(conn, channel, who).await?;
    let thread = id_in(args.get("thread"), "thread")?;
    let sent = args.get("after").and_then(params::integer);
    let after = match (sent, thread) {
        (Some(after), _) => after.max(0),
        (None, Some(_)) => 0,
        (None, None) => place,
    };
    let limit = limit_of(args.get("limit"));
    let part = thread.map_or(Part::All, Part::Thread);
    let (found, more) = page(conn, channel, who, Start::After(after), part, limit).await?;
    if thread.is_none() {
        // A message that came since `open` is in `found`, and a number past
        // the last message would skip those to come.
        let to = found
            .last()
            .map_or(after.min(channel.last_number), |m| m.number);
        sqlx::query(
            "UPDATE channel_places SET read_to = GREATEST(read_to, $5) WHERE channel_id = $1 \
             AND reader_id = $2 AND client = $3 AND session = $4",
        )
        .bind(channel.id)
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(to)
        .execute(&mut *conn)
        .await?;
    }
    let found = questions::given(conn, account, who, found).await?;
    subagents::handed(conn, who, &found).await?;
    Ok(json!({
        "channel": key(channel.project),
        "messages": listed(&found, who, zone),
        "more": more,
    }))
}

/// The channels that are on, of projects that are not merged into others.
pub(super) fn shown() -> String {
    format!(
        "c.enabled AND (c.project_id IS NULL OR EXISTS (SELECT 1 FROM projects \
         WHERE projects.id = c.project_id AND {PROJECT_SHOWN}))"
    )
}

/// The channels that are on, for an agent: each one's unread count, and its
/// project's name for one that may read projects.
pub(crate) async fn on(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    names: bool,
) -> Result<Value, ApiError> {
    // Makes the row of General.
    match open(conn, account, GENERAL, false).await {
        Err(error) if error.body()["error"] != json!(GENERAL_OFF) => return Err(error),
        _ => {}
    }
    let found: Vec<(Option<Uuid>, Option<String>, bool, i64)> = sqlx::query_as(&format!(
        "SELECT c.project_id, p.name, p.archived_at IS NOT NULL, \
         (SELECT count(*) FROM (SELECT 1 FROM channel_messages m WHERE m.channel_id = c.id \
           AND m.number > COALESCE(r.read_to, c.last_number - {PAGE}) AND NOT ({OWN}) \
           LIMIT {MAX_UNREAD}) unread) \
         FROM channels c LEFT JOIN projects p ON p.id = c.project_id \
         LEFT JOIN channel_places r ON r.channel_id = c.id AND r.reader_id = $1 \
           AND r.client = $2 AND r.session = $3 \
         WHERE c.account_id = $4 AND {} ORDER BY c.project_id IS NOT NULL, p.position, p.id",
        shown()
    ))
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(account)
    .fetch_all(conn)
    .await?;
    let channels: Vec<Value> = found
        .into_iter()
        .map(|(project, name, read_only, unread)| {
            let mut channel =
                json!({ "channel": key(project), "read_only": read_only, "unread": unread });
            if names {
                channel["name"] = json!(name.unwrap_or_else(|| "General".into()));
            }
            channel
        })
        .collect();
    Ok(json!({ "channels": channels }))
}

/// The new messages that concern an agent, at most 20, in every channel it
/// has a place in. A wait answers each once; a read still has them.
pub(crate) async fn concerning(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    given::arrives(conn, account, who).await?;
    // Two waits of one session at the same moment: the second looks after the first.
    sqlx::query(
        "SELECT 1 FROM channel_places r JOIN channels c ON c.id = r.channel_id \
         WHERE c.account_id = $1 AND r.reader_id = $2 AND r.client = $3 AND r.session = $4 \
         ORDER BY r.channel_id FOR UPDATE OF r",
    )
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .execute(&mut *conn)
    .await?;
    let found = unheard(conn, account, who, HEARD).await?;
    heard(conn, who, &last_of_each(&found)).await?;
    let found = questions::given(conn, account, who, found).await?;
    subagents::handed(conn, who, &found).await?;
    Ok(listed(&found, who, zone))
}

/// The most messages that a wait answers.
const HEARD: i64 = 20;

/// The first `limit` messages that concern an agent and that it neither read
/// nor heard.
async fn unheard(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    limit: i64,
) -> Result<Vec<Message>, sqlx::Error> {
    sqlx::query_as(&select(&format!(
        "JOIN channel_places r ON r.channel_id = m.channel_id AND r.reader_id = $1 \
           AND r.client = $2 AND r.session = $3 \
         WHERE c.account_id = $4 AND {} AND m.number > GREATEST(r.read_to, r.heard_to) \
         AND NOT ({OWN}) AND {CONCERNS} ORDER BY m.channel_id, m.number LIMIT $5",
        shown()
    )))
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(account)
    .bind(limit)
    .fetch_all(conn)
    .await
}

/// The number of the last of `found` in each of their channels.
fn last_of_each(found: &[Message]) -> Vec<(Uuid, i64)> {
    found
        .chunk_by(|a, b| a.channel_id == b.channel_id)
        .filter_map(|channel| channel.last())
        .map(|last| (last.channel_id, last.number))
        .collect()
}

/// Notes that an agent heard the messages of each channel up to a number.
async fn heard(
    conn: &mut PgConnection,
    who: &Who,
    marks: &[(Uuid, i64)],
) -> Result<(), sqlx::Error> {
    for (channel, number) in marks {
        sqlx::query(
            "UPDATE channel_places SET heard_to = GREATEST(heard_to, $5), used_at = $6 \
             WHERE channel_id = $1 AND reader_id = $2 AND client = $3 AND session = $4",
        )
        .bind(channel)
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(number)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// How many new messages concern each session of `client` signed in for `user`
/// that used a channel in the last hour, or has an answer to a question that it
/// didn't read, without those that have none. One query
/// for all of them: it starts at the mentions of the app and at the threads that
/// it wrote in, so it doesn't look at each message for each session. It picks
/// what [`CONCERNS`] does.
pub(crate) async fn unread_of(
    pool: &PgPool,
    account: Uuid,
    user: Uuid,
    client: &str,
) -> Result<Vec<(String, i64)>, ApiError> {
    let mut conn = pool.acquire().await?;
    let unread: Vec<(String, i64)> = sqlx::query_as(&format!(
        "WITH places AS MATERIALIZED (SELECT r.channel_id, r.session, \
             GREATEST(r.read_to, r.heard_to) AS seen \
           FROM channel_places r JOIN channels c ON c.id = r.channel_id \
           WHERE c.account_id = $1 AND r.reader_id = $2 AND r.client = $3 \
           AND (r.used_at > $4 OR EXISTS (SELECT 1 FROM channel_questions q \
             JOIN channel_messages o ON o.id = q.message_id WHERE o.channel_id = r.channel_id \
             AND q.account_id = $1 AND q.answer_id IS NOT NULL AND q.read_at IS NULL \
             AND (o.author_id, o.client, o.session) = ($2, $3, r.session))) \
           AND c.last_number > GREATEST(r.read_to, r.heard_to) AND {}), \
         threads AS MATERIALIZED (SELECT w.channel_id, w.session, \
             COALESCE(w.thread_id, w.id) AS thread, min(w.number) AS since \
           FROM channel_messages w JOIN places p USING (channel_id, session) \
           WHERE w.author_id = $2 AND w.client = $3 GROUP BY 1, 2, 3), \
         named AS MATERIALIZED (SELECT m.id, m.channel_id, m.number, m.author_id, m.client, \
             m.session AS author_session, x.session \
           FROM channel_mentions x JOIN channel_messages m ON m.id = x.message_id \
           WHERE x.user_id = $2 AND x.client = $3), \
         found AS (SELECT p.session, n.id FROM named n \
             JOIN places p ON p.channel_id = n.channel_id AND n.number > p.seen \
             WHERE (n.session IS NULL OR n.session = p.session) \
             AND (n.author_id, n.client, n.author_session) IS DISTINCT FROM ($2, $3, p.session) \
           UNION SELECT p.session, m.id FROM places p \
             JOIN threads t USING (channel_id, session) \
             JOIN channel_messages m ON m.channel_id = p.channel_id AND m.thread_id = t.thread \
               AND m.number > GREATEST(p.seen, t.since) \
             WHERE (m.author_id, m.client, m.session) IS DISTINCT FROM ($2, $3, p.session)) \
         SELECT session, count(*) FROM found GROUP BY session ORDER BY session LIMIT 20",
        shown()
    ))
    .bind(account)
    .bind(user)
    .bind(client)
    .bind(time::now() - TimeDelta::hours(1))
    .fetch_all(&mut *conn)
    .await?;
    if unread.is_empty() || refuse_encrypted(&mut conn, account).await.is_err() {
        return Ok(Vec::new());
    }
    Ok(unread)
}

/// Takes a member who leaves out of the channels. Their messages stay; their
/// agents' claims lapse now, so another agent can take the tasks. A claim that
/// someone has locked is passed over, because they may wait for another one that
/// this has: it counts as over without a member.
pub(crate) async fn member_left(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE task_claims SET expires_at = LEAST(expires_at, $3), told = true \
         WHERE id IN (SELECT id FROM task_claims WHERE account_id = $1 AND (holder_id = $2 \
           OR holder_id IN (SELECT id FROM users WHERE is_agent AND owner_id = $2)) \
         AND ended_at IS NULL FOR UPDATE SKIP LOCKED)",
    )
    .bind(account)
    .bind(user)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM channel_places WHERE (channel_id, reader_id, client, session) IN \
         (SELECT r.channel_id, r.reader_id, r.client, r.session FROM channel_places r \
          JOIN channels c ON c.id = r.channel_id WHERE c.account_id = $1 AND r.reader_id = $2 \
          ORDER BY r.channel_id FOR UPDATE OF r)",
    )
    .bind(account)
    .bind(user)
    .execute(&mut *conn)
    .await?;
    briefs::member_left(conn, account, user).await?;
    // First all of their questions, as a transaction locks questions in one order.
    questions::member_left(conn, account, user).await?;
    orchestrator::member_left(conn, account, user).await
}

/// Every channel of the workspace with its messages, for the export. An export
/// for an agent, whose token can ask for one, leaves out the answers that can
/// still be undone.
pub(crate) async fn exported(
    conn: &mut PgConnection,
    account: Uuid,
    app: bool,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let channels: Vec<(Uuid, Option<Uuid>, bool)> = sqlx::query_as(
        "SELECT id, project_id, enabled FROM channels WHERE account_id = $1 ORDER BY created_at, id",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::with_capacity(channels.len());
    for (id, project, enabled) in channels {
        let messages: Vec<Message> =
            sqlx::query_as(&select("WHERE m.channel_id = $4 ORDER BY m.number"))
                .bind(None::<Uuid>)
                .bind("")
                .bind("")
                .bind(id)
                .fetch_all(&mut *conn)
                .await?;
        let asked = questions::exported(conn, id, app, zone).await?;
        let mut given = briefs::exported(conn, id).await?;
        let messages: Vec<Value> = messages
            .iter()
            .filter(|m| {
                let question = m.answers.and_then(|id| asked.get(&id));
                question.is_none_or(|q| !q["answer"].is_null())
            })
            .map(|m| (m, asked.get(&m.id).cloned()))
            .map(|(m, question)| {
                let mut message = m.json(zone);
                if let Some(fields) = message.as_object_mut() {
                    fields.remove("channel");
                    fields.remove("concerns_you");
                    if let Some(question) = question {
                        fields.insert("question".into(), question);
                    }
                    if let Some(brief) = given.remove(&m.id) {
                        fields.insert("brief".into(), brief);
                    }
                }
                message
            })
            .collect();
        let orchestrator = orchestrator::exported(conn, id).await?;
        out.push(json!({
            "project_id": project,
            "on": enabled,
            "orchestrator": orchestrator,
            "messages": messages,
        }));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Routes

/// A token, an extension or a run has the MCP tools, where it writes as
/// itself and not as the member.
fn app_only(ctx: &ChannelsCtx) -> Result<(), ApiError> {
    if ctx.session.app() {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "only the app's own session uses these routes; an agent has the MCP tools",
        ))
    }
}

/// `GET /channels`: General, then each project's channel, also those that are
/// off, with how many messages the member has not read, at most 100.
async fn index(ctx: ChannelsCtx, State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    refuse_encrypted(&mut conn, ctx.account.id).await?;
    Ok(Json(json!(list(&mut conn, &ctx, None).await?)))
}

/// Whether a channel of `account` holds a message, a project's channel is on,
/// or `user` has an agent to talk to there: an outside one that is connected and
/// can work on tasks, or their own one on Auto.
pub(crate) async fn in_use(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<bool, sqlx::Error> {
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM channels c LEFT JOIN projects p ON p.id = c.project_id \
         WHERE c.account_id = $1 AND (c.last_number > 0 \
           OR (c.enabled AND p.id IS NOT NULL AND p.archived_at IS NULL)))",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    Ok(used
        || auth::agents_of(conn, account, user)
            .await?
            .iter()
            .any(orchestrator::works)
        || own::of_member(conn, account, user)
            .await?
            .iter()
            .any(|own| own.why().is_none()))
}

/// The channels of `GET /channels`, or only the one `key` names.
async fn list(
    conn: &mut PgConnection,
    ctx: &ChannelsCtx,
    key_of: Option<&str>,
) -> Result<Vec<Value>, ApiError> {
    type Row = (
        Option<Uuid>,
        Option<String>,
        bool,
        bool,
        Option<Uuid>,
        i64,
        i64,
    );
    let found: Vec<Row> = sqlx::query_as(&format!(
        "SELECT p.id, p.name, p.archived_at IS NOT NULL, COALESCE(c.enabled, p.id IS NULL), \
         c.turned_on_by, COALESCE(c.last_number, 0), \
         (SELECT count(*) FROM (SELECT 1 FROM channel_messages m WHERE m.channel_id = c.id \
           AND c.enabled AND m.number > COALESCE(r.read_to, 0) \
           AND NOT ({OWN}) LIMIT {MAX_UNREAD}) unread) \
         FROM (SELECT NULL::uuid AS id, NULL::text AS name, NULL::timestamp AS archived_at, \
             0 AS position \
           UNION ALL SELECT id, name, archived_at, position FROM projects \
             WHERE account_id = $4 AND {PROJECT_SHOWN}) p \
         LEFT JOIN channels c ON c.account_id = $4 AND c.project_id IS NOT DISTINCT FROM p.id \
         LEFT JOIN channel_places r ON r.channel_id = c.id AND r.reader_id = $1 \
           AND r.client = $2 AND r.session = $3 \
         ORDER BY p.id IS NOT NULL, p.position, p.id"
    ))
    .bind(ctx.user.id)
    .bind("")
    .bind("")
    .bind(ctx.account.id)
    .fetch_all(conn)
    .await?;
    Ok(found
        .into_iter()
        .filter(|row| key_of.is_none_or(|wanted| key(row.0) == wanted))
        .map(|(project, name, archived, on, by, last, unread)| {
            json!({
                "id": key(project),
                "project_id": project,
                "name": name.unwrap_or_else(|| "General".into()),
                "on": on,
                "read_only": archived,
                "turned_on_by": by,
                "last_number": last,
                "unread": unread,
            })
        })
        .collect())
}

/// `PUT /channels/:id` with `on`: turns the channel on or off, and keeps who
/// turned it on. Its messages stay while it is off.
async fn switch(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let account = ctx.account.id;
    let on = params
        .get("on")
        .and_then(params::boolean)
        .ok_or_else(params::bad_request)?;
    let mut tx = state.pool.begin().await?;
    refuse_encrypted(&mut tx, account).await?;
    let project = project_of(&mut tx, account, &id).await?;
    if project.is_some_and(|(_, archived)| archived) {
        return Err(refused(READ_ONLY));
    }
    let project = project.map(|(id, _)| id);
    // One at a time, so that the first of two members who turn it on is kept.
    client_ids::xact_lock(&mut tx, &format!("channel:{account}:{}", key(project))).await?;
    let changed = sqlx::query(
        "UPDATE channels SET enabled = $3, turned_on_by = CASE WHEN $3 THEN $4 END, \
         turned_on_at = CASE WHEN $3 THEN $5::timestamp END \
         WHERE account_id = $1 AND project_id IS NOT DISTINCT FROM $2 AND enabled <> $3",
    )
    .bind(account)
    .bind(project)
    .bind(on)
    .bind(ctx.user.id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    // General is on without a row, and a project's channel is off without one.
    let mut turned = changed > 0;
    if changed == 0 && on == project.is_some() {
        let made = sqlx::query(
            "INSERT INTO channels (account_id, project_id, enabled, turned_on_by, turned_on_at, \
             created_at) SELECT $1, $2, $3, CASE WHEN $3 THEN $4::uuid END, \
             CASE WHEN $3 THEN $5::timestamp END, $5 WHERE NOT EXISTS (SELECT 1 FROM channels \
             WHERE account_id = $1 AND project_id IS NOT DISTINCT FROM $2) \
             ON CONFLICT DO NOTHING",
        )
        .bind(account)
        .bind(project)
        .bind(on)
        .bind(ctx.user.id)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
        turned = made.rows_affected() > 0;
    }
    if on && turned {
        own::arrives_in(&mut tx, account, project).await?;
    }
    tell(&mut tx, account, project).await?;
    let channel = list(&mut tx, &ctx, Some(&key(project))).await?.pop();
    tx.commit().await?;
    channel.map(Json).ok_or_else(ApiError::not_found)
}

/// What the chat shows under each of the messages `ids`: its replies, the time
/// of the last one, and its task, whose title is null once it is deleted.
async fn beneath(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[Uuid],
    zone: Tz,
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    type Row = (
        Uuid,
        i64,
        Option<NaiveDateTime>,
        Option<Uuid>,
        Option<String>,
        Option<String>,
        Option<i64>,
    );
    let found: Vec<Row> = sqlx::query_as(
        "SELECT m.id, t.replies, t.last_at, k.task, w.title, w.status, w.board_column::bigint \
         FROM channel_messages m \
         CROSS JOIN LATERAL (SELECT count(*) AS replies, max(a.created_at) AS last_at \
           FROM channel_messages a WHERE a.channel_id = m.channel_id \
           AND a.thread_id = COALESCE(m.thread_id, m.id) AND a.number > m.number) t \
         CROSS JOIN LATERAL (SELECT COALESCE(m.thread_id, m.task_id) AS task) k \
         LEFT JOIN tasks w ON w.id = k.task AND w.account_id = $1 \
         WHERE m.account_id = $1 AND m.id = ANY($2)",
    )
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    Ok(found
        .into_iter()
        .map(|(id, replies, last, task, title, status, column)| {
            let task = task.map(|task| {
                json!({ "id": task, "title": title, "status": status, "board_column": column })
            });
            let last = last.map(|at| time::json(at, zone));
            (
                id,
                json!({ "id": id, "replies": replies, "last_reply_at": last, "task": task }),
            )
        })
        .collect())
}

/// The messages of the chat whose thread has a message after `number`.
async fn answered_since(
    conn: &mut PgConnection,
    channel: Uuid,
    number: i64,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COALESCE((SELECT r.id FROM channel_messages r WHERE r.id = n.thread_id), \
           (SELECT f.id FROM channel_messages f WHERE f.channel_id = $1 \
             AND f.thread_id = n.thread_id ORDER BY f.number LIMIT 1)) \
         FROM (SELECT DISTINCT thread_id FROM (SELECT thread_id FROM channel_messages \
           WHERE channel_id = $1 AND number > $2 ORDER BY number DESC LIMIT 1000) late \
           WHERE thread_id IS NOT NULL) n",
    )
    .bind(channel)
    .bind(number)
    .fetch_all(conn)
    .await
}

/// How many replies the chat looks through for those the member hasn't read.
const REPLIES_LOOKED_AT: i64 = 200;

/// The threads with replies by others after the member's place, the first such
/// reply first: the message of the chat that each is under, and the numbers of
/// its first and last one. `to` is the number up to which none is missing.
async fn unread_threads(
    conn: &mut PgConnection,
    channel: &Channel,
    who: &Who,
) -> Result<Value, sqlx::Error> {
    // `first` is null where only the message of the chat itself is new.
    let found: Vec<(Uuid, i64, Option<i64>, i64, i64)> = sqlx::query_as(&format!(
        "WITH late AS MATERIALIZED (SELECT m.thread_id, m.number FROM channel_messages m \
           WHERE m.channel_id = $4 AND m.thread_id IS NOT NULL AND NOT ({OWN}) \
           AND m.number > COALESCE((SELECT read_to FROM channel_places WHERE channel_id = $4 \
             AND reader_id = $1 AND client = $2 AND session = $3), 0) \
           ORDER BY m.number LIMIT {REPLIES_LOOKED_AT}) \
         SELECT f.id, f.number, min(n.number) FILTER (WHERE n.number > f.number) AS first, \
           max(n.number), (SELECT count(*) FROM late) \
         FROM late n CROSS JOIN LATERAL (SELECT id, number FROM channel_messages \
             WHERE id = n.thread_id \
           UNION ALL (SELECT id, number FROM channel_messages WHERE channel_id = $4 \
             AND thread_id = n.thread_id ORDER BY number LIMIT 1) ORDER BY number LIMIT 1) f \
         GROUP BY f.id, f.number ORDER BY first"
    ))
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(channel.id)
    .fetch_all(conn)
    .await?;
    let whole = found.first().is_none_or(|row| row.4 < REPLIES_LOOKED_AT);
    let last = found.iter().map(|row| row.3).max();
    let threads: Vec<Value> = found
        .iter()
        .filter_map(|(id, number, first, last, _)| {
            first.map(|first| json!({ "id": id, "number": number, "first": first, "last": last }))
        })
        .collect();
    let to = last.filter(|_| !whole).unwrap_or(channel.last_number);
    Ok(json!({ "threads": threads, "to": to }))
}

/// `GET /channels/:id/messages`: at most `limit` (50) messages, oldest first:
/// those `after` a number, those just `before` one, or the newest. `more` says
/// whether that side has others, and `last` is the number of the channel's last
/// message. With `thread`, only that thread's, and its `task` if it is one's.
/// A question has its card, and `standing` is where a thread's work stands.
/// With `subagent`, those written to that subagent and their answers. After a number,
/// `answered` has the messages whose subagent [ended first](subagents::ended_first).
/// With `chat`, those outside threads and the first of each task's thread, each
/// with what is [`beneath`] it; after a number, `answered` has the earlier ones
/// with new replies too. `unread` has the [`unread_threads`], and with `left` too,
/// `left` has what came [`left::since`] the member's last visit.
async fn messages(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let number = |name: &str| params.get(name).and_then(params::integer);
    let from = match (number("after"), number("before")) {
        (Some(after), _) => Start::After(after),
        (None, before) => Start::Before(before.unwrap_or(i64::MAX)),
    };
    let thread = id_in(params.get("thread"), "thread")?;
    let limit = limit_of(params.get("limit"));
    let mut tx = state.pool.begin().await?;
    let channel = open(&mut tx, ctx.account.id, &id, false).await?;
    let who = Who::member(&ctx);
    let chat = params.get("chat").and_then(params::boolean) == Some(true);
    let since = match from {
        Start::After(number) if chat => Some(number),
        _ => None,
    };
    let subagent = params.get("subagent").map(params::to_s);
    let part = if chat {
        Part::Chat
    } else if let Some(key) = &subagent {
        let (waiter, id) = subagents::parsed(key).ok_or_else(ApiError::not_found)?;
        Part::Subagent(waiter, id)
    } else {
        thread.map_or(Part::All, Part::Thread)
    };
    let (found, more) = page(&mut tx, &channel, &who, from, part, limit).await?;
    let mut answer = json!({
        "messages": found.iter().map(|m| m.json(ctx.zone)).collect::<Vec<_>>(),
        "more": more,
        "last": channel.last_number,
    });
    let asked: Vec<Uuid> = found
        .iter()
        .filter(|m| m.question.is_some())
        .map(|m| m.id)
        .collect();
    let mut asked =
        questions::among(&mut tx, ctx.account.id, ctx.user.id, &asked, ctx.zone).await?;
    for (n, message) in found.iter().enumerate() {
        if let Some(question) = asked.remove(&message.id) {
            answer["messages"][n]["question"] = question;
        } else if let Some(fields) = answer["messages"][n].as_object_mut() {
            // Another member's plan is only its message.
            fields.remove("question");
        }
    }
    let ids: Vec<Uuid> = found.iter().map(|m| m.id).collect();
    let mut given = briefs::among(&mut tx, &ids).await?;
    for (n, message) in found.iter().enumerate() {
        if let Some(brief) = given.remove(&message.id) {
            answer["messages"][n]["brief"] = brief;
        }
    }
    let mut ended = match number("after") {
        Some(_) => subagents::ended_first(&mut tx, channel.id, &who, ctx.zone).await?,
        None => Vec::new(),
    };
    if chat {
        let mut ids: Vec<Uuid> = found.iter().map(|m| m.id).collect();
        let shown = ids.len();
        if let Some(number) = since {
            let earlier = answered_since(&mut tx, channel.id, number).await?;
            ids.extend(
                earlier
                    .into_iter()
                    .filter(|id| !found.iter().any(|m| m.id == *id)),
            );
        }
        let mut under = beneath(&mut tx, ctx.account.id, &ids, ctx.zone).await?;
        let mut take =
            |ids: &[Uuid]| -> Vec<Value> { ids.iter().filter_map(|id| under.remove(id)).collect() };
        for (n, more) in take(&ids[..shown]).into_iter().enumerate() {
            for field in ["replies", "last_reply_at", "task"] {
                answer["messages"][n][field] = more[field].clone();
            }
        }
        ended.extend(take(&ids[shown..]));
        answer["unread"] = unread_threads(&mut tx, &channel, &who).await?;
        if params.get("left").and_then(params::boolean) == Some(true) {
            let account = ctx.account.id;
            answer["left"] = left::since(&mut tx, account, &channel, &who, ctx.zone).await?;
        }
    } else if let Some(id) = thread {
        let task: Option<(String, String, i64)> = sqlx::query_as(
            "SELECT title, status, board_column::bigint FROM tasks WHERE account_id = $1 AND id = $2",
        )
        .bind(ctx.account.id)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        answer["task"] = json!(task.map(|(title, status, column)| {
            json!({ "id": id, "title": title, "status": status, "board_column": column })
        }));
        answer["standing"] = questions::standing(&mut tx, channel.id, id, ctx.zone).await?;
    }
    answer["answered"] = json!(ended);
    tx.commit().await?;
    Ok(Json(answer))
}

/// `GET /channels/:id/people`: `mention`, whom a message of the member may
/// name, `recent`, the members and agents that used the channel in the last
/// 30 days, the last one first, an agent with when it did, `waiting`, the agents
/// that wait, `running`, the subagents of each, and the channel's `orchestrator`. The
/// member's own agent has in `why` what keeps it from starting.
async fn people(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let channel = open(&mut tx, account, &id, false).await?;
    let who = Who::member(&ctx);
    let members = tasks::members(&mut tx, account).await?;
    let mut handles = handles(&mut tx, account, &channel, &who).await?;
    // Not a member's first name beside the whole one.
    handles.retain(|h| {
        !h.client.is_empty()
            || !members
                .iter()
                .any(|m| m.user_id == h.user && m.name.trim() != h.name)
    });
    handles.sort_by_cached_key(|h| (!h.client.is_empty(), folded(&h.name)));
    let named = |user: Uuid| members.iter().find(|m| m.user_id == user);
    let mention: Vec<Value> = handles
        .iter()
        .map(|h| {
            let member = named(h.user).filter(|_| !h.client.is_empty());
            json!({ "name": h.name, "user_id": h.user, "member": member.map(|m| &m.name) })
        })
        .collect();
    let recent: Vec<(Uuid, String, String, bool, NaiveDateTime)> = sqlx::query_as(
        "SELECT r.reader_id, r.client, u.name, u.is_agent, max(r.used_at) FROM channel_places r \
         JOIN users u ON u.id = r.reader_id WHERE r.channel_id = $1 AND r.used_at > $2 \
         GROUP BY 1, 2, 3, 4 ORDER BY max(r.used_at) DESC, 1, 2 LIMIT 50",
    )
    .bind(channel.id)
    .bind(time::now() - PLACE_LASTS)
    .fetch_all(&mut *tx)
    .await?;
    let waiting = waiters::waiting_in(&mut tx, account, channel.id).await?;
    let running = waiters::running_in(&mut tx, channel.id, ctx.zone).await?;
    let orchestrator = orchestrator::choice(&mut tx, channel.id).await?;
    let orchestrator = orchestrator.json(&mut tx, account, who.user).await?;
    let mut held = HashMap::new();
    for (agent, ..) in recent.iter().filter(|(.., is_agent, _)| *is_agent) {
        held.insert(*agent, own::held(&mut tx, account, *agent, who.user).await?);
    }
    tx.commit().await?;
    let recent: Vec<Value> = recent
        .into_iter()
        .map(|(user, client, name, agent, at)| {
            let at = time::json(at, ctx.zone);
            if !client.is_empty() {
                json!({ "kind": "agent", "name": client, "member": name, "user_id": user, "at": at })
            } else if agent {
                let why = held.get(&user).copied().flatten();
                json!({ "kind": "agent", "name": name, "user_id": user, "at": at, "why": why })
            } else {
                // When a member was here is not for the others.
                json!({ "kind": "member", "name": name, "user_id": user })
            }
        })
        .collect();
    Ok(Json(json!({
        "mention": mention, "recent": recent, "waiting": waiting, "running": running,
        "orchestrator": orchestrator,
    })))
}

/// `POST /channels/:id/messages` with `text` and optionally `thread`, `task`,
/// `subagent`, which it is for, `quote` with the `text` of an agent's `message` in the
/// thread, and `request_id`: 201 with the message, or 200 with the one that the same
/// `request_id` made before.
async fn write(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    app_only(&ctx)?;
    let account = ctx.account.id;
    let mut draft = Draft::new(
        &params.text("text"),
        params.get("thread"),
        params.get("task"),
        params.get("request_id"),
    )?;
    let subagent = params.get("subagent").filter(|key| params::present(key));
    draft.subagent = subagent.map(params::to_s);
    if let Some(quote) = params.get("quote").filter(|quote| quote.is_object()) {
        let of = id_in(quote.get("message"), "message")?;
        let words = questions::line(&params::to_s(&quote["text"]));
        if words.chars().count() > MAX_QUOTE {
            return Err(refused("A quote can have at most 300 characters."));
        }
        draft.quote = of.zip(Some(words).filter(|words| !words.is_empty()));
    }
    let who = Who::member(&ctx);
    let mut tx = state.pool.begin().await?;
    lock(&mut tx, account, &who).await?;
    let channel = open(&mut tx, account, &id, true).await?;
    let (message, new) = post(&mut tx, account, &channel, &who, draft, ctx.zone).await?;
    tx.commit().await?;
    let status = if new {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((status, Json(message)))
}

/// `POST /channels/:id/read` with `number`: the member has read up to that
/// message. A lower number than before moves nothing. The first read after
/// [`left::AWAY`] begins a visit.
async fn mark_read(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    app_only(&ctx)?;
    let number = params
        .get("number")
        .and_then(params::integer)
        .ok_or_else(params::bad_request)?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let channel = open(&mut tx, account, &id, false).await?;
    sqlx::query(
        "INSERT INTO channel_places AS r (channel_id, reader_id, read_to, used_at) \
         VALUES ($1, $2, $3, $4) ON CONFLICT (channel_id, reader_id, client, session) \
         DO UPDATE SET read_to = GREATEST(r.read_to, $3), used_at = $4, \
         left_at = CASE WHEN r.used_at <= $5 THEN r.used_at ELSE r.left_at END, \
         back_at = CASE WHEN r.used_at <= $5 THEN $4 ELSE r.back_at END",
    )
    .bind(channel.id)
    .bind(ctx.user.id)
    .bind(number.clamp(0, channel.last_number))
    .bind(time::now())
    .bind(time::now() - left::AWAY)
    .execute(&mut *tx)
    .await?;
    // The member's other devices show the new count.
    tell(&mut tx, account, channel.project).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
