//! `POST /ai/suggestions`: new tasks, events, notes, people and links the
//! user's model reads in note paragraphs. Nothing is stored; the app makes
//! an accepted suggestion through the record's own create route. A cheap
//! model first labels each paragraph, and only labelled ones go on to the
//! user's model. Results are kept in memory by paragraph text, so an
//! unchanged paragraph never reaches a model twice. With a decision model
//! set up, the decision model labels the paragraphs and decides which
//! suggestions are records the app sent as candidates. Encrypted notes reach
//! any model only with `allow_sealed`.
use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use aquamarine_core::dates::DateOrder;
use aquamarine_core::people::EVERYDAY;
use aquamarine_core::typo::{self, WEEKDAYS, distance as typo_distance};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{Datelike, NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::checks::{self, Check};
use super::decision::{Decision, Saved};
use super::person_details;
use super::providers::{self, Stored as Provider, anthropic_messages, openai_chat};
use super::references::{
    self, Candidate, Grouped, NEW, ProposedReferences, RECORD, Reference, ReferenceResolver,
};
use super::usage::Tokens;
use super::values::{self, LineValue, Spec};
use super::{clock_words, internal, require_ai_enabled};
use crate::ai_hours::Hours;
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::routes::tasks::Ws;
use crate::routes::{captures, sealed};
use crate::{ApiError, AppState, time};

pub struct SuggestionsController;

impl Controller for SuggestionsController {
    const PATH: &'static str = "ai/suggestions";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/ai/suggestions", post(create))
}

const MAX_PARAGRAPHS: usize = 8;
const MAX_CHARS: usize = 2_000;
const MIN_CONFIDENCE: f64 = 0.35;
/// Requests that reach a model, per user.
const RATE: u32 = 30;
const RATE_WINDOW: Duration = Duration::from_secs(60);
/// The labelling model for an Anthropic provider. Other providers label
/// with their own model, since their cheapest one is not known.
const CLASSIFIER_MODEL: &str = "claude-haiku-5-5";
const CLASSIFY_TOKENS: u32 = 2_048;
/// A paragraph goes on to stage two for each kind scored at least this.
const FLAG_AT: f64 = 0.5;
const EXTRACT_TOKENS: u32 = 4_096;
pub(super) const KINDS: [&str; 5] = ["task", "event", "note", "person", "link"];
/// A label that only picks paragraphs to check for mistakes.
const CLAIM: &str = "claim";
const KINDS_AND_CLAIM: [&str; 6] = ["task", "event", "note", "person", "link", CLAIM];
/// Shorter paragraphs are never checked for mistakes.
const MIN_CHECK_WORDS: usize = 6;
const CLAIM_LINE: &str = "- claim: states a fact that could be wrong: a definition, \
formula, number, date, name of a concept or what some code does. Plans, opinions, \
questions and the writer's own life are not claims.";
const CANDIDATE_KINDS: [&str; 6] = ["task", "event", "note", "person", "link", RECORD];
/// A title longer than this is left blank.
const MAX_TITLE: usize = 60;
/// The model's flat field set; each kind keeps its own.
const FIELDS: [&str; 7] = [
    "title",
    "due_on",
    "scheduled_at",
    "starts_at",
    "ends_at",
    "name",
    "url",
];
const DATE_FIELDS: [&str; 4] = ["due_on", "scheduled_at", "starts_at", "ends_at"];
pub(super) const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

/// A kind's fields, and those it lists as blanks when empty.
fn kind_fields(kind: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match kind {
        "task" => (&["title", "due_on", "scheduled_at"], &["title", "due_on"]),
        "event" => (&["title", "starts_at", "ends_at"], &["title", "starts_at"]),
        "note" => (&["title"], &["title"]),
        "person" => (&["title", "name"], &["title", "name"]),
        _ => (&["title", "url"], &["title", "url"]),
    }
}

/// One validated suggestion, before it is matched to a request's
/// paragraph id. Spans count UTF-16 code units, as JavaScript strings do.
#[derive(Clone, Debug, PartialEq)]
struct Found {
    start: usize,
    end: usize,
    kind: &'static str,
    fields: Map<String, Value>,
    blanks: Vec<String>,
    confidence: f64,
    /// The candidate this is, with its probability.
    same_as: Option<(String, f64)>,
    /// How likely this is the writer's own plan, when the model said.
    owner: Option<f64>,
}

impl Found {
    fn json(&self, paragraph: &str, group: Option<&str>) -> Value {
        let mut out = json!({
            "paragraph_id": paragraph,
            "span": [self.start, self.end],
            "kind": self.kind,
            "fields": self.fields,
            "blanks": self.blanks,
            "confidence": self.confidence,
            "label": label(self.kind, &self.fields, &self.blanks),
        });
        if let Some((id, p)) = &self.same_as {
            out["same_as"] = json!({ "id": id, "p": p });
        }
        if let Some(owner) = self.owner {
            out["owner"] = json!(owner);
        }
        if let Some(group) = group {
            out["group"] = json!(group);
        }
        out
    }

    /// Takes out a time in the hours without AI that the note's words don't
    /// give. An event's becomes a blank, and a task keeps the day.
    fn leave_out_hours(&mut self, hours: &Hours, ws: &Ws, p: &Paragraph) {
        let (field, minutes) = match self.kind {
            "event" => ("starts_at", 60),
            _ => ("scheduled_at", ws.default_minutes),
        };
        let read = |key: &str| {
            let text = self.fields.get(key)?.as_str()?;
            let at = NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").ok()?;
            Some((at, time::local(ws.zone, at)))
        };
        let Some((wall, start)) = read(field) else {
            return;
        };
        let end = read("ends_at").map_or(start + TimeDelta::minutes(minutes), |(_, end)| end);
        let said = [&p.text, &p.context]
            .iter()
            .any(|text| clock_words::names(text, ws, start, false));
        if said || hours.within((start, end)).is_empty() {
            return;
        }
        self.fields.remove(field);
        if self.kind == "event" {
            self.fields.remove("ends_at");
            self.blanks.push(field.into());
        } else if !self.fields.contains_key("due_on") {
            self.fields
                .insert("due_on".into(), json!(wall.date().to_string()));
            self.blanks.retain(|blank| blank != "due_on");
        }
    }

    /// What grouping reads: its title or name, and its day.
    fn grouped(&self) -> Grouped<'_> {
        let text = |field: &str| self.fields.get(field).and_then(Value::as_str);
        let day = ["due_on", "starts_at", "scheduled_at"]
            .iter()
            .find_map(|f| text(f))
            .and_then(|v| NaiveDate::parse_from_str(v.get(..10)?, "%Y-%m-%d").ok());
        Grouped {
            kind: self.kind,
            words: text("title").or_else(|| text("name")).unwrap_or(""),
            day,
            same_as: self.same_as.as_ref().map(|(id, _)| id.as_str()),
        }
    }
}

/// The plan shown at the end of the line, such as "task due ___".
fn label(kind: &str, fields: &Map<String, Value>, blanks: &[String]) -> String {
    let (field, word) = match kind {
        "task" => ("due_on", "due"),
        "event" => ("starts_at", "at"),
        "person" => ("name", "name"),
        "link" => ("url", "url"),
        _ => ("title", "title"),
    };
    match fields.get(field).and_then(Value::as_str) {
        Some(value) if !blanks.iter().any(|b| b == field) => {
            let value = value.replace('T', " ");
            if matches!(kind, "person" | "note") {
                format!("{kind} {value}")
            } else {
                format!("{kind} {word} {value}")
            }
        }
        _ => format!("{kind} {word} ___"),
    }
}

type Key = [u8; 32];

/// One paragraph's suggestions, and what the model read its note as.
#[derive(Clone, Debug, Default, PartialEq)]
struct Read {
    found: Vec<Found>,
    note_kind: Option<String>,
    checks: Vec<Check>,
    /// Whether `checks` was asked for; a paragraph read without it is
    /// checked later without reading its records again.
    checked: bool,
    /// The labels' probability that it states facts, kept so a later check
    /// does not label it again.
    claim: Option<f64>,
    /// Kept under a values request's own key, never with suggestions.
    value: Option<LineValue>,
}

/// Suggestions by paragraph with when each was last used, in memory and
/// bounded. A restart empties it.
#[derive(Default)]
pub struct Cache {
    entries: Mutex<HashMap<Key, (Read, u64)>>,
    tick: AtomicU64,
}

impl Cache {
    const LIMIT: usize = 4_096;

    fn get(&self, key: &[u8; 32]) -> Option<Read> {
        let tick = self.tick.fetch_add(1, Ordering::Relaxed);
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let (found, used) = entries.get_mut(key)?;
        *used = tick;
        Some(found.clone())
    }

    fn put(&self, key: [u8; 32], found: Read) {
        let tick = self.tick.fetch_add(1, Ordering::Relaxed);
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if entries.len() >= Self::LIMIT && !entries.contains_key(&key) {
            // Drops the least recently used quarter at once, so a full cache
            // sorts once per LIMIT / 4 inserts.
            let mut ages: Vec<u64> = entries.values().map(|(_, used)| *used).collect();
            ages.sort_unstable();
            let cut = ages[Self::LIMIT / 4];
            entries.retain(|_, (_, used)| *used >= cut);
        }
        entries.insert(key, (found, tick));
    }
}

/// What a paragraph's suggestions depend on besides its text: whose they
/// are, the models that read it, the days relative dates resolved from, the
/// candidates it was matched against and the lines it sits under.
fn cache_key(
    user: Uuid,
    account: Uuid,
    provider: &Provider,
    request: &str,
    days: (NaiveDate, NaiveDate),
    paragraph: &Paragraph,
) -> [u8; 32] {
    let mut hash = Sha256::new();
    for part in [
        user.to_string().as_str(),
        &account.to_string(),
        &provider.id.to_string(),
        provider.kind(),
        provider.model(),
        request,
        &days.0.to_string(),
        &days.1.to_string(),
        &paragraph.context,
        &paragraph.text,
    ] {
        hash.update(part.len().to_le_bytes());
        hash.update(part.as_bytes());
    }
    hash.finalize().into()
}

/// A paragraph, and the headings, lead-in line and parent bullets it sits
/// under, which are read with it but never quoted.
#[derive(Clone)]
pub(super) struct Paragraph {
    id: String,
    pub(super) text: String,
    context: String,
}

const MAX_CONTEXT: usize = 300;

