//! The member's AI provider and the run-bound tool endpoint, for the
//! shared loop. Matches `providerTurn` in `clients/app/src/device_loop.ts`:
//! one retry, errors that name the status only (a provider's error body can
//! quote the prompt), and the key in memory for this run only.
use std::time::Duration;

use aquamarine_core::agent::{Device, Stop, Turn, anthropic_turn, openai_turn};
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
}

/// Whether the runner may send its token or the notes to `url`: over https,
/// or over plain http to this machine only, as the desktop app allows
/// (`clients/app/src-tauri/capabilities/http.json`).
pub fn secure_url(url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(url) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    match url.scheme() {
        "https" => !host.is_empty(),
        "http" => {
            let host = host.trim_start_matches('[').trim_end_matches(']');
            host.eq_ignore_ascii_case("localhost")
                || host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        }
        _ => false,
    }
}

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
}

impl Device for Runner<'_> {
    async fn turn(&mut self, body: &Value) -> Result<Turn, Stop> {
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
                Stop::Provider {
                    message: format!("Could not reach {name}."),
                    unreachable: true,
                }
            });
        };
        let status = response.status();
        let model = &self.key.model;
        match status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err(Stop::provider(format!(
                    "{name} rejected the key. Check it in Settings > Models and tools."
                )));
            }
            StatusCode::NOT_FOUND if anthropic => {
                return Err(Stop::provider(format!(
                    "{name} does not know the model {model}."
                )));
            }
            StatusCode::NOT_FOUND => {
                return Err(Stop::provider(format!(
                    "{name} does not know the model {model}, or the base URL is wrong."
                )));
            }
            StatusCode::TOO_MANY_REQUESTS => {
                return Err(Stop::provider(format!(
                    "{name} is rate limiting requests. Try again in a minute."
                )));
            }
            s if !s.is_success() => {
                return Err(Stop::provider(format!(
                    "{name} returned an error ({}).",
                    s.as_u16()
                )));
            }
            _ => {}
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
    use super::secure_url;

    #[test]
    fn plain_http_reaches_only_this_machine() {
        for allowed in [
            "https://api.anthropic.com",
            "http://localhost:11434/v1",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
        ] {
            assert!(secure_url(allowed), "{allowed}");
        }
        for refused in [
            "http://example.com",
            "http://192.168.1.4:11434/v1",
            "http://localhost.example.com",
            "ftp://example.com",
            "example.com",
        ] {
            assert!(!secure_url(refused), "{refused}");
        }
    }
}
