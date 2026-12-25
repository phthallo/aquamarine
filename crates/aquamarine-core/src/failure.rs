//! What a failed run saves about its failure: names, codes and ids, and never
//! note text, a tool's arguments or the provider's own message.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::provider_error::{Cause, ProviderError};

const TEXT_CHARS: usize = 100;
/// More steps than a workflow may have.
const MAX_STEP: u64 = 100;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Failure {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cause: Option<Cause>,
    /// The HTTP status of the provider's answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    /// The provider's name for the error.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// The provider's id of the request.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The last tool the run called.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// For `Cause::SignIn`, the key of the listed service. None for a server
    /// that was added by its address.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<String>,
    /// The workflow step it stopped at, from 1.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<usize>,
    /// How many steps the workflow has.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub steps: Option<usize>,
}

impl Failure {
    /// For an error in our own words.
    pub fn said(message: &str) -> Self {
        Self {
            cause: Cause::said(message),
            ..Self::default()
        }
    }

    pub fn of(error: &ProviderError, status: u16) -> Self {
        Self {
            cause: Some(error.cause),
            status: Some(status),
            kind: name(&error.kind),
            request_id: name(&error.request_id),
            ..Self::default()
        }
    }

    /// What a device sent. Its text is untrusted, so anything but a known
    /// cause, a possible number or a short name is left out. The provider and
    /// the model are the server's to add.
    pub fn from_device(sent: &Value) -> Self {
        let text = |key: &str| sent[key].as_str().and_then(name);
        let number =
            |key: &str, from: u64, to: u64| sent[key].as_u64().filter(|n| (from..=to).contains(n));
        Self {
            cause: Cause::deserialize(&sent["cause"]).ok(),
            status: number("status", 100, 599).and_then(|n| u16::try_from(n).ok()),
            kind: text("kind"),
            request_id: text("request_id"),
            tool: text("tool"),
            step: number("step", 1, MAX_STEP).and_then(|n| usize::try_from(n).ok()),
            ..Self::default()
        }
    }

    pub fn json(&self) -> Value {
        json!(self)
    }

    /// The run's `failure`, with the time it failed.
    pub fn saved(&self, at: impl Serialize) -> Value {
        let mut saved = self.json();
        saved["at"] = json!(at);
        saved
    }
}

/// `text` if it is a short name: a tool, a model, a code or an id. A sentence
/// is none.
pub fn name(text: &str) -> Option<String> {
    let allowed =
        |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':' | '/' | '@');
    (!text.is_empty() && text.len() <= TEXT_CHARS && text.chars().all(allowed))
        .then(|| text.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_codes_names_and_numbers_are_kept_of_what_a_device_sends() {
        let sent = json!({
            "cause": "balance", "status": 429, "kind": "insufficient_quota",
            "request_id": "req_1", "tool": "notes_append", "step": 2,
            "provider": "elsewhere.example", "model": "other", "note": "Dear diary",
        });
        assert_eq!(
            Failure::from_device(&sent).json(),
            json!({
                "cause": "balance", "status": 429, "kind": "insufficient_quota",
                "request_id": "req_1", "tool": "notes_append", "step": 2,
            })
        );
        let odd = json!({
            "cause": "Dear diary", "status": 42_900, "kind": "Dear diary",
            "request_id": "a".repeat(101), "tool": { "text": "Dear diary" }, "step": 0,
        });
        assert_eq!(Failure::from_device(&odd), Failure::default());
        assert_eq!(
            Failure::from_device(&json!("Dear diary")),
            Failure::default()
        );
    }
}
