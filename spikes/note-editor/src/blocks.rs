//! A note's Markdown cut into editable blocks.
//!
//! The note text is never rebuilt from a tree. Blocks are byte ranges of the
//! original text, found from comrak's source positions, so writing the note
//! back is the text itself and untouched blocks stay byte for byte.

use comrak::nodes::{AstNode, ListType, NodeValue};
use comrak::{parse_document, Arena, Options};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Frontmatter,
    Paragraph,
    Heading(u8),
    Bullet,
    Ordered,
    Task(bool),
    Quote,
    Callout,
    Code,
    Table,
    Rule,
    Html,
    Comment,
    Footnote,
    Other,
}

impl Kind {
    pub fn is_list(self) -> bool {
        matches!(self, Kind::Bullet | Kind::Ordered | Kind::Task(_))
    }

    /// Shown as its source in a monospace box rather than as styled text.
    pub fn is_raw(self) -> bool {
        matches!(
            self,
            Kind::Frontmatter | Kind::Code | Kind::Table | Kind::Html | Kind::Comment | Kind::Footnote | Kind::Other
        )
    }

    /// Enter inserts a newline into the source instead of splitting.
    pub fn keeps_enter(self) -> bool {
        self.is_raw()
    }

    /// Text from another block can be joined onto the end of this one.
    pub fn joinable(self) -> bool {
        matches!(self, Kind::Paragraph | Kind::Heading(_) | Kind::Quote | Kind::Callout) || self.is_list()
    }

    pub fn name(self) -> &'static str {
        match self {
            Kind::Frontmatter => "frontmatter",
            Kind::Paragraph => "paragraph",
            Kind::Heading(_) => "heading",
            Kind::Bullet => "bullet",
            Kind::Ordered => "ordered",
            Kind::Task(_) => "task",
            Kind::Quote => "quote",
            Kind::Callout => "callout",
            Kind::Code => "code",
            Kind::Table => "table",
            Kind::Rule => "rule",
            Kind::Html => "html",
            Kind::Comment => "comment",
            Kind::Footnote => "footnote",
            Kind::Other => "other",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Block {
    /// Byte range of the block's own text: first line through its last
    /// non-blank line, without that line's terminator.
    pub start: usize,
    pub end: usize,
    /// Where the next block (or the end of the note) begins. `end..sep_end`
    /// is the line terminator plus any blank lines.
    pub sep_end: usize,
    pub kind: Kind,
    /// List nesting depth, 0 outside lists.
    pub depth: usize,
    /// List marker as shown: a bullet or the item's number.
    pub marker: String,
    /// For styled kinds, Markdown in the subset Slint's StyledText accepts;
    /// for raw kinds, the text to show as is.
    pub display: String,
}

pub fn options() -> Options<'static> {
    let mut o = Options::default();
    o.extension.strikethrough = true;
    o.extension.table = true;
    o.extension.tasklist = true;
    o.extension.footnotes = true;
    o.extension.front_matter_delimiter = Some("---".into());
    o.extension.wikilinks_title_after_pipe = true;
    o.extension.highlight = true;
    o.extension.ofm_comments = true;
    o.extension.ofm_callouts = true;
    o
}

struct Start<'a> {
    line: usize,
    node: &'a AstNode<'a>,
    kind: Kind,
    depth: usize,
}

/// Byte offset of each line start, plus `text.len()` as a final entry.
fn line_starts(text: &str) -> Vec<usize> {
    let mut v = vec![0];
    for (i, b) in text.bytes().enumerate() {
        if b == b'\n' && i + 1 < text.len() {
            v.push(i + 1);
        }
    }
    v.push(text.len());
    v
}

pub fn parse(text: &str) -> Vec<Block> {
    let arena = Arena::new();
    let opts = options();
    let root = parse_document(&arena, text, &opts);
    let mut starts = Vec::new();
    for child in root.children() {
        collect(child, &mut starts);
    }
    starts.sort_by_key(|s| s.line);
    starts.dedup_by_key(|s| s.line);

    let lines = line_starts(text);
    let line_offset = |line: usize| lines[(line - 1).min(lines.len() - 1)];
    let mut blocks = Vec::with_capacity(starts.len());
    for (k, s) in starts.iter().enumerate() {
        let start = line_offset(s.line);
        let limit = starts.get(k + 1).map_or(text.len(), |n| line_offset(n.line));
        if start >= limit {
            continue;
        }
        let end = start + content_len(&text[start..limit]);
        let source = &text[start..end];
        blocks.push(Block {
            start,
            end,
            sep_end: limit,
            kind: s.kind,
            depth: s.depth,
            marker: marker(s.kind, s.depth, source),
            display: display(s.node, s.kind, source),
        });
    }
    blocks
}

