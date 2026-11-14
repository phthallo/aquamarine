//! The desktop build: threads, the file system, the system keychain, HTTP
//! with ureq, and the system's browser and dialogs.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use aquamarine_core::store::{Request, Response, StorageError, Unreachable};
use aquamarine_core::workspace_folder::{Folder, FolderError};
use zeroize::Zeroizing;

use crate::api::{Backend, HttpRequest, Reply, TIMEOUT};
use crate::browser::Browser;
use crate::keychain::{Keychain, KeychainError, UNANSWERED};
use crate::picker::{Picked, PickedFile, Picker};

/// Runs blocking `call` on a thread, so the window stays responsive while
/// it waits. `None` when the thread panicked.
pub(crate) async fn off_thread<R: Send + 'static>(
    call: impl FnOnce() -> R + Send + 'static,
) -> Option<R> {
    let (tx, rx) = futures_channel::oneshot::channel();
    std::thread::spawn(move || {
        let _ = tx.send(call());
    });
    rx.await.ok()
}

/// Milliseconds since the Unix epoch.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// The IANA name of this device's timezone, or "UTC".
pub(crate) fn device_timezone() -> String {
    if let Ok(tz) = std::env::var("TZ")
        && tz.contains('/')
    {
        return tz.trim_start_matches(':').to_string();
    }
    std::fs::read_link("/etc/localtime")
        .ok()
        .and_then(|target| {
            let target = target.to_string_lossy().into_owned();
            target
                .split_once("zoneinfo/")
                .map(|(_, name)| name.to_string())
        })
        .unwrap_or_else(|| "UTC".to_string())
}

/// The system's folder for app data.
pub(crate) fn data_dir() -> PathBuf {
    let env = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let home = env("HOME").unwrap_or_default();
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else if cfg!(windows) {
        env("APPDATA").unwrap_or(home)
    } else {
        env("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share"))
    }
}

/// HTTP with ureq, one thread per request so the event loop never waits.
pub struct Http {
    agent: ureq::Agent,
}

impl Http {
    pub fn new() -> Http {
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(TIMEOUT))
            .http_status_as_error(false)
            .build();
        Http {
            agent: config.into(),
        }
    }
}

impl Default for Http {
    fn default() -> Self {
        Http::new()
    }
}

impl Backend for Http {
    fn send(&self, server: &str, request: Request) -> Reply {
        self.run(HttpRequest::new(server, request))
    }

    fn get(&self, url: &str) -> Reply {
        self.run(HttpRequest::get(url))
    }
}

impl Http {
    fn run(&self, http: HttpRequest) -> Reply {
        let (tx, rx) = futures_channel::oneshot::channel();
        let agent = self.agent.clone();
        std::thread::spawn(move || {
            let _ = tx.send(send_blocking(&agent, http));
        });
        Box::pin(async move { rx.await.unwrap_or(Err(Unreachable)) })
    }
}

fn send_blocking(agent: &ureq::Agent, http: HttpRequest) -> Result<Response, Unreachable> {
    let mut builder = ureq::http::Request::builder()
        .method(http.method)
        .uri(&http.url);
    for (name, value) in &http.headers {
        builder = builder.header(*name, value);
    }
    let result = match http.body {
        Some(body) => {
            let req = builder.body(body).map_err(|_| Unreachable)?;
            agent.run(req)
        }
        None => {
            let req = builder.body(()).map_err(|_| Unreachable)?;
            agent.run(req)
        }
    };
    let mut response = result.map_err(|_| Unreachable)?;
    let status = response.status().as_u16();
    let body = response
        .body_mut()
        .read_to_string()
        .map_err(|_| Unreachable)?;
    Ok(Response { status, body })
}

const SERVICE: &str = "app.aquamarine.desktop";

// A locked keychain asks to be unlocked, and the call waits for that. Some
// desktops never show the prompt, so the call would wait forever.
const KEYCHAIN_WAIT: Duration = Duration::from_secs(45);
const NO_ACCESS: &str =
    "The system keychain did not give access to this device's keys. Unlock it and try again.";
const NOT_RESPONDING: &str =
    "The system keychain is not responding, and this device's keys are in it. Try again.";

/// Set while a call that ran past the deadline is still waiting; later
/// calls fail at once instead of queueing behind it.
static WAITING: AtomicBool = AtomicBool::new(false);

/// The session token lives in the system keychain, under the Tauri app's
/// service name, never in a plain file.
pub struct SystemKeychain;

fn account(slot: &str) -> String {
    if cfg!(debug_assertions) {
        format!("{slot}_dev")
    } else {
        slot.to_string()
    }
}

// A Secret Service that is starting up or restarting fails for a moment.
fn retried<T>(call: impl Fn() -> keyring::Result<T>) -> keyring::Result<T> {
    let mut result = call();
    for _ in 0..3 {
        if !matches!(result, Err(keyring::Error::PlatformFailure(_))) {
            break;
        }
        std::thread::sleep(Duration::from_millis(300));
        result = call();
    }
    result
}

