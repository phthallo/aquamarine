//! Day and time phrases in a line of text: the rules `parse_line` reads a
//! task's day and time with, and the ones note suggestions find in notes,
//! including the shorthand people write there ("fri", "tmrw", "3p",
//! "2-4pm", "11/20"). Offsets are byte offsets into the text.
//!
//! The patterns follow JavaScript's ASCII-only `\b`, so the client reads
//! the same phrases it did before this moved here; `regex` has no
//! lookahead, so a rule's `after` checks the text after a match instead.
use std::cell::OnceCell;
use std::sync::LazyLock;

use chrono::{Datelike, Days, Months, NaiveDate, NaiveTime};
use regex::{Captures, Regex};

use crate::recurrence;
use crate::typo::{self, WEEKDAYS};

/// The rule that named a phrase's day, which decides how sure a match is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DayKind {
    Relative,
    Today,
    Weekday,
    Week,
    Iso,
    MonthDay,
}

impl DayKind {
    pub fn as_str(self) -> &'static str {
        match self {
            DayKind::Relative => "relative",
            DayKind::Today => "today",
            DayKind::Weekday => "weekday",
            DayKind::Week => "week",
            DayKind::Iso => "iso",
            DayKind::MonthDay => "month_day",
        }
    }
}

/// How a numeric date like 11/20 is read: the user's date format when it
/// names an order, else only when one part is over 12.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateOrder {
    MonthDay,
    DayMonth,
}

impl DateOrder {
    /// The order a `date_format` preference names, if any.
    pub fn of_format(format: &str) -> Option<DateOrder> {
        match format {
            "mdy" | "month_day" => Some(DateOrder::MonthDay),
            "dmy" | "day_month" => Some(DateOrder::DayMonth),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct DatePhrase {
    pub from: usize,
    pub to: usize,
    pub date: Option<NaiveDate>,
    pub time: Option<NaiveTime>,
    /// The end of a time range ("2-4pm").
    pub end: Option<NaiveTime>,
    /// The time is written with its half of the day: am or pm, "21:30",
    /// "09:30" or noon.
    pub exact: bool,
    pub day: Option<DayKind>,
    /// The day was written with a typo ("fridy").
    pub typo: bool,
    /// A weekday written before the date is not that date's ("Friday 19
    /// Dec" when 19 Dec is a Saturday); the date is kept.
    pub weekday_differs: bool,
}

/// What a rule reads from a match: the phrase without its place.
#[derive(Default)]
struct Read {
    date: Option<NaiveDate>,
    time: Option<NaiveTime>,
    end: Option<NaiveTime>,
    exact: bool,
    day: Option<DayKind>,
    typo: bool,
}

fn on(date: NaiveDate, day: DayKind) -> Option<Read> {
    Some(Read {
        date: Some(date),
        day: Some(day),
        ..Read::default()
    })
}

fn at(hour: u32, minute: u32, exact: bool) -> Option<Read> {
    Some(Read {
        time: Some(NaiveTime::from_hms_opt(hour, minute, 0)?),
        exact,
        ..Read::default()
    })
}

struct Match<'t> {
    caps: Captures<'t>,
    text: &'t str,
    today: NaiveDate,
    order: Option<DateOrder>,
    /// Whether the text names a repeat or a list of days, once it is asked.
    names_days: &'t OnceCell<bool>,
}

impl Match<'_> {
    fn group(&self, i: usize) -> Option<&str> {
        self.caps.get(i).map(|m| m.as_str())
    }

    fn number(&self, i: usize) -> Option<u32> {
        self.group(i)?.parse().ok()
    }

    fn whole(&self) -> regex::Match<'_> {
        self.caps.get(0).expect("group 0")
    }

    fn before(&self) -> &str {
        &self.text[..self.whole().start()]
    }

    fn after(&self) -> &str {
        &self.text[self.whole().end()..]
    }
}

struct Rule {
    pattern: Regex,
    /// False when the text after a match rules it out, as a negative
    /// lookahead would.
    after: Option<fn(&str) -> bool>,
    read: fn(&Match) -> Option<Read>,
}

pub(super) const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];
pub(super) const MONTH_NAMES: &str = "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec";
/// Day names with their short forms. "mon", "wed", "sat" and "sun" are also
/// words, so they have a rule of their own.
const DAY_NAMES: &str =
    "monday|tuesday|wednesday|thursday|friday|saturday|sunday|tue|tues|weds|thu|thur|thurs|fri";
const PART_OF_DAY: &str = r"(?:[\t ]+(?:am|pm|morning|afternoon|evening|night))?";
/// Words before a day that make it a date: "on wed", "nxt sat", "b4 fri".
const DAY_LEAD: &str = "on|next|nxt|this|by|due|before|b4|until|till";
/// Clock times written without a colon: "3.30pm", "15h30", "half 3", "3
/// o'clock". The rules below also check the words beside them.
pub(crate) const OTHER_CLOCK: &str = r"\d{1,2}\.\d{2}[\t ]?[ap]m|\d{1,2}h\d{2}|half(?:[\t -]+past)?[\t ]+\d{1,2}|\d{1,2}[\t ]?o['’]?[\t ]?clock";

pub(super) fn day_name(word: &str) -> Option<&'static str> {
    let w = word.to_lowercase();
    let full = match w.as_str() {
        "tue" | "tues" => "tuesday",
        "weds" => "wednesday",
        "thu" | "thur" | "thurs" => "thursday",
        "fri" => "friday",
        "mon" => "monday",
        "wed" => "wednesday",
        "sat" => "saturday",
        "sun" => "sunday",
        other => other,
    };
    WEEKDAYS.iter().copied().find(|day| *day == full)
}

/// `\b`, `\d` as JavaScript reads them: ASCII only.
fn re(pattern: &str) -> Regex {
    let pattern = pattern.replace(r"\b", r"(?-u:\b)").replace(r"\d", "[0-9]");
    Regex::new(&pattern).expect("a valid pattern")
}

/// `(?![<prefixes>]\d)`.
fn no_digit_after(rest: &str, prefixes: &[char]) -> bool {
    let mut chars = rest.chars();
    match chars.next() {
        Some(c) if prefixes.contains(&c) => !chars.next().is_some_and(|d| d.is_ascii_digit()),
        _ => true,
    }
}

