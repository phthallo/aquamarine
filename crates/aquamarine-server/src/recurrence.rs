//! Repeating calendar events: the rule an event's `recurrence` column
//! holds, the occurrences it gives, and the phrases that name one.
//!
//! A rule is the subset of an iCalendar RRULE this calendar draws:
//! `FREQ` (DAILY, WEEKLY, MONTHLY, YEARLY), `INTERVAL`, `BYDAY` (weekly
//! only), and `UNTIL` or `COUNT`. The words "daily", "weekdays", "weekly",
//! "monthly" and "yearly" are rules too. Occurrences keep the event's wall
//! clock in the event's own zone, so a 10:00 class stays at 10:00 across a
//! clock change.
use std::fmt;
use std::sync::LazyLock;

use chrono::{Datelike, Days, Months, NaiveDate, NaiveDateTime, TimeZone, Weekday};
use chrono_tz::Tz;
use regex::Regex;

use crate::time;

const MAX_INTERVAL: u32 = 99;
const MAX_COUNT: u32 = 999;
/// The most occurrences one event gives one request.
const MAX_OCCURRENCES: usize = 1000;
/// The most periods stepped through to reach a request's range.
const MAX_PERIODS: u64 = 100_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Freq {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Rule {
    pub(crate) freq: Freq,
    pub(crate) interval: u32,
    /// Weekly only, Monday first; empty is the weekday the event starts on.
    pub(crate) days: Vec<Weekday>,
    /// The last date, on the event's clock, an occurrence may start on.
    pub(crate) until: Option<NaiveDate>,
    /// How many occurrences there are, skipped ones included.
    pub(crate) count: Option<u32>,
}

const CODES: [(&str, Weekday); 7] = [
    ("MO", Weekday::Mon),
    ("TU", Weekday::Tue),
    ("WE", Weekday::Wed),
    ("TH", Weekday::Thu),
    ("FR", Weekday::Fri),
    ("SA", Weekday::Sat),
    ("SU", Weekday::Sun),
];

const WORK_WEEK: [Weekday; 5] = [
    Weekday::Mon,
    Weekday::Tue,
    Weekday::Wed,
    Weekday::Thu,
    Weekday::Fri,
];

impl Rule {
    fn every(freq: Freq) -> Self {
        Self {
            freq,
            interval: 1,
            days: Vec::new(),
            until: None,
            count: None,
        }
    }

    /// The rule `text` holds, or none when it is not one this calendar draws.
    pub(crate) fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        match text.to_ascii_lowercase().as_str() {
            "daily" => return Some(Self::every(Freq::Daily)),
            "weekly" => return Some(Self::every(Freq::Weekly)),
            "monthly" => return Some(Self::every(Freq::Monthly)),
            "yearly" => return Some(Self::every(Freq::Yearly)),
            "weekdays" => {
                return Some(Self {
                    days: WORK_WEEK.to_vec(),
                    ..Self::every(Freq::Weekly)
                });
            }
            _ => {}
        }
        let text = text
            .strip_prefix("RRULE:")
            .or_else(|| text.strip_prefix("rrule:"))
            .unwrap_or(text);
        let mut freq = None;
        let mut rule = Self::every(Freq::Daily);
        for part in text.split(';').filter(|part| !part.is_empty()) {
            let (key, value) = part.split_once('=')?;
            let value = value.trim().to_ascii_uppercase();
            match key.trim().to_ascii_uppercase().as_str() {
                "FREQ" => {
                    freq = Some(match value.as_str() {
                        "DAILY" => Freq::Daily,
                        "WEEKLY" => Freq::Weekly,
                        "MONTHLY" => Freq::Monthly,
                        "YEARLY" => Freq::Yearly,
                        _ => return None,
                    });
                }
                "INTERVAL" => {
                    rule.interval = value
                        .parse()
                        .ok()
                        .filter(|n| (1..=MAX_INTERVAL).contains(n))?;
                }
                "BYDAY" => {
                    for code in value.split(',') {
                        let (_, day) = CODES.iter().find(|(c, _)| *c == code.trim())?;
                        rule.days.push(*day);
                    }
                }
                "UNTIL" => rule.until = Some(until_date(&value)?),
                "COUNT" => {
                    rule.count = Some(value.parse().ok().filter(|n| (1..=MAX_COUNT).contains(n))?);
                }
                "WKST" if value == "MO" => {}
                _ => return None,
            }
        }
        rule.freq = freq?;
        if (rule.freq != Freq::Weekly && !rule.days.is_empty())
            || (rule.until.is_some() && rule.count.is_some())
        {
            return None;
        }
        rule.days.sort_by_key(Weekday::num_days_from_monday);
        rule.days.dedup();
        Some(rule)
    }

    /// The local dates occurrences start on, in order, with each one's
    /// place in the series. Without a count the dates may begin at the
    /// period holding `near` instead of at `first`.
    fn dates(&self, first: NaiveDate, near: NaiveDate) -> impl Iterator<Item = (u32, NaiveDate)> {
        let days = if self.days.is_empty() {
            vec![first.weekday()]
        } else {
            self.days.clone()
        };
        let week = first - Days::new(first.weekday().num_days_from_monday().into());
        let step = u64::from(self.interval);
        let freq = self.freq;
        let skip = if self.count.is_some() {
            0
        } else {
            self.periods_before(first, week, near)
        };
        (skip..skip + MAX_PERIODS)
            .flat_map(move |k| -> Vec<NaiveDate> {
                let months = |n: u64| {
                    u32::try_from(n)
                        .ok()
                        .and_then(|n| first.checked_add_months(Months::new(n)))
                };
                match freq {
                    Freq::Daily => first
                        .checked_add_days(Days::new(k * step))
                        .into_iter()
                        .collect(),
                    Freq::Weekly => days
                        .iter()
                        .filter_map(|day| {
                            let offset = 7 * k * step + u64::from(day.num_days_from_monday());
                            week.checked_add_days(Days::new(offset))
                        })
                        .filter(|date| *date >= first)
                        .collect(),
                    Freq::Monthly => months(k * step).into_iter().collect(),
                    Freq::Yearly => months(12 * k * step).into_iter().collect(),
                }
            })
            .enumerate()
            .map(|(index, date)| (u32::try_from(index).unwrap_or(u32::MAX), date))
    }

    /// Whole periods that end before `near`, less one for safety.
    fn periods_before(&self, first: NaiveDate, week: NaiveDate, near: NaiveDate) -> u64 {
        let step = i64::from(self.interval);
        let months = i64::from(near.year() - first.year()) * 12 + i64::from(near.month())
            - i64::from(first.month());
        let periods = match self.freq {
            Freq::Daily => (near - first).num_days() / step,
            Freq::Weekly => (near - week).num_days() / (7 * step),
            Freq::Monthly => months / step,
            Freq::Yearly => months / (12 * step),
        };
        u64::try_from(periods - 1).unwrap_or(0)
    }

    /// The rule in words, as a proposal shows it: "every 2 weeks on Mon and
    /// Wed until 12 Dec 2026".
    pub(crate) fn describe(&self) -> String {
        let unit = match self.freq {
            Freq::Daily => "day",
            Freq::Weekly => "week",
            Freq::Monthly => "month",
            Freq::Yearly => "year",
        };
        let mut out = if self.interval == 1 && self.days == WORK_WEEK {
            "every weekday".to_string()
        } else {
            let mut out = match self.interval {
                1 => format!("every {unit}"),
                n => format!("every {n} {unit}s"),
            };
            if !self.days.is_empty() {
                let names: Vec<String> = self.days.iter().map(Weekday::to_string).collect();
                let list = match names.split_last() {
                    Some((last, rest)) if !rest.is_empty() => {
                        format!("{} and {last}", rest.join(", "))
                    }
                    _ => names.concat(),
                };
                out.push_str(&format!(" on {list}"));
            }
            out
        };
        if let Some(until) = self.until {
            out.push_str(&format!(" until {}", until.format("%-d %b %Y")));
        }
        if let Some(count) = self.count {
            out.push_str(&format!(", {count} times"));
        }
        out
    }
}

