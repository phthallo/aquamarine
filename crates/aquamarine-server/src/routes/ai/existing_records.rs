//! Whether an extension already has the record that a call to one of its add
//! tools would make. End-to-end encrypted records can't be read here, so
//! they are never compared.
use std::collections::HashSet;

use aquamarine_core::identity::{self, Kind, Record, Shared};
use aquamarine_core::own_collections;
use chrono::NaiveDateTime;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::extension_tools::Declared;
use super::toolbox::quoted;
use super::workspace::people_pages;
use crate::routes::extension_records::contains;
use crate::routes::extensions;
use crate::routes::identity::{RECORD_SHOWN, standing};
use crate::routes::tasks::fold;
use crate::{ApiError, encryption, params};

/// What a call adds to say that its record is not the one it was told of.
/// Never part of the record.
pub(super) const SEPARATE: &str = "separate";

const TITLES: &[&str] = &["name", "title"];
/// Other names one record goes by.
const ALIASES: &[&str] = &["nickname", "code"];
const ADDRESSES: &[&str] = &["source_url", "source", "url"];
/// Two records of one title are separate when these differ.
const OWNERS: &[&str] = &["person_id", "course_id", "tracker_id", "client"];
const DAYS: &[&str] = &["date", "post_at"];
/// What a record without a title is the only one for.
const PERIODS: &[&str] = &["week", "month"];
/// Words that don't tell two titles apart.
const SMALL_WORDS: &[&str] = &[
    "a", "an", "and", "at", "by", "for", "from", "in", "my", "of", "on", "or", "recipe", "the",
    "to", "with",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Likeness {
    Same,
    /// One title holds every word of the other.
    Similar,
}

pub(super) struct Existing {
    pub(super) id: Uuid,
    label: String,
    /// What it has in common with the new one when their names differ.
    shared: Option<String>,
    /// The tool that changes it, when the extension has one.
    update: Option<String>,
    extension: String,
    talk: bool,
}

/// Two interactions of one kind on one day are told apart by their times
/// instead of `separate`.
fn talk(declared: &Declared) -> bool {
    declared.install.extension_id == "people" && declared.collection() == "interactions"
}

fn compared(declared: &Declared) -> bool {
    declared.creates() && !declared.encrypted()
}

/// Adds `separate` to the schema of an add tool that takes it.
pub(super) fn offer_separate(declared: &Declared, schema: &mut Value) {
    if compared(declared) && !talk(declared) {
        schema["properties"][SEPARATE] = separate_schema();
    }
}

pub(super) fn separate_schema() -> Value {
    json!({ "type": "boolean", "description": "Only after an answer named a record like this one, and this is a different one: true." })
}

/// Whether the call says that its record is a separate one.
pub(super) fn separate(declared: &Declared, input: &Value) -> bool {
    compared(declared) && !talk(declared) && says_separate(input.get(SEPARATE))
}

pub(super) fn says_separate(said: Option<&Value>) -> bool {
    said.is_some_and(|said| params::to_s(said) == "true")
}

impl Existing {
    /// What the caller of an add tool is told instead of a second record.
    pub(super) fn answer(&self) -> String {
        let Self {
            id,
            label,
            shared,
            extension,
            ..
        } = self;
        if let Some(shared) = shared {
            let same = match &self.update {
                Some(tool) => format!("only if they are, call {tool} with that id instead"),
                None => "if they are, leave it as it is".into(),
            };
            return format!(
                "{extension} has {label}, id {id}, under a different name but with the same \
                 {shared}. Two can share that, so the new one was not added yet: are they the \
                 same? If not, call again with `{SEPARATE}` true. Don't change {label} unless you \
                 know that they are the same: {same}."
            );
        }
        let correct = match &self.update {
            Some(tool) => format!("To correct it or add to it, call {tool} with that id."),
            None => "Leave it as it is.".into(),
        };
        format!(
            "{extension} already has {label}, id {id}. Nothing changed. {correct} {}",
            how_separate(self.talk)
        )
    }

    /// Why a waiting add can't be accepted.
    pub(super) fn refusal(&self) -> String {
        format!("{} already has this one: {}.", self.extension, self.label)
    }
}

fn how_separate(talk: bool) -> &'static str {
    if talk {
        "If this was a separate one, both need a `time`, and the times differ."
    } else {
        "If this is a different one, call again with `separate` true."
    }
}

