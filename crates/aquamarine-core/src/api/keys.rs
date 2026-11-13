//! /identity_key (the person's account key, its grants to devices, and
//! members' keys) and /collection_keys (collection keys wrapped to key
//! holders). Nothing here is trusted until [`crate::trust`] checks it.
use serde::{Deserialize, Serialize};

use super::NO_BODY;
use super::settings::Session;
pub use crate::IdentityKey;
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

// What these answer is untrusted until `crate::trust` checks it; what they
// send is wrapped and signed by the caller with `crate::keys` and
// `crate::crypto`.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    pub async fn identity_keys(&self) -> Result<IdentityIndex, ApiError> {
        self.request(Method::Get, "/identity_key", &[], NO_BODY)
            .await
    }

    pub async fn create_identity_key(
        &self,
        create: &CreateIdentityKey,
    ) -> Result<IdentityKey, ApiError> {
        self.request(Method::Post, "/identity_key", &[], Some(create))
            .await
    }

    /// `DELETE /identity_key`: the reset that forgets the account key.
    pub async fn delete_identity_key(&self) -> Result<(), ApiError> {
        self.request_unread(Method::Delete, "/identity_key", NO_BODY)
            .await
    }

    pub async fn rotate_identity_key(
        &self,
        rotate: &RotateIdentityKey,
    ) -> Result<IdentityKey, ApiError> {
        self.request(Method::Put, "/identity_key/rotate", &[], Some(rotate))
            .await
    }

    /// `POST /identity_key/grants`: approves devices.
    pub async fn grant_devices(
        &self,
        grants: &GrantsRequest,
    ) -> Result<Vec<IdentityGrant>, ApiError> {
        self.request(Method::Post, "/identity_key/grants", &[], Some(grants))
            .await
    }

    /// `POST /identity_key/signatures`: signs members' keys.
    pub async fn sign_member_keys(
        &self,
        signatures: &SignaturesRequest,
    ) -> Result<Vec<KeySignature>, ApiError> {
        self.request(
            Method::Post,
            "/identity_key/signatures",
            &[],
            Some(signatures),
        )
        .await
    }

    pub async fn collection_keys(&self) -> Result<CollectionIndex, ApiError> {
        self.request(Method::Get, "/collection_keys", &[], NO_BODY)
            .await
    }

    /// `POST /collection_keys`: wraps collection keys for key holders.
    pub async fn grant_collection_keys(
        &self,
        grants: &CollectionGrantsRequest,
    ) -> Result<Vec<CollectionGrant>, ApiError> {
        self.request(Method::Post, "/collection_keys", &[], Some(grants))
            .await
    }

    pub async fn countersign_grants(
        &self,
        countersign: &Countersign,
    ) -> Result<Vec<CollectionGrant>, ApiError> {
        self.request(
            Method::Post,
            "/collection_keys/countersign",
            &[],
            Some(countersign),
        )
        .await
    }

    /// `PUT /collection_keys/device`: registers this session's public key,
    /// once.
    pub async fn register_device_key(&self, public_key: &str) -> Result<Session, ApiError> {
        let body = DeviceKey {
            public_key: public_key.into(),
        };
        self.request(Method::Put, "/collection_keys/device", &[], Some(&body))
            .await
    }
}

/// The account key's private halves wrapped to a device (`session_id`, with
/// a `certificate` signed by the account key) or to the recovery key.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct IdentityGrant {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_key_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub ephemeral_public_key: String,
    pub wrapped_key: String,
    /// Left out for a device that only decrypts (the web app).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrapped_signing_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub certificate: Option<String>,
}

/// A device with a registered public key, approved when the account key is
/// wrapped to it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Device {
    pub id: String,
    pub kind: String,
    pub name: Option<String>,
    pub user_agent: Option<String>,
    pub public_key: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
    #[serde(default)]
    pub current: bool,
    #[serde(default)]
    pub approved: bool,
    /// Holds the signing half too.
    #[serde(default)]
    pub signing: bool,
    pub certificate: Option<String>,
}

/// A signature by one of the person's keys on a member's key, made after
/// comparing safety numbers. Listed under a member, it has no id.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct KeySignature {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub signer_id: String,
    pub subject_id: String,
    pub signature: String,
}

/// Another member of the open workspace, with every version of their key.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Member {
    pub identity_id: String,
    pub name: Option<String>,
    pub email_address: Option<String>,
    pub keys: Vec<IdentityKey>,
    /// The signed-in person's signatures on these keys.
    pub signatures: Vec<KeySignature>,
}

/// A collection key wrapped to an identity key, a device or a token.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CollectionGrant {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_key_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// Names another member's token by its public key; the server finds the
    /// token, so its id never reaches this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_public_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    pub extension_id: String,
    pub collection: String,
    pub key_version: u32,
    pub ephemeral_public_key: String,
    pub wrapped_key: String,
    /// Set by the server from the key that made the request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

