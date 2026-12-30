//! Records as `Api::V1::Serializer` answers them to a request without a key
//! ring, for the change feed, today and search: a sealed row answers its
//! ciphertext with its sealed fields null when blank.
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use aquamarine_core::identity::Merges;
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{focus, identity, projects, routines, tasks};
use crate::public_form::form;
use crate::{ApiError, params, time};

fn at(value: Option<NaiveDateTime>, zone: Tz) -> Value {
    value.map_or(Value::Null, |t| json!(time::json(t, zone)))
}

/// `presence`: the text, or null when blank.
fn presence(text: Option<String>) -> Value {
    text.filter(|t| !params::blank(t))
        .map_or(Value::Null, Value::String)
}

fn sealed(ciphertext: &Option<String>) -> bool {
    ciphertext.as_deref().is_some_and(|c| !params::blank(c))
}

pub(crate) const PAGE_COLUMNS: &str = "id, kind, title, icon, body, parent_id, position, template, \
    favorite, draft, archived_at, updated_at, edited_at, link_titles, aliases, category, note_date, ciphertext, key_version";

/// Pages with their tags and publication, less the body when `body` is
/// false (search drops it).
pub(crate) async fn pages(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
    body: bool,
) -> Result<Vec<Value>, ApiError> {
    let ids = rows
        .iter()
        .map(|r| r.try_get("id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let mut names = crate::tags::names(conn, "Page", &ids).await?;
    let publications = sqlx::query(
        "SELECT p.page_id, p.slug, p.title, p.body, p.edited_at, p.published_at, p.expires_at, \
         p.taken_down_at, p.domain_id, d.host FROM publications p \
         LEFT JOIN publishing_domains d ON d.id = p.domain_id WHERE p.page_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let mut published: HashMap<Uuid, &PgRow> = HashMap::new();
    for row in &publications {
        published.entry(row.try_get("page_id")?).or_insert(row);
    }
    let closed = form::closed(conn, &ids).await?;
    let now = time::now();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let id: Uuid = row.try_get("id")?;
        let title: String = row.try_get("title")?;
        let text: String = row.try_get("body")?;
        let updated_at: NaiveDateTime = row.try_get("updated_at")?;
        let page_edited_at: NaiveDateTime = row.try_get("edited_at")?;
        let ciphertext: Option<String> = row.try_get("ciphertext")?;
        let readable = !sealed(&ciphertext);
        let publication = match published.get(&id) {
            None => Value::Null,
            Some(p) => {
                let slug: String = p.try_get("slug")?;
                let host: Option<String> = p.try_get("host")?;
                let domain_id: Option<Uuid> = p.try_get("domain_id")?;
                let expires_at: Option<NaiveDateTime> = p.try_get("expires_at")?;
                let taken_down_at: Option<NaiveDateTime> = p.try_get("taken_down_at")?;
                let edited_at: NaiveDateTime = p.try_get("edited_at")?;
                let stale = if readable {
                    let shown = if params::blank(&title) {
                        "Untitled"
                    } else {
                        title.as_str()
                    };
                    shown != p.try_get::<String, _>("title")?
                        || strip_comments(&text) != p.try_get::<String, _>("body")?
                } else {
                    page_edited_at > edited_at
                };
                let mut out = json!({
                    "path": if domain_id.is_some() { format!("/{slug}") } else { format!("/p/{slug}") },
                    "domain": host,
                    "live": taken_down_at.is_none() && expires_at.is_none_or(|e| e > now),
                    "stale": stale,
                    "published_at": at(p.try_get("published_at")?, zone),
                });
                if closed.contains(&id) {
                    out["closed"] = json!(true);
                }
                out
            }
        };
        let mut page = json!({
            "id": id.to_string(),
            "kind": row.try_get::<String, _>("kind")?,
            "title": title,
            "icon": row.try_get::<Option<String>, _>("icon")?,
            "body": text,
            "parent_id": row.try_get::<Option<Uuid>, _>("parent_id")?.map(|id| id.to_string()),
            "position": row.try_get::<i32, _>("position")?,
            "template": row.try_get::<bool, _>("template")?,
            "favorite": row.try_get::<bool, _>("favorite")?,
            "draft": row.try_get::<bool, _>("draft")?,
            "archived_at": at(row.try_get("archived_at")?, zone),
            "updated_at": time::json(updated_at, zone),
            "edited_at": time::json(page_edited_at, zone),
            "tags": names.remove(&id).unwrap_or_default(),
            "links": row.try_get::<Vec<String>, _>("link_titles")?,
            "aliases": row.try_get::<Vec<String>, _>("aliases")?,
            "category": row.try_get::<Option<String>, _>("category")?,
            "date": row.try_get::<Option<String>, _>("note_date")?,
            "publication": publication,
        });
        if !readable {
            page["title"] = presence(row.try_get("title")?);
            page["body"] = presence(row.try_get("body")?);
            page["ciphertext"] = json!(ciphertext);
            page["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
        }
        if !body && let Value::Object(map) = &mut page {
            map.remove("body");
        }
        out.push(page);
    }
    Ok(out)
}

/// `Publication::RAW_HTML_BLOCK`: HTML blocks that run across blank lines
/// and swallow fences.
static RAW_HTML_BLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?mi)^ {0,3}(?:<(?:pre|script|style|textarea)\b|<[?!])").expect("a valid pattern")
});

