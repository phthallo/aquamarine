//! System dialogs for choosing files and folders: files to import, where
//! to save an export, and the workspace folder.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::SystemPicker;

pub type Picked<T> = Pin<Box<dyn Future<Output = T>>>;

/// Opens the system's file and folder dialogs. Each answer is empty or
/// `None` when the user cancels.
pub trait Picker {
    /// Files to open, several at once, limited to `extensions` (without
    /// the dot).
    fn files(&self, title: &str, extensions: &[&str]) -> Picked<Vec<PathBuf>>;
    fn folder(&self, title: &str) -> Picked<Option<PathBuf>>;
    /// Where to save a file, starting from `name`.
    fn save(&self, title: &str, name: &str) -> Picked<Option<PathBuf>>;
}
