//! What a task was made from (`TaskSource`), as it may be stored: every text
//! on one line and cut, an address only when it is `https` on the service's
//! own host, and a date only with a word for it.
use aquamarine_core::api::tasks::TaskSource;
use aquamarine_core::record_links;
use chrono::{DateTime, NaiveDate, NaiveDateTime, SecondsFormat};
use serde_json::Value;
use url::Url;

use crate::auth::Session;

/// The most characters of a name or a place, of a mail's subject, and of an
/// address.
const NAME: usize = 120;
const SUBJECT: usize = 200;
const ADDRESS: usize = 2_000;
/// More than any id of these services has.
const ID: usize = 128;

pub(crate) const DIRECT: &str = "Direct message";

const DATES: &[&str] = &[
    "sent",
    "received",
    "review_requested",
    "assigned",
    "opened",
    "added",
    "set",
    "renews",
    "last_spoke",
];
/// Those an extension may use: the others are said by a service.
const EXTENSION_DATES: &[&str] = &["opened", "added", "set", "renews", "last_spoke"];

/// `text` on one line of at most `most` characters, without what could change
/// the direction of the words around it. `None` when nothing is left.
pub(crate) fn line(text: &str, most: usize) -> Option<String> {
    let hidden = |c: &char| {
        matches!(c, '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{2069}' | '\u{feff}' | '\u{61c}')
    };
    let text: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|c| !hidden(c))
        .collect();
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut = match text.chars().count() > most {
        true => {
            let kept: String = text.chars().take(most - 1).collect();
            format!("{}…", kept.trim_end())
        }
        false => text,
    };
    (!cut.is_empty()).then_some(cut)
}

pub(crate) fn name(text: &str) -> Option<String> {
    line(text, NAME)
}

pub(crate) fn subject(text: &str) -> Option<String> {
    line(text, SUBJECT)
}

