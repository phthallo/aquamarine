//! The merge tools of G17 (merge finder) and G20 (homes and tags):
//! `notes_merge`, `tasks_merge` and `tags_merge`. Each changes several
//! records, so each leaves an undo that names them all (`Writes::undo`):
//! one Undo puts every record back. The executor reverts the kinds made
//! here with [`revert`].
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use aquamarine_core::note_agents;

use super::executor::Failure;
use super::workspace::{Writes, find_id};
use crate::changes::Changes;
use crate::key_ring::Keys;
use crate::params::{self, Params};
use crate::routes::pages::{archive_page, save_page};
use crate::routes::settings_tags::retag_logged;
use crate::routes::tasks::{self, Ws};
use crate::{ApiError, reminders, tags, time};

pub(crate) const NOTES_MERGE: &str = "notes_merge";
pub(crate) const TASKS_MERGE: &str = "tasks_merge";
pub(crate) const TAGS_MERGE: &str = "tags_merge";

/// An undo made of other undos, reverted last first.
pub(super) const MANY: &str = "many";
/// Puts back a task a merge deleted, as it was.
const RECREATE_TASK: &str = "recreate_task";
/// Puts back a tag a merge folded into another.
const UNMERGE_TAG: &str = "unmerge_tag";

fn refused(message: impl Into<String>) -> ApiError {
    ApiError::new(axum::http::StatusCode::UNPROCESSABLE_ENTITY, message.into())
}

/// A tagging's record type as the change log names it.
fn record_type(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "Page" => "Page",
        "Task" => "Task",
        "CalendarEvent" => "CalendarEvent",
        crate::changes::EXTENSION_RECORD => crate::changes::EXTENSION_RECORD,
        _ => return None,
    })
}

fn arg(args: &Map<String, Value>, key: &str) -> String {
    args.get(key).map(params::to_s).unwrap_or_default()
}

/// Runs a merge tool, leaving its undo in `writes.undo`, and answers what
/// it did.
pub(super) async fn apply(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    name: &str,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let (result, undo) = match name {
        NOTES_MERGE => merge_notes(conn, ws, keys, writes, args).await?,
        TASKS_MERGE => merge_tasks(conn, ws, &mut writes.changes, args).await?,
        _ => merge_tags(conn, ws.account_id, &mut writes.changes, args).await?,
    };
    writes.undo = Some(undo);
    Ok(result)
}

/// A note as a merge reads it.
struct Page {
    id: Uuid,
    title: String,
    body: String,
    parent: Option<Uuid>,
}

