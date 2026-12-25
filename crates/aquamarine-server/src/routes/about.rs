//! What is connected to one record: `GET /about?ref=<reference or name>`,
//! the `about` tool of the assistant, workflows and MCP, and the
//! connections in a run's first message.
//!
//! The answer is one step in both directions: what links the record, and
//! what it links. A kind the reader has no scope for is never queried, so
//! no name, id or count of it can show. What is out of scope, deleted or in
//! another workspace gets the same answer: not found.
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use aquamarine_core::record_links::{self, Link};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Map, Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;

mod kinds;

pub(crate) use kinds::{Field, Kind};
use kinds::{LINKS, Timing};

use super::extension_encryptions::{REMOVED, UNTOLD, removed};
use super::extension_records::{self, Opened, Records};
use super::extensions::{self, Install};
use super::pages::{canvas, like_escape};
use super::tasks::Ws;
use super::web_read::marked_untrusted;
use crate::auth::{Controller, Ctx, Rule, extension_scope};
use crate::params::{self, Params};
use crate::{ApiError, AppState, at_rest, encryption, recurrence, time};

pub struct AboutController;

impl Controller for AboutController {
    const PATH: &'static str = "about";
    const READ: Rule = Rule::AnyRead;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/about", get(show))
}

pub(crate) const TOOL: &str = "about";
pub(crate) const DESCRIPTION: &str = "What is connected to one record, one step away in both directions: the notes, tasks, events, projects, routines and extension records that link it, and those it links. Use it for questions about a person, project or other record, such as what is planned with someone or which notes mention a course; `search` finds words. `record` is `note:<id>`, `task:<id>`, `event:<id>`, `project:<id>`, `routine:<id>`, `<extension id>/<record id>`, or a name. A name that fits several records, or only part of a word in one, answers `candidates` and no connections: ask again with the `kind` and `id` of one. Each connection has `how` it is connected; a note may have the `passage` with the link. A task has its `status`, and a task or event that repeats has its rule as `repeats` and its next day as `date`. Of each kind, what is coming up is first, nearest first, then open tasks without a day, then the rest, newest first; `more` counts those left out by kind. `encrypted` names the kinds that are end-to-end encrypted, whose links are missing here. Only the kinds the token can read are included.";

pub(crate) fn properties() -> Value {
    json!({ "record": { "type": "string", "description": "A record's reference, or its name" } })
}

/// The most connections of one kind in an answer.
const EACH: usize = 20;
/// The app draws a longer list, folded.
const EACH_IN_APP: usize = 200;
/// Of each kind, in a run's first message.
const EACH_AT_START: usize = 5;
const CANDIDATES: usize = 10;
const PASSAGE_CHARS: usize = 240;
const TITLE_CHARS: usize = 120;
/// The most characters the tool answers, below where a model's copy is cut.
const ANSWER_CHARS: usize = 19_000;
/// The extension id of the app's own records.
const CORE: &str = "aquamarine";

/// The lookups from requests that hold a connection at once.
static LOOKUPS: Semaphore = Semaphore::const_new(3);

/// A turn to look something up, taken before the request's connection.
pub(crate) async fn turn() -> Option<SemaphorePermit<'static>> {
    LOOKUPS.acquire().await.ok()
}

/// Who asks: the asker's own preferences, for the extensions they turned
/// on, and which scopes they hold.
pub(crate) struct Reader<'a> {
    pub(crate) preferences: &'a Value,
    pub(crate) allows: &'a (dyn Fn(&str) -> bool + Send + Sync),
}

impl Reader<'_> {
    fn reads(&self, kind: Kind) -> bool {
        (self.allows)(kind.spec().scope)
    }

    fn reads_install(&self, install: &Install) -> bool {
        !install.core()
            && extensions::enabled_for(self.preferences, &install.extension_id)
            && (self.allows)(&extension_scope("read:extensions", &install.extension_id))
    }
}

/// How much of an answer is wanted.
#[derive(Clone, Copy)]
struct Limits {
    each: usize,
    passages: bool,
    /// Only what links the record, not what it links.
    inward: bool,
}

/// One of the app's own records, or an extension's by its extension.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Key {
    Core(Kind, Uuid),
    Record(String, Uuid),
}

impl Key {
    /// `aquamarine/note-<id>`, `note:<id>` or `<extension>/<record id>`.
    fn parse(text: &str) -> Option<Self> {
        let core = |kind: &str, id: &str| Some(Self::Core(Kind::of(kind)?, id.parse().ok()?));
        if let Some((kind, id)) = text.split_once(':') {
            return core(kind, id);
        }
        let (extension, id) = text.split_once('/')?;
        if extension == CORE {
            let (kind, id) = id.split_once('-')?;
            return core(kind, id);
        }
        record_links::extension_id(extension)
            .then(|| Some(Self::Record(extension.to_string(), id.parse().ok()?)))?
    }

    fn of(row: &Named) -> Result<Self, ApiError> {
        match (Kind::of(&row.kind), row.kind.split_once('/')) {
            (Some(kind), _) => Ok(Self::Core(kind, row.id)),
            (None, Some((extension, _))) => Ok(Self::Record(extension.to_string(), row.id)),
            _ => Err(ApiError::internal()),
        }
    }

    /// The reference other records store for it.
    fn reference(&self) -> String {
        match self {
            Self::Core(kind, id) => format!("{CORE}/{}-{id}", kind.name()),
            Self::Record(extension, id) => format!("{extension}/{id}"),
        }
    }

    fn id(&self) -> Uuid {
        match self {
            Self::Core(_, id) | Self::Record(_, id) => *id,
        }
    }
}

/// Where a record stands among those of its kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Place {
    /// Still to come: the nearest first.
    Ahead,
    /// An open task without a day: the newest first, like what follows.
    Undated,
    Past,
}

/// How far ahead a repeating event's next time is looked for, in days, the
/// nearest first: a yearly one on 29 February can skip eight years.
const NEXT_WITHIN: [i64; 3] = [35, 400, 3_000];

