//! The note as paragraphs. Each source line is one paragraph. A paragraph is
//! cut into segments: text shown as written, markers hidden from the display
//! (a heading's `# `), and inline items the layout reserves a box for
//! (references and task checkboxes). Inline Markdown keeps its markers
//! visible, dimmed, so the display is the source apart from those two.

use std::ops::Range;

use aquamarine_core::markdown;
use comrak::nodes::NodeValue;

use super::style::{Block, flag};

/// Whether a line starts inside frontmatter or a fenced code block.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Fence {
    None,
    Code { marker: u8, len: usize },
    Frontmatter,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ItemKind {
    /// A `[[wikilink]]` or an `[@Name](aquamarine:...)` reference.
    Reference,
    /// The `- [ ] ` or `- [x] ` that starts a task line.
    Task { checked: bool },
}

#[derive(Clone, Debug)]
pub(crate) enum Seg {
    /// Shown text; `disp` is where it starts in the display string.
    Text {
        src: Range<usize>,
        disp: usize,
    },
    Hidden {
        src: Range<usize>,
        disp: usize,
    },
    Item {
        src: Range<usize>,
        disp: usize,
        kind: ItemKind,
        label: String,
    },
}

#[derive(Clone, Debug)]
pub(crate) struct Para {
    pub start: usize,
    pub len: usize,
    pub fence_in: Fence,
    pub fence_out: Fence,
    pub block: Block,
    pub disp: String,
    pub segs: Vec<Seg>,
    /// Inline style flags for each display byte.
    pub flags: Vec<u8>,
}

impl Para {
    fn parse(line: &str, start: usize, index: usize, fence_in: Fence) -> Para {
        let (block, fence_out) = classify(line, index, fence_in);
        let mut para = Para {
            start,
            len: line.len(),
            fence_in,
            fence_out,
            block,
            disp: String::new(),
            segs: Vec::new(),
            flags: Vec::new(),
        };
        if matches!(block, Block::Code | Block::Frontmatter) {
            para.segs.push(Seg::Text {
                src: 0..line.len(),
                disp: 0,
            });
            para.disp = line.to_string();
            para.flags = vec![0; line.len()];
            return para;
        }

        let mut hidden = 0;
        let mut items = Vec::new();
        if let Block::Heading(level) = block {
            hidden = usize::from(level) + 1;
        } else if let Some((at, checked)) = task_marker(line) {
            items.push((at..at + 6, ItemKind::Task { checked }, String::new()));
        }
        let content = items.first().map_or(hidden, |(r, _, _)| r.end);
        let (refs, spans) = inline(line);
        items.extend(refs.into_iter().filter(|(r, _, _)| r.start >= content));
        items.sort_by_key(|(r, _, _)| r.start);

        if hidden > 0 {
            para.segs.push(Seg::Hidden {
                src: 0..hidden,
                disp: 0,
            });
        }
        let mut at = hidden;
        for (range, kind, label) in items {
            if range.start < at {
                continue;
            }
            if at < range.start {
                para.segs.push(Seg::Text {
                    src: at..range.start,
                    disp: para.disp.len(),
                });
                para.disp.push_str(&line[at..range.start]);
            }
            para.segs.push(Seg::Item {
                src: range.clone(),
                disp: para.disp.len(),
                kind,
                label,
            });
            at = range.end;
        }
        para.segs.push(Seg::Text {
            src: at..line.len(),
            disp: para.disp.len(),
        });
        para.disp.push_str(&line[at..]);

        para.flags = vec![0; para.disp.len()];
        for (range, bits) in spans {
            for seg in &para.segs {
                let Seg::Text { src, disp } = seg else {
                    continue;
                };
                let from = range.start.max(src.start);
                let to = range.end.min(src.end);
                for b in from..to {
                    para.flags[disp + b - src.start] |= bits;
                }
            }
        }
        para
    }

    pub fn end(&self) -> usize {
        self.start + self.len
    }

    /// The first caret stop: after a hidden heading marker.
    pub fn first_stop(&self) -> usize {
        match self.segs.first() {
            Some(Seg::Hidden { src, .. }) => src.end,
            _ => 0,
        }
    }

    /// Where the written content starts: after a heading marker or a task
    /// checkbox.
    pub fn content_start(&self) -> usize {
        for seg in &self.segs {
            match seg {
                Seg::Hidden { src, .. } => return src.end,
                Seg::Item {
                    src,
                    kind: ItemKind::Task { .. },
                    ..
                } => return src.end,
                _ => {}
            }
        }
        0
    }

