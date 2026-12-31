//! Rails' Active Record encryption (`encrypts :data`) for the columns the
//! server keeps encrypted at rest. AES-256-GCM under a key PBKDF2-HMAC-SHA256
//! derives from the primary key and salt (2^16 rounds, Rails 8.1 defaults).
//! A value is `{"p": payload, "h": {"iv", "at", "c"}}` with base64 fields;
//! clear text over 140 bytes is zlib-deflated first and marked `"c": true`.
use std::io::{Read, Write};
use std::sync::Arc;

use aes_gcm::Aes256Gcm;
use aes_gcm::aead::{Aead, KeyInit, Payload};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use serde_json::{Value, json};

use crate::verifier;

pub(crate) const ITERATIONS: u32 = 1 << 16;
const COMPRESS_OVER: usize = 140;
const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;

/// An encryption key variable, or outside production (`AQUAMARINE_ENV`,
/// default development) the fixed key Rails uses in that environment.
pub(crate) fn setting(name: &str) -> Result<String, String> {
    // An empty value, such as an unset `${VAR}` in a compose file, would
    // derive a key anyone can compute.
    match std::env::var(name) {
        Ok(value) if !value.is_empty() => Ok(value),
        _ => fallback(name),
    }
}

/// What an unset key variable `name` falls back to: the fixed key outside
/// production, else an error.
pub(crate) fn fallback(name: &str) -> Result<String, String> {
    let env = std::env::var("AQUAMARINE_ENV").unwrap_or_else(|_| "development".into());
    (env != "production")
        .then(|| format!("aquamarine-{env}-key-not-for-production"))
        .ok_or_else(|| format!("{name} is not set"))
}

/// The derived key. It has no `Debug`, so it never reaches a log.
#[derive(Clone)]
pub struct Key(Arc<[u8; 32]>);

/// A stored value this key cannot open, or one that is not an encrypted
/// message (Rails' `ActiveRecord::Encryption::Errors::Decryption`).
#[derive(Debug)]
pub struct Undecryptable;

impl Key {
    /// `AQUAMARINE_ENCRYPTION_PRIMARY_KEY` and
    /// `AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT`, as
    /// config/initializers/encryption.rb reads them. Outside production
    /// (`AQUAMARINE_ENV`, default development) each falls back to the fixed
    /// key Rails uses in that environment.
    pub fn from_env() -> Result<Self, String> {
        let primary = setting("AQUAMARINE_ENCRYPTION_PRIMARY_KEY")?;
        let salt = setting("AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT")?;
        Ok(Self::derive(primary.as_bytes(), salt.as_bytes()))
    }

    /// `ActiveSupport::KeyGenerator#generate_key(salt, 32)`: one PBKDF2 block.
    pub fn derive(password: &[u8], salt: &[u8]) -> Self {
        let mut key = [0u8; 32];
        verifier::pbkdf2_sha256(password, salt, ITERATIONS, &mut key);
        Self(Arc::new(key))
    }

    fn cipher(&self) -> Aes256Gcm {
        Aes256Gcm::new_from_slice(&self.0[..]).expect("a 32-byte key")
    }

    pub fn encrypt(&self, clear: &str) -> String {
        let (bytes, compressed) = if clear.len() > COMPRESS_OVER {
            let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
            encoder
                .write_all(clear.as_bytes())
                .expect("writing to memory");
            (encoder.finish().expect("writing to memory"), true)
        } else {
            (clear.as_bytes().to_vec(), false)
        };
        let mut iv = [0u8; IV_BYTES];
        getrandom::getrandom(&mut iv).expect("the system random source failed");
        let mut sealed = self
            .cipher()
            .encrypt(
                (&iv).into(),
                Payload {
                    msg: &bytes,
                    aad: b"",
                },
            )
            .expect("AES-GCM encrypts any length this server stores");
        let tag = sealed.split_off(sealed.len() - TAG_BYTES);
        let mut headers = json!({ "iv": STANDARD.encode(iv), "at": STANDARD.encode(tag) });
        if compressed {
            headers["c"] = Value::Bool(true);
        }
        json!({ "p": STANDARD.encode(&sealed), "h": headers }).to_string()
    }

