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
        "service-sync/todoist-lost-task-changed-there",
        lost_task_changed_there,
    ),
    case(
        "service-sync/todoist-lost-task-not-certain",
        lost_task_not_certain,
    ),
    case("service-sync/todoist-lost-twins", lost_twins),
    case(
        "service-sync/todoist-lost-task-edited-here",
        lost_task_edited_here,
    ),
    case(
        "service-sync/todoist-lost-task-sent-during-a-sync",
        lost_task_sent_during_a_sync,
    ),
    case(
        "service-sync/todoist-lost-project-edited-here",
        lost_project_edited_here,
    ),
    case(
        "service-sync/todoist-own-task-with-the-name",
        own_task_with_the_name,
    ),
    case(
        "service-sync/todoist-own-task-after-an-expired-token",
        own_task_after_an_expired_token,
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
    case(
        "service-sync/todoist-deleted-during-a-sync",
        deleted_during_a_sync,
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
    /// A project instead of a task; `content` is its name.
    project: bool,
    content: String,
    description: String,
    /// As Todoist counts it, or 0 for none.
    priority: i64,
    due: Value,
    checked: bool,
    deleted: bool,
    added_at: String,
    /// Empty until the member changes it there.
    updated_at: String,
    /// The change of [`Held::changes`] that wrote it last.
    changed: usize,
}

/// What the services hold, and how many of the next calls go wrong.
#[derive(Default)]
struct Held {
    /// Todoist's tasks, all in its Inbox, and projects; the id is the place in
    /// the list.
    items: Vec<Item>,
    /// Counts the changes to `items`. The sync token is the count so far.
    changes: usize,
    completions: usize,
    /// Commands that Todoist has done.
    done: Vec<String>,
    messages: Vec<String>,
    todoist_loses: usize,
    todoist_down: bool,
    /// Todoist answers any token with everything, as if it had expired.
    todoist_forgets: bool,
    todoist_keeps: usize,
    /// Holds the answers to requests with this in their body.
    holds: Option<&'static str>,
    held: bool,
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

impl Item {
    fn updated_at(&self) -> &str {
        if self.updated_at.is_empty() {
            return &self.added_at;
        }
        &self.updated_at
    }

    /// Writes the fields that a command has, and leaves the others.
    fn write(&mut self, args: &Value) {
        let text = |key: &str| args[key].as_str().map(String::from);
        if let Some(content) = text("content").or(text("name")) {
            self.content = content;
        }
        if let Some(description) = text("description") {
            self.description = description;
        }
        if let Some(priority) = args["priority"].as_i64() {
            self.priority = priority;
        }
        if let Some(due) = args.get("due") {
            self.due = due.clone();
        }
    }
}

impl Held {
    fn add(&mut self, content: String) -> usize {
        self.changes += 1;
        self.items.push(Item {
            content,
            changed: self.changes,
            added_at: chrono::Utc::now().to_rfc3339(),
            ..Item::default()
        });
        self.items.len() - 1
    }

    /// Changes a task as the member does in Todoist, a minute after its add.
    fn edit(&mut self, at: usize, change: impl FnOnce(&mut Item)) {
        self.items[at].updated_at =
            (chrono::Utc::now() + chrono::TimeDelta::minutes(1)).to_rfc3339();
        self.changes += 1;
        self.items[at].changed = self.changes;
        change(&mut self.items[at]);
    }

    /// Todoist's sync. A command whose uuid it has done before isn't done
    /// again, and the answer doesn't name the task that it added.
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
            if command["type"] == "item_delete" && take(&mut self.todoist_keeps) {
                status[&uuid] = json!({ "error": "Try again later" });
                continue;
            }
            let added = if self.done.contains(&uuid) {
                None
            } else {
                let mut added = None;
                match (command["type"].as_str(), at) {
                    (Some("item_add"), _) => {
                        let at = self.add(String::new());
                        self.items[at].write(&command["args"]);
                        added = Some(at);
                    }
                    (Some("project_add"), _) => {
                        let at = self.add(String::new());
                        self.items[at].project = true;
                        self.items[at].write(&command["args"]);
                        added = Some(at);
                    }
                    (Some("item_update" | "project_update"), Some(at)) => {
                        self.items[at].write(&command["args"]);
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
                self.done.push(uuid.clone());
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
        // `*` asks for everything that is neither finished nor deleted.
        let since = field(body, "sync_token")
            .parse()
            .ok()
            .filter(|_| !self.todoist_forgets);
        let changed = |project: bool| {
            self.items.iter().enumerate().filter(move |(_, item)| {
                item.project == project
                    && since.map_or(!item.checked && !item.deleted, |since| item.changed > since)
            })
        };
        let items: Vec<Value> = changed(false)
            .filter(|_| resources.contains("items"))
            .map(|(id, item)| {
                json!({ "id": id.to_string(), "content": item.content,
                    "description": item.description, "due": item.due,
                    "checked": item.checked, "is_deleted": item.deleted,
                    "priority": item.priority.max(1), "added_at": item.added_at,
                    "updated_at": item.updated_at(), "project_id": "inbox" })
            })
            .collect();
        // The Inbox never changes, so only a full sync has it.
        let mut projects = Vec::new();
        if resources.contains("projects") {
            if since.is_none() {
                projects.push(json!({ "id": "inbox", "name": "Inbox", "inbox_project": true }));
            }
            projects.extend(changed(true).map(|(id, item)| {
                json!({ "id": id.to_string(), "name": item.content, "is_archived": false,
                    "is_deleted": item.deleted, "created_at": item.added_at,
                    "updated_at": item.updated_at() })
            }));
        }
        http(
            &json!({ "sync_token": self.changes.to_string(), "sync_status": status,
            "full_sync": since.is_none(),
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
        let stopped = stop.clone();
        let listener = listen_raw(port()?, requests, stop.clone(), move |request, _| {
            while !stopped.load(Ordering::Relaxed) {
                let mut now = now.lock().unwrap();
                now.held = now.holds.is_some_and(|text| request.body.contains(text));
                if !now.held {
                    break;
                }
                drop(now);
                std::thread::sleep(Duration::from_millis(20));
            }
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

    /// Runs `during` while the answer to a request with `text` in its body is
    /// held. No transaction of the server's is open then.
    fn holding(
        &self,
        env: &Env,
        text: &'static str,
        start: impl FnOnce() -> Outcome + Send,
        during: impl FnOnce() -> Outcome,
    ) -> Outcome {
        self.set(|held| held.holds = Some(text));
        std::thread::scope(|scope| {
            let start = scope.spawn(start);
            let held = self
                .until("the held request", |held| held.held)
                .and_then(|()| no_open_transaction(env))
                .and_then(|()| during());
            self.set(|held| held.holds = None);
            let started = start.join().map_err(|_| "the start panicked".to_string())?;
            held.and(started)
        })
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

/// Gives the server 3 seconds, less than its requests may take.
fn no_open_transaction(env: &Env) -> Outcome {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let open: i64 = env.scalar(sqlx::query_scalar(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() \
             AND state = 'idle in transaction'",
        ))?;
        if open == 0 {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err("a transaction is open during a request".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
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

/// Pushes a change of `task` and waits for it, as the push that the change
/// itself queues can come later.
fn push_now(env: &Env, connection: Uuid, task: &str, action: &str) -> Outcome {
    run_job(
        env,
        "Integrations::PushJob",
        json!({ "connection_id": connection.to_string(), "record_type": "Task", "record_id": task,
            "action": action, "changed": ["title"], "change_id": Uuid::new_v4().to_string() }),
    )
}

/// Waits until `count` queries that contain `text` wait for a lock.
fn wait_for_locks(env: &Env, text: &str, count: i64) -> Outcome {
    until("the locks", || {
        let waiting: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' \
                 AND datname = current_database() AND strpos(query, $1) > 0",
            )
            .bind(text.to_string()),
        )?;
        Ok(waiting == count)
    })
}

/// The titles of the workspace's tasks, in order.
fn tasks_here(env: &Env, ws: &Workspace, expected: &[&str]) -> Outcome {
    let titles: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(array_agg(title::text ORDER BY title), '{}') FROM tasks \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if titles == expected {
        return Ok(());
    }
    Err(format!(
        "Aquamarine holds {titles:?}, expected {expected:?}"
    ))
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
/// retry, while the process that made the first attempt still seems to run.
/// An older task there has the same name. Then the service is disconnected
/// while a task is being added.
fn task_added_once(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    services.set(|held| {
        let old = held.add("Buy paint".into());
        held.items[old].added_at = "2026-01-05T09:00:00.000000Z".into();
        held.todoist_loses = 1;
    });
    let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &task)?;
    services.titles(&["Buy paint", "Buy paint"])?;
    env.exec(
        sqlx::query(
            "UPDATE sync_adds SET claimed_until = now() AT TIME ZONE 'UTC' + interval '2 seconds' \
             WHERE connection_id = $1",
        )
        .bind(connection),
    )?;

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
    services.titles(&["Buy paint", "Buy blue paint"])?;
    retry(env, &task)?;
    services.titles(&["Buy paint", "Buy blue paint"])?;
    match links(env, connection)? {
        1 => {}
        other => return Err(format!("the task has {other} links")),
    }

    let mut last = String::new();
    services.holding(
        env,
        "item_add",
        || {
            last = ws.create("/tasks", json!({ "title": "Buy tape" }))?;
            Ok(())
        },
        || {
            // Without the route, which first asks Todoist to revoke the token.
            let mut tx = env.begin()?;
            env.exec_in(&mut tx, sqlx::query("SET LOCAL lock_timeout = '3s'"))?;
            env.exec_in(
                &mut tx,
                sqlx::query("DELETE FROM connections WHERE id = $1").bind(connection),
            )?;
            env.commit(tx)
        },
    )?;
    until("the last push", || {
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE kind = 'Integrations::PushJob' \
                 AND args ->> 'record_id' = $1",
            )
            .bind(last.clone()),
        )?;
        Ok(left == 0)
    })?;
    services.titles(&["Buy paint", "Buy blue paint", "Buy tape"])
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

/// Todoist added the task and its answer was lost. The member renames and
/// finishes it there, and later makes one there with its old name. The push of
/// another task saves the cursor from after that.
fn lost_task_changed_there(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    services.set(|held| held.todoist_loses = 1);
    let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &task)?;
    services.set(|held| {
        held.edit(0, |item| {
            item.content = "Buy red paint".into();
            item.checked = true;
        });
        let later = held.add("Buy paint".into());
        held.items[later].added_at =
            (chrono::Utc::now() + chrono::TimeDelta::minutes(10)).to_rfc3339();
    });
    let other = ws.create("/tasks", json!({ "title": "Buy tape" }))?;
    until("the other task's link", || Ok(links(env, connection)? == 1))?;
    retry(env, &other)?;

    retry(env, &task)?;
    let linked: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT (SELECT external_id FROM sync_links WHERE record_id = $1)")
            .bind(id(&task)?),
    )?;
    if linked.as_deref() != Some("item:0") {
        return Err(format!("the task is linked to {linked:?}"));
    }
    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "title": "Buy blue paint" }),
    )?
    .ok()?;
    push_now(env, connection, &task, "updated")?;
    services.titles(&["Buy blue paint", "Buy paint", "Buy tape"])
}

/// The renamed task can't be told from one that the member made in Todoist at
/// the same time. Then the only task there from that time is one that the
/// member deleted there. Neither is ever added again.
fn lost_task_not_certain(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    services.set(|held| held.todoist_loses = 1);
    let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &task)?;
    services.set(|held| {
        held.edit(0, |item| item.content = "Buy red paint".into());
        held.add("Call Sam".into());
    });
    retry(env, &task)?;
    let edit = |title: &str| -> Outcome {
        ws.patch(&format!("/tasks/{task}"), json!({ "title": title }))?
            .ok()?;
        push_now(env, connection, &task, "updated")
    };
    edit("Buy blue paint")?;
    pull(env, connection)?;
    edit("Buy green paint")?;
    services.titles(&["Buy red paint", "Call Sam"])?;
    tasks_here(env, &ws, &["Buy green paint", "Buy red paint", "Call Sam"])?;
    let kept = |expected: i64| -> Outcome {
        let kept: (i64, i64) = env.scalar(
            sqlx::query_scalar(
                "SELECT (count(*), count(name)) FROM sync_adds WHERE connection_id = $1",
            )
            .bind(connection),
        )?;
        if kept == (expected, 0) {
            return Ok(());
        }
        Err(format!("{} adds are kept, {} with a title", kept.0, kept.1))
    };
    kept(1)?;
    ws.delete(&format!("/tasks/{task}"))?.ok()?;
    push_now(env, connection, &task, "deleted")?;
    kept(0)?;
    services.titles(&["Buy red paint", "Call Sam"])?;

    services.set(|held| held.todoist_loses = 1);
    let task = ws.create("/tasks", json!({ "title": "Buy tape" }))?;
    failed(env, &task)?;
    services.set(|held| held.edit(2, |item| item.deleted = true));
    retry(env, &task)?;
    pull(env, connection)?;
    ws.patch(&format!("/tasks/{task}"), json!({ "title": "Buy glue" }))?
        .ok()?;
    push_now(env, connection, &task, "updated")?;
    services.titles(&["Buy red paint", "Call Sam"])?;
    tasks_here(env, &ws, &["Buy glue", "Buy red paint", "Call Sam"])
}

/// Todoist added two tasks with one name and both answers were lost. Both are
/// found before either is linked.
fn lost_twins(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    services.set(|held| held.todoist_loses = 2);
    let mut twins = Vec::new();
    for _ in 0..2 {
        let task = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
        failed(env, &task)?;
        twins.push(task);
    }
    let mut locked = None;
    services.holding(
        env,
        "item_add",
        || {
            env.exec(
                sqlx::query(
                    "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
                     WHERE args ->> 'record_id' = ANY($1)",
                )
                .bind(twins.clone()),
            )?;
            Ok(())
        },
        || {
            until("both claims", || {
                let claims: i64 = env.scalar(
                    sqlx::query_scalar(
                        "SELECT count(*) FROM sync_adds WHERE connection_id = $1 \
                         AND claimed_until > now() AT TIME ZONE 'UTC'",
                    )
                    .bind(connection),
                )?;
                Ok(claims == 2)
            })?;
            let tx = locked.insert(env.begin()?);
            env.exec_in(
                tx,
                sqlx::query("SELECT 1 FROM connections WHERE id = $1 FOR UPDATE").bind(connection),
            )?;
            Ok(())
        },
    )?;
    let waited = wait_for_locks(env, "SELECT 1 FROM connections WHERE id", 2);
    env.commit(locked.ok_or("the connection was not locked")?)?;
    waited?;
    for task in &twins {
        retry(env, task)?;
    }
    // Theirs and the Inbox's.
    match links(env, connection)? {
        3 => services.titles(&["Buy paint", "Buy paint"]),
        other => Err(format!("there are {other} links")),
    }
}

/// What the task has here: title, notes, status, priority, due date.
type Fields = (String, Option<String>, String, i32, Option<String>);

fn fields(env: &Env, task: &str) -> Result<Fields, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT (title::text, notes, status::text, priority, due_on::text) FROM tasks \
             WHERE id = $1",
        )
        .bind(id(task)?),
    )
}

/// Todoist's title, description, finish, priority and due date of the item.
fn there(services: &Services, at: usize) -> (String, String, bool, i64, Value) {
    let held = services.held.lock().unwrap();
    let item = &held.items[at];
    (
        item.content.clone(),
        item.description.clone(),
        item.checked,
        item.priority,
        item.due["date"].clone(),
    )
}

/// Todoist added the task and its answer was lost. While Todoist is down the
/// member renames, describes and finishes the task here and clears its date,
/// and every push of that fails for good. In Todoist the title and the
/// priority change. The next sync finds the add.
fn lost_task_edited_here(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    services.set(|held| held.todoist_loses = 1);
    let task = ws.create(
        "/tasks",
        json!({ "title": "Buy paint", "due_on": "2026-12-28" }),
    )?;
    failed(env, &task)?;
    services.set(|held| held.todoist_down = true);
    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "title": "Buy blue paint", "notes": "Two tins", "due_on": null }),
    )?
    .ok()?;
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    give_up(env, &task)?;
    services.set(|held| {
        held.todoist_down = false;
        held.edit(0, |item| {
            item.content = "Buy red paint".into();
            item.priority = 4;
        });
    });

    pull(env, connection)?;
    let here = |title: &str| -> Outcome {
        let has = fields(env, &task)?;
        let expected = (
            title.into(),
            Some("Two tins".into()),
            "done".into(),
            3,
            None,
        );
        if has == expected {
            return Ok(());
        }
        Err(format!("the task has {has:?}, expected {expected:?}"))
    };
    here("Buy blue paint")?;
    let blue = (
        "Buy blue paint".into(),
        "Two tins".into(),
        true,
        4,
        json!(null),
    );
    until("the edits in Todoist", || Ok(there(&services, 0) == blue))
        .map_err(|e| format!("{e}: {:?}", there(&services, 0)))?;
    until("the edits' push", || {
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE args ->> 'record_id' = $1 \
                 AND failed_at IS NULL",
            )
            .bind(task.clone()),
        )?;
        Ok(left == 0)
    })?;
    // From here on a later change in Todoist arrives as any other.
    services.set(|held| held.edit(0, |item| item.content = "Buy green paint".into()));
    pull(env, connection)?;
    here("Buy green paint")?;
    pull(env, connection)?;
    here("Buy green paint")?;
    services.titles(&["Buy green paint"])
}

