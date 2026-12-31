//! "Edit with an agent": the member asks one of their agents to edit a note
//! (`in_place::InPlace` with `edit`), and each line the run changes goes into
//! the note without a yes. While the member has the note open, the change is
//! held (`ai_actions.agent_pending`, as edit etiquette holds others) for the
//! open app, which knows where they write: it accepts the change, or has it
//! wait beside the paragraph (`POST /ai/actions/:id/wait`). With the note
//! closed the server saves it, at once or in the `HELD_DUE` job.
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use chrono::NaiveDateTime;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::actions::{self, Action, ActionStatus, ActionsController, UNDO_KEPT};
use super::executor;
use super::rule_passes::REPLACE_LINE;
use super::workspace::in_place::{self, INSERT_AFTER, InPlace};
use crate::auth::Ctx;
use crate::routes::tasks::Ws;
use crate::{ApiError, AppState, params, time};

/// SQL for whether run `r` edits a note.
pub(crate) const EDITS: &str = "(r.context @> '{\"in_place\": {\"edit\": true}}'::jsonb) IS TRUE";

pub(super) fn router() -> Router<AppState> {
    Router::new().route("/ai/actions/{id}/wait", post(wait))
}

/// A change with its tool, arguments and time.
type Change = (Uuid, String, Value, NaiveDateTime);

/// Whether a run with `context` may put the change `tool` with `args` in the
/// note: a change of a line of the note that the member asked it to edit.
pub(super) fn is_one(context: &Map<String, Value>, tool: &str, args: &Map<String, Value>) -> bool {
    context
        .get("in_place")
        .is_some_and(|asked| asked["edit"] == json!(true))
        && [REPLACE_LINE, INSERT_AFTER].contains(&tool)
        && InPlace::of(&Value::Object(context.clone())).is_some_and(|asked| {
            args.get("id")
                .map(params::to_s)
                .and_then(|id| Uuid::parse_str(id.trim()).ok())
                == Some(asked.page_id)
        })
}

/// The line that a change of `tool` names, and its text.
fn parts(tool: &str, args: &Value) -> (String, String) {
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    let line = if tool == INSERT_AFTER {
        "after"
    } else {
        "line"
    };
    (text(line), text("text"))
}

/// How a change that a run makes fits the note as it is saved now.
pub(super) enum Fit {
    Fits,
    /// The member wrote on in the line it rewrites: it waits for them.
    Written,
    /// Why it can't be made, for the run to correct.
    Not(&'static str),
}

/// How the change fits. New text below a line that the member wrote on in goes
/// below it as it reads now.
pub(super) async fn fit(
    conn: &mut PgConnection,
    account: Uuid,
    tool: &str,
    args: &mut Map<String, Value>,
) -> Result<Fit, sqlx::Error> {
    let id = args.get("id").map(params::to_s).unwrap_or_default();
    let body: Option<Option<String>> = sqlx::query_scalar(
        "SELECT body FROM pages WHERE account_id = $1 AND id::text = $2 AND archived_at IS NULL \
         AND ciphertext IS NULL",
    )
    .bind(account)
    .bind(id.trim())
    .fetch_optional(conn)
    .await?;
    let Some(body) = body else {
        return Ok(Fit::Not("The note is no longer there."));
    };
    let body = body.unwrap_or_default();
    let (line, text) = parts(tool, &Value::Object(args.clone()));
    let why = match in_place::edited(&body, tool, &line, &text) {
        Ok(edited) if edited == body => return Ok(Fit::Not("The line already reads so.")),
        Ok(_) => return Ok(Fit::Fits),
        Err(why) => why,
    };
    Ok(match in_place::written_on(&body, &line) {
        Some(now) if tool == INSERT_AFTER && !text.trim().is_empty() => {
            args.insert("after".into(), json!(now));
            Fit::Fits
        }
        Some(_) if tool == REPLACE_LINE && !text.contains('\n') => Fit::Written,
        _ => Fit::Not(why),
    })
}

/// Whether member `user` has note `page` on screen.
pub(super) async fn open(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    page: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM record_views WHERE account_id = $1 AND user_id = $2 \
         AND record_type = 'Page' AND record_id = $3 AND expires_at > $4)",
    )
    .bind(account)
    .bind(user)
    .bind(page)
    .bind(time::now())
    .fetch_one(conn)
    .await
}

