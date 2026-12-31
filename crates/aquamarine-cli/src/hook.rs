//! `aq hook`: what the hooks of Claude Code and Codex run. It reads an event on
//! standard input and finds the waits of its session. When the agent stops, it
//! looks once for what concerns the agent and has it go on with that. When a
//! subagent starts or ends, it reports those that run, with what they do when it
//! hears the calls that start them. An agent must never fail or hang because of
//! it, so whatever goes wrong it ends with exit 0 and without a word, within
//! [`IN_ALL`].
use std::fs;
use std::io::{self, Read, Write};
use std::os::unix::fs::MetadataExt;
use std::process::ExitCode;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use aquamarine_core::api::client::{Api, Client, Method, client_within, secure_url};
use aquamarine_core::untrusted::invisible;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::task::JoinSet;
use tokio::time::{Instant, timeout_at};

use crate::frame;
use crate::subagents::{self, Call, Change};
use crate::waits::{self, Saved};
use crate::wake;

const IN_ALL: Duration = Duration::from_secs(2);
const CONNECT: Duration = Duration::from_secs(1);
/// The rest is left to say what was printed.
const LOOK: Duration = Duration::from_millis(1_600);
/// Codex cuts a longer text in the middle, where a line of others' text would
/// lose the "| " before it (`hooks/src/output_spill.rs`, 2,500 tokens of 4 bytes).
/// Some are left for [`frame::notice`].
const MAX_BYTES: usize = 9_000;
/// An event holds the agent's last message, so it can be long.
const MAX_INPUT: u64 = 16 * 1024 * 1024;
/// The tool of Claude Code that starts a subagent, and its name in older versions.
const STARTS: [&str; 2] = ["Agent", "Task"];
const MAX_DESCRIPTION: usize = 100;
/// A word of this length with letters and digits can be a key.
const SECRET: usize = 20;

/// Both products send these names. All other fields are ignored.
#[derive(Deserialize)]
struct Event {
    hook_event_name: String,
    session_id: String,
    #[serde(default)]
    stop_hook_active: bool,
    #[serde(default)]
    agent_id: Option<String>,
    #[serde(default)]
    agent_type: Option<String>,
    /// Of a session that starts: "compact" when it only goes on.
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    tool_name: String,
    #[serde(default)]
    tool_use_id: String,
    #[serde(default)]
    tool_input: Value,
    #[serde(default)]
    tool_response: Value,
}

/// A subagent's id. A tool's answer can have it without the prefix of an event's.
fn id_of(id: &str) -> Option<String> {
    let id = id.strip_prefix("agent-").unwrap_or(id);
    (!id.is_empty()).then(|| id.to_string())
}

/// A call's description of its subagent, for members to read: on one line, and
/// empty when a key may be in it, or an address with a name or password.
fn described(text: &str) -> String {
    let shows: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !invisible(*c))
        .collect();
    let long = |also: &'static str, all: &[fn(&u8) -> bool]| {
        shows
            .split(move |c: char| !c.is_ascii_alphanumeric() && !also.contains(c))
            .any(|word| word.len() >= SECRET && all.iter().all(|is| word.as_bytes().iter().any(is)))
    };
    let secret = long("-_", &[u8::is_ascii_digit, u8::is_ascii_alphabetic])
        // Base64, which a path in small letters is not.
        || long(
            "-_+/=",
            &[
                u8::is_ascii_digit,
                u8::is_ascii_lowercase,
                u8::is_ascii_uppercase,
            ],
        );
    // "postgres://ann:pass@host", or without its beginning.
    let signed_in = shows.split_whitespace().any(|word| {
        word.split_once(':')
            .is_some_and(|(_, rest)| rest.contains('@'))
    });
    if secret || signed_in {
        return String::new();
    }
    let words: Vec<&str> = shows.split_whitespace().collect();
    words.join(" ").chars().take(MAX_DESCRIPTION).collect()
}

pub fn run() -> ExitCode {
    let began = Instant::now();
    let at = subagents::now();
    let (done, ended) = mpsc::channel();
    // On its own, as an input that doesn't end or a name that isn't resolved
    // can't be given up.
    std::thread::spawn(move || {
        let _ = hear(began, at);
        let _ = done.send(());
    });
    let _ = ended.recv_timeout(IN_ALL);
    // Not in the middle of what is printed.
    drop(io::stdout().lock());
    ExitCode::SUCCESS
}

