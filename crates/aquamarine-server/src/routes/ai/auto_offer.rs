//! The offer of Auto: the mirror of Self-tuning (`self_tuning.rs`). When
//! the member accepted every change of one of their workflows on Ask, in 5
//! change sets from different runs over 14 days, it proposes moving that
//! workflow to Auto.
//!
//! A set counts once its 24 hours of Undo have passed with every change
//! still applied. Any change of the workflow dismissed or undone in the 14
//! days stops the offer. A left-off item the member added is no change of
//! the workflow. A workflow whose tools may reach other people
//! (another service's tools, fetching web pages, publishing) or delete a
//! record is never offered Auto.
//!
//! One offer per workflow at a time; after a dismissed or undone one, none
//! for 60 days. The sets counted start after the last offer.
//!
//! The proposal (`workflows_set_level {workflow, level, before}`) always
//! waits for the member and is filed under the workflow, so Needs you shows
//! it in that group. Accepting it sets the level through
//! `workflow_levels::change`; Undo sets it back.
use aquamarine_core::workflow_steps::Step;
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::agent;
use super::fixed_step;
use super::toolbox::{self, Tool};
use crate::queue::{self, Failure, Job};
use crate::routes::notifications::{self, ForMember};
use crate::routes::tasks::Ws;
use crate::routes::workflow_levels::{self, Level};
use crate::routes::workflow_notices;
use crate::routes::workflows;
use crate::{ApiError, jobs, time};

pub(crate) const TOOL: &str = "workflows_set_level";
/// The undo of [`TOOL`].
pub(crate) const UNDO: &str = "workflow_level";
/// The run context key that marks an offer's run.
pub(crate) const RUN_KEY: &str = "tier_offer";
/// The notification of a workflow's first run on Auto.
pub(crate) const NOTICE: &str = "workflow_auto";
/// Accepted sets, from different runs, that start an offer.
const ACCEPTED_SETS: usize = 5;
const WINDOW_DAYS: i64 = 14;
const QUIET_DAYS: i64 = 60;
/// How long a set may still be undone, as `UNDO_KEPT` in actions.rs.
const UNDO_HOURS: i64 = 24;

pub(crate) const DESCRIPTION: &str = "Set the workflow `workflow`'s level to `level`, when it \
     is still `before`.";

/// Runs that are not the workflow's own work as the member decides it.
const NOT_COUNTED: &str = "r.context ?| array['replay', 'retrying', 'in_place', 'tier_offer'] \
     OR r.context @> '{\"saves\": true}'::jsonb";

/// SQL for whether the workflow `w` is one of the member's on Ask.
const ON_ASK: &str = "(w.enabled AND NOT w.suggest_only AND NOT w.saves AND w.proposed_by IS NULL)";

/// The tool's definition, for `workspace::tools()`.
pub(super) fn input_schema() -> Value {
    json!({
        "workflow": { "type": "string", "description": "The workflow's id" },
        "level": { "type": "string", "enum": ["off", "suggest", "ask", "auto"] },
        "before": { "type": "string", "description": "The workflow's level now" },
    })
}

fn tool() -> Tool {
    Tool {
        name: TOOL.to_string(),
        description: DESCRIPTION.to_string(),
        input_schema: json!({ "type": "object", "properties": input_schema() }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    }
}

/// The workflow on Ask that made run `run`, when the run counts.
async fn workflow_of(conn: &mut PgConnection, run: Uuid) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT w.id FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         WHERE r.id = $1 AND {ON_ASK} AND NOT ({NOT_COUNTED})"
    ))
    .bind(run)
    .fetch_optional(conn)
    .await
}

