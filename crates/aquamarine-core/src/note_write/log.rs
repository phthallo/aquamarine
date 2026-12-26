//! Sections that grow over time and the entries in them, so that a write
//! adds what a section is missing instead of a second copy of it.
//!
//! A section is known by what its heading means: "December so far",
//! "Dec (so far)" and "December 2026" are one month. An entry is a list
//! item at the start of a line; one that starts with a day, as a
//! daily-note link or in words, is that day's entry. Lines already in a
//! note are never reworded: an entry whose days, or whose words, a
//! section already holds is left out.

use std::collections::BTreeSet;
use std::sync::LazyLock;

use chrono::{Datelike, NaiveDate};
use regex::Regex;
use serde::Serialize;

use super::{appended, code_lines, headings, table};
use crate::markdown::{escaped, note_path_title};
use crate::typo;

const MONTHS: [&str; 12] = [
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
];
const WEEKDAYS: [&str; 17] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "mon",
    "tue",
    "tues",
    "wed",
    "thu",
    "thur",
    "thurs",
    "fri",
    "sat",
    "sun",
];
/// Words a heading may add to a period without naming another one.
const RELATIVE: [&str; 4] = ["so far", "to date", "until now", "till now"];
/// A range longer than this keeps only its first and last day.
const RANGE_DAYS: i64 = 62;
/// Longer entries count as the same only when their words are equal.
const FUZZY_CHARS: usize = 400;

