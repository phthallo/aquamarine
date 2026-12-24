//! Todoist API v1 (`Integrations::Todoist::Client` and `Sync`): tasks and
//! projects both ways through the sync endpoint.
use aquamarine_core::api::tasks::Status;
use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use uuid::Uuid;

use super::{
    Body, BoxFut, Connection, Error, Link, OAuth, Provider, Pushed, Revoke, header_text,
    hmac_sha256, mark_outside, payload_text, request, truncate, truthy, wrote,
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
        SYNC_URL.into(),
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
    for remote in array(response.get("projects")) {
        apply_project(pool, ws, &connection, remote).await?;
    }
    for remote in array(response.get("items")) {
        apply_item(pool, ws, &connection, remote).await?;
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

pub(super) async fn apply_item(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    remote: &Value,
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
    if project.is_some() {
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
        "Project" => push_project(pool, connection, pushed).await,
        _ => Ok(()),
    }
}

/// `Sync#command`.
fn command(kind: &str, temp_id: Option<&str>, args: Map<String, Value>) -> Value {
    let args: Map<String, Value> = args.into_iter().filter(|(_, v)| !v.is_null()).collect();
    let mut command = json!({ "type": kind, "uuid": Uuid::new_v4().to_string() });
    if let Some(temp_id) = temp_id {
        command["temp_id"] = json!(temp_id);
    }
    command["args"] = Value::Object(args);
    command
}

fn args(pairs: &[(&str, Value)]) -> Map<String, Value> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.clone()))
        .collect()
}

/// `Sync#run`: sends the commands and keeps the new sync token.
async fn run(
    pool: &PgPool,
    connection: &Connection,
    commands: Vec<Value>,
) -> Result<Map<String, Value>, Error> {
    let cursor = connection.cursor().unwrap_or("*").to_string();
    let response = sync(connection, &cursor, &[], &commands).await?;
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
    if let Some(token) = response
        .get("sync_token")
        .filter(|v| params::present(v))
        .map(params::to_s)
    {
        connection.save_cursor(pool, &token).await?;
    }
    Ok(response)
}

fn remote_id(response: &Map<String, Value>, temp_id: &str) -> Option<String> {
    response
        .get("temp_id_mapping")
        .and_then(|m| m.get(temp_id))
        .filter(|v| !v.is_null() && *v != &Value::Bool(false))
        .map(params::to_s)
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

async fn push_task(
    pool: &PgPool,
    ws: &Ws,
    connection: Connection,
    pushed: &Pushed,
) -> Result<(), Error> {
    let connection = connection.ensure_fresh(pool).await?;
    let mut conn = pool.acquire().await?;
    let link = Link::for_record(&mut conn, connection.id, "Task", pushed.record_id).await?;
    if pushed.action == "deleted" {
        let Some(link) = link else {
            return Ok(());
        };
        let id = link.external_id.trim_start_matches("item:").to_string();
        run(
            pool,
            &connection,
            vec![command("item_delete", None, args(&[("id", json!(id))]))],
        )
        .await?;
        Link::destroy(&mut conn, link.id).await?;
        return Ok(());
    }
    let Ok(task) = tasks::find(&mut conn, ws, &pushed.record_id.to_string()).await else {
        return Ok(());
    };
    match link {
        Some(link) => {
            let id = link.external_id.trim_start_matches("item:").to_string();
            let mut update = item_args(&task);
            update.insert("id".into(), json!(id));
            let mut list = vec![command("item_update", None, update)];
            if pushed.status_changed {
                let kind = if task.closed() {
                    "item_complete"
                } else {
                    "item_uncomplete"
                };
                list.push(command(kind, None, args(&[("id", json!(id))])));
            }
            run(pool, &connection, list).await?;
            Link::touch(&mut conn, link.id, false, None).await?;
        }
        None => {
            if !params::boolean(&connection.setting("push_tasks")).unwrap_or(false) {
                return Ok(());
            }
            let temp_id = Uuid::new_v4().to_string();
            let mut add = item_args(&task);
            if let Some(project) = task.f.project_id
                && let Some(project_link) =
                    Link::for_record(&mut conn, connection.id, "Project", project).await?
            {
                add.insert(
                    "project_id".into(),
                    json!(project_link.external_id.trim_start_matches("project:")),
                );
            }
            let response = run(
                pool,
                &connection,
                vec![command("item_add", Some(&temp_id), add)],
            )
            .await?;
            let Some(remote) = remote_id(&response, &temp_id) else {
                return Ok(());
            };
            Link::create(
                &mut conn,
                &connection,
                "Task",
                task.id,
                &format!("item:{remote}"),
                false,
            )
            .await?;
        }
    }
    Ok(())
}

async fn push_project(pool: &PgPool, connection: Connection, pushed: &Pushed) -> Result<(), Error> {
    let connection = connection.ensure_fresh(pool).await?;
    let mut conn = pool.acquire().await?;
    let link = Link::for_record(&mut conn, connection.id, "Project", pushed.record_id).await?;
    if pushed.action == "deleted" {
        let Some(link) = link else {
            return Ok(());
        };
        let id = link.external_id.trim_start_matches("project:").to_string();
        run(
            pool,
            &connection,
            vec![command("project_delete", None, args(&[("id", json!(id))]))],
        )
        .await?;
        Link::destroy(&mut conn, link.id).await?;
        return Ok(());
    }
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM projects WHERE id = $1")
        .bind(pushed.record_id)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    match link {
        Some(link) => {
            let id = link.external_id.trim_start_matches("project:").to_string();
            run(
                pool,
                &connection,
                vec![command(
                    "project_update",
                    None,
                    args(&[("id", json!(id)), ("name", json!(name))]),
                )],
            )
            .await?;
        }
        None => {
            let temp_id = Uuid::new_v4().to_string();
            let response = run(
                pool,
                &connection,
                vec![command(
                    "project_add",
                    Some(&temp_id),
                    args(&[("name", json!(name))]),
                )],
            )
            .await?;
            let Some(remote) = remote_id(&response, &temp_id) else {
                return Ok(());
            };
            Link::create(
                &mut conn,
                &connection,
                "Project",
                pushed.record_id,
                &format!("project:{remote}"),
                false,
            )
            .await?;
        }
    }
    Ok(())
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
