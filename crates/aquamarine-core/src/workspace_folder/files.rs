//! How notes are named and written as files, as the server's Markdown
//! export names them (docs/behaviour/workspace-folder/workspace-folder.md,
//! "Notes to files").
use std::collections::{BTreeMap, BTreeSet};

use crate::markdown;
use crate::store::NotePage;

/// Where the folder records what the app last wrote. Hidden, so never a
/// note.
pub const INDEX: &str = ".aquamarine/index.json";
/// The task lists keep these paths; they are never notes.
pub(crate) const TASK_LISTS: [&str; 3] = ["Tasks/Inbox.md", "Tasks/Planned.md", "Tasks/Done.md"];
/// Parents followed up from a note, so a loop in the tree still ends.
const MAX_DEPTH: usize = 50;

/// A title as a file name: `\ / : * ? " < > |` become `-`, and a blank
/// title, or one of only dots ("." or ".." on disk), is "Untitled". A
/// leading dot becomes `-` too.
pub fn file_name(title: &str) -> String {
    let name: String = title
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c => c,
        })
        .collect();
    let name = js_trim(&name);
    if name.chars().all(|c| c == '.') {
        "Untitled".into()
    } else if let Some(rest) = name.strip_prefix('.') {
        // A hidden file is skipped when the folder is read.
        format!("-{rest}")
    } else {
        name.to_string()
    }
}

/// "Parent/Title.md": the titles of the page's folders and parent notes,
/// then its own. Sections are not part of the path. A path already in
/// `taken` (lowercased, since disks may ignore case) gets " (2)", " (3)"
/// before ".md"; the path handed out is added to `taken`.
pub fn page_path(
    page: &NotePage,
    pages: &BTreeMap<String, NotePage>,
    taken: &mut BTreeSet<String>,
) -> String {
    let base = tree_path(page, pages);
    let mut path = format!("{base}.md");
    let mut n = 1;
    while taken.contains(&path.to_lowercase()) {
        n += 1;
        path = format!("{base} ({n}).md");
    }
    taken.insert(path.to_lowercase());
    path
}

/// The page's path without ".md" and without a count.
pub fn tree_path(page: &NotePage, pages: &BTreeMap<String, NotePage>) -> String {
    let mut parts = Vec::new();
    let mut at = Some(page);
    while let Some(p) = at {
        if parts.len() > MAX_DEPTH {
            break;
        }
        if p.fields.kind != "section" {
            parts.push(file_name(p.title().unwrap_or_default()));
        }
        at = p.fields.parent_id.as_ref().and_then(|id| pages.get(id));
    }
    parts.reverse();
    parts.join("/")
}

/// The note as written to its file: its body when that has frontmatter,
/// else the body under frontmatter made from the page's tags, icon,
/// category, date and updated day. `None` while the body is not on this
/// device.
pub fn page_markdown(page: &NotePage) -> Option<String> {
    let body = page.body()?;
    if markdown::parse(body).frontmatter().is_some() {
        return Some(body.to_string());
    }
    let f = &page.fields;
    let mut lines = Vec::new();
    if !f.tags.is_empty() {
        lines.push("tags:".to_string());
        lines.extend(f.tags.iter().map(|t| format!("  - {t}")));
    }
    if let Some(icon) = &f.icon {
        lines.push(format!("icon: {icon}"));
    }
    if let Some(category) = &f.category {
        lines.push(format!("category: {category}"));
    }
    if let Some(date) = &f.date {
        lines.push(format!("date: {date}"));
    }
    if !f.updated_at.is_empty() {
        let day: String = f.updated_at.chars().take(10).collect();
        lines.push(format!("updated: {day}"));
    }
    Some(if lines.is_empty() {
        body.to_string()
    } else {
        format!("---\n{}\n---\n{body}", lines.join("\n"))
    })
}

/// The title a file stands for: its name without ".md" and without a
/// trailing " (N)".
pub fn title_from_path(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let name = name.strip_suffix(".md").unwrap_or(name);
    strip_count(name).to_string()
}

fn strip_count(name: &str) -> &str {
    if let Some(open) = name.rfind(" (")
        && let Some(digits) = name[open + 2..].strip_suffix(')')
        && !digits.is_empty()
        && digits.bytes().all(|b| b.is_ascii_digit())
    {
        return &name[..open];
    }
    name
}

/// The directory of a path, "" at the top.
pub(super) fn dir_of(path: &str) -> &str {
    path.rfind('/').map_or("", |i| &path[..i])
}

/// A Markdown file that is a note: not hidden, and not a task list.
pub fn is_note_path(path: &str) -> bool {
    path.ends_with(".md")
        && !path.split('/').any(|part| part.starts_with('.'))
        && !TASK_LISTS.contains(&path)
}

/// The hash the index keeps of what was written. It is the earlier
/// client's (`hash` in vault.ts), over UTF-16 code units, so a folder that
/// app wrote is read without every note looking changed.
pub fn hash(text: &str) -> String {
    let mut h: u32 = 5381;
    for unit in text.encode_utf16() {
        h = h.wrapping_mul(33) ^ u32::from(unit);
    }
    base36(h)
}

fn base36(mut n: u32) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).expect("base 36 digits are ASCII")
}

/// JavaScript's `String#trim`, which the earlier client named files with.
pub(crate) fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}
