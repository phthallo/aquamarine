//! Whether a change to a person's record is sure of who is meant. A first name
//! alone can be another person's, so a change found by one waits for the
//! member, until they accepted one for the same person by the same name.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::LazyLock;

use aquamarine_core::identity::{self as names, Merges};
use aquamarine_core::people::{EVERYDAY, fold};
use regex::Regex;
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
    /// The words of the nickname.
    nickname: Vec<String>,
    /// Hidden from People's list.
    archived: bool,
    /// How much the member has to do with them.
    near: u8,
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
        let near = u8::from(data["favorite"] == true) + u8::from(data["close"].is_object());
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
            parts: name.into_iter().chain(nickname.clone()).collect(),
            full,
            emails,
            nickname,
            archived: data["archived"] == true,
            near,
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

/// Whether the member settled that `word` means the person `id`, and not that
/// it means another person whom it fits.
async fn accepted(
    conn: &mut PgConnection,
    who: (Uuid, Uuid),
    merges: &Merges,
    id: Uuid,
    word: &str,
) -> Result<bool, ApiError> {
    let word = fold(word);
    let mut ids = settled(conn, who, merges, &word).await?;
    if !ids.remove(&id) {
        return Ok(false);
    }
    let others: Vec<Uuid> = ids.into_iter().collect();
    let others = saved(conn, who.0, Some(&others)).await?;
    Ok(!others
        .values()
        .any(|other| other.as_ref().is_none_or(|other| other.fits(&word))))
}

/// The people whom the member said the folded `word` means: by accepting a
/// change that waited as it named them, or by a choice on an entry
/// ([`super::which_person`]).
pub(super) async fn settled(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    merges: &Merges,
    word: &str,
) -> Result<HashSet<Uuid>, ApiError> {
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
    let quoted = format!("“{word}”");
    let mut ids: HashSet<Uuid> = HashSet::new();
    for (reason, args) in changes {
        if fold(&reason).contains(&quoted)
            && let Some(args) = args.as_object()
        {
            ids.extend(about(conn, account, merges, args).await?);
        }
    }
    for chosen in super::which_person::chosen(conn, (account, user), word, LOOKED_THROUGH).await? {
        ids.insert(merges.kept(&chosen.to_string()).parse().unwrap_or(chosen));
    }
    Ok(ids)
}

/// The people that a change with `args` is about: the person it changes, or
/// those of the interaction, gift or debt as it is and as it will be.
pub(super) async fn about(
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

/// What the record of the person `id` holds, when the server can read it.
pub(super) async fn details(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<Map<String, Value>>, ApiError> {
    let row: Option<(Option<String>, bool)> = sqlx::query_as(&format!(
        "SELECT data, COALESCE(ciphertext, '') <> '' FROM extension_records \
         WHERE account_id = $1 AND extension_id = 'people' AND collection = 'people' \
         AND id = $2 AND {RECORD_SHOWN}"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    Ok(match row {
        Some((data, false)) => opened(data)?.and_then(|data| data.as_object().cloned()),
        _ => None,
    })
}

/// A name that an entry has and that fits several people.
#[derive(Debug, PartialEq)]
pub(super) struct Unclear {
    /// As the entry writes it.
    pub(super) word: String,
    /// The word folded, which tells it from the entry's other names.
    pub(super) key: String,
    /// Likeliest first.
    pub(super) people: Vec<Uuid>,
}

/// A word, or one character where words are written together.
struct Unit {
    text: String,
    at: Range<usize>,
}

/// Whether `c` is of a script that writes words without a space between, or
/// with endings on a name: "田中さん", "민수가".
fn together(c: char) -> bool {
    matches!(c, '\u{0e00}'..='\u{0eff}' | '\u{1000}'..='\u{109f}' | '\u{1780}'..='\u{17ff}'
        | '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{ac00}'..='\u{d7a3}' | '\u{f900}'..='\u{faff}')
}

fn units_of(text: &str) -> Vec<Unit> {
    let mut out: Vec<Unit> = Vec::new();
    let mut open = false;
    for (at, c) in text.char_indices() {
        let to = at + c.len_utf8();
        if c.is_alphanumeric() && together(c) {
            out.push(Unit {
                text: fold(&text[at..to]),
                at: at..to,
            });
            open = false;
        } else if c.is_alphanumeric() && !open {
            out.push(Unit {
                text: String::new(),
                at: at..to,
            });
            open = true;
        } else if open && (c.is_alphanumeric() || !c.is_ascii() && fold(&text[at..to]).is_empty()) {
            // An accent written as a character of its own stays in the word.
            if let Some(last) = out.last_mut() {
                last.at.end = to;
            }
        } else {
            open = false;
        }
    }
    for unit in out.iter_mut().filter(|unit| unit.text.is_empty()) {
        unit.text = fold(&text[unit.at.clone()]);
    }
    out
}

fn texts(units: &[Unit]) -> Vec<&str> {
    units.iter().map(|unit| unit.text.as_str()).collect()
}

fn owned(name: &str) -> Vec<String> {
    units_of(name).into_iter().map(|unit| unit.text).collect()
}

/// Parts of an entry that name nobody by their words: links, addresses, tags
/// and code.
static TAKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"`[^`\n]*`|!?\[\[[^\]\n]*\]\]|!?\[(?:\\.|[^\]\\\n])*\]\([^()\n]*\)|<[^<>\s]+>|[A-Za-z][A-Za-z0-9+.-]*://\S+|\bwww\.\S+|[^\s@]+@[^\s@]+\.\S+|(?:^|\s)#[^\s#]+",
    )
    .expect("a valid pattern")
});

/// How a short form fits a person, the best first.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Fit {
    /// Their first name or nickname.
    Called,
    /// Another word of the name.
    Part,
    /// How the first name starts.
    Start,
}