/// When an event is next, or was last, and which of the two it is.
fn placed(
    row: &PgRow,
    starts: NaiveDateTime,
    rule: Option<&str>,
    zone: Tz,
) -> Result<(NaiveDateTime, Place), sqlx::Error> {
    let ends: NaiveDateTime = row.try_get("ends")?;
    let now = time::now();
    if rule.is_none() {
        let place = if ends > now {
            Place::Ahead
        } else {
            Place::Past
        };
        return Ok((starts, place));
    }
    let excluded: String = row.try_get("excluded_dates")?;
    let own: Option<String> = row.try_get("timezone")?;
    let zone = recurrence::zone(own.as_deref(), zone);
    let between = |from, to| {
        recurrence::occurrences(rule, &excluded, (starts, ends), (from, to), zone).into_iter()
    };
    let next = NEXT_WITHIN
        .into_iter()
        .find_map(|days| between(now, now + TimeDelta::days(days)).next());
    if let Some((next, _)) = next {
        return Ok((next, Place::Ahead));
    }
    if starts > now {
        return Ok((starts, Place::Ahead));
    }
    let last = between(now - TimeDelta::days(400), now).next_back();
    Ok((last.map_or(starts, |(last, _)| last), Place::Past))
}

/// A record as an answer names it.
#[derive(Clone, Debug)]
pub(crate) struct Named {
    /// `note`, or `<extension>/<collection>`.
    kind: String,
    id: Uuid,
    pub(crate) title: String,
    at: NaiveDateTime,
    date: NaiveDate,
    place: Place,
    /// A task's, as it is stored.
    status: Option<String>,
    /// The rule of a task or event that repeats.
    repeats: Option<String>,
    /// Its text is end-to-end encrypted: the title is empty.
    sealed: bool,
    /// Its text came from outside the workspace.
    pub(crate) untrusted: bool,
    /// The record it belongs to, for one that has no screen of its own, such
    /// as the person of a gift.
    of: Option<String>,
    how: Vec<String>,
    passage: Option<String>,
}

impl Named {
    fn from_row(kind: Kind, row: &PgRow, zone: Tz) -> Result<Self, sqlx::Error> {
        let mut at: NaiveDateTime = row.try_get("at")?;
        let day: Option<String> = row.try_get("day")?;
        let body: &str = row.try_get("body")?;
        let sealed: bool = row.try_get("sealed")?;
        let title: &str = row.try_get("title")?;
        let timing = kind.spec().timing;
        let repeats = match timing {
            Timing::Task | Timing::Event => row
                .try_get::<Option<String>, _>("recurrence")?
                .filter(|rule| !params::blank(rule)),
            Timing::Changed => None,
        };
        let mut place = Place::Past;
        if timing == Timing::Event {
            (at, place) = placed(row, at, repeats.as_deref(), zone)?;
        }
        let date = day
            .and_then(|day| day.parse().ok())
            .unwrap_or_else(|| time::date_in(at, zone));
        let mut status = None;
        if timing == Timing::Task {
            let stored: String = row.try_get("status")?;
            if !matches!(stored.as_str(), "done" | "wont_do") {
                if !row.try_get::<bool, _>("dated")? {
                    place = Place::Undated;
                } else if date >= time::today(zone) {
                    place = Place::Ahead;
                }
            }
            status = Some(stored);
        }
        Ok(Self {
            kind: kind.name().to_string(),
            id: row.try_get("id")?,
            title: if sealed { String::new() } else { short(title) },
            at,
            date,
            place,
            status,
            repeats,
            sealed,
            untrusted: row.try_get::<bool, _>("untrusted")? || marked_untrusted(body),
            of: None,
            how: Vec::new(),
            passage: None,
        })
    }

    /// By its place, then the nearest first or the newest first.
    fn order(&self) -> (Place, i64, Uuid) {
        let at = self.at.and_utc().timestamp_micros();
        let at = if self.place == Place::Ahead { at } else { -at };
        (self.place, at, self.id)
    }

    fn because(&mut self, how: &str) {
        if !self.how.iter().any(|h| h == how) {
            self.how.push(how.to_string());
        }
    }

    fn json(&self) -> Value {
        let mut json = json!({
            "kind": self.kind,
            "id": self.id,
            "title": self.title,
            "date": self.date,
        });
        if self.sealed {
            json["title"] = Value::Null;
            json["encrypted"] = json!(true);
        }
        if let Some(status) = &self.status {
            json["status"] = json!(status);
        }
        if let Some(rule) = &self.repeats {
            json["repeats"] = json!(rule);
        }
        if self.untrusted {
            json["untrusted"] = json!(true);
        }
        if let Some(of) = &self.of {
            json["of"] = json!(of);
        }
        if !self.how.is_empty() {
            json["how"] = json!(self.how.join("; "));
        }
        if let Some(passage) = &self.passage {
            json["passage"] = json!(passage);
        }
        json
    }
}

fn short(title: &str) -> String {
    let title = title.trim();
    match title.char_indices().nth(TITLE_CHARS) {
        Some((end, _)) => format!("{}…", &title[..end]),
        None if title.is_empty() => "Untitled".to_string(),
        None => title.to_string(),
    }
}

/// The connections of one kind, in their order, and how many there are.
struct Group {
    kind: String,
    rows: Vec<Named>,
    whole: usize,
}

impl Group {
    /// The first `each` of `rows`, out of `whole`.
    fn new(kind: String, mut rows: Vec<Named>, whole: usize, each: usize) -> Self {
        rows.sort_by_key(Named::order);
        rows.truncate(each);
        Self { kind, rows, whole }
    }
}

struct Connections {
    subject: Named,
    groups: Vec<Group>,
    /// The kinds the server holds only as ciphertext, which may link it.
    encrypted: Vec<String>,
}

impl Connections {
    fn more(&self) -> Map<String, Value> {
        self.groups
            .iter()
            .filter(|group| group.whole > group.rows.len())
            .map(|group| (group.kind.clone(), json!(group.whole - group.rows.len())))
            .collect()
    }

    fn json(&self) -> Value {
        let rows: Vec<Value> = self
            .groups
            .iter()
            .flat_map(|group| group.rows.iter().map(Named::json))
            .collect();
        let mut json = json!({ "record": self.subject.json(), "connections": rows });
        let more = self.more();
        if !more.is_empty() {
            json["more"] = Value::Object(more);
        }
        if !self.encrypted.is_empty() {
            json["encrypted"] = json!(self.encrypted);
        }
        json
    }

    /// Takes the last rows off the largest kinds until the answer fits, so
    /// that a cut in the middle can't drop a row's `untrusted`.
    fn fit(&mut self, chars: usize) {
        let size = |row: &Named| row.json().to_string().chars().count() + 1;
        let mut sizes: Vec<usize> = self
            .groups
            .iter()
            .map(|group| group.rows.iter().map(size).sum())
            .collect();
        while sizes.iter().sum::<usize>() > chars {
            let Some(largest) = (0..sizes.len()).max_by_key(|n| sizes[*n]) else {
                break;
            };
            let Some(row) = self.groups[largest].rows.pop() else {
                break;
            };
            sizes[largest] -= size(&row);
        }
    }
}