    /// Display offset for a paragraph-relative source offset, and whether
    /// the caret there sits right after an inline item.
    pub fn to_disp(&self, off: usize) -> (usize, bool) {
        for seg in &self.segs {
            match seg {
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

    /// Paragraph-relative source offset for a display offset. At an inline
    /// item, `after_item` picks the side.
    pub fn to_src(&self, d: usize, after_item: bool) -> usize {
        let at_item: Vec<&Range<usize>> = self
            .segs
            .iter()
            .filter_map(|s| match s {
                Seg::Item { src, disp, .. } if *disp == d => Some(src),
                _ => None,
            })
            .collect();
        if let (Some(first), Some(last)) = (at_item.first(), at_item.last()) {
            return if after_item { last.end } else { first.start };
        }
        for seg in &self.segs {
            if let Seg::Text { src, disp } = seg
                && d >= *disp
                && d <= disp + src.len()
            {
                return src.start + d - disp;
            }
        }
        self.len
    }

    /// The inline item whose source ends exactly at `off`.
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

    /// The nearest caret stop to `off`: never inside a hidden marker or an
    /// inline item.
    pub fn snap(&self, off: usize, forward: bool) -> usize {
        for seg in &self.segs {
            match seg {
                Seg::Hidden { src, .. } if off < src.end => return src.end,
                Seg::Item { src, .. } if off > src.start && off < src.end => {
                    return if forward { src.end } else { src.start };
                }
                _ => {}
            }
        }
        off.min(self.len)
    }
}

/// The block a line belongs to, and the fence state after it.
fn classify(line: &str, index: usize, fence: Fence) -> (Block, Fence) {
    match fence {
        Fence::Frontmatter => {
            let closes = matches!(line.trim_end(), "---" | "...");
            (Block::Frontmatter, if closes { Fence::None } else { fence })
        }
        Fence::Code { marker, len } => {
            let closes =
                fence_run(line, marker).is_some_and(|(n, rest)| n >= len && rest.trim().is_empty());
            (Block::Code, if closes { Fence::None } else { fence })
        }
        Fence::None => {
            if index == 0 && line.trim_end() == "---" {
                return (Block::Frontmatter, Fence::Frontmatter);
            }
            for marker in [b'`', b'~'] {
                if let Some((len, rest)) = fence_run(line, marker)
                    && len >= 3
                    && !(marker == b'`' && rest.contains('`'))
                {
                    return (Block::Code, Fence::Code { marker, len });
                }
            }
            let hashes = line.bytes().take_while(|&b| b == b'#').count();
            if (1..=6).contains(&hashes) && line.as_bytes().get(hashes) == Some(&b' ') {
                return (Block::Heading(hashes as u8), Fence::None);
            }
            (Block::Body, Fence::None)
        }
    }
}

/// The length of a run of `marker` after up to three spaces, and the rest.
fn fence_run(line: &str, marker: u8) -> Option<(usize, &str)> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let len = trimmed.bytes().take_while(|&b| b == marker).count();
    (len > 0).then(|| (len, &trimmed[len..]))
}

/// Where a `- [ ] ` task marker starts, and whether it is checked.
fn task_marker(line: &str) -> Option<(usize, bool)> {
    let at = line.len() - line.trim_start_matches(' ').len();
    let b = line.as_bytes().get(at..at + 6)?;
    let bullet = matches!(b[0], b'-' | b'*' | b'+');
    let mark = matches!(b[3], b' ' | b'x' | b'X');
    (bullet && b[1] == b' ' && b[2] == b'[' && mark && b[4] == b']' && b[5] == b' ')
        .then_some((at, b[3] != b' '))
}

type Items = Vec<(Range<usize>, ItemKind, String)>;
type Spans = Vec<(Range<usize>, u8)>;

/// References and inline styles of one line, from aquamarine-core's parser.
fn inline(line: &str) -> (Items, Spans) {
    let doc = markdown::parse(line);
    let mut items = Vec::new();
    let mut spans = Vec::new();

    for link in doc.wikilinks() {
        items.push((
            link.range.clone(),
            ItemKind::Reference,
            link.text().to_string(),
        ));
    }
    for link in doc.markdown_links() {
        let text = &line[link.range.clone()];
        let label_start = if link.image { 2 } else { 1 };
        let close = text
            .rfind("](")
            .filter(|&c| c >= label_start && text.starts_with(['[', '!']));
        if !link.image
            && link.url.starts_with("aquamarine:")
            && let Some(close) = close
        {
            items.push((
                link.range.clone(),
                ItemKind::Reference,
                text[1..close].to_string(),
            ));
            continue;
        }
        spans.push((link.range.clone(), flag::LINK));
        if let Some(close) = close {
            let r = &link.range;
            spans.push((r.start..r.start + label_start, flag::MARKER));
            spans.push((r.start + close..r.end, flag::MARKER));
        }
    }
    for code in doc.code() {
        spans.push((code.clone(), flag::CODE));
        let text = &line[code.clone()];
        let ticks = text.bytes().take_while(|&b| b == b'`').count();
        if ticks > 0 && text.len() >= 2 * ticks {
            spans.push((code.start..code.start + ticks, flag::MARKER));
            spans.push((code.end - ticks..code.end, flag::MARKER));
        }
    }
    for comment in doc.comments() {
        spans.push((comment.clone(), flag::MARKER));
    }
    for highlight in doc.highlights() {
        spans.push((highlight.clone(), flag::HIGHLIGHT));
        if highlight.len() >= 4 {
            spans.push((highlight.start..highlight.start + 2, flag::MARKER));
            spans.push((highlight.end - 2..highlight.end, flag::MARKER));
        }
    }

    let offset = doc.body_offset();
    doc.with_ast(|root| {
        for node in root.descendants() {
            let data = node.data();
            let (bits, max) = match data.value {
                NodeValue::Strong => (flag::STRONG, 2),
                NodeValue::Emph => (flag::EMPHASIS, 1),
                NodeValue::Strikethrough => (flag::STRIKE, 2),
                _ => continue,
            };
            let pos = data.sourcepos;
            if pos.start.line != 1 || pos.end.line != 1 || pos.start.column == 0 {
                continue;
            }
            let range = offset + pos.start.column - 1..offset + pos.end.column;
            let Some(text) = line.get(range.clone()) else {
                continue;
            };
            let Some(first) = text.bytes().next() else {
                continue;
            };
            if !matches!(first, b'*' | b'_' | b'~') {
                continue;
            }
            let lead = text.bytes().take_while(|&b| b == first).count().min(max);
            let trail = text
                .bytes()
                .rev()
                .take_while(|&b| b == first)
                .count()
                .min(max);
            let marks = lead.min(trail);
            if marks == 0 || text.len() < 2 * marks {
                continue;
            }
            spans.push((range.clone(), bits));
            spans.push((range.start..range.start + marks, flag::MARKER));
            spans.push((range.end - marks..range.end, flag::MARKER));
        }
    });
    (items, spans)
}

pub(crate) struct Doc {
    pub src: String,
    pub paras: Vec<Para>,
}

/// What a replacement did to the paragraph list, in new paragraph numbers:
/// `removed` paragraphs at `first` became `inserted` ones, and the
/// paragraphs from `first` to `first + rebuilt` were parsed again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Splice {
    pub first: usize,
    pub removed: usize,
    pub inserted: usize,
    pub rebuilt: usize,
}

impl Doc {
    pub fn new(src: &str) -> Doc {
        let mut doc = Doc {
            src: String::new(),
            paras: Vec::new(),
        };
        doc.src = src.to_string();
        let mut start = 0;
        let mut fence = Fence::None;
        for (index, line) in src.split('\n').enumerate() {
            let para = Para::parse(line, start, index, fence);
            fence = para.fence_out;
            start += line.len() + 1;
            doc.paras.push(para);
        }
        doc
    }

