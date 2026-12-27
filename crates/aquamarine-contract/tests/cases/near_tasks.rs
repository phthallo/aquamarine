//! An open task that already covers one that a run would make
//! (`src/routes/ai/near_tasks.rs`).
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::enabled;
use super::sources::{Calls, Services};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "near-tasks/a-covered-task-gets-only-what-it-lacks",
        completed,
    ),
    case("near-tasks/a-task-asked-for-outright-is-made", outright),
    case("near-tasks/a-call-left-unanswered-makes-its-task", left),
    case("near-tasks/a-run-that-may-not-read-tasks", may_not_read),
];

const FLYERS: &str = "Print flyers for the fair";
const DAY: &str = "2027-03-05";

fn start(env: &Env) -> Result<(Workspace<'_>, Services), String> {
    let ws = enabled(env)?;
    let services = Services::start()?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": services.at("/v1"), "model": "llama3", "selected": true }),
    )?;
    Ok((ws, services))
}

fn make(args: Value) -> Calls {
    vec![("tasks_create".into(), args)]
}

/// Runs `prompt` as an entry of the journal.
fn write(ws: &Workspace, services: &Services, prompt: &str, turns: Vec<Calls>) -> Outcome {
    let entry = json!({ "prompt": prompt, "context": { "capture": true } });
    services.ask(ws, entry, turns).map(|_| ())
}

fn open_tasks_are(ws: &Workspace, expected: &[&str]) -> Outcome {
    let made: Vec<String> = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT coalesce(array_agg(title::text ORDER BY created_at), '{}') FROM tasks \
             WHERE account_id = $1 AND status NOT IN ('done', 'wont_do')",
        )
        .bind(ws.account_id),
    )?;
    (made == expected)
        .then_some(())
        .ok_or(format!("the open tasks are {made:?}"))
}

/// The covered task keeps each value it has, and no second one is made.
fn completed(env: &Env) -> Outcome {
    let time = "2027-03-05T10:00:00.000Z";
    // (what the open task has, what the entry adds, what the task has then)
    for (has, sent, expected) in [
        (
            json!({ "due_on": DAY, "duration_minutes": 20 }),
            json!({ "scheduled_at": time, "duration_minutes": 60, "notes": "At the library", "priority": 3 }),
            json!({ "due_on": DAY, "scheduled_at": time, "duration_minutes": 20, "notes": "At the library", "priority": 0 }),
        ),
        (
            json!({ "due_on": DAY, "notes": "A5, 200 copies" }),
            json!({ "due_on": "2027-03-09", "scheduled_at": "2027-03-09T10:00:00Z", "notes": "for the fair" }),
            json!({ "due_on": DAY, "scheduled_at": null, "notes": "A5, 200 copies" }),
        ),
    ] {
        let (ws, services) = start(env)?;
        let mut task = has;
        task["title"] = json!(FLYERS);
        let id = ws.create("/tasks", task)?;
        let mut args = sent;
        args["title"] = json!("Print stuff");
        let mut again = args.clone();
        again["same_as"] = json!(id);
        write(&ws, &services, "print stuff", vec![make(args), make(again)])?;
        let now = ws.get(&format!("/tasks/{id}"))?;
        for (key, value) in expected.as_object().into_iter().flatten() {
            now.same(&format!("/{key}"), value.clone())?;
        }
        open_tasks_are(&ws, &[FLYERS])?;
    }
    Ok(())
}

/// Also under a title that is open, and after the member edits the change.
fn outright(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let flyers = ws.create("/tasks", json!({ "title": FLYERS }))?;
    let args = json!({ "title": FLYERS });
    let mut again = args.clone();
    again["differs_from"] = json!([flyers]);
    let ask = json!({ "prompt": format!("add another task: {FLYERS}") });
    let run = services.ask(&ws, ask, vec![make(args), make(again)])?;
    let run = ws.get(&format!("/ai/runs/{run}"))?;
    let action = run.at("/actions/0/id").as_str().unwrap_or_default();
    let edited = json!({ "arguments": { "title": FLYERS, "due_on": DAY } });
    ws.patch(&format!("/ai/actions/{action}"), edited)?.ok()?;
    ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    open_tasks_are(&ws, &[FLYERS, FLYERS])
}

fn left(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    ws.create("/tasks", json!({ "title": FLYERS }))?;
    let tickets = make(json!({ "title": "Print tickets" }));
    write(&ws, &services, "print tickets", vec![tickets])?;
    open_tasks_are(&ws, &[FLYERS, "Print tickets"])
}

/// A run whose token may only write tasks learns no title.
fn may_not_read(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3", "api_key": "sk-x" }),
    )?;
    ws.create("/tasks", json!({ "title": FLYERS }))?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": "Make tasks.", "runs_on": "device" }),
    )?;
    for (scopes, told_of) in [
        (json!(["write:tasks"]), false),
        (json!(["read:tasks", "write:tasks"]), true),
    ] {
        let started = ws.post(
            &format!("/workflows/{workflow}/run"),
            json!({ "asked": true, "loop": "device" }),
        )?;
        started.status(201)?;
        let run = started.at("/run_id").as_str().unwrap_or_default();
        env.exec(
            sqlx::query("UPDATE ai_runs SET context = context || jsonb_build_object('limited_to', $2::jsonb) WHERE id = $1")
                .bind(Uuid::parse_str(run).map_err(|e| e.to_string())?)
                .bind(&scopes),
        )?;
        let call =
            json!({ "id": "a", "name": "tasks_create", "arguments": { "title": "Print stuff" } });
        let answer = ws.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": [call] }),
        )?;
        answer.status(200)?;
        let told = answer.at("/results/0/content").to_string();
        if told.contains("flyers") != told_of {
            return Err(format!("with {scopes} the run was told {told}"));
        }
        ws.post(
            &format!("/ai/runs/{run}/finish"),
            json!({ "reply": "Done." }),
        )?
        .ok()?;
    }
    Ok(())
}
