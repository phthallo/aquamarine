//! Streamed provider answers. Each accumulator rebuilds the value the
//! non-streamed request returns, so the turn parsers stay the same, and
//! reports the turn's text so far as it grows.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read};

use serde_json::{Map, Value, json};

/// An answer from a user's endpoint: the whole body, or a reader for the
/// events of a successful streamed answer.
pub(super) enum Reply {
    Whole(u16, String),
    Events(u16, ureq::BodyReader<'static>),
}

impl Reply {
    pub(super) fn status(&self) -> u16 {
        match self {
            Self::Whole(status, _) | Self::Events(status, _) => *status,
        }
    }
}

/// The most a streamed answer may send, as `read_to_string` allows for a
/// whole one.
const STREAM_LIMIT: u64 = 10 * 1024 * 1024;

/// Like `super::answer`, except that a 2xx event stream is left unread.
/// An endpoint that ignores `stream` answers JSON, which reads as before.
pub(super) fn reply(
    result: Result<ureq::http::Response<ureq::Body>, ureq::Error>,
) -> Option<Reply> {
    let response = result.ok()?;
    let status = response.status().as_u16();
    let mut body = response.into_body();
    if (200..300).contains(&status) && body.mime_type() == Some("text/event-stream") {
        let reader = body.into_with_config().limit(STREAM_LIMIT).reader();
        return Some(Reply::Events(status, reader));
    }
    let text = body.read_to_string().ok()?;
    Some(Reply::Whole(status, text))
}

/// Reads the answer with `accumulator`, passing each new piece of reply
/// text to `on_text`.
pub(super) fn read<A: Accumulator>(
    reply: Reply,
    mut accumulator: A,
    name: &str,
    on_text: &mut dyn FnMut(&str),
) -> Result<Value, String> {
    match reply {
        Reply::Whole(_, text) => serde_json::from_str(&text)
            .map_err(|_| format!("{name} sent an answer that is not JSON.")),
        Reply::Events(_, reader) => {
            events(
                reader,
                |data| {
                    let done = accumulator.feed(data)?;
                    let piece = accumulator.take_text();
                    if !piece.is_empty() {
                        on_text(&piece);
                    }
                    Ok(done)
                },
                || format!("The connection to {name} closed before the answer finished."),
            )?;
            accumulator.finish()
        }
    }
}

/// Rebuilds a non-streamed answer from stream events.
pub(super) trait Accumulator {
    /// Takes the data of one event. Answers `Ok(true)` once the answer is
    /// complete.
    fn feed(&mut self, data: &str) -> Result<bool, String>;
    /// The reply text added since the last call.
    fn take_text(&mut self) -> String;
    /// The answer as the non-streamed request returns it.
    fn finish(self) -> Result<Value, String>;
}

/// Reads server-sent events from `reader` and calls `on_data` with the data
/// of each event. Stops early when `on_data` answers `Ok(true)`.
pub(super) fn events(
    reader: impl Read,
    mut on_data: impl FnMut(&str) -> Result<bool, String>,
    lost: impl Fn() -> String,
) -> Result<(), String> {
    let mut data = String::new();
    for line in BufReader::new(reader).lines() {
        let line = line.map_err(|_| lost())?;
        let line = line.strip_suffix('\r').unwrap_or(&line);
        if line.is_empty() {
            if !data.is_empty() && on_data(&data)? {
                return Ok(());
            }
            data.clear();
        } else if let Some(value) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(value.strip_prefix(' ').unwrap_or(value));
        }
    }
    if !data.is_empty() {
        on_data(&data)?;
    }
    Ok(())
}

/// A Messages API answer built from its stream events.
pub(super) struct Anthropic {
    name: String,
    message: Option<Map<String, Value>>,
    blocks: BTreeMap<u64, Map<String, Value>>,
    inputs: BTreeMap<u64, String>,
    stopped: bool,
    fresh: String,
    last_text: Option<u64>,
}

impl Anthropic {
    pub(super) fn new(name: &str) -> Self {
        Self {
            name: name.into(),
            message: None,
            blocks: BTreeMap::new(),
            inputs: BTreeMap::new(),
            stopped: false,
            fresh: String::new(),
            last_text: None,
        }
    }
}