/// An earlier rule claims its text first.
static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    vec![
        Rule {
            pattern: re(r"\b(\d{4})-(\d{2})-(\d{2})\b"),
            after: None,
            read: |m| {
                let date =
                    NaiveDate::from_ymd_opt(m.group(1)?.parse().ok()?, m.number(2)?, m.number(3)?)?;
                on(date, DayKind::Iso)
            },
        },
        // "december 4th", "Dec 4", "dec 4, 2027".
        Rule {
            pattern: re(&format!(
                r"(?i)\b({MONTH_NAMES})\.?[\t ]+(\d{{1,2}})(?:st|nd|rd|th)?(?:,?[\t ]+(\d{{4}}))?\b"
            )),
            after: Some(|rest| no_digit_after(rest, &[':', '/', '.'])),
            read: |m| {
                if word_month(m) {
                    return None;
                }
                month_day(m.today, m.group(1)?, m.number(2)?, m.group(3))
            },
        },
        // "4th december", "4 dec", "the 4th of december".
        Rule {
            pattern: re(&format!(
                r"(?i)\b(?:the[\t ]+)?(\d{{1,2}})(?:st|nd|rd|th)?[\t ]+(?:of[\t ]+)?({MONTH_NAMES})\b(?:,?[\t ]+(\d{{4}})\b)?"
            )),
            after: None,
            read: |m| {
                if word_month(m) {
                    return None;
                }
                month_day(m.today, m.group(2)?, m.number(1)?, m.group(3))
            },
        },
        // "2-4pm", "9–10:30", "11am to 1pm". Without am or pm, `plan_start` and
        // `plan_end` tell the half of the day. Without am/pm or minutes it may
        // be anything ("pages 2-4"), so one of them must be there. Minutes
        // after a full stop need am or pm ("1.50-2.50" is a price).
        Rule {
            pattern: re(
                r"(?i)\b(\d{1,2})(?:[:.](\d{2}))?[\t ]?(am|pm|a|p)?[\t ]?(?:[-–]|(to)\b)[\t ]?(\d{1,2})(?:[:.](\d{2}))?[\t ]?(am|pm|a|p)?\b",
            ),
            after: None,
            read: |m| {
                let (start_ap, end_ap) = (m.group(3), m.group(7));
                if m.whole().as_str().contains('.')
                    && ![start_ap, end_ap].iter().flatten().any(|ap| ap.len() == 2)
                {
                    return None;
                }
                if start_ap.is_none()
                    && end_ap.is_none()
                    && m.group(2).is_none()
                    && m.group(6).is_none()
                {
                    return None;
                }
                if m.group(4).is_some() {
                    let ends = match end_ap {
                        Some(end_ap) => end_ap.len() == 2,
                        None => {
                            m.group(6).is_some()
                                || start_ap.is_some_and(|ap| ap.len() == 2)
                                    && ends_range(
                                        m.text,
                                        m.caps.get(1)?.start(),
                                        m.caps.get(5)?.end(),
                                    )
                        }
                    };
                    if !ends || moves(&m.text[..m.caps.get(1)?.start()]) {
                        return None;
                    }
                }
                let mut end_hour = hour_of(m.number(5)?, end_ap)?;
                // "2-4pm": the start takes the end's am or pm, unless that
                // puts it after the end ("11-1pm").
                let mut start_hour = hour_of(m.number(1)?, start_ap.or(end_ap))?;
                if let (None, Some(end_ap)) = (start_ap, end_ap)
                    && start_hour > end_hour
                {
                    let other = if end_ap.to_lowercase().starts_with('p') {
                        "am"
                    } else {
                        "pm"
                    };
                    start_hour = hour_of(m.number(1)?, Some(other))?;
                }
                let (sm, em) = (m.number(2).unwrap_or(0), m.number(6).unwrap_or(0));
                if !(start_hour <= 23 && end_hour <= 23 && sm <= 59 && em <= 59) {
                    return None;
                }
                if end_ap.is_none() {
                    if start_ap.is_none() {
                        start_hour = plan_start(m.group(1)?, m.group(5)?)?;
                    }
                    end_hour = plan_end((start_hour, sm), m.group(5)?, em)?;
                }
                Some(Read {
                    time: NaiveTime::from_hms_opt(start_hour, sm, 0),
                    end: NaiveTime::from_hms_opt(end_hour, em, 0),
                    exact: end_ap.is_some() || (on_24(m.group(1)?) && on_24(m.group(5)?)),
                    ..Read::default()
                })
            },
        },
        // "5pm", "3p", "9:30a", "at 5pm", "@ 5pm". A bare "a" needs minutes
        // ("flat 3a"). "3.30pm" needs the whole word ("3.30p" is a price).
        Rule {
            pattern: re(
                r"(?i)(?:\b(?:at[\t ]+)|@[\t ]*)?\b(\d{1,2})(?:[:.](\d{2}))?[\t ]?(am|pm|p|a)\b",
            ),
            after: None,
            read: |m| {
                let meridiem = m.group(3)?;
                if meridiem.eq_ignore_ascii_case("a") && m.group(2).is_none()
                    || m.whole().as_str().contains('.')
                        && (meridiem.len() == 1 || m.before().ends_with(['$', '£', '€']))
                {
                    return None;
                }
                let hour = hour_of(m.number(1)?, Some(meridiem))?;
                let minute = m.number(2).unwrap_or(0);
                if hour > 23 || minute > 59 {
                    return None;
                }
                at(hour, minute, true)
            },
        },
        // "2:30" without am or pm: 1 to 6 is afternoon, as people mean it in
        // a plan; "02:30" is as written.
        Rule {
            pattern: re(r"(?i)(?:\b(?:at[\t ]+)|@[\t ]*)?\b(\d{1,2}):(\d{2})\b"),
            after: None,
            read: |m| {
                let (hour, minute) = (written_hour(m.group(1)?)?, m.number(2)?);
                if hour > 23 || minute > 59 {
                    return None;
                }
                at(hour, minute, on_24(m.group(1)?))
            },
        },
        // "15h30", "at 9h30". "2h30" and "10h30" can be a length, so they need
        // "at" or a day beside them.
        Rule {
            pattern: re(r"(?i)(\bat[\t ]+|@[\t ]*)?\b(\d{1,2})h(\d{2})\b"),
            after: None,
            read: |m| {
                static FOR: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)\bfor[\t ]+$"));
                let (written, hour, minute) = (m.group(2)?, m.number(2)?, m.number(3)?);
                let clock = m.group(1).is_some()
                    || !FOR.is_match(m.before())
                        && (on_24(written)
                            || written.len() == 2
                                && (day_word_behind(m.before()) || day_word_ahead(m.after())));
                if !clock || hour > 23 || minute > 59 {
                    return None;
                }
                let afternoon = written.len() == 1 && (1..=6).contains(&hour);
                at(
                    if afternoon { hour + 12 } else { hour },
                    minute,
                    on_24(written),
                )
            },
        },
        // "3 o'clock", "at 3 oclock pm": without am or pm, as "at 3".
        Rule {
            pattern: re(
                r"(?i)(?:\bat[\t ]+|@[\t ]*)?\b(\d{1,2})[\t ]?o['’]?[\t ]?clock\b(?:[\t ]?(am|pm)\b)?",
            ),
            after: None,
            read: |m| spoken_hour(m.number(1)?, 0, m.group(2)),
        },
        // "half 3" and "half past 3" are both 3:30, as in British English;
        // without am or pm, in the afternoon as "at 3" is. "Half 3" can also
        // count things ("half 3 apples", "cut in half 3").
        Rule {
            pattern: re(
                r"(?i)(\bat[\t ]+|@[\t ]*)?\bhalf([\t -]+past)?[\t ]+(\d{1,2})\b(?:[\t ]?(am|pm)\b)?",
            ),
            after: Some(|rest| no_digit_after(rest, &[':', '.', '/'])),
            read: |m| {
                static COUNTS: LazyLock<Regex> = LazyLock::new(|| {
                    re(
                        r"(?i)\b(?:in|an?|the|my|your|and|one|first|second|other|last|this|next)[\t ]+$",
                    )
                });
                let sure = m.group(2).is_some() || m.group(4).is_some();
                let alone = m.group(1).is_some() || !COUNTS.is_match(m.before());
                if !(sure || alone && stands_alone(m.after())) {
                    return None;
                }
                spoken_hour(m.number(3)?, 30, m.group(4))
            },
        },
        // "at 1500". The number alone can be an amount, and so it can after
        // "at" in a line about a price.
        Rule {
            pattern: re(
                r"(?i)(?:\bat[\t ]+|@[\t ]*)([01]\d|2[0-3])([0-5]\d)(?:[\t ]?h(?:rs|ours)?)?\b",
            ),
            after: Some(stands_alone),
            read: |m| {
                static PRICE: LazyLock<Regex> = LazyLock::new(|| {
                    re(
                        r"(?i)\b(?:sell|selling|sold|buy|buying|bought|bid|pric(?:e|es|ed|ing)|rent|budget|salary|cap|capped|costs?|valued|quoted?|deposit)\b",
                    )
                });
                if m.before().ends_with(char::is_alphanumeric) || PRICE.is_match(m.before()) {
                    return None;
                }
                at(m.number(1)?, m.number(2)?, on_24(m.group(1)?))
            },
        },
        // "fri 0930 standup": an amount does not start with a zero, but a
        // phone number can ("fri 0412 345 678").
        Rule {
            pattern: re(r"\b(0\d)([0-5]\d)\b"),
            after: Some(|rest| {
                static MORE: LazyLock<Regex> =
                    LazyLock::new(|| re(r"^(?:[\t ]*(?:\d|[-–/+])|[.:,]\d)"));
                !MORE.is_match(rest)
            }),
            read: |m| {
                if !day_word_behind(m.before()) {
                    return None;
                }
                at(m.number(1)?, m.number(2)?, true)
            },
        },
        // "@ 5": 1 to 7 is afternoon or evening, 8 to 11 morning, as people
        // mean it in a plan.
        Rule {
            pattern: re(r"@[\t ]*(\d{1,2})\b"),
            after: Some(|rest| no_digit_after(rest, &[':', '.'])),
            read: |m| {
                let hour = m.number(1)?;
                if !(1..=23).contains(&hour) {
                    return None;
                }
                at(plan_hour(hour), 0, on_24(m.group(1)?))
            },
        },
        // "3ish", "at 3ish": as "@ 5", 1 to 7 is afternoon or evening.
        Rule {
            pattern: re(r"(?i)(?:\bat[\t ]+)?\b(\d{1,2})[\t ]?ish\b"),
            after: None,
            read: |m| {
                let hour = m.number(1)?;
                if !(1..=12).contains(&hour) {
                    return None;
                }
                at(plan_hour(hour), 0, false)
            },
        },
        // "at 3" ending its clause or followed by a day: "drinks friday at
        // 3", "meet at 3 tmrw", but not "at 3 tables".
        Rule {
            pattern: re(r"(?i)\bat[\t ]+(\d{1,2})\b"),
            after: Some(|rest| {
                let rest = rest.strip_prefix([':', '.']).unwrap_or(rest);
                !rest.starts_with(|c: char| c.is_ascii_digit())
            }),
            read: |m| {
                let hour = m.number(1)?;
                let rest = m.after();
                let ends = rest
                    .trim_start_matches(['\t', ' '])
                    .chars()
                    .next()
                    // A private character is an "until friday" (`Marked`).
                    .is_none_or(|c| {
                        ",.;!?)]-".contains(c) || ('\u{E000}'..='\u{F8FF}').contains(&c)
                    });
                if !(1..=12).contains(&hour) || !(ends || day_word_ahead(rest)) {
                    return None;
                }
                at(plan_hour(hour), 0, false)
            },
        },
        Rule {
            pattern: re(r"(?i)\b(?:at[\t ]+)?(noon|midday|midnight)\b"),
            after: None,
            read: |m| {
                if m.group(1)?.eq_ignore_ascii_case("midnight") {
                    at(0, 0, true)
                } else {
                    at(12, 0, true)
                }
            },
        },
        Rule {
            pattern: re(r"(?i)\b(today|tdy|tomorrow|tmr|tmrw)\b"),
            after: None,
            read: |m| match m.group(1)?.to_lowercase().as_str() {
                "today" | "tdy" => on(m.today, DayKind::Today),
                _ => on(m.today + Days::new(1), DayKind::Relative),
            },
        },
        Rule {
            pattern: re(r"(?i)\b(?:by[\t ]+)?(eod|eow|eom|end of (?:the )?(?:day|week|month))\b"),
            after: None,
            read: |m| {
                let what = m.group(1)?.to_lowercase();
                // A deadline, unlike "today" in a sentence.
                if what == "eod" || what.ends_with("day") {
                    return on(m.today, DayKind::Relative);
                }
                if what == "eow" || what.ends_with("week") {
                    return on(weekday_from(m.today, "friday", true)?, DayKind::Relative);
                }
                let first = m.today.with_day(1)?;
                on((first + Months::new(1)).pred_opt()?, DayKind::Relative)
            },
        },
        Rule {
            pattern: re(&format!(
                r"(?i)\b(?:on[\t ]+|next[\t ]+|nxt[\t ]+)?({DAY_NAMES})\b{PART_OF_DAY}"
            )),
            after: None,
            read: |m| {
                on(
                    weekday_from(m.today, day_name(m.group(1)?)?, false)?,
                    DayKind::Weekday,
                )
            },
        },
        // "mon", "wed", "sat" and "sun" are also words, so they count only
        // after a word like "on" or "by", before a time ("wed 3pm"), written
        // as an abbreviation ("wed."), or as a line's label ("mon: gym").
        Rule {
            pattern: re(&format!(
                r"(?i)\b(?:({DAY_LEAD})[\t ]+)?(mon|wed|sat|sun)\b{PART_OF_DAY}"
            )),
            after: None,
            read: |m| {
                if m.group(1).is_none() && !date_context(m) {
                    return None;
                }
                on(
                    weekday_from(m.today, day_name(m.group(2)?)?, false)?,
                    DayKind::Weekday,
                )
            },
        },
        // A day or "tomorrow" written with a typo: "fridy", "on saterday",
        // "2moro".
        Rule {
            pattern: re(&format!(
                r"(?i)\b(?:({DAY_LEAD})[\t ]+)?(2?[a-z]{{3,}})\b{PART_OF_DAY}"
            )),
            after: None,
            read: |m| {
                let mut read = match typo::day(&m.group(2)?.to_lowercase())? {
                    "tomorrow" => on(m.today + Days::new(1), DayKind::Relative)?,
                    day => on(weekday_from(m.today, day, false)?, DayKind::Weekday)?,
                };
                read.typo = true;
                Some(read)
            },
        },
        Rule {
            pattern: re(r"(?i)\b(?:next|nxt)[\t ]+(?:week|wk)\b"),
            after: None,
            read: |m| {
                let from_monday = m.today.weekday().num_days_from_monday();
                on(
                    m.today + Days::new(u64::from(7 - from_monday)),
                    DayKind::Week,
                )
            },
        },
        Rule {
            pattern: re(
                r"(?i)\bin[\t ]+(\d{1,2}|a|an|one|two|three|four|five|six|seven)[\t ]+(days?|wks?|weeks?)\b",
            ),
            after: None,
            read: |m| {
                let count = m.group(1)?.to_lowercase();
                let n: u64 = match count.as_str() {
                    "a" | "an" | "one" => 1,
                    "two" => 2,
                    "three" => 3,
                    "four" => 4,
                    "five" => 5,
                    "six" => 6,
                    "seven" => 7,
                    digits => digits.parse().ok()?,
                };
                let days = if m.group(2)?.to_lowercase().starts_with('d') {
                    n
                } else {
                    n * 7
                };
                on(m.today + Days::new(days), DayKind::Relative)
            },
        },
        // 11/20, 20/11/2026. The year, when left out, is the next time that
        // day comes.
        Rule {
            pattern: re(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?\b"),
            after: Some(|rest| !rest.starts_with('/')),
            read: |m| {
                let (a, b) = (m.number(1)?, m.number(2)?);
                let year = m.group(3);
                // "1/2 cup", "3/4 done".
                if year.is_none() && a < b && a <= 3 && b <= 8 {
                    return None;
                }
                let month_first = match m.order {
                    Some(order) => order == DateOrder::MonthDay,
                    None if a <= 12 && b > 12 => true,
                    None if b <= 12 && a > 12 => false,
                    None => return None,
                };
                let (month, day) = if month_first { (a, b) } else { (b, a) };
                if let Some(year) = year {
                    let y: i32 = year.parse().ok()?;
                    let y = if year.len() == 2 { 2000 + y } else { y };
                    return on(NaiveDate::from_ymd_opt(y, month, day)?, DayKind::Iso);
                }
                let this_year = m.today.year();
                let date = NaiveDate::from_ymd_opt(this_year, month, day)?;
                let date = if date < m.today {
                    NaiveDate::from_ymd_opt(this_year + 1, month, day)?
                } else {
                    date
                };
                on(date, DayKind::Iso)
            },
        },
        Rule {
            pattern: re(r"(?i)\b(?:by|due)[\t ]+(?:the[\t ]+)?(\d{1,2})(?:st|nd|rd|th)?\b"),
            after: Some(|rest| !rest.starts_with('/')),
            read: |m| {
                let day = m.number(1)?;
                if !(1..=31).contains(&day) {
                    return None;
                }
                on(super::day_of_month(m.today, day), DayKind::MonthDay)
            },
        },
    ]
});

