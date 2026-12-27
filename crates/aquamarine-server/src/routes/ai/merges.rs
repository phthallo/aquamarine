//! The merge tools of G17 (merge finder) and G20 (homes and tags):
//! `notes_merge`, `tasks_merge` and `tags_merge`. Each changes several
//! records, so each leaves an undo that names them all (`Writes::undo`):
//! one Undo puts every record back. The executor reverts the kinds made
//! here with [`revert`].
use chrono::{NaiveDate, NaiveDateTime, TimeZone};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use aquamarine_core::note_agents;
use aquamarine_core::recurrence::Freq;

use super::executor::Failure;
use super::toolbox::quoted;
use super::workspace::{Writes, find_id};
use crate::changes::Changes;
use crate::key_ring::Keys;
use crate::params::{self, Params};
use crate::recurrence::Rule;
use crate::reminders::Sent;
use crate::routes::identity;
use crate::routes::pages::{archive_page, save_page};
use crate::routes::settings_tags::retag_logged;
use crate::routes::tasks::{self, Ws};
use crate::routes::workflow_starts;
use crate::{ApiError, reminders, tags, time};

pub(crate) const NOTES_MERGE: &str = "notes_merge";
pub(crate) const TASKS_MERGE: &str = "tasks_merge";
pub(crate) const TAGS_MERGE: &str = "tags_merge";

/// An undo made of other undos, reverted last first.
pub(super) const MANY: &str = "many";
/// Puts back a task a merge deleted, as it was.
const RECREATE_TASK: &str = "recreate_task";
/// Gives a task the times it had reminders for before a merge.
const RESTORE_SENT: &str = "restore_sent";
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

    writes.changes.moves(&from.body);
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

/// Gives `into` what `from` has and it lacks, and answers `from`'s values
/// that it has other ones for, by field. Only fields that `task_attrs`
/// stores are given, since Undo puts back no others.
async fn fill_task(
    conn: &mut PgConnection,
    ws: &Ws,
    (into_id, into): (Uuid, &mut tasks::Fields),
    from: &tasks::Fields,
) -> Result<Map<String, Value>, sqlx::Error> {
    into.due_on = into.due_on.or(from.due_on);
    into.scheduled_at = into.scheduled_at.or(from.scheduled_at);
    into.duration_minutes = into.duration_minutes.or(from.duration_minutes);
    into.project_id = into.project_id.or(from.project_id);
    into.assignee_id = into.assignee_id.or(from.assignee_id);
    if into.reminder_minutes.is_none() {
        into.reminder_minutes = from.reminder_minutes;
        into.reminder_user_id = from.reminder_user_id;
    }
    if into.page_id.is_none() {
        into.page_id = from.page_id;
        into.source_anchor.clone_from(&from.source_anchor);
    }
    if into.priority.unwrap_or(0) == 0 {
        into.priority = from.priority;
    }
    for link in &from.record_refs {
        if into.record_refs.len() < tasks::REF_LIMIT && !into.record_refs.contains(link) {
            into.record_refs.push(link.clone());
        }
    }

    let mut not_kept = Map::new();
    if from.due_on.is_some() && from.due_on != into.due_on {
        not_kept.insert("due_on".into(), json!(from.due_on));
    }
    if let Some(at) = from.scheduled_at
        && into.scheduled_at != Some(at)
    {
        not_kept.insert("scheduled_at".into(), json!(time::json(at, ws.zone)));
    }
    if from.recurrence.as_deref().is_some_and(|r| !r.is_empty())
        && from.recurrence != into.recurrence
    {
        not_kept.insert("recurrence".into(), json!(from.recurrence));
    }
    for (field, value, kept) in [
        ("priority", from.priority.filter(|p| *p != 0), into.priority),
        (
            "duration_minutes",
            from.duration_minutes,
            into.duration_minutes,
        ),
        (
            "reminder_minutes",
            from.reminder_minutes,
            into.reminder_minutes,
        ),
    ] {
        if value.is_some() && value != kept {
            not_kept.insert(field.into(), json!(value));
        }
    }
    let blockers: Vec<Uuid> = from
        .blocked_by
        .iter()
        .filter(|b| **b != into_id && !into.blocked_by.contains(b))
        .copied()
        .collect();
    if !blockers.is_empty() {
        let titles: Vec<String> = sqlx::query_scalar(
            "SELECT title FROM tasks WHERE account_id = $1 AND id = ANY($2) ORDER BY title",
        )
        .bind(ws.account_id)
        .bind(blockers)
        .fetch_all(&mut *conn)
        .await?;
        not_kept.insert("blocked_by".into(), json!(titles));
    }
    for (field, id, kept, sql) in [
        (
            "project",
            from.project_id,
            into.project_id,
            "SELECT name FROM projects WHERE id = $1",
        ),
        (
            "assignee",
            from.assignee_id,
            into.assignee_id,
            "SELECT name FROM users WHERE id = $1",
        ),
    ] {
        if id.is_some() && id != kept {
            let name: Option<String> = sqlx::query_scalar(sql)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?;
            not_kept.insert(field.into(), json!(name));
        }
    }
    Ok(not_kept)
}

