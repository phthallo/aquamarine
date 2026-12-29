//! Facts from the lines that a member wrote in their notes: which lines those
//! are, the jobs that read them by rules (`aquamarine_core::facts`), and what
//! `about` gives of a record. No model is asked.
//!
//! [`page_saved`] runs in the save of a note, with the note's row locked. A
//! job locks `accounts`, then the note, then the records that a fact is about,
//! and writes `facts` and `fact_lines` last.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use aquamarine_core::facts::{self, Fact, Reader, Subject};
use aquamarine_core::identity::Merges;
use aquamarine_core::people::Person;
use aquamarine_core::{identity as names, memory};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::ai::line_changes::{self, Note};
use super::ai::member_questions::{NO_AGENTS_MEMORY, secret_lines, sensitive, sources_sql};
use super::ai::note_conflicts::line_key;
use super::extension_records::{self, Opened, Records};
use super::extensions;
use super::identity::{self, PROJECT_SHOWN};
use super::pages::text::is_day;
use super::web_read::marked_untrusted;
use crate::auth::hex;
use crate::changes::Changes;
use crate::queue::Failure;
use crate::{ApiError, encryption, preferences, time};

/// Minutes that a line is left alone before it is read.
const SETTLED_MINUTES: i64 = 2;
/// The lines that one job reads.
const LINES: i64 = 200;
const A_NOTE: i64 = 20;
const A_MEMBER: i64 = 5_000;
/// The members that one job looks back for, and how far, and in how many notes.
const MEMBERS: i64 = 10;
const BACK_DAYS: i64 = 90;
const BACK_NOTES: i64 = 1_000;

/// The pairs of lines that a save compares. In a rewrite with more, no line
/// counts as the member's own.
const COMPARED: usize = 20_000;

const PEOPLE: &str = "people";

/// A line of a note, and the digest of it and what it stands under.
struct Placed<'a> {
    line: memory::Line<'a>,
    paragraph: String,
}

impl Placed<'_> {
    fn place(&self) -> i32 {
        i32::try_from(self.line.at).unwrap_or(i32::MAX)
    }
}

fn placed(body: &str) -> Vec<Placed<'_>> {
    let digest = |line: &memory::Line| {
        let mut digest = Sha256::new();
        for part in line.path.iter().chain(&line.under).chain([&line.text]) {
            digest.update(part.trim());
            digest.update("\n");
        }
        hex(&digest.finalize())
    };
    let lines = memory::said(body).into_iter();
    lines
        .map(|line| Placed {
            paragraph: digest(&line),
            line,
        })
        .collect()
}

/// A note before or after a save.
pub(crate) struct Text<'a> {
    pub(crate) title: &'a str,
    pub(crate) body: &'a str,
}

