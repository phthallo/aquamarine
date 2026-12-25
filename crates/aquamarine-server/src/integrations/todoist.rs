//! Todoist API v1 (`Integrations::Todoist::Client` and `Sync`): tasks and
//! projects both ways through the sync endpoint.
use std::sync::atomic::{AtomicBool, Ordering};

use aquamarine_core::api::tasks::Status;
use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, NaiveDateTime, TimeDelta, Utc};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use tokio::sync::OnceCell;
use uuid::Uuid;

use super::{
    Body, BoxFut, Connection, Error, Link, OAuth, Provider, Pushed, Revoke, api, header_text,
    hmac_sha256, mark_outside, payload_text, record_exists, request, truncate, truthy, wrote,
};
use crate::changes::Changes;
use crate::key_ring;
use crate::queue::{self, Job};
use crate::routes::connections::credentials;
use crate::routes::tasks::{self, Stored, Ws};
use crate::{auth, jobs, params, time};

const SYNC_URL: &str = "https://api.todoist.com/api/v1/sync";
const UNREACHABLE: &str = "Todoist could not be reached.";

/// `PRIORITY`: Todoist's 1 to 4 against Aquamarine's 0 to 3.
fn priority_from(remote: i64) -> i64 {
    match remote {
        1..=4 => remote - 1,
        _ => 0,
    }
}

/// `PRIORITY.key(priority) || 1`.
fn priority_to(local: Option<i64>) -> i64 {
    match local {
        Some(p @ 0..=3) => p + 1,
        _ => 1,
    }
}

/// `Client#sync`. The connection is refreshed first, as the client's
/// constructor does.
async fn sync(
    connection: &Connection,
    sync_token: &str,
    resource_types: &[&str],
    commands: &[Value],
) -> Result<Map<String, Value>, Error> {
    let mut form = vec![
        ("sync_token".to_string(), sync_token.to_string()),
        (
            "resource_types".to_string(),
            json!(resource_types).to_string(),
        ),
    ];
    if !commands.is_empty() {
        form.push(("commands".to_string(), json!(commands).to_string()));
    }
    let answer = request(
        "POST",
        api("AQUAMARINE_TODOIST_SYNC_URL", SYNC_URL),
        Some(connection.access()),
        Body::Form(form),
        UNREACHABLE,
    )
    .await?;
    let body = answer.body.as_object().cloned();
    if answer.success() {
        return Ok(body.unwrap_or_default());
    }
    let (message, retry_after) = match &body {
        Some(body) => (
            body.get("error")
                .filter(|v| !v.is_null())
                .map(params::to_s)
                .unwrap_or_default(),
            body.get("error_extra")
                .and_then(|e| e.get("retry_after"))
                .filter(|v| !v.is_null())
                .map(params::to_s),
        ),
        None => (answer.status.to_string(), None),
    };
    let retry = retry_after
        .map(|s| format!(" (retry after {s}s)"))
        .unwrap_or_default();
    Err(Error::Provider(format!("Todoist: {message}{retry}")))
}

/// `Sync#pull`.
async fn pull(pool: &PgPool, ws: &Ws, connection: Connection) -> Result<(), Error> {
    let connection = connection.ensure_fresh(pool).await?;
    let cursor = connection.cursor().unwrap_or("*").to_string();
    let reading = Reading {
        since: sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(pool)
            .await?,
        ..Default::default()
    };
    let response = sync(&connection, &cursor, &["items", "projects"], &[]).await?;
    for remote in array(response.get("projects")) {
        let external_id = format!("project:{}", text(remote.get("id")));
        finish_adds(pool, ws, &connection, &external_id).await?;
        apply_project(pool, ws, &connection, remote, &reading).await?;
    }
    for remote in array(response.get("items")) {
        let external_id = format!("item:{}", text(remote.get("id")));
        finish_adds(pool, ws, &connection, &external_id).await?;
        apply_item(pool, ws, &connection, remote, &reading).await?;
    }
    let token = response
        .get("sync_token")
        .filter(|v| !v.is_null())
        .map(params::to_s)
        .filter(|_| !reading.again.load(Ordering::Relaxed));
    let token = token.as_deref().or(connection.cursor());
    connection.mark_synced(pool, token).await?;
    // No pull still has an answer from before these were deleted.
    sqlx::query(
        "DELETE FROM sync_links WHERE connection_id = $1 AND record_id = id AND updated_at < $2",
    )
    .bind(connection.id)
    .bind(time::now() - TimeDelta::days(1))
    .execute(pool)
    .await?;
    Ok(())
}

/// One pull's answer from Todoist.
#[derive(Default)]
pub(super) struct Reading {
    /// The database's time just before the request.
    since: DateTime<Utc>,
    /// [`inbox_id`], once an item needs it.
    inbox: OnceCell<String>,
    /// The next pull must read the same changes again.
    again: AtomicBool,
}

impl Reading {
    /// Whether a push has sent edits of the record since, so that the answer
    /// can be from before them. The record is then left to the next pull.
    fn outdated(&self, base: Option<&Value>) -> bool {
        let outdated = base
            .and_then(|base| base[PUSHED_AT].as_str())
            .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
            .is_some_and(|at| at > self.since);
        if outdated {
            self.again.store(true, Ordering::Relaxed);
        }
        outdated
    }
}

const PUSHED_AT: &str = "pushed_at";

/// The fields that can be edited here and in Todoist, by their names in
/// [`item_args`] where they are sent.
fn task_fields(task: &Stored) -> Map<String, Value> {
    let mut fields = item_args(task);
    fields.insert(
        "description".into(),
        json!(task.f.notes.as_deref().unwrap_or_default()),
    );
    fields.insert("due_on".into(), json!(task.f.due_on));
    fields.insert("checked".into(), json!(task.closed()));
    fields.insert("project".into(), json!(task.f.project_id));
    fields
}

