//! `changes_since`: what changed in the workspace since a workflow's last good
//! run, for its next one. The tools that read notes for a built-in workflow go
//! on from the same kind of place ([`from`], [`reached`]).
//!
//! A place is the id of a row of `changes`, whose ids are in the order of their
//! commits (`Changes::save`), so nothing is written behind one. A run keeps
//! where it began and what it got through in its context, and [`ended`] moves
//! the workflow's place in the transaction that marks the run done.
//!
//! What must stay true:
//! - No loss: a place passes only what was given, and never the run's start.
//!   Records go in the order of their first change, so that those not given
//!   have none before the place.
//! - What a changed note gives can hold more than what changed, never less.
use std::collections::{BTreeSet, HashMap, HashSet};

use aquamarine_core::note_search::telling;
use chrono::NaiveDateTime;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::servers::first;
use super::toolbox::{Outside, Toolbox};
use super::workspace;
use crate::changes::EXTENSION_RECORD;
use crate::routes::pages::versions::WROTE;
use crate::routes::tasks::Ws;
use crate::routes::web_read::marked_untrusted;
use crate::routes::{extensions, identity};
use crate::{ApiError, auth, encryption, params};

pub(super) const TOOL: &str = "changes_since";
pub(super) const DESCRIPTION: &str = "What changed since this workflow's last successful run: \
    new, edited and deleted records of one kind, oldest change first. Use it in place of a list \
    when the instructions ask for what is new or changed. A note has its new and changed \
    paragraphs only, each after its heading. When the answer has `next`, there is more: call \
    again with it as `after`.";
/// The run's context key: for each kind, `from`, `start` and `reached`.
const CONTEXT: &str = "changes_since";

/// The most characters of an answer, below where a run's copy is cut, and of
/// one record in it.
const ANSWER_CHARS: usize = 17_000;
const RECORD_CHARS: usize = 4_000;
/// Of one field of a task, an event or a record.
const FIELD_CHARS: usize = 1_000;
const CUT: &str = " … (cut)";
/// The most records looked at for one answer.
const RECORDS: i64 = 200;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Note,
    Task,
    Event,
    Record,
}

impl Kind {
    const ALL: [Self; 4] = [Self::Note, Self::Task, Self::Event, Self::Record];

    fn name(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Task => "task",
            Self::Event => "event",
            Self::Record => "record",
        }
    }

    fn record_type(self) -> &'static str {
        match self {
            Self::Note => "Page",
            Self::Task => "Task",
            Self::Event => "CalendarEvent",
            Self::Record => EXTENSION_RECORD,
        }
    }

    /// Whether the run may read any of the kind. Records are checked one
    /// extension at a time.
    fn allowed(self, tools: &Toolbox) -> bool {
        match self {
            Self::Note => tools.allows("read:notes"),
            Self::Task => tools.allows("read:tasks"),
            Self::Event => tools.allows("read:calendar"),
            Self::Record => true,
        }
    }

    /// How a run reads the kind without this tool.
    fn lists(self) -> &'static str {
        match self {
            Self::Note => "notes_list and notes_get",
            Self::Task => "tasks_list",
            Self::Event => "events_list",
            Self::Record => "the extension's own list tools",
        }
    }
}

pub(super) fn input_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "enum": Kind::ALL.map(Kind::name), "description": "`record` is an extension's record" },
            "after": { "type": "string", "description": "The `next` of the answer before" },
        },
        "required": ["kind"],
    })
}

/// Where a run reads on from.
pub(super) enum From {
    /// After this row of `changes`.
    Change(i64),
    /// No run has read yet.
    First,
    /// The place is older than the changes kept.
    TooOld,
}

