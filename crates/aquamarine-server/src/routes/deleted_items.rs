//! What a deleted task or event needs to come back, for 30 days: its own rows
//! and those that went with it, in `deleted_items`. Only the "Deleted" lines of
//! Activity offer it ([`offers`]), and only to the app. No list, search, count,
//! export, feed, sync or tool reads the table.
use std::collections::HashSet;

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::NaiveDateTime;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::collections::RESTORABLE;
use super::tasks::{self, Locks};
use super::workflow_conditions::ASSIGNABLE;
use super::{identity, sealed};
use crate::changes::{COLLECTION, Changes};
use crate::{ApiError, encryption, reminders, time};

pub(crate) const KEPT: chrono::TimeDelta = chrono::TimeDelta::days(30);
pub(crate) const TASK: &str = "Task";
pub(crate) const EVENT: &str = "CalendarEvent";

/// Keeps the task or event `id` and all that its delete, which follows, takes
/// with it. An event from a connected calendar is deleted there, so nothing is
/// kept of it.
pub(crate) async fn keep(
    conn: &mut PgConnection,
    changes: &mut Changes,
    record_type: &'static str,
    id: Uuid,
) -> Result<(), ApiError> {
    let account = changes.account();
    let mut task_ids = Vec::new();
    if record_type == TASK {
        tasks::lock_to_destroy(conn, account, id).await?;
        task_ids.push(id);
        task_ids.extend(tasks::below(conn, account, &[id]).await?);
        for task in &task_ids {
            reminders::withdraw_merged(conn, changes, *task).await?;
        }
    }
    let event_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM calendar_events WHERE account_id = $1 AND source = 'aquamarine' \
         AND CASE WHEN $2 = 'Task' THEN task_id = ANY($3) ELSE id = $4 OR series_id = $4 END \
         ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(record_type)
    .bind(&task_ids)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = task_ids.iter().chain(&event_ids).copied().collect();
    if !ids.contains(&id) {
        return Ok(());
    }
    let ink = "account_id = $3 AND (target_kind = 'task' AND target_id = ANY($1) \
               OR target_kind = 'event' AND target_id = ANY($2))";
    // Locked, so that a move to a new key that is being saved is waited for.
    sqlx::query(&format!(
        "SELECT 1 FROM ink WHERE {ink} ORDER BY id FOR UPDATE"
    ))
    .bind(&task_ids)
    .bind(&event_ids)
    .bind(account)
    .execute(&mut *conn)
    .await?;
    let kept: String = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object( \
           'tasks', (SELECT jsonb_agg(to_jsonb(t)) FROM tasks t WHERE id = ANY($1)), \
           'calendar_events', (SELECT jsonb_agg(to_jsonb(e)) FROM calendar_events e \
             WHERE id = ANY($2)), \
           'taggings', (SELECT jsonb_agg(to_jsonb(g)) FROM taggings g \
             WHERE taggable_type = 'Task' AND taggable_id = ANY($1) \
             OR taggable_type = 'CalendarEvent' AND taggable_id = ANY($2)), \
           'ink', (SELECT jsonb_agg(to_jsonb(i)) FROM ink i WHERE {ink}), \
           'follow_ups', (SELECT jsonb_agg(to_jsonb(f)) FROM follow_ups f \
             WHERE f.task_id = ANY($1)), \
           'focus', (SELECT jsonb_agg(jsonb_build_object('id', id, 'task', task_id)) \
             FROM focus_sessions WHERE task_id = ANY($1)), \
           'spawned', (SELECT jsonb_agg(jsonb_build_object('id', id, 'task', spawned_from_id)) \
             FROM tasks WHERE spawned_from_id = ANY($1) AND id <> ALL($1)), \
           'waiting', (SELECT jsonb_agg(jsonb_build_object('id', t.id, 'task', b)) \
             FROM tasks t, unnest(t.blocked_by) b \
             WHERE t.account_id = $3 AND t.blocked_by && $1 AND b = ANY($1) AND t.id <> ALL($1)) \
         )::text"
    ))
    .bind(&task_ids)
    .bind(&event_ids)
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    let table = if record_type == TASK {
        "tasks"
    } else {
        "calendar_events"
    };
    sqlx::query(&format!(
        "INSERT INTO deleted_items (id, account_id, record_type, record_ids, extension_id, data, \
         deleted_at) SELECT id, account_id, $2, $3, extension_id, $4, $5 FROM {table} WHERE id = $1 \
         ON CONFLICT (account_id, id) DO UPDATE SET record_ids = excluded.record_ids, \
         extension_id = excluded.extension_id, data = excluded.data, \
         deleted_at = excluded.deleted_at"
    ))
    .bind(id)
    .bind(record_type)
    .bind(&ids)
    .bind(encryption::encrypt(&kept)?)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Brings the deleted task or event `id` back under its id, with all that
