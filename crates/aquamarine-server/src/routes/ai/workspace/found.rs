//! The word search that the assistant's and MCP's `search` and `notes_list`,
//! search-first answers and Ask share. Records are ranked by
//! `aquamarine_core::note_search`, which reads each one's text once.
use std::collections::{HashMap, HashSet};
use std::pin::pin;

use aquamarine_core::note_search::{self, Query, Scan, Weights};
use futures_util::{Stream, TryStreamExt};
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use tokio::sync::{Semaphore, SemaphorePermit, mpsc};
use uuid::Uuid;

use super::{RESULT_LIMIT, compact, listed, searched, serialized};
use crate::ApiError;
use crate::routes::calendar;
use crate::routes::extensions::{self, Install};
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::pages::canvas;
use crate::routes::tasks::Ws;
use crate::routes::views;
use crate::routes::web_read::marked_untrusted;

pub(crate) mod conversations;

/// How many of each family, other than notes, `search` answers.
const FAMILY_LIMIT: usize = 20;
/// The first notes of an answer have a passage this long, the later ones a
/// shorter one, and those past `PASSAGES_CHARS` in total none.
const PASSAGE_CHARS: usize = 400;
const FULL_PASSAGES: usize = 5;
const SHORT_PASSAGE_CHARS: usize = 160;
const PASSAGES_CHARS: usize = 4_000;
/// The most characters an answer grows to, a little below `RESULT_LIMIT`,
/// where the model's copy is cut in the middle of the JSON.
pub(super) const ANSWER_CHARS: usize = RESULT_LIMIT - 500;
/// The most characters of one field in an answer that would be longer.
const FIELD_CHARS: usize = 400;
/// The most words that `absent` names, and the most characters of one.
const ABSENT_WORDS: usize = 20;
const ABSENT_CHARS: usize = 40;
/// What `search` reads, besides extension records: each family's read scope,
/// and its collection when that can be end-to-end encrypted.
const FAMILIES: [(&str, &str, &str); 5] = [
    ("notes", "read:notes", "pages"),
    ("tasks", "read:tasks", ""),
    ("projects", "read:projects", ""),
    ("routines", "read:routines", ""),
    ("events", "read:calendar", "calendar_events"),
];
/// Kept on a cut clip, so its text still counts as outside text.
pub(in crate::routes::ai) const UNTRUSTED: &str = "---\nuntrusted: true\n---\n";

/// How many characters `record` takes in an answer, with its comma.
pub(super) fn size(record: &Value) -> usize {
    compact(record).chars().count() + 1
}

/// The fields of a record, and of what is in it, that hold what someone wrote
/// or chose.
const WRITTEN: [&str; 13] = [
    "title",
    "name",
    "other_names",
    "aliases",
    "keyword",
    "tags",
    "category",
    "notes",
    "description",
    "location",
    "meeting_url",
    "recurrence",
    "days",
];
/// Those that hold a day of its own, some with a time after it.
const DAYS: [&str; 5] = ["date", "due_on", "scheduled_at", "starts_at", "ends_at"];

/// What someone wrote or chose in `record`, and its days. Not its id, its kind
/// or when it was made or changed, which say nothing about what it is about.
pub(super) fn texts(record: &Value) -> String {
    fn add(value: &Value, texts: &mut Vec<String>) {
        for (name, value) in value.as_object().into_iter().flatten() {
            if WRITTEN.contains(&name.as_str()) {
                crate::routes::ai::written::strings(value, texts);
            } else if DAYS.contains(&name.as_str()) {
                texts.extend(value.as_str().and_then(|at| at.get(..10)).map(Into::into));
            } else if let Value::Array(items) = value {
                // The steps of a routine.
                items.iter().for_each(|item| add(item, texts));
            } else {
                // The feed of an event.
                add(value, texts);
            }
        }
    }
    let mut texts = Vec::new();
    add(record, &mut texts);
    texts.join("\n")
}