/// What a note's sections are read against.
pub struct Context<'a> {
    pub today: NaiveDate,
    /// How "10/12" reads: `Some(true)` month first, `Some(false)` day
    /// first, `None` only when one of the numbers is over 12.
    pub month_first: Option<bool>,
    /// The note's title. A heading or a day written without a year takes
    /// the year a title such as "2026" or "2026-12-10" names.
    pub title: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SectionKey {
    Month {
        year: i32,
        month: u32,
    },
    Year(i32),
    /// Any other heading: lower case, punctuation and relative words left
    /// out.
    Text(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EntryKey {
    Days(BTreeSet<NaiveDate>),
    Words(String),
}

#[derive(Debug, Clone)]
pub struct Entry {
    pub key: EntryKey,
    /// Its words, as `words` writes them, to find repeats.
    pub words: String,
    /// Line indexes: the list item's line, and the line after its last.
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone)]
pub struct Section {
    pub key: SectionKey,
    pub heading: String,
    pub level: usize,
    /// The heading's line index.
    pub line: usize,
    /// The line after the section's own text: its first sub-heading, or
    /// its end.
    pub own_end: usize,
    /// The line after the section, sub-headings included.
    pub end: usize,
    /// The list items of its own text.
    pub entries: Vec<Entry>,
    /// The other paragraphs of its own text, as `(start, end, words)`.
    pub paragraphs: Vec<(usize, usize, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Outcome {
    Added,
    /// The section already had it: `existing` is that entry's first line,
    /// which stays as it is.
    Kept {
        existing: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EntryResult {
    /// The entry's first line, as sent.
    pub entry: String,
    #[serde(flatten)]
    pub outcome: Outcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Upserted {
    pub body: String,
    pub results: Vec<EntryResult>,
    /// More than one heading means the section: the entries went to the
    /// first, and `tidy` would merge the others into it.
    pub repeated_section: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Tidied {
    pub body: String,
    /// How many repeated sections were merged.
    pub merged: usize,
    /// The first line of each moved entry that was kept beside a different
    /// entry for the same day, for the person to look over.
    pub kept_both: Vec<String>,
    /// Headings of repeats left where they are because they hold
    /// sub-headings.
    pub left: Vec<String>,
}

/// The year a title such as "2026" or "2026-12-10" names.
fn title_year(title: &str) -> Option<i32> {
    let t = title.trim();
    let digits = t.get(..4)?;
    (digits.bytes().all(|b| b.is_ascii_digit()) && (t.len() == 4 || t[4..].starts_with('-')))
        .then(|| digits.parse().ok())
        .flatten()
}

/// The month a word names, 1 to 12: a full name, a short one ("dec",
/// "sept") or a full name one typo away ("decmber").
fn month_of(word: &str) -> Option<u32> {
    let word = word.to_ascii_lowercase();
    if word == "sept" {
        return Some(9);
    }
    if let Some(i) = MONTHS
        .iter()
        .position(|m| *m == word || (word.len() == 3 && m.starts_with(&word)))
    {
        return Some(i as u32 + 1);
    }
    if word.len() < 5 {
        return None;
    }
    let close: Vec<usize> = (0..12)
        .filter(|&i| typo::distance(&word, MONTHS[i], 1) <= 1)
        .collect();
    match close[..] {
        [i] => Some(i as u32 + 1),
        _ => None,
    }
}

fn four_digit_year(word: &str) -> Option<i32> {
    (word.len() == 4 && word.bytes().all(|b| b.is_ascii_digit()))
        .then(|| word.parse().ok())
        .flatten()
}

/// Lower case, each run of anything but letters and digits one space.
fn words(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.trim_end().to_string()
}

/// A heading's words without the ones that say a period is not over yet.
fn heading_words(heading: &str) -> (String, bool) {
    let mut text = format!(" {} ", words(heading));
    let mut relative = false;
    for phrase in RELATIVE {
        let padded = format!(" {phrase} ");
        while let Some(at) = text.find(&padded) {
            text.replace_range(at..at + padded.len(), " ");
            relative = true;
        }
    }
    (text.trim().to_string(), relative)
}

/// What a heading means. A month without a year is the one in the year
/// the note's title names, else its latest start no later than today.
pub fn section_key(heading: &str, cx: &Context) -> SectionKey {
    let (text, _) = heading_words(heading);
    let parts: Vec<&str> = text.split(' ').filter(|w| !w.is_empty()).collect();
    let month_year = |month: u32| {
        title_year(cx.title).unwrap_or(if month <= cx.today.month() {
            cx.today.year()
        } else {
            cx.today.year() - 1
        })
    };
    match parts[..] {
        [w] => {
            if let Some(year) = four_digit_year(w) {
                return SectionKey::Year(year);
            }
            if let Some(month) = month_of(w) {
                return SectionKey::Month {
                    year: month_year(month),
                    month,
                };
            }
        }
        [a, b] => match (
            month_of(a),
            four_digit_year(b),
            four_digit_year(a),
            month_of(b),
        ) {
            (Some(month), Some(year), _, _) | (_, _, Some(year), Some(month)) => {
                return SectionKey::Month { year, month };
            }
            _ => {}
        },
        _ => {}
    }
    SectionKey::Text(text)
}

/// The text of a list item at the start of a line: after "- ", "* ", "+ "
/// or "1. ", and after a task box.
pub fn bullet(line: &str) -> Option<&str> {
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    let rest = if digits > 0 {
        line[digits..].strip_prefix(['.', ')'])?
    } else {
        line.strip_prefix(['-', '*', '+'])?
    };
    if !rest.starts_with([' ', '\t']) {
        return None;
    }
    let rest = rest.trim_start();
    Some(
        ["[ ] ", "[x] ", "[X] "]
            .iter()
            .find_map(|b| rest.strip_prefix(b))
            .unwrap_or(rest),
    )
}

/// The sections of a note's lines, with the entries of each.
pub fn sections(lines: &[&str], cx: &Context) -> Vec<Section> {
    let heads = headings(lines);
    let code = code_lines(lines);
    heads
        .iter()
        .enumerate()
        .map(|(k, &(line, level, title))| {
            let end = heads[k + 1..]
                .iter()
                .find(|(_, l, _)| *l <= level)
                .map_or(lines.len(), |(i, _, _)| *i);
            let own_end = heads.get(k + 1).map_or(lines.len(), |(i, _, _)| *i);
            let key = section_key(title, cx);
            let (entries, paragraphs) = blocks(lines, &code, line + 1, own_end, &key, cx);
            Section {
                key,
                heading: title.to_string(),
                level,
                line,
                own_end,
                end,
                entries,
                paragraphs,
            }
        })
        .collect()
}

type Paragraph = (usize, usize, String);

/// The list items and the other paragraphs of `lines[from..to]`. A list
/// item runs on over indented lines, lines that follow it without a blank
/// line, and code.
fn blocks(
    lines: &[&str],
    code: &[bool],
    from: usize,
    to: usize,
    key: &SectionKey,
    cx: &Context,
) -> (Vec<Entry>, Vec<Paragraph>) {
    let mut entries = Vec::new();
    let mut paragraphs = Vec::new();
    let mut i = from;
    while i < to {
        let line = lines[i];
        if line.trim().is_empty() {
            i += 1;
            continue;
        }
        let start = i;
        let item = !code[i] && bullet(line).is_some();
        i += 1;
        loop {
            // Past blank lines only when an indented line follows.
            let mut next = i;
            while next < to && lines[next].trim().is_empty() {
                next += 1;
            }
            if next >= to {
                break;
            }
            let l = lines[next];
            let indented = l.starts_with([' ', '\t']);
            let joins = if next > i {
                item && indented
            } else {
                indented || !starts_item(l, code[next])
            };
            if !joins {
                break;
            }
            i = next + 1;
        }
        let text: Vec<&str> = lines[start..i].to_vec();
        let all = words(&text.join(" "));
        if item {
            let first = bullet(lines[start]).unwrap_or_default();
            let key = match item_days(first, year_of(key), cx) {
                Some(days) => EntryKey::Days(days),
                None => EntryKey::Words(all.clone()),
            };
            entries.push(Entry {
                key,
                words: all,
                start,
                end: i,
            });
        } else {
            paragraphs.push((start, i, all));
        }
    }
    (entries, paragraphs)
}

fn starts_item(line: &str, code: bool) -> bool {
    !code && bullet(line).is_some()
}

/// The year a section's heading names.
pub fn year_of(key: &SectionKey) -> Option<i32> {
    match key {
        SectionKey::Month { year, .. } | SectionKey::Year(year) => Some(*year),
        SectionKey::Text(_) => None,
    }
}

#[derive(Clone, Copy, Default)]
struct Part {
    day: u32,
    month: Option<u32>,
    year: Option<i32>,
}

#[derive(Clone, Copy, PartialEq)]
enum Join {
    And,
    Through,
}

struct Cursor<'s> {
    s: &'s str,
    at: usize,
}

impl<'s> Cursor<'s> {
    fn rest(&self) -> &'s str {
        &self.s[self.at..]
    }

    fn space(&mut self) {
        let rest = self.rest();
        self.at += rest.len() - rest.trim_start_matches([' ', '\t']).len();
    }

    fn eat(&mut self, text: &str) -> bool {
        let rest = self.rest();
        let ok = rest
            .get(..text.len())
            .is_some_and(|r| r.eq_ignore_ascii_case(text));
        if ok {
            self.at += text.len();
        }
        ok
    }

    fn word(&self) -> &'s str {
        let rest = self.rest();
        let len = rest.bytes().take_while(u8::is_ascii_alphabetic).count();
        &rest[..len]
    }

    fn number(&mut self) -> Option<(u32, usize)> {
        let rest = self.rest();
        let len = rest.bytes().take_while(u8::is_ascii_digit).count();
        if len == 0 || len > 4 {
            return None;
        }
        self.at += len;
        Some((rest[..len].parse().ok()?, len))
    }

    fn ordinal(&mut self) {
        for suffix in ["st", "nd", "rd", "th"] {
            if self.eat(suffix) {
                return;
            }
        }
    }

    /// ", 2026" or " 2026" after a day.
    fn year(&mut self) -> Option<i32> {
        let back = self.at;
        self.eat(",");
        self.space();
        match self.number() {
            Some((year, 4)) if !self.rest().starts_with(|c: char| c.is_alphanumeric()) => {
                Some(year as i32)
            }
            _ => {
                self.at = back;
                None
            }
        }
    }
}

fn iso(text: &str) -> Option<NaiveDate> {
    let t = text.get(..10)?;
    let b = t.as_bytes();
    (b[4] == b'-' && b[7] == b'-')
        .then(|| NaiveDate::parse_from_str(t, "%Y-%m-%d").ok())
        .flatten()
}

fn whole(date: NaiveDate) -> Part {
    Part {
        day: date.day(),
        month: Some(date.month()),
        year: Some(date.year()),
    }
}

/// One day at the cursor, as a link to its daily note or in words.
fn part(c: &mut Cursor, cx: &Context) -> Option<Part> {
    let start = c.at;
    let rest = c.rest();
    if let Some(inner) = rest.strip_prefix("[[") {
        let close = inner.find("]]")?;
        let title = inner[..close].split(['|', '#']).next()?.trim();
        let date = iso(title).filter(|_| title.len() == 10)?;
        c.at += close + 4;
        return Some(whole(date));
    }
    if rest.starts_with('[') {
        let label_end = rest.find("](")?;
        let after = &rest[label_end + 2..];
        let href_end = after.find(')')?;
        let title = note_path_title(&after[..href_end])?;
        let date = iso(&title).filter(|_| title.len() == 10)?;
        c.at += label_end + 2 + href_end + 1;
        return Some(whole(date));
    }
    let weekday = c.word();
    if !weekday.is_empty() && WEEKDAYS.contains(&weekday.to_ascii_lowercase().as_str()) {
        c.at += weekday.len();
        c.eat(".");
        c.eat(",");
        c.space();
    }
    if let Some(date) =
        iso(c.rest()).filter(|_| !c.rest()[10..].starts_with(|ch: char| ch.is_ascii_digit()))
    {
        c.at += 10;
        return Some(whole(date));
    }
    let found = if c.rest().starts_with(|ch: char| ch.is_ascii_digit()) {
        day_first(c, cx)
    } else {
        month_first(c)
    };
    if found.is_none() {
        c.at = start;
    }
    found
}

/// "10 December", "10th of Dec, 2026", "10/12", or a bare "12" that
/// takes the month of a day after it ("12 and 13 December").
fn day_first(c: &mut Cursor, cx: &Context) -> Option<Part> {
    let (first, len) = c.number()?;
    if len > 2 {
        return None;
    }
    if c.eat("/") {
        let (second, len) = c.number()?;
        if len > 2 {
            return None;
        }
        let year = if c.eat("/") {
            match c.number()? {
                (y, 2) => Some(2000 + y as i32),
                (y, 4) => Some(y as i32),
                _ => return None,
            }
        } else {
            None
        };
        let month_first = match cx.month_first {
            Some(order) => order,
            None if first > 12 => false,
            None if second > 12 => true,
            None => return None,
        };
        let (day, month) = if month_first {
            (second, first)
        } else {
            (first, second)
        };
        return Some(Part {
            day,
            month: Some(month),
            year,
        });
    }
    c.ordinal();
    let bare = c.at;
    c.space();
    if c.eat("of") {
        c.space();
    }
    let word = c.word();
    if let Some(month) = month_of(word) {
        c.at += word.len();
        c.eat(".");
        let year = c.year();
        return Some(Part {
            day: first,
            month: Some(month),
            year,
        });
    }
    c.at = bare;
    Some(Part {
        day: first,
        month: None,
        year: None,
    })
}

/// "Dec 10", "December 10th, 2026".
fn month_first(c: &mut Cursor) -> Option<Part> {
    let word = c.word();
    let month = month_of(word)?;
    c.at += word.len();
    c.eat(".");
    c.space();
    let (day, len) = c.number()?;
    if len > 2 {
        return None;
    }
    c.ordinal();
    let year = c.year();
    Some(Part {
        day,
        month: Some(month),
        year,
    })
}

/// "and", "&", "," or a dash or "to" between two days.
fn join(c: &mut Cursor) -> Option<Join> {
    c.space();
    for (text, join) in [
        (",", Join::And),
        ("&", Join::And),
        ("and ", Join::And),
        ("-", Join::Through),
        ("\u{2013}", Join::Through),
        ("\u{2014}", Join::Through),
        ("to ", Join::Through),
        ("through ", Join::Through),
        ("thru ", Join::Through),
    ] {
        if c.eat(text) {
            c.space();
            return Some(join);
        }
    }
    None
}

/// The year closest to today for a day written without one.
fn nearest_year(month: u32, day: u32, today: NaiveDate) -> Option<i32> {
    (today.year() - 1..=today.year() + 1)
        .filter_map(|y| NaiveDate::from_ymd_opt(y, month, day).map(|d| (y, d)))
        .min_by_key(|(_, d)| (*d - today).num_days().abs())
        .map(|(y, _)| y)
}

/// The days the start of an entry's text names, if it starts with any.
/// `year`: the section's, for a day written without one.
pub fn days(text: &str, year: Option<i32>, cx: &Context) -> Option<BTreeSet<NaiveDate>> {
    days_at(&mut Cursor { s: text, at: 0 }, year, cx)
}

/// [`days`] of a list item's text, which can write the day as "10. May", also
/// with the backslash that [`plain_item`] gives it.
fn item_days(text: &str, year: Option<i32>, cx: &Context) -> Option<BTreeSet<NaiveDate>> {
    static DOT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(\d{1,2})\\?\.\s+").expect("a valid pattern"));
    days(&DOT.replace(text, "$1 "), year, cx)
}

/// `days` from the cursor, which moves to the end of the last day read.
fn days_at(c: &mut Cursor, year: Option<i32>, cx: &Context) -> Option<BTreeSet<NaiveDate>> {
    let mut parts = vec![(part(c, cx)?, None)];
    let mut ends = vec![c.at];
    loop {
        let back = c.at;
        let Some(how) = join(c) else {
            c.at = back;
            break;
        };
        match part(c, cx) {
            Some(next) => {
                parts.push((next, Some(how)));
                ends.push(c.at);
            }
            None => {
                c.at = back;
                break;
            }
        }
    }
    // A day followed by letters or digits was not a day ("10 Decembers").
    if c.rest().starts_with(|ch: char| ch.is_alphanumeric()) {
        return None;
    }
    // "12 and 13 December": a bare day takes the month and year after it;
    // bare days at the end name no month and are left out.
    let mut carry: Option<(u32, Option<i32>)> = None;
    for (p, _) in parts.iter_mut().rev() {
        match (p.month, carry) {
            (Some(month), _) => carry = Some((month, p.year)),
            (None, Some((month, y))) => {
                p.month = Some(month);
                p.year = p.year.or(y);
            }
            (None, None) => {}
        }
    }
    while parts.last().is_some_and(|(p, _)| p.month.is_none()) {
        parts.pop();
    }
    c.at = ends[parts.len().checked_sub(1)?];
    let title = title_year(cx.title);
    let mut dates: Vec<(NaiveDate, bool, Option<Join>)> = Vec::new();
    for (p, how) in &parts {
        let month = p.month?;
        let (y, written) = match p.year {
            Some(y) => (y, true),
            None => (
                year.or(title)
                    .or_else(|| nearest_year(month, p.day, cx.today))?,
                false,
            ),
        };
        dates.push((NaiveDate::from_ymd_opt(y, month, p.day)?, written, *how));
    }
    let mut out = BTreeSet::new();
    for i in 0..dates.len() {
        let (mut date, written, how) = dates[i];
        if how == Some(Join::Through) && i > 0 {
            let from = dates[i - 1].0;
            // "31 Dec - 2 Jan": the end is in the next year.
            if date < from && !written {
                date = date.with_year(date.year() + 1)?;
                dates[i].0 = date;
            }
            if (date - from).num_days() <= RANGE_DAYS {
                out.extend(from.iter_days().take_while(|d| *d <= date));
            }
        }
        out.insert(date);
    }
    (!out.is_empty()).then_some(out)
}

/// The year for a day written without one on line `line`: the one a
/// heading above it names, else its month heading's.
pub fn line_year(sections: &[Section], line: usize) -> Option<i32> {
    let above = || {
        sections
            .iter()
            .rev()
            .filter(|s| (s.line..s.end).contains(&line))
    };
    above()
        .find_map(|s| match s.key {
            SectionKey::Year(year) => Some(year),
            _ => None,
        })
        .or_else(|| above().find_map(|s| year_of(&s.key)))
}

/// Every day `text` names, wherever in it, and `text` without them. Other
/// notes' links and link addresses are not read. `year` is as in `days`.
pub fn named_days(text: &str, year: Option<i32>, cx: &Context) -> (BTreeSet<NaiveDate>, String) {
    const AROUND: [char; 10] = [
        ' ', '\t', ',', ':', ';', '.', '-', '\u{2013}', '\u{2014}', '*',
    ];
    let mut found = BTreeSet::new();
    let mut left = String::new();
    let mut from = 0;
    let mut at = 0;
    while let Some(next) = text[at..].chars().next() {
        let starts = text[..at]
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || "([*_~\"'\u{201c}\u{2018}".contains(c));
        let mut c = Cursor { s: text, at };
        if starts && let Some(days) = days_at(&mut c, year, cx) {
            found.extend(days);
            let mut before = text[from..at].trim_end_matches(AROUND);
            for word in ["the", "on"] {
                if let Some(cut) = before.len().checked_sub(word.len())
                    && before
                        .get(cut..)
                        .is_some_and(|w| w.eq_ignore_ascii_case(word))
                    && !before[..cut].ends_with(char::is_alphanumeric)
                {
                    before = before[..cut].trim_end_matches(AROUND);
                }
            }
            let mut after = &text[c.at..];
            if let (Some(b), Some(a)) = (before.strip_suffix('('), after.strip_prefix(')')) {
                before = b.trim_end_matches(AROUND);
                after = a;
            }
            left.push_str(before);
            left.push(' ');
            at = text.len() - after.trim_start_matches(AROUND).len();
            from = at;
            continue;
        }
        let skip = [("[[", "]]"), ("](", ")")]
            .iter()
            .find_map(|(open, close)| {
                let inner = text[at..].strip_prefix(open)?;
                Some(open.len() + inner.find(close)? + close.len())
            });
        at += skip.unwrap_or(next.len_utf8());
    }
    left.push_str(&text[from..]);
    (found, left.trim().to_string())
}

/// Whether two texts, as `words` writes them, say the same thing: one typo
/// per ten characters, so a text under ten must match exactly.
fn near(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let len = a.chars().count().max(b.chars().count());
    let max = len / 10;
    if len > FUZZY_CHARS || max == 0 {
        return false;
    }
    typo::distance(a, b, max) <= max
}

/// A heading as a writer gives it, "## December 2026" or "December
/// 2026": its level, 2 when not given, and its text.
fn heading_parts(section: &str) -> (usize, &str) {
    let t = section.trim();
    let level = t.chars().take_while(|c| *c == '#').count();
    if (1..=6).contains(&level) && t[level..].starts_with([' ', '\t']) {
        (level, t[level..].trim())
    } else {
        (2, t)
    }
}

/// The list items in a writer's text, each with the lines that go with
/// it. Text not written as a list item becomes one.
fn items(text: &str) -> Vec<Vec<String>> {
    let lines: Vec<&str> = text.trim_matches('\n').lines().collect();
    let code = code_lines(&lines);
    let mut out: Vec<Vec<String>> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if line.trim().is_empty() && out.last().is_none() {
            continue;
        }
        if out.is_empty() || starts_item(line, code[i]) {
            let first = if bullet(line).is_some() {
                line.to_string()
            } else {
                format!("- {}", line.trim())
            };
            out.push(vec![first]);
        } else if let Some(last) = out.last_mut() {
            last.push(line.to_string());
        }
    }
    for item in &mut out {
        while item.last().is_some_and(|l| l.trim().is_empty()) {
            item.pop();
        }
    }
    out.retain(|item| {
        item.first()
            .and_then(|l| bullet(l))
            .is_some_and(|t| !t.trim().is_empty())
    });
    out
}

struct Note {
    lines: Vec<String>,
    /// How its lines end.
    end: &'static str,
}

impl Note {
    fn new(body: &str) -> Self {
        Self {
            lines: body.lines().map(str::to_string).collect(),
            end: if body.contains("\r\n") { "\r\n" } else { "\n" },
        }
    }

    fn sections(&self, cx: &Context) -> Vec<Section> {
        let refs: Vec<&str> = self.lines.iter().map(String::as_str).collect();
        sections(&refs, cx)
    }

    fn body(&self) -> String {
        if self.lines.is_empty() {
            String::new()
        } else {
            self.lines.join(self.end) + self.end
        }
    }

    fn blank(&self, i: usize) -> bool {
        self.lines.get(i).is_none_or(|l| l.trim().is_empty())
    }

    /// The line after the last written line of a section's own text.
    fn content_end(&self, sec: &Section) -> usize {
        let mut end = sec.own_end;
        while end > sec.line + 1 && self.blank(end - 1) {
            end -= 1;
        }
        end
    }

    /// Puts `block` at line `at` of `sec`, with a blank line before it when
    /// it follows a paragraph and after it when a heading follows.
    fn insert(&mut self, at: usize, block: &[String], sec: &Section, gap_before: bool) {
        let mut block = block.to_vec();
        if gap_before && at > sec.line + 1 && !self.blank(at - 1) {
            block.insert(0, String::new());
        }
        let next_is_heading = self
            .lines
            .get(at)
            .is_some_and(|l| headings(&[l.as_str()]).len() == 1);
        if next_is_heading {
            block.push(String::new());
        }
        self.lines.splice(at..at, block);
    }

    /// The first section whose key is `key`, and whether there are more.
    fn find(&self, key: &SectionKey, cx: &Context) -> (Option<Section>, bool) {
        let mut found = self.sections(cx).into_iter().filter(|s| s.key == *key);
        let first = found.next();
        (first, found.next().is_some())
    }

    /// Adds `## <title>` where a period's sections keep their order, or at
    /// the end of the note.
    fn add_section(&mut self, level: usize, title: &str, key: &SectionKey, cx: &Context) {
        let heading = format!("{} {title}", "#".repeat(level));
        let order = |k: &SectionKey| match k {
            SectionKey::Month { year, month } => Some((*year, *month)),
            SectionKey::Year(year) => Some((*year, 13)),
            SectionKey::Text(_) => None,
        };
        let periods: Vec<((i32, u32), usize)> = self
            .sections(cx)
            .iter()
            .filter(|s| {
                s.level == level && std::mem::discriminant(&s.key) == std::mem::discriminant(key)
            })
            .filter_map(|s| order(&s.key).map(|o| (o, s.line)))
            .collect();
        let ours = order(key);
        let falling = periods.len() > 1 && periods[0].0 > periods[periods.len() - 1].0;
        let before = ours.and_then(|ours| {
            periods
                .iter()
                .find(|(o, _)| if falling { *o < ours } else { *o > ours })
                .map(|(_, line)| *line)
        });
        match before {
            Some(at) => {
                let mut block = vec![heading, String::new()];
                if at > 0 && !self.blank(at - 1) {
                    block.insert(0, String::new());
                }
                self.lines.splice(at..at, block);
            }
            None => {
                while self.lines.last().is_some_and(|l| l.trim().is_empty()) {
                    self.lines.pop();
                }
                if !self.lines.is_empty() {
                    self.lines.push(String::new());
                }
                self.lines.push(heading);
            }
        }
    }

    /// Where an entry keyed `key` goes in `sec`: before the first entry of
    /// a later day, else after the last entry, else after the text.
    fn position(&self, sec: &Section, key: &EntryKey) -> usize {
        if let EntryKey::Days(days) = key
            && let Some(first) = days.first()
            && let Some(later) = sec.entries.iter().find(|e| match &e.key {
                EntryKey::Days(d) => d.first().is_some_and(|d| d > first),
                EntryKey::Words(_) => false,
            })
        {
            return later.start;
        }
        sec.entries
            .last()
            .map_or_else(|| self.content_end(sec), |e| e.end)
    }
}

/// The entry of `sec` that already says what `key` and `text` say: one of
/// the same days, or one with nearly the same words.
fn covered<'a>(sec: &'a Section, key: &EntryKey, text: &str) -> Option<&'a Entry> {
    sec.entries.iter().find(|e| match (key, &e.key) {
        (EntryKey::Days(new), EntryKey::Days(old)) => !new.is_disjoint(old),
        (EntryKey::Words(new), _) => near(new, &e.words),
        (EntryKey::Days(_), EntryKey::Words(_)) => near(&words(text), &e.words),
    })
}

