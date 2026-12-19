//! The rule passes of the notes agents (G16-G21 in the agents plan): no
//! model, only the note's own text. The server runs them for notes it can
//! read (`routes/ai/rule_passes.rs`); the wasm build exports them so a
//! device can run them on sealed notes.
//!
//! Every pass leaves code, quotes, headings and frontmatter alone, and
//! never touches text inside a link.
use std::ops::Range;

mod distil;
mod links;
mod merge;
mod overlap;
mod stale;
mod templates;

pub use distil::{Daily, Distilled, SECTION as DISTIL_SECTION, Topic, distil};
pub use links::{LinkEdit, LinkOptions, Target, link_mentions};
pub use merge::{
    Home, Homes, Merged, Neighbour, TagMerge, TagUse, merge_body, near_tags, relink, same_title,
    suggest_home, tag_key, tag_merges, title_key,
};
pub use overlap::{shingle_overlap, shingles};
pub use stale::{LineEdit, Newer, stale_lines};
pub use templates::{DATE_PLACEHOLDER, heading_signature, template_body};

/// What a line of a note is, for a pass deciding whether it may read it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LineKind {
    Text,
    Heading,
    Quote,
    Code,
    Frontmatter,
}

/// Each line of `body` with its kind. A fence that never closes hides the
/// rest of the note, as an unfinished block reads in the editor.
pub(crate) fn lines(body: &str) -> Vec<(&str, LineKind)> {
    let mut out = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let mut front = body.starts_with("---\n") || body.starts_with("---\r\n");
    for (i, line) in body.lines().enumerate() {
        let trimmed = line.trim_start();
        if front {
            out.push((line, LineKind::Frontmatter));
            if i > 0 && line.trim_end() == "---" {
                front = false;
            }
            continue;
        }
        if let Some((mark, length)) = fence {
            out.push((line, LineKind::Code));
            let run = trimmed.chars().take_while(|c| *c == mark).count();
            if run >= length && trimmed[run * mark.len_utf8()..].trim().is_empty() {
                fence = None;
            }
            continue;
        }
        let mark = trimmed.chars().next().unwrap_or(' ');
        let run = trimmed.chars().take_while(|c| *c == mark).count();
        if (mark == '`' || mark == '~') && run >= 3 {
            fence = Some((mark, run));
            out.push((line, LineKind::Code));
        } else if mark == '#' && trimmed[run..].starts_with([' ', '\t']) && run <= 6 {
            out.push((line, LineKind::Heading));
        } else if mark == '>' {
            out.push((line, LineKind::Quote));
        } else if line.starts_with("    ") || line.starts_with('\t') {
            // Indented code, or a nested list item: neither is safe to
            // rewrite without the lines around it.
            out.push((line, LineKind::Code));
        } else {
            out.push((line, LineKind::Text));
        }
    }
    out
}

/// Byte ranges of `line` no pass may change: inline code, wikilinks,
/// Markdown links and images, autolinks, bare web addresses and tags.
pub(crate) fn protected(line: &str) -> Vec<Range<usize>> {
    let bytes = line.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let rest = &line[i..];
        let end = if rest.starts_with('`') {
            let run = rest.bytes().take_while(|b| *b == b'`').count();
            let fence = &rest[..run];
            rest[run..]
                .find(fence)
                .map(|at| i + run + at + run)
                .unwrap_or(line.len())
        } else if rest.starts_with("[[") || rest.starts_with("![[") {
            rest.find("]]").map(|at| i + at + 2).unwrap_or(line.len())
        } else if rest.starts_with('[') || rest.starts_with("![") {
            match rest.find("](") {
                Some(at) => rest[at..]
                    .find(')')
                    .map(|close| i + at + close + 1)
                    .unwrap_or(line.len()),
                None => i + 1,
            }
        } else if rest.starts_with('<') && rest[1..].starts_with(char::is_alphabetic) {
            rest.find('>').map(|at| i + at + 1).unwrap_or(i + 1)
        } else if rest.starts_with("http://")
            || rest.starts_with("https://")
            || rest.starts_with("www.")
        {
            i + rest.find(char::is_whitespace).unwrap_or(rest.len())
        } else if rest.starts_with('#')
            && (i == 0 || !line[..i].ends_with(char::is_alphanumeric))
            && rest[1..].starts_with(char::is_alphanumeric)
        {
            i + 1
                + rest[1..]
                    .find(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_' || c == '/'))
                    .unwrap_or(rest.len() - 1)
        } else {
            i += rest.chars().next().map_or(1, char::len_utf8);
            continue;
        };
        if end > i + 1 || !matches!(bytes[i], b'[' | b'!' | b'<') {
            out.push(i..end);
        }
        i = end.max(i + 1);
        while !line.is_char_boundary(i) {
            i += 1;
        }
    }
    out
}

