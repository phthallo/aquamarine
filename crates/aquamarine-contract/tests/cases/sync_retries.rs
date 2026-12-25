//! Changes that are sent to Todoist and Slack again after a failure: each
//! service gets a change once, also when it saved it and its answer was lost.
//! Both services are one stand-in on this machine, at the address the server
//! was started with.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::ai::listen_raw;
use super::settings::Delivery;
use super::slack::http;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("service-sync/todoist-task-added-once", task_added_once),
    case(
        "service-sync/todoist-lost-task-not-imported",
        lost_task_not_imported,
    ),
    case(
        "service-sync/todoist-task-completed-once",
        task_completed_once,
    ),
    case("service-sync/one-service-retried", one_service_retried),
    case("service-sync/slack-done-sent-once", done_sent_once),
];

/// In `AQUAMARINE_TODOIST_SYNC_URL` and `AQUAMARINE_SLACK_API_URL`.
const PORT: u16 = 28787;

/// What the services hold, and how many of the next calls go wrong.
#[derive(Default)]
struct Held {
    /// Todoist's tasks: `(content, checked)`; the id is the place in the list.
    items: Vec<(String, bool)>,
    completions: usize,
    /// Commands that Todoist has done, with the id of a task they added.
    done: Vec<(String, Option<usize>)>,
    messages: Vec<String>,
    todoist_loses: usize,
    slack_refuses: usize,
    slack_loses: usize,
}

struct Services {
    held: Arc<Mutex<Held>>,
    stop: Arc<AtomicBool>,
    listener: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Services {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

/// Takes one from `left`; false when nothing was left.
fn take(left: &mut usize) -> bool {
    let any = *left > 0;
    *left = left.saturating_sub(1);
    any
}

fn field(body: &str, name: &str) -> String {
    let value = body
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(key, _)| *key == name)
        .map_or("", |(_, value)| value);
    let mut bytes = value.bytes();
    let mut text = Vec::new();
    while let Some(byte) = bytes.next() {
        text.push(match byte {
            b'+' => b' ',
            b'%' => {
                let hex: String = bytes.by_ref().take(2).map(char::from).collect();
                u8::from_str_radix(&hex, 16).unwrap_or(b'?')
            }
            other => other,
        });
    }
    String::from_utf8_lossy(&text).to_string()
}

impl Held {
    /// Todoist's sync. A command whose uuid it has done before isn't done
    /// again, and the answer names the task that it added.
    fn todoist(&mut self, body: &str) -> String {
        let commands: Vec<Value> =
            serde_json::from_str(&field(body, "commands")).unwrap_or_default();
        let mut status = json!({});
        let mut ids = json!({});
        for command in &commands {
            let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
            let uuid = text(&command["uuid"]);
            let at = text(&command["args"]["id"]).parse::<usize>().ok();
            let before = self.done.iter().find(|(id, _)| *id == uuid);
            let added = if let Some((_, added)) = before {
                *added
            } else {
                let mut added = None;
                match (command["type"].as_str(), at) {
                    (Some("item_add"), _) => {
                        added = Some(self.items.len());
                        self.items.push((text(&command["args"]["content"]), false));
                    }
                    (Some("item_update"), Some(at)) => {
                        self.items[at].0 = text(&command["args"]["content"]);
                    }
                    (Some("item_complete"), Some(at)) => {
                        self.items[at].1 = true;
                        self.completions += 1;
                    }
                    _ => {}
                }
                self.done.push((uuid.clone(), added));
                added
            };
            status[&uuid] = json!("ok");
            if let Some(added) = added {
                ids[text(&command["temp_id"])] = json!(added.to_string());
            }
        }
        if !commands.is_empty() && take(&mut self.todoist_loses) {
            return String::new();
        }
        let items: Vec<Value> = self
            .items
            .iter()
            .enumerate()
            .filter(|_| field(body, "resource_types").contains("items"))
            .map(|(id, (content, checked))| {
                json!({ "id": id.to_string(), "content": content, "description": "",
                    "checked": checked, "is_deleted": false, "priority": 1 })
            })
            .collect();
        http(&json!({ "sync_token": "next", "sync_status": status,
            "temp_id_mapping": ids, "items": items, "projects": [] }))
    }