fn within_deadline<T: Send + 'static>(
    call: impl FnOnce() -> keyring::Result<T> + Send + 'static,
) -> Result<T, KeychainError> {
    if WAITING.load(Ordering::Relaxed) {
        return Err(KeychainError::Locked(UNANSWERED.into()));
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(call());
        WAITING.store(false, Ordering::Relaxed);
    });
    let result = rx.recv_timeout(KEYCHAIN_WAIT).or_else(|_| {
        WAITING.store(true, Ordering::Relaxed);
        // The call may have answered between the timeout and the store above.
        rx.try_recv()
            .inspect(|_| WAITING.store(false, Ordering::Relaxed))
            .map_err(|_| KeychainError::Locked(UNANSWERED.into()))
    })?;
    result.map_err(|e| match e {
        keyring::Error::NoStorageAccess(_) => KeychainError::Locked(NO_ACCESS.into()),
        _ => KeychainError::Failed(NOT_RESPONDING.into()),
    })
}

impl Keychain for SystemKeychain {
    fn get(&self, slot: &str) -> Result<Option<String>, KeychainError> {
        let user = account(slot);
        within_deadline(move || {
            match retried(|| keyring::Entry::new(SERVICE, &user)?.get_password()) {
                Ok(value) => Ok(Some(value)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(e),
            }
        })
    }

    fn set(&self, slot: &str, value: &str) -> Result<(), KeychainError> {
        let (user, value) = (account(slot), value.to_string());
        within_deadline(move || {
            retried(|| keyring::Entry::new(SERVICE, &user)?.set_password(&value))
        })
    }

    fn delete(&self, slot: &str) -> Result<(), KeychainError> {
        let user = account(slot);
        within_deadline(move || {
            match retried(|| keyring::Entry::new(SERVICE, &user)?.delete_credential()) {
                Err(keyring::Error::NoEntry) => Ok(()),
                other => other,
            }
        })
    }

    // Raw bytes, as the Tauri app writes the device key and pins, so either
    // app reads what the other wrote.
    fn get_secret(&self, slot: &str) -> Result<Option<Zeroizing<Vec<u8>>>, KeychainError> {
        let user = account(slot);
        within_deadline(move || {
            match retried(|| keyring::Entry::new(SERVICE, &user)?.get_secret()) {
                Ok(bytes) => Ok(Some(Zeroizing::new(bytes))),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(e),
            }
        })
    }

    fn set_secret(&self, slot: &str, bytes: &[u8]) -> Result<(), KeychainError> {
        let (user, bytes) = (account(slot), Zeroizing::new(bytes.to_vec()));
        within_deadline(move || retried(|| keyring::Entry::new(SERVICE, &user)?.set_secret(&bytes)))
    }
}

/// The system's default browser.
pub struct SystemBrowser;

impl Browser for SystemBrowser {
    fn open(&self, url: &str) -> Result<(), String> {
        let command = if cfg!(target_os = "macos") {
            std::process::Command::new("open").arg(url).spawn()
        } else if cfg!(windows) {
            std::process::Command::new("cmd")
                .args(["/C", "start", "", url])
                .spawn()
        } else {
            std::process::Command::new("xdg-open").arg(url).spawn()
        };
        command
            .map(drop)
            .map_err(|e| format!("Could not open the browser: {e}"))
    }
}

/// A window has no address bar, so routes are not kept in one.
pub(crate) struct History;

impl History {
    pub(crate) fn new() -> History {
        History
    }

    pub(crate) fn start(&self) -> Option<crate::route::Route> {
        None
    }

    pub(crate) fn shown(&self, _route: &crate::route::Route) {}

    pub(crate) fn listen(&self, _show: impl Fn(crate::route::Route) + 'static) {}
}

/// The system's dialogs; on Linux the XDG desktop portal.
pub struct SystemPicker;

impl Picker for SystemPicker {
    fn files(&self, title: &str, extensions: &[&str]) -> Picked<Result<Vec<PickedFile>, String>> {
        let dialog = rfd::AsyncFileDialog::new()
            .set_title(title)
            .add_filter(extensions.join(", "), extensions);
        Box::pin(async move {
            let paths: Vec<PathBuf> = dialog
                .pick_files()
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|f| f.path().to_path_buf())
                .collect();
            if paths.is_empty() {
                return Ok(Vec::new());
            }
            off_thread(move || {
                paths
                    .iter()
                    .map(|path| {
                        Ok(PickedFile {
                            name: file_name(path),
                            mime: String::new(),
                            bytes: std::fs::read(path).map_err(|e| e.to_string())?,
                        })
                    })
                    .collect()
            })
            .await
            .unwrap_or_else(|| Err("The files could not be read.".to_string()))
        })
    }