impl fmt::Display for Rule {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let freq = match self.freq {
            Freq::Daily => "DAILY",
            Freq::Weekly => "WEEKLY",
            Freq::Monthly => "MONTHLY",
            Freq::Yearly => "YEARLY",
        };
        write!(f, "FREQ={freq}")?;
        if self.interval != 1 {
            write!(f, ";INTERVAL={}", self.interval)?;
        }
        if !self.days.is_empty() {
            let codes: Vec<&str> = self
                .days
                .iter()
                .filter_map(|day| CODES.iter().find(|(_, d)| d == day).map(|(code, _)| *code))
                .collect();
            write!(f, ";BYDAY={}", codes.join(","))?;
        }
        if let Some(until) = self.until {
            write!(f, ";UNTIL={}", until.format("%Y%m%d"))?;
        }
        if let Some(count) = self.count {
            write!(f, ";COUNT={count}")?;
        }
        Ok(())
    }
}

/// `UNTIL`'s date: `YYYYMMDD`, with or without a time after it, or
/// `YYYY-MM-DD`.
fn until_date(value: &str) -> Option<NaiveDate> {
    let day = value.split('T').next()?;
    NaiveDate::parse_from_str(day, "%Y%m%d")
        .or_else(|_| NaiveDate::parse_from_str(day, "%Y-%m-%d"))
        .ok()
}

