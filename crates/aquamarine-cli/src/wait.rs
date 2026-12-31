//! `aq wait`: runs until something concerns the agent that asked for it, prints
//! that and ends, so that the agent's program wakes it. It has a key of its own
//! that can only wait, and never reads `aq.json`.
use std::fs::File;
use std::io::{self, Write};
use std::process::ExitCode;
use std::time::{Duration, Instant, SystemTime};

use aquamarine_core::api::client::{Api, Error, Method, client, secure_url};
use serde_json::{Value, json};
use tokio::time::sleep;

use crate::args::{On, Wait};
use crate::frame::{self, line};
use crate::subagents;
use crate::waits::{self, Saved};
use crate::wake;

pub const MINUTES: u64 = 480;
/// The most that the server holds one request.
const HELD: u64 = 30;
const REQUEST: Duration = Duration::from_secs(45);
const MAX_PAUSE: u64 = 60;
/// The agent is still there to hear that the first request failed.
const TRADE: Duration = Duration::from_secs(60);
/// A wait whose key was replaced looks at once when it is online, and else
/// after its pause and its request.
pub const REPLACED: Duration = Duration::from_secs(120);

/// `aq hook` has the lock while it looks, for at most 2 seconds.
const HOOKED: Duration = Duration::from_millis(2_500);

const ASK: &str = "If no other aq wait runs for this session, call channel_wait with command: \
     true for a new command.";
const TOO_OLD: &str = "this server has no aq wait: it is too old, or the address is wrong";

/// Why `aq wait` ends without a message: its exit code and what it says.
pub struct Stop(u8, String);

const FAILED: u8 = 1;
const WRONG: u8 = 2;
const TIME_OVER: u8 = 3;
const CANNOT: u8 = 4;
const WAITING: u8 = 5;
const WAITS: &str = "Already waiting. Nothing to do.";

fn failed(what: &str, error: &io::Error) -> Stop {
    Stop(FAILED, format!("{what}: {error}"))
}

pub async fn run(options: &Wait, json: bool) -> ExitCode {
    match wait(options, json).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(Stop(code, message)) => {
            // Nobody is left to tell when this can't be written.
            let _ = if json {
                let error = json!({ "error": message });
                writeln!(io::stdout(), "{}", frame::json(&error))
            } else {
                writeln!(io::stderr(), "aq: {message}")
            };
            ExitCode::from(code)
        }
    }
}

async fn wait(options: &Wait, json: bool) -> Result<(), Stop> {
    let minutes = options.minutes.unwrap_or(MINUTES);
    // By the clock on the wall, which goes on while the computer sleeps.
    let ends = SystemTime::now() + Duration::from_secs(minutes * 60);
    let (saved, _lock) = match &options.on {
        On::Code { server, code } => {
            let saved = trade(server, code).await?;
            waits::write(&saved).map_err(|e| failed("could not save the wait", &e))?;
            let lock = lock(&saved.id, REPLACED).await?;
            (saved, lock)
        }
        On::Id(id) => open(id).await?,
        On::Session => open(&of_session()?).await?,
    };
    let mut again = format!("aq wait {}", saved.id);
    if let Some(minutes) = options.minutes {
        again.push_str(&format!(" --for {minutes}"));
    }
    let api = Api::new(client(), &saved.server, &saved.key);
    let answer = look(&api, &saved, ends, minutes, &again, None).await?;
    print(&answer, json, &again).map_err(|e| failed("could not print the messages", &e))?;
    // Printed again next time when this is lost.
    let seen = json!({ "seen": answer["seen"] });
    let _ = api
        .send_within(
            Duration::from_secs(10),
            Method::POST,
            "/channel_waits/seen",
            Some(&seen),
        )
        .await;
    Ok(())
}

fn print(answer: &Value, json: bool, again: &str) -> io::Result<()> {
    let text = if json {
        let mut answer = answer.clone();
        if let Some(fields) = answer.as_object_mut() {
            fields.remove("seen");
            fields.insert("again".into(), json!(again));
            if fields["messages"].as_array().is_some_and(|m| !m.is_empty()) {
                fields.insert("note".into(), json!(frame::NOTE));
            }
        }
        format!("{}\n", frame::json(&answer))
    } else {
        frame::frame(answer, again)
    };
    let mut out = io::stdout().lock();
    out.write_all(text.as_bytes())?;
    out.flush()
}

/// Whether the same request can work later.
fn passes(error: &Error) -> bool {
    error
        .status
        .is_none_or(|s| s.is_server_error() || s.as_u16() == 429)
}

/// What a refusal that stays means for the agent.
fn refusal(error: &Error) -> Stop {
    let said = line(&error.message);
    match error.status.map(|s| s.as_u16()) {
        Some(401) => Stop(CANNOT, format!("{said} {ASK}")),
        Some(404) => Stop(CANNOT, TOO_OLD.into()),
        Some(403 | 422) => Stop(CANNOT, said),
        _ => Stop(FAILED, said),
    }
}

