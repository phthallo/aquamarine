//! Which thing in a connected service a link or a mail is about, so that a
//! GitHub mention and GitHub's mail about it count as one.
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD_NO_PAD, URL_SAFE_NO_PAD};
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use hmac::{Hmac, Mac};
use regex::Regex;
use serde_json::{Map, Value, json};
use sha2::Sha256;
use sqlx::{Connection, PgConnection, PgPool};
use url::Url;
use uuid::Uuid;

use super::actions::Action;
use super::actions::reply::sent_at;
use super::toolbox::Tool;
use super::{catalog, mail, service_jobs, workspace};
use crate::verifier::signing_key;
use crate::{params, time};

/// One issue, thread, page, task or event of a service.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct Key {
    /// The service's key in the catalog, or `google_calendar`.
    pub(super) service: &'static str,
    pub(super) id: String,
}

impl Key {
    pub(super) fn new(service: &'static str, id: impl Into<String>) -> Self {
        Self {
            service,
            id: id.into(),
        }
    }

    pub(super) fn mail(thread: &str) -> Self {
        Self::new("gmail", thread)
    }

    /// The item an address names. `None` for any other page.
    pub(super) fn of_link(link: &str) -> Option<Self> {
        let url = Url::parse(link.trim()).ok()?;
        if !matches!(url.scheme(), "https" | "http") {
            return None;
        }
        let host = url.host_str()?.to_ascii_lowercase();
        let host = host.strip_prefix("www.").unwrap_or(&host);
        let path: Vec<&str> = url.path_segments()?.filter(|s| !s.is_empty()).collect();
        let query = |name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        let below = |domain: &str| {
            host.strip_suffix(domain)
                .and_then(|site| site.strip_suffix('.'))
                .filter(|site| !site.is_empty())
        };
        if host == "github.com" {
            let [owner, repo, "issues" | "pull", number, ..] = path[..] else {
                return None;
            };
            return github(owner, repo, number);
        }
        if below("slack.com").is_some() {
            let ["archives", channel, message, ..] = path[..] else {
                return None;
            };
            let thread = match query("thread_ts") {
                Some(thread) => thread,
                None => timestamp(message)?,
            };
            return Self::slack(channel, &thread);
        }
        if host == "linear.app" {
            let [site, "issue", issue, ..] = path[..] else {
                return None;
            };
            return tracked("linear", site, issue);
        }
        if let Some(site) = below("atlassian.net") {
            let issue = match (query("selectedIssue"), &path[..]) {
                (Some(issue), _) => issue,
                (None, ["browse", issue, ..]) => issue.to_string(),
                _ => return None,
            };
            return tracked("atlassian", site, &issue);
        }
        if host == "notion.so" || below("notion.site").is_some() {
            // `p` is the page open over the one the path names.
            let page = query("p").or_else(|| path.last().map(ToString::to_string))?;
            let page = page.replace('-', "").to_ascii_lowercase();
            let id = page.get(page.len().checked_sub(32)?..)?;
            return id
                .bytes()
                .all(|b| b.is_ascii_hexdigit())
                .then(|| Self::new("notion", id));
        }
        if host == "todoist.com" || host == "app.todoist.com" {
            let id = match path[..] {
                ["showTask"] => query("id")?,
                ["app", "task", task, ..] => task.rsplit('-').next()?.to_string(),
                _ => return None,
            };
            return plain(&id, ID).then(|| Self::new("todoist", id));
        }
        if host == "calendar.google.com"
            || (host == "google.com" && path.first() == Some(&"calendar"))
        {
            let event = query("eid").or_else(|| {
                let at = path.iter().position(|part| *part == "eventedit")?;
                path.get(at + 1).map(ToString::to_string)
            })?;
            let event = event.trim_end_matches('=');
            let clear = URL_SAFE_NO_PAD
                .decode(event)
                .or_else(|_| STANDARD_NO_PAD.decode(event))
                .ok()?;
            let clear = String::from_utf8(clear).ok()?;
            return Self::event(clear.split(' ').next()?);
        }
        if host == "mail.google.com" {
            let thread = url.fragment()?.rsplit('/').next()?;
            return (thread.len() >= 16 && plain(thread, ID)).then(|| Self::mail(thread));
        }
        None
    }

    /// A message's thread, or the message itself when it started none.
    pub(super) fn slack(channel: &str, thread: &str) -> Option<Self> {
        let (seconds, rest) = thread.split_once('.')?;
        (plain(channel, ID) && number(seconds) && number(rest))
            .then(|| Self::new("slack", format!("{channel}:{thread}")))
    }

    /// One occurrence of a repeating event has an id of its own, which ends
    /// in its first start.
    pub(super) fn event(id: &str) -> Option<Self> {
        plain(id, EVENT).then(|| Self::new("google_calendar", id))
    }
}

/// The most characters of a GitHub owner and repository, of a label in a
/// host name, which a Jira site is, and of a Google Calendar event's id.
const OWNER: usize = 39;
const REPOSITORY: usize = 100;
const SITE: usize = 63;
const EVENT: usize = 1_024;
/// More than any other id or number of these services has.
const ID: usize = 64;
const DIGITS: usize = 20;

/// The timestamp in the last part of a Slack message's link, `p` and its
/// digits.
fn timestamp(part: &str) -> Option<String> {
    let digits = part.strip_prefix('p').filter(|d| number(d))?;
    let at = digits.len().checked_sub(6).filter(|at| *at > 0)?;
    Some(format!("{}.{}", &digits[..at], &digits[at..]))
}

/// The one Slack message that a link names, also inside a thread, and when
/// it was sent.
pub(super) fn slack_message(link: &str) -> Option<(Key, NaiveDateTime)> {
    Key::of_link(link).filter(|key| key.service == "slack")?;
    let url = Url::parse(link.trim()).ok()?;
    let mut path = url.path_segments()?.filter(|s| !s.is_empty()).skip(1);
    let (channel, sent) = (path.next()?, timestamp(path.next()?)?);
    let (seconds, micros) = sent.split_once('.')?;
    let nanos = micros.parse::<u32>().ok()? * 1_000;
    let at = DateTime::from_timestamp(seconds.parse().ok()?, nanos)?.naive_utc();
    Some((Key::slack(channel, &sent)?, at))
}

fn number(text: &str) -> bool {
    (1..=DIGITS).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}

fn plain(id: &str, most: usize) -> bool {
    (1..=most).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn named(name: &str, most: usize) -> bool {
    (1..=most).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn github(owner: &str, repo: &str, issue: &str) -> Option<Key> {
    (named(owner, OWNER) && named(repo, REPOSITORY) && number(issue)).then(|| {
        Key::new(
            "github",
            format!("{owner}/{repo}#{issue}").to_ascii_lowercase(),
        )
    })
}

/// An issue such as ENG-12 of one Linear workspace or Jira site.
fn tracked(service: &'static str, site: &str, issue: &str) -> Option<Key> {
    let (team, count) = issue.rsplit_once('-')?;
    (named(site, SITE) && plain(team, ID) && number(count))
        .then(|| Key::new(service, format!("{site}/{issue}").to_ascii_lowercase()))
}

/// The service that sends mail from `address`. Gmail checks that a mail's
/// sender owns the domain; the name beside the address can say anything.
fn sender(address: &str) -> Option<&'static str> {
    let (name, domain) = address.rsplit_once('@')?;
    let domain = domain.to_ascii_lowercase();
    Some(match domain.as_str() {
        "github.com" => "github",
        "slack.com" => "slack",
        "linear.app" => "linear",
        "atlassian.net" => "atlassian",
        "mail.notion.so" | "notion.so" => "notion",
        "todoist.com" | "doist.com" => "todoist",
        "google.com" if name.eq_ignore_ascii_case("calendar-notification") => "google_calendar",
        _ if domain.ends_with(".atlassian.net") => "atlassian",
        _ => return None,
    })
}

/// The item that a message from `address` is about, when the service of that
/// item sent it. Anyone else's link to the same item gives nothing, so that
/// nobody can pass a mail off as one already handled.
pub(super) fn of_message(address: &str, subject: &str, body: &str) -> Option<Key> {
    let service = sender(address)?;
    if service == "github" {
        return github_mail(subject, body);
    }
    let mut keys = links(body).filter(|key| key.service == service);
    // A mail that links several items doesn't say which one it is about.
    let first = keys.next()?;
    keys.all(|key| key == first).then_some(first)
}

/// What a mail from GitHub is about: the page that its footer names, below
/// everything its writer can type. A release, discussion or commit has no
/// key. A search gives no body, so there the subject has to do.
fn github_mail(subject: &str, body: &str) -> Option<Key> {
    static FOOTER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?im)^--\s*\n(?:Reply to this email directly or )?view it on GitHub:\s*(https://\S+)",
        )
        .unwrap()
    });
    match FOOTER.captures_iter(body).last() {
        Some(footer) => Key::of_link(&footer[1]),
        None => github_subject(subject),
    }
}

