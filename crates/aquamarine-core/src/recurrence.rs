//! Repeating calendar events: the rule an event's `recurrence` column
//! holds, the days it gives, and the phrases that name one. The server and
//! the client (as WebAssembly) both read rules here; turning a day into an
//! instant in the event's zone is left to each.
//!
//! A rule is the subset of an iCalendar RRULE this calendar draws:
//! `FREQ` (DAILY, WEEKLY, MONTHLY, YEARLY), `INTERVAL`, `BYDAY` (weekly
//! only), and `UNTIL` or `COUNT`. The words "daily", "weekdays", "weekly",
//! "monthly" and "yearly" are rules too.
use std::borrow::Cow;
use std::fmt;
use std::ops::Range;
use std::sync::LazyLock;

use chrono::{Datelike, Days, Months, NaiveDate, Weekday};
use regex::Regex;

use crate::dates::intent::MOVE_VERBS;
use crate::dates::{DatePhrase, DayKind, OTHER_CLOCK, past, possessive};
use crate::typo;

const MAX_INTERVAL: u32 = 99;
const MAX_COUNT: u32 = 999;
/// The most periods stepped through to reach a request's range.
const MAX_PERIODS: u64 = 100_000;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Freq {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

impl Freq {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "DAILY",
            Self::Weekly => "WEEKLY",
            Self::Monthly => "MONTHLY",
            Self::Yearly => "YEARLY",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "DAILY" => Self::Daily,
            "WEEKLY" => Self::Weekly,
            "MONTHLY" => Self::Monthly,
            "YEARLY" => Self::Yearly,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Rule {
    pub freq: Freq,
    pub interval: u32,
    /// Weekly only, Monday first; empty is the weekday the event starts on.
    pub days: Vec<Weekday>,
    /// The last date, on the event's clock, an occurrence may start on.
    pub until: Option<NaiveDate>,
    /// How many occurrences there are, skipped ones included.
    pub count: Option<u32>,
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
    pub fn every(freq: Freq) -> Self {
        Self {
            freq,
            interval: 1,
            days: Vec::new(),
            until: None,
            count: None,
        }
    }

    /// The rule `text` holds, or none when it is not one this calendar draws.
    pub fn parse(text: &str) -> Option<Self> {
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
        let text = match text.get(..6) {
            Some(prefix) if prefix.eq_ignore_ascii_case("rrule:") => &text[6..],
            _ => text,
        };
        let mut freq = None;
        let mut rule = Self::every(Freq::Daily);
        for part in text.split(';').filter(|part| !part.is_empty()) {
            let (key, value) = part.split_once('=')?;
            let value = value.trim().to_ascii_uppercase();
            match key.trim().to_ascii_uppercase().as_str() {
                "FREQ" => freq = Some(Freq::parse(&value)?),
                "INTERVAL" => rule.interval = whole(&value, MAX_INTERVAL)?,
                "BYDAY" => {
                    for code in value.split(',') {
                        let (_, day) = CODES.iter().find(|(c, _)| *c == code.trim())?;
                        rule.days.push(*day);
                    }
                }
                "UNTIL" => rule.until = Some(until_date(&value)?),
                "COUNT" => rule.count = Some(whole(&value, MAX_COUNT)?),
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

    /// The local dates occurrences start on from `first`, in order, that
    /// fall from `near` to `last` and before the rule's own end. Without a
    /// count the run may begin at the period holding `near` instead of at
    /// `first`.
    pub fn dates(
        &self,
        first: NaiveDate,
        near: NaiveDate,
        last: NaiveDate,
    ) -> impl Iterator<Item = NaiveDate> {
        let last = self.until.map_or(last, |until| last.min(until));
        let count = self
            .count
            .map_or(usize::MAX, |n| usize::try_from(n).unwrap_or(usize::MAX));
        self.run(first, near)
            .take(count)
            .take_while(move |date| *date <= last)
            .filter(move |date| *date >= near)
    }

    /// Every date the rule gives from `first`, skipped ones included,
    /// possibly starting at the period holding `near`.
    fn run(&self, first: NaiveDate, near: NaiveDate) -> impl Iterator<Item = NaiveDate> {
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
        (skip..skip + MAX_PERIODS).flat_map(move |k| -> Vec<NaiveDate> {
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

    /// How many occurrences of a series starting on `first` start before
    /// `date`, skipped ones included.
    pub fn count_before(&self, first: NaiveDate, date: NaiveDate) -> usize {
        date.pred_opt()
            .map_or(0, |last| self.dates(first, first, last).count())
    }

    /// The rule cut short so its last occurrence is before `date`.
    pub fn ended_before(&self, date: NaiveDate) -> Self {
        Self {
            until: date.pred_opt(),
            count: None,
            ..self.clone()
        }
    }

    /// The first day from `day` on that a weekly rule with named weekdays
    /// meets on; `day` itself for any other rule.
    pub fn aligned_day(&self, day: NaiveDate) -> NaiveDate {
        if self.freq != Freq::Weekly {
            return day;
        }
        day.iter_days()
            .take(7)
            .find(|d| self.days.contains(&d.weekday()))
            .unwrap_or(day)
    }

    /// The rule moved `by` days with its event: the weekdays it names and
    /// its last day move too.
    pub fn shifted(&self, by: i64) -> Self {
        let mut days: Vec<Weekday> = self
            .days
            .iter()
            .map(|d| {
                let n = (i64::from(d.num_days_from_monday()) + by).rem_euclid(7);
                Weekday::try_from(u8::try_from(n).unwrap_or(0)).unwrap_or(*d)
            })
            .collect();
        days.sort_by_key(Weekday::num_days_from_monday);
        Self {
            days,
            until: self
                .until
                .and_then(|until| until.checked_add_signed(chrono::Duration::days(by))),
            ..self.clone()
        }
    }

    /// The rule in words, as a proposal shows it: "every 2 weeks on Mon and
    /// Wed until 12 Dec 2026".
    pub fn describe(&self) -> String {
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

/// The rule as RRULE text. A rule built by hand rather than parsed may name
/// weekdays on a rule that is not weekly, or both ends; those are left out,
/// and `UNTIL` wins over `COUNT`.
impl fmt::Display for Rule {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "FREQ={}", self.freq.as_str())?;
        if self.interval != 1 {
            write!(f, ";INTERVAL={}", self.interval)?;
        }
        if self.freq == Freq::Weekly && !self.days.is_empty() {
            let mut days = self.days.clone();
            days.sort_by_key(Weekday::num_days_from_monday);
            let codes: Vec<&str> = days
                .iter()
                .filter_map(|day| CODES.iter().find(|(_, d)| d == day).map(|(code, _)| *code))
                .collect();
            write!(f, ";BYDAY={}", codes.join(","))?;
        }
        if let Some(until) = self.until {
            write!(f, ";UNTIL={}", until.format("%Y%m%d"))?;
        } else if let Some(count) = self.count {
            write!(f, ";COUNT={count}")?;
        }
        Ok(())
    }
}

/// A whole number from 1 to `max`, written in digits alone.
fn whole(value: &str, max: u32) -> Option<u32> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|n| (1..=max).contains(n))
}

/// `UNTIL`'s date: `YYYYMMDD` or `YYYY-MM-DD`, with or without a time
/// after a `T`.
fn until_date(value: &str) -> Option<NaiveDate> {
    let day = value.split_once('T').map_or(value, |(day, _)| day);
    let digits = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
    let year = day.get(..4).filter(|y| digits(y, 4))?;
    let rest = &day[4..];
    let rest = rest.strip_prefix('-').unwrap_or(rest);
    let month = rest.get(..2).filter(|m| digits(m, 2))?;
    let rest = &rest[2..];
    let rest = rest.strip_prefix('-').unwrap_or(rest);
    let date = Some(rest).filter(|d| digits(d, 2))?;
    NaiveDate::from_ymd_opt(year.parse().ok()?, month.parse().ok()?, date.parse().ok()?)
}

/// The dates an event's `excluded_dates` column holds: `YYYY-MM-DD`s joined
/// with commas. Anything else in it is passed over.
pub fn excluded(column: &str) -> Vec<NaiveDate> {
    column
        .split(',')
        .filter_map(|date| NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d").ok())
        .collect()
}

/// A repeat a typed line names, and the line without the words that named it.
#[derive(Debug, PartialEq)]
pub struct Phrase {
    pub rule: Rule,
    /// The date the line says the repeat starts on.
    pub start: Option<NaiveDate>,
    pub rest: String,
}

/// "Until", its short forms and usual misspellings.
pub(crate) const UNTIL: &str = "until|till|til|untill|unitl|untl|utnil|untli|intil";
/// Other words for an end, which also mean other things ("the sale ends
/// friday").
pub(crate) const ENDING: &str = r"through|thru|ending|ends|finishing|up[\t ]+to";

struct Patterns {
    /// "every" or "every other", before a list of days.
    every: Regex,
    day: Regex,
    /// What is between two days of a list.
    join: Regex,
    /// What is between the two days of a range ("mon-fri").
    range: Regex,
    /// The words of any repeat.
    repeat: Regex,
    /// Nothing but what may stand between a repeat and its end, or after the
    /// end: times, a first day, lengths, parts of the day, tags and a place.
    details: Regex,
    /// One day: a weekday, a date, a day of the month or "tomorrow".
    date: Regex,
    clock: Regex,
    every_days: Regex,
    plural_days: Regex,
    /// Days joined into a range or a list, with or without a repeat's words.
    joined_days: Regex,
    on_days: Regex,
    /// Days at the end of the text, with an "on" before them.
    days_ending: Regex,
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
    let range = r"(?:\s*[-–—]\s*|\s+(?:to|through|thru)\s+)";
    let join = format!(r"(?:\s*,\s*(?:and\s+)?|\s*[/&+]\s*|\s+and\s+|{range}|\s+)");
    let list = format!(r"{day}(?:{join}{day})*");
    let month = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?\
                 |sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
    let ordinal = r"\d{1,2}(?:st|nd|rd|th)?";
    let year = r"(?:,?\s+\d{4})?";
    let date = format!(
        r"(\d{{4}}-\d{{2}}-\d{{2}}|{month}\.?\s+{ordinal}{year}|{ordinal}\s+(?:of\s+)?{month}\.?{year})"
    );
    let number = r"(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
    let every = r"(?:every|each)\s+";
    let nth = r"(?:(?:other|second|2nd|third|3rd|two|three|four|\d{1,2})\s+)?";
    let repeat = format!(
        r"(?:{every}(?:(?:other|second|2nd)\s+)?{list}|{every}week\s?days?|weekdays|(?:{every}{nth}(?:day|week|month|year)s?|daily|everyday|weekly|monthly|yearly|annually|fortnightly|bi-?weekly)(?:\s+on\s+{list})?|{full}(?:{join}{day})*)"
    );
    let time = format!(r"(?:{OTHER_CLOCK}|\d{{4}}|\d{{1,2}}(?::\d{{2}})?\s?(?:am|pm|a|p)?)");
    let detail = [
        format!(r"(?:starting|starts|from|beginning)\s+(?:on\s+)?{date}"),
        format!(
            r"(?:(?:from|at|@)\s*)?(?:noon|midday|midnight|{time}(?:\s*(?:-|–|—|to)\s*{time})?)"
        ),
        r"(?:for\s+)?(?:\d{1,3}(?:\.\d)?|an?|half\s+an|one|two|three)\s?(?:m|mins?|minutes?|h|hrs?|hours?)"
            .to_string(),
        r"(?:(?:in\s+the|at)\s+)?(?:morning|afternoon|evening|night)s?".to_string(),
        r"[#@!][\w-]+|@[^,]*".to_string(),
    ]
    .join("|");
    let re = |pattern: String| Regex::new(&pattern).expect("a valid pattern");
    Patterns {
        every: re(format!(r"(?i)\b{every}(?:(?:other|second|2nd)\s+)?")),
        day: re(format!(r"(?i)\b{day}\b")),
        join: re(format!("(?i)^{join}")),
        range: re(format!("(?i)^{range}$")),
        repeat: re(format!(r"(?i)\b{repeat}\b")),
        details: re(format!(
            r"(?i)^(?:[\s,.;:!?()]+(?:{detail}))*[\s,.;:!?()]*$"
        )),
        date: re(format!(
            r"(?i)\b(?:{day}|{date}|\d{{1,2}}(?:st|nd|rd|th)|\d{{1,2}}/\d{{1,2}}|next\s+(?:week|month)|today|tonight|tomm?orr?ow|tmrw?)\b"
        )),
        clock: re(format!(
            r"(?i)\b(?:\d{{1,2}}(?::\d{{2}})?[\t ]?[ap]m|\d{{1,2}}:\d{{2}}|at[\t ]+\d{{1,2}}(?:\d{{2}})?|noon|midday|midnight|{OTHER_CLOCK})\b"
        )),
        every_days: re(format!(
            r"(?i)\b(?:every|each)\s+(?:(other|second|2nd)\s+)?({list})\b"
        )),
        plural_days: re(format!(
            r"(?i)\b(?:on\s+)?({full}(?:{join}{day})*)\b"
        )),
        joined_days: re(format!(
            r"(?i)\b(?:(?:on|from)\s+)?({day}(?:(?:{join}|\s+or\s+){day})+)\b"
        )),
        on_days: re(format!(r"(?i)\bon\s+({list})\b")),
        days_ending: re(format!(r"(?i)\b(?:on\s+)?({list}|week\s?day)\s+$")),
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
            r"(?i)\b(?:{UNTIL}|{ENDING})\s+(?:on\s+)?{date}\b"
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
pub fn phrase(line: &str, today: NaiveDate) -> Option<Phrase> {
    read(line, today, |_| true)
}

/// `phrase` for a line that becomes a title: "weekly" in "weekly review" is
/// part of the name and no repeat.
pub fn title_phrase(line: &str, today: NaiveDate) -> Option<Phrase> {
    read(line, today, |word| !part_of_name(line, word))
}

fn read(line: &str, today: NaiveDate, repeats: impl Fn(&Range<usize>) -> bool) -> Option<Phrase> {
    let p = &*PATTERNS;
    let (mut rule, mut rest) = repeat(line, repeats)?;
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

/// Whether the "daily", "weekly" or "monthly" at `word` describes the noun
/// after it ("weekly review", "my daily note"). Unclear lines count as names:
/// a repeat nobody asked for is worse than one left out.
pub(crate) fn part_of_name(line: &str, word: &Range<usize>) -> bool {
    // Words that go on after a repeat: "rent monthly on the 1st".
    const AFTER_REPEAT: &[&str] = &[
        "a",
        "about",
        "after",
        "again",
        "ahead",
        "all",
        "also",
        "an",
        "and",
        "around",
        "as",
        "asap",
        "at",
        "because",
        "before",
        "beginning",
        "both",
        "but",
        "by",
        "due",
        "during",
        "each",
        "ending",
        "ends",
        "evenings",
        "every",
        "except",
        "first",
        "for",
        "from",
        "if",
        "in",
        "into",
        "is",
        "just",
        "last",
        "maybe",
        "midday",
        "midnight",
        "mornings",
        "my",
        "next",
        "nights",
        "noon",
        "now",
        "of",
        "on",
        "once",
        "one",
        "only",
        "or",
        "our",
        "over",
        "per",
        "please",
        "pls",
        "plz",
        "since",
        "so",
        "start",
        "starting",
        "starts",
        "that",
        "the",
        "then",
        "this",
        "three",
        "through",
        "thru",
        "til",
        "till",
        "to",
        "today",
        "tomorrow",
        "tonight",
        "twice",
        "two",
        "unless",
        "until",
        "up",
        "using",
        "via",
        "when",
        "while",
        "with",
        "without",
        "january",
        "february",
        "march",
        "april",
        "may",
        "june",
        "july",
        "august",
        "september",
        "october",
        "november",
        "december",
        "jan",
        "feb",
        "mar",
        "apr",
        "jun",
        "jul",
        "aug",
        "sep",
        "sept",
        "oct",
        "nov",
        "dec",
    ];
    // Verbs of a chore whose repeat comes first: "daily take vitamins".
    const CHORES: &[&str] = &[
        "backup", "brush", "buy", "call", "change", "check", "clean", "cook", "do", "drink",
        "email", "empty", "feed", "go", "make", "message", "pay", "practice", "practise", "put",
        "read", "send", "study", "sweep", "take", "text", "tidy", "vacuum", "walk", "wash",
        "water", "wipe", "write",
    ];
    if !matches!(
        line[word.clone()].to_lowercase().as_str(),
        "daily" | "weekly" | "monthly" | "yearly" | "fortnightly" | "biweekly" | "bi-weekly"
    ) {
        return false;
    }
    let before = line[..word.start].trim_end().to_lowercase();
    if [
        "my", "the", "teh", "our", "a", "your", "his", "her", "their", "this",
    ]
    .iter()
    .any(|owner| before.split_whitespace().next_back() == Some(owner))
    {
        return true;
    }
    let rest = &line[word.end..];
    if let Some(joined) = rest.strip_prefix('-') {
        return joined.starts_with(char::is_alphabetic);
    }
    // The word a space away, or "" for the end, punctuation or a number.
    let next = |text: &str| -> (String, usize) {
        let start = text.trim_start_matches([' ', '\t']);
        let end = start
            .find(|c: char| !c.is_alphanumeric())
            .unwrap_or(start.len());
        if start.len() == text.len() || !start.starts_with(char::is_alphabetic) {
            return (String::new(), 0);
        }
        (start[..end].to_lowercase(), text.len() - start.len() + end)
    };
    let weekday = |word: &str| {
        PATTERNS
            .day
            .find(word)
            .is_some_and(|day| day.len() == word.len())
    };
    let goes_on = |word: &str| word.is_empty() || AFTER_REPEAT.contains(&word) || weekday(word);
    let (noun, end) = next(rest);
    let (object, _) = next(&rest[end..]);
    // "Take meds daily morning", "pay rent monthly online".
    let ends = matches!(
        noun.as_str(),
        "morning" | "afternoon" | "evening" | "night" | "online"
    ) && goes_on(&object);
    if goes_on(&noun) || ends {
        return false;
    }
    // "Weekly clean the bathroom" and "daily walk 7am" repeat. "Daily walk"
    // and "weekly review friday 4pm" are names.
    let p = &*PATTERNS;
    let leads = !line[..word.start].split_whitespace().any(|word| {
        word.contains(char::is_alphanumeric) && !p.date.is_match(word) && !p.clock.is_match(word)
    });
    let chore = matches!(object.as_str(), "the" | "my" | "a" | "an" | "our" | "all")
        || CHORES.contains(&noun.as_str()) && !goes_on(&object);
    // "Weekly review fridays 4pm" repeats by "fridays".
    let other_repeat = [&p.every_days, &p.plural_days, &p.weekdays, &p.every_unit]
        .iter()
        .any(|re| re.is_match(line));
    let at_a_time = p.clock.is_match(line) && !p.date.is_match(line) && !other_repeat;
    !(leads && (chore || at_a_time))
}

/// The frequency, interval and weekdays `line` names, and the line without
/// them. `repeats` says whether the "daily" or "weekly" at a place is one.
fn repeat(line: &str, repeats: impl Fn(&Range<usize>) -> bool) -> Option<(Rule, String)> {
    let p = &*PATTERNS;
    if let Some(found) = every_days(line) {
        return Some(found);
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
    if let Some((caps, rest)) = cut_where(line, &p.word, repeats) {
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

/// The weekdays after "every" in `line` ("every tue", "every other mon and
/// wed") as a weekly rule, and the line without them.
pub(crate) fn every_days(line: &str) -> Option<(Rule, String)> {
    let (caps, rest) = cut(line, &PATTERNS.every_days)?;
    let rule = Rule {
        interval: if caps.get(1).is_some() { 2 } else { 1 },
        days: day_list(&caps[2]),
        ..Rule::every(Freq::Weekly)
    };
    Some((rule, rest))
}

/// `line` with the misspelt weekdays in its first "every" list written out:
/// "every tuesdy and thursday" is "every tuesday and thursday".
pub(crate) fn days_spelled(line: &str) -> Cow<'_, str> {
    let p = &*PATTERNS;
    for every in p.every.find_iter(line) {
        let mut spelled = line[..every.end()].to_string();
        let (mut end, mut at) = (every.end(), every.end());
        loop {
            let word = line[at..]
                .split(|c: char| !c.is_alphanumeric())
                .next()
                .unwrap_or_default();
            let known = p.day.find(word).is_some_and(|day| day.len() == word.len());
            let day = if known {
                word
            } else {
                let lower = word.to_lowercase();
                let typo = typo::day(&lower).or_else(|| typo::day(lower.strip_suffix('s')?));
                match typo.filter(|day| typo::WEEKDAYS.contains(day)) {
                    Some(day) => day,
                    None => break,
                }
            };
            spelled.push_str(&line[end..at]);
            spelled.push_str(day);
            end = at + word.len();
            let Some(join) = p.join.find(&line[end..]) else {
                break;
            };
            at = end + join.end();
        }
        // "Every tuesdy's" names no repeat.
        if end > every.end() && !possessive(line, end) {
            return Cow::Owned(spelled + &line[end..]);
        }
    }
    Cow::Borrowed(line)
}

const SHORT_DAY: &str = "(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*";
const CLOCK: &str = r"\s+(?:at\s+)?\d{1,2}(?:[:.]\d{2})?\s?(?:am|pm)?";

/// What a range or a list of days means in a line that names no repeat.
pub(crate) enum JoinedDays {
    /// "Standup mon-fri 9am": the line, with "every" before the days.
    Repeat(String),
    /// "Conference mon-fri", "gym mon and wed": where such days are, and the
    /// first day of the first range, or the next day of the first list ("this
    /// week": the first day left). None when the line has another date.
    Once(Vec<Range<usize>>, Option<NaiveDate>),
}

/// Whether a line that starts with `before`, the words up to its days, asks
/// to move, cancel, skip or book something ("cancel gym", "no gym"). "Push
/// ups", "book club", "put bins out" and "shift at cafe" do not.
pub(crate) fn changes_plan(before: &str) -> bool {
    static VERB: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^\s*(?:(?:please|pls|plz|to|(?:remind\s+me|remember|do\s+not\s+forget|don['’]?t\s+forget|(?:i\s+)?(?:need|have|want))\s+to|(?:can|could)\s+(?:you|we|i))\s+)*([a-z]+)[\s-]+([a-z]+)",
        )
        .expect("a valid pattern")
    });
    let Some(caps) = VERB.captures(before) else {
        return false;
    };
    let (verb, next) = (caps[1].to_lowercase(), caps[2].to_lowercase());
    let name = matches!(
        (verb.as_str(), next.as_str()),
        ("put", _)
            | ("push", "up" | "ups" | "day")
            | ("shift", "at")
            | ("book", "club" | "group")
            | ("roll", "call")
            | ("kick", "boxing")
    );
    let changes = MOVE_VERBS.contains(&verb.as_str())
        || matches!(verb.as_str(), "cancel" | "skip" | "book" | "rebook" | "no");
    changes && !name
}

/// Days are a repeat only when they have a clock time, start on a Monday or
/// Tuesday and are three or more: "cabin thu-sun 5pm" is one trip. A repeat
/// nobody asked for is worse than one left out. `phrases` answers the dates
/// and times in a text.
pub(crate) fn joined_days(
    line: &str,
    today: NaiveDate,
    phrases: impl Fn(&str) -> Vec<DatePhrase>,
) -> Option<JoinedDays> {
    static ONE_OFF: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)\b(?:conf(?:erence)?|convention|expo|camp(?:ing)?|bootcamp|trip|flights?|worked|was|were|tour|cruise|holidays?|vacation|away|(?:days?|time)\s+off|off\s+work|offsite|retreat|festival|fair|hackathon|sprint|workshop|course|training|summit|seminar|mocks|placement|induction|jury|on\s+call|work\s+experience|(?:annual|sick|study|on)\s+leave|visit(?:ing)?|stay(?:ing)?|hotel|airbnb|exams?|finals|midterms|tests|interviews|open|opens|opening|hours|closed|available|free|cancell?ed)\b|\b(?:next|this|coming)\s+$",
        )
        .expect("a valid pattern")
    });
    static PERIOD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(this|last|past)\s+(?:(week|wk)|month)\b").expect("a valid pattern")
    });
    // "For 2 hours" is a length, and "library hours" are opening hours.
    static LENGTH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(?:\d|\b(?:two|three|four|five|six|seven|eight|few|couple(?:\s+of)?))\s*hours\b",
        )
        .expect("a valid pattern")
    });
    static LAST: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\b(?:last|past)\s+$").expect("a valid pattern"));
    static NEXT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\b(?:next|nxt)\s+$").expect("a valid pattern"));
    static STARTING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:starting|starts|from|beginning)\s+(?:on\s+)?")
            .expect("a valid pattern")
    });
    static TO: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\s(?:to|through|thru)\s").expect("a valid pattern"));
    static TO_NEXT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^\s+to\b").expect("a valid pattern"));
    static OR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\sor\s").expect("a valid pattern"));
    // Two days with a comma or only a space between them may belong to two
    // things ("report due friday, monday call bank"), and "sat" and "wed" may
    // be verbs ("sam and priya wed saturday"), "sun" a noun.
    static LOOSE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:(?P<verb>sun\s+sat|wed\s+(?:sat|sun)[a-z]*|sat\s+(?:mon|tue|wed|thu|fri)[a-z]*)|[a-z]+\s*[,\s]\s*[a-z]+)$")
            .expect("a valid pattern")
    });
    // "Gym wed sat 9am" is a list all the same, unless the words before it make
    // "wed" a verb or "sun" a noun: someone who did it, or "the".
    static WORD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)(?:\b(?:and|n)\s|[&+]).*$|\b(?:i|we|they|he|she|you|it|who|that|to|will|got|get|just|all|both|everyone|everybody|finally|then|never|the|a|an|my|some|more|no|in|full|morning|evening|january|february|march|april|may|june|july|august)\s+$",
        )
        .expect("a valid pattern")
    });
    // "Call Sat Singh wed sat 9am", "dinner when Priya wed sat 9am".
    static NAME: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\S\s+\p{Lu}\p{Ll}+\s+$").expect("a valid pattern"));
    static TIME_THEN_DAY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(r"(?i)^{CLOCK}\s*(,)\s*{SHORT_DAY}\b")).expect("a valid pattern")
    });
    static DUE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\b(?:due|by)\s+$").expect("a valid pattern"));
    static NOT_DUE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"(?i)\b(?:{UNTIL}|{ENDING}|starting|starts|from|beginning|except(?:\s+for)?|excluding)\s+(?:on\s+)?"
        ))
        .expect("a valid pattern")
    });
    // "Standup mon-fri 9am except wed" can't repeat without the Wednesday.
    static EXCEPT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"(?i)\b(?:except|excluding|not|but)\b[^,;]*\b{SHORT_DAY}\b"
        ))
        .expect("a valid pattern")
    });
    static BETWEEN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)\bbetween\s+$").expect("a valid pattern"));
    let p = &*PATTERNS;
    let dashed = |days: &str| days.contains(['-', '–', '—']);
    let listed = |days: &str| !dashed(days) && !TO.is_match(days);
    // "Read mon-fri.pdf 9am", "see example.com/mon-fri 9am": part of a name.
    let named = |days: &Range<usize>| {
        let mut after = line[days.end..].chars();
        let ends = match after.next() {
            Some('.' | ':') => after.next().is_none_or(char::is_whitespace),
            next => !next.is_some_and(|c| c.is_alphanumeric() || "-–—/_@".contains(c)),
        };
        let joined = line[..days.start].ends_with(['-', '–', '—', '/', '_', '@', '#', '.']);
        !ends || joined
    };
    // A clock time right after the days; the last of them may be read with it.
    let timed = |end: usize| {
        phrases(line).iter().any(|found| {
            let gap = || line[end..found.from].trim_matches([' ', '\t', ',']);
            found.time.is_some() && found.to > end && (found.from <= end || gap().is_empty())
        })
    };
    let literal = past::literal(line);
    let (kept, found): (Vec<_>, Vec<_>) = p
        .joined_days
        .captures_iter(line)
        .filter_map(|c| Some((c.get(0)?, c.get(1)?)))
        .partition(|(_, days)| {
            named(&days.range()) || literal.iter().any(|at| at.contains(&days.start()))
        });
    let kept: Vec<_> = kept.iter().map(|(_, days)| days.range()).collect();
    let found: Vec<_> = found
        .into_iter()
        .filter(|(whole, days)| {
            let before = &line[..whole.start()];
            let apart = LOOSE.captures(days.as_str()).is_some_and(|pair| {
                DUE.is_match(before)
                    || pair.name("verb").is_some()
                        && (WORD.is_match(before) || NAME.is_match(before) || !timed(days.end()))
            });
            let between = BETWEEN.is_match(&line[..whole.start()]);
            !(possessive(line, whole.end()) || apart || between)
        })
        .collect();
    let Some(&(whole, days)) = found.first() else {
        return (!kept.is_empty()).then_some(JoinedDays::Once(kept, None));
    };
    let before = &line[..whole.start()];
    let list_only = listed(days.as_str());
    let (asks, last) = (line.trim_end().ends_with('?'), LAST.is_match(before));
    if (asks || last) && !list_only {
        return None;
    }
    let first = day_list(p.day.find(days.as_str())?.as_str())[0];
    let list = day_list(days.as_str());
    let mut rest = line.to_string();
    for days in found
        .iter()
        .map(|(_, days)| days.range())
        .chain(kept.clone())
    {
        rest.replace_range(days.clone(), &"_".repeat(days.len()));
    }
    // Some dates are found with the word before them.
    let dated = phrases(&rest).iter().any(|date| {
        date.date.is_some()
            && !date.typo
            && !NOT_DUE
                .find_iter(&rest)
                .any(|word| word.start() < date.to && word.end() >= date.from)
    });
    let period = PERIOD.captures(line);
    let gone = period
        .as_ref()
        .is_some_and(|period| !period[1].eq_ignore_ascii_case("this"));
    let this_week = !gone && period.as_ref().is_some_and(|p| p.get(2).is_some());
    let one_off = |text: &str| ONE_OFF.is_match(&LENGTH.replace_all(text, ""));
    // "Move standup mon to fri 9am" is from one day to the other, and "move
    // standup mon-fri to 9am" from one time to the other.
    let moved = line.split_whitespace().next().is_some_and(|word| {
        let word = word.to_lowercase();
        MOVE_VERBS.contains(&word.as_str()) || matches!(word.as_str(), "change" | "swap")
    }) && (TO.is_match(days.as_str()) || TO_NEXT.is_match(&line[whole.end()..]));
    let repeats = found.len() == 1
        && !asks
        && !last
        && !OR.is_match(days.as_str())
        && list.len() >= 3
        && matches!(first, Weekday::Mon | Weekday::Tue)
        && list[0] == first
        && (p.clock.is_match(line) || phrases(line).iter().any(|found| found.time.is_some()))
        && !dated
        && !moved
        && !changes_plan(before)
        && !past::told(line, today, false, false, false)
        && period.is_none()
        && !one_off(before)
        && !one_off(&line[whole.end()..])
        && !EXCEPT.is_match(&line[whole.end()..]);
    if repeats {
        let after = &line[whole.end()..];
        return Some(JoinedDays::Repeat(format!(
            "{before}every {}{after}",
            days.as_str()
        )));
    }
    let mut ranges: Vec<_> = found
        .iter()
        .map(|(_, days)| days.range())
        .filter(|days| dashed(&line[days.clone()]) || listed(&line[days.clone()]))
        .collect();
    if ranges.is_empty() {
        return None;
    }
    // "Cabin fri-mon this week" on a Monday is due on Friday.
    let monday = today - Days::new(today.weekday().num_days_from_monday().into());
    let start = match list_only {
        true => today,
        false => today.max(monday + Days::new(first.num_days_from_monday().into())),
    };
    let left = 7 - start.weekday().num_days_from_monday() as usize;
    let next = |days: &[Weekday], from: NaiveDate, within: usize| {
        let mut coming = from.iter_days().take(within);
        coming.find(|day| days.contains(&day.weekday()))
    };
    let day = this_week
        .then(|| next(&list, start, left))
        .flatten()
        .or_else(|| {
            let all = phrases(line);
            let lists: Vec<_> = found.iter().map(|(whole, _)| whole.range()).collect();
            let from = STARTING.find_iter(line).find_map(|word| {
                let word = word.range();
                let day = all.iter().find(|day| {
                    (word.start..=word.end).contains(&day.from) && day.date.is_some()
                })?;
                let dated = matches!(day.day, Some(DayKind::MonthDay | DayKind::Iso));
                starting(line, &lists, &word, day.to, dated)?;
                day.date
            });
            if let Some(from) = from {
                return next(&list, from, 7);
            }
            if NEXT.is_match(before) {
                let named = phrases(&format!("next {first}"));
                return named.first()?.date;
            }
            match list_only {
                // A day named alone is never today, and nor are these.
                true => next(&list, today.succ_opt()?, 7),
                false => next(&[first], today, 7),
            }
        })
        .filter(|_| !dated && !gone && !last);
    if day.is_some() {
        ranges.extend(p.date.find_iter(&rest).map(|date| date.range()));
    }
    // "Gym mon-fri 7am, sat 9am": 7:00 is not Saturday's.
    let commas: Vec<_> = ranges
        .iter()
        .filter_map(|days| {
            let comma = TIME_THEN_DAY.captures(&line[days.end..])?.get(1)?;
            Some(days.end + comma.start()..days.end + comma.end())
        })
        .collect();
    ranges.extend(commas);
    ranges.extend(kept);
    ranges.sort_by_key(|range| range.start);
    Some(JoinedDays::Once(ranges, day))
}

