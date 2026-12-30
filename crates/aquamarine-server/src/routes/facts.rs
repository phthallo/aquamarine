//! Facts from the members' notes: the job that reads notes by rules
//! (`aquamarine_core::facts`), and what `about` gives of a record. No model is
//! asked here, and none of these facts is sure. `/facts` lists them in the app,
//! and takes a member's answer that one isn't right. `ai/fact_look.rs` asks a
//! model about lines that the rules read nothing from, for members who turned
//! that on, and `ai/fact_doubts.rs` asks about a fact that a newer one may have
//! made untrue.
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

use aquamarine_core::facts::{Dated, Fact, Reader, Subject, Told, key_of, outdated_by, words_of};
use aquamarine_core::identity::Merges;
use aquamarine_core::people::Person;
use aquamarine_core::{identity as names, memory};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::about::{self, Noted};
use super::ai::line_changes::{self, Note, Version};
use super::ai::member_questions::{NO_AGENTS_MEMORY, OWN, secret_lines, sensitive};
use super::ai::workspace::study_agents::near;
use super::ai::{corrections, fact_doubts, fact_look, fact_tidy};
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
/// "Still true?" was asked, and the answers "Keep" and "Not any more".
pub(crate) const ASKED: &str = "asked";
pub(crate) const KEPT: &str = "kept";
pub(crate) const ENDED: &str = "ended";
/// It says the same as the fact `into_key`, and is shown as one with it.
const SAME: &str = "same";
/// What the model said of a fact and a newer one, in `fact_pairs`.
pub(crate) const FINE: &str = "fine";
/// The same of two facts found in one call that can't both be true.
pub(crate) const CLASH: &str = "clash";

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
        .route("/facts/estimate", get(estimate))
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
    about::noted(conn, &Ws::of(ctx), &reader, reference, false).await
}

/// `GET /facts?ref=`: what [`listed`] has of a record or `me`, each fact once.
async fn index(
    ctx: Ctx<FactsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    own(&ctx)?;
    let reference = params.text("ref");
    let _turn = about::turn().await;
    let mut conn = state.pool.acquire().await?;
    let noted = noted(&mut conn, &ctx, &reference).await?;
    let zone = Ws::of(&ctx).zone;
    let listed = listed(&mut conn, noted, &reference, ctx.user.id, zone).await?;
    let mut seen = HashSet::new();
    let shown = listed
        .into_iter()
        .filter(|fact| seen.insert((fact.keys[0].clone(), fact.earlier)));
    let facts: Vec<Value> = shown
        .map(|mut fact| {
            fact.json["key"] = json!(fact.keys[0]);
            fact.json
        })
        .collect();
    Ok(Json(json!({ "facts": facts })))
}

/// `GET /facts/estimate`: about how many requests "Find facts in my notes", or
/// with `of=fact_tidy` "Tidy up facts", makes in its first month, and null where
/// it can't work. No model is asked.
async fn estimate(
    ctx: Ctx<FactsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    own(&ctx)?;
    let _turn = about::turn().await;
    let mut conn = state.pool.acquire().await?;
    let (account, user) = (ctx.account.id, ctx.user.id);
    let requests = match params.text("of").as_str() {
        "fact_tidy" => fact_tidy::estimate(&mut conn, account, user).await?,
        _ => fact_look::estimate(&mut conn, account, user).await?,
    };
    Ok(Json(json!({ "requests": requests })))
}

