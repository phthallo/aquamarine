//! The MCP client `Ai::RemoteSession` drives: the mcp gem's `MCP::Client`
//! over its streamable HTTP transport, connecting in `:auto` mode and then
//! listing tools. Server-to-client requests, SSE reconnection and the
//! `Mcp-Name` and parameter headers are not ported: listing tools does not
//! use them.
use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::Duration;

use serde_json::{Map, Value, json};

use super::oauth;
use crate::params;

pub(super) const TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const OPEN_TIMEOUT: Duration = Duration::from_secs(10);

const MODERN_VERSION: &str = "2026-07-28";
const HANDSHAKE_VERSION: &str = "2025-11-25";
const HANDSHAKE_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_MESSAGE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PAGES: usize = 1000;
/// The JSON-RPC errors that prove that the server ran nothing: it could not
/// parse the request or took it for invalid, or the method or its params.
const NOT_RUN: &[i64] = &[-32700, -32600, -32601, -32602];
const ACCEPT: &str = "application/json, text/event-stream";

/// The gem's default `clientInfo`, which Rails sends.
fn client_info() -> Value {
    json!({ "name": "mcp-ruby-client", "version": "1.9.0" })
}

/// Why a request failed.
pub(super) enum Failure {
    /// The server refused the bearer token and no refreshed one was
    /// accepted: the sign-in the gem then starts stays pending, since
    /// nobody is at a browser (`NeedsSignIn`).
    SignIn,
    /// `OutboundUrl::Refused` while signing in, whose message is shown as
    /// it is.
    Refused(String),
    /// A 401 or 403 that no new token was asked for or helped with.
    Denied,
    /// The gem's error message.
    Message(String),
    /// The gem's error message for a request that went out and got no answer
    /// that says what became of it: the server may have carried it out.
    NoAnswer(String),
}

fn message(text: impl Into<String>) -> Failure {
    Failure::Message(text.into())
}

fn no_answer(text: impl Into<String>) -> Failure {
    Failure::NoAnswer(text.into())
}

impl From<oauth::Error> for Failure {
    fn from(error: oauth::Error) -> Self {
        match error {
            oauth::Error::Other(message) => Failure::Refused(message),
            _ => Failure::SignIn,
        }
    }
}

/// Ruby's `inspect` for a JSON value read from an answer.
fn inspect(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => "nil".into(),
        Some(Value::String(s)) => format!("{s:?}"),
        Some(other) => other.to_string(),
    }
}

/// `"#{error["message"]}"`.
fn error_text(error: &Value) -> String {
    error.get("message").map(params::to_s).unwrap_or_default()
}

pub(super) struct Client<'a> {
    agent: ureq::Agent,
    url: &'a str,
    headers: &'a [(String, String)],
    oauth: Option<&'a mut oauth::Provider>,
    session_id: Option<String>,
    protocol_version: Option<String>,
    modern: bool,
}

impl<'a> Client<'a> {
    /// `connect` in `:auto` mode: `server/discover` first, and the
    /// `initialize` handshake when the server does not speak the modern
    /// protocol or the discovery fails with a request error.
    pub(super) fn connect(
        agent: ureq::Agent,
        url: &'a str,
        headers: &'a [(String, String)],
        oauth: Option<&'a mut oauth::Provider>,
    ) -> Result<Self, Failure> {
        let mut client = Self {
            agent,
            url,
            headers,
            oauth,
            session_id: None,
            protocol_version: None,
            modern: false,
        };
        match client.discover() {
            Ok(true) => return Ok(client),
            Ok(false) | Err(Failure::Message(_) | Failure::Denied | Failure::NoAnswer(_)) => {
                client.modern = false;
                client.protocol_version = None;
            }
            Err(failure) => return Err(failure),
        }
        client.initialize()?;
        Ok(client)
    }

    /// Whether the server takes the modern protocol version.
    fn discover(&mut self) -> Result<bool, Failure> {
        self.modern = true;
        self.protocol_version = Some(MODERN_VERSION.into());
        let response = self.send("server/discover", None, true)?;
        let Some(result) = response
            .as_ref()
            .filter(|r| r.get("error").is_none())
            .and_then(|r| r.get("result"))
            .filter(|r| r.is_object())
        else {
            return Ok(false);
        };
        Ok(result
            .get("supportedVersions")
            .and_then(Value::as_array)
            .is_some_and(|versions| versions.iter().any(|v| v == MODERN_VERSION)))
    }

