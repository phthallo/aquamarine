//! Instructions that a newer note says are no longer so. The look of
//! `note_conflicts.rs` sends old ones with its one call, and Needs you asks
//! about one at a time: "Keep" or "Remove". Until the member answers, the
//! instruction is followed as before, and no prompt says how old it is.
//!
//! Instructions belong to the person and apply in all of their workspaces, so
//! the dates of their lines (`users.ai_instruction_dates`) and which notes
//! they kept a line against are on `users`, and whatever reads and then writes
//! either holds [`lock`]. No word of a note is kept there. The question itself
//! is an `ai_actions` row of the workspace whose note it cites.
use std::collections::{BTreeMap, HashMap};

use aquamarine_core::markdown::line::plain_line;
use aquamarine_core::memory;
use aquamarine_core::note_write::headings;
use axum::http::StatusCode;
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{Connection, PgConnection};
use uuid::Uuid;

use super::actions::Action;
use super::line_changes::{self, kept, key_of};
use super::member_questions::sensitive;
use super::workspace::versions::version_of;
use crate::{ApiError, params, time};

pub(crate) const TOOL: &str = "instructions_remove_line";
/// The undo of [`TOOL`].
pub(crate) const UNDO: &str = "instruction_line";
pub(crate) const DESCRIPTION: &str = "Take the line `line` out of the member's instructions.";

pub(super) const FOUND: &str = "“Contradicting notes” is on in Settings, so your old instructions \
    are checked against your newer notes.";
pub(super) const STALE: &str = "Your instructions or the note changed since this was asked.";
pub(super) const FULL: &str = "Another question of this kind already waits.";

/// Days since a line was written or kept before it may be asked about.
pub(super) const OLD_DAYS: i64 = 90;

/// The tool's definition, for `workspace::tools()`.
pub(super) fn input_schema() -> Value {
    json!({ "line": { "type": "string", "description": "The line, as the instructions have it" } })
}

/// Whether a change with this `memory` is a question about an instruction.
pub(super) fn is_one(memory: &Value) -> bool {
    memory["instruction"].is_string()
}

/// `users.ai_instruction_dates`, in microseconds since 1970.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Dates {
    /// For lines saved before dates were kept, until the next save.
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<i64>,
    lines: BTreeMap<String, Since>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct Since {
    /// When its words were first saved, or last kept.
    at: i64,
    /// The notes it was kept against.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    kept: Vec<Uuid>,
}

fn micros(at: NaiveDateTime) -> i64 {
    at.and_utc().timestamp_micros()
}

/// What `line` says, without its list mark.
pub(super) fn said(line: &str) -> Option<String> {
    let line = memory::texts(line.trim()).pop()?;
    Some(line.said)
}

/// The title of the question about `line`, in full: its card asks about the
/// whole line.
pub(super) fn summary(line: &str) -> String {
    let said = said(line).unwrap_or_else(|| line.to_string());
    let said: Vec<&str> = said.split_whitespace().collect();
    // `said` took the list mark off.
    let said = plain_line(&format!("# {}", said.join(" ")));
    format!("Remove “{said}” from your instructions")
}

/// The key of a line that says `said`, the same in any case and spacing.
fn key(said: &str) -> String {
    let words: Vec<&str> = said.split_whitespace().collect();
    key_of(&words.join(" ").to_lowercase())
}

fn keys(text: &str) -> impl Iterator<Item = String> {
    text.lines().filter_map(said).map(|said| key(&said))
}

impl Dates {
    fn of(&self, key: &str) -> Option<Since> {
        let before = || self.before.map(|at| Since { at, kept: vec![] });
        self.lines.get(key).cloned().or_else(before)
    }

    /// Those of `text`, which replaces `old`: a line that `old` has too keeps
    /// its date.
    fn after(&self, old: &str, text: &str, now: NaiveDateTime) -> Self {
        let had: HashMap<String, Since> = keys(old)
            .filter_map(|key| self.of(&key).map(|since| (key, since)))
            .collect();
        let lines = keys(text).map(|key| {
            let new = || Since {
                at: micros(now),
                kept: vec![],
            };
            let since = had.get(&key).cloned().unwrap_or_else(new);
            (key, since)
        });
        Self {
            before: None,
            lines: lines.collect(),
        }
    }
}

