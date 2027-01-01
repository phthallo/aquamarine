//! The merge tools of G17 (merge finder) and G20 (homes and tags):
//! `notes_merge`, `tasks_merge` and `tags_merge`. Each changes several
//! records, so each leaves an undo that names them all (`Writes::undo`):
//! one Undo puts every record back. The executor reverts the kinds made
//! here with [`revert`].
use chrono::{Datelike, NaiveDate, NaiveDateTime, TimeZone};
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
use crate::{ApiError, preferences, reminders, tags, time};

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
/// that go, by field. Only fields that `task_attrs` stores are given, since
/// Undo puts back no others.
async fn take(
    conn: &mut PgConnection,
    ws: &Ws,
    into: &mut tasks::Stored,
    from: &tasks::Stored,
) -> Result<Map<String, Value>, sqlx::Error> {
    into.f.blocked_by.retain(|b| *b != from.id);
    fill_task(&mut into.f, &from.f);
    let left = into.merge_times(from);
    lost(conn, ws, into, from, &left).await
}

fn fill_task(into: &mut tasks::Fields, from: &tasks::Fields) {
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
    if into.source.is_none() {
        into.source.clone_from(&from.source);
    }
    for link in &from.record_refs {
        if into.record_refs.len() < tasks::REF_LIMIT && !into.record_refs.contains(link) {
            into.record_refs.push(link.clone());
        }
    }
}

/// A task's repeat, with the weekday that a weekly one without named days
/// falls on.
fn repeat_of(f: &tasks::Fields, zone: Tz) -> Option<Rule> {
    let mut rule = f.recurrence.as_deref().and_then(Rule::parse)?;
    if rule.freq == Freq::Weekly && rule.days.is_empty() && !f.repeat_from_completion {
        let day = f
            .due_on
            .or(f.scheduled_at.map(|at| time::date_in(at, zone)));
        rule.days.extend(day.map(|day| day.weekday()));
    }
    Some(rule)
}

/// The values of `from` that `kept`, which took what it could, doesn't have.
/// `left`: the times of `from` that it couldn't take.
async fn lost(
    conn: &mut PgConnection,
    ws: &Ws,
    kept: &tasks::Stored,
    from: &tasks::Stored,
    left: &[NaiveDateTime],
) -> Result<Map<String, Value>, sqlx::Error> {
    let (kept_id, kept, from) = (kept.id, &kept.f, &from.f);
    let mut out = Map::new();
    if from.due_on.is_some() && from.due_on != kept.due_on {
        out.insert("due_on".into(), json!(from.due_on));
    }
    // One that moved among the other times took its length along.
    let moved = |at| kept.other_times.iter().any(|t| t.starts() == at);
    let next = from.scheduled_at.filter(|at| !moved(*at));
    if let Some(at) = next
        && kept.scheduled_at != Some(at)
    {
        out.insert("scheduled_at".into(), json!(time::json(at, ws.zone)));
    }
    let others: Vec<String> = left
        .iter()
        .filter(|at| Some(**at) != next)
        .map(|at| time::json(*at, ws.zone))
        .collect();
    if !others.is_empty() {
        out.insert("other_times".into(), json!(others));
    }
    if let Some(stored) = from.recurrence.as_deref().filter(|r| !r.is_empty()) {
        let (rule, stays) = (repeat_of(from, ws.zone), repeat_of(kept, ws.zone));
        if rule != stays || rule.is_none() && kept.recurrence.as_deref() != Some(stored) {
            // A weekly one names its weekday, which its date alone can hold.
            let weekly = rule.filter(|rule| rule.freq == Freq::Weekly);
            let shown = weekly.map_or_else(|| stored.to_string(), |rule| rule.to_string());
            out.insert("recurrence".into(), json!(shown));
        }
    }
    let length = from
        .duration_minutes
        .filter(|_| from.scheduled_at.is_none() || next.is_some());
    for (field, value, stays) in [
        ("priority", from.priority.filter(|p| *p != 0), kept.priority),
        ("duration_minutes", length, kept.duration_minutes),
        (
            "reminder_minutes",
            from.reminder_minutes,
            kept.reminder_minutes,
        ),
        ("actual_minutes", from.actual_minutes, kept.actual_minutes),
    ] {
        if value.is_some() && value != stays {
            out.insert(field.into(), json!(value));
        }
    }
    for (field, value, stays) in [
        ("location", &from.location, &kept.location),
        ("category", &from.category, &kept.category),
    ] {
        if value != stays && value.as_ref().is_some_and(|v| !params::blank(v)) {
            out.insert(field.into(), json!(value));
        }
    }
    if let Some(at) = from.snoozed_until.filter(|at| *at > time::now())
        && kept.snoozed_until != Some(at)
    {
        out.insert("snoozed_until".into(), json!(time::json(at, ws.zone)));
    }
    if from.paused_at.is_some() && kept.paused_at.is_none() {
        out.insert("paused".into(), json!(true));
    }
    if let Some(source) = from.source.as_ref().filter(|_| from.source != kept.source) {
        out.insert("source".into(), json!(source.name));
    }
    if from.page_id == kept.page_id
        && let Some(entry) = from.source_anchor.as_ref()
        && kept.source_anchor.as_ref() != Some(entry)
    {
        out.insert("source_anchor".into(), json!(entry));
    }
    let links: Vec<&String> = from
        .record_refs
        .iter()
        .filter(|link| !kept.record_refs.contains(link))
        .collect();
    if !links.is_empty() {
        out.insert("record_refs".into(), json!(links));
    }
    let blockers: Vec<Uuid> = from
        .blocked_by
        .iter()
        .filter(|b| **b != kept_id && !kept.blocked_by.contains(b))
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
        if !titles.is_empty() {
            out.insert("blocked_by".into(), json!(titles));
        }
    }
    let parent = from.parent_id.filter(|parent| *parent != kept_id);
    for (field, id, stays, sql) in [
        (
            "project",
            from.project_id,
            kept.project_id,
            "SELECT name FROM projects WHERE id = $1",
        ),
        (
            "assignee",
            from.assignee_id,
            kept.assignee_id,
            "SELECT name FROM users WHERE id = $1",
        ),
        (
            "parent",
            parent,
            kept.parent_id,
            "SELECT title FROM tasks WHERE id = $1",
        ),
        // The server can't read an encrypted note's title: null.
        (
            "linked_note",
            from.page_id,
            kept.page_id,
            "SELECT CASE WHEN COALESCE(btrim(ciphertext), '') = '' THEN title END FROM pages WHERE id = $1",
        ),
    ] {
        if id.is_some() && id != stays {
            let name: Option<Option<String>> = sqlx::query_scalar(sql)
                .bind(id)
                .fetch_optional(&mut *conn)
                .await?;
            out.insert(field.into(), json!(name.flatten()));
        }
    }
    Ok(out)
}

