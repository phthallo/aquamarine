//! Live lists: callouts that hold a filter, whose rows only the app fills
//! in, on the member's device. The app's copy of these rules shares the
//! cases in `live_list_cases.json`.
//!
//! ```text
//! > [!list] Due this week
//! > - Tasks
//! > - Not done
//! > - Project: [Craft fair](aquamarine:aquamarine/project-<id>)
//! ```
//!
//! The app reads one only when it is written exactly so. Here lines are
//! enough, with any marks before them: a published page shows neither the
//! heading nor a name, so what only looks like a live list counts as one.

use std::ops::Range;

/// A live list, by its places in [`lines`].
struct Found {
    heading: String,
    lines: Range<usize>,
}

/// A line, with its line break in `at`, how many quotes it is in, and what
/// is after all marks.
struct Line<'t> {
    at: Range<usize>,
    quotes: usize,
    text: &'t str,
}

/// The lines, which `\r` ends too, as in Markdown.
fn lines(text: &str) -> Vec<Line<'_>> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    for i in 0..b.len() {
        let ends = b[i] == b'\n' || (b[i] == b'\r' && b.get(i + 1) != Some(&b'\n'));
        if ends {
            out.push(line(text, from..i + 1));
            from = i + 1;
        }
    }
    if from < b.len() {
        out.push(line(text, from..b.len()));
    }
    out
}

fn line(text: &str, at: Range<usize>) -> Line<'_> {
    let mut rest = text[at.clone()].trim();
    let mut quotes = 0;
    loop {
        let before = rest;
        if let Some(after) = rest.strip_prefix('>') {
            quotes += 1;
            rest = after;
        }
        rest = without_bullet(blanks(rest));
        if rest == before {
            break;
        }
    }
    Line {
        at,
        quotes,
        text: rest,
    }
}

/// `text` from its first visible character on.
fn blanks(text: &str) -> &str {
    text.trim_start_matches(|c: char| {
        c.is_whitespace() || matches!(c, '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}')
    })
}

/// `text` without the mark of a list item, task, heading or footnote.
fn without_bullet(text: &str) -> &str {
    let spaced = |rest: &str| rest.is_empty() || rest.starts_with([' ', '\t', '>']);
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    let mark = [
        text.strip_prefix(['-', '*', '+']),
        text.strip_prefix("[ ]"),
        text.strip_prefix("[x]"),
        text.strip_prefix("[X]"),
        (digits > 0)
            .then(|| text[digits..].strip_prefix(['.', ')']))
            .flatten(),
        text.starts_with('#').then(|| text.trim_start_matches('#')),
        text.strip_prefix("[^")
            .and_then(|note| note.split_once("]:"))
            .map(|(_, rest)| rest),
    ];
    mark.into_iter()
        .flatten()
        .find(|rest| spaced(rest) || text.starts_with("[^"))
        .unwrap_or(text)
}

/// The heading of the callout that `text` starts, when it is of the type
/// "list".
fn heading(text: &str) -> Option<&str> {
    let text = text.trim_start_matches(['*', '_', '\\', '=', '~']);
    let rest = text.strip_prefix('[')?.trim_start_matches(['\\', ' ']);
    let rest = rest.strip_prefix('!')?.trim_start();
    let name = rest.get(..4).filter(|n| n.eq_ignore_ascii_case("list"))?;
    let (kind, heading) = rest[name.len()..].split_once(']')?;
    let kind = kind.trim_end_matches('\\').trim();
    (kind.is_empty() || kind.starts_with('|'))
        .then(|| heading.trim_start_matches(['+', '-']).trim())
}

/// Whether a line is the source of a live list or one of its filters, as
/// the app writes them.
fn known(text: &str) -> bool {
    let link = text.contains("collections/") && text.contains("](");
    let text = text.split("](").next().unwrap_or(text);
    let plain: String = (text.chars())
        .filter(|c| !matches!(c, '*' | '_' | '`' | '~' | '=' | '[' | ']' | '\\'))
        .collect();
    let plain = plain.trim_matches(|c: char| c.is_whitespace() || ".,;-+".contains(c));
    let plain = plain.to_lowercase();
    let labelled = ["project:", "tag:", "folder:", "contains:"];
    if link || labelled.iter().any(|label| plain.starts_with(label)) {
        return true;
    }
    let day = plain.strip_prefix("due ").unwrap_or(&plain);
    let dated = ["", "by ", "from "].iter().any(|lead| {
        let day = day.strip_prefix(lead).unwrap_or_default().as_bytes();
        day.len() >= 10
            && day[4] == b'-'
            && day[7] == b'-'
            && [0, 1, 2, 3, 5, 6, 8, 9]
                .iter()
                .all(|&i| day[i].is_ascii_digit())
    });
    dated
        || matches!(
            day,
            "today" | "tomorrow" | "this week" | "next week" | "this month" | "next month"
        )
        || matches!(
            plain.as_str(),
            "tasks"
                | "notes"
                | "not done"
                | "any status"
                | "unscheduled"
                | "planned"
                | "done"
                | "low and up"
                | "medium and up"
                | "high"
                | "made by agents"
                | "overdue"
                | "overdue by due date"
        )
}

