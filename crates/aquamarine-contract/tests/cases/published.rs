//! Published pages anyone may open: /p/:slug on this server's host, a
//! verified domain's pages by Host header, and the TLS proxy's domain check.
//! Pages are compared by status, headers, redirects, cookie flags, the
//! head's meta tags and the embedded publication JSON, not by whole markup.
//!
//! Rails' test environment turns CSRF checks off and renders no token, so the
//! unlock form's token is sent only when the form carried one.
use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::integrations::Jar;
use super::signin::{flags_are, page, status};
use super::{Case, case, rust_only};

pub const CASES: &[Case] = &[
    case("published/page", shown),
    case("published/password", password),
    rust_only("published/password-tries-are-limited", tries_limited),
    case("published/addresses", addresses),
    case("published/custom-domain", custom_domain),
    case("published/tls-allowed", tls_allowed),
];

/// A visitor: cookies, and the Host header when it is not the server's own.
struct Visitor<'e> {
    env: &'e Env,
    jar: Jar,
    host: Option<String>,
}

impl<'e> Visitor<'e> {
    fn new(env: &'e Env) -> Self {
        Self {
            env,
            jar: Jar::default(),
            host: None,
        }
    }

    fn on(env: &'e Env, host: &str) -> Self {
        Self {
            host: Some(host.to_string()),
            ..Self::new(env)
        }
    }

    fn send(&mut self, method: &str, path: &str, form: Option<String>) -> Result<Resp, String> {
        let cookies = self.jar.header();
        let mut headers = vec![("Accept", "text/html"), ("Cookie", cookies.as_str())];
        if let Some(host) = &self.host {
            headers.push(("Host", host));
        }
        if form.is_some() {
            headers.push(("Content-Type", "application/x-www-form-urlencoded"));
        }
        let resp = self
            .env
            .call_out(method, path, &headers, form.as_deref().map(str::as_bytes))?;
        self.jar.keep(&resp);
        Ok(resp)
    }

    fn get(&mut self, path: &str) -> Result<Resp, String> {
        self.send("GET", path, None)
    }

    /// Sends `password` through the form `locked` showed.
    fn unlock(&mut self, locked: &Resp, path: &str, password: &str) -> Result<Resp, String> {
        let mut form = format!("password={password}");
        // The token is urlsafe base64, which needs no form encoding.
        if let Some(token) = between(text(locked), r#"name="authenticity_token" value=""#, "\"") {
            form.push_str(&format!("&authenticity_token={token}"));
        }
        self.send("POST", path, Some(form))
    }
}

fn text(resp: &Resp) -> &str {
    resp.body.as_str().unwrap_or_default()
}

fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let from = text.find(start)? + start.len();
    let len = text[from..].find(end)?;
    Some(&text[from..from + len])
}

/// The publication JSON the page embeds for published.ts.
fn embedded(resp: &Resp) -> Result<Value, String> {
    let json = between(
        text(resp),
        r#"<script type="application/json" id="publication">"#,
        "</script>",
    )
    .ok_or_else(|| format!("{}: no publication JSON", resp.path))?;
    serde_json::from_str(json).map_err(|e| format!("{}: publication JSON: {e}", resp.path))
}

fn has(resp: &Resp, needle: &str) -> Outcome {
    if text(resp).contains(needle) {
        Ok(())
    } else {
        Err(format!("{} {}: no {needle:?}", resp.method, resp.path))
    }
}

fn lacks(resp: &Resp, needle: &str) -> Outcome {
    if text(resp).contains(needle) {
        Err(format!("{} {}: has {needle:?}", resp.method, resp.path))
    } else {
        Ok(())
    }
}

fn robots(resp: &Resp, expected: Option<&str>) -> Outcome {
    if resp.header("x-robots-tag") == expected {
        Ok(())
    } else {
        Err(format!(
            "{} {}: x-robots-tag is {:?}, expected {expected:?}",
            resp.method,
            resp.path,
            resp.header("x-robots-tag")
        ))
    }
}

