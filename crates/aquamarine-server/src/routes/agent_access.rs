//! What a member allowed one of their outside agents beside its token's own access,
//! and what it asks for. The agent asks with the MCP tool `access_request`
//! (`ai/endpoint/access.rs`); the member answers in Needs you, in the project's
//! channel or in Settings, which these routes are for.
//!
//! Nothing here is a scope: [`Session::allows`](crate::auth::Session::allows) and all
//! that asks it don't know of these rows. Only `ai/endpoint/access.rs` reads
//! [`held`], for the tools it lists, so every other way in refuses as before.
//!
//! A row counts only while [`reach_sql`] holds: its project is there, neither archived
//! nor merged into another, and what it is about isn't end-to-end encrypted.
//!
//! Locks, in this order: the workspace, the token, projects, rows by their id, and
//! then what a deletion changes.
use std::collections::HashMap;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::ai::endpoint::access as tool;
use super::ai::left_off::lock_accounts;
use super::identity::PROJECT_SHOWN;
use super::sealed::CORE;
use crate::access::Level;
use crate::auth::{self, Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct AgentAccessController;

impl Controller for AgentAccessController {
    const PATH: &'static str = "agent_access";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type AccessCtx = Ctx<AgentAccessController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/agent_access", get(of_channel))
        .route("/agent_access/answer", post(answer))
        .route("/agent_access/undo", post(undo))
        .route("/agent_access/{id}", patch(change).delete(end))
}

const HOUR: TimeDelta = TimeDelta::hours(1);
/// A request waits this long, as a question does.
const WAITS: &str = "interval '7 days'";
/// How long a channel shows what was answered.
const SHOWN: &str = "interval '1 day'";

/// Only the app decides: an agent's token without a scope list is a full session too.
fn app_only(ctx: &AccessCtx) -> Result<(), ApiError> {
    if ctx.session.app() {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "An agent's access is changed in the app, not with a token",
        ))
    }
}

/// Whether the core collection `name` of the workspace of row `a` isn't encrypted.
fn plain_sql(name: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM extension_installs i WHERE i.account_id = a.account_id \
         AND i.extension_id = '{CORE}' \
         AND COALESCE(i.encrypted_collections -> '{name}', 'null'::jsonb) <> 'null'::jsonb)"
    )
}

/// Whether what row `a` is about can be reached now.
fn reach_sql() -> String {
    format!(
        "CASE a.area WHEN 'calendar' THEN {} ELSE EXISTS (SELECT 1 FROM projects \
           WHERE projects.id = a.project_id AND projects.account_id = a.account_id \
           AND projects.archived_at IS NULL AND {PROJECT_SHOWN} \
           AND (a.area = 'tasks' OR (projects.page_id = a.page_id AND {}))) END",
        plain_sql("calendar_events"),
        plain_sql("pages")
    )
}

/// Whether row `a` waits for its member: asked in the last seven days, by a token that
/// is signed in and can't do it already.
fn waits_sql() -> String {
    format!(
        "a.wants IS NOT NULL AND a.asked_at > now() AT TIME ZONE 'UTC' - {WAITS} AND {} \
         AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = a.session_id \
           AND (s.expires_at IS NULL OR s.expires_at > now() AT TIME ZONE 'UTC') \
           AND s.scopes IS NOT NULL AND NOT ('write:' || a.area = ANY(s.scopes) \
             OR (a.wants IN ('read', 'suggest') AND 'suggest:' || a.area = ANY(s.scopes)) \
             OR (a.wants = 'read' AND 'read:' || a.area = ANY(s.scopes))))",
        reach_sql()
    )
}

/// The rows `a` that wait for member `$2` of workspace `$1`: what follows FROM.
pub(super) fn needs_sql() -> String {
    format!(
        "agent_access a WHERE a.account_id = $1 AND a.user_id = $2 AND {}",
        waits_sql()
    )
}

/// The card that row `a` is on: its token's, or for a deletion its own.
pub(super) const CARD: &str = "CASE WHEN a.items IS NULL THEN a.session_id ELSE a.id END";

#[derive(FromRow, Clone)]
pub(super) struct Row {
    pub(super) id: Uuid,
    user_id: Uuid,
    session_id: Uuid,
    area: String,
    project_id: Option<Uuid>,
    page_id: Option<Uuid>,
    said: String,
    level: Option<String>,
    since: Option<NaiveDateTime>,
    hour_level: Option<String>,
    until: Option<NaiveDateTime>,
    wants: Option<String>,
    reason: String,
    asked_at: Option<NaiveDateTime>,
    items: Option<Value>,
    refused_at: Option<NaiveDateTime>,
    answer: Option<String>,
    answered_at: Option<NaiveDateTime>,
    answer_key: Option<Uuid>,
    before: Option<Value>,
    actions: Vec<Uuid>,
    told: bool,
    version: i64,
    /// The project's name now.
    project: Option<String>,
    /// The token's name, when it was made and whose it is.
    token: Option<String>,
    connected_at: NaiveDateTime,
    scopes: Option<Vec<String>>,
    member: String,
    reached: bool,
    waiting: bool,
}

