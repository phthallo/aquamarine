//! Records that say again what a better one among the sources says.
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

use regex::Regex;
use uuid::Uuid;

use super::{SOURCE_CHARS, Source};
use crate::params;
use crate::routes::web_read::marked_untrusted;

/// What a copy's title starts or ends with besides the first one's.
static COPY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^copy of\s+|\s+\((?:conflict )?copy\)$").unwrap());
/// Words that say no, in lower case. One in the lines that a newer version
/// adds may take back what the older one says.
const NO: &[&str] = &[
    "aucun", "geen", "jamais", "kein", "keine", "neither", "never", "nicht", "nie", "niet", "no",
    "non", "none", "nor", "not", "nunca", "não", "pas", "sin", "without", "без", "не", "нет",
];

/// Those of `sources`, best first, whose text is the same as that of one
/// before them, or an older version of it, each with that one.
pub(super) fn among(sources: &[Source]) -> HashMap<Uuid, Uuid> {
    let mut kept: Vec<&Source> = Vec::new();
    let mut copies = HashMap::new();
    for source in sources {
        if let Some(first) = kept.iter().find(|first| repeats(source, first)) {
            copies.insert(source.id, first.id);
        } else {
            kept.push(source);
        }
    }
    copies
}

/// Whether `source` says nothing that `first` doesn't: its lines are the first
/// ones of `first`, and what follows them was added later, takes nothing back
/// and leaves `first` short enough to be sent whole.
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
    let mut added = lines(whole);
    lines(text).all(|line| added.next() == Some(line))
        && (added.clone().next().is_none()
            || source.updated_at <= first.updated_at
                && first.chars() <= SOURCE_CHARS
                && !added.any(tells))
}

fn title(source: &Source) -> Cow<'_, str> {
    COPY.replace_all(source.display_title().trim(), "")
}

fn lines(text: &str) -> impl Iterator<Item = &str> + Clone {
    text.lines().map(str::trim).filter(|line| !line.is_empty())
}

/// Whether `line` has a number, a word that may be a name or a date, or one
/// that says no. Any word with a capital, or in a script without capitals, may
/// be a name.
fn tells(line: &str) -> bool {
    line.split_whitespace().any(|word| {
        let word = word.trim_matches(|c: char| !c.is_alphanumeric());
        let lower = word.to_lowercase();
        word.contains(char::is_numeric)
            || NO.contains(&lower.as_str())
            || lower.ends_with("n't")
            || lower.ends_with("n’t")
            || word.chars().any(|c| c.is_alphabetic() && !c.is_lowercase())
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
            ("Copy of Roof", text, true),
            ("Roof (old)", text, false),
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
            ("- paints the gutter too", true),
            ("Then he paints the gutter.", false),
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
        // The newer one would lose lines that the older one has.
        let newer = format!("{text}\n{}", "- paints the gutter too\n".repeat(300));
        let sources = [source(1, "Roof", &newer), source(2, "Roof", text)];
        assert!(among(&sources).is_empty());
        for (title, other) in [
            ("2026-03-04", "2026-04-03"),
            ("Loan from Ada to Ben", "Loan from Ben to Ada"),
            ("Final score 2:1", "Final score 1:2"),
            ("Release 1.2", "Release 2.1"),
            ("Freezer -5", "Freezer 5"),
            ("Pay rent 04/03", "Pay rent 03/04"),
        ] {
            let sources = [source(1, title, text), source(2, other, text)];
            assert!(among(&sources).is_empty(), "{title}: {other}");
        }
        // A line may say something else under another heading.
        for (newer, old) in [
            (
                "kitchen\ngreen paint\nhall\nblue paint",
                "kitchen\nblue paint",
            ),
            ("hall\nblue paint", "blue paint"),
            ("Ada\nCleaned the kiln.", "Cleaned the kiln."),
        ] {
            let sources = [source(1, "Roof", newer), source(2, "Roof", old)];
            assert!(among(&sources).is_empty(), "{newer}");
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
