//! Questions that agents ask in a channel. A question is a message with a row
//! beside it, and its answer a member's message, so a wait and a read bring it
//! as they bring any other. Only a member in the app answers. The answer can be
//! undone until an agent was given it: whoever gives an agent messages calls
//! [`given`], and the row's lock decides which came first.
//!
//! A question that waits holds its session's claim on the task
//! (`claims::until`). It stops waiting by itself, so no job ends it: [`state`].
//!
//! One about a task that the channel's orchestrator gave goes to that agent
//! first, for [`FIRST_FOR`]. `for_client` is its name for so long, and empty for a
//! question of the member's. A plan with a step that needs the member's yes is
//! kept as a question too, with the kind 'plan'.
use std::collections::HashMap;

use aquamarine_core::untrusted::invisible;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post as posted};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, PgConnection};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use super::{
    Channel, ChannelsCtx, Draft, Message, Who, app_only, briefs, claims, hold, key, listed,
};
use super::{lock, open, post};
use super::{refuse_encrypted, refused, select, shown, tell};
use crate::params::{self, Params};
use crate::routes::ai::sheet;
use crate::routes::sealed::CORE;
use crate::{ApiError, AppState, auth, time};

const WAITS: TimeDelta = TimeDelta::days(7);
/// How long the orchestrator has a question before the member has it.
pub(super) const FIRST_FOR: TimeDelta = TimeDelta::minutes(10);
const MAX_QUESTION: usize = 300;
const MAX_REASON: usize = 500;
const MAX_CHOICE: usize = 80;
const MAX_FACT: usize = 80;
const MAX_STANDING: usize = 300;
const MAX_STEP: usize = 120;
const STEPS: usize = 10;
const MAX_PLAN: usize = 500;
const MAX_NEEDS_OK: usize = 300;
/// The questions of one session, and of one app for one member, that can wait.
const IN_SESSION: usize = 3;
const IN_APP: usize = 20;
/// The most that `GET /channels/questions` answers.
const LISTED: i64 = 200;
/// The most answers that a call by the agent that asked brings.
const ANSWERS: i64 = 20;

const DISMISSED: &str = "Dismissed without an answer.";
/// Goes with a new question.
const ASKED: &str = "The person sees this in Needs you. Go on with work that doesn't depend on \
     it. The answer comes with your next channel or claim call, or with channel_wait. No answer \
     is not a yes.";
/// In its place while the orchestrator has the question.
const ASKED_FIRST: &str = "The agent that gave you this task gets the question first, and the \
     person after 10 minutes. Go on with work that doesn't depend on it. The answer comes with \
     your next channel or claim call, or with channel_wait. No answer is not a yes.";
/// The one choice of a plan, beside the whole plan.
const APPROVED: &str = "Approved for this step only";
/// Goes with any other answer to a plan, for each agent that gets it.
pub(super) const NOT_APPROVED: &str = "The person did not approve the plan. Its agent leaves the \
     step out, and posts a new plan or asks before it does that work.";
const NOT_YOURS: &str = "Nothing was withdrawn. You have no waiting question with this id.";
const UNREADABLE: &str = "Nothing was asked. You may not read channels, so the answer could not \
     reach you. Ask the member to let you read tasks.";

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/channels/questions", get(index))
        .route(
            "/channels/questions/{id}/answer",
            posted(answer).delete(undo),
        )
}

// ---------------------------------------------------------------------------
// Reading

/// What became of question `q`, by the rows that [`FROM`] joins. Only one that
/// is 'waiting' can be answered.
pub(super) fn state() -> String {
    format!(
        "CASE WHEN q.answer_id IS NOT NULL THEN 'answered' \
         WHEN q.ended_at IS NOT NULL THEN q.end_reason \
         WHEN q.asked_at <= now() AT TIME ZONE 'UTC' - interval '7 days' THEN 'expired' \
         WHEN m.task_id IS NOT NULL AND t.id IS NULL THEN 'deleted' \
         WHEN NOT EXISTS (SELECT 1 FROM memberships s WHERE s.account_id = q.account_id \
           AND s.user_id = q.for_id) THEN 'left' \
         WHEN NOT ({}) THEN 'off' \
         WHEN EXISTS (SELECT 1 FROM projects p WHERE p.id = c.project_id \
           AND p.archived_at IS NOT NULL) THEN 'archived' \
         ELSE 'waiting' END",
        shown()
    )
}

pub(super) const FROM: &str = "channel_questions q JOIN channel_messages m ON m.id = q.message_id \
     JOIN channels c ON c.id = m.channel_id \
     LEFT JOIN tasks t ON t.id = m.task_id AND t.account_id = q.account_id \
     LEFT JOIN channel_messages a ON a.id = q.answer_id";

/// That notes of the workspace of row `row` are not encrypted, as channels are off
/// then.
pub(in crate::routes) fn readable_sql(row: &str) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM extension_installs i \
           WHERE i.account_id = {row}.account_id AND i.extension_id = '{CORE}' \
           AND COALESCE(i.encrypted_collections -> 'pages', 'null'::jsonb) <> 'null'::jsonb)"
    )
}

/// The questions that wait for member `$2` of workspace `$1` in Needs you
/// (`needs.rs`), as `q` and its message `m`: what follows FROM. No other member
/// has them there. None waits while notes are encrypted, as channels are off then.
pub(in crate::routes) fn needs_sql() -> String {
    format!(
        "{} AND (q.for_client = '' \
           OR q.asked_at <= now() AT TIME ZONE 'UTC' - interval '10 minutes')",
        waits_sql("question")
    )
}

/// The plans with a step that waits for that member, in the same form.
pub(in crate::routes) fn plans_sql() -> String {
    waits_sql("plan")
}

fn waits_sql(kind: &str) -> String {
    format!(
        "{FROM} WHERE q.account_id = $1 AND q.for_id = $2 AND q.kind = '{kind}' \
         AND q.answer_id IS NULL AND q.ended_at IS NULL AND {} = 'waiting' AND {}",
        state(),
        readable_sql("q")
    )
}

#[derive(FromRow)]
pub(super) struct Question {
    pub(super) id: Uuid,
    pub(super) channel_id: Uuid,
    project_id: Option<Uuid>,
    kind: String,
    /// The orchestrator that has it now, and the member of the one that had it
    /// first.
    pub(super) for_client: String,
    pub(super) first_user: Option<Uuid>,
    pub(super) first_agent: Option<Uuid>,
    pub(super) passed_on: bool,
    pub(super) recommended: Option<String>,
    thread_id: Option<Uuid>,
    pub(super) task_id: Option<Uuid>,
    title: Option<String>,
    /// Who asked: the member that an outside agent is signed in for, or an own
    /// agent, whose name `agent` is then.
    asker: Option<Uuid>,
    agent: String,
    member: String,
    client: String,
    session: String,
    for_id: Uuid,
    claim_id: Option<Uuid>,
    question: String,
    reason: String,
    choices: Vec<String>,
    /// As many as `choices`, some of them empty; none when no choice has one.
    facts: Option<Vec<String>>,
    suggested: Option<i16>,
    /// Parts that the member fills, and what they picked (`ai/sheet.rs`).
    sheet: Option<Value>,
    picks: Option<Value>,
    standing: Option<Value>,
    pub(super) task: Option<Value>,
    blocked: bool,
    version: i64,
    pub(super) state: String,
    asked_at: NaiveDateTime,
    answer_id: Option<Uuid>,
    pub(super) answer: Option<String>,
    answer_number: Option<i64>,
    /// The member who answered; none when the orchestrator did, whose app is
    /// `answered_client`.
    answered_by: Option<Uuid>,
    answered_name: Option<String>,
    pub(super) answered_client: Option<String>,
    answered_at: Option<NaiveDateTime>,
    picked: Option<bool>,
    given: bool,
}