fn collect<'a>(node: &'a AstNode<'a>, out: &mut Vec<Start<'a>>) {
    let line = node.data().sourcepos.start.line;
    let kind = match &node.data().value {
        NodeValue::List(_) => {
            for item in node.children() {
                collect_item(item, 0, out);
            }
            return;
        }
        // Front matter has no source position; it is always first.
        NodeValue::FrontMatter(_) => {
            out.push(Start { line: 1, node, kind: Kind::Frontmatter, depth: 0 });
            return;
        }
        v => block_kind(v),
    };
    if line > 0 {
        out.push(Start { line, node, kind, depth: 0 });
    }
}

fn collect_item<'a>(item: &'a AstNode<'a>, depth: usize, out: &mut Vec<Start<'a>>) {
    let kind = match &item.data().value {
        NodeValue::TaskItem(t) => Kind::Task(t.symbol.is_some_and(|c| c != ' ')),
        NodeValue::Item(l) if l.list_type == ListType::Ordered => Kind::Ordered,
        _ => Kind::Bullet,
    };
    out.push(Start { line: item.data().sourcepos.start.line, node: item, kind, depth });
    for child in item.children() {
        if matches!(child.data().value, NodeValue::List(_)) {
            for nested in child.children() {
                collect_item(nested, depth + 1, out);
            }
        }
    }
}

fn block_kind(v: &NodeValue) -> Kind {
    match v {
        NodeValue::Paragraph => Kind::Paragraph,
        NodeValue::Heading(h) => Kind::Heading(h.level),
        NodeValue::BlockQuote | NodeValue::MultilineBlockQuote(_) => Kind::Quote,
        NodeValue::Alert(_) | NodeValue::Callout(_) => Kind::Callout,
        NodeValue::CodeBlock(_) => Kind::Code,
        NodeValue::Table(_) => Kind::Table,
        NodeValue::ThematicBreak => Kind::Rule,
        NodeValue::HtmlBlock(_) => Kind::Html,
        NodeValue::MultilineComment(_) => Kind::Comment,
        NodeValue::FootnoteDefinition(_) => Kind::Footnote,
        _ => Kind::Other,
    }
}

/// Length of `chunk` up to the end of its last non-blank line.
fn content_len(chunk: &str) -> usize {
    let mut end = 0;
    let mut pos = 0;
    for line in chunk.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        if !body.trim().is_empty() {
            end = pos + body.len();
        }
        pos += line.len();
    }
    end
}

fn marker(kind: Kind, depth: usize, source: &str) -> String {
    match kind {
        Kind::Bullet | Kind::Task(_) => ["•", "◦", "▪"][depth % 3].into(),
        Kind::Ordered => {
            let p = list_prefix(source).unwrap_or_default();
            source[p.indent..p.marker_end].trim().to_string()
        }
        _ => String::new(),
    }
}

// ---------------------------------------------------------------------------
// Display text for Slint's StyledText.

fn display<'a>(node: &'a AstNode<'a>, kind: Kind, source: &str) -> String {
    if kind.is_raw() {
        return match &node.data().value {
            NodeValue::CodeBlock(c) => c.literal.trim_end_matches('\n').to_string(),
            _ => source.to_string(),
        };
    }
    let mut out = String::new();
    match kind {
        Kind::Rule => {}
        Kind::Paragraph => inline(node, &mut out),
        // StyledText has no headings; the row sets the size, this the weight.
        Kind::Heading(_) => wrap(node, "**", "**", &mut out),
        _ => blocks_md(node, &mut out),
    }
    out
}

/// Child blocks of a list item, quote or callout, one paragraph each;
/// nested lists are blocks of their own and are skipped.
fn blocks_md<'a>(node: &'a AstNode<'a>, out: &mut String) {
    for child in node.children() {
        let mut part = String::new();
        match &child.data().value {
            NodeValue::List(_) if matches!(node.data().value, NodeValue::Item(_) | NodeValue::TaskItem(_)) => continue,
            NodeValue::List(_) => {
                for item in child.children() {
                    let mut body = String::new();
                    blocks_md(item, &mut body);
                    if !part.is_empty() {
                        part.push('\n');
                    }
                    part.push_str("• ");
                    part.push_str(&body);
                }
            }
            NodeValue::Paragraph | NodeValue::Heading(_) => inline(child, &mut part),
            NodeValue::CalloutTitle => {
                part.push_str("**");
                inline(child, &mut part);
                part.push_str("**");
            }
            NodeValue::CodeBlock(c) => escape(c.literal.trim_end(), &mut part),
            _ => blocks_md(child, &mut part),
        }
        if part.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&part);
    }
}