fn project_fields(name: &str, archived: bool) -> Map<String, Value> {
    args(&[("name", json!(name)), ("archived", json!(archived))])
}

/// A keyed digest of each field. A link that was made after a lost answer has
/// those of what Todoist last had, its base, until a pull finds no edit left
/// that only this side has.
fn digests(fields: &Map<String, Value>) -> Result<Map<String, Value>, Error> {
    let digest = |(field, value): (&String, &Value)| {
        let digest = key_ring::seal(&["todoist field", field, &value.to_string()])?;
        Ok((field.clone(), json!(digest)))
    };
    fields.iter().map(digest).collect()
}

/// The fields of `ours` that were edited here since `base`.
fn edited(base: &Value, ours: &Map<String, Value>) -> Result<Vec<String>, Error> {
    let ours = digests(ours)?;
    let new = ours.into_iter().filter(|(field, now)| base[field] != *now);
    Ok(new.map(|(field, _)| field).collect())
}

/// The edits here that a pull of `theirs` must not write over.
fn kept(
    base: Option<&Value>,
    ours: &Map<String, Value>,
    theirs: &Map<String, Value>,
) -> Result<Vec<String>, Error> {
    let Some(base) = base else {
        return Ok(Vec::new());
    };
    let mut kept = edited(base, ours)?;
    kept.retain(|field| ours[field] != theirs[field]);
    Ok(kept)
}

/// Saves the base after a pull: what Todoist has in the `kept` fields, and
/// what was `saved` in the others.
async fn rebase(
    conn: &mut PgConnection,
    link: &Link,
    kept: &[String],
    theirs: &Map<String, Value>,
    mut saved: Map<String, Value>,
) -> Result<(), Error> {
    if link.external_fields.is_none() {
        return Ok(());
    }
    for field in kept {
        saved.insert(field.clone(), theirs[field].clone());
    }
    let base = if kept.is_empty() {
        None
    } else {
        Some(Value::Object(digests(&saved)?))
    };
    sqlx::query("UPDATE sync_links SET external_fields = $2 WHERE id = $1")
        .bind(link.id)
        .bind(base)
        .execute(conn)
        .await?;
    Ok(())
}

/// Sends the `edits` of a record whose link has a base, and notes there that
/// Todoist has them.
async fn send_edits(
    pool: &PgPool,
    connection: &Connection,
    link: &Link,
    edits: &Map<String, Value>,
    commands: Vec<Value>,
) -> Result<(), Error> {
    if commands.is_empty() {
        return Ok(());
    }
    // Without its answer, it isn't known what Todoist has in these fields.
    let fields: Vec<&String> = edits.keys().collect();
    sqlx::query("UPDATE sync_links SET external_fields = external_fields - $2 WHERE id = $1")
        .bind(link.id)
        .bind(fields)
        .execute(pool)
        .await?;
    run(pool, connection, commands).await?;
    sqlx::query(
        "UPDATE sync_links SET external_fields = external_fields || $2 \
         || jsonb_build_object($3::text, clock_timestamp()) WHERE id = $1",
    )
    .bind(link.id)
    .bind(Value::Object(digests(edits)?))
    .bind(PUSHED_AT)
    .execute(pool)
    .await?;
    Ok(())
}

/// Ends the link of a record that is deleted here and now in Todoist. The row
/// stays for a day without its record, so that a pull that read the record
/// before doesn't take it for new.
async fn end_link(conn: &mut PgConnection, link: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE sync_links SET record_id = id, updated_at = $2 WHERE id = $1")
        .bind(link)
        .bind(time::now())
        .execute(conn)
        .await?;
    Ok(())
}

/// Ruby's `Array(value)` for a JSON value.
fn array(value: Option<&Value>) -> Vec<&Value> {
    match value {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(other) => vec![other],
    }
}

fn text(value: Option<&Value>) -> String {
    value
        .filter(|v| !v.is_null())
        .map(params::to_s)
        .unwrap_or_default()
}

