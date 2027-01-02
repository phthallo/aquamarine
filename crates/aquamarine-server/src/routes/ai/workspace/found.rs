//! The word search that the assistant's and MCP's `search` and `notes_list`,
//! search-first answers and Ask share. Records are ranked by
//! `aquamarine_core::note_search`, which reads each one's text once.
use std::collections::{HashMap, HashSet};
use std::pin::pin;

use aquamarine_core::found_order;
use aquamarine_core::note_search::{self, Query, Scan, Weights};
use aquamarine_core::note_write::{self, passages::Passage};
use futures_util::{Stream, TryStreamExt};
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use tokio::sync::{Semaphore, SemaphorePermit, mpsc};
use uuid::Uuid;

use super::{RESULT_LIMIT, compact, listed, searched, serialized};
use crate::meaning::{self, Asked, Part, Question};
use crate::routes::calendar;
use crate::routes::extensions::{self, Install};
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::pages::canvas;
use crate::routes::tasks::Ws;
use crate::routes::views;
use crate::routes::web_read::marked_untrusted;
use crate::{ApiError, params};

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
/// How many times as many notes as it needs a search by meaning reads at most.
const MOST_BATCHES: usize = 10;
/// The longest heading that a result names in what to call.
const HEADING_CHARS: usize = 200;
/// Added to `inexact` and `absent` when notes were found by meaning.
const NEAREST: &str = " Notes marked meaning are only the nearest there are. If their passages don't say it, also when read whole where they end in …, it wasn't found. Then search again in the words that the results use.";
const IN_OTHER_WORDS: &str = " A code, number or quoted phrase among them was not found. For another word, a passage that says the same in other words counts.";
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
pub(in crate::routes) async fn turn() -> Option<SemaphorePermit<'static>> {
    SEARCHES.acquire().await.ok()
}

/// What each record that matched lacks of the query, as [`Scan::lacks`] has it.
type Lacks = HashMap<Uuid, Vec<usize>>;

fn id_of(record: &Value) -> Option<Uuid> {
    record.get("id")?.as_str()?.parse().ok()
}

fn lacks_of<'l>(lacks: &'l Lacks, record: &Value) -> Option<&'l Vec<usize>> {
    lacks.get(&id_of(record)?)
}

/// Whether records matched, or some are `meant`, and none exactly, also with the
/// fields in `listed`, which no scan read.
pub(super) fn inexact<'v>(
    query: &Query,
    lacks: &Lacks,
    meant: bool,
    mut listed: impl Iterator<Item = &'v Value>,
) -> bool {
    (meant || !lacks.is_empty())
        && !lacks.values().any(Vec::is_empty)
        && !listed.any(|record| {
            lacks_of(lacks, record).is_some_and(|lacks| query.completes(lacks, &texts(record)))
        })
}

/// Gives each of `notes` its `match`. It comes after [`inexact`] and the look
/// for absent words, which would read it as text.
pub(super) fn add_match(notes: &mut [Value], lacks: &Lacks, meant: &HashMap<Uuid, Part>) {
    for note in notes {
        let by_meaning = id_of(note).is_some_and(|id| meant.contains_key(&id));
        note["match"] = json!(match lacks_of(lacks, note) {
            Some(lacks) if lacks.is_empty() => "exact",
            _ if by_meaning => "meaning",
            _ => "words",
        });
    }
}

/// SQL for the notes in `p` that a caller who may read the notes of workspace
/// `$1` may read, narrowed by `clause`. Words, meaning, passages and the counts
/// all go by it, so what a caller may not read is left out here.
fn readable(clause: &str) -> String {
    format!("p.account_id = $1 AND ({clause})")
}

/// What search by meaning has for the `query` of `search` or `notes_list`.
/// The caller holds no connection and no [`turn`] yet.
pub(in crate::routes::ai) async fn asked(
    pool: &PgPool,
    account: Uuid,
    name: &str,
    args: &Map<String, Value>,
    reads_notes: bool,
) -> Result<Asked, ApiError> {
    if !reads_notes || !matches!(name, "search" | "notes_list") {
        return Ok(Asked::Off);
    }
    let query = args.get("query").map(params::to_s).unwrap_or_default();
    Ok(meaning::ask(pool, account, &searched(&query)).await?)
}

