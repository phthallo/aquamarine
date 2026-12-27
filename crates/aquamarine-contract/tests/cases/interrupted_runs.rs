//! What becomes of a workflow run whose server stopped while it ran. Each
//! case starts servers of its own beside the one under test, on the same
//! database, and stops or kills them. The server is the one in the contract
//! test's own target directory, or `CONTRACT_SERVER_BIN`.
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::{
    enabled, finished, free_port, listen_raw, listen_with, notified, read_request, workflows_job,
};
use super::runner::{Process, wait_for};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("ai/workflows-server-stopped", server_stopped),
    case("ai/workflows-server-crashed", server_crashed),
    case("ai/workflows-job-gone", job_gone),
    case("ai/workflows-job-failed-by-itself", job_failed_by_itself),
    case("ai/workflows-failed-after-acting", failed_after_acting),
    case("ai/workflows-retry-job-failed", retry_job_failed),
    case("ai/workflows-older-server-stopped", older_server_stopped),
    case("ai/workflows-late-plan", late_plan),
    case("ai/workflows-late-change", late_change),
    case("ai/workflows-stop-not-saved", stop_not_saved),
    case("goal-keeper/server-stopped", goal_check_stopped),
];

const SERVER_ERROR: &str = "The run stopped because of a server error.";

/// A model, and an MCP server, that answers what `answer` gives and leaves
/// every other request without an answer until it is dropped.
struct Holding {
    port: u16,
    held: Arc<Mutex<Vec<(TcpStream, String)>>>,
    stop: Arc<AtomicBool>,
}

impl Holding {
    fn new(answer: impl Fn(&str) -> Option<String> + Send + 'static) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let held = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let (holds, stopped) = (held.clone(), stop.clone());
        std::thread::spawn(move || {
            while !stopped.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                };
                let Some(request) = read_request(&mut stream) else {
                    continue;
                };
                match answer(&request.body) {
                    Some(json) => respond(&mut stream, &json),
                    None => holds.lock().unwrap().push((stream, request.body)),
                }
            }
        });
        Ok(Self { port, held, stop })
    }

    /// Waits until `count` requests that hold `text` are left unanswered.
    fn holds(&self, text: &str, count: usize) -> Outcome {
        wait_for(&format!("{count} requests with {text:?}"), || {
            let held = self.held.lock().unwrap();
            let found = held.iter().filter(|(_, body)| body.contains(text)).count();
            Ok((found == count).then_some(()))
        })
    }

    /// Answers the requests left unanswered that hold `text`.
    fn release(&self, text: &str, json: &str) {
        let mut held = self.held.lock().unwrap();
        for (mut stream, _) in held.extract_if(.., |(_, body)| body.contains(text)) {
            respond(&mut stream, json);
        }
    }
}

fn respond(stream: &mut TcpStream, json: &str) {
    use std::io::Write;

    let _ = stream.write_all(answer("200 OK", json).as_bytes());
}

fn answer(status: &str, json: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
        json.len()
    )
}

impl Drop for Holding {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.held.lock().unwrap().clear();
    }
}

fn provider(ws: &Workspace, port: u16) -> Outcome {
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
    )?;
    Ok(())
}

/// Three chat runs whose model never answers, one for each worker thread of
/// the server under test, so that another server takes the next jobs.
struct Busy<'e> {
    ws: Workspace<'e>,
    runs: Vec<String>,
    model: Holding,
}

impl<'e> Busy<'e> {
    fn new(env: &'e Env) -> Result<Self, String> {
        let model = Holding::new(|_| None)?;
        let ws = enabled(env)?;
        provider(&ws, model.port)?;
        let mut busy = Self {
            ws,
            runs: Vec::new(),
            model,
        };
        for _ in 0..3 {
            let run = busy.ws.create("/ai/runs", json!({ "prompt": "Wait." }))?;
            busy.runs.push(run);
        }
        busy.model.holds("Wait.", 3)?;
        Ok(busy)
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        for run in &self.runs {
            let _ = self.ws.post(&format!("/ai/runs/{run}/cancel"), json!({}));
        }
    }
}

/// Another server on the suite's database, once it answers.
fn another_server() -> Result<Process, String> {
    let bin = match std::env::var("CONTRACT_SERVER_BIN") {
        Ok(bin) => PathBuf::from(bin),
        Err(_) => std::env::current_exe()
            .map_err(|e| e.to_string())?
            .parent()
            .and_then(|deps| deps.parent())
            .map(|dir| dir.join("aquamarine-server"))
            .ok_or("no target directory")?,
    };
    let bind = format!("127.0.0.1:{}", free_port()?);
    let server = Process(
        Command::new(&bin)
            .env("AQUAMARINE_BIND", &bind)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("cannot start {}: {e}", bin.display()))?,
    );
    wait_for("the other server", || {
        Ok(TcpStream::connect(&bind).is_ok().then_some(()))
    })?;
    Ok(server)
}

