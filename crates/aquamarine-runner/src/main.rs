//! `aquamarine-runner`: one more device of the member, on a machine they
//! control. It claims their due device workflows, reads the notes with the
//! decrypting half of their account key, calls their AI provider itself and
//! sends each tool call to the server's run-bound endpoint.
mod api;
mod coding;
mod keys;
mod notes;
mod people;
mod provider;
mod records;
mod store;
mod waiting;

use std::io::{self, BufRead};
use std::process::ExitCode;
use std::time::Duration;

use aquamarine_core::agent::{self, End};
use aquamarine_core::crypto::{self, SecretKey};
use aquamarine_core::failure::Failure;
use aquamarine_core::trust::Pin;
use aquamarine_core::workflow_steps::{self, Step};
use chrono::Utc;
use serde_json::{Value, json};
use uuid::Uuid;

use api::Api;
use keys::Keys;
use provider::{ProviderKey, Runner};

const USAGE: &str = "usage:
  aquamarine-runner init --server <url>   reads the runner token from standard input
  aquamarine-runner run
  aquamarine-runner coding --repo <owner/name>... --image <image> [--runtime podman|docker]
                                          reads a GitHub token from standard input
  aquamarine-runner coding --off";
const CHECK_EVERY: Duration = Duration::from_secs(60);
const APPROVAL_EVERY: Duration = Duration::from_secs(5);
/// How many times a start with an id is sent when the server gives no answer.
const START_TRIES: u32 = 3;
const START_AGAIN_AFTER: Duration = Duration::from_secs(5);

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime starts");
    let done = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["init", "--server", server] => runtime.block_on(init(server)),
        ["run"] => runtime.block_on(run()),
        ["coding", ref rest @ ..] => set_coding(rest),
        _ => Err(USAGE.to_string()),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("aquamarine-runner: {e}");
            ExitCode::FAILURE
        }
    }
}

fn device_key(state: &store::State) -> Result<SecretKey, String> {
    crypto::decode(&state.device_key)
        .ok()
        .and_then(|der| crypto::from_pkcs8(&zeroize::Zeroizing::new(der)).ok())
        .ok_or_else(|| "the device key in the runner file does not read".to_string())
}

/// Registers the device key with the runner's session. Sending the same
/// key again succeeds.
async fn register(api: &Api, device: &SecretKey) -> Result<(), String> {
    api.put(
        "/collection_keys/device",
        &json!({ "public_key": crypto::public_key_of(device) }),
    )
    .await
    .map(drop)
    .map_err(|e| format!("could not register the device key: {e}"))
}

/// Shows the pairing code and waits until a desktop approves this runner
/// under the account key the code was made from, which it then pins.
async fn approve(api: &Api, device: &SecretKey) -> Result<Pin, String> {
    let mut shown: Option<String> = None;
    loop {
        match keys::approval(api, device).await? {
            keys::Approval::Waiting { code, key } => {
                if shown.as_deref() != Some(key.signing_public_key.as_str()) {
                    println!(
                        "Approve this runner on a desktop that holds your account key, in Settings > Encryption, \
                         after checking that the desktop shows this code:\n\n  {code}\n"
                    );
                    shown = Some(key.signing_public_key.clone());
                }
            }
            keys::Approval::Approved { key } => {
                if shown.as_deref() != Some(key.signing_public_key.as_str()) {
                    return Err(
                        "the runner was approved under an account key whose code was not shown here; \
                         remove it and run init again"
                            .into(),
                    );
                }
                println!("Approved.");
                return Ok(Pin::of(&key));
            }
        }
        tokio::time::sleep(APPROVAL_EVERY).await;
    }
}

/// The runner token and the notes go to the server, so plain http is
/// refused unless the server is on this machine.
fn check_server(server: &str) -> Result<(), String> {
    if provider::secure_url(server) {
        Ok(())
    } else {
        Err(format!(
            "{server} is not an https address; plain http is allowed only to this machine"
        ))
    }
}

