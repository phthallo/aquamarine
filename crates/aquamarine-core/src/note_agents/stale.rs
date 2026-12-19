//! G18, the contradiction check: lines that still read as future although
//! their day has passed ("due Friday"), and "to be decided" lines that a
//! newer linked note settles ("Venue: TBD" against "Venue: Town Hall").
use std::sync::LazyLock;

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::{LineKind, lines, occurrences, overlaps, protected, words};
use crate::typo;

/// A note newer than the one checked that links to it or that it links to.
#[derive(Clone, Debug, Deserialize)]
pub struct Newer {
    pub title: String,
    /// YYYY-MM-DD: the day it was last edited.
    pub date: String,
    pub body: String,
}

/// One line and what it should read now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LineEdit {
    pub line: String,
    pub text: String,
    /// Why, in a few words for the popover: "Friday was 5 Dec", "Newer:
    /// Venue confirmed (12 Dec)".
    pub reason: String,
    /// The newer note's title, for a settled line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// The lines of `body` to update. `written_on` is the day the note was
/// written, when all of it was written that day; without it relative days
/// can't be read, and only settled lines are found. `today` is the
/// member's day.
pub fn stale_lines(
    body: &str,
    written_on: Option<NaiveDate>,
    today: NaiveDate,
    newer: &[Newer],
) -> Vec<LineEdit> {
    let mut newer: Vec<(&Newer, NaiveDate)> = newer
        .iter()
        .filter_map(|n| Some((n, NaiveDate::parse_from_str(&n.date, "%Y-%m-%d").ok()?)))
        .collect();
    newer.sort_by_key(|n| std::cmp::Reverse(n.1));
    let mut out = Vec::new();
    for (line, kind) in lines(body) {
        if kind != LineKind::Text || occurrences(body, line) > 1 || done_task(line) {
            continue;
        }
        let edit =
            settled(line, &newer).or_else(|| written_on.and_then(|on| passed(line, on, today)));
        out.extend(edit);
    }
    out
}

fn done_task(line: &str) -> bool {
    let t = line.trim_start();
    ["- [x]", "- [X]", "* [x]", "* [X]", "+ [x]", "+ [X]"]
        .iter()
        .any(|p| t.starts_with(p))
}

/// A day phrase that points ahead of the day it was written.
enum Ahead {
    Tomorrow,
    Weekday { day: Weekday, next: bool },
    NextWeek,
}

/// Words before a weekday that make it a day ahead: "due Friday", "by
/// fri", "this Thursday". A bare weekday may be a name ("Pizza Friday").
const CUES: &[&str] = &[
    "due", "by", "on", "this", "next", "until", "till", "til", "before", "coming", "from", "for",
];

fn weekday(word: &str) -> Option<Weekday> {
    let full = match word {
        "mon" => "monday",
        "tue" | "tues" => "tuesday",
        "wed" | "weds" => "wednesday",
        "thu" | "thur" | "thurs" => "thursday",
        "fri" => "friday",
        "sat" => "saturday",
        "sun" => "sunday",
        w if typo::WEEKDAYS.contains(&w) => w,
        w => typo::day(w).filter(|d| *d != "tomorrow")?,
    };
    full.parse().ok()
}

fn tomorrow(word: &str) -> bool {
    matches!(
        word,
        "tomorrow" | "tmrw" | "tmw" | "tmr" | "tomorow" | "tommorow" | "tommorrow"
    ) || typo::day(word) == Some("tomorrow")
}

/// The first phrase in `line` that reads as a day still to come: its byte
/// range (with "this", "next" or "coming", without "due" or "by") and what
/// it says.
fn ahead(line: &str) -> Option<(std::ops::Range<usize>, Ahead)> {
    let kept = protected(line);
    let tokens: Vec<_> = words(line)
        .into_iter()
        .filter(|(r, _)| !overlaps(r, &kept))
        .collect();
    let lower: Vec<String> = tokens.iter().map(|(_, w)| w.to_lowercase()).collect();
    for (i, word) in lower.iter().enumerate() {
        let before = i.checked_sub(1).map(|p| lower[p].as_str());
        let shift = matches!(before, Some("this" | "next" | "coming"));
        let start = if shift {
            tokens[i - 1].0.start
        } else {
            tokens[i].0.start
        };
        if tomorrow(word) {
            return Some((tokens[i].0.start..tokens[i].0.end, Ahead::Tomorrow));
        }
        if word == "next" && matches!(lower.get(i + 1).map(String::as_str), Some("week" | "wk")) {
            return Some((tokens[i].0.start..tokens[i + 1].0.end, Ahead::NextWeek));
        }
        if let Some(day) = weekday(word)
            && before.is_some_and(|b| CUES.contains(&b))
        {
            let next = before == Some("next");
            return Some((start..tokens[i].0.end, Ahead::Weekday { day, next }));
        }
    }
    None
}

