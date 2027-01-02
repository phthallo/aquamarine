//! Todoist API v1 (`Integrations::Todoist::Client` and `Sync`): tasks and
//! projects both ways through the sync endpoint.
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use aquamarine_core::api::tasks::Status;
use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, NaiveDateTime, TimeDelta, Utc};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Connection as _, PgConnection, PgPool};
use tokio::sync::OnceCell;
use uuid::Uuid;

use super::{
    Answer, Body, BoxFut, Connection, Error, Link, OAuth, Provider, Pushed, Revoke, api,
    header_text, hmac_sha256, mark_outside, payload_text, record_exists, request, truncate, truthy,
    wrote,
};
use crate::changes::Changes;
use crate::key_ring;
use crate::queue::{self, Job};
use crate::routes::connections::credentials;
use crate::routes::deleted_items;
use crate::routes::identity::{self, PROJECT};
use crate::routes::tasks::{self, Stored, Ws};
use crate::{auth, jobs, outbound, params, time};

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
/// constructor does. Everything is read when Todoist refuses the token.
async fn sync(
    connection: &Connection,
    sync_token: &str,
    resource_types: &[&str],
    commands: &[Value],
) -> Result<Map<String, Value>, Error> {
    let mut answer = post(connection, sync_token, resource_types, commands).await?;
    // A refusal doesn't say for certain that it is for the token. The same
    // request without one goes through only if it was.
    let refused =
        (400..500).contains(&answer.status) && !matches!(answer.status, 401 | 403 | 408 | 429);
    let all = refused && sync_token != "*";
    if all {
        answer = post(connection, "*", resource_types, commands).await?;
    }
    let success = answer.success();
    let mut body = match answer.body {
        Value::Object(body) => Some(body),
        _ => None,
    };
    if success {
        if all {
            body.get_or_insert_default()
                .insert("full_sync".into(), json!(true));
        }
        return Ok(body.unwrap_or_default());
    }
    let message = match &body {
        Some(body) => text(body.get("error")),
        None => answer.status.to_string(),
    };
    let extra = body.as_ref().and_then(|body| body.get("error_extra"));
    Err(match asked_wait(extra).or(answer.wait) {
        Some(wait) => {
            let seconds = wait.as_secs();
            Error::Wait(format!("Todoist: {message} (retry after {seconds}s)"), wait)
        }
        None => Error::Provider(format!("Todoist: {message}")),
    })
}

/// How long the `error_extra` of an error asks to wait.
fn asked_wait(extra: Option<&Value>) -> Option<Duration> {
    outbound::retry_after(&text(extra?.get("retry_after")), Utc::now())
}

async fn post(
    connection: &Connection,
    sync_token: &str,
    resource_types: &[&str],
    commands: &[Value],
) -> Result<Answer, Error> {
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
    request(
        "POST",
        api("AQUAMARINE_TODOIST_SYNC_URL", SYNC_URL),
        Some(connection.access()),
        Body::Form(form),
        UNREACHABLE,
    )
    .await
}

