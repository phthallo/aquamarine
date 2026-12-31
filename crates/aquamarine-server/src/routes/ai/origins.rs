//! What a task made from a connected service was made from: who sent the
//! message or mail, where and when, or which issue or pull request it is.
//!
//! Every part is read from the service's own answers. The model only names
//! the item in a change's `about` (`sources`), by the link or id that an
//! answer gave.
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use aquamarine_core::api::tasks::TaskSource;
use chrono::{DateTime, NaiveDateTime};
use regex::Regex;
use serde_json::{Map, Value};
use sqlx::types::Json;
use sqlx::{PgConnection, PgPool};
use url::Url;
use uuid::Uuid;

use super::actions::reply::{self, ChatMessage};
use super::sources::{self, By, Key};
use super::toolbox::Toolbox;
use super::written::Written;
use super::{catalog, mail, servers, slack_names};
use crate::changes::Changes;
use crate::task_source::{self, Host};
use crate::{ApiError, params, time};

/// The most items kept of one answer.
const KEPT: usize = 100;

/// An item of an answer, and what a change can name it by.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Origin {
    pub(super) names: Vec<Key>,
    pub(super) source: TaskSource,
}

fn of(service: &str) -> TaskSource {
    TaskSource {
        service: Some(service.to_string()),
        name: catalog::service(service).map_or(service, |s| s.name).into(),
        ..TaskSource::default()
    }
}

/// `source` with a date, unless it is still to come: nothing was sent then.
fn dated(source: TaskSource, kind: &str, at: Option<NaiveDateTime>) -> TaskSource {
    let at = at.filter(|at| *at <= time::now());
    TaskSource {
        date_kind: at.map(|_| kind.to_string()),
        date: at.map(task_source::time),
        ..source
    }
}

/// The items of `text`, the raw answer of `server` to a call with `args`.
pub(super) fn of_answer(
    server: &servers::Stored,
    args: &Map<String, Value>,
    text: &str,
    slack_host: Option<&str>,
) -> Vec<Origin> {
    let answer = || serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
    let mut found = Vec::new();
    match server.reached().map(|service| service.key) {
        Some("slack") => return of_slack(args, text, slack_host),
        Some("gmail") => {
            let answer = answer();
            let threads = match answer.get("messages") {
                Some(_) => std::slice::from_ref(&answer),
                None => answer["threads"].as_array().map_or(&[][..], Vec::as_slice),
            };
            found.extend(threads.iter().filter_map(of_mail));
        }
        Some("todoist") => {
            let answer = answer();
            let mut projects = HashMap::new();
            todoist_projects(&answer, &mut projects);
            each_object(&answer, &mut |object| {
                found.extend(of_todoist(object, &projects));
            });
        }
        Some(service) => each_object(&answer(), &mut |object| {
            found.extend(match service {
                "github" => of_github(object),
                _ => of_listed(service, object),
            });
        }),
        None => each_object(&answer(), &mut |object| {
            found.extend(of_other(server.name(), server.url(), object));
        }),
    }
    found.truncate(KEPT);
    found
}

/// Every object of an answer, an outer one before those in it.
fn each_object(answer: &Value, take: &mut impl FnMut(&Map<String, Value>)) {
    match answer {
        Value::Object(object) => {
            take(object);
            object.values().for_each(|value| each_object(value, take));
        }
        Value::Array(values) => values.iter().for_each(|value| each_object(value, take)),
        _ => {}
    }
}