/// Held until the transaction ends. It doesn't hold up rows that refer to the
/// user.
pub(super) async fn lock(conn: &mut PgConnection, user: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE")
        .bind(user)
        .execute(conn)
        .await?;
    Ok(())
}

async fn load(conn: &mut PgConnection, user: Uuid) -> Result<(String, Dates), sqlx::Error> {
    let (text, dates): (Option<String>, Value) =
        sqlx::query_as("SELECT ai_instructions, ai_instruction_dates FROM users WHERE id = $1")
            .bind(user)
            .fetch_one(conn)
            .await?;
    let dates = serde_json::from_value(dates).unwrap_or_default();
    Ok((text.unwrap_or_default(), dates))
}

async fn write(
    conn: &mut PgConnection,
    user: Uuid,
    text: &str,
    dates: &Dates,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE users SET ai_instructions = $2, ai_instruction_dates = $3, updated_at = $4 \
         WHERE id = $1",
    )
    .bind(user)
    .bind(text)
    .bind(json!(dates))
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Saves what the member wrote as their instructions, and since when they have
/// each line.
pub(super) async fn save(
    conn: &mut PgConnection,
    user: Uuid,
    text: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = conn.begin().await?;
    lock(&mut tx, user).await?;
    let (old, dates) = load(&mut tx, user).await?;
    let dates = dates.after(&old, text, time::now());
    write(&mut tx, user, text, &dates).await?;
    tx.commit().await
}

/// Whether a question waits, about an instruction or a fact
/// (`fact_doubts.rs`), in any workspace.
pub(super) async fn waits(conn: &mut PgConnection, user: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_actions WHERE user_id = $1 \
         AND memory ?| array['instruction', 'fact'] AND status = 'proposed')",
    )
    .bind(user)
    .fetch_one(conn)
    .await
}

/// The instructions that the member was asked about, also when the question was
/// deleted since.
pub(super) async fn asked(conn: &mut PgConnection, user: Uuid) -> Result<Vec<String>, ApiError> {
    let mut lines: Vec<String> = sqlx::query_scalar(
        "SELECT arguments ->> 'line' FROM ai_actions WHERE user_id = $1 \
         AND memory ? 'instruction' AND arguments ? 'line' \
         AND status IN ('proposed', 'rejected', 'undone', 'applied')",
    )
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let (text, dates) = load(conn, user).await?;
    let kept = |line: &&str| {
        let since = said(line).and_then(|said| dates.of(&key(&said)));
        since.is_some_and(|since| !since.kept.is_empty())
    };
    lines.extend(text.lines().filter(kept).map(str::to_string));
    Ok(lines)
}

/// An instruction that may be sent and asked about.
pub(super) struct Old {
    pub(super) line: String,
    pub(super) said: String,
    pub(super) place: String,
    pub(super) memory: Value,
    pub(super) key: String,
    pub(super) since: NaiveDateTime,
    /// The notes it was kept against.
    pub(super) kept: Vec<Uuid>,
}

/// The member's old instructions, and none while a question waits.
pub(super) async fn old(
    conn: &mut PgConnection,
    user: Uuid,
    now: NaiveDateTime,
) -> Result<Vec<Old>, ApiError> {
    // One that no longer fits in a workspace that is never opened, or where
    // this was switched off, would hold up the others for good.
    let elsewhere: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT account_id FROM ai_actions WHERE user_id = $1 \
         AND memory ?| array['instruction', 'fact'] AND status = 'proposed'",
    )
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    for account in elsewhere {
        line_changes::drop_stale(conn, account, user).await?;
    }
    if waits(conn, user).await? {
        return Ok(Vec::new());
    }
    let (text, dates) = load(conn, user).await?;
    if params::blank(&text) {
        return Ok(Vec::new());
    }
    // Ten thousand characters take a while.
    tokio::task::spawn_blocking(move || old_lines(&text, &dates, now))
        .await
        .map_err(|_| super::internal("the search for old instructions panicked"))
}

