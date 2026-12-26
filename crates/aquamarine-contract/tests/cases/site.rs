//! The public home and docs pages, the workspace start redirects and the
//! web app shell, outside the API. Pages are compared by status, headers,
//! the title, the `h1` and links, not by markup.
//!
//! The web app cases need a client build in `AQUAMARINE_WEB_DIST` (default
//! `clients/app/dist`) whose index.html loads a script from `./assets/`, and
//! the server in the test environment.
use std::collections::HashMap;

use aquamarine_contract::{Env, Outcome, Resp};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::signin::{Browser, page, redirect_to, status};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("site/home", home),
    case("site/docs", docs),
    case("site/start", start),
    case("site/extension-gallery", extension_gallery),
    case("site/start-install", start_install),
    case("site/web-app", web_app),
    case("site/web-app-boot-me", web_app_boot_me),
    case("site/web-app-assets", web_app_assets),
    case("site/file-encodings", file_encodings),
    case("site/client-root-revalidates", client_root_revalidates),
    case("site/service-worker-scope", service_worker_scope),
    case("site/launch-signups", launch_signups),
    case("site/demo", demo),
    case("site/changelog", changelog),
    case("site/changelog-rss", changelog_rss),
];

/// `/demo` opens for anyone with no session: no token, no cookie, its build
/// files under /client/demo-assets/, and a policy that lets it fetch from
/// this server only.
fn demo(env: &Env) -> Outcome {
    let resp = env.call_out("GET", "/demo", &[], None)?;
    page(&resp)?;
    if resp.header("set-cookie").is_some() {
        return Err("/demo set a cookie".into());
    }
    if !body(&resp).starts_with("<!doctype html>\n<html")
        || !body(&resp).contains(r#"<head><base href="/client/">"#)
    {
        return Err("/demo is not the build's demo.html under /client/".into());
    }
    if body(&resp).contains("var boot =") || body(&resp).contains("csrf-token") {
        return Err("/demo carries a boot script or a session".into());
    }
    let script = attrs(body(&resp), "src")
        .into_iter()
        .find(|src| src.starts_with("./demo-assets/") && src.ends_with(".js"))
        .ok_or("/demo loads no script from ./demo-assets/")?;
    let js = format!("/client/{}", script.trim_start_matches("./"));
    let file = env.call_out("GET", &js, &[], None)?;
    status(&file, 200)?;
    // Named by content hash, so cached like the app's own files.
    if file.header("cache-control") != Some("public, max-age=3600") {
        return Err(format!(
            "{js}: cache-control is {:?}",
            file.header("cache-control")
        ));
    }
    let expected = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; \
                    connect-src 'self'; img-src 'self' data: blob:; \
                    style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; \
                    base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
    match resp.header("content-security-policy") {
        Some(policy) if policy == expected => {}
        policy => return Err(format!("/demo: the policy is {policy:?}")),
    }
    // A signed-in browser gets the same page: nothing of its session.
    let ws = env.workspace()?;
    let signed_in = env.call_out(
        "GET",
        "/demo",
        &[("authorization", &format!("Bearer {}", ws.token))],
        None,
    )?;
    page(&signed_in)?;
    if signed_in.body != resp.body {
        return Err("/demo differs for a signed-in browser".into());
    }
    Ok(())
}

/// Each docs page: its path, `<title>` text and `h1`.
const DOCS: &[(&str, &str, &str)] = &[
    ("/docs", "Docs", "Docs"),
    ("/docs/using", "Using Aquamarine", "Using Aquamarine"),
    ("/docs/gmail", "Gmail", "Gmail"),
    ("/docs/api", "REST API", "REST API"),
    ("/docs/mcp", "MCP server", "MCP server"),
    ("/docs/publishing", "Publishing", "Publishing"),
    ("/docs/self-hosting", "Self-hosting", "Self-hosting"),
    (
        "/docs/extension-quickstart",
        "Extension quickstart",
        "Extension quickstart",
    ),
    (
        "/docs/extensions",
        "Writing extensions",
        "Writing an extension",
    ),
    (
        "/docs/extension-components",
        "Extension components",
        "Components",
    ),
    (
        "/docs/extension-api",
        "Extension API",
        "Extension and MCP API reference",
    ),
    (
        "/docs/sharing-extensions",
        "Sharing extensions",
        "Contributing an extension",
    ),
];

fn body(resp: &Resp) -> &str {
    resp.body.as_str().unwrap_or_default()
}

fn contains(resp: &Resp, marker: &str) -> Outcome {
    if body(resp).contains(marker) {
        Ok(())
    } else {
        Err(format!("{}: the page has no {marker:?}", resp.path))
    }
}

/// The values of every `attr="..."` in the page.
fn attrs<'a>(html: &'a str, attr: &str) -> Vec<&'a str> {
    let open = format!(" {attr}=\"");
    html.match_indices(&open)
        .filter_map(|(at, _)| {
            let start = at + open.len();
            html[start..].find('"').map(|len| &html[start..start + len])
        })
        .collect()
}

