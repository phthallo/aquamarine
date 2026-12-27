//! What the contract cases and the scenario runner both need to start a run
//! of the assistant or of a workflow and to wait for it.
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use uuid::Uuid;

use crate::{Env, Outcome, Resp, Workspace};

/// A workspace whose user has turned AI on.
pub fn enabled(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    Ok(ws)
}

/// Runs the job that runs each minute and waits until it has ended.
pub fn workflows_job(env: &Env) -> Outcome {
    run_job(env, "WorkflowsDueJob", json!({}))
}

/// Queues one job of `kind` and waits until it has ended.
pub fn run_job(env: &Env, kind: &str, args: Value) -> Outcome {
    let job: i64 = env.scalar(
        sqlx::query_scalar(
            "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) \
             VALUES ($1, $2, now() AT TIME ZONE 'UTC', 1, now() AT TIME ZONE 'UTC') RETURNING id",
        )
        .bind(kind.to_string())
        .bind(args),
    )?;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        // The queue deletes a job that succeeded.
        let failed: Option<bool> = env.scalar(
            sqlx::query_scalar(
                "SELECT (SELECT failed_at IS NOT NULL FROM queue_jobs WHERE id = $1)",
            )
            .bind(job),
        )?;
        match failed {
            None => return Ok(()),
            Some(true) => {
                let error: Option<String> = env.scalar(
                    sqlx::query_scalar("SELECT last_error FROM queue_jobs WHERE id = $1").bind(job),
                )?;
                return Err(format!(
                    "the job {kind} failed: {}",
                    error.unwrap_or_default()
                ));
            }
            Some(false) if Instant::now() > deadline => {
                return Err(format!("the job {kind} did not end"));
            }
            Some(false) => thread::sleep(Duration::from_millis(100)),
        }
    }
}

/// The run once it stops running, or as it is after `limit`.
pub fn finished(ws: &Workspace, run: &str, limit: Duration) -> Result<Resp, String> {
    let deadline = Instant::now() + limit;
    loop {
        let shown = ws.get(&format!("/ai/runs/{run}"))?;
        if shown.at("/status") != &json!("running") || Instant::now() > deadline {
            return Ok(shown);
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Adds the ready-made agent `slug` under `name`, as the "Ready-made" tab
/// does, and answers its user id.
pub fn install_agent(ws: &Workspace, name: &str, slug: &str) -> Result<Value, String> {
    let made = ws.post("/settings/agents", json!({ "name": name, "slug": slug }))?;
    made.status(201)?;
    made.body["agents"]
        .as_array()
        .and_then(|agents| agents.iter().find(|a| a["name"] == json!(name)))
        .map(|a| a["user_id"].clone())
        .ok_or_else(|| format!("the answer lists no agent: {}", made.body))
}

/// The entry `id` of `community/agents/standing/<slug>.json`, and the level
/// the file gives its workflows.
pub fn standing(slug: &str, id: &str) -> Result<(Value, Value), String> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../community/agents/standing")
        .join(format!("{slug}.json"));
    let text = std::fs::read_to_string(&path).map_err(|e| format!("agent {slug}: {e}"))?;
    let pack: Value = serde_json::from_str(&text).map_err(|e| format!("agent {slug}: {e}"))?;
    let entry = pack["workflows"]
        .as_array()
        .and_then(|all| all.iter().find(|w| w["id"] == json!(id)))
        .ok_or_else(|| format!("{slug} has no workflow {id}"))?;
    Ok((entry.clone(), pack["tier"].clone()))
}

/// Adds that workflow for `agent`, as the "Ready-made" tab does.
pub fn add_workflow(ws: &Workspace, agent: &Value, slug: &str, id: &str) -> Result<String, String> {
    let (entry, tier) = standing(slug, id)?;
    ws.create(
        "/workflows",
        json!({ "name": entry["name"], "instructions": entry["instructions"], "starts": entry["starts"],
                "agent_id": agent, "level": tier }),
    )
}

/// Lets the minute job look at the times that `workflow`'s starts reached in
/// the last ten minutes.
pub fn reach(ws: &Workspace, workflow: &str) -> Outcome {
    ws.env.exec(
        sqlx::query(
            "UPDATE workflow_starts SET checked_through = (now() AT TIME ZONE 'UTC') - interval '10 minutes' \
             WHERE workflow_id = $1",
        )
        .bind(Uuid::parse_str(workflow).map_err(|e| e.to_string())?),
    )?;
    workflows_job(ws.env)
}
