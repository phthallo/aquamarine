//! `GET /working`: the member's AI work in progress, newest first: their
//! assistant runs and workflow runs still going, and sessions waiting a
//! minute for their next run, with the last few runs that ended.
//! `POST /working/:id/stop` stops one.
//!
//! A row names its record only by kind and id, and its steps by the
//! summaries of the changes the run has made, which hold no sealed text. A
//! browser task's row also has `browser`, as `GET /ai/runs/:id` answers it.
use aquamarine_core::workflow_steps::cause;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::activity::limit_of;
use super::ai::change_titles::{LINES_SQL, with_field_words, with_plain_lines, with_schedule};
use super::ai::moved_dates::{MOVES, SHOWN};
use super::ai::workspace::handoff::HandOff;
use super::ai::workspace::in_place::InPlace;
use super::ai::{agent, browser, note_edits, workspace};
use super::needs;
use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
use crate::{ApiError, AppState, time};

pub struct WorkingController;

impl Controller for WorkingController {
    const PATH: &'static str = "working";
    // Runs are the member's own AI's, which `/ai/runs` answers only to a
    // full session.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/working", get(index))
        .route("/working/{id}/stop", post(stop))
}

/// The step lines a row lists, the latest; the earlier are counted.
const STEPS: i64 = 20;
/// A run not written to for this long has stopped, as `/ai/runs` counts it.
const STALE_MINUTES: i64 = 15;
const TITLE_CHARS: usize = 120;
/// The ended runs listed, none that ended longer ago than this.
const FINISHED: i64 = 10;
const FINISHED_DAYS: i64 = 7;

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    after: Option<String>,
    limit: Option<Value>,
}

fn cursor(text: &str) -> Option<(NaiveDateTime, Uuid)> {
    let (micros, id) = text.split_once('_')?;
    let at = DateTime::from_timestamp_micros(micros.parse().ok()?)?.naive_utc();
    Some((at, Uuid::parse_str(id).ok()?))
}

fn writer_of(agent: Option<&str>, workflow: Option<&str>) -> Value {
    match (agent, workflow) {
        (Some(name), _) => json!({ "kind": "agent", "name": name }),
        (None, Some(name)) => json!({ "kind": "workflow", "name": name }),
        (None, None) => json!({ "kind": "ai", "name": null }),
    }
}

/// The first message of run `r`'s conversation. A day's journal entries share
/// one conversation, so a run of theirs has its own entry, or for a reply the
/// entry that it goes back to.
const FIRST_PROMPT: &str = "CASE WHEN r.context ->> 'capture' = 'true' THEN ( \
       WITH RECURSIVE said AS ( \
         SELECT r.prompt, r.context ->> 'answers' AS answers, r.created_at AS at \
         UNION ALL \
         SELECT f.prompt, f.context ->> 'answers', f.created_at FROM said JOIN ai_runs f \
           ON f.conversation_id = r.conversation_id AND f.id::text = said.answers AND f.created_at < said.at) \
       SELECT prompt FROM said ORDER BY at LIMIT 1) \
     ELSE COALESCE((SELECT f.prompt FROM ai_runs f WHERE f.id = r.conversation_id), r.prompt) END";

/// The first line of a run's prompt, reply or error, cut to a row's width.
fn title_of(prompt: &str) -> String {
    let line = prompt.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let line = line.trim();
    if line.chars().count() > TITLE_CHARS {
        let cut: String = line.chars().take(TITLE_CHARS - 1).collect();
        format!("{}…", cut.trim_end())
    } else {
        line.to_string()
    }
}

/// A change's summary, cut to a row's width. The fields are put in words
/// first, as the app can't read a code that the cut left half of.
fn summary_of(tool: &str, summary: &str, lines: &Value) -> String {
    let summary = with_schedule(tool, with_plain_lines(tool, summary, lines), lines);
    title_of(&with_field_words(&summary))
}

