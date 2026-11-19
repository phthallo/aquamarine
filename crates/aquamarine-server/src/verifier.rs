//! `Rails.application.message_verifier(purpose)` as `load_defaults 8.1`
//! sets it up: the key is PBKDF2-HMAC-SHA256 of `SECRET_KEY_BASE` with the
//! purpose as salt (1000 rounds, 64 bytes), and a message is
//! `base64(json)--hex(HMAC-SHA1)`, where the JSON is
//! `{"_rails":{"data":...,"exp":...}}`. With the same `SECRET_KEY_BASE`
//! the two servers read each other's messages.
//!
//! `SECRET_KEY_BASE` is the one secret every signed message and cookie is
//! keyed from, so they survive a restart.
use std::sync::OnceLock;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, SecondsFormat, Utc};
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha1::Sha1;
use sha2::Sha256;

use crate::at_rest;

const ROUNDS: u32 = 1000;
const KEY_LEN: usize = 64;
const DIGEST_HEX_LEN: usize = 40;

/// `SECRET_KEY_BASE`, or outside production the fixed value
/// [`at_rest::fallback`] gives. An empty value counts as unset.
pub(crate) fn check_secret_key_base() -> Result<String, String> {
    match std::env::var("SECRET_KEY_BASE") {
        Ok(secret) if !secret.is_empty() => Ok(secret),
        _ => at_rest::fallback("SECRET_KEY_BASE"),
    }
}

/// [`check_secret_key_base`], which `Config::from_env` runs before the
/// server starts, so it cannot fail here.
pub(crate) fn secret_key_base() -> &'static [u8] {
    static SECRET: OnceLock<Vec<u8>> = OnceLock::new();
    SECRET.get_or_init(|| {
        check_secret_key_base()
            .expect("SECRET_KEY_BASE is checked when the server starts")
            .into_bytes()
    })
}

/// A 32-byte HMAC key for this server's own `purpose` tokens:
/// PBKDF2-HMAC-SHA256 of `SECRET_KEY_BASE` with the purpose as salt. Its
/// rounds differ from [`Verifier`]'s, so it never equals a verifier key for
/// the same purpose. Slow: callers keep it.
pub(crate) fn signing_key(purpose: &str) -> [u8; 32] {
    let mut key = [0u8; 32];
    pbkdf2_sha256(
        secret_key_base(),
        purpose.as_bytes(),
        at_rest::ITERATIONS,
        &mut key,
    );
    key
}

/// `ActiveSupport::KeyGenerator#generate_key` with SHA-256 as the PRF.
pub fn pbkdf2_sha256(password: &[u8], salt: &[u8], rounds: u32, out: &mut [u8]) {
    let prf = <Hmac<Sha256> as Mac>::new_from_slice(password).expect("HMAC takes any key length");
    for (index, chunk) in out.chunks_mut(32).enumerate() {
        let mut mac = prf.clone();
        mac.update(salt);
        mac.update(&(index as u32 + 1).to_be_bytes());
        let mut block: [u8; 32] = mac.finalize().into_bytes().into();
        let mut sum = block;
        for _ in 1..rounds {
            let mut mac = prf.clone();
            mac.update(&block);
            block = mac.finalize().into_bytes().into();
            sum.iter_mut().zip(block).for_each(|(s, b)| *s ^= b);
        }
        chunk.copy_from_slice(&sum[..chunk.len()]);
    }
}

pub struct Verifier {
    key: [u8; KEY_LEN],
}

impl Verifier {
    pub fn new(purpose: &str) -> Self {
        Self::with_secret(secret_key_base(), purpose)
    }

    fn with_secret(secret: &[u8], purpose: &str) -> Self {
        let mut key = [0u8; KEY_LEN];
        pbkdf2_sha256(secret, purpose.as_bytes(), ROUNDS, &mut key);
        Self { key }
    }

