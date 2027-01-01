//! Rows added to a Markdown table. A blank line would end the table, so a
//! row goes on the line right after its last one.

use super::{fence_closes, fence_open};
use crate::markdown::scan::wikilink_at;

/// The cells of a table line, split at each `|` without a backslash.
fn cells(line: &str) -> Vec<&str> {
    let line = line.trim();
    let line = line.strip_prefix('|').unwrap_or(line);
    let mut out = Vec::new();
    let (mut start, mut escaped) = (0, false);
    for (i, c) in line.char_indices() {
        if c == '|' && !escaped {
            out.push(line[start..i].trim());
            start = i + 1;
        }
        escaped = c == '\\';
    }
    if !line[start..].trim().is_empty() {
        out.push(line[start..].trim());
    }
    out
}

/// Whether `line` is the one under a table's header, such as `| --- | :-: |`.
fn is_delimiter(line: &str) -> bool {
    let dashes = |cell: &&str| {
        let cell = cell.strip_prefix(':').unwrap_or(cell);
        let cell = cell.strip_suffix(':').unwrap_or(cell);
        !cell.is_empty() && cell.chars().all(|c| c == '-')
    };
    let cells = cells(line);
    line.contains('|') && !cells.is_empty() && cells.iter().all(dashes)
}

/// The column that the text of `line` starts in.
fn indent(line: &str) -> usize {
    line.chars()
        .take_while(|c| matches!(c, ' ' | '\t'))
        .fold(0, |at, c| if c == '\t' { at / 4 * 4 + 4 } else { at + 1 })
}

/// The column and the text that a list item starting on `line` holds.
fn item(line: &str) -> Option<(usize, &str)> {
    let text = line.trim_start();
    let digits = text.chars().take_while(char::is_ascii_digit).count();
    let marker = match text[digits..].chars().next()? {
        '-' | '*' | '+' if digits == 0 => 1,
        '.' | ')' if (1..=9).contains(&digits) => digits + 1,
        _ => return None,
    };
    let rest = &text[marker..];
    let held = rest.trim_start();
    let gap = match indent(rest) {
        gap @ 1..=4 if !held.is_empty() => gap,
        0 if !held.is_empty() => return None,
        _ => 1,
    };
    Some((indent(line) + marker + gap, held))
}

/// The column where the text of the list item starts that holds a line in
/// column `at` below `above`; 0 outside a list.
fn list_indent(above: &[&str], mut at: usize) -> usize {
    for line in above.iter().rev().filter(|l| !l.trim().is_empty()) {
        if at == 0 {
            break;
        }
        match item(line) {
            Some((column, _)) if column <= at => return column,
            _ => at = at.min(indent(line)),
        }
    }
    0
}

/// Whether the last of `lines` is in a code fence, or ends one. One that is
/// still open there counts, whatever follows.
fn in_code(lines: &[&str]) -> bool {
    let mut open: Option<(char, usize, usize)> = None;
    let mut code = false;
    for (i, line) in lines.iter().enumerate() {
        let at = indent(line);
        if let Some((mark, length, column)) = open {
            code = true;
            // Text left of the list item that holds the fence ends it.
            if line.trim().is_empty() || at >= column {
                if at <= column + 3 && fence_closes(line.trim_start(), mark, length) {
                    open = None;
                }
                continue;
            }
        }
        let (at, text) = item(line).unwrap_or((at, line.trim_start()));
        open = fence_open(text).and_then(|(mark, length)| {
            let column = list_indent(&lines[..=i], at);
            (at <= column + 3).then_some((mark, length, column))
        });
        code = open.is_some();
    }
    code
}

/// The table that ends at the last of some lines.
struct Table<'a> {
    header: Vec<&'a str>,
    /// The white space before its rows.
    indent: &'a str,
}