/// The record a run works on: the note the member asked in, the task another
/// agent handed on, the task or note it was asked about, or the first task
/// or note whose change started a workflow run.
fn target_of(context: &Value, prompt: &str, workflow: bool) -> Value {
    if let Some(asked) = InPlace::of(context) {
        return json!({ "kind": "note", "id": asked.page_id.to_string() });
    }
    if let Some(handoff) = HandOff::of(context) {
        return json!({ "kind": "task", "id": handoff.task.to_string() });
    }
    if !workflow {
        let first = |key: &str| {
            context[key]
                .as_array()
                .and_then(|ids| ids.first())
                .and_then(Value::as_str)
                .and_then(|id| Uuid::parse_str(id).ok())
        };
        if let Some(id) = first("task_ids") {
            return json!({ "kind": "task", "id": id.to_string() });
        }
        if let Some(id) = context["page_id"]
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok())
        {
            return json!({ "kind": "note", "id": id.to_string() });
        }
        return Value::Null;
    }
    let Some((_, list)) = prompt.split_once("<changed_records>\n") else {
        return Value::Null;
    };
    for line in list.lines().take_while(|l| *l != "</changed_records>") {
        let mut parts = line.split(' ');
        let (Some(kind), Some(id)) = (parts.next(), parts.next()) else {
            continue;
        };
        let kind = match kind {
            "Task" => "task",
            "Page" => "note",
            _ => continue,
        };
        if let Ok(id) = Uuid::parse_str(id) {
            return json!({ "kind": kind, "id": id.to_string() });
        }
    }
    Value::Null
}

