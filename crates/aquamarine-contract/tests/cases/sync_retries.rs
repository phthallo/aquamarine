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
    case("service-sync/todoist-expired-token", expired_token),
    case(
        "service-sync/todoist-lost-task-with-an-expired-token",
        lost_task_with_an_expired_token,
    ),
    case(
        "service-sync/todoist-changes-there-before-a-push",
        changes_there_before_a_push,
    ),
    case(
        "service-sync/todoist-own-changes-read-back",
        own_changes_read_back,
    ),
    case(
        "service-sync/todoist-project-deleted-here",
        project_deleted_here,
    ),
    case("service-sync/todoist-task-restored", task_restored),
    case("service-sync/todoist-old-link", old_link),
    case("service-sync/todoist-only-edits-sent", only_edits_sent),
    case(
        "service-sync/todoist-only-changes-pulled",
        only_changes_pulled,
    ),
    case(
        "service-sync/todoist-date-moved-before-a-finish",
        date_moved_before_a_finish,
    ),
    case(
        "service-sync/todoist-date-moved-before-a-reopen",
        date_moved_before_a_reopen,
    ),
    case("service-sync/todoist-unsent-date-kept", unsent_date_kept),
    case(
        "service-sync/todoist-repeating-task-finished",
        repeating_task_finished,
    ),
    case(
        "service-sync/todoist-repeating-task-reopened",
        repeating_task_reopened,
    ),
    case(
        "service-sync/todoist-repeating-task-finished-during-a-sync",
        repeating_task_finished_during_a_sync,
    ),
    case(
        "service-sync/todoist-repeating-task-finish-answer-lost",
        repeating_task_answer_lost,
    ),
    case(
        "service-sync/todoist-lost-edit-changed-there",
        lost_edit_changed_there,
    ),
    case(
        "service-sync/todoist-lost-edit-restored-there",
        lost_edit_restored_there,
    ),
    case(
        "service-sync/todoist-lost-project-name-changed-there",
        lost_project_name_changed_there,
    ),
    case(
        "service-sync/todoist-lost-project-name-restored-there",
        lost_project_name_restored_there,
    ),
    case(
        "service-sync/todoist-lost-edit-then-a-priority",
        lost_edit_then_a_priority,
    ),
    case(
        "service-sync/todoist-lost-edit-then-a-finish",
        lost_edit_then_a_finish,
    ),
    case(
        "service-sync/todoist-lost-project-name-then-archived",
        lost_project_name_then_archived,
    ),
    case(
        "service-sync/todoist-lost-date-then-a-deadline",
        lost_date_then_a_deadline,
    ),
    case(
        "service-sync/todoist-lost-edit-made-again",
        lost_edit_made_again,
    ),
    case(
        "service-sync/todoist-unsent-edit-then-another",
        unsent_edit_then_another,
    ),
    case(
        "service-sync/todoist-lost-project-name-given-up",
        lost_project_name_given_up,
    ),
    case(
        "service-sync/todoist-task-edit-lost-during-a-sync",
        task_edit_lost_during_a_sync,
    ),
    case(
        "service-sync/todoist-project-edit-lost-during-a-sync",
        project_edit_lost_during_a_sync,
    ),
    case(
        "service-sync/todoist-lost-finish-unticked-there",
        lost_finish_unticked_there,
    ),
    case(
        "service-sync/todoist-lost-edit-given-up",
        lost_edit_given_up,
    ),
    case(
        "service-sync/todoist-date-cleared-there",
        date_cleared_there,
    ),
    case("service-sync/todoist-project-restored", project_restored),
    case(
        "service-sync/todoist-project-deleted-and-restored-there",
        project_restored_there,
    ),
    case(
        "service-sync/todoist-task-of-a-deleted-project-edited",
        task_of_a_deleted_project_edited,
    ),
    case(
        "service-sync/todoist-lost-edit-with-an-expired-token",
        lost_edit_with_an_expired_token,
    ),
    case(
        "service-sync/todoist-lost-delete-with-an-expired-token",
        lost_delete_with_an_expired_token,
    ),
    case("service-sync/todoist-two-syncs-at-once", two_syncs_at_once),
    case(
        "service-sync/todoist-repeating-task-finished-again",
        repeating_task_finished_again,
    ),
    case(
        "service-sync/todoist-lost-edit-answered-during-a-full-sync",
        lost_edit_answered_during_a_full_sync,
    ),
    case(
        "service-sync/todoist-old-link-beside-a-lost-edit",
        old_link_beside_a_lost_edit,
    ),
    case(
        "service-sync/todoist-disconnected-during-a-sync",
        disconnected_during_a_sync,
    ),
    case(
        "service-sync/todoist-lost-edit-answered-as-a-sync-ends",
        lost_edit_answered_as_a_sync_ends,
    ),
    case(
        "service-sync/todoist-repeating-task-finished-then-wont-do",
        repeating_task_finished_then_wont_do,
    ),
    case(
        "service-sync/todoist-task-moved-before-its-project-is-deleted",
        task_moved_before_a_delete,
    ),
    case(
        "service-sync/todoist-task-moved-read-before-the-project-delete",
        task_moved_read_before_a_delete,
    ),
    case(
        "service-sync/todoist-task-restored-in-another-project",
        task_restored_elsewhere,
    ),
    case(
        "service-sync/todoist-project-deleted-there-during-a-sync",
        project_deleted_there_during_a_sync,
    ),
    case(
        "service-sync/todoist-deletes-while-tasks-are-reordered",
        deleted_there_while_reordered,
    ),
    case(
        "service-sync/todoist-project-deleted-during-a-sync",
        project_deleted_during_a_sync,
    ),
    case("service-sync/todoist-projects-merged", projects_merged),
    case(
        "service-sync/todoist-merged-project-deleted-there",
        merged_project_deleted_there,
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
    /// With `is_recurring`, the task repeats every day.
    due: Value,
    checked: bool,
    deleted: bool,
    /// The project of a task that isn't in the Inbox.
    within: Option<String>,
    /// The task that this one is under.
    parent: Option<String>,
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
    /// Todoist refuses the tokens before this one.
    todoist_expired: usize,
    /// Syncs of tasks and projects that asked for everything.
    full_syncs: usize,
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

    /// A repeating task stays open and moves to its next day.
    fn complete(&mut self) {
        let date = self.due["date"].as_str().unwrap_or_default();
        if self.due["is_recurring"] == true
            && let Ok(date) = date.parse::<chrono::NaiveDate>()
        {
            self.due["date"] = json!((date + chrono::TimeDelta::days(1)).to_string());
        } else {
            self.checked = true;
        }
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
        if let Some(project) = text("project_id") {
            self.within = Some(project);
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

    /// The place of the newest item with this name. A push that an earlier case
    /// left can add one of its own between a case's items.
    fn named(&self, name: &str) -> Option<usize> {
        self.items.iter().rposition(|item| item.content == name)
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
        let token = field(body, "sync_token").parse::<usize>().ok();
        if token.is_some_and(|token| token < self.todoist_expired) {
            return http(&json!({ "error": "Invalid sync token" })).replacen(
                "200 OK",
                "400 Bad Request",
                1,
            );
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
            let gone = at.is_some_and(|at| self.items[at].deleted);
            if gone && command["type"] != "item_delete" && !self.done.contains(&uuid) {
                status[&uuid] = json!({ "error": "Item not found" });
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
                    (Some("item_move"), Some(at)) => {
                        self.items[at].write(&command["args"]);
                        self.items[at].parent = None;
                        for under in 0..self.items.len() {
                            if self.items[under].parent == Some(at.to_string()) {
                                self.items[under].within = self.items[at].within.clone();
                                self.items[under].changed = self.changes + 1;
                            }
                        }
                    }
                    (Some("item_complete"), Some(at)) => {
                        self.items[at].complete();
                        self.completions += 1;
                    }
                    (Some("item_uncomplete"), Some(at)) => self.items[at].checked = false,
                    (Some("item_delete"), Some(at)) => self.items[at].deleted = true,
                    (Some("project_delete"), Some(at)) => {
                        self.items[at].deleted = true;
                        let project = Some(at.to_string());
                        for item in &mut self.items {
                            if item.within == project {
                                item.deleted = true;
                                item.changed = self.changes + 1;
                            }
                        }
                    }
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
        let since = token.filter(|_| !self.todoist_forgets);
        if since.is_none() && resources.contains("items") && resources.contains("projects") {
            self.full_syncs += 1;
        }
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
                    "updated_at": item.updated_at(), "parent_id": item.parent,
                    "project_id": item.within.as_deref().unwrap_or("inbox") })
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

/// Waits until each push of `record` was answered or has failed.
fn tried(env: &Env, record: &str) -> Outcome {
    until("the new pushes", || {
        let left: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE kind = 'Integrations::PushJob' \
                 AND args ->> 'record_id' = $1 AND last_error IS NULL",
            )
            .bind(record.to_string()),
        )?;
        Ok(left == 0)
    })
}

/// Makes an `edit` of a linked record and waits until Todoist has answered its
/// push, which is queued a moment after the edit.
fn answered(env: &Env, record: &str, edit: impl FnOnce() -> Outcome) -> Outcome {
    let last = || -> Result<Option<String>, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT external_version::jsonb ->> 'pushed_at' FROM sync_links \
                 WHERE record_id = $1",
            )
            .bind(id(record)?),
        )
    };
    let before = last()?;
    edit()?;
    until("Todoist's answer", || {
        let now = last()?;
        Ok(now.is_some() && now != before)
    })?;
    tried(env, record)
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

/// How many queries that contain `text` wait for a lock.
fn waiting(env: &Env, text: &str) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' \
             AND datname = current_database() AND strpos(query, $1) > 0",
        )
        .bind(text.to_string()),
    )
}

