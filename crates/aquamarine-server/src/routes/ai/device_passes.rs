//! The notes agents' rule passes where notes are end-to-end encrypted. The
//! server starts each run at its time as anywhere, but can read none of the
//! notes, so it leaves the run for one of the member's devices
//! (`context.device_pass`). An open app is told of it with the due workflows
//! ([`waiting`]), runs the same rules (`note_agents::passes::over`) on the
//! notes it opened and, only when it found something, sends the changes
//! sealed: the first device to do so has the run, and any later one is
//! refused.
use std::collections::HashSet;

use aquamarine_core::note_agents::passes;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::actions::{self, ActionsController};
use super::corrections;
use super::left_off::lock_accounts;
use super::rule_passes::{
    CHECK_LINES, DISTIL, FIND_HOMES, GARDEN_LINKS, REPLACE_LINE, SPOT_TEMPLATES, reply,
};
use super::sealed_changes::{self, Sealed};
use super::toolbox;
use crate::auth::Ctx;
use crate::params;
use crate::routes::sealed;
use crate::{ApiError, AppState, time};

const WAITING: &str = "waiting";
/// A run older than this is left alone: its notes are long past.
const KEPT_DAYS: i64 = 30;
/// Ten links in each of the most notes a pass reads.
const CHANGES: usize = 2_000;
const BODY_LIMIT: usize = 8 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/ai/runs/{id}/sealed_changes",
        post(take).layer(DefaultBodyLimit::max(BODY_LIMIT)),
    )
}

/// Whether a device runs the pass `name` where notes are encrypted. Merges
/// rewrite the links in every other note in one step, which only the server
/// can, with their text.
pub(super) fn on_device(name: &str) -> bool {
    tools(name).is_some()
}

/// What the pass `name` proposes with.
fn tools(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        GARDEN_LINKS | CHECK_LINES => &[REPLACE_LINE],
        DISTIL => &["notes_upsert"],
        SPOT_TEMPLATES => &["notes_create"],
        FIND_HOMES => &["notes_move", "notes_append"],
        _ => return None,
    })
}

/// Leaves the pass of the run `run` for a device. A try shows what the
/// server would do, and changes nothing.
pub(super) async fn leave(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_runs SET context = context || jsonb_build_object('device_pass', $2::text) \
         WHERE id = $1 AND NOT context ? 'replay'",
    )
    .bind(run)
    .bind(WAITING)
    .execute(conn)
    .await?;
    Ok(())
}

/// Text of the changes that the workflow, or any of its agent's, proposed
/// from a device: by workflow `$1` and agent `$2`.
const EARLIER: &str = "FROM ai_actions a JOIN sealed_changes x ON x.action_id = a.id \
     JOIN ai_runs r ON r.id = a.ai_run_id JOIN workflows w ON w.id = r.workflow_id \
     WHERE (w.id = $1 OR w.agent_id = $2)";

/// The passes that wait for a device of the member, the latest of each
/// workflow, without the runs in `had`, which the app that asks has already
/// looked at. Each is as a due workflow with its `pass`: what the server
/// knows of the notes without their text, and the agent's earlier changes,
/// sealed.
pub(crate) async fn waiting(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    had: &HashSet<String>,
    zone: Tz,
) -> Result<Vec<Value>, ApiError> {
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_none()
    {
        return Ok(Vec::new());
    }
    let now = time::now();
    let rows = sqlx::query(
        "SELECT DISTINCT ON (r.workflow_id) r.id, r.workflow_id, w.name, w.tool, \
         w.agent_id, (SELECT max(d.created_at) FROM ai_runs d WHERE d.workflow_id = w.id \
           AND d.context @> '{\"device_pass\": \"done\"}'::jsonb) AS done_at, \
         (SELECT min(d.created_at) FROM ai_runs d WHERE d.workflow_id = w.id \
           AND d.context @> '{\"device_pass\": \"waiting\"}'::jsonb) AS first_at \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         WHERE r.account_id = $1 AND r.user_id = $2 AND r.created_at > $3 AND r.status = 'done' \
         AND r.context @> '{\"device_pass\": \"waiting\"}'::jsonb \
         AND (w.enabled OR r.context ? 'asked') AND w.tool IS NOT NULL \
         ORDER BY r.workflow_id, r.created_at DESC",
    )
    .bind(account)
    .bind(user)
    .bind(now - TimeDelta::days(KEPT_DAYS))
    .fetch_all(&mut *conn)
    .await?;
    let mut out = Vec::new();
    for row in &rows {
        let run: Uuid = row.try_get("id")?;
        let tool: String = row.try_get("tool")?;
        if had.contains(&run.to_string()) || !on_device(&tool) {
            continue;
        }
        let workflow: Uuid = row.try_get("workflow_id")?;
        let agent: Option<Uuid> = row.try_get("agent_id")?;
        // A run that found nothing still waits, as the server isn't told.
        let first: NaiveDateTime = row.try_get("first_at")?;
        let done: Option<NaiveDateTime> = row.try_get("done_at")?;
        let since = done.unwrap_or(first - TimeDelta::days(1));
        let earlier = sqlx::query(&format!(
            "SELECT a.tool, a.status, a.created_at, a.arguments, {} AS sealed {EARLIER} \
             ORDER BY a.created_at, a.id",
            sealed_changes::SEALED
        ))
        .bind(workflow)
        .bind(agent)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(|row| {
            Ok(json!({
                "tool": row.try_get::<String, _>("tool")?,
                "waiting": row.try_get::<String, _>("status")? == "proposed",
                "at": time::json(row.try_get("created_at")?, zone),
                "arguments": row.try_get::<Value, _>("arguments")?,
                "sealed": row.try_get::<Value, _>("sealed")?,
            }))
        })
        .collect::<Result<Vec<Value>, sqlx::Error>>()?;
        let mut pass = json!({
            "run_id": run.to_string(),
            "tool": tool,
            "earlier": earlier,
        });
        match tool.as_str() {
            CHECK_LINES => pass["written"] = written(conn, account, now, zone).await?,
            FIND_HOMES => {
                pass["unsorted"] = unsorted(conn, account, now).await?;
                let busy = super::rule_passes::others_wrote(conn, account, user, now).await?;
                pass["busy"] = json!(busy.iter().map(Uuid::to_string).collect::<Vec<_>>());
            }
            _ => {}
        }
        out.push(json!({
            "id": workflow.to_string(),
            "name": row.try_get::<String, _>("name")?,
            "since": time::json(since, zone),
            "pass": pass,
        }));
    }
    Ok(out)
}