/// A call of one tool that still waits for the member.
#[derive(sqlx::FromRow)]
pub(super) struct Proposed {
    id: Uuid,
    pub(super) arguments: Value,
    summary: String,
    run: Option<Uuid>,
    conversation: Option<Uuid>,
    workflow: Option<Uuid>,
}

pub(super) async fn proposed(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    tool: &str,
) -> Result<Vec<Proposed>, ApiError> {
    let mut found: Vec<Proposed> = sqlx::query_as(
        "SELECT a.id, a.arguments, a.summary, a.ai_run_id AS run, \
         r.conversation_id AS conversation, r.workflow_id AS workflow FROM ai_actions a \
         LEFT JOIN ai_runs r ON r.id = a.ai_run_id WHERE a.account_id = $1 AND a.user_id = $2 \
         AND a.status = 'proposed' AND a.tool = $3 AND a.remote_mcp_server_id IS NULL \
         ORDER BY a.created_at, a.id",
    )
    .bind(account)
    .bind(user)
    .bind(tool)
    .fetch_all(&mut *conn)
    .await?;
    if !found.is_empty() {
        let merges = standing(conn, account).await?;
        for change in &mut found {
            merges.follow("", &mut change.arguments);
        }
    }
    Ok(found)
}

/// What an add does when the same one waits for the member.
pub(super) enum Waiting {
    /// Another conversation or workflow, or this run, proposed it: what the
    /// caller is told.
    Keep(String),
    /// Earlier runs of this conversation or workflow did: the changes the
    /// new one replaces.
    Replace(Vec<Uuid>),
}

/// `corrected` is the waiting change this call replaces in any case.
pub(super) async fn waiting(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    (run, conversation, workflow): (Uuid, Uuid, Option<Uuid>),
    declared: &Declared,
    args: &Map<String, Value>,
    corrected: Option<Uuid>,
) -> Result<Waiting, ApiError> {
    let mut earlier = Vec::new();
    if !compared(declared) {
        return Ok(Waiting::Replace(earlier));
    }
    let new = followed(conn, account, args).await?;
    for change in proposed(conn, account, user, &declared.name).await? {
        if Some(change.id) == corrected
            || likeness(declared, &change.arguments, &new) != Some(Likeness::Same)
        {
            continue;
        }
        let ours = change.run != Some(run)
            && (change.conversation == Some(conversation)
                || (workflow.is_some() && change.workflow == workflow));
        if !ours {
            let of = (run, conversation);
            let withheld = !super::agent::withheld_words(conn, account, of, &[change.id])
                .await?
                .is_empty();
            let named = if withheld {
                change.id.to_string()
            } else {
                change.summary
            };
            return Ok(Waiting::Keep(format!(
                "The change {named} already waits for the user to accept it. Nothing changed; don't \
                 make it again. {}",
                how_separate(talk(declared))
            )));
        }
        earlier.push(change.id);
    }
    Ok(Waiting::Replace(earlier))
}

/// The record `declared` with `args` would add again: the same one, or else
/// one with a similar title.
pub(super) async fn find(
    conn: &mut PgConnection,
    account: Uuid,
    declared: &Declared,
    args: &Map<String, Value>,
) -> Result<Option<Existing>, ApiError> {
    if !compared(declared) {
        return Ok(None);
    }
    let args = &followed(conn, account, args).await?;
    let collection = declared.collection();
    let of = (declared.install.extension_id.as_str(), collection.as_str());
    let saved = readable(conn, account, of, None).await?;
    if let Some(same) = best(declared, &saved, args, Likeness::Same) {
        return Ok(Some(same));
    }
    let kind = match of {
        ("people", "people") => Some(Kind::Person),
        ("entities", "entities") => Some(Kind::Entity),
        _ => None,
    };
    if let Some(kind) = kind {
        let entities = match kind {
            Kind::Person => readable(conn, account, ("entities", "entities"), None).await?,
            Kind::Entity => Vec::new(),
        };
        if let Some((shared, (id, data))) = suggested(kind, &saved, &entities, args) {
            return Ok(Some(Existing {
                shared: match shared {
                    Shared::FullName => None,
                    Shared::Email(email) => Some(format!("email address {}", quoted(&email))),
                    Shared::GithubName(name) => Some(format!("GitHub name {}", quoted(&name))),
                },
                ..existing(declared, *id, data)
            }));
        }
    }
    Ok(best(declared, &saved, args, Likeness::Similar))
}