fn entry_key(item: &[String], sec: &Section, cx: &Context) -> EntryKey {
    let first = bullet(&item[0]).unwrap_or_default();
    match item_days(first, year_of(&sec.key), cx) {
        Some(days) => EntryKey::Days(days),
        None => EntryKey::Words(words(&item.join(" "))),
    }
}

/// `body` with each of `entries` in the section `section` names, unless
/// the section already has an entry for its days or one with nearly the
/// same words. A missing section is added. The note's own lines are kept
/// as they are.
pub fn upsert(body: &str, section: &str, entries: &[String], cx: &Context) -> Upserted {
    write(body, section, entries, cx, covered)
}

/// [`upsert`] that adds every entry, also beside one like it, and shows
/// each as written: "10. Mai" is no numbered list.
pub fn insert(body: &str, section: &str, entries: &[String], cx: &Context) -> Upserted {
    let entries: Vec<String> = entries.iter().map(|e| plain_item(e)).collect();
    write(body, section, &entries, cx, |_, _, _| None)
}

/// `text` as a list item, after "- " or "* " when it has either, with its
/// formatting escaped, and a start that Markdown would read as a mark, as the
/// editor's `escape` (`clients/app/src/editor/markdown_doc.ts`) writes it.
fn plain_item(text: &str) -> String {
    static MARK: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:(\d+)([.)](?:\s|$))|(>|(?:#{1,6}|[-+])(?:\s|$)))")
            .expect("a valid pattern")
    });
    let text = text.trim();
    let text = ["- ", "* "]
        .iter()
        .find_map(|mark| text.strip_prefix(mark))
        .unwrap_or(text)
        .trim_start();
    format!("- {}", MARK.replace(&escaped(text), r"$1\$2$3"))
}