/// When an object says that it was made.
fn made_at(object: &Map<String, Value>) -> Option<NaiveDateTime> {
    let fields = object.get("fields").and_then(Value::as_object);
    let names = [
        "created_at",
        "createdAt",
        "created_time",
        "created",
        "addedAt",
        "added_at",
    ];
    [Some(object), fields].into_iter().flatten().find_map(|o| {
        names.iter().find_map(|name| {
            let text = o.get(*name)?.as_str()?;
            DateTime::parse_from_rfc3339(text)
                .or_else(|_| DateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f%z"))
                .ok()
                .map(|at| at.naive_utc())
        })
    })
}

/// An issue or a pull request. A comment or a review links to its place in
/// one: that says which one it is, but its own time is not the item's.
pub(super) fn of_github(object: &Map<String, Value>) -> Option<Origin> {
    let link = object.get("html_url")?.as_str()?;
    let key = Key::of_link(link).filter(|key| key.service == "github")?;
    let url = Url::parse(link).ok()?;
    let path: Vec<&str> = url.path_segments()?.collect();
    let [owner, repo, page, number, ..] = path[..] else {
        return None;
    };
    let number: u64 = number.parse().ok()?;
    let itself = object.get("number").and_then(Value::as_u64) == Some(number);
    let page_url = format!("https://github.com/{owner}/{repo}/{page}/{number}");
    let source = TaskSource {
        url: task_source::address(&page_url, Host::Listed("github")),
        place: task_source::name(&format!("{owner}/{repo}")),
        kind: Some(
            if page == "pull" {
                "pull_request"
            } else {
                "issue"
            }
            .into(),
        ),
        number: Some(number),
        ..of("github")
    };
    // No tool of GitHub's server says when a review was asked for or an issue
    // was assigned.
    Some(Origin {
        names: vec![key],
        source: dated(source, "opened", made_at(object).filter(|_| itself)),
    })
}

/// A mail thread, by its newest message from someone else.
pub(super) fn of_mail(thread: &Value) -> Option<Origin> {
    let newest = mail::newest(thread)?;
    let url = mail::link(thread)
        .and_then(|url| task_source::address(&url, Host::Listed("gmail")))
        .unwrap_or_else(|| format!("https://mail.google.com/mail/#all/{}", newest.thread));
    let source = TaskSource {
        url: Some(url),
        person: task_source::name(newest.name.as_deref().unwrap_or(&newest.address)),
        subject: task_source::subject(&newest.subject),
        thread_id: Some(newest.thread.clone()),
        ..of("gmail")
    };
    // Without Gmail's own time there is only the one that the sender wrote.
    let source = match newest.arrived {
        Some(at) => dated(source, "received", Some(at)),
        None => dated(source, "sent", newest.at),
    };
    let mut names = vec![Key::mail(&newest.thread)];
    names.extend(sources::of_message(
        &newest.address,
        &newest.subject,
        &newest.body,
    ));
    Some(Origin { names, source })
}

/// Gives the task that `action` makes the name its person shows in Slack. An
/// answer only has their full name, which stays while this is looked up and
/// when it can't be told.
pub(super) fn slack_name(pool: &PgPool, action: Uuid) {
    let pool = pool.clone();
    tokio::spawn(async move {
        if let Err(error) = look_up_name(&pool, action).await {
            tracing::warn!(error = %error.body(), "the name of a task's person was not looked up");
        }
    });
}

async fn look_up_name(pool: &PgPool, action: Uuid) -> Result<(), ApiError> {
    // One at a time, so that the tasks of one person ask once.
    static ASKING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _asking = ASKING.lock().await;
    let mut conn = pool.acquire().await?;
    let unconfirmed: Option<(Uuid, Uuid, String, Option<String>)> = sqlx::query_as(
        "SELECT a.user_id, a.account_id, a.source ->> 'person_id', \
         (SELECT b.source ->> 'person' FROM ai_actions b WHERE b.user_id = a.user_id \
          AND b.account_id = a.account_id AND b.created_at > a.created_at - interval '1 day' \
          AND b.source ->> 'service' = 'slack' AND b.source -> 'person_id' = a.source -> 'person_id' \
          AND b.source ->> 'person' IS NOT NULL \
          AND COALESCE(b.source -> 'person_unconfirmed' <> 'true'::jsonb, true) \
          ORDER BY b.created_at DESC LIMIT 1) FROM ai_actions a WHERE a.id = $1 \
         AND a.source ->> 'service' = 'slack' AND a.source ->> 'person_id' IS NOT NULL \
         AND a.source -> 'person_unconfirmed' = 'true'::jsonb",
    )
    .bind(action)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((user, account, person, mut found)) = unconfirmed else {
        return Ok(());
    };
    let mut slack = Vec::new();
    if found.is_none() {
        let connected: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM remote_mcp_servers WHERE user_id = $1 AND enabled ORDER BY created_at, id",
        )
        .bind(user)
        .fetch_all(&mut *conn)
        .await?;
        for id in connected {
            let server = servers::load(&mut conn, id)
                .await?
                .map(|(server, _)| server);
            slack.extend(server.filter(|s| s.reached().is_some_and(|s| s.key == "slack")));
        }
    }
    drop(conn);
    for server in slack {
        found = slack_names::display_name(pool, &server, &person).await;
        if found.is_some() {
            break;
        }
    }
    match found {
        Some(name) => save_name(pool, user, account, &person, &name).await,
        None => Ok(()),
    }
}

