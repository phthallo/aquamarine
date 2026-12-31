use std::collections::{HashMap, HashSet};
use std::fmt::{self, Write};

use comrak::html::{ChildRendering, Context, escape, escape_href, format_node_default};
use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, create_formatter, parse_document};

use super::{
    Kept, LineStarts, Settle, Token, WikiLink, columns, highlight, options, replace_tokens, scan,
    settle, token_at,
};

/// How one wikilink is drawn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkView {
    /// A link inside the app, marked when no note has the title.
    Wiki { missing: bool },
    /// A plain link to this address.
    Href(String),
    /// Muted text, not a link.
    Off,
    /// Muted text that stands in for an embed.
    EmbedOff(String),
}

pub struct RenderOptions<'a> {
    pub link: &'a dyn Fn(&WikiLink) -> LinkView,
}

impl Default for RenderOptions<'_> {
    fn default() -> Self {
        RenderOptions {
            link: &|_| LinkView::Wiki { missing: false },
        }
    }
}

/// HTML for a note, without its frontmatter. Comments are never part of it.
/// Raw HTML is shown as text, except a few formatting tags without
/// attributes and the muted spans the published view writes. A link or image
/// with an address other than http, https, mailto, a relative one or a raster
/// data image is shown as its text.
pub fn render_html(source: &str, opts: &RenderOptions<'_>) -> String {
    let body = &source[scan::frontmatter_len(source).unwrap_or(0)..];
    let body: String = body
        .chars()
        .map(|c| {
            if super::is_token_char(c) || c == columns::MARK {
                '\u{fffd}'
            } else {
                c
            }
        })
        .collect();
    let Some((marked, marks)) = columns::mark_columns(&body) else {
        return render_body(body, opts);
    };
    if let Some(html) = columns::columns_html(&render_body(marked, opts), &marks) {
        return html;
    }
    render_body(columns::without_markers(&body), opts)
}

fn render_body(body: String, opts: &RenderOptions<'_>) -> String {
    let (text, tokens, code) = settle(body, false, Settle::Wikilinks, Kept::AllCode);
    let text = with_marks(&text, &code);

    let links: Vec<String> = tokens.iter().map(|t| token_html(t, opts)).collect();
    let plain: Vec<String> = tokens.iter().map(|t| t.text().to_string()).collect();

    let arena = Arena::new();
    let options = options();
    let root = parse_document(&arena, &text, &options);
    without_decoded_marks(root, &text);
    unwrap_unsafe_urls(root);
    plain_tokens_where_no_html(root, &plain);
    let sizes = image_sizes(root);
    let aligned = aligned_blocks(root);
    let mut out = String::new();
    Formatter::format_document(
        root,
        &options,
        &mut out,
        Ctx {
            links,
            sizes,
            aligned,
        },
    )
    .expect("writing to a String");
    out
}

/// Replaces [`columns::MARK`] in text that got it from a character
/// reference. Only the paragraphs `mark_columns` wrote have it in the source
/// itself, and `columns_html` reads it only at the start of a paragraph's
/// text, so it does no harm in an address or a title.
fn without_decoded_marks<'a>(root: &'a AstNode<'a>, source: &str) {
    let mut lines = None;
    for node in root.descendants() {
        if !matches!(&node.data().value, NodeValue::Text(t) if t.contains(columns::MARK)) {
            continue;
        }
        let lines = lines.get_or_insert_with(|| LineStarts::new(source));
        let written = node.parent().is_some_and(|p| {
            let p = p.data();
            matches!(p.value, NodeValue::Paragraph)
                && source[lines.range(p.sourcepos)].starts_with(columns::MARK)
        });
        if !written && let NodeValue::Text(t) = &mut node.data_mut().value {
            *t = t.replace(columns::MARK, "\u{fffd}").into();
        }
    }
}

/// A node's identity, for the formatter to look up what was found about it.
fn key(node: &AstNode<'_>) -> usize {
    std::ptr::from_ref(node) as usize
}

/// The lines that open and close an aligned block (`markdown_doc.ts`).
pub(super) const ALIGN_OPEN: [&str; 4] = [
    "<div align=\"left\">",
    "<div align=\"center\">",
    "<div align=\"right\">",
    "<div align=\"justify\">",
];

