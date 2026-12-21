//! Link preview images (Open Graph cards), 1200×630 PNGs: one for the site
//! pages, and one for each published page drawn from its title and author.
//! Fonts and colours are fixed, so a card depends on its text alone.
use std::collections::HashMap;
use std::io::Read as _;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use axum::body::Bytes;
use resvg::{tiny_skia, usvg};
use sha2::{Digest, Sha256};
use unicode_general_category::{GeneralCategory, get_general_category};

use crate::browser::{BRAND_WAVE, esc, icon_svg};
use crate::embed::embedded_bytes;
use crate::routes::site_assets::app_tokens;

pub(crate) const WIDTH: u32 = 1200;
pub(crate) const HEIGHT: u32 = 630;
pub(crate) const SITE_ALT: &str = "Aquamarine: a free, open source second brain you host yourself";

const HEADLINE: &str = "A free, open source second brain you host yourself";
const TAGLINE: &str = "Notes, tasks and calendar, saved as Markdown, with an optional AI model.";
const WORDMARK: &str = "aquamarine";
/// Longer titles cannot fit four lines at the smallest size anyway.
const MAX_TITLE_CHARS: usize = 300;
const MAX_AUTHOR_CHARS: usize = 120;
const CACHED_CARDS: usize = 128;
const ELLIPSIS: &str = "…";

/// Geist's hhea ascent and descent, per em, which place a line's baseline
/// inside its line box as a browser does.
const ASCENT: f32 = 1.005;
const DESCENT: f32 = 0.295;
const SANS: &str = "Geist";
const MONO: &str = "Geist Mono";

macro_rules! font {
    ($family:literal, $weight:literal, $file:literal) => {
        ($family, $weight, || {
            embedded_bytes!(concat!("assets/link-preview/", $file, ".br"))
        })
    };
}

type Packed = fn() -> std::borrow::Cow<'static, [u8]>;

/// Family, weight and brotli-compressed file of each font. After the Geist
/// faces, in the order a character Geist lacks looks for a font that has it.
/// The emoji font comes last.
const FONTS: &[(&str, u16, Packed)] = &[
    font!("Geist", 600, "geist-600.ttf"),
    font!("Geist", 400, "geist-400.ttf"),
    font!("Geist Mono", 600, "geist-mono-600.ttf"),
    font!("Noto Sans", 600, "noto-sans-600.ttf"),
    font!("Noto Sans Arabic", 600, "noto-sans-arabic-600.ttf"),
    font!("Noto Sans Hebrew", 600, "noto-sans-hebrew-600.ttf"),
    font!("Noto Sans Devanagari", 600, "noto-sans-devanagari-600.ttf"),
    font!("Noto Sans Bengali", 600, "noto-sans-bengali-600.ttf"),
    font!("Noto Sans Tamil", 600, "noto-sans-tamil-600.ttf"),
    font!("Noto Sans Thai", 600, "noto-sans-thai-600.ttf"),
    font!("Noto Sans Armenian", 600, "noto-sans-armenian-600.ttf"),
    font!("Noto Sans Georgian", 600, "noto-sans-georgian-600.ttf"),
    font!("Noto Sans CJK JP", 600, "noto-sans-cjk-600.otf"),
    font!("Noto Color Emoji", 400, "noto-color-emoji.ttf"),
];
const FIRST_FALLBACK: usize = 3;

/// The unpacked fonts, in [`FONTS`] order.
static FACES: LazyLock<Vec<Arc<Vec<u8>>>> = LazyLock::new(|| {
    FONTS
        .iter()
        .map(|(_, _, packed)| {
            let mut font = Vec::new();
            if let Err(error) =
                brotli::Decompressor::new(&packed()[..], 4096).read_to_end(&mut font)
            {
                tracing::error!(%error, "cannot unpack a link preview font");
            }
            Arc::new(font)
        })
        .collect()
});

static FONT_RESOLVER: LazyLock<usvg::FontdbResolver> = LazyLock::new(|| {
    usvg::FontdbResolver::new(|| {
        let mut db = usvg::fontdb::Database::new();
        for face in FACES.iter() {
            db.load_font_source(usvg::fontdb::Source::Binary(face.clone()));
        }
        db
    })
});