async fn init(server: &str) -> Result<(), String> {
    check_server(server)?;
    let place = store::place();
    if !place.writable {
        return Err("the runner file comes from systemd credentials; run init without them".into());
    }
    if place.path.exists() {
        return Err(format!(
            "{} exists; it holds this runner's device key, so init does not replace it \
             (if the runner was never approved, `aquamarine-runner run` waits for the approval)",
            place.path.display()
        ));
    }
    let mut token = String::new();
    io::stdin()
        .lock()
        .read_line(&mut token)
        .map_err(|e| e.to_string())?;
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("give the runner token on standard input".into());
    }
    let device = crypto::new_secret();
    let mut state = store::State {
        server: server.trim_end_matches('/').to_string(),
        token,
        device_key: crypto::encode(&crypto::pkcs8(&device)),
        pin: None,
        coding: None,
    };
    store::create(&place.path, &state)
        .map_err(|e| format!("could not write {}: {e}", place.path.display()))?;
    let api = Api::new(api::client(), &state.server, &state.token);
    register(&api, &device).await?;
    state.pin = Some(approve(&api, &device).await?);
    store::replace(&place.path, &state).map_err(|e| e.to_string())?;
    println!("Start it with: aquamarine-runner run");
    Ok(())
}

/// `coding --repo <owner/name>... --image <image> [--runtime <name>]`, with
/// the GitHub token on standard input, or `coding --off`. Takes effect when
/// `run` next starts.
fn set_coding(args: &[&str]) -> Result<(), String> {
    let place = store::place();
    if !place.writable {
        return Err(
            "the runner file comes from systemd credentials; change it where it is made".into(),
        );
    }
    let mut state = store::read(&place.path).map_err(|e| {
        format!(
            "could not read {}: {e}; run init first",
            place.path.display()
        )
    })?;
    if args == ["--off"] {
        state.coding = None;
        store::replace(&place.path, &state).map_err(|e| e.to_string())?;
        println!("Code changes are off. Restart the runner.");
        return Ok(());
    }
    let (mut repos, mut image, mut runtime) = (Vec::new(), None, None);
    let mut rest = args.iter();
    while let Some(flag) = rest.next() {
        let value = rest
            .next()
            .ok_or_else(|| format!("{flag} needs a value\n{USAGE}"))?;
        match *flag {
            "--repo" => repos.push((*value).to_string()),
            "--image" => image = Some(*value),
            "--runtime" => runtime = Some(*value),
            _ => return Err(USAGE.to_string()),
        }
    }
    let mut token = zeroize::Zeroizing::new(String::new());
    io::stdin()
        .lock()
        .read_line(&mut token)
        .map_err(|e| e.to_string())?;
    let coding = coding::configure(&repos, image.unwrap_or(""), runtime, &token)?;
    println!(
        "Code changes are on for {}. Restart the runner.",
        coding.repos.join(", ")
    );
    state.coding = Some(coding);
    store::replace(&place.path, &state).map_err(|e| e.to_string())
}

async fn run() -> Result<(), String> {
    let place = store::place();
    let mut state = store::read(&place.path).map_err(|e| {
        format!(
            "could not read {}: {e}; run init first",
            place.path.display()
        )
    })?;
    check_server(&state.server)?;
    if place.writable {
        store::keep_private(&place.path).map_err(|e| e.to_string())?;
    }
    let device = device_key(&state)?;
    let client = api::client();
    let api = Api::new(client.clone(), &state.server, &state.token);
    register(&api, &device).await?;
    let pin = match state.pin.clone() {
        Some(pin) => pin,
        None if place.writable => {
            let pin = approve(&api, &device).await?;
            state.pin = Some(pin.clone());
            store::replace(&place.path, &state).map_err(|e| e.to_string())?;
            pin
        }
        None => return Err("this runner was never approved; run init first".into()),
    };
    let mut reported: Option<bool> = None;
    let mut parked = waiting::Parked::new();
    loop {
        let keys = keys::load(&api, &device, &pin).await;
        if let Err(e) = &keys {
            eprintln!("aquamarine-runner: {e}");
        }
        let runs = keys.is_ok();
        if reported != Some(runs) {
            let sent = api
                .put(
                    "/session/capabilities",
                    &json!({ "runs_workflows": runs, "background": true, "platform": "runner" }),
                )
                .await;
            match sent {
                Ok(_) => reported = Some(runs),
                Err(e) => eprintln!("aquamarine-runner: could not report capabilities: {e}"),
            }
        }
        if let Ok(keys) = &keys {
            if let Err(e) = run_due(&client, &api, keys, state.coding.as_ref()).await {
                eprintln!("aquamarine-runner: {e}");
            }
            if let Err(e) = waiting::apply(&api, keys, &mut parked).await {
                eprintln!("aquamarine-runner: could not apply waiting note changes: {e}");
            }
        }
        tokio::time::sleep(CHECK_EVERY).await;
    }
}