/// `[owner/repo] Title (PR #12)`. The title is a stranger's; both ends of
/// the subject are GitHub's. A release's subject ends in its name instead.
fn github_subject(subject: &str) -> Option<Key> {
    static SUBJECT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:Re: )?\[([^/\]\s]+)/([^/\]\s]+)\] (.*)\((?:PR|Issue) #(\d+)\)$").unwrap()
    });
    static RELEASE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(?:Release|Pre-release) \S+ - ").unwrap());
    let parts = SUBJECT.captures(subject.trim())?;
    (!RELEASE.is_match(&parts[3]))
        .then(|| github(&parts[1], &parts[2], &parts[4]))
        .flatten()
}

/// The items `text` links, in order.
fn links(text: &str) -> impl Iterator<Item = Key> {
    static LINK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"https?://[^\s<>"'()\[\]]+"#).unwrap());
    LINK.find_iter(text)
        .filter_map(|link| Key::of_link(link.as_str().trim_end_matches(['.', ',', ';', ':', '!'])))
}

/// What one read of a service says about an item.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Report {
    /// The ids of the one item. Each names it in a later call.
    keys: Vec<Key>,
    /// An event that a mail links. Anyone can send such a mail, so it only
    /// tells whether the event is on the calendar already.
    invited: Option<Key>,
    /// The key of the service that was read.
    reporter: &'static str,
    /// When something last happened to it, if the answer says.
    at: Option<NaiveDateTime>,
}

impl Report {
    pub(super) fn new(reporter: &'static str, keys: Vec<Key>, at: Option<NaiveDateTime>) -> Self {
        Self {
            keys,
            invited: None,
            reporter,
            at,
        }
    }

    pub(super) fn keys(&self) -> &[Key] {
        &self.keys
    }
}

/// The most items kept of one answer.
const KEPT: usize = 100;

/// The items that `text`, the raw answer of `service` to a call with `args`,
/// is about.
pub(super) fn of_answer(
    service: &'static str,
    args: &Map<String, Value>,
    text: &str,
) -> Vec<Report> {
    let mut found: Vec<Report> = Vec::new();
    let answer = serde_json::from_str::<Value>(text).unwrap_or(Value::Null);
    if service == "gmail" {
        let threads = match answer.get("messages") {
            Some(_) => std::slice::from_ref(&answer),
            None => answer["threads"].as_array().map_or(&[][..], Vec::as_slice),
        };
        found.extend(threads.iter().filter_map(of_thread));
    } else {
        items(service, &answer, &mut found);
        if let Some(key) = of_arguments(service, args) {
            found.push(Report {
                keys: vec![key],
                invited: None,
                reporter: service,
                at: match service {
                    "slack" => sent_at(text).max(),
                    _ => newest(&answer),
                },
            });
        }
    }
    let method = args.get("method").and_then(Value::as_str).unwrap_or("");
    if service == "github" && !method.contains("comments") && !method.contains("reviews") {
        // With no time in it, such as a list of changed files, it says
        // nothing about when something happened.
        for report in &mut found {
            report.at.get_or_insert_default();
        }
    }
    found.truncate(KEPT);
    found
}

/// The item that a call's own arguments name.
fn of_arguments(service: &str, args: &Map<String, Value>) -> Option<Key> {
    let arg = |names: &[&str]| {
        names
            .iter()
            .find_map(|name| args.get(*name))
            .map(params::to_s)
            .unwrap_or_default()
    };
    match service {
        "github" => github(
            &arg(&["owner"]),
            &arg(&["repo"]),
            &arg(&["issue_number", "pullNumber"]),
        ),
        "slack" => Key::slack(&arg(&["channel_id"]), &arg(&["message_ts", "thread_ts"])),
        "gmail" => Some(arg(&["threadId"]))
            .filter(|thread| !thread.is_empty())
            .map(|thread| Key::mail(&thread)),
        _ => None,
    }
}

const LINKS: [&str; 5] = ["html_url", "url", "permalink", "webUrl", "link"];
const TIMES: [&str; 5] = [
    "updated_at",
    "updatedAt",
    "last_edited_time",
    "updated",
    "created_at",
];