/// A match the app already underlines, in UTF-16 code units.
struct Known {
    paragraph: Option<String>,
    start: usize,
    end: usize,
    kind: String,
}

impl Known {
    /// Whether this match already covers `found`: the same thing at an
    /// overlapping place.
    fn covers(&self, found: &Found) -> bool {
        let same = match self.kind.as_str() {
            "person" => found.kind == "person",
            "record" => matches!(found.kind, "person" | "link"),
            "title" | "page" | "note" => matches!(found.kind, "note" | "link"),
            "tag" => found.kind == "note",
            _ => false,
        };
        same && self.start < found.end && found.start < self.end
    }
}

/// What a request for suggestions sends.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    paragraphs: Option<Value>,
    anchor_date: Option<Value>,
    note: Option<Value>,
    candidates: Option<Value>,
    known: Option<Value>,
    /// For encrypted notes, this covers the decision model too: the app
    /// names its host in the opt-in.
    #[serde(deserialize_with = "super::flag")]
    allow_sealed: bool,
    #[serde(deserialize_with = "super::flag")]
    checks: bool,
    #[serde(deserialize_with = "super::flag")]
    checks_only: bool,
}

fn paragraphs(sent: Option<&Value>) -> Result<Vec<Paragraph>, ApiError> {
    let Some(Value::Array(sent)) = sent else {
        return Err(params::invalid(&["Paragraphs can't be blank".into()]));
    };
    if sent.len() > MAX_PARAGRAPHS {
        return Err(params::invalid(&[format!(
            "Paragraphs are too many (maximum is {MAX_PARAGRAPHS})"
        )]));
    }
    sent.iter()
        .map(|p| {
            let id = p.get("id").map(params::to_s).unwrap_or_default();
            let text = p.get("text").map(params::to_s).unwrap_or_default();
            let context = p
                .get("context")
                .filter(|c| !c.is_null())
                .map(params::to_s)
                .unwrap_or_default();
            if params::blank(&id) {
                return Err(params::invalid(&["Paragraph id can't be blank".into()]));
            }
            if text.chars().count() > MAX_CHARS {
                return Err(params::invalid(&[format!(
                    "Paragraph is too long (maximum is {MAX_CHARS} characters)"
                )]));
            }
            if context.chars().count() > MAX_CONTEXT {
                return Err(params::invalid(&[format!(
                    "Paragraph context is too long (maximum is {MAX_CONTEXT} characters)"
                )]));
            }
            Ok(Paragraph {
                id,
                text,
                context: params::strip(&context).to_string(),
            })
        })
        .collect()
}

/// `known`, each with a two-number `span`. One without a `paragraph_id`
/// belongs to the only paragraph sent.
fn known(sent: Option<&Value>) -> Vec<Known> {
    let Some(Value::Array(sent)) = sent else {
        return Vec::new();
    };
    sent.iter()
        .filter_map(|k| {
            let span = k.get("span")?.as_array()?;
            let [start, end] = span.as_slice() else {
                return None;
            };
            Some(Known {
                paragraph: k.get("paragraph_id").map(params::to_s),
                start: usize::try_from(start.as_u64()?).ok()?,
                end: usize::try_from(end.as_u64()?).ok()?,
                kind: k.get("kind").map(params::to_s).unwrap_or_default(),
            })
        })
        .collect()
}

fn known_for<'a>(known: &'a [Known], paragraph: &str, only: bool) -> Vec<&'a Known> {
    known
        .iter()
        .filter(|k| match &k.paragraph {
            Some(id) => id == paragraph,
            None => only,
        })
        .collect()
}

fn refused(status: StatusCode, message: &str) -> ApiError {
    ApiError::new(status, message)
}

/// `anchor_date`: the note's own day, which relative dates are read from.
fn anchor_date(sent: Option<&Value>) -> Result<Option<NaiveDate>, ApiError> {
    match sent {
        None => Ok(None),
        Some(value) => NaiveDate::parse_from_str(&params::to_s(value), "%Y-%m-%d")
            .map(Some)
            .map_err(|_| params::invalid(&["Anchor date must be a date (YYYY-MM-DD)".into()])),
    }
}

const MAX_NOTE_TITLE: usize = 200;
const MAX_TAGS: usize = 20;
/// The longest tag, app-guessed note kind and model-given note kind.
const MAX_LABEL: usize = 60;

/// `note`: the note's title, tags and the kind the app guessed, as the
/// one line the extract prompt reads, or `None` when it says nothing.
fn about_note(sent: Option<&Value>) -> Result<Option<String>, ApiError> {
    let Some(Value::Object(note)) = sent else {
        return Ok(None);
    };
    let title = note
        .get("title")
        .filter(|t| !t.is_null())
        .map(params::to_s)
        .unwrap_or_default();
    if title.chars().count() > MAX_NOTE_TITLE {
        return Err(params::invalid(&[format!(
            "Note title is too long (maximum is {MAX_NOTE_TITLE} characters)"
        )]));
    }
    let mut tags = Vec::new();
    if let Some(Value::Array(sent)) = note.get("tags") {
        if sent.len() > MAX_TAGS {
            return Err(params::invalid(&[format!(
                "Note tags are too many (maximum is {MAX_TAGS})"
            )]));
        }
        for tag in sent.iter().filter_map(Value::as_str) {
            if tag.chars().count() > MAX_LABEL {
                return Err(params::invalid(&[format!(
                    "Note tag is too long (maximum is {MAX_LABEL} characters)"
                )]));
            }
            let tag = params::strip(params::strip(tag).trim_start_matches('#'));
            if !tag.is_empty() {
                tags.push(Value::from(tag).to_string());
            }
        }
    }
    let kind = note
        .get("kind")
        .and_then(Value::as_str)
        .map(params::strip)
        .filter(|k| {
            !k.is_empty() && k.chars().count() <= MAX_LABEL && !k.chars().any(char::is_control)
        });
    let title = params::strip(&title);
    let mut parts = Vec::new();
    if !title.is_empty() {
        parts.push(format!("titled {}", Value::from(title)));
    }
    if !tags.is_empty() {
        parts.push(format!("tagged {}", tags.join(", ")));
    }
    let mut line = parts.join(", ");
    if let Some(kind) = kind {
        if !line.is_empty() {
            line.push_str("; ");
        }
        line.push_str(&format!("the app reads it as {kind}"));
    }
    Ok((!line.is_empty()).then(|| format!("About this note: {line}.")))
}

/// The model's label for the note: trimmed, at most `MAX_LABEL`
/// characters, and `None` for an ordinary note.
fn note_kind(answer: &Value) -> Option<String> {
    let kind: String = answer
        .get("note_kind")
        .and_then(Value::as_str)
        .map(params::strip)?
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_LABEL)
        .collect();
    let kind = params::strip(&kind);
    (!kind.is_empty()).then(|| kind.to_string())
}

