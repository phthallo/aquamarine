//! The subagents that run in an agent's session, for `aq hook`. Each event is
//! noted in `waits/<id>.subagents` first and all of them are sent together,
//! because the server keeps one report a second and an agent starts several
//! subagents at once.
//!
//! What a subagent does is in the call of the tool that starts it, which doesn't
//! say which one that is. The call's answer does, but often only once the subagent
//! ended. Until then a call and a subagent belong together only when neither
//! could belong to another ([`Noted::settle`]).
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use aquamarine_core::api::client::{Api, Client, Method};
use aquamarine_core::api::private_file;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::sleep;

use crate::waits::{self, Saved};

/// The server's limit.
const MOST: usize = 20;
const APART: u64 = 1_000;
const REPORT: Duration = Duration::from_secs(5);
/// A session that said nothing for this long may have ended without a word.
const KEPT: u64 = 30 * 60 * 1_000;
/// How much later than another an event can be noted that was before it.
const LATE: u64 = 500;
/// A subagent that starts this long after a call may be that of another one, when
/// the call was refused.
const SOON: u64 = 2 * 1_000;

pub enum Change {
    Started {
        id: String,
        kind: String,
    },
    Ended {
        id: String,
    },
    /// The agent calls the tool that starts a subagent, or with `answered` heard
    /// from it.
    Called {
        call: Call,
        answered: bool,
    },
    SessionEnded,
}

