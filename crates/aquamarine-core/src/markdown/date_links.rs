//! A link to a daily note written right after the same day in words, as in
//! "on 21 November [[2026-11-21]]", becomes one link on those words:
//! "on [[2026-11-21|21 November]]". The app's `link_dates.ts` reads the same
//! words when it shows such a link.

use super::parse;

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

/// `source` with each bare daily-note link that follows its day in words
/// merged into one aliased link. Links in code are left as written.
pub fn merge_date_words(source: &str) -> String {
    merge_date_words_except(source, |_| false)
}

/// [`merge_date_words`], leaving alone each line `kept` names, such as the
/// lines a note already holds when the model sends its whole body back.
pub fn merge_date_words_except(source: &str, kept: impl Fn(&str) -> bool) -> String {
    let doc = parse(source);
    let mut out = String::with_capacity(source.len());
    let mut at = 0;
    for link in doc.wikilinks() {
        let raw = &source[link.range.clone()];
        if link.embed || link.alias.is_some() || raw != format!("[[{}]]", link.title) {
            continue;
        }
        let Some(day) = iso_day(&link.title) else {
            continue;
        };
        let line_start = source[..link.range.start].rfind('\n').map_or(0, |i| i + 1);
        let line_end = source[link.range.end..]
            .find('\n')
            .map_or(source.len(), |i| link.range.end + i);
        if kept(&source[line_start..line_end]) {
            continue;
        }
        let before = &source[line_start.max(at)..link.range.start];
        let Some(words_at) = date_words_at_end(before, day) else {
            continue;
        };
        let words_from = line_start.max(at) + words_at;
        out.push_str(&source[at..words_from]);
        let words = source[words_from..link.range.start].trim_end();
        // In a table row a bare `|` would end the cell.
        let row = source[line_start..link.range.start].contains('|')
            || source[link.range.end..line_end].contains('|');
        let bar = if row { "\\|" } else { "|" };
        out.push_str(&format!("[[{}{bar}{words}]]", link.title));
        at = link.range.end;
    }
    out.push_str(&source[at..]);
    out
}

/// The year, month (1 to 12) and day a `YYYY-MM-DD` title names.
pub(crate) fn iso_day(title: &str) -> Option<(u32, u32, u32)> {
    let b = title.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<u32> {
        let s = &title[r];
        s.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| s.parse().ok())?
    };
    let (y, m, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days = match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return None,
    };
    (1..=days).contains(&d).then_some((y, m, d))
}

/// The month a word names, in full or by its first three letters ("Sept"
/// too), with or without a full stop.
fn month(word: &str) -> Option<u32> {
    let w = word.strip_suffix('.').unwrap_or(word).to_lowercase();
    if w.len() < 3 {
        return None;
    }
    MONTHS
        .iter()
        .position(|m| *m == w || (m.starts_with(&w) && (w.len() == 3 || w == "sept")))
        .map(|i| i as u32 + 1)
}

/// "21", "21st", "2nd".
fn day_of_month(word: &str) -> Option<u32> {
    let digits = word.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let suffix = &word[digits.len()..];
    if digits.is_empty() || digits.len() > 2 || !digits.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    matches!(
        suffix.to_lowercase().as_str(),
        "" | "st" | "nd" | "rd" | "th"
    )
    .then(|| digits.parse().ok())?
}

fn year(word: &str) -> Option<u32> {
    (word.len() == 4 && word.bytes().all(|c| c.is_ascii_digit())).then(|| word.parse().ok())?
}

/// Where the words at the end of `text` that name `day` start: "21
/// November", "21st of Nov 2026", "November 21", "Nov 21, 2026".
fn date_words_at_end(text: &str, (y, m, d): (u32, u32, u32)) -> Option<usize> {
    let words: Vec<(usize, &str)> = text
        .split_whitespace()
        .map(|w| (w.as_ptr() as usize - text.as_ptr() as usize, w))
        .collect();
    let is_day = |w: &str| day_of_month(w) == Some(d);
    let is_month = |w: &str| month(w) == Some(m);
    let is_year = |w: &str| year(w) == Some(y);
    let of = |w: &str| w.eq_ignore_ascii_case("of");
    for len in [4, 3, 2] {
        if words.len() < len {
            continue;
        }
        // A comma may follow any word but the last: "Nov 21, 2026".
        let last = words.len() - 1;
        let t: Vec<&str> = words[words.len() - len..]
            .iter()
            .enumerate()
            .map(|(i, (_, w))| {
                if i + words.len() - len == last {
                    *w
                } else {
                    w.strip_suffix(',').unwrap_or(w)
                }
            })
            .collect();
        let found = match len {
            4 => is_day(t[0]) && of(t[1]) && is_month(t[2]) && is_year(t[3]),
            3 => {
                (is_day(t[0]) && is_month(t[1]) && is_year(t[2]))
                    || (is_month(t[0]) && is_day(t[1]) && is_year(t[2]))
                    || (is_day(t[0]) && of(t[1]) && is_month(t[2]))
            }
            _ => (is_day(t[0]) && is_month(t[1])) || (is_month(t[0]) && is_day(t[1])),
        };
        if found {
            return Some(words[words.len() - len].0);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::merge_date_words;

    #[test]
    fn merges_a_daily_note_link_into_the_day_in_words_before_it() {
        let cases = [
            (
                "on 21 November [[2026-11-21]] and",
                "on [[2026-11-21|21 November]] and",
            ),
            (
                "on Nov 21st, 2026 [[2026-11-21]].",
                "on [[2026-11-21|Nov 21st, 2026]].",
            ),
            (
                "the 21st of November [[2026-11-21]]",
                "the [[2026-11-21|21st of November]]",
            ),
            ("boxes [[2026-12-08]].", "boxes [[2026-12-08]]."),
            (
                "from 20 November [[2026-11-21]]",
                "from 20 November [[2026-11-21]]",
            ),
            (
                "on 21 November 2025 [[2026-11-21]]",
                "on 21 November 2025 [[2026-11-21]]",
            ),
            (
                "on 21 November [[2026-11-21|then]]",
                "on 21 November [[2026-11-21|then]]",
            ),
            (
                "on 21 November [[2026-11-21#09:05]]",
                "on 21 November [[2026-11-21#09:05]]",
            ),
            (
                "`on 21 November [[2026-11-21]]`",
                "`on 21 November [[2026-11-21]]`",
            ),
            (
                "on 30 February [[2026-02-30]]",
                "on 30 February [[2026-02-30]]",
            ),
            ("21 November\n[[2026-11-21]]", "21 November\n[[2026-11-21]]"),
            (
                "| 21 November [[2026-11-21]] | moved |",
                "| [[2026-11-21\\|21 November]] | moved |",
            ),
        ];
        for (source, merged) in cases {
            assert_eq!(merge_date_words(source), merged, "{source}");
        }
    }

    #[test]
    fn leaves_the_lines_it_is_told_to_keep() {
        let mine = "I wrote 21 November [[2026-11-21]] myself.";
        let body = format!("{mine}\nThe AI added 30 November [[2026-11-30]].");
        assert_eq!(
            super::merge_date_words_except(&body, |line| line == mine),
            format!("{mine}\nThe AI added [[2026-11-30|30 November]].")
        );
    }
}
