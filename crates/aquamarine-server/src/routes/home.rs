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
    {head}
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
  </body>
</html>
"#,
        logo = logo(20),
        scripts = site_script_tags(),
        head = page.head,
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
<script src="/assets/dusk.js" defer="defer" nonce="{nonce}"></script>"#
    );
    let bars = format!(
        r#"<div class="home-bars">
          <a class="home-bar home-bar-primary" href="{main_path}">{main_label}{ARROW}</a>
          <a class="home-bar" href="/docs/self-hosting">Host your own{ARROW}</a>
        </div>"#
    );
    let body = format!(
        r##"<main class="site-main home">
  <section class="home-hero" aria-labelledby="home-h1">
    <canvas class="home-dusk" data-dusk="paper" aria-hidden="true"></canvas>
    <div class="home-wrap home-hero-top">
      <h1 id="home-h1">A second brain on your own server</h1>
      <div class="home-hero-side">
        <p class="home-lead">Keep notes, tasks and plans in one place. Connect an AI model and it files what you write, plans your day and answers questions from your pages.</p>
        {bars}
      </div>
    </div>
    <div class="home-wrap">
      <div class="home-band home-band-hero">
        <canvas class="home-dusk" data-dusk="full" aria-hidden="true"></canvas>
        {app_hero}
      </div>
    </div>
  </section>

  <section class="home-ch is-alt" id="plan" aria-labelledby="plan-h">
    <canvas class="home-dusk" data-dusk="paper-2" aria-hidden="true"></canvas>
    <div class="home-wrap home-spread">
      <div class="home-spread-text">
        <h2 id="plan-h">Add a task in one line</h2>
        <p>Quick add fills in the date, duration, priority and tags. Autoplan fits your tasks into free time in your work hours.</p>
      </div>
      <div class="home-qa" data-capture>
        <label for="home-qa-input">Try a task</label>
        <input id="home-qa-input" type="text" value="Write the report 45m !! #work tomorrow" autocomplete="off" spellcheck="false" data-capture-input>
        <p class="home-qa-try">
          <button type="button" data-capture-example>Call Mum every sunday 7pm</button>
          <button type="button" data-capture-example>Dentist friday 3pm @ High Street</button>
        </p>
        <dl class="home-qa-out" aria-live="polite" data-capture-out>
          <div><dt>Title</dt><dd>Write the report</dd></div>
          <div><dt>Due</dt><dd>Tomorrow</dd></div>
          <div><dt>Duration</dt><dd>45 min</dd></div>
          <div><dt>Priority</dt><dd>Medium</dd></div>
          <div><dt>Tags</dt><dd>#work</dd></div>
        </dl>
        <p class="home-qa-add"><button type="button" class="home-sbtn is-p" data-capture-add>Add task</button><span data-capture-status></span></p>
      </div>
    </div>
  </section>

  <section class="home-ch" id="ask" aria-labelledby="ask-h">
    <canvas class="home-dusk" data-dusk="paper" aria-hidden="true"></canvas>
    <div class="home-wrap home-spread">
      <div class="home-spread-text">
        <h2 id="ask-h">Ask your notes what you forgot</h2>
        <div class="home-asks" role="group" aria-label="Example questions" data-asks>
          <button type="button" aria-pressed="true">What did Priya say about the deck?</button>
          <button type="button" aria-pressed="false">When did I last service the car?</button>
          <button type="button" aria-pressed="false">What should I get Mum for her birthday?</button>
          <button type="button" aria-pressed="false">What’s left before the trip to Lisbon?</button>
        </div>
        <p>Works with Anthropic, or a local model through Ollama or any OpenAI-compatible server. Connect MCP servers like GitHub and Linear to ask about those too.</p>
      </div>
      <div class="home-band home-band-stage">
        <canvas class="home-dusk" data-dusk="window" aria-hidden="true"></canvas>
        <figure class="home-ai" aria-label="The AI bar answering from your pages" aria-live="polite">
          {answers}
          <p class="home-ai-reply" aria-hidden="true">Reply</p>
        </figure>
        <figure class="home-ai home-mcp" aria-label="AI settings listing three connected MCP servers">
          <p class="home-mcp-h">MCP servers</p>
          <ul>
            <li><span>GitHub<small>api.githubcopilot.com/mcp</small></span><b>Ready</b></li>
            <li><span>Linear<small>mcp.linear.app/mcp</small></span><b>Ready</b></li>
            <li><span>Home Assistant<small>home.sam.dev/mcp_server/sse</small></span><b class="is-warn">Needs sign-in</b></li>
          </ul>
        </figure>
      </div>
    </div>
  </section>

  <section class="home-ch is-alt" id="files" aria-labelledby="files-h">
    <canvas class="home-dusk" data-dusk="paper-2" aria-hidden="true"></canvas>
    <div class="home-wrap home-spread">
      <div class="home-spread-text">
        <h2 id="files-h">Notes that link to each other, saved as Markdown</h2>
        <p>Link pages with [[brackets]] and publish any page to a public link. Every page is a .md file you can open in Obsidian, and the desktop app works offline.</p>
      </div>
      <div class="home-band home-band-stage">
        <canvas class="home-dusk" data-dusk="window-2" aria-hidden="true"></canvas>
        <figure class="home-sheet" data-sheet>
          <figcaption class="home-sheet-path">{small_logo}Garden/Garden plan.md</figcaption>
          <div class="home-sheet-body">
            <div class="home-sheet-rendered">
              <p class="r-h">Garden plan</p>
              <p class="r-p">Seeds from <a href="#files" tabindex="-1">Seed order</a>.</p>
              <ul class="r-list">
                <li><label><input type="checkbox" data-task="0" checked> Measure the beds</label></li>
                <li><label><input type="checkbox" data-task="1"> Order seeds</label></li>
                <li><label><input type="checkbox" data-task="2"> Build the trellis</label></li>
              </ul>
              <p class="r-p"><span class="r-tag">#garden</span></p>
            </div>
            <div class="home-sheet-source" aria-hidden="true">
              <p class="r-h"><b>#</b> Garden plan</p>
              <p class="r-p">Seeds from <b>[[</b>Seed order<b>]]</b>.</p>
              <ul class="r-list">
                <li><button type="button" tabindex="-1" data-task="0">- [x]</button> Measure the beds</li>
                <li><button type="button" tabindex="-1" data-task="1">- [ ]</button> Order seeds</li>
                <li><button type="button" tabindex="-1" data-task="2">- [ ]</button> Build the trellis</li>
              </ul>
              <p class="r-p"><b>#garden</b></p>
            </div>
          </div>
        </figure>
      </div>
    </div>
  </section>

  <section class="home-ch" id="build" aria-labelledby="build-h">
    <canvas class="home-dusk" data-dusk="paper" aria-hidden="true"></canvas>
    <div class="home-wrap">
      <h2 id="build-h">Extensions, MCP and a REST API</h2>
      <div class="home-build">
        <div class="home-build-row">
          <div class="home-build-text">
            <h3>Add features with one JavaScript file</h3>
            <p>Extensions add commands, sidebar tabs and widgets. They run in a sandbox with only the scopes you approve.</p>
          </div>
          {build_ext}
        </div>
        <div class="home-build-row">
          <div class="home-build-text">
            <h3>Let Claude read and write your notes</h3>
            <p>Point any MCP client at <code>/mcp</code> with a token that has only the scopes you pick. <a href="/docs/mcp">MCP docs</a></p>
          </div>
          {build_mcp}
        </div>
        <div class="home-build-row">
          <div class="home-build-text">
            <h3>Script it with the REST API</h3>
            <p>Every feature in the app has an endpoint. <a href="/docs/api">API docs</a></p>
          </div>
          {build_api}
        </div>
      </div>
    </div>
  </section>

  <section class="home-ch is-close" id="own" aria-labelledby="own-h">
    <canvas class="home-dusk" data-dusk="close" aria-hidden="true"></canvas>
    <div class="home-wrap home-spread">
      <div class="home-spread-text">
        <h2 id="own-h">Host it yourself</h2>
        <dl class="home-facts">
          <div><dt>License</dt><dd>GPL-3.0-or-later</dd></div>
          <div><dt>Runs on</dt><dd>{docker}Docker and {postgres}Postgres</dd></div>
          <div><dt>Sign in</dt><dd>GitHub, email code or passkey</dd></div>
          <div><dt>Apps</dt><dd>Web, offline desktop app, browser extension</dd></div>
          <div><dt>Connects to</dt><dd>{slack}Slack, {google}Google Calendar and {todoist}Todoist</dd></div>
        </dl>
      </div>
      {bars}
    </div>
  </section>
</main>

<footer class="home-colophon">
  <div class="home-wrap home-foot">
    <a class="site-wordmark" href="/">{logo}Aquamarine</a>
    <nav aria-label="Docs">
      <a href="/docs">Docs</a>
      <a href="/docs/api">API</a>
      <a href="/docs/mcp">MCP</a>
      <a href="/docs/publishing">Publishing</a>
    </nav>
    <p>Product names and logos are trademarks of their owners.</p>
  </div>
</footer>"##,
        app_hero = include_str!("home/app_hero.html").replace("<!--logo-->", &logo(16)),
        answers = include_str!("home/ask_answers.html"),
        build_ext = include_str!("home/build_ext.html"),
        build_mcp = include_str!("home/build_mcp.html"),
        build_api = include_str!("home/build_api.html"),
        small_logo = logo(14),
        logo = logo(20),
        docker = icon("docker", 22),
        postgres = icon("postgres", 16),
        slack = icon("slack", 16),
        google = icon("google-calendar", 15),
        todoist = icon("todoist", 16),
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
    use super::script_tags;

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
