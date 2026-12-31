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

use super::ai::{enabled, finished, free_port, listen_raw, notified, read_request, workflows_job};
use super::runner::{Process, wait_for};
use super::slack::{self, Slack};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("ai/workflows-server-stopped", server_stopped),
    case("ai/workflows-server-crashed", server_crashed),
    case("ai/workflows-failed-after-acting", failed_after_acting),
    case("ai/workflows-retry-job-failed", retry_job_failed),
    case("ai/workflows-late-change", late_change),
    case("ai/workflows-goes-on", goes_on),
    case("ai/workflows-continues", continues),
    case("ai/workflows-continues-given-up", continues_not),
    case("ai/held-draft-of-a-dead-server", held_draft),
];

const SERVER_ERROR: &str = "The run stopped because of a server error.";
/// The error of a run that called [`connect`]'s service.
const NOT_CERTAIN: &str = "The run stopped because of a server error. It wasn't tried again, \
    because it isn't certain what it changed in Local tools.";

/// A model, and an MCP server, that answers what `answer` gives and leaves
/// every other request without an answer until it is dropped.
pub(super) struct Holding {
    pub(super) port: u16,
    held: Arc<Mutex<Vec<(TcpStream, String)>>>,
    stop: Arc<AtomicBool>,
}

impl Holding {
    pub(super) fn new(
        answer: impl Fn(&str) -> Option<String> + Send + 'static,
    ) -> Result<Self, String> {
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
    pub(super) fn holds(&self, text: &str, count: usize) -> Outcome {
        wait_for(&format!("{count} requests with {text:?}"), || {
            let held = self.held.lock().unwrap();
            let found = held.iter().filter(|(_, body)| body.contains(text)).count();
            Ok((found == count).then_some(()))
        })
    }

    /// The body of a request that holds `text` and was left unanswered.
    pub(super) fn held_body(&self, text: &str) -> Result<String, String> {
        let held = self.held.lock().unwrap();
        let found = held.iter().find(|(_, body)| body.contains(text));
        found
            .map(|(_, body)| body.clone())
            .ok_or_else(|| format!("no request holds {text:?}"))
    }

    /// Answers the requests left unanswered that hold `text`.
    pub(super) fn release(&self, text: &str, json: &str) {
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
            "SELECT count(*) FROM queue_jobs WHERE kind IN ('WorkflowRetryJob', 'WorkflowGoOnJob') \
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

pub(super) const DONE: &str = r#"{"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"All done."}}]}"#;

fn turn(calls: Value) -> String {
    json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls",
        "message": { "role": "assistant", "content": null, "tool_calls": calls } }] })
    .to_string()
}

pub(super) fn call(id: &str, name: &str, arguments: Value) -> String {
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
/// its retry is cut off too: there is no third run. So is one that proposed a
/// change, and one the member stopped stays stopped. A run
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
    shows(&ws, &milk, &milk_run, SERVER_ERROR, false)?;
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
        let error = if *run == post_run {
            NOT_CERTAIN
        } else {
            SERVER_ERROR
        };
        finished(&ws, run)?.same("/error", json!(error))?;
    }
    shows(&ws, &news, &news_run, SERVER_ERROR, false)?;
    shows(&ws, &post, &post_run, NOT_CERTAIN, true)?;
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