/// Keeps which lines of the note are a member's own after a save that changed
/// its text, and drops the facts of the lines that are gone. `own`: the member
/// typed what is new in it.
pub(crate) async fn page_saved(
    conn: &mut PgConnection,
    changes: &Changes,
    page: Uuid,
    before: Option<Text<'_>>,
    after: Text<'_>,
    own: bool,
) -> Result<(), ApiError> {
    if marked_untrusted(after.body) {
        return Ok(forget_page(conn, page).await?);
    }
    if before
        .as_ref()
        .is_some_and(|before| before.title != after.title)
    {
        // The title says whether it is a day's note, and what its lines are.
        sqlx::query(
            "WITH gone AS (DELETE FROM facts WHERE page_id = $1) \
             UPDATE fact_lines SET rules_at = NULL, tries = 0, retry_at = NULL WHERE page_id = $1",
        )
        .bind(page)
        .execute(&mut *conn)
        .await?;
    }
    let before = before.map_or("", |before| before.body);
    if before == after.body {
        return Ok(());
    }
    let (was, is) = (placed(before), placed(after.body));
    let had: HashMap<&str, &str> = was
        .iter()
        .rev()
        .map(|one| (one.line.text, one.paragraph.as_str()))
        .collect();
    let old: HashSet<&str> = was.iter().map(|one| one.paragraph.as_str()).collect();
    let now: HashSet<&str> = is.iter().map(|one| one.paragraph.as_str()).collect();
    let new = is.iter().filter(|one| !old.contains(&*one.paragraph));
    // A line that stands under something else now is as old as it was, and as
    // much the member's own.
    let (moved, new): (Vec<&Placed>, Vec<&Placed>) =
        new.partition(|one| had.contains_key(one.line.text));
    if !moved.is_empty() {
        let from: Vec<&str> = moved.iter().map(|one| had[one.line.text]).collect();
        let to: Vec<&str> = moved.iter().map(|one| one.paragraph.as_str()).collect();
        sqlx::query(
            "INSERT INTO fact_lines (page_id, paragraph, user_id, written_at) \
             SELECT DISTINCT ON (m.to_) $1, m.to_, l.user_id, l.written_at \
             FROM unnest($2::text[], $3::text[]) m (from_, to_) \
             JOIN fact_lines l ON l.page_id = $1 AND l.paragraph = m.from_ \
             ON CONFLICT DO NOTHING",
        )
        .bind(page)
        .bind(&from)
        .bind(&to)
        .execute(&mut *conn)
        .await?;
    }
    if own
        && !new.is_empty()
        && let Some(user) = changes.member(conn).await?
    {
        let new = without_edits_of_others(conn, (page, user), (&was, &is), new).await?;
        // A line that can't state anything is read with that.
        let (paragraphs, may): (Vec<&str>, Vec<bool>) = new
            .iter()
            .map(|one| (one.paragraph.as_str(), Reader::may_state(one.line.text)))
            .unzip();
        sqlx::query(
            "INSERT INTO fact_lines (page_id, paragraph, user_id, written_at, rules_at) \
             SELECT DISTINCT ON (paragraph) $1, paragraph, $3, $4, CASE WHEN NOT may THEN $4 END \
             FROM unnest($2::text[], $5::boolean[]) l (paragraph, may) ON CONFLICT DO NOTHING",
        )
        .bind(page)
        .bind(&paragraphs)
        .bind(user)
        .bind(time::now())
        .bind(&may)
        .execute(&mut *conn)
        .await?;
    }
    let gone: Vec<&str> = old.difference(&now).copied().collect();
    if !gone.is_empty() {
        sqlx::query(
            "WITH gone AS (DELETE FROM facts WHERE page_id = $1 AND paragraph = ANY($2)) \
             DELETE FROM fact_lines WHERE page_id = $1 AND paragraph = ANY($2)",
        )
        .bind(page)
        .bind(&gone)
        .execute(&mut *conn)
        .await?;
    }
    Ok(keep_places(conn, page, &is).await?)
}