/// Whether "and", "or", "&" or "/" joins the day at `at`, or its time, to
/// another day with a time. A comma does too beside a range or a list of
/// days: "gym mon-fri 7am, sat 9am".
pub(crate) fn beside_day(text: &str, at: Range<usize>) -> bool {
    static BESIDE: LazyLock<[Regex; 2]> = LazyLock::new(|| {
        // Days in a marked line are one private character, and so is a comma
        // between their time and another day.
        let mark = r"[\x{E000}-\x{F8FF}]";
        let join = r"(?:\s+(?:and|or)\s+|\s*[&/]\s*)";
        [
            format!(r"(?i)(?:(?:\b{SHORT_DAY}|{mark}){CLOCK}{join}|{mark}{CLOCK}\s*{mark}\s*)$"),
            format!(r"(?i)^(?:{CLOCK})?(?:{join}(?:{SHORT_DAY}|{mark})|\s*,\s*{mark}){CLOCK}\b"),
        ]
        .map(|pattern| Regex::new(&pattern).expect("a valid pattern"))
    });
    BESIDE[0].is_match(&text[..at.start]) || BESIDE[1].is_match(&text[at.end..])
}

/// The words of the repeat that ends on a day of `line`: `word` is "until"
/// or the like, the day ends at `to`, and `dated` says that it is a date and
/// no weekday. With only times, a place and such between them, the repeat
/// before it does. "Until", or any of the words with a date, may also follow
/// the title ("every tue gym until friday") when the line ends there, and
/// "until friday" may stand right before the repeat.
pub(crate) fn repeat_ending(
    line: &str,
    word: &Range<usize>,
    to: usize,
    dated: bool,
) -> Option<Range<usize>> {
    static SURE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(&format!(r"(?i)^(?:{UNTIL})\s")).expect("a valid pattern"));
    let p = &*PATTERNS;
    let until = SURE.is_match(&line[word.clone()]);
    let repeats: Vec<_> = repeats(line).collect();
    if let Some(before) = repeats.iter().rfind(|found| found.end <= word.start)
        && (p.details.is_match(&line[before.end..word.start])
            || (until || dated) && p.details.is_match(&line[to..]))
    {
        return Some(before.clone());
    }
    repeats
        .into_iter()
        .find(|found| until && found.start >= to && line[to..found.start].trim().is_empty())
}