/// What a merge's summary can say of a task besides its title.
#[derive(Default, sqlx::FromRow)]
struct Described {
    scheduled_at: Option<NaiveDateTime>,
    due_on: Option<NaiveDate>,
    recurrence: Option<String>,
    project: Option<String>,
    assignee: Option<String>,
    status: String,
}

impl Described {
    /// Whether it is closed, and its date, repeat, project and assignee,
    /// each where it differs from `other`'s, in brackets after a space, or
    /// nothing.
    fn beside(&self, other: &Self, zone: Tz) -> String {
        let mut parts = Vec::new();
        if self.status != other.status {
            match self.status.as_str() {
                "done" => parts.push("already done".to_string()),
                "wont_do" => parts.push("marked won't do".to_string()),
                _ => {}
            }
        }
        if (self.scheduled_at, self.due_on) != (other.scheduled_at, other.due_on) {
            if let Some(at) = self.scheduled_at {
                let at = zone.from_utc_datetime(&at);
                parts.push(format!("at {}", at.format("%a %-d %b %H:%M")));
            }
            if let Some(day) = self.due_on {
                parts.push(format!("due {}", day.format("%a %-d %b")));
            }
            if self.scheduled_at.is_none() && self.due_on.is_none() {
                parts.push("no date".into());
            }
        }
        if self.recurrence != other.recurrence {
            parts.push(match self.recurrence.as_deref().map(Rule::parse) {
                Some(Some(rule)) => repeats(&rule),
                Some(None) => "repeats".into(),
                None => "doesn't repeat".into(),
            });
        }
        if self.project != other.project {
            parts.push(match &self.project {
                Some(name) => format!("in {}", quoted(name)),
                None => "no project".into(),
            });
        }
        if self.assignee != other.assignee {
            parts.push(match &self.assignee {
                Some(name) => format!("for {name}"),
                None => "no assignee".into(),
            });
        }
        if parts.is_empty() {
            String::new()
        } else {
            format!(" ({})", parts.join(", "))
        }
    }
}

/// "repeats weekly", "repeats every 2 weeks".
fn repeats(rule: &Rule) -> String {
    let (each, unit) = match rule.freq {
        Freq::Daily => ("daily", "days"),
        Freq::Weekly => ("weekly", "weeks"),
        Freq::Monthly => ("monthly", "months"),
        Freq::Yearly => ("yearly", "years"),
    };
    match rule.interval {
        1 => format!("repeats {each}"),
        n => format!("repeats every {n} {unit}"),
    }
}

/// What sets the tasks `from` and `into` apart ([`Described::beside`]), for
/// a merge's summary: two tasks to merge often have the same title.
pub(super) async fn task_differences(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    from: &str,
    into: &str,
) -> Result<(String, String), sqlx::Error> {
    let mut found: Vec<Described> = Vec::new();
    for id in [from, into].map(Uuid::parse_str).into_iter().flatten() {
        found.extend(
            sqlx::query_as(
                "SELECT t.scheduled_at, t.due_on, NULLIF(t.recurrence, '') AS recurrence, \
                 p.name AS project, u.name AS assignee, t.status \
                 FROM tasks t LEFT JOIN projects p ON p.id = t.project_id \
                 LEFT JOIN users u ON u.id = t.assignee_id \
                 WHERE t.account_id = $1 AND t.id = $2",
            )
            .bind(account)
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?,
        );
    }
    let [from, into] = found.as_slice() else {
        return Ok(Default::default());
    };
    Ok((from.beside(into, zone), into.beside(from, zone)))
}

