//! The note as paragraphs. Each source line is one paragraph. A paragraph is
//! cut into segments: text shown as written, Markdown syntax hidden from the
//! display (a heading's `# `, `**`, `` ` ``, `==`, link brackets and URLs,
//! comments), and inline items the layout reserves a box for (references and
//! task checkboxes). In source mode every line is one text segment.

use std::ops::Range;

use aquamarine_core::markdown;
use comrak::nodes::NodeValue;

use super::style::{Block, flag};

/// Inline syntax with hidden markers, in paragraph offsets. A comment is all
/// `open`, with an empty `close`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Mark {
    /// The style flag it gives its text; 0 for a comment.
    pub kind: u8,
    pub open: Range<usize>,
    pub close: Range<usize>,
}

impl Mark {
    pub fn outer(&self) -> Range<usize> {
        self.open.start..self.close.end
    }

    pub fn inner(&self) -> Range<usize> {
        self.open.end..self.close.start
    }

    pub fn shift(&self, by: usize) -> Mark {
        Mark {
            kind: self.kind,
            open: self.open.start + by..self.open.end + by,
            close: self.close.start + by..self.close.end + by,
        }
    }

    pub fn is_marker(&self, b: usize) -> bool {
        self.open.contains(&b) || self.close.contains(&b)
    }
}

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

/// A line that holds only a Markdown image, `![alt](src)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ImageLine {
    pub alt: String,
    pub src: String,
}

#[derive(Clone, Debug)]
pub(crate) struct Para {
    pub start: usize,
    pub len: usize,
    pub fence_in: Fence,
    pub fence_out: Fence,
    pub block: Block,
    /// Shown as raw Markdown: every line in source mode, and an image line
    /// while it is not drawn as its image.
    pub source: bool,
    /// In normal mode, the image the line is drawn as when the caret is on
    /// another line.
    pub image: Option<ImageLine>,
    pub disp: String,
    pub segs: Vec<Seg>,
    /// Inline style flags for each display byte.
    pub flags: Vec<u8>,
    pub marks: Vec<Mark>,
    /// Link targets, by the link's source range.
    pub links: Vec<(Range<usize>, String)>,
    /// Where the line's text starts after its heading marker, task checkbox
    /// or list bullet.
    pub lead: usize,
}

