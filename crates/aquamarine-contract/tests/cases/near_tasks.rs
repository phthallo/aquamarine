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
    case(
        "near-tasks/a-made-record-goes-only-when-nothing-of-it-is-lost",
        taken_whole,
    ),
    case(
        "near-tasks/an-encrypted-calendar-sends-no-event-text",
        encrypted_calendar,
    ),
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

/// What the app does after it made a record by itself: asks, then has the new
/// record taken away. Answers whether the model was asked and the record went.
fn cover(
    ws: &Workspace,
    services: &Services,
    (kind, id): (&str, &str),
    (open, answer): (&str, &str),
    meanwhile: impl FnOnce() -> Outcome,
) -> Result<(bool, bool), String> {
    let before = services.asked();
    services.next(vec![vec![("covers".into(), json!({ "same_as": answer }))]]);
    let said = ws.post("/ai/covers", json!({ kind: id, "near": [open] }))?;
    said.ok()?;
    let asked = services.asked() > before;
    services.next(Vec::new());
    let named = said.at("/same_as").as_str() == Some(open);
    if named != (asked && answer == open) {
        return Err(format!("{answer} was answered as {}", said.at("/same_as")));
    }
    meanwhile()?;
    // The server checks this one again, whatever the model said.
    let taken = ws.post("/ai/covers", json!({ kind: id, "same_as": open }))?;
    taken.ok()?;
    Ok((asked, !taken.at("/task").is_null()))
}

