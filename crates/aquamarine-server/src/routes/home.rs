//! The public home page and the site layout it shares with the docs
//! (`HomeController`, `SiteController`, layouts/site.html.erb), and
//! `StartsController`, which opens a workspace in the web app.
//!
//! The site pages recognise a signed-in browser but never ask for a sign-in,
//! and do not touch the Rails session, so they set no cookie.
use std::fmt::Write as _;

use axum::Router;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, header};
use axum::response::Response;
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::json;

use super::sessions;
use super::site_assets::versioned;
use crate::browser::{self, Browser, esc, html, logo, redirect};
use crate::embed::embedded_str;
use crate::version::{self, REPO, VERSION};
use crate::{ApiError, AppState, auth};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(show))
        .route("/{account_id}", get(start))
        .route("/{account_id}/start", get(start))
        .method_not_allowed_fallback(super::not_found)
}

/// The label of the filled button that opens the web app, signed in or not.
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
}

/// The hero text's font, which the browser would otherwise find only after
/// app.css. Unversioned, because app.css asks for it at this path.
pub(super) const FONT_PRELOAD: &str = r#"<link rel="preload" href="/assets/geist-latin.woff2" as="font" type="font/woff2" crossorigin>"#;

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
    // On /download the header button marks the page instead of being a
    // second filled button next to the page's own.
    let download_class = if page.section == Section::Download {
        "btn"
    } else {
        "btn-primary"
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
    <meta name="csp-nonce" content="{nonce}" />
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
            <p>Notes, tasks and calendar on your own server. GPL-3.0-or-later.</p>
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
          </nav>
          <nav aria-labelledby="site-foot-project">
            <h2 id="site-foot-project">Project</h2>
            <a href="{REPO}">Source on GitHub</a>
            <a href="{bug}">Report a bug</a>
            <a href="{REPO}/releases">Releases and changelog</a>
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

/// The AppImage's fixed name in every release; download.rs links the same
/// file.
const APPIMAGE: &str = "Aquamarine_x86_64.AppImage";

fn icon(name: &str, width: u32) -> String {
    format!(r#"<img alt="" width="{width}" height="16" src="/assets/home/icons/{name}.svg" />"#)
}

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

/// `GET /`: home/show.html.erb.
async fn show(mut b: Browser) -> Response {
    let nonce = nonce();
    let head = format!(
        r#"{FONT_PRELOAD}
<script src="{home}" defer="defer" nonce="{nonce}"></script>
<script src="{dusk}" defer="defer" nonce="{nonce}"></script>
<script src="{download}" defer="defer" nonce="{nonce}"></script>"#,
        home = versioned("/assets/home.js"),
        dusk = versioned("/assets/dusk.js"),
        download = versioned("/assets/download.js"),
    );
    let release = super::download::latest_version().await;
    let body = page(
        &b.base_url(),
        b.signed_in.is_some(),
        release.as_ref().map(|(tag, apk)| (tag.as_str(), *apk)),
    );
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: None,
            description: Some(
                "A free, open source second brain you host yourself: notes, tasks and calendar, saved as Markdown, with an optional AI model.",
            ),
            head: &head,
            section: Section::Home,
            body: &body,
        },
    )
}

