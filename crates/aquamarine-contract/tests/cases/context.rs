//! `context_now` (`ai/context.rs`): in a workflow run, and over MCP behind
//! the token's Share context switch.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("context/now-in-a-workflow-run", in_a_run),
    case("context/mcp-needs-share-context", needs_share_context),
    case("context/sealed-note-gives-no-title", sealed_note),
];

/// No night, so presence reads the same at any hour.
fn no_night(ws: &Workspace) -> Outcome {
    ws.patch(
        "/me",
        json!({ "preferences": { "quiet_start": "00:00", "quiet_end": "00:00" } }),
    )?
    .status(200)
}

fn call(ws: &Workspace, token: &str) -> Result<aquamarine_contract::Resp, String> {
    super::mcp::rpc(
        ws,
        token,
        "tools/call",
        json!({ "name": "context_now", "arguments": {} }),
    )
}

fn listed(ws: &Workspace, token: &str) -> Result<bool, String> {
    let tools = super::mcp::rpc(ws, token, "tools/list", json!({}))?;
    Ok(tools
        .pluck("/result/tools", "name")
        .contains(&json!("context_now")))
}

/// The id of the session among the member's devices that `pick` finds.
fn device(ws: &Workspace, pick: impl Fn(&Value) -> bool) -> Result<String, String> {
    let devices = ws.get("/settings/devices")?;
    devices.status(200)?;
    devices
        .body
        .as_array()
        .into_iter()
        .flatten()
        .find(|d| pick(d))
        .and_then(|d| d["id"].as_str())
        .map(str::to_string)
        .ok_or_else(|| format!("no such device in {}", devices.body))
}

