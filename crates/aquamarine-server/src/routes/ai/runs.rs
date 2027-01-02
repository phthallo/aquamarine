//! `/ai/runs` (`Api::V1::Ai::RunsController`, `AiRun` and
//! `Ai::Agent.start`): requests to the assistant and their conversations.
//! Runs belong to the user who asked, in the workspace they asked in.
use std::collections::HashMap;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{FromRow, PgConnection, Row};
use uuid::Uuid;

use super::agent::{self, AGREED_HOST, ANSWERS, SELECTION_LIMIT};
use super::saved_views;
use super::toolbox::Outside;
use super::{
    actions, asks_words, blocks, browser, browser::suggest, fact_look, fact_tidy, filing_places,
    fixed_step, left_off, line_changes, member_memory, member_questions, memory_tidy,
    note_conflicts, pictures, providers, require_ai_enabled, settled, sheet, sign_in_offer,
    whats_new, which_person,
};
use crate::auth::{Controller, Ctx, Rule, User};
use crate::params::{self, Params};
use crate::routes::{client_ids, journal, live, needs, tasks, workflows};
use crate::{ApiError, AppState, preferences, queue, time};

pub struct RunsController;

impl Controller for RunsController {
    const PATH: &'static str = "ai/runs";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

/// `tool_calls` and `finish` of a run a device drives, which a self-hosted
/// runner reaches too.
pub struct DeviceLoopController;

impl Controller for DeviceLoopController {
    const PATH: &'static str = RunsController::PATH;
    const READ: Rule = RunsController::READ;
    const WRITE: Rule = RunsController::WRITE;
    const RUNNER_WRITE: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/runs", get(index).post(create))
        .route("/ai/runs/{id}", get(show).delete(destroy))
        .route("/ai/runs/{id}/conversation", get(conversation))
        .route("/ai/runs/{id}/cancel", post(cancel))
        .route("/ai/runs/{id}/forget_reply", post(forget_reply))
        .route("/ai/runs/{id}/dismiss_question", post(dismiss_question))
        .route("/ai/runs/{id}/sheet", post(press_sheet))
        .route("/ai/runs/{id}/which_person", post(which_person_chosen))
        .route("/ai/which_person", get(which_people))
        .route("/ai/runs/{id}/tool_calls", post(tool_calls))
        .route("/ai/runs/{id}/finish", post(finish))
}

/// The runs that one answer of `conversation` holds.
const CONVERSATION_PAGE: i64 = 30;
/// The context key with the id that the device made for a reply, so that one
/// sent again is answered with the run that the first one made.
const SENT_ID: &str = "sent_id";
/// Above the pace of a person chatting or capturing, one run per message.
const RATE: u32 = 30;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const PROMPT_LIMIT: usize = 8_000;
pub(super) const STALE_AFTER_MINUTES: i64 = 15;
/// How long past its time limit a run's job may stay taken in the queue
/// before the run counts as stopped: the queue ends a job at the limit and
/// then saves how it ended.
const JOB_MARGIN: TimeDelta = TimeDelta::minutes(5);
// `light`: a question about a quote in a note, answered with read-only
// tools, the page around the quote and a few steps. `timezone`: the zone the
// calendar on screen shows, used over the workspace's. `capture`: the user
// telling the assistant about their day; changes save as it makes them.
// `journal_page_id` and `journal_anchor`: the daily note and `HH:MM` stamp
// of the journal entry this message was written as, which tasks the run
// makes link to. `memory`: the text of the workspace's memory note, which the
// app sends when the note is end-to-end encrypted; of a long note, the part
// that every request gets, with the sections picked for this one as
// `memory_picked`. `written_at`: when a
// capture message was written, which `written_at` checks. `agreed_host`: the
// only provider host that may get the message. `answers`: the run of the
// conversation that this message replies to, which can be an earlier one.
// `sent_id`: see [`SENT_ID`]. `thing`: see [`sheet::THING`].
const CONTEXT_SCALARS: &[&str] = &[
    AGREED_HOST,
    ANSWERS,
    SENT_ID,
    sheet::THING,
    "memory",
    "written_at",
    "selection",
    "page_id",
    "screen",
    "extension_id",
    "light",
    "timezone",
    "capture",
    "journal_page_id",
    "journal_anchor",
    "search_first",
];
// Kept from the conversation's first message, so that a reply cannot turn a
// question into a capture run, which saves changes at once.
const CONTEXT_OF_CONVERSATION: &[&str] = &["light", "capture"];
// `quick_task_ids`: in a capture run, the tasks the app already made from
// the message's checkbox lines, or null for a removed one; the run updates
// them instead of making them again. `days`: dates as `YYYY-MM-DD`.
// `records`: extension records as `<extension>/<collection>/<id>`.
// `pictures`: the ids of the files that are the message's pictures.
const CONTEXT_LISTS: &[&str] = &[
    "task_ids",
    "event_ids",
    "page_ids",
    "quick_task_ids",
    "project_ids",
    "days",
    "records",
    pictures::SENT,
];
// `labels`: what the device shows for records it sent, by the `records`
// entry, for those in collections the server cannot read.
const LABELS_LIMIT: usize = 20;
const LABEL_LIMIT: usize = 48;
const REFERENCE_LIMIT: usize = 200;
// `file_autonomy`: the user's setting for filing capture entries.
const FILE_AUTONOMY: &[&str] = &["off", "suggest", "ask", "auto"];
// `destinations`: in a capture run, the titles of the workspace's folders
// and notes, `{ id, title, parent_id }`, which the app sends when notes are
// end-to-end encrypted so the run can choose where to file an entry, and of
// a folder what `filing_places::permitted` names.
const DESTINATIONS_LIMIT: usize = 500;
const DESTINATION_TITLE_LIMIT: usize = 200;

const COLUMNS: &str = "id, conversation_id, prompt, reply, status, error, failure, step, question, context, blocks, created_at";

text_column! {
    /// Where an AI run stands.
    RunStatus {
        Running = "running",
        Done = "done",
        Failed = "failed",
        Cancelled = "cancelled",
    }
}

#[derive(FromRow)]
struct AiRun {
    id: Uuid,
    conversation_id: Uuid,
    prompt: String,
    reply: Option<String>,
    status: RunStatus,
    error: Option<String>,
    failure: Option<Value>,
    step: Option<String>,
    question: Option<Value>,
    context: Value,
    blocks: Value,
    created_at: NaiveDateTime,
}

impl AiRun {
    /// Whether no message of the member started it, so that no conversation
    /// goes on from it. A workflow's run is told apart by its `workflow_id`.
    fn background(&self) -> bool {
        let passes = [
            &memory_tidy::PASS,
            &note_conflicts::PASS,
            &fact_look::PASS,
            &fact_tidy::PASS,
        ];
        ["browser", asks_words::CONTEXT, member_questions::CONTEXT]
            .into_iter()
            .chain(passes.map(|pass| pass.context))
            .any(|key| self.context.get(key).is_some())
    }

    /// A search-first run whose blocks the server keeps. A run that a device
    /// drives keeps only the records it listed, so an answer without any may
    /// still be from them.
    fn searched_first(&self) -> bool {
        self.context.as_object().is_some_and(|context| {
            super::agent::searches_first(context)
                && context.get("device_loop") != Some(&json!(true))
        })
    }