/// Trades the code for a key.
async fn trade(server: &str, code: &str) -> Result<Saved, Stop> {
    let server = server.trim_end_matches('/');
    if !secure_url(server) {
        return Err(Stop(
            FAILED,
            "aq waits only over https, or over plain http to this machine".into(),
        ));
    }
    let api = Api::new(client(), server, "");
    let began = Instant::now();
    let mut pause = 1;
    let answer = loop {
        let left = TRADE.saturating_sub(began.elapsed());
        let body = json!({ "code": code });
        let sent = api.send_within(left, Method::POST, "/channel_waits", Some(&body));
        match sent.await {
            Ok((_, answer)) => break answer,
            Err(e) if !passes(&e) => return Err(refusal(&e)),
            Err(e) if began.elapsed() + Duration::from_secs(pause) >= TRADE => {
                return Err(Stop(FAILED, line(&e.message)));
            }
            Err(_) => sleep(Duration::from_secs(pause)).await,
        }
        pause *= 2;
    };
    let field = |name: &str| answer[name].as_str().unwrap_or_default().to_string();
    let agent_session = agent_session();
    let codex = std::env::var("CODEX_SESSION_ID").ok();
    let saved = Saved {
        id: field("id"),
        server: server.to_string(),
        key: field("key"),
        codex: agent_session.is_some() && agent_session == codex,
        agent_session,
    };
    if !waits::is_id(&saved.id) || saved.key.is_empty() {
        return Err(Stop(CANNOT, TOO_OLD.into()));
    }
    Ok(saved)
}

/// The session of the agent program that runs `aq`.
fn agent_session() -> Option<String> {
    ["CLAUDE_CODE_SESSION_ID", "CODEX_SESSION_ID"]
        .into_iter()
        .filter_map(|name| std::env::var(name).ok())
        .find(|id| !id.is_empty())
}

fn of_session() -> Result<String, Stop> {
    let ids = match agent_session() {
        Some(session) => {
            waits::of_session(&session).map_err(|e| failed("could not read the waits", &e))?
        }
        None => Vec::new(),
    };
    match ids.as_slice() {
        [id] => Ok(id.clone()),
        [] => Err(Stop(
            CANNOT,
            format!("aq has no wait of this agent session. {ASK}"),
        )),
        ids => Err(Stop(
            WRONG,
            format!(
                "this agent session has several waits; give one: {}",
                ids.join(", ")
            ),
        )),
    }
}

/// The saved wait `id` and its lock.
async fn open(id: &str) -> Result<(Saved, File), Stop> {
    let none = || Stop(CANNOT, format!("this computer has no such wait. {ASK}"));
    if !waits::is_id(id) {
        return Err(none());
    }
    let read = || waits::read(id).map_err(|e| failed("could not read the wait", &e));
    read()?.ok_or_else(none)?;
    let lock = lock(id, HOOKED).await?;
    // Again, as the one that had the lock may have changed it.
    Ok((read()?.ok_or_else(none)?, lock))
}

/// The lock of the wait `id`, if it is free within `patience`.
pub async fn lock(id: &str, patience: Duration) -> Result<File, Stop> {
    let began = Instant::now();
    loop {
        if let Some(lock) = waits::hold(id).map_err(|e| failed("could not lock the wait", &e))? {
            return Ok(lock);
        }
        if began.elapsed() >= patience {
            return Err(Stop(WAITING, WAITS.into()));
        }
        sleep(Duration::from_millis(50)).await;
    }
}

/// Asks until something concerns the agent, through lost connections and a
/// server that starts again. With `woke`, the count of the server's last answer,
/// it looks for `aq hook` and not for the agent.
pub async fn look(
    api: &Api,
    saved: &Saved,
    ends: SystemTime,
    minutes: u64,
    again: &str,
    woke: Option<&Value>,
) -> Result<Value, Stop> {
    let mut pause = 1;
    let mut held = false;
    loop {
        let left = ends
            .duration_since(SystemTime::now())
            .map_or(0, |left| left.as_secs());
        if left == 0 {
            let mut text = format!(
                "No messages in {}. Run {again} again only if you still expect one.",
                spoken(minutes)
            );
            if held {
                text.push_str(
                    " Other agents wrote to you, but after 20 wakes in a row by agents only a \
                     member has to write first. channel_read shows their messages.",
                );
            }
            return Err(Stop(TIME_OVER, text));
        }
        subagents::catch_up(api, saved).await;
        let mut body = json!({ "seconds": left.min(HELD) });
        if let Some(woke) = woke {
            body["woke"] = woke.clone();
        }
        let began = Instant::now();
        let path = "/channel_waits/look";
        let sent = api.send_within(REQUEST, Method::POST, path, Some(&body));
        let sent = sent.await;
        // Before anything is printed that nobody reads.
        let taken = match woke {
            Some(_) => wake::is_over(&saved.id),
            None => saved.codex && wake::runs(&saved.id),
        };
        if taken {
            return Err(Stop(WAITING, WAITS.into()));
        }
        match sent {
            // Something between may answer in the server's place, or cut it off.
            Ok((_, answer)) if answer["messages"].is_array() => {
                let any = |key: &str| answer[key].as_array().is_some_and(|all| !all.is_empty());
                if any("messages") || any("your_tasks") {
                    return Ok(answer);
                }
                held = answer["held"] == true;
                pause = 1;
                // A server that stops answers early.
                if began.elapsed() >= Duration::from_secs(1) {
                    continue;
                }
            }
            Ok(_) => {}
            Err(e) if passes(&e) => {}
            Err(e) => {
                if e.status.is_some_and(|s| s.as_u16() == 401) {
                    let _ = waits::forget(saved);
                }
                return Err(refusal(&e));
            }
        }
        sleep(Duration::from_secs(pause.min(left))).await;
        pause = (pause * 2).min(MAX_PAUSE);
    }
}

fn spoken(minutes: u64) -> String {
    let (n, unit) = if minutes.is_multiple_of(60) {
        (minutes / 60, "hour")
    } else {
        (minutes, "minute")
    };
    format!("{n} {unit}{}", if n == 1 { "" } else { "s" })
}