/// Where the run `run` of a workflow reads the `kind` on from. The first call
/// decides it for the whole run.
pub(super) async fn from(
    conn: &mut PgConnection,
    run: Uuid,
    kind: &str,
) -> Result<From, sqlx::Error> {
    // The place is the run's start: what is committed later has a later id.
    let place: Option<Value> = sqlx::query_scalar(
        "UPDATE ai_runs r SET context = r.context || jsonb_build_object($2::text, \
           COALESCE(r.context->$2, '{}') || jsonb_build_object($3::text, \
             COALESCE(r.context->$2->$3, jsonb_build_object( \
               'from', w.read_changes->$3, \
               'start', (SELECT max(c.id) FROM changes c WHERE c.account_id = r.account_id \
                 AND c.created_at <= r.created_at))))) \
         FROM workflows w WHERE r.id = $1 AND w.id = r.workflow_id \
         RETURNING r.context->$2->$3",
    )
    .bind(run)
    .bind(CONTEXT)
    .bind(kind)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(from) = place.as_ref().and_then(|place| place["from"].as_i64()) else {
        return Ok(From::First);
    };
    let kept: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM changes c JOIN ai_runs r ON r.account_id = c.account_id \
         WHERE r.id = $1 AND c.id = $2)",
    )
    .bind(run)
    .bind(from)
    .fetch_one(conn)
    .await?;
    Ok(if kept {
        From::Change(from)
    } else {
        From::TooOld
    })
}

/// Keeps how far the run got with `kind`: through the change `to`, or with
/// `None` through everything until its start.
pub(super) async fn reached(
    conn: &mut PgConnection,
    run: Uuid,
    kind: &str,
    to: Option<i64>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_runs SET context = jsonb_set(context, ARRAY[$2::text, $3::text, 'reached'], \
         to_jsonb(GREATEST((context->$2->$3->>'reached')::bigint, \
           LEAST($4, (context->$2->$3->>'start')::bigint)))) \
         WHERE id = $1 AND (context->$2->$3->>'start') IS NOT NULL",
    )
    .bind(run)
    .bind(CONTEXT)
    .bind(kind)
    .bind(to)
    .execute(conn)
    .await?;
    Ok(())
}

/// After the run `run` ended, in the transaction that marked it: one that is
/// done, and was no try, moves its workflow's places to what it got through.
pub(super) async fn ended(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE workflows w SET read_changes = w.read_changes || got.places \
         FROM ai_runs r CROSS JOIN LATERAL (SELECT jsonb_object_agg(key, value->'reached') AS places \
           FROM jsonb_each(r.context->$2::text) WHERE value ? 'reached') got \
         WHERE r.id = $1 AND w.id = r.workflow_id AND r.status = 'done' \
         AND NOT r.context ? 'replay' AND got.places IS NOT NULL",
    )
    .bind(run)
    .bind(CONTEXT)
    .execute(conn)
    .await?;
    Ok(())
}

/// A record that changed since the place.
struct Changed {
    id: Uuid,
    /// Its first change since then, and when its text was first written.
    first: i64,
    at: NaiveDateTime,
    created: bool,
    deleted: bool,
    fields: Vec<String>,
    /// Whether one of them can have changed a note's text.
    wrote: bool,
    extension: Option<String>,
    title: Option<String>,
}

