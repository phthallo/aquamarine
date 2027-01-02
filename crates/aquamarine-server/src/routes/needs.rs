//! `GET /needs`: what waits for the member, newest first: each AI run's or
//! workflow's proposed changes as one set, as those of an outside client over
//! its limit, each message to a person in another service, the questions the
//! AI asked that nobody has answered or dismissed, the sheets with a part that
//! is still open, those that the member's
//! outside agents asked in a channel and that wait, their plans with a step to
//! approve and their finished work, one item for each channel, what those agents ask
//! more access for, one for each agent and one for each deletion, the workflows
//! paused after 3 failures, the workflows the member's AI limits stopped, the cards
//! that the app asks by itself (`moment`, [`asks`]), the workflows a
//! journal entry asked for that wait for the member's Run, and the browser
//! tasks that wait for an answer, which only their Task tab takes. An item has
//! the `project` it belongs to, `{id, name}`, if any ([`projects`]). The first
//! page also has `left_off`, what AI runs chose not to propose, which waits
//! for nothing and is not counted, and `snoozed`, the cards put off.
//! `PUT /needs/snoozes/:key` puts a card off until the next day in the
//! workspace's timezone, and `DELETE` takes that back. A card put off is in
//! no list and no count, here and in `/stuck_tasks` and `/follow_ups`.
//! Suggestions an extension or this device makes (Today's tray, People
//! proposals, the journal sweep) live on the device and are counted there.
mod projects;

use std::collections::HashMap;

use aquamarine_core::note_write::journal::has_entry;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

use super::activity::limit_of;
use super::agent_access;
use super::ai::change_titles::{self, Change};
use super::ai::moved_dates::SHOWN;
use super::ai::reviewer::HELD_SQL;
use super::ai::{actions, browser, catalog, left_off, line_changes, member_questions, sheet};
use super::channels::{checks, questions};
use super::{asks, live, workflow_notices, workflows};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct NeedsController;

impl Controller for NeedsController {
    const PATH: &'static str = "needs";
    // Proposals are the member's own AI's, which `/ai/actions` answers
    // only to a full session.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/needs", get(index))
        .route("/needs/snoozes/{key}", put(snooze).delete(wake))
}

/// The changes a set lists; the rest are counted.
const ITEMS: i64 = 50;
/// A question, or a workflow an entry asked for, left this long is no longer
/// waiting.
pub(super) const QUESTION_DAYS: i32 = 7;

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    after: Option<String>,
    limit: Option<Value>,
}

/// Whether the member has not put a card off past `today`: the card of `kind`
/// whose id is the column `id`. The statement binds the account and the member
/// as `$1` and `$2`.
pub(super) fn awake_sql(kind: &str, id: &str, today: NaiveDate) -> String {
    format!(
        "NOT EXISTS (SELECT 1 FROM need_snoozes z WHERE z.account_id = $1 AND z.user_id = $2 \
         AND z.key = '{kind}:' || {id} AND z.back_on > '{today}'::date)"
    )
}

/// The member's proposed changes to the workspace still waiting, by
/// `ai_actions` row `a`: those a workflow's notification counts, without the
/// ones only the workflow's own page shows, which wait for the member to stop
/// editing, and those to another service ([`cards_sql`] has these too).
pub(super) fn waiting_sql() -> String {
    format!(
        "a.account_id = $1 AND a.user_id = $2 AND a.agent_pending IS NULL \
         AND a.remote_mcp_server_id IS NULL AND a.tool NOT LIKE '%\\_\\_%' AND {}",
        workflow_notices::waits_sql()
    )
}

/// Whether the change `a` to another service is a message to a person.
fn reply_sql() -> String {
    format!(
        "(a.remote_mcp_server_id IS NOT NULL AND split_part(a.tool, '__', 2) IN ({}))",
        catalog::send_tools_sql()
    )
}

/// The set of another run that the Reviewer shows the change `a` in.
const MERGED_INTO: &str = "(SELECT h.merged_into FROM review_holds h \
     WHERE h.ai_run_id = a.ai_run_id AND h.held AND h.kind = 'merged')";