async fn apply_project(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    remote: &Value,
    reading: &Reading,
) -> Result<(), Error> {
    let external_id = format!("project:{}", text(remote.get("id")));
    let mut tx = pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    changes.skip_sync(&connection.provider);
    let link = Link::by_external(&mut tx, connection.id, &external_id).await?;
    let existing = match &link {
        Some(link) => link
            .record(&mut tx)
            .await?
            .filter(|(kind, _)| *kind == "Project")
            .map(|(_, id)| id),
        None => None,
    };
    if truthy(remote.get("is_deleted")) {
        if let Some(id) = existing {
            sqlx::query("UPDATE tasks SET project_id = NULL WHERE project_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM projects WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            changes.deleted("Project", id);
            Link::destroy_for(&mut tx, "Project", id).await?;
        }
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(pool);
        return Ok(());
    }
    // Deleted here, also when Todoist is still to be told.
    if link.is_some() && existing.is_none() {
        return Ok(());
    }
    let base = link.as_ref().and_then(|link| link.external_fields.as_ref());
    if reading.outdated(base) {
        return Ok(());
    }
    let mut name = truncate(&text(remote.get("name")), 80);
    if params::blank(&name) {
        return Err(Error::Api(params::invalid(&["Name can't be blank".into()])));
    }
    let mut archived = truthy(remote.get("is_archived"));
    if let Some(link) = link.as_ref().filter(|_| base.is_some())
        && let Some((our_name, our_archived)) = sqlx::query_as::<_, (String, bool)>(
            "SELECT name, archived_at IS NOT NULL FROM projects WHERE id = $1 FOR UPDATE",
        )
        .bind(existing)
        .fetch_optional(&mut *tx)
        .await?
    {
        let theirs = project_fields(&name, archived);
        let kept = kept(base, &project_fields(&our_name, our_archived), &theirs)?;
        for field in &kept {
            match field.as_str() {
                "name" => name = our_name.clone(),
                _ => archived = our_archived,
            }
        }
        rebase(
            &mut tx,
            link,
            &kept,
            &theirs,
            project_fields(&name, archived),
        )
        .await?;
    }
    let now = time::now();
    let id = match existing {
        Some(id) => {
            sqlx::query(
                "UPDATE projects SET name = $2, \
                 archived_at = CASE WHEN $3 THEN COALESCE(archived_at, $4) END, \
                 updated_at = CASE WHEN name IS DISTINCT FROM $2 \
                 OR (archived_at IS NULL) = $3 THEN $4 ELSE updated_at END \
                 WHERE id = $1",
            )
            .bind(id)
            .bind(&name)
            .bind(archived)
            .bind(now)
            .execute(&mut *tx)
            .await?;
            changes.updated("Project", id);
            id
        }
        None => {
            let position: i64 =
                sqlx::query_scalar("SELECT count(*) FROM projects WHERE account_id = $1")
                    .bind(ws.account_id)
                    .fetch_one(&mut *tx)
                    .await?;
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO projects (account_id, name, position, archived_at, created_at, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $5) RETURNING id",
            )
            .bind(ws.account_id)
            .bind(&name)
            .bind(i32::try_from(position).unwrap_or(i32::MAX))
            .bind(archived.then_some(now))
            .bind(now)
            .fetch_one(&mut *tx)
            .await?;
            changes.created("Project", id);
            id
        }
    };
    if link.is_none() {
        Link::create(&mut tx, connection, "Project", id, &external_id, true).await?;
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

/// The id of Todoist's Inbox. A pull from a cursor doesn't have it, since the
/// Inbox itself seldom changes.
async fn inbox_id(connection: &Connection) -> Result<String, Error> {
    let response = sync(connection, "*", &["projects"], &[]).await?;
    let inbox = array(response.get("projects"))
        .into_iter()
        .find(|project| truthy(project.get("inbox_project")));
    Ok(text(inbox.and_then(|project| project.get("id"))))
}

pub(super) async fn apply_item(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    remote: &Value,
    reading: &Reading,
) -> Result<(), Error> {
    let external_id = format!("item:{}", text(remote.get("id")));
    let mut tx = pool.begin().await?;
    let mut changes = Changes::new(ws.account_id);
    changes.skip_sync(&connection.provider);
    let link = Link::by_external(&mut tx, connection.id, &external_id).await?;
    let before = match &link {
        Some(link) if link.record_type == "Task" => {
            tasks::find_for_update(&mut tx, ws, &link.record_id.to_string())
                .await
                .ok()
        }
        _ => None,
    };
    if truthy(remote.get("is_deleted")) {
        if let Some(task) = &before {
            tasks::destroy_task(&mut tx, &mut changes, task.id).await?;
            Link::destroy_for(&mut tx, "Task", task.id).await?;
        }
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(pool);
        return Ok(());
    }
    // Deleted here, also when Todoist is still to be told.
    if link.is_some() && before.is_none() {
        return Ok(());
    }
    let base = link.as_ref().and_then(|link| link.external_fields.as_ref());
    if reading.outdated(base) {
        return Ok(());
    }
    let mut task = before.clone().unwrap_or_else(Stored::new);
    let project_external = format!("project:{}", text(remote.get("project_id")));
    let project = match Link::by_external(&mut tx, connection.id, &project_external).await? {
        Some(project_link) => project_link
            .record(&mut tx)
            .await?
            .filter(|(kind, _)| *kind == "Project")
            .map(|(_, id)| id),
        None => None,
    };
    let due = remote
        .get("due")
        .and_then(|d| d.get("date"))
        .filter(|v| params::present(v))
        .map(params::to_s);
    task.f.title = Some(truncate(&text(remote.get("content")), 300));
    task.f.notes = Some(text(remote.get("description")));
    // Todoist keeps a task without a project in its Inbox.
    let mut stays = false;
    if project.is_some() && before.as_ref().is_some_and(|b| b.f.project_id.is_none()) {
        let Some(inbox_id) = reading.inbox.get() else {
            // Not with the task locked: it is read again after the request.
            tx.rollback().await?;
            let inbox = &reading.inbox;
            inbox.get_or_try_init(|| inbox_id(connection)).await?;
            return Box::pin(apply_item(pool, ws, connection, remote, reading)).await;
        };
        stays = *inbox_id == text(remote.get("project_id"));
    }
    if project.is_some() && !stays {
        task.f.project_id = project;
    }
    task.f.priority = Some(priority_from(
        remote
            .get("priority")
            .and_then(params::integer)
            .unwrap_or(0),
    ));
    task.f.due_on = due
        .as_deref()
        .and_then(|d| time::parse_date(d.get(..10).unwrap_or(d)));
    if let Some(due) = due.as_deref().filter(|d| d.len() > 10) {
        task.f.scheduled_at = time::parse_time(due, ws.zone);
    }
    let checked = truthy(remote.get("checked"));
    // Todoist has no won't do: it shows such a task as checked.
    if checked && !task.closed() {
        task.f.status = Status::Done;
        task.f.completed_at = Some(time::now());
        task.f.board_column = Some(3);
    } else if !checked && task.closed() {
        task.f.status = Status::open(task.f.scheduled_at.is_some());
        task.f.completed_at = None;
        task.f.board_column = Some(0);
    }
    let theirs = task_fields(&task);
    let mut kept_here = Vec::new();
    if let Some(before) = &before {
        kept_here = kept(base, &task_fields(before), &theirs)?;
        for field in &kept_here {
            match field.as_str() {
                "content" => task.f.title = before.f.title.clone(),
                "description" => task.f.notes = before.f.notes.clone(),
                "priority" => task.f.priority = before.f.priority,
                "due" => task.f.scheduled_at = before.f.scheduled_at,
                "due_on" => task.f.due_on = before.f.due_on,
                "project" => task.f.project_id = before.f.project_id,
                _ => {
                    task.f.status = before.f.status;
                    task.f.completed_at = before.f.completed_at;
                    task.f.board_column = before.f.board_column;
                }
            }
        }
    }
    let outside = before.as_ref().is_none_or(|before| {
        wrote(task.f.title.as_deref(), before.f.title.as_deref())
            || wrote(task.f.notes.as_deref(), before.f.notes.as_deref())
    });
    let saved = match &before {
        Some(before) => tasks::save(&mut tx, &mut changes, ws, before, task, None).await?,
        None => tasks::insert(&mut tx, &mut changes, ws, task, None).await?,
    };
    if outside {
        mark_outside(&mut tx, connection, "Task", saved.id).await?;
    }
    match &link {
        Some(link) => rebase(&mut tx, link, &kept_here, &theirs, task_fields(&saved)).await?,
        None => {
            Link::create(&mut tx, connection, "Task", saved.id, &external_id, true).await?;
        }
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

/// `Sync#push`.
async fn push(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    match pushed.record_type.as_str() {
        "Task" => push_task(pool, ws, connection, pushed).await,
        "Project" => push_project(pool, ws, connection, pushed).await,
        _ => Ok(()),
    }
}

/// `Sync#command`. Todoist does the commands with one `id` once, for 14 days.
fn command(kind: &str, id: Uuid, args: Map<String, Value>) -> Value {
    let args: Map<String, Value> = args.into_iter().filter(|(_, v)| !v.is_null()).collect();
    json!({ "type": kind, "uuid": id, "args": args })
}

/// The id of the command of a `kind` that sends a change, the same in every
/// retry.
fn command_id(change_id: Uuid, kind: &str) -> Uuid {
    let hash = Sha256::new()
        .chain_update(change_id.as_bytes())
        .chain_update(kind)
        .finalize();
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&hash[..16]);
    uuid::Builder::from_random_bytes(bytes).into_uuid()
}

fn args(pairs: &[(&str, Value)]) -> Map<String, Value> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.clone()))
        .collect()
}

