//! Passkey registration and sign-in as webauthn-ruby 3.5 does them with the
//! relying party config/initializers/webauthn.rb sets up: the checks run in
//! webauthn-ruby's order so a refusal names the same
//! `WebAuthn::*VerificationError`, then webauthn-rs-core verifies the whole
//! response again and builds the key. What webauthn-ruby fails on with an
//! exception outside `WebAuthn::Error` is `Refusal::Crash`, a 500 in Rails.
//!
//! Rows are stored as Rails stores them: `external_id` is the credential's
//! `id` as sent, `public_key` the COSE key's bytes in base64url without
//! padding.
use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_cbor_2::Value as Cbor;
use serde_json::Value;
use sha2::{Digest, Sha256};
use webauthn_rs_core::WebauthnCore;
use webauthn_rs_core::proto::{
    AuthenticatorAttestationResponseRaw, COSEAlgorithm, COSEKey, RegisterPublicKeyCredential,
    RegistrationState,
};

use crate::site;

pub const RP_NAME: &str = "Aquamarine";
pub const TIMEOUT_MS: u64 = 300_000;
/// The relying party's algorithms, in the order the options list them.
pub const ALGORITHMS: [i64; 3] = [-7, -37, -257];
const CHALLENGE_LEN: usize = 32;
const MAX_CREDENTIAL_ID_LEN: usize = 1023;

const UP: u8 = 0x01;
const UV: u8 = 0x04;
const BE: u8 = 0x08;
const BS: u8 = 0x10;
const AT: u8 = 0x40;
const ED: u8 = 0x80;

/// Why a response was not accepted.
#[derive(Debug, PartialEq)]
pub enum Refusal {
    /// A `WebAuthn::Error`, with its message.
    Error(String),
    /// What webauthn-ruby raises something other than `WebAuthn::Error` for.
    Crash(&'static str),
}

fn failed(class: &str) -> Refusal {
    Refusal::Error(format!("WebAuthn::{class}"))
}

/// What a registration stores.
#[derive(Debug, PartialEq)]
pub struct Registered {
    pub external_id: String,
    pub public_key: String,
    pub sign_count: i64,
}

pub struct RelyingParty {
    pub id: String,
    pub origin: String,
    /// webauthn-ruby's `verify(user_verification: true)`.
    pub user_verification: bool,
}

impl RelyingParty {
    /// A passkey is the only factor at sign-in, so the authenticator must
    /// have checked a PIN or biometric, not only a touch.
    pub fn current() -> Self {
        Self {
            id: site::host(),
            origin: site::origin(),
            user_verification: true,
        }
    }
}

/// `encoder.encode(SecureRandom.random_bytes(32))`.
pub fn new_challenge() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; CHALLENGE_LEN];
    getrandom::getrandom(&mut bytes)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// `WebAuthn::Encoders::Base64UrlEncoder.decode`: padding is optional and
/// `+` and `/` pass too.
fn decode(value: &str) -> Option<Vec<u8>> {
    let mut text = value.replace('-', "+").replace('_', "/");
    if !value.ends_with('=') && !value.len().is_multiple_of(4) {
        text.push_str(&"=".repeat(4 - value.len() % 4));
    }
    STANDARD.decode(text).ok()
}

/// A base64url member of the credential JSON.
fn bytes(value: Option<&Value>) -> Result<Vec<u8>, Refusal> {
    let text = value
        .and_then(Value::as_str)
        .ok_or(Refusal::Crash("missing or non-string member"))?;
    decode(text).ok_or(Refusal::Crash("invalid base64"))
}

/// `PublicKeyCredential#verify`'s own checks, raised as RuntimeError.
fn check_credential(credential: &Value) -> Result<String, Refusal> {
    let id = credential.get("id");
    let raw_id = bytes(credential.get("rawId"))?;
    if credential.get("type").and_then(Value::as_str) != Some("public-key") {
        return Err(Refusal::Crash("invalid type"));
    }
    let id = id
        .and_then(Value::as_str)
        .ok_or(Refusal::Crash("invalid id"))?;
    if decode(id).ok_or(Refusal::Crash("invalid base64"))? != raw_id {
        return Err(Refusal::Crash("invalid id"));
    }
    Ok(id.to_string())
}