/// The zone an event repeats in: its own, or `fallback` for an event that
/// has none (one from a connected calendar).
pub(crate) fn zone(timezone: Option<&str>, fallback: Tz) -> Tz {
    timezone.and_then(|z| z.parse().ok()).unwrap_or(fallback)
}

/// The dates an event's `excluded_dates` column holds: `YYYY-MM-DD`s joined
/// with commas. Anything else in it is passed over.
pub(crate) fn excluded(column: &str) -> Vec<NaiveDate> {
    column
        .split(',')
        .filter_map(|date| NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d").ok())
        .collect()
}

/// The occurrences of an event from `starts` to `ends` that overlap
/// `from..to`, earliest first: those of its rule less the excluded dates,
/// or the event itself when it has no rule this calendar draws. `zone` is
/// the event's own.
pub(crate) fn occurrences(
    recurrence: Option<&str>,
    excluded_dates: &str,
    (starts, ends): (NaiveDateTime, NaiveDateTime),
    (from, to): (NaiveDateTime, NaiveDateTime),
    zone: Tz,
) -> Vec<(NaiveDateTime, NaiveDateTime)> {
    let Some(rule) = recurrence.and_then(Rule::parse) else {
        return if starts < to && ends > from {
            vec![(starts, ends)]
        } else {
            Vec::new()
        };
    };
    let skipped = excluded(excluded_dates);
    let first = zone.from_utc_datetime(&starts).naive_local();
    let length = zone.from_utc_datetime(&ends).naive_local() - first;
    // An occurrence that started before the range can still reach into it.
    let reach = Days::new(u64::try_from(length.num_days()).unwrap_or(0) + 1);
    let near = time::date_in(from, zone) - reach;
    let mut last = time::date_in(to, zone) + Days::new(1);
    if let Some(until) = rule.until {
        last = last.min(until);
    }
    let mut out = Vec::new();
    for (index, date) in rule.dates(first.date(), near) {
        if date > last || rule.count.is_some_and(|count| index >= count) {
            break;
        }
        if date < near || skipped.contains(&date) {
            continue;
        }
        let local = date.and_time(first.time());
        let start = time::local(zone, local);
        let end = time::local(zone, local + length);
        if start < to && end > from {
            out.push((start, end));
            if out.len() >= MAX_OCCURRENCES {
                break;
            }
        }
    }
    out
}

/// A repeat a typed line names, and the line without the words that named it.
#[derive(Debug, PartialEq)]
pub(crate) struct Phrase {
    pub(crate) rule: Rule,
    /// The date the line says the repeat starts on.
    pub(crate) start: Option<NaiveDate>,
    pub(crate) rest: String,
}

struct Patterns {
    day: Regex,
    every_days: Regex,
    plural_days: Regex,
    on_days: Regex,
    weekdays: Regex,
    every_unit: Regex,
    word: Regex,
    until: Regex,
    starting: Regex,
    span: Regex,
    times: Regex,
    month_first: Regex,
    day_first: Regex,
}

static PATTERNS: LazyLock<Patterns> = LazyLock::new(|| {
    // Day names, their usual short forms and a few common misspellings.
    let day = "(?:mon(?:day)?|tue(?:s(?:day)?)?|tuseday|wed(?:s|nesday)?|wednsday|wendesday\
               |thu(?:r(?:s(?:day)?)?)?|thurday|thrusday|fri(?:day)?|firday|sat(?:urday)?\
               |satuday|sun(?:day)?)s?";
    let full = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s";
    let join = r"(?:\s*,\s*(?:and\s+)?|\s*[/&+]\s*|\s+and\s+|\s+)";
    let list = format!(r"{day}(?:{join}{day})*");
    let month = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?\
                 |sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
    let ordinal = r"\d{1,2}(?:st|nd|rd|th)?";
    let year = r"(?:,?\s+\d{4})?";
    let date = format!(
        r"(\d{{4}}-\d{{2}}-\d{{2}}|{month}\.?\s+{ordinal}{year}|{ordinal}\s+(?:of\s+)?{month}\.?{year})"
    );
    let number = r"(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
    let re = |pattern: String| Regex::new(&pattern).expect("a valid pattern");
    Patterns {
        day: re(format!(r"(?i)\b{day}\b")),
        every_days: re(format!(
            r"(?i)\b(?:every|each)\s+(?:(other|second|2nd)\s+)?({list})\b"
        )),
        plural_days: re(format!(
            r"(?i)\b(?:on\s+)?({full}(?:{join}{day})*)\b"
        )),
        on_days: re(format!(r"(?i)\bon\s+({list})\b")),
        weekdays: re(r"(?i)\b(?:(?:every|each)\s+week\s?days?|weekdays)\b".to_string()),
        every_unit: re(
            r"(?i)\b(?:every|each)\s+(?:(other|second|2nd|third|3rd|two|three|four|\d{1,2})\s+)?(day|week|month|year)s?\b"
                .to_string(),
        ),
        word: re(
            r"(?i)\b(daily|everyday|weekly|monthly|yearly|annually|fortnightly|bi-?weekly)\b"
                .to_string(),
        ),
        until: re(format!(
            r"(?i)\b(?:until|till|til|through|thru|ending|ends)\s+(?:on\s+)?{date}\b"
        )),
        starting: re(format!(
            r"(?i)\b(?:starting|starts|from|beginning)\s+(?:on\s+)?{date}\b"
        )),
        span: re(format!(r"(?i)\bfor\s+{number}\s+(day|week|month|year)s?\b")),
        times: re(format!(r"(?i)\b{number}\s+times\b")),
        month_first: re(format!(
            r"(?i)^({month})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s+(\d{{4}}))?$"
        )),
        day_first: re(format!(
            r"(?i)^(\d{{1,2}})(?:st|nd|rd|th)?\s+(?:of\s+)?({month})\.?(?:,?\s+(\d{{4}}))?$"
        )),
    }
});

/// The repeat `line` names, if it names one: "every mon and wed", "each
/// weekday", "fortnightly on tuesdays", "every 3 days", with "until 12
/// dec", "for 10 weeks" or "8 times" as its end and "starting 12 jan" as
/// its first day.
pub(crate) fn phrase(line: &str, today: NaiveDate) -> Option<Phrase> {
    let p = &*PATTERNS;
    let (mut rule, mut rest) = repeat(line)?;
    if rule.freq == Freq::Weekly
        && rule.days.is_empty()
        && let Some((days, without)) = [&p.on_days, &p.plural_days]
            .into_iter()
            .find_map(|re| cut(&rest, re))
            .map(|(caps, without)| (day_list(&caps[1]), without))
    {
        rule.days = days;
        rest = without;
    }
    if let Some((date, without)) = dated(&rest, &p.until, today) {
        rule.until = Some(date);
        rest = without;
    } else if let Some((count, without)) = counted(&rest, &rule) {
        rule.count = Some(count);
        rest = without;
    }
    let mut start = None;
    if let Some((date, without)) = dated(&rest, &p.starting, today) {
        start = Some(date);
        rest = without;
    }
    Some(Phrase { rule, start, rest })
}

/// The frequency, interval and weekdays `line` names, and the line without
/// them.
fn repeat(line: &str) -> Option<(Rule, String)> {
    let p = &*PATTERNS;
    if let Some((caps, rest)) = cut(line, &p.every_days) {
        let rule = Rule {
            interval: if caps.get(1).is_some() { 2 } else { 1 },
            days: day_list(&caps[2]),
            ..Rule::every(Freq::Weekly)
        };
        return Some((rule, rest));
    }
    if let Some((_, rest)) = cut(line, &p.weekdays) {
        let rule = Rule {
            days: WORK_WEEK.to_vec(),
            ..Rule::every(Freq::Weekly)
        };
        return Some((rule, rest));
    }
    if let Some((caps, rest)) = cut(line, &p.every_unit) {
        let interval = match caps.get(1).map(|m| m.as_str().to_lowercase()) {
            None => 1,
            Some(word) => match word.as_str() {
                "other" | "second" | "2nd" | "two" => 2,
                "third" | "3rd" | "three" => 3,
                "four" => 4,
                digits => digits
                    .parse()
                    .ok()
                    .filter(|n| (1..=MAX_INTERVAL).contains(n))?,
            },
        };
        let freq = match caps[2].to_lowercase().as_str() {
            "day" => Freq::Daily,
            "week" => Freq::Weekly,
            "month" => Freq::Monthly,
            _ => Freq::Yearly,
        };
        return Some((
            Rule {
                interval,
                ..Rule::every(freq)
            },
            rest,
        ));
    }
    if let Some((caps, rest)) = cut(line, &p.word) {
        let rule = match caps[1].to_lowercase().as_str() {
            "daily" | "everyday" => Rule::every(Freq::Daily),
            "weekly" => Rule::every(Freq::Weekly),
            "monthly" => Rule::every(Freq::Monthly),
            "yearly" | "annually" => Rule::every(Freq::Yearly),
            _ => Rule {
                interval: 2,
                ..Rule::every(Freq::Weekly)
            },
        };
        return Some((rule, rest));
    }
    let (caps, rest) = cut(line, &p.plural_days)?;
    let rule = Rule {
        days: day_list(&caps[1]),
        ..Rule::every(Freq::Weekly)
    };
    Some((rule, rest))
}

/// The first match of `re` in `text` that is not the start of a longer
/// word ("every Friday's"), and the text without it.
fn cut<'t>(text: &'t str, re: &Regex) -> Option<(regex::Captures<'t>, String)> {
    re.captures_iter(text).find_map(|caps| {
        let whole = caps.get(0)?;
        let mut after = text[whole.end()..].chars();
        if matches!(after.next(), Some('\'' | '’')) && after.next().is_some_and(char::is_alphabetic)
        {
            return None;
        }
        Some((caps, without(text, whole.range())))
    })
}