    /// `as_json` without its actions; `proposed` when it has some, which the
    /// answer's blocks place.
    fn json(&self, zone: Tz, proposed: bool) -> Map<String, Value> {
        // One about the member is answered in Needs you, not with a message.
        let asked = self.question.as_ref();
        let asked = asked.filter(|q| !q.is_null() && q.get("about").is_none());
        let question = asked.map(|q| {
            let mut kept = Map::new();
            for key in ["text", "options", "dismissed"] {
                if let Some(value) = q.get(key) {
                    kept.insert(key.into(), value.clone());
                }
            }
            // To the app it waits no more, as one that was dismissed.
            if q.get(settled::ANSWERED_BY).is_some() {
                kept.insert("dismissed".into(), json!(true));
            }
            Value::Object(kept)
        });
        let mut out = Map::new();
        out.insert("id".into(), json!(self.id.to_string()));
        out.insert(
            "conversation_id".into(),
            json!(self.conversation_id.to_string()),
        );
        for key in [ANSWERS, SENT_ID, sheet::THING] {
            if let Some(value) = self.context.get(key) {
                out.insert(key.into(), value.clone());
            }
        }
        if self.background() {
            out.insert("background".into(), json!(true));
        }
        pictures::answered(&self.context, self.status == RunStatus::Running, &mut out);
        out.insert("prompt".into(), json!(self.prompt));
        out.insert("reply".into(), json!(self.reply));
        out.insert("status".into(), json!(self.status.as_str()));
        out.insert("error".into(), json!(self.error));
        if let Some(failure) = &self.failure {
            out.insert("failure".into(), failure.clone());
        }
        if let Some(step) = self
            .step
            .as_ref()
            .filter(|_| self.status == RunStatus::Running)
        {
            out.insert("step".into(), json!(step));
        }
        out.insert("question".into(), json!(question));
        let mut answer = blocks::answer(
            self.reply.as_deref(),
            &self.blocks,
            proposed,
            question.as_ref(),
            self.status == RunStatus::Done && self.searched_first(),
        );
        // Text from outside can have asked for the workflow, so the member
        // starts it themselves.
        if self
            .context
            .as_object()
            .is_some_and(|context| Outside::of_context(context).any())
        {
            blocks::ask_before_start(&mut answer);
        }
        out.insert("blocks".into(), answer);
        if which_person::any(&self.blocks) {
            out.insert("unclear_names".into(), json!(true));
        }
        out.insert(
            "created_at".into(),
            json!(time::json(self.created_at, zone)),
        );
        out
    }
}

/// `as_json` of each run, with its actions.
async fn with_actions(
    conn: &mut PgConnection,
    runs: &[AiRun],
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    let ids: Vec<Uuid> = runs.iter().map(|r| r.id).collect();
    let mut by_run: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for (run, action) in actions::of_runs(conn, &ids).await? {
        by_run.entry(run).or_default().push(action.json(zone));
    }
    let mut browser_tasks = browser::infos(conn, &ids).await?;
    let mut answered = settled::blocks_of(conn, runs.iter().map(|r| &r.blocks)).await?;
    let said = sheet::answers(conn, runs.iter().map(|r| &r.blocks)).await?;
    let failed: Vec<Uuid> = runs
        .iter()
        .filter(|r| r.status == RunStatus::Failed)
        .map(|r| r.id)
        .collect();
    let tried: Vec<Uuid> = if failed.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(&format!(
            "SELECT r.id FROM ai_runs r WHERE r.id = ANY($1) AND ({} OR {STEP_CALLED} OR EXISTS \
             (SELECT 1 FROM ai_actions a WHERE a.ai_run_id = r.id AND {CALLED}))",
            tried_again_sql()
        ))
        .bind(&failed)
        .fetch_all(&mut *conn)
        .await?
    };
    Ok(runs
        .iter()
        .map(|run| {
            let actions = by_run.remove(&run.id).unwrap_or_default();
            let mut out = run.json(zone, !actions.is_empty());
            out.insert("actions".into(), Value::Array(actions));
            if let Some(Value::Array(shown)) = out.get_mut("blocks") {
                sheet::with_answers(shown, &said);
            }
            // After the reply, where the app says what became of the message.
            if let Some(block) = answered.remove(&run.id)
                && let Some(Value::Array(shown)) = out.get_mut("blocks")
            {
                let at = usize::from(shown.first().is_some_and(|b| b["type"] == "text"));
                shown.insert(at, block);
            }
            // The server refuses another retry of it.
            if tried.contains(&run.id) {
                out.insert("tried_again".into(), json!(true));
            }
            if let Some(task) = browser_tasks.remove(&run.id) {
                out.insert("browser".into(), task);
            }
            Value::Object(out)
        })
        .collect())
}

/// Run `id` with its actions, as [`show`] answers it.
pub(super) async fn answer(conn: &mut PgConnection, id: Uuid, zone: Tz) -> Result<Value, ApiError> {
    let row = sqlx::query(&format!("SELECT {COLUMNS} FROM ai_runs WHERE id = $1"))
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    let run = AiRun::from_row(&row)?;
    Ok(with_actions(conn, &[run], zone)
        .await?
        .pop()
        .unwrap_or_default())
}

/// SQL: whether a new run continues the run that the server's stop cut off
/// (`workflows::retry_later`). The runs lists show the two as one, the new one,
/// which has the changes of both.
const CONTINUED: &str = "context ?& array['retried', 'resumed_step']";

/// Runs of a workflow per page.
pub(crate) const RUNS_PAGE: i64 = 10;
/// Runs of all of a member's workflows per page.
const MEMBER_RUNS_PAGE: i64 = 30;

/// A workflow's latest try (`workflow_tries`), as a run of a conversation is
/// answered; tries are left out of [`of_workflow`].
pub(crate) async fn last_try(
    conn: &mut PgConnection,
    workflow: Uuid,
    zone: Tz,
) -> Result<Option<Value>, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ai_runs WHERE workflow_id = $1 AND context ? 'replay' \
         ORDER BY created_at DESC, id DESC LIMIT 1"
    ))
    .bind(workflow)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let run = AiRun::from_row(&row)?;
    Ok(with_actions(conn, &[run], zone).await?.pop())
}

/// A page of a workflow's runs, newest first, older than the run `before`
/// when given, each as a run of a conversation is answered, with
/// `asked_by`: the outside client that asked for it, or null. `asks` is about
/// member `user` of workspace `account`.
pub(crate) async fn of_workflow(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    workflow: Uuid,
    before: Option<Uuid>,
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS}, started_by, usage, ({}) AS asks FROM ai_runs r \
         WHERE workflow_id = $3 AND NOT {CONTINUED} \
         AND NOT context ? 'replay' AND ($4::uuid IS NULL OR (created_at, id) < \
           (SELECT created_at, id FROM ai_runs WHERE id = $4 AND workflow_id = $3)) \
         ORDER BY created_at DESC, id DESC LIMIT {RUNS_PAGE}",
        needs::question_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(workflow)
    .bind(before)
    .fetch_all(&mut *conn)
    .await?;
    of_rows(conn, &rows, zone).await
}

/// Which of a member's workflow runs [`of_member`] answers.
pub(crate) struct RunFilter<'a> {
    pub(crate) before: Option<Uuid>,
    pub(crate) workflow: Option<Uuid>,
    /// A [`RunStatus`], or `review` for a run with changes still to review.
    /// `failed` also finds an ended run with a change that failed.
    pub(crate) result: Option<&'a str>,
    pub(crate) days: Option<i32>,
    /// Part of the workflow's name.
    pub(crate) q: Option<&'a str>,
}

impl RunFilter<'_> {
    /// Whether `text` is a value of `result`.
    pub(crate) fn is_result(text: &str) -> bool {
        text == "review" || RunStatus::parse(text).is_some()
    }
}