/// A sync has read the task as it was added before a push finds the add and
/// sends the new title. It must not write the old one here.
fn lost_task_sent_during_a_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let first = linked_task(env, &ws, connection)?;
    retry(env, &first)?;
    services.set(|held| held.todoist_loses = 1);
    let lost = ws.create("/tasks", json!({ "title": "Buy tape" }))?;
    failed(env, &lost)?;
    services.set(|held| {
        held.edit(0, |_| {});
        held.edit(1, |item| item.priority = 4);
    });

    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE").bind(id(&first)?),
    )?;
    std::thread::scope(|scope| {
        let pulled = scope.spawn(|| pull(env, connection));
        let sent = wait_for_locks(env, "FROM tasks WHERE account_id", 1).and_then(|()| {
            ws.patch(&format!("/tasks/{lost}"), json!({ "title": "Buy glue" }))?
                .ok()?;
            push_now(env, connection, &lost, "updated")?;
            services.titles(&["Water the plants", "Buy glue"])
        });
        env.commit(tx)?;
        let pulled = pulled.join().map_err(|_| "the sync panicked".to_string())?;
        sent.and(pulled)
    })?;
    tasks_here(env, &ws, &["Buy glue", "Water the plants"])?;
    pull(env, connection)?;
    retry(env, &lost)?;
    let has = fields(env, &lost)?;
    if (has.0.as_str(), has.3) != ("Buy glue", 3) {
        return Err(format!("the task has {has:?}"));
    }
    match there(&services, 1) {
        (title, _, _, 4, _) if title == "Buy glue" => Ok(()),
        other => Err(format!("Todoist has {other:?}")),
    }
}

