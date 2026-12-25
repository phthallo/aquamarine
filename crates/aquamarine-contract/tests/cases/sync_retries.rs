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
    case(
        "service-sync/slack-done-again-before-retry",
        done_again_before_retry,
    ),
    case("service-sync/push-of-the-old-version", old_version_pushed),
    case(
        "service-sync/todoist-own-task-not-moved",
        own_task_not_moved,
    ),
    case(
        "service-sync/todoist-deleted-task-not-added",
        deleted_task_not_added,
    ),
];

/// The port in `AQUAMARINE_TODOIST_SYNC_URL`, or 28787. The server's
/// `AQUAMARINE_SLACK_API_URL` must have the same one.
fn port() -> Result<u16, String> {
    let Ok(url) = std::env::var("AQUAMARINE_TODOIST_SYNC_URL") else {
        return Ok(28787);
    };
    url.trim_end_matches("/todoist")
        .rsplit(':')
        .next()
        .and_then(|port| port.parse().ok())
        .ok_or_else(|| format!("AQUAMARINE_TODOIST_SYNC_URL has no port: {url}"))
}

#[derive(Default)]
struct Item {
    content: String,
    checked: bool,
    deleted: bool,
    /// The change of [`Held::changes`] that wrote it last.
    changed: usize,
}

/// What the services hold, and how many of the next calls go wrong.
#[derive(Default)]
struct Held {
    /// Todoist's tasks, all in its Inbox; the id is the place in the list.
    items: Vec<Item>,
    /// Counts the changes to `items`. The sync token is the count so far.
    changes: usize,
    completions: usize,
    /// Commands that Todoist has done, with the id of a task they added.
    done: Vec<(String, Option<usize>)>,
    messages: Vec<String>,
    todoist_loses: usize,
    todoist_down: bool,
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
    fn add(&mut self, content: String) -> usize {
        self.changes += 1;
        self.items.push(Item {
            content,
            changed: self.changes,
            ..Item::default()
        });
        self.items.len() - 1
    }

    /// Todoist's sync. A command whose uuid it has done before isn't done
    /// again, and the answer names the task that it added.
    fn todoist(&mut self, body: &str) -> String {
        if self.todoist_down {
            return String::new();
        }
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
                        added = Some(self.add(text(&command["args"]["content"])));
                    }
                    (Some("item_update"), Some(at)) => {
                        self.items[at].content = text(&command["args"]["content"]);
                    }
                    (Some("item_complete"), Some(at)) => {
                        self.items[at].checked = true;
                        self.completions += 1;
                    }
                    (Some("item_uncomplete"), Some(at)) => self.items[at].checked = false,
                    (Some("item_delete"), Some(at)) => self.items[at].deleted = true,
                    _ => {}
                }
                if let Some(at) = at {
                    self.changes += 1;
                    self.items[at].changed = self.changes;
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
        let resources = field(body, "resource_types");
        // `*` asks for everything.
        let since = field(body, "sync_token").parse().unwrap_or(0);
        let items: Vec<Value> = self
            .items
            .iter()
            .enumerate()
            .filter(|(_, item)| resources.contains("items") && item.changed > since)
            .map(|(id, item)| {
                json!({ "id": id.to_string(), "content": item.content, "description": "",
                    "checked": item.checked, "is_deleted": item.deleted, "priority": 1,
                    "project_id": "inbox" })
            })
            .collect();
        // The Inbox never changes, so only a full sync has it.
        let projects = if resources.contains("projects") && field(body, "sync_token") == "*" {
            json!([{ "id": "inbox", "name": "Inbox", "inbox_project": true }])
        } else {
            json!([])
        };
        http(
            &json!({ "sync_token": self.changes.to_string(), "sync_status": status,
            "temp_id_mapping": ids, "items": items, "projects": projects }),
        )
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
        let listener = listen_raw(port()?, requests, stop.clone(), move |request, _| {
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
        let titles: Vec<&str> = held
            .items
            .iter()
            .filter(|item| !item.deleted)
            .map(|item| item.content.as_str())
            .collect();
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

/// Lets the pushes of `record` that wait fail for the last time.
fn give_up(env: &Env, record: &str) -> Outcome {
    until("the last attempt", || {
        env.exec(
            sqlx::query(
                "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC', \
                 attempts = max_attempts - 1 \
                 WHERE kind = 'Integrations::PushJob' AND args ->> 'record_id' = $1 \
                 AND claimed_by IS NULL AND failed_at IS NULL",
            )
            .bind(record.to_string()),
        )?;
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE kind = 'Integrations::PushJob' \
                 AND args ->> 'record_id' = $1 AND failed_at IS NULL",
            )
            .bind(record.to_string()),
        )?;
        Ok(left == 0)
    })
}

fn in_project(env: &Env, task: &str) -> Result<bool, String> {
    env.scalar(
        sqlx::query_scalar("SELECT project_id IS NOT NULL FROM tasks WHERE id = $1")
            .bind(id(task)?),
    )
}

fn pull(env: &Env, connection: Uuid) -> Outcome {
    run_job(
        env,
        "Integrations::SyncJob",
        json!({ "connection_id": connection.to_string() }),
    )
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
            .any(|item| item.content == "Buy blue paint")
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
/// before the retry. The Inbox is a project here by then.
fn lost_task_not_imported(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    services.set(|held| held.todoist_loses = 1);
    let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &task)?;

    pull(env, connection)?;
    retry(env, &task)?;
    services.titles(&["Buy paint"])?;
    let tasks: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM tasks WHERE account_id = $1 AND title = $2")
            .bind(ws.account_id)
            .bind("Buy paint"),
    )?;
    if tasks != 1 {
        return Err(format!("Aquamarine holds the task {tasks} times"));
    }
    if in_project(env, &task)? {
        return Err("the task moved to the Inbox project".into());
    }

    // A task made in the Inbox, and one moved there from another project,
    // are in the Inbox project here.
    services.set(|held| {
        held.add("Call Sam".into());
    });
    pull(env, connection)?;
    let made: String = env.scalar(
        sqlx::query_scalar("SELECT id::text FROM tasks WHERE account_id = $1 AND title = $2")
            .bind(ws.account_id)
            .bind("Call Sam"),
    )?;
    if !in_project(env, &made)? {
        return Err("a task made in the Inbox has no project".into());
    }
    let other = ws.create("/projects", json!({ "name": "Garden" }))?;
    env.exec(
        sqlx::query("UPDATE tasks SET project_id = $2 WHERE id = $1")
            .bind(id(&made)?)
            .bind(id(&other)?),
    )?;
    services.set(|held| {
        held.changes += 1;
        held.items[1].changed = held.changes;
    });
    pull(env, connection)?;
    let moved: bool = env.scalar(
        sqlx::query_scalar(
            "SELECT p.name = 'Inbox' FROM tasks t JOIN projects p ON p.id = t.project_id \
             WHERE t.id = $1",
        )
        .bind(id(&made)?),
    )?;
    if !moved {
        return Err("a task moved to the Inbox kept its project".into());
    }
    Ok(())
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

/// Slack posts the reply but its answer is lost, and the task is reopened and
/// done again before the retry.
fn done_again_before_retry(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let task = task_in_both(env, &ws)?;
    services.set(|held| held.slack_loses = 1);
    let send = |action: &str| ws.post(&format!("/tasks/{task}/{action}"), json!({}))?.ok();
    send("complete")?;
    failed(env, &task)?;
    services.until("the done task in Todoist", |held| held.completions == 1)?;
    send("reopen")?;
    // Both services' pushes are queued together. Slack's must see the task open.
    services.until("the reopened task in Todoist", |held| {
        held.items.iter().all(|item| !item.checked)
    })?;
    until("the reopening's pushes", || {
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE kind = 'Integrations::PushJob' \
                 AND args ->> 'record_id' = $1 AND last_error IS NULL",
            )
            .bind(task.clone()),
        )?;
        Ok(left == 0)
    })?;
    send("complete")?;
    services.until("the second reply", |held| held.messages.len() == 2)?;
    retry(env, &task)?;
    services.messages(&[DONE, DONE])
}

