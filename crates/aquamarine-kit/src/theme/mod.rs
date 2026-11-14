//! Themes: the JSON theme file, the look preferences that combine with it,
//! and applying the result to the `Theme` global of a running component.
//!
//! A theme file is JSON with `"format": "aquamarine-theme"` and
//! `"version": 2`. See `schema` for its fields; the files in `themes/` are
//! the stock themes.

pub mod color;
pub mod fonts;
pub mod resolve;
pub mod schema;

use std::fmt;
use std::path::Path;

use slint::ComponentHandle;

pub use resolve::{
    Accent, Density, Panels, Preferences, ResolvedTheme, Scheme, SchemePreference, resolve,
};
pub use schema::ThemeFile;

#[derive(Debug)]
pub enum ThemeError {
    Io(std::io::Error),
    /// The file is not a valid theme; the message names the line and column.
    Invalid(String),
}

impl fmt::Display for ThemeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ThemeError::Io(e) => write!(f, "cannot read theme file: {e}"),
            ThemeError::Invalid(e) => write!(f, "invalid theme file: {e}"),
        }
    }
}

impl std::error::Error for ThemeError {}

/// Parses and validates a theme file.
pub fn parse(json: &str) -> Result<ThemeFile, ThemeError> {
    serde_json::from_str(json).map_err(|e| ThemeError::Invalid(e.to_string()))
}

pub fn load(path: &Path) -> Result<ThemeFile, ThemeError> {
    parse(&std::fs::read_to_string(path).map_err(ThemeError::Io)?)
}

// `PRESET_SOURCES: &[(&str, &str)]`, the id and text of each file in themes/.
include!(concat!(env!("OUT_DIR"), "/presets.rs"));

/// The ids of the stock themes, in file name order.
pub fn preset_ids() -> impl Iterator<Item = &'static str> {
    PRESET_SOURCES.iter().map(|(id, _)| *id)
}

/// The stock theme `id`.
pub fn preset(id: &str) -> Option<Result<ThemeFile, ThemeError>> {
    PRESET_SOURCES
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, source)| parse(source))
}

/// The stock theme the app starts with.
pub fn default_theme() -> ThemeFile {
    preset("default")
        .expect("themes/default.json exists")
        .expect("themes/default.json is valid")
}

/// Sets the `Theme` global of `component`; every kit component in it
/// redraws with the new values.
pub fn apply<C: ComponentHandle>(component: &C, theme: &ResolvedTheme)
where
    for<'a> crate::Theme<'a>: slint::Global<'a, C>,
{
    let stack = |s: &[String]| fonts::pick(s.iter().map(String::as_str));
    let global = component.global::<crate::Theme>();
    global.set_font_family(stack(&theme.font));
    global.set_heading_font_family(stack(&theme.heading_font));
    global.set_mono_font_family(stack(&theme.mono_font));
    global.set_sans_font_family(stack(&theme.sans_font));
    global.set_serif_font_family(stack(&theme.serif_font));
    global.set_main(theme.main.clone());
    global.set_sidebar(theme.sidebar.clone());
    global.set_status_bar(theme.status_bar.clone());
    global.set_tab_strip(theme.tab_strip.clone());
    global.set_font_size(theme.font_size);
    global.set_space(theme.space);
    global.set_row(theme.row);
    global.set_motion(theme.motion.clone());
    global.set_dark(theme.scheme == Scheme::Dark);
}