/// The tool's answer, and whether it is an error.
pub(super) async fn answer(
    conn: &mut PgConnection,
    ws: &Ws,
    run: Uuid,
    tools: &Toolbox,
    args: &Value,
) -> Result<(String, bool), ApiError> {
    let kind = args.get("kind").map(params::to_s).unwrap_or_default();
    let Some(kind) = Kind::ALL.into_iter().find(|k| k.name() == kind) else {
        return Ok(("kind must be note, task, event or record.".into(), true));
    };
    if !kind.allowed(tools) {
        return Ok((format!("This run can't read {}s.", kind.name()), true));
    }
    let from = match from(conn, run, kind.name()).await? {
        From::Change(from) => from,
        none => {
            reached(conn, run, kind.name(), None).await?;
            let why = match none {
                From::TooOld => "The last run that read them is too long ago to say what changed.",
                _ => "No run of this workflow has read them before.",
            };
            let say = format!("{why} Read them with {} this time.", kind.lists());
            return Ok((
                json!({ "first_read": true, "note": say }).to_string(),
                false,
            ));
        }
    };
    let after = args.get("after").filter(|after| params::present(after));
    let after = match after.map(|after| params::to_s(after).trim().parse::<i64>()) {
        None => from,
        Some(Ok(after)) if after >= from => {
            let got: Option<i64> = sqlx::query_scalar(
                "SELECT (context->$2::text->$3::text->>'next')::bigint FROM ai_runs WHERE id = $1",
            )
            .bind(run)
            .bind(CONTEXT)
            .bind(kind.name())
            .fetch_one(&mut *conn)
            .await?;
            // A place passes only what was given.
            if got.is_none_or(|got| after > got) {
                return Ok((
                    "after must be the `next` of an earlier answer.".into(),
                    true,
                ));
            }
            after
        }
        Some(_) => {
            return Ok((
                "after must be the `next` of an earlier answer.".into(),
                true,
            ));
        }
    };
    let changed = changed(conn, ws.account_id, kind, from, after).await?;
    let full = changed.len() as i64 == RECORDS;
    let mut given = given(conn, ws, tools, kind, from, &changed).await?;
    let mut out = json!({ "kind": kind.name() });
    let (mut changes, mut deleted) = (Vec::new(), Vec::new());
    let (mut chars, mut sealed) = (0, 0);
    let mut last = None;
    let mut cut = full;
    let mut ids = Vec::new();
    for record in &changed {
        let found = given.remove(&record.id).unwrap_or(Given::Hidden);
        let size = match &found {
            Given::Changed(value) | Given::Deleted(value) => value.to_string().chars().count(),
            Given::Sealed | Given::Hidden => 0,
        };
        if chars > 0 && chars + size > ANSWER_CHARS {
            cut = true;
            break;
        }
        chars += size;
        last = Some(record.first);
        match found {
            Given::Changed(value) => {
                ids.push(record.id);
                changes.push(value);
            }
            Given::Deleted(value) => {
                ids.push(record.id);
                deleted.push(value);
            }
            Given::Sealed => sealed += 1,
            Given::Hidden => {}
        }
    }
    out["changes"] = json!(changes);
    if !deleted.is_empty() {
        out["deleted"] = json!(deleted);
    }
    if sealed > 0 {
        out["encrypted"] = json!(format!(
            "{sealed} end-to-end encrypted {}{} changed and left out: the server can't read them.",
            kind.name(),
            if sealed == 1 { "" } else { "s" }
        ));
    }
    match last.filter(|_| cut) {
        Some(last) => {
            out["next"] = json!(last.to_string());
            reached(conn, run, kind.name(), Some(last)).await?;
            sqlx::query(
                "UPDATE ai_runs SET context = jsonb_set(context, ARRAY[$2::text, $3::text, 'next'], \
                 to_jsonb(GREATEST((context->$2->$3->>'next')::bigint, $4))) WHERE id = $1",
            )
            .bind(run)
            .bind(CONTEXT)
            .bind(kind.name())
            .bind(last)
            .execute(&mut *conn)
            .await?;
        }
        None => reached(conn, run, kind.name(), None).await?,
    }
    tools.read_outside(Outside::synced(conn, ws.account_id, &ids).await?);
    Ok((out.to_string(), false))
}

