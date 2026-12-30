//! A browser task that the member's app runs, where notes are end-to-end
//! encrypted. The app opens the Task tab's messages, gives them to
//! [`Driver::step`] with the model's answers, and sends on what comes out,
//! sealed. The rules are [`Task`]'s, as on the server.
use std::collections::HashSet;

use chrono::{DateTime, NaiveDateTime};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::results::Read;
use super::task::{BROKEN_RULE, Ending, Phase, Site, State, Taken, Task, Todo};
use super::{protocol, take_answer};
use crate::agent::Call;

pub struct Driver {
    task: Task,
    reads: Vec<Read>,
    /// The Task tab sends a message again until it is told that it arrived.
    taken: HashSet<String>,
    over: bool,
}

/// What the app knows of a task whose Task tab was just opened.
#[derive(Deserialize)]
struct Start {
    run: Uuid,
    title: String,
    sites: Vec<Site>,
    /// The member's server as [`State::own`] has it, which a task never opens.
    own: Vec<String>,
}

/// What happened since the last step.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Happened {
    messages: Vec<Value>,
    /// The Task tab's stream is open.
    connected: bool,
    /// The member pressed Pause in Aquamarine.
    pause: bool,
    answer: Option<Answer>,
}

/// The model's answer.
#[derive(Deserialize)]
struct Answer {
    text: String,
    calls: Vec<Sent>,
}

#[derive(Deserialize)]
struct Sent {
    id: Value,
    name: String,
    arguments: Value,
}

fn at(ms: i64) -> NaiveDateTime {
    DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .naive_utc()
}

impl Driver {
    /// `None` when `start` is not what [`Start`] holds.
    pub fn new(start: &str, now: i64) -> Option<Self> {
        let start: Start = serde_json::from_str(start).ok()?;
        let now = at(now);
        let mut task = Task {
            run: start.run,
            user: Uuid::nil(),
            account: Uuid::nil(),
            phase: Phase::Active,
            session: None,
            key_digest: None,
            start_expires_at: None,
            stream: None,
            stream_seen_at: Some(now),
            events: 0,
            created_at: now,
            state: State::default(),
            todo: Todo::default(),
        };
        task.state.title = start.title;
        task.state.sites = start.sites;
        task.state.own = start.own;
        task.pause("start", now);
        Some(Self {
            task,
            reads: Vec::new(),
            taken: HashSet::new(),
            over: false,
        })
    }

    /// The sites and choices the task starts with, for the model.
    pub fn choices(&self) -> String {
        self.task.state.choices()
    }

    /// Carries the task on. Answers `{ events: [{ name, data }], unanswered,
    /// drop_pauses, results, think, cards, task, end: { reason, said } }`:
    /// what the Task tab is sent, the ids of actions it has yet to answer,
    /// the tool results for the model, whether to ask it, the cards so far,
    /// the task as the app shows it, and how it ended.
    pub fn step(&mut self, happened: &str, now: i64) -> Value {
        let now = at(now);
        let happened: Happened = serde_json::from_str(happened).unwrap_or_default();
        let ending = if self.over {
            None
        } else {
            self.carry_on(happened, now)
        };
        let todo = std::mem::take(&mut self.task.todo);
        for (url, text) in &todo.reads {
            self.reads.insert(0, Read::new(url.clone(), text, now));
        }
        let task = self.task.info(now);
        let cards: Vec<Value> = self
            .task
            .state
            .findings
            .iter()
            .map(|card| card["text"].clone())
            .collect();
        let unanswered = self.task.unanswered();
        self.over |= ending.is_some();
        let events: Vec<Value> = todo
            .events
            .into_iter()
            .map(|(name, data)| json!({ "name": name, "data": data }))
            .collect();
        json!({
            "events": events,
            "unanswered": unanswered,
            "drop_pauses": todo.drop_pauses,
            "results": todo.results,
            "think": todo.think.is_some(),
            "cards": cards,
            "task": task,
            "end": ending.map(|end| json!({ "reason": end.reason.as_str(), "said": end.said })),
        })
    }

