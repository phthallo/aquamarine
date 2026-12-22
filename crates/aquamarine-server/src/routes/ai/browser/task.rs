//! A browser task's course, apart from the database: what the Task tab's
//! messages change, which action goes out next, and when the task ends. The
//! Task tab is not trusted: what it says is checked against the choices the
//! member made and what the server sent.
use std::collections::HashSet;

use aquamarine_core::agent::{BROWSER_MINUTES, BROWSER_STEPS, BROWSER_TABS, Call as ModelCall};
use aquamarine_core::untrusted;
use chrono::{NaiveDateTime, TimeDelta};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::progress::Progress;
use super::protocol::{self, address, site};

/// How long after its last beat a stream still counts as open.
pub(super) const STREAM_LOST: TimeDelta = TimeDelta::seconds(30);
/// How long a start link works, and a paused task waits.
pub(super) const WAIT: TimeDelta = TimeDelta::hours(24);
/// Longer than planning can take: its job is gone.
const PLANNING: TimeDelta = TimeDelta::hours(1);
pub(super) const MAX_SITES: usize = 20;
/// Actions one answer of the model may ask for.
const MAX_CALLS: usize = 20;
const SUMMARY_CHARS: usize = 1_000;
pub(super) const TITLE_CHARS: usize = 80;
const LABEL_CHARS: usize = 120;

pub(super) const BROKEN_RULE: &str = "The browser extension did something that this task does not allow, so \
     the task was stopped.";
const NO_STEPS: &str = "The task has used all its steps, so no page can be opened or read any \
     more. Save the cards you have the figures for, then finish.";

text_column! {
    /// Where a browser task stands.
    Phase {
        // The model proposes the sites.
        Planning = "planning",
        // The start link waits for the member's browser.
        Ready = "ready",
        Active = "active",
        Ended = "ended",
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reason {
    Finished,
    Stopped,
    StepLimit,
    TimeLimit,
    PausedTooLong,
    Failed,
}

impl Reason {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Finished => "finished",
            Self::Stopped => "stopped",
            Self::StepLimit => "step_limit",
            Self::TimeLimit => "time_limit",
            Self::PausedTooLong => "paused_too_long",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, PartialEq)]
pub(super) struct Ending {
    pub reason: Reason,
    /// The model's summary, or why the task failed.
    pub said: Option<String>,
}

impl Ending {
    pub(super) fn of(reason: Reason) -> Self {
        Self { reason, said: None }
    }

    pub(super) fn failed(error: impl Into<String>) -> Self {
        Self {
            reason: Reason::Failed,
            said: Some(error.into()),
        }
    }
}

/// How a message from the Task tab was taken.
#[derive(Debug, PartialEq)]
pub(super) enum Taken {
    Yes,
    /// It names an action that this task never sent.
    Unknown,
    Ends(Ending),
    /// It reports something the member's choices rule out.
    Broken,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub(super) struct Site {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub ticked: bool,
}

/// One tool call of the model's last answer.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Call {
    /// The model's own id for it.
    id: Value,
    name: String,
    input: Value,
    note: Option<String>,
    /// The id it was sent to the Task tab under, while it waits for a result.
    action: Option<String>,
    result: Option<Value>,
}

impl Call {
    fn in_flight(&self) -> bool {
        self.action.is_some() && self.result.is_none()
    }

    fn opens_tab(&self) -> bool {
        self.name == "open" && self.input.get("tab").is_none()
    }
}

/// A question the Task tab shows and only the member can answer there.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Waiting {
    /// The action's own id for a question that comes without
    /// `approval_asked`.
    approval: String,
    action: String,
    kind: String,
    site: Option<String>,
    label: Option<String>,
    total: Option<String>,
    at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Approved {
    action: String,
    kind: String,
}

/// What `browser_tasks.state` holds. Times are milliseconds since 1970.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct State {
    pub title: String,
    pub sites: Vec<Site>,
    /// The sites the member allowed, as the Task tab last said.
    allowed: Vec<String>,
    skipped: Vec<String>,
    /// The member's choices; none before `ready`.
    permissions: Value,
    /// This server's own hosts, which a task never opens.
    pub own: Vec<String>,
    paused_by: Option<String>,
    paused_since: Option<i64>,
    worked_ms: i64,
    clock_from: Option<i64>,
    /// The job that asks the model for the next actions.
    pub thinking: Option<Uuid>,
    calls: Vec<Call>,
    answered: Vec<String>,
    tabs: Vec<String>,
    steps: i64,
    /// The steps are used up and the model was told so.
    last_turn: bool,
    waiting: Vec<Waiting>,
    approved: Vec<Approved>,
    pub canvas_id: Option<Uuid>,
    pub page_id: Option<Uuid>,
    pub findings: Vec<Value>,
    progress: Progress,
    ended_reason: Option<String>,
}

impl State {
    /// The sites and choices the task starts with, for the model.
    pub(super) fn choices(&self) -> String {
        let mut allowed = self.allowed.clone();
        allowed.sort();
        let listed: Vec<&str> = self
            .sites
            .iter()
            .filter(|s| address(&s.url).is_some_and(|url| allowed.contains(&site(&url))))
            .map(|s| s.url.as_str())
            .collect();
        let others = if self.permissions["sites"] == "any" {
            "You may open other sites when the task needs them."
        } else {
            "The member is asked before another site opens."
        };
        let pay = if self.permissions["pay"] == "ask" {
            "The member is asked before any payment."
        } else {
            "You can't pay for anything."
        };
        format!(
            "Sites they allowed: {}. Start at: {}. {others} {pay}",
            allowed.join(", "),
            listed.join(" ")
        )
    }
}

