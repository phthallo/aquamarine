//! Where a note links the task that was made from its words.
use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;

use super::inline::{plain, splits_pair};
use super::{overlaps, protected};
use crate::markdown::{Kept, code_ranges, scan};

/// A note with a link to a task in it, and what undo needs: putting `words`
/// in place of `link` gives the note back as it was.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TaskLink {
    pub body: String,
    pub words: String,
    pub link: String,
}

/// `body` with `link`, to a task named `title` that was made from the text
/// at `source`. No word of the note is lost:
///
/// 1. Where `source` has the title once, the link replaces only that.
/// 2. Where the title has every word of `source`, the link replaces `source`.
/// 3. Else the link goes after the last line of `source`.
///
/// `None` where a link can't go: in code, frontmatter or the label of
/// another link, or after a table row.
pub fn link_task(body: &str, source: Range<usize>, title: &str, link: &str) -> Option<TaskLink> {
    let quoted = &body[source.clone()];
    let start = source.end - quoted.trim_start().len();
    let end = source.start + quoted.trim_end().len();
    if start >= end
        || start < scan::frontmatter_len(body).unwrap_or(0)
        || (body[..start].ends_with('[') && body[end..].starts_with("]("))
    {
        return None;
    }
    let code = code_ranges(body, true, Kept::AllCode);
    let lines = lines_over(body, start..end);
    let in_code = |line: &Range<usize>| {
        let text = body[line.clone()].trim();
        let from = line.end - body[line.clone()].trim_start().len();
        code.iter()
            .any(|c| c.start <= from && from + text.len() <= c.end)
    };
    let replaced = |at: Range<usize>, link: String| TaskLink {
        body: format!("{}{link}{}", &body[..at.start], &body[at.end..]),
        words: body[at].to_string(),
        link,
    };

    let found: Vec<Range<usize>> = lines
        .iter()
        .filter(|line| !in_code(line))
        .flat_map(|line| {
            title_in(&body[line.clone()], title)
                .into_iter()
                .map(|r| line.start + r.start..line.start + r.end)
        })
        .filter(|r| start <= r.start && r.end <= end)
        .collect();
    if let [only] = found.as_slice() {
        return Some(replaced(only.clone(), link.to_string()));
    }

    let last = lines.last()?;
    if in_code(last) {
        return None;
    }
    if lines.len() == 1 && found.is_empty() {
        let line = &body[last.clone()];
        let marker = MARKER.find(line).map_or(0, |m| m.end());
        let part = start.max(last.start + marker) - last.start..end - last.start;
        if part.start < part.end
            && !cuts_word(line, &part)
            && !splits_pair(line, &part)
            && !overlaps(&part, &protected(line))
            && says_all(title, &plain(line, part.clone()))
        {
            let at = last.start + part.start..last.start + part.end;
            return Some(replaced(at, link.to_string()));
        }
    }

    let line = &body[last.clone()];
    if line
        .trim_start_matches(|c: char| c.is_whitespace() || c == '>')
        .starts_with('|')
    {
        return None;
    }
    // Two spaces or a backslash at the end of a line break it there.
    let line = line.trim_end();
    let line = line.strip_suffix('\\').unwrap_or(line).trim_end();
    let after = last.start + line.len();
    Some(replaced(after..after, format!(" {link}")))
}

/// The marks before the words of a line: quote, list, checkbox, heading.
static MARKER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*(?:(?:[-*+>]|\d+[.)]|#{1,6})\s+)*(?:\[[ xX]\]\s+)?").expect("a valid pattern")
});

/// The lines of `body` that `range` is on, without their line breaks.
fn lines_over(body: &str, range: Range<usize>) -> Vec<Range<usize>> {
    let mut out = Vec::new();
    let mut from = body[..range.start].rfind('\n').map_or(0, |n| n + 1);
    while from < range.end {
        let to = body[from..].find('\n').map_or(body.len(), |n| from + n);
        out.push(from..to);
        from = to + 1;
    }
    out
}