/// `Publication.strip_comments`: `%%` and `<!-- -->` comments go, an
/// unclosed one running to the end; comments inside a fenced code block
/// stay unless the text has a raw HTML block.
pub(crate) fn strip_comments(text: &str) -> String {
    let fences = !RAW_HTML_BLOCK.is_match(text);
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        if fences
            && (i == 0 || text[..i].ends_with("\n\n"))
            && let Some(end) = fence_end(text, i)
        {
            out.push_str(&text[i..end]);
            i = end;
        } else if let Some(after) = rest.strip_prefix("%%") {
            i = after.find("%%").map_or(text.len(), |j| i + 2 + j + 2);
        } else if let Some(after) = rest.strip_prefix("<!--") {
            i = after.find("-->").map_or(text.len(), |j| i + 4 + j + 3);
        } else {
            let ch = rest.chars().next().expect("a character");
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// Where `Publication::FENCE` matching at `start` ends: a run of three or
/// more backticks (with no backtick after it on the line) or tildes, the
/// rest of that line, then up to the first line opening with the same run
/// after at most three spaces, or the end of the text.
fn fence_end(text: &str, start: usize) -> Option<usize> {
    let rest = &text[start..];
    let mark = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let run = rest.chars().take_while(|c| *c == mark).count();
    if run < 3 {
        return None;
    }
    let newline = rest[run..].find('\n')?;
    if mark == '`' && rest[run..run + newline].contains('`') {
        return None;
    }
    let fence = &rest[..run];
    let mut line = start + run + newline + 1;
    while line < text.len() {
        let spaces = text[line..]
            .bytes()
            .take(3)
            .take_while(|b| *b == b' ')
            .count();
        let line_end = text[line..].find('\n').map_or(text.len(), |j| line + j);
        if text[line + spaces..].starts_with(fence) {
            return Some(line_end);
        }
        line = line_end + 1;
    }
    Some(text.len())
}

/// A calendar event, or one occurrence of a repeating one with its times.
pub(crate) struct Event {
    pub(crate) row: Arc<PgRow>,
    pub(crate) starts_at: NaiveDateTime,
    pub(crate) ends_at: NaiveDateTime,
}

pub(crate) const EVENT_COLUMNS: &str = "id, title, starts_at, ends_at, all_day, location, meeting_url, \
    description, source, task_id, extension_id, record_id, recurrence, updated_at, record_refs, ciphertext, key_version, \
    timezone, excluded_dates, series_id, original_date, feed_id";

impl Event {
    pub(crate) fn from(row: PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            starts_at: row.try_get("starts_at")?,
            ends_at: row.try_get("ends_at")?,
            row: Arc::new(row),
        })
    }
}

/// Follows the links of an event as the API answers it, the one to the record
/// that an extension made it for included.
pub(crate) fn follow_event(merges: &Merges, event: &mut Value) {
    for field in ["record_refs", "record_id"] {
        merges.follow("", &mut event[field]);
    }
}