/// Gives the member's tasks from the Slack user `person`, made or proposed,
/// the name that Slack shows, where they still have the full one.
pub(super) async fn save_name(
    pool: &PgPool,
    user: Uuid,
    account: Uuid,
    person: &str,
    name: &str,
) -> Result<(), ApiError> {
    let Some(name) = task_source::name(name) else {
        return Ok(());
    };
    let mut tx = pool.begin().await?;
    sqlx::query(
        "UPDATE ai_actions SET source = source - 'person_unconfirmed' \
         || jsonb_build_object('person', $4::text) WHERE user_id = $1 AND account_id = $2 \
         AND source ->> 'service' = 'slack' AND source ->> 'person_id' = $3 \
         AND source -> 'person_unconfirmed' = 'true'::jsonb",
    )
    .bind(user)
    .bind(account)
    .bind(person)
    .bind(&name)
    .execute(&mut *tx)
    .await?;
    // They are made by now when the run saves at once.
    let tasks: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE tasks t SET source = t.source - 'person_unconfirmed' \
         || jsonb_build_object('person', $4::text) FROM ai_actions a WHERE a.user_id = $1 \
         AND a.account_id = $2 AND a.source ->> 'person_id' = $3 AND a.tool = 'tasks_create' \
         AND a.status = 'applied' AND t.account_id = $2 AND t.id::text = a.result ->> 'id' \
         AND t.source ->> 'service' = 'slack' AND t.source ->> 'person_id' = $3 \
         AND t.source -> 'person_unconfirmed' = 'true'::jsonb RETURNING t.id",
    )
    .bind(user)
    .bind(account)
    .bind(person)
    .bind(&name)
    .fetch_all(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    changes.by_agent();
    for task in tasks {
        changes.updated("Task", task);
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

/// The hosts of the links that a Slack search gives with its messages. Anyone
/// can write such a line in a message, so they count only when all agree.
pub(super) fn hosts(text: &str) -> Vec<String> {
    static PERMALINK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?m)^\W*Permalink\W.*?https://([a-z0-9.-]+\.slack\.com)/archives/").unwrap()
    });
    PERMALINK
        .captures_iter(text)
        .map(|link| link[1].to_string())
        .collect()
}

/// Whether someone wrote lines in a message that look like the start of
/// another one. The service numbers each start but the first, `Reply 2 of 3`,
/// so a number twice, one too high, another total, or a second start without
/// a number is not its own. One written as the first reply of a message
/// without replies can't be told apart.
fn forged(text: &str) -> bool {
    static START: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:=== *(.*?) *===|--- *(.+?) *---)\s*$").unwrap());
    static NUMBER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(.*?)(\d+) of (\d+)$").unwrap());
    let (mut rule, mut plain) = (None, 0);
    let (mut seen, mut totals) = (HashSet::new(), HashMap::new());
    for line in text.lines() {
        if let Some(start) = START.captures(line) {
            rule = start.get(1).or(start.get(2)).map(|words| words.as_str());
        } else if ["From:", "Sender:", "User:", "Author:"]
            .iter()
            .any(|field| line.starts_with(field))
            && let Some(words) = rule.take()
        {
            match NUMBER.captures(words) {
                Some(n) => {
                    let (Ok(at), Ok(of)) = (n[2].parse::<u32>(), n[3].parse::<u32>()) else {
                        return true;
                    };
                    let kind = n[1].to_string();
                    let total = *totals.entry(kind.clone()).or_insert(of);
                    if at > of || total != of || !seen.insert((kind, at)) {
                        return true;
                    }
                }
                None => plain += 1,
            }
        }
    }
    plain > 1
}

/// The messages of a channel or thread that was read. `host` is that of the
/// workspace's own links.
fn of_slack(args: &Map<String, Value>, text: &str, host: Option<&str>) -> Vec<Origin> {
    let arg = |name: &str| args.get(name).map(params::to_s).unwrap_or_default();
    let (channel, thread) = (arg("channel_id"), arg("message_ts"));
    let read = reply::chat(text, &channel);
    if forged(&read.text) {
        return Vec::new();
    }
    // One timestamp with two authors: which one wrote it can't be told.
    let mut authors: HashMap<&str, HashSet<(Option<&str>, &str)>> = HashMap::new();
    for m in &read.messages {
        let author = (m.user.as_deref(), m.name.as_str());
        authors.entry(&m.id).or_default().insert(author);
    }
    let unsure = |id: &str| authors.get(id).is_some_and(|by| by.len() > 1);
    let direct = channel.starts_with('D')
        || read
            .channel
            .as_deref()
            .is_some_and(|name| name.starts_with("mpdm-"));
    let place = match direct {
        true => Some(task_source::DIRECT.to_string()),
        false => read
            .channel
            .as_deref()
            .and_then(|name| task_source::name(&format!("#{name}"))),
    };
    let of_message = |message: &ChatMessage| {
        if unsure(&message.id) {
            return None;
        }
        let key = Key::slack(&channel, &message.id)?;
        let within = Some(&thread).filter(|t| !t.is_empty() && **t != message.id);
        let url = host.and_then(|host| {
            let mut url = format!(
                "https://{host}/archives/{channel}/p{}",
                message.id.replace('.', "")
            );
            if let Some(thread) = within {
                url.push_str(&format!("?thread_ts={thread}&cid={channel}"));
            }
            task_source::address(&url, Host::Listed("slack"))
        });
        let person = task_source::name(&message.name);
        let source = TaskSource {
            url,
            person_unconfirmed: person.is_some(),
            person,
            person_id: message.user.clone(),
            place: place.clone(),
            channel_id: Some(channel.clone()),
            message_ts: Some(message.id.clone()),
            thread_id: within.cloned(),
            ..of("slack")
        };
        Some(Origin {
            names: vec![key],
            source: dated(source, "sent", sent_at(&message.id)),
        })
    };
    // The newest, when there are too many: they are listed last.
    let mut found: Vec<Origin> = read.messages.iter().filter_map(of_message).collect();
    found.drain(..found.len().saturating_sub(KEPT));
    found
}

