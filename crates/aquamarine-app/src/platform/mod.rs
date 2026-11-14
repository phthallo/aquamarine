//! What differs between the desktop build and the web (wasm32) build. The
//! traits the screens use (`Backend`, `Keychain`, `Browser`, `Picker`,
//! `Storage`) stay in their own modules; their implementations live here.

#[cfg(not(target_arch = "wasm32"))]
mod desktop;
#[cfg(not(target_arch = "wasm32"))]
pub use desktop::*;

#[cfg(target_arch = "wasm32")]
mod web;
#[cfg(target_arch = "wasm32")]
pub use web::*;