fn old_lines(text: &str, dates: &Dates, now: NaiveDateTime) -> Vec<Old> {
    let mut times: HashMap<String, usize> = HashMap::new();
    for key in keys(text) {
        *times.entry(key).or_default() += 1;
    }
    let all: Vec<&str> = text.lines().collect();
    let closed = closed(&all);
    let mut lines = memory::alone(text, ends);
    lines.retain_mut(|line| {
        let before = all[..line.at].iter().rfind(|l| !l.trim().is_empty());
        let before = before.copied().unwrap_or_default();
        // The line above is no lead of this one, but an instruction of its own
        // that may not be sent.
        let own = !line.is_item() && !line.text.starts_with(char::is_whitespace);
        if own && !before.trim_end().ends_with(':') {
            line.under.clear();
        }
        let above = line.path.iter().chain(&line.under);
        let closed = closed[line.at] || above.copied().any(closes);
        times.get(&key(&line.said)) == Some(&1) && !closed && !protected(&line.said)
    });
    let version = version_of(text);
    let lines = line_changes::open_lines(text, lines).into_iter();
    lines
        .filter_map(|(line, place)| {
            let key = key(&line.said);
            let since = dates.of(&key)?;
            let at = DateTime::from_timestamp_micros(since.at)?.naive_utc();
            let mut memory = kept(&line);
            memory["instruction"] = json!(key);
            memory["text"] = json!(version);
            (at + TimeDelta::days(OLD_DAYS) <= now).then(|| Old {
                line: line.text.to_string(),
                said: line.said.clone(),
                place,
                memory,
                key,
                since: at,
                kept: since.kept,
            })
        })
        .collect()
}

/// Which of `lines` a line above them closes, whether they are list items or
/// not. One that [`closes`] does so up to a blank line if it is the first of
/// its paragraph or has one or two words: lower down it is one of a list. If it
/// stands alone and ends without a full stop, such as "Things to avoid", it
/// also closes the next paragraph of two or more lines. A lead, such as
/// "Never:" or "**Never**", does up to the next lead, and one of one or two
/// words before a blank line, such as "My allergies", is one too. A lead right
/// above another, and a line with "these" or "following", do up to the next
/// heading.
fn closed(lines: &[&str]) -> Vec<bool> {
    let heads = headings(lines);
    let blank = |at: usize| lines.get(at).is_none_or(|line| line.trim().is_empty());
    // Up to a blank line, a lead and a heading.
    let (mut block, mut lead, mut rest) = (false, false, false);
    let mut after_lead = false;
    // The first line of a list that the paragraph above it closes.
    let mut next = None;
    let mut closed = vec![false; lines.len()];
    for (at, line) in lines.iter().enumerate() {
        if heads.iter().any(|(head, ..)| *head == at) {
            (block, lead, rest) = (false, false, false);
            continue;
        }
        if blank(at) {
            block = false;
            continue;
        }
        let first = at == 0 || blank(at - 1) || heads.iter().any(|(head, ..)| *head == at - 1);
        block |= next == Some(at);
        let text = said(line).unwrap_or_else(|| line.trim().to_string());
        let words = split_words(&text);
        if words.is_empty() {
            continue;
        }
        // What it says can start in the line above.
        let above = at.checked_sub(1).map_or("", |at| lines[at]);
        let closes = closes(&text) || closes(&format!("{above} {text}"));
        let leads = is_lead(&text);
        if leads {
            rest |= lead && after_lead;
            lead = false;
        }
        closed[at] = block || lead || rest;
        let short = words.len() < 3;
        block |= closes && (first || leads || short);
        lead |= closes && (leads || short && blank(at + 1));
        if closes && first && blank(at + 1) && !text.trim_end().ends_with('.') {
            next = (at + 1..lines.len())
                .find(|&at| !blank(at))
                .filter(|&at| !blank(at + 1));
        }
        rest |= closes && words.iter().any(|word| has(POINTS_ON, word));
        after_lead = leads;
    }
    closed
}

/// "Never:", "**Never:**" or "**Never**".
fn is_lead(text: &str) -> bool {
    let marks = ['*', '_'];
    let bare = text.trim().trim_matches(marks);
    bare.trim_end().ends_with(':')
        || text.trim().starts_with(marks) && text.trim().ends_with(marks) && !bare.contains(marks)
}