/// The same for a project that is renamed and archived here, and then for one
/// that is renamed in Todoist.
fn lost_project_edited_here(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let lost = |name: &str| -> Result<String, String> {
        services.set(|held| held.todoist_loses = 1);
        let project = ws.create("/projects", json!({ "name": name }))?;
        failed(env, &project)?;
        Ok(project)
    };
    let project = lost("Garden")?;
    services.set(|held| held.todoist_down = true);
    ws.patch(
        &format!("/projects/{project}"),
        json!({ "name": "Allotment" }),
    )?
    .ok()?;
    env.exec(
        sqlx::query("UPDATE projects SET archived_at = now() WHERE id = $1").bind(id(&project)?),
    )?;
    give_up(env, &project)?;
    services.set(|held| held.todoist_down = false);
    pull(env, connection)?;
    services.until("the new name in Todoist", |held| {
        held.items[0].content == "Allotment"
    })?;

    let other = lost("Kitchen")?;
    services.set(|held| held.edit(1, |item| item.content = "Cellar".into()));
    pull(env, connection)?;
    let names: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT array_agg(name || CASE WHEN archived_at IS NULL THEN '' ELSE ', archived' END \
             ORDER BY name) FROM projects WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if names != ["Allotment, archived", "Cellar", "Inbox"] {
        return Err(format!("Aquamarine holds {names:?}"));
    }
    retry(env, &other)?;
    services.titles(&["Allotment", "Cellar"])
}

