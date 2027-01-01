//! A failed workflow run that its member tries again: it is given what
//! started the first one, and no more than that one could reach.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{enabled, finished, free_port, listen_with, workflows_job};
use super::keys::encrypt_pages;
use super::settings::Delivery;
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("retries/keeps-the-record", keeps_the_record),
    case("retries/keeps-the-limits", keeps_the_limits),
    case("retries/change-of-a-deleted-record", change_of_deleted),
];

const DONE: &str = r#"{"choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}]}"#;

/// A model that refuses every request while `down`.
struct Model {
    port: u16,
    down: Arc<AtomicBool>,
    asked: Arc<Mutex<Vec<Delivery>>>,
    stop: Arc<AtomicBool>,
}

impl Model {
    fn new() -> Result<Self, String> {
        let model = Self {
            port: free_port()?,
            down: Arc::new(AtomicBool::new(true)),
            asked: Arc::default(),
            stop: Arc::default(),
        };
        let down = model.down.clone();
        let (asked, stop) = (model.asked.clone(), model.stop.clone());
        listen_with(model.port, asked, stop, move |_, _| {
            match down.load(Ordering::Relaxed) {
                true => (400, r#"{"error":{"message":"No."}}"#),
                false => (200, DONE),
            }
        })?;
        Ok(model)
    }

    fn set_up(&self, ws: &Workspace) -> Result<(), String> {
        let url = format!("http://127.0.0.1:{}/v1", self.port);
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": url, "model": "llama3" }),
        )?;
        Ok(())
    }

