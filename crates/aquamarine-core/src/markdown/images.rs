//! Text from an AI that has read outside text must not load an image from
//! an address it made up: the address can carry what it read. This turns
//! such images into links.
//!
//! The app's editor, the published page and an exported file each parse
//! Markdown a little differently, and a later write can complete what an
//! earlier one began. So nothing here asks where a parser finds an image.
//! Each `![` that the record did not have loses its `!`, unless it has one
//! of the few plain forms that every parser reads alike. An image needs its
//! `!`, so whatever else the text holds, or is given later, can't make one.
//! In the same way each `<` that could open a tag becomes `&lt;`, unless it
//! is in a code block of the one form that every parser reads as code.
//!
//! What the record had stays as it was written when it can load nothing, or
//! nothing that the record did not load already, wherever it stands now.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, Options, parse_document};

use super::scan;

/// What the record already holds, which its images may go on loading.
#[derive(Default)]
pub struct KnownImages {
    /// Each block, with which parts of it did not show.
    blocks: HashSet<(String, Hidden)>,
    /// Each complete `![…](…)`, `![…][…]` or `![…]`, and what hid it.
    images: HashSet<(String, [bool; 5])>,
    /// The addresses of the images that show.
    addresses: HashSet<String>,
    /// Each whole tag that loads nothing, or that is HTML where it stands.
    tags: HashSet<String>,
    /// Each whole tag that could load something, also those in code.
    loading: HashSet<String>,
    /// Each `[…]:` at the end of a line, as in `for x in [1, 2]:`.
    labels: HashSet<String>,
    /// Each line from a `![` on that goes on below, as in `vec![`.
    openings: HashSet<String>,
}

impl KnownImages {
    /// Of each text of the record, read apart from the others.
    pub fn of<T: AsRef<str>>(stored: &[T]) -> Self {
        let mut known = Self::default();
        for text in stored {
            known.add(text.as_ref());
        }
        known
    }

    fn add(&mut self, stored: &str) {
        let mut shows = Shows::default();
        let views = Views::read(stored, |root| shows = Shows::of(root));
        for range in blocks(stored) {
            let block = &stored[range.clone()];
            let closes = closes(block);
            let mut label_end = 0;
            for (at, _) in block.match_indices("![") {
                if let Some(&end) = closes.get(&(at + 1))
                    && end - at < LONGEST
                    && block[at..end].contains('\n')
                {
                    self.openings.insert(first_line(&block[at..]).to_string());
                }
                // One in the label of another doesn't show.
                if at >= label_end
                    && !block[..at].ends_with('\\')
                    && let Some(image) = complete(block, at + 1, &closes)
                {
                    if image.ends_with(')') {
                        label_end = at + 1 + image.len();
                    }
                    let hidden = views.hides(range.start + at);
                    self.images.insert((image.to_string(), hidden));
                }
            }
            for (at, _) in block.match_indices('<') {
                if let Some(tag) = whole_tag(&block[at..]) {
                    let set = if tag.loads() {
                        &mut self.loading
                    } else {
                        &mut self.tags
                    };
                    set.insert(tag.text.to_string());
                }
            }
            for (end, _) in block.match_indices("]:") {
                if let Some(open) = block[..end].rfind(['[', ']'])
                    && is_blank_line(&block[end + 2..])
                {
                    self.labels.insert(block[open..end + 2].to_string());
                }
            }
            self.blocks
                .insert((block.to_string(), views.within(&range)));
        }
        let (addresses, tags) = shown(stored, shows);
        self.addresses.extend(addresses);
        if tags.iter().any(|tag| self.loading.contains(tag)) {
            // A plain viewer reads the comments and the frontmatter too.
            let viewed = Shows::read(stored, &Options::default()).tags.found;
            let viewed: HashSet<String> = viewed.into_iter().collect();
            self.tags
                .extend(tags.into_iter().filter(|tag| viewed.contains(tag)));
        }
    }
}

/// The addresses, as written, of the images of `stored` that show, and of
/// the link definitions that an image can use. Also the tags that are HTML
/// and no text or code. `shows` is what the parser finds in `stored`.
fn shown(stored: &str, mut shows: Shows) -> (Vec<String>, Vec<String>) {
    let commented = ["%%", "<!--"].iter().any(|open| stored.contains(open));
    let shown = if commented {
        let all = super::Kept::AllCode;
        super::settle(stored.to_string(), true, super::Settle::Comments, all).0
    } else {
        stored.to_string()
    };
    let body = &shown[scan::frontmatter_len(&shown).unwrap_or(0)..];
    let written: Vec<Target> = body
        .match_indices("](")
        .map(|(at, _)| &body[at + 2..])
        .chain(
            body.match_indices("]:")
                .map(|(at, _)| body[at + 2..].trim_start()),
        )
        .filter_map(target)
        .collect();
    // An image for each definition, so that the parser says which of them an
    // image can use.
    let uses: String = body
        .match_indices("]:")
        .filter_map(|(end, _)| {
            let open = body[..end].rfind(['[', ']'])?;
            let name = body[open..end].strip_prefix('[')?;
            let name: Vec<&str> = name.split_whitespace().collect();
            Some(format!("![][{}]\n\n", name.join(" ")))
        })
        .collect();
    if commented || !uses.is_empty() {
        shows = Shows::read(&format!("{uses}{body}"), &super::options());
    }
    let loaded: HashSet<String> = shows.images.into_iter().flatten().collect();
    if loaded.is_empty() {
        return (Vec::new(), shows.tags.found);
    }
    // The parser answers an address without its character references.
    let alone: String = written
        .iter()
        .map(|target| format!("![](<{}>)\n\n", target.address))
        .collect();
    let addresses = written
        .iter()
        .zip(Shows::read(&alone, &super::options()).images)
        .filter(|(_, read)| read.iter().any(|address| loaded.contains(address)))
        .map(|(target, _)| target.address.to_string())
        .collect();
    (addresses, shows.tags.found)
}

/// What the parser finds in a text.
#[derive(Default)]
struct Shows {
    /// The addresses of the images in each block.
    images: Vec<Vec<String>>,
    tags: LiveTags,
}

impl Shows {
    fn read(text: &str, options: &Options) -> Self {
        let arena = Arena::new();
        Self::of(parse_document(&arena, text, options))
    }

    fn of<'a>(root: &'a AstNode<'a>) -> Self {
        let mut tags = LiveTags::default();
        let mut images = |block: &'a AstNode<'a>| {
            block
                .descendants()
                .filter_map(|node| match &node.data().value {
                    // In the label of an image, both are only words.
                    NodeValue::Image(image) => (!in_label(node)).then(|| image.url.clone()),
                    NodeValue::HtmlInline(html) => {
                        if !in_label(node) {
                            tags.read(html);
                        }
                        None
                    }
                    NodeValue::HtmlBlock(block) => {
                        tags.read(&block.literal);
                        None
                    }
                    _ => None,
                })
                .collect()
        };
        Self {
            images: root.children().map(&mut images).collect(),
            tags,
        }
    }
}

fn in_label<'a>(node: &'a AstNode<'a>) -> bool {
    node.ancestors()
        .skip(1)
        .take_while(|above| !above.data().value.block())
        .any(|above| matches!(above.data().value, NodeValue::Image(_)))
}