/// Where the first repeat of `line` is.
pub(crate) fn first_repeat(line: &str) -> Option<Range<usize>> {
    repeats(line).next()
}

/// The days that end `text`, and where they start, an "on" before them
/// included.
pub(crate) fn days_ending(text: &str) -> Option<(usize, &str)> {
    let caps = PATTERNS.days_ending.captures(text)?;
    Some((caps.get(0)?.start(), caps.get(1)?.as_str()))
}

/// The words of the repeat that starts on a day of `line`: `word` is
/// "starting" or the like, the day ends at `to`, and `dated` says that it is
/// a date, which may stand anywhere in the line. Another day must follow the
/// repeat, with only times, a place and such between them. "From monday to
/// friday" is a range and no first day.
pub(crate) fn repeat_starting(
    line: &str,
    word: &Range<usize>,
    to: usize,
    dated: bool,
) -> Option<Range<usize>> {
    starting(line, &repeats(line).collect::<Vec<_>>(), word, to, dated)
}

/// Whether the weekday that ends at `to` is the first day of a repeat or of a
/// list of days, for `word` as in `repeat_starting`.
pub(crate) fn days_starting(line: &str, word: &Range<usize>, to: usize) -> bool {
    let lists = PATTERNS.joined_days.find_iter(&line[..word.start]);
    let mut found: Vec<_> = repeats(line)
        .chain(lists.map(|days| days.range()))
        .collect();
    found.sort_by_key(|days| days.end);
    starting(line, &found, word, to, false).is_some()
}