/// Asks the server to stop, as a deploy does. Its process stays until the
/// model answers, so the case kills it.
fn terminate(server: &Process) -> Outcome {
    let sent = Command::new("kill")
        .args(["-TERM", &server.0.id().to_string()])
        .status()
        .map_err(|e| e.to_string())?;
    sent.success().then_some(()).ok_or("kill failed".into())
}

/// Stops a server whose runs have nothing left to wait for, and waits until
/// it has ended.
fn ends(mut server: Process) -> Outcome {
    terminate(&server)?;
    wait_for("the server to end", || {
        let ended = server.0.try_wait().map_err(|e| e.to_string())?;
        Ok(ended.map(|_| ()))
    })
}

fn start(ws: &Workspace, workflow: &str) -> Result<String, String> {
    let started = ws.post(&format!("/workflows/{workflow}/run"), json!({}))?;
    started.status(201)?;
    let run = started.at("/run_id").as_str().ok_or("no run_id")?;
    Ok(run.to_string())
}

fn uuid(id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(id).map_err(|e| e.to_string())
}

/// As if the five minutes after which a worker counts as dead had passed.
fn age_beats(env: &Env, runs: &[&str]) -> Outcome {
    for run in runs {
        let aged = env.exec(
            sqlx::query(
                "UPDATE queue_jobs SET claimed_at = claimed_at - interval '6 minutes', \
                 heartbeat_at = heartbeat_at - interval '6 minutes' \
                 WHERE args ->> 'run_id' = $1 AND claimed_at IS NOT NULL",
            )
            .bind(run.to_string()),
        )?;
        if aged != 1 {
            return Err(format!("{aged} jobs of run {run} were taken"));
        }
    }
    Ok(())
}

/// What the member is shown of the failed `run` of `workflow`: it waits for
/// its one retry, 5 minutes on, and nothing counts or tells of it; or it
/// `counts` as a failure and has no retry.
fn shows(ws: &Workspace, workflow: &str, run: &str, error: &str, counts: bool) -> Outcome {
    let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
    runs.same("/0/id", json!(run))?;
    runs.same("/0/status", json!("failed"))?;
    runs.same("/0/error", json!(error))?;
    let queued: i64 = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM queue_jobs WHERE kind = 'WorkflowRetryJob' \
             AND args ->> 'run_id' = $1 AND run_at > now() AT TIME ZONE 'UTC' + interval '4 minutes'",
        )
        .bind(run.to_string()),
    )?;
    let told = notified(ws, &ws.token, "workflow_failed")?
        .iter()
        .filter(|n| n["path"].as_str().is_some_and(|path| path.contains(run)))
        .count();
    let listed = ws.get("/workflows")?;
    let failures = listed
        .body
        .as_array()
        .into_iter()
        .flatten()
        .find(|w| w["id"] == json!(workflow))
        .map(|w| w["failures"].clone());
    let got = json!([runs.at("/0/retrying"), queued, told, failures]);
    let wanted = match counts {
        true => json!([false, 0, 1, 1]),
        false => json!([true, 1, 0, 0]),
    };
    if got != wanted {
        return Err(format!(
            "[retrying, retries queued, notices, failures] is {got}, not {wanted}"
        ));
    }
    Ok(())
}

/// Asks for the change once, and holds everything else.
fn proposes(body: &str) -> Option<String> {
    (body.contains("Add the milk.") && !body.contains("call_add")).then(|| {
        turn(json!([{ "id": "call_add", "type": "function", "function": {
            "name": "tasks_create", "arguments": "{\"title\":\"Buy milk\"}" } }]))
    })
}

const DONE: &str = r#"{"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"All done."}}]}"#;

fn turn(calls: Value) -> String {
    json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls",
        "message": { "role": "assistant", "content": null, "tool_calls": calls } }] })
    .to_string()
}

fn call(id: &str, name: &str, arguments: Value) -> String {
    turn(json!([{ "id": id, "type": "function",
        "function": { "name": name, "arguments": arguments.to_string() } }]))
}

const TOOLS: &str = r#"{"jsonrpc":"2.0","id":"1","result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"contract","version":"1"},"tools":[{"name":"post","description":"Post a message","inputSchema":{"type":"object"}}]}}"#;

const POSTED: &str =
    r#"{"jsonrpc":"2.0","id":"1","result":{"content":[{"type":"text","text":"Posted."}]}}"#;

/// Connects the service on `port`, whose tool `post` may be called without
/// asking: the service, and the tool's name.
fn connect(ws: &Workspace, port: u16) -> Result<(String, String), String> {
    let mcp = ws.create(
        "/ai/servers",
        json!({ "name": "Local tools", "url": format!("http://127.0.0.1:{port}/mcp"), "auth_kind": "header", "header_name": "X-Key", "header_value": "contract-key" }),
    )?;
    ws.post(&format!("/ai/servers/{mcp}/refresh"), json!({}))?
        .same("/status", json!("ready"))?;
    ws.patch(
        &format!("/ai/servers/{mcp}"),
        json!({ "allowed_tools": ["post"] }),
    )?
    .ok()?;
    let tool = format!("local_tools_{}__post", &mcp[..4]);
    Ok((mcp, tool))
}