/// The whole tags of a text's HTML, without those that an element around
/// them makes text.
#[derive(Default)]
struct LiveTags {
    found: Vec<String>,
    /// The name of the element whose content is text.
    inside: Option<String>,
    /// Whether what follows can be a part of something that is no tag here.
    unsure: bool,
}

impl LiveTags {
    fn read(&mut self, html: &str) {
        let mut rest = html;
        while !self.unsure
            && let Some(at) = rest.find('<')
        {
            rest = &rest[at..];
            if let Some(name) = &self.inside {
                let closes = rest.get(2..2 + name.len());
                if rest.starts_with("</") && closes.is_some_and(|n| n.eq_ignore_ascii_case(name)) {
                    // A script can go on after its first end.
                    if name != "script" && name != "plaintext" {
                        self.inside = None;
                    }
                }
                rest = &rest[1..];
            } else if let Some(tag) = whole_tag(rest) {
                let name = tag.name.to_ascii_lowercase();
                if name != "base" && !is_raw(&name) {
                    self.found.push(tag.text.to_string());
                }
                if HIDING.contains(&name.as_str()) {
                    self.inside = Some(name);
                }
                rest = &rest[tag.text.len()..];
            } else if let Some(comment) = rest.strip_prefix("<!--") {
                let (_, after) = comment.split_once("-->").unwrap_or_default();
                self.unsure = after.is_empty();
                rest = after;
            } else if let Some(end) = rest.strip_prefix("</")
                && let Some(len) = end.find(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                && end[len..].starts_with('>')
            {
                rest = &end[len..];
            } else if rest[1..].starts_with(|c: char| c.is_whitespace()) {
                rest = &rest[1..];
            } else {
                // Its quotes could hold what follows.
                self.unsure = true;
            }
        }
    }
}

/// The elements whose content a browser reads as text or leaves out.
const HIDING: [&str; 12] = [
    "iframe",
    "noembed",
    "noframes",
    "noscript",
    "plaintext",
    "script",
    "select",
    "style",
    "template",
    "textarea",
    "title",
    "xmp",
];

/// A tag on one line, from its `<` to its `>`.
struct Tag<'a> {
    text: &'a str,
    name: &'a str,
    attributes: Vec<(&'a str, &'a str)>,
}

/// The tag at the start of `rest`, when every parser and every browser ends
/// it at the same `>`.
fn whole_tag(rest: &str) -> Option<Tag<'_>> {
    let word = |s: &str, more: &str| {
        s.find(|c: char| !c.is_ascii_alphanumeric() && !more.contains(c))
            .unwrap_or(s.len())
    };
    let inner = rest.strip_prefix('<')?;
    inner
        .starts_with(|c: char| c.is_ascii_alphabetic())
        .then_some(())?;
    let (name, mut left) = inner.split_at(word(inner, "-"));
    let mut attributes = Vec::new();
    loop {
        let next = left.trim_start_matches(' ');
        if let Some(after) = next.strip_prefix("/>").or_else(|| next.strip_prefix('>')) {
            let text = &rest[..rest.len() - after.len()];
            return Some(Tag {
                text,
                name,
                attributes,
            });
        }
        // Each attribute stands apart.
        let (attribute, after) = next.split_at(word(next, "-_:"));
        (next.len() < left.len() && !attribute.is_empty()).then_some(())?;
        let Some(value) = after.strip_prefix('=') else {
            attributes.push((attribute, ""));
            left = after;
            continue;
        };
        let (value, after) = match value.chars().next()? {
            quote @ ('"' | '\'') => value[1..].split_once(quote)?,
            _ => value.split_at(word(value, "-_.:#%")),
        };
        if value.contains(|c: char| c.is_control() || "<>`".contains(c)) || value.contains("%%") {
            return None;
        }
        attributes.push((attribute, value));
        left = after;
    }
}

impl Tag<'_> {
    /// Whether it could load something, or make other text load something.
    fn loads(&self) -> bool {
        let is = |names: &[&str], name: &str| names.iter().any(|n| n.eq_ignore_ascii_case(name));
        is(&["base", "link", "meta"], self.name)
            || is_raw(self.name)
            || self.attributes.iter().any(|(name, value)| {
                let quiet = is(&QUIET, name)
                    || is(&["href"], name) && is(&["a", "area"], self.name)
                    // Without one of these it has no address.
                    || is(&["style"], name) && !value.contains(['(', '\\', '&', '@']);
                !quiet
            })
    }
}

/// Attributes that load nothing in any element.
const QUIET: [&str; 33] = [
    "align",
    "alt",
    "border",
    "cellpadding",
    "cellspacing",
    "checked",
    "cite",
    "class",
    "color",
    "colspan",
    "datetime",
    "dir",
    "disabled",
    "face",
    "headers",
    "height",
    "hidden",
    "id",
    "lang",
    "name",
    "open",
    "rel",
    "reversed",
    "role",
    "rowspan",
    "scope",
    "size",
    "span",
    "start",
    "target",
    "title",
    "valign",
    "width",
];

/// Where a text has code, comments as the app reads them, comments as a
/// published page does, and HTML. They are kept apart, as each reader shows
/// what another hides: the app's editor, for one, shows a comment's images.
/// The last is [`plain_fences`].
type Hidden = [Vec<Range<usize>>; 5];

struct Views {
    hidden: Hidden,
    /// [`plain_fences`] that stand right under a line of words.
    under_words: Vec<Range<usize>>,
}

impl Views {
    fn of(text: &str) -> Self {
        Self::read(text, |_| ())
    }

    /// `see` gets the parsed text, without its frontmatter.
    fn read(text: &str, see: impl for<'a> FnOnce(&'a AstNode<'a>)) -> Self {
        // The parser ends a line at a lone carriage return, and its places
        // are read by line feeds.
        let text = &lone_returns_as_feeds(text);
        let frontmatter = 0..scan::frontmatter_len(text).unwrap_or(0);
        let body = frontmatter.end;
        let arena = Arena::new();
        let root = parse_document(&arena, &text[body..], &super::options());
        see(root);
        let html = scan::merge(html_blocks(root, text, body));
        let top = top_fences(root, text, body);
        let (code, mut published) = super::code_in(root, text, body);
        // It keeps less as code and so can pair `%%` differently.
        if super::opens_raw_html(text) {
            published.clear();
        }
        let mut quiet = code;
        quiet.push(frontmatter);
        let quiet = scan::merge(quiet);
        let comments = [&quiet, &published].map(|keeps| super::comments_outside(text, keeps));
        let [app, page] = comments;
        let (fences, under_words) = plain_fences(text, top, [&app, &page]);
        Self {
            hidden: [quiet, app, page, html, fences],
            under_words,
        }
    }

    fn hides(&self, at: usize) -> [bool; 5] {
        self.hidden.each_ref().map(|ranges| holds(ranges, at))
    }

    fn within(&self, block: &Range<usize>) -> Hidden {
        self.hidden.each_ref().map(|ranges| {
            ranges[ranges.partition_point(|r| r.end <= block.start)..]
                .iter()
                .take_while(|r| r.start < block.end)
                .map(|r| r.start.saturating_sub(block.start)..r.end.min(block.end) - block.start)
                .collect()
        })
    }
}