/// `Sync#run`: sends the commands and keeps the new sync token.
async fn run(pool: &PgPool, connection: &Connection, commands: Vec<Value>) -> Result<(), Error> {
    let cursor = connection.cursor().unwrap_or("*").to_string();
    let response = sync(connection, &cursor, &[], &commands).await?;
    accepted(&response)?;
    keep_cursor(pool, connection, &response).await
}

async fn keep_cursor(
    pool: &PgPool,
    connection: &Connection,
    response: &Map<String, Value>,
) -> Result<(), Error> {
    if let Some(token) = response
        .get("sync_token")
        .filter(|v| params::present(v))
        .map(params::to_s)
    {
        connection.save_cursor(pool, &token).await?;
    }
    Ok(())
}

/// Fails when Todoist rejected one of the commands.
fn accepted(response: &Map<String, Value>) -> Result<(), Error> {
    let failed = response
        .get("sync_status")
        .and_then(Value::as_object)
        .and_then(|statuses| statuses.values().find(|s| *s != "ok").cloned());
    if let Some(failed) = failed {
        let shown = match failed {
            Value::String(s) => s,
            other => other.to_string(),
        };
        return Err(Error::Provider(format!(
            "Todoist rejected a change: {shown}"
        )));
    }
    Ok(())
}

/// `Sync#item_args`.
fn item_args(task: &Stored) -> Map<String, Value> {
    let due = match (task.f.scheduled_at, task.f.due_on) {
        (Some(at), _) => json!({ "date": at.format("%Y-%m-%dT%H:%M:%SZ").to_string() }),
        (None, Some(on)) => json!({ "date": on.to_string() }),
        (None, None) => Value::Null,
    };
    args(&[
        ("content", json!(task.f.title)),
        ("description", json!(task.f.notes)),
        ("priority", json!(priority_to(task.f.priority))),
        ("due", due),
    ])
}

/// Longer than the requests of one attempt can take.
const ATTEMPT: TimeDelta = TimeDelta::seconds(90);

/// The right to add a record, which one attempt holds at a time. It is
/// committed rather than a lock, as no transaction stays open across a
/// request.
struct Claim {
    add_id: Uuid,
    /// No attempt came before this one.
    first: bool,
    /// When the earlier attempts began.
    tried: Vec<NaiveDateTime>,
    /// A sync token from before the first attempt, or `*`.
    cursor: String,
    /// The digests of the fields that every earlier attempt sent alike.
    sent: Option<Value>,
}

type Taken = (
    Uuid,
    NaiveDateTime,
    Vec<NaiveDateTime>,
    String,
    Option<Value>,
);

