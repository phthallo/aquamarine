//! Thinking blocks sent back to Anthropic. The endpoint here refuses one
//! whose system prompt, tools or earlier messages are not what they were
//! when the model wrote it, as Anthropic's does.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::settings::Delivery;
use super::{Case, case};

pub const CASES: &[Case] = &[case(
    "ai/thinking-fits-the-tools-that-find-tools-adds",
    find_tools_keeps_the_run_valid,
)];

const MCP_ANSWER: &str = r#"{"jsonrpc":"2.0","id":"1","result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"contract","version":"1"},"tools":[{"name":"search","description":"Find pages","inputSchema":{"type":"object","properties":{"q":{"type":"string"}}},"annotations":{"readOnlyHint":true}}]}}"#;

/// What a request's thinking is bound to: its system prompt, tools and
/// messages, without the cache marks, which move from request to request.
fn bound(request: &Delivery) -> Value {
    fn unmarked(value: &mut Value) {
        match value {
            Value::Object(fields) => {
                fields.remove("cache_control");
                fields.values_mut().for_each(unmarked);
            }
            Value::Array(items) => items.iter_mut().for_each(unmarked),
            _ => {}
        }
    }
    let sent: Value = serde_json::from_str(&request.body).unwrap_or_default();
    let mut bound =
        json!({ "system": sent["system"], "tools": sent["tools"], "messages": sent["messages"] });
    unmarked(&mut bound);
    for message in bound["messages"].as_array_mut().into_iter().flatten() {
        if message["content"].is_string() {
            message["content"] = json!([{ "type": "text", "text": message["content"] }]);
        }
    }
    bound
}

/// The signatures of a request's thinking blocks, each with the messages
/// before it.
fn thinking(request: &Value) -> Vec<(usize, &[Value])> {
    let messages = request["messages"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let mut found = Vec::new();
    for (i, message) in messages.iter().enumerate() {
        for block in message["content"].as_array().into_iter().flatten() {
            if block["type"] == "thinking" {
                let signature = block["signature"].as_str().and_then(|s| s.parse().ok());
                found.push((signature.unwrap_or(usize::MAX), &messages[..i]));
            }
        }
    }
    found
}

/// `answered[n]` is what the thinking signed `n` is bound to.
fn fits(request: &Value, answered: &[Value]) -> bool {
    thinking(request).into_iter().all(|(signature, before)| {
        answered.get(signature).is_some_and(|made| {
            made["system"] == request["system"]
                && made["tools"] == request["tools"]
                && made["messages"].as_array().map(Vec::as_slice) == Some(before)
        })
    })
}

/// A run that loads another service's tools, uses a tool after that and
/// replies, and then a reply in the same conversation: every request is one
/// that the provider takes.
fn find_tools_keeps_the_run_valid(env: &Env) -> Outcome {
    let stop = Arc::new(AtomicBool::new(false));
    let mcp_port = super::ai::free_port()?;
    let mcp = super::settings::listen_answering(
        mcp_port,
        Arc::new(Mutex::new(Vec::new())),
        stop.clone(),
        MCP_ANSWER,
    )?;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let port = super::ai::free_port()?;
    let answered = Mutex::new(Vec::new());
    let model = super::ai::listen_raw(port, requests.clone(), stop.clone(), move |request, _| {
        let request = bound(request);
        let mut answered = answered.lock().unwrap();
        let (status, body) = if fits(&request, &answered) {
            let (block, stop_reason) = match answered.len() {
                0 => (
                    json!({ "type": "tool_use", "id": "call_find", "name": "find_tools", "input": { "query": "pages" } }),
                    "tool_use",
                ),
                1 => (
                    json!({ "type": "tool_use", "id": "call_list", "name": "tasks_list", "input": {} }),
                    "tool_use",
                ),
                2 => (json!({ "type": "text", "text": "Found it." }), "end_turn"),
                _ => (json!({ "type": "text", "text": "OK" }), "end_turn"),
            };
            let thinking = json!({ "type": "thinking", "thinking": "", "signature": answered.len().to_string() });
            answered.push(request);
            (
                "200 OK",
                json!({ "role": "assistant", "content": [thinking, block], "stop_reason": stop_reason }),
            )
        } else {
            (
                "400 Bad Request",
                json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "messages.1.content.0: Invalid `signature` in `thinking` block." } }),
            )
        };
        let body = body.to_string();
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    })?;
    let result = (|| {
        let ws = super::ai::enabled(env)?;
        let server = ws.create(
            "/ai/servers",
            json!({ "name": "Local tools", "url": format!("http://127.0.0.1:{mcp_port}/mcp"), "auth_kind": "header", "header_name": "X-Key", "header_value": "contract-key" }),
        )?;
        ws.post(&format!("/ai/servers/{server}/refresh"), json!({}))?
            .same("/status", json!("ready"))?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "anthropic", "base_url": format!("http://127.0.0.1:{port}"), "model": "m" }),
        )?;
        let started = ws.post("/ai/runs", json!({ "prompt": "Look it up" }))?;
        let run = aquamarine_contract::id_of(&started.body)?;
        super::ai::finished(&ws, &run)?.same("/reply", json!("Found it."))?;
        let reply = ws.post(
            "/ai/runs",
            json!({ "prompt": "Thanks", "conversation_id": run }),
        )?;
        let reply = aquamarine_contract::id_of(&reply.body)?;
        super::ai::finished(&ws, &reply)?.same("/reply", json!("OK"))?;

        // A fifth request would be one sent again after a refusal. The third
        // follows the second with the same tools, so its thinking stays.
        let requests = requests.lock().unwrap();
        let sent: Vec<Value> = requests.iter().map(bound).collect();
        let signatures: Vec<Vec<usize>> = sent
            .iter()
            .map(|r| thinking(r).into_iter().map(|(s, _)| s).collect())
            .collect();
        if signatures != [vec![], vec![], vec![1], vec![]] {
            return Err(format!("the thinking in each request: {signatures:?}"));
        }
        if sent[0]["tools"] == sent[1]["tools"] {
            return Err("find_tools did not change the tools".into());
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = mcp.join();
    let _ = model.join();
    result
}
