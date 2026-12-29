//! Facts from the members' notes: the job that reads notes by rules
//! (`aquamarine_core::facts`), and what `about` gives of a record. No model is
//! asked, and none of these facts is sure.
//!
//! A note is read as a whole once it was left alone for a while, and what was
//! kept of it is replaced. `pages.facts_edited_at` is the `edited_at` of the
//! text that was read, so facts of any other text are answered to nobody,
//! whichever server saved it. The job locks `accounts`, then the note, then the
//! records that a fact is about, and writes `facts` last.
use std::collections::HashSet;
use std::collections::hash_map::{Entry, HashMap};
use std::sync::Arc;

use aquamarine_core::facts::{Fact, Reader, Subject};
use aquamarine_core::identity::Merges;
use aquamarine_core::people::Person;
use aquamarine_core::{identity as names, memory};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::ai::line_changes::{self, Note};
use super::ai::member_questions::{NO_AGENTS_MEMORY, OWN, secret_lines, sensitive};
use super::extension_records::{self, Opened, Records};
use super::extensions;
use super::identity::{self, PROJECT_SHOWN};
use super::pages::text::is_day;
use super::web_read::marked_untrusted;
use crate::queue::Failure;
use crate::{ApiError, encryption, preferences, time};

/// Minutes that a note is left alone before it is read.
const SETTLED_MINUTES: i64 = 2;
/// A note that wasn't edited for longer is not read.
const BACK_DAYS: i64 = 90;
/// The notes that one job reads.
const NOTES: usize = 200;
/// The failed tries after which a note is read last, one in each job.
const SEVERAL: i16 = 3;
/// The most facts of one note, and those looked at for one answer.
const A_NOTE: usize = 20;
const AN_ANSWER: i64 = 200;

const PEOPLE: &str = "people";

