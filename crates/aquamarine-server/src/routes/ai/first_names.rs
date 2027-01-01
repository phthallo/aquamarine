//! Whether a change to a person's record is sure of who is meant. A first name
//! alone can be another person's, so a change found by one waits for the
//! member, until they accepted one for the same person by the same name.
use std::collections::{BTreeMap, HashMap, HashSet};

use aquamarine_core::identity::{self as names, Merges};
use aquamarine_core::people::fold;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::written::strings;
use crate::routes::identity::{RECORD_SHOWN, standing};
use crate::{ApiError, encryption};

/// Starts the `wait_reason` of each change that waits for this. The names as
/// they were written follow, each in “”, which [`accepted`] reads again.
const REASON: &str = "Written without a full name";
/// The reason where People is encrypted and only a device can read the name.
const SEALED_REASON: &str = "The server can't read who this is";
/// The fields of a People record that name the people it is about.
const ABOUT: [&str; 3] = ["person_id", "person_ids", "with_ids"];
/// The fewest letters of a short form: "Sam" of Samantha.
const SHORTEST: usize = 3;
/// How many accepted changes are looked through, newest first.
const LOOKED_THROUGH: i64 = 200;

struct Person {
    /// Names that say who it is: the whole name, its first and last word, and
    /// the other names saved.
    full: Vec<String>,
    /// The words of the name and of the nickname, a likelier one first.
    parts: Vec<String>,
    first: String,
    emails: Vec<String>,
}

#[derive(Debug, PartialEq)]
enum Named {
    Fully,
    /// By this word of the text.
    Shortly(String),
    Not,
}

/// A text to look for names in.
struct Text<'a> {
    raw: &'a str,
    lower: String,
    /// Its words with a space around each.
    words: String,
    /// Its letters without spaces, for scripts that write none.
    joined: String,
}

fn words_of(text: &str) -> Vec<String> {
    fold(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(String::from)
        .collect()
}

/// Whether `word` is of a script without capitals, where words can be written
/// together: "田中太郎さん" holds 田中太郎.
fn uncased(word: &str) -> bool {
    word.chars()
        .any(|c| c.is_alphabetic() && !c.is_lowercase() && !c.is_uppercase())
}

impl<'a> Text<'a> {
    fn new(raw: &'a str) -> Self {
        let words = words_of(raw);
        Self {
            raw,
            lower: raw.to_lowercase(),
            joined: words.concat(),
            words: format!(" {} ", words.join(" ")),
        }
    }

    /// Whether it has `name`, whose words [`words_of`] gave, as whole words.
    fn has(&self, name: &str) -> bool {
        match uncased(name) {
            true => self.joined.contains(&name.replace(' ', "")),
            false => self.words.contains(&format!(" {name} ")),
        }
    }

    fn has_email(&self, email: &str) -> bool {
        let part = |c: char| c.is_alphanumeric() || "._%+-@".contains(c);
        self.lower
            .split(|c| !part(c))
            .any(|word| word.trim_matches('.') == email)
    }

    /// Whether it links the record `id`.
    fn links(&self, id: Uuid) -> bool {
        self.lower.contains(&format!("people/{id}"))
    }

    /// `word` as the text writes it.
    fn written(&self, word: &str) -> String {
        let found = self
            .raw
            .split(|c: char| !c.is_alphanumeric())
            .find(|raw| fold(raw) == word);
        found.unwrap_or(word).to_string()
    }
}

impl Person {
    fn new(data: &Value) -> Self {
        let text = |field: &str| words_of(data[field].as_str().unwrap_or_default());
        let (name, nickname) = (text("name"), text("nickname"));
        let mut full = vec![name.join(" ")];
        if let [first, _, .., last] = &name[..] {
            full.push(format!("{first} {last}"));
        }
        full.extend(names::other_names(data).map(|name| words_of(name).join(" ")));
        full.retain(|name| !name.is_empty());
        let contacts = data["contacts"].as_array().into_iter().flatten();
        let emails = contacts
            .filter(|contact| contact["type"] == "email")
            .filter_map(|contact| contact["value"].as_str())
            .map(|email| email.trim().to_lowercase())
            .filter(|email| email.contains('@'))
            .collect();
        Self {
            first: name.first().cloned().unwrap_or_default(),
            parts: name.into_iter().chain(nickname).collect(),
            full,
            emails,
        }
    }

    /// Whether `word` of a text can be short for the name.
    fn fits(&self, word: &str) -> bool {
        self.parts.iter().any(|part| part == word)
            || word.chars().count() >= SHORTEST && self.first.starts_with(word)
    }

    fn named_in(&self, id: Uuid, text: &Text) -> Named {
        if text.links(id)
            || self.full.iter().any(|name| text.has(name))
            || self.emails.iter().any(|email| text.has_email(email))
        {
            return Named::Fully;
        }
        let whole = self.parts.iter().find(|part| text.has(part)).cloned();
        let short = || {
            let mut words = text.words.split_whitespace();
            words.find(|word| self.fits(word)).map(String::from)
        };
        // "田中" of 田中太郎, which no space sets apart.
        let start = || {
            let first: Vec<char> = self.first.chars().collect();
            (2..first.len())
                .rev()
                .map(|len| first[..len].iter().collect::<String>())
                .find(|start| uncased(start) && text.has(start))
        };
        match whole.or_else(short).or_else(start) {
            Some(word) => Named::Shortly(text.written(&word)),
            None => Named::Not,
        }
    }
}

/// Who was named in what a run that nobody watches has read, apart from
/// People itself, which has everybody's full name. No text is kept.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Heard {
    fully: HashSet<Uuid>,
    shortly: BTreeMap<Uuid, String>,
    /// It read something that could have named somebody.
    pub(super) read: bool,
}