/// Waits until `count` queries that contain `text` wait for a lock.
fn wait_for_locks(env: &Env, text: &str, count: i64) -> Outcome {
    until("the locks", || Ok(waiting(env, text)? == count))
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
    make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    services.set(|held| held.edit(1, |item| item.within = Some("2".into())));
    pull(env, connection)?;
    placed(env, &made, ("Call Sam", None, Some("Garden")))?;
    services.set(|held| held.edit(1, |item| item.within = None));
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
    tried(env, &task)?;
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
    services.set(|held| held.edit(0, |item| item.priority = 4));
    // Only the search for the Inbox asks for nothing but the projects.
    services.holding(
        env,
        "resource_types=%5B%22projects%22%5D",
        || pull(env, connection),
        || Ok(()),
    )?;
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

/// Makes a record here and waits until its link is saved.
fn make(env: &Env, ws: &Workspace, path: &str, attrs: Value) -> Result<String, String> {
    let record = ws.create(path, attrs)?;
    until("the record's link", || {
        env.scalar(
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sync_links WHERE record_id = $1)")
                .bind(id(&record)?),
        )
    })?;
    retry(env, &record)?;
    Ok(record)
}

/// Changes a task here and waits until Todoist has its title.
fn change(env: &Env, ws: &Workspace, services: &Services, task: &str, attrs: Value) -> Outcome {
    let title = attrs["title"].as_str().unwrap_or_default().to_string();
    ws.patch(&format!("/tasks/{task}"), attrs)?.ok()?;
    services.until("the new title in Todoist", |held| {
        held.items.iter().any(|item| item.content == title)
    })?;
    retry(env, task)
}

/// Deletes a record here and waits until Todoist has deleted it.
fn delete(env: &Env, ws: &Workspace, services: &Services, path: &str, at: usize) -> Outcome {
    ws.delete(path)?.ok()?;
    services.until("the delete in Todoist", |held| held.items[at].deleted)?;
    retry(env, path.rsplit('/').next().unwrap_or_default())
}

/// The task's title, its deadline and the name of its project.
fn placed(env: &Env, task: &str, expected: (&str, Option<&str>, Option<&str>)) -> Outcome {
    let has: (String, Option<String>, Option<String>) = env.scalar(
        sqlx::query_scalar(
            "SELECT (t.title::text, t.due_on::text, p.name::text) FROM tasks t \
             LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = $1",
        )
        .bind(id(task)?),
    )?;
    if (has.0.as_str(), has.1.as_deref(), has.2.as_deref()) == expected {
        return Ok(());
    }
    Err(format!("the task has {has:?}, expected {expected:?}"))
}

/// Fails when the last sync did, and unless it asked for everything `times`.
fn synced(env: &Env, connection: Uuid, services: &Services, times: usize) -> Outcome {
    let error: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT last_error::text FROM connections WHERE id = $1")
            .bind(connection),
    )?;
    let full = std::mem::take(&mut services.held.lock().unwrap().full_syncs);
    if error.is_some() || full != times {
        return Err(format!("{full} full syncs, expected {times}; {error:?}"));
    }
    Ok(())
}

/// Todoist refuses the sync token. By then two tasks were renamed here and the
/// pushes of that failed for good; one was linked by a version that didn't note
/// what Todoist had. The member adds one there and renames another.
fn expired_token(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    let mut tasks = Vec::new();
    for title in ["Buy paint", "Buy tape", "Buy glue"] {
        tasks.push(make(env, &ws, "/tasks", json!({ "title": title }))?);
    }
    env.exec(
        sqlx::query("UPDATE sync_links SET external_version = NULL WHERE record_id = $1")
            .bind(id(&tasks[1])?),
    )?;
    services.set(|held| {
        held.items[1].added_at = "2026-01-05T09:00:00.000000Z".into();
        held.todoist_down = true;
    });
    for (task, title) in [(&tasks[0], "Buy blue paint"), (&tasks[1], "Buy wide tape")] {
        ws.patch(&format!("/tasks/{task}"), json!({ "title": title }))?
            .ok()?;
        failed(env, task)?;
        give_up(env, task)?;
    }
    services.set(|held| {
        held.todoist_down = false;
        held.edit(2, |item| item.content = "Buy wood glue".into());
        held.add("Call Sam".into());
        held.todoist_expired = held.changes;
    });

    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    let mut here = vec![
        "Buy blue paint",
        "Buy wide tape",
        "Buy wood glue",
        "Call Sam",
    ];
    tasks_here(env, &ws, &here)?;
    services.set(|held| {
        held.add("Call Tom".into());
    });
    pull(env, connection)?;
    synced(env, connection, &services, 0)?;
    here.push("Call Tom");
    tasks_here(env, &ws, &here)
}

/// Todoist added a task and its answer was lost. By the time a sync brings
/// something new, the token kept from before the add is refused, while the
/// connection's own still works. The task can't be matched, and is copied in
/// once.
fn lost_task_with_an_expired_token(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    services.set(|held| held.todoist_loses = 1);
    let lost = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    failed(env, &lost)?;
    services.set(|held| held.todoist_down = true);
    give_up(env, &lost)?;
    services.set(|held| {
        held.todoist_down = false;
        held.add("Call Sam".into());
        held.todoist_expired = held.changes;
    });
    env.exec(
        sqlx::query("UPDATE connections SET sync_cursor = '2' WHERE id = $1").bind(connection),
    )?;
    services.set(|held| {
        held.add("Call Tom".into());
        held.edit(0, |_| {});
        held.edit(1, |_| {});
    });
    for _ in 0..2 {
        pull(env, connection)?;
        synced(env, connection, &services, 0)?;
        tasks_here(
            env,
            &ws,
            &["Buy paint", "Buy paint", "Call Sam", "Call Tom"],
        )?;
    }
    services.titles(&["Buy paint", "Call Sam", "Call Tom"])
}

/// The member adds a task in Todoist and finishes another there. Before a sync
/// reads that, a new task and a new title are sent from here.
fn changes_there_before_a_push(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    pull(env, connection)?;
    services.set(|held| {
        held.add("Call Sam".into());
        held.edit(0, |item| item.checked = true);
    });
    make(env, &ws, "/tasks", json!({ "title": "Buy tape" }))?;
    change(
        env,
        &ws,
        &services,
        &task,
        json!({ "title": "Buy blue paint" }),
    )?;

    for _ in 0..2 {
        pull(env, connection)?;
        tasks_here(env, &ws, &["Buy blue paint", "Buy tape", "Call Sam"])?;
    }
    match fields(env, &task)?.2.as_str() {
        "done" => services.titles(&["Buy blue paint", "Call Sam", "Buy tape"]),
        other => Err(format!("the task finished in Todoist is {other}")),
    }
}

/// A sync reads what was sent from here. Todoist has no deadline besides the
/// time, and isn't told of a move to another project: both stay.
fn own_changes_read_back(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(
        env,
        &ws,
        "/tasks",
        json!({ "title": "Buy paint", "due_on": "2026-12-31",
            "scheduled_at": "2026-12-28T10:00:00Z" }),
    )?;
    pull(env, connection)?;
    placed(env, &task, ("Buy paint", Some("2026-12-31"), None))?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    change(
        env,
        &ws,
        &services,
        &task,
        json!({ "title": "Buy blue paint", "project_id": project }),
    )?;
    pull(env, connection)?;
    let blue = ("Buy blue paint", Some("2026-12-31"), Some("Garden"));
    placed(env, &task, blue)?;

    // Back to what Todoist had before the last sync.
    for title in ["Buy red paint", "Buy blue paint"] {
        services.set(|held| held.edit(0, |item| item.content = title.into()));
        pull(env, connection)?;
        match fields(env, &task)?.0 {
            here if here == title => {}
            here => return Err(format!("the task is {here:?}, expected {title:?}")),
        }
    }
    Ok(())
}

/// Todoist deletes a project's tasks with it; here they stay.
fn project_deleted_here(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let task = make(
        env,
        &ws,
        "/tasks",
        json!({ "title": "Buy paint", "project_id": project }),
    )?;
    delete(env, &ws, &services, &format!("/projects/{project}"), 0)?;
    retry(env, &task)?;
    services.titles(&[])?;
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy paint"])
}

/// Two tasks are deleted here; Todoist's answer to one delete is lost. Neither
/// comes back until the member restores it there.
fn task_restored(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let mut tasks = Vec::new();
    for title in ["Buy paint", "Buy tape"] {
        tasks.push(make(env, &ws, "/tasks", json!({ "title": title }))?);
    }
    delete(env, &ws, &services, &format!("/tasks/{}", tasks[0]), 0)?;
    services.set(|held| held.todoist_loses = 1);
    ws.delete(&format!("/tasks/{}", tasks[1]))?.ok()?;
    failed(env, &tasks[1])?;
    services.titles(&[])?;
    pull(env, connection)?;
    tasks_here(env, &ws, &[])?;

    services.set(|held| {
        held.edit(0, |item| item.deleted = false);
        held.edit(1, |item| item.deleted = false);
    });
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy paint"])?;
    // The retry isn't a second delete.
    retry(env, &tasks[1])?;
    for _ in 0..2 {
        pull(env, connection)?;
        tasks_here(env, &ws, &["Buy paint", "Buy tape"])?;
    }
    services.titles(&["Buy paint", "Buy tape"])
}

/// Makes the link of `task` one from before digests were kept.
fn age_link(env: &Env, task: &str) -> Outcome {
    env.exec(
        sqlx::query(
            "UPDATE sync_links SET external_version = NULL, external_fields = NULL, \
             pushed_at = now() AT TIME ZONE 'UTC' WHERE record_id = $1",
        )
        .bind(id(task)?),
    )?;
    Ok(())
}