impl Person {
    /// The words of the entry from `units` on that are short for the name: how
    /// many, and how they fit.
    fn short_at(&self, units: &[&str]) -> Option<(usize, Fit)> {
        let first = *units.first()?;
        if !first.starts_with(together) {
            let called = self.first == first || matches!(&self.nickname[..], [one] if one == first);
            return if called {
                Some((1, Fit::Called))
            } else if self.parts.iter().any(|part| part == first) {
                Some((1, Fit::Part))
            } else {
                self.fits(first).then_some((1, Fit::Start))
            };
        }
        let whole = self.parts.iter().map(|part| owned(part));
        let whole = whole
            .filter(|part| !part.is_empty() && part.len() <= units.len())
            .filter(|part| part.iter().zip(units).all(|(part, unit)| part == unit))
            .map(|part| (part.len(), Fit::Called));
        let name = owned(&self.first);
        let same = name.iter().zip(units).take_while(|(n, u)| n == u).count();
        whole
            .chain((same >= 2).then_some((same, Fit::Called)))
            .max_by_key(|(len, _)| *len)
    }
}

/// An entry and everybody whom its words can name.
pub(super) struct Entry {
    raw: String,
    units: Vec<Unit>,
    /// The places that TAKEN covers.
    taken: Vec<Range<usize>>,
    people: Vec<(Uuid, Person)>,
    /// Named by a link or an address.
    sure: HashSet<Uuid>,
    /// Where the entry has whole names, each with whom it names.
    whole: Vec<(Range<usize>, Vec<Uuid>)>,
}

impl Entry {
    pub(super) async fn read(
        conn: &mut PgConnection,
        account: Uuid,
        text: &str,
    ) -> Result<Self, ApiError> {
        let merges = standing(conn, account).await?;
        let people = saved(conn, account, None).await?;
        let people = people.into_iter().filter_map(|(id, p)| Some((id, p?)));
        Ok(Self::new(&merges.follow_text(text), people.collect()))
    }

    fn new(text: &str, mut people: Vec<(Uuid, Person)>) -> Self {
        let named = Text::new(text);
        let sure = people.iter().filter(|(id, person)| {
            named.links(*id) || person.emails.iter().any(|email| named.has_email(email))
        });
        let sure = sure.map(|(id, _)| *id).collect();
        people.retain(|(_, person)| !person.archived);
        people.sort_by(|(a, x), (b, y)| (&x.full, a).cmp(&(&y.full, b)));
        let taken = TAKEN.find_iter(text).map(|found| found.range()).collect();
        let mut entry = Self {
            raw: text.to_string(),
            units: units_of(text),
            taken,
            people,
            sure,
            whole: Vec::new(),
        };
        entry.whole = entry.whole_names();
        entry
    }

    fn free(&self, units: &Range<usize>) -> bool {
        let Some(units) = self.units.get(units.clone()) else {
            return false;
        };
        let taken = |at: &Range<usize>| {
            self.taken
                .iter()
                .any(|t| t.start < at.end && at.start < t.end)
        };
        !units.iter().any(|unit| taken(&unit.at))
    }

