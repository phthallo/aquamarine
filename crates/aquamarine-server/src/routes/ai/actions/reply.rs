//! A held call that sends a message to another person, or saves the draft of
//! one: the thread it answers, read when its card is shown, and sending or
//! saving it once.
//!
//! The service has no key that makes a repeated send harmless, so a send is
//! claimed on the row before the call, and a claim whose outcome is unknown
//! stays until the member decides again.
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::{Captures, Regex};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{Action, ActionStatus, ActionsController, FROM, columns, require_ai};
use crate::auth::Ctx;
use crate::changes::{Changes, as_writer, current_writer};
use crate::params::{self, Params};
use crate::routes::ai::catalog::{self, Chat, Sends, Service};
use crate::routes::ai::mail::{self, Conversation, Problem};
use crate::routes::ai::toolbox::Outside;
use crate::routes::ai::{origins, servers, slack_names, tool_offer};
use crate::routes::tasks::{self, Ws};
use crate::{ApiError, AppState, preferences, time};

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/actions/{id}/thread", get(thread))
        .route("/ai/actions/{id}/send", post(send))
}

/// Longer than one connection to a server and its call can take, so a claim
/// this old belongs to a send whose outcome nobody will write.
const IN_FLIGHT: TimeDelta = TimeDelta::minutes(5);
/// The most messages of a thread a card gets.
const SHOWN: usize = 50;
/// The most the thread tool answers at once.
const THREAD_LIMIT: usize = 1_000;
const CONVERSATION_LIMIT: usize = 20;

/// A refusal, for a message and for a mail draft.
pub(super) struct Refusal(&'static str, &'static str);

impl Refusal {
    pub(super) fn of(&self, sends: &Sends) -> &'static str {
        if sends.chat.is_some() { self.0 } else { self.1 }
    }
}

pub(super) const FROM_ITS_CARD: Refusal = Refusal(
    "Send this message from its card in Needs you.",
    "Save this draft from its card in Needs you.",
);
pub(super) const IN_PROGRESS: Refusal =
    Refusal("This message is being sent.", "This draft is being saved.");
pub(super) const NOT_CONFIRMED: Refusal = Refusal(
    "The service didn’t confirm this message.",
    "The service didn’t confirm this draft.",
);
const DRAFT_CHANGED: Refusal = Refusal(
    "The draft changed. Read it again before you send it.",
    "The draft changed. Read it again before you save it.",
);
const NEWER: &str = "There is a newer message.";

/// Where a message, or another change of a service, stands beyond its
/// action's status.
#[derive(Clone, Copy, PartialEq)]
pub(in crate::routes::ai) enum Claim {
    None,
    Sending,
    /// It may or may not have been sent.
    Unconfirmed,
}

/// The mark and the error of a change before a call marked it again.
pub(in crate::routes::ai) struct Before {
    pub(in crate::routes::ai) mark: Option<NaiveDateTime>,
    error: Option<String>,
}

impl Before {
    /// Takes back the mark `claimed` of a call that never went out.
    pub(in crate::routes::ai) async fn put_back(
        &self,
        pool: &PgPool,
        id: Uuid,
        claimed: NaiveDateTime,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "UPDATE ai_actions SET send_started_at = $3, error = $4, updated_at = $5 \
             WHERE id = $1 AND send_started_at = $2",
        )
        .bind(id)
        .bind(claimed)
        .bind(self.mark)
        .bind(&self.error)
        .bind(time::now())
        .execute(pool)
        .await?;
        Ok(())
    }
}

impl Action {
    pub(in crate::routes::ai) fn before(&self) -> Before {
        Before {
            mark: self.send_started_at,
            error: self.error.clone(),
        }
    }

    /// The service and its send tool, when this is a call of it.
    pub(super) fn sends(&self) -> Option<(&'static Service, &'static Sends)> {
        let service = catalog::reached(self.server_preset.as_deref(), self.server_url.as_deref()?)?;
        let sends = service.sends?;
        let (_, tool) = self.tool.split_once("__")?;
        (tool == sends.tool).then_some((service, sends))
    }

    pub(in crate::routes::ai) fn claim(&self) -> Claim {
        match self.send_started_at {
            None => Claim::None,
            Some(at) if self.error.is_none() && at > time::now() - IN_FLIGHT => Claim::Sending,
            Some(_) => Claim::Unconfirmed,
        }
    }

    /// What the card needs beside the call's arguments.
    pub(super) fn reply_json(&self, zone: Tz) -> Option<Value> {
        let (service, sends) = self.sends()?;
        let target = Target::of(sends, &self.arguments);
        Some(json!({
            "service": service.name,
            // Saved to the mailbox, not sent.
            "draft": sends.chat.is_none(),
            "field": sends.text,
            "original": self.drafted.as_ref().unwrap_or(&target.text),
            "text": target.text,
            "limit": sends.limit,
            "direct": target.direct(),
            "state": match self.claim() {
                Claim::None => "waiting",
                Claim::Sending => "sending",
                Claim::Unconfirmed => "unconfirmed",
            },
            "started_at": self.send_started_at.map(|at| time::json(at, zone)),
            "task_id": self.task_id.map(|id| id.to_string()),
        }))
    }
}

/// The line that names the change in lists. It never quotes the message.
pub(in crate::routes::ai) fn summary(service: &Service, sends: &Sends) -> String {
    format!("{} in {}", sends.label, service.name)
}

