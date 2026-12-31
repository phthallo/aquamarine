//! Claims: one agent's session holds a task for two hours after its last
//! report, and every other is refused. Moving, closing, reassigning or deleting
//! the task ends the claim, by triggers of the migration `create_channels`, so
//! that every way to change a task does. A claim that ran out needs no job: it
//! counts as none, and the next claim replaces it.
use std::fmt::Write as _;

use axum::Json;
use axum::extract::State;
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use sqlx::Connection as _;

use super::{ChannelsCtx, Draft, Who, app_only, key, open, place, post, project_of, refused, tell};
use super::{briefs, checks, questions, refuse_encrypted, shown, used};
use crate::auth::Session;
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::routes::tasks::{self, Stored, Ws};
use crate::time;
use crate::{ApiError, AppState};

pub(super) const LASTS: TimeDelta = TimeDelta::hours(2);
/// How long an ended claim is told again to an agent that lost an answer.
pub(crate) const RETOLD: TimeDelta = TimeDelta::hours(2);
const NEXT: i64 = 1;
const DOING: i64 = 2;

const NOT_NEXT: &str = "Agents can take only tasks in Next, or tasks given to them. Ask the \
     member to move this one to Next.";
const NO_CLAIM: &str = "You have no claim with this id. A claim belongs to the `session` that \
     made it, so send the same one.";

#[derive(FromRow)]
struct Claim {
    id: Uuid,
    task_id: Uuid,
    project_id: Option<Uuid>,
    holder_id: Uuid,
    holder_name: String,
    client: String,
    session: String,
    /// Two hours after the last report.
    reported_until: NaiveDateTime,
    /// Later than that while a question holds it.
    expires_at: NaiveDateTime,
    ended_at: Option<NaiveDateTime>,
    end_reason: Option<String>,
    seen_change: i64,
}

/// When a claim runs out: two hours after its last report, or later while a
/// question that its session asked about the task waits, for at most 7 days, and
/// for two hours after the answer. Not once the token that asked is signed out.
/// Worked out where it is read, so nothing has to end it.
macro_rules! until {
    () => {
        "GREATEST(expires_at, (SELECT max(CASE WHEN q.answer_id IS NULL \
           THEN q.asked_at + interval '7 days' ELSE q.answered_at + interval '2 hours' END) \
         FROM channel_questions q WHERE q.claim_id = task_claims.id AND q.ended_at IS NULL \
           AND (EXISTS (SELECT 1 FROM sessions s WHERE s.id = q.sign_in_id) \
             OR EXISTS (SELECT 1 FROM users a WHERE a.id = q.sign_in_id AND a.is_agent))))"
    };
}
pub(super) const UNTIL: &str = until!();

/// `end_reason` also says why a claim counts as over that no one could end yet,
/// because someone else had it locked (`end_project_claims`, `member_left`).
pub(super) const COLUMNS: &str = concat!(
    "id, task_id, project_id, holder_id, holder_name, client, session, \
     expires_at AS reported_until, ",
    until!(),
    " AS expires_at, ended_at, seen_change, CASE WHEN ended_at IS NOT NULL THEN end_reason \
       WHEN EXISTS (SELECT 1 FROM projects p WHERE p.id = task_claims.project_id \
         AND p.archived_at IS NOT NULL) THEN 'archived' \
       WHEN client <> '' AND NOT EXISTS (SELECT 1 FROM memberships m \
         WHERE m.account_id = task_claims.account_id AND m.user_id = task_claims.holder_id) \
         THEN 'left' END AS end_reason"
);

/// The claim that `who` holds on `task`, whose lock the caller has.
pub(super) async fn held(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    task: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    let claim: Option<Claim> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM task_claims WHERE account_id = $1 AND task_id = $2 \
         AND ended_at IS NULL"
    ))
    .bind(account)
    .bind(task)
    .fetch_optional(conn)
    .await?;
    let claim = claim.filter(|claim| claim.of(who) && claim.over().is_none());
    Ok(claim.map(|claim| claim.id))
}