/// The day of each note that was made and last changed on the same one.
async fn written(
    conn: &mut PgConnection,
    account: Uuid,
    now: NaiveDateTime,
    zone: Tz,
) -> Result<Value, sqlx::Error> {
    let rows: Vec<(Uuid, NaiveDateTime, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, created_at, updated_at FROM pages WHERE account_id = $1 AND kind = 'page' \
         AND archived_at IS NULL AND updated_at > $2",
    )
    .bind(account)
    .bind(now - TimeDelta::days(passes::CHECK_DAYS))
    .fetch_all(conn)
    .await?;
    let days = rows.into_iter().filter_map(|(id, made, changed)| {
        let day = time::date_in(made, zone);
        (day == time::date_in(changed, zone)).then(|| (id.to_string(), json!(day.to_string())))
    });
    Ok(Value::Object(days.collect()))
}

/// The notes a week old at the top level, without tags.
async fn unsorted(
    conn: &mut PgConnection,
    account: Uuid,
    now: NaiveDateTime,
) -> Result<Value, sqlx::Error> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT p.id FROM pages p WHERE p.account_id = $1 AND p.kind = 'page' \
         AND p.archived_at IS NULL AND p.parent_id IS NULL AND p.created_at < $2 \
         AND NOT EXISTS (SELECT 1 FROM taggings g WHERE g.taggable_type = 'Page' \
           AND g.taggable_id = p.id)",
    )
    .bind(account)
    .bind(now - TimeDelta::days(super::rule_passes::HOMELESS_DAYS))
    .fetch_all(conn)
    .await?;
    Ok(json!(ids.iter().map(Uuid::to_string).collect::<Vec<_>>()))
}

/// One change. Unknown fields are refused, so that no text gets here by
/// mistake.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    tool: String,
    /// The note it changes; none for a new template.
    page_id: Option<Uuid>,
    /// The folder that `notes_move` moves it to.
    parent_id: Option<Uuid>,
    may_save: bool,
    sealed: Sealed,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sent {
    /// How many earlier changes the app knew of. With more by now, another
    /// device just proposed some of the same.
    earlier: i64,
    changes: Vec<Change>,
}

fn conflict(code: &str, said: &str) -> ApiError {
    ApiError::with(StatusCode::CONFLICT, json!({ "error": said, "code": code }))
}