/// Three links are from before digests were kept. One task is finished in
/// Todoist and then renamed here. Two were moved here, and then one is renamed
/// here and one in Todoist.
fn old_link(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let finished = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    let mut moved = Vec::new();
    for title in ["Buy tape", "Buy glue"] {
        let task = json!({ "title": title, "due_on": "2026-12-31",
            "scheduled_at": "2026-12-28T10:00:00Z" });
        moved.push(make(env, &ws, "/tasks", task)?);
    }
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    pull(env, connection)?;
    for task in &moved {
        ws.patch(&format!("/tasks/{task}"), json!({ "project_id": project }))?
            .ok()?;
        push_now(env, connection, task, "updated")?;
        retry(env, task)?;
        age_link(env, task)?;
    }
    age_link(env, &finished)?;

    services.set(|held| {
        held.edit(0, |item| {
            item.checked = true;
            item.priority = 4;
        });
        held.edit(2, |item| item.content = "Buy wood glue".into());
    });
    for (task, title) in [(&finished, "Buy blue paint"), (&moved[0], "Buy wide tape")] {
        change(env, &ws, &services, task, json!({ "title": title }))?;
    }
    pull(env, connection)?;
    let has = fields(env, &finished)?;
    if (has.0.as_str(), has.2.as_str(), has.3) != ("Buy blue paint", "done", 3) {
        return Err(format!("the task finished in Todoist has {has:?}"));
    }
    for (task, title) in moved.iter().zip(["Buy wide tape", "Buy wood glue"]) {
        placed(env, task, (title, Some("2026-12-31"), Some("Garden")))?;
    }
    Ok(())
}

/// A title is sent from here after the priority changed in Todoist, and again
/// after the answer to finishing the task was lost. Neither is undone or done
/// again.
fn only_edits_sent(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(
        env,
        &ws,
        "/tasks",
        json!({ "title": "Buy paint", "due_on": "2026-12-28" }),
    )?;
    services.set(|held| {
        held.edit(0, |item| {
            item.priority = 4;
            item.description = "Two tins".into();
            item.due = json!({ "date": "2026-12-30" });
        });
    });
    let blue = json!({ "title": "Buy blue paint" });
    change(env, &ws, &services, &task, blue)?;
    let there_now = |title: &str, done: bool| -> Outcome {
        let expected = (
            title.into(),
            "Two tins".into(),
            done,
            4,
            json!("2026-12-30"),
        );
        let has = there(&services, 0);
        if has == expected {
            return Ok(());
        }
        Err(format!("Todoist has {has:?}, expected {expected:?}"))
    };
    there_now("Buy blue paint", false)?;
    pull(env, connection)?;
    let has = fields(env, &task)?;
    let date = Some("2026-12-30".to_string());
    if (&has.0, has.3, &has.4) != (&"Buy blue paint".to_string(), 3, &date) {
        return Err(format!("the task has {has:?}"));
    }

    services.set(|held| held.todoist_loses = 1);
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    failed(env, &task)?;
    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "title": "Buy red paint" }),
    )?
    .ok()?;
    push_now(env, connection, &task, "updated")?;
    retry(env, &task)?;
    there_now("Buy red paint", true)?;
    match services.held.lock().unwrap().completions {
        1 => Ok(()),
        other => Err(format!("Todoist completed the task {other} times")),
    }
}

/// A task was moved and given a deadline here, and the push of another one's
/// title failed for good. Then one field of each changes in Todoist, and later
/// the first one's project. A project archived here is renamed there.
fn only_changes_pulled(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    let moved = make(
        env,
        &ws,
        "/tasks",
        json!({ "title": "Buy paint", "scheduled_at": "2026-12-28T10:00:00Z" }),
    )?;
    let renamed = make(env, &ws, "/tasks", json!({ "title": "Buy tape" }))?;
    let garden = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let kitchen = make(env, &ws, "/projects", json!({ "name": "Kitchen" }))?;
    pull(env, connection)?;
    ws.patch(
        &format!("/tasks/{moved}"),
        json!({ "project_id": garden, "due_on": "2026-12-31" }),
    )?
    .ok()?;
    push_now(env, connection, &moved, "updated")?;
    services.set(|held| held.todoist_down = true);
    ws.patch(
        &format!("/tasks/{renamed}"),
        json!({ "title": "Buy wide tape" }),
    )?
    .ok()?;
    failed(env, &renamed)?;
    give_up(env, &renamed)?;
    services.set(|held| held.todoist_down = false);
    ws.post(&format!("/projects/{kitchen}/archive"), json!({}))?
        .ok()?;
    services.set(|held| {
        held.edit(0, |item| item.content = "Buy red paint".into());
        held.edit(1, |item| item.priority = 4);
        held.edit(3, |item| item.content = "Cellar".into());
    });

    for _ in 0..2 {
        pull(env, connection)?;
        placed(
            env,
            &moved,
            ("Buy red paint", Some("2026-12-31"), Some("Garden")),
        )?;
        let has = fields(env, &renamed)?;
        if (has.0.as_str(), has.3) != ("Buy wide tape", 3) {
            return Err(format!("the renamed task has {has:?}"));
        }
        synced(env, connection, &services, 0)?;
    }
    let project: String = env.scalar(
        sqlx::query_scalar(
            "SELECT name || CASE WHEN archived_at IS NULL THEN '' ELSE ', archived' END \
             FROM projects WHERE id = $1",
        )
        .bind(id(&kitchen)?),
    )?;
    if project != "Cellar, archived" {
        return Err(format!("the archived project is {project:?}"));
    }
    // The title that failed goes with the next edit.
    ws.patch(
        &format!("/tasks/{renamed}"),
        json!({ "notes": "Ten rolls" }),
    )?
    .ok()?;
    services.until("the title in Todoist", |held| {
        held.items[1].content == "Buy wide tape" && held.items[1].priority == 4
    })?;
    services.set(|held| held.edit(0, |item| item.within = Some("3".into())));
    pull(env, connection)?;
    let there = ("Buy red paint", Some("2026-12-31"), Some("Cellar"));
    placed(env, &moved, there)
}

/// Finishes or reopens a task here and waits until Todoist has been told.
fn tell(env: &Env, ws: &Workspace, services: &Services, task: &str, action: &str) -> Outcome {
    let before = services.held.lock().unwrap().done.len();
    ws.post(&format!("/tasks/{task}/{action}"), json!({}))?
        .ok()?;
    services.until("the new status in Todoist", |held| held.done.len() > before)?;
    retry(env, task)
}

/// Whether the task is done here, and its due date.
fn stands(env: &Env, task: &str, done: bool, due: &str) -> Outcome {
    let has = fields(env, task)?;
    if (has.2 == "done", has.4.as_deref()) == (done, Some(due)) {
        return Ok(());
    }
    Err(format!(
        "the task has {has:?}, expected done {done} and {due}"
    ))
}

fn date_moved_before_a_finish(env: &Env) -> Outcome {
    date_moved(env, false)
}

fn date_moved_before_a_reopen(env: &Env) -> Outcome {
    date_moved(env, true)
}

/// The due date moves in Todoist just before the task is finished here, or
/// before it is `reopened`.
fn date_moved(env: &Env, reopened: bool) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = json!({ "title": "Buy paint", "due_on": "2026-12-28" });
    let task = make(env, &ws, "/tasks", task)?;
    if reopened {
        tell(env, &ws, &services, &task, "complete")?;
    }
    pull(env, connection)?;
    stands(env, &task, reopened, "2026-12-28")?;
    services.set(|held| held.edit(0, |item| item.due = json!({ "date": "2026-12-30" })));
    let action = if reopened { "reopen" } else { "complete" };
    tell(env, &ws, &services, &task, action)?;
    if there(&services, 0).2 == reopened {
        return Err(format!("Todoist wasn't told of {action}"));
    }
    for _ in 0..2 {
        pull(env, connection)?;
        stands(env, &task, !reopened, "2026-12-30")?;
    }
    Ok(())
}

/// A due date was set here and every push of it failed. It stays when the date
/// moves in Todoist too, and goes with the finish.
fn unsent_date_kept(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = json!({ "title": "Buy paint", "due_on": "2026-12-28" });
    let task = make(env, &ws, "/tasks", task)?;
    pull(env, connection)?;
    services.set(|held| held.todoist_down = true);
    ws.patch(&format!("/tasks/{task}"), json!({ "due_on": "2027-01-05" }))?
        .ok()?;
    failed(env, &task)?;
    give_up(env, &task)?;
    services.set(|held| {
        held.todoist_down = false;
        held.edit(0, |item| item.due = json!({ "date": "2027-01-02" }));
    });
    pull(env, connection)?;
    stands(env, &task, false, "2027-01-05")?;
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    services.until("the finish and the date in Todoist", |held| {
        held.items[0].checked && held.items[0].due["date"] == "2027-01-05"
    })?;
    pull(env, connection)?;
    stands(env, &task, true, "2027-01-05")
}

/// A task that repeats every day in Todoist, from 28 December, and is here too.
fn repeating_task(
    env: &Env,
    ws: &Workspace,
    services: &Services,
    connection: Uuid,
) -> Result<String, String> {
    pull(env, connection)?;
    let task = json!({ "title": "Water the plants", "due_on": "2026-12-28" });
    let task = make(env, ws, "/tasks", task)?;
    services.set(|held| {
        held.edit(0, |item| {
            item.due = json!({ "date": "2026-12-28", "is_recurring": true });
        });
    });
    pull(env, connection)?;
    Ok(task)
}

/// Fails unless Todoist finished `times` occurrences.
fn completed(services: &Services, times: usize) -> Outcome {
    match services.held.lock().unwrap().completions {
        now if now == times => Ok(()),
        now => Err(format!("Todoist completed the task {now} times")),
    }
}

/// Finishing a repeating task moves it to its next day in Todoist, and a sync
/// brings that here.
fn repeating_task_finished(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = repeating_task(env, &ws, &services, connection)?;
    for due in ["2026-12-29", "2026-12-30"] {
        tell(env, &ws, &services, &task, "complete")?;
        for _ in 0..2 {
            pull(env, connection)?;
            stands(env, &task, false, due)?;
        }
    }
    completed(&services, 2)
}

/// A repeating task is finished and reopened here before the next sync. Todoist
/// keeps the next day.
fn repeating_task_reopened(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = repeating_task(env, &ws, &services, connection)?;
    tell(env, &ws, &services, &task, "complete")?;
    tell(env, &ws, &services, &task, "reopen")?;
    for _ in 0..2 {
        pull(env, connection)?;
        stands(env, &task, false, "2026-12-29")?;
    }
    completed(&services, 1)
}

