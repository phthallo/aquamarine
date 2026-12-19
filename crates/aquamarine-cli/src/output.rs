//! What aq prints for people. `--json` prints the server's own records
//! instead.
use chrono::{DateTime, NaiveDate};
use chrono_tz::Tz;
use serde_json::Value;

pub const UNDO_HINT: &str = "undo: aq undo";

fn text<'a>(record: &'a Value, key: &str) -> Option<&'a str> {
    record
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

/// A record's title, or what it is when its title is encrypted.
pub fn title(record: &Value, what: &str) -> String {
    text(record, "title")
        .or_else(|| text(record, "name"))
        .map_or_else(|| format!("(encrypted {what})"), str::to_string)
}

/// `HH:MM` of an instant, on the workspace's clock.
pub fn clock(instant: &str, zone: Tz) -> Option<String> {
    DateTime::parse_from_rfc3339(instant)
        .ok()
        .map(|at| at.with_timezone(&zone).format("%H:%M").to_string())
}

/// When a task is planned or due, as a short phrase.
fn when(task: &Value, today: NaiveDate, zone: Tz) -> Option<String> {
    if let Some(at) = text(task, "scheduled_at")
        && let Ok(at) = DateTime::parse_from_rfc3339(at)
    {
        let at = at.with_timezone(&zone);
        return Some(if at.date_naive() == today {
            at.format("%H:%M").to_string()
        } else {
            at.format("%a %-d %b %H:%M").to_string()
        });
    }
    let due = NaiveDate::parse_from_str(text(task, "due_on")?, "%Y-%m-%d").ok()?;
    Some(if due == today {
        "today".into()
    } else {
        format!("due {}", due.format("%a %-d %b"))
    })
}

pub fn task_line(task: &Value, today: NaiveDate, zone: Tz) -> String {
    let name = title(task, "task");
    match when(task, today, zone) {
        Some(when) => format!("{name} ({when})"),
        None => name,
    }
}

/// The receipt for tasks `aq add` made.
pub fn added(tasks: &[Value], today: NaiveDate, zone: Tz) -> String {
    let lines: Vec<String> = tasks.iter().map(|t| task_line(t, today, zone)).collect();
    match lines.as_slice() {
        [one] => format!("Added task: {one} ({UNDO_HINT})"),
        many => format!(
            "Added {} tasks ({UNDO_HINT}):\n{}",
            many.len(),
            many.iter()
                .map(|l| format!("  {l}"))
                .collect::<Vec<_>>()
                .join("\n")
        ),
    }
}

fn section(out: &mut Vec<String>, heading: &str, lines: Vec<String>) {
    if lines.is_empty() {
        return;
    }
    out.push(format!("{heading}:"));
    out.extend(lines.into_iter().map(|l| format!("  {l}")));
}

fn list<'a>(answer: &'a Value, key: &str) -> &'a [Value] {
    answer
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// `GET /today`, as sections.
pub fn today(answer: &Value, today: NaiveDate, zone: Tz) -> String {
    let mut out = vec![today.format("%A %-d %B").to_string()];
    let tasks = |key: &str| {
        list(answer, key)
            .iter()
            .map(|t| task_line(t, today, zone))
            .collect::<Vec<_>>()
    };
    let events = list(answer, "events")
        .iter()
        .map(|e| {
            let name = title(e, "event");
            if e.get("all_day").and_then(Value::as_bool) == Some(true) {
                format!("{name} (all day)")
            } else {
                match text(e, "starts_at").and_then(|at| clock(at, zone)) {
                    Some(at) => format!("{at} {name}"),
                    None => name,
                }
            }
        })
        .collect();
    section(&mut out, "Events", events);
    section(&mut out, "Planned", tasks("scheduled"));
    section(&mut out, "Due", tasks("due"));
    section(&mut out, "Overdue", tasks("overdue"));
    let routines = list(answer, "routines")
        .iter()
        .map(|r| title(r, "routine"))
        .collect();
    section(&mut out, "Routines", routines);
    if out.len() == 1 {
        out.push("Nothing planned.".into());
    }
    out.join("\n")
}