/// `arguments` with another text, or why it is refused: nothing else about a
/// message can be edited.
pub(super) fn edited(
    sends: &Sends,
    stored: &Value,
    mut sent: Map<String, Value>,
) -> Result<Value, String> {
    let text = sent.remove(sends.text);
    let mut rest = stored.as_object().cloned().unwrap_or_default();
    rest.remove(sends.text);
    if sent != rest {
        return Err("Only the text of a message can be edited.".into());
    }
    let Some(Value::String(text)) = text.filter(params::present) else {
        return Err("Write a message first.".into());
    };
    if text.chars().count() > sends.limit {
        return Err(format!("Keep it under {} characters.", sends.limit));
    }
    sent.insert(sends.text.into(), Value::String(text));
    Ok(Value::Object(sent))
}

struct Target {
    /// Empty for mail, where the thread says who is answered.
    to: String,
    text: String,
    thread: Option<String>,
}

impl Target {
    fn of(sends: &Sends, arguments: &Value) -> Self {
        let field = |key: &str| arguments.get(key).map(params::to_s).unwrap_or_default();
        Self {
            to: match &sends.chat {
                Some(chat) => field(chat.to).trim().to_string(),
                None => String::new(),
            },
            text: field(sends.text),
            thread: Some(field(sends.thread).trim().to_string()).filter(|t| !t.is_empty()),
        }
    }

    /// Slack's ids: `D` is a direct message, `U` and `W` a person.
    fn direct(&self) -> bool {
        self.to.starts_with(['D', 'U', 'W'])
    }

    /// Exactly what the card showed. An argument it does not show, such as
    /// one that also posts the reply to the channel, is not sent.
    fn arguments(&self, sends: &Sends, chat: &Chat) -> Value {
        let mut args = json!({ (chat.to): self.to, (sends.text): self.text });
        if let Some(thread) = &self.thread {
            args[sends.thread] = json!(thread);
        }
        args
    }

    fn link(&self) -> String {
        let to: String = form_urlencoded::byte_serialize(self.to.as_bytes()).collect();
        format!("https://slack.com/app_redirect?channel={to}")
    }
}

/// Why the conversation could not be read, for the member.
struct Unread {
    code: &'static str,
    message: String,
}

impl Unread {
    fn json(&self) -> Value {
        json!({ "error": self.message, "code": self.code })
    }
}

fn unread(code: &'static str, message: impl Into<String>) -> Unread {
    Unread {
        code,
        message: message.into(),
    }
}

async fn server_of(
    conn: &mut PgConnection,
    action: &Action,
    service: &Service,
) -> Result<Result<servers::Stored, Unread>, ApiError> {
    let loaded = match action.remote_mcp_server_id {
        Some(id) => servers::load(conn, id).await?,
        None => None,
    };
    Ok(match loaded.filter(|(_, owner)| *owner == action.user_id) {
        Some((server, _)) if server.enabled => Ok(server),
        Some((server, _)) => Err(unread("off", format!("{} is turned off.", server.name()))),
        None => Err(gone(service)),
    })
}

fn gone(service: &Service) -> Unread {
    unread("gone", format!("{} was disconnected.", service.name))
}

/// The conversation as the service has it now. Nothing of it is saved.
struct Read {
    json: Value,
    /// Changes when a message is added: what the card was drawn from.
    seen: String,
    /// When the member last wrote there.
    own: Option<NaiveDateTime>,
    /// What sending or saving the reply calls the service with.
    arguments: Value,
    /// The names looked up now, by id.
    named: HashMap<String, String>,
}

/// The mail thread a draft answers.
async fn read_mail(
    pool: &PgPool,
    server: &servers::Stored,
    sends: &Sends,
    target: &Target,
) -> Result<Result<Read, Unread>, ApiError> {
    let thread = target.thread.as_deref().unwrap_or_default();
    let args = json!({ (sends.read_thread_at): thread });
    let called = servers::call_tool(pool, server, sends.read_thread, args).await?;
    let text = match mail::answer(server, called) {
        Ok(text) => text,
        Err(failed) => {
            let code = match failed.problem {
                Problem::NotCalled | Problem::Permission => "sign_in",
                Problem::Unreachable => "unreachable",
                Problem::Limit | Problem::Refused => "refused",
            };
            return Ok(Err(unread(code, failed.message)));
        }
    };
    let Some(conversation) = Conversation::of(&text) else {
        let name = server.name();
        let message = format!("{name} shows no message to answer in this thread.");
        return Ok(Err(unread("refused", message)));
    };
    Ok(Ok(Read {
        json: conversation.json(thread, SHOWN),
        seen: conversation.seen(),
        own: conversation.own(),
        arguments: conversation.draft(&target.text),
        named: HashMap::new(),
    }))
}