/// What an answer says of the query, when there is something to say: `absent`
/// names `words`, those that matched nothing in `families`, and `inexact` says
/// that nothing is an exact match, `none` being "Nothing" or "No note". Each
/// also says what of the families was not read, with the notes left out as
/// `other_notes`.
pub(in crate::routes::ai) async fn remarks(
    conn: &mut PgConnection,
    account: Uuid,
    words: &[String],
    none: Option<&str>,
    families: &[&str],
    other_notes: &str,
    reads: impl Fn(&str) -> bool,
) -> Result<Map<String, Value>, ApiError> {
    let mut remarks = Map::new();
    if words.is_empty() && none.is_none() {
        return Ok(remarks);
    }
    let installs = extensions::all(conn, account).await?;
    let mut unread: Vec<String> = Vec::new();
    for (family, scope, collection) in FAMILIES {
        if !families.contains(&family) {
            continue;
        }
        if !reads(scope) {
            unread.push(family.into());
        } else if installs.iter().any(|i| i.core() && i.encrypted(collection)) {
            unread.push(format!("encrypted {family}"));
        }
    }
    let read = |family: &str, scope: &str| families.contains(&family) && reads(scope);
    if read("notes", "read:notes") {
        unread.push(other_notes.into());
    }
    if read("notes", "read:notes") || read("tasks", "read:tasks") {
        unread.push("tags".into());
    }
    if read("events", "read:calendar") {
        unread.push("event descriptions".into());
    }
    if families.contains(&"records") {
        let preferences = crate::preferences::of_account(conn, account).await?;
        let others = || installs.iter().filter(|install| !install.core());
        let seals = |install: &Install| {
            let collections = install.declaration["collections"].as_object();
            let mut names = collections.into_iter().flat_map(Map::keys);
            names.any(|name| install.encrypted(name))
        };
        let readable = |id: &str| {
            extensions::enabled_for(&preferences, id)
                && reads(&crate::auth::extension_scope("read:extensions", id))
        };
        if others().any(|install| !readable(&install.extension_id)) {
            unread.push("some extension records".into());
        } else if others().any(seals) {
            unread.push("encrypted extension records".into());
        }
        if others().any(|install| readable(&install.extension_id)) {
            unread.push("older extension records".into());
            unread.push("fields of extension records other than their names".into());
        }
    }
    let unread = if unread.is_empty() {
        String::new()
    } else {
        format!(" Not searched, so may have them: {}.", unread.join(", "))
    };
    if let Some(none) = none {
        let inexact = format!(
            "{none} searched has every word of the query, with each code, number and quoted phrase as it is written.{unread}"
        );
        remarks.insert("inexact".into(), json!(inexact));
    }
    if !words.is_empty() {
        remarks.insert("absent".into(), json!(absent_text(words) + &unread));
    }
    Ok(remarks)
}

fn absent_text(words: &[String]) -> String {
    let named: Vec<String> = words
        .iter()
        .take(ABSENT_WORDS)
        .map(|word| match word.char_indices().nth(ABSENT_CHARS) {
            Some((end, _)) => format!("“{}…”", &word[..end]),
            None => format!("“{word}”"),
        })
        .collect();
    let mut text = format!(
        "Words that matched no record searched: {}",
        named.join(", ")
    );
    if words.len() > ABSENT_WORDS {
        text += &format!(" and {} more", words.len() - ABSENT_WORDS);
    }
    text.push('.');
    text
}

