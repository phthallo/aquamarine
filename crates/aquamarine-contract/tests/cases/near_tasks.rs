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
            json!({ "due_on": DAY, "scheduled_at": time, "duration_minutes": 20, "notes": "At the library", "priority": 3 }),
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

/// Whatever the model does next, and whoever runs its loop, a task or an event
/// that waits for its answer is made, and only a covering task is called one.
fn left(env: &Env) -> Outcome {
    let one = |title: &str| ("tasks_create".to_string(), json!({ "title": title }));
    let ask = (
        "ask_user".to_string(),
        json!({ "question": "Which Sam?", "options": ["Sam Lee", "Sam Wu"] }),
    );
    let event = json!({ "title": "Flyers printing", "starts_at": "2027-03-05T10:00:00Z", "ends_at": "2027-03-05T10:30:00Z" });
    for (then, made) in [
        ("nothing", vec!["Print tickets"]),
        ("update", vec!["Print tickets"]),
        ("question", vec!["Print tickets"]),
        ("another", vec!["Print the posters", "Print tickets"]),
        ("two days", vec!["Print tickets", "Print tickets"]),
        ("covers", vec![]),
        ("covers under its own title", vec![]),
        ("event", vec![]),
        ("event is another", vec![]),
        ("event covers", vec![]),
    ] {
        for device in [false, true] {
            // A device's loop has no question of its own.
            if device && then == "question" {
                continue;
            }
            let failed = |why: String| format!("{then}, on a device {device}: {why}");
            let (ws, services) = start(env)?;
            let flyers = ws.create("/tasks", json!({ "title": FLYERS }))?;
            let turns = match then {
                "nothing" => vec![vec![one("Print tickets")]],
                "update" => vec![
                    vec![one("Print tickets")],
                    vec![(
                        "tasks_update".into(),
                        json!({ "id": flyers, "due_on": DAY }),
                    )],
                ],
                "question" => vec![vec![one("Print tickets"), ask.clone()]],
                "another" => vec![
                    vec![one("Print tickets"), one("Print posters")],
                    make(json!({ "title": "Print the posters", "differs_from": [flyers] })),
                ],
                "two days" => vec![
                    make(json!({ "title": "Print tickets", "due_on": DAY })),
                    make(json!({ "title": "Print tickets", "due_on": "2027-03-08" })),
                ],
                "covers under its own title" => vec![
                    vec![one("Print stuff")],
                    make(json!({ "title": FLYERS, "same_as": flyers })),
                ],
                "event" => vec![vec![("events_create".into(), event.clone())]],
                "event is another" | "event covers" => {
                    let mut again = event.clone();
                    match then {
                        "event covers" => again["same_as"] = json!(flyers),
                        _ => again["differs_from"] = json!([flyers]),
                    }
                    vec![
                        vec![("events_create".into(), event.clone())],
                        vec![("events_create".into(), again)],
                    ]
                }
                _ => vec![
                    vec![one("Print stuff")],
                    make(json!({ "title": "Print stuff", "same_as": flyers })),
                ],
            };
            let entry = json!({ "prompt": "print things", "context": { "capture": true } });
            let run = match device {
                false => services.ask(&ws, entry, turns)?,
                true => drive(&ws, entry, turns).map_err(failed)?,
            };
            let expected: Vec<&str> = [FLYERS].into_iter().chain(made.clone()).collect();
            open_tasks_are(&ws, &expected).map_err(failed)?;
            let run = ws.get(&format!("/ai/runs/{run}"))?;
            let blocks = run.at("/blocks").as_array().cloned().unwrap_or_default();
            let covered = blocks.iter().any(|block| block["type"] == "covered");
            let event_made = matches!(then, "event" | "event is another");
            if covered != (made.is_empty() && !event_made) {
                return Err(failed(format!("the blocks are {blocks:?}")));
            }
            let events: i64 = env.scalar(
                sqlx::query_scalar("SELECT count(*) FROM calendar_events WHERE account_id = $1")
                    .bind(ws.account_id),
            )?;
            if events != i64::from(event_made) {
                return Err(failed(format!("{events} events were made")));
            }
            if then == "event covers" {
                let now = ws.get(&format!("/tasks/{flyers}"))?;
                now.same("/scheduled_at", json!("2027-03-05T10:00:00.000Z"))
                    .and_then(|_| now.same("/duration_minutes", json!(30)))
                    .map_err(failed)?;
            }
        }
    }
    Ok(())
}

/// Runs `entry` as a device with a local model does.
fn drive(ws: &Workspace, entry: Value, turns: Vec<Calls>) -> Result<String, String> {
    ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1", "model": "llama3.1", "local": true, "selected": true }),
    )?;
    let run = ws.create("/ai/runs", entry)?;
    for calls in turns {
        let calls: Vec<Value> = calls
            .iter()
            .enumerate()
            .map(|(at, (name, args))| json!({ "id": at.to_string(), "name": name, "arguments": args }))
            .collect();
        ws.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": calls }),
        )?
        .ok()?;
    }
    ws.post(&format!("/ai/runs/{run}/finish"), json!({ "reply": "" }))?
        .ok()?;
    Ok(run)
}

/// A run whose token may only write tasks learns no title, and one that may
/// not read projects no project's name.
fn may_not_read(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3", "api_key": "sk-x" }),
    )?;
    let project = ws.create("/projects", json!({ "name": "Surprise party" }))?;
    ws.create("/tasks", json!({ "title": FLYERS, "project_id": project }))?;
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
        if told.contains("flyers") != told_of || told.contains("Surprise") {
            return Err(format!("with {scopes} the run was told {told}"));
        }
        ws.post(
            &format!("/ai/runs/{run}/finish"),
            json!({ "reply": "Done." }),
        )?
        .ok()?;
    }
    // Made at once by the one, and as it ended by the other.
    let waits: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ai_actions WHERE account_id = $1 AND tool = 'tasks_create'",
        )
        .bind(ws.account_id),
    )?;
    (waits == 2)
        .then_some(())
        .ok_or(format!("the two runs made {waits} changes"))
}
