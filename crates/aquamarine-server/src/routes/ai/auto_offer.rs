//! The offer of Auto: the mirror of Self-tuning (`self_tuning.rs`). When
//! the member accepted every change of one of their agents on Ask, in 5
//! change sets from different runs over 14 days, it proposes moving the
//! agent to Auto.
//!
//! A set counts once its 24 hours of Undo have passed with every change
//! still applied. Any change of the agent dismissed or undone in the 14
//! days stops the offer. An agent whose tools may reach other people
//! (another service's tools, fetching web pages, publishing) or delete a
//! record is never offered Auto, and neither is one with a model step:
//! the model is given every tool, deletes and publishing included.
//!
//! One offer per agent at a time; after a dismissed or undone one, none
//! for 60 days. The sets counted start after the last offer.
//!
//! The proposal (`agents_set_tier {agent, tier, before}`) always waits for
//! the member and is filed under the agent's first workflow, so Needs you
//! shows it in the agent's group. Accepting it sets the tier through
//! `agents::change_tier`, as Settings, Agents does; Undo puts the tier and
//! workflow switches back.
use aquamarine_core::workflow_steps::Step;
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::agent;
use super::fixed_step;
use super::toolbox::{self, Tool};
use crate::queue::{self, Failure, Job};
use crate::routes::agents::{self, Restore, Tier, TierChange};
use crate::routes::notifications::{self, ForMember};
use crate::routes::tasks::Ws;
use crate::{ApiError, jobs, time};

pub(crate) const TOOL: &str = "agents_set_tier";
/// The undo of [`TOOL`].
pub(crate) const UNDO: &str = "agent_tier";
/// The run context key that marks an offer's run.
pub(crate) const RUN_KEY: &str = "tier_offer";
/// The notification of an agent's first run on Auto.
pub(crate) const NOTICE: &str = "agent_auto";
/// Accepted sets, from different runs, that start an offer.
const ACCEPTED_SETS: usize = 5;
const WINDOW_DAYS: i64 = 14;
const QUIET_DAYS: i64 = 60;
/// How long a set may still be undone, as `UNDO_KEPT` in actions.rs.
const UNDO_HOURS: i64 = 24;

pub(crate) const DESCRIPTION: &str = "Set the agent `agent`'s tier to `tier`, when it is \
     still `before`.";

/// Runs that are not the agent's own work as the member decides it.
const NOT_COUNTED: &str = "r.context ?| array['replay', 'retrying', 'in_place', 'tier_offer'] \
     OR r.context @> '{\"saves\": true}'::jsonb";

/// The tool's definition, for `workspace::tools()`.
pub(super) fn input_schema() -> Value {
    json!({
        "agent": { "type": "string", "description": "The agent's id" },
        "tier": { "type": "string", "enum": ["off", "suggest", "ask", "auto"] },
        "before": { "type": "string", "description": "The agent's tier now" },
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

/// The agent on Ask whose workflow made run `run`, when the run counts.
async fn agent_of(conn: &mut PgConnection, run: Uuid) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT ag.id FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
         WHERE r.id = $1 AND ag.agent_tier = 'ask' AND NOT ({NOT_COUNTED})"
    ))
    .bind(run)
    .fetch_optional(conn)
    .await
}

/// After the member accepted a change of run `run`: queues an offer for
/// the run's agent for when its sets' Undo has run out, unless one is
/// queued or the offer can't come.
pub(super) async fn after_accept(
    conn: &mut PgConnection,
    run: Option<Uuid>,
) -> Result<(), ApiError> {
    let Some(run) = run else { return Ok(()) };
    let Some(agent) = agent_of(conn, run).await? else {
        return Ok(());
    };
    let queued: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $1 AND args->>'agent' = $2 \
         AND claimed_at IS NULL AND failed_at IS NULL)",
    )
    .bind(jobs::AUTO_OFFER)
    .bind(agent.to_string())
    .fetch_one(&mut *conn)
    .await?;
    if queued {
        return Ok(());
    }
    let now = time::now();
    let at = match due(conn, agent, now).await? {
        Due::Now(_) => now,
        Due::At(at) => at,
        Due::No => return Ok(()),
    };
    queue::enqueue(
        conn,
        Job::new(jobs::AUTO_OFFER, json!({ "agent": agent.to_string() })).at(at),
    )
    .await?;
    Ok(())
}