/// `POST /ai/suggestions`.
async fn create(
    ctx: Ctx<SuggestionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let sent: Sent = params.parse()?;
    let paragraphs = paragraphs(sent.paragraphs.as_ref())?;
    let anchor = anchor_date(sent.anchor_date.as_ref())?;
    let about = about_note(sent.note.as_ref())?;
    let candidates = references::candidates(sent.candidates.as_ref(), &CANDIDATE_KINDS)?;
    let known = known(sent.known.as_ref());
    let values = values::spec(&params)?;
    let mut conn = state.pool.acquire().await?;
    let sealed = sealed::current_version(&mut conn, ctx.account.id, "pages")
        .await?
        .is_some();
    if sealed && !sent.allow_sealed {
        return Err(refused(
            StatusCode::CONFLICT,
            "Notes in this workspace are encrypted, so they are not sent to a model.",
        ));
    }
    let Some(chosen) = providers::chosen(&mut conn, ctx.user.id).await? else {
        return Err(refused(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Add an AI provider in Settings > Models and tools first.",
        ));
    };
    let provider = providers::load(&mut conn, chosen)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let decision = Saved::load(&mut conn, ctx.user.id).await?.model_to_ask();
    drop(conn);

    let today = time::today(ctx.zone);
    if let Some(spec) = values {
        return estimate_values(&ctx, &state, provider, spec, &paragraphs, today).await;
    }
    // Only a date format the user chose says how they write 11/12.
    let order = ctx
        .account
        .preferences
        .get("date_format")
        .and_then(Value::as_str)
        .and_then(DateOrder::of_format);
    let days = Days {
        today,
        anchor: anchor.unwrap_or(today),
        order,
    };
    let want_checks = sent.checks;
    let request = format!(
        "{}\n{}\n{}\n{}",
        order.map(order_words).unwrap_or_default(),
        decision
            .as_ref()
            .map(Decision::cache_tag)
            .unwrap_or_default(),
        Value::Array(candidates.iter().map(Candidate::json).collect()),
        about.as_deref().unwrap_or_default()
    );
    let keys: Vec<[u8; 32]> = paragraphs
        .iter()
        .map(|p| {
            cache_key(
                ctx.user.id,
                ctx.account.id,
                &provider,
                &request,
                (days.today, days.anchor),
                p,
            )
        })
        .collect();
    let mut found: Vec<Option<Read>> = paragraphs
        .iter()
        .zip(&keys)
        .map(|(p, key)| {
            if params::blank(&p.text) {
                Some(Read::default())
            } else {
                state.suggestions.get(key)
            }
        })
        .collect();
    // A checks-only request never reads records: a paragraph not in memory
    // is only checked, and nothing is kept for it.
    let checks_only = want_checks && sent.checks_only;
    let unread: Vec<bool> = found.iter().map(Option::is_none).collect();
    if checks_only {
        for each in found.iter_mut().filter(|f| f.is_none()) {
            *each = Some(Read::default());
        }
    }
    let missing: Vec<usize> = (0..paragraphs.len())
        .filter(|&i| found[i].is_none())
        .collect();
    let unchecked: Vec<usize> = (0..paragraphs.len())
        .filter(|&i| {
            want_checks
                && found[i]
                    .as_ref()
                    .is_some_and(|r| !r.checked && !params::blank(&paragraphs[i].text))
        })
        .collect();
    let mut trace = None;
    if !(missing.is_empty() && unchecked.is_empty())
        && state.rate_limits.exceeded_for(
            "ai/suggestions",
            None,
            Some(ctx.user.id),
            RATE,
            RATE_WINDOW,
        )
    {
        return Err(refused(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many suggestion requests. Try again in a minute.",
        ));
    }
    if !unchecked.is_empty() {
        let asked: Vec<Paragraph> = unchecked.iter().map(|&i| paragraphs[i].clone()).collect();
        let claims: Vec<Option<f64>> = unchecked
            .iter()
            .map(|&i| found[i].as_ref().and_then(|r| r.claim))
            .collect();
        let (provider, about) = (provider.clone(), about.clone());
        let checked = tokio::task::spawn_blocking(move || {
            check_only(&provider, &asked, &claims, about.as_deref())
        })
        .await
        .map_err(|_| internal("the mistake check panicked"))?;
        for (&i, found_checks) in unchecked.iter().zip(checked.into_iter().flatten()) {
            if let Some(read) = &mut found[i] {
                read.checks = found_checks;
                read.checked = true;
                if !unread[i] {
                    state.suggestions.put(keys[i], read.clone());
                }
            }
        }
    }
    if !missing.is_empty() {
        // Known matches stay out of the prompt: the cache key does not cover
        // them, so they are filtered below instead.
        let asked: Vec<Paragraph> = missing.iter().map(|&i| paragraphs[i].clone()).collect();
        let zone = ctx.zone;
        let read = tokio::task::spawn_blocking(move || {
            suggest(
                &provider,
                decision.as_ref(),
                &asked,
                &candidates,
                about.as_deref(),
                days,
                zone,
                want_checks,
            )
        })
        .await
        .map_err(|_| internal("the suggestion request panicked"))?;
        let (read, ran) = read.map_err(|message| refused(StatusCode::BAD_GATEWAY, &message))?;
        trace = Some(ran);
        for (&i, each) in missing.iter().zip(read) {
            state.suggestions.put(keys[i], each.clone());
            found[i] = Some(each);
        }
    }
    let unchecked_ids: Vec<&str> = paragraphs
        .iter()
        .zip(&found)
        .filter(|(p, each)| {
            want_checks && !params::blank(&p.text) && each.as_ref().is_none_or(|r| !r.checked)
        })
        .map(|(p, _)| p.id.as_str())
        .collect();
    let checks: Vec<Value> = paragraphs
        .iter()
        .zip(&found)
        .flat_map(|(p, each)| {
            each.iter()
                .flat_map(|r| r.checks.iter())
                .map(|c| c.json(&p.id))
                .collect::<Vec<_>>()
        })
        .collect();
    // A request answered partly or wholly from memory keeps the label its
    // paragraphs were read with.
    let note_kind = found
        .iter()
        .flatten()
        .find_map(|each| each.note_kind.clone());

    if let Some(hours) = Hours::of(&ctx.account.preferences) {
        let ws = Ws::of(&ctx);
        for (p, read) in paragraphs.iter().zip(&mut found) {
            for each in read.iter_mut().flat_map(|r| r.found.iter_mut()) {
                each.leave_out_hours(&hours, &ws, p);
            }
        }
    }

    let only = paragraphs.len() == 1;
    let kept: Vec<(&str, Found)> = paragraphs
        .iter()
        .zip(found)
        .flat_map(|(p, each)| {
            let covering = known_for(&known, &p.id, only);
            each.unwrap_or_default()
                .found
                .into_iter()
                .filter(|f| !covering.iter().any(|k| k.covers(f)))
                .map(|f| (p.id.as_str(), f))
                .collect::<Vec<_>>()
        })
        .collect();
    let grouped: Vec<Grouped> = kept.iter().map(|(_, f)| f.grouped()).collect();
    let groups = references::groups(&grouped);
    let suggestions: Vec<Value> = kept
        .iter()
        .zip(&groups)
        .map(|((id, f), group)| f.json(id, group.as_deref()))
        .collect();
    Ok(Json(json!({
        "suggestions": suggestions,
        "note_kind": note_kind,
        "checks": checks,
        // Paragraphs whose check failed, asked for again later.
        "unchecked": unchecked_ids,
        "trace": trace.as_ref().map(Trace::json),
    })))
}

/// A request with `values`: only each paragraph's value comes back, kept
/// in memory under keys of their own.
async fn estimate_values(
    ctx: &Ctx<SuggestionsController>,
    state: &AppState,
    provider: Provider,
    spec: Spec,
    paragraphs: &[Paragraph],
    today: NaiveDate,
) -> Result<Json<Value>, ApiError> {
    let request = spec.cache_tag();
    let keys: Vec<Key> = paragraphs
        .iter()
        .map(|p| {
            cache_key(
                ctx.user.id,
                ctx.account.id,
                &provider,
                &request,
                (today, today),
                p,
            )
        })
        .collect();
    let mut found: Vec<Option<Option<LineValue>>> = paragraphs
        .iter()
        .zip(&keys)
        .map(|(p, key)| {
            if params::blank(&p.text) {
                Some(None)
            } else {
                state.suggestions.get(key).map(|r| r.value)
            }
        })
        .collect();
    let missing: Vec<usize> = (0..paragraphs.len())
        .filter(|&i| found[i].is_none())
        .collect();
    if !missing.is_empty() {
        if state.rate_limits.exceeded_for(
            "ai/suggestions",
            None,
            Some(ctx.user.id),
            RATE,
            RATE_WINDOW,
        ) {
            return Err(refused(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many suggestion requests. Try again in a minute.",
            ));
        }
        let asked: Vec<Paragraph> = missing.iter().map(|&i| paragraphs[i].clone()).collect();
        let estimated =
            tokio::task::spawn_blocking(move || values::estimate(&provider, &spec, &asked))
                .await
                .map_err(|_| internal("the value estimate panicked"))?
                .map_err(|message| refused(StatusCode::BAD_GATEWAY, &message))?;
        for (&i, value) in missing.iter().zip(estimated) {
            state.suggestions.put(
                keys[i],
                Read {
                    value: value.clone(),
                    ..Read::default()
                },
            );
            found[i] = Some(value);
        }
    }
    let values: Vec<Value> = paragraphs
        .iter()
        .zip(&found)
        .filter_map(|(p, v)| v.as_ref()?.as_ref().map(|v| v.json(&p.id)))
        .collect();
    Ok(Json(json!({
        "suggestions": [],
        "note_kind": null,
        "checks": [],
        "unchecked": [],
        "values": values,
        "trace": null,
    })))
}

// A macro, so `concat!` can put the same words in every prompt.
macro_rules! person_meaning {
    () => {
        "a named person the writer knows or deals with, such as anyone they meet, call or \
message, or a name under \"Attendees:\"; a name you do not recognise counts even with no \
context, as in \"Priya got the promotion\" or a bare list of names; a musician, author, \
politician or other public figure whom the writer only mentions does not count, whether you \
recognise the name or the text shows it, as in \"listening to Mereba's new album\"; a \
character in a story or game never counts, even one the writer made up, as in \"Kael drew \
his sword\""
    };
}
/// What counts as a person, for the decision model's question too.
pub(super) const PERSON: &str = person_meaning!();

const CLASSIFY_SYSTEM: &str = concat!(
    "You sort paragraphs from a person's own notes. For each \
paragraph id, give every choice the probability, from 0 to 1, that the paragraph asks \
for or clearly mentions a new record of that kind:
- task: something the writer has to do
- event: something that happens at a time or on a day
- note: a topic worth a note of its own
- person: ",
    person_meaning!(),
    "
- link: a web address
A paragraph may start with \"(under: ...)\": the headings and lines it sits under. \
Score the paragraph itself, read in that context, so \"pay rent\" under \"next week i \
need to:\" is a task. Shorthand counts: \"greg -> send slides\", \"TODO call bank\" and \
\"[ ] book flights\" are tasks, \"mtg w/ greg tmrw 3pm\" an event. Notes are written fast, \
with typos, shorthand, missing capitals and punctuation and any word order \
(\"landlord - call him fridy\" is a task): score what the writer means. Something \
already done (\"called mum\"), a question or a maybe is no task or event. Only the \
writer's own plans are tasks or events: a character's plan in a story, a step in an \
example, recipe or how-to, or the sender's own plans in a pasted email are not.
Most paragraphs mention none, so most probabilities are low."
);

