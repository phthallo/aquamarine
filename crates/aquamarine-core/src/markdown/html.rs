use std::fmt::{self, Write};

use comrak::html::{Context, escape, escape_href, format_node_default};
use comrak::nodes::{AstNode, NodeValue};
use comrak::{Arena, create_formatter, parse_document};

use super::{
    Kept, Settle, Token, WikiLink, columns, options, replace_tokens, scan, settle, token_at,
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
    unwrap_unsafe_urls(root);
    plain_tokens_where_no_html(root, &plain);
    let mut out = String::new();
    Formatter::format_document(root, &options, &mut out, Ctx { links })
        .expect("writing to a String");
    out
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
    NodeValue::HtmlBlock(ref block) => |context, entering| {
        if entering {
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