enum Found {
    One(Box<Connections>),
    /// The records a name fits, and how many more there are.
    Several(Vec<Named>, usize),
}

impl Found {
    fn json(&self) -> Value {
        match self {
            Self::One(connections) => connections.json(),
            Self::Several(rows, more) => {
                let rows: Vec<Value> = rows.iter().map(Named::json).collect();
                let mut json = json!({ "candidates": rows });
                if *more > 0 {
                    json["more"] = json!(more);
                }
                json
            }
        }
    }
}

/// `GET /about?ref=`. `linking` leaves out what the record itself links.
async fn show(
    ctx: Ctx<AboutController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let allows = |scope: &str| ctx.session.allows(scope);
    let reader = Reader {
        preferences: &ctx.account.preferences,
        allows: &allows,
    };
    let reference = params.text("ref");
    let _turn = turn().await;
    let mut conn = state.pool.acquire().await?;
    if params.present("linking") {
        return Ok(Json(linking(&mut conn, &ws, &reader, &reference).await?));
    }
    let limits = Limits {
        each: EACH,
        passages: true,
        inward: false,
    };
    let found = about(&mut conn, &ws, &reader, &reference, limits).await?;
    Ok(Json(found.json()))
}

/// What links the record `reference`, for the app's screens.
pub(crate) async fn linking(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    reference: &str,
) -> Result<Value, ApiError> {
    let limits = Limits {
        each: EACH_IN_APP,
        passages: false,
        inward: true,
    };
    Ok(about(conn, ws, reader, reference, limits).await?.json())
}

/// The `LIKE` pattern of a transcript that holds a connection of
/// `collection`, from the tool's answer or a run's first message. Either is
/// JSON inside a JSON string, so `_` stands for the backslash of each quote.
pub(crate) fn kept_in_transcripts(extension: &str, collection: &str) -> Option<String> {
    let kind = if extension == CORE {
        Kind::sealed_in(collection)?.name().to_string()
    } else {
        like_escape(&format!("{extension}/{collection}"))
    };
    Some(format!("%\"kind_\":_\"{kind}_\"%"))
}

/// A record whose title a run was told.
struct Told {
    extension: String,
    collection: String,
    id: Uuid,
    /// By the tool, and not in the run's first message.
    asked: bool,
}

impl Told {
    /// `None` for a row without a title, and for a kind that is never
    /// encrypted.
    fn of(row: &Value, asked: bool) -> Option<Self> {
        row["title"].as_str()?;
        let kind = row["kind"].as_str()?;
        let (extension, collection) = match Kind::of(kind) {
            Some(kind) => (CORE, kind.collection()?),
            None => kind.split_once('/')?,
        };
        Some(Self {
            extension: extension.to_string(),
            collection: collection.to_string(),
            id: row["id"].as_str()?.parse().ok()?,
            asked,
        })
    }
}

/// Adds what `about` told in `stored`, a transcript or a question.
fn told(stored: &Value, found: &mut Vec<Told>) {
    let text = match stored {
        Value::Array(items) => return items.iter().for_each(|item| told(item, found)),
        Value::Object(map) => return map.values().for_each(|item| told(item, found)),
        Value::String(text) => text,
        _ => return,
    };
    let mut add = |json: &str, asked: bool| {
        // What follows the JSON is no part of it.
        let first = serde_json::Deserializer::from_str(json).into_iter().next();
        let Some(Ok::<Value, _>(mut answer)) = first else {
            return;
        };
        if !asked {
            answer = answer["connections"].take();
        }
        let rows = ["connections", "candidates"]
            .into_iter()
            .filter_map(|list| answer[list].as_array())
            .flatten();
        found.extend(
            rows.chain([&answer["record"]])
                .filter_map(|row| Told::of(row, asked)),
        );
    };
    if text.contains("<context>\n") {
        for context in text.split("<context>\n").skip(1) {
            add(context, false);
        }
    } else if (text.contains("\"connections\"") || text.contains("\"candidates\""))
        && let Some(start) = text.find('{')
    {
        add(&text[start..], true);
    }
}

