//! Links and paired marks (`**`, `_`, `~~`, `==`) inside one line of a note.
use std::ops::Range;

use super::protected;

/// A Markdown link or image: all of it, and its label.
pub(crate) struct Link {
    pub(crate) whole: Range<usize>,
    pub(crate) label: Range<usize>,
}

/// The Markdown link or image that opens at `at`. An address that never
/// closes runs to the end of the line.
pub(crate) fn link_at(line: &str, at: usize) -> Option<Link> {
    let open = at + usize::from(line[at..].starts_with('!'));
    if !line[open..].starts_with('[') {
        return None;
    }
    let mut depth = 0;
    let mut chars = line[open..].char_indices();
    while let Some((i, c)) = chars.next() {
        match c {
            '\\' => {
                chars.next();
            }
            '[' => depth += 1,
            ']' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            let close = open + i;
            if !line[close + 1..].starts_with('(') {
                return None;
            }
            let end = line[close..]
                .find(')')
                .map_or(line.len(), |n| close + n + 1);
            return Some(Link {
                whole: at..end,
                label: open + 1..close,
            });
        }
    }
    None
}

fn is_wikilink(text: &str) -> bool {
    text.starts_with("[[") || text.starts_with("![[")
}

/// Where each character of an opening mark in `line` is, with the character
/// that closes it. A mark that has no partner is plain text ("a 5* hotel").
fn pairs(line: &str) -> Vec<(usize, usize)> {
    let hidden: Vec<Range<usize>> = protected(line)
        .into_iter()
        .map(|r| {
            if is_wikilink(&line[r.clone()]) {
                return r;
            }
            link_at(line, r.start).map_or(r, |link| link.label.end..link.whole.end)
        })
        .collect();
    let mut open: Vec<(usize, char)> = Vec::new();
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(c) = line[at..].chars().next() {
        if let Some(h) = hidden.iter().find(|h| h.contains(&at)) {
            at = h.end;
            continue;
        }
        if c == '\\' {
            at += 1 + line[at + 1..].chars().next().map_or(0, char::len_utf8);
            continue;
        }
        if !matches!(c, '*' | '_' | '~' | '=') {
            at += c.len_utf8();
            continue;
        }
        let mut run = at..at + line[at..].chars().take_while(|n| *n == c).count();
        at = run.end;
        if c == '=' && run.len() < 2 {
            continue;
        }
        let before = line[..run.start].chars().next_back();
        let after = line[run.end..].chars().next();
        let space = |c: Option<char>| c.is_none_or(char::is_whitespace);
        // "_" inside a word is part of the word.
        let inside = |side: Option<char>| c == '_' && side.is_some_and(char::is_alphanumeric);
        if !space(before) && !inside(after) {
            while !run.is_empty()
                && let Some(n) = open.iter().rposition(|o| o.1 == c)
            {
                out.push((open[n].0, run.start));
                open.truncate(n);
                run.start += 1;
            }
        }
        if !space(after) && !inside(before) {
            open.extend(run.map(|i| (i, c)));
        }
    }
    out
}

/// Whether `part` of `line` has one mark of a pair and not the other.
pub(crate) fn splits_pair(line: &str, part: &Range<usize>) -> bool {
    pairs(line)
        .iter()
        .any(|(a, b)| part.contains(a) != part.contains(b))
}

/// `part` of `line`, made longer so that it cuts no link, code or pair of
/// marks. `None` when a pair's other mark is further away than the next
/// word.
pub(crate) fn whole_marks(line: &str, part: Range<usize>) -> Option<Range<usize>> {
    let (mut from, mut to) = (part.start, part.end);
    for r in protected(line) {
        if r.start < to && from < r.end {
            (from, to) = (from.min(r.start), to.max(r.end));
        }
    }
    let mut pairs = pairs(line);
    // The inner marks of "***" come before the outer ones.
    pairs.sort_by_key(|(open, close)| close - open);
    for (open, close) in pairs {
        let part = from..to;
        let gap = match (part.contains(&open), part.contains(&close)) {
            (true, false) => to..close,
            (false, true) => open + 1..from,
            _ => continue,
        };
        if line[gap]
            .chars()
            .any(|c| c.is_alphanumeric() || c.is_whitespace())
        {
            return None;
        }
        (from, to) = (from.min(open), to.max(close + 1));
    }
    Some(from..to)
}

/// `part` of `line` as it reads: links by their label, and no paired marks.
pub(crate) fn plain(line: &str, part: Range<usize>) -> String {
    let mut cut: Vec<Range<usize>> = Vec::new();
    for r in protected(line) {
        let text = &line[r.clone()];
        if is_wikilink(text) {
            if let Some(inner) = text.strip_suffix("]]") {
                let open = inner.find("[[").map_or(0, |n| n + 2);
                let shown = inner.rfind('|').map_or(open, |n| n + 1);
                cut.extend([r.start..r.start + shown, r.end - 2..r.end]);
            }
        } else if let Some(link) = link_at(line, r.start) {
            cut.extend([
                link.whole.start..link.label.start,
                link.label.end..link.whole.end,
            ]);
            let mut label = line[link.label.clone()].char_indices();
            while let Some((i, c)) = label.next() {
                if c == '\\' && label.next().is_some_and(|(_, n)| n.is_ascii_punctuation()) {
                    let at = link.label.start + i;
                    cut.push(at..at + 1);
                }
            }
        }
    }
    cut.extend(
        pairs(line)
            .into_iter()
            .flat_map(|(a, b)| [a..a + 1, b..b + 1]),
    );
    line[part.clone()]
        .char_indices()
        .filter(|(i, _)| !cut.iter().any(|r| r.contains(&(part.start + i))))
        .map(|(_, c)| c)
        .collect()
}