fn select(rest: &str) -> String {
    format!(
        "SELECT a.*, (SELECT name FROM projects WHERE id = a.project_id) AS project, \
         t.name AS token, t.created_at AS connected_at, t.scopes, u.name AS member, \
         COALESCE({}, false) AS reached, COALESCE({}, false) AS waiting \
         FROM agent_access a JOIN sessions t ON t.id = a.session_id \
         JOIN users u ON u.id = a.user_id {rest}",
        reach_sql(),
        waits_sql()
    )
}

/// A name as a card shows it, without what would hide or turn around the words beside
/// it: an agent can have written it.
pub(crate) fn plain(name: &str) -> String {
    let shown: String = name.chars().filter(|c| !auth::stripped(*c)).collect();
    if shown.trim().is_empty() {
        "Untitled".into()
    } else {
        shown
    }
}

fn level(text: Option<&str>) -> Level {
    text.and_then(Level::parse).unwrap_or(Level::None)
}

impl Row {
    fn now(&self) -> Level {
        let hour = self.until.is_some_and(|until| until > time::now());
        let hour = hour.then(|| level(self.hour_level.as_deref()));
        level(self.level.as_deref()).max(hour.unwrap_or(Level::None))
    }

    /// The token's name as its session reads it.
    fn agent(&self) -> String {
        let name = self.token.as_deref();
        name.and_then(|name| auth::token_name(name).ok())
            .unwrap_or_else(|| "MCP client".into())
    }

    fn project_json(&self) -> Value {
        self.project_id.map_or(
            Value::Null,
            |id| json!({ "id": id, "name": plain(self.project.as_ref().unwrap_or(&self.said)) }),
        )
    }

    /// The events a deletion names that the member keeps.
    fn kept(&self) -> Vec<&Value> {
        let all = self.items.as_ref().and_then(Value::as_array);
        let left = self.answer.as_deref() == Some("keep");
        let all = all.into_iter().flatten();
        all.filter(|item| left || item["kept"] == true).collect()
    }

    /// One thing asked for. `others`: the agent can change the area elsewhere.
    fn asked(&self, wanted: &str, others: bool, zone: Tz) -> Value {
        json!({
            "id": self.id,
            "version": self.version,
            "area": self.area,
            "level": wanted,
            "project": self.project_json(),
            "reason": self.reason,
            "items": self.items.as_ref().map(|items| shown_items(items, zone)),
            "others": others,
        })
    }

    /// What Settings shows of it.
    fn setting(&self, zone: Tz) -> Option<Value> {
        let at = |at: Option<NaiveDateTime>| at.map(|at| time::json(at, zone));
        let until = self.until.filter(|until| *until > time::now());
        let kept = self.kept();
        let refused = match kept.is_empty() {
            true => self.refused_at,
            false => self.answered_at,
        };
        if self.level.is_none() && until.is_none() && refused.is_none() {
            return None;
        }
        Some(json!({
            "id": self.id,
            "area": self.area,
            "project": self.project_json(),
            "level": self.level,
            "since": at(self.since),
            "hour_level": until.and(self.hour_level.as_ref()),
            "until": at(until),
            "refused_at": at(refused),
            "keeps": (!kept.is_empty()).then(|| {
                kept.iter().map(|item| item["title"].clone()).collect::<Vec<_>>()
            }),
        }))
    }
}

/// The named events with their times in `zone`.
fn shown_items(items: &Value, zone: Tz) -> Value {
    let all = items.as_array().into_iter().flatten();
    let shown = all.map(|item| {
        let mut item = item.clone();
        for key in ["starts_at", "ends_at"] {
            let at = item[key]
                .as_str()
                .and_then(|at| time::parse_time(at, Tz::UTC));
            item[key] = json!(at.map(|at| time::json(at, zone)));
        }
        item
    });
    shown.collect()
}

