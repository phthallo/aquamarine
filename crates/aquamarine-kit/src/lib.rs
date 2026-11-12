//! Aquamarine's UI component kit: every element the app or an extension can
//! show, defined in `ui/*.slint`.

slint::include_modules!();

#[cfg(feature = "render")]
pub mod compare;
#[cfg(feature = "render")]
pub mod render;
pub mod shortcuts;
pub mod text;
pub mod theme;