    pub fn decrypt(&self, stored: &str) -> Result<String, Undecryptable> {
        let message: Value = serde_json::from_str(stored).map_err(|_| Undecryptable)?;
        let field = |value: Option<&Value>| -> Result<Vec<u8>, Undecryptable> {
            let text = value.and_then(Value::as_str).ok_or(Undecryptable)?;
            STANDARD.decode(text).map_err(|_| Undecryptable)
        };
        let headers = message.get("h").ok_or(Undecryptable)?;
        let mut sealed = field(message.get("p"))?;
        let iv = field(headers.get("iv"))?;
        let tag = field(headers.get("at"))?;
        if iv.len() != IV_BYTES || tag.len() != TAG_BYTES {
            return Err(Undecryptable);
        }
        sealed.extend_from_slice(&tag);
        let opened = self
            .cipher()
            .decrypt(
                iv.as_slice().try_into().map_err(|_| Undecryptable)?,
                Payload {
                    msg: &sealed,
                    aad: b"",
                },
            )
            .map_err(|_| Undecryptable)?;
        let opened = if headers.get("c") == Some(&Value::Bool(true)) {
            let mut inflated = Vec::new();
            ZlibDecoder::new(&opened[..])
                .read_to_end(&mut inflated)
                .map_err(|_| Undecryptable)?;
            inflated
        } else {
            opened
        };
        String::from_utf8(opened).map_err(|_| Undecryptable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_key() -> Key {
        let fixed = b"aquamarine-test-key-not-for-production";
        Key::derive(fixed, fixed)
    }

    #[test]
    fn short_and_long_values_round_trip() {
        let key = test_key();
        let long = "x".repeat(500);
        for clear in ["", "{\"name\":\"Lee\"}", long.as_str()] {
            let stored = key.encrypt(clear);
            assert_eq!(key.decrypt(&stored).unwrap(), clear);
        }
        let stored: Value = serde_json::from_str(&key.encrypt(&long)).unwrap();
        assert_eq!(stored["h"]["c"], json!(true));
    }

    #[test]
    fn values_rails_wrote_open() {
        // Written by `ExtensionRecord.new(data: ...)` under RAILS_ENV=test.
        let key = test_key();
        assert_eq!(key.decrypt(RAILS_SHORT).unwrap(), "{\"name\":\"Lee\"}");
        assert_eq!(
            key.decrypt(RAILS_LONG).unwrap(),
            format!("{{\"name\":\"{}\"}}", "Lee ".repeat(50))
        );
        // Written by Rails' Encryptor for an AI provider's API key.
        assert_eq!(key.decrypt(RAILS_API_KEY).unwrap(), "sk-rails-vector-5678");
        assert_eq!(
            key.decrypt(RAILS_LONG_API_KEY).unwrap(),
            format!("sk-{}WXYZ", "ab".repeat(80))
        );
    }

    #[test]
    fn tampered_or_foreign_values_refuse() {
        let key = test_key();
        let mut stored: Value = serde_json::from_str(&key.encrypt("secret")).unwrap();
        stored["h"]["at"] = json!(STANDARD.encode([0u8; 16]));
        assert!(key.decrypt(&stored.to_string()).is_err());
        assert!(key.decrypt("{\"name\":\"plain\"}").is_err());
        assert!(
            Key::derive(b"other", b"other")
                .decrypt(&key.encrypt("x"))
                .is_err()
        );
    }

    const RAILS_SHORT: &str = r#"{"p":"3ph2Aa5svt28bInj50Y=","h":{"iv":"tmj7iZeDpXmeDJI5","at":"mqAHY7qlJrXouQUuLPSnfQ=="}}"#;
    const RAILS_LONG: &str = r#"{"p":"oU4T8dLyqto18Lo/+B0N634cRi4i8SywuA==","h":{"iv":"NWAjLomT/qx5I3Ew","at":"8rFZ0GMH7WUFPG2DwCwmnw==","c":true}}"#;
    const RAILS_API_KEY: &str = r#"{"p":"9b4a9DxqP2sZ/ntpdUM14cEPZ9s=","h":{"iv":"nW3J26X7ktOWWKj+","at":"UVnLp1FPNy7LURTKkWo2OA=="}}"#;
    const RAILS_LONG_API_KEY: &str = r#"{"p":"gcmSAn5BT2by9ZLMoWNPio1SVQ==","h":{"iv":"LLfO8f1GwpmvUfeb","at":"xJh2LXP6JmxPBlxmyU+QaQ==","c":true}}"#;
}