/// Member `user` closed note `page`: what its app had not decided is saved now,
/// not at the next run of the job.
pub(crate) async fn closed(
    pool: &PgPool,
    (account, user): (Uuid, Uuid),
    page: Uuid,
) -> Result<(), sqlx::Error> {
    let held: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(&format!(
        "SELECT a.id, a.agent_pending FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.account_id = $1 AND a.user_id = $2 AND a.status = 'proposed' \
         AND a.agent_pending IS NOT NULL AND a.arguments->>'id' = $3 AND {EDITS} \
         ORDER BY a.created_at, a.id"
    ))
    .bind(account)
    .bind(user)
    .bind(page.to_string())
    .fetch_all(pool)
    .await?;
    for (id, since) in held {
        if super::etiquette::save_one(pool, id, since).await.is_err() {
            tracing::warn!(action = %id, "an agent's edit of a closed note waits for the job");
        }
    }
    Ok(())
}

/// The member stopped `run`: what was not in the note yet doesn't go in.
pub(crate) async fn stopped(pool: &PgPool, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE ai_actions a SET status = 'rejected', agent_pending = NULL, updated_at = $2 \
         FROM ai_runs r WHERE r.id = $1 AND a.ai_run_id = r.id AND a.status = 'proposed' \
         AND a.agent_pending IS NOT NULL AND {EDITS}"
    ))
    .bind(run)
    .bind(time::now())
    .execute(pool)
    .await?;
    Ok(())
}

/// The held change `action` of a run that was stopped, however it was: it
/// doesn't go in once the note is closed.
pub(super) async fn drop_held(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_actions SET status = 'rejected', agent_pending = NULL, updated_at = $2 \
         WHERE id = $1",
    )
    .bind(action)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Holds the change for the open app.
pub(super) async fn hold(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_actions SET agent_pending = $2 WHERE id = $1")
        .bind(action)
        .bind(time::now())
        .execute(conn)
        .await?;
    Ok(())
}