/// Jira keeps an issue's times in its `fields`, and writes their offset
/// without a colon.
fn time_of(object: &Map<String, Value>) -> Option<NaiveDateTime> {
    let fields = object.get("fields").and_then(Value::as_object);
    [Some(object), fields]
        .into_iter()
        .flatten()
        .find_map(|object| {
            TIMES.iter().find_map(|name| {
                let text = object.get(*name)?.as_str()?;
                DateTime::parse_from_rfc3339(text)
                    .or_else(|_| DateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f%z"))
                    .ok()
            })
        })
        .map(|at| at.naive_utc())
}

/// The newest time in an answer about one item, its comments included.
fn newest(answer: &Value) -> Option<NaiveDateTime> {
    match answer {
        Value::Object(object) => object
            .values()
            .filter_map(newest)
            .chain(time_of(object))
            .max(),
        Value::Array(values) => values.iter().filter_map(newest).max(),
        _ => None,
    }
}

/// The objects of an answer whose own link is an item of the service that
/// was read. A link inside a text is somebody's words and gives nothing.
fn items(service: &'static str, answer: &Value, found: &mut Vec<Report>) {
    match answer {
        Value::Object(object) => {
            let key = LINKS
                .iter()
                .find_map(|name| Key::of_link(object.get(*name)?.as_str()?))
                .filter(|key| key.service == service);
            if let Some(key) = key {
                found.push(Report {
                    keys: vec![key],
                    invited: None,
                    reporter: service,
                    at: time_of(object),
                });
            }
            object.values().for_each(|v| items(service, v, found));
        }
        Value::Array(values) => values.iter().for_each(|v| items(service, v, found)),
        _ => {}
    }
}

/// A mail thread, which is also about the item that its newest message names
/// when a service sent it. The message's own key comes last: it tells a later
/// read that nothing came since, also when the date can't.
pub(super) fn of_thread(thread: &Value) -> Option<Report> {
    let newest = mail::newest(thread)?;
    let mut keys = vec![Key::mail(&newest.thread)];
    keys.extend(of_message(&newest.address, &newest.subject, &newest.body));
    keys.extend(newest.message.as_deref().map(message));
    let invited = links(&newest.body)
        .find(|key| key.service == crate::integrations::google::KEY && !keys.contains(key));
    Some(Report {
        keys,
        invited,
        reporter: "gmail",
        // Its sender can write any date. One still to come says nothing, and
        // as the time of the read it would make the mail new in each run.
        at: newest
            .at
            .filter(|at| *at <= time::now() + MAIL_DELAY)
            .or(newest.arrived),
    })
}

/// One mail, whatever thread it is in.
pub(super) fn message(id: &str) -> Key {
    Key::new("gmail", format!("message:{id}"))
}

/// A key as it is stored: nobody can read the repository or the thread from
/// it, or see that two members have the same one.
pub(super) fn hashed(user: Uuid, key: &Key) -> Vec<u8> {
    static KEY: LazyLock<[u8; 32]> = LazyLock::new(|| signing_key("handled items"));
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&*KEY).expect("any key length");
    mac.update(user.as_bytes());
    mac.update(key.service.as_bytes());
    mac.update(b"\0");
    mac.update(key.id.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

/// The workspace's own copy of a synced item.
async fn synced(
    conn: &mut PgConnection,
    account: Uuid,
    key: &Key,
) -> Result<Option<(String, Uuid)>, sqlx::Error> {
    let external = match key.service {
        "todoist" => format!("item:{}", key.id),
        "google_calendar" | "slack" => key.id.clone(),
        _ => return Ok(None),
    };
    sqlx::query_as(
        "SELECT l.record_type, l.record_id FROM sync_links l \
         JOIN connections c ON c.id = l.connection_id \
         WHERE l.account_id = $1 AND c.provider = $2 AND l.external_id = $3 LIMIT 1",
    )
    .bind(account)
    .bind(key.service)
    .bind(external)
    .fetch_optional(conn)
    .await
}

/// The run that reads or changes something, its member and their workspace.
#[derive(Clone, Copy)]
pub(super) struct By {
    pub(super) run: Uuid,
    pub(super) user: Uuid,
    pub(super) account: Uuid,
}

/// Keeps what a read was about. A failure only means that a later repeat is
/// not noticed, so it never fails the read.
pub(super) async fn remember(conn: &mut PgConnection, by: By, found: Vec<Report>) {
    for report in found {
        if let Err(error) = keep(conn, by, report).await {
            tracing::warn!("The source of a read was not kept: {error}");
        }
    }
}

async fn keep(conn: &mut PgConnection, by: By, report: Report) -> Result<(), sqlx::Error> {
    let mut copy = None;
    for key in report.invited.iter().chain(&report.keys) {
        if copy.is_none() {
            copy = synced(conn, by.account, key).await?;
        }
    }
    let (record_type, record_id) = copy.unzip();
    let now = time::now();
    for named in &report.keys {
        for key in &report.keys {
            // GREATEST leaves out a time that is not known.
            sqlx::query(
                "INSERT INTO ai_run_sources (ai_run_id, named, key, service, reporter, \
                 activity_at, record_type, record_id, read_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) \
                 ON CONFLICT (ai_run_id, named, key, reporter) DO UPDATE SET \
                 activity_at = GREATEST(ai_run_sources.activity_at, EXCLUDED.activity_at), \
                 read_at = EXCLUDED.read_at, \
                 record_type = COALESCE(EXCLUDED.record_type, ai_run_sources.record_type), \
                 record_id = COALESCE(EXCLUDED.record_id, ai_run_sources.record_id)",
            )
            .bind(by.run)
            .bind(hashed(by.user, named))
            .bind(hashed(by.user, key))
            .bind(key.service)
            .bind(report.reporter)
            // A mail's own date can be a little ahead.
            .bind(report.at.map(|at| at.min(now)))
            .bind(&record_type)
            .bind(record_id)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// Which of `keys` "What's new" gave earlier runs of `workflow`, by hash:
/// `true` for a run that ended well. Of a run that broke that is only what it
/// made a change about, as the change is still there.
pub(super) async fn given(
    conn: &mut PgConnection,
    by: By,
    workflow: Uuid,
    keys: &[&Key],
) -> Result<HashMap<Vec<u8>, bool>, sqlx::Error> {
    let hashes: Vec<Vec<u8>> = keys.iter().map(|key| hashed(by.user, key)).collect();
    let given: Vec<(Vec<u8>, bool)> = sqlx::query_as(
        "SELECT key, bool_or(well) FROM (\
          SELECT key, true AS well FROM workflow_given WHERE workflow_id = $1 \
          UNION ALL SELECT h.key, false FROM handled_items h \
          JOIN ai_actions a ON a.id = h.ai_action_id JOIN ai_runs r ON r.id = a.ai_run_id \
          WHERE r.workflow_id = $1 AND r.id <> $2 AND r.status <> 'done' \
          AND NOT r.context ? 'replay' AND a.status NOT IN ('failed', 'replaced')) AS known \
         WHERE key = ANY($3) GROUP BY key",
    )
    .bind(workflow)
    .bind(by.run)
    .bind(&hashes)
    .fetch_all(conn)
    .await?;
    Ok(given.into_iter().collect())
}

/// What a change makes: a task and a notification about one item are not
/// repeats of each other.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Kind {
    Task,
    Event,
    Notice,
    Reply,
}

impl Kind {
    pub(super) fn of(tool: &Tool) -> Option<Self> {
        if tool.extension.is_some() {
            return None;
        }
        let Some(server) = &tool.server else {
            return Some(match tool.name.as_str() {
                "tasks_create" => Self::Task,
                "events_create" => Self::Event,
                workspace::NOTIFY_ME => Self::Notice,
                _ => return None,
            });
        };
        let replies = matches!(
            (server.reached()?.key, tool.remote_name.as_deref()?),
            ("gmail", "gmail_create_draft")
                | (
                    "github",
                    "github_comment" | "github_reply_to_review_comment"
                )
        );
        replies.then_some(Self::Reply)
    }

    fn name(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::Event => "event",
            Self::Notice => "notice",
            Self::Reply => "reply",
        }
    }

    /// The type of the synced record that this kind of change would repeat.
    fn record(self) -> Option<&'static str> {
        match self {
            Self::Task => Some("Task"),
            Self::Event => Some("CalendarEvent"),
            Self::Notice | Self::Reply => None,
        }
    }

    /// Where what it makes is stored. A reply makes no record here.
    fn table(self) -> Option<&'static str> {
        match self {
            Self::Task => Some("tasks"),
            Self::Event => Some("calendar_events"),
            Self::Notice => Some("notifications"),
            Self::Reply => None,
        }
    }
}

/// The argument in which the model names what a change is about. It is taken
/// out before the change is saved.
pub(super) const ABOUT: &str = "about";

pub(super) fn about_schema() -> Value {
    json!({
        "type": "array",
        "maxItems": NAMED,
        "items": { "type": "string" },
        "description": "Pass it whenever this comes from a connected service, so the person doesn't get the same item twice: the link of the issue, message, page or event, or the id of the mail thread, as a tool of this run gave it. If two services told you about one item, make one change and name both. Leave it out of a reminder the person asked to get again and again, and of a digest of many items.",
    })
}

/// The most items one change can name.
const NAMED: usize = 10;

/// One key of an item, as a read of this conversation gave it.
#[derive(sqlx::FromRow)]
struct Named {
    key: Vec<u8>,
    service: String,
    reporter: String,
    /// When it was read, if no answer said when something happened.
    activity_at: NaiveDateTime,
    /// Whether an answer said so.
    dated: bool,
    record_type: Option<String>,
    record_id: Option<Uuid>,
    /// Up to when a change about it deals with it, if that is not
    /// `activity_at`.
    #[sqlx(default)]
    until: Option<NaiveDateTime>,
}

/// What a change is about.
#[derive(Default)]
pub(super) struct About {
    /// The keys of each item.
    items: Vec<Vec<Named>>,
    /// What it also names although no read gave it.
    unread: Vec<Unread>,
    /// Whether [`check`] found something new about an item.
    pub(super) news: bool,
}

struct Unread {
    key: Vec<u8>,
    service: &'static str,
    /// The type and id of the workspace's own copy.
    copy: Option<(String, Uuid)>,
}

impl About {
    pub(super) fn keys(&self) -> impl Iterator<Item = &[u8]> {
        self.items
            .iter()
            .flatten()
            .map(|named| named.key.as_slice())
    }

    fn all_keys(&self) -> Vec<&[u8]> {
        let unread = self.unread.iter().map(|unread| unread.key.as_slice());
        self.keys().chain(unread).collect()
    }

    /// The services whose tools told of the items.
    pub(super) fn reporters(&self) -> BTreeSet<&str> {
        let read = self.items.iter().flatten();
        read.map(|named| named.reporter.as_str()).collect()
    }

    /// The services that told of the items a read gave, then those they are of.
    pub(super) fn services(&self) -> Vec<String> {
        let read = || self.items.iter().flatten();
        let mut names: Vec<String> = Vec::new();
        for name in read()
            .map(|named| &named.reporter)
            .chain(read().map(|named| &named.service))
        {
            if !names.contains(name) {
                names.push(name.clone());
            }
        }
        names
    }

    /// An issue and the mail about it are one item, also when both are named.
    fn add(&mut self, mut item: Vec<Named>) {
        for known in std::mem::take(&mut self.items) {
            match known.iter().any(|a| item.iter().any(|b| a.key == b.key)) {
                true => item.extend(known),
                false => self.items.push(known),
            }
        }
        self.items.push(item);
    }
}

/// The items a change is about: what the model named, or the thread that a
/// reply answers. Only what a tool of this conversation read counts, so a
/// text can't pass a new thing off as a known one.
pub(super) async fn about(
    conn: &mut PgConnection,
    by: By,
    service: Option<&str>,
    args: &Map<String, Value>,
) -> Result<About, sqlx::Error> {
    let mut about = About::default();
    let keys: Vec<(Key, Option<(Key, NaiveDateTime)>)> = match service {
        Some(service) => of_arguments(service, args)
            .into_iter()
            .map(|key| (key, None))
            .collect(),
        None => named_in(args)
            .iter()
            .map(|text| {
                let key = Key::of_link(text).unwrap_or_else(|| Key::mail(text));
                (key, slack_message(text))
            })
            .collect(),
    };
    for (key, message) in keys {
        let mut found: Vec<Named> = sqlx::query_as(
            "SELECT s.key, s.service, s.reporter, \
             COALESCE(MAX(s.activity_at), MAX(s.read_at)) AS activity_at, \
             COUNT(s.activity_at) > 0 AS dated, \
             MAX(s.record_type) AS record_type, (array_agg(s.record_id) \
              FILTER (WHERE s.record_id IS NOT NULL))[1] AS record_id \
             FROM ai_run_sources s WHERE s.named = $2 AND s.ai_run_id IN (\
              SELECT id FROM ai_runs WHERE conversation_id = \
               (SELECT conversation_id FROM ai_runs WHERE id = $1)) \
             GROUP BY s.key, s.service, s.reporter",
        )
        .bind(by.run)
        .bind(hashed(by.user, &key))
        .fetch_all(&mut *conn)
        .await?;
        // Nothing of a Slack search is kept, and a channel's messages have no
        // link of their own, so the message is known by the link that the
        // model named, once Slack was read. It is one item, whatever else is
        // in its thread.
        let read = match &message {
            Some(_) => read_slack(conn, by).await?,
            None => None,
        };
        if let Some((message, at)) = message
            && (!found.is_empty() || read.is_some())
        {
            // The thread's key is that of the message it starts with, and
            // would hide a reply or put it in that one's place.
            let reply = message != key;
            if reply && read.is_some() {
                found.clear();
            }
            let copy = synced(conn, by.account, &message).await?;
            let (record_type, record_id) = copy.unzip();
            let now = time::now();
            found.push(Named {
                key: hashed(by.user, &message),
                service: message.service.into(),
                reporter: message.service.into(),
                activity_at: at.min(now),
                dated: true,
                record_type,
                record_id,
                // Of a thread that a search found, all that was there when
                // Slack was read. What came since is new.
                until: read.filter(|_| found.is_empty()).map(|read| at.max(read)),
            });
        }
        if !found.is_empty() {
            about.add(found);
            continue;
        }
        // A reply answers one thread, so there is no other item to keep.
        if service.is_none() {
            about.unread.push(Unread {
                key: hashed(by.user, &key),
                service: key.service,
                copy: synced(conn, by.account, &key).await?,
            });
        }
    }
    Ok(about)
}

/// When the run of this conversation started that first read the member's
/// Slack, or for a workflow, which reads anew each time, this one.
async fn read_slack(conn: &mut PgConnection, by: By) -> Result<Option<NaiveDateTime>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COALESCE(\
          MIN(r.created_at) FILTER (WHERE r.id = $1 AND r.workflow_id IS NOT NULL), \
          MIN(r.created_at)) FROM remote_mcp_servers s JOIN ai_runs r \
          ON r.context -> 'untrusted_from' ?| ARRAY[s.id::text, 'server:' || s.id] \
         WHERE s.user_id = $2 AND (s.preset = 'slack' OR s.url ILIKE 'https://mcp.slack.com/%') \
          AND r.conversation_id = \
          (SELECT conversation_id FROM ai_runs WHERE id = $1)",
    )
    .bind(by.run)
    .bind(by.user)
    .fetch_one(conn)
    .await
}

