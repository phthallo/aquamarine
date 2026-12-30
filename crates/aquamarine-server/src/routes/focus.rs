//! `/focus_sessions` (`Api::V1::FocusSessionsController` and the
//! `FocusSession` model). Writes log changes; the task pushes and webhooks
//! Rails sends when a session changes its task are not ported yet (see
//! docs/server-routes.md).
use aquamarine_core::api::focus::{FocusOutcome, FocusSession};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::tasks::{self, Stored, Ws};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::queue::Failure;
use crate::{ApiError, AppState, integrations, preferences, time};

pub struct FocusSessionsController;

impl Controller for FocusSessionsController {
    const PATH: &'static str = "focus_sessions";
    const READ: Rule = Rule::All(&["read:focus"]);
    const WRITE: Rule = Rule::All(&["write:focus"]);
}

type FocusCtx = Ctx<FocusSessionsController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/focus_sessions", get(index).post(create))
        .route("/focus_sessions/{id}", get(show).patch(update).put(update))
        .route("/focus_sessions/{id}/finish", post(finish))
}

const MAX_PLANNED: i64 = 240;
const MAX_BLOCK: i64 = 1440;

pub(crate) const COLUMNS: &str = "f.id, f.task_id, f.started_at, f.ended_at, f.planned_minutes, f.outcome, \
                       f.auto_extend, t.title AS task_title, t.scheduled_at AS task_scheduled_at";

#[derive(Clone, PartialEq)]
struct Focus {
    id: Uuid,
    task_id: Option<Uuid>,
    started_at: NaiveDateTime,
    ended_at: Option<NaiveDateTime>,
    planned_minutes: i64,
    outcome: Option<FocusOutcome>,
    auto_extend: bool,
}

impl Focus {
    fn running(&self) -> bool {
        self.ended_at.is_none()
    }
}

fn from_row(row: &PgRow) -> Result<(Focus, Option<String>, Option<NaiveDateTime>), sqlx::Error> {
    Ok((
        Focus {
            id: row.try_get("id")?,
            task_id: row.try_get("task_id")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
            planned_minutes: row.try_get::<i32, _>("planned_minutes")?.into(),
            outcome: row
                .try_get::<Option<&str>, _>("outcome")?
                .map(|o| {
                    FocusOutcome::parse(o).ok_or_else(|| sqlx::Error::ColumnDecode {
                        index: "outcome".into(),
                        source: "not a focus outcome".into(),
                    })
                })
                .transpose()?,
            auto_extend: row.try_get("auto_extend")?,
        },
        row.try_get("task_title")?,
        row.try_get("task_scheduled_at")?,
    ))
}

pub(crate) fn json(row: &PgRow, zone: Tz) -> Result<FocusSession, sqlx::Error> {
    let (f, task_title, task_scheduled_at) = from_row(row)?;
    let at = |t: NaiveDateTime| time::json(t, zone);
    Ok(FocusSession {
        id: f.id.to_string(),
        task_id: f.task_id.map(|id| id.to_string()),
        started_at: at(f.started_at),
        ended_at: f.ended_at.map(at),
        planned_minutes: f.planned_minutes,
        outcome: f.outcome,
        auto_extend: f.auto_extend,
        task_title,
        task_scheduled_at: task_scheduled_at.map(at),
    })
}

fn select(filter: &str) -> String {
    format!(
        "SELECT {COLUMNS} FROM focus_sessions f LEFT JOIN tasks t ON t.id = f.task_id \
         WHERE f.account_id = $1 {filter}"
    )
}