/// A project's rows that let their token change an area, by the token and the area.
async fn changes(
    conn: &mut PgConnection,
    sessions: &[Uuid],
) -> Result<HashMap<(Uuid, String), Vec<Option<Uuid>>>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&select("WHERE a.session_id = ANY($1)"))
        .bind(sessions)
        .fetch_all(conn)
        .await?;
    let mut all: HashMap<(Uuid, String), Vec<Option<Uuid>>> = HashMap::new();
    for row in rows
        .into_iter()
        .filter(|row| row.reached && row.now() == Level::Change)
    {
        let of = all.entry((row.session_id, row.area)).or_default();
        of.push(row.project_id);
    }
    Ok(all)
}

/// Cards of `rows`, by [`CARD`], the longest waiting first in each.
async fn cards(
    conn: &mut PgConnection,
    rows: &[Row],
    zone: Tz,
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    let sessions: Vec<Uuid> = rows.iter().map(|row| row.session_id).collect();
    let changes = changes(conn, &sessions).await?;
    let mut cards: HashMap<Uuid, Value> = HashMap::new();
    for row in rows {
        let Some(wanted) = &row.wants else { continue };
        let changed = changes.get(&(row.session_id, row.area.clone()));
        // The card says that it can't change other projects.
        let mut scopes = row.scopes.iter().flatten();
        let others = changed.is_some_and(|all| all.iter().any(|id| *id != row.project_id))
            || scopes.any(|scope| scope == "write:projects");
        let id = if row.items.is_some() {
            row.id
        } else {
            row.session_id
        };
        let card = cards.entry(id).or_insert_with(|| {
            json!({
                "id": id,
                "at": row.asked_at.map(|at| time::json(at, zone)),
                "agent": row.agent(),
                "session_id": row.session_id,
                "connected_at": time::json(row.connected_at, zone),
                "user_id": row.user_id,
                "member": row.member,
                "requests": [],
            })
        });
        if let Some(requests) = card["requests"].as_array_mut() {
            requests.push(row.asked(wanted, others, zone));
        }
    }
    Ok(cards)
}

/// The cards that wait for member `user`, for `GET /needs`.
pub(super) async fn waiting(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&select(&format!(
        "WHERE a.account_id = $1 AND a.user_id = $2 AND {} ORDER BY a.asked_at, a.id",
        waits_sql()
    )))
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    cards(conn, &rows, zone).await
}

#[derive(Deserialize)]
struct OfChannel {
    project: Uuid,
}

/// `GET /agent_access?project=`: what the agents of all members ask for in a project,
/// for its channel, and what was answered in the last day. `answered` has `undo` for
/// who answered.
async fn of_channel(
    ctx: AccessCtx,
    State(state): State<AppState>,
    Query(of): Query<OfChannel>,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    let rows: Vec<Row> = sqlx::query_as(&select(&format!(
        "WHERE a.account_id = $1 AND a.project_id = $2 AND ({} OR (a.answer IS NOT NULL \
         AND a.answered_at > now() AT TIME ZONE 'UTC' - {SHOWN})) ORDER BY a.asked_at, a.id",
        waits_sql()
    )))
    .bind(ctx.account.id)
    .bind(of.project)
    .fetch_all(&mut *conn)
    .await?;
    let (waiting, answered): (Vec<Row>, Vec<Row>) = rows.into_iter().partition(|row| row.waiting);
    let mut waits: Vec<Value> = cards(&mut conn, &waiting, ctx.zone)
        .await?
        .into_values()
        .collect();
    waits.sort_by_key(|card| card["at"].as_str().map(str::to_string));
    let answered: Vec<Value> = answered
        .iter()
        .filter_map(|row| {
            let before = row.before.as_ref()?;
            let asked = before["asked_at"].as_str();
            let asked = asked.and_then(|at| time::parse_time(at, Tz::UTC));
            let until = row.until.filter(|_| row.answer.as_deref() == Some("hour"));
            Some(json!({
                "id": row.id,
                "agent": row.agent(),
                "user_id": row.user_id,
                "member": row.member,
                "area": row.area,
                "level": before["wants"].as_str()?,
                "project": row.project_json(),
                "at": asked.map(|at| time::json(at, ctx.zone)),
                "answer": row.answer,
                "until": until.map(|at| time::json(at, ctx.zone)),
                "undo": row.answer_key.filter(|_| row.user_id == ctx.user.id),
            }))
        })
        .collect();
    Ok(Json(json!({ "waiting": waits, "answered": answered })))
}

