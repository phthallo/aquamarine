//! Answer from my notes (G34): a question asked with `search_first` reaches
//! the model with the notes that share its words, and the answer says where
//! it came from.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::settings::Delivery;
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("ai/search-first-answers-from-notes", answers_from_notes),
    case("ai/search-first-finds-messy-questions", messy_questions),
];

/// A chat completions body: `message` as the assistant's.
fn completion(message: Value) -> String {
    let finish = if message.get("tool_calls").is_some() {
        "tool_calls"
    } else {
        "stop"
    };
    let body = json!({ "choices": [{ "index": 0, "message": message, "finish_reason": finish }] })
        .to_string();
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// The last user message of a request to the model.
pub(super) fn asked(request: &Delivery) -> String {
    let sent: Value = serde_json::from_str(&request.body).unwrap_or_default();
    sent["messages"]
        .as_array()
        .and_then(|m| m.iter().rev().find(|m| m["role"] == json!("user")))
        .and_then(|m| m["content"].as_str())
        .unwrap_or_default()
        .to_string()
}

/// A model that shows the first note of a `<notes>` block with
/// show_records, then answers; with no notes it answers at once.
fn model(
    requests: Arc<Mutex<Vec<Delivery>>>,
    stop: Arc<AtomicBool>,
) -> Result<(u16, std::thread::JoinHandle<()>), String> {
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_raw(port, requests, stop, |request, _| {
        let sent: Value = serde_json::from_str(&request.body).unwrap_or_default();
        if sent["messages"]
            .as_array()
            .and_then(|m| m.last())
            .map(|m| &m["role"])
            == Some(&json!("tool"))
        {
            return completion(json!({ "role": "assistant", "content": "The budget is 4000." }));
        }
        let user = asked(request);
        match user
            .split("<note id=\"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
        {
            Some(id) => {
                let input = json!({ "title": "Notes", "records": [{ "kind": "note", "id": id }] });
                completion(json!({
                    "role": "assistant",
                    "content": null,
                    "tool_calls": [{ "id": "call_show", "type": "function", "function": { "name": "show_records", "arguments": input.to_string() } }],
                }))
            }
            None => completion(json!({ "role": "assistant", "content": "Obrigado." })),
        }
    })?;
    Ok((port, listener))
}

fn workspace_with_model(env: &Env, port: u16) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3", "selected": true }),
    )?;
    Ok(ws)
}

/// Asks `prompt` and waits for the answer, which must finish.
fn ask(
    ws: &Workspace,
    prompt: &str,
    context: Value,
    conversation: Option<&str>,
) -> Result<Value, String> {
    let mut body = json!({ "prompt": prompt, "context": context });
    if let Some(conversation) = conversation {
        body["conversation_id"] = json!(conversation);
    }
    let started = ws.post("/ai/runs", body)?;
    started.status(202)?;
    let run = aquamarine_contract::id_of(&started.body)?;
    let done = super::ai::finished(ws, &run)?;
    done.same("/status", json!("done"))?;
    Ok(done.body)
}

fn sources(run: &Value) -> Option<&Value> {
    run["blocks"]
        .as_array()?
        .iter()
        .find(|b| b["type"] == json!("sources"))
}