impl Heard {
    pub(super) async fn add(
        &mut self,
        conn: &mut PgConnection,
        account: Uuid,
        text: &str,
    ) -> Result<(), ApiError> {
        let merges = standing(conn, account).await?;
        let text = merges.follow_text(text);
        let text = Text::new(&text);
        for (id, person) in saved(conn, account, None).await? {
            match person.map(|person| person.named_in(id, &text)) {
                Some(Named::Fully) => {
                    self.fully.insert(id);
                }
                Some(Named::Shortly(word)) => {
                    self.shortly.entry(id).or_insert(word);
                }
                Some(Named::Not) | None => {}
            }
        }
        Ok(())
    }
}

/// The text of a message or a tool result, for [`Heard::add`].
pub(super) fn text_in(value: &Value) -> String {
    let mut all = Vec::new();
    strings(value, &mut all);
    all.join("\n")
}

/// What a run that nobody watches was given: its instructions, or what started
/// it, with what a device sent.
pub(super) async fn given(conn: &mut PgConnection, run: Uuid) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT prompt FROM ai_runs WHERE id = $1")
        .bind(run)
        .fetch_one(conn)
        .await
}

/// `text` without the people that a device sent, each with a full name that
/// doesn't say whom a note means.
fn without_people(text: &str) -> String {
    let mut parts = text.split("<person id=");
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        out.push_str(part.split_once("</person>").map_or("", |(_, rest)| rest));
    }
    out
}

/// What the member wrote in a conversation up to the run `run`, answers they
/// picked included.
pub(super) async fn wrote(conn: &mut PgConnection, run: Uuid) -> Result<String, sqlx::Error> {
    let prompts: Vec<String> = sqlx::query_scalar(
        "SELECT r.prompt FROM ai_runs r JOIN ai_runs now ON now.id = $1 \
         WHERE r.conversation_id = now.conversation_id AND r.user_id = now.user_id \
         AND r.created_at <= now.created_at AND r.workflow_id IS NULL \
         AND NOT r.context ?| ARRAY['unattended', 'browser'] ORDER BY r.created_at, r.id",
    )
    .bind(run)
    .fetch_all(conn)
    .await?;
    Ok(prompts.join("\n"))
}

