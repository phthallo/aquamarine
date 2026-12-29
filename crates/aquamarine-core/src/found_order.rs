//! The order of what a search found, whatever found it: the records that
//! have just what was asked for come first. It reads no database.
use crate::dates::{DateOrder, day_patterns, quoted};
use crate::note_search::{unspaced, words};

/// How many exact records go ahead of the others. Any more keep their place,
/// so that a word which many records have doesn't push out the rest.
const EXACT_FIRST: usize = 3;

/// `found`, best first, with the first [`EXACT_FIRST`] of the `exact` ones
/// ahead of the others.
pub fn exact_first<T>(found: Vec<T>, exact: impl Fn(&T) -> bool) -> Vec<T> {
    let mut left = EXACT_FIRST;
    let (mut first, rest): (Vec<T>, Vec<T>) = found.into_iter().partition(|record| {
        let ahead = left > 0 && exact(record);
        left -= usize::from(ahead);
        ahead
    });
    first.extend(rest);
    first
}

/// The codes, numbers and quoted words of a query, each as its words in one.
#[derive(Debug, Default)]
pub(crate) struct Codes {
    all: Vec<String>,
    /// Whether a record that has them all needs no other word of the query.
    /// Many records have the 3 of "3 ideas for dinner".
    telling: bool,
}

impl Codes {
    /// Those of `query`, which is folded. `day` is the day it names.
    pub(crate) fn of(query: &str, day: &str, order: Option<DateOrder>) -> Self {
        let mut out = Self::default();
        let mut plain = String::new();
        let mut from = 0;
        for range in quoted(query) {
            plain.push_str(&query[from..range.start]);
            plain.push(' ');
            from = range.end;
            out.add(&query[range], true);
        }
        plain.push_str(&query[from..]);
        let days: Vec<&str> = day.split_whitespace().collect();
        let mut parts: Vec<String> = Vec::new();
        // A phone number is often written in groups.
        let mut grouped = false;
        for part in plain.split(|c: char| c.is_whitespace() || unspaced(c)) {
            let part = part.trim_matches(|c: char| !c.is_alphanumeric());
            if part.is_empty() || days.contains(&part) {
                grouped = false;
                continue;
            }
            let digits = part.bytes().all(|b| b.is_ascii_digit());
            match parts.last_mut().filter(|_| digits && grouped) {
                Some(last) => last.push_str(part),
                None => parts.push(part.into()),
            }
            grouped = digits;
        }
        for part in parts {
            let digits = part.bytes().filter(u8::is_ascii_digit).count();
            // "14.12.2026"
            let date = part.replace('.', "/");
            let dated = date.matches('/').count() == 2 && !day_patterns(&date, order).is_empty();
            if digits == 0
                || dated
                || !day_patterns(&part, order).is_empty()
                || part.split(['-', '–', '/']).all(time_or_year)
            {
                continue;
            }
            let lettered = part
                .trim_start_matches(|c: char| !c.is_alphabetic())
                .contains(|c: char| c.is_ascii_digit());
            out.add(&part, lettered || digits >= 4);
        }
        out
    }

    /// Adds the words of `text` as one.
    pub(crate) fn add(&mut self, text: &str, telling: bool) {
        let mut code = String::new();
        words(text, |_, word| code.push_str(word));
        if !code.is_empty() {
            self.all.push(code);
            self.telling |= telling;
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.all.is_empty()
    }

    pub(crate) fn telling(&self) -> bool {
        self.telling
    }

    /// Whether one of `texts`, each the words of a text, has each code,
    /// however it is spaced there: "COMP 2511" for "COMP2511".
    pub(crate) fn all_in(&self, texts: &[Vec<String>]) -> bool {
        self.all
            .iter()
            .all(|code| texts.iter().any(|words| holds(words, code)))
    }
}

/// Whether neighbours among `words` make up `code`.
fn holds(words: &[String], code: &str) -> bool {
    (0..words.len()).any(|from| {
        let mut rest = code;
        for word in &words[from..] {
            match rest.strip_prefix(word.as_str()) {
                Some("") => return true,
                Some(more) => rest = more,
                None => return false,
            }
        }
        false
    })
}

/// Whether `part` is a time ("9:30", "18.30", "14h30", "5pm"), a year or a
/// word without a digit.
fn time_or_year(part: &str) -> bool {
    let bare = ["am", "pm", "h"].iter().find_map(|end| {
        part.strip_suffix(end)
            .filter(|rest| rest.ends_with(|c: char| c.is_ascii_digit()))
    });
    let number = |text: &str, below: u32| {
        (1..=2).contains(&text.len()) && text.parse::<u32>().is_ok_and(|n| n < below)
    };
    let time = bare.unwrap_or(part);
    if let Some((hour, minute)) = time.split_once([':', '.', 'h']) {
        return number(hour, 25) && minute.len() == 2 && number(minute, 60);
    }
    let year = part.len() == 4 && part.parse().is_ok_and(|n: u32| (1900..2100).contains(&n));
    year || bare.is_some_and(|hour| number(hour, 25))
        || !part.contains(|c: char| c.is_ascii_digit())
}