/// The records of `kind` changed after `from`, in the order of their first
/// change, from the one after `after` on.
async fn changed(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    from: i64,
    after: i64,
) -> Result<Vec<Changed>, sqlx::Error> {
    let rows = sqlx::query(&format!(
        "SELECT record_id, min(id) AS first, bool_or({WROTE}) AS wrote, COALESCE(min(created_at) FILTER (WHERE {WROTE}), min(created_at)) AS at, \
         (array_agg(action ORDER BY id))[1] = 'created' AS created, \
         (array_agg(action ORDER BY id DESC))[1] = 'deleted' AS deleted, \
         (array_agg(title ORDER BY id DESC))[1] AS title, max(extension_id) AS extension, \
         COALESCE((SELECT array_agg(DISTINCT f) FROM changes o, unnest(o.fields) f \
           WHERE o.account_id = $1 AND o.record_id = c.record_id AND o.id > $3), '{{}}') AS fields \
         FROM changes c WHERE account_id = $1 AND record_type = $2 AND id > $3 \
         GROUP BY record_id HAVING min(id) > $4 ORDER BY first LIMIT $5"
    ))
    .bind(account)
    .bind(kind.record_type())
    .bind(from)
    .bind(after)
    .bind(RECORDS)
    .fetch_all(conn)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(Changed {
                id: row.try_get("record_id")?,
                first: row.try_get("first")?,
                at: row.try_get("at")?,
                created: row.try_get("created")?,
                deleted: row.try_get("deleted")?,
                fields: row.try_get("fields")?,
                wrote: row.try_get("wrote")?,
                extension: row.try_get("extension")?,
                title: row.try_get("title")?,
            })
        })
        .collect()
}

enum Given {
    Changed(Value),
    Deleted(Value),
    Sealed,
    /// Out of the run's reach, or nothing to tell.
    Hidden,
}

async fn given(
    conn: &mut PgConnection,
    ws: &Ws,
    tools: &Toolbox,
    kind: Kind,
    from: i64,
    changed: &[Changed],
) -> Result<HashMap<Uuid, Given>, ApiError> {
    let mut out = HashMap::new();
    let installed: HashSet<String> =
        sqlx::query_scalar("SELECT extension_id FROM extension_installs WHERE account_id = $1")
            .bind(ws.account_id)
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    let reads = |record: &Changed| {
        kind != Kind::Record
            || record.extension.as_ref().is_some_and(|id| {
                installed.contains(id)
                    && extensions::enabled_for(tools.preferences(), id)
                    && tools.allows(&auth::extension_scope("read:extensions", id))
            })
    };
    let readable: Vec<&Changed> = changed.iter().filter(|record| reads(record)).collect();
    // One made and deleted since the last run was never seen by it.
    for record in readable.iter().filter(|r| r.deleted && !r.created) {
        let title = match kind {
            Kind::Record => {
                let key = encryption::key()?;
                record.title.as_ref().and_then(|t| key.decrypt(t).ok())
            }
            _ => record.title.clone(),
        };
        out.insert(record.id, Given::Deleted(gone(record.id, title)));
    }
    let there: Vec<&Changed> = readable.into_iter().filter(|r| !r.deleted).collect();
    if kind == Kind::Note {
        for record in there {
            out.insert(record.id, note(conn, ws, from, record).await?);
        }
        return Ok(out);
    }
    let mut ids: Vec<Uuid> = there.iter().map(|record| record.id).collect();
    if kind == Kind::Record {
        let hidden = identity::merged_into(conn, ws.account_id, EXTENSION_RECORD, &ids).await?;
        ids.retain(|id| !hidden.contains_key(id));
    }
    let mut found = workspace::serialized(conn, ws, kind.record_type(), &ids).await?;
    for value in &mut found {
        let id = value["id"].as_str().and_then(|id| Uuid::parse_str(id).ok());
        let Some(record) = there.iter().find(|record| Some(record.id) == id) else {
            continue;
        };
        if value.get("ciphertext").is_some_and(params::present) {
            out.insert(record.id, Given::Sealed);
            continue;
        }
        let mut value = brief(value);
        value["change"] = json!(if record.created { "new" } else { "edited" });
        if !record.created && !record.fields.is_empty() {
            value["changed_fields"] = json!(record.fields);
        }
        out.insert(record.id, Given::Changed(value));
    }
    Ok(out)
}

fn gone(id: Uuid, title: Option<String>) -> Value {
    let mut value = json!({ "id": id });
    if let Some(title) = title.filter(|title| !title.is_empty()) {
        value["title"] = json!(title);
    }
    value
}

