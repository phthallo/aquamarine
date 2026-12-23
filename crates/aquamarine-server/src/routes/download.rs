//! `GET /download`: the desktop app, the Android app, the browser extension
//! and the server files of the newest GitHub release, pre-releases
//! included. GitHub's `releases/latest` leaves pre-releases out, so the
//! links name the release's tag. `GET /download/<file>` redirects to the
//! newest release's copy of a fixed file name, for links that never change.
//! With no release known, the page offers the web app and no files, since
//! those links would all be 404s. The same list of releases feeds
//! `/changelog` ([`super::changelog`]).
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::extract::Path;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use chrono::{DateTime, Utc};
use serde_json::Value;
use tokio::sync::Mutex;

use super::home::{
    FONT_PRELOAD, NOTE_FONT_PRELOAD, Section, SitePage, WEB_LABEL, nonce, site_response,
};
use super::site_assets::versioned;
use crate::AppState;
use crate::browser::{Browser, esc};
use crate::embed::embedded_str;
use crate::version::REPO;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/download", get(show))
        .route("/download/{file}", get(file))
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

/// What the installed apps read to find an update. It isn't on the page, and
/// a release built without the signing key has none.
const UPDATES: &str = "latest.json";

/// What the download and changelog pages show of a published release.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Release {
    /// Passed [`plain_tag`].
    pub tag: String,
    pub prerelease: bool,
    pub published: Option<DateTime<Utc>>,
    /// The release notes as Markdown, as GitHub holds them.
    pub body: String,
    /// Sizes in bytes of the fixed-name files it has.
    pub sizes: HashMap<&'static str, u64>,
}

/// The releases newest first, or `None` while GitHub has never answered.
type Releases = Option<Arc<Vec<Release>>>;

static CACHE: Mutex<Option<(Instant, Releases)>> = Mutex::const_new(None);