/// Whether a line right below one that is in more quotes starts a block of
/// its own. Any other goes on with the paragraph in those quotes.
fn starts_block(line: &str) -> bool {
    let mut rest = line;
    while let Some(quoted) = rest.trim_start().strip_prefix('>') {
        rest = quoted;
    }
    let text = rest.trim_start();
    let indent = &rest[..rest.len() - text.len()];
    if indent.len() >= 4 || indent.contains('\t') {
        return false;
    }
    let rule = ['-', '*', '_'].iter().any(|&mark| {
        text.matches(mark).count() >= 3 && text.chars().all(|c| c == mark || c.is_whitespace())
    });
    rule || ["```", "~~~", "%%"]
        .iter()
        .any(|mark| text.starts_with(mark))
        || without_bullet(text) != text
}

/// The live lists in these lines of `text`, outside its frontmatter and the
/// sorted ranges `code`.
fn find(text: &str, lines: &[Line], code: &[Range<usize>]) -> Vec<Found> {
    let frontmatter = super::scan::frontmatter_len(text).unwrap_or(0);
    let skipped = |line: &Line| {
        let next = code.partition_point(|r| r.end <= line.at.start);
        line.at.start < frontmatter || code.get(next).is_some_and(|r| r.start <= line.at.start)
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let first = &lines[i];
        let Some(title) = heading(first.text).filter(|_| !skipped(first)) else {
            i += 1;
            continue;
        };
        let below = |line: &Line| {
            (first.quotes == 0 && line.quotes > 0) || starts_block(&text[line.at.clone()])
        };
        let mut end = i + 1;
        let (mut sure, mut other) = (false, false);
        while let Some(line) = lines.get(end) {
            let quoted = first.quotes > 0 && line.quotes >= first.quotes;
            if !quoted && line.text.is_empty() {
                // Its lines can be split from its heading by blank ones.
                let next = lines[end..].iter().position(|l| !l.text.is_empty());
                match next.filter(|&n| !sure && !other && known(lines[end + n].text)) {
                    Some(n) => end += n,
                    None => break,
                }
                continue;
            }
            let known = known(line.text);
            if !quoted && (skipped(line) || !known && below(line)) {
                break;
            }
            sure |= known;
            other |= !known && !line.text.is_empty();
            end += 1;
        }
        // One with other text is the member's own callout. One with none has
        // lost its lines, or outside a quote only names the type.
        if sure || (!other && first.quotes > 0) {
            out.push(Found {
                heading: title.to_string(),
                lines: i..end,
            });
            i = end;
        } else {
            // A callout in this one has no line of a live list either, but
            // for the last, which can go on below.
            let last = (i + 1..end).rfind(|&k| heading(lines[k].text).is_some());
            i = last.unwrap_or(end);
        }
    }
    out
}

/// The headings of the live lists in `text` outside `code`.
pub(crate) fn headings(text: &str, code: &[Range<usize>]) -> Vec<String> {
    let found = find(text, &lines(text), code);
    found.into_iter().map(|list| list.heading).collect()
}