/// The proposed changes that have a card in Needs you, by `ai_actions` row
/// `a`: [`waiting_sql`] and those to another service, by the rules of
/// `proposalSets` in clients/app/src/needs.ts. These also ask when their
/// workflow is on Suggest, as no note shows them. A reply goes with its task,
/// and the Reviewer holds none back.
pub(super) fn cards_sql() -> String {
    format!(
        "(({}) OR (a.account_id = $1 AND a.user_id = $2 AND a.status = 'proposed' AND {SHOWN} \
         AND (a.remote_mcp_server_id IS NOT NULL OR a.tool LIKE '%\\_\\_%') \
         AND (a.ai_run_id IS NOT NULL OR a.suggested) \
         AND CASE WHEN {} THEN (SELECT bool_and(t.status IN ('done', 'wont_do')) FROM tasks t \
             WHERE t.reply_action_id = a.id AND COALESCE(t.assignee_id, a.user_id) = a.user_id) IS NOT TRUE \
           ELSE NOT {HELD_SQL} OR {MERGED_INTO} IS NOT NULL END))",
        waiting_sql(),
        reply_sql()
    )
}

/// The card that the change `a` is on, as `cardKey.changes` in
/// clients/app/src/needs.ts: a message to a person has its own.
pub(super) fn card_sql() -> String {
    format!(
        "CASE WHEN {} THEN a.id ELSE COALESCE({MERGED_INTO}, a.ai_run_id, a.burst_id, a.id) END",
        reply_sql()
    )
}

/// The AI's questions to the member nobody answered or dismissed, by
/// `ai_runs` row `r`. `answered_by` names the run of another conversation
/// whose message answered it (`ai/settled.rs`). An answer whose run failed was
/// not read, a reply that names another run (`context.answers`) answers
/// that one, and a question about a thing of a sheet answers none.
pub(super) fn question_sql() -> String {
    format!(
        "r.account_id = $1 AND r.user_id = $2 AND r.status = 'done' \
         AND r.question IS NOT NULL AND r.question <> 'null'::jsonb AND NOT r.context ? 'replay' \
         AND NOT r.question ?| array['dismissed', 'off', 'answered_by'] \
         AND r.created_at > now() - interval '{QUESTION_DAYS} days' \
         AND NOT EXISTS (SELECT 1 FROM ai_runs later WHERE later.conversation_id = r.conversation_id \
           AND later.created_at > r.created_at AND later.status <> 'failed' \
           AND COALESCE(later.context ->> 'answers', r.id::text) = r.id::text \
           AND NOT later.context ? '{}')",
        sheet::THING
    )
}

/// A run with a sheet to fill, by `ai_runs` row `r`. Its question comes first.
fn sheet_sql(today: NaiveDate) -> String {
    format!("{} AND NOT ({})", sheet::waits_sql(today), question_sql())
}

/// A workflow its failures paused waits for Resume, by `workflows` row `w`.
const PAUSED_SQL: &str = "w.account_id = $1 AND w.user_id = $2 AND NOT w.enabled \
     AND w.proposed_by IS NULL AND w.failures >= 3";

/// The newest run of workflow `w`, joined as `last`, that is not a replay.
const LAST_RUN: &str = "LEFT JOIN LATERAL (SELECT created_at, status, error FROM ai_runs \
     WHERE workflow_id = w.id AND NOT context ? 'replay' \
     ORDER BY created_at DESC, id DESC LIMIT 1) last ON true";

/// The agent that owns workflow `w`, as `{id, name}`; NULL for a plain
/// workflow, whose item then has no `agent`.
const AGENT: &str = "(SELECT jsonb_build_object('id', ag.id, 'name', ag.name) FROM users ag \
     WHERE ag.id = w.agent_id AND ag.is_agent)";

