//! A self-hosted runner: a session of kind `runner` made in
//! `/settings/runners`, approved like a device, that reaches only what a
//! device workflow run needs. `runner/runs-a-device-workflow` runs the
//! `aquamarine-runner` binary itself, from the contract test's own target
//! directory or `CONTRACT_RUNNER_BIN`.
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use aquamarine_core::{crypto, messages};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, keys};

pub const CASES: &[Case] = &[
    case("runner/refused-outside-its-routes", refused_outside),
    case("runner/runs-a-device-workflow", runs_a_device_workflow),
    case("runner/runs-a-steps-workflow", runs_a_steps_workflow),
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

fn new_runner(ws: &Workspace) -> Result<String, String> {
    let created = ws.post("/settings/runners", json!({ "name": "Home server" }))?;
    created.status(201)?;
    created.same("/runner/name", json!("Home server"))?;
    created.same("/runner/approved", json!(false))?;
    Ok(created
        .at("/token")
        .as_str()
        .ok_or("no token in the answer")?
        .to_string())
}

fn setup(env: &Env) -> Result<Setup<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let desktop = keys::device(env, &ws, ws.token.clone())?;
    let (made, kim) = keys::create_key(env, &ws, &desktop)?;
    made.status(201)?;
    let runner = keys::device(env, &ws, new_runner(&ws)?)?;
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
/// settings, makes tokens, approves devices, starts a server run or drives
/// another session's run.
fn refused_outside(env: &Env) -> Outcome {
    let Setup { ws, runner } = setup(env)?;
    let call =
        |method: &str, path: &str, body: Value| as_token(&ws, &runner.token, method, path, body);
    // A notes key of another of Kim's workspaces, wrapped to her account key.
    let other = ws.env.account("Other", ws.user_id)?;
    ws.env.exec(
        sqlx::query(
            "INSERT INTO collection_keys (account_id, extension_id, collection, key_version, \
             ephemeral_public_key, wrapped_key, identity_key_id, created_at, updated_at) \
             SELECT $1, 'aquamarine', 'pages', 1, 'e', 'w', id, now(), now() FROM identity_keys \
             WHERE identity_id = $2 AND retired_at IS NULL",
        )
        .bind(other)
        .bind(ws.identity_id),
    )?;
    let grant = call("GET", "/identity_key", Value::Null)?;
    grant.status(200)?;
    if grant.at("/grant/wrapped_signing_key") != &Value::Null {
        return Err("the runner was given the signing half".into());
    }
    grant.same("/recovery_grant", Value::Null)?;
    let workspaces: Vec<&Value> = grant
        .at("/collection_keys")
        .as_array()
        .into_iter()
        .flatten()
        .map(|k| &k["account_id"])
        .collect();
    if workspaces.contains(&&json!(other.to_string())) {
        return Err(format!(
            "the runner was sent another workspace's keys: {workspaces:?}"
        ));
    }
    call("GET", "/collection_keys", Value::Null)?.status(200)?;
    call("GET", "/pages", Value::Null)?.status(200)?;
    // Only sealed notes: no plain note's text, no calendar events.
    let plain = ws.create(
        "/pages",
        json!({ "title": "PLAIN-TITLE", "body": "PLAIN-BODY" }),
    )?;
    let records = call(
        "GET",
        "/extensions/aquamarine/encryption/pages/records",
        Value::Null,
    )?;
    records.status(200)?;
    if records.body.to_string().contains(&plain) {
        return Err(format!("the runner read a plain note: {}", records.body));
    }
    for path in [
        "/extensions/aquamarine/encryption/calendar_events/records",
        "/extensions/aquamarine/encryption/pages/attached",
    ] {
        call("GET", path, Value::Null)?
            .refused(403, "a runner reads only the sealed notes here")
            .map_err(|e| format!("GET {path}: {e}"))?;
    }
    call(
        "PUT",
        "/session/capabilities",
        json!({ "runs_workflows": true, "background": true, "platform": "runner" }),
    )?
    .status(204)?;
    call("GET", "/workflows/due", Value::Null)?.status(200)?;
    call("GET", "/ai/actions?auto_apply=1", Value::Null)?.status(200)?;
    call(
        "PUT",
        "/session/capabilities",
        json!({ "runs_workflows": true, "background": true, "platform": "desktop" }),
    )?
    .refused(422, "a runner's platform is runner")?;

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
        ("POST", "/ai/actions/batch".to_string(), "ai/actions"),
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
    let decides = "a runner decides only the note writes that wait for a device";
    call("GET", "/ai/actions?status=proposed", Value::Null)?.refused(403, decides)?;
    // Without its own loop a run would be the server's, and only the member
    // starts one now.
    let run = format!("/workflows/{workflow}/run");
    for body in [json!({}), json!({ "asked": true, "loop": "device" })] {
        call("POST", &run, body)?.refused(
            403,
            "a runner runs only a device workflow it claimed, with loop: device",
        )?;
    }
    call("POST", &run, json!({ "loop": "device" }))?.refused(
        409,
        "This device no longer holds the claim to this run. To use Run now, update Aquamarine.",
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
    mcp.refused(403, "a runner cannot use mcp")?;

    // A run the desktop started is not the runner's to drive.
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    let other = ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "asked": true, "loop": "device" }),
    )?;
    other.status(201)?;
    let other = other.at("/run_id").as_str().unwrap_or_default().to_string();
    call(
        "POST",
        &format!("/ai/runs/{other}/tool_calls"),
        json!({ "calls": [{ "id": "x", "name": "tasks_list" }] }),
    )?
    .refused(404, "not found")?;

    // An approved runner holds the account key, so removing it takes a new
    // account key; one never approved is signed out at once and reaches
    // nothing.
    ws.delete(&format!("/settings/runners/{}", runner.id))?
        .refused(409, RUNNER_HOLDS_KEY)?;
    call("GET", "/workflows/due", Value::Null)?.status(200)?;
    let waiting = new_runner(&ws)?;
    let id = ws.get("/settings/runners")?.at("/1/id").clone();
    ws.delete(&format!(
        "/settings/runners/{}",
        id.as_str().unwrap_or_default()
    ))?
    .status(204)?;
    as_token(&ws, &waiting, "GET", "/workflows/due", Value::Null)?.status(401)
}

