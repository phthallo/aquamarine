//! Text from an AI that has read outside text must not load an image from
//! an address it made up: the address can carry what it read. This turns
//! such images into links.
//!
//! The app's editor, the published page and the exported file each parse
//! Markdown a little differently, and a text can be joined to another one
//! later. So this does not ask one parser where the images are. It removes
//! the characters without which none of them sees an image, and when in
//! doubt it removes them.

use std::collections::HashSet;
use std::ops::Range;

use super::scan;

/// What the record already holds, which its images may go on loading.
#[derive(Default)]
pub struct KnownImages {
    paragraphs: HashSet<String>,
    addresses: HashSet<String>,
}

impl KnownImages {
    pub fn of(stored: &str) -> Self {
        let mut known = Self::default();
        for range in paragraphs(stored) {
            let paragraph = &stored[range];
            for (at, _) in paragraph.match_indices("![") {
                if let Some(Label::Inline(address)) = label(&paragraph[at + 2..]) {
                    known.addresses.insert(address.to_string());
                }
            }
            for (at, _) in paragraph.match_indices("]:") {
                known
                    .addresses
                    .insert(address(&paragraph[at + 2..]).to_string());
            }
            known.paragraphs.insert(paragraph.trim().to_string());
        }
        known
    }
}

/// `text` with each image a link when its address is neither in `known` nor
/// `allowed`, such as one the person wrote. An address without a scheme or
/// host stays, as does `![[file.png]]`. A link definition with such an
/// address becomes text, as an image elsewhere in the note could use it.
pub fn without_new_images(
    text: &str,
    known: &KnownImages,
    allowed: impl Fn(&str) -> bool,
) -> String {
    let loads = |address: &str| loads(address, known, &allowed);
    let out = rewrite(text, known, &loads);
    // A published page leaves comments out, which can join two parts of an
    // image. Such a comment goes here already.
    let bare = without_comments(&out);
    let settled = rewrite(&bare, known, &loads);
    if settled == bare { out } else { settled }
}

/// [`without_new_images`] for one line of plain text, such as a title, where
/// a backslash would show. It only loses the `!` of an image.
pub fn title_without_new_images(
    title: &str,
    known: &KnownImages,
    allowed: impl Fn(&str) -> bool,
) -> String {
    let mut out = title.to_string();
    for edit in edits(title, &|address| loads(address, known, &allowed))
        .into_iter()
        .rev()
    {
        if let Edit::Remove(marks) = edit {
            out.replace_range(marks, "");
        }
    }
    out
}

fn loads(address: &str, known: &KnownImages, allowed: &impl Fn(&str) -> bool) -> bool {
    // With one of these the address may go on past where `address` cut it.
    let cut = address.contains(['<', '(', '\\']);
    !is_local(address) && (cut || !known.addresses.contains(address) && !allowed(address))
}

fn rewrite(text: &str, known: &KnownImages, loads: &impl Fn(&str) -> bool) -> String {
    let code = super::code_ranges(text, true, super::Kept::AllCode);
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for range in paragraphs(text) {
        let paragraph = &text[range.clone()];
        if known.paragraphs.contains(paragraph.trim()) {
            continue;
        }
        for edit in edits(paragraph, loads) {
            let (place, with) = match edit {
                Edit::Remove(r) => (r, ""),
                Edit::Escape(i) => (i..i, "\\"),
                Edit::EscapeTag(i) if in_code(&code, range.start + i) => continue,
                Edit::EscapeTag(i) => (i..i, "\\"),
            };
            out.push_str(&text[at..range.start + place.start]);
            out.push_str(with);
            at = range.start + place.end;
        }
    }
    out.push_str(&text[at..]);
    out
}

fn in_code(code: &[Range<usize>], at: usize) -> bool {
    code.iter().any(|r| r.contains(&at))
}

enum Edit {
    /// The `!`s in front of an image.
    Remove(Range<usize>),
    /// The `]` that ends a definition's label.
    Escape(usize),
    /// The `<` of an HTML image, which only an exported file would show.
    EscapeTag(usize),
}