/// The rows of each of `sessions` in `account` that Settings lists.
pub(super) async fn settings(
    conn: &mut PgConnection,
    account: Uuid,
    sessions: &[Uuid],
    zone: Tz,
) -> Result<HashMap<Uuid, Vec<Value>>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&select(
        "WHERE a.account_id = $1 AND a.session_id = ANY($2) \
         ORDER BY a.area = 'calendar', a.area DESC, project, a.id",
    ))
    .bind(account)
    .bind(sessions)
    .fetch_all(conn)
    .await?;
    let mut all: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for row in rows {
        if let Some(shown) = row.setting(zone) {
            all.entry(row.session_id).or_default().push(shown);
        }
    }
    Ok(all)
}

// ---------------------------------------------------------------------------
// What the agent may do now

/// What a member allowed a token beside its own access.
#[derive(Clone)]
pub(crate) struct Held {
    pub(crate) row: Uuid,
    pub(crate) area: String,
    pub(crate) project: Option<Uuid>,
    /// The project's note, whose pages are its notes.
    pub(crate) page: Option<Uuid>,
    pub(crate) name: String,
    pub(crate) level: Level,
}

/// What `session` holds in `account` at this moment.
pub(crate) async fn held(
    conn: &mut PgConnection,
    account: Uuid,
    session: Uuid,
) -> Result<Vec<Held>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&select(
        "WHERE a.account_id = $1 AND a.session_id = $2 AND a.items IS NULL ORDER BY a.id",
    ))
    .bind(account)
    .bind(session)
    .fetch_all(conn)
    .await?;
    let rows = rows.into_iter();
    Ok(rows
        .filter(|row| row.reached && row.now() > Level::None)
        .map(|row| Held {
            row: row.id,
            level: row.now(),
            page: row.page_id,
            name: row.project.unwrap_or(row.said),
            project: row.project_id,
            area: row.area,
        })
        .collect())
}

/// Whether `held` still holds, under locks that keep it so until the transaction ends:
/// an end, an archived project and a changed note of the project wait for it.
pub(crate) async fn still(conn: &mut PgConnection, held: &Held) -> Result<bool, sqlx::Error> {
    if let Some(project) = held.project {
        lock_projects(conn, &[project]).await?;
    }
    sqlx::query("SELECT 1 FROM agent_access WHERE id = $1 FOR SHARE")
        .bind(held.row)
        .execute(&mut *conn)
        .await?;
    let row: Option<Row> = sqlx::query_as(&select("WHERE a.id = $1"))
        .bind(held.row)
        .fetch_optional(conn)
        .await?;
    Ok(row.is_some_and(|row| row.reached && row.now() >= held.level && row.page_id == held.page))
}