    /// The paragraph that holds source offset `off`.
    pub fn para_of(&self, off: usize) -> usize {
        self.paras
            .partition_point(|p| p.start <= off)
            .saturating_sub(1)
    }

    pub fn line(&self, i: usize) -> &str {
        let p = &self.paras[i];
        &self.src[p.start..p.end()]
    }

    pub fn replace(&mut self, range: Range<usize>, text: &str) -> Splice {
        let a = self.para_of(range.start);
        let b = self.para_of(range.end);
        let first_start = self.paras[a].start;
        let old_end = self.paras[b].end();
        self.src.replace_range(range.clone(), text);
        let new_end = old_end + text.len() - (range.end - range.start);

        let mut fence = self.paras[a].fence_in;
        let mut fresh = Vec::new();
        let mut start = first_start;
        for (k, line) in self.src[first_start..new_end].split('\n').enumerate() {
            let para = Para::parse(line, start, a + k, fence);
            fence = para.fence_out;
            start += line.len() + 1;
            fresh.push(para);
        }
        let inserted = fresh.len();
        self.paras.splice(a..=b, fresh);
        let shift = text.len() as isize - (range.end - range.start) as isize;
        for p in &mut self.paras[a + inserted..] {
            p.start = (p.start as isize + shift) as usize;
        }

        // A fence opened or closed by the edit restyles the lines after it.
        let mut i = a + inserted;
        while i < self.paras.len() && self.paras[i].fence_in != fence {
            let p = &self.paras[i];
            let line = &self.src[p.start..p.end()];
            let para = Para::parse(line, p.start, i, fence);
            fence = para.fence_out;
            self.paras[i] = para;
            i += 1;
        }
        Splice {
            first: a,
            removed: b - a + 1,
            inserted,
            rebuilt: i - a,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn para(line: &str) -> Para {
        Para::parse(line, 0, 1, Fence::None)
    }

    fn flagged(p: &Para, bits: u8) -> String {
        p.disp
            .char_indices()
            .filter(|(i, _)| p.flags[*i] & bits != 0)
            .map(|(_, c)| c)
            .collect()
    }

    #[test]
    fn headings_hide_their_marker() {
        let p = para("## Plans");
        assert_eq!(p.block, Block::Heading(2));
        assert_eq!(p.disp, "Plans");
        assert_eq!(p.first_stop(), 3);
        assert_eq!(p.to_disp(0), (0, false));
        assert_eq!(p.to_src(0, false), 3);
        assert_eq!(para("#hashtag").block, Block::Body);
    }

    #[test]
    fn tasks_and_references_become_items() {
        let p = para("- [x] Call [[Anna|Anna B]] and [@Ben](aquamarine:people/2) today");
        let items: Vec<(ItemKind, &str)> = p
            .segs
            .iter()
            .filter_map(|s| match s {
                Seg::Item { kind, label, .. } => Some((kind.clone(), label.as_str())),
                _ => None,
            })
            .collect();
        assert_eq!(
            items,
            [
                (ItemKind::Task { checked: true }, ""),
                (ItemKind::Reference, "Anna B"),
                (ItemKind::Reference, "@Ben"),
            ]
        );
        assert_eq!(p.disp, "Call  and  today");
        assert_eq!(p.content_start(), 6);
    }

    #[test]
    fn inline_markers_stay_visible_and_dimmed() {
        let p = para("a **bold** and *it* and `code` ~~gone~~");
        assert_eq!(p.disp, "a **bold** and *it* and `code` ~~gone~~");
        assert_eq!(flagged(&p, flag::STRONG), "**bold**");
        assert_eq!(flagged(&p, flag::EMPHASIS), "*it*");
        assert_eq!(flagged(&p, flag::CODE), "`code`");
        assert_eq!(flagged(&p, flag::STRIKE), "~~gone~~");
        assert_eq!(flagged(&p, flag::MARKER), "******``~~~~");
    }

    #[test]
    fn fences_restyle_the_lines_after_them() {
        let mut doc = Doc::new("a\n```\ncode\n```\nb");
        let blocks = |d: &Doc| d.paras.iter().map(|p| p.block).collect::<Vec<_>>();
        assert_eq!(
            blocks(&doc),
            [
                Block::Body,
                Block::Code,
                Block::Code,
                Block::Code,
                Block::Body
            ]
        );
        let splice = doc.replace(2..5, "");
        assert_eq!(doc.src, "a\n\ncode\n```\nb");
        assert_eq!(
            blocks(&doc),
            [
                Block::Body,
                Block::Body,
                Block::Body,
                Block::Code,
                Block::Code
            ]
        );
        assert_eq!(
            splice,
            Splice {
                first: 1,
                removed: 1,
                inserted: 1,
                rebuilt: 4
            }
        );
    }

    #[test]
    fn replace_splits_and_joins_paragraphs() {
        let mut doc = Doc::new("one\ntwo");
        let splice = doc.replace(1..1, "\n");
        assert_eq!(doc.src, "o\nne\ntwo");
        assert_eq!(
            splice,
            Splice {
                first: 0,
                removed: 1,
                inserted: 2,
                rebuilt: 2
            }
        );
        assert_eq!(doc.paras[2].start, 5);
        doc.replace(1..2, "");
        assert_eq!(doc.paras.len(), 2);
        assert_eq!(doc.paras[1].start, 4);
    }
}
