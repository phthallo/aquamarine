//! Records as `Api::V1::Serializer` answers them to a request without a key
//! ring, for the change feed, today and search: a sealed row answers its
//! ciphertext with its sealed fields null when blank.
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{projects, tasks};
use crate::params;
use crate::time;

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

/// Seconds between two times, truncated as Ruby's `(a - b).to_i` does.
pub(crate) fn seconds(from: NaiveDateTime, to: NaiveDateTime) -> i64 {
    (to - from).num_microseconds().unwrap_or(0) / 1_000_000
}

pub(crate) const PAGE_COLUMNS: &str = "id, kind, title, icon, body, parent_id, position, template, \
    favorite, archived_at, updated_at, link_titles, aliases, category, note_date, ciphertext, key_version";

/// Pages with their tags and publication, less the body when `body` is
/// false (search drops it).
pub(crate) async fn pages(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
    body: bool,
) -> Result<Vec<Value>, sqlx::Error> {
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
    let now = time::now();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let id: Uuid = row.try_get("id")?;
        let title: String = row.try_get("title")?;
        let text: String = row.try_get("body")?;
        let updated_at: NaiveDateTime = row.try_get("updated_at")?;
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
                    updated_at > edited_at
                };
                json!({
                    "path": if domain_id.is_some() { format!("/{slug}") } else { format!("/p/{slug}") },
                    "domain": host,
                    "live": taken_down_at.is_none() && expires_at.is_none_or(|e| e > now),
                    "stale": stale,
                    "published_at": at(p.try_get("published_at")?, zone),
                })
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
            "archived_at": at(row.try_get("archived_at")?, zone),
            "updated_at": time::json(updated_at, zone),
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

/// A calendar event, or one yearly occurrence of it with shifted times.
pub(crate) struct Event {
    pub(crate) row: Arc<PgRow>,
    pub(crate) starts_at: NaiveDateTime,
    pub(crate) ends_at: NaiveDateTime,
}

pub(crate) const EVENT_COLUMNS: &str = "id, title, starts_at, ends_at, all_day, location, meeting_url, \
    description, source, task_id, extension_id, record_id, recurrence, updated_at, record_refs, ciphertext, key_version";

impl Event {
    pub(crate) fn from(row: PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            starts_at: row.try_get("starts_at")?,
            ends_at: row.try_get("ends_at")?,
            row: Arc::new(row),
        })
    }
}

