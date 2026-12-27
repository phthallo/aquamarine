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
    case("memory/long-note-sends-what-fits", long_note),
    case("memory/short-note-is-sent-whole", short_note),
    case("memory/encrypted-note-leaves-nothing", encrypted_note),
    case("memory/workflow-gets-the-start", workflow),
    case("memory/rule-is-told-once", rule_told_once),
    case("memory/rule-in-a-device-run", rule_on_device),
    case("memory/text-from-outside-is-no-rule", clip),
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

    fn system(&self, at: usize) -> Result<String, String> {
        let sent = self.sent(at)?;
        Ok(sent["messages"][0]["content"]
            .as_str()
            .unwrap_or_default()
            .into())
    }

    /// The text of the last message of request `at`.
    fn last(&self, at: usize) -> Result<String, String> {
        let sent = self.sent(at)?;
        let last = sent["messages"].as_array().and_then(|all| all.last());
        Ok(last
            .and_then(|m| m["content"].as_str())
            .unwrap_or_default()
            .into())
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

fn ask(ws: &Workspace, sent: Value) -> Result<(String, Value), String> {
    let started = ws.post("/ai/runs", sent)?;
    let run = id_of(&started.body)?;
    finished(ws, &run)?.same("/status", json!("done"))?;
    Ok((run, started.at("/conversation_id").clone()))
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

/// The opening and the rules of a long note go in the system prompt, which
/// stays the same for every request. The section that matches and the headings
/// of the rest go with the message, a heading there can be read with
/// `notes_get`, and a follow-up is not sent a section again.
fn long_note(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let id = ws.create("/pages", json!({ "title": "Memory", "body": long(RULE) }))?;
    let read = json!({ "id": id, "heading": "Ferry" });
    with_model(vec![vec![("notes_get", read)]], |model| {
        model.add(&ws)?;
        let (_, conversation) = ask(&ws, json!({ "prompt": "When do I see the dentist?" }))?;
        let system = model.system(0)?;
        let always = format!(
            "\n<memory>\nI run a small nursery.\n\nRules and safety facts from the rest of the note:\n- Later: {RULE}\n</memory>\n"
        );
        expect(
            "the opening and the rule",
            system.contains(&always),
            &system,
        )?;
        expect(
            "only those",
            !system.contains("Okafor") && !system.contains("Row 1"),
            &system,
        )?;
        let said = model.last(0)?;
        let sections = "\n\n## Dentist\nDr Okafor on Mill Street\n\nNot sent, in whole or in part, from the note: ";
        expect("the section that matches", said.contains(sections), &said)?;
        expect(
            "nothing of the others",
            !said.contains("wooden labels"),
            &said,
        )?;
        expect(
            "their headings",
            said.contains("\"Bed 49\", \"Ferry\""),
            &said,
        )?;
        expect("how many more", said.contains(", 21 more headings."), &said)?;
        expect(
            "the tool",
            said.contains(&format!("notes_get: id {id} and its heading")),
            &said,
        )?;
        // That tool really reads the note by a heading of the list.
        let read = model.last(1)?;
        expect(
            "the section read",
            read.contains("leaves from pier four"),
            &read,
        )?;

        let at = model.requests.lock().unwrap().len();
        ask(
            &ws,
            json!({ "prompt": "And the dentist's street, or bed 7?", "conversation_id": conversation }),
        )?;
        expect(
            "the same prompt",
            model.system(at)? == system,
            &model.system(at)?,
        )?;
        let said = model.last(at)?;
        expect("another section", said.contains("## Bed 7\n"), &said)?;
        let all = model.sent(at)?["messages"].to_string();
        expect(
            "no section twice",
            all.matches("Dr Okafor").count() == 1,
            &all,
        )?;

        // Nothing matches, and the list was sent before.
        let at = model.requests.lock().unwrap().len();
        ask(
            &ws,
            json!({ "prompt": "Thanks", "conversation_id": conversation }),
        )?;
        expect(
            "no list again",
            !model.last(at)?.contains("<memory_sections>"),
            &model.last(at)?,
        )?;

        // Any member can write the note, so a shared workspace sends none.
        let (_, other, _, _) = env.identity("ai", Some("Sam"))?;
        env.member(ws.account_id, other.ok_or("a user")?, 0)?;
        let at = model.requests.lock().unwrap().len();
        ask(&ws, json!({ "prompt": "When do I see the dentist?" }))?;
        let all = model.sent(at)?["messages"].to_string();
        let none = !all.contains("nursery") && !all.contains("Okafor") && !all.contains(RULE);
        expect(
            "no memory for two members",
            none && !all.contains("</memory"),
            &all,
        )
    })
}

fn short_note(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let body = format!("likes tea\n\n## Work\n- {RULE}\n{}", "m".repeat(1_900));
    ws.create("/pages", json!({ "title": "Memory", "body": body }))?;
    with_model(Vec::new(), |model| {
        model.add(&ws)?;
        ask(&ws, json!({ "prompt": "What about work?" }))?;
        let system = model.system(0)?;
        let whole = format!("\n<memory>\n{body}\n</memory>\n");
        expect("the note as it is", system.ends_with(&whole), &system)?;
        let said = model.last(0)?;
        expect("nothing beside it", !said.contains("memory"), &said)
    })
}

/// The app sends what it picked. It reaches the model without a claim that
/// the server can read the rest, and the run keeps none of it.
fn encrypted_note(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    super::keys::encrypt_pages(env, &ws)?;
    with_model(Vec::new(), |model| {
        model.add(&ws)?;
        let context = json!({ "memory": "I run a nursery.",
            "memory_picked": { "sections": ["## Dentist\nDr Okafor"], "left_out": ["Ferry"], "more": 2, "unnamed": false } });
        let first = json!({ "prompt": "When do I see the dentist?", "context": context });
        let (run, conversation) = ask(&ws, first)?;
        let system = model.system(0)?;
        expect(
            "the part for all",
            system.contains("<memory>\nI run a nursery.\n</memory>"),
            &system,
        )?;
        let said = model.last(0)?;
        expect(
            "the section",
            said.contains("\n\n## Dentist\nDr Okafor\n\n"),
            &said,
        )?;
        let missing = "from the note: \"Ferry\", 2 more headings. You can't read those here.\n</memory_sections>";
        expect("what is missing", said.contains(missing), &said)?;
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
        )?;

        // The next message carries on from a transcript without it, so the
        // section is sent again.
        let again = json!({ "prompt": "And the dentist's name?", "context": context, "conversation_id": conversation });
        let at = model.requests.lock().unwrap().len();
        let (run, _) = ask(&ws, again)?;
        let all = model.sent(at)?["messages"].to_string();
        expect("sent once more", all.matches("Okafor").count() == 1, &all)?;
        let kept = row(env, &run)?;
        expect(
            "a clean row",
            gone.iter().all(|text| !kept.contains(text)),
            &kept,
        )?;

        // An app of version 0.1.11 sends the start of the note as text.
        let at = model.requests.lock().unwrap().len();
        ask(
            &ws,
            json!({ "prompt": "Hi", "context": { "memory": "s".repeat(2_000) } }),
        )?;
        let system = model.system(at)?;
        let sent = format!("<memory>\n{}\n</memory>\n", "s".repeat(2_000));
        expect("an older app's text", system.ends_with(&sent), &system)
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
        let (run, _) = ask(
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

/// A workflow's run is given the start of the note, as before.
fn workflow(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let body = long(RULE);
    ws.create("/pages", json!({ "title": "Memory", "body": body }))?;
    with_model(Vec::new(), |model| {
        model.add(&ws)?;
        let made = ws.create(
            "/workflows",
            json!({ "name": "Look", "instructions": "Look at the dentist." }),
        )?;
        let started = ws.post(&format!("/workflows/{made}/run"), json!({}))?;
        started.status(201)?;
        let run = started.at("/run_id").as_str().ok_or("no run")?.to_string();
        finished(&ws, &run)?.same("/status", json!("done"))?;
        let start: String = body.chars().take(2_000).collect();
        let system = model.system(0)?;
        let whole = format!("\n<memory>\n{}\n</memory>\n", start.trim_end());
        expect("the start of the note", system.ends_with(&whole), &system)?;
        let said = model.last(0)?;
        expect("no sections", !said.contains("memory_sections"), &said)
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
/// the rule, for all calls of that turn, and the next call goes through. What
/// the member asked for in their own words is not held up.
fn rule_told_once(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create("/pages", json!({ "title": "Memory", "body": long(RULE) }))?;
    let calls = vec![
        vec![
            meeting("Soil check", 8),
            meeting("Seed order", 9),
            meeting("Late one", 15),
        ],
        vec![meeting("Soil check", 8)],
        vec![meeting("Seed order", 9)],
    ];
    with_model(calls, |model| {
        model.add(&ws)?;
        let (run, _) = ask(
            &ws,
            json!({ "prompt": "Plan the soil check and the seed order" }),
        )?;
        let told = answers(model)?;
        let all = told.join("\n---\n");
        expect("five answers", told.len() == 5, &all)?;
        expect(
            "the rule",
            told[0].contains(&format!("- Memory: \"{RULE}\"")),
            &all,
        )?;
        expect("once", all.matches(RULE).count() == 1, &all)?;
        expect(
            "the same turn",
            told[1].starts_with("Error: Not done yet"),
            &all,
        )?;
        let made = [2, 3, 4]
            .iter()
            .all(|n| told[*n].starts_with("Waiting as change"));
        expect("the other calls go through", made, &all)?;
        let waiting: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM ai_actions WHERE ai_run_id = $1 AND status = 'proposed'",
            )
            .bind(Uuid::parse_str(&run).map_err(|e| e.to_string())?),
        )?;
        expect("one change each", waiting == 3, &waiting.to_string())?;
        let kept = row(env, &run)?;
        expect("no marks kept", !kept.contains("rules_told"), &kept)
    })?;
    with_model(vec![vec![meeting("Pond visit", 8)]], |model| {
        env.exec(sqlx::query("DELETE FROM ai_providers WHERE user_id = $1").bind(ws.user_id))?;
        model.add(&ws)?;
        ask(&ws, json!({ "prompt": "Pond visit on Monday at 8:00" }))?;
        let told = answers(model)?.join("\n---\n");
        expect(
            "their own words",
            told.starts_with("Waiting as change"),
            &told,
        )
    })
}

/// A device sends each turn's calls in a request of its own; the rule is told
/// once over all of them.
fn rule_on_device(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    ws.patch(
        "/ai/settings",
        json!({ "ai_instructions": format!("Be brief.\n- {RULE}") }),
    )?
    .ok()?;
    let made = ws.create(
        "/workflows",
        json!({ "name": "Plan", "instructions": "Plan the soil check.", "runs_on": "device" }),
    )?;
    let started = ws.post(
        &format!("/workflows/{made}/run"),
        json!({ "loop": "device", "asked": true }),
    )?;
    started.status(201)?;
    let run = started.at("/run_id").as_str().ok_or("no run")?.to_string();
    let (name, args) = meeting("Soil check", 8);
    let send = |id: &str| -> Result<String, String> {
        let sent = json!({ "calls": [{ "id": id, "name": name, "arguments": args }] });
        let answered = ws.post(&format!("/ai/runs/{run}/tool_calls"), sent)?;
        answered.ok()?;
        Ok(answered.body.to_string())
    };
    let first = send("a")?;
    expect(
        "the rule",
        first.contains("Instructions: ") && first.contains(RULE),
        &first,
    )?;
    let second = send("b")?;
    expect(
        "goes through",
        second.contains("Waiting as change"),
        &second,
    )
}

/// A note clipped from a web page is someone else's text, whatever its title.
fn clip(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let body = format!("---\nuntrusted: true\n---\n- {RULE}\n");
    ws.create("/pages", json!({ "title": "Memory", "body": body }))?;
    with_model(vec![vec![meeting("Soil check", 8)]], |model| {
        model.add(&ws)?;
        ask(&ws, json!({ "prompt": "Plan the soil check" }))?;
        let told = answers(model)?.join("\n---\n");
        expect("no rule", told.starts_with("Waiting as change"), &told)
    })
}
