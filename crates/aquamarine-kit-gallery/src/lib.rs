//! A gallery of every kit component (`ui/gallery.slint`), rendered to images
//! with the harness in aquamarine-kit-render.

slint::include_modules!();

pub mod editor_stage;
pub mod extension_stage;
pub mod render;

pub use aquamarine_kit_render::compare;