pub(crate) async fn events(
    conn: &mut PgConnection,
    zone: Tz,
    events: &[Event],
) -> Result<Vec<Value>, sqlx::Error> {
    let ids = events
        .iter()
        .map(|e| e.row.try_get("id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let names = crate::tags::names(conn, "CalendarEvent", &ids).await?;
    let mut out = Vec::with_capacity(events.len());
    for (event, id) in events.iter().zip(&ids) {
        let row = &event.row;
        let refs: String = row.try_get("record_refs")?;
        let ciphertext: Option<String> = row.try_get("ciphertext")?;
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
            "recurrence": row.try_get::<Option<String>, _>("recurrence")?,
            "updated_at": time::json(row.try_get("updated_at")?, zone),
            "tags": names.get(id).cloned().unwrap_or_default(),
            "record_refs": refs.split(',').filter(|r| !r.is_empty()).collect::<Vec<_>>(),
        });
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

/// `RoutineStep::HISTORY`.
const HISTORY: i64 = 7;

/// Each step's `predicted_seconds`: the median of its last completed runs
/// once it has two, else its estimate.
async fn step_predictions(
    conn: &mut PgConnection,
    steps: &[(Uuid, i64)],
) -> Result<HashMap<Uuid, i64>, sqlx::Error> {
    let ids: Vec<Uuid> = steps.iter().map(|(id, _)| *id).collect();
    let rows = sqlx::query(
        "SELECT routine_step_id, started_at, ended_at, paused_seconds FROM ( \
           SELECT *, ROW_NUMBER() OVER (PARTITION BY routine_step_id ORDER BY ended_at DESC) AS history_rank \
           FROM routine_step_runs WHERE outcome = 'done' AND started_at IS NOT NULL \
           AND routine_step_id = ANY($1)) ranked \
         WHERE history_rank <= $2 ORDER BY ended_at DESC",
    )
    .bind(&ids)
    .bind(HISTORY)
    .fetch_all(&mut *conn)
    .await?;
    let now = time::now();
    let mut actuals: HashMap<Uuid, Vec<i64>> = HashMap::new();
    for row in rows {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: Option<NaiveDateTime> = row.try_get("ended_at")?;
        let paused: i32 = row.try_get("paused_seconds")?;
        actuals
            .entry(row.try_get("routine_step_id")?)
            .or_default()
            .push(seconds(started, ended.unwrap_or(now)) - i64::from(paused));
    }
    Ok(steps
        .iter()
        .map(|(id, estimate)| {
            let mut samples = actuals.remove(id).unwrap_or_default();
            if samples.len() < 2 {
                return (*id, *estimate);
            }
            samples.sort_unstable();
            let mid = samples.len() / 2;
            let median = if samples.len() % 2 == 1 {
                samples[mid]
            } else {
                ((samples[mid - 1] + samples[mid]) as f64 / 2.0).round() as i64
            };
            (*id, median)
        })
        .collect())
}

pub(crate) const ROUTINE_COLUMNS: &str =
    "id, name, icon, color, days, halfway_cue, sound, position, archived_at, updated_at, finish_by";

/// Routines with their steps and the steps' predictions.
pub(crate) async fn routines(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
) -> Result<Vec<Value>, sqlx::Error> {
    let ids = rows
        .iter()
        .map(|r| r.try_get("id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let step_rows = sqlx::query(
        "SELECT id, routine_id, name, icon, estimated_seconds, optional, position, page_id \
         FROM routine_steps WHERE routine_id = ANY($1) ORDER BY position, created_at",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let estimates = step_rows
        .iter()
        .map(|r| {
            Ok((
                r.try_get("id")?,
                i64::from(r.try_get::<i32, _>("estimated_seconds")?),
            ))
        })
        .collect::<Result<Vec<(Uuid, i64)>, sqlx::Error>>()?;
    let predicted = step_predictions(conn, &estimates).await?;
    let mut steps: HashMap<Uuid, Vec<Value>> = HashMap::new();
    let mut totals: HashMap<Uuid, i64> = HashMap::new();
    for row in &step_rows {
        let id: Uuid = row.try_get("id")?;
        let routine: Uuid = row.try_get("routine_id")?;
        let seconds = predicted.get(&id).copied().unwrap_or(0);
        *totals.entry(routine).or_default() += seconds;
        steps.entry(routine).or_default().push(json!({
            "id": id.to_string(),
            "name": row.try_get::<String, _>("name")?,
            "icon": row.try_get::<Option<String>, _>("icon")?,
            "estimated_seconds": row.try_get::<i32, _>("estimated_seconds")?,
            "optional": row.try_get::<bool, _>("optional")?,
            "position": row.try_get::<i32, _>("position")?,
            "page_id": row.try_get::<Option<Uuid>, _>("page_id")?.map(|id| id.to_string()),
            "predicted_seconds": seconds,
        }));
    }
    let mut out = Vec::with_capacity(rows.len());
    for (row, id) in rows.iter().zip(&ids) {
        let finish_by: Option<NaiveTime> = row.try_get("finish_by")?;
        out.push(json!({
            "id": id.to_string(),
            "name": row.try_get::<String, _>("name")?,
            "icon": row.try_get::<Option<String>, _>("icon")?,
            "color": row.try_get::<String, _>("color")?,
            "days": row.try_get::<Vec<String>, _>("days")?,
            "halfway_cue": row.try_get::<bool, _>("halfway_cue")?,
            "sound": row.try_get::<bool, _>("sound")?,
            "position": row.try_get::<i32, _>("position")?,
            "archived_at": at(row.try_get("archived_at")?, zone),
            "updated_at": time::json(row.try_get("updated_at")?, zone),
            "finish_by": finish_by.map(|t| clock(t, zone)),
            "predicted_seconds": totals.get(id).copied().unwrap_or(0),
            "steps": steps.remove(id).unwrap_or_default(),
        }));
    }
    Ok(out)
}

/// A `time` column as Rails reads it: 2000-01-01 at that UTC time, in the
/// workspace's zone, as `%H:%M`.
fn clock(t: NaiveTime, zone: Tz) -> String {
    let utc = NaiveDate::from_ymd_opt(2000, 1, 1)
        .expect("a date")
        .and_time(t);
    zone.from_utc_datetime(&utc).format("%H:%M").to_string()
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

/// A run's step as `RoutineRun#step_runs` loads it, with its step's name.
struct StepRun {
    id: Uuid,
    step_id: Uuid,
    name: String,
    icon: Option<String>,
    optional: bool,
    position: i32,
    predicted: i64,
    started_at: Option<NaiveDateTime>,
    ended_at: Option<NaiveDateTime>,
    paused: i64,
    outcome: Option<String>,
}

impl StepRun {
    fn elapsed(&self, now: NaiveDateTime) -> i64 {
        self.started_at.map_or(0, |started| {
            seconds(started, self.ended_at.unwrap_or(now)) - self.paused
        })
    }

    fn remaining(&self) -> bool {
        self.ended_at.is_none() && self.outcome.is_none()
    }
}

async fn runs(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
) -> Result<Vec<Value>, sqlx::Error> {
    let ids = rows
        .iter()
        .map(|r| r.try_get("id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let step_rows = sqlx::query(
        "SELECT sr.id, sr.routine_run_id, sr.routine_step_id, sr.position, sr.predicted_seconds, \
         sr.started_at, sr.ended_at, sr.paused_seconds, sr.outcome, s.name, s.icon, s.optional \
         FROM routine_step_runs sr JOIN routine_steps s ON s.id = sr.routine_step_id \
         WHERE sr.routine_run_id = ANY($1) ORDER BY sr.position",
    )
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let mut by_run: HashMap<Uuid, Vec<StepRun>> = HashMap::new();
    for row in &step_rows {
        by_run
            .entry(row.try_get("routine_run_id")?)
            .or_default()
            .push(StepRun {
                id: row.try_get("id")?,
                step_id: row.try_get("routine_step_id")?,
                name: row.try_get("name")?,
                icon: row.try_get("icon")?,
                optional: row.try_get("optional")?,
                position: row.try_get("position")?,
                predicted: row.try_get::<i32, _>("predicted_seconds")?.into(),
                started_at: row.try_get("started_at")?,
                ended_at: row.try_get("ended_at")?,
                paused: row.try_get::<i32, _>("paused_seconds")?.into(),
                outcome: row.try_get("outcome")?,
            });
    }
    let now = time::now();
    let mut out = Vec::with_capacity(rows.len());
    for (row, id) in rows.iter().zip(&ids) {
        let steps = by_run.remove(id).unwrap_or_default();
        let status: String = row.try_get("status")?;
        let target: Option<NaiveDateTime> = row.try_get("target_finish_at")?;
        let running = status == "running";
        let current = if running {
            steps.iter().find(|s| s.remaining())
        } else {
            None
        };
        let (predicted_finish_at, behind_seconds) = if running {
            let mut remaining: i64 = steps
                .iter()
                .filter(|s| s.remaining())
                .map(|s| {
                    if current.is_some_and(|c| c.id == s.id) || !s.optional {
                        s.predicted
                    } else {
                        0
                    }
                })
                .sum();
            if let Some(c) = current {
                remaining -= c.elapsed(now).min(c.predicted);
            }
            let finish = now + chrono::TimeDelta::seconds(remaining);
            let behind = target.map_or(0, |t| seconds(t, finish));
            (at(Some(finish), zone), json!(behind))
        } else {
            (Value::Null, Value::Null)
        };
        out.push(json!({
            "id": id.to_string(),
            "routine_id": row.try_get::<Uuid, _>("routine_id")?.to_string(),
            "started_at": time::json(row.try_get("started_at")?, zone),
            "finished_at": at(row.try_get("finished_at")?, zone),
            "target_finish_at": at(target, zone),
            "status": status,
            "predicted_finish_at": predicted_finish_at,
            "behind_seconds": behind_seconds,
            "current_step_run_id": current.map(|c| c.id.to_string()),
            "steps": steps.iter().map(|s| json!({
                "id": s.id.to_string(),
                "step_id": s.step_id.to_string(),
                "name": s.name,
                "icon": s.icon,
                "optional": s.optional,
                "position": s.position,
                "predicted_seconds": s.predicted,
                "started_at": at(s.started_at, zone),
                "ended_at": at(s.ended_at, zone),
                "outcome": s.outcome,
                "elapsed_seconds": s.elapsed(now),
            })).collect::<Vec<_>>(),
        }));
    }
    Ok(out)
}

fn ids_of(rows: &[PgRow]) -> Result<Vec<Uuid>, sqlx::Error> {
    rows.iter().map(|r| r.try_get("id")).collect()
}

/// The records of one type the change feed names, serialized and keyed by
/// id; ids with no row are left out. `None` for a type Rails has no class
/// for.
pub(crate) async fn by_ids(
    conn: &mut PgConnection,
    ws: &tasks::Ws,
    record_type: &str,
    ids: &[Uuid],
) -> Result<Option<HashMap<Uuid, Value>>, sqlx::Error> {
    let zone = ws.zone;
    macro_rules! fetch {
        ($sql:expr $(,)?) => {
            sqlx::query(&$sql).bind(ids)
        };
    }
    let (found, values): (Vec<Uuid>, Vec<Value>) = match record_type {
        "Task" => {
            let rows = sqlx::query(&format!(
                "SELECT {} FROM tasks WHERE id = ANY($1)",
                tasks::COLUMNS
            ))
            .bind(ids)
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
            let rows = sqlx::query(&format!(
                "SELECT {} FROM projects WHERE id = ANY($1)",
                projects::COLUMNS
            ))
            .bind(ids)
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
                "SELECT {PAGE_COLUMNS} FROM pages WHERE id = ANY($1)"
            ))
            .fetch_all(&mut *conn)
            .await?;
            (ids_of(&rows)?, pages(conn, zone, &rows, true).await?)
        }
        "CalendarEvent" => {
            let rows = fetch!(format!(
                "SELECT {EVENT_COLUMNS} FROM calendar_events WHERE id = ANY($1)"
            ))
            .fetch_all(&mut *conn)
            .await?;
            let found = ids_of(&rows)?;
            let list = rows
                .into_iter()
                .map(Event::from)
                .collect::<Result<Vec<_>, _>>()?;
            (found, events(conn, zone, &list).await?)
        }
        "FocusSession" => {
            let rows = fetch!(
                "SELECT f.id, f.task_id, f.started_at, f.ended_at, f.planned_minutes, f.outcome, \
                 f.auto_extend, t.title AS task_title, t.scheduled_at AS task_scheduled_at \
                 FROM focus_sessions f LEFT JOIN tasks t ON t.id = f.task_id WHERE f.id = ANY($1)"
            )
            .fetch_all(&mut *conn)
            .await?;
            let values = rows
                .iter()
                .map(|row| {
                    Ok(json!({
                        "id": row.try_get::<Uuid, _>("id")?.to_string(),
                        "task_id": row.try_get::<Option<Uuid>, _>("task_id")?.map(|id| id.to_string()),
                        "started_at": time::json(row.try_get("started_at")?, zone),
                        "ended_at": at(row.try_get("ended_at")?, zone),
                        "planned_minutes": row.try_get::<i32, _>("planned_minutes")?,
                        "outcome": row.try_get::<Option<String>, _>("outcome")?,
                        "auto_extend": row.try_get::<bool, _>("auto_extend")?,
                        "task_title": row.try_get::<Option<String>, _>("task_title")?,
                        "task_scheduled_at": at(row.try_get("task_scheduled_at")?, zone),
                    }))
                })
                .collect::<Result<Vec<_>, sqlx::Error>>()?;
            (ids_of(&rows)?, values)
        }
        "Routine" => {
            let rows = fetch!(format!(
                "SELECT {ROUTINE_COLUMNS} FROM routines WHERE id = ANY($1)"
            ))
            .fetch_all(&mut *conn)
            .await?;
            (ids_of(&rows)?, routines(conn, zone, &rows).await?)
        }
        "RoutineStep" => {
            let rows = fetch!(
                "SELECT id, routine_id, name, icon, estimated_seconds, optional, position, page_id \
                 FROM routine_steps WHERE id = ANY($1)"
            )
            .fetch_all(&mut *conn)
            .await?;
            let values = rows.iter().map(step).collect::<Result<Vec<_>, _>>()?;
            (ids_of(&rows)?, values)
        }
        "RoutineRun" => {
            let rows = fetch!(
                "SELECT id, routine_id, started_at, finished_at, target_finish_at, status \
                 FROM routine_runs WHERE id = ANY($1)"
            )
            .fetch_all(&mut *conn)
            .await?;
            (ids_of(&rows)?, runs(conn, zone, &rows).await?)
        }
        "Tag" => {
            let rows = fetch!("SELECT id, name, color FROM tags WHERE id = ANY($1)")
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
        "Notification" => {
            let rows = fetch!(
                "SELECT id, kind, title, body, path, read_at, created_at FROM notifications \
                 WHERE id = ANY($1)"
            )
            .fetch_all(&mut *conn)
            .await?;
            let values = rows
                .iter()
                .map(|row| {
                    Ok(json!({
                        "id": row.try_get::<Uuid, _>("id")?.to_string(),
                        "kind": row.try_get::<String, _>("kind")?,
                        "title": row.try_get::<String, _>("title")?,
                        "body": row.try_get::<Option<String>, _>("body")?,
                        "path": row.try_get::<Option<String>, _>("path")?,
                        "read_at": at(row.try_get("read_at")?, zone),
                        "created_at": time::json(row.try_get("created_at")?, zone),
                    }))
                })
                .collect::<Result<Vec<_>, sqlx::Error>>()?;
            (ids_of(&rows)?, values)
        }
        // `data` is Active Record encrypted; until that is ported (with the
        // extension records routes) a plain record answers it as null.
        "ExtensionRecord" => {
            let rows = fetch!(format!(
                "SELECT id, extension_id, collection, created_at, updated_at, ciphertext, key_version, \
                 {} FROM extension_records WHERE id = ANY($1)",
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

    #[test]
    fn seconds_truncate_toward_zero() {
        let t = |s: &str| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f").unwrap();
        assert_eq!(
            seconds(t("2026-01-01 00:00:00"), t("2026-01-01 00:00:01.9")),
            1
        );
        assert_eq!(
            seconds(t("2026-01-01 00:00:01.9"), t("2026-01-01 00:00:00")),
            -1
        );
    }
}