/// A page of the runs of every workflow of member `user` in workspace
/// `account`, newest first, each as [`of_workflow`] answers it with its
/// `workflow`, `{id, name}`.
pub(crate) async fn of_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    filter: &RunFilter<'_>,
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    let columns = COLUMNS
        .split(", ")
        .map(|column| format!("r.{column}"))
        .collect::<Vec<_>>()
        .join(", ");
    let rows = sqlx::query(&format!(
        "SELECT {columns}, r.started_by, r.usage, w.id AS workflow_id, \
         w.name AS workflow_name, ({}) AS asks \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         WHERE w.account_id = $1 AND w.user_id = $2 AND NOT r.context ? 'replay' \
         AND NOT r.{CONTINUED} \
         AND ($3::uuid IS NULL OR (r.created_at, r.id) < \
           (SELECT b.created_at, b.id FROM ai_runs b WHERE b.id = $3 AND b.user_id = $2)) \
         AND ($4::uuid IS NULL OR w.id = $4) \
         AND ($5::text IS NULL OR r.status = $5 OR ($5 = 'review' AND EXISTS \
           (SELECT 1 FROM ai_actions a WHERE a.ai_run_id = r.id AND a.status = 'proposed' \
            AND NOT {})) OR ($5 = 'failed' AND r.status <> 'running' AND EXISTS \
           (SELECT 1 FROM ai_actions a WHERE a.ai_run_id = r.id AND a.status = 'failed'))) \
         AND ($6::timestamp IS NULL OR r.created_at >= $6) \
         AND ($7::text IS NULL OR position(lower($7) IN lower(w.name)) > 0) \
         ORDER BY r.created_at DESC, r.id DESC LIMIT {MEMBER_RUNS_PAGE}",
        needs::question_sql(),
        super::agent::auto_apply_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(filter.before)
    .bind(filter.workflow)
    .bind(filter.result)
    .bind(
        filter
            .days
            .map(|days| time::now() - TimeDelta::days(i64::from(days))),
    )
    .bind(filter.q)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = of_rows(conn, &rows, zone).await?;
    for (json, row) in out.iter_mut().zip(&rows) {
        json["workflow"] = json!({
            "id": row.try_get::<Uuid, _>("workflow_id")?,
            "name": row.try_get::<String, _>("workflow_name")?,
        });
    }
    Ok(out)
}

/// The workflow runs `rows`, [`COLUMNS`] with `started_by`, `usage` and
/// `asks`: whether Needs you lists the run's question.
async fn of_rows(
    conn: &mut PgConnection,
    rows: &[PgRow],
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    let runs = rows
        .iter()
        .map(AiRun::from_row)
        .collect::<Result<Vec<_>, _>>()?;
    let mut out = with_actions(conn, &runs, zone).await?;
    for ((json, run), row) in out.iter_mut().zip(&runs).zip(rows) {
        json["keyed"] = json!(run.context.get("keyed").and_then(params::boolean) == Some(true));
        // The scopes a run sent outside input, or started by a limited
        // client's changes, was limited to; null otherwise.
        json["limited_to"] = json!(run.context.as_object().and_then(super::agent::limited_to));
        // `{id, name}` of the client whose changes started the run.
        json["started_by"] = run
            .context
            .get("started_by_client")
            .cloned()
            .unwrap_or(Value::Null);
        let started_by: Option<String> = row.try_get("started_by")?;
        json["asked_by"] = json!(started_by.as_deref().and_then(workflows::asked_by));
        json["ran_on"] = run.context.get("ran_on").cloned().unwrap_or(Value::Null);
        // The tokens its model calls reported (`usage::add`); null for a run
        // that reached no model.
        let resumed = run.context.get(agent::RESUMED).is_some();
        let first = run.context.get("retry_of").filter(|_| resumed);
        json["usage"] = match first {
            Some(first) => super::usage::of_both(conn, run.id, first).await?,
            None => row.try_get::<Option<Value>, _>("usage")?,
        }
        .unwrap_or(Value::Null);
        json["asks"] = json!(row.try_get::<bool, _>("asks")?);
        // `retry_of` names the first run that failed, on each retry of it.
        // `retrying` is set on a failed run while its automatic retry waits.
        // Not on one that continues a run: the lists leave that one out.
        let retry_of = run.context.get("retry_of").filter(|_| !resumed);
        json["retry_of"] = retry_of.cloned().unwrap_or(Value::Null);
        json["nothing_new"] =
            json!(run.status == RunStatus::Done && whats_new::found_nothing(&run.context));
        // On both runs of a retry that went on after the finished steps: the
        // number of its first step.
        json["went_on_from"] = run
            .context
            .get(agent::WENT_ON)
            .cloned()
            .unwrap_or(Value::Null);
        json["retrying"] = json!(run.context.get("retrying") == Some(&Value::Bool(true)));
    }
    Ok(out)
}

/// Each run spends the user's model key.
pub(crate) fn rate_limited(state: &AppState, user: Uuid) -> Result<(), ApiError> {
    if state
        .rate_limits
        .exceeded_for("ai/runs", None, Some(user), RATE, RATE_WINDOW)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests. Try again in a minute.",
        ));
    }
    Ok(())
}

/// Which runs [`fail_stale`] looks at.
pub(crate) enum Stale {
    Run(Uuid),
    /// Every run of this workflow.
    Workflow(Uuid),
    /// Every run of every workflow, and every run whose device may be gone
    /// while its row holds the text it read (`relied::TEXT_KEY`).
    Unwatched,
}

/// Fails the runs left `running` for longer than a run's job may take, and
/// says whether there were any. A workflow's run is left alone while its job
/// is in the queue, waiting or taken no longer ago than a job may run: the
/// scheduler looks at every such run each minute, the time counts from when
/// the run was made, and the queue ends that job's run itself
/// (`agent::discarded`). Nothing else ends a run whose job is gone, or whose
/// job stays taken because the queue could not save how it ended. A run a
/// device drives has no job; its time counts from its last request, and one
/// with a task that waits gets 5 minutes more, in which `agent::settle_stale`
/// makes it. A browser task has its own limits (`browser::sweep`).
pub(crate) async fn fail_stale(conn: &mut PgConnection, which: Stale) -> Result<bool, sqlx::Error> {
    let (scope, id) = match which {
        Stale::Run(id) => ("id = $5", Some(id)),
        Stale::Workflow(id) => ("workflow_id = $5", Some(id)),
        Stale::Unwatched => (
            "(workflow_id IS NOT NULL OR context ? 'records_text')",
            None,
        ),
    };
    let now = time::now();
    let job_limit = TimeDelta::from_std(crate::jobs::timeout(crate::jobs::AI_RUN))
        .unwrap_or(TimeDelta::minutes(STALE_AFTER_MINUTES))
        + JOB_MARGIN;
    // Nobody made a request for a workflow's run.
    let sql = format!(
        "UPDATE ai_runs SET status = 'failed', updated_at = $1, failure = $4, error = CASE \
         WHEN workflow_id IS NULL THEN 'The request took too long and was stopped.' \
         ELSE 'The run stopped before it finished.' END \
         WHERE {scope} AND status = 'running' AND NOT context ? 'browser' AND CASE \
         WHEN context @> '{{\"device_loop\": true}}' THEN updated_at ELSE created_at END < $2 \
         AND NOT ({} AND updated_at > $2 - interval '5 minutes') \
         AND (workflow_id IS NULL OR NOT EXISTS (SELECT 1 FROM queue_jobs q \
         WHERE q.kind = '{}' AND q.args ->> 'run_id' = ai_runs.id::text AND q.failed_at IS NULL \
         AND (q.claimed_at IS NULL OR q.claimed_at > $3))) \
         RETURNING id",
        super::near_tasks::WAITS,
        crate::jobs::AI_RUN
    );
    let mut query = sqlx::query_scalar(&sql)
        .bind(now)
        .bind(now - TimeDelta::minutes(STALE_AFTER_MINUTES))
        .bind(now - job_limit)
        .bind(workflows::said_failure("", now));
    if let Some(id) = id {
        query = query.bind(id);
    }
    let stopped: Vec<Uuid> = query.fetch_all(&mut *conn).await?;
    for run in &stopped {
        agent::forget_sealed_text(conn, *run).await?;
        let interrupted: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $1 \
             AND args ->> 'run_id' = $2::text AND args ? $3)",
        )
        .bind(crate::jobs::AI_RUN)
        .bind(run)
        .bind(crate::queue::SERVER_STOPPED)
        .fetch_one(&mut *conn)
        .await?;
        if interrupted {
            workflows::retry_later(conn, *run, true).await?;
            workflows::tell_no_retry(conn, *run).await?;
        }
        workflows::ended(conn, *run).await?;
    }
    Ok(!stopped.is_empty())
}

/// `runs.find(id)`: the user's runs in this workspace.
async fn find(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    id: &str,
) -> Result<AiRun, ApiError> {
    found(conn, user, account, id, "").await
}

/// [`find`] for a conversation the user can read and reply to. A workflow's
/// run is not one: a reply would start an attended run in it.
async fn find_conversation(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    id: &str,
) -> Result<AiRun, ApiError> {
    found(conn, user, account, id, "AND workflow_id IS NULL").await
}

