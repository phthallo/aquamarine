//! What a question has that can be looked up exactly: codes, numbers, quoted
//! words, days, and whether a record has every word of it.
use std::collections::BTreeSet;

use aquamarine_core::dates::{DayPattern, daily_title_matches, day_patterns};
use aquamarine_core::note_search::Query;

use crate::data::Record;
use crate::ways::{numbers, word_text};

/// The most records the exact rule puts first.
pub const EXACT: usize = 3;
/// The most words a day is written with: "the 15th of December 2026".
const DAY_WORDS: usize = 4;

struct Day {
    patterns: Vec<DayPattern>,
    /// Its words in the order of the alphabet: "4 December" is "December 4".
    words: Vec<String>,
}

pub struct Asked {
    days: Vec<Day>,
    /// The question without its days.
    rest: Query,
    /// How many words `rest` searches for.
    words: usize,
    codes: BTreeSet<String>,
    quoted: Vec<String>,
}

/// The words of `text`, "15th" as "15" and without "of".
fn tokens(text: &str) -> Vec<String> {
    let words = text.split(|c: char| !c.is_alphanumeric());
    words
        .filter(|word| !word.is_empty() && *word != "of")
        .map(|word| {
            let word = word.to_lowercase();
            let digits = word.trim_end_matches(char::is_alphabetic);
            let ending = &word[digits.len()..];
            if !digits.is_empty() && ["st", "nd", "rd", "th"].contains(&ending) {
                return digits.to_string();
            }
            word
        })
        .collect()
}

/// Whether the words of a day stand next to each other in `text`.
fn names(text: &[String], day: &[String]) -> bool {
    text.windows(day.len()).any(|words| {
        let mut words = words.to_vec();
        words.sort();
        words == day
    })
}

fn quoted(ask: &str) -> Vec<String> {
    let parts = ask.split(['"', '“', '”']);
    let inside = parts
        .skip(1)
        .step_by(2)
        .map(|part| part.trim().to_lowercase());
    inside.filter(|part| !part.is_empty()).collect()
}

impl Asked {
    pub fn new(ask: &str) -> Self {
        let words: Vec<&str> = ask.split_whitespace().collect();
        let (mut days, mut rest) = (Vec::new(), Vec::new());
        let mut at = 0;
        while at < words.len() {
            let day = (1..=DAY_WORDS.min(words.len() - at)).rev().find_map(|n| {
                let text = words[at..at + n].join(" ");
                let text = text.trim_matches(|c: char| !c.is_alphanumeric());
                // "of" counts as nothing there, so it must not start or end it.
                let edge = [words[at], words[at + n - 1]].contains(&"of");
                let patterns = day_patterns(text, None);
                (!edge && !patterns.is_empty()).then(|| (n, text.to_string(), patterns))
            });
            if let Some((n, text, patterns)) = day {
                let mut words = tokens(&text);
                words.sort();
                days.push(Day { patterns, words });
                at += n;
            } else {
                rest.push(words[at]);
                at += 1;
            }
        }
        let rest = rest.join(" ");
        let query = Query::new(&rest, None);
        Self {
            days,
            words: query.absent_in("").len(),
            codes: numbers(&rest),
            quoted: quoted(ask),
            rest: query,
        }
    }

    /// The share of the question's words that the record has, a day counting
    /// as one word. It reads the text that word search reads. 1 is all of them.
    pub fn share(&self, record: &Record) -> f64 {
        let all = self.words + self.days.len();
        if all == 0 {
            return 0.0;
        }
        let text = format!("{}\n{}", record.title, word_text(record));
        let mut has = self.words.saturating_sub(self.rest.absent_in(&text).len());
        if !self.days.is_empty() {
            let words = tokens(&text);
            let on = |day: &&Day| {
                daily_title_matches(&record.title, &day.patterns) || names(&words, &day.words)
            };
            has += self.days.iter().filter(on).count();
        }
        has as f64 / all as f64
    }

    /// At most three records that have every code, number and quoted word of
    /// the question or, when it has none of those, all its words. `by_words`
    /// says which go first. Codes are looked up in every field, also those of
    /// a person.
    pub fn records(&self, records: &[Record], by_words: &[usize]) -> Vec<usize> {
        let sought = !self.codes.is_empty() || !self.quoted.is_empty();
        let exact = |n: &usize| {
            let record = &records[*n];
            if !sought {
                return self.share(record) >= 1.0;
            }
            let text = format!("{}\n{}", record.title, record.body);
            let lower = text.to_lowercase();
            self.quoted
                .iter()
                .all(|words| lower.contains(words.as_str()))
                && self.codes.is_subset(&numbers(&text))
        };
        let others = (0..records.len()).filter(|n| sought && !by_words.contains(n));
        let all = by_words.iter().copied().chain(others);
        all.filter(exact).take(EXACT).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(title: &str, body: &str) -> Record {
        Record {
            key: title.into(),
            family: "note".into(),
            title: title.into(),
            body: body.into(),
            at: String::new(),
        }
    }

    #[test]
    fn a_day_is_no_code_and_a_code_is_no_day() {
        for ask in [
            "What did I do on 3 November?",
            "2026-12-20",
            "the 15th of December?",
        ] {
            let asked = Asked::new(ask);
            assert_eq!((asked.days.len(), asked.codes.len()), (1, 0), "{ask}");
        }
        for ask in ["invoice 2026-114", "25-88-4417", "TP1337", "ISO 3200"] {
            let asked = Asked::new(ask);
            assert_eq!((asked.days.len(), asked.codes.len()), (0, 1), "{ask}");
        }
    }

    #[test]
    fn exact_records_have_the_code_or_every_word() {
        let records = [
            note("Oil", "The van needs oil."),
            note("Locker", "Number 31 has a broken lock."),
            note("Van", "Oil changed at 31."),
            note("2026-11-17", "Snow."),
        ];
        let exact = |ask: &str, by_words: &[usize]| Asked::new(ask).records(&records, by_words);
        assert_eq!(exact("locker 31", &[1]), [1, 2]);
        assert_eq!(exact("van oil", &[2, 0]), [2, 0]);
        assert_eq!(exact("van snow", &[0, 2, 3]), [0; 0]);
        assert_eq!(exact("17 November 2026", &[3]), [3]);
        let party = [
            note("Party", "On 1 December, room 4."),
            note("Tree", "Up on 4 December."),
        ];
        let asked = Asked::new("tree December 4th");
        assert_eq!([0, 1].map(|n| asked.share(&party[n])), [0.0, 1.0]);
        assert_eq!(exact("where is \"broken lock\"", &[]), [1]);
    }
}
