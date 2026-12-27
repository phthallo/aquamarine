//! An open task that already covers one that a run would make
//! (`src/routes/ai/near_tasks.rs`).
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::enabled;
use super::sources::{Calls, Services};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("near-tasks/a-covered-task-is-not-made-again", covered),
    case("near-tasks/a-covered-task-gets-what-it-lacks", completed),
    case("near-tasks/another-task-is-made", different),
    case("near-tasks/the-second-call-goes-through", second_call),
    case("near-tasks/one-entry-with-two-tasks", two_tasks),
    case("near-tasks/a-typed-line-is-always-made", typed_line),
    case("near-tasks/asked-outright-in-a-chat", outright),
    case("near-tasks/a-workflow-is-told-too", workflow),
    case("near-tasks/a-run-that-may-not-read-tasks", may_not_read),
];

const FLYERS: &str = "Print flyers for the fair";
const ENTRY: &str = "need to print stuff for tomorrow! and see Priya";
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

/// Runs `prompt` as an entry of the journal and answers the run.
fn write(
    ws: &Workspace,
    services: &Services,
    prompt: &str,
    turns: Vec<Calls>,
) -> Result<Value, String> {
    let entry = json!({ "prompt": prompt, "context": { "capture": true } });
    let run = services.ask(ws, entry, turns)?;
    Ok(ws.get(&format!("/ai/runs/{run}"))?.body)
}

