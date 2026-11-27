//! Obsidian-flavoured Markdown: CommonMark and GitHub tables, task lists,
//! strikethrough, autolinks and footnotes from comrak, plus wikilinks,
//! `==highlights==`, `%%comments%%`, callouts and YAML frontmatter.
//!
//! Code is what comrak parses as code: code spans and fenced or indented
//! code blocks. Comments, wikilinks and highlights are found by scanning the
//! text outside code with the patterns the server and the client used, so
//! they match what those matched:
//!
//! - A comment opens at `%%` or `<!--` outside frontmatter and closes at the
//!   next `%%` or `-->` respectively, across lines and blocks. An
//!   unclosed comment runs to the end of the note. (Publishing also removes
//!   comments that open in frontmatter, see [`publish`].)
//! - A wikilink is `[[Title]]`, `[[Title#heading]]`, `[[Title|alias]]` or
//!   `![[...]]`, and may span lines. One that runs into code is not a link.
//! - A highlight is `==text==` on one line, outside code.

mod columns;
mod frontmatter;
mod html;
pub mod publish;
mod scan;

use std::ops::Range;

use comrak::nodes::{AstNode, NodeValue, Sourcepos};
use comrak::{Arena, Options, parse_document};

pub use frontmatter::Frontmatter;
pub use html::{LinkView, RenderOptions, render_html};

/// A parsed note. Ranges are byte offsets into [`Document::source`].
#[derive(Debug, Clone)]
pub struct Document {
    source: String,
    frontmatter: Option<Frontmatter>,
    code: Vec<Range<usize>>,
    comments: Vec<Range<usize>>,
    wikilinks: Vec<WikiLink>,
    markdown_links: Vec<MarkdownLink>,
    highlights: Vec<Range<usize>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikiLink {
    /// The whole link, from `[[` (or `![[`) to `]]`.
    pub range: Range<usize>,
    /// Written `![[...]]`.
    pub embed: bool,
    /// The note title, with surrounding whitespace removed.
    pub title: String,
    /// Where the title is written, without surrounding whitespace.
    pub title_range: Range<usize>,
    /// The text after `#`, as written.
    pub heading: Option<String>,
    /// The text after `|`, as written.
    pub alias: Option<String>,
}

impl WikiLink {
    /// The title in lower case, which is how links resolve.
    pub fn key(&self) -> String {
        self.title.to_lowercase()
    }

    /// What a reader sees: the alias, or the title when there is none or it
    /// is blank.
    pub fn text(&self) -> &str {
        match self.alias.as_deref().map(scan::strip) {
            Some(alias) if !alias.is_empty() => alias,
            _ => &self.title,
        }
    }

    fn from_raw(text: &str, at: usize, raw: &scan::RawWikiLink) -> WikiLink {
        let title_raw = &text[at + raw.title.start..at + raw.title.end];
        let title = scan::strip(title_raw);
        let lead = title_raw.len() - title_raw.trim_start_matches(scan::is_ruby_space).len();
        let title_start = at + raw.title.start + lead;
        let part = |r: &Option<Range<usize>>| {
            r.as_ref()
                .map(|r| text[at + r.start..at + r.end].to_string())
        };
        WikiLink {
            range: at..at + raw.len,
            embed: raw.embed,
            title: title.to_string(),
            title_range: title_start..title_start + title.len(),
            heading: part(&raw.heading),
            alias: part(&raw.alias),
        }
    }
}

/// A CommonMark link, image or autolink.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkdownLink {
    pub range: Range<usize>,
    pub image: bool,
    pub url: String,
    pub title: String,
}

