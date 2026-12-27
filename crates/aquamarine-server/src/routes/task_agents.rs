//! What the task agents (WP 7.5) leave for the member, outside change sets.
//! - `GET /stuck_tasks`: the tasks the Stuck detector flagged (G22), oldest
//!   flag first, each with its agent for its group in Needs you.
//! - `POST /stuck_tasks/:task_id/keep`: not stuck; it comes back after 3
//!   more moves or 14 more idle days.
//! - `POST /stuck_tasks/:task_id/split`: subtasks from the member's model,
//!   proposed as one set; 422 with the reason when none came.
//! - `GET /follow_ups`: Waiting-on's drafted follow-ups (G24) of tasks
//!   still paused, each with the person's name where it can be read.
//! - `POST /follow_ups/:id/sent`: the member sent it themselves.
//! - `GET /best_hours`: the member's best hours (G26), for Today's band.
//!
//! The lists leave out what the member put off with Tomorrow in Needs you.
//!
//! Like Needs you, only the member's own full session reads these.
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::routes::ai::{require_ai_enabled, task_agents};
use crate::routes::{identity, needs};
use crate::{ApiError, AppState, time};

pub struct StuckTasksController;

impl Controller for StuckTasksController {
    const PATH: &'static str = "stuck_tasks";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type StuckCtx = Ctx<StuckTasksController>;

pub struct FollowUpsController;

impl Controller for FollowUpsController {
    const PATH: &'static str = "follow_ups";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type FollowUpsCtx = Ctx<FollowUpsController>;

pub struct BestHoursController;

impl Controller for BestHoursController {
    const PATH: &'static str = "best_hours";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/best_hours", get(best_hours))
        .route("/stuck_tasks", get(stuck))
        .route("/stuck_tasks/{task_id}/keep", post(keep))
        .route("/stuck_tasks/{task_id}/split", post(split))
        .route("/follow_ups", get(follow_ups))
        .route("/follow_ups/{id}/sent", post(sent))
}

/// The most stuck tasks answered; the Stuck detector rarely finds more.
const STUCK_LIMIT: i64 = 50;

async fn stuck(ctx: StuckCtx, State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let rows = sqlx::query(&format!(
        "SELECT s.task_id, s.reason, s.moves, s.flagged_at, t.title, t.due_on, t.parent_id, \
         s.agent_id, u.name AS agent_name \
         FROM stuck_tasks s JOIN tasks t ON t.id = s.task_id \
         LEFT JOIN users u ON u.id = s.agent_id \
         WHERE s.account_id = $1 AND s.user_id = $2 AND s.kept_at IS NULL \
         AND t.completed_at IS NULL AND t.status <> 'wont_do' AND {} \
         ORDER BY s.flagged_at, s.task_id LIMIT $3",
        needs::awake_sql("stuck", "s.task_id", time::today(ctx.zone))
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(STUCK_LIMIT)
    .fetch_all(&mut *conn)
    .await?;
    let stuck = rows
        .iter()
        .map(|row| {
            let agent: Option<Uuid> = row.try_get("agent_id")?;
            let name: Option<String> = row.try_get("agent_name")?;
            Ok(json!({
                "task_id": row.try_get::<Uuid, _>("task_id")?,
                "title": row.try_get::<String, _>("title")?,
                "parent_id": row.try_get::<Option<Uuid>, _>("parent_id")?,
                "reason": row.try_get::<String, _>("reason")?,
                "moves": row.try_get::<i32, _>("moves")?,
                "due_on": row.try_get::<Option<chrono::NaiveDate>, _>("due_on")?.map(|d| d.to_string()),
                "flagged_at": time::json(row.try_get("flagged_at")?, ctx.zone),
                "agent": agent.zip(name).map(|(id, name)| json!({ "id": id, "name": name })),
            }))
        })
        .collect::<Result<Vec<Value>, sqlx::Error>>()?;
    Ok(Json(json!({ "stuck": stuck })))
}

fn task_id(text: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(text).map_err(|_| ApiError::not_found())
}

async fn keep(
    ctx: StuckCtx,
    State(state): State<AppState>,
    Path(task): Path<String>,
) -> Result<StatusCode, ApiError> {
    let task = task_id(&task)?;
    let kept = sqlx::query(
        "UPDATE stuck_tasks SET kept_at = $4, kept_moves = moves \
         WHERE account_id = $1 AND user_id = $2 AND task_id = $3",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(task)
    .bind(time::now())
    .execute(&state.pool)
    .await?;
    if kept.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn split(
    ctx: StuckCtx,
    State(state): State<AppState>,
    Path(task): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let task = task_id(&task)?;
    match task_agents::split(&state.pool, ctx.account.id, ctx.user.id, task).await? {
        Ok((run, count)) => Ok(Json(json!({ "run_id": run, "count": count }))),
        Err(message) => Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, &message)),
    }
}

/// The follow-ups waiting to be sent, of tasks still paused, oldest first.
/// The member's best hours (G26) on the workspace's clock, or null until
/// Best hours has found them: `{best_hours: {start: "09:00", end: "11:00"}}`.
async fn best_hours(
    ctx: Ctx<BestHoursController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let row: Option<(i32, i32)> = sqlx::query_as(
        "SELECT start_minute, end_minute FROM best_hours WHERE account_id = $1 AND user_id = $2",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(Json(json!({
        "best_hours": row.map(|(start, end)| json!({
            "start": task_agents::clock_of(start),
            "end": task_agents::clock_of(end),
        })),
    })))
}

async fn follow_ups(
    ctx: FollowUpsCtx,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let rows = sqlx::query(&format!(
        "SELECT f.id, f.task_id, t.title, f.person_ref, f.text, f.created_at, \
         a.id AS agent_id, a.name AS agent_name \
         FROM follow_ups f JOIN tasks t ON t.id = f.task_id \
         LEFT JOIN LATERAL (SELECT u.id, u.name FROM workflows w JOIN users u ON u.id = w.agent_id \
           WHERE w.account_id = f.account_id AND w.user_id = f.user_id AND w.tool = $3 \
           ORDER BY w.created_at LIMIT 1) a ON true \
         WHERE f.account_id = $1 AND f.user_id = $2 AND f.sent_at IS NULL \
         AND t.paused_at IS NOT NULL AND t.completed_at IS NULL AND {} \
         ORDER BY f.created_at, f.id LIMIT $4",
        needs::awake_sql("follow_up", "f.id", time::today(ctx.zone))
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(task_agents::FOLLOW_UPS)
    .bind(STUCK_LIMIT)
    .fetch_all(&mut *conn)
    .await?;
    let (people, merges) = if rows.is_empty() {
        Default::default()
    } else {
        (
            task_agents::people(&mut conn, ctx.account.id).await?,
            identity::standing(&mut conn, ctx.account.id).await?,
        )
    };
    let items = rows
        .iter()
        .map(|row| {
            let person_ref: String = row.try_get("person_ref")?;
            let person_ref = merges.link(&person_ref);
            let person = people
                .iter()
                .find(|p| person_ref.strip_prefix("people/") == Some(p.id.as_str()))
                .and_then(|p| p.names.first().cloned());
            let agent: Option<Uuid> = row.try_get("agent_id")?;
            let name: Option<String> = row.try_get("agent_name")?;
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?,
                "task_id": row.try_get::<Uuid, _>("task_id")?,
                "title": row.try_get::<String, _>("title")?,
                "person_ref": person_ref,
                "person": person,
                "text": row.try_get::<String, _>("text")?,
                "created_at": time::json(row.try_get("created_at")?, ctx.zone),
                "agent": agent.zip(name).map(|(id, name)| json!({ "id": id, "name": name })),
            }))
        })
        .collect::<Result<Vec<Value>, sqlx::Error>>()?;
    Ok(Json(json!({ "follow_ups": items })))
}

/// Mark sent: the member sent it themselves. The app logs the message with
/// the person in People, sealing it where People is encrypted.
async fn sent(
    ctx: FollowUpsCtx,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let id = task_id(&id)?;
    let marked = sqlx::query(
        "UPDATE follow_ups SET sent_at = $4 \
         WHERE account_id = $1 AND user_id = $2 AND id = $3 AND sent_at IS NULL",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(id)
    .bind(time::now())
    .execute(&state.pool)
    .await?;
    if marked.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}