/// Who has a task now.
pub(super) struct Holder {
    pub(super) claim: Uuid,
    pub(super) name: String,
    pub(super) until: NaiveDateTime,
}

/// The holder of `task`, whose claim is locked, also one that is over.
pub(super) async fn holder_of(
    conn: &mut PgConnection,
    task: Uuid,
) -> Result<Option<Holder>, sqlx::Error> {
    let claim = open_claim(conn, task).await?;
    let claim = claim.filter(|claim| claim.over().is_none());
    Ok(claim.map(|claim| Holder {
        claim: claim.id,
        name: claim.holder(),
        until: claim.expires_at,
    }))
}

/// The claim on `task` that nobody ended yet, locked.
async fn open_claim(conn: &mut PgConnection, task: Uuid) -> Result<Option<Claim>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM task_claims WHERE task_id = $1 AND ended_at IS NULL FOR UPDATE"
    ))
    .bind(task)
    .fetch_optional(conn)
    .await
}

impl Claim {
    fn of(&self, who: &Who) -> bool {
        self.holder_id == who.user && self.client == who.client && self.session == who.session
    }

    /// Why the claim is over, if it is.
    fn over(&self) -> Option<&'static str> {
        let reason = match (&self.ended_at, self.end_reason.as_deref()) {
            (None, None) if self.expires_at > time::now() => return None,
            (None, None) | (_, Some("expired")) => "it had no report for two hours",
            (_, Some("closed")) => "someone closed the task",
            (_, Some("moved")) => "someone moved the task",
            (_, Some("assigned")) => "someone gave the task to somebody else",
            (_, Some("taken_back")) => "a member took the task back",
            (_, Some("project")) => "the task left the project",
            (_, Some("archived")) => "the project was archived",
            (_, Some("left")) => "its member left the workspace",
            (_, Some("deleted")) => "the task was deleted",
            (_, Some("finished")) => "you finished the task",
            (_, Some("given_back")) => "you gave the task back",
            _ => "it ended",
        };
        Some(reason)
    }

    fn holder(&self) -> String {
        if self.client.is_empty() {
            return self.holder_name.clone();
        }
        let mut name = format!("{}, signed in for {}", self.client, self.holder_name);
        if !self.session.is_empty() {
            let _ = write!(name, " (session {})", self.session);
        }
        name
    }

    fn json(&self, zone: Tz) -> Value {
        json!({
            "claim": self.id,
            "task_id": self.task_id,
            "until": time::json(self.expires_at, zone),
        })
    }
}

fn over(why: &str) -> ApiError {
    refused(format!(
        "Nothing was changed. This claim is over: {why}. Read the channel before you go on."
    ))
}

/// Refuses while a task that `task` waits for is open. Its title is only for a
/// token that reads tasks.
async fn refuse_blocked(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    task: &Stored,
) -> Result<(), ApiError> {
    let open = tasks::open_blockers(conn, account, &task.f.blocked_by).await?;
    if open.is_empty() {
        return Ok(());
    }
    let names = if who.reads_tasks {
        open.join(", ")
    } else {
        "another task".to_string()
    };
    Err(refused(format!(
        "Nothing was changed. This task waits for {names}. Finish that first."
    )))
}