/// The records a scan found, best first, and what cuts their text to the
/// part that matched.
pub(in crate::routes) struct Notes {
    pub(in crate::routes) ids: Vec<Uuid>,
    /// For each part of the query, the records that match it best, equally.
    pub(in crate::routes::ai) parts: Vec<Vec<Uuid>>,
    /// Those that match nearly as much of the query as any does.
    pub(in crate::routes::ai) strong: HashSet<Uuid>,
    /// The words of the query that matched none.
    pub(in crate::routes::ai) absent: Vec<String>,
    pub(super) lacks: Lacks,
    pub(super) query: Query,
    weights: Weights,
    /// The passages of the notes that have their place by meaning.
    pub(super) meant: HashMap<Uuid, Part>,
    /// What the answer says of search by meaning itself.
    said: Option<String>,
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

/// [`ranked`] for the search that people type in, where `sql` can also read
/// the `tag` that narrows it, as `$2`. Without one nothing else is bound: a
/// connection keeps one prepared statement for the same text, and [`ranked`]
/// can send that text with the workspace alone.
pub(in crate::routes) async fn close(
    conn: &mut PgConnection,
    account: Uuid,
    query: Query,
    sql: &str,
    tag: Option<&str>,
    limit: usize,
) -> Result<Notes, sqlx::Error> {
    let mut rows = sqlx::query(sql).bind(account);
    if let Some(tag) = tag {
        rows = rows.bind(tag);
    }
    scan(rows.fetch(conn), query, limit).await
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
            meant: HashMap::new(),
            said: None,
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
pub(in crate::routes) async fn matching(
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
        "SELECT id, title, {} AS text, kind = 'page' AS daily FROM pages p \
         WHERE {} ORDER BY updated_at DESC",
        canvas::SEARCHED_BODY,
        readable(clause)
    );
    ranked(conn, account, query, &sql, limit).await
}

/// [`notes`], with those that are near in meaning where search by meaning has
/// something to go on.
pub(super) async fn notes_and_near(
    conn: &mut PgConnection,
    account: Uuid,
    query: Query,
    clause: &str,
    limit: usize,
    asked: &Asked,
) -> Result<Notes, sqlx::Error> {
    let Asked::Vector(question) = asked else {
        let mut found = notes(conn, account, query, clause, limit).await?;
        if matches!(asked, Asked::Away) {
            found.said = Some("Searched by words only, meaning is not available.".into());
        }
        return Ok(found);
    };
    let mut found = notes(conn, account, query, clause, usize::MAX).await?;
    let mut parts = near(conn, account, question, clause, limit).await?;
    let near: Vec<Uuid> = parts.iter().map(|(id, _)| *id).collect();
    let is_exact = |id: &Uuid| found.lacks.get(id).is_some_and(Vec::is_empty);
    let exact: Vec<Uuid> = found.ids.iter().copied().filter(is_exact).collect();
    let order = found_order::order(&exact, &near, &found.ids, limit);
    let by_meaning = |id: &Uuid| order.contains(&(*id, true)) && !is_exact(id);
    parts.retain(|(id, _)| by_meaning(id));
    found.meant = parts.into_iter().collect();
    found.ids = order.into_iter().map(|(id, _)| id).collect();
    let (ready, all) = meaning::ready(conn, account, question, &readable(clause)).await?;
    if ready < all {
        found.said = Some(format!(
            "{ready} of {all} notes are ready for meaning. Only words can find the others."
        ));
    }
    Ok(found)
}

/// The `limit` notes nearest to the question, each with the nearest of the
/// passages that it still has. One without any is left out.
async fn near(
    conn: &mut PgConnection,
    account: Uuid,
    question: &Question,
    clause: &str,
    limit: usize,
) -> Result<Vec<(Uuid, Part)>, sqlx::Error> {
    let mut rest = meaning::nearest(conn, account, question, &readable(clause)).await?;
    let mut found: Vec<(Uuid, Part)> = Vec::new();
    // Nearly always one batch: more only when notes were changed since.
    for _ in 0..MOST_BATCHES {
        let Some((_, next)) = rest.first() else { break };
        // A note whose nearest passage is gone can come after the next ones.
        if found.len() >= limit && found[limit - 1].1.near >= next[0].near {
            break;
        }
        let batch: Vec<_> = rest.drain(..limit.min(rest.len())).collect();
        let ids = batch.iter().map(|(id, _)| *id).collect::<Vec<_>>();
        let texts = texts_of(conn, account, clause, &ids).await?;
        for (id, parts) in batch {
            let Some(text) = texts.get(&id) else { continue };
            if let Some((part, _)) = text.present(question, id, &parts) {
                found.push((id, part.clone()));
            }
        }
        found.sort_by(|a, b| b.1.near.total_cmp(&a.1.near).then(a.0.cmp(&b.0)));
    }
    found.truncate(limit);
    Ok(found)
}

/// A note as it is now.
struct Text {
    title: String,
    /// What the search by words reads.
    text: String,
    /// The JSON of a canvas.
    canvas: Option<String>,
}

impl Text {
    fn present<'p>(
        &self,
        question: &Question,
        id: Uuid,
        parts: &'p [Part],
    ) -> Option<(&'p Part, Passage)> {
        let body = self.canvas.as_ref().unwrap_or(&self.text);
        question.present(id, parts, &self.title, body, self.canvas.is_some())
    }
}