/// Which of `repeats`, each the words of a repeat or a list of days, starts
/// on the day, as for `repeat_starting`.
fn starting(
    line: &str,
    repeats: &[Range<usize>],
    word: &Range<usize>,
    to: usize,
    dated: bool,
) -> Option<Range<usize>> {
    static RANGE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^\s*(?:to\b|[-–—])").expect("a valid pattern"));
    if RANGE.is_match(&line[to..]) {
        return None;
    }
    let before = repeats.iter().rfind(|found| found.end <= word.start);
    before
        .filter(|before| dated || PATTERNS.details.is_match(&line[before.end..word.start]))
        .or(repeats.first().filter(|_| dated))
        .cloned()
}

/// Whether `line` names a repeat or days joined into a list or a range.
pub(crate) fn names_days(line: &str) -> bool {
    PATTERNS.joined_days.is_match(line) || first_repeat(line).is_some()
}

/// Where the words of each repeat in `line` are.
fn repeats(line: &str) -> impl Iterator<Item = Range<usize>> {
    let found = PATTERNS.repeat.find_iter(line).map(|found| found.range());
    found.filter(|found| !part_of_name(line, found))
}

/// The date the line says its repeat starts on.
pub(crate) fn first_day(line: &str, today: NaiveDate) -> Option<NaiveDate> {
    dated(line, &PATTERNS.starting, today).map(|(date, _)| date)
}