/// `GET /search`, grouped by kind.
pub fn search(answer: &Value) -> String {
    let mut out = Vec::new();
    let pages = list(answer, "pages")
        .iter()
        .map(|p| match text(p, "snippet") {
            Some(snippet) => format!("{}: {}", title(p, "note"), snippet.trim()),
            None => title(p, "note"),
        })
        .collect();
    section(&mut out, "Notes", pages);
    for (key, heading, what) in [
        ("tasks", "Tasks", "task"),
        ("projects", "Projects", "project"),
        ("events", "Events", "event"),
        ("routines", "Routines", "routine"),
    ] {
        let lines = list(answer, key).iter().map(|r| title(r, what)).collect();
        section(&mut out, heading, lines);
    }
    if out.is_empty() {
        // The server cannot read encrypted notes, so it cannot search them.
        return "No matches. Encrypted notes are searched only in the app.".into();
    }
    out.join("\n")
}

/// `aq focus status`.
pub fn focus(session: Option<&Value>, zone: Tz) -> String {
    let Some(session) = session else {
        return "Not focusing.".into();
    };
    let on = text(session, "task_title").unwrap_or("no task");
    let since = text(session, "started_at")
        .and_then(|at| clock(at, zone))
        .unwrap_or_default();
    let minutes = session
        .get("planned_minutes")
        .and_then(Value::as_i64)
        .unwrap_or_default();
    format!("Focusing on {on} since {since}, for {minutes} minutes.")
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn day() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 19).unwrap()
    }

    #[test]
    fn a_receipt_names_the_task_and_how_to_undo_it() {
        let task = json!({ "title": "call mum", "due_on": "2026-12-25", "scheduled_at": "2026-12-25T04:00:00Z" });
        assert_eq!(
            added(&[task], day(), chrono_tz::Australia::Sydney),
            "Added task: call mum (Fri 25 Dec 15:00) (undo: aq undo)"
        );
        let two = [
            json!({ "title": "a" }),
            json!({ "title": "b", "due_on": "2026-12-19" }),
        ];
        assert_eq!(
            added(&two, day(), chrono_tz::UTC),
            "Added 2 tasks (undo: aq undo):\n  a\n  b (today)"
        );
    }

    #[test]
    fn today_lists_only_sections_with_something_in_them() {
        let answer = json!({
            "events": [
                { "title": "Standup", "starts_at": "2026-12-19T09:30:00+00:00", "all_day": false },
                { "title": null, "ciphertext": "x", "all_day": true }
            ],
            "scheduled": [], "due": [{ "title": "Pay rent", "due_on": "2026-12-19" }],
            "overdue": [], "routines": [{ "name": "Morning" }]
        });
        assert_eq!(
            today(&answer, day(), chrono_tz::UTC),
            "Saturday 19 December\nEvents:\n  09:30 Standup\n  (encrypted event) (all day)\nDue:\n  Pay rent (today)\nRoutines:\n  Morning"
        );
        assert_eq!(
            today(&json!({}), day(), chrono_tz::UTC),
            "Saturday 19 December\nNothing planned."
        );
    }

    #[test]
    fn search_groups_matches_and_says_when_there_are_none() {
        let answer = json!({ "pages": [{ "title": "Trip", "snippet": " pack boots " }], "tasks": [{ "title": "Book train" }] });
        assert_eq!(
            search(&answer),
            "Notes:\n  Trip: pack boots\nTasks:\n  Book train"
        );
        assert_eq!(
            search(&json!({ "pages": [] })),
            "No matches. Encrypted notes are searched only in the app."
        );
    }

    #[test]
    fn focus_says_what_runs() {
        let session = json!({ "task_title": "Write", "started_at": "2026-12-19T10:00:00Z", "planned_minutes": 25 });
        assert_eq!(
            focus(Some(&session), chrono_tz::UTC),
            "Focusing on Write since 10:00, for 25 minutes."
        );
        assert_eq!(focus(None, chrono_tz::UTC), "Not focusing.");
    }
}
