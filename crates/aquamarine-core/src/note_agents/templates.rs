//! G21, template spotting: notes that share a heading structure, and the
//! page template they would make.
use super::{LineKind, lines, words};

/// What a template has where its notes had a date.
pub const DATE_PLACEHOLDER: &str = "{{date}}";

/// Fewer headings than this are not a structure worth a template.
const MIN_HEADINGS: usize = 2;

const DATE_WORDS: &[&str] = &[
    "jan",
    "january",
    "feb",
    "february",
    "mar",
    "march",
    "apr",
    "april",
    "may",
    "jun",
    "june",
    "jul",
    "july",
    "aug",
    "august",
    "sep",
    "sept",
    "september",
    "oct",
    "october",
    "nov",
    "november",
    "dec",
    "december",
    "mon",
    "monday",
    "tue",
    "tuesday",
    "wed",
    "wednesday",
    "thu",
    "thursday",
    "fri",
    "friday",
    "sat",
    "saturday",
    "sun",
    "sunday",
    "today",
    "week",
    "wk",
];

/// A heading's words without numbers, day or month names and a template's
/// `{{date}}`, so "Week of 12 Dec", "Week of 19 Dec" and the template made
/// from them read the same.
fn heading_key(text: &str) -> String {
    words(&text.replace(DATE_PLACEHOLDER, " "))
        .into_iter()
        .map(|(_, w)| w.to_lowercase())
        .filter(|w| !w.chars().any(|c| c.is_ascii_digit()) && !DATE_WORDS.contains(&w.as_str()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Day and month names, without the words that only go with dates.
fn day_or_month(word: &str) -> bool {
    let w = word.to_lowercase();
    DATE_WORDS.contains(&w.as_str()) && !matches!(w.as_str(), "today" | "week" | "wk")
}

/// Where the heading's date is: an ISO day, or a day or month name with
/// the numbers beside it ("12 Dec", "Dec 19, 2026", "Fri").
fn date_span(text: &str) -> Option<std::ops::Range<usize>> {
    let tokens = words(text);
    let numeric = |w: &str| {
        w.chars().all(|c| c.is_ascii_digit() || c == '-') && w.chars().any(|c| c.is_ascii_digit())
    };
    let iso = |w: &str| w.len() == 10 && w.as_bytes()[4] == b'-' && numeric(w);
    let mut dated: Vec<bool> = tokens
        .iter()
        .enumerate()
        .map(|(i, (_, w))| {
            iso(w)
                || day_or_month(w)
                || (numeric(w)
                    && [i.checked_sub(1), Some(i + 1)]
                        .into_iter()
                        .flatten()
                        .filter_map(|j| tokens.get(j))
                        .any(|(_, n)| day_or_month(n)))
        })
        .collect();
    // The year after "Dec 19".
    for i in 1..tokens.len() {
        if numeric(tokens[i].1) && dated[i - 1] {
            dated[i] = true;
        }
    }
    let first = dated.iter().position(|d| *d)?;
    let last = dated.iter().rposition(|d| *d)?;
    Some(tokens[first].0.start..tokens[last].0.end)
}

fn headings(body: &str) -> Vec<(usize, &str)> {
    lines(body)
        .into_iter()
        .filter(|(_, kind)| *kind == LineKind::Heading)
        .map(|(line, _)| {
            let t = line.trim_start();
            let level = t.bytes().take_while(|b| *b == b'#').count();
            (level, t[level..].trim())
        })
        .collect()
}

/// The note's heading structure, one "level key" per line, or `None` with
/// fewer than two headings that say anything.
pub fn heading_signature(body: &str) -> Option<String> {
    let keys: Vec<String> = headings(body)
        .into_iter()
        .map(|(level, text)| (level, heading_key(text)))
        .filter(|(_, key)| !key.is_empty())
        .map(|(level, key)| format!("{level} {key}"))
        .collect();
    (keys.len() >= MIN_HEADINGS).then(|| keys.join("\n"))
}

/// A template body from notes that share a structure: the first note's
/// headings, a heading that held a date reading `{{date}}` in its place.
pub fn template_body(body: &str) -> String {
    let mut out = Vec::new();
    for (level, text) in headings(body) {
        let key = heading_key(text);
        if key.is_empty() && !text.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        let shown = match date_span(text) {
            Some(span) => format!(
                "{}{DATE_PLACEHOLDER}{}",
                &text[..span.start],
                &text[span.end..]
            ),
            None => text.to_string(),
        };
        out.push(format!("{} {shown}", "#".repeat(level)));
        out.push(String::new());
    }
    out.join("\n").trim_end().to_string() + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_with_dated_headings_share_a_signature() {
        let a = "# Standup 12 Dec\n## Done\n- x\n## Next\n## Blockers";
        let b = "# Standup – Dec 19\n## done\n## Next:\n## Blockers\nText";
        let c = "# Standup 2026-12-26\n## Done\n```\n## Not a heading\n```\n## Next\n## Blockers";
        let sig = heading_signature(a);
        assert!(sig.is_some());
        assert_eq!(heading_signature(b), sig);
        assert_eq!(heading_signature(c), sig);
        assert_ne!(heading_signature("# Standup\n## Done\n## Later"), sig);
        assert_eq!(heading_signature("# Only one\nText"), None);
        assert_eq!(heading_signature("# 12 Dec\n## 13 Dec"), None);
        // The template made from them, so it is not offered again.
        assert_eq!(heading_signature(&template_body(a)), sig);
    }

    #[test]
    fn the_template_keeps_the_headings_and_dates_become_a_placeholder() {
        let body = "# Standup 12 Dec\n## Done\n- shipped\n## Next\n## 3 blockers";
        assert_eq!(
            template_body(body),
            "# Standup {{date}}\n\n## Done\n\n## Next\n\n## 3 blockers\n"
        );
        assert_eq!(
            template_body("# Week of Dec 19, 2026\n## Wins"),
            "# Week of {{date}}\n\n## Wins\n"
        );
        assert_eq!(
            template_body("# 2026-12-12 notes\n## Wins"),
            "# {{date}} notes\n\n## Wins\n"
        );
    }
}