fn covers(face: usize, chars: &[char]) -> bool {
    use skrifa::MetadataProvider as _;
    let Ok(font) = skrifa::FontRef::new(&FACES[face]) else {
        return false;
    };
    let charmap = font.charmap();
    chars.iter().all(|&c| charmap.map(c).is_some())
}

/// The font a cluster is drawn with: the style's own, or else the first
/// fallback that has all of its characters. usvg's own fallback gives up
/// on a run when two fonts shape it into different numbers of glyphs, as
/// emoji sequences are, so each cluster's font is chosen here.
fn face_for(cluster: &str, style: Style) -> usize {
    let own = FONTS
        .iter()
        .position(|&(family, weight, _)| family == style.family && weight == style.weight)
        .unwrap_or(0);
    if cluster.chars().all(char::is_whitespace) {
        return own;
    }
    let chars: Vec<char> = cluster
        .chars()
        .filter(|c| !matches!(c, '\u{200d}' | '\u{fe00}'..='\u{fe0f}' | '\u{e0020}'..='\u{e007f}'))
        .collect();
    let emoji = FONTS.len() - 1;
    let wants_emoji = cluster.chars().any(|c| {
        matches!(
            c,
            '\u{200d}' | '\u{fe0f}' | '\u{20e3}' | '\u{1f3fb}'..='\u{1f3ff}'
        ) || is_regional(c)
    });
    let sans = FONTS
        .iter()
        .position(|&(family, weight, _)| family == SANS && weight == style.weight);
    std::iter::once(own)
        .filter(|_| !wants_emoji)
        .chain(wants_emoji.then_some(emoji))
        .chain(sans)
        .chain(FIRST_FALLBACK..FONTS.len())
        .find(|&face| covers(face, &chars))
        .unwrap_or(own)
}

struct Colours {
    bg: String,
    ink: String,
    ink2: String,
}

/// The light theme's `--bg`, `--ink` and `--ink-2`.
static COLOURS: LazyLock<Colours> = LazyLock::new(|| {
    let tokens = app_tokens();
    let token = |name: &str, fallback: &str| {
        tokens
            .split(&format!("{name}:"))
            .nth(1)
            .and_then(|rest| rest.split(';').next())
            .map(|value| value.trim().to_string())
            .filter(|value| value.starts_with('#'))
            .unwrap_or_else(|| fallback.to_string())
    };
    Colours {
        bg: token("--bg", "#f7f7f5"),
        ink: token("--ink", "#1c1d20"),
        ink2: token("--ink-2", "#4a4d53"),
    }
});

#[derive(Clone, Copy)]
struct Style {
    weight: u16,
    /// Letter spacing in em.
    spacing: f32,
    family: &'static str,
}

const TITLE: Style = Style {
    weight: 600,
    spacing: -0.02,
    family: SANS,
};
const HEADLINE_STYLE: Style = Style {
    weight: 600,
    spacing: -0.03,
    family: SANS,
};
const PLAIN: Style = Style {
    weight: 400,
    spacing: 0.0,
    family: SANS,
};
const MARK: Style = Style {
    weight: 600,
    spacing: -0.02,
    family: MONO,
};

/// Widths are measured once at this size and scaled.
const MEASURE_PX: f32 = 100.0;
/// A run of text drawn with one font, by its index in [`FONTS`].
type Run = (usize, String);

/// `text` split into runs of one font each. A space stays with the run
/// before it, so a right-to-left phrase stays one run, except after emoji:
/// the emoji font's space is far wider than Geist's.
fn runs(text: &str, style: Style) -> Vec<Run> {
    let emoji = FONTS.len() - 1;
    let mut runs: Vec<Run> = Vec::new();
    for cluster in clusters(text) {
        let space = cluster.chars().all(char::is_whitespace);
        let face = face_for(&cluster, style);
        match runs.last_mut() {
            Some((last, run))
                if *last == face || (space && *last != emoji && covers(*last, &[' '])) =>
            {
                run.push_str(&cluster);
            }
            _ => runs.push((face, cluster)),
        }
    }
    runs
}

/// Each run is a `<text>` of its own: usvg merges the glyphs of differently
/// shaped spans of one `<text>` wrongly, and panics on some emoji.
fn run_element(x: f32, y: f32, px: f32, style: Style, fill: &str, (face, run): &Run) -> String {
    format!(
        r#"<text x="{x:.1}" y="{y:.1}" font-family="'{family}'" font-size="{px}" font-weight="{weight}" letter-spacing="{spacing:.2}" fill="{fill}" xml:space="preserve">{run}</text>"#,
        family = FONTS[*face].0,
        weight = style.weight,
        spacing = style.spacing * px,
        run = esc(run),
    )
}

