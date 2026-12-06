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
/// is not an encrypted message is the clear text itself. One shaped like a
/// message that does not open (another key, or tampered) is an error, never
/// used as clear text.
pub fn decrypt_or_plain(stored: &str) -> Result<String, Error> {
    let key = key()?;
    match key.decrypt(stored) {
        Ok(clear) => Ok(clear),
        Err(_) if sealed_shape(stored) => Err(Error::Decryption),
        Err(_) => Ok(stored.to_string()),
    }
}

/// Whether `stored` is a JSON object with the `p` and `h` of a message.
fn sealed_shape(stored: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(stored)
        .ok()
        .is_some_and(|v| v.get("p").is_some() && v.get("h").is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clear_text_and_sealed_values_open() {
        assert_eq!(decrypt_or_plain("ABC123").unwrap(), "ABC123");
        assert_eq!(decrypt_or_plain("{\"a\":1}").unwrap(), "{\"a\":1}");
        let sealed = encrypt("whsec_1").unwrap();
        assert_eq!(decrypt_or_plain(&sealed).unwrap(), "whsec_1");
    }

    #[test]
    fn a_sealed_value_that_does_not_open_is_an_error() {
        let mut sealed: serde_json::Value =
            serde_json::from_str(&encrypt("whsec_1").unwrap()).unwrap();
        sealed["h"]["at"] = serde_json::json!("AAAAAAAAAAAAAAAAAAAAAA==");
        assert_eq!(
            decrypt_or_plain(&sealed.to_string()),
            Err(Error::Decryption)
        );
    }
}
