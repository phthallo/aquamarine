// The strings an identity key signs and the associated data its wrapped
// values bind. Must match clients/app/src/account_keys.ts,
// clients/app/src/collection_crypto.ts and
// clients/app/src-tauri/src/keys/messages.rs byte for byte.
use crate::IdentityKey;

pub fn identity_key(key: &IdentityKey) -> String {
    format!(
        "identity-key|{}|{}|{}|{}|{}",
        key.identity_id,
        key.version,
        key.encryption_public_key,
        key.signing_public_key,
        key.recovery_public_key
    )
}

pub fn rotation(key: &IdentityKey) -> String {
    format!("rotate|{}", identity_key(key))
}

pub fn device(
    identity_id: &str,
    version: u32,
    session_id: &str,
    public_key: &str,
    signing: bool,
) -> String {
    let access = if signing { "full" } else { "decrypt" };
    format!("device|{identity_id}|{version}|{session_id}|{public_key}|{access}")
}

pub fn verification(key: &IdentityKey) -> String {
    format!(
        "verify|{}|{}|{}|{}",
        key.identity_id, key.version, key.encryption_public_key, key.signing_public_key
    )
}

pub fn collection_grant(
    account_id: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
    public_key: &str,
    ephemeral: &str,
    wrapped: &str,
) -> String {
    format!(
        "collection-key|{account_id}|{extension_id}|{collection}|{version}|{public_key}|{ephemeral}|{wrapped}"
    )
}

pub fn collection_grant_aad(
    public_key: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
) -> String {
    format!("grant|{public_key}|{extension_id}|{collection}|{version}")
}

pub fn record_aad(
    account_id: &str,
    extension_id: &str,
    collection: &str,
    record_id: &str,
    version: u32,
) -> String {
    format!("record|{account_id}|{extension_id}|{collection}|{record_id}|{version}")
}

pub fn key_token(account_id: &str, public_key: &str) -> String {
    format!("key-token|{account_id}|{public_key}")
}

pub fn token_aad(public_key: &str) -> String {
    format!("token|{public_key}")
}

// What a collection key wrapped for a workflow is bound to. `expires_at` is
// UTC as `2027-01-06T00:00:00Z`.
pub fn workflow_key_aad(
    account_id: &str,
    workflow_id: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
    expires_at: &str,
) -> String {
    format!(
        "workflow-key|{account_id}|{workflow_id}|{extension_id}|{collection}|{version}|{expires_at}"
    )
}