/// Why `from` can't be merged into `into`: its subtasks would go under a
/// subtask (`tasks::depth_problem`), or `into` would be deleted with it.
pub(super) async fn depth_problem(
    conn: &mut PgConnection,
    account: Uuid,
    into: Uuid,
    from: Uuid,
) -> Result<Option<&'static str>, sqlx::Error> {
    let deeper: Option<bool> = sqlx::query_scalar(
        "SELECT i.parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM tasks s WHERE s.parent_id = f.id) \
         FROM tasks i JOIN tasks f ON f.id = $3 AND f.account_id = $1 \
         WHERE i.id = $2 AND i.account_id = $1",
    )
    .bind(account)
    .bind(into)
    .bind(from)
    .fetch_optional(&mut *conn)
    .await?;
    if deeper != Some(true) {
        return Ok(None);
    }
    Ok(Some(if tasks::inside(conn, into, from).await? {
        "A task can't be merged into its own subtask. Merge the subtask into it"
    } else {
        "A task that has subtasks can't be merged into a subtask. Merge the subtask into it"
    }))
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
    // `from`'s subtasks and the tasks that wait on it can be another merge's
    // pair.
    let locks = tasks::Locks {
        changed: &[into],
        removed: &[from],
        ..Default::default()
    };
    tasks::lock_with_parents(conn, account, locks).await?;
    if let Some(problem) = depth_problem(conn, account, into, from).await? {
        return Err(refused(problem));
    }
    let into = tasks::find_for_update(conn, ws, &into.to_string()).await?;
    let from = tasks::find_for_update(conn, ws, &from.to_string()).await?;
    let into_attrs = super::executor::task_attrs(conn, &into).await?;
    let from_attrs = super::executor::task_attrs(conn, &from).await?;
    let mut steps = vec![json!({ "kind": "task", "id": into.id.to_string(), "attrs": into_attrs })];
    let subtasks: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM tasks WHERE account_id = $1 AND parent_id = $2 \
         ORDER BY position, created_at",
    )
    .bind(account)
    .bind(from.id)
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
    let sent = (
        reminders::sent(conn, into.id).await?,
        reminders::sent(conn, from.id).await?,
    );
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
        let mut body = notes.body.trim_end().to_string();
        if let Some(run) = changes.run() {
            let held = [&into.f.notes, &from.f.notes].map(|n| n.clone().unwrap_or_default());
            body = super::agent::link_completed_images(conn, run, &held, body, false).await?;
        }
        task.f.notes = Some(body);
        sqlx::query(
            "UPDATE tasks t SET outside_from = both_outside(t.outside_from, f.outside_from) \
             FROM tasks f WHERE t.id = $1 AND f.id = $2",
        )
        .bind(into.id)
        .bind(from.id)
        .execute(&mut *conn)
        .await?;
    }
    task.f.blocked_by.retain(|b| *b != from.id);
    let not_kept = fill_task(conn, ws, (into.id, &mut task.f), &from.f).await?;
    let names = tags::split(&union(
        steps[0]["attrs"]["tag_names"].as_str().unwrap_or_default(),
        from_attrs["tag_names"].as_str().unwrap_or_default(),
    ));
    tasks::destroy_task(conn, changes, from.id).await?;
    let saved = tasks::save(conn, changes, ws, &into, task, Some(names)).await?;
    let reminds = |f: &tasks::Fields| {
        (
            f.scheduled_at,
            f.due_on,
            f.reminder_minutes,
            f.assignee_id.or(f.reminder_user_id),
        )
    };
    if reminds(&saved.f) != reminds(&into.f) {
        reminders::add_sent(conn, into.id, &sent.1).await?;
        reminders::list_restored(conn, changes, account, into.id).await?;
    }
    // First, so that Undo does it last: saving the task clears the times
    // when the member reminded changes.
    steps.insert(
        0,
        json!({ "kind": RESTORE_SENT, "id": into.id.to_string(), "sent": sent.0 }),
    );
    steps.push(json!({
        "kind": RECREATE_TASK,
        "row": row,
        "tags": tag_ids.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "events": events.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "focus": focus.iter().map(Uuid::to_string).collect::<Vec<_>>(),
        "blocked": blocked,
        "into": into.id.to_string(),
    }));
    let mut result = json!({
        "id": into.id.to_string(),
        "title": into.f.title,
        "deleted": { "id": from.id.to_string(), "title": from_title },
        "lines_moved": notes.moved,
        "subtasks_moved": subtasks.len(),
    });
    if !not_kept.is_empty() {
        result["not_kept"] = not_kept.into();
    }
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
    let starts = workflow_starts::retag(conn, account, &from_name, &into_name, None).await?;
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
        "starts": starts.iter().map(Uuid::to_string).collect::<Vec<_>>(),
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

