//! A reply that is wrong about what its run did is sent back to the model.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("ai/reply-never-calls-a-waiting-change-done", waiting_change),
    case("ai/only-one-owes-needs-a-look-at-tasks-and-notes", who_owes),
    case("ai/stop-keeps-the-reply-that-was-sent-back", stopped),
    case(
        "ai/interrupted-run-keeps-the-reply-that-was-sent-back",
        interrupted,
    ),
    case(
        "ai/device-reply-leaves-out-done-while-changes-wait",
        on_a_device,
    ),
];

fn says(text: &str) -> Value {
    json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": { "role": "assistant", "content": text } }] })
}

fn calls(name: &str, arguments: Value) -> Value {
    json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null, "tool_calls": [
        { "id": format!("call_{name}"), "type": "function", "function": { "name": name, "arguments": arguments.to_string() } },
    ] } }] })
}

/// Asks `prompt` of a model that gives `answers` in turn, and checks the
/// reply, how many changes wait and the message each request ended with.
fn asked(
    env: &Env,
    prompt: &str,
    answers: &[Value],
    reply: &str,
    waiting: usize,
) -> Result<Vec<String>, String> {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let answers: Vec<&'static str> = answers
        .iter()
        .map(|a| &*Box::leak(a.to_string().into_boxed_str()))
        .collect();
    let port = super::ai::free_port()?;
    let model = super::ai::listen_in_turn(
        port,
        requests.clone(),
        stop.clone(),
        Box::leak(answers.into_boxed_slice()),
    )?;
    let result = (|| {
        let ws = super::ai::enabled(env)?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let started = ws.post("/ai/runs", json!({ "prompt": prompt }))?;
        let done = super::ai::finished(&ws, &aquamarine_contract::id_of(&started.body)?)?;
        done.same("/status", json!("done"))?;
        done.same("/reply", json!(reply))?;
        // Also when the second request failed.
        done.same("/error", Value::Null)?;
        done.same("/failure", Value::Null)?;
        let changes = done.body["actions"].as_array().map_or(0, Vec::len);
        if changes != waiting {
            return Err(format!("{changes} changes wait: {}", done.body));
        }
        let requests = requests.lock().unwrap();
        Ok(requests.iter().map(|r| last_message(&r.body)).collect())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = model.join();
    result
}

fn last_message(body: &str) -> String {
    let sent: Value = serde_json::from_str(body).unwrap_or_default();
    let last = sent["messages"].as_array().and_then(|m| m.last());
    last.and_then(|m| m["content"].as_str())
        .unwrap_or_default()
        .to_string()
}

/// "Added it" for a task that waits goes back to the model once, and the
/// second reply is shown as it is. "Done." alone is left out.
fn waiting_change(env: &Env) -> Outcome {
    let make = calls("tasks_create", json!({ "title": "Permission slips" }));
    for second in [
        "I've added it. Sam already has a slip.",
        // The model was told to send no text when nothing is left to say.
        "",
    ] {
        let sent = asked(
            env,
            "Remind me about the permission slips",
            &[
                make.clone(),
                says("Added it for 2026-12-30. Sam already has a slip."),
                says(second),
            ],
            second,
            1,
        )?;
        if sent.len() != 3 || !sent[2].contains("still waits for the user") {
            return Err(format!("the model was sent {sent:?}"));
        }
    }
    let sent = asked(env, "Remind me to call", &[make, says("Done.")], "", 1)?;
    if sent.len() != 2 {
        return Err(format!("\"Done.\" went back to the model: {sent:?}"));
    }
    Ok(())
}

/// "Only Priya" with no look at tasks, events and notes goes back to the
/// model, which can look before it answers again. When no second reply
/// comes, the first one is shown with what it was written without.
fn who_owes(env: &Env) -> Outcome {
    // An answer without choices fails the request.
    for second in [says(""), json!({})] {
        asked(
            env,
            "Who still owes me something?",
            &[says("Only Priya, for $24 of pizza."), second],
            "Only Priya, for $24 of pizza.\n\nI didn't look at tasks, events or recent notes.",
            0,
        )?;
    }
    let sent = asked(
        env,
        "Who still owes me something?",
        &[
            says("Only Priya, for $24 of pizza."),
            calls("search", json!({ "query": "promised" })),
            says("Priya owes $24, and Sam promised the slides."),
        ],
        "Priya owes $24, and Sam promised the slides.",
        0,
    )?;
    if sent.len() != 3 || !sent[1].contains("a look at tasks, events, recent notes") {
        return Err(format!("the model was sent {sent:?}"));
    }
    Ok(())
}

/// Stop while the model writes its second reply: the first one is shown, also
/// when the model said something beside a tool call since.
fn stopped(env: &Env) -> Outcome {
    let mut look = calls("tasks_list", json!({}));
    look["choices"][0]["message"]["content"] = json!("I'll check your tasks first.");
    stop_after(env, &[look], json!("I'll check your tasks first."))
}

/// Stops a run whose reply was sent back, once the model has given `then`
/// and is asked once more. Until then the run shows `running`.
fn stop_after(env: &Env, then: &[Value], running: Value) -> Outcome {
    const FIRST: &str = "Only Priya, for $24 of pizza.";
    let mut answers = vec![says(FIRST)];
    answers.extend_from_slice(then);
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let again = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let model = {
        let again = again.clone();
        super::ai::listen_raw(port, requests, stop.clone(), move |_, seen| {
            let json = answers.get(seen).cloned().unwrap_or_else(|| {
                again.store(true, Ordering::Relaxed);
                std::thread::sleep(Duration::from_secs(4));
                says("Priya and Sam.")
            });
            let json = json.to_string();
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                json.len()
            )
        })?
    };
    let result = (|| {
        let ws = super::ai::enabled(env)?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let started = ws.post(
            "/ai/runs",
            json!({ "prompt": "Who still owes me something?" }),
        )?;
        let run = format!("/ai/runs/{}", aquamarine_contract::id_of(&started.body)?);
        let wait = |ready: &dyn Fn() -> Result<bool, String>| {
            let deadline = Instant::now() + Duration::from_secs(20);
            while !ready()? {
                if Instant::now() > deadline {
                    return Err("waited 20 seconds".to_string());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Ok(())
        };
        wait(&|| Ok(again.load(Ordering::Relaxed)))?;
        ws.get(&run)?.same("/reply", running)?;
        let shown = json!(format!(
            "{FIRST}\n\nI didn't look at tasks, events or recent notes."
        ));
        let id = uuid::Uuid::parse_str(&aquamarine_contract::id_of(&started.body)?)
            .map_err(|e| e.to_string())?;
        let held = || {
            env.scalar(
                sqlx::query_scalar::<_, bool>(
                    "SELECT context ? 'held_reply' FROM ai_runs WHERE id = $1",
                )
                .bind(id),
            )
        };
        if !held()? {
            return Err("the first reply is not kept during the second request".into());
        }
        let stopped = ws.post(&format!("{run}/cancel"), json!({}))?;
        stopped.same("/status", json!("cancelled"))?;
        stopped.same("/reply", shown.clone())?;
        // The model's second answer arrives later and changes nothing.
        super::workspace::wait_for_jobs(
            env,
            "kind = 'Ai::RunJob' AND args->>'run_id' = $1",
            &id.to_string(),
        )?;
        ws.get(&run)?.same("/reply", shown)?;
        if held()? {
            return Err("the stopped run still holds its first reply".into());
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = model.join();
    result
}

/// The server stopped during the second request: the run fails later, with
/// the first reply, and its context keeps no copy.
fn interrupted(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    for said_since in [None, Some("I'll check your tasks first.")] {
        let run = uuid::Uuid::new_v4();
        env.exec(
            sqlx::query(
                "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, status, \
                 context, reply, created_at, updated_at) VALUES ($1, $2, $3, $1, \
                 'Who owes me?', 'running', $4, $5, now() - interval '1 day', \
                 now() - interval '1 day')",
            )
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(json!({ "held_reply": "Only Priya." }))
            .bind(said_since),
        )?;
        let read = ws.get(&format!("/ai/runs/{run}"))?;
        read.same("/status", json!("failed"))?;
        read.same("/reply", json!("Only Priya."))?;
        let context: Value =
            env.scalar(sqlx::query_scalar("SELECT context FROM ai_runs WHERE id = $1").bind(run))?;
        if context != json!({}) {
            return Err(format!("the failed run keeps {context}"));
        }
    }
    Ok(())
}

/// A device can't be asked for another reply, so only one that says nothing
/// but "Done." is left out.
fn on_a_device(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "base_url": "http://localhost:11434/v1", "model": "llama3.1", "local": true, "selected": true }),
    )?;
    for (sent, shown) in [
        ("Done.", ""),
        ("Added it. Rent has no day.", "Added it. Rent has no day."),
    ] {
        let started = ws.post("/ai/runs", json!({ "prompt": "Add weeding" }))?;
        let run = format!("/ai/runs/{}", aquamarine_contract::id_of(&started.body)?);
        ws.post(
            &format!("{run}/tool_calls"),
            json!({ "calls": [{ "id": "a", "name": "tasks_create", "arguments": { "title": "Weed" } }] }),
        )?
        .same("/results/0/is_error", json!(false))?;
        ws.post(
            &format!("{run}/finish"),
            json!({ "reply": sent, "failed": false }),
        )?
        .same("/reply", json!(shown))?;
    }
    Ok(())
}