pub(super) struct Task {
    pub run: Uuid,
    pub user: Uuid,
    pub account: Uuid,
    pub phase: Phase,
    pub session: Option<Uuid>,
    pub key_digest: Option<String>,
    pub start_expires_at: Option<NaiveDateTime>,
    pub stream: Option<Uuid>,
    pub stream_seen_at: Option<NaiveDateTime>,
    pub events: i64,
    pub created_at: NaiveDateTime,
    pub state: State,
    pub todo: Todo,
}

/// What a change to a task leaves to be written with it.
#[derive(Default)]
pub(super) struct Todo {
    pub events: Vec<(&'static str, Value)>,
    /// Pause events the Task tab has not had are no longer true.
    pub drop_pauses: bool,
    /// Results for the model's last answer, complete.
    pub results: Vec<Value>,
    /// `(address, text)` of each page read.
    pub reads: Vec<(String, String)>,
    /// The page text the results hold came from outside.
    pub outside: bool,
    /// Ask the model for the next actions.
    pub think: Option<Uuid>,
}

pub(super) fn ms(at: NaiveDateTime) -> i64 {
    at.and_utc().timestamp_millis()
}

pub(super) fn cut(text: &str, chars: usize) -> String {
    text.chars().take(chars).collect()
}

impl Task {
    /// The Task tab's stream is open.
    pub(super) fn alive(&self, now: NaiveDateTime) -> bool {
        self.stream.is_some()
            && self
                .stream_seen_at
                .is_some_and(|at| now - at <= STREAM_LOST)
    }

    /// Actions may go out: started, not paused, and the Task tab listens.
    pub(super) fn runs(&self, now: NaiveDateTime) -> bool {
        self.phase == Phase::Active && self.state.paused_by.is_none() && self.alive(now)
    }

    /// Working time counts, which waiting for the member does not.
    fn works(&self, now: NaiveDateTime) -> bool {
        self.runs(now) && self.state.waiting.is_empty()
    }

    /// Adds the time since the clock was last set. Called before any change.
    pub(super) fn stop_clock(&mut self, now: NaiveDateTime) {
        if let Some(from) = self.state.clock_from.take() {
            let until = if self.alive(now) {
                now
            } else {
                self.stream_seen_at.unwrap_or(now)
            };
            self.state.worked_ms += (ms(until) - from).max(0);
        }
    }

    pub(super) fn start_clock(&mut self, now: NaiveDateTime) {
        self.state.clock_from = self.works(now).then(|| ms(now));
    }

    /// Since when nothing can happen without the member.
    fn idle_since(&self, now: NaiveDateTime) -> Option<i64> {
        let state = &self.state;
        let lost = (!self.alive(now))
            .then(|| self.stream_seen_at.map(ms))
            .flatten();
        state
            .waiting
            .iter()
            .map(|w| w.at)
            .chain(state.paused_since)
            .chain(lost)
            .min()
    }

    /// Why the task is over by the clock, if it is.
    pub(super) fn due(&self, now: NaiveDateTime) -> Option<Ending> {
        match self.phase {
            Phase::Planning => (now - self.created_at > PLANNING)
                .then(|| Ending::failed("The task could not be planned. Try again.")),
            Phase::Ready => self
                .start_expires_at
                .is_some_and(|at| at <= now)
                .then(|| Ending::of(Reason::PausedTooLong)),
            Phase::Active if self.state.worked_ms >= BROWSER_MINUTES * 60_000 => {
                Some(Ending::of(Reason::TimeLimit))
            }
            Phase::Active => self
                .idle_since(now)
                .is_some_and(|since| since <= ms(now - WAIT))
                .then(|| Ending::of(Reason::PausedTooLong)),
            Phase::Ended => None,
        }
    }

    pub(super) fn pause(&mut self, by: &str, now: NaiveDateTime) {
        if self.state.paused_by.is_none() {
            self.state.paused_by = Some(by.to_string());
            self.state.paused_since = Some(ms(now));
        }
    }

    fn unpause(&mut self) {
        self.state.paused_by = None;
        self.state.paused_since = None;
        self.todo.events.retain(|(name, _)| *name != "pause");
        self.todo.drop_pauses = true;
    }

    /// Pauses for the member in Aquamarine, and tells the Task tab.
    pub(super) fn pause_here(&mut self, now: NaiveDateTime) {
        if self.state.paused_by.is_none() {
            self.pause("aquamarine", now);
            self.todo.events.push(("pause", json!({})));
        }
    }

    /// The ids of actions the Task tab has yet to answer.
    pub(super) fn unanswered(&self) -> Vec<String> {
        let calls = self.state.calls.iter().filter(|c| c.in_flight());
        calls.filter_map(|c| c.action.clone()).collect()
    }

    /// Forgets everything only a running task needs, page text included.
    pub(super) fn close(&mut self, reason: Reason) {
        let state = &mut self.state;
        self.phase = Phase::Ended;
        self.stream = None;
        state.progress.close();
        *state = State {
            title: std::mem::take(&mut state.title),
            sites: std::mem::take(&mut state.sites),
            progress: std::mem::take(&mut state.progress),
            steps: state.steps,
            ended_reason: Some(reason.as_str().into()),
            ..State::default()
        };
        self.todo = Todo::default();
    }