/// The saved record that shares a detail with the one of `args` that few
/// others have: a full name before the rest.
fn suggested<'a>(
    kind: Kind,
    saved: &'a [(Uuid, Value)],
    entities: &[(Uuid, Value)],
    new: &Value,
) -> Option<(Shared, &'a (Uuid, Value))> {
    let ignored = match kind {
        Kind::Person => {
            let people = saved.iter().map(|(_, data)| data).chain([new]);
            identity::shared_addresses(people, entities.iter().map(|(_, data)| data))
        }
        Kind::Entity => HashSet::new(),
    };
    let new = Record { id: "", data: new };
    let mut found = saved.iter().filter_map(|record| {
        let id = record.0.to_string();
        let data = &record.1;
        let shared = identity::may_be_same(kind, Record { id: &id, data }, new, &ignored)?;
        Some((shared, record))
    });
    let first = found.next()?;
    if first.0 == Shared::FullName {
        return Some(first);
    }
    Some(
        found
            .find(|(shared, _)| *shared == Shared::FullName)
            .unwrap_or(first),
    )
}

/// The record added since the waiting change `action` was proposed that is
/// the one `declared` with `args` would add. One that was there before, or
/// that an earlier proposal of the same member made, was named to the
/// assistant, which said that this one is separate.
pub(super) async fn added_since(
    conn: &mut PgConnection,
    account: Uuid,
    declared: &Declared,
    args: &Map<String, Value>,
    action: Uuid,
) -> Result<Option<Existing>, ApiError> {
    if !compared(declared) {
        return Ok(None);
    }
    let args = &followed(conn, account, args).await?;
    let collection = declared.collection();
    let of = (declared.install.extension_id.as_str(), collection.as_str());
    let mut saved = readable(conn, account, of, None).await?;
    if !talk(declared) {
        let since: HashSet<Uuid> = sqlx::query_scalar(
            "SELECT r.id FROM extension_records r JOIN ai_actions a ON a.id = $4 \
             WHERE r.account_id = $1 AND r.extension_id = $2 AND r.collection = $3 \
             AND r.created_at >= a.created_at AND NOT EXISTS (SELECT 1 FROM ai_actions e \
               WHERE e.account_id = $1 AND e.user_id = a.user_id AND e.tool = a.tool \
               AND e.created_at < a.created_at AND e.result ->> 'id' = r.id::text)",
        )
        .bind(account)
        .bind(of.0)
        .bind(of.1)
        .bind(action)
        .fetch_all(&mut *conn)
        .await?
        .into_iter()
        .collect();
        saved.retain(|(id, _)| since.contains(id));
    }
    Ok(best(declared, &saved, args, Likeness::Same))
}

fn best(
    declared: &Declared,
    saved: &[(Uuid, Value)],
    new: &Value,
    wanted: Likeness,
) -> Option<Existing> {
    let mut alike = saved
        .iter()
        .filter(|(_, data)| likeness(declared, data, new) == Some(wanted));
    let own = |data: &Value| title(data).map(squashed);
    // One of that very name before one that only goes by it.
    let named = alike.clone().find(|(_, data)| own(data) == own(new));
    let (id, data) = named.or_else(|| alike.next())?;
    Some(existing(declared, *id, data))
}

fn existing(declared: &Declared, id: Uuid, data: &Value) -> Existing {
    let label = ["name", "title", "summary", "kind", "front", "reason"]
        .iter()
        .chain(PERIODS)
        .find_map(|key| text(data, key))
        .map_or("a record like this".into(), quoted);
    Existing {
        id,
        label,
        shared: None,
        update: declared.updated_by(),
        extension: declared.install.name.clone(),
        talk: talk(declared),
    }
}

/// How alike the records `declared` would make of two calls are.
fn likeness(declared: &Declared, a: &Value, b: &Value) -> Option<Likeness> {
    if talk(declared) {
        people_pages::same_talk(a, b).then_some(Likeness::Same)
    } else {
        alike(a, b)
    }
}