async fn found(
    conn: &mut PgConnection,
    user: Uuid,
    account: Uuid,
    id: &str,
    filter: &str,
) -> Result<AiRun, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM ai_runs WHERE user_id = $1 AND account_id = $2 AND id = $3 {filter}"
    ))
    .bind(user)
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// `GET /ai/runs`: the latest conversations, each by its first run, with how
/// many runs it holds and `failed` when its latest run did. Workflow runs are
/// listed with their workflow instead, and a booking request's run, which only
/// holds its proposed event, not at all.
async fn index(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let roots: Vec<AiRun> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM ai_runs WHERE user_id = $1 AND account_id = $2 \
         AND id = conversation_id AND workflow_id IS NULL AND NOT context ? $3 \
         ORDER BY created_at DESC LIMIT 50"
    ))
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(crate::public_form::booking::RUN_KEY)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = roots.iter().map(|r| r.id).collect();
    let counts: Vec<(Uuid, i64, bool)> = sqlx::query_as(
        "SELECT conversation_id, COUNT(*), \
           (array_agg(status ORDER BY created_at DESC, id DESC))[1] = 'failed' \
         FROM ai_runs WHERE user_id = $1 AND account_id = $2 \
         AND conversation_id = ANY($3) GROUP BY conversation_id",
    )
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let counts: HashMap<Uuid, (i64, bool)> = counts
        .into_iter()
        .map(|(conversation, runs, failed)| (conversation, (runs, failed)))
        .collect();
    // How many of each conversation's changes stand at each status, and how
    // many notifications it `sent`, which are no change, and how many
    // instructions the member `kept`.
    let statuses: Vec<(Uuid, String, i64)> = sqlx::query_as(
        "SELECT r.conversation_id, \
           CASE WHEN a.status = 'applied' AND a.tool = $4 THEN 'sent' \
            WHEN a.status = 'rejected' AND a.tool = ANY($5) THEN 'kept' ELSE a.status END, \
           COUNT(*) FROM ai_actions a \
         JOIN ai_runs r ON r.id = a.ai_run_id WHERE r.user_id = $1 AND r.account_id = $2 \
         AND r.conversation_id = ANY($3) AND a.moved_with IS NULL GROUP BY 1, 2",
    )
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(&ids)
    .bind(super::workspace::NOTIFY_ME)
    .bind([super::old_instructions::TOOL, super::fact_doubts::TOOL])
    .fetch_all(&mut *conn)
    .await?;
    let mut outcomes: HashMap<Uuid, serde_json::Map<String, Value>> = HashMap::new();
    for (conversation, status, count) in statuses {
        outcomes
            .entry(conversation)
            .or_default()
            .insert(status, json!(count));
    }
    Ok(Json(
        roots
            .iter()
            .map(|run| {
                let mut out = run.json(ctx.zone, false);
                let count = counts.get(&run.id);
                out.insert("runs".into(), json!(count.map(|(runs, _)| runs)));
                if count.is_some_and(|(_, failed)| *failed) {
                    out.insert("failed".into(), json!(true));
                }
                out.insert(
                    "outcomes".into(),
                    Value::Object(outcomes.remove(&run.id).unwrap_or_default()),
                );
                Value::Object(out)
            })
            .collect(),
    ))
}