/// [`keep`] kept, for `extension` only what it made. What it named and is gone
/// by now is left out, and answered by field name. One that is back already is
/// left as it is.
pub(crate) async fn restore(
    conn: &mut PgConnection,
    changes: &mut Changes,
    record_type: &'static str,
    id: &str,
    extension: Option<&str>,
) -> Result<LeftOut, ApiError> {
    let account = changes.account();
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    // Before the row, as a move to a new key takes them.
    sealed::hold_key(conn, account).await?;
    let data: Option<String> = sqlx::query_scalar(
        "DELETE FROM deleted_items WHERE id = $1 AND account_id = $2 AND record_type = $3 \
         AND ($4::text IS NULL OR extension_id = $4) RETURNING data",
    )
    .bind(id)
    .bind(account)
    .bind(record_type)
    .bind(extension)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(data) = data else {
        let table = if record_type == TASK {
            "tasks"
        } else {
            "calendar_events"
        };
        let back: bool = sqlx::query_scalar(&format!(
            "SELECT EXISTS (SELECT 1 FROM {table} WHERE id = $1 AND account_id = $2 \
             AND ($3::text IS NULL OR extension_id = $3))"
        ))
        .bind(id)
        .bind(account)
        .bind(extension)
        .fetch_one(&mut *conn)
        .await?;
        return if back {
            Ok(LeftOut::default())
        } else {
            Err(ApiError::new(
                StatusCode::NOT_FOUND,
                "This can't be brought back any more.",
            ))
        };
    };
    let mut kept: Value =
        serde_json::from_str(&encryption::decrypt(&data)?).map_err(|_| ApiError::internal())?;
    let mut left_out = LeftOut::default();
    for part in ERASED {
        left_out.note(part, kept["erased"][part] == true);
    }
    restore_tasks(conn, changes, id, &mut kept, &mut left_out).await?;
    restore_events(conn, changes, &mut kept, &mut left_out).await?;
    restore_attached(conn, changes, &mut kept, &mut left_out).await?;
    Ok(left_out)
}

/// What [`forget_collection`] takes out of a kept task, noted in its `erased`.
const ERASED: [&str; 2] = ["calendar_events", "handwriting"];

/// The names of the fields that came back empty, or with less than they had.
#[derive(Default)]
pub(crate) struct LeftOut(Vec<&'static str>);

impl LeftOut {
    fn note(&mut self, field: &'static str, left: bool) {
        if left && !self.0.contains(&field) {
            self.0.push(field);
        }
    }

    /// 204, or with something left out 200 and its names, for the app to tell.
    pub(crate) fn answer(self) -> Response {
        if self.0.is_empty() {
            StatusCode::NO_CONTENT.into_response()
        } else {
            Json(json!({ "left_out": self.0 })).into_response()
        }
    }
}

fn rows(kept: &mut Value, part: &str) -> Vec<Value> {
    match kept[part].take() {
        Value::Array(rows) => rows,
        _ => Vec::new(),
    }
}

fn uuid(value: &Value) -> Option<Uuid> {
    Uuid::parse_str(value.as_str()?).ok()
}

/// The ids in `rows` at `field`, also in a list.
fn ids(rows: &[Value], field: &str) -> Vec<Uuid> {
    rows.iter()
        .flat_map(|row| match &row[field] {
            Value::Array(ids) => ids.iter().filter_map(uuid).collect(),
            id => uuid(id).into_iter().collect::<Vec<_>>(),
        })
        .collect()
}

/// Those of `ids` that `sql` finds, with `$1` the workspace and `$2` the ids.
async fn found(
    conn: &mut PgConnection,
    account: Uuid,
    sql: &str,
    ids: Vec<Uuid>,
) -> Result<HashSet<Uuid>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(HashSet::new());
    }
    let found: Vec<Uuid> = sqlx::query_scalar(sql)
        .bind(account)
        .bind(ids)
        .fetch_all(conn)
        .await?;
    Ok(found.into_iter().collect())
}