/// The member made a task in Todoist just before one with its title was added
/// here and the answer was lost. Neither is taken for the added one, also when
/// that has another name by the retry.
fn own_task_with_the_name(env: &Env) -> Outcome {
    let services = Services::start()?;
    for renamed in [false, true] {
        let ws = env.workspace()?;
        let connection = connect(env, &ws, "todoist", json!({}))?;
        pull(env, connection)?;
        services.set(|held| {
            held.items.clear();
            let own = held.add("Buy milk".into());
            held.items[own].description = "Oat, for Sam".into();
            held.items[own].added_at =
                (chrono::Utc::now() - chrono::TimeDelta::seconds(20)).to_rfc3339();
            held.todoist_loses = 1;
        });
        let task = ws.create("/tasks", json!({ "title": "Buy milk" }))?;
        failed(env, &task)?;
        let mut titles = vec!["Buy milk", "Buy milk"];
        if renamed {
            services.set(|held| held.edit(1, |item| item.content = "Buy cream".into()));
            titles[1] = "Buy cream";
        }
        retry(env, &task)?;
        ws.patch(&format!("/tasks/{task}"), json!({ "title": "Buy tea" }))?
            .ok()?;
        push_now(env, connection, &task, "updated")?;
        services.titles(&titles)?;
        // Both are copied in, once.
        pull(env, connection)?;
        pull(env, connection)?;
        titles.push("Buy tea");
        titles.sort_unstable();
        tasks_here(env, &ws, &titles)?;
        ws.delete(&format!("/tasks/{task}"))?.ok()?;
        push_now(env, connection, &task, "deleted")?;
        retry(env, &task)?;
        pull(env, connection)?;
        let held = services.held.lock().unwrap();
        let own = &held.items[0];
        if held.items.len() != 2 || own.deleted || own.description != "Oat, for Sam" {
            return Err(format!(
                "Todoist has {} tasks; the member's own is deleted: {}, described: {:?}",
                held.items.len(),
                own.deleted,
                own.description
            ));
        }
    }
    Ok(())
}