/// 1 to 7 is afternoon or evening, as people mean an hour in a plan.
pub(super) fn plan_hour(hour: u32) -> u32 {
    if hour <= 7 { hour + 12 } else { hour }
}

/// The hour before ":30" without am or pm: 1 to 6 is afternoon, as people mean
/// it in a plan, and "02" is as written.
fn written_hour(hour: &str) -> Option<u32> {
    let number = hour.parse().ok()?;
    let afternoon = hour.len() == 1 && (1..=6).contains(&number);
    Some(if afternoon { number + 12 } else { number })
}

/// The start of a range without am or pm: as `written_hour`, but as written
/// before an end on the 24-hour clock ("6:00-14:00").
pub(super) fn plan_start(start: &str, end: &str) -> Option<u32> {
    if on_24(end) {
        start.parse().ok()
    } else {
        written_hour(start)
    }
}

/// The hour that ends a range from `start`, without am or pm: the first such
/// time on the dial after the start ("10-2:30", "22-6:30"), unless it is on
/// the 24-hour clock.
pub(super) fn plan_end(start: (u32, u32), end: &str, minute: u32) -> Option<u32> {
    let hour: u32 = end.parse().ok()?;
    if on_24(end) {
        return Some(hour);
    }
    let morning = hour % 12;
    let afternoon = (morning + 12, minute);
    Some(if (morning, minute) <= start && afternoon > start {
        morning + 12
    } else {
        morning
    })
}