/// Keeps the place of each line with a fact, as others came or went above it.
async fn keep_places(
    conn: &mut PgConnection,
    page: Uuid,
    lines: &[Placed<'_>],
) -> Result<(), sqlx::Error> {
    let stating: Vec<(String, i32)> =
        sqlx::query_as("SELECT DISTINCT paragraph, place FROM facts WHERE page_id = $1")
            .bind(page)
            .fetch_all(&mut *conn)
            .await?;
    if stating.is_empty() {
        return Ok(());
    }
    let places: HashMap<&str, i32> = lines
        .iter()
        .map(|one| (one.paragraph.as_str(), one.place()))
        .collect();
    for (paragraph, was) in stating {
        let Some(place) = places.get(&*paragraph).filter(|place| **place != was) else {
            continue;
        };
        sqlx::query("UPDATE facts SET place = $3 WHERE page_id = $1 AND paragraph = $2")
            .bind(page)
            .bind(paragraph)
            .bind(place)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// For each of `lines` that isn't in both texts, the lines around it that are.
/// `other` has the texts of the other side, each as often as it is there.
fn changed<'a, 'b>(
    lines: &'b [Placed<'a>],
    other: &[Placed<'a>],
) -> Vec<(&'b Placed<'a>, [Option<&'a str>; 2])> {
    let mut left: HashMap<&str, usize> = HashMap::new();
    for one in other {
        *left.entry(one.line.text).or_default() += 1;
    }
    let mut before = None;
    let mut found: Vec<(&Placed, [Option<&str>; 2])> = Vec::new();
    // Those of `found` that no line that stays came after yet.
    let mut open = 0;
    for one in lines {
        match left.get_mut(one.line.text).filter(|left| **left > 0) {
            Some(left) => {
                *left -= 1;
                before = Some(one.line.text);
                for (_, around) in &mut found[open..] {
                    around[1] = before;
                }
                open = found.len();
            }
            None => found.push((one, [before, None])),
        }
    }
    found
}

/// `new` less the lines that may be an edit of one that someone else wrote:
/// "I" is still them in it. That is every line in the place of one that
/// `user` isn't known to have written, and one with most of its words
/// elsewhere.
async fn without_edits_of_others<'a>(
    conn: &mut PgConnection,
    (page, user): (Uuid, Uuid),
    (was, is): (&[Placed<'_>], &[Placed<'_>]),
    mut new: Vec<&'a Placed<'a>>,
) -> Result<Vec<&'a Placed<'a>>, sqlx::Error> {
    let gone = changed(was, is);
    if gone.is_empty() {
        return Ok(new);
    }
    let paragraphs: Vec<&str> = gone.iter().map(|(one, _)| one.paragraph.as_str()).collect();
    let own: HashSet<String> = sqlx::query_scalar(
        "SELECT paragraph FROM fact_lines \
         WHERE page_id = $1 AND user_id = $2 AND paragraph = ANY($3)",
    )
    .bind(page)
    .bind(user)
    .bind(&paragraphs)
    .fetch_all(conn)
    .await?
    .into_iter()
    .collect();
    let theirs = gone.iter().filter(|(one, _)| !own.contains(&one.paragraph));
    let theirs: Vec<_> = theirs.collect();
    if theirs.len() * new.len() > COMPARED {
        return Ok(Vec::new());
    }
    let words =
        |one: &Placed| -> HashSet<String> { memory::words(one.line.text).into_iter().collect() };
    let old: Vec<HashSet<String>> = theirs.iter().map(|(one, _)| words(one)).collect();
    let instead: HashSet<usize> = changed(is, was)
        .iter()
        .filter(|(_, [above, below])| {
            let mut around = theirs.iter().map(|(_, around)| around);
            around.any(|around| around[0] == *above || around[1] == *below)
        })
        .map(|(one, _)| one.line.at)
        .collect();
    new.retain(|one| {
        let new = words(one);
        let near =
            |old: &HashSet<String>| new.intersection(old).count() * 2 > new.len().min(old.len());
        !instead.contains(&one.line.at) && !old.iter().any(near)
    });
    Ok(new)
}

/// Forgets what a note's lines state, as when the server can't read it any more.
pub(crate) async fn forget_page(conn: &mut PgConnection, page: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "WITH gone AS (DELETE FROM facts WHERE page_id = $1) \
         DELETE FROM fact_lines WHERE page_id = $1",
    )
    .bind(page)
    .execute(conn)
    .await?;
    Ok(())
}

/// Forgets what all notes of the workspace state, as they are end-to-end
/// encrypted. Nobody's earlier notes are looked through later on.
pub(crate) async fn forget(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    for sql in [
        "DELETE FROM facts WHERE account_id = $1 AND page_id IS NOT NULL",
        "DELETE FROM fact_lines WHERE page_id IN (SELECT id FROM pages WHERE account_id = $1)",
        "UPDATE memberships SET facts_looked_back_at = now() AT TIME ZONE 'UTC' \
         WHERE account_id = $1",
    ] {
        sqlx::query(sql).bind(account).execute(&mut *conn).await?;
    }
    Ok(())
}

/// Forgets the facts that are about the records `references` or name them, as
/// those are deleted.
pub(crate) async fn forget_records(
    conn: &mut PgConnection,
    account: Uuid,
    references: &[String],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM facts WHERE account_id = $1 AND (subject = ANY($2) OR value_key = ANY($2))",
    )
    .bind(account)
    .bind(references)
    .execute(conn)
    .await?;
    Ok(())
}

pub(crate) async fn forget_projects(
    conn: &mut PgConnection,
    account: Uuid,
    projects: &[Uuid],
) -> Result<(), sqlx::Error> {
    let reference = |id: &Uuid| format!("aquamarine/project-{id}");
    let references: Vec<String> = projects.iter().map(reference).collect();
    forget_records(conn, account, &references).await
}

/// The same for all records of an extension's collection, as it is end-to-end
/// encrypted.
pub(crate) async fn forget_collection(
    conn: &mut PgConnection,
    account: Uuid,
    extension: &str,
    collection: &str,
) -> Result<(), sqlx::Error> {
    let of: Vec<String> = sqlx::query_scalar(
        "SELECT extension_id || '/' || id FROM extension_records \
         WHERE account_id = $1 AND extension_id = $2 AND collection = $3",
    )
    .bind(account)
    .bind(extension)
    .bind(collection)
    .fetch_all(&mut *conn)
    .await?;
    forget_records(conn, account, &of).await
}

pub(crate) fn of_member(user: Uuid) -> String {
    format!("user/{user}")
}

/// The people and projects that lines of a workspace may name.
struct Named {
    people: Vec<Person>,
    projects: Vec<Person>,
    merges: Arc<Merges>,
}

async fn named(conn: &mut PgConnection, account: Uuid) -> Result<Named, ApiError> {
    let merges = Arc::new(identity::standing(conn, account).await?);
    let installs = extensions::all(conn, account).await?;
    let install = installs.into_iter().find(|install| {
        install.extension_id == PEOPLE && install.collection(PEOPLE) && !install.encrypted(PEOPLE)
    });
    let people = match install {
        Some(install) => {
            let records = Records {
                account_id: account,
                zone: chrono_tz::UTC,
                install,
                collection: PEOPLE.to_string(),
                keys: None,
                at_rest: encryption::key()?.clone(),
                merges: merges.clone(),
            };
            let person = |record: Opened| {
                let text = |field: &str| {
                    let text = record.data[field].as_str().unwrap_or_default().trim();
                    (!text.is_empty()).then(|| text.to_string())
                };
                Some(Person {
                    id: format!("{PEOPLE}/{}", record.id),
                    names: [text("name")?]
                        .into_iter()
                        .chain(text("nickname"))
                        .collect(),
                    other_names: names::other_names(&record.data)
                        .map(str::to_string)
                        .collect(),
                })
            };
            extension_records::scan(conn, &records, None, None, person).await?
        }
        None => Vec::new(),
    };
    let projects: Vec<(Uuid, String, Vec<String>)> = sqlx::query_as(&format!(
        "SELECT id, name, other_names FROM projects WHERE account_id = $1 AND {PROJECT_SHOWN}"
    ))
    .bind(account)
    .fetch_all(conn)
    .await?;
    let projects = projects.into_iter().map(|(id, name, other_names)| Person {
        id: format!("aquamarine/project-{id}"),
        names: vec![name],
        other_names,
    });
    Ok(Named {
        people,
        projects: projects.collect(),
        merges,
    })
}

/// Where a note is that the rules may read.
const READABLE: &str = "p.kind = 'page' AND p.ciphertext IS NULL AND p.archived_at IS NULL \
     AND NOT p.template AND NOT p.draft";

/// When what was tried `tries` times is next due: in 2 minutes, then twice as
/// long each time, up to a day and a half.
fn retry_at(tries: &str) -> String {
    format!("$1 + interval '1 minute' * power(2, least({tries} + 1, 11))")
}

/// Takes up to `most` lines that are due, the newest first, by note. Each is
/// put off before it is read, so that whatever goes wrong with it, a panic or
/// the job's time limit too, it can't be first again the next time.
async fn take_due(
    pool: &PgPool,
    account: Option<Uuid>,
    most: Option<i64>,
) -> Result<Vec<(Uuid, Uuid, Vec<String>)>, sqlx::Error> {
    let now = time::now();
    // A save holds a note's lines in another order, so none is waited for.
    sqlx::query_as(&format!(
        "WITH due AS ( \
           UPDATE fact_lines l SET tries = l.tries + 1, retry_at = {} \
           FROM (SELECT p.account_id, l.page_id, l.paragraph FROM fact_lines l \
             JOIN pages p ON p.id = l.page_id \
             WHERE l.rules_at IS NULL AND l.written_at <= $2 \
             AND (l.retry_at IS NULL OR l.retry_at <= $1) \
             AND ($3::uuid IS NULL OR p.account_id = $3) AND {READABLE} \
             ORDER BY l.written_at DESC LIMIT $4 FOR UPDATE OF l SKIP LOCKED) d \
           WHERE l.page_id = d.page_id AND l.paragraph = d.paragraph \
           RETURNING d.account_id, l.page_id, l.paragraph) \
         SELECT account_id, page_id, array_agg(paragraph) FROM due \
         GROUP BY account_id, page_id ORDER BY account_id",
        retry_at("l.tries")
    ))
    .bind(now)
    .bind(now - TimeDelta::minutes(SETTLED_MINUTES))
    .bind(account)
    .bind(most)
    .fetch_all(pool)
    .await
}

/// `FactsJob`, each minute: reads the lines that were left alone for a while.
/// Each note is a transaction of its own, so a job that stops half way leaves
/// the rest for a later one.
pub(crate) async fn read_due(pool: &PgPool) -> Result<(), Failure> {
    let mut known: Option<(Uuid, Option<Named>)> = None;
    for (account, page, paragraphs) in take_due(pool, None, Some(LINES)).await? {
        if known.as_ref().is_none_or(|(of, _)| *of != account) {
            let mut conn = pool.acquire().await?;
            let found = named(&mut conn, account).await;
            drop(conn);
            if let Err(error) = &found {
                tracing::error!(%account, ?error, "the names of a workspace could not be read");
                take_due(pool, Some(account), None).await?;
            }
            known = Some((account, found.ok()));
        }
        let Some((_, Some(named))) = &known else {
            continue;
        };
        if let Err(error) = read_page(pool, (account, page), &paragraphs, named).await {
            tracing::error!(%page, ?error, "the facts of a note could not be read");
        }
    }
    let old: Vec<Uuid> = sqlx::query_scalar(&format!("SELECT id FROM pages WHERE {OLD}"))
        .fetch_all(pool)
        .await?;
    for page in old {
        if let Err(error) = renew(pool, page).await {
            tracing::error!(%page, %error, "the old facts of a note could not be deleted");
        }
    }
    Ok(())
}

/// A note that a server without facts changed or encrypted since its lines were
/// kept, as `index_pages_with_old_facts` has it.
const OLD: &str = "(facts_edited_at <> edited_at \
     OR facts_edited_at IS NOT NULL AND ciphertext IS NOT NULL)";

/// Deletes the facts of such a note, and forgets the lines that are gone. The
/// others are read again, as the title may be another one too.
async fn renew(pool: &PgPool, page: Uuid) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let note: Option<(String, bool)> = sqlx::query_as(&format!(
        "SELECT body, ciphertext IS NOT NULL FROM pages WHERE id = $1 AND {OLD} FOR UPDATE"
    ))
    .bind(page)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((body, encrypted)) = note else {
        return Ok(());
    };
    if encrypted || marked_untrusted(&body) {
        forget_page(&mut tx, page).await?;
    } else {
        let lines = placed(&body);
        let paragraphs: Vec<&str> = lines.iter().map(|one| one.paragraph.as_str()).collect();
        sqlx::query(
            "WITH old AS (DELETE FROM facts WHERE page_id = $1), \
               gone AS (DELETE FROM fact_lines WHERE page_id = $1 AND paragraph <> ALL($2)) \
             UPDATE fact_lines SET rules_at = NULL, tries = 0, retry_at = NULL \
             WHERE page_id = $1 AND paragraph = ANY($2)",
        )
        .bind(page)
        .bind(&paragraphs)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE pages SET facts_edited_at = CASE WHEN ciphertext IS NULL THEN edited_at END \
         WHERE id = $1",
    )
    .bind(page)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

#[derive(FromRow)]
struct Written {
    paragraph: String,
    user_id: Uuid,
    written_at: NaiveDateTime,
    /// The preferences of the workspace and the member; none for someone who
    /// left.
    workspace: Option<Value>,
    member: Option<Value>,
}

/// A fact and the line that states it.
struct Stated<'a> {
    user: Uuid,
    said_on: NaiveDate,
    line: &'a Placed<'a>,
    fact: Fact,
}