/// After the member accepted a change of run `run`: queues an offer for
/// the run's workflow for when its sets' Undo has run out, unless one is
/// queued or the offer can't come.
pub(super) async fn after_accept(
    conn: &mut PgConnection,
    run: Option<Uuid>,
) -> Result<(), ApiError> {
    let Some(run) = run else { return Ok(()) };
    let Some(workflow) = workflow_of(conn, run).await? else {
        return Ok(());
    };
    let queued: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $1 AND args->>'workflow' = $2 \
         AND claimed_at IS NULL AND failed_at IS NULL)",
    )
    .bind(jobs::AUTO_OFFER)
    .bind(workflow.to_string())
    .fetch_one(&mut *conn)
    .await?;
    if queued {
        return Ok(());
    }
    let now = time::now();
    let at = match due(conn, workflow, now).await? {
        Due::Now(_) => now,
        Due::At(at) => at,
        Due::No => return Ok(()),
    };
    queue::enqueue(conn, job(workflow, at)).await?;
    Ok(())
}

fn job(workflow: Uuid, at: NaiveDateTime) -> Job {
    Job::new(
        jobs::AUTO_OFFER,
        json!({ "workflow": workflow.to_string() }),
    )
    .at(at)
}

/// After the member undid the change `action`: an offer waiting for its
/// run's workflow goes, since an undone change stops it.
pub(super) async fn after_undo(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    let run: Option<Uuid> = sqlx::query_scalar(
        "SELECT ai_run_id FROM ai_actions \
         WHERE id = $1 AND NOT left_off AND ai_run_id IS NOT NULL",
    )
    .bind(action)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(run) = run else { return Ok(()) };
    let Some(workflow) = workflow_of(conn, run).await? else {
        return Ok(());
    };
    sqlx::query(
        "UPDATE ai_actions SET status = 'replaced', updated_at = $3 \
         WHERE tool = $1 AND arguments->>'workflow' = $2 AND status = 'proposed'",
    )
    .bind(TOOL)
    .bind(workflow.to_string())
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Whether, and when, a workflow is offered Auto.
#[derive(Debug, PartialEq)]
enum Due {
    /// Now, with the sets counted.
    Now(usize),
    /// Once more sets' Undo has run out.
    At(NaiveDateTime),
    No,
}

async fn due(conn: &mut PgConnection, workflow: Uuid, now: NaiveDateTime) -> Result<Due, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT w.account_id, \
         (SELECT max(o.created_at) FROM ai_actions o WHERE o.tool = $2 \
          AND o.arguments->>'workflow' = $1::text) AS offered, \
         EXISTS (SELECT 1 FROM ai_actions o WHERE o.tool = $2 \
          AND o.arguments->>'workflow' = $1::text \
          AND (o.status = 'proposed' OR (o.status IN ('rejected', 'undone') AND o.updated_at >= $3))) \
          AS quiet \
         FROM workflows w WHERE w.id = $1 AND {ON_ASK}"
    ))
    .bind(workflow)
    .bind(TOOL)
    .bind(now - TimeDelta::days(QUIET_DAYS))
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(Due::No) };
    if row.try_get::<bool, _>("quiet")? {
        return Ok(Due::No);
    }
    let window = now - TimeDelta::days(WINDOW_DAYS);
    let since = row
        .try_get::<Option<NaiveDateTime>, _>("offered")?
        .map_or(window, |offered| offered.max(window));
    // A change dismissed or undone since then stops it.
    let refused: bool = sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE r.workflow_id = $1 AND NOT a.left_off \
         AND a.status IN ('rejected', 'undone') AND a.updated_at >= $2 AND NOT ({NOT_COUNTED}))"
    ))
    .bind(workflow)
    .bind(since)
    .fetch_one(&mut *conn)
    .await?;
    if refused {
        return Ok(Due::No);
    }
    // When each set every change of which was accepted had its last one
    // accepted, oldest first. A notification, sent or failed, is no change: a
    // run on Ask sends it without the member's accept.
    let accepted: Vec<NaiveDateTime> = sqlx::query_scalar(&format!(
        "SELECT max(a.applied_at) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE r.workflow_id = $1 AND NOT ({NOT_COUNTED}) AND NOT a.left_off \
         AND NOT (a.tool = $3 AND a.status IN ('applied', 'failed')) \
         GROUP BY r.id HAVING bool_and(a.status = 'applied') AND min(a.applied_at) >= $2 \
         ORDER BY 1"
    ))
    .bind(workflow)
    .bind(since)
    .bind(super::workspace::NOTIFY_ME)
    .fetch_all(&mut *conn)
    .await?;
    let Some(when) = when_due(&accepted, now) else {
        return Ok(Due::No);
    };
    let account: Uuid = row.try_get("account_id")?;
    if reaches_others_or_deletes(conn, account, workflow).await? {
        return Ok(Due::No);
    }
    Ok(when)
}