/// Why a change with `args`, of one of People's tools, waits for the member:
/// `text`, which they or their workflow wrote, and what the run `heard` name
/// somebody it is about by less than a full name. `heard` is only for a run
/// that nobody watches: one that read nothing didn't get the person by a name.
pub(super) async fn doubt(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    args: &Map<String, Value>,
    text: &str,
    heard: Option<&Heard>,
) -> Result<Option<String>, ApiError> {
    let merges = standing(conn, account).await?;
    let about = about(conn, account, &merges, args).await?;
    if about.is_empty() {
        return Ok(None);
    }
    let text = without_people(text);
    let text = merges.follow_text(&text);
    let text = Text::new(&text);
    let mut doubted = false;
    let mut sealed = false;
    let mut words: Vec<String> = Vec::new();
    for (id, person) in saved(conn, account, Some(&about)).await? {
        let Some(person) = person else {
            sealed = true;
            continue;
        };
        let named = match (person.named_in(id, &text), heard) {
            (Named::Fully, _) => Named::Fully,
            (_, Some(heard)) if heard.fully.contains(&id) => Named::Fully,
            (Named::Not, Some(heard)) => match heard.shortly.get(&id) {
                Some(word) => Named::Shortly(word.clone()),
                None if heard.read => Named::Not,
                None => Named::Fully,
            },
            (named, _) => named,
        };
        match named {
            Named::Fully => {}
            Named::Shortly(word) => {
                if !accepted(conn, (account, user), &merges, id, &word).await? {
                    doubted = true;
                    words.push(format!("“{word}”"));
                }
            }
            Named::Not => doubted = true,
        }
    }
    words.dedup();
    Ok(match (doubted, words.is_empty()) {
        (true, false) => Some(format!("{REASON}: {}", words.join(", "))),
        (true, true) => Some(REASON.to_string()),
        (false, _) => sealed.then(|| SEALED_REASON.to_string()),
    })
}

/// Takes the written names out of the reasons of `account`'s changes.
pub(crate) async fn forget_words(conn: &mut PgConnection, account: Uuid) -> Result<(), ApiError> {
    sqlx::query(
        "UPDATE ai_actions SET wait_reason = $2 \
         WHERE account_id = $1 AND starts_with(wait_reason, $2 || ': ')",
    )
    .bind(account)
    .bind(REASON)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Whether the member accepted a change to the person `id` that waited as
/// `word` named them, and none to another person whom it fits.
async fn accepted(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    merges: &Merges,
    id: Uuid,
    word: &str,
) -> Result<bool, ApiError> {
    let changes: Vec<(String, Value)> = sqlx::query_as(
        "SELECT wait_reason, arguments FROM ai_actions WHERE account_id = $1 AND user_id = $2 \
         AND status = 'applied' AND tool LIKE 'people\\_%' AND starts_with(wait_reason, $3) \
         ORDER BY created_at DESC LIMIT $4",
    )
    .bind(account)
    .bind(user)
    .bind(REASON)
    .bind(LOOKED_THROUGH)
    .fetch_all(&mut *conn)
    .await?;
    let word = fold(word);
    let quoted = format!("“{word}”");
    let mut ids: HashSet<Uuid> = HashSet::new();
    for (reason, args) in changes {
        if fold(&reason).contains(&quoted)
            && let Some(args) = args.as_object()
        {
            ids.extend(about(conn, account, merges, args).await?);
        }
    }
    if !ids.remove(&id) {
        return Ok(false);
    }
    let others: Vec<Uuid> = ids.into_iter().collect();
    let others = saved(conn, account, Some(&others)).await?;
    Ok(!others
        .values()
        .any(|other| other.as_ref().is_none_or(|other| other.fits(&word))))
}

/// The people that a change with `args` is about: the person it changes, or
/// those of the interaction, gift or debt as it is and as it will be.
async fn about(
    conn: &mut PgConnection,
    account: Uuid,
    merges: &Merges,
    args: &Map<String, Value>,
) -> Result<Vec<Uuid>, ApiError> {
    let id = |value: &Value| Uuid::parse_str(value.as_str()?.trim()).ok();
    let mut found = Vec::new();
    let mut add = |data: &Map<String, Value>| {
        for value in ABOUT.iter().filter_map(|field| data.get(*field)) {
            match value {
                Value::Array(items) => found.extend(items.iter().filter_map(id)),
                one => found.extend(id(one)),
            }
        }
    };
    add(args);
    if let Some(record) = args.get("id").and_then(id) {
        let row: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT collection, data FROM extension_records \
             WHERE account_id = $1 AND extension_id = 'people' AND id = $2",
        )
        .bind(account)
        .bind(record)
        .fetch_optional(&mut *conn)
        .await?;
        match row {
            Some((collection, _)) if collection == "people" => found.push(record),
            Some((_, data)) => {
                if let Some(Value::Object(data)) = opened(data)? {
                    add(&data);
                }
            }
            None => {}
        }
    }
    for id in &mut found {
        *id = merges.kept(&id.to_string()).parse().unwrap_or(*id);
    }
    found.sort_unstable();
    found.dedup();
    Ok(found)
}

