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
mod date_links;
pub mod drawing;
pub mod highlight;
mod html;
mod images;
pub mod line;
pub mod live_list;
mod note_links;
pub mod publish;
pub(crate) mod scan;

use std::ops::Range;

use comrak::nodes::{AstNode, NodeValue, Sourcepos};
use comrak::{Arena, Options, parse_document};

pub use date_links::{merge_date_words, merge_date_words_except};
pub use html::{LinkView, RenderOptions, render_html};
pub use images::{KnownImages, title_without_new_images, without_new_images};
pub use note_links::{
    day_label, encode_segment, file_name, note_link, note_path_title, percent_decode,
    wikilinks_to_markdown, without_copy_number,
};

/// Where a note's code, comments and wikilinks are. Ranges are byte offsets
/// into the parsed text.
#[derive(Debug, Clone)]
pub struct Document {
    code: Vec<Range<usize>>,
    comments: Vec<Range<usize>>,
    wikilinks: Vec<WikiLink>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikiLink {
    /// The whole link, from `[[` (or `![[`) to `]]`.
    pub range: Range<usize>,
    /// Written `![[...]]`.
    pub embed: bool,
    /// The note title, with surrounding whitespace removed.
    pub title: String,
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
        WikiLink {
            range: at..at + raw.len,
            embed: raw.embed,
            title: scan::strip(&text[at + raw.title.start..at + raw.title.end]).to_string(),
            alias: raw
                .alias
                .as_ref()
                .map(|r| text[at + r.start..at + r.end].to_string()),
        }
    }
}

/// Parses a note. Never fails: any text is a note.
pub fn parse(source: &str) -> Document {
    let fm_len = scan::frontmatter_len(source).unwrap_or(0);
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
    Document {
        code,
        comments,
        wikilinks,
    }
}

impl Document {
    /// Code spans and code blocks.
    pub fn code(&self) -> &[Range<usize>] {
        &self.code
    }

    /// Comments, delimiters included.
    pub fn comments(&self) -> &[Range<usize>] {
        &self.comments
    }

    /// Wikilinks outside code and comments, frontmatter included.
    pub fn wikilinks(&self) -> &[WikiLink] {
        &self.wikilinks
    }
}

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
    match kept {
        Kept::AllCode => code_sets(text, frontmatter).0,
        Kept::Published if opens_raw_html(text) => Vec::new(),
        Kept::Published => code_sets(text, frontmatter).1,
    }
}

/// All code, and the fenced blocks publishing keeps when the note opens no
/// raw HTML block, from one parse.
fn code_sets(text: &str, frontmatter: bool) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
    let fm_len = if frontmatter {
        scan::frontmatter_len(text).unwrap_or(0)
    } else {
        0
    };
    let arena = Arena::new();
    let root = parse_document(&arena, &text[fm_len..], &options());
    code_in(root, text, fm_len)
}

/// [`code_sets`] of `text`, whose part from `fm_len` on was parsed as `root`.
fn code_in<'a>(
    root: &'a AstNode<'a>,
    text: &str,
    fm_len: usize,
) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
    let body = &text[fm_len..];
    let lines = LineStarts::new(body);
    let (mut all, mut published) = (Vec::new(), Vec::new());
    for node in root.descendants() {
        let data = node.data();
        let r = match &data.value {
            NodeValue::CodeBlock(block) => {
                let r = lines.range(data.sourcepos);
                let at = r.start + fm_len;
                if block.fenced && (at == 0 || text[..at].ends_with("\n\n")) {
                    published.push(at..r.end + fm_len);
                }
                r
            }
            NodeValue::Code(_) => {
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
        all.push(r.start + fm_len..r.end + fm_len);
    }
    (scan::merge(all), scan::merge(published))
}

fn opens_raw_html(text: &str) -> bool {
    text.split('\n').any(opens_raw_html_block)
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
///
/// Also answers the kept code of the settled text.
pub(crate) fn settle(
    mut text: String,
    frontmatter: bool,
    mode: Settle,
    kept: Kept,
) -> (String, Vec<Token>, Vec<Range<usize>>) {
    let mut tokens = Vec::new();
    loop {
        let (all_code, published_code) = code_sets(&text, frontmatter);
        let (code, comments) = match kept {
            Kept::AllCode => {
                let comments = comments_outside(&text, &all_code);
                (all_code, comments)
            }
            Kept::Published => {
                let code = if opens_raw_html(&text) {
                    Vec::new()
                } else {
                    published_code
                };
                // A comment opened in the frontmatter ends with it: past the
                // closing `---` the frontmatter would be published as text.
                let fm = frontmatter.then(|| scan::frontmatter_len(&text)).flatten();
                let body = |code: &[Range<usize>]| {
                    scan::merge(code.iter().cloned().chain(fm.map(|len| 0..len)).collect())
                };
                let mut comments = comments_outside(&text, &body(&code));
                comments.extend(comments_outside(&text, &body(&all_code)));
                if let Some(len) = fm {
                    let close = text[..len].rfind("\n---").unwrap_or(len);
                    comments.extend(comments_outside(&text[..close], &[]));
                }
                // A published note keeps its column layouts.
                let comments = scan::merge(comments)
                    .into_iter()
                    .flat_map(|c| columns::published_marker(&text, &c).unwrap_or_else(|| vec![c]))
                    .collect();
                (code, comments)
            }
        };
        if !comments.is_empty() {
            text = scan::remove(&text, &comments);
            continue;
        }
        if mode == Settle::Comments {
            return (text, tokens, code);
        }
        let mut misses = scan::Misses::default();
        let found = scan::scan(&text, &code, |s, at| {
            if mode == Settle::WikilinksAndReferences
                && let Some((len, label)) = misses.reference(s, at)
            {
                return Some((len, Token::Reference(unescape(&s[label]))));
            }
            // A Markdown link to a note's file resolves as a wikilink does,
            // so a note that is not published never shows its name.
            if mode == Settle::WikilinksAndReferences
                && let Some(found) = misses.note_link(s, at, || note_links::note_link_at(s))
            {
                let len = found.len;
                return Some((len, Token::Wiki(found.wikilink(&text, at))));
            }
            misses
                .wikilink(s, at, || wikilink_clear_of(s, at, &code))
                .map(|raw| (raw.len, Token::Wiki(WikiLink::from_raw(&text, at, &raw))))
        });
        if found.is_empty() {
            return (text, tokens, code);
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
pub(crate) fn unescape(s: &str) -> String {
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

/// Plain `words` with what Markdown would read as formatting escaped. A `_`
/// between letters, as in `snake_case`, is none. The client's `FORMATTING` in
/// `references.ts` has the same rules.
pub fn escaped(words: &str) -> String {
    let mut out = String::with_capacity(words.len());
    let mut before = None;
    for (at, c) in words.char_indices() {
        let rest = &words[at + c.len_utf8()..];
        let formats = match c {
            '[' | ']' | '\\' | '*' | '`' | '~' | '<' => true,
            '_' => {
                !before.is_some_and(char::is_alphanumeric)
                    || !rest.starts_with(char::is_alphanumeric)
            }
            // Between the two, as highlights are found by "==" alone.
            '=' => before == Some('='),
            '&' => rest.split_once(';').is_some_and(|(name, _)| {
                let name = name.strip_prefix('#').unwrap_or(name);
                !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric())
            }),
            _ => false,
        };
        if formats {
            out.push('\\');
        }
        out.push(c);
        before = Some(c);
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