/// Whether the byte `at` is inside a repeat's list of days, as "through" is
/// in "every mon through fri".
pub(crate) fn in_days(line: &str, at: usize) -> bool {
    [&PATTERNS.every_days, &PATTERNS.plural_days]
        .iter()
        .any(|re| re.find_iter(line).any(|days| days.range().contains(&at)))
}

/// The first match of `re` in `text` that is not the start of a longer
/// word ("every Friday's"), and the text without it.
fn cut<'t>(text: &'t str, re: &Regex) -> Option<(regex::Captures<'t>, String)> {
    cut_where(text, re, |_| true)
}

/// `cut`, passing over a match that `keep` answers false for.
fn cut_where<'t>(
    text: &'t str,
    re: &Regex,
    keep: impl Fn(&Range<usize>) -> bool,
) -> Option<(regex::Captures<'t>, String)> {
    re.captures_iter(text).find_map(|caps| {
        let whole = caps.get(0)?;
        if !keep(&whole.range()) || possessive(text, whole.end()) {
            return None;
        }
        Some((caps, without(text, whole.range())))
    })
}

/// `text` without `range`, and without a comma that led into it.
fn without(text: &str, range: Range<usize>) -> String {
    let before = text[..range.start].trim_end();
    let before = before.strip_suffix(',').unwrap_or(before);
    format!("{before} {}", &text[range.end..])
}

