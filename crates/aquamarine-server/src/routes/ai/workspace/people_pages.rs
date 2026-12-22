//! People pages' rule pass (WP 7.7, G35): a note that mentions someone in
//! People proposes a "last talked" entry on their page, as a People
//! interaction. No model, so it runs with AI off.
use std::collections::HashSet;

use aquamarine_core::note_write::log;
use aquamarine_core::people::{self, Person};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::super::fixed_step;
use super::super::toolbox::{self, Tool};
use super::{log_context, task_agents};
use crate::routes::tasks::Ws;
use crate::{ApiError, encryption, time};

pub(crate) const LAST_TALKED: &str = "people_last_talked";

pub(crate) const SCANS: &[&str] = &[LAST_TALKED];

const LOG: &str = "people_log_interaction";
/// Notes edited this recently are still being written.
const SETTLE_MINUTES: i64 = 2;
/// How far back the pass reads, a little over its hourly start.
const READ_HOURS: i64 = 25;
/// Interactions logged this recently are checked for one on the same day.
const LOGGED_DAYS: i64 = 30;
/// The most entries one run proposes.
const MAX: usize = 10;
/// A daily note's line is cut to this many words for the topic.
const TOPIC_WORDS: usize = 8;

pub(in crate::routes::ai) fn tools() -> Vec<Tool> {
    vec![Tool {
        name: LAST_TALKED.to_string(),
        description: "For each person in People that your notes from the last day mention, propose a last talked entry on their page, with the note's topic. Once a person a day.".to_string(),
        input_schema: json!({ "type": "object", "properties": {} }),
        write: true,
        server: None,
        remote_name: None,
        extension: None,
    }]
}

pub(crate) async fn scan(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    name: &str,
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    match name {
        LAST_TALKED => last_talked(pool, by, saves, ws).await,
        _ => Ok(Err(format!("{name} is not People pages' pass."))),
    }
}