    fn carry_on(&mut self, happened: Happened, now: NaiveDateTime) -> Option<Ending> {
        let task = &mut self.task;
        task.stream = happened.connected.then(Uuid::nil);
        if happened.connected {
            task.stream_seen_at = Some(now);
        }
        task.stop_clock(now);
        for mut message in happened.messages {
            protocol::drop_nul(&mut message);
            if !protocol::message_fits(&message) {
                return Some(Ending::failed(BROKEN_RULE));
            }
            let id = message["id"].as_str().unwrap_or_default().to_string();
            if !self.taken.insert(id) {
                continue;
            }
            match task.take(&message, now) {
                Taken::Yes => {}
                Taken::Ends(ending) => return Some(ending),
                Taken::Unknown | Taken::Broken => return Some(Ending::failed(BROKEN_RULE)),
            }
        }
        if happened.pause {
            task.pause_here(now);
        }
        if let Some(answer) = happened.answer.filter(|_| task.state.thinking.is_some()) {
            let calls = answer.calls.into_iter().map(|mut call| {
                protocol::drop_nul(&mut call.arguments);
                Call {
                    id: call.id,
                    name: call.name,
                    input: call.arguments,
                }
            });
            take_answer(task, calls.collect(), &answer.text, &self.reads, None);
        }
        let ending = task.due(now).or_else(|| task.advance(now));
        task.start_clock(now);
        ending
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHOP: &str = "https://shop.example/lamp";

    fn step(driver: &mut Driver, happened: Value, now: i64) -> Value {
        driver.step(&happened.to_string(), now)
    }

    /// A page's text reaches the model only as outside text, a figure is
    /// checked against it, and a message sent twice counts once.
    #[test]
    fn a_task_runs_from_its_first_message_to_its_cards() {
        let start = json!({ "run": Uuid::nil(), "title": "Lamp", "own": ["notes.example"],
            "sites": [{ "url": SHOP, "ticked": true }] });
        let mut driver = Driver::new(&start.to_string(), 0).unwrap();
        let ready = json!({ "id": "1", "type": "ready", "sites": ["shop.example"], "permissions": {
            "sites": "ask", "send": "ask", "commit": "ask", "sign_in": "ask", "delete": "ask", "pay": "never" } });
        let out = step(
            &mut driver,
            json!({ "connected": true, "messages": [ready] }),
            1,
        );
        assert_eq!(out["think"], true);

        let calls =
            |calls: Value| json!({ "connected": true, "answer": { "text": "", "calls": calls } });
        let out = step(
            &mut driver,
            calls(json!([{ "id": "a", "name": "open", "arguments": { "url": SHOP } }])),
            2,
        );
        let action = out["events"][0]["data"]["id"].clone();
        assert_eq!(out["unanswered"], json!([action]));
        let page = json!({ "tab": "t1", "url": SHOP, "title": "Lamp" });
        let done =
            json!({ "id": "2", "type": "result", "action": action, "ok": true, "value": page });
        let out = step(
            &mut driver,
            json!({ "connected": true, "messages": [done, done] }),
            3,
        );
        assert_eq!(out["results"].as_array().unwrap().len(), 1);

        let out = step(
            &mut driver,
            calls(json!([{ "id": "b", "name": "read", "arguments": { "tab": "t1" } }])),
            4,
        );
        let read = json!({ "id": "3", "type": "result", "action": out["events"][0]["data"]["id"], "ok": true,
            "value": { "tab": "t1", "read": "r1", "url": SHOP, "title": "Lamp", "text": "Price €49.90",
                "more": false, "unread_frames": [], "above": 0, "below": 0 } });
        let out = step(
            &mut driver,
            json!({ "connected": true, "messages": [read] }),
            5,
        );
        let told = out["results"][0]["content"].as_str().unwrap();
        assert!(told.contains("<outside_text"), "{told}");

        let card = |amount: f64| {
            json!({ "name": "Lamp", "url": SHOP, "amounts": [
            { "label": "Item", "amount": amount, "currency": "EUR", "source": "Price €49.90" }] })
        };
        let out = step(
            &mut driver,
            calls(json!([
                { "id": "c", "name": "save_card", "arguments": card(39.9) },
                { "id": "d", "name": "save_card", "arguments": card(49.9) },
            ])),
            6,
        );
        assert_eq!(out["cards"].as_array().unwrap().len(), 1);
        assert_eq!(out["results"][0]["error"], true);

        let stop = json!({ "id": "4", "type": "stop" });
        let out = step(
            &mut driver,
            json!({ "connected": true, "messages": [stop] }),
            7,
        );
        assert_eq!(out["end"]["reason"], "stopped");
        assert_eq!(out["cards"].as_array().unwrap().len(), 1);
    }

    /// The Task tab's browser is signed in there.
    #[test]
    fn the_members_own_server_is_never_opened() {
        let start = json!({ "run": Uuid::nil(), "title": "Lamp", "own": ["notes.example"],
            "sites": [{ "url": SHOP, "ticked": true }] });
        let mut driver = Driver::new(&start.to_string(), 0).unwrap();
        let ready = json!({ "id": "1", "type": "ready", "sites": ["shop.example"], "permissions": {
            "sites": "any", "send": "ask", "commit": "ask", "sign_in": "ask", "delete": "ask", "pay": "never" } });
        let opened = json!({ "connected": true, "messages": [ready] });
        step(&mut driver, opened, 1);
        let open =
            json!({ "id": "a", "name": "open", "arguments": { "url": "https://notes.example/" } });
        let answer = json!({ "connected": true, "answer": { "text": "", "calls": [open] } });
        let out = step(&mut driver, answer, 2);
        assert_eq!(out["events"], json!([]));
        assert_eq!(out["results"][0]["error"], true);
    }

    #[test]
    fn a_message_that_does_not_fit_ends_the_task() {
        let start = json!({ "run": Uuid::nil(), "title": "Lamp", "own": [], "sites": [] });
        let mut driver = Driver::new(&start.to_string(), 0).unwrap();
        let odd = json!({ "id": "1", "type": "result", "ok": true });
        let out = step(
            &mut driver,
            json!({ "connected": true, "messages": [odd] }),
            1,
        );
        assert_eq!(out["end"]["reason"], "failed");
    }
}