impl Accumulator for Anthropic {
    /// A new text block after an earlier one starts with a line break, as
    /// the turn parser joins them.
    fn take_text(&mut self) -> String {
        std::mem::take(&mut self.fresh)
    }

    fn feed(&mut self, data: &str) -> Result<bool, String> {
        let event: Value = serde_json::from_str(data)
            .map_err(|_| format!("{} sent an answer that is not JSON.", self.name))?;
        let index = event.get("index").and_then(Value::as_u64).unwrap_or(0);
        match event.get("type").and_then(Value::as_str) {
            Some("message_start") => {
                self.message = event.get("message").and_then(Value::as_object).cloned();
            }
            Some("content_block_start") => {
                let block = event
                    .get("content_block")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                self.blocks.insert(index, block);
            }
            Some("content_block_delta") => {
                let block = self.blocks.entry(index).or_default();
                let is_text = block.get("type").and_then(Value::as_str) == Some("text");
                let delta = event.get("delta").and_then(Value::as_object);
                for (key, value) in delta.into_iter().flatten() {
                    match (key.as_str(), value) {
                        ("type", _) => {}
                        ("partial_json", Value::String(part)) => {
                            self.inputs.entry(index).or_default().push_str(part);
                        }
                        ("citation", citation) => {
                            let list = block.entry("citations").or_insert_with(|| json!([]));
                            if let Value::Array(list) = list {
                                list.push(citation.clone());
                            } else {
                                *list = json!([citation]);
                            }
                        }
                        ("text", Value::String(part)) if is_text => {
                            if self.last_text.is_some_and(|i| i != index) {
                                self.fresh.push('\n');
                            }
                            self.last_text = Some(index);
                            self.fresh.push_str(part);
                            match block.get_mut("text") {
                                Some(Value::String(text)) => text.push_str(part),
                                _ => {
                                    block.insert("text".into(), value.clone());
                                }
                            }
                        }
                        (_, Value::String(part)) => match block.get_mut(key) {
                            Some(Value::String(text)) => text.push_str(part),
                            _ => {
                                block.insert(key.clone(), value.clone());
                            }
                        },
                        _ => {
                            block.insert(key.clone(), value.clone());
                        }
                    }
                }
            }
            Some("content_block_stop") => {
                if let Some(json) = self.inputs.remove(&index) {
                    let input = if json.trim().is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str(&json).map_err(|_| {
                            format!("{} sent a tool call that was cut off.", self.name)
                        })?
                    };
                    self.blocks
                        .entry(index)
                        .or_default()
                        .insert("input".into(), input);
                }
            }
            Some("message_delta") => {
                let message = self.message.get_or_insert_with(Map::new);
                for (key, value) in event
                    .get("delta")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                {
                    message.insert(key.clone(), value.clone());
                }
                if let Some(Value::Object(usage)) = event.get("usage") {
                    let total = message.entry("usage").or_insert_with(|| json!({}));
                    if let Value::Object(total) = total {
                        total.extend(usage.clone());
                    }
                }
            }
            Some("message_stop") => {
                self.stopped = true;
                return Ok(true);
            }
            Some("error") => {
                let kind = event
                    .pointer("/error/type")
                    .and_then(Value::as_str)
                    .unwrap_or("error");
                return Err(match kind {
                    "overloaded_error" => {
                        format!("{} is overloaded. Try again in a minute.", self.name)
                    }
                    "rate_limit_error" => format!(
                        "{} is rate limiting requests. Try again in a minute.",
                        self.name
                    ),
                    kind => format!("{} returned an error ({kind}).", self.name),
                });
            }
            _ => {}
        }
        Ok(false)
    }

    fn finish(self) -> Result<Value, String> {
        let (Some(mut message), true) = (self.message, self.stopped) else {
            return Err(format!(
                "The connection to {} closed before the answer finished.",
                self.name
            ));
        };
        let content = self.blocks.into_values().map(Value::Object).collect();
        message.insert("content".into(), Value::Array(content));
        Ok(Value::Object(message))
    }
}

/// A chat completions answer built from its stream chunks.
pub(super) struct OpenAi {
    name: String,
    content: String,
    calls: BTreeMap<u64, Map<String, Value>>,
    finish_reason: Value,
    done: bool,
    fresh: String,
}

