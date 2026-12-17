//! The files Rails served from app/assets, vendor/assets and public/, at the
//! undigested paths the server's own pages link to. Copies live in
//! assets/site/ (application.css in assets/) and are compiled into release
//! builds (see [`crate::embed`]).
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use axum::Router;
use axum::body::Bytes;
use axum::extract::RawQuery;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use flate2::Compression;
use flate2::write::GzEncoder;
use sha2::{Digest, Sha256};

use super::web_app::{accepts, compressible, if_none_match};
use crate::AppState;
use crate::embed::{embedded_bytes, embedded_str};

/// The comment that ends the design tokens in the app's application.css.
const TOKENS_END: &str = "/* End of the tokens.";

/// The app's design tokens: the start of its application.css, up to
/// [`TOKENS_END`]. Server pages take their colours, type and spacing from
/// the same file as the app, so the two cannot drift apart.
pub(crate) fn app_tokens() -> Cow<'static, str> {
    let css = embedded_str!("../../clients/app/src/styles/application.css");
    let end = css.find(TOKENS_END).unwrap_or(0);
    match css {
        Cow::Borrowed(text) => Cow::Borrowed(&text[..end]),
        Cow::Owned(text) => Cow::Owned(text[..end].to_string()),
    }
}

/// Rails' `stylesheet_link_tag :app` linked every stylesheet in
/// app/assets/stylesheets, in name order; one file keeps that cascade, after
/// the app's tokens. The brand buttons come after application.css so their
/// required colours and type win over `.btn`, whose size they take.
fn app_css_text() -> String {
    [
        app_tokens(),
        embedded_str!("assets/application.css"),
        embedded_str!("../../clients/app/src/styles/brand-buttons.css"),
        embedded_str!("assets/site/home.css"),
        embedded_str!("assets/site/site.css"),
    ]
    .join("\n")
}

#[cfg(not(debug_assertions))]
fn app_css() -> Cow<'static, [u8]> {
    static APP_CSS: LazyLock<String> = LazyLock::new(app_css_text);
    Cow::Borrowed(APP_CSS.as_bytes())
}

#[cfg(debug_assertions)]
fn app_css() -> Cow<'static, [u8]> {
    Cow::Owned(app_css_text().into_bytes())
}

const CSS: &str = "text/css; charset=utf-8";
const JS: &str = "text/javascript; charset=utf-8";
const SVG: &str = "image/svg+xml";
const WOFF2: &str = "font/woff2";

macro_rules! site_file {
    ($path:literal) => {
        || embedded_bytes!(concat!("assets/site/", $path))
    };
}

type Body = fn() -> Cow<'static, [u8]>;

/// The site pages' link preview card.
pub(crate) const PREVIEW: &str = "/assets/preview.png";

/// Path, content type and body of every file.
const FILES: &[(&str, &str, Body)] = &[
    ("/assets/app.css", CSS, app_css),
    ("/assets/home.js", JS, site_file!("home.js")),
    ("/assets/dusk.js", JS, site_file!("dusk.js")),
    ("/assets/public.js", JS, site_file!("public.js")),
    ("/assets/download.js", JS, site_file!("download.js")),
    ("/assets/download.css", CSS, site_file!("download.css")),
    (
        "/assets/geist-latin.woff2",
        WOFF2,
        site_file!("geist-latin.woff2"),
    ),
    (
        "/assets/geist-mono-latin.woff2",
        WOFF2,
        site_file!("geist-mono-latin.woff2"),
    ),
    // The app's copy, for the hand-drawn notes (OFL, kalam-OFL.txt beside it).
    ("/assets/kalam-bold-latin.woff2", WOFF2, || {
        embedded_bytes!("../../clients/app/src/assets/kalam-bold-latin.woff2")
    }),
    // Noise tiles for the public pages' grounds: grain-12 on paper, grain-26
    // on the dusk bands, at dusk.js's grain strengths. Images, so no page
    // draws its grain with a filter.
    (
        "/assets/grain-12.png",
        "image/png",
        site_file!("grain-12.png"),
    ),
    (
        "/assets/grain-26.png",
        "image/png",
        site_file!("grain-26.png"),
    ),
    (PREVIEW, "image/png", crate::link_preview::site_card),
    ("/icon.svg", SVG, site_file!("icon.svg")),
    ("/icon.png", "image/png", site_file!("icon.png")),
    // Some browsers ask for it whatever the page links; unanswered, the
    // `/:account_id` route would take it as a workspace and leave an alert.
    ("/favicon.ico", "image/png", site_file!("icon.png")),
    (
        "/robots.txt",
        "text/plain; charset=utf-8",
        site_file!("robots.txt"),
    ),
];

pub fn router() -> Router<AppState> {
    FILES
        .iter()
        .fold(Router::new(), |router, &(path, content_type, body)| {
            router.route(
                path,
                get(
                    move |headers: HeaderMap, RawQuery(query): RawQuery| async move {
                        serve(path, content_type, body, &headers, query.as_deref()).await
                    },
                ),
            )
        })
}

/// A file's body, the digest its ETag and `?v=` carry, and its brotli and
/// gzip copies when the type compresses and the copy is smaller.
struct Prepared {
    digest: String,
    body: Bytes,
    br: Option<Bytes>,
    gzip: Option<Bytes>,
}

