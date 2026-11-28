//! Column layouts, written with the markers of the Obsidian plugin Advanced
//! Multi Column (`clients/app/src/columns.ts` is the client's copy of these
//! rules):
//!
//! ```text
//! %% col-start %%
//! %% col-break:40 %%
//! left
//! %% col-break:60 %%
//! right
//! %% col-end %%
//! ```
//!
//! A marker is alone on its line and starts at the first character. The
//! number after `col-break:` (or `w:`) is the column's width in percent.
//! Lines between `col-start` and the first `col-break` are not shown.

use std::ops::Range;

/// Brackets the lines [`mark_columns`] writes. It is replaced in a note's
/// text first, and [`columns_html`] accepts only the lines that were
/// written, so a note cannot write one.
pub(crate) const MARK: char = '\u{e000}';

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Start,
    Break,
    End,
}

const BLANKS: [char; 2] = [' ', '\t'];

/// The kind of marker a line is and the text after its colon.
fn marker(line: &str) -> Option<(Kind, &str)> {
    let rest = line.strip_prefix("%%")?;
    let rest = rest.trim_end_matches(BLANKS).strip_suffix("%%")?;
    let rest = rest.trim_matches(BLANKS);
    let (kind, rest) = [
        (Kind::Start, "col-start"),
        (Kind::Break, "col-break"),
        (Kind::End, "col-end"),
    ]
    .into_iter()
    .find_map(|(kind, name)| {
        let head = rest.get(..name.len())?;
        head.eq_ignore_ascii_case(name)
            .then(|| (kind, &rest[name.len()..]))
    })?;
    let rest = rest.trim_start_matches(BLANKS);
    if rest.is_empty() {
        return Some((kind, ""));
    }
    let tokens = rest.strip_prefix(':')?;
    (!tokens.contains('%')).then(|| (kind, tokens.trim()))
}

/// The number a width token (`40`, `w:40`, `12.5`) gives.
fn width_token(token: &str) -> Option<f64> {
    let token = token.trim();
    let number = match token.get(..2) {
        Some(prefix) if prefix.eq_ignore_ascii_case("w:") => &token[2..],
        _ => token,
    };
    let (whole, fraction) = number.split_once('.').unwrap_or((number, "0"));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    (digits(whole) && digits(fraction)).then(|| number.parse::<f64>().ok())?
}

/// The width a `col-break` line asks for, in percent.
fn marker_width(line: &str) -> Option<f64> {
    let (_, tokens) = marker(line)?;
    let width = tokens.split(',').find_map(width_token)?;
    (width > 0.0 && width <= 100.0).then_some(width)
}

/// For publishing, which removes comments: `None` when the comment at
/// `comment` is not a marker line. Otherwise the parts of it to remove, so
/// that the layout is published and nothing else the writer put in the
/// comment is: every token that is not a width.
pub(crate) fn published_marker(text: &str, comment: &Range<usize>) -> Option<Vec<Range<usize>>> {
    let at_line_start = comment.start == 0 || text.as_bytes()[comment.start - 1] == b'\n';
    let line_end = text[comment.end..]
        .find('\n')
        .map_or(text.len(), |i| comment.end + i);
    if !at_line_start || text[comment.clone()].contains('\n') {
        return None;
    }
    let (_, tokens) = marker(&text[comment.start..line_end])?;
    if !text[comment.end..line_end].trim_matches(BLANKS).is_empty() {
        return None;
    }
    let mut removed = Vec::new();
    // A marker without tokens gives an empty string that is not part of `text`.
    if tokens.is_empty() {
        return Some(removed);
    }
    let mut at = tokens.as_ptr() as usize - text.as_ptr() as usize;
    for token in tokens.split(',') {
        if !token.trim().is_empty() && width_token(token).is_none() {
            removed.push(at..at + token.len());
        }
        at += token.len() + 1;
    }
    Some(removed)
}