/// Who wrote the message `id` of a channel or thread that was read, and its
/// words. `None` when the answer doesn't have it, or can't tell whose it is.
pub(super) fn said(channel: &str, id: &str, text: &str) -> Option<(String, String)> {
    let read = reply::chat(text, channel);
    if forged(&read.text) {
        return None;
    }
    let mut of = read.messages.into_iter().filter(|m| m.id == id);
    let message = of.next()?;
    of.next().is_none().then_some((message.name, message.text))
}

/// When the Slack message with this timestamp was sent.
fn sent_at(timestamp: &str) -> Option<NaiveDateTime> {
    let seconds = timestamp.split('.').next()?.parse().ok()?;
    DateTime::from_timestamp(seconds, 0).map(|at| at.naive_utc())
}

fn todoist_projects(answer: &Value, found: &mut HashMap<String, String>) {
    each_object(answer, &mut |object| {
        let listed = object.get("projects").and_then(Value::as_array);
        for project in listed.into_iter().flatten() {
            if let (Some(id), Some(name)) = (project["id"].as_str(), project["name"].as_str()) {
                found.insert(id.to_string(), name.to_string());
            }
        }
    });
}

/// A task of Todoist. A comment has an id and a text as well, but no priority.
fn of_todoist(object: &Map<String, Value>, projects: &HashMap<String, String>) -> Option<Origin> {
    let id = object.get("id")?.as_str()?;
    if !object.get("content")?.is_string() || !object.contains_key("priority") {
        return None;
    }
    let url = format!("https://app.todoist.com/app/task/{id}");
    let key = Key::of_link(&url)?;
    let project = object
        .get("projectId")
        .and_then(Value::as_str)
        .and_then(|id| projects.get(id).map(String::as_str))
        .or_else(|| object.get("projectName")?.as_str());
    let source = TaskSource {
        url: task_source::address(&url, Host::Listed("todoist")),
        place: project.and_then(task_source::name),
        ..of("todoist")
    };
    Some(Origin {
        // Its answers have the id alone.
        names: vec![key, Key::mail(id)],
        source: dated(source, "added", made_at(object)),
    })
}

const LINKS: [&str; 5] = ["html_url", "url", "permalink", "webUrl", "link"];

/// An issue or a page of another listed service, by its own link.
fn of_listed(service: &'static str, object: &Map<String, Value>) -> Option<Origin> {
    let (key, url) = LINKS.iter().find_map(|name| {
        let link = object.get(*name)?.as_str()?;
        let key = Key::of_link(link).filter(|key| key.service == service);
        let named = key.unwrap_or(linked(link)?);
        Some((named, task_source::address(link, Host::Listed(service))?))
    })?;
    // A comment links to its place in an issue, and its time is its own.
    let mut page = Url::parse(&url).ok()?;
    page.set_query(None);
    page.set_fragment(None);
    let comment = key.service == service
        && page.as_str() != url
        && Key::of_link(page.as_str()).as_ref() == Some(&key);
    let url = if comment { page.to_string() } else { url };
    let issue = matches!(service, "linear" | "atlassian") && key.service == service;
    // `studio/eng-12`
    let number = key.id.rsplit('/').next().filter(|_| issue);
    let source = TaskSource {
        url: Some(url),
        place: number.map(str::to_uppercase),
        ..of(service)
    };
    let kind = if issue { "opened" } else { "added" };
    Some(Origin {
        names: vec![key],
        source: dated(source, kind, made_at(object).filter(|_| !comment)),
    })
}

/// An item of a service that is not listed. Its address may be on a host of
/// someone else's: then the item is known by it, and it is not kept.
fn of_other(name: &str, server: &str, object: &Map<String, Value>) -> Option<Origin> {
    let link = LINKS
        .iter()
        .find_map(|name| object.get(*name)?.as_str().filter(|l| linked(l).is_some()))?;
    let source = TaskSource {
        name: task_source::name(name)?,
        url: task_source::address(link, Host::Beside(server)),
        ..TaskSource::default()
    };
    Some(Origin {
        names: vec![linked(link)?],
        source: dated(source, "added", made_at(object)),
    })
}

/// A page known only by its address.
fn linked(link: &str) -> Option<Key> {
    let url = Url::parse(link.trim()).ok()?;
    matches!(url.scheme(), "https" | "http").then(|| Key::new("link", url.to_string()))
}

/// Keeps what an answer said, for the tasks that the conversation makes. A
/// failure only means that a task has no source, so it never fails the read.
pub(super) async fn remember(conn: &mut PgConnection, by: By, found: Vec<Origin>) {
    for origin in found {
        if let Err(error) = keep(conn, by, origin).await {
            tracing::warn!("Where an item came from was not kept: {error}");
        }
    }
}