/// A run whose server died in its last step goes on there in its retry: the
/// steps before it are neither asked for nor saved again, and what they
/// changed is the retry's.
fn goes_on(env: &Env) -> Outcome {
    let (first, back) = (
        Arc::new(AtomicUsize::new(0)),
        Arc::new(AtomicBool::new(false)),
    );
    let (asked, answers) = (first.clone(), back.clone());
    let model = Holding::new(move |body| {
        let first = body.contains("Sum up the news.");
        asked.fetch_add(usize::from(first), Ordering::Relaxed);
        (first || answers.load(Ordering::Relaxed)).then(|| DONE.into())
    })?;
    let ws = enabled(env)?;
    provider(&ws, model.port)?;
    let news = ws.create(
        "/workflows",
        json!({ "name": "News", "level": "auto", "steps": [
            { "kind": "ai", "instructions": "Sum up the news." },
            { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Buy milk" } },
            { "kind": "ai", "instructions": "Close the day." },
        ] }),
    )?;
    let _busy = Busy::new(env)?;

    let server = another_server()?;
    let failed = start(&ws, &news)?;
    model.holds("Close the day.", 1)?;
    drop(server);
    age_beats(env, &[&failed])?;
    let _server = another_server()?;
    finished(&ws, &failed)?.same("/error", json!(SERVER_ERROR))?;
    back.store(true, Ordering::Relaxed);
    run_job(env, "WorkflowGoOnJob", json!({ "run_id": failed }))?;

    let runs = ws.get(&format!("/workflows/{news}/runs"))?;
    let retry = runs.at("/0/id").as_str().ok_or("no retry")?.to_string();
    finished(&ws, &retry)?.same("/status", json!("done"))?;
    let runs = ws.get(&format!("/workflows/{news}/runs"))?;
    runs.same("/0/retry_of", json!(failed))?;
    runs.same("/0/went_on_from", json!(3))?;
    runs.same("/0/actions/0/status", json!("applied"))?;
    runs.same("/0/actions/1", Value::Null)?;
    runs.same("/1/went_on_from", json!(3))?;
    runs.same("/1/actions", json!([]))?;
    runs.same("/2", Value::Null)?;
    let left: (i64, i64) = env.scalar(
        sqlx::query_scalar(
            "SELECT ((SELECT count(*) FROM tasks WHERE account_id = $1), \
             (SELECT count(*) FROM ai_runs WHERE account_id = $1 AND steps_done IS NOT NULL))",
        )
        .bind(ws.account_id),
    )?;
    match (left, first.load(Ordering::Relaxed)) {
        ((1, 0), 1) => Ok(()),
        (left, asked) => Err(format!(
            "[tasks, runs with stored steps] is {left:?}, and step 1 was asked {asked} times"
        )),
    }
}

/// Makes the milk's task, and holds what comes after it. The run that is told
/// of the milk asks for it again beside the bread, and is `finish`ed or held.
fn shops(finish: impl Fn() -> bool) -> impl Fn(&str) -> Option<String> {
    let add = |id: &str, title: &str| {
        json!({ "id": id, "type": "function", "function": { "name": "tasks_create",
            "arguments": json!({ "title": title }).to_string() } })
    };
    move |body| {
        let told = body.contains("<done_before>");
        let turned = |id: &str| body.contains(id);
        match told {
            _ if !body.contains("Buy what is missing.") => None,
            false if !turned("call_milk") => Some(turn(json!([add("call_milk", "Buy milk")]))),
            true if !turned("call_again") => Some(turn(json!([
                add("call_again", "Buy milk"),
                add("call_bread", "Buy bread")
            ]))),
            true if finish() => Some(DONE.into()),
            _ => None,
        }
    }
}

fn shopping(ws: &Workspace, level: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "Shop", "level": level, "instructions": "Buy what is missing." }),
    )
}

/// Kills `server` while the model holds the run's next request, and lets
/// another one find the run.
fn killed(env: &Env, ws: &Workspace, server: Process, run: &str) -> Result<Process, String> {
    drop(server);
    age_beats(env, &[run])?;
    let other = another_server()?;
    finished(ws, run)?.same("/error", json!(SERVER_ERROR))?;
    Ok(other)
}

fn titles(env: &Env, ws: &Workspace) -> Result<Vec<String>, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(array_agg(title ORDER BY title), '{}') FROM tasks WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )
}