/// The advance width of each run at `px`, as usvg shapes it. usvg drops a
/// `<text>` of only spaces, so spaces are measured from the font alone.
fn run_widths(runs: &[Run], px: f32, style: Style) -> Vec<f32> {
    use skrifa::MetadataProvider as _;
    let metrics = |face: usize| {
        let font = skrifa::FontRef::new(&FACES[face]).ok()?;
        Some((
            font.charmap(),
            font.glyph_metrics(
                skrifa::instance::Size::new(px),
                skrifa::instance::LocationRef::default(),
            ),
        ))
    };
    let mut svg =
        String::from(r#"<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">"#);
    for (i, run) in runs.iter().enumerate() {
        svg.push_str(&run_element(0.0, 0.0, px, style, "#000", run).replacen(
            "<text ",
            &format!(r#"<text id="r{i}" "#),
            1,
        ));
    }
    svg.push_str("</svg>");
    let Some(tree) = parse(&svg) else {
        return vec![0.0; runs.len()];
    };
    let mut out = vec![0.0; runs.len()];
    for (i, (face, run)) in runs.iter().enumerate() {
        if !run.chars().all(char::is_whitespace) {
            continue;
        }
        if let Some((charmap, metrics)) = metrics(*face) {
            out[i] = run
                .chars()
                .filter_map(|c| metrics.advance_width(charmap.map(c)?))
                .map(|advance| advance + style.spacing * px)
                .sum();
        }
    }
    for node in tree.root().children() {
        let usvg::Node::Text(text) = node else {
            continue;
        };
        let Some(i) = text
            .id()
            .strip_prefix('r')
            .and_then(|i| i.parse::<usize>().ok())
        else {
            continue;
        };
        let Some((_, metrics)) = runs.get(i).and_then(|(face, _)| metrics(*face)) else {
            continue;
        };
        out[i] = text
            .layouted()
            .iter()
            .flat_map(|span| &span.positioned_glyphs)
            .map(|glyph| {
                let advance = metrics
                    .advance_width(skrifa::GlyphId::new(glyph.id.0))
                    .unwrap_or(0.0);
                glyph.transform().tx + advance + style.spacing * px
            })
            .fold(0.0, f32::max);
    }
    out
}

/// The advance width of each of `texts` at [`MEASURE_PX`].
fn advances(texts: &[String], style: Style) -> Vec<f32> {
    let split: Vec<Vec<Run>> = texts.iter().map(|text| runs(text, style)).collect();
    let all: Vec<Run> = split.iter().flatten().cloned().collect();
    let mut widths = run_widths(&all, MEASURE_PX, style).into_iter();
    split
        .iter()
        .map(|runs| widths.by_ref().take(runs.len()).sum())
        .collect()
}

/// One line of text with its baseline at `(x, y)`.
fn line(out: &mut String, (x, y): (f32, f32), px: f32, style: Style, fill: &str, text: &str) {
    let runs = runs(text, style);
    let mut at = x;
    for (run, width) in runs.iter().zip(run_widths(&runs, px, style)) {
        out.push_str(&run_element(at, y, px, style, fill, run));
        at += width;
    }
}

fn parse(svg: &str) -> Option<usvg::Tree> {
    let options = usvg::Options {
        font_family: SANS.to_string(),
        ..usvg::Options::default()
    };
    let resolvers = usvg::Resolvers {
        font: &*FONT_RESOLVER,
        ..usvg::Resolvers::default()
    };
    usvg::Tree::from_str(svg, &options, &resolvers)
        .inspect_err(|error| tracing::error!(%error, "cannot draw a link preview"))
        .ok()
}

/// Characters that join the one before them: marks, variation selectors,
/// skin tones, emoji tags, and the character after a zero-width joiner.
fn clusters(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut joined = false;
    for c in text.chars() {
        let extends = matches!(
            get_general_category(c),
            GeneralCategory::NonspacingMark
                | GeneralCategory::SpacingMark
                | GeneralCategory::EnclosingMark
        ) || matches!(c, '\u{200d}' | '\u{fe00}'..='\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}' | '\u{e0020}'..='\u{e007f}')
            || (is_regional(c)
                && out.last().is_some_and(|last| {
                    last.chars().count() == 1 && last.chars().all(is_regional)
                }));
        match out.last_mut() {
            Some(last) if extends || joined => last.push(c),
            _ => out.push(c.to_string()),
        }
        joined = c == '\u{200d}';
    }
    out
}

fn is_regional(c: char) -> bool {
    ('\u{1f1e6}'..='\u{1f1ff}').contains(&c)
}

/// Han, kana, Hangul and full-width forms, between any two of which a line
/// may break.
fn breaks_anywhere(c: char) -> bool {
    matches!(c,
        '\u{3000}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}' | '\u{f900}'..='\u{faff}'
        | '\u{ff00}'..='\u{ffef}' | '\u{20000}'..='\u{3ffff}')
}

/// Kept on the line before them (kinsoku): closing punctuation and small
/// kana.
fn no_break_before(c: char) -> bool {
    "、。，．）」』】〕〉》！？：；ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ…‥".contains(c)
}

/// Words, single CJK characters with their closing punctuation, and single
/// spaces between them.
fn tokens(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut Vec<String>| {
        if !word.is_empty() {
            out.push(std::mem::take(word));
        }
    };
    for cluster in clusters(text) {
        let c = cluster.chars().next().unwrap_or(' ');
        if c.is_whitespace() {
            flush(&mut word, &mut out);
            if out.last().is_some_and(|last| last != " ") {
                out.push(" ".into());
            }
        } else if no_break_before(c) {
            match out.last_mut() {
                Some(last) if word.is_empty() && last != " " => last.push_str(&cluster),
                _ => word.push_str(&cluster),
            }
        } else if breaks_anywhere(c) {
            flush(&mut word, &mut out);
            out.push(cluster);
        } else {
            word.push_str(&cluster);
        }
    }
    flush(&mut word, &mut out);
    if out.last().is_some_and(|last| last == " ") {
        out.pop();
    }
    out
}

/// A text's tokens and clusters with their widths at [`MEASURE_PX`].
struct Measured {
    widths: HashMap<String, f32>,
    tokens: Vec<String>,
}

impl Measured {
    fn new(text: &str, style: Style) -> Self {
        let tokens = tokens(text);
        let mut pieces: Vec<String> = tokens.clone();
        pieces.extend(tokens.iter().flat_map(|token| clusters(token)));
        pieces.push(ELLIPSIS.into());
        pieces.sort();
        pieces.dedup();
        let widths = pieces
            .iter()
            .cloned()
            .zip(advances(&pieces, style))
            .collect();
        Self { widths, tokens }
    }

    fn width(&self, piece: &str, px: f32) -> f32 {
        self.widths.get(piece).copied().unwrap_or_else(|| {
            clusters(piece)
                .iter()
                .map(|c| self.widths.get(c).copied().unwrap_or(0.0))
                .sum()
        }) * px
            / MEASURE_PX
    }

    fn line_width(&self, line: &[String], px: f32) -> f32 {
        line.iter().map(|piece| self.width(piece, px)).sum()
    }

    /// Greedy lines no wider than `max`; a word wider than a line is broken
    /// between clusters.
    fn wrap(&self, px: f32, max: f32) -> Vec<Vec<String>> {
        let mut lines: Vec<Vec<String>> = Vec::new();
        let mut line: Vec<String> = Vec::new();
        for token in &self.tokens {
            if token == " " {
                if !line.is_empty() {
                    line.push(token.clone());
                }
                continue;
            }
            if self.line_width(&line, px) + self.width(token, px) <= max {
                line.push(token.clone());
                continue;
            }
            while line.last().is_some_and(|last| last == " ") {
                line.pop();
            }
            if !line.is_empty() {
                lines.push(std::mem::take(&mut line));
            }
            if self.width(token, px) <= max {
                line.push(token.clone());
                continue;
            }
            for cluster in clusters(token) {
                if !line.is_empty() && self.line_width(&line, px) + self.width(&cluster, px) > max {
                    lines.push(std::mem::take(&mut line));
                }
                line.push(cluster);
            }
        }
        while line.last().is_some_and(|last| last == " ") {
            line.pop();
        }
        if !line.is_empty() {
            lines.push(line);
        }
        lines
    }

    /// `lines` cut to `count` lines no wider than `max`, the last ending in
    /// an ellipsis when text was cut.
    fn cut(&self, mut lines: Vec<Vec<String>>, count: usize, px: f32, max: f32) -> Vec<String> {
        let overflows = lines.len() > count
            || lines
                .get(count.saturating_sub(1))
                .is_some_and(|last| self.line_width(last, px) > max);
        if overflows {
            lines.truncate(count);
            if let Some(last) = lines.last_mut() {
                let mut pieces: Vec<String> =
                    last.iter().flat_map(|piece| clusters(piece)).collect();
                let room = max - self.width(ELLIPSIS, px);
                while !pieces.is_empty() && self.line_width(&pieces, px) > room {
                    pieces.pop();
                }
                while pieces.last().is_some_and(|p| p.trim().is_empty()) {
                    pieces.pop();
                }
                pieces.push(ELLIPSIS.into());
                *last = pieces;
            }
        }
        lines.into_iter().map(|line| line.concat()).collect()
    }
}

/// The baseline of a line set in a box of `line_height` from `top`.
fn baseline(top: f32, px: f32, line_height: f32) -> f32 {
    top + (line_height - (ASCENT + DESCENT) * px) / 2.0 + ASCENT * px
}

/// `lines` from the top left corner `(x, top)`, at `(px, line_height)`.
fn paragraph(
    out: &mut String,
    lines: &[String],
    (x, top): (f32, f32),
    (px, line_height): (f32, f32),
    style: Style,
    fill: &str,
) {
    for (i, text) in lines.iter().enumerate() {
        let y = baseline(top + i as f32 * line_height, px, line_height);
        line(out, (x, y), px, style, fill, text);
    }
}

/// The logo tile and wordmark, from its top left corner.
fn mark(out: &mut String, x: f32, y: f32, size: f32, text_px: f32) -> f32 {
    let gap = (size * 0.3).round();
    out.push_str(&icon_svg(None, BRAND_WAVE).replacen(
        "<svg ",
        &format!(r#"<svg x="{x}" y="{y}" width="{size}" height="{size}" "#),
        1,
    ));
    let text_top = y + (size - text_px) / 2.0;
    line(
        out,
        (x + size + gap, baseline(text_top, text_px, text_px)),
        text_px,
        MARK,
        &COLOURS.ink,
        WORDMARK,
    );
    size + gap + mark_text_width(text_px)
}

fn mark_text_width(px: f32) -> f32 {
    static WIDTH: LazyLock<f32> = LazyLock::new(|| advances(&[WORDMARK.into()], MARK)[0]);
    *WIDTH * px / MEASURE_PX
}

fn open(out: &mut String) {
    out.push_str(&format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}"><rect width="{WIDTH}" height="{HEIGHT}" fill="{}"/>"#,
        COLOURS.bg
    ));
}

/// The site card: logo, headline and tagline.
fn site_svg() -> String {
    let mut out = String::new();
    open(&mut out);
    mark(&mut out, 80.0, 72.0, 56.0, 36.0);
    let headline = Measured::new(HEADLINE, HEADLINE_STYLE);
    let lines = headline.cut(headline.wrap(68.0, 1000.0), 2, 68.0, 1000.0);
    paragraph(
        &mut out,
        &lines,
        (80.0, 206.0),
        (68.0, 68.0 * 1.08),
        HEADLINE_STYLE,
        &COLOURS.ink,
    );
    let tagline = Measured::new(TAGLINE, PLAIN);
    let lines = tagline.cut(tagline.wrap(34.0, 960.0), 2, 34.0, 960.0);
    paragraph(
        &mut out,
        &lines,
        (80.0, 400.0),
        (34.0, 34.0 * 1.3),
        PLAIN,
        &COLOURS.ink2,
    );
    out.push_str("</svg>");
    out
}

const LEFT: f32 = 72.0;
const TITLE_WIDTH: f32 = 1056.0;
/// Each size with the most lines it may take; the last size cuts the title
/// to its line count.
const TITLE_SIZES: [(f32, usize); 3] = [(88.0, 2), (64.0, 3), (54.0, 4)];

fn bounded(text: &str, max: usize) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect()
}