/// `SiteController`'s policy, whose script nonce is the page's. The home
/// page's app preview runs the WebAssembly date parser.
fn site_policy(resp: &Resp) -> Outcome {
    let policy = resp
        .header("content-security-policy")
        .ok_or_else(|| format!("{}: no content security policy", resp.path))?;
    let nonce = body(resp)
        .split_once(r#"<meta name="csp-nonce" content=""#)
        .and_then(|(_, rest)| rest.split_once('"'))
        .map(|(nonce, _)| nonce)
        .ok_or_else(|| format!("{}: no csp-nonce meta tag", resp.path))?;
    let expected = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; \
         base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    );
    if policy == expected {
        Ok(())
    } else {
        Err(format!("{}: the policy is {policy:?}", resp.path))
    }
}

fn home(env: &Env) -> Outcome {
    let mut visitor = Browser::new(env);
    let resp = visitor.get("/")?;
    page(&resp)?;
    site_policy(&resp)?;
    if resp.header("set-cookie").is_some() {
        return Err("GET / should set no cookie".into());
    }
    contains(&resp, "<title>Aquamarine</title>")?;
    contains(&resp, r#"<h1 id="home-h1">A second brain "#)?;
    contains(&resp, r#"href="/session/new">Sign in"#)?;
    contains(&resp, r#"href="/demo""#)?;
    contains(
        &resp,
        "/assets/preview.png\">\n<meta property=\"og:image:width\" content=\"1200\">\n<meta property=\"og:image:height\" content=\"630\">",
    )?;
    contains(
        &resp,
        r#"<meta name="twitter:card" content="summary_large_image">"#,
    )?;
    let preview = visitor.get("/assets/preview.png")?;
    status(&preview, 200)?;
    if preview.header("content-type") != Some("image/png") || !preview.bytes.starts_with(b"\x89PNG")
    {
        return Err("/assets/preview.png is not a PNG".into());
    }
    linked_files(&mut visitor, &resp)?;
    let sign_in = visitor.get("/session/new")?;
    linked_files(&mut visitor, &sign_in)?;

    let ws = env.workspace()?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let resp = kim.get("/")?;
    page(&resp)?;
    if body(&resp).contains(r#"href="/demo""#) {
        return Err("GET / offers the demo to a signed-in member".into());
    }
    contains(&resp, r#"href="/accounts">Open app"#)
}

/// The changelog is a public site page with no cookie, linking its feed.
/// Its entries come from GitHub, so only the frame is compared.
fn changelog(env: &Env) -> Outcome {
    let mut visitor = Browser::new(env);
    let resp = visitor.get("/changelog")?;
    page(&resp)?;
    site_policy(&resp)?;
    if resp.header("set-cookie").is_some() {
        return Err("GET /changelog should set no cookie".into());
    }
    contains(&resp, "<title>Changelog · Aquamarine</title>")?;
    contains(&resp, "<h1>Changelog</h1>")?;
    contains(
        &resp,
        r#"<link rel="alternate" type="application/rss+xml" title="Aquamarine changelog" href="/changelog.rss">"#,
    )?;
    linked_files(&mut visitor, &resp)
}

/// RSS 2.0 whose channel links back to the page, with or without releases.
fn changelog_rss(env: &Env) -> Outcome {
    let resp = Browser::new(env).get("/changelog.rss")?;
    status(&resp, 200)?;
    if resp.header("content-type") != Some("application/rss+xml; charset=utf-8") {
        return Err(format!(
            "/changelog.rss content type: {:?}",
            resp.header("content-type")
        ));
    }
    let xml = String::from_utf8_lossy(&resp.bytes);
    for marker in [
        r#"<?xml version="1.0" encoding="UTF-8"?>"#,
        r#"<rss version="2.0""#,
        "<title>Aquamarine changelog</title>",
        "/changelog</link>",
    ] {
        if !xml.contains(marker) {
            return Err(format!("/changelog.rss has no {marker:?}"));
        }
    }
    if xml.matches("<item>").count() != xml.matches("</item>").count() {
        return Err("/changelog.rss has an unclosed item".into());
    }
    Ok(())
}

/// The operators' launch list switch is read on each request: while it is
/// off the homepage has no form and a post is a 404; once on, both take
/// addresses, with no restart in between.
fn launch_signups(env: &Env) -> Outcome {
    let email = format!("launch-{}@example.com", Uuid::new_v4().simple());
    let set = |on: bool| {
        env.exec(
            sqlx::query(
                "INSERT INTO server_settings (key, value, updated_at) \
                 VALUES ('launch_signups', jsonb_build_object('open', $1::boolean), now()) \
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
            )
            .bind(on),
        )
    };
    let run = || -> Outcome {
        let mut visitor = Browser::new(env);
        let post = |visitor: &mut Browser| {
            let form = format!("email_address={email}&at=hero");
            let body = ("application/x-www-form-urlencoded", form.into_bytes());
            visitor.send("POST", "/launch_signups", "application/json", Some(body))
        };
        set(false)?;
        if body(&visitor.get("/")?).contains(r#"action="/launch_signups""#) {
            return Err("GET / shows the launch form while it is off".into());
        }
        status(&post(&mut visitor)?, 404)?;

        set(true)?;
        contains(&visitor.get("/")?, r#"action="/launch_signups""#)?;
        status(&post(&mut visitor)?, 202)?;
        let kept: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM launch_signups WHERE email_address = $1")
                .bind(&email),
        )?;
        if kept != 1 {
            return Err(format!("expected the address stored once, found {kept}"));
        }
        Ok(())
    };
    let outcome = run();
    env.exec(sqlx::query("DELETE FROM launch_signups WHERE email_address = $1").bind(&email))?;
    env.exec(sqlx::query(
        "DELETE FROM server_settings WHERE key = 'launch_signups'",
    ))?;
    outcome
}

/// Every stylesheet, script, image and icon the page links on this server
/// answers with its type.
fn linked_files(visitor: &mut Browser, resp: &Resp) -> Outcome {
    let html = body(resp);
    let links: Vec<&str> = attrs(html, "href")
        .into_iter()
        .chain(attrs(html, "src"))
        .filter(|link| link.starts_with("/assets/") || link.starts_with("/icon."))
        .collect();
    let file_path = |link: &str| link.split('?').next().unwrap_or(link).to_string();
    if !links.iter().any(|link| file_path(link).ends_with(".css")) {
        return Err(format!("{}: the page links no stylesheet", resp.path));
    }
    for link in links {
        let file = visitor.get(link)?;
        status(&file, 200)?;
        let expected = match file_path(link).rsplit_once('.').map(|(_, ext)| ext) {
            Some("css") => "text/css",
            Some("js") => "text/javascript",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            Some("woff2") => "font/woff2",
            _ => return Err(format!("{link}: no expected type for this file")),
        };
        let content_type = file.header("content-type").unwrap_or_default();
        if !content_type.starts_with(expected) {
            return Err(format!(
                "{link}: content type is {content_type:?}, expected {expected}"
            ));
        }
    }
    Ok(())
}

/// The site's own files: brotli when the browser names it however it is
/// written, a strong ETag per encoding that answers 304, and pages that
/// link the stylesheet with a version.
fn file_encodings(env: &Env) -> Outcome {
    const CSS: &str = "/assets/app.css";
    let get = |headers: &[(&str, &str)]| env.call_out("GET", CSS, headers, None);
    let plain = get(&[("accept-encoding", "identity")])?;
    status(&plain, 200)?;
    if plain.header("content-encoding").is_some() {
        return Err(format!("{CSS}: identity was answered encoded"));
    }
    for named in ["br", "gzip, deflate, br", "BR;q=1.0", "deflate,br;q=0.9"] {
        let br = get(&[("accept-encoding", named)])?;
        status(&br, 200)?;
        if br.header("content-encoding") != Some("br") {
            return Err(format!(
                "{named:?}: content-encoding is {:?}",
                br.header("content-encoding")
            ));
        }
        if br.header("vary").map(str::to_ascii_lowercase).as_deref() != Some("accept-encoding") {
            return Err(format!("{named:?}: vary is {:?}", br.header("vary")));
        }
        if br.bytes.len() >= plain.bytes.len() {
            return Err(format!("{named:?}: the brotli body is not smaller"));
        }
    }
    let br = get(&[("accept-encoding", "br")])?;
    let tag = |resp: &Resp| -> Result<String, String> {
        let etag = resp
            .header("etag")
            .ok_or(format!("{}: no etag", resp.path))?;
        if etag.starts_with("W/") || !etag.starts_with('"') {
            return Err(format!("{}: etag {etag} is not strong", resp.path));
        }
        Ok(etag.to_string())
    };
    let (br_tag, plain_tag) = (tag(&br)?, tag(&plain)?);
    if br_tag == plain_tag {
        return Err("the brotli and plain bodies share an etag".into());
    }
    for (encoding, if_none_match, want) in [
        ("br", br_tag.clone(), 304),
        ("identity", plain_tag.clone(), 304),
        ("br", format!("W/{br_tag}"), 304),
        ("br", format!("\"other\", {br_tag}"), 304),
        ("identity", "*".to_string(), 304),
        ("identity", br_tag.clone(), 200),
        ("br", "\"other\"".to_string(), 200),
    ] {
        let resp = get(&[
            ("accept-encoding", encoding),
            ("if-none-match", &if_none_match),
        ])?;
        if resp.status != want {
            return Err(format!(
                "{encoding} with if-none-match {if_none_match}: status {}, expected {want}",
                resp.status
            ));
        }
    }

    let home = Browser::new(env).get("/")?;
    let linked = attrs(body(&home), "href")
        .into_iter()
        .find(|href| href.starts_with(CSS))
        .ok_or("/ links no app.css")?;
    if !linked.starts_with(&format!("{CSS}?v=")) {
        return Err(format!("/ links {linked}, with no version"));
    }
    Ok(())
}

fn docs(env: &Env) -> Outcome {
    let mut visitor = Browser::new(env);
    let mut ids: HashMap<&str, Vec<String>> = HashMap::new();
    let mut links: Vec<(&str, String)> = Vec::new();
    for (path, title, h1) in DOCS {
        let resp = visitor.get(path)?;
        page(&resp)?;
        site_policy(&resp)?;
        contains(&resp, &format!("<title>{title} · Aquamarine</title>"))?;
        contains(&resp, &format!("<h1>{h1}</h1>"))?;
        contains(&resp, &format!(r#"aria-current="page" href="{path}""#))?;
        ids.insert(
            path,
            attrs(body(&resp), "id")
                .into_iter()
                .map(str::to_string)
                .collect(),
        );
        links.extend(attrs(body(&resp), "href").into_iter().filter_map(|href| {
            let (target, anchor) = href.split_once('#')?;
            let target = if target.is_empty() { *path } else { target };
            (target.starts_with("/docs")).then(|| (*path, format!("{target}#{anchor}")))
        }));
    }
    // The Markdown files' links between each other, and the outline.
    if links.len() < 20 {
        return Err(format!("only {} in-docs links found", links.len()));
    }
    for (from, link) in &links {
        let (target, anchor) = link.split_once('#').unwrap_or_default();
        let found = ids
            .get(target)
            .is_some_and(|ids| ids.iter().any(|id| id == anchor));
        if !found {
            return Err(format!("{from}: the link {link} has no target"));
        }
    }
    let guide = visitor.get("/docs/extensions")?;
    contains(&guide, r#"href="/docs/extension-components#uitabs""#)?;
    contains(&guide, r#"href="/extensions/recipes/main.js""#)?;
    contains(&guide, r#"<pre lang="json"><code>"#)?;
    let missing = visitor.get("/docs/nope")?;
    status(&missing, 404)?;
    contains(&missing, r#"<nav class="docs-nav""#)?;
    contains(&missing, r#"<a href="/docs">See all docs pages</a>"#)
}

fn start(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account_id;

    let mut stranger = Browser::new(env);
    redirect_to(&stranger.get(&format!("/{account}"))?, "/session/new")?;
    redirect_to(&stranger.get(&format!("/{account}/start"))?, "/session/new")?;
    stranger
        .send(
            "GET",
            &format!("/{account}/start"),
            "application/json",
            None,
        )?
        .refused(401, "unauthenticated")?;

    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let app = format!("/{account}/app");
    redirect_to(&kim.get(&format!("/{account}"))?, &app)?;
    redirect_to(&kim.get(&format!("/{account}/start"))?, &app)?;
    let upper = account.to_string().to_uppercase();
    redirect_to(&kim.get(&format!("/{upper}/start"))?, &app)?;

    let (_, other_user, _, _) = env.identity("site", Some("Sam"))?;
    let other = env.account("Sam's workspace", other_user.ok_or("a user")?)?;
    redirect_to(&kim.get(&format!("/{other}/start"))?, "/accounts")?;
    redirect_to(
        &kim.get(&format!("/{}/start", Uuid::new_v4()))?,
        "/accounts",
    )?;
    redirect_to(&kim.get("/not-a-workspace")?, "/accounts")?;

    // A token limited to scopes or to one workspace is not a browser sign-in.
    for limited in [
        env.session(ws.identity_id, Some(&["read:notes"]), None)?,
        env.session(ws.identity_id, None, Some(account))?,
    ] {
        let mut scoped = Browser::new(env);
        scoped.bearer = Some(limited);
        scoped
            .get(&format!("/{account}/start"))?
            .refused(401, "unauthenticated")?;
    }

    let (_, _, _, token) = env.identity("site", None)?;
    let mut new = Browser::new(env);
    new.bearer = Some(token);
    redirect_to(&new.get(&format!("/{account}/start"))?, "/profile/new")
}

/// `/extensions` lists every entry of the served index with an install
/// link; its Markdown copy and the llms.txt line that points at it are
/// served too.
fn extension_gallery(env: &Env) -> Outcome {
    let mut visitor = Browser::new(env);
    let resp = visitor.get("/extensions")?;
    page(&resp)?;
    site_policy(&resp)?;
    if resp.header("set-cookie").is_some() {
        return Err("GET /extensions should set no cookie".into());
    }
    contains(&resp, "<title>Extensions · Aquamarine</title>")?;
    contains(&resp, "<h1>Extensions</h1>")?;
    contains(&resp, r#"href="/docs/extension-quickstart""#)?;
    let index = visitor.get("/extensions/index.json")?;
    let ids: Vec<String> = index
        .body
        .as_array()
        .ok_or("the index is not a list")?
        .iter()
        .filter_map(|e| e["id"].as_str().map(str::to_string))
        .collect();
    if ids.is_empty() {
        return Err("the served index lists nothing".into());
    }
    for id in &ids {
        contains(&resp, &format!(r#"<li class="gallery-item" id="{id}">"#))?;
        contains(&resp, &format!(r#"href="/app/start?install={id}""#))?;
    }
    contains(&visitor.get("/extensions/")?, "<h1>Extensions</h1>")?;

    let markdown = visitor.get("/extensions.md")?;
    status(&markdown, 200)?;
    if markdown.header("content-type") != Some("text/markdown; charset=utf-8") {
        return Err(format!(
            "/extensions.md: content-type {:?}",
            markdown.header("content-type")
        ));
    }
    contains(&markdown, "# Extensions\n")?;
    contains(&markdown, "/app/start?install=recipes\n")?;

    // Every link llms.txt gives on this server answers.
    let llms = visitor.get("/llms.txt")?;
    status(&llms, 200)?;
    contains(&llms, "/extensions.md): ")?;
    contains(&llms, "/docs/extension-quickstart.md): ")?;
    for link in body(&llms).split("](").skip(1) {
        let url = &link[..link.find(')').unwrap_or(link.len())];
        let Some(path) = url
            .split_once("://")
            .and_then(|(_, rest)| rest.find('/').map(|i| &rest[i..]))
        else {
            continue;
        };
        status(&visitor.get(path)?, 200)?;
    }
    Ok(())
}

/// A gallery install link opens the workspace's app on that extension in
/// Settings, still naming it; an id the app would refuse is dropped.
fn start_install(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account_id;

    let mut stranger = Browser::new(env);
    redirect_to(
        &stranger.get(&format!("/{account}/start?install=recipes"))?,
        "/session/new",
    )?;

    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    redirect_to(
        &kim.get(&format!("/{account}/start?install=recipes"))?,
        &format!("/{account}/app/settings/extensions/recipes?install=recipes"),
    )?;
    redirect_to(
        &kim.get(&format!("/{account}?install=word-count"))?,
        &format!("/{account}/app/settings/extensions/word-count?install=word-count"),
    )?;
    for bad in ["..%2Fx", "Recipes", "a%3Fb%3Dc", "x", "%23y"] {
        redirect_to(
            &kim.get(&format!("/{account}/start?install={bad}"))?,
            &format!("/{account}/app"),
        )?;
    }
    let (_, other_user, _, _) = env.identity("site", Some("Sam"))?;
    let other = env.account("Sam's workspace", other_user.ok_or("a user")?)?;
    redirect_to(
        &kim.get(&format!("/{other}/start?install=recipes"))?,
        "/accounts",
    )
}

const BOOT_ME: &str = r#"<script type="application/json" id="boot-me">"#;

/// The app page carries what `GET /me` answers, in a JSON tag a workspace
/// name cannot close or break. `site/web-app` owns the signed-out redirect
/// and the page's no-store.
fn web_app_boot_me(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account_id;
    let app = format!("/{account}/app");
    // Names that would end the tag, open a comment or end a script line.
    let name = "Kim </script><script>alert(1)</script> <!-- & \u{2028}\u{2029} </SCRIPT >";
    ws.patch(&format!("/accounts/{account}"), json!({ "name": name }))?
        .ok()?;

    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let resp = kim.get(&app)?;
    let html = body(&resp);
    if html.matches(BOOT_ME).count() != 1 {
        return Err(format!("{app}: expected one boot-me tag"));
    }
    let raw = html
        .split_once(BOOT_ME)
        .and_then(|(_, rest)| rest.split_once("</script>"))
        .map(|(json, _)| json)
        .ok_or("the boot-me tag does not end")?;
    if raw.contains(['<', '>', '\u{2028}', '\u{2029}']) {
        return Err(format!("the boot-me JSON is not escaped: {raw}"));
    }
    let mut tagged: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let mut asked = ws.get("/me")?.body;
    if tagged["account"]["name"] != json!(name) {
        return Err(format!(
            "the workspace name came back as {}",
            tagged["account"]["name"]
        ));
    }
    // The cursor is read when the page is made, so it is never ahead.
    let (Some(at_page), Some(now)) = (tagged["cursor"].as_i64(), asked["cursor"].as_i64()) else {
        return Err("no cursor".into());
    };
    if at_page > now {
        return Err(format!(
            "the page's cursor {at_page} is ahead of /me's {now}"
        ));
    }
    tagged["cursor"] = Value::Null;
    asked["cursor"] = Value::Null;
    if tagged != asked {
        return Err(format!(
            "the tag is not what /me answers:\n{tagged}\n{asked}"
        ));
    }
    Ok(())
}

/// The tags the server puts first in the build's `<head>`: the base the
/// build's relative asset paths resolve against, then the boot script.
const BOOT_SCRIPT: &str = r#"<head><base href="/client/"><script nonce=""#;

/// The server, token, workspace and person the boot script hands the client.
pub(super) fn boot(resp: &Resp) -> Result<Value, String> {
    let json = body(resp)
        .split_once(BOOT_SCRIPT)
        .and_then(|(_, rest)| rest.split_once("\n  var boot = "))
        .and_then(|(_, rest)| rest.split_once(";\n"))
        .map(|(json, _)| json)
        .ok_or_else(|| format!("{}: no boot script", resp.path))?;
    serde_json::from_str(json)
        .map_err(|e| format!("{}: the boot JSON does not parse: {e}", resp.path))
}

/// The web app's policy: the desktop app's with its relay script's hash,
/// plus the boot script's nonce.
fn web_app_policy(resp: &Resp) -> Outcome {
    let policy = resp
        .header("content-security-policy")
        .ok_or_else(|| format!("{}: no content security policy", resp.path))?;
    let nonce = body(resp)
        .split_once(BOOT_SCRIPT)
        .and_then(|(_, rest)| rest.split_once('"'))
        .map(|(nonce, _)| nonce)
        .ok_or_else(|| format!("{}: the boot script has no nonce", resp.path))?;
    let relay = include_str!("../../../../clients/app/src/extensions/relay.js");
    let relay = STANDARD.encode(Sha256::digest(relay.trim()));
    let expected = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob: 'sha256-{relay}' 'nonce-{nonce}'; worker-src 'self' blob:; \
         connect-src 'self' https:; img-src 'self' data: blob: http: https:; media-src 'self' blob:; \
         style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; \
         base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
    if policy == expected {
        Ok(())
    } else {
        Err(format!("{}: the policy is {policy:?}", resp.path))
    }
}

/// The page carries a device token, so no cache may keep it.
fn not_stored(resp: &Resp) -> Outcome {
    match resp.header("cache-control") {
        Some("no-store") => Ok(()),
        other => Err(format!("{}: cache-control is {other:?}", resp.path)),
    }
}

/// The "Web app" device tokens of `identity`.
fn web_app_tokens(env: &Env, identity: Uuid) -> Result<Vec<String>, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT coalesce(array_agg(token), '{}') FROM sessions \
             WHERE identity_id = $1 AND kind = 'device' AND name = 'Web app'",
        )
        .bind(identity),
    )
}

/// `/:account_id/app` and its deep links: a member gets the page with a
/// "Web app" device token of their own in its boot JSON, made once.
fn web_app(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account_id;
    let app = format!("/{account}/app");

    let mut stranger = Browser::new(env);
    redirect_to(
        &stranger.get(&format!("{app}/settings/ai"))?,
        "/session/new",
    )?;
    stranger
        .send("GET", &app, "application/json", None)?
        .refused(401, "unauthenticated")?;

    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let first = kim.get(&app)?;
    page(&first)?;
    web_app_policy(&first)?;
    not_stored(&first)?;
    let token = boot(&first)?["token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if token == ws.token {
        return Err("the page should hand over its own device token".into());
    }
    if web_app_tokens(env, ws.identity_id)? != [aquamarine_contract::token_digest(&token)] {
        return Err("expected one Web app session, stored as the token's digest".into());
    }
    let server = std::env::var("CONTRACT_BASE_URL").map_err(|e| e.to_string())?;
    let expected = json!({
        "server": server.trim_end_matches('/'),
        "token": token,
        "account": account.to_string(),
        "person": ws.user_id.to_string(),
    });
    if boot(&first)? != expected {
        return Err(format!(
            "{app}: the boot JSON is not the server, token, workspace and person"
        ));
    }
    if body(&first).matches(token.as_str()).count() != 1 {
        return Err(format!(
            "{app}: the token should appear only in the boot JSON"
        ));
    }

    // Deep links and reloads get the same page and the same device.
    let upper = account.to_string().to_uppercase();
    for path in [
        format!("{app}/"),
        format!("{app}/today"),
        format!("/{upper}/app/settings/integrations"),
    ] {
        let again = kim.get(&path)?;
        page(&again)?;
        web_app_policy(&again)?;
        not_stored(&again)?;
        if boot(&again)? != expected {
            return Err(format!(
                "{path}: a reload should reuse the Web app device and name the workspace by its id"
            ));
        }
    }
    if web_app_tokens(env, ws.identity_id)?.len() != 1 {
        return Err("a reload made a second Web app session".into());
    }
    // A reload after the device token lapsed hands it back working.
    env.exec(
        sqlx::query(
            "UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE token = $1",
        )
        .bind(aquamarine_contract::token_digest(&token)),
    )?;
    page(&kim.get(&app)?)?;
    env.call(
        "GET",
        "/tasks",
        Some(&token),
        Some(&account.to_string()),
        aquamarine_contract::Body::None,
    )?
    .ok()?;

    // Another signed-in session of the same person gets a token of its own,
    // and signing that session out ends the token it was handed.
    let mut laptop = Browser::new(env);
    let laptop_session = env.session(ws.identity_id, None, None)?;
    laptop.bearer = Some(laptop_session.clone());
    let theirs = boot(&laptop.get(&app)?)?["token"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    if theirs == token || web_app_tokens(env, ws.identity_id)?.len() != 2 {
        return Err("each signed-in session should get its own Web app token".into());
    }
    env.call(
        "DELETE",
        "/session",
        Some(&laptop_session),
        None,
        aquamarine_contract::Body::None,
    )?
    .status(204)?;
    env.call(
        "GET",
        "/me",
        Some(&theirs),
        None,
        aquamarine_contract::Body::None,
    )?
    .refused(401, "unauthenticated")?;

    // A scoped token cannot trade itself for the page's full token.
    let mut scoped = Browser::new(env);
    scoped.bearer = Some(env.session(ws.identity_id, Some(&["read:notes"]), None)?);
    status(&scoped.get(&app)?, 401)?;
    if web_app_tokens(env, ws.identity_id)?.len() != 1 {
        return Err("a scoped token was handed a Web app session".into());
    }

    let (_, other_user, _, _) = env.identity("site", Some("Sam"))?;
    let other = env.account("Sam's workspace", other_user.ok_or("a user")?)?;
    redirect_to(&kim.get(&format!("/{other}/app"))?, "/accounts")?;
    redirect_to(
        &kim.get(&format!("/{}/app/today", Uuid::new_v4()))?,
        "/accounts",
    )?;
    redirect_to(&kim.get("/not-a-workspace/app")?, "/accounts")?;
    redirect_to(&kim.get("/client/")?, "/accounts")?;
    redirect_to(&kim.get("/client")?, "/accounts")?;

    let (_, _, _, token) = env.identity("site", None)?;
    let mut new = Browser::new(env);
    new.bearer = Some(token);
    redirect_to(&new.get(&app)?, "/profile/new")
}

/// A build file outside `assets/` keeps its name across builds, so it is
/// never kept without asking: `no-cache` with a strong ETag that answers
/// 304, whatever the environment caches hashed files for.
fn client_root_revalidates(env: &Env) -> Outcome {
    const INDEX: &str = "/client/index.html";
    let first = env.call_out("GET", INDEX, &[("accept-encoding", "identity")], None)?;
    status(&first, 200)?;
    if first.header("cache-control") != Some("no-cache") {
        return Err(format!(
            "{INDEX}: cache-control is {:?}",
            first.header("cache-control")
        ));
    }
    let etag = first
        .header("etag")
        .ok_or(format!("{INDEX}: no etag"))?
        .to_string();
    if etag.starts_with("W/") || !etag.starts_with('"') {
        return Err(format!("{INDEX}: etag {etag} is not strong"));
    }
    for (if_none_match, want) in [
        (etag.clone(), 304),
        (format!("W/{etag}"), 304),
        (format!("\"stale\", {etag}"), 304),
        ("\"stale\"".to_string(), 200),
    ] {
        let resp = env.call_out(
            "GET",
            INDEX,
            &[
                ("accept-encoding", "identity"),
                ("if-none-match", &if_none_match),
            ],
            None,
        )?;
        if resp.status != want {
            return Err(format!(
                "if-none-match {if_none_match}: status {}, expected {want}",
                resp.status
            ));
        }
        if resp.header("cache-control") != Some("no-cache")
            || resp.header("etag") != Some(etag.as_str())
        {
            return Err(format!(
                "if-none-match {if_none_match}: cache-control {:?}, etag {:?}",
                resp.header("cache-control"),
                resp.header("etag")
            ));
        }
    }
    Ok(())
}

/// The web app's service worker lives under `/client` but answers for
/// `/:account_id/app` too, which needs leave for the scope "/"; no other
/// file of the build gets it.
fn service_worker_scope(env: &Env) -> Outcome {
    let sw = env.call_out("GET", "/client/sw.js", &[], None)?;
    status(&sw, 200)?;
    if sw.header("service-worker-allowed") != Some("/")
        || sw.header("content-type") != Some("text/javascript")
        || sw.header("cache-control") != Some("no-cache")
    {
        return Err(format!(
            "/client/sw.js: service-worker-allowed {:?}, content-type {:?}, cache-control {:?}",
            sw.header("service-worker-allowed"),
            sw.header("content-type"),
            sw.header("cache-control")
        ));
    }
    let index = env.call_out("GET", "/client/index.html", &[], None)?;
    match index.header("service-worker-allowed") {
        None => Ok(()),
        Some(v) => Err(format!("/client/index.html: service-worker-allowed {v:?}")),
    }
}

/// `/client`: the build's files, which the page's relative paths reach
/// through its base, served as Rails' public file server sends them in the
/// test environment.
fn web_app_assets(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let shell = kim.get(&format!("/{}/app", ws.account_id))?;
    page(&shell)?;
    let script = attrs(body(&shell), "src")
        .into_iter()
        .find(|src| src.starts_with("./assets/") && src.ends_with(".js"))
        .ok_or("the page loads no script from ./assets/")?;
    let js = format!("/client/{}", script.trim_start_matches("./"));

    let resp = env.call_out("GET", &js, &[], None)?;
    status(&resp, 200)?;
    let expected = [
        ("content-type", Some("text/javascript")),
        ("cache-control", Some("public, max-age=3600")),
    ];
    for (name, value) in expected {
        if resp.header(name) != value {
            return Err(format!("{js}: {name} is {:?}", resp.header(name)));
        }
    }
    let length = resp.header("content-length").and_then(|l| l.parse().ok());
    if length != Some(resp.bytes.len()) || resp.header("last-modified").is_none() {
        return Err(format!("{js}: no length or last-modified"));
    }
    status(
        &env.call_out("GET", "/client/assets/missing.js", &[], None)?,
        404,
    )
}