/// `text` without `range`, and without a comma that led into it.
fn without(text: &str, range: std::ops::Range<usize>) -> String {
    let before = text[..range.start].trim_end();
    let before = before.strip_suffix(',').unwrap_or(before);
    format!("{before} {}", &text[range.end..])
}

/// The weekdays a list such as "mon, wed and fri" names, Monday first.
fn day_list(list: &str) -> Vec<Weekday> {
    let mut days: Vec<Weekday> = PATTERNS
        .day
        .find_iter(list)
        .filter_map(|name| {
            let name = name.as_str().to_lowercase();
            Some(match name.get(..2)? {
                "mo" => Weekday::Mon,
                "tu" => Weekday::Tue,
                "we" => Weekday::Wed,
                "th" => Weekday::Thu,
                "fr" | "fi" => Weekday::Fri,
                "sa" => Weekday::Sat,
                _ => Weekday::Sun,
            })
        })
        .collect();
    days.sort_by_key(Weekday::num_days_from_monday);
    days.dedup();
    days
}

/// The date after `re`'s keyword, and the text without both.
fn dated(text: &str, re: &Regex, today: NaiveDate) -> Option<(NaiveDate, String)> {
    re.captures_iter(text).find_map(|caps| {
        let whole = caps.get(0)?;
        let date = named_date(&caps[1], today)?;
        Some((date, without(text, whole.range())))
    })
}