/// An hour said in words, with "am" or "pm" or in the afternoon as "at 3" is.
fn spoken_hour(hour: u32, minute: u32, meridiem: Option<&str>) -> Option<Read> {
    if !(1..=12).contains(&hour) {
        return None;
    }
    let on_dial = match meridiem {
        Some(_) => hour_of(hour, meridiem)?,
        None => plan_hour(hour),
    };
    at(on_dial, minute, meridiem.is_some())
}

/// Whether an hour can only be on the 24-hour clock: "09" or "21".
fn on_24(hour: &str) -> bool {
    hour.starts_with('0') || hour.parse().is_ok_and(|hour: u32| hour > 12)
}

/// An hour on the 24-hour clock; with "am"/"pm" (or "a"/"p") it must be on
/// the dial.
fn hour_of(hour: u32, meridiem: Option<&str>) -> Option<u32> {
    let Some(meridiem) = meridiem else {
        return Some(hour);
    };
    if !(1..=12).contains(&hour) {
        return None;
    }
    let pm = meridiem.to_lowercase().starts_with('p');
    Some(hour % 12 + if pm { 12 } else { 0 })
}

/// "may" and "march" are also words ("act 3 may be", "march 3 miles"): as
/// months they need an ordinal, "of", a year, a capital after the day ("12
/// May"), "on", "by" or "due" before, or a clock time after. "Starting" or
/// "from" before will do in a line that names a repeat or a list of days.
fn word_month(m: &Match) -> bool {
    static WORD: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)\b(?:may|march|mar)\b"));
    static SURE: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)\d(?:st|nd|rd|th)\b|\bof\b|\d{4}|(?-i:\d[\t ]+M)"));
    static LEAD: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)\b(?:on|by|due|until|till|before)[\t ]+$"));
    static START: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)\b(?:starting|starts|from|beginning)[\t ]+$"));
    let text = m.whole().as_str();
    let starts = || {
        START.is_match(m.before()) && *m.names_days.get_or_init(|| recurrence::names_days(m.text))
    };
    WORD.is_match(text)
        && !SURE.is_match(text)
        && !LEAD.is_match(m.before())
        && !TIME_AFTER.is_match(m.after())
        && !starts()
}

