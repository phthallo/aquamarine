//! The published page and its password form as HTML, rendered with
//! aquamarine-core's Markdown renderer. The author's look is
//! server-rendered CSS variables, and the badge closes with a checkbox.
//! Only a canvas and a booking page run a script, and each works without
//! it.
use std::collections::HashMap;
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
    ("panels", "rounded"),
];

/// The variables `theme_tokens` may set and whether each is a colour:
/// theme.ts `TOKENS` and `HIDDEN_TOKENS`.
const TOKENS: [(&str, bool); 10] = [
    ("bg", true),
    ("surface", true),
    ("surface-2", true),
    ("line", true),
    ("ink", true),
    ("ink-2", true),
    ("accent", true),
    ("accent-ink", true),
    ("radius", false),
    ("case", true),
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
fn mix(a: &str, b: &str, p: f64) -> String {
    let (x, y) = (rgb(a).unwrap_or_default(), rgb(b).unwrap_or_default());
    let mut out = String::from("#");
    for i in 0..3 {
        out.push_str(&format!(
            "{:02x}",
            (x[i] * p + y[i] * (1.0 - p)).round() as u8
        ));
    }
    out
}

/// WCAG 2 relative luminance of a hex colour.
fn lum(color: &str) -> f64 {
    let [r, g, b] = rgb(color).unwrap_or_default().map(|v| {
        let v = v / 255.0;
        if v <= 0.03928 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

/// The WCAG 2 contrast ratio between two hex colours.
fn contrast(a: &str, b: &str) -> f64 {
    let (x, y) = (lum(a), lum(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

/// `readable`: `fg` moved toward `toward` until it reaches `min` against
/// every colour in `on`. The steps match theme.ts, float sums included.
fn readable(fg: &str, toward: &str, on: &[&str], min: f64) -> String {
    let mut p = 1.0_f64;
    while p > 0.0 {
        let c = mix(fg, toward, p);
        if on.iter().all(|bg| contrast(&c, bg) >= min) {
            return c;
        }
        p -= 0.02;
    }
    toward.to_string()
}

fn lighter<'a>(a: &'a str, b: &'a str) -> &'a str {
    if lum(a) > lum(b) { a } else { b }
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

/// `DEFAULT_COLORS` in theme.ts: the Default light and dark colours.
const DEFAULT_COLORS: [&[(&str, &str)]; 2] = [
    &[
        ("bg", "#f7f7f5"),
        ("surface", "#eeeeeb"),
        ("surface-2", "#e2e2de"),
        ("line", "#d9d9d5"),
        ("ink", "#1c1d20"),
        ("ink-2", "#4a4d53"),
        ("accent", "#c4520f"),
        ("accent-ink", "#ffffff"),
    ],
    &[
        ("bg", "#1c1e21"),
        ("surface", "#24262a"),
        ("surface-2", "#2e3035"),
        ("line", "#34373c"),
        ("ink", "#ececea"),
        ("ink-2", "#c1c3c8"),
        ("accent", "#c4520f"),
        ("accent-ink", "#ffffff"),
        ("case", "#0e0e10"),
    ],
];

/// `schemeBase` in theme.ts, without the radius: the Default's colours with
/// `tokens` laid over them. The Default's case stays only while the ground
/// and text are its own.
fn scheme_base(tokens: &[(&str, String)], dark: bool) -> HashMap<&'static str, String> {
    let has = |key: &str| tokens.iter().any(|(k, _)| *k == key);
    let own_case = !has("bg") && !has("ink");
    let mut base: HashMap<&'static str, String> = DEFAULT_COLORS[usize::from(dark)]
        .iter()
        .filter(|(k, _)| *k != "case" || own_case)
        .map(|(k, v)| (*k, v.to_string()))
        .collect();
    for (k, v) in tokens {
        if let Some((key, _)) = TOKENS.iter().find(|(key, _)| key == k) {
            base.insert(key, v.clone());
        }
    }
    base.remove("radius");
    base
}

/// `keysTokens` in theme.ts: the Keys tokens for a scheme's hex colours,
/// with text, edges and focus raised to WCAG AA on the grounds they sit on.
fn keys_tokens(t: &HashMap<&str, String>, dark: bool) -> Vec<(&'static str, String)> {
    let g = |key: &str| t.get(key).map_or("", String::as_str);
    let ink = g("ink");
    let mut module = g("bg").to_string();
    let frame = if dark {
        let frame = t
            .get("case")
            .cloned()
            .unwrap_or_else(|| mix(g("bg"), "#000000", 0.55));
        let mut k = 1;
        while contrast(&module, &frame) < 1.15 && k < 40 {
            module = mix(ink, g("bg"), 0.01 * f64::from(k));
            k += 1;
        }
        frame
    } else {
        t.get("case")
            .cloned()
            .unwrap_or_else(|| mix(g("surface-2"), "#000000", 0.88))
    };
    // Light tooltips and toasts stay dark: the text colour deepened until the
    // background reads at 8:1 on it.
    let tip = if dark {
        ink.to_string()
    } else {
        let deep = mix(ink, g("bg"), 0.86);
        let mut tip = deep.clone();
        let mut k = 1;
        while contrast(g("bg"), &tip) < 8.0 && k < 40 {
            tip = mix(&deep, "#000000", 1.0 - 0.03 * f64::from(k));
            k += 1;
        }
        tip
    };
    let m = module.as_str();
    let surface = if dark {
        mix(ink, m, 0.055)
    } else {
        g("surface").to_string()
    };
    let surface2 = if dark {
        mix(ink, m, 0.1)
    } else {
        g("surface-2").to_string()
    };
    let now_bg = if dark {
        mix(ink, m, 0.07)
    } else {
        lighter(&mix("#ffffff", m, 0.7), m).to_string()
    };
    let grounds = [m, surface.as_str(), surface2.as_str(), now_bg.as_str()];
    let key = if dark {
        mix(ink, m, 0.15)
    } else {
        mix(ink, lighter(m, &surface), 0.085)
    };
    let pressed = if dark {
        mix(ink, m, 0.16)
    } else {
        surface2.clone()
    };
    // Chips are keys with secondary text and quiet counts on them.
    let chip_grounds = [
        m,
        surface.as_str(),
        surface2.as_str(),
        now_bg.as_str(),
        key.as_str(),
        pressed.as_str(),
    ];
    let ink2 = readable(g("ink-2"), ink, &chip_grounds, 4.5);
    let ink3 = readable(&mix(&ink2, m, 0.9), &ink2, &chip_grounds, 4.5);
    let light_case = contrast(&frame, "#000000") > contrast(&frame, "#ffffff");
    let case_ink = if dark {
        ink.to_string()
    } else if light_case {
        readable(ink, "#000000", &[&frame], 7.0)
    } else {
        readable(g("bg"), "#ffffff", &[&frame], 7.0)
    };
    let case_fill = if light_case {
        mix("#ffffff", &frame, 0.35)
    } else {
        mix(&case_ink, &frame, 0.15)
    };
    let accent = g("accent");
    let accent_text = readable(accent, ink, &grounds, 4.5);
    let [danger, ok, warn] = STATUS[usize::from(dark)].map(|(_, fg, tint)| {
        let mut on = grounds.to_vec();
        on.push(tint);
        readable(fg, ink, &on, 4.5)
    });
    let focus = if dark {
        accent_text.clone()
    } else {
        readable(&mix(ink, "#1e3d6e", 0.3), ink, &[m, &surface, &key], 3.0)
    };
    let accent_ink_toward = if lum(accent) > 0.2 {
        "#000000"
    } else {
        "#ffffff"
    };
    vec![
        ("bg", module.clone()),
        ("surface", surface.clone()),
        ("surface-2", surface2.clone()),
        ("line", g("line").to_string()),
        ("ink", ink.to_string()),
        ("ink-2", ink2),
        ("ink-3", ink3),
        ("accent", accent.to_string()),
        (
            "accent-ink",
            readable(g("accent-ink"), accent_ink_toward, &[accent], 4.5),
        ),
        ("accent-text", accent_text.clone()),
        ("link", accent_text),
        ("accent-ledge", mix(accent, "#000000", 0.58)),
        (
            "line-strong",
            readable(
                &mix(g("line"), ink, 0.4),
                ink,
                &[m, &surface, &pressed],
                3.0,
            ),
        ),
        ("focus", focus.clone()),
        ("focus-module", focus),
        ("danger", danger.clone()),
        ("ok", ok),
        ("warn", warn.clone()),
        ("danger-ledge", mix(&danger, "#000000", 0.58)),
        ("case", frame.clone()),
        ("case-ink", case_ink.clone()),
        ("case-fill", case_fill.clone()),
        (
            "case-ink-3",
            readable(
                &mix(&case_ink, &frame, 0.68),
                &case_ink,
                &[&frame, &case_fill],
                4.5,
            ),
        ),
        (
            "case-line",
            readable(&mix(&case_ink, &frame, 0.42), &case_ink, &[&frame], 3.0),
        ),
        ("case-key", mix(&case_ink, &frame, 0.16)),
        (
            "case-ledge",
            if light_case {
                mix(&case_ink, &frame, 0.32)
            } else {
                mix(&frame, "#000000", 0.5)
            },
        ),
        ("case-accent", readable(accent, &case_ink, &[&frame], 3.0)),
        ("case-danger", readable(&danger, &case_ink, &[&frame], 4.5)),
        ("case-warn", readable(&warn, &case_ink, &[&frame], 4.5)),
        ("key", key.clone()),
        (
            "ledge",
            if dark {
                mix(&key, "#000000", 0.62)
            } else {
                mix(ink, lighter(m, &surface), 0.2)
            },
        ),
        ("key-pressed", pressed),
        ("key-pressed-ink", ink.to_string()),
        ("now-bg", now_bg.clone()),
        (
            "field",
            if dark {
                surface
            } else {
                lighter("#ffffff", m).to_string()
            },
        ),
        (
            "tip-bg",
            if dark || light_case {
                tip.clone()
            } else {
                frame
            },
        ),
        (
            "tip-ink",
            if dark {
                module
            } else if light_case {
                readable(g("bg"), "#ffffff", &[&tip], 7.0)
            } else {
                case_ink
            },
        ),
    ]
}

/// `radiusLines` in theme.ts: a theme's corner radius sets the small steps
/// of the scale; modules and dialogs keep theirs.
fn radius_lines(r: &str) -> [String; 3] {
    let zero = r
        .trim_end_matches(|c: char| c.is_ascii_alphabetic())
        .parse::<f64>()
        .is_ok_and(|n| n == 0.0);
    let grow = |by: u8| {
        if zero {
            "0px".to_string()
        } else {
            format!("calc({r} + {by}px)")
        }
    };
    [
        format!("--radius-sm: max(calc({r} - 2px), 0px);"),
        format!("--radius-key: {};", grow(2)),
        format!("--radius-lg: {};", grow(6)),
    ]
}

/// `declarations` in theme.ts: one scheme's overrides with every variable
/// the design system derives from them. When the colours are hex,
/// [`keys_tokens`] computes the derived set with its contrast floors;
/// otherwise the mixes are left to the browser.
fn declarations(tokens: &[(&str, String)], dark: bool) -> String {
    let get = |key: &str| tokens.iter().find(|(k, _)| *k == key).map(|(_, v)| v);
    let mut lines: Vec<String> = tokens.iter().map(|(k, v)| format!("--{k}: {v};")).collect();
    let base = scheme_base(tokens, dark);
    if base.values().all(|v| rgb(v).is_some()) {
        for (key, value) in keys_tokens(&base, dark) {
            if get(key) != Some(&value) {
                lines.push(format!("--{key}: {value};"));
            }
        }
    } else {
        let key_mix = if dark { "15" } else { "8.5" };
        lines.extend([
            "--line-strong: color-mix(in srgb, var(--line) 60%, var(--ink));".to_string(),
            "--ink-3: color-mix(in srgb, var(--ink-2) 90%, var(--bg));".to_string(),
            "--link: var(--accent); --accent-text: var(--accent);".to_string(),
            "--accent-ledge: color-mix(in srgb, var(--accent) 58%, #000000);".to_string(),
            format!("--key: color-mix(in srgb, var(--ink) {key_mix}%, var(--bg));"),
            "--ledge: color-mix(in srgb, var(--ink) 20%, var(--bg));".to_string(),
            "--key-pressed: var(--surface-2); --key-pressed-ink: var(--ink);".to_string(),
        ]);
    }
    if let Some(accent) = get("accent") {
        lines.push(format!(
            "--accent-soft: color-mix(in srgb, {accent} 18%, var(--bg));"
        ));
        lines.push("--logo-bg: var(--accent);".to_string());
        lines.push("--logo-ink: var(--accent-ink);".to_string());
    }
    if let Some(radius) = get("radius") {
        lines.extend(radius_lines(radius));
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
            declarations(&tokens.light, false)
        ));
    }
    if !tokens.dark.is_empty() {
        let d = declarations(&tokens.dark, true);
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
            css.contains(":root[data-theme=\"dark\"] { --ink: rgb(1 2 3 / <\\/style><script>); --accent: #ff0000;")
                && css.contains("--link: var(--accent);"),
            "{css}"
        );
        assert!(
            css.contains("--radius: 4px; --bg: #f7f7f5;")
                && css.contains("--radius-key: calc(4px + 2px); --radius-lg: calc(4px + 6px);"),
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
            old.contains("--line-strong: var(--line);")
                && old.contains("--ink-3: var(--ink-2);")
                && old.contains("--key: var(--bg);"),
            "{css}"
        );
        assert!(!old.contains("color-mix("), "{css}");
        assert!(
            !token_css(&Look::of(&json!({ "tokens": { "light": { "radius": "4px" } } })).tokens)
                .contains("@supports")
        );
    }

    // Expected values are theme.ts `declarations` output for the same
    // presets and scheme, so a published page shows the app's colours.
    #[test]
    fn preset_colours_are_derived_as_the_app_derives_them() {
        for (tokens, dark, expected) in [
            (
                json!({ "bg": "#eff1f5", "surface": "#e6e9ef", "surface-2": "#dce0e8", "line": "#ccd0da", "ink": "#4c4f69", "ink-2": "#5f627a", "accent": "#8839ef", "accent-ink": "#eff1f5" }),
                false,
                "--bg: #eff1f5; --surface: #e6e9ef; --surface-2: #dce0e8; --line: #ccd0da; --ink: #4c4f69; --ink-2: #5f627a; --accent: #8839ef; --accent-ink: #eff1f5; --ink-3: #5f627a; --accent-text: #7d3dd7; --link: #7d3dd7; --accent-ledge: #4f218b; --line-strong: #7a7e92; --focus: #2c426d; --focus-module: #2c426d; --danger: #b4232c; --ok: #1b6e45; --warn: #885a04; --danger-ledge: #68141a; --case: #c2c5cc; --case-ink: #323445; --case-fill: #d7d9de; --case-ink-3: #4f5161; --case-line: #696b78; --case-key: #abaeb6; --case-ledge: #9497a1; --case-accent: #8839ef; --case-danger: #9a2631; --case-warn: #694c1b; --key: #e1e3e9; --ledge: #ced1d9; --key-pressed: #dce0e8; --key-pressed-ink: #4c4f69; --now-bg: #fafbfc; --field: #ffffff; --tip-bg: #454758; --tip-ink: #eff1f5; --accent-soft: color-mix(in srgb, #8839ef 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink);",
            ),
            (
                json!({ "bg": "#ffffff", "surface": "#f6f8fa", "surface-2": "#eff2f5", "line": "#d1d9e0", "ink": "#1f2328", "ink-2": "#59636e", "accent": "#1f883d", "accent-ink": "#ffffff", "radius": "6px" }),
                false,
                "--bg: #ffffff; --surface: #f6f8fa; --surface-2: #eff2f5; --line: #d1d9e0; --ink: #1f2328; --ink-2: #59636e; --accent: #1f883d; --accent-ink: #ffffff; --radius: 6px; --ink-3: #636c77; --accent-text: #1f7e3b; --link: #1f7e3b; --accent-ledge: #124f23; --line-strong: #666c72; --focus: #1e3559; --focus-module: #1e3559; --danger: #b4232c; --ok: #1b6e45; --warn: #8a5a00; --danger-ledge: #68141a; --case: #d2d5d8; --case-ink: #1f2328; --case-fill: #e2e4e6; --case-ink-3: #585c60; --case-line: #74777c; --case-key: #b5b9bc; --case-ledge: #999ca0; --case-accent: #1f883d; --case-danger: #b1232c; --case-warn: #7d5305; --key: #ececed; --ledge: #d2d3d4; --key-pressed: #eff2f5; --key-pressed-ink: #1f2328; --now-bg: #ffffff; --field: #ffffff; --tip-bg: #3e4246; --tip-ink: #ffffff; --accent-soft: color-mix(in srgb, #1f883d 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink); --radius-sm: max(calc(6px - 2px), 0px); --radius-key: calc(6px + 2px); --radius-lg: calc(6px + 6px);",
            ),
            (
                json!({ "bg": "#0f1420", "surface": "#171d2c", "surface-2": "#1f2638", "line": "#2a3348", "ink": "#e6ebf5", "ink-2": "#9aa6c0", "accent": "#7aa2ff", "accent-ink": "#0f1420", "radius": "8px" }),
                true,
                "--bg: #0f1420; --surface: #171d2c; --surface-2: #1f2638; --line: #2a3348; --ink: #e6ebf5; --ink-2: #9aa6c0; --accent: #7aa2ff; --accent-ink: #0f1420; --radius: 8px; --bg: #181d29; --surface: #232834; --surface-2: #2d323d; --ink-2: #9da9c2; --ink-3: #9da9c2; --accent-text: #7aa2ff; --link: #7aa2ff; --accent-ledge: #475e94; --line-strong: #9ba1b0; --focus: #7aa2ff; --focus-module: #7aa2ff; --danger: #f08a90; --ok: #7ccf9c; --warn: #e8b85a; --danger-ledge: #8b5054; --case: #080b12; --case-ink: #e6ebf5; --case-fill: #292d34; --case-ink-3: #9fa3ac; --case-line: #656971; --case-key: #2c2f36; --case-ledge: #040609; --case-accent: #7aa2ff; --case-danger: #f08a90; --case-warn: #e8b85a; --key: #373c48; --ledge: #22252d; --key-pressed: #393e4a; --key-pressed-ink: #e6ebf5; --now-bg: #262b37; --field: #232834; --tip-bg: #e6ebf5; --tip-ink: #181d29; --accent-soft: color-mix(in srgb, #7aa2ff 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink); --radius-sm: max(calc(8px - 2px), 0px); --radius-key: calc(8px + 2px); --radius-lg: calc(8px + 6px);",
            ),
            (
                json!({ "bg": "#ffffff", "ink": "#1d1c1d", "radius": "0px", "case": "#3f0e40" }),
                false,
                "--bg: #ffffff; --ink: #1d1c1d; --radius: 0px; --case: #3f0e40; --surface: #eeeeeb; --surface-2: #e2e2de; --line: #d9d9d5; --ink-2: #4a4d53; --ink-3: #5c5f64; --accent: #c4520f; --accent-ink: #ffffff; --accent-text: #a64812; --link: #a64812; --accent-ledge: #723009; --line-strong: #686867; --focus: #1e3356; --focus-module: #1e3356; --danger: #b4232c; --ok: #1b6e45; --warn: #8a5a00; --danger-ledge: #68141a; --case-ink: #ffffff; --case-fill: #5c325d; --case-ink-3: #c2b2c2; --case-line: #907390; --case-key: #5e355f; --case-ledge: #200720; --case-accent: #c4520f; --case-danger: #ce6e74; --case-warn: #a88542; --key: #ececec; --ledge: #d2d2d2; --key-pressed: #e2e2de; --key-pressed-ink: #1d1c1d; --now-bg: #ffffff; --field: #ffffff; --tip-bg: #3f0e40; --tip-ink: #ffffff; --radius-sm: max(calc(0px - 2px), 0px); --radius-key: 0px; --radius-lg: 0px;",
            ),
        ] {
            assert_eq!(declarations(&clean_tokens(&tokens), dark), expected);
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