/// `GET /ai/runs/:id`: a run left running too long is marked failed first.
async fn show(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    // A fixed step's run reached no model, so its owner reads it with AI off.
    if !ctx.user.ai_enabled {
        let fixed = match Uuid::parse_str(&id) {
            Ok(run) => {
                sqlx::query_scalar(&format!(
                    "SELECT EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = $1 AND r.user_id = $2 \
                     AND r.account_id = $3 AND r.workflow_id IS NOT NULL AND {})",
                    fixed_step::RUN_IS_FIXED
                ))
                .bind(run)
                .bind(ctx.user.id)
                .bind(ctx.account.id)
                .fetch_one(&mut *tx)
                .await?
            }
            Err(_) => false,
        };
        if !fixed {
            require_ai_enabled(&ctx.user)?;
        }
    }
    let mut run = find(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    if fail_stale(&mut tx, Stale::Run(run.id)).await? {
        run = find(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    }
    let mut out = with_actions(&mut tx, std::slice::from_ref(&run), ctx.zone).await?;
    tx.commit().await?;
    Ok(Json(out.pop().unwrap_or_default()))
}

/// `POST /ai/runs/:id/cancel`: stops a running run. The agent notices
/// between pieces of the model's reply or before its next tool call, not
/// while it waits for the reply to start. Changes it
/// already proposed or saved stay. A run that has ended is answered as it is.
async fn cancel(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let mut run = find(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    if browser::stop(&mut tx, &ctx, run.id).await? {
        let out = answer(&mut tx, run.id, ctx.zone).await?;
        tx.commit().await?;
        return Ok(Json(out));
    }
    let stopped = sqlx::query(
        "UPDATE ai_runs SET status = 'cancelled', updated_at = $2 \
         WHERE id = $1 AND status = 'running'",
    )
    .bind(run.id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    if stopped.rows_affected() > 0 {
        agent::forget_sealed_text(&mut tx, run.id).await?;
        run.status = RunStatus::Cancelled;
        // The reply may be one that was held until now.
        run.reply = sqlx::query_scalar("SELECT reply FROM ai_runs WHERE id = $1")
            .bind(run.id)
            .fetch_one(&mut *tx)
            .await?;
    }
    let mut out = with_actions(&mut tx, std::slice::from_ref(&run), ctx.zone).await?;
    tx.commit().await?;
    Ok(Json(out.pop().unwrap_or_default()))
}

/// `POST /ai/runs/:id/tool_calls`: `{ calls: [{ id, name, arguments }] }`
/// of a run one of the member's devices drives, answered `{ results: [{ id,
/// content, is_error }] }` as a server run's calls are.
async fn tool_calls(
    ctx: Ctx<DeviceLoopController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let run = {
        let mut conn = state.pool.acquire().await?;
        let run = find(&mut conn, ctx.user.id, ctx.account.id, &id).await?;
        runner_drives(&mut conn, &ctx, run.id).await?;
        run
    };
    // Tool steps reach no model, so they run with AI turned off.
    if !run.context.as_object().is_some_and(agent::model_free) {
        require_ai_enabled(&ctx.user)?;
    }
    if super::device_asks::on_device(&run.context) {
        return Err(params::invalid(&[
            "This run's changes are sent encrypted".to_string()
        ]));
    }
    let calls = params
        .get("calls")
        .and_then(Value::as_array)
        .ok_or_else(|| params::invalid(&["Calls must be a list".to_string()]))?;
    let results = agent::device_calls(&state.pool, run.id, calls).await?;
    Ok(Json(json!({ "results": results })))
}

/// A runner reaches only the runs it started itself.
async fn runner_drives(
    conn: &mut PgConnection,
    ctx: &Ctx<DeviceLoopController>,
    run: Uuid,
) -> Result<(), ApiError> {
    if !ctx.session.runner() {
        return Ok(());
    }
    let mine: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_runs WHERE id = $1 \
         AND context->'ran_on'->>'session_id' = $2::text)",
    )
    .bind(run)
    .bind(ctx.session.id.to_string())
    .fetch_one(&mut *conn)
    .await?;
    if mine {
        Ok(())
    } else {
        Err(ApiError::not_found())
    }
}

/// `POST /ai/runs/:id/finish`: `{ reply, failed, error, failure }` from the device
/// that drove the run, which ends it as the server's loop ends one.
async fn finish(
    ctx: Ctx<DeviceLoopController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let run = {
        let mut conn = state.pool.acquire().await?;
        let run = find(&mut conn, ctx.user.id, ctx.account.id, &id).await?;
        runner_drives(&mut conn, &ctx, run.id).await?;
        run
    };
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        reply: Option<Value>,
        #[serde(deserialize_with = "super::flag")]
        failed: bool,
        error: Option<Value>,
        failure: Value,
        /// The model that the device called takes no pictures.
        #[serde(deserialize_with = "super::flag")]
        pictures_unseen: bool,
    }
    let sent: Sent = params.parse()?;
    // What the model said of an encrypted selection is not kept.
    let sealed = super::device_asks::on_device(&run.context);
    agent::device_finish(
        &state.pool,
        run.id,
        sent.reply
            .as_ref()
            .and_then(Value::as_str)
            .filter(|_| !sealed),
        sent.failed,
        sent.error.as_ref().and_then(Value::as_str),
        &sent.failure,
        sent.pictures_unseen,
    )
    .await?;
    let mut conn = state.pool.acquire().await?;
    let run = find(&mut conn, ctx.user.id, ctx.account.id, &id).await?;
    let mut out = with_actions(&mut conn, std::slice::from_ref(&run), ctx.zone).await?;
    Ok(Json(out.pop().unwrap_or_default()))
}

/// `POST /ai/runs/:id/forget_reply`: clears the reply and the lists and
/// buttons beside it of an "Ask about this" run that has ended, once the app
/// saved the answer in a sealed comment.
async fn forget_reply(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let run = find(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    if !agent::is_light(&run.context) {
        return Err(params::invalid(&[
            "Only an Ask about this run's reply can be forgotten".to_string(),
        ]));
    }
    let cleared = sqlx::query(
        "UPDATE ai_runs SET reply = NULL, blocks = '[]'::jsonb \
         WHERE id = $1 AND status <> 'running'",
    )
    .bind(run.id)
    .execute(&mut *tx)
    .await?;
    if cleared.rows_affected() == 0 {
        return Err(params::invalid(&["This run is still going".to_string()]));
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /ai/runs/:id/dismiss_question`: takes the run's question out of
/// Needs you, unanswered. `updated_at` stays, because it orders the runs that
/// ended. The triggers send `working` only for a changed status, so this
/// sends it for the row that no longer needs an answer.
async fn dismiss_question(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let run = find(&mut conn, ctx.user.id, ctx.account.id, &id).await?;
    let dismissed = sqlx::query(
        "WITH dismissed AS (UPDATE ai_runs SET question = question || '{\"dismissed\": true}'::jsonb \
         WHERE id = $1 AND status = 'done' AND jsonb_typeof(question) = 'object' \
         RETURNING account_id, user_id) \
         SELECT pg_notify($2, json_build_object('kind', 'working', 'account', account_id, \
         'user', user_id)::text) FROM dismissed",
    )
    .bind(run.id)
    .bind(live::CHANNEL)
    .execute(&mut *conn)
    .await?;
    if dismissed.rows_affected() == 0 {
        return Err(params::invalid(&["This run asked no question".to_string()]));
    }
    member_questions::dismissed(&mut conn, run.id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /ai/runs/:id/sheet`: a press on the sheet of the run's answer.
/// Answers the sheet as it is then.
async fn press_sheet(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let run = find_conversation(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    let sent: Value = params.parse()?;
    let sheet = sheet::pressed(&mut tx, run.id, &sent, ctx.zone).await?;
    tx.commit().await?;
    Ok(Json(sheet))
}

/// `GET /ai/which_person`: the member's entries in the note `page_id` with a
/// name that fits several people: whom it can mean, or who was chosen.
async fn which_people(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Vec<Value>>, ApiError> {
    let page = params.get("page_id").map(params::to_s).unwrap_or_default();
    let page = Uuid::parse_str(&page).map_err(|_| ApiError::not_found())?;
    let mut conn = state.pool.acquire().await?;
    let who = (ctx.account.id, ctx.user.id);
    Ok(Json(which_person::of_page(&mut conn, who, page).await?))
}

/// `POST /ai/runs/:id/which_person`: the member's answer for such a name of
/// the run's entry, or null to take it back. Answers the entry as it is then.
async fn which_person_chosen(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let run = find_conversation(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    let sent: Value = params.parse()?;
    let by = (run.id, ctx.user.id, ctx.account.id);
    let ws = tasks::Ws::of(&ctx);
    let (answer, events) = Box::pin(which_person::pressed(&mut tx, by, &ws, &sent)).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(answer))
}

/// `GET /ai/runs/:id/conversation`: the latest runs of the conversation,
/// oldest first, or with `before` those before that run. The first has
/// `earlier`, how many runs come before it, unless there are none.
async fn conversation(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Vec<Value>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let run = find_conversation(&mut conn, ctx.user.id, ctx.account.id, &id).await?;
    let before = match params.get("before").filter(|b| params::present(b)) {
        Some(id) => {
            let id = params::to_s(id);
            let before = find_conversation(&mut conn, ctx.user.id, ctx.account.id, &id).await?;
            Some((before.created_at, before.id))
        }
        None => None,
    };
    let mut runs: Vec<AiRun> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM ai_runs WHERE user_id = $1 AND account_id = $2 \
         AND conversation_id = $3 AND ($4::timestamp IS NULL OR (created_at, id) < ($4, $5)) \
         ORDER BY created_at DESC, id DESC LIMIT {CONVERSATION_PAGE}"
    ))
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .bind(run.conversation_id)
    .bind(before.map(|b| b.0))
    .bind(before.map(|b| b.1))
    .fetch_all(&mut *conn)
    .await?;
    runs.reverse();
    let mut out = with_actions(&mut conn, &runs, ctx.zone).await?;
    if let (Some(first), Some(oldest)) = (out.first_mut(), runs.first()) {
        let earlier: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM ai_runs WHERE user_id = $1 AND account_id = $2 \
             AND conversation_id = $3 AND (created_at, id) < ($4, $5)",
        )
        .bind(ctx.user.id)
        .bind(ctx.account.id)
        .bind(run.conversation_id)
        .bind(oldest.created_at)
        .bind(oldest.id)
        .fetch_one(&mut *conn)
        .await?;
        if earlier > 0 {
            first["earlier"] = json!(earlier);
        }
    }
    Ok(Json(out))
}

/// `params.fetch(:context, {}).permit(...)`.
fn permitted(context: Option<&Value>) -> Map<String, Value> {
    let Some(Value::Object(sent)) = context else {
        return Map::new();
    };
    let mut kept = Map::new();
    for (key, value) in sent {
        if key == "destinations" {
            if let Some(kept_destinations) = destinations(value) {
                kept.insert(key.clone(), kept_destinations);
            }
            continue;
        }
        if key == "labels" {
            if let Some(kept_labels) = labels(value) {
                kept.insert(key.clone(), kept_labels);
            }
            continue;
        }
        if key == member_memory::PICKED {
            if let Some(kept_sections) = member_memory::permitted(value) {
                kept.insert(key.clone(), kept_sections);
            }
            continue;
        }
        if key == saved_views::CONTEXT {
            if let Some(kept_views) = saved_views::permitted(value) {
                kept.insert(key.clone(), kept_views);
            }
            continue;
        }
        if key == "found_notes" {
            if let Some(kept_notes) = found_notes(value) {
                kept.insert(key.clone(), kept_notes);
            }
            continue;
        }
        let keep = if key == "file_autonomy" {
            value.as_str().is_some_and(|v| FILE_AUTONOMY.contains(&v))
        } else if CONTEXT_SCALARS.contains(&key.as_str()) {
            params::scalar(value)
        } else if CONTEXT_LISTS.contains(&key.as_str()) {
            value
                .as_array()
                .is_some_and(|items| items.iter().all(params::scalar))
        } else {
            false
        };
        if keep {
            kept.insert(key.clone(), value.clone());
        }
    }
    kept
}

/// The first `DESTINATIONS_LIMIT` well-formed destinations sent, each
/// title on one line and cut to `DESTINATION_TITLE_LIMIT` characters.
fn destinations(sent: &Value) -> Option<Value> {
    let uuid = |v: Option<&Value>| {
        v.and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s.trim()).ok())
    };
    let line = |title: &str| -> String {
        let words: Vec<&str> = title.split_whitespace().collect();
        words
            .join(" ")
            .chars()
            .take(DESTINATION_TITLE_LIMIT)
            .collect()
    };
    let kept: Vec<Value> = sent
        .as_array()?
        .iter()
        .filter_map(|d| {
            let id = uuid(d.get("id"))?;
            let title = line(d.get("title")?.as_str()?);
            let mut kept = filing_places::permitted(d, line);
            kept.insert("id".into(), json!(id.to_string()));
            kept.insert("title".into(), json!(title));
            let parent = uuid(d.get("parent_id")).map(|p| p.to_string());
            kept.insert("parent_id".into(), json!(parent));
            (!title.is_empty()).then_some(Value::Object(kept))
        })
        .take(DESTINATIONS_LIMIT)
        .collect();
    (!kept.is_empty()).then_some(Value::Array(kept))
}

/// The notes a device found for a search-first question where notes are
/// end-to-end encrypted: the first `ask::FOUND_LIMIT` well-formed ones, each
/// title on one line and each text cut as the server cuts its own.
fn found_notes(sent: &Value) -> Option<Value> {
    let limit = usize::try_from(super::ask::FOUND_LIMIT).unwrap_or(0);
    let kept: Vec<Value> = sent
        .as_array()?
        .iter()
        .filter_map(|note| {
            let id = Uuid::parse_str(note.get("id")?.as_str()?.trim()).ok()?;
            let title: String = note
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(DESTINATION_TITLE_LIMIT)
                .collect();
            let text: String = note
                .get("text")?
                .as_str()?
                .chars()
                .take(super::ask::FOUND_CHARS)
                .collect();
            Some(json!({ "id": id.to_string(), "title": title, "text": text }))
        })
        .take(limit)
        .collect();
    (!kept.is_empty()).then_some(Value::Array(kept))
}

/// The first `LABELS_LIMIT` string labels sent, each on one line and cut to
/// `LABEL_LIMIT` characters.
fn labels(sent: &Value) -> Option<Value> {
    let kept: Map<String, Value> = sent
        .as_object()?
        .iter()
        .filter(|(reference, _)| reference.len() <= REFERENCE_LIMIT)
        .filter_map(|(reference, label)| {
            let label: String = label
                .as_str()?
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(LABEL_LIMIT)
                .collect();
            (!label.is_empty()).then(|| (reference.clone(), json!(label)))
        })
        .take(LABELS_LIMIT)
        .collect();
    (!kept.is_empty()).then_some(Value::Object(kept))
}

/// A reply's context: what the user has selected or open now, with the
/// kind of run from the conversation's first message. The time zone and the
/// host agreed to are the first message's too, unless the reply names its own.
fn follow_up_context(first: &Value, sent: Map<String, Value>) -> Map<String, Value> {
    let mut context: Map<String, Value> = sent
        .into_iter()
        .filter(|(key, _)| !CONTEXT_OF_CONVERSATION.contains(&key.as_str()))
        .collect();
    for key in CONTEXT_OF_CONVERSATION {
        if let Some(value) = first.get(*key) {
            context.insert((*key).into(), value.clone());
        }
    }
    for key in [AGREED_HOST, "timezone"] {
        if let Some(value) = first.get(key) {
            context.entry(key).or_insert_with(|| value.clone());
        }
    }
    context
}

/// Drops a journal entry the run's tasks could not link to: a page that is
/// not the workspace's, or an anchor that is not a stamp. The run goes on
/// without it, so its tasks are still made.
async fn journal_entry(
    conn: &mut PgConnection,
    account: Uuid,
    context: &mut Map<String, Value>,
) -> Result<(), ApiError> {
    let page = context
        .get("journal_page_id")
        .and_then(|p| Uuid::parse_str(&params::to_s(p)).ok());
    let known = match page {
        Some(page) => {
            sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM pages WHERE account_id = $1 AND id = $2)",
            )
            .bind(account)
            .bind(page)
            .fetch_one(&mut *conn)
            .await?
        }
        None => false,
    };
    let anchor = context
        .get("journal_anchor")
        .and_then(tasks::anchor_param)
        .filter(|a| tasks::valid_anchor(a));
    context.remove("journal_page_id");
    context.remove("journal_anchor");
    if known && let Some(page) = page {
        context.insert("journal_page_id".into(), json!(page.to_string()));
        if let Some(anchor) = anchor {
            context.insert("journal_anchor".into(), json!(anchor));
        }
    }
    Ok(())
}

