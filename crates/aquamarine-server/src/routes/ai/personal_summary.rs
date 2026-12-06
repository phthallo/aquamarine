//! `POST /ai/personal_summary`: the desktop app sends notes it decrypted
//! and the Personal extension's current records, and gets back what the
//! user's AI provider would change. It runs in two steps, so a large wiki is
//! never sent in full: `plan` gets an index of the pages and relationships,
//! without their text, and answers which ones the notes change; `write` gets
//! the text of those only, and answers the changes, pages as section edits.
//! The app merges, encrypts and saves the answer.
//!
//! Nothing here is stored, cached or logged: no ai_runs or ai_actions rows,
//! no database writes, and no note or answer text in a log line or error.
use std::collections::HashSet;
use std::sync::LazyLock;
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use regex::Regex;
use serde_json::{Map, Value, json};

use super::suggestions::structured;
use super::{internal, providers, require_ai_enabled};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState};

pub struct PersonalSummaryController;

impl Controller for PersonalSummaryController {
    const PATH: &'static str = "ai/personal_summary";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

/// 40 notes of 300,000 characters in all, an index of up to 200 pages and
/// 200 relationships, and the opened text, are over axum's 2 MB default.
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/ai/personal_summary",
        post(create).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
    )
}

const MAX_NOTES: usize = 40;
const MAX_NOTE_BODY: usize = 20_000;
const MAX_NOTES_TEXT: usize = 300_000;
const MAX_PAGES: usize = 200;
const MAX_RELATIONSHIPS: usize = 200;
const MAX_PEOPLE: usize = 500;
const MAX_TITLE: usize = 200;
const MAX_HEADING: usize = 200;
const MAX_HEADINGS: usize = 50;
const MAX_PAGE_SUMMARY: usize = 2_000;
const MAX_PAGE_BODY: usize = 100_000;
const MAX_KIND: usize = 60;
const MAX_RELATIONSHIP_SUMMARY: usize = 20_000;
const MAX_BRIEFING: usize = 20_000;
/// Pages, and relationships, the write step may open; `plan` picks them.
const MAX_OPEN: usize = 8;
/// Characters of opened page bodies and relationship summaries in all.
const MAX_OPEN_TEXT: usize = 200_000;
const MAX_EDITS: usize = 30;
const MODES: [&str; 2] = ["append", "replace"];
const SECTIONS: [&str; 3] = ["theme", "year", "project"];
const SOURCE_PREFIX: &str = "aquamarine/note-";
const PLAN_TOKENS: u32 = 2_000;
const WRITE_TOKENS: u32 = 16_000;
/// Requests that reach a model, per user: a run is two, and the app may
/// retry once with fewer notes.
const RATE: u32 = 12;
const RATE_WINDOW: Duration = Duration::from_secs(60 * 60);

static REF: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z0-9][a-z0-9-]{1,63}/[A-Za-z0-9_-]{1,64}$").unwrap());
static SINCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$").unwrap());

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Plan,
    Write,
}

/// `POST /ai/personal_summary`.
async fn create(
    ctx: Ctx<PersonalSummaryController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let step = match params.get("step").and_then(Value::as_str) {
        Some("plan") => Step::Plan,
        Some("write") => Step::Write,
        _ => return Err(params::invalid(&["Step must be plan or write".into()])),
    };
    let (prompt, sent) = asked(&params, step)?;
    let mut conn = state.pool.acquire().await?;
    let Some(chosen) = providers::chosen(&mut conn, ctx.user.id).await? else {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Add an AI provider in Settings > Models and tools first.",
        ));
    };
    let provider = providers::load(&mut conn, chosen)
        .await?
        .ok_or_else(ApiError::not_found)?;
    drop(conn);
    if state.rate_limits.exceeded_for(
        "ai/personal_summary",
        None,
        Some(ctx.user.id),
        RATE,
        RATE_WINDOW,
    ) {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many Personal summary requests. Try again in an hour.",
        ));
    }
    let user = prompt.to_string();
    let answer = tokio::task::spawn_blocking(move || match step {
        Step::Plan => structured(
            &provider,
            PLAN_SYSTEM,
            user,
            "personal_summary_plan",
            plan_schema(),
            PLAN_TOKENS,
            true,
        ),
        Step::Write => structured(
            &provider,
            WRITE_SYSTEM,
            user,
            "personal_summary",
            write_schema(),
            WRITE_TOKENS,
            false,
        ),
    })
    .await
    .map_err(|_| internal("the personal summary request panicked"))?
    .map_err(|message| ApiError::new(StatusCode::BAD_GATEWAY, message))?;
    Ok(Json(match step {
        Step::Plan => planned(&answer, &sent),
        Step::Write => checked(&answer, &sent),
    }))
}

