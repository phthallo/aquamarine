//! `GET /download`: the desktop app, the Android app, the browser extension
//! and the server files of the latest GitHub release. Every link uses the
//! release's fixed file names under `releases/latest/download/`; the API
//! adds only the version, the date and the sizes. With no release known,
//! the page offers the web app and no files, since those links would all
//! be 404s.
use std::collections::HashMap;
use std::time::{Duration, Instant};

use axum::Router;
use axum::response::Response;
use axum::routing::get;
use chrono::NaiveDate;
use serde_json::Value;
use tokio::sync::Mutex;

use super::home::{FONT_PRELOAD, Section, SitePage, WEB_LABEL, nonce, site_response};
use super::site_assets::versioned;
use crate::AppState;
use crate::browser::{Browser, esc};
use crate::embed::embedded_str;
use crate::version::REPO;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/download", get(show))
        .method_not_allowed_fallback(super::not_found)
}

/// Unauthenticated GitHub API calls are limited to 60 an hour per address,
/// so a failure or a missing release is kept as long as a release is.
const CACHE_FOR: Duration = Duration::from_secs(10 * 60);

const APPIMAGE: &str = "Aquamarine_x86_64.AppImage";
const DEB: &str = "aquamarine_amd64.deb";
const RPM: &str = "aquamarine.x86_64.rpm";
const EXTENSION: &str = "aquamarine-extension.zip";
const APK: &str = "Aquamarine_arm64.apk";

/// The table of app builds: system and fixed file name. `None` is not built.
const BUILDS: &[(&str, Option<&str>)] = &[
    ("Linux, any distribution", Some(APPIMAGE)),
    ("Debian, Ubuntu", Some(DEB)),
    ("Fedora, openSUSE", Some(RPM)),
    ("Android, 64-bit ARM", Some(APK)),
    ("macOS", None),
    ("Windows", None),
    ("Browser extension", Some(EXTENSION)),
];

const SERVER: &[(&str, &str)] = &[
    ("Server", "aquamarine-server-linux-x86_64"),
    ("Web app", "aquamarine-web.tar.gz"),
    ("Workflow runner", "aquamarine-runner-linux-x86_64"),
    ("Community extensions", "aquamarine-community.tar.gz"),
    ("Checksums", "SHA256SUMS"),
];

/// What the page shows of a published release.
#[derive(Clone, Debug, PartialEq)]
struct Release {
    tag: String,
    published: Option<NaiveDate>,
    /// Sizes in bytes of the fixed-name files it has.
    sizes: HashMap<&'static str, u64>,
}

static CACHE: Mutex<Option<(Instant, Option<Release>)>> = Mutex::const_new(None);

/// `GET /download`.
async fn show(mut b: Browser) -> Response {
    let release = latest().await;
    let nonce = nonce();
    let head = format!(
        r#"{FONT_PRELOAD}
<link rel="stylesheet" href="{css}" />
<script src="{js}" defer="defer" nonce="{nonce}"></script>"#,
        css = versioned("/assets/download.css"),
        js = versioned("/assets/download.js"),
    );
    let body = render(release.as_ref(), b.signed_in.is_some());
    site_response(
        &mut b,
        &nonce,
        &SitePage {
            title: Some("Download"),
            description: Some(
                "Download Aquamarine for Linux and Android, the browser extension and the server.",
            ),
            head: &head,
            section: Section::Download,
            body: &body,
        },
    )
}

/// The latest release, from the cache when it is fresh. The lock is held
/// through the fetch, so a burst of visitors makes one request.
async fn latest() -> Option<Release> {
    let mut cached = CACHE.lock().await;
    if let Some((at, release)) = cached.as_ref()
        && at.elapsed() < CACHE_FOR
    {
        return release.clone();
    }
    // When GitHub can't answer, the last release known stays up rather than
    // the page switching to "no release" until the next check.
    let release = match fetch().await {
        Some(release) => release,
        None => cached.as_ref().and_then(|(_, r)| r.clone()),
    };
    *cached = Some((Instant::now(), release.clone()));
    release
}

/// The tag of the latest release and whether it has the Android APK, for
/// the home page.
pub async fn latest_version() -> Option<(String, bool)> {
    latest().await.map(|r| {
        let apk = r.sizes.contains_key(APK);
        (r.tag, apk)
    })
}

