//! The docs pages (`DocsController`, `DocsHelper`, app/views/docs), each also
//! served as Markdown at `/docs/<page>.md`. Every page has one Markdown
//! source: the built-in pages are in `docs/`, the rest are the repo's
//! Markdown files. comrak renders them as Commonmarker does; Commonmarker
//! wraps it.
//!
//! The REST reference and the scopes come from `docs/reference.json`, which
//! was written from Rails' `ApiDocs` (the route table and
//! config/api_docs.yml) and `ApiScope`. The MCP tools and resources come
//! from the served definitions (`ai::endpoint::reference`).
use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::OnceLock;

use axum::Router;
use axum::extract::Path;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use comrak::html::format_node_default;
use comrak::nodes::NodeValue;
use comrak::{Arena, Options, create_formatter, parse_document};
use serde_json::Value;

use super::home::{Section, SitePage, connect_agent, nonce, self_host, site_response};
use crate::browser::{Browser, esc};
use crate::{ApiError, AppState};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/docs", get(index))
        .route("/docs/{page}", get(show))
        .merge(super::llms::router())
        .method_not_allowed_fallback(super::not_found)
}

pub(super) struct Page {
    pub slug: &'static str,
    pub title: &'static str,
    /// One line for the docs index and `/llms.txt`, with `code` in backticks.
    pub summary: &'static str,
}

/// `DocsController::PAGES`, in the nav's order.
pub(super) const PAGES: [Page; 12] = [
    Page {
        slug: "using",
        title: "Using Aquamarine",
        summary: "What each part of the app does: Today, notes, tasks, calendar, AI, workflows, extensions and the `@`, `[[`, `%` and `Ctrl+J` triggers.",
    },
    Page {
        slug: "gmail",
        title: "Gmail",
        summary: "Drafted replies to your mail, and what Aquamarine reads and keeps.",
    },
    Page {
        slug: "api",
        title: "REST API",
        summary: "Every endpoint under `/api/v1`, the token scopes and the error format.",
    },
    Page {
        slug: "mcp",
        title: "MCP server",
        summary: "Connecting an MCP client to `/mcp`, and its tools and resources.",
    },
    Page {
        slug: "publishing",
        title: "Publishing",
        summary: "Public pages: what visitors see, passwords and expiry, slugs and custom domains.",
    },
    Page {
        slug: "install",
        title: "Install",
        summary: "Installing the web app, the Linux desktop app and the browser extension, and checking a download.",
    },
    Page {
        slug: "self-hosting",
        title: "Self-hosting",
        summary: "Running the server and Postgres with Docker Compose, one command and one check per step.",
    },
    Page {
        slug: "extension-quickstart",
        title: "Extension quickstart",
        summary: "A reading list in about 50 lines: a collection, a `ui.crud` tab, a command and MCP tools.",
    },
    Page {
        slug: "extensions",
        title: "Writing extensions",
        summary: "Building an extension step by step: widgets, commands, tabs and records.",
    },
    Page {
        slug: "extension-components",
        title: "Extension components",
        summary: "Ready-made lists, forms, tables, pickers, charts and confirmations for extension tabs.",
    },
    Page {
        slug: "extension-api",
        title: "Extension API",
        summary: "Every `aquamarine` method, the scopes, extension records and their MCP tools.",
    },
    Page {
        slug: "sharing-extensions",
        title: "Sharing extensions",
        summary: "The manifest rules and how to add an extension to the community index.",
    },
];

/// The pages written for these docs. `{origin}` and `{host}` stand for the
/// request's; see `split` for the `{{…}}` lines.
const BUILT_IN: [(&str, &str); 7] = [
    ("api", include_str!("docs/api.md")),
    ("mcp", include_str!("docs/mcp.md")),
    ("publishing", include_str!("docs/publishing.md")),
    ("self-hosting", include_str!("docs/self-hosting.md")),
    ("install", include_str!("docs/install.md")),
    ("using", include_str!("docs/using.md")),
    ("gmail", include_str!("docs/gmail.md")),
];

