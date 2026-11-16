//! TypeSafe's Jev, a decision model that answers a fixed set of questions
//! with probabilities (https://docs.typesafe.ai/api/system-one.md), with
//! the user's own key. When the user saves a key, Jev decides for note
//! suggestions which kinds of record each paragraph mentions and whether a
//! suggestion is a record the app already has. It is a third party, so no
//! text from a workspace whose notes are encrypted is ever sent to it.
//!
//! The key is `users.jev_api_key`, encrypted like a provider's key.
use std::time::Duration;

use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::references::{NEW, Reference, ReferenceResolver};
use super::suggestions::{Score, SuggestionClassifier};
use super::{answer, decrypt, http_config};
use crate::{ApiError, encryption, outbound, params, time};

/// A version, not the moving `jev-latest` alias, as TypeSafe advises once
/// thresholds are tuned against one.
const MODEL: &str = "jev-1.14.0";
const DEFAULT_BASE_URL: &str = "https://api.typesafe.ai";
/// Short, since the user's model answers instead when Jev does not.
const TIMEOUT: Duration = Duration::from_secs(10);
const OPEN_TIMEOUT: Duration = Duration::from_secs(3);
pub(super) const KEY_LIMIT: usize = 2_000;

/// `AQUAMARINE_JEV_BASE_URL`, which the contract tests point at a local
/// listener, or TypeSafe's API.
fn base_url() -> String {
    std::env::var("AQUAMARINE_JEV_BASE_URL")
        .ok()
        .filter(|u| !params::blank(u))
        .unwrap_or_else(|| DEFAULT_BASE_URL.into())
        .trim_end_matches('/')
        .to_string()
}

/// The user's saved key.
pub(super) async fn key(conn: &mut PgConnection, user: Uuid) -> Result<Option<String>, ApiError> {
    let stored: Option<String> = sqlx::query_scalar("SELECT jev_api_key FROM users WHERE id = $1")
        .bind(user)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
    Ok(decrypt(stored)?.filter(|k| !params::blank(k)))
}

/// Replaces the user's key, or removes it with `None`.
pub(super) async fn save_key(
    conn: &mut PgConnection,
    user: Uuid,
    key: Option<&str>,
) -> Result<(), ApiError> {
    let sealed = key.map(encryption::encrypt).transpose()?;
    sqlx::query("UPDATE users SET jev_api_key = $2, updated_at = $3 WHERE id = $1")
        .bind(user)
        .bind(sealed)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Jev with the user's key. Holds the key, so it has no `Debug`.
pub(super) struct Jev {
    key: String,
}

impl Jev {
    pub(super) fn new(key: String) -> Self {
        Self { key }
    }

    /// One System One request: each question's answer by name. The error
    /// names what failed without any text, since it is logged.
    fn ask(
        &self,
        state: Value,
        questions: Map<String, Value>,
    ) -> Result<Map<String, Value>, String> {
        let url = format!("{}/v1/systemone", base_url());
        let body = json!({ "model": MODEL, "state": state, "questions": questions }).to_string();
        let agent = outbound::agent(&url, http_config(TIMEOUT, OPEN_TIMEOUT))?;
        let request = agent
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Authorization", &format!("Bearer {}", self.key));
        // The body of an error is not read: a 422 quotes the request.
        let (status, text) = answer(request.send(body.as_str())).ok_or("no answer or a timeout")?;
        if !(200..300).contains(&status) {
            return Err(format!("status {status}"));
        }
        serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("answers").and_then(Value::as_object).cloned())
            .ok_or_else(|| "an answer without answers".into())
    }
}

/// What a Noul asks of a paragraph for each kind.
fn kind_question(kind: &str) -> String {
    let what = match kind {
        "task" => "something the writer has to do",
        "event" => "something that happens at a time or on a day",
        "note" => "a topic worth a note of its own",
        "person" => "a named person",
        "link" => "a web address",
        other => other,
    };
    format!(
        "Does this paragraph from the writer's own notes ask for or clearly mention a new \
         record of this kind: {what}?"
    )
}