/// `text` at the same length.
fn lone_returns_as_feeds(text: &str) -> String {
    let mut chars = text.chars().peekable();
    let mut out = String::with_capacity(text.len());
    while let Some(c) = chars.next() {
        let lone = c == '\r' && chars.peek() != Some(&'\n');
        out.push(if lone { '\n' } else { c });
    }
    out
}

/// The HTML blocks of `text`, whose part from `from` on was parsed as `root`.
fn html_blocks<'a>(root: &'a AstNode<'a>, text: &str, from: usize) -> Vec<Range<usize>> {
    let lines = super::LineStarts::new(&text[from..]);
    root.descendants()
        .filter(|node| matches!(node.data().value, NodeValue::HtmlBlock(_)))
        .map(|node| {
            let range = lines.range(node.data().sourcepos);
            range.start + from..range.end + from
        })
        .collect()
}

/// Those of the code blocks `top` that every parser reads as code, whole:
/// between two equal fences at the left margin, after a blank line or at the
/// start of the text. Then those right under a paragraph of plain words, which
/// only what the record had relies on. All other code counts as text here, as
/// some parser shows it as HTML.
fn plain_fences(
    text: &str,
    top: Vec<Range<usize>>,
    comments: [&[Range<usize>]; 2],
) -> (Vec<Range<usize>>, Vec<Range<usize>>) {
    let (mut out, mut under_words) = (Vec::new(), Vec::new());
    if top.is_empty() {
        return (out, under_words);
    }
    // An exported file has no frontmatter to a plain viewer.
    let arena = Arena::new();
    let root = parse_document(&arena, text, &Options::default());
    let viewer: HashSet<_> = top_fences(root, text, 0).into_iter().collect();
    let mut read = 0;
    for fence in top {
        // Comments wholly in the block are left to `without_comments`.
        let in_comment = comments.iter().any(|ranges| {
            ranges[ranges.partition_point(|r| r.end <= fence.start)..]
                .iter()
                .take_while(|r| r.start < fence.end)
                .any(|r| r.start < fence.start || r.end > fence.end)
        });
        let after_blank = follows_blank_line(&text[..fence.start]);
        if viewer.contains(&fence)
            && !in_comment
            && (after_blank || follows_words(&text[read..fence.start]))
            // One parser reads marks with a tab after them as text.
            && ends_line(&text[fence.end..])
            && is_plain_fence(&text[fence.clone()])
            // Publishing can leave out the comments in code as well.
            && without_comments(&text[fence.clone()]).is_some_and(|block| is_plain_fence(&block))
        {
            // Whatever opens before the block and may not end before it.
            if opens_across_lines(&text[read..fence.start]) {
                break;
            }
            read = fence.end;
            let set = if after_blank {
                &mut out
            } else {
                &mut under_words
            };
            set.push(fence);
        }
    }
    (out, under_words)
}

/// Whether `before` ends in a paragraph of plain words at the left margin.
fn follows_words(before: &str) -> bool {
    let Some(before) = before.strip_suffix('\n') else {
        return false;
    };
    let mut lines = before
        .rsplit('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .take_while(|line| !line.trim_matches([' ', '\t']).is_empty())
        .peekable();
    lines.peek().is_some()
        && lines.all(|line| {
            line.starts_with(|c: char| c.is_ascii_alphabetic())
                && line
                    .chars()
                    .all(|c| c.is_alphanumeric() || " .,:;!?'\"()/-".contains(c))
        })
}

/// The fenced code blocks of `text` that are in no other block, without the
/// end of their last line. Its part from `from` on was parsed as `root`.
fn top_fences<'a>(root: &'a AstNode<'a>, text: &str, from: usize) -> Vec<Range<usize>> {
    let body = &text[from..];
    let lines = super::LineStarts::new(body);
    root.children()
        .filter_map(|node| match &node.data().value {
            NodeValue::CodeBlock(block) if block.fenced => {
                let range = lines.range(node.data().sourcepos);
                let len = body[range.clone()].trim_end().len();
                Some(range.start + from..range.start + from + len)
            }
            _ => None,
        })
        .collect()
}

fn follows_blank_line(before: &str) -> bool {
    let Some(before) = before.strip_suffix('\n') else {
        return before.is_empty();
    };
    let line = &before[before.rfind('\n').map_or(0, |at| at + 1)..];
    line.trim_end_matches('\r')
        .chars()
        .all(|c| c == ' ' || c == '\t')
}

fn ends_line(after: &str) -> bool {
    after.is_empty() || after.starts_with('\n') || after.starts_with("\r\n")
}

fn is_plain_fence(block: &str) -> bool {
    let mut lines = block.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l));
    let (Some(first), Some(last)) = (lines.next(), lines.next_back()) else {
        return false;
    };
    let info = first.trim_start_matches(['`', '~']);
    let fence = &first[..first.len() - info.len()];
    fence == last
        && (fence.trim_matches('`').is_empty() || fence.trim_matches('~').is_empty())
        && is_plain_info(info)
        // One parser ends a block at marks that another reads as its text.
        && lines.all(|line| {
            let start = line.trim_start();
            !start.starts_with("```") && !start.starts_with("~~~") && !line.contains('\r')
        })
        // A comment or a link definition from outside could end in the block.
        && !block.contains("%%")
        && block.match_indices("]:").all(|(end, _)| {
            let open = block[..end].rfind(['[', ']', '\n', '\r']);
            open.is_some_and(|at| {
                block[at..].starts_with('[') && !is_escaped(block.as_bytes(), at)
            })
        })
}

fn is_plain_info(info: &str) -> bool {
    info.chars()
        .all(|c| c.is_ascii_alphanumeric() || "_+#.-".contains(c))
}

/// `block` without its HTML comments, when it holds the whole of each.
fn without_comments(block: &str) -> Option<String> {
    let mut out = String::with_capacity(block.len());
    let mut rest = block;
    while let Some((before, comment)) = rest.split_once("<!--") {
        out.push_str(before);
        rest = comment.split_once("-->")?.1;
    }
    out.push_str(rest);
    (!out.contains("-->")).then_some(out)
}

/// Whether something in `text` can go on across blank lines for one parser,
/// so that what follows is not where another parser finds it: raw HTML, a
/// code block without a sure end, or the title of a link definition.
fn opens_across_lines(text: &str) -> bool {
    let html = text.match_indices('<').any(|(at, _)| {
        let rest = &text[at + 1..];
        rest.starts_with('?')
            || rest.starts_with('!') && !is_short_comment(rest)
            || is_raw(rest.strip_prefix('/').unwrap_or(rest))
    });
    // A comment that is left out can take a fence with it, or make one.
    let joined =
        text.contains(['`', '~']) && ["%%", "<!--", "-->"].iter().any(|part| text.contains(part));
    html || joined
        || !fences_end(text)
        || text.match_indices("]:").any(|(at, _)| {
            let mut lines = text[at + 2..].split(['\n', '\r']);
            // An address on the next line can take the marks of a fence, and a
            // title can start on the next line.
            let near = [lines.next(), lines.next()].map(Option::unwrap_or_default);
            // A name can start before a fence and end after it.
            let name = text[..at].rfind(['[', ']', '\n', '\r']);
            !name.is_some_and(|open| text[open..].starts_with('['))
                || near[0].trim().is_empty()
                || near.iter().any(|line| line.contains(['"', '\'', '(']))
        })
}