/// What the notes say about `reference`, a record or `me`, without what only
/// repeats what is typed on the same page. A record that isn't there has none.
pub(crate) async fn listed(
    conn: &mut PgConnection,
    noted: Noted,
    reference: &str,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<Stated>, sqlx::Error> {
    let Noted {
        own, mut stated, ..
    } = noted;
    let mut typed: Vec<(String, String)> = own
        .iter()
        .map(|own| (own.relation.to_string(), key_of(&own.value)))
        .collect();
    if reference == about::ME && !stated.is_empty() {
        let text: Option<String> =
            sqlx::query_scalar("SELECT ai_about_me FROM users WHERE id = $1")
                .bind(user)
                .fetch_one(conn)
                .await?;
        let text = text.unwrap_or_default();
        let (lines, merges) = (memory::said(&text), Merges::default());
        let reader = Reader::new(&[], &[], &merges);
        let today = time::today(zone);
        let facts = (0..lines.len()).flat_map(|at| reader.read("", &lines, at, today, None));
        typed.extend(facts.map(|fact| (fact.relation.to_string(), fact.key)));
    }
    stated.retain(|fact| {
        fact.earlier
            || !typed.iter().any(|(relation, value)| {
                *relation == fact.relation
                    && (*value == fact.value_key
                        // The year of a birthday is typed and not said.
                        || relation == "birthday" && value.ends_with(&fact.value_key))
            })
    });
    Ok(stated)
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
    let rows: Vec<(String, String, String, Uuid, String)> = sqlx::query_as(
        "SELECT f.subject, f.relation, f.value_key, f.page_id, f.value \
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
        .find_map(|(subject, relation, value, page, said)| {
            let keys = fact_keys(account, &noted.subjects, &relation, &value, &noted.merges);
            let person = [&subject, &value]
                .iter()
                .any(|of| of.starts_with("people/"));
            let kept = noted.merges.link(&subject).into_owned();
            let said = (kept, relation, said);
            keys.contains(&key).then_some((keys, page, person, said))
        });
    if let Some((keys, page, person, (subject, relation, said))) = found {
        let refused = (
            subject.as_str(),
            noted.title.as_str(),
            relation.as_str(),
            said.as_str(),
        );
        corrections::fact_hidden(&mut tx, (account, ctx.user.id), &key, refused).await?;
        sqlx::query(
            "INSERT INTO fact_answers AS a \
               (account_id, fact_key, answer, page_id, of_person, answered_at) \
             SELECT $1, key, $3, p.id, $5, $6 \
             FROM (SELECT id FROM pages WHERE id = $4 FOR KEY SHARE) p, unnest($2::text[]) key \
             ORDER BY key \
             ON CONFLICT (account_id, fact_key) DO UPDATE SET answer = EXCLUDED.answer, \
               page_id = EXCLUDED.page_id, answered_at = EXCLUDED.answered_at, through = NULL, \
               before = jsonb_build_object('answer', a.answer, 'page_id', a.page_id, \
                 'answered_at', a.answered_at, 'through', a.through) \
             WHERE a.answer <> EXCLUDED.answer",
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
/// or of a merge since. What was answered before that holds again.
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
    // The keys of the same press.
    let keys: Vec<String> = sqlx::query_scalar(
        "SELECT a.fact_key FROM fact_answers a JOIN fact_answers one \
           ON a.page_id = one.page_id AND a.answered_at = one.answered_at \
         WHERE one.account_id = $1 AND one.fact_key = $2 AND one.answer = $3 \
         AND a.account_id = $1 AND a.answer = $3",
    )
    .bind(ctx.account.id)
    .bind(&key)
    .bind(HIDDEN)
    .fetch_all(&mut *tx)
    .await?;
    corrections::fact_shown(&mut tx, ctx.account.id, &key).await?;
    for sql in [
        "UPDATE fact_answers a SET answer = before ->> 'answer', page_id = COALESCE( \
             (SELECT id FROM pages WHERE id = (a.before ->> 'page_id')::uuid), a.page_id), \
           answered_at = (before ->> 'answered_at')::timestamp, \
           through = (before ->> 'through')::date, before = NULL \
         WHERE a.account_id = $1 AND a.fact_key = ANY($2) AND a.answer = $3 \
         AND a.before IS NOT NULL",
        "DELETE FROM fact_answers WHERE account_id = $1 AND fact_key = ANY($2) AND answer = $3",
    ] {
        sqlx::query(sql)
            .bind(ctx.account.id)
            .bind(&keys)
            .bind(HIDDEN)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Before the note `page` is deleted: what was asked and answered about a fact
/// that another note states too stays with that one, so that it isn't asked
/// again. "Not right" goes with its note.
pub(crate) async fn page_goes(
    conn: &mut PgConnection,
    account: Uuid,
    page: Uuid,
) -> Result<(), sqlx::Error> {
    // As in `hide`.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    let mut keys: Vec<String> = sqlx::query_scalar(
        "SELECT fact_key FROM fact_answers \
         WHERE account_id = $1 AND page_id = $2 AND answer <> $3",
    )
    .bind(account)
    .bind(page)
    .bind(HIDDEN)
    .fetch_all(&mut *conn)
    .await?;
    if keys.is_empty() {
        return Ok(());
    }
    let stated: Vec<(String, String, String, Uuid)> = sqlx::query_as(
        "SELECT subject, relation, value_key, page_id FROM facts \
         WHERE account_id = $1 AND page_id <> $2",
    )
    .bind(account)
    .bind(page)
    .fetch_all(&mut *conn)
    .await?;
    for (subject, relation, value, other) in stated {
        let key = fact_key(account, &subject, &relation, &value);
        if let Some(at) = keys.iter().position(|one| *one == key) {
            keys.swap_remove(at);
            sqlx::query(
                "UPDATE fact_answers SET page_id = $3 WHERE account_id = $1 AND fact_key = $2",
            )
            .bind(account)
            .bind(key)
            .bind(other)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// Forgets what all notes of the workspace state, with the answers and the
/// questions, as they are end-to-end encrypted.
pub(crate) async fn forget(conn: &mut PgConnection, account: Uuid) -> Result<(), sqlx::Error> {
    fact_doubts::forget(conn, account, false).await?;
    for sql in [
        "DELETE FROM facts WHERE account_id = $1",
        "DELETE FROM fact_answers WHERE account_id = $1",
        "DELETE FROM fact_pairs WHERE account_id = $1",
        "DELETE FROM fact_lines WHERE membership_id IN \
           (SELECT id FROM memberships WHERE account_id = $1)",
        "UPDATE memberships SET facts_from = NULL, facts_tidied_to = NULL WHERE account_id = $1",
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
    fact_doubts::forget(conn, account, true).await?;
    for sql in [
        "DELETE FROM facts WHERE account_id = $1 \
         AND (subject LIKE 'people/%' OR value_key LIKE 'people/%')",
        "DELETE FROM fact_answers WHERE account_id = $1 AND of_person",
        "DELETE FROM fact_pairs WHERE account_id = $1 AND of_person",
    ] {
        sqlx::query(sql).bind(account).execute(&mut *conn).await?;
    }
    Ok(())
}

pub(crate) fn of_member(user: Uuid) -> String {
    format!("user/{user}")
}

/// The people and projects that lines of a workspace may name.
pub(crate) struct Named {
    people: Vec<Person>,
    projects: Vec<Person>,
    words: HashSet<String>,
    pub(crate) merges: Arc<Merges>,
}

/// The words that can say whom or what a line is about, as [`words_of`] has
/// them.
fn name_words<'a>(known: impl Iterator<Item = &'a Person>) -> HashSet<String> {
    let names = known.flat_map(|one| one.names.iter().chain(&one.other_names));
    names
        .map(|name| words_of(name))
        .chain(["he she they it his her their its s".to_string()])
        .flat_map(|name| name.split(' ').map(str::to_string).collect::<Vec<_>>())
        .collect()
}

pub(crate) async fn named(conn: &mut PgConnection, account: Uuid) -> Result<Named, ApiError> {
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
    let projects: Vec<Person> = projects.collect();
    Ok(Named {
        words: name_words(people.iter().chain(&projects)),
        people,
        projects,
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
/// or a draft since they were read. They are read again once they can be. Those
/// that a model found stay, as their lines aren't sent again. They and the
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
           WHERE a.page_id = gone.id AND gone.ciphertext IS NOT NULL), \
         pairs AS (DELETE FROM fact_pairs f USING gone \
           WHERE gone.id IN (f.older_page_id, f.newer_page_id) AND gone.ciphertext IS NOT NULL) \
         DELETE FROM facts USING gone WHERE page_id = gone.id \
           AND (line_key IS NULL OR gone.ciphertext IS NOT NULL)",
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
#[derive(Clone)]
pub(crate) struct Line {
    subject: String,
    said_on: NaiveDate,
    place: usize,
    quote: String,
    fact: Fact,
    /// Its [`line_key`], where a model found it.
    pub(crate) key: Option<String>,
}

impl Line {
    /// The same for facts that say the same, but for their dates.
    pub(crate) fn says(&self) -> [&str; 3] {
        [&self.subject, self.fact.relation, &self.fact.key]
    }
}

/// How many facts of a note a model found.
pub(crate) async fn by_model(conn: &mut PgConnection, page: Uuid) -> Result<usize, sqlx::Error> {
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM facts WHERE page_id = $1 AND line_key IS NOT NULL",
    )
    .bind(page)
    .fetch_one(conn)
    .await?;
    Ok(usize::try_from(count).unwrap_or(usize::MAX))
}

/// What stands for the words of a line in `fact_lines`, whichever note it is in.
fn line_key(account: Uuid, line: &str) -> String {
    hex(&Sha256::digest(
        format!("{account}\n{}", words_of(line)).as_bytes(),
    ))
}

/// What the rules read in a note.
#[derive(Default)]
struct Read {
    stated: Vec<Line>,
    /// The lines that may keep what a model found in them, by their keys.
    held: HashMap<String, Held>,
    /// The facts of a model that the note had then, by the keys of their lines,
    /// and none where the note may have none.
    known: Option<HashSet<String>>,
}

/// A line as it is now.
struct Held {
    place: usize,
    quote: String,
    /// Whom its facts can be about, and the person one can name.
    records: Vec<String>,
    /// Subjects with relations that the rules read in it.
    ruled: Vec<(String, &'static str)>,
}

impl Held {
    /// Whether a fact that a model found still stands.
    fn keeps(&self, subject: &str, relation: &str, value: &str, merges: &Merges) -> bool {
        let is = |of: &str| {
            let kept = merges.link(of);
            self.records.iter().any(|one| merges.link(one) == kept)
        };
        let ruled = self
            .ruled
            .iter()
            .any(|(of, one)| *one == relation && merges.link(of) == merges.link(subject));
        is(subject) && (!value.starts_with("people/") || is(value)) && !ruled
    }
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
    let mut read = Read::default();
    if !note.skipped && !marked_untrusted(&note.body) && !sensitive(&note.title) {
        let reading = reading(&mut conn, (account, page), note, named.clone()).await?;
        read = tokio::task::spawn_blocking(move || reading.read())
            .await
            .map_err(|_| ApiError::internal())?;
    }
    drop(conn);
    save(pool, (account, page), edited_at, read, &named.merges).await?;
    Ok(())
}

/// A note with all that the rules need.
pub(crate) struct Reading {
    account: Uuid,
    title: String,
    note: Note,
    versions: Vec<Version>,
    /// When anything but a member in the app wrote in it.
    others: Vec<NaiveDateTime>,
    /// The lines that stated something when the note was last read, with their
    /// days, and the key of one in which a model found that.
    before: Vec<(String, NaiveDate, Option<String>)>,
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
    let others = by_others(conn, account, &[page]).await?;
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
    let before = sqlx::query_as("SELECT quote, said_on, line_key FROM facts WHERE page_id = $1")
        .bind(page)
        .fetch_all(&mut *conn)
        .await?;
    Ok(Reading {
        account,
        title: note.title,
        note: Note {
            id: page,
            body: note.body,
            edited_at: note.edited_at,
        },
        versions: line_changes::versions(conn, page).await?,
        others: wrote(&others),
        before,
        writer,
        zone: time::zone_of(&preferences),
        named,
    })
}

/// A change by anything but a member in the app: its note, when it was made and
/// whether it wrote text.
#[derive(FromRow)]
struct ByOthers {
    record_id: Uuid,
    created_at: NaiveDateTime,
    wrote: bool,
}

/// Those of `pages`. The log forgets a change after 90 days.
async fn by_others(
    conn: &mut PgConnection,
    account: Uuid,
    pages: &[Uuid],
) -> Result<Vec<ByOthers>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT c.record_id, c.created_at, {WROTE} AS wrote FROM changes c \
         WHERE c.account_id = $1 AND c.record_id = ANY($2) AND {BY_OTHERS}"
    ))
    .bind(account)
    .bind(pages)
    .fetch_all(conn)
    .await
}

fn wrote(changes: &[ByOthers]) -> Vec<NaiveDateTime> {
    let wrote = changes.iter().filter(|change| change.wrote);
    wrote.map(|change| change.created_at).collect()
}

/// The member's `notes`, titles with texts, as a model may be asked about them
/// ([`Reading::open`]). `user` is the only member. A line's day is that of its
/// note's last edit, unless `dated`, which reads each note's versions.
pub(crate) async fn readings(
    conn: &mut PgConnection,
    (account, user, zone): (Uuid, Uuid, Tz),
    notes: Vec<(String, Note)>,
    named: &Arc<Named>,
    dated: bool,
) -> Result<Vec<Reading>, sqlx::Error> {
    let shared: bool = sqlx::query_scalar("SELECT had_second_member FROM accounts WHERE id = $1")
        .bind(account)
        .fetch_one(&mut *conn)
        .await?;
    let ids: Vec<Uuid> = notes.iter().map(|(_, note)| note.id).collect();
    let mut others: HashMap<Uuid, Vec<ByOthers>> = HashMap::new();
    for change in by_others(conn, account, &ids).await? {
        others.entry(change.record_id).or_default().push(change);
    }
    let mut found = Vec::new();
    for (title, note) in notes {
        let others = others.remove(&note.id).unwrap_or_default();
        let versions = match dated || !others.is_empty() {
            true => line_changes::versions(conn, note.id).await?,
            false => Vec::new(),
        };
        found.push(Reading {
            account,
            title,
            note,
            versions,
            others: wrote(&others),
            before: Vec::new(),
            writer: (!shared && others.is_empty()).then(|| of_member(user)),
            zone,
            named: named.clone(),
        });
    }
    Ok(found)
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
            if !Reader::may_tell(line) {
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

/// The lines of a note, with what tells whether they may state anything.
struct Lines<'a> {
    of: &'a Reading,
    lines: Vec<memory::Line<'a>>,
    said: HashMap<&'a str, NaiveDate>,
    since: HashMap<String, NaiveDateTime>,
    first: HashMap<(String, bool), (usize, bool)>,
    /// The words of the lines that something else wrote, with their places in
    /// `first`.
    theirs: Vec<(String, usize)>,
    names: &'a HashSet<String>,
    secret: Vec<bool>,
    reader: Reader<'a>,
    /// The day of a daily note.
    day: Option<NaiveDate>,
}

impl Lines<'_> {
    /// Whether line `at` is on no sensitive subject and holds no secret, as far
    /// as its words and those around it tell.
    fn open(&self, at: usize) -> bool {
        let line = &self.lines[at];
        let mut around = line.path.iter().chain(&line.under).chain([&line.text]);
        !self.secret.get(line.at).copied().unwrap_or(true) && !around.any(|text| sensitive(text))
    }

    fn quote(&self, at: usize) -> &str {
        self.lines[at].said.trim()
    }

    fn said_on(&self, at: usize) -> NaiveDate {
        let line = &self.lines[at];
        // The kept versions of a note go, and what was found in it stays.
        let written = self.since.get(line.text).copied();
        let written = time::date_in(written.unwrap_or(self.of.note.edited_at), self.of.zone);
        let said = self.said.get(self.quote(at));
        said.map_or(written, |on| written.min(*on))
    }

    fn read(&self, at: usize, said_on: NaiveDate) -> Vec<Fact> {
        self.reader
            .read(&self.of.title, &self.lines, at, said_on, self.day)
    }

    fn told(&self, at: usize, said_on: NaiveDate) -> Option<Told> {
        self.reader
            .told(&self.of.title, &self.lines, at, said_on, self.day)
    }

    /// Whether a member wrote line `at`, which can state something.
    fn by_member(&self, at: usize) -> bool {
        let key = (words_of(self.lines[at].text), true);
        let Some((place, false)) = self.first.get(&key) else {
            return false;
        };
        let changed =
            |(other, at): &(String, usize)| at < place && nearly(&key.0, other, self.names);
        !self.theirs.iter().any(changed)
    }

    /// The reference of whom a fact of these lines is about.
    fn subject(&self, fact: &Fact) -> Option<String> {
        match &fact.subject {
            Subject::Record(reference) => Some(reference.clone()),
            Subject::Writer => self.of.writer.clone(),
        }
    }
}

/// A line that a model may be asked about, as the rules read nothing from it.
pub(crate) struct OpenLine {
    pub(crate) page: Uuid,
    pub(crate) key: String,
    pub(crate) told: Told,
    /// The last edit of its note.
    pub(crate) edited_at: NaiveDateTime,
    /// The day it was written, where that was read, or that of the last edit.
    pub(crate) said_on: NaiveDate,
    place: usize,
    quote: String,
    writer: Option<String>,
}

impl OpenLine {
    /// Whether it says something of the member that can be a fact.
    pub(crate) fn me(&self) -> bool {
        self.told.me && self.writer.is_some()
    }

    /// `fact`, which a model found in it, to be saved.
    pub(crate) fn line(&self, fact: Fact) -> Option<Line> {
        let subject = match &fact.subject {
            Subject::Record(reference) => reference.clone(),
            Subject::Writer => self.writer.clone()?,
        };
        Some(Line {
            subject,
            said_on: self.said_on,
            place: self.place,
            quote: self.quote.clone(),
            fact,
            key: Some(self.key.clone()),
        })
    }
}

impl Reading {
    pub(crate) fn page(&self) -> Uuid {
        self.note.id
    }

    pub(crate) fn title(&self) -> &str {
        &self.title
    }

    pub(crate) fn body(&self) -> &str {
        &self.note.body
    }

    fn lines(&self) -> Lines<'_> {
        let mut said: HashMap<&str, NaiveDate> = HashMap::new();
        for (quote, on, _) in &self.before {
            let said = said.entry(quote).or_insert(*on);
            *said = (*on).min(*said);
        }
        let first = first_written(&self.note, &self.versions, &self.others);
        // No statement has fewer words, and a name alone is in many lines.
        let theirs = first
            .iter()
            .filter(|((words, _), (_, by_others))| *by_others && words.split(' ').count() > 2)
            .map(|((words, _), (at, _))| (words.clone(), *at))
            .collect();
        Lines {
            of: self,
            lines: memory::said(&self.note.body),
            said,
            since: line_changes::since(&self.note, &self.versions),
            first,
            theirs,
            names: &self.named.words,
            secret: secret_lines(&self.note.body),
            reader: Reader::new(&self.named.people, &self.named.projects, &self.named.merges),
            day: is_day(&self.title)
                .then(|| self.title.parse().ok())
                .flatten(),
        }
    }

    /// What the lines of the note state.
    fn read(self) -> Read {
        let lines = self.lines();
        let known: HashSet<String> = self
            .before
            .iter()
            .filter_map(|(_, _, key)| key.clone())
            .collect();
        let (mut stated, mut held) = (Vec::new(), HashMap::new());
        for at in 0..lines.lines.len() {
            if !lines.open(at) {
                continue;
            }
            let line = &lines.lines[at];
            let said_on = lines.said_on(at);
            let mut facts = Vec::new();
            if stated.len() < A_NOTE {
                facts = lines.read(at, said_on);
            }
            let key = (!known.is_empty())
                .then(|| line_key(self.account, line.text))
                .filter(|key| known.contains(key));
            if facts.is_empty() && key.is_none() || !lines.by_member(at) {
                continue;
            }
            if let Some(key) = key
                && let Some(told) = lines.told(at, said_on)
            {
                let writer = self.writer.iter().filter(|_| told.me);
                let records = told.records().map(str::to_string);
                let ruled = facts
                    .iter()
                    .filter_map(|fact| Some((lines.subject(fact)?, fact.relation)));
                held.entry(key).or_insert(Held {
                    place: line.at,
                    quote: lines.quote(at).to_string(),
                    records: records.chain(writer.cloned()).collect(),
                    ruled: ruled.collect(),
                });
            }
            for fact in facts {
                stated.extend(lines.subject(&fact).map(|subject| Line {
                    subject,
                    said_on,
                    place: line.at,
                    quote: lines.quote(at).to_string(),
                    fact,
                    key: None,
                }));
            }
        }
        stated.truncate(A_NOTE);
        Read {
            stated,
            held,
            known: Some(known),
        }
    }

    /// The lines that may be sent and that the rules read nothing from, without
    /// those with a key in `sent`. `may` says which lines of the note may be sent
    /// at all.
    pub(crate) fn open(
        &self,
        may: impl Fn(&memory::Line) -> bool,
        sent: &HashSet<String>,
    ) -> Vec<OpenLine> {
        if self.note.body.len() > NOTE_BYTES {
            return Vec::new();
        }
        let lines = self.lines();
        let mut found = Vec::new();
        for at in 0..lines.lines.len() {
            let line = &lines.lines[at];
            let key = line_key(self.account, line.text);
            if sent.contains(&key) || !may(line) {
                continue;
            }
            let said_on = lines.said_on(at);
            let Some(told) = lines.told(at, said_on) else {
                continue;
            };
            let open = OpenLine {
                page: self.note.id,
                key,
                told,
                edited_at: self.note.edited_at,
                place: line.at,
                quote: lines.quote(at).to_string(),
                said_on,
                writer: self.writer.clone(),
            };
            let about = open.me() || open.told.records().next().is_some();
            if about && lines.open(at) && lines.read(at, said_on).is_empty() && lines.by_member(at)
            {
                found.push(open);
            }
        }
        found
    }
}

/// Replaces the facts of a note with those that its text of `edited_at`
/// states, unless it was changed since. Then it is read again. What a model
/// found stays with its line.
async fn save(
    pool: &PgPool,
    (account, page): (Uuid, Uuid),
    edited_at: NaiveDateTime,
    read: Read,
    merges: &Merges,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    // Encrypting a collection and adding or removing a member lock this row
    // first.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let Some(limits) = locked(&mut tx, page, edited_at).await? else {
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
    let found: Vec<(Uuid, String, String, String, String)> = sqlx::query_as(
        "SELECT id, line_key, subject, relation, value_key FROM facts \
         WHERE page_id = $1 AND line_key IS NOT NULL",
    )
    .bind(page)
    .fetch_all(&mut *tx)
    .await?;
    let new = |(_, key, ..): &(_, String, _, _, _)| {
        let known = read.known.as_ref();
        known.is_some_and(|known| !known.contains(key))
    };
    if found.iter().any(new) {
        // A model's answer was saved while the note was read.
        sqlx::query("UPDATE pages SET facts_tries = 0, facts_retry_at = NULL WHERE id = $1")
            .bind(page)
            .execute(&mut *tx)
            .await?;
        return tx.commit().await;
    }
    let mut kept = Vec::new();
    for (id, key, subject, relation, value) in found {
        let held = read.held.get(&key);
        let Some(held) = held.filter(|line| line.keeps(&subject, &relation, &value, merges)) else {
            continue;
        };
        sqlx::query("UPDATE facts SET place = $2, quote = $3 WHERE id = $1")
            .bind(id)
            .bind(i32::try_from(held.place).unwrap_or(i32::MAX))
            .bind(&held.quote)
            .execute(&mut *tx)
            .await?;
        kept.push(id);
    }
    type Gone = (
        String,
        String,
        String,
        Option<NaiveDate>,
        Option<NaiveDate>,
        NaiveDateTime,
        i16,
    );
    let gone: Vec<Gone> = sqlx::query_as(
        "DELETE FROM facts WHERE page_id = $1 AND id <> ALL($2) \
         RETURNING subject, relation, value_key, starts_on, ends_on, added_at, tidy_tries",
    )
    .bind(page)
    .bind(kept)
    .fetch_all(&mut *tx)
    .await?;
    let before: Before = gone
        .into_iter()
        .map(|(subject, relation, key, from, to, at, tries)| {
            (([subject, relation, key], from, to), (at, tries))
        })
        .collect();
    insert(&mut tx, (account, page), limits, read.stated, &before).await?;
    sqlx::query(
        "UPDATE pages SET facts_edited_at = edited_at, facts_tries = 0, facts_retry_at = NULL \
         WHERE id = $1",
    )
    .bind(page)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

/// What a workspace may have no facts about.
#[derive(FromRow, Clone, Copy)]
pub(crate) struct Limits {
    /// Its member, as there was a second one.
    shared: bool,
    /// People, as they are end-to-end encrypted.
    sealed: bool,
}

/// Locks a note that may be read, if its text is still that of `edited_at`.
pub(crate) async fn locked(
    conn: &mut PgConnection,
    page: Uuid,
    edited_at: NaiveDateTime,
) -> Result<Option<Limits>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT a.had_second_member AS shared, EXISTS (SELECT 1 FROM extension_installs i \
           WHERE i.account_id = a.id AND i.extension_id = $3 AND i.encrypted_collections ? $3) \
           AS sealed \
         FROM pages p JOIN accounts a ON a.id = p.account_id \
         WHERE p.id = $1 AND p.edited_at = $2 AND {READABLE} FOR UPDATE OF p"
    ))
    .bind(page)
    .bind(edited_at)
    .bind(PEOPLE)
    .fetch_optional(conn)
    .await
}

/// What the facts of a note said before it was read again, with their dates,
/// when each was added and how often a tidy-up of it failed.
pub(crate) type Before =
    HashMap<([String; 3], Option<NaiveDate>, Option<NaiveDate>), (NaiveDateTime, i16)>;

/// Saves what lines of a note state. One that was there `before` is not new.
pub(crate) async fn insert(
    conn: &mut PgConnection,
    (account, page): (Uuid, Uuid),
    limits: Limits,
    mut stated: Vec<Line>,
    before: &Before,
) -> Result<(), sqlx::Error> {
    stated.retain(|one| {
        let person = [&one.subject, &one.fact.key]
            .into_iter()
            .any(|reference| reference.starts_with("people/"));
        !(limits.shared && one.subject.starts_with("user/") || limits.sealed && person)
    });
    // The caller holds the workspace's row, which `settled` waits for.
    let now = time::now();
    for one in stated {
        let says = one.says().map(str::to_string);
        let known = before.get(&(says, one.fact.starts_on, one.fact.ends_on));
        let (added_at, tries) = known.copied().unwrap_or((now, 0));
        sqlx::query(
            "INSERT INTO facts (account_id, subject, relation, value, value_key, starts_on, \
               ends_on, said_on, page_id, place, quote, line_key, added_at, tidy_tries) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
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
        .bind(one.key)
        .bind(added_at)
        .bind(tries)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

#[derive(FromRow, Clone)]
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
    fn dated(&self, over: bool) -> Dated<'_> {
        Dated {
            relation: &self.relation,
            key: &self.value_key,
            value: &self.value,
            starts_on: self.starts_on,
            said_on: self.said_on,
            ends: over || self.ends_on.is_some(),
            quote: &self.quote,
        }
    }
}

/// A fact from a note, for an answer.
pub(crate) struct Stated {
    /// Its [`fact_keys`].
    pub(crate) keys: Vec<String>,
    relation: String,
    value_key: String,
    pub(crate) json: Value,
    /// It held before.
    pub(crate) earlier: bool,
    pub(crate) page: Uuid,
    pub(crate) quote: String,
    said_on: NaiveDate,
    /// [`ASKED`], [`KEPT`] or [`ENDED`], once it was asked about.
    pub(crate) answer: Option<String>,
    pub(crate) doubt: Option<Doubt>,
    /// What other lines say that can't be true with it, such as "lives in
    /// Sydney", where no dates tell which holds.
    pub(crate) clashes: Vec<String>,
}

/// The newer fact that may have made one untrue.
pub(crate) struct Doubt {
    by: Row,
    pub(crate) keys: Vec<String>,
    /// What the model said of the two.
    pub(crate) verdict: Option<String>,
}

impl Doubt {
    pub(crate) fn page(&self) -> Uuid {
        self.by.page_id
    }

    pub(crate) fn quote(&self) -> &str {
        &self.by.quote
    }

    pub(crate) fn since(&self) -> NaiveDate {
        self.by.dated(false).since()
    }

    /// What the newer line says, to the member. `name` is the person's.
    pub(crate) fn sentence(&self, name: Option<&str>, today: NaiveDate) -> String {
        self.by.dated(false).sentence(name, today)
    }
}

impl Stated {
    /// What `about` says of the doubt, unless the member kept the fact.
    pub(crate) fn maybe_outdated(&self) -> Option<Value> {
        let doubt = self.doubt.as_ref()?;
        let words = doubt.by.dated(false).words();
        (self.answer.as_deref() != Some(KEPT))
            .then(|| json!({ "since": doubt.since(), "because": words }))
    }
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

/// What was answered about some facts, by their keys.
#[derive(Default)]
struct Answers {
    given: HashMap<String, (String, Option<NaiveDate>)>,
    /// What the model said, by the keys of a fact and a newer one.
    pairs: HashMap<(String, String), String>,
    /// The key of the fact that one was merged into.
    into: HashMap<String, String>,
}

impl Answers {
    async fn of(
        conn: &mut PgConnection,
        account: Uuid,
        keys: &[String],
    ) -> Result<Self, sqlx::Error> {
        type Given = (
            String,
            Option<String>,
            String,
            Option<NaiveDate>,
            Option<String>,
        );
        let rows: Vec<Given> = sqlx::query_as(
            "SELECT fact_key, NULL, answer, through, into_key FROM fact_answers \
               WHERE account_id = $1 AND fact_key = ANY($2) \
             UNION ALL SELECT older_key, newer_key, verdict, NULL, NULL FROM fact_pairs \
               WHERE account_id = $1 AND older_key = ANY($2)",
        )
        .bind(account)
        .bind(keys)
        .fetch_all(conn)
        .await?;
        let mut found = Self::default();
        for (key, newer, answer, through, into) in rows {
            if let Some(into) = into.filter(|_| answer == SAME) {
                found.into.insert(key.clone(), into);
            }
            match newer {
                Some(newer) => found.pairs.insert((key, newer), answer).map(|_| ()),
                None => found.given.insert(key, (answer, through)).map(|_| ()),
            };
        }
        Ok(found)
    }

    /// Gives each of `rows` that was merged into another of them its value, and
    /// answers which those are. One whose other is no longer stated stands alone.
    fn joined(&self, rows: &mut [Row], keys_of: impl Fn(&Row) -> Vec<String>) -> Vec<bool> {
        let keys: Vec<Vec<String>> = rows.iter().map(keys_of).collect();
        let next = |at: usize| {
            let into = keys[at].iter().find_map(|key| self.into.get(key))?;
            keys.iter().position(|keys| keys.contains(into))
        };
        let last = |at: usize| {
            // Merged one after another, and never in a ring.
            let steps = std::iter::successors(Some(at), |at| next(*at));
            steps.take(rows.len()).last().filter(|last| *last != at)
        };
        let kept: Vec<Option<usize>> = (0..rows.len()).map(last).collect();
        for (at, kept) in kept.iter().enumerate() {
            if let Some(kept) = kept {
                let (value, value_key) = (rows[*kept].value.clone(), rows[*kept].value_key.clone());
                (rows[at].value, rows[at].value_key) = (value, value_key);
            }
        }
        kept.iter().map(Option::is_some).collect()
    }

    fn has(&self, keys: &[String], answer: &str) -> bool {
        let mut given = keys.iter().filter_map(|key| self.given.get(key));
        given.any(|(given, _)| given == answer)
    }

    /// The answer that counts, of records that were merged after different ones.
    fn given(&self, keys: &[String]) -> Option<String> {
        let first = [HIDDEN, ENDED, KEPT, ASKED]
            .into_iter()
            .find(|answer| self.has(keys, answer));
        first.map(str::to_string)
    }

    /// Whether a member said that what a line of `said_on` states is over.
    fn over(&self, keys: &[String], said_on: NaiveDate) -> bool {
        let given = keys.iter().filter_map(|key| self.given.get(key));
        given
            .filter(|(answer, _)| answer == ENDED)
            .any(|(_, through)| through.is_none_or(|through| said_on <= through))
    }

    fn verdict(&self, older: &[String], newer: &[String]) -> Option<&String> {
        let mut pairs = older
            .iter()
            .flat_map(|older| newer.iter().map(|newer| (older.clone(), newer.clone())));
        pairs.find_map(|pair| self.pairs.get(&pair))
    }
}

/// What the notes say about `subjects`, the references that stand for one
/// record, the newest line first. Lines that disagree are all given, and what a
/// member said isn't right is not. What a member wrote about themselves is given
/// only in a workspace that never had a second member. `unread`: also what notes
/// said that were edited and not read again yet.
pub(crate) async fn of(
    conn: &mut PgConnection,
    account: Uuid,
    subjects: &[String],
    merges: &Merges,
    today: NaiveDate,
    unread: bool,
) -> Result<Vec<Stated>, sqlx::Error> {
    let mut rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT f.relation, f.value, f.value_key, f.starts_on, f.ends_on, f.said_on, \
           f.quote, f.page_id, p.title \
         FROM facts f JOIN pages p ON p.id = f.page_id \
         WHERE f.account_id = $1 AND f.subject = ANY($2) AND {READABLE} \
         AND ($3 OR p.facts_edited_at = p.edited_at) \
         AND (f.subject NOT LIKE 'user/%' \
           OR NOT (SELECT had_second_member FROM accounts WHERE id = $1)) \
         ORDER BY f.said_on DESC, p.edited_at DESC, f.place DESC, f.id LIMIT {AN_ANSWER}"
    ))
    .bind(account)
    .bind(subjects)
    .bind(unread)
    .fetch_all(&mut *conn)
    .await?;
    let keys_of = |row: &Row| fact_keys(account, subjects, &row.relation, &row.value_key, merges);
    let all: Vec<String> = rows.iter().flat_map(keys_of).collect();
    let mut answers = Answers::of(conn, account, &all).await?;
    rows.retain(|row| !answers.has(&keys_of(row), HIDDEN));
    let mut joined = Vec::new();
    if !answers.into.is_empty() {
        joined = answers.joined(&mut rows, keys_of);
        // One that joined a fact that was taken out goes with it.
        let hidden: Vec<bool> = rows
            .iter()
            .map(|row| answers.has(&keys_of(row), HIDDEN))
            .collect();
        let mut at = 0..;
        rows.retain(|_| at.next().is_some_and(|at| !hidden[at]));
        let mut at = 0..;
        joined.retain(|_| at.next().is_some_and(|at| !hidden[at]));
        answers.given.retain(|_, (answer, _)| answer != SAME);
    }
    let keys: Vec<Vec<String>> = rows.iter().map(keys_of).collect();
    let over: Vec<bool> = rows
        .iter()
        .zip(&keys)
        .map(|(row, keys)| answers.over(keys, row.said_on))
        .collect();
    let dated: Vec<Dated> = rows
        .iter()
        .zip(&over)
        .map(|(row, over)| row.dated(*over))
        .collect();
    let past: Vec<bool> = rows
        .iter()
        .zip(&over)
        .map(|(row, over)| *over || row.ends_on.is_some_and(|end| end < today))
        .collect();
    let any_clash = answers.pairs.values().any(|verdict| verdict == CLASH);
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for (at, row) in rows.iter().enumerate() {
        let (keys_here, over) = (&keys[at], over[at]);
        let mine = |other: usize| keys[other][0] == keys_here[0] && past[other] == past[at];
        let is_joined = |at: usize| joined.get(at).copied().unwrap_or_default();
        // It is a source of the one it joined.
        if is_joined(at) && (0..rows.len()).any(|other| !is_joined(other) && mine(other)) {
            continue;
        }
        // Of lines that say the same, the newest.
        if !seen.insert((&keys_here[0], row.starts_on, row.ends_on, over)) {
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
        let mut also: Vec<&Row> = Vec::new();
        for (other, one) in rows.iter().enumerate() {
            let known = |of: &&Row| of.page_id == one.page_id;
            if is_joined(other) && mine(other) && !also.iter().chain([&row]).any(known) {
                also.push(one);
            }
        }
        if !also.is_empty() {
            let source = |one: &&Row| json!({ "id": one.page_id, "title": one.title, "said_on": one.said_on, "quote": one.quote });
            json["also"] = also.iter().map(source).collect();
        }
        let earlier = past[at];
        let coming = !over && row.starts_on.is_some_and(|start| start > today);
        for (key, is) in [("earlier", earlier), ("coming", coming)] {
            if is {
                json[key] = json!(true);
            }
        }
        let verdict = |newer: usize| answers.verdict(keys_here, &keys[newer]);
        let by = (!earlier).then(|| {
            outdated_by(&dated, at, |newer| {
                verdict(newer).is_some_and(|v| v == FINE)
            })
        });
        let doubt = by.flatten().map(|by| Doubt {
            by: rows[by].clone(),
            keys: keys[by].clone(),
            verdict: verdict(by).cloned(),
        });
        let mut clashes: Vec<String> = Vec::new();
        for (other, one) in rows.iter().enumerate().filter(|_| any_clash) {
            let dated = row.starts_on.is_some() && one.starts_on.is_some();
            let words = one.dated(false).words();
            let verdict = verdict(other).or_else(|| answers.verdict(&keys[other], keys_here));
            if verdict.is_some_and(|verdict| verdict == CLASH)
                && !(dated || earlier || past[other] || clashes.contains(&words))
            {
                clashes.push(words);
            }
        }
        found.push(Stated {
            clashes,
            keys: keys_here.clone(),
            relation: row.relation.clone(),
            value_key: row.value_key.clone(),
            json,
            earlier,
            page: row.page_id,
            quote: row.quote.clone(),
            said_on: row.said_on,
            answer: answers.given(keys_here),
            doubt,
        });
    }
    Ok(found)
}

/// A line of any note of a workspace that states a fact.
#[derive(FromRow)]
pub(crate) struct Any {
    /// The one kept of merged ones.
    pub(crate) subject: String,
    pub(crate) relation: String,
    value_key: String,
    pub(crate) page_id: Uuid,
    pub(crate) quote: String,
    pub(crate) said_on: NaiveDate,
    starts_on: Option<NaiveDate>,
    /// The member was asked whether it is still true.
    #[sqlx(skip)]
    pub(crate) asked: bool,
    /// A member said that it isn't right.
    #[sqlx(skip)]
    pub(crate) hidden: bool,
}

impl Any {
    pub(crate) fn since(&self) -> NaiveDate {
        self.starts_on.unwrap_or(self.said_on)
    }
}

/// Every line that states a fact, and the keys of the facts that members were
/// asked about.
pub(crate) async fn all(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<(Vec<Any>, HashSet<String>), sqlx::Error> {
    let mut rows: Vec<Any> = sqlx::query_as(&format!(
        "SELECT f.subject, f.relation, f.value_key, f.page_id, f.quote, f.said_on, f.starts_on \
         FROM facts f JOIN pages p ON p.id = f.page_id WHERE f.account_id = $1 AND {READABLE}"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    // A fact that was asked about and then taken out was asked about too.
    let given: Vec<(String, String, bool)> = sqlx::query_as(
        "SELECT fact_key, answer, before IS NOT NULL FROM fact_answers WHERE account_id = $1",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let keys = |is: &dyn Fn(bool, bool) -> bool| -> HashSet<String> {
        let found = given
            .iter()
            .filter(|(_, answer, before)| is(answer == HIDDEN, *before));
        found.map(|(key, ..)| key.clone()).collect()
    };
    let asked = keys(&|hidden, before| !hidden || before);
    let hidden = keys(&|hidden, _| hidden);
    let merges = identity::standing(conn, account).await?;
    for row in &mut rows {
        let subjects = merges.links(&row.subject);
        let keys = fact_keys(account, &subjects, &row.relation, &row.value_key, &merges);
        row.asked = keys.iter().any(|key| asked.contains(key));
        row.hidden = keys.iter().any(|key| hidden.contains(key));
        row.subject = merges.link(&row.subject).into_owned();
    }
    Ok((rows, asked))
}

/// The keys of what each of `lines` states, which `user` wrote.
pub(crate) async fn keys_in(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    lines: &[String],
) -> Result<Vec<Vec<String>>, ApiError> {
    if lines.is_empty() {
        return Ok(Vec::new());
    }
    let named = named(conn, account).await?;
    let reader = Reader::new(&named.people, &named.projects, &named.merges);
    let today = time::now().date();
    let keys = |line: &String| {
        let lines = memory::said(line.trim());
        let facts = (0..lines.len()).flat_map(|at| reader.read("", &lines, at, today, None));
        let keys = facts.flat_map(|fact| {
            let subject = match fact.subject {
                Subject::Writer => of_member(user),
                Subject::Record(reference) => reference,
            };
            let subjects = named.merges.links(&subject);
            fact_keys(account, &subjects, fact.relation, &fact.key, &named.merges)
        });
        keys.collect()
    };
    Ok(lines.iter().map(keys).collect())
}

/// Notes that a member is asked about `fact`. `false` when it was asked about or
/// taken out meanwhile.
pub(crate) async fn ask(
    conn: &mut PgConnection,
    account: Uuid,
    fact: &Stated,
    of_person: bool,
    at: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO fact_answers (account_id, fact_key, answer, page_id, of_person, answered_at) \
         SELECT $1, key, $3, $4, $5, $6 FROM unnest($2::text[]) key ORDER BY key \
         ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(&fact.keys)
    .bind(ASKED)
    .bind(fact.page)
    .bind(of_person)
    .bind(at)
    .execute(conn)
    .await?;
    Ok(usize::try_from(done.rows_affected()) == Ok(fact.keys.len()))
}

/// The member's answer about `fact`, [`KEPT`] or [`ENDED`], for each record
/// that is merged by now. [`ENDED`] holds for the lines there are, so one that
/// is written from `today` on counts anew. `false` when it no longer waits.
pub(crate) async fn answer(
    conn: &mut PgConnection,
    account: Uuid,
    fact: &Stated,
    (answer, of_person): (&str, bool),
    at: NaiveDateTime,
    today: NaiveDate,
) -> Result<bool, sqlx::Error> {
    let through = today.pred_opt().unwrap_or(today).max(fact.said_on);
    let done = sqlx::query(
        "INSERT INTO fact_answers AS a \
           (account_id, fact_key, answer, page_id, of_person, answered_at, through) \
         SELECT $1, key, $3, $4, $5, $6, $7 FROM unnest($2::text[]) key ORDER BY key \
         ON CONFLICT (account_id, fact_key) DO UPDATE SET answer = EXCLUDED.answer, \
           answered_at = EXCLUDED.answered_at, through = EXCLUDED.through \
         WHERE a.answer = $8",
    )
    .bind(account)
    .bind(&fact.keys)
    .bind(answer)
    .bind(fact.page)
    .bind(of_person)
    .bind(at)
    .bind((answer == ENDED).then_some(through))
    .bind(ASKED)
    .execute(conn)
    .await?;
    Ok(done.rows_affected() > 0)
}

/// Takes the answer `from` about the fact with `keys` back, which stays asked
/// about. `false` when another one holds by now.
pub(crate) async fn take_back(
    conn: &mut PgConnection,
    account: Uuid,
    keys: &[String],
    from: &str,
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "UPDATE fact_answers SET answer = $4, through = NULL \
         WHERE account_id = $1 AND fact_key = ANY($2) AND answer = $3",
    )
    .bind(account)
    .bind(keys)
    .bind(from)
    .bind(ASKED)
    .execute(conn)
    .await?;
    Ok(done.rows_affected() > 0)
}

/// Shows the first of two facts, whose value goes, as one with the second.
pub(crate) async fn join(
    conn: &mut PgConnection,
    account: Uuid,
    (goes, stays): (&Stated, &Stated),
    of_person: bool,
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO fact_answers \
           (account_id, fact_key, answer, page_id, of_person, answered_at, into_key) \
         SELECT $1, key, $3, $4, $5, $6, $7 FROM unnest($2::text[]) key ORDER BY key \
         ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(&goes.keys)
    .bind(SAME)
    .bind(goes.page)
    .bind(of_person)
    .bind(at)
    .bind(&stays.keys[0])
    .execute(conn)
    .await?;
    Ok(())
}

/// Undo of [`join`], and of [`answer`] where nothing was asked before it.
/// `false` when another answer holds by now.
pub(crate) async fn apart(
    conn: &mut PgConnection,
    account: Uuid,
    keys: &[String],
) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "DELETE FROM fact_answers WHERE account_id = $1 AND fact_key = ANY($2) \
         AND answer = ANY($3)",
    )
    .bind(account)
    .bind(keys)
    .bind([SAME, ENDED])
    .execute(conn)
    .await?;
    Ok(done.rows_affected() > 0)
}

/// A line that states a fact which a tidy-up has not read.
pub(crate) struct Fresh {
    pub(crate) id: Uuid,
    /// The one kept of merged ones.
    pub(crate) subject: String,
    pub(crate) key: String,
}

/// The time now, once every fact is saved that has an earlier one.
pub(crate) async fn settled(pool: &PgPool, account: Uuid) -> Result<NaiveDateTime, sqlx::Error> {
    let mut tx = pool.begin().await?;
    // Whoever saves a fact holds a weaker lock on this row.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    let now = time::now();
    tx.commit().await?;
    Ok(now)
}

/// The facts that were added since `from`, or all, but for those that `tries`
/// passes failed with.
pub(crate) async fn fresh(
    conn: &mut PgConnection,
    account: Uuid,
    from: Option<NaiveDateTime>,
    tries: i16,
) -> Result<Vec<Fresh>, ApiError> {
    let rows: Vec<(Uuid, String, String, String)> = sqlx::query_as(&format!(
        "SELECT f.id, f.subject, f.relation, f.value_key FROM facts f \
         JOIN pages p ON p.id = f.page_id \
         WHERE f.account_id = $1 AND {READABLE} AND ($2::timestamp IS NULL OR f.added_at > $2) \
         AND f.tidy_tries < $3 ORDER BY f.added_at, f.id"
    ))
    .bind(account)
    .bind(from)
    .bind(tries)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let merges = identity::standing(conn, account).await?;
    let fresh = rows
        .into_iter()
        .map(|(id, subject, relation, value)| Fresh {
            id,
            key: fact_key(account, &subject, &relation, &value),
            subject: merges.link(&subject).into_owned(),
        });
    Ok(fresh.collect())
}

/// Counts a try with the facts `sent`, and has those that wait for the `later`
/// pass added at `at`, after the start of this one.
pub(crate) async fn tried(
    conn: &mut PgConnection,
    sent: &[Uuid],
    later: &[Uuid],
    at: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE facts SET tidy_tries = tidy_tries + CASE WHEN id = ANY($1) THEN 1 ELSE 0 END, \
           added_at = CASE WHEN id = ANY($2) THEN $3 ELSE added_at END \
         WHERE id = ANY($1) OR id = ANY($2)",
    )
    .bind(sent)
    .bind(later)
    .bind(at)
    .execute(conn)
    .await?;
    Ok(())
}

/// After a pass that went well.
pub(crate) async fn done(conn: &mut PgConnection, sent: &[Uuid]) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE facts SET tidy_tries = 0 WHERE id = ANY($1)")
        .bind(sent)
        .execute(conn)
        .await?;
    Ok(())
}

/// Keeps what the model said of a fact and the newer one that casts doubt on
/// it, while the notes still state something about whom they are about: nothing
/// about people once those are end-to-end encrypted.
pub(crate) async fn rate(
    conn: &mut PgConnection,
    account: Uuid,
    pair: &Pair,
    verdict: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO fact_pairs (account_id, older_key, newer_key, verdict, older_page_id, \
           newer_page_id, of_person) \
         SELECT $1, older, newer, $4, $5, $6, $7 FROM unnest($2::text[], $3::text[]) k (older, newer) \
         WHERE EXISTS (SELECT 1 FROM facts WHERE page_id = $5 AND subject LIKE 'people/%' = $7) \
         AND EXISTS (SELECT 1 FROM facts WHERE page_id = $6 AND subject LIKE 'people/%' = $7) \
         ORDER BY 2, 3 \
         ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(&pair.older)
    .bind(&pair.newer)
    .bind(verdict)
    .bind(pair.older_page)
    .bind(pair.newer_page)
    .bind(pair.of_person)
    .execute(conn)
    .await?;
    Ok(())
}

/// Keeps that a model said of two lines it was asked about together that they
/// can't both be true.
pub(crate) async fn clash(
    conn: &mut PgConnection,
    account: Uuid,
    [(one, page), (other, other_page)]: [(&Line, Uuid); 2],
    merges: &Merges,
) -> Result<(), sqlx::Error> {
    let subject = merges.link(&one.subject);
    if subject != merges.link(&other.subject)
        || one.fact.relation != other.fact.relation
        || one.fact.key == other.fact.key
    {
        return Ok(());
    }
    let subjects = merges.links(&one.subject);
    let keys = |line: &Line| {
        // Those of the kept records, which a pair has in the same order.
        let keys = subjects.iter();
        keys.map(|subject| fact_key(account, subject, line.fact.relation, &line.fact.key))
            .collect()
    };
    let pair = Pair {
        older: keys(one),
        newer: keys(other),
        older_page: page,
        newer_page: other_page,
        of_person: subject.starts_with("people/"),
    };
    rate(conn, account, &pair, CLASH).await
}

/// The keys and notes of a fact and a newer one, both under the same records in
/// the same order.
#[derive(Serialize, Deserialize)]
pub(crate) struct Pair {
    pub(crate) older: Vec<String>,
    pub(crate) newer: Vec<String>,
    pub(crate) older_page: Uuid,
    pub(crate) newer_page: Uuid,
    pub(crate) of_person: bool,
}
