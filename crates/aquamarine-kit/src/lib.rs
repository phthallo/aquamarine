//! Aquamarine's UI component kit: every element the app or an extension can
//! show, defined in `ui/*.slint`.
//!
//! This crate compiles only `ui/shared.slint`, the globals and types its Rust
//! code sets. A crate that shows kit components compiles them itself with
//! slint-build's `experimental-module-builds` feature and imports
//! `@aquamarine_kit`; see `aquamarine-kit-gallery`.

slint::include_modules!();

pub mod editor;
pub mod extension;
pub mod image_input;
pub mod shortcuts;
pub mod suggest;
pub mod text;
pub mod theme;
