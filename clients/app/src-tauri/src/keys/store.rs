// Small secrets kept on this device: the device key and the identity keys
// it trusts. The OS keychain (Secret Service, macOS Keychain, Windows
// Credential Manager) when the system has one; otherwise a file only this
// user can read in the app's data folder, which a copy of the disk exposes.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

// `kind` tells the webview what to do: "locked" (the keychain refused
// access or its unlock prompt was dismissed; ask again), "declined" (the
// person said no in a confirmation dialog), "untrusted" (the server sent
// keys this device cannot trust) or "other".
#[derive(Serialize, Debug)]
pub struct Error {
    pub kind: &'static str,
    pub message: String,
}

impl Error {
    pub fn other(e: impl ToString) -> Self {
        Error { kind: "other", message: e.to_string() }
    }
    pub fn untrusted(e: impl ToString) -> Self {
        Error { kind: "untrusted", message: e.to_string() }
    }
}

impl From<String> for Error {
    fn from(e: String) -> Self {
        Error::other(e)
    }
}

impl From<&str> for Error {
    fn from(e: &str) -> Self {
        Error::other(e)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

// Whether the last keychain call fell back to the file, for the status the
// webview shows. Each call tries the keychain again.
static NO_KEYCHAIN: AtomicBool = AtomicBool::new(false);

pub fn keychain_unavailable() -> bool {
    NO_KEYCHAIN.load(Ordering::Relaxed)
}

// A dev build keeps entries apart from the installed app's.
fn account(name: &str) -> String {
    if cfg!(debug_assertions) { format!("{name}_dev") } else { name.to_string() }
}

pub(crate) trait Keychain {
    fn get(&self, name: &str) -> std::result::Result<Vec<u8>, keyring::Error>;
    fn set(&self, name: &str, bytes: &[u8]) -> std::result::Result<(), keyring::Error>;
}

struct System<'a>(&'a str);

// A Secret Service that is starting up or restarting fails for a moment.
fn retried<T>(call: impl Fn() -> std::result::Result<T, keyring::Error>) -> std::result::Result<T, keyring::Error> {
    let mut result = call();
    for _ in 0..3 {
        if !matches!(result, Err(keyring::Error::PlatformFailure(_))) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
        result = call();
    }
    result
}

impl Keychain for System<'_> {
    fn get(&self, name: &str) -> std::result::Result<Vec<u8>, keyring::Error> {
        retried(|| keyring::Entry::new(self.0, &account(name))?.get_secret())
    }
    fn set(&self, name: &str, bytes: &[u8]) -> std::result::Result<(), keyring::Error> {
        retried(|| keyring::Entry::new(self.0, &account(name))?.set_secret(bytes))
    }
}

fn dir(app: &AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(Error::other)?.join("keys");
    fs::create_dir_all(&dir).map_err(Error::other)?;
    Ok(dir)
}

pub fn read(app: &AppHandle, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
    read_from(&System(&app.config().identifier), &dir(app)?, name)
}

pub fn write(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<()> {
    write_to(&System(&app.config().identifier), &dir(app)?, name, bytes)
}

fn not_responding() -> Error {
    Error { kind: "locked", message: "The system keychain is not responding, and this device's keys are in it. Try again.".into() }
}

// A marker file records that this install keeps its secrets in the
// keychain. Without it, a keychain that fails would read as "no key here",
// and the app would make a new device key or trust an account key without
// its pin. An install from before the marker gets it on its first
// keychain read; `prime` makes that read at startup.
fn marker(dir: &Path) -> PathBuf {
    dir.join(account("in-keychain"))
}

fn mark(dir: &Path) -> Result<()> {
    let path = marker(dir);
    if path.exists() { Ok(()) } else { fs::write(path, b"").map_err(Error::other) }
}

// Reads `name` once in the background so the marker is set before the app
// relies on it.
pub fn prime(app: &AppHandle, name: &'static str) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = read(&app, name);
    });
}

pub(crate) fn read_from(keychain: &impl Keychain, dir: &Path, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
    match keychain.get(name) {
        Ok(bytes) => {
            let bytes = Zeroizing::new(bytes);
            NO_KEYCHAIN.store(false, Ordering::Relaxed);
            mark(dir)?;
            return Ok(Some(bytes));
        }
        // A run without a keychain may have left it in the file.
        Err(keyring::Error::NoEntry) => {}
        Err(keyring::Error::PlatformFailure(_)) if marker(dir).exists() => return Err(not_responding()),
        Err(keyring::Error::PlatformFailure(_)) => NO_KEYCHAIN.store(true, Ordering::Relaxed),
        Err(e) => return Err(keychain_error(e)),
    }
    match fs::read(dir.join(account(name))) {
        Ok(bytes) => Ok(Some(Zeroizing::new(bytes))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::other(e)),
    }
}

fn keychain_error(e: keyring::Error) -> Error {
    match e {
        keyring::Error::NoStorageAccess(_) => Error {
            kind: "locked",
            message: "The system keychain did not give access to this device's keys. Unlock it and try again.".into(),
        },
        e => Error::other(e),
    }
}

pub(crate) fn write_to(keychain: &impl Keychain, dir: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    match keychain.set(name, bytes) {
        Ok(()) => {
            NO_KEYCHAIN.store(false, Ordering::Relaxed);
            return mark(dir);
        }
        // Once secrets are in the keychain, a failing keychain does not move
        // them to the file.
        Err(keyring::Error::PlatformFailure(_)) if marker(dir).exists() => return Err(not_responding()),
        Err(keyring::Error::PlatformFailure(_)) => NO_KEYCHAIN.store(true, Ordering::Relaxed),
        Err(e) => return Err(keychain_error(e)),
    }
    let path = dir.join(account(name));
    let tmp = path.with_extension("tmp");
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut out = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp).map_err(Error::other)?;
        out.write_all(bytes).map_err(Error::other)?;
        out.sync_all().map_err(Error::other)?;
    }
    #[cfg(not(unix))]
    fs::write(&tmp, bytes).map_err(Error::other)?;
    fs::rename(&tmp, &path).map_err(Error::other)
}