/// Makes an answer longer than `limit` characters fit: long fields are cut to
/// the part that matches, then the last, weakest matches of the largest
/// family are taken off, never its first. Answers what was left out.
pub(super) fn fit(
    families: &mut [(&str, Vec<Value>)],
    query: &Query,
    limit: usize,
) -> Option<String> {
    let all =
        |(_, records): &(&str, Vec<Value>)| -> Vec<usize> { records.iter().map(size).collect() };
    if families.iter().flat_map(all).sum::<usize>() <= limit {
        return None;
    }
    for record in families.iter_mut().flat_map(|(_, records)| records) {
        shorten(record, query);
    }
    let mut sizes: Vec<Vec<usize>> = families.iter().map(all).collect();
    let whole: Vec<usize> = sizes.iter().map(Vec::len).collect();
    while sizes.iter().flatten().sum::<usize>() > limit {
        let largest = (0..sizes.len())
            .filter(|n| sizes[*n].len() > 1)
            .max_by_key(|n| sizes[*n].iter().sum::<usize>());
        let Some(n) = largest else { break };
        sizes[n].pop();
        families[n].1.pop();
    }
    let missing: Vec<String> = families
        .iter()
        .zip(whole)
        .filter(|((_, records), whole)| records.len() < *whole)
        .map(|((family, records), whole)| format!("{} {family}", whole - records.len()))
        .collect();
    let mut cut = "The answer was too long. Long fields were left out or shortened to the part \
                   that matches, with … where text is missing; read the record for the rest."
        .to_string();
    if !missing.is_empty() {
        let missing = missing.join(", ");
        cut += &format!(
            " Weaker matches were left out too: {missing}. Search for more exact words to find them."
        );
    }
    Some(cut)
}

/// Cuts each long text of `record` to the part that matches `query`, and
/// takes off long lists and objects.
fn shorten(record: &mut Value, query: &Query) {
    let Some(fields) = record.as_object_mut() else {
        return;
    };
    fields.retain(|_, value| match value {
        Value::String(text) => {
            if text.chars().count() > FIELD_CHARS {
                *text = note_search::shortened(query, text, FIELD_CHARS);
            }
            true
        }
        other => size(other) <= FIELD_CHARS,
    });
}

/// The scans that run at once in the server. A scan already has its
/// connection, so it never waits for one while it holds a place here.
static SCANS: Semaphore = Semaphore::const_new(2);
/// The searches from requests that hold a connection at once.
static SEARCHES: Semaphore = Semaphore::const_new(2);
/// Rows read ahead of a scan.
const ROWS_AHEAD: usize = 32;

/// A turn to search. A request takes it before its connection and keeps it
/// until the search is done, so that searches sent together leave
/// connections for other requests. Never wait for one while holding a
/// connection: those that have a turn wait for connections.
pub(in crate::routes::ai) async fn turn() -> Option<SemaphorePermit<'static>> {
    SEARCHES.acquire().await.ok()
}

/// What each record that matched lacks of the query, as [`Scan::lacks`] has it.
type Lacks = HashMap<Uuid, Vec<usize>>;

fn lacks_of<'l>(lacks: &'l Lacks, record: &Value) -> Option<&'l Vec<usize>> {
    lacks.get(&record["id"].as_str()?.parse().ok()?)
}

/// Whether records matched and none exactly, also with the fields in `listed`,
/// which no scan read.
pub(super) fn inexact<'v>(
    query: &Query,
    lacks: &Lacks,
    mut listed: impl Iterator<Item = &'v Value>,
) -> bool {
    !lacks.is_empty()
        && !lacks.values().any(Vec::is_empty)
        && !listed.any(|record| {
            lacks_of(lacks, record).is_some_and(|lacks| query.completes(lacks, &texts(record)))
        })
}

/// Gives each of `notes` its `match`. It comes after [`inexact`] and the look
/// for absent words, which would read it as text.
pub(super) fn add_match(notes: &mut [Value], lacks: &Lacks) {
    for note in notes {
        let exact = lacks_of(lacks, note).is_some_and(Vec::is_empty);
        note["match"] = json!(if exact { "exact" } else { "words" });
    }
}

/// The records a scan found, best first, and what cuts their text to the
/// part that matched.
pub(in crate::routes::ai) struct Notes {
    pub(in crate::routes::ai) ids: Vec<Uuid>,
    /// For each part of the query, the records that match it best, equally.
    pub(in crate::routes::ai) parts: Vec<Vec<Uuid>>,
    /// Those that match nearly as much of the query as any does.
    pub(in crate::routes::ai) strong: HashSet<Uuid>,
    /// The words of the query that matched none.
    pub(in crate::routes::ai) absent: Vec<String>,
    pub(super) lacks: Lacks,
    pub(super) query: Query,
    weights: Weights,
}

