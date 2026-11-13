//! System dialogs for choosing files and folders: files to import, where
//! to save an export, and the workspace folder.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;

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

/// The system's dialogs; on Linux the XDG desktop portal.
pub struct SystemPicker;

impl Picker for SystemPicker {
    fn files(&self, title: &str, extensions: &[&str]) -> Picked<Vec<PathBuf>> {
        let dialog = rfd::AsyncFileDialog::new()
            .set_title(title)
            .add_filter(extensions.join(", "), extensions);
        Box::pin(async move {
            dialog
                .pick_files()
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|f| f.path().to_path_buf())
                .collect()
        })
    }

    fn folder(&self, title: &str) -> Picked<Option<PathBuf>> {
        let dialog = rfd::AsyncFileDialog::new().set_title(title);
        Box::pin(async move { dialog.pick_folder().await.map(|f| f.path().to_path_buf()) })
    }

    fn save(&self, title: &str, name: &str) -> Picked<Option<PathBuf>> {
        let dialog = rfd::AsyncFileDialog::new()
            .set_title(title)
            .set_file_name(name);
        Box::pin(async move { dialog.save_file().await.map(|f| f.path().to_path_buf()) })
    }
}