/// Stands before what a merge drops, in its summary.
pub(super) const DROPS: &str = ". Drops: ";

/// What [`lost`] answered, in words: "priority high", "reminder 1 hour before".
fn in_words(lost: &Map<String, Value>, zone: Tz, clock: &str) -> Vec<String> {
    let day = |value: &Value| {
        let day = value.as_str().and_then(time::parse_date);
        day.map(|day| day.format("%a %-d %b").to_string())
    };
    let moment = |value: &Value| {
        let at = time::parse_time(value.as_str()?, zone)?;
        let at = zone.from_utc_datetime(&at);
        Some(at.format(&format!("%a %-d %b {clock}")).to_string())
    };
    let name = |value: &Value| value.as_str().map(quoted);
    // The first two and a count.
    let several = |value: &Value, word: &dyn Fn(&Value) -> Option<String>| {
        let all = value.as_array()?;
        let first: Vec<String> = all.iter().take(2).filter_map(word).collect();
        Some(match all.len() {
            0..=2 => first.join(" and "),
            n => format!("{} and {} more", first.join(", "), n - 2),
        })
    };
    let word = |field: &str, value: &Value| -> Option<String> {
        Some(match field {
            "due_on" => format!("due date {}", day(value)?),
            "scheduled_at" => format!("scheduled time {}", moment(value)?),
            "other_times" => {
                let one = value.as_array()?.len() == 1;
                let word = if one { "time" } else { "times" };
                format!("{word} {}", several(value, &moment)?)
            }
            "recurrence" => match value.as_str().and_then(Rule::parse) {
                Some(rule) => format!("repeat {}", rule.describe()),
                None => "repeat".into(),
            },
            "priority" => match value.as_i64()? {
                1 => "priority low".into(),
                2 => "priority medium".into(),
                3 => "priority high".into(),
                n => format!("priority {n}"),
            },
            "duration_minutes" => format!("duration {}", length(value.as_i64()?)),
            "reminder_minutes" => format!("reminder {}", ahead(value.as_i64()?)),
            "snoozed_until" => format!("snooze until {}", moment(value)?),
            "paused" => "pause".into(),
            "assignee" => format!("assignee {}", value.as_str()?),
            "project" => format!("project {}", name(value)?),
            "parent" => format!("parent task {}", name(value)?),
            "blocked_by" => format!("blocked by {}", several(value, &name)?),
            "linked_note" => match name(value) {
                Some(name) => format!("linked note {name}"),
                None => "an encrypted linked note".into(),
            },
            "source_anchor" => {
                let at = chrono::NaiveTime::parse_from_str(value.as_str()?.get(..5)?, "%H:%M");
                format!("journal entry {}", at.ok()?.format(clock))
            }
            "source" => format!("source {}", name(value)?),
            "record_refs" => match value.as_array()?.len() {
                1 => "1 link".into(),
                n => format!("{n} links"),
            },
            "location" => format!("location {}", name(value)?),
            "category" => format!("category {}", name(value)?),
            "actual_minutes" => format!("time taken {}", length(value.as_i64()?)),
            _ => return None,
        })
    };
    [
        "due_on",
        "scheduled_at",
        "other_times",
        "recurrence",
        "priority",
        "duration_minutes",
        "reminder_minutes",
        "snoozed_until",
        "paused",
        "assignee",
        "project",
        "parent",
        "blocked_by",
        "linked_note",
        "source_anchor",
        "source",
        "record_refs",
        "location",
        "category",
        "actual_minutes",
    ]
    .into_iter()
    .filter_map(|field| word(field, lost.get(field)?))
    .collect()
}