/// A run whose server died after it saved a change is continued once, also
/// with two servers and two jobs for it: the new run is told of the change,
/// can't make it again, and stands for both in the list, where Undo takes back
/// the changes of both. One that is cut off too counts, and there is no third.
/// A change that the member skipped meanwhile stays skipped.
fn continues(env: &Env) -> Outcome {
    let done = Arc::new(AtomicBool::new(true));
    let finish = done.clone();
    let summed = Arc::new(AtomicUsize::new(0));
    let sums = summed.clone();
    let shops = shops(move || finish.load(Ordering::Relaxed));
    let model = Holding::new(move |body| {
        let first = body.contains("Sum up the news.");
        sums.fetch_add(usize::from(first), Ordering::Relaxed);
        if first {
            Some(DONE.into())
        } else {
            shops(body)
        }
    })?;
    for skipped in [false, true] {
        done.store(!skipped, Ordering::Relaxed);
        let ws = enabled(env)?;
        provider(&ws, model.port)?;
        let shop = if skipped {
            shopping(&ws, "ask")?
        } else {
            let step = |text: &str| json!({ "kind": "ai", "instructions": text });
            let steps = [step("Sum up the news."), step("Buy what is missing.")];
            ws.create(
                "/workflows",
                json!({ "name": "Shop", "level": "auto", "steps": steps }),
            )?
        };
        let _busy = Busy::new(env)?;
        let server = another_server()?;
        let first = start(&ws, &shop)?;
        model.holds("call_milk", 1 + usize::from(skipped))?;
        let server = killed(env, &ws, server, &first)?;
        shows(&ws, &shop, &first, SERVER_ERROR, false)?;
        if skipped {
            let runs = ws.get(&format!("/workflows/{shop}/runs"))?;
            let milk = runs.at("/0/actions/0/id").as_str().ok_or("no change")?;
            ws.post(&format!("/ai/actions/{milk}/reject"), json!({}))?
                .ok()?;
        }
        let other = another_server()?;
        env.exec(
            sqlx::query(
                "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) \
                 SELECT kind, args, now() AT TIME ZONE 'UTC', max_attempts, created_at \
                 FROM queue_jobs WHERE args ->> 'run_id' = $1 AND kind = 'WorkflowGoOnJob'",
            )
            .bind(first.clone()),
        )?;
        env.exec(
            sqlx::query(
                "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
                 WHERE args ->> 'run_id' = $1 AND kind = 'WorkflowGoOnJob'",
            )
            .bind(first.clone()),
        )?;
        let second = wait_for("the run that continues", || {
            let runs = ws.get(&format!("/workflows/{shop}/runs"))?;
            runs.same("/1", Value::Null)?;
            let id = runs.at("/0/id").as_str().map(str::to_string);
            Ok(id.filter(|id| *id != first))
        })?;
        if skipped {
            model.holds("call_bread", 1)?;
            // Whichever has it.
            drop(server);
            drop(other);
            age_beats(env, &[&second])?;
            let _server = another_server()?;
            finished(&ws, &second)?;
            shows(&ws, &shop, &second, SERVER_ERROR, true)?;
        } else {
            finished(&ws, &second)?.same("/status", json!("done"))?;
        }
        let runs = ws.get(&format!("/workflows/{shop}/runs"))?;
        runs.same("/1", Value::Null)?;
        runs.same("/0/retry_of", Value::Null)?;
        let (milk, bread) = if skipped {
            ("rejected", "proposed")
        } else {
            ("applied", "applied")
        };
        runs.same("/0/actions/0/status", json!(milk))?;
        runs.same("/0/actions/1/status", json!(bread))?;
        runs.same("/0/actions/2", Value::Null)?;
        let wanted: &[&str] = if skipped {
            &[]
        } else {
            &["Buy bread", "Buy milk"]
        };
        let left = titles(env, &ws)?;
        if left != wanted {
            return Err(format!("the tasks are {left:?}, not {wanted:?}"));
        }
        for at in ["/0/actions/0/id", "/0/actions/1/id"]
            .iter()
            .filter(|_| !skipped)
        {
            let change = runs.at(at).as_str().ok_or("no change")?;
            ws.post(&format!("/ai/actions/{change}/undo"), json!({}))?
                .ok()?;
        }
        if !titles(env, &ws)?.is_empty() {
            return Err("Undo left a task".into());
        }
        let started: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM ai_runs WHERE workflow_id = $1")
                .bind(uuid(&shop)?),
        )?;
        if started != 2 {
            return Err(format!("{started} runs"));
        }
    }
    match summed.load(Ordering::Relaxed) {
        1 => Ok(()),
        asked => Err(format!("step 1 was asked {asked} times")),
    }
}

