//! The docs pages (`DocsController`, `DocsHelper`, app/views/docs). Four
//! pages are the repo's Markdown files rendered as Commonmarker renders
//! them; comrak is the library Commonmarker wraps.
//!
//! The REST and MCP reference lists come from `docs/reference.json`, which
//! was written from Rails' `ApiDocs` (the route table and
//! config/api_docs.yml), `ApiScope` and `McpWorkspace`.
use std::fmt::Write as _;
use std::sync::OnceLock;

use axum::Router;
use axum::extract::Path;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use comrak::html::format_node_default;
use comrak::nodes::NodeValue;
use comrak::{Arena, Options, create_formatter, parse_document};
use serde_json::Value;

use super::home::{SitePage, connect_agent, nonce, site_response};
use crate::browser::{Browser, esc};
use crate::{ApiError, AppState};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/docs", get(index))
        .route("/docs/{page}", get(show))
        .method_not_allowed_fallback(super::not_found)
}

/// `DocsController::PAGES`, in the nav's order.
const PAGES: [(&str, &str); 8] = [
    ("api", "REST API"),
    ("mcp", "MCP server"),
    ("publishing", "Publishing"),
    ("self-hosting", "Self-hosting"),
    ("extensions", "Writing extensions"),
    ("extension-components", "Extension components"),
    ("extension-api", "Extension API"),
    ("sharing-extensions", "Sharing extensions"),
];