/// `at` as `TaskSource::date` holds a time.
pub(crate) fn time(at: NaiveDateTime) -> String {
    at.and_utc().to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Whether `host` is one of a listed service's own.
fn listed(service: &str, host: &str) -> bool {
    let below = |domain: &str| {
        host.strip_suffix(domain)
            .is_some_and(|site| site.len() > 1 && site.ends_with('.'))
    };
    match service {
        "slack" => below("slack.com"),
        "gmail" => host == "mail.google.com",
        "github" => matches!(host, "github.com" | "www.github.com"),
        "linear" => host == "linear.app",
        "notion" => {
            host == "notion.so"
                || below("notion.so")
                || host == "app.notion.com"
                || below("notion.site")
        }
        "todoist" => matches!(host, "todoist.com" | "www.todoist.com" | "app.todoist.com"),
        "atlassian" => below("atlassian.net"),
        "fastmail" => host == "fastmail.com" || below("fastmail.com"),
        _ => false,
    }
}

/// Whether `host` belongs to the service whose tool server is at `server`:
/// the same host, or for one such as `mcp.example.com`, `example.com` and what
/// is below it.
fn beside(server: &str, host: &str) -> bool {
    let site = ["mcp.", "api.", "ai.", "www.", "app."]
        .iter()
        .find_map(|label| server.strip_prefix(label))
        .filter(|site| site.contains('.'));
    host == server
        || site.is_some_and(|site| {
            host == site
                || host
                    .strip_suffix(site)
                    .is_some_and(|rest| rest.ends_with('.'))
        })
}

/// Whose address it has to be.
#[derive(Clone, Copy)]
pub(crate) enum Host<'a> {
    Listed(&'a str),
    /// A service that is not listed, by the address of its tool server.
    Beside(&'a str),
    Any,
}

/// `address` when it is an `https` page on `of`'s own host.
pub(crate) fn address(address: &str, of: Host) -> Option<String> {
    let url = Url::parse(address.trim()).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    let own = match of {
        Host::Listed(service) => listed(service, &host),
        Host::Beside(server) => {
            let server = Url::parse(server).ok()?;
            beside(&server.host_str()?.to_ascii_lowercase(), &host)
        }
        Host::Any => host.contains('.'),
    };
    let plain = url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    let url = url.to_string();
    (own && plain && url.len() <= ADDRESS).then_some(url)
}

fn date(text: &str) -> Option<String> {
    match DateTime::parse_from_rfc3339(text) {
        Ok(at) => Some(time(at.naive_utc())),
        Err(_) => NaiveDate::parse_from_str(text, "%Y-%m-%d")
            .ok()
            .map(|day| day.to_string()),
    }
}

/// Text that a request sent, cleaned. A date and its word come together.
fn cleaned(sent: TaskSource) -> TaskSource {
    let id = |id: Option<String>| {
        id.filter(|id| {
            (1..=ID).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        })
    };
    let dated = sent
        .date
        .as_deref()
        .and_then(date)
        .zip(sent.date_kind)
        .filter(|(_, kind)| DATES.contains(&kind.as_str()));
    let (date, date_kind) = dated.unzip();
    let person = sent.person.as_deref().and_then(name);
    TaskSource {
        person_unconfirmed: sent.person_unconfirmed && person.is_some(),
        person,
        person_id: id(sent.person_id),
        place: sent.place.as_deref().and_then(name),
        kind: sent
            .kind
            .filter(|kind| matches!(kind.as_str(), "pull_request" | "issue")),
        number: sent.number,
        subject: sent.subject.as_deref().and_then(subject),
        date,
        date_kind,
        channel_id: id(sent.channel_id),
        message_ts: id(sent.message_ts),
        thread_id: id(sent.thread_id),
        ..TaskSource::default()
    }
}

/// The source a request may give a task. The app sends back the one of a task
/// it deleted, for Undo. An extension names only its own record: `refs` are
/// the task's links. Any other client gives none.
pub(crate) fn sent(sent: &Value, session: &Session, refs: &[String]) -> Option<TaskSource> {
    let sent: TaskSource = serde_json::from_value(sent.clone()).ok()?;
    if let Some(extension) = session.token_extension_id() {
        return of_extension(sent, extension, refs);
    }
    if !session.app() {
        return None;
    }
    if let Some(extension) = sent.extension.clone() {
        return of_extension(sent, &extension, refs);
    }
    let known = crate::routes::ai::service_name(sent.service.as_deref().unwrap_or(""));
    let service = sent.service.clone().filter(|_| known.is_some());
    let host = service.as_deref().map_or(Host::Any, Host::Listed);
    let url = sent.url.as_deref().and_then(|url| address(url, host));
    let name = known.map(str::to_string).or_else(|| name(&sent.name))?;
    Some(TaskSource {
        url,
        name,
        service,
        ..cleaned(sent)
    })
}

/// A source of `extension`'s own record. What only a service's message has is
/// left out, so that it can't pass for one.
fn of_extension(sent: TaskSource, extension: &str, refs: &[String]) -> Option<TaskSource> {
    let record = |id: &String| record_links::reference(&format!("{extension}/{id}"));
    let linked = || {
        refs.iter()
            .find_map(|link| link.strip_prefix(extension)?.strip_prefix('/'))
            .map(str::to_string)
    };
    let record_id = sent.record_id.clone().filter(record).or_else(linked);
    let url = sent.url.as_deref().and_then(|url| address(url, Host::Any));
    let clean = cleaned(sent);
    let dated = clean
        .date
        .zip(clean.date_kind)
        .filter(|(_, kind)| EXTENSION_DATES.contains(&kind.as_str()));
    let (date, date_kind) = dated.unzip();
    Some(TaskSource {
        extension: Some(extension.to_string()),
        name: extension.to_string(),
        url,
        place: clean.place,
        date,
        date_kind,
        record_id,
        ..TaskSource::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_kept_only_as_https_on_the_services_own_host() {
        let mcp = Host::Beside("https://mcp.example.com/mcp");
        for (text, of, kept) in [
            (
                "https://studio.slack.com/archives/C1/p1",
                Host::Listed("slack"),
                true,
            ),
            (
                "http://studio.slack.com/archives/C1/p1",
                Host::Listed("slack"),
                false,
            ),
            (
                "https://slack.com.evil.test/archives/C1",
                Host::Listed("slack"),
                false,
            ),
            (
                "https://evilslack.com/archives/C1/p1",
                Host::Listed("slack"),
                false,
            ),
            (
                "https://github.com/mona/notes/pull/1",
                Host::Listed("github"),
                true,
            ),
            (
                "https://github.com@evil.test/mona",
                Host::Listed("github"),
                false,
            ),
            (
                "https://mona@github.com/mona",
                Host::Listed("github"),
                false,
            ),
            (
                "https://github.com:8443/mona",
                Host::Listed("github"),
                false,
            ),
            ("javascript:alert(1)", Host::Any, false),
            ("https://example.com/item/1", mcp, true),
            ("https://app.example.com/item/1", mcp, true),
            ("https://badexample.com/item/1", mcp, false),
            (
                "https://other.workers.dev/1",
                Host::Beside("https://mine.workers.dev/mcp"),
                false,
            ),
            ("https://intranet/1", Host::Any, false),
        ] {
            assert_eq!(address(text, of).is_some(), kept, "{text}");
        }
    }

    #[test]
    fn a_text_of_a_service_is_one_line_and_cut() {
        assert_eq!(
            name(" Mona\n\t<b>Lee</b> ").as_deref(),
            Some("Mona <b>Lee</b>")
        );
        assert_eq!(name("\u{202e}evil\u{2066}").as_deref(), Some("evil"));
        assert_eq!(name("\u{200b}\n"), None);
        assert_eq!(name(&"x".repeat(80)), Some("x".repeat(80)));
        let cut = name(&"é".repeat(500)).unwrap();
        assert_eq!(cut.chars().count(), NAME);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn an_extension_cannot_pass_for_a_service() {
        let sent = TaskSource {
            service: Some("slack".into()),
            extension: Some("study".into()),
            name: "Slack".into(),
            person: Some("Mona".into()),
            place: Some("Cell biology".into()),
            date: Some("2026-12-12".into()),
            date_kind: Some("sent".into()),
            message_ts: Some("1766350000.000100".into()),
            ..TaskSource::default()
        };
        let kept = of_extension(sent, "people", &["people/ab-1".into()]).unwrap();
        assert_eq!(
            kept,
            TaskSource {
                extension: Some("people".into()),
                name: "people".into(),
                place: Some("Cell biology".into()),
                record_id: Some("ab-1".into()),
                ..TaskSource::default()
            }
        );
    }
}
