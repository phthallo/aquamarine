//! The text of an agent's note write, as the server builds it for a note it
//! can read and a device builds it for an end-to-end encrypted note
//! (`withSection` in `clients/app/src/note_section.ts`, `appended` and
//! `renderTemplate` in `store.ts`, `derivedFields` in `markdown.ts`). The
//! fixtures in `tests/note_write/` pin these against the client.
//! [`log`] adds entries to sections without repeating them; the client runs
//! it through `aquamarine-wasm`.

pub mod journal;
#[cfg(any(feature = "agent", feature = "dates"))]
pub mod log;
pub mod passages;
pub mod table;

/// `body` with `text` after it, a blank line between them unless `text` is
/// rows for the table that ends `body`.
pub fn appended(body: &str, text: &str) -> String {
    let body = body.trim_end();
    let text = text.trim_matches('\n');
    if body.is_empty() {
        return format!("{text}\n");
    }
    let lines: Vec<&str> = body.lines().collect();
    match table::rows_after(&lines, text) {
        Some(rows) => [&[body.to_string()], &rows[..], &[String::new()]]
            .concat()
            .join("\n"),
        None => format!("{body}\n\n{text}\n"),
    }
}

/// A template's body for a note titled `title` on `date`.
pub fn render_template(body: &str, title: &str, date: &str) -> String {
    body.replace("{{date}}", date).replace("{{title}}", title)
}

/// `line` without the up to three spaces of indent a Markdown block may
/// have; `None` when it is indented further, which makes it code.
fn unindented(line: &str) -> Option<&str> {
    let spaces = line.len() - line.trim_start_matches(' ').len();
    (spaces <= 3 && !line[spaces..].starts_with('\t')).then(|| &line[spaces..])
}

/// The level and text of a Markdown ATX heading line.
fn heading(line: &str) -> Option<(usize, &str)> {
    let line = unindented(line)?;
    let level = line.chars().take_while(|c| *c == '#').count();
    let rest = &line[level..];
    ((1..=6).contains(&level) && (rest.is_empty() || rest.starts_with([' ', '\t'])))
        .then(|| (level, rest.trim().trim_end_matches('#').trim_end()))
}

/// The character and length of a code fence's opening line. A backtick
/// fence's info string may not hold a backtick.
fn fence_open(line: &str) -> Option<(char, usize)> {
    let line = unindented(line)?;
    let mark = line.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let length = line.chars().take_while(|c| *c == mark).count();
    let info = &line[length..];
    (length >= 3 && !(mark == '`' && info.contains('`'))).then_some((mark, length))
}

/// Whether `line` closes a fence opened with `length` of `mark`.
fn fence_closes(line: &str, mark: char, length: usize) -> bool {
    let Some(line) = unindented(line) else {
        return false;
    };
    let run = line.chars().take_while(|c| *c == mark).count();
    run >= length && line[run..].trim().is_empty()
}

/// Which lines are inside code fences. A fence that never closes hides
/// nothing, as `headings` reads it.
pub(crate) fn code_lines(lines: &[&str]) -> Vec<bool> {
    let mut code = vec![false; lines.len()];
    let mut i = 0;
    while i < lines.len() {
        if let Some((mark, length)) = fence_open(lines[i])
            && let Some(close) = lines[i + 1..]
                .iter()
                .position(|l| fence_closes(l, mark, length))
        {
            code[i..=i + 1 + close].fill(true);
            i += close + 2;
            continue;
        }
        i += 1;
    }
    code
}

/// The lines a leading YAML frontmatter block takes, closing line included.
fn frontmatter(lines: &[&str]) -> usize {
    if lines.first().map(|l| l.trim_end()) != Some("---") {
        return 0;
    }
    lines[1..]
        .iter()
        .position(|l| matches!(l.trim_end(), "---" | "..."))
        .map_or(0, |at| at + 2)
}