/// Forgets what all notes of the workspace state, as they are end-to-end
/// encrypted.
pub(crate) async fn forget(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM facts WHERE account_id = $1")
        .bind(account)
        .execute(conn)
        .await?;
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

/// The notes `p` that the rules may read. `index_pages_with_unread_facts` has
/// the same words, so that no other note is looked at.
const READABLE: &str = "p.kind = 'page' AND p.ciphertext IS NULL AND p.archived_at IS NULL \
     AND NOT p.template AND NOT p.draft";

/// Whether anything but a member in the app wrote in the note `x`: a run, a
/// service, an extension, another app or a token with scopes. The log forgets
/// a change after 90 days.
const TOUCHED: &str = "EXISTS (SELECT 1 FROM changes c \
     WHERE c.account_id = x.account_id AND c.record_id = x.id \
     AND (c.origin IS NOT NULL OR c.client IS NOT NULL OR c.run_id IS NOT NULL \
       OR c.caller IS NOT NULL OR c.writer_scopes IS NOT NULL OR c.writer_identity_id IS NULL))";

/// `FactsJob`, each minute.
pub(crate) async fn read_due(pool: &PgPool) -> Result<(), Failure> {
    forget_unreadable(pool).await?;
    let mut known = HashMap::new();
    for _ in 0..NOTES {
        let Some(note) = take(pool, false).await? else {
            break;
        };
        read_taken(pool, note, &mut known).await?;
    }
    if let Some(note) = take(pool, true).await? {
        read_taken(pool, note, &mut known).await?;
    }
    Ok(())
}

/// Deletes the facts of notes that were archived, encrypted, or made a template
/// or a draft since they were read. They are read again once they can be.
async fn forget_unreadable(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "WITH gone AS ( \
           UPDATE pages SET facts_edited_at = NULL WHERE id IN (SELECT id FROM pages \
             WHERE facts_edited_at IS NOT NULL \
             AND (archived_at IS NOT NULL OR ciphertext IS NOT NULL OR template OR draft) \
             FOR UPDATE SKIP LOCKED) \
           RETURNING id) \
         DELETE FROM facts USING gone WHERE page_id = gone.id",
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Takes the last edited note that is due, of those that failed `several` times
/// or of the others. It is put off first, for 2 minutes and then twice as long
/// each time, up to a day and a half. So whatever goes wrong with it, a panic or
/// the job's time limit too, the others are read before it is tried again.
async fn take(pool: &PgPool, several: bool) -> Result<Option<(Uuid, Uuid)>, sqlx::Error> {
    let now = time::now();
    sqlx::query_as(&format!(
        "UPDATE pages SET facts_tries = facts_tries + 1, \
           facts_retry_at = $1 + interval '1 minute' * power(2, least(facts_tries + 1, 11)) \
         WHERE id = (SELECT p.id FROM pages p \
           WHERE p.facts_edited_at IS DISTINCT FROM p.edited_at AND {READABLE} \
           AND p.edited_at BETWEEN $2 AND $3 \
           AND (p.facts_retry_at IS NULL OR p.facts_retry_at <= $1) \
           AND (p.facts_tries >= {SEVERAL}) = $4 \
           ORDER BY p.edited_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED) \
         RETURNING account_id, id"
    ))
    .bind(now)
    .bind(now - TimeDelta::days(BACK_DAYS))
    .bind(now - TimeDelta::minutes(SETTLED_MINUTES))
    .bind(several)
    .fetch_optional(pool)
    .await
}

/// Reads a note that was taken, in a transaction of its own. `known` has the
/// names of the workspaces so far, none for one whose names can't be read.
async fn read_taken(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    known: &mut HashMap<Uuid, Option<Named>>,
) -> Result<(), sqlx::Error> {
    if let Entry::Vacant(unknown) = known.entry(account) {
        let mut conn = pool.acquire().await?;
        let found = named(&mut conn, account).await;
        if let Err(error) = &found {
            tracing::error!(%account, ?error, "the names of a workspace could not be read");
        }
        unknown.insert(found.ok());
    }
    if let Some(Some(named)) = known.get(&account)
        && let Err(error) = read_page(pool, (account, page), named).await
    {
        tracing::error!(%page, ?error, "the facts of a note could not be read");
    }
    Ok(())
}

#[derive(FromRow)]
struct Unread {
    title: String,
    body: String,
    edited_at: NaiveDateTime,
    skipped: bool,
    /// The preferences of the workspace.
    preferences: Value,
}

/// A fact and the line that states it.
struct Stated {
    subject: String,
    said_on: NaiveDate,
    place: usize,
    quote: String,
    fact: Fact,
}

async fn read_page(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    named: &Named,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    // Encrypting a collection and removing a member lock this row first.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let note: Option<Unread> = sqlx::query_as(&format!(
        "SELECT p.title, p.body, p.edited_at, a.preferences, \
           lower(btrim(p.title)) = 'memory' OR NOT {} OR {} AS skipped \
         FROM pages p JOIN accounts a ON a.id = p.account_id \
         WHERE p.id = $1 AND {READABLE} FOR UPDATE OF p",
        NO_AGENTS_MEMORY.replace("x.", "p."),
        TOUCHED.replace("x.", "p.")
    ))
    .bind(page)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(note) = note else {
        return Ok(());
    };
    let before: Vec<(String, NaiveDate)> =
        sqlx::query_as("DELETE FROM facts WHERE page_id = $1 RETURNING quote, said_on")
            .bind(page)
            .fetch_all(&mut *tx)
            .await?;
    if !note.skipped && !marked_untrusted(&note.body) && !sensitive(&note.title) {
        let stated = state(&mut tx, (account, page), &note, named, before).await?;
        save(&mut tx, (account, page), stated).await?;
    }
    sqlx::query(
        "UPDATE pages SET facts_edited_at = edited_at, facts_tries = 0, facts_retry_at = NULL \
         WHERE id = $1",
    )
    .bind(page)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// What the lines of `note` state. `before` has the lines that stated something
/// when it was last read, with their days.
async fn state(
    conn: &mut PgConnection,
    (account, page): (Uuid, Uuid),
    note: &Unread,
    named: &Named,
    before: Vec<(String, NaiveDate)>,
) -> Result<Vec<Stated>, sqlx::Error> {
    let lines = memory::said(&note.body);
    if !lines.iter().any(|line| Reader::may_state(line.text)) {
        return Ok(Vec::new());
    }
    let sealed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs WHERE account_id = $1 \
         AND extension_id = $2 AND encrypted_collections ? $2)",
    )
    .bind(account)
    .bind(PEOPLE)
    .fetch_one(&mut *conn)
    .await?;
    let people = if sealed { &[][..] } else { &named.people };
    // "I" is known only where nobody else can have written it.
    let members: Vec<(Uuid, Value)> = sqlx::query_as(
        "SELECT user_id, preferences FROM memberships WHERE account_id = $1 LIMIT 2",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let alone = match &members[..] {
        [one] => Some(one),
        _ => None,
    };
    let mut writer = None;
    if let Some((user, _)) = alone {
        let own: bool = sqlx::query_scalar(&format!("SELECT {OWN} FROM pages x WHERE x.id = $3"))
            .bind(account)
            .bind(user)
            .bind(page)
            .fetch_one(&mut *conn)
            .await?;
        writer = own.then(|| of_member(*user));
    }
    let zone = time::zone_of(&match alone {
        Some((_, member)) => preferences::merge(&note.preferences, member),
        None => note.preferences.clone(),
    });
    let mut said: HashMap<String, NaiveDate> = HashMap::new();
    for (quote, on) in before {
        let said = said.entry(quote).or_insert(on);
        *said = on.min(*said);
    }
    let text = Note {
        id: page,
        body: note.body.clone(),
        edited_at: note.edited_at,
    };
    let since = line_changes::since(conn, &text).await?;
    let secret = secret_lines(&note.body);
    let reader = Reader::new(people, &named.projects, &named.merges);
    let day = is_day(&note.title)
        .then(|| note.title.parse().ok())
        .flatten();
    let mut stated = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        let mut around = line.path.iter().chain(&line.under).chain([&line.text]);
        if secret.get(line.at).copied().unwrap_or(true) || around.any(|text| sensitive(text)) {
            continue;
        }
        let quote = line.said.trim();
        // The kept versions of a note go, and what was found in it stays.
        let written = since.get(line.text).copied().unwrap_or(note.edited_at);
        let written = time::date_in(written, zone);
        let said_on = said.get(quote).map_or(written, |on| written.min(*on));
        for fact in reader.read(&note.title, &lines, at, said_on, day) {
            let subject = match &fact.subject {
                Subject::Record(reference) => Some(reference.clone()),
                Subject::Writer => writer.clone(),
            };
            stated.extend(subject.map(|subject| Stated {
                subject,
                said_on,
                place: line.at,
                quote: quote.to_string(),
                fact,
            }));
        }
    }
    stated.truncate(A_NOTE);
    Ok(stated)
}