fn label(day: NaiveDate, today: NaiveDate) -> String {
    if day.year() == today.year() {
        day.format("%a %-d %b").to_string()
    } else {
        day.format("%a %-d %b %Y").to_string()
    }
}

fn short(day: NaiveDate, today: NaiveDate) -> String {
    if day.year() == today.year() {
        day.format("%-d %b").to_string()
    } else {
        day.format("%-d %b %Y").to_string()
    }
}

/// A line whose day phrase, read from `on`, has passed by `today`.
fn passed(line: &str, on: NaiveDate, today: NaiveDate) -> Option<LineEdit> {
    let (range, what) = ahead(line)?;
    let monday = on - Duration::days(i64::from(on.weekday().num_days_from_monday()));
    let (day, written, reason) = match what {
        Ahead::Tomorrow => {
            let day = on + Duration::days(1);
            (
                day,
                label(day, today),
                format!("Tomorrow was {}", short(day, today)),
            )
        }
        Ahead::Weekday { day: wd, next } => {
            let offset = i64::from(wd.num_days_from_monday());
            let day = if next {
                monday + Duration::days(7 + offset)
            } else {
                let ahead = (offset - i64::from(on.weekday().num_days_from_monday())).rem_euclid(7);
                on + Duration::days(ahead)
            };
            let name = format!("{wd:?}");
            let name = full_name(&name);
            (
                day,
                label(day, today),
                format!("{name} was {}", short(day, today)),
            )
        }
        Ahead::NextWeek => {
            let start = monday + Duration::days(7);
            // The week has passed once its Sunday has.
            (
                start + Duration::days(6),
                format!("the week of {}", short(start, today)),
                format!("Next week was {}", short(start, today)),
            )
        }
    };
    (day < today).then(|| LineEdit {
        line: line.to_string(),
        text: format!("{}{written}{}", &line[..range.start], &line[range.end..]),
        reason,
        source: None,
    })
}

fn full_name(short: &str) -> &'static str {
    match short {
        "Mon" => "Monday",
        "Tue" => "Tuesday",
        "Wed" => "Wednesday",
        "Thu" => "Thursday",
        "Fri" => "Friday",
        "Sat" => "Saturday",
        _ => "Sunday",
    }
}

const LEAD: &str = r"^(?P<pre>\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?)";
const OPEN: &str = r"t\.?b\.?[cda]\.?|tdb|to be (?:decided|confirmed|announced|sorted|booked)|\?+|unknown|not sure(?: yet)?|undecided|pending|not decided(?: yet)?|still deciding";

/// "Venue: TBD", "- **Date** – tbc?", "Caterer = ???".
static UNSETTLED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i){LEAD}(?P<key>[^:\n=]{{2,40}}?)\s*(?::|–|—|\s-|=)\s*(?P<val>{OPEN})\s*[?.!]*\s*$"
    ))
    .expect("a valid pattern")
});

/// "Venue: Town Hall", "Venue confirmed: Town Hall", "The venue is Town
/// Hall", "venue booked at the Town Hall".
static SETTLED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i){LEAD}(?P<key>[^:\n=]{{2,60}}?)\s*(?:(?::|–|—|\s-|=)|\s(?:is|was|will be|confirmed|now|set|booked|decided|moved to|changed to|locked in|final(?:ised|ized)?)\b:?)\s*(?P<val>.+?)\s*[.!]?\s*$"
    ))
    .expect("a valid pattern")
});

static OPEN_VALUE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r"(?i)^(?:{OPEN})\s*[?.!]*$")).expect("a valid pattern"));