/// Gives `task` to `who`, after `lock`, and moves it to Doing. The same
/// session asking again gets the claim it has, for two hours more. `sign_in` is
/// the token's session.
pub(crate) async fn claim(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    who: &Who,
    sign_in: &Session,
    task: &str,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    // Two claims at the same moment follow each other here.
    let before = tasks::find_for_update(conn, ws, task).await?;
    let channel = open(conn, account, &key(before.f.project_id), true).await?;
    let held = open_claim(conn, before.id).await?;
    let until = time::now() + LASTS;
    let mut lapsed = false;
    if let Some(held) = held {
        if held.over().is_some() {
            lapsed = true;
            sqlx::query(
                "UPDATE task_claims SET ended_at = $2, end_reason = 'expired' WHERE id = $1",
            )
            .bind(held.id)
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
        } else if held.of(who) {
            let mut answer = extend(conn, held.id, ws.zone).await?;
            answer["already_yours"] = json!(true);
            with_brief(conn, &mut answer, held.id).await?;
            return Ok(answer);
        } else {
            return Err(refused(format!(
                "Nothing was changed. {} has this task until {}. Take another one, or write to \
                 them in the channel.",
                held.holder(),
                time::json(held.expires_at, ws.zone)
            )));
        }
    }
    let brief = briefs::for_claim(conn, account, who, sign_in, before.id).await?;
    let given = brief.is_some() || who.kind == "agent" && before.f.assignee_id == Some(who.user);
    if brief.is_none() {
        briefs::refuse_given_back(conn, account, who, before.id).await?;
        briefs::refuse_taken_back(conn, account, who, before.id).await?;
        if before.f.assignee_id.is_some_and(|id| id != who.user) {
            briefs::refuse_reassigned(conn, account, who, before.id).await?;
        }
    }
    let next = before.f.board_column == Some(NEXT);
    if before.closed() || !(next || given || lapsed) {
        return Err(refused(NOT_NEXT));
    }
    refuse_blocked(conn, account, who, &before).await?;
    // The changes up to here are not news to the agent, and its own never are.
    let seen: Option<i64> =
        sqlx::query_scalar("SELECT max(id) FROM changes WHERE account_id = $1 AND record_id = $2")
            .bind(account)
            .bind(before.id)
            .fetch_one(&mut *conn)
            .await?;
    to_column(conn, changes, ws, &before, DOING).await?;
    let made: Claim = sqlx::query_as(&format!(
        "INSERT INTO task_claims (account_id, project_id, task_id, holder_id, holder_name, \
         client, session, created_at, expires_at, seen_change) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING {COLUMNS}"
    ))
    .bind(account)
    .bind(channel.project)
    .bind(before.id)
    .bind(who.user)
    .bind(&who.name)
    .bind(&who.client)
    .bind(&who.session)
    .bind(time::now())
    .bind(until)
    .bind(seen.unwrap_or(0))
    .fetch_one(&mut *conn)
    .await?;
    briefs::taken(conn, before.id, brief, made.id).await?;
    place(conn, &channel, who).await?;
    // Open apps show who has the task.
    tell(conn, account, channel.project).await?;
    let mut answer = made.json(ws.zone);
    with_brief(conn, &mut answer, made.id).await?;
    Ok(answer)
}

/// Adds what the task was given with, if it was.
async fn with_brief(
    conn: &mut PgConnection,
    answer: &mut Value,
    claim: Uuid,
) -> Result<(), sqlx::Error> {
    let brief = briefs::of_claim(conn, claim).await?;
    if !brief.is_null() {
        answer["brief"] = brief;
    }
    Ok(())
}

/// Adds the fields of `more` to `answer`.
fn with(answer: &mut Value, more: Option<Value>) {
    for (name, value) in more.iter().filter_map(Value::as_object).flatten() {
        answer[name] = value.clone();
    }
}

async fn to_column(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
    column: i64,
) -> Result<(), ApiError> {
    if before.f.board_column == Some(column) {
        return Ok(());
    }
    let mut task = before.clone();
    task.f.board_column = Some(column);
    tasks::save(conn, changes, ws, before, task, None).await?;
    Ok(())
}