fn write(
    body: &str,
    section: &str,
    entries: &[String],
    cx: &Context,
    has: impl for<'a> Fn(&'a Section, &EntryKey, &str) -> Option<&'a Entry>,
) -> Upserted {
    let mut note = Note::new(body);
    let (level, title) = heading_parts(section);
    let key = section_key(title, cx);
    let (found, repeated_section) = note.find(&key, cx);
    if found.is_none() {
        note.add_section(level, title, &key, cx);
    }
    let mut results = Vec::new();
    for item in entries.iter().flat_map(|e| items(e)) {
        let (Some(sec), _) = note.find(&key, cx) else {
            break;
        };
        let entry = item[0].clone();
        let ekey = entry_key(&item, &sec, cx);
        if let Some(old) = has(&sec, &ekey, &item.join(" ")) {
            results.push(EntryResult {
                entry,
                outcome: Outcome::Kept {
                    existing: note.lines[old.start].clone(),
                },
            });
            continue;
        }
        let at = note.position(&sec, &ekey);
        note.insert(at, &item, &sec, sec.entries.is_empty());
        results.push(EntryResult {
            entry,
            outcome: Outcome::Added,
        });
    }
    Upserted {
        body: note.body(),
        results,
        repeated_section,
    }
}

/// `notes_append`: `text` at the end of `body`, except that a part of it
/// under a heading the note already has goes into that section, as
/// `upsert` adds entries. Paragraphs the section already holds are left
/// out.
pub fn append(body: &str, text: &str, cx: &Context) -> Upserted {
    let lines: Vec<&str> = text.trim_matches('\n').lines().collect();
    let heads = headings(&lines);
    let mut out = Upserted {
        body: body.to_string(),
        results: Vec::new(),
        repeated_section: false,
    };
    let Some(&(first, _, _)) = heads.first() else {
        out.body = appended(body, text);
        return out;
    };
    let lead = lines[..first].join("\n");
    if !lead.trim().is_empty() {
        out.body = appended(&out.body, &lead);
    }
    for (k, &(line, level, title)) in heads.iter().enumerate() {
        let end = heads.get(k + 1).map_or(lines.len(), |(i, _, _)| *i);
        let under = &lines[line + 1..end];
        let key = section_key(title, cx);
        let note = Note::new(&out.body);
        let (found, repeated) = note.find(&key, cx);
        let Some(sec) = found else {
            out.body = appended(&out.body, &lines[line..end].join("\n"));
            continue;
        };
        out.repeated_section |= repeated;
        let code = code_lines(under);
        let mut list = Vec::new();
        let mut loose: Vec<String> = Vec::new();
        let mut in_item = false;
        for (i, l) in under.iter().enumerate() {
            if starts_item(l, code[i]) {
                in_item = true;
                list.push(l.to_string());
            } else if l.trim().is_empty() {
                in_item = in_item && under.get(i + 1).is_some_and(|n| n.starts_with([' ', '\t']));
                if in_item {
                    list.push(String::new());
                } else {
                    loose.push(String::new());
                }
            } else if in_item {
                list.push(l.to_string());
            } else {
                loose.push(l.to_string());
            }
        }
        let heading = format!("{} {}", "#".repeat(level), sec.heading);
        let done = upsert(&out.body, &heading, &[list.join("\n")], cx);
        out.body = done.body;
        out.results.extend(done.results);
        for paragraph in loose
            .split(|l| l.trim().is_empty())
            .filter(|p| !p.is_empty())
        {
            let mut note = Note::new(&out.body);
            let (Some(sec), _) = note.find(&key, cx) else {
                break;
            };
            let said = words(&paragraph.join(" "));
            let known = sec
                .paragraphs
                .iter()
                .map(|(_, _, w)| w)
                .chain(sec.entries.iter().map(|e| &e.words))
                .any(|w| near(&said, w));
            if !known {
                let at = note.content_end(&sec);
                let above: Vec<&str> = note.lines[..at].iter().map(String::as_str).collect();
                let block = match table::rows_after(&above, &paragraph.join("\n")) {
                    Some(rows) => rows.lines().map(str::to_string).collect(),
                    None if at > sec.line + 1 => [&[String::new()], paragraph].concat(),
                    None => paragraph.to_vec(),
                };
                note.insert(at, &block, &sec, false);
                out.body = note.body();
            }
        }
    }
    out
}

