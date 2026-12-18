//! The published page and its password form as HTML, rendered with
//! aquamarine-core's Markdown renderer. The author's look is
//! server-rendered CSS variables, and the badge closes with a checkbox.
//! Only a canvas and a booking page run a script, and each works without
//! it.
use std::sync::LazyLock;

use aquamarine_core::markdown::{RenderOptions, render_html};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Utc};
use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::browser::{BRAND_WAVE, esc, html, icon_svg, logo};
use crate::routes::site_assets::app_tokens;

/// The app's tokens, application.css and published.css, served at
/// [`STYLESHEET`].
static CSS: LazyLock<String> = LazyLock::new(|| {
    [
        &*app_tokens(),
        include_str!("../../../assets/application.css"),
        include_str!("../../../assets/published.css"),
    ]
    .join("\n")
});

pub(super) const STYLESHEET: &str = "/assets/published.css";

/// The stylesheet's address with a hash of its text, so a new build is
/// fetched again although the file is cached for a year.
static STYLESHEET_HREF: LazyLock<String> =
    LazyLock::new(|| format!("{STYLESHEET}?v={}", short_hash(&CSS)));

/// `GET /assets/published.css`, on this server's host and on domains.
pub(super) async fn stylesheet() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/css; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=31556952, immutable"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        CSS.as_str(),
    )
        .into_response()
}

/// The script that pans and zooms a published canvas, served at
/// [`SCRIPT`].
const JS: &str = include_str!("../../../assets/site/canvas.js");

pub(super) const SCRIPT: &str = "/assets/published-canvas.js";

static SCRIPT_SRC: LazyLock<String> = LazyLock::new(|| format!("{SCRIPT}?v={}", short_hash(JS)));

