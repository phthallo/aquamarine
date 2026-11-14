//! Opening web addresses in the system browser, for sign-in with GitHub and
//! for connecting an integration, whose OAuth pages run there.

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::SystemBrowser;

/// Where the app opens a web address.
pub trait Browser {
    fn open(&self, url: &str) -> Result<(), String>;
}