/// A sync reads the repeating task while the finish is being sent.
fn repeating_task_finished_during_a_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = repeating_task(env, &ws, &services, connection)?;
    services.holding(
        env,
        "item_complete",
        || {
            ws.post(&format!("/tasks/{task}/complete"), json!({}))?
                .ok()
                .map(|_| ())
        },
        || {
            services.set(|held| held.edit(0, |item| item.priority = 4));
            pull(env, connection)
        },
    )?;
    services.until("the finish in Todoist", |held| held.completions == 1)?;
    retry(env, &task)?;
    for _ in 0..2 {
        pull(env, connection)?;
        stands(env, &task, false, "2026-12-29")?;
    }
    completed(&services, 1)
}

/// Todoist finished a repeating task and its answer was lost. No, one or two
/// syncs come before the retry.
fn repeating_task_answer_lost(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = repeating_task(env, &ws, &services, connection)?;
    for (syncs, due) in [(0, "2026-12-29"), (1, "2026-12-30"), (2, "2026-12-31")] {
        services.set(|held| held.todoist_loses = 1);
        ws.post(&format!("/tasks/{task}/complete"), json!({}))?
            .ok()?;
        failed(env, &task)?;
        for _ in 0..syncs {
            pull(env, connection)?;
            stands(env, &task, true, due)?;
        }
        retry(env, &task)?;
        for _ in 0..2 {
            pull(env, connection)?;
            stands(env, &task, false, due)
                .map_err(|e| format!("{syncs} syncs before the retry: {e}"))?;
        }
    }
    completed(&services, 3)
}

fn lost_edit_changed_there(env: &Env) -> Outcome {
    lost_edit(env, "/tasks", false, None)
}

fn lost_edit_restored_there(env: &Env) -> Outcome {
    lost_edit(env, "/tasks", true, None)
}

fn lost_project_name_changed_there(env: &Env) -> Outcome {
    lost_edit(env, "/projects", false, None)
}

fn lost_project_name_restored_there(env: &Env) -> Outcome {
    lost_edit(env, "/projects", true, None)
}

fn lost_edit_then_a_priority(env: &Env) -> Outcome {
    lost_edit(env, "/tasks", false, Some("priority"))
}

fn lost_edit_then_a_finish(env: &Env) -> Outcome {
    lost_edit(env, "/tasks", false, Some("status"))
}

fn lost_project_name_then_archived(env: &Env) -> Outcome {
    lost_edit(env, "/projects", false, Some("archived"))
}

/// The title or name of a task or project here.
fn called(env: &Env, path: &str, record: &str, expected: &str) -> Outcome {
    let query = match path {
        "/tasks" => "SELECT title::text FROM tasks WHERE id = $1",
        _ => "SELECT name::text FROM projects WHERE id = $1",
    };
    let has: String = env.scalar(sqlx::query_scalar(query).bind(id(record)?))?;
    if has == expected {
        return Ok(());
    }
    Err(format!("Aquamarine has {has:?}, expected {expected:?}"))
}

/// Todoist got a new title and its answer was lost. The member gives it another
/// title there, or the old one again if `restored`, before the retry, which
/// Todoist doesn't do again. Another field can be changed here `then`, also
/// before the retry.
fn lost_edit(env: &Env, path: &str, restored: bool, then: Option<&str>) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let key = if path == "/tasks" { "title" } else { "name" };
    let record = make(env, &ws, path, json!({ key: "Paint 0" }))?;
    pull(env, connection)?;
    let here = |expected: &str| called(env, path, &record, expected);
    for syncs in 0..4 {
        let there = if restored {
            "Paint 0".to_string()
        } else {
            format!("Paint {}", syncs + 1)
        };
        services.set(|held| held.todoist_loses = 1);
        ws.patch(&format!("{path}/{record}"), json!({ key: "Blue paint" }))?
            .ok()?;
        failed(env, &record)?;
        services.set(|held| held.edit(0, |item| item.content = there.clone()));
        for _ in 0..syncs {
            pull(env, connection)?;
            here("Blue paint")?;
        }
        let done = services.held.lock().unwrap().done.len();
        if let Some(field) = then {
            let odd = syncs % 2 == 1;
            let path = format!("{path}/{record}");
            answered(env, &record, || {
                match (field, odd) {
                    ("priority", _) => ws.patch(&path, json!({ field: syncs % 3 + 1 }))?,
                    ("status", false) => ws.post(&format!("{path}/complete"), json!({}))?,
                    ("status", true) => ws.post(&format!("{path}/reopen"), json!({}))?,
                    (_, false) => ws.post(&format!("{path}/archive"), json!({}))?,
                    (_, true) => ws.post(&format!("{path}/restore"), json!({}))?,
                }
                .ok()
                .map(|_| ())
            })?;
            services.titles(&[&there])?;
        }
        retry(env, &record)?;
        let sent = services.held.lock().unwrap().done.len() - done;
        // Todoist isn't told of an archived project.
        let expected = usize::from(matches!(then, Some("priority" | "status")));
        if sent != expected {
            return Err(format!("Todoist did {sent} commands, expected {expected}"));
        }
        for _ in 0..2 {
            pull(env, connection)?;
            here(&there).map_err(|e| format!("{syncs} syncs before the retry: {e}"))?;
        }
        services.titles(&[&there])?;
    }
    Ok(())
}

/// Todoist got a new time and its answer was lost. The member moves the task
/// there, and gives it a deadline here before the retry.
fn lost_date_then_a_deadline(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    pull(env, connection)?;
    services.set(|held| held.todoist_loses = 1);
    let time = json!({ "scheduled_at": "2026-12-28T10:00:00Z" });
    ws.patch(&format!("/tasks/{task}"), time)?.ok()?;
    failed(env, &task)?;
    let moved = "2026-12-29T10:00:00Z";
    services.set(|held| held.edit(0, |item| item.due = json!({ "date": moved })));
    let deadline = json!({ "due_on": "2026-12-31" });
    answered(env, &task, || {
        ws.patch(&format!("/tasks/{task}"), deadline)?
            .ok()
            .map(|_| ())
    })?;
    retry(env, &task)?;
    let has = there(&services, 0).4;
    if has != moved {
        return Err(format!("Todoist has {has}, expected {moved}"));
    }
    Ok(())
}

/// Todoist got a new title, its answer was lost and the title changes there.
/// Then the same title is given here once more: that is the newest edit, also
/// when the push of the first one sends it. So is another title after that.
fn lost_edit_made_again(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    for (at, path) in ["/tasks", "/projects"].into_iter().enumerate() {
        let (key, kind) = match path {
            "/tasks" => ("title", "Task"),
            _ => ("name", "Project"),
        };
        let record = make(env, &ws, path, json!({ key: "Paint" }))?;
        pull(env, connection)?;
        let edit = |text: &str| {
            ws.patch(&format!("{path}/{record}"), json!({ key: text }))?
                .ok()
        };
        let both = |expected: &str| -> Outcome {
            pull(env, connection)?;
            called(env, path, &record, expected)?;
            let has = there(&services, at).0;
            if has == expected {
                return Ok(());
            }
            Err(format!("Todoist has {has:?}, expected {expected:?}"))
        };
        services.set(|held| held.todoist_loses = 1);
        edit("Blue paint")?;
        failed(env, &record)?;
        services.set(|held| held.edit(at, |item| item.content = "Red paint".into()));
        // Changed and changed back, before a push of that ran.
        env.exec(
            sqlx::query(
                "INSERT INTO changes (account_id, record_type, record_id, action, created_at, \
                 fields) VALUES ($1, $2, $3, 'updated', now() AT TIME ZONE 'UTC', $4)",
            )
            .bind(ws.account_id)
            .bind(kind)
            .bind(id(&record)?)
            .bind(vec![key]),
        )?;
        retry(env, &record)?;
        both("Blue paint")?;

        services.set(|held| held.todoist_loses = 1);
        edit("Green paint")?;
        failed(env, &record)?;
        services.set(|held| held.edit(at, |item| item.content = "Red paint".into()));
        answered(env, &record, || edit("White paint").map(|_| ()))?;
        retry(env, &record)?;
        both("White paint")?;
    }
    Ok(())
}

/// Todoist never got the new titles of two tasks. The next edit of one takes its
/// title along.
fn unsent_edit_then_another(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let mut tasks = Vec::new();
    for title in ["Buy paint", "Buy tape"] {
        tasks.push(make(env, &ws, "/tasks", json!({ "title": title }))?);
    }
    pull(env, connection)?;
    services.set(|held| held.todoist_down = true);
    for (task, title) in tasks.iter().zip(["Buy blue paint", "Buy blue tape"]) {
        ws.patch(&format!("/tasks/{task}"), json!({ "title": title }))?
            .ok()?;
        failed(env, task)?;
    }
    services.set(|held| held.todoist_down = false);
    pull(env, connection)?;
    answered(env, &tasks[0], || {
        ws.patch(&format!("/tasks/{}", tasks[0]), json!({ "priority": 3 }))?
            .ok()
            .map(|_| ())
    })?;
    services.titles(&["Buy blue paint", "Buy tape"])?;
    for task in &tasks {
        retry(env, task)?;
    }
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy blue paint", "Buy blue tape"])?;
    services.titles(&["Buy blue paint", "Buy blue tape"])?;
    match there(&services, 0).3 {
        4 => Ok(()),
        other => Err(format!("Todoist has priority {other}")),
    }
}

