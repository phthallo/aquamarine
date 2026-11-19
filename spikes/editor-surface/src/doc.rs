//! The note is its Markdown source. Each source line is one paragraph of the
//! surface. A line is cut into segments: text shown as is, markers hidden from
//! the display (heading `#`), and inline items that the layout reserves a box
//! for (`[[reference]]` pills, `- [ ] ` task checkboxes). The caret and the
//! selection are source byte offsets.

use std::ops::Range;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum ItemKind {
    Pill,
    Task { checked: bool },
}

#[derive(Clone, Debug)]
pub enum Seg {
    /// Shown text. `disp` is where it starts in the display string.
    Text { src: Range<usize>, disp: usize },
    Hidden { src: Range<usize>, disp: usize },
    Item { src: Range<usize>, disp: usize, kind: ItemKind, label: String },
}

#[derive(Clone, Debug)]
pub struct Line {
    pub start: usize,
    pub len: usize,
    pub heading: u8,
    pub disp: String,
    pub segs: Vec<Seg>,
}

impl Line {
    fn parse(src: &str, start: usize) -> Line {
        let mut segs = Vec::new();
        let mut disp = String::new();
        let mut i = 0;
        let mut heading = 0;
        let hashes = src.bytes().take_while(|&b| b == b'#').count();
        if (1..=6).contains(&hashes) && src[hashes..].starts_with(' ') {
            heading = hashes as u8;
            segs.push(Seg::Hidden { src: 0..hashes + 1, disp: 0 });
            i = hashes + 1;
        } else if src.starts_with("- [ ] ") || src.starts_with("- [x] ") {
            let checked = src.as_bytes()[3] == b'x';
            segs.push(Seg::Item { src: 0..6, disp: 0, kind: ItemKind::Task { checked }, label: String::new() });
            i = 6;
        }
        let mut text_from = i;
        while i < src.len() {
            if src[i..].starts_with("[[") {
                if let Some(close) = src[i + 2..].find("]]") {
                    let inner = &src[i + 2..i + 2 + close];
                    if !inner.is_empty() && !inner.contains('[') {
                        if text_from < i {
                            segs.push(Seg::Text { src: text_from..i, disp: disp.len() });
                            disp.push_str(&src[text_from..i]);
                        }
                        let end = i + 2 + close + 2;
                        let label = inner.rsplit('|').next().unwrap_or(inner).to_string();
                        segs.push(Seg::Item { src: i..end, disp: disp.len(), kind: ItemKind::Pill, label });
                        i = end;
                        text_from = end;
                        continue;
                    }
                }
            }
            i += src[i..].chars().next().map_or(1, char::len_utf8);
        }
        if text_from < src.len() || segs.iter().all(|s| !matches!(s, Seg::Text { .. })) {
            segs.push(Seg::Text { src: text_from..src.len(), disp: disp.len() });
            disp.push_str(&src[text_from..]);
        }
        Line { start, len: src.len(), heading, disp, segs }
    }

    pub fn end(&self) -> usize {
        self.start + self.len
    }

    /// Display offset for a line-relative source offset, and whether the
    /// caret sits right after an inline item at that display offset.
    pub fn to_disp(&self, off: usize) -> (usize, bool) {
        for s in &self.segs {
            match s {
                Seg::Item { src, disp, .. } => {
                    if off == src.end {
                        return (*disp, true);
                    }
                    if off >= src.start && off < src.end {
                        return (*disp, false);
                    }
                }
                Seg::Hidden { src, disp } => {
                    if off >= src.start && off < src.end {
                        return (*disp, false);
                    }
                }
                Seg::Text { src, disp } => {
                    if off >= src.start && off <= src.end {
                        return (disp + off - src.start, false);
                    }
                }
            }
        }
        (self.disp.len(), false)
    }

    /// Line-relative source offset for a display offset.
    pub fn to_src(&self, d: usize, after_item: bool) -> usize {
        if let Some(Seg::Item { src, .. }) = self.item_at(d) {
            return if after_item { src.end } else { src.start };
        }
        for s in &self.segs {
            if let Seg::Text { src, disp } = s {
                if d >= *disp && d <= disp + src.len() {
                    return src.start + d - disp;
                }
            }
        }
        self.len
    }

