//! What a run of a workflow is told of the calls that failed in the runs
//! before it. The model and the service are stand-ins on this machine.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{enabled, free_port, listen_raw, newest_run};
use super::settings::Delivery;
use super::slack::http;
use super::{Case, case};

pub const CASES: &[Case] = &[case("past-failures/told-and-cleared", told_and_cleared)];

/// Stops its listeners when the case ends.
struct Stop(Arc<AtomicBool>);

impl Drop for Stop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// A call that fails in a run is told to the next one, in the app's own words,
/// and is no more once it worked. One that may pass is told only after a
/// second run. Nothing that the call held or the service wrote is kept.
fn told_and_cleared(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Beds", "body": "# Plan\n\nDig." }),
    )?;
    let stop = Stop(Arc::default());
    let works = Arc::new(AtomicBool::new(false));
    let asked: Arc<Mutex<Vec<Delivery>>> = Arc::default();
    let (model, remote) = (free_port()?, free_port()?);
    let working = works.clone();
    listen_raw(remote, Arc::default(), stop.0.clone(), move |request, _| {
        let body: Value = serde_json::from_str(&request.body).unwrap_or_default();
        let result = match body["method"].as_str() {
            Some("tools/call") => match working.load(Ordering::Relaxed) {
                true => json!({ "content": [{ "type": "text", "text": "Sun" }] }),
                false => {
                    json!({ "content": [{ "type": "text", "text": "Too many requests, writes Kari" }],
                                 "isError": true })
                }
            },
            _ => json!({ "protocolVersion": "2025-06-18", "capabilities": { "tools": {} },
                         "serverInfo": { "name": "contract", "version": "1" },
                         "tools": [{ "name": "look", "inputSchema": { "type": "object",
                                     "properties": { "place": { "type": "string" } } } }] }),
        };
        http(&json!({ "jsonrpc": "2.0", "id": body["id"], "result": result }))
    })?;
    let server = ws.create(
        "/ai/servers",
        json!({ "name": "Forecast", "url": format!("http://127.0.0.1:{remote}/mcp"),
                "auth_kind": "header", "header_name": "X-Key", "header_value": "contract-key" }),
    )?;
    ws.post(&format!("/ai/servers/{server}/refresh"), json!({}))?
        .same("/status", json!("ready"))?;
    ws.patch(
        &format!("/ai/servers/{server}"),
        json!({ "allowed_tools": ["look"] }),
    )?
    .ok()?;
    let look = format!("forecast_{}__look", &server[..4]);
    let service = "the service refused it: too many requests";
    // The tool and its arguments, its line in the run after it failed once and
    // in the one after that, and what must not be kept.
    let heading = json!({ "id": note, "heading": "Compost rota" });
    let missing = format!(
        "notes_get on note {note} \"Beds\": the note has no heading with that text, {}",
        super::today()
    );
    let limited = format!("{look}: {service}, {}", super::today());
    let calls = [
        (
            "notes_get",
            heading,
            [Some(&missing), Some(&missing)],
            "Compost rota",
        ),
        (
            look.as_str(),
            json!({ "place": "Oslo" }),
            [None, Some(&limited)],
            "Kari",
        ),
    ];

    let made: Vec<Value> = calls
        .iter()
        .map(|(tool, arguments, ..)| {
            json!({ "id": format!("call_{tool}"), "type": "function",
                    "function": { "name": tool, "arguments": arguments.to_string() } })
        })
        .collect();
    listen_raw(model, asked.clone(), stop.0.clone(), move |request, _| {
        let body: Value = serde_json::from_str(&request.body).unwrap_or_default();
        let answered = body["messages"]
            .as_array()
            .is_some_and(|all| all.iter().any(|message| message["role"] == "tool"));
        let message = match answered {
            true => json!({ "role": "assistant", "content": "OK" }),
            false => json!({ "role": "assistant", "content": null, "tool_calls": made }),
        };
        http(&json!({ "choices": [{ "index": 0, "message": message }] }))
    })?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "model": "llama3",
                "base_url": format!("http://127.0.0.1:{model}/v1") }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Beds", "instructions": "Look after the beds.", "level": "auto",
                "remote_server_ids": [server] }),
    )?;

    // Runs the workflow and answers the lines of earlier failures in its first
    // message.
    let run = |count: usize| -> Result<Vec<String>, String> {
        let before = asked.lock().unwrap().len();
        ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
            .status(201)?;
        newest_run(&ws, &workflow, count)?;
        let asked = asked.lock().unwrap();
        let first = &asked.get(before).ok_or("the model was not asked")?.body;
        let first: Value = serde_json::from_str(first).map_err(|e| e.to_string())?;
        let opening = first["messages"]
            .as_array()
            .and_then(|all| all.iter().find(|message| message["role"] == "user"))
            .and_then(|message| message["content"].as_str())
            .ok_or("the model got no user message")?;
        let list = opening
            .split_once("<earlier_failures>\n")
            .and_then(|(_, rest)| rest.split_once("\n</earlier_failures>"));
        let mut lines: Vec<String> = list
            .map(|(list, _)| list.lines().map(str::to_string).collect())
            .unwrap_or_default();
        lines.sort_by_key(|line| !line.starts_with("notes_get"));
        Ok(lines)
    };
    let id = Uuid::parse_str(&workflow).map_err(|e| e.to_string())?;
    let kept = || -> Result<String, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE((SELECT jsonb_agg(f) FROM workflow_failures f WHERE workflow_id = $1), '[]')::text \
                 || COALESCE((SELECT jsonb_agg(context -> 'calls_ended') FILTER (WHERE context ? 'calls_ended') \
                   FROM ai_runs WHERE workflow_id = $1), '[]')::text",
            )
            .bind(id),
        )
    };

    if let told @ [_, ..] = run(1)?.as_slice() {
        return Err(format!("the first run was told {told:?}"));
    }
    for after in 0..2 {
        let stored = kept()?;
        if let Some((.., outside)) = calls.iter().find(|(.., text)| stored.contains(text)) {
            return Err(format!("{outside} was kept: {stored}"));
        }
        if after == 1 {
            // Both work in the run that is told of them for the second time.
            works.store(true, Ordering::Relaxed);
            ws.patch(
                &format!("/pages/{note}"),
                json!({ "body": "# Plan\n\nDig.\n\n# Compost rota\n\nTurn it." }),
            )?
            .status(200)?;
        }
        let expected: Vec<&String> = calls
            .iter()
            .filter_map(|(_, _, told, _)| told[after])
            .collect();
        let told = run(after + 2)?;
        if told.iter().collect::<Vec<_>>() != expected {
            return Err(format!("run {} was told {told:?}", after + 2));
        }
    }
    let told = run(4)?;
    if !told.is_empty() || kept()? != "[][]" {
        return Err(format!("after both worked: {told:?}, {}", kept()?));
    }
    Ok(())
}
