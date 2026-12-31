//! What a published note shows, ported from the former Rails server's
//! `Publication` model, whose names the docs below give.
//! The titles of notes a visitor cannot open never reach the output: such a
//! link shows only its text, which for an aliased link is the alias.
//!
//! Only fenced code blocks that open the note or follow a blank line are
//! kept as typed. Comments, wikilinks and references in other code (code
//! spans, indented code, fences in lists and quotes or right after a
//! paragraph) are handled like any other text. In a note with an HTML block
//! that runs across blank lines (`<pre`, `<script`, `<style`, `<textarea`,
//! `<?` or `<!` at a line start) no code is kept.

use super::{
    Kept, LinkView, RenderOptions, Settle, Token, WikiLink, drawing, live_list, render_html,
    replace_tokens, scan, settle,
};

/// The note a wikilink resolves to, as the caller found it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// No note has the title or alias.
    Missing,
    /// A note, with its public address when it is published and open to
    /// visitors.
    Note { href: Option<String> },
    /// An image the note embeds, shown from `src`, which must be
    /// percent-encoded.
    Image { src: String },
}

/// The text kept when publishing: the note without comments outside kept
/// code (`Publication.strip_comments`). Unlike [`super::parse`], a `%%` in
/// the frontmatter opens a comment too, which ends with the frontmatter. A column layout keeps its marker
/// lines and loses the lines before its first column, which are not shown.
/// Live lists are left out whole, with their headings, and drawings lose the
/// ids of the notes they are made from.
pub fn snapshot(source: &str) -> String {
    let mut text = source.to_string();
    // Taking either out can leave the other behind it.
    loop {
        let (settled, _, code) = settle(text, true, Settle::Comments, Kept::Published);
        match live_list::without(&settled, &code) {
            Some(kept) => text = kept,
            None => {
                let shown = drawing::without_notes(&settled).unwrap_or(settled);
                return super::columns::without_heads(&shown);
            }
        }
    }
}

/// A snapshot taken by any version, without live lists: before
/// [`snapshot`] left them out, they were kept as callouts.
pub fn without_live_lists(snapshot: String) -> String {
    let mut text = snapshot;
    while live_list::opens(&text) {
        let code = super::code_ranges(&text, true, Kept::Published);
        match live_list::without(&text, &code) {
            Some(kept) => text = kept,
            None => break,
        }
    }
    text
}

/// The headings of the live lists that [`snapshot`] leaves out of `source`.
pub fn live_list_headings(source: &str) -> Vec<String> {
    let (text, _, code) = settle(source.to_string(), true, Settle::Comments, Kept::Published);
    live_list::headings(&text, &code)
}

/// The text without the marker lines of column layouts, for a summary of
/// the note in plain text.
pub fn without_column_markers(text: &str) -> String {
    super::columns::without_markers(text)
}

/// The snapshot as visitors get it, still Markdown: no frontmatter, each
/// wikilink a link to a published note or muted text, each reference muted
/// text (`Publication#view_body`). Kept code is left as written.
/// A Markdown link to a note's file (`[text](Note.md)`) is resolved and
/// shown the same way, as a wikilink aliased with its text.
pub fn view(snapshot: &str, resolve: impl Fn(&WikiLink) -> Target) -> String {
    view_dated(snapshot, resolve, None)
}

/// [`view`], with each link to a daily note that shows its title, such as
/// `[[2026-11-21]]`, reading as the day in `date_format`.
pub fn view_dated(
    snapshot: &str,
    resolve: impl Fn(&WikiLink) -> Target,
    date_format: Option<&str>,
) -> String {
    let body = &snapshot[scan::frontmatter_len(snapshot).unwrap_or(0)..];
    let (text, tokens, _) = settle(
        super::without_token_chars(body),
        false,
        Settle::WikilinksAndReferences,
        Kept::Published,
    );
    replace_tokens(&text, |i| match &tokens[i] {
        Token::Wiki(link) => {
            let link = &dated(link, date_format);
            match resolve(link) {
                Target::Image { src } => {
                    let (alt, size) = image_parts(link);
                    format!("![{}{size}]({src})", markdown_text(alt))
                }
                target => match link_view(link, &target) {
                    LinkView::Href(href) => format!("[{}]({href})", markdown_text(link.text())),
                    LinkView::Off => span("link-off", link.text()),
                    LinkView::EmbedOff(text) => span("embed-off", &text),
                    LinkView::Wiki { .. } => unreachable!("link_view never returns Wiki"),
                },
            }
        }
        Token::Reference(label) => span("link-off", label),
    })
}

