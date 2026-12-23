//! The Reviewer (G14): a standing agent that looks at another agent's
//! change set when its run ends, before Needs you shows it.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[case("reviewer/holds-repeated-and-stale-sets", holds)];

/// Kim, with AI on and a model, in a workspace of her own.
pub(super) fn with_model(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    Ok(ws)
}

/// Adds an agent with one workflow its member's device runs, and answers
/// the agent's and the workflow's ids.
fn agent(ws: &Workspace, body: Value) -> Result<(String, String), String> {
    let made = ws.post("/settings/agents", body.clone())?;
    made.status(201)?;
    let id = made.body["agents"]
        .as_array()
        .and_then(|agents| agents.iter().find(|a| a["name"] == body["name"]))
        .and_then(|a| a["user_id"].as_str())
        .map(str::to_string)
        .ok_or_else(|| format!("the answer lists no agent: {}", made.body))?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": format!("{} tonight", body["name"].as_str().unwrap_or("")),
                "instructions": "Propose today's changes.", "runs_on": "device",
                "level": "ask", "agent_id": id }),
    )?;
    Ok((id, workflow))
}

/// One run of `workflow` on the member's device that proposes `calls`,
/// with `meanwhile` done before it finishes. Answers the run's id.
pub(super) fn run(
    ws: &Workspace,
    workflow: &str,
    calls: Value,
    meanwhile: impl FnOnce() -> Outcome,
) -> Result<String, String> {
    let started = ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "asked": true, "loop": "device" }),
    )?;
    started.status(201)?;
    let run = started
        .at("/run_id")
        .as_str()
        .ok_or("the answer has no run_id")?
        .to_string();
    ws.post(
        &format!("/ai/runs/{run}/tool_calls"),
        json!({ "calls": calls }),
    )?
    .same("/results/0/is_error", json!(false))?;
    meanwhile()?;
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": "Done.", "failed": false }),
    )?
    .same("/status", json!("done"))?;
    Ok(run)
}

/// What the Reviewer said about run `run`'s change, as Needs you reads it.
fn review_of(ws: &Workspace, run: &str) -> Result<Value, String> {
    let waiting = ws.get("/ai/actions?status=proposed")?;
    waiting
        .body
        .as_array()
        .and_then(|all| all.iter().find(|a| a["run_id"] == json!(run)))
        .map(|a| a["review"].clone())
        .ok_or_else(|| format!("run {run} has no waiting change: {}", waiting.body))
}

pub(super) fn reviews(env: &Env, ws: &Workspace) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM notifications WHERE account_id = $1 AND kind = 'workflow_review'",
        )
        .bind(ws.account_id),
    )
}

/// With the Reviewer on Auto, a set whose changes already wait from
/// another agent, and one whose task was edited while its run went, are
/// held back: out of the Needs you count, with no notification, each with
/// a reason and a receipt whose Undo puts the set back. On Ask it holds
/// nothing and only gives the reason.
fn holds(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (_, sorter) = agent(&ws, json!({ "name": "Sorter" }))?;
    let (_, planner) = agent(&ws, json!({ "name": "Planner" }))?;
    let (reviewer, reviewing) = agent(&ws, json!({ "name": "Reviewer", "slug": "reviewer" }))?;
    ws.post(
        "/settings/agents",
        json!({ "name": "Second", "slug": "reviewer" }),
    )?
    .refused(422, "You already have this agent")?;
    let reviewing = format!("/workflows/{reviewing}");
    ws.patch(&reviewing, json!({ "level": "auto" }))?.ok()?;
    let task = ws.create("/tasks", json!({ "title": "Sponsor packets" }))?;
    let create = |title: &str| json!([{ "id": "a", "name": "tasks_create", "arguments": { "title": title } }]);

    run(&ws, &sorter, create("Call Maya"), || Ok(()))?;
    ws.get("/needs")?.same("/count", json!(1))?;
    let repeated = run(&ws, &planner, create(" call maya "), || Ok(()))?;
    ws.get("/needs")?.same("/count", json!(1))?;
    let held = review_of(&ws, &repeated)?;
    if held["kind"] != json!("duplicate")
        || held["held"] != json!(true)
        || held["reason"] != json!("Already waiting from Sorter.")
    {
        return Err(format!("the repeated set was reviewed as {held}"));
    }

    let edit = || {
        ws.patch(
            &format!("/tasks/{task}"),
            json!({ "notes": "4 of 6 sent." }),
        )?
        .ok()
    };
    let update =
        json!([{ "id": "u", "name": "tasks_update", "arguments": { "id": task, "priority": 3 } }]);
    let stale = run(&ws, &sorter, update, edit)?;
    ws.get("/needs")?.same("/count", json!(1))?;
    let found = review_of(&ws, &stale)?;
    if found["kind"] != json!("stale")
        || found["reason"] != json!("“Sponsor packets” changed after Sorter proposed this.")
    {
        return Err(format!("the stale set was reviewed as {found}"));
    }
    // Only the set that still waits notified.
    if reviews(env, &ws)? != 1 {
        return Err("a set the Reviewer held back sent a notification".into());
    }

    let receipt = held["receipt_id"]
        .as_str()
        .ok_or("the hold has no receipt")?;
    let undone = ws.post(&format!("/ai/actions/{receipt}/undo"), json!({}))?;
    undone.same("/status", json!("undone"))?;
    ws.get("/needs")?.same("/count", json!(2))?;
    if review_of(&ws, &repeated)? != Value::Null {
        return Err("the set put back still says it is held".into());
    }
    let reviewer_id = Uuid::parse_str(&reviewer).map_err(|e| e.to_string())?;
    let week = ws.get(&format!("/agents/{reviewer_id}"))?;
    week.same("/week/done", json!(2))?;
    week.same("/week/undone", json!(1))?;

    ws.patch(&reviewing, json!({ "level": "ask" }))?.ok()?;
    let noted = run(&ws, &planner, create("Call Maya"), || Ok(()))?;
    // Planner's own earlier " call maya " is replaced by this run's, so
    // Sorter's and this one wait.
    ws.get("/needs")?.same("/count", json!(2))?;
    let note = review_of(&ws, &noted)?;
    if note["held"] != json!(false) || note["receipt_id"] != Value::Null {
        return Err(format!("on Ask the Reviewer still held the set: {note}"));
    }
    Ok(())
}