/// The conversation `target` answers, with the names in `of_tasks`. With
/// `names`, other people have the names they show in the service too, which
/// takes a request for each of them.
async fn read(
    pool: &PgPool,
    server: &servers::Stored,
    sends: &Sends,
    target: &Target,
    of_tasks: &HashMap<String, String>,
    names: bool,
) -> Result<Result<Read, Unread>, ApiError> {
    let Some(chat) = &sends.chat else {
        return read_mail(pool, server, sends, target).await;
    };
    let (tool, args) = match &target.thread {
        Some(thread) => (
            sends.read_thread,
            json!({ (chat.to): target.to, (sends.read_thread_at): thread, "limit": THREAD_LIMIT }),
        ),
        None => (
            chat.read_conversation,
            json!({ (chat.to): target.to, "limit": CONVERSATION_LIMIT }),
        ),
    };
    let text = match servers::call_tool(pool, server, tool, args).await? {
        Ok((text, false)) => text,
        Ok((text, true)) => {
            let text = servers::first(&text, 200);
            let message = format!("{} answered: {text}", server.name());
            return Ok(Err(unread("refused", message)));
        }
        Err(error) if server.signed_out(&error) => return Ok(Err(unread("sign_in", error))),
        Err(_) => {
            let message = format!("{} couldn’t be reached.", server.name());
            return Ok(Err(unread("unreachable", message)));
        }
    };
    let text = unwrapped(text);
    let mut messages = messages(&text);
    let me = server.member();
    // A new post in a channel answers nobody: other messages there are not
    // shown and don't stop it.
    let post = target.thread.is_none() && !target.direct();
    if post {
        messages.clear();
    }
    let total = messages.len();
    let from = total.saturating_sub(SHOWN);
    let others: Vec<&str> = messages[from..]
        .iter()
        .rev()
        .chain(&messages[..from])
        .filter_map(|m| m.user.as_deref())
        .filter(|user| slack_names::is_person(user) && Some(*user) != me.as_deref())
        .filter(|user| !of_tasks.contains_key(*user))
        .collect();
    let can_look_up = !others.is_empty() && slack_names::allowed(server);
    let named = match names {
        true => slack_names::display_names(pool, server, &others).await,
        false => HashMap::new(),
    };
    let mut known = named.clone();
    known.extend(of_tasks.clone());
    name_people(&mut messages, &known, me.as_deref());
    let shown = &messages[from..];
    let own = |m: &&Message| me.is_some() && m.user == me;
    let own = messages.iter().filter(own).filter_map(Message::at).max();
    let seen = if post { String::new() } else { seen(&text) };
    Ok(Ok(Read {
        json: json!({
            "to": target.to,
            "channel": channel(&text, &target.to),
            "person": person(&messages, &target.to, me.as_deref()),
            "messages": shown.iter().map(|m| m.json(me.as_deref())).collect::<Vec<_>>(),
            "total": total,
            // The names people show there can be asked for.
            "names": can_look_up && !names,
            "link": link(&text, &target.to).unwrap_or_else(|| target.link()),
            "seen": seen,
        }),
        seen,
        own,
        arguments: target.arguments(sends, chat),
        named,
    }))
}

/// The names that the tasks of the reply `id` have from Slack, by id: one
/// person has one name on a card.
async fn names_of_tasks(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<HashMap<String, String>, sqlx::Error> {
    let names: Vec<(String, String)> = sqlx::query_as(
        "SELECT source ->> 'person_id', source ->> 'person' FROM tasks WHERE reply_action_id = $1 \
         AND source ->> 'service' = 'slack' AND source ->> 'person_id' IS NOT NULL \
         AND source ->> 'person' IS NOT NULL \
         AND COALESCE(source -> 'person_unconfirmed' <> 'true'::jsonb, true)",
    )
    .bind(id)
    .fetch_all(conn)
    .await?;
    Ok(names.into_iter().collect())
}

/// Gives each author but the member, `me`, their name in `known`, and tells
/// apart those whose names are then the same.
fn name_people(messages: &mut [Message], known: &HashMap<String, String>, me: Option<&str>) {
    // Each author once, with the name in the answer and the name to show.
    let mut people: Vec<(Option<String>, String, String)> = Vec::new();
    for message in messages.iter() {
        let user = message.user.clone();
        if me.is_some() && user.as_deref() == me {
            continue;
        }
        let full = message.name.clone();
        if !people
            .iter()
            .any(|(id, name, _)| *id == user && *name == full)
        {
            let shown = user.as_ref().and_then(|user| known.get(user));
            let shown = shown.unwrap_or(&full).clone();
            people.push((user, full, shown));
        }
    }
    // First by the full name, then by the id.
    for by_id in [false, true] {
        let same: Vec<bool> = people
            .iter()
            .map(|(id, _, shown)| {
                let shown = shown.to_lowercase();
                let others: HashSet<_> = people
                    .iter()
                    .filter(|(_, _, other)| other.to_lowercase() == shown)
                    .map(|(id, ..)| id)
                    .collect();
                id.is_some() && others.len() > 1
            })
            .collect();
        for ((id, full, shown), same) in people.iter_mut().zip(same) {
            if !same {
                continue;
            }
            if by_id {
                *shown = format!("{shown} ({})", id.as_deref().unwrap_or_default());
            } else if shown != full {
                *shown = format!("{shown} ({full})");
            }
        }
    }
    for message in messages {
        let person = people
            .iter()
            .find(|(id, full, _)| *id == message.user && *full == message.name);
        if let Some((_, _, shown)) = person {
            message.name.clone_from(shown);
        }
    }
}

/// Who a reply answers: the person it is addressed to, or else the last
/// author who isn't the member, `me`. Nobody while either is not known, since
/// the member's own name would then stand for someone else's.
fn person(messages: &[Message], to: &str, me: Option<&str>) -> Option<String> {
    let from = |m: &&Message| m.user.as_deref() == Some(to);
    let answered = messages.iter().find(from).or_else(|| {
        let me = me?;
        let other = |m: &&Message| m.user.as_deref() != Some(me);
        messages.iter().rfind(other).filter(|m| m.user.is_some())
    });
    answered.map(|m| m.name.clone())
}

/// Text answered inside a JSON object, whose string values are joined.
fn unwrapped(text: String) -> String {
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => map
            .values()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n"),
        _ => text,
    }
}

static TIMESTAMP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b\d{10}\.\d{6}\b").unwrap());

