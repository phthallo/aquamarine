//! The session token lives in the system keychain, under the Tauri app's
//! service name, never in a plain file.

use std::collections::HashMap;
use std::sync::Mutex;

use aquamarine_core::crypto;
use zeroize::Zeroizing;

#[cfg(not(target_arch = "wasm32"))]
pub use crate::platform::SystemKeychain;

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

pub const UNANSWERED: &str = "The system keychain is locked and did not ask for its password. Unlock it (on Linux, the \"Login\" keyring in your passwords app, or with gnome-keyring-daemon --unlock), then try again.";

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