/// `Sync#pull`.
async fn pull(pool: &PgPool, ws: &Ws, connection: Connection) -> Result<(), Error> {
    let mut connection = connection.ensure_fresh(pool).await?;
    let cursor = connection.cursor().map(String::from);
    let (since, synced): (_, Option<NaiveDateTime>) = sqlx::query_as(
        "SELECT clock_timestamp(), (SELECT last_synced_at FROM connections WHERE id = $1)",
    )
    .bind(connection.id)
    .fetch_one(pool)
    .await?;
    let from = cursor.as_deref().unwrap_or("*");
    let response = sync(&connection, from, &["items", "projects"], &[]).await?;
    let mut reading = Reading::new(since);
    reading.answered = clock(pool).await?;
    reading.full = truthy(response.get("full_sync"));
    reading.already = synced.filter(|_| cursor.is_some() && reading.full);
    let token = response
        .get("sync_token")
        .filter(|v| !v.is_null())
        .map(params::to_s);
    // For the adds below: the old one can have expired.
    connection.sync_cursor = token.clone().or(cursor.clone());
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
    let token = token
        .filter(|_| !reading.again.load(Ordering::Relaxed))
        .or(cursor);
    connection.mark_synced(pool, token.as_deref()).await?;
    read_unread(pool, ws, &connection, synced).await?;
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

/// Reads the records that are [`UNREAD`], once no push of them waits. Only an
/// answer with everything is sure to have them. Nothing else is written from it,
/// and the cursor stays, as such an answer lacks what was finished or deleted.
async fn read_unread(
    pool: &PgPool,
    ws: &Ws,
    connection: &Connection,
    synced: Option<NaiveDateTime>,
) -> Result<(), Error> {
    let unread: Vec<(Uuid, String, Value)> = sqlx::query_as(
        "SELECT id, external_id, external_version::jsonb->$2 FROM sync_links l \
         WHERE connection_id = $1 AND strpos(external_version, to_json($2::text)::text) > 0 \
         AND NOT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $3 AND failed_at IS NULL \
         AND args->>'connection_id' = l.connection_id::text \
         AND args->>'record_id' = l.record_id::text) ORDER BY record_type, id",
    )
    .bind(connection.id)
    .bind(UNREAD)
    .bind(jobs::PUSH)
    .fetch_all(pool)
    .await?;
    if unread.is_empty() {
        return Ok(());
    }
    let mut reading = Reading::new(clock(pool).await?);
    let answer = sync(connection, "*", &["items", "projects"], &[]).await?;
    reading.answered = clock(pool).await?;
    reading.full = true;
    reading.already = synced;
    for (link, external_id, mark) in unread {
        if let Some(remote) = remote_of(&answer, &external_id) {
            if external_id.starts_with("project:") {
                apply_project(pool, ws, connection, remote, &reading).await?;
            } else {
                apply_item(pool, ws, connection, remote, &reading).await?;
            }
        }
        // Not one that was noted since.
        sqlx::query(
            "UPDATE sync_links SET external_version = (external_version::jsonb - $2)::text \
             WHERE id = $1 AND external_version::jsonb->$2 = $3",
        )
        .bind(link)
        .bind(UNREAD)
        .bind(mark)
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// One pull's answer from Todoist.
pub(super) struct Reading {
    /// The database's time just before the request.
    since: DateTime<Utc>,
    /// The same just after the answer.
    answered: DateTime<Utc>,
    /// It has everything, not only what changed since the last pull.
    full: bool,
    /// The last sync before this one, when the answer has everything again.
    already: Option<NaiveDateTime>,
    /// [`inbox_id`], once an item needs it.
    inbox: OnceCell<String>,
    /// The next pull must read the same changes again.
    again: AtomicBool,
}

impl Reading {
    pub(super) fn new(since: DateTime<Utc>) -> Self {
        Self {
            since,
            answered: since,
            full: false,
            already: None,
            inbox: OnceCell::new(),
            again: AtomicBool::new(false),
        }
    }

    /// Whether a pull has nothing to write of a linked record: Todoist has it
    /// as it was last known here, or another push or pull of it makes this
    /// answer too old, and then the next pull reads it. The record is locked, and
    /// `link` is read again.
    async fn skips(
        &self,
        conn: &mut PgConnection,
        connection: &Connection,
        link: &mut Link,
        remote: &Value,
    ) -> Result<bool, Error> {
        let given_up = self.awaits(conn, connection, link).await?;
        let known = known(link.external_version.as_deref());
        let theirs = digests(&remote_fields(remote))?;
        if theirs
            .iter()
            .all(|(field, now)| known.get(field) == Some(now))
        {
            if !given_up.is_empty() {
                sqlx::query(
                    "UPDATE sync_links SET external_fields = external_fields - $2 WHERE id = $1",
                )
                .bind(link.id)
                .bind(given_up)
                .execute(conn)
                .await?;
            }
            return Ok(true);
        }
        // A link from before digests were kept. `last_synced_at` is from the
        // end of a sync, which can take minutes.
        if link.external_fields.is_none()
            && let Some((synced, updated)) = self.already.zip(moment(remote.get("updated_at")))
            && updated.naive_utc() < synced - TimeDelta::minutes(10)
        {
            return Ok(true);
        }
        let outdated = [PUSHED_AT, PULLED_AT]
            .iter()
            .any(|at| moment(known.get(*at)).is_some_and(|at| at > self.since));
        if outdated {
            self.unread(conn, link).await?;
        }
        Ok(outdated)
    }

    /// Has the next pull read the record again while a push that sent one of its
    /// fields waits for an answer. After this pull's token, the answer to a
    /// retry would lack the record. After an answer with everything, which each
    /// pull would then ask for again, it is noted as [`UNREAD`] instead. Once the
    /// last retry has failed, the base loses the commands of such fields, which
    /// this returns.
    async fn awaits(
        &self,
        conn: &mut PgConnection,
        connection: &Connection,
        link: &mut Link,
    ) -> Result<Vec<String>, sqlx::Error> {
        // Before the link is read, which then has what a push has saved that is
        // no longer queued.
        let waits = queued(conn, connection.id, link.record_id, "updated", false).await?;
        if let Some((version, fields)) =
            sqlx::query_as("SELECT external_version, external_fields FROM sync_links WHERE id = $1")
                .bind(link.id)
                .fetch_optional(&mut *conn)
                .await?
        {
            (link.external_version, link.external_fields) = (version, fields);
        }
        let sent: &[&str] = match link.record_type.as_str() {
            "Project" => &["name"],
            _ => &["content", "description", "priority", "due", "checked"],
        };
        let unanswered = link
            .external_fields
            .as_ref()
            .is_none_or(|base| sent.iter().any(|field| !base[field].is_string()));
        if waits {
            if unanswered {
                self.unread(conn, link).await?;
            }
            return Ok(Vec::new());
        }
        let mut given_up = Vec::new();
        if let Some(Value::Object(base)) = &mut link.external_fields {
            base.retain(|field, at| {
                if at.is_object() {
                    given_up.push(field.clone());
                }
                !at.is_object()
            });
        }
        Ok(given_up)
    }

    /// Whether a record that was deleted here was restored in Todoist. Its link
    /// is then gone. Only an answer to a request made after Todoist confirmed
    /// the delete can tell.
    async fn restored(
        &self,
        conn: &mut PgConnection,
        connection: &Connection,
        link: &Link,
    ) -> Result<bool, sqlx::Error> {
        let ended = link.record_id == link.id;
        let deleting =
            ended || queued(conn, connection.id, link.record_id, "deleted", false).await?;
        let restored = sqlx::query(
            "DELETE FROM sync_links WHERE id = $1 AND record_id = id AND updated_at < $2",
        )
        .bind(link.id)
        .bind(self.since.naive_utc())
        .execute(&mut *conn)
        .await?
        .rows_affected()
            == 1;
        if deleting && !restored {
            self.unread(conn, link).await?;
        }
        Ok(restored)
    }

    /// Has a pull read the record again, once no push of it waits. After an answer
    /// with everything the old cursor may have expired, so the record is noted.
    async fn unread(&self, conn: &mut PgConnection, link: &Link) -> Result<(), sqlx::Error> {
        if !self.full {
            self.again.store(true, Ordering::Relaxed);
            return Ok(());
        }
        sqlx::query(
            "UPDATE sync_links SET external_version = (COALESCE(external_version, '{}')::jsonb \
             || jsonb_build_object($2::text, clock_timestamp()))::text WHERE id = $1",
        )
        .bind(link.id)
        .bind(UNREAD)
        .execute(conn)
        .await?;
        Ok(())
    }
}

/// When a push's answer was saved.
const PUSHED_AT: &str = "pushed_at";
/// When the answer that a pull wrote came.
const PULLED_AT: &str = "pulled_at";
/// When a pull that read everything left the record for [`read_unread`].
const UNREAD: &str = "unread";

fn moment(at: Option<&Value>) -> Option<DateTime<Utc>> {
    let at = DateTime::parse_from_rfc3339(at?.as_str()?).ok()?;
    Some(at.to_utc())
}

/// The database's time.
async fn clock(pool: &PgPool) -> Result<DateTime<Utc>, sqlx::Error> {
    sqlx::query_scalar("SELECT clock_timestamp()")
        .fetch_one(pool)
        .await
}

/// The fields of Todoist's record that a pull reads, by the names that commands
/// have for them.
fn remote_fields(remote: &Value) -> Map<String, Value> {
    let mut fields = args(
        &[
            "content",
            "description",
            "project_id",
            "priority",
            "checked",
            "name",
            "is_archived",
            "parent_id",
        ]
        .map(|field| (field, remote[field].clone())),
    );
    fields.insert("due".into(), remote["due"]["date"].clone());
    fields
}

/// A link's `external_version`: the digests of [`remote_fields`] as Todoist had
/// them when they were last pulled or pushed, and when that was.
fn known(version: Option<&str>) -> Map<String, Value> {
    version
        .and_then(|version| serde_json::from_str(version).ok())
        .unwrap_or_default()
}

fn gone(link: &Link) -> bool {
    known(link.external_version.as_deref()).contains_key(GONE)
}

async fn save_known(
    conn: &mut PgConnection,
    link: Uuid,
    known: Map<String, Value>,
    pulled: Option<DateTime<Utc>>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE sync_links SET external_version = ($2::jsonb || \
         jsonb_build_object($3::text, COALESCE($4, clock_timestamp())) || \
         COALESCE((SELECT jsonb_object_agg(key, value) FROM jsonb_each(external_version::jsonb) \
         WHERE key = ANY($5)), '{}'))::text WHERE id = $1",
    )
    .bind(link)
    .bind(Value::Object(known))
    .bind(if pulled.is_some() {
        PULLED_AT
    } else {
        PUSHED_AT
    })
    .bind(pulled)
    .bind(vec![UNREAD, GONE])
    .execute(conn)
    .await?;
    Ok(())
}

/// What the command sets, by the names in [`remote_fields`].
fn set_by(command: &Value) -> Map<String, Value> {
    match command["type"].as_str() {
        Some("item_close") => args(&[("checked", json!(true))]),
        Some("item_uncomplete") => args(&[("checked", json!(false))]),
        _ => {
            let mut fields = remote_fields(&command["args"]);
            fields.retain(|field, _| command["args"].get(field).is_some());
            fields
        }
    }
}

/// The record that a link has as `external_id`, when the answer has it.
fn remote_of<'a>(answer: &'a Map<String, Value>, external_id: &str) -> Option<&'a Value> {
    let (kind, id) = external_id.split_once(':')?;
    array(answer.get(&format!("{kind}s")))
        .into_iter()
        .find(|remote| text(remote.get("id")) == id)
}

