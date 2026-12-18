//! Published pages anyone may open: /p/:slug on this server's host, a
//! verified domain's pages by Host header, and the TLS proxy's domain check.
//! Pages are compared by status, headers, redirects, cookie flags, the
//! head's meta tags and pieces of the rendered page, not by whole markup.
use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::attachments::{PNG, upload};
use super::integrations::Jar;
use super::signin::{flags_are, page, status};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("published/page", shown),
    case("published/canvas", canvas),
    case("published/attached-images", attached_images),
    case(
        "published/image-keeps-its-published-version",
        image_versions,
    ),
    case("published/password", password),
    case("published/password-tries-are-limited", tries_limited),
    case("published/body-is-escaped", escaped),
    case("published/wikilink", wikilink),
    case("published/markdown-links", markdown_links),
    case("published/addresses", addresses),
    case("published/deleted-page", deleted_page),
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
        // The token is urlsafe base64, which needs no form encoding.
        let token = between(text(locked), r#"name="authenticity_token" value=""#, "\"")
            .ok_or("the unlock form carries no authenticity_token")?;
        let form = format!("password={password}&authenticity_token={token}");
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

/// A published page's or password form's policy: no script at all, and
/// styles from this server or carrying the response's nonce. Returns the
/// nonce.
fn page_policy(resp: &Resp) -> Result<String, String> {
    let csp = resp.header("content-security-policy").unwrap_or_default();
    let nonce = between(csp, "style-src 'self' 'nonce-", "'")
        .filter(|n| n.len() >= 16)
        .ok_or_else(|| format!("{}: no style nonce in {csp:?}", resp.path))?;
    let expected = format!(
        "default-src 'none'; script-src 'none'; style-src 'self' 'nonce-{nonce}'; \
         img-src 'self' data: https:; font-src 'self' data:; form-action 'self'; \
         base-uri 'none'; frame-ancestors 'none'"
    );
    if csp != expected {
        return Err(format!("{}: policy {csp:?}", resp.path));
    }
    lacks(resp, "<script")?;
    lacks(resp, " style=")?;
    let styles = text(resp).matches("<style").count();
    let nonced = text(resp)
        .matches(&format!("<style nonce=\"{nonce}\">"))
        .count();
    if styles != nonced {
        return Err(format!("{}: a <style> without the nonce", resp.path));
    }
    Ok(nonce.to_string())
}

/// The stylesheet the page links to, fetched by `visitor`.
fn stylesheet(visitor: &mut Visitor<'_>, resp: &Resp) -> Outcome {
    let href = between(text(resp), r#"<link rel="stylesheet" href=""#, "\"")
        .ok_or_else(|| format!("{}: no stylesheet", resp.path))?;
    if !href.starts_with("/assets/published.css?v=") {
        return Err(format!("{}: stylesheet {href}", resp.path));
    }
    let css = visitor.get(href)?;
    status(&css, 200)?;
    let header = |name| css.header(name).unwrap_or_default();
    if !header("content-type").starts_with("text/css")
        || !header("cache-control").contains("immutable")
    {
        return Err(format!("{href}: headers {:?}", css.headers));
    }
    has(&css, ".published-badge {")?;
    has(&css, ".prose {")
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

/// A new version of an image a published note shows reaches visitors only
/// once the note is published again; until then they get the bytes it
/// was published with.
fn image_versions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let sketch = Uuid::new_v4().to_string();
    upload(&ws, &sketch, "sketch.png", "image/png", PNG)?.status(201)?;
    let (id, slug) = publish(
        &ws,
        "Sketch",
        "![[sketch.png]]\n",
        json!({ "confirm": true }),
    )?;
    let wip: &[u8] = b"\x89PNG\r\n\x1a\nwork in progress";
    super::attachments::new_version(&ws, &sketch, &Uuid::new_v4().to_string(), "image/png", wip)?
        .status(200)?;
    let mut visitor = Visitor::new(env);
    let image = format!("/p/{slug}/files/sketch.png");
    let shown = visitor.get(&image)?;
    status(&shown, 200)?;
    if shown.bytes != PNG {
        return Err("a new version reached visitors before publishing again".into());
    }
    ws.made(
        "PUT",
        &format!("/pages/{id}/publication"),
        json!({ "confirm": true }),
    )?;
    if visitor.get(&image)?.bytes != wip {
        return Err("publishing again does not show the new version".into());
    }
    Ok(())
}

/// An image the note embeds is shown from the page's own address while the
/// page is published and open to the visitor; other files, other images
/// and SVG are not.
fn attached_images(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
    let beach = Uuid::new_v4().to_string();
    upload(&ws, &beach, "beach day.png", "image/png", PNG)?.status(201)?;
    for (name, kind, bytes) in [
        ("other.png", "image/png", PNG),
        ("notes.pdf", "application/pdf", PNG),
        ("logo.svg", "image/svg+xml", &svg[..]),
    ] {
        upload(&ws, &Uuid::new_v4().to_string(), name, kind, bytes)?.status(201)?;
    }
    let (id, slug) = publish(
        &ws,
        "Trip",
        "![[Trips/Beach Day.png|300]]\n\n![[notes.pdf]]\n\n![[logo.svg]]\n",
        json!({ "confirm": true }),
    )?;
    let mut visitor = Visitor::new(env);
    let resp = visitor.get(&format!("/p/{slug}"))?;
    page(&resp)?;
    has(
        &resp,
        &format!(r#"<img src="/p/{slug}/files/Beach%20Day.png" alt="" width="300" />"#),
    )?;
    has(&resp, "File not available")?;
    has(&resp, "Image not available")?;
    lacks(&resp, "Trips/")?;
    // The link preview is the page's own card, never an image it shows.
    let og_image = between(text(&resp), "<meta property=\"og:image\" content=\"", "\"");
    if !og_image.is_some_and(|url| url.contains(&format!("/p/{slug}/preview.png?v=")))
        || text(&resp).matches("og:image\"").count() != 1
    {
        return Err(format!("og:image is {og_image:?}"));
    }

    let image = format!("/p/{slug}/files/Beach%20Day.png");
    let file = visitor.get(&image)?;
    status(&file, 200)?;
    if file.bytes != PNG {
        return Err("the image's bytes differ".into());
    }
    for (name, expected) in [
        ("content-type", "image/png"),
        ("x-content-type-options", "nosniff"),
        ("cache-control", "public, max-age=300"),
    ] {
        if file.header(name) != Some(expected) {
            return Err(format!("{name}: {:?}", file.header(name)));
        }
    }
    for other in ["other.png", "notes.pdf", "logo.svg"] {
        status(&visitor.get(&format!("/p/{slug}/files/{other}"))?, 404)?;
    }

    // A file given the name after publishing is not the one published.
    ws.delete(&format!("/attachments/{beach}"))?.status(204)?;
    upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "beach day.png",
        "image/png",
        &PNG[..8],
    )?
    .status(201)?;
    status(&visitor.get(&image)?, 404)?;
    has(&visitor.get(&format!("/p/{slug}"))?, "Image not available")?;
    ws.made(
        "PUT",
        &format!("/pages/{id}/publication"),
        json!({ "confirm": true }),
    )?;
    if visitor.get(&image)?.bytes != PNG[..8] {
        return Err("publishing again shows the file the name finds now".into());
    }

    let publication = format!("/pages/{id}/publication");
    ws.made("PATCH", &publication, json!({ "password": "garden" }))?;
    status(&visitor.get(&image)?, 404)?;
    let path = format!("/p/{slug}");
    let locked = visitor.get(&path)?;
    status(&visitor.unlock(&locked, &path, "garden")?, 303)?;
    let unlocked = visitor.get(&image)?;
    status(&unlocked, 200)?;
    if unlocked.header("cache-control") != Some("private, max-age=300") {
        return Err(format!(
            "cache-control: {:?}",
            unlocked.header("cache-control")
        ));
    }
    ws.delete(&publication)?.ok()?;
    status(&visitor.get(&image)?, 404)
}

fn shown(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // The look is the author's when the page is published.
    let look = json!({ "preferences": {
        "theme": "dark", "accent": "rose",
        "theme_tokens": { "dark": { "accent": "#123456", "bg": "url(https://x.test/a.png)" } },
        "custom_css": "p { color: red }</style><b>x"
    } });
    ws.patch("/me", look)?.status(200)?;
    let display = json!({ "author": true, "edited": true, "published": true, "counts": true, "properties": true });
    let (id, slug) = publish(
        &ws,
        "Beans <&> \"q\"",
        &body(),
        json!({ "display": display, "confirm": true, "use_custom_css": true }),
    )?;
    let mut visitor = Visitor::new(env);
    let resp = visitor.get(&format!("/p/{slug}"))?;
    page(&resp)?;
    let nonce = page_policy(&resp)?;
    robots(&resp, None)?;
    stylesheet(&mut visitor, &resp)?;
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
    has(&resp, &format!("/p/{slug}/preview.png?v="))?;
    has(
        &resp,
        &format!(
            "<meta property=\"og:image:width\" content=\"1200\">\n\
             <meta property=\"og:image:height\" content=\"630\">\n\
             <meta property=\"og:image:alt\" content=\"{title}\">\n\
             <meta name=\"twitter:card\" content=\"summary_large_image\">\n"
        ),
    )?;
    let card = visitor.get(&format!("/p/{slug}/preview.png"))?;
    status(&card, 200)?;
    if card.header("content-type") != Some("image/png") || !card.bytes.starts_with(b"\x89PNG") {
        return Err(format!("/p/{slug}/preview.png is not a PNG"));
    }
    for piece in [
        r#"<html lang="en" data-theme="dark" data-accent="rose" data-font="sans""#.to_string(),
        r#":root[data-theme="dark"] { --accent: #123456; --focus: #123456;"#.to_string(),
        format!(r#"<style nonce="{nonce}">p {{ color: red }}<\/style><b>x</style>"#),
        r#"<main class="published has-toc"><header class="published-header"><h1 class="published-title">Beans &lt;&amp;&gt; &quot;q&quot;</h1><p class="published-meta"><span>By "#.to_string(),
        r#"</span><span>Edited <time datetime="20"#.to_string(),
        r#"</span><span>Published <time datetime="20"#.to_string(),
        r##"<nav class="published-toc" aria-label="Contents"><p>Contents</p><a href="#hi-there" class="level-1">Hi there</a></nav>"##.to_string(),
        r#"<dl class="published-properties"><dt>n</dt><dd>3</dd><dt>tags</dt><dd>a, b</dd></dl>"#.to_string(),
        // The body's own </script> is text, and a wikilink to no published
        // page is muted text.
        "<div class=\"prose\"><h1 id=\"hi-there\">Hi <b>there</b></h1>\n<p>Some <em>text</em> <span class=\"link-off\">alias</span> ok &lt;/script&gt;\u{2028}end. Grow beans every day.".to_string(),
        r#"<footer class="published-counts"><span>40 words</span><span>230 characters</span><span>0 backlinks</span></footer>"#.to_string(),
        r#"<input type="checkbox" id="badge_hide" class="published-badge-hide" aria-label="Hide badge"><div class="published-badge"><a href="/">"#.to_string(),
    ] {
        has(&resp, &piece)?;
    }
    // A token that could fetch something is dropped.
    lacks(&resp, "x.test")?;
    // The body is not on the page as JSON, nor its </script> unescaped.
    lacks(&resp, "ok\\u003c/script\\u003e\\u2028end.")?;
    lacks(&resp, r#"ok </script> end."#)?;

    // A format after the slug is dropped; another spelling moves.
    page(&visitor.get(&format!("/p/{slug}.html"))?)?;
    let moved = visitor.get(&format!("/p/{}", slug.to_uppercase()))?;
    status(&moved, 301)?;
    redirect_to(&moved, &format!("/p/{slug}"))?;

    // A page that shows nothing extra.
    let hidden = json!({ "author": false, "edited": false, "published": false, "outline": false,
        "counts": false, "badge": false, "properties": false });
    let (_, plain) = publish(
        &ws,
        "",
        "# Just this",
        json!({ "display": hidden, "confirm": true }),
    )?;
    let resp = visitor.get(&format!("/p/{plain}"))?;
    page(&resp)?;
    page_policy(&resp)?;
    // Custom CSS goes only on pages published with `use_custom_css`.
    lacks(&resp, "color: red")?;
    for absent in [
        "published-meta",
        "published-toc",
        "published-properties",
        "published-counts",
        "published-badge",
    ] {
        lacks(&resp, absent)?;
    }
    has(
        &resp,
        r#"<main class="published"><header class="published-header"><h1 class="published-title">Untitled</h1></header><article class="published-page"><div class="prose"><h1 id="just-this">Just this</h1>"#,
    )?;
    has(
        &resp,
        "<head><title>Untitled</title>\n<meta name=\"description\" content=\"Just this\">",
    )?;

    // Changing the option on a live page adds or removes the CSS without
    // republishing.
    let publication = format!("/pages/{id}/publication");
    let off = ws.made("PATCH", &publication, json!({ "use_custom_css": false }))?;
    if off["use_custom_css"] != json!(false) {
        return Err(format!("use_custom_css after turning it off: {off}"));
    }
    let resp = visitor.get(&format!("/p/{slug}"))?;
    lacks(&resp, "color: red")?;
    has(&resp, r#"data-theme="dark" data-accent="rose""#)?;
    let on = ws.made("PATCH", &publication, json!({ "use_custom_css": true }))?;
    if on["use_custom_css"] != json!(true) {
        return Err(format!("use_custom_css after turning it on: {on}"));
    }
    has(
        &visitor.get(&format!("/p/{slug}"))?,
        "p { color: red }<\\/style><b>x</style>",
    )
}

/// A canvas is published as an SVG of its cards, arrows and ink, with the
/// pan and zoom script its policy allows. A note card links to its note's
/// page only while that note is published, and shows nothing of a note's
/// body; nothing of the canvas file beyond what it draws reaches visitors.
fn canvas(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (shared, shared_slug) =
        publish(&ws, "Shared note", "Open text", json!({ "confirm": true }))?;
    let private = ws.create(
        "/pages",
        json!({ "title": "Private note", "body": "Do not show this body" }),
    )?;
    upload(
        &ws,
        &Uuid::new_v4().to_string(),
        "beach day.png",
        "image/png",
        PNG,
    )?
    .status(201)?;
    let body = json!({
        "nodes": [
            { "id": "t", "type": "text", "text": "Plan the **trip** with [[Private note]] %%a comment%%", "x": 0, "y": 0, "width": 240, "height": 100 },
            { "id": "s", "type": "file", "file": "Work/Shared note.md", "x_aquamarine_page": shared, "x": 300, "y": 0, "width": 200, "height": 80 },
            { "id": "p", "type": "file", "file": "Private note.md", "x_aquamarine_page": private, "x": 0, "y": 200, "width": 200, "height": 80 },
            { "id": "i", "type": "file", "file": "Trips/Beach Day.png", "x": 300, "y": 200, "width": 200, "height": 150 },
            { "id": "l", "type": "link", "url": "javascript:alert(1)", "x": 600, "y": 0, "width": 200, "height": 80 }
        ],
        "edges": [{ "id": "e", "fromNode": "t", "toNode": "s", "label": "then" }],
        "x_aquamarine_ink": [{ "id": "k", "points": [[0, 400], [80, 420]], "size": 4 }]
    })
    .to_string();
    let board = ws.create(
        "/pages",
        json!({ "title": "Trip board", "kind": "canvas", "body": body }),
    )?;
    let path = format!("/pages/{board}/publication");
    let refused = ws.put(&path, json!({}))?;
    refused.status(409)?;
    let listed = refused.body["items"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|item| item["title"] == json!("Private note") && item["reason"] == json!("private"));
    if !listed {
        return Err(format!("the check lists {}", refused.body["items"]));
    }
    let published = ws.made("PUT", &path, json!({ "confirm": true }))?;
    let slug = published["slug"].as_str().ok_or("publish: no slug")?;

    let mut visitor = Visitor::new(env);
    let resp = visitor.get(&format!("/p/{slug}"))?;
    page(&resp)?;
    let csp = resp.header("content-security-policy").unwrap_or_default();
    if !csp.starts_with("default-src 'none'; script-src 'self'; style-src 'self' 'nonce-") {
        return Err(format!("policy {csp:?}"));
    }
    lacks(&resp, " style=")?;
    has(
        &resp,
        "<meta property=\"og:title\" content=\"Trip board\">\n\
         <meta property=\"og:description\" content=\"Plan the trip with Private note\">",
    )?;
    for piece in [
        r#"<main class="published published-canvas"><header class="published-header"><h1 class="published-title" id="published-title">Trip board</h1>"#.to_string(),
        r#"<svg class="published-canvas-svg" viewBox="#.to_string(),
        "<p>Plan the <strong>trip</strong> with <span class=\"link-off\">Private note</span></p>".to_string(),
        format!(r#"<p class="pc-title"><a href="/p/{shared_slug}">Shared note</a></p>"#),
        r#"<p class="pc-title"><span>Private note</span></p>"#.to_string(),
        format!(r#"<image href="/p/{slug}/files/Beach%20Day.png""#),
        r#"class="pc-arrow""#.to_string(),
        ">then</text>".to_string(),
        r#"<path class="pc-ink" d="M0 400 L80 420" stroke-width="4"/>"#.to_string(),
    ] {
        has(&resp, &piece)?;
    }
    for absent in [
        "Do not show this body",
        "a comment",
        "Work/",
        "Trips/",
        "x_aquamarine",
        "javascript:",
        &private,
    ] {
        lacks(&resp, absent)?;
    }
    status(
        &visitor.get(&format!("/p/{slug}/files/Beach%20Day.png"))?,
        200,
    )?;
    let src = between(text(&resp), r#"<script src=""#, "\"")
        .ok_or("no canvas script")?
        .to_string();
    if !src.starts_with("/assets/published-canvas.js?v=") {
        return Err(format!("script {src}"));
    }
    let script = visitor.get(&src)?;
    status(&script, 200)?;
    if !script
        .header("content-type")
        .is_some_and(|t| t.starts_with("text/javascript"))
    {
        return Err(format!("script headers {:?}", script.headers));
    }
    has(&script, "svg[data-canvas]")?;

    // Publishing the note links its card without republishing the canvas.
    let note = ws.made(
        "PUT",
        &format!("/pages/{private}/publication"),
        json!({ "confirm": true }),
    )?;
    let note_slug = note["slug"].as_str().ok_or("publish: no slug")?;
    has(
        &visitor.get(&format!("/p/{slug}"))?,
        &format!(r#"<p class="pc-title"><a href="/p/{note_slug}">Private note</a></p>"#),
    )
}

/// Raw HTML in a body is shown as text, and a link to a script goes.
fn escaped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = "<script>alert(1)</script>\n\nA [link](javascript:alert(2)) and <img src=x onerror=alert(3)> \
                and ![pic](data:image/svg+xml,%3Csvg%3E) and [fine](https://example.org/a?b=1&c=\"d\").";
    let (_, slug) = publish(&ws, "Escaped", body, json!({ "confirm": true }))?;
    let resp = Visitor::new(env).get(&format!("/p/{slug}"))?;
    page(&resp)?;
    page_policy(&resp)?;
    has(&resp, "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>")?;
    has(
        &resp,
        "<p>A link and &lt;img src=x onerror=alert(3)&gt; and pic and \
         <a href=\"https://example.org/a?b=1&amp;c=%22d%22\">fine</a>.</p>",
    )?;
    for absent in ["javascript:", "<img", "%3Csvg%3E"] {
        lacks(&resp, absent)?;
    }
    Ok(())
}

/// A wikilink to a page that is published too links to it.
fn wikilink(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, target) = publish(&ws, "Beans", "Grow beans", json!({ "confirm": true }))?;
    let (_, slug) = publish(
        &ws,
        "Garden",
        "See [[Beans|the beans]] and [[Peas]].",
        json!({ "confirm": true }),
    )?;
    let resp = Visitor::new(env).get(&format!("/p/{slug}"))?;
    page(&resp)?;
    has(
        &resp,
        &format!(
            r#"<p>See <a href="/p/{target}">the beans</a> and <span class="link-off">Peas</span>.</p>"#
        ),
    )
}

/// A Markdown link to a note's file is a link like a wikilink: to the
/// published note, else its words alone, never the file's address. Daily
/// notes read as the owner writes dates.
fn markdown_links(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch(
        "/me",
        json!({ "preferences": { "date_format": "month_day" } }),
    )?
    .status(200)?;
    let (_, target) = publish(&ws, "Q4: plan", "Plan", json!({ "confirm": true }))?;
    let (_, day) = publish(&ws, "2026-11-21", "Moved", json!({ "confirm": true }))?;
    ws.create(
        "/pages",
        json!({ "title": "Secret plan", "body": "private" }),
    )?;
    let (id, slug) = publish(
        &ws,
        "Garden",
        "See [the plan](Work/Q4-%20plan.md), [hidden](Secret%20plan.md), \
         [[2026-11-21]] and [2026-11-21](Daily/2026-11-21.md).",
        json!({ "confirm": true }),
    )?;
    let page = ws.get(&format!("/pages/{id}"))?;
    page.status(200)?;
    let links = &page.body["links"];
    if *links != json!(["Q4- plan", "Secret plan", "2026-11-21"]) {
        return Err(format!("links: {links}"));
    }
    let resp = Visitor::new(env).get(&format!("/p/{slug}"))?;
    has(
        &resp,
        &format!(
            r#"<p>See <a href="/p/{target}">the plan</a>, <span class="link-off">hidden</span>, <a href="/p/{day}">Nov 21 2026</a> and <a href="/p/{day}">Nov 21 2026</a>.</p>"#
        ),
    )?;
    lacks(&resp, "Secret")?;
    let daily = Visitor::new(env).get(&format!("/p/{day}"))?;
    has(&daily, "<title>Nov 21 2026</title>")?;
    has(&daily, r#"<h1 class="published-title">Nov 21 2026</h1>"#)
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
    page_policy(&locked)?;
    stylesheet(&mut visitor, &locked)?;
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
    lacks(&locked, "og:image")?;
    status(&visitor.get(&format!("{path}/preview.png"))?, 404)?;
    has(
        &locked,
        r#"<html lang="en" data-theme="system" data-accent="orange""#,
    )?;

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
    lacks(&resp, "og:image")?;
    // Unlocked or not, a locked page has no card.
    status(&visitor.get(&format!("{path}/preview.png"))?, 404)?;
    page_policy(&resp)?;
    has(&resp, "<div class=\"prose\"><p>secret body</p>")?;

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

/// Deleting an archived, published page drops its published snapshot, and
/// its address then answers as an unpublished page's does.
fn deleted_page(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut visitor = Visitor::new(env);
    let (id, slug) = publish(&ws, "Diary", "secret body", json!({ "confirm": true }))?;
    ws.post(
        &format!("/pages/{id}/archive"),
        json!({ "confirm_takedown": true }),
    )?
    .status(200)?;
    ws.delete(&format!("/pages/{id}"))?.status(204)?;
    let kept: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM publications WHERE account_id = $1 AND slug = $2 \
             AND (title <> '' OR body <> '')",
        )
        .bind(ws.account_id)
        .bind(slug.clone()),
    )?;
    if kept != 0 {
        return Err(format!("{kept} publication kept the deleted page's text"));
    }
    status_page(
        &visitor.get(&format!("/p/{slug}"))?,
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
    page_policy(&resp)?;
    has(&resp, "<head><title>Beans</title>")?;
    has(
        &resp,
        &format!("<meta property=\"og:image\" content=\"https://{host}/{slug}/preview.png?v="),
    )?;
    let card = visitor.get(&format!("/{slug}/preview.png"))?;
    status(&card, 200)?;
    if card.header("content-type") != Some("image/png") {
        return Err(format!("/{slug}/preview.png is not a PNG"));
    }
    // The stylesheet is on the domain too, ahead of its pages' addresses.
    stylesheet(&mut visitor, &resp)?;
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
