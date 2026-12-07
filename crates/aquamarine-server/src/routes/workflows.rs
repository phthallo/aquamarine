//! `/workflows`: automated jobs a member sets up for themselves. A workflow
//! belongs to the member who made it, in the workspace they made it in;
//! nobody else sees, edits or runs it, and a scoped token is refused. A run
//! is an `ai_runs` row with `workflow_id`, driven by the agent's unattended
//! mode as the workflow's owner.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{Datelike, NaiveDateTime, NaiveTime, TimeDelta, Timelike};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::ai::{actions, agent, providers, require_ai_enabled, runs};
use super::notifications::{self, ForMember};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params, Patch};
use crate::queue::Failure;
use crate::{ApiError, AppState, preferences, time};

pub struct WorkflowsController;

impl Controller for WorkflowsController {
    const PATH: &'static str = "workflows";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/workflows", get(index).post(create))
        .route("/workflows/{id}", patch(update).delete(destroy))
        .route("/workflows/{id}/run", post(run_now))
        .route("/workflows/{id}/runs", get(runs_index))
}

const NAME_LIMIT: usize = 80;
const INSTRUCTIONS_LIMIT: usize = 4_000;
/// Per member, per workspace.
const MAX_WORKFLOWS: i64 = 20;
/// Consecutive failed runs after which a workflow is paused.
const MAX_FAILURES: i32 = 3;
/// The kinds of trigger a workflow may have, which `GET /ai/settings`
/// answers as `workflow_triggers`.
pub(crate) const TRIGGERS: &[&str] = &["manual", "schedule", "interval"];
/// The codes `days` may list, Monday first.
const DAY_CODES: [&str; 7] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
/// An interval is at least an hour and at most a week.
const MAX_EVERY_HOURS: i64 = 168;

/// What [`Workflow::from`] reads, of `workflows w`.
macro_rules! columns {
    () => {
        "w.id, w.name, w.instructions, w.saves, w.enabled, w.remote_server_ids, w.fetches, \
         w.failures, w.trigger, w.days, w.run_at, w.every_hours, w.next_run_at"
    };
}
const COLUMNS: &str = columns!();

/// A workflow with its latest run.
const SELECT: &str = concat!(
    "SELECT ",
    columns!(),
    ", r.id AS run_id, \
     r.status AS run_status, r.created_at AS run_started_at, r.error AS run_error, \
     (SELECT COUNT(*) FROM ai_actions a WHERE a.ai_run_id = r.id AND a.status = 'proposed') \
     AS run_waiting \
     FROM workflows w LEFT JOIN LATERAL (SELECT id, status, created_at, error FROM ai_runs \
     WHERE workflow_id = w.id ORDER BY created_at DESC, id DESC LIMIT 1) r ON true \
     WHERE w.account_id = $1 AND w.user_id = $2"
);

#[derive(Clone)]
struct Workflow {
    id: Uuid,
    name: String,
    instructions: String,
    saves: bool,
    enabled: bool,
    remote_server_ids: Vec<Uuid>,
    fetches: bool,
    failures: i32,
    trigger: String,
    /// `schedule`: `daily`, `weekdays`, or day codes in week order.
    days: Option<String>,
    /// `schedule`: `HH:MM` on the workspace's clock.
    run_at: Option<String>,
    /// `interval`.
    every_hours: Option<i64>,
    /// UTC. None for a paused workflow and for one no time starts.
    next_run_at: Option<NaiveDateTime>,
}

impl Workflow {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            instructions: row.try_get("instructions")?,
            saves: row.try_get("saves")?,
            enabled: row.try_get("enabled")?,
            remote_server_ids: row.try_get("remote_server_ids")?,
            fetches: row.try_get("fetches")?,
            failures: row.try_get("failures")?,
            trigger: row.try_get("trigger")?,
            days: row.try_get("days")?,
            run_at: row
                .try_get::<Option<NaiveTime>, _>("run_at")?
                .map(|at| at.format("%H:%M").to_string()),
            every_hours: row.try_get::<Option<i32>, _>("every_hours")?.map(i64::from),
            next_run_at: row.try_get("next_run_at")?,
        })
    }

    /// When time starts the workflow; `None` for a manual one. `Err` is
    /// what is wrong with the fields of its trigger.
    fn timing(&self) -> Result<Option<Timing>, &'static str> {
        match self.trigger.as_str() {
            "schedule" => {
                let days = self
                    .days
                    .as_deref()
                    .and_then(parse_days)
                    .ok_or("Days must be daily, weekdays or day codes such as MO,WE")?;
                let at = self
                    .run_at
                    .as_deref()
                    .and_then(parse_clock)
                    .ok_or("Run at must be a time such as 07:00")?;
                Ok(Some(Timing::Days { days, at }))
            }
            "interval" => match self.every_hours {
                Some(hours) if (1..=MAX_EVERY_HOURS).contains(&hours) => {
                    Ok(Some(Timing::Hours(hours)))
                }
                _ => Err("Every hours must be a whole number from 1 to 168"),
            },
            _ => Ok(None),
        }
    }

    /// When the workflow next starts, counted from `after`: never while it
    /// is paused or its trigger is not a time.
    fn next_run(&self, zone: Tz, after: NaiveDateTime) -> Option<NaiveDateTime> {
        let timing = self.timing().ok().flatten().filter(|_| self.enabled)?;
        Some(next_run(&timing, zone, after))
    }
}