/// What a call to an add tool sends, with its links followed as those of the
/// saved records are.
async fn followed(
    conn: &mut PgConnection,
    account: Uuid,
    args: &Map<String, Value>,
) -> Result<Value, sqlx::Error> {
    let mut args = Value::Object(args.clone());
    standing(conn, account).await?.follow("", &mut args);
    Ok(args)
}

/// The records of a collection the server can read and no merge hides, oldest
/// first, with their links followed; with `since`, those saved from then on.
pub(crate) async fn readable(
    conn: &mut PgConnection,
    account: Uuid,
    (extension, collection): (&str, &str),
    since: Option<NaiveDateTime>,
) -> Result<Vec<(Uuid, Value)>, ApiError> {
    let rows: Vec<(Uuid, Option<String>)> = sqlx::query_as(&format!(
        "SELECT id, data FROM extension_records WHERE account_id = $1 AND extension_id = $2 \
         AND collection = $3 AND (ciphertext IS NULL OR ciphertext = '') AND {RECORD_SHOWN} \
         AND ($4::timestamp IS NULL OR updated_at >= $4) ORDER BY created_at, id"
    ))
    .bind(account)
    .bind(extension)
    .bind(collection)
    .bind(since)
    .fetch_all(&mut *conn)
    .await?;
    let merges = standing(conn, account).await?;
    let key = encryption::key()?;
    let own = match own_collections::own(extension) {
        true => extensions::find(conn, account, extension).await?,
        false => None,
    };
    Ok(rows
        .into_iter()
        .filter_map(|(id, data)| {
            let clear = key.decrypt(&data?).ok()?;
            let mut data = serde_json::from_str(&clear).ok()?;
            if let Some(install) = &own {
                install.hide_removed(collection, &mut data);
            }
            merges.follow(&id.to_string(), &mut data);
            Some((id, data))
        })
        .collect())
}

fn text<'a>(data: &'a Value, field: &str) -> Option<&'a str> {
    data[field]
        .as_str()
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

fn title(data: &Value) -> Option<&str> {
    TITLES.iter().find_map(|field| text(data, field))
}

fn alike(saved: &Value, new: &Value) -> Option<Likeness> {
    let agree = |field: &&str| match (&saved[*field], &new[*field]) {
        (Value::Array(a), Value::Array(b)) => {
            a.is_empty() || b.is_empty() || a.iter().any(|v| b.contains(v))
        }
        (a, b) => !params::present(a) || !params::present(b) || a == b,
    };
    if !OWNERS.iter().chain(DAYS).all(agree) {
        return None;
    }
    if identified(saved, new) {
        return Some(Likeness::Same);
    }
    let (Some(ours), Some(theirs)) = (title(saved), title(new)) else {
        return untitled(saved, new).then_some(Likeness::Same);
    };
    let aliases = |data| -> Vec<String> {
        ALIASES
            .iter()
            .filter_map(|field| text(data, field))
            .chain(identity::other_names(data))
            .map(squashed)
            .collect()
    };
    let (known, given) = (aliases(saved), aliases(new));
    let (our_title, their_title) = (squashed(ours), squashed(theirs));
    if our_title == their_title || known.contains(&their_title) || given.contains(&our_title) {
        return Some(Likeness::Same);
    }
    (known.iter().any(|name| given.contains(name)) || similar_titles(ours, theirs))
        .then_some(Likeness::Similar)
}

/// Whether one title holds every word of the other, but for small words.
pub(crate) fn similar_titles(a: &str, b: &str) -> bool {
    let (a, b) = (words(a), words(b));
    within(&a, &b) || within(&b, &a)
}

/// Whether both have the same DOI, ISBN or address.
fn identified(a: &Value, b: &Value) -> bool {
    let shared = |field: &str, form: fn(&str) -> String| match (text(a, field), text(b, field)) {
        (Some(a), Some(b)) => form(a) == form(b) && !form(a).is_empty(),
        _ => false,
    };
    shared("doi", doi) || shared("isbn", isbn) || ADDRESSES.iter().any(|f| shared(f, address))
}

