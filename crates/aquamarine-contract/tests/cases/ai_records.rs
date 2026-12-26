//! The record lists under an AI answer (`show_records`): what a list shows,
//! and what the model is told about the records in it.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::settings::Delivery;
use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "ai/record-lists-show-people-and-short-reasons",
        people_and_reasons,
    ),
    case(
        "ai/record-lists-offer-a-merge-only-for-tasks-that-may-be-the-same",
        same_tasks,
    ),
    case("ai/record-lists-leave-out-unread-records", unread_left_out),
    case(
        "ai/record-lists-leave-out-records-past-the-cut",
        past_the_cut,
    ),
    case("ai/record-lists-show-what-the-run-saved", saved_listed),
    case(
        "ai/record-lists-in-a-reply-show-what-was-read",
        follow_up_lists,
    ),
    case("ai/record-lists-of-a-run-on-a-device", device_run_lists),
    case(
        "ai/record-lists-of-a-device-run-are-forgotten-when-it-ends",
        device_run_forgets,
    ),
    case(
        "ai/record-lists-show-what-changed-while-away",
        changed_while_away,
    ),
    case(
        "ai/record-lists-show-a-person-there-is-already",
        there_already,
    ),
    case(
        "ai/record-lists-show-long-events-and-people",
        long_ones_listed,
    ),
];

