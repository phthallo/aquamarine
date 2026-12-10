//! The public home page and the site layout it shares with the docs
//! (`HomeController`, `SiteController`, layouts/site.html.erb), and
//! `StartsController`, which opens a workspace in the web app.
//!
//! The site pages recognise a signed-in browser but never ask for a sign-in,
//! and do not touch the Rails session, so they set no cookie.
use axum::Router;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, header};
use axum::response::Response;
use axum::routing::get;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use super::sessions;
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

/// What one page puts into the site layout.
pub(super) struct SitePage<'a> {
    pub title: Option<&'a str>,
    pub description: Option<&'a str>,
    /// Extra tags at the end of `<head>`.
    pub head: &'a str,
    /// Marks the Docs link as the current page.
    pub docs: bool,
    pub body: &'a str,
}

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
    let current = if page.docs {
        r#" aria-current="page""#
    } else {
        ""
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
    <link rel="icon" href="/icon.svg" type="image/svg+xml">
    <script nonce="{nonce}">
//<![CDATA[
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
    <link rel="stylesheet" href="/assets/app.css" />
    {scripts}
    {head}{live_reload}
  </head>
  <body class="site">
    <header class="site-header">
      <div class="site-bar">
        <a class="site-wordmark" href="/">{logo}Aquamarine</a>
        <nav class="site-nav" aria-label="Site">
          <a{current} href="/docs">Docs</a>
        </nav>
        <div class="site-actions">
          <div class="theme-picker" data-theme-picker></div>
          {action}
        </div>
      </div>
    </header>
    {body}
    {footer}
  </body>
</html>
"#,
        logo = logo(20),
        footer = footer(VERSION, version::full_commit(), version::release_tag()),
        scripts = site_script_tags(),
        head = page.head,
        live_reload = super::live_reload::script_tag(nonce),
        body = page.body,
    );
    let csp = format!(
        "default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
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
            <a href="/docs">Overview</a>
            <a href="/docs/api">REST API</a>
            <a href="/docs/mcp">MCP server</a>
            <a href="/docs/extensions">Extensions</a>
          </nav>
          <nav aria-labelledby="site-foot-project">
            <h2 id="site-foot-project">Project</h2>
            <a href="{REPO}">Source on GitHub</a>
            <a href="{bug}">Report a bug</a>
            <a href="{REPO}/releases">Releases</a>
            <a href="{REPO}/releases">Changelog</a>
          </nav>
        </div>
        <div class="site-foot-bottom">
          {chip}
          <p>Product names and logos are trademarks of their owners.</p>
        </div>
      </div>
    </footer>"#,
        logo = logo(18),
    )
}

const ARROW: &str = r#"<svg class="home-arrow" viewBox="0 0 12 12" aria-hidden="true"><path d="M1 6h8M4.5 2.5 8 6l-3.5 3.5"/></svg>"#;

fn icon(name: &str, width: u32) -> String {
    format!(r#"<img alt="" width="{width}" height="16" src="/assets/home/icons/{name}.svg" />"#)
}

/// `GET /`: home/show.html.erb.
async fn show(mut b: Browser) -> Response {
    let nonce = nonce();
    let (main_label, main_path) = if b.signed_in.is_some() {
        ("Open app", "/accounts")
    } else {
        ("Sign in", "/session/new")
    };
    let head = format!(
        r#"<script src="/assets/home.js" defer="defer" nonce="{nonce}"></script>
<script src="/assets/dusk.js" defer="defer" nonce="{nonce}"></script>
<script src="/assets/download.js" defer="defer" nonce="{nonce}"></script>"#
    );
    let bars = format!(
        r#"<div class="home-bars">
          <a class="home-bar home-bar-primary" href="{main_path}">{main_label}{ARROW}</a>
          <a class="home-bar" href="/download"><span data-download-label>Download</span>{ARROW}</a>
          <a class="home-bar" href="/docs/self-hosting">Host your own{ARROW}</a>
        </div>"#
    );
    let mut body = embedded_str!("src/routes/home/page.html")
        .trim_end()
        .to_string();
    // Fragments go in last, so the plain placeholders never match their text.
    for (placeholder, value) in [
        ("{bars}", bars),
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
            embedded_str!("src/routes/home/build_ext.html").into(),
        ),
        (
            "{build_mcp}",
            embedded_str!("src/routes/home/build_mcp.html").into(),
        ),
        (
            "{build_api}",
            embedded_str!("src/routes/home/build_api.html").into(),
        ),
    ] {
        body = body.replace(placeholder, &value);
    }
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: None,
            description: Some(
                "A free, open source second brain you host yourself: notes, tasks and calendar, saved as Markdown, with an optional AI model.",
            ),
            head: &head,
            docs: false,
            body: &body,
        },
    )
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
    use super::{footer, script_tags};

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