/// `DocsController::MARKDOWN`: page, repo path and source.
const MARKDOWN: [(&str, &str, &str); 5] = [
    (
        "extension-quickstart",
        "docs/extensions/quickstart.md",
        include_str!("../../../../docs/extensions/quickstart.md"),
    ),
    (
        "extensions",
        "docs/extensions/guide.md",
        include_str!("../../../../docs/extensions/guide.md"),
    ),
    (
        "extension-components",
        "docs/extensions/components.md",
        include_str!("../../../../docs/extensions/components.md"),
    ),
    (
        "extension-api",
        "docs/extensions/api.md",
        include_str!("../../../../docs/extensions/api.md"),
    ),
    (
        "sharing-extensions",
        "community/CONTRIBUTING.md",
        include_str!("../../../../community/CONTRIBUTING.md"),
    ),
];

/// A page's body and its outline: the id and text of each second-level
/// heading.
#[derive(Default)]
struct Doc {
    body: String,
    outline: Vec<(String, String)>,
}

/// GitHub's anchor for a heading, which the Markdown files' own links use:
/// lowercase, word characters, `-` and spaces kept, spaces as `-`.
fn anchor(text: &str) -> String {
    text.trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == ' ')
        .map(|c| if c == ' ' { '-' } else { c })
        .collect()
}

