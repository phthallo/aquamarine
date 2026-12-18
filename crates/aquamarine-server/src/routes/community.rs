//! The community extension index: `/extensions/*` serves the files in
//! `community/` (Rails' `public/extensions` links to it), the index, each
//! entry's manifest.json and main file, as Rails' static file server does,
//! with the CORS headers from `crate::cors`. The
//! folder is read from `AQUAMARINE_COMMUNITY_DIR` (default `community`) on
//! each request.
//!
//! `/extensions` is the gallery: a site page listing the index's entries,
//! with what each manifest asks for and a link that installs it through
//! `/app/start?install=<id>`. `/extensions.md` is its Markdown copy.
use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::PathBuf;

use axum::Router;
use axum::extract::Path;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde_json::Value;

use super::home::{FONT_PRELOAD, Section, SitePage, nonce, site_response};
use super::web_app::{content_type, public_cache_control, safe_path, send_file};
use crate::browser::{Browser, esc};
use crate::version::REPO;
use crate::{ApiError, AppState};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/extensions", get(gallery))
        .route("/extensions/", get(gallery))
        .route("/extensions.md", get(gallery_markdown))
        .route("/extensions/{*path}", get(file))
        .method_not_allowed_fallback(super::not_found)
}

fn dir() -> PathBuf {
    std::env::var("AQUAMARINE_COMMUNITY_DIR")
        .unwrap_or_else(|_| "community".into())
        .into()
}

/// `GET /extensions/*path`.
async fn file(Path(path): Path<String>, headers: HeaderMap) -> Response {
    let mut response = if safe_path(&path) {
        send_file(&dir().join(&path), &headers, content_type(&path)).await
    } else {
        ApiError::not_found().into_response()
    };
    let ok = response.status().is_success();
    // The index and manifests keep their addresses across versions, so a
    // cached copy would hide updates. The app asks for an entry's main file
    // at an address that changes with each version.
    let cache = if path.ends_with(".json") {
        Some("no-cache")
    } else {
        public_cache_control()
    };
    let out = response.headers_mut();
    if ok && let Some(cache) = cache {
        out.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    }
    response
}

/// An extension id as the app's manifest check allows it
/// (`^[a-z0-9][a-z0-9-]{1,63}$`), so an install link carries nothing else.
pub(super) fn valid_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    (2..=64).contains(&bytes.len())
        && bytes[0] != b'-'
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// One gallery entry: the index's fields and what its manifest asks for.
struct Entry {
    id: String,
    name: String,
    description: String,
    author: String,
    version: String,
    /// The folder under `/extensions/`, ending in `/`.
    folder: String,
    /// A PNG under `/extensions/`, from the index's optional `screenshot`.
    /// The site's policy loads images from this origin only.
    screenshot: Option<String>,
    scopes: Vec<String>,
    /// The labels of the scope question's options, when the person picks
    /// what it reaches.
    choices: Vec<String>,
    tools: Vec<String>,
    /// The manifest's `capture`: which captured entries the assistant
    /// stores in it. Empty when it takes none.
    capture: String,
}

fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn strings(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// An index entry's folder, ending in `/`, when it stays in the community
/// folder.
fn folder_of(raw: &Value) -> Option<String> {
    let url = text(raw, "url");
    let trimmed = url.trim_end_matches('/');
    safe_path(trimmed).then(|| format!("{trimmed}/"))
}

/// The entries of an index, each with its manifest when `manifest` finds
/// one. Entries the app would refuse are left out.
fn entries(index: &Value, manifest: impl Fn(&str) -> Option<Value>) -> Vec<Entry> {
    let Some(list) = index.as_array() else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|raw| {
            let id = text(raw, "id");
            let name = text(raw, "name");
            if !valid_id(&id) || name.is_empty() {
                return None;
            }
            let folder = folder_of(raw)?;
            let screenshot = Some(text(raw, "screenshot"))
                .filter(|s| safe_path(s) && s.to_ascii_lowercase().ends_with(".png"));
            let found = manifest(&folder).unwrap_or(Value::Null);
            let tool_prefix = id.replace('-', "_");
            Some(Entry {
                scopes: strings(&found, "scopes"),
                capture: text(&found, "capture"),
                choices: found
                    .pointer("/scopeChoices/options")
                    .and_then(Value::as_array)
                    .map(|options| options.iter().map(|o| text(o, "label")).collect())
                    .unwrap_or_default(),
                tools: found
                    .get("tools")
                    .and_then(Value::as_array)
                    .map(|tools| {
                        tools
                            .iter()
                            .map(|t| format!("{tool_prefix}_{}", text(t, "name")))
                            .collect()
                    })
                    .unwrap_or_default(),
                id,
                name,
                description: text(raw, "description"),
                author: text(raw, "author"),
                version: text(raw, "version"),
                folder,
                screenshot,
            })
        })
        .collect()
}