const HIGHLIGHT: &str = "#b45309";

fn inline<'a>(node: &'a AstNode<'a>, out: &mut String) {
    for c in node.children() {
        let data = c.data();
        match &data.value {
            NodeValue::Text(t) => escape(t, out),
            NodeValue::SoftBreak | NodeValue::LineBreak => out.push('\n'),
            NodeValue::Code(code) => {
                let longest = longest_run(&code.literal, '`');
                let fence = "`".repeat(longest + 1);
                let pad = if code.literal.starts_with('`') || code.literal.ends_with('`') { " " } else { "" };
                out.push_str(&fence);
                out.push_str(pad);
                out.push_str(&code.literal);
                out.push_str(pad);
                out.push_str(&fence);
            }
            NodeValue::Emph => wrap(c, "*", "*", out),
            NodeValue::Strong => wrap(c, "**", "**", out),
            NodeValue::Strikethrough => wrap(c, "~~", "~~", out),
            NodeValue::Underline => wrap(c, "<u>", "</u>", out),
            NodeValue::Highlight => wrap(c, &format!("<font color=\"{HIGHLIGHT}\">"), "</font>", out),
            NodeValue::Link(l) => wrap(c, "[", &format!("](<{}>)", l.url.replace(['<', '>'], "")), out),
            NodeValue::WikiLink(w) => wrap(c, "[", &format!("](<wiki:{}>)", w.url.replace(['<', '>'], "")), out),
            NodeValue::Image(l) => {
                let mut alt = String::new();
                inline(c, &mut alt);
                escape(&format!("[image: {}]", if alt.is_empty() { &l.url } else { &alt }), out);
            }
            NodeValue::CommentInline(_) => {}
            NodeValue::HtmlInline(h) | NodeValue::Raw(h) => escape(h, out),
            NodeValue::FootnoteReference(f) => escape(&format!("[^{}]", f.name), out),
            NodeValue::Math(m) => escape(&m.literal, out),
            _ => inline(c, out),
        }
    }
}

fn wrap<'a>(node: &'a AstNode<'a>, open: &str, close: &str, out: &mut String) {
    out.push_str(open);
    inline(node, out);
    out.push_str(close);
}

fn longest_run(s: &str, ch: char) -> usize {
    let (mut best, mut cur) = (0, 0);
    for c in s.chars() {
        cur = if c == ch { cur + 1 } else { 0 };
        best = best.max(cur);
    }
    best
}

pub fn escape(text: &str, out: &mut String) {
    for c in text.chars() {
        if c.is_ascii_punctuation() {
            out.push('\\');
        }
        out.push(c);
    }
}

// ---------------------------------------------------------------------------
// Line prefixes.

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ListPrefix {
    pub indent: usize,
    /// End of the bullet or number with its delimiter.
    pub marker_end: usize,
    /// End of the whole prefix: marker, spaces and any task box.
    pub end: usize,
    pub task: bool,
}

pub fn list_prefix(line: &str) -> Option<ListPrefix> {
    let b = line.as_bytes();
    let indent = b.iter().take_while(|c| **c == b' ' || **c == b'\t').count();
    let mut i = indent;
    match b.get(i) {
        Some(b'-' | b'*' | b'+') => i += 1,
        Some(c) if c.is_ascii_digit() => {
            while b.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
            if !matches!(b.get(i), Some(b'.' | b')')) {
                return None;
            }
            i += 1;
        }
        _ => return None,
    }
    let marker_end = i;
    if !matches!(b.get(i), None | Some(b' ' | b'\t' | b'\n' | b'\r')) {
        return None;
    }
    while matches!(b.get(i), Some(b' ' | b'\t')) {
        i += 1;
    }
    let mut task = false;
    if b.len() >= i + 3 && b[i] == b'[' && matches!(b[i + 1], b' ' | b'x' | b'X') && b[i + 2] == b']'
        && matches!(b.get(i + 3), None | Some(b' ' | b'\t' | b'\n' | b'\r'))
    {
        task = true;
        i += 3;
        while matches!(b.get(i), Some(b' ' | b'\t')) {
            i += 1;
        }
    }
    Some(ListPrefix { indent, marker_end, end: i, task })
}