/// A call that starts a subagent.
#[derive(Clone, Serialize, Deserialize)]
pub struct Call {
    pub id: String,
    /// The kind that it asks for. Empty when it doesn't say.
    pub kind: String,
    pub description: String,
    /// The subagent that it started, once that is known.
    pub agent: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct One {
    id: String,
    kind: String,
    /// When its last event was, as the hooks of one moment run in any order.
    at: u64,
    ended: bool,
    /// When it first started, or 0 when that wasn't heard.
    #[serde(default)]
    started: u64,
}

#[derive(Serialize, Deserialize)]
struct Made {
    call: Call,
    at: u64,
    answered: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Noted {
    all: Vec<One>,
    #[serde(default)]
    calls: Vec<Made>,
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

/// Whether a call for `asked` can start a subagent of the kind `kind`. The name
/// can differ in its case, and a plugin's kind has the plugin before it.
fn can_be(asked: &str, kind: &str) -> bool {
    let bare = |name: &str| -> String {
        let name = name.rsplit(':').next().unwrap_or(name);
        let letters = name.chars().filter(|c| c.is_alphanumeric());
        letters.flat_map(char::to_lowercase).collect()
    };
    let (asked, kind) = (bare(asked), bare(kind));
    asked.is_empty() || kind.is_empty() || asked == kind
}

/// Whether `call`, which was at `at`, can have started `one`.
fn could(call: &Call, at: u64, one: &One) -> bool {
    can_be(&call.kind, &one.kind) && one.started.saturating_add(LATE) >= at
}

impl Noted {
    fn hear(&mut self, change: &Change, at: u64) {
        if self.heard_at.saturating_add(KEPT) < at {
            if !self.all.is_empty() {
                self.changes += 1;
            }
            self.all.clear();
            self.calls.clear();
        }
        self.heard_at = self.heard_at.max(at);
        // Those that ended are kept, for a start that is heard after the end, and to
        // know one that goes on from one that is new.
        self.all
            .retain(|one| !one.ended || one.at.saturating_add(KEPT) > at);
        let all = &self.all;
        self.calls.retain(|made| {
            made.at.saturating_add(KEPT) > at
                || all
                    .iter()
                    .any(|one| made.call.agent.as_ref() == Some(&one.id))
        });
        let (id, kind, ended) = match change {
            Change::SessionEnded => {
                self.over = at;
                if self.all.iter().any(|one| !one.ended) {
                    self.changes += 1;
                }
                self.all.clear();
                self.calls.clear();
                return;
            }
            Change::Called { call, answered } => {
                if at > self.over {
                    self.call(call, *answered, at);
                }
                return;
            }
            Change::Started { id, kind } => (id, kind.as_str(), false),
            Change::Ended { id } => (id, "", true),
        };
        if at <= self.over {
            return;
        }
        match self.all.iter_mut().find(|one| one.id == *id) {
            Some(one) if one.at > at => {
                if one.started == 0 && !ended {
                    one.started = at;
                    one.kind = kind.to_string();
                }
            }
            Some(one) => {
                if one.ended != ended {
                    self.changes += 1;
                }
                one.at = at;
                one.ended = ended;
                if !ended {
                    one.kind = kind.to_string();
                    if one.started == 0 {
                        one.started = at;
                    }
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
                    started: if ended { 0 } else { at },
                });
            }
        }
    }

    fn call(&mut self, call: &Call, answered: bool, at: u64) {
        let before = self.running();
        if let Some(agent) = &call.agent {
            // It is this call's for certain.
            for made in &mut self.calls {
                if made.call.agent.as_ref() == Some(agent) {
                    made.call.agent = None;
                }
            }
        }
        match self.calls.iter_mut().find(|made| made.call.id == call.id) {
            Some(made) => {
                made.answered |= answered;
                if call.agent.is_some() {
                    made.call.agent.clone_from(&call.agent);
                }
            }
            None => {
                // A subagent that another call was only given can be this one's, when
                // this one is noted late.
                let all = &self.all;
                for made in self.calls.iter_mut().filter(|made| !made.answered) {
                    let its = |one: &&One| made.call.agent.as_ref() == Some(&one.id);
                    if all.iter().find(its).is_some_and(|one| could(call, at, one)) {
                        made.call.agent = None;
                    }
                }
                self.calls.push(Made {
                    call: call.clone(),
                    at,
                    answered,
                });
            }
        }
        if self.running() != before {
            self.changes += 1;
        }
    }

    /// Gives a call its subagent when it can have started no other, and no other
    /// call can have started that one. Two that start together stay apart until
    /// the answers come. Says in how many milliseconds there may be more to
    /// give, as an event that is still to be noted can change it.
    fn settle(&mut self, now: u64) -> Option<u64> {
        let before = self.running();
        let given = |id: &str| {
            let mut calls = self.calls.iter();
            calls.any(|made| made.call.agent.as_deref() == Some(id))
        };
        let new: Vec<&One> = self
            .all
            .iter()
            .filter(|one| one.started > 0 && !given(&one.id))
            .collect();
        let open = |made: &Made| made.call.agent.is_none() && !made.answered;
        let could = |made: &Made, one: &One| could(&made.call, made.at, one);
        let mut pairs = Vec::new();
        let mut wait: Option<u64> = None;
        for (n, made) in self.calls.iter().enumerate().filter(|(_, m)| open(m)) {
            let mut fits = new.iter().filter(|one| could(made, one));
            let (Some(one), None) = (fits.next(), fits.next()) else {
                continue;
            };
            let others = self.calls.iter().filter(|m| open(m) && could(m, one));
            if others.count() > 1 || one.started > made.at.saturating_add(SOON) {
                continue;
            }
            let sure = made.at.max(one.started).saturating_add(LATE);
            if sure <= now {
                pairs.push((n, one.id.clone()));
            } else if sure - now <= LATE {
                // Else the clock went back, and nothing waits for it.
                wait = Some(wait.map_or(sure - now, |wait| wait.min(sure - now)));
            }
        }
        for (n, id) in pairs {
            self.calls[n].call.agent = Some(id);
        }
        if self.running() != before {
            self.changes += 1;
        }
        wait
    }

    /// What the server is told.
    fn running(&self) -> Vec<Value> {
        let running = self.all.iter().filter(|one| !one.ended).take(MOST);
        running
            .map(|one| {
                let mut calls = self.calls.iter();
                let its = calls.find(|made| made.call.agent.as_ref() == Some(&one.id));
                let mut told = json!({ "id": one.id, "kind": one.kind });
                if let Some(made) = its.filter(|made| !made.call.description.is_empty()) {
                    told["description"] = json!(made.call.description);
                }
                told
            })
            .collect()
    }
}

/// Notes `change`, which was at `at`, and sends what runs now, unless another
/// `aq hook` does.
pub async fn tell(client: Client, saved: Saved, change: &Change, at: u64) -> Option<()> {
    let path = waits::subagents(&saved.id);
    let note = |change: Option<&Change>| {
        let _alone = waits::alone().ok()?;
        let mut noted = read(&path);
        if let Some(change) = change {
            noted.hear(change, at);
        }
        let wait = noted.settle(now());
        write(&path, &noted)?;
        Some((noted.changes, wait))
    };
    let (mut mine, mut wait) = note(Some(change))?;
    while let Some(ms) = wait {
        sleep(Duration::from_millis(ms)).await;
        (mine, wait) = note(None)?;
    }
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
    let body = json!({ "subagents": noted.running() });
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

#[cfg(test)]
mod tests {
    use super::*;

    fn start(noted: &mut Noted, id: &str, at: u64) {
        let (id, kind) = (id.to_string(), "Explore".to_string());
        noted.hear(&Change::Started { id, kind }, at);
    }

    fn call(noted: &mut Noted, id: &str, agent: Option<&str>, at: u64) {
        let call = Call {
            id: id.into(),
            kind: "Explore".into(),
            description: format!("does {id}"),
            agent: agent.map(str::to_string),
        };
        let answered = agent.is_some();
        noted.hear(&Change::Called { call, answered }, at);
    }

    fn told(noted: &mut Noted, now: u64) -> Vec<Option<String>> {
        noted.settle(now);
        let all = noted.running();
        all.iter()
            .map(|one| one["description"].as_str().map(str::to_string))
            .collect()
    }

    #[test]
    fn a_description_is_never_on_another_subagent() {
        let mut one = Noted::default();
        call(&mut one, "a", None, 1_000);
        start(&mut one, "1", 1_010);
        assert_eq!(told(&mut one, 1_020), [None]);
        assert_eq!(told(&mut one, 1_600), [Some("does a".into())]);

        // Two together, in any order, until the answers tell them apart.
        let mut two = Noted::default();
        start(&mut two, "1", 1_000);
        call(&mut two, "a", None, 990);
        call(&mut two, "b", None, 1_300);
        start(&mut two, "2", 1_310);
        assert_eq!(told(&mut two, 9_000), [None, None]);
        call(&mut two, "b", Some("1"), 9_100);
        let apart = [Some("does b".into()), Some("does a".into())];
        assert_eq!(told(&mut two, 9_200), apart);

        // A call that was refused, and the subagent of a later one.
        let mut refused = Noted::default();
        call(&mut refused, "a", None, 1_000);
        start(&mut refused, "1", 9_000);
        assert_eq!(told(&mut refused, 9_900), [None]);
        call(&mut refused, "b", None, 8_990);
        assert_eq!(told(&mut refused, 9_900), [None]);

        // The same at once, when the later call is noted last.
        let mut late = Noted::default();
        call(&mut late, "a", None, 1_000);
        start(&mut late, "1", 2_000);
        told(&mut late, 2_600);
        call(&mut late, "b", None, 1_990);
        assert_eq!(told(&mut late, 2_700), [None]);
    }
}
