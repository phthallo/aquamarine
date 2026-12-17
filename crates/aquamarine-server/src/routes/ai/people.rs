//! `POST /ai/people`: the people named in one short answer the user wrote,
//! such as "Sam, my sister; Ana from work", with what each is to the writer
//! and how they relate to each other. Nothing is stored and no records are
//! sent: the app matches the names to People on the device. Encrypted notes
//! reach a model only with `allow_sealed`.
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use super::providers;
use super::suggestions::{locate, structured};
use super::{internal, require_ai_enabled};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::routes::sealed;
use crate::{ApiError, AppState};

pub struct PeopleController;

impl Controller for PeopleController {
    const PATH: &'static str = "ai/people";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/ai/people", post(create))
}

const MAX_CHARS: usize = 2_000;
const MAX_PEOPLE: usize = 20;
const MAX_NAME: usize = 120;
const MAX_KIND: usize = 40;
/// Below this a name is dropped. The app starts names under 0.5 on the
/// "Not added" line.
const MIN_CONFIDENCE: f64 = 0.2;
const RATE: u32 = 20;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const TOKENS: u32 = 2_048;

const SYSTEM: &str = "You read one short answer a person wrote to the question \
\"Who are the people you see or talk to most?\" and list the people in it.

For each person give:
- quote: the words that name them, copied exactly as written, typos and case included (\"sammy\", \"mum\").
- name: how to file them: the name with a capital letter (\"Sammy\"), or for a parent or grandparent \
named only by the family word, that word (\"Mum\", \"Dad\", \"Grandma\"). Keep titles that are part of \
how they are called (\"Dr Okafor\", \"Grandma Rose\"). A role before a name that is not a title is the \
relation, not the name (\"Coach Mike\" is Mike, a coach).
- relation: what they are to the writer, in one to three lower-case words, from the text only: \
sister, mother, father, grandmother, boyfriend, wife, coworker, flatmate, friend, coach, GP. \
\"From work\", \"at work\" and \"who I work with\" mean coworker. Fix typos (\"sistr\" is sister) and \
expand short forms (\"bf\" is boyfriend, \"mum\" is mother). Leave it empty when the text does not say.
- confidence: from 0 to 1, that this is a person the writer knows. A word that may be a place or a \
thing rather than a person (\"Leeds\" alone) is below 0.5.

\"Mum and dad\" and \"mum n dad\" are two people. The writer themself (\"me\", \"I\") is not a person \
here. A group with no names (\"the climbing crew\", \"people in Leeds\", \"everyone at work\") is not \
a person: list it under skipped with reason group. A place (\"Leeds\" in \"jo from leeds\") is not a \
person: list it under skipped with reason place only when it could be mistaken for a name. Each \
person once, however often they are named.

relations: how two of the listed people relate to each other, only when the text says so: \
\"Ana is Sam's partner\", \"Sam and her partner Ben\", \"Sam's kids Leo and Mia\", \"my bf Tomás & his \
sister Inés\". from is the index of the person who is the kind to the other, to is the index of the \
other: \"Ana is Sam's partner\" is from Ana, to Sam, kind partner. kind is one of partner, spouse, \
parent, child, sibling, friend, coworker, roommate, neighbor, ex, mother, father, son, daughter, \
sister, brother, husband, wife, boyfriend, girlfriend (\"kids\" is child, \"dad\" is father), or \
other lower-case words only when none of those fits. Never guess a relation the text does not state.";

/// What a request sends.
#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    text: Option<Value>,
    #[serde(deserialize_with = "super::flag")]
    allow_sealed: bool,
}

fn schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["people", "relations", "skipped"],
        "properties": {
            "people": { "type": "array", "items": {
                "type": "object", "additionalProperties": false,
                "required": ["quote", "name", "relation", "confidence"],
                "properties": {
                    "quote": { "type": "string" },
                    "name": { "type": "string" },
                    "relation": { "type": "string" },
                    "confidence": { "type": "number" }
                }
            } },
            "relations": { "type": "array", "items": {
                "type": "object", "additionalProperties": false,
                "required": ["from", "to", "kind"],
                "properties": {
                    "from": { "type": "integer" },
                    "to": { "type": "integer" },
                    "kind": { "type": "string" }
                }
            } },
            "skipped": { "type": "array", "items": {
                "type": "object", "additionalProperties": false,
                "required": ["quote", "reason"],
                "properties": {
                    "quote": { "type": "string" },
                    "reason": { "type": "string", "enum": ["group", "place"] }
                }
            } }
        }
    })
}