fn rows(rest: &str) -> String {
    format!(
        "SELECT m.id, m.channel_id, c.project_id, m.thread_id, m.task_id, t.title, \
         m.author_id AS asker, \
         CASE WHEN m.author_kind = 'agent' THEN m.author_name ELSE m.client END AS agent, \
         CASE WHEN m.author_kind = 'agent' THEN COALESCE((SELECT u.name FROM users u \
           WHERE u.id = q.for_id), '') ELSE m.author_name END AS member, \
         m.client, m.session, q.for_id, q.claim_id, q.question, \
         q.reason, q.choices, q.facts, q.suggested, q.sheet, q.picks, q.standing, q.task, q.version, q.asked_at, \
         q.blocked AND (EXISTS (SELECT 1 FROM sessions s WHERE s.id = q.sign_in_id) \
           OR EXISTS (SELECT 1 FROM users o WHERE o.id = q.sign_in_id AND o.is_agent)) AS blocked, \
         {} AS state, q.answer_id, a.body AS answer, a.number AS answer_number, \
         CASE WHEN a.author_kind = 'member' THEN a.author_id END AS answered_by, \
         CASE WHEN a.author_kind = 'client' THEN a.client ELSE a.author_name END AS answered_name, \
         CASE WHEN a.author_kind <> 'member' THEN a.client END AS answered_client, \
         q.answered_at, q.picked, q.kind, q.for_client, \
         q.first_user, q.first_agent, q.passed_on_at IS NOT NULL AS passed_on, q.recommended, \
         q.given_at IS NOT NULL AS given FROM {FROM} {rest}",
        state()
    )
}

impl Question {
    fn is_of(&self, who: &Who) -> bool {
        self.asker == Some(who.user) && self.client == who.client && self.session == who.session
    }

    /// For the app of `viewer`, which has the card.
    fn json(&self, viewer: Uuid, zone: Tz) -> Value {
        let mut question = self.fields(zone);
        question["for_you"] = json!(self.for_id == viewer);
        // Who has it before the member, for as long as [`needs_sql`] says.
        let first = !self.for_client.is_empty() && self.asked_at + FIRST_FOR > time::now();
        question["first"] = json!(first.then_some(&self.for_client));
        question["undo"] =
            json!(self.answer_id.is_some() && self.answered_by == Some(viewer) && !self.given);
        question
    }

    fn fields(&self, zone: Tz) -> Value {
        let task = self
            .task_id
            .map(|id| json!({ "id": id, "title": self.title }));
        let answer = self.answer_id.map(|id| {
            let mut answer = json!({
                "id": id,
                "name": self.answered_name,
                "user_id": self.answered_by,
                "text": self.answer,
                "picked": self.picked == Some(true),
                "dismissed": self.picked.is_none(),
                "at": self.answered_at.map(|at| time::json(at, zone)),
            });
            if let Some(picks) = &self.picks {
                answer["picks"] = picks["picks"].clone();
                answer["open"] = picks["open"].clone();
            }
            answer
        });
        json!({
            "id": self.id,
            "kind": self.kind,
            "recommended": self.recommended,
            "channel": key(self.project_id),
            "thread": self.thread_id,
            "task": task,
            "agent": self.agent,
            "member": self.member,
            "user_id": self.for_id,
            "agent_id": self.asker.filter(|asker| *asker != self.for_id),
            "text": self.question,
            "reason": self.reason,
            "choices": self.choices,
            "facts": self.facts,
            "sheet": self.sheet.clone().map(sheet::shown),
            "suggested": self.suggested,
            "standing": self.standing,
            "blocked": self.blocked,
            "state": self.state,
            "version": self.version,
            "at": time::json(self.asked_at, zone),
            "until": time::json(self.asked_at + WAITS, zone),
            "answer": answer,
        })
    }
}