/// A record without its empty fields, its long texts cut.
fn brief(value: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .filter(|(_, v)| {
                    params::present(v) && !matches!(v, Value::Array(a) if a.is_empty())
                })
                .map(|(key, v)| (key.clone(), brief(v)))
                .collect::<Map<_, _>>(),
        ),
        Value::String(text) if text.chars().count() > FIELD_CHARS => {
            json!(format!("{}{CUT}", first(text, FIELD_CHARS)))
        }
        other => other.clone(),
    }
}

/// The words of what changed after `from`, for a reader that only looks at some
/// of it again. `None` when there is too much of it to say.
pub(super) async fn words(
    conn: &mut PgConnection,
    ws: &Ws,
    tools: &Toolbox,
    from: i64,
) -> Result<Option<BTreeSet<String>>, ApiError> {
    let mut words = BTreeSet::new();
    for kind in Kind::ALL.into_iter().filter(|kind| kind.allowed(tools)) {
        let changed = changed(conn, ws.account_id, kind, from, from).await?;
        if changed.len() as i64 == RECORDS {
            return Ok(None);
        }
        for found in given(conn, ws, tools, kind, from, &changed).await?.values() {
            let Given::Changed(value) = found else {
                continue;
            };
            if !add_words(value, &mut words) {
                return Ok(None);
            }
        }
    }
    Ok(Some(words))
}

/// Adds the words of the texts in `value`; answers false when one was cut.
fn add_words(value: &Value, words: &mut BTreeSet<String>) -> bool {
    match value {
        Value::Object(fields) => {
            let mut fields = fields.iter();
            fields.all(|(key, v)| match key.as_str() {
                "cut" => false,
                "change" | "changed_fields" => true,
                _ => add_words(v, words),
            })
        }
        Value::Array(items) => items.iter().all(|item| add_words(item, words)),
        Value::String(text) => {
            words.extend(telling(text));
            !text.ends_with(CUT)
        }
        _ => true,
    }
}