/// `AuthenticatorResponse#verify`'s client data checks.
fn check_client_data(
    client_data_json: &[u8],
    kind: &str,
    challenge: &[u8],
    rp: &RelyingParty,
) -> Result<(), Refusal> {
    let data: Value =
        serde_json::from_slice(client_data_json).map_err(|_| Refusal::Crash("client data JSON"))?;
    if !data.is_object() {
        return Err(Refusal::Crash("client data is not an object"));
    }
    if data.get("type").and_then(Value::as_str) != Some(kind) {
        return Err(failed("TypeVerificationError"));
    }
    let sent = bytes(data.get("challenge"))?;
    if !constant_time_eq(&Sha256::digest(&sent), &Sha256::digest(challenge)) {
        return Err(failed("ChallengeVerificationError"));
    }
    if data.get("origin").and_then(Value::as_str) != Some(rp.origin.as_str()) {
        return Err(failed("OriginVerificationError"));
    }
    Ok(())
}

/// The parts of authenticator data webauthn-ruby reads.
struct AuthData<'a> {
    rp_id_hash: &'a [u8],
    flags: u8,
    sign_count: u32,
    /// With the AT flag: the credential id and the COSE key's bytes.
    credential: Option<(&'a [u8], &'a [u8])>,
}

/// One CBOR item at the start of `data`, and how many bytes it took.
fn cbor_item(data: &[u8]) -> Result<(Cbor, usize), Refusal> {
    let mut de = serde_cbor_2::Deserializer::from_slice(data);
    let value = Cbor::deserialize(&mut de).map_err(|_| Refusal::Crash("malformed CBOR"))?;
    Ok((value, de.byte_offset()))
}

fn int(map: &BTreeMap<Cbor, Cbor>, key: i128) -> Option<&Cbor> {
    map.get(&Cbor::Integer(key))
}

/// `AuthenticatorData#valid?`, with `AuthenticatorDataVerificationError`
/// for what it reads as invalid and a crash where COSE or CBOR raise.
fn auth_data(data: &[u8]) -> Result<AuthData<'_>, Refusal> {
    let invalid = || failed("AuthenticatorDataVerificationError");
    if data.len() < 37 {
        return Err(invalid());
    }
    let flags = data[32];
    let mut rest = &data[37..];
    let mut credential = None;
    if flags & AT != 0 {
        if rest.len() < 18 {
            return Err(invalid());
        }
        let id_len = usize::from(u16::from_be_bytes([rest[16], rest[17]]));
        let id = rest.get(18..18 + id_len).ok_or_else(invalid)?;
        let after_id = &rest[18 + id_len..];
        let (key, key_len) = cbor_item(after_id)?;
        let Cbor::Map(key) = key else {
            return Err(Refusal::Crash("COSE key is not a map"));
        };
        if !matches!(int(&key, 1), Some(Cbor::Integer(1..=4))) {
            return Err(Refusal::Crash("unknown COSE key type"));
        }
        if matches!(
            int(&key, 3),
            None | Some(Cbor::Null) | Some(Cbor::Bool(false))
        ) {
            return Err(invalid());
        }
        credential = Some((id, &after_id[..key_len]));
        rest = &after_id[key_len..];
    }
    if flags & ED != 0 {
        let (extensions, used) = cbor_item(rest)?;
        if used != rest.len() {
            return Err(Refusal::Crash("bytes after the extensions"));
        }
        if matches!(extensions, Cbor::Null | Cbor::Bool(false)) {
            return Err(invalid());
        }
    } else if !rest.is_empty() {
        return Err(invalid());
    }
    Ok(AuthData {
        rp_id_hash: &data[..32],
        flags,
        sign_count: u32::from_be_bytes([data[33], data[34], data[35], data[36]]),
        credential,
    })
}