/// The records `sql` reads, best match first. It selects `id`, `title`,
/// `text` and `daily` (whether a date for a title makes it a daily note) of
/// workspace `$1`, in the order that equal matches keep.
async fn ranked(
    conn: &mut PgConnection,
    account: Uuid,
    query: Query,
    sql: &str,
    limit: usize,
) -> Result<Notes, sqlx::Error> {
    scan(sqlx::query(sql).bind(account).fetch(conn), query, limit).await
}

/// The records in `rows`, with the columns [`ranked`] names, best match
/// first. The comparing runs on a blocking thread.
async fn scan(
    rows: impl Stream<Item = Result<PgRow, sqlx::Error>>,
    query: Query,
    limit: usize,
) -> Result<Notes, sqlx::Error> {
    let place = SCANS.acquire().await.ok();
    let (sender, mut read) = mpsc::channel::<PgRow>(ROWS_AHEAD);
    let scanning = tokio::task::spawn_blocking(move || {
        let _place = place;
        let mut scan = Scan::new(&query);
        while let Some(row) = read.blocking_recv() {
            let title: Option<&str> = row.try_get("title")?;
            let text: Option<&str> = row.try_get("text")?;
            scan.add(
                row.try_get("id")?,
                title.unwrap_or_default(),
                text.unwrap_or_default(),
                row.try_get("daily")?,
            );
        }
        let parts = scan.best_of_parts().into_iter();
        let parts = parts.map(|best| best.into_iter().copied().collect());
        let parts = parts.collect();
        let strong = scan.strong().into_iter().copied().collect();
        let absent = scan.absent();
        let lacks = scan.lacks().map(|(id, lacks)| (*id, lacks.to_vec()));
        let lacks = lacks.collect();
        let (mut ids, weights) = scan.ranked();
        ids.truncate(limit);
        Ok(Notes {
            ids,
            parts,
            strong,
            absent,
            lacks,
            query,
            weights,
        })
    });
    let mut rows = pin!(rows);
    while let Some(row) = rows.try_next().await? {
        if sender.send(row).await.is_err() {
            break;
        }
    }
    drop(sender);
    scanning.await.map_err(|_| sqlx::Error::WorkerCrashed)?
}

/// Those of `records`, each its id, title and text, that share a word with
/// `query`, best match first.
pub(in crate::routes::ai) async fn matching(
    query: Query,
    records: Vec<(Uuid, String, String)>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let _place = SCANS.acquire().await.ok();
    tokio::task::spawn_blocking(move || {
        let mut scan = Scan::new(&query);
        for (id, title, text) in &records {
            scan.add(*id, title, text, false);
        }
        scan.ranked().0
    })
    .await
    .map_err(|_| sqlx::Error::WorkerCrashed)
}

/// The notes that share a word with `query`. `clause` narrows them; an end-
/// to-end encrypted note has no text here to match.
pub(in crate::routes::ai) async fn notes(
    conn: &mut PgConnection,
    account: Uuid,
    query: Query,
    clause: &str,
    limit: usize,
) -> Result<Notes, sqlx::Error> {
    let sql = format!(
        "SELECT id, title, {} AS text, kind = 'page' AS daily FROM pages \
         WHERE account_id = $1 AND {clause} ORDER BY updated_at DESC",
        canvas::SEARCHED_BODY
    );
    ranked(conn, account, query, &sql, limit).await
}

