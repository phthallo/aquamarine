//! parley layout of one paragraph, and the positioned pieces Slint draws
//! from it: text runs, inline item boxes and line metrics.

use parley::{
    Alignment, AlignmentOptions, FontContext, InlineBox, InlineBoxKind, Layout, LayoutContext,
    PositionedLayoutItem, StyleProperty, VerticalAlign,
};

use super::doc::{ItemKind, Para, Seg};
use super::style::{self, Block, Brush, EditorFonts, TextStyle, brush};

pub(crate) struct Shaper {
    pub fcx: FontContext,
    pub lcx: LayoutContext<Brush>,
}

/// A run of text in one style, in paragraph coordinates: `y` is the top of
/// a Slint `Text` whose baseline lands on the line's baseline.
#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub x: f32,
    pub y: f32,
    /// The advance and the font's ascent plus descent.
    pub w: f32,
    pub h: f32,
    pub text: String,
    pub style: TextStyle,
}

/// Where an inline item sits, in layout coordinates.
#[derive(Clone, Debug)]
pub(crate) struct Placed {
    /// Index into the paragraph's segments.
    pub seg: usize,
    pub x: f32,
    pub w: f32,
    pub line: usize,
    /// A pill label's ascent and natural line height.
    pub label_ascent: f32,
    pub label_height: f32,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct LineBox {
    pub top: f32,
    pub bottom: f32,
    pub baseline: f32,
    pub ascent: f32,
    pub descent: f32,
}

pub(crate) struct ParaLayout {
    pub layout: Layout<Brush>,
    /// The layout text: the display text with any preedit text inserted.
    pub text: String,
    /// The display range the preedit text takes in `text`.
    pub preedit: Option<std::ops::Range<usize>>,
    pub lines: Vec<LineBox>,
    pub placed: Vec<Placed>,
    /// Content y of the paragraph's top, its top margin included.
    pub y: f32,
    /// Space above the first line.
    pub top: f32,
    /// Height with the top margin.
    pub h: f32,
    /// Changes whenever the layout is rebuilt; the Slint models compare it.
    pub stamp: u64,
    /// For an image line drawn as its image, the image's width and height;
    /// the layout then has no text.
    pub image: Option<(f32, f32)>,
}

/// Space above and below an image.
pub(crate) const IMAGE_GAP: f32 = 8.0;
/// The height of an image that has not loaded, in body lines.
pub(crate) const IMAGE_PLACEHOLDER_LINES: f32 = 4.0;

/// Label size and padding of a reference pill, relative to the body size.
pub(crate) const PILL_TEXT: f32 = 0.85;
pub(crate) const PILL_PAD: f32 = 8.0;
pub(crate) const PILL_GAP: f32 = 2.0;
pub(crate) const PILL_HEIGHT: f32 = 1.3;
pub(crate) const TASK_WIDTH: f32 = 1.5;

pub(crate) fn pill_style(fonts: &EditorFonts) -> TextStyle {
    let mut s = fonts.resolve(brush(Block::Body, 0));
    s.size *= PILL_TEXT;
    s
}

impl Shaper {
    /// Lays `text` out on one line in `style`; for measuring labels.
    pub fn single_line(&mut self, text: &str, s: &TextStyle) -> Layout<Brush> {
        let mut b = self.lcx.ranged_builder(&mut self.fcx, text, 1.0, false);
        for p in style::properties(s) {
            b.push_default(p);
        }
        let mut layout = b.build(text);
        layout.break_all_lines(None);
        layout
    }