fn titles(ws: &Workspace) -> Result<Vec<String>, String> {
    ws.env.scalar(
        sqlx::query_scalar(
            "SELECT coalesce(array_agg(title::text ORDER BY created_at), '{}') FROM tasks WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )
}

fn has(ws: &Workspace, about: &str, expected: &[&str]) -> Outcome {
    let made = titles(ws)?;
    (made == expected)
        .then_some(())
        .ok_or(format!("{about}: the tasks are {made:?}"))
}

/// The ids of the tasks that the run says covered the entry.
fn said(run: &Value) -> Vec<Value> {
    let blocks = run["blocks"].as_array().into_iter().flatten();
    let covered = blocks.filter(|b| b["type"] == "covered");
    let tasks = covered.flat_map(|b| b["tasks"].as_array().cloned().unwrap_or_default());
    tasks.map(|task| task["id"].clone()).collect()
}

fn covered(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let flyers = ws.create("/tasks", json!({ "title": FLYERS, "due_on": DAY }))?;
    let run = write(
        &ws,
        &services,
        ENTRY,
        vec![
            make(json!({ "title": "Print stuff", "due_on": DAY })),
            make(json!({ "title": "Print stuff", "due_on": DAY, "same_as": flyers })),
        ],
    )?;
    has(&ws, "a vague entry", &[FLYERS])?;
    if said(&run) != [json!(flyers)] || run["actions"] != json!([]) {
        return Err(format!("the run says {} {}", run["blocks"], run["actions"]));
    }
    // The same title needs no second call.
    let run = write(
        &ws,
        &services,
        "print flyers for the fair",
        vec![make(json!({ "title": "print flyers for the fair" }))],
    )?;
    has(&ws, "the same title", &[FLYERS])?;
    if said(&run) != [json!(flyers)] {
        return Err(format!("the same title says {}", run["blocks"]));
    }
    // An id that no answer gave changes nothing.
    let other = Uuid::new_v4();
    let run = write(
        &ws,
        &services,
        "sweep",
        vec![make(json!({ "title": "Sweep", "same_as": other }))],
    )?;
    has(&ws, "an unknown id", &[FLYERS])?;
    match said(&run).is_empty() && services.told().contains("not the id of an open task") {
        true => Ok(()),
        false => Err(format!("an unknown id was told {}", services.told())),
    }
}

/// (what the open task has, what the entry adds, what the task has then,
/// whether anything changed)
type Added = (&'static str, Value, Value, Value, bool);

fn completed(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let cases: [Added; 5] = [
        (
            "a day",
            json!({}),
            json!({ "due_on": DAY }),
            json!({ "due_on": DAY }),
            true,
        ),
        (
            "a time on its day",
            json!({ "due_on": DAY }),
            json!({ "scheduled_at": "2027-03-05T10:00:00Z" }),
            json!({ "due_on": DAY, "scheduled_at": "2027-03-05T10:00:00.000Z" }),
            true,
        ),
        (
            "another day",
            json!({ "due_on": DAY }),
            json!({ "due_on": "2027-03-09", "scheduled_at": "2027-03-09T10:00:00Z" }),
            json!({ "due_on": DAY, "scheduled_at": null }),
            false,
        ),
        (
            "a detail and a guess at what it has",
            json!({ "duration_minutes": 20 }),
            json!({ "notes": "At the library", "duration_minutes": 60, "priority": 3 }),
            json!({ "notes": "At the library", "duration_minutes": 20, "priority": 0 }),
            true,
        ),
        (
            "other notes",
            json!({ "notes": "A5, 200 copies" }),
            json!({ "notes": "for the fair" }),
            json!({ "notes": "A5, 200 copies" }),
            false,
        ),
    ];
    for (about, has, sent, expected, changed) in cases {
        let mut task = has;
        task["title"] = json!(FLYERS);
        let id = ws.create("/tasks", task)?;
        let mut args = sent;
        args["title"] = json!("Print stuff");
        let mut again = args.clone();
        again["same_as"] = json!(id);
        let run = write(&ws, &services, ENTRY, vec![make(args), make(again)])?;
        let now = ws.get(&format!("/tasks/{id}"))?;
        for (key, value) in expected.as_object().into_iter().flatten() {
            now.same(&format!("/{key}"), value.clone())
                .map_err(|e| format!("{about}: {e}"))?;
        }
        let actions = run["actions"].as_array().cloned().unwrap_or_default();
        if said(&run) != [json!(id)] || actions.len() != usize::from(changed) {
            return Err(format!("{about}: {} {actions:?}", run["blocks"]));
        }
        if let [action] = &actions[..] {
            let action = action["id"].as_str().unwrap_or_default();
            ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
                .same("/status", json!("undone"))
                .map_err(|e| format!("{about}: {e}"))?;
        }
        ws.delete(&format!("/tasks/{id}"))?.ok()?;
    }
    Ok(())
}

fn different(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    // (the open task, the one of the entry, whether the model is asked)
    let day = json!({ "due_on": DAY });
    let weekly = json!({ "due_on": "2027-03-03", "recurrence": "weekly" });
    for (open, has_too, new, asked) in [
        ("Call mum", json!({}), "Call the bank", false),
        ("Draft chapter 2", json!({}), "Draft chapter 3", false),
        ("Pack for the trip", json!({}), "Pack lunch", true),
        ("Buy milk", weekly, "Buy milk", true),
        (
            "Pay rent",
            json!({ "due_on": "2027-02-05" }),
            "Pay rent",
            true,
        ),
    ] {
        let mut task = has_too;
        task["title"] = json!(open);
        let id = ws.create("/tasks", task)?;
        let mut args = day.clone();
        args["title"] = json!(new);
        let mut turns = vec![make(args.clone())];
        if asked {
            args["differs_from"] = json!([id]);
            turns.push(make(args));
        }
        let run = write(&ws, &services, new, turns)?;
        has(&ws, new, &[open, new])?;
        if !said(&run).is_empty() {
            return Err(format!("{new} says {}", run["blocks"]));
        }
        ws.env
            .exec(sqlx::query("DELETE FROM tasks WHERE account_id = $1").bind(ws.account_id))?;
    }
    // Finished tasks are over.
    let done = ws.create("/tasks", json!({ "title": FLYERS }))?;
    let dropped = ws.create("/tasks", json!({ "title": "Print posters" }))?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?
        .ok()?;
    ws.patch(&format!("/tasks/{dropped}"), json!({ "status": "wont_do" }))?
        .ok()?;
    write(
        &ws,
        &services,
        ENTRY,
        vec![make(json!({ "title": "Print stuff" }))],
    )?;
    has(
        &ws,
        "finished tasks",
        &[FLYERS, "Print posters", "Print stuff"],
    )
}

fn second_call(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let parent = ws.create("/tasks", json!({ "title": "Spring fair" }))?;
    let flyers = json!({ "title": "Print \"flyers\"", "parent_id": parent, "due_on": DAY });
    let flyers = ws.create("/tasks", flyers)?;
    let run = write(
        &ws,
        &services,
        ENTRY,
        vec![
            make(json!({ "title": "Print stuff" })),
            make(json!({ "title": "Print things" })),
        ],
    )?;
    has(
        &ws,
        "no id named",
        &["Spring fair", "Print \"flyers\"", "Print things"],
    )?;
    if !said(&run).is_empty() {
        return Err(format!("a task that was made says {}", run["blocks"]));
    }
    // What the model was told of the open task.
    let asked = services.last_asked();
    let told = asked["messages"].to_string();
    for part in [flyers.as_str(), "subtask_of", "Spring fair", DAY] {
        if !told.contains(part) {
            return Err(format!("the model was not told {part}: {told}"));
        }
    }
    // A model that never comes back loses nothing.
    let run = write(
        &ws,
        &services,
        "print tickets",
        vec![make(json!({ "title": "Print tickets" }))],
    )?;
    let made = titles(&ws)?;
    if made.last().map(String::as_str) != Some("Print tickets") || !said(&run).is_empty() {
        return Err(format!("the model stopped, and the tasks are {made:?}"));
    }
    // One that changes the open task itself needs no second call.
    let run = write(
        &ws,
        &services,
        "print the labels at noon",
        vec![
            make(json!({ "title": "Print the labels" })),
            vec![(
                "tasks_update".into(),
                json!({ "id": flyers, "notes": "With labels" }),
            )],
        ],
    )?;
    if titles(&ws)? != made || said(&run) != [json!(flyers)] {
        return Err(format!(
            "a changed task left {:?} {}",
            titles(&ws)?,
            run["blocks"]
        ));
    }
    Ok(())
}

/// Two tasks of one turn are asked about apart, and neither is near the other.
fn two_tasks(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let flyers = ws.create("/tasks", json!({ "title": FLYERS }))?;
    let [stuff, tickets, labels] =
        ["Print stuff", "Print tickets", "Order labels"].map(|title| json!({ "title": title }));
    let (mut same, mut other) = (stuff.clone(), tickets.clone());
    same["same_as"] = json!(flyers);
    other["differs_from"] = json!([flyers]);
    let run = write(
        &ws,
        &services,
        "print stuff and tickets, order labels",
        vec![
            [
                make(stuff.clone()),
                make(stuff),
                make(tickets),
                make(labels),
            ]
            .concat(),
            [
                make(same),
                make(other),
                make(json!({ "title": "Order ink" })),
            ]
            .concat(),
        ],
    )?;
    has(
        &ws,
        "two tasks",
        &[FLYERS, "Order labels", "Print tickets", "Order ink"],
    )?;
    match said(&run) == [json!(flyers)] {
        true => Ok(()),
        false => Err(format!("the run says {}", run["blocks"])),
    }
}

fn typed_line(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    ws.create("/tasks", json!({ "title": "Buy milk" }))?;
    ws.create("/tasks", json!({ "title": "Buy oat milk" }))?;
    write(
        &ws,
        &services,
        "- [ ] buy milk",
        vec![make(json!({ "title": "Buy milk" }))],
    )?;
    has(
        &ws,
        "a typed line",
        &["Buy milk", "Buy oat milk", "Buy milk"],
    )
}

/// A task the person asks for is made, also under a title that is open, and
/// the change can be edited and accepted.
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
    let mut edited = run.at("/actions/0/arguments").clone();
    edited["due_on"] = json!(DAY);
    ws.patch(
        &format!("/ai/actions/{action}"),
        json!({ "arguments": edited }),
    )?
    .ok()?;
    ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    has(&ws, "asked outright", &[FLYERS, FLYERS])?;
    // In a chat the person reads the answer, so a task that the model leaves
    // is not made behind it.
    let ask = json!({ "prompt": "I have to print stuff" });
    let run = services.ask(&ws, ask, vec![make(json!({ "title": "Print stuff" }))])?;
    ws.get(&format!("/ai/runs/{run}"))?
        .same("/actions", json!([]))
}

fn workflow(env: &Env) -> Outcome {
    let (ws, services) = start(env)?;
    let flyers = ws.create("/tasks", json!({ "title": FLYERS }))?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": "Make tasks.", "level": "auto" }),
    )?;
    let mut same = json!({ "title": "Print stuff", "due_on": DAY });
    let first = make(same.clone());
    same["same_as"] = json!(flyers);
    services.run(&ws, &workflow, vec![first, make(same)])?;
    has(&ws, "a workflow", &[FLYERS])?;
    let waiting = ws.get("/ai/actions?status=proposed")?;
    let action = waiting.at("/0/id").as_str().unwrap_or_default();
    ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    ws.get(&format!("/tasks/{flyers}"))?
        .same("/due_on", json!(DAY))
}

/// A run whose token may only write tasks learns no title. One that a device
/// drives answers in a later request.
fn may_not_read(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3", "api_key": "sk-x" }),
    )?;
    let flyers = ws.create("/tasks", json!({ "title": FLYERS }))?;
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
        let call = |args: Value| -> Result<String, String> {
            let calls =
                json!({ "calls": [{ "id": "a", "name": "tasks_create", "arguments": args }] });
            let answer = ws.post(&format!("/ai/runs/{run}/tool_calls"), calls)?;
            answer.status(200)?;
            Ok(answer.at("/results/0/content").to_string())
        };
        let first = call(json!({ "title": "Print stuff" }))?;
        if first.contains("flyers") != told_of {
            return Err(format!("with {scopes} the run was told {first}"));
        }
        if told_of {
            let again = call(json!({ "title": "Print stuff", "same_as": flyers }))?;
            if !again.contains("covers it") {
                return Err(format!("the later request was told {again}"));
            }
        }
        ws.post(
            &format!("/ai/runs/{run}/finish"),
            json!({ "reply": "Done." }),
        )?
        .ok()?;
    }
    Ok(())
}