/// Looks for the tool that posts, before it is called.
fn finds(body: &str) -> Option<String> {
    (body.contains("Post the news.") && !body.contains("call_find")).then(|| {
        call(
            "call_find",
            "find_tools",
            json!({ "query": "post a message" }),
        )
    })
}

/// A run cut off by a graceful stop is retried once, and counts only when
/// its retry is cut off too: there is no third run. One that proposed a
/// change counts at once, and one the member stopped stays stopped. A run
/// failed while its server still runs it calls no service after that.
fn server_stopped(env: &Env) -> Outcome {
    let service = Holding::new(|body| (!body.contains("tools/call")).then(|| TOOLS.into()))?;
    let ws = enabled(env)?;
    let (mcp, tool) = connect(&ws, service.port)?;
    let model = Holding::new(move |body| {
        let post = |id: &str| json!({ "id": id, "type": "function", "function": { "name": tool, "arguments": "{}" } });
        let posts = || {
            turn(json!([
                post("call_post"),
                post("call_again"),
                post("call_last")
            ]))
        };
        proposes(body)
            .or_else(|| finds(body))
            .or_else(|| body.contains("call_find").then(posts))
    })?;
    provider(&ws, model.port)?;
    let make = |name: &str, instructions: &str| {
        ws.create(
            "/workflows",
            json!({ "name": name, "instructions": instructions }),
        )
    };
    let news = make("News", "Sum up the news.")?;
    let milk = make("Milk", "Add the milk.")?;
    let stopped = make("Stopped", "Sort the notes.")?;
    let post = ws.create(
        "/workflows",
        json!({ "name": "Post", "instructions": "Post the news.", "remote_server_ids": [mcp],
            "send_rules": { "after_outside": "allow" } }),
    )?;
    let _busy = Busy::new(env)?;

    let server = another_server()?;
    let news_run = start(&ws, &news)?;
    let milk_run = start(&ws, &milk)?;
    let stopped_run = start(&ws, &stopped)?;
    model.holds("Sum up the news.", 1)?;
    model.holds("call_add", 1)?;
    model.holds("Sort the notes.", 1)?;
    ws.post(&format!("/ai/runs/{stopped_run}/cancel"), json!({}))?
        .same("/status", json!("cancelled"))?;
    terminate(&server)?;
    finished(&ws, &news_run)?;
    finished(&ws, &milk_run)?;
    shows(&ws, &news, &news_run, SERVER_ERROR, false)?;
    shows(&ws, &milk, &milk_run, SERVER_ERROR, true)?;
    let runs = ws.get(&format!("/workflows/{stopped}/runs"))?;
    runs.same("/0/status", json!("cancelled"))?;
    runs.same("/0/retrying", json!(false))?;
    drop(server);

    let server = another_server()?;
    let post_run = start(&ws, &post)?;
    service.holds("tools/call", 1)?;
    service.release("tools/call", POSTED);
    service.holds("tools/call", 1)?;
    // Another server fails the run as it is about to make its last call. Not
    // its second: the first answer marks the run as one that read outside
    // text, and that write would wait here instead.
    let mut held = env.begin()?;
    env.exec_in(
        &mut held,
        sqlx::query("UPDATE ai_runs SET status = 'failed' WHERE id = $1").bind(uuid(&post_run)?),
    )?;
    service.release("tools/call", POSTED);
    env.wait_for_lock_of(&mut held)?;
    env.commit(held)?;
    run_job(env, "WorkflowRetryJob", json!({ "run_id": news_run }))?;
    let runs = ws.get(&format!("/workflows/{news}/runs"))?;
    runs.same("/0/retry_of", json!(news_run))?;
    let retry = runs.at("/0/id").as_str().ok_or("no retry")?.to_string();
    model.holds("Sum up the news.", 2)?;
    terminate(&server)?;
    finished(&ws, &retry)?;
    shows(&ws, &news, &retry, SERVER_ERROR, true)?;
    ws.get(&format!("/workflows/{news}/runs"))?
        .same("/2", Value::Null)?;
    // The stop gave the run 10 seconds to go on.
    service.holds("tools/call", 0)
}