/// An outgoing link, in the order written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link<'d> {
    Wiki(&'d WikiLink),
    Markdown(&'d MarkdownLink),
}

/// Parses a note. Never fails: any text is a note.
pub fn parse(source: &str) -> Document {
    let fm_len = scan::frontmatter_len(source).unwrap_or(0);
    let body = &source[fm_len..];
    let code = code_ranges(source, true, Kept::AllCode);
    // Frontmatter is YAML, so `%%` there opens no comment.
    let not_comment = scan::merge(
        code.iter()
            .cloned()
            .chain((fm_len > 0).then_some(0..fm_len))
            .collect(),
    );
    let comments = comments_outside(source, &not_comment);
    let hidden = scan::merge(code.iter().chain(&comments).cloned().collect());
    let wikilinks = wikilinks_outside(source, &hidden);

    let mut taken = hidden.clone();
    taken.extend(wikilinks.iter().map(|l| l.range.clone()));
    let taken = scan::merge(taken);
    let highlights = scan::scan(body, &shift(&taken, fm_len, body.len()), |s, _| {
        scan::highlight_at(s).map(|len| (len, ()))
    })
    .into_iter()
    .map(|(r, ())| r.start + fm_len..r.end + fm_len)
    .filter(|r| !overlaps(&code, r))
    .collect();

    let arena = Arena::new();
    let root = parse_document(&arena, body, &options());
    let lines = LineStarts::new(body);
    let mut markdown_links = Vec::new();
    for node in root.descendants() {
        let data = node.data();
        let (image, link) = match &data.value {
            NodeValue::Link(l) => (false, l),
            NodeValue::Image(l) => (true, l),
            _ => continue,
        };
        let range = lines.range(data.sourcepos);
        let range = range.start + fm_len..range.end + fm_len;
        if inside(&taken, range.start) {
            continue;
        }
        markdown_links.push(MarkdownLink {
            range,
            image,
            url: link.url.clone(),
            title: link.title.clone(),
        });
    }

    Document {
        source: source.to_string(),
        frontmatter: (fm_len > 0).then(|| Frontmatter::new(&source[..fm_len])),
        code,
        comments,
        wikilinks,
        markdown_links,
        highlights,
    }
}

impl Document {
    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn frontmatter(&self) -> Option<&Frontmatter> {
        self.frontmatter.as_ref()
    }

    /// The text after the frontmatter.
    pub fn body(&self) -> &str {
        &self.source[self.body_offset()..]
    }

    /// Where the body starts in the source.
    pub fn body_offset(&self) -> usize {
        self.frontmatter.as_ref().map_or(0, |f| f.raw.len())
    }

    /// Code spans and code blocks.
    pub fn code(&self) -> &[Range<usize>] {
        &self.code
    }

    /// Comments, delimiters included.
    pub fn comments(&self) -> &[Range<usize>] {
        &self.comments
    }

    /// Highlights, `==` included.
    pub fn highlights(&self) -> &[Range<usize>] {
        &self.highlights
    }

    /// Wikilinks outside code and comments, frontmatter included.
    pub fn wikilinks(&self) -> &[WikiLink] {
        &self.wikilinks
    }

    /// Links and images in the body, outside comments and wikilinks.
    pub fn markdown_links(&self) -> &[MarkdownLink] {
        &self.markdown_links
    }

    /// Every link, in source order.
    pub fn outgoing_links(&self) -> Vec<Link<'_>> {
        let mut out: Vec<Link<'_>> = self.wikilinks.iter().map(Link::Wiki).collect();
        out.extend(self.markdown_links.iter().map(Link::Markdown));
        out.sort_by_key(|l| match l {
            Link::Wiki(w) => w.range.start,
            Link::Markdown(m) => m.range.start,
        });
        out
    }

    /// The titles the wikilinks point at, lower case, each once, in the
    /// order first linked.
    pub fn link_targets(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for key in self.wikilinks.iter().map(WikiLink::key) {
            if !out.contains(&key) {
                out.push(key);
            }
        }
        out
    }

    /// Runs `f` on comrak's tree of the body. Its source positions are
    /// relative to [`Document::body`]; the Obsidian syntax is in the
    /// ranges above, not in the tree.
    pub fn with_ast<R>(&self, f: impl for<'a> FnOnce(&'a AstNode<'a>) -> R) -> R {
        let arena = Arena::new();
        f(parse_document(&arena, self.body(), &options()))
    }
}