/// "December" in a year's own note, else "December 2026".
fn period_title(key: &SectionKey, cx: &Context) -> Option<String> {
    let SectionKey::Month { year, month } = key else {
        return None;
    };
    let name = MONTHS[*month as usize - 1];
    let name = name[..1].to_uppercase() + &name[1..];
    Some(if title_year(cx.title) == Some(*year) {
        name
    } else {
        format!("{name} {year}")
    })
}

/// `body` with each section that repeats an earlier one's heading, as
/// `section_key` reads it, merged into the earlier one: entries and
/// paragraphs it lacks move there, repeats go. Lines keep their words; a
/// merged month's heading loses "so far". The journal is left to the
/// capture chat.
pub fn tidy(body: &str, cx: &Context) -> Tidied {
    let mut note = Note::new(body);
    let mut merged = 0;
    let mut kept_both: Vec<String> = Vec::new();
    let mut left_headings: Vec<String> = Vec::new();
    let mut left: Vec<usize> = Vec::new();
    let mut renamed: Vec<usize> = Vec::new();
    // Each turn merges or sets aside one repeat, so a note with more
    // headings than this is left part done rather than run on.
    for _ in 0..1000 {
        let secs = note.sections(cx);
        let pair = (0..secs.len()).find_map(|i| {
            let journal = secs[i].key == SectionKey::Text("journal".into());
            (!journal)
                .then(|| {
                    (i + 1..secs.len()).find(|&j| {
                        secs[j].key == secs[i].key
                            && secs[j].level == secs[i].level
                            && !left.contains(&secs[j].line)
                    })
                })
                .flatten()
                .map(|j| (i, j))
        });
        let Some((i, j)) = pair else {
            break;
        };
        let (keep, gone) = (secs[i].clone(), secs[j].clone());
        if gone.end != gone.own_end {
            left.push(gone.line);
            if !left_headings.contains(&gone.heading) {
                left_headings.push(gone.heading.clone());
            }
            continue;
        }
        let taken: Vec<String> = note.lines[gone.line + 1..gone.own_end].to_vec();
        let mut cut = gone.line..gone.own_end;
        if cut.start > 0 && note.blank(cut.start - 1) && note.blank(cut.end) {
            cut.start -= 1;
        }
        note.lines.drain(cut);
        merged += 1;
        let taken_refs: Vec<&str> = taken.iter().map(String::as_str).collect();
        let code = code_lines(&taken_refs);
        let (entries, paragraphs) = blocks(&taken_refs, &code, 0, taken.len(), &gone.key, cx);
        for entry in entries {
            let item: Vec<String> = taken[entry.start..entry.end].to_vec();
            let sec = note
                .sections(cx)
                .into_iter()
                .find(|s| s.line == keep.line)
                .expect("kept");
            let same = sec.entries.iter().find(|e| match (&entry.key, &e.key) {
                (EntryKey::Days(a), EntryKey::Days(b)) => !a.is_disjoint(b),
                _ => false,
            });
            if sec.entries.iter().any(|e| near(&entry.words, &e.words)) {
                continue;
            }
            match same {
                Some(other) => {
                    note.insert(other.end, &item, &sec, false);
                    kept_both.push(item[0].clone());
                }
                None => {
                    let at = note.position(&sec, &entry.key);
                    note.insert(at, &item, &sec, sec.entries.is_empty());
                }
            }
        }
        for (start, end, said) in paragraphs {
            let sec = note
                .sections(cx)
                .into_iter()
                .find(|s| s.line == keep.line)
                .expect("kept");
            let known = sec
                .paragraphs
                .iter()
                .map(|(_, _, w)| w)
                .chain(sec.entries.iter().map(|e| &e.words))
                .any(|w| near(&said, w));
            if !known {
                let at = note.content_end(&sec);
                let mut block = taken[start..end].to_vec();
                if at > sec.line + 1 {
                    block.insert(0, String::new());
                }
                note.insert(at, &block, &sec, false);
            }
        }
        if !renamed.contains(&keep.line)
            && heading_words(&keep.heading).1
            && let Some(title) = period_title(&keep.key, cx)
        {
            note.lines[keep.line] = format!("{} {title}", "#".repeat(keep.level));
            renamed.push(keep.line);
        }
    }
    Tidied {
        body: if merged == 0 {
            body.to_string()
        } else {
            note.body()
        },
        merged,
        kept_both,
        left: left_headings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cx(title: &str) -> Context<'_> {
        Context {
            today: NaiveDate::from_ymd_opt(2026, 12, 17).unwrap(),
            month_first: Some(false),
            title,
        }
    }

    fn day_set(days: &[(i32, u32, u32)]) -> Option<BTreeSet<NaiveDate>> {
        Some(
            days.iter()
                .map(|&(y, m, d)| NaiveDate::from_ymd_opt(y, m, d).unwrap())
                .collect(),
        )
    }

    #[test]
    fn headings_that_name_one_month_have_one_key() {
        let december = SectionKey::Month {
            year: 2026,
            month: 12,
        };
        for heading in [
            "December so far",
            "December (so far)",
            "december, so far:",
            "Dec so far",
            "Decmber",
            "December 2026",
            "2026 December",
            "**December** to date",
        ] {
            assert_eq!(section_key(heading, &cx("Life")), december, "{heading}");
        }
        assert_eq!(
            section_key("March", &cx("Life")),
            SectionKey::Month {
                year: 2026,
                month: 3
            }
        );
        assert_eq!(
            section_key("December", &cx("2025")),
            SectionKey::Month {
                year: 2025,
                month: 12
            }
        );
        assert_eq!(section_key("2026", &cx("")), SectionKey::Year(2026));
        assert_eq!(
            section_key("Things I avoid:", &cx("")),
            SectionKey::Text("things i avoid".into())
        );
        assert_eq!(
            section_key("May the fourth", &cx("")),
            SectionKey::Text("may the fourth".into())
        );
    }

    #[test]
    fn an_entry_starts_with_its_days_however_they_are_written() {
        let ten = day_set(&[(2026, 12, 10)]);
        let c = cx("Life");
        for text in [
            "[[2026-12-10|10 December]]: Ripe",
            "[[2026-12-10]] Ripe",
            "[10 December](Daily/2026-12-10.md): Ripe",
            "10 December: Ripe",
            "10 Dec - Ripe",
            "Dec 10, 2026: Ripe",
            "10th of December Ripe",
            "Wed 10th Dec: Ripe",
            "10 Decmber: Ripe",
            "10/12: Ripe",
            "2026-12-10 Ripe",
        ] {
            assert_eq!(days(text, Some(2026), &c), ten, "{text}");
        }
        assert_eq!(
            days("12 and 13 December: Blue Mountains", Some(2026), &c),
            day_set(&[(2026, 12, 12), (2026, 12, 13)])
        );
        assert_eq!(
            days("12\u{2013}14 Dec: away", Some(2026), &c),
            day_set(&[(2026, 12, 12), (2026, 12, 13), (2026, 12, 14)])
        );
        assert_eq!(
            days("31 Dec - 2 Jan: Kiama", Some(2026), &c),
            day_set(&[(2026, 12, 31), (2027, 1, 1), (2027, 1, 2)])
        );
        assert_eq!(
            days(
                "[[2026-12-12|12]] and [[2026-12-13|13 December]]: away",
                None,
                &c
            ),
            day_set(&[(2026, 12, 12), (2026, 12, 13)])
        );
        assert_eq!(days("10 December - 2 friends came", Some(2026), &c), ten);
        for text in ["12 eggs", "Started reading Piranesi", "had dinner 10 Dec"] {
            assert_eq!(days(text, Some(2026), &c), None, "{text}");
        }
        let us = Context {
            month_first: Some(true),
            ..cx("Life")
        };
        assert_eq!(days("12/10: Ripe", Some(2026), &us), ten);
        let unknown = Context {
            month_first: None,
            ..cx("Life")
        };
        assert_eq!(days("10/12: Ripe", Some(2026), &unknown), None);
        assert_eq!(
            days("13/12: x", Some(2026), &unknown),
            day_set(&[(2026, 12, 13)])
        );
    }

    #[test]
    fn a_line_names_its_days_anywhere_but_in_links() {
        let c = cx("Life");
        for (text, left) in [
            ("[[2026-12-10|10 December]]: dinner", "dinner"),
            ("**10 Dec** - dinner", "dinner"),
            ("Dinner on the 10th of December.", "Dinner"),
            ("Dinner (10 Dec) at Ripe", "Dinner at Ripe"),
            ("Dinner, 10 December, at Ripe", "Dinner at Ripe"),
            ("10 December - 2 friends came", "2 friends came"),
        ] {
            let ten = day_set(&[(2026, 12, 10)]).unwrap();
            assert_eq!(named_days(text, None, &c), (ten, left.into()), "{text}");
        }
        assert_eq!(
            named_days("10 Dec: planned the 14 Dec dinner", None, &c).0,
            day_set(&[(2026, 12, 10), (2026, 12, 14)]).unwrap()
        );
        for text in [
            "Dinner with 12 friends",
            "[Ana](aquamarine:people/dec8 10 December)",
            "Read [[Trip 10 December]]",
            "https://example.com/2026/12/10",
        ] {
            assert_eq!(
                named_days(text, None, &c),
                (BTreeSet::new(), text.into()),
                "{text}"
            );
        }
    }

    #[test]
    fn a_line_takes_the_year_of_the_headings_above_it() {
        let lines = [
            "18 Dec",
            "# 2024",
            "## December",
            "18 Dec",
            "# Food",
            "18 Dec",
        ];
        let c = cx("Life");
        let read = sections(&lines, &c);
        let years: Vec<_> = [0, 3, 5].map(|i| line_year(&read, i)).into();
        assert_eq!(years, [None, Some(2024), None]);
    }

    #[test]
    fn an_inserted_line_shows_as_written() {
        for (entry, line, shown) in [
            ("10. Mai", r"- 10\. Mai", "10. Mai"),
            ("- 10. Mai", r"- 10\. Mai", "10. Mai"),
            ("1) Fest", r"- 1\) Fest", "1) Fest"),
            ("+ 5 euros", r"- \+ 5 euros", "+ 5 euros"),
            ("# 3 wins", r"- \# 3 wins", "# 3 wins"),
            ("> 5 people", r"- \> 5 people", "&gt; 5 people"),
            (">5 people", r"- \>5 people", "&gt;5 people"),
            ("```rust", r"- \`\`\`rust", "```rust"),
            ("~~~ later", r"- \~\~\~ later", "~~~ later"),
            ("[ ] Hall B", r"- \[ \] Hall B", "[ ] Hall B"),
            ("- [x] Hall B", r"- \[x\] Hall B", "[x] Hall B"),
            (
                "**Hall B** it is",
                r"- \*\*Hall B\*\* it is",
                "**Hall B** it is",
            ),
            (
                "_Hall B_ or `x`",
                r"- \_Hall B\_ or \`x\`",
                "_Hall B_ or `x`",
            ),
            ("[[Hall B]]", r"- \[\[Hall B\]\]", "[[Hall B]]"),
            (
                "==Hall B== 2*3*4",
                r"- =\=Hall B=\= 2\*3\*4",
                "==Hall B== 2*3*4",
            ),
            (r"C:\plans <b>", r"- C:\\plans \<b>", r"C:\plans &lt;b&gt;"),
            ("hall_b is free", "- hall_b is free", "hall_b is free"),
            ("* Hall B", "- Hall B", "Hall B"),
            ("10.5 euros each", "- 10.5 euros each", "10.5 euros each"),
            ("#hall is free", "- #hall is free", "#hall is free"),
            ("-5 degrees", "- -5 degrees", "-5 degrees"),
        ] {
            let done = insert(
                "## Decisions\n- Hi\n",
                "Decisions",
                &[entry.into()],
                &cx(""),
            );
            assert_eq!(
                done.body,
                format!("## Decisions\n- Hi\n{line}\n"),
                "{entry}"
            );
            let html = crate::markdown::render_html(&done.body, &Default::default());
            assert!(
                html.contains(&format!("<li>{shown}</li>")),
                "{entry}: {html}"
            );
        }
    }

    #[test]
    fn a_line_with_a_dot_after_its_day_goes_before_a_later_day() {
        for (entry, line) in [
            ("10 May: Fair", "- 10 May: Fair"),
            ("10. May: Fair", r"- 10\. May: Fair"),
        ] {
            let done = insert(
                "## Decisions\n- 12\\. May: Party\n- Hi\n",
                "Decisions",
                &[entry.into()],
                &cx("2026"),
            );
            let wanted = format!("## Decisions\n{line}\n- 12\\. May: Party\n- Hi\n");
            assert_eq!(done.body, wanted, "{entry}");
        }
    }

    #[test]
    fn a_note_keeps_how_its_lines_end() {
        let body = "## Decisions\n\n- Hall B\n\n## Notes\n\nHi\n";
        let wanted = "## Decisions\n\n- Hall B\n- Doors at nine\n\n## Notes\n\nHi\n";
        for end in ["\n", "\r\n"] {
            let [body, wanted] = [body, wanted].map(|text| text.replace('\n', end));
            let done = insert(&body, "Decisions", &["Doors at nine".into()], &cx(""));
            assert_eq!(done.body, wanted);
        }
    }
}