/// When time starts a workflow.
enum Timing {
    /// On the days of the week marked, Monday first, at a time on the
    /// workspace's clock.
    Days { days: [bool; 7], at: NaiveTime },
    /// Every so many hours.
    Hours(i64),
}

/// `daily`, `weekdays`, or one to seven different day codes.
fn parse_days(text: &str) -> Option<[bool; 7]> {
    match text {
        "daily" => return Some([true; 7]),
        "weekdays" => return Some([true, true, true, true, true, false, false]),
        _ => {}
    }
    let mut days = [false; 7];
    for code in text.split(',') {
        let day = DAY_CODES.iter().position(|known| *known == code)?;
        if days[day] {
            return None;
        }
        days[day] = true;
    }
    Some(days)
}

/// `HH:MM`, both of two digits.
fn parse_clock(text: &str) -> Option<NaiveTime> {
    let (hour, minute) = text.split_once(':')?;
    let two_digits = |part: &str| part.len() == 2 && part.bytes().all(|b| b.is_ascii_digit());
    if !two_digits(hour) || !two_digits(minute) {
        return None;
    }
    NaiveTime::from_hms_opt(hour.parse().ok()?, minute.parse().ok()?, 0)
}

/// The first start after `after`, in UTC. A schedule's time is on the clock
/// of `zone`: a time that a clock change skips runs an hour later, and one
/// that it repeats runs the first time only, as [`time::local`] reads them.
fn next_run(timing: &Timing, zone: Tz, after: NaiveDateTime) -> NaiveDateTime {
    match timing {
        Timing::Hours(hours) => after + TimeDelta::hours(*hours),
        Timing::Days { days, at } => time::date_in(after, zone)
            .iter_days()
            // A week and a day reaches every weekday after today's slot.
            .take(8)
            .filter(|date| days[date.weekday().num_days_from_monday() as usize])
            .map(|date| time::local(zone, date.and_time(*at)))
            .find(|slot| *slot > after)
            .unwrap_or(after + TimeDelta::days(1)),
    }
}

/// A workflow as the API answers it. The change and fixed-step fields have
/// no columns yet and are answered null.
fn json(row: &PgRow, zone: Tz) -> Result<Value, sqlx::Error> {
    let workflow = Workflow::from(row)?;
    let last_run = match row.try_get::<Option<Uuid>, _>("run_id")? {
        Some(id) => json!({
            "id": id.to_string(),
            "status": row.try_get::<String, _>("run_status")?,
            "at": time::json(row.try_get::<NaiveDateTime, _>("run_started_at")?, zone),
            "error": row.try_get::<Option<String>, _>("run_error")?,
            "waiting": row.try_get::<i64, _>("run_waiting")?,
        }),
        None => Value::Null,
    };
    let servers: Vec<String> = workflow
        .remote_server_ids
        .iter()
        .map(Uuid::to_string)
        .collect();
    Ok(json!({
        "id": workflow.id.to_string(),
        "name": workflow.name,
        "instructions": workflow.instructions,
        "saves": workflow.saves,
        "enabled": workflow.enabled,
        "remote_server_ids": servers,
        "fetches": workflow.fetches,
        "trigger": workflow.trigger,
        "days": workflow.days,
        "run_at": workflow.run_at,
        "every_hours": workflow.every_hours,
        "on_record": null,
        "on_action": null,
        "tool": null,
        "tool_arguments": null,
        "next_run_at": workflow.next_run_at.map(|at| time::json(at, zone)),
        "failures": workflow.failures,
        "last_run": last_run,
    }))
}

/// The member's own workflow in this workspace, as stored and as answered.
async fn find(
    conn: &mut PgConnection,
    ctx: &Ctx<WorkflowsController>,
    id: &str,
) -> Result<(Workflow, Value), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!("{SELECT} AND w.id = $3"))
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok((Workflow::from(&row)?, json(&row, ctx.zone)?))
}

/// What a write may set.
#[derive(Deserialize, Default)]
#[serde(default)]
struct WorkflowPatch {
    name: Patch<String>,
    instructions: Patch<String>,
    saves: Patch<bool>,
    enabled: Patch<bool>,
    fetches: Patch<bool>,
    trigger: Patch<String>,
    days: Patch<String>,
    run_at: Patch<String>,
    every_hours: Patch<i64>,
    remote_server_ids: Option<Vec<Value>>,
}