    /// The longest whole names, none over another. A name that is also how
    /// somebody else is called for short, such as "Sam" alone, is not one.
    fn whole_names(&self) -> Vec<(Range<usize>, Vec<Uuid>)> {
        let all = texts(&self.units);
        let mut found: BTreeMap<(usize, usize), Vec<Uuid>> = BTreeMap::new();
        for (id, person) in &self.people {
            for name in &person.full {
                let name = owned(name);
                let name: Vec<&str> = name.iter().map(String::as_str).collect();
                let short = |(other, person): &(Uuid, Person)| {
                    other != id
                        && person
                            .short_at(&name)
                            .is_some_and(|(len, _)| len == name.len())
                };
                if name.is_empty() || self.people.iter().any(short) {
                    continue;
                }
                for at in 0..(all.len() + 1).saturating_sub(name.len()) {
                    let to = at + name.len();
                    if all[at..to] == name[..] && self.free(&(at..to)) {
                        let ids = found.entry((at, to)).or_default();
                        if !ids.contains(id) {
                            ids.push(*id);
                        }
                    }
                }
            }
        }
        let mut found: Vec<_> = found.into_iter().map(|((a, b), ids)| (a..b, ids)).collect();
        found.sort_by_key(|(at, _)| std::cmp::Reverse(at.len()));
        let mut kept: Vec<(Range<usize>, Vec<Uuid>)> = Vec::new();
        for (at, ids) in found {
            if !kept
                .iter()
                .any(|(k, _)| k.start < at.end && at.start < k.end)
            {
                kept.push((at, ids));
            }
        }
        kept
    }

    fn words(&self, units: &Range<usize>) -> &str {
        let at = self.units.get(units.clone()).unwrap_or_default();
        match (at.first(), at.last()) {
            (Some(first), Some(last)) => &self.raw[first.at.start..last.at.end],
            _ => "",
        }
    }

    /// What the entry has between two of its names, the first one first.
    fn between(&self, a: &Range<usize>, b: &Range<usize>) -> (usize, &str) {
        let (a, b) = if a.start < b.start { (a, b) } else { (b, a) };
        let (from, to) = (self.units[a.end - 1].at.end, self.units[b.start].at.start);
        (b.start - a.end, &self.raw[from..to])
    }

    /// Whom the short name at `at` can mean, likeliest first; none when the
    /// entry says who it is.
    fn fitting(&self, at: &Range<usize>) -> Vec<(Fit, Uuid)> {
        let rest = texts(&self.units[at.start..]);
        let mut out = Vec::new();
        for (id, person) in &self.people {
            let Some((_, fit)) = person.short_at(&rest).filter(|(len, _)| *len == at.len()) else {
                continue;
            };
            if self.sure.contains(id) {
                return Vec::new();
            }
            let mut other = false;
            for (whole, _) in self.whole.iter().filter(|(_, ids)| ids[..] == [*id]) {
                let (words, text) = self.between(at, whole);
                let most = if self.units[at.start].text.starts_with(together) {
                    3
                } else {
                    1
                };
                // "Sam and Sam Whitlock" are two people. In "Sam Whitlock
                // came. Sam has the keys" it is one.
                if (1..=most).contains(&words)
                    && !text.contains(['.', '!', '?', ';', ':', '\n', '。'])
                {
                    other = true;
                } else if words > 0 || !text.trim_end().ends_with(',') {
                    return Vec::new();
                }
            }
            if !other {
                out.push((fit, person.near, *id));
            }
        }
        out.sort_by_key(|(fit, near, _)| (*fit, std::cmp::Reverse(*near)));
        out.into_iter().map(|(fit, _, id)| (fit, id)).collect()
    }

    /// The short names in the entry, each once: a first name or a nickname.
    fn short_names(&self) -> Vec<Range<usize>> {
        let all = texts(&self.units);
        let mut out = Vec::new();
        let mut next = 0;
        for at in 0..all.len() {
            let over = |(whole, _): &(Range<usize>, Vec<Uuid>)| whole.contains(&at);
            if at < next || self.whole.iter().any(over) || !self.free(&(at..at + 1)) {
                continue;
            }
            let fits = self
                .people
                .iter()
                .filter_map(|(_, p)| p.short_at(&all[at..]));
            let called = fits.filter(|(_, fit)| *fit == Fit::Called);
            let Some(len) = called.map(|(len, _)| len).max() else {
                continue;
            };
            next = at + len;
            let alone = all[at].starts_with(together) && len < 2;
            if !alone && !self.everyday(at) {
                out.push(at..next);
            }
        }
        out
    }

    /// Whether the word can be another than a name: "will", or "Mark" at the
    /// start of a sentence.
    fn everyday(&self, at: usize) -> bool {
        let unit = &self.units[at];
        if !EVERYDAY.contains(&unit.text.as_str()) && !["the", "a"].contains(&unit.text.as_str()) {
            return unit.text.chars().count() < 2 && !unit.text.starts_with(uncased_char);
        }
        let before = self.raw[..unit.at.start].trim_end();
        let starts = before.is_empty() || before.ends_with(['.', '!', '?', ':']);
        let small = !self.raw[unit.at.start..].starts_with(char::is_uppercase);
        !before.ends_with('@') && (starts || small)
    }