pub(crate) async fn events(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    events: &[Event],
) -> Result<Vec<Value>, sqlx::Error> {
    let ids = events
        .iter()
        .map(|e| e.row.try_get("id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let names = crate::tags::names(conn, "CalendarEvent", &ids).await?;
    let mut feed_ids = events
        .iter()
        .map(|e| e.row.try_get::<Option<Uuid>, _>("feed_id"))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    feed_ids.sort_unstable();
    feed_ids.dedup();
    let feeds = crate::integrations::feeds::labels(conn, &feed_ids).await?;
    let google = crate::integrations::google::events::states(conn, &ids).await?;
    let merges = identity::standing(conn, account).await?;
    let mut out = Vec::with_capacity(events.len());
    for (event, id) in events.iter().zip(&ids) {
        let row = &event.row;
        let feed = row
            .try_get::<Option<Uuid>, _>("feed_id")?
            .and_then(|id| feeds.get(&id));
        let refs: String = row.try_get("record_refs")?;
        let ciphertext: Option<String> = row.try_get("ciphertext")?;
        let recurrence: Option<String> = row.try_get("recurrence")?;
        let excluded: String = row.try_get("excluded_dates")?;
        let mut value = json!({
            "id": id.to_string(),
            "title": row.try_get::<String, _>("title")?,
            "starts_at": time::json(event.starts_at, zone),
            "ends_at": time::json(event.ends_at, zone),
            "all_day": row.try_get::<bool, _>("all_day")?,
            "location": row.try_get::<Option<String>, _>("location")?,
            "meeting_url": row.try_get::<Option<String>, _>("meeting_url")?,
            "description": row.try_get::<Option<String>, _>("description")?,
            "source": row.try_get::<String, _>("source")?,
            "task_id": row.try_get::<Option<Uuid>, _>("task_id")?.map(|id| id.to_string()),
            "extension_id": row.try_get::<Option<String>, _>("extension_id")?,
            "record_id": row.try_get::<Option<String>, _>("record_id")?,
            "recurrence": recurrence,
            "excluded_dates": crate::recurrence::excluded(&excluded)
                .iter()
                .map(chrono::NaiveDate::to_string)
                .collect::<Vec<_>>(),
            "series_id": row.try_get::<Option<Uuid>, _>("series_id")?.map(|id| id.to_string()),
            "original_date": row
                .try_get::<Option<chrono::NaiveDate>, _>("original_date")?
                .map(|date| date.to_string()),
            "timezone": row.try_get::<Option<String>, _>("timezone")?,
            "updated_at": time::json(row.try_get("updated_at")?, zone),
            "tags": names.get(id).cloned().unwrap_or_default(),
            "record_refs": refs.split(',').filter(|r| !r.is_empty()).collect::<Vec<_>>(),
        });
        // A repeating event's own times, which an occurrence's differ from;
        // null on an event that does not repeat.
        for (key, column) in [
            ("series_starts_at", "starts_at"),
            ("series_ends_at", "ends_at"),
        ] {
            value[key] = match recurrence {
                Some(_) => json!(time::json(row.try_get(column)?, zone)),
                None => Value::Null,
            };
        }
        // Only on a feed's events: the API fixtures fix every other event's keys.
        if let Some(feed) = feed {
            value["feed"] = feed.clone();
            value["read_only"] = json!(true);
        }
        // Only while events are sent to Google Calendar.
        if let Some(state) = google.get(id) {
            value["google_sync"] = json!(state);
        }
        follow_event(&merges, &mut value);
        if sealed(&ciphertext) {
            for field in [
                "title",
                "location",
                "meeting_url",
                "description",
                "record_refs",
            ] {
                value[field] = presence(row.try_get(field)?);
            }
            value["ciphertext"] = json!(ciphertext);
            value["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
        }
        out.push(value);
    }
    Ok(out)
}

/// Routines as the API answers them, from rows of `routines::COLUMNS`.
pub(crate) async fn routines(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
) -> Result<Vec<Value>, sqlx::Error> {
    let list = rows
        .iter()
        .map(routines::Routine::from)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(routines::serialize(conn, zone, &list)
        .await?
        .iter()
        .map(|r| json!(r))
        .collect())
}

fn step(row: &PgRow) -> Result<Value, sqlx::Error> {
    Ok(json!({
        "id": row.try_get::<Uuid, _>("id")?.to_string(),
        "routine_id": row.try_get::<Uuid, _>("routine_id")?.to_string(),
        "name": row.try_get::<String, _>("name")?,
        "icon": row.try_get::<Option<String>, _>("icon")?,
        "estimated_seconds": row.try_get::<i32, _>("estimated_seconds")?,
        "optional": row.try_get::<bool, _>("optional")?,
        "position": row.try_get::<i32, _>("position")?,
        "page_id": row.try_get::<Option<Uuid>, _>("page_id")?.map(|id| id.to_string()),
    }))
}

fn ids_of(rows: &[PgRow]) -> Result<Vec<Uuid>, sqlx::Error> {
    rows.iter().map(|r| r.try_get("id")).collect()
}

/// The workspace's records of one type the change feed names, serialized
/// and keyed by id; ids with no row in the workspace are left out. `None`
/// for a type Rails has no class for. `user`: the member asking, whose
/// notifications and reads are shown; without one, only notifications for
/// every member, unread.
pub(crate) async fn by_ids(
    conn: &mut PgConnection,
    ws: &tasks::Ws,
    user: Option<Uuid>,
    record_type: &str,
    ids: &[Uuid],
) -> Result<Option<HashMap<Uuid, Value>>, ApiError> {
    let zone = ws.zone;
    macro_rules! fetch {
        ($sql:expr $(,)?) => {
            sqlx::query(&$sql).bind(ids).bind(ws.account_id)
        };
    }
    let (found, values): (Vec<Uuid>, Vec<Value>) = match record_type {
        "Task" => {
            let rows = fetch!(format!(
                "SELECT {} FROM tasks WHERE id = ANY($1) AND account_id = $2",
                tasks::COLUMNS
            ))
            .fetch_all(&mut *conn)
            .await?;
            let stored = tasks::rows(&rows)?;
            let values = tasks::serialize(conn, ws, &stored).await?;
            (
                stored.iter().map(|t| t.id).collect(),
                values.iter().map(|t| json!(t)).collect(),
            )
        }
        "Project" => {
            let rows = fetch!(format!(
                "SELECT {} FROM projects WHERE id = ANY($1) AND account_id = $2",
                projects::COLUMNS
            ))
            .fetch_all(&mut *conn)
            .await?;
            let stored = rows
                .iter()
                .map(projects::Stored::from)
                .collect::<Result<Vec<_>, _>>()?;
            (
                stored.iter().map(|p| p.id).collect(),
                stored.iter().map(|p| json!(p.json(zone))).collect(),
            )
        }
        "Page" => {
            let rows = fetch!(format!(
                "SELECT {PAGE_COLUMNS} FROM pages WHERE id = ANY($1) AND account_id = $2"
            ))
            .fetch_all(&mut *conn)
            .await?;
            (ids_of(&rows)?, pages(conn, zone, &rows, true).await?)
        }
        "CalendarEvent" => {
            let rows = fetch!(format!(
                "SELECT {EVENT_COLUMNS} FROM calendar_events WHERE id = ANY($1) AND account_id = $2"
            ))
            .fetch_all(&mut *conn)
            .await?;
            let found = ids_of(&rows)?;
            let list = rows
                .into_iter()
                .map(Event::from)
                .collect::<Result<Vec<_>, _>>()?;
            (found, events(conn, ws.account_id, zone, &list).await?)
        }
        "FocusSession" => {
            let rows = fetch!(format!(
                "SELECT {} FROM focus_sessions f LEFT JOIN tasks t ON t.id = f.task_id \
                 WHERE f.id = ANY($1) AND f.account_id = $2",
                focus::COLUMNS
            ))
            .fetch_all(&mut *conn)
            .await?;
            let values = rows
                .iter()
                .map(|row| Ok(json!(focus::json(row, zone)?)))
                .collect::<Result<Vec<_>, sqlx::Error>>()?;
            (ids_of(&rows)?, values)
        }
        "Routine" => {
            let rows = fetch!(format!(
                "SELECT {} FROM routines WHERE id = ANY($1) AND account_id = $2",
                routines::COLUMNS
            ))
            .fetch_all(&mut *conn)
            .await?;
            (ids_of(&rows)?, routines(conn, zone, &rows).await?)
        }
        "RoutineStep" => {
            let rows = fetch!(format!(
                "SELECT {} FROM routine_steps WHERE id = ANY($1) AND account_id = $2",
                routines::STEP_COLUMNS
            ))
            .fetch_all(&mut *conn)
            .await?;
            let values = rows.iter().map(step).collect::<Result<Vec<_>, _>>()?;
            (ids_of(&rows)?, values)
        }
        "RoutineRun" => {
            let rows = fetch!(format!(
                "SELECT {} FROM routine_runs WHERE id = ANY($1) AND account_id = $2",
                routines::RUN_COLUMNS
            ))
            .fetch_all(&mut *conn)
            .await?;
            let values = routines::runs_json(conn, zone, &rows).await?;
            (ids_of(&rows)?, values.iter().map(|r| json!(r)).collect())
        }
        "Tag" => {
            let rows =
                fetch!("SELECT id, name, color FROM tags WHERE id = ANY($1) AND account_id = $2")
                    .fetch_all(&mut *conn)
                    .await?;
            let values = rows
                .iter()
                .map(|row| {
                    Ok(json!({
                        "id": row.try_get::<Uuid, _>("id")?.to_string(),
                        "name": row.try_get::<String, _>("name")?,
                        "color": row.try_get::<String, _>("color")?,
                    }))
                })
                .collect::<Result<Vec<_>, sqlx::Error>>()?;
            (ids_of(&rows)?, values)
        }
        "Attachment" => super::attachments::by_ids(conn, ws.account_id, zone, ids)
            .await?
            .into_iter()
            .unzip(),
        super::ink::PAGE_INK
        | super::ink::TASK_INK
        | super::ink::EVENT_INK
        | super::ink::DAY_INK
        | super::ink::RECORD_INK => super::ink::by_ids(conn, ws.account_id, zone, ids)
            .await?
            .into_iter()
            .unzip(),
        "Notification" => super::notifications::by_ids(conn, ws.account_id, user, zone, ids)
            .await?
            .into_iter()
            .unzip(),
        super::ai::left_off::LEFT_OFF => {
            super::ai::left_off::by_ids(conn, ws.account_id, user, zone, ids)
                .await?
                .into_iter()
                .unzip()
        }
        // Which collection it is. `GET /collections` has the rest.
        crate::changes::COLLECTION => {
            let rows = fetch!(
                "SELECT id, extension_id FROM extension_installs \
                 WHERE id = ANY($1) AND account_id = $2"
            )
            .fetch_all(&mut *conn)
            .await?;
            let values = rows
                .iter()
                .map(|row| Ok(json!({ "id": row.try_get::<String, _>("extension_id")? })))
                .collect::<Result<Vec<_>, sqlx::Error>>()?;
            (ids_of(&rows)?, values)
        }
        // `data` is Active Record encrypted; until that is ported (with the
        // extension records routes) a plain record answers it as null.
        crate::changes::EXTENSION_RECORD => {
            let rows = fetch!(format!(
                "SELECT id, extension_id, collection, created_at, updated_at, ciphertext, key_version, \
                 {} FROM extension_records WHERE id = ANY($1) AND account_id = $2",
                super::extension_records::TAG_NAMES
            ))
            .fetch_all(&mut *conn)
            .await?;
            let values = rows
                .iter()
                .map(|row| {
                    let ciphertext: Option<String> = row.try_get("ciphertext")?;
                    let mut value = json!({
                        "id": row.try_get::<Uuid, _>("id")?.to_string(),
                        "extension_id": row.try_get::<String, _>("extension_id")?,
                        "collection": row.try_get::<String, _>("collection")?,
                        "created_at": time::json(row.try_get("created_at")?, zone),
                        "updated_at": time::json(row.try_get("updated_at")?, zone),
                        "tags": row.try_get::<Vec<String>, _>("tags")?,
                    });
                    if sealed(&ciphertext) {
                        value["ciphertext"] = json!(ciphertext);
                        value["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
                    } else {
                        value["data"] = Value::Null;
                    }
                    Ok(value)
                })
                .collect::<Result<Vec<_>, sqlx::Error>>()?;
            (ids_of(&rows)?, values)
        }
        _ => return Ok(None),
    };
    Ok(Some(found.into_iter().zip(values).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comments_go_and_fenced_code_keeps_them() {
        assert_eq!(strip_comments("a %%hidden%% b"), "a  b");
        assert_eq!(strip_comments("a <!-- x --> b %% open"), "a  b ");
        assert_eq!(
            strip_comments("```\n%% kept %%\n```\nafter %%x%%"),
            "```\n%% kept %%\n```\nafter "
        );
        assert_eq!(
            strip_comments("text\n```\n%% x %%\n```"),
            "text\n```\n\n```"
        );
        assert_eq!(
            strip_comments("p\n\n~~~~ rust\n%%a%%\n  ~~~~\n%%b%%"),
            "p\n\n~~~~ rust\n%%a%%\n  ~~~~\n"
        );
        assert_eq!(strip_comments("```\n%%open"), "```\n%%open");
        assert_eq!(
            strip_comments("<pre>\n\n```\n%%a%%\n```"),
            "<pre>\n\n```\n\n```"
        );
    }
}