/// A workflow on whose newest run the member's monthly token limit or
/// daily run limit stopped, by `workflows` row `w` and its [`LAST_RUN`].
/// Those limits pause nothing, so it says so here until a run goes ahead.
fn capped_sql() -> String {
    let quoted = |text: &str| format!("'{}'", text.replace('\'', "''"));
    format!(
        "w.account_id = $1 AND w.user_id = $2 AND w.enabled AND w.proposed_by IS NULL \
         AND last.status = 'failed' AND last.error IN ({}, {})",
        quoted(workflows::TOKEN_CAP),
        quoted(workflows::RUN_CAP)
    )
}

/// A browser task that shows a question in its Task tab, by `browser_tasks`
/// row `t` and its run `r`.
const BROWSER_SQL: &str = "r.account_id = $1 AND r.user_id = $2 AND t.phase = 'active' \
     AND jsonb_array_length(t.state -> 'waiting') > 0";

/// A workflow that a journal entry asked for and that waits for Run, by
/// `journal_entries` row `e`.
fn to_start_sql() -> String {
    format!(
        "e.account_id = $1 AND e.user_id = $2 AND e.workflow_id IS NOT NULL \
         AND e.created_at > now() AT TIME ZONE 'UTC' - interval '{QUESTION_DAYS} days'"
    )
}