/// `link` with the day its daily-note title names as its alias, when it
/// shows its title: it has no alias, or the alias is the title.
fn dated(link: &WikiLink, date_format: Option<&str>) -> WikiLink {
    let shows_title = link.text() == link.title;
    match date_format.filter(|_| shows_title && !link.embed) {
        Some(format) => match super::day_label(&link.title, format) {
            Some(day) => WikiLink {
                alias: Some(day),
                ..link.clone()
            },
            None => link.clone(),
        },
        None => link.clone(),
    }
}

/// The links the publish check lists (`Publication.check`): wikilinks and
/// Markdown links to notes' files in `text` outside the code publishing
/// keeps, in order.
pub fn checked_links(text: &str) -> Vec<WikiLink> {
    let code = super::code_ranges(text, false, Kept::Published);
    let mut links = super::wikilinks_outside(text, &code);
    let notes: Vec<WikiLink> = super::note_links::note_links_outside(text, &code)
        .into_iter()
        .filter(|n| {
            !links
                .iter()
                .any(|w| w.range.start < n.range.end && n.range.start < w.range.end)
        })
        .collect();
    links.extend(notes);
    links.sort_by_key(|l| l.range.start);
    links
}

/// Whether a link title names a file other than a note
/// (`Publication::FILE`).
pub fn names_file(title: &str) -> bool {
    file_extension(title).is_some()
}

/// The file a link title names without its folder, which is how an
/// attachment is found.
pub fn file_name(title: &str) -> &str {
    title
        .rsplit_once('/')
        .map_or(title, |(_, name)| name)
        .trim()
}

/// What `![[photo.png|a dog|300]]` says about the picture, and its size as
/// the end of a Markdown image's alt text (`\|300`, escaped so it holds in
/// a table row). A bare name describes nothing, as a file name says nothing
/// about the picture.
fn image_parts(link: &WikiLink) -> (&str, String) {
    let text = link.text();
    match super::html::image_size(text, true) {
        Some((alt, width, height)) => {
            let height = height.map(|h| format!("x{h}")).unwrap_or_default();
            (alt, format!("\\|{width}{height}"))
        }
        None if text == link.title => ("", String::new()),
        None => (text, String::new()),
    }
}

/// HTML for visitors: [`view`] rendered.
pub fn render(snapshot: &str, resolve: impl Fn(&WikiLink) -> Target) -> String {
    render_html(&view(snapshot, resolve), &RenderOptions::default())
}

fn link_view(link: &WikiLink, target: &Target) -> LinkView {
    match target {
        Target::Missing if link.embed && file_extension(&link.title).is_some() => {
            let image = file_extension(&link.title).is_some_and(|ext| {
                ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"]
                    .iter()
                    .any(|i| ext.eq_ignore_ascii_case(i))
            });
            LinkView::EmbedOff(format!(
                "{} not available",
                if image { "Image" } else { "File" }
            ))
        }
        Target::Note { href: Some(href) } => LinkView::Href(href.clone()),
        _ if link.embed => LinkView::EmbedOff("Embedded page not shared".into()),
        _ => LinkView::Off,
    }
}

/// `\.(?!md\z)[a-z0-9]{1,5}\z` with `i` (`Publication::FILE`).
fn file_extension(title: &str) -> Option<&str> {
    let (_, ext) = title.rsplit_once('.')?;
    let ok = (1..=5).contains(&ext.len()) && ext.bytes().all(|c| c.is_ascii_alphanumeric());
    (ok && !ext.eq_ignore_ascii_case("md")).then_some(ext)
}

/// Link text that reads as itself. Besides the brackets and backslash the
/// server escaped, `%`, `` ` `` and `<` are escaped so the text cannot open
/// a comment or a code span.
fn markdown_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '[' | ']' | '\\' | '%' | '`' | '<') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// A muted span. Its text is escaped like `ERB::Util.html_escape`, and also
/// `%`, `` ` ``, `[`, `]` and `\`, so when the Markdown is rendered it
/// cannot open a comment, a code span or a wikilink, or escape the closing
/// tag.
fn span(class: &str, text: &str) -> String {
    let mut out = format!("<span class=\"{class}\">");
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '%' => out.push_str("&#37;"),
            '`' => out.push_str("&#96;"),
            '[' => out.push_str("&#91;"),
            ']' => out.push_str("&#93;"),
            '\\' => out.push_str("&#92;"),
            c => out.push(c),
        }
    }
    out.push_str("</span>");
    out
}