/// The tasks that the task undoing `undo` makes again was linked to (its
/// parent, the one it repeats and those it waited on), and the tasks that
/// waited on it.
pub(super) fn recreates(undo: &Value) -> Option<(Vec<Uuid>, Vec<Uuid>)> {
    let id = |value: &Value| value.as_str().and_then(|s| Uuid::parse_str(s).ok());
    (undo["kind"] == RECREATE_TASK).then(|| {
        let waiting = undo["blocked"].as_array().into_iter().flatten();
        let row = &undo["row"];
        let mut links = ids(&row["blocked_by"]);
        links.extend(id(&row["parent_id"]));
        links.extend(id(&row["spawned_from_id"]));
        (links, waiting.filter_map(|w| id(&w["id"])).collect())
    })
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
        Some(RESTORE_SENT) => {
            let sent = Sent::deserialize(&undo["sent"])
                .map_err(|_| Failure::Refused("This change cannot be undone.".into()))?;
            reminders::add_sent(conn, uuid(&undo["id"])?, &sent).await?;
        }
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
    let mut row = undo["row"].clone();
    let id = uuid(&row["id"])?;
    let into = uuid(&undo["into"])?;
    if row["account_id"].as_str() != Some(account.to_string().as_str()) {
        return Err(Failure::Refused("This change cannot be undone.".into()));
    }
    if let Ok(parent) = uuid(&row["parent_id"]) {
        row["parent_id"] = json!(tasks::parent_after_undo(conn, account, id, parent).await?);
    }
    if let Ok(project) = uuid(&row["project_id"]) {
        row["project_id"] = json!(identity::project_for_task(conn, account, project).await?);
    }
    let mut links = ids(&row["blocked_by"]);
    links.extend(uuid(&row["spawned_from_id"]).ok());
    let left: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND id = ANY($2)")
            .bind(account)
            .bind(links)
            .fetch_all(&mut *conn)
            .await?;
    if !uuid(&row["spawned_from_id"]).is_ok_and(|from| left.contains(&from)) {
        row["spawned_from_id"] = Value::Null;
    }
    let mut blocked_by = ids(&row["blocked_by"]);
    blocked_by.retain(|id| left.contains(id));
    row["blocked_by"] = json!(blocked_by);
    // A row stored before `tasks` had `reminded_for` lacks it, and the column
    // takes no NULL.
    sqlx::query(
        "INSERT INTO tasks SELECT * FROM \
           jsonb_populate_record(NULL::tasks, '{\"reminded_for\": []}'::jsonb || $1) \
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(row)
    .execute(&mut *conn)
    .await?;
    changes.created("Task", id);
    // `into` can have reminded the member of this task's time since.
    let sent = reminders::sent(conn, into).await?;
    reminders::add_sent(conn, id, &sent).await?;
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
    let into_name: Option<String> = sqlx::query_scalar("SELECT name FROM tags WHERE id = $1")
        .bind(into)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some(into_name) = into_name {
        let starts = ids(&undo["starts"]);
        workflow_starts::retag(conn, account, &into_name, name, Some(&starts)).await?;
    }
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
                return Err(Failure::Refused(tasks::EDITED_SINCE.into()));
            }
            continue;
        }
        changes.updated(record_type, record);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_task_names_only_what_sets_it_apart() {
        let day = |d| NaiveDate::from_ymd_opt(2026, 12, d);
        let home = || Described {
            project: Some("Home".into()),
            ..Default::default()
        };
        let due = Described {
            due_on: day(28),
            ..home()
        };
        // Midnight UTC is 11:00 in Sydney.
        let planned = Described {
            scheduled_at: day(29).and_then(|d| d.and_hms_opt(0, 0, 0)),
            due_on: day(28),
            assignee: Some("Kim".into()),
            ..Default::default()
        };
        let weekly = Described {
            recurrence: Some("weekly".into()),
            ..home()
        };
        let fortnightly = Described {
            recurrence: Some("FREQ=WEEKLY;INTERVAL=2;BYDAY=TH".into()),
            ..home()
        };
        let done = Described {
            status: "done".into(),
            ..home()
        };
        for (task, other, want) in [
            (&weekly, &fortnightly, " (repeats weekly)"),
            (&fortnightly, &home(), " (repeats every 2 weeks)"),
            (&home(), &weekly, " (doesn't repeat)"),
            (&done, &due, " (already done, no date)"),
            (&home(), &done, ""),
            (&due, &due, ""),
            (&due, &home(), " (due Mon 28 Dec)"),
            (&home(), &due, " (no date)"),
            (&home(), &planned, " (no date, in “Home”, no assignee)"),
            (
                &planned,
                &due,
                " (at Tue 29 Dec 11:00, due Mon 28 Dec, no project, for Kim)",
            ),
        ] {
            assert_eq!(task.beside(other, chrono_tz::Australia::Sydney), want);
        }
    }
}