/// "45 min", "1 h 30 min", as `fmtMinutes` in clients/app/src/format.ts.
fn length(minutes: i64) -> String {
    match (minutes / 60, minutes % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

/// How long before a task's time its reminder comes: "1 hour before".
fn ahead(minutes: i64) -> String {
    let some = |n: i64, unit: &str| format!("{n} {unit}{} before", if n == 1 { "" } else { "s" });
    match minutes {
        0 => "at the time".into(),
        m if m % 1440 == 0 => some(m / 1440, "day"),
        m if m % 60 == 0 => some(m / 60, "hour"),
        m => format!("{} before", length(m)),
    }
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
    fn beside(&self, other: &Self, zone: Tz, clock: &str) -> String {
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
                parts.push(format!("at {}", at.format(&format!("%a %-d %b {clock}"))));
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
/// a merge's summary: two tasks to merge often have the same title. Then what
/// the merge drops, after [`DROPS`], or nothing.
pub(super) async fn task_differences(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    from: &str,
    into: &str,
) -> Result<(String, String, String), ApiError> {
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
    let [gone, stays] = found.as_slice() else {
        return Ok(Default::default());
    };
    let preferences = preferences::of_account(conn, account).await?;
    let clock = match preferences::get(&preferences, "time_format") == json!("12h") {
        true => "%-I:%M %P",
        false => "%H:%M",
    };
    let ws = Ws {
        zone,
        ..Ws::of_account(account, &preferences)
    };
    let from = tasks::find(conn, &ws, from).await?;
    let mut into = tasks::find(conn, &ws, into).await?;
    let lost = take(conn, &ws, &mut into, &from).await?;
    let mut drops = in_words(&lost, zone, clock).join(", ");
    if !drops.is_empty() {
        drops.insert_str(0, DROPS);
    }
    Ok((
        gone.beside(stays, zone, clock),
        stays.beside(gone, zone, clock),
        drops,
    ))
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
    let not_kept = take(conn, ws, &mut task, &from).await?;
    let names = tags::split(&union(
        steps[0]["attrs"]["tag_names"].as_str().unwrap_or_default(),
        from_attrs["tag_names"].as_str().unwrap_or_default(),
    ));
    // Its waiting reply answers the same message for the task that stays.
    sqlx::query(
        "UPDATE tasks t SET reply_action_id = f.reply_action_id FROM tasks f \
         WHERE t.id = $1 AND f.id = $2 AND t.reply_action_id IS NULL",
    )
    .bind(into.id)
    .bind(from.id)
    .execute(&mut *conn)
    .await?;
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
    let reply: Option<Uuid> = match uuid(&row["reply_action_id"]) {
        Ok(reply) => {
            sqlx::query_scalar("SELECT id FROM ai_actions WHERE id = $1")
                .bind(reply)
                .fetch_optional(&mut *conn)
                .await?
        }
        Err(_) => None,
    };
    row["reply_action_id"] = json!(reply);
    // A row stored before `tasks` had `reminded_for` or `other_times` lacks
    // it, and the columns take no NULL.
    sqlx::query(
        "INSERT INTO tasks SELECT * FROM \
           jsonb_populate_record(NULL::tasks, '{\"reminded_for\": [], \"other_times\": []}'::jsonb || $1) \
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