async fn extend(conn: &mut PgConnection, id: Uuid, zone: Tz) -> Result<Value, ApiError> {
    let claim: Claim = sqlx::query_as(&format!(
        "UPDATE task_claims SET expires_at = $2 WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(time::now() + LASTS)
    .fetch_one(conn)
    .await?;
    Ok(claim.json(zone))
}

/// What a holder does with its claim.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Step {
    Report,
    Finish,
    GiveBack,
}

/// The claim `id` when it is `who`'s, also one that is over.
async fn own(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    id: Uuid,
    lock: &str,
) -> Result<Claim, ApiError> {
    let found: Option<Claim> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM task_claims WHERE account_id = $1 AND id = $2 {lock}"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    found
        .filter(|claim| claim.of(who))
        .ok_or_else(|| refused(NO_CLAIM))
}

/// Reports on, finishes or gives back the task of claim `id`, after `lock`,
/// and posts `text`, if any, in the task's thread. A claim that is over
/// changes nothing, unless the same step ended it: then the answer was lost.
/// The step goes through when the text can't be posted, also while the channel
/// is off.
pub(crate) async fn step(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    who: &Who,
    id: Uuid,
    step: Step,
    text: Option<Draft>,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let claim = own(conn, account, who, id, "").await?;
    let ends = match step {
        Step::Report => None,
        Step::Finish => Some("finished"),
        Step::GiveBack => Some("given_back"),
    };
    let done =
        |claim: &Claim| json!({ "claim": claim.id, "task_id": claim.task_id, "ended": ends });
    if let Some(why) = claim.over() {
        if ends.is_some() && claim.end_reason.as_deref() == ends {
            let mut answer = done(&claim);
            with(&mut answer, checks::finished(conn, claim.id).await?);
            return Ok(answer);
        }
        return Err(over(why));
    }
    let task = claim.task_id.to_string();
    tasks::lock_for_move(conn, ws, &task, None, step == Step::Finish).await?;
    let before = match tasks::find_for_update(conn, ws, &task).await {
        Err(error) if error.status() == axum::http::StatusCode::NOT_FOUND => {
            return Err(over("the task was deleted"));
        }
        found => found?,
    };
    // Held, so that archiving the project waits.
    let project = project_of(conn, account, &key(claim.project_id)).await;
    // A member may have ended it while this waited.
    let claim = own(conn, account, who, id, "FOR UPDATE").await?;
    if let Some(why) = claim.over() {
        return Err(over(why));
    }
    project?;
    let mut answer = match ends {
        None => {
            tell(conn, account, claim.project_id).await?;
            extend(conn, id, ws.zone).await?
        }
        Some(reason) => {
            let mut checked = None;
            if step == Step::Finish {
                refuse_blocked(conn, account, who, &before).await?;
                checked = checks::finish(conn, ws, who, id, &before).await?;
            }
            sqlx::query(
                "UPDATE task_claims SET ended_at = $2, end_reason = $3, told = true WHERE id = $1",
            )
            .bind(id)
            .bind(time::now())
            .bind(reason)
            .execute(&mut *conn)
            .await?;
            if checked.is_none() {
                briefs::claim_ended(conn, id, reason).await?;
            }
            if checked.is_some() {
                // The member closes it.
            } else if step == Step::Finish {
                tasks::complete_task(conn, changes, ws, &before).await?;
            } else {
                to_column(conn, changes, ws, &before, NEXT).await?;
            }
            let mut answer = done(&claim);
            with(&mut answer, checked);
            answer
        }
    };
    // Before the message, which locks one place alone.
    used(conn, account, who).await?;
    if let Some(mut draft) = text {
        draft.thread = Some(before.id);
        match say(conn, ws, who, claim.project_id, draft).await {
            Ok(message) => answer["message_id"] = message["id"].clone(),
            Err(error) if error.status().is_client_error() => {
                answer["text_not_posted"] = error.body()["error"].clone();
            }
            Err(error) => return Err(error),
        }
    }
    if ends.is_some() {
        questions::claim_ended(conn, account, who, id).await?;
    }
    Ok(answer)
}

/// Posts `plan` for the task of claim `id`, after `lock`, and keeps the claim as a
/// report does. The agent goes on: only the step that its member has to approve
/// waits. `sign_in` is the token's session.
pub(crate) async fn plan(
    conn: &mut PgConnection,
    ws: &Ws,
    who: &Who,
    sign_in: Uuid,
    id: Uuid,
    plan: questions::Plan,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let claim = own(conn, account, who, id, "").await?;
    if let Some(why) = claim.over() {
        return Err(over(why));
    }
    let task = questions::task_now(conn, account, claim.task_id).await?;
    let task = task.ok_or_else(|| over("the task was deleted"))?;
    let channel = open(conn, account, &key(claim.project_id), true).await?;
    // A member may have ended it while this waited.
    let claim = own(conn, account, who, id, "FOR UPDATE").await?;
    if let Some(why) = claim.over() {
        return Err(over(why));
    }
    let about = (id, claim.task_id);
    let zone = ws.zone;
    let answer = questions::plan(
        conn, account, &channel, who, sign_in, about, task, plan, zone,
    )
    .await?;
    extend(conn, id, zone).await?;
    Ok(answer)
}

/// Posts `draft` in the channel of `project`. A refusal leaves nothing behind.
pub(super) async fn say(
    conn: &mut PgConnection,
    ws: &Ws,
    who: &Who,
    project: Option<Uuid>,
    draft: Draft,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let mut tx = conn.begin().await?;
    let posted = match open(&mut tx, account, &key(project), true).await {
        Ok(channel) => post(&mut tx, account, &channel, who, draft, ws.zone).await,
        Err(error) => Err(error),
    };
    match posted {
        Ok((message, _)) => {
            tx.commit().await?;
            Ok(message)
        }
        Err(error) => {
            tx.rollback().await?;
            Err(error)
        }
    }
}

/// What [`told`] notes about a claim, so that the agent hears it once.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Told {
    Over { claim: Uuid, reason: Option<String> },
    Changed { claim: Uuid, change: i64 },
}

