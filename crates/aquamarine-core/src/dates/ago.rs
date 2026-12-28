//! Longer times that have been, in a question about the past: "in March",
//! "last month", "two weeks ago", "since 2025". `asked` reads days and weeks.
use chrono::{Datelike, Days, Months, NaiveDate};

use super::phrases::{MONTH_NAMES, MONTHS};
use super::search::number;

/// The first and the last day of a time that has begun.
type Span = (NaiveDate, NaiveDate);

/// What a question says about when.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Ago {
    pub days: Option<Span>,
    /// The months and years among the words of `days`: they can also be what
    /// something was about.
    pub names: String,
    /// The question's other words.
    pub rest: String,
    /// It has a time that wasn't read.
    pub unread: bool,
}

const IN: &[&str] = &["in", "during", "within"];
/// Before a month's name, which can also be a person's name or a verb.
const LEADS: &[&str] = &[
    "early", "end", "from", "last", "late", "mid", "of", "previous", "since", "start", "the",
    "this",
];
const JOINS: &[&str] = &["and", "or", "through", "to"];
/// A time before or after another one.
const BEYOND: &[&str] = &["after", "before", "by", "next", "till", "until"];
const VAGUE: &[&str] = &[
    "ago",
    "autumn",
    "christmas",
    "easter",
    "fall",
    "month",
    "months",
    "spring",
    "summer",
    "weeks",
    "winter",
    "year",
    "years",
];

fn month_of(word: &str) -> Option<u32> {
    MONTH_NAMES.split('|').find(|name| *name == word)?;
    let i = MONTHS.iter().position(|m| word.starts_with(m))?;
    Some(i as u32 + 1)
}

fn year_of(word: &str) -> Option<i32> {
    let year = word.parse().ok()?;
    (word.len() == 4 && (1970..2100).contains(&year)).then_some(year)
}

fn count_of(word: &str) -> Option<u32> {
    const WORDS: &[&str] = &[
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
        "twelve",
    ];
    if matches!(word, "a" | "an") {
        return Some(1);
    }
    let named = WORDS.iter().position(|w| *w == word);
    named
        .map(|i| i as u32 + 1)
        .or_else(|| word.parse().ok().filter(|n| *n < 1_000))
}

fn month(day: NaiveDate) -> Option<Span> {
    let first = day.with_day(1)?;
    Some((first, first + Months::new(1) - Days::new(1)))
}

fn year(year: i32) -> Option<Span> {
    Some((
        NaiveDate::from_ymd_opt(year, 1, 1)?,
        NaiveDate::from_ymd_opt(year, 12, 31)?,
    ))
}

/// The time `n` units before today, as wide as the unit: people round.
fn before(today: NaiveDate, n: u32, unit: &str) -> Option<Span> {
    match unit.strip_suffix('s').unwrap_or(unit) {
        "day" => {
            let day = today.checked_sub_days(Days::new(n.into()))?;
            Some((day, day))
        }
        "week" | "wk" => {
            let day = today.checked_sub_days(Days::new(u64::from(n) * 7))?;
            Some((day - Days::new(3), day + Days::new(3)))
        }
        "month" => month(today.checked_sub_months(Months::new(n))?),
        "year" => year(today.year().checked_sub(i32::try_from(n).ok()?)?),
        _ => None,
    }
}

