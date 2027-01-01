//! Streamed provider answers. Each accumulator rebuilds the value the
//! non-streamed request returns, so the turn parsers stay the same, and
//! reports the turn's text so far as it grows.

use std::collections::BTreeMap;
use std::io::{self, BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use crate::outbound;

/// An answer from a user's endpoint: the whole body, or a reader for the
/// events of a successful streamed answer.
pub(super) enum Reply {
    Whole {
        status: u16,
        text: String,
        request_id: Option<String>,
        /// How long an error answer asks to wait.
        wait: Option<Duration>,
    },
    Events(u16, ureq::BodyReader<'static>),
}

impl Reply {
    pub(super) fn status(&self) -> u16 {
        match self {
            Self::Whole { status, .. } | Self::Events(status, _) => *status,
        }
    }

    pub(super) fn wait(&self) -> Option<Duration> {
        match self {
            Self::Whole { wait, .. } => *wait,
            Self::Events(..) => None,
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
    let request_id = ["request-id", "x-request-id"]
        .iter()
        .find_map(|name| response.headers().get(*name)?.to_str().ok())
        .map(str::to_string);
    let wait = (status >= 400)
        .then(|| outbound::asked_wait(response.headers()))
        .flatten();
    let mut body = response.into_body();
    if (200..300).contains(&status) && body.mime_type() == Some("text/event-stream") {
        let reader = body.into_with_config().limit(STREAM_LIMIT).reader();
        return Some(Reply::Events(status, reader));
    }
    let text = body.read_to_string().ok()?;
    Some(Reply::Whole {
        status,
        text,
        request_id,
        wait,
    })
}

/// How long a stream may wait for its first bytes, which can follow a long
/// think, and then between pieces.
pub(super) const FIRST_PIECE: Duration = Duration::from_secs(180);
const IDLE: Duration = Duration::from_secs(60);
/// How often a waiting read looks at `stop`.
const STOP_POLL: Duration = Duration::from_millis(500);

pub(super) const STOPPED: &str = "The run was stopped.";

/// Reads the answer with `accumulator`, passing each new piece of reply
/// text to `on_text`. Gives up with `STOPPED` once `stop` is set.
pub(super) fn read<A: Accumulator>(
    reply: Reply,
    mut accumulator: A,
    name: &str,
    on_text: &mut dyn FnMut(&str),
    stop: &AtomicBool,
) -> Result<Value, String> {
    match reply {
        Reply::Whole { text, .. } => serde_json::from_str(&text)
            .map_err(|_| format!("{name} sent an answer that is not JSON.")),
        Reply::Events(_, reader) => {
            let read = events(
                Watched::new(reader, FIRST_PIECE, IDLE, stop),
                |data| {
                    let done = accumulator.feed(data)?;
                    let piece = accumulator.take_text();
                    if !piece.is_empty() {
                        on_text(&piece);
                    }
                    Ok(done)
                },
                || format!("The connection to {name} closed before the answer finished."),
            );
            if stop.load(Ordering::Relaxed) {
                return Err(STOPPED.into());
            }
            read?;
            accumulator.finish()
        }
    }
}

/// A reader that reads `inner` on its own thread, so that each wait has a
/// bound: `first` for the first bytes, then `idle` between pieces, and
/// none at all once `stop` is set. A thread given up on ends at its
/// transport's own read timeout or its next piece.
struct Watched<'a> {
    pieces: mpsc::Receiver<io::Result<Vec<u8>>>,
    piece: Vec<u8>,
    at: usize,
    wait: Duration,
    idle: Duration,
    stop: &'a AtomicBool,
}

impl<'a> Watched<'a> {
    fn new(
        mut inner: impl Read + Send + 'static,
        first: Duration,
        idle: Duration,
        stop: &'a AtomicBool,
    ) -> Self {
        let (sender, pieces) = mpsc::sync_channel(8);
        std::thread::spawn(move || {
            let mut buffer = vec![0; 16 * 1024];
            loop {
                let piece = inner.read(&mut buffer).map(|n| buffer[..n].to_vec());
                let last = !matches!(&piece, Ok(p) if !p.is_empty());
                if sender.send(piece).is_err() || last {
                    return;
                }
            }
        });
        Self {
            pieces,
            piece: Vec::new(),
            at: 0,
            wait: first,
            idle,
            stop,
        }
    }
}

impl Read for Watched<'_> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.at == self.piece.len() {
            let deadline = Instant::now() + self.wait;
            loop {
                if self.stop.load(Ordering::Relaxed) {
                    return Err(io::Error::other(STOPPED));
                }
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    return Err(io::ErrorKind::TimedOut.into());
                }
                match self.pieces.recv_timeout(left.min(STOP_POLL)) {
                    Ok(Ok(piece)) if piece.is_empty() => return Ok(0),
                    Ok(Ok(piece)) => {
                        self.piece = piece;
                        self.at = 0;
                        self.wait = self.idle;
                        break;
                    }
                    Ok(Err(error)) => return Err(error),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(0),
                }
            }
        }
        let n = out.len().min(self.piece.len() - self.at);
        out[..n].copy_from_slice(&self.piece[self.at..self.at + n]);
        self.at += n;
        Ok(n)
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
                    "overloaded_error" => format!("{} is overloaded.", self.name),
                    "rate_limit_error" => format!("{} is rate limiting requests.", self.name),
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
    /// The token counts an endpoint sends in a chunk of its own, after the
    /// last choice, when asked for with `stream_options`.
    usage: Value,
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
            usage: Value::Null,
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
        if let Some(usage) = chunk.get("usage").filter(|u| u.is_object()) {
            self.usage = usage.clone();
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
        let mut answer = json!({
            "choices": [{ "index": 0, "message": message, "finish_reason": self.finish_reason }],
        });
        // Only a provider asked for it (`stream_options.include_usage`) sends it.
        if !self.usage.is_null() {
            answer["usage"] = self.usage;
        }
        Ok(answer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sends `first`, then blocks until the test ends.
    struct Stalls(Option<&'static [u8]>, mpsc::Receiver<()>);

    impl Read for Stalls {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if let Some(first) = self.0.take() {
                out[..first.len()].copy_from_slice(first);
                return Ok(first.len());
            }
            let _ = self.1.recv();
            Ok(0)
        }
    }

    #[test]
    fn a_stalled_stream_stops_at_the_idle_bound_or_when_stopped() {
        let ms = Duration::from_millis;
        let cases = [
            // (first piece, first wait, stopped, error kind)
            (None, ms(100), false, io::ErrorKind::TimedOut),
            (
                Some(&b"data: 1\n\n"[..]),
                ms(10_000),
                false,
                io::ErrorKind::TimedOut,
            ),
            (None, ms(10_000), true, io::ErrorKind::Other),
        ];
        for (first, wait, stopped, kind) in cases {
            let (_hold, blocked) = mpsc::channel();
            let stop = AtomicBool::new(stopped);
            let started = Instant::now();
            let mut reader = Watched::new(Stalls(first, blocked), wait, ms(100), &stop);
            let mut got = Vec::new();
            let error = reader.read_to_end(&mut got).unwrap_err();
            assert_eq!(error.kind(), kind, "{first:?} {stopped}");
            assert_eq!(got, first.unwrap_or_default());
            assert!(started.elapsed() < ms(5_000), "{first:?} {stopped}");
        }
    }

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
                "Claude is overloaded.",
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
data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":5}}\n\n\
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
            }], "usage": { "prompt_tokens": 12, "completion_tokens": 5 } })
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