async fn page(conn: &mut PgConnection, id: Uuid) -> Result<Page, ApiError> {
    let row = sqlx::query(
        "SELECT title, COALESCE(body, '') AS body, parent_id, kind, \
         COALESCE(btrim(ciphertext), '') <> '' AS sealed, archived_at IS NOT NULL AS archived \
         FROM pages WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let title: String = row.try_get("title")?;
    if row.try_get::<bool, _>("sealed")? {
        return Err(refused(
            "an end-to-end encrypted note can only be merged on a device that holds the key",
        ));
    }
    if row.try_get::<String, _>("kind")? != "page" {
        return Err(refused("only notes can be merged, not folders or canvases"));
    }
    if row.try_get::<bool, _>("archived")? {
        return Err(refused(format!("“{}” is archived", title.trim())));
    }
    Ok(Page {
        id,
        title,
        body: row.try_get("body")?,
        parent: row.try_get("parent_id")?,
    })
}

/// The titles of the folders `parent` sits in and its own, top first.
async fn folder_path(
    conn: &mut PgConnection,
    account: Uuid,
    parent: Option<Uuid>,
) -> Result<Vec<String>, sqlx::Error> {
    let mut path = Vec::new();
    let mut at = parent;
    while let Some(id) = at {
        let row: Option<(Option<Uuid>, String)> =
            sqlx::query_as("SELECT parent_id, title FROM pages WHERE account_id = $1 AND id = $2")
                .bind(account)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?;
        let Some((up, title)) = row else { break };
        path.push(title);
        at = up;
        if path.len() > 32 {
            break;
        }
    }
    path.reverse();
    Ok(path)
}

/// `a` and `b`'s tag names, `a`'s first, each once.
fn union(a: &str, b: &str) -> String {
    let mut names = tags::split(a);
    for name in tags::split(b) {
        if !names.iter().any(|n| n.eq_ignore_ascii_case(&name)) {
            names.push(name);
        }
    }
    names.join(", ")
}

/// The active notes the server can read that link to the title `$4`.
const LINKERS: &str = "archived_at IS NULL AND COALESCE(btrim(ciphertext), '') = '' \
    AND kind = 'page' AND EXISTS (SELECT 1 FROM unnest(link_titles) t \
    WHERE lower(btrim(t)) = lower(btrim($4)))";

async fn merge_notes(
    conn: &mut PgConnection,
    ws: &Ws,
    keys: Option<&Keys>,
    writes: &mut Writes,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let account = ws.account_id;
    let into = find_id(conn, "pages", account, &arg(args, "id")).await?;
    let from = find_id(conn, "pages", account, &arg(args, "from")).await?;
    if into == from {
        return Err(refused("a note can't be merged into itself"));
    }
    let title: String = sqlx::query_scalar("SELECT title FROM pages WHERE id = $1")
        .bind(from)
        .fetch_one(&mut *conn)
        .await?;
    // Both notes and those that link to `from` are locked in one order before
    // either is read, so two merges of the same notes can't wait for each
    // other.
    sqlx::query(&format!(
        "SELECT 1 FROM pages WHERE account_id = $1 AND (id = $2 OR id = $3 OR ({LINKERS})) \
         ORDER BY id FOR UPDATE"
    ))
    .bind(account)
    .bind(into)
    .bind(from)
    .bind(&title)
    .execute(&mut *conn)
    .await?;
    let into = page(conn, into).await?;
    let from = page(conn, from).await?;
    let mut steps = vec![json!({
        "kind": "page",
        "id": into.id.to_string(),
        "attrs": super::executor::page_attrs(conn, into.id).await?,
    })];
    let parent = into.parent.or(from.parent);
    let folders = folder_path(conn, account, parent).await?;
    let merged = note_agents::merge_body(&into.body, &from.body, &[&into.title, &from.title]);
    let mut body = merged.body;
    let mut links = 0;
    // The survivor may link to the note it takes in, and so may the lines
    // that moved: those links now point at itself.
    if let Some((relinked, n)) = note_agents::relink(&body, &from.title, &into.title, &folders) {
        body = relinked;
        links += n;
    }
    let linkers: Vec<(Uuid, String)> = sqlx::query_as(&format!(
        "SELECT id, COALESCE(body, '') FROM pages WHERE account_id = $1 \
         AND id <> $2 AND id <> $3 AND {LINKERS} ORDER BY id FOR UPDATE"
    ))
    .bind(account)
    .bind(into.id)
    .bind(from.id)
    .bind(&from.title)
    .fetch_all(&mut *conn)
    .await?;
    let mut rewritten = Vec::new();
    for (id, text) in linkers {
        if let Some((relinked, n)) = note_agents::relink(&text, &from.title, &into.title, &folders)
        {
            steps.push(json!({
                "kind": "page",
                "id": id.to_string(),
                "attrs": super::executor::page_attrs(conn, id).await?,
            }));
            rewritten.push((id, relinked));
            links += n;
        }
    }
    let attached: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM tasks WHERE account_id = $1 AND page_id = $2 ORDER BY id",
    )
    .bind(account)
    .bind(from.id)
    .fetch_all(&mut *conn)
    .await?;
    for task in &attached {
        let stored = tasks::find_for_update(conn, ws, &task.to_string()).await?;
        steps.push(json!({
            "kind": "task",
            "id": task.to_string(),
            "attrs": super::executor::task_attrs(conn, &stored).await?,
        }));
    }
    steps.push(json!({ "kind": "unarchive", "id": from.id.to_string(), "children": [] }));

    let into_tags = super::executor::page_attrs(conn, into.id).await?;
    let from_tags = super::executor::page_attrs(conn, from.id).await?;
    let mut attrs = Map::new();
    attrs.insert("body".into(), json!(body));
    attrs.insert(
        "tag_names".into(),
        json!(union(
            into_tags["tag_names"].as_str().unwrap_or_default(),
            from_tags["tag_names"].as_str().unwrap_or_default(),
        )),
    );
    if into.parent.is_none()
        && let Some(parent) = from.parent
    {
        attrs.insert("parent_id".into(), json!(parent.to_string()));
    }
    let (_, taken_down) = archive_page(
        conn,
        account,
        &mut writes.changes,
        keys,
        &from.id.to_string(),
        false,
    )
    .await?;
    if taken_down {
        writes.announce.push(from.id);
    }
    save_page(
        conn,
        account,
        &mut writes.changes,
        keys,
        Some(&into.id.to_string()),
        &Params(attrs),
    )
    .await?;
    for (id, text) in rewritten {
        let mut attrs = Map::new();
        attrs.insert("body".into(), json!(text));
        save_page(
            conn,
            account,
            &mut writes.changes,
            keys,
            Some(&id.to_string()),
            &Params(attrs),
        )
        .await?;
    }
    if !attached.is_empty() {
        sqlx::query("UPDATE tasks SET page_id = $2, updated_at = $3 WHERE id = ANY($1)")
            .bind(&attached)
            .bind(into.id)
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
        for task in &attached {
            writes.changes.updated("Task", *task);
        }
    }
    let result = json!({
        "id": into.id.to_string(),
        "title": into.title,
        "archived": { "id": from.id.to_string(), "title": from.title },
        "lines_moved": merged.moved,
        "links_rewritten": links,
        "tasks_moved": attached.len(),
    });
    Ok((result, json!({ "kind": MANY, "steps": steps })))
}