async fn read_page(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    paragraphs: &[String],
    named: &Named,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    // Encrypting a collection and removing a member lock this row first.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let note: Option<(String, String, bool)> = sqlx::query_as(&format!(
        "SELECT p.title, p.body, lower(btrim(p.title)) = 'memory' OR NOT {} FROM pages p \
         WHERE p.id = $1 AND {READABLE} FOR UPDATE",
        NO_AGENTS_MEMORY.replace("x.", "p.")
    ))
    .bind(page)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((title, body, is_memory)) = note else {
        return Ok(());
    };
    let written: Vec<Written> = sqlx::query_as(
        "SELECT l.paragraph, l.user_id, l.written_at, a.preferences AS workspace, \
           m.preferences AS member FROM fact_lines l \
         LEFT JOIN memberships m ON m.user_id = l.user_id AND m.account_id = $3 \
         LEFT JOIN accounts a ON a.id = m.account_id \
         WHERE l.page_id = $1 AND l.paragraph = ANY($2) AND l.rules_at IS NULL",
    )
    .bind(page)
    .bind(paragraphs)
    .bind(account)
    .fetch_all(&mut *tx)
    .await?;
    let people_sealed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs WHERE account_id = $1 \
         AND extension_id = $2 AND encrypted_collections ? $2)",
    )
    .bind(account)
    .bind(PEOPLE)
    .fetch_one(&mut *tx)
    .await?;
    let people = if people_sealed {
        &[][..]
    } else {
        &named.people
    };
    let mut written: HashMap<&str, &Written> = written
        .iter()
        .map(|one| (one.paragraph.as_str(), one))
        .collect();
    let lines = placed(&body);
    let mut stated = Vec::new();
    if !is_memory && !marked_untrusted(&body) && !sensitive(&title) {
        let secret = secret_lines(&body);
        let reader = Reader::new(people, &named.projects, &named.merges);
        let day = is_day(&title).then(|| title.parse().ok()).flatten();
        for placed in &lines {
            let Some(one) = written.remove(&*placed.paragraph) else {
                continue;
            };
            let (Some(workspace), Some(member)) = (&one.workspace, &one.member) else {
                continue;
            };
            let line = &placed.line;
            let around = line.path.iter().chain(&line.under).chain([&line.text]);
            if secret.get(line.at).copied().unwrap_or(true)
                || around.into_iter().any(|t| sensitive(t))
            {
                continue;
            }
            let zone = time::zone_of(&preferences::merge(workspace, member));
            let said_on = time::date_in(one.written_at, zone);
            let path: Vec<&str> = [title.as_str()]
                .into_iter()
                .chain(line.path.iter().copied())
                .collect();
            let found = reader.read(line.text, &path, &line.under, said_on, day);
            stated.extend(found.into_iter().map(|fact| Stated {
                user: one.user_id,
                said_on,
                line: placed,
                fact,
            }));
        }
    }
    save(&mut tx, (account, page), stated).await?;
    sqlx::query("UPDATE fact_lines SET rules_at = $3 WHERE page_id = $1 AND paragraph = ANY($2)")
        .bind(page)
        .bind(paragraphs)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Saves the facts whose records are still there, up to the limits.
