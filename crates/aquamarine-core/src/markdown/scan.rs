//! Byte scanners for the Obsidian syntax. Each one follows a regular
//! expression in the old implementations, named on the function, so a match
//! here is a match there.

use std::ops::Range;

/// Length of the frontmatter block at the start of `text`, including its
/// closing line break. `^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)`
/// (`markdown.ts` FRONTMATTER, `Page::FRONTMATTER`).
pub(crate) fn frontmatter_len(text: &str) -> Option<usize> {
    let rest = text.strip_prefix("---")?;
    let rest = rest.trim_start_matches([' ', '\t']).strip_prefix('\n')?;
    let mut from = text.len() - rest.len();
    while let Some(at) = text[from..].find("\n---") {
        let after = from + at + 4;
        let tail = text[after..].trim_start_matches([' ', '\t']);
        let end = text.len() - tail.len();
        if tail.is_empty() {
            return Some(end);
        }
        if tail.starts_with('\n') {
            return Some(end + 1);
        }
        from += at + 1;
    }
    None
}

/// A wikilink as `(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]`
/// matches it (`Publication::LINK`, `markdown.ts` WIKILINK). Ranges are
/// relative to the matched text.
pub(crate) struct RawWikiLink {
    pub(crate) len: usize,
    pub(crate) embed: bool,
    pub(crate) title: Range<usize>,
    pub(crate) alias: Option<Range<usize>>,
}

pub(crate) fn wikilink_at(text: &str) -> Option<RawWikiLink> {
    let b = text.as_bytes();
    let embed = b.first() == Some(&b'!');
    let open = usize::from(embed);
    if !text[open..].starts_with("[[") {
        return None;
    }
    let title_start = open + 2;
    let mut i = title_start;
    while i < b.len() && !matches!(b[i], b']' | b'|' | b'#') {
        i += 1;
    }
    if i == title_start {
        return None;
    }
    // In a table cell the alias's bar is escaped: `[[Title\|alias]]`.
    let title = if b.get(i) == Some(&b'|') && b[i - 1] == b'\\' && i - 1 > title_start {
        title_start..i - 1
    } else {
        title_start..i
    };
    if b.get(i) == Some(&b'#') {
        i += 1;
        while i < b.len() && !matches!(b[i], b']' | b'|') {
            i += 1;
        }
    }
    let mut alias = None;
    if b.get(i) == Some(&b'|') {
        let start = i + 1;
        i = start;
        while i < b.len() && b[i] != b']' {
            i += 1;
        }
        alias = Some(start..i);
    }
    if !text[i..].starts_with("]]") {
        return None;
    }
    Some(RawWikiLink {
        len: i + 2,
        embed,
        title,
        alias,
    })
}

/// Where the label of a reference that opens at `b[0]` stops being read.
pub(crate) fn label_end(b: &[u8]) -> usize {
    let mut i = 1;
    loop {
        match b.get(i) {
            Some(b'\\') if b.get(i + 1).is_some_and(|&c| c != b'\n') => {
                i += 1 + utf8_len(b[i + 1]);
            }
            Some(b']' | b'\\' | b'\n') | None => return i,
            Some(&c) => i += utf8_len(c),
        }
    }
}

/// Where failed matches stopped reading, for one pass over a text. An opener
/// before that point reads to the same place and fails the same way, so it is
/// skipped: a text of openers with no closer is read once, not once for each.
#[derive(Default)]
pub(crate) struct Misses {
    /// Wikilinks whose title starts at or before this fail.
    wikilink: usize,
    /// The first `]` at or after the last title start looked at.
    close: usize,
    reference: usize,
    /// Markdown links to notes' files whose label opens before this fail.
    note_link: usize,
}

impl Misses {
    /// `find` for the wikilink that may open at the start of `s`, which is
    /// at `at` in the text. Every wikilink whose title starts before a `]`
    /// ends at that `]`, so they all match or fail together.
    pub(crate) fn wikilink<T>(
        &mut self,
        s: &str,
        at: usize,
        find: impl FnOnce() -> Option<T>,
    ) -> Option<T> {
        let open = usize::from(s.starts_with('!'));
        let title = at + open + 2;
        if !s[open..].starts_with("[[") || title <= self.wikilink {
            return None;
        }
        let b = s.as_bytes();
        if self.close < title {
            let rest = &b[title - at..];
            self.close = title + rest.iter().position(|&c| c == b']').unwrap_or(rest.len());
        }
        let closed = b.get(self.close - at + 1) == Some(&b']');
        let found = if closed { find() } else { None };
        // An empty title fails on its own; the next opener may still match.
        let empty = matches!(b.get(title - at), Some(b']' | b'|' | b'#'));
        if found.is_none() && !(closed && empty) {
            self.wikilink = self.close;
        }
        found
    }

    /// [`reference_at`] for `s`, which is at `at` in the text.
    pub(crate) fn reference(&mut self, s: &str, at: usize) -> Option<(usize, Range<usize>)> {
        if !s.starts_with('[') || at < self.reference {
            return None;
        }
        let found = reference_at(s);
        if found.is_none() {
            self.reference = at + label_end(s.as_bytes());
        }
        found
    }