/// A day of a named month, the next one from today unless a year is given.
fn month_day(today: NaiveDate, month: &str, day: u32, year: Option<&str>) -> Option<Read> {
    let prefix: String = month.chars().take(3).collect::<String>().to_lowercase();
    let month = MONTHS.iter().position(|m| *m == prefix)? as u32 + 1;
    let date = match year {
        Some(year) => NaiveDate::from_ymd_opt(year.parse().ok()?, month, day)?,
        None => {
            let date = NaiveDate::from_ymd_opt(today.year(), month, day)?;
            if date < today {
                NaiveDate::from_ymd_opt(today.year() + 1, month, day)?
            } else {
                date
            }
        }
    };
    on(date, DayKind::MonthDay)
}

/// The next such weekday after today, a week on when it is today, or today
/// itself when `or_today`.
pub(super) fn weekday_from(today: NaiveDate, name: &str, or_today: bool) -> Option<NaiveDate> {
    let target = WEEKDAYS.iter().position(|day| *day == name)? as u64;
    let ahead = (target + 7 - u64::from(today.weekday().num_days_from_monday())) % 7;
    let ahead = if ahead == 0 && !or_today { 7 } else { ahead };
    Some(today + Days::new(ahead))
}

/// A clock time at the start of the text.
static TIME_AFTER: LazyLock<Regex> = LazyLock::new(|| {
    re(&format!(
        r"(?i)^[\t ]*(?:,[\t ]*)?(?:(?:at[\t ]+|@[\t ]*)(?:\d{{1,2}}(?:[\t ]?(?:am|pm|a|p))?|\d{{4}})\b|\d{{1,2}}:\d{{2}}\b|\d{{1,2}}(?::\d{{2}})?[\t ]?(?:am|pm|a|p)\b|0\d[0-5]\d\b|(?:at[\t ]+)?(?:{OTHER_CLOCK})\b)"
    ))
});

/// Whether a word that is also an ordinary word reads as a date where it is.
fn date_context(m: &Match) -> bool {
    static LABEL_HEAD: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*(?:[-*+]\s+)?$"));
    // "sat 19 dec", "sun, dec 21", "sat 19/12", "sat 2026-12-19".
    static DATE_AFTER: LazyLock<Regex> = LazyLock::new(|| {
        re(&format!(
            r"(?i)^,?[\t ]+(?:\d{{1,2}}(?:st|nd|rd|th)?[\t ]+(?:of[\t ]+)?(?:{MONTH_NAMES})\b|(?:{MONTH_NAMES})\.?[\t ]+\d{{1,2}}\b|\d{{1,2}}[/.]\d{{1,2}}\b|\d{{4}}-\d{{2}}-\d{{2}}\b)"
        ))
    });
    let rest = m.after();
    let abbreviation = rest
        .strip_prefix('.')
        .is_some_and(|r| r.chars().next().is_none_or(char::is_whitespace));
    TIME_AFTER.is_match(rest)
        || DATE_AFTER.is_match(rest)
        || abbreviation
        || starts_days(m)
        || (rest.starts_with(':') && LABEL_HEAD.is_match(m.before()))
}

/// Whether the day is where the repeat or the list of days before it starts:
/// "every day starting mon". "Every day from sun" may be about the sun.
fn starts_days(m: &Match) -> bool {
    static START: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)\b(?:(from)|starting|starts|beginning)[\t ]+(?:on[\t ]+)?$"));
    START.captures(m.before()).is_some_and(|word| {
        let sun =
            word.get(1).is_some() && m.group(2).is_some_and(|d| d.eq_ignore_ascii_case("sun"));
        let word = word.get(0).expect("group 0").range();
        !sun && recurrence::days_starting(m.text, &word, m.whole().end())
    })
}

/// Whether the text starts with a word naming a day: "at 3 tmrw".
fn day_word_ahead(rest: &str) -> bool {
    static WORD: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^[\t ]+(?:on[\t ]+)?(2?[a-z]+)"));
    let Some(word) = WORD.captures(rest).map(|c| c[1].to_lowercase()) else {
        return false;
    };
    matches!(word.as_str(), "next" | "nxt" | "this") || names_day(&word)
}

/// Whether the text ends with a word naming a day: "tmrw 0930".
fn day_word_behind(before: &str) -> bool {
    static WORD: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)(?:^|[^\w])(2?[a-z]+)[\t ]*(?:,[\t ]*)?$"));
    WORD.captures(before)
        .is_some_and(|c| names_day(&c[1].to_lowercase()))
}

fn names_day(word: &str) -> bool {
    matches!(
        word,
        "today" | "tdy" | "tonight" | "tomorrow" | "tmr" | "tmrw"
    ) || day_name(word).is_some()
        || typo::day(word).is_some()
}

/// Whether the word ending at `at` goes on with an apostrophe and a letter,
/// as in "tomorrow's": part of a longer word, so not a day.
pub(crate) fn possessive(text: &str, at: usize) -> bool {
    let mut rest = text[at..].chars();
    matches!(rest.next(), Some('\'' | '’')) && rest.next().is_some_and(char::is_alphabetic)
}