/// What the request sent that the model's answer may point at.
#[derive(Default)]
struct Sent {
    notes: HashSet<String>,
    pages: HashSet<String>,
    relationships: HashSet<String>,
    /// The pages sent with their body, and relationships with their
    /// summary: the ones the write step may change.
    open_pages: HashSet<String>,
    open_relationships: HashSet<String>,
    people: HashSet<String>,
    /// The people refs that already have a relationship.
    related: HashSet<String>,
}

/// A field as trimmed text, empty when missing or null.
fn text(item: &Value, key: &str) -> String {
    item.get(key)
        .filter(|v| !v.is_null())
        .map(|v| params::strip(&params::to_s(v)).to_string())
        .unwrap_or_default()
}

/// A field as text, or null when missing or blank.
fn optional(item: &Value, key: &str) -> Value {
    let value = text(item, key);
    if value.is_empty() {
        Value::Null
    } else {
        Value::String(value)
    }
}

fn cut(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// A list parameter with at most `max` items; empty when not sent.
fn list<'a>(
    params: &'a Params,
    key: &str,
    label: &str,
    max: usize,
) -> Result<&'a [Value], ApiError> {
    match params.get(key) {
        None | Some(Value::Null) => Ok(&[]),
        Some(Value::Array(items)) if items.len() <= max => Ok(items),
        Some(Value::Array(_)) => Err(params::invalid(&[format!(
            "{label} are too many (maximum is {max})"
        )])),
        Some(_) => Err(params::invalid(&[format!("{label} must be a list")])),
    }
}

/// A field the write step opens, when it was sent as text.
fn opened(item: &Value, key: &str, step: Step) -> Option<String> {
    let value = item.get(key)?.as_str()?;
    (step == Step::Write).then(|| params::strip(value).to_string())
}

/// Counts opened text against MAX_OPEN and MAX_OPEN_TEXT.
fn open(count: &mut usize, total: &mut usize, label: &str, text: &str) -> Result<(), ApiError> {
    *count += 1;
    *total += text.chars().count();
    if *count > MAX_OPEN {
        return Err(params::invalid(&[format!(
            "Opened {label} are too many (maximum is {MAX_OPEN})"
        )]));
    }
    if *total > MAX_OPEN_TEXT {
        return Err(params::invalid(&[format!(
            "Opened pages and relationships are too long (maximum is {MAX_OPEN_TEXT} characters in all)"
        )]));
    }
    Ok(())
}