    pub fn item_at(&self, d: usize) -> Option<&Seg> {
        self.segs.iter().find(|s| matches!(s, Seg::Item { disp, .. } if *disp == d))
    }

    /// The inline item whose source ends exactly at `off`, if any.
    pub fn item_ending_at(&self, off: usize) -> Option<Range<usize>> {
        self.segs.iter().find_map(|s| match s {
            Seg::Item { src, .. } if src.end == off => Some(src.clone()),
            _ => None,
        })
    }

    pub fn item_starting_at(&self, off: usize) -> Option<Range<usize>> {
        self.segs.iter().find_map(|s| match s {
            Seg::Item { src, .. } if src.start == off => Some(src.clone()),
            _ => None,
        })
    }
}

pub struct Doc {
    pub src: String,
    pub lines: Vec<Line>,
}

/// What an edit did to the line list, in new line numbers.
pub struct Splice {
    pub first: usize,
    pub old_count: usize,
    pub new_count: usize,
}

impl Doc {
    pub fn new(src: String) -> Doc {
        let mut lines = Vec::new();
        let mut start = 0;
        for l in src.split('\n') {
            lines.push(Line::parse(l, start));
            start += l.len() + 1;
        }
        Doc { src, lines }
    }

    pub fn line_of(&self, off: usize) -> usize {
        self.lines.partition_point(|l| l.start <= off).saturating_sub(1)
    }

    pub fn replace(&mut self, range: Range<usize>, text: &str) -> Splice {
        let a = self.line_of(range.start);
        let b = self.line_of(range.end);
        let first_start = self.lines[a].start;
        let old_end = self.lines[b].end();
        self.src.replace_range(range.clone(), text);
        let delta = text.len() as isize - (range.end - range.start) as isize;
        let new_end = (old_end as isize + delta) as usize;
        let mut fresh = Vec::new();
        let mut start = first_start;
        for l in self.src[first_start..new_end].split('\n') {
            fresh.push(Line::parse(l, start));
            start += l.len() + 1;
        }
        let new_count = fresh.len();
        self.lines.splice(a..=b, fresh);
        for l in &mut self.lines[a + new_count..] {
            l.start = (l.start as isize + delta) as usize;
        }
        Splice { first: a, old_count: b - a + 1, new_count }
    }
}

/// Generates a note of about `words` words in `paras` paragraphs, separated
/// by blank lines, with headings, task items and references mixed in.
pub fn sample_note(paras: usize, words: usize) -> String {
    const WORDS: &[&str] = &[
        "the", "garden", "notes", "river", "quietly", "measured", "against", "a", "list", "of",
        "small", "changes", "that", "kept", "everything", "moving", "between", "meetings", "and",
        "drafts", "while", "someone", "wrote", "down", "what", "mattered", "most", "today",
    ];
    let mut out = String::new();
    let mut seed: u64 = 0x2545_f491_4f6c_dd1d;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut left = words;
    for p in 0..paras {
        if p > 0 {
            out.push_str("\n\n");
        }
        if p % 20 == 0 {
            out.push_str(&format!("## Section {}", p / 20 + 1));
            continue;
        }
        let remaining = paras - p;
        let avg = (left / remaining).max(3);
        let mut n = avg / 2 + (next() as usize % (avg + 1));
        if p % 9 == 4 {
            // Some long paragraphs, so lines wrap.
            n *= 4;
        }
        let n = n.max(3).min(left.max(3));
        left = left.saturating_sub(n);
        if p % 15 == 7 {
            out.push_str(if p % 2 == 0 { "- [ ] " } else { "- [x] " });
        }
        for w in 0..n {
            if w > 0 {
                out.push(' ');
            }
            if w == n / 2 && p % 7 == 3 {
                out.push_str(&format!("[[Topic {}]]", p));
                continue;
            }
            let word = WORDS[next() as usize % WORDS.len()];
            if w == 0 {
                let mut c = word.chars();
                out.extend(c.next().map(|f| f.to_ascii_uppercase()));
                out.push_str(c.as_str());
            } else {
                out.push_str(word);
            }
        }
        out.push('.');
    }
    out
}
