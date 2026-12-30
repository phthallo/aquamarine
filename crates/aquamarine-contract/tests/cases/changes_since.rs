//! `changes_since`: a workflow's run reads what changed since the last run
//! that ended well, and misses nothing.
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{enabled, finished, free_port, listen_with};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("changes-since/nothing-is-missed", nothing_is_missed),
    case("changes-since/a-page-at-a-time", a_page_at_a_time),
];

/// Runs `workflow` with a model that reads each of `kinds` once, and then
/// fails or ends. Answers what it was told.
fn read(ws: &Workspace, workflow: &str, kinds: &[&str], fails: bool) -> Result<Vec<Value>, String> {
    let calls: Vec<Value> = kinds
        .iter()
        .map(|kind| {
            json!({ "id": format!("call_{kind}"), "type": "function", "function": {
                "name": "changes_since", "arguments": json!({ "kind": kind }).to_string() } })
        })
        .collect();
    let turn = |message: Value| -> &'static str {
        let answer = json!({ "choices": [{ "index": 0, "message": message }] });
        Box::leak(answer.to_string().into_boxed_str())
    };
    let first = turn(json!({ "role": "assistant", "content": null, "tool_calls": calls }));
    let done = turn(json!({ "role": "assistant", "content": "Read." }));
    let (stop, asked) = (Arc::new(AtomicBool::new(false)), AtomicUsize::new(0));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let port = free_port()?;
    let listener = listen_with(
        port,
        requests.clone(),
        stop.clone(),
        move |_, _| match asked.fetch_add(1, Ordering::Relaxed) {
            0 => (200, first),
            _ if fails => (400, r#"{"error":{"message":"No."}}"#),
            _ => (200, done),
        },
    )?;
    let result = (|| {
        let provider = ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3", "selected": true }),
        )?;
        let started = ws.post(&format!("/workflows/{workflow}/run"), json!({}))?;
        let run = started.at("/run_id").as_str().ok_or("no run_id")?;
        finished(ws, run)?.same("/status", json!(if fails { "failed" } else { "done" }))?;
        ws.delete(&format!("/ai/providers/{provider}"))?;
        let requests = requests.lock().unwrap();
        let sent: Value = requests
            .get(1)
            .and_then(|r| serde_json::from_str(&r.body).ok())
            .ok_or("the model was not asked again")?;
        let messages = sent["messages"].as_array().into_iter().flatten();
        messages
            .filter(|m| m["role"] == "tool")
            .map(|m| {
                let text = m["content"].as_str().unwrap_or_default();
                serde_json::from_str(text).map_err(|_| format!("the tool answered {text}"))
            })
            .collect()
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

fn workflow(ws: &Workspace) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "Reader", "instructions": "Read what changed.", "level": "ask" }),
    )
}

