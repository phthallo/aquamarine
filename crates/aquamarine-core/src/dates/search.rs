//! Dates in a search query. A daily note is titled YYYY-MM-DD, so a query
//! that reads as a date, or part of one ("december", "dec 2026", "14 dec",
//! "14/12", "2026-12", "monday"), finds the daily notes on it however the
//! date is written. The server and the device (crates/aquamarine-wasm) both
//! search with this.
use chrono::{Datelike, NaiveDate};

use super::phrases::{DateOrder, MONTH_NAMES, MONTHS, day_name};
use crate::typo::{self, WEEKDAYS};

/// Part of a date: the year, month, day of the month and weekday (0 for
/// Monday) a daily note's date must have, where given.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct DayPattern {
    pub year: Option<i32>,
    pub month: Option<u32>,
    pub day: Option<u32>,
    pub weekday: Option<u32>,
}

impl DayPattern {
    pub fn matches(&self, date: NaiveDate) -> bool {
        self.year.is_none_or(|y| y == date.year())
            && self.month.is_none_or(|m| m == date.month())
            && self.day.is_none_or(|d| d == date.day())
            && self
                .weekday
                .is_none_or(|w| w == date.weekday().num_days_from_monday())
    }
}

/// Whether `title` is a daily note's, YYYY-MM-DD, on a date one of
/// `patterns` holds.
pub fn daily_title_matches(title: &str, patterns: &[DayPattern]) -> bool {
    let shaped = title.len() == 10
        && title.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        });
    shaped
        && NaiveDate::parse_from_str(title, "%Y-%m-%d")
            .is_ok_and(|date| patterns.iter().any(|p| p.matches(date)))
}

/// Words that are a month or a day as well as an ordinary word ("may",
/// "sun"): on their own they search as words, and only read as a date next
/// to a number or another date word.
pub(super) const ALSO_WORDS: [&str; 7] = ["may", "march", "mar", "sat", "sun", "wed", "mon"];

/// Whether `word` can name a day or a month on its own, also as an ordinary
/// word ("march") or from today ("tomorrow", the "week" of "next week").
pub(crate) fn may_name_a_day(word: &str, order: Option<DateOrder>) -> bool {
    const FROM_TODAY: [&str; 9] = [
        "today",
        "tonight",
        "tomorrow",
        "yesterday",
        "week",
        "weekend",
        "month",
        "year",
        "next",
    ];
    let lower = word.to_lowercase();
    ALSO_WORDS.contains(&lower.as_str())
        || FROM_TODAY.contains(&lower.as_str())
        || !day_patterns(word, order).is_empty()
}

/// The readings of `query` as part of a date, or none when a word of it is
/// not part of one. A day and month written as numbers that could each be
/// the month ("3/4") read as `order` says, or both ways when it says
/// nothing. A year or a number alone is no date: text search finds those.
pub fn day_patterns(query: &str, order: Option<DateOrder>) -> Vec<DayPattern> {
    let query = query.trim().to_lowercase();
    let mut month = None;
    let mut weekday = None;
    let mut year = None;
    let mut loose: Vec<u32> = Vec::new();
    let mut groups: Vec<Vec<&str>> = Vec::new();
    let mut words = 0;
    let mut also_word = false;
    for word in query
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|w| !w.is_empty())
    {
        let word = word.trim_end_matches('.');
        if word == "of" {
            continue;
        }
        words += 1;
        if word.contains(['/', '-']) {
            let parts: Vec<&str> = word.split(['/', '-']).collect();
            if parts.len() > 3
                || parts
                    .iter()
                    .any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()))
            {
                return Vec::new();
            }
            groups.push(parts);
        } else if let Some(n) = number(word) {
            if word.len() <= 2 || ordinal(word) {
                loose.push(n);
            } else if word.len() == 4 {
                if year.replace(n as i32).is_some() {
                    return Vec::new();
                }
            } else {
                return Vec::new();
            }
        } else if let Some(m) = month_of(word) {
            if month.replace(m).is_some() {
                return Vec::new();
            }
            also_word |= ALSO_WORDS.contains(&word);
        } else if let Some(w) = weekday_of(word) {
            if weekday.replace(w).is_some() {
                return Vec::new();
            }
            also_word |= ALSO_WORDS.contains(&word);
        } else {
            return Vec::new();
        }
    }
    if groups.len() > 1 || (also_word && words == 1) {
        return Vec::new();
    }
    let base = DayPattern {
        year,
        month,
        day: None,
        weekday,
    };
    let mut readings = match groups.pop() {
        Some(parts) => {
            if month.is_some() || !loose.is_empty() {
                return Vec::new();
            }
            numeric(&parts, order, year)
                .into_iter()
                .map(|p| DayPattern { weekday, ..p })
                .collect()
        }
        None => {
            if month.is_none() && weekday.is_none() {
                return Vec::new();
            }
            match loose.as_slice() {
                [] => vec![base],
                [day] if month.is_some() => vec![DayPattern {
                    day: Some(*day),
                    ..base
                }],
                _ => return Vec::new(),
            }
        }
    };
    readings.retain(|p| {
        p.month.is_none_or(|m| (1..=12).contains(&m)) && p.day.is_none_or(|d| (1..=31).contains(&d))
    });
    readings.dedup();
    readings
}