/// The last try to send a name failed, and a sync has read past the change that
/// was made there. The name goes with the next change here.
fn lost_project_name_given_up(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    pull(env, connection)?;
    let path = format!("/projects/{project}");
    for (syncs, action) in [(0, "archive"), (1, "restore")] {
        services.set(|held| held.todoist_loses = 1);
        let name = format!("Blue garden {syncs}");
        ws.patch(&path, json!({ "name": name }))?.ok()?;
        failed(env, &project)?;
        services.set(|held| held.edit(0, |item| item.content = "Red garden".into()));
        for _ in 0..syncs {
            pull(env, connection)?;
        }
        services.set(|held| held.todoist_down = true);
        give_up(env, &project)?;
        services.set(|held| held.todoist_down = false);
        pull(env, connection)?;
        env.exec(
            sqlx::query("DELETE FROM queue_jobs WHERE args ->> 'record_id' = $1")
                .bind(project.clone()),
        )?;
        answered(env, &project, || {
            ws.post(&format!("{path}/{action}"), json!({}))?
                .ok()
                .map(|_| ())
        })?;
        pull(env, connection)?;
        called(env, "/projects", &project, &name)?;
        services.titles(&[&name])?;
    }
    Ok(())
}

fn task_edit_lost_during_a_sync(env: &Env) -> Outcome {
    edit_lost_during_a_sync(env, "/tasks")
}

fn project_edit_lost_during_a_sync(env: &Env) -> Outcome {
    edit_lost_during_a_sync(env, "/projects")
}

/// A sync has read a change there and waits for the record, while a new title
/// is sent and its answer is lost. Then the title changes there, and another
/// sync comes before the retry.
fn edit_lost_during_a_sync(env: &Env, path: &str) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let (key, kind, table) = match path {
        "/tasks" => ("title", "Task", "tasks"),
        _ => ("name", "Project", "projects"),
    };
    let mut attrs = json!({ key: "Paint" });
    if kind == "Task" {
        // In a project, as a sync reads the link of one in the Inbox twice.
        attrs["project_id"] = json!(make(env, &ws, "/projects", json!({ "name": "Shed" }))?);
    }
    let record = make(env, &ws, path, attrs)?;
    let at = services.held.lock().unwrap().items.len() - 1;
    pull(env, connection)?;
    services.set(|held| held.edit(at, |item| item.content = "Old paint".into()));
    env.exec(
        sqlx::query(&format!(
            "UPDATE {table} SET {key} = 'Blue paint' WHERE id = $1"
        ))
        .bind(id(&record)?),
    )?;
    let mut tx = env.begin()?;
    let lock = format!("SELECT 1 FROM {table} WHERE id = $1 FOR UPDATE");
    env.exec_in(&mut tx, sqlx::query(&lock).bind(id(&record)?))?;
    std::thread::scope(|scope| {
        let sync = scope.spawn(|| pull(env, connection));
        let pushed =
            wait_for_locks(env, "FOR UPDATE", 1).and_then(|()| {
                services.set(|held| held.todoist_loses = 1);
                env.exec(
                sqlx::query(
                    "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) VALUES \
                     ('Integrations::PushJob', $1, now() AT TIME ZONE 'UTC', 5, now())",
                )
                .bind(json!({ "connection_id": connection.to_string(), "record_type": kind,
                    "record_id": record, "action": "updated", "changed": [key],
                    "change_id": Uuid::new_v4().to_string() })),
            )?;
                failed(env, &record)
            });
        let released = env.commit(tx);
        let synced = sync.join().map_err(|_| "the sync panicked".to_string())?;
        pushed.and(released).and(synced)
    })?;
    services.set(|held| held.edit(at, |item| item.content = "Red paint".into()));
    pull(env, connection)?;
    retry(env, &record)?;
    pull(env, connection)?;
    called(env, path, &record, "Red paint")?;
    match there(&services, at).0.as_str() {
        "Red paint" => Ok(()),
        other => Err(format!("Todoist has {other:?}")),
    }
}

/// Todoist finished a task and its answer was lost. The member unticks it there
/// before the retry.
fn lost_finish_unticked_there(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let due = "2026-12-28";
    let task = json!({ "title": "Buy paint", "due_on": due });
    let task = make(env, &ws, "/tasks", task)?;
    pull(env, connection)?;
    for syncs in 0..3 {
        services.set(|held| held.todoist_loses = 1);
        ws.post(&format!("/tasks/{task}/complete"), json!({}))?
            .ok()?;
        failed(env, &task)?;
        services.set(|held| held.edit(0, |item| item.checked = false));
        for _ in 0..syncs {
            pull(env, connection)?;
            stands(env, &task, true, due)?;
        }
        retry(env, &task)?;
        for _ in 0..2 {
            pull(env, connection)?;
            stands(env, &task, false, due)
                .map_err(|e| format!("{syncs} syncs before the retry: {e}"))?;
        }
    }
    Ok(())
}

/// Todoist got a new title, its answer was lost and the member changes the title
/// there. Syncs read from the same position until the last attempt has failed,
/// and write the other change there once.
fn lost_edit_given_up(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    pull(env, connection)?;
    let state = || -> Result<(String, i64), String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT (sync_cursor::text, (SELECT count(*) FROM changes WHERE record_id = $2)) \
                 FROM connections WHERE id = $1",
            )
            .bind(connection)
            .bind(id(&task)?),
        )
    };
    let (position, _) = state()?;
    services.set(|held| held.todoist_loses = 1);
    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "title": "Buy blue paint" }),
    )?
    .ok()?;
    failed(env, &task)?;
    services.set(|held| {
        held.edit(0, |item| {
            item.content = "Buy red paint".into();
            item.priority = 4;
        });
    });
    pull(env, connection)?;
    let first = state()?;
    for _ in 0..2 {
        pull(env, connection)?;
        let now = state()?;
        if now != first || now.0 != position {
            return Err(format!(
                "the position and changes are {now:?}, were {first:?} and {position} at first"
            ));
        }
    }
    services.set(|held| held.todoist_down = true);
    give_up(env, &task)?;
    services.set(|held| held.todoist_down = false);
    pull(env, connection)?;
    let now = state()?;
    let latest = services.held.lock().unwrap().changes.to_string();
    if now != (latest.clone(), first.1) {
        return Err(format!(
            "the position and changes are {now:?}, expected {latest} and {}",
            first.1
        ));
    }
    let has = fields(env, &task)?;
    if (has.0.as_str(), has.3) != ("Buy blue paint", 3) {
        return Err(format!("the task has {has:?}"));
    }
    Ok(())
}

/// The task's time and deadline here.
fn dates(env: &Env, task: &str, expected: (Option<&str>, Option<&str>)) -> Outcome {
    let has: (Option<String>, Option<String>) = env.scalar(
        sqlx::query_scalar(
            "SELECT (to_char(scheduled_at, 'YYYY-MM-DD HH24:MI'), due_on::text) FROM tasks \
             WHERE id = $1",
        )
        .bind(id(task)?),
    )?;
    if (has.0.as_deref(), has.1.as_deref()) == expected {
        return Ok(());
    }
    Err(format!("the task has {has:?}, expected {expected:?}"))
}

/// The member clears the date of two tasks in Todoist. One has a new time here
/// that Todoist wasn't told of yet, which stays.
fn date_cleared_there(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let mut tasks = Vec::new();
    for title in ["Buy paint", "Buy tape"] {
        let task = json!({ "title": title, "due_on": "2026-12-31",
            "scheduled_at": "2026-12-28T10:00:00Z" });
        tasks.push(make(env, &ws, "/tasks", task)?);
    }
    pull(env, connection)?;
    services.set(|held| held.todoist_down = true);
    let moved = json!({ "scheduled_at": "2026-12-29T10:00:00Z" });
    ws.patch(&format!("/tasks/{}", tasks[1]), moved)?.ok()?;
    failed(env, &tasks[1])?;
    services.set(|held| {
        held.todoist_down = false;
        held.edit(0, |item| item.due = json!(null));
        held.edit(1, |item| item.due = json!(null));
    });
    for _ in 0..2 {
        pull(env, connection)?;
        dates(env, &tasks[0], (None, None))?;
        dates(
            env,
            &tasks[1],
            (Some("2026-12-29 10:00"), Some("2026-12-31")),
        )?;
    }
    retry(env, &tasks[1])?;
    match (there(&services, 0).4, there(&services, 1).4) {
        (cleared, sent) if cleared.is_null() && sent == "2026-12-29T10:00:00Z" => Ok(()),
        other => Err(format!("Todoist has {other:?}")),
    }
}

/// The workspace's tasks with their projects, in order.
fn projects_of(env: &Env, ws: &Workspace, expected: &[&str]) -> Outcome {
    let has: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(array_agg(t.title || COALESCE(' in ' || p.name, '') \
             ORDER BY t.title), '{}') FROM tasks t LEFT JOIN projects p ON p.id = t.project_id \
             WHERE t.account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if has == expected {
        return Ok(());
    }
    Err(format!("Aquamarine holds {has:?}, expected {expected:?}"))
}

/// Restores a project in Todoist with the tasks in it. `named` when Todoist
/// names those as changed too.
fn restore_there(services: &Services, project: usize, named: bool) {
    services.set(|held| {
        held.edit(project, |item| item.deleted = false);
        for at in 0..held.items.len() {
            if held.items[at].within == Some(project.to_string()) {
                if named {
                    held.edit(at, |_| {});
                }
                held.items[at].deleted = false;
            }
        }
    });
}

/// A project with three tasks is deleted here and restored in Todoist. One task
/// was taken out of it here before, and one is put in another project after.
fn project_restored(env: &Env) -> Outcome {
    let services = Services::start()?;
    for named in [true, false] {
        services.set(|held| held.items.clear());
        let ws = env.workspace()?;
        let connection = connect(env, &ws, "todoist", json!({}))?;
        let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
        let mut tasks = Vec::new();
        for title in ["Buy glue", "Buy paint", "Buy tape"] {
            let task = json!({ "title": title, "project_id": project });
            tasks.push(make(env, &ws, "/tasks", task)?);
        }
        let shed = make(env, &ws, "/projects", json!({ "name": "Shed" }))?;
        pull(env, connection)?;
        let put = |task: &str, project: Value| -> Outcome {
            ws.patch(&format!("/tasks/{task}"), json!({ "project_id": project }))?
                .ok()?;
            push_now(env, connection, task, "updated")
        };
        put(&tasks[0], json!(null))?;
        delete(env, &ws, &services, &format!("/projects/{project}"), 0)?;
        for task in &tasks {
            retry(env, task)?;
        }
        pull(env, connection)?;
        put(&tasks[2], json!(shed))?;
        projects_of(env, &ws, &["Buy glue", "Buy paint", "Buy tape in Shed"])?;

        restore_there(&services, 0, named);
        for _ in 0..3 {
            pull(env, connection)?;
            projects_of(
                env,
                &ws,
                &["Buy glue", "Buy paint in Garden", "Buy tape in Shed"],
            )
            .map_err(|e| format!("tasks named: {named}: {e}"))?;
        }
        services.titles(&["Garden", "Buy glue", "Buy paint", "Buy tape", "Shed"])?;
    }
    Ok(())
}