/// `inline_code`: escaped text with its `backticked` parts as code.
fn inline_code(text: &str) -> String {
    let escaped = esc(text);
    let mut out = String::with_capacity(escaped.len());
    let mut rest = escaped.as_str();
    while let Some(start) = rest.find('`') {
        let after = &rest[start + 1..];
        match after.find('`') {
            Some(end) if end > 0 => {
                out.push_str(&rest[..start]);
                out.push_str("<code>");
                out.push_str(&after[..end]);
                out.push_str("</code>");
                rest = &after[end + 1..];
            }
            _ => {
                out.push_str(&rest[..=start]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

fn reference() -> &'static Value {
    static REFERENCE: OnceLock<Value> = OnceLock::new();
    REFERENCE.get_or_init(|| {
        let mut reference: Value = serde_json::from_str(include_str!("docs/reference.json"))
            .expect("docs/reference.json is JSON");
        let (tools, resources) = super::ai::endpoint::reference();
        reference["mcp_tools"] = Value::Array(tools);
        reference["mcp_resources"] = Value::Array(resources);
        reference
    })
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The docs layout (layouts/docs.html.erb) inside the site layout.
fn respond(b: &mut Browser, page: Option<&str>, title: &str, doc: &Doc) -> Response {
    let overview = if page.is_none() {
        r#" aria-current="page""#
    } else {
        ""
    };
    let links: String = PAGES
        .iter()
        .map(|p| {
            let current = if page == Some(p.slug) {
                r#" aria-current="page""#
            } else {
                ""
            };
            format!(
                "\n        <a{current} href=\"/docs/{}\">{}</a>",
                p.slug, p.title
            )
        })
        .collect();
    let outline_links: String = doc
        .outline
        .iter()
        .map(|(id, text)| format!("\n          <a href=\"#{}\">{}</a>", esc(id), esc(text)))
        .collect();
    let (outline, phone_outline) = if doc.outline.is_empty() {
        (String::new(), String::new())
    } else {
        (
            format!(
                r#"
    <nav class="docs-outline" aria-label="On this page">
        <p>On this page</p>{outline_links}
      </nav>"#
            ),
            format!(
                r#"
      <details class="docs-pick">
        <summary>On this page</summary>
        <nav aria-label="On this page">{outline_links}
        </nav>
      </details>"#
            ),
        )
    };
    // Phones show the nav and the outline as two closed pickers above the
    // page, so the page opens on its title; wider windows show the columns.
    let current = match page {
        None => "Overview",
        Some(slug) => PAGES
            .iter()
            .find(|p| p.slug == slug)
            .map_or(title, |p| p.title),
    };
    let current = esc(current);
    let body = format!(
        r#"<div class="docs">
    <div class="docs-phone">
      <details class="docs-pick">
        <summary>Docs · {current}</summary>
        <nav aria-label="Docs">
          <a{overview} href="/docs">Overview</a>{links}
        </nav>
      </details>{phone_outline}
    </div>
    <nav class="docs-nav" aria-label="Docs">
      <a{overview} href="/docs">Overview</a>{links}
    </nav>
    <main class="docs-body">
      {}
    </main>{outline}
  </div>"#,
        doc.body
    );
    let known = page.filter(|slug| PAGES.iter().any(|p| p.slug == *slug));
    let head = known.map_or_else(String::new, |slug| {
        format!(r#"<link rel="alternate" type="text/markdown" href="/docs/{slug}.md">"#)
    });
    let nonce = nonce();
    site_response(
        b,
        &nonce,
        &SitePage {
            title: Some(title),
            description: None,
            head: &head,
            section: Section::Docs,
            body: &body,
        },
    )
}

/// `GET /docs`.
async fn index(mut b: Browser) -> Response {
    let mut body = String::from(
        r#"<h1>Docs</h1>
<p class="docs-lede">Using Aquamarine, running it, building on it and sharing pages publicly. Every page is also served as Markdown, listed in <a href="/llms.txt">llms.txt</a>.</p>

<dl class="docs-index">"#,
    );
    for page in &PAGES {
        let _ = write!(
            body,
            "\n  <dt><a href=\"/docs/{}\">{}</a></dt>\n  <dd>{}</dd>",
            page.slug,
            page.title,
            inline_code(page.summary)
        );
    }
    body.push_str(
        "\n  <dt><a href=\"/extensions\">Extension gallery</a></dt>\n  <dd>The community extensions, what each one can reach, and a link to install it.</dd>\n</dl>\n",
    );
    let doc = Doc {
        body,
        outline: Vec::new(),
    };
    respond(&mut b, None, "Docs", &doc)
}

/// `GET /docs/:page` and `GET /docs/:page.md`. Rails' route constraint
/// allows only the listed pages, so anything else is not routed.
async fn show(mut b: Browser, Path(page): Path<String>) -> Response {
    let base_url = b.base_url();
    if let Some(slug) = page.strip_suffix(".md") {
        return markdown_response(slug, &base_url)
            .unwrap_or_else(|| ApiError::not_found().into_response());
    }
    let Some(found) = PAGES.iter().find(|p| p.slug == page) else {
        return missing(&mut b, &page);
    };
    let doc = if let Some(source) = built_in(found.slug) {
        built_in_html(source, &base_url)
    } else {
        let rendered = markdown_docs()
            .iter()
            .find(|(page, _)| *page == found.slug)
            .map(|(_, doc)| doc);
        return match rendered {
            Some(doc) => respond(&mut b, Some(found.slug), found.title, doc),
            None => missing(&mut b, &page),
        };
    };
    respond(&mut b, Some(found.slug), found.title, &doc)
}

/// 404 for an unknown docs address: the docs layout in a browser, JSON for
/// a client that asked for it.
fn missing(b: &mut Browser, page: &str) -> Response {
    if b.wants_json() {
        return ApiError::not_found().into_response();
    }
    let doc = Doc {
        body:
            "<h1>No docs page at this address</h1>\n<p><a href=\"/docs\">See all docs pages</a></p>"
                .to_string(),
        outline: Vec::new(),
    };
    (
        StatusCode::NOT_FOUND,
        respond(b, Some(page), "Not found", &doc),
    )
        .into_response()
}

fn built_in(slug: &str) -> Option<&'static str> {
    BUILT_IN
        .iter()
        .find(|(page, _)| *page == slug)
        .map(|(_, source)| *source)
}

/// A page's Markdown, with the request's origin in its links.
fn markdown_text(slug: &str, base_url: &str) -> Option<String> {
    if let Some(source) = built_in(slug) {
        return Some(built_in_markdown(source, base_url));
    }
    let (_, path, source) = MARKDOWN.iter().find(|(page, _, _)| *page == slug)?;
    Some(absolute_links(source, path, base_url))
}

fn markdown_response(slug: &str, base_url: &str) -> Option<Response> {
    let body = markdown_text(slug, base_url)?;
    Some(
        (
            [
                (header::CONTENT_TYPE, "text/markdown; charset=utf-8"),
                (header::CACHE_CONTROL, "max-age=0, private, must-revalidate"),
            ],
            body,
        )
            .into_response(),
    )
}

/// One part of a built-in source. `split` reads these lines:
///
/// - `{{name}}` alone: generated content, different for HTML and Markdown;
/// - `{{md}}` to `{{/md}}`: only in the Markdown;
/// - `{{name}}` to `{{/name}}`: in the Markdown where it stands, and in the
///   HTML only where the `{{name}}`-using generated content puts it.
enum Part<'a> {
    Text(&'a str),
    Generated(&'a str),
    MarkdownOnly(&'a str),
    Region(&'a str, &'a str),
}

fn marker(line: &str) -> Option<&str> {
    line.trim_end()
        .strip_prefix("{{")?
        .strip_suffix("}}")
        .filter(|name| !name.is_empty() && !name.starts_with('/'))
}

fn split(source: &str) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let (mut text_start, mut pos) = (0, 0);
    while pos < source.len() {
        let line_end = source[pos..]
            .find('\n')
            .map_or(source.len(), |i| pos + i + 1);
        let Some(name) = marker(&source[pos..line_end]) else {
            pos = line_end;
            continue;
        };
        if text_start < pos {
            parts.push(Part::Text(&source[text_start..pos]));
        }
        let close = format!("{{{{/{name}}}}}");
        pos = match source[line_end..].find(&close) {
            Some(end) => {
                let inner = &source[line_end..line_end + end];
                parts.push(if name == "md" {
                    Part::MarkdownOnly(inner)
                } else {
                    Part::Region(name, inner)
                });
                let after = line_end + end + close.len();
                after + usize::from(source[after..].starts_with('\n'))
            }
            None => {
                parts.push(Part::Generated(name));
                line_end
            }
        };
        text_start = pos;
    }
    if text_start < source.len() {
        parts.push(Part::Text(&source[text_start..]));
    }
    parts
}

/// Generated content for the HTML page: Markdown, or HTML kept out of
/// comrak's reach.
enum Piece {
    Markdown(String),
    Html(String),
}

fn generated_html(name: &str, base_url: &str, regions: &HashMap<&str, String>) -> Vec<Piece> {
    let region = |name: &str| regions.get(name).cloned().unwrap_or_default();
    match name {
        "scopes" => vec![Piece::Markdown(scopes_table())],
        "endpoints" => endpoints_html(),
        "tools" => vec![Piece::Html(tools_html())],
        "resources" => vec![Piece::Html(resources_html())],
        "connect" => vec![Piece::Html(connect_agent(base_url, &region("token")))],
        "tabs" => vec![Piece::Html(self_host(base_url))],
        _ => Vec::new(),
    }
}

fn generated_markdown(name: &str) -> String {
    match name {
        "scopes" => scopes_table(),
        "endpoints" => endpoints_markdown(),
        "tools" => tools_markdown(),
        "resources" => resources_markdown(),
        _ => String::new(),
    }
}

/// The request's origin and host in place of `{origin}` and `{host}`.
fn substitute(text: &str, base_url: &str, escape: fn(&str) -> String) -> String {
    text.replace("{origin}", &escape(base_url))
        .replace("{host}", &escape(host(base_url)))
}

fn built_in_html(source: &str, base_url: &str) -> Doc {
    let parts = split(source);
    let regions: HashMap<&str, String> = parts
        .iter()
        .filter_map(|part| match part {
            Part::Region(name, inner) => Some((*name, render(inner, "", false).body)),
            _ => None,
        })
        .collect();
    let mut markdown = String::new();
    let mut blocks = Vec::new();
    for part in &parts {
        match part {
            Part::Text(text) => markdown.push_str(text),
            Part::Generated(name) => {
                for piece in generated_html(name, base_url, &regions) {
                    match piece {
                        Piece::Markdown(text) => markdown.push_str(&text),
                        Piece::Html(html) => {
                            let _ = write!(markdown, "\n\nAQUAMARINE-BLOCK-{}\n\n", blocks.len());
                            blocks.push(html);
                        }
                    }
                }
            }
            Part::MarkdownOnly(_) | Part::Region(..) => {}
        }
    }
    let mut doc = render(&markdown, "", true);
    for (i, html) in blocks.iter().enumerate() {
        doc.body = doc
            .body
            .replacen(&format!("<p>AQUAMARINE-BLOCK-{i}</p>"), html, 1);
    }
    doc.body = substitute(&doc.body, base_url, esc);
    doc
}

fn built_in_markdown(source: &str, base_url: &str) -> String {
    let mut markdown = String::new();
    for part in split(source) {
        match part {
            Part::Text(text) | Part::MarkdownOnly(text) | Part::Region(_, text) => {
                markdown.push_str(text);
            }
            Part::Generated(name) => markdown.push_str(&generated_markdown(name)),
        }
    }
    let markdown = substitute(&markdown, base_url, str::to_string);
    absolute_links(&markdown, "", base_url)
}

/// `api_scope_label`.
fn api_scope_label(scope: &Value) -> String {
    match scope {
        Value::String(s) if s == "full" => "Full token".into(),
        Value::String(s) if s == "none" => "None".into(),
        Value::String(s) if s == "any_read" => "Any read: scope".into(),
        Value::Array(scopes) => scopes
            .iter()
            .map(|s| format!("`{}`", s.as_str().unwrap_or_default()))
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// `mcp_scope_label`.
fn mcp_scope_label(scope: &str) -> String {
    match scope {
        "any_read" => "Any read: scope".into(),
        "any_write" => "Any write: scope".into(),
        _ => scope
            .split(' ')
            .map(|s| format!("`{s}`"))
            .collect::<Vec<_>>()
            .join(" "),
    }
}

fn scopes_table() -> String {
    let reference = reference();
    let mut table = String::from("| Scope | Covers |\n| --- | --- |\n");
    for family in list(reference, "scopes") {
        let (name, covers) = (text(family, "family"), text(family, "covers"));
        let _ = writeln!(table, "| `read:{name}` | Read {covers} |");
        let _ = writeln!(table, "| `write:{name}` | Change {covers} |");
    }
    for extra in list(reference, "extra_scopes") {
        let _ = writeln!(
            table,
            "| `{}` | {} |",
            text(extra, "scope"),
            text(extra, "covers")
        );
    }
    table
}

fn verbs(endpoint: &Value) -> String {
    list(endpoint, "verbs")
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>()
        .join(", ")
}

fn endpoints_html() -> Vec<Piece> {
    let mut pieces = Vec::new();
    for section in list(reference(), "api") {
        pieces.push(Piece::Markdown(format!(
            "\n## {}\n",
            text(section, "title")
        )));
        let mut cards = String::new();
        for endpoint in list(section, "endpoints") {
            let _ = write!(
                cards,
                r#"    <div class="endpoint">
      <p class="endpoint-head">
        <code>{} {}</code>
        <span class="endpoint-scope">{}</span>
      </p>
      <p>{}</p>
    </div>
"#,
                esc(&verbs(endpoint)),
                esc(text(endpoint, "path")),
                inline_code(&api_scope_label(
                    endpoint.get("scope").unwrap_or(&Value::Null)
                )),
                inline_code(text(endpoint, "description")),
            );
        }
        pieces.push(Piece::Html(cards));
    }
    pieces
}

fn endpoints_markdown() -> String {
    let mut out = String::new();
    for section in list(reference(), "api") {
        let _ = writeln!(out, "\n## {}\n", text(section, "title"));
        for endpoint in list(section, "endpoints") {
            let _ = writeln!(
                out,
                "- `{} {}` ({}): {}",
                verbs(endpoint),
                text(endpoint, "path"),
                api_scope_label(endpoint.get("scope").unwrap_or(&Value::Null)),
                text(endpoint, "description"),
            );
        }
    }
    out
}

fn tools_html() -> String {
    let mut out = String::new();
    for tool in list(reference(), "mcp_tools") {
        let arguments = list(tool, "arguments");
        let args = if arguments.is_empty() {
            String::new()
        } else {
            let items: String = arguments
                .iter()
                .map(|arg| {
                    let required = if arg.get("required").and_then(Value::as_bool) == Some(true) {
                        ", required"
                    } else {
                        ""
                    };
                    let description = arg
                        .get("description")
                        .and_then(Value::as_str)
                        .map(|d| format!(" · {}", inline_code(d)))
                        .unwrap_or_default();
                    format!(
                        r#"
          <li>
            <code>{}</code>
            <span class="muted">{}{required}</span>
            {description}
          </li>"#,
                        esc(text(arg, "name")),
                        esc(text(arg, "type")),
                    )
                })
                .collect();
            format!("\n      <ul class=\"endpoint-args\">{items}\n      </ul>")
        };
        let _ = write!(
            out,
            r#"  <div class="endpoint">
    <p class="endpoint-head">
      <code>{}</code>
      <span class="endpoint-scope">{}</span>
    </p>
    <p>{}</p>{args}
  </div>
"#,
            esc(text(tool, "name")),
            inline_code(&mcp_scope_label(text(tool, "scope"))),
            inline_code(text(tool, "description")),
        );
    }
    out
}

fn tools_markdown() -> String {
    let mut out = String::new();
    for tool in list(reference(), "mcp_tools") {
        let _ = writeln!(
            out,
            "- `{}` ({}): {}",
            text(tool, "name"),
            mcp_scope_label(text(tool, "scope")),
            text(tool, "description"),
        );
        for arg in list(tool, "arguments") {
            let required = if arg.get("required").and_then(Value::as_bool) == Some(true) {
                ", required"
            } else {
                ""
            };
            let description = arg
                .get("description")
                .and_then(Value::as_str)
                .map(|d| format!(": {d}"))
                .unwrap_or_default();
            let _ = writeln!(
                out,
                "  - `{}` ({}{required}){description}",
                text(arg, "name"),
                text(arg, "type"),
            );
        }
    }
    out
}

fn resources_html() -> String {
    let mut out = String::new();
    for resource in list(reference(), "mcp_resources") {
        let _ = write!(
            out,
            r#"  <div class="endpoint">
    <p class="endpoint-head">
      <code>{}</code>
      <span class="endpoint-scope"><code>{}</code></span>
    </p>
    <p>One {} as JSON, the same shape the REST API answers.</p>
  </div>
"#,
            esc(text(resource, "uri")),
            esc(text(resource, "scope")),
            esc(text(resource, "singular")),
        );
    }
    out
}

fn resources_markdown() -> String {
    let mut out = String::new();
    for resource in list(reference(), "mcp_resources") {
        let _ = writeln!(
            out,
            "- `{}` (`{}`): One {} as JSON, the same shape the REST API answers.",
            text(resource, "uri"),
            text(resource, "scope"),
            text(resource, "singular"),
        );
    }
    out
}

/// `request.host`: the base URL without scheme and port.
fn host(base_url: &str) -> &str {
    let host = base_url.split_once("://").map_or(base_url, |(_, h)| h);
    match host.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    }
}

/// The Markdown pages, rendered once.
fn markdown_docs() -> &'static [(&'static str, Doc)] {
    static DOCS: OnceLock<Vec<(&'static str, Doc)>> = OnceLock::new();
    DOCS.get_or_init(|| {
        MARKDOWN
            .iter()
            .map(|(page, path, source)| (*page, render(source, path, false)))
            .collect()
    })
}

#[derive(Default)]
struct Rendering {
    outline: Vec<(String, String)>,
    /// Whether the paragraph under the `h1` gets the docs' lede style.
    lede: bool,
}

/// `markdown_doc`: Commonmarker's defaults with raw HTML dropped and soft
/// line breaks kept; `h2` and `h3` get GitHub's anchors, lists the docs
/// class, tables a scrolling wrapper, and links to the other rendered
/// files point at their docs page.
fn render(source: &str, path: &str, lede: bool) -> Doc {
    let mut options = Options::default();
    options.extension.strikethrough = true;
    options.extension.table = true;
    options.extension.autolink = true;
    options.extension.tasklist = true;
    options.render.github_pre_lang = true;
    let arena = Arena::new();
    let root = parse_document(&arena, source, &options);
    for node in root.descendants() {
        if let NodeValue::Link(ref mut link) = node.data_mut().value {
            link.url = markdown_link(path, &link.url);
        }
    }
    let mut body = String::new();
    let rendering = Rendering {
        outline: Vec::new(),
        lede,
    };
    let rendering = MarkdownFormatter::format_document(root, &options, &mut body, rendering)
        .expect("writing to a String");
    Doc {
        body,
        outline: rendering.outline,
    }
}

create_formatter!(MarkdownFormatter<Rendering>, {
    NodeValue::Heading(ref heading) => |context, node, entering| {
        if !matches!(heading.level, 2 | 3) {
            return format_node_default(context, node, entering);
        }
        if entering {
            let text = node.collect_text();
            let id = anchor(&text);
            context.cr()?;
            write!(context, "<h{} id=\"", heading.level)?;
            context.escape(&id)?;
            context.write_str("\">")?;
            if heading.level == 2 {
                context.user.outline.push((id, text));
            }
        } else {
            write!(context, "</h{}>", heading.level)?;
            context.lf()?;
        }
    },
    NodeValue::Paragraph => |context, node, entering| {
        let under_title = node.previous_sibling().is_some_and(|previous| {
            matches!(previous.data().value, NodeValue::Heading(ref h) if h.level == 1)
        });
        if !(context.user.lede && under_title) {
            return format_node_default(context, node, entering);
        }
        if entering {
            context.cr()?;
            context.write_str("<p class=\"docs-lede\">")?;
        } else {
            context.write_str("</p>")?;
            context.lf()?;
        }
    },
    NodeValue::List(ref list) => |context, entering| {
        let tag = if list.list_type == comrak::nodes::ListType::Bullet { "ul" } else { "ol" };
        if entering {
            context.cr()?;
            write!(context, "<{tag} class=\"docs-list\"")?;
            if tag == "ol" && list.start != 1 {
                write!(context, " start=\"{}\"", list.start)?;
            }
            context.write_str(">")?;
        } else {
            write!(context, "</{tag}>")?;
        }
        context.lf()?;
    },
    NodeValue::Table(_) => |context, node, entering| {
        if entering {
            context.cr()?;
            context.write_str("<div class=\"docs-table\">")?;
            return format_node_default(context, node, entering);
        }
        let children = format_node_default(context, node, entering)?;
        context.write_str("</div>")?;
        context.lf()?;
        return Ok(children);
    },
});

/// `markdown_link`: a relative link to another rendered file goes to its
/// docs page, and one into community/ to its copy under /extensions.
fn markdown_link(from: &str, href: &str) -> String {
    let scheme = href
        .split_once(':')
        .is_some_and(|(s, _)| !s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase()));
    if scheme || href.starts_with('#') || href.starts_with('/') {
        return href.to_string();
    }
    let (target, anchor) = match href.split_once('#') {
        Some((target, anchor)) => (target, Some(anchor)),
        None => (href, None),
    };
    let dir = from.rsplit_once('/').map_or("", |(dir, _)| dir);
    let file = clean_path(&format!("{dir}/{target}"));
    let url = if let Some((page, _, _)) = MARKDOWN.iter().find(|(_, path, _)| *path == file) {
        format!("/docs/{page}")
    } else if let Some(rest) = file.strip_prefix("community/") {
        format!("/extensions/{rest}")
    } else {
        return href.to_string();
    };
    match anchor {
        Some(anchor) => format!("{url}#{anchor}"),
        None => url,
    }
}

/// The inline links of a Markdown page served as Markdown, made absolute,
/// with links to docs pages pointing at their Markdown copy, so a reader
/// holding only the text can follow them.
fn absolute_links(markdown: &str, from: &str, base_url: &str) -> String {
    let mut out = String::with_capacity(markdown.len());
    let mut rest = markdown;
    while let Some(start) = rest.find("](") {
        let (before, after) = rest.split_at(start + 2);
        out.push_str(before);
        let end = after.find([')', ' ']).unwrap_or(after.len());
        let href = markdown_link(from, &after[..end]);
        let href = match href.strip_prefix("/docs/") {
            Some(page) => {
                let (slug, anchor) = page.split_once('#').map_or((page, ""), |(s, a)| (s, a));
                let hash = if anchor.is_empty() { "" } else { "#" };
                format!("{base_url}/docs/{slug}.md{hash}{anchor}")
            }
            None if href.starts_with('/') => format!("{base_url}{href}"),
            None => href,
        };
        out.push_str(&href);
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

/// `Pathname#cleanpath` for a relative path.
fn clean_path(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    parts.join("/")
}

#[cfg(test)]
mod tests {
    use axum::http::{StatusCode, header};

    use super::{BUILT_IN, PAGES, built_in_html, markdown_response, markdown_text};

    const BASE: &str = "http://notes.example.com:8080";

    #[test]
    fn every_page_is_served_as_markdown_with_the_requests_origin() {
        for page in &PAGES {
            let response = markdown_response(page.slug, BASE).expect(page.slug);
            assert_eq!(response.status(), StatusCode::OK, "{}", page.slug);
            assert_eq!(
                response.headers()[header::CONTENT_TYPE],
                "text/markdown; charset=utf-8",
                "{}",
                page.slug
            );
        }
        assert!(markdown_response("nope", BASE).is_none());

        let mcp = markdown_text("mcp", BASE).unwrap();
        assert!(mcp.contains(&format!(
            "`claude mcp add --transport http aquamarine {BASE}/mcp`"
        )));
        assert!(mcp.contains("`tools/list`"));
        assert!(
            markdown_text("api", BASE)
                .unwrap()
                .contains(&format!("curl {BASE}/api/v1/tasks"))
        );
        assert!(
            markdown_text("publishing", BASE)
                .unwrap()
                .contains("| `CNAME` | `notes.example.com` | `notes.example.com` |")
        );
        // Links between pages go to the other page's Markdown copy.
        assert!(mcp.contains(&format!("]({BASE}/docs/api.md#scopes)")));
        assert!(
            markdown_text("extensions", BASE)
                .unwrap()
                .contains(&format!("]({BASE}/docs/extension-api.md)"))
        );
    }

    #[test]
    fn html_pages_show_the_requests_origin_escaped() {
        let body = built_in_html(BUILT_IN[1].1, BASE).body;
        assert!(body.contains(&format!(
            "<code>claude mcp add --transport http aquamarine {BASE}/mcp</code>"
        )));
        assert!(body.contains(&format!("<code>POST {BASE}/mcp</code>")));
        let tabs = built_in_html(BUILT_IN[3].1, BASE).body;
        assert!(tabs.contains(&format!(
            "Set up Aquamarine on this server by following {BASE}/docs/self-hosting.md."
        )));

        let hostile = built_in_html(BUILT_IN[1].1, r#"http://a"><b>"#).body;
        assert!(!hostile.contains(r#"a"><b>"#));
        assert!(hostile.contains("<code>POST http://a&quot;&gt;&lt;b&gt;/mcp</code>"));
    }

    /// The quickstart's code blocks are the example extension's files: the
    /// blocks whose info string names a file, joined by a blank line, are
    /// that whole file, and every file of the example is shown.
    #[test]
    fn the_quickstart_shows_the_example_extension_whole() {
        const EXAMPLE: [(&str, &str); 2] = [
            (
                "manifest.json",
                include_str!("../../../../community/examples/reading-list/manifest.json"),
            ),
            (
                "main.js",
                include_str!("../../../../community/examples/reading-list/main.js"),
            ),
        ];
        let doc = include_str!("../../../../docs/extensions/quickstart.md");
        let mut shown: Vec<(&str, Vec<String>)> = Vec::new();
        let mut lines = doc.lines();
        while let Some(line) = lines.next() {
            let Some(info) = line.strip_prefix("```") else {
                continue;
            };
            let file = info
                .split_whitespace()
                .nth(1)
                .expect("a code block names its file");
            let block: String = lines
                .by_ref()
                .take_while(|l| *l != "```")
                .map(|l| format!("{l}\n"))
                .collect();
            match shown.iter_mut().find(|(name, _)| *name == file) {
                Some((_, blocks)) => blocks.push(block),
                None => shown.push((file, vec![block])),
            }
        }
        let names: Vec<&str> = shown.iter().map(|(name, _)| *name).collect();
        assert_eq!(names, ["manifest.json", "main.js"]);
        for (file, blocks) in shown {
            let source = EXAMPLE.iter().find(|(name, _)| *name == file).unwrap().1;
            assert_eq!(blocks.join("\n"), source, "{file}");
        }
        let lines = EXAMPLE
            .iter()
            .map(|(_, s)| s.lines().count())
            .sum::<usize>();
        assert!(lines <= 55, "the example has {lines} lines");
    }

    /// The HTML and Markdown of a built-in page come from one source: the
    /// same second-level headings, and every anchor a page links to exists.
    #[test]
    fn built_in_pages_render_one_source_to_both_forms() {
        let html: Vec<(&str, super::Doc)> = BUILT_IN
            .iter()
            .map(|(slug, source)| (*slug, built_in_html(source, BASE)))
            .collect();
        for (slug, doc) in &html {
            let markdown = markdown_text(slug, BASE).unwrap();
            let headings: Vec<&str> = markdown
                .lines()
                .filter_map(|line| line.strip_prefix("## "))
                .collect();
            let outline: Vec<&str> = doc.outline.iter().map(|(_, text)| text.as_str()).collect();
            assert_eq!(headings, outline, "{slug}");
            assert!(!doc.body.contains("raw HTML omitted"), "{slug}");
            assert!(!doc.body.contains("AQUAMARINE-BLOCK"), "{slug}");
            assert!(!doc.body.contains("<p>{{"), "{slug}");

            for link in doc.body.split("href=\"").skip(1) {
                let href = &link[..link.find('"').unwrap()];
                let (target, anchor) = match href.split_once('#') {
                    Some(("", anchor)) => (*slug, anchor),
                    Some((path, anchor)) => match path.strip_prefix("/docs/") {
                        Some(page) => (page, anchor),
                        None => continue,
                    },
                    None => continue,
                };
                let Some((_, target_doc)) = html.iter().find(|(s, _)| *s == target) else {
                    continue;
                };
                assert!(
                    target_doc.body.contains(&format!(" id=\"{anchor}\"")),
                    "{slug} links to {href}"
                );
            }
        }
    }
}
