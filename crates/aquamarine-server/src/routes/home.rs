//! The public home page and the site layout it shares with the docs
//! (`HomeController`, `SiteController`, layouts/site.html.erb), and
//! `StartsController`, which opens a workspace in the web app.
//!
//! The site pages recognise a signed-in browser but never ask for a sign-in,
//! and do not touch the Rails session, so they set no cookie.
use std::collections::HashMap;
use std::fmt::Write as _;

use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, header};
use axum::response::Response;
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::json;

use super::sessions;
use super::site_assets::versioned;
use crate::browser::{self, Browser, esc, html, logo, redirect};
use crate::embed::embedded_str;
use crate::version::{self, REPO, VERSION};
use crate::{ApiError, AppState, auth, launch_signups, public_form};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(show))
        .route("/{account_id}", get(start))
        .route("/{account_id}/start", get(start))
        .method_not_allowed_fallback(super::not_found)
}

/// The label of the button or link that opens the web app, signed in or not.
pub(super) const WEB_LABEL: &str = "Open in browser";

/// What one page puts into the site layout.
pub(super) struct SitePage<'a> {
    pub title: Option<&'a str>,
    pub description: Option<&'a str>,
    /// Extra tags at the end of `<head>`.
    pub head: &'a str,
    /// The header link marked as the current page.
    pub section: Section,
    pub body: &'a str,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Section {
    Home,
    Docs,
    Download,
    Changelog,
}

/// What a notice on a server page reports.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum NoticeKind {
    Done,
    Failed,
}

impl NoticeKind {
    /// A flash's kind as Rails names it: `alert` failed, anything else done.
    pub fn of_flash(kind: &str) -> Self {
        if kind == "alert" {
            Self::Failed
        } else {
            Self::Done
        }
    }
}