/// From the times each accepted set was last accepted, oldest first:
/// offered now once 5 of them are past their Undo, else when the 5th
/// will be.
fn when_due(accepted: &[NaiveDateTime], now: NaiveDateTime) -> Option<Due> {
    let undo = TimeDelta::hours(UNDO_HOURS);
    let closed = accepted.iter().filter(|at| **at + undo <= now).count();
    if closed >= ACCEPTED_SETS {
        return Some(Due::Now(closed));
    }
    accepted
        .get(ACCEPTED_SETS - 1)
        .map(|at| Due::At(*at + undo))
}

/// Whether the workflow `workflow` may reach other people or delete, by
/// what it is given and by the changes it ever made. A model step is not
/// judged by the tools it is handed: in a saving run, deletes, publishing
/// and other services' tools still wait (`agent::saves_at_once`).
async fn reaches_others_or_deletes(
    conn: &mut PgConnection,
    account: Uuid,
    workflow: Uuid,
) -> Result<bool, ApiError> {
    let own = toolbox::own_tools(conn, account).await?;
    let passes = fixed_step::passes();
    let risky = |tool: &Tool| tool.deletes() || tool.reaches_others_or_deletes();
    let by_name = |name: &str| -> bool {
        if passes.iter().any(|pass| pass.name == name) {
            // What it records is judged from the changes below.
            return false;
        }
        // A tool that is not the workspace's own is another service's.
        own.iter().find(|tool| tool.name == name).is_none_or(risky)
    };
    let w =
        sqlx::query("SELECT tool, steps, remote_server_ids, fetches FROM workflows WHERE id = $1")
            .bind(workflow)
            .fetch_one(&mut *conn)
            .await?;
    let servers: Vec<Uuid> = w.try_get("remote_server_ids")?;
    if !servers.is_empty() || w.try_get::<bool, _>("fetches")? {
        return Ok(true);
    }
    let steps: Vec<Step> = w
        .try_get::<Option<Value>, _>("steps")?
        .and_then(|steps| serde_json::from_value(steps).ok())
        .unwrap_or_default();
    let tool: Option<String> = w.try_get("tool")?;
    let mut named = tool.iter().chain(steps.iter().filter_map(|s| match s {
        Step::Tool { tool, .. } => Some(tool),
        Step::Ai { .. } => None,
    }));
    if named.any(|name| by_name(name)) {
        return Ok(true);
    }
    let made: Vec<(String, bool)> = sqlx::query_as(
        "SELECT DISTINCT a.tool, \
         a.remote_mcp_server_id IS NOT NULL OR a.tool LIKE '%\\_\\_%' FROM ai_actions a \
         JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE r.workflow_id = $1 AND NOT r.context ? 'tier_offer'",
    )
    .bind(workflow)
    .fetch_all(&mut *conn)
    .await?;
    Ok(made
        .iter()
        .any(|(name, remote)| *remote || own.iter().find(|t| &t.name == name).is_some_and(risky)))
}