/// A key in `people_mention_lines`.
fn key(parts: &[&str]) -> String {
    let digest = Sha256::digest(parts.join("\n").as_bytes());
    digest.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// `line` as plain words, cut to [`TOPIC_WORDS`]: link addresses, brackets
/// and emphasis taken off.
fn topic_of_line(line: &str) -> String {
    let mut plain = String::new();
    let mut address = false;
    let mut last = ' ';
    for c in line.chars() {
        if address {
            address = c != ')';
        } else if last == ']' && c == '(' {
            address = true;
        } else if !matches!(c, '[' | ']' | '*' | '`' | '_') {
            plain.push(c);
        }
        last = c;
    }
    plain
        .split_whitespace()
        .take(TOPIC_WORDS)
        .collect::<Vec<_>>()
        .join(" ")
}

/// The Needs you line: "Maya Chen · last talked about: budget, 18 Dec".
fn line_for(name: &str, topic: &str, day: NaiveDate) -> String {
    format!(
        "{name} · last talked about: {topic}, {}",
        day.format("%-d %b")
    )
}

/// What the run skipped, as a sentence, or nothing.
fn skipped(notes: usize, people: usize) -> String {
    let plural = |n: usize, one: &str, many: &str| match n {
        1 => format!("1 {one}"),
        n => format!("{n} {many}"),
    };
    let notes = (notes > 0).then(|| plural(notes, "encrypted note", "encrypted notes"));
    let people = (people > 0).then(|| plural(people, "encrypted person", "encrypted people"));
    match (notes, people) {
        (None, None) => String::new(),
        (Some(one), None) | (None, Some(one)) => format!(" Skipped {one}."),
        (Some(notes), Some(people)) => format!(" Skipped {notes} and {people}."),
    }
}

/// A note the pass reads.
struct Note {
    id: Uuid,
    title: String,
    body: String,
    refs: Vec<String>,
    note_date: Option<NaiveDate>,
    created_at: NaiveDateTime,
}

/// G35: reads the member's notes edited 2 minutes to 25 hours ago and, for
/// each person in People one mentions, proposes an interaction: `met` for
/// a meeting's note, on its day and about it, else `talked`. A talk is on
/// the day its line names, the note's date or the day the note was
/// created, never the day of an edit. One a person a day, none where one
/// is logged that day, and never again for the same person and day.
async fn last_talked(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    let (_, user, account) = by;
    let now = time::now();
    let mut conn = pool.acquire().await?;
    let sealed_people: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM extension_records WHERE account_id = $1 AND extension_id = 'people' \
         AND collection = 'people' AND ciphertext IS NOT NULL AND ciphertext <> ''",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    let people: Vec<Person> = task_agents::people(&mut conn, account).await?;
    // pages.rs leaves `edited_by` empty in a workspace of one: there, every
    // note is the member's.
    let rows = sqlx::query(
        "SELECT id, title, body, record_refs, note_date, created_at, ciphertext IS NOT NULL AS sealed \
         FROM pages WHERE account_id = $1 \
         AND (edited_by = $2 OR (edited_by IS NULL \
           AND (SELECT count(*) FROM memberships WHERE account_id = $1) = 1)) AND kind = 'page' \
         AND NOT template AND archived_at IS NULL \
         AND updated_at >= $3 AND updated_at <= $4 ORDER BY updated_at DESC LIMIT 200",
    )
    .bind(account)
    .bind(user)
    .bind(now - TimeDelta::hours(READ_HOURS))
    .bind(now - TimeDelta::minutes(SETTLE_MINUTES))
    .fetch_all(&mut *conn)
    .await?;
    let mut sealed_notes = 0;
    let mut notes = Vec::new();
    for row in rows {
        if row.try_get::<bool, _>("sealed")? {
            sealed_notes += 1;
            continue;
        }
        notes.push(Note {
            id: row.try_get("id")?,
            title: row.try_get("title")?,
            body: row.try_get("body")?,
            refs: row.try_get("record_refs")?,
            note_date: row
                .try_get::<Option<String>, _>("note_date")?
                .and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()),
            created_at: row.try_get("created_at")?,
        });
    }
    let skip = skipped(sealed_notes, sealed_people as usize);
    if people.is_empty() {
        return Ok(Ok(format!("No one in People to look for.{skip}")));
    }
    let Some(log) = toolbox::own_tools(&mut conn, account)
        .await?
        .into_iter()
        .find(|t| t.name == LOG)
    else {
        return Ok(Err("People isn't installed.".to_string()));
    };
    let mut done: HashSet<(String, NaiveDate)> = logged(&mut conn, account, user, now).await?;
    let mut proposed = 0;
    let today = time::today(ws.zone);
    'notes: for note in &notes {
        let own = format!("aquamarine/note-{}", note.id);
        let event = sqlx::query(
            "SELECT CASE WHEN ciphertext IS NULL THEN title ELSE '' END AS title, starts_at, all_day \
             FROM calendar_events WHERE account_id = $1 \
             AND ($2 = ANY(string_to_array(replace(record_refs, ' ', ''), ',')) \
               OR ('aquamarine/event-' || id) = ANY($3)) \
             ORDER BY starts_at DESC LIMIT 1",
        )
        .bind(account)
        .bind(&own)
        .bind(&note.refs)
        .fetch_optional(&mut *conn)
        .await?;
        let note_title = Some(note.title.trim().to_string()).filter(|t| !t.is_empty());
        let own_day = note
            .note_date
            .or_else(|| NaiveDate::parse_from_str(note.title.trim(), "%Y-%m-%d").ok());
        // The topic: the event's title (the note's when the event's is
        // encrypted) or a new note's title; with neither, the line itself.
        // A moved meeting or a renamed note must not bring back what the
        // member dismissed, so those count once a note as well as once a day.
        let (kind, note_day, title, once_a_note) = match &event {
            Some(e) => {
                let starts: NaiveDateTime = e.try_get("starts_at")?;
                let day = if e.try_get("all_day")? {
                    starts.date()
                } else {
                    time::date_in(starts, ws.zone)
                };
                let title = e.try_get::<String, _>("title")?.trim().to_string();
                let title = Some(title).filter(|t| !t.is_empty());
                ("met", Some(day), title.or(note_title), true)
            }
            None if own_day.is_some() => ("talked", own_day, None, false),
            None if note.created_at >= now - TimeDelta::hours(READ_HOURS) => {
                let day = time::date_in(note.created_at, ws.zone);
                ("talked", Some(day), note_title, true)
            }
            None => ("talked", None, None, false),
        };
        let cx = log_context(ws, &note.title);
        let sections = log::sections(&note.body.lines().collect::<Vec<_>>(), &cx);
        for (index, line) in people::numbered_lines(&note.body) {
            let mentioned = people::mentions(line, &people);
            if mentioned.is_empty() {
                continue;
            }
            let (mut day, mut topic, mut once_a_note) = (note_day, title.clone(), once_a_note);
            if event.is_none() {
                let year = log::line_year(&sections, index);
                let (named, rest) = log::named_days(line, year, &cx);
                if named.len() > 1 {
                    continue;
                }
                if let Some(named) = named.first() {
                    (day, topic, once_a_note) = (Some(*named), Some(topic_of_line(&rest)), false);
                }
            }
            let Some(day) = day else { continue };
            // A day still to come is a plan, not a talk, and `logged` can't
            // tell whether one long ago is in People already.
            if day > today || day <= today - TimeDelta::days(LOGGED_DAYS) {
                continue;
            }
            let topic = topic.unwrap_or_else(|| topic_of_line(line));
            for id in mentioned {
                if done.contains(&(id.clone(), day)) {
                    continue;
                }
                let mut keys = vec![key(&["day", &id, &day.to_string()])];
                if once_a_note {
                    keys.push(key(&["note", &note.id.to_string(), &id]));
                }
                let seen: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM people_mention_lines \
                     WHERE account_id = $1 AND user_id = $2 AND hash = ANY($3))",
                )
                .bind(account)
                .bind(user)
                .bind(&keys[..])
                .fetch_one(&mut *conn)
                .await?;
                if seen {
                    continue;
                }
                done.insert((id.clone(), day));
                for hash in &keys {
                    sqlx::query(
                        "INSERT INTO people_mention_lines (account_id, user_id, hash, created_at) \
                         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
                    )
                    .bind(account)
                    .bind(user)
                    .bind(hash)
                    .bind(now)
                    .execute(&mut *conn)
                    .await?;
                }
                let name = people
                    .iter()
                    .find(|p| p.id == id)
                    .and_then(|p| p.names.first())
                    .map_or("Someone", String::as_str);
                let mut args = Map::new();
                args.insert("person_ids".into(), json!([id]));
                args.insert("date".into(), json!(day.to_string()));
                args.insert("kind".into(), json!(kind));
                args.insert("summary".into(), Value::String(topic.clone()));
                args.insert("refs".into(), json!([own]));
                if fixed_step::record_as(
                    pool,
                    pool.acquire().await?,
                    by,
                    &log,
                    args,
                    saves,
                    ws,
                    Some(line_for(name, &topic, day)),
                )
                .await?
                .is_ok()
                {
                    proposed += 1;
                }
                if proposed == MAX {
                    break 'notes;
                }
            }
        }
    }
    Ok(Ok(match proposed {
        0 => format!("No new talks to log.{skip}"),
        1 => format!("1 talk to log.{skip}"),
        n => format!("{n} talks to log.{skip}"),
    }))
}

