//! The web build (wasm32-unknown-unknown). The browser gives a wasm module
//! no threads, file system or processes, so most of this answers "not
//! available on the web" until the web implementations replace it
//! (docs/web-build-plan.md, units W3 to W7).

use std::path::{Path, PathBuf};

use aquamarine_core::store::{Request, StorageError, Unreachable};
use aquamarine_core::workspace_folder::{Folder, FolderError};

use crate::api::{Backend, Reply};
use crate::browser::Browser;
use crate::picker::{Picked, Picker};

const NOT_ON_WEB: &str = "This is not available on the web.";

/// Runs `call` at once: there are no threads, so a long call holds up the
/// page until it returns.
pub(crate) async fn off_thread<R: Send + 'static>(
    call: impl FnOnce() -> R + Send + 'static,
) -> Option<R> {
    Some(call())
}

/// Milliseconds since the Unix epoch, from the browser's clock.
pub(crate) fn now_ms() -> i64 {
    js_sys::Date::now() as i64
}

pub(crate) fn device_timezone() -> String {
    "UTC".to_string()
}

/// The server, the browser and the file dialogs, before the web build has
/// its own: every request is unreachable and every dialog is cancelled.
pub struct Unavailable;

impl Backend for Unavailable {
    fn send(&self, _server: &str, _request: Request) -> Reply {
        Box::pin(async { Err(Unreachable) })
    }
}

impl Browser for Unavailable {
    fn open(&self, _url: &str) -> Result<(), String> {
        Err(NOT_ON_WEB.to_string())
    }
}

impl Picker for Unavailable {
    fn files(&self, _title: &str, _extensions: &[&str]) -> Picked<Vec<PathBuf>> {
        Box::pin(async { Vec::new() })
    }

    fn folder(&self, _title: &str) -> Picked<Option<PathBuf>> {
        Box::pin(async { None })
    }

    fn save(&self, _title: &str, _name: &str) -> Picked<Option<PathBuf>> {
        Box::pin(async { None })
    }
}

/// Keeps nothing: every read is empty and every write fails.
#[derive(Clone)]
pub struct Files;

impl Files {
    pub fn new(_dir: &Path) -> Files {
        Files
    }

    pub fn get(&self, _key: &str) -> Option<String> {
        None
    }

    pub fn set(&self, _key: &str, _value: &str) -> Result<(), StorageError> {
        Err(StorageError(NOT_ON_WEB.to_string()))
    }

    pub fn remove(&self, _key: &str) {}
}

/// No workspace folder on the web: browsers other than Chromium cannot
/// write to a local folder.
pub(crate) struct DiskFolder {
    #[allow(dead_code)]
    pub root: PathBuf,
}

fn not_on_web<T>() -> Result<T, FolderError> {
    Err(FolderError(NOT_ON_WEB.to_string()))
}

impl Folder for DiskFolder {
    async fn list(&self) -> Result<Vec<String>, FolderError> {
        not_on_web()
    }

    async fn read(&self, _path: &str) -> Result<Option<String>, FolderError> {
        not_on_web()
    }

    async fn write(&self, _path: &str, _text: &str) -> Result<(), FolderError> {
        not_on_web()
    }

    async fn rename(&self, _from: &str, _to: &str) -> Result<(), FolderError> {
        not_on_web()
    }

    async fn remove(&self, _path: &str) -> Result<(), FolderError> {
        not_on_web()
    }
}

/// Extensions run in QuickJS, which does not build for wasm32. On the web
/// none run until they get a browser Worker runtime.
pub(crate) mod extensions {
    use std::path::PathBuf;
    use std::rc::Rc;

    use crate::{AppState, AppWindow};

    pub(crate) const PREFIX: &str = "ext:";

    pub(crate) struct Extensions;

    impl Extensions {
        pub(crate) fn new(_dir: PathBuf) -> Extensions {
            Extensions
        }
    }

    pub(crate) fn connect(_state: &Rc<AppState>, _window: &AppWindow) {}

    pub(crate) fn start(_state: &AppState) {}

    pub(crate) fn stop(_state: &AppState) {}

    pub(crate) fn tray(_state: &AppState) -> Vec<(String, String)> {
        Vec::new()
    }

    pub(crate) fn widget_name(_state: &AppState, _kind: &str) -> Option<String> {
        None
    }

    pub(crate) fn widget_view(
        _state: &AppState,
        _pane: u64,
        _kind: &str,
        _open: Option<&str>,
    ) -> Result<Option<i32>, &'static str> {
        Err("Extensions are not available on the web.")
    }

    pub(crate) fn keep(_state: &AppState, _panes: &[u64]) {}

    pub(crate) fn redraw(_state: &AppState) {}
}