/// After the member undid a change of run `run`: an offer waiting for its
/// agent goes, since an undone change stops it.
pub(super) async fn after_undo(
    conn: &mut PgConnection,
    run: Option<Uuid>,
) -> Result<(), sqlx::Error> {
    let Some(run) = run else { return Ok(()) };
    let Some(agent) = agent_of(conn, run).await? else {
        return Ok(());
    };
    sqlx::query(
        "UPDATE ai_actions SET status = 'replaced', updated_at = $3 \
         WHERE tool = $1 AND arguments->>'agent' = $2 AND status = 'proposed'",
    )
    .bind(TOOL)
    .bind(agent.to_string())
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Whether, and when, agent `agent` is offered Auto.
#[derive(Debug, PartialEq)]
enum Due {
    /// Now, with the sets counted.
    Now(usize),
    /// Once more sets' Undo has run out.
    At(NaiveDateTime),
    No,
}

async fn due(conn: &mut PgConnection, agent: Uuid, now: NaiveDateTime) -> Result<Due, ApiError> {
    let row = sqlx::query(
        "SELECT ag.account_id, \
         (SELECT max(o.created_at) FROM ai_actions o WHERE o.tool = $2 \
          AND o.arguments->>'agent' = $1::text) AS offered, \
         EXISTS (SELECT 1 FROM ai_actions o WHERE o.tool = $2 AND o.arguments->>'agent' = $1::text \
          AND (o.status = 'proposed' OR (o.status IN ('rejected', 'undone') AND o.updated_at >= $3))) \
          AS quiet \
         FROM users ag WHERE ag.id = $1 AND ag.is_agent AND ag.agent_tier = 'ask'",
    )
    .bind(agent)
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
         JOIN workflows w ON w.id = r.workflow_id WHERE w.agent_id = $1 \
         AND a.status IN ('rejected', 'undone') AND a.updated_at >= $2 AND NOT ({NOT_COUNTED}))"
    ))
    .bind(agent)
    .bind(since)
    .fetch_one(&mut *conn)
    .await?;
    if refused {
        return Ok(Due::No);
    }
    // When each set every change of which was accepted had its last one
    // accepted, oldest first.
    let accepted: Vec<NaiveDateTime> = sqlx::query_scalar(&format!(
        "SELECT max(a.applied_at) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         JOIN workflows w ON w.id = r.workflow_id WHERE w.agent_id = $1 AND NOT ({NOT_COUNTED}) \
         GROUP BY r.id HAVING bool_and(a.status = 'applied') AND min(a.applied_at) >= $2 \
         ORDER BY 1"
    ))
    .bind(agent)
    .bind(since)
    .fetch_all(&mut *conn)
    .await?;
    let Some(when) = when_due(&accepted, now) else {
        return Ok(Due::No);
    };
    let account: Uuid = row.try_get("account_id")?;
    if reaches_others_or_deletes(conn, account, agent).await? {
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

/// Whether any of agent `agent`'s workflows may reach other people or
/// delete, by what it is given and by the changes it ever made. A model
/// step is not judged by the tools it is handed: in a saving run, deletes,
/// publishing and other services' tools still wait (`agent::saves_at_once`).
async fn reaches_others_or_deletes(
    conn: &mut PgConnection,
    account: Uuid,
    agent: Uuid,
) -> Result<bool, ApiError> {
    let own = toolbox::own_tools(conn, account).await?;
    let passes = fixed_step::passes();
    let by_name = |name: &str| -> bool {
        if passes.iter().any(|pass| pass.name == name) {
            // What it records is judged from the changes below.
            return false;
        }
        // A tool that is not the workspace's own is another service's.
        own.iter()
            .find(|tool| tool.name == name)
            .is_none_or(Tool::reaches_others_or_deletes)
    };
    let workflows = sqlx::query(
        "SELECT tool, steps, remote_server_ids, fetches FROM workflows WHERE agent_id = $1",
    )
    .bind(agent)
    .fetch_all(&mut *conn)
    .await?;
    for w in &workflows {
        let servers: Vec<Uuid> = w.try_get("remote_server_ids")?;
        if !servers.is_empty() || w.try_get::<bool, _>("fetches")? {
            return Ok(true);
        }
        let steps: Vec<Step> = w
            .try_get::<Option<Value>, _>("steps")?
            .and_then(|steps| serde_json::from_value(steps).ok())
            .unwrap_or_default();
        let tool: Option<String> = w.try_get("tool")?;
        let named = tool
            .iter()
            .cloned()
            .chain(steps.iter().filter_map(|s| match s {
                Step::Tool { tool, .. } => Some(tool.clone()),
                Step::Ai { .. } => None,
            }));
        for name in named {
            if by_name(&name) {
                return Ok(true);
            }
        }
    }
    let made: Vec<(String, bool)> = sqlx::query_as(
        "SELECT DISTINCT a.tool, \
         a.remote_mcp_server_id IS NOT NULL OR a.tool LIKE '%\\_\\_%' FROM ai_actions a \
         JOIN ai_runs r ON r.id = a.ai_run_id JOIN workflows w ON w.id = r.workflow_id \
         WHERE w.agent_id = $1 AND NOT r.context ? 'tier_offer'",
    )
    .bind(agent)
    .fetch_all(&mut *conn)
    .await?;
    Ok(made.iter().any(|(name, remote)| {
        *remote
            || own
                .iter()
                .find(|t| &t.name == name)
                .is_some_and(Tool::reaches_others_or_deletes)
    }))
}

/// `AutoOfferJob`: proposes Auto for `args.agent` when it is due, or
/// queues itself again for when it will be.
pub(crate) async fn offer(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let Some(agent) = args
        .get("agent")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return Ok(());
    };
    let mut tx = pool.begin().await?;
    let row = sqlx::query(
        "SELECT ag.name, ag.account_id, ag.owner_id, \
         (SELECT w.id FROM workflows w WHERE w.agent_id = ag.id ORDER BY w.created_at, w.id LIMIT 1) \
          AS workflow \
         FROM users ag WHERE ag.id = $1 AND ag.is_agent FOR UPDATE",
    )
    .bind(agent)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else { return Ok(()) };
    let (Some(owner), Some(workflow)) = (
        row.try_get::<Option<Uuid>, _>("owner_id")?,
        row.try_get::<Option<Uuid>, _>("workflow")?,
    ) else {
        return Ok(());
    };
    let now = time::now();
    let sets = match due(&mut tx, agent, now).await? {
        Due::Now(sets) => sets,
        Due::At(at) => {
            queue::enqueue(
                &mut tx,
                Job::new(jobs::AUTO_OFFER, json!({ "agent": agent.to_string() })).at(at),
            )
            .await?;
            tx.commit().await?;
            return Ok(());
        }
        Due::No => return Ok(()),
    };
    let account: Uuid = row.try_get("account_id")?;
    let name: String = row.try_get("name")?;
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
        json!({ "agent": agent.to_string(), "tier": Tier::Auto.name(), "before": Tier::Ask.name() }),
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

/// Accepts an offer, or any tier change of this tool: as Settings, Agents
/// sets it, for the member the change waited for. Answers the undo.
pub(super) async fn apply(
    conn: &mut PgConnection,
    ws: &Ws,
    member: Option<Uuid>,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
    let (Some(member), Ok(agent), Some(tier)) = (
        member,
        Uuid::parse_str(text("agent")),
        Tier::parse(text("tier")),
    ) else {
        return Err(ApiError::not_found());
    };
    let (row, before) = agents::change_tier(
        conn,
        (ws.account_id, member),
        agent,
        TierChange::To(tier),
        Some(text("before")),
    )
    .await?;
    Ok((
        json!({ "agent": agent, "name": row["name"], "tier": row["tier"] }),
        json!({ "kind": UNDO, "agent": agent, "member": member, "after": tier.name(),
                "restore": before }),
    ))
}

/// Undoes an accepted offer: the tier and workflow switches as before,
/// unless the tier was changed since.
pub(super) async fn revert(conn: &mut PgConnection, ws: &Ws, undo: &Value) -> Result<(), ApiError> {
    let id = |key: &str| {
        undo.get(key)
            .and_then(Value::as_str)
            .and_then(|s| Uuid::parse_str(s).ok())
            .ok_or_else(ApiError::not_found)
    };
    let restore: Restore =
        serde_json::from_value(undo["restore"].clone()).map_err(|_| ApiError::not_found())?;
    agents::change_tier(
        conn,
        (ws.account_id, id("member")?),
        id("agent")?,
        TierChange::Restore(restore),
        undo["after"].as_str(),
    )
    .await?;
    Ok(())
}

/// After a workflow run ended: the first run of an agent since it went to
/// Auto that saved changes tells the member, with "Back to Ask".
pub(crate) async fn first_auto_run(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let row = sqlx::query(
        "SELECT ag.id, ag.name, ag.account_id, ag.owner_id, \
         (SELECT count(*) FROM ai_actions a WHERE a.ai_run_id = r.id AND a.status = 'applied') \
          AS saved \
         FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
         WHERE r.id = $1 AND ag.agent_tier = 'auto' AND ag.agent_auto_since IS NOT NULL \
         AND r.created_at >= ag.agent_auto_since \
         AND r.context @> '{\"unattended\": true, \"saves\": true}'::jsonb \
         AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.kind = $2 \
           AND n.data->>'agent_id' = ag.id::text AND n.created_at >= ag.agent_auto_since)",
    )
    .bind(run)
    .bind(NOTICE)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(()) };
    let saved: i64 = row.try_get("saved")?;
    let Some(owner) = row.try_get::<Option<Uuid>, _>("owner_id")? else {
        return Ok(());
    };
    if saved == 0 {
        return Ok(());
    }
    let agent: Uuid = row.try_get("id")?;
    let account: Uuid = row.try_get("account_id")?;
    let name: String = row.try_get("name")?;
    let title = match saved {
        1 => format!("{name} saved a change without asking"),
        n => format!("{name} saved {n} changes without asking"),
    };
    let id = notifications::notify_member(
        conn,
        ForMember {
            account,
            user: owner,
            kind: NOTICE,
            title: &title,
            body: Some("Each has Undo in Activity."),
            path: &format!("/{account}/agents"),
        },
    )
    .await?;
    sqlx::query("UPDATE notifications SET data = $2 WHERE id = $1")
        .bind(id)
        .bind(json!({ "agent_id": agent, "agent_name": name }))
        .execute(&mut *conn)
        .await?;
    Ok(())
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