/// The digests of a record in the answer to the commands. A field that they
/// set is null, which is no digest, unless it has what was sent: completing a
/// repeating task leaves it open, and a retry can find a later change. The next
/// pull then writes it.
fn answered(
    answer: &Map<String, Value>,
    external_id: &str,
    commands: &[Value],
) -> Result<Map<String, Value>, Error> {
    let remote = remote_of(answer, external_id)
        .map(remote_fields)
        .unwrap_or_default();
    let mut theirs = digests(&remote)?;
    for (field, sent) in commands.iter().flat_map(set_by) {
        if remote.get(&field) != Some(&sent) {
            theirs.insert(field, Value::Null);
        }
    }
    Ok(theirs)
}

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

/// Those of [`task_fields`] and [`project_fields`] that Todoist isn't told of,
/// or not in every case.
const UNSENT: [&str; 3] = ["project", "due_on", "archived"];

/// The name in [`remote_fields`] of the field that a pull writes to `field`.
fn remote_name(field: &str) -> &str {
    match field {
        "due_on" => "due",
        "project" => "project_id",
        "archived" => "is_archived",
        same => same,
    }
}

/// A keyed digest of each field. A link's `external_fields`, its base, has
/// those of what is here and in Todoist alike. A field that differs from it was
/// edited here. One that it lacks may have been sent, but no answer came; when
/// [`updates`] sent it, the base has its command instead of a digest.
fn digests(fields: &Map<String, Value>) -> Result<Map<String, Value>, Error> {
    let digest = |(field, value): (&String, &Value)| {
        let digest = digest(field, value)?;
        Ok((field.clone(), json!(digest)))
    };
    fields.iter().map(digest).collect()
}

fn digest(field: &str, value: &Value) -> Result<String, Error> {
    let digest = key_ring::seal(&["todoist field", field, &value.to_string()])?;
    Ok(digest)
}

/// The link's base. One from before every link had it is made from the change
/// log: `ours` without what was edited here since Todoist was last told, or
/// last wrote it.
async fn base(
    conn: &mut PgConnection,
    link: &Link,
    ours: &Map<String, Value>,
) -> Result<Value, Error> {
    if let Some(base) = &link.external_fields {
        return Ok(base.clone());
    }
    // `pushed_at` isn't kept for projects, so the push itself has to be there.
    let edited: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT field FROM sync_links l \
         JOIN changes c ON c.account_id = l.account_id AND c.record_id = l.record_id \
         AND c.record_type = l.record_type AND c.created_at > l.created_at \
         CROSS JOIN unnest(c.fields) field \
         WHERE l.id = $1 AND c.id > COALESCE((SELECT max(t.id) FROM changes t \
         WHERE t.account_id = l.account_id AND t.record_id = l.record_id \
         AND t.origin = 'sync' AND t.client = $2), 0) \
         AND (field IN ('project_id', 'archived_at') OR CASE l.record_type \
         WHEN 'Task' THEN c.created_at > COALESCE(l.pushed_at, l.created_at) \
         ELSE EXISTS (SELECT 1 FROM queue_jobs q WHERE q.kind = $3 \
         AND q.args->>'connection_id' = l.connection_id::text \
         AND q.args->>'record_id' = l.record_id::text \
         AND q.created_at BETWEEN c.created_at AND c.created_at + interval '1 minute') END)",
    )
    .bind(link.id)
    .bind(KEY)
    .bind(jobs::PUSH)
    .fetch_all(conn)
    .await?;
    let mut base = digests(ours)?;
    for field in &edited {
        for name in logged(field) {
            base.remove(name);
        }
    }
    Ok(Value::Object(base))
}

/// The names in [`task_fields`] or [`project_fields`] of a field in the change
/// log.
fn logged(field: &str) -> Vec<&str> {
    match field {
        "title" => vec!["content"],
        "notes" => vec!["description"],
        "status" => vec!["checked"],
        "scheduled_at" | "due_on" => vec!["due", "due_on"],
        "project_id" => vec!["project"],
        "archived_at" => vec!["archived"],
        same => vec![same],
    }
}

/// The last change in the log of each field of a linked record, by its name
/// there too.
async fn last_edits(conn: &mut PgConnection, link: &Link) -> Result<Map<String, Value>, Error> {
    let changes: Vec<(String, i64)> = sqlx::query_as(
        "SELECT field, max(c.id) FROM sync_links l \
         JOIN changes c ON c.account_id = l.account_id AND c.record_id = l.record_id \
         AND c.record_type = l.record_type CROSS JOIN unnest(c.fields) field \
         WHERE l.id = $1 GROUP BY field ORDER BY 2",
    )
    .bind(link.id)
    .fetch_all(conn)
    .await?;
    let mut last = Map::new();
    for (field, change) in &changes {
        last.insert(field.clone(), json!(change));
        for name in logged(field) {
            last.insert(name.into(), json!(change));
        }
    }
    Ok(last)
}