/// The APK's download link, for the home page.
pub fn apk_link() -> String {
    link(APK)
}

/// `AQUAMARINE_GITHUB_API_URL` replaces `https://api.github.com`, for
/// checking the page with GitHub out of reach.
fn latest_url() -> String {
    let base = std::env::var("AQUAMARINE_GITHUB_API_URL")
        .unwrap_or_else(|_| "https://api.github.com".into());
    let repo = REPO.trim_start_matches("https://github.com/");
    format!(
        "{}/repos/{repo}/releases/latest",
        base.trim_end_matches('/')
    )
}

/// The page waits on this, so the timeouts are short. `None` means GitHub
/// gave no answer; `Some(None)` that there is no release.
async fn fetch() -> Option<Option<Release>> {
    let url = latest_url();
    let answer = tokio::task::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(3)))
            .timeout_global(Some(Duration::from_secs(5)))
            .build()
            .into();
        let mut response = agent
            .get(&url)
            .header("Accept", "application/vnd.github+json")
            .header("User-Agent", "aquamarine-server")
            .call()?;
        let status = response.status();
        if status == 404 {
            return Ok(Some(None));
        }
        if !status.is_success() {
            return Ok(None);
        }
        response.body_mut().read_to_string().map(|t| Some(Some(t)))
    })
    .await;
    match answer {
        Ok(Ok(Some(Some(text)))) => Some(parse(&text)),
        Ok(Ok(Some(None))) => Some(None),
        Ok(Ok(None)) => None,
        Ok(Err(error)) => {
            tracing::warn!(%error, "fetching the latest release");
            None
        }
        Err(error) => {
            tracing::warn!(%error, "fetching the latest release");
            None
        }
    }
}

/// The parts of GitHub's release JSON the page shows. Its URLs are never
/// used: the links are built from [`REPO`] and the fixed names.
fn parse(text: &str) -> Option<Release> {
    let release: Value = serde_json::from_str(text).ok()?;
    let tag = release.get("tag_name")?.as_str()?;
    if !plain_tag(tag) {
        return None;
    }
    let published = release
        .get("published_at")
        .and_then(Value::as_str)
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
        .map(|at| at.date_naive());
    let known = BUILDS
        .iter()
        .filter_map(|(_, file)| *file)
        .chain(SERVER.iter().map(|(_, file)| *file));
    let assets = release.get("assets").and_then(Value::as_array);
    let sizes = known
        .filter_map(|file| {
            let asset = assets?
                .iter()
                .find(|a| a.get("name").and_then(Value::as_str) == Some(file))?;
            Some((file, asset.get("size")?.as_u64()?))
        })
        .collect();
    Some(Release {
        tag: tag.to_string(),
        published,
        sizes,
    })
}

/// A tag safe to put in a URL path as it is, such as `v0.2.0-rc.1`.
fn plain_tag(tag: &str) -> bool {
    tag.len() <= 64
        && tag.starts_with('v')
        && tag
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b".-_+".contains(&c))
}

fn link(file: &str) -> String {
    format!("{REPO}/releases/latest/download/{file}")
}

/// 92 MB, 4.2 MB, 880 KB.
fn size(bytes: u64) -> String {
    const MB: f64 = 1_000_000.0;
    let mb = bytes as f64 / MB;
    if mb >= 10.0 {
        format!("{mb:.0} MB")
    } else if mb >= 1.0 {
        format!("{mb:.1} MB")
    } else {
        format!("{} KB", bytes.div_ceil(1000))
    }
}

/// What every system's block shows while no release is published.
const NO_RELEASE: &str = r#"        <p class="dl-meta">No desktop release yet.</p>
        <div class="dl-btns"><a class="btn-primary big" href="{web_path}">{web_label}</a></div>
        <p class="dl-note"><a href="{repo}/releases">Watch releases on GitHub</a> · <a href="/docs/self-hosting">Host your own</a></p>"#;

/// Keeps the text between each `<!-- name -->` and `<!-- /name -->` pair
/// when `keep` is set, and drops it otherwise.
fn parts(html: &str, name: &str, keep: bool) -> String {
    let open = format!("<!-- {name} -->\n");
    let close = format!("<!-- /{name} -->\n");
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find(&open) {
        let inner = &rest[start + open.len()..];
        let end = inner
            .find(&close)
            .unwrap_or_else(|| panic!("unclosed {name} part in download.html"));
        out.push_str(&rest[..start]);
        if keep {
            out.push_str(&inner[..end]);
        }
        rest = &inner[end + close.len()..];
    }
    out.push_str(rest);
    out
}