/// The links and ids in a call's `about`, as the model listed them.
pub(super) fn in_order(args: &Map<String, Value>) -> Vec<String> {
    let mut named: Vec<String> = match args.get(ABOUT) {
        Some(Value::Array(texts)) => texts.iter().map(params::to_s).collect(),
        Some(Value::String(text)) => vec![text.clone()],
        _ => Vec::new(),
    };
    named.iter_mut().for_each(|text| *text = text.trim().into());
    named.retain(|text| !text.is_empty());
    named.truncate(NAMED);
    named
}

/// [`in_order`], sorted and each once.
pub(super) fn named_in(args: &Map<String, Value>) -> Vec<String> {
    let mut named = in_order(args);
    named.sort_unstable();
    named.dedup();
    named
}

/// What the member already has about the items of a change.
#[derive(Debug, PartialEq)]
pub(super) enum Before {
    Nothing,
    /// It waits for the member, and nothing happened since.
    Waits(Uuid),
    /// These wait, but something happened since: the new change is about all
    /// their items and takes their place.
    Older(Vec<Uuid>),
    /// The workspace's own copy of the synced item.
    Synced(Uuid),
    /// The task it made, still unfinished, when that was more than `KNOWN_FOR`
    /// ago or nobody knows whether something happened since. Whatever did is
    /// about that task.
    Open(Uuid),
    /// The record it made.
    Done(Option<Uuid>),
    Dismissed,
}

/// The change that an item led to, or what that change made once the change
/// itself is deleted. `item` tells the items of one change apart.
#[derive(Clone, Copy, Default, PartialEq, sqlx::FromRow)]
struct Place {
    #[sqlx(rename = "ai_action_id")]
    action: Option<Uuid>,
    #[sqlx(rename = "record_id")]
    record: Option<Uuid>,
    item: i32,
}

/// A key as it was handled.
#[derive(sqlx::FromRow)]
struct Row {
    #[sqlx(flatten)]
    place: Place,
    key: Vec<u8>,
    service: String,
    #[sqlx(json)]
    seen: Map<String, Value>,
    status: Option<String>,
    /// Whether it made a task that is unfinished, and whether that was more
    /// than `KNOWN_FOR` ago.
    open: bool,
    long_open: bool,
}

/// SQL for whether what the row `h` of `handled_items` made still exists and
/// is unfinished at `now`.
fn unfinished_sql(now: &str) -> String {
    format!(
        "((h.kind = 'task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = h.record_id \
          AND t.status NOT IN ('done', 'wont_do'))) \
         OR (h.kind = 'event' AND EXISTS (SELECT 1 FROM calendar_events e \
          WHERE e.id = h.record_id AND (e.ends_at > {now} OR e.recurrence IS NOT NULL))))"
    )
}

/// What [`before`] found.
struct Found {
    before: Before,
    /// Where each item is known from.
    places: Vec<Option<Place>>,
    /// Changes that wait and are about other items as well, so they stay.
    kept: Vec<Uuid>,
}

/// A service's mail arrives after the change it reports.
const MAIL_DELAY: TimeDelta = TimeDelta::minutes(2);

/// Whether `seen` holds all that `reporter` tells of something at `at`. A
/// mail repeats what its service told just before, but only the first one
/// after it: the next one is about something else.
fn known(seen: &Map<String, Value>, reporter: &str, at: NaiveDateTime) -> bool {
    let at = at.and_utc().timestamp_millis();
    let late = MAIL_DELAY.num_milliseconds();
    let mail = |service: &str| service == "gmail";
    let own = seen.get(reporter).and_then(Value::as_i64);
    seen.iter().any(|(service, seen)| {
        let Some(seen) = seen.as_i64() else {
            return false;
        };
        match (mail(reporter), mail(service)) {
            _ if service == reporter => at <= seen,
            (true, false) => at <= seen + late && own.is_none_or(|own| seen > own),
            (false, true) => at <= seen && own.is_none_or(|own| seen > own + late),
            _ => at <= seen,
        }
    })
}

/// Whether a mail that nobody says the time of may repeat what `seen` holds:
/// it is the first one since its service told that.
fn may_repeat(seen: &Map<String, Value>) -> bool {
    let told = |own: i64| {
        seen.iter()
            .filter(|(service, _)| *service != "gmail")
            .filter_map(|(_, seen)| seen.as_i64())
            .any(|seen| seen > own)
    };
    match seen.get("gmail") {
        None => told(i64::MIN),
        Some(own) => own.as_i64().is_some_and(told),
    }
}