/// The (person, day) pairs People already has an interaction for, from
/// those logged lately, or that wait for the member. Encrypted ones can't
/// be read and don't count.
async fn logged(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    now: NaiveDateTime,
) -> Result<HashSet<(String, NaiveDate)>, ApiError> {
    let since = now - TimeDelta::days(LOGGED_DAYS);
    let saved = interactions(conn, account, Some(since)).await?;
    let waiting = waiting(conn, account, user).await?;
    let mut out = HashSet::new();
    for data in saved
        .into_iter()
        .map(|(_, data)| data)
        .chain(waiting.into_iter().map(|w| w.arguments))
    {
        let Some(day) =
            text(&data, "date").and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        else {
            continue;
        };
        for id in data["person_ids"].as_array().into_iter().flatten() {
            if let Some(id) = id.as_str() {
                out.insert((id.to_string(), day));
            }
        }
    }
    Ok(out)
}

/// The account's interactions the server can read, oldest first; with
/// `since`, those saved from then on.
async fn interactions(
    conn: &mut PgConnection,
    account: Uuid,
    since: Option<NaiveDateTime>,
) -> Result<Vec<(Uuid, Value)>, ApiError> {
    let rows: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id, data FROM extension_records WHERE account_id = $1 AND extension_id = 'people' \
         AND collection = 'interactions' AND (ciphertext IS NULL OR ciphertext = '') \
         AND ($2::timestamp IS NULL OR updated_at >= $2) ORDER BY created_at, id",
    )
    .bind(account)
    .bind(since)
    .fetch_all(&mut *conn)
    .await?;
    let key = encryption::key()?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, data)| {
            let clear = key.decrypt(&data?).ok()?;
            Some((id, serde_json::from_str(&clear).ok()?))
        })
        .collect())
}

/// A `people_log_interaction` still waiting for the member.
#[derive(sqlx::FromRow)]
struct Waiting {
    id: Uuid,
    arguments: Value,
    summary: String,
    run: Option<Uuid>,
    conversation: Option<Uuid>,
    workflow: Option<Uuid>,
}

async fn waiting(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Waiting>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT a.id, a.arguments, a.summary, a.ai_run_id AS run, \
         r.conversation_id AS conversation, r.workflow_id AS workflow FROM ai_actions a \
         LEFT JOIN ai_runs r ON r.id = a.ai_run_id WHERE a.account_id = $1 AND a.user_id = $2 \
         AND a.status = 'proposed' AND a.tool = $3 AND a.remote_mcp_server_id IS NULL \
         ORDER BY a.created_at, a.id",
    )
    .bind(account)
    .bind(user)
    .bind(LOG)
    .fetch_all(&mut *conn)
    .await?)
}