/// A Goal keeper check that a stop cut off counts as a failed check, and its
/// one retry as a good one: it makes the suggestion, once, and the goal isn't
/// looked at again until it changes.
fn goal_check_stopped(env: &Env) -> Outcome {
    let model = Holding::new(|body| body.contains("call_step").then(|| DONE.to_string()))?;
    let ws = enabled(env)?;
    super::extensions::install(&ws, "goals")?;
    let kim = super::goal_keeper::Member::of(ws, model.port)?;
    let (goal, _) = kim.goal("Grow vegetables")?;
    kim.switch(&goal, true)?;
    let busy = Busy::new(env)?;
    let server = another_server()?;
    let run = start(&kim.ws, &kim.workflow)?;
    model.holds("Grow vegetables", 1)?;
    terminate(&server)?;
    finished(&kim.ws, &run)?;
    shows(&kim.ws, &kim.workflow, &run, SERVER_ERROR, false)?;
    kim.state(&goal)?.same("/failed", json!(true))?;
    drop(server);
    drop(busy);

    run_job(env, "WorkflowRetryJob", json!({ "run_id": run }))?;
    let runs = kim.ws.get(&format!("/workflows/{}/runs", kim.workflow))?;
    runs.same("/0/retry_of", json!(run))?;
    let retry = runs.at("/0/id").as_str().ok_or("no retry")?.to_string();
    model.holds("Grow vegetables", 2)?;
    let step = json!({ "goal_id": goal, "title": "Buy soil", "why": "It comes first" });
    model.release("Grow vegetables", &call("call_step", "tasks_create", step));
    finished(&kim.ws, &retry)?.same("/status", json!("done"))?;
    kim.state(&goal)?.same("/failed", json!(false))?;
    // Neither again by the queue nor by the next daily check.
    run_job(env, "WorkflowRetryJob", json!({ "run_id": run }))?;
    kim.morning(2)?;
    let waiting = kim.waiting()?;
    if waiting.len() != 1 {
        return Err(format!("these wait: {waiting:?}"));
    }
    Ok(())
}

/// A run whose server died is retried once another server finds its worker
/// silent, unless the run had called another service's tool that may change
/// something there. A chat isn't. The retry survives a server that dies as
/// it starts the retry.
fn server_crashed(env: &Env) -> Outcome {
    let service = Holding::new(|body| (!body.contains("tools/call")).then(|| TOOLS.into()))?;
    let ws = enabled(env)?;
    let (mcp, tool) = connect(&ws, service.port)?;
    let model = Holding::new(move |body| {
        let post = || call("call_post", &tool, json!({}));
        finds(body).or_else(|| body.contains("call_find").then(post))
    })?;
    provider(&ws, model.port)?;
    let news = ws.create(
        "/workflows",
        json!({ "name": "News", "instructions": "Sum up the news." }),
    )?;
    let post = ws.create(
        "/workflows",
        json!({ "name": "Post", "instructions": "Post the news.", "remote_server_ids": [mcp] }),
    )?;
    let _busy = Busy::new(env)?;

    let server = another_server()?;
    let news_run = start(&ws, &news)?;
    let post_run = start(&ws, &post)?;
    let chat = ws.create("/ai/runs", json!({ "prompt": "What is on?" }))?;
    model.holds("Sum up the news.", 1)?;
    model.holds("What is on?", 1)?;
    service.holds("tools/call", 1)?;
    drop(server);
    age_beats(env, &[&news_run, &post_run, &chat])?;
    let server = another_server()?;
    for run in [&news_run, &post_run, &chat] {
        finished(&ws, run)?.same("/error", json!(SERVER_ERROR))?;
    }
    shows(&ws, &news, &news_run, SERVER_ERROR, false)?;
    shows(&ws, &post, &post_run, SERVER_ERROR, true)?;
    let retries: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM queue_jobs WHERE kind = 'WorkflowRetryJob' \
             AND args ->> 'run_id' = $1",
        )
        .bind(chat),
    )?;
    if retries != 0 {
        return Err("a chat is retried".into());
    }

    // Its retry comes due, and the server that takes it dies before it can
    // start the new run.
    let mut held = env.begin()?;
    env.exec_in(
        &mut held,
        sqlx::query("SELECT 1 FROM ai_runs WHERE id = $1 FOR UPDATE").bind(uuid(&news_run)?),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
             WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
        )
        .bind(news_run.clone()),
    )?;
    env.wait_for_lock_of(&mut held)?;
    drop(server);
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET heartbeat_at = heartbeat_at - interval '6 minutes' \
             WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
        )
        .bind(news_run.clone()),
    )?;
    env.commit(held)?;
    let _server = another_server()?;
    model.holds("Sum up the news.", 2)?;
    let runs = ws.get(&format!("/workflows/{news}/runs"))?;
    runs.same("/0/retry_of", json!(news_run))?;
    runs.same("/1/retrying", json!(false))?;
    runs.same("/2", Value::Null)
}