/// A changed note: its paragraphs that are new since the place.
async fn note(
    conn: &mut PgConnection,
    ws: &Ws,
    from: i64,
    record: &Changed,
) -> Result<Given, ApiError> {
    let row: Option<(String, String, String, bool, bool)> = sqlx::query_as(
        "SELECT title, COALESCE(body, ''), kind, ciphertext IS NOT NULL, archived_at IS NOT NULL \
         FROM pages WHERE account_id = $1 AND id = $2 AND kind IN ('page', 'canvas')",
    )
    .bind(ws.account_id)
    .bind(record.id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((title, body, kind, sealed, archived)) = row else {
        return Ok(Given::Hidden);
    };
    if sealed {
        return Ok(Given::Sealed);
    }
    if archived {
        return Ok(match record.created {
            true => Given::Hidden,
            false => {
                let mut value = gone(record.id, Some(title));
                if marked_untrusted(&body) {
                    value["untrusted"] = json!(true);
                }
                Given::Deleted(value)
            }
        });
    }
    let mut out = json!({
        "id": record.id, "title": title, "change": if record.created { "new" } else { "edited" },
    });
    if marked_untrusted(&body) {
        out["untrusted"] = json!(true);
    }
    // A canvas is no text.
    if kind == "canvas" {
        return Ok(Given::Changed(out));
    }
    let other: Vec<&String> = record.fields.iter().filter(|f| *f != "body").collect();
    if !record.created && !other.is_empty() {
        out["changed_fields"] = json!(other);
    }
    // Nobody was told the text of a note while it was archived.
    let back = record.fields.iter().any(|f| f == "archived_at");
    if !record.created && !record.wrote && !back {
        return Ok(Given::Changed(out));
    }
    // None for a new note, and for one that was blank or whose text then isn't
    // kept: all of it is given.
    let earlier = match record.created || back {
        true => None,
        false => earlier(conn, ws.account_id, from, record).await?,
    };
    let new = paragraphs(&body, earlier.as_deref());
    let kept: HashSet<&str> = body.lines().map(str::trim).collect();
    let before = earlier.iter().flat_map(|text| text.lines().map(str::trim));
    let removed = before
        .filter(|l| !l.is_empty() && !kept.contains(l))
        .count();
    if !new.is_empty() {
        out["paragraphs"] = json!(new);
    }
    if removed > 0 {
        out["paragraphs_removed"] = json!(removed);
    }
    Ok(Given::Changed(cut(out)))
}

/// The note with its paragraphs up to [`RECORD_CHARS`], saying so.
fn cut(mut note: Value) -> Value {
    let text = note["paragraphs"].as_str().unwrap_or_default();
    if text.chars().count() > RECORD_CHARS {
        note["paragraphs"] = json!(first(text, RECORD_CHARS));
        note["cut"] = json!("There is more: read the note with notes_get.");
    }
    note
}

/// The note's text at the place: the one that its first write since then
/// replaced. None when that one isn't kept as a version: an older version can
/// have a line that was gone at the place and came back since.
async fn earlier(
    conn: &mut PgConnection,
    account: Uuid,
    from: i64,
    record: &Changed,
) -> Result<Option<String>, sqlx::Error> {
    // A write keeps the text it replaces and is logged a moment later, so that
    // version is from after the last write before the place.
    let before: Option<NaiveDateTime> = sqlx::query_scalar(&format!(
        "SELECT max(c.created_at) FROM changes c WHERE c.account_id = $1 AND c.id <= $3 \
         AND (c.id = $3 OR c.record_id = $2 AND {WROTE})"
    ))
    .bind(account)
    .bind(record.id)
    .bind(from)
    .fetch_one(&mut *conn)
    .await?;
    let versions: Vec<(String, NaiveDateTime)> = sqlx::query_as(
        "SELECT body, created_at FROM page_versions WHERE page_id = $1 \
         AND account_id = $2 AND ciphertext IS NULL AND named_at IS NULL ORDER BY created_at",
    )
    .bind(record.id)
    .bind(account)
    .fetch_all(conn)
    .await?;
    let after = versions.partition_point(|(_, replaced)| before.is_some_and(|at| *replaced <= at));
    let kept = versions.into_iter().nth(after);
    Ok(kept
        .filter(|(_, replaced)| *replaced <= record.at)
        .map(|(text, _)| text))
}

/// The lines of `body` that `earlier` doesn't have as often, each after the
/// heading it is under. Without `earlier`, all of them.
fn paragraphs(body: &str, earlier: Option<&str>) -> String {
    let mut left: HashMap<&str, usize> = HashMap::new();
    for line in earlier.unwrap_or_default().lines().map(str::trim) {
        *left.entry(line).or_default() += 1;
    }
    let mut out: Vec<&str> = Vec::new();
    let mut heading: Option<&str> = None;
    let mut fenced = false;
    for line in body.lines() {
        let text = line.trim();
        if text.is_empty() {
            continue;
        }
        if text.starts_with("```") || text.starts_with("~~~") {
            fenced = !fenced;
        }
        let had = left.get_mut(text).filter(|n| **n > 0);
        let new = had.map(|n| *n -= 1).is_none();
        let marks = text.bytes().take_while(|b| *b == b'#').count();
        let is_heading = !fenced && (1..=6).contains(&marks) && text[marks..].starts_with(' ');
        if new {
            out.extend(heading.take().filter(|_| !is_heading));
            out.push(line.trim_end());
        }
        if is_heading {
            heading = (!new).then_some(text);
        }
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_changed_note_gives_each_line_that_the_earlier_text_lacks() {
        let body = "# Fair\n\nHall B\n\n## Costs\n- Tent 40\n- Tent 40\n- Food 90\n\n## Who\nSam";
        // The second of two same lines is new.
        let once = body.replacen("- Tent 40\n", "", 1);
        assert_eq!(paragraphs(body, Some(&once)), "## Costs\n- Tent 40");
        assert_eq!(paragraphs(body, Some(body)), "");
        assert_eq!(
            paragraphs(body, None).lines().count(),
            body.split('\n').filter(|l| !l.is_empty()).count()
        );
    }
}