/// The changes to a paragraph, in order.
fn edits(paragraph: &str, loads: &impl Fn(&str) -> bool) -> Vec<Edit> {
    let b = paragraph.as_bytes();
    // Where each `](` leads somewhere that loads: an image whose label
    // can't be read simply could end at any of them.
    let last_loading = paragraph
        .match_indices("](")
        .filter(|(at, _)| loads(address(&paragraph[at + 2..])))
        .map(|(at, _)| at)
        .last();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'!' => {
                let bangs = b[i..].iter().take_while(|&&c| c == b'!').count();
                let open = i + bangs;
                if b.get(open) != Some(&b'[') {
                    i = open;
                    continue;
                }
                if let Some(link) = scan::wikilink_at(&paragraph[open - 1..])
                    && !paragraph[open - 1..open - 1 + link.len].contains('\n')
                {
                    i = open - 1 + link.len;
                    continue;
                }
                // An escaped `!` is text, and so opens no image.
                let first = i + usize::from(escaped(b, i));
                let shows = match label(&paragraph[open + 1..]) {
                    Some(Label::Inline(address)) => loads(address),
                    Some(Label::Footnote) => true,
                    Some(Label::Other) => false,
                    None => last_loading.is_some_and(|at| at > open),
                };
                if shows && first < open {
                    out.push(Edit::Remove(first..open));
                }
                i = open + 1;
            }
            b']' if b.get(i + 1) == Some(&b':') => {
                if !escaped(b, i) && !ends_footnote(paragraph, i) {
                    let address = address(&paragraph[i + 2..]);
                    if !address.is_empty() && loads(address) {
                        out.push(Edit::Escape(i));
                    }
                }
                i += 2;
            }
            b'<' => {
                // HTML reads `<image>` as `<img>`.
                let tag = &b[i + 1..];
                if ["img", "image"].iter().any(|name| {
                    tag.get(..name.len())
                        .is_some_and(|t| t.eq_ignore_ascii_case(name.as_bytes()))
                }) && !escaped(b, i)
                {
                    out.push(Edit::EscapeTag(i));
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    out
}

enum Label<'a> {
    /// `alt](address`
    Inline(&'a str),
    /// `^1]`: a footnote to the app, a definition's name to others.
    Footnote,
    /// `alt]` or `alt][name]`: shows only what a definition names.
    Other,
}

/// What follows `![`, when no part of the label can hide its `]` from one
/// parser and show it to another.
fn label(rest: &str) -> Option<Label<'_>> {
    let end = rest.find(|c| matches!(c, ']' | '[' | '`' | '<' | '\\' | '=' | '%' | '\n'))?;
    let after = rest[end..].strip_prefix(']')?;
    Some(match after.strip_prefix('(') {
        Some(after) => Label::Inline(address(after)),
        None if rest.starts_with('^') => Label::Footnote,
        None => Label::Other,
    })
}

/// The address at the start of `rest`, as written. Line breaks and quote
/// marks may stand before it.
fn address(rest: &str) -> &str {
    let rest = rest.trim_start_matches(|c| matches!(c, ' ' | '\t' | '\r' | '\n' | '>'));
    let end = rest
        .find(|c: char| c.is_ascii_whitespace() || c == ')')
        .unwrap_or(rest.len());
    let word = &rest[..end];
    word.strip_prefix('<')
        .and_then(|w| w.strip_suffix('>'))
        .unwrap_or(word)
}

/// Whether an address surely names a place in the app itself. Backslashes
/// and character references can spell `//` and `:`.
fn is_local(address: &str) -> bool {
    !address.contains("//")
        && address
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '/' | '.' | '-' | '_' | '%' | '#' | '~'))
}

fn escaped(b: &[u8], at: usize) -> bool {
    b[..at].iter().rev().take_while(|&&c| c == b'\\').count() % 2 == 1
}

/// Whether the `]` at `at` ends the label of a footnote's text, `[^1]: …`.
fn ends_footnote(paragraph: &str, at: usize) -> bool {
    paragraph[..at].rfind('[').is_some_and(|open| {
        paragraph[open + 1..at]
            .strip_prefix('^')
            .is_some_and(|name| {
                !name.is_empty() && !name.contains(|c: char| c.is_whitespace() || c == '\\')
            })
    })
}

/// The runs of lines between blank ones. A line of quote marks alone is
/// blank too. No image or definition goes across one.
fn paragraphs(text: &str) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    let mut open: Option<usize> = None;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let blank = line
            .chars()
            .all(|c| matches!(c, ' ' | '\t' | '\r' | '\n' | '>'));
        match (blank, open) {
            (true, Some(start)) => {
                out.push(start..at);
                open = None;
            }
            (false, None) => open = Some(at),
            _ => {}
        }
        at += line.len();
    }
    out.extend(open.map(|start| start..at));
    out
}

/// `text` without anything between two `%%` or in `<!-- -->`, in code or not.
fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        let opens = [("%%", "%%"), ("<!--", "-->")]
            .into_iter()
            .filter_map(|(open, close)| rest.find(open).map(|at| (at, open, close)))
            .min();
        let Some((at, open, close)) = opens else {
            break;
        };
        out.push_str(&rest[..at]);
        let inner = &rest[at + open.len()..];
        rest = inner
            .find(close)
            .map_or("", |end| &inner[end + close.len()..]);
    }
    out.push_str(rest);
    out
}
