//! The files Rails served from app/assets, vendor/assets and public/, at the
//! undigested paths the server's own pages link to. Copies live in
//! assets/site/ (application.css in assets/) and are compiled into the binary.
use axum::Router;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use crate::AppState;

/// Rails' `stylesheet_link_tag :app` linked every stylesheet in
/// app/assets/stylesheets, in name order; one file keeps that cascade.
const APP_CSS: &str = concat!(
    include_str!("../../assets/application.css"),
    "\n",
    include_str!("../../assets/site/home.css"),
    "\n",
    include_str!("../../assets/site/site.css"),
);

const CSS: &str = "text/css; charset=utf-8";
const JS: &str = "text/javascript; charset=utf-8";
const SVG: &str = "image/svg+xml";
const WOFF2: &str = "font/woff2";

macro_rules! site_file {
    ($path:literal) => {
        include_bytes!(concat!("../../assets/site/", $path)).as_slice()
    };
}

/// Path, content type and body of every file.
const FILES: &[(&str, &str, &[u8])] = &[
    ("/assets/app.css", CSS, APP_CSS.as_bytes()),
    (
        "/assets/scrollcraft.css",
        CSS,
        site_file!("scrollcraft.css"),
    ),
    ("/assets/scrollcraft.js", JS, site_file!("scrollcraft.js")),
    ("/assets/home.js", JS, site_file!("home.js")),
    ("/assets/public.js", JS, site_file!("public.js")),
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
    (
        "/assets/home/icons/chrome.svg",
        SVG,
        site_file!("home/icons/chrome.svg"),
    ),
    (
        "/assets/home/icons/docker.svg",
        SVG,
        site_file!("home/icons/docker.svg"),
    ),
    (
        "/assets/home/icons/firefox.svg",
        SVG,
        site_file!("home/icons/firefox.svg"),
    ),
    (
        "/assets/home/icons/github.svg",
        SVG,
        site_file!("home/icons/github.svg"),
    ),
    (
        "/assets/home/icons/google-calendar.svg",
        SVG,
        site_file!("home/icons/google-calendar.svg"),
    ),
    (
        "/assets/home/icons/mcp.svg",
        SVG,
        site_file!("home/icons/mcp.svg"),
    ),
    (
        "/assets/home/icons/obsidian.svg",
        SVG,
        site_file!("home/icons/obsidian.svg"),
    ),
    (
        "/assets/home/icons/postgres.svg",
        SVG,
        site_file!("home/icons/postgres.svg"),
    ),
    (
        "/assets/home/icons/slack.svg",
        SVG,
        site_file!("home/icons/slack.svg"),
    ),
    (
        "/assets/home/icons/todoist.svg",
        SVG,
        site_file!("home/icons/todoist.svg"),
    ),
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
            router.route(path, get(move || async move { serve(content_type, body) }))
        })
}

/// The paths carry no digest, so a deploy's new file must replace the old one
/// within the hour.
fn serve(content_type: &'static str, body: &'static [u8]) -> Response {
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "public, max-age=3600"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        body,
    )
        .into_response()
}
