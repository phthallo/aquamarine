//! System dialogs for choosing files and folders: files to import, where
//! to save an export, and the workspace folder.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::SystemPicker;
#[cfg(target_arch = "wasm32")]
pub use crate::platform::WebPicker;

pub type Picked<T> = Pin<Box<dyn Future<Output = T>>>;

/// A chosen file, read whole. The web build has no paths, so a file is
/// known by its name.
pub struct PickedFile {
    pub name: String,
    /// The MIME type the browser reports; empty when it does not know, and
    /// always empty on desktop.
    pub mime: String,
    pub bytes: Vec<u8>,
}

/// Opens the system's file and folder dialogs.
pub trait Picker {
    /// Files to open, several at once, limited to `extensions` (without
    /// the dot). Empty when the user cancels; an error when a chosen file
    /// cannot be read.
    fn files(&self, title: &str, extensions: &[&str]) -> Picked<Result<Vec<PickedFile>, String>>;
    /// `None` when the user cancels, and always on the web.
    fn folder(&self, title: &str) -> Picked<Option<PathBuf>>;
    /// Saves `bytes` as a file, suggesting `name`: the name it was saved
    /// as, or `None` when the user cancels. On the web it is a download.
    fn save_bytes(
        &self,
        title: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Picked<Result<Option<String>, String>>;
}

/// Whether the file name `name` ends in `.ext`, in any case.
pub fn has_extension(name: &str, ext: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(_, e)| e.eq_ignore_ascii_case(ext))
}

#[cfg(test)]
mod tests {
    use super::has_extension;

    #[test]
    fn extensions_match_the_last_dot_in_any_case() {
        for (name, ext, matches) in [
            ("notes.md", "md", true),
            ("Notes.MD", "md", true),
            ("vault.tar.zip", "zip", true),
            ("notes.md.txt", "md", false),
            ("md", "md", false),
            ("notesmd", "md", false),
        ] {
            assert_eq!(has_extension(name, ext), matches, "{name} {ext}");
        }
    }
}
