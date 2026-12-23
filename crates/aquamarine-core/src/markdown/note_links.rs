//! Markdown links to notes' files, `[text](Folder/Note%20name.md)`, as
//! Obsidian writes them with wikilinks turned off. The app's
//! `note_links.ts` reads and writes them by the same rules.
//!
//! A note's file is named after its title with `\ / : * ? " < > |` turned
//! into `-`, so a link names the note by that file name. A second note of
//! the same name is written "Title (2).md"; resolvers try the name as
//! written before the name without the " (2)".

use std::ops::Range;

use super::{WikiLink, date_links, parse, scan};

/// The name of the note a relative link to a `.md` file names, as written
/// in the file name and without ".md", or `None` for any other address.
pub fn note_path_title(href: &str) -> Option<String> {
    let first = href.chars().next()?;
    if matches!(first, '#' | '/' | '?' | '\\') || has_scheme(href) {
        return None;
    }
    let path = &href[..href.find(['?', '#']).unwrap_or(href.len())];
    let name = percent_decode(&path[path.rfind('/').map_or(0, |i| i + 1)..])?;
    let stem_len = name.len().checked_sub(3)?;
    (stem_len > 0
        && name.is_char_boundary(stem_len)
        && name[stem_len..].eq_ignore_ascii_case(".md"))
    .then(|| name[..stem_len].to_string())
}

/// `^[a-z][a-z\d+.-]*:` without regard to case.
fn has_scheme(href: &str) -> bool {
    let Some((scheme, _)) = href.split_once(':') else {
        return false;
    };
    scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
}

/// `decodeURIComponent`: `None` for a broken escape or bytes that are not
/// UTF-8.
pub fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The file name a note's title gets in the app's workspace folder
/// (`fileName` in note_links.ts): a leading dot would hide the file.
pub fn file_name(title: &str) -> String {
    let replaced: String = title
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let name = scan::strip(&replaced);
    if name.chars().all(|c| c == '.') {
        "Untitled".into()
    } else if let Some(rest) = name.strip_prefix('.') {
        format!("-{rest}")
    } else {
        name.into()
    }
}

/// The name without a trailing " (N)", which the workspace folder adds to a
/// second note of the same name.
pub fn without_copy_number(name: &str) -> Option<&str> {
    let rest = name.strip_suffix(')')?;
    let open = rest.rfind(" (")?;
    let digits = &rest[open + 2..];
    (!digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())).then(|| &name[..open])
}