/// Whether the lines of `text` that look like fences are pairs with the same
/// marks at the same depth, as those of a code block in a list are.
fn fences_end(text: &str) -> bool {
    let mut open: Option<(&str, &str)> = None;
    for line in text.split(['\n', '\r']) {
        // A line with less before it can end the list, and the block with it.
        if open.is_some_and(|(depth, _)| !line.trim().is_empty() && !line.starts_with(depth)) {
            return false;
        }
        let start = line.trim_start_matches(|c: char| {
            c.is_whitespace() || c.is_ascii_digit() || "\0>*+-.)".contains(c)
        });
        if !start.starts_with("```") && !start.starts_with("~~~") {
            continue;
        }
        let depth = &line[..line.len() - start.len()];
        let info = start.trim_start_matches(['`', '~']);
        let marks = &start[..start.len() - info.len()];
        open = match open {
            None if is_plain_info(info) => Some((depth, marks)),
            Some(opened) if opened == (depth, marks) && info.is_empty() => None,
            _ => return false,
        };
    }
    open.is_none()
}

/// Whether `rest`, after a `<`, is a comment on one line that every parser
/// ends in the same place.
fn is_short_comment(rest: &str) -> bool {
    rest.strip_prefix("!--").is_some_and(|inner| {
        inner.starts_with(|c: char| c.is_alphanumeric() || c == ' ')
            && inner
                .find(['\n', '\r', '<', '>'])
                .is_some_and(|end| inner[..end].ends_with("--") && inner[end..].starts_with('>'))
            && inner.find("--") == inner.find("-->")
    })
}

/// Whether `rest`, after a `<`, opens an element whose text is no Markdown,
/// up to its closing tag.
fn is_raw(rest: &str) -> bool {
    names_one(rest, &["pre", "script", "style", "textarea"])
}

/// Whether the tag at the start of `rest` has no `>` yet outside its quotes.
fn is_open_tag(rest: &str) -> bool {
    let (mut quote, mut before) = (None, '<');
    for c in rest.chars().take(LONGEST) {
        match quote {
            Some(open) if open == c => quote = None,
            Some(_) => {}
            None if c == '>' => return false,
            None if before == '=' && matches!(c, '"' | '\'') => quote = Some(c),
            None => {}
        }
        if !c.is_whitespace() {
            before = c;
        }
    }
    true
}

/// The elements that a change turns into text and that hid what they hold.
const HIDES_TEXT: [&str; 3] = ["script", "style", "textarea"];

/// Whether `rest`, after a `<`, opens an element whose text can load things.
fn is_script(rest: &str) -> bool {
    names_one(rest, &["script", "style"])
}

fn names_one(rest: &str, names: &[&str]) -> bool {
    names.iter().any(|name| {
        rest.get(..name.len())
            .is_some_and(|start| start.eq_ignore_ascii_case(name))
            && !rest[name.len()..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '-')
    })
}

/// Whether one of `ranges`, which are in order, holds `at`.
fn holds(ranges: &[Range<usize>], at: usize) -> bool {
    holder(ranges, at).is_some()
}

fn holder(ranges: &[Range<usize>], at: usize) -> Option<&Range<usize>> {
    ranges
        .get(ranges.partition_point(|r| r.end <= at))
        .filter(|r| r.start <= at)
}

/// `text` with each image a link when its address is neither in `known` nor
/// `allowed`, such as one the person wrote. An address without a scheme or
/// host stays, as does `![[file.png]]`. A link definition with such an
/// address becomes text, as an image elsewhere in the note could use it.
///
/// To check a write that changes a part of a record, pass the whole text
/// that the record will hold, with `known` of the text it holds now. What
/// it held stays, except the `!` of an image that the write completes.
pub fn without_new_images(
    text: &str,
    known: &KnownImages,
    allowed: impl Fn(&str) -> bool,
) -> String {
    let mut text = text.to_string();
    let mut views = Views::of(&text);
    let mut touched = HashSet::new();
    // A change can show what the text before it hid, so the result is read
    // again until nothing is left to change.
    for _ in 0..MOST_PASSES {
        let (out, seen) = pass(&text, views, known, &allowed, &mut touched);
        if out == text {
            return out;
        }
        views = seen.unwrap_or_else(|| Views::of(&out));
        text = out;
    }
    let nothing = KnownImages::default();
    pass(&text, views, &nothing, &|_| false, &mut HashSet::new()).0
}

/// How often a text is read before nothing in it counts as known.
const MOST_PASSES: usize = 5;

