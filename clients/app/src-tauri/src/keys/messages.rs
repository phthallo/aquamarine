// What an identity key signs and what wrapped values bind is
// aquamarine-core's; only held edits are this app's own.
pub use aquamarine_core::messages::*;

// Must match `heldAad` in clients/app/src/collection_crypto.ts.
pub fn held_aad(account_id: &str, collection: &str, id: &str, device_public_key: &str) -> String {
    format!("held|{account_id}|{collection}|{id}|{device_public_key}")
}