/// The line index, level and text of each heading in `lines`. Lines inside
/// code fences and frontmatter are not headings. A fence that never closes
/// hides nothing, so that a section edit cannot run to the end of the note.
pub fn headings<'a>(lines: &[&'a str]) -> Vec<(usize, usize, &'a str)> {
    let mut found = Vec::new();
    let mut i = frontmatter(lines);
    // For ` and ~, the last line that closes a fence of each length, by
    // length: without it, every fence that never closes reads the whole rest.
    let mut last_close: [Vec<usize>; 2] = Default::default();
    for (at, line) in lines.iter().enumerate().skip(i) {
        for (mark, last) in ['`', '~'].into_iter().zip(&mut last_close) {
            if fence_closes(line, mark, 3) {
                let run = line.trim().len();
                last.resize(last.len().max(run + 1), 0);
                last[run] = at;
            }
        }
    }
    for last in &mut last_close {
        for length in (1..last.len()).rev() {
            last[length - 1] = last[length - 1].max(last[length]);
        }
    }
    while i < lines.len() {
        if let Some((mark, length)) = fence_open(lines[i]) {
            let last = &last_close[usize::from(mark == '~')];
            if last.get(length).is_some_and(|last| *last > i)
                && let Some(close) = lines[i + 1..]
                    .iter()
                    .position(|l| fence_closes(l, mark, length))
            {
                i += close + 2;
                continue;
            }
        } else if let Some((level, title)) = heading(lines[i]) {
            found.push((i, level, title));
        }
        i += 1;
    }
    found
}

/// How many characters of a heading the server's note outline shows before
/// it cuts the heading with "…".
pub const OUTLINE_TITLE_CHARS: usize = 80;

/// Why a heading name names no one section.
#[derive(Debug, PartialEq)]
pub enum NoSection {
    Missing,
    /// The headings that start with a name cut short by the outline.
    Ambiguous(Vec<String>),
}

impl NoSection {
    pub fn message(&self, missing: &str) -> String {
        match self {
            Self::Missing => missing.to_string(),
            Self::Ambiguous(titles) => format!(
                "several headings start with that text; name one in full:\n{}",
                titles.join("\n")
            ),
        }
    }
}

/// The lines of the first section headed `name` (ignoring case): from its
/// heading up to the next heading of the same or a higher level. A name
/// that matches no heading but is the outline's cut of a longer one, ending
/// in "…", matches the one heading that starts with it.
fn section_lines(lines: &[&str], name: &str) -> Result<(usize, usize), NoSection> {
    let name = name.trim().trim_start_matches('#').trim();
    let all = headings(lines);
    let at = match all
        .iter()
        .position(|(_, _, title)| title.eq_ignore_ascii_case(name))
    {
        Some(at) => at,
        None => {
            let start = name
                .strip_suffix('…')
                .filter(|s| s.chars().count() == OUTLINE_TITLE_CHARS)
                .ok_or(NoSection::Missing)?;
            let starts = |title: &str| {
                title
                    .get(..start.len())
                    .is_some_and(|t| t.eq_ignore_ascii_case(start))
            };
            let matches: Vec<usize> = (0..all.len()).filter(|&i| starts(all[i].2)).collect();
            match matches[..] {
                [] => return Err(NoSection::Missing),
                [at] => at,
                _ => {
                    let titles = matches.iter().map(|&i| all[i].2.to_string()).collect();
                    return Err(NoSection::Ambiguous(titles));
                }
            }
        }
    };
    let (start, level, _) = all[at];
    let end = all[at + 1..]
        .iter()
        .find(|(_, l, _)| *l <= level)
        .map_or(lines.len(), |(i, _, _)| *i);
    Ok((start, end))
}

/// `body` with the text under the first heading named `name` replaced by
/// `text`, as `section_lines` bounds it.
pub fn with_section(body: &str, name: &str, text: &str) -> Result<String, NoSection> {
    let lines: Vec<&str> = body.lines().collect();
    let (start, end) = section_lines(&lines, name)?;
    let mut out: Vec<&str> = lines[..=start].to_vec();
    let text = text.trim_matches('\n');
    if !text.is_empty() {
        out.extend(text.lines());
    }
    if end < lines.len() {
        out.push("");
        out.extend(&lines[end..]);
    }
    Ok(out.join("\n") + "\n")
}

/// The first section of `body` headed `name`, heading line included.
pub fn section(body: &str, name: &str) -> Result<String, NoSection> {
    let lines: Vec<&str> = body.lines().collect();
    let (start, end) = section_lines(&lines, name)?;
    Ok(lines[start..end].join("\n").trim_end().to_string() + "\n")
}

/// What a device sends next to a sealed note: the frontmatter `category`
/// and `date`, and the tags of its frontmatter and its text.
#[derive(Debug, PartialEq, Eq)]
pub struct Derived {
    pub category: Option<String>,
    pub date: Option<String>,
    pub tags: Vec<String>,
}