async fn merge_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    changes: &mut Changes,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let account = ws.account_id;
    let into = find_id(conn, "tasks", account, &arg(args, "id")).await?;
    let from = find_id(conn, "tasks", account, &arg(args, "from")).await?;
    if into == from {
        return Err(refused("a task can't be merged into itself"));
    }
    // Every task the merge changes, in one order, as in `merge_notes`:
    // `from`'s subtasks and the tasks that wait on it can be another merge's
    // pair.
    sqlx::query(
        "SELECT 1 FROM tasks WHERE account_id = $3 \
         AND (id IN ($1, $2) OR parent_id = $2 OR $2 = ANY(blocked_by)) ORDER BY id FOR UPDATE",
    )
    .bind(into)
    .bind(from)
    .bind(account)
    .execute(&mut *conn)
    .await?;
    let into = tasks::find_for_update(conn, ws, &into.to_string()).await?;
    let from = tasks::find_for_update(conn, ws, &from.to_string()).await?;
    let into_attrs = super::executor::task_attrs(conn, &into).await?;
    let from_attrs = super::executor::task_attrs(conn, &from).await?;
    let mut steps = vec![json!({ "kind": "task", "id": into.id.to_string(), "attrs": into_attrs })];
    let subtasks: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM tasks WHERE account_id = $1 AND parent_id = $2 AND id <> $3 \
         ORDER BY position, created_at",
    )
    .bind(account)
    .bind(from.id)
    .bind(into.id)
    .fetch_all(&mut *conn)
    .await?;
    for id in &subtasks {
        let stored = tasks::find_for_update(conn, ws, &id.to_string()).await?;
        steps.push(json!({
            "kind": "task",
            "id": id.to_string(),
            "attrs": super::executor::task_attrs(conn, &stored).await?,
        }));
    }
    let now = time::now();
    if !subtasks.is_empty() {
        sqlx::query("UPDATE tasks SET parent_id = $2, updated_at = $3 WHERE id = ANY($1)")
            .bind(&subtasks)
            .bind(into.id)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        for id in &subtasks {
            changes.updated("Task", *id);
        }
    }
    let events: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE calendar_events SET task_id = $2, updated_at = $3 WHERE account_id = $4 \
         AND task_id = $1 RETURNING id",
    )
    .bind(from.id)
    .bind(into.id)
    .bind(now)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    for id in &events {
        changes.updated("CalendarEvent", *id);
    }
    let focus: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE focus_sessions SET task_id = $2 WHERE account_id = $3 AND task_id = $1 RETURNING id",
    )
    .bind(from.id)
    .bind(into.id)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    // Tasks that waited on `from` wait on `into`; one that waited on both
    // waits on `into` once.
    let waiting: Vec<(Uuid, bool)> = sqlx::query_as(
        "SELECT id, $2 = ANY(blocked_by) FROM tasks WHERE account_id = $3 AND $1 = ANY(blocked_by) \
         AND id <> $2 ORDER BY id",
    )
    .bind(from.id)
    .bind(into.id)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let mut blocked = Vec::new();
    for (id, had_into) in &waiting {
        let sql = if *had_into {
            "UPDATE tasks SET blocked_by = array_remove(blocked_by, $2), updated_at = $4 WHERE id = $1"
        } else {
            "UPDATE tasks SET blocked_by = array_replace(blocked_by, $2, $3), updated_at = $4 WHERE id = $1"
        };
        sqlx::query(sql)
            .bind(id)
            .bind(from.id)
            .bind(into.id)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        changes.updated("Task", *id);
        blocked.push(json!({ "id": id.to_string(), "replaced": !had_into }));
    }
    reminders::withdraw_merged(conn, changes, from.id).await?;
    let row: Value = sqlx::query_scalar("SELECT to_jsonb(t) FROM tasks t WHERE id = $1")
        .bind(from.id)
        .fetch_one(&mut *conn)
        .await?;
    let tag_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT tag_id FROM taggings WHERE taggable_type = 'Task' AND taggable_id = $1 ORDER BY created_at, id",
    )
    .bind(from.id)
    .fetch_all(&mut *conn)
    .await?;
    let from_title = from.f.title.clone().unwrap_or_default();
    let notes = note_agents::merge_body(
        into.f.notes.as_deref().unwrap_or_default(),
        from.f.notes.as_deref().unwrap_or_default(),
        &[&from_title],
    );
    let mut task = into.clone();
    if notes.moved > 0 {
        task.f.notes = Some(notes.body.trim_end().to_string());
    }
    task.f.blocked_by.retain(|b| *b != from.id);
    if task.f.parent_id == Some(from.id) {
        task.f.parent_id = from.f.parent_id;
    }
    let names = tags::split(&union(
        steps[0]["attrs"]["tag_names"].as_str().unwrap_or_default(),
        from_attrs["tag_names"].as_str().unwrap_or_default(),
    ));
    tasks::destroy_task(conn, changes, from.id).await?;
    tasks::save(conn, changes, ws, &into, task, Some(names)).await?;
    steps.push(json!({
        "kind": RECREATE_TASK,
        "row": row,
        "tags": tag_ids.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "events": events.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "focus": focus.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "blocked": blocked,
        "into": into.id.to_string(),
    }));
    let result = json!({
        "id": into.id.to_string(),
        "title": into.f.title,
        "deleted": { "id": from.id.to_string(), "title": from_title },
        "lines_moved": notes.moved,
        "subtasks_moved": subtasks.len(),
    });
    Ok((result, json!({ "kind": MANY, "steps": steps })))
}