/// The same for a project that is deleted in Todoist too, whether or not it
/// names the tasks that went with it.
fn project_restored_there(env: &Env) -> Outcome {
    let services = Services::start()?;
    for named in [true, false] {
        services.set(|held| held.items.clear());
        let ws = env.workspace()?;
        let connection = connect(env, &ws, "todoist", json!({}))?;
        let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
        let task = json!({ "title": "Buy paint", "project_id": project });
        make(env, &ws, "/tasks", task)?;
        pull(env, connection)?;
        services.set(|held| {
            held.edit(0, |item| item.deleted = true);
            if named {
                held.edit(1, |_| {});
            }
            held.items[1].deleted = true;
        });
        pull(env, connection)?;
        projects_of(env, &ws, if named { &[] } else { &["Buy paint"] })?;
        restore_there(&services, 0, named);
        for _ in 0..2 {
            pull(env, connection)?;
            projects_of(env, &ws, &["Buy paint in Garden"])
                .map_err(|e| format!("tasks named: {named}: {e}"))?;
        }
        services.titles(&["Garden", "Buy paint"])?;
    }
    Ok(())
}

/// Fails when a push of `record` waits or has failed, or the connection has an
/// error.
fn no_error(env: &Env, connection: Uuid, record: &str) -> Outcome {
    let errors: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT array_remove(array_agg(e), NULL) FROM (SELECT last_error::text e \
             FROM connections WHERE id = $1 UNION ALL SELECT last_error::text FROM queue_jobs \
             WHERE args ->> 'record_id' = $2) errors",
        )
        .bind(connection)
        .bind(record.to_string()),
    )?;
    if errors.is_empty() {
        return Ok(());
    }
    Err(format!("the push of an edit failed: {errors:?}"))
}

/// A project is deleted here, and its task is renamed and finished after that.
/// Todoist deleted the task with the project, so it gets both only once the
/// member restores the project there.
fn task_of_a_deleted_project_edited(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let task = json!({ "title": "Buy paint", "project_id": project });
    let task = make(env, &ws, "/tasks", task)?;
    delete(env, &ws, &services, &format!("/projects/{project}"), 0)?;
    retry(env, &task)?;
    let edit = |title: &str| -> Outcome {
        ws.patch(&format!("/tasks/{task}"), json!({ "title": title }))?
            .ok()?;
        // Fails when Todoist refuses the edit.
        push_now(env, connection, &task, "updated")?;
        tried(env, &task)?;
        no_error(env, connection, &task)
    };
    edit("Buy blue paint")?;
    pull(env, connection)?;
    edit("Buy red paint")?;
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    push_now(env, connection, &task, "updated")?;
    tried(env, &task)?;
    no_error(env, connection, &task)?;
    if there(&services, 1).0 != "Buy paint" {
        return Err("Todoist changed a deleted task".into());
    }

    restore_there(&services, 0, true);
    pull(env, connection)?;
    pull(env, connection)?;
    services
        .until("the edits in Todoist", |held| {
            held.items[1].content == "Buy red paint" && held.items[1].checked
        })
        .map_err(|e| format!("{e}: {:?}", there(&services, 1)))?;
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy red paint"])?;
    if fields(env, &task)?.2 != "done" {
        return Err("the finished task is open".into());
    }
    no_error(env, connection, &task)?;
    services.titles(&["Garden", "Buy red paint"])
}

/// Todoist got a new title, its answer was lost, the title changes there and the
/// sync token expires. Only one sync before the retry reads everything, and one
/// after it, which brings the title.
fn lost_edit_with_an_expired_token(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    services.set(|held| held.todoist_loses = 1);
    let blue = json!({ "title": "Buy blue paint" });
    ws.patch(&format!("/tasks/{task}"), blue)?.ok()?;
    failed(env, &task)?;
    services.set(|held| {
        held.edit(0, |item| item.content = "Buy red paint".into());
        held.todoist_expired = held.changes;
    });
    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    for title in ["Call Sam", "Call Tom"] {
        services.set(|held| {
            held.add(title.into());
        });
        pull(env, connection)?;
        synced(env, connection, &services, 0)?;
    }
    tasks_here(env, &ws, &["Buy blue paint", "Call Sam", "Call Tom"])?;
    retry(env, &task)?;
    for times in [1, 0] {
        pull(env, connection)?;
        synced(env, connection, &services, times)?;
        tasks_here(env, &ws, &["Buy red paint", "Call Sam", "Call Tom"])?;
    }
    services.titles(&["Buy red paint", "Call Sam", "Call Tom"])
}

/// The same for a task that is deleted here and restored there.
fn lost_delete_with_an_expired_token(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    pull(env, connection)?;
    synced(env, connection, &services, 1)?;
    services.set(|held| held.todoist_loses = 1);
    ws.delete(&format!("/tasks/{task}"))?.ok()?;
    failed(env, &task)?;
    services.set(|held| {
        held.edit(0, |item| item.deleted = false);
        held.todoist_expired = held.changes;
    });
    for times in [1, 0, 0] {
        pull(env, connection)?;
        synced(env, connection, &services, times)?;
        tasks_here(env, &ws, &[])?;
    }
    retry(env, &task)?;
    for times in [1, 0] {
        pull(env, connection)?;
        synced(env, connection, &services, times)?;
        tasks_here(env, &ws, &["Buy paint"])?;
    }
    services.titles(&["Buy paint"])
}

/// Two syncs read the same new project, and then the same new task.
fn two_syncs_at_once(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let both = || -> Outcome {
        let mut tx = env.begin()?;
        env.exec_in(&mut tx, sqlx::query("LOCK TABLE sync_links IN SHARE MODE"))?;
        std::thread::scope(|scope| {
            let syncs = [(); 2].map(|()| scope.spawn(|| pull(env, connection)));
            let waited = wait_for_locks(env, "", 2);
            env.commit(tx)?;
            for sync in syncs {
                sync.join().map_err(|_| "a sync panicked".to_string())??;
            }
            waited
        })
    };
    both()?;
    services.set(|held| {
        held.add("Buy paint".into());
    });
    both()?;
    projects_of(env, &ws, &["Buy paint in Inbox"])?;
    synced(env, connection, &services, 2)
}

/// Todoist finished a repeating task and its answer was lost. While Todoist is
/// down the task is reopened and finished again here, and then each of the three
/// pushes arrives but loses its answer.
fn repeating_task_finished_again(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = repeating_task(env, &ws, &services, connection)?;
    services.set(|held| held.todoist_loses = 1);
    for (at, action) in ["complete", "reopen", "complete"].into_iter().enumerate() {
        ws.post(&format!("/tasks/{task}/{action}"), json!({}))?
            .ok()?;
        until("the failed pushes", || {
            let waiting: i64 = env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM queue_jobs WHERE args ->> 'record_id' = $1 \
                     AND last_error IS NOT NULL AND claimed_by IS NULL",
                )
                .bind(task.clone()),
            )?;
            Ok(waiting == at as i64 + 1)
        })?;
        failed(env, &task)?;
        services.set(|held| held.todoist_down = true);
    }
    completed(&services, 1)?;
    services.set(|held| {
        held.todoist_down = false;
        held.todoist_loses = 3;
    });
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
             WHERE args ->> 'record_id' = $1",
        )
        .bind(task.clone()),
    )?;
    services.until("the lost answers", |held| held.todoist_loses == 0)?;
    retry(env, &task)?;
    completed(&services, 2)?;
    for _ in 0..2 {
        pull(env, connection)?;
        stands(env, &task, false, "2026-12-30")?;
    }
    completed(&services, 2)
}

/// Todoist gets a title of `task` and its answer is lost. Then the member gives
/// it another title `there`, as the item `at`.
fn lose_title(
    env: &Env,
    ws: &Workspace,
    services: &Services,
    (task, at): (&str, usize),
    [here, there]: [&str; 2],
) -> Outcome {
    services.set(|held| held.todoist_loses = 1);
    ws.patch(&format!("/tasks/{task}"), json!({ "title": here }))?
        .ok()?;
    failed(env, task)?;
    services.set(|held| held.edit(at, |item| item.content = there.into()));
    Ok(())
}

/// Runs `during` while a sync has its answer and waits for `task`.
fn while_syncing(
    env: &Env,
    connection: Uuid,
    task: &str,
    during: impl FnOnce() -> Outcome,
) -> Outcome {
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE").bind(id(task)?),
    )?;
    std::thread::scope(|scope| {
        let sync = scope.spawn(|| pull(env, connection));
        let done = wait_for_locks(env, "FROM tasks WHERE account_id", 1).and_then(|()| during());
        let released = env.commit(tx);
        let synced = sync.join().map_err(|_| "the sync panicked".to_string())?;
        done.and(released).and(synced)
    })
}

/// Todoist got a new title, its answer was lost, the title changes there and the
/// sync token expires. The retry is answered while the sync that reads
/// everything still runs. No later sync reads everything.
fn lost_edit_answered_during_a_full_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let paint = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    let tape = make(env, &ws, "/tasks", json!({ "title": "Buy tape" }))?;
    pull(env, connection)?;
    let titles = ["Buy blue paint", "Buy red paint"];
    lose_title(env, &ws, &services, (&paint, 0), titles)?;
    services.set(|held| {
        held.edit(1, |item| item.content = "Buy wide tape".into());
        held.todoist_expired = held.changes;
    });
    while_syncing(env, connection, &tape, || retry(env, &paint))?;
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy red paint", "Buy wide tape"])?;
    services.held.lock().unwrap().full_syncs = 0;
    pull(env, connection)?;
    synced(env, connection, &services, 0)
}