/// Rewrites the wikilinks to `old_title` so they point at `new_title`,
/// keeping their heading, alias and embed mark. Titles match without regard
/// to case. Returns `None` when nothing links to `old_title`.
pub fn rename_links(
    source: &str,
    old_title: &str,
    new_title: &str,
) -> Result<Option<String>, RenameError> {
    let new_title = scan::strip(new_title);
    if new_title.is_empty() || new_title.contains([']', '|', '#']) {
        return Err(RenameError::NotLinkable);
    }
    let old = scan::strip(old_title).to_lowercase();
    let doc = parse(source);
    let hits: Vec<&WikiLink> = doc.wikilinks.iter().filter(|l| l.key() == old).collect();
    if hits.is_empty() {
        return Ok(None);
    }
    let mut out = String::with_capacity(source.len());
    let mut at = 0;
    for link in hits {
        out.push_str(&source[at..link.title_range.start]);
        out.push_str(new_title);
        at = link.title_range.end;
    }
    out.push_str(&source[at..]);
    Ok(Some(out))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenameError {
    /// The new title is blank or holds `]`, `|` or `#`, which end a wikilink
    /// title.
    NotLinkable,
}

impl std::fmt::Display for RenameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("a title linked to with [[...]] cannot be blank or contain ], | or #")
    }
}

impl std::error::Error for RenameError {}

pub(crate) fn options() -> Options<'static> {
    let mut o = Options::default();
    o.extension.strikethrough = true;
    o.extension.table = true;
    o.extension.tasklist = true;
    o.extension.autolink = true;
    o.extension.footnotes = true;
    o.extension.ofm_callouts = true;
    o
}

/// Which code the text inside is kept as typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kept {
    /// Code spans and fenced and indented code blocks.
    AllCode,
    /// What publishing keeps (`Publication.code`): fenced code blocks whose
    /// fence starts the text or follows a blank line at the start of a line,
    /// and nothing at all in a note with an HTML block of a kind that runs
    /// across blank lines.
    Published,
}

/// Code spans and blocks of a note, or of a body when `frontmatter` is
/// false. Frontmatter holds no code.
pub(crate) fn code_ranges(text: &str, frontmatter: bool, kept: Kept) -> Vec<Range<usize>> {
    if kept == Kept::Published && text.split('\n').any(opens_raw_html_block) {
        return Vec::new();
    }
    let fm_len = if frontmatter {
        scan::frontmatter_len(text).unwrap_or(0)
    } else {
        0
    };
    let body = &text[fm_len..];
    let arena = Arena::new();
    let root = parse_document(&arena, body, &options());
    let lines = LineStarts::new(body);
    let mut out = Vec::new();
    for node in root.descendants() {
        let data = node.data();
        let range = match &data.value {
            NodeValue::CodeBlock(_) if kept == Kept::AllCode => lines.range(data.sourcepos),
            NodeValue::CodeBlock(block) if block.fenced => {
                let r = lines.range(data.sourcepos);
                let at = r.start + fm_len;
                if !(at == 0 || text[..at].ends_with("\n\n")) {
                    continue;
                }
                r
            }
            NodeValue::Code(_) if kept == Kept::AllCode => {
                let r = lines.range(data.sourcepos);
                // Inline positions are not always exact. A span that does not
                // start and end on a backtick is left out, so the text it
                // covers counts as outside code and loses its comments.
                let s = &body[r.clone()];
                if !(s.len() > 1 && s.starts_with('`') && s.ends_with('`')) {
                    continue;
                }
                r
            }
            _ => continue,
        };
        out.push(range.start + fm_len..range.end + fm_len);
    }
    scan::merge(out)
}

