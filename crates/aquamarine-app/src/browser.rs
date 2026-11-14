//! Opening web addresses in the system browser, for sign-in with GitHub and
//! for connecting an integration, whose OAuth pages run there.

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::SystemBrowser;

/// Where the app opens a web address.
pub trait Browser {
    /// A page to read beside the app.
    fn open(&self, url: &str) -> Result<(), String>;

    /// A sign-in (OAuth) page whose provider sends the user back to the
    /// server when done. The web app goes there itself and is loaded again
    /// on the way back.
    fn sign_in(&self, url: &str) -> Result<(), String> {
        self.open(url)
    }
}
