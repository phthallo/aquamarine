//! "Still true?" about a fact from a note (`routes/facts.rs`) that a newer one
//! may have made untrue, such as a gym after a move. The nightly look of
//! `note_conflicts.rs` sends a few such pairs with its one call, each once. The
//! model only says which are doubtful. Needs you asks about one of those at a
//! time: "Keep" or "Not any more". Neither changes a note.
//!
//! The question is an `ai_actions` row. That it was asked, and the answer, are
//! in `fact_answers`, so that nothing is asked again when the row is gone.
use std::collections::HashSet;

use aquamarine_core::{facts::plain, facts::upsets, memory};
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::actions::Action;
use super::line_changes::{self, Asked, Item, Open, Passage, Proposal, Source};
use super::member_questions::{Member, members, sources_sql};
use super::note_conflicts::{PASS, line_key};
use super::workspace::versions::version_of;
use super::{agent, left_off, old_instructions};
use crate::routes::about::{self, Reader};
use crate::routes::asks;
use crate::routes::facts::{self, ASKED, ENDED, FINE, KEPT, Pair, Stated};
use crate::routes::needs::QUESTION_DAYS;
use crate::routes::tasks::Ws;
use crate::{ApiError, time};

pub(crate) const TOOL: &str = "facts_end";
/// The undo of [`TOOL`].
pub(crate) const UNDO: &str = "fact_answer";
pub(crate) const DESCRIPTION: &str =
    "Say that what the line `line` of a note states about `ref` is no longer so.";
const FOUND: &str = "“Contradicting notes” is on in Settings, so what your notes say is checked \
    against your newer notes.";

/// The verdicts of the model beside [`FINE`].
const DOUBTFUL: &str = "doubtful";
const UNCLEAR: &str = "unclear";

/// The records that one look reads, and the facts it sends.
const RECORDS: usize = 50;
const SENT: usize = 3;

pub(super) fn input_schema() -> Value {
    let text = |description: &str| json!({ "type": "string", "description": description });
    json!({
        "ref": text("The record it is about, or `me`"),
        "fact": text("The key of the fact"),
        "line": text("The line, as the note has it"),
    })
}

/// Whether a change with this `memory` is a question about a fact.
pub(super) fn is_one(memory: &Value) -> bool {
    memory["fact"].is_string()
}

/// A line that may be sent and quoted, and its note.
pub(super) struct Quoted {
    source: Source,
    line: String,
    said: String,
    place: String,
}

