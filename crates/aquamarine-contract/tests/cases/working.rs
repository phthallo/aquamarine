//! /working (`src/routes/working.rs`): AI work in progress, and Stop.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("working/running-runs-with-steps-and-target", running),
    case("working/stop-ends-a-run-and-its-session", stop),
];

fn run(
    ws: &Workspace,
    prompt: &str,
    context: Value,
    workflow: Option<Uuid>,
) -> Result<Uuid, String> {
    let id = Uuid::new_v4();
    ws.env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, status, workflow_id, created_at, updated_at) VALUES ($1, $2, $3, $1, $4, $5, 'running', $6, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')")
            .bind(id)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(prompt.to_string())
            .bind(context)
            .bind(workflow),
    )?;
    Ok(id)
}

fn workflow(ws: &Workspace, name: &str) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO workflows (account_id, user_id, name, instructions, created_at, updated_at) VALUES ($1, $2, $3, 'Recap', now(), now()) RETURNING id")
            .bind(ws.account_id)
            .bind(ws.user_id)
            .bind(name.to_string()),
    )
}

fn running(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = Uuid::new_v4();
    let asked = run(
        &ws,
        "Plan the hackathon schedule\nwith rooms",
        json!({ "task_ids": [task.to_string()] }),
        None,
    )?;
    env.exec(
        sqlx::query("INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, status, created_at, updated_at) VALUES ($1, $2, $3, 'notes_create', '{}', 'Create note “Run of show”', 'applied', now(), now())")
            .bind(asked)
            .bind(ws.user_id)
            .bind(ws.account_id),
    )?;
    // A finished run is not working.
    env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, status, created_at, updated_at) VALUES ($3, $1, $2, $3, 'Done already', 'done', now(), now())")
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(Uuid::new_v4()),
    )?;
    let recap = workflow(&ws, "Lecture recap")?;
    env.exec(
        sqlx::query("UPDATE workflows SET session_id = gen_random_uuid(), session_next_at = now() AT TIME ZONE 'UTC' + interval '1 minute' WHERE id = $1")
            .bind(recap),
    )?;
    let resp = ws.get("/working")?;
    resp.ok()?;
    resp.same("/count", json!(2))?;
    resp.same("/items/0/kind", json!("waiting"))?;
    resp.same("/items/0/id", json!(recap.to_string()))?;
    resp.same(
        "/items/0/writer",
        json!({ "kind": "workflow", "name": "Lecture recap" }),
    )?;
    resp.same("/items/0/run_number", json!(1))?;
    resp.same("/items/1/kind", json!("run"))?;
    resp.same("/items/1/title", json!("Plan the hackathon schedule"))?;
    resp.same("/items/1/writer/kind", json!("ai"))?;
    resp.same(
        "/items/1/target",
        json!({ "kind": "task", "id": task.to_string() }),
    )?;
    resp.same("/items/1/steps", json!(["Create note “Run of show”"]))?;
    resp.same("/items/1/step_count", json!(1))?;
    let first = ws.get("/working?limit=1")?;
    let next = first
        .at("/next")
        .as_str()
        .ok_or("no next cursor")?
        .to_string();
    ws.get(&format!("/working?limit=1&after={next}"))?
        .same("/items/0/id", json!(asked.to_string()))?;
    // Another member sees none of it.
    let (_, lee_user, _, lee) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee_user.ok_or("no user")?, 0)?;
    env.call(
        "GET",
        "/working",
        Some(&lee),
        Some(&ws.account()),
        Body::None,
    )?
    .same("/count", json!(0))?;
    let token = ws.scoped(&["read:tasks"])?;
    env.call(
        "GET",
        "/working",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .refused(403, "this token cannot use working")?;
    Ok(())
}

fn stop(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let recap = workflow(&ws, "Lecture recap")?;
    let session = Uuid::new_v4();
    let id = run(&ws, "Recap", json!({}), Some(recap))?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET session_id = $2 WHERE id = $1")
            .bind(id)
            .bind(session),
    )?;
    env.exec(
        sqlx::query("UPDATE workflows SET session_id = $2, session_next_at = now() AT TIME ZONE 'UTC' + interval '1 hour' WHERE id = $1")
            .bind(recap)
            .bind(session),
    )?;
    ws.get("/working")?
        .same("/items/0/kind", json!("session"))?;
    ws.post(&format!("/working/{id}/stop"), json!({}))?
        .same("/stopped", json!(true))?;
    let status: String =
        env.scalar(sqlx::query_scalar("SELECT status FROM ai_runs WHERE id = $1").bind(id))?;
    if status != "cancelled" {
        return Err(format!("the run is {status}"));
    }
    let next: Option<chrono::NaiveDateTime> = env.scalar(
        sqlx::query_scalar("SELECT session_next_at FROM workflows WHERE id = $1").bind(recap),
    )?;
    if next.is_some() {
        return Err("the session's next run is still due".into());
    }
    ws.get("/working")?.same("/count", json!(0))?;
    // Stopping twice finds nothing to stop.
    ws.post(&format!("/working/{id}/stop"), json!({}))?
        .status(404)?;
    Ok(())
}