/// Drops `answers` unless it is a run of the conversation replied in.
async fn answers(
    conn: &mut PgConnection,
    conversation: Option<&AiRun>,
    context: &mut Map<String, Value>,
) -> Result<(), ApiError> {
    let sent = context
        .remove(ANSWERS)
        .and_then(|id| Uuid::parse_str(&params::to_s(&id)).ok());
    let (Some(id), Some(conversation)) = (sent, conversation) else {
        return Ok(());
    };
    let known: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_runs WHERE id = $1 AND conversation_id = $2)",
    )
    .bind(id)
    .bind(conversation.conversation_id)
    .fetch_one(&mut *conn)
    .await?;
    if known {
        context.insert(ANSWERS.into(), json!(id.to_string()));
    }
    Ok(())
}

/// Drops a `sent_id` that is no uuid, or that a retry names, as a retry is a
/// run of its own. Answers the run of `conversation` that `user` already made
/// with it. A second request with the same id waits here for the first.
async fn already_sent(
    conn: &mut PgConnection,
    user: Uuid,
    conversation: Option<&AiRun>,
    retries: bool,
    context: &mut Map<String, Value>,
) -> Result<Option<Uuid>, ApiError> {
    let sent = context
        .remove(SENT_ID)
        .filter(|_| !retries)
        .and_then(|id| Uuid::parse_str(&params::to_s(&id)).ok());
    let Some(id) = sent else { return Ok(None) };
    context.insert(SENT_ID.into(), json!(id.to_string()));
    let Some(conversation) = conversation else {
        return Ok(None);
    };
    client_ids::xact_lock(conn, &format!("ai-reply:{user}:{id}")).await?;
    Ok(sqlx::query_scalar(
        "SELECT id FROM ai_runs WHERE conversation_id = $1 AND user_id = $2 \
         AND context ->> 'sent_id' = $3 ORDER BY created_at, id LIMIT 1",
    )
    .bind(conversation.conversation_id)
    .bind(user)
    .bind(id.to_string())
    .fetch_optional(&mut *conn)
    .await?)
}

/// Keeps `quick_task_ids` only in a capture run, in the order sent, with null
/// for one that is no task of the workspace now, so that each keeps its
/// line's place. A retry has those of the first run, as it isn't sent them.
async fn quick_tasks(
    conn: &mut PgConnection,
    account: Uuid,
    retry_of: Option<Uuid>,
    context: &mut Map<String, Value>,
) -> Result<(), ApiError> {
    let mut sent = context.remove("quick_task_ids");
    if let Some(first) = retry_of {
        sent = sqlx::query_scalar("SELECT context -> 'quick_task_ids' FROM ai_runs WHERE id = $1")
            .bind(first)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
    } else if context.get("capture").and_then(params::boolean) != Some(true) {
        return Ok(());
    }
    let sent: Vec<Option<Uuid>> = super::workspace::array(sent.as_ref())
        .iter()
        .map(|id| Uuid::parse_str(&params::to_s(id)).ok())
        .collect();
    if sent.is_empty() {
        return Ok(());
    }
    let known: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)")
            .bind(account)
            .bind(&sent)
            .fetch_all(&mut *conn)
            .await?;
    let kept: Vec<Option<Uuid>> = sent
        .into_iter()
        .map(|id| id.filter(|id| known.contains(id)))
        .collect();
    context.insert("quick_task_ids".into(), json!(kept));
    Ok(())
}

/// The app made tasks from the checkbox lines of the entry that the run reads.
async fn entry_read(
    conn: &mut PgConnection,
    context: &Map<String, Value>,
) -> Result<(), sqlx::Error> {
    let quick = super::workspace::array(context.get("quick_task_ids")).len();
    let text = |key: &str| context.get(key).and_then(Value::as_str);
    let page = text("journal_page_id").and_then(|p| Uuid::parse_str(p).ok());
    if quick > 0
        && let (Some(page), Some(anchor)) = (page, text("journal_anchor"))
    {
        journal::captured(conn, (page, anchor), true, quick).await?;
    }
    Ok(())
}

/// Keeps `written_at` as the API answers times, and as `now` when the
/// device's clock is ahead. One that is not a time is a 422.
fn written_at(
    context: &mut Map<String, Value>,
    now: NaiveDateTime,
    zone: Tz,
) -> Result<(), ApiError> {
    let Some(sent) = context.remove("written_at").filter(|at| !at.is_null()) else {
        return Ok(());
    };
    let at = sent
        .as_str()
        .and_then(|at| time::parse_time(at, zone))
        .ok_or_else(|| params::invalid(&["Written at must be an ISO 8601 time".to_string()]))?
        .min(now);
    context.insert("written_at".into(), json!(time::json(at, zone)));
    Ok(())
}

fn refused(message: &str) -> Response {
    (StatusCode::CONFLICT, Json(json!({ "error": message }))).into_response()
}

/// SQL for whether a service was called for the action `a` and nobody knows
/// whether it made the change. Dismissing the change keeps this: the member
/// is told to dismiss one that is already there.
const CALLED: &str = "a.send_started_at IS NOT NULL";

/// SQL: whether a step of the workflow run `r`, which a retry by hand would do
/// again from the first, or a run in the channels, called something outside in
/// a way that no change shows ([`agent::CALLED_SERVICE`]).
const STEP_CALLED: &str =
    "(r.context ? 'called_service' AND r.context ?| array['steps', 'channel'])";

/// Whether run `table` made changes that are in place or about to be, or
/// that a service may have made.
fn changed_sql(table: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM ai_actions a WHERE a.ai_run_id = {table}.id \
         AND (a.status = 'applied' OR {CALLED} OR (a.status = 'proposed' AND {})))",
        agent::auto_apply_sql()
    )
}

/// Whether another try of the same request as run `r` runs, ended well or
/// made changes. Every retry names the first run that failed in `retry_of`,
/// also the retry of a retry.
fn tried_again_sql() -> String {
    format!(
        "EXISTS (SELECT 1 FROM ai_runs t WHERE t.id <> r.id AND t.user_id = r.user_id \
         AND (t.id = coalesce(r.context ->> 'retry_of', r.id::text)::uuid \
           OR (t.context ? 'retry_of' \
             AND t.context ->> 'retry_of' = coalesce(r.context ->> 'retry_of', r.id::text))) \
         AND (t.status IN ('running', 'done') OR {}))",
        changed_sql("t")
    )
}