/// A server that dies between giving up a run's job and failing the run
/// leaves the run without a job. The run is failed later, and retried when
/// the job was given up because the server stopped, by that server or by
/// another one that found its worker silent, not when the job ran over its
/// time limit.
fn job_gone(env: &Env) -> Outcome {
    let model = Holding::new(|_| None)?;
    let ws = enabled(env)?;
    provider(&ws, model.port)?;
    let make = |name: &str, instructions: &str| {
        ws.create(
            "/workflows",
            json!({ "name": name, "instructions": instructions }),
        )
    };
    let news = make("News", "Sum up the news.")?;
    let long = make("Long", "Read every note.")?;
    let killed = make("Killed", "List the birthdays.")?;
    let busy = Busy::new(env)?;
    let server = another_server()?;
    let news_run = start(&ws, &news)?;
    let long_run = start(&ws, &long)?;
    model.holds("Sum up the news.", 1)?;
    model.holds("Read every note.", 1)?;
    // What the queue saves of a job that ran for 15 minutes, before it fails
    // the run.
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
             failed_at = now() AT TIME ZONE 'UTC', \
             last_error = 'the job ran longer than 900 seconds' WHERE args ->> 'run_id' = $1",
        )
        .bind(long_run.clone()),
    )?;
    let mut held = env.begin()?;
    env.exec_in(
        &mut held,
        sqlx::query("SELECT 1 FROM ai_runs WHERE id = $1 FOR UPDATE").bind(uuid(&news_run)?),
    )?;
    terminate(&server)?;
    given_up(env, &news_run)?;
    env.wait_for_lock_of(&mut held)?;
    drop(server);
    env.commit(held)?;

    let server = another_server()?;
    let killed_run = start(&ws, &killed)?;
    model.holds("List the birthdays.", 1)?;
    let mut held = env.begin()?;
    env.exec_in(
        &mut held,
        sqlx::query("SELECT 1 FROM ai_runs WHERE id = $1 FOR UPDATE").bind(uuid(&killed_run)?),
    )?;
    drop(server);
    age_beats(env, &[&killed_run])?;
    let server = another_server()?;
    given_up(env, &killed_run)?;
    env.wait_for_lock_of(&mut held)?;
    drop(server);
    env.commit(held)?;
    drop(busy);
    for run in [&news_run, &long_run] {
        ws.get(&format!("/ai/runs/{run}"))?
            .same("/status", json!("running"))?;
    }
    for run in [&news_run, &long_run, &killed_run] {
        env.exec(
            sqlx::query(
                "UPDATE ai_runs SET created_at = created_at - interval '16 minutes' WHERE id = $1",
            )
            .bind(uuid(run)?),
        )?;
    }
    workflows_job(env)?;
    let error = "The run stopped before it finished.";
    shows(&ws, &news, &news_run, error, false)?;
    shows(&ws, &long, &long_run, error, true)?;
    // The server under test fails it when its own sweep came first.
    let ended = finished(&ws, &killed_run)?;
    let error = ended.at("/error").as_str().unwrap_or_default();
    shows(&ws, &killed, &killed_run, error, false)
}

/// Waits until the queue gave the job of `run` up for good.
fn given_up(env: &Env, run: &str) -> Outcome {
    wait_for("the job to be given up", || {
        let given_up: bool = env.scalar(
            sqlx::query_scalar(
                "SELECT failed_at IS NOT NULL FROM queue_jobs WHERE args ->> 'run_id' = $1",
            )
            .bind(run.to_string()),
        )?;
        Ok(given_up.then_some(()))
    })
}

/// A trigger there is until this is dropped. It runs `contract_hook()`.
struct Hook<'a>(&'a Env);

impl<'a> Hook<'a> {
    fn new(env: &'a Env, body: &str, trigger: &str) -> Result<Self, String> {
        let function = format!(
            "CREATE OR REPLACE FUNCTION contract_hook() RETURNS trigger AS $$ BEGIN \
             {body}; RETURN NEW; END $$ LANGUAGE plpgsql"
        );
        env.exec(sqlx::query(&function))?;
        env.exec(sqlx::query(trigger))?;
        Ok(Self(env))
    }
}

impl Drop for Hook<'_> {
    fn drop(&mut self) {
        let _ = self
            .0
            .exec(sqlx::query("DROP FUNCTION contract_hook CASCADE"));
    }
}

/// What a [`Hook`] does so that a row can't be saved.
const REFUSE: &str = "RAISE EXCEPTION 'not saved'";