/// Whether a change of `kind` about these items would tell the member
/// something twice. One item with something new is enough to go on.
async fn before(
    conn: &mut PgConnection,
    by: By,
    kind: Kind,
    about: &About,
) -> Result<Found, sqlx::Error> {
    let (mut waiting, mut older) = (Vec::new(), Vec::new());
    let mut quiet = Before::Nothing;
    let mut news = false;
    let mut places = Vec::new();
    for unread in &about.unread {
        match &unread.copy {
            Some((record, id)) if kind.record() == Some(record.as_str()) => {
                quiet = Before::Synced(*id);
            }
            _ => news = true,
        }
    }
    // A change that is gone counts while what it made is still there.
    let made = kind.table().map_or("false".to_string(), |table| {
        format!("EXISTS (SELECT 1 FROM {table} t WHERE t.id = h.record_id)")
    });
    let unfinished = unfinished_sql("$5");
    let known_for = KNOWN_FOR.num_days();
    let open = |more: &str| {
        format!(
            "(h.kind = 'task' AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = h.record_id \
             AND t.status NOT IN ('done', 'wont_do'){more}))"
        )
    };
    let long_open = open(&format!(
        " AND t.created_at < $5 - interval '{known_for} days'"
    ));
    let open = open("");
    let query = format!(
        "SELECT h.ai_action_id, h.record_id, h.item, h.key, h.service, h.seen, a.status, \
         {open} AS open, {long_open} AS long_open \
         FROM handled_items h \
         LEFT JOIN ai_actions a ON a.id = h.ai_action_id \
         WHERE h.account_id = $1 AND h.user_id = $2 AND h.kind = $3 AND h.key = ANY($4) \
         AND (h.expires_at > $5 OR {unfinished}) AND (a.status NOT IN ('failed', 'replaced') \
          OR (h.ai_action_id IS NULL AND {made})) \
         ORDER BY h.expires_at DESC"
    );
    for item in &about.items {
        let copy = kind.record().and_then(|record| {
            item.iter()
                .find(|k| k.record_type.as_deref() == Some(record))
                .and_then(|k| k.record_id)
        });
        if let Some(copy) = copy {
            quiet = Before::Synced(copy);
            places.push(None);
            continue;
        }
        let keys: Vec<&[u8]> = item.iter().map(|k| k.key.as_slice()).collect();
        let rows: Vec<Row> = sqlx::query_as(&query)
            .bind(by.account)
            .bind(by.user)
            .bind(kind.name())
            .bind(&keys)
            .bind(time::now())
            .fetch_all(&mut *conn)
            .await?;
        for row in rows
            .iter()
            .filter(|r| r.status.as_deref() == Some("proposed"))
        {
            waiting.extend(row.place.action);
            // Two changes that share only a mail thread can be two jobs in it.
            older.extend(row.place.action.filter(|_| row.service != "gmail"));
        }
        let undated = |k: &Named| !k.dated && k.reporter == "gmail";
        let unsure = item.iter().any(undated);
        // One mail thread can ask for two things.
        let open = rows
            .iter()
            .find(|r| {
                r.service != "gmail" && (r.long_open || (unsure && r.open && may_repeat(&r.seen)))
            })
            .and_then(|r| Some((r.place, r.place.record?)));
        let handled: HashSet<Vec<u8>> = rows.iter().map(|row| row.key.clone()).collect();
        let same = rows.into_iter().find(|row| {
            item.iter().all(|k| match undated(k) {
                // Among the keys is the message's own.
                true => handled.contains(&k.key),
                false => known(&row.seen, &k.reporter, k.activity_at),
            })
        });
        if let (None, Some((place, record))) = (&same, open) {
            places.push(Some(place));
            quiet = Before::Open(record);
            continue;
        }
        places.push(same.as_ref().map(|row| row.place));
        match same {
            None => news = true,
            Some(row) => {
                quiet = match (row.place.action, row.status.as_deref()) {
                    (Some(id), Some("proposed")) => Before::Waits(id),
                    (_, Some("rejected" | "undone")) => Before::Dismissed,
                    _ => Before::Done(row.place.record),
                }
            }
        }
    }
    let kept: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT h.ai_action_id FROM handled_items h WHERE h.ai_action_id = ANY($1) \
         GROUP BY h.ai_action_id, h.item HAVING NOT bool_or(h.key = ANY($2))",
    )
    .bind(&waiting)
    .bind(about.all_keys())
    .fetch_all(conn)
    .await?;
    older.sort_unstable();
    older.dedup();
    older.retain(|id| !kept.contains(id));
    Ok(Found {
        before: match (news, older.is_empty()) {
            (false, _) => quiet,
            (true, true) => Before::Nothing,
            (true, false) => Before::Older(older),
        },
        places,
        kept,
    })
}

/// The job of a connected service that the run is of (`service_jobs`).
async fn in_job(conn: &mut PgConnection, by: By) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT context ->> $2 FROM ai_runs WHERE id = $1")
        .bind(by.run)
        .bind(service_jobs::CONTEXT)
        .fetch_one(conn)
        .await
}

/// The change that the member has about one of these mail threads, when it or
/// this one is a job's and no message is known to have come since. Elsewhere
/// one thread can ask for two things ([`before`]), but a job never makes a
/// second task of a message. A message came since when its date says so, or
/// without one, when the workflow had a good run after that change: "What's
/// new" gives only what came after it.
async fn same_mail(
    conn: &mut PgConnection,
    by: By,
    kind: Kind,
    about: &About,
    job: bool,
) -> Result<Option<(Before, Place)>, sqlx::Error> {
    let mail = |named: &&Named| named.service == "gmail" && named.reporter == "gmail";
    let named: Vec<&Named> = about.items.iter().flatten().filter(mail).collect();
    let keys: Vec<&[u8]> = named.iter().map(|named| named.key.as_slice()).collect();
    if keys.is_empty() {
        return Ok(None);
    }
    let dated = named.iter().filter(|named| named.dated);
    let newest = dated.map(|named| named.activity_at).max();
    let earlier: Option<(Uuid, Option<Uuid>, i32, String)> = sqlx::query_as(
        "SELECT a.id, h.record_id, h.item, a.status FROM handled_items h \
         JOIN ai_actions a ON a.id = h.ai_action_id JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE h.account_id = $1 AND h.user_id = $2 AND h.kind = $3 AND h.key = ANY($4) \
         AND a.status NOT IN ('failed', 'replaced') AND ($5 OR r.context ? $6) \
         AND CASE WHEN $7::timestamp IS NOT NULL THEN $7 <= a.created_at \
          ELSE NOT EXISTS (SELECT 1 FROM ai_runs me JOIN ai_runs last \
           ON last.workflow_id = me.workflow_id AND last.id <> me.id AND last.status = 'done' \
           WHERE me.id = $8 AND last.created_at > a.created_at) END \
         ORDER BY a.created_at DESC LIMIT 1",
    )
    .bind(by.account)
    .bind(by.user)
    .bind(kind.name())
    .bind(&keys)
    .bind(job)
    .bind(service_jobs::CONTEXT)
    .bind(newest)
    .bind(by.run)
    .fetch_optional(conn)
    .await?;
    Ok(earlier.map(decided))
}

/// What the member has from a change with this id, record, item and status.
fn decided((action, record, item, status): (Uuid, Option<Uuid>, i32, String)) -> (Before, Place) {
    let before = match status.as_str() {
        "proposed" => Before::Waits(action),
        "rejected" | "undone" => Before::Dismissed,
        _ => Before::Done(record),
    };
    let place = Place {
        action: Some(action),
        record,
        item,
    };
    (before, place)
}

/// The change that the member has about one of these issues or pull requests,
/// for a run of `job`. GitHub says only that something changed there, such as
/// a comment, so what they dismissed, finished or deleted doesn't come back
/// for that. A pull request that waits for a review once the task of the last
/// one is done was asked for again.
async fn same_issue(
    conn: &mut PgConnection,
    by: By,
    kind: Kind,
    about: &About,
    job: &str,
) -> Result<Option<(Before, Place)>, sqlx::Error> {
    let named = about.items.iter().flatten();
    let keys: Vec<&[u8]> = named
        .filter(|named| named.service == "github")
        .map(|named| named.key.as_slice())
        .collect();
    if keys.is_empty() {
        return Ok(None);
    }
    let earlier: Option<(Uuid, Option<Uuid>, i32, String)> = sqlx::query_as(
        "SELECT a.id, h.record_id, h.item, a.status FROM handled_items h \
         JOIN ai_actions a ON a.id = h.ai_action_id \
         WHERE h.account_id = $1 AND h.user_id = $2 AND h.kind = $3 AND h.key = ANY($4) \
         AND a.status NOT IN ('failed', 'replaced') AND NOT ($5 AND EXISTS \
          (SELECT 1 FROM tasks t WHERE t.id = h.record_id AND t.status = 'done')) \
         ORDER BY a.created_at DESC LIMIT 1",
    )
    .bind(by.account)
    .bind(by.user)
    .bind(kind.name())
    .bind(&keys)
    .bind(job == service_jobs::REVIEWS)
    .fetch_optional(conn)
    .await?;
    Ok(earlier.map(decided))
}

/// The replies about these items through a service other than `server`: a
/// comment on GitHub and an answer to GitHub's mail about it are one reply.
/// The comment wins, since the mail's answer becomes that comment anyway.
pub(super) async fn other_replies(
    conn: &mut PgConnection,
    by: By,
    server: Uuid,
    about: &About,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let keys: Vec<&[u8]> = about.keys().collect();
    sqlx::query_scalar(
        "SELECT DISTINCT a.id FROM handled_items h JOIN ai_actions a ON a.id = h.ai_action_id \
         WHERE h.account_id = $1 AND h.user_id = $2 AND h.kind = 'reply' AND h.key = ANY($3) \
         AND a.status = 'proposed' AND a.remote_mcp_server_id <> $4",
    )
    .bind(by.account)
    .bind(by.user)
    .bind(&keys)
    .bind(server)
    .fetch_all(conn)
    .await
}