/// The index and manifests in the community folder, read on each request
/// like the files themselves. A missing or broken index lists nothing.
async fn load() -> Vec<Entry> {
    let root = dir();
    let Ok(bytes) = tokio::fs::read(root.join("index.json")).await else {
        return Vec::new();
    };
    let Ok(index) = serde_json::from_slice::<Value>(&bytes) else {
        return Vec::new();
    };
    let mut manifests = HashMap::new();
    for raw in index.as_array().map_or(&[][..], Vec::as_slice) {
        let Some(folder) = folder_of(raw) else {
            continue;
        };
        if let Ok(bytes) = tokio::fs::read(root.join(&folder).join("manifest.json")).await
            && let Ok(manifest) = serde_json::from_slice::<Value>(&bytes)
        {
            manifests.insert(folder, manifest);
        }
    }
    entries(&index, |folder| manifests.get(folder).cloned())
}

/// A scope as the app's permission prompt words it (`scopeLabel` in
/// `clients/app/src/screens/settings/extensions.tsx`).
fn scope_label(scope: &str, all: &[Entry]) -> String {
    let named = match scope {
        "read:settings" => Some("Read settings, devices, members and connections"),
        "write:settings" => Some("Change settings, devices, tokens, members and connections"),
        crate::auth::THEME_SCOPE => Some("Add saved themes"),
        "read:workspace" => Some("Read the workspace's name, layout and open page"),
        "write:workspace" => Some("Change the workspace's name and preferences"),
        _ => None,
    };
    if let Some(label) = named {
        return label.to_string();
    }
    let mut parts = scope.splitn(3, ':');
    let verb = if parts.next() == Some("write") {
        "Change"
    } else {
        "Read"
    };
    match (parts.next().unwrap_or_default(), parts.next()) {
        ("extensions", Some(id)) => {
            let name = all
                .iter()
                .find(|e| e.id == id)
                .map_or(id, |e| e.name.as_str());
            format!("{verb} {name}'s records")
        }
        ("extensions", None) => format!("{verb} every extension's records"),
        (family, _) => format!("{verb} {family}"),
    }
}