impl Claim {
    /// Waits while another attempt holds it. `None` once the service is
    /// disconnected, or when the record can't be matched. `cursor` is kept if
    /// this is the first attempt.
    async fn take(
        pool: &PgPool,
        connection: Uuid,
        record_type: &str,
        id: Uuid,
        cursor: &str,
    ) -> Result<Option<Self>, sqlx::Error> {
        loop {
            let new = Uuid::new_v4();
            let now = time::now();
            // Saved before the request, so that it outlives a lost answer.
            let taken: Option<Taken> = sqlx::query_as(
                "INSERT INTO sync_adds AS a \
                 (connection_id, record_type, record_id, add_id, claimed_until, created_at, cursor) \
                 SELECT id, $2, $3, $4, $5, $6, $7 FROM connections WHERE id = $1 FOR KEY SHARE \
                 ON CONFLICT (connection_id, record_type, record_id) \
                 DO UPDATE SET claimed_until = $5, retried_at = array_append(a.retried_at, $6) \
                 WHERE NOT a.unmatched AND (a.claimed_until IS NULL OR a.claimed_until < $6) \
                 RETURNING add_id, created_at, retried_at, cursor, sent",
            )
            .bind(connection)
            .bind(record_type)
            .bind(id)
            .bind(new)
            .bind(now + ATTEMPT)
            .bind(now)
            .bind(cursor)
            .fetch_optional(pool)
            .await?;
            if let Some((add_id, since, mut tried, cursor, sent)) = taken {
                tried.insert(0, since);
                // This attempt.
                tried.pop();
                return Ok(Some(Self {
                    add_id,
                    first: add_id == new,
                    tried,
                    cursor,
                    sent,
                }));
            }
            let ended: bool = sqlx::query_scalar(
                "SELECT NOT EXISTS (SELECT 1 FROM connections WHERE id = $1) \
                 OR EXISTS (SELECT 1 FROM sync_adds WHERE connection_id = $1 \
                 AND record_type = $2 AND record_id = $3 AND unmatched)",
            )
            .bind(connection)
            .bind(record_type)
            .bind(id)
            .fetch_one(pool)
            .await?;
            if ended {
                return Ok(None);
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    }

    /// Ends the add. False when another attempt or a disconnect ended it.
    async fn end(&self, conn: &mut PgConnection) -> Result<bool, sqlx::Error> {
        let ended = sqlx::query("DELETE FROM sync_adds WHERE add_id = $1")
            .bind(self.add_id)
            .execute(conn)
            .await?;
        Ok(ended.rows_affected() == 1)
    }
}

/// Adds the record in Todoist and links it. True when Todoist has it as it is
/// now; otherwise an earlier attempt may have added it, and its text can have
/// changed since. `pulling` when a pull calls this: it has changes of the old
/// cursor left to save, so the new one isn't kept.
async fn add(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    record_type: &str,
    id: Uuid,
    pulling: bool,
) -> Result<bool, Error> {
    let cursor = match connection.cursor() {
        Some(cursor) => cursor.to_string(),
        None => {
            let all = sync(connection, "*", &["projects"], &[]).await?;
            all.get("sync_token")
                .filter(|token| params::present(token))
                .map_or("*".into(), params::to_s)
        }
    };
    let Some(claim) = Claim::take(pool, connection.id, record_type, id, &cursor).await? else {
        return Ok(false);
    };
    let added = add_claimed(pool, ws, connection, (record_type, id), &claim, pulling).await;
    if added.is_err() {
        // The next attempt need not wait for the claim to run out.
        sqlx::query("UPDATE sync_adds SET claimed_until = NULL WHERE add_id = $1")
            .bind(claim.add_id)
            .execute(pool)
            .await?;
    }
    added
}

async fn add_claimed(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    (record_type, id): (&str, Uuid),
    claim: &Claim,
    pulling: bool,
) -> Result<bool, Error> {
    let (prefix, key) = match record_type {
        "Project" => ("project", "name"),
        _ => ("item", "content"),
    };
    let mut conn = pool.acquire().await?;
    let linked = Link::for_record(&mut conn, connection.id, record_type, id)
        .await?
        .is_some();
    let fields = add_args(&mut conn, ws, connection, record_type, id).await?;
    let gone = fields.is_none();
    let (mut fields, mut state) = fields.unwrap_or_default();
    // A record that is deleted here by now is only added to learn the id of
    // the one to delete there, which an earlier attempt may have added.
    let name: Option<String> = if linked || (gone && claim.first) {
        None
    } else {
        sqlx::query_scalar(
            "UPDATE sync_adds SET name = COALESCE(name, $2) WHERE add_id = $1 RETURNING name",
        )
        .bind(claim.add_id)
        .bind(fields.get(key).and_then(Value::as_str))
        .fetch_optional(&mut *conn)
        .await?
        .flatten()
    };
    let Some(name) = name else {
        claim.end(&mut conn).await?;
        return Ok(false);
    };
    fields.insert(key.into(), json!(name));
    state.insert(key.into(), json!(name));
    let now = digests(&state)?;
    let mut base = now.clone();
    if !claim.first {
        // It isn't known which attempt arrived.
        base.retain(|field, now| claim.sent.as_ref().is_some_and(|sent| sent[field] == *now));
    }
    sqlx::query("UPDATE sync_adds SET sent = $2 WHERE add_id = $1")
        .bind(claim.add_id)
        .bind(Value::Object(base.clone()))
        .execute(&mut *conn)
        .await?;
    drop(conn);
    let mut add = command(&format!("{prefix}_add"), claim.add_id, fields);
    add["temp_id"] = json!(claim.add_id);
    let cursor = connection.cursor().unwrap_or("*");
    let answer = sync(connection, cursor, &[], &[add]).await?;
    if let Err(rejected) = accepted(&answer) {
        claim.end(&mut *pool.acquire().await?).await?;
        return Err(rejected);
    }
    let of_add = |key: &str| {
        answer
            .get(key)
            .and_then(|all| all.get(claim.add_id.to_string()))
            .filter(|v| !v.is_null())
    };
    let new = of_add("temp_id_mapping").map(params::to_s);
    // Todoist gives the id only in its first answer.
    let mut changed = None;
    if new.is_some() {
        base = now;
    } else {
        if of_add("sync_status").is_none() {
            return Err(Error::Provider(
                "Todoist sent no id for a new record.".into(),
            ));
        }
        changed = changed_since(connection, prefix, &claim.cursor).await?;
    }
    let mut tx = pool.begin().await?;
    // One add at a time chooses, so that two don't choose the same. The
    // connection first, in the order its delete locks these rows.
    sqlx::query("SELECT 1 FROM connections WHERE id = $1 FOR NO KEY UPDATE")
        .bind(connection.id)
        .execute(&mut *tx)
        .await?;
    let remote = match &new {
        Some(remote) => {
            let external_id = format!("{prefix}:{remote}");
            if Link::by_external(&mut tx, connection.id, &external_id)
                .await?
                .is_some()
            {
                // The retry finds what is left.
                return Err(Error::Provider(
                    "Todoist's new record was taken for another one.".into(),
                ));
            }
            Some(remote.clone())
        }
        None => {
            let sent = (prefix, key, name.as_str());
            match &changed {
                Some(changed) => {
                    added_before(&mut tx, connection, claim, sent, changed, gone).await?
                }
                None => None,
            }
        }
    };
    if remote.is_none() && !gone {
        sqlx::query(
            "UPDATE sync_adds SET unmatched = true, name = NULL, claimed_until = NULL \
             WHERE add_id = $1",
        )
        .bind(claim.add_id)
        .execute(&mut *tx)
        .await?;
    } else if claim.end(&mut tx).await?
        && let Some(remote) = remote
    {
        let external_id = format!("{prefix}:{remote}");
        let link = Link::create(&mut tx, connection, record_type, id, &external_id, false).await?;
        let answered = claim.first && new.is_some();
        if !(gone || answered) {
            sqlx::query("UPDATE sync_links SET external_fields = $2 WHERE id = $1")
                .bind(link)
                .bind(Value::Object(base))
                .execute(&mut *tx)
                .await?;
        }
        if pulling {
            let action = if gone { "deleted" } else { "updated" };
            push_again(&mut tx, connection, record_type, id, action).await?;
        }
    }
    tx.commit().await?;
    if !pulling && new.is_some() {
        keep_cursor(pool, connection, &answer).await?;
    }
    Ok(claim.first && new.is_some())
}

/// Queues the delete or the edits of a record that were pushed before its link
/// was known, unless such a push is still to be tried again.
async fn push_again(
    conn: &mut PgConnection,
    connection: &Connection,
    record_type: &str,
    id: Uuid,
    action: &str,
) -> Result<(), sqlx::Error> {
    let queued: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $1 AND failed_at IS NULL \
         AND args->>'connection_id' = $2 AND args->>'record_id' = $3 \
         AND args->>'action' = $4)",
    )
    .bind(jobs::PUSH)
    .bind(connection.id.to_string())
    .bind(id.to_string())
    .bind(action)
    .fetch_one(&mut *conn)
    .await?;
    if queued {
        return Ok(());
    }
    let args = json!({ "account_id": connection.account_id, "record_type": record_type,
        "record_id": id, "action": action, "changed": [], "connection_id": connection.id,
        "change_id": Uuid::now_v7() });
    queue::enqueue(conn, Job::new(jobs::PUSH, args).attempts(5)).await
}