impl Workflow {
    /// The sent fields assigned. A null changes nothing for a column that
    /// cannot hold one, except the two texts, which it blanks. The fields of
    /// the trigger kinds the workflow does not have are cleared, and `days`
    /// is put in week order.
    fn assign(&mut self, params: &Params) -> Result<(), ApiError> {
        let p: WorkflowPatch = params.parse()?;
        if let Some(name) = p.name.sent() {
            self.name = params::strip(&name.unwrap_or_default()).to_string();
        }
        if let Some(instructions) = p.instructions.sent() {
            self.instructions = params::strip(&instructions.unwrap_or_default()).to_string();
        }
        if let Some(Some(saves)) = p.saves.sent() {
            self.saves = saves;
        }
        if let Some(Some(enabled)) = p.enabled.sent() {
            self.enabled = enabled;
        }
        if let Some(Some(fetches)) = p.fetches.sent() {
            self.fetches = fetches;
        }
        if let Some(Some(trigger)) = p.trigger.sent() {
            self.trigger = trigger;
        }
        if let Some(ids) = p.remote_server_ids {
            let mut servers = Vec::new();
            for id in &ids {
                let id = id
                    .as_str()
                    .and_then(|id| Uuid::parse_str(id).ok())
                    .ok_or_else(|| params::invalid(&[NOT_OWN_SERVER.to_string()]))?;
                if !servers.contains(&id) {
                    servers.push(id);
                }
            }
            self.remote_server_ids = servers;
        }
        p.days.set(&mut self.days);
        p.run_at.set(&mut self.run_at);
        p.every_hours.set(&mut self.every_hours);
        if self.trigger != "schedule" {
            self.days = None;
            self.run_at = None;
        }
        if self.trigger != "interval" {
            self.every_hours = None;
        }
        if let Some(days) = self.days.as_deref().and_then(parse_days)
            && !matches!(self.days.as_deref(), Some("daily" | "weekdays"))
        {
            let codes: Vec<&str> = DAY_CODES
                .into_iter()
                .zip(days)
                .filter_map(|(code, chosen)| chosen.then_some(code))
                .collect();
            self.days = Some(codes.join(","));
        }
        Ok(())
    }

    async fn validate(&self, conn: &mut PgConnection, user: Uuid) -> Result<(), ApiError> {
        let mut errors = Vec::new();
        if self.name.is_empty() {
            errors.push("Name can't be blank".to_string());
        }
        if self.name.chars().count() > NAME_LIMIT {
            errors.push(format!(
                "Name is too long (maximum is {NAME_LIMIT} characters)"
            ));
        }
        if self.instructions.is_empty() {
            errors.push("Instructions can't be blank".to_string());
        }
        if self.instructions.chars().count() > INSTRUCTIONS_LIMIT {
            errors.push(format!(
                "Instructions is too long (maximum is {INSTRUCTIONS_LIMIT} characters)"
            ));
        }
        if !TRIGGERS.contains(&self.trigger.as_str()) {
            errors.push("Trigger is not included in the list".to_string());
        }
        if let Err(message) = self.timing() {
            errors.push(message.to_string());
        }
        let own: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM remote_mcp_servers WHERE user_id = $1 AND id = ANY($2)",
        )
        .bind(user)
        .bind(&self.remote_server_ids)
        .fetch_one(&mut *conn)
        .await?;
        if usize::try_from(own).ok() != Some(self.remote_server_ids.len()) {
            errors.push(NOT_OWN_SERVER.to_string());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }
}

const NOT_OWN_SERVER: &str = "Remote servers can only name your own MCP servers";

async fn index(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let rows = sqlx::query(&format!("{SELECT} ORDER BY w.created_at, w.id"))
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(
        rows.iter()
            .map(|row| json(row, ctx.zone))
            .collect::<Result<Vec<_>, _>>()?,
    ))
}

