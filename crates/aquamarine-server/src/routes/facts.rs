//! Facts from the members' notes: the job that reads notes by rules
//! (`aquamarine_core::facts`), and what `about` gives of a record. No model is
//! asked, and none of these facts is sure. `/facts` lists them in the app, and
//! takes a member's answer that one isn't right.
//!
//! A note is read as a whole once it was left alone for a while, and what was
//! kept of it is replaced. `pages.facts_edited_at` is the `edited_at` of the
//! text that was read, so facts of any other text are answered to nobody,
//! whichever server saved it. The rules run without a lock, on a thread that no
//! request waits for. Then the job locks `accounts` and the note, and saves what
//! was found if the note is still the same.
use std::collections::HashSet;
use std::collections::hash_map::{Entry, HashMap};
use std::sync::Arc;

use aquamarine_core::facts::{Dated, Fact, Reader, Subject, key_of, outdated_by, words_of};
use aquamarine_core::identity::Merges;
use aquamarine_core::people::Person;
use aquamarine_core::{identity as names, memory};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::about::{self, Noted};
use super::ai::line_changes::{self, Note, Version};
use super::ai::member_questions::{NO_AGENTS_MEMORY, OWN, secret_lines, sensitive};
use super::ai::workspace::study_agents::near;
use super::extension_records::{self, Opened, Records};
use super::extensions;
use super::identity::{self, PROJECT_SHOWN};
use super::pages::text::is_day;
use super::pages::versions::WROTE;
use super::tasks::Ws;
use super::web_read::marked_untrusted;
use crate::auth::{Controller, Ctx, Rule, hex};
use crate::changes::{self, BY_OTHERS};
use crate::params::Params;
use crate::queue::Failure;
use crate::{ApiError, AppState, encryption, preferences, time};

/// Minutes that a note is left alone before it is read.
const SETTLED_MINUTES: i64 = 2;
/// A note that wasn't edited for longer is not read.
const BACK_DAYS: i64 = 90;
/// The notes that one job reads.
const NOTES: usize = 200;
/// A note over this many bytes is not read. One of this size that has something
/// to look at in each line takes about a second in a workspace of 200 people.
const NOTE_BYTES: usize = 100_000;
/// The most facts of one note, and those looked at for one answer.
const A_NOTE: usize = 20;
const AN_ANSWER: i64 = 200;

const PEOPLE: &str = "people";
/// The answer that a fact isn't right.
const HIDDEN: &str = "hidden";

pub struct FactsController;

/// Only the app itself ([`own`]). Others have `about`.
impl Controller for FactsController {
    const PATH: &'static str = "facts";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/facts", get(index))
        .route("/facts/answers/{key}", put(hide).delete(show_again))
}

/// Refuses every session but the app's own, and a request that the app makes
/// for an extension's code.
fn own(ctx: &Ctx<FactsController>) -> Result<(), ApiError> {
    if ctx.session.app() && changes::current_made_for().is_none() {
        return Ok(());
    }
    Err(ApiError::forbidden(
        "only the app itself can list or answer facts",
    ))
}

async fn noted(
    conn: &mut PgConnection,
    ctx: &Ctx<FactsController>,
    reference: &str,
) -> Result<Noted, ApiError> {
    let allows = |scope: &str| ctx.session.allows(scope);
    let reader = about::Reader {
        user: ctx.user.id,
        preferences: &ctx.account.preferences,
        allows: &allows,
    };
    about::noted(conn, &Ws::of(ctx), &reader, reference).await
}