/// Todoist's items or projects that changed since `cursor`, as they are now.
/// `None` when Todoist sends everything instead, as it does for a token that
/// has expired: that leaves out what is finished or deleted, so a task with the
/// same name can't be told from the one that was added.
async fn changed_since(
    connection: &Connection,
    prefix: &str,
    cursor: &str,
) -> Result<Option<Vec<Value>>, Error> {
    if cursor == "*" {
        return Ok(None);
    }
    let kind = format!("{prefix}s");
    let answer = sync(connection, cursor, &[kind.as_str()], &[]).await?;
    if truthy(answer.get("full_sync")) {
        return Ok(None);
    }
    Ok(Some(
        array(answer.get(&kind)).into_iter().cloned().collect(),
    ))
}

/// The id of what an earlier attempt added, among what `changed` since: one
/// without a link that Todoist got during such an attempt. It has the name it
/// was sent with, or else is the only one that no other add can have sent.
/// `None` when it can be one that the member made there, or when it is deleted
/// in Todoist.
async fn added_before(
    conn: &mut PgConnection,
    connection: &Connection,
    claim: &Claim,
    (prefix, key, name): (&str, &str, &str),
    changed: &[Value],
    gone: bool,
) -> Result<Option<String>, Error> {
    let words = |text: &str| {
        text.split_whitespace()
            .map(String::from)
            .collect::<Vec<_>>()
    };
    let mut found = Vec::new();
    for remote in changed {
        let id = text(remote.get("id"));
        let time = |key: &str| {
            let at = remote.get(key).and_then(Value::as_str)?;
            Some(DateTime::parse_from_rfc3339(at).ok()?.naive_utc())
        };
        let Some(at) = time("added_at").or_else(|| time("created_at")) else {
            continue;
        };
        // A minute for clocks that differ.
        let during = |at: NaiveDateTime| {
            let mut tried = claim.tried.iter();
            tried.any(|began| at > *began - TimeDelta::minutes(1) && at < *began + ATTEMPT)
        };
        if during(at)
            && Link::by_external(conn, connection.id, &format!("{prefix}:{id}"))
                .await?
                .is_none()
        {
            let deleted = truthy(remote.get("is_deleted"));
            // To the second, as Todoist writes only `added_at` more exactly.
            let changed = time("updated_at")
                .is_none_or(|updated| updated.and_utc().timestamp() > at.and_utc().timestamp());
            found.push((at, id, words(&text(remote.get(key))), deleted, changed));
        }
    }
    found.sort();
    let others: Vec<(String, bool)> = sqlx::query_as(
        "SELECT o.name, o.created_at < a.created_at FROM sync_adds a JOIN sync_adds o \
         ON o.connection_id = a.connection_id AND o.record_type = a.record_type \
         WHERE a.add_id = $1 AND o.add_id <> $1 AND o.name IS NOT NULL",
    )
    .bind(claim.add_id)
    .fetch_all(&mut *conn)
    .await?;
    let name = words(name);
    let (mut named, mut rest): (Vec<_>, Vec<_>) = found
        .into_iter()
        .partition(|(_, _, other, ..)| *other == name);
    let twins: Vec<bool> = others
        .iter()
        .filter(|(other, _)| words(other) == name)
        .map(|(_, older)| *older)
        .collect();
    for (other, _) in &others {
        let other = words(other);
        if let Some(at) = rest.iter().position(|(_, _, name, ..)| *name == other) {
            rest.remove(at);
        }
    }
    // Each can be the one that was added, renamed since.
    let renamed = rest.iter().any(|(.., changed)| *changed);
    let chosen = if !named.is_empty() {
        let older = twins.iter().filter(|older| **older).count();
        // A delete needs the very one.
        let certain = named.len() <= twins.len() + 1 && !renamed && (!gone || twins.is_empty());
        certain.then(|| named.swap_remove(older.min(named.len() - 1)))
    } else if rest.len() == 1 && renamed && !gone {
        rest.pop()
    } else {
        None
    };
    Ok(chosen
        .filter(|(.., deleted, _)| !deleted)
        .map(|(_, id, ..)| id))
}