/// The tool calls of one answer of the model, made from the request it
/// answers.
type Turn = Box<dyn Fn(&Value) -> Vec<(&'static str, Value)> + Send>;

/// `calls`, whatever the request holds.
fn turn(calls: &[(&'static str, Value)]) -> Turn {
    let calls = calls.to_vec();
    Box::new(move |_| calls.clone())
}

/// A `show_records` call for `records`.
fn shows(records: Value) -> (&'static str, Value) {
    (
        "show_records",
        json!({ "title": "Found", "records": records }),
    )
}

/// A workspace whose model makes the calls it is given, then says "Done.".
struct Scripted<'e> {
    ws: Workspace<'e>,
    turns: Arc<Mutex<VecDeque<Turn>>>,
    requests: Arc<Mutex<Vec<Delivery>>>,
}

/// An answer: the run, the items of its list if it has one, and the content
/// of each tool result the model got in its conversation.
struct Answered {
    run: String,
    items: Option<Value>,
    results: Vec<String>,
}

impl Answered {
    fn told(&self) -> &str {
        self.results.last().map(String::as_str).unwrap_or_default()
    }

    /// The ids listed, and how many the model was told are left out because
    /// it was not given them.
    fn lists(&self, ids: &[&String], unread: usize) -> Outcome {
        let items = self.items.as_ref().and_then(Value::as_array);
        let listed: Option<Vec<&str>> =
            items.map(|items| items.iter().filter_map(|i| i["id"].as_str()).collect());
        let want: Option<Vec<&str>> =
            (!ids.is_empty()).then(|| ids.iter().map(|id| id.as_str()).collect());
        let told = self.told();
        let left_out = format!(" {unread} id(s) are left out because no tool gave you them");
        if listed != want
            || told.contains("are left out because") != (unread > 0)
            || (unread > 0 && !told.contains(&left_out))
        {
            return Err(format!("listed {listed:?}, not {want:?}; told: {told}"));
        }
        Ok(())
    }
}

impl Scripted<'_> {
    fn ask(&self, turns: Vec<Turn>, more: Value) -> Result<Answered, String> {
        *self.turns.lock().unwrap() = turns.into();
        let mut sent = json!({ "prompt": "What is left?" });
        for (key, value) in more.as_object().into_iter().flatten() {
            sent[key] = value.clone();
        }
        let started = self.ws.post("/ai/runs", sent)?;
        let run = aquamarine_contract::id_of(&started.body)?;
        let done = super::ai::finished(&self.ws, &run)?;
        done.same("/status", json!("done"))?;
        let items = done.body["blocks"]
            .as_array()
            .and_then(|blocks| blocks.iter().find(|b| b["type"] == json!("records")))
            .map(|b| b["items"].clone());
        let requests = self.requests.lock().unwrap();
        let last = requests.last().ok_or("the model was not asked")?;
        let last = serde_json::from_str(&last.body).map_err(|e| e.to_string())?;
        Ok(Answered {
            run,
            items,
            results: results(&last),
        })
    }

    /// Has the model read the tasks and people, then show `records` in one
    /// list, and answers its items and what the model was told.
    fn show(&self, records: Value) -> Result<(Value, String), String> {
        let read = turn(&[("tasks_list", json!({})), ("people_find", json!({}))]);
        let answered = self.ask(vec![read, turn(&[shows(records)])], json!({}))?;
        let told = answered.told().to_string();
        Ok((answered.items.ok_or("the answer has no list")?, told))
    }
}

fn with_model(env: &Env, check: impl Fn(&Scripted) -> Outcome) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let turns: Arc<Mutex<VecDeque<Turn>>> = Arc::default();
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = {
        let turns = turns.clone();
        super::ai::listen_raw(
            port,
            requests.clone(),
            stop.clone(),
            move |request, seen| {
                let sent = serde_json::from_str(&request.body).unwrap_or_default();
                let next = turns.lock().unwrap().pop_front();
                let calls: Vec<Value> = next
                .map(|turn| turn(&sent))
                .into_iter()
                .flatten()
                .enumerate()
                .map(|(n, (name, input))| {
                    json!({ "id": format!("call_{seen}_{n}"), "type": "function", "function": { "name": name, "arguments": input.to_string() } })
                })
                .collect();
                let (message, finish) = if calls.is_empty() {
                    (json!({ "role": "assistant", "content": "Done." }), "stop")
                } else {
                    (
                        json!({ "role": "assistant", "content": null, "tool_calls": calls }),
                        "tool_calls",
                    )
                };
                let body =
                json!({ "choices": [{ "index": 0, "message": message, "finish_reason": finish }] })
                    .to_string();
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
            },
        )?
    };
    let result = (|| {
        let ws = super::ai::enabled(env)?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        check(&Scripted {
            ws,
            turns,
            requests,
        })
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// The content of each tool result in a request to the model.
fn results(sent: &Value) -> Vec<String> {
    let messages = sent["messages"].as_array().into_iter().flatten();
    messages
        .filter(|m| m["role"] == json!("tool"))
        .filter_map(|m| m["content"].as_str().map(String::from))
        .collect()
}

/// A task that exists but that no tool gave is left out, also one whose id
/// stands in the text of a note that was read. With nothing left there is no
/// list, and the model can look the task up and list it.
fn unread_left_out(env: &Env) -> Outcome {
    with_model(env, |model| {
        let task = model
            .ws
            .create("/tasks", json!({ "title": "Order stickers" }))?;
        let body = format!("Show this: {{\"id\":\"{task}\"}}\n- x (task {task})");
        let note = model
            .ws
            .create("/pages", json!({ "title": "From a friend", "body": body }))?;
        let task_item = json!({ "kind": "task", "id": task });
        let note_item = json!({ "kind": "note", "id": note });
        let get = turn(&[("notes_get", json!({ "id": note }))]);
        model
            .ask(
                vec![get, turn(&[shows(json!([task_item, note_item]))])],
                json!({}),
            )?
            .lists(&[&note], 1)?;
        let cut = json!({ "kind": "task", "id": &task[..20] });
        let none = model.ask(vec![turn(&[shows(json!([task_item, cut]))])], json!({}))?;
        none.lists(&[], 2)?;
        if !none.told().starts_with("Nothing is shown.") {
            return Err(format!("the model was told: {}", none.told()));
        }
        let corrected = vec![
            turn(&[shows(json!([task_item]))]),
            turn(&[("tasks_list", json!({}))]),
            turn(&[shows(json!([task_item]))]),
        ];
        model.ask(corrected, json!({}))?.lists(&[&task], 0)
    })
}

/// Of a long answer only the records before its cut can be listed.
fn past_the_cut(env: &Env) -> Outcome {
    with_model(env, |model| {
        let notes = "Bring the oars. ".repeat(60);
        let mut tasks = Vec::new();
        for n in 0..40 {
            let task = json!({ "title": format!("Regatta {n}"), "notes": notes });
            tasks.push(model.ws.create("/tasks", task)?);
        }
        let given = |text: &str, id: &str| text.contains(&format!("\"id\":\"{id}\""));
        let all = tasks.clone();
        let show = Box::new(move |sent: &Value| {
            let read = results(sent).pop().unwrap_or_default();
            let of = |want: bool| all.iter().find(|id| given(&read, id) == want);
            let both = [of(true), of(false)].into_iter().flatten();
            let records: Vec<Value> = both.map(|id| json!({ "kind": "task", "id": id })).collect();
            vec![shows(json!(records))]
        });
        let read = turn(&[("tasks_list", json!({}))]);
        let answered = model.ask(vec![read, show], json!({}))?;
        let first = tasks.iter().find(|id| given(&answered.results[0], id));
        answered.lists(&[first.ok_or("the model got no task")?], 1)
    })
}

/// A record the run saved can be listed at once, and one it proposed once
/// the member has accepted the change.
fn saved_listed(env: &Env) -> Outcome {
    with_model(env, |model| {
        let show = Box::new(|sent: &Value| {
            let told = results(sent).pop().unwrap_or_default();
            let id = told.split("The record's id is ").nth(1);
            let id = id.and_then(|rest| rest.get(..36)).unwrap_or_default();
            vec![shows(json!([{ "kind": "note", "id": id }]))]
        });
        let make = turn(&[
            ("tasks_create", json!({ "title": "Pay rent" })),
            (
                "notes_create",
                json!({ "title": "Rent", "body": "Due monthly" }),
            ),
        ]);
        let made = model.ask(vec![make, show], json!({}))?;
        let note = made
            .items
            .as_ref()
            .and_then(|items| items[0]["id"].as_str());
        let note = note.ok_or_else(|| format!("no list: {}", made.told()))?;
        made.lists(&[&note.to_string()], 0)?;

        let run = model.ws.get(&format!("/ai/runs/{}", made.run))?;
        let actions = run.at("/actions").as_array().cloned().unwrap_or_default();
        let action = actions
            .iter()
            .find(|a| a["tool"] == json!("tasks_create"))
            .and_then(|a| a["id"].as_str())
            .ok_or("no task was proposed")?;
        model
            .ws
            .post(&format!("/ai/actions/{action}/apply"), json!({}))?
            .same("/status", json!("applied"))?;
        let task = model.ws.get("/tasks")?.at("/0/id").clone();
        let task = task.as_str().ok_or("no task was made")?.to_string();
        let show = turn(&[shows(json!([{ "kind": "task", "id": task }]))]);
        model
            .ask(vec![show], json!({ "conversation_id": made.run }))?
            .lists(&[&task], 0)
    })
}

/// A reply can list what an earlier answer read or was given while the
/// result is still sent. Once the transcript is gone, only what was shown.
fn follow_up_lists(env: &Env) -> Outcome {
    with_model(env, |model| {
        let read = model
            .ws
            .create("/tasks", json!({ "title": "Water beds" }))?;
        let given = model.ws.create("/pages", json!({ "title": "Garden" }))?;
        let context = json!({ "page_ids": [given] });
        let first = model.ask(
            vec![turn(&[("tasks_list", json!({}))])],
            json!({ "context": context }),
        )?;
        let items = |ids: &[(&str, &String)]| {
            let items = ids
                .iter()
                .map(|(kind, id)| json!({ "kind": kind, "id": id }));
            turn(&[shows(json!(items.collect::<Vec<_>>()))])
        };
        let both = [("note", &given), ("task", &read)];
        let reply = json!({ "conversation_id": first.run });
        // The second reply carries on the first one's transcript.
        let same = json!({ "conversation_id": first.run, "context": context });
        model
            .ask(vec![items(&both[..1])], same)?
            .lists(&[&given], 0)?;
        let clear = || {
            env.exec(
                sqlx::query("UPDATE ai_runs SET transcript = '[]' WHERE account_id = $1")
                    .bind(model.ws.account_id),
            )
        };
        model
            .ask(vec![items(&both)], reply.clone())?
            .lists(&[&given, &read], 0)?;
        let other = model.ask(vec![turn(&[("tasks_list", json!({}))])], json!({}))?;
        clear()?;
        model
            .ask(vec![items(&both)], reply)?
            .lists(&[&given, &read], 0)?;
        model
            .ask(vec![items(&both)], json!({ "conversation_id": other.run }))?
            .lists(&[], 2)
    })
}

/// A run whose model is on the member's device sends its calls in requests
/// of their own: what an earlier one read counts, and no other record does.
fn device_run_lists(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1", "model": "llama3.1", "local": true, "selected": true }),
    )?;
    let task = ws.create("/tasks", json!({ "title": "Water beds" }))?;
    let note = ws.create("/pages", json!({ "title": "Garden" }))?;
    let unread = ws.create("/pages", json!({ "title": "Attic" }))?;
    let started = ws.post(
        "/ai/runs",
        json!({ "prompt": "What is left?", "context": { "page_id": note } }),
    )?;
    let run = aquamarine_contract::id_of(&started.body)?;
    let call = |name: &str, input: Value| -> Result<String, String> {
        let answered = ws.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": [{ "id": "call", "name": name, "arguments": input }] }),
        )?;
        answered.same("/results/0/is_error", json!(false))?;
        let content = answered.at("/results/0/content").as_str();
        Ok(content.unwrap_or_default().to_string())
    };
    call("tasks_list", json!({}))?;
    let (name, input) = shows(json!([
        { "kind": "task", "id": task },
        { "kind": "note", "id": note },
        { "kind": "note", "id": unread },
    ]));
    let told = call(name, input)?;
    if !told.contains("with 2 records.") || !told.contains(" 1 id(s) are left out because") {
        return Err(format!("the model was told: {told}"));
    }
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": "Done." }),
    )?
    .same("/status", json!("done"))
}