fn short_hash(text: &str) -> String {
    Sha256::digest(text.as_bytes())[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `GET /assets/published-canvas.js`, on this server's host and on domains.
pub(super) async fn script() -> Response {
    (
        [
            (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=31556952, immutable"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        JS,
    )
        .into_response()
}

/// The script a published page runs, if any.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Script {
    None,
    /// Pans and zooms a canvas.
    Canvas,
    /// Shows a booking page's times in the visitor's zone, one day at a
    /// time.
    Booking,
}

/// The booking page's script, inline under the page's nonce.
const BOOKING_JS: &str = include_str!("../../../assets/site/booking.js");

/// A page with `meta` at the top of its head, in the look `snapshot` (the
/// publication's `look`), answered with the published pages' policy, with
/// `script`.
pub(super) fn respond(
    status: StatusCode,
    meta: &str,
    snapshot: &Value,
    nonce: &str,
    main: &str,
    script: Script,
) -> Response {
    let look = Look::of(snapshot);
    let attrs: String = look
        .attrs
        .iter()
        .map(|(key, value)| format!(" data-{key}=\"{}\"", esc(value)))
        .collect();
    let mut styles = String::new();
    for css in [token_css(&look.tokens), look.css.clone()] {
        if !css.trim().is_empty() {
            styles.push_str(&format!(
                "<style nonce=\"{nonce}\">{}</style>\n",
                in_style(&css)
            ));
        }
    }
    let (script, script_src) = match script {
        Script::Canvas => (
            format!("<script src=\"{}\" defer></script>\n", *SCRIPT_SRC),
            "'self'".to_string(),
        ),
        Script::Booking => (
            format!("<script nonce=\"{nonce}\" type=\"module\">{BOOKING_JS}</script>\n"),
            format!("'nonce-{nonce}'"),
        ),
        Script::None => (String::new(), "'none'".to_string()),
    };
    let body = format!(
        "<!DOCTYPE html>\n<html lang=\"en\"{attrs}>\n<head>{meta}\n\
         <meta charset=\"utf-8\">\n\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
         <meta name=\"color-scheme\" content=\"light dark\">\n\
         {icons}<link rel=\"stylesheet\" href=\"{href}\">\n{styles}{script}</head>\n\
         <body>\n{main}\n</body>\n</html>\n",
        icons = favicons(&look),
        href = *STYLESHEET_HREF,
    );
    let mut response = (status, html(body)).into_response();
    let csp = format!(
        "default-src 'none'; script-src {script_src}; style-src 'self' 'nonce-{nonce}'; \
         img-src 'self' data: https:; font-src 'self' data:; form-action 'self'; \
         base-uri 'none'; frame-ancestors 'none'"
    );
    if let Ok(value) = HeaderValue::from_str(&csp) {
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, value);
    }
    response
}

/// The page's `main` from `Publication#view`: the title and dates, the
/// contents, the properties, the rendered body, `after` (the block a
/// booking page or form adds), the counts and the badge.
pub(super) fn article(view: &Value, after: &str) -> String {
    if view["canvas"].is_object() {
        return canvas_article(view);
    }
    let shows = |key: &str| !matches!(view["display"][key], Value::Null | Value::Bool(false));
    let (body, headings) = anchored(&render_html(
        view["body"].as_str().unwrap_or(""),
        &RenderOptions::default(),
    ));

    let mut out = header(view);

    let toc = shows("outline") && !headings.is_empty();
    if toc {
        // Indented from the highest level used, so a page without an h1
        // starts flush.
        let top = headings.iter().map(|h| h.level).min().unwrap_or(1);
        out.push_str("<nav class=\"published-toc\" aria-label=\"Contents\"><p>Contents</p>");
        for h in &headings {
            out.push_str(&format!(
                "<a href=\"#{}\" class=\"level-{}\">{}</a>",
                h.id,
                h.level - top + 1,
                esc(&h.text)
            ));
        }
        out.push_str("</nav>");
    }

    out.push_str("<article class=\"published-page\">");
    if let Some(props) = view["properties"].as_object().filter(|p| !p.is_empty()) {
        out.push_str("<dl class=\"published-properties\">");
        for (key, value) in props {
            let value = match value {
                Value::Array(items) => items.iter().map(plain).collect::<Vec<_>>().join(", "),
                other => plain(other),
            };
            out.push_str(&format!("<dt>{}</dt><dd>{}</dd>", esc(key), esc(&value)));
        }
        out.push_str("</dl>");
    }
    out.push_str(&format!("<div class=\"prose\">{body}</div>"));
    out.push_str(&gallery(view));
    out.push_str(after);
    if let Some(counts) = view["counts"].as_object() {
        let n = |key: &str| counts.get(key).and_then(Value::as_u64).unwrap_or(0);
        out.push_str(&format!(
            "<footer class=\"published-counts\"><span>{}</span><span>{}</span><span>{}</span></footer>",
            plural(n("words"), "word"),
            plural(n("characters"), "character"),
            plural(n("backlinks"), "backlink"),
        ));
    }
    out.push_str("</article>");
    out.push_str(&badge(view));
    let class = if toc {
        "published has-toc"
    } else {
        "published"
    };
    format!("<main class=\"{class}\">{out}</main>")
}

/// A gallery's images as a grid, each linked to its full size, with its
/// caption under it. Empty for other pages.
fn gallery(view: &Value) -> String {
    let Some(images) = view["gallery"].as_array().filter(|i| !i.is_empty()) else {
        return String::new();
    };
    let mut out = String::from("<ul class=\"published-gallery\" aria-label=\"Images\">");
    for (n, image) in images.iter().enumerate() {
        let src = esc(image["src"].as_str().unwrap_or_default());
        let caption = image["caption"].as_str();
        // The link needs a name; the caption is it when there is one.
        let alt = caption.map_or_else(|| format!("Image {}", n + 1), esc);
        out.push_str(&format!(
            "<li><figure><a href=\"{src}\"><img src=\"{src}\" alt=\"{alt}\" loading=\"lazy\"></a>"
        ));
        if let Some(caption) = caption {
            out.push_str(&format!("<figcaption>{}</figcaption>", esc(caption)));
        }
        out.push_str("</figure></li>");
    }
    out.push_str("</ul>");
    out
}

/// A canvas's `main`: the title and dates over the canvas, which fills the
/// rest of the screen.
fn canvas_article(view: &Value) -> String {
    format!(
        "<main class=\"published published-canvas\">{}<div class=\"published-canvas-view\">{}</div>{}</main>",
        header(view),
        super::canvas::svg(&view["canvas"], "published-title"),
        badge(view)
    )
}

/// The title, and the author and dates the page shows.
fn header(view: &Value) -> String {
    let mut meta = String::new();
    if let Some(author) = view["author"].as_str() {
        meta.push_str(&format!("<span>By {}</span>", esc(author)));
    }
    for (key, label) in [("edited_at", "Edited"), ("published_at", "Published")] {
        if let Some(at) = view[key].as_str() {
            meta.push_str(&format!("<span>{label} {}</span>", time(at)));
        }
    }
    // A canvas's SVG is labelled by its title.
    let id = if view["canvas"].is_object() {
        " id=\"published-title\""
    } else {
        ""
    };
    let mut out = format!(
        "<header class=\"published-header\"><h1 class=\"published-title\"{id}>{}</h1>",
        esc(view["title"].as_str().unwrap_or(""))
    );
    if !meta.is_empty() {
        out.push_str(&format!("<p class=\"published-meta\">{meta}</p>"));
    }
    out.push_str("</header>");
    out
}

fn badge(view: &Value) -> String {
    if matches!(view["display"]["badge"], Value::Null | Value::Bool(false)) {
        return String::new();
    }
    format!(
        "<input type=\"checkbox\" id=\"badge_hide\" class=\"published-badge-hide\" aria-label=\"Hide badge\">\
         <div class=\"published-badge\"><a href=\"/\">{}Written with Aquamarine</a>\
         <label for=\"badge_hide\" class=\"published-badge-close\" aria-hidden=\"true\">×</label></div>",
        logo(14)
    )
}

fn plain(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// A date as "14 Nov 2026", with the time in UTC as its title.
fn time(iso: &str) -> String {
    match DateTime::parse_from_rfc3339(iso).map(|at| at.with_timezone(&Utc)) {
        Ok(at) => format!(
            "<time datetime=\"{}\" title=\"{}\">{}</time>",
            esc(iso),
            at.format("%-d %b %Y, %H:%M UTC"),
            at.format("%-d %b %Y")
        ),
        Err(_) => esc(iso),
    }
}

fn plural(n: u64, word: &str) -> String {
    let digits = n.to_string();
    let mut grouped = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(c);
    }
    format!("{grouped} {word}{}", if n == 1 { "" } else { "s" })
}

struct Heading {
    level: u32,
    id: String,
    text: String,
}

/// The body with an id on each `h1` to `h3`, from its text, and those
/// headings for the contents.
fn anchored(body: &str) -> (String, Vec<Heading>) {
    static HEADING: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?s)<h([1-3])>(.*?)</h[1-3]>").unwrap());
    static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());
    static NOT_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap());
    let mut headings: Vec<Heading> = Vec::new();
    let out = HEADING.replace_all(body, |caps: &regex::Captures| {
        let level: u32 = caps[1].parse().unwrap_or(1);
        let text = unescape(&TAG.replace_all(&caps[2], ""));
        let base = NOT_WORD
            .replace_all(&text.trim().to_lowercase(), "-")
            .trim_matches('-')
            .to_string();
        let base = if base.is_empty() {
            "section".to_string()
        } else {
            base
        };
        let mut id = base.clone();
        let mut n = 2;
        while headings.iter().any(|h| h.id == id) {
            id = format!("{base}-{n}");
            n += 1;
        }
        let tag = format!("<h{level} id=\"{}\">{}</h{level}>", esc(&id), &caps[2]);
        headings.push(Heading {
            level,
            id: esc(&id),
            text: text.trim().to_string(),
        });
        tag
    });
    (out.into_owned(), headings)
}

