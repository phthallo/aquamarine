//! `GET /needs`: what waits for the member, newest first: each AI run's or
//! workflow's proposed changes as one set, the questions the AI asked
//! that nobody has answered or dismissed, the workflows paused after 3
//! failures, the workflows the member's AI limits stopped, the workflows a
//! journal entry asked for that wait for the member's Run, and the browser
//! tasks that wait for an answer, which only their Task tab takes. The first
//! page also has `left_off`, what AI runs chose not to propose, which waits
//! for nothing and is not counted.
//! Suggestions an extension or this device makes (Today's tray, People
//! proposals, the journal sweep) live on the device and are counted there.
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, NaiveDateTime};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

use super::activity::limit_of;
use super::ai::change_titles::{self, Change};
use super::ai::{actions, browser, left_off};
use super::{workflow_notices, workflows};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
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
    Router::new().route("/needs", get(index))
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

/// The member's proposed changes still waiting, by `ai_actions` row `a`:
/// those a workflow's notification counts, without the ones only the
/// workflow's own page shows, which wait for the member to stop editing or
/// go to another service.
pub(super) fn waiting_sql() -> String {
    format!(
        "a.account_id = $1 AND a.user_id = $2 AND a.agent_pending IS NULL \
         AND a.remote_mcp_server_id IS NULL AND a.tool NOT LIKE '%\\_\\_%' AND {}",
        workflow_notices::waits_sql()
    )
}

/// The AI's questions to the member nobody answered or dismissed, by
/// `ai_runs` row `r`. An answer whose run failed was not read.
pub(super) fn question_sql() -> String {
    format!(
        "r.account_id = $1 AND r.user_id = $2 AND r.status = 'done' \
         AND r.question IS NOT NULL AND r.question <> 'null'::jsonb AND NOT r.context ? 'replay' \
         AND NOT r.question ? 'dismissed' \
         AND r.created_at > now() - interval '{QUESTION_DAYS} days' \
         AND NOT EXISTS (SELECT 1 FROM ai_runs later WHERE later.conversation_id = r.conversation_id \
           AND later.created_at > r.created_at AND later.status <> 'failed')"
    )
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
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT (SELECT count(DISTINCT a.ai_run_id) FROM ai_actions a WHERE {}) \
         + (SELECT count(*) FROM ai_runs r WHERE {}) \
         + (SELECT count(*) FROM workflows w WHERE {PAUSED_SQL}) \
         + (SELECT count(*) FROM workflows w {LAST_RUN} WHERE {}) \
         + (SELECT count(*) FROM journal_entries e WHERE {}) \
         + (SELECT count(*) FROM browser_tasks t JOIN ai_runs r ON r.id = t.run_id \
            WHERE {BROWSER_SQL})",
        waiting_sql(),
        question_sql(),
        capped_sql(),
        to_start_sql()
    ))
    .bind(account)
    .bind(user)
    .fetch_one(conn)
    .await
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
    let waiting = waiting_sql();
    let question = question_sql();
    let paused = PAUSED_SQL;
    let capped = capped_sql();
    let to_start = to_start_sql();
    let mut conn = state.pool.acquire().await?;
    let count = count(&mut conn, ctx.account.id, ctx.user.id).await?;
    let rows = sqlx::query(&format!(
        "SELECT * FROM ( \
           SELECT 'changes' AS kind, a.ai_run_id AS id, max(a.created_at) AS at, count(*) AS n, \
             (array_agg(a.id ORDER BY a.created_at, a.id))[1:{ITEMS}] AS action_ids, \
             max(w.name) AS workflow, NULL::jsonb AS question, NULL::uuid AS conversation_id, \
             NULL::jsonb AS agent \
           FROM ai_actions a \
           LEFT JOIN ai_runs r ON r.id = a.ai_run_id \
           LEFT JOIN workflows w ON w.id = r.workflow_id \
           WHERE {waiting} GROUP BY a.ai_run_id \
           UNION ALL \
           SELECT 'question', r.id, r.created_at, 1, NULL, w.name, \
             r.question || jsonb_build_object('capture', \
               COALESCE(r.context -> 'capture' = 'true'::jsonb, false)), r.conversation_id, NULL \
           FROM ai_runs r LEFT JOIN workflows w ON w.id = r.workflow_id WHERE {question} \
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
             jsonb_build_object('workflow_id', w.id, 'page_id', p.id), NULL, NULL \
           FROM journal_entries e JOIN workflows w ON w.id = e.workflow_id \
           LEFT JOIN pages p ON p.id = e.page_id AND p.archived_at IS NULL \
             AND strpos(p.body, e.anchor) > 0 WHERE {to_start} \
           UNION ALL \
           SELECT 'browser', r.id, \
             to_timestamp((t.state #>> '{{waiting,0,at}}')::bigint / 1000.0) AT TIME ZONE 'UTC', \
             1, NULL, NULL, NULL, r.conversation_id, NULL \
           FROM browser_tasks t JOIN ai_runs r ON r.id = t.run_id WHERE {BROWSER_SQL} \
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
                };
                let preferences = &ctx.account.preferences;
                let title = change_titles::title(&mut conn, ctx.account.id, preferences, &change);
                item["title"] = json!(title.await?);
            }
            item["actions"] = Value::Array(actions);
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
            item["page_id"] = asked["page_id"].clone();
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
            item["question"] =
                json!({ "text": asked.get("text"), "options": asked.get("options") });
            // One the capture box's run asked, which that box answers.
            item["capture"] = json!(asked.get("capture"));
            item["conversation_id"] = json!(
                row.try_get::<Option<Uuid>, _>("conversation_id")?
                    .map(|c| c.to_string())
            );
        }
        items.push(item);
    }
    let next = more
        .then(|| last.map(|(at, id)| format!("{}_{id}", at.and_utc().timestamp_micros())))
        .flatten();
    let mut page = json!({ "count": count, "items": items, "next": next });
    if after.is_none() {
        page["left_off"] =
            Value::Array(left_off::list(&mut conn, ctx.account.id, ctx.user.id, ctx.zone).await?);
    }
    Ok(Json(page))
}
