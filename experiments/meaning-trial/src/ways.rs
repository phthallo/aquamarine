//! The ways to order the records for a question.
use std::collections::{BTreeSet, HashMap};

use aquamarine_core::note_search::{Query, Scan, telling};

use crate::data::Record;

/// How many records of an order the simple rule sorts again.
pub const SORTED: usize = 50;
/// The constant of reciprocal rank fusion.
const K: f64 = 60.0;

/// What the server's word search has of a record: only the name of a person,
/// whose other fields it doesn't read.
pub fn word_text(record: &Record) -> &str {
    if record.family == "person" {
        ""
    } else {
        &record.body
    }
}

/// Our word search as it is, over every family in one scan as Ask does it.
/// Also answers the share of the question's words that no record has.
pub fn words(records: &[Record], ask: &str) -> (Vec<usize>, f64) {
    let query = Query::new(ask, None);
    let all = query.absent_in("").len();
    let mut scan = Scan::new(&query);
    for (n, record) in records.iter().enumerate() {
        scan.add(n, &record.title, word_text(record), record.family == "note");
    }
    let absent = scan.absent().len();
    let share = if all == 0 {
        0.0
    } else {
        absent as f64 / all as f64
    };
    (scan.ranked().0, share)
}

/// A section over this many characters is cut where a paragraph ends.
const SECTION: usize = 1_200;

/// The passages of a record: its paragraphs, or its headings' sections, each
/// under the title so that it says what it is about.
pub fn passages(record: &Record, by_section: bool) -> Vec<String> {
    let mut heading = String::new();
    let mut section = 0;
    let mut paragraphs: Vec<(usize, String, String)> = Vec::new();
    let mut open = false;
    for line in record.body.lines() {
        if let Some(title) = line.strip_prefix('#') {
            heading = title.trim_start_matches('#').trim().to_string();
            section += 1;
            open = false;
        } else if line.trim().is_empty() {
            open = false;
        } else if open {
            let (_, _, text) = paragraphs.last_mut().unwrap();
            text.push('\n');
            text.push_str(line);
        } else {
            paragraphs.push((section, heading.clone(), line.to_string()));
            open = true;
        }
    }
    let mut parts: Vec<(usize, String, String)> = Vec::new();
    for (section, heading, paragraph) in paragraphs {
        match parts.last_mut() {
            Some((same, _, text))
                if by_section
                    && *same == section
                    && text.chars().count() + paragraph.chars().count() < SECTION =>
            {
                text.push('\n');
                text.push_str(&paragraph);
            }
            _ => parts.push((section, heading, paragraph)),
        }
    }
    let mut title = record.title.clone();
    if record.family == "event" {
        title = format!("{title}, {}", record.at.replace('T', " "));
    }
    if parts.is_empty() {
        return vec![title];
    }
    let shown = |(_, heading, text): (usize, String, String)| match heading.is_empty() {
        true => format!("{title}\n{text}"),
        false => format!("{title}, {heading}\n{text}"),
    };
    parts.into_iter().map(shown).collect()
}

/// Records by their best passage: `scores` has one for each passage, `of` the
/// record each belongs to.
pub fn by_best(scores: &[f32], of: &[usize]) -> Vec<(usize, f32)> {
    let mut best: HashMap<usize, f32> = HashMap::new();
    for (score, record) in scores.iter().zip(of) {
        let entry = best.entry(*record).or_insert(f32::MIN);
        *entry = entry.max(*score);
    }
    let mut order: Vec<(usize, f32)> = best.into_iter().collect();
    order.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    order
}

/// Reciprocal rank fusion of several orders.
pub fn joined(orders: &[&[usize]]) -> Vec<usize> {
    let mut points: HashMap<usize, f64> = HashMap::new();
    for order in orders {
        for (rank, record) in order.iter().enumerate() {
            *points.entry(*record).or_default() += 1.0 / (K + rank as f64 + 1.0);
        }
    }
    let mut order: Vec<(usize, f64)> = points.into_iter().collect();
    order.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
    order.into_iter().map(|(record, _)| record).collect()
}