/// Text from the renderer's escaped HTML: the named entities it writes and
/// numeric references.
fn unescape(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(end) = rest.find(';').filter(|&e| e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            _ => entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
                .and_then(|hex| u32::from_str_radix(hex, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// CSS that cannot end the `<style>` element it is written in: only `</`
/// does, and `<\/` reads the same inside CSS strings.
fn in_style(css: &str) -> String {
    css.replace("</", "<\\/")
}

/// The snapshot's look (`theme.ts` `snapshotPrefs` and `themeLook`).
struct Look {
    /// `<html>` data attributes, defaults filled in.
    attrs: Vec<(&'static str, String)>,
    tokens: SchemeTokens,
    css: String,
}

#[derive(Default)]
struct SchemeTokens {
    light: Vec<(&'static str, String)>,
    dark: Vec<(&'static str, String)>,
}

const LOOK_DEFAULTS: [(&str, &str); 5] = [
    ("theme", "system"),
    ("accent", "orange"),
    ("font", "sans"),
    ("density", "comfortable"),
    ("panels", "flush"),
];

/// The variables `theme_tokens` may set and whether each is a colour.
const TOKENS: [(&str, bool); 9] = [
    ("bg", true),
    ("surface", true),
    ("surface-2", true),
    ("line", true),
    ("ink", true),
    ("ink-2", true),
    ("accent", true),
    ("accent-ink", true),
    ("radius", false),
];

impl Look {
    fn of(snapshot: &Value) -> Look {
        let attrs = LOOK_DEFAULTS
            .iter()
            .map(|(key, default)| {
                let value = match &snapshot["look"][key] {
                    Value::String(s) if !s.is_empty() => s.clone(),
                    Value::Number(n) => n.to_string(),
                    _ => default.to_string(),
                };
                (*key, value)
            })
            .collect();
        let tokens = SchemeTokens {
            light: clean_tokens(&snapshot["tokens"]["light"]),
            dark: clean_tokens(&snapshot["tokens"]["dark"]),
        };
        let css = snapshot["css"].as_str().unwrap_or("").to_string();
        Look { attrs, tokens, css }
    }

    fn attr(&self, key: &str) -> &str {
        self.attrs
            .iter()
            .find(|(k, _)| *k == key)
            .map_or("", |(_, v)| v.as_str())
    }
}

/// `cleanTokens`: known keys with well-formed values, in [`TOKENS`] order.
fn clean_tokens(raw: &Value) -> Vec<(&'static str, String)> {
    static COLOR: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^(#[0-9a-f]{3,8}|(rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\([^;{}]*\)|[a-z]+)$",
        )
        .unwrap()
    });
    static LENGTH: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[0-9]+(\.[0-9]+)?(px|rem|em)$").unwrap());
    // Tokens land in `background` shorthands, where an image would load a URL.
    static FETCHES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)url|image|\\|["']"#).unwrap());
    TOKENS
        .iter()
        .filter_map(|(key, color)| {
            let value = match raw.get(key)? {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                _ => return None,
            };
            let ok = if *color {
                COLOR.is_match(&value) && !FETCHES.is_match(&value)
            } else {
                LENGTH.is_match(&value)
            };
            ok.then_some((*key, value))
        })
        .collect()
}

/// A `#rgb` or `#rrggbb` colour's channels.
fn rgb(color: &str) -> Option<[f64; 3]> {
    let h = color.strip_prefix('#')?;
    if !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let full: String = match h.len() {
        3 => h.chars().flat_map(|c| [c, c]).collect(),
        6 => h.to_string(),
        _ => return None,
    };
    let channel = |i: usize| u8::from_str_radix(&full[i..i + 2], 16).ok().map(f64::from);
    Some([channel(0)?, channel(2)?, channel(4)?])
}

/// `mixHex`: CSS `color-mix(in srgb, a p, b)` as hex. Both are hex colours.
fn mix_hex(a: [f64; 3], b: [f64; 3], p: f64) -> String {
    let mut out = String::from("#");
    for i in 0..3 {
        out.push_str(&format!(
            "{:02x}",
            (a[i] * p + b[i] * (1.0 - p)).round() as u8
        ));
    }
    out
}

/// The WCAG 2 contrast ratio between two colours.
fn contrast(a: [f64; 3], b: [f64; 3]) -> f64 {
    let lum = |c: [f64; 3]| {
        let [r, g, b] = c.map(|v| {
            let v = v / 255.0;
            if v <= 0.03928 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        });
        0.2126 * r + 0.7152 * g + 0.0722 * b
    };
    let (x, y) = (lum(a), lum(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

/// `readable`: `fg` moved toward `toward` until it reaches `min` against
/// every colour in `on`. The steps match theme.ts, float sums included.
fn readable(fg: [f64; 3], toward: &str, on: &[[f64; 3]], min: f64) -> String {
    let Some(to) = rgb(toward) else {
        return toward.to_string();
    };
    let mut p = 1.0_f64;
    while p > 0.0 {
        let c = mix_hex(fg, to, p);
        if let Some(c3) = rgb(&c)
            && on.iter().all(|bg| contrast(c3, *bg) >= min)
        {
            return c;
        }
        p -= 0.05;
    }
    toward.to_string()
}

/// `STATUS` in theme.ts: the stock status colours and their tints in
/// application.css, for light and dark grounds.
const STATUS: [[(&str, &str, &str); 3]; 2] = [
    [
        ("danger", "#b4232c", "#fbe6e4"),
        ("ok", "#1b6e45", "#e3f0e6"),
        ("warn", "#8a5a00", "#f8ecd6"),
    ],
    [
        ("danger", "#f08a90", "#382427"),
        ("ok", "#7ccf9c", "#1b2f28"),
        ("warn", "#e8b85a", "#322a1d"),
    ],
];

/// `declarations` in theme.ts: one scheme's overrides with the variables
/// the design system derives from them. When `ink`, `bg` and `surface` are
/// hex, the derived text colours keep 4.5:1 on `bg`, `surface` and
/// `surface-2`, and the strong border 3:1 on `bg` and `surface`.
fn declarations(tokens: &[(&str, String)]) -> String {
    let get = |key: &str| tokens.iter().find(|(k, _)| *k == key).map(|(_, v)| v);
    let hex = |key: &str| get(key).and_then(|v| rgb(v));
    let mut lines: Vec<String> = tokens.iter().map(|(k, v)| format!("--{k}: {v};")).collect();
    let grounds: Vec<[f64; 3]> = ["bg", "surface", "surface-2"]
        .into_iter()
        .filter_map(hex)
        .collect();
    let ink = get("ink")
        .zip(hex("ink"))
        .filter(|_| hex("bg").is_some() && hex("surface").is_some());
    if let Some(accent) = get("accent") {
        let link = match (hex("accent"), ink) {
            (Some(a), Some((ink, _))) => readable(a, ink, &grounds, 4.5),
            _ => accent.clone(),
        };
        lines.push(format!("--focus: {link};"));
        lines.push(format!("--link: {link};"));
        lines.push(format!("--accent-text: {link};"));
        lines.push(format!(
            "--accent-soft: color-mix(in srgb, {accent} 18%, var(--bg));"
        ));
        lines.push("--logo-bg: var(--accent);".to_string());
        lines.push("--logo-ink: var(--accent-ink);".to_string());
    }
    if let Some(line) = get("line") {
        let strong = match (hex("line"), ink, hex("bg").zip(hex("surface"))) {
            (Some(l), Some((ink, ink_rgb)), Some((bg, surface))) => {
                let mixed = rgb(&mix_hex(l, ink_rgb, 0.6)).unwrap_or(l);
                readable(mixed, ink, &[bg, surface], 3.0)
            }
            _ => format!("color-mix(in srgb, {line} 60%, var(--ink))"),
        };
        lines.push(format!("--line-strong: {strong};"));
    }
    if let Some(ink2) = get("ink-2") {
        let ink3 = match (hex("ink-2"), hex("bg"), ink) {
            (Some(i2), Some(bg), Some(_)) => {
                let faded = rgb(&mix_hex(i2, bg, 0.9)).unwrap_or(i2);
                readable(faded, ink2, &grounds, 4.5)
            }
            _ => format!("color-mix(in srgb, {ink2} 90%, var(--bg))"),
        };
        lines.push(format!("--ink-3: {ink3};"));
    }
    if let (Some((ink, _)), Some(bg)) = (ink, hex("bg")) {
        let light = contrast(bg, [0.0; 3]) > contrast(bg, [255.0; 3]);
        for (name, fg, tint) in STATUS[usize::from(!light)] {
            let (Some(fg), Some(tint)) = (rgb(fg), rgb(tint)) else {
                continue;
            };
            let on: Vec<[f64; 3]> = grounds.iter().copied().chain([tint]).collect();
            lines.push(format!("--{name}: {};", readable(fg, ink, &on, 4.5)));
        }
    }
    if let Some(radius) = get("radius") {
        lines.push(format!("--radius-lg: calc({radius} + 4px);"));
    }
    lines.join(" ")
}

/// `tokenCss`: a scheme's block applies to its own theme and to "system"
/// when the OS matches it.
fn token_css(tokens: &SchemeTokens) -> String {
    let mut parts = Vec::new();
    if !tokens.light.is_empty() {
        parts.push(format!(
            ":root[data-theme=\"light\"], :root[data-theme=\"system\"] {{ {} }}",
            declarations(&tokens.light)
        ));
    }
    if !tokens.dark.is_empty() {
        let d = declarations(&tokens.dark);
        parts.push(format!(":root[data-theme=\"dark\"] {{ {d} }}"));
        parts.push(format!(
            "@media (prefers-color-scheme: dark) {{ :root[data-theme=\"system\"] {{ {d} }} }}"
        ));
    }
    let css = parts.join("\n");
    if !css.contains("color-mix(") {
        return css;
    }
    format!(
        "{css}\n@supports not (color: color-mix(in srgb, red, red)) {{ {} }}",
        without_color_mix(&css)
    )
}

/// `css` with each `color-mix(in <space>, a p%, b)` replaced by the colour
/// with more weight, the second on a tie: the rule color_mix_fallback.ts
/// uses for custom properties, for browsers without color-mix().
fn without_color_mix(css: &str) -> String {
    let mut out = String::new();
    let mut rest = css;
    while let Some(at) = rest.find("color-mix(") {
        out.push_str(&rest[..at]);
        let start = at + "color-mix(".len();
        let mut depth = 1;
        let Some(end) = rest[start..].find(|c| {
            depth += match c {
                '(' => 1,
                ')' => -1,
                _ => 0,
            };
            depth == 0
        }) else {
            out.push_str(&rest[at..]);
            return out;
        };
        // The second colour is a token or var() without commas; the first
        // may be rgb(…) with them.
        let (head, second) = rest[start..start + end]
            .rsplit_once(", ")
            .unwrap_or(("", &rest[start..start + end]));
        let first = head.split_once(", ").map_or("", |(_, first)| first);
        let weighted = first
            .rsplit_once(' ')
            .and_then(|(colour, w)| Some((colour, w.strip_suffix('%')?.parse::<f64>().ok()?)));
        out.push_str(match weighted {
            Some((colour, w)) if w > 50.0 => colour,
            _ => second,
        });
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    out
}

/// The app icon in the look's accent (`applyFavicon`): one per scheme the
/// theme can show, the dark one for a dark OS when the theme follows it.
fn favicons(look: &Look) -> String {
    // The stock orange accent draws the brand gradient tile; any other
    // accent, or an accent token, draws a plain tile in that colour.
    let accent = match look.attr("accent") {
        "blue" => Some("#2f5fd0"),
        "teal" => Some("#0f7f82"),
        "green" => Some("#2b7a45"),
        "amber" => Some("#a35f07"),
        "rose" => Some("#bf3a5a"),
        "violet" => Some("#6243c9"),
        "gray" => Some("#4e4e49"),
        _ => None,
    };
    let colors = |tokens: &[(&str, String)]| {
        let get = |key: &str| {
            tokens
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| v.clone())
        };
        match get("accent").or(accent.map(str::to_string)) {
            Some(fill) => (Some(fill), get("accent-ink").unwrap_or("#ffffff".into())),
            None => (None, BRAND_WAVE.to_string()),
        }
    };
    let link = |(fill, ink): (Option<String>, String), media: &str| {
        let svg = icon_svg(fill.as_deref(), &ink);
        let encoded: String = svg
            .bytes()
            .map(|b| match b {
                b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    (b as char).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect();
        format!(
            "<link rel=\"icon\" type=\"image/svg+xml\"{media} href=\"data:image/svg+xml,{encoded}\">\n"
        )
    };
    let light = colors(&look.tokens.light);
    let dark = colors(&look.tokens.dark);
    match look.attr("theme") {
        "light" => link(light, ""),
        "dark" => link(dark, ""),
        _ if dark == light => link(light, ""),
        _ => link(light, "") + &link(dark, " media=\"(prefers-color-scheme: dark)\""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn theme_tokens_become_variables_and_cannot_end_the_style() {
        let look = Look::of(&json!({
            "look": { "theme": "dark", "accent": "" },
            "tokens": {
                "dark": { "accent": "#ff0000", "bg": "url(https://x.test/a.png)", "nope": "red",
                          "ink": "rgb(1 2 3 / </style><script>)" },
                "light": { "radius": "4px" }
            },
            "css": "a { color: red }</style><script>alert(1)</script>"
        }));
        assert_eq!(look.attr("theme"), "dark");
        assert_eq!(look.attr("accent"), "orange");
        let css = in_style(&token_css(&look.tokens));
        assert!(
            css.contains("--accent: #ff0000; --focus: #ff0000;"),
            "{css}"
        );
        assert!(
            css.contains("--radius: 4px; --radius-lg: calc(4px + 4px);"),
            "{css}"
        );
        assert!(!css.contains("url(") && !css.contains("--nope"), "{css}");
        assert!(
            !css.contains("</") && !in_style(&look.css).contains("</"),
            "{css}"
        );
    }

    #[test]
    fn token_mixes_get_plain_colours_for_browsers_without_color_mix() {
        let look = Look::of(&json!({
            "tokens": { "light": { "accent": "rgb(10, 20, 30)", "line": "red", "ink-2": "blue" } }
        }));
        let css = token_css(&look.tokens);
        let (modern, old) = css
            .split_once("\n@supports not (color: color-mix(in srgb, red, red)) {")
            .expect(&css);
        assert!(
            modern.contains("--accent-soft: color-mix(in srgb, rgb(10, 20, 30) 18%, var(--bg));"),
            "{css}"
        );
        assert!(old.contains("--accent-soft: var(--bg);"), "{css}");
        assert!(
            old.contains("--line-strong: red;") && old.contains("--ink-3: blue;"),
            "{css}"
        );
        assert!(!old.contains("color-mix("), "{css}");
        assert!(
            !token_css(&Look::of(&json!({ "tokens": { "light": { "radius": "4px" } } })).tokens)
                .contains("@supports")
        );
    }

    // Expected values are theme.ts `declarations` output for the same
    // presets, so a published page reads in the colours the app shows.
    #[test]
    fn preset_text_colours_are_derived_as_the_app_derives_them() {
        for (tokens, expected) in [
            (
                json!({ "bg": "#eff1f5", "surface": "#e6e9ef", "surface-2": "#dce0e8", "line": "#ccd0da", "ink": "#4c4f69", "ink-2": "#5f627a", "accent": "#8839ef", "accent-ink": "#eff1f5" }),
                "--bg: #eff1f5; --surface: #e6e9ef; --surface-2: #dce0e8; --line: #ccd0da; --ink: #4c4f69; --ink-2: #5f627a; --accent: #8839ef; --accent-ink: #eff1f5; --focus: #7c3dd4; --link: #7c3dd4; --accent-text: #7c3dd4; --accent-soft: color-mix(in srgb, #8839ef 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink); --line-strong: #7e8195; --ink-3: #5f627a; --danger: #b4232c; --ok: #1b6e45; --warn: #875905;",
            ),
            (
                json!({ "bg": "#ffffff", "surface": "#f6f8fa", "surface-2": "#eff2f5", "line": "#d1d9e0", "ink": "#1f2328", "ink-2": "#59636e", "accent": "#1f883d", "accent-ink": "#ffffff", "radius": "6px" }),
                "--bg: #ffffff; --surface: #f6f8fa; --surface-2: #eff2f5; --line: #d1d9e0; --ink: #1f2328; --ink-2: #59636e; --accent: #1f883d; --accent-ink: #ffffff; --radius: 6px; --focus: #1f7e3b; --link: #1f7e3b; --accent-text: #1f7e3b; --accent-soft: color-mix(in srgb, #1f883d 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink); --line-strong: #8a9096; --ink-3: #666f79; --danger: #b4232c; --ok: #1b6e45; --warn: #8a5a00; --radius-lg: calc(6px + 4px);",
            ),
            (
                json!({ "bg": "#0f1420", "surface": "#171d2c", "surface-2": "#1f2638", "line": "#2a3348", "ink": "#e6ebf5", "ink-2": "#9aa6c0", "accent": "#7aa2ff", "accent-ink": "#0f1420", "radius": "8px" }),
                "--bg: #0f1420; --surface: #171d2c; --surface-2: #1f2638; --line: #2a3348; --ink: #e6ebf5; --ink-2: #9aa6c0; --accent: #7aa2ff; --accent-ink: #0f1420; --radius: 8px; --focus: #7aa2ff; --link: #7aa2ff; --accent-text: #7aa2ff; --accent-soft: color-mix(in srgb, #7aa2ff 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink); --line-strong: #757d8d; --ink-3: #8c97b0; --danger: #f08a90; --ok: #7ccf9c; --warn: #e8b85a; --radius-lg: calc(8px + 4px);",
            ),
        ] {
            assert_eq!(declarations(&clean_tokens(&tokens)), expected);
        }
    }

    #[test]
    fn headings_get_unique_ids_from_their_text() {
        let (html, headings) =
            anchored("<h1>Hi <b>there</b></h1>\n<h2>Hi there</h2>\n<h3>&lt;&gt;</h3>\n<h4>No</h4>");
        assert!(
            html.contains("<h1 id=\"hi-there\">Hi <b>there</b></h1>"),
            "{html}"
        );
        assert!(html.contains("<h2 id=\"hi-there-2\">"), "{html}");
        assert!(html.contains("<h3 id=\"section\">&lt;&gt;</h3>"), "{html}");
        assert!(html.contains("<h4>No</h4>"), "{html}");
        let texts: Vec<&str> = headings.iter().map(|h| h.text.as_str()).collect();
        assert_eq!(texts, ["Hi there", "Hi there", "<>"]);
    }
}