/// Takes from `run`, which has ended, what `about` told it of records that
/// are end-to-end encrypted by now. A collection encrypted while the run
/// went on had nothing stored yet to clear. An answer that looked such a
/// record up goes too; one that was only told of it at the start stays.
pub(crate) async fn forget_sealed(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let stored: Option<(Value, Option<Value>, Option<Value>)> = sqlx::query_as(
        "SELECT r.transcript, r.question, (SELECT jsonb_object_agg(i.extension_id, \
         jsonb_build_object('name', i.name, 'sealed', i.encrypted_collections)) \
         FROM extension_installs i WHERE i.account_id = r.account_id \
         AND i.encrypted_collections <> '{}'::jsonb) FROM ai_runs r \
         WHERE r.id = $1 AND r.status <> 'running'",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((transcript, question, Some(installs))) = stored else {
        return Ok(());
    };
    let mut found = Vec::new();
    told(&transcript, &mut found);
    told(&question.unwrap_or_default(), &mut found);
    let sealed = |t: &Told| !installs[&t.extension]["sealed"][&t.collection].is_null();
    found.retain(sealed);
    // One still in plain text, such as an event from Google Calendar, may stay.
    let own = Kind::all().filter_map(Kind::collection);
    for table in own.chain(["extension_records"]) {
        let kept_in = |t: &Told| match t.extension.as_str() {
            CORE => t.collection == table,
            _ => table == "extension_records",
        };
        let ids: Vec<Uuid> = found.iter().filter(|t| kept_in(t)).map(|t| t.id).collect();
        if ids.is_empty() {
            continue;
        }
        let plain: Vec<Uuid> = sqlx::query_scalar(&format!(
            "SELECT id FROM {table} WHERE id = ANY($1) AND (ciphertext IS NULL OR ciphertext = '')"
        ))
        .bind(&ids)
        .fetch_all(&mut *conn)
        .await?;
        found.retain(|t| !kept_in(t) || !plain.contains(&t.id));
    }
    if let Some(looked_up) = found.iter().find(|t| t.asked) {
        let name = installs[&looked_up.extension]["name"].as_str();
        sqlx::query(&format!("UPDATE ai_runs SET {REMOVED} WHERE id = $1"))
            .bind(run)
            .bind(removed(name.unwrap_or_default()))
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
    } else if !found.is_empty() {
        sqlx::query(&format!("UPDATE ai_runs SET {UNTOLD} WHERE id = $1"))
            .bind(run)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// The tool's answer.
pub(crate) async fn answer(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let subject = args.get("record").map(params::to_s).unwrap_or_default();
    let limits = Limits {
        each: EACH,
        passages: true,
        inward: false,
    };
    let mut found = about(conn, ws, reader, &subject, limits).await?;
    if let Found::One(connections) = &mut found {
        connections.fit(ANSWER_CHARS);
    }
    Ok(found.json())
}

/// The connections of the record a run starts from, for its first message,
/// and whether any of their titles came from outside the workspace. `None`
/// when it has none, or the run may not read it.
pub(crate) async fn at_start(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    reference: &str,
) -> Result<Option<(Value, bool)>, ApiError> {
    let Some(key) = Key::parse(reference) else {
        return Ok(None);
    };
    let limits = Limits {
        each: EACH_AT_START,
        passages: false,
        inward: false,
    };
    let mut lookup = Lookup::new(conn, ws, reader).await?;
    let Some(subject) = lookup.subject(&key).await? else {
        return Ok(None);
    };
    let found = lookup.connections(&key, subject, limits).await?;
    if found.groups.is_empty() {
        return Ok(None);
    }
    let untrusted = found.subject.untrusted
        || found
            .groups
            .iter()
            .any(|group| group.rows.iter().any(|row| row.untrusted));
    Ok(Some((found.json(), untrusted)))
}

async fn about(
    conn: &mut PgConnection,
    ws: &Ws,
    reader: &Reader<'_>,
    subject: &str,
    limits: Limits,
) -> Result<Found, ApiError> {
    let subject = params::strip(subject);
    let mut lookup = Lookup::new(conn, ws, reader).await?;
    let key = match Key::parse(subject) {
        Some(key) => key,
        None => {
            let Names { rows, whole, exact } = lookup.named(subject).await?;
            match &rows[..] {
                [] => return Err(ApiError::not_found()),
                [only] if whole == 1 && (exact || has_words(&only.title, subject)) => {
                    Key::of(only)?
                }
                _ => {
                    let more = whole - rows.len();
                    return Ok(Found::Several(rows, more));
                }
            }
        }
    };
    let row = lookup
        .subject(&key)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let found = lookup.connections(&key, row, limits).await?;
    Ok(Found::One(Box::new(found)))
}

/// The records a name fits: the newest of them, and how many there are.
struct Names {
    rows: Vec<Named>,
    whole: usize,
    /// They are called so. Otherwise the name is only in theirs.
    exact: bool,
}

/// Whether `title` holds `name` as whole words, as "Lee Park" does "Lee" and
/// "Planning" doesn't "Ann".
fn has_words(title: &str, name: &str) -> bool {
    let (title, name) = (title.to_lowercase(), name.to_lowercase());
    title.match_indices(&name).any(|(at, _)| {
        let before = title[..at].chars().next_back();
        let after = title[at + name.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

struct Lookup<'a> {
    conn: &'a mut PgConnection,
    ws: &'a Ws,
    reader: &'a Reader<'a>,
    at_rest: at_rest::Key,
    /// The extensions the reader may read.
    installs: Vec<Install>,
    /// The app's own encrypted collections.
    sealed: Vec<Kind>,
}

impl<'a> Lookup<'a> {
    async fn new(
        conn: &'a mut PgConnection,
        ws: &'a Ws,
        reader: &'a Reader<'a>,
    ) -> Result<Self, ApiError> {
        let mut installs = extensions::all(conn, ws.account_id).await?;
        let encrypted =
            |collection: &str| installs.iter().any(|i| i.core() && i.encrypted(collection));
        let sealed = Kind::all()
            .filter(|kind| reader.reads(*kind) && kind.collection().is_some_and(encrypted))
            .collect();
        installs.retain(|install| reader.reads_install(install));
        Ok(Self {
            conn,
            ws,
            reader,
            at_rest: encryption::key()?.clone(),
            installs,
            sealed,
        })
    }

    fn records(&self, install: &Install, collection: &str) -> Records {
        Records {
            account_id: self.ws.account_id,
            zone: self.ws.zone,
            install: install.clone(),
            collection: collection.to_string(),
            keys: None,
            at_rest: self.at_rest.clone(),
        }
    }

    /// The record `key` names, or `None` when it is gone or not the
    /// reader's to see. An archived one is still found by its reference.
    async fn subject(&mut self, key: &Key) -> Result<Option<Named>, ApiError> {
        match key {
            Key::Core(kind, id) => {
                if !self.reader.reads(*kind) {
                    return Ok(None);
                }
                core_row(self.conn, self.ws, *kind, *id).await
            }
            Key::Record(extension, id) => {
                let Some((install, collection)) = self.collection_of(extension, *id).await? else {
                    return Ok(None);
                };
                let kind = format!("{extension}/{collection}");
                if install.encrypted(&collection) {
                    return Ok(Some(Named {
                        kind,
                        id: *id,
                        title: String::new(),
                        at: NaiveDateTime::default(),
                        date: time::today(self.ws.zone),
                        place: Place::Past,
                        status: None,
                        repeats: None,
                        sealed: true,
                        untrusted: false,
                        of: None,
                        how: Vec::new(),
                        passage: None,
                    }));
                }
                let mut rows = self.opened(&install, &collection, &[*id]).await?;
                Ok(rows.pop())
            }
        }
    }

    /// The install and collection of an extension's record, when the reader
    /// may read them.
    async fn collection_of(
        &mut self,
        extension: &str,
        id: Uuid,
    ) -> Result<Option<(Install, String)>, ApiError> {
        let Some(install) = self
            .installs
            .iter()
            .find(|install| install.extension_id == extension)
            .cloned()
        else {
            return Ok(None);
        };
        let collection: Option<String> = sqlx::query_scalar(
            "SELECT collection FROM extension_records \
             WHERE account_id = $1 AND extension_id = $2 AND id = $3",
        )
        .bind(self.ws.account_id)
        .bind(extension)
        .bind(id)
        .fetch_optional(&mut *self.conn)
        .await?;
        Ok(collection
            .filter(|collection| install.collection(collection))
            .map(|collection| (install, collection)))
    }

    async fn opened(
        &mut self,
        install: &Install,
        collection: &str,
        ids: &[Uuid],
    ) -> Result<Vec<Named>, ApiError> {
        let shape = Shape::new(install, collection, self.ws.zone);
        let records = self.records(install, collection);
        extension_records::scan(self.conn, &records, Some(ids), None, move |record| {
            Some(shape.named(&record))
        })
        .await
    }

    /// The records called `name`, or when none is, those with `name` in
    /// theirs.
    async fn named(&mut self, name: &str) -> Result<Names, ApiError> {
        if name.is_empty() {
            return Err(ApiError::not_found());
        }
        let mut found: Vec<(bool, Named)> = Vec::new();
        let mut counts = [0_usize; 2];
        for kind in Kind::all() {
            if !self.reader.reads(kind) {
                continue;
            }
            let spec = kind.spec();
            let rows = sqlx::query(&format!(
                "SELECT *, count(*) FILTER (WHERE exact) OVER () AS exacts, \
                 count(*) FILTER (WHERE NOT exact) OVER () AS others \
                 FROM (SELECT {exactly} AS exact, {columns} FROM {table} \
                       WHERE account_id = $1 AND {shown} AND {called}) named \
                 ORDER BY exact DESC, at DESC, id LIMIT {CANDIDATES}",
                exactly = spec.exactly(),
                columns = spec.columns,
                table = spec.table,
                shown = spec.shown,
                called = spec.called(),
            ))
            .bind(self.ws.account_id)
            .bind(name)
            .bind(format!("%{}%", like_escape(name)))
            .fetch_all(&mut *self.conn)
            .await?;
            if let Some(row) = rows.first() {
                counts[0] += row.try_get::<i64, _>("exacts")? as usize;
                counts[1] += row.try_get::<i64, _>("others")? as usize;
            }
            for row in &rows {
                let named = Named::from_row(kind, row, self.ws.zone)?;
                found.push((row.try_get("exact")?, named));
            }
        }
        for install in self.installs.clone() {
            for (collection, _) in titled(&install) {
                if install.encrypted(&collection) {
                    continue;
                }
                let shape = Shape::new(&install, &collection, self.ws.zone);
                let records = self.records(&install, &collection);
                let wanted = name.to_lowercase();
                let rows = extension_records::scan(
                    self.conn,
                    &records,
                    None,
                    None,
                    move |record: Opened| {
                        let title = shape.title(&record.data)?.trim().to_lowercase();
                        title
                            .contains(&wanted)
                            .then(|| (title == wanted, shape.named(&record)))
                    },
                )
                .await?;
                for (exact, named) in rows {
                    counts[usize::from(!exact)] += 1;
                    found.push((exact, named));
                }
            }
        }
        let exact = counts[0] > 0;
        let mut rows: Vec<Named> = found
            .into_iter()
            .filter(|(is, _)| *is == exact)
            .map(|(_, row)| row)
            .collect();
        rows.sort_by_key(|row| (Reverse(row.at), row.id));
        rows.truncate(CANDIDATES);
        Ok(Names {
            rows,
            whole: counts[usize::from(!exact)],
            exact,
        })
    }

    async fn connections(
        &mut self,
        key: &Key,
        subject: Named,
        limits: Limits,
    ) -> Result<Connections, ApiError> {
        let mut links = Links::default();
        let mut records: HashMap<String, HashMap<Uuid, Named>> = HashMap::new();
        for kind in Kind::all() {
            if self.reader.reads(kind) {
                let account = self.ws.account_id;
                for (id, how) in inward(self.conn, account, kind, key, !limits.inward).await? {
                    links.add(kind, id, how);
                }
            }
        }
        let sealed = self.sealed.iter();
        let mut encrypted: Vec<String> = sealed.map(|kind| kind.name().to_string()).collect();
        for install in self.installs.clone() {
            let (records, encrypted) = (&mut records, &mut encrypted);
            self.records_linking(&install, key, &subject, limits, records, encrypted)
                .await?;
        }
        if !limits.inward && !subject.sealed {
            for (reference, how) in self.outward(key, &subject).await? {
                match Key::parse(&reference) {
                    Some(to) if to == *key => {}
                    Some(Key::Core(kind, id)) if self.reader.reads(kind) => {
                        links.add(kind, id, &how);
                    }
                    Some(Key::Record(_, id)) => links.records.push((reference, id, how)),
                    _ => {}
                }
            }
            self.records_linked(&links.records, &mut records).await?;
        }

        let mut groups = Vec::new();
        for kind in Kind::all() {
            let Some(found) = links.core.remove(&kind) else {
                continue;
            };
            let passage_of = limits
                .passages
                .then(|| Mention::new(key, &subject))
                .filter(|_| kind.spec().quoted);
            let group = self.group(kind, &found, key, limits.each, passage_of);
            groups.push(group.await?);
        }
        let mut kinds: Vec<_> = records.into_iter().collect();
        kinds.sort_by(|a, b| a.0.cmp(&b.0));
        for (kind, rows) in kinds {
            let rows: Vec<Named> = rows.into_values().collect();
            let whole = rows.len();
            groups.push(Group::new(kind, rows, whole, limits.each));
        }
        groups.retain(|group| group.whole > 0);
        Ok(Connections {
            subject,
            groups,
            encrypted,
        })
    }

    /// The app's own records in `found`, less the subject itself.
    async fn group(
        &mut self,
        kind: Kind,
        found: &HashMap<Uuid, Vec<String>>,
        key: &Key,
        each: usize,
        mention: Option<Mention>,
    ) -> Result<Group, ApiError> {
        let own = matches!(key, Key::Core(of, _) if *of == kind).then(|| key.id());
        let ids: Vec<Uuid> = found
            .keys()
            .copied()
            .filter(|id| Some(*id) != own)
            .collect();
        // Tasks and events are cut below: a repeating event's row has only
        // its first day.
        let spec = kind.spec();
        let cut = match spec.timing {
            Timing::Task | Timing::Event => String::new(),
            Timing::Changed => format!("ORDER BY at DESC, id LIMIT {each}"),
        };
        let rows = sqlx::query(&format!(
            "SELECT count(*) OVER () AS whole, {} FROM {} \
             WHERE account_id = $1 AND id = ANY($2) AND {} {cut}",
            spec.columns, spec.table, spec.shown,
        ))
        .bind(self.ws.account_id)
        .bind(&ids)
        .fetch_all(&mut *self.conn)
        .await?;
        let whole = match rows.first() {
            Some(row) => row.try_get::<i64, _>("whole")? as usize,
            None => 0,
        };
        let mut named = Vec::with_capacity(rows.len());
        for row in &rows {
            let mut one = Named::from_row(kind, row, self.ws.zone)?;
            one.how = found.get(&one.id).cloned().unwrap_or_default();
            if let Some(mention) = &mention {
                let body: &str = row.try_get("body")?;
                one.passage = if row.try_get("canvas")? {
                    mention.passage(&canvas::search_text(body))
                } else {
                    mention.passage(body)
                };
            }
            named.push(one);
        }
        Ok(Group::new(kind.name().to_string(), named, whole, each))
    }

    /// The records of `install` that link `key`. Opens only the collections
    /// with a field that can. A screen gets none that belong to the subject,
    /// such as a person's own gifts, which their page lists.
    async fn records_linking(
        &mut self,
        install: &Install,
        key: &Key,
        subject: &Named,
        limits: Limits,
        records: &mut HashMap<String, HashMap<Uuid, Named>>,
        encrypted: &mut Vec<String>,
    ) -> Result<(), ApiError> {
        let to = key.reference();
        let within = match key {
            Key::Record(..) => subject
                .kind
                .split_once('/')
                .map(|(_, collection)| collection),
            Key::Core(..) => None,
        };
        for collection in install.collection_names() {
            let may = install
                .schema_for(collection)
                .is_some_and(|schema| record_links::may_link(schema, &to, within));
            if !may {
                continue;
            }
            let kind = format!("{}/{collection}", install.extension_id);
            if install.encrypted(collection) {
                encrypted.push(kind);
                continue;
            }
            let shape = Shape::new(install, collection, self.ws.zone);
            let (to, within) = (to.clone(), within.map(str::to_string));
            let opened = self.records(install, collection);
            let holding = Some(key.id().to_string());
            let rows = extension_records::scan(self.conn, &opened, None, holding, move |record| {
                let fields: Vec<String> = shape
                    .links(&record)
                    .into_iter()
                    .filter(|link| link.to == to)
                    .filter(|link| !limits.inward || !shape.belongs(link))
                    .filter(|link| link.collection.is_none() || link.collection == within)
                    .map(|link| format!("links to it in {}", link.field))
                    .collect();
                (!fields.is_empty()).then(|| {
                    let mut named = shape.named(&record);
                    named.how = fields;
                    (named.id, named)
                })
            })
            .await?;
            if !rows.is_empty() {
                records.entry(kind).or_default().extend(rows);
            }
        }
        Ok(())
    }

    /// The references `subject` holds, each with how it is connected.
    async fn outward(
        &mut self,
        key: &Key,
        subject: &Named,
    ) -> Result<Vec<(String, String)>, ApiError> {
        match key {
            Key::Core(kind, id) => {
                let holder = held(self.conn, self.ws.account_id, *kind, *id).await?;
                Ok(holder
                    .into_iter()
                    .flat_map(|holder| holder.held)
                    .map(|held| (held.reference, held.field.how().to_string()))
                    .collect())
            }
            Key::Record(extension, id) => {
                let install = self
                    .installs
                    .iter()
                    .find(|install| &install.extension_id == extension)
                    .cloned();
                let (Some(install), Some((_, collection))) =
                    (install, subject.kind.split_once('/'))
                else {
                    return Ok(Vec::new());
                };
                let shape = Shape::new(&install, collection, self.ws.zone);
                let records = self.records(&install, collection);
                let links = extension_records::scan(
                    self.conn,
                    &records,
                    Some(&[*id]),
                    None,
                    move |record| Some(shape.links(&record)),
                )
                .await?;
                self.in_their_collections(links.into_iter().flatten().collect())
                    .await
            }
        }
    }

    /// The links whose target is in the collection its field declares.
    async fn in_their_collections(
        &mut self,
        links: Vec<Link>,
    ) -> Result<Vec<(String, String)>, ApiError> {
        let mut targets: HashMap<String, Option<String>> = HashMap::new();
        for link in &links {
            match Key::parse(&link.to) {
                Some(Key::Core(..)) => {
                    targets.insert(link.to.clone(), None);
                }
                Some(Key::Record(extension, id)) => {
                    if let Some((_, collection)) = self.collection_of(&extension, id).await? {
                        targets.insert(link.to.clone(), Some(collection));
                    }
                }
                None => {}
            }
        }
        Ok(record_links::found(links, &targets)
            .into_iter()
            .map(|link| (link.to, format!("it links to this in {}", link.field)))
            .collect())
    }

    /// Adds the records the subject links, of extensions the reader may read.
    async fn records_linked(
        &mut self,
        linked: &[(String, Uuid, String)],
        records: &mut HashMap<String, HashMap<Uuid, Named>>,
    ) -> Result<(), ApiError> {
        if linked.is_empty() {
            return Ok(());
        }
        let ids: Vec<Uuid> = linked.iter().map(|(_, id, _)| *id).collect();
        let places: Vec<(String, String, Vec<Uuid>)> = sqlx::query_as(
            "SELECT extension_id, collection, array_agg(id) FROM extension_records \
             WHERE account_id = $1 AND id = ANY($2) GROUP BY extension_id, collection",
        )
        .bind(self.ws.account_id)
        .bind(&ids)
        .fetch_all(&mut *self.conn)
        .await?;
        for (extension, collection, ids) in places {
            let install = self
                .installs
                .iter()
                .find(|install| {
                    install.extension_id == extension && install.collection(&collection)
                })
                .cloned();
            let Some(install) = install.filter(|install| !install.encrypted(&collection)) else {
                continue;
            };
            let ids: Vec<Uuid> = ids
                .into_iter()
                .filter(|id| {
                    let reference = format!("{extension}/{id}");
                    linked.iter().any(|(to, ..)| *to == reference)
                })
                .collect();
            for named in self.opened(&install, &collection, &ids).await? {
                let kind = records.entry(named.kind.clone()).or_default();
                let row = kind.entry(named.id).or_insert(named);
                for (_, id, how) in linked {
                    if *id == row.id {
                        row.because(how);
                    }
                }
            }
        }
        Ok(())
    }
}

/// The records found so far, each with how it is connected.
#[derive(Default)]
struct Links {
    core: HashMap<Kind, HashMap<Uuid, Vec<String>>>,
    /// Those of extensions that the subject links.
    records: Vec<(String, Uuid, String)>,
}

impl Links {
    fn add(&mut self, kind: Kind, id: Uuid, how: &str) {
        let hows = self.core.entry(kind).or_default().entry(id).or_default();
        if !hows.iter().any(|h| h == how) {
            hows.push(how.to_string());
        }
    }
}

/// One of the app's own records, archived or not.
async fn core_row(
    conn: &mut PgConnection,
    ws: &Ws,
    kind: Kind,
    id: Uuid,
) -> Result<Option<Named>, ApiError> {
    let spec = kind.spec();
    let row = sqlx::query(&format!(
        "SELECT {} FROM {} WHERE account_id = $1 AND id = $2",
        spec.columns, spec.table,
    ))
    .bind(ws.account_id)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    Ok(row
        .map(|row| Named::from_row(kind, &row, ws.zone))
        .transpose()?)
}

/// The `kind` rows of a workspace that link `to`, by id. Sealed and
/// archived ones may be among them. `apart` adds those that the screens
/// list apart, such as a project's own tasks.
async fn inward(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    to: &Key,
    apart: bool,
) -> Result<Vec<(Uuid, &'static str)>, sqlx::Error> {
    let mut found: Vec<(Uuid, &'static str)> = Vec::new();
    let spec = kind.spec();
    if let Some(refs) = &spec.refs {
        let ids: Vec<Uuid> = sqlx::query_scalar(refs.holders)
            .bind(account)
            .bind(to.reference())
            .fetch_all(&mut *conn)
            .await?;
        found.extend(ids.into_iter().map(|id| (id, LINKS)));
    }
    let Key::Core(target, id) = to else {
        return Ok(found);
    };
    for pointer in spec.pointers {
        if pointer.to != *target || (pointer.apart && !apart) {
            continue;
        }
        let ids: Vec<Uuid> = sqlx::query_scalar(pointer.holders)
            .bind(account)
            .bind(id)
            .fetch_all(&mut *conn)
            .await?;
        found.extend(ids.into_iter().map(|id| (id, pointer.how)));
    }
    Ok(found)
}

/// The notes that hold `reference`, by id, sealed or archived ones too.
pub(crate) async fn notes_holding(
    conn: &mut PgConnection,
    account: Uuid,
    reference: &str,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let Some(key) = Key::parse(reference) else {
        return Ok(Vec::new());
    };
    let found = inward(conn, account, Kind::Note, &key, true).await?;
    Ok(found.into_iter().map(|(id, _)| id).collect())
}

#[derive(Debug)]
pub(crate) struct Held {
    pub(crate) field: Field,
    pub(crate) reference: String,
}

pub(crate) struct Holder {
    /// Empty when it is end-to-end encrypted.
    pub(crate) title: String,
    pub(crate) held: Vec<Held>,
}

/// One of the app's own records and the references it holds.
pub(crate) async fn held(
    conn: &mut PgConnection,
    account: Uuid,
    kind: Kind,
    id: Uuid,
) -> Result<Option<Holder>, sqlx::Error> {
    let spec = kind.spec();
    // The title, the references, then each pointer, by position.
    let mut columns = vec![spec.plain_title()];
    columns.extend(spec.refs.iter().map(|refs| refs.held.to_string()));
    columns.extend(spec.pointers.iter().map(|p| p.held.to_string()));
    let row = sqlx::query(&format!(
        "SELECT {} FROM {} WHERE account_id = $1 AND id = $2",
        columns.join(", "),
        spec.table,
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(conn)
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let mut held: Vec<Held> = Vec::new();
    if spec.refs.is_some() {
        let refs: Vec<String> = row.try_get(1)?;
        held.extend(refs.into_iter().map(|reference| Held {
            field: Field::Text,
            reference: reference.trim().to_string(),
        }));
    }
    let first = 1 + usize::from(spec.refs.is_some());
    for (at, pointer) in spec.pointers.iter().enumerate() {
        let ids: Vec<Uuid> = row.try_get(first + at)?;
        held.extend(ids.into_iter().map(|id| Held {
            field: pointer.field,
            reference: Key::Core(pointer.to, id).reference(),
        }));
    }
    Ok(Some(Holder {
        title: row.try_get(0)?,
        held,
    }))
}

/// The collections a manifest's `references` names records of, each with
/// its title field.
fn titled(install: &Install) -> Vec<(String, String)> {
    let mut seen = HashSet::new();
    install
        .declaration
        .get("references")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let collection = entry.get("collection")?.as_str()?;
            let title = entry.get("title")?.as_str()?;
            (install.collection(collection) && seen.insert(collection))
                .then(|| (collection.to_string(), title.to_string()))
        })
        .collect()
}

/// How a collection's records are named and what they link.
struct Shape {
    extension: String,
    collection: String,
    schema: Value,
    title: Option<String>,
    /// The extension's collections whose records have a title of their own.
    titled: HashSet<String>,
    zone: Tz,
}

/// Where a record without a declared title keeps what names it.
const TITLES: [&str; 3] = ["title", "name", "summary"];

impl Shape {
    fn new(install: &Install, collection: &str, zone: Tz) -> Self {
        let titled = titled(install);
        Self {
            extension: install.extension_id.clone(),
            collection: collection.to_string(),
            schema: install.schema_for(collection).cloned().unwrap_or_default(),
            title: titled
                .iter()
                .find(|(of, _)| of == collection)
                .map(|(_, title)| title.clone()),
            titled: titled.into_iter().map(|(of, _)| of).collect(),
            zone,
        }
    }

    fn title<'d>(&self, data: &'d Value) -> Option<&'d str> {
        let declared = self.title.as_deref();
        declared
            .into_iter()
            .chain(TITLES)
            .filter_map(|field| data.get(field)?.as_str())
            .find(|title| !title.trim().is_empty())
    }

    fn links(&self, record: &Opened) -> Vec<Link> {
        let from = format!("{}/{}", self.extension, record.id);
        record_links::links(&from, &self.schema, &record.data)
    }

    /// Whether `link` says which record this one belongs to, such as the
    /// person of a gift: this one has no page of its own, and the field takes
    /// only records of its extension that have one.
    fn belongs(&self, link: &Link) -> bool {
        let collection = link.collection.as_ref();
        !self.titled.contains(&self.collection)
            && collection.is_some_and(|of| self.titled.contains(of))
            && link.to.starts_with(&format!("{}/", self.extension))
    }

    fn named(&self, record: &Opened) -> Named {
        // A record's own day, such as when an interaction happened, says more
        // than when it was last edited.
        let day: Option<NaiveDate> = record
            .data
            .get("date")
            .and_then(Value::as_str)
            .and_then(|day| day.get(..10)?.parse().ok());
        let mut links = self.links(record).into_iter();
        let of = links.find(|link| self.belongs(link)).map(|link| link.to);
        Named {
            kind: format!("{}/{}", self.extension, self.collection),
            id: record.id,
            title: match self.title(&record.data) {
                Some(title) => short(title),
                None => self.collection.replace('_', " "),
            },
            at: day
                .and_then(|day| day.and_hms_opt(0, 0, 0))
                .map_or(record.updated_at, |at| time::local(self.zone, at)),
            date: day.unwrap_or_else(|| time::date_in(record.updated_at, self.zone)),
            place: if day.is_some_and(|day| day >= time::today(self.zone)) {
                Place::Ahead
            } else {
                Place::Past
            },
            status: None,
            repeats: None,
            sealed: false,
            untrusted: record.untrusted,
            of,
            how: Vec::new(),
            passage: None,
        }
    }
}

/// Finds the line of a note that links the subject.
struct Mention {
    needles: Vec<String>,
}

static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!?\[([^\]]*)\]\([^)]*\)|\[\[(?:[^\]|]*\|)?([^\]]*)\]\]").unwrap()
});

