//! The record lists under an AI answer (`show_records`): what a list shows,
//! and what the model is told about the records in it.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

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
];

type Show<'a> = &'a dyn Fn(&Workspace, Value) -> Result<(Value, String), String>;

/// Runs `check` with a function that has the model show `records` in one
/// list, and answers the items the run stored and what the model was told.
fn with_model(env: &Env, check: impl Fn(&Workspace, Show) -> Outcome) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let wanted = Arc::new(Mutex::new(Value::Null));
    let port = super::ai::free_port()?;
    let listener = {
        let wanted = wanted.clone();
        super::ai::listen_raw(port, requests.clone(), stop.clone(), move |request, _| {
            let ends = told(&request.body).is_some();
            let message = if ends {
                json!({ "role": "assistant", "content": "Done." })
            } else {
                let input = json!({ "title": "Found", "records": *wanted.lock().unwrap() });
                json!({ "role": "assistant", "content": null, "tool_calls": [
                    { "id": "call_show", "type": "function", "function": { "name": "show_records", "arguments": input.to_string() } },
                ] })
            };
            let finish = if ends { "stop" } else { "tool_calls" };
            let body =
                json!({ "choices": [{ "index": 0, "message": message, "finish_reason": finish }] })
                    .to_string();
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
        })?
    };
    let show = |ws: &Workspace, records: Value| {
        *wanted.lock().unwrap() = records;
        let started = ws.post("/ai/runs", json!({ "prompt": "What is left?" }))?;
        let done = super::ai::finished(ws, &aquamarine_contract::id_of(&started.body)?)?;
        done.same("/status", json!("done"))?;
        let items = done.body["blocks"]
            .as_array()
            .and_then(|blocks| blocks.iter().find(|b| b["type"] == json!("records")))
            .map(|b| b["items"].clone())
            .ok_or("the answer has no list")?;
        let requests = requests.lock().unwrap();
        let told = requests.last().and_then(|r| told(&r.body));
        Ok((items, told.ok_or("the model got no result")?))
    };
    let result = (|| {
        let ws = super::ai::enabled(env)?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        check(&ws, &show)
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// The tool result a request to the model ends with.
fn told(body: &str) -> Option<String> {
    let sent: Value = serde_json::from_str(body).ok()?;
    let last = sent["messages"].as_array()?.last()?;
    (last["role"] == json!("tool"))
        .then(|| last["content"].as_str().map(String::from))
        .flatten()
}

/// A person is listed by name with the reason. One of another workspace, an
/// encrypted one and an unknown id are left out, and the model is told how
/// many. A long reason ends after a whole word.
fn people_and_reasons(env: &Env) -> Outcome {
    const PEOPLE: &str = "/extensions/people/records/people";
    with_model(env, |ws, show| {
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
        let (items, told) = show(
            ws,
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
        if !told.contains("3 id(s) were not found and are left out.") {
            return Err(format!("the model was told: {told}"));
        }
        Ok(())
    })
}

/// Two open tasks with one title are offered for a merge when only one has a
/// date. A different date, assignee, project or parent tells them apart, and
/// two that a merge was already proposed for are not offered again.
fn same_tasks(env: &Env) -> Outcome {
    with_model(env, |ws, show| {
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
            let offered = is_offered(ws, show, &first, &second)?;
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
                if is_offered(ws, show, &into, &from)? {
                    return Err("a merge that was already proposed is offered again".into());
                }
            }
        }
        Ok(())
    })
}

/// Whether the model is told that two listed tasks may be the same. The
/// titles must not be in what it is told.
fn is_offered(ws: &Workspace, show: Show, first: &str, second: &str) -> Result<bool, String> {
    let (_, told) = show(
        ws,
        json!([{ "kind": "task", "id": first }, { "kind": "task", "id": second }]),
    )?;
    if told.contains("Pay rent") {
        return Err(format!("a title is in: {told}"));
    }
    Ok(told.contains("may be the same task"))
}
