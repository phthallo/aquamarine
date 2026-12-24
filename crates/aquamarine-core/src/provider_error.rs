//! What an AI provider's error answer says, in the words a run's error
//! shows, for the server, the runner and the app.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::untrusted;

/// The longest reason shown from the provider's own message.
const REASON_CHARS: usize = 200;
/// A reason that repeats this many characters in a row of the request is
/// left out.
const QUOTE_CHARS: usize = 24;

/// Why a provider did not answer a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Cause {
    /// It refused the key.
    Key,
    /// It does not know the model.
    Model,
    /// The account has no credit left.
    Balance,
    /// The request is too long for the model.
    TooLong,
    RateLimit,
    Overloaded,
    /// An error on the provider's side.
    Server,
    /// It refused the thinking blocks it was sent back.
    Thinking,
    /// It refused the request for another reason.
    Refused,
}

impl Cause {
    /// Whether the same request may work later.
    pub fn passing(self) -> bool {
        matches!(self, Self::RateLimit | Self::Overloaded | Self::Server)
    }
}

/// The provider a request was sent to.
pub struct Endpoint<'a> {
    pub name: &'a str,
    pub model: &'a str,
    /// Whether it takes the Messages API, whose base URL is rarely the
    /// member's own.
    pub anthropic: bool,
}

pub struct ProviderError {
    /// The run's error.
    pub message: String,
    pub cause: Cause,
    /// The provider's name for the error.
    pub kind: String,
    /// The provider's id of the request.
    pub request_id: String,
}

/// The error for an answer with the error `status` and `body`. `request_id`
/// is the answer's header, if it had one. `sent` is the request's JSON, with
/// which the message may hold the provider's own reason. That reason can
/// quote a few words of the request, so a run on a device, whose notes the
/// server must not see, gives none and gets only the messages of [`told`].
pub fn read(
    to: &Endpoint,
    status: u16,
    body: &str,
    sent: Option<&str>,
    request_id: Option<&str>,
) -> ProviderError {
    let name = to.name;
    let body: Value = serde_json::from_str(body).unwrap_or_default();
    let error = &body["error"];
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let said = [&error["message"], error, &body["message"]]
        .into_iter()
        .find_map(Value::as_str)
        .unwrap_or_default();
    let code = text(&error["code"]);
    let kind = [text(&error["type"]), code.clone()]
        .into_iter()
        .find(|kind| !kind.is_empty())
        .unwrap_or_default();
    let cause = cause(status, &kind, &code, said);
    let message = told(to, status, cause).unwrap_or_else(|| {
        match one_line(said).filter(|line| sent.is_some_and(|sent| !repeats(line, sent))) {
            Some(reason) if reason.ends_with(['.', '!', '?', '…']) => {
                format!("{name} returned an error ({status}): {reason}")
            }
            Some(reason) => format!("{name} returned an error ({status}): {reason}."),
            None => format!("{name} returned an error ({status})."),
        }
    });
    ProviderError {
        message,
        cause,
        kind: plain(&kind),
        request_id: plain(
            body["request_id"]
                .as_str()
                .or(request_id)
                .unwrap_or_default(),
        ),
    }
}

/// An empty balance comes with several statuses, OpenAI's with 429, so the
/// body is read before the status.
fn cause(status: u16, kind: &str, code: &str, said: &str) -> Cause {
    let said = said.to_lowercase();
    if status == 402
        || kind == "billing_error"
        || [kind, code].contains(&"insufficient_quota")
        || said.contains("credit balance is too low")
    {
        return Cause::Balance;
    }
    match status {
        400 if said.contains("thinking")
            && (said.contains("block") || said.contains("signature")) =>
        {
            Cause::Thinking
        }
        401 | 403 => Cause::Key,
        404 => Cause::Model,
        429 => Cause::RateLimit,
        // Some local servers answer this with a 500.
        _ if status == 413
            || code == "context_length_exceeded"
            || said.contains("prompt is too long")
            || said.contains("maximum context length") =>
        {
            Cause::TooLong
        }
        529 => Cause::Overloaded,
        500.. => Cause::Server,
        _ => Cause::Refused,
    }
}

/// The message in words of our own, which holds no text of the request; none
/// for a cause that only the provider's own message explains.
fn told(to: &Endpoint, status: u16, cause: Cause) -> Option<String> {
    let Endpoint { name, model, .. } = to;
    Some(match cause {
        Cause::Key => format!("{name} rejected the key. Check it in Settings > Models and tools."),
        Cause::Model if to.anthropic => format!("{name} does not know the model {model}."),
        Cause::Model => {
            format!("{name} does not know the model {model}, or the base URL is wrong.")
        }
        Cause::RateLimit => format!("{name} is rate limiting requests. Try again in a minute."),
        Cause::Overloaded => format!("{name} is overloaded. Try again in a minute."),
        Cause::Balance => {
            format!("{name} returned an error ({status}): the account's credit balance is too low.")
        }
        Cause::TooLong => {
            format!("{name} returned an error ({status}): the request is too long for this model.")
        }
        Cause::Thinking => format!(
            "{name} returned an error ({status}): it refused the model's earlier steps. Try again."
        ),
        Cause::Server | Cause::Refused => return None,
    })
}

/// The provider's message on one line, cut to `REASON_CHARS`.
fn one_line(said: &str) -> Option<String> {
    let line = words(&untrusted::clean(said));
    let cut: String = line.chars().take(REASON_CHARS).collect();
    match (cut.is_empty(), cut.len() < line.len()) {
        (true, _) => None,
        (false, true) => Some(format!("{}…", cut.trim_end())),
        (false, false) => Some(cut),
    }
}

