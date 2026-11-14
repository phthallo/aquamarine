//! Columns Rails declares with `encrypts` (`ActiveRecord::Encryption` as
//! config/initializers/encryption.rb and `load_defaults 8.1` set it up):
//! AES-256-GCM with a random IV, the key derived from
//! `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` and
//! `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT` by PBKDF2-SHA256, text over
//! 140 bytes zlib-compressed first, stored as Rails' JSON message.
use std::io::{Read, Write};
use std::sync::OnceLock;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;

use crate::ApiError;

const ITERATIONS: u32 = 1 << 16;
const COMPRESS_OVER: usize = 140;
const TAG_LEN: usize = 16;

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

fn cipher() -> Result<&'static Aes256Gcm, Error> {
    static CIPHER: OnceLock<Option<Aes256Gcm>> = OnceLock::new();
    CIPHER
        .get_or_init(|| {
            let primary = std::env::var("AQUAMARINE_ENCRYPTION_PRIMARY_KEY").ok()?;
            let salt = std::env::var("AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT").ok()?;
            let key = derive(primary.as_bytes(), salt.as_bytes());
            Aes256Gcm::new_from_slice(&key).ok()
        })
        .as_ref()
        .ok_or(Error::NoKey)
}

/// `ActiveSupport::KeyGenerator#generate_key`: PBKDF2-HMAC-SHA256, one
/// block, as long as an AES-256 key.
fn derive(password: &[u8], salt: &[u8]) -> [u8; 32] {
    let prf = <Hmac<Sha256> as Mac>::new_from_slice(password).expect("HMAC takes any key length");
    let mut mac = prf.clone();
    mac.update(salt);
    mac.update(&1u32.to_be_bytes());
    let mut block: [u8; 32] = mac.finalize().into_bytes().into();
    let mut out = block;
    for _ in 1..ITERATIONS {
        let mut mac = prf.clone();
        mac.update(&block);
        block = mac.finalize().into_bytes().into();
        out.iter_mut().zip(block).for_each(|(o, b)| *o ^= b);
    }
    out
}

/// What Rails writes to the column for `clear`.
pub fn encrypt(clear: &str) -> Result<String, Error> {
    let cipher = cipher()?;
    let compressed = clear.len() > COMPRESS_OVER;
    let data = if compressed {
        let mut encoder =
            flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        encoder
            .write_all(clear.as_bytes())
            .map_err(|_| Error::Decryption)?;
        encoder.finish().map_err(|_| Error::Decryption)?
    } else {
        clear.as_bytes().to_vec()
    };
    let mut iv = [0u8; 12];
    getrandom::getrandom(&mut iv).map_err(|_| Error::NoKey)?;
    let mut sealed = cipher
        .encrypt(Nonce::from_slice(&iv), data.as_slice())
        .map_err(|_| Error::Decryption)?;
    let tag = sealed.split_off(sealed.len() - TAG_LEN);
    let extra = if compressed { r#","c":true"# } else { "" };
    Ok(format!(
        r#"{{"p":"{}","h":{{"iv":"{}","at":"{}"{extra}}}}}"#,
        STANDARD.encode(&sealed),
        STANDARD.encode(iv),
        STANDARD.encode(tag),
    ))
}

/// The clear text of a stored message.
pub fn decrypt(stored: &str) -> Result<String, Error> {
    let cipher = cipher()?;
    let message: Value = serde_json::from_str(stored).map_err(|_| Error::Decryption)?;
    let bytes = |value: Option<&Value>| -> Result<Vec<u8>, Error> {
        let text = value.and_then(Value::as_str).ok_or(Error::Decryption)?;
        STANDARD.decode(text).map_err(|_| Error::Decryption)
    };
    let headers = message.get("h").ok_or(Error::Decryption)?;
    // An envelope-encrypted message ("k") needs a key provider Rails is not
    // configured with here.
    if headers.get("k").is_some() {
        return Err(Error::Decryption);
    }
    let iv = bytes(headers.get("iv"))?;
    let tag = bytes(headers.get("at"))?;
    if iv.len() != 12 || tag.len() != TAG_LEN {
        return Err(Error::Decryption);
    }
    let mut sealed = bytes(message.get("p"))?;
    sealed.extend_from_slice(&tag);
    let data = cipher
        .decrypt(Nonce::from_slice(&iv), sealed.as_slice())
        .map_err(|_| Error::Decryption)?;
    let data = if headers.get("c") == Some(&Value::Bool(true)) {
        let mut out = Vec::new();
        flate2::read::ZlibDecoder::new(data.as_slice())
            .read_to_end(&mut out)
            .map_err(|_| Error::Decryption)?;
        out
    } else {
        data
    };
    String::from_utf8(data).map_err(|_| Error::Decryption)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Written by Rails' Encryptor with the test environment's fallback keys
    // (config/initializers/encryption.rb); the second one is compressed.
    const RAILS_SHORT: &str = r#"{"p":"9b4a9DxqP2sZ/ntpdUM14cEPZ9s=","h":{"iv":"nW3J26X7ktOWWKj+","at":"UVnLp1FPNy7LURTKkWo2OA=="}}"#;
    const RAILS_LONG: &str = r#"{"p":"gcmSAn5BT2by9ZLMoWNPio1SVQ==","h":{"iv":"LLfO8f1GwpmvUfeb","at":"xJh2LXP6JmxPBlxmyU+QaQ==","c":true}}"#;

    #[test]
    fn opens_what_rails_wrote_and_writes_what_it_opens() {
        // SAFETY: no other test in this binary reads these variables.
        unsafe {
            std::env::set_var(
                "AQUAMARINE_ENCRYPTION_PRIMARY_KEY",
                "aquamarine-test-key-not-for-production",
            );
            std::env::set_var(
                "AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT",
                "aquamarine-test-key-not-for-production",
            );
        }
        assert_eq!(decrypt(RAILS_SHORT).unwrap(), "sk-rails-vector-5678");
        let long = format!("sk-{}WXYZ", "ab".repeat(80));
        assert_eq!(decrypt(RAILS_LONG).unwrap(), long);
        let mut tampered = RAILS_SHORT.replace("UVnL", "UVnM");
        assert_eq!(decrypt(&tampered), Err(Error::Decryption));
        tampered = encrypt(&long).unwrap();
        assert!(tampered.ends_with(r#","c":true}}"#));
        assert_eq!(decrypt(&tampered).unwrap(), long);
    }
}