/// The controller's policy, with a fresh script nonce that the public
/// layout's `csp-nonce` meta tag repeats when the page has one.
fn policy(resp: &Resp) -> Outcome {
    let csp = resp.header("content-security-policy").unwrap_or_default();
    let nonce = between(csp, "script-src 'self' 'nonce-", "'")
        .filter(|n| n.len() >= 16)
        .ok_or_else(|| format!("{}: no script nonce in {csp:?}", resp.path))?;
    let expected = format!(
        "default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; \
         base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    );
    if csp != expected {
        return Err(format!("{}: policy {csp:?}", resp.path));
    }
    match between(text(resp), r#"<meta name="csp-nonce" content=""#, "\"") {
        Some(meta) if meta != nonce => Err(format!("{}: csp-nonce meta differs", resp.path)),
        _ => Ok(()),
    }
}

/// A 301 or 303 whose location, without its origin, is `path`.
fn redirect_to(resp: &Resp, path: &str) -> Outcome {
    if !matches!(resp.status, 301 | 303) {
        return Err(format!(
            "{}: expected a redirect, got {}",
            resp.path, resp.status
        ));
    }
    let target = resp.header("location").unwrap_or_default();
    let without_origin = target
        .split_once("://")
        .and_then(|(_, rest)| rest.find('/').map(|i| &rest[i..]))
        .unwrap_or(target);
    if without_origin != path {
        return Err(format!(
            "{}: redirects to {target:?}, not {path}",
            resp.path
        ));
    }
    policy(resp)
}

/// The "no page here" answers: `message` in the public layout.
fn status_page(resp: &Resp, code: u16, message: &str) -> Outcome {
    status(resp, code)?;
    policy(resp)?;
    robots(resp, Some("noindex"))?;
    has(resp, &format!("<title>{message}</title>"))?;
    has(resp, &format!("<h1>{message}</h1>"))?;
    has(resp, r#"<meta name="csp-nonce" content=""#)?;
    has(resp, ">Go to Aquamarine</a>")
}

const BODY: &str = "---\nn: 3\ntags: [a, \"[[Beans|b]]\"]\n---\n# Hi <b>there</b>\nSome *text* [[Missing|alias]] ok </script>\u{2028}end. ";

fn body() -> String {
    format!("{BODY}{}", "Grow beans every day. ".repeat(8))
}

/// Publishes a new page; its slug.
fn publish(
    ws: &Workspace,
    title: &str,
    body: &str,
    publication: Value,
) -> Result<(String, String), String> {
    let id = ws.create("/pages", json!({ "title": title, "body": body }))?;
    let published = ws.made("PUT", &format!("/pages/{id}/publication"), publication)?;
    let slug = published["slug"]
        .as_str()
        .ok_or("publish: no slug")?
        .to_string();
    Ok((id, slug))
}

fn shown(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let display = json!({ "author": true, "edited": true, "published": true, "counts": true, "properties": true });
    let (_, slug) = publish(
        &ws,
        "Beans <&> \"q\"",
        &body(),
        json!({ "display": display, "confirm": true }),
    )?;
    let mut visitor = Visitor::new(env);
    let resp = visitor.get(&format!("/p/{slug}"))?;
    page(&resp)?;
    policy(&resp)?;
    robots(&resp, None)?;
    let title = "Beans &lt;&amp;&gt; &quot;q&quot;";
    let summary = format!(
        "Hi there Some text alias ok end.{} Grow beans eve...",
        " Grow beans every day.".repeat(5)
    );
    has(
        &resp,
        &format!(
            "<head><title>{title}</title>\n<meta name=\"description\" content=\"{summary}\">\n\
             <meta property=\"og:title\" content=\"{title}\">\n\
             <meta property=\"og:description\" content=\"{summary}\">\n\
             <meta property=\"og:type\" content=\"article\">\n"
        ),
    )?;
    has(&resp, r#"src="/client/assets/"#)?;
    lacks(&resp, r#"="./"#)?;
    has(
        &resp,
        r#"<div id="published"><noscript><pre class="noscript"># Hi &lt;b&gt;there&lt;/b&gt;"#,
    )?;
    // The body's own </script> cannot end the JSON's script early, and
    // appears nowhere unescaped.
    has(&resp, "ok \\u003c/script\\u003e\\u2028end.")?;
    lacks(&resp, r#"ok </script> end."#)?;
    let view = embedded(&resp)?;
    let expected_body = format!(
        "# Hi <b>there</b>\nSome *text* <span class=\"link-off\">alias</span> ok </script>\u{2028}end. {}",
        "Grow beans every day. ".repeat(8)
    );
    for (key, expected) in [
        ("title", json!("Beans <&> \"q\"")),
        ("body", json!(expected_body)),
        ("properties", json!({ "n": "3", "tags": ["a", "b"] })),
        (
            "counts",
            json!({ "words": 40, "characters": 230, "backlinks": 0 }),
        ),
    ] {
        if view[key] != expected {
            return Err(format!("view {key}: {} is not {expected}", view[key]));
        }
    }
    if !view["author"].is_string() {
        return Err(format!("view author: {}", view["author"]));
    }
    for key in ["edited_at", "published_at"] {
        let at = view[key].as_str().unwrap_or_default();
        if at.len() != 24 || !at.ends_with('Z') {
            return Err(format!("view {key}: {at:?}"));
        }
    }

    // A format after the slug is dropped; another spelling moves.
    page(&visitor.get(&format!("/p/{slug}.html"))?)?;
    let moved = visitor.get(&format!("/p/{}", slug.to_uppercase()))?;
    status(&moved, 301)?;
    redirect_to(&moved, &format!("/p/{slug}"))?;

    // A page that shows nothing extra.
    let hidden = json!({ "author": false, "edited": false, "published": false, "counts": false, "properties": false });
    let (_, plain) = publish(
        &ws,
        "",
        "Just this",
        json!({ "display": hidden, "confirm": true }),
    )?;
    let resp = visitor.get(&format!("/p/{plain}"))?;
    page(&resp)?;
    let view = embedded(&resp)?;
    for key in [
        "author",
        "edited_at",
        "published_at",
        "properties",
        "counts",
    ] {
        if !view[key].is_null() {
            return Err(format!("plain view {key}: {}", view[key]));
        }
    }
    has(
        &resp,
        "<head><title>Untitled</title>\n<meta name=\"description\" content=\"Just this\">",
    )
}

fn password(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (id, slug) = publish(&ws, "Locked", "secret body", json!({ "confirm": true }))?;
    let publication = format!("/pages/{id}/publication");
    ws.made("PATCH", &publication, json!({ "password": "garden" }))?;
    let path = format!("/p/{slug}");
    let mut visitor = Visitor::new(env);

    let locked = visitor.get(&path)?;
    status(&locked, 401)?;
    policy(&locked)?;
    robots(&locked, Some("noindex"))?;
    has(&locked, "<head><title>Password required</title>")?;
    has(
        &locked,
        &format!(r#"<form action="{path}" accept-charset="UTF-8" method="post">"#),
    )?;
    has(
        &locked,
        r#"aria-invalid="false" type="password" name="password" id="password" />"#,
    )?;
    lacks(&locked, "secret body")?;
    let data = embedded(&locked)?;
    let keys: Vec<&String> = data
        .as_object()
        .map(|o| o.keys().collect())
        .unwrap_or_default();
    if keys != ["locked", "look"] || data["locked"] != json!(true) || !data["look"].is_object() {
        return Err(format!("locked JSON: {data}"));
    }

    let wrong = visitor.unlock(&locked, &path, "weeds")?;
    status(&wrong, 401)?;
    robots(&wrong, Some("noindex"))?;
    has(
        &wrong,
        r#"aria-invalid="true" aria-describedby="password-error""#,
    )?;
    has(
        &wrong,
        r#"<p class="published-lock-error" id="password-error" role="alert">Wrong password.</p>"#,
    )?;

    let opened = visitor.unlock(&wrong, &path, "garden")?;
    status(&opened, 303)?;
    redirect_to(&opened, &path)?;
    let cookie = opened
        .headers
        .iter()
        .filter(|(k, _)| k == "set-cookie")
        .find_map(|(_, v)| v.strip_prefix("aquamarine_unlock_"))
        .and_then(|v| v.split_once('='))
        .map(|(name, _)| format!("aquamarine_unlock_{name}"))
        .ok_or("no unlock cookie")?;
    flags_are(
        &opened,
        &cookie,
        &[
            "expires",
            "httponly",
            &format!("path={path}"),
            "samesite=lax",
        ],
    )?;

    let resp = visitor.get(&path)?;
    page(&resp)?;
    robots(&resp, Some("noindex"))?;
    has(&resp, "<head><title>Locked</title>\n")?;
    lacks(&resp, r#"<meta name="description""#)?;
    embedded(&resp)?
        .get("body")
        .filter(|b| *b == "secret body")
        .ok_or("unlocked body")?;

    // A new password locks the page again.
    ws.made("PATCH", &publication, json!({ "password": "orchard" }))?;
    status(&visitor.get(&path)?, 401)?;

    // A page without a password sends the form back to the page.
    ws.made("PATCH", &publication, json!({ "password": "" }))?;
    let resp = visitor.unlock(&locked, &path, "anything")?;
    status(&resp, 303)?;
    redirect_to(&resp, &path)
}

/// Rails' test cache drops what `rate_limit` counts, so only Rust limits.
fn tries_limited(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (id, slug) = publish(&ws, "Locked", "secret body", json!({ "confirm": true }))?;
    ws.made(
        "PATCH",
        &format!("/pages/{id}/publication"),
        json!({ "password": "garden" }),
    )?;
    let path = format!("/p/{slug}");
    let mut visitor = Visitor::new(env);
    let mut form = visitor.get(&path)?;
    for _ in 0..10 {
        form = visitor.unlock(&form, &path, "weeds")?;
        status(&form, 401)?;
    }
    let limited = visitor.unlock(&form, &path, "garden")?;
    status(&limited, 429)?;
    robots(&limited, Some("noindex"))?;
    has(&limited, "Too many tries. Try again in a few minutes.")
}

fn addresses(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut visitor = Visitor::new(env);
    let nowhere = format!("/p/nowhere-{}", Uuid::new_v4().simple());
    status_page(
        &visitor.get(&nowhere)?,
        404,
        "There’s no page at this address.",
    )?;
    // No route takes a second dot, so this is the app's own 404.
    status(&visitor.get("/p/a.b.c")?, 404)?;

    let (id, slug) = publish(&ws, "Moving", "here", json!({ "confirm": true }))?;
    let publication = format!("/pages/{id}/publication");
    let renamed = format!("renamed-{}", &Uuid::new_v4().simple().to_string()[..10]);
    ws.made("PATCH", &publication, json!({ "slug": renamed }))?;
    let moved = visitor.get(&format!("/p/{slug}"))?;
    status(&moved, 301)?;
    redirect_to(&moved, &format!("/p/{renamed}"))?;

    ws.delete_with(&publication, json!({ "confirm_takedown": true }))?
        .status(200)?;
    status_page(
        &visitor.get(&format!("/p/{renamed}"))?,
        410,
        "This page is no longer shared.",
    )
}

fn verified_domain(ws: &Workspace) -> Result<(Uuid, String), String> {
    let host = format!(
        "notes-{}.example.org",
        &Uuid::new_v4().simple().to_string()[..10]
    );
    let id = ws.env.insert(
        sqlx::query(
            "INSERT INTO publishing_domains (account_id, host, token, status, verified_at, \
             created_at, updated_at) \
             VALUES ($1, $2, 'aquamarine-verify=seeded', 'verified', now(), now(), now()) \
             RETURNING id",
        )
        .bind(ws.account_id)
        .bind(host.clone()),
    )?;
    Ok((id, host))
}

fn custom_domain(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (domain, host) = verified_domain(&ws)?;
    let mut visitor = Visitor::on(env, &host);

    let empty = visitor.get("/")?;
    page(&empty)?;
    policy(&empty)?;
    robots(&empty, Some("noindex"))?;
    has(&empty, &format!("<title>{host}</title>"))?;
    has(&empty, "<p>Nothing is published here yet.</p>")?;

    let on_domain = json!({ "confirm": true, "domain_id": domain.to_string() });
    let (_, slug) = publish(&ws, "Beans", "Grow beans", on_domain.clone())?;
    let (_, untitled) = publish(&ws, "", "No title", on_domain)?;
    let index = visitor.get("/")?;
    page(&index)?;
    robots(&index, None)?;
    has(&index, r#"style="max-width:560px""#)?;
    has(&index, &format!("<h1>{host}</h1>"))?;
    let first = text(&index).find(&format!(r#"<a href="/{untitled}">Untitled</a>"#));
    let second = text(&index).find(&format!(r#"<a href="/{slug}">Beans</a>"#));
    if !matches!((first, second), (Some(a), Some(b)) if a < b) {
        return Err("index: not newest first".into());
    }
    has(&index, "<time datetime=\"20")?;

    let resp = visitor.get(&format!("/{slug}"))?;
    page(&resp)?;
    policy(&resp)?;
    has(&resp, "<head><title>Beans</title>")?;
    let moved = visitor.get(&format!("/{}", slug.to_uppercase()))?;
    status(&moved, 301)?;
    redirect_to(&moved, &format!("/{slug}"))?;

    for path in ["/a/b", "/domains/tls_allowed"] {
        status_page(&visitor.get(path)?, 404, "There’s no page at this address.")?;
    }
    status_page(
        &visitor.send("DELETE", &format!("/{slug}"), None)?,
        404,
        "There’s no page at this address.",
    )?;
    status(&visitor.get("/up")?, 200)?;

    // The main host holds no address for a domain's page.
    let main = Visitor::new(env).get(&format!("/p/{slug}"))?;
    status_page(&main, 404, "There’s no page at this address.")
}

fn tls_allowed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, host) = verified_domain(&ws)?;
    let mut visitor = Visitor::new(env);
    let allowed = visitor.get(&format!(
        "/domains/tls_allowed?domain={}",
        host.to_uppercase()
    ))?;
    status(&allowed, 200)?;
    let refused = visitor.get("/domains/tls_allowed?domain=unknown.example.org")?;
    status(&refused, 404)?;
    for resp in [&allowed, &refused] {
        if !resp.bytes.is_empty() {
            return Err(format!("{}: a body", resp.path));
        }
    }
    Ok(())
}