/// Whether a bare number after "to", which ends at `to`, can end the time
/// range that starts at `from`: "5pm to 6 on friday", not "5pm to 3 clients"
/// or "text at 5pm to 3".
pub(super) fn ends_range(text: &str, from: usize, to: usize) -> bool {
    static AT: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?:\bat|@)[\t ]*$"));
    !AT.is_match(&text[..from]) && stands_alone(&text[to..])
}

/// Whether the text after a bare number shows that it counts nothing: the
/// end, a comma, a day or a word such as "with".
fn stands_alone(rest: &str) -> bool {
    // A private character is an "until friday" (`Marked`).
    static NEXT: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"(?i)^[\t ]*(?:$|[\r\n,.;!?)@#\x{E000}-\x{F8FF}]|(?:on|at|in|with|for|and|then|every)\b)",
        )
    });
    no_digit_after(rest, &['.', ',']) && (NEXT.is_match(rest) || day_word_ahead(rest))
}

/// Whether the text before a time asks to change something that is there
/// already: "pls shift the review" before "3pm to 4pm", where "to" gives the
/// new time and not an end.
pub(super) fn moves(before: &str) -> bool {
    static ASKS: LazyLock<Regex> = LazyLock::new(|| {
        re(
            r"(?i)(?:^|[\r\n,.;!?])[\s\-*•\[\]]*(?:(?:please|pls|plz|can|could|would|will|you|u|i|we|need|want|have|has|must|should|gotta|to|and|also|then|just|hey|hi|ok|okay|remember|don['’]?t|forget)\s+)*(?:move|push|shift|shft|shfit|reschedule|reschedul|resched|postpone|bump|defer|punt|slide|kick|delay|put|roll|carry|bring|change|chnage|switch|swap|cancel|extend|delete)\s[^\r\n]*$",
        )
    });
    ASKS.is_match(before)
}

/// Whether the text is a question, with or without links after it.
pub(super) fn is_question(text: &str) -> bool {
    let link = |word: &&str| word.starts_with("http://") || word.starts_with("https://");
    let last = text.split_whitespace().rev().find(|word| !link(word));
    last.is_some_and(|word| word.ends_with('?'))
}

/// Every rule's phrases, in text order, a day and a time right next to each
/// other ("Friday 3pm", "3pm on Friday") read as one.
pub(super) fn adjacent(text: &str, today: NaiveDate, order: Option<DateOrder>) -> Vec<DatePhrase> {
    let mut found: Vec<DatePhrase> = Vec::new();
    let names_days = OnceCell::new();
    for rule in RULES.iter() {
        let mut from = 0;
        while let Some(caps) = rule.pattern.captures_at(text, from) {
            let whole = caps.get(0).expect("group 0");
            let (start, end) = (whole.start(), whole.end());
            if rule.after.is_some_and(|after| !after(&text[end..])) {
                from = start + text[start..].chars().next().map_or(1, char::len_utf8);
                continue;
            }
            from = if end > start { end } else { end + 1 };
            if found.iter().any(|f| start < f.to && end > f.from) || possessive(text, end) {
                continue;
            }
            let m = Match {
                caps,
                text,
                today,
                order,
                names_days: &names_days,
            };
            if let Some(read) = (rule.read)(&m) {
                found.push(DatePhrase {
                    from: start,
                    to: end,
                    date: read.date,
                    time: read.time,
                    end: read.end,
                    exact: read.exact,
                    day: read.day,
                    typo: read.typo,
                    weekday_differs: false,
                });
            }
            if from > text.len() {
                break;
            }
        }
    }
    found.sort_by_key(|p| p.from);

    // Text that may sit between a day and a time of one phrase: "Friday
    // 3pm", "tomorrow at 15:00", "3pm on Friday", "Friday, 3pm".
    static JOIN: LazyLock<Regex> =
        LazyLock::new(|| re(r"(?i)^[\t ]*(?:,[\t ]*)?(?:at[\t ]+|on[\t ]+|@[\t ]*)?$"));
    static DAY_DATE_GAP: LazyLock<Regex> = LazyLock::new(|| re(r"^\.?[\t ]*(?:,[\t ]*)?$"));
    let mut joined: Vec<DatePhrase> = Vec::with_capacity(found.len());
    for phrase in found {
        match joined.last_mut() {
            Some(last)
                if JOIN.is_match(&text[last.to..phrase.from]) && complements(last, &phrase) =>
            {
                last.to = phrase.to;
                last.date = last.date.or(phrase.date);
                last.time = last.time.or(phrase.time);
                last.end = last.end.or(phrase.end);
                last.exact |= phrase.exact;
                last.day = last.day.or(phrase.day);
                last.typo = last.typo || phrase.typo;
            }
            // "Saturday 19 Dec", "Sat, 19 Dec", "Thu. 18 Dec": one day.
            Some(last)
                if DAY_DATE_GAP.is_match(&text[last.to..phrase.from])
                    && weekday_then_date(last, &phrase) =>
            {
                last.weekday_differs =
                    last.date.map(|d| d.weekday()) != phrase.date.map(|d| d.weekday());
                last.to = phrase.to;
                last.date = phrase.date;
                last.day = phrase.day;
                last.typo = last.typo || phrase.typo;
            }
            _ => joined.push(phrase),
        }
    }
    joined
}

/// A weekday alone, then a date alone.
fn weekday_then_date(a: &DatePhrase, b: &DatePhrase) -> bool {
    a.day == Some(DayKind::Weekday)
        && a.time.is_none()
        && b.time.is_none()
        && matches!(b.day, Some(DayKind::MonthDay | DayKind::Iso))
}

/// One names only a day and the other only a time.
fn complements(a: &DatePhrase, b: &DatePhrase) -> bool {
    a.date.is_some() != b.date.is_some() && a.time.is_some() != b.time.is_some()
}

/// The phrases in `text`, in order, a day and a time next to each other
/// read as one, and a day and a time a few words apart in one clause
/// ("webinar 9am GMT fri", "mondy standup 9am") as one plan: the time goes
/// with the day, and the phrase keeps the day's place.
pub fn phrases(text: &str, today: NaiveDate, order: Option<DateOrder>) -> Vec<DatePhrase> {
    let mut joined = adjacent(text, today, order);
    let mut i = 0;
    while i + 1 < joined.len() {
        let (a, b) = (&joined[i], &joined[i + 1]);
        let gap = &text[a.to..b.from];
        if complements(a, b) && one_clause(gap) {
            let (day, time) = if a.date.is_some() { (a, b) } else { (b, a) };
            let merged = DatePhrase {
                time: time.time,
                end: time.end,
                exact: time.exact,
                ..day.clone()
            };
            joined.splice(i..=i + 1, [merged]);
        }
        i += 1;
    }
    joined
}

