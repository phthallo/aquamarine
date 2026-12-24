//! The member's AI provider and the run-bound tool endpoint, for the
//! shared loop. Matches `providerTurn` in `clients/app/src/device_loop.ts`:
//! one retry, errors without the provider's own text (which can quote the
//! prompt), and the key in memory for this run only.
use std::time::Duration;

use aquamarine_core::agent::{
    Device, Stop, Turn, anthropic_turn, cache_through_openrouter, is_openrouter, openai_turn,
};
use aquamarine_core::provider_error::{self, Endpoint};
use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use zeroize::Zeroize;

use crate::api::Api;

/// Under the 15 minutes after which the server fails an idle run.
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const RETRY: Duration = Duration::from_millis(500);

/// `GET /ai/providers/:id/key`.
pub struct ProviderKey {
    pub kind: String,
    pub base_url: String,
    pub model: String,
    api_key: String,
}

impl ProviderKey {
    /// No provider, for a run of tool steps alone, which asks none.
    pub fn none() -> Self {
        Self {
            kind: String::new(),
            base_url: String::new(),
            model: String::new(),
            api_key: String::new(),
        }
    }
}

impl Drop for ProviderKey {
    fn drop(&mut self) {
        self.api_key.zeroize();
    }
}

impl ProviderKey {
    pub fn from(mut answer: Value) -> Self {
        let mut take = |key: &str| match answer.get_mut(key).map(Value::take) {
            Some(Value::String(s)) => s,
            _ => String::new(),
        };
        let key = Self {
            kind: take("kind"),
            base_url: take("base_url").trim_end_matches('/').to_string(),
            model: take("model"),
            api_key: take("api_key"),
        };
        if let Some(Value::String(left)) = answer.get_mut("api_key") {
            left.zeroize();
        }
        key
    }

    /// The `body` of one request of the chat `session`, with what the
    /// provider needs to cache it.
    fn cached(&self, body: &Value, session: &str) -> Value {
        let mut body = body.clone();
        if self.kind == "openai" && is_openrouter(&self.base_url) {
            cache_through_openrouter(&mut body, session);
        }
        body
    }
}

pub use aquamarine_core::api::client::secure_url;

pub struct Runner<'a> {
    pub client: &'a Client,
    pub api: &'a Api,
    pub run_id: &'a str,
    pub key: &'a ProviderKey,
}

impl Runner<'_> {
    fn host(&self) -> Result<String, Stop> {
        reqwest::Url::parse(&self.key.base_url)
            .ok()
            .and_then(|u| {
                u.host_str().map(|h| {
                    u.port()
                        .map_or_else(|| h.to_string(), |p| format!("{h}:{p}"))
                })
            })
            .ok_or_else(|| Stop::provider("The AI provider's base URL is not valid."))
    }

    async fn ask(&self, body: &Value) -> Result<Turn, Stop> {
        let name = self.host()?;
        if !secure_url(&self.key.base_url) {
            return Err(Stop::provider(format!(
                "{name} must be reached over https from a runner."
            )));
        }
        let anthropic = self.key.kind == "anthropic";
        let url = if anthropic {
            format!("{}/v1/messages", self.key.base_url)
        } else {
            format!("{}/chat/completions", self.key.base_url)
        };
        let bytes = serde_json::to_vec(body).unwrap_or_default();
        let mut response = None;
        let mut timed_out = false;
        for attempt in 0..2 {
            let mut request = self
                .client
                .post(&url)
                .header("Content-Type", "application/json")
                .timeout(PROVIDER_TIMEOUT)
                .body(bytes.clone());
            if anthropic {
                request = request.header("anthropic-version", "2026-10-21");
            }
            if !aquamarine_core::agent::blank(&self.key.api_key) {
                request = request.bearer_auth(&self.key.api_key);
            }
            let sent = request.send().await;
            timed_out = sent.as_ref().is_err_and(reqwest::Error::is_timeout);
            let answered = sent.ok();
            let retry = answered.as_ref().is_none_or(|r| {
                let s = r.status();
                matches!(s.as_u16(), 408 | 409 | 429) || s.is_server_error()
            });
            response = answered;
            if !(retry && attempt == 0 && !timed_out) {
                break;
            }
            tokio::time::sleep(RETRY).await;
        }
        let Some(response) = response else {
            return Err(if timed_out {
                Stop::provider(format!("{name} took too long to answer."))
            } else {
                Stop::provider(format!("Could not reach {name}."))
            });
        };
        let status = response.status();
        if !status.is_success() {
            let request_id = ["request-id", "x-request-id"]
                .iter()
                .find_map(|header| response.headers().get(*header)?.to_str().ok())
                .map(str::to_string);
            let text = response.text().await.unwrap_or_default();
            let to = Endpoint {
                name: &name,
                model: &self.key.model,
                anthropic,
            };
            let error =
                provider_error::read(&to, status.as_u16(), &text, None, request_id.as_deref());
            eprintln!(
                "aquamarine-runner: the AI provider answered {} ({}, request {})",
                status.as_u16(),
                error.kind,
                error.request_id
            );
            return Err(Stop::refused(error, status.as_u16()));
        }
        let unreadable =
            || Stop::provider(format!("{name} sent an answer that could not be read."));
        let bytes = response.bytes().await.map_err(|_| unreadable())?;
        let answer: Value = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
        let turn = if anthropic {
            anthropic_turn(answer)
        } else {
            openai_turn(&name, &answer)
        };
        turn.map_err(Stop::provider)
    }
}

impl Device for Runner<'_> {
    async fn turn(&mut self, body: &Value) -> Result<Turn, Stop> {
        // A runner drives workflow runs only, each its own chat.
        self.ask(&self.key.cached(body, self.run_id)).await
    }

    async fn read(&mut self, body: &Value) -> Result<Turn, Stop> {
        self.ask(body).await
    }

    async fn tool_calls(&mut self, calls: Vec<Value>) -> Result<Vec<Value>, Stop> {
        let path = format!("/ai/runs/{}/tool_calls", self.run_id);
        match self.api.post(&path, &json!({ "calls": calls })).await {
            Ok(answer) => Ok(answer
                .get("results")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()),
            Err(e) if e.status == Some(StatusCode::CONFLICT) => Err(Stop::Ended),
            Err(e) => Err(Stop::Server(e.message)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_openrouter_is_told_the_chat_and_given_cache_marks() {
        let asked = json!({
            "model": "anthropic/claude-sonnet-5.6",
            "messages": [{ "role": "system", "content": "fixed" }],
        });
        let sent = |base_url: &str| {
            ProviderKey::from(json!({ "kind": "openai", "base_url": base_url }))
                .cached(&asked, "run-1")
        };
        let body = sent("https://openrouter.ai/api/v1/");
        assert_eq!(body["session_id"], "run-1");
        assert_eq!(
            body["messages"][0]["content"][0]["cache_control"]["type"],
            "ephemeral"
        );
        assert_eq!(sent("https://models.example.com/v1"), asked);
    }
}