    /// The task as the Task tab reads it.
    pub(super) fn json(&self, request: &str) -> Value {
        json!({
            "id": self.run.to_string(),
            "title": self.state.title,
            "request": request,
            "sites": self.state.sites,
        })
    }

    /// The word `GET /browser/tasks/:id` answers, or none while the sites
    /// are being planned.
    pub(super) fn stands(&self, now: NaiveDateTime) -> Option<&'static str> {
        Some(match self.phase {
            _ if self.due(now).is_some() => "ended",
            Phase::Planning => return None,
            Phase::Ready => "ready",
            Phase::Active if self.runs(now) => "running",
            Phase::Active => "paused",
            Phase::Ended => "ended",
        })
    }

    /// The task as the member's app shows it beside its run.
    pub(super) fn info(&self, now: NaiveDateTime) -> Value {
        let state = &self.state;
        let waiting: Vec<Value> = state
            .waiting
            .iter()
            .map(|w| json!({ "kind": w.kind, "site": w.site, "label": w.label, "total": w.total }))
            .collect();
        let stands = self.stands(now).unwrap_or("planning");
        json!({
            "state": stands,
            "title": state.title,
            "sites": self.site_rows(now),
            "steps": state.steps,
            "step_limit": BROWSER_STEPS,
            "waiting": waiting,
            "paused_by": state.paused_by,
            "start_path": (stands != "ended").then(|| format!("/browser/start/{}", self.run)),
            "connected": self.alive(now),
            "ended_reason": state.ended_reason,
        })
    }

    /// The sites with how far the task is on each. `state` is null on one
    /// that is not worked on: not allowed, skipped, or never reached.
    fn site_rows(&self, now: NaiveDateTime) -> Vec<Value> {
        let state = &self.state;
        let progress = &state.progress;
        let active = matches!(self.stands(now), Some("running" | "paused"));
        let in_flight = || state.calls.iter().filter(|c| c.in_flight());
        let asked: Vec<String> = state
            .waiting
            .iter()
            .filter_map(|w| {
                let named = w.site.as_deref().and_then(protocol::named_site);
                named.filter(|host| self.lists(host)).or_else(|| {
                    in_flight()
                        .find(|c| c.action.as_deref() == Some(&w.action))
                        .and_then(|c| self.site_of(c))
                })
            })
            .collect();
        let mut current: Vec<String> = in_flight().filter_map(|c| self.site_of(c)).collect();
        if current.is_empty() {
            current.extend(progress.at.clone());
        }
        let stands = |host: &String| {
            if active && asked.contains(host) {
                Some("waiting")
            } else if active && current.contains(host) {
                Some("now")
            } else if progress.worked(host) {
                Some("done")
            } else {
                let left = active
                    && self.allows(host)
                    && !state.skipped.contains(host)
                    && !progress.unopened(host);
                left.then_some("next")
            }
        };
        let row = |listed: &Site| {
            let host = address(&listed.url).map(|url| site(&url))?;
            let mut row = json!(listed);
            row["state"] = json!(stands(&host));
            row["step"] = json!(progress.step(&host));
            row["site"] = json!(host);
            Some(row)
        };
        state.sites.iter().filter_map(row).collect()
    }

    fn lists(&self, host: &str) -> bool {
        self.state
            .sites
            .iter()
            .any(|s| address(&s.url).is_some_and(|url| site(&url) == host))
    }

    /// The site a call is for.
    fn site_of(&self, call: &Call) -> Option<String> {
        if call.name == "open" {
            return call.input["url"]
                .as_str()
                .and_then(address)
                .map(|url| site(&url));
        }
        let progress = &self.state.progress;
        match call.input["tab"].as_str() {
            Some(tab) => progress.site_of(tab).map(str::to_string),
            None if call.name == "ask_member" => progress.at.clone(),
            None => None,
        }
    }

    fn allows(&self, host: &str) -> bool {
        self.state.allowed.iter().any(|allowed| allowed == host)
            || (self.state.permissions["sites"] == "any" && !protocol::is_private(host))
    }

    /// Takes the model's answer. A turn without a browser action still uses
    /// a step, so that a model that only talks to itself comes to an end.
    pub(super) fn take_calls(
        &mut self,
        calls: Vec<ModelCall>,
        text: &str,
        mut local: impl FnMut(&mut State, &ModelCall) -> Option<Value>,
    ) {
        let state = &mut self.state;
        state.thinking = None;
        let mut acts = false;
        let mut taken: Vec<Call> = Vec::new();
        for (i, mut call) in calls.into_iter().enumerate() {
            let result = if i >= MAX_CALLS {
                Some(refusal(
                    &call.id,
                    "Too many calls in one answer. Send this one again.",
                ))
            } else {
                local(state, &call)
            };
            acts |= result.is_none();
            let note = call
                .input
                .as_object_mut()
                .and_then(|input| input.remove("note"))
                .and_then(|note| note.as_str().map(|note| cut(note.trim(), 80)))
                .filter(|note| !note.is_empty());
            taken.push(Call {
                id: call.id,
                name: call.name,
                input: call.input,
                note,
                action: None,
                result,
            });
        }
        if taken.is_empty() {
            taken.push(Call {
                id: Value::Null,
                name: "finish".into(),
                input: json!({ "summary": cut(text.trim(), SUMMARY_CHARS) }),
                note: None,
                action: None,
                result: None,
            });
        } else if !acts {
            state.steps += 1;
        }
        state.calls = taken;
    }