/// The download button and the line under it, in the hero and the closing
/// band. It names Linux; download.js links the APK on Android when the
/// release has one (`apk`), and offers the web app on other systems. With
/// no release it offers the web app to everyone, and download.js leaves it
/// alone.
fn download_cta(release: Option<(&str, bool)>, signed_in: bool) -> String {
    let web_path = if signed_in {
        "/accounts"
    } else {
        "/session/new"
    };
    match release {
        Some((tag, apk)) => format!(
            r#"<div class="home-cta" data-download-cta data-appimage="{REPO}/releases/latest/download/{APPIMAGE}"{apk} data-web-label="{WEB_LABEL}" data-web-href="{web_path}">
          <a class="home-bar home-bar-primary" href="/download" data-download-bar><span data-download-label>Download for Linux</span>{ARROW}</a>
          <p class="home-cta-meta"><span data-download-meta>Version {version} · 64-bit</span><span data-download-other> · <a href="/download">Other platforms</a></span></p>
        </div>"#,
            version = esc(tag.trim_start_matches('v')),
            apk = if apk {
                format!(r#" data-apk="{}""#, super::download::apk_link())
            } else {
                String::new()
            }
        ),
        None => format!(
            r#"<div class="home-cta">
          <a class="home-bar home-bar-primary" href="{web_path}">{WEB_LABEL}{ARROW}</a>
          <p class="home-cta-meta">No desktop release yet</p>
        </div>"#
        ),
    }
}

/// The home page's `<main>`. `release` is the latest release's tag and
/// whether it has the APK.
fn page(base_url: &str, signed_in: bool, release: Option<(&str, bool)>) -> String {
    let cta = download_cta(release, signed_in);
    let mut body = embedded_str!("src/routes/home/page.html")
        .trim_end()
        .to_string();
    // Fragments go in last, so the plain placeholders never match their text.
    for (placeholder, value) in [
        ("{cta}", cta),
        ("{small_logo}", logo(14)),
        ("{docker}", icon("docker", 22)),
        ("{postgres}", icon("postgres", 16)),
        ("{slack}", icon("slack", 16)),
        ("{google}", icon("google-calendar", 15)),
        ("{todoist}", icon("todoist", 16)),
        (
            "{app_hero}",
            embedded_str!("src/routes/home/app_hero.html").replace("<!--logo-->", &logo(16)),
        ),
        (
            "{answers}",
            embedded_str!("src/routes/home/ask_answers.html").into(),
        ),
        (
            "{build_ext}",
            embedded_str!("src/routes/home/build_ext.html").replace("<!--logo-->", &logo(16)),
        ),
        (
            "{build_mcp}",
            embedded_str!("src/routes/home/build_mcp.html").into(),
        ),
        (
            "{build_api}",
            embedded_str!("src/routes/home/build_api.html").into(),
        ),
        ("{connect_agent}", connect_agent(base_url, "")),
        ("{self_host}", self_host(base_url)),
    ] {
        body = body.replace(placeholder, &value);
    }
    body
}

/// `GET /:account_id` and `GET /:account_id/start`: the workspace's web
/// app, for a member with a profile.
async fn start(
    mut b: Browser,
    State(state): State<AppState>,
    Path(account_id): Path<String>,
) -> Response {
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
                |a| format!("/{}/app", a.id),
            )));
        }
        // `find` casts the id to a uuid first, so case and braces do not
        // matter.
        let wanted = uuid::Uuid::parse_str(&account_id)
            .ok()
            .map(|id| id.to_string());
        match accounts.iter().find(|a| Some(&a.id) == wanted.as_ref()) {
            Some(account) => Ok(redirect(&format!("/{}/app", account.id))),
            None => {
                b.flash("alert", "That workspace is not available.");
                Ok(redirect("/accounts"))
            }
        }
    }
    .await;
    b.finish(r)
}

#[cfg(test)]
mod tests {
    use super::{footer, page, script_tags};

    /// The decoded value of the link in `html` that starts with `prefix`.
    fn link(html: &str, prefix: &str) -> String {
        let start = html.find(&format!(r#"href="{prefix}"#)).expect("link") + 6;
        let end = start + html[start..].find('"').expect("closing quote");
        html[start..end].replace("&amp;", "&")
    }

    #[test]
    fn home_connects_agents_to_the_requests_own_server() {
        let body = page("http://notes.example.com:8080", false, None);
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

        let hostile = page(r#"http://a"><b>"#, false, None);
        assert!(!hostile.contains(r#"a"><b>"#));
        assert!(hostile.contains("<pre><code>http://a&quot;&gt;&lt;b&gt;/mcp</code></pre>"));
    }

    #[test]
    fn with_no_release_the_download_button_opens_the_web_app() {
        let base = "http://notes.example.com";
        let none = page(base, false, None);
        assert!(!none.contains("releases/latest/download"));
        assert_eq!(none.matches("No desktop release yet").count(), 2);
        assert!(none.contains(r#"href="/session/new">Open in browser"#));
        assert!(page(base, true, None).contains(r#"href="/accounts">Open in browser"#));

        let released = page(base, false, Some(("v0.2.0", false)));
        assert_eq!(released.matches("Version 0.2.0 · 64-bit").count(), 2);
        assert!(released.contains(
            r#"data-appimage="https://github.com/phthallo/aquamarine/releases/latest/download/Aquamarine_x86_64.AppImage""#
        ));
        assert!(!released.contains("No desktop release yet"));
        assert!(!released.contains("data-apk"));

        let with_apk = page(base, false, Some(("v0.3.0", true)));
        assert_eq!(
            with_apk
                .matches(r#"data-apk="https://github.com/phthallo/aquamarine/releases/latest/download/Aquamarine_arm64.apk""#)
                .count(),
            2
        );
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