/// What Todoist is told of a new record, and the fields it then has;
/// `None` when it is deleted here.
async fn add_args(
    conn: &mut PgConnection,
    ws: &Ws,
    connection: &Connection,
    record_type: &str,
    id: Uuid,
) -> Result<Option<(Map<String, Value>, Map<String, Value>)>, Error> {
    if !record_exists(conn, record_type, id).await? {
        return Ok(None);
    }
    if record_type == "Project" {
        let name: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
        return Ok(name.map(|name| (args(&[("name", json!(name))]), project_fields(&name, false))));
    }
    let task = tasks::find(&mut *conn, ws, &id.to_string()).await?;
    let mut item = item_args(&task);
    let mut state = task_fields(&task);
    state.insert("checked".into(), json!(false));
    if let Some(project) = task.f.project_id
        && let Some(link) = Link::for_record(conn, connection.id, "Project", project).await?
    {
        item.insert(
            "project_id".into(),
            json!(link.external_id.trim_start_matches("project:")),
        );
    } else {
        state.insert("project".into(), Value::Null);
    }
    Ok(Some((item, state)))
}

/// Before a pull takes something without a link for new: it may be a record
/// whose add was answered, but the answer was lost.
async fn finish_adds(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    external_id: &str,
) -> Result<(), Error> {
    let adding: Vec<(String, Uuid)> = sqlx::query_as(
        "SELECT record_type, record_id FROM sync_adds \
         WHERE connection_id = $1 AND NOT unmatched AND NOT EXISTS \
         (SELECT 1 FROM sync_links WHERE connection_id = $1 AND external_id = $2) \
         ORDER BY created_at",
    )
    .bind(connection.id)
    .bind(external_id)
    .fetch_all(pool)
    .await?;
    for (record_type, id) in adding {
        add(pool, ws, connection, &record_type, id, true).await?;
    }
    Ok(())
}

/// The link of a pushed record, which is added first when it has none and
/// `adds` says so. `None` when nothing is left to send.
async fn linked(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    pushed: &Pushed,
    adds: bool,
) -> Result<Option<Link>, Error> {
    let find = async || {
        let mut conn = pool.acquire().await?;
        Link::for_record(
            &mut conn,
            connection.id,
            &pushed.record_type,
            pushed.record_id,
        )
        .await
    };
    if let Some(link) = find().await? {
        return Ok(Some(link));
    }
    let adds = if pushed.action == "deleted" {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM sync_adds \
             WHERE connection_id = $1 AND record_type = $2 AND record_id = $3)",
        )
        .bind(connection.id)
        .bind(&pushed.record_type)
        .bind(pushed.record_id)
        .fetch_one(pool)
        .await?
    } else {
        adds
    };
    if !adds {
        return Ok(None);
    }
    let (record_type, id) = (&pushed.record_type, pushed.record_id);
    if add(pool, ws, connection, record_type, id, false).await? {
        return Ok(None);
    }
    Ok(find().await?)
}

fn status_command(task: &Stored) -> &'static str {
    if task.closed() {
        "item_complete"
    } else {
        "item_uncomplete"
    }
}

/// The command that sends only these fields. An empty one is sent too, and its
/// id is for this content: a retry can have a later edit.
fn update_command(
    pushed: &Pushed,
    kind: &str,
    mut fields: Map<String, Value>,
    id: &Value,
) -> Value {
    fields.insert("id".into(), id.clone());
    let fields = Value::Object(fields);
    let uuid = command_id(pushed.change_id, &format!("{kind} {fields}"));
    json!({ "type": kind, "uuid": uuid, "args": fields })
}

async fn push_task(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    let connection = connection.ensure_fresh(pool).await?;
    let adds = params::boolean(&connection.setting("push_tasks")).unwrap_or(false);
    let Some(link) = linked(pool, ws, &connection, pushed, adds).await? else {
        return Ok(());
    };
    let id = json!(link.external_id.trim_start_matches("item:"));
    let send = |kind: &str, args| command(kind, command_id(pushed.change_id, kind), args);
    let mut conn = pool.acquire().await?;
    if pushed.action == "deleted" {
        let delete = send("item_delete", args(&[("id", id)]));
        run(pool, &connection, vec![delete]).await?;
        end_link(&mut conn, link.id).await?;
        return Ok(());
    }
    let Ok(task) = tasks::find(&mut conn, ws, &pushed.record_id.to_string()).await else {
        return Ok(());
    };
    if let Some(base) = &link.external_fields {
        let mut edits = task_fields(&task);
        let edited = edited(base, &edits)?;
        // Todoist isn't told of a move to another project.
        edits.retain(|field, _| field != "project" && edited.contains(field));
        let mut update = edits.clone();
        update.remove("due_on");
        let checked = update.remove("checked");
        let mut list = Vec::new();
        if !update.is_empty() {
            list.push(update_command(pushed, "item_update", update, &id));
        }
        if checked.is_some() {
            list.push(send(status_command(&task), args(&[("id", id)])));
        }
        return send_edits(pool, &connection, &link, &edits, list).await;
    }
    let mut update = item_args(&task);
    update.insert("id".into(), id.clone());
    let mut list = vec![send("item_update", update)];
    if pushed.status_changed {
        list.push(send(status_command(&task), args(&[("id", id)])));
    }
    run(pool, &connection, list).await?;
    Link::touch(&mut conn, link.id, false, None).await?;
    Ok(())
}