/// `POST /workflows`.
async fn create(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    require_ai_enabled(&ctx.user)?;
    let mut workflow = Workflow {
        id: Uuid::new_v4(),
        name: String::new(),
        instructions: String::new(),
        saves: false,
        enabled: true,
        remote_server_ids: Vec::new(),
        fetches: false,
        failures: 0,
        trigger: "manual".into(),
        days: None,
        run_at: None,
        every_hours: None,
        next_run_at: None,
    };
    workflow.assign(&params)?;
    let now = time::now();
    workflow.next_run_at = workflow.next_run(ctx.zone, now);
    let mut tx = state.pool.begin().await?;
    workflow.validate(&mut tx, ctx.user.id).await?;
    // Two creates at once would each count 19 and each add one.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
        .bind(format!("workflows:{}:{}", ctx.account.id, ctx.user.id))
        .execute(&mut *tx)
        .await?;
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM workflows WHERE account_id = $1 AND user_id = $2")
            .bind(ctx.account.id)
            .bind(ctx.user.id)
            .fetch_one(&mut *tx)
            .await?;
    if count >= MAX_WORKFLOWS {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("You can have at most {MAX_WORKFLOWS} workflows. Delete one first."),
        ));
    }
    sqlx::query(
        "INSERT INTO workflows (id, account_id, user_id, name, instructions, saves, enabled, \
         remote_server_ids, fetches, trigger, days, run_at, every_hours, next_run_at, \
         created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)",
    )
    .bind(workflow.id)
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(&workflow.name)
    .bind(&workflow.instructions)
    .bind(workflow.saves)
    .bind(workflow.enabled)
    .bind(&workflow.remote_server_ids)
    .bind(workflow.fetches)
    .bind(&workflow.trigger)
    .bind(&workflow.days)
    .bind(workflow.run_at.as_deref().and_then(parse_clock))
    .bind(workflow.every_hours.and_then(|h| i32::try_from(h).ok()))
    .bind(workflow.next_run_at)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let (_, out) = find(&mut tx, &ctx, &workflow.id.to_string()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)))
}