/// Refuses to run again (`retries`) a run that did not fail, or whose
/// changes, or those of another try of it, are in place or may still come,
/// because the new run would make them twice. The run named is one of this
/// member's, of `workflow` or of no workflow. Answers the first run that
/// failed, for the new run's `retry_of`, after the run named.
pub(crate) async fn may_repeat(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    workflow: Option<Uuid>,
    retries: Option<&Value>,
) -> Result<Option<(Uuid, Uuid)>, ApiError> {
    let Some(run) = retries.filter(|id| params::present(id)) else {
        return Ok(None);
    };
    let run = Uuid::parse_str(&params::to_s(run)).map_err(|_| ApiError::not_found())?;
    let first: Option<Uuid> = sqlx::query_scalar(
        "SELECT coalesce(context ->> 'retry_of', id::text)::uuid FROM ai_runs \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 \
         AND workflow_id IS NOT DISTINCT FROM $4",
    )
    .bind(run)
    .bind(account)
    .bind(user)
    .bind(workflow)
    .fetch_optional(&mut *conn)
    .await?;
    let first = first.ok_or_else(ApiError::not_found)?;
    // Requests for any try of one run wait for each other here, so the
    // second sees the run that the first one made. The lock has the first
    // run's id, which every try keeps also once that run is deleted.
    client_ids::xact_lock(conn, &format!("ai-retry:{first}")).await?;
    sqlx::query("SELECT 1 FROM ai_runs WHERE id = ANY($1) ORDER BY id FOR UPDATE")
        .bind([first, run])
        .execute(&mut *conn)
        .await?;
    type Row = (RunStatus, bool, bool, bool, bool);
    let (status, waits, changed, called, tried): Row = sqlx::query_as(&format!(
        "SELECT r.status, r.context ? 'retrying', {}, {STEP_CALLED}, {} FROM ai_runs r WHERE r.id = $1",
        changed_sql("r"),
        tried_again_sql()
    ))
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if status == RunStatus::Failed && changed {
        let actions = actions::of_runs(conn, &[run]).await?;
        if let Some(message) = actions.iter().find_map(|(_, action)| action.called()) {
            return Err(ApiError::new(StatusCode::CONFLICT, message));
        }
    }
    let refusal = if status != RunStatus::Failed {
        "Only a failed run can be tried again."
    } else if changed {
        "This run already made changes, so it can't be tried again."
    } else if called {
        "This run may already have changed something, so it can't be tried again."
    } else if waits || tried {
        "This run was already tried again."
    } else {
        return Ok(Some((run, first)));
    };
    Err(ApiError::new(StatusCode::CONFLICT, refusal))
}

/// `POST /ai/runs`: saves the run and starts it off the request, so the
/// client polls it. A reply names `conversation_id` and keeps its context.
/// One sent again with the same `sent_id` is answered with the run it made.
async fn create(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    require_ai_enabled(&ctx.user)?;
    rate_limited(&state, ctx.user.id)?;
    let mut tx = state.pool.begin().await?;
    let Some(provider) = providers::chosen(&mut tx, ctx.user.id).await? else {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Add an AI provider in Settings > Models and tools first.",
        ));
    };
    // A local model is called by the device that asked, which drives the
    // run through `tool_calls` and `finish`; the server never calls it.
    let stored = providers::load(&mut tx, provider).await?;
    let local = stored.as_ref().is_some_and(|p| p.local);
    if local && !ctx.session.app() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Your model is a local one, which only the app can use.",
        ));
    }
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        #[serde(deserialize_with = "super::stripped")]
        prompt: String,
        conversation_id: Option<Value>,
        context: Option<Value>,
        retries: Option<Value>,
        after_sign_in: Option<Value>,
        #[serde(deserialize_with = "super::flag")]
        seals_left_off: bool,
        #[serde(deserialize_with = "super::flag")]
        runs_browser_tasks: bool,
        #[serde(deserialize_with = "super::flag")]
        opens_pictures: bool,
    }
    let Sent {
        prompt,
        conversation_id,
        context,
        retries,
        after_sign_in,
        seals_left_off,
        runs_browser_tasks,
        opens_pictures,
    } = params.parse()?;
    let retry_of = may_repeat(
        &mut tx,
        (ctx.account.id, ctx.user.id),
        None,
        retries.as_ref(),
    )
    .await?
    .map(|(_, first)| first);
    if prompt.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Ask something first.",
        ));
    }
    let conversation = match conversation_id.filter(params::present) {
        Some(id) => {
            Some(find_conversation(&mut tx, ctx.user.id, ctx.account.id, &params::to_s(&id)).await?)
        }
        None => None,
    };
    let mut context = permitted(context.as_ref());
    if let Some(run) = already_sent(
        &mut tx,
        ctx.user.id,
        conversation.as_ref(),
        retry_of.is_some(),
        &mut context,
    )
    .await?
    {
        let out = answer(&mut tx, run, ctx.zone).await?;
        tx.commit().await?;
        return Ok(Json(out).into_response());
    }
    let again = sign_in_offer::may_ask_again(
        &mut tx,
        (ctx.account.id, ctx.user.id),
        conversation.as_ref().map(|c| c.conversation_id),
        after_sign_in.as_ref(),
    )
    .await?;
    if let Some(conversation) = &conversation {
        let running: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM ai_runs \
             WHERE conversation_id = $1 AND user_id = $2 AND status = 'running')",
        )
        .bind(conversation.conversation_id)
        .bind(ctx.user.id)
        .fetch_one(&mut *tx)
        .await?;
        if running {
            return Ok(refused("The last answer is still being written."));
        }
        context = follow_up_context(&conversation.context, context);
    }
    if let Some(why) = stored.and_then(|p| agent::not_allowed(&context, &p.host())) {
        return Ok(refused(why));
    }
    journal_entry(&mut tx, ctx.account.id, &mut context).await?;
    answers(&mut tx, conversation.as_ref(), &mut context).await?;
    sheet::still_there(&mut tx, &context).await?;
    quick_tasks(&mut tx, ctx.account.id, retry_of, &mut context).await?;
    if retry_of.is_none() {
        entry_read(&mut tx, &context).await?;
    }
    pictures::keep(&mut tx, retry_of, &mut context).await?;
    if context.get("capture").and_then(params::boolean) != Some(true) {
        context.remove("destinations");
        context.remove("written_at");
    }
    written_at(&mut context, time::now(), ctx.zone)?;
    if let Some(selection) = context.get("selection") {
        let cut: String = params::to_s(selection)
            .chars()
            .take(SELECTION_LIMIT)
            .collect();
        context.insert("selection".into(), json!(cut));
    }
    // A workspace with more than one member has no memory note, so its
    // text is not kept even for the length of the run.
    let picked = context.remove(member_memory::PICKED);
    if let Some(sent) = context.remove("memory")
        && let Some(memory) = sent.as_str().and_then(agent::cut_memory)
        && agent::alone(&mut tx, ctx.account.id).await?
    {
        context.insert("memory".into(), json!(memory));
        if let Some(picked) = picked {
            context.insert(member_memory::PICKED.into(), picked);
        }
    }
    if prompt.chars().count() > PROMPT_LIMIT {
        return Err(params::invalid(&[format!(
            "Prompt is too long (maximum is {PROMPT_LIMIT} characters)"
        )]));
    }
    if ctx.session.app() {
        context.insert(agent::IN_APP.into(), json!(true));
    }
    context.remove(suggest::RUNS_IN_APP);
    if runs_browser_tasks && ctx.session.app() {
        context.insert(suggest::RUNS_IN_APP.into(), json!(true));
    }
    if opens_pictures && ctx.session.app() {
        context.insert(pictures::OPENS.into(), json!(true));
    }
    if local {
        context.insert("device_loop".into(), json!(true));
        context.insert(left_off::SEALS.into(), json!(seals_left_off));
    }
    if let Some(first) = retry_of {
        context.insert("retry_of".into(), json!(first));
        sign_in_offer::carry(&mut tx, first, &mut context).await?;
    }
    if let Some(again) = again {
        again.mark(&mut context);
    }
    let run = insert(
        &mut tx,
        (ctx.account.id, ctx.user.id),
        provider,
        &prompt,
        context,
        conversation.as_ref().map(|c| c.conversation_id),
    )
    .await?;
    if !local {
        agent::enqueue(&mut tx, run.id).await?;
    }
    tx.commit().await?;
    if !local {
        queue::wake_now();
    }
    let mut out = run.json(ctx.zone, false);
    out.insert("actions".into(), json!([]));
    if local {
        let mut offer = agent::device_offer(&state.pool, run.id).await?;
        offer["run_id"] = json!(run.id.to_string());
        out.insert("device_loop".into(), offer);
    }
    Ok((StatusCode::ACCEPTED, Json(Value::Object(out))).into_response())
}