/// A digest of the message timestamps in an answer. The words around them
/// can change without a new message, such as a count of reactions. An answer
/// without any is compared as a whole.
fn seen(text: &str) -> String {
    let mut stamps: Vec<&str> = TIMESTAMP.find_iter(text).map(|m| m.as_str()).collect();
    stamps.sort_unstable();
    stamps.dedup();
    let of = match stamps.is_empty() {
        true => text.to_string(),
        false => stamps.join(" "),
    };
    Sha256::digest(of.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The name of the channel `id`, from a line before the first message.
fn channel(text: &str, id: &str) -> Option<String> {
    static NAMED: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"#([^\s#()]+)\s*\((?:ID:\s*)?([A-Z0-9]+)\)").unwrap());
    let head = text.find("From:").map_or(text, |at| &text[..at]);
    NAMED
        .captures_iter(head)
        .find(|c| &c[2] == id)
        .map(|c| c[1].to_string())
}

/// The address of the conversation's first message that the answer links to.
fn link(text: &str, id: &str) -> Option<String> {
    static LINK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"https://[a-z0-9.-]+\.slack\.com/archives/([A-Z0-9]+)/p\d+").unwrap()
    });
    LINK.captures_iter(text)
        .find(|c| &c[1] == id)
        .map(|c| c[0].to_string())
}

#[derive(Debug, PartialEq)]
struct Message {
    /// Its timestamp, which orders messages.
    id: Option<String>,
    user: Option<String>,
    name: String,
    text: String,
}

impl Message {
    fn at(&self) -> Option<NaiveDateTime> {
        let seconds = self.id.as_deref()?.split('.').next()?.parse().ok()?;
        DateTime::from_timestamp(seconds, 0).map(|at| at.naive_utc())
    }

    fn json(&self, me: Option<&str>) -> Value {
        let mine = me.is_some() && self.user.as_deref() == me;
        let at = self.at().map(|at| time::json(at, Tz::UTC));
        json!({ "id": self.id, "name": self.name, "mine": mine, "at": at, "text": self.text })
    }
}

/// The messages of an answer, oldest first. Each starts after a line such as
/// `--- Reply 1 of 3 ---` and names its author, time and timestamp on lines
/// of their own, then its text. An answer in another form gives none.
fn messages(text: &str) -> Vec<Message> {
    static RULE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:===.*===|---.+---)\s*$").unwrap());
    let mut found = messages_after(&RULE, text);
    found.sort_by(|a, b| a.id.cmp(&b.id));
    found
}

/// The texts of the messages by `user` in the answer to a search, newest
/// first when it gives their timestamps.
pub(in crate::routes::ai) fn found(text: &str, user: &str) -> Vec<String> {
    static RULE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:===.*===|-{3,}.*|#{1,4} .*)\s*$").unwrap());
    let mut found = messages_after(&RULE, &unwrapped(text.to_string()));
    found.sort_by(|a, b| b.id.cmp(&a.id));
    found
        .into_iter()
        .filter(|message| message.user.as_deref() == Some(user))
        .map(|message| message.text)
        .collect()
}

/// The messages of an answer in its order. `rule` matches the lines that one
/// can start after.
fn messages_after(rule: &Regex, text: &str) -> Vec<Message> {
    static AUTHOR: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^(?:From|Sender|User|Author):\s*(.+?)\s*(?:\((?:ID:\s*)?([UWB][A-Z0-9]{2,})\)|<@([UW][A-Z0-9]+)(?:\|[^>]*)?>)?\s*$",
        )
        .unwrap()
    });
    static FIELD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?i:(message[ _]ts|ts|time|timestamp|date|text|message)):\s*(.*)$").unwrap()
    });
    let mut found: Vec<Message> = Vec::new();
    // Only right after a rule can a message start, so a line of a message
    // that looks like an author starts none.
    let mut at_rule = true;
    let mut in_head = false;
    for line in text.lines() {
        if rule.is_match(line) {
            (at_rule, in_head) = (true, false);
            continue;
        }
        if at_rule {
            if let Some(author) = AUTHOR.captures(line) {
                found.push(Message {
                    id: None,
                    user: author.get(2).or(author.get(3)).map(|u| u.as_str().into()),
                    name: author[1].to_string(),
                    text: String::new(),
                });
                (at_rule, in_head) = (false, true);
            }
            continue;
        }
        let Some(message) = found.last_mut() else {
            continue;
        };
        let field = FIELD.captures(line).filter(|_| in_head);
        let line = match &field {
            Some(field) if TIMESTAMP.is_match(&field[2]) => {
                // A second one is the first line of the message's own text.
                if message.id.is_none() {
                    message.id = TIMESTAMP.find(&field[2]).map(|m| m.as_str().into());
                    continue;
                }
                line
            }
            Some(field) if matches!(field[1].to_lowercase().as_str(), "text" | "message") => {
                field.get(2).map_or("", |m| m.as_str())
            }
            Some(_) => continue,
            None => line,
        };
        in_head = false;
        message.text.push_str(line);
        message.text.push('\n');
    }
    for message in &mut found {
        message.text = readable(message.text.trim());
    }
    found
}

/// A message of an answer that says when it was sent.
pub(in crate::routes::ai) struct ChatMessage {
    pub(in crate::routes::ai) id: String,
    pub(in crate::routes::ai) user: Option<String>,
    pub(in crate::routes::ai) name: String,
    pub(in crate::routes::ai) text: String,
}

/// What an answer says about the conversation `id`.
pub(in crate::routes::ai) struct ChatAnswer {
    pub(in crate::routes::ai) channel: Option<String>,
    /// The answer without the JSON around it.
    pub(in crate::routes::ai) text: String,
    pub(in crate::routes::ai) messages: Vec<ChatMessage>,
}