/// `POST /ai/runs/:id/sealed_changes { earlier, changes }`: what the app found
/// for a pass that waited for a device. Answers the changes, and in `save` the
/// ids of those that the app saves at once, as the server would have.
async fn take(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let sent: Sent = serde_json::from_slice(&body)
        .map_err(|_| params::invalid(&["The changes do not fit".to_string()]))?;
    if !ctx.session.app() {
        return Err(ApiError::forbidden("Only the app sends these."));
    }
    if sent.changes.is_empty() || sent.changes.len() > CHANGES {
        let said = format!("Send 1 to {CHANGES} changes");
        return Err(params::invalid(&[said]));
    }
    let (user, account) = (ctx.user.id, ctx.account.id);
    let now = time::now();
    let mut tx = state.pool.begin().await?;
    // Removing a member locks the workspace before its workflows and runs.
    lock_accounts(&mut tx, &[account]).await?;
    // Two devices at once: the second waits here for the first.
    let run = sqlx::query(
        "SELECT w.id, w.agent_id, w.tool, r.context @> '{\"saves\": true}'::jsonb AS saves FROM workflows w JOIN ai_runs r \
         ON r.workflow_id = w.id WHERE r.id = $1 AND r.account_id = $2 AND r.user_id = $3 \
         FOR UPDATE OF w",
    )
    .bind(id)
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let workflow: Uuid = run.try_get("id")?;
    // Read again: the run may have been taken while this waited.
    let pass: Option<String> =
        sqlx::query_scalar("SELECT context ->> 'device_pass' FROM ai_runs WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if pass.as_deref() != Some(WAITING) {
        return Err(conflict("taken", "Another device ran this."));
    }
    let known: i64 = sqlx::query_scalar(&format!("SELECT count(*) {EARLIER}"))
        .bind(workflow)
        .bind(run.try_get::<Option<Uuid>, _>("agent_id")?)
        .fetch_one(&mut *tx)
        .await?;
    if known != sent.earlier {
        return Err(conflict("changed", "Another device just proposed some."));
    }
    let name: String = run
        .try_get::<Option<String>, _>("tool")?
        .unwrap_or_default();
    let allowed = tools(&name).unwrap_or_default();
    let saves: bool = run.try_get("saves")?;
    let mut made = Vec::new();
    let mut save = Vec::new();
    for (nth, change) in (0..).zip(&sent.changes) {
        if !allowed.contains(&change.tool.as_str()) {
            return Err(params::invalid(&["Tool is not one of this pass".into()]));
        }
        let creates = change.tool == "notes_create";
        if creates != change.page_id.is_none()
            || (change.tool == "notes_move") != change.parent_id.is_some()
        {
            return Err(params::invalid(&["The change names no note".into()]));
        }
        // One deleted or moved to the trash since the app looked.
        let ids: Vec<Uuid> = change.page_id.into_iter().chain(change.parent_id).collect();
        let there: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM pages WHERE account_id = $1 AND id = ANY($2) \
             AND archived_at IS NULL",
        )
        .bind(account)
        .bind(&ids)
        .fetch_one(&mut *tx)
        .await?;
        if there != ids.len() as i64 {
            continue;
        }
        let mut args = json!({});
        if let Some(page) = change.page_id {
            args["id"] = json!(page.to_string());
        }
        if let Some(parent) = change.parent_id {
            args["parent_id"] = json!(parent.to_string());
        }
        if creates {
            args["template"] = json!(true);
        }
        // Of a move the ids say all, and the app leaves out the others itself.
        if change.parent_id.is_some() {
            let tool = toolbox::workspace_tool(&mut tx, account, &change.tool, false, true).await?;
            let tool = tool.ok_or_else(ApiError::internal)?;
            if corrections::was_refused(&mut tx, (account, user), (&tool, &args, "")).await? {
                continue;
            }
        }
        let may_save = change.may_save && name != CHECK_LINES;
        let saved = saves && may_save;
        let by = (id, user, account);
        // They are listed by time, in the order they were found.
        let at = now + TimeDelta::microseconds(nth);
        let action =
            sealed_changes::propose(&mut tx, by, &change.tool, args, &change.sealed, at).await?;
        sqlx::query("UPDATE ai_actions SET margin_only = $2, waits_for_member = $3 WHERE id = $1")
            .bind(action)
            .bind(change.tool == REPLACE_LINE && !may_save)
            .bind(!saved)
            .execute(&mut *tx)
            .await?;
        made.push(action);
        if saved {
            save.push(action.to_string());
        }
    }
    // The runs before it, which no device took, are over with it.
    sqlx::query(
        "UPDATE ai_runs SET context = context || '{\"device_pass\": \"done\"}'::jsonb \
         WHERE workflow_id = $1 AND context @> '{\"device_pass\": \"waiting\"}'::jsonb \
         AND created_at <= (SELECT created_at FROM ai_runs WHERE id = $2)",
    )
    .bind(workflow)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE ai_runs SET reply = $2, updated_at = $3 WHERE id = $1")
        .bind(id)
        .bind(reply(save.len(), made.len() - save.len(), 0, &[]))
        .bind(now)
        .execute(&mut *tx)
        .await?;
    crate::routes::workflows::tell_of_late(&mut tx, id).await?;
    let shown = actions::json_of(&mut tx, user, &made, ctx.zone).await?;
    tx.commit().await?;
    Ok(Json(json!({ "actions": shown, "save": save })))
}