/// The words of `text` with a digit in them, without what separates
/// thousands.
pub fn numbers(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric() && !"-,.".contains(c))
        .map(|word| {
            word.trim_matches(['-', ',', '.'])
                .replace([',', '.'], "")
                .to_lowercase()
        })
        .filter(|word| word.contains(|c: char| c.is_ascii_digit()))
        .collect()
}

/// The simple rule, set before any result was seen. The first 50 are sorted
/// by: up to 1 for the place they had, up to 1 for the share of the
/// question's telling words they have, 1 when they have all its numbers and
/// codes. Then a newer note goes ahead of an older one with mostly the same
/// words. It reads the same text as word search.
pub fn sorted_again(records: &[Record], ask: &str, order: &[usize]) -> Vec<usize> {
    let asked = telling(ask);
    let codes = numbers(ask);
    let mut first: Vec<(f64, usize, BTreeSet<String>)> = order
        .iter()
        .take(SORTED)
        .enumerate()
        .map(|(rank, n)| {
            let text = format!("{}\n{}", records[*n].title, word_text(&records[*n]));
            let has = telling(&text);
            let share = asked.intersection(&has).count() as f64 / asked.len().max(1) as f64;
            let exact = !codes.is_empty() && codes.is_subset(&numbers(&text));
            let place = K / (K + rank as f64);
            (place + share + f64::from(u8::from(exact)), *n, has)
        })
        .collect();
    first.sort_by(|a, b| b.0.total_cmp(&a.0));
    for at in 1..first.len() {
        let same = |older: &(f64, usize, BTreeSet<String>)| {
            let (a, b) = (&older.2, &first[at].2);
            let both = a.intersection(b).count() as f64;
            let least = a.len().min(b.len());
            least > 3 && both / least as f64 >= 0.6 && records[older.1].at < records[first[at].1].at
        };
        if let Some(to) = first[..at].iter().position(same) {
            first[to..=at].rotate_right(1);
        }
    }
    let mut out: Vec<usize> = first.into_iter().map(|(_, n, _)| n).collect();
    out.extend(order.iter().skip(SORTED));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(title: &str, body: &str, at: &str) -> Record {
        Record {
            key: title.into(),
            family: "note".into(),
            title: title.into(),
            body: body.into(),
            at: at.into(),
        }
    }

    #[test]
    fn a_record_high_in_both_orders_comes_first() {
        assert_eq!(joined(&[&[3, 1, 2], &[1, 4]])[0], 1);
        assert_eq!(joined(&[&[], &[4, 5]]), [4, 5]);
    }

    #[test]
    fn a_record_counts_by_its_best_passage() {
        let order = by_best(&[0.2, 0.9, 0.5], &[0, 0, 1]);
        assert_eq!(order, [(0, 0.9), (1, 0.5)]);
    }

    #[test]
    fn passages_are_paragraphs_or_sections_under_their_title() {
        let note = record("Van", "## Oil\nOld.\n\nNew.\n\n## Tyres\nWinter.", "");
        assert_eq!(
            passages(&note, false),
            ["Van, Oil\nOld.", "Van, Oil\nNew.", "Van, Tyres\nWinter."]
        );
        assert_eq!(
            passages(&note, true),
            ["Van, Oil\nOld.\nNew.", "Van, Tyres\nWinter."]
        );
        assert_eq!(passages(&record("Van", "", ""), true), ["Van"]);
    }

    #[test]
    fn a_long_section_is_cut_where_a_paragraph_ends() {
        let (one, two) = ("a".repeat(700), "b".repeat(600));
        let note = record("Van", &format!("## Oil\n{one}\n\n{two}\n\nEnd."), "");
        assert_eq!(
            passages(&note, true),
            [format!("Van, Oil\n{one}"), format!("Van, Oil\n{two}\nEnd.")]
        );
    }

    #[test]
    fn the_rule_puts_exact_numbers_and_newer_copies_first() {
        let records = [
            record(
                "Door",
                "The code for the office door upstairs is 1234.",
                "2026-01-01",
            ),
            record(
                "Door",
                "The code for the office door upstairs is 9876.",
                "2026-02-01",
            ),
        ];
        assert_eq!(sorted_again(&records, "office door code", &[0, 1]), [1, 0]);
        assert_eq!(
            numbers("ISO 3,200 and CI-20."),
            ["3200", "ci-20"].map(String::from).into()
        );
    }
}