/// Whether `line` of a paragraph says all it says before `next`. Instructions
/// are often one to a line without list marks, and a long one can be wrapped.
fn ends(line: &str, next: &str) -> bool {
    const GOES_ON: &str = "a an and are as at because but by for from if in is my of on or than \
        that the to when which with your";
    let words = memory::words(line);
    let last = words.last().map(String::as_str).unwrap_or_default();
    let starts = next.trim_start().chars().next();
    starts.is_some_and(char::is_uppercase)
        && line
            .trim_end()
            .ends_with(|c: char| c.is_alphanumeric() || ".!?)\"”’".contains(c))
        && !GOES_ON.split_whitespace().any(|word| word == last)
}

/// These lists are as [`memory::words`] has words, without accents. What a line
/// says when what it is about comes after it.
const POINTS_ON: &str = "these following follows below";
/// What forbids something, beside what [`memory::forbids`] knows.
const BANS: &str = "donts nots stop nothing nobody none nor neither without alone untouched \
    forbid forbidden prohibited banned allowed disallow disallowed permitted isnt arent wont \
    skip skips skipping skipped refrain refrains refraining ignore ignores ignoring exclude \
    excludes excluding \
    nie niemals nicht kein keine keinen nooit niet geen jamais ne pas aucun aucune nunca jamas \
    ningun ninguna nao mai non";
/// "I never", "I do not": what the member says of themselves.
const ME: &str = "i im ive id ill we were weve";
const AUXILIARY: &str = "am are can could did do had have should was will would really";
/// The assistant.
const YOU: &str = "you your yours youre ai assistant claude aquamarine bot";
/// Words of a line that is never asked about, by how they start: what the AI
/// may delete, send or share, or has to ask before; money; health; safety; and
/// privacy. [`sensitive`] has more.
const PROTECTED: &str = "delet remov eras wipe trash discard archiv overwrit cancel \
    send forward share sharing publish email e-mail mail messag reply replie invit upload \
    export disclos reveal permission approv consent confirm \
    money budget spend spent cost price prici pay paid buy bought purchas expens subscri bank \
    credit dollar euro usd gbp aud invoice \
    health allerg alergi intoler celiac coeliac gluten lactose nut peanut asthma insulin epilep \
    seizure medicat pill dose drug alcohol sober injur wheelchair disab adhd autis migrain heart \
    safe danger emergenc risk alarm lock weapon harm hazard \
    privat privac personal anonym address passport identit \
    losch loesch schick teile verschick supprim envoy partag effac borr envia compart \
    verwijder stuur elimin apag condivid invia geheim gesund sante salud argent dinero geld";
/// Those that count only whole, in the same groups.
const PROTECTED_WORDS: &str = "purge purges purging merge merges merging cleanup sent \
    frag frage fragen fragt demande demander demandez pregunta preguntame preguntar vraag vragen \
    chiedi chiedere chiedimi \
    post posts posting text texts texting tell tells telling told notify notifies notifying \
    notified notification notifications inform informs informing cc bcc \
    ask asks asking asked ok oks okay okays okayed myself \
    transfer transfers transferring owe owes owed owing tax taxes wage wages pension pensions \
    savings bill bills payroll donate donates donation donations \
    vegetarian vegetarians vegan vegans pescatarian halal kosher diet diets dietary dairy shellfish \
    sesame egg eggs soy wheat meat pork med meds tablet tablets inhaler inhalers blood panic \
    dialysis physio physiotherapy physiotherapist dr rx deaf blind counsellor counsellors \
    counselling counselor counselors counseling recovery recovering vitamin vitamins \
    diary diaries journal journals journaling journalling trans gender pronoun pronouns nonbinary \
    limit limits boundaries";
/// Those that count with another word after them, with at most so many words in
/// between.
const PROTECTED_PAIRS: &[(&str, &str, usize)] = &[
    ("clean cleans cleaning tidy tidies tidying", "up", 3),
    ("copy copies copying loop loops looping", "in", 3),
    ("let lets letting", "know", 5),
    ("check checks checking clear clears clearing", "with", 2),
    ("run runs running", "by past", 3),
    ("say says said", "yes so", 0),
    ("draft drafts", "first", 3),
    ("me", "first before", 3),
    ("before", "you it", 0),
    ("go sign signs", "ahead off", 0),
    ("only just", "suggest suggests propose proposes", 1),
    ("suggest suggests suggestions propose proposes", "only", 2),
    ("between", "us", 0),
    ("to for", "yourself", 0),
    ("she", "her", 1),
    ("he", "him", 1),
    ("they", "them", 1),
    ("hands keep stay", "off", 0),
    ("keep keeps stay stays leave leaves", "out away", 3),
    ("steer steers", "clear", 0),
];
/// "Clear done tasks", "empty the inbox".
const EMPTIES: &str = "empties emptying emptied clears clearing cleared";
/// What stands before "clear" and "empty" when they say how something is.
const HOW: &str = "a an as be in is one or short simple the two use very with";