/// The checked request as the model's user message, and the ids it sent.
fn asked(params: &Params, step: Step) -> Result<(Value, Sent), ApiError> {
    let mut sent = Sent::default();
    let notes = list(params, "notes", "Notes", MAX_NOTES)?;
    if notes.is_empty() {
        return Err(params::invalid(&["Notes can't be blank".into()]));
    }
    let mut total = 0;
    let mut asked_notes = Vec::new();
    for note in notes {
        let id = text(note, "id");
        if id.is_empty() {
            return Err(params::invalid(&["Note id can't be blank".into()]));
        }
        let title = text(note, "title");
        let body = cut(&text(note, "body"), MAX_NOTE_BODY);
        total += title.chars().count() + body.chars().count();
        if total > MAX_NOTES_TEXT {
            return Err(params::invalid(&[format!(
                "Notes are too long (maximum is {MAX_NOTES_TEXT} characters in all)"
            )]));
        }
        asked_notes.push(json!({
            "source": format!("{SOURCE_PREFIX}{id}"),
            "title": title,
            "updated_at": optional(note, "updated_at"),
            "body": body,
        }));
        sent.notes.insert(id);
    }

    let (mut opened_count, mut opened_text) = (0, 0);
    let mut pages = Vec::new();
    for page in list(params, "pages", "Pages", MAX_PAGES)? {
        let id = text(page, "id");
        if id.is_empty() {
            continue;
        }
        let headings: Vec<String> = items(page, "headings")
            .filter_map(Value::as_str)
            .map(|h| cut(params::strip(h), MAX_HEADING))
            .filter(|h| !h.is_empty())
            .take(MAX_HEADINGS)
            .collect();
        let mut asked_page = Map::new();
        asked_page.insert("id".into(), json!(id));
        asked_page.insert("title".into(), json!(cut(&text(page, "title"), MAX_TITLE)));
        asked_page.insert("section".into(), json!(text(page, "section")));
        asked_page.insert(
            "summary".into(),
            json!(cut(&text(page, "summary"), MAX_PAGE_SUMMARY)),
        );
        asked_page.insert("headings".into(), json!(headings));
        if let Some(body) = opened(page, "body", step) {
            let body = cut(&body, MAX_PAGE_BODY);
            open(&mut opened_count, &mut opened_text, "pages", &body)?;
            asked_page.insert("body".into(), json!(body));
            sent.open_pages.insert(id.clone());
        }
        sent.pages.insert(id);
        pages.push(Value::Object(asked_page));
    }

    let mut opened_relationships = 0;
    let mut relationships = Vec::new();
    for relationship in list(params, "relationships", "Relationships", MAX_RELATIONSHIPS)? {
        let id = text(relationship, "id");
        if id.is_empty() {
            continue;
        }
        let reference = text(relationship, "ref");
        if !reference.is_empty() {
            sent.related.insert(reference.clone());
        }
        let mut asked_relationship = Map::new();
        asked_relationship.insert("id".into(), json!(id));
        asked_relationship.insert("ref".into(), json!(reference));
        asked_relationship.insert(
            "kind".into(),
            json!(cut(&text(relationship, "kind"), MAX_KIND)),
        );
        asked_relationship.insert("since".into(), json!(text(relationship, "since")));
        if let Some(summary) = opened(relationship, "summary", step) {
            let summary = cut(&summary, MAX_RELATIONSHIP_SUMMARY);
            open(
                &mut opened_relationships,
                &mut opened_text,
                "relationships",
                &summary,
            )?;
            asked_relationship.insert("summary".into(), json!(summary));
            sent.open_relationships.insert(id.clone());
        }
        sent.relationships.insert(id);
        relationships.push(Value::Object(asked_relationship));
    }

    let mut people = Vec::new();
    for person in list(params, "people", "People", MAX_PEOPLE)? {
        let reference = text(person, "ref");
        if reference.is_empty() {
            continue;
        }
        sent.people.insert(reference.clone());
        people.push(json!({ "ref": reference, "name": text(person, "name") }));
    }

    let mut prompt = json!({
        "notes": asked_notes,
        "pages": pages,
        "relationships": relationships,
        "people": people,
    });
    if step == Step::Write {
        let briefing = match params.get("briefing") {
            Some(briefing @ Value::Object(_)) => cut(&text(briefing, "body"), MAX_BRIEFING),
            None | Some(Value::Null) => String::new(),
            Some(_) => return Err(params::invalid(&["Briefing must be an object".into()])),
        };
        prompt["briefing"] = json!(briefing);
    }
    Ok((prompt, sent))
}

const PLAN_SYSTEM: &str = "You keep a private wiki about the user, written from their own notes. \
You get JSON with their recent notes, an index of the wiki's pages (title, section, summary and \
headings, without their text), their relationships (the person and what they are to the user) \
and the people they know.

Answer with the ids of the existing pages and relationships these notes add to or change, the \
most important first: at most 8 pages and 8 relationships. Leave out topics the wiki has no page \
for yet; new pages are written in the next step. Give empty lists when the notes change nothing \
already there.";

const WRITE_SYSTEM: &str = "You keep a private wiki about the user, written from their own notes. \
You get JSON with their recent notes, the wiki's pages and relationships, the people you may link \
to, and the current briefing. Pages sent with a body, and relationships sent with a summary, are \
the ones you may change; the others are listed only so you don't add one that repeats them. Answer \
with what should change.

