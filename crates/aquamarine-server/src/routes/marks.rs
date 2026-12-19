//! Change marks (G9, G10) and the record a member has open (G11).
//!
//! `GET /records/{kind}/{id}/marks`: the changes the member's agents,
//! workflows and MCP clients made to a note, task or event, and the ones
//! they propose, for the margin marks and the changes button. A change made
//! after the member last opened the marks (`POST .../seen`) is unseen.
//! `GET /records/unseen` lists the notes with unseen changes, for the dot by
//! their titles. `PUT` and `DELETE .../viewing` report the record on screen,
//! which agents then leave alone (`ai::etiquette`).
use axum::Json;
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use chrono::NaiveDateTime;
use serde_json::{Value, json};
use sqlx::Row;
use uuid::Uuid;

use super::ai::etiquette::VIEW_LEASE;
use crate::auth::{Controller, Ctx, Rule};
use crate::params::Params;
use crate::{ApiError, AppState, preferences, time};

pub struct MarksController;

impl Controller for MarksController {
    const PATH: &'static str = "records";
    // Like the AI's changes, only the member's own full session reads them.
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type MarksCtx = Ctx<MarksController>;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/records/unseen", get(unseen))
        .route("/records/{kind}/{id}/marks", get(index))
        .route("/records/{kind}/{id}/seen", post(seen))
        .route("/records/{kind}/{id}/viewing", put(viewing).delete(left))
}

/// The record type and the tool family of each kind in the path.
fn kind(kind: &str) -> Result<(&'static str, &'static str), ApiError> {
    match kind {
        "page" => Ok(("Page", "notes_")),
        "task" => Ok(("Task", "tasks_")),
        "event" => Ok(("CalendarEvent", "events_")),
        _ => Err(ApiError::not_found()),
    }
}

fn record(kind_text: &str, id: &str) -> Result<(&'static str, &'static str, Uuid), ApiError> {
    let (record_type, family) = kind(kind_text)?;
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    Ok((record_type, family, id))
}

/// SQL for the actions `a` that show as marks for the member `$2` in the
/// workspace `$1`: ones a workflow or agent run, or an MCP client, made.
/// The member's own requests to the AI show under its reply instead.
const BY_OTHERS: &str = "a.account_id = $1 AND a.user_id = $2 \
     AND (a.client IS NOT NULL OR EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = a.ai_run_id \
     AND (r.workflow_id IS NOT NULL OR r.context @> '{\"unattended\": true}'::jsonb)))";

/// SQL for the record id an action changes in place, or null.
const TARGET_ID: &str = "(CASE WHEN a.arguments->>'id' ~* \
     '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' \
     THEN (a.arguments->>'id')::uuid END)";

/// Who made a change: an agent, a workflow, or an MCP client, by name.
const WRITER: &str = "CASE WHEN a.client IS NOT NULL THEN 'mcp' \
     WHEN ag.id IS NOT NULL THEN 'agent' WHEN w.id IS NOT NULL THEN 'workflow' ELSE 'ai' END \
     AS writer_kind, COALESCE(a.client, ag.name, w.name) AS writer_name";
const WRITER_JOINS: &str = "LEFT JOIN ai_runs r ON r.id = a.ai_run_id \
     LEFT JOIN workflows w ON w.id = r.workflow_id LEFT JOIN users ag ON ag.id = w.agent_id";

async fn seen_at(
    conn: &mut sqlx::PgConnection,
    ctx: &MarksCtx,
    record_type: &str,
    id: Uuid,
) -> Result<Option<NaiveDateTime>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT seen_at FROM record_seen WHERE account_id = $1 AND user_id = $2 \
         AND record_type = $3 AND record_id = $4",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(record_type)
    .bind(id)
    .fetch_optional(conn)
    .await
}