/// Whether two records without a title are for one week or month, or the
/// new one says nothing that the saved one doesn't.
fn untitled(saved: &Value, new: &Value) -> bool {
    let mut given = new.as_object().cloned().unwrap_or_default();
    given.retain(|key, value| key != "id" && key != "tags" && params::present(value));
    PERIODS
        .iter()
        .any(|field| text(saved, field).is_some() && text(saved, field) == text(new, field))
        || (!given.is_empty() && contains(saved, &Value::Object(given)))
}

/// `+` and `#` count as letters, so C, C++ and C# differ.
fn letter(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '+' | '#')
}

fn plain(text: &str) -> String {
    fold(text).replace(['\'', '’'], "").replace('&', " and ")
}

/// The letters and digits of a name, or all of a name that has none.
pub(crate) fn squashed(text: &str) -> String {
    let letters: String = plain(text).chars().filter(|c| letter(*c)).collect();
    if letters.is_empty() {
        text.to_string()
    } else {
        letters
    }
}

/// The words of a title, each without a plural "s".
fn words(text: &str) -> Vec<String> {
    fn singular(word: &str) -> &str {
        match word.strip_suffix('s') {
            Some(one) if one.len() > 2 && !one.ends_with('s') => one,
            _ => word,
        }
    }
    plain(text)
        .split(|c: char| !letter(c))
        .map(singular)
        .filter(|word| !word.is_empty() && !SMALL_WORDS.contains(word))
        .map(str::to_string)
        .collect()
}

/// Whether `long` has every word of `short`, however those are spaced. A
/// number that only `long` has makes it another one, as in "Physics 2".
fn within(short: &[String], long: &[String]) -> bool {
    let number = |word: &String| word.chars().any(char::is_numeric);
    if short.is_empty() {
        return false;
    }
    if short.iter().all(|word| long.contains(word)) {
        return !long
            .iter()
            .any(|word| !short.contains(word) && number(word));
    }
    let joined = short.concat();
    (0..long.len()).any(|from| {
        (from + 1..=long.len()).any(|to| {
            long[from..to].concat() == joined && !long[..from].iter().chain(&long[to..]).any(number)
        })
    })
}

fn address(text: &str) -> String {
    let text = text.to_lowercase();
    let text = text.split('#').next().unwrap_or_default();
    let text = text.split_once("://").map_or(text, |(_, rest)| rest);
    let text = text.strip_prefix("www.").unwrap_or(text);
    text.trim_end_matches('/').to_string()
}

fn doi(text: &str) -> String {
    let text = text.to_lowercase();
    // Every DOI starts with "10.", after "doi:" or a resolver's address.
    text.find("10.")
        .map_or(text.as_str(), |at| &text[at..])
        .to_string()
}

/// An ISBN's nine digits that its 10 and 13 digit forms share, or all of
/// one that has neither length.
fn isbn(text: &str) -> String {
    let digits: String = text
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == 'x')
        .collect();
    match digits.len() {
        10 => digits[..9].to_string(),
        13 if digits.starts_with("978") => digits[3..12].to_string(),
        _ => digits,
    }
}

#[cfg(test)]
mod tests {
    use super::Likeness::{Same, Similar};
    use super::*;

    #[test]
    fn titles_are_similar_when_one_has_the_words_of_the_other() {
        for (a, b, wanted) in [
            ("Send the slides", "Send slides to Ana", true),
            ("Call the city office", "call the city office.", true),
            ("Call the city office", "Send the slides", false),
            ("Call Ana", "Call Lee", false),
            ("Order chairs", "Order 5 chairs", false),
        ] {
            assert_eq!(similar_titles(a, b), wanted, "{a:?} {b:?}");
        }
    }