Pages:
- section is \"theme\" for an ongoing part of their life, \"year\" for one year, or \
\"project\" for one project.
- To change a page, give its id; only pages sent with a body can change. A new page has an empty \
id. Don't add a page that nearly repeats one already listed.
- edits change a page one ## section at a time. heading is the section's heading without the ##, \
or an empty string for the text before the first heading. mode \"append\" adds text at the end \
of the section; \"replace\" replaces the section's text. A heading the page doesn't have adds a \
new section at the end. A new page's edits make its whole text.
- Prefer append. Replace a section only to correct or reorganise it, and keep everything in it \
the notes don't contradict, including anything the user wrote by hand. Never invent facts.
- Write in the second person (\"you\"), in Markdown; text is the section's text without its \
heading. summary is one or two sentences, or an empty string to keep the page's summary.
- Link a person as [Name](aquamarine:people/<id>), only for people in the people list, and \
put their ref (people/<id>) in refs.
- sources lists the source of each note the change is based on, exactly as given \
(aquamarine/note-<id>).
- Return only pages that change.

Relationships:
- Only for people in the people list; ref is their ref. To change a relationship, give its id; \
only relationships sent with a summary can change. A new one has an empty id and is only for \
someone who has none.
- kind is a short label such as \"friend\" or \"sister\". since is when it began, as YYYY, \
YYYY-MM or YYYY-MM-DD, or an empty string when the notes don't say. summary is the \
relationship's full new text, in Markdown and the second person.
- sources works as for pages.
- Return only relationships that change.

briefing is a few short paragraphs in the second person: who you are, what you're working \
on, and what matters now. Give an empty string when the current briefing needs no change.";

// The same schemas for every request, so the provider compiles them once.
// Empty strings stand for null, which not every provider's schema accepts.
fn plan_schema() -> Value {
    let ids = json!({ "type": "array", "items": { "type": "string" } });
    json!({
        "type": "object",
        "properties": { "pages": ids, "relationships": ids },
        "required": ["pages", "relationships"],
        "additionalProperties": false,
    })
}

fn write_schema() -> Value {
    let strings = json!({ "type": "array", "items": { "type": "string" } });
    json!({
        "type": "object",
        "properties": {
            "pages": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "title": { "type": "string" },
                        "section": { "type": "string", "enum": SECTIONS },
                        "summary": { "type": "string" },
                        "edits": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "heading": { "type": "string" },
                                    "mode": { "type": "string", "enum": MODES },
                                    "text": { "type": "string" },
                                },
                                "required": ["heading", "mode", "text"],
                                "additionalProperties": false,
                            },
                        },
                        "refs": strings,
                        "sources": strings,
                    },
                    "required": ["id", "title", "section", "summary", "edits", "refs", "sources"],
                    "additionalProperties": false,
                },
            },
            "relationships": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "ref": { "type": "string" },
                        "kind": { "type": "string" },
                        "since": { "type": "string" },
                        "summary": { "type": "string" },
                        "sources": strings,
                    },
                    "required": ["id", "ref", "kind", "since", "summary", "sources"],
                    "additionalProperties": false,
                },
            },
            "briefing": { "type": "string" },
        },
        "required": ["pages", "relationships", "briefing"],
        "additionalProperties": false,
    })
}

fn items<'a>(answer: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    answer
        .get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
}

fn strings<'a>(item: &'a Value, key: &str) -> impl Iterator<Item = &'a str> {
    items(item, key)
        .filter_map(Value::as_str)
        .map(params::strip)
}

/// A sent id, `Some(None)` for a new record, or `None` for an id that was
/// not sent.
fn known_id(item: &Value, sent: &HashSet<String>) -> Option<Option<String>> {
    let id = text(item, "id");
    if id.is_empty() {
        Some(None)
    } else {
        sent.contains(&id).then_some(Some(id))
    }
}

fn sources(item: &Value, sent: &Sent) -> Vec<String> {
    strings(item, "sources")
        .filter(|s| {
            s.strip_prefix(SOURCE_PREFIX)
                .is_some_and(|id| sent.notes.contains(id))
        })
        .map(str::to_string)
        .collect()
}

/// The plan's ids that were sent, each once, at most MAX_OPEN of each.
fn planned(answer: &Value, sent: &Sent) -> Value {
    let pick = |key: &str, known: &HashSet<String>| {
        let mut seen = HashSet::new();
        strings(answer, key)
            .filter(|id| known.contains(*id) && seen.insert(id.to_string()))
            .take(MAX_OPEN)
            .map(str::to_string)
            .collect::<Vec<_>>()
    };
    json!({
        "pages": pick("pages", &sent.pages),
        "relationships": pick("relationships", &sent.relationships),
    })
}