/// A published page's card: its title, the author when shown, and the mark.
fn post_svg(title: &str, author: Option<&str>) -> String {
    let mut out = String::new();
    open(&mut out);
    let title = bounded(title, MAX_TITLE_CHARS);
    let measured = Measured::new(&title, TITLE);
    let (px, lines) = TITLE_SIZES
        .iter()
        .find_map(|&(px, most)| {
            let lines = measured.wrap(px, TITLE_WIDTH);
            (lines.len() <= most).then(|| (px, measured.cut(lines, most, px, TITLE_WIDTH)))
        })
        .unwrap_or_else(|| {
            let (px, most) = TITLE_SIZES[TITLE_SIZES.len() - 1];
            (
                px,
                measured.cut(measured.wrap(px, TITLE_WIDTH), most, px, TITLE_WIDTH),
            )
        });
    paragraph(
        &mut out,
        &lines,
        (LEFT, 72.0),
        (px, (px * 1.12).round()),
        TITLE,
        &COLOURS.ink,
    );
    // The bottom row: 40px tall, 64px above the bottom edge.
    let row_top = HEIGHT as f32 - 64.0 - 40.0;
    let mark_width = 40.0 + 12.0 + mark_text_width(28.0);
    mark(
        &mut out,
        WIDTH as f32 - LEFT - mark_width,
        row_top,
        40.0,
        28.0,
    );
    if let Some(author) = author
        .map(|a| bounded(a, MAX_AUTHOR_CHARS))
        .filter(|a| !a.is_empty())
    {
        let measured = Measured::new(&author, PLAIN);
        let line = measured.cut(measured.wrap(30.0, f32::INFINITY), 1, 30.0, 640.0);
        let top = row_top + (40.0 - 36.0) / 2.0;
        paragraph(
            &mut out,
            &line,
            (LEFT, top),
            (30.0, 36.0),
            PLAIN,
            &COLOURS.ink2,
        );
    }
    out.push_str("</svg>");
    out
}