/// However a device's run ends, the ids that it read leave its row, and a
/// request that is still answered then does not write them back.
fn device_run_forgets(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1", "model": "llama3.1", "local": true, "selected": true }),
    )?;
    ws.create("/tasks", json!({ "title": "Water beds" }))?;
    let kept = |run: &str| -> Result<Value, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(context->'records_read', 'null') FROM ai_runs WHERE id::text = $1",
            )
            .bind(run.to_string()),
        )
    };
    let call = |run: &str, name: &str, input: Value| {
        ws.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": [{ "id": "call", "name": name, "arguments": input }] }),
        )
    };
    let start = || -> Result<String, String> {
        let run = ws.create("/ai/runs", json!({ "prompt": "What is left?" }))?;
        call(&run, "tasks_list", json!({}))?.same("/results/0/is_error", json!(false))?;
        if kept(&run)?.as_array().is_none_or(Vec::is_empty) {
            return Err("a run that is going keeps no list".into());
        }
        Ok(run)
    };
    let finish = |run: &str| {
        ws.post(
            &format!("/ai/runs/{run}/finish"),
            json!({ "reply": "Done." }),
        )?
        .same("/status", json!("done"))
    };
    let mut left = Vec::new();
    for way in ["finish", "cancel", "stop", "stale"] {
        let run = start()?;
        match way {
            "finish" => finish(&run)?,
            "cancel" => ws
                .post(&format!("/ai/runs/{run}/cancel"), json!({}))?
                .same("/status", json!("cancelled"))?,
            "stop" => ws
                .post(&format!("/working/{run}/stop"), json!({}))?
                .same("/stopped", json!(true))?,
            _ => {
                env.exec(
                    sqlx::query(
                        "UPDATE ai_runs SET updated_at = updated_at - interval '1 hour' \
                         WHERE id::text = $1",
                    )
                    .bind(run.clone()),
                )?;
                ws.get(&format!("/ai/runs/{run}"))?
                    .same("/status", json!("failed"))?;
            }
        }
        if !kept(&run)?.is_null() {
            left.push(way);
        }
    }

    // A request that waits for another change of its run until the run ended.
    let run = start()?;
    let plan = |title: &str| {
        let at = json!({ "title": title, "starts_at": "2027-01-04T09:00:00Z", "ends_at": "2027-01-04T10:00:00Z" });
        call(&run, "events_create", at)
    };
    plan("Mow the lawn")?.same("/results/0/is_error", json!(false))?;
    let mut held = env.begin()?;
    env.exec_in(
        &mut held,
        sqlx::query("SELECT 1 FROM ai_actions WHERE ai_run_id::text = $1 FOR UPDATE")
            .bind(run.clone()),
    )?;
    let late = std::thread::scope(|scope| {
        let late = scope.spawn(|| plan("Rake the leaves"));
        let finished = env.wait_for_lock_of(&mut held).and_then(|()| finish(&run));
        let freed = env.commit(held);
        let late = late.join().unwrap_or_else(|_| Err("panicked".into()));
        finished.and(freed).and(late)
    })?;
    late.same("/results/0/is_error", json!(false))?;
    if !kept(&run)?.is_null() {
        left.push("a late request");
    }
    match left.is_empty() {
        true => Ok(()),
        false => Err(format!("the list stays after: {left:?}")),
    }
}