/// What the extension can reach, as one line.
fn reach(entry: &Entry, all: &[Entry]) -> String {
    if entry.scopes.is_empty() {
        return "Its own records only".to_string();
    }
    entry
        .scopes
        .iter()
        .map(|s| scope_label(s, all))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The scope question's options as "A, B or C".
fn choices(entry: &Entry) -> Option<String> {
    let (last, rest) = entry.choices.split_last()?;
    Some(if rest.is_empty() {
        last.clone()
    } else {
        format!("{} or {last}", rest.join(", "))
    })
}

fn install_path(id: &str) -> String {
    format!("/app/start?install={id}")
}

fn source_url(entry: &Entry) -> String {
    format!(
        "{REPO}/tree/main/community/{}",
        entry.folder.trim_end_matches('/')
    )
}

/// The gallery's `<main>`.
fn page(all: &[Entry]) -> String {
    let mut items = String::new();
    for entry in all {
        let name = esc(&entry.name);
        let mut facts = format!("<dt>Reaches</dt><dd>{}</dd>", esc(&reach(entry, all)));
        if let Some(choices) = choices(entry) {
            let _ = write!(facts, "<dt>You pick</dt><dd>{}</dd>", esc(&choices));
        }
        if !entry.tools.is_empty() {
            let tools: Vec<String> = entry
                .tools
                .iter()
                .map(|t| format!("<code>{}</code>", esc(t)))
                .collect();
            let _ = write!(facts, "<dt>MCP tools</dt><dd>{}</dd>", tools.join(", "));
        }
        if !entry.capture.is_empty() {
            let _ = write!(
                facts,
                "<dt>From capture</dt><dd>{}</dd>",
                esc(&entry.capture)
            );
        }
        let meta = [
            (!entry.version.is_empty()).then(|| format!("Version {}", esc(&entry.version))),
            (!entry.author.is_empty()).then(|| format!("by {}", esc(&entry.author))),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" · ");
        let shot = entry.screenshot.as_ref().map_or_else(String::new, |path| {
            format!(
                r#"
        <img class="gallery-shot" src="/extensions/{}" alt="{name} in Aquamarine" loading="lazy">"#,
                esc(path)
            )
        });
        let _ = write!(
            items,
            r#"
      <li class="gallery-item" id="{id}">
        <div class="gallery-text">
          <h2>{name}</h2>
          <p class="gallery-meta">{meta}</p>
          <p>{description}</p>
          <dl class="gallery-facts">{facts}</dl>
          <p class="gallery-actions"><a class="btn small" href="{install}" aria-label="Install {name}">Install</a><a href="{source}">Source</a></p>
        </div>{shot}
      </li>"#,
            id = esc(&entry.id),
            description = esc(&entry.description),
            install = esc(&install_path(&entry.id)),
            source = esc(&source_url(entry)),
        );
    }
    let list = if all.is_empty() {
        r#"<p class="gallery-empty">This server's index lists no extensions.</p>"#.to_string()
    } else {
        format!(
            r#"<ul class="gallery-list">{items}
    </ul>"#
        )
    };
    format!(
        r#"<main class="site-main gallery">
    <h1>Extensions</h1>
    <p class="gallery-lede">Tabs, widgets, commands and MCP tools for Aquamarine. <a href="/docs/extension-quickstart">Write your own</a></p>
    {list}
  </main>"#
    )
}

/// `GET /extensions`.
async fn gallery(mut b: Browser) -> Response {
    let body = page(&load().await);
    let head = format!(
        r#"{FONT_PRELOAD}
<link rel="alternate" type="text/markdown" href="/extensions.md">"#
    );
    let nonce = nonce();
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: Some("Extensions"),
            description: Some(
                "Extensions for Aquamarine: tabs, widgets, commands and MCP tools, with the access each one asks for.",
            ),
            head: &head,
            section: Section::Home,
            body: &body,
        },
    )
}

/// The gallery as Markdown, with links at the request's origin.
fn markdown(all: &[Entry], base_url: &str) -> String {
    let mut out = format!(
        "# Extensions\n\n\
         > The community extensions in this server's index. Open an entry's install link in a \
         browser signed in to {base_url} to install it, or install it from Settings → Extensions \
         in the app. To write one, follow {base_url}/docs/extension-quickstart.md.\n"
    );
    if all.is_empty() {
        out.push_str("\nThis server's index lists no extensions.\n");
    }
    for entry in all {
        let _ = write!(
            out,
            "\n## {}\n\n{}\n\n- Version: {}, by {}\n- Reaches: {}\n",
            entry.name,
            entry.description,
            entry.version,
            entry.author,
            reach(entry, all),
        );
        if let Some(choices) = choices(entry) {
            let _ = writeln!(out, "- You pick: {choices}");
        }
        if !entry.tools.is_empty() {
            let tools: Vec<String> = entry.tools.iter().map(|t| format!("`{t}`")).collect();
            let _ = writeln!(out, "- MCP tools: {}", tools.join(", "));
        }
        if !entry.capture.is_empty() {
            let _ = writeln!(out, "- From capture: {}", entry.capture);
        }
        let _ = write!(
            out,
            "- Install: {base_url}{}\n- Manifest: {base_url}/extensions/{}manifest.json\n- Source: {}\n",
            install_path(&entry.id),
            entry.folder,
            source_url(entry),
        );
    }
    out
}

/// `GET /extensions.md`.
async fn gallery_markdown(b: Browser) -> Response {
    let body = markdown(&load().await, &b.base_url());
    (
        [
            (header::CONTENT_TYPE, "text/markdown; charset=utf-8"),
            (header::CACHE_CONTROL, "max-age=0, private, must-revalidate"),
        ],
        body,
    )
        .into_response()
}