    fn initialize(&mut self) -> Result<(), Failure> {
        let params = json!({
            "protocolVersion": HANDSHAKE_VERSION,
            "capabilities": {},
            "clientInfo": client_info(),
        });
        let response = self
            .send("initialize", Some(params), true)?
            .unwrap_or(Value::Null);
        if let Some(error) = response.get("error") {
            return Err(message(format!(
                "Server initialization failed: {}",
                error_text(error)
            )));
        }
        let result = response
            .get("result")
            .filter(|r| r.is_object())
            .ok_or_else(|| message("Server initialization failed: missing result in response"))?;
        let version = result.get("protocolVersion");
        if !version
            .and_then(Value::as_str)
            .is_some_and(|v| HANDSHAKE_VERSIONS.contains(&v))
        {
            return Err(message(format!(
                "Server initialization failed: unsupported protocol version {}",
                inspect(version)
            )));
        }
        self.send("notifications/initialized", None, false)?;
        Ok(())
    }

    /// `MCP::Client#tools`: every page of `tools/list`, each tool an object.
    pub(super) fn tools(&mut self) -> Result<Vec<Value>, Failure> {
        let mut tools = Vec::new();
        let mut seen = HashSet::new();
        let mut cursor: Option<Value> = None;
        let mut pages = 0;
        loop {
            let params = cursor.as_ref().map(|c| json!({ "cursor": c }));
            let response = self.request("tools/list", params)?;
            let result = response.get("result").unwrap_or(&Value::Null);
            if let Some(list) = result.get("tools").and_then(Value::as_array) {
                tools.extend(list.iter().filter(|t| t.is_object()).cloned());
            }
            pages += 1;
            let Some(next) = result.get("nextCursor").filter(|c| !c.is_null()) else {
                break;
            };
            if seen.contains(&next.to_string()) {
                break;
            }
            if pages >= MAX_PAGES {
                return Err(message(format!(
                    "Server returned more than {MAX_PAGES} pages; pass a larger `max_pages:` to \
                     `MCP::Client.new` if this is expected."
                )));
            }
            seen.insert(next.to_string());
            cursor = Some(next.clone());
        }
        Ok(tools)
    }

    /// `MCP::Client#call_tool`: the whole JSON-RPC answer.
    pub(super) fn call_tool(&mut self, name: &str, arguments: &Value) -> Result<Value, Failure> {
        self.request(
            "tools/call",
            Some(json!({ "name": name, "arguments": arguments })),
        )
    }

    /// `MCP::Client#request`: a JSON-RPC error in the answer is a
    /// `ServerError` with the server's message.
    fn request(&mut self, method: &str, params: Option<Value>) -> Result<Value, Failure> {
        let response = self.send(method, params, true)?.unwrap_or(Value::Null);
        if let Some(error) = response.get("error") {
            let text = match error.get("message") {
                None | Some(Value::Null) => "MCP::Client::ServerError".into(),
                Some(text) => params::to_s(text),
            };
            let code = error.get("code").and_then(Value::as_i64);
            return Err(match code.is_some_and(|code| NOT_RUN.contains(&code)) {
                true => message(text),
                false => no_answer(text),
            });
        }
        Ok(response)
    }

    /// Runs `work`, which sends requests. A panic in it may come after one
    /// went out.
    pub(super) fn run<T>(
        &mut self,
        work: impl FnOnce(&mut Self) -> Result<T, Failure>,
    ) -> Result<T, Failure> {
        catch_unwind(AssertUnwindSafe(|| work(self)))
            .unwrap_or_else(|_| Err(no_answer("Internal error handling the request")))
    }