/// Words between a day and a time of one plan: no sentence or item break
/// and at most three words.
fn one_clause(gap: &str) -> bool {
    static BREAK_WORD: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)\b(?:and|then|or)\b"));
    if BREAK_WORD.is_match(gap) || gap.contains(['.', '!', '?', ';', ',', '+', '&', '\n']) {
        return false;
    }
    let words = gap
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .count();
    words <= 3
}

#[cfg(test)]
mod tests {
    use super::*;

    const TUESDAY: NaiveDate = NaiveDate::from_ymd_opt(2026, 11, 3).unwrap();

    type Seen = (String, Option<String>, Option<String>);

    /// Each phrase's text, date and time, read on Tuesday 3 Nov 2026.
    fn read_in(text: &str, order: Option<DateOrder>) -> Vec<Seen> {
        phrases(text, TUESDAY, order)
            .into_iter()
            .map(|p| {
                (
                    text[p.from..p.to].to_string(),
                    p.date.map(|d| d.to_string()),
                    p.time.map(|t| t.format("%H:%M").to_string()),
                )
            })
            .collect()
    }

    fn read(text: &str) -> Vec<Seen> {
        read_in(text, None)
    }

    fn one(text: &str, date: Option<&str>, time: Option<&str>) -> Vec<Seen> {
        vec![(text.into(), date.map(Into::into), time.map(Into::into))]
    }

    #[test]
    fn days_and_times_people_write() {
        let cases = [
            (
                "Write the notes tomorrow",
                "tomorrow",
                Some("2026-11-04"),
                None,
            ),
            ("Gym on friday", "on friday", Some("2026-11-06"), None),
            ("Gym on tuesday", "on tuesday", Some("2026-11-10"), None),
            (
                "Call mum tomorrow at 5pm",
                "tomorrow at 5pm",
                Some("2026-11-04"),
                Some("17:00"),
            ),
            ("Standup at 9:30", "at 9:30", None, Some("09:30")),
            ("Lunch 12am", "12am", None, Some("00:00")),
            ("Pay 2026-12-01", "2026-12-01", Some("2026-12-01"), None),
            ("Rent due 1st", "due 1st", Some("2026-12-01"), None),
            ("Rent by 31", "by 31", Some("2026-11-28"), None),
            ("Plan next week", "next week", Some("2026-11-09"), None),
            // "May" and "March" with a clear sign that they are months.
            (
                "Dentist 12 may 9am",
                "12 may 9am",
                Some("2027-05-12"),
                Some("09:00"),
            ),
            (
                "Dentist march 3 at 2pm",
                "march 3 at 2pm",
                Some("2027-03-03"),
                Some("14:00"),
            ),
            (
                "12 May at 9",
                "12 May at 9",
                Some("2027-05-12"),
                Some("09:00"),
            ),
            ("12 May dentist", "12 May", Some("2027-05-12"), None),
            ("Flight 3 March", "3 March", Some("2027-03-03"), None),
            (
                "Review next Tuesday",
                "next Tuesday",
                Some("2026-11-10"),
                None,
            ),
            (
                "Dinner Friday 3pm",
                "Friday 3pm",
                Some("2026-11-06"),
                Some("15:00"),
            ),
            (
                "Dinner 3:30 pm on Friday",
                "3:30 pm on Friday",
                Some("2026-11-06"),
                Some("15:30"),
            ),
            ("CALL MUM TOMORROW", "TOMORROW", Some("2026-11-04"), None),
            ("call mum tmrw", "tmrw", Some("2026-11-04"), None),
            ("gym tdy", "tdy", Some("2026-11-03"), None),
            ("review fri", "fri", Some("2026-11-06"), None),
            (
                "dentist thurs 3p",
                "thurs 3p",
                Some("2026-11-05"),
                Some("15:00"),
            ),
            (
                "standup weds @ 9:30",
                "weds @ 9:30",
                Some("2026-11-04"),
                Some("09:30"),
            ),
            ("brunch on sat", "on sat", Some("2026-11-07"), None),
            ("call fri pm", "fri pm", Some("2026-11-06"), None),
            ("ship it next wk", "next wk", Some("2026-11-09"), None),
            ("ship it nxt week", "nxt week", Some("2026-11-09"), None),
            ("send it by eod", "by eod", Some("2026-11-03"), None),
            ("report eow", "eow", Some("2026-11-06"), None),
            (
                "report by end of the week",
                "by end of the week",
                Some("2026-11-06"),
                None,
            ),
            (
                "invoice end of month",
                "end of month",
                Some("2026-11-30"),
                None,
            ),
            ("follow up in 2 days", "in 2 days", Some("2026-11-05"), None),
            ("follow up in a day", "in a day", Some("2026-11-04"), None),
            ("check back in 3 wks", "in 3 wks", Some("2026-11-24"), None),
            (
                "check back in two weeks",
                "in two weeks",
                Some("2026-11-17"),
                None,
            ),
            ("lunch at noon", "at noon", None, Some("12:00")),
            ("deploy midnight", "midnight", None, Some("00:00")),
            ("call 3:30p", "3:30p", None, Some("15:30")),
            ("call at 2:30", "at 2:30", None, Some("14:30")),
            ("call at 02:30", "at 02:30", None, Some("02:30")),
            ("sync 15:00", "15:00", None, Some("15:00")),
            ("drinks @ 5", "@ 5", None, Some("17:00")),
            (
                "drinks fri @ 5",
                "fri @ 5",
                Some("2026-11-06"),
                Some("17:00"),
            ),
            ("coffee 3ish", "3ish", None, Some("15:00")),
            ("call at 3.30pm", "at 3.30pm", None, Some("15:30")),
            ("call 15h30", "15h30", None, Some("15:30")),
            ("call at 1500", "at 1500", None, Some("15:00")),
            ("call half 3", "half 3", None, Some("15:30")),
            ("call 3 o'clock", "3 o'clock", None, Some("15:00")),
            (
                "drinks friday at 3",
                "friday at 3",
                Some("2026-11-06"),
                Some("15:00"),
            ),
            (
                "meet at 3 tmrw",
                "at 3 tmrw",
                Some("2026-11-04"),
                Some("15:00"),
            ),
            ("rent 11/20", "11/20", Some("2026-11-20"), None),
            ("rent 20/11", "20/11", Some("2026-11-20"), None),
            (
                "party december 4th",
                "december 4th",
                Some("2026-12-04"),
                None,
            ),
            ("party Dec 4, 2027", "Dec 4, 2027", Some("2027-12-04"), None),
            (
                "party the 4th of december",
                "the 4th of december",
                Some("2026-12-04"),
                None,
            ),
            ("trip 3 jan", "3 jan", Some("2027-01-03"), None),
            ("due on march 3", "march 3", Some("2027-03-03"), None),
        ];
        for (line, text, date, time) in cases {
            assert_eq!(read(line), one(text, date, time), "{line}");
        }
    }