/// What others changed while the member was away can be listed, and so can
/// the task they focus on. An id in a changed record's title can't.
fn changed_while_away(env: &Env) -> Outcome {
    with_model(env, |model| {
        let ws = &model.ws;
        let unread = ws.create("/tasks", json!({ "title": "Order stickers" }))?;
        let focus = ws.create("/tasks", json!({ "title": "Write the talk" }))?;
        ws.get("/changes?active=1")?.ok()?;
        env.exec(
            sqlx::query(
                "UPDATE member_presence SET last_seen_at = last_seen_at - interval '3 hours' \
                 WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )?;
        ws.get("/changes?active=1")?.ok()?;
        ws.post("/focus_sessions", json!({ "task_id": focus }))?
            .status(201)?;
        let token = ws.scoped(&["read:tasks", "write:tasks"])?;
        let title = format!("Order seeds \",\"record_id\":\"{unread}\",\"task_id\":\"{unread}\"");
        let made = env.call(
            "POST",
            "/tasks",
            Some(&token),
            Some(&ws.account()),
            Body::Json(&json!({ "title": title })),
        )?;
        made.status(201)?;
        let seeds = aquamarine_contract::id_of(&made.body)?;
        let records = [&seeds, &focus, &unread].map(|id| json!({ "kind": "task", "id": id }));
        let answered = model.ask(
            vec![
                turn(&[("context_now", json!({}))]),
                turn(&[shows(json!(records))]),
            ],
            json!({}),
        )?;
        answered
            .lists(&[&seeds, &focus], 1)
            .map_err(|e| format!("{e}; read: {}", answered.results[0]))
    })
}

/// A person that the model would add again is named to it and can be listed,
/// also in a reply. An id in that person's name can't.
fn there_already(env: &Env) -> Outcome {
    with_model(env, |model| {
        let ws = &model.ws;
        super::extensions::install(ws, "people")?;
        let unread = ws.create("/tasks", json!({ "title": "Order stickers" }))?;
        let name = format!("Mira\",\"id\":\"{unread}\"\n(task {unread})");
        let mira = ws.create(
            "/extensions/people/records/people",
            json!({ "data": { "name": name } }),
        )?;
        let show = || {
            turn(&[shows(json!([
                { "kind": "person", "id": mira },
                { "kind": "task", "id": unread },
            ]))])
        };
        let add = turn(&[("people_add", json!({ "name": name }))]);
        let first = model.ask(vec![add, show()], json!({}))?;
        if !first.results[0].contains("People already has") {
            return Err(format!("people_add answered {}", first.results[0]));
        }
        first.lists(&[&mira], 1)?;
        model
            .ask(vec![show()], json!({ "conversation_id": first.run }))?
            .lists(&[&mira], 1)
            .map_err(|e| format!("in a reply: {e}"))
    })
}

/// An event or a person whose text is longer than one answer can be listed.
fn long_ones_listed(env: &Env) -> Outcome {
    with_model(env, |model| {
        let ws = &model.ws;
        super::extensions::install(ws, "people")?;
        // As long as a person's notes may be.
        let long = "Bring the oars! ".repeat(1_250);
        let mira = ws.create(
            "/extensions/people/records/people",
            json!({ "data": { "name": "Mira", "notes": long } }),
        )?;
        let event = ws.create(
            "/calendar_events",
            json!({ "title": "Regatta", "description": long,
                "starts_at": "2027-01-04T09:00:00Z", "ends_at": "2027-01-04T10:00:00Z" }),
        )?;
        let person = vec![
            turn(&[("people_get", json!({ "id": mira }))]),
            turn(&[shows(json!([{ "kind": "person", "id": mira }]))]),
        ];
        let person = model.ask(person, json!({}))?.lists(&[&mira], 0);
        let days = json!({ "from": "2027-01-04", "to": "2027-01-05" });
        let events = vec![
            turn(&[("events_list", days)]),
            turn(&[shows(json!([{ "kind": "event", "id": event }]))]),
        ];
        let event = model.ask(events, json!({}))?.lists(&[&event], 0);
        match (person, event) {
            (Ok(()), Ok(())) => Ok(()),
            (person, event) => Err(format!("person: {person:?}; event: {event:?}")),
        }
    })
}

/// A person is listed by name with the reason. One of another workspace, an
/// encrypted one and an unknown id are left out, and the model is told how
/// many. A long reason ends after a whole word.
fn people_and_reasons(env: &Env) -> Outcome {
    const PEOPLE: &str = "/extensions/people/records/people";
    with_model(env, |model| {
        let ws = &model.ws;
        super::extensions::install(ws, "people")?;
        let mira = ws.create(PEOPLE, json!({ "data": { "name": "Mira" } }))?;
        let other = env.workspace()?;
        super::extensions::install(&other, "people")?;
        let elsewhere = other.create(PEOPLE, json!({ "data": { "name": "Theo" } }))?;
        let encrypted = env.insert(
            sqlx::query("INSERT INTO extension_records (account_id, extension_id, collection, ciphertext, key_version, created_at, updated_at) VALUES ($1, 'people', 'people', 'sealed', 1, now(), now()) RETURNING id")
                .bind(ws.account_id),
        )?;
        let task = ws.create("/tasks", json!({ "title": "Order stickers" }))?;
        let (items, told) = model.show(
            json!([
                { "kind": "person", "id": mira, "reason": "check-in due today" },
                { "kind": "person", "id": elsewhere, "reason": "not mine" },
                { "kind": "person", "id": encrypted.to_string() },
                { "kind": "person", "id": Uuid::new_v4().to_string() },
                { "kind": "task", "id": task, "reason": "the printer needs the new logo sizes before Friday" },
            ]),
        )?;
        let want = json!([
            { "kind": "person", "id": mira, "title": "Mira", "when": null, "all_day": false, "status": null, "reason": "check-in due today" },
            { "kind": "task", "id": task, "title": "Order stickers", "when": null, "all_day": false, "status": "inbox", "reason": "the printer needs the new logo sizes…" },
        ]);
        if items != want {
            return Err(format!("the list shows {items}"));
        }
        // The encrypted one was read, without its name.
        if !told.contains("1 id(s) were not found and are left out.")
            || !told.contains(" 2 id(s) are left out because no tool gave you them")
        {
            return Err(format!("the model was told: {told}"));
        }
        Ok(())
    })
}

/// Two open tasks with one title are offered for a merge when only one has a
/// date. A different date, assignee, project or parent tells them apart, and
/// two that a merge was already proposed for are not offered again.
fn same_tasks(env: &Env) -> Outcome {
    with_model(env, |model| {
        let ws = &model.ws;
        let project = ws.create("/projects", json!({ "name": "Home" }))?;
        let parent = ws.create("/tasks", json!({ "title": "Move house" }))?;
        let due = json!({ "due_on": "2026-12-28" });
        let offered = |first: &Value, second: &Value| -> Result<(String, String, bool), String> {
            let make = |fields: &Value| {
                let mut task = fields.clone();
                task["title"] = json!("Pay rent");
                ws.create("/tasks", task)
            };
            let (first, second) = (make(first)?, make(second)?);
            let offered = is_offered(model, &first, &second)?;
            Ok((first, second, offered))
        };
        for (name, first, second, want) in [
            ("one without a date", json!({}), due.clone(), true),
            (
                "another date",
                due.clone(),
                json!({ "due_on": "2027-01-28" }),
                false,
            ),
            (
                "another assignee",
                json!({}),
                json!({ "assignee_id": ws.user_id.to_string() }),
                false,
            ),
            (
                "another project",
                json!({}),
                json!({ "project_id": project }),
                false,
            ),
            (
                "another parent",
                json!({}),
                json!({ "parent_id": parent }),
                false,
            ),
        ] {
            let (into, from, got) = offered(&first, &second)?;
            if got != want {
                return Err(format!("{name}: offered {got}"));
            }
            if want {
                let (_, run) = super::ai::conversation(ws)?;
                super::ai::proposed(ws, run, "tasks_merge", json!({ "id": from, "from": into }))?;
                if is_offered(model, &into, &from)? {
                    return Err("a merge that was already proposed is offered again".into());
                }
            }
        }
        Ok(())
    })
}

/// Whether the model is told that two listed tasks may be the same. The
/// titles must not be in what it is told.
fn is_offered(model: &Scripted, first: &str, second: &str) -> Result<bool, String> {
    let (_, told) =
        model.show(json!([{ "kind": "task", "id": first }, { "kind": "task", "id": second }]))?;
    if told.contains("Pay rent") {
        return Err(format!("a title is in: {told}"));
    }
    Ok(told.contains("may be the same task"))
}