    fn asked(&self) -> usize {
        self.asked.lock().unwrap().len()
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// The workflow's newest run once it ended, and its context.
fn newest(env: &Env, ws: &Workspace, workflow: &str) -> Result<(Value, Value), String> {
    let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
    let id = runs.at("/0/id").as_str().ok_or("no runs")?.to_string();
    finished(ws, &id)?;
    let run = ws.get(&format!("/workflows/{workflow}/runs"))?;
    let context = env.scalar(
        sqlx::query_scalar("SELECT context FROM ai_runs WHERE id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    Ok((run.at("/0").clone(), context))
}

fn again(ws: &Workspace, workflow: &str, run: &Value) -> Result<aquamarine_contract::Resp, String> {
    ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "retries": run["id"] }),
    )
}

/// A run that a changed task started is tried again on that task, with the
/// workflow's instructions as they are now, and so is its retry. Once the
/// task is gone the run says so and asks no model.
fn keeps_the_record(env: &Env) -> Outcome {
    let model = Model::new()?;
    let ws = enabled(env)?;
    model.set_up(&ws)?;
    let id = ws.create(
        "/workflows",
        json!({ "name": "Seeds", "instructions": "File it.",
                "starts": [{ "kind": "change", "on_record": "Task", "on_action": "created" }] }),
    )?;
    let task = ws.create("/tasks", json!({ "title": "Buy seeds" }))?;
    workflows_job(env)?;
    let listed = format!("<changed_records>\nTask {task} created\n</changed_records>");
    let (first, _) = newest(env, &ws, &id)?;
    if first["status"] != json!("failed") || !first["prompt"].to_string().contains(&task) {
        return Err(format!("the first run: {first}"));
    }

    ws.patch(
        &format!("/workflows/{id}"),
        json!({ "instructions": "File it well." }),
    )?
    .status(200)?;
    let mut failed = first;
    for down in [true, false] {
        model.down.store(down, Ordering::Relaxed);
        again(&ws, &id, &failed)?.status(201)?;
        let (run, _) = newest(env, &ws, &id)?;
        let prompt = run["prompt"].as_str().unwrap_or_default();
        if !prompt.starts_with("File it well.\n\n") || !prompt.ends_with(&listed) {
            return Err(format!("the prompt of a retry: {prompt}"));
        }
        if (run["status"] == json!("failed")) != down {
            return Err(format!("the retry: {run}"));
        }
        failed = run;
    }

    // The next one's task is deleted before the retry.
    model.down.store(true, Ordering::Relaxed);
    env.exec(
        sqlx::query("UPDATE ai_runs SET created_at = created_at - interval '6 minutes' WHERE workflow_id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    let gone = ws.create("/tasks", json!({ "title": "Book the hall" }))?;
    workflows_job(env)?;
    let (failed, _) = newest(env, &ws, &id)?;
    if !failed["prompt"].to_string().contains(&gone) {
        return Err(format!("the run for the second task: {failed}"));
    }
    ws.delete(&format!("/tasks/{gone}"))?.status(204)?;
    let asked = model.asked();
    again(&ws, &id, &failed)?.refused(422, "The task that started this run was deleted.")?;
    let (run, _) = newest(env, &ws, &id)?;
    if run["status"] != json!("failed")
        || run["error"] != json!("The task that started this run was deleted.")
        || model.asked() != asked
    {
        return Err(format!("the retry for a deleted task: {run}"));
    }

    // Encrypting the notes empties the prompt that names the task.
    encrypt_pages(env, &ws)?;
    again(&ws, &id, &run)?.refused(
        422,
        "What started this run was removed when your notes became end-to-end encrypted.",
    )?;
    if model.asked() != asked {
        return Err("a retry without its record asked the model".into());
    }
    Ok(())
}

/// The retry of a run that a client with limited access started has the same
/// limits, also when the client had full access then and has lost it since.
fn keeps_the_limits(env: &Env) -> Outcome {
    let model = Model::new()?;
    let ws = enabled(env)?;
    model.set_up(&ws)?;
    let client = ws.scoped(&["read:tasks", "write:tasks"])?;
    let session: Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM sessions WHERE identity_id = $1 AND scopes IS NOT NULL")
            .bind(ws.identity_id),
    )?;

    for full in [false, true] {
        let id = ws.create(
            "/workflows",
            json!({ "name": "Seeds", "instructions": "File it.", "level": "auto", "fetches": true,
                    "starts": [{ "kind": "change", "on_record": "Task", "on_action": "created" }] }),
        )?;
        let access = |access: &str| {
            env.exec(
                sqlx::query(
                    "INSERT INTO workflow_clients VALUES ($1, $2, $3, now(), now()) \
                     ON CONFLICT (workflow_id, session_id) DO UPDATE SET access = $3",
                )
                .bind(Uuid::parse_str(&id).unwrap())
                .bind(session)
                .bind(access.to_string()),
            )
        };
        if full {
            access("full")?;
        }
        let made = env.call(
            "POST",
            "/tasks",
            Some(&client),
            Some(&ws.account()),
            Body::Json(&json!({ "title": "New" })),
        )?;
        let task = aquamarine_contract::id_of(&made.body)?;
        workflows_job(env)?;
        let (failed, context) = newest(env, &ws, &id)?;
        if (context["budget"] == json!("limited")) == full {
            return Err(format!("the first run has {context}"));
        }
        if full {
            env.exec(
                sqlx::query("DELETE FROM workflow_clients WHERE workflow_id = $1")
                    .bind(Uuid::parse_str(&id).unwrap()),
            )?;
        }
        again(&ws, &id, &failed)?.status(201)?;
        let (run, context) = newest(env, &ws, &id)?;
        if !run["prompt"].to_string().contains(&task)
            || run["limited_to"] != json!(["read:tasks", "write:tasks"])
            || context["budget"] != json!("limited")
            || context["fetches"] != json!(false)
            || context["saves"] != json!(false)
            || run["started_by"]["id"] != json!(session)
        {
            return Err(format!(
                "full before: {full}: the retry {run} has {context}"
            ));
        }
        // With full access given since, it has the workflow's own reach.
        access("full")?;
        again(&ws, &id, &run)?.status(201)?;
        let (run, context) = newest(env, &ws, &id)?;
        if !run["limited_to"].is_null()
            || context["saves"] != json!(true)
            || context["fetches"] != json!(true)
        {
            return Err(format!("the retry with full access {run} has {context}"));
        }
        ws.delete(&format!("/workflows/{id}"))?.status(204)?;
    }
    Ok(())
}

/// A change that can't be made because its record was deleted says which one
/// it was, and names no note that the server may not read.
fn change_of_deleted(env: &Env) -> Outcome {
    let model = Model::new()?;
    let ws = enabled(env)?;
    model.set_up(&ws)?;
    let asked = ws.post("/ai/runs", json!({ "prompt": "Tidy up" }))?;
    let run = aquamarine_contract::id_of(&asked.body)?;
    finished(&ws, &run)?;
    let task = ws.create("/tasks", json!({ "title": "Book the hall" }))?;
    let note = ws.create("/pages", json!({ "title": "Divorce" }))?;
    let waits = |tool: &str, arguments: Value, summary: &str| -> Result<String, String> {
        let id = Uuid::new_v4();
        env.exec(
            sqlx::query(
                "INSERT INTO ai_actions (id, ai_run_id, user_id, account_id, tool, arguments, \
                 summary, status, created_at, updated_at) SELECT $1, id, user_id, account_id, $3, \
                 $4, $5, 'proposed', now(), now() FROM ai_runs WHERE id = $2",
            )
            .bind(id)
            .bind(Uuid::parse_str(&run).unwrap())
            .bind(tool.to_string())
            .bind(arguments)
            .bind(summary.to_string()),
        )?;
        Ok(id.to_string())
    };
    let fails = |action: &str, why: &str| -> Outcome {
        let done = ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?;
        done.same("/status", json!("failed"))?;
        done.same("/error", json!(why))
    };
    let arguments = json!({ "id": task, "due_on": "2027-02-01" });
    let change = waits(
        "tasks_update",
        arguments,
        "Change task “Book the hall”: due date",
    )?;
    let archive = waits("notes_archive", json!({ "id": note }), "Archive “Divorce”")?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    env.exec(sqlx::query("DELETE FROM pages WHERE id = $1").bind(Uuid::parse_str(&note).unwrap()))?;
    fails(&change, "The task “Book the hall” was deleted.")?;
    super::keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    fails(&archive, "The note that this change needs was deleted.")
}