async fn merge_tags(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let from_name = tags::normalize(arg(args, "from").trim_start_matches('#'));
    let into_name = tags::normalize(arg(args, "into").trim_start_matches('#'));
    if from_name == into_name {
        return Err(refused("a tag can't be merged into itself"));
    }
    let find = "SELECT id, name, color FROM tags WHERE account_id = $1 AND name = $2 FOR UPDATE";
    let Some(from) = sqlx::query(find)
        .bind(account)
        .bind(&from_name)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Err(ApiError::not_found());
    };
    let Some(into) = sqlx::query(find)
        .bind(account)
        .bind(&into_name)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Err(refused(format!("there is no tag “{into_name}”")));
    };
    let from_id: Uuid = from.try_get("id")?;
    let into_id: Uuid = into.try_get("id")?;
    let tagged: Vec<(String, Uuid)> = sqlx::query_as(
        "SELECT taggable_type, taggable_id FROM taggings WHERE tag_id = $1 ORDER BY created_at, id",
    )
    .bind(from_id)
    .fetch_all(&mut *conn)
    .await?;
    let texts = retag_logged(conn, changes, account, &from_name, Some(&into_name)).await?;
    let now = time::now();
    let added: Vec<(String, Uuid)> = sqlx::query_as(
        "INSERT INTO taggings (account_id, tag_id, taggable_type, taggable_id, created_at, updated_at) \
         SELECT account_id, $2, taggable_type, taggable_id, $3, $3 FROM taggings f WHERE f.tag_id = $1 \
         AND NOT EXISTS (SELECT 1 FROM taggings i WHERE i.tag_id = $2 \
           AND i.taggable_type = f.taggable_type AND i.taggable_id = f.taggable_id) \
         RETURNING taggable_type, taggable_id",
    )
    .bind(from_id)
    .bind(into_id)
    .bind(now)
    .fetch_all(&mut *conn)
    .await?;
    sqlx::query("DELETE FROM taggings WHERE tag_id = $1")
        .bind(from_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM tags WHERE id = $1")
        .bind(from_id)
        .execute(&mut *conn)
        .await?;
    changes.deleted("Tag", from_id);
    changes.updated("Tag", into_id);
    for (kind, id) in &tagged {
        if let Some(kind) = record_type(kind) {
            changes.updated(kind, *id);
        }
    }
    let pairs = |list: &[(String, Uuid)]| -> Vec<Value> {
        list.iter()
            .map(|(kind, id)| json!([kind, id.to_string()]))
            .collect()
    };
    let undo = json!({
        "kind": UNMERGE_TAG,
        "tag": {
            "id": from_id.to_string(),
            "name": from_name,
            "color": from.try_get::<String, _>("color")?,
        },
        "into": into_id.to_string(),
        "taggings": pairs(&tagged),
        "added": pairs(&added),
        "texts": texts.iter().map(|t| json!({
            "table": t.table,
            "column": t.column,
            "id": t.id.to_string(),
            "before": t.before,
            "after": t.after,
        })).collect::<Vec<_>>(),
    });
    let result = json!({
        "from": from_name,
        "into": into_name,
        "records": tagged.len(),
        "texts_rewritten": texts.len(),
    });
    Ok((result, undo))
}