/// Saves the facts whose records are still there.
async fn save(
    conn: &mut PgConnection,
    (account, page): (Uuid, Uuid),
    stated: Vec<Stated>,
) -> Result<(), sqlx::Error> {
    let id_of = |reference: &str| -> Option<Uuid> {
        let (_, id) = reference.split_once('/')?;
        id.strip_prefix("project-").unwrap_or(id).parse().ok()
    };
    let ids: Vec<Uuid> = stated
        .iter()
        .filter_map(|one| id_of(&one.subject))
        .collect();
    let mut there: HashSet<Uuid> = HashSet::new();
    for sql in [
        "SELECT id FROM extension_records WHERE account_id = $1 AND id = ANY($2) \
         ORDER BY id FOR KEY SHARE",
        "SELECT id FROM projects WHERE account_id = $1 AND id = ANY($2) ORDER BY id FOR KEY SHARE",
        "SELECT user_id FROM memberships WHERE account_id = $1 AND user_id = ANY($2)",
    ] {
        let found: Vec<Uuid> = sqlx::query_scalar(sql)
            .bind(account)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await?;
        there.extend(found);
    }
    for one in stated {
        if !id_of(&one.subject).is_some_and(|id| there.contains(&id)) {
            continue;
        }
        sqlx::query(
            "INSERT INTO facts (account_id, subject, relation, value, value_key, starts_on, \
               ends_on, said_on, page_id, place, quote) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
        )
        .bind(account)
        .bind(one.subject)
        .bind(one.fact.relation)
        .bind(one.fact.value)
        .bind(one.fact.key)
        .bind(one.fact.starts_on)
        .bind(one.fact.ends_on)
        .bind(one.said_on)
        .bind(page)
        .bind(i32::try_from(one.place).unwrap_or(i32::MAX))
        .bind(one.quote)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[derive(FromRow)]
struct Row {
    relation: String,
    value: String,
    value_key: String,
    starts_on: Option<NaiveDate>,
    ends_on: Option<NaiveDate>,
    said_on: NaiveDate,
    quote: String,
    page_id: Uuid,
    title: String,
}

/// What the notes say about `subjects`, the references that stand for one
/// record, the newest line first: each fact as an answer has it, and whether it
/// held before. Lines that disagree are all given. What a member wrote about
/// themselves is given only while they are alone in the workspace.
pub(crate) async fn of(
    conn: &mut PgConnection,
    account: Uuid,
    subjects: &[String],
    merges: &Merges,
    today: NaiveDate,
) -> Result<Vec<(Value, bool)>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT f.relation, f.value, f.value_key, f.starts_on, f.ends_on, f.said_on, \
           f.quote, f.page_id, p.title \
         FROM facts f JOIN pages p ON p.id = f.page_id \
         WHERE f.account_id = $1 AND f.subject = ANY($2) AND {READABLE} \
         AND p.facts_edited_at = p.edited_at \
         AND (f.subject NOT LIKE 'user/%' \
           OR (SELECT count(*) FROM memberships WHERE account_id = $1) = 1) \
         ORDER BY f.said_on DESC, p.edited_at DESC, f.place DESC, f.id LIMIT {AN_ANSWER}"
    ))
    .bind(account)
    .bind(subjects)
    .fetch_all(conn)
    .await?;
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for row in rows {
        let key = merges.link(&row.value_key).into_owned();
        // Of lines that say the same, the newest.
        if !seen.insert((row.relation.clone(), key, row.starts_on, row.ends_on)) {
            continue;
        }
        let mut json = json!({
            "relation": row.relation,
            "value": row.value,
            "unsure": true,
            "said_on": row.said_on,
            "quote": row.quote,
            "source": { "kind": "note", "id": row.page_id, "title": row.title },
        });
        for (key, day) in [("from", row.starts_on), ("to", row.ends_on)] {
            if let Some(day) = day {
                json[key] = json!(day);
            }
        }
        let earlier = row.ends_on.is_some_and(|end| end < today);
        let coming = row.starts_on.is_some_and(|start| start > today);
        for (key, is) in [("earlier", earlier), ("coming", coming)] {
            if is {
                json[key] = json!(true);
            }
        }
        found.push((json, earlier));
    }
    Ok(found)
}