async fn create(
    ctx: Ctx<PeopleController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let sent: Sent = params.parse()?;
    let text = sent.text.as_ref().map(params::to_s).unwrap_or_default();
    let text = params::strip(&text).to_string();
    if text.is_empty() {
        return Err(params::invalid(&["Text can't be blank".into()]));
    }
    if text.chars().count() > MAX_CHARS {
        return Err(params::invalid(&[format!(
            "Text is too long (at most {MAX_CHARS} characters)"
        )]));
    }
    let mut conn = state.pool.acquire().await?;
    let sealed = sealed::current_version(&mut conn, ctx.account.id, "pages")
        .await?
        .is_some();
    if sealed && !sent.allow_sealed {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Notes in this workspace are encrypted, so they are not sent to a model.",
        ));
    }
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
    if state
        .rate_limits
        .exceeded_for("ai/people", None, Some(ctx.user.id), RATE, RATE_WINDOW)
    {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests. Try again in a minute.",
        ));
    }
    let asked = text.clone();
    let raw = tokio::task::spawn_blocking(move || {
        structured(&provider, SYSTEM, asked, "people", schema(), TOKENS, false)
    })
    .await
    .map_err(|_| internal("the people request panicked"))?
    .map_err(|message| ApiError::new(StatusCode::BAD_GATEWAY, &message))?;
    Ok(Json(read(&raw, &text)))
}