const EDITED_SINCE: &str = "This was edited after the change, so undo would lose that edit.";

fn ids(value: &Value) -> Vec<Uuid> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().and_then(|s| Uuid::parse_str(s).ok()))
        .collect()
}

fn uuid(value: &Value) -> Result<Uuid, Failure> {
    value
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| Failure::Refused("This change cannot be undone.".into()))
}

/// Reverts an undo kind made here: true when `undo` was one.
pub(super) async fn revert(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    undo: &Value,
) -> Result<bool, Failure> {
    match undo.get("kind").and_then(Value::as_str) {
        Some(RECREATE_TASK) => recreate_task(conn, account, changes, undo).await?,
        Some(UNMERGE_TAG) => unmerge_tag(conn, account, changes, undo).await?,
        _ => return Ok(false),
    }
    Ok(true)
}

async fn recreate_task(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    undo: &Value,
) -> Result<(), Failure> {
    let row = &undo["row"];
    let id = uuid(&row["id"])?;
    let into = uuid(&undo["into"])?;
    if row["account_id"].as_str() != Some(account.to_string().as_str()) {
        return Err(Failure::Refused("This change cannot be undone.".into()));
    }
    // The parent or project it had may be gone since. A row stored before
    // `tasks` had `reminded_for` lacks it, and the column takes no NULL.
    sqlx::query(
        "INSERT INTO tasks SELECT * FROM \
           jsonb_populate_record(NULL::tasks, '{\"reminded_for\": []}'::jsonb || $1) \
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(row)
    .execute(&mut *conn)
    .await?;
    changes.created("Task", id);
    reminders::list_restored(conn, changes, account, id).await?;
    let now = time::now();
    sqlx::query(
        "INSERT INTO taggings (account_id, tag_id, taggable_type, taggable_id, created_at, updated_at) \
         SELECT $1, t.id, 'Task', $2, $3, $3 FROM tags t WHERE t.account_id = $1 AND t.id = ANY($4) \
         AND NOT EXISTS (SELECT 1 FROM taggings g WHERE g.tag_id = t.id \
           AND g.taggable_type = 'Task' AND g.taggable_id = $2)",
    )
    .bind(account)
    .bind(id)
    .bind(now)
    .bind(ids(&undo["tags"]))
    .execute(&mut *conn)
    .await?;
    let events: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE calendar_events SET task_id = $2, updated_at = $3 WHERE account_id = $4 \
         AND id = ANY($1) AND task_id = $5 RETURNING id",
    )
    .bind(ids(&undo["events"]))
    .bind(id)
    .bind(now)
    .bind(account)
    .bind(into)
    .fetch_all(&mut *conn)
    .await?;
    for event in events {
        changes.updated("CalendarEvent", event);
    }
    sqlx::query(
        "UPDATE focus_sessions SET task_id = $2 WHERE account_id = $3 AND id = ANY($1) \
         AND task_id = $4",
    )
    .bind(ids(&undo["focus"]))
    .bind(id)
    .bind(account)
    .bind(into)
    .execute(&mut *conn)
    .await?;
    for waiting in undo["blocked"].as_array().into_iter().flatten() {
        let task = uuid(&waiting["id"])?;
        let sql = if waiting["replaced"] == json!(true) {
            "UPDATE tasks SET blocked_by = array_replace(blocked_by, $3, $2), updated_at = $4 \
             WHERE id = $1 AND account_id = $5 AND NOT $2 = ANY(blocked_by)"
        } else {
            "UPDATE tasks SET blocked_by = array_append(blocked_by, $2), updated_at = $4 \
             WHERE id = $1 AND account_id = $5 AND NOT $2 = ANY(blocked_by)"
        };
        let done = sqlx::query(sql)
            .bind(task)
            .bind(id)
            .bind(into)
            .bind(now)
            .bind(account)
            .execute(&mut *conn)
            .await?;
        if done.rows_affected() > 0 {
            changes.updated("Task", task);
        }
    }
    Ok(())
}

