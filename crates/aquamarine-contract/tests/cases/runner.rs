//! A self-hosted runner: a session of kind `runner` made in
//! `/settings/runners`, approved like a device, that reaches only what a
//! device workflow run needs. Its loop is the shared one in
//! `aquamarine_core::agent`, driven here against a stand-in provider.
use std::future::Future;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};

use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use aquamarine_core::agent::{self, Device, Stop, Turn};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, keys};

pub const CASES: &[Case] = &[
    case("runner/refused-outside-its-routes", refused_outside),
    case("runner/runs-a-device-workflow", runs_a_device_workflow),
];

/// Kim's workspace, where her desktop made a runner and approved it.
struct Setup<'e> {
    ws: Workspace<'e>,
    runner: keys::Device,
}

fn as_token(
    ws: &Workspace,
    token: &str,
    method: &str,
    path: &str,
    body: Value,
) -> Result<Resp, String> {
    let body = if body.is_null() {
        Body::None
    } else {
        Body::Json(&body)
    };
    ws.env
        .call(method, path, Some(token), Some(&ws.account()), body)
}

fn setup(env: &Env) -> Result<Setup<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let desktop = keys::device(env, &ws, ws.token.clone())?;
    let (made, kim) = keys::create_key(env, &ws, &desktop)?;
    made.status(201)?;
    let created = ws.post("/settings/runners", json!({ "name": "Home server" }))?;
    created.status(201)?;
    created.same("/runner/name", json!("Home server"))?;
    created.same("/runner/approved", json!(false))?;
    let token = created
        .at("/token")
        .as_str()
        .ok_or("no token in the answer")?
        .to_string();
    let runner = keys::device(env, &ws, token)?;
    // A runner gets the decrypting half only.
    ws.post(
        "/identity_key/grants",
        json!({ "grants": [keys::grant(&kim, &runner, true)?] }),
    )?
    .refused(
        422,
        "A runner gets only the decrypting half of the account key",
    )?;
    ws.post(
        "/identity_key/grants",
        json!({ "grants": [keys::grant(&kim, &runner, false)?] }),
    )?
    .status(201)?;
    ws.get("/settings/runners")?
        .same("/0/approved", json!(true))?;
    Ok(Setup { ws, runner })
}

/// A runner reads its grant and the notes, and nothing that changes
/// settings, makes tokens, approves devices or starts a server run.
fn refused_outside(env: &Env) -> Outcome {
    let Setup { ws, runner } = setup(env)?;
    let call =
        |method: &str, path: &str, body: Value| as_token(&ws, &runner.token, method, path, body);
    let grant = call("GET", "/identity_key", Value::Null)?;
    grant.status(200)?;
    if grant.at("/grant/wrapped_signing_key") != &Value::Null {
        return Err("the runner was given the signing half".into());
    }
    call("GET", "/collection_keys", Value::Null)?.status(200)?;
    call("GET", "/pages", Value::Null)?.status(200)?;
    call("GET", "/workflows/due", Value::Null)?.status(200)?;

    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": "Tidy up.", "runs_on": "device" }),
    )?;
    let refusals = [
        ("GET", "/workflows".to_string(), "workflows"),
        ("POST", "/workflows".to_string(), "workflows"),
        ("PATCH", format!("/workflows/{workflow}"), "workflows"),
        ("GET", "/tasks".to_string(), "tasks"),
        ("GET", "/pages/daily".to_string(), "pages"),
        ("POST", "/pages".to_string(), "pages"),
        ("GET", "/ai/providers".to_string(), "ai/providers"),
        ("GET", "/ai/runs".to_string(), "ai/runs"),
        ("POST", "/identity_key/grants".to_string(), "identity_keys"),
        ("PUT", "/identity_key/rotate".to_string(), "identity_keys"),
        ("POST", "/collection_keys".to_string(), "collection_keys"),
        ("GET", "/settings/devices".to_string(), "settings/devices"),
        ("POST", "/settings/devices".to_string(), "settings/devices"),
        ("POST", "/settings/runners".to_string(), "settings/runners"),
        ("DELETE", "/session".to_string(), "sessions"),
    ];
    for (method, path, controller) in refusals {
        call(method, &path, json!({}))?
            .refused(403, &format!("a runner cannot use {controller}"))
            .map_err(|e| format!("{method} {path}: {e}"))?;
    }
    // Unclaimed, or without its own loop, a run would be the server's.
    call(
        "POST",
        &format!("/workflows/{workflow}/run"),
        json!({ "loop": "device" }),
    )?
    .refused(
        403,
        "a runner runs only a device workflow it claimed, with loop: device",
    )?;
    let mcp = env.call_out(
        "POST",
        "/mcp",
        &[
            ("Authorization", &format!("Bearer {}", runner.token)),
            ("Content-Type", "application/json"),
            ("Accept", "application/json, text/event-stream"),
        ],
        Some(br#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#),
    )?;
    mcp.refused(403, "a runner cannot use mcp")
}

/// Answers a future that never waits, as the transport below never does.
fn now<T>(future: impl Future<Output = T>) -> T {
    let mut future = pin!(future);
    match future
        .as_mut()
        .poll(&mut Context::from_waker(Waker::noop()))
    {
        Poll::Ready(out) => out,
        Poll::Pending => panic!("the transport waited"),
    }
}

/// The runner's provider and tool endpoint, as plain blocking calls.
struct Transport<'a> {
    ws: &'a Workspace<'a>,
    token: &'a str,
    run: &'a str,
    base_url: String,
}

