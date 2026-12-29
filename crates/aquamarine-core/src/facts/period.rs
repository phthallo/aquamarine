//! When a line says that something holds: "since 3 March", "in 2024", "from
//! 3 to 10 March". Unlike `dates::phrases`, which reads plans, a day without
//! a year can lie in the past here, and a month or a year alone is a date.
use std::sync::LazyLock;

use chrono::{Datelike, Days, Months, NaiveDate};
use regex::Regex;

/// Years from the day of writing that a date may lie.
const YEARS: i32 = 100;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Period {
    pub(super) start: Option<NaiveDate>,
    pub(super) end: Option<NaiveDate>,
    /// The last day of the month or year that `start` is the first day of.
    pub(super) last: Option<NaiveDate>,
}

/// Which day one without a year is.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Way {
    Before,
    After,
    Nearest,
}

const MONTHS: &str = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const WEEKDAYS: &str = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";

fn whole(pattern: &str) -> Regex {
    Regex::new(&format!("(?i)^(?:{pattern})$")).unwrap()
}

static ISO: LazyLock<Regex> = LazyLock::new(|| whole(r"(\d{4})-(\d\d)-(\d\d)"));
static DAY_MONTH: LazyLock<Regex> = LazyLock::new(|| {
    whole(&format!(
        r"(?:(?:{WEEKDAYS}),? )?(?:the )?(\d{{1,2}})(?:st|nd|rd|th)?(?: of)? ({MONTHS})(?:,? (\d{{4}}))?"
    ))
});
static MONTH_DAY: LazyLock<Regex> = LazyLock::new(|| {
    whole(&format!(
        r"(?:(?:{WEEKDAYS}),? )?({MONTHS}) (\d{{1,2}})(?:st|nd|rd|th)?(?:,? (\d{{4}}))?"
    ))
});
static MONTH: LazyLock<Regex> = LazyLock::new(|| whole(&format!(r"({MONTHS})(?: (\d{{4}}))?")));
static YEAR: LazyLock<Regex> = LazyLock::new(|| whole(r"(?:19|20)\d\d"));
static WEEKDAY: LazyLock<Regex> = LazyLock::new(|| whole(&format!("(?:last )?({WEEKDAYS})")));
static BARE_DAY: LazyLock<Regex> = LazyLock::new(|| whole(r"(?:the )?(\d{1,2})(?:st|nd|rd|th)?"));
static RANGE: LazyLock<Regex> =
    LazyLock::new(|| whole(r"from (.+?) (?:to|until|till|through) (.+)"));
/// A time in the past without a day.
static SOME_TIME: LazyLock<Regex> = LazyLock::new(|| {
    whole(
        r"(?:last|this|earlier this) (?:week|weekend|month|year|spring|summer|autumn|fall|winter)|(?:a|an|one|two|three|four|five|six|a few|a couple of|\d{1,2}) (?:day|week|month|year)s? ago|recently",
    )
});

fn month_of(name: &str) -> Option<u32> {
    let names = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
    ];
    let name = name.to_lowercase();
    let at = names.iter().position(|month| name.starts_with(month))?;
    u32::try_from(at + 1).ok()
}

/// The first and last day of a month or year, or a day as both.
type Span = (NaiveDate, NaiveDate);