/// What [`changed`] finds, which counts as told from now on.
pub(crate) async fn news(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    again: Option<NaiveDateTime>,
) -> Result<Vec<Value>, sqlx::Error> {
    let (news, marks) = changed(conn, account, who, again).await?;
    told(conn, &marks).await?;
    Ok(news)
}

/// Notes that the agent knows `marks`. A claim that someone is changing is
/// passed over, and told again.
pub(super) async fn told(conn: &mut PgConnection, marks: &[Told]) -> Result<(), sqlx::Error> {
    for mark in marks {
        match mark {
            // One that only ran out stays open, so that the task can be taken.
            Told::Over { claim, reason } => {
                sqlx::query(
                    "UPDATE task_claims SET told = true, end_reason = COALESCE(end_reason, $2), \
                     ended_at = CASE WHEN $2 = 'archived' THEN COALESCE(ended_at, $3) \
                       ELSE ended_at END \
                     WHERE id = (SELECT id FROM task_claims WHERE id = $1 FOR UPDATE SKIP LOCKED)",
                )
                .bind(claim)
                .bind(reason)
                .bind(time::now())
                .execute(&mut *conn)
                .await?;
            }
            Told::Changed { claim, change } => {
                sqlx::query(
                    "UPDATE task_claims SET seen_change = GREATEST(seen_change, $2) \
                     WHERE id = (SELECT id FROM task_claims WHERE id = $1 FOR UPDATE SKIP LOCKED)",
                )
                .bind(claim)
                .bind(change)
                .execute(&mut *conn)
                .await?;
            }
        }
    }
    Ok(())
}