/// The gallery's section of `/llms.txt`.
pub(super) async fn llms_section(base_url: &str) -> String {
    let names: Vec<String> = load().await.into_iter().map(|e| e.name).collect();
    let listed = if names.is_empty() {
        String::new()
    } else {
        format!(" Lists {}.", names.join(", "))
    };
    format!(
        "\n## Extensions\n\n- [Extension gallery]({base_url}/extensions.md): the community \
         extensions, what each can reach, their MCP tools and install links.{listed}\n"
    )
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{entries, markdown, page, valid_id};

    fn index() -> Value {
        json!([
            { "id": "recipes", "name": "Recipes", "description": "Cook <well>.", "author": "Aquamarine",
              "version": "1.2.0", "url": "recipes/", "screenshot": "recipes/shot.png" },
            { "id": "personal", "name": "Personal", "description": "Notes.", "author": "A", "version": "2.0.0", "url": "personal" },
            { "id": "../etc", "name": "Bad", "url": "x/" },
            { "id": "away", "name": "Away", "url": "../away/" },
            { "id": "odd", "name": "Odd", "url": "odd/", "screenshot": "https://example.com/a.png" }
        ])
    }

    fn manifest(folder: &str) -> Option<Value> {
        match folder {
            "recipes/" => Some(
                json!({ "scopes": [], "tools": [{ "name": "import" }, { "name": "list" }],
                    "capture": "A <recipe> link." }),
            ),
            "personal/" => Some(json!({
                "scopes": ["read:notes", "write:notes"],
                "scopeChoices": { "options": [{ "label": "No other extensions" }, { "label": "People only" }] }
            })),
            "odd/" => Some(json!({ "scopes": ["read:workspace"] })),
            _ => None,
        }
    }

    #[test]
    fn the_index_gives_entries_with_what_their_manifests_ask_for() {
        let found = entries(&index(), manifest);
        let ids: Vec<&str> = found.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, ["recipes", "personal", "odd"]);
        assert_eq!(found[0].tools, ["recipes_import", "recipes_list"]);
        assert_eq!(found[0].screenshot.as_deref(), Some("recipes/shot.png"));
        assert_eq!(found[1].folder, "personal/");
        assert_eq!(found[2].screenshot, None);
        assert!(entries(&json!({ "not": "a list" }), manifest).is_empty());
    }

    #[test]
    fn the_page_escapes_the_index_and_links_each_install() {
        let found = entries(&index(), manifest);
        let html = page(&found);
        assert!(html.contains("<p>Cook &lt;well&gt;.</p>"));
        assert!(html.contains(
            r#"href="/app/start?install=recipes" aria-label="Install Recipes">Install</a>"#
        ));
        assert!(html.contains(
            r#"<img class="gallery-shot" src="/extensions/recipes/shot.png" alt="Recipes in Aquamarine""#
        ));
        assert_eq!(html.matches("<img").count(), 1);
        assert!(html.contains("<dd>Its own records only</dd>"));
        assert!(html.contains(
            "<dt>Reaches</dt><dd>Read notes, Change notes</dd><dt>You pick</dt><dd>No other extensions or People only</dd>"
        ));
        assert!(html.contains("<dd>Read the workspace&#39;s name, layout and open page</dd>"));
        assert!(html.contains("<code>recipes_import</code>, <code>recipes_list</code>"));
        assert!(html.contains("<dt>From capture</dt><dd>A &lt;recipe&gt; link.</dd>"));
        assert_eq!(html.matches("From capture").count(), 1);
        assert!(page(&[]).contains("This server's index lists no extensions."));
    }

    #[test]
    fn the_markdown_copy_uses_the_requests_origin() {
        let found = entries(&index(), manifest);
        let text = markdown(&found, "https://notes.example.com");
        assert!(text.starts_with("# Extensions\n\n> "));
        assert!(text.contains("\n## Recipes\n\nCook <well>.\n"));
        assert!(text.contains("- Install: https://notes.example.com/app/start?install=recipes\n"));
        assert!(
            text.contains(
                "- Manifest: https://notes.example.com/extensions/recipes/manifest.json\n"
            )
        );
        assert!(text.contains("- MCP tools: `recipes_import`, `recipes_list`\n"));
        assert!(text.contains("- From capture: A <recipe> link.\n"));
    }

    #[test]
    fn install_ids_are_the_apps_extension_ids() {
        for id in ["recipes", "word-count", "a1", "1a"] {
            assert!(valid_id(id), "{id}");
        }
        let long = "a".repeat(65);
        for id in [
            "",
            "a",
            "-x",
            "Recipes",
            "a/b",
            "a?b",
            "a#b",
            "a b",
            long.as_str(),
        ] {
            assert!(!valid_id(id), "{id}");
        }
    }
}
