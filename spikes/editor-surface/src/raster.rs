//! Approach B: rasterise a paragraph's parley layout into an RGBA buffer with
//! swash, caching glyph masks.

use std::collections::HashMap;

use parley::{Layout, PositionedLayoutItem};
use slint::{Rgba8Pixel, SharedPixelBuffer};
use swash::scale::{image::Image as Mask, Render, ScaleContext, Source};
use swash::zeno::{Format, Vector};
use swash::FontRef;

use crate::surface::Brush;

#[derive(Hash, PartialEq, Eq, Clone, Copy)]
struct Key {
    font: u64,
    index: u32,
    glyph: u32,
    size_bits: u32,
    subpx: u8,
}

#[derive(Default)]
pub struct Rasterizer {
    ctx: ScaleContext,
    cache: HashMap<Key, Option<Mask>>,
}

impl Rasterizer {
    /// `w`, `h` in logical px; the buffer is `scale` times larger.
    pub fn paint(&mut self, layout: &Layout<Brush>, w: f32, h: f32, scale: f32) -> SharedPixelBuffer<Rgba8Pixel> {
        let pw = (w * scale).ceil().max(1.0) as u32;
        let ph = (h * scale).ceil().max(1.0) as u32;
        let mut buf = SharedPixelBuffer::<Rgba8Pixel>::new(pw, ph);
        let px = buf.make_mut_slice();
        let Self { ctx, cache } = self;
        for line in layout.lines() {
            for item in line.items() {
                let PositionedLayoutItem::GlyphRun(gr) = item else { continue };
                let run = gr.run();
                let font = run.font();
                let size = run.font_size() * scale;
                let coords = run.normalized_coords();
                let fref = FontRef::from_index(font.data.as_ref(), font.index as usize).unwrap();
                let mut scaler = ctx.builder(fref).size(size).hint(false).normalized_coords(coords).build();
                for g in gr.positioned_glyphs() {
                    let gx = g.x * scale;
                    let gy = g.y * scale;
                    let subpx = ((gx.fract()) * 4.0) as u8 & 3;
                    let key = Key { font: font.data.id(), index: font.index, glyph: g.id, size_bits: size.to_bits(), subpx };
                    if !cache.contains_key(&key) {
                        let mask = Render::new(&[Source::Outline])
                            .format(Format::Alpha)
                            .offset(Vector::new(subpx as f32 / 4.0, 0.0))
                            .render(&mut scaler, g.id as u16);
                        cache.insert(key, mask);
                    }
                    let Some(mask) = &cache[&key] else { continue };
                    let ox = gx.floor() as i32 + mask.placement.left;
                    let oy = gy.round() as i32 - mask.placement.top;
                    let (mw, mh) = (mask.placement.width as i32, mask.placement.height as i32);
                    for my in 0..mh {
                        let y = oy + my;
                        if y < 0 || y >= ph as i32 {
                            continue;
                        }
                        for mx in 0..mw {
                            let x = ox + mx;
                            if x < 0 || x >= pw as i32 {
                                continue;
                            }
                            let a = mask.data[(my * mw + mx) as usize] as u32;
                            if a == 0 {
                                continue;
                            }
                            let d = &mut px[(y as u32 * pw + x as u32) as usize];
                            // Text colour #1a1a1a, premultiplied, source over.
                            let inv = 255 - a;
                            let c = 0x1a * a / 255;
                            d.r = (c + d.r as u32 * inv / 255) as u8;
                            d.g = (c + d.g as u32 * inv / 255) as u8;
                            d.b = (c + d.b as u32 * inv / 255) as u8;
                            d.a = (a + d.a as u32 * inv / 255) as u8;
                        }
                    }
                }
            }
        }
        buf
    }

    pub fn cached_glyphs(&self) -> usize {
        self.cache.len()
    }
}