/// Clears `field` of the rows where it names none of `there`; whether it did.
fn clear_gone(rows: &mut [Value], field: &str, there: &HashSet<Uuid>) -> bool {
    let mut cleared = false;
    for row in rows {
        if !uuid(&row[field]).is_some_and(|id| there.contains(&id)) {
            cleared |= !row[field].is_null();
            row[field] = Value::Null;
        }
    }
    cleared
}

/// Inserts `rows` into `table` and answers the ids of those that weren't there.
/// A column that the table got since has its default. Refused when another
/// workspace has one of the ids by now, so that nothing kept is lost.
async fn insert(
    conn: &mut PgConnection,
    account: Uuid,
    table: &'static str,
    rows: Vec<Value>,
) -> Result<Vec<Uuid>, ApiError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let sent = ids(&rows, "id");
    let rows = Value::Array(rows);
    let columns: String = sqlx::query_scalar(
        "SELECT string_agg(quote_ident(attname), ', ') FROM pg_attribute \
         WHERE attrelid = $1::text::regclass AND attnum > 0 AND NOT attisdropped \
         AND jsonb_exists($2 -> 0, attname::text)",
    )
    .bind(table)
    .bind(&rows)
    .fetch_one(&mut *conn)
    .await?;
    let made: Vec<Uuid> = sqlx::query_scalar(&format!(
        "INSERT INTO {table} ({columns}) SELECT {columns} \
         FROM jsonb_populate_recordset(NULL::{table}, $1) ON CONFLICT DO NOTHING RETURNING id"
    ))
    .bind(&rows)
    .fetch_all(&mut *conn)
    .await?;
    if made.len() < sent.len() {
        let taken: bool = sqlx::query_scalar(&format!(
            "SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ANY($1) AND account_id <> $2)"
        ))
        .bind(&sent)
        .bind(account)
        .fetch_one(&mut *conn)
        .await?;
        if taken {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "a record with that id already exists",
            ));
        }
    }
    Ok(made)
}

/// Keeps the mark of a service's text that a row had from the series or the
/// task it came from, and stamps it as saved now.
async fn settle(
    conn: &mut PgConnection,
    table: &'static str,
    made: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE {table} t SET updated_at = $2, outside_from = COALESCE(t.outside_from, \
         (SELECT d.outside_from FROM deleted_outside d WHERE d.record_id = t.id)) \
         WHERE t.id = ANY($1)"
    ))
    .bind(made)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