/// `GET /facts?ref=`: what the notes say about a record or `me`, each fact once,
/// without those that only repeat what is typed on the same page. A record that
/// isn't there has none.
async fn index(
    ctx: Ctx<FactsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    own(&ctx)?;
    let reference = params.text("ref");
    let _turn = about::turn().await;
    let mut conn = state.pool.acquire().await?;
    let Noted { own, stated, .. } = noted(&mut conn, &ctx, &reference).await?;
    let mut typed: Vec<(String, String)> = own
        .iter()
        .map(|own| (own.relation.to_string(), key_of(&own.value)))
        .collect();
    if reference == about::ME && !stated.is_empty() {
        let text: Option<String> =
            sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1")
                .bind(ctx.user.id)
                .fetch_one(&mut *conn)
                .await?;
        let text = text.unwrap_or_default();
        let (lines, merges) = (memory::said(&text), Merges::default());
        let reader = Reader::new(&[], &[], &merges);
        let today = time::today(Ws::of(&ctx).zone);
        let facts = (0..lines.len()).flat_map(|at| reader.read("", &lines, at, today, None));
        typed.extend(facts.map(|fact| (fact.relation.to_string(), fact.key)));
    }
    let repeats = |fact: &Stated| {
        !fact.earlier
            && typed.iter().any(|(relation, value)| {
                *relation == fact.relation
                    && (*value == fact.value_key
                        // The year of a birthday is typed and not said.
                        || relation == "birthday" && value.ends_with(&fact.value_key))
            })
    };
    let mut seen = HashSet::new();
    let shown = stated
        .into_iter()
        .filter(|fact| !repeats(fact) && seen.insert((fact.key.clone(), fact.earlier)));
    let facts: Vec<Value> = shown
        .map(|mut fact| {
            fact.json["key"] = json!(fact.key);
            fact.json
        })
        .collect();
    Ok(Json(json!({ "facts": facts })))
}