impl OpenAi {
    pub(super) fn new(name: &str) -> Self {
        Self {
            name: name.into(),
            content: String::new(),
            calls: BTreeMap::new(),
            finish_reason: Value::Null,
            done: false,
            fresh: String::new(),
        }
    }
}

impl Accumulator for OpenAi {
    fn take_text(&mut self) -> String {
        std::mem::take(&mut self.fresh)
    }

    /// Ends at `[DONE]`.
    fn feed(&mut self, data: &str) -> Result<bool, String> {
        if data.trim() == "[DONE]" {
            self.done = true;
            return Ok(true);
        }
        let chunk: Value = serde_json::from_str(data)
            .map_err(|_| format!("{} sent an answer that is not JSON.", self.name))?;
        if chunk.get("error").is_some_and(|e| !e.is_null()) {
            return Err(format!("{} returned an error while answering.", self.name));
        }
        let Some(choice) = chunk.pointer("/choices/0") else {
            return Ok(false);
        };
        if let Some(reason) = choice.get("finish_reason").filter(|r| !r.is_null()) {
            self.finish_reason = reason.clone();
            self.done = true;
        }
        let Some(delta) = choice.get("delta") else {
            return Ok(false);
        };
        if let Some(text) = delta.get("content").and_then(Value::as_str) {
            self.content.push_str(text);
            self.fresh.push_str(text);
        }
        for (position, part) in delta
            .get("tool_calls")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
        {
            let index = part
                .get("index")
                .and_then(Value::as_u64)
                .unwrap_or(position as u64);
            let call = self.calls.entry(index).or_insert_with(|| {
                let mut call = Map::new();
                call.insert("type".into(), json!("function"));
                call.insert("function".into(), json!({ "name": "", "arguments": "" }));
                call
            });
            if let Some(id) = part.get("id").filter(|id| !id.is_null()) {
                call.insert("id".into(), id.clone());
            }
            if let Some(Value::Object(function)) = call.get_mut("function") {
                for key in ["name", "arguments"] {
                    if let Some(part) = part
                        .pointer(&format!("/function/{key}"))
                        .and_then(Value::as_str)
                        && let Some(Value::String(text)) = function.get_mut(key)
                    {
                        text.push_str(part);
                    }
                }
            }
        }
        Ok(false)
    }