    fn digest(&self, data: &str) -> String {
        let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(&self.key).expect("any key length");
        mac.update(data.as_bytes());
        mac.finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    /// `generate(data, expires_in:)`.
    pub fn generate(&self, data: Value, expires_in: Duration) -> String {
        self.generate_for(data, expires_in, None)
    }

    /// `generate(data, expires_in:, purpose:)`; a signed cookie's purpose
    /// is `cookie.<name>`.
    pub fn generate_for(&self, data: Value, expires_in: Duration, purpose: Option<&str>) -> String {
        let exp = Utc::now() + expires_in;
        let mut envelope = json!({
            "data": data,
            "exp": exp.to_rfc3339_opts(SecondsFormat::Millis, true),
        });
        if let Some(purpose) = purpose {
            envelope["pur"] = json!(purpose);
        }
        let message = json!({ "_rails": envelope });
        let encoded = STANDARD.encode(message.to_string());
        let digest = self.digest(&encoded);
        format!("{encoded}--{digest}")
    }

    /// `verified(token)`: the data, or `None` for a message that is
    /// tampered with, malformed or expired.
    pub fn verified(&self, token: &str) -> Option<Value> {
        self.verified_for(token, None)
    }

    /// `verified(token, purpose:)`: also `None` when the message was made
    /// for another purpose.
    pub fn verified_for(&self, token: &str, purpose: Option<&str>) -> Option<Value> {
        let split = token.len().checked_sub(DIGEST_HEX_LEN + 2)?;
        let (encoded, rest) = (token.get(..split)?, token.get(split..)?);
        let digest = rest.strip_prefix("--")?;
        if !constant_time_eq(self.digest(encoded).as_bytes(), digest.as_bytes()) {
            return None;
        }
        let message: Value = serde_json::from_slice(&STANDARD.decode(encoded).ok()?).ok()?;
        let Some(envelope) = message.get("_rails") else {
            return purpose.is_none().then_some(message);
        };
        let same_purpose = match (envelope.get("pur").filter(|p| !p.is_null()), purpose) {
            (None, None) => true,
            (Some(sent), Some(wanted)) => sent.as_str() == Some(wanted),
            _ => false,
        };
        if !same_purpose {
            return None;
        }
        if let Some(exp) = envelope.get("exp").filter(|e| !e.is_null()) {
            let exp = DateTime::parse_from_rfc3339(exp.as_str()?).ok()?;
            if exp <= Utc::now() {
                return None;
            }
        }
        Some(envelope.get("data").cloned().unwrap_or(Value::Null))
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &[u8] = b"contract-secret-key-base";

    // `Rails.application.message_verifier("webauthn_registration")
    // .generate("rails-challenge", expires_in: 100.years)` with
    // SECRET_KEY_BASE=contract-secret-key-base.
    const RAILS_TOKEN: &str = include_str!("../tests/fixtures/rails_verifier_token.txt");

    #[test]
    fn reads_what_rails_signed() {
        let verifier = Verifier::with_secret(SECRET, "webauthn_registration");
        assert_eq!(
            verifier.verified(RAILS_TOKEN.trim()),
            Some(json!("rails-challenge"))
        );
        let other = Verifier::with_secret(SECRET, "oauth_start");
        assert_eq!(other.verified(RAILS_TOKEN.trim()), None);
    }

    #[test]
    fn refuses_tampered_and_expired_messages() {
        let verifier = Verifier::with_secret(SECRET, "webauthn_registration");
        let token = verifier.generate(json!("abc"), Duration::from_secs(60));
        assert_eq!(verifier.verified(&token), Some(json!("abc")));
        let (encoded, digest) = token.split_once("--").unwrap();
        let forged = STANDARD.encode(
            String::from_utf8(STANDARD.decode(encoded).unwrap())
                .unwrap()
                .replace("abc", "abd"),
        );
        assert_eq!(verifier.verified(&format!("{forged}--{digest}")), None);
        assert_eq!(verifier.verified("garbage"), None);
        let expired = verifier.generate(json!("abc"), Duration::ZERO);
        assert_eq!(verifier.verified(&expired), None);
        let cookie = verifier.generate_for(json!("abc"), Duration::from_secs(60), Some("cookie.a"));
        assert_eq!(verifier.verified(&cookie), None);
        assert_eq!(verifier.verified_for(&cookie, Some("cookie.b")), None);
        assert_eq!(verifier.verified_for(&token, Some("cookie.a")), None);
        assert_eq!(
            verifier.verified_for(&cookie, Some("cookie.a")),
            Some(json!("abc"))
        );
    }

    #[test]
    fn derives_longer_keys_block_by_block() {
        // RFC 7914 section 11's PBKDF2-HMAC-SHA256 vector.
        let mut out = [0u8; 64];
        pbkdf2_sha256(b"passwd", b"salt", 1, &mut out);
        assert_eq!(out[..8], [0x55, 0xac, 0x04, 0x6e, 0x56, 0xe3, 0x08, 0x9f]);
        assert_eq!(out[56..], [0x09, 0x11, 0x20, 0x41, 0xd3, 0xa1, 0x97, 0x83]);
    }
}