    /// `MCP::Client::HTTP#send_request`: one POST, answered by a JSON body,
    /// the first response in an event stream, or nothing.
    fn send(
        &mut self,
        method: &str,
        params: Option<Value>,
        with_id: bool,
    ) -> Result<Option<Value>, Failure> {
        let internal = || no_answer(format!("Internal error handling {method} request"));
        let mut body = Map::new();
        body.insert("jsonrpc".into(), json!("2.0"));
        if with_id {
            body.insert("id".into(), json!(uuid::Uuid::new_v4().to_string()));
        }
        body.insert("method".into(), json!(method));
        let params = if self.modern && with_id {
            let mut params = params.unwrap_or_else(|| json!({}));
            if let Some(map) = params.as_object_mut() {
                let meta = map.entry("_meta").or_insert_with(|| json!({}));
                if let Some(meta) = meta.as_object_mut() {
                    meta.insert(
                        "io.modelcontextprotocol/protocolVersion".into(),
                        json!(MODERN_VERSION),
                    );
                    meta.insert("io.modelcontextprotocol/clientInfo".into(), client_info());
                    meta.insert(
                        "io.modelcontextprotocol/clientCapabilities".into(),
                        json!({}),
                    );
                }
            }
            Some(params)
        } else {
            params
        };
        if let Some(params) = params {
            body.insert("params".into(), params);
        }

        let body = Value::Object(body).to_string();
        // Each OAuth retry runs at most once per request, so a server that
        // keeps refusing ends in its error rather than a loop.
        let mut oauth_retried = false;
        let mut step_up_retried = false;
        let mut response = loop {
            let mut request = self
                .agent
                .post(self.url)
                .header("Content-Type", "application/json")
                .header("Accept", ACCEPT);
            for (name, value) in self.headers {
                request = request.header(name, value);
            }
            if let Some(id) = &self.session_id {
                request = request.header("Mcp-Session-Id", id);
            }
            if let Some(version) = &self.protocol_version {
                request = request.header("MCP-Protocol-Version", version);
            }
            if let Some(token) = self.oauth.as_ref().and_then(|o| o.access_token()) {
                request = request.header("Authorization", &format!("Bearer {token}"));
            }
            request = request.header("Mcp-Method", method);
            let response = request.send(body.as_str()).map_err(|_| internal())?;
            let status = response.status().as_u16();
            let challenge = || {
                response
                    .headers()
                    .get("www-authenticate")
                    .map(|h| oauth::parse_www_authenticate(&String::from_utf8_lossy(h.as_bytes())))
                    .unwrap_or_default()
            };
            match (status, self.oauth.as_deref_mut()) {
                (401, Some(provider)) if !oauth_retried => {
                    oauth_retried = true;
                    provider.unauthorized(&challenge())?;
                }
                (403, Some(provider)) if !step_up_retried => {
                    let challenge = challenge();
                    if challenge.get("error").and_then(Value::as_str) != Some("insufficient_scope")
                    {
                        return Err(refused(status, method));
                    }
                    step_up_retried = true;
                    provider.step_up(&challenge)?;
                }
                (202, _) => return Ok(None),
                (400..=599, _) => return Err(refused(status, method)),
                _ => break response,
            }
        };
        let status = response.status().as_u16();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let content_type = header("content-type");
        let session_id = header("mcp-session-id");
        let success = (200..300).contains(&status);
        let reader = response.body_mut().as_reader();
        let kind = content_type.as_deref().unwrap_or("");
        let answer = if kind.contains("text/event-stream") {
            match event_stream(reader).map_err(|e| e.unwrap_or_else(internal))? {
                Some(found) => Some(found),
                None if !with_id && success => None,
                None => {
                    return Err(no_answer("No valid JSON-RPC response found in SSE stream"));
                }
            }
        } else if kind.contains("application/json") {
            let text = read_limited(reader).map_err(|e| e.unwrap_or_else(internal))?;
            if text.is_empty() {
                None
            } else {
                match serde_json::from_slice::<Value>(&text) {
                    Ok(Value::Null) => None,
                    Ok(value) => Some(value),
                    Err(e) => {
                        return Err(no_answer(format!("Failed to parse JSON response: {e}")));
                    }
                }
            }
        } else if !with_id && success {
            None
        } else {
            return Err(no_answer(format!(
                "Unsupported Content-Type: {}. Expected application/json or text/event-stream.",
                inspect(content_type.map(Value::String).as_ref())
            )));
        };
        if with_id
            && let Some(answer) = &answer
            && answer.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        {
            return Err(no_answer(
                r#"Server response is not a valid JSON-RPC 2.0 message: "jsonrpc" must be "2.0""#,
            ));
        }
        if method == "initialize" {
            if self.session_id.is_none() {
                self.session_id = session_id.filter(|id| !id.is_empty());
            }
            if self.protocol_version.is_none() {
                self.protocol_version = answer
                    .as_ref()
                    .and_then(|a| a.pointer("/result/protocolVersion"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
        }
        Ok(answer)
    }
}

/// The error for a 4xx or 5xx answer that is not retried.
fn refused(status: u16, method: &str) -> Failure {
    let text = match status {
        400 => format!("The {method} request is invalid"),
        401 | 403 => return Failure::Denied,
        404 => format!("The {method} request is not found"),
        422 => format!("The {method} request is unprocessable"),
        429 => "The service allows no more requests for now. Try again later.".into(),
        _ => format!("Internal error handling {method} request"),
    };
    match status {
        // A timeout, or an error on the way, may come after the work was done.
        408 | 500..=599 => no_answer(text),
        _ => message(text),
    }
}

/// A read failure: `None` for a transport error, else the gem's message.
type ReadError = Option<Failure>;

fn read_limited(reader: impl Read) -> Result<Vec<u8>, ReadError> {
    let mut data = Vec::new();
    reader
        .take(MAX_MESSAGE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|_| None)?;
    if data.len() as u64 > MAX_MESSAGE_BYTES {
        return Err(Some(no_answer(format!(
            "Server response body exceeds {MAX_MESSAGE_BYTES} bytes"
        ))));
    }
    Ok(data)
}

/// The first event whose data is a JSON-RPC response, read only as far as
/// that event: the server may keep the stream open after it.
fn event_stream(reader: impl Read) -> Result<Option<Value>, ReadError> {
    let mut reader = BufReader::new(reader);
    let mut data = String::new();
    let mut has_data = false;
    let mut line = Vec::new();
    loop {
        line.clear();
        let room = MAX_MESSAGE_BYTES + 1 - data.len() as u64;
        let read = (&mut reader)
            .take(room)
            .read_until(b'\n', &mut line)
            .map_err(|_| None)?;
        if read == 0 {
            return Ok(None);
        }
        if (data.len() + line.len()) as u64 > MAX_MESSAGE_BYTES {
            return Err(Some(no_answer(format!(
                "Server SSE event exceeds {MAX_MESSAGE_BYTES} bytes without completing"
            ))));
        }
        let text = String::from_utf8_lossy(&line);
        let text = text.trim_end_matches('\n').trim_end_matches('\r');
        if text.is_empty() {
            if has_data
                && let Ok(Value::Object(event)) = serde_json::from_str::<Value>(&data)
                && (event.contains_key("result") || event.contains_key("error"))
            {
                return Ok(Some(Value::Object(event)));
            }
            data.clear();
            has_data = false;
            continue;
        }
        let (field, value) = match text.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (text, ""),
        };
        if field == "data" {
            if has_data {
                data.push('\n');
            }
            data.push_str(value);
            has_data = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_after_the_connection_leaves_the_result_unknown() {
        let mut client = Client {
            agent: ureq::agent(),
            url: "",
            headers: &[],
            oauth: None,
            session_id: None,
            protocol_version: None,
            modern: false,
        };
        let ran = client.run(|_| -> Result<(), Failure> { panic!("after the request") });
        assert!(matches!(ran, Err(Failure::NoAnswer(_))));
    }

    // The contract listener only answers JSON, so event streams are proven here.
    #[test]
    fn the_first_response_event_is_taken() {
        let stream = ": keep-alive\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n\
                      data: {\"jsonrpc\":\"2.0\",\r\ndata: \"id\":\"1\",\"result\":{}}\r\n\r\n\
                      data: {\"jsonrpc\":\"2.0\",\"id\":\"2\",\"result\":{}}\n\n";
        let found = event_stream(stream.as_bytes()).ok().flatten();
        assert_eq!(
            found,
            Some(json!({ "jsonrpc": "2.0", "id": "1", "result": {} }))
        );
        // An event the stream never finishes is not a response.
        let unfinished = "data: {\"jsonrpc\":\"2.0\",\"method\":\"ping\"}\n\ndata: {\"result\":1}";
        assert_eq!(event_stream(unfinished.as_bytes()).ok(), Some(None));
    }
}