fn opened(data: Option<String>) -> Result<Option<Value>, ApiError> {
    let key = encryption::key()?;
    let clear = data
        .filter(|data| !data.is_empty())
        .and_then(|data| key.decrypt(&data).ok());
    Ok(clear.and_then(|clear| serde_json::from_str(&clear).ok()))
}

/// The people in People, or those of `ids`, each without a name when the
/// server can't read it.
async fn saved(
    conn: &mut PgConnection,
    account: Uuid,
    ids: Option<&[Uuid]>,
) -> Result<HashMap<Uuid, Option<Person>>, ApiError> {
    let rows: Vec<(Uuid, Option<String>, bool)> = sqlx::query_as(&format!(
        "SELECT id, data, COALESCE(ciphertext, '') <> '' FROM extension_records \
         WHERE account_id = $1 AND extension_id = 'people' AND collection = 'people' \
         AND ($2::uuid[] IS NULL OR id = ANY($2)) AND {RECORD_SHOWN}"
    ))
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    let mut people = HashMap::new();
    for (id, data, sealed) in rows {
        let data = if sealed { None } else { opened(data)? };
        people.insert(id, data.map(|data| Person::new(&data)));
    }
    Ok(people)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A name taken for a whole one changes another person's record unasked.
    #[test]
    fn only_a_whole_name_an_address_or_a_link_says_who_it_is() {
        let id = Uuid::from_u128(7);
        let link = format!("[@Nora](aquamarine:people/{id}) has the keys");
        let nora = json!({ "name": "Nora Bell", "nickname": "Nono", "other_names": ["N. Ruiz"],
            "contacts": [{ "type": "email", "value": "Nora@bell.example" },
                { "type": "phone", "value": "nora" }] });
        let named = |data: &Value, text: &str| Person::new(data).named_in(id, &Text::new(text));
        for text in [
            "Nora Bell has the keys",
            "the keys are at nora  bell's",
            "n. ruiz has the keys",
            "mail from nora@bell.example.",
            &link,
        ] {
            assert_eq!(named(&nora, text), Named::Fully, "{text}");
        }
        for (text, word) in [
            ("nora has the keys", "nora"),
            ("NORA's keys", "NORA"),
            ("nono has the keys", "nono"),
            ("nor has the keys", "nor"),
            ("xnora@bell.example", "bell"),
        ] {
            assert_eq!(named(&nora, text), Named::Shortly(word.into()), "{text}");
        }
        for text in ["", "she has the keys", "Нора has them"] {
            assert_eq!(named(&nora, text), Named::Not, "{text}");
        }
        for (name, text, want) in [
            ("Nora", "nora has the keys", None),
            ("José García", "jose garcia rang", None),
            ("José García", "josé rang", Some("josé")),
            ("Ana María López", "ana maría rang", Some("ana")),
            ("Ana María López", "Ana López rang", None),
            ("Jean-Luc Picard", "jean-luc rang", Some("jean")),
            ("Нора Белл", "нора звонила", Some("нора")),
            ("Нора Белл", "Нора Белл звонила", None),
            ("田中 太郎", "田中太郎さんと話した", None),
            ("田中太郎", "田中さんと話した", Some("田中")),
        ] {
            let want = want.map_or(Named::Fully, |word| Named::Shortly(word.into()));
            assert_eq!(
                named(&json!({ "name": name }), text),
                want,
                "{name}: {text}"
            );
        }
    }
}