pub(super) async fn one(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<Question>, sqlx::Error> {
    sqlx::query_as(&rows("WHERE q.account_id = $1 AND q.message_id = $2"))
        .bind(account)
        .bind(id)
        .fetch_optional(conn)
        .await
}

/// [`one`], locked. After the channel's row.
pub(super) async fn locked_one(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<Question>, sqlx::Error> {
    sqlx::query("SELECT 1 FROM channel_questions WHERE message_id = $1 FOR UPDATE")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    one(conn, account, id).await
}

/// The questions that wait in `channel` for the orchestrator `who`, for it.
pub(super) async fn first_of(
    conn: &mut PgConnection,
    account: Uuid,
    channel: Uuid,
    who: &Who,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let found: Vec<Question> = sqlx::query_as(&rows(&format!(
        "WHERE q.account_id = $1 AND m.channel_id = $2 AND q.first_user = $3 \
         AND q.first_agent IS NOT DISTINCT FROM $5 AND q.for_client <> '' \
         AND ($5 IS NOT NULL OR q.for_client = $4) AND {} = 'waiting' ORDER BY q.asked_at",
        state()
    )))
    .bind(account)
    .bind(channel)
    .bind(who.member)
    .bind(&who.client)
    .bind(who.agent())
    .fetch_all(conn)
    .await?;
    Ok(found
        .iter()
        .map(|q| {
            json!({
                "question": q.id,
                "task_id": q.task_id,
                "agent": q.agent,
                "session": q.session,
                "text": q.question,
                "reason": q.reason,
                "choices": q.choices,
                "facts": q.facts,
                "sheet": q.sheet.as_ref().map(sheet::plain),
                "until": time::json(q.asked_at + FIRST_FOR, zone),
            })
        })
        .collect())
}

/// Has the questions `ids` that an orchestrator still has go to their member,
/// with what it advised.
pub(super) async fn hand_over(
    conn: &mut PgConnection,
    ids: &[Uuid],
    advice: Option<&str>,
) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    let first: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT message_id, account_id FROM channel_questions WHERE message_id = ANY($1) \
         AND for_client <> '' AND answer_id IS NULL AND ended_at IS NULL \
         ORDER BY message_id FOR UPDATE",
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    for (id, account) in first {
        sqlx::query(
            "UPDATE channel_questions SET for_client = '', recommended = $2, passed_on_at = $3, \
             changed_at = $3 WHERE message_id = $1",
        )
        .bind(id)
        .bind(advice)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
        tell_of(conn, account, &[id]).await?;
    }
    Ok(())
}

/// The plans that wait for the member `viewer`, by their channel, the longest
/// waiting first.
pub(in crate::routes) async fn plans(
    conn: &mut PgConnection,
    account: Uuid,
    viewer: Uuid,
    zone: Tz,
) -> Result<HashMap<Uuid, Vec<Value>>, sqlx::Error> {
    let ids: Vec<Uuid> = sqlx::query_scalar(&format!("SELECT q.message_id FROM {}", plans_sql()))
        .bind(account)
        .bind(viewer)
        .fetch_all(&mut *conn)
        .await?;
    let found: Vec<Question> = sqlx::query_as(&rows(
        "WHERE q.account_id = $1 AND q.message_id = ANY($2) ORDER BY q.asked_at, m.id",
    ))
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    let mut plans: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for plan in found.iter().filter(|q| q.state == "waiting") {
        let of = plans.entry(plan.channel_id).or_default();
        of.push(plan.json(viewer, zone));
    }
    Ok(plans)
}

/// That the app of member `$n` has question `q`: another member's agent's plan is
/// only a message to it.
fn has_card(n: u8) -> String {
    format!("(q.kind <> 'plan' OR q.for_id = ${n})")
}

/// The questions among the messages `ids`, for the app of `viewer`.
pub(in crate::routes) async fn among(
    conn: &mut PgConnection,
    account: Uuid,
    viewer: Uuid,
    ids: &[Uuid],
    zone: Tz,
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let found: Vec<Question> = sqlx::query_as(&rows(&format!(
        "WHERE q.account_id = $1 AND q.message_id = ANY($2) AND {}",
        has_card(3)
    )))
    .bind(account)
    .bind(ids)
    .bind(viewer)
    .fetch_all(conn)
    .await?;
    Ok(found.iter().map(|q| (q.id, q.json(viewer, zone))).collect())
}

/// The questions in `channel` for the export. One whose answer no agent was
/// given still waits there when `answers` is false.
pub(super) async fn exported(
    conn: &mut PgConnection,
    channel: Uuid,
    answers: bool,
    zone: Tz,
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    let found: Vec<Question> = sqlx::query_as(&rows("WHERE m.channel_id = $1"))
        .bind(channel)
        .fetch_all(conn)
        .await?;
    Ok(found
        .iter()
        .map(|q| {
            let mut question = q.fields(zone);
            if !answers && q.answer_id.is_some() && !q.given {
                question["answer"] = Value::Null;
                question["state"] = json!("waiting");
            }
            if let Some(fields) = question.as_object_mut() {
                fields.remove("channel");
            }
            (q.id, question)
        })
        .collect())
}

/// Where the work of a thread stands, by the newest question in it that says so.
pub(super) async fn standing(
    conn: &mut PgConnection,
    channel: Uuid,
    thread: Uuid,
    zone: Tz,
) -> Result<Value, sqlx::Error> {
    let found: Option<(Value, String, NaiveDateTime)> = sqlx::query_as(
        "SELECT q.standing, CASE WHEN m.author_kind = 'agent' THEN m.author_name \
           ELSE m.client END, q.asked_at FROM channel_questions q \
         JOIN channel_messages m ON m.id = q.message_id WHERE m.channel_id = $1 \
         AND (m.id = $2 OR m.thread_id = $2) AND q.standing IS NOT NULL \
         ORDER BY m.number DESC LIMIT 1",
    )
    .bind(channel)
    .bind(thread)
    .fetch_optional(conn)
    .await?;
    Ok(found.map_or(Value::Null, |(mut standing, agent, at)| {
        standing["agent"] = json!(agent);
        standing["at"] = json!(time::json(at, zone));
        standing
    }))
}

/// Tells open apps and waiting agents of the channels that the questions `ids`
/// are in.
async fn tell_of(conn: &mut PgConnection, account: Uuid, ids: &[Uuid]) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    let projects: Vec<Option<Uuid>> = sqlx::query_scalar(
        "SELECT DISTINCT c.project_id FROM channel_messages m JOIN channels c \
         ON c.id = m.channel_id WHERE m.id = ANY($1)",
    )
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    for project in projects {
        tell(conn, account, project).await?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// What an agent is given

/// `found`, which an agent is about to be given, without the answers that were
/// undone since it was read. The others can't be undone from now on. Last in a
/// transaction, as it locks questions.
pub(super) async fn given(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    mut found: Vec<Message>,
) -> Result<Vec<Message>, sqlx::Error> {
    let fresh = |m: &Message| m.answers.is_some() && !m.settled;
    let ids: Vec<Uuid> = found.iter().filter(|m| fresh(m)).map(|m| m.id).collect();
    if ids.is_empty() {
        return Ok(found);
    }
    // Waits for an Undo, whose question then has no such answer.
    let still: Vec<Uuid> = sqlx::query_scalar(
        "SELECT answer_id FROM channel_questions WHERE answer_id = ANY($1) \
         ORDER BY message_id FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let now = time::now();
    let first: Vec<Option<Uuid>> = sqlx::query_scalar(
        "UPDATE channel_questions q SET given_at = COALESCE(q.given_at, $2), \
         changed_at = CASE WHEN q.given_at IS NULL THEN $2 ELSE q.changed_at END, \
         read_at = CASE WHEN (m.author_id, m.client, m.session) = ($3, $4, $5) \
           THEN COALESCE(q.read_at, $2) ELSE q.read_at END \
         FROM channel_messages m WHERE m.id = q.message_id AND q.answer_id = ANY($1) \
         RETURNING CASE WHEN q.given_at = $2 THEN q.message_id END",
    )
    .bind(&still)
    .bind(now)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .fetch_all(&mut *conn)
    .await?;
    let first: Vec<Uuid> = first.into_iter().flatten().collect();
    // Undo goes from the screens.
    tell_of(conn, account, &first).await?;
    found.retain(|m| !fresh(m) || still.contains(&m.id));
    Ok(found)
}

/// `$1` to `$4` are the workspace and the asker's user, app and session.
const OWN: &str = "q.account_id = $1 AND m.id = q.message_id \
     AND (m.author_id, m.client, m.session) = ($2, $3, $4)";

/// Locks the session's questions that can still change, in one order, before a
/// transaction changes some of them in more than one step.
async fn lock_own(conn: &mut PgConnection, account: Uuid, who: &Who) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "SELECT 1 FROM channel_questions q JOIN channel_messages m ON {OWN} \
         WHERE q.ended_at IS NULL AND q.read_at IS NULL ORDER BY q.message_id FOR UPDATE OF q"
    ))
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .execute(conn)
    .await?;
    Ok(())
}