async fn keep(conn: &mut PgConnection, by: By, origin: Origin) -> Result<(), sqlx::Error> {
    for name in &origin.names {
        // A later answer can say less, such as a comment's. Two services that
        // are not listed can link one page: the parts of one don't go with
        // the name of the other.
        sqlx::query(
            "INSERT INTO ai_run_origins (ai_run_id, named, service, source, read_at) \
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (ai_run_id, named, service) DO UPDATE \
             SET source = ai_run_origins.source || EXCLUDED.source, read_at = EXCLUDED.read_at \
             WHERE ai_run_origins.source ->> 'name' = EXCLUDED.source ->> 'name'",
        )
        .bind(by.run)
        .bind(sources::hashed(by.user, name))
        .bind(origin.source.service.as_deref().unwrap_or(""))
        .bind(Json(&origin.source))
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// The keys that `text`, one of a change's `about`, can stand for.
fn named(text: &str) -> Vec<Key> {
    // A link into a Slack thread names one message of it.
    if let Some((message, _)) = sources::slack_message(text) {
        return vec![message];
    }
    let mut keys = vec![Key::of_link(text).unwrap_or_else(|| Key::mail(text))];
    keys.extend(linked(text));
    keys
}

/// What the task of a call with `args` is made from: the first item that the
/// model named and an answer of this conversation told of. A mail about an
/// issue gives way to the issue. `written` is what the person wrote.
pub(super) async fn find(
    conn: &mut PgConnection,
    by: By,
    args: &Map<String, Value>,
    written: Option<&Written>,
) -> Result<Option<TaskSource>, sqlx::Error> {
    let mut mail = None;
    for text in sources::in_order(args) {
        let keys = named(&text);
        let hashes: Vec<Vec<u8>> = keys.iter().map(|k| sources::hashed(by.user, k)).collect();
        let found: Vec<(String, Json<TaskSource>)> = sqlx::query_as(
            "SELECT service, source FROM ai_run_origins WHERE named = ANY($2) AND ai_run_id IN (\
             SELECT id FROM ai_runs WHERE conversation_id = \
              (SELECT conversation_id FROM ai_runs WHERE id = $1)) \
             ORDER BY service = 'gmail', service = '', read_at DESC LIMIT 1",
        )
        .bind(by.run)
        .bind(&hashes)
        .fetch_all(&mut *conn)
        .await?;
        let Some((service, Json(mut source))) = found.into_iter().next() else {
            continue;
        };
        // The model's link has no address to trust unless the person wrote it.
        if source.url.is_none() && service == "slack" {
            let link = written.and_then(|written| written.address(&text));
            source.url = link.and_then(|l| task_source::address(&l, Host::Listed("slack")));
        }
        match service == "gmail" {
            true => mail = mail.or(Some(source)),
            false => return Ok(Some(source)),
        }
    }
    Ok(mail)
}

/// The Slack messages named in `args` that no answer kept in this
/// conversation told of, each as the call that reads it. Slack lets nothing
/// of a search be kept, so what a search found is read once more.
pub(super) async fn unread_messages(
    conn: &mut PgConnection,
    by: By,
    args: &Map<String, Value>,
) -> Result<Vec<Map<String, Value>>, sqlx::Error> {
    let mut calls = Vec::new();
    for text in sources::in_order(args) {
        let Some((message, _)) = sources::slack_message(&text) else {
            continue;
        };
        let one = Map::from_iter([(sources::ABOUT.to_string(), Value::from(text.as_str()))]);
        if find(conn, by, &one, None).await?.is_some() {
            continue;
        }
        let thread = Key::of_link(&text).unwrap_or(message);
        if let Some((channel, thread)) = thread.id.split_once(':') {
            calls.push(Map::from_iter([
                ("channel_id".to_string(), Value::from(channel)),
                ("message_ts".to_string(), Value::from(thread)),
            ]));
        }
    }
    calls.dedup();
    calls.truncate(MOST_READ);
    Ok(calls)
}

/// The most threads read for one task.
const MOST_READ: usize = 2;

/// Keeps what the change `action` makes its task from.
pub(super) async fn set(
    conn: &mut PgConnection,
    action: Uuid,
    source: &TaskSource,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_actions SET source = $2 WHERE id = $1")
        .bind(action)
        .bind(Json(source))
        .execute(conn)
        .await?;
    Ok(())
}

/// Deletes what is kept of `user`'s disconnected service `name`, which is not
/// listed.
pub(super) async fn forget_unlisted(
    conn: &mut PgConnection,
    user: Uuid,
    name: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM ai_run_origins WHERE service = '' AND source ->> 'name' = $2 \
         AND ai_run_id IN (SELECT id FROM ai_runs WHERE user_id = $1)",
    )
    .bind(user)
    .bind(task_source::name(name))
    .execute(conn)
    .await?;
    Ok(())
}

/// Links the open tasks that the member of `run` made from a message and that
/// have no waiting reply to one that waits and answers the same message,
/// whichever run made either.
pub(super) async fn link_replies(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    static REPLY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new("__(slack_send_message|gmail_create_draft|github_comment|github_reply_to_review_comment)$")
            .unwrap()
    });
    let mut replies: Vec<(Uuid, String, Value)> = sqlx::query_as(
        "SELECT a.id, a.tool, a.arguments FROM ai_actions a JOIN ai_runs r ON r.id = $1 \
         AND a.user_id = r.user_id AND a.account_id = r.account_id \
         WHERE a.remote_mcp_server_id IS NOT NULL AND a.status = 'proposed' \
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.reply_action_id = a.id \
          AND t.status NOT IN ('done', 'wont_do')) ORDER BY a.created_at DESC, a.id",
    )
    .bind(run)
    .fetch_all(&mut *conn)
    .await?;
    replies.retain(|(_, tool, _)| REPLY.is_match(tool));
    if replies.is_empty() {
        return Ok(());
    }
    let tasks: Vec<(Uuid, Json<TaskSource>)> = sqlx::query_as(
        "SELECT t.id, t.source FROM tasks t JOIN ai_runs r ON r.id = $1 \
         AND t.account_id = r.account_id \
         WHERE t.source ->> 'service' IN ('slack', 'gmail', 'github') \
         AND t.status NOT IN ('done', 'wont_do') \
         AND COALESCE(t.assignee_id, r.user_id) = r.user_id \
         AND NOT EXISTS (SELECT 1 FROM ai_actions a WHERE a.id = t.reply_action_id \
          AND a.status = 'proposed') \
         AND EXISTS (SELECT 1 FROM ai_actions m WHERE m.user_id = r.user_id \
          AND m.account_id = r.account_id AND m.tool = 'tasks_create' AND m.status = 'applied' \
          AND m.result ->> 'id' = t.id::text) ORDER BY t.created_at, t.id",
    )
    .bind(run)
    .fetch_all(&mut *conn)
    .await?;
    for (task, Json(source)) in tasks {
        let reply = replies.iter().position(|(_, tool, arguments)| {
            REPLY
                .captures(tool)
                .is_some_and(|name| answers(&source, &name[1], arguments))
        });
        if let Some(at) = reply {
            sqlx::query("UPDATE tasks SET reply_action_id = $2 WHERE id = $1")
                .bind(task)
                .bind(replies.remove(at).0)
                .execute(&mut *conn)
                .await?;
        }
    }
    Ok(())
}