/// "2026-12-12", "dec 12", "12th of December 2026". Without a year it is
/// the next such day, today included.
fn named_date(text: &str, today: NaiveDate) -> Option<NaiveDate> {
    let p = &*PATTERNS;
    if let Ok(date) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        return Some(date);
    }
    let (month, day, year) = if let Some(caps) = p.month_first.captures(text) {
        (
            caps.get(1)?.as_str(),
            caps.get(2)?.as_str(),
            caps.get(3).map(|m| m.as_str()),
        )
    } else {
        let caps = p.day_first.captures(text)?;
        (
            caps.get(2)?.as_str(),
            caps.get(1)?.as_str(),
            caps.get(3).map(|m| m.as_str()),
        )
    };
    const MONTHS: [&str; 12] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let month = month.to_lowercase();
    let month = u32::try_from(MONTHS.iter().position(|m| month.starts_with(m))? + 1).ok()?;
    let day: u32 = day.parse().ok()?;
    if let Some(year) = year {
        return NaiveDate::from_ymd_opt(year.parse().ok()?, month, day);
    }
    let this_year = NaiveDate::from_ymd_opt(today.year(), month, day);
    match this_year {
        Some(date) if date >= today => Some(date),
        _ => NaiveDate::from_ymd_opt(today.year() + 1, month, day).or(this_year),
    }
}

