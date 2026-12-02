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
    var t = document.createElement("style");
    t.id = "theme-tokens";
    t.textContent = s.css || "";
    document.head.append(t);
  }}
}} catch (e) {{}}

//]]>
</script>
    <link rel="stylesheet" href="/assets/app.css" />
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
    let chapters: String = [
        ("write", "Write"),
        ("plan", "Plan"),
        ("files", "Sync"),
        ("build", "Build"),
        ("ask", "AI"),
        ("own", "Self-host"),
    ]
    .iter()
    .enumerate()
    .map(|(i, (id, name))| {
        format!(
            r##"<li><a href="#{id}" data-folio="{id}"><span>{}</span>{name}</a></li>"##,
            i + 1
        )
    })
    .collect::<Vec<_>>()
    .join("\n      ");
    let head = format!(
        r#"<link rel="stylesheet" href="/assets/scrollcraft.css" />
  <script src="/assets/scrollcraft.js" defer="defer" nonce="{nonce}"></script>
<script src="/assets/home.js" defer="defer" nonce="{nonce}"></script>
<script src="/assets/dusk.js" defer="defer" nonce="{nonce}"></script>"#
    );
    let body = format!(
        r##"<nav class="home-folio" aria-label="Chapters">
  <ol>
      {chapters}
  </ol>
</nav>

<main class="site-main home">
  <section class="home-title" aria-labelledby="home-title-h">
    <canvas class="home-dusk" data-dusk aria-hidden="true"></canvas>
    <div class="home-title-back" data-sc-parallax="-1.2" aria-hidden="true">
      <span># Garden plan</span>
      <span>- [ ] Order seeds 📅 2026-11-06</span>
      <span>See [[Seed order]] #garden</span>
    </div>
    <div class="home-wrap home-title-text">
      <h1 id="home-title-h">Your notes and plans, <mark>self-hosted</mark></h1>
      <p class="home-lead">Notes, tasks, calendar and routines in one open source app, with every page saved as Markdown. Connect an AI model and it can help you plan, or use MCP servers like GitHub and Linear to do the work.</p>
      <div class="home-buttons">
        <a class="home-btn home-btn-primary" href="{main_path}">{main_label}{ARROW}</a>
        <a class="home-btn" href="/docs">Docs</a>
      </div>
    </div>
    <div class="home-title-front" data-sc-parallax="1.1" aria-hidden="true">
      <span class="home-chip"><i></i>Write the report <b>45 min</b><b>#work</b><b>Tomorrow</b></span>
    </div>
  </section>

  <section class="home-ch" id="write" aria-labelledby="write-h">
    <div class="home-wrap home-spread">
      <div class="home-spread-text" data-sc-in data-sc-stagger="60">
        <h2 id="write-h">Write in Markdown, link with [[brackets]]</h2>
        <p>Pages have backlinks, embeds and tables. You can publish any page to a public link.</p>
      </div>
      <div data-sc-in>{app_page}</div>
    </div>
  </section>

  <section class="home-ch home-ch-alt" id="plan" aria-labelledby="plan-h">
    <div class="home-wrap home-spread home-spread-flip">
      <div class="home-spread-text" data-sc-in data-sc-stagger="60">
        <h2 id="plan-h">Type a task the way you'd say it</h2>
        <p>Quick add reads the date, time, duration, priority and tags from one line. Autoplan puts your tasks into the free gaps in your work hours.</p>
      </div>
      <div class="home-qa" data-sc-in data-capture>
        <label for="home-qa-input">Try a task</label>
        <input id="home-qa-input" type="text" value="Write the report 45m !! #work tomorrow" autocomplete="off" spellcheck="false" data-capture-input>
        <dl class="home-qa-out" aria-live="polite" data-capture-out>
          <div><dt>Title</dt><dd>Write the report</dd></div>
          <div><dt>Due</dt><dd>Tomorrow</dd></div>
          <div><dt>Duration</dt><dd>45 min</dd></div>
          <div><dt>Priority</dt><dd>Medium</dd></div>
          <div><dt>Tags</dt><dd>#work</dd></div>
        </dl>
        <p class="home-qa-try">
          <button type="button" data-capture-example>Call Mum every sunday 7pm</button>
          <button type="button" data-capture-example>Dentist friday 3pm @ High Street</button>
        </p>
      </div>
    </div>
    <div class="home-wrap home-pair" data-sc-in data-sc-stagger="80">
      {app_plan}
    </div>
  </section>

  <section class="home-files" id="files" aria-labelledby="files-h" data-sc-act="pin" data-sc-span="2.6">
    <div data-sc-stage class="home-files-stage">
      <div class="home-wrap home-files-grid">
        <div class="home-files-text">
          <h2 id="files-h">The same pages on desktop, browser and phone</h2>
          <p>The desktop app works offline. Every page is also a .md file that Obsidian or any other editor can open.</p>
          <p class="home-files-hint" data-sc-cue="0.62 1 0.08 0">Tick a box on either side.</p>
        </div>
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
            <span class="home-sheet-seam" aria-hidden="true"></span>
          </div>
          <ul class="home-sheet-sync" aria-label="Synced to">
            <li>Desktop app</li>
            <li>Browser</li>
            <li>Phone</li>
          </ul>
        </figure>
      </div>
    </div>
  </section>

  <section class="home-ch" id="build" aria-labelledby="build-h">
    <div class="home-wrap">
      <h2 id="build-h" data-sc-in>Extensions, MCP and a REST API</h2>
      <div class="home-build">
        <div class="home-build-row" data-sc-in data-sc-stagger="60">
          <div class="home-build-text">
            <h3>Write an extension in one JavaScript file</h3>
            <p>A <code>manifest.json</code> and one script can add commands, sidebar tabs and widgets. Extensions run in a sandbox, and you see the scopes they ask for before you enable them.</p>
          </div>
          {build_ext}
        </div>
        <div class="home-build-row" data-sc-in data-sc-stagger="60">
          <div class="home-build-text">
            <h3>Connect Claude or any MCP client</h3>
            <p>Point it at <code>/mcp</code> to read and write notes, tasks and routines. A token gets only the scopes you pick, and the data that extensions store is available as tools too. <a href="/docs/mcp">MCP docs</a></p>
          </div>
          {build_mcp}
        </div>
        <div class="home-build-row" data-sc-in data-sc-stagger="60">
          <div class="home-build-text">
            <h3>Script it with the REST API</h3>
            <p>Every feature in the app has an endpoint. Make a token in Settings to start scripting. <a href="/docs/api">API docs</a></p>
          </div>
          {build_api}
        </div>
      </div>
    </div>
  </section>

  <section class="home-ch home-ch-alt" id="ask" aria-labelledby="ask-h">
    <div class="home-wrap home-spread">
      <div class="home-spread-text" data-sc-in data-sc-stagger="60">
        <h2 id="ask-h">Use your own AI model</h2>
        <p>Connect Anthropic, or run an OpenAI-compatible model like Ollama on your own machine. You accept or skip each change it proposes.</p>
        <p>It can also use MCP servers that you sign in to with OAuth. You choose which of their tools run without asking.</p>
      </div>
      <div class="home-ai-stack" data-sc-in data-sc-stagger="80">
      <figure class="home-ai" aria-label="The AI bar: it asks about an invalid date, then proposes adding a person, with Accept and Skip buttons">
        <div class="home-ai-log">
          <p class="home-ai-me">add Priya Shah, birthday 31 April, priya.shah@fastmail.com</p>
          <p>Before I add Priya: <b>31 April</b> isn't a real date.</p>
          <hr>
          <p class="home-ai-me">30 April</p>
          <p>Proposed adding <b>Priya Shah</b> to People:</p>
          <ul>
            <li>birthday 04-30</li>
            <li>email <span class="home-ai-link">priya.shah@fastmail.com</span></li>
          </ul>
          <div class="home-ai-card">
            <p>People: add “Priya Shah”</p>
            <small>▸ Details</small>
            <span class="home-ai-actions" aria-hidden="true"><b>Accept</b><b>Skip</b></span>
          </div>
        </div>
        <p class="home-ai-reply" aria-hidden="true">Reply</p>
        <p class="home-ai-foot" aria-hidden="true"><span>No selection</span><span>New conversation</span></p>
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

  <section class="home-ch" id="own" aria-labelledby="own-h">
    <div class="home-wrap home-spread">
      <h2 id="own-h" data-sc-in>Self-hosting</h2>
      <dl class="home-facts" data-sc-in data-sc-stagger="50">
        <div><dt>License</dt><dd>GPL-3.0-or-later</dd></div>
        <div><dt>Runs on</dt><dd>{docker}Docker and {postgres}Postgres</dd></div>
        <div><dt>Sign in</dt><dd>GitHub, email code or passkey</dd></div>
        <div><dt>Apps</dt><dd>Web, offline desktop app, browser extension</dd></div>
        <div><dt>Connects to</dt><dd>{slack}Slack, {google}Google Calendar and {todoist}Todoist</dd></div>
      </dl>
    </div>
  </section>
</main>

<footer class="home-colophon">
  <div class="home-wrap">
    <div class="home-bars">
      <a class="home-bar home-bar-primary" href="{main_path}">{main_label}{ARROW}</a>
      <a class="home-bar" href="/docs/self-hosting">Host your own{ARROW}</a>
    </div>
    <div class="home-foot">
      <a class="site-wordmark" href="/">{logo}Aquamarine</a>
      <nav aria-label="Docs">
        <a href="/docs">Docs</a>
        <a href="/docs/api">API</a>
        <a href="/docs/mcp">MCP</a>
        <a href="/docs/publishing">Publishing</a>
      </nav>
      <p>Product names and logos are trademarks of their owners.</p>
    </div>
  </div>
</footer>"##,
        app_page = include_str!("home/app_page.html"),
        app_plan = include_str!("home/app_plan.html"),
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
                "Free, GPL-licensed Markdown notes, tasks and calendar that you host yourself.",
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