/// Marks of one record, oldest first: applied changes since the member
/// last looked, and proposals still waiting, seen or not.
async fn index(
    ctx: MarksCtx,
    State(state): State<AppState>,
    Path((kind_text, id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (record_type, family, id) = record(&kind_text, &id)?;
    let mut conn = state.pool.acquire().await?;
    let since = seen_at(&mut conn, &ctx, record_type, id).await?;
    let rows = sqlx::query(&format!(
        "SELECT a.id, a.status, a.tool, a.summary, a.arguments, a.undo, a.depends_on, \
         a.ai_run_id, COALESCE(a.applied_at, a.created_at) AS at, {WRITER} \
         FROM ai_actions a {WRITER_JOINS} \
         WHERE {BY_OTHERS} AND ((a.tool LIKE $3 AND {TARGET_ID} = $4) \
           OR ($6 AND a.tool = 'tasks_create' AND a.status = 'proposed' \
               AND a.arguments->>'page_id' = $4::text AND a.arguments ? 'source_text')) \
         AND ((a.status = 'applied' AND ($5::timestamp IS NULL OR a.applied_at > $5)) \
         OR (a.status = 'proposed' AND a.agent_pending IS NULL)) \
         ORDER BY COALESCE(a.applied_at, a.created_at), a.id LIMIT 200"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(format!("{family}%"))
    .bind(id)
    .bind(since)
    // A task waiting to be made from a line of the note shows on the line.
    .bind(record_type == "Page")
    .fetch_all(&mut *conn)
    .await?;
    let mut marks = Vec::with_capacity(rows.len());
    let mut unseen = 0;
    for row in rows {
        let at: NaiveDateTime = row.try_get("at")?;
        let status: String = row.try_get("status")?;
        let fresh = since.is_none_or(|s| at > s);
        if fresh {
            unseen += 1;
        }
        // A note's text before the change, from its undo record, so the app
        // can find the blocks it touched. Sealed notes keep ciphertext there.
        let undo: Option<Value> = row.try_get("undo")?;
        let before = undo
            .as_ref()
            .filter(|u| u["kind"] == json!("page"))
            .map(|u| u["attrs"]["body"].clone())
            .unwrap_or(Value::Null);
        let depends_on: Vec<Uuid> = row.try_get("depends_on")?;
        marks.push(json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "run_id": row.try_get::<Option<Uuid>, _>("ai_run_id")?.map(|r| r.to_string()),
            "kind": if status == "proposed" { "suggestion" } else { "change" },
            "status": status,
            "tool": row.try_get::<String, _>("tool")?,
            "summary": row.try_get::<String, _>("summary")?,
            "arguments": row.try_get::<Value, _>("arguments")?,
            "before": before,
            "depends_on": depends_on.iter().map(Uuid::to_string).collect::<Vec<_>>(),
            "at": time::json(at, ctx.zone),
            "seen": !fresh,
            "writer": {
                "kind": row.try_get::<String, _>("writer_kind")?,
                "name": row.try_get::<Option<String>, _>("writer_name")?,
            },
        }));
    }
    Ok(Json(json!({
        "seen_at": since.map(|s| time::json(s, ctx.zone)),
        "unseen": unseen,
        "marks": marks,
    })))
}

/// The member has looked at the record's marks: everything made so far is
/// seen.
async fn seen(
    ctx: MarksCtx,
    State(state): State<AppState>,
    Path((kind_text, id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let (record_type, _, id) = record(&kind_text, &id)?;
    sqlx::query(
        "INSERT INTO record_seen (account_id, user_id, record_type, record_id, seen_at) \
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id, user_id, record_type, record_id) \
         DO UPDATE SET seen_at = EXCLUDED.seen_at",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(record_type)
    .bind(id)
    .bind(time::now())
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Notes with unseen changes: id, how many, and who made the latest.
async fn unseen(ctx: MarksCtx, State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT DISTINCT ON (t.id) t.id, count(*) OVER (PARTITION BY t.id) AS count, \
         t.writer_kind FROM (SELECT {TARGET_ID} AS id, a.applied_at, {WRITER} \
         FROM ai_actions a {WRITER_JOINS} WHERE {BY_OTHERS} AND a.status = 'applied' \
         AND a.tool LIKE 'notes_%' AND a.applied_at > $3) t \
         LEFT JOIN record_seen s ON s.account_id = $1 AND s.user_id = $2 \
         AND s.record_type = 'Page' AND s.record_id = t.id \
         WHERE t.id IS NOT NULL AND (s.seen_at IS NULL OR t.applied_at > s.seen_at) \
         ORDER BY t.id, t.applied_at DESC LIMIT 500"
    ))
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    // Older changes are History's, not marks.
    .bind(time::now() - chrono::TimeDelta::days(30))
    .fetch_all(&state.pool)
    .await?;
    let pages = rows
        .iter()
        .map(|row| {
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?.to_string(),
                "count": row.try_get::<i64, _>("count")?,
                "writer_kind": row.try_get::<String, _>("writer_kind")?,
            }))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(Json(json!({ "pages": pages })))
}

/// The record is on screen: `focused` when the member's caret is in it.
/// The app renews this while the member uses the record.
async fn viewing(
    ctx: MarksCtx,
    State(state): State<AppState>,
    Path((kind_text, id)): Path<(String, String)>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let (record_type, _, id) = record(&kind_text, &id)?;
    if !ctx.session.app() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Only the app reports what is on screen.",
        ));
    }
    let focused = params.get("focused").is_some_and(preferences::boolean);
    let now = time::now();
    sqlx::query(
        "INSERT INTO record_views (account_id, user_id, record_type, record_id, focused, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (account_id, user_id, record_type, record_id) \
         DO UPDATE SET focused = EXCLUDED.focused, expires_at = EXCLUDED.expires_at",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(record_type)
    .bind(id)
    .bind(focused)
    .bind(now + VIEW_LEASE)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The record left the screen.
async fn left(
    ctx: MarksCtx,
    State(state): State<AppState>,
    Path((kind_text, id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let (record_type, _, id) = record(&kind_text, &id)?;
    sqlx::query(
        "DELETE FROM record_views WHERE account_id = $1 AND user_id = $2 AND record_type = $3 \
         AND record_id = $4",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .bind(record_type)
    .bind(id)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