/// The rest of `AuthenticatorResponse#verify`: RP ID, user presence and
/// backup flags.
fn check_auth_data(data: &AuthData, rp: &RelyingParty) -> Result<(), Refusal> {
    if data.rp_id_hash != Sha256::digest(rp.id.as_bytes()).as_slice() {
        return Err(failed("RpIdVerificationError"));
    }
    if data.flags & (UP | UV) == 0 {
        return Err(failed("UserPresenceVerificationError"));
    }
    if rp.user_verification && data.flags & UV == 0 {
        return Err(failed("UserVerifiedVerificationError"));
    }
    if data.flags & BE == 0 && data.flags & BS != 0 {
        return Err(failed("BackupFlagsVerificationError"));
    }
    Ok(())
}

/// The COSE algorithms the cose gem and webauthn-ruby know; another one
/// makes `COSE::Algorithm.find(alg).name` raise.
const KNOWN_ALGORITHMS: [i128; 16] = [
    -7, -35, -36, -47, -8, -37, -38, -39, 4, 5, 6, 7, -257, -258, -259, -65535,
];

/// `WebAuthn::Credential.from_create(credential).verify(challenge)`.
pub fn register(
    rp: &RelyingParty,
    credential: &Value,
    challenge: &str,
) -> Result<Registered, Refusal> {
    let response = credential.get("response");
    if !response.is_some_and(Value::is_object) {
        return Err(Refusal::Crash("response is not an object"));
    }
    let attestation_object = bytes(response.and_then(|r| r.get("attestationObject")))?;
    let client_data_json = bytes(response.and_then(|r| r.get("clientDataJSON")))?;
    let id = check_credential(credential)?;
    let challenge = decode(challenge).ok_or(Refusal::Crash("invalid challenge"))?;

    check_client_data(&client_data_json, "webauthn.create", &challenge, rp)?;

    let (object, _) = cbor_item(&attestation_object)?;
    let Cbor::Map(object) = object else {
        return Err(Refusal::Crash("attestation object is not a map"));
    };
    let text = |key: &str| object.get(&Cbor::Text(key.into()));
    let auth_data_bytes = match text("authData") {
        Some(Cbor::Bytes(b)) => b.as_slice(),
        Some(Cbor::Text(t)) => t.as_bytes(),
        _ => return Err(Refusal::Crash("authData is missing")),
    };
    let format = match text("fmt") {
        Some(Cbor::Text(f)) => f.clone(),
        Some(Cbor::Integer(n)) => n.to_string(),
        None | Some(Cbor::Null) => String::new(),
        _ => return Err(Refusal::Crash("fmt is not text")),
    };
    const FORMATS: [&str; 7] = [
        "none",
        "fido-u2f",
        "packed",
        "android-safetynet",
        "android-key",
        "tpm",
        "apple",
    ];
    // Short authenticator data fails to parse before the format is looked
    // up; the rest of its checks come after.
    if auth_data_bytes.len() >= 37 && !FORMATS.contains(&format.as_str()) {
        return Err(Refusal::Error(format!(
            "Unsupported attestation format '{format}'"
        )));
    }
    let data = auth_data(auth_data_bytes)?;
    check_auth_data(&data, rp)?;

    let Some((credential_id, key_bytes)) = data.credential else {
        return Err(failed("AttestedCredentialVerificationError"));
    };
    let (Cbor::Map(key), _) = cbor_item(key_bytes)? else {
        return Err(Refusal::Crash("COSE key is not a map"));
    };
    let Some(Cbor::Integer(alg)) = int(&key, 3) else {
        return Err(Refusal::Crash("COSE alg is not an integer"));
    };
    if !KNOWN_ALGORITHMS.contains(alg) {
        return Err(Refusal::Crash("unknown COSE algorithm"));
    }
    if !ALGORITHMS.iter().any(|a| i128::from(*a) == *alg) {
        return Err(failed("AttestedCredentialVerificationError"));
    }

    // With no attestation root certificates configured, webauthn-ruby trusts
    // only "none" and self attestation; a statement with a certificate
    // chain does not verify.
    let statement = text("attStmt");
    let trusted = match format.as_str() {
        "none" => matches!(statement, Some(Cbor::Map(m)) if m.is_empty()),
        "packed" => {
            matches!(statement, Some(Cbor::Map(m)) if !m.contains_key(&Cbor::Text("x5c".into())))
        }
        _ => false,
    };
    if !trusted {
        return Err(failed("AttestationStatementVerificationError"));
    }
    verify_with_core(
        rp,
        credential,
        &attestation_object,
        &client_data_json,
        &challenge,
    )?;

    if credential_id.len() > MAX_CREDENTIAL_ID_LEN {
        return Err(failed("CredentialIdLengthVerificationError"));
    }
    Ok(Registered {
        external_id: id,
        public_key: URL_SAFE_NO_PAD.encode(key_bytes),
        sign_count: i64::from(data.sign_count),
    })
}