/// Words around a key that don't name what it is.
const KEY_NOISE: &[&str] = &[
    "the",
    "our",
    "a",
    "final",
    "confirmed",
    "is",
    "now",
    "booked",
    "set",
    "decided",
    "update",
    "updated",
    "actual",
    "new",
    "finalised",
    "finalized",
];
/// Words a value may start with that only say it is settled.
const VALUE_NOISE: &[&str] = &[
    "confirmed",
    "as",
    "at",
    "for",
    "now",
    "set",
    "to",
    "booked",
    "final",
    "finally",
    "decided",
    "on",
    "is",
    "will",
    "be",
];

fn key_words(key: &str) -> String {
    let plain: String = key
        .chars()
        .filter(|c| !matches!(c, '*' | '_' | '`'))
        .collect();
    words(&plain)
        .into_iter()
        .map(|(_, w)| w.to_lowercase())
        .filter(|w| !KEY_NOISE.contains(&w.as_str()))
        .collect::<Vec<_>>()
        .join(" ")
}

fn same_key(a: &str, b: &str) -> bool {
    !a.is_empty() && (a == b || (a.chars().count() >= 5 && typo::distance(a, b, 1) <= 1))
}

fn value_of(raw: &str) -> Option<String> {
    let mut rest = raw.trim();
    loop {
        let first = rest.split_whitespace().next().unwrap_or_default();
        let bare = first.trim_end_matches(':').to_lowercase();
        if VALUE_NOISE.contains(&bare.as_str()) && rest.len() > first.len() {
            rest = rest[first.len()..].trim_start();
        } else {
            break;
        }
    }
    let value = rest.trim_end_matches(['.', '!']).trim();
    (!value.is_empty() && value.chars().count() <= 80 && !OPEN_VALUE.is_match(value))
        .then(|| value.to_string())
}