impl Device for Transport<'_> {
    async fn turn(&mut self, body: &Value) -> Result<Turn, Stop> {
        let agent = ureq::Agent::new_with_defaults();
        let mut answer = agent
            .post(format!("{}/chat/completions", self.base_url))
            .header("Content-Type", "application/json")
            .send(&serde_json::to_vec(body).unwrap_or_default()[..])
            .map_err(|_| Stop::provider("Could not reach the stand-in."))?;
        let text = answer
            .body_mut()
            .read_to_string()
            .map_err(|_| Stop::provider("unreadable"))?;
        let answer: Value =
            serde_json::from_str(&text).map_err(|_| Stop::provider("unreadable"))?;
        agent::openai_turn("Local", &answer).map_err(Stop::provider)
    }

    async fn tool_calls(&mut self, calls: Vec<Value>) -> Result<Vec<Value>, Stop> {
        let resp = as_token(
            self.ws,
            self.token,
            "POST",
            &format!("/ai/runs/{}/tool_calls", self.run),
            json!({ "calls": calls }),
        )
        .map_err(Stop::Server)?;
        resp.status(200).map_err(Stop::Server)?;
        Ok(resp.at("/results").as_array().cloned().unwrap_or_default())
    }
}

const PORT: u16 = 3974;
const TURNS: &[&str] = &[
    r#"{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[{"id":"c1","type":"function","function":{"name":"tasks_create","arguments":"{\"title\":\"MARK-RUNNER\"}"}}]},"finish_reason":"tool_calls"}]}"#,
    r#"{"choices":[{"message":{"role":"assistant","content":"Tidied on the runner."},"finish_reason":"stop"}]}"#,
];

/// A due device workflow, claimed and run by the runner through the shared
/// loop: the provider key goes to the runner, each tool call goes through
/// the run-bound endpoint, and the run says it ran on a runner.
fn runs_a_device_workflow(env: &Env) -> Outcome {
    let Setup { ws, runner } = setup(env)?;
    let base_url = format!("http://127.0.0.1:{PORT}/v1");
    let provider = ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": base_url, "model": "llama3" }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": "Tidy up.", "runs_on": "device", "saves": true }),
    )?;
    ws.patch(
        &format!("/workflows/{workflow}"),
        json!({ "trigger": "interval", "every_hours": 1 }),
    )?
    .ok()?;
    env.exec(
        sqlx::query(
            "UPDATE workflows SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
             WHERE id = $1",
        )
        .bind(Uuid::parse_str(&workflow).map_err(|e| e.to_string())?),
    )?;
    let call =
        |method: &str, path: &str, body: Value| as_token(&ws, &runner.token, method, path, body);
    call(
        "PUT",
        "/session/capabilities",
        json!({ "runs_workflows": true, "background": true, "platform": "desktop" }),
    )?
    .refused(422, "a runner's platform is runner")?;
    call(
        "PUT",
        "/session/capabilities",
        json!({ "runs_workflows": true, "background": true, "platform": "runner" }),
    )?
    .status(204)?;
    call("GET", "/workflows/due", Value::Null)?.same("/0/id", json!(workflow))?;
    call("POST", &format!("/workflows/{workflow}/claim"), json!({}))?.status(200)?;
    let offer = call(
        "POST",
        &format!("/workflows/{workflow}/run"),
        json!({ "loop": "device", "memory_notes": [], "through": null, "more": false }),
    )?;
    offer.status(201)?;
    offer.same("/alone", json!(true))?;
    offer.same("/time_zone", json!("UTC"))?;
    let run = offer.at("/run_id").as_str().ok_or("no run_id")?.to_string();
    let key = call("GET", &format!("/ai/providers/{provider}/key"), Value::Null)?;
    key.same("/base_url", json!(base_url))?;

    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let listener = super::ai::listen_in_turn(PORT, requests.clone(), stop.clone(), TURNS)?;
    let mut transport = Transport {
        ws: &ws,
        token: &runner.token,
        run: &run,
        base_url,
    };
    let tools: Vec<Value> = offer.at("/tools").as_array().cloned().unwrap_or_default();
    let end = now(agent::drive(
        &mut transport,
        "openai",
        "llama3",
        offer.at("/system_prompt").as_str().unwrap_or_default(),
        &tools,
        "Tidy up.".into(),
    ));
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    let end = end.ok_or("the run ended on the server")?;
    if end.failed || end.reply.as_deref() != Some("Tidied on the runner.") {
        return Err(format!("the loop ended with {end:?}"));
    }
    if requests.lock().map(|r| r.len()).unwrap_or_default() != 2 {
        return Err("the stand-in was not asked twice".into());
    }
    let done = call("POST", &format!("/ai/runs/{run}/finish"), end.json())?;
    done.same("/status", json!("done"))?;
    done.same("/reply", json!("Tidied on the runner."))?;
    let titles: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM tasks WHERE account_id = $1 AND title = 'MARK-RUNNER'",
        )
        .bind(ws.account_id),
    )?;
    if titles != 1 {
        return Err(format!("the tool call made {titles} tasks"));
    }
    let listed = ws.get(&format!("/workflows/{workflow}/runs"))?;
    listed.same("/0/ran_on/platform", json!("runner"))?;
    listed.same("/0/ran_on/device_name", json!("Home server"))?;

    // A run another session started is not the runner's to drive.
    let other = ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "loop": "device" }),
    )?;
    other.status(201)?;
    let other = other.at("/run_id").as_str().unwrap_or_default().to_string();
    call(
        "POST",
        &format!("/ai/runs/{other}/tool_calls"),
        json!({ "calls": [{ "id": "x", "name": "tasks_list" }] }),
    )?
    .refused(404, "not found")?;

    // Signed out from Settings, it reaches nothing.
    let id = runner.id.to_string();
    ws.delete(&format!("/settings/runners/{id}"))?.status(204)?;
    call("GET", "/workflows/due", Value::Null)?.status(401)
}
