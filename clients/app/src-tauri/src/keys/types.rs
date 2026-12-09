// What the server sends (GET /identity_key, GET /collection_keys) and what
// the app sends back. Nothing here is trusted until trust.rs checks it.
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct IdentityKey {
    pub id: String,
    pub identity_id: String,
    pub version: u32,
    pub encryption_public_key: String,
    pub signing_public_key: String,
    pub recovery_public_key: String,
    pub self_signature: String,
    pub rotation_signature: Option<String>,
    pub recovery_check: Option<String>,
    pub retired_at: Option<String>,
}

#[derive(Deserialize, Serialize, Clone, Debug, Default)]
pub struct IdentityGrant {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub ephemeral_public_key: String,
    pub wrapped_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_signing_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub certificate: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Device {
    pub id: String,
    pub name: Option<String>,
    #[serde(default)]
    pub kind: String,
    pub public_key: String,
    #[serde(default)]
    pub current: bool,
    #[serde(default)]
    pub approved: bool,
    #[serde(default)]
    pub signing: bool,
    pub certificate: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct KeySignature {
    pub signer_id: String,
    pub subject_id: String,
    pub signature: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Member {
    pub identity_id: String,
    pub name: Option<String>,
    pub email_address: Option<String>,
    pub keys: Vec<IdentityKey>,
    pub signatures: Vec<KeySignature>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct CollectionGrant {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_key_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    // Names another member's token by its public key; the server finds the
    // token, so its id never reaches this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_public_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    pub extension_id: String,
    pub collection: String,
    pub key_version: u32,
    pub ephemeral_public_key: String,
    pub wrapped_key: String,
    #[serde(default, skip_serializing)]
    pub signer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct IdentityIndex {
    pub identity_id: String,
    pub keys: Vec<IdentityKey>,
    pub grant: Option<IdentityGrant>,
    pub recovery_grant: Option<IdentityGrant>,
    pub devices: Vec<Device>,
    pub members: Vec<Member>,
    pub collection_keys: Vec<CollectionGrant>,
}

impl IdentityIndex {
    pub fn current(&self) -> Option<&IdentityKey> {
        self.keys.iter().find(|k| k.retired_at.is_none())
    }
}

#[derive(Deserialize, Clone, Debug)]
pub struct CollectionIndex {
    pub keys: Vec<CollectionGrant>,
}