/// What the member has about other items of a service. The same title does
/// not make it a repeat.
#[derive(Default)]
pub(super) struct Apart {
    pub(super) changes: Vec<Uuid>,
    /// The records those changes made.
    pub(super) records: Vec<Uuid>,
}

/// The changes of `kind` that are about none of these items. A link that no
/// read gave doesn't tell two changes apart.
async fn apart(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    kind: Kind,
    keys: &[&[u8]],
) -> Result<Apart, sqlx::Error> {
    if keys.is_empty() {
        return Ok(Apart::default());
    }
    let others: Vec<(Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "SELECT h.ai_action_id, h.record_id FROM handled_items h \
         WHERE h.account_id = $1 AND h.user_id = $2 AND h.kind = $3 AND h.seen <> '{}'::jsonb \
         GROUP BY h.ai_action_id, h.record_id HAVING NOT bool_or(h.key = ANY($4))",
    )
    .bind(account)
    .bind(user)
    .bind(kind.name())
    .bind(keys)
    .fetch_all(conn)
    .await?;
    let (changes, records): (Vec<_>, Vec<_>) = others.into_iter().unzip();
    Ok(Apart {
        changes: changes.into_iter().flatten().collect(),
        records: records.into_iter().flatten().collect(),
    })
}

/// The tasks made about other items than `action`, which makes one.
pub(super) async fn tasks_apart(
    conn: &mut PgConnection,
    account: Uuid,
    action: &Action,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let keys: Vec<Vec<u8>> = sqlx::query_scalar(
        "SELECT key FROM handled_items WHERE ai_action_id = $1 AND kind = 'task' \
         AND seen <> '{}'::jsonb",
    )
    .bind(action.id)
    .fetch_all(&mut *conn)
    .await?;
    let keys: Vec<&[u8]> = keys.iter().map(Vec::as_slice).collect();
    Ok(apart(conn, (account, action.user_id), Kind::Task, &keys)
        .await?
        .records)
}

/// The changes a run made so far, by what the model named for each.
#[derive(Default)]
pub(super) struct Made(Vec<(Kind, Vec<String>)>);

impl Made {
    pub(super) fn add(&mut self, kind: Kind, input: &Value) {
        self.0
            .extend(input.as_object().map(|args| (kind, named_in(args))));
    }
}

pub(super) enum Checked {
    /// The change can be made, in place of those in `older`.
    Go {
        about: About,
        older: Vec<Uuid>,
        apart: Apart,
    },
    /// It would repeat something: the answer for the model, and the record of
    /// the member's that it names.
    Repeat {
        answer: String,
        record: Option<Uuid>,
    },
}

/// Until the transaction ends, no other run of the member saves a change
/// about an item, so that a [`check`] made now still holds.
pub(super) async fn lock(conn: &mut PgConnection, by: By) -> Result<(), sqlx::Error> {
    crate::routes::client_ids::xact_lock(conn, &format!("items:{}", by.user)).await
}

/// Whether the member has a change like this about the same item. A check
/// that fails lets the change through: a repeat is better than a message
/// that never comes. `attended`: the member asked for it in a chat.
pub(super) async fn check(
    conn: &mut PgConnection,
    by: By,
    (tool, kind): (&Tool, Kind),
    input: &Value,
    made: &Made,
    attended: bool,
) -> Checked {
    match checked(conn, by, (tool, kind), input, made, attended).await {
        Ok(checked) => checked,
        Err(error) => {
            tracing::warn!("A change was not checked for a repeat: {error}");
            Checked::Go {
                about: About::default(),
                older: Vec::new(),
                apart: Apart::default(),
            }
        }
    }
}

async fn checked(
    conn: &mut PgConnection,
    by: By,
    (tool, kind): (&Tool, Kind),
    input: &Value,
    made: &Made,
    attended: bool,
) -> Result<Checked, sqlx::Error> {
    let none = Map::new();
    let args = input.as_object().unwrap_or(&none);
    let service = tool.server.as_ref().and_then(|s| s.reached());
    let mut about = about(conn, by, service.map(|s| s.key), args).await?;
    let keys: Vec<&[u8]> = about.keys().collect();
    let mut apart = apart(conn, (by.account, by.user), kind, &keys).await?;
    let go = |about, older, apart| {
        Ok(Checked::Go {
            about,
            older,
            apart,
        })
    };
    if about.items.is_empty() && about.unread.iter().all(|unread| unread.copy.is_none()) {
        return go(about, Vec::new(), apart);
    }
    if let (Some(server), Some(service)) = (&tool.server, service) {
        let others = other_replies(conn, by, server.id, &about).await?;
        return match others.first() {
            Some(reply) if service.mail() => Ok(Checked::Repeat {
                answer: format!(
                    "A reply to the same item already waits for the person as change {reply}. \
                     Nothing was saved; don't answer the mail about it too."
                ),
                record: None,
            }),
            _ => go(about, others, apart),
        };
    }
    // Two jobs in one thread are named alike; one item that two services
    // reported is not.
    let name = (kind, named_in(args));
    let job = in_job(conn, by).await?;
    if kind != Kind::Notice && job.is_none() && made.0.contains(&name) {
        return go(about, Vec::new(), apart);
    }
    let mut found = before(conn, by, kind, &about).await?;
    if matches!(found.before, Before::Nothing) {
        let mut same = same_mail(conn, by, kind, &about, job.is_some()).await?;
        if let (None, Some(job)) = (&same, &job) {
            same = same_issue(conn, by, kind, &about, job).await?;
        }
        if let Some((change, place)) = same {
            found.before = change;
            found.places = vec![Some(place); about.items.len()];
        }
    }
    apart.changes.extend(found.kept);
    let news = matches!(found.before, Before::Nothing | Before::Older(_));
    about.news = news && !about.items.is_empty();
    let copied = matches!(found.before, Before::Synced(_));
    let record = match found.before {
        Before::Synced(id) | Before::Open(id) => Some(id),
        Before::Done(id) if kind != Kind::Notice => id,
        _ => None,
    };
    let answer = match found.before {
        Before::Nothing => None,
        Before::Older(older) => return go(about, older, apart),
        _ if attended && kind == Kind::Notice => None,
        Before::Dismissed if attended => None,
        Before::Waits(id) => Some(format!(
            "The person already has this item: it waits as change {id}."
        )),
        Before::Synced(id) => Some(format!(
            "This item is already in the workspace as record {id}."
        )),
        Before::Open(id) => Some(format!(
            "The person already has this item as task {id}, which is still open. If what happened \
             since matters, change that task."
        )),
        Before::Done(_) if kind == Kind::Notice => {
            Some("The person was already told about this item, and nothing new happened.".into())
        }
        Before::Done(record) => {
            let record = record.map_or(String::new(), |id| format!(" as record {id}"));
            Some(format!(
                "The person already has this item{record}, and nothing new happened."
            ))
        }
        Before::Dismissed => {
            Some("The person dismissed this item, and nothing new happened.".into())
        }
    };
    let Some(mut answer) = answer else {
        return go(about, Vec::new(), apart);
    };
    answer.push_str(" Nothing changed; don't make it again.");
    if copied {
        // A mail can link an event and be about another one.
        answer.push_str(" If this is a different one, leave out `about`.");
    } else if attended {
        answer.push_str(" If the person asked for another one, leave out `about`.");
    }
    handled(conn, by, kind, &about, &found.places).await?;
    Ok(Checked::Repeat { answer, record })
}

/// Takes back replies that wait, for one that takes their place.
pub(super) async fn replace_replies(
    conn: &mut PgConnection,
    ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE ai_actions SET status = 'replaced', closed_at = NULL, updated_at = $2 WHERE id = ANY($1) \
         AND status = 'proposed' AND send_started_at IS NULL",
    )
    .bind(ids)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// How long an item that nobody reports any more is known.
const KNOWN_FOR: TimeDelta = TimeDelta::days(30);

/// Keeps that `action` is about these items, for the reports that follow.
pub(super) async fn made(conn: &mut PgConnection, by: By, kind: Kind, about: &About, action: Uuid) {
    let places: Vec<_> = (0..)
        .take(about.items.len())
        .map(|item| {
            Some(Place {
                action: Some(action),
                record: None,
                item,
            })
        })
        .collect();
    let mut kept = handled(conn, by, kind, about, &places).await;
    if kept.is_ok() {
        kept = linked(conn, by, kind, about, action).await;
    }
    if let Err(error) = kept {
        tracing::warn!("The items of change {action} were not kept: {error}");
    }
}