/// How many sets, questions, paused, capped and asked for workflows and
/// browser tasks wait for member `user`: the count `/needs` answers.
pub(crate) async fn count(
    conn: &mut sqlx::PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<i64, sqlx::Error> {
    let today = time::today(zone);
    let awake = |kind, id: &str| awake_sql(kind, id, today);
    let card = format!("({})", card_sql());
    let access = agent_access::CARD;
    sqlx::query_scalar(&format!(
        "SELECT (SELECT count(DISTINCT {card}) FROM ai_actions a WHERE {} AND {}) \
         + (SELECT count(*) FROM ai_runs r WHERE {} AND {}) \
         + (SELECT count(*) FROM ai_runs r WHERE {} AND {}) \
         + (SELECT count(*) FROM asks k WHERE {} AND {}) \
         + (SELECT count(*) FROM {} AND {}) \
         + (SELECT count(DISTINCT m.channel_id) FROM {} AND {}) \
         + (SELECT count(DISTINCT b.channel_id) FROM {} AND {}) \
         + (SELECT count(DISTINCT {access}) FROM {} AND {}) \
         + (SELECT count(*) FROM workflows w WHERE {PAUSED_SQL}) \
         + (SELECT count(*) FROM workflows w {LAST_RUN} WHERE {}) \
         + (SELECT count(*) FROM journal_entries e WHERE {} AND {}) \
         + (SELECT count(*) FROM browser_tasks t JOIN ai_runs r ON r.id = t.run_id \
            WHERE {BROWSER_SQL} AND {})",
        cards_sql(),
        awake("changes", &card),
        question_sql(),
        awake("question", "r.id"),
        sheet_sql(today),
        awake("sheet", "r.id"),
        asks::waiting_sql(today),
        awake("question", "k.id"),
        questions::needs_sql(),
        awake("question", "q.message_id"),
        questions::plans_sql(),
        awake("plans", "m.channel_id"),
        checks::needs_sql(),
        awake("check", "b.channel_id"),
        agent_access::needs_sql(),
        awake("access", access),
        capped_sql(),
        to_start_sql(),
        awake("start", "e.id"),
        awake("browser", "r.id")
    ))
    .bind(account)
    .bind(user)
    .fetch_one(conn)
    .await
}

/// Deletes the member's rows of cards that are back, decided or deleted. A
/// suggestion of the member's device (`ask`) stays until it is back, as the
/// server does not know it.
async fn tidy(
    conn: &mut sqlx::PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "DELETE FROM need_snoozes z WHERE z.account_id = $1 AND z.user_id = $2 AND (z.back_on <= $3 \
         OR NOT CASE split_part(z.key, ':', 1) \
           WHEN 'changes' THEN EXISTS (SELECT 1 FROM ai_actions a \
             LEFT JOIN review_holds h ON h.ai_run_id = a.ai_run_id \
             WHERE a.account_id = $1 AND a.user_id = $2 AND a.status = 'proposed' \
             AND split_part(z.key, ':', 2) IN (a.ai_run_id::text, a.burst_id::text, a.id::text, h.merged_into::text)) \
           WHEN 'question' THEN EXISTS (SELECT 1 FROM ai_runs r \
             WHERE r.id::text = split_part(z.key, ':', 2) AND {}) \
             OR EXISTS (SELECT 1 FROM asks k WHERE k.account_id = $1 AND k.user_id = $2 \
               AND k.outcome IS NULL AND k.id::text = split_part(z.key, ':', 2)) \
             OR EXISTS (SELECT 1 FROM channel_questions q WHERE q.account_id = $1 AND q.for_id = $2 \
               AND q.answer_id IS NULL AND q.ended_at IS NULL \
               AND q.message_id::text = split_part(z.key, ':', 2)) \
           WHEN 'sheet' THEN EXISTS (SELECT 1 FROM ai_runs r \
             WHERE r.id::text = split_part(z.key, ':', 2) AND {}) \
           WHEN 'plans' THEN EXISTS (SELECT 1 FROM {} \
             AND m.channel_id::text = split_part(z.key, ':', 2)) \
           WHEN 'check' THEN EXISTS (SELECT 1 FROM {} \
             AND b.channel_id::text = split_part(z.key, ':', 2)) \
           WHEN 'access' THEN EXISTS (SELECT 1 FROM {} \
             AND ({})::text = split_part(z.key, ':', 2)) \
           WHEN 'start' THEN EXISTS (SELECT 1 FROM journal_entries e \
             WHERE e.id::text = split_part(z.key, ':', 2) AND {}) \
           WHEN 'browser' THEN EXISTS (SELECT 1 FROM browser_tasks t JOIN ai_runs r ON r.id = t.run_id \
             WHERE r.id::text = split_part(z.key, ':', 2) AND {BROWSER_SQL}) \
           WHEN 'stuck' THEN EXISTS (SELECT 1 FROM stuck_tasks s JOIN tasks t ON t.id = s.task_id \
             WHERE s.account_id = $1 AND s.user_id = $2 AND s.kept_at IS NULL \
             AND t.completed_at IS NULL AND t.status <> 'wont_do' \
             AND s.task_id::text = split_part(z.key, ':', 2)) \
           WHEN 'follow_up' THEN EXISTS (SELECT 1 FROM follow_ups f JOIN tasks t ON t.id = f.task_id \
             WHERE f.account_id = $1 AND f.user_id = $2 AND f.sent_at IS NULL \
             AND t.paused_at IS NOT NULL AND t.completed_at IS NULL \
             AND f.id::text = split_part(z.key, ':', 2)) \
           ELSE true END)",
        question_sql(),
        sheet::waits_sql(time::today(zone)),
        questions::plans_sql(),
        checks::needs_sql(),
        agent_access::needs_sql(),
        agent_access::CARD,
        to_start_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(time::today(zone))
    .execute(conn)
    .await?;
    Ok(())
}

/// The cards the member put off, with the day each is back.
async fn snoozed(
    conn: &mut sqlx::PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Value>, sqlx::Error> {
    let rows: Vec<(String, NaiveDate)> = sqlx::query_as(
        "SELECT key, back_on FROM need_snoozes WHERE account_id = $1 AND user_id = $2 ORDER BY key",
    )
    .bind(account)
    .bind(user)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(key, back_on)| json!({ "key": key, "back_on": back_on.to_string() }))
        .collect())
}

/// Every list of cards carries a member's rows, and the server can't tell a
/// device's hashes from made-up ones.
const MAX_SNOOZES: i64 = 500;