async fn restore_tasks(
    conn: &mut PgConnection,
    changes: &mut Changes,
    root: Uuid,
    kept: &mut Value,
    left_out: &mut LeftOut,
) -> Result<(), ApiError> {
    let account = changes.account();
    let mut tasks = rows(kept, "tasks");
    if tasks.is_empty() {
        return Ok(());
    }
    let waiting = rows(kept, "waiting");
    let own: HashSet<Uuid> = ids(&tasks, "id").into_iter().collect();
    let parent = tasks
        .iter()
        .find(|t| uuid(&t["id"]) == Some(root))
        .and_then(|t| uuid(&t["parent_id"]));
    let locks = Locks {
        changed: &ids(&waiting, "id"),
        parents: parent.as_slice(),
        ..Locks::default()
    };
    tasks::lock_with_parents(conn, account, locks).await?;
    // The app shows subtasks one level deep.
    let had_parent = parent.is_some();
    let parent = match parent {
        Some(parent) if tasks.len() == 1 => {
            tasks::parent_after_undo(conn, account, root, parent).await?
        }
        _ => None,
    };
    left_out.note("parent_id", had_parent && parent.is_none());
    let mut links = ids(&tasks, "blocked_by");
    links.extend(ids(&tasks, "spawned_from_id"));
    let live = "SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)";
    let mut there = found(conn, account, live, links).await?;
    there.extend(&own);
    let pages = "SELECT id FROM pages WHERE account_id = $1 AND id = ANY($2)";
    let pages = found(conn, account, pages, ids(&tasks, "page_id")).await?;
    let replies = "SELECT id FROM ai_actions WHERE account_id = $1 AND id = ANY($2)";
    let replies = found(conn, account, replies, ids(&tasks, "reply_action_id")).await?;
    let people = format!("{ASSIGNABLE} AND u.id = ANY($2)");
    let people = found(conn, account, &people, ids(&tasks, "assignee_id")).await?;
    clear_gone(&mut tasks, "spawned_from_id", &there);
    left_out.note("page_id", clear_gone(&mut tasks, "page_id", &pages));
    clear_gone(&mut tasks, "reply_action_id", &replies);
    let unassigned = clear_gone(&mut tasks, "assignee_id", &people);
    left_out.note("assignee_id", unassigned);
    for task in &mut tasks {
        if uuid(&task["id"]) == Some(root) {
            task["parent_id"] = json!(parent);
        }
        if let Some(project) = uuid(&task["project_id"]) {
            let project = identity::project_for_task(conn, account, project).await?;
            left_out.note("project_id", project.is_none());
            task["project_id"] = json!(project);
        }
        if let Some(blockers) = task["blocked_by"].as_array_mut() {
            blockers.retain(|id| uuid(id).is_some_and(|id| there.contains(&id)));
        }
    }
    let made = insert(conn, account, "tasks", tasks).await?;
    settle(conn, "tasks", &made).await?;
    for task in &made {
        changes.created(TASK, *task);
        reminders::list_restored(conn, changes, account, *task).await?;
    }
    if let Some(parent) = parent {
        changes.updated(TASK, parent);
    }
    for pair in &waiting {
        let (Some(task), Some(on)) = (uuid(&pair["id"]), uuid(&pair["task"])) else {
            continue;
        };
        // It may be what the restored task waits for by now.
        if tasks::waits_on(conn, task, &[on]).await? {
            continue;
        }
        let done = sqlx::query(
            "UPDATE tasks SET blocked_by = array_append(blocked_by, $3), updated_at = $4 \
             WHERE account_id = $1 AND id = $2 AND $3 <> ALL(blocked_by)",
        )
        .bind(account)
        .bind(task)
        .bind(on)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
        if done.rows_affected() > 0 {
            changes.updated(TASK, task);
        }
    }
    for (part, table, column) in [
        ("focus", "focus_sessions", "task_id"),
        ("spawned", "tasks", "spawned_from_id"),
    ] {
        let pairs = rows(kept, part);
        sqlx::query(&format!(
            "UPDATE {table} r SET {column} = p.task FROM unnest($2::uuid[], $3::uuid[]) p (id, task) \
             WHERE r.account_id = $1 AND r.id = p.id AND r.{column} IS NULL"
        ))
        .bind(account)
        .bind(ids(&pairs, "id"))
        .bind(ids(&pairs, "task"))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

async fn restore_events(
    conn: &mut PgConnection,
    changes: &mut Changes,
    kept: &mut Value,
    left_out: &mut LeftOut,
) -> Result<(), ApiError> {
    let account = changes.account();
    let mut events = rows(kept, "calendar_events");
    let own = ids(&events, "id");
    let live = "SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)";
    let tasks = found(conn, account, live, ids(&events, "task_id")).await?;
    left_out.note("task", clear_gone(&mut events, "task_id", &tasks));
    let pages = "SELECT id FROM pages WHERE account_id = $1 AND id = ANY($2)";
    let pages = found(conn, account, pages, ids(&events, "page_id")).await?;
    clear_gone(&mut events, "page_id", &pages);
    // Not under a series where another event has the day by now.
    for event in &mut events {
        let Some(series) = uuid(&event["series_id"]).filter(|id| !own.contains(id)) else {
            continue;
        };
        let free: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM calendar_events WHERE account_id = $1 AND id = $2) \
             AND NOT EXISTS (SELECT 1 FROM calendar_events WHERE account_id = $1 \
             AND series_id = $2 AND original_date = $3::text::date)",
        )
        .bind(account)
        .bind(series)
        .bind(event["original_date"].as_str())
        .fetch_one(&mut *conn)
        .await?;
        if !free {
            left_out.note("series_id", true);
            event["series_id"] = Value::Null;
            event["original_date"] = Value::Null;
        }
    }
    let made = insert(conn, account, "calendar_events", events).await?;
    settle(conn, "calendar_events", &made).await?;
    for event in made {
        changes.created(EVENT, event);
    }
    Ok(())
}