/// The share of the row each column takes, in percent. Columns without a
/// width split what the others leave, or take the others' average when
/// nothing is left.
fn shares(widths: &[Option<f64>]) -> Vec<f64> {
    let count = widths.len() as f64;
    let set: Vec<f64> = widths.iter().flatten().copied().collect();
    if set.is_empty() {
        return widths.iter().map(|_| 100.0 / count).collect();
    }
    let used: f64 = set.iter().sum();
    let open = widths.len() - set.len();
    let each = if open > 0 && used < 100.0 {
        (100.0 - used) / open as f64
    } else {
        used / set.len() as f64
    };
    let raw: Vec<f64> = widths.iter().map(|w| w.unwrap_or(each)).collect();
    let total: f64 = raw.iter().sum();
    raw.iter().map(|w| w / total * 100.0).collect()
}

/// A share as a whole percent from 1 to 99.
fn width_step(share: f64) -> u32 {
    (share.round() as u32).clamp(1, 99)
}

/// The fence a line opens or closes: its character and length, and whether
/// only blanks follow it.
fn fence(line: &str) -> Option<(u8, usize, bool)> {
    let indent = line.bytes().take_while(|&b| b == b' ').count();
    let rest = &line[indent..];
    let c = *rest.as_bytes().first()?;
    let len = rest.bytes().take_while(|&b| b == c).count();
    (indent <= 3 && matches!(c, b'`' | b'~') && len >= 3)
        .then(|| (c, len, rest[len..].trim().is_empty()))
}

/// The last line of the fenced code block that opens at `at`, or `at`.
fn skip_fence(lines: &[&str], at: usize) -> usize {
    let Some((c, len, _)) = fence(lines[at]) else {
        return at;
    };
    (at + 1..lines.len())
        .find(|&i| {
            fence(lines[i])
                .is_some_and(|(close, close_len, bare)| close == c && close_len >= len && bare)
        })
        .unwrap_or(lines.len() - 1)
}

struct Region {
    start: usize,
    /// The `col-break` lines of this layout, not of a layout nested in it.
    breaks: Vec<usize>,
    end: usize,
}

