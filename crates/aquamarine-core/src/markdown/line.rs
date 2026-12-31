//! One line of Markdown as a reader sees it. The app reads it the same
//! (`plainText` in clients/app/src/markdown.ts).
use std::sync::LazyLock;

use regex::{Captures, Regex};

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a valid pattern")
}

/// Punctuation that is no formatting, as private characters while the
/// formatting around it is removed.
fn hidden(text: &str) -> String {
    let hide = |c: char| match c.is_ascii_punctuation() {
        true => char::from_u32(0xe000 + c as u32).unwrap_or(c),
        false => c,
    };
    text.chars().map(hide).collect()
}

fn shown(text: &str) -> String {
    let show = |c: char| match c as u32 {
        code @ 0xe021..=0xe07e => char::from_u32(code - 0xe000).unwrap_or(c),
        _ => c,
    };
    text.chars().map(show).collect()
}

/// `text` without the single `*` and `_` around words. One inside a word, or
/// with a space beside it, is the person's own ("2 * 3").
fn without_emphasis(text: &str) -> String {
    static EMPHASIS: LazyLock<Regex> =
        LazyLock::new(|| re(r"[*_]([^*_\s](?:[^*_\n]*[^*_\s])?)[*_]"));
    let inside = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || "_*".contains(c));
    let (mut out, mut kept, mut at) = (String::new(), 0, 0);
    while let Some(found) = EMPHASIS.captures_at(text, at) {
        let (whole, words) = (found.get(0).expect("a match"), &found[1]);
        if inside(text[..whole.start()].chars().next_back())
            || inside(text[whole.end()..].chars().next())
        {
            at = whole.start() + 1;
            continue;
        }
        out += &text[kept..whole.start()];
        out += words;
        (kept, at) = (whole.end(), whole.end());
    }
    out + &text[kept..]
}

/// `line` without the marks of a heading, a list, a quote or a checkbox, nor
/// those of emphasis or code. Links are their labels, and there are no embeds.
pub fn plain_line(line: &str) -> String {
    static MARKS: LazyLock<Regex> = LazyLock::new(|| {
        re(r"^\s*(?:>\s*|(?:[-*+]|\d+[.)])(?:\s+|$)(?:\[[ xX]\](?:\s+|$))?)*(?:#{1,6}(?:\s+|$))?")
    });
    static RULE: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$"));
    static EMBED: LazyLock<Regex> =
        LazyLock::new(|| re(r"!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)"));
    static WIKILINK: LazyLock<Regex> =
        LazyLock::new(|| re(r"!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]"));
    static CODE_OR_ESCAPE: LazyLock<Regex> =
        LazyLock::new(|| re(r"`+([^`\n]*)`+|\\([!-/:-@\[-`{-~])"));
    static LINK: LazyLock<Regex> = LazyLock::new(|| re(r"\[((?:\\.|[^\]\\\n])*)\]\([^)\n]*\)"));
    static HIGHLIGHT: LazyLock<Regex> = LazyLock::new(|| re(r"==([^=\n]+)=="));
    static STRONG: LazyLock<Regex> =
        LazyLock::new(|| re(r"\*\*(\S(?:.*?\S)?)\*\*|__(\S(?:.*?\S)?)__|~~(\S(?:.*?\S)?)~~"));
    let first = |found: &Captures| {
        let words = found.iter().skip(1).flatten().next();
        words.map_or(String::new(), |words| words.as_str().to_string())
    };
    if RULE.is_match(line) {
        return String::new();
    }
    let text = MARKS.replace(line, "");
    let text = EMBED.replace_all(&text, "");
    let text = WIKILINK.replace_all(&text, |found: &Captures| {
        found
            .get(2)
            .map_or(&found[1], |label| label.as_str())
            .trim()
            .to_string()
    });
    let text = CODE_OR_ESCAPE.replace_all(&text, |found: &Captures| hidden(&first(found)));
    let text = LINK.replace_all(&text, "$1");
    let text = HIGHLIGHT.replace_all(&text, "$1");
    // Twice, for one inside another.
    let text = STRONG.replace_all(&text, first);
    let text = STRONG.replace_all(&text, first);
    shown(&without_emphasis(&text)).trim().to_string()
}