    /// Lays out `para` at `width`. `preedit` is inserted at a display offset;
    /// `after_item` says whether the caret there is after an inline item.
    pub fn build(
        &mut self,
        fonts: &EditorFonts,
        para: &Para,
        width: f32,
        preedit: Option<(usize, bool, &str)>,
        first: bool,
        stamp: u64,
    ) -> ParaLayout {
        let mut text = para.disp.clone();
        let mut flags = para.flags.clone();
        let mut range = None;
        if let Some((at, _, p)) = preedit.filter(|(_, _, p)| !p.is_empty()) {
            text.insert_str(at, p);
            let fill = if at > 0 { flags[at - 1] } else { 0 };
            flags.splice(at..at, std::iter::repeat_n(fill, p.len()));
            range = Some(at..at + p.len());
        }

        let mut boxes = Vec::new();
        let mut labels = Vec::new();
        let base = fonts.resolve(brush(para.look(), 0));
        for (i, seg) in para.segs.iter().enumerate() {
            let Seg::Item {
                disp, kind, label, ..
            } = seg
            else {
                continue;
            };
            let w = match kind {
                ItemKind::Reference => {
                    let s = pill_style(fonts);
                    let l = self.single_line(label, &s);
                    let (ascent, height) =
                        l.lines()
                            .next()
                            .map_or((s.size * 0.8, s.size * 1.2), |line| {
                                let m = line.metrics();
                                (m.baseline - m.block_min_coord, m.line_height)
                            });
                    labels.push((i, ascent, height));
                    l.width() + 2.0 * (PILL_PAD + PILL_GAP)
                }
                ItemKind::Task { .. } => base.size * TASK_WIDTH,
            };
            let index = match (&range, preedit) {
                (Some(r), Some((at, after, _))) if *disp > at || (*disp == at && !after) => {
                    disp + r.len()
                }
                _ => *disp,
            };
            boxes.push(InlineBox {
                id: i as u64,
                kind: InlineBoxKind::InFlow,
                index,
                width: w,
                height: 0.0,
                baseline: None,
                vertical_align: VerticalAlign::BASELINE,
            });
        }

        let ratio = fonts.line_height(para.look()) / base.size;
        let mut b = self.lcx.ranged_builder(&mut self.fcx, &text, 1.0, false);
        for p in style::properties(&base) {
            b.push_default(p);
        }
        b.push_default(style::line_height(ratio));
        b.push_default(StyleProperty::Brush(brush(para.look(), 0)));
        let mut at = 0;
        while at < flags.len() {
            let f = flags[at];
            let end = flags[at..]
                .iter()
                .position(|&g| g != f)
                .map_or(flags.len(), |n| at + n);
            if f != 0 {
                let s = fonts.resolve(brush(para.look(), f));
                for p in style::properties(&s) {
                    b.push(p, at..end);
                }
                b.push(StyleProperty::Brush(brush(para.look(), f)), at..end);
            }
            at = end;
        }
        for bx in boxes {
            b.push_inline_box(bx);
        }
        let mut layout = b.build(&text);
        layout.break_all_lines(Some(width.max(1.0)));
        layout.align(Alignment::Start, AlignmentOptions::default());

        let mut lines = Vec::new();
        let mut placed = Vec::new();
        for (li, line) in layout.lines().enumerate() {
            let m = line.metrics();
            lines.push(LineBox {
                top: m.block_min_coord,
                bottom: m.block_max_coord,
                baseline: m.baseline,
                ascent: m.baseline - m.content_block_min_coord,
                descent: m.content_block_max_coord - m.baseline,
            });
            for item in line.items() {
                if let PositionedLayoutItem::InlineBox(b) = item {
                    let seg = b.id as usize;
                    let (label_ascent, label_height) = labels
                        .iter()
                        .find(|(i, _, _)| *i == seg)
                        .map_or((0.0, 0.0), |(_, a, h)| (*a, *h));
                    placed.push(Placed {
                        seg,
                        x: b.x,
                        w: b.width,
                        line: li,
                        label_ascent,
                        label_height,
                    });
                }
            }
        }
        let line_height = fonts.line_height(para.look());
        if lines.is_empty() {
            let ascent = base.size * 0.8;
            lines.push(LineBox {
                top: 0.0,
                bottom: line_height,
                baseline: (line_height + ascent) / 2.0,
                ascent,
                descent: base.size * 0.2,
            });
        }
        let top = match para.look() {
            Block::Heading(_) if !first => base.size * 0.6,
            _ => 0.0,
        };
        let height = layout.height().max(line_height);
        ParaLayout {
            layout,
            text,
            preedit: range,
            lines,
            placed,
            y: 0.0,
            top,
            h: top + height,
            stamp,
            image: None,
        }
    }

    /// An image line drawn as a `w` by `h` image, with a gap above and below.
    pub fn image_block(&mut self, w: f32, h: f32, stamp: u64) -> ParaLayout {
        let b = self.lcx.ranged_builder(&mut self.fcx, "", 1.0, false);
        let mut layout = b.build("");
        layout.break_all_lines(None);
        let total = h + 2.0 * IMAGE_GAP;
        ParaLayout {
            layout,
            text: String::new(),
            preedit: None,
            lines: vec![LineBox {
                top: 0.0,
                bottom: total,
                baseline: IMAGE_GAP + h,
                ascent: h,
                descent: 0.0,
            }],
            placed: Vec::new(),
            y: 0.0,
            top: 0.0,
            h: total,
            stamp,
            image: Some((w, h)),
        }
    }
}

impl ParaLayout {
    /// The line that holds layout y `y`, clamped to the first and last.
    pub fn line_at(&self, y: f32) -> usize {
        self.lines
            .iter()
            .position(|l| y < l.bottom)
            .unwrap_or(self.lines.len() - 1)
    }

    /// The text runs, positioned relative to the paragraph's top left.
    pub fn runs(&self, fonts: &EditorFonts) -> Vec<Run> {
        let mut runs = Vec::new();
        for line in self.layout.lines() {
            let mut current = None;
            let mut consumed = 0;
            for item in line.items() {
                let PositionedLayoutItem::GlyphRun(gr) = item else {
                    continue;
                };
                let run = gr.run();
                if current != Some(run.index()) {
                    current = Some(run.index());
                    consumed = 0;
                }
                // A glyph run is the part of a shaping run in one style; find
                // its clusters by counting its glyphs off the run, in visual
                // order.
                let want = gr.glyphs().count();
                let mut taken = 0;
                let mut start = usize::MAX;
                let mut end = 0;
                for cluster in run.visual_clusters().skip(consumed) {
                    let glyphs = cluster.glyphs().count();
                    if taken >= want && glyphs > 0 {
                        break;
                    }
                    taken += glyphs;
                    consumed += 1;
                    let r = cluster.text_range();
                    start = start.min(r.start);
                    end = end.max(r.end);
                }
                if start >= end {
                    continue;
                }
                let text = self.text[start..end].trim_end_matches('\n');
                if text.trim().is_empty() {
                    continue;
                }
                let metrics = run.font_metrics();
                runs.push(Run {
                    x: gr.offset(),
                    y: self.top + gr.baseline() - metrics.ascent,
                    w: gr.advance(),
                    h: metrics.ascent + metrics.descent,
                    text: text.to_string(),
                    style: fonts.resolve(gr.style().brush),
                });
            }
        }
        runs
    }
}