/// An agent posted, reported or claimed, so it isn't stopped by its questions,
/// except by `but`, which it asked just now. Answers what it didn't read yet of
/// their answers. After every message of the transaction.
pub(crate) async fn went_on(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    but: Option<Uuid>,
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    lock_own(conn, account, who).await?;
    let went: Vec<Uuid> = sqlx::query_scalar(&format!(
        "UPDATE channel_questions q SET blocked = false, changed_at = $5 FROM channel_messages m \
         WHERE {OWN} AND q.blocked AND q.message_id IS DISTINCT FROM $6 \
         AND q.answer_id IS NULL AND q.ended_at IS NULL RETURNING q.message_id"
    ))
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now())
    .bind(but)
    .fetch_all(&mut *conn)
    .await?;
    tell_of(conn, account, &went).await?;
    if !who.reads_tasks {
        return Ok(Vec::new());
    }
    let answers: Vec<Message> = sqlx::query_as(&select(&format!(
        "JOIN channel_messages o ON o.id = answered.message_id \
           AND (o.author_id, o.client, o.session) = ($1, $2, $3) \
         WHERE answered.account_id = $4 AND answered.read_at IS NULL AND {} \
         ORDER BY m.channel_id, m.number LIMIT {ANSWERS}",
        shown()
    )))
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    if answers.is_empty() {
        return Ok(Vec::new());
    }
    match refuse_encrypted(conn, account).await {
        Ok(()) => Ok(listed(
            &given(conn, account, who, answers).await?,
            who,
            zone,
        )),
        Err(error) if error.status().is_client_error() => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

// ---------------------------------------------------------------------------
// Asking

/// `text` on one line, without the characters that show nothing. The empty Braille
/// pattern and the null notehead are drawn as a space.
pub(crate) fn line(text: &str) -> String {
    let blank = |c: char| c.is_whitespace() || matches!(c, '\u{2800}' | '\u{1D159}');
    let shown: String = text
        .chars()
        .map(|c| if blank(c) { ' ' } else { c })
        .filter(|c| !invisible(*c))
        .collect();
    shown.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A letter as the Latin one that it is drawn like, for the Cyrillic and Greek
/// letters that most fonts draw the same.
fn latin(c: char) -> char {
    match c {
        'А' | 'Α' => 'A',
        'В' | 'Β' => 'B',
        'С' | 'Ϲ' => 'C',
        'Е' | 'Ε' => 'E',
        'Н' | 'Η' => 'H',
        'І' | 'Ӏ' | 'Ι' => 'I',
        'Ј' => 'J',
        'К' | 'Κ' => 'K',
        'М' | 'Μ' => 'M',
        'Ν' => 'N',
        'О' | 'Ο' => 'O',
        'Р' | 'Ρ' => 'P',
        'Ѕ' => 'S',
        'Т' | 'Τ' => 'T',
        'У' | 'Υ' => 'Y',
        'Х' | 'Χ' => 'X',
        'Ζ' => 'Z',
        'а' => 'a',
        'с' | 'ϲ' => 'c',
        'ԁ' => 'd',
        'е' => 'e',
        'һ' => 'h',
        'і' => 'i',
        'ј' => 'j',
        'ӏ' => 'l',
        'о' | 'ο' => 'o',
        'р' => 'p',
        'ѕ' => 's',
        'ν' => 'v',
        'у' => 'y',
        'х' => 'x',
        '\u{2010}' => '-',
        '’' => '\'',
        c => c,
    }
}

/// `choice` as the eye reads it, whatever its case.
fn looks(choice: &str) -> String {
    super::folded(&line(&choice.nfkc().map(latin).collect::<String>()))
}

fn nothing(why: &str) -> ApiError {
    refused(format!("Nothing was asked. {why}"))
}

fn short(text: String, what: &str, most: usize) -> Result<String, ApiError> {
    if text.chars().count() > most {
        return Err(nothing(&format!(
            "{what} can have at most {most} characters."
        )));
    }
    Ok(text)
}

fn lines(sent: Option<&Value>) -> Vec<String> {
    let all = sent.and_then(Value::as_array).into_iter().flatten();
    all.map(|one| line(&params::to_s(one))).collect()
}

/// The sheet of a call, if it has one.
fn sheet_in(args: &Map<String, Value>, zone: Tz) -> Result<Option<Value>, String> {
    let Some(sent) = args.get("sheet").filter(|sheet| !sheet.is_null()) else {
        return Ok(None);
    };
    let new = sheet::sent(sent, zone).map_err(|why| format!("In `sheet`: {why}."))?;
    for names in sheet::names(&new) {
        let mut different: Vec<String> = names.iter().map(|name| looks(name)).collect();
        different.sort();
        different.dedup();
        if different.len() < names.len() || different.iter().any(String::is_empty) {
            return Err("In `sheet`: the `names` of a thing must look different.".into());
        }
    }
    Ok(Some(new))
}

/// What an app or an agent that knows no questions shows of one.
fn asked_words(
    (question, reason): (&str, &str),
    choices: &[String],
    facts: Option<&Vec<String>>,
    sheet: Option<&Value>,
) -> String {
    let mut body = format!("{question}\n\n{reason}\n");
    if let Some(sheet) = sheet {
        body.push_str(&format!("\n{}\n", sheet::words(sheet)));
    }
    for (n, choice) in choices.iter().enumerate() {
        body.push_str(&format!("\n{}. {choice}", n + 1));
        let fact = facts.map_or("", |facts| &facts[n]);
        if !fact.is_empty() {
            body.push_str(&format!(": {fact}"));
        }
    }
    body
}

/// The same of a plan.
fn plan_words(plan: &str, needs_ok: &str, sheet: Option<&Value>) -> String {
    let mut body = format!("Plan: {plan}");
    if !needs_ok.is_empty() {
        body.push_str(&format!("\n\nWaits for approval: {needs_ok}"));
    }
    if let Some(sheet) = sheet {
        body.push_str(&format!("\n\n{}", sheet::words(sheet)));
    }
    body
}

/// A question as an agent sent it.
pub(crate) struct Ask {
    draft: Draft,
    question: String,
    reason: String,
    choices: Vec<String>,
    facts: Option<Vec<String>>,
    suggested: Option<i16>,
    sheet: Option<Value>,
    standing: Option<Value>,
    blocked: bool,
    /// Only the member may decide, so the orchestrator doesn't get it first.
    to_person: bool,
}

impl Ask {
    pub(crate) fn new(args: &Map<String, Value>, zone: Tz) -> Result<Self, ApiError> {
        let text = |of: Option<&Value>| of.map(|v| line(&params::to_s(v))).unwrap_or_default();
        let question = text(args.get("question"));
        if question.is_empty() {
            return Err(nothing(
                "Send `question`: one question the person can answer.",
            ));
        }
        let question = short(question, "`question`", MAX_QUESTION)?;
        let reason = text(args.get("reason"));
        if reason.is_empty() {
            return Err(nothing(
                "Send `reason`: why you need the person's answer, in one or two sentences.",
            ));
        }
        let reason = short(reason, "`reason`", MAX_REASON)?;
        let sheet = sheet_in(args, zone).map_err(|why| nothing(&why))?;
        let sheet = sheet.map(|new| sheet::in_place_of(&Value::Null, new));
        let choices = lines(args.get("choices"));
        // The sheet has what there is to choose.
        let fewest = if sheet.is_some() { 1 } else { 2 };
        let mut different: Vec<String> = choices.iter().map(|c| looks(c)).collect();
        different.sort();
        different.dedup();
        if !(fewest..=4).contains(&choices.len())
            || different.len() < choices.len()
            || different.iter().any(String::is_empty)
        {
            return Err(nothing(
                "Send 2 to 4 `choices` that look different, each a full answer. The person can \
                 always type another.",
            ));
        }
        for choice in &choices {
            short(choice.clone(), "Each of `choices`", MAX_CHOICE)?;
        }
        let facts = match args.get("facts") {
            None | Some(Value::Null) => None,
            sent => {
                let facts = lines(sent);
                if facts.len() != choices.len() {
                    return Err(nothing(
                        "Send `facts` as a list as long as `choices`, in the same order: a short \
                         text for each choice, and \"\" for one without.",
                    ));
                }
                for fact in &facts {
                    short(fact.clone(), "Each of `facts`", MAX_FACT)?;
                }
                facts.iter().any(|fact| !fact.is_empty()).then_some(facts)
            }
        };
        let suggested = match text(args.get("suggested")) {
            none if none.is_empty() => None,
            one => {
                let place = choices.iter().position(|c| *c == one);
                let place = place.and_then(|n| i16::try_from(n).ok());
                Some(place.ok_or_else(|| {
                    nothing("`suggested` must be one of your `choices`, word for word.")
                })?)
            }
        };
        let standing = match args.get("standing") {
            Some(sent) => {
                let said = short(text(sent.get("text")), "`standing.text`", MAX_STANDING)?;
                let steps = |name| -> Vec<String> {
                    let all = lines(sent.get(name)).into_iter();
                    all.filter(|step| !step.is_empty()).collect()
                };
                let (done, left) = (steps("done"), steps("left"));
                for (name, steps) in [("done", &done), ("left", &left)] {
                    if steps.len() > STEPS {
                        return Err(nothing(&format!(
                            "`standing.{name}` can have at most {STEPS} lines."
                        )));
                    }
                    for step in steps {
                        let what = format!("Each line of `standing.{name}`");
                        short(step.clone(), &what, MAX_STEP)?;
                    }
                }
                let empty = said.is_empty() && done.is_empty() && left.is_empty();
                (!empty).then(|| json!({ "text": said, "done": done, "left": left }))
            }
            None => None,
        };
        let about = (question.as_str(), reason.as_str());
        let body = asked_words(about, &choices, facts.as_ref(), sheet.as_ref());
        let mut draft = Draft::new(
            &body,
            args.get("thread"),
            args.get("task"),
            args.get("request_id"),
        )?;
        // It is for a person, and an "@App" in a choice must not wake that app.
        draft.names_nobody = true;
        Ok(Self {
            draft,
            question,
            reason,
            choices,
            facts,
            suggested,
            sheet,
            standing,
            blocked: args.get("blocked").and_then(params::boolean) == Some(true),
            to_person: args.get("to_person").and_then(params::boolean) == Some(true),
        })
    }
}

/// Of a task, what a change of asks the member to look again. Held until the
/// transaction ends, so that a change is seen here or comes after it. The notes
/// are a digest.
pub(super) async fn task_now(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<Value>, sqlx::Error> {
    type Row = (
        String,
        String,
        Option<NaiveDate>,
        String,
        i32,
        bool,
        Option<Uuid>,
    );
    let found: Option<Row> = sqlx::query_as(
        "SELECT title, notes, due_on, status, board_column, paused_at IS NOT NULL, project_id \
         FROM tasks WHERE account_id = $1 AND id = $2 FOR SHARE",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    Ok(
        found.map(|(title, notes, due, status, column, paused, project)| {
            json!({
                "title": title,
                "notes": auth::token_digest(&notes),
                "due_on": due,
                "status": status,
                "board_column": column,
                "paused": paused,
                "project_id": project,
            })
        }),
    )
}

/// The fields of a task that are not as they were, with their values but for
/// the notes.
pub(super) fn changes(before: &Value, now: &Value) -> Vec<Value> {
    [
        "title",
        "due_on",
        "status",
        "board_column",
        "paused",
        "project_id",
        "notes",
    ]
    .into_iter()
    .filter(|field| before[field] != now[field])
    .map(|field| match field {
        "notes" => json!({ "field": field }),
        _ => json!({ "field": field, "from": before[field], "to": now[field] }),
    })
    .collect()
}

/// The fields of [`changes`], in words.
pub(super) fn changed_names(before: &Value, now: &Value) -> Vec<String> {
    let changes = changes(before, now);
    let fields = changes.iter().filter_map(|c| c["field"].as_str());
    fields
        .map(|field| match field {
            "due_on" => "due date".into(),
            "board_column" => "column".into(),
            "paused" => "pause".into(),
            "project_id" => "project".into(),
            _ => field.to_string(),
        })
        .collect()
}

/// Asks `ask` in the channel that `channel` names, after [`lock`]. One sent
/// again answers the first. `sign_in` is the token's session.
pub(crate) async fn ask(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    sign_in: Uuid,
    channel: &str,
    ask: Ask,
    zone: Tz,
) -> Result<Value, ApiError> {
    if !who.reads_tasks {
        return Err(refused(UNREADABLE));
    }
    let mut draft = ask.draft;
    // The task's own thread, also when a message in it is named.
    if let Some(id) = draft.task.or(draft.thread) {
        let root: Option<Uuid> = sqlx::query_scalar(
            "SELECT COALESCE(thread_id, id) FROM channel_messages WHERE account_id = $1 AND id = $2",
        )
        .bind(account)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
        draft.thread = Some(root.unwrap_or(id));
    }
    let task = match draft.thread {
        Some(id) => task_now(conn, account, id).await?,
        None => None,
    };
    draft.task = draft.thread.filter(|_| task.is_some()).or(draft.task);
    let about = draft.task;
    let channel = open(conn, account, channel, true).await?;
    if draft.request_id.is_some() {
        let first: Option<Uuid> = sqlx::query_scalar(&format!(
            "SELECT q.message_id FROM channel_questions q JOIN channel_messages m ON {OWN} \
             WHERE m.request_id = $5"
        ))
        .bind(account)
        .bind(who.user)
        .bind(&who.client)
        .bind(&who.session)
        .bind(&draft.request_id)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(id) = first {
            let mut answer = asked(conn, account, id, zone).await?;
            answer["already_asked"] = json!(true);
            return Ok(answer);
        }
    }
    let waiting: Vec<(String, Uuid, String)> = sqlx::query_as(&format!(
        "SELECT q.question, COALESCE(m.thread_id, m.id), m.session FROM {FROM} \
         WHERE q.account_id = $1 AND m.author_id = $2 AND m.client = $3 AND q.kind = 'question' \
         AND {} = 'waiting'",
        state()
    ))
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .fetch_all(&mut *conn)
    .await?;
    let mine = || waiting.iter().filter(|(.., name)| *name == who.session);
    if let Some((question, ..)) = mine().find(|(_, thread, _)| Some(*thread) == draft.thread) {
        return Err(nothing(&format!(
            "Your question “{question}” still waits in this thread. Withdraw it, or wait for the \
             answer."
        )));
    }
    if mine().count() >= IN_SESSION {
        return Err(nothing(&format!(
            "{IN_SESSION} of your questions wait already. Withdraw one, or wait for an answer."
        )));
    }
    if waiting.len() >= IN_APP {
        return Err(nothing(&format!(
            "{IN_APP} questions of your app wait already. Withdraw one, or wait for an answer."
        )));
    }
    let claim = match about {
        Some(task) => claims::held(conn, account, who, task).await?,
        None => None,
    };
    let (message, new) = post(conn, account, &channel, who, draft, zone).await?;
    if !new {
        return Err(nothing("You used this request_id for another message."));
    }
    let id = message["id"].as_str().and_then(|id| id.parse().ok());
    let id: Uuid = id.ok_or_else(ApiError::internal)?;
    let first = match about.filter(|_| !ask.to_person) {
        Some(task) => briefs::first_for(conn, account, &channel, who, task).await?,
        None => None,
    };
    let (first_client, first_session, first_agent) = match first {
        Some((client, session, agent)) => (Some(client), Some(session), agent),
        None => (None, None, None),
    };
    let now = time::now();
    sqlx::query(
        "INSERT INTO channel_questions (message_id, account_id, for_id, sign_in_id, claim_id, \
         question, reason, choices, suggested, standing, task, blocked, asked_at, changed_at, \
         for_client, first_user, first_session, first_agent, facts, sheet) VALUES ($1, $2, $3, $4, $5, $6, $7, \
         $8, $9, $10, $11, $12, $13, $13, COALESCE($14, ''), CASE WHEN $14 IS NOT NULL THEN $3 END, \
         $15, $16, $17, $18)",
    )
    .bind(id)
    .bind(account)
    .bind(who.member)
    .bind(sign_in)
    .bind(claim)
    .bind(ask.question)
    .bind(ask.reason)
    .bind(ask.choices)
    .bind(ask.suggested)
    .bind(ask.standing)
    .bind(task)
    .bind(ask.blocked)
    .bind(now)
    .bind(first_client)
    .bind(first_session)
    .bind(first_agent)
    .bind(ask.facts)
    .bind(ask.sheet)
    .execute(&mut *conn)
    .await?;
    asked(conn, account, id, zone).await
}

/// Puts `new` on the question or plan `id`, which the caller has locked, in place
/// of its sheet. An answer to what the member saw before isn't taken then.
async fn put_sheet(
    conn: &mut PgConnection,
    account: Uuid,
    question: &Question,
    new: Value,
) -> Result<(), sqlx::Error> {
    let old = question.sheet.clone().unwrap_or_default();
    let mut new = sheet::in_place_of(&old, new);
    new["v"] = old["v"].clone();
    if new == old {
        return Ok(());
    }
    new["v"] = json!(old["v"].as_i64().unwrap_or_default() + 1);
    let about = (question.question.as_str(), question.reason.as_str());
    let body = match question.kind.as_str() {
        "plan" => plan_words(about.0, about.1, Some(&new)),
        _ => asked_words(
            about,
            &question.choices,
            question.facts.as_ref(),
            Some(&new),
        ),
    };
    sqlx::query(
        "WITH words AS (UPDATE channel_messages SET body = $3 WHERE id = $1) \
         UPDATE channel_questions SET sheet = $2, version = version + 1, changed_at = $4 \
         WHERE message_id = $1",
    )
    .bind(question.id)
    .bind(new)
    .bind(body)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    tell_of(conn, account, &[question.id]).await
}

/// Puts the sheet of `args` on the waiting question `id` of `who`, after [`lock`].
pub(crate) async fn change_sheet(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    id: Uuid,
    args: &Map<String, Value>,
    zone: Tz,
) -> Result<Value, ApiError> {
    let none = || nothing("You have no waiting question with this id.");
    let new = sheet_in(args, zone).map_err(|why| nothing(&why))?;
    let new =
        new.ok_or_else(|| nothing("Send `sheet` with `id`, or a new question without `id`."))?;
    let found = one(conn, account, id).await?.filter(|q| q.is_of(who));
    let channel = found.ok_or_else(none)?.project_id;
    open(conn, account, &key(channel), true).await?;
    lock_own(conn, account, who).await?;
    let question = one(conn, account, id).await?;
    let question = question.filter(|q| q.state == "waiting" && q.kind == "question");
    put_sheet(conn, account, &question.ok_or_else(none)?, new).await?;
    asked(conn, account, id, zone).await
}

/// What an agent is told of its question `id`.
async fn asked(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
    zone: Tz,
) -> Result<Value, ApiError> {
    let question = one(conn, account, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(json!({
        "question": id,
        "thread": question.thread_id.unwrap_or(id),
        "until": time::json(question.asked_at + WAITS, zone),
        "note": if question.for_client.is_empty() { ASKED } else { ASKED_FIRST },
    }))
}

/// A plan as an agent sent it, with the one step that it leaves out until its
/// member approves it, if there is one.
pub(crate) struct Plan {
    draft: Draft,
    text: String,
    needs_ok: String,
    sheet: Option<Value>,
}

impl Plan {
    pub(crate) fn new(args: &Map<String, Value>, zone: Tz) -> Result<Self, ApiError> {
        let text = |name: &str, most: usize| {
            let text = line(&args.get(name).map(params::to_s).unwrap_or_default());
            if text.chars().count() > most {
                let why =
                    format!("Nothing was changed. `{name}` can have at most {most} characters.");
                return Err(refused(why));
            }
            Ok(text)
        };
        let plan = text("text", MAX_PLAN)?;
        if plan.is_empty() {
            return Err(refused("Nothing was changed. Send `text`: your plan."));
        }
        let needs_ok = text("needs_ok", MAX_NEEDS_OK)?;
        let sheet = sheet_in(args, zone);
        let sheet = sheet.map_err(|why| refused(format!("Nothing was changed. {why}")))?;
        if sheet.is_some() && needs_ok.is_empty() {
            return Err(refused(
                "Nothing was changed. Send `needs_ok` with `sheet`: the step that waits for it.",
            ));
        }
        // Its words need the ids, without which it looks picked.
        let first = sheet.clone();
        let first = first.map(|new| sheet::in_place_of(&Value::Null, new));
        let body = plan_words(&plan, &needs_ok, first.as_ref());
        let mut draft = Draft::new(&body, None, None, args.get("request_id"))?;
        draft.names_nobody = true;
        Ok(Self {
            draft,
            text: plan,
            needs_ok,
            sheet,
        })
    }
}

/// Posts `plan` in the thread of the task that `claim` holds. With a step to
/// approve it waits as a question does, in place of the claim's plan before. The
/// same plan sent again answers the first. After the claim is locked; `task` is
/// what [`task_now`] found.
#[expect(clippy::too_many_arguments)]
pub(super) async fn plan(
    conn: &mut PgConnection,
    account: Uuid,
    channel: &Channel,
    who: &Who,
    sign_in: Uuid,
    (claim, about): (Uuid, Uuid),
    task: Value,
    plan: Plan,
    zone: Tz,
) -> Result<Value, ApiError> {
    let Plan {
        mut draft,
        text,
        needs_ok,
        sheet,
    } = plan;
    let waits = !needs_ok.is_empty();
    let note = if waits {
        "Go on without waiting, but for `needs_ok`. Leave that out until the person approves it."
    } else {
        "Go on without waiting."
    };
    let said = |id: Uuid| json!({ "claim": claim, "message_id": id, "waits": waits, "note": note });
    hold(conn, channel).await?;
    if let Some(new) = &sheet {
        // The same plan with another sheet stays the plan that the member fills.
        let same: Option<Uuid> = sqlx::query_scalar(
            "SELECT message_id FROM channel_questions WHERE account_id = $1 AND claim_id = $2 \
             AND kind = 'plan' AND question = $3 AND reason = $4 \
             AND answer_id IS NULL AND ended_at IS NULL FOR UPDATE",
        )
        .bind(account)
        .bind(claim)
        .bind(&text)
        .bind(&needs_ok)
        .fetch_optional(&mut *conn)
        .await?;
        let same = match same {
            Some(id) => one(conn, account, id).await?,
            None => None,
        };
        if let Some(plan) = same.filter(|plan| plan.state == "waiting") {
            put_sheet(conn, account, &plan, new.clone()).await?;
            return Ok(said(plan.id));
        }
    }
    let last: Option<(Uuid, String, bool)> = sqlx::query_as(
        "SELECT m.id, m.body, q.answer_id IS NULL AND q.ended_at IS NULL FROM channel_messages m \
         LEFT JOIN channel_questions q ON q.message_id = m.id \
         WHERE m.channel_id = $1 AND m.thread_id = $2 \
         AND (m.author_id, m.client, m.session) = ($3, $4, $5) ORDER BY m.number DESC LIMIT 1",
    )
    .bind(channel.id)
    .bind(about)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some((id, _, true)) = last.filter(|(_, body, _)| *body == draft.text) {
        return Ok(said(id));
    }
    draft.thread = Some(about);
    let (message, new) = post(conn, account, channel, who, draft, zone).await?;
    let id = super::id_in(message.get("id"), "id")?.ok_or_else(ApiError::internal)?;
    if !new {
        return Ok(said(id));
    }
    end(
        conn,
        account,
        "q.kind = 'plan' AND q.claim_id = $2",
        claim,
        "withdrawn",
    )
    .await?;
    if waits {
        sqlx::query(
            "INSERT INTO channel_questions (message_id, account_id, kind, for_id, sign_in_id, \
             claim_id, question, reason, choices, task, blocked, asked_at, changed_at, sheet) \
             VALUES ($1, $2, 'plan', $3, $4, $5, $6, $7, $8, $9, false, $10, $10, $11)",
        )
        .bind(id)
        .bind(account)
        .bind(who.member)
        .bind(sign_in)
        .bind(claim)
        .bind(text)
        .bind(needs_ok)
        .bind(vec![APPROVED])
        .bind(task)
        .bind(time::now())
        .bind(sheet.map(|new| sheet::in_place_of(&Value::Null, new)))
        .execute(&mut *conn)
        .await?;
    }
    Ok(said(id))
}

/// Withdraws question `id` of `who`, after [`lock`]. The inner error refuses
/// because of an answer, which the agent then has: the transaction commits all
/// the same.
pub(crate) async fn withdraw(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    id: Uuid,
    zone: Tz,
) -> Result<Result<Value, ApiError>, ApiError> {
    let found = one(conn, account, id).await?.filter(|q| q.is_of(who));
    let channel = found.ok_or_else(|| refused(NOT_YOURS))?.project_id;
    open(conn, account, &key(channel), true).await?;
    lock_own(conn, account, who).await?;
    let found = one(conn, account, id).await?;
    let question = found.ok_or_else(|| refused(NOT_YOURS))?;
    match question.state.as_str() {
        "withdrawn" => {}
        "waiting" => {
            end(conn, account, "q.message_id = $2", id, "withdrawn").await?;
        }
        "answered" => {
            let mut why = json!({
                "error": "Nothing was withdrawn. The question was answered already."
            });
            if who.reads_tasks {
                let answer: Vec<Message> = sqlx::query_as(&select("WHERE m.id = $4"))
                    .bind(who.user)
                    .bind(&who.client)
                    .bind(&who.session)
                    .bind(question.answer_id)
                    .fetch_all(&mut *conn)
                    .await?;
                let answer = given(conn, account, who, answer).await?;
                why["answer"] = json!(answer.first().map(|m| m.for_agent(who, zone)));
            }
            return Ok(Err(ApiError::with(StatusCode::UNPROCESSABLE_ENTITY, why)));
        }
        _ => return Err(refused(NOT_YOURS)),
    }
    Ok(Ok(json!({ "question": id, "withdrawn": true })))
}

/// Ends the questions without an answer that `which` picks by `$2`.
async fn end(
    conn: &mut PgConnection,
    account: Uuid,
    which: &str,
    by: Uuid,
    reason: &str,
) -> Result<(), sqlx::Error> {
    let open = "q.account_id = $1 AND q.answer_id IS NULL AND q.ended_at IS NULL";
    let ids: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT q.message_id FROM channel_questions q WHERE {open} AND {which} \
         ORDER BY q.message_id FOR UPDATE"
    ))
    .bind(account)
    .bind(by)
    .fetch_all(&mut *conn)
    .await?;
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE channel_questions SET ended_at = $2, end_reason = $3, version = version + 1, \
         changed_at = $2 WHERE message_id = ANY($1)",
    )
    .bind(&ids)
    .bind(time::now())
    .bind(reason)
    .execute(&mut *conn)
    .await?;
    tell_of(conn, account, &ids).await
}

/// Ends what `claim` still asks, as nobody goes on with its work.
pub(super) async fn drop_of(
    conn: &mut PgConnection,
    account: Uuid,
    claim: Uuid,
) -> Result<(), sqlx::Error> {
    end(conn, account, "q.claim_id = $2", claim, "withdrawn").await
}

/// The agent finished or gave back the task of `claim`, so nothing waits for its
/// questions. After the message of that step.
pub(super) async fn claim_ended(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    claim: Uuid,
) -> Result<(), sqlx::Error> {
    lock_own(conn, account, who).await?;
    drop_of(conn, account, claim).await
}

/// A question or a plan's step of `claim` that still waits, in its words.
pub(super) async fn waiting_of(
    conn: &mut PgConnection,
    account: Uuid,
    claim: Uuid,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT CASE WHEN q.kind = 'plan' THEN q.reason ELSE q.question END FROM {FROM} \
         WHERE q.account_id = $1 AND q.claim_id = $2 AND {} = 'waiting' \
         ORDER BY m.number LIMIT 1",
        state()
    ))
    .bind(account)
    .bind(claim)
    .fetch_optional(conn)
    .await
}