/// The model's answer checked against the text: a person or skipped
/// words whose quote is not in it are dropped, as are low confidence,
/// repeated and over-long names. Relations keep to the people kept, by
/// their new index. Spans count UTF-16 code units, as JavaScript does.
fn read(raw: &Value, text: &str) -> Value {
    let list = |key: &str| {
        raw.get(key)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let string = |v: &Value, key: &str| {
        v.get(key)
            .and_then(Value::as_str)
            .map(params::strip)
            .unwrap_or("")
            .to_string()
    };
    let mut people: Vec<Value> = Vec::new();
    // The model's index of each person kept, at their new index.
    let mut kept: Vec<usize> = Vec::new();
    for (i, person) in list("people").iter().enumerate() {
        if people.len() >= MAX_PEOPLE {
            break;
        }
        let name = string(person, "name");
        let confidence = person
            .get("confidence")
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
            .clamp(0.0, 1.0);
        if name.is_empty() || name.chars().count() > MAX_NAME || confidence < MIN_CONFIDENCE {
            continue;
        }
        let Some((start, end)) =
            locate(text, &string(person, "quote")).or_else(|| locate(text, &name))
        else {
            continue;
        };
        if people.iter().any(|p| {
            p["name"]
                .as_str()
                .is_some_and(|n| n.to_lowercase() == name.to_lowercase())
        }) {
            continue;
        }
        let relation: String = string(person, "relation").to_lowercase();
        let relation = if relation.chars().count() > MAX_KIND {
            String::new()
        } else {
            relation
        };
        people.push(json!({ "name": name, "span": [start, end], "relation": relation, "confidence": confidence }));
        kept.push(i);
    }
    let at = |v: &Value, key: &str| {
        v.get(key)
            .and_then(Value::as_u64)
            .and_then(|i| kept.iter().position(|&k| k as u64 == i))
    };
    let mut relations: Vec<Value> = Vec::new();
    for relation in list("relations") {
        let kind = string(&relation, "kind").to_lowercase();
        let (Some(from), Some(to)) = (at(&relation, "from"), at(&relation, "to")) else {
            continue;
        };
        if from == to || kind.is_empty() || kind.chars().count() > MAX_KIND {
            continue;
        }
        let pair = |r: &Value| (r["from"].as_u64(), r["to"].as_u64());
        if relations.iter().any(|r| {
            pair(r) == (Some(from as u64), Some(to as u64))
                || pair(r) == (Some(to as u64), Some(from as u64))
        }) {
            continue;
        }
        relations.push(json!({ "from": from, "to": to, "kind": kind }));
    }
    let skipped: Vec<Value> = list("skipped")
        .iter()
        .filter_map(|s| {
            let reason = string(s, "reason");
            if !matches!(reason.as_str(), "group" | "place") {
                return None;
            }
            let (start, end) = locate(text, &string(s, "quote"))?;
            let units: Vec<u16> = text.encode_utf16().skip(start).take(end - start).collect();
            Some(json!({ "text": String::from_utf16_lossy(&units), "span": [start, end], "reason": reason }))
        })
        .collect();
    json!({ "people": people, "relations": relations, "skipped": skipped })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(out: &Value) -> Vec<(String, String)> {
        out["people"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| {
                (
                    p["name"].as_str().unwrap().to_string(),
                    p["relation"].as_str().unwrap().to_string(),
                )
            })
            .collect()
    }

    #[test]
    fn people_whose_words_are_not_in_the_answer_are_dropped() {
        let text = "sammy my sister obvs, mum n dad";
        let raw = json!({ "people": [
            { "quote": "sammy", "name": "Sammy", "relation": "Sister", "confidence": 0.9 },
            { "quote": "mum", "name": "Mum", "relation": "mother", "confidence": 0.9 },
            { "quote": "dad", "name": "Dad", "relation": "father", "confidence": 0.9 },
            { "quote": "Greg", "name": "Greg", "relation": "", "confidence": 0.9 }
        ], "relations": [], "skipped": [] });
        let out = read(&raw, text);
        assert_eq!(
            names(&out),
            [
                ("Sammy".into(), "sister".into()),
                ("Mum".into(), "mother".into()),
                ("Dad".into(), "father".into())
            ]
        );
        assert_eq!(out["people"][0]["span"], json!([0, 5]));
        assert_eq!(out["people"][1]["span"], json!([22, 25]));
    }

    #[test]
    fn unsure_repeated_blank_and_long_names_are_dropped_and_long_relations_left_blank() {
        let text = "Sam, sam, Leeds, Jo";
        let long = "x".repeat(MAX_KIND + 1);
        let raw = json!({ "people": [
            { "quote": "Sam", "name": "Sam", "relation": long, "confidence": 0.9 },
            { "quote": "sam", "name": "sam", "relation": "", "confidence": 0.9 },
            { "quote": "Leeds", "name": "Leeds", "relation": "", "confidence": 0.1 },
            { "quote": "Jo", "name": " ", "relation": "", "confidence": 0.9 }
        ], "relations": [], "skipped": [] });
        assert_eq!(names(&read(&raw, text)), [("Sam".into(), String::new())]);
    }

    #[test]
    fn relations_follow_the_people_kept_and_never_repeat_a_pair() {
        let text = "Sam, Greg? no. Ben is Sam's partner";
        let raw = json!({ "people": [
            { "quote": "Sam", "name": "Sam", "relation": "", "confidence": 0.9 },
            { "quote": "Zed", "name": "Zed", "relation": "", "confidence": 0.9 },
            { "quote": "Ben", "name": "Ben", "relation": "", "confidence": 0.9 }
        ], "relations": [
            { "from": 2, "to": 0, "kind": "Partner" },
            { "from": 0, "to": 2, "kind": "partner" },
            { "from": 1, "to": 0, "kind": "friend" },
            { "from": 0, "to": 0, "kind": "self" }
        ], "skipped": [] });
        let out = read(&raw, text);
        assert_eq!(
            out["relations"],
            json!([{ "from": 1, "to": 0, "kind": "partner" }])
        );
    }

    #[test]
    fn skipped_words_keep_the_text_as_written_and_a_known_reason() {
        let text = "the climbing crew, jo from leeds";
        let raw = json!({ "people": [], "relations": [], "skipped": [
            { "quote": "The climbing crew", "reason": "group" },
            { "quote": "leeds", "reason": "place" },
            { "quote": "jo", "reason": "nonsense" },
            { "quote": "Paris", "reason": "place" }
        ] });
        let out = read(&raw, text);
        assert_eq!(
            out["skipped"],
            json!([
                { "text": "the climbing crew", "span": [0, 17], "reason": "group" },
                { "text": "leeds", "span": [27, 32], "reason": "place" }
            ])
        );
    }

    #[test]
    fn at_most_twenty_people_are_kept() {
        let names: Vec<String> = (0..25).map(|i| format!("Person{i:02}")).collect();
        let text = names.join(", ");
        let raw = json!({ "people": names.iter().map(|n| json!({ "quote": n, "name": n, "relation": "", "confidence": 0.9 })).collect::<Vec<_>>(), "relations": [], "skipped": [] });
        assert_eq!(
            read(&raw, &text)["people"].as_array().unwrap().len(),
            MAX_PEOPLE
        );
    }
}