    fn slack(&mut self, body: &str) -> String {
        if take(&mut self.slack_refuses) {
            return http(&json!({ "ok": false, "error": "ratelimited" }));
        }
        self.messages.push(field(body, "text"));
        if take(&mut self.slack_loses) {
            return String::new();
        }
        http(&json!({ "ok": true }))
    }
}

impl Services {
    fn start() -> Result<Self, String> {
        let held: Arc<Mutex<Held>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let requests: Arc<Mutex<Vec<Delivery>>> = Arc::default();
        let now = held.clone();
        let listener = listen_raw(PORT, requests, stop.clone(), move |request, _| {
            let mut now = now.lock().unwrap();
            if request.head.starts_with("POST /todoist ") {
                now.todoist(&request.body)
            } else if request.head.starts_with("POST /slack/chat.postMessage ") {
                now.slack(&request.body)
            } else {
                String::new()
            }
        })?;
        Ok(Self {
            held,
            stop,
            listener: Some(listener),
        })
    }

    fn set(&self, change: impl FnOnce(&mut Held)) {
        change(&mut self.held.lock().unwrap());
    }

    fn until(&self, what: &str, ready: impl Fn(&Held) -> bool) -> Outcome {
        until(what, || Ok(ready(&self.held.lock().unwrap())))
    }

    fn titles(&self, expected: &[&str]) -> Outcome {
        let held = self.held.lock().unwrap();
        let titles: Vec<&str> = held.items.iter().map(|(title, _)| title.as_str()).collect();
        if titles == expected {
            return Ok(());
        }
        Err(format!("Todoist holds {titles:?}, expected {expected:?}"))
    }

    fn messages(&self, expected: &[&str]) -> Outcome {
        let held = self.held.lock().unwrap();
        if held.messages == expected {
            return Ok(());
        }
        Err(format!(
            "Slack got {:?}, expected {expected:?}",
            held.messages
        ))
    }
}

fn until(what: &str, mut ready: impl FnMut() -> Result<bool, String>) -> Outcome {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ready()? {
        if Instant::now() > deadline {
            return Err(format!("waited 20 seconds for {what}"));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

fn connect(env: &Env, ws: &Workspace, provider: &str, settings: Value) -> Result<Uuid, String> {
    env.insert(
        sqlx::query(
            "INSERT INTO connections (account_id, provider, settings, last_synced_at, created_at, \
             updated_at) VALUES ($1, $2, $3, now() AT TIME ZONE 'UTC', now(), now()) RETURNING id",
        )
        .bind(ws.account_id)
        .bind(provider.to_string())
        .bind(settings),
    )
}

fn id(text: &str) -> Result<Uuid, String> {
    Uuid::parse_str(text).map_err(|e| e.to_string())
}

fn links(env: &Env, connection: Uuid) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM sync_links WHERE connection_id = $1")
            .bind(connection),
    )
}

/// A task that Todoist holds too.
fn linked_task(env: &Env, ws: &Workspace, connection: Uuid) -> Result<String, String> {
    let task = ws.create("/tasks", json!({ "title": "Water the plants" }))?;
    until("the task's link", || Ok(links(env, connection)? == 1))?;
    Ok(task)
}

/// Waits until a push of `record` has failed, and holds its next attempt.
fn failed(env: &Env, record: &str) -> Outcome {
    until("a failed push", || {
        Ok(env.exec(
            sqlx::query(
                "UPDATE queue_jobs SET run_at = run_at + interval '1 hour' \
                 WHERE kind = 'Integrations::PushJob' AND args ->> 'record_id' = $1 \
                 AND last_error IS NOT NULL AND claimed_by IS NULL",
            )
            .bind(record.to_string()),
        )? > 0)
    })
}

/// Runs the pushes of `record` that wait, until none is left.
fn retry(env: &Env, record: &str) -> Outcome {
    until("the retried push", || {
        env.exec(
            sqlx::query(
                "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
                 WHERE kind = 'Integrations::PushJob' AND args ->> 'record_id' = $1 \
                 AND claimed_by IS NULL",
            )
            .bind(record.to_string()),
        )?;
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs \
                 WHERE kind = 'Integrations::PushJob' AND args ->> 'record_id' = $1",
            )
            .bind(record.to_string()),
        )?;
        Ok(left == 0)
    })
}