/// The one notice of every server page (sign-in, accounts, booking, forms,
/// published pages): a line with a dot before it, read out as it shows.
/// `html` is already escaped. It sits in one span: the line is a flex row,
/// which would space out each of its elements and the text between them.
pub fn notice(kind: NoticeKind, html: &str) -> String {
    let (class, role) = match kind {
        NoticeKind::Done => ("done", "status"),
        NoticeKind::Failed => ("failed", "alert"),
    };
    format!(r#"<p class="notice {class}" role="{role}"><span>{html}</span></p>"#)
}

/// The hero text's font, which the browser would otherwise find only after
/// app.css. Unversioned, because app.css asks for it at this path.
pub(super) const FONT_PRELOAD: &str = r#"<link rel="preload" href="/assets/geist-latin.woff2" as="font" type="font/woff2" crossorigin>"#;

/// The hand-drawn notes' font, for a page that shows a note at every width.
pub(super) const NOTE_FONT_PRELOAD: &str = r#"<link rel="preload" href="/assets/my-handwriting.woff2" as="font" type="font/woff2" crossorigin>"#;

/// A fresh script nonce (`SecureRandom.base64(16)`).
pub(super) fn nonce() -> String {
    STANDARD.encode(browser::random(16))
}

/// The script tags of the client build's site.html (`site_script_tags`),
/// pointed at `/client/`. They run the theme picker. Read on each request,
/// as the web app reads its build; empty when there is no build.
fn site_script_tags() -> String {
    let Ok(page) = std::fs::read_to_string(super::web_app::dist().join("site.html")) else {
        return String::new();
    };
    script_tags(&page)
}

/// The `<script>` and modulepreload `<link>` tags of a Vite page, with its
/// `./` paths moved under `/client/`.
fn script_tags(page: &str) -> String {
    let mut tags = Vec::new();
    let mut rest = page;
    while let Some(start) = rest.find('<') {
        rest = &rest[start..];
        let tag = if rest.starts_with("<script") {
            rest.find("</script>")
                .map(|end| &rest[..end + "</script>".len()])
        } else if rest.starts_with("<link") {
            rest.find('>')
                .map(|end| &rest[..=end])
                .filter(|t| t.contains(r#"rel="modulepreload""#))
        } else {
            None
        };
        match tag {
            Some(tag) => {
                tags.push(
                    tag.replace(r#"src="./"#, r#"src="/client/"#)
                        .replace(r#"href="./"#, r#"href="/client/"#),
                );
                rest = &rest[tag.len()..];
            }
            None => rest = &rest[1..],
        }
    }
    tags.join("\n    ")
}

/// layouts/site.html.erb around `page`, answered with `SiteController`'s
/// content security policy.
pub(super) fn site_response(b: &mut Browser, nonce: &str, page: &SitePage<'_>) -> Response {
    let title = page.title.map_or_else(
        || "Aquamarine".to_string(),
        |t| format!("{} · Aquamarine", esc(t)),
    );
    let description = page
        .description
        .map(|d| format!(r#"<meta name="description" content="{}">"#, esc(d)))
        .unwrap_or_default();
    let mark = |section| {
        if page.section == section {
            r#" aria-current="page""#
        } else {
            ""
        }
    };
    let (docs_current, download_current) = (mark(Section::Docs), mark(Section::Download));
    // The home and download pages have their own filled button, so the
    // header's stays outlined there.
    let download_class = if matches!(page.section, Section::Docs | Section::Changelog) {
        "btn-primary"
    } else {
        "btn"
    };
    let action = if b.signed_in.is_some() {
        r#"<a class="btn small" href="/accounts">Open app</a>"#
    } else {
        r#"<a class="btn small" href="/session/new">Sign in</a>"#
    };
    let body = format!(
        r#"<!DOCTYPE html>
<html lang="en" data-theme="system" data-accent="orange" data-font="sans" data-density="comfortable">
  <head>
    <title>{title}</title>
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="color-scheme" content="light dark">
    {description}
    {preview}<meta name="csp-nonce" content="{nonce}" />
    <link rel="icon" href="{icon}" type="image/svg+xml">
    <script nonce="{nonce}">
//<![CDATA[
document.documentElement.classList.add("js");
try {{
  var s = JSON.parse(localStorage.getItem("aquamarine.site-theme") || "null");
  if (s && s.theme) {{
    document.documentElement.dataset.theme = s.theme;
    document.documentElement.dataset.siteTheme = s.id || "";
    var t = document.createElement("style");
    t.id = "theme-tokens";
    t.textContent = s.css || "";
    document.head.append(t);
  }}
}} catch (e) {{}}

//]]>
</script>
    <link rel="stylesheet" href="{app_css}" />
    {scripts}
    <script src="{public_js}" defer="defer" nonce="{nonce}"></script>
    {head}{live_reload}
  </head>
  <body class="site">
    <header class="site-header">
      <div class="site-bar">
        <a class="site-wordmark" href="/">{logo}Aquamarine</a>
        <nav class="site-nav" id="site-menu" aria-label="Site">
          <a{docs_current} href="/docs">Docs</a>
          <a class="site-nav-download"{download_current} href="/download">Download</a>
          <a href="{REPO}">GitHub</a>
          <div class="theme-picker site-menu-theme" data-theme-picker></div>
        </nav>
        <div class="site-actions">
          {action}
          <a class="{download_class} small site-download"{download_current} href="/download">Download</a>
          <button type="button" class="site-menu-btn" aria-label="Menu" aria-expanded="false" aria-controls="site-menu">{MENU_ICON}</button>
        </div>
      </div>
    </header>
    {body}
    {footer}
  </body>
</html>
"#,
        logo = logo(20),
        preview = super::published::image_tags(
            &format!("{}{}", crate::site::origin(), super::site_assets::PREVIEW),
            crate::link_preview::SITE_ALT,
        ),
        icon = versioned("/icon.svg"),
        app_css = versioned("/assets/app.css"),
        public_js = versioned("/assets/public.js"),
        footer = footer(VERSION, version::full_commit(), version::release_tag()),
        scripts = site_script_tags(),
        head = page.head,
        live_reload = super::live_reload::script_tag(nonce),
        body = page.body,
    );
    let csp = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; \
         base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    );
    let mut response = html(body);
    if let Ok(value) = HeaderValue::from_str(&csp) {
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, value);
    }
    b.finish(Ok(response))
}

/// The site footer, shared by the home, docs and download pages. The
/// version chip links to the release the build was tagged from, else to its
/// commit; a local `dev` build has nothing to link to.
fn footer(version: &str, sha: Option<&str>, release_tag: Option<&str>) -> String {
    let commit = sha.map_or("dev", |sha| sha.get(..7).unwrap_or(sha));
    let label = format!("v{} · {}", esc(version), esc(commit));
    let chip = match (release_tag, sha) {
        (Some(tag), _) => format!(
            r#"<a class="site-foot-version" href="{REPO}/releases/tag/{}">{label}</a>"#,
            esc(tag)
        ),
        (None, Some(sha)) => format!(
            r#"<a class="site-foot-version" href="{REPO}/commit/{}">{label}</a>"#,
            esc(sha)
        ),
        (None, None) => format!(r#"<span class="site-foot-version">{label}</span>"#),
    };
    let bug = format!(
        "{REPO}/issues/new?template=bug.yml&amp;version=v{}%20({})",
        esc(version),
        esc(commit)
    );
    format!(
        r#"<footer class="site-foot">
      <div class="site-foot-inner">
        <div class="site-foot-cols">
          <div class="site-foot-about">
            <a class="site-wordmark" href="/">{logo}Aquamarine</a>
            <p>A second brain in plain Markdown files you own. GPL-3.0-or-later.</p>
          </div>
          <nav aria-labelledby="site-foot-get">
            <h2 id="site-foot-get">Get it</h2>
            <a href="/download">Download</a>
            <a href="/docs/self-hosting">Self-host</a>
            <a href="/docs/mcp#connecting">Connect an agent</a>
          </nav>
          <nav aria-labelledby="site-foot-docs">
            <h2 id="site-foot-docs">Docs</h2>
            <a href="/docs/using">Using Aquamarine</a>
            <a href="/docs">Overview</a>
            <a href="/docs/api">REST API</a>
            <a href="/docs/mcp">MCP server</a>
            <a href="/docs/extensions">Extensions</a>
            <a href="/docs/gmail">Gmail</a>
          </nav>
          <nav aria-labelledby="site-foot-project">
            <h2 id="site-foot-project">Project</h2>
            <a href="{REPO}">Source on GitHub</a>
            <a href="{bug}">Report a bug</a>
            <a href="/changelog">Changelog</a>
          </nav>
        </div>
        <div class="site-foot-bottom">
          {chip}
          <p>Product names and logos are trademarks of their owners.</p>
          <div class="theme-picker site-foot-theme" data-theme-picker></div>
        </div>
      </div>
    </footer>"#,
        logo = logo(18),
    )
}

/// Three lines while the phone menu is closed, a cross while it is open.
const MENU_ICON: &str = r#"<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path class="site-menu-open" d="M3 6h14M3 10h14M3 14h14"/><path class="site-menu-close" d="M5 5l10 10M15 5 5 15"/></svg>"#;

const ARROW: &str = r#"<svg class="home-arrow" viewBox="0 0 12 12" aria-hidden="true"><path d="M1 6h8M4.5 2.5 8 6l-3.5 3.5"/></svg>"#;

/// `encodeURIComponent`.
fn uri_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

/// The tabs that connect each MCP client to `{base_url}/mcp`, with `other`
/// added to the Other tab. The URL comes from the request, so a self-hosted
/// server shows its own.
pub(super) fn connect_agent(base_url: &str, other: &str) -> String {
    let url = format!("{base_url}/mcp");
    // https://docs.grok.com/build/agents-window/mcp/install-links (where
    // cursor.com/docs/context/mcp/install-links redirects): `config` is the
    // base64 of the server's own object, without its name around it.
    let cursor = format!(
        "cursor://anysphere.cursor-deeplink/mcp/install?name=aquamarine&config={}",
        uri_component(&STANDARD.encode(json!({ "url": url }).to_string()))
    );
    // https://code.visualstudio.com/api/extension-guides/ai/mcp and, for the
    // http server's fields, https://code.visualstudio.com/docs/agents/reference/mcp-configuration
    let vscode = format!(
        "vscode:mcp/install?{}",
        uri_component(&json!({ "name": "aquamarine", "type": "http", "url": url }).to_string())
    );
    // Claude: https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp
    // Claude Code: https://code.claude.com/docs/en/mcp
    // The host can't hold placeholders: `site::request_origin` rejects braces.
    embedded_str!("src/routes/home/connect_agent.html")
        .replace("{other}", other)
        .replace("{cursor}", &esc(&cursor))
        .replace("{vscode}", &esc(&vscode))
        .replace("{url}", &esc(&url))
}

/// The self-hosting commands, and a prompt that sends an agent to this
/// server's own Markdown copy of the self-hosting docs.
pub(super) fn self_host(base_url: &str) -> String {
    let prompt = format!(
        "Set up Aquamarine on this server by following {base_url}/docs/self-hosting.md. \
         Ask me for the domain and the sign-in details before you start."
    );
    embedded_str!("src/routes/home/self_host.html").replace("{prompt}", &esc(&prompt))
}

/// Where a launch list post without scripts came back to:
/// `/?launch=thanks|invalid&at=hero|close`.
#[derive(Deserialize)]
struct Back {
    launch: Option<String>,
    at: Option<String>,
}

/// `GET /`: home/show.html.erb.
async fn show(mut b: Browser, State(state): State<AppState>, Query(back): Query<Back>) -> Response {
    let nonce = nonce();
    let head = format!(
        r#"{FONT_PRELOAD}
{NOTE_FONT_PRELOAD}
<script src="{home}" defer="defer" nonce="{nonce}"></script>"#,
        home = versioned("/assets/home.js"),
    );
    let release = super::download::latest_version().await;
    // The homepage still renders without the form when the setting can't be read.
    let enabled = match state.pool.acquire().await {
        Ok(mut conn) => launch_signups::enabled(&mut conn).await,
        Err(e) => Err(e),
    }
    .unwrap_or_else(|e| {
        tracing::warn!("launch list setting read failed: {e}");
        false
    });
    let launch = enabled.then(|| Launch {
        at: back.at.clone().unwrap_or_default(),
        invalid: back.launch.as_deref() == Some("invalid"),
        thanks: back.launch.as_deref() == Some("thanks"),
    });
    let body = page(b.signed_in.is_some(), release.as_deref(), launch.as_ref());
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: None,
            description: Some(
                "A free, open source second brain in plain Markdown files you own, with the AI model you choose.",
            ),
            head: &head,
            section: Section::Home,
            body: &body,
        },
    )
}

fn web_path(signed_in: bool) -> &'static str {
    if signed_in {
        "/accounts"
    } else {
        "/session/new"
    }
}

/// The launch list's forms, shown while an operator has them on: the
/// form a post without scripts came back to (`at`), and how it went.
pub(super) struct Launch {
    pub at: String,
    pub invalid: bool,
    pub thanks: bool,
}

const LAUNCH_THANKS: &str = "Thanks. We'll email you when it launches.";
const LAUNCH_INVALID: &str = "Enter an email address.";
/// After a 429, a server error or no connection.
const LAUNCH_BUSY: &str = "That didn't go through. Try again in a few minutes.";

/// One "Notify me" form. home.js posts it with `fetch`; without scripts it
/// posts as usual and the server redirects back to it. The thanks line
/// replaces the form inside a live region that is on the page from the
/// start, so screen readers announce it.
fn notify(place: &str, launch: &Launch) -> String {
    let here = launch.at == place;
    let (thanks, invalid) = (here && launch.thanks, here && launch.invalid);
    let id = format!("notify-{place}");
    format!(
        r#"<div class="notify" id="launch-{place}">
          <form class="notify-form" action="/launch_signups" method="post"{form_hidden}>
            <input type="hidden" name="at" value="{place}">{honeypot}
            <label for="{id}">Email</label>
            <div class="notify-row">
              <input type="email" id="{id}" name="email_address" required="required" autocomplete="email" maxlength="254" aria-describedby="{id}-error"{aria_invalid}>
              <button type="submit" class="btn-primary big">Notify me</button>
            </div>
            <p class="notify-error" id="{id}-error" data-invalid="{LAUNCH_INVALID}" data-busy="{LAUNCH_BUSY}"{error_hidden}>{LAUNCH_INVALID}</p>
          </form>
          <p class="notify-done" role="status" data-thanks="{LAUNCH_THANKS}">{done}</p>
        </div>"#,
        form_hidden = if thanks { " hidden" } else { "" },
        honeypot = public_form::HONEYPOT_FIELD,
        aria_invalid = if invalid {
            r#" aria-invalid="true""#
        } else {
            ""
        },
        error_hidden = if invalid { "" } else { " hidden" },
        done = if thanks { LAUNCH_THANKS } else { "" },
    )
}

const DEMO_LABEL: &str = "Try the demo";

/// The demo, the web app and self-hosting as links, under a "Notify me"
/// form. A signed-in visitor has a workspace, so gets no demo link.
fn links(signed_in: bool) -> String {
    let demo = if signed_in {
        String::new()
    } else {
        format!(r#"<a href="/demo">{DEMO_LABEL}</a>"#)
    };
    format!(
        r#"<p class="home-cta-links">{demo}<a href="{web}">{WEB_LABEL}{ARROW}</a><a href="/docs/self-hosting">Host your own</a></p>"#,
        web = web_path(signed_in),
    )
}

/// The button row while the launch list is off. Signed out, the demo is
/// the filled button, the web app an outlined one and self-hosting a link.
/// Signed in, the web app is the filled button and self-hosting is outlined
/// in the hero (`host_outlined`) or a link in the closing band.
fn buttons(signed_in: bool, host_outlined: bool) -> String {
    if !signed_in {
        return format!(
            r#"<p class="home-cta-row"><a class="btn-primary big" href="/demo">{DEMO_LABEL}{ARROW}</a><a class="btn big" href="{web}">{WEB_LABEL}</a><a href="/docs/self-hosting">Host your own</a></p>"#,
            web = web_path(false),
        );
    }
    let host = if host_outlined {
        r#" class="btn big""#
    } else {
        ""
    };
    format!(
        r#"<p class="home-cta-row"><a class="btn-primary big" href="{web}">{WEB_LABEL}{ARROW}</a><a{host} href="/docs/self-hosting">Host your own</a></p>"#,
        web = web_path(true),
    )
}

/// The hero's buttons and the line under them: see [`buttons`], or with the
/// launch list on, "Notify me" as the filled button and the rest as links.
/// The line names the latest release, if any, and links /download; signed
/// out it starts with "No account needed." for the demo.
fn cta(release: Option<&str>, signed_in: bool, launch: Option<&Launch>) -> String {
    let release = match release {
        Some(tag) => format!(
            r#"<a href="/download">Desktop app for Linux</a> · Version {}"#,
            esc(tag.trim_start_matches('v'))
        ),
        None => "No desktop release yet".to_string(),
    };
    let meta = if signed_in {
        release
    } else {
        format!("No account needed. {release}")
    };
    let actions = match launch {
        Some(launch) => format!("{}\n        {}", notify("hero", launch), links(signed_in)),
        None => buttons(signed_in, true),
    };
    format!(
        r#"<div class="home-cta">
        {actions}
        <p class="home-cta-meta">{meta}</p>
      </div>"#
    )
}

/// The closing band's buttons, as in the hero but with self-hosting always
/// a link; or with the launch list on, "Notify me" and the rest as links.
fn close_cta(signed_in: bool, launch: Option<&Launch>) -> String {
    match launch {
        Some(launch) => format!(
            r#"<div class="home-cta">{}{}</div>"#,
            notify("close", launch),
            links(signed_in)
        ),
        None => buttons(signed_in, false),
    }
}

/// Points of light at the top of a dusk band: left and top in percent, and
/// opacity.
const STARS: [(u8, u8, f32); 12] = [
    (6, 6, 0.85),
    (14, 15, 0.6),
    (22, 4, 0.9),
    (31, 12, 0.5),
    (39, 3, 0.75),
    (58, 5, 0.6),
    (67, 14, 0.8),
    (74, 3, 0.55),
    (83, 10, 0.85),
    (91, 6, 0.6),
    (96, 18, 0.5),
    (3, 21, 0.4),
];

fn stars() -> String {
    let dots: String = STARS
        .iter()
        .map(|(left, top, opacity)| {
            format!(r#"<i style="left:{left}%;top:{top}%;opacity:{opacity}"></i>"#)
        })
        .collect();
    format!(r#"<div class="home-stars" aria-hidden="true">{dots}</div>"#)
}

/// The home page's `<main>`. `release` is the latest release's tag.
fn page(signed_in: bool, release: Option<&str>, launch: Option<&Launch>) -> String {
    let mut body = embedded_str!("src/routes/home/page.html")
        .trim_end()
        .to_string();
    // Fragments go in last, so the plain placeholders never match their text.
    for (placeholder, value) in [
        ("{stars}", stars()),
        ("{cta}", cta(release, signed_in, launch)),
        ("{close_cta}", close_cta(signed_in, launch)),
        (
            "{app_hero}",
            embedded_str!("src/routes/home/app_hero.html").replace("<!--logo-->", &logo(16)),
        ),
    ] {
        body = body.replace(placeholder, &value);
    }
    body
}

/// `GET /:account_id` and `GET /:account_id/start`: the workspace's web
/// app, for a member with a profile. With `?install=<id>` it opens on that
/// extension in Settings → Extensions, which offers to install it.
async fn start(
    mut b: Browser,
    State(state): State<AppState>,
    Path(account_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    // `?install=<extension id>`, from the extension gallery. An id the app
    // would refuse is dropped, so only an id reaches the redirect.
    let route = query
        .get("install")
        .filter(|id| super::extensions::routable(id))
        .map_or_else(String::new, |id| {
            format!("/settings/extensions/{id}?install={id}")
        });
    let r: Result<Response, ApiError> = async {
        let Some(identity) = b.signed_in.as_ref().map(|s| s.identity_id) else {
            return Ok(b.request_authentication());
        };
        let (_, user) = auth::identity_user(&state.pool, identity).await?;
        let Some(user) = user else {
            return Ok(redirect("/profile/new"));
        };
        let mut conn = state.pool.acquire().await?;
        let accounts = sessions::accounts_of(&mut conn, &user.id.to_string()).await?;
        // A bare /app names no workspace: the one this browser opened last,
        // or the only one, else the list.
        if account_id == "app" {
            let last = b.get(super::web_app::LAST_WORKSPACE);
            let open = accounts
                .iter()
                .find(|a| Some(a.id.as_str()) == last)
                .or(accounts.first().filter(|_| accounts.len() == 1));
            return Ok(redirect(&open.map_or_else(
                || "/accounts".to_string(),
                |a| format!("/{}/app{route}", a.id),
            )));
        }
        // `find` casts the id to a uuid first, so case and braces do not
        // matter.
        let wanted = uuid::Uuid::parse_str(&account_id)
            .ok()
            .map(|id| id.to_string());
        match accounts.iter().find(|a| Some(&a.id) == wanted.as_ref()) {
            Some(account) => Ok(redirect(&format!("/{}/app{route}", account.id))),
            None => {
                b.flash("alert", "That workspace is not available. Pick one below.");
                Ok(redirect("/accounts"))
            }
        }
    }
    .await;
    b.finish(r)
}

#[cfg(test)]
mod tests {
    use super::{Launch, connect_agent, footer, page, script_tags};

    /// The decoded value of the link in `html` that starts with `prefix`.
    fn link(html: &str, prefix: &str) -> String {
        let start = html.find(&format!(r#"href="{prefix}"#)).expect("link") + 6;
        let end = start + html[start..].find('"').expect("closing quote");
        html[start..end].replace("&amp;", "&")
    }

    #[test]
    fn agents_connect_to_the_requests_own_server() {
        let body = connect_agent("http://notes.example.com:8080", "");
        let url = "http://notes.example.com:8080/mcp";
        assert!(body.contains(&format!("<pre><code>{url}</code></pre>")));
        assert!(body.contains(&format!(
            "<code>claude mcp add --transport http aquamarine {url}</code>"
        )));

        let cursor = url::Url::parse(&link(&body, "cursor:")).unwrap();
        assert_eq!(cursor.host_str(), Some("anysphere.cursor-deeplink"));
        let query: std::collections::HashMap<_, _> = cursor.query_pairs().collect();
        assert_eq!(query["name"], "aquamarine");
        let config = base64::Engine::decode(
            &base64::engine::general_purpose::STANDARD,
            query["config"].as_bytes(),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&config).unwrap(),
            serde_json::json!({ "url": url })
        );

        let vscode = link(&body, "vscode:mcp/install?");
        let query = vscode.strip_prefix("vscode:mcp/install?").unwrap();
        let (json, _) = url::form_urlencoded::parse(query.as_bytes())
            .next()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&json).unwrap(),
            serde_json::json!({ "name": "aquamarine", "type": "http", "url": url })
        );

        let hostile = connect_agent(r#"http://a"><b>"#, "");
        assert!(!hostile.contains(r#"a"><b>"#));
        assert!(hostile.contains("<pre><code>http://a&quot;&gt;&lt;b&gt;/mcp</code></pre>"));
    }

    #[test]
    fn home_claims_a_desktop_app_only_when_there_is_a_release() {
        let none = page(false, None, None);
        assert!(none.contains("No account needed. No desktop release yet"));
        assert!(!none.contains(r#"href="/download""#));
        // Signed out, the demo is the one filled button in each band.
        assert_eq!(none.matches(r#"class="btn-primary big""#).count(), 2);
        assert_eq!(
            none.matches(r#"class="btn-primary big" href="/demo">Try the demo"#)
                .count(),
            2
        );
        assert_eq!(
            none.matches(r#"class="btn big" href="/session/new">Open in browser"#)
                .count(),
            2
        );
        let signed_in = page(true, None, None);
        assert_eq!(
            signed_in
                .matches(r#"class="btn-primary big" href="/accounts">Open in browser"#)
                .count(),
            2
        );
        assert!(!signed_in.contains("No account needed"));

        let released = page(false, Some("v0.2.0"), None);
        assert!(
            released.contains(r#"<a href="/download">Desktop app for Linux</a> · Version 0.2.0"#)
        );
        assert!(!released.contains("No desktop release yet"));
        assert!(!page(false, Some(r#"v1"><b>"#), None).contains(r#"1"><b>"#));
    }

    #[test]
    fn the_launch_list_takes_the_filled_buttons_and_answers_the_form_it_came_from() {
        let off = page(false, None, None);
        assert!(!off.contains("/launch_signups"));

        let launch = |at: &str, invalid: bool, thanks: bool| Launch {
            at: at.to_string(),
            invalid,
            thanks,
        };
        let on = page(false, None, Some(&launch("", false, false)));
        assert_eq!(on.matches(r#"action="/launch_signups""#).count(), 2);
        assert_eq!(on.matches(r#"class="btn-primary big""#).count(), 2);
        assert_eq!(
            on.matches(r#"class="btn-primary big">Notify me"#).count(),
            2
        );
        assert_eq!(
            on.matches(r#"<a href="/demo">Try the demo</a><a href="/session/new">Open in browser"#)
                .count(),
            2
        );
        assert!(on.contains("No account needed. No desktop release yet"));
        let on_signed_in = page(true, None, Some(&launch("", false, false)));
        assert!(!on_signed_in.contains("/demo"));

        // The opening tag that contains `marker`.
        let tag = |html: &str, marker: &str| -> String {
            let at = html.find(marker).unwrap();
            let start = html[..=at].rfind('<').unwrap();
            html[start..at + html[at..].find('>').unwrap()].to_string()
        };

        // A post without scripts comes back to its own form only.
        let invalid = page(false, None, Some(&launch("close", true, false)));
        assert!(tag(&invalid, r#"id="notify-close""#).contains(r#"aria-invalid="true""#));
        assert!(!tag(&invalid, r#"id="notify-close-error""#).contains(" hidden"));
        assert!(!tag(&invalid, r#"id="notify-hero""#).contains("aria-invalid"));
        assert!(tag(&invalid, r#"id="notify-hero-error""#).contains(" hidden"));

        let thanks = page(false, None, Some(&launch("hero", false, true)));
        let hero_form =
            |html: &str| tag(&html[html.find(r#"id="launch-hero""#).unwrap()..], "<form");
        assert!(hero_form(&thanks).ends_with(" hidden"));
        assert!(thanks.contains(r#"role="status" data-thanks="Thanks. We'll email you when it launches.">Thanks. We'll email you when it launches.</p>"#));
        assert!(!hero_form(&on).ends_with(" hidden"));
        assert_eq!(thanks.matches(r#"method="post" hidden"#).count(), 1);
    }

    #[test]
    fn footer_links_the_version_to_its_release_or_commit() {
        let sha = "006def3a1b2c3d4e5f60718293a4b5c6d7e8f901";
        let repo = "https://github.com/phthallo/aquamarine";

        let dev = footer("0.1.0", None, None);
        assert!(dev.contains(r#"<span class="site-foot-version">v0.1.0 · dev</span>"#));
        assert!(!dev.contains("/commit/"));
        assert!(!dev.contains("/releases/tag/"));
        assert!(dev.contains(&format!(r#"href="{repo}""#)));
        assert!(dev.contains(&format!(
            r#"href="{repo}/issues/new?template=bug.yml&amp;version=v0.1.0%20(dev)""#
        )));

        let built = footer("0.1.0", Some(sha), None);
        assert!(built.contains(&format!(
            r#"<a class="site-foot-version" href="{repo}/commit/{sha}">v0.1.0 · 006def3</a>"#
        )));
        assert!(built.contains("version=v0.1.0%20(006def3)"));

        let released = footer("0.2.0", Some(sha), Some("v0.2.0"));
        assert!(released.contains(&format!(
            r#"<a class="site-foot-version" href="{repo}/releases/tag/v0.2.0">v0.2.0 · 006def3</a>"#
        )));
    }

    #[test]
    fn script_tags_moves_vite_paths_under_client() {
        let page = r#"<!doctype html><html><head><meta charset="utf-8">
<script type="module" crossorigin src="./assets/site-abc.js"></script>
<link rel="modulepreload" crossorigin href="./assets/theme-def.js">
<link rel="stylesheet" href="./assets/site.css"></head><body></body></html>"#;
        assert_eq!(
            script_tags(page),
            "<script type=\"module\" crossorigin src=\"/client/assets/site-abc.js\"></script>\n    \
             <link rel=\"modulepreload\" crossorigin href=\"/client/assets/theme-def.js\">"
        );
    }
}