const RUNNER_HOLDS_KEY: &str = "This runner holds your account key. Remove it by replacing the account key, which also moves your encrypted data to new keys.";

/// The runner binary built next to this test, unless `CONTRACT_RUNNER_BIN`
/// names one.
fn runner_bin() -> Result<PathBuf, String> {
    if let Ok(bin) = std::env::var("CONTRACT_RUNNER_BIN") {
        return Ok(bin.into());
    }
    built("aquamarine-runner")
}

/// The program `name` in this suite's target directory.
pub(super) fn built(name: &str) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bin = exe
        .parent()
        .and_then(|deps| deps.parent())
        .map(|dir| dir.join(name))
        .ok_or("no target directory")?;
    if bin.exists() {
        Ok(bin)
    } else {
        Err(format!(
            "{} is missing: run `cargo build -p {name}` first",
            bin.display()
        ))
    }
}

/// Kills the process when the case ends, however it ends.
pub(super) struct Process(pub(super) Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub(super) fn wait_for<T>(
    what: &str,
    mut found: impl FnMut() -> Result<Option<T>, String>,
) -> Result<T, String> {
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        if let Some(found) = found()? {
            return Ok(found);
        }
        if Instant::now() > deadline {
            return Err(format!("timed out waiting for {what}"));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

const TURNS: &[&str] = &[
    r#"{"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[{"id":"c1","type":"function","function":{"name":"notes_append","arguments":"{\"date\":\"today\",\"text\":\"MARK-APPEND on 21 November [[2026-11-21]]\"}"}},{"id":"c2","type":"function","function":{"name":"tasks_create","arguments":"{\"title\":\"MARK-HELD\"}"}}]},"finish_reason":"tool_calls"}]}"#,
    r#"{"choices":[{"message":{"role":"assistant","content":"Done on the runner."},"finish_reason":"stop"}]}"#,
];

/// The binary end to end, in a workspace whose notes are end-to-end
/// encrypted: `init` registers the runner and waits while a desktop
/// approves it with the decrypting half; `run` claims the due workflow,
/// reads the sealed note, calls the stand-in provider, sends the tool
/// calls, finishes, and then seals and applies the note write the run left
/// waiting. The task waits for the member, as the run read sealed notes.
fn runs_a_device_workflow(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let account = ws.account_id.to_string();
    let uuid = |text: &str| Uuid::parse_str(text).map_err(|e| e.to_string());

    // The desktop: an account key whose decrypting half the case keeps, and
    // a notes key under it.
    ws.create(
        "/pages",
        json!({ "title": "Garden", "body": "Water the tomatoes." }),
    )?;
    let desktop = keys::device(env, &ws, ws.token.clone())?;
    let encryption = keys::secret();
    let (made, kim) = keys::create_key_with(env, &ws, &desktop, &encryption)?;
    made.status(201)?;
    let notes_key = crypto::random::<32>();
    let pages = "/extensions/aquamarine/encryption/pages";
    let records: Vec<Value> = ws
        .get(&format!("{pages}/records"))?
        .body
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|r| {
            let id = r["id"].as_str().unwrap_or_default();
            let plain = json!({ "title": r["data"]["title"], "body": r["data"]["body"] });
            let aad = messages::record_aad(&account, "aquamarine", "pages", id, 1);
            let sealed = crypto::encrypt(notes_key.as_ref(), plain.to_string().as_bytes(), &aad)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "id": id, "updated_at": r["updated_at"], "ciphertext": sealed }))
        })
        .collect::<Result<_, String>>()?;
    let attached: Vec<Value> = ws
        .get(&format!("{pages}/attached"))?
        .body
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|r| {
            Ok(json!({ "id": r["id"], "updated_at": r["updated_at"], "ciphertext": keys::blob()? }))
        })
        .collect::<Result<_, String>>()?;
    let holder = &kim.key.encryption_public_key;
    let (ephemeral, wrapped) = crypto::wrap(
        notes_key.as_ref(),
        holder,
        &messages::collection_grant_aad(holder, "aquamarine", "pages", 1),
    )
    .map_err(|e| e.to_string())?;
    let signature = crypto::sign(
        &kim.signing,
        &messages::collection_grant(
            &account,
            "aquamarine",
            "pages",
            1,
            holder,
            &ephemeral,
            &wrapped,
        ),
    );
    let grant = json!({
        "account_id": account, "identity_key_id": kim.key.id, "extension_id": "aquamarine",
        "collection": "pages", "key_version": 1, "ephemeral_public_key": ephemeral,
        "wrapped_key": wrapped, "signature": signature,
    });
    as_token(
        &ws,
        &desktop.token,
        "PUT",
        pages,
        json!({ "key_version": 1, "records": records, "attached": attached, "grants": [grant] }),
    )?
    .same("/encrypted_collections/pages", json!(1))?;

    let installed = Installed::new(&ws, &kim, &encryption)?;

    // A due device workflow that saves at once.
    let port = super::ai::free_port()?;
    let base_url = format!("http://127.0.0.1:{port}/v1");
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": base_url, "model": "llama3" }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Tidy", "instructions": "Tidy up.", "runs_on": "device", "level": "auto" }),
    )?;
    make_due(&ws, &workflow)?;

    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let listener = super::ai::listen_in_turn(port, requests.clone(), stop.clone(), TURNS)?;
    let run = Process(
        installed
            .command(&["run"])
            .spawn()
            .map_err(|e| e.to_string())?,
    );
    let applied = wait_for("the note write to be applied", || {
        let status: Option<String> = env.scalar(
            sqlx::query_scalar(
                "SELECT max(a.status) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
                 WHERE r.workflow_id = $1 AND a.tool = 'notes_append'",
            )
            .bind(uuid(&workflow)?),
        )?;
        Ok(status.filter(|s| s != "proposed"))
    });
    drop(run);
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    drop(installed);
    let applied = applied?;
    if applied != "applied" {
        return Err(format!("the note write was {applied}"));
    }

    let first = requests
        .lock()
        .map_err(|e| e.to_string())?
        .first()
        .map(|r| r.body.clone())
        .unwrap_or_default();
    if !first.contains("Water the tomatoes.") {
        return Err(format!(
            "the provider was not sent the opened note: {first}"
        ));
    }
    let listed = ws.get(&format!("/workflows/{workflow}/runs"))?;
    listed.same("/0/status", json!("done"))?;
    listed.same("/0/reply", json!("Done on the runner."))?;
    listed.same("/0/ran_on/platform", json!("runner"))?;
    let held: String = env.scalar(
        sqlx::query_scalar(
            "SELECT a.status FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
             WHERE r.workflow_id = $1 AND a.tool = 'tasks_create'",
        )
        .bind(uuid(&workflow)?),
    )?;
    if held != "proposed" {
        return Err(format!("the task was {held}, not held for the member"));
    }

    // The workspace had no daily notes folder: the runner sealed one, and
    // today's note went in it.
    let opened = |kind: &str, parent: &str| -> Result<(String, Value), String> {
        let column = |name: &str| {
            env.scalar(
                sqlx::query_scalar(&format!(
                    "SELECT {name}::text FROM pages WHERE account_id = $1 AND kind = $2 \
                     AND {parent}"
                ))
                .bind(ws.account_id)
                .bind(kind),
            )
        };
        let (id, ciphertext): (String, String) = (column("id")?, column("ciphertext")?);
        let aad = messages::record_aad(&account, "aquamarine", "pages", &id, 1);
        let plain =
            crypto::decrypt(notes_key.as_ref(), &ciphertext, &aad).map_err(|e| e.to_string())?;
        Ok((
            id,
            serde_json::from_slice(&plain).map_err(|e| e.to_string())?,
        ))
    };
    let (folder, sealed) = opened("folder", "parent_id IS NULL")?;
    if sealed["title"] != json!("Daily notes") {
        return Err(format!("the runner's folder is {sealed}"));
    }
    let (_, note) = opened("page", &format!("parent_id = '{folder}'"))?;
    let today = super::today().to_string();
    // The model's day in words and its link are written as one link.
    if note["title"] != json!(today)
        || note["body"] != json!("MARK-APPEND on [[2026-11-21|21 November]]\n")
    {
        return Err(format!("today's note is {note}"));
    }
    Ok(())
}