/// `^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)`: the leading frontmatter
/// block, closing line break included.
fn frontmatter_block(text: &str) -> Option<&str> {
    crate::markdown::scan::frontmatter_len(text).map(|len| &text[..len])
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// `properties` in `markdown.ts`: each frontmatter key's value, a list's
/// brackets taken off, the later of two equal keys kept.
fn properties(source: &str) -> Vec<(String, String)> {
    let mut entries: Vec<(String, String)> = Vec::new();
    let Some(block) = frontmatter_block(source) else {
        return entries;
    };
    for line in block.split('\n') {
        if js_trim(line).is_empty() || line.starts_with("---") {
            continue;
        }
        // `^\s+-\s*(.*)$`
        let indent = line.len() - line.trim_start().len();
        let item = (indent > 0)
            .then(|| line[indent..].strip_prefix('-'))
            .flatten()
            .map(str::trim_start);
        if let (Some(item), Some(last)) = (item, entries.last_mut()) {
            let item = js_trim(item);
            if !item.is_empty() {
                last.1 = if last.1.is_empty() {
                    item.to_string()
                } else {
                    format!("{}, {item}", last.1)
                };
            }
            continue;
        }
        let Some(colon) = line.find(':').filter(|&c| c > 0) else {
            continue;
        };
        let key = js_trim(&line[..colon]);
        if key.is_empty() {
            continue;
        }
        entries.push((key.to_string(), js_trim(&line[colon + 1..]).to_string()));
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for (key, value) in entries {
        let value = value
            .strip_prefix('[')
            .and_then(|v| v.strip_suffix(']'))
            .map_or(value.clone(), str::to_string);
        match out.iter_mut().find(|(k, _)| *k == key) {
            Some(slot) => slot.1 = value,
            None => out.push((key, value)),
        }
    }
    out
}

/// One quote taken off each end, as `.replace(/^["']|["']$/g, "")`.
fn unquoted(s: &str) -> &str {
    let s = s.strip_prefix(['"', '\'']).unwrap_or(s);
    s.strip_suffix(['"', '\'']).unwrap_or(s)
}

fn list(value: Option<&str>) -> Vec<String> {
    value
        .unwrap_or("")
        .split(',')
        .map(|s| unquoted(js_trim(s)).to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// The text with code removed, as `/```[\s\S]*?```|`[^`]*`/g` replaced by "".
fn without_code(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        let rest = &text[i..];
        if rest.starts_with("```")
            && let Some(close) = rest[3..].find("```")
        {
            i += 3 + close + 3;
            continue;
        }
        if rest.starts_with('`')
            && let Some(close) = rest[1..].find('`')
        {
            i += 1 + close + 1;
            continue;
        }
        let c = rest.chars().next().unwrap_or_default();
        out.push(c);
        i += c.len_utf8();
    }
    out
}

/// `(?<![\w/&#])#(?=[\w/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_/-]*)` with the
/// `u` flag, where `\w` and `\d` stay ASCII.
fn inline_tags(text: &str) -> Vec<String> {
    let ascii_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let tag_char = |c: char| c.is_alphabetic() || c.is_numeric() || c == '_';
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let before_ok =
            i == 0 || !(ascii_word(chars[i - 1]) || matches!(chars[i - 1], '/' | '&' | '#'));
        if chars[i] != '#' || !before_ok {
            i += 1;
            continue;
        }
        let ahead_ok = chars[i + 1..]
            .iter()
            .take_while(|c| ascii_word(**c) || matches!(c, '/' | '-'))
            .any(|c| c.is_ascii_alphabetic() || *c == '_');
        if !ahead_ok || !chars.get(i + 1).is_some_and(|c| tag_char(*c)) {
            i += 1;
            continue;
        }
        let end = i
            + 1
            + chars[i + 1..]
                .iter()
                .take_while(|c| tag_char(**c) || matches!(c, '/' | '-'))
                .count();
        out.push(chars[i + 1..end].iter().collect());
        i = end;
    }
    out
}

/// `derivedFields` in `markdown.ts`, for the fields a sealed note write
/// sends.
pub fn derived_fields(source: &str) -> Derived {
    let props = properties(source);
    let prop = |key: &str| {
        props
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    };
    let after = frontmatter_block(source).map_or(source, |b| &source[b.len()..]);
    let mut tags: Vec<String> = Vec::new();
    let listed = list(prop("tags").or_else(|| prop("tag")));
    let listed = listed
        .iter()
        .map(|t| t.strip_prefix('#').unwrap_or(t).to_string());
    for tag in listed.chain(inline_tags(&without_code(after))) {
        if !tag.is_empty() && !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    let field = |key: &str| {
        prop(key)
            .map(|v| unquoted(v).to_string())
            .filter(|v| !v.is_empty())
    };
    Derived {
        category: field("category"),
        date: field("date"),
        tags,
    }
}