/// webauthn-rs-core's own registration ceremony over the same response, for
/// the attestation signature and the key. Everything it checks before the
/// statement has passed above, so its refusals are the statement's.
fn verify_with_core(
    rp: &RelyingParty,
    credential: &Value,
    attestation_object: &[u8],
    client_data_json: &[u8],
    challenge: &[u8],
) -> Result<(), Refusal> {
    let origin = url::Url::parse(&rp.origin).map_err(|_| Refusal::Crash("origin is not a URL"))?;
    let core = WebauthnCore::new_unsafe_experts_only(
        RP_NAME,
        &rp.id,
        vec![origin],
        Duration::from_millis(TIMEOUT_MS),
        None,
        None,
    );
    let state = registration_state(&core, challenge)?;
    let response = RegisterPublicKeyCredential {
        id: credential["id"].as_str().unwrap_or_default().to_string(),
        raw_id: Vec::new(),
        response: AuthenticatorAttestationResponseRaw {
            attestation_object: attestation_object.to_vec(),
            client_data_json: client_data_json.to_vec(),
            transports: None,
        },
        type_: "public-key".into(),
        extensions: Default::default(),
    };
    core.register_credential(&response, &state, None)
        .map(|_| ())
        .map_err(|error| {
            tracing::info!(?error, "webauthn-rs-core refused a registration");
            failed("AttestationStatementVerificationError")
        })
}

/// A registration state for `challenge`. webauthn-rs-core makes its own
/// challenge and keeps the state's fields private, so this takes one it
/// made and swaps the challenge in its serialized form.
fn registration_state(core: &WebauthnCore, challenge: &[u8]) -> Result<RegistrationState, Refusal> {
    let crash = |_| Refusal::Crash("registration state");
    let builder = core
        .new_challenge_register_builder(b"aquamarine", "aquamarine", "aquamarine")
        .map_err(crash)?
        .credential_algorithms(vec![
            COSEAlgorithm::ES256,
            COSEAlgorithm::PS256,
            COSEAlgorithm::RS256,
        ]);
    let (_, state) = core.generate_challenge_register(builder).map_err(crash)?;
    let mut state =
        serde_json::to_value(state).map_err(|_| Refusal::Crash("registration state"))?;
    state["challenge"] = Value::String(URL_SAFE_NO_PAD.encode(challenge));
    serde_json::from_value(state).map_err(|_| Refusal::Crash("registration state"))
}