/// Makes the workflow's hourly start due a minute ago.
fn make_due(ws: &Workspace, workflow: &str) -> Outcome {
    ws.patch(
        &format!("/workflows/{workflow}"),
        json!({ "starts": [{ "kind": "interval", "every_hours": 1 }] }),
    )?
    .ok()?;
    ws.env.exec(
        sqlx::query(
            "UPDATE workflow_starts SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
             WHERE workflow_id = $1",
        )
        .bind(Uuid::parse_str(workflow).map_err(|e| e.to_string())?),
    )?;
    Ok(())
}

/// The runner binary after `init`, approved from the desktop once its
/// device key is registered, with its state in a folder of its own that
/// goes when this does.
struct Installed {
    bin: PathBuf,
    state: PathBuf,
}

impl Drop for Installed {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.state);
    }
}

impl Installed {
    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.bin);
        command
            .args(args)
            .env("XDG_STATE_HOME", &self.state)
            .env_remove("STATE_DIRECTORY")
            .env_remove("CREDENTIALS_DIRECTORY")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }

    fn new(
        ws: &Workspace,
        kim: &keys::Account,
        encryption: &p256::SecretKey,
    ) -> Result<Self, String> {
        let base = std::env::var("CONTRACT_BASE_URL").map_err(|e| e.to_string())?;
        let installed = Self {
            bin: runner_bin()?,
            state: std::env::temp_dir()
                .join(format!("aquamarine-runner-contract-{}", Uuid::new_v4())),
        };
        let mut init = Process(
            installed
                .command(&["init", "--server", &base])
                .stdin(Stdio::piped())
                .spawn()
                .map_err(|e| e.to_string())?,
        );
        let token = new_runner(ws)?;
        init.0
            .stdin
            .take()
            .ok_or("no stdin")?
            .write_all(format!("{token}\n").as_bytes())
            .map_err(|e| e.to_string())?;
        let (session, device_key) = wait_for("the runner's device key", || {
            let identity = ws.get("/identity_key")?;
            Ok(identity
                .at("/devices")
                .as_array()
                .into_iter()
                .flatten()
                .find(|d| d["kind"] == "runner" && d["public_key"].is_string())
                .map(|d| {
                    (
                        d["id"].as_str().unwrap_or_default().to_string(),
                        d["public_key"].as_str().unwrap_or_default().to_string(),
                    )
                }))
        })?;
        let key = &kim.key;
        let (ephemeral, wrapped) = crypto::wrap(
            &crypto::pkcs8(encryption),
            &device_key,
            &messages::identity_grant_aad(&device_key, &key.identity_id, key.version, "encryption"),
        )
        .map_err(|e| e.to_string())?;
        let certificate = crypto::sign(
            &kim.signing,
            &messages::device(&key.identity_id, key.version, &session, &device_key, false),
        );
        ws.post(
        "/identity_key/grants",
        json!({ "grants": [{ "session_id": session, "ephemeral_public_key": ephemeral, "wrapped_key": wrapped, "certificate": certificate }] }),
    )?
    .status(201)?;
        let approved = wait_for("init to finish", || {
            init.0.try_wait().map_err(|e| e.to_string())
        })?;
        if !approved.success() {
            return Err(format!("init ended with {approved}"));
        }
        Ok(installed)
    }
}