async fn lock_projects(conn: &mut PgConnection, ids: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM projects WHERE id = ANY($1) ORDER BY id FOR SHARE")
        .bind(ids)
        .execute(conn)
        .await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Asking

/// What a token asks for, after [`tool`] checked it.
pub(crate) struct Ask {
    pub(crate) area: &'static str,
    pub(crate) level: Level,
    /// The project and its name and note.
    pub(crate) project: Option<(Uuid, String, Option<Uuid>)>,
    pub(crate) reason: String,
    /// The events to delete.
    pub(crate) items: Option<Vec<Value>>,
}

/// What became of an [`Ask`].
pub(crate) enum Asked {
    /// It waits; true when it did before, with what it was asked as.
    Waits(bool, Option<String>),
    Refused,
    /// It is held, until then.
    Held(Option<NaiveDateTime>),
    TooMany,
}

/// The requests of one token that can wait.
pub(crate) const MOST: i64 = 8;

pub(crate) async fn ask(
    conn: &mut PgConnection,
    (account, user, session): (Uuid, Uuid, Uuid),
    ask: &Ask,
) -> Result<Asked, ApiError> {
    lock_accounts(conn, &[account]).await?;
    // Requests of one token follow each other, so that they count one another.
    sqlx::query("SELECT 1 FROM sessions WHERE id = $1 FOR NO KEY UPDATE")
        .bind(session)
        .execute(&mut *conn)
        .await?;
    let rows: Vec<Row> = sqlx::query_as(&select(
        "WHERE a.account_id = $1 AND a.session_id = $2 ORDER BY a.id",
    ))
    .bind(account)
    .bind(session)
    .fetch_all(&mut *conn)
    .await?;
    let id_of = |item: &Value| item["id"].as_str().map(str::to_string);
    let mut mine = None;
    if let Some(items) = &ask.items {
        let named: Vec<_> = items.iter().filter_map(id_of).collect();
        let names = |item: &Value| id_of(item).is_some_and(|id| named.contains(&id));
        if rows.iter().any(|row| row.kept().into_iter().any(names)) {
            return Ok(Asked::Refused);
        }
        // Another list of the same agent waits its turn.
        if rows.iter().any(|row| row.items.is_some() && row.waiting) {
            return Ok(Asked::Waits(true, Some("delete".into())));
        }
    } else {
        let project = ask.project.as_ref().map(|(id, ..)| *id);
        mine = rows
            .iter()
            .find(|row| row.items.is_none() && row.area == ask.area && row.project_id == project);
        if let Some(row) = mine {
            if row.reached && row.now() >= ask.level {
                let always = level(row.level.as_deref()) >= ask.level;
                return Ok(Asked::Held(row.until.filter(|_| !always)));
            }
            if row.refused_at.is_some() {
                return Ok(Asked::Refused);
            }
            if row.waiting {
                return Ok(Asked::Waits(true, row.wants.clone()));
            }
        }
    }
    if rows.iter().filter(|row| row.waiting).count() as i64 >= MOST {
        return Ok(Asked::TooMany);
    }
    let (project, said, page) = match &ask.project {
        Some((id, name, page)) => (Some(*id), name.as_str(), *page),
        None => (None, "", None),
    };
    let page = page.filter(|_| ask.area == "notes");
    let wants = match ask.items {
        Some(_) => "delete",
        None => ask.level.as_str(),
    };
    match mine {
        // A note of the project that is another now ends what was held of the old one.
        Some(row) => {
            sqlx::query(
                "UPDATE agent_access SET wants = $2, reason = $3, asked_at = $4, said = $5, \
                 level = CASE WHEN page_id IS NOT DISTINCT FROM $6 THEN level END, \
                 since = CASE WHEN page_id IS NOT DISTINCT FROM $6 THEN since END, \
                 hour_level = CASE WHEN page_id IS NOT DISTINCT FROM $6 THEN hour_level END, \
                 until = CASE WHEN page_id IS NOT DISTINCT FROM $6 THEN until END, \
                 page_id = $6, answer = NULL, answer_key = NULL, before = NULL, told = true, \
                 version = version + 1 WHERE id = $1",
            )
            .bind(row.id)
            .bind(wants)
            .bind(&ask.reason)
            .bind(time::now())
            .bind(said)
            .bind(page)
            .execute(&mut *conn)
            .await?;
        }
        None => {
            sqlx::query(
                "INSERT INTO agent_access (account_id, user_id, session_id, area, project_id, \
                 page_id, said, wants, reason, asked_at, items) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
            )
            .bind(account)
            .bind(user)
            .bind(session)
            .bind(ask.area)
            .bind(project)
            .bind(page)
            .bind(said)
            .bind(wants)
            .bind(&ask.reason)
            .bind(time::now())
            .bind(ask.items.as_ref().map(|items| json!(items)))
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(Asked::Waits(false, None))
}

/// Whether [`outcomes`] has something to tell.
pub(crate) async fn untold(
    conn: &mut PgConnection,
    account: Uuid,
    session: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_access WHERE account_id = $1 AND session_id = $2 \
         AND NOT told)",
    )
    .bind(account)
    .bind(session)
    .fetch_one(conn)
    .await
}

/// What the agent of `session` hasn't heard yet of the member's answers, each once.
pub(crate) async fn outcomes(
    conn: &mut PgConnection,
    account: Uuid,
    session: Uuid,
    zone: Tz,
) -> Result<Vec<String>, sqlx::Error> {
    let new: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE agent_access SET told = true WHERE id IN (SELECT id FROM agent_access \
         WHERE account_id = $1 AND session_id = $2 AND NOT told ORDER BY id FOR UPDATE) \
         RETURNING id",
    )
    .bind(account)
    .bind(session)
    .fetch_all(&mut *conn)
    .await?;
    if new.is_empty() {
        return Ok(Vec::new());
    }
    let rows: Vec<Row> = sqlx::query_as(&select("WHERE a.id = ANY($1) ORDER BY a.id"))
        .bind(new)
        .fetch_all(conn)
        .await?;
    Ok(rows.iter().map(|row| row.outcome(zone)).collect())
}