/// Ends what the agents of a member who leaves asked.
pub(super) async fn member_left(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    end(conn, account, "q.for_id = $2", user, "left").await
}

// ---------------------------------------------------------------------------
// Routes

/// `GET /channels/questions` with `since`, the `at` of an earlier answer: the
/// questions that wait or whose answer the member can undo, and those that
/// changed after `since`. A minute more is looked back, so that one saved
/// slowly isn't missed. The newest change comes first, so that the limit never
/// leaves out an answer behind others that wait.
async fn index(
    ctx: ChannelsCtx,
    State(state_of): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let since = params
        .present("since")
        .then(|| time::parse_time(&params.text("since"), ctx.zone))
        .map(|at| at.ok_or_else(params::bad_request))
        .transpose()?;
    let at = time::now();
    let mut conn = state_of.pool.acquire().await?;
    refuse_encrypted(&mut conn, ctx.account.id).await?;
    let waiting = format!("{} = 'waiting'", state());
    let found: Vec<Question> = sqlx::query_as(&rows(&format!(
        "WHERE q.account_id = $1 AND {} AND {} AND ({waiting} OR q.changed_at > $3 \
           OR (a.author_id = $2 AND q.given_at IS NULL)) \
         ORDER BY q.changed_at DESC LIMIT {LISTED}",
        shown(),
        has_card(2)
    )))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(since.map(|at| at - TimeDelta::minutes(1)))
    .fetch_all(&mut *conn)
    .await?;
    let questions: Vec<Value> = found
        .iter()
        .map(|q| q.json(ctx.user.id, ctx.zone))
        .collect();
    Ok(Json(
        json!({ "at": time::json(at, ctx.zone), "questions": questions }),
    ))
}