/// Whether `key` names a card as [`awake_sql`] does, or is a device's hash.
fn is_key(key: &str) -> bool {
    match key.split_once(':') {
        Some((
            "changes" | "question" | "plans" | "check" | "start" | "browser" | "stuck"
            | "follow_up" | "access" | "sheet",
            id,
        )) => Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id),
        Some(("ask", hash)) => {
            hash.len() == 8 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        }
        _ => false,
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Snooze {
    back_on: Option<String>,
}

/// `back_on` is the day after the one the member pressed Tomorrow on, which a
/// device that was offline sends late: a day already here puts nothing off.
async fn snooze(
    ctx: Ctx<NeedsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    if !is_key(&key) {
        return Err(params::invalid(&["Key is not a card's".into()]));
    }
    let sent: Snooze = params.parse()?;
    let back_on = sent
        .back_on
        .and_then(|day| day.parse::<NaiveDate>().ok())
        .ok_or_else(|| params::invalid(&["Back on is not a date".into()]))?;
    let today = time::today(ctx.zone);
    if back_on > today {
        let kept = sqlx::query(
            "INSERT INTO need_snoozes (account_id, user_id, key, back_on) SELECT $1, $2, $3, $4 \
             WHERE (SELECT count(*) < $5 OR bool_or(key = $3) FROM need_snoozes WHERE account_id = $1 AND user_id = $2) \
             ON CONFLICT (account_id, user_id, key) DO UPDATE SET back_on = EXCLUDED.back_on",
        )
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(&key)
        .bind(back_on.min(today + TimeDelta::days(1)))
        .bind(MAX_SNOOZES)
        .execute(&state.pool)
        .await?;
        if kept.rows_affected() == 0 {
            return Err(params::invalid(&["Too many cards are put off".into()]));
        }
        tell(&state.pool, &ctx).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn wake(
    ctx: Ctx<NeedsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<StatusCode, ApiError> {
    if !is_key(&key) {
        return Err(params::invalid(&["Key is not a card's".into()]));
    }
    sqlx::query("DELETE FROM need_snoozes WHERE account_id = $1 AND user_id = $2 AND key = $3")
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(&key)
        .execute(&state.pool)
        .await?;
    tell(&state.pool, &ctx).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Has the member's other devices ask for what waits again.
async fn tell(pool: &sqlx::PgPool, ctx: &Ctx<NeedsController>) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_notify($1, $2)")
        .bind(live::CHANNEL)
        .bind(
            json!({ "kind": "needs", "account": ctx.account.id, "user": ctx.user.id }).to_string(),
        )
        .execute(pool)
        .await?;
    Ok(())
}

fn cursor(text: &str) -> Option<(NaiveDateTime, Uuid)> {
    let (micros, id) = text.split_once('_')?;
    let at = DateTime::from_timestamp_micros(micros.parse().ok()?)?.naive_utc();
    Some((at, Uuid::parse_str(id).ok()?))
}

async fn index(
    ctx: Ctx<NeedsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let sent: Sent = params.parse()?;
    let limit = limit_of(params.get("limit"))?;
    let after = match sent.after.as_deref().filter(|a| !a.is_empty()) {
        None => None,
        Some(text) => Some(cursor(text).ok_or_else(|| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "after is not a cursor this route gave",
            )
        })?),
    };
    let waiting = cards_sql();
    let card = format!("({})", card_sql());
    let question = question_sql();
    let paused = PAUSED_SQL;
    let capped = capped_sql();
    let to_start = to_start_sql();
    let mut conn = state.pool.acquire().await?;
    if after.is_none() {
        tidy(&mut conn, ctx.account.id, ctx.user.id, ctx.zone).await?;
    }
    let of_member = member_questions::waiting(&mut conn, ctx.account.id, ctx.user.id).await?;
    line_changes::drop_stale(&mut conn, ctx.account.id, ctx.user.id).await?;
    let count = count(&mut conn, ctx.account.id, ctx.user.id, ctx.zone).await?;
    let today = time::today(ctx.zone);
    let changes_awake = awake_sql("changes", &card, today);
    let question_awake = awake_sql("question", "r.id", today);
    let sheets = sheet_sql(today);
    let sheets_awake = awake_sql("sheet", "r.id", today);
    let moment = asks::waiting_sql(today);
    let moment_awake = awake_sql("question", "k.id", today);
    let asked = questions::needs_sql();
    let asked_awake = awake_sql("question", "q.message_id", today);
    let plans = questions::plans_sql();
    let plans_awake = awake_sql("plans", "m.channel_id", today);
    let finished = checks::needs_sql();
    let finished_awake = awake_sql("check", "b.channel_id", today);
    let access = agent_access::CARD;
    let wanted = agent_access::needs_sql();
    let wanted_awake = awake_sql("access", access, today);
    let start_awake = awake_sql("start", "e.id", today);
    let browser_awake = awake_sql("browser", "r.id", today);
    let rows = sqlx::query(&format!(
        "SELECT * FROM ( \
           SELECT 'changes' AS kind, {card} AS id, max(a.created_at) AS at, count(*) AS n, \
             (array_agg(a.id ORDER BY a.created_at, a.id))[1:{ITEMS}] AS action_ids, \
             max(w.name) AS workflow, NULL::jsonb AS question, NULL::uuid AS conversation_id, \
             NULL::jsonb AS agent \
           FROM ai_actions a \
           LEFT JOIN ai_runs r ON r.id = a.ai_run_id \
           LEFT JOIN workflows w ON w.id = r.workflow_id \
           WHERE {waiting} AND {changes_awake} GROUP BY {card} \
           UNION ALL \
           SELECT 'question', r.id, r.created_at, 1, NULL, w.name, \
             r.question || jsonb_build_object('capture', \
               COALESCE(r.context -> 'capture' = 'true'::jsonb, false)), r.conversation_id, NULL \
           FROM ai_runs r LEFT JOIN workflows w ON w.id = r.workflow_id WHERE {question} AND {question_awake} \
           UNION ALL \
           SELECT 'sheet', r.id, r.created_at, 1, NULL, NULL, \
             jsonb_path_query_first(r.blocks, '$[*] ? (@.type == \"sheet\")'), r.conversation_id, NULL \
           FROM ai_runs r WHERE {sheets} AND {sheets_awake} \
           UNION ALL \
           SELECT 'moment', k.id, k.created_at, 1, NULL, NULL, \
             k.card || jsonb_build_object('kind', k.kind, 'until', k.until), NULL, NULL \
           FROM asks k WHERE {moment} AND {moment_awake} \
           UNION ALL \
           SELECT 'channel_question', q.message_id, q.asked_at, 1, NULL, m.client, NULL, NULL, NULL \
           FROM {asked} AND {asked_awake} \
           UNION ALL \
           SELECT 'channel_plans', m.channel_id, min(q.asked_at), 1, NULL, NULL, NULL, NULL, NULL \
           FROM {plans} AND {plans_awake} GROUP BY m.channel_id \
           UNION ALL \
           SELECT 'channel_check', b.channel_id, min(b.changed_at), 1, NULL, NULL, NULL, NULL, NULL \
           FROM {finished} AND {finished_awake} GROUP BY b.channel_id \
           UNION ALL \
           SELECT 'access', {access}, min(a.asked_at), 1, NULL, NULL, NULL, NULL, NULL \
           FROM {wanted} AND {wanted_awake} GROUP BY {access} \
           UNION ALL \
           SELECT 'paused', w.id, COALESCE(last.created_at, w.updated_at), 1, NULL, w.name, \
             jsonb_build_object('error', last.error, 'failure', last.failure), NULL, {AGENT} \
           FROM workflows w LEFT JOIN LATERAL (SELECT created_at, error, failure FROM ai_runs \
             WHERE workflow_id = w.id AND status = 'failed' AND NOT context ? 'replay' \
             ORDER BY created_at DESC, id DESC LIMIT 1) last ON true WHERE {paused} \
           UNION ALL \
           SELECT 'capped', w.id, last.created_at, 1, NULL, w.name, \
             jsonb_build_object('error', last.error), NULL, {AGENT} \
           FROM workflows w {LAST_RUN} WHERE {capped} \
           UNION ALL \
           SELECT 'to_start', e.id, COALESCE(e.written_at, e.created_at), 1, NULL, w.name, \
             jsonb_build_object('workflow_id', w.id, 'page_id', p.id, 'body', p.body, \
               'anchor', e.anchor), NULL, NULL \
           FROM journal_entries e JOIN workflows w ON w.id = e.workflow_id \
           LEFT JOIN pages p ON p.id = e.page_id AND p.archived_at IS NULL \
             AND strpos(p.body, e.anchor) > 0 WHERE {to_start} AND {start_awake} \
           UNION ALL \
           SELECT 'browser', r.id, \
             to_timestamp((t.state #>> '{{waiting,0,at}}')::bigint / 1000.0) AT TIME ZONE 'UTC', \
             1, NULL, NULL, NULL, r.conversation_id, NULL \
           FROM browser_tasks t JOIN ai_runs r ON r.id = t.run_id WHERE {BROWSER_SQL} AND {browser_awake} \
         ) g WHERE ($3::timestamp IS NULL OR (g.at, g.id) < ($3, $4)) \
         ORDER BY g.at DESC, g.id DESC LIMIT $5"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(after.map(|a| a.0))
    .bind(after.map(|a| a.1))
    .bind(limit + 1)
    .fetch_all(&mut *conn)
    .await?;
    let more = rows.len() as i64 > limit;
    let mut asked = Vec::new();
    let (mut has_plans, mut has_finished, mut has_access) = (false, false, false);
    for row in &rows {
        match row.try_get::<&str, _>("kind")? {
            "channel_question" => asked.push(row.try_get("id")?),
            "channel_plans" => has_plans = true,
            "channel_check" => has_finished = true,
            "access" => has_access = true,
            _ => {}
        }
    }
    let (account, user) = (ctx.account.id, ctx.user.id);
    let mut asked = questions::among(&mut conn, account, user, &asked, ctx.zone).await?;
    let mut plans = match has_plans {
        true => questions::plans(&mut conn, account, user, ctx.zone).await?,
        false => HashMap::new(),
    };
    let mut finished = match has_finished {
        true => {
            // A token may not read all of these records.
            let key = ctx.session.app().then_some(&state.at_rest);
            checks::waiting(&mut conn, account, user, ctx.zone, key).await?
        }
        false => HashMap::new(),
    };
    let mut wanted = match has_access {
        true => agent_access::waiting(&mut conn, account, user, ctx.zone).await?,
        false => HashMap::new(),
    };
    let mut items = Vec::new();
    let mut last = None;
    for row in rows.iter().take(limit as usize) {
        let kind: String = row.try_get("kind")?;
        let id: Uuid = row.try_get("id")?;
        let at: NaiveDateTime = row.try_get("at")?;
        last = Some((at, id));
        let workflow: Option<String> = row.try_get("workflow")?;
        let mut item = json!({
            "kind": kind,
            "id": id.to_string(),
            "at": time::json(at, ctx.zone),
            "workflow_name": workflow,
        });
        if kind == "changes" {
            let ids: Vec<Uuid> = row
                .try_get::<Option<Vec<Uuid>>, _>("action_ids")?
                .unwrap_or_default();
            item["count"] = json!(row.try_get::<i64, _>("n")?);
            let actions = actions::json_of(&mut conn, ctx.user.id, &ids, ctx.zone).await?;
            // One change's words, for a widget, which can't run the app's.
            if let ([action], 1) = (actions.as_slice(), ids.len()) {
                let text = |key: &str| action[key].as_str();
                let change = Change {
                    tool: text("tool").unwrap_or_default(),
                    summary: text("summary").unwrap_or_default(),
                    arguments: &action["arguments"],
                    remote: action["remote"] == json!(true),
                    server: text("server"),
                    moves: action.get("moves"),
                };
                let preferences = &ctx.account.preferences;
                let title =
                    change_titles::title(&mut conn, ctx.account.id, preferences, &change, true);
                item["title"] = json!(title.await?);
                // Who a reply answers, as its task says it.
                if let Some(task) = action["reply"]["task_id"].as_str() {
                    let source: Option<Option<Value>> = sqlx::query_scalar(
                        "SELECT source FROM tasks WHERE id = $1::uuid AND account_id = $2",
                    )
                    .bind(task)
                    .bind(ctx.account.id)
                    .fetch_optional(&mut *conn)
                    .await?;
                    item["source"] = json!(source.flatten());
                }
            }
            item["actions"] = Value::Array(actions);
        } else if kind == "channel_question" {
            // `workflow_name` is the agent's, and `question` as for a run's.
            // One that ended since the rows were read is no item.
            let asked = asked.remove(&id).filter(|q| q["state"] == "waiting");
            let Some(asked) = asked else { continue };
            item["question"] = json!({ "text": asked["text"], "options": asked["choices"] });
            item["channel_question"] = asked;
        } else if kind == "channel_plans" || kind == "channel_check" {
            // `id` is the channel's row, which has a card of each kind.
            let (all, name) = match &*kind {
                "channel_plans" => (&mut plans, "plans"),
                _ => (&mut finished, "checks"),
            };
            let Some(all) = all.remove(&id) else { continue };
            item["channel"] = all[0]["channel"].clone();
            item[name] = Value::Array(all);
        } else if kind == "access" {
            // `id` is the token's, or for a deletion the request's.
            let Some(card) = wanted.remove(&id) else {
                continue;
            };
            item["access"] = card;
        } else if kind == "moment" {
            // `id` is the `asks` row's.
            item["card"] = json!(row.try_get::<Option<Value>, _>("question")?);
        } else if kind == "sheet" {
            // `id` is the run's that it stands under.
            let of_run: Value = row
                .try_get::<Option<Value>, _>("question")?
                .unwrap_or_default();
            item["title"] = of_run["title"].clone();
            item["questions"] = json!(sheet::questions(&of_run, today));
            item["project_id"] = of_run["project_id"].clone();
        } else if kind == "browser" {
            // `id` is the run's.
            item["browser"] = json!(browser::infos(&mut conn, &[id]).await?.remove(&id));
        } else if kind == "to_start" {
            // `id` is the entry's, which its run takes, and `at` when it was
            // written. `page_id` is null once its line has left the note.
            let asked: Value = row
                .try_get::<Option<Value>, _>("question")?
                .unwrap_or_default();
            item["workflow_id"] = asked["workflow_id"].clone();
            let text = |key: &str| asked[key].as_str().unwrap_or_default();
            item["page_id"] = match has_entry(text("body"), text("anchor")) {
                true => asked["page_id"].clone(),
                false => Value::Null,
            };
        } else if kind == "paused" || kind == "capped" {
            // `id` is the workflow's.
            let last: Value = row
                .try_get::<Option<Value>, _>("question")?
                .unwrap_or_default();
            item["error"] = last["error"].clone();
            if kind == "paused" {
                item["failure"] = last["failure"].clone();
            }
            if let Some(agent) = row.try_get::<Option<Value>, _>("agent")? {
                item["agent"] = agent;
            }
        } else {
            let asked: Value = row
                .try_get::<Option<Value>, _>("question")?
                .unwrap_or_default();
            item["question"] = json!({ "text": asked.get("text"), "options": asked.get("options"), "goal_id": asked.get("goal") });
            if let Some(about) = of_member.get(&id) {
                item["question"]["about"] = about.clone();
                item["question"]["unsaved"] = json!(asked.get("unsaved"));
            }
            // One the capture box's run asked, which that box answers.
            item["capture"] = json!(asked.get("capture"));
            item["conversation_id"] = json!(
                row.try_get::<Option<Uuid>, _>("conversation_id")?
                    .map(|c| c.to_string())
            );
        }
        items.push(item);
    }
    projects::add(&mut conn, ctx.account.id, ctx.user.id, &mut items).await?;
    let next = more
        .then(|| last.map(|(at, id)| format!("{}_{id}", at.and_utc().timestamp_micros())))
        .flatten();
    let mut page = json!({ "count": count, "items": items, "next": next });
    if after.is_none() {
        page["left_off"] =
            Value::Array(left_off::list(&mut conn, ctx.account.id, ctx.user.id, ctx.zone).await?);
        page["snoozed"] = Value::Array(snoozed(&mut conn, ctx.account.id, ctx.user.id).await?);
    }
    Ok(Json(page))
}