/// The member opens a note, then their workflow's model calls
/// `context_now`: it is given presence, the screen with the note's title,
/// the Now task and the Needs-you count.
fn in_a_run(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_in_turn(port, requests.clone(), stop.clone(), ANSWERS)?;
    let result = (|| {
        let ws = env.workspace()?;
        env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
        no_night(&ws)?;
        let page = ws.create("/pages", json!({ "title": "Garden plan" }))?;
        // Overdue, so it is Now whatever the workspace's day.
        let task = ws.create(
            "/tasks",
            json!({ "title": "Water the beans", "due_on": "2020-01-01" }),
        )?;
        ws.get(&format!("/changes?active=1&screen=page&record=Page:{page}"))?
            .ok()?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let workflow = ws.create(
            "/workflows",
            json!({ "name": "Look around", "instructions": "See where I am." }),
        )?;
        ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
            .status(201)?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
            if runs.at("/0/status") != &json!("running") {
                runs.same("/0/status", json!("done"))?;
                break;
            }
            if std::time::Instant::now() > deadline {
                return Err("the run did not end".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let sent = requests.lock().map_err(|_| "poisoned")?;
        let second: Value = serde_json::from_str(&sent.get(1).ok_or("no second turn")?.body)
            .map_err(|e| e.to_string())?;
        let answer = second["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|m| m["role"] == json!("tool"))
            .and_then(|m| m["content"].as_str())
            .ok_or_else(|| format!("no tool answer in {second}"))?;
        let context: Value =
            serde_json::from_str(answer).map_err(|_| format!("the tool answered {answer}"))?;
        let want = [
            ("/presence/state", json!("active")),
            ("/screen/route", json!("page")),
            ("/screen/record/type", json!("Page")),
            ("/screen/record/id", json!(page)),
            ("/screen/record/title", json!("Garden plan")),
            ("/screen/record/sealed", json!(false)),
            ("/now/id", json!(task)),
            ("/now/title", json!("Water the beans")),
            ("/focus", Value::Null),
        ];
        for (pointer, value) in want {
            // The model is sent no null fields.
            if context.pointer(pointer).unwrap_or(&Value::Null) != &value {
                return Err(format!("{pointer}: wanted {value}, got {context}"));
            }
        }
        if !context["needs_you"].is_i64() {
            return Err(format!("needs_you is not a count: {context}"));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

const ANSWERS: &[&str] = &[
    r#"{"choices":[{"index":0,"finish_reason":"tool_calls","message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_ctx","type":"function","function":{"name":"context_now","arguments":"{}"}}]}}]}"#,
    r#"{"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"You are in your garden plan."}}]}"#,
];

/// A token with `read:workspace` neither lists nor calls `context_now`
/// until the member turns on Share context for it in the signed-in app; no
/// token can turn it on. Then it reads only the families its
/// scopes reach: no note title, no focus, no Needs-you count.
fn needs_share_context(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    no_night(&ws)?;
    let page = ws.create("/pages", json!({ "title": "Salary review" }))?;
    ws.get(&format!("/changes?active=1&screen=page&record=Page:{page}"))?
        .ok()?;
    let token = ws.scoped(&["read:workspace", "read:tasks"])?;
    if listed(&ws, &token)? {
        return Err("context_now is listed before Share context is on".into());
    }
    let refused = call(&ws, &token)?;
    refused.same("/result/isError", json!(true))?;
    let text = refused.at("/result/content/0/text").as_str().unwrap_or("");
    if !text.contains("does not share context") {
        return Err(format!("refused with {text:?}"));
    }
    let id = device(&ws, |d| {
        d["scopes"] == json!(["read:workspace", "read:tasks"])
    })?;
    let account = ws.account();
    let path = format!("/settings/devices/{id}");
    env.call(
        "PATCH",
        &path,
        Some(&token),
        Some(&account),
        Body::Json(&json!({ "share_context": true })),
    )?
    .status(403)?;
    // Nor can a full token made in Settings, which could make a child token
    // and share through it.
    let full = ws.post("/settings/devices", json!({ "name": "Laptop CLI" }))?;
    full.status(201)?;
    let full = full.body["token"].as_str().ok_or("no full token")?;
    env.call(
        "PATCH",
        &path,
        Some(full),
        Some(&account),
        Body::Json(&json!({ "share_context": true })),
    )?
    .status(403)?;
    ws.patch(&path, json!({ "share_context": "yes" }))?
        .status(400)?;
    ws.patch(&path, json!({ "share_context": true }))?
        .status(204)?;
    let shown = ws.get("/settings/devices")?;
    let row = shown
        .body
        .as_array()
        .into_iter()
        .flatten()
        .find(|d| d["id"] == json!(id))
        .cloned()
        .unwrap_or_default();
    if row["share_context"] != json!(true) {
        return Err(format!("the device reads {row}"));
    }
    if !listed(&ws, &token)? {
        return Err("context_now is not listed once Share context is on".into());
    }
    let answered = call(&ws, &token)?;
    answered.same("/result/isError", json!(false))?;
    answered.same("/result/structuredContent/presence/state", json!("active"))?;
    answered.same("/result/structuredContent/screen/record/title", Value::Null)?;
    answered.same("/result/structuredContent/focus", Value::Null)?;
    answered.same("/result/structuredContent/needs_you", Value::Null)?;
    // A report the server refuses clears the screen rather than keep the
    // note from before; an unsynced note's id keeps only the route.
    ws.get("/changes?active=1&screen=tag/salary%20review")?
        .ok()?;
    call(&ws, &token)?.same("/result/structuredContent/screen", Value::Null)?;
    ws.get("/changes?active=1&screen=page&record=Page:local-1")?
        .ok()?;
    let unsynced = call(&ws, &token)?;
    unsynced.same("/result/structuredContent/screen/route", json!("page"))?;
    unsynced.same("/result/structuredContent/screen/record", Value::Null)?;
    ws.patch(&path, json!({ "share_context": false }))?
        .status(204)?;
    call(&ws, &token)?.same("/result/isError", json!(true))
}

/// On an end-to-end encrypted note, a client without its key gets the
/// note's id and `sealed`, never its title.
fn sealed_note(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    no_night(&ws)?;
    super::keys::encrypt_pages(env, &ws)?;
    let page = Uuid::new_v4().to_string();
    ws.post(
        "/pages",
        json!({ "id": page, "ciphertext": super::keys::blob()?, "key_version": 1 }),
    )?
    .status(201)?;
    ws.get(&format!("/changes?active=1&screen=page&record=Page:{page}"))?
        .ok()?;
    let token = ws.scoped(&["read:workspace", "read:notes"])?;
    let id = device(&ws, |d| {
        d["scopes"] == json!(["read:workspace", "read:notes"])
    })?;
    ws.patch(
        &format!("/settings/devices/{id}"),
        json!({ "share_context": true }),
    )?
    .status(204)?;
    let answered = call(&ws, &token)?;
    answered.same("/result/isError", json!(false))?;
    answered.same(
        "/result/structuredContent/screen/record",
        json!({ "type": "Page", "id": page, "title": null, "sealed": true }),
    )
}