/// `AutoOfferJob`: proposes Auto for `args.workflow` when it is due, or
/// queues itself again for when it will be.
pub(crate) async fn offer(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let Some(workflow) = args
        .get("workflow")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return Ok(());
    };
    let mut tx = pool.begin().await?;
    let row: Option<(String, Uuid, Uuid)> =
        sqlx::query_as("SELECT name, account_id, user_id FROM workflows WHERE id = $1 FOR UPDATE")
            .bind(workflow)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((name, account, owner)) = row else {
        return Ok(());
    };
    let now = time::now();
    let sets = match due(&mut tx, workflow, now).await? {
        Due::Now(sets) => sets,
        Due::At(at) => {
            queue::enqueue(&mut tx, job(workflow, at)).await?;
            tx.commit().await?;
            return Ok(());
        }
        Due::No => return Ok(()),
    };
    let run = Uuid::new_v4();
    // It reached no model, so the member may take it with AI off.
    sqlx::query(
        "INSERT INTO ai_runs (id, user_id, account_id, prompt, context, conversation_id, \
         workflow_id, status, transcript, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $1, $6, 'done', '[]'::jsonb, $7, $7)",
    )
    .bind(run)
    .bind(owner)
    .bind(account)
    .bind(format!("Offer Auto to {name}"))
    .bind(json!({ RUN_KEY: true, "fixed": true }))
    .bind(workflow)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    agent::propose(
        &mut tx,
        (run, owner, account),
        &tool(),
        json!({
            "workflow": workflow.to_string(),
            "level": Level::Auto.name(),
            "before": Level::Ask.name(),
        }),
        &summary(&name, sets),
        now,
        None,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

fn summary(name: &str, sets: usize) -> String {
    format!(
        "You accepted all of {name}'s changes {sets} times in 2 weeks. Let it save without asking?"
    )
}

/// Accepts an offer, or any change of level by this tool, for the member
/// the change waited for. Answers the undo.
pub(super) async fn apply(
    conn: &mut PgConnection,
    ws: &Ws,
    member: Option<Uuid>,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
    let (Some(member), Ok(id), Some(level), Some(before)) = (
        member,
        Uuid::parse_str(text("workflow")),
        Level::parse(text("level")),
        Level::parse(text("before")),
    ) else {
        return Err(ApiError::not_found());
    };
    let name = workflow_levels::change(conn, (ws.account_id, member), id, before, level).await?;
    Ok((
        json!({ "workflow": id, "name": name, "level": level.name() }),
        json!({ "kind": UNDO, "workflow": id, "member": member, "after": level.name(),
                "before": before.name() }),
    ))
}

/// Undoes an accepted offer: the level as before, unless it was changed
/// since.
pub(super) async fn revert(conn: &mut PgConnection, ws: &Ws, undo: &Value) -> Result<(), ApiError> {
    let text = |key: &str| undo[key].as_str().unwrap_or_default();
    let (Ok(member), Ok(id), Some(after), Some(before)) = (
        Uuid::parse_str(text("member")),
        Uuid::parse_str(text("workflow")),
        Level::parse(text("after")),
        Level::parse(text("before")),
    ) else {
        return Err(ApiError::not_found());
    };
    workflow_levels::change(conn, (ws.account_id, member), id, after, before).await?;
    Ok(())
}

/// After a workflow run ended: the first run of a workflow since it went to
/// Auto that saved changes tells the member, with "Back to Ask".
pub(crate) async fn first_auto_run(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let row: Option<(Uuid, String, Uuid, Uuid, i64)> = sqlx::query_as(
        "SELECT w.id, w.name, w.account_id, w.user_id, \
         (SELECT count(*) FROM ai_actions a WHERE a.ai_run_id = r.id AND a.status = 'applied' \
          AND a.tool <> $3 AND NOT a.left_off AND a.moved_with IS NULL) \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         WHERE r.id = $1 AND w.saves AND r.created_at >= w.auto_since \
         AND r.context @> '{\"unattended\": true, \"saves\": true}'::jsonb \
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.kind = $2 \
           AND n.data->>'workflow_id' = w.id::text AND n.created_at >= w.auto_since)",
    )
    .bind(run)
    .bind(NOTICE)
    .bind(super::workspace::NOTIFY_ME)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((workflow, name, account, owner, saved)) = row else {
        return Ok(());
    };
    if saved == 0 {
        return Ok(());
    }
    let (title, body) = auto_text(&name, saved, saved, 0);
    let id = notifications::notify_member(
        conn,
        ForMember {
            account,
            user: owner,
            kind: NOTICE,
            title: &title,
            body: Some(&body),
            path: &workflows::path(account, workflow),
        },
    )
    .await?;
    sqlx::query("UPDATE notifications SET data = $2 WHERE id = $1")
        .bind(id)
        .bind(json!({ "workflow_id": workflow, "workflow_name": name, "run_id": run }))
        .execute(&mut *conn)
        .await?;
    workflow_notices::sent(conn, workflow).await
}

/// What `workflow`'s [`NOTICE`] `notification` says now, about the run it
/// was sent for; `None` when that run's changes are gone. A margin
/// suggestion is only saved when the member accepts it, and a left-off item
/// when they add it, so neither counts.
pub(crate) async fn first_auto_text(
    conn: &mut PgConnection,
    workflow: Uuid,
    name: &str,
    notification: Uuid,
) -> Result<Option<(String, String)>, sqlx::Error> {
    // One sent before its run was kept is about the last run before it.
    let (saved, undoable, undone): (i64, i64, i64) = sqlx::query_as(
        "SELECT count(*), \
         count(*) FILTER (WHERE a.status = 'applied' AND a.undo IS NOT NULL \
           AND a.undo <> 'null'::jsonb), \
         count(*) FILTER (WHERE a.status = 'undone') \
         FROM notifications n JOIN ai_actions a ON a.ai_run_id = \
           COALESCE((n.data->>'run_id')::uuid, (SELECT r.id FROM ai_runs r \
             WHERE r.workflow_id = $1 AND r.created_at <= n.created_at \
             AND r.context @> '{\"unattended\": true, \"saves\": true}'::jsonb \
             ORDER BY r.created_at DESC LIMIT 1)) \
         WHERE n.id = $2 AND a.status IN ('applied', 'undone') AND a.tool <> $3 \
         AND NOT a.margin_only AND NOT a.left_off AND a.moved_with IS NULL",
    )
    .bind(workflow)
    .bind(notification)
    .bind(super::workspace::NOTIFY_ME)
    .fetch_one(conn)
    .await?;
    Ok((saved > 0).then(|| auto_text(name, saved, undoable, undone)))
}

/// The title and body for a run that saved `saved` changes, of which
/// `undoable` can still be undone and `undone` were.
fn auto_text(name: &str, saved: i64, undoable: i64, undone: i64) -> (String, String) {
    let title = match saved {
        1 => format!("{name} saved a change without asking"),
        n => format!("{name} saved {n} changes without asking"),
    };
    let body = match saved {
        1 if undoable == 1 => "It has Undo in Activity.".into(),
        1 if undone == 1 => "It was undone.".into(),
        n if undoable == n => "Each has Undo in Activity.".into(),
        n if undone == n => "All were undone.".into(),
        n if undone > 0 => format!("{undone} of {n} undone."),
        n if undoable > 0 => format!("{undoable} of {n} can be undone in Activity."),
        _ => String::new(),
    };
    (title, body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(hours_ago: i64, now: NaiveDateTime) -> NaiveDateTime {
        now - TimeDelta::hours(hours_ago)
    }

    #[test]
    fn a_set_counts_once_its_undo_has_run_out() {
        let now = time::now();
        let four_old = [100, 90, 80, 30].map(|h| at(h, now));
        assert_eq!(when_due(&four_old, now), None);
        let fifth_new = [100, 90, 80, 30, 2].map(|h| at(h, now));
        assert_eq!(
            when_due(&fifth_new, now),
            Some(Due::At(at(2, now) + TimeDelta::hours(24)))
        );
        let six_old = [100, 90, 80, 30, 25, 24].map(|h| at(h, now));
        assert_eq!(when_due(&six_old, now), Some(Due::Now(6)));
    }
}
