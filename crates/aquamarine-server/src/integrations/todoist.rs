//! Todoist API v1 (`Integrations::Todoist::Client` and `Sync`): tasks and
//! projects both ways through the sync endpoint.
use aquamarine_core::api::tasks::Status;
use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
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
use crate::routes::connections::credentials;
use crate::routes::tasks::{self, Stored, Ws};
use crate::{auth, params, time};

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
    let response = sync(&connection, &cursor, &["items", "projects"], &[]).await?;
    // `response` was read before these were deleted, so it can still hold them.
    let mut gone = Vec::new();
    for remote in array(response.get("projects")) {
        let external_id = format!("project:{}", text(remote.get("id")));
        gone.extend(finish_adds(pool, ws, &connection, &external_id).await?);
        if !gone.contains(&external_id) {
            apply_project(pool, ws, &connection, remote).await?;
        }
    }
    let inbox = OnceCell::new();
    for remote in array(response.get("items")) {
        let external_id = format!("item:{}", text(remote.get("id")));
        gone.extend(finish_adds(pool, ws, &connection, &external_id).await?);
        if !gone.contains(&external_id) {
            apply_item(pool, ws, &connection, remote, &inbox).await?;
        }
    }
    let token = response
        .get("sync_token")
        .filter(|v| !v.is_null())
        .map(params::to_s);
    connection.mark_synced(pool, token.as_deref()).await?;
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
    let name = truncate(&text(remote.get("name")), 80);
    if params::blank(&name) {
        return Err(Error::Api(params::invalid(&["Name can't be blank".into()])));
    }
    let archived = truthy(remote.get("is_archived"));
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