    fn finish(self) -> Result<Value, String> {
        if !self.done {
            return Err(format!(
                "The connection to {} closed before the answer finished.",
                self.name
            ));
        }
        let mut message = Map::new();
        message.insert("role".into(), json!("assistant"));
        let calls: Vec<Value> = self.calls.into_values().map(Value::Object).collect();
        message.insert(
            "content".into(),
            if self.content.is_empty() && !calls.is_empty() {
                Value::Null
            } else {
                Value::String(self.content)
            },
        );
        if !calls.is_empty() {
            message.insert("tool_calls".into(), Value::Array(calls));
        }
        Ok(json!({
            "choices": [{ "index": 0, "message": message, "finish_reason": self.finish_reason }],
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `body` through the event reader into `accumulator`, as `read`
    /// does, and answers the rebuilt value and the text pieces joined.
    fn rebuild(body: &str, mut accumulator: impl Accumulator) -> (Result<Value, String>, String) {
        let mut said = String::new();
        let read = events(
            body.as_bytes(),
            |data| {
                let done = accumulator.feed(data)?;
                said.push_str(&accumulator.take_text());
                Ok(done)
            },
            || "lost".into(),
        );
        (read.and_then(|()| accumulator.finish()), said)
    }

    const ANTHROPIC_TURN: &str = "event: message_start\r\n\
data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[],\"stop_reason\":null,\"usage\":{\"input_tokens\":9}}}\r\n\r\n\
: keep-alive\n\n\
event: content_block_start\n\
data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n\
event: content_block_delta\n\
data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig\"}}\n\n\
event: content_block_stop\n\
data: {\"type\":\"content_block_stop\",\"index\":0}\n\n\
data: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n\
data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hi\"}}\n\n\
event: ping\n\
data: {\"type\":\"ping\"}\n\n\
data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\" there\"}}\n\n\
data: {\"type\":\"content_block_stop\",\"index\":1}\n\n\
data: {\"type\":\"content_block_start\",\"index\":2,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"search\",\"input\":{}}}\n\n\
data: {\"type\":\"content_block_delta\",\"index\":2,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"q\\\": \\\"mi\"}}\n\n\
data: {\"type\":\"content_block_delta\",\"index\":2,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"lk\\\"}\"}}\n\n\
data: {\"type\":\"content_block_stop\",\"index\":2}\n\n\
data: {\"type\":\"content_block_start\",\"index\":3,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n\
data: {\"type\":\"content_block_delta\",\"index\":3,\"delta\":{\"type\":\"text_delta\",\"text\":\"Done.\"}}\n\n\
data: {\"type\":\"content_block_stop\",\"index\":3}\n\n\
data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\",\"stop_sequence\":null},\"usage\":{\"output_tokens\":20}}\n\n\
data: {\"type\":\"message_stop\"}\n\n";

    #[test]
    fn an_anthropic_stream_rebuilds_the_message() {
        let (message, said) = rebuild(ANTHROPIC_TURN, Anthropic::new("Claude"));
        assert_eq!(
            message.unwrap(),
            json!({
                "id": "msg_1", "type": "message", "role": "assistant",
                "stop_reason": "tool_use", "stop_sequence": null,
                "usage": { "input_tokens": 9, "output_tokens": 20 },
                "content": [
                    { "type": "thinking", "thinking": "", "signature": "sig" },
                    { "type": "text", "text": "Hi there" },
                    { "type": "tool_use", "id": "toolu_1", "name": "search", "input": { "q": "milk" } },
                    { "type": "text", "text": "Done." },
                ],
            })
        );
        assert_eq!(said, "Hi there\nDone.");
    }

    #[test]
    fn a_broken_anthropic_stream_fails() {
        let start = "data: {\"type\":\"message_start\",\"message\":{\"content\":[]}}\n\n";
        let cases = [
            (
                start.to_string(),
                "The connection to Claude closed before the answer finished.",
            ),
            (
                format!(
                    "{start}event: error\ndata: {{\"type\":\"error\",\"error\":{{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}}}\n\n"
                ),
                "Claude is overloaded. Try again in a minute.",
            ),
            (
                format!(
                    "{start}data: {{\"type\":\"content_block_start\",\"index\":0,\"content_block\":{{\"type\":\"tool_use\",\"id\":\"t\",\"name\":\"n\",\"input\":{{}}}}}}\n\n\
data: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":\"{{\\\"q\\\": \\\"mi\"}}}}\n\n\
data: {{\"type\":\"content_block_stop\",\"index\":0}}\n\n"
                ),
                "Claude sent a tool call that was cut off.",
            ),
        ];
        for (body, error) in cases {
            assert_eq!(
                rebuild(&body, Anthropic::new("Claude")).0,
                Err(error.into()),
                "{body}"
            );
        }
    }

    #[test]
    fn an_openai_stream_rebuilds_the_answer() {
        let body = "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Look\"}}]}\n\n\
data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ing\"}}]}\n\n\
data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"search\",\"arguments\":\"{\\\"q\\\":\"}}]}}]}\n\n\
data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"milk\\\"}\"}}]}}]}\n\n\
data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n\
data: [DONE]\n\n";
        let (answer, said) = rebuild(body, OpenAi::new("Local"));
        assert_eq!(
            answer.unwrap(),
            json!({ "choices": [{
                "index": 0,
                "finish_reason": "tool_calls",
                "message": {
                    "role": "assistant",
                    "content": "Looking",
                    "tool_calls": [{
                        "id": "call_1", "type": "function",
                        "function": { "name": "search", "arguments": "{\"q\":\"milk\"}" },
                    }],
                },
            }] })
        );
        assert_eq!(said, "Looking");
    }

    #[test]
    fn a_cut_openai_stream_fails() {
        let body = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Look\"}}]}\n\n";
        assert_eq!(
            rebuild(body, OpenAi::new("Local")).0,
            Err("The connection to Local closed before the answer finished.".into())
        );
    }
}
