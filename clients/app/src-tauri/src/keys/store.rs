// Small secrets kept on this device: the device key and the identity keys
// it trusts. The OS keychain (Secret Service, macOS Keychain, Windows
// Credential Manager) when the system has one; otherwise a file only this
// user can read in the app's data folder, which a copy of the disk exposes.
use std::fs;
use std::path::PathBuf;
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

static NO_KEYCHAIN: AtomicBool = AtomicBool::new(false);

pub fn keychain_unavailable() -> bool {
    NO_KEYCHAIN.load(Ordering::Relaxed)
}

// A dev build keeps entries apart from the installed app's.
fn account(name: &str) -> String {
    if cfg!(debug_assertions) { format!("{name}_dev") } else { name.to_string() }
}

fn entry(app: &AppHandle, name: &str) -> std::result::Result<keyring::Entry, keyring::Error> {
    keyring::Entry::new(&app.config().identifier, &account(name))
}

fn file(app: &AppHandle, name: &str) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(Error::other)?.join("keys");
    fs::create_dir_all(&dir).map_err(Error::other)?;
    Ok(dir.join(account(name)))
}

fn keychain_error(e: keyring::Error) -> Option<Error> {
    match e {
        keyring::Error::PlatformFailure(_) => {
            NO_KEYCHAIN.store(true, Ordering::Relaxed);
            None
        }
        keyring::Error::NoStorageAccess(_) => Some(Error {
            kind: "locked",
            message: "The system keychain did not give access to this device's keys. Unlock it and try again.".into(),
        }),
        e => Some(Error::other(e)),
    }
}

pub fn read(app: &AppHandle, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
    if !keychain_unavailable() {
        match entry(app, name).and_then(|e| e.get_secret()) {
            Ok(bytes) => return Ok(Some(Zeroizing::new(bytes))),
            // A run without a keychain may have left it in the file.
            Err(keyring::Error::NoEntry) => {}
            Err(e) => {
                if let Some(e) = keychain_error(e) {
                    return Err(e);
                }
            }
        }
    }
    match fs::read(file(app, name)?) {
        Ok(bytes) => Ok(Some(Zeroizing::new(bytes))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::other(e)),
    }
}

pub fn write(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<()> {
    if !keychain_unavailable() {
        match entry(app, name).and_then(|e| e.set_secret(bytes)) {
            Ok(()) => return Ok(()),
            Err(e) => {
                if let Some(e) = keychain_error(e) {
                    return Err(e);
                }
            }
        }
    }
    let path = file(app, name)?;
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