fn text<'a>(data: &'a Value, field: &str) -> Option<&'a str> {
    data[field]
        .as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

/// Whether two interactions are of one kind and day and share a person.
/// Two that each have their own time are separate.
fn same_talk(a: &Value, b: &Value) -> bool {
    let (Some(ours), Some(theirs)) = (a["person_ids"].as_array(), b["person_ids"].as_array())
    else {
        return false;
    };
    text(a, "date").is_some()
        && text(a, "date") == text(b, "date")
        && text(a, "kind") == text(b, "kind")
        && ours.iter().any(|id| theirs.contains(id))
        && match (text(a, "time"), text(b, "time")) {
            (Some(ours), Some(theirs)) => ours == theirs,
            _ => true,
        }
}

/// The interaction People already has for the talk that `tool` with `args`
/// would log, as its id and quoted summary. Encrypted ones can't be read
/// and don't count.
pub(in crate::routes::ai) async fn logged_twin(
    conn: &mut PgConnection,
    account: Uuid,
    tool: &str,
    args: &Value,
) -> Result<Option<(Uuid, String)>, ApiError> {
    if tool != LOG {
        return Ok(None);
    }
    Ok(interactions(conn, account, None)
        .await?
        .into_iter()
        .find(|(_, data)| same_talk(data, args))
        .map(|(id, data)| {
            let summary = text(&data, "summary").or(text(&data, "kind"));
            (id, toolbox::quoted(summary.unwrap_or_default()))
        }))
}

/// What a call to log a talk does when the same one waits for the member.
pub(in crate::routes::ai) enum WaitingTwin {
    /// Another conversation or workflow, or this run, proposed it: its
    /// summary.
    Keep(String),
    /// Earlier runs of this conversation or workflow did: the changes the
    /// new one replaces.
    Replace(Vec<Uuid>),
}

pub(in crate::routes::ai) async fn waiting_twin(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    (run, conversation, workflow): (Uuid, Uuid, Option<Uuid>),
    tool: &str,
    args: &Value,
    corrected: Option<Uuid>,
) -> Result<WaitingTwin, ApiError> {
    if tool != LOG {
        return Ok(WaitingTwin::Replace(Vec::new()));
    }
    let mut earlier = Vec::new();
    for change in waiting(conn, account, user).await? {
        if Some(change.id) == corrected || !same_talk(&change.arguments, args) {
            continue;
        }
        let ours = change.run != Some(run)
            && (change.conversation == Some(conversation)
                || (workflow.is_some() && change.workflow == workflow));
        if !ours {
            return Ok(WaitingTwin::Keep(change.summary));
        }
        earlier.push(change.id);
    }
    Ok(WaitingTwin::Replace(earlier))
}

/// An interaction in a change's summary: "Maya Chen, 18 Dec: dinner at the
/// harbour", with its kind when it has no summary. People whose records are
/// encrypted are left out.
pub(in crate::routes::ai) async fn interaction_label(
    conn: &mut PgConnection,
    account: Uuid,
    data: &Value,
) -> Result<Option<String>, ApiError> {
    let Some(day) = text(data, "date").and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
    else {
        return Ok(None);
    };
    let people = task_agents::people(conn, account).await?;
    let names: Vec<&str> = data["person_ids"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|id| people.iter().find(|p| Some(p.id.as_str()) == id.as_str()))
        .filter_map(|p| p.names.first().map(String::as_str))
        .collect();
    let who = match names[..] {
        [] => String::new(),
        [one] => format!("{one}, "),
        [one, two] => format!("{one} and {two}, "),
        [one, ..] => format!("{one} and {} others, ", names.len() - 1),
    };
    let what = text(data, "summary").or(text(data, "kind"));
    let what = what.map(|w| format!(": {w}")).unwrap_or_default();
    Ok(Some(format!("{who}{}{what}", day.format("%-d %b"))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_names_the_person_topic_and_day() {
        let day = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
        assert_eq!(
            line_for("Maya Chen", "budget", day),
            "Maya Chen · last talked about: budget, 18 Dec"
        );
        assert_eq!(
            topic_of_line(
                "Coffee with [@Maya](aquamarine:people/x) about the **budget** and venue for March"
            ),
            "Coffee with @Maya about the budget and venue"
        );
    }

    #[test]
    fn every_people_pages_pack_runs_this_pass() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../community/agents/people/people-pages.json"
        );
        let pack: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        for workflow in pack["workflows"].as_array().unwrap() {
            assert!(SCANS.contains(&workflow["tool"].as_str().unwrap()));
        }
    }
}