/// Keeps what `action` names although no read gave it, so that a change
/// about its other items doesn't take its place. `seen` stays empty, so a
/// later report of it is new. An item that another waiting change has stays
/// with that one.
async fn linked(
    conn: &mut PgConnection,
    by: By,
    kind: Kind,
    about: &About,
    action: Uuid,
) -> Result<(), sqlx::Error> {
    let first = about.items.len();
    let mut tx = conn.begin().await?;
    for (item, unread) in about.unread.iter().enumerate() {
        sqlx::query(
            "INSERT INTO handled_items (account_id, user_id, key, kind, service, seen, \
             expires_at, ai_action_id, item) VALUES ($1, $2, $3, $4, $5, '{}', $6, $7, $8) \
             ON CONFLICT (account_id, user_id, key, kind) DO UPDATE SET \
             expires_at = EXCLUDED.expires_at, ai_action_id = EXCLUDED.ai_action_id, \
             record_id = NULL, item = EXCLUDED.item \
             WHERE NOT EXISTS (SELECT 1 FROM ai_actions a \
              WHERE a.id = handled_items.ai_action_id AND a.status = 'proposed')",
        )
        .bind(by.account)
        .bind(by.user)
        .bind(&unread.key)
        .bind(kind.name())
        .bind(unread.service)
        .bind(time::now() + KNOWN_FOR)
        .bind(action)
        .bind(i32::try_from(first + item).unwrap_or(i32::MAX))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

/// What is kept of these items, for [`put_back`] when the change that takes
/// them can't be saved.
pub(super) async fn kept(
    conn: &mut PgConnection,
    by: By,
    kind: Kind,
    about: &About,
) -> Result<Value, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COALESCE(jsonb_agg(to_jsonb(h)), '[]'::jsonb) FROM handled_items h \
         WHERE account_id = $1 AND user_id = $2 AND kind = $3 AND key = ANY($4)",
    )
    .bind(by.account)
    .bind(by.user)
    .bind(kind.name())
    .bind(about.all_keys())
    .fetch_one(conn)
    .await
}

/// Gives the items that the failed change `action` took back to the changes
/// that had them, as [`kept`] read them.
pub(super) async fn put_back(
    conn: &mut PgConnection,
    action: Uuid,
    kept: &Value,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE handled_items h SET seen = k.seen, expires_at = k.expires_at, item = k.item, \
         ai_action_id = k.ai_action_id, record_id = k.record_id \
         FROM jsonb_populate_recordset(NULL::handled_items, $2) k \
         WHERE h.ai_action_id = $1 AND h.account_id = k.account_id AND h.user_id = k.user_id \
         AND h.key = k.key AND h.kind = k.kind",
    )
    .bind(action)
    .bind(kept)
    .execute(conn)
    .await?;
    Ok(())
}

/// Keeps what `action` made, for when its run is deleted.
pub(super) async fn recorded(
    conn: &mut PgConnection,
    action: Uuid,
    result: Option<&Value>,
) -> Result<(), sqlx::Error> {
    let Some(record) = result
        .and_then(|result| result["id"].as_str())
        .and_then(|id| Uuid::parse_str(id).ok())
    else {
        return Ok(());
    };
    sqlx::query(
        "UPDATE handled_items SET record_id = $2 WHERE ai_action_id = $1 AND kind <> 'reply'",
    )
    .bind(action)
    .bind(record)
    .execute(conn)
    .await?;
    Ok(())
}