/// `GET /download`.
async fn show(mut b: Browser) -> Response {
    let release = latest().await;
    let nonce = nonce();
    // Only the page without a release has a note.
    let note_font = if release.is_none() {
        NOTE_FONT_PRELOAD
    } else {
        ""
    };
    let head = format!(
        r#"{FONT_PRELOAD}{note_font}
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

/// `GET /download/<file>`: a redirect to the newest release's copy of one of
/// the fixed file names, or for [`UPDATES`] to the newest copy there is.
/// Other names are 404s, so this never sends a visitor anywhere but this
/// repository's release files.
async fn file(Path(file): Path<String>) -> Response {
    let Some(file) = known_files().find(|&known| known == file) else {
        return super::not_found().await.into_response();
    };
    let releases = releases().await.unwrap_or_default();
    let search = if file == UPDATES { releases.len() } else { 1 };
    match releases
        .iter()
        .take(search)
        .find(|release| release.sizes.contains_key(file))
    {
        Some(release) => (
            StatusCode::FOUND,
            [
                (header::LOCATION, link(&release.tag, file)),
                (header::CACHE_CONTROL, "public, max-age=300".to_string()),
            ],
        )
            .into_response(),
        None => super::not_found().await.into_response(),
    }
}

/// The published releases, newest first, from the cache when it is fresh.
/// The lock is held through the fetch, so a burst of visitors makes one
/// request.
pub(super) async fn releases() -> Releases {
    let mut cached = CACHE.lock().await;
    if let Some((at, releases)) = cached.as_ref()
        && at.elapsed() < CACHE_FOR
    {
        return releases.clone();
    }
    // When GitHub can't answer, the last releases known stay up rather than
    // the pages switching to "no release" until the next check.
    let releases = match fetch().await {
        Some(list) => Some(Arc::new(list)),
        None => cached.as_ref().and_then(|(_, r)| r.clone()),
    };
    *cached = Some((Instant::now(), releases.clone()));
    releases
}

async fn latest() -> Option<Release> {
    releases().await?.first().cloned()
}

/// The tag of the newest release, for the home page.
pub async fn latest_version() -> Option<String> {
    latest().await.map(|r| r.tag)
}

/// `AQUAMARINE_GITHUB_API_URL` replaces `https://api.github.com`, for
/// checking the page with GitHub out of reach.
fn releases_url() -> String {
    let base = std::env::var("AQUAMARINE_GITHUB_API_URL")
        .unwrap_or_else(|_| "https://api.github.com".into());
    let repo = REPO.trim_start_matches("https://github.com/");
    format!(
        "{}/repos/{repo}/releases?per_page=30",
        base.trim_end_matches('/')
    )
}

/// The page waits on this, so the timeouts are short. `None` means GitHub
/// gave no answer.
async fn fetch() -> Option<Vec<Release>> {
    let url = releases_url();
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
        Ok(Ok(Some(Some(text)))) => Some(list(&text)),
        Ok(Ok(Some(None))) => Some(Vec::new()),
        Ok(Ok(None)) => None,
        Ok(Err(error)) => {
            tracing::warn!(%error, "fetching the releases");
            None
        }
        Err(error) => {
            tracing::warn!(%error, "fetching the releases");
            None
        }
    }
}

/// The releases in GitHub's list, which comes newest first. Drafts are
/// skipped; pre-releases count. Malformed JSON reads as no release.
fn list(text: &str) -> Vec<Release> {
    let Ok(Value::Array(list)) = serde_json::from_str(text) else {
        return Vec::new();
    };
    list.iter()
        .filter(|r| r.get("draft").and_then(Value::as_bool) != Some(true))
        .filter_map(parse)
        .collect()
}

/// The parts of GitHub's release JSON the page shows. Its URLs are never
/// used: the links are built from [`REPO`], the tag and the fixed names.
fn parse(release: &Value) -> Option<Release> {
    let tag = release.get("tag_name")?.as_str()?;
    if !plain_tag(tag) {
        return None;
    }
    let published = release
        .get("published_at")
        .and_then(Value::as_str)
        .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
        .map(|at| at.to_utc());
    let assets = release.get("assets").and_then(Value::as_array);
    let sizes = known_files()
        .filter_map(|file| {
            let asset = assets?
                .iter()
                .find(|a| a.get("name").and_then(Value::as_str) == Some(file))?;
            Some((file, asset.get("size")?.as_u64()?))
        })
        .collect();
    Some(Release {
        tag: tag.to_string(),
        prerelease: release.get("prerelease").and_then(Value::as_bool) == Some(true),
        published,
        body: release
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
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

/// Every fixed file name a release has.
fn known_files() -> impl Iterator<Item = &'static str> {
    BUILDS
        .iter()
        .filter_map(|(_, file)| *file)
        .chain(SERVER.iter().map(|(_, file)| *file))
        .chain([UPDATES])
}

/// `tag` has passed [`plain_tag`] and `file` is a fixed name.
fn link(tag: &str, file: &str) -> String {
    format!("{REPO}/releases/download/{tag}/{file}")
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
        <div class="dl-btns"><a class="btn-primary big" href="{web_path}">{web_label}</a><div class="note"><p>Nothing to install</p><svg viewBox="0 0 90 30" aria-hidden="true"><path d="M2 18.5c16.4-7.2 34.6-10.4 52.8-8.2 9.4 1.2 17.6 3.6 25.6 7.2"/><path d="M71.4 7.6c3.7 3 6.6 6.5 9.6 10.2-4.4 1.6-8.7 3.9-12.5 6.8"/></svg></div></div>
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
        let pre = if r.prerelease { " (pre-release)" } else { "" };
        let date = r
            .published
            .map(|d| format!(", released {}", d.format("%-d %B %Y")))
            .unwrap_or_default();
        let meta = format!(
            r#"Version {version}{pre}{date} · <a href="/changelog#{}">What's new</a>"#,
            esc(&r.tag)
        );
        let row = |system: &str, file: Option<&str>| match file {
            Some(file) => format!(
                r#"
          <tr><td>{system}</td><td><a class="dl-file" href="{}">{file}</a></td><td class="dl-size">{}</td></tr>"#,
                link(&r.tag, file),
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
            ("{appimage}", link(&r.tag, APPIMAGE)),
            ("{deb}", link(&r.tag, DEB)),
            ("{rpm}", link(&r.tag, RPM)),
            ("{extension}", link(&r.tag, EXTENSION)),
            ("{apk}", link(&r.tag, APK)),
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
        let release = parse(&json!({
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
        }))
        .unwrap();
        assert_eq!(release.tag, "v0.2.0");
        assert!(!release.prerelease);
        assert_eq!(
            release.published.map(|at| at.to_rfc3339()),
            Some("2026-12-10T04:05:06+00:00".into())
        );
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
        assert!(page.contains(r#"<a href="/changelog#v0.2.0">What's new</a>"#));
        assert!(page.contains(r#"<td class="dl-size">92 MB</td>"#));
        assert!(page.contains(r#"<td class="dl-size">881 KB</td>"#));
        let apk = format!(r#"href="{REPO}/releases/download/v0.2.0/Aquamarine_arm64.apk""#);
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
    fn a_pre_release_with_no_files_still_names_its_version() {
        let release = parse(&json!({
            "tag_name": "v0.1.1-rc.1", "prerelease": true, "published_at": null, "assets": []
        }))
        .unwrap();
        assert_eq!(release.published, None);
        assert!(release.sizes.is_empty());
        let page = render(Some(&release), false);
        assert!(page.contains("Version 0.1.1-rc.1 (pre-release) · "));
        assert!(page.contains(&format!(
            r#"href="{REPO}/releases/download/v0.1.1-rc.1/aquamarine.x86_64.rpm""#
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
        assert_eq!(list("[{\"tag_name\": "), []);
        assert_eq!(list(r#"{"message": "Not Found"}"#), []);
        assert_eq!(list("[]"), []);
        assert_eq!(list(r#"[{"tag_name": "v1\"><script>"}]"#), []);
        assert_eq!(list(r#"[{"tag_name": "1.0.0"}]"#), []);
    }

    #[test]
    fn drafts_are_skipped_and_github_order_is_kept() {
        let tags = |releases: Value| {
            list(&releases.to_string())
                .into_iter()
                .map(|r| (r.tag, r.prerelease))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            tags(json!([
                { "tag_name": "v0.3.0", "draft": true },
                { "tag_name": "v0.2.0-rc.1", "prerelease": true, "body": "### Fixes" },
                { "tag_name": "v0.1.0" }
            ])),
            [("v0.2.0-rc.1".into(), true), ("v0.1.0".into(), false)]
        );
        assert_eq!(tags(json!([{ "tag_name": "v0.3.0", "draft": true }])), []);
    }

    #[test]
    fn with_no_release_each_system_offers_the_web_app_and_no_files() {
        let page = render(None, false);
        assert!(!page.contains("releases/download"));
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

    /// The only test that fetches, since the cache and the variable are
    /// shared by the whole binary.
    #[tokio::test]
    async fn download_and_changelog_pages_follow_the_releases() {
        let releases = json!([
            { "tag_name": "v0.1.3", "draft": true, "body": "### Features\n\n- Draft only",
              "assets": [{ "name": "Aquamarine_x86_64.AppImage", "size": 1 }] },
            { "tag_name": "v0.1.2", "prerelease": true,
              "published_at": "2026-12-10T04:05:06Z",
              "body": "### Fixes\n\n- **sync:** Keep the outbox order (abc1234)",
              "assets": [{ "name": "Aquamarine_x86_64.AppImage", "size": 92_400_000 }] },
            { "tag_name": "v0.1.1", "body": "### Features\n\n- First feature",
              "assets": [{ "name": "latest.json", "size": 2_000 },
                         { "name": "Aquamarine_arm64.apk", "size": 31_500_000 }] }
        ])
        .to_string();
        let github = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", github.local_addr().unwrap());
        let path = format!(
            "/repos/{}/releases",
            REPO.trim_start_matches("https://github.com/")
        );
        let fake = Router::new().route(&path, get(move || async move { releases }));
        tokio::spawn(async move { axum::serve(github, fake).await });
        // SAFETY: no other test in this binary reads this variable.
        unsafe { std::env::set_var("AQUAMARINE_GITHUB_API_URL", &api) };
        *CACHE.lock().await = None;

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

        let text = async |response: Response| {
            assert_eq!(response.status(), StatusCode::OK);
            let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            String::from_utf8_lossy(&bytes).into_owned()
        };
        let html = text(get("/download").await).await;
        assert!(html.contains("Version 0.1.2 (pre-release), released 10 December 2026 · "));
        // The page has its own filled button, so the header's Download is
        // outlined here.
        assert!(html.contains(r#"class="btn small site-download""#));

        let redirect = get("/download/Aquamarine_x86_64.AppImage").await;
        assert_eq!(redirect.status(), StatusCode::FOUND);
        assert_eq!(
            redirect.headers()[header::LOCATION],
            format!("{REPO}/releases/download/v0.1.2/Aquamarine_x86_64.AppImage")
        );
        // The newest release has no latest.json, so the apps get the one before.
        assert_eq!(
            get("/download/latest.json").await.headers()[header::LOCATION],
            format!("{REPO}/releases/download/v0.1.1/latest.json")
        );
        // A fixed name only an older release has, and names outside the list.
        for path in [
            "/download/Aquamarine_arm64.apk",
            "/download/Cargo.toml",
            "/download/..%2Fsecrets",
        ] {
            assert_eq!(get(path).await.status(), StatusCode::NOT_FOUND, "{path}");
        }

        // A signed-out visitor to a workspace id is sent to sign in.
        assert!(get("/downloads").await.status().is_redirection());

        // The changelog lists every published release from the same fetch,
        // newest first, and the feed has one item each.
        let html = text(get("/changelog").await).await;
        let newer = html.find(r#"<h2 id="v0.1.2">"#).unwrap();
        let older = html.find(r#"<h2 id="v0.1.1">"#).unwrap();
        assert!(newer < older);
        assert!(html.contains("<strong>sync:</strong> Keep the outbox order (abc1234)"));
        assert!(!html.contains("Draft only"));
        let rss = text(get("/changelog.rss").await).await;
        assert_eq!(rss.matches("<item>").count(), 2);
        assert!(rss.contains("<pubDate>Thu, 10 Dec 2026 04:05:06 +0000</pubDate>"));
    }
}
