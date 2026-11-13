//! The session token lives in the system keychain, under the Tauri app's
//! service name, never in a plain file.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, mpsc};
use std::time::Duration;

use aquamarine_core::crypto;
use zeroize::Zeroizing;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KeychainError {
    /// Locked, or access refused: the person can unlock it and try again.
    Locked(String),
    /// The keychain service failed or is missing.
    Failed(String),
}

impl KeychainError {
    pub fn message(&self) -> &str {
        match self {
            KeychainError::Locked(m) | KeychainError::Failed(m) => m,
        }
    }
}

/// Calls block; the app makes them off the event loop.
pub trait Keychain: Send + Sync {
    fn get(&self, slot: &str) -> Result<Option<String>, KeychainError>;
    fn set(&self, slot: &str, value: &str) -> Result<(), KeychainError>;
    fn delete(&self, slot: &str) -> Result<(), KeychainError>;

    /// Bytes, such as the device key; base64 in a text slot unless the
    /// keychain stores bytes itself.
    fn get_secret(&self, slot: &str) -> Result<Option<Zeroizing<Vec<u8>>>, KeychainError> {
        let Some(text) = self.get(slot)?.map(Zeroizing::new) else {
            return Ok(None);
        };
        let bytes = crypto::decode(&text).map_err(|_| KeychainError::Failed(UNREADABLE.into()))?;
        Ok(Some(Zeroizing::new(bytes)))
    }

    fn set_secret(&self, slot: &str, bytes: &[u8]) -> Result<(), KeychainError> {
        self.set(slot, &Zeroizing::new(crypto::encode(bytes)))
    }
}

const UNREADABLE: &str = "A key in the system keychain could not be read.";

const SERVICE: &str = "app.aquamarine.desktop";

// A locked keychain asks to be unlocked, and the call waits for that. Some
// desktops never show the prompt, so the call would wait forever.
const KEYCHAIN_WAIT: Duration = Duration::from_secs(45);
pub const UNANSWERED: &str = "The system keychain is locked and did not ask for its password. Unlock it (on Linux, the \"Login\" keyring in your passwords app, or with gnome-keyring-daemon --unlock), then try again.";
const NO_ACCESS: &str =
    "The system keychain did not give access to this device's keys. Unlock it and try again.";
const NOT_RESPONDING: &str =
    "The system keychain is not responding, and this device's keys are in it. Try again.";

/// Set while a call that ran past the deadline is still waiting; later
/// calls fail at once instead of queueing behind it.
static WAITING: AtomicBool = AtomicBool::new(false);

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

/// Keeps values for this run only: "Sign in for this session only" when
/// the system keychain does not work.
#[derive(Default)]
pub struct MemoryKeychain {
    values: Mutex<HashMap<String, String>>,
}

impl Keychain for MemoryKeychain {
    fn get(&self, slot: &str) -> Result<Option<String>, KeychainError> {
        Ok(self.values.lock().unwrap().get(slot).cloned())
    }

    fn set(&self, slot: &str, value: &str) -> Result<(), KeychainError> {
        self.values
            .lock()
            .unwrap()
            .insert(slot.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, slot: &str) -> Result<(), KeychainError> {
        self.values.lock().unwrap().remove(slot);
        Ok(())
    }
}