async fn unmerge_tag(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
    undo: &Value,
) -> Result<(), Failure> {
    let tag = &undo["tag"];
    let id = uuid(&tag["id"])?;
    let into = uuid(&undo["into"])?;
    let name = tag["name"].as_str().unwrap_or_default();
    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tags WHERE account_id = $1 AND (lower(name) = lower($2) OR id = $3))",
    )
    .bind(account)
    .bind(name)
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    if taken {
        return Err(Failure::Refused(format!(
            "A tag named “{name}” was made since, so undo would make a second one."
        )));
    }
    let now = time::now();
    sqlx::query(
        "INSERT INTO tags (id, account_id, name, color, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $5)",
    )
    .bind(id)
    .bind(account)
    .bind(name)
    .bind(tag["color"].as_str().unwrap_or("gray"))
    .bind(now)
    .execute(&mut *conn)
    .await?;
    changes.created("Tag", id);
    for pair in undo["added"].as_array().into_iter().flatten() {
        let (Some(kind), Ok(record)) = (pair[0].as_str(), uuid(&pair[1])) else {
            continue;
        };
        sqlx::query(
            "DELETE FROM taggings WHERE tag_id = $1 AND taggable_type = $2 AND taggable_id = $3",
        )
        .bind(into)
        .bind(kind)
        .bind(record)
        .execute(&mut *conn)
        .await?;
    }
    for pair in undo["taggings"].as_array().into_iter().flatten() {
        let (Some(kind), Ok(record)) = (pair[0].as_str(), uuid(&pair[1])) else {
            continue;
        };
        sqlx::query(
            "INSERT INTO taggings (account_id, tag_id, taggable_type, taggable_id, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $5)",
        )
        .bind(account)
        .bind(id)
        .bind(kind)
        .bind(record)
        .bind(now)
        .execute(&mut *conn)
        .await?;
        if let Some(kind) = record_type(kind) {
            changes.updated(kind, record);
        }
    }
    changes.updated("Tag", into);
    for text in undo["texts"].as_array().into_iter().flatten() {
        let (table, column, record_type) = match (text["table"].as_str(), text["column"].as_str()) {
            (Some("pages"), Some("body")) => ("pages", "body", "Page"),
            (Some("tasks"), Some("title")) => ("tasks", "title", "Task"),
            _ => continue,
        };
        let record = uuid(&text["id"])?;
        let done = sqlx::query(&format!(
            "UPDATE {table} SET {column} = $3, updated_at = $4 \
             WHERE id = $1 AND account_id = $5 AND {column} = $2"
        ))
        .bind(record)
        .bind(text["after"].as_str().unwrap_or_default())
        .bind(text["before"].as_str())
        .bind(now)
        .bind(account)
        .execute(&mut *conn)
        .await?;
        if done.rows_affected() == 0 {
            let exists: bool = sqlx::query_scalar(&format!(
                "SELECT EXISTS (SELECT 1 FROM {table} WHERE id = $1 AND account_id = $2)"
            ))
            .bind(record)
            .bind(account)
            .fetch_one(&mut *conn)
            .await?;
            if exists {
                return Err(Failure::Refused(EDITED_SINCE.into()));
            }
            continue;
        }
        changes.updated(record_type, record);
    }
    Ok(())
}