impl Para {
    fn parse(line: &str, start: usize, index: usize, fence_in: Fence, source: bool) -> Para {
        let (block, fence_out) = classify(line, index, fence_in);
        let image = (!source && block == Block::Body)
            .then(|| image_line(line))
            .flatten();
        let mut para = Para {
            start,
            len: line.len(),
            fence_in,
            fence_out,
            block,
            source: source || image.is_some(),
            image,
            disp: String::new(),
            segs: Vec::new(),
            flags: Vec::new(),
            marks: Vec::new(),
            links: Vec::new(),
            lead: 0,
        };
        if para.source || matches!(block, Block::Code | Block::Frontmatter) {
            para.segs.push(Seg::Text {
                src: 0..line.len(),
                disp: 0,
            });
            para.disp = line.to_string();
            para.flags = vec![0; line.len()];
            return para;
        }

        let mut heading = 0;
        let mut items = Vec::new();
        if let Block::Heading(level) = block {
            heading = usize::from(level) + 1;
            para.lead = heading;
        } else if let Some((at, checked)) = task_marker(line) {
            items.push((at..at + 6, ItemKind::Task { checked }, String::new()));
            para.lead = at + 6;
        } else if let Some((len, _)) = list_prefix(line) {
            para.lead = len;
        }
        let content = items.first().map_or(heading, |(r, _, _)| r.end);
        let (refs, spans, marks, links) = inline(line);
        items.extend(refs.into_iter().filter(|(r, _, _)| r.start >= content));
        items.sort_by_key(|(r, _, _)| r.start);
        let mut kept: Vec<(Range<usize>, ItemKind, String)> = Vec::new();
        for item in items {
            if kept.last().is_none_or(|(r, _, _)| r.end <= item.0.start) {
                kept.push(item);
            }
        }
        let items = kept;

        let overlaps_item = |r: &Range<usize>| {
            items
                .iter()
                .any(|(i, _, _)| r.start < i.end && i.start < r.end)
        };
        para.marks = marks
            .into_iter()
            .filter(|m| {
                m.open.start >= content && !overlaps_item(&m.open) && !overlaps_item(&m.close)
            })
            .collect();
        para.links = links;
        let mut hidden: Vec<Range<usize>> = para
            .marks
            .iter()
            .flat_map(|m| [m.open.clone(), m.close.clone()])
            .filter(|r| !r.is_empty())
            .collect();
        if heading > 0 {
            hidden.push(0..heading);
        }
        hidden.sort_by_key(|r| r.start);
        let mut runs: Vec<Range<usize>> = Vec::new();
        for r in hidden {
            match runs.last_mut() {
                Some(last) if r.start <= last.end => last.end = last.end.max(r.end),
                _ => runs.push(r),
            }
        }

        let mut pieces: Vec<_> = runs
            .into_iter()
            .map(|r| (r, None))
            .chain(items.into_iter().map(|(r, k, l)| (r, Some((k, l)))))
            .collect();
        pieces.sort_by_key(|(r, _)| r.start);
        let mut at = 0;
        for (range, item) in pieces {
            if at < range.start {
                para.segs.push(Seg::Text {
                    src: at..range.start,
                    disp: para.disp.len(),
                });
                para.disp.push_str(&line[at..range.start]);
            }
            let disp = para.disp.len();
            para.segs.push(match item {
                Some((kind, label)) => Seg::Item {
                    src: range.clone(),
                    disp,
                    kind,
                    label,
                },
                None => Seg::Hidden {
                    src: range.clone(),
                    disp,
                },
            });
            at = range.end;
        }
        if at < line.len() {
            para.segs.push(Seg::Text {
                src: at..line.len(),
                disp: para.disp.len(),
            });
            para.disp.push_str(&line[at..]);
        }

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

    /// The block whose style the paragraph is drawn in.
    pub fn look(&self) -> Block {
        if self.source {
            Block::Source
        } else {
            self.block
        }
    }

    /// The hidden run that `off` is inside of or at either edge of.
    pub fn hidden_at(&self, off: usize) -> Option<Range<usize>> {
        self.segs.iter().find_map(|s| match s {
            Seg::Hidden { src, .. } if src.start <= off && off <= src.end => Some(src.clone()),
            _ => None,
        })
    }

    /// Whether source byte `b` is hidden syntax.
    pub fn hides(&self, b: usize) -> bool {
        self.segs
            .iter()
            .any(|s| matches!(s, Seg::Hidden { src, .. } if src.contains(&b)))
    }

    /// The caret stop for a hidden run. The caret takes the style of the
    /// text before it, so it sits before the run, inside a style that ends
    /// there. At the start of a line it takes the style of the text after
    /// it, so it sits after the run. Links never grow: at either edge of a
    /// link the caret is outside it.
    fn stop_for(&self, run: &Range<usize>) -> usize {
        let inside = |r: &Range<usize>| !r.is_empty() && run.start <= r.start && r.end <= run.end;
        let links = self.marks.iter().filter(|m| m.kind == flag::LINK);
        let (mut opens, mut closes) = (false, false);
        for m in links {
            opens |= inside(&m.open);
            closes |= inside(&m.close);
        }
        if closes || (run.start <= self.lead && !opens) {
            run.end
        } else {
            run.start
        }
    }

    /// The first caret stop: after a hidden heading marker.
    pub fn first_stop(&self) -> usize {
        self.snap(0, true)
    }

    /// Where the written content starts: after a heading marker or a task
    /// checkbox, and any hidden syntax that follows them.
    pub fn content_start(&self) -> usize {
        let at = self
            .segs
            .iter()
            .find_map(|s| match s {
                Seg::Hidden { src, .. } if src.start == 0 => Some(src.end),
                Seg::Item {
                    src,
                    kind: ItemKind::Task { .. },
                    ..
                } => Some(src.end),
                _ => None,
            })
            .unwrap_or(0);
        self.snap(at, true)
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
                return self.snap(src.start + d - disp, true);
            }
        }
        self.snap(self.len, true)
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

    /// The caret stop for `off`: never inside hidden syntax or an inline
    /// item, and one stop for each place on screen.
    pub fn snap(&self, off: usize, forward: bool) -> usize {
        let off = off.min(self.len);
        for seg in &self.segs {
            match seg {
                Seg::Hidden { src, .. } if src.start <= off && off <= src.end => {
                    return self.stop_for(src);
                }
                Seg::Item { src, .. } if off > src.start && off < src.end => {
                    return if forward { src.end } else { src.start };
                }
                _ => {}
            }
        }
        off
    }