/// The `<div align>` and `</div>` HTML blocks on the page that pair up,
/// each an opening line followed later by a closing one. An unpaired line
/// stays text, so it cannot leave an element open.
fn aligned_blocks<'a>(root: &'a AstNode<'a>) -> HashSet<usize> {
    let mut found = HashSet::new();
    let mut open = None;
    for node in root.children() {
        let NodeValue::HtmlBlock(block) = &node.data().value else {
            continue;
        };
        let line = block.literal.trim_end();
        if ALIGN_OPEN.contains(&line) {
            open = Some(key(node));
        } else if line == "</div>"
            && let Some(start) = open.take()
        {
            found.insert(start);
            found.insert(key(node));
        }
    }
    found
}

/// Obsidian's image size after the alt text: `alt|300` or `alt|300x200`,
/// with `bare` also a size alone. A bar escaped for a table cell counts as
/// a bar. Returns the alt text, the width and the height.
pub(crate) fn image_size(text: &str, bare: bool) -> Option<(&str, u32, Option<u32>)> {
    let (alt, size) = match text.rfind('|') {
        Some(i) => (
            text[..i].strip_suffix('\\').unwrap_or(&text[..i]),
            &text[i + 1..],
        ),
        None if bare => ("", text),
        None => return None,
    };
    let size = size.trim_matches([' ', '\t']);
    let (width, height) = match size.split_once('x') {
        Some((w, h)) => (w, Some(h)),
        None => (size, None),
    };
    let number = |s: &str| {
        (!s.is_empty() && s.len() <= 5 && s.bytes().all(|c| c.is_ascii_digit()))
            .then(|| s.parse::<u32>().ok())
            .flatten()
    };
    let width = number(width).filter(|&w| w > 0)?;
    let height = match height {
        Some(h) => number(h)?,
        None => 0,
    };
    Some((alt, width, (height > 0).then_some(height)))
}

/// The size each image's alt text ends with, taken out of the alt text.
/// Only an alt text that is all plain text is read.
fn image_sizes<'a>(root: &'a AstNode<'a>) -> HashMap<usize, (u32, Option<u32>)> {
    let images: Vec<_> = root
        .descendants()
        .filter(|n| matches!(n.data().value, NodeValue::Image(_)))
        .collect();
    let mut sizes = HashMap::new();
    for image in images {
        let children: Vec<_> = image.children().collect();
        let mut alt = String::new();
        let plain = children.iter().all(|c| match &c.data().value {
            NodeValue::Text(t) => {
                alt.push_str(t);
                true
            }
            _ => false,
        });
        let Some((rest, width, height)) = image_size(&alt, false).filter(|_| plain) else {
            continue;
        };
        let rest = rest.to_string();
        for child in children.iter().skip(1) {
            child.detach();
        }
        if let Some(first) = children.first()
            && let NodeValue::Text(t) = &mut first.data_mut().value
        {
            *t = rest.into();
        }
        sizes.insert(key(image), (width, height));
    }
    sizes
}

/// `==text==` outside code as `<mark>text</mark>`, as the client wrote it
/// before parsing. `code` is all code in `text`.
fn with_marks(text: &str, code: &[std::ops::Range<usize>]) -> String {
    let found = scan::scan(text, code, |s, _| {
        scan::highlight_at(s).map(|len| (len, ()))
    });
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for (r, ()) in found {
        if code.iter().any(|c| c.start < r.end && r.start < c.end) {
            continue;
        }
        out.push_str(&text[at..r.start]);
        out.push_str("<mark>");
        out.push_str(&text[r.start + 2..r.end - 2]);
        out.push_str("</mark>");
        at = r.end;
    }
    out.push_str(&text[at..]);
    out
}

fn token_html(token: &Token, opts: &RenderOptions<'_>) -> String {
    let mut out = String::new();
    match token {
        Token::Wiki(link) => match (opts.link)(link) {
            LinkView::Wiki { missing } => {
                out.push_str(if missing {
                    "<a href=\"#\" class=\"wikilink missing\" data-wiki=\""
                } else {
                    "<a href=\"#\" class=\"wikilink\" data-wiki=\""
                });
                push_escaped(&mut out, &link.title);
                out.push_str("\">");
                push_escaped(&mut out, link.text());
                out.push_str("</a>");
            }
            LinkView::Href(href) if !safe_url(&href, false) => push_escaped(&mut out, link.text()),
            LinkView::Href(href) => {
                out.push_str("<a href=\"");
                escape_href(&mut out, &href, false).expect("writing to a String");
                out.push_str("\">");
                push_escaped(&mut out, link.text());
                out.push_str("</a>");
            }
            LinkView::Off => span(&mut out, "link-off", link.text()),
            LinkView::EmbedOff(text) => span(&mut out, "embed-off", &text),
        },
        Token::Reference(label) => span(&mut out, "link-off", label),
    }
    out
}