const EXTRACT_SYSTEM: &str = concat!(
    "You read paragraphs from a person's own notes and propose \
new records: task, event, note, person or link.

Rules:
- Notes are written fast and informally: typos (\"fridy\", \"tomorow\", \"alcie\"), \
shorthand, fragments, missing capitals and punctuation, and any word order \
(\"landlord - call him fri\", \"friday: landlord call\", \"need 2 pay rent\"). Read what \
the writer means. Titles and names are spelled correctly; quote and date_words keep \
the writer's spelling.
- quote is the exact words from the paragraph the record comes from, copied character \
for character.
- Fill a field only with what the paragraph says. If it does not say it, leave the \
field as an empty string and put its name in blanks. Never guess a date, time, name \
or address.
- Dates: due_on is YYYY-MM-DD. scheduled_at, starts_at and ends_at are local times as \
YYYY-MM-DDTHH:MM; an event with no clock time is all day, and its starts_at is \
YYYY-MM-DD. Resolve words like \"tomorrow\" or \"Friday\" from the date given. \
date_words is the exact words that state the date or time, or an empty string.
- Month-day dates like \"december 4th\", \"dec 4\" or \"4th of dec\" are the next \
such day. \"by <date>\" is a deadline: the task is due that date.
- Notes use shorthand for dates and times: tmrw, tmr or tom (tomorrow), tdy (today), \
mon, tue, weds, thu, thurs, fri, sat, sun, next wk, eod (end of today), eow (Friday this \
week), eom (last day of the month), \"in 2 days\", \"in 3 wks\", \"fri am\", noon, \
midnight, 3p or 3pm, 3:30p, 15:00, \"@ 5\" (5pm), ranges like 2-4pm or 9-10:30 (start and \
end). Read a numeric date like 11/20 in the order the user writes them when that is \
given, else in the only order that makes a real date; when both numbers are 12 or less \
and no order is given, leave the date blank.
- A paragraph may have a <context>: the headings, the line ending in \":\" and the \
bullets it sits under. Read the paragraph in that context, but quote only the \
paragraph, never the context. When the paragraph names no date, a date the context \
names applies to it, and date_words are then those words from the context. When the \
context says \"next week\", a weekday in the paragraph is that day of next week.
- Notes use shorthand words: w/ (with), re or re: (about), b4 (before), asap, mtg \
(meeting), appt (appointment), fu or f/u (follow up). Write titles out in full words.
- Dictated notes have no punctuation, spell numbers out (\"three thirty\" is 15:30 or \
3:30 by context, \"the fourth\" is the 4th), use words that sound alike (\"for pm\" is \
4pm, \"to\" for 2) and correct themselves (\"tuesday no wait wednesday\", \"at 3 \
actually 4\"): use the correction, and date_words are only the corrected words.
- A paragraph about several things gets one proposal for each, each quoting its own \
words: \"meeting at 10 next tue, cooking wings with Greg on Saturday at 6\" is two \
events and a person.
- Tasks and events are only the writer's own plans. A character's plan in a story or \
book, a step in an example, test case, how-to or recipe, code, lyrics, quotes, the \
sender's own plans in a pasted email or message, and template or checklist items meant \
for reuse are not: \"Nick must decide whether to tell Tom on Friday\", \"Given the user \
clicks submit on Monday\" and \"stir for 5 minutes\" are no task or event. What a brief or \
programme says everyone does is no task: \"every team demos on Sunday\". Lines in the \
writer's own voice, such as \"- finish essay draft by fri\", and action items the \
writer notes for others, such as \"greg -> send slides\", still are. A request to the \
writer in a pasted email (\"please send me the guest list by thursday\") is a task with \
owner about 0.6. An itinerary or schedule with concrete upcoming dates is the writer's \
own events.
- Task or event: an event has a clock time (\"at 3\", \"2:30\", \"noon\") or is an \
appointment or occasion (dentist, doctor, appt, class, flight, exam, party, dinner \
reservation). Meeting, seeing or catching up with someone on a day with no clock time \
is a task due that day. Calling, paying, sending, booking or finishing something is a \
task, due on a day if one is given. A to-do with no day is still a task, with due_on \
blank. \"need to\", \"must\" and the like are about their own clause only: \"need to pay \
rent friday, and dinner with Theo saturday 7pm\" is a task and an event. A verb that \
takes both is about both: \"need to cancel gym friday and yoga saturday\" is two tasks, \
cancel gym and cancel yoga. A task whose words name a clock time has it in scheduled_at.
- A line starting with TODO, todo or [ ] is a task. \"greg -> send slides\", \
\"greg → send slides\" and \"greg to send deck by fri\" are tasks for that person, titled \
as what they do (\"Greg sends slides\"), and the name is also a person.
- A person is ",
    person_meaning!(),
    ". A public figure who is an existing record is a person.
- Under a line like \"Attendees:\" or \"Present:\", each name is a person. Under a \
heading or line like \"Action items:\", \"AIs:\" or \"Next steps:\", each line is a task.
- Something already done or past (\"met with greg yesterday\", \"called mum\"), a \
question (\"should i call the bank?\") or a maybe (\"maybe someday learn piano\", \"if \
it rains friday\") is no task or event; at most the people in it.
- A task uses title, due_on and scheduled_at. An event uses title, starts_at and \
ends_at. A note uses title. A person uses title and name. A link uses title and url.
- A person also has birthday, email and job when the paragraph says them about that \
very person, and never for two people unless it says so of both. Only a new record \
has them. birthday is --MM-DD, or YYYY-MM-DD when their birth year is written with the \
day; give it only for a day and a month in the text, and never work out a year from an \
age. email is copied character for character. job is their role in the paragraph's own \
words and language, such as \"potter\" or \"teaches physics\", and never where they \
work.
- title is a short name for the record in your own words, at most 60 characters, \
not the whole sentence. A person's title is their name.
- Fields a kind does not use are empty strings.
- confidence is how sure you are the writer wants this record, from 0 to 1.
- owner is the probability, from 0 to 1, that the record is an action or plan of the \
writer themself rather than something the note describes: a character's plan, a step \
in an example, test case, recipe or how-to, the sender's own plan in a pasted email, \
or an answer in an interview.
- note_kind is a short label, at most 60 characters, for what the note is, such as \
\"D&D session notes\", \"fiction draft\", \"packing list template\", \"pasted email\" or \
\"meeting notes\", or an empty string for an ordinary personal note or to-do list. A \
line \"About this note:\" gives the note's title, tags and what the app reads it as; \
use it to judge what the note is and whose plans its lines are, but never quote it.
- same_as is the id of the existing record the proposal is about, from the list of \
existing records, or \"new\". same_as_p is the probability, from 0 to 1, that it is \
that record. A link can be about an existing note.
- An existing record of kind \"person\" is someone the user already has; a name that \
is one of them, written in any case (\"greg\" for Greg), is a person with that same_as. \
An existing record of kind \"record\" is an entry in the collection it names, such as a \
recipe; words that name one are a link with that same_as and its title.
- Propose nothing for a paragraph that asks for nothing."
);

fn classify_schema(choices: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": {
            "paragraphs": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "scores": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "choice": { "type": "string", "enum": choices },
                                    "p": { "type": "number" },
                                },
                                "required": ["choice", "p"],
                                "additionalProperties": false,
                            },
                        },
                    },
                    "required": ["id", "scores"],
                    "additionalProperties": false,
                },
            },
        },
        "required": ["paragraphs"],
        "additionalProperties": false,
    })
}

// The same schema for every request, so the provider compiles it once:
// `same_as` is a plain string, and an id that is not a candidate is dropped
// by `references::pick`.
fn extract_schema() -> Value {
    let mut properties = Map::new();
    properties.insert("paragraph".into(), json!({ "type": "string" }));
    properties.insert("quote".into(), json!({ "type": "string" }));
    properties.insert("kind".into(), json!({ "type": "string", "enum": KINDS }));
    for field in FIELDS {
        properties.insert(field.into(), json!({ "type": "string" }));
    }
    properties.insert("date_words".into(), json!({ "type": "string" }));
    properties.insert(
        "blanks".into(),
        json!({ "type": "array", "items": { "type": "string", "enum": FIELDS } }),
    );
    properties.insert("confidence".into(), json!({ "type": "number" }));
    properties.insert("same_as".into(), json!({ "type": "string" }));
    properties.insert("same_as_p".into(), json!({ "type": "number" }));
    properties.insert("owner".into(), json!({ "type": "number" }));
    // Left out of most answers, so a long list of names stays short.
    let required: Vec<String> = properties.keys().cloned().collect();
    for field in person_details::ASKED {
        properties.insert(field.into(), json!({ "type": "string" }));
    }
    json!({
        "type": "object",
        "properties": {
            "note_kind": { "type": "string" },
            "suggestions": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": properties,
                    "required": required,
                    "additionalProperties": false,
                },
            },
        },
        "required": ["note_kind", "suggestions"],
        "additionalProperties": false,
    })
}

pub(super) fn tagged(id: usize, paragraph: &Paragraph) -> String {
    let text = &paragraph.text;
    if paragraph.context.is_empty() {
        format!("<paragraph id=\"{}\">\n{text}\n</paragraph>", id + 1)
    } else {
        format!(
            "<paragraph id=\"{}\">\n<context>\n{}\n</context>\n{text}\n</paragraph>",
            id + 1,
            paragraph.context
        )
    }
}

/// Today, and the day the note is about, which relative dates are read
/// from: today unless the app sent the note's own date.
#[derive(Clone, Copy, Debug)]
struct Days {
    today: NaiveDate,
    anchor: NaiveDate,
    // How the user writes numeric dates, when they chose a date format.
    order: Option<DateOrder>,
}

fn order_words(order: DateOrder) -> &'static str {
    match order {
        DateOrder::MonthDay => "month/day (11/20 is 20 November)",
        DateOrder::DayMonth => "day/month (20/11 is 20 November)",
    }
}

/// The decision model's answer, or else the default's. Its failure is
/// logged by what failed only: never the text or the key.
fn decision_or<T>(
    decision: Option<Result<T, String>>,
    stage: &'static str,
    default: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    match decision {
        Some(Ok(answer)) => Ok(answer),
        Some(Err(error)) => {
            tracing::warn!(stage, %error, "the decision model failed; the default answered instead");
            default()
        }
        None => default(),
    }
}

/// Both stages for the paragraphs not in the cache: each one's validated
/// suggestions, in order, and the model's label for the note, or the
/// message the user sees.
#[allow(clippy::too_many_arguments)]
fn suggest(
    provider: &Provider,
    decision: Option<&Decision>,
    paragraphs: &[Paragraph],
    candidates: &[Candidate],
    about: Option<&str>,
    days: Days,
    zone: Tz,
    want_checks: bool,
) -> Result<(Vec<Read>, Trace), String> {
    let texts = labelled(paragraphs);
    let texts = texts.as_slice();
    // The default's labels also say which paragraphs state facts, so only
    // those are checked for mistakes, now or later from the kept score.
    let default = || ModelClassifier { provider }.classify(texts, &KINDS_AND_CLAIM);
    let mut trace = Trace {
        labelled_by: if decision.is_some() {
            "decision"
        } else {
            "default"
        },
        ..Trace::default()
    };
    let mut scores = match decision.map(|d| d.classify(texts, &KINDS)) {
        Some(Err(error)) => {
            tracing::warn!(stage = "labels", %error, "the decision model failed; the default answered instead");
            trace.labelled_by = "default after the decision model failed";
            default()?
        }
        Some(Ok(scores)) => scores,
        None => default()?,
    };
    let mut flagged = flag(&scores);
    // A decision model that flags nothing may be scoring low across the
    // board, so the default gets a say.
    if flagged.is_empty() && decision.is_some() && trace.labelled_by == "decision" {
        scores = default()?;
        flagged = flag(&scores);
        trace.labelled_by = "default after the decision model flagged nothing";
    }
    flag_people(&mut flagged, paragraphs, candidates);
    trace.flagged = flagged.len();
    let (read, checked) = std::thread::scope(|s| {
        let checking = want_checks
            .then(|| s.spawn(|| check_claims(provider, paragraphs, texts, Some(&scores), about)));
        let read = propose(
            provider, decision, paragraphs, candidates, about, days, zone, &flagged, &mut trace,
        );
        let checked = checking.map(|h| {
            h.join()
                .unwrap_or_else(|_| Err("the mistake check panicked".into()))
        });
        (read, checked)
    });
    let mut read = read?;
    for (each, s) in read.iter_mut().zip(&scores) {
        each.claim = s.iter().find(|s| s.choice == CLAIM).map(|s| s.p);
    }
    if let Some(found) = checked.and_then(logged) {
        for (each, found) in read.iter_mut().zip(found) {
            each.checks = found;
            each.checked = true;
        }
    }
    Ok((read, trace))
}