/// Before each connection had its own job, one job without a connection was
/// queued for the account.
fn old_version_pushed(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let task = task_in_both(env, &ws)?;
    env.exec(
        sqlx::query("UPDATE tasks SET status = 'done', completed_at = now() WHERE id = $1")
            .bind(id(&task)?),
    )?;
    run_job(
        env,
        "Integrations::PushJob",
        json!({ "account_id": ws.account_id.to_string(), "record_type": "Task", "record_id": task,
            "action": "updated", "changed": ["status"] }),
    )?;
    retry(env, &task)?;
    services.messages(&[DONE])?;
    match services.held.lock().unwrap().completions {
        1 => Ok(()),
        other => Err(format!("Todoist completed the task {other} times")),
    }
}

/// Todoist keeps a task without a project in its Inbox, which is a project
/// here once it is imported.
fn own_task_not_moved(env: &Env) -> Outcome {
    let _services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = ws.create("/tasks", json!({ "title": "Water the plants" }))?;
    until("the task's link", || Ok(links(env, connection)? == 2))?;
    retry(env, &task)?;
    pull(env, connection)?;
    if in_project(env, &task)? {
        return Err("the task moved to the Inbox project".into());
    }
    Ok(())
}

/// Two tasks are deleted while Todoist is down: one that it never got, and
/// one that it added but whose answer was lost.
fn deleted_task_not_added(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    services.set(|held| {
        held.add("Call Sam".into());
        held.todoist_loses = 1;
    });
    let lost = ws.create("/tasks", json!({ "title": "Buy tape" }))?;
    failed(env, &lost)?;
    services.titles(&["Call Sam", "Buy tape"])?;
    services.set(|held| held.todoist_down = true);
    let never = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &never)?;
    for task in [&lost, &never] {
        ws.delete(&format!("/tasks/{task}"))?.ok()?;
        until("the delete's push", || {
            let queued: i64 = env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM queue_jobs WHERE kind = 'Integrations::PushJob' \
                     AND args ->> 'record_id' = $1 AND args ->> 'action' = 'deleted'",
                )
                .bind(task.clone()),
            )?;
            Ok(queued == 1)
        })?;
        give_up(env, task)?;
    }

    services.set(|held| held.todoist_down = false);
    pull(env, connection)?;
    pull(env, connection)?;
    services.titles(&["Call Sam"])?;
    let titles: Vec<String> = env.scalar(
        sqlx::query_scalar("SELECT array_agg(title::text) FROM tasks WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if titles != ["Call Sam"] {
        return Err(format!("Aquamarine holds {titles:?}"));
    }
    Ok(())
}
