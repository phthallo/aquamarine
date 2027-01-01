//! Google's copy of a scheduled task, read into the task. The outbox
//! ([`super::events`]) knows what was changed here and not sent yet, so any
//! other difference was made in Google.
use chrono::{NaiveDateTime, TimeZone};
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use super::events::{DESCRIPTION, STATUS, TASK, TIME, TITLE};
use super::text;
use crate::changes::Changes;
use crate::integrations::{Connection, Error, Link, mark_outside, wrote};
use crate::params;
use crate::routes::ai::web_search::decoded;
use crate::routes::tasks::{self, Stored, Ws};
use crate::time;
use crate::webhooks::Events;

/// The longest title and duration a task takes.
const TITLE_CHARS: usize = 300;
const DAY: i64 = 24 * 60;

/// The start and end of Google's copy, and whether it lasts all day.
pub(super) type Times = (NaiveDateTime, NaiveDateTime, bool);

/// Writes what changed in Google to `task`, except for the fields that wait
/// to be sent.
pub(super) async fn read(
    conn: &mut PgConnection,
    ws: &Ws,
    changes: &mut Changes,
    connection: &Connection,
    task: Uuid,
    copy: &Value,
    times: Times,
) -> Result<(), Error> {
    let before = tasks::find_for_update(conn, ws, &task.to_string()).await?;
    let held = match waiting(conn, connection.id, task).await? {
        Some((action, _)) if action == "created" => {
            [TITLE, DESCRIPTION, TIME].map(String::from).to_vec()
        }
        Some((_, fields)) => fields,
        None => Vec::new(),
    };
    let after = merged(&before, &held, copy, times, ws);
    if after.f != before.f {
        if wrote(after.f.title.as_deref(), before.f.title.as_deref())
            || wrote(after.f.notes.as_deref(), before.f.notes.as_deref())
        {
            mark_outside(conn, connection, TASK, task).await?;
        }
        tasks::save(conn, changes, ws, &before, after, None).await?;
    }
    Ok(())
}

/// Google no longer has the event of `task`. That unschedules the task,
/// unless it was scheduled or reopened here since the last sync: then it
/// keeps its time and the event is made again.
pub(super) async fn cancelled(
    conn: &mut PgConnection,
    ws: &Ws,
    connection: &Connection,
    task: Uuid,
) -> Result<Events, Error> {
    let before = tasks::find_for_update(conn, ws, &task.to_string()).await?;
    let waiting = waiting(conn, connection.id, task).await?;
    let link = Link::for_record(conn, connection.id, TASK, task).await?;
    if let Some(link) = &link {
        Link::destroy(conn, link.id).await?;
    }
    let open = before.f.scheduled_at.is_some() && !before.closed();
    let changed_here = waiting.is_some_and(|(action, fields)| {
        // A created row with a link is a task that was deleted and is back.
        (action == "created" && link.is_some()) || fields.iter().any(|f| f == TIME || f == STATUS)
    });
    if open && changed_here {
        sqlx::query(
            "UPDATE calendar_pushes SET action = 'created', fields = '{}', external_id = NULL, \
             external_calendar_id = NULL, external_version = NULL, refused = NULL, \
             revision = revision + 1 WHERE connection_id = $1 AND event_id = $2",
        )
        .bind(connection.id)
        .bind(task)
        .execute(&mut *conn)
        .await?;
        return Ok(Events::new(ws.account_id));
    }
    sqlx::query("DELETE FROM calendar_pushes WHERE connection_id = $1 AND event_id = $2")
        .bind(connection.id)
        .bind(task)
        .execute(&mut *conn)
        .await?;
    // Still pushed to the other providers. Whoever cancelled the event
    // caused it, so a workflow it starts has the provider's limited reach.
    let mut changes = Changes::new(ws.account_id);
    changes.by_provider(&connection.provider);
    if open {
        let mut after = before.clone();
        // The event was the next time. Any other is still planned, and gets an
        // event once `tasks::times::settle_due` makes it the next one: what a
        // provider changed isn't sent back to it.
        after.take_next();
        tasks::save(conn, &mut changes, ws, &before, after, None).await?;
    }
    Ok(changes.save(conn).await?)
}

/// The action and fields of the task's outbox row, locked.
async fn waiting(
    conn: &mut PgConnection,
    connection: Uuid,
    task: Uuid,
) -> Result<Option<(String, Vec<String>)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT action, fields FROM calendar_pushes WHERE connection_id = $1 AND event_id = $2 \
         FOR UPDATE",
    )
    .bind(connection)
    .bind(task)
    .fetch_optional(&mut *conn)
    .await
}