fn heading_prefix(line: &str) -> Option<usize> {
    let lead = line.bytes().take_while(|c| *c == b' ').count();
    if lead > 3 {
        return None;
    }
    let hashes = line[lead..].bytes().take_while(|c| *c == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &line[lead + hashes..];
    if !(rest.is_empty() || rest.starts_with([' ', '\t', '\r', '\n'])) {
        return None;
    }
    Some(lead + hashes + rest.bytes().take_while(|c| *c == b' ' || *c == b'\t').count())
}

fn quote_prefix(line: &str) -> Option<usize> {
    let lead = line.bytes().take_while(|c| *c == b' ').count();
    if lead > 3 || line.as_bytes().get(lead) != Some(&b'>') {
        return None;
    }
    Some(lead + 1 + usize::from(line.as_bytes().get(lead + 1) == Some(&b' ')))
}

/// Length of the block-level syntax at the start of a block's first line:
/// list marker and task box, `#`s, or `>`.
pub fn prefix_len(kind: Kind, source: &str) -> usize {
    let first = source.split('\n').next().unwrap_or("");
    match kind {
        k if k.is_list() => list_prefix(first).map_or(0, |p| p.end),
        Kind::Heading(_) => heading_prefix(first).unwrap_or(0),
        Kind::Quote | Kind::Callout => quote_prefix(first).unwrap_or(0),
        _ => 0,
    }
}

/// The prefix a new list item after this one starts with: same indent and
/// bullet, the next number, and an open box for tasks.
pub fn next_item_prefix(source: &str) -> String {
    let first = source.split('\n').next().unwrap_or("");
    let Some(p) = list_prefix(first) else { return "- ".into() };
    let indent = &first[..p.indent];
    let marker = &first[p.indent..p.marker_end];
    let next = match marker.strip_suffix(['.', ')']) {
        Some(n) => format!("{}{}", n.parse::<u64>().unwrap_or(0) + 1, &marker[marker.len() - 1..]),
        None => marker.to_string(),
    };
    format!("{indent}{next} {}", if p.task { "[ ] " } else { "" })
}

/// Replaces any heading prefix on the first line with `level` `#`s, or
/// removes it when it already has that level or `level` is 0.
pub fn set_heading(source: &str, level: usize) -> String {
    let current = heading_prefix(source).map(|n| source[..n].trim().len()).unwrap_or(0);
    let strip = heading_prefix(source).unwrap_or(0);
    let body = &source[strip..];
    if level == 0 || current == level {
        body.to_string()
    } else {
        format!("{} {body}", "#".repeat(level))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Inline {
    Bold,
    Italic,
    Strike,
    Code,
}

impl Inline {
    fn mark(self) -> &'static str {
        match self {
            Inline::Bold => "**",
            Inline::Italic => "*",
            Inline::Strike => "~~",
            Inline::Code => "`",
        }
    }
}

/// Wraps or unwraps `[from, to)` of one block's source in an inline marker.
/// Returns the new source and selection. Single-line port of
/// `toggleInline` in `clients/app/src/editor/format.ts`, without its
/// star-run counting.
pub fn toggle_inline(src: &str, from: usize, to: usize, kind: Inline) -> (String, usize, usize) {
    let m = kind.mark();
    let n = m.len();
    let around = from >= n && src[..from].ends_with(m) && src[to..].starts_with(m);
    if around {
        let out = format!("{}{}{}", &src[..from - n], &src[from..to], &src[to + n..]);
        return (out, from - n, to - n);
    }
    let inside = to - from > 2 * n && src[from..to].starts_with(m) && src[from..to].ends_with(m);
    if inside {
        let out = format!("{}{}{}", &src[..from], &src[from + n..to - n], &src[to..]);
        return (out, from, to - 2 * n);
    }
    let out = format!("{}{m}{}{m}{}", &src[..from], &src[from..to], &src[to..]);
    (out, from + n, to + n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_prefixes() {
        assert_eq!(list_prefix("- a").unwrap().end, 2);
        assert_eq!(list_prefix("  12) a").unwrap().marker_end, 5);
        assert_eq!(list_prefix("- [x] a"), Some(ListPrefix { indent: 0, marker_end: 1, end: 6, task: true }));
        assert_eq!(list_prefix("-a"), None);
        assert_eq!(list_prefix("1.5 apples"), None);
        assert_eq!(next_item_prefix("  9. x"), "  10. ");
        assert_eq!(next_item_prefix("* [x] done"), "* [ ] ");
    }

    #[test]
    fn heading_toggle() {
        assert_eq!(set_heading("para", 2), "## para");
        assert_eq!(set_heading("## para", 2), "para");
        assert_eq!(set_heading("# para", 3), "### para");
        assert_eq!(set_heading("#hashtag", 1), "# #hashtag");
    }
}
