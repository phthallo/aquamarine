//! The subagents that run in an agent's session, for `aq hook`. Each event is
//! noted in `waits/<id>.subagents` first and all of them are sent together,
//! because the server keeps one report a second and an agent starts several
//! subagents at once.
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aquamarine_core::api::client::{Api, Client, Method};
use aquamarine_core::api::private_file;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::time::sleep;

use crate::waits::{self, Saved};

/// The server's limit.
const MOST: usize = 20;
const APART: u64 = 1_000;
const REPORT: Duration = Duration::from_secs(5);
/// A session that said nothing for this long may have ended without a word.
const KEPT: u64 = 30 * 60 * 1_000;
/// How long the end of a subagent is known, for a start that comes after it.
const ENDED: u64 = 60 * 1_000;

pub enum Change {
    Started { id: String, kind: String },
    Ended { id: String },
    SessionEnded,
}

#[derive(Serialize, Deserialize)]
struct One {
    id: String,
    kind: String,
    /// When its last event was, as the hooks of one moment run in any order.
    at: u64,
    ended: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Noted {
    all: Vec<One>,
    /// When the session ended.
    over: u64,
    heard_at: u64,
    /// Counts the changes, and how many of them the server has.
    changes: u64,
    sent: u64,
    sent_at: u64,
}

fn read(path: &Path) -> Noted {
    private_file::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(path: &Path, noted: &Noted) -> Option<()> {
    private_file::replace(path, serde_json::to_vec(noted).ok()?).ok()
}

pub fn now() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |since| {
        u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
    })
}

impl Noted {
    fn hear(&mut self, change: &Change, at: u64) {
        if self.heard_at.saturating_add(KEPT) < at && !self.all.is_empty() {
            self.all.clear();
            self.changes += 1;
        }
        self.heard_at = self.heard_at.max(at);
        self.all
            .retain(|one| !one.ended || one.at.saturating_add(ENDED) > at);
        let (id, kind, ended) = match change {
            Change::SessionEnded => {
                self.over = at;
                if self.all.iter().any(|one| !one.ended) {
                    self.changes += 1;
                }
                self.all.clear();
                return;
            }
            Change::Started { id, kind } => (id, kind.as_str(), false),
            Change::Ended { id } => (id, "", true),
        };
        if at <= self.over {
            return;
        }
        match self.all.iter_mut().find(|one| one.id == *id) {
            Some(one) if one.at > at => {}
            Some(one) => {
                if one.ended != ended {
                    self.changes += 1;
                }
                one.at = at;
                one.ended = ended;
                if !ended {
                    one.kind = kind.to_string();
                }
            }
            None => {
                if !ended {
                    self.changes += 1;
                }
                self.all.push(One {
                    id: id.clone(),
                    kind: kind.to_string(),
                    at,
                    ended,
                });
            }
        }
    }
}

/// Notes `change`, which was at `at`, and sends what runs now, unless another
/// `aq hook` does.
pub async fn tell(client: Client, saved: Saved, change: &Change, at: u64) -> Option<()> {
    let path = waits::subagents(&saved.id);
    let mine = {
        let _alone = waits::alone().ok()?;
        let mut noted = read(&path);
        noted.hear(change, at);
        write(&path, &noted)?;
        noted.changes
    };
    // One at a time, in the order of the changes.
    let _sending = loop {
        if let Some(lock) = waits::hold_reports(&saved.id).ok()? {
            break lock;
        }
        sleep(Duration::from_millis(20)).await;
    };
    let before = read(&path);
    if before.sent >= mine {
        return None;
    }
    let api = Api::new(client, &saved.server, &saved.key);
    send(&api, &saved, &path, before.sent_at).await
}

/// Sends what an `aq hook` that had to end could not. `aq wait` does this before
/// each look, as no event may come after the last end of a subagent.
pub async fn catch_up(api: &Api, saved: &Saved) -> Option<()> {
    let _sending = waits::hold_reports(&saved.id).ok()??;
    let path = waits::subagents(&saved.id);
    let noted = read(&path);
    if noted.sent >= noted.changes {
        return None;
    }
    send(api, saved, &path, noted.sent_at).await
}

/// Sends what runs now, once the last report was long enough ago.
async fn send(api: &Api, saved: &Saved, path: &Path, sent_at: u64) -> Option<()> {
    let since = now().saturating_sub(sent_at);
    sleep(Duration::from_millis(APART.saturating_sub(since))).await;
    // With what came in the meantime.
    let noted = read(path);
    let running = noted.all.iter().filter(|one| !one.ended).take(MOST);
    let running: Vec<_> = running
        .map(|one| json!({ "id": one.id, "kind": one.kind }))
        .collect();
    let body = json!({ "subagents": running });
    let route = "/channel_waits/subagents";
    let sent = api
        .send_within(REPORT, Method::POST, route, Some(&body))
        .await;
    let refused = sent.as_ref().err().and_then(|e| e.status);
    let refused = refused.map(|s| s.as_u16());
    if refused == Some(401) {
        let _ = waits::forget(saved);
        return None;
    }
    let _alone = waits::alone().ok()?;
    let mut now_noted = read(path);
    now_noted.sent_at = now();
    // An agent that may not report, or an older server, is not asked again and again.
    if sent.is_ok() || matches!(refused, Some(403 | 404)) {
        now_noted.sent = noted.changes;
    }
    write(path, &now_noted)
}