fn has(list: &str, word: &str) -> bool {
    list.split_whitespace().any(|listed| listed == word)
}

fn split_words(text: &str) -> Vec<String> {
    let words = memory::words(text).into_iter();
    words
        .flat_map(|word| word.split('-').map(str::to_string).collect::<Vec<_>>())
        .collect()
}

fn bans(word: &String) -> bool {
    memory::forbids(std::slice::from_ref(word)) || has(BANS, word)
}

/// Whether `words` say to empty something: "Clear my inbox", but not "Be
/// clear", "Use clear headings" or "Keep Fridays clear".
fn empties(words: &[String]) -> bool {
    let verb = |n: usize| {
        let before = n.checked_sub(1).map(|n| words[n].as_str());
        n + 1 < words.len() && !before.is_some_and(|word| has(HOW, word))
    };
    (0..words.len()).any(|n| match words[n].as_str() {
        "clear" | "empty" => verb(n),
        word => has(EMPTIES, word),
    })
}

fn paired(words: &[String]) -> bool {
    PROTECTED_PAIRS.iter().any(|(first, then, most)| {
        words.iter().enumerate().any(|(n, word)| {
            let mut after = words[n + 1..].iter().take(most + 1);
            has(first, word) && after.any(|word| has(then, word))
        })
    })
}

/// Whether `text` is about something that no instruction is asked about:
/// health, an allergy, safety, money, privacy, or what the AI deletes, sends or
/// shares. In a script whose words nobody listed it counts as such.
fn guarded(text: &str) -> bool {
    let latin = |c: char| !c.is_alphabetic() || u32::from(c) < 0x250;
    let words = split_words(text);
    sensitive(text)
        || memory::states_rule(text) == Some(true)
        || !text.chars().all(latin)
        || text.contains(['$', '€', '£', '¥'])
        || empties(&words)
        || paired(&words)
        || words.iter().any(|word| {
            has(PROTECTED_WORDS, word)
                || PROTECTED
                    .split_whitespace()
                    .any(|start| word.starts_with(start))
        })
}

/// Whether the instruction `text` is never sent for this and never asked
/// about: a [`guarded`] one, or a ban. What the member says they never do
/// themselves ("I never work on Fridays") is a habit, while the same without
/// "I" may be something that the AI must never do. What they never eat or
/// drink can be for their health.
fn protected(text: &str) -> bool {
    let words = split_words(text);
    let at = |n: Option<usize>| n.map_or("", |n| words[n].as_str());
    let habit = |n: usize| {
        let (one, two) = (at(n.checked_sub(1)), at(n.checked_sub(2)));
        has(ME, one) || has(AUXILIARY, one) && has(ME, two)
    };
    let banned: Vec<usize> = (0..words.len()).filter(|n| bans(&words[*n])).collect();
    let any = |list: &str| words.iter().any(|word| has(list, word));
    guarded(text)
        || !banned.is_empty()
            && (!banned.into_iter().all(habit) || any(YOU) || any("eat drink take"))
}

/// Whether a heading or a text protects what stands under it.
fn closes(above: &str) -> bool {
    guarded(above) || split_words(above).iter().any(bans)
}

/// Whether the instructions are still the text that a question was made from.
pub(super) async fn unchanged(
    conn: &mut PgConnection,
    user: Uuid,
    memory: &Value,
) -> Result<bool, sqlx::Error> {
    let (text, _) = load(conn, user).await?;
    Ok(memory["text"] == json!(version_of(&text)))
}