fn span(out: &mut String, class: &str, text: &str) {
    out.push_str("<span class=\"");
    out.push_str(class);
    out.push_str("\">");
    push_escaped(out, text);
    out.push_str("</span>");
}

fn push_escaped(out: &mut String, text: &str) {
    escape(out, text).expect("writing to a String");
}

/// Links and images whose address [`safe_url`] refuses become their text.
fn unwrap_unsafe_urls<'a>(root: &'a AstNode<'a>) {
    let refused: Vec<&'a AstNode<'a>> = root
        .descendants()
        .filter(|node| match &node.data().value {
            NodeValue::Link(link) => !safe_url(&link.url, false),
            NodeValue::Image(image) => !safe_url(&image.url, true),
            _ => false,
        })
        .collect();
    for node in refused {
        let children: Vec<_> = node.children().collect();
        for child in children {
            node.insert_before(child);
        }
        node.detach();
    }
}

/// Whether a link or image address is kept: http, https and mailto, a
/// reference, an address without a scheme, and for images a PNG, GIF, JPEG
/// or WebP data URL. The scheme is read the way browsers read it: tabs and
/// newlines dropped, leading spaces and control characters trimmed.
fn safe_url(url: &str, image: bool) -> bool {
    if reference(url).is_some() {
        return true;
    }
    let cleaned: String = url
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .collect();
    let cleaned = cleaned.trim_start_matches(|c: char| c <= ' ');
    let Some((scheme, _)) = cleaned.split_once(':') else {
        return true;
    };
    let is_scheme = scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'));
    if !is_scheme {
        return true;
    }
    let lower = cleaned.to_ascii_lowercase();
    match scheme.to_ascii_lowercase().as_str() {
        "http" | "https" | "mailto" => true,
        "data" if image => ["png", "gif", "jpeg", "webp"].iter().any(|kind| {
            lower
                .strip_prefix("data:image/")
                .and_then(|rest| rest.strip_prefix(kind))
                .is_some_and(|rest| rest.starts_with([';', ',']))
        }),
        _ => false,
    }
}

/// Code and image descriptions are written without the formatter, so a
/// token that ended up in them becomes its plain text.
fn plain_tokens_where_no_html<'a>(root: &'a AstNode<'a>, plain: &[String]) {
    let text_of = |s: &str| replace_tokens(s, |i| plain.get(i).cloned().unwrap_or_default());
    for node in root.descendants() {
        let in_image = node
            .ancestors()
            .any(|a| matches!(a.data().value, NodeValue::Image(_)));
        let mut data = node.data_mut();
        match &mut data.value {
            NodeValue::Code(code) => code.literal = text_of(&code.literal),
            NodeValue::CodeBlock(block) => block.literal = text_of(&block.literal),
            NodeValue::Text(text) if in_image => *text = text_of(text).into(),
            _ => {}
        }
    }
}

#[derive(Default)]
struct Ctx {
    /// The HTML for each token.
    links: Vec<String>,
    /// The width and height of each sized image, by [`key`].
    sizes: HashMap<usize, (u32, Option<u32>)>,
    /// The `<div align>` and `</div>` blocks written as HTML, by [`key`].
    aligned: HashSet<usize>,
}

