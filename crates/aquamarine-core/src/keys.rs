//! Making an account key.
use p256::SecretKey;

use crate::{IdentityKey, crypto, messages};

/// A self-signed key the server has not stored yet: its `id` is empty.
pub fn new_key(
    identity_id: &str,
    version: u32,
    encryption: &SecretKey,
    signing: &SecretKey,
    recovery_public_key: String,
) -> IdentityKey {
    let mut key = IdentityKey {
        id: String::new(),
        identity_id: identity_id.to_string(),
        version,
        encryption_public_key: crypto::public_key_of(encryption),
        signing_public_key: crypto::public_key_of(signing),
        recovery_public_key,
        self_signature: String::new(),
        rotation_signature: None,
        recovery_check: None,
        retired_at: None,
    };
    key.self_signature = crypto::sign(signing, &messages::identity_key(&key));
    key
}
