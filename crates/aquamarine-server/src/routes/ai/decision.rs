//! The user's decision model: a model that answers a fixed set of
//! questions with probabilities instead of text. It decides for note
//! suggestions which kinds of record each paragraph mentions and whether a
//! suggestion is a record the app already has. The user picks the
//! endpoint, so no text from a workspace whose notes are encrypted is ever
//! sent to it.
//!
//! Two API formats:
//! - `system_one`: TypeSafe's System One (https://docs.typesafe.ai/api/system-one.md),
//!   `POST {base}/v1/systemone`, which gateways such as OpenRouter serve
//!   unchanged under their own base URL.
//! - `cloudflare`: Cloudflare's Clef on Workers AI
//!   (https://developers.cloudflare.com/workers-ai/models/clef/), the same
//!   questions and answers at `POST {account}/ai/run/@cf/cloudflare/{model}`.
//!
//! The settings are `users.decision_*`; the key is encrypted like a
//! provider's key.
use std::time::Duration;

use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::references::{NEW, Reference, ReferenceResolver};
use super::suggestions::{PERSON, Score, SuggestionClassifier};
use super::{answer, decrypt, http_config, internal};
use crate::params::{self, Params};
use crate::{ApiError, encryption, outbound, time};

pub(super) const FORMATS: &[&str] = &["system_one", "cloudflare"];
const KEY_LIMIT: usize = 2_000;
const MODEL_LIMIT: usize = 120;
/// Short, since the user's model answers instead when this one does not.
const TIMEOUT: Duration = Duration::from_secs(10);
const OPEN_TIMEOUT: Duration = Duration::from_secs(3);
const CLEF_PREFIX: &str = "@cf/cloudflare/";

fn default_base_url(format: &str) -> Option<&'static str> {
    (format == "system_one").then_some("https://api.typesafe.ai")
}

/// A version for System One, not the moving `jev-latest` alias, as
/// TypeSafe advises once thresholds are tuned against one.
fn default_model(format: &str) -> &'static str {
    if format == "cloudflare" {
        "clef"
    } else {
        "jev-1.14.0"
    }
}

/// What a pasted URL may end with that is not part of the base.
fn request_path(format: &str) -> &'static str {
    if format == "cloudflare" {
        "/ai/run"
    } else {
        "/v1/systemone"
    }
}

/// `users.decision_*` as saved. Holds the clear key, so it has no `Debug`.
pub(super) struct Saved {
    format: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    key: Option<String>,
}

impl Saved {
    pub(super) async fn load(conn: &mut PgConnection, user: Uuid) -> Result<Self, ApiError> {
        let row = sqlx::query(
            "SELECT decision_format, decision_base_url, decision_model, decision_api_key \
             FROM users WHERE id = $1",
        )
        .bind(user)
        .fetch_one(&mut *conn)
        .await?;
        let present = |v: Option<String>| v.filter(|v| !params::blank(v));
        Ok(Self {
            format: present(row.try_get("decision_format")?),
            base_url: present(row.try_get("decision_base_url")?),
            model: present(row.try_get("decision_model")?),
            key: present(decrypt(row.try_get("decision_api_key")?)?),
        })
    }

    pub(super) fn format(&self) -> &str {
        self.format.as_deref().unwrap_or("system_one")
    }

    /// The base URL the user typed; `None` means the format's default.
    pub(super) fn base_url(&self) -> Option<&str> {
        self.base_url.as_deref()
    }

    /// The model the user typed; `None` means the format's default.
    pub(super) fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    pub(super) fn key_set(&self) -> bool {
        self.key.is_some()
    }

    /// The model to ask, when the user set one up: a key for the default
    /// endpoint, or any endpoint of their own, which may need no key.
    pub(super) fn model_to_ask(&self) -> Option<Decision> {
        if self.key.is_none() && self.base_url.is_none() {
            return None;
        }
        let format = self.format().to_string();
        let base = self
            .base_url
            .as_deref()
            .or(default_base_url(&format))?
            .to_string();
        let model = self
            .model
            .clone()
            .unwrap_or_else(|| default_model(&format).into());
        Some(Decision {
            format,
            base,
            model,
            key: self.key.clone(),
        })
    }