/// The notes that `clause` allows, and the `events` and `tasks`, that share a
/// word with `query`, ranked together. Of equal events those ahead come
/// first, the soonest before the others. A changed date of a repeating event
/// is found by itself only where its title or place is its own; a sealed
/// event has no text here to match.
pub(in crate::routes::ai) async fn with_records(
    conn: &mut PgConnection,
    account: Uuid,
    query: Query,
    clause: &str,
    (events, tasks): (bool, bool),
) -> Result<Notes, sqlx::Error> {
    let mut sql = format!(
        "SELECT id, title, {} AS text, kind = 'page' AS daily, 0 AS family, false AS later, \
         -extract(epoch FROM updated_at) AS place FROM pages WHERE account_id = $1 AND {clause}",
        canvas::SEARCHED_BODY
    );
    if events {
        let shown = calendar::shown(conn, account, "e.id").await?;
        sql += &format!(
            " UNION ALL SELECT id, title, location, false, 1, \
                recurrence IS NULL AND ends_at < now() AT TIME ZONE 'UTC', \
                CASE WHEN recurrence IS NULL \
                     THEN abs(extract(epoch FROM starts_at - now() AT TIME ZONE 'UTC')) ELSE 0 END \
                FROM calendar_events e \
                WHERE account_id = $1 AND (ciphertext IS NULL OR ciphertext = '') \
                AND NOT EXISTS (SELECT 1 FROM calendar_events s WHERE s.id = e.series_id \
                                AND s.title = e.title \
                                AND coalesce(s.location, '') = coalesce(e.location, '')) {shown}"
        );
    }
    if tasks {
        sql += " UNION ALL SELECT id, title, notes, false, 2, status IN ('done', 'wont_do'), \
                -extract(epoch FROM updated_at) FROM tasks WHERE account_id = $1";
    }
    sql += " ORDER BY family, later, place";
    ranked(conn, account, query, &sql, usize::MAX).await
}

impl Notes {
    /// The words of the query that `text` doesn't match.
    pub(in crate::routes::ai) fn absent_in(&self, text: &str) -> Vec<String> {
        self.query.absent_in(text)
    }

    /// `text`, a found note's, cut to its best passages.
    pub(in crate::routes::ai) fn excerpt(&self, text: &str, limit: usize) -> String {
        let cut = |limit| note_search::excerpt(&self.query, &self.weights, text, limit);
        let whole = cut(limit);
        if marked_untrusted(text) && !marked_untrusted(&whole) {
            return format!("{UNTRUSTED}{}", cut(limit - UNTRUSTED.len()));
        }
        whole
    }

    /// The passage of `text`, a found record's, that matches best, on one
    /// line, with "…" when it is not all of it.
    pub(in crate::routes::ai) fn line(&self, text: &str, limit: usize) -> String {
        let passage = note_search::passage(&self.query, &self.weights, text, limit);
        let Some(passage) = passage.map(|passage| passage.text) else {
            return String::new();
        };
        let mut words: Vec<&str> = passage.split_whitespace().collect();
        if passage.len() < text.trim().len() {
            words.push("…");
        }
        words.join(" ")
    }

    /// Gives each of the `found` notes the `passage` that matched and the
    /// `heading` it is under. The rest of the answer has `taken` characters.
    pub(super) async fn read_passages(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
        found: &mut [Value],
        taken: usize,
    ) -> Result<(), ApiError> {
        let rows = sqlx::query(&format!(
            "SELECT id::text AS id, kind = 'canvas' AS canvas, {} AS text FROM pages \
             WHERE account_id = $1 AND id = ANY($2)",
            canvas::SEARCHED_BODY
        ))
        .bind(account)
        .bind(&self.ids)
        .fetch_all(&mut *conn)
        .await?;
        let mut texts: HashMap<&str, (bool, &str)> = HashMap::new();
        for row in &rows {
            let text: Option<&str> = row.try_get("text")?;
            texts.insert(
                row.try_get("id")?,
                (row.try_get("canvas")?, text.unwrap_or_default()),
            );
        }
        self.add_passages(found, texts, taken);
        Ok(())
    }

