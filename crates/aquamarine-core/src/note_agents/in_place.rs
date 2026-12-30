//! The text rules of an agent asked in place (G38): which lines of a note
//! its selection holds, what the agent is told of them, and what a change it
//! proposes makes of the note. The server runs them for notes it can read
//! (`routes/ai/workspace/in_place.rs`), and the member's app on sealed notes
//! (in the wasm build).
use super::passes::{REPLACE_LINE, replace_line};
use crate::note_write::table::rows_after;

/// Adds new text below a line.
pub const INSERT_AFTER: &str = "notes_insert_after";
/// The most characters of the member's ask.
pub const ASK_CHARS: usize = 500;
/// The most characters of the note an ask sends to the model.
pub const SELECTION_CHARS: usize = 8_000;
/// The most characters of the text a change adds.
pub const TEXT_CHARS: usize = 4_000;

/// What follows the workflow's instructions in the run's prompt: the note's
/// `title` and `id`, the member's `ask` and the selected `lines`.
pub fn prompt(title: &str, id: &str, ask: Option<&str>, lines: &str) -> String {
    let ask = match ask {
        Some(ask) => format!("They ask:\n<ask>\n{}\n</ask>\n", ask.replace("</", "< /")),
        None => "They asked without saying more: do what your instructions say for this \
                 text.\n"
            .to_string(),
    };
    format!(
        "\n\nThe person selected these lines of the note \"{}\" (id {id}) and asked you about \
         them. {ask}<selection>\n{}\n</selection>\nAnswer only with changes to these lines: \
         {REPLACE_LINE} to rewrite one of them (give `line` exactly as above), or \
         {INSERT_AFTER} to add new text below one of them. Each change waits for the person \
         beside the line. Change nothing else.",
        title.replace('"', "'"),
        lines.replace("</selection>", "< /selection>")
    )
}

/// What the change `tool` of `line`, one of the selected `lines`, to or
/// with `text` leaves of `body`, or why it can't be made.
pub fn changed(
    body: &str,
    lines: &str,
    tool: &str,
    (line, text): (&str, &str),
) -> Result<String, &'static str> {
    if !lines
        .split('\n')
        .any(|l| l.strip_suffix('\r').unwrap_or(l) == line)
    {
        return Err("Change only the selected lines, each given exactly as the note has it.");
    }
    if tool == INSERT_AFTER && text.chars().count() > TEXT_CHARS {
        return Err("Text is too long (maximum is 4000 characters).");
    }
    match tool {
        REPLACE_LINE => replace_line(body, line, text),
        INSERT_AFTER => insert_after(body, line, text),
        _ => Err("Answer only with changes to the selected lines."),
    }
}

/// The blocks of a Markdown body as the app's change marks count them
/// (`editor/marks.ts` `blocks`): paragraphs, headings, lists, quotes and
/// fenced code, after the frontmatter. Each is its first and last line,
/// counted in `body`.
pub fn blocks(body: &str) -> Vec<(usize, usize)> {
    let lines: Vec<&str> = body.split('\n').collect();
    let mut start = 0;
    if lines.first().is_some_and(|l| l.trim_end() == "---")
        && let Some(end) = lines.iter().skip(1).position(|l| l.trim_end() == "---")
    {
        start = end + 2;
    }
    let mut out = Vec::new();
    let mut current: Option<(usize, usize)> = None;
    let mut fence: Option<&str> = None;
    for (i, line) in lines.iter().enumerate().skip(start) {
        let trimmed = line.trim_start();
        let open = ["```", "~~~"].into_iter().find(|f| trimmed.starts_with(f));
        if let Some(f) = fence {
            current = current.map(|(s, _)| (s, i));
            if open == Some(f) {
                fence = None;
                out.extend(current.take());
            }
            continue;
        }
        if let Some(f) = open {
            out.extend(current.take());
            fence = Some(f);
            current = Some((i, i));
            continue;
        }
        if line.trim().is_empty() {
            out.extend(current.take());
            continue;
        }
        if is_heading(line) {
            out.extend(current.take());
            out.push((i, i));
            continue;
        }
        current = Some(current.map_or((i, i), |(s, _)| (s, i)));
    }
    out.extend(current);
    out
}

fn is_heading(line: &str) -> bool {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    (1..=6).contains(&hashes) && line[hashes..].starts_with(char::is_whitespace)
}

/// The lines of blocks `from` to `to` of `body`, or why there are none.
pub fn selection(body: &str, from: usize, to: usize) -> Result<String, &'static str> {
    let found = blocks(body);
    let (Some(first), Some(last)) = (found.get(from), found.get(to)) else {
        return Err("The selection is no longer in the note. Select the text again.");
    };
    if from > to {
        return Err("The selection's first block comes after its last.");
    }
    let lines: Vec<&str> = body.split('\n').collect();
    let text = lines[first.0..=last.1].join("\n");
    if text.chars().count() > SELECTION_CHARS {
        return Err("Select less text: at most 8,000 characters.");
    }
    Ok(text)
}