/// Takes the locks that a change of question `id` by a member needs, in the
/// order of `channels.rs`, and answers it with its task as it is now. `claims`
/// says to take its claim's too.
async fn locked(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    id: &str,
    claims: bool,
) -> Result<(Question, super::Channel, Option<Value>), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    lock(conn, account, who).await?;
    refuse_encrypted(conn, account).await?;
    // What these name never changes.
    let found = one(conn, account, id).await?;
    let found = found.ok_or_else(ApiError::not_found)?;
    let task = match found.task_id {
        Some(task) => task_now(conn, account, task).await?,
        None => None,
    };
    let channel = open(conn, account, &key(found.project_id), true).await?;
    if channel.id != found.channel_id {
        return Err(ApiError::not_found());
    }
    if let Some(claim) = found.claim_id.filter(|_| claims) {
        sqlx::query("SELECT 1 FROM task_claims WHERE id = $1 FOR UPDATE")
            .bind(claim)
            .execute(&mut *conn)
            .await?;
    }
    hold(conn, &channel).await?;
    let question = locked_one(conn, account, id).await?;
    Ok((question.ok_or_else(ApiError::not_found)?, channel, task))
}

/// Notes that `message` answers question `id`.
pub(super) async fn answered(
    conn: &mut PgConnection,
    id: Uuid,
    message: Uuid,
    picked: Option<bool>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE channel_questions SET answer_id = $2, picked = $3, answered_at = $4, \
         changed_at = $4, version = version + 1 WHERE message_id = $1",
    )
    .bind(id)
    .bind(message)
    .bind(picked)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// `POST /channels/questions/:id/answer` with `choice` (its place), `text` or