/// A run whose job failed while the server went on, here because the run's
/// end could not be saved, counts at once.
fn job_failed_by_itself(env: &Env) -> Outcome {
    let port = free_port()?;
    let stop = Arc::new(AtomicBool::new(false));
    let model = listen_with(port, Arc::default(), stop.clone(), |_, _| (503, "{}"))?;
    let result = (|| {
        let ws = enabled(env)?;
        provider(&ws, port)?;
        let news = ws.create(
            "/workflows",
            json!({ "name": "News", "instructions": "Sum up the news." }),
        )?;
        let _unsaved = Hook::new(
            env,
            REFUSE,
            "CREATE TRIGGER contract_hook BEFORE UPDATE ON ai_runs FOR EACH ROW \
             WHEN (NEW.status = 'failed' AND NEW.error LIKE '%503%') \
             EXECUTE FUNCTION contract_hook()",
        )?;
        let run = start(&ws, &news)?;
        finished(&ws, &run)?;
        shows(&ws, &news, &run, SERVER_ERROR, true)
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = model.join();
    result
}

/// A run whose model fails is not retried once it called a tool of another
/// service that may have changed something there, or kept a plan for its
/// session's next run.
fn failed_after_acting(env: &Env) -> Outcome {
    let posts = Arc::new(AtomicUsize::new(0));
    let counted = posts.clone();
    let service = Holding::new(move |body| {
        let posted = body.contains("tools/call");
        counted.fetch_add(usize::from(posted), Ordering::Relaxed);
        Some(if posted { POSTED } else { TOOLS }.into())
    })?;
    let ws = enabled(env)?;
    let (mcp, tool) = connect(&ws, service.port)?;
    let port = free_port()?;
    let stop = Arc::new(AtomicBool::new(false));
    let model = listen_raw(port, Arc::default(), stop.clone(), move |request, _| {
        let body = &request.body;
        if body.contains("call_post") || body.contains("call_plan") {
            answer("503 Unavailable", "{}")
        } else if let Some(turn) = finds(body) {
            answer("200 OK", &turn)
        } else if body.contains("call_find") {
            answer("200 OK", &call("call_post", &tool, json!({})))
        } else {
            let plan = json!({ "plan": "Read the rest." });
            answer("200 OK", &call("call_plan", "session_continue", plan))
        }
    })?;
    let result = (|| {
        provider(&ws, port)?;
        for (name, instructions) in [("Post", "Post the news."), ("Plan", "Plan the week.")] {
            let workflow = ws.create(
                "/workflows",
                json!({ "name": name, "instructions": instructions, "remote_server_ids": [mcp] }),
            )?;
            let run = start(&ws, &workflow)?;
            let ended = finished(&ws, &run)?;
            let error = ended.at("/error").as_str().unwrap_or_default();
            if !error.contains("503") {
                return Err(format!("{name} ended with {error:?}"));
            }
            shows(&ws, &workflow, &run, error, true).map_err(|e| format!("{name}: {e}"))?;
        }
        let plans: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM pages WHERE account_id = $1 AND body = 'Read the rest.'",
            )
            .bind(ws.account_id),
        )?;
        match (posts.load(Ordering::Relaxed), plans) {
            (1, 1) => Ok(()),
            (posts, plans) => Err(format!("{posts} posts and {plans} plans")),
        }
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = model.join();
    result
}

/// A retry job that meets a database error is tried again and starts one
/// run. A run whose retry job was given up for good, or stays taken because
/// the queue could not save how it ended, counts once and can be tried again
/// by the member. So does one with a change saved after it was marked.
fn retry_job_failed(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    // Nothing listens on port 9.
    provider(&ws, 9)?;
    let fails = |name: &str| -> Result<(String, String, String), String> {
        let workflow = ws.create(
            "/workflows",
            json!({ "name": name, "instructions": "Sum up the news." }),
        )?;
        let run = start(&ws, &workflow)?;
        let ended = finished(&ws, &run)?;
        let error = ended.at("/error").as_str().ok_or("no error")?.to_string();
        shows(&ws, &workflow, &run, &error, false)?;
        Ok((workflow, run, error))
    };
    // The retry comes due, with `left` attempts left.
    let due = |run: &str, left: i32| -> Outcome {
        env.exec(
            sqlx::query(
                "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC', \
                 attempts = max_attempts - $2, claimed_by = NULL, claimed_at = NULL, \
                 heartbeat_at = NULL WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
            )
            .bind(run.to_string())
            .bind(left),
        )?;
        Ok(())
    };
    let done = |run: &str| {
        wait_for("the retry job to end", || {
            let jobs: i64 = env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM queue_jobs WHERE kind = 'WorkflowRetryJob' \
                     AND args ->> 'run_id' = $1",
                )
                .bind(run.to_string()),
            )?;
            Ok((jobs == 0).then_some(()))
        })
    };
    let one_run = |workflow: &str| {
        ws.get(&format!("/workflows/{workflow}/runs"))?
            .same("/1", Value::Null)
    };

    let (news, news_run, _) = fails("News")?;
    let (lost, lost_run, lost_error) = fails("Lost")?;
    let unsaved = Hook::new(
        env,
        REFUSE,
        "CREATE TRIGGER contract_hook BEFORE INSERT ON ai_runs FOR EACH ROW \
         WHEN (NEW.context ? 'retry_of') EXECUTE FUNCTION contract_hook()",
    )?;
    due(&news_run, 2)?;
    wait_for("the retry job to fail once", || {
        let (failed, given_up): (bool, bool) = env.scalar(
            sqlx::query_scalar(
                "SELECT (last_error IS NOT NULL, failed_at IS NOT NULL) FROM queue_jobs \
                 WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
            )
            .bind(news_run.clone()),
        )?;
        match given_up {
            true => Err("one database error gave the retry up".into()),
            false => Ok(failed.then_some(())),
        }
    })?;
    due(&lost_run, 1)?;
    wait_for("the last attempt to fail", || {
        let given_up: bool = env.scalar(
            sqlx::query_scalar(
                "SELECT failed_at IS NOT NULL FROM queue_jobs WHERE kind = 'WorkflowRetryJob' \
                 AND args ->> 'run_id' = $1",
            )
            .bind(lost_run.clone()),
        )?;
        Ok(given_up.then_some(()))
    })?;
    drop(unsaved);
    due(&news_run, 1)?;
    done(&news_run)?;
    let runs = ws.get(&format!("/workflows/{news}/runs"))?;
    runs.same("/0/retry_of", json!(news_run))?;
    runs.same("/2", Value::Null)?;

    for _ in 0..2 {
        workflows_job(env)?;
        shows(&ws, &lost, &lost_run, &lost_error, true)?;
        one_run(&lost)?;
    }
    ws.post(
        &format!("/workflows/{lost}/run"),
        json!({ "retries": lost_run }),
    )?
    .status(201)?;

    let (stuck, stuck_run, stuck_error) = fails("Stuck")?;
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET attempts = 1, claimed_by = gen_random_uuid(), \
             run_at = now() AT TIME ZONE 'UTC' - interval '11 minutes', \
             claimed_at = now() AT TIME ZONE 'UTC' - interval '11 minutes', \
             heartbeat_at = now() AT TIME ZONE 'UTC' \
             WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
        )
        .bind(stuck_run.clone()),
    )?;
    workflows_job(env)?;
    shows(&ws, &stuck, &stuck_run, &stuck_error, true)?;
    // Its worker lets go of it after all.
    due(&stuck_run, 1)?;
    done(&stuck_run)?;
    shows(&ws, &stuck, &stuck_run, &stuck_error, true)?;
    one_run(&stuck)?;

    let (late, late_run, late_error) = fails("Late")?;
    env.exec(
        sqlx::query(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
             created_at, updated_at) VALUES ($1, $2, $3, 'tasks_create', \
             '{\"title\": \"Buy milk\"}', 'Create task Buy milk', now(), now())",
        )
        .bind(uuid(&late_run)?)
        .bind(ws.user_id)
        .bind(ws.account_id),
    )?;
    due(&late_run, 1)?;
    done(&late_run)?;
    shows(&ws, &late, &late_run, &late_error, true)?;
    one_run(&late)
}