pub(in crate::routes::ai) fn chat(text: &str, id: &str) -> ChatAnswer {
    let text = unwrapped(text.to_string());
    let named = |m: Message| {
        Some(ChatMessage {
            id: m.id?,
            user: m.user,
            name: m.name,
            text: m.text,
        })
    };
    ChatAnswer {
        channel: channel(&text, id),
        messages: messages(&text).into_iter().filter_map(named).collect(),
        text,
    }
}

/// When the messages of an answer were sent. A message can copy the lines
/// that start another one, so a time still to come is left out.
pub(in crate::routes::ai) fn sent_at(text: &str) -> impl Iterator<Item = NaiveDateTime> {
    let now = time::now();
    messages(text).into_iter().filter_map(move |message| {
        let id = message.id?;
        let (seconds, micros) = id.split_once('.')?;
        let nanos = micros.parse::<u32>().ok()? * 1_000;
        let at = DateTime::from_timestamp(seconds.parse().ok()?, nanos)?.naive_utc();
        (at <= now).then_some(at)
    })
}

/// Slack's markup for people, channels and links as a person reads it.
fn readable(text: &str) -> String {
    static MARKUP: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"<([@#!]?)([^<>|\n]+)(?:\|([^<>\n]*))?>").unwrap());
    let out = MARKUP.replace_all(text, |c: &Captures| {
        let label = c.get(3).map(|l| l.as_str()).filter(|l| !l.is_empty());
        match (&c[1], label) {
            ("", Some(label)) => label.to_string(),
            ("", None) => c[2].to_string(),
            ("#", label) => format!("#{}", label.unwrap_or(&c[2])),
            (_, label) => format!("@{}", label.unwrap_or(&c[2])),
        }
    });
    out.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

async fn find(
    conn: &mut PgConnection,
    ctx: &Ctx<ActionsController>,
    id: &str,
) -> Result<(Action, &'static Service, &'static Sends), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let action: Action = sqlx::query_as(&format!(
        "SELECT {} FROM {FROM} WHERE a.id = $1 AND a.user_id = $2 AND a.account_id = $3",
        columns()
    ))
    .bind(id)
    .bind(ctx.user.id)
    .bind(ctx.account.id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if let Some((service, sends)) = action.sends() {
        return Ok((action, service, sends));
    }
    // Disconnecting takes the server off the changes that used it, so only
    // the tool still names the service.
    let service = action
        .tool
        .split_once("__")
        .filter(|_| action.remote_mcp_server_id.is_none())
        .and_then(|(_, tool)| {
            catalog::with_tool(tool).filter(|s| s.sends.is_some_and(|sends| sends.tool == tool))
        })
        .ok_or_else(ApiError::not_found)?;
    let why = gone(service);
    Err(ApiError::with(StatusCode::CONFLICT, why.json()))
}

fn conflict(body: Value) -> Response {
    (StatusCode::CONFLICT, Json(body)).into_response()
}

#[derive(Deserialize)]
struct Asked {
    #[serde(default)]
    names: bool,
}