/// The replies to the message that a new call of `tool` with `arguments`
/// answers. A message gets one waiting draft.
pub(super) enum Waiting {
    /// These give way to the new one.
    Older(Vec<Uuid>),
    /// The member changed this one, or it may have been sent.
    Kept(Uuid),
}

/// Holds the member's drafts until the transaction ends, so that two runs
/// can't both find none.
pub(super) async fn waiting_replies(
    conn: &mut PgConnection,
    by: By,
    server: &servers::Stored,
    tool: &str,
    arguments: &Map<String, Value>,
) -> Result<Waiting, sqlx::Error> {
    let sends = server.reached().and_then(|service| service.sends);
    let Some(sends) = sends.filter(|sends| sends.tool == tool) else {
        return Ok(Waiting::Older(Vec::new()));
    };
    crate::routes::client_ids::xact_lock(conn, &format!("replies:{}", by.user)).await?;
    let place = |arguments: &Map<String, Value>| {
        let field = |key: &str| {
            let text = arguments.get(key).map(params::to_s).unwrap_or_default();
            text.trim().to_string()
        };
        let to = sends.chat.as_ref().map(|chat| field(chat.to));
        (to, field(sends.thread))
    };
    let new = place(arguments);
    type Reply = (Uuid, bool, Json<Map<String, Value>>, bool);
    let waiting: Vec<Reply> = sqlx::query_as(
        "SELECT a.id, a.drafted IS NOT NULL OR a.send_started_at IS NOT NULL, a.arguments, \
         EXISTS (SELECT 1 FROM tasks t WHERE t.reply_action_id = a.id) FROM ai_actions a \
         WHERE a.user_id = $1 AND a.account_id = $2 AND a.remote_mcp_server_id = $3 \
         AND a.status = 'proposed' AND split_part(a.tool, '__', 2) = $4 ORDER BY a.created_at, a.id",
    )
    .bind(by.user)
    .bind(by.account)
    .bind(server.id)
    .bind(tool)
    .fetch_all(conn)
    .await?;
    let mut older = Vec::new();
    for (id, used, Json(arguments), of_task) in waiting {
        // Outside a thread, only a task's reply is known to answer a message.
        if place(&arguments) != new || (new.1.is_empty() && !of_task) {
            continue;
        }
        if used {
            return Ok(Waiting::Kept(id));
        }
        older.push(id);
    }
    Ok(Waiting::Older(older))
}

