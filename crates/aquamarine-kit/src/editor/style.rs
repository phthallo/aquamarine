//! The one style table both text shapers read. parley lays a paragraph out
//! with these styles and Slint draws each run with the same family, size,
//! weight and slant, so their glyph positions agree.

use std::borrow::Cow;

use parley::{
    FontFamily, FontFamilyName, FontStyle, FontWeight, GenericFamily, LineHeight, StyleProperty,
};

/// A parley brush: the block style in the high byte, inline flags in the low.
pub(crate) type Brush = u16;

pub(crate) mod flag {
    pub const STRONG: u8 = 1;
    pub const EMPHASIS: u8 = 2;
    pub const STRIKE: u8 = 4;
    pub const CODE: u8 = 8;
    pub const LINK: u8 = 32;
    pub const HIGHLIGHT: u8 = 64;
}

/// The block a paragraph belongs to, which sets its base style.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Block {
    Body,
    Heading(u8),
    Code,
    Frontmatter,
    /// Any line in source mode.
    Source,
}

impl Block {
    fn code(self) -> u16 {
        match self {
            Block::Body => 0,
            Block::Heading(level) => u16::from(level.clamp(1, 6)),
            Block::Code => 7,
            Block::Frontmatter => 8,
            Block::Source => 9,
        }
    }

    fn from_code(code: u16) -> Block {
        match code {
            1..=6 => Block::Heading(code as u8),
            7 => Block::Code,
            8 => Block::Frontmatter,
            9 => Block::Source,
            _ => Block::Body,
        }
    }
}

pub(crate) fn brush(block: Block, flags: u8) -> Brush {
    (block.code() << 8) | u16::from(flags)
}

/// Which palette colour a run is drawn in. The Slint side maps these to
/// the theme palette, so a theme change recolours without a new layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Ink = 0,
    Muted = 1,
    Link = 2,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextStyle {
    /// Empty for Slint's default font, as `font-family` takes it.
    pub family: String,
    pub size: f32,
    pub weight: u16,
    pub italic: bool,
    pub tone: Tone,
    /// Drawn on a highlight fill, like a marker pen.
    pub highlight: bool,
}

/// The fonts and sizes the editor draws a note with, taken from the
/// theme's prose look and font families.
#[derive(Clone, Debug, PartialEq)]
pub struct EditorFonts {
    pub body: String,
    pub heading: String,
    pub mono: String,
    pub size: f32,
    pub line_height: f32,
}

impl Default for EditorFonts {
    fn default() -> EditorFonts {
        EditorFonts {
            body: String::new(),
            heading: String::new(),
            mono: String::new(),
            size: 16.0,
            line_height: 1.6,
        }
    }
}

const HEADING_SCALE: [f32; 6] = [1.6, 1.35, 1.17, 1.0, 1.0, 1.0];
const CODE_SCALE: f32 = 0.9;

impl EditorFonts {
    pub(crate) fn resolve(&self, brush: Brush) -> TextStyle {
        let block = Block::from_code(brush >> 8);
        let flags = (brush & 0xff) as u8;
        let mut style = match block {
            Block::Body => TextStyle {
                family: self.body.clone(),
                size: self.size,
                weight: 400,
                italic: false,
                tone: Tone::Ink,
                highlight: false,
            },
            Block::Heading(level) => TextStyle {
                family: self.heading.clone(),
                size: self.size * HEADING_SCALE[usize::from(level.clamp(1, 6)) - 1],
                weight: 700,
                italic: false,
                tone: Tone::Ink,
                highlight: false,
            },
            Block::Code | Block::Source => TextStyle {
                family: self.mono.clone(),
                size: self.size * CODE_SCALE,
                weight: 400,
                italic: false,
                tone: Tone::Ink,
                highlight: false,
            },
            Block::Frontmatter => TextStyle {
                family: self.mono.clone(),
                size: self.size * CODE_SCALE,
                weight: 400,
                italic: false,
                tone: Tone::Muted,
                highlight: false,
            },
        };
        if flags & flag::STRONG != 0 {
            style.weight = 700;
        }
        if flags & flag::EMPHASIS != 0 {
            style.italic = true;
        }
        if flags & flag::CODE != 0 && block != Block::Code {
            style.family = self.mono.clone();
            style.size *= CODE_SCALE;
        }
        if flags & flag::LINK != 0 {
            style.tone = Tone::Link;
        }
        if flags & flag::HIGHLIGHT != 0 {
            style.highlight = true;
        }
        if flags & flag::STRIKE != 0 {
            style.tone = Tone::Muted;
        }
        style
    }

    /// The distance between baselines in a paragraph of `block`.
    pub(crate) fn line_height(&self, block: Block) -> f32 {
        let size = self.resolve(brush(block, 0)).size;
        match block {
            Block::Heading(_) => size * self.line_height.min(1.3),
            _ => size * self.line_height,
        }
    }
}

/// The family list Slint's text layout uses for `family`: the family, then
/// its fallbacks.
pub(crate) fn families(family: &str) -> FontFamily<'static> {
    let mut list = Vec::with_capacity(3);
    if !family.is_empty() {
        list.push(FontFamilyName::Named(Cow::Owned(family.to_string())));
    }
    list.push(FontFamilyName::Generic(GenericFamily::SansSerif));
    list.push(FontFamilyName::Generic(GenericFamily::SystemUi));
    FontFamily::List(Cow::Owned(list))
}

/// The parley properties for `style`, except line height.
pub(crate) fn properties(style: &TextStyle) -> [StyleProperty<'static, Brush>; 4] {
    [
        StyleProperty::FontFamily(families(&style.family)),
        StyleProperty::FontSize(style.size),
        StyleProperty::FontWeight(FontWeight::new(f32::from(style.weight))),
        StyleProperty::FontStyle(if style.italic {
            FontStyle::Italic
        } else {
            FontStyle::Normal
        }),
    ]
}

pub(crate) fn line_height(ratio: f32) -> StyleProperty<'static, Brush> {
    StyleProperty::LineHeight(LineHeight::FontSizeRelative(ratio))
}