/// Claims and runs each due workflow, one at a time. One another device
/// claimed first is skipped; a claim that fails lapses on the server.
async fn run_due(
    client: &reqwest::Client,
    api: &Api,
    keys: &Keys,
    coding: Option<&store::Coding>,
) -> Result<(), String> {
    let due = api.get("/workflows/due").await.map_err(|e| e.to_string())?;
    for workflow in due.as_array().into_iter().flatten() {
        let Some(id) = workflow.get("id").and_then(Value::as_str) else {
            continue;
        };
        let listed = notes::list(api).await.map_err(|e| e.to_string())?;
        if let Some(version) = notes::missing_key(&listed, keys) {
            // Unclaimed, the run goes to another device or the server.
            return Err(format!(
                "this runner does not hold version {version} of the notes key; \
                 approve it again on a desktop"
            ));
        }
        let claim = match api
            .post(&format!("/workflows/{id}/claim"), &json!({}))
            .await
        {
            Ok(claim) => claim,
            Err(e) if e.status == Some(reqwest::StatusCode::CONFLICT) => continue,
            Err(e) => return Err(e.to_string()),
        };
        run_claimed(client, api, keys, coding, id, &claim, &listed)
            .await
            .map_err(|e| format!("workflow {id}: {e}"))?;
    }
    Ok(())
}