/// The sync token has expired, so that Todoist leaves out the added task, which
/// is finished there. What is left with its title is the member's own.
fn own_task_after_an_expired_token(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    services.set(|held| {
        held.add("Buy milk".into());
        held.todoist_loses = 1;
    });
    let task = ws.create("/tasks", json!({ "title": "Buy milk" }))?;
    failed(env, &task)?;
    services.set(|held| {
        held.edit(1, |item| item.checked = true);
        held.todoist_forgets = true;
    });
    retry(env, &task)?;
    ws.delete(&format!("/tasks/{task}"))?.ok()?;
    push_now(env, connection, &task, "deleted")?;
    retry(env, &task)?;
    services.titles(&["Buy milk", "Buy milk"])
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
/// but its answer is lost, so that it isn't sent a third time. Nor is one sent
/// for a change when a later one is kept just before it, or before its refusal
/// arrives. A refusal restores what was kept just before it.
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
    services.messages(&[DONE])?;

    const LATER: &str = "UPDATE sync_links SET external_version = $2 \
                         WHERE external_id LIKE 'C0STUDIO:%' AND record_id = $1";
    let later =
        |version: &'static str| Ok::<_, String>(sqlx::query(LATER).bind(id(&task)?).bind(version));
    let push = |change: &str| -> Outcome {
        let connection: String = env.scalar(
            sqlx::query_scalar(
                "SELECT id::text FROM connections WHERE account_id = $1 AND provider = 'slack'",
            )
            .bind(ws.account_id),
        )?;
        env.exec(
            sqlx::query(
                "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) VALUES \
                 ('Integrations::PushJob', $1, now() AT TIME ZONE 'UTC', 5, now())",
            )
            .bind(json!({ "connection_id": connection, "record_type": "Task",
                "record_id": task, "action": "updated", "changed": ["status"],
                "change_id": change })),
        )?;
        Ok(())
    };
    const CHANGE: &str = "eeeeeeee-ffff-7fff-bfff-ffffffffffff";
    let mut tx = env.begin()?;
    env.exec_in(&mut tx, later("fffffffe-ffff-7fff-bfff-ffffffffffff")?)?;
    push(CHANGE)?;
    env.wait_for_lock("UPDATE sync_links")?;
    env.commit(tx)?;
    retry(env, &task)?;
    services.messages(&[DONE])?;

    env.exec(later("0")?)?;
    services.set(|held| {
        held.slack_refuses = 1;
        held.slack_loses = 0;
    });
    services.holding(
        env,
        "text=Done",
        || push(CHANGE),
        || {
            env.exec(later("ffffffff-ffff-7fff-bfff-ffffffffffff")?)?;
            Ok(())
        },
    )?;
    failed(env, &task)?;
    retry(env, &task)?;
    services.messages(&[DONE])?;

    // Two at once: the first is kept and posted but its answer is lost, while
    // the second has read the state from before it. Slack refuses the second.
    const FIRST: &str = "dddddddd-ffff-7fff-bfff-ffffffffffff";
    env.exec(later("0")?)?;
    services.set(|held| held.slack_refuses = 1);
    let mut tx = env.begin()?;
    env.exec_in(&mut tx, later(FIRST)?)?;
    push(CHANGE)?;
    env.wait_for_lock("UPDATE sync_links")?;
    env.commit(tx)?;
    failed(env, &task)?;
    push(FIRST)?;
    until("the first one's retry", || {
        let left: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM queue_jobs WHERE args ->> 'change_id' = $1")
                .bind(FIRST),
        )?;
        Ok(left == 0)
    })?;
    services.messages(&[DONE])?;
    retry(env, &task)?;
    services.messages(&[DONE, DONE])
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
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = ws.create("/tasks", json!({ "title": "Water the plants" }))?;
    until("the task's link", || Ok(links(env, connection)? == 2))?;
    retry(env, &task)?;
    let state = || -> Result<String, String> {
        let row: String = env.scalar(
            sqlx::query_scalar(
                "SELECT row_to_json(c)::text FROM (SELECT clock_timestamp() AS at, status, \
                 last_error, sync_cursor, last_synced_at, updated_at, \
                 (SELECT json_agg(row_to_json(l)) FROM sync_links l WHERE l.connection_id = connections.id) AS links, \
                 (SELECT json_agg(row_to_json(a)) FROM sync_adds a WHERE a.connection_id = connections.id) AS adds, \
                 (SELECT json_agg(json_build_object('title', t.title, 'project', t.project_id)) FROM tasks t WHERE t.account_id = connections.account_id) AS tasks, \
                 (SELECT json_agg(row_to_json(q)) FROM queue_jobs q WHERE q.args::text LIKE '%' || connections.id::text || '%') AS jobs \
                 FROM connections WHERE id = $1) c",
            )
            .bind(connection),
        )?;
        let held = services.held.lock().unwrap();
        let items: Vec<String> = held
            .items
            .iter()
            .map(|i| format!("{} project={} changed={}", i.content, i.project, i.changed))
            .collect();
        Ok(format!("changes={} items={items:?} {row}", held.changes))
    };
    let before = state()?;
    // The push kept the cursor from after its own add.
    services.set(|held| {
        held.changes += 1;
        held.items[0].changed = held.changes;
    });
    // Only the search for the Inbox asks for nothing but the projects.
    services
        .holding(
            env,
            "resource_types=%5B%22projects%22%5D",
            || pull(env, connection),
            || Ok(()),
        )
        .map_err(|e| format!("{e}\nBEFORE {before}\nAFTER {:?}", state()))?;
    if in_project(env, &task)? {
        return Err("the task moved to the Inbox project".into());
    }
    Ok(())
}

