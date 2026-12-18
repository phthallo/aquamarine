//! An iCalendar (RFC 5545) document for a saved view's calendar feed. The
//! server places each occurrence itself, so events carry no rules and no
//! zones: timed ones are in UTC and all-day ones are dates.
use chrono::{NaiveDate, NaiveDateTime};

/// When an event happens.
#[derive(Clone, Debug, PartialEq)]
pub enum When {
    /// From the first day to the last, both included.
    Days(NaiveDate, NaiveDate),
    /// From start to end, in UTC.
    Utc(NaiveDateTime, NaiveDateTime),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    /// Unique within the feed and the same from one fetch to the next.
    pub uid: String,
    pub summary: String,
    pub when: When,
    pub description: Option<String>,
    pub location: Option<String>,
    pub url: Option<String>,
    /// When the record last changed, in UTC.
    pub stamp: NaiveDateTime,
}

/// The whole document: `name` titles the calendar in the app that
/// subscribes to it.
pub fn write(name: &str, events: &[Event]) -> String {
    let mut out = String::new();
    for line in [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Aquamarine//Saved view//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
    ] {
        push(&mut out, line);
    }
    push(&mut out, &format!("X-WR-CALNAME:{}", text(name)));
    for event in events {
        push(&mut out, "BEGIN:VEVENT");
        push(&mut out, &format!("UID:{}", text(&event.uid)));
        push(&mut out, &format!("DTSTAMP:{}", utc(event.stamp)));
        match event.when {
            When::Days(first, last) => {
                let last = last.max(first);
                push(&mut out, &format!("DTSTART;VALUE=DATE:{}", date(first)));
                push(
                    &mut out,
                    &format!("DTEND;VALUE=DATE:{}", date(last.succ_opt().unwrap_or(last))),
                );
            }
            When::Utc(start, end) => {
                push(&mut out, &format!("DTSTART:{}", utc(start)));
                push(&mut out, &format!("DTEND:{}", utc(end.max(start))));
            }
        }
        push(&mut out, &format!("SUMMARY:{}", text(&event.summary)));
        if let Some(d) = event
            .description
            .as_deref()
            .filter(|d| !d.trim().is_empty())
        {
            push(&mut out, &format!("DESCRIPTION:{}", text(d)));
        }
        if let Some(l) = event.location.as_deref().filter(|l| !l.trim().is_empty()) {
            push(&mut out, &format!("LOCATION:{}", text(l)));
        }
        if let Some(u) = event.url.as_deref().filter(|u| !u.trim().is_empty()) {
            push(&mut out, &format!("URL:{}", u.replace(['\r', '\n'], "")));
        }
        push(&mut out, "TRANSP:TRANSPARENT");
        push(&mut out, "END:VEVENT");
    }
    push(&mut out, "END:VCALENDAR");
    out
}

fn date(d: NaiveDate) -> String {
    d.format("%Y%m%d").to_string()
}

fn utc(t: NaiveDateTime) -> String {
    t.format("%Y%m%dT%H%M%SZ").to_string()
}

/// A TEXT value: backslash, semicolon and comma escaped, line breaks as
/// `\n`, other control characters dropped.
fn text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let value = value.replace("\r\n", "\n").replace('\r', "\n");
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' => out.push_str("\\n"),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Appends `line` folded to 75 octets a line, never inside a character,
/// each continuation starting with a space, and ended with CRLF.
fn push(out: &mut String, line: &str) {
    let mut width = 0;
    for c in line.chars() {
        let len = c.len_utf8();
        if width + len > 75 {
            out.push_str("\r\n ");
            width = 1;
        }
        out.push(c);
        width += len;
    }
    out.push_str("\r\n");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    fn day(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    fn event(when: When) -> Event {
        Event {
            uid: "task-1@aquamarine".into(),
            summary: "Pay rent".into(),
            when,
            description: None,
            location: None,
            url: None,
            stamp: at("2026-12-01 09:00"),
        }
    }

    #[test]
    fn all_day_end_is_the_day_after_the_last() {
        let doc = write(
            "Bills",
            &[event(When::Days(day("2026-12-19"), day("2026-12-19")))],
        );
        assert!(doc.contains("DTSTART;VALUE=DATE:20261219\r\nDTEND;VALUE=DATE:20261220\r\n"));
        assert!(doc.starts_with("BEGIN:VCALENDAR\r\n"));
        assert!(doc.ends_with("END:VCALENDAR\r\n"));
    }

    #[test]
    fn timed_events_are_utc_and_never_end_before_they_start() {
        let doc = write(
            "x",
            &[event(When::Utc(
                at("2026-12-19 10:00"),
                at("2026-12-19 09:00"),
            ))],
        );
        assert!(doc.contains("DTSTART:20261219T100000Z\r\nDTEND:20261219T100000Z\r\n"));
    }

    #[test]
    fn text_is_escaped() {
        let mut e = event(When::Utc(at("2026-12-19 10:00"), at("2026-12-19 11:00")));
        e.summary = "Rent; water, power\\gas\nline two\u{7}".into();
        let doc = write("a,b", &[e]);
        assert!(doc.contains("SUMMARY:Rent\\; water\\, power\\\\gas\\nline two\r\n"));
        assert!(doc.contains("X-WR-CALNAME:a\\,b\r\n"));
    }

    #[test]
    fn long_lines_fold_at_75_octets_on_character_boundaries() {
        let mut e = event(When::Utc(at("2026-12-19 10:00"), at("2026-12-19 11:00")));
        e.summary = "é".repeat(100);
        let doc = write("x", &[e]);
        for line in doc.split("\r\n") {
            assert!(line.len() <= 75, "{line}");
        }
        let unfolded = doc.replace("\r\n ", "");
        assert!(unfolded.contains(&format!("SUMMARY:{}\r\n", "é".repeat(100))));
    }
}