    fn folder(&self, title: &str) -> Picked<Option<PathBuf>> {
        let dialog = rfd::AsyncFileDialog::new().set_title(title);
        Box::pin(async move { dialog.pick_folder().await.map(|f| f.path().to_path_buf()) })
    }

    fn save_bytes(
        &self,
        title: &str,
        name: &str,
        bytes: Vec<u8>,
    ) -> Picked<Result<Option<String>, String>> {
        let dialog = rfd::AsyncFileDialog::new()
            .set_title(title)
            .set_file_name(name);
        Box::pin(async move {
            let Some(path) = dialog.save_file().await.map(|f| f.path().to_path_buf()) else {
                return Ok(None);
            };
            let saved = file_name(&path);
            off_thread(move || {
                std::fs::write(&path, bytes).map_err(|e| format!("Could not save: {e}"))
            })
            .await
            .unwrap_or_else(|| Err("Could not save.".to_string()))
            .map(|()| Some(saved))
        })
    }
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// One file per key in `dir`.
#[derive(Clone)]
pub struct Files {
    dir: PathBuf,
}

impl Files {
    pub fn new(dir: &Path) -> Files {
        Files {
            dir: dir.to_path_buf(),
        }
    }

    fn path(&self, key: &str) -> PathBuf {
        let name: String = key
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        self.dir.join(format!("{name}.json"))
    }

    pub fn get(&self, key: &str) -> Option<String> {
        std::fs::read_to_string(self.path(key)).ok()
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), StorageError> {
        let error = |e: std::io::Error| StorageError(e.to_string());
        std::fs::create_dir_all(&self.dir).map_err(error)?;
        let path = self.path(key);
        let partial = path.with_extension("json.partial");
        std::fs::write(&partial, value).map_err(error)?;
        std::fs::rename(&partial, &path).map_err(error)
    }

    pub fn remove(&self, key: &str) {
        let _ = std::fs::remove_file(self.path(key));
    }
}

/// The core's `Folder` over a directory on disk. Each call runs on a
/// thread, so a large folder does not freeze the window; the core awaits
/// one call at a time, so they never overlap.
pub(crate) struct DiskFolder {
    pub root: PathBuf,
}

fn error(e: std::io::Error) -> FolderError {
    FolderError(e.to_string())
}

/// Runs `call` on a thread; only paths and text cross over.
async fn on_thread<R: Send + 'static>(
    call: impl FnOnce() -> std::io::Result<R> + Send + 'static,
) -> Result<R, FolderError> {
    off_thread(call)
        .await
        .unwrap_or_else(|| Err(std::io::Error::other("The folder thread stopped.")))
        .map_err(error)
}

impl DiskFolder {
    fn at(&self, path: &str) -> PathBuf {
        path.split('/')
            .filter(|p| !p.is_empty())
            .fold(self.root.clone(), |at, p| at.join(p))
    }
}

fn list_into(dir: &Path, prefix: &str, out: &mut Vec<String>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        // Hidden entries are never notes; `.git` alone can be large.
        if name.starts_with('.') {
            continue;
        }
        let path = format!("{prefix}{name}");
        let kind = entry.file_type()?;
        if kind.is_dir() {
            list_into(&entry.path(), &format!("{path}/"), out)?;
        } else if kind.is_file() {
            out.push(path);
        }
    }
    Ok(())
}

impl Folder for DiskFolder {
    async fn list(&self) -> Result<Vec<String>, FolderError> {
        let root = self.root.clone();
        on_thread(move || {
            let mut out = Vec::new();
            if root.is_dir() {
                list_into(&root, "", &mut out)?;
            }
            Ok(out)
        })
        .await
    }

    async fn read(&self, path: &str) -> Result<Option<String>, FolderError> {
        let at = self.at(path);
        on_thread(move || match std::fs::read(at) {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        })
        .await
    }

    async fn write(&self, path: &str, text: &str) -> Result<(), FolderError> {
        let (at, root, text) = (self.at(path), self.root.clone(), text.to_string());
        on_thread(move || {
            let dir = at.parent().unwrap_or(&root);
            std::fs::create_dir_all(dir)?;
            let name = at.file_name().unwrap_or_default().to_string_lossy();
            let partial = dir.join(format!(".{name}.partial"));
            std::fs::write(&partial, text)?;
            std::fs::rename(&partial, &at)
        })
        .await
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FolderError> {
        let (from, to) = (self.at(from), self.at(to));
        on_thread(move || {
            if let Some(dir) = to.parent() {
                std::fs::create_dir_all(dir)?;
            }
            match std::fs::rename(from, to) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            }
        })
        .await
    }

    async fn remove(&self, path: &str) -> Result<(), FolderError> {
        let at = self.at(path);
        on_thread(move || match std::fs::remove_file(at) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        })
        .await
    }
}