/// `inbox` keeps [`inbox_id`] for the other items of a pull.
pub(super) async fn apply_item(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    remote: &Value,
    inbox: &OnceCell<String>,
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
    let stays = project.is_some()
        && before.as_ref().is_some_and(|b| b.f.project_id.is_none())
        && *inbox.get_or_try_init(|| inbox_id(connection)).await? == text(remote.get("project_id"));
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
    if link.is_none() {
        Link::create(&mut tx, connection, "Task", saved.id, &external_id, true).await?;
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

/// What [`add`] did.
enum Added {
    /// Added the record as it is now.
    Now,
    /// An earlier attempt may have added it, and its text can have changed
    /// since.
    Before,
    /// The record is deleted here by now, so it was deleted in Todoist too,
    /// where it had this external id.
    Gone(String),
}

/// Adds the record in Todoist and links it. `pulling` when a pull calls this:
/// it has changes of the old cursor left to save, so the new one isn't kept.
async fn add(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    record_type: &str,
    id: Uuid,
    pulling: bool,
) -> Result<Added, Error> {
    // Saved before the request, so that it outlives a lost answer.
    let first = sqlx::query(
        "INSERT INTO sync_adds (connection_id, record_type, record_id, add_id, created_at) \
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
    )
    .bind(connection.id)
    .bind(record_type)
    .bind(id)
    .bind(Uuid::new_v4())
    .bind(time::now())
    .execute(pool)
    .await?
    .rows_affected()
        == 1;
    // Locked until the link is saved, so that no other job or pull takes the
    // record for one that isn't linked.
    let mut tx = pool.begin().await?;
    let add_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT add_id FROM sync_adds \
         WHERE connection_id = $1 AND record_type = $2 AND record_id = $3 FOR UPDATE",
    )
    .bind(connection.id)
    .bind(record_type)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(add_id) = add_id else {
        return Ok(Added::Before);
    };
    let linked = Link::for_record(&mut tx, connection.id, record_type, id)
        .await?
        .is_some();
    let mut added = Added::Before;
    let mut answer = None;
    let mut outcome = Ok(());
    if !linked {
        let (kind, fields) = add_args(&mut tx, ws, connection, record_type, id).await?;
        let gone = !record_exists(&mut tx, record_type, id).await?;
        let mut add = command(kind, add_id, fields);
        add["temp_id"] = json!(add_id);
        let cursor = connection.cursor().unwrap_or("*");
        let mut response = sync(connection, cursor, &[], &[add]).await?;
        outcome = accepted(&response);
        if outcome.is_ok() {
            let remote = response
                .get("temp_id_mapping")
                .and_then(|m| m.get(add_id.to_string()))
                .filter(|v| !v.is_null())
                .map(params::to_s)
                .ok_or_else(|| Error::Provider("Todoist sent no id for a new record.".into()))?;
            let prefix = kind.trim_end_matches("_add");
            let external_id = format!("{prefix}:{remote}");
            if gone {
                // Before the row in `sync_adds` goes, so that a delete that
                // fails is sent again.
                let kind = format!("{prefix}_delete");
                let id = command_id(add_id, &kind);
                let delete = command(&kind, id, args(&[("id", json!(remote))]));
                response = sync(connection, cursor, &[], &[delete]).await?;
                outcome = accepted(&response);
                added = Added::Gone(external_id);
            } else {
                Link::create(&mut tx, connection, record_type, id, &external_id, false).await?;
                if first {
                    added = Added::Now;
                }
            }
            answer = Some(response);
        }
    }
    sqlx::query(
        "DELETE FROM sync_adds WHERE connection_id = $1 AND record_type = $2 AND record_id = $3",
    )
    .bind(connection.id)
    .bind(record_type)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    outcome?;
    if !pulling && let Some(answer) = &answer {
        keep_cursor(pool, connection, answer).await?;
    }
    Ok(added)
}

/// The command that adds the record and its text.
async fn add_args(
    conn: &mut PgConnection,
    ws: &Ws,
    connection: &Connection,
    record_type: &str,
    id: Uuid,
) -> Result<(&'static str, Map<String, Value>), Error> {
    // Todoist needs a name, also for a record that is deleted here by now
    // and only added to learn the id of the one to delete there.
    const GONE: &str = "Deleted";
    if record_type == "Project" {
        let name: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?
            .flatten();
        let name = name.unwrap_or_else(|| GONE.into());
        return Ok(("project_add", args(&[("name", json!(name))])));
    }
    let Ok(task) = tasks::find(&mut *conn, ws, &id.to_string()).await else {
        return Ok(("item_add", args(&[("content", json!(GONE))])));
    };
    let mut item = item_args(&task);
    if let Some(project) = task.f.project_id
        && let Some(link) = Link::for_record(conn, connection.id, "Project", project).await?
    {
        item.insert(
            "project_id".into(),
            json!(link.external_id.trim_start_matches("project:")),
        );
    }
    Ok(("item_add", item))
}

/// Before a pull takes something without a link for new: it may be a record
/// whose add was answered, but the answer was lost. Returns the external ids
/// of those that are deleted here by now.
async fn finish_adds(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    external_id: &str,
) -> Result<Vec<String>, Error> {
    let adding: Vec<(String, Uuid)> = sqlx::query_as(
        "SELECT record_type, record_id FROM sync_adds WHERE connection_id = $1 AND NOT EXISTS \
         (SELECT 1 FROM sync_links WHERE connection_id = $1 AND external_id = $2) \
         ORDER BY created_at",
    )
    .bind(connection.id)
    .bind(external_id)
    .fetch_all(pool)
    .await?;
    let mut gone = Vec::new();
    for (record_type, id) in adding {
        if let Added::Gone(id) = add(pool, ws, connection, &record_type, id, true).await? {
            gone.push(id);
        }
    }
    Ok(gone)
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
    match add(pool, ws, connection, record_type, id, false).await? {
        Added::Before => Ok(find().await?),
        Added::Now | Added::Gone(_) => Ok(None),
    }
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
        Link::destroy(&mut conn, link.id).await?;
        return Ok(());
    }
    let Ok(task) = tasks::find(&mut conn, ws, &pushed.record_id.to_string()).await else {
        return Ok(());
    };
    let mut update = item_args(&task);
    update.insert("id".into(), id.clone());
    let mut list = vec![send("item_update", update)];
    if pushed.status_changed {
        let kind = if task.closed() {
            "item_complete"
        } else {
            "item_uncomplete"
        };
        list.push(send(kind, args(&[("id", id)])));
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
        Link::destroy(&mut conn, link.id).await?;
        return Ok(());
    }
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1")
        .bind(pushed.record_id)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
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
