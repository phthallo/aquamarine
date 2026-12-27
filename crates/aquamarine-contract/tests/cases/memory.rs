//! What of the member's memory note reaches the model, and the rules in it
//! that a change is held against. A scripted model keeps each request.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::runs::enabled;
use aquamarine_contract::{Env, Outcome, Workspace, id_of};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{finished, free_port, listen_raw};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("memory/encrypted-note-leaves-nothing", encrypted_note),
    case("memory/rule-is-told-once", rule_told_once),
];

const RULE: &str = "Never book meetings before 10:00";

/// A note of about 6,000 characters: its rule is the last line.
fn long(rule: &str) -> String {
    let mut note = String::from("I run a small nursery.\n");
    for n in 0..50 {
        note += &format!(
            "\n## Bed {n}\n- Row {n} has plain wooden labels\n- Row {n} was planted on a mild and quiet afternoon by the pond\n"
        );
    }
    note += "\n## Dentist\nDr Okafor on Mill Street\n\n## Ferry\nThe blue ferry leaves from pier four\n";
    note + &format!("\n## Later\n- {rule}\n")
}

struct Model {
    url: String,
    requests: Arc<Mutex<Vec<Value>>>,
}

impl Model {
    fn add(&self, ws: &Workspace) -> Result<String, String> {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": self.url, "model": "llama3" }),
        )
    }

    fn sent(&self, at: usize) -> Result<Value, String> {
        let requests = self.requests.lock().unwrap();
        requests
            .get(at)
            .cloned()
            .ok_or_else(|| format!("no request {at}"))
    }
}

/// Runs `test` with a model that makes `calls` in turn, one an answer, and
/// says "OK" to a request past them.
fn with_model(
    calls: Vec<Vec<(&'static str, Value)>>,
    test: impl FnOnce(&Model) -> Outcome,
) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = free_port()?;
    let kept = requests.clone();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let listener = listen_raw(port, heard, stop.clone(), move |request, seen| {
        kept.lock()
            .unwrap()
            .push(serde_json::from_str::<Value>(&request.body).unwrap_or_default());
        let made = calls.get(seen).map(Vec::as_slice).unwrap_or_default();
        let message = if made.is_empty() {
            json!({ "role": "assistant", "content": "OK" })
        } else {
            let made = made.iter().enumerate().map(|(n, (name, args))| {
                json!({ "id": format!("c{seen}-{n}"), "type": "function",
                    "function": { "name": name, "arguments": args.to_string() } })
            });
            json!({ "role": "assistant", "content": null, "tool_calls": made.collect::<Vec<_>>() })
        };
        let body =
            json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": message }] })
                .to_string();
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    })?;
    let result = test(&Model {
        url: format!("http://127.0.0.1:{port}/v1"),
        requests,
    });
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

fn ask(ws: &Workspace, sent: Value) -> Result<String, String> {
    let started = ws.post("/ai/runs", sent)?;
    let run = id_of(&started.body)?;
    finished(ws, &run)?.same("/status", json!("done"))?;
    Ok(run)
}

fn expect(what: &str, holds: bool, found: &str) -> Outcome {
    if holds {
        Ok(())
    } else {
        Err(format!("{what}: {found}"))
    }
}

fn row(env: &Env, run: &str) -> Result<String, String> {
    let id = Uuid::parse_str(run).map_err(|e| e.to_string())?;
    env.scalar(
        sqlx::query_scalar("SELECT row_to_json(r)::text FROM ai_runs r WHERE id = $1").bind(id),
    )
}

/// The app sends what it picked, and the run keeps none of it once it ends.
fn encrypted_note(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    super::keys::encrypt_pages(env, &ws)?;
    with_model(Vec::new(), |model| {
        model.add(&ws)?;
        let context = json!({ "memory": "I run a nursery.",
            "memory_picked": { "sections": ["## Dentist\nDr Okafor"], "left_out": ["Ferry"], "more": 2, "unnamed": false } });
        let first = json!({ "prompt": "When do I see the dentist?", "context": context });
        let run = ask(&ws, first)?;
        let all = model.sent(0)?["messages"].to_string();
        let reached = all.contains("nursery") && all.contains("Okafor");
        expect("both parts reach the model", reached, &all)?;
        let kept = row(env, &run)?;
        let gone = ["nursery", "Okafor", "Ferry", "memory_"];
        expect(
            "a clean row",
            gone.iter().all(|text| !kept.contains(text)),
            &kept,
        )?;
        expect(
            "the message",
            kept.contains("When do I see the dentist?"),
            &kept,
        )
    })?;
    // A rule quoted in answer to a call is the note's text too.
    let calls = vec![
        vec![meeting("Soil check", 8)],
        vec![meeting("Soil check", 8)],
    ];
    with_model(calls, |model| {
        env.exec(sqlx::query("DELETE FROM ai_providers WHERE user_id = $1").bind(ws.user_id))?;
        model.add(&ws)?;
        let context = json!({ "memory": format!("- {RULE}") });
        let run = ask(
            &ws,
            json!({ "prompt": "Plan the soil check", "context": context }),
        )?;
        let told = answers(model)?.join("\n---\n");
        expect(
            "the rule",
            told.contains(&format!("- Memory: \"{RULE}\"")),
            &told,
        )?;
        let kept = row(env, &run)?;
        expect(
            "no rule kept",
            kept.contains("Not done yet") && !kept.contains(RULE),
            &kept,
        )
    })
}

fn meeting(title: &str, hour: u32) -> (&'static str, Value) {
    let args = json!({ "title": title, "starts_at": format!("2027-03-01T{hour:02}:00:00Z"),
        "ends_at": format!("2027-03-01T{hour:02}:30:00Z") });
    ("events_create", args)
}

/// What the tools answered in the last request of a run that ended.
fn answers(model: &Model) -> Result<Vec<String>, String> {
    let last = model.requests.lock().unwrap().len() - 1;
    let sent = model.sent(last)?;
    let messages = sent["messages"].as_array().cloned().unwrap_or_default();
    let tools = messages.iter().filter(|m| m["role"] == json!("tool"));
    Ok(tools
        .map(|m| m["content"].as_str().unwrap_or_default().to_string())
        .collect())
}

/// A change against a rule at the end of a long note is answered once with
/// the rule, and the same call then goes through.
fn rule_told_once(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create("/pages", json!({ "title": "Memory", "body": long(RULE) }))?;
    let calls = vec![
        vec![meeting("Soil check", 8)],
        vec![meeting("Soil check", 8)],
    ];
    with_model(calls, |model| {
        model.add(&ws)?;
        ask(&ws, json!({ "prompt": "Plan the soil check" }))?;
        let told = answers(model)?;
        let once = told.len() == 2 && told[0].contains(RULE) && told[1].starts_with("Waiting");
        expect("the rule once", once, &told.join("\n---\n"))
    })
}
