//! A workflow's steps, or its one tool, run on one of the member's devices:
//! the device walks them and sends each tool step to the run's tool
//! endpoint with its index and the outputs before it, which the server
//! checks against the saved step.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("device/steps-run-on-device", steps_run_on_device),
    case("device/single-tool-on-device", single_tool_on_device),
    case("device/failed-run-says-why", failed_run_says_why),
];

/// Starts a run of `workflow` that this session's device drives, answering
/// the offer. Unless it is `asked` for now, the session has claimed it.
fn drive(ws: &Workspace, workflow: &str, asked: bool) -> Result<Value, String> {
    let started = ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "asked": asked, "loop": "device" }),
    )?;
    started.status(201)?;
    Ok(started.body.clone())
}

fn step_call(index: usize, name: &str, arguments: Value, outputs: &[&str]) -> Value {
    json!({ "calls": [{
        "id": format!("step-{}", index + 1), "name": name, "arguments": arguments,
        "step": index, "outputs": outputs,
    }] })
}

/// Three tool steps with AI turned off, as tool steps reach no model. Each
/// call must be the next saved step filled with the outputs sent; the last
/// step's filled argument is what is saved.
fn steps_run_on_device(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let steps = json!([
        { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Book the venue" } },
        { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Call the caterer" } },
        { "kind": "tool", "tool": "notes_create", "arguments": { "title": "Party", "body": "Booked: {{step 1}}" } },
    ]);
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Party", "steps": steps, "runs_on": "device", "level": "auto" }),
    )?;
    ws.patch(
        &format!("/workflows/{workflow}"),
        json!({ "starts": [{ "kind": "interval", "every_hours": 1 }] }),
    )?
    .ok()?;
    env.exec(
        sqlx::query(
            "UPDATE workflow_starts SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
             WHERE workflow_id = $1",
        )
        .bind(Uuid::parse_str(&workflow).map_err(|e| e.to_string())?),
    )?;
    ws.post(&format!("/workflows/{workflow}/claim"), json!({}))?
        .same("/steps", steps.clone())?;
    let offer = drive(&ws, &workflow, false)?;
    if offer["steps"] != steps || offer["provider_id"] != Value::Null {
        return Err(format!("the offer is {offer}"));
    }
    let run = offer["run_id"].as_str().ok_or("no run_id")?.to_string();
    let chat: Uuid = env.scalar(
        sqlx::query_scalar("SELECT conversation_id FROM ai_runs WHERE id = $1")
            .bind(Uuid::parse_str(&run).map_err(|e| e.to_string())?),
    )?;
    if offer["conversation_id"] != json!(chat.to_string()) {
        return Err(format!("the offer names another chat than {chat}: {offer}"));
    }
    let calls = format!("/ai/runs/{run}/tool_calls");
    let venue = json!({ "title": "Book the venue" });

    ws.post(
        &calls,
        json!({ "calls": [{ "id": "m", "name": "tasks_create", "arguments": venue }] }),
    )?
    .refused(
        422,
        "Send each tool step of this run alone, with its step and outputs",
    )?;
    ws.post(&calls, step_call(0, "notes_create", venue.clone(), &[]))?
        .refused(422, "Step 1 runs tasks_create, not notes_create")?;
    ws.post(
        &calls,
        step_call(0, "tasks_create", json!({ "title": "Other" }), &[]),
    )?
    .refused(
        422,
        "Step 1's arguments are not the saved ones with the earlier outputs filled in",
    )?;
    let first = ws.post(&calls, step_call(0, "tasks_create", venue.clone(), &[]))?;
    first.same("/results/0/is_error", json!(false))?;
    // The device's model works on, and nothing tells the server when.
    ws.get(&format!("/ai/runs/{run}"))?
        .same("/step", Value::Null)?;
    let made = first
        .at("/results/0/content")
        .as_str()
        .ok_or("step 1 answered no text")?
        .to_string();
    ws.post(&calls, step_call(0, "tasks_create", venue, &[]))?
        .refused(422, "Step 1 has already been run")?;
    // Step 3 after step 1, then step 2: an index at or below the last
    // applied one is refused.
    let body = format!("Booked: {made}");
    let note = ws.post(
        &calls,
        step_call(
            2,
            "notes_create",
            json!({ "title": "Party", "body": body }),
            &[&made, "skipped"],
        ),
    )?;
    note.same("/results/0/is_error", json!(false))?;
    ws.post(
        &calls,
        step_call(
            1,
            "tasks_create",
            json!({ "title": "Call the caterer" }),
            &[&made],
        ),
    )?
    .refused(422, "Step 2 has already been run")?;

    let saved: Option<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT string_agg(tool || ' ' || status, ', ' ORDER BY created_at) \
             FROM ai_actions WHERE ai_run_id = $1",
        )
        .bind(Uuid::parse_str(&run).map_err(|e| e.to_string())?),
    )?;
    if saved.as_deref() != Some("tasks_create applied, notes_create applied") {
        return Err(format!("the run saved {saved:?}"));
    }
    let party: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT body FROM pages WHERE account_id = $1 AND title = 'Party'")
            .bind(ws.account_id),
    )?;
    if party.as_deref().map(str::trim) != Some(body.as_str()) {
        return Err(format!("the note's body is {party:?}, not {body:?}"));
    }
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": "Done." }),
    )?
    .ok()?;
    let listed = ws.get(&format!("/workflows/{workflow}/runs"))?;
    listed.same("/0/status", json!("done"))?;
    // Tool steps alone use no model, so no tokens are missing.
    listed.same("/0/usage", json!(null))?;
    listed.same("/0/ran_on/kind", json!("device"))
}

