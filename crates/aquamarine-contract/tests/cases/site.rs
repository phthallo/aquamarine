//! The public home and docs pages, the workspace start redirects and the
//! web app shell, outside the API. Pages are compared by status, headers,
//! the title, the `h1` and links, not by markup.
//!
//! The web app cases need the server started with
//! `AQUAMARINE_WEB_CLIENT=slint` and a Slint build in `clients/web/dist`;
//! `site/web-app` also needs the Slack client id of the integrations cases.
use std::collections::HashMap;

use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::integrations::{Jar, browse, redirects_to_path, start as start_oauth};
use super::signin::{Browser, USER_AGENT, page, redirect_to, status};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("site/home", home),
    case("site/docs", docs),
    case("site/start", start),
    case("site/web-app", web_app),
    case("site/web-app-assets", web_app_assets),
];

/// Each docs page: its path, `<title>` text and `h1`.
const DOCS: &[(&str, &str, &str)] = &[
    ("/docs", "Docs", "Docs"),
    ("/docs/api", "REST API", "REST API"),
    ("/docs/mcp", "MCP server", "MCP server"),
    ("/docs/publishing", "Publishing", "Publishing"),
    ("/docs/self-hosting", "Self-hosting", "Self-hosting"),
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

/// `SiteController`'s policy, whose script nonce is the page's.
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
        "default-src 'self'; script-src 'self' 'nonce-{nonce}'; style-src 'self' 'unsafe-inline'; \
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
    contains(&resp, "Plan everything, then <mark>get it done</mark></h1>")?;
    contains(&resp, r#"href="/session/new">Sign in"#)?;
    linked_files(&mut visitor, &resp)?;
    let sign_in = visitor.get("/session/new")?;
    linked_files(&mut visitor, &sign_in)?;

    let ws = env.workspace()?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let resp = kim.get("/")?;
    page(&resp)?;
    contains(&resp, r#"href="/accounts">Open app"#)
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
    if !links.iter().any(|link| link.ends_with(".css")) {
        return Err(format!("{}: the page links no stylesheet", resp.path));
    }
    for link in links {
        let file = visitor.get(link)?;
        status(&file, 200)?;
        let expected = match link.rsplit_once('.').map(|(_, ext)| ext) {
            Some("css") => "text/css",
            Some("js") => "text/javascript",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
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
    status(&visitor.get("/docs/nope")?, 404)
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

    let (_, _, _, token) = env.identity("site", None)?;
    let mut new = Browser::new(env);
    new.bearer = Some(token);
    redirect_to(&new.get(&format!("/{account}/start"))?, "/profile/new")
}

/// The JSON the server puts in the page for the client. The build's page
/// names the tag in a comment above it, so the last one is the server's.
fn boot(resp: &Resp) -> Result<Value, String> {
    serde_json::from_str(boot_text(resp)?)
        .map_err(|e| format!("{}: the boot JSON does not parse: {e}", resp.path))
}

/// [`boot`] as the page carries it.
fn boot_text(resp: &Resp) -> Result<&str, String> {
    body(resp)
        .rsplit_once(r#"<script type="application/json" id="boot">"#)
        .and_then(|(_, rest)| rest.split_once("</script>"))
        .map(|(json, _)| json)
        .ok_or_else(|| format!("{}: no boot JSON", resp.path))
}

/// The flash of an OAuth callback that lands in the web app goes into the
/// boot JSON, and the next load no longer has it.
fn web_app_flash(ws: &Workspace) -> Outcome {
    let mut jar = Jar::default();
    let state = start_oauth(ws, &mut jar)?;
    let declined = browse(
        ws,
        &mut jar,
        &format!("/integrations/slack/callback?error=access_denied&state={state}"),
    )?;
    let app = format!("/{}/app", ws.account_id);
    redirects_to_path(&declined, &app)?;
    let bearer = format!("Bearer {}", ws.token);
    let mut load = || -> Result<Resp, String> {
        let cookies = jar.header();
        let resp = ws.env.call_out(
            "GET",
            &app,
            &[
                ("User-Agent", USER_AGENT),
                ("Accept", "text/html"),
                ("Authorization", &bearer),
                ("Cookie", &cookies),
            ],
            None,
        )?;
        jar.keep(&resp);
        page(&resp)?;
        Ok(resp)
    };
    let landed = load()?;
    let flash = r#","flash":[{"kind":"alert","message":"Slack declined the connection."}]}"#;
    if !boot_text(&landed)?.ends_with(flash) {
        return Err(format!(
            "{app}: the boot JSON should end with the callback's flash, {flash}"
        ));
    }
    if boot(&load()?)?.get("flash").is_some() {
        return Err(format!("{app}: a reload should not show the flash again"));
    }
    Ok(())
}

/// The web app's policy: its script nonce is the module script's and its
/// style hashes are the page's `<style>` blocks.
fn web_app_policy(resp: &Resp) -> Outcome {
    let policy = resp
        .header("content-security-policy")
        .ok_or_else(|| format!("{}: no content security policy", resp.path))?;
    let nonce = body(resp)
        .split_once(r#"<script type="module" nonce=""#)
        .and_then(|(_, rest)| rest.split_once('"'))
        .map(|(nonce, _)| nonce)
        .ok_or_else(|| format!("{}: the module script has no nonce", resp.path))?;
    let styles: String = body(resp)
        .split("<style>")
        .skip(1)
        .filter_map(|rest| rest.split_once("</style>"))
        .map(|(css, _)| format!(" 'sha256-{}'", STANDARD.encode(Sha256::digest(css))))
        .collect();
    let expected = format!(
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-{nonce}'; connect-src 'self'; \
         img-src 'self' data: blob:; style-src 'self'{styles}; font-src 'self'; object-src 'none'; \
         base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
    if policy == expected {
        Ok(())
    } else {
        Err(format!("{}: the policy is {policy:?}", resp.path))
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
    if first.header("cache-control") != Some("no-store") {
        return Err(format!(
            "{app}: cache-control is {:?}",
            first.header("cache-control")
        ));
    }
    web_app_policy(&first)?;
    let tokens = web_app_tokens(env, ws.identity_id)?;
    let [token] = tokens.as_slice() else {
        return Err(format!(
            "expected one Web app session, found {}",
            tokens.len()
        ));
    };
    if *token == ws.token {
        return Err("the page should hand over its own device token".into());
    }
    let server = std::env::var("CONTRACT_BASE_URL").map_err(|e| e.to_string())?;
    let expected = json!({
        "server": server.trim_end_matches('/'),
        "token": token,
        "account": account.to_string(),
    });
    if boot(&first)? != expected {
        return Err(format!(
            "{app}: the boot JSON is not the server, token and workspace"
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
        format!("{app}/today"),
        format!("/{upper}/app/settings/integrations"),
    ] {
        let again = kim.get(&path)?;
        page(&again)?;
        web_app_policy(&again)?;
        if boot(&again)? != expected {
            return Err(format!(
                "{path}: a reload should reuse the Web app device and name the workspace by its id"
            ));
        }
    }
    if web_app_tokens(env, ws.identity_id)?.len() != 1 {
        return Err("a reload made a second Web app session".into());
    }

    let (_, other_user, _, _) = env.identity("site", Some("Sam"))?;
    let other = env.account("Sam's workspace", other_user.ok_or("a user")?)?;
    redirect_to(&kim.get(&format!("/{other}/app"))?, "/accounts")?;
    redirect_to(
        &kim.get(&format!("/{}/app/today", Uuid::new_v4()))?,
        "/accounts",
    )?;
    redirect_to(&kim.get("/not-a-workspace/app")?, "/accounts")?;

    let (_, _, _, token) = env.identity("site", None)?;
    let mut new = Browser::new(env);
    new.bearer = Some(token);
    redirect_to(&new.get(&app)?, "/profile/new")?;

    web_app_flash(&ws)
}

/// `/app-assets`: the build's hashed files, as their brotli copy when the
/// browser takes it, cached for a year.
fn web_app_assets(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let shell = kim.get(&format!("/{}/app", ws.account_id))?;
    page(&shell)?;
    let wasm = attrs(body(&shell), "href")
        .into_iter()
        .find(|href| href.starts_with("/app-assets/") && href.ends_with("/aquamarine_web_bg.wasm"))
        .ok_or("the page preloads no wasm module")?
        .to_string();
    let dir = wasm.trim_end_matches("aquamarine_web_bg.wasm");

    let fetch = |path: &str, encoding: &str| {
        env.call_out("GET", path, &[("Accept-Encoding", encoding)], None)
    };
    let served = |resp: &Resp, content_type: &str, encoding: Option<&str>| -> Outcome {
        status(resp, 200)?;
        let expected = [
            ("content-type", Some(content_type)),
            ("content-encoding", encoding),
            ("cache-control", Some("public, max-age=31556952, immutable")),
            ("vary", Some("accept-encoding")),
        ];
        for (name, value) in expected {
            if resp.header(name) != value {
                return Err(format!("{}: {name} is {:?}", resp.path, resp.header(name)));
            }
        }
        let length = resp.header("content-length").and_then(|l| l.parse().ok());
        if length != Some(resp.bytes.len()) || resp.header("last-modified").is_none() {
            return Err(format!("{}: no length or last-modified", resp.path));
        }
        Ok(())
    };
    served(&fetch(&wasm, "br, gzip")?, "application/wasm", Some("br"))?;
    let js = format!("{dir}aquamarine_web.js");
    served(
        &fetch(&js, "gzip, deflate, br")?,
        "text/javascript",
        Some("br"),
    )?;
    let font = format!("{dir}inter-italic-latin.ttf");
    served(&fetch(&font, "identity")?, "font/ttf", None)?;
    status(&fetch(&format!("{dir}missing.wasm"), "br")?, 404)?;
    status(&fetch("/app-assets/missing", "")?, 404)
}
