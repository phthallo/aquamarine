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
    // False only when the system has no keychain service at all, which is
    // the one case where secrets may go to the file.
    fn installed(&self) -> bool;
    // Asks the person, once per install, before the first secret goes to
    // the file.
    fn allow_file(&self) -> Result<()>;
}

// macOS and Windows always have one. On Linux, a Secret Service either
// runs or can be started by D-Bus; a reply that does not settle it counts
// as installed.
#[cfg(target_os = "linux")]
fn secret_service_installed() -> bool {
    use dbus::blocking::Connection;
    const SERVICE: &str = "org.freedesktop.secrets";
    let Ok(bus) = Connection::new_session() else { return false };
    let proxy = bus.with_proxy("org.freedesktop.DBus", "/org/freedesktop/DBus", std::time::Duration::from_secs(2));
    let owned: std::result::Result<(bool,), _> = proxy.method_call("org.freedesktop.DBus", "NameHasOwner", (SERVICE,));
    let startable: std::result::Result<(Vec<String>,), _> = proxy.method_call("org.freedesktop.DBus", "ListActivatableNames", ());
    match (owned, startable) {
        (Ok((false,)), Ok((names,))) => names.iter().any(|n| n == SERVICE),
        _ => true,
    }
}

#[cfg(not(target_os = "linux"))]
fn secret_service_installed() -> bool {
    true
}

struct System<'a>(&'a AppHandle);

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
        retried(|| keyring::Entry::new(&self.0.config().identifier, &account(name))?.get_secret())
    }
    fn set(&self, name: &str, bytes: &[u8]) -> std::result::Result<(), keyring::Error> {
        retried(|| keyring::Entry::new(&self.0.config().identifier, &account(name))?.set_secret(bytes))
    }
    fn installed(&self) -> bool {
        secret_service_installed()
    }
    fn allow_file(&self) -> Result<()> {
        super::ask(
            self.0,
            "No system keychain",
            "This computer has no system keychain, such as GNOME Keyring or KWallet. Aquamarine can keep this device's encryption keys in a file in its data folder instead. Anyone with a copy of this disk or a backup of that folder can read them.\n\nTo keep them out of a file, cancel, install a keychain and open Aquamarine again.".into(),
            "Keep keys in a file",
        )
    }
}

fn dir(app: &AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_data_dir().map_err(Error::other)?.join("keys");
    fs::create_dir_all(&dir).map_err(Error::other)?;
    Ok(dir)
}

pub fn read(app: &AppHandle, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>> {
    read_from(&System(app), &dir(app)?, name)
}

pub fn write(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<()> {
    write_to(&System(app), &dir(app)?, name, bytes)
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
    let file = dir.join(account(name));
    match keychain.get(name) {
        Ok(bytes) => {
            let bytes = Zeroizing::new(bytes);
            NO_KEYCHAIN.store(false, Ordering::Relaxed);
            mark(dir)?;
            Ok(Some(bytes))
        }
        // A run without a keychain may have left it in the file; it moves
        // into the keychain now that there is one.
        Err(keyring::Error::NoEntry) => {
            NO_KEYCHAIN.store(false, Ordering::Relaxed);
            mark(dir)?;
            let Some(bytes) = read_file(&file)? else { return Ok(None) };
            if keychain.set(name, &bytes).is_ok() {
                erase(&file);
            }
            Ok(Some(bytes))
        }
        Err(keyring::Error::PlatformFailure(_)) if marker(dir).exists() || keychain.installed() => Err(not_responding()),
        Err(keyring::Error::PlatformFailure(_)) => {
            NO_KEYCHAIN.store(true, Ordering::Relaxed);
            read_file(&file)
        }
        Err(e) => Err(keychain_error(e)),
    }
}

fn read_file(file: &Path) -> Result<Option<Zeroizing<Vec<u8>>>> {
    match fs::read(file) {
        Ok(bytes) => Ok(Some(Zeroizing::new(bytes))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::other(e)),
    }
}

// Overwrites before removing; on a copy-on-write or flash disk the old
// blocks may survive anyway.
fn erase(file: &Path) {
    if let Ok(meta) = fs::metadata(file) {
        let _ = fs::write(file, vec![0u8; meta.len() as usize]);
        let _ = fs::remove_file(file);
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
            erase(&dir.join(account(name)));
            return mark(dir);
        }
        // Secrets go to the file only on a system without a keychain, never
        // because one failed.
        Err(keyring::Error::PlatformFailure(_)) if marker(dir).exists() || keychain.installed() => return Err(not_responding()),
        Err(keyring::Error::PlatformFailure(_)) => NO_KEYCHAIN.store(true, Ordering::Relaxed),
        Err(e) => return Err(keychain_error(e)),
    }
    let allowed = dir.join(account("file-allowed"));
    if !allowed.exists() {
        keychain.allow_file().map_err(|e| Error {
            kind: e.kind,
            message: "Encryption stays off on this device until it has a system keychain, or you allow keeping its keys in a file.".into(),
        })?;
        fs::write(&allowed, b"").map_err(Error::other)?;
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