impl Row {
    fn outcome(&self, zone: Tz) -> String {
        let project = self.project_id.map(|id| {
            let name = self.project.as_ref().unwrap_or(&self.said);
            format!(" in the project \"{name}\" ({id})")
        });
        let of = format!("{}{}", self.area, project.unwrap_or_default());
        if self.items.is_some() {
            let titles = |kept: bool| -> Vec<String> {
                let all = self.items.as_ref().and_then(Value::as_array);
                let left = self.kept();
                let all = all.into_iter().flatten();
                all.filter(|item| left.contains(item) == kept)
                    .map(|item| params::to_s(&item["id"]))
                    .collect()
            };
            if self.wants.is_some() {
                return "The person took their answer back. Your request to delete events waits \
                        again."
                    .into();
            }
            let (gone, kept) = (titles(false).join(", "), titles(true).join(", "));
            return match (gone.is_empty(), kept.is_empty()) {
                (true, _) => format!(
                    "The person keeps the events that you asked to delete: {kept}. Don't ask for \
                     that again."
                ),
                (_, true) => format!("The person deleted the events: {gone}."),
                _ => format!(
                    "The person deleted the events {gone} and keeps {kept}. Don't ask for those \
                     again."
                ),
            };
        }
        match self.now() {
            _ if self.wants.is_some() => {
                format!("The person took their answer back. Your request for {of} waits again.")
            }
            _ if self.refused_at.is_some() => {
                format!("The person said no to your request for {of}. Don't ask for it again.")
            }
            Level::None => format!("The person ended your access to {of}."),
            now => {
                let verb = match now {
                    Level::Read => "read",
                    Level::Suggest => "read and suggest changes to",
                    _ => "read and change",
                };
                let always = level(self.level.as_deref()) >= now;
                let until = self.until.filter(|_| !always);
                let until = until.map_or(String::new(), |at| {
                    format!(" until {}", time::json(at, zone))
                });
                format!(
                    "The person allowed your request: you can {verb} {of}{until}. List your \
                     tools again."
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Answering

#[derive(Deserialize)]
struct Answered {
    id: Uuid,
    version: i64,
    /// The project's name on the card.
    #[serde(default)]
    said: Option<String>,
}

#[derive(Deserialize)]
struct SentAnswer {
    rows: Vec<Answered>,
    answer: String,
    key: Uuid,
    /// With `delete`: the events that are ticked.
    #[serde(default)]
    items: Vec<String>,
}

const CHANGED: &str = "This request changed. Look at it again.";

pub(super) fn changed(why: &str) -> ApiError {
    ApiError::with(
        StatusCode::CONFLICT,
        json!({ "error": why, "code": "changed" }),
    )
}

/// The member's rows `ids`, locked, or a 409 when one is gone.
async fn locked(
    conn: &mut PgConnection,
    ctx: &AccessCtx,
    ids: &[Uuid],
) -> Result<Vec<Row>, ApiError> {
    const MINE: &str = "id = ANY($1) AND account_id = $2 AND user_id = $3";
    lock_accounts(conn, &[ctx.account.id]).await?;
    // Signing the agent out locks its token first, and takes the rows with it.
    sqlx::query(&format!(
        "SELECT 1 FROM sessions WHERE id IN (SELECT session_id FROM agent_access WHERE {MINE}) \
         ORDER BY id FOR KEY SHARE"
    ))
    .bind(ids)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .execute(&mut *conn)
    .await?;
    let projects: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT project_id FROM agent_access WHERE {MINE} AND project_id IS NOT NULL"
    ))
    .bind(ids)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?;
    lock_projects(conn, &projects).await?;
    sqlx::query(&format!(
        "SELECT 1 FROM agent_access WHERE {MINE} ORDER BY id FOR UPDATE"
    ))
    .bind(ids)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .execute(&mut *conn)
    .await?;
    let rows: Vec<Row> = sqlx::query_as(&select(
        "WHERE a.id = ANY($1) AND a.account_id = $2 AND a.user_id = $3 ORDER BY a.id",
    ))
    .bind(ids)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?;
    if rows.len() < ids.len() || ids.is_empty() {
        return Err(changed("This request no longer waits."));
    }
    Ok(rows)
}

/// What [`undo`] puts back.
fn kept(row: &Row) -> Value {
    json!({
        "level": row.level, "since": row.since, "hour_level": row.hour_level, "until": row.until,
        "wants": row.wants, "asked_at": row.asked_at, "refused_at": row.refused_at,
        "items": row.items, "told": row.told, "answer": row.answer,
        "answered_at": row.answered_at,
    })
}

/// `POST /agent_access/answer`: `no`, `hour` or `always` for the rows of a card, or
/// `delete` or `keep` for a deletion. All of them or none: a 409 `changed` when one isn't
/// as the card showed it. The same `key` sent again changes nothing.
async fn answer(
    ctx: AccessCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let sent: SentAnswer = params.parse()?;
    let mut ids: Vec<Uuid> = sent.rows.iter().map(|row| row.id).collect();
    ids.sort();
    ids.dedup();
    let deletes = matches!(sent.answer.as_str(), "delete" | "keep");
    if ids.len() != sent.rows.len()
        || !(deletes || matches!(sent.answer.as_str(), "no" | "hour" | "always"))
        || (deletes && ids.len() != 1)
    {
        return Err(params::bad_request());
    }
    let mut tx = state.pool.begin().await?;
    let rows = locked(&mut tx, &ctx, &ids).await?;
    let now = time::now();
    let said = |until: Option<NaiveDateTime>| {
        Json(json!({ "key": sent.key, "until": until.map(|at| time::json(at, ctx.zone)) }))
    };
    if rows.iter().all(|row| row.answer_key == Some(sent.key)) {
        return Ok(said(rows.iter().filter_map(|row| row.until).min()));
    }
    for row in &rows {
        let shown = sent.rows.iter().find(|one| one.id == row.id);
        let as_shown = shown.is_some_and(|one| {
            let named = row.project.as_deref().map(plain);
            one.version == row.version && (named.is_none() || one.said == named)
        });
        if !row.waiting || row.items.is_some() != deletes {
            return Err(changed("This request no longer waits."));
        }
        if !as_shown {
            return Err(changed(CHANGED));
        }
    }
    let until = (sent.answer == "hour").then_some(now + HOUR);
    let mut events = None;
    for row in &rows {
        let before = kept(row);
        if deletes {
            let ticked = match sent.answer.as_str() {
                "delete" => sent.items.as_slice(),
                _ => &[],
            };
            let all = row.items.as_ref().and_then(Value::as_array);
            let mut items = all.cloned().unwrap_or_default();
            let named = |item: &Value| item["id"].as_str().map(str::to_string);
            if (sent.answer == "delete" && ticked.is_empty())
                || !ticked
                    .iter()
                    .all(|id| items.iter().any(|item| named(item).as_ref() == Some(id)))
            {
                return Err(params::bad_request());
            }
            let mut actions = Vec::new();
            if sent.answer == "delete" {
                let going: Vec<Value> = items
                    .iter()
                    .filter(|item| named(item).is_some_and(|id| ticked.contains(&id)))
                    .cloned()
                    .collect();
                let by = tool::By::of(&ctx, row.session_id, row.agent());
                match tool::delete(&mut tx, &by, &going).await? {
                    Some((made, sends)) => {
                        actions = made;
                        events = Some(sends);
                    }
                    // Nothing is deleted, and the card has the events as they are now.
                    None => {
                        drop(tx);
                        let mut tx = state.pool.begin().await?;
                        let now = tool::as_now(&mut tx, ctx.account.id, &items).await?;
                        sqlx::query(
                            "UPDATE agent_access SET items = $3, version = version + 1, \
                             wants = CASE WHEN $3 = '[]'::jsonb THEN NULL ELSE wants END \
                             WHERE id = $1 AND version = $2",
                        )
                        .bind(row.id)
                        .bind(row.version)
                        .bind(json!(now))
                        .execute(&mut *tx)
                        .await?;
                        tx.commit().await?;
                        return Err(changed(
                            "An event changed since it asked. Look at it again.",
                        ));
                    }
                }
                for item in &mut items {
                    if !named(item).is_some_and(|id| ticked.contains(&id)) {
                        item["kept"] = json!(true);
                    }
                }
            }
            sqlx::query(
                "UPDATE agent_access SET wants = NULL, items = $2, actions = $3 WHERE id = $1",
            )
            .bind(row.id)
            .bind(json!(items))
            .bind(actions)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(match sent.answer.as_str() {
                "no" => "UPDATE agent_access SET wants = NULL, refused_at = $2 WHERE id = $1 AND $3::timestamp IS NULL",
                "hour" => "UPDATE agent_access SET hour_level = wants, until = $3, wants = NULL WHERE id = $1 AND $2::timestamp IS NOT NULL",
                _ => "UPDATE agent_access SET level = wants, since = $2, hour_level = NULL, until = NULL, wants = NULL WHERE id = $1 AND $3::timestamp IS NULL",
            })
            .bind(row.id)
            .bind(now)
            .bind(until)
            .execute(&mut *tx)
            .await?;
        }
        note(&mut tx, row.id, Some(&sent.answer), sent.key, before, false).await?;
    }
    tx.commit().await?;
    if let Some(events) = events {
        events.send(&state.pool);
    }
    Ok(said(until))
}

/// Keeps what an answer replaced, and whether the agent has heard of it.
async fn note(
    conn: &mut PgConnection,
    id: Uuid,
    answer: Option<&str>,
    key: Uuid,
    before: Value,
    told: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE agent_access SET answer = $2, answered_at = CASE WHEN $2 IS NULL \
         THEN answered_at ELSE $3 END, answer_key = $4, before = $5, told = $6, \
         version = version + 1 WHERE id = $1",
    )
    .bind(id)
    .bind(answer)
    .bind(time::now())
    .bind(key)
    .bind(before)
    .bind(told)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
struct Key {
    key: Uuid,
}

/// `POST /agent_access/undo`: takes back the answer, or the change in Settings, that was
/// sent with `key`. What it asked for waits again. An hour goes on from when it began.
async fn undo(
    ctx: AccessCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    app_only(&ctx)?;
    let Key { key } = params.parse()?;
    let mut tx = state.pool.begin().await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM agent_access WHERE account_id = $1 AND user_id = $2 AND answer_key = $3 \
         ORDER BY id",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(key)
    .fetch_all(&mut *tx)
    .await?;
    let gone = || changed("This can no longer be undone.");
    if ids.is_empty() {
        return Err(gone());
    }
    let rows = locked(&mut tx, &ctx, &ids).await?;
    let mut events = None;
    for row in &rows {
        let before = row.before.as_ref().filter(|_| row.answer_key == Some(key));
        let before = before.ok_or_else(gone)?;
        let mut before = before.clone();
        if !row.actions.is_empty() {
            let by = tool::By::of(&ctx, row.session_id, row.agent());
            let items = before["items"].as_array().cloned().unwrap_or_default();
            let (sends, now) = tool::put_back(&mut tx, &by, &row.actions, &items).await?;
            events = Some(sends);
            if now.is_empty() {
                before["wants"] = Value::Null;
            }
            before["items"] = json!(now);
        }
        let heard = row.told && before["wants"] != Value::Null;
        sqlx::query(
            "UPDATE agent_access a SET level = b.level, since = b.since, \
             hour_level = b.hour_level, until = b.until, wants = b.wants, asked_at = b.asked_at, \
             refused_at = b.refused_at, items = NULLIF(b.items, 'null'::jsonb), \
             answer = b.answer, answered_at = b.answered_at, \
             told = CASE WHEN $3 THEN false ELSE b.told END, actions = '{}', \
             answer_key = NULL, before = NULL, version = a.version + 1 \
             FROM jsonb_to_record($2) AS b(level text, since timestamp, hour_level text, \
               until timestamp, wants text, asked_at timestamp, refused_at timestamp, \
               items jsonb, answer text, answered_at timestamp, told boolean) \
             WHERE a.id = $1",
        )
        .bind(row.id)
        .bind(before)
        .bind(heard)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if let Some(events) = events {
        events.send(&state.pool);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Change {
    level: String,
    key: Uuid,
}

/// `PATCH /agent_access/:id`: another level for what is always allowed.
async fn change(
    ctx: AccessCtx,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    app_only(&ctx)?;
    let sent: Change = params.parse()?;
    let to = Level::parse(&sent.level).filter(|level| *level > Level::None);
    let to = to.ok_or_else(params::bad_request)?;
    let mut tx = state.pool.begin().await?;
    let row = locked(&mut tx, &ctx, &[id]).await?.remove(0);
    if row.level.is_none() {
        return Err(changed("This access has ended."));
    }
    sqlx::query("UPDATE agent_access SET level = $2 WHERE id = $1")
        .bind(id)
        .bind(to.as_str())
        .execute(&mut *tx)
        .await?;
    note(&mut tx, id, None, sent.key, kept(&row), row.told).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct End {
    /// `always`, `hour` or `no`.
    part: String,
    key: Uuid,
}

/// `DELETE /agent_access/:id`: ends what is allowed, always or for the hour, or lets the
/// agent ask again after a no.
async fn end(
    ctx: AccessCtx,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Query(sent): Query<End>,
) -> Result<StatusCode, ApiError> {
    app_only(&ctx)?;
    let mut tx = state.pool.begin().await?;
    let row = locked(&mut tx, &ctx, &[id]).await?.remove(0);
    let (sql, had) = match sent.part.as_str() {
        "always" => ("level = NULL, since = NULL", row.level.is_some()),
        "hour" => ("hour_level = NULL, until = NULL", row.until.is_some()),
        "no" => (
            "refused_at = NULL, items = CASE WHEN items IS NOT NULL THEN '[]'::jsonb END",
            row.refused_at.is_some() || !row.kept().is_empty(),
        ),
        _ => return Err(params::bad_request()),
    };
    if !had {
        return Err(changed("This has ended already."));
    }
    sqlx::query(&format!("UPDATE agent_access SET {sql} WHERE id = $1"))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    // That it may ask again is nothing to tell it: it would.
    let told = sent.part == "no" || row.told && row.wants.is_some();
    note(&mut tx, id, None, sent.key, kept(&row), told).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