/// Prepared files by path. Debug builds read a file on each request, so an
/// entry is made again when its digest changes.
static PREPARED: LazyLock<Mutex<HashMap<&'static str, Arc<Prepared>>>> =
    LazyLock::new(Mutex::default);

fn digest(body: &[u8]) -> String {
    crate::auth::hex(&Sha256::digest(body)[..8])
}

fn prepared(path: &'static str, content_type: &str, body: Body) -> Arc<Prepared> {
    let body = match body() {
        Cow::Borrowed(bytes) => Bytes::from_static(bytes),
        Cow::Owned(bytes) => Bytes::from(bytes),
    };
    let digest = digest(&body);
    let mut files = PREPARED.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(file) = files.get(path).filter(|file| file.digest == digest) {
        return file.clone();
    }
    let smaller = |copy: Vec<u8>| (copy.len() < body.len()).then(|| Bytes::from(copy));
    let media = content_type.split(';').next().unwrap_or_default();
    let (br, gzip) = if compressible(media) {
        (smaller(brotli_11(&body)), smaller(gzip_9(&body)))
    } else {
        (None, None)
    };
    let file = Arc::new(Prepared {
        digest,
        body,
        br,
        gzip,
    });
    files.insert(path, file.clone());
    file
}

fn brotli_11(body: &[u8]) -> Vec<u8> {
    let mut out = brotli::CompressorWriter::new(Vec::new(), 4096, 11, 22);
    // Writing to a Vec cannot fail.
    let _ = out.write_all(body);
    out.into_inner()
}

fn gzip_9(body: &[u8]) -> Vec<u8> {
    let mut out = GzEncoder::new(Vec::new(), Compression::best());
    let _ = out.write_all(body);
    out.finish().unwrap_or_default()
}

/// `path` with `?v=` and its digest, for a page to link so the file can be
/// cached for good. A path with no file here comes back as it is.
pub(crate) fn versioned(path: &'static str) -> String {
    match FILES.iter().find(|(p, ..)| *p == path) {
        Some(&(path, _, body)) => format!("{path}?v={}", digest(&body())),
        None => path.to_string(),
    }
}

/// An unversioned path may get a new file with a deploy, so it is cached
/// for an hour and then revalidated with its ETag.
const CACHE_CONTROL: &str = if cfg!(debug_assertions) {
    "no-cache"
} else {
    "public, max-age=3600"
};
const VERSIONED_CACHE_CONTROL: &str = if cfg!(debug_assertions) {
    "no-cache"
} else {
    "public, max-age=31536000, immutable"
};

async fn serve(
    path: &'static str,
    content_type: &'static str,
    body: Body,
    headers: &HeaderMap,
    query: Option<&str>,
) -> Response {
    // Brotli at quality 11 takes a while on a large file, once per file.
    let Ok(file) = tokio::task::spawn_blocking(move || prepared(path, content_type, body)).await
    else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let current = query.is_some_and(|query| {
        form_urlencoded::parse(query.as_bytes()).any(|(k, v)| k == "v" && v == file.digest)
    });
    let (encoding, bytes, suffix) = match (&file.br, &file.gzip) {
        (Some(br), _) if accepts(headers, "br") => (Some("br"), br.clone(), "-br"),
        (_, Some(gzip)) if accepts(headers, "gzip") => (Some("gzip"), gzip.clone(), "-gz"),
        _ => (None, file.body.clone(), ""),
    };
    let etag = format!("\"{}{suffix}\"", file.digest);
    let cache = if current {
        VERSIONED_CACHE_CONTROL
    } else {
        CACHE_CONTROL
    };
    let mut response = if if_none_match(headers, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let mut response = bytes.into_response();
        let out = response.headers_mut();
        out.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
        out.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        if let Some(encoding) = encoding {
            out.insert(header::CONTENT_ENCODING, HeaderValue::from_static(encoding));
        }
        response
    };
    let out = response.headers_mut();
    out.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    if let Ok(value) = HeaderValue::from_str(&etag) {
        out.insert(header::ETAG, value);
    }
    if file.br.is_some() || file.gzip.is_some() {
        out.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    // Without the marker the server pages would get no tokens at all.
    #[test]
    fn app_tokens_are_the_token_block_of_the_app_stylesheet() {
        let tokens = app_tokens();
        assert!(
            tokens.contains(":root {"),
            "application.css has lost {TOKENS_END:?}"
        );
        assert!(
            !tokens.contains("box-sizing"),
            "the tokens run into the app's rules"
        );
    }

    // app.css is served at /assets/app.css, so a relative url() in it is
    // fetched from /assets/; one with no file here is a font or image the
    // pages never get.
    #[test]
    fn every_file_app_css_points_at_is_served() {
        let css = app_css_text();
        let pattern = regex::Regex::new(r#"url\("?([^")]+)"?\)"#).expect("a valid pattern");
        let urls: Vec<String> = pattern
            .captures_iter(&css)
            .map(|c| c[1].to_string())
            .filter(|url| !url.starts_with("data:") && !url.starts_with('#'))
            .collect();
        assert!(!urls.is_empty(), "app.css points at no files");
        for url in urls {
            let path = if url.starts_with('/') {
                url
            } else {
                format!("/assets/{url}")
            };
            assert!(
                FILES.iter().any(|(served, ..)| *served == path),
                "app.css points at {path}, which is not served"
            );
        }
    }
}