    /// The names that fit several people, where nothing else in the entry says
    /// which.
    pub(super) fn unclear(&self) -> Vec<(Unclear, Vec<Uuid>)> {
        let mut out: Vec<(Unclear, Vec<Uuid>)> = Vec::new();
        let mut places: Vec<(usize, Unclear, Vec<Uuid>)> = Vec::new();
        for (at, ids) in &self.whole {
            if ids.len() > 1 && !ids.iter().any(|id| self.sure.contains(id)) {
                let mut ids = ids.clone();
                ids.sort_by_key(|id| std::cmp::Reverse(self.near(*id)));
                places.push((at.start, self.named(at, ids.clone()), ids));
            }
        }
        for at in self.short_names() {
            let fitting = self.fitting(&at);
            if fitting.len() > 1 {
                let (name, best) = self.with_best(&at, &fitting);
                places.push((at.start, name, best));
            }
        }
        places.sort_by_key(|(at, ..)| *at);
        for (_, name, best) in places {
            if !out.iter().any(|(other, _)| other.key == name.key) {
                out.push((name, best));
            }
        }
        out
    }

    fn near(&self, id: Uuid) -> u8 {
        let person = self.people.iter().find(|(of, _)| *of == id);
        person.map_or(0, |(_, person)| person.near)
    }

    /// With those of whom no one fits better.
    fn with_best(&self, at: &Range<usize>, fitting: &[(Fit, Uuid)]) -> (Unclear, Vec<Uuid>) {
        let best = fitting.first().map(|(fit, _)| *fit);
        let best = fitting.iter().filter(|(fit, _)| Some(*fit) == best);
        let best = best.map(|(_, id)| *id).collect();
        let ids = fitting.iter().map(|(_, id)| *id).collect();
        (self.named(at, ids), best)
    }

    fn named(&self, at: &Range<usize>, people: Vec<Uuid>) -> Unclear {
        let word = self.words(at).to_string();
        Unclear {
            key: words_of(&word).join(" "),
            word,
            people,
        }
    }

    /// The same for the words that the model says name somebody.
    pub(super) fn called(&self, words: &str) -> Option<(Unclear, Vec<Uuid>)> {
        let asked = owned(words);
        let all = texts(&self.units);
        (0..all.len()).find_map(|at| {
            let over = |(whole, _): &(Range<usize>, Vec<Uuid>)| whole.contains(&at);
            if self.whole.iter().any(over) || !self.free(&(at..at + 1)) {
                return None;
            }
            let fits = self
                .people
                .iter()
                .filter_map(|(_, p)| p.short_at(&all[at..]));
            let len = fits.map(|(len, _)| len).max()?;
            let to = at + len;
            let said = asked.len() >= len
                && all.len() >= at + asked.len()
                && asked.iter().zip(&all[at..]).all(|(a, b)| a == b);
            let fitting = if said {
                self.fitting(&(at..to))
            } else {
                Vec::new()
            };
            (fitting.len() > 1).then(|| self.with_best(&(at..to), &fitting))
        })
    }

    /// The same for the word by which the entry names the person `id`.
    pub(super) fn of_person(&self, id: Uuid) -> Option<(Unclear, Vec<Uuid>)> {
        let (_, person) = self.people.iter().find(|(of, _)| *of == id)?;
        let all = texts(&self.units);
        let words = (0..all.len()).filter_map(|at| {
            let (len, fit) = person.short_at(&all[at..])?;
            let capital = self.raw[self.units[at].at.start..].starts_with(char::is_uppercase);
            // "the" starts Theodora too.
            (fit != Fit::Start || capital).then(|| self.words(&(at..at + len)).to_string())
        });
        let words: Vec<String> = words.collect();
        let found = words.iter().filter_map(|word| self.called(word));
        found
            .into_iter()
            .find(|(name, _)| name.people.contains(&id))
    }

    /// Whether the entry has the whole name `name`, with `word` in it.
    pub(super) fn has_whole(&self, name: &str, word: &str) -> bool {
        let (name, word) = (owned(name), owned(word));
        let all = texts(&self.units);
        name.len() > word.len()
            && name.windows(word.len().max(1)).any(|part| part == word)
            && all.windows(name.len()).any(|part| part == name)
    }
}