/// `GET /identity_key`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IdentityIndex {
    pub identity_id: String,
    /// Every version, oldest first.
    pub keys: Vec<IdentityKey>,
    /// The current key's grant to this device.
    pub grant: Option<IdentityGrant>,
    pub recovery_grant: Option<IdentityGrant>,
    pub devices: Vec<Device>,
    pub members: Vec<Member>,
    /// Collection keys wrapped to the current key, in every workspace.
    pub collection_keys: Vec<CollectionGrant>,
}

impl IdentityIndex {
    pub fn current(&self) -> Option<&IdentityKey> {
        self.keys.iter().find(|k| k.retired_at.is_none())
    }
}

/// `GET /collection_keys`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CollectionIndex {
    /// This session's registered key.
    pub public_key: Option<String>,
    /// The account key, once this device is approved.
    pub identity_key_id: Option<String>,
    /// The keys this session can open: its own, and the account key's.
    pub keys: Vec<CollectionGrant>,
    /// The person's tokens that carry keys.
    pub holders: Vec<Session>,
    /// The workspace members' current account keys.
    pub people: Vec<Person>,
    /// Other members' tokens that hold this workspace's keys, for a re-key;
    /// empty unless this device holds the whole account key.
    pub member_tokens: Vec<MemberToken>,
    /// Collections a member who left held keys to.
    pub collections_to_rekey: Vec<CollectionRef>,
}

/// A member's current account key and the key versions wrapped to it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Person {
    /// The identity key id.
    pub id: String,
    pub identity_id: String,
    pub encryption_public_key: String,
    pub collection_keys: Vec<HeldKey>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MemberToken {
    pub public_key: String,
    pub certificate: Option<String>,
    pub signer_id: Option<String>,
    pub collection_keys: Vec<HeldKey>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash)]
pub struct HeldKey {
    pub extension_id: String,
    pub collection: String,
    pub key_version: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash)]
pub struct CollectionRef {
    pub extension_id: String,
    pub collection: String,
    /// "sealed_fields" when the collection seals more fields than its
    /// records were sealed with; absent when a member left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// A new account key's public halves and signatures. The server sets its
/// id, identity and version.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewIdentityKey {
    pub encryption_public_key: String,
    pub signing_public_key: String,
    pub recovery_public_key: String,
    pub self_signature: String,
    /// Only on a key that starts a chain (a first key or a reset).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_check: Option<String>,
    /// Only on a rotation, by the key before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation_signature: Option<String>,
}

impl From<&IdentityKey> for NewIdentityKey {
    fn from(key: &IdentityKey) -> Self {
        Self {
            encryption_public_key: key.encryption_public_key.clone(),
            signing_public_key: key.signing_public_key.clone(),
            recovery_public_key: key.recovery_public_key.clone(),
            self_signature: key.self_signature.clone(),
            recovery_check: key.recovery_check.clone(),
            rotation_signature: key.rotation_signature.clone(),
        }
    }
}

/// `POST /identity_key` (201): the person's first key, or a new one after a
/// reset. Answers the [`IdentityKey`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CreateIdentityKey {
    pub key: NewIdentityKey,
    /// To this device.
    pub grant: IdentityGrant,
    pub recovery_grant: IdentityGrant,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_keys: Option<Vec<CollectionGrant>>,
}

/// `PUT /identity_key/rotate`: the next version, signed by the current one.
/// Answers the [`IdentityKey`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RotateIdentityKey {
    pub key: NewIdentityKey,
    /// To every device that stays approved.
    pub grants: Vec<IdentityGrant>,
    pub recovery_grant: IdentityGrant,
    /// The person's collection keys, wrapped to the new key, each with its
    /// `account_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_keys: Option<Vec<CollectionGrant>>,
    /// Members' keys signed again with the new key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signatures: Option<Vec<NewSignature>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoke_session_ids: Option<Vec<String>>,
}

/// `POST /identity_key/grants` (201): approves devices. Answers the grants.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GrantsRequest {
    pub grants: Vec<IdentityGrant>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewSignature {
    pub subject_id: String,
    pub signature: String,
}

/// `POST /identity_key/signatures` (201): signs members' keys. Answers the
/// [`KeySignature`]s.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignaturesRequest {
    pub signatures: Vec<NewSignature>,
}

/// `POST /collection_keys` (201): wraps keys for key holders. Answers the
/// grants.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CollectionGrantsRequest {
    pub grants: Vec<CollectionGrant>,
}

/// `POST /collection_keys/countersign`: re-signs grants another member
/// wrapped to the person's key. Answers the grants.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Countersign {
    pub signatures: Vec<GrantSignature>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct GrantSignature {
    /// The grant id.
    pub id: String,
    pub signature: String,
}

/// `PUT /collection_keys/device`: registers this session's public key,
/// once. Answers the [`Session`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct DeviceKey {
    pub public_key: String,
}
