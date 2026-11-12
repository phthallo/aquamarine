//! The messages and comparison codes that decide which keys a device
//! trusts.
use crate::api::keys::CollectionGrant;
use crate::{IdentityKey, crypto, messages};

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

/// Digits two people read to each other. Both sides hash the same two keys
/// in the same order, so the result does not depend on who computes it.
pub fn safety_number(a: &IdentityKey, b: &IdentityKey) -> String {
    let (first, second) = if a.identity_id <= b.identity_id {
        (a, b)
    } else {
        (b, a)
    };
    crypto::digits(
        &[
            "safety",
            &messages::verification(first),
            &messages::verification(second),
        ],
        6,
    )
}

/// Digits two of a person's devices compare when one approves the other.
pub fn pairing_code(signing_public_key: &str, device_public_key: &str) -> String {
    crypto::digits(&["pair", signing_public_key, device_public_key], 2)
}