    /// Sends what can be sent and asks the model when it has nothing left.
    /// Answers how the task ends when it does here.
    pub(super) fn advance(&mut self, now: NaiveDateTime) -> Option<Ending> {
        while self.runs(now) {
            if self.state.calls.is_empty() {
                if self.state.thinking.is_none() {
                    let token = Uuid::new_v4();
                    self.state.thinking = Some(token);
                    self.todo.think = Some(token);
                }
                return None;
            }
            if self.state.calls.iter().all(|c| c.result.is_some()) {
                self.collect_results();
                if self.state.steps >= BROWSER_STEPS {
                    if self.state.last_turn {
                        return Some(Ending::of(Reason::StepLimit));
                    }
                    self.state.last_turn = true;
                }
                continue;
            }
            let next = self
                .state
                .calls
                .iter()
                .position(|c| c.action.is_none() && c.result.is_none())?;
            let busy = self.state.calls.iter().filter(|c| c.in_flight()).count();
            let beside = self.state.calls[next].opens_tab()
                && self
                    .state
                    .calls
                    .iter()
                    .filter(|c| c.in_flight())
                    .all(Call::opens_tab)
                && self.state.tabs.len() + busy < BROWSER_TABS;
            if busy > 0 && !beside {
                return None;
            }
            if self.state.last_turn && self.state.calls[next].name == "finish" {
                return Some(Ending {
                    reason: Reason::StepLimit,
                    said: summary(&self.state.calls[next].input),
                });
            }
            if let Err(why) = self.check(next) {
                let call = &mut self.state.calls[next];
                call.result = Some(refusal(&call.id, &why));
                continue;
            }
            self.send(next, now);
        }
        None
    }

    fn collect_results(&mut self) {
        let state = &mut self.state;
        let mut results: Vec<Value> = std::mem::take(&mut state.calls)
            .into_iter()
            .filter_map(|c| c.result)
            .collect();
        let steps = (BROWSER_STEPS - state.steps).max(0);
        let minutes = (BROWSER_MINUTES - state.worked_ms / 60_000).max(0);
        if let Some(last) = results.last_mut() {
            let said = last["content"].as_str().unwrap_or_default();
            let mut said = format!("{said}\n\nLeft: {steps} steps, {minutes} minutes.");
            if steps == 0 {
                said = format!("{said} {NO_STEPS}");
            } else if steps <= 8 || minutes <= 3 {
                said.push_str(" Save the cards you have the figures for now.");
            }
            last["content"] = json!(said);
        }
        self.todo.results.extend(results);
        // Only the last answer's actions can still be named by the Task tab.
        let recent = state.answered.len().saturating_sub(200);
        state.answered.drain(..recent);
    }