/// Where `line` has the words of `title`, in any case and spacing, outside
/// links, code and tags.
fn title_in(line: &str, title: &str) -> Vec<Range<usize>> {
    let title = title.trim().trim_end_matches(['.', ',', ';', ':', '!']);
    let words: Vec<String> = title
        .split_whitespace()
        .map(|w| regex::escape(w).replace(['\'', '\u{2019}'], "['\u{2019}]"))
        .collect();
    if words.is_empty() {
        return Vec::new();
    }
    let Ok(pattern) = Regex::new(&format!("(?i){}", words.join(r"\s+"))) else {
        return Vec::new();
    };
    let kept = protected(line);
    pattern
        .find_iter(line)
        .map(|m| m.range())
        .filter(|r| {
            !cuts_word(line, r)
                && !splits_pair(line, r)
                && !overlaps(r, &kept)
                && !line[..r.start].ends_with('[')
        })
        .collect()
}

/// Whether the text beside `range` belongs to a word at its edge: the ":30"
/// of "3:30", the "'s" of "mum's", the "$" of "$50".
fn cuts_word(line: &str, range: &Range<usize>) -> bool {
    fn joined(mut beside: impl Iterator<Item = char>) -> bool {
        match beside.next() {
            Some(c) if c.is_alphanumeric() || "+%$€£¥#@&/\\^".contains(c) => true,
            Some(c) if ".,:;'\u{2019}-_=".contains(c) => {
                beside.next().is_some_and(char::is_alphanumeric)
            }
            _ => false,
        }
    }
    joined(line[range.end..].chars()) || joined(line[..range.start].chars().rev())
}