create_formatter!(Formatter<Ctx>, {
    NodeValue::Text(ref literal) => |context, entering| {
        if entering {
            write_text(context, literal)?;
        }
    },
    NodeValue::HtmlInline(ref literal) => |context, entering| {
        if entering {
            if allowed_tag(literal) {
                context.write_str(literal)?;
            } else {
                write_text(context, literal)?;
            }
        }
    },
    NodeValue::HtmlBlock(ref block) => |context, node, entering| {
        if entering && context.user.aligned.contains(&key(node)) {
            context.cr()?;
            context.write_str(block.literal.trim_end())?;
            context.lf()?;
        } else if entering {
            context.cr()?;
            context.write_str("<p>")?;
            write_text(context, block.literal.trim_end())?;
            context.write_str("</p>\n")?;
        }
    },
    NodeValue::Callout(ref callout) => |context, node, entering| {
        if entering {
            context.cr()?;
            context.write_str("<div class=\"callout\" data-callout=\"")?;
            context.escape(&callout.callout_type)?;
            context.write_str("\">")?;
            let titled = node.first_child().is_some_and(|c| matches!(c.data().value, NodeValue::CalloutTitle));
            if !titled {
                context.write_str("<p class=\"callout-title\">")?;
                let mut chars = callout.callout_type.chars();
                let title: String = chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default();
                context.escape(&title)?;
                context.write_str("</p>")?;
            }
        } else {
            context.write_str("</div>\n")?;
        }
    },
    NodeValue::CalloutTitle => |context, entering| {
        context.write_str(if entering { "<p class=\"callout-title\">" } else { "</p>" })?;
    },
    NodeValue::TaskItem(ref task) => |context, entering| {
        if entering {
            context.cr()?;
            context.write_str("<li class=\"todo\"><input type=\"checkbox\" disabled=\"\"")?;
            if task.symbol.is_some() {
                context.write_str(" checked=\"\"")?;
            }
            context.write_str("> ")?;
        } else {
            context.write_str("</li>\n")?;
        }
    },
    NodeValue::Image(ref image) => |context, node, entering| {
        let Some(&(width, height)) = context.user.sizes.get(&key(node)) else {
            return format_node_default(context, node, entering);
        };
        if entering {
            // unwrap_unsafe_urls has taken out every image with an unsafe address.
            context.write_str("<img src=\"")?;
            context.escape_href(&image.url)?;
            context.write_str("\" alt=\"")?;
            return Ok(ChildRendering::Plain);
        }
        write!(context, "\" width=\"{width}\"")?;
        if let Some(height) = height {
            write!(context, " height=\"{height}\"")?;
        }
        if !image.title.is_empty() {
            context.write_str(" title=\"")?;
            context.escape(&image.title)?;
            context.write_str("\"")?;
        }
        context.write_str(" />")?;
    },
    NodeValue::CodeBlock(ref block) => |context, node, entering| {
        let lang = highlight::fence_language(&block.info);
        if !highlight::known_language(lang) {
            return format_node_default(context, node, entering);
        }
        if entering {
            context.cr()?;
            context.write_str("<pre><code class=\"language-")?;
            context.escape(lang)?;
            context.write_str("\">")?;
            let html = highlight::code_html(lang, &block.literal, push_escaped);
            context.write_str(&html)?;
            context.write_str("</code></pre>\n")?;
        }
    },
    NodeValue::Link(ref link) => |context, node, entering| {
        match reference(&link.url) {
            Some(target) if entering => {
                context.write_str("<a href=\"#\" class=\"ref\" data-ref=\"")?;
                context.escape(target)?;
                context.write_str("\">")?;
            }
            Some(_) => context.write_str("</a>")?,
            None => return format_node_default(context, node, entering),
        }
    },
});

/// `aquamarine:<extension>/<record>`, the address of a reference
/// (`references.ts` HREF). Returns `<extension>/<record>`.
fn reference(url: &str) -> Option<&str> {
    let target = url.strip_prefix("aquamarine:")?;
    let (ext, id) = target.split_once('/')?;
    let ext_ok = (2..=64).contains(&ext.len())
        && ext
            .bytes()
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && ext
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-');
    let id_ok = (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');
    (ext_ok && id_ok).then_some(target)
}

/// Raw HTML that is written as HTML: the published view's muted spans and
/// formatting tags without attributes.
fn allowed_tag(tag: &str) -> bool {
    const SPANS: [&str; 3] = [
        "<span class=\"link-off\">",
        "<span class=\"embed-off\">",
        "</span>",
    ];
    const NAMES: [&str; 14] = [
        "b", "i", "u", "s", "em", "strong", "del", "ins", "sub", "sup", "mark", "kbd", "small",
        "br",
    ];
    if SPANS.contains(&tag) {
        return true;
    }
    let Some(inner) = tag.strip_prefix('<').and_then(|t| t.strip_suffix('>')) else {
        return false;
    };
    let inner = inner.strip_prefix('/').unwrap_or(inner);
    let inner = inner.strip_suffix('/').unwrap_or(inner).trim_end();
    NAMES.iter().any(|n| n.eq_ignore_ascii_case(inner))
}

/// Escaped text with each token written as its link.
fn write_text(context: &mut Context<'_, '_, Ctx>, mut s: &str) -> fmt::Result {
    while let Some(at) = s.find(super::is_token_char) {
        context.escape(&s[..at])?;
        s = &s[at..];
        match token_at(s) {
            Some((index, len)) => {
                let html = context.user.links.get(index).cloned().unwrap_or_default();
                context.write_str(&html)?;
                s = &s[len..];
            }
            None => s = &s[s.chars().next().map_or(0, char::len_utf8)..],
        }
    }
    context.escape(s)
}