fn noul(answers: &Map<String, Value>, name: &str) -> Result<f64, String> {
    answers
        .get(name)
        .and_then(|a| a.get("noul"))
        .and_then(Value::as_f64)
        .filter(|p| p.is_finite())
        .map(|p| p.clamp(0.0, 1.0))
        .ok_or_else(|| "a missing answer".into())
}

/// One request for every paragraph: a yes/no question per paragraph and
/// kind, each pointing at its paragraph in the state, so a paragraph can
/// score high for several kinds.
impl SuggestionClassifier for Jev {
    fn classify(
        &self,
        paragraphs: &[String],
        choices: &[&'static str],
    ) -> Result<Vec<Vec<Score>>, String> {
        let mut questions = Map::new();
        let mut state = Map::new();
        for (i, text) in paragraphs.iter().enumerate() {
            state.insert(format!("p{i}"), json!(text));
            for &choice in choices {
                questions.insert(
                    format!("p{i}_{choice}"),
                    json!({
                        "type": "noul",
                        "instructions": {
                            "question": kind_question(choice),
                            "focus": format!("Only the paragraph p{i}."),
                        },
                    }),
                );
            }
        }
        let answers = self.ask(Value::Object(state), questions)?;
        (0..paragraphs.len())
            .map(|i| {
                choices
                    .iter()
                    .map(|&choice| {
                        Ok(Score {
                            choice,
                            p: noul(&answers, &format!("p{i}_{choice}"))?,
                        })
                    })
                    .collect()
            })
            .collect()
    }
}

/// One request for every suggestion: a Noul for whether it is any of its
/// candidates, and a Choice for which one, since TypeSafe advises such a
/// Noul over a "none of these" choice. A candidate's probability is the
/// Noul's times the Choice's, and "new" gets the rest.
impl ReferenceResolver for Jev {
    fn resolve(&self, references: &[Reference]) -> Result<Vec<Vec<(String, f64)>>, String> {
        let mut questions = Map::new();
        let mut state = Map::new();
        for (i, r) in references.iter().enumerate() {
            state.insert(
                format!("s{i}"),
                json!({
                    "suggested": {
                        "kind": r.kind,
                        "title": r.title.unwrap_or(""),
                        "words": r.quote,
                        "paragraph": r.paragraph,
                    },
                    "existing": r.choices.iter().map(|c| c.json()).collect::<Vec<_>>(),
                }),
            );
            questions.insert(
                format!("s{i}_existing"),
                json!({
                    "type": "noul",
                    "instructions": {
                        "question": "Is the suggested record the same thing as one of the existing records?",
                        "compare": [format!("s{i}.suggested"), format!("s{i}.existing")],
                    },
                }),
            );
            let criteria: Map<String, Value> =
                r.choices.iter().map(|c| (c.id.clone(), c.json())).collect();
            questions.insert(
                format!("s{i}_which"),
                json!({
                    "type": "choice",
                    "instructions": {
                        "question": "Which existing record is the suggested record about?",
                        "focus": format!("Only s{i}.suggested."),
                    },
                    "criteria": criteria,
                }),
            );
        }
        let answers = self.ask(Value::Object(state), questions)?;
        references
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let existing = noul(&answers, &format!("s{i}_existing"))?;
                let which = answers
                    .get(&format!("s{i}_which"))
                    .and_then(|a| a.get("probabilities"))
                    .and_then(Value::as_object)
                    .ok_or("a missing answer")?;
                let mut out: Vec<(String, f64)> = r
                    .choices
                    .iter()
                    .map(|c| {
                        let p = which.get(&c.id).and_then(Value::as_f64).unwrap_or(0.0);
                        (c.id.clone(), existing * p.clamp(0.0, 1.0))
                    })
                    .collect();
                out.push((NEW.to_string(), 1.0 - existing));
                Ok(out)
            })
            .collect()
    }
}