/// `text` without its live lists outside `code`, or `None` when it has none.
/// The text around one is as it was before the list was put there.
pub(crate) fn without(text: &str, code: &[Range<usize>]) -> Option<String> {
    let lines = lines(text);
    let found = find(text, &lines, code);
    if found.is_empty() {
        return None;
    }
    let blank = |line: &&Line| line.text.is_empty();
    let empty = Line {
        at: 0..0,
        quotes: 0,
        text: "",
    };
    let mut kept: Vec<&Line> = Vec::with_capacity(lines.len());
    let mut at = 0;
    for list in found {
        kept.extend(&lines[at..list.lines.start]);
        at = list.lines.end;
        let after = lines[at..].iter().take_while(blank).count();
        if at + after == lines.len() {
            // At the end, the blank lines before it go too.
            kept.truncate(kept.iter().rposition(|l| !blank(l)).map_or(0, |k| k + 1));
            at = lines.len();
            break;
        }
        match kept.last() {
            None => at += after,
            Some(before) if blank(before) => {
                let same = |line: &&Line| line.quotes == before.quotes;
                at += lines[at..at + after].iter().take_while(same).count();
            }
            // Two paragraphs stay two, and "---" makes no heading.
            Some(_) if after == 0 => kept.push(&empty),
            Some(_) => {}
        }
    }
    let ends = at == lines.len() && !text.ends_with(['\n', '\r']);
    kept.extend(&lines[at..]);
    let copy = |line: &&Line| match line.at.is_empty() {
        true => "\n",
        false => &text[line.at.clone()],
    };
    let mut out: String = kept.iter().map(copy).collect();
    if ends {
        out.truncate(out.trim_end_matches(['\n', '\r']).len());
    }
    Some(out)
}

/// `text` with the tag of its live lists' "Tag:" lines, where `is` holds for
/// it, renamed to `new`. `None` when there is none.
pub fn retagged(text: &str, is: impl Fn(&str) -> bool, new: &str) -> Option<String> {
    let mut out = String::new();
    let mut at = 0;
    if !opens(text) {
        return None;
    }
    let lines = lines(text);
    let code = super::code_ranges(text, true, super::Kept::Published);
    let found = find(text, &lines, &code).into_iter();
    for line in found.flat_map(|list| &lines[list.lines]) {
        let raw = text[line.at.clone()].trim_end();
        let label = raw.len() - line.text.len();
        let Some(name) = raw[label..].strip_prefix("Tag:").map(str::trim_start) else {
            continue;
        };
        if is(name) {
            out.push_str(&text[at..line.at.start + raw.len() - name.len()]);
            out.push_str(new);
            at = line.at.start + raw.len();
        }
    }
    (at > 0).then(|| out + &text[at..])
}

/// Whether `text` has a live list.
pub fn any(text: &str) -> bool {
    let code = |text| super::code_ranges(text, true, super::Kept::Published);
    opens(text) && !find(text, &lines(text), &code(text)).is_empty()
}

/// Whether a line of `text` can start a live list, without reading its code.
pub(crate) fn opens(text: &str) -> bool {
    (lines(text).iter()).any(|line| heading(line.text).is_some())
}

#[cfg(test)]
mod tests {
    use crate::markdown::publish;

    #[derive(serde::Deserialize)]
    struct Case {
        name: String,
        source: String,
        /// What is published; absent when it is the source.
        published: Option<String>,
        /// The headings the publish check names.
        #[serde(default)]
        left_out: Vec<String>,
    }

    #[test]
    fn publishing_leaves_out_every_live_list() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("live_list_cases.json")).unwrap();
        for Case {
            name,
            source,
            published,
            left_out,
        } in cases
        {
            let published = published.as_deref().unwrap_or(&source);
            assert_eq!(publish::snapshot(&source), published, "{name}");
            assert_eq!(publish::live_list_headings(&source), left_out, "{name}");
            // A page published by an older version, and one published again.
            assert_eq!(publish::snapshot(published), published, "{name}");
            if !source.contains("%%") {
                assert_eq!(
                    publish::without_live_lists(source.clone()),
                    published,
                    "{name}"
                );
            }
        }
    }

    #[test]
    fn a_long_note_of_openings_is_read_in_one_pass() {
        let note = "> [!list] a\n> eggs\n".repeat(50_000);
        assert_eq!(publish::snapshot(&note), note);
    }

    #[test]
    fn a_renamed_tag_changes_only_in_a_live_list() {
        let list = |tag: &str| {
            format!(
                "Tag: garden\n\n- > [!list] Garden\r\n  > - Tasks\r\n  > - Tag: {tag}\r\n\nTag: garden\n"
            )
        };
        let is = |name: &str| name.eq_ignore_ascii_case("garden");
        assert_eq!(
            super::retagged(&list("Garden"), is, "plot"),
            Some(list("plot"))
        );
        assert_eq!(super::retagged(&list("kitchen"), is, "plot"), None);
        assert_eq!(
            super::retagged("> [!list] Food\n> - eggs\n> - Beans: garden", is, "plot"),
            None
        );
    }
}