/// `DocsController::MARKDOWN`: page, repo path and source.
const MARKDOWN: [(&str, &str, &str); 4] = [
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

impl Doc {
    fn raw(&mut self, html: &str) {
        self.body.push_str(html);
    }

    /// `doc_heading`: an `h2` with the parameterized text as its id.
    fn heading(&mut self, text: &str) {
        let id = parameterize(text);
        let _ = writeln!(self.body, r#"<h2 id="{}">{}</h2>"#, esc(&id), esc(text));
        self.outline.push((id, text.to_string()));
    }
}

/// `String#parameterize` for ASCII text: runs of anything but letters,
/// digits, `-` and `_` become one `-`, without one at either end.
fn parameterize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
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
        serde_json::from_str(include_str!("docs/reference.json"))
            .expect("docs/reference.json is JSON")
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
        .map(|(slug, name)| {
            let current = if page == Some(slug) {
                r#" aria-current="page""#
            } else {
                ""
            };
            format!("\n        <a{current} href=\"/docs/{slug}\">{name}</a>")
        })
        .collect();
    let outline = if doc.outline.is_empty() {
        String::new()
    } else {
        let links: String = doc
            .outline
            .iter()
            .map(|(id, text)| format!("\n          <a href=\"#{}\">{}</a>", esc(id), esc(text)))
            .collect();
        format!(
            r#"
    <nav class="docs-outline" aria-label="On this page">
        <p>On this page</p>{links}
      </nav>"#
        )
    };
    let body = format!(
        r#"<div class="docs">
    <nav class="docs-nav" aria-label="Docs">
      <a{overview} href="/docs">Overview</a>{links}
    </nav>
    <main class="docs-body">
      {}
    </main>{outline}
  </div>"#,
        doc.body
    );
    let nonce = nonce();
    site_response(
        b,
        &nonce,
        &SitePage {
            title: Some(title),
            description: None,
            head: "",
            docs: true,
            body: &body,
        },
    )
}

/// `GET /docs`.
async fn index(mut b: Browser) -> Response {
    let doc = Doc {
        body: INDEX.to_string(),
        outline: Vec::new(),
    };
    respond(&mut b, None, "Docs", &doc)
}

/// `GET /docs/:page`. Rails' route constraint allows only the listed
/// pages, so anything else is not routed.
async fn show(mut b: Browser, Path(page): Path<String>) -> Response {
    let Some(&(slug, title)) = PAGES.iter().find(|(slug, _)| *slug == page) else {
        return ApiError::not_found().into_response();
    };
    let base_url = b.base_url();
    let doc = match slug {
        "api" => api(&base_url),
        "mcp" => mcp(&base_url),
        "publishing" => publishing(&base_url),
        "self-hosting" => self_hosting(),
        _ => {
            let rendered = markdown_docs()
                .iter()
                .find(|(page, _)| *page == slug)
                .map(|(_, doc)| doc);
            return match rendered {
                Some(doc) => respond(&mut b, Some(slug), title, doc),
                None => ApiError::not_found().into_response(),
            };
        }
    };
    respond(&mut b, Some(slug), title, &doc)
}

const INDEX: &str = r#"<h1>Docs</h1>
<p class="docs-lede">Running Aquamarine, building on it and sharing pages publicly.</p>

<dl class="docs-index">
  <dt><a href="/docs/self-hosting">Self-hosting</a></dt>
  <dd>Running the Docker image with Postgres: secrets, sign-in and integrations.</dd>
  <dt><a href="/docs/api">REST API</a></dt>
  <dd>Every endpoint under <code>/api/v1</code>, the token scopes and the error format.</dd>
  <dt><a href="/docs/mcp">MCP server</a></dt>
  <dd>Connecting an MCP client to <code>/mcp</code>, and its tools and resources.</dd>
  <dt><a href="/docs/publishing">Publishing</a></dt>
  <dd>Public pages: what visitors see, passwords and expiry, slugs and custom domains.</dd>
  <dt><a href="/docs/extensions">Writing extensions</a></dt>
  <dd>Building an extension step by step: widgets, commands, tabs and records.</dd>
  <dt><a href="/docs/extension-components">Extension components</a></dt>
  <dd>Ready-made lists, forms, tables, pickers, charts and confirmations for extension tabs.</dd>
  <dt><a href="/docs/extension-api">Extension API</a></dt>
  <dd>Every <code>aquamarine</code> method, the scopes, extension records and their MCP tools.</dd>
  <dt><a href="/docs/sharing-extensions">Sharing extensions</a></dt>
  <dd>The manifest rules and how to add an extension to the community index.</dd>
</dl>
"#;

/// `api_scope_label`.
fn api_scope_label(scope: &Value) -> String {
    match scope {
        Value::String(s) if s == "full" => "Full token".into(),
        Value::String(s) if s == "none" => "None".into(),
        Value::String(s) if s == "any_read" => "Any read: scope".into(),
        Value::Array(scopes) => scopes
            .iter()
            .map(|s| format!("<code>{}</code>", esc(s.as_str().unwrap_or_default())))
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
        _ => format!("<code>{}</code>", esc(scope)),
    }
}

/// docs/api.html.erb.
fn api(base_url: &str) -> Doc {
    let reference = reference();
    let base = esc(&format!("{base_url}/api/v1"));
    let mut doc = Doc::default();
    doc.raw(r#"<h1>REST API</h1>
<p class="docs-lede">The JSON API that the web app, desktop app and browser extension use. A token can do anything they can.</p>

"#);
    doc.heading("Requests");
    doc.raw(&format!(
        r#"<p>Send JSON to <code>{base}</code> and read JSON back. Every request after sign-in carries a token:</p>
<pre><code>curl {base}/tasks \
  -H "Authorization: Bearer &lt;token&gt;" \
  -H "X-Aquamarine-Account: &lt;workspace id&gt;"</code></pre>
<p>Make a token in the app under Settings → Sign-in and devices → Apps and tokens, or with <code>POST /settings/devices</code>. Native clients get one from the sign-in endpoints below. <code>X-Aquamarine-Account</code> (or an <code>account_id</code> parameter) picks the workspace. You can leave it out when the person has one workspace or the token is scoped, because a scoped token only works in the workspace it was made in.</p>
<p>Clients that keep a local copy poll <code>GET /changes?since=&lt;cursor&gt;</code> to catch up with what changed elsewhere.</p>

"#
    ));
    doc.heading("Scopes");
    let mut rows = String::new();
    for family in list(reference, "scopes") {
        let (name, covers) = (esc(text(family, "family")), esc(text(family, "covers")));
        let _ = write!(
            rows,
            "\n        <tr><td><code>read:{name}</code></td><td>Read {covers}</td></tr>\n        <tr><td><code>write:{name}</code></td><td>Change {covers}</td></tr>"
        );
    }
    for extra in list(reference, "extra_scopes") {
        let _ = write!(
            rows,
            "\n        <tr><td><code>{}</code></td><td>{}</td></tr>",
            esc(text(extra, "scope")),
            esc(text(extra, "covers"))
        );
    }
    doc.raw(&format!(
        r#"<p>A token made without a scope list can do everything its owner can. A token with a list is refused anything outside it. GET requests need the read scope of their family, and other methods need the write scope.</p>
<div class="docs-table">
  <table>
    <thead><tr><th>Scope</th><th>Covers</th></tr></thead>
    <tbody>{rows}
    </tbody>
  </table>
</div>
<p>Each endpoint below lists what a scoped token needs. "Full token" means scoped tokens are refused.</p>

"#
    ));
    doc.heading("Errors");
    doc.raw(r#"<p>Errors answer <code>{ "error": "…" }</code> with these statuses:</p>
<div class="docs-table">
  <table>
    <tbody>
      <tr><td><code>401</code></td><td>No token, or one that has been signed out.</td></tr>
      <tr><td><code>403</code></td><td>The token lacks a scope (the body lists them under <code>scopes</code>), the profile is not set up, or the workspace is not the caller's.</td></tr>
      <tr><td><code>404</code></td><td>No such record in this workspace.</td></tr>
      <tr><td><code>409</code></td><td>The action needs confirmation, such as taking a published page down. The body says what would be affected. Repeat the request with the flag it names.</td></tr>
      <tr><td><code>422</code></td><td>The record did not validate. <code>error</code> holds the messages.</td></tr>
      <tr><td><code>429</code></td><td>Too many sign-in attempts. Try again in a few minutes.</td></tr>
    </tbody>
  </table>
</div>

"#);
    for section in list(reference, "api") {
        doc.heading(text(section, "title"));
        for endpoint in list(section, "endpoints") {
            let verbs: Vec<&str> = list(endpoint, "verbs")
                .iter()
                .filter_map(Value::as_str)
                .collect();
            doc.raw(&format!(
                r#"    <div class="endpoint">
      <p class="endpoint-head">
        <code>{} {}</code>
        <span class="endpoint-scope">{}</span>
      </p>
      <p>{}</p>
    </div>
"#,
                esc(&verbs.join(", ")),
                esc(text(endpoint, "path")),
                api_scope_label(endpoint.get("scope").unwrap_or(&Value::Null)),
                inline_code(text(endpoint, "description")),
            ));
        }
    }
    doc
}

/// docs/mcp.html.erb.
fn mcp(base_url: &str) -> Doc {
    let reference = reference();
    let url = esc(&format!("{base_url}/mcp"));
    let mut doc = Doc::default();
    doc.raw(r#"<h1>MCP server</h1>
<p class="docs-lede">An MCP endpoint for assistants and agents to read and write a workspace's notes, tasks and routines.</p>

"#);
    doc.heading("Connecting");
    let token_config = format!(
        r#"
    <p>Give the token only the scopes the client needs. Add the workspace id in <code>X-Aquamarine-Account</code>. You can leave it out when you have one workspace or the token is scoped.</p>
<pre><code>{{
  "mcpServers": {{
    "aquamarine": {{
      "type": "http",
      "url": "{url}",
      "headers": {{
        "Authorization": "Bearer &lt;token&gt;",
        "X-Aquamarine-Account": "&lt;workspace id&gt;"
      }}
    }}
  }}
}}</code></pre>"#
    );
    doc.raw(&connect_agent(base_url, &token_config));
    doc.raw(&format!(
        r#"
<p><code>POST {url}</code> is a streamable HTTP MCP endpoint without a server-to-client stream: each request carries one JSON-RPC message and is answered in full. It accepts only bearer tokens, never the browser's session cookie.</p>
<p>A client that signs in with OAuth registers itself, sends you to Aquamarine to pick a workspace and allow it, and gets a token for that workspace. The token appears in Settings → Sign-in and devices → Apps and tokens, where you can sign it out. It can read and write notes, tasks, routines, calendar events and extension records, and it can publish notes if you tick that box.</p>
<p>To check a token by hand:</p>
<pre><code>curl {url} \
  -H "Authorization: Bearer &lt;token&gt;" \
  -H "X-Aquamarine-Account: &lt;workspace id&gt;" \
  -H "Content-Type: application/json" \
  -d '{{"jsonrpc":"2.0","id":1,"method":"tools/list"}}'</code></pre>
<p>A call needing a scope the token lacks is refused with HTTP 403 and <code>{{ "error", "scopes" }}</code> before it reaches the server. <code>tools/list</code> and <code>resources/templates/list</code> show only what the token can use. The scopes are the same as the <a href="/docs/api#scopes">REST API's</a>.</p>

"#
    ));
    doc.heading("Tools");
    for tool in list(reference, "mcp_tools") {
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
        doc.raw(&format!(
            r#"  <div class="endpoint">
    <p class="endpoint-head">
      <code>{}</code>
      <span class="endpoint-scope">{}</span>
    </p>
    <p>{}</p>{args}
  </div>
"#,
            esc(text(tool, "name")),
            mcp_scope_label(text(tool, "scope")),
            inline_code(text(tool, "description")),
        ));
    }
    doc.raw("\n");
    doc.heading("Resources");
    doc.raw("<p><code>resources/list</code> lists the 200 most recently changed notes to a token holding <code>read:notes</code>. Each record family is also a resource template:</p>\n");
    for resource in list(reference, "mcp_resources") {
        doc.raw(&format!(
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
        ));
    }
    doc
}

/// `request.host`: the base URL without scheme and port.
fn host(base_url: &str) -> &str {
    let host = base_url.split_once("://").map_or(base_url, |(_, h)| h);
    match host.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    }
}

/// docs/publishing.html.erb.
fn publishing(base_url: &str) -> Doc {
    let mut doc = Doc::default();
    doc.raw(
        r#"<h1>Publishing</h1>
<p class="docs-lede">Share a page as a read-only copy at a public URL. Visitors need no account.</p>

"#,
    );
    doc.heading("Publishing a page");
    doc.raw(r#"<p>Open a page and use the globe button in its header. Publishing takes a snapshot of the page as it is now. Later edits stay private until you republish. The button shows a dot while there are unpublished changes.</p>
<p>Only pages can be published. Folders, sections, archived pages and conflict copies cannot.</p>
<p>The published copy has the page's title, body and table of contents, in the workspace's theme and custom CSS at the time of publishing. You choose whether it also shows:</p>
<ul class="docs-list">
  <li>the author, the member who first published the page</li>
  <li>when the page was last edited and when it was published</li>
  <li>the table of contents</li>
  <li>word, character and backlink counts</li>
  <li>a "Written with Aquamarine" badge</li>
  <li>the page's properties (frontmatter), which are hidden by default</li>
</ul>
<p>Republishing replaces the snapshot and keeps the URL, the toggles, the password and the expiry.</p>

"#);
    doc.heading("What stays private");
    doc.raw(r#"<ul class="docs-list">
  <li>A link to another page works only if that page is published too. Otherwise it shows as plain text, and an alias hides the target's title.</li>
  <li>Links are checked each time the page is viewed. A link starts working when its target is published and turns grey when the target is taken down, without a republish.</li>
  <li>Embedded pages show a link if published, otherwise "Embedded page not shared". Local image embeds show "Image not available". Images from <code>https</code> URLs are kept.</li>
  <li>Tags are plain text. Obsidian <code>%%comments%%</code> and HTML comments are removed when publishing.</li>
  <li>Backlink counts include only published pages.</li>
</ul>
<p>Before publishing, a check lists links and embeds that will not work for visitors. Publishing with any of them needs a confirmation.</p>

"#);
    doc.heading("Password and expiry");
    doc.raw(r#"<p>A password puts a form in front of the page. A correct password unlocks it in that browser for 30 days. Changing the password signs every visitor out. After 10 tries in 5 minutes from one address, the form refuses more for a few minutes.</p>
<p>An expiry date takes the page offline at that time. Visitors then see "This page is no longer shared." Pages with a password or an expiry are not indexed by search engines.</p>

"#);
    doc.heading("Taking a page down");
    doc.raw(r#"<p>Unpublishing, moving a published page to the trash or deleting the workspace takes the public copy down. Each asks for confirmation first and lists the published pages that link to it. Visitors then get a <code>410</code> page. Restoring a page from the trash brings its publication back.</p>

"#);
    doc.heading("Slugs");
    doc.raw(&format!(
        r#"<p>Published pages live at <code>{}/p/&lt;slug&gt;</code>. The default slug is the title plus six random characters, such as <code>weekly-review-k3f9q2</code>.</p>
<ul class="docs-list">
  <li>A custom slug uses <code>a-z</code>, <code>0-9</code> and <code>-</code>, 3 to 80 characters, unique per domain.</li>
  <li>The default domain reserves <code>p</code>, <code>docs</code>, <code>api</code>, <code>mcp</code>, <code>session</code>, <code>profile</code>, <code>accounts</code>, <code>integrations</code>, <code>up</code>, <code>client</code> and <code>assets</code>.</li>
  <li>Changing a slug redirects the old one to the new one with a <code>301</code> while the page stays published.</li>
  <li>A slug that was taken down is held for 30 days before anyone can claim it again.</li>
</ul>

"#,
        esc(base_url)
    ));
    doc.heading("Custom domains");
    doc.raw(&format!(
        r#"<p>Add a domain under Settings → Members and folder → Custom domains. Settings shows two DNS records to create at your DNS provider:</p>
<div class="docs-table">
  <table>
    <thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead>
    <tbody>
      <tr><td><code>CNAME</code></td><td><code>notes.example.com</code></td><td><code>{}</code></td></tr>
      <tr><td><code>TXT</code></td><td><code>_aquamarine.notes.example.com</code></td><td>The token Settings shows</td></tr>
    </tbody>
  </table>
</div>
<p>A domain without a subdomain, such as <code>example.com</code>, cannot hold a <code>CNAME</code>. When the server sets <code>AQUAMARINE_PUBLIC_IPV4</code> or <code>AQUAMARINE_PUBLIC_IPV6</code>, Settings shows <code>A</code> and <code>AAAA</code> records with those addresses in its place. Without them, Settings shows an <code>ALIAS</code> row: use your DNS provider's <code>ALIAS</code>, <code>ANAME</code> or flattened <code>CNAME</code> pointing at the server's host. Only the <code>TXT</code> record is checked, so any of these verifies. The domain is checked when it is added, then every 10 minutes for a day, then hourly for a week. Settings shows "Waiting for DNS", "Verified" or "Failed" with what was found, and "Check now" checks again at once. Only one workspace can verify a domain.</p>
<p>Once verified, pick the domain in a page's Publish panel. The page moves to <code>https://&lt;domain&gt;/&lt;slug&gt;</code> and its old address redirects there with a <code>301</code>. The domain's root lists its published pages that have no password.</p>
<p>Removing a domain asks first and names the pages on it. They move back to <code>/p/&lt;slug&gt;</code> under the same slugs, or a suffixed slug when one is taken. Links shared with the domain address stop working.</p>

"#,
        esc(host(base_url))
    ));
    doc.heading("TLS for custom domains");
    doc.raw(r#"<p>Self-hosted servers need a reverse proxy that gets certificates for custom domains on demand. The server answers <code>GET /domains/tls_allowed?domain=&lt;host&gt;</code> with <code>200</code> for verified domains and an error for anything else, which is the check Caddy's on-demand TLS expects:</p>
<pre><code>{
  on_demand_tls {
    ask http://localhost:3000/domains/tls_allowed
  }
}

https:// {
  tls {
    on_demand
  }
  reverse_proxy localhost:3000
}</code></pre>

"#);
    doc.heading("API");
    doc.raw(r#"<p>Publishing needs the <code>publish:notes</code> scope. See <a href="/docs/api#publishing">publication endpoints</a> in the REST API and the <code>notes_publish</code>, <code>notes_unpublish</code> and <code>notes_publication_get</code> <a href="/docs/mcp#tools">MCP tools</a>.</p>
"#);
    doc
}

/// docs/self-hosting.html.erb.
fn self_hosting() -> Doc {
    let mut doc = Doc::default();
    doc.raw(r#"<h1>Self-hosting</h1>
<p class="docs-lede">Run Aquamarine on your own server with Docker Compose: the server image and a Postgres database.</p>

"#);
    doc.heading("Requirements");
    doc.raw(
        r##"<ul class="docs-list">
  <li>Docker Engine 24 or later with Compose v2 (<code>docker compose version</code> prints v2).</li>
  <li>1 GB of RAM.</li>
  <li>A domain, and a reverse proxy on the same machine that serves it over HTTPS. Passkeys and GitHub sign-in need HTTPS.</li>
  <li>A way to sign in: a GitHub OAuth app, or an SMTP server for emailed codes. See <a href="#sign-in">Sign-in</a>.</li>
</ul>

"##,
    );
    doc.heading("Sign-in");
    doc.raw(r#"<p>Set up at least one way to create an account before step 2:</p>
<ul class="docs-list">
  <li><strong>GitHub</strong>: create an OAuth app at github.com/settings/developers with callback URL <code>https://&lt;host&gt;/session/github</code> and Device Flow on. Pass its client ID and secret to <code>init</code> with <code>--github-client-id</code> and <code>--github-client-secret</code>.</li>
  <li><strong>Emailed codes</strong>: pass your SMTP server to <code>init</code> with <code>--smtp-address</code>, and <code>--smtp-port</code> (default 587, STARTTLS), <code>--smtp-user</code> and <code>--smtp-password</code> if it needs them.</li>
</ul>
<p>Passkeys can be added after the first sign-in.</p>

"#);
    doc.heading("Install");
    doc.raw(r#"<p>Make a new, empty directory, such as <code>~/aquamarine</code>, and run every step in it. Replace <code>notes.example.com</code> with your domain.</p>
<h3>1. Download the compose file</h3>
<pre><code>curl -fsSLO https://raw.githubusercontent.com/phthallo/aquamarine/main/docker/compose.yml</code></pre>
<p>Check: <code>grep -c image: compose.yml</code> prints <code>2</code>.</p>
<h3>2. Write the settings file</h3>
<pre><code>docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/out" ghcr.io/phthallo/aquamarine:latest aquamarine-server init --host https://notes.example.com --github-client-id &lt;id&gt; --github-client-secret &lt;secret&gt;</code></pre>
<p>This writes <code>aquamarine.env</code> with new encryption keys, a database password and your sign-in settings. Run it once. If the file already exists, <code>init</code> exits with status 1 and leaves it unchanged.</p>
<p>Check: <code>grep AQUAMARINE_HOST aquamarine.env</code> prints <code>AQUAMARINE_HOST=notes.example.com</code>.</p>
<h3>3. Start the server</h3>
<pre><code>docker compose up -d</code></pre>
<p>The server applies its database migrations on start and runs background jobs in the same process.</p>
<p>Check: <code>docker compose ps</code> shows both services, with <code>aquamarine</code> as <code>healthy</code> within a minute, and <code>curl -fsS http://localhost:8080/up</code> succeeds.</p>
<h3>4. Point your reverse proxy at it</h3>
<p>The compose file publishes plain HTTP on <code>127.0.0.1:8080</code> only. With Caddy, the whole Caddyfile is:</p>
<pre><code>notes.example.com {
  reverse_proxy 127.0.0.1:8080
}</code></pre>
<p>Check: <code>curl -fsS https://notes.example.com/version</code> prints the version.</p>
<h3>5. Sign in</h3>
<p>Open <code>https://notes.example.com</code> and sign in with the method from step 2.</p>

"#);
    doc.heading("Keep the settings file");
    doc.raw(r#"<ul class="docs-list">
  <li>Back up <code>aquamarine.env</code>. It holds the encryption keys, and without them the stored API keys and connected accounts can't be read.</li>
  <li>Never run <code>init</code> again for the same server, and never replace the keys in the file.</li>
  <li>Never delete the <code>db</code> volume (<code>docker compose down -v</code> does). It holds every note.</li>
</ul>

"#);
    doc.heading("Integrations");
    doc.raw(r#"<p>Slack, Google Calendar and Todoist each need an OAuth app with redirect URI <code>https://&lt;host&gt;/integrations/&lt;provider&gt;/callback</code>. Add its client ID and secret to <code>aquamarine.env</code> with the names in <code>.env.example</code>, then run <code>docker compose up -d</code>. A provider without credentials shows as not set up.</p>

"#);
    doc.heading("Updating");
    doc.raw(r#"<pre><code>docker compose pull &amp;&amp; docker compose up -d</code></pre>
<p>Migrations run on start. Check: <code>curl -fsS https://notes.example.com/version</code> prints the new version.</p>

"#);
    doc.heading("Without compose");
    doc.raw(r#"<p>To use a Postgres 16 or 17 server you already run, write the settings file as in step 2, then change the <code>AQUAMARINE_DATABASE_*</code> lines in it to your server's host, port, user, password and database name. Create the database and its user first. Then run:</p>
<pre><code>docker run -d --name aquamarine --restart unless-stopped --env-file aquamarine.env -p 127.0.0.1:8080:80 -v aquamarine-files:/app/storage ghcr.io/phthallo/aquamarine:latest</code></pre>
<p><code>docker run --env-file</code> keeps quotes as part of a value, so remove any single quotes <code>init</code> put around a password.</p>

"#);
    doc.heading("Without Docker");
    doc.raw(r#"<p>Each release has a Linux server binary and a build of the web app. Download both into the same directory:</p>
<pre><code>curl -fsSLo aquamarine-server https://github.com/phthallo/aquamarine/releases/latest/download/aquamarine-server-linux-x86_64 &amp;&amp; chmod +x aquamarine-server
curl -fsSL https://github.com/phthallo/aquamarine/releases/latest/download/aquamarine-web.tar.gz | tar -xz</code></pre>
<p>Check: <code>ls aquamarine-web/index.html</code> finds the file.</p>
<p>Write the settings with <code>./aquamarine-server init --host https://notes.example.com --out .</code> and edit the database lines as above. Then start the server with those settings:</p>
<pre><code>set -a &amp;&amp; . ./aquamarine.env &amp;&amp; set +a &amp;&amp; AQUAMARINE_ENV=production AQUAMARINE_BIND=127.0.0.1:8080 AQUAMARINE_WEB_DIST="$PWD/aquamarine-web" ./aquamarine-server</code></pre>
<p>Check: <code>curl -fsS http://localhost:8080/up</code> succeeds. Download both files from the same release, and update them together. <code>SHA256SUMS</code> in the release lists their checksums.</p>
"#);
    doc
}

/// The Markdown pages, rendered once.
fn markdown_docs() -> &'static [(&'static str, Doc)] {
    static DOCS: OnceLock<Vec<(&'static str, Doc)>> = OnceLock::new();
    DOCS.get_or_init(|| {
        MARKDOWN
            .iter()
            .map(|(page, path, source)| (*page, markdown_doc(path, source)))
            .collect()
    })
}

/// `markdown_doc`: Commonmarker's defaults with raw HTML dropped and soft
/// line breaks kept; `h2` and `h3` get GitHub's anchors, lists the docs
/// class, tables a scrolling wrapper, and links to the other rendered
/// files point at their docs page.
fn markdown_doc(path: &str, source: &str) -> Doc {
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
    let outline = MarkdownFormatter::format_document(root, &options, &mut body, Vec::new())
        .expect("writing to a String");
    Doc { body, outline }
}

create_formatter!(MarkdownFormatter<Vec<(String, String)>>, {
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
                context.user.push((id, text));
            }
        } else {
            write!(context, "</h{}>", heading.level)?;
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
    use super::mcp;

    #[test]
    fn mcp_connecting_shows_the_requests_own_server() {
        let body = mcp("http://notes.example.com:8080").body;
        let connecting = &body[body.find(r#"<h2 id="connecting">"#).unwrap()..];
        assert!(connecting.contains(
            "<code>claude mcp add --transport http aquamarine http://notes.example.com:8080/mcp</code>"
        ));
    }
}