/// The mistakes in paragraphs whose records were read earlier without a
/// check; `None` when the check failed.
fn check_only(
    provider: &Provider,
    paragraphs: &[Paragraph],
    claims: &[Option<f64>],
    about: Option<&str>,
) -> Option<Vec<Vec<Check>>> {
    let texts = labelled(paragraphs);
    // Labelled again only when a paragraph has no kept claim score.
    let kept: Option<Vec<Vec<Score>>> = claims
        .iter()
        .map(|c| c.map(|p| vec![Score { choice: CLAIM, p }]))
        .collect();
    logged(check_claims(
        provider,
        paragraphs,
        &texts,
        kept.as_deref(),
        about,
    ))
}

/// The checks, or a log line without the error, which can quote the note.
fn logged(checked: Result<Vec<Vec<Check>>, String>) -> Option<Vec<Vec<Check>>> {
    checked
        .inspect_err(|_| tracing::warn!(stage = "checks", "the mistake check failed"))
        .ok()
}

/// A paragraph as the classifiers read it: with the lines it sits under.
fn labelled(paragraphs: &[Paragraph]) -> Vec<String> {
    paragraphs
        .iter()
        .map(|p| {
            if p.context.is_empty() {
                p.text.clone()
            } else {
                format!("(under: {})\n{}", p.context.replace('\n', " / "), p.text)
            }
        })
        .collect()
}

/// Mistakes by paragraph, checking only the paragraphs labelled as stating
/// facts. Labels without a claim score (a decision model's, or none) are
/// asked for again from the cheap model, for that score alone.
fn check_claims(
    provider: &Provider,
    paragraphs: &[Paragraph],
    texts: &[String],
    scores: Option<&[Vec<Score>]>,
    about: Option<&str>,
) -> Result<Vec<Vec<Check>>, String> {
    let scored = scores.filter(|s| s.iter().flatten().any(|s| s.choice == CLAIM));
    let asked;
    let scores = match scored {
        Some(scores) => scores,
        None => {
            asked = ModelClassifier { provider }.classify(texts, &[CLAIM])?;
            &asked[..]
        }
    };
    let claimed = claims(scores, paragraphs);
    let mut out = vec![Vec::new(); paragraphs.len()];
    if claimed.is_empty() {
        return Ok(out);
    }
    let asked: Vec<Paragraph> = claimed.iter().map(|&i| paragraphs[i].clone()).collect();
    for (&i, each) in claimed.iter().zip(checks::check(provider, &asked, about)?) {
        out[i] = each;
    }
    Ok(out)
}

/// The paragraphs worth checking for mistakes: those of a few words the
/// labels say state facts.
fn claims(scores: &[Vec<Score>], paragraphs: &[Paragraph]) -> Vec<usize> {
    (0..paragraphs.len())
        .filter(|&i| words_of(&paragraphs[i].text).count() >= MIN_CHECK_WORDS)
        .filter(|&i| {
            scores
                .get(i)
                .is_some_and(|s| s.iter().any(|s| s.choice == CLAIM && s.p >= FLAG_AT))
        })
        .collect()
}

/// The records proposed for the `flagged` paragraphs.
#[allow(clippy::too_many_arguments)]
fn propose(
    provider: &Provider,
    decision: Option<&Decision>,
    paragraphs: &[Paragraph],
    candidates: &[Candidate],
    about: Option<&str>,
    days: Days,
    zone: Tz,
    flagged: &[(usize, Vec<&'static str>)],
    trace: &mut Trace,
) -> Result<Vec<Read>, String> {
    let mut out = vec![Vec::new(); paragraphs.len()];
    if flagged.is_empty() {
        return Ok(vec![Read::default(); paragraphs.len()]);
    }
    let mut prompt = format!(
        "Today is {} in the time zone {}.\n",
        days.today.format("%A %-d %B %Y (%Y-%m-%d)"),
        zone.name()
    );
    if days.anchor != days.today {
        prompt.push_str(&format!(
            "The note is dated {}. Read words like \"tomorrow\" or \"Friday\" from that day, not from today.\n",
            days.anchor.format("%A %-d %B %Y (%Y-%m-%d)")
        ));
    }
    if let Some(order) = days.order {
        prompt.push_str(&format!(
            "The user writes numeric dates as {}.\n",
            order_words(order)
        ));
    }
    if let Some(about) = about {
        prompt.push_str(about);
        prompt.push('\n');
    }
    prompt.push('\n');
    if candidates.is_empty() {
        prompt.push_str("Existing records: none.\n\n");
    } else {
        prompt.push_str("Existing records, one JSON object per line:\n");
        for c in candidates {
            prompt.push_str(&format!("{}\n", c.json()));
        }
        prompt.push('\n');
    }
    for (i, kinds) in flagged {
        prompt.push_str(&tagged(*i, &paragraphs[*i]));
        prompt.push_str(&format!("\nKinds seen: {}.\n\n", kinds.join(", ")));
    }
    let extracted = structured(
        provider,
        EXTRACT_SYSTEM,
        prompt.trim_end().to_string(),
        "propose_records",
        extract_schema(),
        EXTRACT_TOKENS,
        false,
    )?;
    // Each kept suggestion with its paragraph, quote and the model's answer
    // about the existing records.
    let mut kept: Vec<(usize, Found, String, (String, f64))> = Vec::new();
    let proposed = extracted
        .get("suggestions")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice);
    trace.proposed = proposed.len();
    for raw in proposed {
        let Some(i) = raw
            .get("paragraph")
            .map(params::to_s)
            .and_then(|id| id.trim().parse::<usize>().ok())
            .and_then(|n| n.checked_sub(1))
            .filter(|i| flagged.iter().any(|(f, _)| f == i))
        else {
            continue;
        };
        if let Some(mut found) = validate(raw, &paragraphs[i], days.anchor, zone) {
            if found.kind == "person" {
                let text = &paragraphs[i].text;
                let details = person_details::details(raw, text, days.order, days.today);
                found.fields.extend(details);
            }
            let quote = raw.get("quote").map(params::to_s).unwrap_or_default();
            let same_as = (
                raw.get("same_as")
                    .map(params::to_s)
                    .unwrap_or_else(|| NEW.into()),
                raw.get("same_as_p").and_then(Value::as_f64).unwrap_or(0.0),
            );
            kept.push((i, found, quote, same_as));
        }
    }
    for (i, paragraph) in paragraphs.iter().enumerate() {
        let mut people: Vec<&mut Map<String, Value>> = kept
            .iter_mut()
            .filter(|(at, found, ..)| *at == i && found.kind == "person")
            .map(|(_, found, ..)| &mut found.fields)
            .collect();
        person_details::own_only(&mut people, &paragraph.text, days.order);
    }
    // Only suggestions with a candidate of a kind they fit are decided.
    let (asked, answers): (Vec<Reference>, Vec<(String, f64)>) = kept
        .iter()
        .filter_map(|(i, found, quote, same_as)| {
            let choices: Vec<&Candidate> =
                candidates.iter().filter(|c| c.fits(found.kind)).collect();
            (!choices.is_empty()).then(|| {
                let reference = Reference {
                    kind: found.kind,
                    title: found
                        .fields
                        .get("title")
                        .or_else(|| found.fields.get("name"))
                        .and_then(Value::as_str),
                    quote,
                    paragraph: &paragraphs[*i].text,
                    choices,
                };
                (reference, same_as.clone())
            })
        })
        .unzip();
    let resolved = if asked.is_empty() {
        Vec::new()
    } else {
        decision_or(decision.map(|d| d.resolve(&asked)), "references", || {
            ProposedReferences { answers }.resolve(&asked)
        })?
    };
    let picks: Vec<Option<(String, f64)>> = asked
        .iter()
        .zip(&resolved)
        .map(|(r, p)| references::pick(r, p))
        .collect();
    let mut picks = picks.into_iter();
    for (i, mut found, _, _) in kept {
        if candidates.iter().any(|c| c.fits(found.kind)) {
            found.same_as = picks.next().flatten();
        }
        out[i].push(found);
        trace.kept += 1;
    }
    let note_kind = note_kind(&extracted);
    let read = out
        .into_iter()
        .map(|found| Read {
            found,
            note_kind: note_kind.clone(),
            checks: Vec::new(),
            checked: false,
            claim: None,
            value: None,
        })
        .collect();
    Ok(read)
}

fn flag(scores: &[Vec<Score>]) -> Vec<(usize, Vec<&'static str>)> {
    scores
        .iter()
        .enumerate()
        .filter_map(|(i, scores)| {
            let kinds: Vec<&'static str> = scores
                .iter()
                .filter(|s| s.p >= FLAG_AT && s.choice != CLAIM)
                .map(|s| s.choice)
                .collect();
            (!kinds.is_empty()).then_some((i, kinds))
        })
        .collect()
}

/// Titles that a name starts with, which alone name no one.
pub(super) const TITLES: &[&str] = &["dr", "mr", "mrs", "ms", "mx", "prof", "the"];

/// Whether `text` has a person's whole name in any case, or their first name
/// with a capital. An everyday word that starts a sentence is no name.
fn names_person(text: &str, title: &str) -> bool {
    let name: Vec<String> = words_of(title).map(str::to_lowercase).collect();
    let Some(first) = name.first() else {
        return false;
    };
    let words: Vec<String> = words_of(text).map(str::to_lowercase).collect();
    if name.len() > 1 && words.windows(name.len()).any(|w| w == name) {
        return true;
    }
    if TITLES.contains(&first.as_str()) {
        return false;
    }
    let everyday = EVERYDAY.contains(&first.as_str());
    text.split(['.', '!', '?', ':', '\n']).any(|sentence| {
        words_of(sentence).enumerate().any(|(i, word)| {
            word.starts_with(char::is_uppercase)
                && word.to_lowercase() == *first
                && !(everyday && i == 0)
        })
    })
}

/// Flags a paragraph for `person` when it names a person sent as a
/// candidate. The labels are made without the candidates, so they leave out
/// a public figure whom the user has in People.
fn flag_people(
    flagged: &mut Vec<(usize, Vec<&'static str>)>,
    paragraphs: &[Paragraph],
    candidates: &[Candidate],
) {
    for (i, paragraph) in paragraphs.iter().enumerate() {
        let named = candidates
            .iter()
            .any(|c| c.kind == "person" && names_person(&paragraph.text, &c.title));
        if !named || done(&paragraph.text) {
            continue;
        }
        match flagged.binary_search_by_key(&i, |(at, _)| *at) {
            Ok(at) if flagged[at].1.contains(&"person") => {}
            Ok(at) => flagged[at].1.push("person"),
            Err(at) => flagged.insert(at, (i, vec!["person"])),
        }
    }
}

/// How one request went, by count only: no text, so the app can show it.
#[derive(Debug, Default)]
struct Trace {
    labelled_by: &'static str,
    flagged: usize,
    proposed: usize,
    kept: usize,
}

impl Trace {
    fn json(&self) -> Value {
        json!({
            "labelled_by": self.labelled_by,
            "flagged": self.flagged,
            "proposed": self.proposed,
            "kept": self.kept,
        })
    }
}

/// One choice's probability for a paragraph.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Score {
    pub(super) choice: &'static str,
    pub(super) p: f64,
}

/// Stage one: a fixed list of choices in, a probability per choice out for
/// each paragraph, in the paragraphs' order. Kept free of any provider's
/// shape so another decision model can stand in for the default.
pub(super) trait SuggestionClassifier {
    fn classify(
        &self,
        paragraphs: &[String],
        choices: &[&'static str],
    ) -> Result<Vec<Vec<Score>>, String>;
}

/// The default: the cheapest model of the user's provider, or the user's
/// own model when the endpoint does not know the cheap one.
struct ModelClassifier<'a> {
    provider: &'a Provider,
}

impl SuggestionClassifier for ModelClassifier<'_> {
    fn classify(
        &self,
        paragraphs: &[String],
        choices: &[&'static str],
    ) -> Result<Vec<Vec<Score>>, String> {
        let provider = self.provider;
        let all: String = paragraphs
            .iter()
            .enumerate()
            .map(|(i, t)| format!("<paragraph id=\"{}\">\n{t}\n</paragraph>", i + 1))
            .collect::<Vec<_>>()
            .join("\n\n");
        let system = if choices.contains(&CLAIM) {
            format!("{CLASSIFY_SYSTEM}\nAlso score:\n{CLAIM_LINE}")
        } else {
            CLASSIFY_SYSTEM.to_string()
        };
        let ask = |p: &Provider, cheap: bool| {
            structured(
                p,
                &system,
                all.clone(),
                "score_paragraphs",
                classify_schema(choices),
                CLASSIFY_TOKENS,
                cheap,
            )
        };
        let answer = if provider.kind() != "anthropic" || provider.model() == CLASSIFIER_MODEL {
            ask(provider, false)
        } else {
            let unknown = format!(
                "{} does not know the model {CLASSIFIER_MODEL}.",
                provider.name()
            );
            match ask(&provider.with_model(CLASSIFIER_MODEL), true) {
                Err(e) if e == unknown => ask(provider, false),
                other => other,
            }
        }?;
        Ok(scores(&answer, paragraphs.len(), choices))
    }
}

/// Each paragraph's probability for every choice, from the model's answer:
/// 0 for a choice or paragraph it left out, clamped to 0..1.
fn scores(answer: &Value, count: usize, choices: &[&'static str]) -> Vec<Vec<Score>> {
    let mut out: Vec<Vec<Score>> = (0..count)
        .map(|_| {
            choices
                .iter()
                .map(|&choice| Score { choice, p: 0.0 })
                .collect()
        })
        .collect();
    for entry in answer
        .get("paragraphs")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(i) = entry
            .get("id")
            .map(params::to_s)
            .and_then(|id| id.trim().parse::<usize>().ok())
            .and_then(|n| n.checked_sub(1))
            .filter(|&i| i < count)
        else {
            continue;
        };
        for given in entry
            .get("scores")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let choice = given.get("choice").map(params::to_s).unwrap_or_default();
            let Some(p) = given.get("p").and_then(Value::as_f64) else {
                continue;
            };
            if let Some(score) = out[i].iter_mut().find(|s| s.choice == choice) {
                score.p = p.clamp(0.0, 1.0);
            }
        }
    }
    out
}