    /// `find` for the Markdown link to a note's file that may open at the
    /// start of `s` (at `at`), with or without the `!` of an image. A label
    /// that fails reads to the same end as every label opened inside it.
    pub(crate) fn note_link<T>(
        &mut self,
        s: &str,
        at: usize,
        find: impl FnOnce() -> Option<T>,
    ) -> Option<T> {
        let open = usize::from(s.starts_with('!'));
        if !s[open..].starts_with('[') || at + open < self.note_link {
            return None;
        }
        let found = find();
        if found.is_none() {
            self.note_link = at + open + label_end(&s.as_bytes()[open..]);
        }
        found
    }
}

/// A reference to an extension's record, as
/// `\[((?:[^\]\\\n]|\\.)+)\]\(aquamarine:[a-z0-9-]+\/[\w-]+\)` matches it
/// (`Publication::REFERENCE`). Returns the match length and the label as
/// written, escapes included.
pub(crate) fn reference_at(text: &str) -> Option<(usize, Range<usize>)> {
    let b = text.as_bytes();
    if b.first() != Some(&b'[') {
        return None;
    }
    let i = label_end(b);
    if i == 1 || b.get(i) != Some(&b']') {
        return None;
    }
    let label = 1..i;
    let rest = text[i + 1..].strip_prefix("(aquamarine:")?;
    let ext = rest
        .bytes()
        .take_while(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'-'))
        .count();
    let rest = rest[ext..].strip_prefix('/').filter(|_| ext > 0)?;
    let id = rest
        .bytes()
        .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        .count();
    let rest = rest[id..].strip_prefix(')').filter(|_| id > 0)?;
    Some((text.len() - rest.len(), label))
}

/// End of the comment that opens at the start of `text`, if one does:
/// `%%.*?(?:%%|\z)|<!--.*?(?:-->|\z)` (`Publication::COMMENT`). An
/// unclosed comment runs to the end of the text.
pub(crate) fn comment_at(text: &str) -> Option<usize> {
    let (open, close) = if text.starts_with("%%") {
        (2, "%%")
    } else if text.starts_with("<!--") {
        (4, "-->")
    } else {
        return None;
    };
    Some(
        text[open..]
            .find(close)
            .map_or(text.len(), |at| open + at + close.len()),
    )
}

/// A highlight as `==([^=\n]+)==` matches it (`markdown.ts` HIGHLIGHT).
/// Returns the match length.
pub(crate) fn highlight_at(text: &str) -> Option<usize> {
    let rest = text.strip_prefix("==")?;
    let inner = rest
        .bytes()
        .take_while(|&c| c != b'=' && c != b'\n')
        .count();
    (inner > 0 && rest[inner..].starts_with("==")).then_some(inner + 4)
}

fn utf8_len(first: u8) -> usize {
    match first {
        0xF0.. => 4,
        0xE0.. => 3,
        0xC0.. => 2,
        _ => 1,
    }
}

/// Calls `find` at each position of `text` outside `skip` (sorted, not
/// overlapping), left to right, and collects what it returns with the
/// position it was found at. A match may run past the end of a skipped
/// range; scanning goes on after the match.
pub(crate) fn scan<T>(
    text: &str,
    skip: &[Range<usize>],
    mut find: impl FnMut(&str, usize) -> Option<(usize, T)>,
) -> Vec<(Range<usize>, T)> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut skip = skip.iter().peekable();
    let mut i = 0;
    while i < b.len() {
        while skip.peek().is_some_and(|r| r.end <= i) {
            skip.next();
        }
        if let Some(r) = skip.peek().filter(|r| r.start <= i) {
            i = r.end;
            continue;
        }
        if let Some((len, value)) = find(&text[i..], i) {
            out.push((i..i + len, value));
            i += len.max(1);
            continue;
        }
        i += utf8_len(b[i]);
    }
    out
}

/// Ruby's `String#strip`: ASCII whitespace and NUL at both ends. The
/// published text decides whether an alias is empty with this rule, so the
/// rest of the module uses it too.
pub(crate) fn strip(s: &str) -> &str {
    s.trim_matches(is_ruby_space)
}

pub(crate) fn is_ruby_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | '\0')
}

/// Sorted, overlapping or touching ranges joined into one.
pub(crate) fn merge(mut ranges: Vec<Range<usize>>) -> Vec<Range<usize>> {
    ranges.sort_by_key(|r| r.start);
    let mut out: Vec<Range<usize>> = Vec::with_capacity(ranges.len());
    for r in ranges {
        match out.last_mut() {
            Some(last) if r.start <= last.end => last.end = last.end.max(r.end),
            _ => out.push(r),
        }
    }
    out
}

/// `text` without the given sorted, non-overlapping ranges.
pub(crate) fn remove(text: &str, ranges: &[Range<usize>]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for r in ranges {
        out.push_str(&text[at..r.start]);
        at = r.end;
    }
    out.push_str(&text[at..]);
    out
}