/// The change that finished the task, when only the one after it made it won't
/// do. Todoist knows both as one finish.
async fn finish_before(conn: &mut PgConnection, link: &Link) -> Result<Option<i64>, sqlx::Error> {
    let before: Option<(i64, bool)> = sqlx::query_as(
        "SELECT c.id, c.finished FROM sync_links l \
         JOIN changes c ON c.account_id = l.account_id AND c.record_id = l.record_id \
         AND c.record_type = l.record_type \
         WHERE l.id = $1 AND 'status' = ANY(c.fields) ORDER BY c.id DESC OFFSET 1 LIMIT 1",
    )
    .bind(link.id)
    .fetch_optional(conn)
    .await?;
    Ok(before.filter(|(_, finished)| *finished).map(|(id, _)| id))
}

/// Whether the status changed at most once after the change `sent`, up to
/// `edit`. A task that was closed at both wasn't open between.
async fn stayed(
    conn: &mut PgConnection,
    link: &Link,
    sent: &Value,
    edit: &Value,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(*) < 2 FROM sync_links l \
         JOIN changes c ON c.account_id = l.account_id AND c.record_id = l.record_id \
         AND c.record_type = l.record_type \
         WHERE l.id = $1 AND 'status' = ANY(c.fields) AND c.id > $2 AND c.id <= $3",
    )
    .bind(link.id)
    .bind(sent.as_i64().unwrap_or(0))
    .bind(edit.as_i64().unwrap_or(0))
    .fetch_one(conn)
    .await
}

/// The fields of `ours` that were edited here since `base`.
fn edited(base: &Value, ours: &Map<String, Value>) -> Result<Vec<String>, Error> {
    let ours = digests(ours)?;
    let new = ours.into_iter().filter(|(field, now)| base[field] != *now);
    Ok(new.map(|(field, _)| field).collect())
}

/// The fields that a pull of `theirs` must not write: those that didn't change
/// in Todoist, and the edits here.
fn kept(
    link: &Link,
    base: &Value,
    remote: &Value,
    ours: &Map<String, Value>,
    theirs: &Map<String, Value>,
) -> Result<Vec<String>, Error> {
    let known = known(link.external_version.as_deref());
    let now = digests(&remote_fields(remote))?;
    let edited = edited(base, ours)?;
    let has = |name: &str| edited.iter().any(|field| field == name);
    let mut kept: Vec<String> = ours.keys().cloned().collect();
    kept.retain(|field| {
        let name = remote_name(field);
        ours[field] != theirs[field]
            && (known.get(name) == now.get(name) || has(field) || (field == "due_on" && has(name)))
    });
    Ok(kept)
}

/// Saves the base after a pull that `saved` the record. The `kept` edits are
/// still to be sent.
async fn rebase(
    conn: &mut PgConnection,
    link: Uuid,
    base: &Value,
    kept: &[String],
    theirs: &Map<String, Value>,
    saved: &Map<String, Value>,
) -> Result<(), Error> {
    let mut now = digests(saved)?;
    let theirs = digests(theirs)?;
    for field in kept {
        if UNSENT.contains(&field.as_str()) || base[field] == now[field] {
            continue;
        }
        match base.get(field) {
            Some(Value::String(_)) => now.insert(field.clone(), theirs[field].clone()),
            Some(command) => now.insert(field.clone(), command.clone()),
            None => now.remove(field),
        };
    }
    sqlx::query("UPDATE sync_links SET external_fields = $2 WHERE id = $1")
        .bind(link)
        .bind(Value::Object(now))
        .execute(conn)
        .await?;
    Ok(())
}

/// Sends the `edits` of a record, and notes in the link's base that Todoist has
/// them. Until then the base has what is `unanswered`.
async fn send_edits(
    pool: &PgPool,
    connection: &Connection,
    link: &Link,
    base: Value,
    edits: &Map<String, Value>,
    (commands, unanswered): (Vec<Value>, Map<String, Value>),
) -> Result<(), Error> {
    if edits.is_empty() {
        return Ok(());
    }
    // Without its answer, it isn't known what Todoist has in these fields.
    let fields: Vec<&String> = edits.keys().collect();
    sqlx::query(
        "UPDATE sync_links SET external_fields = (COALESCE(external_fields, $2) - $3) || $4 \
         WHERE id = $1",
    )
    .bind(link.id)
    .bind(base)
    .bind(fields)
    .bind(Value::Object(unanswered))
    .execute(pool)
    .await?;
    run(pool, connection, link, commands, digests(edits)?).await
}

/// Ends the link of a record that is deleted here and now in Todoist. The row
/// stays for a day without its record, so that a pull that read the record
/// before doesn't take it for new. The time is the database's, as
/// [`Reading::since`].
async fn end_link(conn: &mut PgConnection, link: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE sync_links SET record_id = id, \
         updated_at = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = $1",
    )
    .bind(link)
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

/// The link of what a pull has read. Without one the connection is
/// locked, so that another pull or an add doesn't link it too, and the record
/// that it was before a disconnect is linked again. What was edited here since
/// is then sent.
async fn link_of(
    conn: &mut PgConnection,
    connection: &Connection,
    external_id: &str,
) -> Result<Option<Link>, sqlx::Error> {
    let link = Link::by_external(conn, connection.id, external_id).await?;
    if link.is_some() {
        return Ok(link);
    }
    lock(conn, connection).await?;
    if let Some(link) = Link::by_external(conn, connection.id, external_id).await? {
        return Ok(Some(link));
    }
    let Some((link, ended)) = Link::again(conn, connection, external_id).await? else {
        return Ok(None);
    };
    let edited: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND updated_at > $2) \
         OR EXISTS (SELECT 1 FROM projects WHERE id = $1 AND updated_at > $2)",
    )
    .bind(link.record_id)
    .bind(ended)
    .fetch_one(&mut *conn)
    .await?;
    if edited {
        let (kind, id) = (&link.record_type, link.record_id);
        push_again(conn, connection, kind, id, "updated").await?;
    }
    Ok(Some(link))
}

