// The strings an identity key signs and the associated data its wrapped
// values bind. Must match app/models/collection_crypto.rb byte for byte.
use super::types::IdentityKey;

pub fn identity_key(key: &IdentityKey) -> String {
    format!(
        "identity-key|{}|{}|{}|{}|{}",
        key.identity_id, key.version, key.encryption_public_key, key.signing_public_key, key.recovery_public_key
    )
}

pub fn rotation(key: &IdentityKey) -> String {
    format!("rotate|{}", identity_key(key))
}

pub fn device(identity_id: &str, version: u32, session_id: &str, public_key: &str, signing: bool) -> String {
    format!("device|{identity_id}|{version}|{session_id}|{public_key}|{}", if signing { "full" } else { "decrypt" })
}

pub fn verification(key: &IdentityKey) -> String {
    format!("verify|{}|{}|{}|{}", key.identity_id, key.version, key.encryption_public_key, key.signing_public_key)
}

pub fn collection_grant(account_id: &str, extension_id: &str, collection: &str, version: u32, public_key: &str, ephemeral: &str, wrapped: &str) -> String {
    format!("collection-key|{account_id}|{extension_id}|{collection}|{version}|{public_key}|{ephemeral}|{wrapped}")
}

pub fn identity_grant_aad(public_key: &str, identity_id: &str, version: u32, part: &str) -> String {
    format!("identity|{public_key}|{identity_id}|{version}|{part}")
}

pub fn collection_grant_aad(public_key: &str, extension_id: &str, collection: &str, version: u32) -> String {
    format!("grant|{public_key}|{extension_id}|{collection}|{version}")
}

pub fn record_aad(account_id: &str, extension_id: &str, collection: &str, record_id: &str, version: u32) -> String {
    format!("record|{account_id}|{extension_id}|{collection}|{record_id}|{version}")
}

// Must match `heldAad` in clients/app/src/collection_crypto.ts.
pub fn held_aad(account_id: &str, collection: &str, id: &str, device_public_key: &str) -> String {
    format!("held|{account_id}|{collection}|{id}|{device_public_key}")
}

pub fn key_token(account_id: &str, public_key: &str) -> String {
    format!("key-token|{account_id}|{public_key}")
}

pub fn token_aad(public_key: &str) -> String {
    format!("token|{public_key}")
}

// Must match `workflow_key_aad` in crates/aquamarine-core/src/messages.rs.
// `search_host` is empty when web search is off. `after_read` is whether a
// run may still search, and still save without asking, after it has read
// encrypted data.
#[allow(clippy::too_many_arguments)]
pub fn workflow_key_aad(
    account_id: &str,
    workflow_id: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
    expires_at: &str,
    provider_host: &str,
    search_host: &str,
    web_search: bool,
    after_read: (bool, bool),
) -> String {
    let bit = |on: bool| if on { 1 } else { 0 };
    let (web_search, search_after_read, save_after_read) = (bit(web_search), bit(after_read.0), bit(after_read.1));
    format!("workflow-key|{account_id}|{workflow_id}|{extension_id}|{collection}|{version}|{expires_at}|{provider_host}|{search_host}|{web_search}|{search_after_read}|{save_after_read}")
}