fn hear(began: Instant, at: u64) -> Option<()> {
    let mut input = Vec::new();
    io::stdin().take(MAX_INPUT).read_to_end(&mut input).ok()?;
    let event: Event = serde_json::from_slice(&input).ok()?;
    if event.session_id.is_empty() {
        return None;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()?;
    let agent = event.agent_id.as_deref().and_then(id_of);
    let change = match event.hook_event_name.as_str() {
        // Once for each turn. One with `agent_id` is a subagent's, whom no
        // message is for.
        "Stop" if agent.is_none() => {
            let goes_on = !event.stop_hook_active
                && runtime.block_on(stop(&event.session_id, began)).is_some();
            return if goes_on {
                None
            } else {
                wake::start(&event.session_id)
            };
        }
        "SubagentStart" => Change::Started {
            id: agent?,
            kind: event.agent_type.unwrap_or_default(),
        },
        "SubagentStop" => Change::Ended { id: agent? },
        // One with `agent_id` is by a subagent that starts another.
        name @ ("PreToolUse" | "PostToolUse")
            if STARTS.contains(&event.tool_name.as_str()) && !event.tool_use_id.is_empty() =>
        {
            let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
            let answered = name == "PostToolUse";
            let started = event.tool_response["agentId"].as_str().and_then(id_of);
            Change::Called {
                call: Call {
                    id: event.tool_use_id,
                    kind: text(&event.tool_input["subagent_type"]),
                    description: described(&text(&event.tool_input["description"])),
                    agent: started.filter(|_| answered),
                },
                answered,
            }
        }
        "SessionEnd" => {
            wake::end(&event.session_id);
            Change::SessionEnded
        }
        // One that crashed and is resumed has none of its subagents any more.
        "SessionStart" if event.source.as_deref() != Some("compact") => Change::SessionEnded,
        _ => return None,
    };
    runtime.block_on(report(&event.session_id, change, at))
}

/// Tells the server of each wait of `session` which subagents run now.
async fn report(session: &str, change: Change, at: u64) -> Option<()> {
    let change = Arc::new(change);
    let mut told = JoinSet::new();
    let mut client = None;
    for id in waits::of_session(session).ok()? {
        if let Ok(Some(saved)) = waits::read(&id)
            && secure_url(&saved.server)
        {
            let client = client.get_or_insert_with(|| client_within(CONNECT)).clone();
            let change = Arc::clone(&change);
            told.spawn(async move { subagents::tell(client, saved, &change, at).await });
        }
    }
    told.join_all().await;
    Some(())
}

/// Whether what is printed goes nowhere. A standard output that was closed is
/// /dev/null too, as Rust opens it at the start.
fn unread() -> bool {
    let device = |path: &str| fs::metadata(path).map(|meta| meta.rdev()).ok();
    let null = device("/dev/null");
    null.is_some() && device("/dev/fd/1") == null
}

async fn stop(session: &str, began: Instant) -> Option<()> {
    if unread() {
        return None;
    }
    let until = began + LOOK;
    let mut looks = JoinSet::new();
    let ids = waits::of_session(session).ok()?;
    let mut client = None;
    for id in ids {
        // An `aq wait` that runs wakes the agent itself. One that starts now waits
        // for the lock, so that it doesn't tell the same again.
        let Ok(Some(lock)) = waits::hold(&id) else {
            continue;
        };
        if let Ok(Some(saved)) = waits::read(&id)
            && secure_url(&saved.server)
        {
            let client = client.get_or_insert_with(|| client_within(CONNECT)).clone();
            looks.spawn(async move {
                let found = timeout_at(until, look(client, saved)).await.ok()??;
                Some((found, lock))
            });
        }
    }
    let mut text = String::new();
    let mut shown = Vec::new();
    while let Some(found) = looks.join_next().await {
        let Ok(Some(((api, answer, again), lock))) = found else {
            continue;
        };
        let frame = frame::frame(&answer, &again);
        if text.len() + frame.len() <= MAX_BYTES {
            text.push_str(&frame);
            shown.push((api, answer["seen"].clone(), lock));
        } else {
            // Stays unheard, so that command prints it at once.
            text.push_str(&frame::notice(&answer, &again));
        }
    }
    if text.is_empty() {
        return None;
    }
    let decision = json!({ "decision": "block", "reason": text });
    let mut out = io::stdout().lock();
    if began.elapsed() >= IN_ALL {
        return None;
    }
    writeln!(out, "{}", frame::json(&decision)).ok()?;
    out.flush().ok()?;
    drop(out);
    let mut told = JoinSet::new();
    for (api, seen, lock) in shown {
        told.spawn(async move {
            let _lock = lock;
            let seen = json!({ "seen": seen });
            let path = "/channel_waits/seen";
            let _ = api
                .send_within(IN_ALL, Method::POST, path, Some(&seen))
                .await;
        });
    }
    told.join_all().await;
    Some(())
}

/// What concerns the agent now, with the command to wait again.
async fn look(client: Client, saved: Saved) -> Option<(Api, Value, String)> {
    let api = Api::new(client, &saved.server, &saved.key);
    let body = json!({ "seconds": 0 });
    let path = "/channel_waits/look";
    match api.send_within(LOOK, Method::POST, path, Some(&body)).await {
        Ok((_, answer)) => {
            let any = |key: &str| answer[key].as_array().is_some_and(|all| !all.is_empty());
            let named = answer["agent"].is_string() && answer["seen"].is_string();
            (named && (any("messages") || any("your_tasks")))
                .then(|| (api, answer, format!("aq wait {}", saved.id)))
        }
        Err(error) => {
            if error.status.is_some_and(|s| s.as_u16() == 401) {
                let _ = waits::forget(&saved);
            }
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::described;

    #[test]
    fn a_description_with_a_key_or_a_password_is_not_sent() {
        for private in [
            "Test sk-proj-4f9a8b7c6d5e4f3a2b1c",
            "Sign with wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "Check postgres://ann:pass@db.example.com/shop",
            "Log in as ann:pass@db.example.com",
        ] {
            assert_eq!(described(private), "", "{private}");
        }
        let plain = "Read docs/behaviour/ai/channels2.md: 48 replies";
        assert_eq!(described(plain), plain);
    }
}