async fn push_project(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    let connection = connection.ensure_fresh(pool).await?;
    let Some(link) = linked(pool, ws, &connection, pushed, true).await? else {
        return Ok(());
    };
    let id = json!(link.external_id.trim_start_matches("project:"));
    let send = |kind: &str, args| command(kind, command_id(pushed.change_id, kind), args);
    let mut conn = pool.acquire().await?;
    if pushed.action == "deleted" {
        let delete = send("project_delete", args(&[("id", id)]));
        run(pool, &connection, vec![delete]).await?;
        end_link(&mut conn, link.id).await?;
        return Ok(());
    }
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1")
        .bind(pushed.record_id)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    if let Some(base) = &link.external_fields {
        let edits = args(&[("name", json!(name))]);
        if name.is_none() || edited(base, &edits)?.is_empty() {
            return Ok(());
        }
        let update = update_command(pushed, "project_update", edits.clone(), &id);
        return send_edits(pool, &connection, &link, &edits, vec![update]).await;
    }
    let update = send("project_update", args(&[("id", id), ("name", json!(name))]));
    run(pool, &connection, vec![update]).await
}

/// `TodoistWebhooksController#verify_signature`: the base64 HMAC-SHA256 of
/// the body under the client secret.
fn signed(headers: &HeaderMap, body: &[u8]) -> bool {
    let Some(credentials) = credentials(KEY) else {
        return false;
    };
    let expected = STANDARD.encode(hmac_sha256(&credentials.client_secret, &[body]));
    auth::constant_time_eq(
        expected.as_bytes(),
        header_text(headers, "x-todoist-hmac-sha256"),
    )
}

const KEY: &str = "todoist";

const OAUTH: OAuth = OAuth {
    authorize: "https://app.todoist.com/oauth/authorize",
    token: "https://api.todoist.com/oauth/access_token",
    revoke: Revoke::WithClient("https://api.todoist.com/api/v1/revoke"),
    authorize_params: &[("scope", "data:read_write,data:delete,project:delete")],
    redirect: false,
    pkce: true,
    grant_type: false,
    ok_field: false,
    team: false,
    label: "Todoist",
};

pub(crate) struct Todoist;

impl Provider for Todoist {
    fn key(&self) -> &'static str {
        KEY
    }

    fn oauth(&self) -> &'static OAuth {
        &OAUTH
    }

    fn verify<'a>(
        &'a self,
        _pool: &'a PgPool,
        headers: &'a HeaderMap,
        body: &'a [u8],
    ) -> BoxFut<'a, Result<bool, sqlx::Error>> {
        Box::pin(async move { Ok(signed(headers, body)) })
    }

    fn pull<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(pull(pool, ws, connection))
    }

    fn push<'a>(
        &'a self,
        pool: &'a PgPool,
        ws: &'a Ws,
        connection: Connection,
        pushed: &'a Pushed,
    ) -> BoxFut<'a, Result<(), Error>> {
        Box::pin(push(pool, ws, connection, pushed))
    }

    fn recipients<'a>(
        &'a self,
        pool: &'a PgPool,
        payload: &'a Value,
    ) -> BoxFut<'a, Result<Vec<Connection>, sqlx::Error>> {
        Box::pin(async move {
            // `user_id.to_s`: a missing id matches the empty string.
            let user = payload_text(payload.get("user_id")).unwrap_or_default();
            let matched = Connection::all(
                pool,
                "provider = 'todoist' AND external_account_id = $1",
                &[Some(user)],
            )
            .await?;
            if !matched.is_empty() {
                return Ok(matched);
            }
            Connection::all(pool, "provider = 'todoist'", &[]).await
        })
    }
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;

    use super::*;

    // The contract suite keeps Todoist unconfigured, since deleting a
    // configured Todoist connection calls Todoist; this is the only proof of
    // the signed path.
    #[test]
    fn deliveries_need_the_base64_hmac_of_the_body() {
        // SAFETY: no other test in this binary reads these variables.
        unsafe {
            std::env::set_var("AQUAMARINE_TODOIST_CLIENT_ID", "contract-todoist-id");
            std::env::set_var(
                "AQUAMARINE_TODOIST_CLIENT_SECRET",
                "contract-todoist-secret",
            );
        }
        let body = br#"{"event_name":"item:added","user_id":"7"}"#;
        let check = |signature: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(
                "x-todoist-hmac-sha256",
                HeaderValue::from_str(signature).unwrap(),
            );
            signed(&headers, body)
        };
        // `openssl dgst -sha256 -hmac contract-todoist-secret -binary | base64`
        assert!(check("qNPEfe0s0HgsO5YRv4mY3tJI50hiq/OKgAhoJfxeVJA="));
        assert!(!check("qNPEfe0s0HgsO5YRv4mY3tJI50hiq/OKgAhoJfxeVJB="));
        assert!(!check(""));
    }

    #[test]
    fn priorities_map_both_ways() {
        assert_eq!(
            (1..=4).map(priority_from).collect::<Vec<_>>(),
            vec![0, 1, 2, 3]
        );
        assert_eq!(priority_from(9), 0);
        assert_eq!(priority_to(Some(3)), 4);
        assert_eq!(priority_to(None), 1);
    }
}