async fn save(
    conn: &mut PgConnection,
    (account, page): (Uuid, Uuid),
    stated: Vec<Stated<'_>>,
) -> Result<(), sqlx::Error> {
    if stated.is_empty() {
        return Ok(());
    }
    let id_of = |reference: &str| -> Option<Uuid> {
        let (_, id) = reference.split_once('/')?;
        id.strip_prefix("project-").unwrap_or(id).parse().ok()
    };
    let ids: Vec<Uuid> = stated
        .iter()
        .filter_map(|one| match &one.fact.subject {
            Subject::Record(reference) => id_of(reference),
            Subject::Writer => None,
        })
        .collect();
    let mut there: HashSet<Uuid> = HashSet::new();
    for sql in [
        "SELECT id FROM extension_records WHERE account_id = $1 AND id = ANY($2) \
         ORDER BY id FOR KEY SHARE",
        "SELECT id FROM projects WHERE account_id = $1 AND id = ANY($2) ORDER BY id FOR KEY SHARE",
    ] {
        let found: Vec<Uuid> = sqlx::query_scalar(sql)
            .bind(account)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await?;
        there.extend(found);
    }
    for one in stated {
        let subject = match one.fact.subject {
            Subject::Writer => of_member(one.user),
            Subject::Record(reference) => {
                if !id_of(&reference).is_some_and(|id| there.contains(&id)) {
                    continue;
                }
                reference
            }
        };
        sqlx::query(&format!(
            "INSERT INTO facts (account_id, user_id, subject, relation, value, value_key, \
               starts_on, ends_on, said_on, page_id, line_key, paragraph, place, quote, made_by, sure, \
               is_change, is_guess, created_at) \
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'rule', $15, $16, $17, $18 \
             WHERE (SELECT count(*) FROM facts WHERE page_id = $10) < {A_NOTE} \
             AND (SELECT count(*) FROM facts WHERE user_id = $2 AND account_id = $1) < {A_MEMBER}"
        ))
        .bind(account)
        .bind(one.user)
        .bind(subject)
        .bind(one.fact.relation)
        .bind(one.fact.value)
        .bind(one.fact.key)
        .bind(one.fact.starts_on)
        .bind(one.fact.ends_on)
        .bind(one.said_on)
        .bind(page)
        .bind(line_key(page, one.line.line.text))
        .bind(&one.line.paragraph)
        .bind(one.line.place())
        .bind(one.line.line.said.trim())
        .bind(one.fact.sure)
        .bind(one.fact.is_change)
        .bind(one.fact.is_guess)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// `FactsLookBackJob`: finds the lines that members wrote before their lines
/// were kept, once for each member. A member of whom a note fails is looked at
/// again later: that does the same notes again, and what it kept already stays
/// as it is.
pub(crate) async fn look_back(pool: &PgPool) -> Result<(), Failure> {
    for _ in 0..MEMBERS {
        // Put off first, as in `take_due`.
        let next: Option<(Uuid, Uuid)> = sqlx::query_as(&format!(
            "UPDATE memberships SET facts_look_back_tries = facts_look_back_tries + 1, \
               facts_look_back_retry_at = {} \
             WHERE id = (SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id \
               WHERE m.facts_looked_back_at IS NULL AND NOT u.is_agent \
               AND (m.facts_look_back_retry_at IS NULL OR m.facts_look_back_retry_at <= $1) \
               ORDER BY m.created_at, m.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED) \
             RETURNING account_id, user_id",
            retry_at("facts_look_back_tries")
        ))
        .bind(time::now())
        .fetch_optional(pool)
        .await?;
        let Some((account, user)) = next else { break };
        match look_back_for(pool, account, user).await {
            Ok(true) => {
                sqlx::query(
                    "UPDATE memberships SET facts_looked_back_at = $3 \
                     WHERE account_id = $1 AND user_id = $2",
                )
                .bind(account)
                .bind(user)
                .bind(time::now())
                .execute(pool)
                .await?;
            }
            Ok(false) => {}
            Err(error) => {
                tracing::error!(%account, %user, %error, "a member's notes could not be looked through");
            }
        }
    }
    Ok(())
}

/// Whether all notes of the member could be looked through.
async fn look_back_for(pool: &PgPool, account: Uuid, user: Uuid) -> Result<bool, sqlx::Error> {
    let now = time::now();
    let pages: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT x.id FROM pages x WHERE {} \
         AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.account_id = $1 AND c.record_id = x.id \
           AND (c.origin = 'agent' OR c.writer_scopes IS NOT NULL OR c.caller IS NOT NULL)) \
         ORDER BY x.edited_at DESC, x.id LIMIT {BACK_NOTES}",
        sources_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(now - TimeDelta::days(BACK_DAYS))
    .fetch_all(pool)
    .await?;
    let mut whole = true;
    for page in pages {
        if let Err(error) = look_back_in(pool, page, user).await {
            tracing::error!(%page, %error, "a note could not be looked through");
            whole = false;
        }
    }
    Ok(whole)
}

async fn look_back_in(pool: &PgPool, page: Uuid, user: Uuid) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let note: Option<Note> = sqlx::query_as(
        "SELECT id, body, edited_at FROM pages WHERE id = $1 AND ciphertext IS NULL FOR UPDATE",
    )
    .bind(page)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(note) = note.filter(|note| !marked_untrusted(&note.body)) else {
        return Ok(());
    };
    let since = line_changes::since(&mut tx, &note).await?;
    let lines = placed(&note.body);
    let stating = lines.iter().filter(|one| Reader::may_state(one.line.text));
    let (paragraphs, written): (Vec<&str>, Vec<NaiveDateTime>) = stating
        .map(|one| {
            let at = since.get(one.line.text).copied();
            (one.paragraph.as_str(), at.unwrap_or(note.edited_at))
        })
        .unzip();
    sqlx::query(
        "INSERT INTO fact_lines (page_id, paragraph, user_id, written_at) \
         SELECT DISTINCT ON (paragraph) $1, paragraph, $4, written_at \
         FROM unnest($2::text[], $3::timestamp[]) l (paragraph, written_at) \
         ON CONFLICT DO NOTHING",
    )
    .bind(page)
    .bind(&paragraphs)
    .bind(&written)
    .bind(user)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE pages SET facts_edited_at = edited_at WHERE id = $1 AND facts_edited_at IS NULL",
    )
    .bind(page)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