    #[test]
    fn records_are_alike_by_name_address_and_owner() {
        let name = |name: &str| json!({ "name": name });
        let title = |title: &str| json!({ "title": title });
        let hosting = "Fly.io hosting for the sign-up site";
        let dumplings = "Nan's pork and cabbage dumplings";
        for (saved, new, expected) in [
            (name("Fly.io"), name("fly io"), Some(Same)),
            (name("Fly.io"), name("  FLY.IO "), Some(Same)),
            (name("Café Zoë"), name("cafe zoe"), Some(Same)),
            (name("Salt & Straw"), name("Salt and Straw"), Some(Same)),
            (name("Maya's Diner"), name("Mayas diner"), Some(Same)),
            (name("🍞"), name("🍞"), Some(Same)),
            (name("🍞"), name("🥐"), None),
            (name(hosting), name("Fly.io"), Some(Similar)),
            (name(hosting), name("Flyio"), Some(Similar)),
            (name(hosting), name("fly io sign up site"), Some(Similar)),
            (name("Fly.io"), name(hosting), Some(Similar)),
            (name("Banana bread"), name("Bread"), Some(Similar)),
            (name(dumplings), name("Nan's dumplings"), Some(Similar)),
            (name(dumplings), name("nans dumpling recipe"), Some(Similar)),
            (name(dumplings), name("Nan's cabbage soup"), None),
            (name("Physics"), name("Physics 2"), None),
            (name("C"), name("C++"), None),
            (name("The Bank"), name("The Gym"), None),
            (name("Sam Ito"), name("Sam Lee"), None),
            (name("Maya Chen"), name("Maya"), Some(Similar)),
            (
                json!({ "name": "Samantha Ito", "nickname": "Sam" }),
                name("sam"),
                Some(Same),
            ),
            (
                name("Sam"),
                json!({ "name": "Samantha Ito", "nickname": "Sam" }),
                Some(Same),
            ),
            (
                json!({ "name": "Samantha Ito", "nickname": "Sam" }),
                json!({ "name": "Samuel Lee", "nickname": "Sam" }),
                Some(Similar),
            ),
            (
                json!({ "name": "Ana Bell", "other_names": ["Ana Ruiz", "\u{623}\u{646}\u{627}"] }),
                name("ana ruiz"),
                Some(Same),
            ),
            (
                name("\u{623}\u{646}\u{627}"),
                json!({ "name": "Ana Bell", "other_names": ["Ana Ruiz", "\u{623}\u{646}\u{627}"] }),
                Some(Same),
            ),
            (
                json!({ "name": "Ana Bell", "other_names": ["Ana Ruiz"] }),
                json!({ "name": "Ana Cole", "other_names": ["Ana Ruiz"] }),
                Some(Similar),
            ),
            (
                json!({ "name": "Ana Bell", "other_names": ["", "Ana Ruiz"] }),
                name("Ana Reiz"),
                None,
            ),
            (
                json!({ "name": "Programming Fundamentals", "code": "COMP1511" }),
                name("comp 1511"),
                Some(Same),
            ),
            (
                json!({ "name": "Soup", "source_url": "https://www.example.com/soup/" }),
                json!({ "name": "Leek dinner", "source_url": "http://example.com/soup#top" }),
                Some(Same),
            ),
            (
                json!({ "title": "Attention", "doi": "10.1000/XYZ" }),
                json!({ "title": "A paper", "doi": "https://doi.org/10.1000/xyz" }),
                Some(Same),
            ),
            (
                json!({ "title": "Dune", "isbn": "978-0-441-17271-9" }),
                json!({ "title": "The novel", "isbn": "0441172717" }),
                Some(Same),
            ),
            (
                json!({ "title": "Quiz 1", "course_id": "a" }),
                json!({ "title": "Quiz 1", "course_id": "b" }),
                None,
            ),
            (
                json!({ "title": "Portrait", "client": ["people/a"] }),
                json!({ "title": "Portrait", "client": ["people/b"] }),
                None,
            ),
            (
                json!({ "title": "Book", "person_id": "a", "date": "2025-12-25" }),
                json!({ "title": "Book", "person_id": "a", "date": "2026-12-25" }),
                None,
            ),
            (title("  "), title("  "), None),
            (json!({}), json!({}), None),
            (
                json!({ "front": "{{c1::a}} {{c2::b}}", "cloze": 1 }),
                json!({ "front": "{{c1::a}} {{c2::b}}", "cloze": 2 }),
                None,
            ),
            (
                json!({ "person_id": "a", "amount": 20, "reason": "Lunch", "settled": false }),
                json!({ "person_id": "a", "amount": 20, "reason": "Lunch" }),
                Some(Same),
            ),
            (
                json!({ "week": "2026-12-21", "page_id": "a" }),
                json!({ "week": "2026-12-21", "page_id": "b" }),
                Some(Same),
            ),
        ] {
            assert_eq!(alike(&saved, &new), expected, "{saved} and {new}");
        }
    }
}