fn words(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether `line` holds a piece of the text in the request's messages or
/// system prompt.
fn repeats(line: &str, sent: &str) -> bool {
    let sent: Value = serde_json::from_str(sent).unwrap_or_default();
    let mut texts = Vec::new();
    collect(&sent["system"], &mut texts);
    collect(&sent["messages"], &mut texts);
    let chars: Vec<char> = line.chars().collect();
    let pieces: Vec<String> = chars
        .windows(QUOTE_CHARS)
        .map(|piece| piece.iter().collect())
        .collect();
    texts
        .iter()
        .any(|text| pieces.iter().any(|piece| text.contains(piece)))
}

fn collect(value: &Value, texts: &mut Vec<String>) {
    match value {
        Value::String(text) => texts.push(words(&untrusted::clean(text))),
        Value::Array(items) => items.iter().for_each(|item| collect(item, texts)),
        Value::Object(fields) => fields.values().for_each(|field| collect(field, texts)),
        _ => {}
    }
}

/// An id or a kind as the log takes it.
fn plain(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(60)
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const CLAUDE: Endpoint = Endpoint {
        name: "Claude",
        model: "claude-opus-5-6",
        anthropic: true,
    };

    #[test]
    fn a_provider_error_gives_a_short_reason_without_long_quotes_of_the_request() {
        let sent = json!({ "model": "m", "messages": [
            { "role": "user", "content": [{ "type": "text", "text": "Dinner with Priya at the\nharbour on Friday night" }] },
        ] })
        .to_string();
        let anthropic = |kind: &str, message: &str| {
            json!({ "type": "error", "error": { "type": kind, "message": message } }).to_string()
        };
        let long = "word ".repeat(100);
        for (status, body, message) in [
            (
                400,
                anthropic(
                    "invalid_request_error",
                    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
                ),
                "Claude returned an error (400): the account's credit balance is too low.",
            ),
            (
                400,
                anthropic(
                    "invalid_request_error",
                    "prompt is too long: 205000 tokens > 200000 maximum",
                ),
                "Claude returned an error (400): the request is too long for this model.",
            ),
            (
                400,
                json!({ "error": { "message": "Too many tokens", "type": "invalid_request_error", "code": "context_length_exceeded" } }).to_string(),
                "Claude returned an error (400): the request is too long for this model.",
            ),
            (
                500,
                json!({ "error": { "message": "This model's maximum context length is 4096 tokens" } }).to_string(),
                "Claude returned an error (500): the request is too long for this model.",
            ),
            (
                400,
                anthropic(
                    "invalid_request_error",
                    "messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation.",
                ),
                "Claude returned an error (400): it refused the model's earlier steps. Try again.",
            ),
            (
                400,
                anthropic(
                    "invalid_request_error",
                    "tools.3.name:\n  String should\u{202E} match pattern",
                ),
                "Claude returned an error (400): tools.3.name: String should match pattern.",
            ),
            (
                400,
                json!({ "error": "model is loading" }).to_string(),
                "Claude returned an error (400): model is loading.",
            ),
            (
                400,
                anthropic(
                    "invalid_request_error",
                    "Bad input: \"Dinner with Priya at the harbour on Friday\"",
                ),
                "Claude returned an error (400).",
            ),
            (
                502,
                "<html>Bad gateway</html>".into(),
                "Claude returned an error (502).",
            ),
        ] {
            let error = read(&CLAUDE, status, &body, Some(&sent), None);
            assert_eq!(error.message, message);
            assert_eq!(
                error.cause == Cause::Thinking,
                body.contains("signature"),
                "{message}"
            );
        }
        let cut = read(&CLAUDE, 400, &anthropic("x", &long), Some(&sent), None).message;
        assert!(cut.chars().count() < 240 && cut.ends_with("word…"), "{cut}");
    }

    #[test]
    fn a_run_on_a_device_gets_only_reasons_in_our_own_words() {
        for (said, message) in [
            (
                "Invalid value: 'Priya biopsy'",
                "Claude returned an error (400).",
            ),
            (
                "prompt is too long: 'Priya biopsy'",
                "Claude returned an error (400): the request is too long for this model.",
            ),
        ] {
            let body = json!({ "error": { "message": said } }).to_string();
            assert_eq!(read(&CLAUDE, 400, &body, None, None).message, message);
        }
    }

    #[test]
    fn an_empty_balance_is_told_apart_from_a_rate_limit_with_the_same_status() {
        let openai = |kind: &str, code: &str| {
            json!({ "error": { "message": "You exceeded your current quota.", "type": kind, "code": code } })
                .to_string()
        };
        for (body, cause, message, passing) in [
            (
                openai("insufficient_quota", "insufficient_quota"),
                Cause::Balance,
                "Claude returned an error (429): the account's credit balance is too low.",
                false,
            ),
            (
                openai("requests", "rate_limit_exceeded"),
                Cause::RateLimit,
                "Claude is rate limiting requests. Try again in a minute.",
                true,
            ),
        ] {
            let error = read(&CLAUDE, 429, &body, None, None);
            assert_eq!((error.cause, error.message.as_str()), (cause, message));
            assert_eq!(error.cause.passing(), passing);
        }
    }

    #[test]
    fn the_log_gets_the_kind_and_the_request_id_as_plain_words() {
        let body = json!({ "error": { "type": "invalid_request_error\nfake line", "message": "No" }, "request_id": "req_1" }).to_string();
        let error = read(&CLAUDE, 400, &body, None, Some("req_header"));
        assert_eq!(error.kind, "invalid_request_errorfakeline");
        assert_eq!(error.request_id, "req_1");
        let error = read(&CLAUDE, 400, "{}", None, Some("req_header"));
        assert_eq!(error.request_id, "req_header");
    }
}