/// A path segment as a link address: spaces and the characters that would
/// end or change the address are percent-encoded.
pub fn encode_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for c in segment.chars() {
        if c.is_control()
            || matches!(
                c,
                ' ' | '%'
                    | '('
                    | ')'
                    | '#'
                    | '?'
                    | '<'
                    | '>'
                    | '['
                    | ']'
                    | '\\'
                    | '^'
                    | '`'
                    | '{'
                    | '}'
                    | '|'
                    | '"'
            )
        {
            let mut buf = [0; 4];
            for byte in c.encode_utf8(&mut buf).bytes() {
                out.push_str(&format!("%{byte:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Link text with the characters that would end it or start markup
/// escaped.
pub fn escape_label(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '[' | ']' | '\\' | '|' | '`') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// `[text](path)` to the note whose folder path, root first, ends in its
/// title: `["Trips", "Japan 2026"]` writes `Trips/Japan%202026.md`.
pub fn note_link(text: &str, folders: &[&str], title: &str) -> String {
    let mut href: Vec<String> = folders
        .iter()
        .map(|f| encode_segment(&file_name(f)))
        .collect();
    href.push(encode_segment(&format!("{}.md", file_name(title))));
    format!("[{}]({})", escape_label(text), href.join("/"))
}

/// A Markdown link or image at the start of `text` whose address names a
/// note's file: its length, the label as written and the note's name.
/// `![text](Note.md)` embeds the note.
pub(crate) fn note_link_at(text: &str) -> Option<NoteLinkAt> {
    let embed = text.starts_with("![");
    let at = usize::from(embed);
    let (len, label, title) = link_at(&text[at..])?;
    Some(NoteLinkAt {
        len: at + len,
        label: at + label.start..at + label.end,
        title,
        embed,
    })
}

pub(crate) struct NoteLinkAt {
    pub(crate) len: usize,
    pub(crate) label: Range<usize>,
    pub(crate) title: String,
    pub(crate) embed: bool,
}

fn link_at(text: &str) -> Option<(usize, Range<usize>, String)> {
    let b = text.as_bytes();
    if b.first() != Some(&b'[') {
        return None;
    }
    let close = scan::label_end(b);
    if b.get(close) != Some(&b']') || b.get(close + 1) != Some(&b'(') {
        return None;
    }
    // An address and title are read for at most 4 KB, so text full of
    // unclosed links is read once.
    let b = &b[..b.len().min(close + 4096)];
    let upto = |from: usize, stop: &[u8]| {
        b[from..]
            .iter()
            .position(|c| stop.contains(c))
            .map(|p| from + p)
    };
    let mut i = close + 2;
    while b.get(i) == Some(&b' ') {
        i += 1;
    }
    let dest = if b.get(i) == Some(&b'<') {
        // CommonMark: no `<` inside, so an unclosed `<` ends at the next one.
        let end = upto(i + 1, b"<>\n")?;
        if b[end] != b'>' {
            return None;
        }
        let dest = i + 1..end;
        i = end + 1;
        dest
    } else {
        // Parentheses may be in the address in balanced pairs, as Obsidian
        // writes "Report%20(2).md".
        let start = i;
        let mut depth = 0;
        while i < b.len() && !matches!(b[i], b' ' | b'\t' | b'\n') {
            match b[i] {
                b'(' => depth += 1,
                b')' if depth == 0 => break,
                b')' => depth -= 1,
                _ => {}
            }
            i += 1;
        }
        if depth != 0 {
            return None;
        }
        start..i
    };
    while b.get(i) == Some(&b' ') {
        i += 1;
    }
    if b.get(i) == Some(&b'"') {
        i = upto(i + 1, b"\"\n")?;
        if b[i] != b'"' {
            return None;
        }
        i += 1;
        while b.get(i) == Some(&b' ') {
            i += 1;
        }
    }
    if b.get(i) != Some(&b')') {
        return None;
    }
    let title = note_path_title(&text[dest])?;
    Some((i + 1, 1..close, title))
}

impl NoteLinkAt {
    /// The link, found at `at` in `text`, as a [`WikiLink`] whose alias is
    /// the label, unescaped.
    pub(crate) fn wikilink(self, text: &str, at: usize) -> WikiLink {
        WikiLink {
            range: at..at + self.len,
            embed: self.embed,
            title: scan::strip(&self.title).to_string(),
            alias: Some(super::unescape(
                &text[at + self.label.start..at + self.label.end],
            )),
        }
    }
}

/// The note links of `text` outside `skip`, in order.
pub(crate) fn note_links_outside(text: &str, skip: &[Range<usize>]) -> Vec<WikiLink> {
    let mut misses = scan::Misses::default();
    scan::scan(text, skip, |s, at| {
        misses
            .note_link(s, at, || note_link_at(s))
            .map(|found| (found.len, found))
    })
    .into_iter()
    .map(|(r, found)| found.wikilink(text, r.start))
    .collect()
}

/// `source` with each `[[Title]]` and `[[Title|words]]` outside code,
/// comments and frontmatter written as a Markdown link, `[words](path)`.
/// `folders` gives the folders a title's note is in, root first, or `None`
/// for a title no note has, whose link goes to the top level. Embeds, links
/// to headings and links to files stay as written, and so does each line
/// `kept` names.
pub fn wikilinks_to_markdown(
    source: &str,
    folders: impl Fn(&str) -> Option<Vec<String>>,
    kept: impl Fn(&str) -> bool,
) -> String {
    let fm = scan::frontmatter_len(source).unwrap_or(0);
    let mut out = String::with_capacity(source.len());
    let mut at = 0;
    for link in parse(source).wikilinks() {
        if link.embed || link.range.start < fm || super::publish::names_file(&link.title) {
            continue;
        }
        let inner = &source[link.range.start + 2..link.range.end];
        if inner[..inner.find(['|', ']']).unwrap_or(inner.len())].contains('#') {
            continue;
        }
        let line_start = source[..link.range.start].rfind('\n').map_or(0, |i| i + 1);
        let line_end = source[link.range.end..]
            .find('\n')
            .map_or(source.len(), |i| link.range.end + i);
        if kept(&source[line_start..line_end]) {
            continue;
        }
        let text = link.text();
        let path = folders(&link.title).unwrap_or_default();
        let path: Vec<&str> = path.iter().map(String::as_str).collect();
        out.push_str(&source[at..link.range.start]);
        out.push_str(&note_link(text, &path, &link.title));
        at = link.range.end;
    }
    out.push_str(&source[at..]);
    out
}

/// What a link to a daily note reads as on a published page: its day in
/// the owner's `date_format`, with the year. `None` for a title that is not
/// a day.
pub fn day_label(title: &str, date_format: &str) -> Option<String> {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let (y, m, d) = date_links::iso_day(title.trim())?;
    let month = MONTHS[m as usize - 1];
    Some(match date_format {
        "month_day" => format!("{month} {d} {y}"),
        "dmy" => format!("{d:02}/{m:02}/{y}"),
        "mdy" => format!("{m:02}/{d:02}/{y}"),
        "iso" => format!("{y}-{m:02}-{d:02}"),
        _ => format!("{d} {month} {y}"),
    })
}
