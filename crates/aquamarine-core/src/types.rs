use serde::{Deserialize, Serialize};

// As GET /identity_key sends it. Untrusted until its signatures are checked.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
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