/// `touched`: the record's own blocks as the passes before changed them. Only
/// the images in them are read again. Answers the views of its text as well
/// when it has them.
fn pass(
    text: &str,
    views: Views,
    known: &KnownImages,
    allowed: &dyn Fn(&str) -> bool,
    touched: &mut HashSet<String>,
) -> (String, Option<Views>) {
    let mut rule = Rule::new(known, allowed);
    // With whether the record holds each, and whether it is the record's own.
    let blocks: Vec<(Range<usize>, bool, bool)> = blocks(text)
        .into_iter()
        .map(|range| {
            let held = (text[range.clone()].to_string(), views.within(&range));
            let old = known.blocks.contains(&held);
            let own = old || touched.contains(&held.0);
            (range, old, own)
        })
        .collect();
    rule.footnote_loads = blocks
        .iter()
        .any(|(range, _, own)| !own && rule.defines_footnote(&text[range.clone()]));
    let new: Vec<usize> = blocks
        .iter()
        .filter(|(_, _, own)| !own)
        .map(|(range, ..)| range.start)
        .collect();
    let ends = HIDES_TEXT.map(|name| {
        let after = |at: &usize| names_one(&text[at + 2..], &[name]);
        let all = text.match_indices("</").map(|(at, _)| at);
        all.filter(after).collect::<Vec<usize>>()
    });
    // Where the element that opens at `at` ends, for one whose content is text.
    let end = |at: usize| {
        let rest = &text[at + 1..];
        let which = HIDES_TEXT
            .iter()
            .position(|name| names_one(rest, &[name]))?;
        let ends = &ends[which];
        let end = ends.get(ends.partition_point(|&end| end < at));
        Some(end.copied().unwrap_or(text.len()))
    };
    let mut behind = false;
    let mut all: Vec<Edit> = Vec::new();
    for (range, old, own) in &blocks {
        let block = &text[range.clone()];
        let mut edits = rule.images(block, *old, &|i| views.hides(range.start + i));
        let in_fence = |i: usize| holds(&views.hidden[4], range.start + i);
        // For one of the parsers.
        let html = holds(&views.hidden[3], range.end.saturating_sub(1))
            || block.lines().any(|line| {
                line.trim_start_matches(|c: char| {
                    c.is_whitespace() || c.is_ascii_digit() || ">*+-.)".contains(c)
                })
                .starts_with('<')
            });
        edits.extend(
            rule.tags(block, html)
                .into_iter()
                .filter(|edit| !own || in_fence(edit.place.start)),
        );
        if !own {
            // One that the record had, and so hid what follows.
            behind = behind
                || edits.iter().any(|edit| {
                    let at = (range.start + edit.place.end).saturating_sub(1);
                    edit.unless == Code::Owned
                        && text[at..].starts_with('<')
                        && !holds(&views.hidden[0], at)
                        && end(at).is_some_and(|end| end > range.end)
                });
            edits.extend(rule.definitions(block));
        } else if let next = new.get(new.partition_point(|&start| start < range.end))
            && (next.is_some() || behind)
        {
            let next = next.copied().unwrap_or(text.len());
            let goes_on = next < text.len();
            // A tag in HTML that has no `>` yet takes what comes later for its
            // attributes, and a script or a style sheet takes it for its text.
            // What one of them hid shows once it is text.
            let mut found = rule.tags(block, html);
            found.retain(|edit| !in_fence(edit.place.start));
            let first = found.iter().position(|edit| {
                let at = edit.place.end - 1;
                let runs_on = || {
                    is_script(&block[at + 1..])
                        && !holds(&views.hidden[0], range.start + at)
                        && end(range.start + at).is_some_and(|end| end > next)
                };
                behind || goes_on && (html && is_open_tag(&block[at..]) || runs_on())
            });
            if let Some(first) = first {
                behind = true;
                let first = found[first].place.start;
                // The next pass can uncover one before it too, which loads
                // nothing when it has no attribute.
                found.retain(|edit| {
                    let tag = whole_tag(&block[edit.place.end - 1..]);
                    edit.place.start >= first || tag.is_none_or(|tag| !tag.attributes.is_empty())
                });
                edits.extend(found);
            }
        }
        all.extend(edits.into_iter().map(|edit| Edit {
            place: range.start + edit.place.start..range.start + edit.place.end,
            ..edit
        }));
    }
    all.sort_by_key(|edit| edit.place.start);
    // The other changes can move where code starts, so the code is that of
    // the text as it will be saved.
    let here: Vec<usize> = all.iter().map(|edit| edit.place.start).collect();
    if in_code(text, &views, &all, &here).iter().all(|&code| code) {
        return (text.to_string(), None);
    }
    let (out, places) = apply(text, &all);
    let mut seen = None;
    if all.iter().any(|edit| edit.unless != Code::Never) {
        let views = Views::of(&out);
        let code = in_code(&out, &views, &all, &places);
        if code.contains(&true) {
            let mut code = code.into_iter();
            all.retain(|_| !code.next().unwrap_or_default());
        } else {
            seen = Some(views);
        }
    }
    for (range, _, own) in &blocks {
        let first = all.partition_point(|edit| edit.place.start < range.start);
        let edits: Vec<Edit> = all[first..]
            .iter()
            .take_while(|edit| *own && edit.place.start < range.end)
            .map(|edit| Edit {
                place: edit.place.start - range.start..edit.place.end - range.start,
                ..*edit
            })
            .collect();
        if !edits.is_empty() {
            touched.insert(apply(&text[range.clone()], &edits).0);
        }
    }
    (apply(text, &all).0, seen)
}

/// Whether each of `edits`, which are at `places` of `text`, is in code that
/// it leaves alone.
fn in_code(text: &str, views: &Views, edits: &[Edit], places: &[usize]) -> Vec<bool> {
    let owned: Vec<usize> = edits
        .iter()
        .zip(places)
        .filter(|(edit, _)| edit.unless == Code::Owned)
        .map(|(_, &at)| at)
        .collect();
    let spans = sure_spans(text, views, &owned);
    edits
        .iter()
        .zip(places)
        .map(|(edit, &at)| {
            let fenced = holds(&views.hidden[4], at);
            match edit.unless {
                Code::Never => false,
                Code::New => fenced,
                Code::Owned => fenced || holds(&views.under_words, at) || holds(&spans, at),
            }
        })
        .collect()
}

/// The code spans around `places`, which are in order, that every parser
/// reads as code: between two single backticks on one line of a paragraph in
/// which nothing else could take one of them.
fn sure_spans(text: &str, views: &Views, places: &[usize]) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    if places.is_empty() {
        return out;
    }
    let mut read = 0;
    for block in blocks(text) {
        let here = &places[places.partition_point(|&at| at < block.start)..];
        let inside = |at: &usize| *at < block.end;
        if !here.first().is_some_and(inside) {
            continue;
        }
        let other = |ranges: &[Range<usize>]| {
            ranges[ranges.partition_point(|r| r.end <= block.start)..]
                .first()
                .is_some_and(|r| r.start < block.end)
        };
        let Some(spans) = spans(&text[block.clone()]) else {
            continue;
        };
        // In a comment or HTML for one of the readers, or in a code block.
        if views.hidden[1..].iter().any(|ranges| other(ranges))
            || other(&views.under_words)
            || !here
                .iter()
                .take_while(|at| inside(at))
                .all(|&at| holds(&views.hidden[0], at))
        {
            continue;
        }
        if opens_across_lines(&text[read..block.start]) {
            break;
        }
        read = block.start;
        out.extend(
            spans
                .into_iter()
                .map(|span| block.start + span.start..block.start + span.end),
        );
    }
    out
}

/// The code spans of a block whose other text is so plain that every parser
/// pairs its backticks alike.
fn spans(block: &str) -> Option<Vec<Range<usize>>> {
    let mut out = Vec::new();
    let mut from = 0;
    for line in block.split_inclusive('\n') {
        let mut parts = line.split('`');
        let mut at = from;
        from += line.len();
        while let Some(text) = parts.next() {
            let quiet = ["%%", "==", "]:", "~~~", "<", "\\", "|", "\t"];
            // A link's address, a note's name or a footnote could hold it.
            let closed = [("](", ")"), ("[[", "]]"), ("[^", "]")]
                .iter()
                .all(|(open, close)| text.rfind(open).is_none_or(|i| text[i..].contains(close)));
            if quiet.iter().any(|part| text.contains(part)) || !closed {
                return None;
            }
            at += text.len();
            let Some(code) = parts.next() else {
                break;
            };
            // So could a bare address.
            let alone = text
                .chars()
                .next_back()
                .is_none_or(|c| c.is_whitespace() || "(\"'".contains(c));
            let plain = !code.is_empty() && !code.contains("%%") && !code.contains('|');
            parts.clone().next()?;
            if !alone || !plain {
                return None;
            }
            out.push(at..at + code.len() + 2);
            at += code.len() + 2;
        }
    }
    Some(out)
}

/// `text` with `edits`, which are in order, and where in it each one is.
fn apply(text: &str, edits: &[Edit]) -> (String, Vec<usize>) {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    let mut places = Vec::with_capacity(edits.len());
    for edit in edits {
        out.push_str(&text[at..edit.place.start]);
        places.push(out.len());
        out.push_str(edit.with);
        at = edit.place.end;
    }
    out.push_str(&text[at..]);
    (out, places)
}