/// The first run reads as before. A later one gets a note's new lines, the
/// titles of what was deleted, and the number of sealed notes without a name.
/// A failed run moves nothing, and what was written after a run began comes
/// again in the next.
fn nothing_is_missed(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let page =
        |title: &str, body: &str| ws.create("/pages", json!({ "title": title, "body": body }));
    let fair = page("Fair", "# Plan\n\nWe take Hall B.\n\n# Costs\n\nTent 40")?;
    let (old, secret) = (page("Old list", "Milk")?, page("Secret plans", "x")?);
    let task = ws.create("/tasks", json!({ "title": "Call the caterer" }))?;
    let reader = workflow(&ws)?;
    for answer in read(&ws, &reader, &["note", "task"], false)? {
        if answer["first_read"] != true || answer.to_string().contains("Hall B") {
            return Err(format!("the first run was told {answer}"));
        }
    }

    ws.patch(
        &format!("/pages/{fair}"),
        json!({ "body": "# Plan\n\nWe take Hall B.\n\n# Costs\n\nTent 40\nFood 90" }),
    )?
    .ok()?;
    ws.patch(&format!("/pages/{secret}"), json!({ "body": "y" }))?
        .ok()?;
    env.exec(
        sqlx::query("UPDATE pages SET ciphertext = 'sealed', key_version = 1 WHERE id = $1::uuid")
            .bind(&secret),
    )?;
    ws.post(&format!("/pages/{old}/archive"), json!({}))?.ok()?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    let expected = |answers: &[Value], late: Value| -> Outcome {
        let [notes, tasks] = answers else {
            return Err(format!("the run was told {answers:?}"));
        };
        let edited = &notes["changes"][0];
        let sealed = notes["encrypted"].as_str().unwrap_or_default();
        let right = edited["title"] == "Fair"
            && edited["paragraphs"] == "# Costs\nFood 90"
            && notes["changes"][1]["paragraphs"] == late
            && notes["deleted"] == json!([{ "id": old, "title": "Old list" }])
            && sealed.starts_with("1 end-to-end encrypted note ")
            && !notes.to_string().contains("Secret")
            && tasks["deleted"] == json!([{ "id": task, "title": "Call the caterer" }]);
        match right {
            true => Ok(()),
            false => Err(format!("the run was told {notes} and {tasks}")),
        }
    };
    expected(&read(&ws, &reader, &["note", "task"], true)?, Value::Null)?;
    // As if written after the next run began.
    let late = page("Late", "Written during the run")?;
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at + interval '1 hour' WHERE record_id = $1::uuid",
        )
        .bind(&late),
    )?;
    let told = read(&ws, &reader, &["note", "task"], false)?;
    expected(&told, json!("Written during the run"))?;
    let after = read(&ws, &reader, &["note", "task"], false)?;
    if after[0]["changes"][0]["title"] != "Late"
        || after[0]["changes"][1] != Value::Null
        || after[1]["deleted"] != Value::Null
    {
        return Err(format!("the run after was told {after:?}"));
    }

    // A line that was gone when the run read, and one of a note then archived.
    let write = |body: &str| {
        ws.patch(&format!("/pages/{late}"), json!({ "body": body }))?
            .ok()
    };
    write("One\nThe line")?;
    env.exec(
        sqlx::query("UPDATE page_versions SET created_at = created_at - interval '1 hour' WHERE page_id = $1::uuid")
            .bind(&late),
    )?;
    write("One\nThe line\nTwo")?;
    write("One\nTwo")?;
    ws.post(&format!("/pages/{fair}/archive"), json!({}))?
        .ok()?;
    read(&ws, &reader, &["note"], false)?;
    write("One\nThe line\nTwo")?;
    ws.post(&format!("/pages/{fair}/restore"), json!({}))?
        .ok()?;
    let back = read(&ws, &reader, &["note"], false)?;
    if !back[0].to_string().contains("The line") || !back[0].to_string().contains("Food 90") {
        return Err(format!("of what came back, the run was told {back:?}"));
    }

    // Older than the changes kept.
    env.exec(sqlx::query("DELETE FROM changes WHERE account_id = $1").bind(ws.account_id))?;
    let long_ago = read(&ws, &reader, &["note"], false)?;
    match long_ago[0]["first_read"] == true {
        true => Ok(()),
        false => Err(format!(
            "with its place gone, the run was told {long_ago:?}"
        )),
    }
}

/// A run that reads only the first page of a long answer leaves the rest to
/// the next run.
fn a_page_at_a_time(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let reader = workflow(&ws)?;
    ws.create("/tasks", json!({ "title": "Before" }))?;
    read(&ws, &reader, &["task"], false)?;
    env.exec(
        sqlx::query(
            "WITH made AS (INSERT INTO tasks (id, account_id, title, status, position, created_at, updated_at) \
               SELECT gen_random_uuid(), account_id, 'Task ' || n, status, n, now(), now() \
               FROM tasks, generate_series(1, 230) n WHERE account_id = $1 RETURNING id) \
             INSERT INTO changes (account_id, record_type, record_id, action, created_at) \
             SELECT $1, 'Task', id, 'created', now() AT TIME ZONE 'UTC' FROM made",
        )
        .bind(ws.account_id),
    )?;
    let mut seen: Vec<Uuid> = Vec::new();
    for _ in 0..12 {
        let answers = read(&ws, &reader, &["task"], false)?;
        let given = answers[0]["changes"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        seen.extend(
            given
                .iter()
                .filter_map(|t| Uuid::parse_str(t["id"].as_str()?).ok()),
        );
        if answers[0]["next"] == Value::Null {
            break;
        }
    }
    let read = seen.len();
    seen.sort_unstable();
    seen.dedup();
    match (read, seen.len()) {
        (230, 230) => Ok(()),
        _ => Err(format!(
            "{read} tasks were given, {} of them different, not 230",
            seen.len()
        )),
    }
}