/// A run whose server was of the version before this one, which does not mark
/// a call to another service, counts at once: it may have called one.
fn older_server_stopped(env: &Env) -> Outcome {
    let service = Holding::new(|body| (!body.contains("tools/call")).then(|| TOOLS.into()))?;
    let ws = enabled(env)?;
    let (mcp, tool) = connect(&ws, service.port)?;
    let model = Holding::new(move |body| {
        let post = || call("call_post", &tool, json!({}));
        finds(body).or_else(|| body.contains("call_find").then(post))
    })?;
    provider(&ws, model.port)?;
    let post = ws.create(
        "/workflows",
        json!({ "name": "Post", "instructions": "Post the news.", "remote_server_ids": [mcp] }),
    )?;
    let _busy = Busy::new(env)?;

    let server = another_server()?;
    let run = start(&ws, &post)?;
    service.holds("tools/call", 1)?;
    // The run's row as that version leaves it.
    env.exec(
        sqlx::query(
            "UPDATE ai_runs SET context = context - 'marks_calls' - 'called_service' WHERE id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    drop(server);
    age_beats(env, &[&run])?;
    let _server = another_server()?;
    finished(&ws, &run)?;
    shows(&ws, &post, &run, SERVER_ERROR, true)
}

/// A server that still works on a run that another one failed keeps no plan
/// for it. A plan that the version before this one still kept takes the
/// place of the retry.
fn late_plan(env: &Env) -> Outcome {
    let model = Holding::new(|body| body.contains("call_plan").then(|| DONE.into()))?;
    let ws = enabled(env)?;
    provider(&ws, model.port)?;
    let plan = ws.create(
        "/workflows",
        json!({ "name": "Plan", "instructions": "Plan the week." }),
    )?;
    let _busy = Busy::new(env)?;

    let server = another_server()?;
    let run = start(&ws, &plan)?;
    model.holds("Plan the week.", 1)?;
    // The server stops short just before it stores what the call does, which
    // is after it last looked whether the run goes on.
    let hook = Hook::new(
        env,
        "IF current_query() LIKE '%SET step = $2%' THEN PERFORM pg_advisory_xact_lock(1); END IF",
        "CREATE TRIGGER contract_hook BEFORE UPDATE OF step ON ai_runs FOR EACH STATEMENT \
         EXECUTE FUNCTION contract_hook()",
    )?;
    let mut held = env.begin()?;
    env.exec_in(&mut held, sqlx::query("SELECT pg_advisory_xact_lock(1)"))?;
    model.release(
        "Plan the week.",
        &call(
            "call_plan",
            "session_continue",
            json!({ "plan": "Read the rest." }),
        ),
    );
    env.wait_for_lock_of(&mut held)?;
    age_beats(env, &[&run])?;
    let _other = another_server()?;
    finished(&ws, &run)?;
    shows(&ws, &plan, &run, SERVER_ERROR, false)?;
    env.commit(held)?;
    ends(server)?;
    drop(hook);
    let (notes, marked): (i64, bool) = env.scalar(
        sqlx::query_scalar(
            "SELECT ((SELECT count(*) FROM pages WHERE account_id = r.account_id \
             AND body = 'Read the rest.'), r.context ? 'session_next') FROM ai_runs r WHERE r.id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    if (notes, marked) != (0, false) {
        return Err(format!("{notes} plans, and the run's mark is {marked}"));
    }

    env.exec(
        sqlx::query(
            "UPDATE ai_runs SET session_id = id, context = context \
             || jsonb_build_object('session_next', true, 'session_plan', gen_random_uuid()) \
             WHERE id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    run_job(env, "WorkflowRetryJob", json!({ "run_id": run }))?;
    env.exec(
        sqlx::query(
            "DELETE FROM queue_jobs WHERE kind = 'WorkflowRetryJob' AND args ->> 'run_id' = $1",
        )
        .bind(run.clone()),
    )?;
    shows(&ws, &plan, &run, SERVER_ERROR, true)
}

/// A server that still works on a run that another one failed saves no
/// change for it, and leaves the waiting change that the new one would have
/// replaced.
fn late_change(env: &Env) -> Outcome {
    let model = Holding::new(|body| {
        proposes(body).or_else(|| body.contains("call_add").then(|| DONE.into()))
    })?;
    let ws = enabled(env)?;
    provider(&ws, model.port)?;
    let milk = ws.create(
        "/workflows",
        json!({ "name": "Milk", "instructions": "Add the milk." }),
    )?;
    let first = start(&ws, &milk)?;
    finished(&ws, &first)?.same("/status", json!("done"))?;
    ws.patch(&format!("/workflows/{milk}"), json!({ "level": "auto" }))?
        .ok()?;
    let _busy = Busy::new(env)?;

    // As the member decides the first run's change, which the second one's
    // takes the place of.
    let mut held = env.begin()?;
    let locked = env.exec_in(
        &mut held,
        sqlx::query("SELECT 1 FROM ai_actions WHERE ai_run_id = $1 FOR UPDATE").bind(uuid(&first)?),
    )?;
    if locked != 1 {
        return Err(format!("the first run made {locked} changes"));
    }
    let server = another_server()?;
    let run = start(&ws, &milk)?;
    env.wait_for_lock_of(&mut held)?;
    age_beats(env, &[&run])?;
    let _other = another_server()?;
    finished(&ws, &run)?;
    shows(&ws, &milk, &run, SERVER_ERROR, false)?;
    env.commit(held)?;
    ends(server)?;
    let left: (i64, i64, String) = env.scalar(
        sqlx::query_scalar(
            "SELECT ((SELECT count(*) FROM tasks WHERE account_id = a.account_id), \
             (SELECT count(*) FROM ai_actions WHERE ai_run_id = $2), a.status::text) \
             FROM ai_actions a WHERE a.ai_run_id = $1",
        )
        .bind(uuid(&first)?)
        .bind(uuid(&run)?),
    )?;
    if left != (0, 0, "proposed".into()) {
        return Err(format!(
            "[tasks, changes of the run, the first change] is {left:?}"
        ));
    }
    shows(&ws, &milk, &run, SERVER_ERROR, false)
}

/// A run that a stopping server can't fail, because the database refuses it,
/// is not performed again: it keeps its claim until another server finds its
/// worker silent and fails it.
fn stop_not_saved(env: &Env) -> Outcome {
    let model = Holding::new(|_| None)?;
    let ws = enabled(env)?;
    provider(&ws, model.port)?;
    let news = ws.create(
        "/workflows",
        json!({ "name": "News", "instructions": "Sum up the news." }),
    )?;
    let _busy = Busy::new(env)?;

    let server = another_server()?;
    let run = start(&ws, &news)?;
    model.holds("Sum up the news.", 1)?;
    let worker = || -> Result<Option<Uuid>, String> {
        env.scalar(
            sqlx::query_scalar("SELECT claimed_by FROM queue_jobs WHERE args ->> 'run_id' = $1")
                .bind(run.clone()),
        )
    };
    let taken = worker()?;
    let unsaved = Hook::new(
        env,
        REFUSE,
        "CREATE TRIGGER contract_hook BEFORE UPDATE ON queue_jobs FOR EACH ROW \
         WHEN (NEW.last_error = 'the server stopped while it ran') \
         EXECUTE FUNCTION contract_hook()",
    )?;
    terminate(&server)?;
    // The stop gives the run 10 seconds, and then asks the database.
    std::thread::sleep(Duration::from_secs(12));
    let kept = worker()?;
    if kept != taken {
        return Err(format!("the job of {taken:?} is now {kept:?}'s"));
    }
    drop(unsaved);
    drop(server);
    age_beats(env, &[&run])?;
    let _server = another_server()?;
    finished(&ws, &run)?;
    shows(&ws, &news, &run, SERVER_ERROR, false)?;
    model.holds("Sum up the news.", 1)
}