    #[test]
    fn a_numeric_date_follows_the_users_order_and_rolls_to_next_year() {
        let cases = [
            (Some(DateOrder::MonthDay), "4/5", Some("2027-04-05")),
            (Some(DateOrder::DayMonth), "4/5", Some("2027-05-04")),
            (Some(DateOrder::MonthDay), "12/24", Some("2026-12-24")),
            (Some(DateOrder::DayMonth), "24/12/27", Some("2027-12-24")),
            (None, "4/5", None),
            (None, "3/1/2027", None),
        ];
        for (order, text, date) in cases {
            let dates: Vec<_> = read_in(text, order).into_iter().map(|p| p.1).collect();
            let want: Vec<Option<String>> = date.into_iter().map(|d| Some(d.into())).collect();
            assert_eq!(dates, want, "{text} {order:?}");
        }
    }

    #[test]
    fn time_ranges_give_a_start_and_an_end() {
        let cases = [
            ("workshop 2-4pm", "14:00", "16:00"),
            ("class 9–10:30", "09:00", "10:30"),
            ("lunch 11-1pm", "11:00", "13:00"),
            ("call 11am-12:30pm", "11:00", "12:30"),
            ("call 11am - 12:30pm", "11:00", "12:30"),
            ("meeting 2-3:30", "14:00", "15:30"),
            ("workshop 10-2:30", "10:00", "14:30"),
            ("call 2pm-3:30", "14:00", "15:30"),
            ("train 02:00-03:30", "02:00", "03:30"),
            ("shift 6-14:30", "06:00", "14:30"),
            ("shift 22-6:30", "22:00", "06:30"),
            ("party 10pm-2am", "22:00", "02:00"),
        ];
        for (line, start, end) in cases {
            let found = phrases(line, TUESDAY, None);
            let times: Vec<_> = found
                .iter()
                .map(|p| {
                    (
                        p.time.map(|t| t.format("%H:%M").to_string()),
                        p.end.map(|t| t.format("%H:%M").to_string()),
                    )
                })
                .collect();
            assert_eq!(times, [(Some(start.into()), Some(end.into()))], "{line}");
        }
    }

    #[test]
    fn words_fractions_and_impossible_dates_are_left_alone() {
        let lines = [
            "the sun was out, wed in may, mon ami, pages 2-4, 1/2 cup, flat 3a, a tom and jerry",
            "Pay 2026-02-30, late at 24:30, 13pm, Fridays-ish sundaymorning",
            "sundae on fridays, Frida's sundry list",
            "lunch with sundar, one manday of work",
            "act 3 may be long, march 3 miles",
            "seats at 3 tables",
            "update to version 3.30",
            "study for 2h30",
            "pay 1500 rent",
            "sell the bike at 1500",
            "half 3 apples",
        ];
        for line in lines {
            assert_eq!(read(line), [], "{line}");
        }
    }

    #[test]
    fn a_day_and_a_time_in_one_clause_are_one_plan() {
        assert_eq!(
            read("mondy standup 9am"),
            one("mondy", Some("2026-11-09"), Some("09:00"))
        );
        assert_eq!(
            read("webinar 9am GMT fri"),
            one("fri", Some("2026-11-06"), Some("09:00"))
        );
        assert_eq!(
            read("Friday we meet, 3pm"),
            [
                ("Friday".into(), Some("2026-11-06".into()), None),
                ("3pm".into(), None, Some("15:00".into())),
            ]
        );
        assert_eq!(read("gym friday and then call at 5pm").len(), 2);
    }

    #[test]
    fn a_weekday_before_a_date_is_one_day_and_the_date_wins_when_they_differ() {
        // 19 Dec 2026 is a Saturday.
        for (text, phrase, differs) in [
            ("Saturday 19 Dec at the boathouse", "Saturday 19 Dec", false),
            ("Saturday, 19 Dec", "Saturday, 19 Dec", false),
            ("saturday 19th december", "saturday 19th december", false),
            ("Saturday 2026-12-19", "Saturday 2026-12-19", false),
            ("Fri 19 Dec", "Fri 19 Dec", true),
            ("Friday 19 Dec", "Friday 19 Dec", true),
            ("fridy 19 Dec", "fridy 19 Dec", true),
            // Short forms, with a comma or a full stop, any case.
            ("Sat, 19 Dec", "Sat, 19 Dec", false),
            ("sat 19/12", "sat 19/12", false),
            ("SAT 19 DEC", "SAT 19 DEC", false),
            ("Sat. 19 Dec", "Sat. 19 Dec", false),
            ("Sun 19 Dec", "Sun 19 Dec", true),
            ("sun, dec 19", "sun, dec 19", true),
            ("Thu. 19 Dec", "Thu. 19 Dec", true),
            ("Thurs 19 Dec", "Thurs 19 Dec", true),
            ("Tues, 19 Dec", "Tues, 19 Dec", true),
            ("Mon 19th of December", "Mon 19th of December", true),
            ("wed 2026-12-19", "wed 2026-12-19", true),
            ("Satruday 19 Dec", "Satruday 19 Dec", false),
            ("saterday, 19 dec", "saterday, 19 dec", false),
        ] {
            let found = phrases(text, TUESDAY, Some(DateOrder::DayMonth));
            assert_eq!(found.len(), 1, "{text}: {found:?}");
            let p = &found[0];
            assert_eq!(&text[p.from..p.to], phrase, "{text}");
            assert_eq!(
                p.date.map(|d| d.to_string()).as_deref(),
                Some("2026-12-19"),
                "{text}"
            );
            assert_eq!(p.weekday_differs, differs, "{text}");
        }
        assert_eq!(
            read("Saturday 19 Dec 3pm"),
            one("Saturday 19 Dec 3pm", Some("2026-12-19"), Some("15:00"))
        );
        // Two days apart stay two.
        assert_eq!(read("Saturday and 19 Dec").len(), 2);
        // "sat" and "sun" as words, with no date after them, are not days.
        for text in [
            "sat 19 people down",
            "the sun 19 times",
            "sat on it, 19 Dec",
        ] {
            assert!(
                phrases(text, TUESDAY, None)
                    .iter()
                    .all(|p| p.day != Some(DayKind::Weekday)),
                "{text}"
            );
        }
    }
}