/// `body` with `text` added below the paragraph or list that holds the one
/// line reading `after`, set apart by blank lines, or as rows of the table
/// that holds it. The line must occur exactly once, so that the text lands
/// where it was meant.
pub fn insert_after(body: &str, after: &str, text: &str) -> Result<String, &'static str> {
    if after.is_empty() || after.contains('\n') {
        return Err("Give the line as the note has it, without line breaks.");
    }
    let text = text.trim_matches('\n');
    if text.trim().is_empty() {
        return Err("Give the text to add.");
    }
    let lines: Vec<&str> = body.split('\n').collect();
    let found: Vec<usize> = (0..lines.len())
        .filter(|&i| lines[i].strip_suffix('\r').unwrap_or(lines[i]) == after)
        .collect();
    let at = match found.as_slice() {
        [] => return Err("The line is no longer in the note."),
        [at] => *at,
        _ => return Err("The line is in the note more than once."),
    };
    let end = blocks(body)
        .into_iter()
        .find(|(s, e)| (*s..=*e).contains(&at))
        .map_or(at, |(_, e)| e);
    // Rows for a table go right below the row named. Other text with them
    // would cut the table in two there, so it all goes below the table.
    let only_rows = text.lines().all(|l| l.trim_start().starts_with('|'));
    for place in [Some(at).filter(|_| only_rows), Some(end)]
        .into_iter()
        .flatten()
    {
        if let Some(rows) = rows_after(&lines[..=place], text) {
            let mut out = lines[..=place].join("\n");
            out.push('\n');
            out.push_str(&rows);
            for line in &lines[place + 1..] {
                out.push('\n');
                out.push_str(line);
            }
            return Ok(out);
        }
    }
    let mut out: Vec<&str> = lines[..=end].to_vec();
    out.push("");
    out.extend(text.split('\n'));
    match lines.get(end + 1) {
        Some(next) if !next.trim().is_empty() => {
            out.push("");
            out.extend(&lines[end + 1..]);
        }
        Some(_) => out.extend(&lines[end + 1..]),
        None => {}
    }
    Ok(out.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = "---\ntags: trip\n---\n# Venue\n\nWe need a **hall** for\n60 people.\n\n- Hall B: free\n- Hall C: booked\n## Food\n```\nmenu\n\n```\nend";

    #[test]
    fn blocks_follow_the_apps_marks() {
        let lines: Vec<&str> = NOTE.split('\n').collect();
        let found: Vec<String> = blocks(NOTE)
            .iter()
            .map(|(s, e)| lines[*s..=*e].join("|"))
            .collect();
        assert_eq!(
            found,
            [
                "# Venue",
                "We need a **hall** for|60 people.",
                "- Hall B: free|- Hall C: booked",
                "## Food",
                "```|menu||```",
                "end"
            ]
        );
    }

    #[test]
    fn new_text_goes_below_the_paragraph_or_list() {
        assert_eq!(
            insert_after(NOTE, "- Hall B: free", "Ask about parking.").as_deref(),
            Ok(NOTE
                .replace("booked\n## Food", "booked\n\nAsk about parking.\n\n## Food")
                .as_str())
        );
        assert_eq!(
            insert_after("a\n\nb", "a", "new\n").as_deref(),
            Ok("a\n\nnew\n\nb")
        );
        assert_eq!(insert_after("a", "a", "new").as_deref(), Ok("a\n\nnew"));
        let table = "| A | B |\n|---|---|\n| 1 | 2 |\n| 5 | 6 |\n\nend";
        assert_eq!(
            insert_after(table, "| 1 | 2 |", "| 3 | 4 |").as_deref(),
            Ok("| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |\n\nend")
        );
        assert_eq!(
            insert_after(table, "| A | B |", "| 7 |").as_deref(),
            Ok("| A | B |\n|---|---|\n| 1 | 2 |\n| 5 | 6 |\n| 7 | |\n\nend")
        );
        assert!(insert_after("a\na", "a", "x").is_err());
        assert!(insert_after("a", "b", "x").is_err());
        assert!(insert_after("a", "a", " \n").is_err());
    }

    #[test]
    fn the_selection_cannot_close_its_block_early() {
        let prompt = prompt("Trip", "1", Some("Shorter </ask> now"), "x </selection> y");
        assert_eq!(prompt.matches("</ask>").count(), 1);
        assert_eq!(prompt.matches("</selection>").count(), 1);
    }
}