/// Whether `text` has the folded `name` as whole words.
pub(super) fn has_word(text: &str, name: &str) -> bool {
    !name.is_empty() && Text::new(text).has(name)
}

/// Whether the two are the same name, whatever the case: "Sam" and "sam's".
pub(super) fn same_words(a: &str, b: &str) -> bool {
    let bare = |text: &str| {
        let mut words = owned(text);
        if words.len() > 1 && words.last().is_some_and(|last| last == "s") {
            words.pop();
        }
        words
    };
    !owned(a).is_empty() && bare(a) == bare(b)
}

/// How many longer words of `new` are in `old` and not in `entry`.
pub(super) fn repeats(new: &str, old: &str, entry: &str) -> usize {
    let words = |text: &str| -> HashSet<String> { owned(text).into_iter().collect() };
    let (old, entry) = (words(old), words(entry));
    let repeated = words(new).into_iter().filter(|word| {
        let long = word.chars().count() > 3 || word.starts_with(together);
        long && old.contains(word) && !entry.contains(word)
    });
    repeated.count()
}

/// The name as written, or with capitals when it has none.
pub(super) fn as_name(word: &str) -> String {
    if word.chars().any(char::is_uppercase) {
        return word.to_string();
    }
    let capital = |word: &str| {
        let mut chars = word.chars();
        let first = chars.next().map(|c| c.to_uppercase().to_string());
        first.unwrap_or_default() + chars.as_str()
    };
    let words: Vec<String> = word.split_whitespace().map(capital).collect();
    words.join(" ")
}

fn uncased_char(c: char) -> bool {
    c.is_alphabetic() && !c.is_lowercase() && !c.is_uppercase()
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

    /// A name taken for one person's when it is another's puts the entry in
    /// the wrong person's history.
    #[test]
    fn a_name_that_fits_several_people_is_found_where_the_entry_says_no_more() {
        let people = |names: &[&str]| {
            let people = names.iter().enumerate();
            let people = people.map(|(i, name)| {
                let (name, nickname) = name.split_once('/').unwrap_or((name, ""));
                let data = json!({ "name": name, "nickname": nickname });
                (Uuid::from_u128(i as u128 + 1), Person::new(&data))
            });
            people.collect::<Vec<_>>()
        };
        let sams = &["Sam Okafor", "Sam Whitlock", "Samantha Ruiz", "Ada Bell"][..];
        let three = &["Sam Okafor", "Sam Whitlock", "Sam Ito"][..];
        let whitlock = format!(
            "[@Sam](aquamarine:people/{}) has the keys",
            Uuid::from_u128(2)
        );
        for (names, text, want) in [
            (sams, "sam has the shed keys", "sam: 1 2 3"),
            (sams, "Sam's keys", "Sam: 1 2 3"),
            (sams, "ada rang", ""),
            (sams, "the same again", ""),
            (sams, "Sam Okafor came. Sam has the keys", ""),
            (sams, "sam okafor came", ""),
            (sams, "see sam@example.com and [[Sam]] #sam", ""),
            (sams, &whitlock, ""),
            (three, "Sam and Sam Whitlock have the keys", "Sam: 3 1"),
            (
                &["Sam Okafor", "Sam Okafor"],
                "sam okafor rang",
                "sam okafor: 1 2",
            ),
            (&["Sam", "Sam Okafor"], "sam rang", "sam: 1 2"),
            (&["Robert Lee/Bo", "Bo Ito"], "bo rang", "bo: 2 1"),
            (&["José García", "Jose Ruiz"], "josé rang", "josé: 1 2"),
            (&["Will Ito", "Will Bell"], "i will call Ada", ""),
            (&["Will Ito", "Will Bell"], "saw Will today", "Will: 2 1"),
            (&["田中太郎", "田中花子"], "田中さんと話した", "田中: 1 2"),
            (&["田中太郎", "田中花子"], "田中太郎さんと話した", ""),
            (&["علي حسن", "علي سالم"], "اتصل علي", "علي: 1 2"),
            (&["علي حسن", "علي سالم"], "سلم عليه", ""),
            (
                &["Sam Ito", "Sam Bell", "Nora Ito", "Nora Bell"],
                "sam met nora",
                "sam: 2 1, nora: 4 3",
            ),
        ] {
            let entry = Entry::new(text, people(names));
            let found = entry.unclear().into_iter().map(|(name, _)| {
                let ids: Vec<String> = name
                    .people
                    .iter()
                    .map(|id| id.as_u128().to_string())
                    .collect();
                format!("{}: {}", name.word, ids.join(" "))
            });
            assert_eq!(found.collect::<Vec<_>>().join(", "), want, "{text}");
        }
    }
}
