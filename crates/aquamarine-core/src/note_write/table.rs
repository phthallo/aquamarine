//! Rows added to a Markdown table. A blank line would end the table, so a
//! row goes on the line right after its last one.

use super::{code_lines, unindented};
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

/// How many columns the table that ends at the last of `lines` has.
fn columns(lines: &[&str]) -> Option<usize> {
    if code_lines(lines).last() != Some(&false) {
        return None;
    }
    let start = lines
        .iter()
        .rposition(|l| l.trim().is_empty())
        .map_or(0, |i| i + 1);
    let block = &lines[start..];
    let under = (1..block.len()).find(|&i| {
        is_delimiter(block[i])
            && block[i - 1].contains('|')
            && cells(block[i - 1]).len() == cells(block[i]).len()
    })?;
    block[under..]
        .iter()
        .all(|l| unindented(l).is_some_and(|l| l.contains('|')))
        .then(|| cells(block[under]).len())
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

/// `text` as it goes on the line after `lines`, when they end in a table
/// and `text` starts with rows for it: each row with the table's number of
/// columns, and a blank line before any other text.
pub fn rows_after(lines: &[&str], text: &str) -> Option<String> {
    let text: Vec<&str> = text.lines().collect();
    let rows = text
        .iter()
        .take_while(|l| unindented(l).is_some_and(|l| l.starts_with('|')))
        .count();
    // With a header of its own, the text is another table.
    if rows == 0 || (rows > 1 && is_delimiter(text[1])) {
        return None;
    }
    let columns = columns(lines)?;
    let mut out: Vec<String> = text[..rows].iter().map(|r| fitted(r, columns)).collect();
    if text.get(rows).is_some_and(|l| !l.trim().is_empty()) {
        out.push(String::new());
    }
    out.extend(text[rows..].iter().map(|l| l.to_string()));
    Some(out.join("\n"))
}