/// `PATCH /workflows/:id`. Pausing and resuming are `enabled`; resuming
/// starts the count of failed runs again. The next start is worked out
/// again only when the trigger changes or the workflow is resumed, so that
/// renaming a workflow does not put off an interval.
async fn update(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (unlocked, _) = find(&mut tx, &ctx, &id).await?;
    // A run that fails meanwhile pauses the workflow, and this write must
    // not turn it back on from a row read before that.
    sqlx::query("SELECT 1 FROM workflows WHERE id = $1 FOR UPDATE")
        .bind(unlocked.id)
        .execute(&mut *tx)
        .await?;
    let (before, _) = find(&mut tx, &ctx, &id).await?;
    let mut workflow = before.clone();
    workflow.assign(&params)?;
    let resumed = workflow.enabled && !before.enabled;
    if resumed {
        require_ai_enabled(&ctx.user)?;
        workflow.failures = 0;
    }
    workflow.validate(&mut tx, ctx.user.id).await?;
    let now = time::now();
    let same_trigger = workflow.trigger == before.trigger
        && workflow.days == before.days
        && workflow.run_at == before.run_at
        && workflow.every_hours == before.every_hours;
    if !workflow.enabled || resumed || !same_trigger {
        workflow.next_run_at = workflow.next_run(ctx.zone, now);
    }
    sqlx::query(
        "UPDATE workflows SET name = $2, instructions = $3, saves = $4, enabled = $5, \
         remote_server_ids = $6, fetches = $7, trigger = $8, \
         failures = CASE WHEN $9 THEN 0 ELSE failures END, updated_at = $10, days = $11, \
         run_at = $12, every_hours = $13, next_run_at = $14 WHERE id = $1",
    )
    .bind(workflow.id)
    .bind(&workflow.name)
    .bind(&workflow.instructions)
    .bind(workflow.saves)
    .bind(workflow.enabled)
    .bind(&workflow.remote_server_ids)
    .bind(workflow.fetches)
    .bind(&workflow.trigger)
    .bind(resumed)
    .bind(now)
    .bind(&workflow.days)
    .bind(workflow.run_at.as_deref().and_then(parse_clock))
    .bind(workflow.every_hours.and_then(|h| i32::try_from(h).ok()))
    .bind(workflow.next_run_at)
    .execute(&mut *tx)
    .await?;
    let (_, out) = find(&mut tx, &ctx, &id).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// `DELETE /workflows/:id`, with its runs and their actions; what those
/// runs saved stays.
async fn destroy(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (workflow, _) = find(&mut tx, &ctx, &id).await?;
    match delete(&mut tx, &[workflow.id]).await {
        Ok(()) => tx.commit().await?,
        Err(error) if deadlock(&error) => {
            let _ = tx.rollback().await;
            let mut tx = state.pool.begin().await?;
            delete(&mut tx, &[workflow.id]).await?;
            tx.commit().await?;
        }
        Err(error) => return Err(error.into()),
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Postgres stopped this transaction to end a deadlock.
fn deadlock(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|error| error.code())
        .as_deref()
        == Some("40P01")
}

/// Deletes workflows, their runs first. A run that finishes locks its own
/// row and then its workflow's, so deleting the workflow first, which
/// cascades to the run, would take those locks in the other order. That
/// order is still taken for a run started between the two statements: the
/// second one cascades to it, and can deadlock with that run finishing.
/// Postgres then stops one of the two transactions. `destroy` tries once
/// more when it was this one; when it was the run's, the run's job fails and
/// the run goes with its workflow.
async fn delete(conn: &mut PgConnection, workflows: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM ai_runs WHERE workflow_id = ANY($1)")
        .bind(workflows)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM workflows WHERE id = ANY($1)")
        .bind(workflows)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Deletes the workflows a member made in a workspace they are leaving.
pub(crate) async fn delete_of_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), sqlx::Error> {
    let ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM workflows WHERE account_id = $1 AND user_id = $2")
            .bind(account)
            .bind(user)
            .fetch_all(&mut *conn)
            .await?;
    delete(conn, &ids).await
}

/// `POST /workflows/:id/run`: starts a run now, whether or not the workflow
/// is paused. A run that could not start is saved as failed and answered
/// 422 with its id.
async fn run_now(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    require_ai_enabled(&ctx.user)?;
    runs::rate_limited(&state, ctx.user.id)?;
    let mut tx = state.pool.begin().await?;
    let (workflow, _) = find(&mut tx, &ctx, &id).await?;
    let started = start(&mut tx, workflow.id, time::now(), None).await?;
    tx.commit().await?;
    let unprocessable = |body: Value| (StatusCode::UNPROCESSABLE_ENTITY, Json(body));
    Ok(match started {
        Started::Run(run) => (
            StatusCode::CREATED,
            Json(json!({ "run_id": run.to_string() })),
        )
            .into_response(),
        Started::AlreadyRunning => {
            unprocessable(json!({ "error": "This workflow is already running." })).into_response()
        }
        Started::Failed { run, error } => {
            unprocessable(json!({ "error": error, "run_id": run.to_string() })).into_response()
        }
    })
}

/// `GET /workflows/:id/runs`: the last ten runs, newest first, with their
/// actions.
async fn runs_index(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let (workflow, _) = find(&mut conn, &ctx, &id).await?;
    Ok(Json(
        runs::of_workflow(&mut conn, workflow.id, ctx.zone).await?,
    ))
}

pub(crate) enum Started {
    Run(Uuid),
    /// A run of this workflow has not finished, so none was started.
    AlreadyRunning,
    /// The run was saved as failed because the owner cannot run it now.
    Failed {
        run: Uuid,
        error: String,
    },
}

/// Starts a run of a workflow. Every trigger calls this, inside its own
/// transaction, which the caller commits whatever the answer. `extra_prompt`
/// follows the instructions in the run's prompt. A paused workflow starts
/// too: only the scheduler leaves those out. Answers 404 when the workflow
/// is gone.
pub(crate) async fn start(
    conn: &mut PgConnection,
    workflow_id: Uuid,
    now: NaiveDateTime,
    extra_prompt: Option<String>,
) -> Result<Started, ApiError> {
    begin(conn, workflow_id, now, extra_prompt, false)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// [`start`]. With `only_if_due`, `None` for a workflow that, once its row
/// is locked, is paused or not due at `now`: another process started it.
async fn begin(
    conn: &mut PgConnection,
    workflow_id: Uuid,
    now: NaiveDateTime,
    extra_prompt: Option<String>,
    only_if_due: bool,
) -> Result<Option<Started>, ApiError> {
    // Before the workflow's row is locked: a run that finishes locks its own
    // row and then its workflow's, and the other order could deadlock.
    runs::fail_stale(conn, runs::Stale::Workflow(workflow_id)).await?;
    let row = sqlx::query(
        "SELECT account_id, user_id, instructions, saves, remote_server_ids, fetches, \
         enabled AND next_run_at <= $2 AS due FROM workflows WHERE id = $1 FOR UPDATE",
    )
    .bind(workflow_id)
    .bind(now)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if only_if_due && row.try_get::<Option<bool>, _>("due")? != Some(true) {
        return Ok(None);
    }
    let running: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_runs WHERE workflow_id = $1 AND status = 'running')",
    )
    .bind(workflow_id)
    .fetch_one(&mut *conn)
    .await?;
    if running {
        return Ok(Some(Started::AlreadyRunning));
    }
    let account: Uuid = row.try_get("account_id")?;
    let user: Uuid = row.try_get("user_id")?;
    let servers: Vec<String> = row
        .try_get::<Vec<Uuid>, _>("remote_server_ids")?
        .iter()
        .map(Uuid::to_string)
        .collect();
    let mut prompt: String = row.try_get("instructions")?;
    if let Some(extra) = extra_prompt {
        prompt.push_str("\n\n");
        prompt.push_str(&extra);
    }
    let context = json!({
        "unattended": true,
        "saves": row.try_get::<bool, _>("saves")?,
        "remote_servers": servers,
        "fetches": row.try_get::<bool, _>("fetches")?,
    });
    // `ai_enabled` is null when the owner is no longer a member.
    let ai_enabled: Option<bool> = sqlx::query_scalar(
        "SELECT u.ai_enabled FROM memberships m JOIN users u ON u.id = m.user_id \
         WHERE m.account_id = $1 AND m.user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let provider = providers::chosen(conn, user).await?;
    let provider = match (ai_enabled, provider) {
        (None, _) => Err("The workflow's owner is no longer a member of this workspace."),
        (Some(false), _) => {
            Err("The workflow's owner has AI turned off. Turn on Use AI in Settings > Behaviour.")
        }
        (Some(true), None) => {
            Err("The workflow's owner has no AI model. Add one in Settings > Models and tools.")
        }
        (Some(true), Some(provider)) => Ok(provider),
    };
    let run = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO ai_runs (id, user_id, account_id, ai_provider_id, prompt, context, \
         conversation_id, workflow_id, status, error, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $1, $7, $8, $9, '[]'::jsonb, $10, $10)",
    )
    .bind(run)
    .bind(user)
    .bind(account)
    .bind(provider.ok())
    .bind(&prompt)
    .bind(context)
    .bind(workflow_id)
    .bind(if provider.is_ok() {
        "running"
    } else {
        "failed"
    })
    .bind(provider.err())
    .bind(now)
    .execute(&mut *conn)
    .await?;
    match provider {
        Ok(_) => {
            agent::enqueue(conn, run).await?;
            Ok(Some(Started::Run(run)))
        }
        Err(error) => {
            ended(conn, run).await?;
            Ok(Some(Started::Failed {
                run,
                error: error.into(),
            }))
        }
    }
}

/// The `WORKFLOWS_DUE` job, once a minute: fails the workflow runs left
/// running too long, which nothing else would end because nobody polls them,
/// then starts each enabled workflow whose time has come. A workflow that
/// missed several starts while no server ran starts once.
pub(crate) async fn run_due(pool: &PgPool) -> Result<(), Failure> {
    let mut tx = pool.begin().await?;
    runs::fail_stale(&mut tx, runs::Stale::Workflows).await?;
    actions::forget_expired_undo(&mut tx).await?;
    notify_waiting(&mut tx).await?;
    tx.commit().await?;
    let now = time::now();
    let due: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM workflows WHERE enabled AND next_run_at <= $1 ORDER BY next_run_at, id",
    )
    .bind(now)
    .fetch_all(pool)
    .await?;
    for workflow in due {
        if let Err(error) = start_due(pool, workflow, now).await {
            let error = error.body();
            tracing::error!(%workflow, %error, "a due workflow could not be started");
        }
    }
    Ok(())
}