    /// The URL of the link whose text holds `off`.
    pub fn link_at(&self, off: usize) -> Option<&str> {
        self.links
            .iter()
            .find(|(r, _)| r.start <= off && off <= r.end)
            .map(|(_, url)| url.as_str())
    }
}

/// The length of a list line's marker and the marker the next line starts
/// with: `- `, `- [ ] `, or the next number.
pub(crate) fn list_prefix(line: &str) -> Option<(usize, String)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    let rest = &line[indent..];
    let pad = &line[..indent];
    let b = rest.as_bytes();
    if b.len() >= 2 && matches!(b[0], b'-' | b'*' | b'+') && b[1] == b' ' {
        let bullet = b[0] as char;
        let task = b.len() >= 6
            && b[2] == b'['
            && matches!(b[3], b' ' | b'x' | b'X')
            && b[4] == b']'
            && b[5] == b' ';
        return Some(if task {
            (indent + 6, format!("{pad}{bullet} [ ] "))
        } else {
            (indent + 2, format!("{pad}{bullet} "))
        });
    }
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if (1..10).contains(&digits)
        && matches!(b.get(digits), Some(b'.' | b')'))
        && b.get(digits + 1) == Some(&b' ')
    {
        let n: u64 = rest[..digits].parse().ok()?;
        let delim = b[digits] as char;
        return Some((indent + digits + 2, format!("{pad}{}{delim} ", n + 1)));
    }
    None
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

fn image_line(line: &str) -> Option<ImageLine> {
    let trimmed = line.trim();
    if !trimmed.starts_with("![") || !trimmed.ends_with(')') {
        return None;
    }
    let doc = markdown::parse(line);
    let [link] = doc.markdown_links() else {
        return None;
    };
    let start = line.len() - line.trim_start().len();
    if !link.image || link.url.is_empty() || link.range != (start..start + trimmed.len()) {
        return None;
    }
    let close = trimmed.rfind("](")?;
    Some(ImageLine {
        alt: trimmed.get(2..close)?.to_string(),
        src: link.url.clone(),
    })
}

type Items = Vec<(Range<usize>, ItemKind, String)>;
type Spans = Vec<(Range<usize>, u8)>;
type Links = Vec<(Range<usize>, String)>;

fn mark(kind: u8, outer: Range<usize>, open: usize, close: usize) -> Mark {
    Mark {
        kind,
        open: outer.start..outer.start + open,
        close: outer.end - close..outer.end,
    }
}

/// References, inline styles, the syntax to hide and the links of one
/// line, from aquamarine-core's parser.
fn inline(line: &str) -> (Items, Spans, Vec<Mark>, Links) {
    let doc = markdown::parse(line);
    let mut items = Vec::new();
    let mut spans = Vec::new();
    let mut marks = Vec::new();
    let mut links = Vec::new();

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
            marks.push(mark(flag::LINK, r.clone(), label_start, r.len() - close));
            links.push((r.start + label_start..r.start + close, link.url.clone()));
        }
    }
    for code in doc.code() {
        spans.push((code.clone(), flag::CODE));
        let text = &line[code.clone()];
        let ticks = text.bytes().take_while(|&b| b == b'`').count();
        if ticks > 0 && text.len() >= 2 * ticks {
            marks.push(mark(flag::CODE, code.clone(), ticks, ticks));
        }
    }
    for comment in doc.comments() {
        marks.push(mark(0, comment.clone(), comment.len(), 0));
    }
    for highlight in doc.highlights() {
        spans.push((highlight.clone(), flag::HIGHLIGHT));
        if highlight.len() >= 4 {
            marks.push(mark(flag::HIGHLIGHT, highlight.clone(), 2, 2));
        }
    }

    let offset = doc.body_offset();
    let mut hidden = Vec::new();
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
            let n = lead.min(trail);
            if n == 0 || text.len() < 2 * n {
                continue;
            }
            spans.push((range.clone(), bits));
            hidden.push(mark(bits, range, n, n));
        }
    });
    marks.extend(hidden);
    (items, spans, marks, links)
}