/// Reads the times that have been in `text`. A month without a year is the
/// latest one that has begun.
pub fn ago(text: &str, today: NaiveDate) -> Ago {
    let words: Vec<&str> = text.split_whitespace().collect();
    let lower: Vec<String> = words
        .iter()
        .map(|word| {
            let word = word.to_lowercase().replace('\u{2019}', "'");
            let word = word.trim_matches(|c: char| !c.is_alphanumeric());
            word.strip_suffix("'s").unwrap_or(word).to_string()
        })
        .collect();
    let word = |i: usize| lower.get(i).map_or("", String::as_str);
    let ahead_of = |i: usize| i.checked_sub(1).map_or("", word);
    let mut used = vec![false; words.len()];
    let mut out = Ago::default();
    let mut names = Vec::new();

    let mut i = 0;
    while i < words.len() {
        let (w, lead) = (word(i), ahead_of(i));
        let mut from = i;
        let mut to = i + 1;
        let mut named = false;
        let span = if let ("last" | "previous", "month" | "year") = (w, word(i + 1)) {
            to = i + 2;
            before(today, 1, word(i + 1))
        } else if w == "this" && word(i + 1) == "year" {
            to = i + 2;
            year(today.year())
        } else if let (Some(n), "ago") = (count_of(w), word(i + 2)) {
            to = i + 3;
            before(today, n, word(i + 1))
        } else if let Some(m) = month_of(w) {
            named = true;
            let day_before = match lead {
                "of" => i.checked_sub(2).map(|d| (d, word(d))),
                _ => i.checked_sub(1).map(|d| (d, lead)),
            };
            let day_before = day_before
                .and_then(|(at, d)| Some((at, number(d).filter(|d| (1..=31).contains(d))?)))
                .filter(|(at, _)| w != "may" || matches!(ahead_of(*at), "on" | "from" | "since"));
            let mut day = day_before.map(|(at, day)| {
                from = at;
                day
            });
            // Not "in March 3 people came".
            if day.is_none() && !IN.contains(&lead) {
                day = number(word(to)).filter(|d| (1..=31).contains(d));
                to += usize::from(day.is_some());
            }
            let said = year_of(word(to));
            to += usize::from(said.is_some());
            let cue = day.is_some()
                || said.is_some()
                || words.len() == 1
                || IN.contains(&lead)
                || lead == "between"
                || (JOINS.contains(&lead) && out.days.is_some())
                // Not "this may be".
                || (LEADS.contains(&lead) && (w != "may" || matches!(lead, "last" | "since")));
            let of = |y: i32| {
                let first = NaiveDate::from_ymd_opt(y, m, day.unwrap_or(1))?;
                match day {
                    Some(_) => Some((first, first)),
                    None => month(first),
                }
            };
            let this = (today.year(), today.month()) == (today.year(), m);
            match said {
                _ if !cue => None,
                Some(y) => of(y),
                None if lead == "last" && this => of(today.year() - 1),
                // A leap day can be some years off.
                None => (0..=8)
                    .filter_map(|n| of(today.year() - n))
                    .find(|(first, _)| *first <= today),
            }
        } else if let Some(y) =
            year_of(w).filter(|_| IN.contains(&lead) || lead == "since" || words.len() == 1)
        {
            named = true;
            year(y)
        } else {
            None
        };
        let lead = ahead_of(from);
        match span.filter(|(first, _)| *first <= today && !BEYOND.contains(&lead)) {
            Some((first, last)) => {
                let last = if lead == "since" { today } else { last };
                let (a, b) = out.days.unwrap_or((first, last));
                out.days = Some((a.min(first), b.max(last)));
                used[from..to].fill(true);
                // "at the end of March".
                for at in (0..from).rev() {
                    if used[at] || !(IN.contains(&word(at)) || LEADS.contains(&word(at))) {
                        break;
                    }
                    used[at] = true;
                }
                if named {
                    names.extend(from..to);
                }
                i = to;
            }
            None => i += 1,
        }
    }
    let left = |i: &usize| !used[*i];
    out.unread = (0..words.len())
        .filter(left)
        .any(|i| VAGUE.contains(&word(i)) || (month_of(word(i)).is_some() && word(i) != "may"));
    let join = |at: Vec<usize>| {
        let at: Vec<&str> = at.into_iter().map(|i| words[i]).collect();
        at.join(" ")
    };
    out.rest = join((0..words.len()).filter(left).collect());
    out.names = join(names);
    out
}