async fn run_claimed(
    client: &reqwest::Client,
    api: &Api,
    keys: &Keys,
    coding: Option<&store::Coding>,
    id: &str,
    claim: &Value,
    listed: &[notes::Listed],
) -> Result<(), String> {
    let error = |e: api::Error| e.to_string();
    let since = claim.get("since").and_then(Value::as_str);
    let batch = notes::since(api, keys, listed, since, Utc::now())
        .await
        .map_err(error)?;
    let context = match claim.get("device_context") {
        Some(reach) if reach.is_object() => notes::context(api, keys, listed, reach)
            .await
            .map_err(error)?,
        _ => notes::Context::default(),
    };
    let opened = notes::sealed_titles(api, keys).await.map_err(error)?;
    let (memory_notes, _) = notes::memory(listed, &opened, &batch, &context.notes, false);
    let mut start = json!({
        "loop": "device",
        "memory_notes": memory_notes,
        "through": batch.through,
        "more": batch.more,
    });
    let ids = context.ids();
    if !ids.is_null() {
        start["context"] = ids;
    }
    // A run the member asked for is started with its id, so that a start
    // whose answer was lost can be sent again: `driver` gets the same offer.
    let asked = claim.get("run_id").and_then(Value::as_str);
    if let Some(run) = asked {
        start["id"] = json!(run);
        start["driver"] = json!(Uuid::new_v4().to_string());
    }
    let mut tries = if asked.is_some() { START_TRIES } else { 1 };
    let offer = loop {
        tries -= 1;
        match api.post(&format!("/workflows/{id}/run"), &start).await {
            Ok(offer) => break offer,
            Err(e) if tries > 0 && e.status.is_none_or(|s| s.is_server_error()) => {
                tokio::time::sleep(START_AGAIN_AFTER).await;
            }
            // The claim lapsed.
            Err(e) if e.status == Some(reqwest::StatusCode::CONFLICT) => return Ok(()),
            Err(e) => return Err(error(e)),
        }
    };
    // It lapsed, and the server or another device made the run.
    if offer.get("repeated").and_then(Value::as_bool) == Some(true) {
        return Ok(());
    }
    let Some(run_id) = offer.get("run_id").and_then(Value::as_str) else {
        return Err("the server started no run".into());
    };
    let text = |key: &str| offer.get(key).and_then(Value::as_str).unwrap_or("");
    let alone = offer.get("alone").and_then(Value::as_bool).unwrap_or(false);
    let (_, memory) = notes::memory(listed, &opened, &batch, &context.notes, alone);
    let zone = text("time_zone")
        .parse::<chrono_tz::Tz>()
        .unwrap_or(chrono_tz::UTC);
    let context = context.prompt();
    let now = agent::now_line(zone, Utc::now().naive_utc());
    let text_for = |instructions: &str| {
        agent::device_run_text(
            instructions,
            since,
            batch.more,
            &batch.notes,
            context.as_ref(),
            memory.as_deref(),
            &now,
        )
    };
    let user_text = text_for(text("instructions"));
    // A workflow's steps, or its one tool, which the runner walks itself.
    let steps: Option<Vec<Step>> = offer
        .get("steps")
        .and_then(|steps| serde_json::from_value(steps.clone()).ok())
        .filter(|steps: &Vec<Step>| !steps.is_empty());
    let mut tools: Vec<Value> = offer
        .get("tools")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if let Some(c) = coding {
        tools.extend(coding::tools(c, &tools));
    }
    let failed = |message: &str| End::failed(message, Failure::said(message));
    let model_free = steps
        .as_ref()
        .is_some_and(|steps| !workflow_steps::needs_model(steps));
    let key = match offer.get("provider_id").and_then(Value::as_str) {
        None if model_free => Ok(ProviderKey::none()),
        None => Err(Some(failed(
            "No AI model is set up. Add one in Settings > Models and tools.",
        ))),
        Some(provider) => match api.get(&format!("/ai/providers/{provider}/key")).await {
            Err(e) if e.status == Some(reqwest::StatusCode::CONFLICT) => Err(None),
            Err(e) => Err(Some(failed(&e.message))),
            Ok(answer) => Ok(ProviderKey::from(answer)),
        },
    };
    let end = match key {
        Err(end) => end,
        Ok(key) => {
            let runner = Runner {
                client,
                api,
                run_id,
                key: &key,
            };
            let system = text("system_prompt");
            if let Some(steps) = &steps {
                let (preamble, prompt) = (text("preamble"), text("instructions"));
                let mut device = coding::WithPulls {
                    runner,
                    coding,
                    pulls: offer.get("pull_requests").unwrap_or(&Value::Null),
                };
                agent::drive_steps(
                    &mut device,
                    &key.kind,
                    &key.model,
                    system,
                    &tools,
                    steps,
                    preamble,
                    prompt,
                    text_for,
                )
                .await
            } else {
                match coding {
                    Some(coding) => {
                        let mut device = coding::WithCoding {
                            runner,
                            coding,
                            requests: 0,
                        };
                        agent::drive(
                            &mut device,
                            &key.kind,
                            &key.model,
                            system,
                            &tools,
                            user_text,
                        )
                        .await
                    }
                    None => {
                        let mut runner = runner;
                        agent::drive(
                            &mut runner,
                            &key.kind,
                            &key.model,
                            system,
                            &tools,
                            user_text,
                        )
                        .await
                    }
                }
            }
        }
    };
    if let Some(end) = end {
        // Already ended, or the server fails it after 15 idle minutes.
        let _ = api
            .post(&format!("/ai/runs/{run_id}/finish"), &end.json())
            .await;
    }
    eprintln!("aquamarine-runner: ran workflow {id} (run {run_id})");
    Ok(())
}
