//! The messages and comparison codes that decide which keys a device
//! trusts.
//!
//! A device trusts its own person's key from a pin (set when the key was
//! made here, approved here with a compared code, or recovered with the
//! recovery code) and follows rotation signatures forward from it. It
//! trusts another member's key when one of its own trusted keys signed that
//! key after a safety number comparison, and follows that member's
//! rotations the same way.
use serde::{Deserialize, Serialize};

use crate::api::keys::{CollectionGrant, IdentityIndex};
use crate::{IdentityKey, crypto, messages};

/// The account key version a device trusts, kept on the device as JSON in
/// the secret slot `identity_pin_<identity_id>`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Pin {
    pub identity_id: String,
    pub version: u32,
    pub signing_public_key: String,
}

impl Pin {
    pub fn of(key: &IdentityKey) -> Self {
        Pin {
            identity_id: key.identity_id.clone(),
            version: key.version,
            signing_public_key: key.signing_public_key.clone(),
        }
    }
}

fn self_signed(key: &IdentityKey) -> bool {
    crypto::verify(
        &key.signing_public_key,
        &key.self_signature,
        &messages::identity_key(key),
    )
}

/// The keys from `start` (which must be trusted already) to the newest key
/// each rotation signature leads to, in version order. Stops at a version
/// that is missing, not self-signed, or not signed by the version before;
/// a new root (a reset) is never followed.
pub fn chain<'a>(keys: &'a [IdentityKey], start: &IdentityKey) -> Vec<&'a IdentityKey> {
    let mut sorted: Vec<&IdentityKey> = keys
        .iter()
        .filter(|k| k.identity_id == start.identity_id)
        .collect();
    sorted.sort_by_key(|k| k.version);
    let Some(first) = sorted
        .iter()
        .find(|k| k.version == start.version && k.signing_public_key == start.signing_public_key)
    else {
        return vec![];
    };
    if !self_signed(first) {
        return vec![];
    }
    let mut out = vec![*first];
    for next in sorted.iter().filter(|k| k.version > start.version) {
        let previous = out[out.len() - 1];
        let Some(signature) = next.rotation_signature.as_deref() else {
            break;
        };
        if next.version != previous.version + 1
            || next.recovery_check.is_some()
            || !self_signed(next)
        {
            break;
        }
        if !crypto::verify(
            &previous.signing_public_key,
            signature,
            &messages::rotation(next),
        ) {
            break;
        }
        out.push(next);
    }
    out
}

/// The person's own keys this device trusts, newest last, from the pin.
pub fn own<'a>(index: &'a IdentityIndex, pin: &Pin) -> Vec<&'a IdentityKey> {
    if index.identity_id != pin.identity_id {
        return vec![];
    }
    match index.keys.iter().find(|k| k.version == pin.version) {
        Some(start) if start.signing_public_key == pin.signing_public_key => {
            chain(&index.keys, start)
        }
        _ => vec![],
    }
}

/// Every other member key this device trusts: signed by one of `mine`,
/// plus the rotations that follow from it.
pub fn members<'a>(index: &'a IdentityIndex, mine: &[&IdentityKey]) -> Vec<&'a IdentityKey> {
    let mut out: Vec<&IdentityKey> = vec![];
    for member in &index.members {
        // The newest version a signature of mine covers starts the chain.
        let mut signed: Vec<&IdentityKey> = member
            .keys
            .iter()
            .filter(|key| {
                key.identity_id == member.identity_id
                    && member.signatures.iter().any(|s| {
                        s.subject_id == key.id
                            && mine.iter().any(|m| {
                                m.id == s.signer_id
                                    && crypto::verify(
                                        &m.signing_public_key,
                                        &s.signature,
                                        &messages::verification(key),
                                    )
                            })
                    })
            })
            .collect();
        signed.sort_by_key(|k| k.version);
        if let Some(start) = signed.last() {
            out.extend(chain(&member.keys, start));
        }
    }
    out
}

/// True when `grant`, wrapped to `holder_public_key` (an identity key's
/// encryption key), carries a signature by one of `trusted`.
pub fn grant_signed(
    grant: &CollectionGrant,
    account_id: &str,
    holder_public_key: &str,
    trusted: &[&IdentityKey],
) -> bool {
    let (Some(signer_id), Some(signature)) =
        (grant.signer_id.as_deref(), grant.signature.as_deref())
    else {
        return false;
    };
    let Some(signer) = trusted.iter().find(|k| k.id == signer_id) else {
        return false;
    };
    crypto::verify(
        &signer.signing_public_key,
        signature,
        &grant_message(grant, account_id, holder_public_key),
    )
}

/// True when a key in `trusted` signed the key token with `public_key` for
/// workspace `account_id`, so the server did not add it.
pub fn token_certified(
    public_key: &str,
    certificate: Option<&str>,
    signer_id: Option<&str>,
    account_id: &str,
    trusted: &[IdentityKey],
) -> bool {
    let (Some(certificate), Some(signer_id)) = (certificate, signer_id) else {
        return false;
    };
    trusted.iter().find(|k| k.id == signer_id).is_some_and(|k| {
        crypto::verify(
            &k.signing_public_key,
            certificate,
            &messages::key_token(account_id, public_key),
        )
    })
}

/// What a collection grant's signature covers.
pub fn grant_message(grant: &CollectionGrant, account_id: &str, holder_public_key: &str) -> String {
    messages::collection_grant(
        account_id,
        &grant.extension_id,
        &grant.collection,
        grant.key_version,
        holder_public_key,
        &grant.ephemeral_public_key,
        &grant.wrapped_key,
    )
}

/// Digits two people read to each other: six groups for each person's key,
/// in the same order on both sides. Each key has its own half, so a server
/// showing each person a false key for the other has to match a whole half
/// and cannot search for any two numbers that agree.
pub fn safety_number(a: &IdentityKey, b: &IdentityKey) -> String {
    let (first, second) = if a.identity_id <= b.identity_id {
        (a, b)
    } else {
        (b, a)
    };
    let half = |key: &IdentityKey| crypto::digits(&["safety", &messages::verification(key)], 6);
    format!("{} {}", half(first), half(second))
}

/// Digits two of a person's devices compare when one approves the other.
/// The server hands each device one of the two keys, so it can search for a
/// pair of false keys whose codes agree: the code is the eight groups that
/// put that search out of reach. The length keeps a key that holds a `|`
/// from reading as a different pair with the same bytes.
pub fn pairing_code(signing_public_key: &str, device_public_key: &str) -> String {
    crypto::digits(
        &[
            "pair",
            &signing_public_key.len().to_string(),
            signing_public_key,
            device_public_key,
        ],
        8,
    )
}