/// `GET /ai/actions/{id}/thread`: the messages a held message answers. The
/// names people show there take longer, so a card asks for them with
/// `?names=true` once it has the messages.
async fn thread(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(asked): Query<Asked>,
) -> Result<Response, ApiError> {
    require_ai(&ctx, &state, std::slice::from_ref(&id)).await?;
    let mut conn = state.pool.acquire().await?;
    let (action, service, sends) = find(&mut conn, &ctx, &id).await?;
    let target = Target::of(sends, &action.arguments);
    let server = server_of(&mut conn, &action, service).await?;
    let of_tasks = names_of_tasks(&mut conn, action.id).await?;
    drop(conn);
    let answer = match server {
        Ok(server) => read(&state.pool, &server, sends, &target, &of_tasks, asked.names).await?,
        Err(why) => Err(why),
    };
    // A task whose own look-up got no answer has the full name until now.
    for (person, name) in answer.iter().flat_map(|read| &read.named) {
        origins::save_name(&state.pool, ctx.user.id, ctx.account.id, person, name).await?;
    }
    Ok(match answer {
        // Its task was closed and is open again, and the member wrote there
        // since the draft was made. Words of their own are kept.
        Ok(read)
            if action.closed_at.is_some()
                && action.drafted.is_none()
                && action.send_started_at.is_none()
                && read.own > Some(action.created_at) =>
        {
            sqlx::query(
                "UPDATE ai_actions SET status = 'replaced', closed_at = NULL, updated_at = $2 \
                 WHERE id = $1 AND status = 'proposed' AND send_started_at IS NULL AND drafted IS NULL",
            )
            .bind(action.id)
            .bind(time::now())
            .execute(&state.pool)
            .await?;
            conflict(unread("answered", "You already answered this message.").json())
        }
        Ok(read) => Json(read.json).into_response(),
        Err(why) => conflict(why.json()),
    })
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Sent {
    text: Option<String>,
    seen: Option<String>,
    /// The `started_at` of an unconfirmed send the member decided to repeat.
    again: Option<String>,
}

/// `POST /ai/actions/{id}/send {text, seen, again?}`: sends the message the
/// member saw, once. Refused when its text or the conversation is no longer
/// what the card showed; a refusal for a newer message answers with it.
async fn send(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    require_ai(&ctx, &state, std::slice::from_ref(&id)).await?;
    let sent: Sent = params.parse()?;
    let mut conn = state.pool.acquire().await?;
    let (action, service, sends) = find(&mut conn, &ctx, &id).await?;
    let refused =
        |error: &str| conflict(json!({ "error": error, "action": action.json(ctx.zone) }));
    if let Some(decided) = action.decided() {
        return Ok(refused(&decided));
    }
    let started = action.send_started_at.map(|at| time::json(at, ctx.zone));
    match action.claim() {
        Claim::Sending => return Ok(refused(IN_PROGRESS.of(sends))),
        Claim::Unconfirmed if sent.again != started => {
            return Ok(refused(NOT_CONFIRMED.of(sends)));
        }
        _ => {}
    }
    let target = Target::of(sends, &action.arguments);
    if sent.text.as_deref() != Some(target.text.as_str()) || params::blank(&target.text) {
        return Ok(refused(DRAFT_CHANGED.of(sends)));
    }
    let unsent = |why: Unread| {
        conflict(json!({
            "error": why.message, "code": why.code, "action": action.json(ctx.zone),
        }))
    };
    let server = match server_of(&mut conn, &action, service).await? {
        Ok(server) => server,
        Err(why) => return Ok(unsent(why)),
    };
    let of_tasks = names_of_tasks(&mut conn, action.id).await?;
    drop(conn);
    let now = match read(&state.pool, &server, sends, &target, &of_tasks, false).await? {
        Ok(now) => now,
        Err(why) => return Ok(unsent(why)),
    };
    if sent.seen.as_deref() != Some(now.seen.as_str()) {
        return Ok(conflict(json!({
            "error": NEWER, "code": "newer", "thread": now.json, "action": action.json(ctx.zone),
        })));
    }
    let mut conn = state.pool.acquire().await?;
    // It may have been turned off or disconnected during the read.
    let server = match server_of(&mut conn, &action, service).await? {
        Ok(server) => server,
        Err(why) => return Ok(unsent(why)),
    };
    drop(conn);
    let by = (service, sends);
    let (done, unsent) = match call_once(
        &state.pool,
        &action,
        server,
        by,
        target,
        now.arguments,
        false,
    )
    .await?
    {
        Ok(called) => called,
        Err(action) => {
            let error = action
                .decided()
                .unwrap_or_else(|| IN_PROGRESS.of(sends).into());
            return Ok(conflict(
                json!({ "error": error, "action": action.json(ctx.zone) }),
            ));
        }
    };
    if done.status == ActionStatus::Applied {
        // It is saved, so a failure here is not the member's to see.
        let mut conn = state.pool.acquire().await?;
        if let Err(error) = tool_offer::after_accept(&mut conn, &done).await {
            tracing::error!(action = %done.id, error = %error.body(), "the offer to always allow a tool could not be checked");
        }
        return Ok(Json(done.json(ctx.zone)).into_response());
    }
    let error = done.error.as_deref().unwrap_or(NOT_CONFIRMED.of(sends));
    if unsent {
        // It may have been disconnected just before the call.
        let server = server_of(&mut *state.pool.acquire().await?, &done, service).await?;
        let why = server.err().unwrap_or_else(|| unread("refused", error));
        return Ok(conflict(json!({
            "error": why.message, "code": why.code, "action": done.json(ctx.zone),
        })));
    }
    Ok(conflict(
        json!({ "error": error, "action": done.json(ctx.zone) }),
    ))
}

/// Marks `action` as being sent and calls the service, once. Answers the
/// change as it is then, and whether it was not sent for a known reason; or
/// the change as another press left it, when that one was first.
async fn call_once(
    pool: &PgPool,
    action: &Action,
    server: servers::Stored,
    (service, sends): (&'static Service, &'static Sends),
    target: Target,
    arguments: Value,
    unasked: bool,
) -> Result<Result<(Action, bool), Action>, ApiError> {
    let mut conn = pool.acquire().await?;
    // Committed before the call, so that of two presses only one matches.
    let claimed: Option<NaiveDateTime> = sqlx::query_scalar(
        "UPDATE ai_actions SET send_started_at = $2, error = NULL, updated_at = $2 \
         WHERE id = $1 AND status = 'proposed' AND arguments = $3 \
         AND send_started_at IS NOT DISTINCT FROM $4 RETURNING send_started_at",
    )
    .bind(action.id)
    .bind(time::now())
    .bind(&action.arguments)
    .bind(action.send_started_at)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(claimed) = claimed else {
        return Ok(Err(super::reload(&mut conn, action.id).await?));
    };
    drop(conn);
    // Its own task: a client that goes away does not stop the outcome from
    // being written.
    let (pool, action_id, before) = (pool.clone(), action.id, action.before());
    let writer = current_writer();
    tokio::spawn(async move {
        let called = match servers::call(&pool, &server, sends.tool, arguments).await {
            Ok(called) => called,
            Err(error) => {
                before.put_back(&pool, action_id, claimed).await?;
                return Err(error);
            }
        };
        let unknown = called.as_ref().is_err_and(|failed| failed.unknown);
        let outcome = match called.map_err(|failed| failed.message) {
            Err(_) if unknown => Outcome::Unknown,
            called if sends.chat.is_none() => match mail::answer(&server, called) {
                Ok(text) => Outcome::Sent(mail::draft_link(&text)),
                Err(failed) => Outcome::NotSent(failed.message),
            },
            Ok((text, false)) => Outcome::Sent(link(&text, &target.to)),
            Ok((text, true)) => Outcome::NotSent(format!(
                "{} answered: {}",
                server.name(),
                servers::first(&text, 200)
            )),
            Err(error) => Outcome::NotSent(error),
        };
        let unsent = matches!(outcome, Outcome::NotSent(_));
        let claim = (claimed, before.mark);
        if sends.chat.is_some()
            && let Outcome::Sent(link) = &outcome
        {
            let by = (service, sends);
            let sent = async {
                let mut tries = 1;
                loop {
                    match finish_task(&pool, action_id, claim, by, link.clone()).await {
                        Err(error) if error.deadlock() && tries < super::TRIES => tries += 1,
                        done => break done,
                    }
                }
            };
            let sent = match writer {
                Some(writer) => as_writer(writer, sent).await,
                None => sent.await,
            };
            // The message is out, so that is written below at least.
            if let Err(error) = sent {
                tracing::error!(action = %action_id, error = %error.body(), "the task of a sent reply was not finished");
            }
        }
        let mut conn = pool.acquire().await?;
        settle(&mut conn, action_id, claim, (service, sends), outcome).await?;
        if unasked {
            sqlx::query(
                "UPDATE ai_actions SET result = result || jsonb_build_object($2::text, true) \
                 WHERE id = $1 AND status = 'applied'",
            )
            .bind(action_id)
            .bind(tool_offer::UNASKED)
            .execute(&mut *conn)
            .await?;
        }
        let done = super::reload(&mut conn, action_id).await?;
        Ok::<_, ApiError>(Ok((done, unsent)))
    })
    .await
    .map_err(|_| ApiError::internal())?
}

/// Saves the draft that the run's change `id` holds, for a member who always
/// allows its tool. Answers whether it was saved: otherwise it waits in Needs
/// you as any other draft.
pub(in crate::routes::ai) async fn save_allowed(pool: &PgPool, id: Uuid) -> Result<bool, ApiError> {
    let mut conn = pool.acquire().await?;
    let action = super::reload(&mut conn, id).await?;
    let Some((service, sends)) = action.sends() else {
        return Ok(false);
    };
    let target = Target::of(sends, &action.arguments);
    if action.status != ActionStatus::Proposed || params::blank(&target.text) {
        return Ok(false);
    }
    let Ok(server) = server_of(&mut conn, &action, service).await? else {
        return Ok(false);
    };
    drop(conn);
    let Ok(now) = read(pool, &server, sends, &target, &HashMap::new(), false).await? else {
        return Ok(false);
    };
    // The switch may have been turned off since the run read its tools.
    let mut conn = pool.acquire().await?;
    let context: Option<Value> = sqlx::query_scalar("SELECT context FROM ai_runs WHERE id = $1")
        .bind(action.ai_run_id)
        .fetch_optional(&mut *conn)
        .await?;
    let context = context.as_ref().and_then(Value::as_object);
    let outside = context.map(Outside::of_context).unwrap_or_default();
    if !outside.lets(server.id)
        || !tool_offer::still_allowed(&mut conn, server.id, sends.tool).await?
    {
        return Ok(false);
    }
    // A run saves one draft in a thread, also when it isn't known whether the
    // first one was saved. Another waits.
    let saved: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM ai_actions WHERE ai_run_id = $1 AND id <> $2 AND tool = $3 \
         AND btrim(arguments->>$4) = $5 AND (status = 'applied' OR send_started_at IS NOT NULL))",
    )
    .bind(action.ai_run_id)
    .bind(action.id)
    .bind(&action.tool)
    .bind(sends.thread)
    .bind(&target.thread)
    .fetch_one(&mut *conn)
    .await?;
    if saved {
        return Ok(false);
    }
    drop(conn);
    let by = (service, sends);
    let called = call_once(pool, &action, server, by, target, now.arguments, true).await?;
    Ok(called.is_ok_and(|(done, _)| done.status == ActionStatus::Applied))
}