/// Whether `title` has every word of `text`, in any case. A word is all that
/// stands between two spaces, without the punctuation of the sentence around
/// it: "$50", "3:30" and "c++" each differ from the word without its symbol.
fn says_all(title: &str, text: &str) -> bool {
    let tokens = |s: &str| -> Vec<String> {
        s.to_lowercase()
            .replace('\u{2019}', "'")
            .split_whitespace()
            .filter(|w| !matches!(*w, "-" | "\u{2013}" | "\u{2014}"))
            .map(|w| {
                match w
                    .trim_matches(|c| ".,;:!?()[]\"'\u{2018}\u{201c}\u{201d}\u{2026}".contains(c))
                {
                    "" => w.to_string(),
                    word => word.to_string(),
                }
            })
            .collect()
    };
    let (said, wanted) = (tokens(&plain(title, 0..title.len())), tokens(text));
    !wanted.is_empty() && wanted.iter().all(|w| said.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "[T](task)";

    /// `body` with the task made from `source`, after checking that undo
    /// gives `body` back.
    fn linked(body: &str, source: &str, title: &str) -> Option<String> {
        let at = body.find(source).unwrap();
        let done = link_task(body, at..at + source.len(), title, LINK)?;
        assert_eq!(done.body.matches(&done.link).count(), 1, "{body:?}");
        assert_eq!(done.body.replacen(&done.link, &done.words, 1), body);
        Some(done.body)
    }

    #[test]
    fn the_link_replaces_only_words_that_the_title_has() {
        for (line, title, want) in [
            (
                "Good call. I'll draft the brief for Jordan",
                "Draft the brief for Jordan",
                "Good call. I'll [T](task)",
            ),
            (
                "ill send maya  the budget by friday",
                "Send maya the budget",
                "ill [T](task) by friday",
            ),
            (
                "- Today\n    - [ ] review Sam\u{2019}s draft, then lunch",
                "Review Sam's draft.",
                "- Today\n    - [ ] [T](task), then lunch",
            ),
            (
                "ask [Maya](aquamarine:people/m) and book the venue",
                "Book the venue",
                "ask [Maya](aquamarine:people/m) and [T](task)",
            ),
            (
                "- [ ] book the venue with [Maya](aquamarine:people/m)",
                "Book the venue",
                "- [ ] [T](task) with [Maya](aquamarine:people/m)",
            ),
            ("**call mum and** dad", "Call mum", "**[T](task) and** dad"),
            ("- **call** mum", "Call mum", "- [T](task)"),
            // The title has every word of the line.
            ("- book the venue", "Book the [main] venue", "- [T](task)"),
            ("2. [ ] venue: book!", "Book the venue", "2. [ ] [T](task)"),
        ] {
            assert_eq!(linked(line, line, title).as_deref(), Some(want), "{line:?}");
        }
    }

    #[test]
    fn a_line_with_other_words_stays_and_the_link_follows_it() {
        for (line, title, want) in [
            ("book the venue  ", "Book it", "book the venue [T](task)  "),
            ("book the venue\\", "Book it", "book the venue [T](task)\\"),
            (
                "send the brief to [Jordan](aquamarine:people/j)",
                "Send the brief to Jordan",
                "send the brief to [Jordan](aquamarine:people/j) [T](task)",
            ),
            (
                "call Jordan friday about the deck",
                "Call Jordan about the deck",
                "call Jordan friday about the deck [T](task)",
            ),
            (
                "see [call mum](https://a.test)",
                "Call mum",
                "see [call mum](https://a.test) [T](task)",
            ),
            (
                "call mum, then call mum",
                "Call mum",
                "call mum, then call mum [T](task)",
            ),
            (
                "book venue \u{1f389}",
                "Book the venue",
                "book venue \u{1f389} [T](task)",
            ),
            ("book venue :)", "Book the venue", "book venue :) [T](task)"),
            ("recall mum", "Call mum", "recall mum [T](task)"),
        ] {
            assert_eq!(linked(line, line, title).as_deref(), Some(want), "{line:?}");
        }
        // A title that has a word without its other half.
        for (line, title) in [
            ("call mum at 3:30", "Call mum at 3"),
            ("call mum's doctor", "Call mum"),
            ("book at hotel.com", "Book at hotel"),
            ("$50 to mum", "50 to mum"),
            ("give mum $50", "Give mum 50"),
            ("learn c++", "Learn c"),
        ] {
            let want = format!("{line} {LINK}");
            assert_eq!(linked(line, line, title), Some(want), "{line:?}");
        }
        // A quote with one mark of a pair.
        assert_eq!(
            linked("see **mum and** dad", "mum and** dad", "Mum and dad").as_deref(),
            Some("see **mum and** dad [T](task)"),
        );
    }

    #[test]
    fn the_text_around_the_quote_and_its_other_lines_stay() {
        for (body, quote, title, want) in [
            (
                "Plan\nbook the venue\ncall the caterer\nEnd",
                "book the venue\ncall the caterer",
                "Book the venue",
                "Plan\n[T](task)\ncall the caterer\nEnd",
            ),
            (
                "Plan\nbook the venue\ncall the caterer\nEnd",
                "book the venue\ncall the caterer",
                "Book the venue, call the caterer",
                "Plan\nbook the venue\ncall the caterer [T](task)\nEnd",
            ),
            (
                "call mum. call mum tonight",
                "call mum tonight",
                "Call mum",
                "call mum. [T](task) tonight",
            ),
        ] {
            assert_eq!(
                linked(body, quote, title).as_deref(),
                Some(want),
                "{body:?}"
            );
        }
    }

    #[test]
    fn no_link_goes_in_code_tables_frontmatter_or_a_label() {
        for (body, source) in [
            ("```\ncall mum\n```", "call mum"),
            ("a\n\n    call mum", "call mum"),
            ("| call | mum |\n|---|---|", "call | mum"),
            ("---\ntitle: call mum\n---\nText", "call mum"),
            ("[call mum](https://a.test)", "call mum"),
        ] {
            for title in ["Call mum", "Phone her"] {
                assert_eq!(linked(body, source, title), None, "{body:?}");
            }
        }
    }
}