async fn restore_attached(
    conn: &mut PgConnection,
    changes: &mut Changes,
    kept: &mut Value,
    left_out: &mut LeftOut,
) -> Result<(), ApiError> {
    let account = changes.account();
    let mut taggings = rows(kept, "taggings");
    let tags = "SELECT id FROM tags WHERE account_id = $1 AND id = ANY($2)";
    let tags = found(conn, account, tags, ids(&taggings, "tag_id")).await?;
    let had = taggings.len();
    taggings.retain(|g| uuid(&g["tag_id"]).is_some_and(|tag| tags.contains(&tag)));
    left_out.note("tags", taggings.len() < had);
    insert(conn, account, "taggings", taggings).await?;
    let mut ink = rows(kept, "ink");
    let mut follow_ups = rows(kept, "follow_ups");
    let people = format!("{ASSIGNABLE} AND u.id = ANY($2)");
    let mut named = ids(&ink, "user_id");
    named.extend(ids(&follow_ups, "user_id"));
    let people = found(conn, account, &people, named).await?;
    // Each is one member's own, and goes with them.
    follow_ups.retain(|f| uuid(&f["user_id"]).is_some_and(|user| people.contains(&user)));
    insert(conn, account, "follow_ups", follow_ups).await?;
    clear_gone(&mut ink, "user_id", &people);
    let (tasks, events): (Vec<Value>, Vec<Value>) =
        ink.into_iter().partition(|i| i["target_kind"] == "task");
    for (record_type, ink) in [("TaskInk", tasks), ("EventInk", events)] {
        for id in insert(conn, account, "ink", ink).await? {
            changes.created(record_type, id);
        }
    }
    Ok(())
}

/// A delete that can be taken back, as Activity offers it: also that of a
/// collection made without an extension, which `routes::collections` keeps.
#[derive(sqlx::FromRow)]
pub(crate) struct Offer {
    pub(crate) id: Uuid,
    pub(crate) record_type: String,
    pub(crate) record_ids: Vec<Uuid>,
    pub(crate) deleted_at: NaiveDateTime,
    /// `None` for an end-to-end encrypted event.
    pub(crate) title: Option<String>,
    /// The collection's, by which it is restored.
    pub(crate) extension_id: Option<String>,
}

/// The deletes that took one of `ids` and that the member `user` can take back.
pub(crate) async fn offers(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    ids: &[Uuid],
) -> Result<Vec<Offer>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT d.id, d.record_type, d.record_ids, d.deleted_at, \
           (SELECT c.title FROM changes c WHERE c.account_id = $1 AND c.record_id = d.id \
             AND c.action = 'deleted' ORDER BY c.id DESC LIMIT 1) AS title, \
           NULL::varchar AS extension_id \
         FROM deleted_items d WHERE d.account_id = $1 AND d.record_ids && $3 \
         UNION ALL SELECT r.id, '{COLLECTION}', ARRAY[r.id], r.removed_at, r.name, r.extension_id \
         FROM removed_collections r WHERE r.account_id = $1 AND r.id = ANY($3) \
         AND {RESTORABLE} ORDER BY deleted_at"
    ))
    .bind(account)
    .bind(user)
    .bind(ids)
    .fetch_all(conn)
    .await
}