async fn index(
    ctx: Ctx<WorkingController>,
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
    let fresh = time::now() - TimeDelta::minutes(STALE_MINUTES);
    // A workflow's try (`workflow_tries`) shows only in its runs pane. A
    // browser task may wait a day for the member and ends itself.
    let running = "r.account_id = $1 AND r.user_id = $2 AND r.status = 'running' \
         AND NOT r.context ?| array['replay', 'member_question', 'memory_tidy', 'note_conflicts', 'fact_look', 'fact_tidy'] AND (r.updated_at > $3 OR EXISTS ( \
           SELECT 1 FROM browser_tasks b WHERE b.run_id = r.id AND b.phase <> 'ended'))";
    let waiting = "w.account_id = $1 AND w.user_id = $2 AND w.enabled \
         AND w.session_next_at IS NOT NULL \
         AND NOT EXISTS (SELECT 1 FROM ai_runs o WHERE o.workflow_id = w.id \
           AND o.status = 'running' AND o.updated_at > $3 AND NOT o.context ? 'replay')";
    let mut conn = state.pool.acquire().await?;
    let count: i64 = sqlx::query_scalar(&format!(
        "SELECT (SELECT count(*) FROM ai_runs r WHERE {running}) \
         + (SELECT count(*) FROM workflows w WHERE {waiting})"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(fresh)
    .fetch_one(&mut *conn)
    .await?;
    let rows = sqlx::query(&format!(
        "SELECT * FROM ( \
           SELECT CASE WHEN r.session_id IS NOT NULL THEN 'session' \
               WHEN r.workflow_id IS NOT NULL THEN 'workflow' ELSE 'run' END AS kind, \
             r.id, r.created_at AS at, r.prompt, {FIRST_PROMPT} AS first_prompt, r.context, w.name AS workflow, ag.name AS agent, \
             (SELECT count(*) FROM ai_runs s WHERE s.session_id = r.session_id) AS number, \
             NULL::timestamp AS next_at, r.step \
           FROM ai_runs r \
           LEFT JOIN workflows w ON w.id = r.workflow_id \
           LEFT JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
           WHERE {running} \
           UNION ALL \
           SELECT 'waiting', w.id, w.session_next_at, '', '', '{{}}'::jsonb, w.name, ag.name, \
             (SELECT count(*) FROM ai_runs s WHERE s.session_id = w.session_id) + 1, \
             w.session_next_at, NULL \
           FROM workflows w \
           LEFT JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
           WHERE {waiting} \
         ) g WHERE ($4::timestamp IS NULL OR (g.at, g.id) < ($4, $5)) \
         ORDER BY g.at DESC, g.id DESC LIMIT $6"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(fresh)
    .bind(after.map(|a| a.0))
    .bind(after.map(|a| a.1))
    .bind(limit + 1)
    .fetch_all(&mut *conn)
    .await?;
    let more = rows.len() as i64 > limit;
    let shown: Vec<_> = rows.iter().take(limit as usize).collect();
    let runs: Vec<Uuid> = shown
        .iter()
        .filter(|row| {
            row.try_get::<String, _>("kind")
                .is_ok_and(|k| k != "waiting")
        })
        .map(|row| row.try_get("id"))
        .collect::<Result<_, _>>()?;
    // The latest changes each run has made: its step lines.
    let steps = sqlx::query(&format!(
        "SELECT ai_run_id, count(*)::bigint AS n, \
           (array_agg(jsonb_build_array(a.tool, a.summary, {LINES_SQL}) \
             ORDER BY created_at DESC, id DESC))[1:{STEPS}] AS lines \
         FROM ai_actions a WHERE ai_run_id = ANY($1) AND user_id = $2 AND moved_with IS NULL \
         GROUP BY ai_run_id"
    ))
    .bind(&runs)
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?;
    let mut browser_tasks = browser::infos(&mut conn, &runs).await?;
    let mut items = Vec::new();
    let mut last = None;
    for row in shown {
        let kind: String = row.try_get("kind")?;
        let id: Uuid = row.try_get("id")?;
        let at: NaiveDateTime = row.try_get("at")?;
        last = Some((at, id));
        let workflow: Option<String> = row.try_get("workflow")?;
        let agent: Option<String> = row.try_get("agent")?;
        let prompt: String = row.try_get("prompt")?;
        let first: String = row.try_get("first_prompt")?;
        let context: Value = row.try_get("context")?;
        let writer = writer_of(agent.as_deref(), workflow.as_deref());
        let title = match &workflow {
            Some(name) => name.clone(),
            None => title_of(&first),
        };
        let mut item = json!({
            "kind": kind,
            "id": id.to_string(),
            "writer": writer,
            "title": title,
            "at": time::json(at, ctx.zone),
            "target": target_of(&context, &prompt, workflow.is_some()),
            "ran_on": context.get("ran_on").cloned().unwrap_or(Value::Null),
        });
        // A run another agent's handoff started names who handed the task
        // on, with the shared plan note.
        if let Some(handoff) = HandOff::of(&context) {
            item["handed_by"] = json!({
                "name": handoff.from,
                "plan_id": handoff.plan_id.map(|p| p.to_string()),
            });
        }
        if kind == "session" || kind == "waiting" {
            item["run_number"] = json!(row.try_get::<i64, _>("number")?);
        }
        if let Some(task) = browser_tasks.remove(&id) {
            // Empty until the plan names the task.
            if task["title"].as_str().is_some_and(|name| !name.is_empty()) {
                item["title"] = task["title"].clone();
            }
            item["browser"] = task;
        }
        if let Some(next) = row.try_get::<Option<NaiveDateTime>, _>("next_at")? {
            item["next_at"] = json!(time::json(next, ctx.zone));
        }
        let made = steps
            .iter()
            .find(|s| s.try_get::<Uuid, _>("ai_run_id").ok() == Some(id));
        let (count, lines): (i64, Vec<Value>) = match made {
            Some(s) => (
                s.try_get("n")?,
                s.try_get::<Option<Vec<Value>>, _>("lines")?
                    .unwrap_or_default(),
            ),
            None => (0, Vec::new()),
        };
        let step = |step: &Value| {
            let text = |at: usize| step[at].as_str().unwrap_or("");
            let summary = with_plain_lines(text(0), text(1), &step[2]);
            with_schedule(text(0), summary, &step[2]).into_owned()
        };
        let lines: Vec<String> = lines.iter().rev().map(step).collect();
        item["steps"] = json!(lines);
        item["step_count"] = json!(count);
        item["step"] = json!(row.try_get::<Option<String>, _>("step")?);
        items.push(item);
    }
    let next = more
        .then(|| last.map(|(at, id)| format!("{}_{id}", at.and_utc().timestamp_micros())))
        .flatten();
    let mut body = json!({ "count": count, "items": items, "next": next });
    if after.is_none() {
        body["finished"] = finished(&mut conn, &ctx).await?;
    }
    Ok(Json(body))
}

/// The member's last conversations and sessions with a run that ended, the
/// latest first and those that wait for an answer before any is left out,
/// each as its newest such run. A workflow's session has the changes of all
/// its runs. A conversation is titled as in [`FIRST_PROMPT`] and has the
/// state and the changes of its last run, with earlier changes still to
/// review. A workflow's that left nothing are one row, those whose changes
/// were all dismissed or undone two more, and those that failed with the same
/// error and left nothing another. Left out are tries, booking requests,
/// failed runs that a second run took over, rows that only record changes
/// (those of the Reviewer, tuning and task splits), which are made `done` and
/// never ran, and captures that only started a workflow and are not in the
/// daily note, once the workflow has a later run. Which run a capture started
/// is not stored, so any later one counts.
async fn finished(
    conn: &mut PgConnection,
    ctx: &Ctx<WorkingController>,
) -> Result<Value, ApiError> {
    let today = time::today(ctx.zone);
    let waiting = format!(
        "{} AND {}",
        needs::cards_sql(),
        needs::awake_sql("changes", &format!("({})", needs::card_sql()), today)
    );
    let card = needs::card_sql();
    let asks = format!(
        "{} AND {}",
        needs::question_sql(),
        needs::awake_sql("question", "r.id", today)
    );
    // Proposed, but saved by the app without asking.
    let saving = format!(
        "(a.status = 'proposed' AND a.agent_pending IS NULL AND {})",
        agent::auto_apply_sql()
    );
    // A draft note that the member discarded counts as a dismissed change, and
    // as a made one again once they undo that. A run makes few drafts, so each
    // note is looked up by its id.
    let status = format!(
        "(CASE WHEN a.status = 'applied' AND a.tool = 'notes_create' \
           AND a.arguments @> '{{\"{}\": true}}'::jsonb \
           AND EXISTS (SELECT 1 FROM pages p WHERE p.account_id = a.account_id \
             AND p.id = (a.result ->> 'id')::uuid AND p.draft AND p.archived_at IS NOT NULL) \
           THEN 'rejected' ELSE a.status END)",
        agent::DRAFT
    );
    // `left_any` holds for the statuses counted below. The counts themselves
    // are only for the rows kept: a workflow can have thousands of runs.
    let rows = sqlx::query(&format!(
        "WITH ended AS (SELECT r.id, coalesce(r.session_id, r.conversation_id) AS chain, \
             r.workflow_id, r.status, r.error, r.updated_at AS at, ({asks}) AS asks, \
             r.context ? 'retrying' AS retrying, \
             o.left_any, o.dismissed, o.undone \
           FROM ai_runs r CROSS JOIN LATERAL (SELECT \
               bool_or({status} IN ('applied', 'proposed', 'failed')) AS left_any, \
               bool_or({status} = 'rejected') AS dismissed, bool_or(a.status = 'undone') AS undone \
             FROM ai_actions a WHERE a.ai_run_id = r.id) o \
           WHERE r.account_id = $1 AND r.user_id = $2 \
             AND r.status <> 'running' AND r.updated_at > $3 \
             AND NOT r.context ?| array['replay', 'retried', 'member_question', 'memory_tidy', 'note_conflicts', 'fact_look', 'fact_tidy', $4] \
             AND NOT (r.status = 'done' AND r.updated_at = r.created_at) \
             AND NOT (r.status = 'done' AND o.left_any IS NULL AND btrim(coalesce(r.reply, '')) = '' \
               AND coalesce(r.question, 'null') = 'null' \
               AND r.blocks @> '[{{\"type\": \"not_journal\"}}]' \
               AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.blocks) b \
                 WHERE b ->> 'type' NOT IN ('workflow', 'not_journal')) \
               AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.blocks) b JOIN ai_runs s \
                 ON s.workflow_id = CASE WHEN b ->> 'type' = 'workflow' THEN (b ->> 'id')::uuid END \
                 WHERE s.user_id = r.user_id AND s.created_at >= r.created_at AND NOT s.context ? 'replay' \
                   AND NOT (s.status = 'done' AND s.updated_at = s.created_at)))), \
         latest AS (SELECT DISTINCT ON (chain) *, bool_or(left_any) OVER of_chain AS chain_left, \
             bool_or(dismissed) OVER of_chain AS chain_dismissed, bool_or(undone) OVER of_chain AS chain_undone \
           FROM ended WINDOW of_chain AS (PARTITION BY chain) ORDER BY chain, at DESC, id DESC), \
         folded AS (SELECT l.*, count(*) OVER (PARTITION BY l.fold) AS runs, \
             row_number() OVER (PARTITION BY l.fold ORDER BY l.at DESC, l.id DESC) AS nth \
           FROM (SELECT *, CASE WHEN workflow_id IS NULL OR chain_left OR asks OR retrying THEN id::text \
               WHEN status = 'done' THEN workflow_id || CASE WHEN chain_dismissed THEN '/dismissed' \
                 WHEN chain_undone THEN '/undone' ELSE '' END \
               WHEN status = 'failed' THEN workflow_id || ' ' || \
                 rtrim(left(coalesce( \
                     substring(btrim(error, E' \\t\\r\\n') from '\\n(Step [0-9]+ stopped: [^\\n]*)$'), \
                     split_part(btrim(coalesce(error, ''), E' \\t\\r\\n'), E'\\n', 1)), \
                   {TITLE_CHARS} - 1), E' \\t\\r') \
               ELSE id::text END AS fold FROM latest) l), \
         kept AS (SELECT * FROM folded WHERE nth = 1 ORDER BY asks DESC, at DESC, id DESC LIMIT {FINISHED}) \
         SELECT g.id, g.chain, g.workflow_id, g.status, g.error, g.at, g.asks, g.retrying, g.runs, c.*, \
           r.prompt, {FIRST_PROMPT} AS first_prompt, r.context, w.name AS workflow, ag.name AS agent \
         FROM kept g JOIN ai_runs r ON r.id = g.id \
         CROSS JOIN LATERAL (SELECT \
             count(*) FILTER (WHERE k.made) AS made, \
             count(*) FILTER (WHERE k.made AND k.status = 'proposed') AS saving, \
             count(*) FILTER (WHERE k.status = 'undone') AS undone, \
             count(*) FILTER (WHERE k.status = 'rejected') AS dismissed, \
             count(*) FILTER (WHERE k.sent) AS sent, \
             count(*) FILTER (WHERE k.failed) AS failed, \
             count(*) FILTER (WHERE k.proposed) AS proposed, \
             count(*) FILTER (WHERE k.waiting) AS waiting, \
             array_agg(DISTINCT k.card::text) FILTER (WHERE k.waiting) AS cards, \
             (array_agg(jsonb_build_object('tool', k.tool, 'remote', k.remote, 'summary', k.summary, 'lines', k.lines, \
                 'moves', k.moves) \
                 ORDER BY k.proposed DESC, k.failed DESC, k.status = 'proposed' DESC, k.created_at, k.id) \
               FILTER (WHERE k.made OR k.failed OR k.proposed))[1] AS change \
           FROM (SELECT a.id, a.tool, {status} AS status, a.summary, {LINES_SQL} AS lines, a.created_at, {MOVES} AS moves, \
               (a.remote_mcp_server_id IS NOT NULL OR a.tool LIKE '%\\_\\_%') AS remote, \
               ({status} = 'applied' OR {saving}) AND a.tool <> $5 AS made, \
               (a.status = 'applied' OR {saving}) AND a.tool = $5 AS sent, \
               a.status = 'failed' AS failed, \
               a.status = 'proposed' AND NOT {saving} AS proposed, {waiting} AS waiting, ({card}) AS card \
             FROM ended e JOIN ai_actions a ON a.ai_run_id = e.id AND {SHOWN} WHERE e.chain = g.chain \
               AND (g.workflow_id IS NOT NULL OR e.id = g.id \
                 OR (a.status = 'proposed' AND NOT {saving}))) k) c \
         LEFT JOIN workflows w ON w.id = g.workflow_id \
         LEFT JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
         ORDER BY g.at DESC, g.id DESC"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(time::now() - TimeDelta::days(FINISHED_DAYS))
    .bind(crate::public_form::booking::RUN_KEY)
    .bind(workspace::NOTIFY_ME)
    .fetch_all(&mut *conn)
    .await?;
    let mut list = Vec::new();
    for row in &rows {
        let workflow: Option<String> = row.try_get("workflow")?;
        let agent: Option<String> = row.try_get("agent")?;
        let status: String = row.try_get("status")?;
        let prompt: String = row.try_get("prompt")?;
        let first: String = row.try_get("first_prompt")?;
        let error: Option<String> = row.try_get("error")?;
        let mut change: Option<Value> = row.try_get("change")?;
        if let Some(change) = &mut change {
            let lines = change["lines"].take();
            let text = |key: &str| change[key].as_str().unwrap_or("");
            change["summary"] = json!(summary_of(text("tool"), text("summary"), &lines));
            if let Some(change) = change.as_object_mut() {
                change.remove("lines");
            }
            if change["moves"].is_null()
                && let Some(change) = change.as_object_mut()
            {
                change.remove("moves");
            }
        }
        list.push(json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "group_id": row.try_get::<Uuid, _>("chain")?.to_string(),
            "writer": writer_of(agent.as_deref(), workflow.as_deref()),
            "title": match &workflow {
                Some(name) => name.clone(),
                None => title_of(&first),
            },
            "status": if status == "cancelled" { "stopped" } else { status.as_str() },
            "at": time::json(row.try_get("at")?, ctx.zone),
            "target": target_of(&row.try_get("context")?, &prompt, workflow.is_some()),
            "workflow_id": row.try_get::<Option<Uuid>, _>("workflow_id")?.map(|id| id.to_string()),
            "runs": row.try_get::<i64, _>("runs")?,
            "asks": row.try_get::<bool, _>("asks")?,
            "retrying": row.try_get::<bool, _>("retrying")?,
            "made": row.try_get::<i64, _>("made")?,
            "saving": row.try_get::<i64, _>("saving")?,
            "undone": row.try_get::<i64, _>("undone")?,
            "dismissed": row.try_get::<i64, _>("dismissed")?,
            "sent": row.try_get::<i64, _>("sent")?,
            "failed": row.try_get::<i64, _>("failed")?,
            "proposed": row.try_get::<i64, _>("proposed")?,
            "waiting": row.try_get::<i64, _>("waiting")?,
            // The cards in Needs you that these are on, by the id in their key.
            "cards": row.try_get::<Option<Vec<String>>, _>("cards")?.unwrap_or_default(),
            "change": change,
            "summary": if status == "failed" { title_of(cause(error.as_deref().unwrap_or(""))) } else { String::new() },
        }));
    }
    Ok(json!(list))
}

/// Stops a running run, the session it belongs to with it, or a session
/// waiting for its next run. A server run stops before its next step and a
/// device's run at its next request; neither saves anything after.
async fn stop(
    ctx: Ctx<WorkingController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let id = Uuid::parse_str(id.trim())
        .map_err(|_| ApiError::new(StatusCode::NOT_FOUND, "Not found"))?;
    let mut tx = state.pool.begin().await?;
    if browser::stop(&mut tx, &ctx, id).await? {
        tx.commit().await?;
        return Ok(Json(json!({ "stopped": true })));
    }
    let run: Option<(Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "UPDATE ai_runs SET status = 'cancelled', updated_at = $4 \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 AND status = 'running' \
         RETURNING workflow_id, session_id",
    )
    .bind(id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(time::now())
    .fetch_optional(&mut *tx)
    .await?;
    let workflow = match run {
        Some((workflow, session)) => {
            agent::forget_sealed_text(&mut tx, id).await?;
            workflow.filter(|_| session.is_some())
        }
        None => Some(id),
    };
    // A session's next run is due a minute after one ends: stopping takes
    // that away too.
    let waiting = match workflow {
        Some(workflow) => {
            sqlx::query(
                "UPDATE workflows SET session_id = NULL, session_next_at = NULL \
                 WHERE id = $1 AND account_id = $2 AND user_id = $3 \
                 AND session_next_at IS NOT NULL",
            )
            .bind(workflow)
            .bind(ctx.account.id)
            .bind(ctx.user.id)
            .execute(&mut *tx)
            .await?
            .rows_affected()
                > 0
        }
        None => false,
    };
    if run.is_none() && !waiting {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Not found"));
    }
    tx.commit().await?;
    if run.is_some() {
        note_edits::stopped(&state.pool, id).await?;
    }
    Ok(Json(json!({ "stopped": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    // The contract case covers a task asked about; this, the rest.
    #[test]
    fn target_is_the_note_asked_about_or_the_first_task_or_note_changed() {
        let task = Uuid::new_v4();
        let page = Uuid::new_v4();
        assert_eq!(
            target_of(&json!({ "page_id": page.to_string() }), "", false),
            json!({ "kind": "note", "id": page.to_string() })
        );
        let prompt = format!(
            "Do it\n\n<changed_records>\nExtensionRecord:people/people {page} updated\nTask {task} updated\n</changed_records>"
        );
        assert_eq!(
            target_of(&json!({}), &prompt, true),
            json!({ "kind": "task", "id": task.to_string() })
        );
        assert_eq!(target_of(&json!({}), "Do it", true), Value::Null);
    }
}