/// A run that made a change isn't continued when its workflow was changed, the
/// day is over, or an Undo took Auto from the workflow: it counts, and keeps
/// its change. A tool's step whose
/// service didn't confirm its call says so and never calls it again.
fn continues_not(env: &Env) -> Outcome {
    let service = Holding::new(|body| (!body.contains("tools/call")).then(|| TOOLS.into()))?;
    let model = Holding::new(shops(|| true))?;
    let ws = enabled(env)?;
    let (mcp, tool) = connect(&ws, service.port)?;
    provider(&ws, model.port)?;
    let post = ws.create(
        "/workflows",
        json!({ "name": "Post", "level": "auto", "tool": tool, "tool_arguments": {},
            "remote_server_ids": [mcp] }),
    )?;
    let _busy = Busy::new(env)?;
    let mut server = another_server()?;
    let sent = start(&ws, &post)?;
    service.holds("tools/call", 1)?;
    drop(server);
    age_beats(env, &[&sent])?;
    server = another_server()?;
    finished(&ws, &sent)?.same("/error", json!(NOT_CERTAIN))?;
    shows(&ws, &post, &sent, NOT_CERTAIN, true)?;

    for (nth, why) in ["changed", "next day", "undone"].into_iter().enumerate() {
        let ws = enabled(env)?;
        provider(&ws, model.port)?;
        let shop = shopping(&ws, "auto")?;
        let run = start(&ws, &shop)?;
        model.holds("call_milk", nth + 1)?;
        server = killed(env, &ws, server, &run)?;
        if why == "changed" {
            let new = json!({ "instructions": "Buy what is missing. Not the milk." });
            ws.patch(&format!("/workflows/{shop}"), new)?.ok()?;
        } else if why == "undone" {
            let runs = ws.get(&format!("/workflows/{shop}/runs"))?;
            let milk = runs.at("/0/actions/0/id").as_str().ok_or("no change")?;
            ws.post(&format!("/ai/actions/{milk}/undo"), json!({}))?
                .ok()?;
        } else {
            env.exec(
                sqlx::query(
                    "UPDATE ai_runs SET created_at = created_at - interval '1 day' WHERE id = $1",
                )
                .bind(uuid(&run)?),
            )?;
        }
        run_job(env, "WorkflowGoOnJob", json!({ "run_id": run }))?;
        let runs = ws.get(&format!("/workflows/{shop}/runs"))?;
        runs.same("/0/id", json!(run))
            .map_err(|e| format!("{why}: {e}"))?;
        runs.same("/0/retrying", json!(false))?;
        let error = format!(
            "{SERVER_ERROR} It wasn't tried again, because it may already have changed something."
        );
        runs.same("/0/error", json!(error))?;
        let undone = why == "undone";
        let status = if undone { "undone" } else { "applied" };
        runs.same("/0/actions/0/status", json!(status))?;
        runs.same("/1", Value::Null)?;
        let wanted: &[&str] = if undone { &[] } else { &["Buy milk"] };
        if titles(env, &ws)? != wanted {
            return Err(format!("{why}: the task is gone or doubled"));
        }
    }
    drop(server);
    service.holds("tools/call", 1)
}

/// A reply that the model was asked to write again is proposed as it was when
/// its server dies meanwhile, and the ended run keeps no copy of it.
fn held_draft(env: &Env) -> Outcome {
    let service = Slack::start()?;
    service.answers.lock().unwrap().own = true;
    let ws = enabled(env)?;
    let server = service.connect(&ws)?;
    slack::signed_in(&ws, server, &json!(["slack_search_public"]))?;
    let model = Holding::new(move |body| {
        let send = json!({ "channel_id": "C0STUDIO", "thread_ts": "1766350000.000100", "message": "Yes, Priya." });
        let find = json!({ "query": "slack message" });
        match (body.contains("call_find"), body.contains("call_send")) {
            _ if !body.contains("Answer Slack.") => None,
            (false, _) => Some(call("call_find", "find_tools", find)),
            (true, false) => Some(call("call_send", &slack::send_tool(server), send)),
            (true, true) => None,
        }
    })?;
    provider(&ws, model.port)?;
    let _busy = Busy::new(env)?;
    let other = another_server()?;
    let run = ws.create("/ai/runs", json!({ "prompt": "Answer Slack." }))?;
    model.holds("Not proposed yet.", 1)?;
    drop(other);
    age_beats(env, &[&run])?;
    let _other = another_server()?;
    let ended = finished(&ws, &run)?;
    ended.same("/error", json!(SERVER_ERROR))?;
    ended.same("/actions/0/reply/text", json!("Yes, Priya."))?;
    ended.same("/actions/1", Value::Null)?;
    let kept: bool = env.scalar(
        sqlx::query_scalar("SELECT context ? 'held_drafts' FROM ai_runs WHERE id = $1")
            .bind(uuid(&run)?),
    )?;
    match kept {
        true => Err("the ended run keeps the draft".into()),
        false => Ok(()),
    }
}