/// Saves a running run, which starts a conversation when given none.
async fn insert(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    provider: Uuid,
    prompt: &str,
    context: Map<String, Value>,
    conversation: Option<Uuid>,
) -> Result<AiRun, sqlx::Error> {
    let id = Uuid::new_v4();
    sqlx::query_as(&format!(
        "INSERT INTO ai_runs (id, user_id, account_id, ai_provider_id, prompt, context, \
         conversation_id, status, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'running', '[]'::jsonb, $8, $8) RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(user)
    .bind(account)
    .bind(provider)
    .bind(prompt)
    .bind(Value::Object(context))
    .bind(conversation.unwrap_or(id))
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await
}

/// An entry sent to `POST /journal`, for the AI to read.
pub(crate) struct WrittenEntry<'a> {
    pub(crate) text: &'a str,
    pub(crate) at: NaiveDateTime,
    /// The note that has its line, and the line's stamp. `None` when the app
    /// writes the line.
    pub(crate) line: Option<(Uuid, &'a str)>,
    /// Its text came from another app.
    pub(crate) shared: bool,
}

/// Starts the capture run that the app would start for `entry`. `None` when
/// the server can't make one: the entry is written all the same.
pub(crate) async fn of_entry<C: Controller>(
    conn: &mut PgConnection,
    state: &AppState,
    ctx: &Ctx<C>,
    entry: WrittenEntry<'_>,
) -> Result<Option<Uuid>, ApiError> {
    if params::strip(entry.text).chars().count() > PROMPT_LIMIT {
        return Ok(None);
    }
    let Some(provider) = reader(conn, &ctx.user).await? else {
        return Ok(None);
    };
    if rate_limited(state, ctx.user.id).is_err() {
        return Ok(None);
    }
    let run = read_entry(conn, ctx, provider.id, entry, Map::new()).await?;
    Ok(Some(run))
}

/// The provider this server can ask to read an entry of `user`'s.
async fn reader(
    conn: &mut PgConnection,
    user: &User,
) -> Result<Option<providers::Stored>, ApiError> {
    if !user.ai_enabled {
        return Ok(None);
    }
    let Some(id) = providers::chosen(conn, user.id).await? else {
        return Ok(None);
    };
    Ok(providers::load(conn, id).await?.filter(|p| !p.local))
}

/// The version of the wording that asks to send an encrypted workspace's
/// entries to a provider: `CAPTURE_TERMS` in `clients/app/src/suggest_setting.ts`.
const ENTRY_TERMS: i64 = 4;

/// What a member agreed to on the device that sends an encrypted workspace's
/// entry: the host that gets the text, and the wording's version.
pub(crate) struct Consent {
    pub(crate) host: String,
    pub(crate) terms: i64,
}

/// The provider that reads `user`'s entries, when `consent` is for it.
pub(crate) async fn agreed(
    conn: &mut PgConnection,
    user: &User,
    consent: &Consent,
) -> Result<Option<providers::Stored>, ApiError> {
    let provider = reader(conn, user).await?;
    Ok(provider.filter(|p| consent.terms == ENTRY_TERMS && p.host() == consent.host))
}

/// Starts the run that reads `entry` in a workspace whose notes are
/// encrypted. No refusal here may be a 401 or 403, for which the phone deletes
/// its token.
pub(crate) async fn of_sealed_entry<C: Controller>(
    conn: &mut PgConnection,
    state: &AppState,
    ctx: &Ctx<C>,
    entry: WrittenEntry<'_>,
    consent: &Consent,
) -> Result<Uuid, ApiError> {
    if params::strip(entry.text).chars().count() > PROMPT_LIMIT {
        return Err(params::invalid(&[format!(
            "Text is too long for the AI (maximum is {PROMPT_LIMIT} characters)"
        )]));
    }
    let Some(provider) = agreed(conn, &ctx.user, consent).await? else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "The AI provider is not the one that was agreed to.",
        ));
    };
    rate_limited(state, ctx.user.id)?;
    let mut context = Map::new();
    context.insert(AGREED_HOST.into(), json!(consent.host));
    read_entry(conn, ctx, provider.id, entry, context).await
}

async fn read_entry<C: Controller>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    provider: Uuid,
    entry: WrittenEntry<'_>,
    mut context: Map<String, Value>,
) -> Result<Uuid, ApiError> {
    if entry.shared
        && let Value::Object(outside) = Outside::elsewhere().to_context()
    {
        context.extend(outside);
    }
    let tiers = preferences::get(&ctx.account.preferences, "suggest_tiers");
    for (key, value) in [
        ("capture", json!(true)),
        ("screen", json!("capture")),
        ("written_at", json!(time::json(entry.at, ctx.zone))),
        ("timezone", json!(ctx.zone.name())),
        ("file_autonomy", tiers["file"].clone()),
    ] {
        context.insert(key.into(), value);
    }
    if let Some((page, anchor)) = entry.line {
        context.insert("journal_page_id".into(), json!(page.to_string()));
        context.insert("journal_anchor".into(), json!(anchor));
    }
    let owner = (ctx.account.id, ctx.user.id);
    let prompt = params::strip(entry.text);
    let run = insert(conn, owner, provider, prompt, context, None).await?;
    agent::enqueue(conn, run.id).await?;
    Ok(run.id)
}

/// What an ended capture run asks of whoever follows it.
pub(crate) struct Asked {
    pub(crate) workflow: Option<Uuid>,
    /// Text from outside can have asked for the workflow, so the member
    /// starts it themselves.
    pub(crate) outside: bool,
    /// The message is only a request and leaves the daily note.
    pub(crate) leaves_note: bool,
    pub(crate) prompt: String,
    pub(crate) zone: Tz,
}

pub(crate) async fn asked(conn: &mut PgConnection, run: Uuid) -> Result<Asked, sqlx::Error> {
    let (prompt, context, stored): (String, Value, Value) =
        sqlx::query_as("SELECT prompt, context, blocks FROM ai_runs WHERE id = $1")
            .bind(run)
            .fetch_one(&mut *conn)
            .await?;
    Ok(Asked {
        workflow: blocks::asked_workflow(&stored),
        outside: context
            .as_object()
            .is_some_and(|context| Outside::of_context(context).any()),
        leaves_note: blocks::leaves_note(&stored),
        prompt,
        zone: context["timezone"]
            .as_str()
            .and_then(|zone| zone.parse().ok())
            .unwrap_or(Tz::UTC),
    })
}

/// `DELETE /ai/runs/:id`: removes the conversation's first run and its
/// actions. A workflow's run that is still running is refused: without its
/// row, a second run of the workflow could start beside it.
async fn destroy(
    ctx: Ctx<RunsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let run = find(&mut tx, ctx.user.id, ctx.account.id, &id).await?;
    let root = find(
        &mut tx,
        ctx.user.id,
        ctx.account.id,
        &run.conversation_id.to_string(),
    )
    .await?;
    let running_workflow: bool = sqlx::query_scalar(
        "SELECT workflow_id IS NOT NULL AND status = 'running' FROM ai_runs WHERE id = $1",
    )
    .bind(root.id)
    .fetch_one(&mut *tx)
    .await?;
    if running_workflow {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "This run is still going. Stop it before you delete it.",
        ));
    }
    browser::stop(&mut tx, &ctx, root.id).await?;
    line_changes::keep_dismissed(&mut tx, root.id).await?;
    sqlx::query("DELETE FROM ai_actions WHERE ai_run_id = $1")
        .bind(root.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM ai_runs WHERE id = $1")
        .bind(root.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_client_cannot_ask_for_an_unattended_run() {
        let sent = json!({
            "unattended": true, "saves": true, "fetches": true, "fixed": true, "keyed": true,
            "remote_servers": ["3f2b8c1e-6d1a-4c57-9a52-0e3f7b1d2c44"], "capture": true,
            "steps": [{ "kind": "tool", "tool": "tasks_create" }], "preamble": "x",
        });
        assert_eq!(
            Value::Object(permitted(Some(&sent))),
            json!({ "capture": true })
        );
    }

    #[test]
    fn a_reply_carries_its_own_selection_and_zone_but_keeps_the_kind_of_run() {
        let first = json!({
            "selection": "old", "page_id": "a", "task_ids": ["t1"], "capture": true,
            "timezone": "Australia/Sydney", "sent_id": "00000000-0000-4000-8000-000000000001",
        });
        let sent = permitted(Some(&json!({
            "selection": "new", "page_id": "b", "capture": false, "light": true,
            "timezone": "UTC", "journal_page_id": "p",
        })));
        assert_eq!(
            Value::Object(follow_up_context(&first, sent)),
            json!({
                "selection": "new", "page_id": "b", "capture": true,
                "timezone": "UTC", "journal_page_id": "p",
            })
        );
        let unselected = follow_up_context(&first, Map::new());
        assert_eq!(unselected["timezone"], "Australia/Sydney");
        assert!(!unselected.contains_key("selection"));
        assert!(!unselected.contains_key("sent_id"));
        assert!(!unselected.contains_key("task_ids"));
    }
}
