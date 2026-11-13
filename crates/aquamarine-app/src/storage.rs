//! Where the store keeps its data: the session in the keychain, everything
//! else in JSON files in the app's data folder.

use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};

use aquamarine_core::store::{Storage, StorageError};

use crate::keychain::{Keychain, KeychainError};

/// The store's key for the token and workspace id.
pub const SESSION: &str = "session";
/// The keychain slot that holds it.
pub const SESSION_SLOT: &str = "session";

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

/// The store's `Storage`. The session read at start is held in memory;
/// changes to it go to the keychain on a thread, in order, so the event
/// loop never waits for the keychain.
pub struct AppStorage {
    files: Files,
    session: Option<String>,
    writes: mpsc::Sender<Option<String>>,
}

impl AppStorage {
    /// `failed` is called on the writer thread when the keychain refuses a
    /// write.
    pub fn new(
        files: Files,
        session: Option<String>,
        keychain: Arc<dyn Keychain>,
        failed: impl Fn(KeychainError) + Send + 'static,
    ) -> AppStorage {
        let (writes, rx) = mpsc::channel::<Option<String>>();
        std::thread::spawn(move || {
            for value in rx {
                let result = match value {
                    Some(value) => keychain.set(SESSION_SLOT, &value),
                    None => keychain.delete(SESSION_SLOT),
                };
                if let Err(e) = result {
                    failed(e);
                }
            }
        });
        AppStorage {
            files,
            session,
            writes,
        }
    }
}

impl Storage for AppStorage {
    fn get(&self, key: &str) -> Option<String> {
        if key == SESSION {
            return self.session.clone();
        }
        self.files.get(key)
    }

    fn set(&mut self, key: &str, value: &str) -> Result<(), StorageError> {
        if key == SESSION {
            self.session = Some(value.to_string());
            let _ = self.writes.send(Some(value.to_string()));
            return Ok(());
        }
        self.files.set(key, value)
    }

    fn remove(&mut self, key: &str) {
        if key == SESSION {
            self.session = None;
            let _ = self.writes.send(None);
            return;
        }
        self.files.remove(key);
    }
}