/// The same edit is read again after a full sync. A task that was moved here
/// stays where it is: its link is from before digests were kept, and the log no
/// longer has the move. A task that was finished in Todoist since is finished.
fn old_link_beside_a_lost_edit(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let mut tasks = Vec::new();
    for title in ["Buy tape", "Buy paint", "Buy glue"] {
        tasks.push(make(env, &ws, "/tasks", json!({ "title": title }))?);
    }
    services.set(|held| held.items[0].added_at = "2026-01-05T09:00:00.000000Z".into());
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    pull(env, connection)?;
    let moved = &tasks[0];
    ws.patch(&format!("/tasks/{moved}"), json!({ "project_id": project }))?
        .ok()?;
    push_now(env, connection, moved, "updated")?;
    retry(env, moved)?;
    age_link(env, moved)?;
    env.exec(sqlx::query("DELETE FROM changes WHERE record_id = $1").bind(id(moved)?))?;

    let titles = ["Buy blue paint", "Buy red paint"];
    lose_title(env, &ws, &services, (&tasks[1], 1), titles)?;
    services.set(|held| held.todoist_expired = held.changes);
    pull(env, connection)?;
    retry(env, &tasks[1])?;
    services.set(|held| held.edit(2, |item| item.checked = true));
    for _ in 0..2 {
        pull(env, connection)?;
        placed(env, moved, ("Buy tape", None, Some("Garden")))?;
        placed(env, &tasks[1], ("Buy red paint", None, None))?;
    }
    match fields(env, &tasks[2])?.2.as_str() {
        "done" => Ok(()),
        other => Err(format!("the task finished in Todoist is {other}")),
    }
}

/// The service is disconnected while the answer to an edit is saved, and while a
/// sync puts a task back in its restored project.
fn disconnected_during_a_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let disconnect = || ws.delete("/settings/connections/todoist")?.ok().map(|_| ());
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    pull(env, connection)?;
    let titles = ["Buy blue paint", "Buy red paint"];
    lose_title(env, &ws, &services, (&task, 0), titles)?;
    services.set(|held| held.todoist_expired = held.changes);
    pull(env, connection)?;
    services.set(|held| held.holds = Some("item_update"));
    std::thread::scope(|scope| {
        let pushed = scope.spawn(|| push_now(env, connection, &task, "updated"));
        services.until("the held push", |held| held.held)?;
        let mut tx = env.begin()?;
        env.exec_in(
            &mut tx,
            sqlx::query("SELECT 1 FROM sync_links WHERE record_id = $1 FOR UPDATE")
                .bind(id(&task)?),
        )?;
        let ended = scope.spawn(disconnect);
        let waited = wait_for_locks(env, "", 1).and_then(|()| {
            services.set(|held| held.holds = None);
            wait_for_locks(env, "", 2)
        });
        services.set(|held| held.holds = None);
        env.commit(tx)?;
        let pushed = pushed.join().map_err(|_| "the push panicked".to_string())?;
        let ended = ended
            .join()
            .map_err(|_| "the request panicked".to_string())?;
        waited.and(pushed).and(ended)
    })?;
    if links(env, connection)? != 0 {
        return Err("the disconnected service has links".into());
    }

    services.set(|held| *held = Held::default());
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let task = json!({ "title": "Buy glue", "project_id": project });
    let task = make(env, &ws, "/tasks", task)?;
    pull(env, connection)?;
    delete(env, &ws, &services, &format!("/projects/{project}"), 0)?;
    retry(env, &task)?;
    pull(env, connection)?;
    restore_there(&services, 0, false);
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE").bind(id(&task)?),
    )?;
    std::thread::scope(|scope| {
        let synced = scope.spawn(|| pull(env, connection));
        let waited = wait_for_locks(env, "", 1);
        let ended = scope.spawn(disconnect);
        let waited = waited.and_then(|()| wait_for_locks(env, "", 2));
        env.commit(tx)?;
        let synced = synced.join().map_err(|_| "the sync panicked".to_string())?;
        let ended = ended
            .join()
            .map_err(|_| "the request panicked".to_string())?;
        waited.and(synced).and(ended)
    })
}

/// A full sync has left a lost edit to a later one. Its retry is answered just as
/// another sync saves its position. Then the same with a sync that began without
/// a position, after another one saved it.
fn lost_edit_answered_as_a_sync_ends(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let paint = make(env, &ws, "/tasks", json!({ "title": "Buy paint" }))?;
    let tape = make(env, &ws, "/tasks", json!({ "title": "Buy tape" }))?;
    pull(env, connection)?;
    let titles = ["Buy blue paint", "Buy red paint"];
    lose_title(env, &ws, &services, (&paint, 0), titles)?;
    services.set(|held| held.todoist_expired = held.changes);
    pull(env, connection)?;
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT 1 FROM connections WHERE id = $1 FOR UPDATE").bind(connection),
    )?;
    std::thread::scope(|scope| {
        let retried = scope.spawn(|| retry(env, &paint));
        let waited = until("the push", || {
            Ok(retried.is_finished() || waiting(env, "FROM connections")? == 1)
        });
        let synced = scope.spawn(|| pull(env, connection));
        let waited = waited.and_then(|()| wait_for_locks(env, "last_synced_at", 1));
        env.commit(tx)?;
        let retried = retried
            .join()
            .map_err(|_| "the retry panicked".to_string())?;
        let synced = synced.join().map_err(|_| "the sync panicked".to_string())?;
        waited.and(retried).and(synced)
    })?;
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy red paint", "Buy tape"])?;

    let titles = ["Buy green paint", "Buy white paint"];
    lose_title(env, &ws, &services, (&paint, 0), titles)?;
    services.set(|held| held.edit(1, |item| item.content = "Buy wide tape".into()));
    env.exec(
        sqlx::query("UPDATE connections SET sync_cursor = NULL WHERE id = $1").bind(connection),
    )?;
    while_syncing(env, connection, &tape, || {
        let latest = services.held.lock().unwrap().changes.to_string();
        env.exec(
            sqlx::query("UPDATE connections SET sync_cursor = $2 WHERE id = $1")
                .bind(connection)
                .bind(latest),
        )?;
        retry(env, &paint)
    })?;
    pull(env, connection)?;
    tasks_here(env, &ws, &["Buy white paint", "Buy wide tape"])?;
    services.held.lock().unwrap().full_syncs = 0;
    pull(env, connection)?;
    synced(env, connection, &services, 0)
}

/// Todoist finished a repeating task and its answer was lost. Before the retry
/// the task becomes won't do here, which isn't another finish. Won't do on the
/// next day is one.
fn repeating_task_finished_then_wont_do(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let task = repeating_task(env, &ws, &services, connection)?;
    services.set(|held| held.todoist_loses = 1);
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    failed(env, &task)?;
    answered(env, &task, || {
        ws.post(&format!("/tasks/{task}/wont_do"), json!({}))?
            .ok()
            .map(|_| ())
    })?;
    retry(env, &task)?;
    completed(&services, 1)?;
    pull(env, connection)?;
    stands(env, &task, false, "2026-12-29")?;
    tell(env, &ws, &services, &task, "wont_do")?;
    pull(env, connection)?;
    stands(env, &task, false, "2026-12-30")?;
    completed(&services, 2)
}

/// The member moves a task to another project in Todoist. Its old project is
/// deleted here before a sync has read that.
fn task_moved_before_a_delete(env: &Env) -> Outcome {
    task_elsewhere(env, |services, _, delete| {
        services.set(|held| held.edit(2, |item| item.within = Some("1".into())));
        delete()
    })
}

/// The same when a sync reads the move before Todoist has answered the delete.
fn task_moved_read_before_a_delete(env: &Env) -> Outcome {
    task_elsewhere(env, |services, pull, delete| {
        services.set(|held| {
            held.edit(2, |item| item.within = Some("1".into()));
            held.holds = Some("project_delete");
        });
        std::thread::scope(|scope| {
            let deleted = scope.spawn(delete);
            let pulled = services
                .until("the held delete", |held| held.held)
                .and_then(|()| pull());
            services.set(|held| held.holds = None);
            let deleted = deleted
                .join()
                .map_err(|_| "the delete panicked".to_string())?;
            pulled.and(deleted)
        })
    })
}

/// Todoist deletes a task with its project, and the member restores only the
/// task, in another project.
fn task_restored_elsewhere(env: &Env) -> Outcome {
    task_elsewhere(env, |services, pull, delete| {
        delete()?;
        pull()?;
        services.set(|held| {
            held.edit(2, |item| {
                item.deleted = false;
                item.within = Some("1".into());
            });
        });
        Ok(())
    })
}

/// A task is in Garden here and in Todoist. After `steps`, which get a sync and
/// the delete of Garden here, Todoist has it in Shed, and so has the next sync.
fn task_elsewhere(
    env: &Env,
    steps: impl FnOnce(
        &Services,
        &(dyn Fn() -> Outcome + Sync),
        &(dyn Fn() -> Outcome + Sync),
    ) -> Outcome,
) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let garden = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    make(env, &ws, "/projects", json!({ "name": "Shed" }))?;
    let task = json!({ "title": "Buy paint", "project_id": garden });
    let task = make(env, &ws, "/tasks", task)?;
    pull(env, connection)?;
    steps(&services, &|| pull(env, connection), &|| {
        delete(env, &ws, &services, &format!("/projects/{garden}"), 0)?;
        retry(env, &task)
    })?;
    pull(env, connection)?;
    projects_of(env, &ws, &["Buy paint in Shed"])?;
    change(
        env,
        &ws,
        &services,
        &task,
        json!({ "title": "Buy blue paint" }),
    )?;
    services.set(|held| held.edit(2, |item| item.content = "Buy red paint".into()));
    pull(env, connection)?;
    projects_of(env, &ws, &["Buy red paint in Shed"])?;
    no_error(env, connection, &task)
}