/// Two tasks are deleted while Todoist is down: one that it never got, and
/// one that it added but whose answer was lost. It then refuses the first
/// delete.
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

    services.set(|held| {
        held.todoist_down = false;
        held.todoist_keeps = 1;
    });
    pull(env, connection)?;
    pull(env, connection)?;
    services.until("the deletes in Todoist", |held| {
        held.items.iter().filter(|item| !item.deleted).count() == 1
    })?;
    services.titles(&["Call Sam"])?;
    pull(env, connection)?;
    let titles: Vec<String> = env.scalar(
        sqlx::query_scalar("SELECT array_agg(title::text) FROM tasks WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if titles != ["Call Sam"] {
        return Err(format!("Aquamarine holds {titles:?}"));
    }
    Ok(())
}

/// A sync has read two tasks that are deleted here, and then in Todoist,
/// before it comes to them. Todoist's answer to the add of one was lost.
fn deleted_during_a_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let first = linked_task(env, &ws, connection)?;
    let linked = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    until("the second link", || Ok(links(env, connection)? == 2))?;
    retry(env, &linked)?;
    services.set(|held| held.todoist_loses = 1);
    let lost = ws.create("/tasks", json!({ "title": "Buy tape" }))?;
    failed(env, &lost)?;
    services.set(|held| {
        for at in 0..3 {
            held.edit(at, |_| {});
        }
    });

    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE").bind(id(&first)?),
    )?;
    std::thread::scope(|scope| {
        let pulled = scope.spawn(|| pull(env, connection));
        let deleted = wait_for_locks(env, "FROM tasks WHERE account_id", 1).and_then(|()| {
            for task in [&linked, &lost] {
                ws.delete(&format!("/tasks/{task}"))?.ok()?;
                push_now(env, connection, task, "deleted")?;
            }
            services.titles(&["Water the plants"])
        });
        env.commit(tx)?;
        let pulled = pulled.join().map_err(|_| "the sync panicked".to_string())?;
        deleted.and(pulled)
    })?;
    tasks_here(env, &ws, &["Water the plants"])
}