/// Gives the task `id`, which the app made again from the deleted tasks `from`,
/// the times a member was already reminded of them, as they were kept.
pub(crate) async fn keep_sent(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
    from: &[Uuid],
) -> Result<(), sqlx::Error> {
    let kept: Vec<String> = sqlx::query_scalar(
        "SELECT data FROM deleted_items \
         WHERE account_id = $1 AND record_type = $2 AND record_ids && $3",
    )
    .bind(account)
    .bind(TASK)
    .bind(from)
    .fetch_all(&mut *conn)
    .await?;
    for data in kept {
        // One that can't be read holds back no reminder.
        let Some(mut kept) = encryption::decrypt(&data)
            .ok()
            .and_then(|data| serde_json::from_str::<Value>(&data).ok())
        else {
            continue;
        };
        for task in rows(&mut kept, "tasks") {
            if uuid(&task["id"]).is_some_and(|task| from.contains(&task)) {
                reminders::add_kept(conn, id, &task).await?;
            }
        }
    }
    Ok(())
}

/// Forgets the deletes whose tasks or events the app made again under new ids
/// from its own copy, as Undo of a delete does, so that none comes back twice.
pub(crate) async fn made_again(
    conn: &mut PgConnection,
    account: Uuid,
    record_type: &str,
    from: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE deleted_items SET record_ids = \
           ARRAY(SELECT unnest(record_ids) EXCEPT SELECT unnest($3::uuid[])) \
         WHERE account_id = $1 AND record_type = $2 AND record_ids && $3",
    )
    .bind(account)
    .bind(record_type)
    .bind(from)
    .execute(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM deleted_items WHERE account_id = $1 AND record_ids = '{}'")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Forgets what was kept under the notes' or the calendar's old key, or in
/// plain, when that collection moves to a new one: the events, or the
/// handwriting on tasks. The caller holds the locks of the move.
pub(crate) async fn forget_collection(
    conn: &mut PgConnection,
    account: Uuid,
    collection: &str,
) -> Result<(), ApiError> {
    let calendar = collection == "calendar_events";
    if calendar {
        sqlx::query("DELETE FROM deleted_items WHERE account_id = $1 AND record_type = $2")
            .bind(account)
            .bind(EVENT)
            .execute(&mut *conn)
            .await?;
    }
    let kept: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, data FROM deleted_items WHERE account_id = $1 AND record_type = $2 \
         ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(TASK)
    .fetch_all(&mut *conn)
    .await?;
    let target = if calendar { "event" } else { "task" };
    for (id, data) in kept {
        let mut kept: Value =
            serde_json::from_str(&encryption::decrypt(&data)?).map_err(|_| ApiError::internal())?;
        let mut ink = rows(&mut kept, "ink");
        let had = ink.len();
        ink.retain(|i| i["target_kind"] != target);
        let events = if calendar {
            rows(&mut kept, "calendar_events").len()
        } else {
            0
        };
        if ink.len() == had && events == 0 {
            continue;
        }
        for (part, gone) in ERASED.into_iter().zip([events > 0, ink.len() < had]) {
            if gone {
                kept["erased"][part] = json!(true);
            }
        }
        kept["ink"] = Value::Array(ink);
        if events > 0
            && let Some(taggings) = kept["taggings"].as_array_mut()
        {
            taggings.retain(|g| g["taggable_type"] != EVENT);
        }
        sqlx::query("UPDATE deleted_items SET data = $3 WHERE account_id = $1 AND id = $2")
            .bind(account)
            .bind(id)
            .bind(encryption::encrypt(&kept.to_string())?)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}