/// `WebAuthn::Credential.from_get(credential).verify(challenge, public_key:,
/// sign_count:)`: the authenticator's new sign count.
pub fn authenticate(
    rp: &RelyingParty,
    credential: &Value,
    challenge: &str,
    public_key: &str,
    stored_sign_count: i64,
) -> Result<i64, Refusal> {
    let response = credential.get("response");
    if !response.is_some_and(Value::is_object) {
        return Err(Refusal::Crash("response is not an object"));
    }
    let auth_data_bytes = bytes(response.and_then(|r| r.get("authenticatorData")))?;
    let client_data_json = bytes(response.and_then(|r| r.get("clientDataJSON")))?;
    let signature = bytes(response.and_then(|r| r.get("signature")))?;
    check_credential(credential)?;
    let challenge = decode(challenge).ok_or(Refusal::Crash("invalid challenge"))?;

    check_client_data(&client_data_json, "webauthn.get", &challenge, rp)?;
    let data = auth_data(&auth_data_bytes)?;
    check_auth_data(&data, rp)?;

    let key_bytes = decode(public_key).ok_or(Refusal::Crash("stored key is not base64"))?;
    let (key, _) = cbor_item(&key_bytes)?;
    let key =
        COSEKey::try_from(&key).map_err(|_| Refusal::Crash("stored key is not a COSE key"))?;
    let mut signed = auth_data_bytes.clone();
    signed.extend_from_slice(&Sha256::digest(&client_data_json));
    if !key.verify_signature(&signature, &signed).unwrap_or(false) {
        return Err(failed("SignatureVerificationError"));
    }

    let count = i64::from(data.sign_count);
    if (count != 0 || stored_sign_count != 0) && count <= stored_sign_count {
        return Err(failed("SignCountVerificationError"));
    }
    Ok(count)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    // Made by webauthn-ruby 3.5's FakeClient for http://localhost:3000: a
    // registration and an assertion per algorithm, the row Rails stored for
    // the registration, and the assertion's sign count (7).
    const RUBY: &str = include_str!("../tests/fixtures/webauthn_ruby.json");

    // FakeClient made the fixtures with a touch and no user verification.
    fn rp() -> RelyingParty {
        RelyingParty {
            id: "localhost".into(),
            origin: "http://localhost:3000".into(),
            user_verification: false,
        }
    }

    fn fixture(alg: &str) -> Value {
        serde_json::from_str::<Value>(RUBY).unwrap()[alg].clone()
    }

    #[test]
    fn stores_what_rails_stored() {
        for alg in ["ES256", "RS256"] {
            let f = fixture(alg);
            let r = &f["registration"];
            let stored =
                register(&rp(), &r["credential"], r["challenge"].as_str().unwrap()).unwrap();
            assert_eq!(
                stored,
                Registered {
                    external_id: r["stored"]["external_id"].as_str().unwrap().into(),
                    public_key: r["stored"]["public_key"].as_str().unwrap().into(),
                    sign_count: r["stored"]["sign_count"].as_str().unwrap().parse().unwrap(),
                },
                "{alg}"
            );
        }
    }

    #[test]
    fn refuses_registrations_rails_refuses() {
        let f = fixture("ES256");
        let r = &f["registration"];
        let challenge = r["challenge"].as_str().unwrap();
        let other = new_challenge().unwrap();
        assert_eq!(
            register(&rp(), &r["credential"], &other),
            Err(failed("ChallengeVerificationError"))
        );
        let elsewhere = RelyingParty {
            origin: "https://evil.example".into(),
            ..rp()
        };
        assert_eq!(
            register(&elsewhere, &r["credential"], challenge),
            Err(failed("OriginVerificationError"))
        );
        let other_rp = RelyingParty {
            id: "example.com".into(),
            ..rp()
        };
        assert_eq!(
            register(&other_rp, &r["credential"], challenge),
            Err(failed("RpIdVerificationError"))
        );
        let verified = RelyingParty {
            user_verification: true,
            ..rp()
        };
        assert_eq!(
            register(&verified, &r["credential"], challenge),
            Err(failed("UserVerifiedVerificationError"))
        );
        let mut wrong_id = r["credential"].clone();
        wrong_id["id"] = Value::String("AAAA".into());
        assert_eq!(
            register(&rp(), &wrong_id, challenge),
            Err(Refusal::Crash("invalid id"))
        );
    }

    #[test]
    fn verifies_assertions_against_keys_rails_stored() {
        for alg in ["ES256", "RS256"] {
            let f = fixture(alg);
            let a = &f["assertion"];
            let key = f["registration"]["stored"]["public_key"].as_str().unwrap();
            let challenge = a["challenge"].as_str().unwrap();
            assert_eq!(
                authenticate(&rp(), &a["credential"], challenge, key, 0),
                Ok(7),
                "{alg}"
            );
            for stored in [7, 8] {
                assert_eq!(
                    authenticate(&rp(), &a["credential"], challenge, key, stored),
                    Err(failed("SignCountVerificationError")),
                    "{alg} after {stored}"
                );
            }
            let other_key = fixture(if alg == "ES256" { "RS256" } else { "ES256" });
            let other_key = other_key["registration"]["stored"]["public_key"]
                .as_str()
                .unwrap();
            assert_eq!(
                authenticate(&rp(), &a["credential"], challenge, other_key, 0),
                Err(failed("SignatureVerificationError")),
                "{alg} with another key"
            );
        }
    }
}