/// Edited, finished, deleted or linked meanwhile, or with more than the open task can
/// take, the new record stays and the open task keeps what it has.
fn taken_whole(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let none = json!({ "due_on": null, "scheduled_at": null, "duration_minutes": null });
    let at = "2027-03-05T10:00:00.000Z";
    let with = |mut new: Value, more: Value| {
        for (key, value) in more.as_object().into_iter().flatten() {
            new[key] = value.clone();
        }
        new
    };
    let ends = "2027-03-05T10:30:00Z";
    let event = |more| {
        with(
            json!({ "title": "Flyers printing", "starts_at": at, "ends_at": ends }),
            more,
        )
    };
    let task = |more| with(json!({ "title": "Print stuff" }), more);
    let path = |kind: &str| {
        if kind == "event_id" {
            "/calendar_events"
        } else {
            "/tasks"
        }
    };
    // (what is new, what the open task has, whether it goes, whether that is asked)
    for (kind, new, has, goes, asks) in [
        (
            "task_id",
            task(json!({ "due_on": DAY, "tags": ["fair"] })),
            none.clone(),
            true,
            true,
        ),
        ("event_id", event(json!({})), none.clone(), true, true),
        (
            "task_id",
            task(json!({ "due_on": DAY })),
            json!({ "due_on": "2027-03-09" }),
            false,
            false,
        ),
        (
            "event_id",
            event(json!({})),
            json!({ "scheduled_at": "2027-03-05T12:00:00Z" }),
            false,
            false,
        ),
        (
            "task_id",
            task(json!({ "notes": "![[proof.png]]" })),
            none.clone(),
            false,
            false,
        ),
        (
            "task_id",
            task(json!({ "due_on": DAY, "recurrence": "weekly" })),
            none.clone(),
            false,
            false,
        ),
        (
            "event_id",
            event(json!({ "location": "Library" })),
            none.clone(),
            false,
            false,
        ),
        (
            "event_id",
            event(json!({ "meeting_url": "https://meet.example/a" })),
            none.clone(),
            false,
            false,
        ),
        (
            "event_id",
            event(json!({ "title": "Print flyers with Sam" })),
            none.clone(),
            false,
            false,
        ),
        (
            "event_id",
            event(json!({ "ends_at": "2027-03-07T10:00:00Z" })),
            none.clone(),
            false,
            false,
        ),
    ] {
        let failed = |why: String| format!("{new} for {has}: {why}");
        let mut open = has.clone();
        open["title"] = json!(FLYERS);
        let open = ws.create("/tasks", open)?;
        let id = ws.create(path(kind), new.clone())?;
        let found =
            cover(&ws, &services, (kind, &id), (&open, &open), || Ok(())).map_err(failed)?;
        if found != (asks, goes) {
            return Err(failed(format!("(asked, went) is {found:?}")));
        }
        let gone = ws.get(&format!("{}/{id}", path(kind)))?.status(404).is_ok();
        let now = ws.get(&format!("/tasks/{open}"))?;
        if gone != goes {
            return Err(failed(format!("it is gone: {gone}")));
        }
        if !goes {
            for (key, value) in has.as_object().into_iter().flatten() {
                if key != "scheduled_at" || value.is_null() {
                    now.same(&format!("/{key}"), value.clone())
                        .map_err(failed)?;
                }
            }
        } else if kind == "event_id" {
            now.same("/scheduled_at", json!(at))?;
            now.same("/duration_minutes", json!(30))?;
            now.same("/reminder_minutes", json!(10))?;
        } else {
            now.same("/due_on", json!(DAY))?;
            now.same("/tags", json!(["fair"]))?;
        }
        env.exec(sqlx::query("DELETE FROM tasks WHERE account_id = $1").bind(ws.account_id))?;
    }
    for change in [
        "edited",
        "finished",
        "deleted",
        "closed open task",
        "linked by a task",
        "linked in a note",
        "linked by an event",
        "drawn on",
        "another id",
    ] {
        let open = ws.create("/tasks", json!({ "title": FLYERS }))?;
        let id = ws.create("/tasks", task(json!({ "due_on": DAY })))?;
        let other = Uuid::new_v4().to_string();
        let link = format!("aquamarine/task-{id}");
        let answer = if change == "another id" {
            &other
        } else {
            &open
        };
        let meanwhile = || {
            match change {
                "edited" => ws
                    .patch(&format!("/tasks/{id}"), json!({ "title": "Print tickets" }))?
                    .ok(),
                "finished" => ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok(),
                "deleted" => ws.delete(&format!("/tasks/{id}"))?.ok(),
                "closed open task" => ws.post(&format!("/tasks/{open}/complete"), json!({}))?.ok(),
                "linked by a task" => ws
                    .post("/tasks", json!({ "title": "Fold", "record_refs": [link] }))?
                    .ok(),
                "linked in a note" => {
                    let body = format!("Do [this](aquamarine:{link}) first");
                    ws.post("/pages", json!({ "title": "Fair", "body": body }))?
                        .ok()
                }
                "linked by an event" => ws
                    .post(
                        "/calendar_events",
                        json!({ "title": "Fair", "starts_at": at, "ends_at": ends, "record_refs": [link] }),
                    )?
                    .ok(),
                "drawn on" => {
                    return env
                        .exec(
                        sqlx::query(
                            "INSERT INTO ink (account_id, target_kind, target_id, field, data, \
                             created_at, updated_at) \
                             VALUES ($1, 'task', $2::uuid, 'notes', '{}', now(), now())",
                        )
                        .bind(ws.account_id)
                        .bind(id.clone()),
                    ).map(|_| ());
                }
                _ => return Ok(()),
            }
            .map(|_| ())
        };
        let (_, went) = cover(&ws, &services, ("task_id", &id), (&open, answer), meanwhile)?;
        // The app goes no further with an id that the model made up.
        if went != (change == "another id") {
            return Err(format!("{change}: it went: {went}"));
        }
        if !went {
            ws.get(&format!("/tasks/{open}"))?
                .same("/due_on", Value::Null)?;
        }
        env.exec(sqlx::query("DELETE FROM tasks WHERE account_id = $1").bind(ws.account_id))?;
    }
    Ok(())
}

/// Also of an event that is still plain, from before the calendar was encrypted.
fn encrypted_calendar(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let open = ws.create("/tasks", json!({ "title": FLYERS }))?;
    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Flyers printing", "starts_at": "2027-03-05T10:00:00Z", "ends_at": "2027-03-05T10:30:00Z" }),
    )?;
    super::keys::install(env, ws.account_id, json!({ "calendar_events": 1 }))?;
    ws.post("/ai/covers", json!({ "event_id": event, "near": [open] }))?
        .status(409)?;
    (services.asked() == 0)
        .then_some(())
        .ok_or("the model was sent the event".into())
}