#[derive(FromRow)]
struct Row {
    relation: String,
    value: String,
    value_key: String,
    starts_on: Option<NaiveDate>,
    ends_on: Option<NaiveDate>,
    said_on: NaiveDate,
    sure: bool,
    is_change: bool,
    is_guess: bool,
    user_id: Uuid,
    quote: String,
    page_id: Uuid,
    title: String,
}

/// What the members' notes say about `subjects`, the references that stand for
/// one record: each fact as an answer has it, and whether it held before.
pub(crate) async fn of(
    conn: &mut PgConnection,
    account: Uuid,
    subjects: &[String],
    merges: &Merges,
    today: NaiveDate,
) -> Result<Vec<(Value, bool)>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT f.relation, f.value, f.value_key, f.starts_on, f.ends_on, f.said_on, f.sure, \
           f.is_change, f.is_guess, f.user_id, f.quote, f.page_id, p.title \
         FROM facts f JOIN pages p ON p.id = f.page_id \
         JOIN fact_lines l ON l.page_id = f.page_id AND l.paragraph = f.paragraph \
         WHERE f.account_id = $1 AND f.subject = ANY($2) AND {READABLE} \
         AND p.facts_edited_at = p.edited_at \
         ORDER BY f.said_on, l.written_at, f.place, f.created_at, f.id"
    ))
    .bind(account)
    .bind(subjects)
    .fetch_all(conn)
    .await?;
    // What someone says they live in or work at is a place or an employer.
    let told: HashSet<(Uuid, &str, &str)> = rows
        .iter()
        .filter(|row| row.sure && !row.is_guess)
        .map(|row| (row.user_id, &*row.relation, &*row.value_key))
        .collect();
    let sure = |row: &Row| {
        let key = (row.user_id, &*row.relation, &*row.value_key);
        row.sure && (!row.is_guess || told.contains(&key))
    };
    let said = rows.iter().map(|row| facts::Said {
        relation: &row.relation,
        value: &row.value,
        key: merges.link(&row.value_key).into_owned(),
        starts_on: row.starts_on,
        ends_on: row.ends_on,
        said_on: row.said_on,
        // The day of the note, and not one that it began on.
        noted: !row.is_change && row.starts_on.is_some_and(|on| on.to_string() == row.title),
        sure: sure(row),
        is_change: row.is_change,
    });
    let said: Vec<facts::Said> = said.collect();
    let held = facts::held(&said, today);
    Ok(held
        .into_iter()
        .map(|fact| {
            let row = &rows[fact.at];
            let mut json = json!({
                "relation": row.relation,
                "value": row.value,
                "said_on": row.said_on,
                "quote": row.quote,
                "source": { "kind": "note", "id": row.page_id, "title": row.title },
            });
            for (key, day) in [("from", fact.from), ("to", fact.to)] {
                if let Some(day) = day {
                    json[key] = json!(day);
                }
            }
            for (key, is) in [
                ("earlier", fact.when == facts::When::Before),
                ("coming", fact.when == facts::When::Coming),
                ("unsure", !fact.sure),
            ] {
                if is {
                    json[key] = json!(true);
                }
            }
            if let Some(doubt) = fact.doubt {
                json["maybe_outdated"] = json!({ "since": doubt.since, "because": doubt.because });
            }
            (json, fact.when == facts::When::Before)
        })
        .collect())
}