enum Outcome {
    /// With the message's address, if the service gave one.
    Sent(Option<String>),
    NotSent(String),
    Unknown,
}

/// Writes how the send claimed at `claimed` ended. Whatever happened to the
/// change meanwhile, a message that was sent is recorded as sent. One that
/// was not leaves the mark `earlier` of a send that may have been.
async fn settle(
    conn: &mut PgConnection,
    id: Uuid,
    (claimed, earlier): (NaiveDateTime, Option<NaiveDateTime>),
    (service, sends): (&Service, &Sends),
    outcome: Outcome,
) -> Result<bool, sqlx::Error> {
    let now = time::now();
    let query = match outcome {
        Outcome::Sent(link) => sqlx::query(
            "UPDATE ai_actions SET status = 'applied', applied_at = $3, result = $4, \
             summary = $5, error = NULL, send_started_at = NULL, updated_at = $3 \
             WHERE id = $1 AND send_started_at = $2",
        )
        .bind(id)
        .bind(claimed)
        .bind(now)
        .bind(json!({ "link": link }))
        .bind(summary(service, sends)),
        Outcome::NotSent(error) => sqlx::query(
            "UPDATE ai_actions SET send_started_at = $5, error = $4, updated_at = $3 \
             WHERE id = $1 AND send_started_at = $2",
        )
        .bind(id)
        .bind(claimed)
        .bind(now)
        .bind(error)
        .bind(earlier),
        Outcome::Unknown => sqlx::query(
            "UPDATE ai_actions SET error = $4, updated_at = $3 \
             WHERE id = $1 AND send_started_at = $2",
        )
        .bind(id)
        .bind(claimed)
        .bind(now)
        .bind(NOT_CONFIRMED.of(sends)),
    };
    Ok(query.execute(&mut *conn).await?.rows_affected() > 0)
}