/// A page's edits that name a mode and carry text, at most MAX_EDITS.
fn edits(page: &Value) -> Vec<Value> {
    items(page, "edits")
        .filter_map(|edit| {
            let mode = text(edit, "mode");
            let body = cut(&text(edit, "text"), MAX_PAGE_BODY);
            if !MODES.contains(&mode.as_str()) || params::blank(&body) {
                return None;
            }
            let heading = text(edit, "heading");
            let heading = cut(heading.trim_start_matches('#').trim(), MAX_HEADING);
            Some(json!({ "heading": heading, "mode": mode, "text": body }))
        })
        .take(MAX_EDITS)
        .collect()
}

/// The model's answer cut down to what may be saved: records the request
/// opened or new ones, links to people it sent, and sources it sent.
fn checked(answer: &Value, sent: &Sent) -> Value {
    let pages: Vec<Value> = items(answer, "pages")
        .filter_map(|page| {
            let id = known_id(page, &sent.open_pages)?;
            let section = text(page, "section");
            if !SECTIONS.contains(&section.as_str()) {
                return None;
            }
            let title = cut(&text(page, "title"), MAX_TITLE);
            if params::blank(&title) {
                return None;
            }
            let edits = edits(page);
            let summary = optional(page, "summary")
                .as_str()
                .map(|s| cut(s, MAX_PAGE_SUMMARY));
            if id.is_none() && edits.is_empty() {
                return None;
            }
            let refs: Vec<&str> = strings(page, "refs")
                .filter(|r| {
                    REF.is_match(r) && (!r.starts_with("people/") || sent.people.contains(*r))
                })
                .collect();
            Some(json!({
                "id": id,
                "title": title,
                "section": section,
                "summary": summary,
                "edits": edits,
                "refs": refs,
                "sources": sources(page, sent),
            }))
        })
        .collect();

    let mut added = HashSet::new();
    let relationships: Vec<Value> = items(answer, "relationships")
        .filter_map(|relationship| {
            let id = known_id(relationship, &sent.open_relationships)?;
            let reference = text(relationship, "ref");
            if !sent.people.contains(&reference) {
                return None;
            }
            if id.is_none()
                && (sent.related.contains(&reference) || !added.insert(reference.clone()))
            {
                return None;
            }
            let kind = cut(&text(relationship, "kind"), MAX_KIND);
            if params::blank(&kind) {
                return None;
            }
            let since = optional(relationship, "since");
            if since.as_str().is_some_and(|s| !SINCE.is_match(s)) {
                return None;
            }
            Some(json!({
                "id": id,
                "ref": reference,
                "kind": kind,
                "since": since,
                "summary": cut(&text(relationship, "summary"), MAX_RELATIONSHIP_SUMMARY),
                "sources": sources(relationship, sent),
            }))
        })
        .collect();

    json!({
        "pages": pages,
        "relationships": relationships,
        "briefing": optional(answer, "briefing").as_str().map(|b| cut(b, MAX_BRIEFING)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent() -> Sent {
        let set = |items: &[&str]| items.iter().map(|s| s.to_string()).collect();
        Sent {
            notes: set(&["n1", "n2"]),
            pages: set(&["page-1", "page-2"]),
            relationships: set(&["rel-1", "rel-2"]),
            open_pages: set(&["page-1"]),
            open_relationships: set(&["rel-1"]),
            people: set(&["people/p1", "people/p2"]),
            related: set(&["people/p1"]),
        }
    }

    fn edit(heading: &str, mode: &str, text: &str) -> Value {
        json!({ "heading": heading, "mode": mode, "text": text })
    }

    fn page(id: &str, section: &str, sources: Value) -> Value {
        json!({
            "id": id, "title": "Work", "section": section, "summary": "",
            "edits": [edit("Now", "append", "b")], "refs": ["people/p1"], "sources": sources,
        })
    }

    fn relationship(id: &str, reference: &str) -> Value {
        json!({
            "id": id, "ref": reference, "kind": "friend", "since": "2020-04",
            "summary": "s", "sources": ["aquamarine/note-n1"],
        })
    }

    #[test]
    fn answers_keep_only_opened_records_people_and_notes_that_were_sent() {
        let kept_page = |id: Value, edits: Value, sources: Value| {
            json!({
                "id": id, "title": "Work", "section": "project", "summary": null, "edits": edits,
                "refs": ["people/p1"], "sources": sources,
            })
        };
        let kept_relationship = |id: Value, reference: &str| {
            json!({
                "id": id, "ref": reference, "kind": "friend", "since": "2020-04",
                "summary": "s", "sources": ["aquamarine/note-n1"],
            })
        };
        let now = json!([edit("Now", "append", "b")]);
        let cases = [
            (
                "a page id that was not sent",
                json!({ "pages": [page("page-9", "project", json!([]))] }),
                json!([]),
                json!([]),
            ),
            (
                "a page that was sent but not opened",
                json!({ "pages": [page("page-2", "project", json!([]))] }),
                json!([]),
                json!([]),
            ),
            (
                "a section that is not theme, year or project",
                json!({ "pages": [page("page-1", "hobby", json!([]))] }),
                json!([]),
                json!([]),
            ),
            (
                "sources outside the sent notes",
                json!({ "pages": [page("", "project", json!([
                    "aquamarine/note-n1", "aquamarine/note-n9", "notes/n2", "aquamarine/note-",
                ]))] }),
                json!([kept_page(
                    Value::Null,
                    now.clone(),
                    json!(["aquamarine/note-n1"])
                )]),
                json!([]),
            ),
            (
                "edits without a known mode or text, and a heading written with ##",
                json!({ "pages": [{
                    "id": "page-1", "title": "Work", "section": "project", "summary": " ",
                    "edits": [edit("Now", "rewrite", "x"), edit("Now", "append", "  "), edit("## Now", "append", "b")],
                    "refs": ["people/p1"], "sources": [],
                }] }),
                json!([kept_page(json!("page-1"), now.clone(), json!([]))]),
                json!([]),
            ),
            (
                "a new page with no edits",
                json!({ "pages": [{
                    "id": "", "title": "Work", "section": "project", "summary": "s", "edits": [],
                    "refs": [], "sources": [],
                }] }),
                json!([]),
                json!([]),
            ),
            (
                "a relationship to a person who was not sent",
                json!({ "relationships": [
                    relationship("rel-1", "people/p9"),
                    relationship("rel-1", "people/p1"),
                ] }),
                json!([]),
                json!([kept_relationship(json!("rel-1"), "people/p1")]),
            ),
            (
                "a relationship that was sent but not opened",
                json!({ "relationships": [relationship("rel-2", "people/p1")] }),
                json!([]),
                json!([]),
            ),
            (
                "a new relationship for a person who already has one",
                json!({ "relationships": [
                    relationship("", "people/p1"),
                    relationship("", "people/p2"),
                    relationship("", "people/p2"),
                ] }),
                json!([]),
                json!([kept_relationship(Value::Null, "people/p2")]),
            ),
            (
                "a relationship with a blank kind, which the schema requires",
                json!({ "relationships": [
                    { "id": "", "ref": "people/p2", "kind": "  ", "since": "", "summary": "s", "sources": [] },
                ] }),
                json!([]),
                json!([]),
            ),
        ];
        for (case, answer, pages, relationships) in cases {
            assert_eq!(
                checked(&answer, &sent()),
                json!({ "pages": pages, "relationships": relationships, "briefing": null }),
                "{case}"
            );
        }
    }

    #[test]
    fn plans_keep_sent_ids_once_and_at_most_eight() {
        let many: Vec<String> = (0..12).map(|i| format!("p{i}")).collect();
        let mut sent = sent();
        sent.pages.extend(many.iter().cloned());
        let mut pages = vec!["page-9".to_string(), "page-1".into(), "page-1".into()];
        pages.extend(many.iter().cloned());
        let answer = json!({ "pages": pages, "relationships": ["rel-2", "rel-9"] });
        let planned = planned(&answer, &sent);
        let mut want = vec!["page-1".to_string()];
        want.extend(many.into_iter().take(7));
        assert_eq!(
            planned,
            json!({ "pages": want, "relationships": ["rel-2"] })
        );
    }
}
