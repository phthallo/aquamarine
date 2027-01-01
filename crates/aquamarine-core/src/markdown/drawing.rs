//! Drawings that a note keeps: a code fence with the word `drawing`, whose
//! lines the app reads and draws (`clients/app/src/drawing/note_text.ts`).
//!
//! ````text
//! ```drawing
//! timeline: How the cell theory grew
//! say: Four steps in 190 years
//! - 1665 | Hooke names cells
//! from your notes: 0b0c7a0e-6f0f-4a55-9d0c-5f7a2f1f3c11
//! ```
//! ````

use std::ops::Range;

use comrak::nodes::NodeValue;
use comrak::{Arena, parse_document};

const WORD: &str = "drawing";
/// Starts the line with the ids of the notes a drawing is made from.
const NOTES: &str = "from your notes:";
const SAY: &str = "say:";
/// Starts the first line of a simulation, and each line of its code.
const SIMULATION: &str = "simulation:";
const CODE: &str = "code:";

/// `text` without the ids of the notes its drawings are made from and the code
/// of its simulations, or None when no drawing has any.
pub(super) fn without_notes(text: &str) -> Option<String> {
    if !text.contains(NOTES) && !text.contains(SIMULATION) {
        return None;
    }
    let mut simulation = false;
    let shown = |n: usize, said: &str| {
        if n == 0 {
            simulation = said.starts_with(SIMULATION);
        }
        !(said.starts_with(NOTES) || simulation && said.starts_with(CODE))
    };
    let kept = rewritten(text, shown, |_| None);
    (kept != text).then_some(kept)
}

/// `text` with only the title of each drawing in it and what it shows, for
/// a model that reads the note to answer about it and doesn't write it back.
pub fn shortened(text: &str) -> String {
    let said = |n: usize, said: &str| n == 0 || said.starts_with(SAY);
    rewritten(text, said, |left_out| {
        Some(format!("({left_out} more lines)\n"))
    })
}

/// `text` with the lines of each drawing that `keep` takes, by their place
/// and without the marks of a quote or list before them, and after them what
/// `end` says of the number left out.
fn rewritten(
    text: &str,
    mut keep: impl FnMut(usize, &str) -> bool,
    end: impl Fn(usize) -> Option<String>,
) -> String {
    if !text.contains(WORD) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for lines in contents(text) {
        out.push_str(&text[at..lines.start]);
        let mut left_out = 0;
        for (n, line) in text[lines.clone()].split_inclusive('\n').enumerate() {
            if keep(n, line.trim_start_matches(['>', ' ', '\t'])) {
                out.push_str(line);
            } else {
                left_out += 1;
            }
        }
        if left_out > 0
            && let Some(end) = end(left_out)
        {
            out.push_str(&end);
        }
        at = lines.end;
    }
    out.push_str(&text[at..]);
    out
}

/// Where the lines between the fences of each drawing are, in order.
fn contents(text: &str) -> Vec<Range<usize>> {
    let arena = Arena::new();
    let root = parse_document(&arena, text, &super::options());
    let mut starts = vec![0];
    starts.extend(text.match_indices('\n').map(|(at, _)| at + 1));
    let start_of = |line: usize| starts.get(line - 1).copied().unwrap_or(text.len());
    root.descendants()
        .filter_map(|node| {
            let data = node.data();
            let NodeValue::CodeBlock(block) = &data.value else {
                return None;
            };
            if !block.fenced || block.info.split_whitespace().next() != Some(WORD) {
                return None;
            }
            let from = data.sourcepos.start.line + 1;
            let lines = start_of(from)..start_of(from + block.literal.matches('\n').count());
            (!lines.is_empty()).then_some(lines)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_published_note_never_names_the_notes_a_drawing_is_made_from() {
        let id = "0b0c7a0e-6f0f-4a55-9d0c-5f7a2f1f3c11";
        let fence = format!("```drawing\nsteps: A\n1. b\n{NOTES} {id}\n```\n");
        let quoted: String = fence.lines().map(|line| format!("> {line}\n")).collect();
        let listed: String = fence.lines().map(|line| format!("  {line}\n")).collect();
        let long = fence.replace("```", "~~~~").replace("drawing", " drawing ");
        let cut = fence.trim_end().trim_end_matches('`').to_string();
        for text in [&fence, &quoted, &format!("- a\n\n{listed}"), &long, &cut] {
            let snapshot = crate::markdown::publish::snapshot(text);
            let html = crate::markdown::render_html(&snapshot, &Default::default());
            assert!(!html.contains(id), "{html}");
            assert!(html.contains("1. b"), "{html}");
        }
    }

    #[test]
    fn a_published_note_never_has_the_code_of_a_simulation() {
        let fence = "```drawing\nsimulation: A\nsay: b\ncode: run()\n```\n";
        let quoted: String = fence.lines().map(|line| format!("> {line}\n")).collect();
        for text in [fence, &quoted] {
            let html = crate::markdown::render_html(
                &crate::markdown::publish::snapshot(text),
                &Default::default(),
            );
            assert!(!html.contains("run()") && html.contains("say: b"), "{html}");
        }
        let diagram = "```drawing\ndiagram: A\n- code: a\n- b\ncode: a → b\n```\n";
        assert_eq!(
            crate::markdown::publish::snapshot(diagram).trim_end(),
            diagram.trim_end()
        );
    }
}