fn render(svg: &str) -> Option<Bytes> {
    let tree = parse(svg)?;
    let mut pixmap = tiny_skia::Pixmap::new(WIDTH, HEIGHT)?;
    resvg::render(&tree, tiny_skia::Transform::default(), &mut pixmap.as_mut());
    pixmap
        .encode_png()
        .inspect_err(|error| tracing::error!(%error, "cannot encode a link preview"))
        .ok()
        .map(Bytes::from)
}

/// The site card's PNG, drawn on first use.
pub(crate) fn site_card() -> std::borrow::Cow<'static, [u8]> {
    static CARD: LazyLock<Bytes> = LazyLock::new(|| render(&site_svg()).unwrap_or_default());
    std::borrow::Cow::Borrowed(&CARD[..])
}

fn key(title: &str, author: Option<&str>) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(title.as_bytes());
    if let Some(author) = author {
        digest.update([0]);
        digest.update(author.as_bytes());
    }
    digest.finalize().into()
}

/// Changes with the card's text, so a link to the image can be cached for
/// as long as that text stays.
pub(crate) fn version(title: &str, author: Option<&str>) -> String {
    crate::auth::hex(&key(title, author)[..8])
}

/// Cards by [`key`], dropped in no particular order past [`CACHED_CARDS`].
static CARDS: LazyLock<Mutex<HashMap<[u8; 32], Bytes>>> = LazyLock::new(Mutex::default);

