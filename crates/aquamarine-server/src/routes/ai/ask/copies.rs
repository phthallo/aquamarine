//! Records that say again what a better one among the sources says.
use std::collections::{BTreeSet, HashSet};

use uuid::Uuid;

use super::Source;
use crate::params;
use crate::routes::web_read::marked_untrusted;

/// Words that a copy's title has besides the first one's.
const COPY: &[&str] = &["conflict", "copy", "duplicate", "of", "old"];
/// Words that say no, in lower case. One in the lines that a newer version
/// adds may take back what the older one says.
const NO: &[&str] = &[
    "aucun", "geen", "jamais", "kein", "keine", "neither", "never", "nicht", "nie", "niet", "no",
    "non", "none", "nor", "not", "nunca", "não", "pas", "sin", "without", "без", "не", "нет",
];

/// Those of `sources`, best first, whose text is the same as that of one
/// before them, or an older version of it.
pub(super) fn among(sources: &[Source]) -> HashSet<Uuid> {
    let mut kept: Vec<&Source> = Vec::new();
    let mut copies = HashSet::new();
    for source in sources {
        if kept.iter().any(|first| repeats(source, first)) {
            copies.insert(source.id);
        } else {
            kept.push(source);
        }
    }
    copies
}

fn repeats(source: &Source, first: &Source) -> bool {
    let (Some(text), Some(whole)) = (&source.body, &first.body) else {
        return false;
    };
    if params::blank(text)
        || source.kind != first.kind
        || source.facts != first.facts
        || (source.outside, marked_untrusted(text)) != (first.outside, marked_untrusted(whole))
        || title(source) != title(first)
    {
        return false;
    }
    // What the newer one has besides the lines of this one.
    let mut added = Vec::new();
    let mut lines = lines(text).peekable();
    for line in self::lines(whole) {
        if lines.peek() == Some(&line) {
            lines.next();
        } else {
            added.push(line);
        }
    }
    lines.next().is_none()
        && (added.is_empty()
            || source.updated_at <= first.updated_at && !added.iter().any(|line| tells(line)))
}

fn title(source: &Source) -> BTreeSet<String> {
    let title = source.display_title().to_lowercase();
    let words = title.split(|c: char| !c.is_alphanumeric());
    words
        .filter(|word| !word.is_empty() && !COPY.contains(word))
        .map(str::to_string)
        .collect()
}

fn lines(text: &str) -> impl Iterator<Item = &str> {
    text.lines().map(str::trim).filter(|line| !line.is_empty())
}

/// Whether `line` has a number, a word that may be a name or a date, or one
/// that says no. In a script without capitals any word may be a name.
fn tells(line: &str) -> bool {
    let mut starts = true;
    line.split_whitespace().any(|word| {
        let first = starts;
        starts = word.ends_with(['.', '!', '?', ':']);
        let word = word.trim_matches(|c: char| !c.is_alphanumeric());
        let lower = word.to_lowercase();
        word.contains(char::is_numeric)
            || NO.contains(&lower.as_str())
            || lower.ends_with("n't")
            || lower.ends_with("n’t")
            || word
                .chars()
                .any(|c| c.is_alphabetic() && !c.is_lowercase() && !c.is_uppercase())
            || !first && word.contains(char::is_uppercase)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_differs_in_no_number_date_name_or_negation() {
        let source = |n: u128, title: &str, text: &str| Source {
            id: Uuid::from_u128(n),
            kind: "note".into(),
            title: Some(title.into()),
            body: Some(text.into()),
            updated_at: chrono::DateTime::UNIX_EPOCH.naive_utc()
                - chrono::TimeDelta::minutes(n as i64),
            ..Source::default()
        };
        let text = "Oswin fixes the roof for 1,400.\n\nHe starts on Friday.";
        for (title, other, copy) in [
            ("Roof", text, true),
            (
                "Roof",
                "Oswin fixes the roof for 1,400.\nHe starts on Friday.  ",
                true,
            ),
            ("Roof (conflict copy)", text, true),
            ("Roof", "Oswin fixes the roof for 1,400.", false),
            ("Roof 2", text, false),
            ("Shed", text, false),
            (
                "Roof",
                "Oswin fixes the roof for 1,900.\n\nHe starts on Friday.",
                false,
            ),
            (
                "Roof",
                "Oswin fixes the roof for 1,400.\n\nHe starts on Monday.",
                false,
            ),
            (
                "Roof",
                "Osric fixes the roof for 1,400.\n\nHe starts on Friday.",
                false,
            ),
            (
                "Roof",
                "Oswin never fixes the roof for 1,400.\n\nHe starts on Friday.",
                false,
            ),
            ("Roof", "", false),
        ] {
            let sources = [source(1, "Roof", text), source(2, title, other)];
            assert_eq!(!among(&sources).is_empty(), copy, "{title}: {other}");
        }
        // An older version, which adds nothing, of a newer one.
        for (added, copy) in [
            ("Then he paints the gutter.", true),
            ("Then he paints it in 3 days.", false),
            ("Then he does not paint it.", false),
            ("Then he paints it with Ada.", false),
            ("水曜日", false),
        ] {
            let newer = format!("{text}\n{added}");
            let sources = |new, old| [source(new, "Roof", &newer), source(old, "Roof", text)];
            assert_eq!(!among(&sources(1, 2)).is_empty(), copy, "{added}");
            assert!(among(&sources(2, 1)).is_empty(), "{added}");
        }
        // Not the same facts, nor text from outside for one's own.
        let mut sources = [source(1, "Roof", text), source(2, "Roof", text)];
        sources[1].facts = vec!["Due: 2026-12-28 (Monday)".into()];
        assert!(among(&sources).is_empty());
        sources[1].facts.clear();
        sources[1].outside = true;
        assert!(among(&sources).is_empty());
        // Titles alone never decide.
        assert!(among(&[source(1, "Roof", ""), source(2, "Roof", "")]).is_empty());
    }
}