/// `account.focus_sessions.find(id)`, with its task's title and time.
async fn find_row(conn: &mut PgConnection, ws: &Ws, id: Uuid) -> Result<PgRow, ApiError> {
    sqlx::query(&select("AND f.id = $2"))
        .bind(ws.account_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// Locked, because `save` writes what was read here back.
async fn find_locked(conn: &mut PgConnection, ws: &Ws, id: &str) -> Result<Focus, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    sqlx::query("SELECT 1 FROM focus_sessions WHERE account_id = $1 AND id = $2 FOR UPDATE")
        .bind(ws.account_id)
        .bind(id)
        .execute(&mut *conn)
        .await?;
    Ok(from_row(&find_row(conn, ws, id).await?)?.0)
}

async fn serialize(conn: &mut PgConnection, ws: &Ws, id: Uuid) -> Result<FocusSession, ApiError> {
    Ok(json(&find_row(conn, ws, id).await?, ws.zone)?)
}

/// The session a `focus_session.finished` delivery carries, as
/// `GET /focus_sessions/:id` answers it, in UTC like the delivery job.
pub(crate) async fn webhook_record(
    conn: &mut PgConnection,
    account_id: Uuid,
    id: Uuid,
) -> Result<Option<String>, ApiError> {
    let row = sqlx::query(&select("AND f.id = $2"))
        .bind(account_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    match row {
        Some(row) => {
            let focus = json(&row, Tz::UTC)?;
            Ok(Some(
                serde_json::to_string(&focus).expect("a session serializes"),
            ))
        }
        None => Ok(None),
    }
}

/// `update!`: logged even when nothing changed. A save that ends the
/// session sends `focus_session.finished`, which Rails never sends because
/// `ChangeBroadcaster::STREAMED` leaves `FocusSession` out.
async fn save(
    conn: &mut PgConnection,
    changes: &mut Changes,
    before: &Focus,
    focus: &Focus,
) -> Result<(), sqlx::Error> {
    if before.running() && !focus.running() {
        changes.finished("FocusSession", focus.id);
    } else {
        changes.updated("FocusSession", focus.id);
    }
    if focus == before {
        return Ok(());
    }
    sqlx::query(
        "UPDATE focus_sessions SET ended_at = $2, planned_minutes = $3, outcome = $4, \
         auto_extend = $5, updated_at = $6 WHERE id = $1",
    )
    .bind(focus.id)
    .bind(focus.ended_at)
    .bind(focus.planned_minutes as i32)
    .bind(focus.outcome.map(FocusOutcome::as_str))
    .bind(focus.auto_extend)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Ruby's `(seconds / 60).ceil`.
fn ceil_minutes(delta: TimeDelta) -> i64 {
    let micros = delta.num_microseconds().unwrap_or(i64::MAX);
    micros.div_euclid(60_000_000) + i64::from(micros.rem_euclid(60_000_000) != 0)
}

/// `client_time`: a time the client sends, never in the future; now when it
/// sends none.
fn client_time(sent: Option<String>, ws: &Ws) -> NaiveDateTime {
    let now = time::now();
    params::filled(sent)
        .and_then(|at| time::parse_time(&at, ws.zone))
        .map_or(now, |at| at.min(now))
}

/// `block_started?`: the task's block has started and had not ended when
/// the session began.
fn block_started(focus: &Focus, task: Option<&Stored>, ws: &Ws) -> bool {
    let Some(task) = task else { return false };
    let now = time::now();
    !task.closed()
        && task.f.scheduled_at.is_some_and(|at| at <= now)
        && task
            .scheduled_end(ws)
            .is_some_and(|end| end >= focus.started_at)
}

/// `Task#resize_for_focus!`: the block's length before the first resize is
/// kept, so it can be put back.
async fn resize_for_focus(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    before: &Stored,
    minutes: i64,
) -> Result<Stored, ApiError> {
    let mut task = before.clone();
    if task.f.duration_before_focus.is_none() {
        task.f.duration_before_focus = Some(task.f.duration_minutes.unwrap_or(0) as i32);
    }
    task.f.duration_minutes = Some(minutes);
    task.resizing_for_focus = true;
    tasks::save(conn, changes, ws, before, task, None).await
}

/// `FocusSession#stretch!`: the task's started block keeps the session's end.
async fn stretch(
    conn: &mut PgConnection,
    changes: &mut Changes,
    ws: &Ws,
    focus: &mut Focus,
    delta: i64,
) -> Result<(), ApiError> {
    let before = focus.clone();
    focus.planned_minutes = (focus.planned_minutes + delta).clamp(1, MAX_PLANNED);
    save(conn, changes, &before, focus).await?;
    let applied = focus.planned_minutes - before.planned_minutes;
    let task = task_of(conn, ws, focus).await?;
    if applied != 0 && block_started(focus, task.as_ref(), ws) {
        let task = task.expect("a started block has a task");
        let minutes = (task.effective_duration(ws) + applied).clamp(1, MAX_BLOCK);
        resize_for_focus(conn, changes, ws, &task, minutes).await?;
    }
    Ok(())
}

/// What auto-extend adds each time a session's planned time runs out.
const EXTEND_STEP: i64 = 15;

/// The minutes auto-extend adds to a session that planned `planned` minutes
/// from `started_at`: 15 at a time until its end is after `now`, up to 240.
/// The app catches up the same way when it opens.
fn overdue_extension(started_at: NaiveDateTime, planned: i64, now: NaiveDateTime) -> i64 {
    let mut minutes = planned;
    while minutes < MAX_PLANNED && started_at + TimeDelta::minutes(minutes) <= now {
        minutes += EXTEND_STEP;
    }
    minutes.min(MAX_PLANNED) - planned
}

const DUE: &str = "f.ended_at IS NULL AND f.auto_extend AND f.planned_minutes < $1 \
                   AND f.started_at + make_interval(mins => f.planned_minutes) <= $2";

/// The `FOCUS_EXTEND_DUE` job, once a minute: auto-extends the sessions
/// whose time ran out while no app was open to do it. Each session is
/// locked as the `PATCH` locks it, so an app's own extension of the same
/// end, sent with `if_planned_minutes`, adds nothing on top.
pub(crate) async fn extend_due(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let due: Vec<(Uuid, Uuid)> = sqlx::query_as(&format!(
        "SELECT f.id, f.account_id FROM focus_sessions f WHERE {DUE} ORDER BY f.started_at LIMIT 500"
    ))
    .bind(MAX_PLANNED as i32)
    .bind(now)
    .fetch_all(pool)
    .await?;
    for (id, account_id) in due {
        // One session that cannot be extended, such as one whose task is
        // gone, must not hold up the others.
        if let Err(error) = extend_one(pool, id, account_id, now).await {
            tracing::warn!(%id, error = %error.body(), "focus auto-extend");
        }
    }
    Ok(())
}

async fn extend_one(
    pool: &PgPool,
    id: Uuid,
    account_id: Uuid,
    now: NaiveDateTime,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    let locked = sqlx::query(&format!(
        "SELECT 1 FROM focus_sessions f WHERE {DUE} AND f.id = $3 FOR UPDATE SKIP LOCKED"
    ))
    .bind(MAX_PLANNED as i32)
    .bind(now)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    if locked.is_none() {
        return Ok(());
    }
    let Some((_, ws)) = integrations::workspace(&mut tx, account_id).await? else {
        return Ok(());
    };
    let mut focus = from_row(&find_row(&mut tx, &ws, id).await?)?.0;
    let delta = overdue_extension(focus.started_at, focus.planned_minutes, now);
    let mut changes = Changes::new(account_id);
    stretch(&mut tx, &mut changes, &ws, &mut focus, delta).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

/// The session's task, locked: every caller may write it back.
async fn task_of(
    conn: &mut PgConnection,
    ws: &Ws,
    focus: &Focus,
) -> Result<Option<Stored>, ApiError> {
    match focus.task_id {
        Some(id) => Ok(Some(
            tasks::find_for_update(conn, ws, &id.to_string()).await?,
        )),
        None => Ok(None),
    }
}

/// Ruby's `to_i` on a present param; `true`, lists and objects have none.
fn to_i(value: &Value, label: &str) -> Result<i64, ApiError> {
    match value {
        v @ (Value::Number(_) | Value::String(_)) => Ok(preferences::integer(v)),
        _ => Err(params::invalid(&[format!("{label} is not a number")])),
    }
}

/// What `create` reads. Minutes stay JSON values: they are cast like
/// Ruby's `to_i`, with a message of their own for a value that has none.
#[derive(Deserialize, Default)]
#[serde(default)]
struct CreateParams {
    task_id: Option<String>,
    planned_minutes: Option<Value>,
    started_at: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct UpdateParams {
    if_planned_minutes: Option<Value>,
    delta: Option<Value>,
    stretch_id: Option<Uuid>,
    /// Cast like a boolean column, so "1" and "false" count.
    auto_extend: Patch<Value>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct FinishParams {
    outcome: Option<String>,
    then: Option<String>,
    ended_at: Option<String>,
}

async fn index(
    ctx: FocusCtx,
    State(state): State<AppState>,
) -> Result<Json<Vec<FocusSession>>, ApiError> {
    let ws = Ws::new(&ctx.account, ctx.zone);
    let rows = sqlx::query(&select("ORDER BY f.started_at DESC LIMIT 50"))
        .bind(ws.account_id)
        .fetch_all(&state.pool)
        .await?;
    Ok(Json(
        rows.iter()
            .map(|row| json(row, ws.zone))
            .collect::<Result<_, _>>()?,
    ))
}

async fn show(
    ctx: FocusCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<FocusSession>, ApiError> {
    let ws = Ws::new(&ctx.account, ctx.zone);
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(json(&find_row(&mut conn, &ws, id).await?, ws.zone)?))
}

/// `POST /focus_sessions`: one session runs at a time, so starting while
/// one runs answers the running one. A client that ran the session offline
/// sends its own `started_at`.
async fn create(
    ctx: FocusCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<FocusSession>), ApiError> {
    let ws = Ws::new(&ctx.account, ctx.zone);
    let mut tx = state.pool.begin().await?;
    let running: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM focus_sessions WHERE account_id = $1 AND ended_at IS NULL ORDER BY id LIMIT 1",
    )
    .bind(ws.account_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(id) = running {
        return Ok((StatusCode::OK, Json(serialize(&mut tx, &ws, id).await?)));
    }
    let p: CreateParams = params.parse()?;
    let task = match params::filled(p.task_id) {
        // Locked: starting resumes a paused task, which writes it back.
        Some(id) => Some(tasks::find_for_update(&mut tx, &ws, &id).await?),
        None => None,
    };
    let now = time::now();
    let asked = p
        .planned_minutes
        .filter(params::present)
        .map(|value| to_i(&value, "Planned minutes"))
        .transpose()?;
    let block_left = task.as_ref().and_then(|t| {
        let (start, end) = (t.f.scheduled_at?, t.scheduled_end(&ws)?);
        (start <= now && end > now).then(|| ceil_minutes(end - now))
    });
    let minutes = asked
        .or(block_left)
        .or_else(|| task.as_ref().map(|t| t.effective_duration(&ws)))
        .unwrap_or_else(|| {
            preferences::integer(&preferences::get(&ctx.account.preferences, "focus_minutes"))
        })
        .clamp(1, MAX_PLANNED);
    let started_at = client_time(p.started_at, &ws);
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO focus_sessions (account_id, task_id, started_at, planned_minutes, created_at, updated_at, user_id) \
         VALUES ($1, $2, $3, $4, $5, $5, $6) RETURNING id",
    )
    .bind(ws.account_id)
    .bind(task.as_ref().map(|t| t.id))
    .bind(started_at)
    .bind(minutes as i32)
    .bind(now)
    .bind(ctx.user.id)
    .fetch_one(&mut *tx)
    .await?;
    let mut changes = Changes::new(ws.account_id);
    changes.created("FocusSession", id);
    if let Some(task) = task.filter(|t| t.f.paused_at.is_some()) {
        let mut resumed = task.clone();
        resumed.f.paused_at = None;
        tasks::save(&mut tx, &mut changes, &ws, &task, resumed, None).await?;
    }
    let body = serialize(&mut tx, &ws, id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(body)))
}

/// Records `stretch` for the session, and answers whether it is new. One
/// without an id always is.
async fn first_time(
    conn: &mut PgConnection,
    focus: Uuid,
    stretch: Option<Uuid>,
) -> Result<bool, sqlx::Error> {
    let Some(stretch) = stretch else {
        return Ok(true);
    };
    let saved = sqlx::query(
        "UPDATE focus_sessions SET stretch_ids = stretch_ids || $2 \
         WHERE id = $1 AND $2 <> ALL (stretch_ids)",
    )
    .bind(focus)
    .bind(stretch)
    .execute(conn)
    .await?;
    Ok(saved.rows_affected() > 0)
}

/// `PATCH` and `PUT /focus_sessions/:id`: extend or shorten the session by
/// `delta` minutes, and turn auto-extend on or off. With `if_planned_minutes`
/// the delta applies only while the session still plans that many minutes,
/// so two devices auto-extending the same session add the time once. A
/// `stretch_id` that the session has already had adds nothing.
async fn update(
    ctx: FocusCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<FocusSession>, ApiError> {
    let ws = Ws::new(&ctx.account, ctx.zone);
    let mut tx = state.pool.begin().await?;
    let mut focus = find_locked(&mut tx, &ws, &id).await?;
    let mut changes = Changes::new(ws.account_id);
    let p: UpdateParams = params.parse()?;
    let expected = p
        .if_planned_minutes
        .filter(params::present)
        .map(|value| to_i(&value, "If planned minutes"))
        .transpose()?;
    if let Some(delta) = p.delta.filter(params::present)
        && expected.is_none_or(|minutes| minutes == focus.planned_minutes)
        && first_time(&mut tx, focus.id, p.stretch_id).await?
    {
        let delta = to_i(&delta, "Delta")?;
        stretch(&mut tx, &mut changes, &ws, &mut focus, delta).await?;
    }
    if let Some(sent) = p.auto_extend.sent() {
        let before = focus.clone();
        focus.auto_extend = sent
            .as_ref()
            .and_then(params::boolean)
            .ok_or_else(|| params::invalid(&["Auto extend must be true or false".into()]))?;
        save(&mut tx, &mut changes, &before, &focus).await?;
    }
    let body = serialize(&mut tx, &ws, focus.id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `POST /focus_sessions/:id/finish`. `then`: "done" completes the task,
/// "done_now" also ends its calendar block at the session's end, "pause"
/// pauses it.
async fn finish(
    ctx: FocusCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<FocusSession>, ApiError> {
    let ws = Ws::new(&ctx.account, ctx.zone);
    let mut tx = state.pool.begin().await?;
    let mut focus = find_locked(&mut tx, &ws, &id).await?;
    let mut changes = Changes::new(ws.account_id);
    let p: FinishParams = params.parse()?;
    if focus.running() {
        let before = focus.clone();
        focus.ended_at = Some(client_time(p.ended_at, &ws).max(focus.started_at));
        focus.outcome = Some(
            p.outcome
                .as_deref()
                .and_then(FocusOutcome::parse)
                .unwrap_or(FocusOutcome::Stopped),
        );
        save(&mut tx, &mut changes, &before, &focus).await?;
    }
    if let Some(id) = focus.task_id {
        let closes = matches!(p.then.as_deref(), Some("done" | "done_now"));
        tasks::lock_for_move(&mut tx, &ws, &id.to_string(), None, closes).await?;
    }
    if let Some(task) = task_of(&mut tx, &ws, &focus).await? {
        match p.then.as_deref().unwrap_or_default() {
            "done" => {
                tasks::complete_task(&mut tx, &mut changes, &ws, &task).await?;
            }
            "done_now" => {
                // `FocusSession#trim_block!`: the block ends when the
                // session did.
                let mut task = task;
                if let (Some(ended), Some(scheduled)) = (focus.ended_at, task.f.scheduled_at)
                    && block_started(&focus, Some(&task), &ws)
                    && ended > scheduled
                {
                    let minutes = ceil_minutes(ended - scheduled).clamp(1, MAX_BLOCK);
                    task = resize_for_focus(&mut tx, &mut changes, &ws, &task, minutes).await?;
                }
                tasks::complete_task(&mut tx, &mut changes, &ws, &task).await?;
            }
            "pause" => {
                let mut paused = task.clone();
                // The session's own end, also when another device ended it:
                // the app tells by it that the session was paused, not the
                // task put off later.
                paused.f.paused_at = focus.ended_at;
                tasks::save(&mut tx, &mut changes, &ws, &task, paused, None).await?;
            }
            _ => {}
        }
    }
    let body = serialize(&mut tx, &ws, focus.id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_extend_catches_up_in_steps_up_to_240() {
        let start = NaiveDateTime::default();
        // (planned, minutes since the start, minutes added)
        for (planned, elapsed, added) in [
            (25, 24, 0),
            (25, 25, 15),
            (25, 40, 30),
            (25, 41, 30),
            (230, 300, 10),
            (240, 300, 0),
        ] {
            let now = start + TimeDelta::minutes(elapsed);
            assert_eq!(
                overdue_extension(start, planned, now),
                added,
                "{planned} planned, {elapsed} elapsed"
            );
        }
    }
}