/// The stand-in model's one answer, to the AI step.
const NAMED: &[&str] = &[
    r#"{"choices":[{"message":{"role":"assistant","content":"Garden party"},"finish_reason":"stop"}]}"#,
];

/// The binary walks a workflow's steps itself: an AI step asks the
/// stand-in model, and the tool step after it makes a task titled with
/// what the model answered, through the run's tool endpoint.
fn runs_a_steps_workflow(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let desktop = keys::device(env, &ws, ws.token.clone())?;
    let encryption = keys::secret();
    let (made, kim) = keys::create_key_with(env, &ws, &desktop, &encryption)?;
    made.status(201)?;
    let installed = Installed::new(&ws, &kim, &encryption)?;
    let port = super::ai::free_port()?;
    let base_url = format!("http://127.0.0.1:{port}/v1");
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": base_url, "model": "llama3" }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({
            "name": "Party", "runs_on": "device", "level": "auto",
            "steps": [
                { "kind": "ai", "instructions": "Name the party." },
                { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "{{step 1}}" } },
            ],
        }),
    )?;
    make_due(&ws, &workflow)?;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let listener = super::ai::listen_in_turn(port, requests.clone(), stop.clone(), NAMED)?;
    let run = Process(
        installed
            .command(&["run"])
            .spawn()
            .map_err(|e| e.to_string())?,
    );
    let ended = wait_for("the run to end", || {
        let listed = ws.get(&format!("/workflows/{workflow}/runs"))?;
        Ok(Some(listed).filter(|l| l.at("/0/status").as_str().is_some_and(|s| s != "running")))
    });
    drop(run);
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    let listed = ended?;
    listed.same("/0/status", json!("done"))?;
    listed.same("/0/ran_on/platform", json!("runner"))?;
    listed.same("/0/usage", json!({ "unreported": true }))?;
    let reply = listed.at("/0/reply").as_str().unwrap_or_default();
    if !reply.starts_with("Step 1: Garden party\nStep 2: ") {
        return Err(format!("the run's reply is {reply:?}"));
    }
    let task: String = env.scalar(
        sqlx::query_scalar(
            "SELECT a.status FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
             WHERE r.workflow_id = $1 AND a.tool = 'tasks_create' \
             AND a.arguments->>'title' = 'Garden party'",
        )
        .bind(Uuid::parse_str(&workflow).map_err(|e| e.to_string())?),
    )?;
    if task != "applied" {
        return Err(format!("the task was {task}"));
    }
    let first = requests
        .lock()
        .map_err(|e| e.to_string())?
        .first()
        .map(|r| r.body.clone())
        .unwrap_or_default();
    if !first.contains("Name the party.") {
        return Err(format!("the model was not told the AI step: {first}"));
    }
    Ok(())
}