/// A failed run saves the codes and names of its failure and nothing private
/// that the device sent with them, and its notice leaves out the steps'
/// outputs. It can't be run again while its change, or that of another try
/// of it, is in place, and can once its own is undone.
fn failed_run_says_why(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let steps = json!([
        { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Book the venue" } },
        { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Call the caterer" } },
    ]);
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Party", "steps": steps, "runs_on": "device", "level": "auto" }),
    )?;
    let offer = drive(&ws, &workflow, true)?;
    let run = offer["run_id"].as_str().ok_or("no run_id")?.to_string();
    ws.post(
        &format!("/ai/runs/{run}/tool_calls"),
        step_call(0, "tasks_create", json!({ "title": "Book the venue" }), &[]),
    )?
    .same("/results/0/is_error", json!(false))?;
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({
            "failed": true,
            "error": "Step 1: Dear diary, today\nStep 2 stopped: The provider is busy.",
            "failure": {
                "cause": "overloaded", "status": 529, "kind": "Dear diary, today",
                "request_id": "req_1", "tool": "tasks_create", "step": 2,
                "provider": "elsewhere.example", "note": "Dear diary",
            },
        }),
    )?
    .ok()?;

    let listed = ws.get(&format!("/workflows/{workflow}/runs"))?;
    let mut failure = listed.body[0]["failure"].clone();
    let at = failure.as_object_mut().and_then(|f| f.remove("at"));
    if !at.is_some_and(|at| at.is_string()) {
        return Err(format!("no time in {}", listed.body[0]["failure"]));
    }
    let kept = json!({
        "cause": "overloaded", "status": 529, "request_id": "req_1",
        "tool": "tasks_create", "step": 2, "steps": 2,
    });
    if failure != kept {
        return Err(format!("the run saved {failure}"));
    }
    let told = ws.get("/notifications")?;
    told.same("/0/kind", json!("workflow_failed"))?;
    told.same("/0/body", json!("Step 2 stopped: The provider is busy."))?;

    let again = || {
        ws.post(
            &format!("/workflows/{workflow}/run"),
            json!({ "asked": true, "loop": "device", "retries": run }),
        )
    };
    again()?.refused(
        409,
        "This run already made changes, so it can't be tried again.",
    )?;
    let action = listed.body[0]["actions"][0]["id"]
        .as_str()
        .ok_or("the run lists no change")?;
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()?;
    // An Undo moves the workflow back to Ask, where its changes only wait.
    ws.patch(
        &format!("/workflows/{workflow}"),
        json!({ "level": "auto" }),
    )?
    .status(200)?;
    let second = again()?;
    second.status(201)?;
    let second = second.at("/run_id").as_str().ok_or("no run_id")?;
    ws.post(
        &format!("/ai/runs/{second}/tool_calls"),
        step_call(0, "tasks_create", json!({ "title": "Book the venue" }), &[]),
    )?
    .same("/results/0/is_error", json!(false))?;
    ws.post(
        &format!("/ai/runs/{second}/finish"),
        json!({ "failed": true, "error": "The provider is busy." }),
    )?
    .ok()?;
    again()?.refused(409, "This run was already tried again.")
}

/// A workflow that runs one tool may run on a device, which runs the tool
/// as its run's one step.
fn single_tool_on_device(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let workflow = ws.create(
        "/workflows",
        json!({
            "name": "Venue", "tool": "tasks_create", "tool_arguments": { "title": "Book the venue" },
            "runs_on": "device", "level": "auto",
        }),
    )?;
    let offer = drive(&ws, &workflow, true)?;
    let step = json!([{ "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Book the venue" } }]);
    if offer["steps"] != step {
        return Err(format!("the offer is {offer}"));
    }
    let run = offer["run_id"].as_str().ok_or("no run_id")?.to_string();
    ws.post(
        &format!("/ai/runs/{run}/tool_calls"),
        step_call(0, "tasks_create", json!({ "title": "Book the venue" }), &[]),
    )?
    .same("/results/0/is_error", json!(false))?;
    let made: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM tasks WHERE account_id = $1 AND title = 'Book the venue'",
        )
        .bind(ws.account_id),
    )?;
    if made != 1 {
        return Err(format!("{made} tasks were made, not 1"));
    }
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": "Done." }),
    )?
    .ok()?;
    ws.get(&format!("/workflows/{workflow}/runs"))?
        .same("/0/ran_on/kind", json!("device"))
}