/// [`without_new_images`] for one line of plain text, such as a title, where
/// a backslash would show. It only loses the `!` of an image.
pub fn title_without_new_images(
    title: &str,
    known: &KnownImages,
    allowed: impl Fn(&str) -> bool,
) -> String {
    let mut out = title.to_string();
    let edits = Rule::new(known, &allowed).images(title, false, &|_| [false; 5]);
    for Edit { place, with, .. } in edits.into_iter().rev() {
        // A space would show. This one parts the marks from a comment.
        let start = match with {
            " " => out[..place.start].trim_end_matches('!').len(),
            _ => place.start,
        };
        out.replace_range(start..place.end, "");
    }
    out
}

/// A part of a block and what replaces it, unless it is in such code.
struct Edit {
    place: Range<usize>,
    with: &'static str,
    unless: Code,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Code {
    Never,
    /// A code block of the one form that every parser reads as code.
    New,
    /// For what the record had: also one under words, and a code span.
    Owned,
}

impl Edit {
    fn new(place: Range<usize>, with: &'static str) -> Self {
        Self {
            place,
            with,
            unless: Code::Never,
        }
    }
}

struct Rule<'a> {
    known: &'a KnownImages,
    allowed: &'a dyn Fn(&str) -> bool,
    asked: HashMap<String, bool>,
    /// Whether the text brings a footnote `[^1]: https://…`. A plain
    /// Markdown viewer reads it as the address of `![a][^1]`.
    footnote_loads: bool,
}

impl<'a> Rule<'a> {
    fn new(known: &'a KnownImages, allowed: &'a dyn Fn(&str) -> bool) -> Self {
        Self {
            known,
            allowed,
            asked: HashMap::new(),
            footnote_loads: false,
        }
    }

    fn may_load(&mut self, address: &str) -> bool {
        if is_local(address) || self.known.addresses.contains(address) {
            return true;
        }
        if let Some(&answer) = self.asked.get(address) {
            return answer;
        }
        let answer = (self.allowed)(address);
        self.asked.insert(address.to_string(), answer);
        answer
    }

    /// The `!`s to take away. `old`: the record holds this very block.
    fn images(&mut self, block: &str, old: bool, hidden: &dyn Fn(usize) -> [bool; 5]) -> Vec<Edit> {
        let b = block.as_bytes();
        let closes = closes(block);
        // An image whose label can't be read simply could end at any `](`
        // or, once comments are left out, beyond one.
        let bad = [
            block
                .match_indices("](")
                .filter(|(at, _)| {
                    !target(&block[at + 2..]).is_some_and(|t| self.may_load(t.address))
                })
                .last(),
            block.rmatch_indices("%%").next(),
            block.rmatch_indices("<!--").next(),
        ];
        let last_bad = bad.into_iter().flatten().map(|(at, _)| at).max();
        let last_footnote = block.rfind("[^").filter(|_| self.footnote_loads);
        let mut out = Vec::new();
        let mut i = 0;
        while i < b.len() {
            if b[i] != b'!' {
                i += 1;
                continue;
            }
            let start = i;
            i += b[i..].iter().take_while(|&&c| c == b'!').count();
            if !old && opens_comment(&block[i..]) {
                out.push(Edit::new(i..i, " "));
                continue;
            }
            // An escaped `!` is text, and so opens no image.
            let first = start + usize::from(surely_escaped(b, start));
            if b.get(i) != Some(&b'[') || first == i || self.is_plain(&block[i..]) {
                continue;
            }
            // Code such as `vec![vec![0; 3]; 3]`: no address follows.
            let group = closes.get(&i).filter(|&&close| {
                let after = &block[close + 1..];
                !after.starts_with(['(', '[', ':']) && !opens_comment(after)
            });
            let closed = group.is_some_and(|&close| {
                let text = &block[i + 1..close];
                // A later change can't put an address in the member's lines.
                let own = || self.known.openings.contains(first_line(&block[i - 1..]));
                text.len() < LONGEST && is_closed_group(text) && (!text.contains('\n') || own())
            });
            if closed {
                continue;
            }
            let after = |place: Option<usize>| place.is_some_and(|at| at >= i);
            let footnote = after(last_footnote);
            let held = complete(block, i, &closes).filter(|image| {
                let held = (image.to_string(), hidden(start));
                self.known.images.contains(&held)
            });
            let whole = held.map_or(0, str::len);
            let kept = !footnote
                && (old
                    || held.is_some_and(|image| {
                        !after(last_bad)
                            || simple_image(image).is_some()
                            || closed_label(image)
                                .is_some_and(|target| self.may_load(target.address))
                    }));
            if kept && !old {
                // With what its label holds.
                i += whole;
            } else if !kept {
                out.push(Edit {
                    unless: match group {
                        _ if footnote => Code::Never,
                        _ if held.is_some() => Code::Owned,
                        Some(_) => Code::New,
                        None => Code::Never,
                    },
                    ..Edit::new(first..i, "")
                });
            }
        }
        out
    }

    /// Whether `rest`, from the `[` of `![`, has a form that every parser
    /// reads alike and that loads nothing new.
    fn is_plain(&mut self, rest: &str) -> bool {
        if let Some(target) = simple_image(rest) {
            return self.may_load(target.address);
        }
        // `![[file.png]]`, or `![0; 4]` as in code. The second shows only
        // what a definition names, and a new one becomes text.
        let end = match rest.strip_prefix("[[") {
            Some(name) => simple_label(name)
                .filter(|&end| name[end..].starts_with("]]"))
                .map(|end| end + 4),
            None => simple_label(&rest[1..])
                .filter(|_| !rest.starts_with("[^"))
                .map(|end| end + 2),
        };
        end.is_some_and(|end| {
            let after = &rest[end..];
            !after.starts_with(['(', '[', ':']) && !opens_comment(after)
        })
    }

    /// Breaks the link definitions, between the `]` and the `:`. A
    /// backslash before the `]` would change where a label ends.
    fn definitions(&mut self, block: &str) -> Vec<Edit> {
        let b = block.as_bytes();
        let mut out = Vec::new();
        let mut open = None;
        for i in 0..b.len() {
            if b[i] == b'[' {
                open = Some(i);
            }
            let (b']', Some(open)) = (b[i], open) else {
                continue;
            };
            let after = &block[i + 1..];
            let before = &block[..open];
            // No definition starts inside a word, as in `list[1:]:`.
            let in_word = before.ends_with(char::is_alphanumeric);
            // After one of these the `[` can be a part of a longer name.
            let unsure = ["\\", "%%", "-->"].iter().any(|end| before.ends_with(end));
            if in_word || !unsure && is_footnote(&block[open..=i]) {
                continue;
            }
            if opens_comment(after) {
                out.push(Edit::new(i + 1..i + 1, " "));
            } else if let Some(address) = after.strip_prefix(':')
                && !self.may_define(address.trim_start_matches([' ', '\t']))
                && !names_no_host(address)
            {
                // Code such as `for x in [1, 2]:`.
                let ends_line = is_blank_line(address);
                let next = if ends_line { next_line(address) } else { "" };
                if ends_line
                    && self.known.labels.contains(&block[open..i + 2])
                    && (next.is_empty()
                        || next.starts_with(char::is_alphabetic) && names_no_host(next))
                {
                    continue;
                }
                out.push(Edit {
                    unless: if ends_line { Code::New } else { Code::Never },
                    ..Edit::new(i + 1..i + 1, "\\")
                });
            }
        }
        out
    }