/// How long a change waits for one of its owner's devices before the owner
/// is told.
const WAITING_AFTER: TimeDelta = TimeDelta::days(1);

/// Tells a workflow's owner once that changes it saves at once have waited
/// `WAITING_AFTER` for a device to apply them, as happens with notes that
/// are end-to-end encrypted. A change that began waiting after the last such
/// notification is told about again.
async fn notify_waiting(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    // Two runs of the job at once would each find nothing told yet.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('workflows:waiting', 0))")
        .execute(&mut *conn)
        .await?;
    let rows = sqlx::query(&format!(
        "SELECT DISTINCT w.id, w.account_id, w.user_id, w.name FROM ai_actions a \
         JOIN ai_runs made ON made.id = a.ai_run_id JOIN workflows w ON w.id = made.workflow_id \
         WHERE a.status = 'proposed' AND a.created_at <= $1 AND {} \
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.account_id = w.account_id \
         AND n.user_id = w.user_id AND n.kind = 'workflow_waiting' \
         AND n.path = '/' || w.account_id::text || '/settings/ai?workflow=' || w.id::text \
         AND n.created_at >= a.created_at)",
        agent::auto_apply_sql()
    ))
    .bind(time::now() - WAITING_AFTER)
    .fetch_all(&mut *conn)
    .await?;
    for row in rows {
        let workflow: Uuid = row.try_get("id")?;
        let account: Uuid = row.try_get("account_id")?;
        let name: String = row.try_get("name")?;
        notifications::notify_member(
            conn,
            ForMember {
                account,
                user: row.try_get("user_id")?,
                kind: "workflow_waiting",
                title: &format!("{name} is waiting for one of your devices"),
                body: None,
                path: &path(account, workflow),
            },
        )
        .await?;
    }
    Ok(())
}

/// Where a workflow's notification opens.
fn path(account: Uuid, workflow: Uuid) -> String {
    format!("/{account}/settings/ai?workflow={workflow}")
}

/// The start of the minute `at` is in. The job starts some seconds into its
/// minute; an interval counted from that would start later each time, so
/// next starts are counted from this.
fn minute(at: NaiveDateTime) -> NaiveDateTime {
    at.with_second(0)
        .and_then(|at| at.with_nanosecond(0))
        .unwrap_or(at)
}