/// The day, month or year `text` names. The outer `None` is text that names
/// none, the inner one a day that doesn't exist or is too far away.
fn date(text: &str, said: NaiveDate, way: Way) -> Option<Option<Span>> {
    let near = |span: Span| ((span.0.year() - said.year()).abs() <= YEARS).then_some(span);
    let day = |year: i32, month: u32, day: u32| NaiveDate::from_ymd_opt(year, month, day);
    // 29 February is up to eight years away.
    let yearless = |month: u32, of: u32| {
        let near = (said.year() - 8..=said.year() + 8).filter_map(|year| day(year, month, of));
        match way {
            Way::Before => near.filter(|day| *day <= said).max(),
            Way::After => near.filter(|day| *day >= said).min(),
            Way::Nearest => near.min_by_key(|day| (*day - said).num_days().abs()),
        }
    };
    let on = |year: Option<regex::Match>, month: u32, of: &str| {
        let of = of.parse().ok()?;
        match year {
            Some(year) => day(year.as_str().parse().ok()?, month, of),
            None => yearless(month, of),
        }
    };
    let found = if let Some(caps) = ISO.captures(text) {
        day(
            caps[1].parse().ok()?,
            caps[2].parse().ok()?,
            caps[3].parse().ok()?,
        )
        .map(|day| (day, day))
    } else if let Some(caps) = DAY_MONTH.captures(text) {
        on(caps.get(3), month_of(&caps[2])?, &caps[1]).map(|day| (day, day))
    } else if let Some(caps) = MONTH_DAY.captures(text) {
        on(caps.get(3), month_of(&caps[1])?, &caps[2]).map(|day| (day, day))
    } else if let Some(caps) = MONTH.captures(text) {
        let first = on(caps.get(2), month_of(&caps[1])?, "1");
        first.map(|first| (first, first + Months::new(1) - Days::new(1)))
    } else if YEAR.is_match(text) {
        let year = text.parse().ok()?;
        day(year, 1, 1).zip(day(year, 12, 31))
    } else if let Some(caps) = WEEKDAY.captures(text) {
        let names: Vec<&str> = WEEKDAYS.split('|').collect();
        let of = names
            .iter()
            .position(|name| caps[1].eq_ignore_ascii_case(name))?;
        let of = i64::try_from(of).ok()?;
        let is = i64::from(said.weekday().num_days_from_monday());
        let apart = match way {
            Way::Before => -((is - of + 6) % 7 + 1),
            Way::After | Way::Nearest => (of - is + 6) % 7 + 1,
        };
        let day = said + chrono::TimeDelta::days(apart);
        Some((day, day))
    } else {
        let apart = match text.to_lowercase().as_str() {
            "yesterday" => -1,
            "today" => 0,
            "tomorrow" => 1,
            _ => return None,
        };
        let day = said + chrono::TimeDelta::days(apart);
        Some((day, day))
    };
    Some(found.and_then(near))
}

/// The one day that `text` names.
pub(super) fn day(text: &str, said: NaiveDate, way: Way) -> Option<NaiveDate> {
    let (first, last) = date(text, said, way)??;
    (first == last).then_some(first)
}

fn range(from: &str, to: &str, said: NaiveDate) -> Option<Period> {
    let to_span = date(to, said, Way::Nearest)?;
    let from_span = match (BARE_DAY.captures(from), to_span) {
        (Some(caps), Some((day, last))) if day == last => {
            let of = caps[1].parse().ok()?;
            Some(day.with_day(of).map(|day| (day, day)))
        }
        (Some(_), _) => return to_span.is_none().then(Period::default),
        // One without a year is the last before the end.
        (None, end) => date(from, end.map_or(said, |(_, last)| last), Way::Before),
    }?;
    let (Some((start, _)), Some((_, end))) = (from_span, to_span) else {
        return Some(Period::default());
    };
    Some(match start <= end {
        true => Period {
            start: Some(start),
            end: Some(end),
            last: None,
        },
        false => Period::default(),
    })
}

/// The period that all of `text` says, written on `said`. `change`: it is
/// about something that happened, and not about how things are. `None` when
/// `text` is anything else.
pub(super) fn period(text: &str, said: NaiveDate, change: bool) -> Option<Period> {
    let start = |span: Option<Span>| Period {
        start: span.map(|(first, _)| first),
        end: None,
        last: span.map(|(_, last)| last),
    };
    if text.is_empty() || text.eq_ignore_ascii_case("now") {
        return Some(Period::default());
    }
    if change {
        if SOME_TIME.is_match(text) {
            return Some(Period::default());
        }
        let bare = ["today", "yesterday"].contains(&text.to_lowercase().as_str());
        let after = text.strip_prefix("on ").or(text.strip_prefix("in "));
        let of = after.or(bare.then_some(text))?;
        return date(of, said, Way::Before).map(start);
    }
    if let Some(from) = text.strip_prefix("since ") {
        return date(from, said, Way::Before).map(start);
    }
    if let Some(to) = text
        .strip_prefix("until ")
        .or(text.strip_prefix("till "))
        .or(text.strip_prefix("til "))
    {
        // The day someone is back can be the first of a month.
        let end = date(to, said, Way::After)?.map(|(first, _)| first);
        return Some(Period {
            end,
            ..Period::default()
        });
    }
    let caps = RANGE.captures(text)?;
    range(&caps[1], &caps[2], said)
}