/// Puts the reply `new` in the place of `older`, also on their tasks.
pub(super) async fn replace_replies(
    conn: &mut PgConnection,
    older: &[Uuid],
    new: Uuid,
) -> Result<(), sqlx::Error> {
    // The tasks first, as closing one takes them.
    sqlx::query("UPDATE tasks SET reply_action_id = $2 WHERE reply_action_id = ANY($1)")
        .bind(older)
        .bind(new)
        .execute(&mut *conn)
        .await?;
    sources::replace_replies(conn, older).await
}

/// What a run is told once it made a task from the message `source`: to draft
/// the answer, when the member lets it reply there.
pub(super) fn asks_for_reply(tools: &Toolbox, source: &TaskSource) -> Option<String> {
    let service = catalog::service(source.service.as_deref()?)?;
    let sends = service.sends?;
    let tool = tools.may_write(service.key, sends.tool)?;
    let thread = source.thread_id.as_ref();
    let to = match &sends.chat {
        Some(chat) => {
            let channel = source.channel_id.as_deref()?;
            let direct = source.place.as_deref() == Some(task_source::DIRECT);
            let thread = thread.or(source.message_ts.as_ref().filter(|_| !direct));
            let thread = thread.map(|ts| format!(", {} {ts}", sends.thread));
            format!("{} {channel}{}", chat.to, thread.unwrap_or_default())
        }
        None => format!("{} {}", sends.thread, thread?),
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || " .,_-".contains(c);
    to.chars().all(plain).then(|| {
        format!(
            " This task is from a message. Only if that message asks the user for an answer, and no reply to it \
             waits, also draft the reply now with {} ({to}); find_tools gives its arguments. State nothing that \
             neither the user nor something you read gives: leave a clear blank, such as [time], or ask the other \
             person. When that makes no useful reply, draft none.",
            tool.name
        )
    })
}

/// Whether a call of `tool` with `arguments` replies to what `source` is.
fn answers(source: &TaskSource, tool: &str, arguments: &Value) -> bool {
    let arg = |name: &str| arguments.get(name).map(params::to_s).unwrap_or_default();
    let is =
        |value: &Option<String>, sent: &str| !sent.is_empty() && value.as_deref() == Some(sent);
    match (source.service.as_deref(), tool) {
        (Some("slack"), "slack_send_message") => {
            let (to, thread) = (arg("channel_id"), arg("thread_ts"));
            let direct = source.place.as_deref() == Some(task_source::DIRECT);
            let there = is(&source.channel_id, &to) || (direct && is(&source.person_id, &to));
            there
                && match thread.is_empty() {
                    true => direct,
                    false => is(&source.message_ts, &thread) || is(&source.thread_id, &thread),
                }
        }
        (Some("gmail"), "gmail_create_draft") => is(&source.thread_id, &arg("threadId")),
        (Some("github"), "github_comment" | "github_reply_to_review_comment") => {
            let number = match tool {
                "github_comment" => arg("issue_number"),
                _ => arg("pullNumber"),
            };
            let place = format!("{}/{}", arg("owner"), arg("repo"));
            source.number.is_some_and(|n| n.to_string() == number)
                && source
                    .place
                    .as_deref()
                    .is_some_and(|p| p.eq_ignore_ascii_case(&place))
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const THREAD: &str = "=== THREAD ===\nChannel: #studio (C0STUDIO)\n\
        --- Message 1 of 2 ---\nFrom: Priya Prints (U0PRIYA)\nTime: 2025-12-21\n\
        Message TS: 1766350000.000100\nWhen do you need the files?\n\
        --- Reply 1 of 1 ---\nFrom: Mona Lee (U0MONA)\nMessage TS: 4102444800.000100\nSoon\n\
        https://studio.slack.com/archives/C0STUDIO/p1766350000000100";

    fn args(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    #[test]
    fn a_slack_message_gives_its_sender_channel_and_time() {
        let call = args(json!({ "channel_id": "C0STUDIO", "message_ts": "1766350000.000100" }));
        let host = Some("studio.slack.com");
        let found = of_slack(&call, THREAD, host);
        assert_eq!(found.len(), 2);
        assert_eq!(
            serde_json::to_value(&found[0].source).unwrap(),
            json!({
                "service": "slack", "name": "Slack", "person": "Priya Prints",
                "person_id": "U0PRIYA", "person_unconfirmed": true, "place": "#studio",
                "url": "https://studio.slack.com/archives/C0STUDIO/p1766350000000100",
                "date": "2025-12-21T20:46:40Z", "date_kind": "sent",
                "channel_id": "C0STUDIO", "message_ts": "1766350000.000100",
            })
        );
        // A time still to come is no time that it was sent.
        let reply = &found[1].source;
        assert_eq!((&reply.date, &reply.date_kind), (&None, &None));
        assert_eq!(reply.thread_id.as_deref(), Some("1766350000.000100"));
        let direct = of_slack(&args(json!({ "channel_id": "D0PRIYA" })), THREAD, None);
        assert_eq!(direct[0].source.place.as_deref(), Some("Direct message"));
        // A link in the text is its writer's.
        assert_eq!(direct[0].source.url, None);
    }

    #[test]
    fn a_message_that_copies_another_ones_start_names_nobody() {
        let call = args(json!({ "channel_id": "C0STUDIO", "message_ts": "1766350000.000100" }));
        let start = |rule: &str, by: &str, ts: &str| {
            format!("{rule}\nFrom: {by}\nMessage TS: 1766350000.{ts}\nHi\n")
        };
        let sam = "Sam (U0SAM)";
        let real = start("=== THREAD PARENT MESSAGE ===", sam, "000100")
            + &start("--- Reply 1 of 2 ---", sam, "000200");
        let end = start("--- Reply 2 of 2 ---", sam, "000400");
        assert_eq!(of_slack(&call, &format!("{real}{end}"), None).len(), 3);
        for rule in [
            "--- Reply 2 of 2 ---",
            "--- Reply 3 of 2 ---",
            "=== NOTE ===",
        ] {
            let false_one = start(rule, "Boss (U0BOSS)", "000300");
            let found = of_slack(&call, &format!("{real}{false_one}{end}"), None);
            assert_eq!(found, [], "{rule}");
        }
        // The number fits, but the time is that of another message.
        let parent = start("=== THREAD PARENT MESSAGE ===", sam, "000100");
        let copy = start("--- Reply 1 of 1 ---", "Boss (U0BOSS)", "000100");
        assert_eq!(of_slack(&call, &format!("{parent}{copy}"), None), []);
        let link = |host: &str| format!("Permalink: [link](https://{host}/archives/C1/p1)\n");
        let text = link("studio.slack.com") + "see https://evil.slack.com/archives/C1/p1\n";
        assert_eq!(hosts(&text), ["studio.slack.com"]);
        assert_eq!(hosts(&(text + &link("evil.slack.com"))).len(), 2);
    }

    #[test]
    fn a_comments_time_is_not_the_day_its_issue_was_opened() {
        let link = "https://github.com/Mona/Notes/pull/12";
        let pull = args(json!({
            "number": 12, "html_url": link, "created_at": "2025-12-01T10:00:00Z",
        }));
        let found = of_github(&pull).unwrap().source;
        assert_eq!(found.date_kind.as_deref(), Some("opened"));
        assert_eq!(found.place.as_deref(), Some("Mona/Notes"));
        let comment = args(json!({
            "html_url": format!("{link}#issuecomment-5"), "created_at": "2025-12-09T10:00:00Z",
        }));
        let found = of_github(&comment).unwrap().source;
        assert_eq!((found.date, found.url.as_deref()), (None, Some(link)));
        let link = "https://linear.app/studio/issue/ENG-5";
        let comment = args(json!({
            "url": format!("{link}#comment-5"), "createdAt": "2025-12-09T10:00:00Z",
        }));
        let found = of_listed("linear", &comment).unwrap().source;
        assert_eq!((found.date, found.url.as_deref()), (None, Some(link)));
    }

    #[test]
    fn an_item_of_an_unlisted_service_keeps_only_its_own_address() {
        let item = |url: &str| args(json!({ "url": url, "created_at": "2025-12-01T10:00:00Z" }));
        let of = |url: &str| of_other("Tracker", "https://mcp.example.com/mcp", &item(url));
        let own = of("https://example.com/items/4").unwrap().source;
        assert_eq!(own.url.as_deref(), Some("https://example.com/items/4"));
        assert_eq!(own.name, "Tracker");
        let other = of("https://elsewhere.test/4").unwrap().source;
        assert_eq!((other.url, other.name.as_str()), (None, "Tracker"));
        assert_eq!(of("not a link"), None);
    }

    #[test]
    fn a_reply_answers_the_message_the_task_is_from() {
        let slack = TaskSource {
            channel_id: Some("C1".into()),
            message_ts: Some("2.1".into()),
            thread_id: Some("1.1".into()),
            ..of("slack")
        };
        let send =
            |thread: &str| json!({ "channel_id": "C1", "thread_ts": thread, "message": "a" });
        assert!(answers(&slack, "slack_send_message", &send("1.1")));
        assert!(!answers(&slack, "slack_send_message", &send("9.1")));
        assert!(!answers(&slack, "slack_send_message", &send("")));
        let issue = TaskSource {
            place: Some("Mona/Notes".into()),
            number: Some(12),
            ..of("github")
        };
        let comment = |n: u64| json!({ "owner": "mona", "repo": "notes", "issue_number": n });
        assert!(answers(&issue, "github_comment", &comment(12)));
        assert!(!answers(&issue, "github_comment", &comment(13)));
    }
}