    /// Gives each of the `found` notes its `passage`, while there is room.
    /// `texts` has each note's text by id, and whether it is a canvas. Every
    /// clip is marked, since its title is outside text too.
    fn add_passages(
        &self,
        found: &mut [Value],
        mut texts: HashMap<&str, (bool, &str)>,
        taken: usize,
    ) {
        for note in found.iter_mut() {
            let id = note.get("id").and_then(Value::as_str).unwrap_or_default();
            if texts
                .get(id)
                .is_some_and(|(_, text)| marked_untrusted(text))
            {
                note["untrusted"] = json!(true);
            }
        }
        let listed: usize = found.iter().map(size).sum();
        let mut left = PASSAGES_CHARS.min(ANSWER_CHARS.saturating_sub(listed + taken));
        for (n, note) in found.iter_mut().enumerate() {
            let id = note.get("id").and_then(Value::as_str).unwrap_or_default();
            let Some((canvas, text)) = texts.remove(id) else {
                continue;
            };
            let limit = if n < FULL_PASSAGES {
                PASSAGE_CHARS
            } else {
                SHORT_PASSAGE_CHARS
            };
            if left < limit {
                break;
            }
            let Some(passage) = note_search::passage(&self.query, &self.weights, text, limit)
            else {
                continue;
            };
            let before = size(note);
            note["passage"] = json!(passage.text);
            // A canvas is read whole, not by heading.
            if let Some(heading) = passage.heading.filter(|_| !canvas) {
                note["heading"] = json!(heading);
            }
            left = left.saturating_sub(size(note) - before);
        }
    }
}