/// What happened to the tasks of `who` since it was last told: a claim that
/// ended, or fields that someone else changed. Each is told once, but a claim
/// that ended after `again` is told in any case. A claim that someone is
/// changing is left for the next look, because waiting for it here could make
/// their change fail.
pub(super) async fn changed(
    conn: &mut PgConnection,
    account: Uuid,
    who: &Who,
    again: Option<NaiveDateTime>,
) -> Result<(Vec<Value>, Vec<Told>), sqlx::Error> {
    let claims: Vec<Claim> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM task_claims WHERE account_id = $1 AND holder_id = $2 \
         AND client = $3 AND session = $4 \
         AND (NOT told OR COALESCE(ended_at, {UNTIL}) > $5) \
         ORDER BY id FOR UPDATE SKIP LOCKED"
    ))
    .bind(account)
    .bind(who.user)
    .bind(&who.client)
    .bind(&who.session)
    .bind(again)
    .fetch_all(&mut *conn)
    .await?;
    let (mut news, mut marks) = (Vec::new(), Vec::new());
    for claim in claims {
        if let Some(why) = claim.over() {
            news.push(json!({
                "claim": claim.id, "task_id": claim.task_id, "ended": true, "why": why,
            }));
            marks.push(Told::Over {
                claim: claim.id,
                reason: claim.end_reason,
            });
            continue;
        }
        let (last, fields): (Option<i64>, Option<Vec<String>>) = sqlx::query_as(
            "SELECT max(c.id), array_agg(DISTINCT f::text) FROM changes c, unnest(c.fields) f \
             WHERE c.account_id = $1 AND c.record_id = $2 AND c.id > $3 AND c.record_type = 'Task' \
             AND ((c.caller = $4 OR c.origin = 'mcp' AND c.client = $4) \
             AND c.writer_identity_id = \
               (SELECT identity_id FROM users WHERE id = $5) \
             OR $4 = '' AND c.origin = 'agent') IS NOT TRUE",
        )
        .bind(account)
        .bind(claim.task_id)
        .bind(claim.seen_change)
        .bind(&who.client)
        .bind(who.user)
        .fetch_one(&mut *conn)
        .await?;
        if let (Some(change), Some(fields)) = (last, fields) {
            marks.push(Told::Changed {
                claim: claim.id,
                change,
            });
            news.push(json!({
                "claim": claim.id, "task_id": claim.task_id, "ended": false, "changed": fields,
            }));
        }
    }
    Ok((news, marks))
}

/// `GET /channels/claims`: the tasks that agents have, in every project, also
/// where the claim ran out and nobody took the task since. `reported_at` is
/// when the claim was last made longer, and `report` the agent's last message
/// in the task's thread, where the channel is on. With `all` also the tasks that
/// were given and that nobody works on, with their `state` and `checker`, each in
/// place of a claim that ran out.
pub(super) async fn index(
    ctx: ChannelsCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    app_only(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    refuse_encrypted(&mut conn, ctx.account.id).await?;
    let claims: Vec<Claim> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM task_claims WHERE account_id = $1 AND ended_at IS NULL \
         ORDER BY created_at, id"
    ))
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let reports: Vec<(Uuid, String)> = sqlx::query_as(&format!(
        "SELECT t.id, m.report FROM task_claims t \
         JOIN channels c ON c.account_id = t.account_id \
           AND c.project_id IS NOT DISTINCT FROM t.project_id AND {} \
         CROSS JOIN LATERAL (SELECT COALESCE(q.question, m.body) AS report \
           FROM channel_messages m LEFT JOIN channel_questions q ON q.message_id = m.id \
           WHERE m.channel_id = c.id \
           AND m.thread_id = t.task_id AND m.created_at >= t.created_at \
           AND (m.author_id, m.client, m.session) = (t.holder_id, t.client, t.session) \
           ORDER BY m.number DESC LIMIT 1) m \
         WHERE t.account_id = $1 AND t.ended_at IS NULL",
        shown()
    ))
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let given = if params.get("all").and_then(params::boolean) == Some(true) {
        briefs::resting(&mut conn, ctx.account.id).await?
    } else {
        Vec::new()
    };
    let mut claims = claims
        .iter()
        // Those that no one could end yet are over all the same.
        .filter(|claim| claim.end_reason.is_none())
        .filter(|claim| !given.iter().any(|(task, _)| *task == claim.task_id))
        .map(|claim| {
            let app = !claim.client.is_empty();
            let report = reports.iter().find(|(id, _)| *id == claim.id);
            json!({
                "task_id": claim.task_id,
                "agent": if app { &claim.client } else { &claim.holder_name },
                "member": app.then_some(&claim.holder_name),
                "user_id": claim.holder_id,
                "session": claim.session,
                "report": report.map(|(_, text)| text),
                "reported_at": time::json(claim.reported_until - LASTS, ctx.zone),
                "until": time::json(claim.expires_at, ctx.zone),
            })
        })
        .collect::<Vec<_>>();
    claims.extend(given.into_iter().map(|(_, given)| given));
    Ok(Json(json!(claims)))
}
