//! Cuts a note into the passages that search by meaning compares. The same
//! note always gives the same passages, so a passage found by its vector can
//! be cut from the note again: the server stores no text with the vectors.
use super::{frontmatter, headings};

/// The most passages of one note; the rest of it is found by words only.
/// 200 are up to 240,000 characters, about 40,000 words, and take the service
/// some minutes. Without a limit one pasted log could keep it busy for hours.
pub const MOST_PASSAGES: usize = 200;
/// The length of a passage without its title and heading, in characters. The
/// model reads 512 tokens, about three characters each.
const LENGTH: usize = 1_200;
/// From here on, characters are mostly Chinese, Japanese or Korean, or emoji:
/// about a token each, so they count as three.
const WIDE: char = '\u{2e80}';
/// The most of the title, and of the heading, that a passage starts with.
const HEADING_CHARS: usize = 200;

/// A part of a note.
pub struct Passage {
    /// What is compared: the note's title, the heading and the part itself.
    pub text: String,
    /// Where the part itself starts in `text`.
    pub start: usize,
    /// The heading it is under, or empty.
    pub heading: String,
}

/// The passages of `text` under `title`, in order: one for each section, or
/// several for a long one. Frontmatter is left out. A text without sections,
/// such as that of a canvas's cards, has `sections` false. A note with a title
/// alone has one passage, the title, and a blank note has none.
pub fn passages(title: &str, text: &str, sections: bool) -> Vec<Passage> {
    let title: String = title.trim().chars().take(HEADING_CHARS).collect();
    let title = title.trim_end();
    let parts = if sections {
        by_heading(text)
    } else {
        vec![("", text)]
    };
    let mut found = Vec::new();
    for (heading, part) in parts {
        let mut rest = part.trim();
        // The first passage of a section has the heading in its text.
        let mut above = String::new();
        while !rest.is_empty() {
            if found.len() == MOST_PASSAGES {
                return found;
            }
            let (passage, after) = rest.split_at(cut(rest));
            let passage = passage.trim_end();
            let mut lines = vec![title, above.trim(), passage];
            lines.retain(|line| !line.is_empty());
            let text = lines.join("\n");
            found.push(Passage {
                start: text.len() - passage.len(),
                text,
                heading: heading.to_string(),
            });
            above = heading.chars().take(HEADING_CHARS).collect();
            rest = after.trim_start();
        }
    }
    if found.is_empty() && !title.is_empty() {
        found.push(Passage {
            text: title.to_string(),
            start: 0,
            heading: String::new(),
        });
    }
    found
}

/// The sections of `text`, each with its heading. Headings with nothing
/// between them start one section, under the last of them.
fn by_heading(text: &str) -> Vec<(&str, &str)> {
    let lines: Vec<&str> = text.lines().collect();
    let mut starts = Vec::with_capacity(lines.len() + 1);
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        starts.push(at);
        at += line.len();
    }
    starts.push(at);
    let first = frontmatter(&lines);
    let mut found = Vec::new();
    let (mut from, mut heading) = (first, "");
    let mut next = first;
    for (line, _, title) in headings(&lines) {
        if lines[next..line].iter().any(|l| !l.trim().is_empty()) {
            found.push((heading, &text[starts[from]..starts[line]]));
            from = line;
        }
        heading = title;
        next = line + 1;
    }
    found.push((heading, &text[starts[from]..]));
    found
}

/// Where the first passage of `text` ends: at its end, or else after the last
/// paragraph, line or word that fits, or in the middle of a long word.
fn cut(text: &str) -> usize {
    let (mut paragraph, mut line, mut word) = (0, 0, 0);
    let mut blank = true;
    let mut length = 0;
    for (at, c) in text.char_indices() {
        length += if c < WIDE { 1 } else { 3 };
        if length > LENGTH {
            let ends = [paragraph, line, word];
            return ends.into_iter().find(|end| *end > 0).unwrap_or(at);
        }
        let end = at + c.len_utf8();
        if c == '\n' {
            if blank {
                paragraph = end;
            }
            line = end;
            blank = true;
        } else if c.is_whitespace() {
            word = end;
        } else {
            blank = false;
        }
    }
    text.len()
}