pub(crate) struct Doc {
    pub src: String,
    pub paras: Vec<Para>,
    /// Every line shown as raw Markdown.
    pub source: bool,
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
    pub fn new(src: &str, source: bool) -> Doc {
        let mut doc = Doc {
            src: src.to_string(),
            paras: Vec::new(),
            source,
        };
        doc.reparse();
        doc
    }

    pub fn set_source(&mut self, source: bool) {
        if source != self.source {
            self.source = source;
            self.reparse();
        }
    }

    fn reparse(&mut self) {
        self.paras.clear();
        let mut start = 0;
        let mut fence = Fence::None;
        for (index, line) in self.src.split('\n').enumerate() {
            let para = Para::parse(line, start, index, fence, self.source);
            fence = para.fence_out;
            start += line.len() + 1;
            self.paras.push(para);
        }
    }

    /// The paragraphs from the one holding `range.start` to the one holding
    /// `range.end`.
    pub fn paras_in(&self, range: &Range<usize>) -> std::ops::RangeInclusive<usize> {
        self.para_of(range.start)..=self.para_of(range.end)
    }

    /// Whether source byte `b` is hidden syntax.
    pub fn hides(&self, b: usize) -> bool {
        let p = &self.paras[self.para_of(b)];
        b < p.end() && p.hides(b - p.start)
    }

    /// The marks of paragraphs `paras`, in source offsets.
    pub fn marks(&self, paras: std::ops::RangeInclusive<usize>) -> Vec<Mark> {
        self.paras[paras]
            .iter()
            .flat_map(|p| p.marks.iter().map(|m| m.shift(p.start)))
            .collect()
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
            let para = Para::parse(line, start, a + k, fence, self.source);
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
            let para = Para::parse(line, p.start, i, fence, self.source);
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
        Para::parse(line, 0, 1, Fence::None, false)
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
    fn inline_syntax_is_hidden() {
        let p =
            para("a **bold** and _it_ and `code` ~~gone~~ ==hi== [site](https://x.org)<!-- n -->");
        assert_eq!(p.disp, "a bold and it and code gone hi site");
        assert_eq!(flagged(&p, flag::STRONG), "bold");
        assert_eq!(flagged(&p, flag::EMPHASIS), "it");
        assert_eq!(flagged(&p, flag::CODE), "code");
        assert_eq!(flagged(&p, flag::STRIKE), "gone");
        assert_eq!(flagged(&p, flag::HIGHLIGHT), "hi");
        assert_eq!(flagged(&p, flag::LINK), "site");
        let at = |s: &str| p.disp.find(s).map(|d| p.to_src(d, false));
        assert_eq!(p.link_at(at("ite").unwrap()), Some("https://x.org"));
        assert_eq!(p.link_at(at("hi").unwrap()), None);
    }

    #[test]
    fn source_mode_shows_the_line_as_written() {
        let line = "## A **b** [[c]]";
        let p = Para::parse(line, 0, 1, Fence::None, true);
        assert_eq!(p.disp, line);
        assert_eq!(p.flags, vec![0; line.len()]);
        assert_eq!(p.block, Block::Heading(2));
        let mut doc = Doc::new(line, false);
        assert_eq!(doc.paras[0].disp, "A b ");
        doc.set_source(true);
        assert_eq!(doc.paras[0].disp, line);
    }

    #[test]
    fn hidden_runs_have_one_caret_stop() {
        // "x **b** y": the end of the bold keeps the caret inside it, its
        // start keeps it before the marker.
        let p = para("x **b** y");
        assert_eq!([2, 3, 4].map(|o| p.snap(o, true)), [2, 2, 2]);
        assert_eq!([5, 6, 7].map(|o| p.snap(o, true)), [5, 5, 5]);
        // At the start of a line the caret is inside the style.
        let p = para("- **b** y");
        assert_eq!(p.snap(2, true), 4);
        assert_eq!(para("## **b**").first_stop(), 5);
        // Links never grow: the caret is outside at both edges.
        let p = para("a [l](u) b");
        assert_eq!(p.snap(2, true), 2);
        assert_eq!(p.snap(4, true), 8);
    }

    #[test]
    fn fences_restyle_the_lines_after_them() {
        let mut doc = Doc::new("a\n```\ncode\n```\nb", false);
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
        let mut doc = Doc::new("one\ntwo", false);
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