impl Mention {
    fn new(key: &Key, subject: &Named) -> Self {
        let mut needles = vec![format!("aquamarine:{}", key.reference())];
        if matches!(key, Key::Core(Kind::Note, _)) && !subject.sealed {
            let title = subject.title.to_lowercase();
            match title.strip_suffix('…') {
                Some(start) => needles.push(format!("[[{start}")),
                None => needles.extend(["]]", "|", "#"].map(|end| format!("[[{title}{end}"))),
            }
        }
        Self { needles }
    }

    fn passage(&self, body: &str) -> Option<String> {
        let line = body.lines().find(|line| {
            let line = line.to_lowercase();
            self.needles.iter().any(|needle| line.contains(needle))
        })?;
        let lower = line.to_lowercase();
        let at = self.needles.iter().find_map(|needle| lower.find(needle))?;
        let before = lower[..at]
            .chars()
            .count()
            .saturating_sub(PASSAGE_CHARS / 3);
        // Cut the line near the link first: a line can be a whole document.
        let near: String = line.chars().skip(before).take(PASSAGE_CHARS * 3).collect();
        let text = LINK.replace_all(&near, "$1$2");
        let text = text.trim_start_matches(['#', '-', '*', '>', ' ']).trim();
        Some(match text.char_indices().nth(PASSAGE_CHARS) {
            Some((end, _)) => format!("{}…", &text[..end]),
            None => text.to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_subject_is_a_reference_only_when_it_ends_in_a_record_id() {
        let id = Uuid::from_u128(7);
        let note = Some(Key::Core(Kind::Note, id));
        for (text, expected) in [
            (format!("aquamarine/note-{id}"), note.clone()),
            (format!("note:{id}"), note),
            (
                format!("people/{id}"),
                Some(Key::Record("people".into(), id)),
            ),
            (format!("person:{id}"), None),
            (format!("aquamarine/{id}"), None),
            ("note: buy milk".into(), None),
            ("and/or".into(), None),
            ("Lee Park".into(), None),
        ] {
            assert_eq!(Key::parse(&text), expected, "{text}");
        }
    }

    #[test]
    fn a_passage_is_the_text_of_the_line_with_the_link() {
        let id = Uuid::from_u128(7);
        let mention = Mention {
            needles: vec![format!("aquamarine:people/{id}"), "[[trip|".into()],
        };
        let link = format!("[@Lee](aquamarine:people/{id})");
        for (body, expected) in [
            (
                format!("# Week\n- Lunch with {link} on [the pier](https://a.test)\n"),
                Some("Lunch with @Lee on the pier".to_string()),
            ),
            (
                "Before\nSee [[Trip|our trip]] soon".into(),
                Some("See our trip soon".into()),
            ),
            ("Lee came by".into(), None),
        ] {
            assert_eq!(mention.passage(&body), expected, "{body}");
        }
        let long = format!("{} {link} {}", "é".repeat(5_000), "after ".repeat(100));
        let passage = mention.passage(&long).unwrap();
        assert!(passage.chars().count() <= PASSAGE_CHARS + 1, "{passage}");
        assert!(passage.contains("é @Lee after"), "{passage}");
    }

    #[test]
    fn a_link_to_a_longer_title_is_no_link_to_the_note() {
        let id = Uuid::from_u128(7);
        let link = |title: &str, body: &str| {
            let subject = named(Kind::Note.name(), id, title);
            Mention::new(&Key::Core(Kind::Note, id), &subject).passage(body)
        };
        for body in ["[[Trip]]", "[[Trip|Trip]]"] {
            assert_eq!(link("Trip", body).as_deref(), Some("Trip"), "{body}");
        }
        assert!(link("Trip", "[[Trip#Food]]").is_some());
        assert_eq!(link("Trip", "[[Trip to Rome]]"), None);
        assert!(link("Trip to…", "[[Trip to Rome]]").is_some());
    }

    fn named(kind: &str, id: Uuid, title: &str) -> Named {
        Named {
            kind: kind.into(),
            id,
            title: title.into(),
            at: NaiveDateTime::default(),
            date: NaiveDate::default(),
            place: Place::Past,
            status: None,
            repeats: None,
            sealed: false,
            untrusted: true,
            of: None,
            how: Vec::new(),
            passage: None,
        }
    }

    #[test]
    fn an_answer_too_long_for_a_model_drops_the_last_of_the_largest_kind_and_counts_them() {
        let row = |kind: &str, n: u32| Named {
            at: NaiveDateTime::default() + TimeDelta::days(i64::from(n)),
            ..named(kind, Uuid::from_u128(u128::from(n)), &"t".repeat(100))
        };
        let group = |kind: &str, n: u32| {
            let rows = (0..n).map(|n| row(kind, n)).collect();
            Group::new(kind.into(), rows, n as usize, 20)
        };
        let mut found = Connections {
            subject: row("project", 99),
            groups: vec![group("note", 30), group("task", 2)],
            encrypted: Vec::new(),
        };
        found.fit(2_000);
        let json = found.json();
        assert!(json["connections"].to_string().chars().count() <= 2_002);
        let kept = found.groups[0].rows.len();
        assert_eq!(json["more"], json!({ "note": 30 - kept }));
        assert_eq!(found.groups[0].rows[0].id, Uuid::from_u128(29));
        assert_eq!(found.groups[1].rows.len(), 2);
    }
}