/// How many occurrences "for 10 weeks" or "8 times" leaves `rule`, and the
/// text without those words. A length the rule's period does not divide
/// ("every month for 10 days") is left in the text.
fn counted(text: &str, rule: &Rule) -> Option<(u32, String)> {
    let p = &*PATTERNS;
    if let Some((caps, rest)) = cut(text, &p.times) {
        return Some((quantity(&caps[1])?, rest));
    }
    let (caps, rest) = cut(text, &p.span)?;
    let n = quantity(&caps[1])?;
    let per_week = u32::try_from(rule.days.len().max(1)).ok()?;
    let periods = match (rule.freq, caps[2].to_lowercase().as_str()) {
        (Freq::Daily, "day") => n,
        (Freq::Daily, "week") => n * 7,
        (Freq::Weekly, "week") => n * per_week,
        (Freq::Monthly, "month") => n,
        (Freq::Yearly, "year") => n,
        (Freq::Monthly, "year") => n * 12,
        _ => return None,
    };
    let count = periods.div_ceil(rule.interval);
    (1..=MAX_COUNT).contains(&count).then_some((count, rest))
}

fn quantity(word: &str) -> Option<u32> {
    const WORDS: [&str; 12] = [
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
        "twelve",
    ];
    let word = word.to_lowercase();
    if word == "a" || word == "an" {
        return Some(1);
    }
    if let Some(at) = WORDS.iter().position(|w| *w == word) {
        return u32::try_from(at + 1).ok();
    }
    word.parse().ok().filter(|n| *n >= 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).expect("a date")
    }

    fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> NaiveDateTime {
        date(y, m, d).and_hms_opt(h, min, 0).expect("a time")
    }

    /// The local start of each occurrence in `zone` between two local days.
    fn starts(
        rule: &str,
        excluded: &str,
        first: (NaiveDateTime, NaiveDateTime),
        range: (NaiveDate, NaiveDate),
        zone: Tz,
    ) -> Vec<String> {
        let utc = |local: NaiveDateTime| time::local(zone, local);
        let from = utc(range.0.and_hms_opt(0, 0, 0).expect("midnight"));
        let to = utc(range.1.and_hms_opt(0, 0, 0).expect("midnight"));
        occurrences(
            Some(rule),
            excluded,
            (utc(first.0), utc(first.1)),
            (from, to),
            zone,
        )
        .into_iter()
        .map(|(start, _)| {
            zone.from_utc_datetime(&start)
                .format("%m-%d %H:%M")
                .to_string()
        })
        .collect()
    }

    #[test]
    fn rules_read_and_write_the_parts_this_calendar_draws() {
        let cases = [
            ("FREQ=WEEKLY;BYDAY=WE,MO", "FREQ=WEEKLY;BYDAY=MO,WE"),
            (
                "rrule:freq=weekly;interval=2;byday=tu;until=20261212T235959Z",
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;UNTIL=20261212",
            ),
            ("FREQ=DAILY;COUNT=10", "FREQ=DAILY;COUNT=10"),
            ("FREQ=MONTHLY;INTERVAL=1;WKST=MO", "FREQ=MONTHLY"),
            ("yearly", "FREQ=YEARLY"),
            ("weekdays", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
        ];
        for (text, written) in cases {
            let rule = Rule::parse(text).unwrap_or_else(|| panic!("{text} is a rule"));
            assert_eq!(rule.to_string(), written, "{text}");
        }
        let refused = [
            "",
            "sometimes",
            "FREQ=HOURLY",
            "BYDAY=MO",
            "FREQ=WEEKLY;INTERVAL=0",
            "FREQ=MONTHLY;BYDAY=MO",
            "FREQ=WEEKLY;BYDAY=2TU",
            "FREQ=DAILY;COUNT=5;UNTIL=20261212",
            "FREQ=MONTHLY;BYMONTHDAY=15",
        ];
        for text in refused {
            assert_eq!(Rule::parse(text), None, "{text}");
        }
    }

    #[test]
    fn a_class_on_two_weekdays_keeps_its_clock_time_across_a_clock_change() {
        let zone: Tz = "Australia/Sydney".parse().expect("a zone");
        // Monday 28 September 2026; clocks go forward on 4 October.
        let first = (at(2026, 9, 28, 10, 0), at(2026, 9, 28, 11, 30));
        assert_eq!(
            starts(
                "FREQ=WEEKLY;BYDAY=MO,WE",
                "",
                first,
                (date(2026, 9, 28), date(2026, 10, 12)),
                zone
            ),
            ["09-28 10:00", "09-30 10:00", "10-05 10:00", "10-07 10:00"]
        );
    }

    #[test]
    fn occurrences_follow_the_interval_the_end_and_the_skipped_dates() {
        let utc = Tz::UTC;
        let first = (at(2026, 1, 6, 9, 0), at(2026, 1, 6, 10, 0));
        let year = (date(2026, 1, 1), date(2027, 1, 1));
        let cases: [(&str, &str, &[&str]); 7] = [
            (
                "FREQ=WEEKLY;INTERVAL=2;UNTIL=20260217",
                "",
                &["01-06 09:00", "01-20 09:00", "02-03 09:00", "02-17 09:00"],
            ),
            (
                "FREQ=WEEKLY;COUNT=4",
                "2026-01-13",
                &["01-06 09:00", "01-20 09:00", "01-27 09:00"],
            ),
            (
                "FREQ=DAILY;INTERVAL=3;COUNT=3",
                "",
                &["01-06 09:00", "01-09 09:00", "01-12 09:00"],
            ),
            // The first week has only the days from the start on.
            (
                "FREQ=WEEKLY;BYDAY=MO,TH;COUNT=3",
                "",
                &["01-08 09:00", "01-12 09:00", "01-15 09:00"],
            ),
            (
                "FREQ=MONTHLY;INTERVAL=5",
                "",
                &["01-06 09:00", "06-06 09:00", "11-06 09:00"],
            ),
            ("FREQ=YEARLY", "", &["01-06 09:00"]),
            ("FREQ=DAILY;UNTIL=20260107", "2026-01-06,2026-01-07", &[]),
        ];
        for (rule, excluded, expected) in cases {
            assert_eq!(starts(rule, excluded, first, year, utc), expected, "{rule}");
        }
    }

    #[test]
    fn a_far_range_and_short_months_are_reached_without_drift() {
        let utc = Tz::UTC;
        let month_end = (at(2026, 1, 31, 18, 0), at(2026, 1, 31, 19, 0));
        assert_eq!(
            starts(
                "monthly",
                "",
                month_end,
                (date(2026, 2, 1), date(2026, 4, 1)),
                utc
            ),
            ["02-28 18:00", "03-31 18:00"]
        );
        let leap_day = (at(2024, 2, 29, 0, 0), at(2024, 3, 1, 0, 0));
        assert_eq!(
            starts(
                "yearly",
                "",
                leap_day,
                (date(2026, 2, 1), date(2026, 3, 2)),
                utc
            ),
            ["02-28 00:00"]
        );
        let old = (at(2001, 1, 1, 7, 0), at(2001, 1, 1, 7, 30));
        assert_eq!(
            starts(
                "FREQ=DAILY;INTERVAL=2",
                "",
                old,
                (date(2026, 12, 6), date(2026, 12, 9)),
                utc
            ),
            ["12-06 07:00", "12-08 07:00"]
        );
        // An overnight occurrence that began before the range still shows.
        let night = (at(2026, 1, 5, 23, 0), at(2026, 1, 6, 1, 0));
        assert_eq!(
            starts(
                "daily",
                "",
                night,
                (date(2026, 3, 1), date(2026, 3, 2)),
                utc
            ),
            ["02-28 23:00", "03-01 23:00"]
        );
    }

    #[test]
    fn an_event_without_a_rule_occurs_once() {
        let event = (at(2026, 1, 6, 9, 0), at(2026, 1, 6, 10, 0));
        let january = (at(2026, 1, 1, 0, 0), at(2026, 2, 1, 0, 0));
        let march = (at(2026, 3, 1, 0, 0), at(2026, 4, 1, 0, 0));
        for recurrence in [None, Some("sometimes")] {
            assert_eq!(
                occurrences(recurrence, "", event, january, Tz::UTC),
                [event]
            );
            assert!(occurrences(recurrence, "", event, march, Tz::UTC).is_empty());
        }
    }

    const TODAY: NaiveDate = NaiveDate::from_ymd_opt(2026, 11, 3).unwrap();

    /// The rule a line names, its start and what is left of the line.
    fn read(line: &str) -> Option<(String, Option<NaiveDate>, String)> {
        phrase(line, TODAY).map(|p| {
            let rest = p.rest.split_whitespace().collect::<Vec<_>>().join(" ");
            (p.rule.to_string(), p.start, rest)
        })
    }

    #[test]
    fn phrases_name_the_days_a_class_meets_on() {
        let both = "FREQ=WEEKLY;BYDAY=MO,WE";
        let cases = [
            ("CS101 every mon and wed", both),
            ("CS101 every Monday, Wednesday", both),
            ("CS101 each mon/wed", both),
            ("CS101 every mon & weds", both),
            ("CS101 every wed mon", both),
            ("CS101 Mondays and Wednesdays", both),
            ("CS101 on mondays and wed", both),
            ("CS101 every monday and wendesday", both),
            ("CS101 weekly on mon, wed", both),
            ("CS101 every tue, thu and fri", "FREQ=WEEKLY;BYDAY=TU,TH,FR"),
            ("CS101 every thrusday", "FREQ=WEEKLY;BYDAY=TH"),
            ("CS101 every other tues", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU"),
            (
                "CS101 fortnightly on fridays",
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=FR",
            ),
            ("CS101 every weekday", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
            ("CS101 weekdays", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
            ("CS101 every week", "FREQ=WEEKLY"),
            ("CS101 every 2 weeks", "FREQ=WEEKLY;INTERVAL=2"),
            ("CS101 every other week", "FREQ=WEEKLY;INTERVAL=2"),
            ("CS101 biweekly", "FREQ=WEEKLY;INTERVAL=2"),
            ("CS101 daily", "FREQ=DAILY"),
            ("CS101 every 3 days", "FREQ=DAILY;INTERVAL=3"),
            ("CS101 each month", "FREQ=MONTHLY"),
            ("CS101 annually", "FREQ=YEARLY"),
        ];
        for (line, rule) in cases {
            assert_eq!(
                read(line),
                Some((rule.to_string(), None, "CS101".to_string())),
                "{line}"
            );
        }
    }

    #[test]
    fn phrases_name_when_the_repeat_ends_and_starts() {
        let cases = [
            (
                "Lab every tue until dec 12",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20261212",
                None,
            ),
            (
                "Lab every tue till 12th of December 2026",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20261212",
                None,
            ),
            (
                "Lab every tue through 2027-03-01",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20270301",
                None,
            ),
            // A day already past this year is next year's.
            (
                "Lab every tue ending Feb 5",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20270205",
                None,
            ),
            (
                "Lab every tue and thu for 12 weeks",
                "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=24",
                None,
            ),
            (
                "Lab every other week for six weeks",
                "FREQ=WEEKLY;INTERVAL=2;COUNT=3",
                None,
            ),
            ("Lab daily for a week", "FREQ=DAILY;COUNT=7", None),
            ("Lab weekly 8 times", "FREQ=WEEKLY;COUNT=8", None),
            (
                "Lab every mon starting jan 12 until 30 mar",
                "FREQ=WEEKLY;BYDAY=MO;UNTIL=20270330",
                Some(date(2027, 1, 12)),
            ),
        ];
        for (line, rule, start) in cases {
            assert_eq!(
                read(line),
                Some((rule.to_string(), start, "Lab".to_string())),
                "{line}"
            );
        }
    }

    #[test]
    fn a_line_that_names_no_repeat_is_left_alone() {
        let lines = [
            "Lunch friday 1pm",
            "Prep every Friday's standup",
            "Read the monthly's letters page",
            "Call mum until dec 12",
            "Study for 2 weeks",
            "Buy a sunday paper",
        ];
        for line in lines {
            assert_eq!(read(line), None, "{line}");
        }
        // A length the rule cannot count stays in the title.
        assert_eq!(
            read("Rent monthly for 10 days"),
            Some((
                "FREQ=MONTHLY".to_string(),
                None,
                "Rent for 10 days".to_string()
            ))
        );
    }

    #[test]
    fn rules_read_as_words() {
        let cases = [
            ("weekdays", "every weekday"),
            (
                "FREQ=WEEKLY;BYDAY=MO,WE,FR",
                "every week on Mon, Wed and Fri",
            ),
            (
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;UNTIL=20261212",
                "every 2 weeks on Tue until 12 Dec 2026",
            ),
            ("FREQ=DAILY;COUNT=5", "every day, 5 times"),
            ("yearly", "every year"),
        ];
        for (rule, words) in cases {
            assert_eq!(Rule::parse(rule).expect("a rule").describe(), words);
        }
    }
}