fn render(release: Option<&Release>, signed_in: bool) -> String {
    let web_path = if signed_in {
        "/accounts"
    } else {
        "/session/new"
    };
    let template = embedded_str!("src/routes/download.html");
    // Releases made before the Android build have no APK.
    let apk = release.is_some_and(|r| r.sizes.contains_key(APK));
    let template = parts(template.trim_end(), "apk", apk);
    let mut body = parts(&template, "release", release.is_some())
        .replace(
            "{no_release}",
            if release.is_some() { "" } else { NO_RELEASE },
        )
        .replace("{repo}", REPO)
        .replace("{web_label}", WEB_LABEL)
        .replace("{web_path}", web_path);
    if let Some(r) = release {
        let version = esc(r.tag.trim_start_matches('v'));
        let date = r
            .published
            .map(|d| format!(", released {}", d.format("%-d %B %Y")))
            .unwrap_or_default();
        let meta = format!(
            r#"Version {version}{date} · <a href="{REPO}/releases/tag/{}">What's new</a>"#,
            esc(&r.tag)
        );
        let row = |system: &str, file: Option<&str>| match file {
            Some(file) => format!(
                r#"
          <tr><td>{system}</td><td><a class="dl-file" href="{}">{file}</a></td><td class="dl-size">{}</td></tr>"#,
                link(file),
                r.sizes.get(file).map(|&b| size(b)).unwrap_or_default()
            ),
            None => format!(
                r#"
          <tr class="dl-off"><td>{system}</td><td>Not built yet</td><td class="dl-size"></td></tr>"#
            ),
        };
        let build_rows: String = BUILDS
            .iter()
            .map(|&(s, f)| row(s, f.filter(|&f| f != APK || apk)))
            .collect();
        let server_rows: String = SERVER.iter().map(|&(s, f)| row(s, Some(f))).collect();
        // The release's text goes in last, so no placeholder can match it.
        for (placeholder, value) in [
            ("{appimage}", link(APPIMAGE)),
            ("{deb}", link(DEB)),
            ("{rpm}", link(RPM)),
            ("{extension}", link(EXTENSION)),
            ("{apk}", link(APK)),
            ("{build_rows}", build_rows),
            ("{server_rows}", server_rows),
            ("{meta}", meta),
        ] {
            body = body.replace(placeholder, &value);
        }
    }
    body
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::body::Body;
    use axum::http::{Request, StatusCode, header};
    use serde_json::json;
    use tower_service::Service;

    use super::*;

    #[test]
    fn a_release_gives_its_version_date_and_the_sizes_of_known_files() {
        let text = json!({
            "tag_name": "v0.2.0",
            "html_url": "javascript:alert(1)",
            "published_at": "2026-12-10T04:05:06Z",
            "assets": [
                { "name": "Aquamarine_x86_64.AppImage", "size": 92_400_000,
                  "browser_download_url": "https://evil.example/x" },
                { "name": "aquamarine_amd64.deb", "size": 14_200_000 },
                { "name": "aquamarine-extension.zip", "size": 880_100 },
                { "name": "Aquamarine_arm64.apk", "size": 31_500_000 },
                { "name": "Aquamarine_0.2.0_x86_64.AppImage", "size": 92_400_000 },
                { "name": "SHA256SUMS", "size": "lots" }
            ]
        })
        .to_string();
        let release = parse(&text).unwrap();
        assert_eq!(release.tag, "v0.2.0");
        assert_eq!(release.published, NaiveDate::from_ymd_opt(2026, 12, 10));
        assert_eq!(
            release.sizes,
            HashMap::from([
                (APPIMAGE, 92_400_000),
                (DEB, 14_200_000),
                (EXTENSION, 880_100),
                (APK, 31_500_000),
            ])
        );

        let page = render(Some(&release), false);
        assert!(page.contains("Version 0.2.0, released 10 December 2026"));
        assert!(page.contains(&format!(r#"href="{REPO}/releases/tag/v0.2.0""#)));
        assert!(page.contains(r#"<td class="dl-size">92 MB</td>"#));
        assert!(page.contains(r#"<td class="dl-size">881 KB</td>"#));
        let apk = format!(r#"href="{REPO}/releases/latest/download/Aquamarine_arm64.apk""#);
        assert!(page.contains(&format!(
            r#"<a class="btn-primary big" {apk}>Download APK</a>"#
        )));
        assert!(page.contains(&format!(
            r#"<tr><td>Android, 64-bit ARM</td><td><a class="dl-file" {apk}>Aquamarine_arm64.apk</a></td><td class="dl-size">32 MB</td></tr>"#
        )));
        assert!(!page.contains("No desktop release yet"));
        assert!(!page.contains("<!--") && !page.contains("{"));
        assert!(!page.contains("evil.example"));
        assert!(!page.contains("javascript:"));
    }

    #[test]
    fn a_release_with_no_files_still_names_its_version() {
        let release =
            parse(r#"{"tag_name": "v0.1.1-rc.1", "published_at": null, "assets": []}"#).unwrap();
        assert_eq!(release.published, None);
        assert!(release.sizes.is_empty());
        let page = render(Some(&release), false);
        assert!(page.contains("Version 0.1.1-rc.1 · "));
        assert!(page.contains(&format!(
            r#"href="{REPO}/releases/latest/download/aquamarine.x86_64.rpm""#
        )));
        // A release without the APK links none and keeps the phone block.
        assert!(!page.contains("Aquamarine_arm64.apk"));
        assert!(!page.contains(r#"data-os="android""#));
        assert!(
            page.contains(
                "<tr class=\"dl-off\"><td>Android, 64-bit ARM</td><td>Not built yet</td>"
            )
        );
        assert!(page.contains("No phone app yet."));
    }

    #[test]
    fn malformed_json_or_an_unsafe_tag_reads_as_no_release() {
        assert_eq!(parse("{\"tag_name\": "), None);
        assert_eq!(parse(r#"{"message": "Not Found"}"#), None);
        assert_eq!(parse(r#"{"tag_name": "v1\"><script>"}"#), None);
        assert_eq!(parse(r#"{"tag_name": "1.0.0"}"#), None);
    }

    #[test]
    fn with_no_release_each_system_offers_the_web_app_and_no_files() {
        let page = render(None, false);
        assert!(!page.contains("releases/latest/download"));
        assert!(!page.contains("<table"));
        assert!(!page.contains("dl-also"));
        assert!(!page.contains("{"));
        assert_eq!(page.matches("No desktop release yet.").count(), 3);
        assert!(page.contains("No phone app yet."));
        assert_eq!(
            page.matches(r#"<a class="btn-primary big" href="/session/new">Open in browser</a>"#)
                .count(),
            4
        );
        assert_eq!(page.matches("btn-primary").count(), 4);
        assert!(page.contains(&format!(
            r#"<a href="{REPO}/releases">Watch releases on GitHub</a> · <a href="/docs/self-hosting">Host your own</a>"#
        )));

        let page = render(None, true);
        assert_eq!(
            page.matches(r#"href="/accounts">Open in browser</a>"#)
                .count(),
            4
        );
    }

    #[tokio::test]
    async fn download_is_its_own_page_and_not_a_workspace_id() {
        *CACHE.lock().await = Some((Instant::now(), None));
        let mut app = crate::app(
            sqlx::PgPool::connect_lazy("postgres://localhost/unused").unwrap(),
            crate::at_rest::Key::derive(b"password", b"salt"),
            Arc::new(crate::files::Files::in_memory(1)),
        );
        let mut get = async |path: &str| {
            let request = Request::get(path)
                .header(header::HOST, "localhost")
                .body(Body::empty())
                .unwrap();
            app.call(request).await.unwrap()
        };

        let page = get("/download").await;
        assert_eq!(page.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(page.into_body(), usize::MAX)
            .await
            .unwrap();
        let html = String::from_utf8_lossy(&bytes);
        assert!(html.contains("Aquamarine for Linux"));
        // The page has its own filled button, so the header's Download is
        // outlined here.
        assert!(html.contains(r#"class="btn small site-download""#));

        // A signed-out visitor to a workspace id is sent to sign in.
        assert!(get("/downloads").await.status().is_redirection());
    }
}