/// Todoist added the task and its answer was lost. An edit is sent before the
/// retry.
fn task_added_once(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    services.set(|held| held.todoist_loses = 1);
    let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &task)?;
    services.titles(&["Buy paint"])?;

    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "title": "Buy blue paint" }),
    )?
    .ok()?;
    services.until("the edit in Todoist", |held| {
        held.items
            .iter()
            .any(|(title, _)| title == "Buy blue paint")
    })?;
    services.titles(&["Buy blue paint"])?;
    retry(env, &task)?;
    services.titles(&["Buy blue paint"])?;
    match links(env, connection)? {
        1 => Ok(()),
        other => Err(format!("the task has {other} links")),
    }
}

/// Todoist added the task, its answer was lost, and a sync reads the task
/// before the retry.
fn lost_task_not_imported(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    services.set(|held| held.todoist_loses = 1);
    let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &task)?;

    run_job(
        env,
        "Integrations::SyncJob",
        json!({ "connection_id": connection.to_string() }),
    )?;
    retry(env, &task)?;
    services.titles(&["Buy paint"])?;
    let tasks: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM tasks WHERE account_id = $1 AND title = $2")
            .bind(ws.account_id)
            .bind("Buy paint"),
    )?;
    match tasks {
        1 => Ok(()),
        other => Err(format!("Aquamarine holds the task {other} times")),
    }
}

/// Completing a repeating task twice in Todoist would skip a day.
fn task_completed_once(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = linked_task(env, &ws, connection)?;
    services.set(|held| held.todoist_loses = 1);
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    failed(env, &task)?;
    retry(env, &task)?;
    match services.held.lock().unwrap().completions {
        1 => Ok(()),
        other => Err(format!("Todoist completed the task {other} times")),
    }
}

/// A task that Todoist and Slack both know, with Slack's "Done" turned on.
fn task_in_both(env: &Env, ws: &Workspace) -> Result<String, String> {
    let todoist = connect(env, ws, "todoist", json!({}))?;
    let slack = connect(env, ws, "slack", json!({ "reply_on_done": true }))?;
    let task = linked_task(env, ws, todoist)?;
    env.exec(
        sqlx::query(
            "INSERT INTO sync_links (account_id, connection_id, record_type, record_id, \
             external_id, created_at, updated_at) \
             VALUES ($1, $2, 'Task', $3, 'C0STUDIO:1766350000.000100', now(), now())",
        )
        .bind(ws.account_id)
        .bind(slack)
        .bind(id(&task)?),
    )?;
    Ok(task)
}

const DONE: &str = "Done: Water the plants";

/// Todoist fails, so only Todoist is tried again.
fn one_service_retried(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let task = task_in_both(env, &ws)?;
    services.set(|held| held.todoist_loses = 1);
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    failed(env, &task)?;
    services.until("Slack's message", |held| !held.messages.is_empty())?;
    retry(env, &task)?;
    services.messages(&[DONE])
}

/// Slack refuses the first message, which is sent again, and then posts it
/// but its answer is lost, so that it isn't sent a third time.
fn done_sent_once(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let task = task_in_both(env, &ws)?;
    services.set(|held| {
        held.slack_refuses = 1;
        held.slack_loses = 1;
    });
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    failed(env, &task)?;
    services.messages(&[])?;
    retry(env, &task)?;
    services.messages(&[DONE])
}