/// Keeps the reports of the items that have a place, all or none.
async fn handled(
    conn: &mut PgConnection,
    by: By,
    kind: Kind,
    about: &About,
    places: &[Option<Place>],
) -> Result<(), sqlx::Error> {
    let mut tx = conn.begin().await?;
    for (item, place) in about.items.iter().zip(places) {
        let Some(place) = place else { continue };
        for key in item {
            // When a mail was read says nothing of when it came, and would
            // hide what came between the two.
            let at = (key.dated || key.reporter != "gmail").then(|| {
                let at = key.until.unwrap_or(key.activity_at);
                at.and_utc().timestamp_millis()
            });
            sqlx::query(
                "INSERT INTO handled_items (account_id, user_id, key, kind, service, seen, \
                 expires_at, ai_action_id, record_id, item) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
                 ON CONFLICT (account_id, user_id, key, kind) DO UPDATE SET \
                 seen = handled_items.seen || jsonb_build_object($11::text, GREATEST(\
                  (handled_items.seen ->> $11)::bigint, (EXCLUDED.seen ->> $11)::bigint)), \
                 expires_at = EXCLUDED.expires_at, ai_action_id = EXCLUDED.ai_action_id, \
                 record_id = EXCLUDED.record_id, item = EXCLUDED.item",
            )
            .bind(by.account)
            .bind(by.user)
            .bind(&key.key)
            .bind(kind.name())
            .bind(&key.service)
            .bind(json!({ (key.reporter.as_str()): at }))
            .bind(time::now() + KNOWN_FOR)
            .bind(place.action)
            .bind(place.record)
            .bind(place.item)
            .bind(&key.reporter)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await
}

/// Whose rows [`forget`] deletes: one member's, or a whole workspace's.
#[derive(Clone, Copy)]
pub(crate) enum Of {
    Member(Uuid),
    Account(Uuid),
}

impl Of {
    /// The member's id, or the workspace's.
    pub(super) fn ids(self) -> (Option<Uuid>, Option<Uuid>) {
        match self {
            Self::Member(id) => (Some(id), None),
            Self::Account(id) => (None, Some(id)),
        }
    }
}

/// Deletes what a service that was disconnected reported. What another
/// service reported of the same item stays, as does all of a member who has
/// that service connected once more: a report doesn't say through which
/// connection it came. After the deletion of the service's own row.
pub(crate) async fn forget(
    conn: &mut PgConnection,
    service: &str,
    of: Of,
) -> Result<(), sqlx::Error> {
    let (user, account) = of.ids();
    let connected: Vec<(Uuid, Option<String>, String)> = sqlx::query_as(
        "SELECT user_id, preset, url FROM remote_mcp_servers WHERE user_id = $1 \
         OR user_id IN (SELECT user_id FROM memberships WHERE account_id = $2)",
    )
    .bind(user)
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    let keep: Vec<Uuid> = connected
        .into_iter()
        .filter(|(_, preset, url)| {
            catalog::reached(preset.as_deref(), url).is_some_and(|s| s.key == service)
        })
        .map(|(user, ..)| user)
        .collect();
    for query in [
        "DELETE FROM ai_run_origins WHERE service = $1 AND ai_run_id IN (\
         SELECT id FROM ai_runs WHERE (user_id = $2 OR account_id = $3) AND user_id <> ALL($4))",
        "DELETE FROM ai_run_sources WHERE reporter = $1 AND ai_run_id IN (\
         SELECT id FROM ai_runs WHERE (user_id = $2 OR account_id = $3) AND user_id <> ALL($4))",
        // No service reported an item with an empty `seen`: a run only named it.
        "DELETE FROM handled_items WHERE ((seen ? $1 AND seen - $1 = '{}'::jsonb) \
          OR (service = $1 AND seen = '{}'::jsonb)) \
         AND (user_id = $2 OR account_id = $3) AND user_id <> ALL($4)",
        "UPDATE handled_items SET seen = seen - $1 WHERE seen ? $1 \
         AND (user_id = $2 OR account_id = $3) AND user_id <> ALL($4)",
    ] {
        sqlx::query(query)
            .bind(service)
            .bind(user)
            .bind(account)
            .bind(&keep)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub(crate) async fn clean_up(pool: &PgPool) -> Result<(), sqlx::Error> {
    let now = time::now();
    // Something can still happen to an item whose task is open, however old.
    let unfinished = unfinished_sql("$1");
    sqlx::query(&format!(
        "DELETE FROM handled_items h WHERE h.expires_at < $1 AND NOT {unfinished}"
    ))
    .bind(now)
    .execute(pool)
    .await?;
    sqlx::query(
        "DELETE FROM ai_run_origins o USING ai_runs r WHERE r.id = o.ai_run_id \
         AND r.updated_at < $1",
    )
    .bind(now - KNOWN_FOR)
    .execute(pool)
    .await?;
    sqlx::query(
        "DELETE FROM ai_run_sources s USING ai_runs r WHERE r.id = s.ai_run_id \
         AND r.updated_at < $1",
    )
    .bind(now - KNOWN_FOR)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_address_of_one_thing_gives_one_key() {
        let page = "0123456789abcdef0123456789abcdef";
        let event = |id: &str| URL_SAFE_NO_PAD.encode(format!("{id} mona@example.com"));
        for (service, id, addresses) in [
            (
                "github",
                "mona/notes#12",
                vec![
                    "https://github.com/mona/notes/pull/12".to_string(),
                    "https://github.com/Mona/Notes/issues/12#issuecomment-99".into(),
                    "https://www.github.com/mona/notes/pull/12/files?w=1".into(),
                ],
            ),
            (
                "slack",
                "C0STUDIO:1766350000.000100",
                vec![
                    "https://studio.slack.com/archives/C0STUDIO/p1766350000000100".into(),
                    "https://studio.slack.com/archives/C0STUDIO/p1766359999000200?thread_ts=1766350000.000100&cid=C0STUDIO".into(),
                ],
            ),
            (
                "linear",
                "studio/eng-12",
                vec![
                    "https://linear.app/studio/issue/ENG-12/fix-the-login".into(),
                    "https://linear.app/studio/issue/ENG-12#comment-1a2b".into(),
                ],
            ),
            (
                "atlassian",
                "studio/web-7",
                vec![
                    "https://studio.atlassian.net/browse/WEB-7?focusedCommentId=3".into(),
                    "https://studio.atlassian.net/jira/software/projects/WEB/boards/1?selectedIssue=WEB-7".into(),
                ],
            ),
            (
                "notion",
                page,
                vec![
                    format!("https://www.notion.so/studio/Plan-{page}?pvs=4"),
                    format!("https://www.notion.so/studio/Board-{}?p={page}", "f".repeat(32)),
                    "https://studio.notion.site/01234567-89ab-cdef-0123-456789abcdef".into(),
                ],
            ),
            (
                "todoist",
                "6X7rM8997g3RQmvh",
                vec![
                    "https://app.todoist.com/app/task/buy-paint-6X7rM8997g3RQmvh".into(),
                    "https://todoist.com/showTask?id=6X7rM8997g3RQmvh".into(),
                ],
            ),
            (
                "google_calendar",
                "abc123_20261224T090000Z",
                vec![
                    format!(
                        "https://www.google.com/calendar/event?eid={}",
                        event("abc123_20261224T090000Z")
                    ),
                    format!(
                        "https://calendar.google.com/calendar/u/0/r/eventedit/{}",
                        event("abc123_20261224T090000Z")
                    ),
                ],
            ),
            (
                "gmail",
                "19438a2f0c1d2e3f",
                vec!["https://mail.google.com/mail/u/0/#inbox/19438a2f0c1d2e3f".into()],
            ),
        ] {
            for address in addresses {
                assert_eq!(Key::of_link(&address), Some(Key::new(service, id)), "{address}");
            }
        }
    }

    #[test]
    fn a_name_longer_than_its_service_allows_gives_no_key() {
        let of = |owner: usize, repo: usize, number: usize| {
            let (owner, repo) = ("a".repeat(owner), "b".repeat(repo));
            let number = "1".repeat(number);
            let subject = format!("[{owner}/{repo}] x (PR #{number})");
            let link = format!("https://github.com/{owner}/{repo}/pull/{number}");
            let mailed = of_message("sam@github.com", &subject, "");
            assert_eq!(mailed, Key::of_link(&link));
            mailed.is_some()
        };
        assert!(of(39, 100, 20));
        assert!(!of(40, 1, 1) && !of(1, 101, 1) && !of(1, 1, 21));
        let long = "a".repeat(18_000);
        for link in [
            format!("https://linear.app/{long}/issue/ENG-1"),
            format!("https://linear.app/studio/issue/{long}-1"),
            format!("https://studio.atlassian.net/browse/{long}-1"),
            format!("https://studio.slack.com/archives/{long}/p1766350000000100"),
            format!("https://app.todoist.com/app/task/{long}"),
            format!("https://mail.google.com/mail/u/0/#inbox/{long}"),
            format!(
                "https://www.google.com/calendar/event?eid={}",
                URL_SAFE_NO_PAD.encode(&long)
            ),
        ] {
            assert_eq!(Key::of_link(&link), None, "{}", &link[..60]);
        }
    }

    #[test]
    fn a_page_that_is_no_single_item_gives_no_key() {
        for address in [
            "https://github.com/mona/notes/issues",
            "https://github.com.example.net/mona/notes/pull/12",
            "https://slack.com/archives/C0STUDIO/p1766350000000100",
            "https://studio.slack.com/archives/C0STUDIO",
            "https://linear.app/studio/team/ENG/active",
            "https://studio.atlassian.net/wiki/spaces/WEB",
            "https://www.notion.so/studio/Plan",
            "https://calendar.google.com/calendar/u/0/r/week",
            "https://mail.google.com/mail/u/0/#inbox",
            "javascript://github.com/mona/notes/pull/12",
        ] {
            assert_eq!(Key::of_link(address), None, "{address}");
        }
    }

    #[test]
    fn only_a_services_own_mail_is_about_its_item() {
        let footer = "Looks good. See https://github.com/mona/notes/pull/3\n\n-- \nReply to this email directly or view it on GitHub:\nhttps://github.com/mona/notes/pull/12#issuecomment-99\nYou are receiving this because you were mentioned.";
        let pull = Some(Key::new("github", "mona/notes#12"));
        let issue = "https://linear.app/studio/issue/ENG-12/login";
        let other = "https://linear.app/studio/issue/ENG-13/logout";
        for (address, subject, body, key) in [
            (
                "notifications@github.com",
                "Re: [mona/notes] Login",
                footer,
                pull.clone(),
            ),
            // A search gives no body, and a title can hold another number.
            (
                "notifications@github.com",
                "Re: [mona/notes] Undo (PR #3) (PR #12)",
                "",
                pull,
            ),
            ("notifications@github.com", "Your token expires", "", None),
            (
                "sam@example.org",
                "Re: [mona/notes] Login (PR #12)",
                footer,
                None,
            ),
            ("notifications@github.com.example.net", "", footer, None),
            (
                "notifications@linear.app",
                "ENG-12",
                &format!("{issue}\n{issue}#comment-1"),
                Some(Key::new("linear", "studio/eng-12")),
            ),
            (
                "notifications@linear.app",
                "Your week",
                &format!("{issue}\n{other}"),
                None,
            ),
            // Linear's mail about a pull request is still not GitHub's.
            ("notifications@linear.app", "", footer, None),
        ] {
            assert_eq!(
                of_message(address, subject, body),
                key,
                "{address}: {subject}"
            );
        }
    }

    /// The forms are those of GitHub's plain-text mail. Its writers link other
    /// pull requests, and can copy the footer.
    #[test]
    fn a_github_mail_is_about_the_item_of_its_own_footer() {
        let copied = "Thanks! See https://github.com/mona/notes/pull/3\n\n-- \nReply to this email directly or view it on GitHub:\nhttps://github.com/mona/notes/pull/4#issuecomment-1\nYou are receiving this because you are subscribed to this thread.";
        let reply = "Reply to this email directly or view it on GitHub:";
        let read = [
            (
                "Re: [mona/notes] Login (PR #12)",
                reply,
                "pull/12#discussion_r99",
            ),
            (
                "[mona/notes] Release v2.0 - Faster login (PR #3)",
                "View it on GitHub:",
                "releases/tag/v2.0",
            ),
            (
                "Re: [mona/notes] Ideas (Discussion #7)",
                reply,
                "discussions/7#discussioncomment-99",
            ),
            (
                "Re: [mona/notes] Fix the login (c62a1f4)",
                reply,
                "commit/c62a1f4#commitcomment-99",
            ),
        ]
        .map(|(subject, line, path)| {
            let body = format!(
                "{copied}\n\n-- \n{line}\nhttps://github.com/mona/notes/{path}\nYou are receiving this because you were mentioned.\n\nMessage ID: <mona/notes/99@github.com>"
            );
            of_message("notifications@github.com", subject, &body).map(|key| key.id)
        });
        assert_eq!(read, [Some("mona/notes#12".to_string()), None, None, None]);
        let found = "[mona/notes] Release v2.0 - Faster login (PR #3)";
        assert_eq!(of_message("notifications@github.com", found, ""), None);
    }

    #[test]
    fn a_jira_issue_and_its_mail_give_one_key() {
        let link = "https://studio.atlassian.net/browse/WEB-7";
        let issue = json!({ "key": "WEB-7", "webUrl": link,
            "fields": { "summary": "Login", "updated": "2026-12-22T09:10:00.000+0100" } });
        let read = of_answer("atlassian", &Map::new(), &issue.to_string());
        let key = of_message("jira@studio.atlassian.net", "(WEB-7) Login", link);
        assert!(key.is_some());
        assert_eq!(
            read.iter()
                .map(|r| (r.keys.first(), r.at.map(|at| at.to_string())))
                .collect::<Vec<_>>(),
            [(key.as_ref(), Some("2026-12-22 08:10:00".to_string()))]
        );
    }
}