/// `PUT /facts/answers/:key` with `ref`, the record it was shown for: the fact
/// isn't right. Every member may say so of a record they can change, and it is
/// hidden for all. One that no note states any more needs no answer.
async fn hide(
    ctx: Ctx<FactsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    own(&ctx)?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    // Two answers wait for each other, and for a change to the encryption.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let noted = noted(&mut tx, &ctx, &params.text("ref")).await?;
    // Also of a note that was edited and not read again yet.
    let rows: Vec<(String, String, String, Uuid)> = sqlx::query_as(
        "SELECT f.subject, f.relation, f.value_key, f.page_id \
         FROM facts f JOIN pages p ON p.id = f.page_id \
         WHERE f.account_id = $1 AND f.subject = ANY($2) \
         ORDER BY f.said_on DESC, p.edited_at DESC, f.place DESC, f.id",
    )
    .bind(account)
    .bind(&noted.subjects)
    .fetch_all(&mut *tx)
    .await?;
    let found = rows
        .into_iter()
        .find_map(|(subject, relation, value, page)| {
            let keys = fact_keys(account, &noted.subjects, &relation, &value, &noted.merges);
            let person = [&subject, &value]
                .iter()
                .any(|of| of.starts_with("people/"));
            keys.contains(&key).then_some((keys, page, person))
        });
    if let Some((keys, page, person)) = found {
        sqlx::query(
            "INSERT INTO fact_answers (account_id, fact_key, answer, page_id, of_person, answered_at) \
             SELECT $1, key, $3, p.id, $5, $6 \
             FROM (SELECT id FROM pages WHERE id = $4 FOR KEY SHARE) p, unnest($2::text[]) key \
             ON CONFLICT DO NOTHING",
        )
        .bind(account)
        .bind(keys)
        .bind(HIDDEN)
        .bind(page)
        .bind(person)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /facts/answers/:key`: Undo of [`hide`], whatever became of the note
/// or of a merge since.
async fn show_again(
    ctx: Ctx<FactsController>,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<StatusCode, ApiError> {
    own(&ctx)?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE")
        .bind(ctx.account.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "DELETE FROM fact_answers a USING fact_answers one \
         WHERE one.account_id = $1 AND one.fact_key = $2 AND a.account_id = $1 \
         AND a.page_id = one.page_id AND a.answered_at = one.answered_at",
    )
    .bind(ctx.account.id)
    .bind(key)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Forgets what all notes of the workspace state, with the answers, as they are
/// end-to-end encrypted.
pub(crate) async fn forget(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    for sql in [
        "DELETE FROM facts WHERE account_id = $1",
        "DELETE FROM fact_answers WHERE account_id = $1",
    ] {
        sqlx::query(sql).bind(account).execute(&mut *conn).await?;
    }
    Ok(())
}

/// The same for the facts about people or that name one, once `collection` is
/// that of the people.
pub(crate) async fn forget_collection(
    conn: &mut PgConnection,
    account: Uuid,
    extension: &str,
    collection: &str,
) -> Result<(), sqlx::Error> {
    if (extension, collection) != (PEOPLE, PEOPLE) {
        return Ok(());
    }
    for sql in [
        "DELETE FROM facts WHERE account_id = $1 \
         AND (subject LIKE 'people/%' OR value_key LIKE 'people/%')",
        "DELETE FROM fact_answers WHERE account_id = $1 AND of_person",
    ] {
        sqlx::query(sql).bind(account).execute(&mut *conn).await?;
    }
    Ok(())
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

impl Named {
    /// The words that can say whom or what a line is about, as [`words_of`] has
    /// them.
    fn words(&self) -> HashSet<String> {
        let known = self.people.iter().chain(&self.projects);
        let names = known.flat_map(|one| one.names.iter().chain(&one.other_names));
        names
            .map(|name| words_of(name))
            .chain(["he she they it his her their its s".to_string()])
            .flat_map(|name| name.split(' ').map(str::to_string).collect::<Vec<_>>())
            .collect()
    }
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

/// `FactsJob`, each minute.
pub(crate) async fn read_due(pool: &PgPool) -> Result<(), Failure> {
    forget_unreadable(pool).await?;
    let mut known = HashMap::new();
    for _ in 0..NOTES {
        let Some(note) = take(pool).await? else {
            break;
        };
        read_taken(pool, note, &mut known).await?;
    }
    Ok(())
}

/// Deletes the facts of notes that were archived, encrypted, or made a template
/// or a draft since they were read. They are read again once they can be. The
/// answers go only where the note was encrypted, by a server without them.
async fn forget_unreadable(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query(
        "WITH gone AS ( \
           UPDATE pages SET facts_edited_at = NULL WHERE id IN (SELECT id FROM pages \
             WHERE facts_edited_at IS NOT NULL \
             AND (archived_at IS NOT NULL OR ciphertext IS NOT NULL OR template OR draft) \
             FOR UPDATE SKIP LOCKED) \
           RETURNING id, ciphertext), \
         answers AS (DELETE FROM fact_answers a USING gone \
           WHERE a.page_id = gone.id AND gone.ciphertext IS NOT NULL) \
         DELETE FROM facts USING gone WHERE page_id = gone.id",
    )
    .execute(pool)
    .await?;
    Ok(())
}

/// Takes the last edited of the notes that are due, one that failed after all
/// that didn't. It is put off first, for 2 minutes and then twice as long
/// each time, up to a day and a half. So whatever goes wrong with it, a panic or
/// the job's time limit too, the others are read before it is tried again.
async fn take(pool: &PgPool) -> Result<Option<(Uuid, Uuid)>, sqlx::Error> {
    let now = time::now();
    sqlx::query_as(&format!(
        "UPDATE pages SET facts_tries = facts_tries + 1, \
           facts_retry_at = $1 + interval '1 minute' * power(2, least(facts_tries + 1, 11)) \
         WHERE id = (SELECT p.id FROM pages p \
           WHERE p.facts_edited_at IS DISTINCT FROM p.edited_at AND {READABLE} \
           AND p.edited_at BETWEEN $2 AND $3 \
           AND (p.facts_retry_at IS NULL OR p.facts_retry_at <= $1) \
           ORDER BY p.facts_tries, p.edited_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED) \
         RETURNING account_id, id"
    ))
    .bind(now)
    .bind(now - TimeDelta::days(BACK_DAYS))
    .bind(now - TimeDelta::minutes(SETTLED_MINUTES))
    .fetch_optional(pool)
    .await
}

/// Reads a note that was taken, in a transaction of its own. `known` has the
/// names of the workspaces so far, none for one whose names can't be read.
async fn read_taken(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    known: &mut HashMap<Uuid, Option<Arc<Named>>>,
) -> Result<(), sqlx::Error> {
    if let Entry::Vacant(unknown) = known.entry(account) {
        let mut conn = pool.acquire().await?;
        let found = named(&mut conn, account).await;
        if let Err(error) = &found {
            tracing::error!(%account, ?error, "the names of a workspace could not be read");
        }
        unknown.insert(found.ok().map(Arc::new));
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
struct Line {
    subject: String,
    said_on: NaiveDate,
    place: usize,
    quote: String,
    fact: Fact,
}

async fn read_page(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    named: &Arc<Named>,
) -> Result<(), ApiError> {
    let mut conn = pool.acquire().await?;
    let note: Option<Unread> = sqlx::query_as(&format!(
        "SELECT p.title, p.body, p.edited_at, a.preferences, \
           octet_length(p.body) > {NOTE_BYTES} OR lower(btrim(p.title)) = 'memory' \
             OR NOT {} AS skipped \
         FROM pages p JOIN accounts a ON a.id = p.account_id WHERE p.id = $1 AND {READABLE}",
        NO_AGENTS_MEMORY.replace("x.", "p.")
    ))
    .bind(page)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(note) = note else {
        return Ok(());
    };
    let edited_at = note.edited_at;
    let mut stated = Vec::new();
    if !note.skipped && !marked_untrusted(&note.body) && !sensitive(&note.title) {
        let reading = reading(&mut conn, (account, page), note, named.clone()).await?;
        stated = tokio::task::spawn_blocking(move || reading.stated())
            .await
            .map_err(|_| ApiError::internal())?;
    }
    drop(conn);
    save(pool, (account, page), edited_at, stated).await?;
    Ok(())
}

/// A note with all that the rules need.
struct Reading {
    title: String,
    note: Note,
    versions: Vec<Version>,
    /// When anything but a member in the app wrote in it.
    others: Vec<NaiveDateTime>,
    /// The lines that stated something when the note was last read, with their
    /// days.
    before: Vec<(String, NaiveDate)>,
    /// The member that "I" is, where nobody else can have written it.
    writer: Option<String>,
    zone: Tz,
    named: Arc<Named>,
}

async fn reading(
    conn: &mut PgConnection,
    (account, page): (Uuid, Uuid),
    note: Unread,
    named: Arc<Named>,
) -> Result<Reading, sqlx::Error> {
    let members: Vec<(Uuid, Value, bool)> = sqlx::query_as(
        "SELECT m.user_id, m.preferences, a.had_second_member \
         FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE a.id = $1 LIMIT 2",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    // The log forgets a change after 90 days.
    let others: Vec<(NaiveDateTime, bool)> = sqlx::query_as(&format!(
        "SELECT c.created_at, {WROTE} FROM changes c \
         WHERE c.account_id = $1 AND c.record_id = $2 AND {BY_OTHERS}"
    ))
    .bind(account)
    .bind(page)
    .fetch_all(&mut *conn)
    .await?;
    let (mut writer, mut preferences) = (None, note.preferences);
    if let [(user, member, shared)] = &members[..] {
        preferences = preferences::merge(&preferences, member);
        let own: bool = sqlx::query_scalar(&format!("SELECT {OWN} FROM pages x WHERE x.id = $3"))
            .bind(account)
            .bind(user)
            .bind(page)
            .fetch_one(&mut *conn)
            .await?;
        writer = (own && !shared && others.is_empty()).then(|| of_member(*user));
    }
    let before = sqlx::query_as("SELECT quote, said_on FROM facts WHERE page_id = $1")
        .bind(page)
        .fetch_all(&mut *conn)
        .await?;
    Ok(Reading {
        title: note.title,
        note: Note {
            id: page,
            body: note.body,
            edited_at: note.edited_at,
        },
        versions: line_changes::versions(conn, page).await?,
        others: others
            .into_iter()
            .filter_map(|(at, wrote)| wrote.then_some(at))
            .collect(),
        before,
        writer,
        zone: time::zone_of(&preferences),
        named,
    })
}

/// The words of each line that the note had, and whether the line can state
/// something, by the first of its texts that has them so: its place, the oldest
/// kept first, and whether anything but a member wrote between the text before
/// and that one. A question or a quote of words that stated something before is
/// left out.
fn first_written(
    note: &Note,
    versions: &[Version],
    others: &[NaiveDateTime],
) -> HashMap<(String, bool), (usize, bool)> {
    let (mut first, mut seen, mut from) = (HashMap::new(), HashSet::new(), None);
    let kept = versions.iter().rev();
    let texts = kept.map(|version| (version.body.as_str(), Some(version.created_at)));
    for (place, (body, to)) in texts.chain([(note.body.as_str(), None)]).enumerate() {
        let within = |at: &NaiveDateTime| {
            from.is_none_or(|from| *at >= from) && to.is_none_or(|to| *at < to)
        };
        let by_others = others.iter().any(within);
        for line in body.lines().filter(|line| seen.insert(*line)) {
            let mut key = (words_of(line), true);
            if !Reader::may_state(line) {
                if first.contains_key(&key) {
                    continue;
                }
                key.1 = false;
            }
            first.entry(key).or_insert((place, by_others));
        }
        from = to;
    }
    first
}

/// Whether the line with the words `one` can be the older line with the words
/// `other` after a member changed it: they share more than two thirds of their
/// words, or all words of one are in the other in the same order. Whom a line
/// starts with, by the words of `names`, doesn't count for the order. A word can
/// have a slip.
fn nearly(one: &str, other: &str, names: &HashSet<String>) -> bool {
    let (one, mut other): (Vec<_>, Vec<_>) = (one.split(' ').collect(), other.split(' ').collect());
    let within = |one: &[&str], other: &[&str]| {
        let named = one.iter().take_while(|word| names.contains(**word)).count();
        // Two words, such as "is done", are in many lines.
        let from = if one.len() >= named + 3 { named } else { 0 };
        let mut left = other.iter();
        one[from..]
            .iter()
            .all(|word| left.any(|other| near(word, other)))
    };
    if within(&one, &other) || within(&other, &one) {
        return true;
    }
    let (short, long) = (one.len().min(other.len()), one.len().max(other.len()));
    if 3 * short <= 2 * long {
        return false;
    }
    let mut shared = 0;
    for word in one {
        if let Some(at) = other.iter().position(|other| near(word, other)) {
            other.swap_remove(at);
            shared += 1;
        }
    }
    3 * shared > 2 * long
}

impl Reading {
    /// What the lines of the note state.
    fn stated(self) -> Vec<Line> {
        let lines = memory::said(&self.note.body);
        let mut said: HashMap<String, NaiveDate> = HashMap::new();
        for (quote, on) in self.before {
            let said = said.entry(quote).or_insert(on);
            *said = on.min(*said);
        }
        let since = line_changes::since(&self.note, &self.versions);
        let first = first_written(&self.note, &self.versions, &self.others);
        // No statement has fewer words, and a name alone is in many lines.
        let theirs: Vec<_> = first
            .iter()
            .filter(|((words, _), (_, by_others))| *by_others && words.split(' ').count() > 2)
            .collect();
        let names = self.named.words();
        let secret = secret_lines(&self.note.body);
        let reader = Reader::new(&self.named.people, &self.named.projects, &self.named.merges);
        let day = is_day(&self.title)
            .then(|| self.title.parse().ok())
            .flatten();
        let mut stated = Vec::new();
        for (at, line) in lines.iter().enumerate() {
            let mut around = line.path.iter().chain(&line.under).chain([&line.text]);
            if secret.get(line.at).copied().unwrap_or(true) || around.any(|text| sensitive(text)) {
                continue;
            }
            let quote = line.said.trim();
            // The kept versions of a note go, and what was found in it stays.
            let written = since.get(line.text).copied().unwrap_or(self.note.edited_at);
            let written = time::date_in(written, self.zone);
            let said_on = said.get(quote).map_or(written, |on| written.min(*on));
            let facts = reader.read(&self.title, &lines, at, said_on, day);
            if facts.is_empty() {
                continue;
            }
            let key = (words_of(line.text), true);
            let Some((place, false)) = first.get(&key) else {
                continue;
            };
            let changed = |((other, _), (at, _)): &(&(String, bool), &(usize, bool))| {
                at < place && nearly(&key.0, other, &names)
            };
            if theirs.iter().any(changed) {
                continue;
            }
            for fact in facts {
                let subject = match &fact.subject {
                    Subject::Record(reference) => Some(reference.clone()),
                    Subject::Writer => self.writer.clone(),
                };
                stated.extend(subject.map(|subject| Line {
                    subject,
                    said_on,
                    place: line.at,
                    quote: quote.to_string(),
                    fact,
                }));
            }
            if stated.len() >= A_NOTE {
                break;
            }
        }
        stated.truncate(A_NOTE);
        stated
    }
}

/// Replaces the facts of a note with those that its text of `edited_at`
/// states, unless it was changed since. Then it is read again.
async fn save(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    edited_at: NaiveDateTime,
    mut stated: Vec<Line>,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    // Encrypting a collection and adding or removing a member lock this row
    // first.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let same: Option<(bool, bool)> = sqlx::query_as(&format!(
        "SELECT a.had_second_member, EXISTS (SELECT 1 FROM extension_installs i \
           WHERE i.account_id = a.id AND i.extension_id = $3 AND i.encrypted_collections ? $3) \
         FROM pages p JOIN accounts a ON a.id = p.account_id \
         WHERE p.id = $1 AND p.edited_at = $2 AND {READABLE} FOR UPDATE OF p"
    ))
    .bind(page)
    .bind(edited_at)
    .bind(PEOPLE)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((shared, sealed)) = same else {
        // An edit made while the note was read isn't a failed try.
        sqlx::query(
            "UPDATE pages SET facts_tries = 0, facts_retry_at = NULL \
             WHERE id = $1 AND edited_at <> $2",
        )
        .bind(page)
        .bind(edited_at)
        .execute(&mut *tx)
        .await?;
        return tx.commit().await;
    };
    stated.retain(|one| {
        let person = [&one.subject, &one.fact.key]
            .into_iter()
            .any(|reference| reference.starts_with("people/"));
        !(shared && one.subject.starts_with("user/") || sealed && person)
    });
    sqlx::query("DELETE FROM facts WHERE page_id = $1")
        .bind(page)
        .execute(&mut *tx)
        .await?;
    for one in stated {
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
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "UPDATE pages SET facts_edited_at = edited_at, facts_tries = 0, facts_retry_at = NULL \
         WHERE id = $1",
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
    quote: String,
    page_id: Uuid,
    title: String,
}

impl Row {
    fn dated(&self) -> Dated<'_> {
        Dated {
            relation: &self.relation,
            key: &self.value_key,
            value: &self.value,
            starts_on: self.starts_on,
            said_on: self.said_on,
            ends: self.ends_on.is_some(),
            quote: &self.quote,
        }
    }
}

/// A fact from a note, for an answer.
pub(crate) struct Stated {
    /// [`fact_key`].
    key: String,
    relation: String,
    value_key: String,
    pub(crate) json: Value,
    /// It held before.
    pub(crate) earlier: bool,
}

/// What stands for a fact in `fact_answers`: whom it is about and what it says.
/// Its dates aren't in it, so a line that gets one stays the same fact.
fn fact_key(account: Uuid, subject: &str, relation: &str, value_key: &str) -> String {
    let said = format!("{account}\n{subject}\n{relation}\n{value_key}");
    hex(&Sha256::digest(said.as_bytes()))
}

/// The keys of a fact under each reference that stands for its subject, and
/// for the record that its value names. The first is that of the kept ones.
fn fact_keys(
    account: Uuid,
    subjects: &[String],
    relation: &str,
    value_key: &str,
    merges: &Merges,
) -> Vec<String> {
    let values = merges.links(value_key);
    let each = subjects.iter().flat_map(|subject| {
        let key = |value: &String| fact_key(account, subject, relation, value);
        values.iter().map(key)
    });
    each.collect()
}

/// What the notes say about `subjects`, the references that stand for one
/// record, the newest line first. Lines that disagree are all given, and what a
/// member said isn't right is not. What a member wrote about themselves is given
/// only in a workspace that never had a second member.
pub(crate) async fn of(
    conn: &mut PgConnection,
    account: Uuid,
    subjects: &[String],
    merges: &Merges,
    today: NaiveDate,
) -> Result<Vec<Stated>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT f.relation, f.value, f.value_key, f.starts_on, f.ends_on, f.said_on, \
           f.quote, f.page_id, p.title \
         FROM facts f JOIN pages p ON p.id = f.page_id \
         WHERE f.account_id = $1 AND f.subject = ANY($2) AND {READABLE} \
         AND p.facts_edited_at = p.edited_at \
         AND (f.subject NOT LIKE 'user/%' \
           OR NOT (SELECT had_second_member FROM accounts WHERE id = $1)) \
         ORDER BY f.said_on DESC, p.edited_at DESC, f.place DESC, f.id LIMIT {AN_ANSWER}"
    ))
    .bind(account)
    .bind(subjects)
    .fetch_all(&mut *conn)
    .await?;
    let keys = |row: &Row| fact_keys(account, subjects, &row.relation, &row.value_key, merges);
    let keys: Vec<Vec<String>> = rows.iter().map(keys).collect();
    let hidden: Vec<String> = sqlx::query_scalar(
        "SELECT fact_key FROM fact_answers \
         WHERE account_id = $1 AND answer = $2 AND fact_key = ANY($3)",
    )
    .bind(account)
    .bind(HIDDEN)
    .bind(keys.concat())
    .fetch_all(conn)
    .await?;
    let hidden: HashSet<String> = hidden.into_iter().collect();
    let shown = rows.into_iter().zip(keys);
    let shown: Vec<(Row, Vec<String>)> = shown
        .filter(|(_, keys)| !keys.iter().any(|key| hidden.contains(key)))
        .collect();
    let dated: Vec<Dated> = shown.iter().map(|(row, _)| row.dated()).collect();
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for (at, (row, keys)) in shown.iter().enumerate() {
        let key = keys.first().cloned().unwrap_or_default();
        // Of lines that say the same, the newest.
        if !seen.insert((key.clone(), row.starts_on, row.ends_on)) {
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
        // For the assistant: the app doesn't show it.
        if !earlier && let Some(by) = outdated_by(&dated, at, |_| false) {
            json["maybe_outdated"] =
                json!({ "since": dated[by].since(), "because": dated[by].words() });
        }
        found.push(Stated {
            key,
            relation: row.relation.clone(),
            value_key: row.value_key.clone(),
            json,
            earlier,
        });
    }
    Ok(found)
}