/// The notes that share the question's words go with it, best first,
/// leaving out templates, drafts and archived notes; the note the model
/// showed becomes the answer's sources line, not a list. A follow-up in the
/// same conversation is searched again. A question no note matches is
/// labelled not from the notes, and one asked without `search_first` gets
/// no notes.
fn answers_from_notes(env: &Env) -> Outcome {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let (port, listener) = model(requests.clone(), stop.clone())?;
    let result = (|| {
        let ws = workspace_with_model(env, port)?;
        let budget = ws.create(
            "/pages",
            json!({ "title": "Offsite budget", "body": "The offsite budget is 4000 for the Lisbon trip." }),
        )?;
        let flights = ws.create(
            "/pages",
            json!({ "title": "Flights 2027", "body": "Lisbon flights leave on May 4 at 07:10." }),
        )?;
        let template = ws.create(
            "/pages",
            json!({ "title": "Budget template", "body": "Offsite budget: fill in", "template": true }),
        )?;
        let draft = ws.create(
            "/pages",
            json!({ "title": "Budget draft", "body": "Offsite budget guess" }),
        )?;
        let archived = ws.create(
            "/pages",
            json!({ "title": "Old budget", "body": "Offsite budget 2019" }),
        )?;
        for (id, set) in [
            (&template, "template = true"),
            (&draft, "draft = true"),
            (&archived, "archived_at = now()"),
        ] {
            env.exec(
                sqlx::query(&format!("UPDATE pages SET {set} WHERE id = $1::uuid"))
                    .bind(id.clone()),
            )?;
        }

        let first = ask(
            &ws,
            "What is the offsite budget?",
            json!({ "search_first": true }),
            None,
        )?;
        let shown = sources(&first).ok_or_else(|| format!("no sources in {}", first["blocks"]))?;
        if shown["notes"] != json!([{ "id": budget, "title": "Offsite budget" }])
            || shown["web"] != json!(false)
        {
            return Err(format!("the sources were {shown}"));
        }
        if first["blocks"]
            .as_array()
            .is_some_and(|b| b.iter().any(|b| b["type"] == json!("records")))
        {
            return Err(format!(
                "the notes also showed as a list: {}",
                first["blocks"]
            ));
        }
        {
            let requests = requests.lock().unwrap();
            let question = asked(&requests[0]);
            if !question.contains("<notes>") || !question.contains("The offsite budget is 4000") {
                return Err(format!(
                    "the notes did not go with the question: {question}"
                ));
            }
            for left_out in ["fill in", "guess", "budget 2019"] {
                if question.contains(left_out) {
                    return Err(format!(
                        "a note to leave out went with the question: {question}"
                    ));
                }
            }
            if !requests[0].body.contains("those are their own notes") {
                return Err("the system prompt has no search-first rule".into());
            }
        }

        let conversation = first["conversation_id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let seen = requests.lock().unwrap().len();
        let follow = ask(
            &ws,
            "And when do the flights leave?",
            json!({ "search_first": true }),
            Some(&conversation),
        )?;
        {
            let requests = requests.lock().unwrap();
            let question = asked(&requests[seen]);
            if !question.contains("May 4 at 07:10") {
                return Err(format!("the follow-up was not searched: {question}"));
            }
        }
        if sources(&follow).map(|s| s["notes"][0]["id"].clone()) != Some(json!(flights)) {
            return Err(format!("the follow-up's sources were {}", follow["blocks"]));
        }

        let elsewhere = ask(
            &ws,
            "How do I say thanks in Portuguese?",
            json!({ "search_first": true }),
            None,
        )?;
        if sources(&elsewhere)
            != Some(&json!({ "type": "sources", "notes": [], "web": false, "urls": [] }))
        {
            return Err(format!(
                "the answer was not labelled not from the notes: {}",
                elsewhere["blocks"]
            ));
        }

        let seen = requests.lock().unwrap().len();
        let plain = ask(&ws, "What is the offsite budget?", json!({}), None)?;
        if asked(&requests.lock().unwrap()[seen]).contains("<notes>") || sources(&plain).is_some() {
            return Err("a question without search_first was searched".into());
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

/// Questions written with a typo, another word order, a possessive or in
/// other words still find the note through the words they share.
fn messy_questions(env: &Env) -> Outcome {
    const QUESTIONS: &[(&str, &str)] = &[
        ("what's the offsite budgt?", "typo in the key word"),
        ("budget offsite", "bare words, other order"),
        (
            "How much is Maya's budget for the off-site?",
            "possessive and hyphen",
        ),
        (
            "how much are we budgeting for lisbon",
            "another form of the word",
        ),
        (
            "remind me what the offsight costs",
            "misspelt, with no other word shared but its start",
        ),
        ("WHAT IS THE OFFSITE BUDGET", "capitals"),
    ];
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let (port, listener) = model(requests.clone(), stop.clone())?;
    let result = (|| {
        let ws = workspace_with_model(env, port)?;
        ws.create(
            "/pages",
            json!({ "title": "Offsite budget", "body": "Maya set the offsite budget at 4000 for the Lisbon trip." }),
        )?;
        ws.create(
            "/pages",
            json!({ "title": "Garden", "body": "Water the tomatoes on Thursday." }),
        )?;
        let mut missed = Vec::new();
        for (question, why) in QUESTIONS {
            let seen = requests.lock().unwrap().len();
            ask(&ws, question, json!({ "search_first": true }), None)?;
            let sent = asked(&requests.lock().unwrap()[seen]);
            if !sent.contains("title=\"Offsite budget\"") || sent.contains("tomatoes") {
                missed.push(format!("{why}: {question}"));
            }
        }
        if missed.is_empty() {
            Ok(())
        } else {
            Err(format!("search-first missed: {missed:?}"))
        }
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}