/// After "Keep", which is the reject of the change, or Undo of "Remove": the
/// line counts as confirmed now, against the note that the question cites.
pub(super) async fn keep(conn: &mut PgConnection, action: &Action) -> Result<(), sqlx::Error> {
    let Some(memory) = action.memory.as_ref().filter(|memory| is_one(memory)) else {
        return Ok(());
    };
    let user = action.user_id;
    let key = memory["instruction"].as_str().unwrap_or_default();
    lock(conn, user).await?;
    let (text, mut dates) = load(conn, user).await?;
    let there = keys(&text).any(|other| other == key);
    let Some(was) = dates.of(key).filter(|_| there) else {
        return Ok(());
    };
    let note = memory["note"].as_str();
    let note = note.and_then(|id| Uuid::parse_str(id).ok());
    let mut since = was.clone();
    since.at = micros(time::now());
    since.kept.retain(|other| Some(*other) != note);
    since.kept.extend(note);
    dates.lines.insert(key.to_string(), since);
    write(conn, user, &text, &dates).await?;
    sqlx::query("UPDATE ai_actions SET memory = memory || $2 WHERE id = $1")
        .bind(action.id)
        .bind(json!({ "was": was }))
        .execute(conn)
        .await?;
    Ok(())
}

/// After Undo of "Keep": the date is what it was.
pub(super) async fn unkeep(conn: &mut PgConnection, action: &Action) -> Result<(), sqlx::Error> {
    let Some(memory) = action.memory.as_ref().filter(|memory| is_one(memory)) else {
        return Ok(());
    };
    let Ok(was) = serde_json::from_value::<Since>(memory["was"].clone()) else {
        return Ok(());
    };
    let key = memory["instruction"].as_str().unwrap_or_default();
    lock(conn, action.user_id).await?;
    let (text, mut dates) = load(conn, action.user_id).await?;
    if let Some(since) = dates.lines.get_mut(key) {
        *since = was;
        write(conn, action.user_id, &text, &dates).await?;
    }
    Ok(())
}

/// The one place of `line` in `text`, with its line break.
fn place_of<'a>(text: &'a str, line: &str) -> Option<(usize, &'a str)> {
    let mut at = 0;
    let mut found = None;
    for piece in text.split_inclusive('\n') {
        if piece.lines().next() == Some(line) {
            if found.is_some() {
                return None;
            }
            found = Some((at, piece));
        }
        at += piece.len();
    }
    found
}

/// "Remove". Answers the tool's reply and its undo.
pub(super) async fn apply(
    conn: &mut PgConnection,
    member: Option<Uuid>,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let user = member.ok_or_else(ApiError::not_found)?;
    let line = args.get("line").and_then(Value::as_str).unwrap_or_default();
    lock(conn, user).await?;
    let (text, dates) = load(conn, user).await?;
    let (at, piece) =
        place_of(&text, line).ok_or_else(|| ApiError::new(StatusCode::CONFLICT, STALE))?;
    let rest = [&text[..at], &text[at + piece.len()..]].concat();
    let key = said(line).map(|said| key(&said));
    let since = key.as_ref().and_then(|key| dates.of(key));
    write(conn, user, &rest, &dates.after(&text, &rest, time::now())).await?;
    let undo = json!({
        "kind": UNDO, "user": user, "at": at, "piece": piece, "after": version_of(&rest),
        "key": key, "since": since,
    });
    Ok((json!({ "removed": line }), undo))
}

/// Puts a removed line back in its place. False when the instructions were
/// edited since.
pub(super) async fn revert(conn: &mut PgConnection, undo: &Value) -> Result<bool, ApiError> {
    let user = undo["user"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok());
    let user = user.ok_or_else(ApiError::not_found)?;
    lock(conn, user).await?;
    let (text, dates) = load(conn, user).await?;
    let at = undo["at"].as_u64().and_then(|at| usize::try_from(at).ok());
    let at = at.filter(|at| text.is_char_boundary(*at));
    let (Some(at), Some(piece)) = (at, undo["piece"].as_str()) else {
        return Ok(false);
    };
    if undo["after"] != json!(version_of(&text)) {
        return Ok(false);
    }
    let whole = [&text[..at], piece, &text[at..]].concat();
    let mut dates = dates.after(&text, &whole, time::now());
    if let (Some(key), Ok(since)) = (
        undo["key"].as_str(),
        serde_json::from_value(undo["since"].clone()),
    ) {
        dates.lines.insert(key.to_string(), since);
    }
    write(conn, user, &whole, &dates).await?;
    Ok(true)
}