    /// `PATCH /ai/settings`: `decision_format`, `decision_base_url` and
    /// `decision_model`, where blank means the default; `decision_api_key`,
    /// where blank keeps the saved key; and `clear_decision_key`.
    pub(super) async fn update(
        mut self,
        conn: &mut PgConnection,
        user: Uuid,
        params: &Params,
    ) -> Result<(), ApiError> {
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct Sent {
            #[serde(deserialize_with = "super::scalar")]
            decision_format: Option<Value>,
            #[serde(deserialize_with = "super::scalar")]
            decision_base_url: Option<Value>,
            #[serde(deserialize_with = "super::scalar")]
            decision_model: Option<Value>,
            #[serde(deserialize_with = "super::scalar")]
            decision_api_key: Option<Value>,
            #[serde(deserialize_with = "super::flag")]
            clear_decision_key: bool,
        }
        let p: Sent = params.parse()?;
        let text = |sent: Option<Value>| sent.map(|v| params::string(&v).unwrap_or_default());
        let format = text(p.decision_format);
        let base_url = text(p.decision_base_url);
        let model = text(p.decision_model);
        let key = text(p.decision_api_key).filter(|k| !params::blank(k));
        let clear = p.clear_decision_key;
        if format.is_none() && base_url.is_none() && model.is_none() && key.is_none() && !clear {
            return Ok(());
        }
        let mut errors = Vec::new();
        if let Some(format) = format {
            let format = params::strip(&format).to_string();
            if params::blank(&format) {
                self.format = None;
            } else if FORMATS.contains(&format.as_str()) {
                self.format = Some(format);
            } else {
                errors.push("Decision format is not included in the list".to_string());
            }
        }
        if let Some(url) = base_url {
            self.base_url = super::base_url(Some(&url), Some(request_path(self.format())));
        }
        if let Some(model) = model {
            let model = params::strip(&model);
            let model = model.strip_prefix(CLEF_PREFIX).unwrap_or(model);
            if model.chars().count() > MODEL_LIMIT {
                errors.push(format!(
                    "Decision model is too long (maximum is {MODEL_LIMIT} characters)"
                ));
            } else if !model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.:/@~-".contains(&c))
            {
                errors.push("Decision model is invalid".to_string());
            }
            self.model = (!model.is_empty()).then(|| model.to_string());
        }
        if let Some(key) = key {
            let key = params::strip(&key);
            if key.chars().count() > KEY_LIMIT {
                errors.push(format!(
                    "Decision api key is too long (maximum is {KEY_LIMIT} characters)"
                ));
            }
            self.key = Some(key.to_string());
        }
        if clear {
            self.key = None;
        }
        if self.base_url.is_none() && default_base_url(self.format()).is_none() {
            errors.push("Decision base url can't be blank for this format".to_string());
        }
        if let Some(url) = self.base_url.clone() {
            let problem = tokio::task::spawn_blocking(move || outbound::problem(&url))
                .await
                .map_err(|_| internal("the URL check panicked"))?;
            if let Some(problem) = problem {
                errors.push(format!("Decision base url {problem}"));
            }
        }
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        sqlx::query(
            "UPDATE users SET decision_format = $2, decision_base_url = $3, decision_model = $4, \
             decision_api_key = $5, updated_at = $6 WHERE id = $1",
        )
        .bind(user)
        .bind(&self.format)
        .bind(&self.base_url)
        .bind(&self.model)
        .bind(self.key.as_deref().map(encryption::encrypt).transpose()?)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
        Ok(())
    }
}

/// The decision model to ask. Holds the key, so it has no `Debug`.
pub(super) struct Decision {
    format: String,
    base: String,
    model: String,
    key: Option<String>,
}

impl Decision {
    /// What tells one setup's cached answers from another's.
    pub(super) fn cache_tag(&self) -> String {
        format!("{} {} {}", self.format, self.base, self.model)
    }

    /// One question about a fixed paragraph: whether the endpoint, model
    /// and key answer at all.
    pub(super) fn check(&self) -> Result<(), String> {
        self.classify(&["Call Sam tomorrow about the lease.".into()], &["task"])
            .map(|_| ())
    }

    fn url(&self) -> String {
        if self.format == "cloudflare" {
            format!("{}/ai/run/{CLEF_PREFIX}{}", self.base, self.model)
        } else {
            format!("{}/v1/systemone", self.base)
        }
    }

    /// One request: each question's answer by name. The error names what
    /// failed without any text, since it is logged.
    fn ask(
        &self,
        state: Value,
        questions: Map<String, Value>,
    ) -> Result<Map<String, Value>, String> {
        let url = self.url();
        let body = json!({ "model": self.model, "state": state, "questions": questions });
        let agent = outbound::agent(&url, http_config(TIMEOUT, OPEN_TIMEOUT))?;
        let mut request = agent.post(&url).header("Content-Type", "application/json");
        if let Some(key) = &self.key {
            request = request.header("Authorization", &format!("Bearer {key}"));
        }
        // The body of an error is not read: a 422 quotes the request.
        let (status, text) =
            answer(request.send(body.to_string().as_str())).ok_or("no answer or a timeout")?;
        if !(200..300).contains(&status) {
            return Err(format!("status {status}"));
        }
        let value: Value = serde_json::from_str(&text).map_err(|_| "an answer that is not JSON")?;
        // Workers AI's REST API may wrap a model's output in `result`.
        value
            .get("answers")
            .or_else(|| value.pointer("/result/answers"))
            .and_then(Value::as_object)
            .cloned()
            .ok_or_else(|| "an answer without answers".into())
    }
}

/// What a Noul asks of a paragraph for each kind.
fn kind_question(kind: &str) -> String {
    let what = match kind {
        "task" => "something the writer has to do",
        "event" => "something that happens at a time or on a day",
        "note" => "a topic worth a note of its own",
        "person" => PERSON,
        "link" => "a web address",
        other => other,
    };
    format!(
        "A record can be made for {what}. Does this paragraph from the writer's own notes ask \
         for or clearly mention a new one?"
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
impl SuggestionClassifier for Decision {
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
impl ReferenceResolver for Decision {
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