/// One request whose answer must match `schema`: Anthropic's structured
/// output, or a required function call elsewhere. `cheap` asks for little
/// thinking, which only the labelling model is known to accept.
pub(super) fn structured(
    provider: &Provider,
    system: &str,
    user: String,
    name: &str,
    schema: Value,
    max_tokens: u32,
    cheap: bool,
) -> Result<Value, String> {
    structured_counted(provider, system, user, name, schema, max_tokens, cheap).0
}

/// [`structured`], with the tokens that the provider reported.
pub(super) fn structured_counted(
    provider: &Provider,
    system: &str,
    user: String,
    name: &str,
    schema: Value,
    max_tokens: u32,
    cheap: bool,
) -> (Result<Value, String>, Option<Tokens>) {
    let mut tokens = None;
    let mut count = |answer: &Value| tokens = Tokens::of(answer);
    let answer = (|| {
        let unreadable = || format!("{} sent an answer that could not be read.", provider.name());
        if provider.kind() == "anthropic" {
            let mut output = json!({ "format": { "type": "json_schema", "schema": schema } });
            if cheap {
                output["effort"] = json!("low");
            }
            let body = json!({
                "model": provider.model(),
                "max_tokens": max_tokens,
                // Cached once it is long enough; the extract prompt is.
                "system": [{ "type": "text", "text": system, "cache_control": { "type": "ephemeral" } }],
                "messages": [{ "role": "user", "content": user }],
                "output_config": output,
            });
            let message = anthropic_messages(provider, &body)?;
            count(&message);
            match message.get("stop_reason").and_then(Value::as_str) {
                Some("refusal") => return Err("The model declined to do that.".into()),
                Some("max_tokens") => return Err(unreadable()),
                _ => {}
            }
            let text = message
                .get("content")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .find(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .and_then(|b| b.get("text"))
                .map(params::to_s)
                .unwrap_or_default();
            serde_json::from_str(&text).map_err(|_| unreadable())
        } else {
            let body = json!({
                "model": provider.model(),
                "max_tokens": max_tokens,
                "messages": [
                    { "role": "system", "content": system },
                    { "role": "user", "content": user },
                ],
                "tools": [{ "type": "function", "function": {
                    "name": name, "description": "Give the answer.", "parameters": schema,
                } }],
                "tool_choice": { "type": "function", "function": { "name": name } },
            });
            let answer = openai_chat(provider, &body)?;
            count(&answer);
            let arguments = answer
                .pointer("/choices/0/message/tool_calls/0/function/arguments")
                .ok_or_else(unreadable)?;
            match arguments {
                Value::String(text) => serde_json::from_str(text).map_err(|_| unreadable()),
                Value::Object(_) => Ok(arguments.clone()),
                _ => Err(unreadable()),
            }
        }
    })();
    (answer, tokens)
}

/// A suggestion as the model gave it, checked against its paragraph:
/// `None` when its quote is not in the text, its kind is unknown or its
/// confidence is too low. A field it listed as blank, and a date the text
/// does not state, are left blank.
fn validate(raw: &Value, paragraph: &Paragraph, anchor: NaiveDate, zone: Tz) -> Option<Found> {
    let text = paragraph.text.as_str();
    if done(text) {
        return None;
    }
    let kind = *KINDS
        .iter()
        .find(|k| raw.get("kind").and_then(Value::as_str) == Some(**k))?;
    let confidence = raw
        .get("confidence")
        .and_then(Value::as_f64)?
        .clamp(0.0, 1.0);
    if confidence < MIN_CONFIDENCE {
        return None;
    }
    let (start, end) = locate(
        text,
        &raw.get("quote").map(params::to_s).unwrap_or_default(),
    )?;
    let (fields, blankable) = kind_fields(kind);
    let listed: Vec<String> = raw
        .get("blanks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(params::to_s)
        .collect();
    let date_words = raw.get("date_words").map(params::to_s).unwrap_or_default();
    let stated = date_stated(&date_words, paragraph, anchor, zone);
    let mut kept = Map::new();
    for &field in fields {
        if listed.iter().any(|b| b == field) {
            continue;
        }
        let value = raw.get(field).map(params::to_s).unwrap_or_default();
        let value = params::strip(&value).to_string();
        if value.is_empty() {
            continue;
        }
        let value = if DATE_FIELDS.contains(&field) {
            match date_value(field, &value, stated) {
                Some(value) => value,
                None => continue,
            }
        } else if field == "url" {
            if !text.contains(&value) {
                continue;
            }
            value
        } else if field == "title" && value.chars().count() > MAX_TITLE {
            continue;
        } else {
            value
        };
        kept.insert(field.into(), json!(value));
    }
    if kind == "person"
        && !kept.contains_key("title")
        && let Some(name) = kept.get("name").and_then(Value::as_str)
        && name.chars().count() <= MAX_TITLE
    {
        kept.insert("title".into(), json!(name));
    }
    let blanks = blankable
        .iter()
        .filter(|f| !kept.contains_key(**f))
        .map(|f| (*f).to_string())
        .collect();
    Some(Found {
        start,
        end,
        kind,
        fields: kept,
        blanks,
        confidence,
        same_as: None,
        owner: raw
            .get("owner")
            .and_then(Value::as_f64)
            .map(|o| o.clamp(0.0, 1.0)),
    })
}

/// What the paragraph says about the date: `None` when it states none,
/// otherwise the day the quick-add parser reads from the date words, if it
/// reads one.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Stated {
    None,
    Day(NaiveDate),
    Unparsed,
}

/// Date words count only when they are in the paragraph or the lines it
/// sits under and hold a date or time: a day the quick-add parser reads, a
/// digit or a month name. A weekday in the paragraph under "next week" is
/// that day of next week, as the app reads it.
fn date_stated(words: &str, paragraph: &Paragraph, anchor: NaiveDate, zone: Tz) -> Stated {
    let words = params::strip(words);
    let lower = words.to_lowercase();
    // The model may write the words as meant ("friday") where the note has
    // a typo ("fridy").
    let within =
        |text: &str| text.to_lowercase().contains(&lower) || locate_words(text, words).is_some();
    let own = within(&paragraph.text);
    if words.is_empty() || !(own || within(&paragraph.context)) {
        return Stated::None;
    }
    let lower = longhand(&lower);
    if let Some(day) =
        captures::named_day(&lower, anchor, zone).or_else(|| shorthand_day(&lower, anchor))
    {
        if own
            && names_weekday(&lower)
            && let Some((monday, true)) = context_day(&paragraph.context, anchor, zone)
        {
            return Stated::Day(
                monday + chrono::Days::new(u64::from(day.weekday().num_days_from_monday())),
            );
        }
        return Stated::Day(day);
    }
    let month = lower
        .split(|c: char| !c.is_ascii_alphabetic())
        .any(|w| w.len() >= 3 && MONTHS.iter().any(|m| w.starts_with(m)));
    let clock = words_of(&lower).any(|w| matches!(w, "noon" | "midday" | "midnight" | "am" | "pm"));
    // Dictated notes spell numbers out: "three thirty", "the fourth".
    let spelled = words_of(&lower).any(number_word);
    if month || clock || spelled || lower.chars().any(|c| c.is_ascii_digit()) {
        Stated::Unparsed
    } else {
        Stated::None
    }
}

fn number_word(word: &str) -> bool {
    matches!(
        word,
        "one"
            | "two"
            | "three"
            | "four"
            | "five"
            | "six"
            | "seven"
            | "eight"
            | "nine"
            | "ten"
            | "eleven"
            | "twelve"
            | "twenty"
            | "thirty"
            | "forty"
            | "fifty"
            | "first"
            | "second"
            | "third"
            | "fourth"
            | "fifth"
            | "sixth"
            | "seventh"
            | "eighth"
            | "ninth"
            | "tenth"
            | "eleventh"
            | "twelfth"
            | "twentieth"
            | "thirtieth"
    ) || word.ends_with("teen")
        || word.ends_with("teenth")
}

pub(super) fn words_of(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
}

/// A checked item ("- [x] call Sam") or a struck-out line ("~~call Sam~~"):
/// already done, so nothing to propose.
fn done(text: &str) -> bool {
    let line = text.trim_start();
    let line = line
        .strip_prefix(['-', '*', '+'])
        .map_or(line, str::trim_start);
    let line = line.trim_end();
    line.starts_with("[x]")
        || line.starts_with("[X]")
        || (line.len() > 4 && line.starts_with("~~") && line.ends_with("~~"))
}

/// Date words with the shorthand of notes written out, so the quick-add
/// parser reads them: "fri" is "friday", "tmrw" "tomorrow", "wk" "week",
/// and a day with a typo ("fridy") the day.
fn longhand(lower: &str) -> String {
    words_of(lower)
        .map(|w| match w {
            "tom" | "tmr" | "tmrw" => "tomorrow",
            "tdy" => "today",
            "mon" => "monday",
            "tue" | "tues" => "tuesday",
            "wed" | "weds" => "wednesday",
            "thu" | "thur" | "thurs" => "thursday",
            "fri" => "friday",
            "sat" => "saturday",
            "sun" => "sunday",
            "wk" | "wks" => "week",
            "nxt" => "next",
            other => typo::day(other).unwrap_or(other),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The day of "eod", "eow" (Friday), "eom", "end of the month" or "in 3
/// days", which the quick-add parser does not read.
fn shorthand_day(lower: &str, anchor: NaiveDate) -> Option<NaiveDate> {
    let words: Vec<&str> = words_of(lower).collect();
    let has = |w: &str| words.contains(&w);
    let end_of = |w: &str| {
        words
            .windows(3)
            .any(|x| x[0] == "end" && x[1] == "of" && x[2] == w)
            || words
                .windows(4)
                .any(|x| x[..3] == ["end", "of", "the"] && x[3] == w)
    };
    if has("eod") || end_of("day") {
        return Some(anchor);
    }
    if has("eow") || end_of("week") {
        let ahead = (4 - i64::from(anchor.weekday().num_days_from_monday())).rem_euclid(7);
        return Some(anchor + chrono::Days::new(ahead as u64));
    }
    if has("eom") || end_of("month") {
        let first = NaiveDate::from_ymd_opt(anchor.year(), anchor.month(), 1)?;
        return Some(first + chrono::Months::new(1) - chrono::Days::new(1));
    }
    let at = words.iter().position(|w| *w == "in")?;
    let n: u64 = match *words.get(at + 1)? {
        "a" | "an" | "one" => 1,
        "two" => 2,
        "three" => 3,
        n => n.parse().ok().filter(|n| (1..=60).contains(n))?,
    };
    match words.get(at + 2)?.trim_end_matches('s') {
        "day" => Some(anchor + chrono::Days::new(n)),
        "week" => Some(anchor + chrono::Days::new(n * 7)),
        _ => None,
    }
}

fn names_weekday(lower: &str) -> bool {
    words_of(lower).any(|w| WEEKDAYS.contains(&w))
}

fn names_next_week(lower: &str) -> bool {
    let words: Vec<&str> = words_of(lower).collect();
    words.windows(2).any(|w| w == ["next", "week"])
}

/// The day the nearest of the lines above names, and whether it is "next
/// week" (then the day is its Monday).
fn context_day(context: &str, anchor: NaiveDate, zone: Tz) -> Option<(NaiveDate, bool)> {
    let monday = captures::named_day("next week", anchor, zone);
    context.lines().rev().find_map(|line| {
        let line = longhand(&line.to_lowercase());
        captures::named_day(&line, anchor, zone)
            .or_else(|| shorthand_day(&line, anchor))
            .map(|day| (day, Some(day) == monday && names_next_week(&line)))
    })
}

/// A date field in its form, kept only when the paragraph states a date
/// and, where the parser read a day, it is that day.
fn date_value(field: &str, value: &str, stated: Stated) -> Option<String> {
    let all_day = matches!(field, "starts_at" | "ends_at") && value.len() == 10;
    let (day, out) = if field == "due_on" || all_day {
        let day = NaiveDate::parse_from_str(value, "%Y-%m-%d").ok()?;
        (day, day.format("%Y-%m-%d").to_string())
    } else {
        let at = NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M")
            .or_else(|_| NaiveDateTime::parse_from_str(value, "%Y-%m-%dT%H:%M:%S"))
            .ok()?;
        (at.date(), at.format("%Y-%m-%dT%H:%M").to_string())
    };
    match stated {
        Stated::None => None,
        Stated::Day(named) if named != day => None,
        _ => Some(out),
    }
}

/// Where `quote` is in `text`, in UTF-16 code units: exactly, or else
/// ignoring ASCII case, or else word for word ignoring case, spacing and
/// punctuation, with a word of four or more letters allowed one typo (at
/// most one such word in three). Of several places the closest wins.
pub(super) fn locate(text: &str, quote: &str) -> Option<(usize, usize)> {
    let quote = params::strip(quote);
    if quote.is_empty() {
        return None;
    }
    let (at, len) = text
        .find(quote)
        .or_else(|| text.to_ascii_lowercase().find(&quote.to_ascii_lowercase()))
        .map(|at| (at, quote.len()))
        .or_else(|| locate_words(text, quote))?;
    let start = text[..at].encode_utf16().count();
    Some((start, start + text[at..at + len].encode_utf16().count()))
}

/// The words of `text` with their byte offsets.
pub(super) fn word_spans(text: &str) -> Vec<(usize, &str)> {
    let mut out = Vec::new();
    let mut start = None;
    for (i, c) in text.char_indices() {
        match (c.is_alphanumeric(), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                out.push((s, &text[s..i]));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        out.push((s, &text[s..]));
    }
    out
}

/// The byte offset and length in `text` of the words of `quote`, read
/// loosely as `locate` says.
fn locate_words(text: &str, quote: &str) -> Option<(usize, usize)> {
    let want: Vec<String> = words_of(quote).map(str::to_lowercase).collect();
    let have = word_spans(text);
    if want.is_empty() || have.len() < want.len() {
        return None;
    }
    let allowed = (want.len() / 3).max(1);
    let mut best: Option<(usize, usize, usize)> = None;
    for window in have.windows(want.len()) {
        let mut typos = 0;
        for ((_, word), wanted) in window.iter().zip(&want) {
            let word = word.to_lowercase();
            if word == *wanted {
                continue;
            }
            if word.chars().count().min(wanted.chars().count()) < 4
                || typo_distance(&word, wanted, 1) > 1
            {
                typos = usize::MAX;
                break;
            }
            typos += 1;
        }
        if typos <= allowed && best.is_none_or(|(_, _, t)| typos < t) {
            let (first, _) = window[0];
            let (last, word) = window[window.len() - 1];
            best = Some((first, last + word.len() - first, typos));
        }
    }
    best.map(|(at, len, _)| (at, len))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TODAY: (i32, u32, u32) = (2026, 11, 16);

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(TODAY.0, TODAY.1, TODAY.2).unwrap()
    }

    #[test]
    fn spans_count_utf16_units_and_quotes_must_be_in_the_text() {
        assert_eq!(locate("Café 🎉 call Sam", "call Sam"), Some((8, 16)));
        assert_eq!(locate("Call Sam", "call sam"), Some((0, 8)));
        assert_eq!(locate("Call Sam", "email Sam"), None);
    }

    #[test]
    fn quotes_with_other_spacing_punctuation_or_a_typo_find_the_words_as_written() {
        let found = |text: &str, quote: &str| {
            locate(text, quote)
                .map(|(a, b)| text.encode_utf16().skip(a).take(b - a).collect::<Vec<_>>())
                .map(|u| String::from_utf16(&u).unwrap())
        };
        // The model fixed the note's typo, case and spacing.
        assert_eq!(
            found("gotta  call landlord fridy!", "Call landlord friday").as_deref(),
            Some("call landlord fridy")
        );
        assert_eq!(
            found("éé lunch w/ alcie, fri", "lunch w alice fri").as_deref(),
            Some("lunch w/ alcie, fri")
        );
        // Of two places, the one with fewer typos.
        assert_eq!(
            locate("pay rent fridy, pay rent friday", "Pay rent: friday"),
            Some((16, 31))
        );
        // Short words must match, and at most one word in three may differ.
        assert_eq!(locate("call Pam about it", "call Sam about it"), None);
        assert_eq!(
            locate("Pay the rent and call Sam", "Call Sam about the lease"),
            None
        );
        assert_eq!(
            locate("send the reprot tomorow", "send the report tomorrow"),
            None
        );
    }

    fn under(context: &str, text: &str) -> Paragraph {
        Paragraph {
            id: "p1".into(),
            text: text.into(),
            context: context.into(),
        }
    }

    #[test]
    fn dates_need_words_in_the_text_that_state_them() {
        let text = &under(
            "",
            "Send the report to Ana tomorrow, and the deck by Nov 21. Book a room soon.",
        );
        let tz = Tz::UTC;
        // The parser's day wins over the model's.
        assert_eq!(
            date_value(
                "due_on",
                "2026-11-17",
                date_stated("tomorrow", text, today(), tz)
            ),
            Some("2026-11-17".into())
        );
        assert_eq!(
            date_value(
                "due_on",
                "2026-11-18",
                date_stated("tomorrow", text, today(), tz)
            ),
            None
        );
        // Words the parser cannot read still count with a month or a digit.
        assert_eq!(
            date_value(
                "due_on",
                "2026-11-21",
                date_stated("Nov 21", text, today(), tz)
            ),
            Some("2026-11-21".into())
        );
        // No date words, words not in the text, or words with no date.
        for words in ["", "next Tuesday", "soon"] {
            assert_eq!(
                date_value(
                    "due_on",
                    "2026-11-20",
                    date_stated(words, text, today(), tz)
                ),
                None,
                "{words}"
            );
        }
        assert_eq!(
            date_value(
                "starts_at",
                "2026-11-17T15:00:00",
                Stated::Day(today().succ_opt().unwrap())
            ),
            Some("2026-11-17T15:00".into())
        );
        assert_eq!(date_value("due_on", "Friday", Stated::Unparsed), None);
        // An event with no clock time is all day; a task's time needs one.
        let friday = Stated::Day(NaiveDate::from_ymd_opt(2026, 11, 20).unwrap());
        assert_eq!(
            date_value("starts_at", "2026-11-20", friday),
            Some("2026-11-20".into())
        );
        assert_eq!(date_value("scheduled_at", "2026-11-20", friday), None);
        // Dictated numbers and clock words count as stating a date or time.
        let dictated = &under("", "dentist the fourth at three thirty for pm");
        for words in ["the fourth", "three thirty", "for pm"] {
            assert_eq!(
                date_stated(words, dictated, today(), tz),
                Stated::Unparsed,
                "{words}"
            );
        }
    }

    /// The model's task for `paragraph`, with `quote`, `date_words` and
    /// `due_on`, as validation keeps it.
    fn due(
        paragraph: &Paragraph,
        quote: &str,
        words: &str,
        day: &str,
        anchor: NaiveDate,
    ) -> Option<Option<String>> {
        let raw = json!({
            "paragraph": "1", "quote": quote, "kind": "task", "title": "Thing",
            "due_on": day, "scheduled_at": "", "starts_at": "", "ends_at": "", "name": "",
            "url": "", "date_words": words, "blanks": [], "confidence": 0.8,
        });
        validate(&raw, paragraph, anchor, Tz::UTC).map(|f| {
            f.fields
                .get("due_on")
                .and_then(Value::as_str)
                .map(String::from)
        })
    }

    #[test]
    fn checked_and_struck_lines_get_nothing() {
        for text in [
            "- [x] call Sam",
            "[X] call Sam",
            "~~call Sam~~",
            "- ~~call Sam~~",
        ] {
            assert!(done(text), "{text}");
        }
        for text in ["- [ ] call Sam", "call ~~Sam~~ Ana", "~~"] {
            assert!(!done(text), "{text}");
        }
    }

    #[test]
    fn shorthand_date_words_keep_the_day_they_name() {
        // Monday 16 Nov.
        for (text, words, day) in [
            ("call mum tmrw", "tmrw", "2026-11-17"),
            ("call mum tom", "tom", "2026-11-17"),
            ("gym tdy", "tdy", "2026-11-16"),
            ("review fri", "fri", "2026-11-20"),
            ("dentist thurs 3p", "thurs", "2026-11-19"),
            ("brunch on sat", "on sat", "2026-11-21"),
            ("ship it next wk", "next wk", "2026-11-23"),
            ("send it by eod", "eod", "2026-11-16"),
            ("report eow", "eow", "2026-11-20"),
            ("invoice end of the month", "end of the month", "2026-11-30"),
            ("follow up in 2 days", "in 2 days", "2026-11-18"),
            ("check back in 3 wks", "in 3 wks", "2026-12-07"),
            // Typos, as written or as the model meant them.
            ("call landlord fridy", "fridy", "2026-11-20"),
            ("call landlord fridy", "friday", "2026-11-20"),
            ("pay rent tomorow", "tomorow", "2026-11-17"),
            ("drinks 2moro", "2moro", "2026-11-17"),
            ("standup wensday", "wensday", "2026-11-18"),
            ("ship it nxt wk", "nxt wk", "2026-11-23"),
        ] {
            let p = under("", text);
            assert_eq!(
                due(&p, text, words, day, today()),
                Some(Some(day.into())),
                "{text}"
            );
            assert_eq!(
                due(&p, text, words, "2026-11-30", today())
                    .flatten()
                    .as_deref()
                    == Some("2026-11-30"),
                day == "2026-11-30",
                "{text} with another day"
            );
        }
        // A time alone keeps the model's day, as a digit does.
        let noon = under("", "lunch at noon");
        assert_eq!(
            due(&noon, "lunch at noon", "noon", "2026-11-16", today()),
            Some(Some("2026-11-16".into()))
        );
        // Under "next wk", fri is next week's.
        let fri = under("next wk:", "call the landlord fri");
        assert_eq!(
            due(&fri, "call the landlord fri", "fri", "2026-11-27", today()),
            Some(Some("2026-11-27".into()))
        );
    }

    #[test]
    fn the_lines_above_and_the_notes_own_day_set_dates_but_are_never_quoted() {
        let lead = "# Plans\nnext week i need to:";
        let friday = under(lead, "call the landlord on friday");
        let some = |d: &str| Some(Some(d.to_string()));
        // Monday 16 Nov: friday under next week is the 27th, not the 20th.
        assert_eq!(
            due(
                &friday,
                "call the landlord on friday",
                "friday",
                "2026-11-27",
                today()
            ),
            some("2026-11-27")
        );
        assert_eq!(
            due(
                &friday,
                "call the landlord on friday",
                "friday",
                "2026-11-20",
                today()
            ),
            Some(None)
        );
        let rent = under(lead, "pay rent");
        assert_eq!(
            due(&rent, "pay rent", "next week", "2026-11-23", today()),
            some("2026-11-23")
        );
        assert_eq!(
            due(&rent, "next week", "next week", "2026-11-23", today()),
            None
        );
        // Without "next week" above, a weekday is the coming one.
        let plain = under("errands:", "call the landlord on friday");
        assert_eq!(
            due(
                &plain,
                "call the landlord on friday",
                "friday",
                "2026-11-20",
                today()
            ),
            some("2026-11-20")
        );
        // A daily note of Tuesday 10 Nov reads "tomorrow" as the 11th.
        let dated = NaiveDate::from_ymd_opt(2026, 11, 10).unwrap();
        let mum = under("", "call mum tomorrow");
        assert_eq!(
            due(&mum, "call mum tomorrow", "tomorrow", "2026-11-11", dated),
            some("2026-11-11")
        );
        assert_eq!(
            due(&mum, "call mum tomorrow", "tomorrow", "2026-11-17", dated),
            Some(None)
        );
    }

    #[test]
    fn blanks_replace_guesses_and_fields_stay_within_the_kind() {
        let text = &under("", "Call Sam about the lease");
        let raw = json!({
            "paragraph": "1", "quote": "Call Sam about the lease", "kind": "task",
            "title": "Call Sam about the lease", "due_on": "2026-11-20", "scheduled_at": "",
            "starts_at": "", "ends_at": "", "name": "Sam", "url": "", "date_words": "",
            "blanks": [], "confidence": 0.8,
        });
        let found = validate(&raw, text, today(), Tz::UTC).unwrap();
        assert_eq!(
            found.fields,
            json!({ "title": "Call Sam about the lease" })
                .as_object()
                .unwrap()
                .clone()
        );
        assert_eq!(found.blanks, vec!["due_on".to_string()]);
        assert_eq!(
            label(found.kind, &found.fields, &found.blanks),
            "task due ___"
        );

        let mut listed = raw.clone();
        listed["blanks"] = json!(["title"]);
        assert_eq!(
            validate(&listed, text, today(), Tz::UTC).unwrap().blanks,
            vec!["title", "due_on"]
        );

        let mut long = raw.clone();
        long["title"] = json!("Call Sam about the lease and ".repeat(3));
        assert_eq!(
            validate(&long, text, today(), Tz::UTC).unwrap().blanks,
            vec!["title", "due_on"]
        );

        let mut low = raw.clone();
        low["confidence"] = json!(0.3);
        assert_eq!(validate(&low, text, today(), Tz::UTC), None);
    }

    #[test]
    fn a_person_sent_as_a_candidate_is_read_for_even_when_the_labels_leave_them_out() {
        let candidates = references::candidates(
            Some(&json!([
                { "id": "people/a", "kind": "person", "title": "Ada Palmer", "collection": "People" },
                { "id": "people/w", "kind": "person", "title": "Will Smith", "collection": "People" },
                { "id": "people/d", "kind": "person", "title": "Dr Patel", "collection": "People" },
                { "id": "recipes/r", "kind": "record", "title": "Stew", "collection": "Recipes" },
            ])),
            &CANDIDATE_KINDS,
        )
        .unwrap();
        for (text, labelled, want) in [
            ("reading ada palmer again", vec![], vec!["person"]),
            ("lunch with Ada", vec!["task"], vec!["task", "person"]),
            ("lunch with Ada", vec!["person"], vec!["person"]),
            ("lunch with Will", vec![], vec!["person"]),
            ("I will pay rent", vec![], vec![]),
            ("- Will you call?", vec![], vec![]),
            ("will smith again", vec![], vec!["person"]),
            ("see the dr", vec![], vec![]),
            ("See dr patel", vec![], vec!["person"]),
            ("the adapter broke", vec![], vec![]),
            ("stew was good", vec![], vec![]),
            ("- [x] call Ada", vec![], vec![]),
        ] {
            let paragraphs = [under("", "Nothing here."), under("", text)];
            let mut flagged = if labelled.is_empty() {
                vec![]
            } else {
                vec![(1, labelled)]
            };
            flag_people(&mut flagged, &paragraphs, &candidates);
            let kinds: Vec<_> = flagged
                .into_iter()
                .flat_map(|(i, k)| {
                    assert_eq!(i, 1, "{text}");
                    k
                })
                .collect();
            assert_eq!(kinds, want, "{text}");
        }
    }
}