/// An open line that the newest of `newer` with the same key settles.
fn settled(line: &str, newer: &[(&Newer, NaiveDate)]) -> Option<LineEdit> {
    let open = UNSETTLED.captures(line)?;
    let key = key_words(open.name("key")?.as_str());
    let val = open.name("val")?;
    for (note, date) in newer {
        for (other, kind) in lines(&note.body) {
            if kind != LineKind::Text {
                continue;
            }
            let Some(found) = SETTLED.captures(other) else {
                continue;
            };
            if !same_key(&key_words(found.name("key")?.as_str()), &key) {
                continue;
            }
            let Some(value) = value_of(found.name("val")?.as_str()) else {
                continue;
            };
            let end = line.trim_end().len();
            return Some(LineEdit {
                line: line.to_string(),
                text: format!(
                    "{}{value}{}",
                    &line[..val.start()],
                    &line[end.max(val.end())..]
                ),
                reason: format!("Newer: {} ({})", note.title, date.format("%-d %b")),
                source: Some(note.title.clone()),
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(text: &str) -> NaiveDate {
        NaiveDate::parse_from_str(text, "%Y-%m-%d").unwrap()
    }

    /// Written on Wednesday 2 December 2026, read on Tuesday 15 December.
    fn check(line: &str) -> Option<(String, String)> {
        stale_lines(line, Some(day("2026-12-02")), day("2026-12-15"), &[])
            .pop()
            .map(|e| (e.text, e.reason))
    }

    #[test]
    fn past_days_as_people_write_them() {
        let cases: &[(&str, &str, &str)] = &[
            (
                "Catering quote due Friday",
                "Catering quote due Fri 4 Dec",
                "Friday was 4 Dec",
            ),
            ("quote due fri", "quote due Fri 4 Dec", "Friday was 4 Dec"),
            (
                "send it by Fridy",
                "send it by Fri 4 Dec",
                "Friday was 4 Dec",
            ),
            (
                "- [ ] call venue on thurs",
                "- [ ] call venue on Thu 3 Dec",
                "Thursday was 3 Dec",
            ),
            (
                "Book room this Thursday",
                "Book room Thu 3 Dec",
                "Thursday was 3 Dec",
            ),
            ("Review next Monday", "Review Mon 7 Dec", "Monday was 7 Dec"),
            (
                "ask Priya tomorrow",
                "ask Priya Thu 3 Dec",
                "Tomorrow was 3 Dec",
            ),
            (
                "ask Priya tmrw",
                "ask Priya Thu 3 Dec",
                "Tomorrow was 3 Dec",
            ),
            (
                "ask Priya 2moro!",
                "ask Priya Thu 3 Dec!",
                "Tomorrow was 3 Dec",
            ),
            (
                "Sponsors reply next wk",
                "Sponsors reply the week of 7 Dec",
                "Next week was 7 Dec",
            ),
            ("Due Tuesday", "Due Tue 8 Dec", "Tuesday was 8 Dec"),
            ("meet on sat", "meet on Sat 5 Dec", "Saturday was 5 Dec"),
        ];
        for (line, text, reason) in cases {
            assert_eq!(
                check(line),
                Some((text.to_string(), reason.to_string())),
                "{line}"
            );
        }
    }

    #[test]
    fn leaves_days_still_ahead_names_and_done_tasks() {
        for line in [
            "Pizza Friday was fun",
            "Friday drinks",
            "- [x] call venue tomorrow",
            "`due Friday`",
            "> due Friday",
            "Sunday roast recipe",
            "see [due Friday](Plan.md)",
        ] {
            assert_eq!(check(line), None, "{line}");
        }
        // Read on Thursday 3 December, Friday 4 December is still ahead,
        // and so is next Friday, the 11th.
        for line in ["due Friday", "due next Friday", "next week"] {
            let early = stale_lines(line, Some(day("2026-12-02")), day("2026-12-03"), &[]);
            assert!(early.is_empty(), "{line}");
        }
        // Without the day it was written, nothing relative is read.
        assert!(stale_lines("due Friday", None, day("2026-12-10"), &[]).is_empty());
    }

    fn newer(title: &str, date: &str, body: &str) -> Newer {
        Newer {
            title: title.into(),
            date: date.into(),
            body: body.into(),
        }
    }

    #[test]
    fn open_lines_a_newer_note_settles() {
        let notes = [
            newer(
                "Venue confirmed",
                "2026-12-12",
                "Venue confirmed: Town Hall.\nCaterer: Dosa Hut",
            ),
            newer("Older", "2026-12-01", "Venue: Library"),
        ];
        let cases: &[(&str, &str)] = &[
            ("Venue: TBD", "Venue: Town Hall"),
            ("- venue - tbc?", "- venue - Town Hall"),
            ("**Venue**: to be confirmed", "**Venue**: Town Hall"),
            ("Venu: ???", "Venu: Town Hall"),
            ("- [ ] Caterer = not sure yet", "- [ ] Caterer = Dosa Hut"),
            ("Caterer: T.B.D.", "Caterer: Dosa Hut"),
        ];
        for (line, text) in cases {
            let found = stale_lines(line, None, day("2026-12-20"), &notes);
            assert_eq!(found.len(), 1, "{line}");
            assert_eq!(found[0].text, *text, "{line}");
            assert_eq!(found[0].reason, "Newer: Venue confirmed (12 Dec)");
        }
    }

    #[test]
    fn settled_lines_in_other_phrasings() {
        for body in [
            "The venue is Town Hall",
            "venue is confirmed as Town Hall",
            "Venue booked at Town Hall",
            "- Venue: Town Hall",
            "Venue – Town Hall.",
        ] {
            let notes = [newer("Plan", "2026-12-12", body)];
            let found = stale_lines("Venue: TBD", None, day("2026-12-20"), &notes);
            assert_eq!(
                found.first().map(|e| e.text.as_str()),
                Some("Venue: Town Hall"),
                "{body}"
            );
        }
    }

    #[test]
    fn leaves_lines_nothing_settles() {
        let notes = [newer(
            "Plan",
            "2026-12-12",
            "Venue: TBD\nDate: 14 Feb\n```\nVenue: Hall\n```",
        )];
        for line in [
            "Venue: TBD",
            "Venue: Town Hall",
            "Budget: TBD",
            "We still need a venue",
        ] {
            assert!(
                stale_lines(line, None, day("2026-12-20"), &notes).is_empty(),
                "{line}"
            );
        }
    }
}