/// Starts one due workflow and moves its next start on, whether a run
/// started, could not, or was left out because one is still running. When
/// starting it fails, the next start still moves on, in a transaction of its
/// own: left in the past, the workflow would fail the same way every minute.
async fn start_due(pool: &PgPool, workflow: Uuid, now: NaiveDateTime) -> Result<(), ApiError> {
    let tried = async {
        let mut tx = pool.begin().await?;
        let started = match begin(&mut tx, workflow, now, None, true).await {
            // Deleted since the job read it.
            Err(error) if error.status() == StatusCode::NOT_FOUND => return Ok(()),
            other => other?,
        };
        if started.is_some() {
            reschedule(&mut tx, "w.id = $1", workflow, minute(now)).await?;
        }
        tx.commit().await?;
        Ok::<(), ApiError>(())
    }
    .await;
    if tried.is_err() {
        let mut tx = pool.begin().await?;
        reschedule(&mut tx, "w.id = $1", workflow, minute(now)).await?;
        tx.commit().await?;
    }
    tried
}

/// Sets when the enabled workflows matching `scope` (which reads `$1`)
/// next start, counted from `after`. A paused workflow has no next start.
async fn reschedule(
    conn: &mut PgConnection,
    scope: &str,
    id: Uuid,
    after: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS}, a.preferences FROM workflows w JOIN accounts a ON a.id = w.account_id \
         WHERE w.enabled AND {scope} FOR UPDATE OF w"
    ))
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for row in rows {
        let workflow = Workflow::from(&row)?;
        let zone = time::zone(
            preferences::get(&row.try_get("preferences")?, "timezone")
                .as_str()
                .unwrap_or("UTC"),
        );
        sqlx::query("UPDATE workflows SET next_run_at = $2 WHERE id = $1")
            .bind(workflow.id)
            .bind(workflow.next_run(zone, after))
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// After the workspace's time zone changes, its schedules start at their
/// time on the new clock.
pub(crate) async fn rezone(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    reschedule(
        conn,
        "w.account_id = $1 AND w.trigger = 'schedule'",
        account,
        time::now(),
    )
    .await
}

/// What follows a workflow run reaching `done` or `failed`; nothing for a
/// run that is not a workflow's. Called once per run, in the transaction
/// that gave the run its final state. It runs in a savepoint and its own
/// failure is only logged, so that the run's final state still commits.
pub(crate) async fn ended(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SAVEPOINT workflow_ended")
        .execute(&mut *conn)
        .await?;
    if let Err(error) = count_and_notify(conn, run).await {
        tracing::error!(%run, %error, "what follows a workflow run could not be saved");
        sqlx::query("ROLLBACK TO SAVEPOINT workflow_ended")
            .execute(&mut *conn)
            .await?;
    }
    sqlx::query("RELEASE SAVEPOINT workflow_ended")
        .execute(&mut *conn)
        .await?;
    Ok(())
}

async fn count_and_notify(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    // A change the app applies without asking is not one to review.
    let row = sqlx::query(&format!(
        "SELECT ended.status, ended.error, w.id, w.account_id, w.user_id, w.name, \
         (SELECT COUNT(*) FROM ai_actions a WHERE a.ai_run_id = ended.id \
          AND a.status = 'proposed' AND NOT {}) AS waiting \
         FROM ai_runs ended JOIN workflows w ON w.id = ended.workflow_id WHERE ended.id = $1",
        agent::auto_apply_sql()
    ))
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(()) };
    let workflow: Uuid = row.try_get("id")?;
    let account: Uuid = row.try_get("account_id")?;
    let name: String = row.try_get("name")?;
    let path = path(account, workflow);
    let status: String = row.try_get("status")?;
    let (kind, title, body) = match status.as_str() {
        "done" => {
            sqlx::query("UPDATE workflows SET failures = 0 WHERE id = $1")
                .bind(workflow)
                .execute(&mut *conn)
                .await?;
            let title = match row.try_get::<i64, _>("waiting")? {
                0 => return Ok(()),
                1 => format!("{name} has 1 change to review"),
                waiting => format!("{name} has {waiting} changes to review"),
            };
            ("workflow_review", title, None)
        }
        "failed" => {
            sqlx::query(
                "UPDATE workflows SET failures = failures + 1, \
                 enabled = enabled AND failures + 1 < $2, \
                 next_run_at = CASE WHEN failures + 1 < $2 THEN next_run_at END WHERE id = $1",
            )
            .bind(workflow)
            .bind(MAX_FAILURES)
            .execute(&mut *conn)
            .await?;
            let error: Option<String> = row.try_get("error")?;
            ("workflow_failed", format!("{name} failed"), error)
        }
        _ => return Ok(()),
    };
    notifications::notify_member(
        conn,
        ForMember {
            account,
            user: row.try_get("user_id")?,
            kind,
            title: &title,
            body: body.as_deref(),
            path: &path,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    /// The next start of a schedule after `after`, both in UTC.
    fn after(days: &str, at: &str, zone: &str, after: &str) -> NaiveDateTime {
        let timing = Timing::Days {
            days: parse_days(days).unwrap(),
            at: parse_clock(at).unwrap(),
        };
        next_run(&timing, time::zone(zone), utc(after))
    }

    // 7 December 2026 is a Monday, and Sydney is then at +11:00.
    #[test]
    fn a_schedule_starts_at_its_time_on_the_workspace_clock_on_its_days() {
        let sydney = "Australia/Sydney";
        assert_eq!(
            after("daily", "07:00", sydney, "2026-12-06 19:00"),
            utc("2026-12-06 20:00")
        );
        // Exactly at the time: that start is this one, so the next is tomorrow's.
        assert_eq!(
            after("daily", "07:00", sydney, "2026-12-06 20:00"),
            utc("2026-12-07 20:00")
        );
        // From Friday morning, after the time, to Monday.
        assert_eq!(
            after("weekdays", "07:00", sydney, "2026-12-10 21:00"),
            utc("2026-12-13 20:00")
        );
        assert_eq!(
            after("MO,TH", "09:30", "UTC", "2026-12-07 10:00"),
            utc("2026-12-10 09:30")
        );
        assert_eq!(
            after("MO,TH", "09:30", "UTC", "2026-12-10 10:00"),
            utc("2026-12-14 09:30")
        );
        // One day a week, asked just after its time.
        assert_eq!(
            after("SU", "00:00", "UTC", "2026-12-06 00:01"),
            utc("2026-12-13 00:00")
        );
        // Los Angeles is then at -08:00: just past midnight UTC on Tuesday it
        // is still Monday afternoon there.
        let los_angeles = "America/Los_Angeles";
        assert_eq!(
            after("daily", "17:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 01:00")
        );
        assert_eq!(
            after("daily", "07:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 15:00")
        );
        assert_eq!(
            after("MO", "17:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 01:00")
        );
        assert_eq!(
            after("TU", "07:00", los_angeles, "2026-12-08 00:05"),
            utc("2026-12-08 15:00")
        );
    }

    #[test]
    fn a_time_the_clock_skips_runs_an_hour_later_and_a_repeated_one_runs_once() {
        let sydney = "Australia/Sydney";
        // On 4 October 2026 the clock goes from 02:00 to 03:00.
        assert_eq!(
            after("daily", "02:30", sydney, "2026-10-03 03:00"),
            utc("2026-10-03 16:30")
        );
        assert_eq!(
            after("daily", "02:30", sydney, "2026-10-03 16:30"),
            utc("2026-10-04 15:30")
        );
        // On 4 April 2027 the clock goes from 03:00 back to 02:00.
        assert_eq!(
            after("daily", "02:30", sydney, "2027-04-03 00:00"),
            utc("2027-04-03 15:30")
        );
        assert_eq!(
            after("daily", "02:30", sydney, "2027-04-03 15:30"),
            utc("2027-04-04 16:30")
        );
    }

    #[test]
    fn an_interval_starts_that_many_hours_later() {
        assert_eq!(
            next_run(
                &Timing::Hours(6),
                time::zone("UTC"),
                utc("2026-12-07 21:15")
            ),
            utc("2026-12-08 03:15")
        );
    }

    #[test]
    fn an_interval_counted_from_the_jobs_minute_does_not_drift() {
        let started =
            NaiveDateTime::parse_from_str("2026-12-07 21:00:04.250", "%Y-%m-%d %H:%M:%S%.f")
                .unwrap();
        assert_eq!(minute(started), utc("2026-12-07 21:00"));
        assert_eq!(minute(utc("2026-12-07 21:00")), utc("2026-12-07 21:00"));
        assert_eq!(
            next_run(&Timing::Hours(1), time::zone("UTC"), minute(started)),
            utc("2026-12-07 22:00")
        );
    }

    #[test]
    fn days_and_times_are_read_strictly() {
        assert_eq!(parse_days("daily"), Some([true; 7]));
        assert_eq!(
            parse_days("weekdays"),
            Some([true, true, true, true, true, false, false])
        );
        assert_eq!(
            parse_days("MO,WE"),
            Some([true, false, true, false, false, false, false])
        );
        for refused in ["", "MO,MO", "mo", "MO, WE", "MO,", "Daily", "XX"] {
            assert_eq!(parse_days(refused), None, "{refused:?}");
        }
        assert_eq!(parse_clock("07:05"), NaiveTime::from_hms_opt(7, 5, 0));
        for refused in ["7:05", "24:00", "07:60", "07:05:00", "0705", "+7:05", ""] {
            assert_eq!(parse_clock(refused), None, "{refused:?}");
        }
    }
}