fn region_from(lines: &[&str], start: usize) -> Option<Region> {
    if marker(lines[start])?.0 != Kind::Start {
        return None;
    }
    let mut breaks = Vec::new();
    let mut depth = 1;
    let mut i = start + 1;
    while i < lines.len() {
        let fenced = skip_fence(lines, i);
        if fenced != i {
            i = fenced + 1;
            continue;
        }
        match marker(lines[i]).map(|m| m.0) {
            Some(Kind::Start) => depth += 1,
            Some(Kind::Break) if depth == 1 => breaks.push(i),
            Some(Kind::End) => {
                depth -= 1;
                if depth == 0 {
                    return Some(Region {
                        start,
                        breaks,
                        end: i,
                    });
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// The outermost layouts in these lines. A layout counts when it is closed
/// and has a column; markers in fenced code are text.
fn regions(lines: &[&str]) -> Vec<Region> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        match region_from(lines, at) {
            Some(region) => {
                at = region.end + 1;
                if !region.breaks.is_empty() {
                    found.push(region);
                }
            }
            None => at = skip_fence(lines, at) + 1,
        }
    }
    found
}

fn mark_lines(lines: &[&str], out: &mut Vec<String>, marks: &mut Vec<String>) {
    let mut at = 0;
    fn mark(out: &mut Vec<String>, marks: &mut Vec<String>, text: &str) {
        out.extend([String::new(), format!("{MARK}{text}{MARK}"), String::new()]);
        marks.push(text.to_string());
    }
    for region in regions(lines) {
        out.extend(lines[at..region.start].iter().map(|l| (*l).to_string()));
        mark(out, marks, "columns");
        let widths: Vec<Option<f64>> = region
            .breaks
            .iter()
            .map(|&line| marker_width(lines[line]))
            .collect();
        let share = shares(&widths);
        for (k, &line) in region.breaks.iter().enumerate() {
            let place = if k == 0 { "first" } else { "next" };
            // Two digits, which is how the stylesheets read the width.
            mark(out, marks, &format!("{place} {:02}", width_step(share[k])));
            let to = region.breaks.get(k + 1).copied().unwrap_or(region.end);
            mark_lines(&lines[line + 1..to], out, marks);
        }
        mark(out, marks, "end");
        at = region.end + 1;
    }
    out.extend(lines[at..].iter().map(|l| (*l).to_string()));
}

/// The text with each layout's marker lines replaced by paragraphs that
/// [`columns_html`] turns into the layout's elements, and what those
/// paragraphs say, in order. `None` when the text has no layout.
pub(crate) fn mark_columns(text: &str) -> Option<(String, Vec<String>)> {
    let lines: Vec<&str> = text.split('\n').collect();
    if regions(&lines).is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(lines.len());
    let mut marks = Vec::new();
    mark_lines(&lines, &mut out, &mut marks);
    Some((out.join("\n"), marks))
}

/// The HTML with the paragraphs of [`mark_columns`] as elements, or `None`
/// when the paragraphs found are not exactly `marks`: one ended up inside a
/// code or HTML block, or the note wrote one with a character reference.
pub(crate) fn columns_html(html: &str, marks: &[String]) -> Option<String> {
    let open = format!("<p>{MARK}");
    let close = format!("{MARK}</p>");
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    let mut found = 0;
    while let Some(at) = rest.find(&open) {
        let inner = &rest[at + open.len()..];
        let Some(len) = inner.find(&close) else { break };
        let what = &inner[..len];
        if marks.get(found).map(String::as_str) != Some(what) {
            return None;
        }
        let written = match what.split_once(' ') {
            None if what == "columns" => "<div class=\"note-columns\">\n".to_string(),
            None if what == "end" => "</div>\n</div>\n".to_string(),
            Some((place @ ("first" | "next"), width))
                if !width.is_empty() && width.bytes().all(|b| b.is_ascii_digit()) =>
            {
                let previous = if place == "next" { "</div>\n" } else { "" };
                format!("{previous}<div class=\"note-column\" data-width=\"{width}\">\n")
            }
            _ => return None,
        };
        out.push_str(&rest[..at]);
        out.push_str(&written);
        found += 1;
        rest = &inner[len + close.len()..];
        rest = rest.strip_prefix('\n').unwrap_or(rest);
    }
    out.push_str(rest);
    (found == marks.len()).then_some(out)
}

fn drop_heads(lines: &[&str], offset: usize, keep: &mut [bool]) {
    for region in regions(lines) {
        keep[offset + region.start + 1..offset + region.breaks[0]].fill(false);
        for (k, &line) in region.breaks.iter().enumerate() {
            let to = region.breaks.get(k + 1).copied().unwrap_or(region.end);
            drop_heads(&lines[line + 1..to], offset + line + 1, keep);
        }
    }
}

/// The text without the lines between a layout's start and its first
/// column, which are not shown.
pub(crate) fn without_heads(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut keep = vec![true; lines.len()];
    drop_heads(&lines, 0, &mut keep);
    let kept: Vec<&str> = lines
        .iter()
        .zip(&keep)
        .filter(|(_, k)| **k)
        .map(|(l, _)| *l)
        .collect();
    kept.join("\n")
}

/// The text without the marker lines outside fenced code.
pub(crate) fn without_markers(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let mut kept = Vec::with_capacity(lines.len());
    let mut i = 0;
    while i < lines.len() {
        let fenced = skip_fence(&lines, i);
        if fenced != i {
            kept.extend_from_slice(&lines[i..=fenced]);
            i = fenced + 1;
            continue;
        }
        if marker(lines[i]).is_none() {
            kept.push(lines[i]);
        }
        i += 1;
    }
    kept.join("\n")
}