/// `dismiss`, with `choice` also `picks` from its sheet, a value by its part, the `version` that the member saw and a `request_id`: 201 with the
/// question, or 200 for a request sent again. 409 with a `code` and the question
/// as it is now when it was answered, ended or moved on, and when its task
/// changed since it was asked, unless `task_version` is the task that the member
/// saw after that.
async fn answer(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    app_only(&ctx)?;
    let account = ctx.account.id;
    let version = params.get("version").and_then(params::integer);
    let version = version.ok_or_else(params::bad_request)?;
    if !params.present("request_id") {
        return Err(params::bad_request());
    }
    let who = Who::member(&ctx);
    let mut tx = state.pool.begin().await?;
    let (question, channel, task) = locked(&mut tx, account, &who, &id, false).await?;
    let id = question.id;
    let request = params.text("request_id");
    let first: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM channel_messages WHERE account_id = $1 AND author_id = $2 \
         AND client = '' AND session = '' AND request_id = $3",
    )
    .bind(account)
    .bind(who.user)
    .bind(&request)
    .fetch_optional(&mut *tx)
    .await?;
    if first.is_some() && first == question.answer_id {
        return Ok((StatusCode::OK, Json(question.json(who.user, ctx.zone))));
    }
    // Approving lets the agent do that step, with its member's access.
    if question.kind == "plan" && question.for_id != who.user {
        return Err(ApiError::forbidden(
            "Only the member whose agent made this plan can approve or answer it.",
        ));
    }
    let conflict = |code: &str, error: String| json!({ "error": error, "code": code, "question": question.json(who.user, ctx.zone) });
    let refuse = |body: Value| Err(ApiError::with(StatusCode::CONFLICT, body));
    if question.answer_id.is_some() {
        let name = question.answered_name.as_deref().unwrap_or_default();
        let error = format!("{name} answered this question already.");
        return refuse(conflict("answered", error));
    }
    if question.state != "waiting" {
        let error = "This question doesn't wait for an answer any more.";
        return refuse(conflict("ended", error.into()));
    }
    if question.version != version {
        let error = "This question changed since you saw it. Look at it again.";
        return refuse(conflict("moved_on", error.into()));
    }
    let dismiss = params.get("dismiss").and_then(params::boolean) == Some(true);
    let choice = params.get("choice").and_then(params::integer);
    let mut picks = None;
    let (text, picked) = if dismiss {
        if question.for_id != who.user {
            return Err(ApiError::forbidden(
                "Only the member whose agent asked can dismiss the question.",
            ));
        }
        (DISMISSED.to_string(), None)
    } else if let Some(choice) = choice {
        let picked = usize::try_from(choice).ok();
        let picked = picked.and_then(|n| question.choices.get(n));
        let picked = picked.ok_or_else(|| refused("This question has no such choice."))?;
        let mut text = picked.clone();
        if let Some(asked) = &question.sheet {
            let sent = params.get("picks").cloned().unwrap_or_default();
            let sent = sheet::picked(asked, &sent, ctx.zone);
            let sent = sent.map_err(|why| params::invalid(&[why.into()]))?;
            text = format!("{text}\n{}", sheet::picked_words(&sent));
            picks = Some(sent);
        }
        (text, Some(true))
    } else {
        (params.text("text"), Some(false))
    };
    let mut draft = Draft::new(&text, None, None, params.get("request_id"))?;
    draft.thread = Some(id);
    draft.names_nobody = picked != Some(false);
    if let (Some(before), Some(now)) = (&question.task, &task) {
        let changes = changes(before, now);
        let seen = auth::token_digest(&now.to_string());
        if !changes.is_empty() && params.text("task_version") != seen {
            let error = format!("Not sent. The task changed since {} asked.", question.agent);
            let mut body = conflict("task_changed", error);
            body["changes"] = json!(changes);
            body["task_version"] = json!(seen);
            return refuse(body);
        }
    }
    let (message, new) = post(&mut tx, account, &channel, &who, draft, ctx.zone).await?;
    if !new {
        return Err(refused("You used this request_id for another message."));
    }
    let message = message["id"].as_str().and_then(|id| id.parse().ok());
    let message: Uuid = message.ok_or_else(ApiError::internal)?;
    answered(&mut tx, id, message, picked).await?;
    if picks.is_some() {
        sqlx::query("UPDATE channel_questions SET picks = $2 WHERE message_id = $1")
            .bind(id)
            .bind(picks)
            .execute(&mut *tx)
            .await?;
    }
    let question = one(&mut tx, account, id).await?;
    let question = question.ok_or_else(ApiError::not_found)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(question.json(who.user, ctx.zone))))
}