    /// Whether the server sends a call at all, whatever the Task tab would
    /// say to it.
    fn check(&self, index: usize) -> Result<(), String> {
        let call = &self.state.calls[index];
        if !protocol::arguments_fit(&call.name, &call.input) {
            return Err(protocol::error_text("bad_arguments"));
        }
        if self.state.steps >= BROWSER_STEPS && call.name != "finish" {
            return Err(NO_STEPS.into());
        }
        match call.name.as_str() {
            "open" => {
                let sent = call.input["url"].as_str().unwrap_or_default();
                let url = address(sent).ok_or_else(|| protocol::error_text("bad_address"))?;
                let host = site(&url);
                if self.state.own.contains(&protocol::authority(&url)) {
                    return Err(protocol::error_text("site_refused"));
                }
                if self.state.skipped.contains(&host) {
                    return Err(protocol::error_text("site_skipped"));
                }
                if protocol::has_card(sent) {
                    return Err("bad_arguments: The address holds a card number".into());
                }
                if call.opens_tab() && self.state.tabs.len() >= BROWSER_TABS {
                    return Err(protocol::error_text("too_many_tabs"));
                }
            }
            "fill" if protocol::has_card(call.input["text"].as_str().unwrap_or_default()) => {
                return Err(protocol::error_text("secret_field"));
            }
            "ask_member" => {
                let said = std::iter::once(&call.input["question"])
                    .chain(call.input["choices"].as_array().into_iter().flatten())
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("\n");
                let question = call.input["about"] == "question";
                if question && protocol::asks_for_secret(&said) {
                    return Err(
                        "refused: Never ask for a password, a card number or a code. Use \
                                sign_in, or ask_member about bot_check or code."
                            .into(),
                    );
                }
                if !question && call.input.get("tab").is_none() {
                    return Err(protocol::error_text("bad_arguments"));
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn send(&mut self, index: usize, now: NaiveDateTime) {
        let call = &self.state.calls[index];
        if let Some(url) = call.input["url"].as_str().and_then(address)
            && !self.allows(&site(&url))
        {
            self.propose_site(url.as_str());
        }
        let id = Uuid::new_v4().simple().to_string();
        if self.state.calls[index].name != "finish" {
            self.state.steps += 1;
        }
        let call = &mut self.state.calls[index];
        let mut data = json!({
            "id": id,
            "step": self.state.steps.max(1),
            "name": call.name,
            "arguments": call.input,
        });
        if let Some(note) = &call.note {
            data["note"] = json!(note);
        }
        // The Task tab shows these as a question without `approval_asked`.
        let question = match call.name.as_str() {
            "ask_member" => Some(("question", call.input["question"].as_str())),
            "sign_in" => Some(("sign_in", None)),
            _ => None,
        };
        if let Some((kind, label)) = question {
            self.state.waiting.push(Waiting {
                approval: id.clone(),
                action: id.clone(),
                kind: kind.into(),
                site: None,
                label: label.map(|label| shown(&cut(label, LABEL_CHARS))),
                total: None,
                at: ms(now),
            });
        }
        call.action = Some(id);
        self.todo.events.push(("action", data));
    }

    /// Adds a site found on the way to the list in the Task tab, unticked.
    fn propose_site(&mut self, url: &str) {
        let host = address(url).map(|url| site(&url));
        let listed = self.state.sites.iter();
        let mut listed = listed.map(|s| address(&s.url).map(|url| site(&url)));
        if self.state.sites.len() >= MAX_SITES || listed.any(|known| known == host) {
            return;
        }
        let found = Site {
            url: url.to_string(),
            note: None,
            ticked: false,
        };
        self.todo.events.push(("site", json!(found)));
        self.state.sites.push(found);
    }

    /// Takes a message that fits the schema.
    pub(super) fn take(&mut self, message: &Value, now: NaiveDateTime) -> Taken {
        let text = |key: &str| message[key].as_str().unwrap_or_default();
        match text("type") {
            kind @ ("ready" | "permissions") => {
                let sites = message["sites"].as_array().into_iter().flatten();
                let allowed: HashSet<String> = sites
                    .filter_map(|host| protocol::named_site(host.as_str()?))
                    .collect();
                self.state.allowed = allowed.into_iter().collect();
                self.state.permissions = message["permissions"].clone();
                if kind == "ready" {
                    self.unpause();
                }
            }
            "pause" => self.pause(text("reason"), now),
            // Before `ready` there is nothing to resume.
            "resume" if self.state.permissions.is_object() => self.unpause(),
            "stop" => return Taken::Ends(Ending::of(Reason::Stopped)),
            "site_skipped" => {
                if let Some(host) = protocol::named_site(text("site"))
                    && !self.state.skipped.contains(&host)
                {
                    self.state.skipped.push(host);
                }
            }
            "approval_asked" => return self.asked(message, now),
            "approval_answered" => {
                let approval = text("approval");
                let waiting = &mut self.state.waiting;
                if let Some(at) = waiting.iter().position(|w| w.approval == approval) {
                    let asked = waiting.remove(at);
                    if message["answer"] == "allowed" {
                        self.state.approved.push(Approved {
                            action: asked.action,
                            kind: asked.kind,
                        });
                    }
                }
            }
            "result" => return self.answered(message),
            _ => {}
        }
        Taken::Yes
    }

    fn asked(&mut self, message: &Value, now: NaiveDateTime) -> Taken {
        let text = |key: &str| message[key].as_str().unwrap_or_default().to_string();
        let page_text = |key: &str| message[key].as_str().map(shown);
        let action = text("action");
        if self.state.answered.contains(&action) {
            return Taken::Yes;
        }
        if !self.unanswered().contains(&action) {
            return Taken::Unknown;
        }
        let kind = text("kind");
        let total = page_text("total").filter(|total| !total.trim().is_empty());
        let never = match kind.as_str() {
            "pay" => self.state.permissions["pay"] != "ask" || total.is_none(),
            "upload" | "download" | "person" | "look" => true,
            _ => false,
        };
        if never {
            return Taken::Broken;
        }
        let approval = text("approval");
        self.state.waiting.retain(|w| w.approval != action);
        if self.state.waiting.iter().all(|w| w.approval != approval) {
            self.state.waiting.push(Waiting {
                approval,
                action,
                kind,
                site: Some(text("site")),
                label: page_text("label"),
                total,
                at: ms(now),
            });
        }
        Taken::Yes
    }

    fn answered(&mut self, message: &Value) -> Taken {
        let action = message["action"].as_str().unwrap_or_default();
        let calls = &self.state.calls;
        let Some(at) = calls
            .iter()
            .position(|c| c.in_flight() && c.action.as_deref() == Some(action))
        else {
            return if self.state.answered.iter().any(|a| a == action) {
                Taken::Yes
            } else {
                Taken::Unknown
            };
        };
        self.state.answered.push(action.to_string());
        // The Task tab takes a question back without an answer when it
        // pauses.
        self.state.waiting.retain(|w| w.action != action);
        let name = self.state.calls[at].name.clone();
        let ok = message["ok"] == true;
        let code = protocol::error_code(&name, message["error"].as_str().unwrap_or_default());
        if !ok && code == "stopped" {
            return Taken::Ends(Ending::of(Reason::Stopped));
        }
        if name == "finish" {
            return Taken::Ends(Ending {
                reason: Reason::Finished,
                said: summary(&self.state.calls[at].input),
            });
        }
        if !ok && code == "paused" {
            self.state.calls[at].action = None;
            // The step was not taken. Without a pause that the server knows
            // of it still counts, so that this can't go on for ever.
            if self.state.paused_by.is_some() {
                self.state.steps -= 1;
            }
            return Taken::Yes;
        }
        if ok && self.breaks_a_choice(action, &name, message["kind"].as_str()) {
            return Taken::Broken;
        }
        let asked = self.site_of(&self.state.calls[at]);
        let result = if ok {
            self.page_result(at, &message["value"], asked.as_deref())
        } else {
            if matches!(code, "tab_closed" | "no_such_tab") {
                let tab = self.state.calls[at].input["tab"].clone();
                self.state.tabs.retain(|open| tab != open.as_str());
            }
            Err(code)
        };
        // These say nothing about the site itself.
        let elsewhere = |code: &str| {
            matches!(
                code,
                "interrupted" | "site_skipped" | "too_many_tabs" | "no_such_tab" | "tab_closed"
            )
        };
        if let (Err(code), Some(asked)) = (&result, &asked)
            && !elsewhere(code)
        {
            self.state.progress.failed(&name, asked);
        }
        self.state.progress.keep_tabs(&self.state.tabs);
        let id = self.state.calls[at].id.clone();
        self.state.calls[at].result = Some(match result {
            Ok(content) => json!({ "id": id, "content": content, "error": false }),
            Err(code) => refusal(&id, &protocol::error_text(code)),
        });
        Taken::Yes
    }

    /// Whether an action was carried out that the member's choices rule out,
    /// or that they are always asked about and were not. The Task tab may
    /// have a remembered yes for `send`, `commit`, `sign_in` and `delete`,
    /// which the server can't see.
    fn breaks_a_choice(&self, action: &str, name: &str, kind: Option<&str>) -> bool {
        let approved = |kind: &str| {
            // One yes covers the other fields of the same form.
            let form = matches!(name, "fill" | "choose");
            self.state
                .approved
                .iter()
                .any(|a| a.kind == kind && (form || a.action == action))
        };
        match kind {
            Some("upload" | "download" | "person") => true,
            Some("pay") => self.state.permissions["pay"] != "ask" || !approved("pay"),
            Some(kind @ ("share" | "unknown")) => !approved(kind),
            _ => false,
        }
    }

    /// What the model reads of a result: the Task tab's own ids and numbers
    /// as they are, and everything that comes from the page as outside text.
    /// `asked` is the site the action was for.
    fn page_result(
        &mut self,
        at: usize,
        value: &Value,
        asked: Option<&str>,
    ) -> Result<String, &'static str> {
        let name = self.state.calls[at].name.clone();
        let mut fields = protocol::result_fields(&name, value).ok_or("failed")?;
        if name == "ask_member" {
            if let Some(asked) = asked {
                self.state.progress.did(&name, asked, None);
            }
            let said = fields["answer"].as_str().unwrap_or_default();
            if self.state.calls[at].input["about"] != "question" {
                return Ok("done".into());
            }
            let said = protocol::hide_cards(&untrusted::clean(said));
            return Ok(format!("The member answered: {said}"));
        }
        let mut host = String::new();
        if let Some(url) = fields.get("url") {
            let url = url.as_str().and_then(address).ok_or("site_refused")?;
            host = site(&url);
            if !self.allows(&host) || self.state.own.contains(&protocol::authority(&url)) {
                return Err("site_refused");
            }
        }
        if let Some(open) = fields.get("open_tabs").and_then(Value::as_array) {
            let open = open.iter().filter_map(Value::as_str).map(str::to_string);
            self.state.tabs = open.collect();
        }
        if let Some(tab) = fields.get("tab").and_then(Value::as_str)
            && !self.state.tabs.iter().any(|open| open == tab)
        {
            self.state.tabs.push(tab.to_string());
        }
        let undone = ["filled", "chosen", "moved"]
            .iter()
            .any(|key| fields.get(*key) == Some(&json!(false)));
        // A click or a redirect may have led to another site of the task.
        let site = Some(host.as_str())
            .filter(|host| self.lists(host))
            .or(asked);
        if let Some(site) = site
            && !undone
            && name != "close_tab"
        {
            let tab = fields.get("tab").and_then(Value::as_str);
            self.state.progress.did(&name, site, tab);
        }
        for value in fields.values_mut() {
            protocol::hide_cards_in(value);
        }
        let page = take_page_text(&mut fields);
        let own = Value::Object(fields).to_string();
        if page.said.is_empty() {
            return Ok(own);
        }
        self.todo.outside = true;
        if matches!(name.as_str(), "read" | "find") {
            self.todo.reads.push((page.url, page.text));
        }
        Ok(format!("{own}\n{}", untrusted::wrap(&host, &page.said)))
    }
}

#[derive(Default)]
struct PageText {
    url: String,
    /// The page's own text, which figures are checked against.
    text: String,
    /// All of it as the model reads it.
    said: String,
}

/// Takes the fields that hold words from the page out of a result.
fn take_page_text(fields: &mut Map<String, Value>) -> PageText {
    let mut page = PageText::default();
    let mut said = Vec::new();
    let lines = |value: &Value| {
        let lines = value.as_array().into_iter().flatten();
        lines
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n")
    };
    for key in ["url", "title", "unread_frames", "lines", "text"] {
        let Some(value) = fields.remove(key) else {
            continue;
        };
        let text = untrusted::clean(&match &value {
            Value::Array(_) => lines(&value),
            value => value.as_str().unwrap_or_default().to_string(),
        });
        match key {
            "url" => {
                said.push(format!("Address: {text}"));
                page.url = text;
            }
            "title" => {
                said.push(format!("Title: {text}"));
                page.text = text;
            }
            "unread_frames" if !text.is_empty() => {
                said.push(format!("Frames that could not be read: {text}"));
            }
            "lines" | "text" => {
                page.text = format!("{}\n{text}", page.text);
                said.push(text);
            }
            _ => {}
        }
    }
    page.said = said.join("\n");
    page
}

/// Text from a page or the model as the member's app shows it.
fn shown(text: &str) -> String {
    protocol::hide_cards(&untrusted::clean(text))
}

fn summary(input: &Value) -> Option<String> {
    let said = input["summary"].as_str().map(str::trim)?;
    (!said.is_empty()).then(|| shown(said))
}

pub(super) fn refusal(id: &Value, why: &str) -> Value {
    json!({ "id": id, "content": why, "error": true })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> NaiveDateTime {
        chrono::DateTime::from_timestamp(1_797_000_000, 0)
            .unwrap()
            .naive_utc()
    }

    /// A started task whose Task tab listens and allowed `shop.example`.
    fn running() -> Task {
        let mut task = Task {
            run: Uuid::new_v4(),
            user: Uuid::new_v4(),
            account: Uuid::new_v4(),
            phase: Phase::Active,
            session: None,
            key_digest: None,
            start_expires_at: None,
            stream: Some(Uuid::new_v4()),
            stream_seen_at: Some(now()),
            events: 0,
            created_at: now(),
            state: State::default(),
            todo: Todo::default(),
        };
        allow(&mut task, "ask", "never");
        task
    }

    fn allow(task: &mut Task, sites: &str, pay: &str) {
        let ready = json!({ "type": "ready", "sites": ["shop.example"], "permissions": {
            "sites": sites, "send": "ask", "commit": "ask", "sign_in": "ask", "delete": "ask", "pay": pay,
        } });
        assert_eq!(task.take(&ready, now()), Taken::Yes);
    }

    fn call(name: &str, input: Value) -> ModelCall {
        ModelCall {
            id: json!("call"),
            name: name.into(),
            input,
        }
    }

    fn open(url: &str) -> ModelCall {
        call("open", json!({ "url": url }))
    }

    /// Takes `calls` as the model's answer and sends what can go out.
    fn asks(task: &mut Task, calls: Vec<ModelCall>) {
        task.take_calls(calls, "", |_, _| None);
        assert_eq!(task.advance(now()), None);
    }

    /// The events since the last look, by name.
    fn sent(task: &mut Task, name: &str) -> Vec<Value> {
        let events = std::mem::take(&mut task.todo.events);
        events
            .into_iter()
            .filter(|(event, _)| *event == name)
            .map(|(_, data)| data)
            .collect()
    }

    fn result(task: &mut Task, action: &Value, mut message: Value) -> Taken {
        message["type"] = json!("result");
        message["action"] = action["id"].clone();
        let taken = task.take(&message, now());
        assert_eq!(task.advance(now()), None);
        taken
    }

    #[test]
    fn only_six_new_tabs_load_side_by_side() {
        let mut task = running();
        let mut calls: Vec<ModelCall> = (0..7)
            .map(|n| open(&format!("https://shop.example/{n}")))
            .collect();
        calls.push(call("read", json!({ "tab": "t1" })));
        asks(&mut task, calls);
        let opened = sent(&mut task, "action");
        assert_eq!(opened.len(), 6);

        // Nothing else goes out until all six have answered.
        for (n, action) in opened.iter().enumerate() {
            assert!(sent(&mut task, "action").is_empty());
            let value =
                json!({ "tab": format!("t{n}"), "url": "https://shop.example/", "title": "Lamp" });
            result(&mut task, action, json!({ "ok": true, "value": value }));
        }
        // The seventh tab is refused here, and the read goes on.
        let next = sent(&mut task, "action");
        assert_eq!(next.len(), 1);
        assert_eq!(next[0]["name"], "read");
    }

    #[test]
    fn the_clock_stops_while_the_member_is_asked_or_the_tab_is_gone() {
        let mut task = running();
        let minute = |n: i64| now() + TimeDelta::minutes(n);
        task.start_clock(now());
        task.stream_seen_at = Some(minute(1));
        task.stop_clock(minute(1));
        assert_eq!(task.state.worked_ms, 60_000);

        asks(
            &mut task,
            vec![call(
                "ask_member",
                json!({ "about": "question", "question": "Which size?" }),
            )],
        );
        task.start_clock(minute(1));
        task.stream_seen_at = Some(minute(5));
        task.stop_clock(minute(5));
        assert_eq!(task.state.worked_ms, 60_000);

        // A lost tab's time counts up to its last sign of life.
        let action = &sent(&mut task, "action")[0];
        result(
            &mut task,
            action,
            json!({ "ok": true, "value": { "answer": "Large" } }),
        );
        task.start_clock(minute(5));
        task.stream_seen_at = Some(minute(6));
        task.stop_clock(minute(60));
        assert_eq!(task.state.worked_ms, 120_000);
    }

    #[test]
    fn a_site_the_member_did_not_list_is_shown_unticked_and_its_page_is_kept_out() {
        let mut task = running();
        asks(&mut task, vec![open("https://other.example/")]);
        let events = std::mem::take(&mut task.todo.events);
        assert_eq!(events[0].0, "site");
        assert_eq!(events[0].1["ticked"], false);
        let action = &events[1].1;
        let page = json!({ "tab": "t1", "url": "https://other.example/", "title": "Marmalade" });
        result(&mut task, action, json!({ "ok": true, "value": page }));
        let told = task.todo.results[0]["content"].as_str().unwrap();
        assert!(told.starts_with("site_refused: "), "{told}");
        assert!(!told.contains("Marmalade"));
    }

    #[test]
    fn a_reported_action_must_have_the_yes_it_needs() {
        // The kind reported, the kind the member allowed for that action, the
        // choice for payments, and whether the report stands.
        for (kind, approved, pay, stands) in [
            (None, None, "never", true),
            // The Task tab may remember a yes for these.
            (Some("send"), None, "never", true),
            (Some("delete"), None, "never", true),
            (Some("share"), None, "never", false),
            (Some("share"), Some("share"), "never", true),
            (Some("unknown"), None, "never", false),
            (Some("unknown"), Some("send"), "never", false),
            (Some("pay"), None, "ask", false),
            (Some("pay"), Some("commit"), "ask", false),
            (Some("pay"), Some("pay"), "ask", true),
            (Some("upload"), None, "ask", false),
            (Some("download"), None, "ask", false),
        ] {
            let mut task = running();
            allow(&mut task, "ask", pay);
            asks(
                &mut task,
                vec![call(
                    "click",
                    json!({ "tab": "t1", "read": "r1", "element": 4 }),
                )],
            );
            let action = sent(&mut task, "action").remove(0);
            if let Some(kind) = approved {
                let asked = json!({ "type": "approval_asked", "approval": "a1", "action": action["id"],
                    "kind": kind, "site": "shop.example", "total": "€49.90" });
                assert_eq!(task.take(&asked, now()), Taken::Yes);
                let allowed =
                    json!({ "type": "approval_answered", "approval": "a1", "answer": "allowed" });
                assert_eq!(task.take(&allowed, now()), Taken::Yes);
            }
            let mut message = json!({ "type": "result", "action": action["id"], "ok": true, "value": {
                "tab": "t1", "url": "https://shop.example/", "title": "Lamp", "navigated": false, "changed": true,
            } });
            if let Some(kind) = kind {
                message["kind"] = json!(kind);
            }
            let expected = if stands { Taken::Yes } else { Taken::Broken };
            assert_eq!(
                task.take(&message, now()),
                expected,
                "{kind:?} after {approved:?}"
            );
        }
    }

    #[test]
    fn each_site_says_how_far_the_task_is_there() {
        let mut task = running();
        task.state.sites = ["a", "b", "c", "d"]
            .map(|name| Site {
                url: format!("https://www.{name}.example/start"),
                note: None,
                ticked: true,
            })
            .to_vec();
        let ready = json!({ "type": "ready", "sites": ["a.example", "b.example", "c.example"],
            "permissions": { "sites": "ask", "pay": "never" } });
        assert_eq!(task.take(&ready, now()), Taken::Yes);
        let rows = |task: &Task, key: &str| -> Vec<Value> {
            let info = task.info(now());
            let sites = info["sites"].as_array().unwrap();
            sites.iter().map(|row| row[key].clone()).collect()
        };
        let page = |tab: &str, host: &str| json!({ "tab": tab, "url": format!("https://{host}.example/"), "title": "Lamp" });
        assert_eq!(
            rows(&task, "state"),
            [json!("next"), json!("next"), json!("next"), json!(null)]
        );
        assert_eq!(rows(&task, "site")[0], "a.example");

        asks(
            &mut task,
            vec![open("https://a.example/"), open("https://b.example/")],
        );
        assert_eq!(
            rows(&task, "state"),
            [json!("now"), json!("now"), json!("next"), json!(null)]
        );
        let opened = sent(&mut task, "action");
        result(
            &mut task,
            &opened[0],
            json!({ "ok": true, "value": page("t1", "a") }),
        );
        result(
            &mut task,
            &opened[1],
            json!({ "ok": false, "error": "load_failed" }),
        );
        assert_eq!(
            rows(&task, "state"),
            [json!("now"), json!(null), json!("next"), json!(null)]
        );
        assert_eq!(
            rows(&task, "step"),
            [
                json!("Opened the page"),
                json!("Could not open the page"),
                json!(null),
                json!(null)
            ]
        );

        let click = json!({ "tab": "t1", "read": "r1", "element": 4, "note": "Buying the lamp" });
        asks(&mut task, vec![call("click", click)]);
        let action = sent(&mut task, "action").remove(0);
        let asked = json!({ "type": "approval_asked", "approval": "a1", "action": action["id"],
            "kind": "commit", "site": "a.example" });
        assert_eq!(task.take(&asked, now()), Taken::Yes);
        assert_eq!(rows(&task, "state")[0], "waiting");
        let mut clicked = page("t1", "a");
        clicked["navigated"] = json!(false);
        clicked["changed"] = json!(true);
        result(&mut task, &action, json!({ "ok": true, "value": clicked }));
        assert_eq!(rows(&task, "state")[0], "now");
        assert_eq!(rows(&task, "step")[0], "Used a button or link");

        asks(&mut task, vec![open("https://c.example/")]);
        let action = sent(&mut task, "action").remove(0);
        result(
            &mut task,
            &action,
            json!({ "ok": true, "value": page("t2", "c") }),
        );
        task.pause_here(now());
        assert_eq!(
            rows(&task, "state"),
            [json!("done"), json!(null), json!("now"), json!(null)]
        );

        task.close(Reason::Stopped);
        assert_eq!(
            rows(&task, "state"),
            [json!("done"), json!(null), json!(null), json!(null)]
        );
        assert_eq!(rows(&task, "step")[2], "Opened the page");
    }

    #[test]
    fn an_action_that_a_pause_interrupted_goes_out_again_as_a_new_one() {
        let mut task = running();
        asks(&mut task, vec![open("https://shop.example/")]);
        let first = sent(&mut task, "action").remove(0);
        task.pause_here(now());
        result(&mut task, &first, json!({ "ok": false, "error": "paused" }));
        assert!(sent(&mut task, "action").is_empty());
        assert_eq!(task.state.steps, 0);

        assert_eq!(task.take(&json!({ "type": "resume" }), now()), Taken::Yes);
        assert_eq!(task.advance(now()), None);
        let again = sent(&mut task, "action").remove(0);
        assert_eq!(again["arguments"], first["arguments"]);
        assert_ne!(again["id"], first["id"]);
        assert_eq!(task.state.steps, 1);
    }
}