    /// The `<` of each HTML tag that could load something in an exported file
    /// and that the record did not have. An entity, as HTML around the tag
    /// would show a backslash and the tag. `html`: the block can be HTML.
    fn tags(&self, block: &str, html: bool) -> Vec<Edit> {
        let quiet = quiet_unknown(block, html);
        let edit = |at: usize| {
            let rest = &block[at..];
            let name = rest[1..]
                .bytes()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == b'-')
                .count();
            let after = rest[1 + name..].chars().next();
            let bare = after == Some('>') && !is_raw(&rest[1..]);
            let other = after.is_some_and(|c| {
                !c.is_whitespace() && !c.is_control() && !matches!(c, '/' | '%' | '<' | '>')
            });
            // A comment that is left out can put a tag's name after the `<`.
            let named = rest[1..].starts_with(|c: char| c.is_ascii_alphabetic())
                || opens_comment(&rest[1..]);
            let aligns = super::html::ALIGN_OPEN
                .iter()
                .any(|open| rest.starts_with(open));
            // `<https://…>` is no known element, but HTML around it could take
            // what follows for its attributes.
            let quiet = bare || other && quiet.contains(&at);
            if !named || quiet || aligns {
                return None;
            }
            if block[..at].ends_with("](")
                && target(rest).is_some_and(|target| is_no_tag(target.address))
            {
                return None;
            }
            let tag = whole_tag(rest).map(|tag| tag.text);
            if tag.is_some_and(|tag| self.known.tags.contains(tag)) {
                return None;
            }
            let backslash = usize::from(is_escaped(block.as_bytes(), at));
            Some(Edit {
                unless: if tag.is_some_and(|tag| self.known.loading.contains(tag)) {
                    Code::Owned
                } else {
                    Code::New
                },
                ..Edit::new(at - backslash..at + 1, "&lt;")
            })
        };
        block
            .match_indices('<')
            .filter_map(|(at, _)| edit(at))
            .collect()
    }

    fn may_define(&mut self, rest: &str) -> bool {
        // One parser reads `<a> b>` as one address.
        let sure = !rest.starts_with('<') || first_line(rest).matches('>').count() == 1;
        sure && target(rest).is_some_and(|t| self.may_load(t.address))
    }

    fn defines_footnote(&mut self, block: &str) -> bool {
        block.match_indices("]:").any(|(end, _)| {
            block[..end]
                .rfind(['[', ']'])
                .is_some_and(|open| is_footnote(&block[open..=end]))
                && !target(block[end + 2..].trim_start()).is_some_and(|t| self.may_load(t.address))
        })
    }
}

/// Whether `label` is the `[^1]` of a footnote, whose text may be an address.
fn is_footnote(label: &str) -> bool {
    label
        .strip_prefix("[^")
        .and_then(|name| name.strip_suffix(']'))
        .is_some_and(|name| {
            !name.is_empty()
                && !name.contains(|c: char| c.is_whitespace() || matches!(c, '\\' | ']'))
        })
}

/// Whether the address of `](<address>)` is harmless where a browser reads
/// it as a tag, as in HTML around it: it is no element with text of its own
/// and has no attribute with a value.
fn is_no_tag(address: &str) -> bool {
    let named = |part: &str| {
        part.split_once('=')
            .is_some_and(|(name, _)| !name.contains('?'))
    };
    !is_raw(address) && sets_nothing(address) && !address.split([' ', '/']).any(named)
}

/// Each `<` of `block` from which to the next `>` [`sets_nothing`] holds. In
/// `html`, one without a `>` takes what comes after the block too.
fn quiet_unknown(block: &str, html: bool) -> HashSet<usize> {
    let mut out = HashSet::new();
    let mut start = 0;
    for part in block.split('>') {
        if html && start + part.len() == block.len() {
            break;
        }
        let opens: Vec<usize> = part.match_indices('<').map(|(at, _)| at).collect();
        // What holds from one place on holds from each later one.
        let first = opens.partition_point(|&at| !sets_nothing(&part[at + 1..]));
        out.extend(opens[first..].iter().map(|at| start + at));
        start += part.len() + 1;
    }
    out
}

/// Whether the text of a tag of an unknown element, without its `<` and
/// `>`, has no attribute that does something and no quote left open.
fn sets_nothing(tag: &str) -> bool {
    let quoted = tag.contains('=') && tag.contains(['"', '\'']);
    !quoted
        && !tag
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .any(|part| {
                let name = part
                    .split('=')
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                part.contains('=') && (name == "style" || name.starts_with("on"))
            })
}

/// Whether the address that a link definition would read at the start of
/// `text` surely leads to no other host, and no title follows it, which for
/// one parser goes on over whatever comes next.
fn names_no_host(text: &str) -> bool {
    let text = text.trim_start_matches([' ', '\t']);
    let Some((len, _)) = text
        .char_indices()
        .chain([(text.len(), ' ')])
        .take(LONGEST)
        .find(|(_, c)| matches!(c, ' ' | '\t' | '\r' | '\n'))
    else {
        return false;
    };
    let (address, after) = text.split_at(len);
    let scheme = address.split_once(':').is_some_and(|(scheme, _)| {
        scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
    });
    let title = if is_blank_line(after) {
        next_line(after)
    } else {
        after.trim_start_matches([' ', '\t'])
    };
    !address.is_empty()
        && !scheme
        && !address.starts_with('<')
        && !address.contains(|c: char| c.is_control() || c == '\\' || c == '&')
        && !["//", "%%", "<!--"]
            .iter()
            .any(|part| address.contains(part))
        && !title.starts_with(['"', '\'', '(', '\r'])
}

/// Whether nothing but blanks stands before the end of the line.
fn is_blank_line(rest: &str) -> bool {
    ends_line(rest.trim_start_matches([' ', '\t']))
}

/// `text` up to the end of its line.
fn first_line(text: &str) -> &str {
    text.lines().next().unwrap_or_default()
}

/// What follows the first line of `text`, without the marks before it.
fn next_line(text: &str) -> &str {
    text.split_once('\n')
        .map_or("", |(_, next)| next.trim_start_matches([' ', '\t', '>']))
}

/// An address that every parser cuts out of `(address)`, `(<address>)` or
/// `(address "title")` alike.
struct Target<'a> {
    address: &'a str,
    /// Where what follows the address and its title starts.
    end: usize,
}

/// What stands after `](` or `]:`.
fn target(rest: &str) -> Option<Target<'_>> {
    let (address, mut end) = match rest.strip_prefix('<') {
        Some(inner) => {
            let len = inner.find(|c: char| c.is_control() || "<>[]\\".contains(c))?;
            inner[len..].starts_with('>').then_some(())?;
            (&inner[..len], len + 2)
        }
        None => {
            let mut open = false;
            let len = rest
                .find(|c: char| match c {
                    '(' if !open => {
                        open = true;
                        false
                    }
                    ')' if open => {
                        open = false;
                        false
                    }
                    c => c.is_whitespace() || c.is_control() || "()<>[]\\".contains(c),
                })
                .unwrap_or(rest.len());
            let ends = rest[len..]
                .chars()
                .next()
                .is_none_or(|c| matches!(c, ')' | ' ' | '\t' | '\r' | '\n'));
            (ends && !open).then_some(())?;
            (&rest[..len], len)
        }
    };
    if address.is_empty() || address.contains("%%") {
        return None;
    }
    if let Some(title) = rest[end..].trim_start_matches(' ').strip_prefix('"')
        && let Some(len) = title.find(|c: char| c.is_control() || "\"[]\\<>".contains(c))
        && title[len..].starts_with('"')
        && !title[..len].contains("%%")
    {
        end = rest.len() - title.len() + len + 1;
    }
    Some(Target { address, end })
}

