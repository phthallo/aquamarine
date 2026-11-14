//! Where the store keeps its data: the session in the keychain, everything
//! else in JSON files in the app's data folder.

use std::sync::Arc;

use aquamarine_core::store::{Storage, StorageError};

pub use crate::platform::Files;

use crate::keychain::{Keychain, KeychainError};

/// The store's key for the token and workspace id.
pub const SESSION: &str = "session";
/// The keychain slot that holds it.
pub const SESSION_SLOT: &str = "session";

/// The store's `Storage`. The session read at start is held in memory;
/// changes to it go to the keychain in order, on desktop on a thread so the
/// event loop never waits for the keychain.
pub struct AppStorage {
    files: Files,
    session: Option<String>,
    write: Box<dyn Fn(Option<String>)>,
}

impl AppStorage {
    /// `failed` is called when the keychain refuses a write, on desktop on
    /// the writer thread.
    pub fn new(
        files: Files,
        session: Option<String>,
        keychain: Arc<dyn Keychain>,
        failed: impl Fn(KeychainError) + Send + 'static,
    ) -> AppStorage {
        let save = move |value: Option<String>| {
            let result = match value {
                Some(value) => keychain.set(SESSION_SLOT, &value),
                None => keychain.delete(SESSION_SLOT),
            };
            if let Err(e) = result {
                failed(e);
            }
        };
        AppStorage {
            files,
            session,
            write: writer(save),
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn writer(save: impl Fn(Option<String>) + Send + 'static) -> Box<dyn Fn(Option<String>)> {
    let (writes, rx) = std::sync::mpsc::channel::<Option<String>>();
    std::thread::spawn(move || {
        for value in rx {
            save(value);
        }
    });
    Box::new(move |value| {
        let _ = writes.send(value);
    })
}

// No threads on the web; the web keychain answers at once.
#[cfg(target_arch = "wasm32")]
fn writer(save: impl Fn(Option<String>) + Send + 'static) -> Box<dyn Fn(Option<String>)> {
    Box::new(save)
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
            (self.write)(Some(value.to_string()));
            return Ok(());
        }
        self.files.set(key, value)
    }

    fn remove(&mut self, key: &str) {
        if key == SESSION {
            self.session = None;
            (self.write)(None);
            return;
        }
        self.files.remove(key);
    }
}