/// The digits of `word`, or of an ordinal such as "14th".
pub(super) fn number(word: &str) -> Option<u32> {
    let digits = if ordinal(word) {
        &word[..word.len() - 2]
    } else {
        word
    };
    (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
        .then(|| digits.parse().ok())?
}

fn ordinal(word: &str) -> bool {
    word.len() > 2
        && ["st", "nd", "rd", "th"].iter().any(|s| word.ends_with(s))
        && word[..word.len() - 2].bytes().all(|b| b.is_ascii_digit())
}

/// "2026-12", "2026-12-03", "14/12", "14/12/2026" as day patterns.
fn numeric(parts: &[&str], order: Option<DateOrder>, year: Option<i32>) -> Vec<DayPattern> {
    let n = |s: &str| s.parse::<u32>().ok();
    let pattern = |year: Option<i32>, month, day| DayPattern {
        year,
        month,
        day,
        weekday: None,
    };
    match parts {
        [y, m] if y.len() == 4 && year.is_none() => vec![pattern(y.parse().ok(), n(m), None)],
        [y, m, d] if y.len() == 4 && year.is_none() => vec![pattern(y.parse().ok(), n(m), n(d))],
        [a, b] if a.len() <= 2 && b.len() <= 2 => day_month(n(a), n(b), order, year),
        [a, b, y] if a.len() <= 2 && b.len() <= 2 && y.len() == 4 && year.is_none() => {
            day_month(n(a), n(b), order, y.parse().ok())
        }
        _ => Vec::new(),
    }
}

fn day_month(
    a: Option<u32>,
    b: Option<u32>,
    order: Option<DateOrder>,
    year: Option<i32>,
) -> Vec<DayPattern> {
    let (Some(a), Some(b)) = (a, b) else {
        return Vec::new();
    };
    let dm = DayPattern {
        year,
        month: Some(b),
        day: Some(a),
        weekday: None,
    };
    let md = DayPattern {
        year,
        month: Some(a),
        day: Some(b),
        weekday: None,
    };
    match order {
        _ if a > 12 => vec![dm],
        _ if b > 12 => vec![md],
        Some(DateOrder::DayMonth) => vec![dm],
        Some(DateOrder::MonthDay) => vec![md],
        None => vec![dm, md],
    }
}

/// The month (1 to 12) a word names, as `phrases` reads months, or one
/// typo away from a month's full name when the word is six letters or
/// more ("decmber"), two from eight.
fn month_of(word: &str) -> Option<u32> {
    let index = |name: &str| {
        MONTHS
            .iter()
            .position(|m| name.starts_with(m))
            .map(|i| i as u32 + 1)
    };
    if MONTH_NAMES.split('|').any(|name| name == word) {
        return index(word);
    }
    let len = word.chars().count();
    let allow = match len {
        8.. => 2,
        6..=7 => 1,
        _ => return None,
    };
    let mut close = MONTH_NAMES
        .split('|')
        .filter(|name| name.len() > 4)
        .filter(|name| typo::distance(word, name, allow) <= allow);
    let first = close.next()?;
    close.next().is_none().then(|| index(first))?
}

/// The weekday (0 for Monday) a word names, its short forms and typos as
/// `phrases` reads them.
fn weekday_of(word: &str) -> Option<u32> {
    let name = day_name(word).or_else(|| typo::day(word))?;
    WEEKDAYS.iter().position(|d| *d == name).map(|i| i as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Table {
        titles: Vec<String>,
        cases: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        query: String,
        order: Option<String>,
        titles: Vec<String>,
    }

    /// The shared table: the client's search test reads it too.
    #[test]
    fn finds_the_daily_notes_a_date_query_names() {
        let table: Table =
            serde_json::from_str(include_str!("search_cases.json")).expect("cases are JSON");
        for case in table.cases {
            let order = case.order.as_deref().and_then(DateOrder::of_format);
            let patterns = day_patterns(&case.query, order);
            let found: Vec<String> = table
                .titles
                .iter()
                .filter(|t| daily_title_matches(t, &patterns))
                .cloned()
                .collect();
            assert_eq!(found, case.titles, "{:?} ({:?})", case.query, case.order);
        }
    }
}