/// Whether `range` touches one of `protected`.
pub(crate) fn overlaps(range: &Range<usize>, protected: &[Range<usize>]) -> bool {
    protected
        .iter()
        .any(|p| p.start < range.end && range.start < p.end)
}

/// Whether the text either side of `range` in `line` ends a word there.
pub(crate) fn whole_word(line: &str, range: &Range<usize>) -> bool {
    let before = line[..range.start].chars().next_back();
    let after = line[range.end..].chars().next();
    !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
}

/// The words of `text` with their byte ranges: letters and digits, with
/// an apostrophe or hyphen inside a word kept ("don't", "follow-up").
pub(crate) fn words(text: &str) -> Vec<(Range<usize>, &str)> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    for (n, &(i, c)) in chars.iter().enumerate() {
        let inner = (c == '\'' || c == '’' || c == '-')
            && start.is_some()
            && chars
                .get(n + 1)
                .is_some_and(|(_, next)| next.is_alphanumeric());
        if c.is_alphanumeric() || inner {
            start.get_or_insert(i);
        } else if let Some(s) = start.take() {
            out.push((s..i, &text[s..i]));
        }
    }
    if let Some(s) = start {
        out.push((s..text.len(), &text[s..]));
    }
    out
}

/// How many times `line` occurs as a whole line of `body`. A pass edits a
/// line by its text, so it leaves a line that occurs twice alone.
pub(crate) fn occurrences(body: &str, line: &str) -> usize {
    body.lines().filter(|l| *l == line).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_know_code_quotes_headings_and_frontmatter() {
        let body =
            "---\ntags: [a]\n---\n# Title\nText\n> quoted\n```\ncode\n```\n    indented\nMore";
        let kinds: Vec<LineKind> = lines(body).into_iter().map(|(_, k)| k).collect();
        use LineKind::*;
        assert_eq!(
            kinds,
            [
                Frontmatter,
                Frontmatter,
                Frontmatter,
                Heading,
                Text,
                Quote,
                Code,
                Code,
                Code,
                Code,
                Text
            ]
        );
        // "#tag" at the start of a line is a tag, not a heading.
        assert_eq!(lines("#idea for later")[0].1, Text);
    }

    #[test]
    fn protected_covers_code_links_addresses_and_tags() {
        let line =
            "See `Venue options` and [[Venue options]] or [x](Venue.md) at https://a.b/c #venue ok";
        let kept: Vec<&str> = protected(line).iter().map(|r| &line[r.clone()]).collect();
        assert_eq!(
            kept,
            [
                "`Venue options`",
                "[[Venue options]]",
                "[x](Venue.md)",
                "https://a.b/c",
                "#venue"
            ]
        );
    }

    #[test]
    fn words_keep_inner_apostrophes_and_hyphens() {
        let found: Vec<&str> = words("I'll follow-up — on Fri.")
            .into_iter()
            .map(|(_, w)| w)
            .collect();
        assert_eq!(found, ["I'll", "follow-up", "on", "Fri"]);
    }
}