/// `POST /ai/actions/:id/wait`: the member writes in the paragraph of a change,
/// so it waits beside it for them as a suggestion does. One that went into the
/// note as they began to write is taken back first.
async fn wait(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let action = actions::locked(&mut tx, ctx.user.id, ctx.account.id, &id.to_string()).await?;
    let edits: Option<bool> =
        sqlx::query_scalar(&format!("SELECT {EDITS} FROM ai_runs r WHERE r.id = $1"))
            .bind(action.ai_run_id)
            .fetch_optional(&mut *tx)
            .await?;
    if edits != Some(true) || ![REPLACE_LINE, INSERT_AFTER].contains(&action.tool.as_str()) {
        return Err(ApiError::not_found());
    }
    let events = match action.status {
        ActionStatus::Applied => match executor::undo(&mut tx, &action, &Ws::of(&ctx)).await {
            Ok((events, _)) => Some(events),
            Err(executor::Failure::Refused(why)) => {
                return Err(ApiError::new(StatusCode::CONFLICT, &why));
            }
            Err(executor::Failure::Api(error)) => return Err(error),
        },
        ActionStatus::Proposed => None,
        _ => return Ok(StatusCode::NO_CONTENT),
    };
    sqlx::query(
        "UPDATE ai_actions SET status = 'proposed', agent_pending = NULL, applied_at = NULL, \
         undo = NULL, result = NULL, updated_at = $2 WHERE id = $1",
    )
    .bind(action.id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if let Some(events) = events {
        events.send(&state.pool);
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The body of the note without the change `action` of such a run, once the
/// note was edited after it: only the lines it wrote go back. `None` when it
/// isn't one, or when its lines were edited.
pub(super) async fn taken_back(
    conn: &mut PgConnection,
    action: &Action,
    undo: &Value,
) -> Result<Option<Value>, sqlx::Error> {
    let before = undo["attrs"]["body"].as_str();
    let (Some(run), Some(before), Some(id)) = (action.ai_run_id, before, undo["id"].as_str())
    else {
        return Ok(None);
    };
    let edits: Option<bool> =
        sqlx::query_scalar(&format!("SELECT {EDITS} FROM ai_runs r WHERE r.id = $1"))
            .bind(run)
            .fetch_optional(&mut *conn)
            .await?;
    if edits != Some(true) {
        return Ok(None);
    }
    let now: Option<Option<String>> = sqlx::query_scalar(
        "SELECT body FROM pages WHERE id::text = $1 AND ciphertext IS NULL FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let (line, text) = parts(&action.tool, &action.arguments);
    Ok(now
        .flatten()
        .zip(in_place::edited(before, &action.tool, &line, &text).ok())
        .and_then(|(now, after)| in_place::taken_back(before, &after, &now))
        .map(|body| json!({ "kind": "page", "id": id, "attrs": { "body": body } })))
}

/// The member's last edit of note `page`, for the line above it: who works or
/// worked, the changes the open app has to decide, oldest first, and those
/// in the note, newest first. `null` once it ended and its changes can't be
/// undone with the rest, as for any set.
pub(crate) async fn last(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    page: Uuid,
    zone: chrono_tz::Tz,
) -> Result<Value, sqlx::Error> {
    let row = sqlx::query(&format!(
        "SELECT r.id, r.status, r.error, COALESCE(ag.name, w.name) AS name FROM ai_runs r \
         LEFT JOIN workflows w ON w.id = r.workflow_id LEFT JOIN users ag ON ag.id = w.agent_id \
         WHERE r.account_id = $1 AND r.user_id = $2 AND {EDITS} \
         AND r.context->'in_place'->>'page_id' = $3 AND r.created_at > $4 \
         ORDER BY r.created_at DESC, r.id DESC LIMIT 1"
    ))
    .bind(account)
    .bind(user)
    .bind(page.to_string())
    .bind(time::now() - UNDO_KEPT)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(Value::Null);
    };
    let run: Uuid = row.try_get("id")?;
    // Newest first, as they are undone.
    let made: Vec<Change> = sqlx::query_as(
        "SELECT id, tool, arguments, applied_at FROM ai_actions WHERE ai_run_id = $1 \
         AND user_id = $2 AND status = 'applied' AND tool = ANY($3) \
         ORDER BY applied_at DESC, id DESC",
    )
    .bind(run)
    .bind(user)
    .bind([REPLACE_LINE, INSERT_AFTER].as_slice())
    .fetch_all(&mut *conn)
    .await?;
    let held: Vec<Change> = sqlx::query_as(
        "SELECT id, tool, arguments, agent_pending FROM ai_actions WHERE ai_run_id = $1 \
         AND user_id = $2 AND status = 'proposed' AND agent_pending IS NOT NULL \
         ORDER BY created_at, id",
    )
    .bind(run)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let listed = |rows: Vec<Change>| -> Vec<Value> {
        rows.into_iter()
            .map(|(id, tool, arguments, at)| {
                json!({
                    "id": id.to_string(), "tool": tool, "arguments": arguments,
                    "at": time::json(at, zone),
                })
            })
            .collect()
    };
    Ok(json!({
        "run_id": run.to_string(),
        "name": row.try_get::<Option<String>, _>("name")?,
        "status": row.try_get::<String, _>("status")?,
        "error": row.try_get::<Option<String>, _>("error")?,
        "held": listed(held),
        "made": listed(made),
    }))
}