fn cached(key: &[u8; 32]) -> Option<Bytes> {
    CARDS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(key)
        .cloned()
}

/// A published page's card, drawn on a blocking thread when it is not
/// cached.
pub(crate) async fn post_card(title: String, author: Option<String>) -> Option<Bytes> {
    let key = key(&title, author.as_deref());
    if let Some(card) = cached(&key) {
        return Some(card);
    }
    let card = tokio::task::spawn_blocking(move || render(&post_svg(&title, author.as_deref())))
        .await
        .ok()
        .flatten()?;
    let mut cards = CARDS.lock().unwrap_or_else(PoisonError::into_inner);
    if cards.len() >= CACHED_CARDS
        && let Some(old) = cards.keys().next().copied()
    {
        cards.remove(&old);
    }
    cards.insert(key, card.clone());
    Some(card)
}

/// Draws a card in the background, so it is ready when a link preview
/// service asks for it after reading the page.
pub(crate) fn prepare(title: &str, author: Option<&str>) {
    if cached(&key(title, author)).is_some() {
        return;
    }
    let (title, author) = (title.to_string(), author.map(str::to_string));
    tokio::spawn(post_card(title, author));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Each line of text on a card, with the x of its right ink edge and
    /// whether any of its glyphs is missing from its font.
    fn lines(svg: &str) -> Vec<(String, f32, bool)> {
        let tree = parse(svg).expect("the card parses");
        let mut lines: Vec<(f32, String, f32, bool)> = Vec::new();
        for node in tree.root().children() {
            let usvg::Node::Text(text) = node else {
                continue;
            };
            let glyphs: Vec<_> = text
                .layouted()
                .iter()
                .flat_map(|span| &span.positioned_glyphs)
                .collect();
            let y = glyphs.first().map_or(0.0, |g| g.transform().ty).round();
            let content: String = text.chunks().iter().map(|c| c.text()).collect();
            let right = text.bounding_box().right();
            let missing = glyphs.iter().any(|glyph| glyph.id.0 == 0);
            match lines.last_mut() {
                Some(last) if last.0 == y => {
                    last.1.push_str(&content);
                    last.2 = last.2.max(right);
                    last.3 |= missing;
                }
                _ => lines.push((y, content, right, missing)),
            }
        }
        lines.into_iter().map(|(_, t, r, m)| (t, r, m)).collect()
    }

    fn visible(text: &str) -> String {
        text.chars().filter(|c| !c.is_whitespace()).collect()
    }

    #[test]
    fn titles_in_other_scripts_and_emoji_draw_every_character() {
        let cards = [
            (
                "What I learned from a year of plain Markdown",
                Some("Sam Rivera"),
            ),
            (
                "東京で過ごした一週間の記録と、次に行きたい場所のメモ",
                Some("佐藤 美咲"),
            ),
            (
                "🌱 Spring planting: tomatoes, basil and far too many chillies 🌶️ 🇯🇵 👨‍👩‍👧",
                Some("Northside Garden"),
            ),
            ("서울 여행 🇰🇷 👨‍👩‍👧 Ελλάδα", None),
            ("مرحبا بالعالم नमस्ते दुनिया", None),
        ];
        for (title, author) in cards {
            let svg = post_svg(title, author);
            let lines = lines(&svg);
            for (text, right, missing) in &lines {
                assert!(!missing, "a glyph of {text:?} is missing");
                // Ink may pass the last advance by a pixel.
                assert!(
                    *right <= LEFT + TITLE_WIDTH + 1.0,
                    "{text:?} ends at {right}px"
                );
            }
            let drawn: String = lines.iter().map(|(text, ..)| visible(text)).collect();
            let expected = visible(&format!("{title}{WORDMARK}{}", author.unwrap_or("")));
            assert_eq!(drawn, expected);
            let png = render(&svg).expect("the card renders");
            let image = tiny_skia::Pixmap::decode_png(&png).expect("the card is a PNG");
            assert_eq!((image.width(), image.height()), (WIDTH, HEIGHT));
        }
    }

    #[test]
    fn a_long_title_is_cut_to_four_lines_within_the_card() {
        let title = "Notes from the neighbourhood meeting on the new bike lanes, the library \
                     opening hours, the swimming pool budget and everything else that came up \
                     after the agenda ran out at nine, Supercalifragilisticexpialidocious";
        let lines = lines(&post_svg(title, None));
        let title_lines = &lines[..lines.len() - 1];
        assert_eq!(title_lines.len(), 4);
        assert!(title_lines[3].0.ends_with(ELLIPSIS));
        for (text, right, _) in title_lines {
            assert!(*right <= LEFT + TITLE_WIDTH, "{text:?} ends at {right}px");
        }
    }

    #[test]
    fn a_word_wider_than_the_card_breaks_inside_it() {
        let title = "https://example.com/".to_string() + &"a".repeat(60);
        let lines = lines(&post_svg(&title, None));
        let title_lines = &lines[..lines.len() - 1];
        assert!(title_lines.len() > 1);
        assert_eq!(
            title_lines
                .iter()
                .map(|(t, ..)| t.as_str())
                .collect::<String>(),
            title
        );
        for (text, right, _) in title_lines {
            assert!(*right <= LEFT + TITLE_WIDTH, "{text:?} ends at {right}px");
        }
    }
}