/// `task` with the values of Google's copy, except for the `held` fields and
/// values that say the same.
fn merged(
    task: &Stored,
    held: &[String],
    copy: &Value,
    (starts, ends, all_day): Times,
    ws: &Ws,
) -> Stored {
    let free = |field: &str| !held.iter().any(|h| h == field);
    let mut after = task.clone();

    let title = text(copy.get("summary")).unwrap_or_default();
    let title: String = title.trim().chars().take(TITLE_CHARS).collect();
    let title = title.trim_end();
    if free(TITLE) && !params::blank(title) && task.f.title.as_deref().map(str::trim) != Some(title)
    {
        after.f.title = Some(title.to_string());
    }

    let description = text(copy.get("description")).unwrap_or_default();
    let notes = task.f.notes.as_deref().unwrap_or_default();
    if free(DESCRIPTION) && description.trim() != notes.trim() {
        let read = plain(&description);
        if read != plain(notes) {
            after.f.notes = Some(read);
        }
    }

    let Some(at) = task.f.scheduled_at.filter(|_| free(TIME) && !task.closed()) else {
        return after;
    };
    if all_day {
        // Only the day is known, so the task keeps its time of day and its
        // duration.
        let day = time::date_in(starts, ws.zone);
        if day != time::date_in(at, ws.zone) {
            let clock = ws.zone.from_utc_datetime(&at).time();
            after.f.scheduled_at = Some(time::local(ws.zone, day.and_time(clock)));
        }
        return after;
    }
    if time::utc_text(starts) != time::utc_text(at) {
        after.f.scheduled_at = Some(starts);
    }
    let minutes = ((ends - starts).num_seconds() as f64 / 60.0).round() as i64;
    let minutes = minutes.clamp(1, DAY);
    if minutes != task.effective_duration(ws) {
        after.f.duration_minutes = Some(minutes);
    }
    after
}

/// The tags Google's editor writes, and those of text pasted into it. Any
/// other `<` is part of the text.
const TAGS: [&str; 32] = [
    "a",
    "b",
    "blockquote",
    "br",
    "code",
    "div",
    "em",
    "font",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "html-blob",
    "i",
    "img",
    "li",
    "ol",
    "p",
    "pre",
    "s",
    "span",
    "strong",
    "sub",
    "sup",
    "table",
    "td",
    "tr",
    "u",
    "ul",
];

/// Those that stay in their line.
const INLINE: [&str; 15] = [
    "a",
    "b",
    "code",
    "em",
    "font",
    "html-blob",
    "i",
    "img",
    "s",
    "span",
    "strong",
    "sub",
    "sup",
    "td",
    "u",
];

/// A description without its markup. Lines, list items and the addresses of
/// links stay.
fn plain(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    // Where the text of an open link starts, and its address.
    let mut open: Option<(usize, String)> = None;
    let mut rest = html;
    while let Some(at) = rest.find('<') {
        out.push_str(&decoded(&rest[..at]));
        rest = &rest[at..];
        let Some((name, closes, len)) = tag(rest) else {
            out.push('<');
            rest = &rest[1..];
            continue;
        };
        let source = &rest[..len];
        rest = &rest[len..];
        let block = !INLINE.contains(&name.as_str()) && !out.is_empty() && !out.ends_with('\n');
        if name == "br" || block {
            out.push('\n');
        }
        match (name.as_str(), closes) {
            ("li", false) => out.push_str("- "),
            ("a", false) => open = href(source).map(|url| (out.len(), url)),
            ("a", true) => {
                if let Some((start, url)) = open.take() {
                    let shown = bare(&out[start..]);
                    if shown != bare(&url) {
                        out.push_str(&format!(" ({url})"));
                    }
                }
            }
            _ => {}
        }
    }
    out.push_str(&decoded(rest));
    out.replace('\u{a0}', " ")
        .replace('\r', "")
        .trim()
        .to_string()
}

/// The name of the tag at the start of `text`, whether it closes an element,
/// and its length.
fn tag(text: &str) -> Option<(String, bool, usize)> {
    let inner = text.strip_prefix('<')?;
    let closes = inner.starts_with('/');
    let inner = inner.strip_prefix('/').unwrap_or(inner);
    let end = inner.find(|c: char| !c.is_ascii_alphanumeric() && c != '-')?;
    let name = inner[..end].to_ascii_lowercase();
    let after = inner[end..].chars().next()?;
    if !TAGS.contains(&name.as_str()) || !(matches!(after, '>' | '/') || after.is_whitespace()) {
        return None;
    }
    Some((name, closes, text.find('>')? + 1))
}

/// The web address a link's tag names.
fn href(tag: &str) -> Option<String> {
    // Same byte offsets as `tag`.
    let value = &tag[tag.to_ascii_lowercase().find("href=")? + 5..];
    let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let url = decoded(value[1..].split(quote).next()?);
    url.starts_with("http").then_some(url)
}

