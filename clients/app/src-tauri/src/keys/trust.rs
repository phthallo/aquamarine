// Which identity keys this device trusts. It trusts its own person's key
// from a pin (set when the key was made here, approved here with a
// compared code, or recovered with the recovery code) and follows rotation
// signatures forward from it. It trusts another member's key when one of
// its own trusted keys signed that key after a safety number comparison,
// and follows that member's rotations the same way.
pub use aquamarine_core::trust::{chain, pairing_code, Pin};

use super::crypto;
use super::messages;
use super::types::{CollectionGrant, IdentityIndex, IdentityKey};

// The person's own keys this device trusts, newest last, from the pin.
pub fn own<'a>(index: &'a IdentityIndex, pin: &Pin) -> Vec<&'a IdentityKey> {
    if index.identity_id != pin.identity_id {
        return vec![];
    }
    match index.keys.iter().find(|k| k.version == pin.version) {
        Some(start) if start.signing_public_key == pin.signing_public_key => chain(&index.keys, &Pin::of(start)),
        _ => vec![],
    }
}

// Every other member key this device trusts: signed by one of `mine`, plus
// the rotations that follow from it.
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
                            && mine.iter().any(|m| m.id == s.signer_id && crypto::verify(&m.signing_public_key, &s.signature, &messages::verification(key)))
                    })
            })
            .collect();
        signed.sort_by_key(|k| k.version);
        if let Some(start) = signed.last() {
            out.extend(chain(&member.keys, &Pin::of(start)));
        }
    }
    out
}

// True when `grant`, wrapped to `holder` (an identity key's encryption key),
// carries a signature by one of `trusted`.
pub fn grant_signed(grant: &CollectionGrant, account_id: &str, holder_public_key: &str, trusted: &[&IdentityKey]) -> bool {
    let (Some(signer_id), Some(signature)) = (grant.signer_id.as_deref(), grant.signature.as_deref()) else { return false };
    let Some(signer) = trusted.iter().find(|k| k.id == signer_id) else { return false };
    crypto::verify(&signer.signing_public_key, signature, &grant_message(grant, account_id, holder_public_key))
}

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

// Digits two people read to each other: six groups for each person's key,
// in the same order on both sides. Each key has its own half, so a server
// showing each person a false key for the other has to match a whole half
// and cannot search for any two numbers that agree.
pub fn safety_number(a: &IdentityKey, b: &IdentityKey) -> String {
    let (first, second) = if a.identity_id <= b.identity_id { (a, b) } else { (b, a) };
    let half = |key: &IdentityKey| aquamarine_core::crypto::digits(&["safety", &messages::verification(key)], 6);
    format!("{} {}", half(first), half(second))
}
