//! Columns Rails declares with `encrypts`, for routes that read them
//! outside `AppState`: the same [`at_rest::Key`] the server loads at start.
use std::sync::OnceLock;

use axum::http::StatusCode;

use crate::ApiError;
use crate::at_rest::Key;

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

pub(crate) fn key() -> Result<&'static Key, Error> {
    static KEY: OnceLock<Option<Key>> = OnceLock::new();
    KEY.get_or_init(|| Key::from_env().ok())
        .as_ref()
        .ok_or(Error::NoKey)
}

/// What Rails writes to the column for `clear`.
pub fn encrypt(clear: &str) -> Result<String, Error> {
    Ok(key()?.encrypt(clear))
}

/// The clear text of a stored message.
pub fn decrypt(stored: &str) -> Result<String, Error> {
    key()?.decrypt(stored).map_err(|_| Error::Decryption)
}

/// [`decrypt`] for a column that older rows hold in the clear: a value that
/// is not an encrypted message is the clear text itself.
pub fn decrypt_or_plain(stored: &str) -> Result<String, Error> {
    Ok(key()?
        .decrypt(stored)
        .unwrap_or_else(|_| stored.to_string()))
}