/// An address as people write it.
fn bare(url: &str) -> &str {
    let url = url.trim();
    url.strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url)
        .trim_end_matches('/')
}

#[cfg(test)]
mod tests {
    use aquamarine_core::api::tasks::Status;
    use serde_json::json;

    use super::*;

    #[test]
    fn a_description_loses_its_markup_and_nothing_else() {
        for (html, expected) in [
            ("Bring the form\n\n  - and a pen", None),
            ("a < b and <T> is a type, 3 <b", None),
            (
                "<p>Bring <b>the form</b></p><p>AT&amp;T&nbsp;bill</p>",
                Some("Bring the form\nAT&T bill"),
            ),
            (
                "One<br>two<br><br>four<ul><li>x</li><li>y</li></ul>end",
                Some("One\ntwo\n\nfour\n- x\n- y\nend"),
            ),
            (
                "<a href=\"https://a.example/x?b=1&amp;c=2\">Agenda</a>, \
                 <a href=\"http://b.example/\">b.example</a>",
                Some("Agenda (https://a.example/x?b=1&c=2), b.example"),
            ),
            ("&lt;b&gt; makes text bold", Some("<b> makes text bold")),
            ("<html-blob><br></html-blob>", Some("")),
        ] {
            assert_eq!(plain(html), expected.unwrap_or(html), "{html}");
        }
    }

    fn at(text: &str) -> NaiveDateTime {
        text.parse().unwrap()
    }

    #[test]
    fn a_task_takes_only_what_changed_in_google() {
        let ws = Ws {
            account_id: Uuid::nil(),
            zone: "Australia/Sydney".parse().unwrap(),
            home: "Australia/Sydney".parse().unwrap(),
            default_minutes: 30,
            date_order: None,
        };
        let mut task = Stored::new();
        task.f.title = Some("Write report".into());
        task.f.notes = Some("**Two** pages\n\n- figures".into());
        task.f.status = Status::Planned;
        // 9:15 on 23 December in Sydney.
        task.f.scheduled_at = Some(at("2026-12-22T22:15:00"));
        let copy = json!({
            "summary": "Write report",
            "description": "**Two** pages<br><br>- figures",
        });
        let times = (at("2026-12-22T22:15:00"), at("2026-12-22T22:45:00"), false);
        let merge = |task: &Stored, held: &[&str], copy: &Value, times: Times| {
            let held: Vec<String> = held.iter().map(|h| h.to_string()).collect();
            merged(task, &held, copy, times, &ws).f
        };

        // The same text in Google's markup, and the default duration.
        assert!(merge(&task, &[], &copy, times) == task.f);

        let theirs = json!({ "summary": "Theirs", "description": "One page" });
        let later = (at("2026-12-23T01:00:00"), at("2026-12-23T02:00:00"), false);
        let after = merge(&task, &[], &theirs, later);
        assert_eq!(after.title.as_deref(), Some("Theirs"));
        assert_eq!(after.notes.as_deref(), Some("One page"));
        assert_eq!(after.scheduled_at, Some(later.0));
        assert_eq!(after.duration_minutes, Some(60));

        // Changed here as well.
        let all = [TITLE, DESCRIPTION, TIME];
        assert!(merge(&task, &all, &theirs, later) == task.f);
        let after = merge(&task, &[TIME], &theirs, later);
        assert_eq!(after.title.as_deref(), Some("Theirs"));
        assert_eq!(after.scheduled_at, task.f.scheduled_at);

        // An emptied title is not taken, emptied notes are, and a title or a
        // length a task cannot have is cut.
        let after = merge(&task, &[], &json!({ "summary": " " }), times);
        assert_eq!(after.title, task.f.title);
        assert_eq!(after.notes.as_deref(), Some(""));
        let long = json!({ "summary": "é".repeat(400) });
        let days = (times.0, at("2026-12-25T22:15:00"), false);
        let after = merge(&task, &[], &long, days);
        assert_eq!(after.title, Some("é".repeat(300)));
        assert_eq!(after.duration_minutes, Some(1440));

        // All day on 24 and 25 December in Sydney: 9:15 on the 24th.
        let days = (at("2026-12-23T13:00:00"), at("2026-12-25T13:00:00"), true);
        let after = merge(&task, &[], &copy, days);
        assert_eq!(after.scheduled_at, Some(at("2026-12-23T22:15:00")));
        assert_eq!(after.duration_minutes, None);
        // All day on the day it is already on.
        let day = (at("2026-12-22T13:00:00"), at("2026-12-23T13:00:00"), true);
        assert!(merge(&task, &[], &copy, day) == task.f);

        // Finished here, and its event not removed yet.
        task.f.status = Status::Done;
        assert_eq!(
            merge(&task, &[], &copy, later).scheduled_at,
            task.f.scheduled_at
        );
    }
}