/// The weekdays a list such as "mon, wed and fri" or "mon-fri" names, Monday
/// first. "mon-wed-fri" is three days and no range.
fn day_list(list: &str) -> Vec<Weekday> {
    let p = &*PATTERNS;
    let names: Vec<_> = p.day.find_iter(list).collect();
    let mut days: Vec<Weekday> = names
        .iter()
        .map(|name| match name.as_str().to_lowercase().get(..2) {
            Some("mo") => Weekday::Mon,
            Some("tu") => Weekday::Tue,
            Some("we") => Weekday::Wed,
            Some("th") => Weekday::Thu,
            Some("fr" | "fi") => Weekday::Fri,
            Some("sa") => Weekday::Sat,
            _ => Weekday::Sun,
        })
        .collect();
    let ranges: Vec<bool> = names
        .windows(2)
        .map(|pair| p.range.is_match(&list[pair[0].end()..pair[1].start()]))
        .collect();
    for at in (0..ranges.len()).filter(|&at| ranges[at]) {
        if at > 0 && ranges[at - 1] || ranges.get(at + 1) == Some(&true) {
            continue;
        }
        let mut day = days[at].succ();
        while day != days[at + 1] {
            days.push(day);
            day = day.succ();
        }
    }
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

    fn ymd(text: &str) -> NaiveDate {
        NaiveDate::parse_from_str(text, "%Y-%m-%d").expect("a date")
    }

    fn rule(text: &str) -> Rule {
        Rule::parse(text).unwrap_or_else(|| panic!("{text} is a rule"))
    }

    #[test]
    fn rules_read_and_write_the_parts_this_calendar_draws() {
        let cases = [
            ("FREQ=WEEKLY;BYDAY=WE,MO", "FREQ=WEEKLY;BYDAY=MO,WE"),
            (
                "freq=weekly;byday=we,mo;interval=2",
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE",
            ),
            (
                "rrule:freq=weekly;interval=2;byday=tu;until=20261212T235959Z",
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;UNTIL=20261212",
            ),
            ("Rrule:FREQ=DAILY;COUNT=5", "FREQ=DAILY;COUNT=5"),
            ("FREQ=DAILY;COUNT=10", "FREQ=DAILY;COUNT=10"),
            (
                "FREQ=MONTHLY;UNTIL=2026-12-12",
                "FREQ=MONTHLY;UNTIL=20261212",
            ),
            (
                "FREQ=MONTHLY;UNTIL=2026-1212",
                "FREQ=MONTHLY;UNTIL=20261212",
            ),
            ("FREQ=MONTHLY;INTERVAL=1;WKST=MO", "FREQ=MONTHLY"),
            ("FREQ=DAILY;INTERVAL=007", "FREQ=DAILY;INTERVAL=7"),
            ("yearly", "FREQ=YEARLY"),
            ("weekdays", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"),
        ];
        for (text, written) in cases {
            assert_eq!(rule(text).to_string(), written, "{text}");
        }
        let refused = [
            "",
            "sometimes",
            "FREQ=HOURLY",
            "BYDAY=MO",
            "FREQ=WEEKLY;INTERVAL=0",
            "FREQ=DAILY;INTERVAL=100",
            "FREQ=DAILY;INTERVAL=+5",
            "FREQ=DAILY;COUNT=1000",
            "FREQ=MONTHLY;BYDAY=MO",
            "FREQ=WEEKLY;BYDAY=2TU",
            "FREQ=WEEKLY;BYDAY=XX",
            "FREQ=DAILY;COUNT=5;UNTIL=20261212",
            "FREQ=DAILY;UNTIL=20261340",
            "FREQ=DAILY;UNTIL=2026-1-5",
            "FREQ=MONTHLY;BYMONTHDAY=15",
        ];
        for text in refused {
            assert_eq!(Rule::parse(text), None, "{text}");
        }
    }

    #[test]
    fn a_rule_built_by_hand_writes_only_what_its_frequency_draws() {
        let cases = [
            (
                Rule {
                    days: vec![Weekday::Mon],
                    ..Rule::every(Freq::Monthly)
                },
                "FREQ=MONTHLY",
            ),
            (
                Rule {
                    until: Some(date(2026, 12, 12)),
                    count: Some(3),
                    ..Rule::every(Freq::Daily)
                },
                "FREQ=DAILY;UNTIL=20261212",
            ),
            (
                Rule {
                    days: vec![Weekday::Fri, Weekday::Mon],
                    ..Rule::every(Freq::Weekly)
                },
                "FREQ=WEEKLY;BYDAY=MO,FR",
            ),
        ];
        for (rule, written) in cases {
            assert_eq!(rule.to_string(), written);
        }
    }

    #[test]
    fn dates_start_near_the_range_and_stop_at_the_rule_or_range_end() {
        // Monday 2 March 2026.
        let first = date(2026, 3, 2);
        let cases: [(&str, &str, &str, &[&str]); 5] = [
            (
                "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260309",
                "2026-03-01",
                "2026-03-31",
                &["2026-03-02", "2026-03-04", "2026-03-09"],
            ),
            (
                "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3",
                "2026-03-03",
                "2026-03-31",
                &["2026-03-04", "2026-03-09"],
            ),
            (
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE",
                "2026-03-10",
                "2026-03-30",
                &["2026-03-16", "2026-03-18", "2026-03-30"],
            ),
            (
                "FREQ=DAILY;INTERVAL=10",
                "2030-01-01",
                "2030-01-20",
                &["2030-01-10", "2030-01-20"],
            ),
            ("FREQ=MONTHLY", "2026-03-03", "2026-04-01", &[]),
        ];
        for (text, near, last, expected) in cases {
            let found: Vec<String> = rule(text)
                .dates(first, ymd(near), ymd(last))
                .map(|d| d.to_string())
                .collect();
            assert_eq!(found, expected, "{text} from {near}");
        }
    }

    #[test]
    fn occurrences_before_a_day_count_skipped_ones_and_none_before_the_start() {
        // Sunday 1 March 2026, a day the rule does not meet on.
        let first = date(2026, 3, 1);
        let weekly = rule("FREQ=WEEKLY;BYDAY=MO,WE");
        let cases = [
            ("2026-03-01", 0),
            ("2026-03-02", 0),
            ("2026-03-03", 1),
            ("2026-03-11", 3),
        ];
        for (day, count) in cases {
            assert_eq!(weekly.count_before(first, ymd(day)), count, "{day}");
        }
        assert_eq!(
            rule("FREQ=DAILY;COUNT=4").count_before(first, ymd("2026-04-01")),
            4
        );
    }

    #[test]
    fn a_rule_ended_before_a_day_ends_the_day_before_without_a_count() {
        let cases = [
            (
                "FREQ=WEEKLY;BYDAY=MO,WE",
                "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260310",
            ),
            ("FREQ=DAILY;COUNT=10", "FREQ=DAILY;UNTIL=20260310"),
            ("FREQ=DAILY;UNTIL=20261212", "FREQ=DAILY;UNTIL=20260310"),
        ];
        for (text, ended) in cases {
            assert_eq!(
                rule(text).ended_before(date(2026, 3, 11)).to_string(),
                ended
            );
        }
    }

    #[test]
    fn a_new_series_starts_on_the_first_day_its_weekly_rule_meets_on() {
        // Tuesday 3 March 2026.
        let tuesday = date(2026, 3, 3);
        let cases = [
            ("FREQ=WEEKLY;BYDAY=MO,WE", "2026-03-04"),
            ("FREQ=WEEKLY;BYDAY=TU", "2026-03-03"),
            ("FREQ=WEEKLY;BYDAY=MO", "2026-03-09"),
            ("weekly", "2026-03-03"),
            ("daily", "2026-03-03"),
        ];
        for (text, day) in cases {
            assert_eq!(rule(text).aligned_day(tuesday), ymd(day), "{text}");
        }
    }

    #[test]
    fn a_rule_moved_with_its_event_moves_its_weekdays_and_last_day() {
        let cases = [
            (
                "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260325",
                1,
                "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260326",
            ),
            ("FREQ=WEEKLY;BYDAY=SA,SU", 2, "FREQ=WEEKLY;BYDAY=MO,TU"),
            ("FREQ=WEEKLY;BYDAY=MO", -1, "FREQ=WEEKLY;BYDAY=SU"),
            ("FREQ=WEEKLY;BYDAY=MO,WE", 0, "FREQ=WEEKLY;BYDAY=MO,WE"),
            ("FREQ=MONTHLY;COUNT=4", 9, "FREQ=MONTHLY;COUNT=4"),
        ];
        for (text, by, moved) in cases {
            assert_eq!(rule(text).shifted(by).to_string(), moved, "{text} by {by}");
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
}