/// Locks the connection until the transaction ends. A disconnect locks it before
/// the links too, so a transaction that locks more than one link starts with this.
async fn lock(conn: &mut PgConnection, connection: &Connection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM connections WHERE id = $1 FOR NO KEY UPDATE")
        .bind(connection.id)
        .execute(conn)
        .await?;
    Ok(())
}

/// In a task's `external_version`: Todoist deleted the task with its project,
/// and whether it was in that project here as well.
const GONE: &str = "gone";

/// Notes on the tasks that Todoist had in a deleted project that they are gone
/// there. They stay here, without a project, which is then no edit. They are locked
/// with those the project has here, before their links, as [`apply_item`] does.
async fn project_gone(
    conn: &mut PgConnection,
    connection: &Connection,
    external_id: &str,
    project: Uuid,
) -> Result<(), Error> {
    let within = within(external_id)?;
    sqlx::query(
        "SELECT 1 FROM tasks WHERE project_id = $3 OR id IN (SELECT record_id FROM sync_links \
         WHERE connection_id = $1 AND record_type = 'Task' AND strpos(external_version, $2) > 0) \
         ORDER BY id FOR UPDATE",
    )
    .bind(connection.id)
    .bind(&within)
    .bind(project)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE sync_links SET external_version = (external_version::jsonb || jsonb_build_object(\
         $4::text, COALESCE(external_fields->>'project' = $3, false)))::text, \
         external_fields = CASE WHEN external_fields->>'project' = $3 \
         THEN external_fields || jsonb_build_object('project', $5::text) ELSE external_fields END \
         WHERE connection_id = $1 AND record_type = 'Task' AND strpos(external_version, $2) > 0",
    )
    .bind(connection.id)
    .bind(&within)
    .bind(digest("project", &json!(project))?)
    .bind(GONE)
    .bind(digest("project", &Value::Null)?)
    .execute(conn)
    .await?;
    Ok(())
}

/// The digest that the `external_version` of each task in the project has.
fn within(project_external: &str) -> Result<String, Error> {
    digest(
        "project_id",
        &json!(project_external.trim_start_matches("project:")),
    )
}

/// Puts the tasks that went with a project back in it, now that the member has
/// restored it in Todoist as `project`, and sends what was edited since. One that
/// was put in another project here stays there.
async fn project_back(
    conn: &mut PgConnection,
    changes: &mut Changes,
    connection: &Connection,
    external_id: &str,
    project: Uuid,
) -> Result<(), Error> {
    let gone: Vec<(Uuid, Uuid, bool)> = sqlx::query_as(
        "SELECT l.id, t.id, t.project_id IS NULL AND (l.external_version::jsonb->>$3)::boolean \
         FROM sync_links l JOIN tasks t ON t.id = l.record_id \
         WHERE l.connection_id = $1 AND l.record_type = 'Task' \
         AND strpos(l.external_version, $2) > 0 AND l.external_version::jsonb ? $3 \
         ORDER BY t.id FOR UPDATE OF t",
    )
    .bind(connection.id)
    .bind(within(external_id)?)
    .bind(GONE)
    .fetch_all(&mut *conn)
    .await?;
    for (link, task, returns) in gone {
        if returns {
            sqlx::query("UPDATE tasks SET project_id = $2, updated_at = $3 WHERE id = $1")
                .bind(task)
                .bind(project)
                .bind(time::now())
                .execute(&mut *conn)
                .await?;
            changes.updated("Task", task);
            changes.changed_fields("Task", task, &["project_id"]);
            sqlx::query(
                "UPDATE sync_links SET external_fields = \
                 external_fields || jsonb_build_object('project', $2::text) WHERE id = $1",
            )
            .bind(link)
            .bind(digest("project", &json!(project))?)
            .execute(&mut *conn)
            .await?;
        }
        task_back(conn, connection, link, task).await?;
    }
    Ok(())
}