/// `DELETE /channels/questions/:id/answer`: takes the member's answer back, so
/// that the question waits again, unless an agent was given it. Sent again, it
/// changes nothing.
async fn undo(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let account = ctx.account.id;
    let who = Who::member(&ctx);
    let mut tx = state.pool.begin().await?;
    let (question, channel, _) = locked(&mut tx, account, &who, &id, true).await?;
    let id = question.id;
    let Some(answer) = question.answer_id else {
        return Ok(Json(question.json(who.user, ctx.zone)));
    };
    if question.answered_by != Some(who.user) {
        return Err(ApiError::forbidden(
            "Only the member who answered can undo the answer.",
        ));
    }
    // A server from before questions notes nothing on them when it gives an
    // agent an answer, but moves the agent's place.
    let passed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM channel_places WHERE channel_id = $1 AND reader_id = $2 \
         AND client = $3 AND session = $4 AND GREATEST(read_to, heard_to) >= $5)",
    )
    .bind(channel.id)
    .bind(question.asker)
    .bind(&question.client)
    .bind(&question.session)
    .bind(question.answer_number)
    .fetch_one(&mut *tx)
    .await?;
    if question.given || passed {
        let error = format!("{} has read this answer.", question.agent);
        return Err(ApiError::new(StatusCode::CONFLICT, error));
    }
    sqlx::query("DELETE FROM channel_messages WHERE id = $1")
        .bind(answer)
        .execute(&mut *tx)
        .await?;
    // A claim that ran out after the answer is held again, but not once its
    // agent was told that it is over.
    sqlx::query(
        "UPDATE channel_questions SET answer_id = NULL, picked = NULL, picks = NULL, answered_at = NULL, \
         changed_at = $2, version = version + 1, claim_id = (SELECT id FROM task_claims \
           WHERE id = claim_id AND NOT told) WHERE message_id = $1",
    )
    .bind(id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    tell(&mut tx, account, channel.project).await?;
    let question = one(&mut tx, account, id).await?;
    let question = question.ok_or_else(ApiError::not_found)?;
    tx.commit().await?;
    Ok(Json(question.json(who.user, ctx.zone)))
}