/// Those of the notes `ids` that may still be read.
async fn texts_of(
    conn: &mut PgConnection,
    account: Uuid,
    clause: &str,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Text>, sqlx::Error> {
    let sql = format!(
        "SELECT id, title, {} AS text, CASE WHEN kind = 'canvas' THEN body END AS canvas \
         FROM pages p WHERE {} AND id = ANY($2)",
        canvas::SEARCHED_BODY,
        readable(clause)
    );
    let rows = sqlx::query(&sql).bind(account).bind(ids);
    let rows = rows.fetch_all(conn).await?;
    let text = |row: &PgRow, name| -> Result<String, sqlx::Error> {
        Ok(row.try_get::<Option<String>, _>(name)?.unwrap_or_default())
    };
    rows.iter()
        .map(|row| {
            let note = Text {
                title: text(row, "title")?,
                text: text(row, "text")?,
                canvas: row.try_get("canvas")?,
            };
            Ok((row.try_get("id")?, note))
        })
        .collect()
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
         -extract(epoch FROM updated_at) AS place FROM pages p WHERE {}",
        canvas::SEARCHED_BODY,
        readable(clause)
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

    /// The words of `text`, a found record's, that made it match, or nothing
    /// when `title` has as many of the query's.
    pub(in crate::routes) fn matched(&self, title: &str, text: &str) -> String {
        note_search::matched(&self.query, &self.weights, title, text).join(" ")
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

    /// Adds to `remarks` what search by meaning changes in them.
    pub(super) fn add_meaning(&self, remarks: &mut Map<String, Value>) {
        if let Some(said) = &self.said {
            remarks.insert("meaning".into(), json!(said));
        }
        for (name, more) in [("inexact", NEAREST), ("absent", IN_OTHER_WORDS)] {
            if let Some(Value::String(text)) = remarks.get_mut(name)
                && !self.meant.is_empty()
            {
                *text += more;
            }
        }
    }

    /// Reads the `found` notes again, by the same `clause`, and takes off those
    /// that may no longer be read. Gives each the `passage` that matched, and
    /// the `heading` it is under, or for one found by meaning how to `read`
    /// around it. The rest of the answer has `taken` characters.
    pub(super) async fn read_passages(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
        clause: &str,
        asked: &Asked,
        found: &mut Vec<Value>,
        taken: usize,
    ) -> Result<(), ApiError> {
        let mut texts = texts_of(conn, account, clause, &self.ids).await?;
        let mut near = HashMap::new();
        if let Asked::Vector(question) = asked {
            for (id, part) in &self.meant {
                let text = texts.get(id);
                let part = std::slice::from_ref(part);
                match text.and_then(|text| text.present(question, *id, part)) {
                    Some((_, passage)) => {
                        near.insert(*id, passage);
                    }
                    // It was changed since its place was found.
                    None => {
                        texts.remove(id);
                    }
                }
            }
        }
        found.retain(|note| id_of(note).is_some_and(|id| texts.contains_key(&id)));
        self.add_passages(found, &texts, &near, taken);
        Ok(())
    }

    /// Gives each of the `found` notes its `passage`, while there is room; one
    /// that is `near` always gets it. Every clip is marked, since its title is
    /// outside text too.
    fn add_passages(
        &self,
        found: &mut [Value],
        texts: &HashMap<Uuid, Text>,
        near: &HashMap<Uuid, Passage>,
        taken: usize,
    ) {
        let text_of = |note: &Value| id_of(note).and_then(|id| Some((id, texts.get(&id)?)));
        for note in found.iter_mut() {
            if text_of(note).is_some_and(|(_, note)| marked_untrusted(&note.text)) {
                note["untrusted"] = json!(true);
            }
        }
        let listed: usize = found.iter().map(size).sum();
        let mut left = PASSAGES_CHARS.min(ANSWER_CHARS.saturating_sub(listed + taken));
        let mut full = false;
        for (n, note) in found.iter_mut().enumerate() {
            let Some((id, text)) = text_of(note) else {
                continue;
            };
            let limit = if n < FULL_PASSAGES {
                PASSAGE_CHARS
            } else {
                SHORT_PASSAGE_CHARS
            };
            full |= left < limit;
            let before = size(note);
            if let Some(passage) = near.get(&id) {
                note["passage"] = json!(self.part(&passage.text[passage.start..], limit));
                note["read"] = around(id, text, passage);
            } else if full {
                continue;
            } else if let Some(passage) =
                note_search::passage(&self.query, &self.weights, &text.text, limit)
            {
                note["passage"] = json!(passage.text);
                // A canvas is read whole, not by heading.
                if let Some(heading) = passage.heading.filter(|_| text.canvas.is_none()) {
                    note["heading"] = json!(heading);
                }
            }
            left = left.saturating_sub(size(note) - before);
        }
    }

    /// `text`, a passage near in meaning, cut to `limit` characters: where words
    /// of the query are, or else its start. "…" says that it was cut.
    fn part(&self, text: &str, limit: usize) -> String {
        if text.chars().count() <= limit {
            return text.into();
        }
        let part = note_search::passage(&self.query, &self.weights, text, limit - 1);
        let part = part.map_or_else(|| text.chars().take(limit - 1).collect(), |p| p.text);
        format!("{}…", part.trim_end())
    }
}

/// The call that reads the text around `passage` of note `id`: its section,
/// where its heading leads there, or else the note.
fn around(id: Uuid, note: &Text, passage: &Passage) -> Value {
    let mut arguments = json!({ "id": id });
    let lines = passage.text[passage.start..].lines();
    let said: Vec<&str> = lines
        .skip_while(|line| line.trim().is_empty() || line.starts_with('#'))
        .collect();
    let leads = |heading: &str| {
        let section = note_write::section(&note.text, heading);
        section.is_ok_and(|section| section.contains(&said.join("\n")))
    };
    let heading = &passage.heading;
    if note.canvas.is_none()
        && !heading.is_empty()
        && heading.chars().count() <= HEADING_CHARS
        && leads(heading)
    {
        arguments["heading"] = json!(heading);
    }
    json!({ "tool": "notes_get", "arguments": arguments })
}

/// `search`: the families whose read scope `reads` allows; the in-app
/// assistant reads them all.
pub(in crate::routes::ai) async fn search(
    conn: &mut PgConnection,
    ws: &Ws,
    text: &str,
    reads: impl Fn(&str) -> bool,
    asked: &Asked,
) -> Result<Value, ApiError> {
    let account = ws.account_id;
    let text = searched(text);
    let query = || Query::new(&text, ws.date_order);
    let mut words = query().absent_in("");
    let mut lacks = Lacks::new();
    let clause = "archived_at IS NULL";
    let mut notes = None;
    let mut pages = Vec::new();
    if reads("read:notes") {
        let matched = notes_and_near(conn, account, query(), clause, 20, asked).await?;
        words.retain(|word| matched.absent.contains(word));
        pages = listed(conn, ws, None, &matched.ids).await?;
        lacks.extend(matched.lacks.clone());
        notes = Some(matched);
    }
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
    let meant = notes.as_ref().is_some_and(|notes| !notes.meant.is_empty());
    let none = inexact(&query(), &lacks, meant, listed).then_some("Nothing");
    let others = "archived notes";
    let mut remarks = remarks(conn, account, &words, none, &families, others, reads).await?;
    if let Some(notes) = &notes {
        let pages = &mut found[0].1;
        notes
            .read_passages(conn, account, clause, asked, pages, 0)
            .await?;
        notes.add_meaning(&mut remarks);
        add_match(pages, &notes.lacks, &notes.meant);
    }
    let taken: usize = remarks.values().map(size).sum();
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
        let note = || Text {
            title: "Clip".into(),
            text: text.clone(),
            canvas: None,
        };
        let texts = ids.iter().map(|id| (*id, note())).collect();
        let notes = Notes {
            ids,
            parts: Vec::new(),
            strong: HashSet::new(),
            absent: Vec::new(),
            lacks: HashMap::new(),
            query,
            weights,
            meant: HashMap::new(),
            said: None,
        };
        notes.add_passages(&mut found, &texts, &HashMap::new(), 0);
        assert!(found[0]["passage"].is_string());
        assert!(found[29]["passage"].is_null());
        for note in &found {
            assert_eq!(note["untrusted"], true, "{note}");
        }
    }
}