/// `search`: the families whose read scope `reads` allows; the in-app
/// assistant reads them all.
pub(in crate::routes::ai) async fn search(
    conn: &mut PgConnection,
    ws: &Ws,
    text: &str,
    reads: impl Fn(&str) -> bool,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let text = searched(text);
    let query = || Query::new(&text, ws.date_order);
    let mut words = query().absent_in("");
    let mut lacks = Lacks::new();
    let pages = if reads("read:notes") {
        let notes = notes(conn, account, query(), "archived_at IS NULL", 20).await?;
        words.retain(|word| notes.absent.contains(word));
        let mut pages = listed(conn, ws, None, &notes.ids).await?;
        notes.read_passages(conn, account, &mut pages, 0).await?;
        lacks.extend(notes.lacks);
        pages
    } else {
        Vec::new()
    };
    let mut found = vec![("pages", pages)];
    let projects = format!(
        "SELECT id, name AS title, array_to_string(other_names, E'\\n') AS text, \
         false AS daily FROM projects \
         WHERE account_id = $1 AND archived_at IS NULL AND {PROJECT_SHOWN} \
         ORDER BY position, created_at"
    );
    let shown = calendar::shown(conn, account, "id").await?;
    let events = format!(
        "SELECT id, title, location AS text, false AS daily FROM calendar_events \
         WHERE account_id = $1 AND (ciphertext IS NULL OR ciphertext = '') {shown} \
         ORDER BY starts_at DESC"
    );
    for (family, scope, record_type, sql) in [
        (
            "tasks",
            "read:tasks",
            "Task",
            "SELECT id, title, notes AS text, false AS daily FROM tasks \
             WHERE account_id = $1 ORDER BY status = 'done', updated_at DESC",
        ),
        ("projects", "read:projects", "Project", projects.as_str()),
        (
            "routines",
            "read:routines",
            "Routine",
            "SELECT id, name AS title, NULL AS text, false AS daily FROM routines \
             WHERE account_id = $1 AND archived_at IS NULL ORDER BY position, created_at",
        ),
        ("events", "read:calendar", "CalendarEvent", events.as_str()),
    ] {
        let matches = if reads(scope) {
            let matched = ranked(conn, account, query(), sql, FAMILY_LIMIT).await?;
            words.retain(|word| matched.absent.contains(word));
            lacks.extend(matched.lacks);
            serialized(conn, ws, record_type, &matched.ids).await?
        } else {
            Vec::new()
        };
        found.push((family, matches));
    }
    let records = if text.is_empty() {
        Vec::new()
    } else {
        let preferences = crate::preferences::of_account(conn, account).await?;
        let may_read = |id: &str| reads(&crate::auth::extension_scope("read:extensions", id));
        let at_rest = crate::encryption::key()?;
        let query = query();
        let mut scan = Scan::new(&query);
        for (title, others, record) in
            views::titled_records(conn, ws, at_rest, &preferences, "", None, may_read).await?
        {
            scan.add(record, &title, &others, false);
        }
        let absent = scan.absent();
        words.retain(|word| absent.contains(word));
        lacks.extend(scan.lacks().filter_map(|(record, lacks)| {
            let id = record["id"].as_str()?.parse().ok()?;
            Some((id, lacks.to_vec()))
        }));
        let mut records = scan.ranked().0;
        records.truncate(FAMILY_LIMIT);
        records
    };
    found.push(("records", records));
    let families = [
        "notes", "tasks", "projects", "routines", "events", "records",
    ];
    // A record can have a word in a field that no scan read.
    for record in found.iter().flat_map(|(_, records)| records) {
        if words.is_empty() {
            break;
        }
        let lacks = query().absent_in(&texts(record));
        words.retain(|word| lacks.contains(word));
    }
    let listed = found.iter().flat_map(|(_, records)| records);
    let none = inexact(&query(), &lacks, listed).then_some("Nothing");
    let others = "archived notes";
    let remarks = remarks(conn, account, &words, none, &families, others, reads).await?;
    let taken: usize = remarks.values().map(size).sum();
    add_match(&mut found[0].1, &lacks);
    let cut = fit(&mut found, &query(), ANSWER_CHARS - taken);
    let mut answer: Map<String, Value> = found
        .into_iter()
        .map(|(family, records)| (family.to_string(), json!(records)))
        .collect();
    if let Some(cut) = cut {
        answer.insert("cut".into(), json!(cut));
    }
    answer.extend(remarks);
    Ok(Value::Object(answer))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_long_answer_keeps_the_first_of_each_family_and_says_what_is_missing() {
        let long = format!(
            "{}The plumber came.\n{}",
            "Nothing to report.\n".repeat(1_500),
            "More of the same.\n".repeat(1_500)
        );
        for count in [1, 20, 200] {
            let tasks: Vec<Value> = (0..count)
                .map(|n| json!({ "id": n.to_string(), "title": "Sink", "notes": long }))
                .collect();
            let event = json!({ "id": "e", "title": "Plumber", "location": "Flat 6" });
            let mut found = [
                ("pages", Vec::new()),
                ("tasks", tasks),
                ("events", vec![event.clone()]),
            ];
            let cut =
                fit(&mut found, &Query::new("plumber", None), ANSWER_CHARS).unwrap_or_default();
            let [_, (_, tasks), (_, events)] = &found;
            assert!(tasks.iter().chain(events).map(size).sum::<usize>() <= ANSWER_CHARS);
            assert_eq!(events, &[event]);
            assert_eq!(tasks[0]["id"], "0");
            for task in tasks {
                assert_eq!(task["title"], "Sink");
                assert!(
                    task["notes"]
                        .as_str()
                        .unwrap()
                        .contains("The plumber came.")
                );
            }
            let missing = count - tasks.len();
            assert_eq!(missing > 0, count == 200);
            assert_eq!(cut.contains(&format!("{missing} tasks")), missing > 0);
            assert!(cut.contains("shortened"), "{cut}");
        }
    }

    #[test]
    fn a_clip_without_room_for_its_passage_is_still_outside_text() {
        let text = format!(
            "---\nuntrusted: true\n---\n{}",
            "Fit a trap under every basin. ".repeat(40)
        );
        let query = Query::new("basin", None);
        let mut scan = Scan::new(&query);
        let ids: Vec<Uuid> = (0..30).map(Uuid::from_u128).collect();
        for id in &ids {
            scan.add(*id, "Clip", &text, false);
        }
        let (ids, weights) = scan.ranked();
        let named: Vec<String> = ids.iter().map(Uuid::to_string).collect();
        let mut found: Vec<Value> = named
            .iter()
            .map(|id| json!({ "id": id, "title": "Clip" }))
            .collect();
        let texts = named
            .iter()
            .map(|id| (id.as_str(), (false, text.as_str())))
            .collect();
        let notes = Notes {
            ids,
            parts: Vec::new(),
            strong: HashSet::new(),
            absent: Vec::new(),
            lacks: HashMap::new(),
            query,
            weights,
        };
        notes.add_passages(&mut found, texts, 0);
        assert!(found[0]["passage"].is_string());
        assert!(found[29]["passage"].is_null());
        for note in &found {
            assert_eq!(note["untrusted"], true, "{note}");
        }
    }
}