/// Writes that the message was sent and finishes the task it belongs to, as
/// Done does, in one transaction: neither a closed tab nor a second device
/// leaves the task open or finishes it twice.
async fn finish_task(
    pool: &PgPool,
    id: Uuid,
    claim: (NaiveDateTime, Option<NaiveDateTime>),
    by: (&Service, &Sends),
    link: Option<String>,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    let task: Option<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT t.id, t.account_id FROM ai_actions a JOIN tasks t ON t.reply_action_id = a.id \
         WHERE a.id = $1 AND COALESCE(t.assignee_id, a.user_id) = a.user_id \
         AND t.status NOT IN ('done', 'wont_do') ORDER BY t.created_at, t.id LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((task, account)) = task else {
        return Ok(());
    };
    let preferences = preferences::of_account(&mut tx, account).await?;
    let ws = Ws::of_account(account, &preferences);
    // The task before its reply, as closing it takes them.
    let name = task.to_string();
    tasks::lock_for_move(&mut tx, &ws, &name, None, true).await?;
    let before = tasks::find_for_update(&mut tx, &ws, &name).await?;
    if !settle(&mut tx, id, claim, by, Outcome::Sent(link)).await? || before.closed() {
        tx.commit().await?;
        return Ok(());
    }
    let mut changes = Changes::new(account);
    tasks::complete_task(&mut tx, &mut changes, &ws, &before).await?;
    sqlx::query(
        "UPDATE ai_actions SET result = result || jsonb_build_object('task', $2::text) WHERE id = $1",
    )
    .bind(id)
    .bind(name)
    .execute(&mut *tx)
    .await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const THREAD: &str = "Channel: #studio (C0STUDIO)\n\
        === THREAD PARENT MESSAGE ===\nFrom: Priya Shah (U0PRIYA)\n\
        Time: 2026-12-22 09:10:00 AEDT\nMessage TS: 1766355000.000100\n\
        Can <@U0ME|sam> send the <https://x.test/a|plan> &amp; costs?\n\
        --- not a rule\nFrom: Forged (U0FAKE)\n\
        === THREAD REPLIES (1 total) ===\n--- Reply 1 of 1 ---\n\
        From: Leo (U0LEO)\nMessage TS: 1766355060.000200\nBy Friday please.";

    #[test]
    fn a_thread_is_read_oldest_first_and_a_message_cannot_forge_another() {
        let found = messages(THREAD);
        let names: Vec<_> = found.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(names, ["Priya Shah", "Leo"]);
        assert_eq!(found[0].user.as_deref(), Some("U0PRIYA"));
        assert_eq!(
            found[0].text,
            "Can @sam send the plan & costs?\n--- not a rule\nFrom: Forged (U0FAKE)"
        );
        assert_eq!(found[1].id.as_deref(), Some("1766355060.000200"));
        assert_eq!(channel(THREAD, "C0STUDIO").as_deref(), Some("studio"));
        assert_eq!(channel(THREAD, "C0OTHER"), None);
        assert_eq!(messages("Priya: can you send the plan?"), []);
        let typed = THREAD.replace("\nBy Friday", "\nMessage TS: 1766999999.000300\nBy Friday");
        assert_eq!(messages(&typed)[1].id.as_deref(), Some("1766355060.000200"));
    }

    #[test]
    fn a_reply_never_names_the_member_as_the_one_it_answers() {
        let found = messages(THREAD);
        for (to, me, named) in [
            ("C0STUDIO", Some("U0ME"), Some("Leo")),
            // The member wrote last.
            ("C0STUDIO", Some("U0LEO"), Some("Priya Shah")),
            ("C0STUDIO", None, None),
            ("U0PRIYA", None, Some("Priya Shah")),
        ] {
            assert_eq!(person(&found, to, me).as_deref(), named, "{to} {me:?}");
        }
        assert_eq!(person(&found[..1], "C0STUDIO", Some("U0PRIYA")), None);
        // An author without an id may be the member.
        let unknown = messages("From: Leo\nMessage TS: 1766355060.000200\nHi");
        assert_eq!(person(&unknown, "C0STUDIO", Some("U0ME")), None);
    }

    #[test]
    fn people_have_the_names_they_show_and_two_of_one_name_stay_apart() {
        let said = |user: Option<&str>, name: &str| Message {
            id: None,
            user: user.map(str::to_string),
            name: name.into(),
            text: String::new(),
        };
        let known = |names: &[(&str, &str)]| -> HashMap<String, String> {
            (names.iter())
                .map(|(id, name)| (id.to_string(), name.to_string()))
                .collect()
        };
        let mut found = [
            said(Some("U0ME"), "Alex Kim"),
            said(Some("U0A"), "Alex Kim"),
            said(Some("U0B"), "Alex Roy"),
            said(Some("U0C"), "Leo"),
            said(Some("U0A"), "Alex Kim"),
        ];
        name_people(
            &mut found,
            &known(&[("U0A", "alex"), ("U0B", "alex"), ("U0ME", "me")]),
            Some("U0ME"),
        );
        let names: Vec<_> = found.iter().map(|m| m.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "Alex Kim",
                "alex (Alex Kim)",
                "alex (Alex Roy)",
                "Leo",
                "alex (Alex Kim)"
            ]
        );
        // The same full name too, or no display name.
        let mut found = [said(Some("U0A"), "Alex"), said(Some("U0B"), "Alex")];
        name_people(&mut found, &HashMap::new(), None);
        assert_eq!(found[0].name, "Alex (U0A)");
        assert_eq!(found[1].name, "Alex (U0B)");
    }

    #[test]
    fn only_a_new_message_changes_what_was_seen() {
        let reacted = format!("{THREAD}\nReactions: eyes (2)");
        assert_eq!(seen(THREAD), seen(&reacted));
        let newer = format!("{THREAD}\nMessage TS: 1766355120.000300");
        assert_ne!(seen(THREAD), seen(&newer));
        assert_ne!(seen("no timestamps"), seen("no timestamps at all"));
    }
}