/// A sync reads that a project was deleted in Todoist while another one, which
/// has locked a task of it, goes on to the task's link.
fn project_deleted_there_during_a_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let task = json!({ "title": "Buy paint", "project_id": project });
    let task = make(env, &ws, "/tasks", task)?;
    pull(env, connection)?;
    services.set(|held| {
        held.edit(0, |item| item.deleted = true);
        held.items[1].deleted = true;
    });
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE").bind(id(&task)?),
    )?;
    std::thread::scope(|scope| {
        let synced = scope.spawn(|| pull(env, connection));
        let linked = wait_for_locks(env, "", 1).and_then(|()| {
            env.exec_in(
                &mut tx,
                sqlx::query("SELECT 1 FROM sync_links WHERE record_id = $1 FOR UPDATE")
                    .bind(id(&task)?),
            )
        });
        let released = env.commit(tx);
        let synced = synced.join().map_err(|_| "the sync panicked".to_string())?;
        linked.map(|_| ()).and(released).and(synced)
    })?;
    synced(env, connection, &services, 1)?;
    projects_of(env, &ws, &["Buy paint"])
}

/// A project is deleted here while a sync still has an older answer with a new
/// title of its task. Todoist gets a later edit once the project is restored.
fn project_deleted_during_a_sync(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let tape = make(env, &ws, "/tasks", json!({ "title": "Buy tape" }))?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let paint = json!({ "title": "Buy paint", "project_id": project });
    let paint = make(env, &ws, "/tasks", paint)?;
    pull(env, connection)?;
    services.set(|held| {
        held.edit(0, |item| item.content = "Buy wide tape".into());
        held.edit(2, |item| item.content = "Buy blue paint".into());
    });
    while_syncing(env, connection, &tape, || {
        delete(env, &ws, &services, &format!("/projects/{project}"), 1)?;
        retry(env, &paint)
    })?;
    projects_of(env, &ws, &["Buy blue paint", "Buy wide tape"])?;
    let red = json!({ "title": "Buy red paint" });
    ws.patch(&format!("/tasks/{paint}"), red)?.ok()?;
    push_now(env, connection, &paint, "updated")?;
    tried(env, &paint)?;
    no_error(env, connection, &paint)?;

    restore_there(&services, 1, true);
    pull(env, connection)?;
    retry(env, &paint)?;
    pull(env, connection)?;
    projects_of(env, &ws, &["Buy red paint in Garden", "Buy wide tape"])?;
    services.titles(&["Buy wide tape", "Garden", "Buy red paint"])
}

/// A sync deletes a project, whose tasks are not in id order in the table, and
/// then a task that others wait for, while a reorder locks the same tasks.
fn deleted_there_while_reordered(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    let project = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let task = make(env, &ws, "/tasks", json!({ "title": "Dig" }))?;
    pull(env, connection)?;
    let reordered = |held: &String, ids: [&String; 2]| -> Outcome {
        let reorder = || ws.post("/tasks/reorder", json!({ "ids": ids }));
        super::crossed(env, held, || pull(env, connection), reorder)?
            .1
            .ok()
    };
    let [low, middle, high] = super::tasks::low_ids();
    for task in [&high, &middle, &low] {
        env.exec(
            sqlx::query(
                "INSERT INTO tasks (id, account_id, title, project_id, created_at, updated_at) \
                 VALUES ($1, $2, 'Plant', $3, now(), now())",
            )
            .bind(id(task)?)
            .bind(ws.account_id)
            .bind(id(&project)?),
        )?;
    }
    services.set(|held| held.edit(0, |item| item.deleted = true));
    reordered(&middle, [&high, &low])?;
    ws.get(&format!("/projects/{project}"))?.status(404)?;

    env.exec(
        sqlx::query("UPDATE tasks SET blocked_by = ARRAY[$1] WHERE id = ANY($2)")
            .bind(id(&task)?)
            .bind(vec![id(&low)?, id(&middle)?]),
    )?;
    services.set(|held| held.edit(1, |item| item.deleted = true));
    reordered(&low, [&task, &middle])?;
    ws.get(&format!("/tasks/{task}"))?.status(404)
}

/// A merge of two projects moves their tasks in Todoist too, and Undo moves
/// them back. One under another task there goes with it and stays under it.
/// What is added there to the old project goes to the kept one, and the old
/// project deleted there comes back with Undo.
fn projects_merged(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let old = make(env, &ws, "/projects", json!({ "name": "Yard" }))?;
    let kept = make(env, &ws, "/projects", json!({ "name": "Garden" }))?;
    let dig = make(
        env,
        &ws,
        "/tasks",
        json!({ "title": "Dig", "project_id": old }),
    )?;
    services.set(|held| {
        let under = held.add("Sharpen the spade".into());
        held.edit(under, |item| {
            item.within = Some("0".into());
            item.parent = Some("2".into());
        });
    });
    pull(env, connection)?;
    let under: Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND title LIKE 'Sharpen%'")
            .bind(ws.account_id),
    )?;
    let under = under.to_string();
    let there = |project: &str| {
        services.until("the move in Todoist", |held| {
            let both = [&held.items[2], &held.items[3]];
            both.iter()
                .all(|item| item.within.as_deref() == Some(project))
        })?;
        if services.held.lock().unwrap().items[3].parent.as_deref() != Some("2") {
            return Err("the task under another one was taken out".to_string());
        }
        Ok(())
    };
    let made = ws.post(
        "/merges",
        json!({ "record_type": "Project", "from": old, "into": kept }),
    )?;
    made.status(201)?;
    there("1")?;
    for task in [&dig, &under] {
        retry(env, task)?;
    }
    there("1")?;
    pull(env, connection)?;
    placed(env, &dig, ("Dig", None, Some("Garden")))?;

    services.set(|held| {
        let late = held.add("Rake".into());
        held.edit(late, |item| item.within = Some("0".into()));
    });
    pull(env, connection)?;
    let late: Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND title = 'Rake'")
            .bind(ws.account_id),
    )?;
    placed(env, &late.to_string(), ("Rake", None, Some("Garden")))?;
    services.set(|held| held.edit(0, |project| project.deleted = true));
    pull(env, connection)?;
    let undone = ws.post(
        &format!("/merges/{}/undo", aquamarine_contract::id_of(&made.body)?),
        json!({}),
    )?;
    undone.same("/left", json!([]))?;
    placed(env, &dig, ("Dig", None, Some("Yard")))?;
    // Todoist has the old project again, as a new one with the tasks.
    services.until("the old project in Todoist", |held| {
        held.named("Yard").is_some_and(|at| at > 0)
    })?;
    let again = services.held.lock().unwrap().named("Yard");
    there(&again.unwrap_or_default().to_string())?;
    ws.get(&format!("/projects/{old}"))?
        .same("/name", json!("Yard"))
}

/// The kept project is deleted in Todoist, where the one merged into it still
/// is. That one is shown again with its own tasks, and what was merged into it
/// stays so.
fn merged_project_deleted_there(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = env.workspace()?;
    let connection = connect(env, &ws, "todoist", json!({}))?;
    pull(env, connection)?;
    let project = |name: &str| make(env, &ws, "/projects", json!({ "name": name }));
    let (old, kept, plot) = (project("Yard")?, project("Garden")?, project("Plot")?);
    let task = |title: &str, project: &str| {
        let task = json!({ "title": title, "project_id": project });
        make(env, &ws, "/tasks", task)
    };
    let dig = task("Dig", &old)?;
    task("Sow", &kept)?;
    let shed = project("Shed")?;
    let rope = task("Rope", &old)?;
    let merge = |from: &str, into: &str| -> Outcome {
        let merge = json!({ "record_type": "Project", "from": from, "into": into });
        ws.post("/merges", merge)?.status(201)
    };
    merge(&plot, &old)?;
    merge(&old, &kept)?;
    // Both merges into the kept project moved this one: the last had it from
    // the shed.
    ws.patch(&format!("/tasks/{rope}"), json!({ "project_id": shed }))?
        .ok()?;
    merge(&shed, &kept)?;
    let at = |name: &str| {
        services
            .held
            .lock()
            .unwrap()
            .named(name)
            .unwrap_or_default()
    };
    let (yard, garden) = (at("Yard"), at("Garden"));
    let tasks = [at("Dig"), at("Rope"), at("Sow")];
    retry(env, &dig)?;
    retry(env, &rope)?;
    services.until("the moves in Todoist", |held| {
        tasks
            .iter()
            .all(|task| held.items[*task].within == Some(garden.to_string()))
    })?;
    pull(env, connection)?;
    services.set(|held| {
        held.edit(garden, |project| project.deleted = true);
        for task in tasks {
            held.items[task].deleted = true;
        }
    });
    for _ in 0..2 {
        pull(env, connection)?;
        let names = ws.get("/projects")?.pluck("", "name");
        if names != [json!("Inbox"), json!("Yard"), json!("Shed")] {
            return Err(format!("the projects are {names:?}"));
        }
        projects_of(env, &ws, &["Dig in Yard", "Rope in Shed", "Sow"])?;
    }
    ws.get(&format!("/projects/{kept}"))?.status(404)?;
    let merges = ws.get("/merges")?;
    if merges.pluck("/merges", "from_id") != [json!(plot)] {
        return Err(format!("the merges are {}", merges.body));
    }
    services.set(|held| {
        held.edit(yard, |project| project.content = "Back yard".into());
        let late = held.add("Rake".into());
        held.edit(late, |item| item.within = Some(yard.to_string()));
    });
    pull(env, connection)?;
    let tasks = [
        "Dig in Back yard",
        "Rake in Back yard",
        "Rope in Shed",
        "Sow",
    ];
    projects_of(env, &ws, &tasks)
}