/// The target of `[label](target)` at the start of `rest`, when no part of
/// it can end in another place for one parser than for another.
fn simple_image(rest: &str) -> Option<Target<'_>> {
    let label = simple_label(rest.strip_prefix('[')?)?;
    let from = label + 3;
    let target = target(rest[label + 1..].strip_prefix("](")?)?;
    rest[from + target.end..].starts_with(')').then_some(target)
}

/// Where the `]` or `[` after a label of plain text is.
fn simple_label(rest: &str) -> Option<usize> {
    let end = rest.find(|c: char| c.is_control() || "[]`<>\\".contains(c))?;
    let label = &rest[..end];
    (rest[end..].starts_with(']') && !label.contains("%%") && !label.contains("==")).then_some(end)
}

/// Whether the text between a `[` and the `]` that belongs to it holds no
/// place where an image could end, and no mark that hides only a part of it.
/// Wherever a parser ends such a label, no address follows.
fn is_closed_group(group: &str) -> bool {
    let mut chars = group.chars().peekable();
    while let Some(c) = chars.next() {
        let escapes = c == '\\' && !chars.peek().is_some_and(char::is_ascii_alphanumeric);
        if escapes || c.is_control() && !"\t\r\n".contains(c) || "`<>".contains(c) {
            return false;
        }
    }
    !group.starts_with('^')
        && !["](", "][", "%%", "=="]
            .iter()
            .any(|part| group.contains(part))
}

/// The target of `[label](target)` when the label ends at the same `]` for
/// every parser: it has brackets in pairs or code spans, and not both.
fn closed_label(image: &str) -> Option<Target<'_>> {
    let (label, rest) = image.strip_prefix('[')?.rsplit_once("](")?;
    let target = target(rest).filter(|target| rest[target.end..] == *")")?;
    let parts: Vec<&str> = label.split('`').collect();
    let spans = parts.len() % 2 == 1
        && parts.iter().skip(1).step_by(2).all(|code| !code.is_empty())
        && simple_label(&format!("{}]", parts.concat())).is_some();
    // The app reads `![[a]]` as a file of its own.
    let brackets = !label.starts_with('[') && is_closed_group(label);
    (spans || brackets).then_some(target)
}

/// The longest image with a label that is not simple that is looked for in
/// the record. Such labels can hold each other.
const LONGEST: usize = 2_000;

/// The whole of `[…](…)`, `[…][…]` or else `[…]` that opens at `open`.
fn complete<'a>(block: &'a str, open: usize, closes: &HashMap<usize, usize>) -> Option<&'a str> {
    let rest = &block[open..];
    if let Some(target) = simple_image(rest) {
        let from = rest.find("](")? + 2;
        return Some(&rest[..from + target.end + 1]);
    }
    let close = *closes.get(&open)?;
    let after = &block[close + 1..];
    let end = if let Some(address) = after.strip_prefix('(') {
        let end = close + 2 + target(address)?.end;
        block[end..].starts_with(')').then_some(end)?
    } else if after.starts_with('[') {
        *closes.get(&(close + 1))?
    } else if rest.starts_with("[^") {
        return None;
    } else {
        close
    };
    (end - open < LONGEST).then(|| &block[open..=end])
}

/// The `]` that belongs to each `[`.
fn closes(block: &str) -> HashMap<usize, usize> {
    let b = block.as_bytes();
    let (mut open, mut out) = (Vec::new(), HashMap::new());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 1,
            b'[' => open.push(i),
            b']' => out.extend(open.pop().map(|at| (at, i))),
            _ => {}
        }
        i += 1;
    }
    out
}

/// Whether an address surely names a place in the app itself. Backslashes
/// and character references can spell `//` and `:`.
fn is_local(address: &str) -> bool {
    !address.contains("//")
        && address
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '/' | '.' | '-' | '_' | '%' | '#' | '~'))
}

fn opens_comment(rest: &str) -> bool {
    rest.starts_with("%%") || rest.starts_with("<!--")
}

fn is_escaped(b: &[u8], at: usize) -> bool {
    b[..at].iter().rev().take_while(|&&c| c == b'\\').count() % 2 == 1
}

/// Whether one backslash escapes what is at `at`, also once a comment before
/// it is left out.
fn surely_escaped(b: &[u8], at: usize) -> bool {
    at > 0 && b[at - 1] == b'\\' && !(at > 1 && matches!(b[at - 2], b'\\' | b'%' | b'>'))
}

/// The runs of lines that an image can't leave: between blank lines, unless
/// a comment that is closed goes across one. A line of quote marks alone is
/// blank too. The space after a block is left out, as text added below
/// changes it.
fn blocks(text: &str) -> Vec<Range<usize>> {
    let mut out: Vec<Range<usize>> = Vec::new();
    let mut open: Option<usize> = None;
    let mut comments = Comments::of(text);
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let end = at + line.len();
        let blank = line
            .chars()
            .all(|c| matches!(c, ' ' | '\t' | '\r' | '\n' | '>'));
        if blank && comments.open.is_none() {
            out.extend(open.take().map(|start| start..at));
            comments.at = end;
        } else {
            open.get_or_insert(at);
            comments.read_to(end);
        }
        at = end;
    }
    out.extend(open.map(|start| start..at));
    for range in &mut out {
        range.end = range.start + text[range.clone()].trim_end().len();
    }
    out
}

/// Reads the comments of a text, in code or not.
struct Comments<'a> {
    text: &'a [u8],
    at: usize,
    /// What ends the comment that is open at `at`.
    open: Option<&'static [u8]>,
    /// The last place of each ending. What opens after it is no comment.
    ends: [(&'static [u8], &'static [u8], Option<usize>); 2],
}

impl<'a> Comments<'a> {
    fn of(text: &'a str) -> Self {
        Self {
            text: text.as_bytes(),
            at: 0,
            open: None,
            ends: [
                (b"%%", b"%%", text.rfind("%%")),
                (b"<!--", b"-->", text.rfind("-->")),
            ],
        }
    }

    fn read_to(&mut self, end: usize) {
        while self.at < end {
            let rest = &self.text[self.at..];
            self.at += match self.open {
                Some(close) if rest.starts_with(close) => {
                    self.open = None;
                    close.len()
                }
                Some(_) => 1,
                None => {
                    let opens = self.ends.iter().find(|(open, _, last)| {
                        rest.starts_with(open) && *last >= Some(self.at + open.len())
                    });
                    self.open = opens.map(|(_, close, _)| *close);
                    opens.map_or(1, |(open, ..)| open.len())
                }
            };
        }
    }
}
