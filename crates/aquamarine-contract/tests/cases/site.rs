//! The public home and docs pages and the workspace start redirects,
//! outside the API. Pages are compared by status, headers, the title, the
//! `h1` and links, not by markup.
use std::collections::HashMap;

use aquamarine_contract::{Env, Outcome, Resp};
use uuid::Uuid;

use super::signin::{Browser, page, redirect_to, status};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("site/home", home),
    case("site/docs", docs),
    case("site/start", start),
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

    let ws = env.workspace()?;
    let mut kim = Browser::new(env);
    kim.bearer = Some(ws.token.clone());
    let resp = kim.get("/")?;
    page(&resp)?;
    contains(&resp, r#"href="/accounts">Open app"#)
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