/// Todoist has the task: if it was gone, sends what was edited here since.
async fn task_back(
    conn: &mut PgConnection,
    connection: &Connection,
    link: Uuid,
    task: Uuid,
) -> Result<(), sqlx::Error> {
    let was_gone = sqlx::query(
        "UPDATE sync_links SET external_version = (external_version::jsonb - $2)::text \
         WHERE id = $1 AND external_version::jsonb ? $2",
    )
    .bind(link)
    .bind(GONE)
    .execute(&mut *conn)
    .await?
    .rows_affected()
        == 1;
    if !was_gone {
        return Ok(());
    }
    push_again(conn, connection, "Task", task, "updated").await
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
    let mut link = link_of(&mut tx, connection, &external_id).await?;
    let existing = match &link {
        Some(link) => link
            .record(&mut tx)
            .await?
            .filter(|(kind, _)| *kind == "Project")
            .map(|(_, id)| id),
        None => None,
    };
    let deleted = truthy(remote.get("is_deleted"));
    if deleted || existing.is_none() {
        // The links of its tasks are written too.
        lock(&mut tx, connection).await?;
    }
    if deleted {
        if let Some(id) = existing {
            project_gone(&mut tx, connection, &external_id, id).await?;
            let hidden = identity::merged_into(&mut tx, ws.account_id, PROJECT, &[id]).await?;
            // One that was merged stays for Undo, which adds it there again.
            if hidden.is_empty() {
                identity::separate(&mut tx, &mut changes, id).await?;
                let group = identity::group(&mut tx, ws.account_id, PROJECT, id).await?;
                sqlx::query("UPDATE tasks SET project_id = NULL WHERE project_id = $1")
                    .bind(id)
                    .execute(&mut *tx)
                    .await?;
                identity::forget(&mut tx, ws.account_id, PROJECT, id, &group, None).await?;
                sqlx::query("DELETE FROM projects WHERE id = ANY($1)")
                    .bind(&group)
                    .execute(&mut *tx)
                    .await?;
                for id in group {
                    changes.deleted("Project", id);
                }
            }
            Link::destroy_for(&mut tx, "Project", id).await?;
        }
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(pool);
        return Ok(());
    }
    if let Some(old) = &mut link {
        if existing.is_some() {
            sqlx::query("SELECT 1 FROM projects WHERE id = $1 FOR UPDATE")
                .bind(existing)
                .execute(&mut *tx)
                .await?;
            if reading.skips(&mut tx, connection, old, remote).await? {
                tx.commit().await?;
                return Ok(());
            }
        } else if reading.restored(&mut tx, connection, old).await? {
            link = None;
        } else {
            // Deleted here, also when Todoist is still to be told.
            tx.commit().await?;
            return Ok(());
        }
    }
    let mut name = truncate(&text(remote.get("name")), 80);
    if params::blank(&name) {
        return Err(Error::Api(params::invalid(&["Name can't be blank".into()])));
    }
    let mut archived = truthy(remote.get("is_archived"));
    let theirs = project_fields(&name, archived);
    let (mut before, mut kept_here) = (Value::Null, Vec::new());
    if let Some(link) = &link
        && let Some((our_name, our_archived)) = sqlx::query_as::<_, (String, bool)>(
            "SELECT name, archived_at IS NOT NULL FROM projects WHERE id = $1",
        )
        .bind(existing)
        .fetch_optional(&mut *tx)
        .await?
    {
        let ours = project_fields(&our_name, our_archived);
        before = base(&mut tx, link, &ours).await?;
        kept_here = kept(link, &before, remote, &ours, &theirs)?;
        for field in &kept_here {
            match field.as_str() {
                "name" => name = our_name.clone(),
                _ => archived = our_archived,
            }
        }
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
            project_back(&mut tx, &mut changes, connection, &external_id, id).await?;
            id
        }
    };
    let link = match &link {
        Some(link) => link.id,
        None => Link::create(&mut tx, connection, "Project", id, &external_id, true).await?,
    };
    let saved = project_fields(&name, archived);
    rebase(&mut tx, link, &before, &kept_here, &theirs, &saved).await?;
    let theirs = digests(&remote_fields(remote))?;
    save_known(&mut tx, link, theirs, Some(reading.answered)).await?;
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
    let mut link = link_of(&mut tx, connection, &external_id).await?;
    let before = match &link {
        Some(link) if link.record_type == "Task" => {
            if truthy(remote.get("is_deleted")) {
                tasks::lock_to_destroy(&mut tx, ws.account_id, link.record_id).await?;
            }
            tasks::find_for_update(&mut tx, ws, &link.record_id.to_string())
                .await
                .ok()
        }
        _ => None,
    };
    let project_external = format!("project:{}", text(remote.get("project_id")));
    let project_link = Link::by_external(&mut tx, connection.id, &project_external).await?;
    let project = match &project_link {
        Some(project_link) => project_link
            .record(&mut tx)
            .await?
            .filter(|(kind, _)| *kind == "Project")
            .map(|(_, id)| id),
        None => None,
    };
    let project = match project {
        Some(id) => identity::project_for_task(&mut tx, ws.account_id, id).await?,
        None => None,
    };
    let project_deleted = project_link.is_some() && project.is_none();
    if truthy(remote.get("is_deleted")) {
        // Todoist deletes a project's tasks with it. One deleted here leaves them.
        if project_deleted && let Some(link) = &link {
            sqlx::query(
                "UPDATE sync_links SET external_version = (jsonb_build_object($2::text, false) \
                 || COALESCE(external_version, '{}')::jsonb)::text WHERE id = $1",
            )
            .bind(link.id)
            .bind(GONE)
            .execute(&mut *tx)
            .await?;
        }
        if let Some(task) = before.as_ref().filter(|_| !project_deleted) {
            deleted_items::keep(&mut tx, &mut changes, deleted_items::TASK, task.id).await?;
            tasks::destroy_task(&mut tx, &mut changes, task.id).await?;
            Link::destroy_for(&mut tx, "Task", task.id).await?;
        }
        let events = changes.save(&mut tx).await?;
        tx.commit().await?;
        events.send(pool);
        return Ok(());
    }
    if let Some(old) = &mut link {
        if before.is_some() {
            if !project_deleted {
                task_back(&mut tx, connection, old.id, old.record_id).await?;
            }
            if reading.skips(&mut tx, connection, old, remote).await? {
                tx.commit().await?;
                return Ok(());
            }
        } else if reading.restored(&mut tx, connection, old).await? {
            link = None;
        } else {
            // Deleted here, also when Todoist is still to be told.
            tx.commit().await?;
            return Ok(());
        }
    }
    let mut task = before.clone().unwrap_or_else(Stored::new);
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
    let timed = due.as_deref().filter(|d| d.len() > 10);
    if let Some(due) = timed {
        task.f.scheduled_at = time::parse_time(due, ws.zone);
    } else if due.is_none() {
        task.f.scheduled_at = None;
    }
    // Todoist has no deadline beside the time, so one here stays with its time.
    let same_time = timed.is_some()
        && before
            .as_ref()
            .is_some_and(|before| before.f.scheduled_at == task.f.scheduled_at);
    if !same_time {
        task.f.due_on = due
            .as_deref()
            .and_then(|d| time::parse_date(d.get(..10).unwrap_or(d)));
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
    let (mut old, mut kept_here) = (Value::Null, Vec::new());
    if let Some((link, before)) = link.as_ref().zip(before.as_ref()) {
        let ours = task_fields(before);
        old = base(&mut tx, link, &ours).await?;
        if before.f.project_id.is_none() && deleted_from(&mut tx, connection, &old).await? {
            // As in `project_gone`, which is still to come.
            old["project"] = json!(digest("project", &Value::Null)?);
        }
        kept_here = kept(link, &old, remote, &ours, &theirs)?;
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
    let link = match &link {
        Some(link) => link.id,
        None => Link::create(&mut tx, connection, "Task", saved.id, &external_id, true).await?,
    };
    rebase(
        &mut tx,
        link,
        &old,
        &kept_here,
        &theirs,
        &task_fields(&saved),
    )
    .await?;
    let theirs = digests(&remote_fields(remote))?;
    save_known(&mut tx, link, theirs, Some(reading.answered)).await?;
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

/// The id of the command of a `kind` that sends `what`, a change, the same in
/// every retry.
fn command_id(what: Uuid, kind: &str) -> Uuid {
    let hash = Sha256::new()
        .chain_update(what.as_bytes())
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

/// `Sync#run`: sends the commands for a linked record and notes what Todoist
/// then has in the fields they set, and the digests of what was `sent`. Another
/// field can have a change that is still to be pulled, and so can other
/// records: the sync token isn't kept.
async fn run(
    pool: &PgPool,
    connection: &Connection,
    link: &Link,
    commands: Vec<Value>,
    mut sent: Map<String, Value>,
) -> Result<(), Error> {
    let began = clock(pool).await?;
    let mut theirs = Map::new();
    if !commands.is_empty() {
        let kind = link.external_id.split(':').next().unwrap_or_default();
        let cursor = connection.cursor().unwrap_or("*");
        let answer = sync(connection, cursor, &[&format!("{kind}s")], &commands).await?;
        accepted(&answer)?;
        theirs = answered(&answer, &link.external_id, &commands)?;
        theirs.retain(|field, _| commands.iter().any(|c| set_by(c).contains_key(field)));
    }
    let mut tx = pool.begin().await?;
    let version: Option<Option<String>> =
        sqlx::query_scalar("SELECT external_version FROM sync_links WHERE id = $1 FOR UPDATE")
            .bind(link.id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some(version) = version else {
        return Ok(());
    };
    let mut now = known(version.as_deref());
    // A pull that was answered since can have seen a later change there.
    if moment(now.get(PULLED_AT)).is_some_and(|at| at >= began) {
        theirs.values_mut().for_each(|digest| *digest = Value::Null);
    }
    now.extend(theirs);
    // Until a pull has read the field, only the base tells that ours is an edit.
    sent.retain(|field, _| {
        !UNSENT.contains(&field.as_str()) || now.contains_key(remote_name(field))
    });
    sqlx::query("UPDATE sync_links SET external_fields = external_fields || $2 WHERE id = $1")
        .bind(link.id)
        .bind(Value::Object(sent))
        .execute(&mut *tx)
        .await?;
    if !commands.is_empty() {
        save_known(&mut tx, link.id, now, None).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Fails when Todoist rejected one of the commands.
fn accepted(response: &Map<String, Value>) -> Result<(), Error> {
    let failed = response
        .get("sync_status")
        .and_then(Value::as_object)
        .and_then(|statuses| statuses.values().find(|s| *s != "ok").cloned());
    if let Some(failed) = failed {
        let wait = asked_wait(failed.get("error_extra"));
        let shown = match failed {
            Value::String(s) => s,
            other => other.to_string(),
        };
        let message = format!("Todoist rejected a change: {shown}");
        return Err(match wait {
            Some(wait) => Error::Wait(message, wait),
            None => Error::Provider(message),
        });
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
/// changed since. `pulling` when a pull calls this, which has no push to send
/// what changed.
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
    if !fields.contains_key("project_id") {
        base.remove("project");
    }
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
    let commands = [add];
    let answer = sync(connection, cursor, &[&format!("{prefix}s")], &commands).await?;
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
    lock(&mut tx, connection).await?;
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
        if new.is_some() {
            let theirs = answered(&answer, &external_id, &commands)?;
            save_known(&mut tx, link, theirs, None).await?;
        }
        if !gone {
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
    Ok(claim.first && new.is_some())
}

/// Whether a push of the record is waiting or running, with `status` one that
/// also sends the status.
async fn queued(
    conn: &mut PgConnection,
    connection: Uuid,
    id: Uuid,
    action: &str,
    status: bool,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM queue_jobs WHERE kind = $1 AND failed_at IS NULL \
         AND args->>'connection_id' = $2 AND args->>'record_id' = $3 \
         AND args->>'action' = $4 AND (NOT $5 OR args->'changed' ? 'status'))",
    )
    .bind(jobs::PUSH)
    .bind(connection.to_string())
    .bind(id.to_string())
    .bind(action)
    .bind(status)
    .fetch_one(conn)
    .await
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
    if queued(conn, connection.id, id, action, action == "updated").await? {
        return Ok(());
    }
    let args = json!({ "account_id": connection.account_id, "record_type": record_type,
        "record_id": id, "action": action, "changed": ["status"], "connection_id": connection.id,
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

/// What Todoist is told of a new record, and the fields that are then alike
/// here; `None` when it is deleted here.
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
    // The first pull finds out which records Todoist has from before a disconnect,
    // and sends their edits.
    let may_have: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM past_sync_links p JOIN connections c \
         ON c.account_id = p.account_id AND c.provider = p.provider \
         WHERE c.id = $1 AND c.sync_cursor IS NULL AND p.record_type = $2 AND p.record_id = $3)",
    )
    .bind(connection.id)
    .bind(&pushed.record_type)
    .bind(pushed.record_id)
    .fetch_one(pool)
    .await?;
    if may_have {
        return Ok(None);
    }
    let (record_type, id) = (&pushed.record_type, pushed.record_id);
    if add(pool, ws, connection, record_type, id, false).await? {
        return Ok(None);
    }
    Ok(find().await?)
}

/// `item_close` moves a repeating task to its next date. Todoist doesn't say
/// that `item_complete` does.
fn status_command(task: &Stored) -> &'static str {
    if task.closed() {
        "item_close"
    } else {
        "item_uncomplete"
    }
}

/// The commands that send only these fields, and what the base notes of each
/// until the answer. A field goes again with the id of an earlier command that
/// got no answer, unless it was edited since: Todoist can have done that, and
/// have a later change by now. Any other id is for this content and these
/// `last` edits, as a retry can have a later one.
fn updates(
    pushed: &Pushed,
    kind: &str,
    fields: Map<String, Value>,
    id: &Value,
    base: &Value,
    last: &Map<String, Value>,
) -> Result<(Vec<Value>, Map<String, Value>), Error> {
    let now = digests(&fields)?;
    let edits: Map<String, Value> = fields
        .keys()
        .map(|field| (field.clone(), json!(last.get(field))))
        .collect();
    let content = Value::Object(fields.clone());
    let new = command_id(
        pushed.change_id,
        &format!("{kind} {id} {content} {}", json!(edits)),
    );
    let mut commands: Vec<Value> = Vec::new();
    let mut unanswered = Map::new();
    for (field, value) in fields {
        let sent = &base[&field];
        let again = sent["digest"] == now[&field] && sent["edit"] == edits[&field];
        let uuid = if again {
            sent["uuid"].clone()
        } else {
            json!(new)
        };
        unanswered.insert(
            field.clone(),
            json!({ "uuid": uuid, "digest": now[&field], "edit": edits[&field] }),
        );
        let at = commands.iter().position(|c| c["uuid"] == uuid);
        let at = at.unwrap_or_else(|| {
            commands.push(json!({ "type": kind, "uuid": uuid, "args": { "id": id } }));
            commands.len() - 1
        });
        commands[at]["args"][&field] = value;
    }
    Ok((commands, unanswered))
}

/// Whether the project that the task was in, by its link's `base`, is deleted
/// here and not yet in Todoist.
async fn deleted_from(
    conn: &mut PgConnection,
    connection: &Connection,
    base: &Value,
) -> Result<bool, Error> {
    let deleted: Vec<Uuid> = sqlx::query_scalar(
        "SELECT record_id FROM sync_links l WHERE connection_id = $1 \
         AND record_type = 'Project' AND record_id <> id \
         AND NOT EXISTS (SELECT 1 FROM projects WHERE id = l.record_id)",
    )
    .bind(connection.id)
    .fetch_all(conn)
    .await?;
    for project in deleted {
        if base["project"] == digest("project", &json!(project))? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The task's project, when a merge of two projects or its Undo put the task
/// there. Todoist isn't told of any other move.
async fn merged_project(
    conn: &mut PgConnection,
    ws: &Ws,
    task: &Stored,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT $3 FROM record_merges WHERE account_id = $1 AND record_type = $4 \
         AND $2 = ANY(task_ids) AND $3 = CASE WHEN undone_at IS NULL THEN into_id ELSE from_id END \
         LIMIT 1",
    )
    .bind(ws.account_id)
    .bind(task.id)
    .bind(task.f.project_id)
    .bind(PROJECT)
    .fetch_optional(conn)
    .await
}

/// Whether Todoist has the task under another one. It moves with that one,
/// and a move of its own would take it out from under it.
fn sub_item(link: &Link) -> Result<bool, Error> {
    let known = known(link.external_version.as_deref());
    let none = json!(digest("parent_id", &Value::Null)?);
    Ok(known.get("parent_id").is_some_and(|parent| *parent != none))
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
    let gone = gone(&link);
    if pushed.action == "deleted" {
        let delete = if gone {
            Vec::new()
        } else {
            vec![send("item_delete", args(&[("id", id)]))]
        };
        run(pool, &connection, &link, delete, Map::new()).await?;
        end_link(&mut conn, link.id).await?;
        return Ok(());
    }
    if gone {
        return Ok(());
    }
    // Both as of one moment: an edit after it has a push of its own.
    let mut tx = conn.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let mut last = last_edits(&mut tx, &link).await?;
    let edit = json!(last.get("checked"));
    let Ok(task) = tasks::find(&mut tx, ws, &pushed.record_id.to_string()).await else {
        return Ok(());
    };
    if task.f.status == Status::WontDo
        && let Some(finish) = finish_before(&mut tx, &link).await?
    {
        last.insert("checked".into(), json!(finish));
    }
    tx.commit().await?;
    if task.f.scheduled_at.is_some() {
        // Todoist isn't told of a deadline beside the time.
        last.insert("due".into(), json!(last.get("scheduled_at")));
    }
    let mut edits = task_fields(&task);
    let base = base(&mut conn, &link, &edits).await?;
    let edited = edited(&base, &edits)?;
    edits
        .retain(|field, _| edited.contains(field) && (field != "checked" || pushed.status_changed));
    if task.f.project_id.is_none() && deleted_from(&mut conn, &connection, &base).await? {
        // For `project_gone`, once Todoist has deleted the project.
        edits.remove("project");
    }
    let project = merged_project(&mut conn, ws, &task).await?;
    let target = match project {
        Some(_) if sub_item(&link)? => None,
        Some(id) => {
            let pushed = Pushed {
                record_type: PROJECT.into(),
                record_id: id,
                action: "updated".into(),
                status_changed: false,
                change_id: pushed.change_id,
            };
            // One that this adds has a link only now.
            linked(pool, ws, &connection, &pushed, true).await?;
            Link::for_record(&mut conn, connection.id, PROJECT, id).await?
        }
        None => None,
    };
    let target = match target {
        Some(project) => {
            let there = project
                .external_id
                .trim_start_matches("project:")
                .to_string();
            let known = known(link.external_version.as_deref());
            (known.get("project_id") != Some(&json!(digest("project_id", &json!(there))?)))
                .then_some(there)
        }
        None => None,
    };
    if target.is_some() {
        edits.insert("project".into(), json!(project));
    }
    let mut update = edits.clone();
    update.retain(|field, _| !UNSENT.contains(&field.as_str()));
    let checked = update.remove("checked");
    let (mut list, mut unanswered) = updates(pushed, "item_update", update, &id, &base, &last)?;
    if checked.is_some() {
        // One id in every push that sends this finish: completing a repeating task
        // twice would skip a day.
        let kind = status_command(&task);
        let mut status = match last.get("checked") {
            Some(edit) => command_id(link.id, &format!("{kind} {edit}")),
            None => command_id(pushed.change_id, kind),
        };
        // Won't do and then done, or the other way, is still the finish that got
        // no answer.
        let (sent, now) = (&base["checked"], digest("checked", &json!(task.closed()))?);
        if task.closed()
            && sent["digest"] == now
            && let Some(uuid) = sent["uuid"].as_str().and_then(|u| Uuid::parse_str(u).ok())
            && stayed(&mut conn, &link, &sent["edit"], &edit).await?
        {
            status = uuid;
        }
        unanswered.insert(
            "checked".into(),
            json!({ "uuid": status, "digest": now, "edit": edit }),
        );
        list.push(command(kind, status, args(&[("id", id.clone())])));
    }
    if let Some(there) = target {
        let place = args(&[("id", id), ("project_id", json!(there))]);
        list.push(send("item_move", place));
    }
    let sent = (list, unanswered);
    send_edits(pool, &connection, &link, base, &edits, sent).await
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
        run(pool, &connection, &link, vec![delete], Map::new()).await?;
        let mut tx = conn.begin().await?;
        lock(&mut tx, &connection).await?;
        project_gone(&mut tx, &connection, &link.external_id, link.record_id).await?;
        end_link(&mut tx, link.id).await?;
        tx.commit().await?;
        return Ok(());
    }
    let last = last_edits(&mut conn, &link).await?;
    let project: Option<(String, bool)> =
        sqlx::query_as("SELECT name, archived_at IS NOT NULL FROM projects WHERE id = $1")
            .bind(pushed.record_id)
            .fetch_optional(&mut *conn)
            .await?;
    let Some((name, archived)) = project else {
        return Ok(());
    };
    let mut edits = project_fields(&name, archived);
    let base = base(&mut conn, &link, &edits).await?;
    let edited = edited(&base, &edits)?;
    edits.retain(|field, _| edited.contains(field));
    let mut update = edits.clone();
    update.remove("archived");
    let sent = updates(pushed, "project_update", update, &id, &base, &last)?;
    send_edits(pool, &connection, &link, base, &edits, sent).await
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
