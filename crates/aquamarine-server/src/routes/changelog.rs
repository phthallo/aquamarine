//! `GET /changelog` and its RSS feed `GET /changelog.rss`: every published
//! release, newest first, from the releases `/download` fetches. An entry is
//! the release's notes on GitHub (git-cliff's commit list, written by
//! .github/workflows/release.yml) under the optional hand-written
//! `docs/changelog/<version>.md`, which can be added after the release.
use std::borrow::Cow;

use axum::Router;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use comrak::nodes::NodeValue;
use comrak::{Arena, Options, format_html, parse_document};

use super::download::{Release, releases};
use super::home::{FONT_PRELOAD, Section, SitePage, nonce, site_response};
use crate::AppState;
use crate::browser::{Browser, esc};
use crate::embed::embedded_str;
use crate::version::REPO;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/changelog", get(show))
        .route("/changelog.rss", get(feed))
        .method_not_allowed_fallback(super::not_found)
}

type Text = fn() -> Cow<'static, str>;

/// `docs/changelog/<version>.md` by version, the tag without its `v`.
/// Release builds compile them in, so each file needs a line here.
const NOTES: &[(&str, Text)] = &[("0.1.9", || embedded_str!("../../docs/changelog/0.1.9.md"))];

fn notes(tag: &str) -> Option<Cow<'static, str>> {
    let version = tag.trim_start_matches('v');
    NOTES
        .iter()
        .find(|(v, _)| *v == version)
        .map(|(_, text)| text())
}

/// Markdown from GitHub or `docs/changelog` as HTML. Raw HTML and unsafe
/// link schemes are dropped. Headings start at `h3`, under the version's
/// `h2`.
fn markdown(source: &str) -> String {
    let mut options = Options::default();
    options.extension.strikethrough = true;
    options.extension.table = true;
    options.extension.autolink = true;
    let arena = Arena::new();
    let root = parse_document(&arena, source, &options);
    for node in root.descendants() {
        if let NodeValue::Heading(ref mut heading) = node.data_mut().value {
            heading.level = heading.level.max(3);
        }
    }
    let mut html = String::new();
    format_html(root, &options, &mut html).expect("writing to a String");
    html
}

/// The notes file, then GitHub's text.
fn entry_html(release: &Release) -> String {
    let mut html = notes(&release.tag)
        .map(|text| markdown(&text))
        .unwrap_or_default();
    html.push_str(&markdown(&release.body));
    html
}

/// "Version 0.2.0", as `/download` names it.
fn title(release: &Release) -> String {
    format!("Version {}", release.tag.trim_start_matches('v'))
}

const STYLE: &str = r#"<style>
.changelog { padding-top: 40px; }
.changelog-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; }
.changelog-entry + .changelog-entry { margin-top: 40px; border-top: 1px solid var(--line); }
.changelog-entry h2 { margin-bottom: 4px; }
.changelog-meta { margin: 0 0 16px; font-size: 14px; color: var(--ink-2); }
.changelog ul { list-style: disc; padding-left: 20px; }
.changelog li { margin: 4px 0; }
</style>"#;

/// `GET /changelog`.
async fn show(mut b: Browser) -> Response {
    let releases = releases().await;
    let nonce = nonce();
    let head = format!(
        r#"{FONT_PRELOAD}
<link rel="alternate" type="application/rss+xml" title="Aquamarine changelog" href="/changelog.rss">
{STYLE}"#
    );
    let body = render(releases.as_deref().map(Vec::as_slice));
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: Some("Changelog"),
            description: Some("What changed in each Aquamarine release."),
            head: &head,
            section: Section::Changelog,
            body: &body,
        },
    )
}