fn table<'a>(lines: &[&'a str]) -> Option<Table<'a>> {
    if in_code(lines) {
        return None;
    }
    let start = lines
        .iter()
        .rposition(|l| l.trim().is_empty())
        .map_or(0, |i| i + 1);
    let header = |i: usize| cells(item(lines[i]).map_or(lines[i], |(_, text)| text));
    let under = (start + 1..lines.len()).find(|&i| {
        is_delimiter(lines[i])
            && lines[i - 1].contains('|')
            && header(i - 1).len() == cells(lines[i]).len()
    })?;
    let column = list_indent(&lines[..under], indent(lines[under]));
    let inside = |line: &str| (column..=column + 3).contains(&indent(line));
    let whole = inside(lines[under])
        && lines[under + 1..]
            .iter()
            .all(|l| inside(l) && l.contains('|') && item(l).is_none());
    let row = lines[under];
    whole.then(|| Table {
        header: header(under - 1),
        indent: &row[..row.len() - row.trim_start().len()],
    })
}

/// The last line of the table that line `at` is in, if it is in one.
pub fn end(lines: &[&str], at: usize) -> usize {
    let more = lines[at + 1..]
        .iter()
        .take_while(|l| l.contains('|') && item(l).is_none());
    at + more.count()
}

/// `row` with a backslash before the bar of each `[[Note|words]]`, which
/// would end the cell.
fn escaped_links(row: &str) -> String {
    let mut out = String::with_capacity(row.len());
    let mut at = 0;
    while let Some(open) = row[at..].find("[[").map(|i| at + i) {
        let link = wikilink_at(&row[open..]);
        let end = open + link.as_ref().map_or(2, |l| l.len);
        let bar = link
            .and_then(|l| l.alias)
            .map(|alias| open + alias.start - 1);
        match bar.filter(|&bar| !row[..bar].ends_with('\\')) {
            Some(bar) => {
                out.push_str(&row[at..bar]);
                out.push('\\');
                out.push_str(&row[bar..end]);
            }
            None => out.push_str(&row[at..end]),
        }
        at = end;
    }
    out + &row[at..]
}

/// `row` with `columns` cells. The text of a cell too many stays, in the
/// last column, because a reader of the table would not see it otherwise.
fn fitted(row: &str, columns: usize) -> String {
    let row = &escaped_links(row);
    let mut found = cells(row);
    if found.len() == columns {
        return row.trim().to_string();
    }
    while found.len() > columns && found.last().is_some_and(|c| c.is_empty()) {
        found.pop();
    }
    let last = (found.len() > columns).then(|| found.split_off(columns - 1).join(" \\| "));
    found.extend(last.as_deref());
    found.resize(columns, "");
    let mut out = String::from("|");
    for cell in found {
        if !cell.is_empty() {
            out.push(' ');
            out.push_str(cell);
        }
        out.push_str(" |");
    }
    out
}

/// The lines of `text` as they go right after `lines`, when those end in a
/// table and `text` starts with rows for it: each row with the table's indent
/// and number of columns, without the table's header where `text` repeats it,
/// and a blank line before any other text.
pub fn rows_after(lines: &[&str], text: &str) -> Option<Vec<String>> {
    let text: Vec<&str> = text.lines().collect();
    let rows = text
        .iter()
        .take_while(|l| l.trim_start().starts_with('|'))
        .count();
    if rows == 0 {
        return None;
    }
    let Table { header, indent } = table(lines)?;
    let fitted = |row: &str| fitted(row, header.len());
    let delimited = rows > 1 && is_delimiter(text[1]);
    let first = match cells(&fitted(text[0])) == header {
        true => 1 + usize::from(delimited),
        // With a header of its own, the text is another table.
        false if delimited => return None,
        false => 0,
    };
    let mut out: Vec<String> = text[first..rows]
        .iter()
        .map(|row| format!("{indent}{}", fitted(row)))
        .collect();
    if text.get(rows).is_some_and(|l| !l.trim().is_empty()) {
        out.push(String::new());
    }
    out.extend(text[rows..].iter().map(|l| l.to_string()));
    Some(out)
}
