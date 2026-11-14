//! Columns Rails declares with `encrypts`, for routes that read them
//! outside `AppState`: the same [`at_rest::Key`] the server loads at start.
use std::sync::OnceLock;

use axum::http::StatusCode;

use crate::at_rest::{self, Key};
use crate::{ApiError, verifier};

#[derive(Debug, PartialEq)]
pub enum Error {
    /// The key variables are not set.
    NoKey,
    /// Not a message this key opens.
    Decryption,
}

impl From<Error> for ApiError {
    fn from(error: Error) -> Self {
        match error {
            Error::NoKey => tracing::error!(
                "AQUAMARINE_ENCRYPTION_PRIMARY_KEY and AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT must be set"
            ),
            Error::Decryption => tracing::error!("an encrypted column did not decrypt"),
        }
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
    }
}

fn key() -> Result<&'static Key, Error> {
    static KEY: OnceLock<Option<Key>> = OnceLock::new();
    KEY.get_or_init(|| Key::from_env().ok())
        .as_ref()
        .ok_or(Error::NoKey)
}

/// A key for signing `purpose`'s messages, derived from the primary key
/// with `purpose` as the salt. Slow: callers keep it.
pub fn signing_key(purpose: &str) -> Result<[u8; 32], Error> {
    let primary =
        at_rest::setting("AQUAMARINE_ENCRYPTION_PRIMARY_KEY").map_err(|_| Error::NoKey)?;
    let mut key = [0u8; 32];
    verifier::pbkdf2_sha256(
        primary.as_bytes(),
        purpose.as_bytes(),
        at_rest::ITERATIONS,
        &mut key,
    );
    Ok(key)
}

/// What Rails writes to the column for `clear`.
pub fn encrypt(clear: &str) -> Result<String, Error> {
    Ok(key()?.encrypt(clear))
}

/// The clear text of a stored message.
pub fn decrypt(stored: &str) -> Result<String, Error> {
    key()?.decrypt(stored).map_err(|_| Error::Decryption)
}