/// `releases` is `None` while GitHub has never answered.
fn render(releases: Option<&[Release]>) -> String {
    let mut body = String::from(
        r#"<main class="site-main changelog">
  <div class="docs-body">
    <div class="changelog-head">
      <h1>Changelog</h1>
      <a href="/changelog.rss">RSS feed</a>
    </div>"#,
    );
    match releases {
        Some([]) => body.push_str(&format!(
            r#"
    <p class="changelog-meta">No releases yet. <a href="{REPO}/releases">Watch releases on GitHub</a></p>"#
        )),
        None => body.push_str(&format!(
            r#"
    <p class="changelog-meta">GitHub didn't answer. <a href="{REPO}/releases">See releases on GitHub</a></p>"#
        )),
        Some(list) => {
            for release in list {
                let tag = esc(&release.tag);
                // As `/download` writes it: "10 December 2026 (pre-release)".
                let date = release.published.map(|at| at.format("%-d %B %Y").to_string());
                let pre = release.prerelease.then_some("(pre-release)");
                let when = [date.as_deref(), pre].into_iter().flatten().collect::<Vec<_>>();
                let mut meta = Vec::new();
                if !when.is_empty() {
                    meta.push(when.join(" "));
                }
                meta.push(format!(r#"<a href="{REPO}/releases/tag/{tag}">Files</a>"#));
                body.push_str(&format!(
                    r#"
    <section class="changelog-entry" aria-labelledby="{tag}">
      <h2 id="{tag}">{title}</h2>
      <p class="changelog-meta">{meta}</p>
{html}
    </section>"#,
                    title = esc(&title(release)),
                    meta = meta.join(" · "),
                    html = entry_html(release),
                ));
            }
        }
    }
    body.push_str("\n  </div>\n</main>");
    body
}

/// `GET /changelog.rss`: RSS 2.0, one item per release, with the entry's
/// HTML escaped in its description.
async fn feed() -> Response {
    let releases = releases().await;
    let body = rss(
        &crate::site::origin(),
        releases.as_deref().map_or(&[], Vec::as_slice),
    );
    (
        [
            (header::CONTENT_TYPE, "application/rss+xml; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=600"),
        ],
        body,
    )
        .into_response()
}

fn rss(origin: &str, releases: &[Release]) -> String {
    let origin = esc(origin);
    let mut items = String::new();
    for release in releases {
        let tag = esc(&release.tag);
        let date = release
            .published
            .map(|at| format!("\n      <pubDate>{}</pubDate>", at.to_rfc2822()))
            .unwrap_or_default();
        items.push_str(&format!(
            r#"
    <item>
      <title>Aquamarine {version}</title>
      <link>{origin}/changelog#{tag}</link>
      <guid isPermaLink="true">{REPO}/releases/tag/{tag}</guid>{date}
      <description>{description}</description>
    </item>"#,
            version = esc(release.tag.trim_start_matches('v')),
            description = esc(&entry_html(release)),
        ));
    }
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>Aquamarine changelog</title>
    <link>{origin}/changelog</link>
    <description>What changed in each Aquamarine release.</description>
    <language>en</language>
    <atom:link href="{origin}/changelog.rss" rel="self" type="application/rss+xml"/>{items}
  </channel>
</rss>
"#
    )
}

#[cfg(test)]
mod tests {
    use chrono::{TimeZone, Utc};

    use super::*;

    fn release(tag: &str, body: &str) -> Release {
        Release {
            tag: tag.into(),
            prerelease: false,
            published: Utc.with_ymd_and_hms(2026, 12, 18, 4, 57, 31).single(),
            body: body.into(),
            sizes: Default::default(),
        }
    }

    #[test]
    fn an_entry_puts_the_notes_file_above_the_commit_list() {
        let page = render(Some(&[release(
            "v0.1.9",
            "### Fixes\n\n- **app:** Keep canvas pen strokes (4e8ebc3)",
        )]));
        assert!(page.contains(r#"<h2 id="v0.1.9">Version 0.1.9</h2>"#));
        assert!(page.contains(&format!(
            r#"<p class="changelog-meta">18 December 2026 · <a href="{REPO}/releases/tag/v0.1.9">Files</a></p>"#
        )));
        let notes = page.find("Supernote ink only while writing").unwrap();
        let fixes = page.find("<h3>Fixes</h3>").unwrap();
        assert!(notes < fixes);
        assert!(page.contains("<strong>app:</strong> Keep canvas pen strokes (4e8ebc3)"));
    }

    #[test]
    fn a_pre_release_says_so_beside_its_date() {
        let mut pre = release("v0.2.0-rc.1", "");
        pre.prerelease = true;
        assert!(
            render(Some(&[pre.clone()]))
                .contains(r#"<p class="changelog-meta">18 December 2026 (pre-release) · <a href="#)
        );
        pre.published = None;
        assert!(
            render(Some(&[pre])).contains(r#"<p class="changelog-meta">(pre-release) · <a href="#)
        );
    }

    #[test]
    fn release_text_cannot_add_markup_scripts_or_script_links() {
        let body = "# Big\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))";
        let page = render(Some(&[release("v9.0.0", body)]));
        assert!(!page.contains("<script"));
        assert!(!page.contains("<img"));
        assert!(!page.contains("javascript:"));
        assert!(page.contains("<h3>Big</h3>"));
        assert!(!page.contains("<h1>Big"));

        let feed = rss("https://example.org", &[release("v9.0.0", body)]);
        assert!(!feed.contains("<script") && !feed.contains("javascript:"));
        assert!(feed.contains("&lt;h3&gt;Big&lt;/h3&gt;"));
    }

    #[test]
    fn with_no_releases_the_page_and_feed_say_so_and_stay_valid() {
        assert!(render(Some(&[])).contains("No releases yet."));
        assert!(render(None).contains("GitHub didn't answer."));
        let feed = rss("https://example.org", &[]);
        assert!(feed.starts_with(r#"<?xml version="1.0" encoding="UTF-8"?>"#));
        assert!(feed.contains("<link>https://example.org/changelog</link>"));
        assert!(!feed.contains("<item>"));
        assert!(feed.trim_end().ends_with("</rss>"));
    }

    /// Release builds embed only the files listed in [`NOTES`].
    #[test]
    fn every_notes_file_is_listed_and_not_empty() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/changelog");
        let mut files: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        files.sort();
        let mut listed: Vec<String> = NOTES.iter().map(|(v, _)| format!("{v}.md")).collect();
        listed.sort();
        assert_eq!(files, listed);
        for (version, text) in NOTES {
            assert!(!text().trim().is_empty(), "{version}.md is empty");
        }
    }
}