/// The line of the member's note `page` that says `quote`, unless the note or
/// the line is one that a look never sends.
pub(super) async fn quotable(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    page: Uuid,
    quote: &str,
) -> Result<Option<Quoted>, sqlx::Error> {
    let source: Option<Source> = sqlx::query_as(&format!(
        "SELECT x.id, x.title, x.body, x.note_date, x.edited_at FROM pages x \
         WHERE {} AND x.id = $4",
        sources_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(DateTime::UNIX_EPOCH.naive_utc())
    .bind(page)
    .fetch_optional(conn)
    .await?;
    let Some(source) = source.filter(Source::open) else {
        return Ok(None);
    };
    let open = Open::of(&source.body);
    let mut lines = memory::said(&source.body).into_iter();
    let found = lines
        .find(|line| line.said.trim() == quote && open.has(line))
        .map(|line| {
            let place = open.place(&line).join(" > ");
            (line.text.to_string(), line.said.clone(), place)
        });
    Ok(found.map(|(line, said, place)| Quoted {
        source,
        line,
        said,
        place,
    }))
}

/// A fact that a newer one casts doubt on.
struct Doubted {
    reference: String,
    /// The person's name, and none for the member.
    name: Option<String>,
    fact: Stated,
    older: Quoted,
    newer: Quoted,
}

impl Doubted {
    fn pair(&self) -> Option<Pair> {
        Some(Pair {
            older: self.fact.keys.clone(),
            newer: self.fact.doubt.as_ref()?.keys.clone(),
            older_page: self.older.source.id,
            newer_page: self.newer.source.id,
            of_person: self.name.is_some(),
        })
    }
}

/// What the notes say about `reference`, as the app lists it, with the name of
/// the record. Also what notes said that were edited and not read again yet.
pub(super) async fn listed(
    conn: &mut PgConnection,
    member: &Member,
    reference: &str,
) -> Result<(Vec<Stated>, Option<String>), ApiError> {
    let ws = Ws::new(&agent::account(conn, member.account).await?, member.zone);
    let reader = Reader {
        user: member.user,
        preferences: &member.preferences,
        allows: &|_| true,
    };
    let noted = about::noted(conn, &ws, &reader, reference, true).await?;
    let name = (reference != about::ME).then(|| noted.title.clone());
    let stated = facts::listed(conn, noted, reference, member.user, member.zone).await?;
    Ok((stated, name))
}

/// Up to `most` doubted facts of which the model said `verdict`, the newest
/// doubt first. None has been asked about here or in other words.
async fn doubted(
    conn: &mut PgConnection,
    member: &Member,
    asked: &Asked,
    verdict: Option<&str>,
    most: usize,
) -> Result<Vec<Doubted>, ApiError> {
    let me = facts::of_member(member.user);
    let (mut all, _) = facts::all(conn, member.account).await?;
    all.retain(|line| line.subject.starts_with("people/") || line.subject == me);
    all.sort_by_key(|line| std::cmp::Reverse(line.since()));
    // A change with an older line about the same record.
    let mut records: Vec<&str> = Vec::new();
    for line in all.iter().filter(|line| upsets(&line.relation)) {
        let older = |other: &facts::Any| {
            other.subject == line.subject
                && other.relation != line.relation
                && other.said_on < line.since()
        };
        if !records.contains(&line.subject.as_str()) && all.iter().any(older) {
            records.push(&line.subject);
        }
    }
    records.truncate(RECORDS);
    let mut found = Vec::new();
    for subject in records {
        let reference = if subject == me { about::ME } else { subject };
        let (stated, name) = listed(conn, member, reference).await?;
        let mut seen = HashSet::new();
        for fact in stated {
            let fits = |doubt: &facts::Doubt| doubt.verdict.as_deref() == verdict;
            if fact.answer.is_none()
                && fact.doubt.as_ref().is_some_and(fits)
                && !asked.instructions.iter().any(|key| fact.keys.contains(key))
                && seen.insert(fact.keys[0].clone())
            {
                found.push((reference.to_string(), name.clone(), fact));
            }
        }
    }
    found.sort_by_key(|(.., fact)| std::cmp::Reverse(fact.doubt.as_ref().map(facts::Doubt::since)));
    let mut kept = Vec::new();
    for (reference, name, fact) in found {
        if kept.len() == most {
            break;
        }
        let by = (member.account, member.user);
        let Some(doubt) = &fact.doubt else { continue };
        let newer = quotable(conn, by, doubt.page(), doubt.quote()).await?;
        let older = quotable(conn, by, fact.page, &fact.quote).await?;
        let (Some(older), Some(newer)) = (older, newer) else {
            continue;
        };
        // A line can state several facts, and is quoted once.
        let page = older.source.id;
        let before = asked.changes.contains(&line_key(page, &older.line))
            || asked.as_fact(page, &older.said)
            || kept.iter().any(|other: &Doubted| {
                (other.older.source.id, &other.older.said) == (page, &older.said)
            });
        if !before {
            kept.push(Doubted {
                reference,
                name,
                fact,
                older,
                newer,
            });
        }
    }
    Ok(kept)
}

/// The doubted facts that the model has not been asked about, for its message.
/// `notes` has the number of each note there. None while a question waits.
pub(super) async fn items(
    conn: &mut PgConnection,
    member: &Member,
    asked: &Asked,
    notes: &[Source],
) -> Result<Vec<(Item, Passage)>, ApiError> {
    if old_instructions::waits(conn, member.user).await? {
        return Ok(Vec::new());
    }
    let found = doubted(conn, member, asked, None, SENT).await?;
    let made = found.into_iter().filter_map(|one| {
        let pair = one.pair()?;
        let doubt = one.fact.doubt.as_ref()?;
        let at = notes.iter().position(|n| n.id == one.newer.source.id)?;
        let passage = Passage {
            under: (!one.newer.place.is_empty()).then(|| one.newer.place.clone()),
            note: at + 1,
            id: one.newer.source.id,
            title: one.newer.source.title.clone(),
            date: doubt.since().to_string(),
            text: one.newer.said.clone(),
            seen: String::new(),
        };
        let item = Item {
            title: Some(one.older.source.title.clone()),
            date: Some(one.fact.json["said_on"].as_str()?.to_string()),
            line: one.older.line,
            said: one.older.said,
            place: one.older.place,
            memory: json!({ "fact": one.fact.keys[0], "pair": pair }),
            since: NaiveDateTime::default(),
            notes: Vec::new(),
        };
        Some((item, passage))
    });
    Ok(made.collect())
}

/// Keeps what the model's `answer` says of the facts among `items`. Those it
/// leaves out are fine. One whose quote isn't in the newer line is never asked
/// about.
pub(super) async fn rate(
    pool: &PgPool,
    member: &Member,
    items: &[Item],
    answer: &Value,
) -> Result<(), ApiError> {
    let Some(changes) = answer["changes"].as_array() else {
        return Ok(());
    };
    let named: HashSet<u64> = changes.iter().filter_map(|c| c["item"].as_u64()).collect();
    let holds: HashSet<usize> = line_changes::replies(items, answer)
        .iter()
        .map(|reply| reply.at)
        .collect();
    let mut tx = pool.begin().await?;
    left_off::lock_accounts(&mut tx, &[member.account]).await?;
    if !line_changes::still_on(&mut tx, &PASS, member).await? {
        return Ok(());
    }
    for (at, item) in items.iter().enumerate() {
        if !is_one(&item.memory) {
            continue;
        }
        let verdict = match (holds.contains(&at), named.contains(&(at as u64 + 1))) {
            (true, _) => DOUBTFUL,
            (false, true) => UNCLEAR,
            (false, false) => FINE,
        };
        let pair: Pair = serde_json::from_value(item.memory["pair"].clone())
            .map_err(|_| ApiError::internal())?;
        facts::rate(&mut tx, member.account, &pair, verdict).await?;
    }
    Ok(tx.commit().await?)
}

/// Asks the member about one fact that the model found doubtful, in this night
/// or an earlier one, unless a question waits.
pub(super) async fn ask_next(pool: &PgPool, member: &Member) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    left_off::lock_accounts(&mut tx, &[member.account]).await?;
    if !line_changes::still_on(&mut tx, &PASS, member).await?
        || !asks::room_for_other(&mut tx, member.account, member.user).await?
    {
        return Ok(());
    }
    old_instructions::lock(&mut tx, member.user).await?;
    if old_instructions::waits(&mut tx, member.user).await? {
        return Ok(());
    }
    let asked = line_changes::asked(&mut tx, member).await?;
    let found = doubted(&mut tx, member, &asked, Some(DOUBTFUL), 1).await?;
    let Some(one) = found.into_iter().next() else {
        return Ok(());
    };
    let Some(doubt) = &one.fact.doubt else {
        return Ok(());
    };
    let now = time::now();
    let person = one.name.is_some();
    if !facts::ask(&mut tx, member.account, &one.fact, person, now).await? {
        return Ok(());
    }
    let reason = doubt.sentence(one.name.as_deref(), time::date_in(now, member.zone));
    let newer = &one.newer.source;
    let question = Proposal {
        args: json!({
            "ref": one.reference,
            "fact": one.fact.keys[0],
            "line": one.older.line,
            "quote": one.newer.said.trim(),
            "reason": reason,
        }),
        memory: json!({
            "fact": one.fact.keys[0],
            "newer": doubt.keys[0],
            "page": one.older.source.id,
            "said": one.older.said.trim(),
            "key": line_key(one.older.source.id, &one.older.line),
            "note": newer.id,
            "title": newer.title,
            "seen": version_of(&one.newer.line),
            "at": now.and_utc().timestamp_micros(),
        }),
    };
    // Without a place the fact is not marked as asked about either.
    if line_changes::ask_alone(&mut tx, &PASS, member, question, FOUND).await? {
        tx.commit().await?;
    }
    Ok(())
}

/// The fact that a question is about, while the question still fits: the notes
/// have both lines and say the same with them, nothing newer confirms the fact,
/// and `answer` is what was answered about it.
async fn standing(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    args: &Value,
    memory: &Value,
    answer: &str,
) -> Result<Option<Stated>, ApiError> {
    let at = memory["at"]
        .as_i64()
        .and_then(DateTime::from_timestamp_micros);
    let left = TimeDelta::days(QUESTION_DAYS.into());
    if at.is_none_or(|at| at.naive_utc() + left <= time::now()) {
        return Ok(None);
    }
    let Some(member) = members(conn, Some((account, user))).await?.pop() else {
        return Ok(None);
    };
    let (stated, _) = listed(conn, &member, args["ref"].as_str().unwrap_or_default()).await?;
    let has = |fact: &Stated, key: &str| fact.keys.iter().any(|k| memory[key] == json!(k));
    if !stated
        .iter()
        .any(|fact| has(fact, "newer") && !fact.earlier)
    {
        return Ok(None);
    }
    let fits = |fact: &Stated| {
        has(fact, "fact") && fact.doubt.is_some() && fact.answer.as_deref() == Some(answer)
    };
    let Some(fact) = stated.into_iter().find(fits) else {
        return Ok(None);
    };
    let id = |key: &str| Uuid::parse_str(memory[key].as_str().unwrap_or_default()).ok();
    let (Some(page), Some(note)) = (id("page"), id("note")) else {
        return Ok(None);
    };
    let said = memory["said"].as_str().unwrap_or_default();
    let older = quotable(conn, (account, user), page, said).await?;
    let quote = args["quote"].as_str().unwrap_or_default();
    let newer = quotable(conn, (account, user), note, quote).await?;
    let same = older.is_some_and(|older| memory["key"] == json!(line_key(page, &older.line)))
        && newer.is_some_and(|newer| {
            memory["seen"] == json!(version_of(&newer.line))
                && memory["title"] == json!(newer.source.title)
        });
    Ok(same.then_some(fact))
}

/// Whether a question that has `answer` no longer fits.
pub(super) async fn stale(
    conn: &mut PgConnection,
    by: (Uuid, Uuid),
    args: &Value,
    memory: &Value,
    kept: bool,
) -> Result<bool, ApiError> {
    let answer = if kept { KEPT } else { ASKED };
    Ok(!agent::alone(conn, by.0).await?
        || standing(conn, by, args, memory, answer).await?.is_none())
}

/// What the card asks about, in quotes.
pub(super) fn summary(line: &str) -> String {
    format!("Mark “{}” as no longer true", plain(line))
}

/// Saves the answer to the question with these `args`, and answers the keys of
/// the fact. None when it no longer waits.
async fn save(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    args: &Value,
    answer: &str,
) -> Result<Option<Vec<String>>, ApiError> {
    let Some(member) = members(conn, Some((account, user))).await?.pop() else {
        return Ok(None);
    };
    let reference = args["ref"].as_str().unwrap_or_default();
    let (stated, name) = listed(conn, &member, reference).await?;
    let mut stated = stated.into_iter();
    let of = |fact: &Stated| fact.keys.iter().any(|key| args["fact"] == json!(key));
    let Some(fact) = stated.find(|fact| of(fact) && !fact.earlier) else {
        return Ok(None);
    };
    let now = time::now();
    let today = time::date_in(now, member.zone);
    let done = facts::answer(conn, account, &fact, (answer, name.is_some()), now, today).await?;
    Ok(done.then_some(fact.keys))
}

/// After "Keep", which is the reject of the change. `false` when the question
/// no longer waits.
pub(super) async fn keep(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<bool, ApiError> {
    if !action.memory.as_ref().is_some_and(is_one) {
        return Ok(true);
    }
    let by = (account, action.user_id);
    let kept = save(conn, by, &action.arguments, KEPT).await?;
    Ok(kept.is_some())
}

/// After Undo of "Keep": the question waits again.
pub(super) async fn unkeep(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<(), ApiError> {
    if !action.memory.as_ref().is_some_and(is_one) {
        return Ok(());
    }
    let (args, by) = (&action.arguments, (account, action.user_id));
    let Some(member) = members(conn, Some(by)).await?.pop() else {
        return Ok(());
    };
    let reference = args["ref"].as_str().unwrap_or_default();
    let (stated, _) = listed(conn, &member, reference).await?;
    for fact in stated {
        if fact.keys.iter().any(|key| args["fact"] == json!(key)) {
            facts::take_back(conn, account, &fact.keys, KEPT).await?;
        }
    }
    Ok(())
}

/// "Not any more". Answers the tool's reply and its undo.
pub(super) async fn apply(
    conn: &mut PgConnection,
    account: Uuid,
    member: Option<Uuid>,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let user = member.ok_or_else(ApiError::not_found)?;
    let args = Value::Object(args.clone());
    let keys = save(conn, (account, user), &args, ENDED).await?;
    let keys = keys.ok_or_else(ApiError::not_found)?;
    let undo = json!({ "kind": UNDO, "keys": keys });
    Ok((json!({ "ended": args["line"] }), undo))
}

/// Undo of "Not any more": the fact holds as before, and stays asked about.
/// `false` when it was answered otherwise since, or is gone.
pub(super) async fn revert(
    conn: &mut PgConnection,
    account: Uuid,
    undo: &Value,
) -> Result<bool, sqlx::Error> {
    let keys = undo["keys"].as_array().into_iter().flatten();
    let keys: Vec<String> = keys.filter_map(Value::as_str).map(str::to_string).collect();
    facts::take_back(conn, account, &keys, ENDED).await
}

/// Takes the questions, and the changes of `fact_tidy.rs`, back and forgets
/// their words, as the notes, or with `people` the people, are end-to-end
/// encrypted.
pub(crate) async fn forget(
    conn: &mut PgConnection,
    account: Uuid,
    people: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_actions SET memory = '{}', arguments = '{}', result = NULL, undo = NULL, \
           summary = CASE WHEN tool = $2 THEN 'Mark a fact as no longer true' ELSE 'Tidy up facts' END, \
           status = CASE WHEN status = 'proposed' THEN 'replaced' ELSE status END \
         WHERE id IN (SELECT id FROM ai_actions WHERE account_id = $1 AND tool = ANY($4) \
           AND (NOT $3 OR arguments ->> 'ref' LIKE 'people/%') ORDER BY id FOR UPDATE)",
    )
    .bind(account)
    .bind(TOOL)
    .bind(people)
    .bind([TOOL, super::fact_tidy::MERGE, super::fact_tidy::RETIRE])
    .execute(conn)
    .await?;
    Ok(())
}