/// `^ {0,3}(?:<(?:pre|script|style|textarea)\b|<[?!])` with `i`
/// (`Publication::RAW_HTML_BLOCK`), checked on any line, in code or not.
fn opens_raw_html_block(line: &str) -> bool {
    let indent = line.len() - line.trim_start_matches(' ').len();
    let Some(rest) = line[indent.min(3)..].strip_prefix('<') else {
        return false;
    };
    if rest.starts_with(['?', '!']) {
        return true;
    }
    ["pre", "script", "style", "textarea"].iter().any(|name| {
        rest.get(..name.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(name))
            && !rest[name.len()..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// What a wikilink or reference was replaced with while settling.
#[derive(Debug, Clone)]
pub(crate) enum Token {
    Wiki(WikiLink),
    /// A reference's label with its escapes removed.
    Reference(String),
}

impl Token {
    /// The text a reader sees for it.
    pub(crate) fn text(&self) -> &str {
        match self {
            Token::Wiki(link) => link.text(),
            Token::Reference(label) => label,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Settle {
    Comments,
    Wikilinks,
    WikilinksAndReferences,
}

// Each token is two private-use characters, high then low half of its index.
// Text that already holds characters from these planes has them replaced
// first, so every such character in settled text is a token.
const TOKEN_HIGH: u32 = 0xF0000;
const TOKEN_LOW: u32 = 0x10_0000;

pub(crate) fn is_token_char(c: char) -> bool {
    c as u32 >= TOKEN_HIGH
}

/// Replaces characters that would read as tokens.
pub(crate) fn without_token_chars(text: &str) -> String {
    text.chars()
        .map(|c| if is_token_char(c) { '\u{fffd}' } else { c })
        .collect()
}

fn push_token(out: &mut String, index: usize) {
    let high = u32::try_from(index >> 16)
        .ok()
        .filter(|&h| h < 0xFFFE)
        .expect("fewer than 2^32 links");
    out.push(char::from_u32(TOKEN_HIGH + high).expect("plane 15"));
    out.push(char::from_u32(TOKEN_LOW + (index as u32 & 0xFFFF)).expect("plane 16"));
}

/// The token at the start of `s`: its index and length in bytes.
pub(crate) fn token_at(s: &str) -> Option<(usize, usize)> {
    let mut chars = s.chars();
    let high = chars.next()? as u32;
    let low = chars.next()? as u32;
    if !(TOKEN_HIGH..TOKEN_LOW).contains(&high) || low < TOKEN_LOW {
        return None;
    }
    Some((
        (((high - TOKEN_HIGH) as usize) << 16) | (low - TOKEN_LOW) as usize,
        8,
    ))
}

/// `s` with each token replaced by `with(token)`. A token character that is
/// not part of a token is dropped.
pub(crate) fn replace_tokens(s: &str, mut with: impl FnMut(usize) -> String) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find(is_token_char) {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        match token_at(rest) {
            Some((index, len)) => {
                out.push_str(&with(index));
                rest = &rest[len..];
            }
            None => rest = &rest[rest.chars().next().map_or(0, char::len_utf8)..],
        }
    }
    out.push_str(rest);
    out
}

/// Removes comments outside kept code and, depending on `mode`, replaces
/// wikilinks and references outside it with tokens. Either can change what
/// is code: removing a comment can close a fence, and a link that runs into
/// a code span takes its opening backtick. So the text is parsed again after
/// each change, until nothing outside code is left to remove or replace.
/// The text must not hold token characters.
///
/// With [`Kept::Published`], what the app shows as a comment is removed as
/// well: a `%%` in a code span pairs differently when the span is not kept,
/// and text the writer sees hidden must not be published. The marker lines
/// of column layouts stay, without their tokens other than widths.
pub(crate) fn settle(
    mut text: String,
    frontmatter: bool,
    mode: Settle,
    kept: Kept,
) -> (String, Vec<Token>) {
    let mut tokens = Vec::new();
    loop {
        let code = code_ranges(&text, frontmatter, kept);
        let mut comments = comments_outside(&text, &code);
        if kept == Kept::Published {
            comments.extend(comments_outside(
                &text,
                &code_ranges(&text, frontmatter, Kept::AllCode),
            ));
            comments = scan::merge(comments);
            // A published note keeps its column layouts.
            comments = comments
                .into_iter()
                .flat_map(|c| columns::published_marker(&text, &c).unwrap_or_else(|| vec![c]))
                .collect();
        }
        if !comments.is_empty() {
            text = scan::remove(&text, &comments);
            continue;
        }
        if mode == Settle::Comments {
            return (text, tokens);
        }
        let mut misses = scan::Misses::default();
        let found = scan::scan(&text, &code, |s, at| {
            if mode == Settle::WikilinksAndReferences
                && let Some((len, label)) = misses.reference(s, at)
            {
                return Some((len, Token::Reference(unescape(&s[label]))));
            }
            misses
                .wikilink(s, at, || wikilink_clear_of(s, at, &code))
                .map(|raw| (raw.len, Token::Wiki(WikiLink::from_raw(&text, at, &raw))))
        });
        if found.is_empty() {
            return (text, tokens);
        }
        let mut out = String::with_capacity(text.len());
        let mut at = 0;
        for (range, token) in found {
            out.push_str(&text[at..range.start]);
            push_token(&mut out, tokens.len());
            tokens.push(token);
            at = range.end;
        }
        out.push_str(&text[at..]);
        text = out;
    }
}

/// `gsub(/\\(.)/, '\1')`: a backslash before any character but a line break
/// is dropped.
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\'
            && let Some(&next) = chars.peek().filter(|&&n| n != '\n')
        {
            out.push(next);
            chars.next();
            continue;
        }
        out.push(c);
    }
    out
}

pub(crate) fn comments_outside(text: &str, code: &[Range<usize>]) -> Vec<Range<usize>> {
    scan::scan(text, code, |s, _| scan::comment_at(s).map(|len| (len, ())))
        .into_iter()
        .map(|(r, ())| r)
        .collect()
}

/// The wikilink at the start of `s` (at `at` in the text), unless it ends
/// inside one of `skip`: a link that runs into code is text. Code wholly
/// inside a link, as in `[[Title|`alias`]]`, does not stop it.
fn wikilink_clear_of(s: &str, at: usize, skip: &[Range<usize>]) -> Option<scan::RawWikiLink> {
    scan::wikilink_at(s).filter(|raw| {
        let end = at + raw.len;
        !skip.iter().any(|c| c.start < end && end <= c.end)
    })
}

pub(crate) fn wikilinks_outside(text: &str, skip: &[Range<usize>]) -> Vec<WikiLink> {
    let mut misses = scan::Misses::default();
    scan::scan(text, skip, |s, at| {
        misses
            .wikilink(s, at, || wikilink_clear_of(s, at, skip))
            .map(|raw| (raw.len, WikiLink::from_raw(text, at, &raw)))
    })
    .into_iter()
    .map(|(_, link)| link)
    .collect()
}

fn inside(ranges: &[Range<usize>], at: usize) -> bool {
    ranges.iter().any(|r| r.contains(&at))
}

fn overlaps(ranges: &[Range<usize>], r: &Range<usize>) -> bool {
    ranges.iter().any(|c| c.start < r.end && r.start < c.end)
}

/// `ranges` moved back by `by` and cut to `0..len`.
fn shift(ranges: &[Range<usize>], by: usize, len: usize) -> Vec<Range<usize>> {
    ranges
        .iter()
        .filter(|r| r.end > by)
        .map(|r| r.start.saturating_sub(by)..(r.end - by).min(len))
        .collect()
}

struct LineStarts<'t> {
    text: &'t str,
    starts: Vec<usize>,
}

impl LineStarts<'_> {
    fn new(text: &str) -> LineStarts<'_> {
        let mut starts = vec![0];
        starts.extend(text.match_indices('\n').map(|(i, _)| i + 1));
        LineStarts { text, starts }
    }

    fn offset(&self, line: usize, column: usize) -> usize {
        let len = self.text.len();
        let start = self
            .starts
            .get(line.saturating_sub(1))
            .copied()
            .unwrap_or(len);
        (start + column).min(len)
    }

    /// A node's source position as a byte range on character boundaries.
    /// Comrak's columns are 1-based bytes and its end is inclusive.
    fn range(&self, pos: Sourcepos) -> Range<usize> {
        let mut start = self.offset(pos.start.line, pos.start.column.saturating_sub(1));
        let mut end = self.offset(pos.end.line, pos.end.column).max(start);
        while !self.text.is_char_boundary(start) {
            start -= 1;
        }
        while !self.text.is_char_boundary(end) {
            end += 1;
        }
        start..end
    }
}
