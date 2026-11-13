//! Approving another of the person's devices from one that holds the whole
//! account key (docs/behaviour/encryption/approve-a-device.md).
use p256::SecretKey;

use crate::api::keys::{Device, GrantsRequest, IdentityGrant};
use crate::store::{ApiError, Clock, Keys, Storage, Store, Transport};
use crate::{IdentityKey, keys, trust};

/// The current account key with both private halves, as a device approved
/// with full access holds it.
pub struct WholeKey {
    pub key: IdentityKey,
    pub encryption: SecretKey,
    pub signing: SecretKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    /// Reads, changes and shares encrypted data, and approves other
    /// devices. Only the desktop app ("device" sessions) gets it.
    Full,
    /// Reads and changes encrypted data.
    ReadWrite,
}

/// The digits `device` shows while it waits, and the approving device shows
/// before it approves.
pub fn pairing_code(key: &IdentityKey, device: &Device) -> String {
    trust::pairing_code(&key.signing_public_key, &device.public_key)
}

/// The grant that lets `device` open the account key, with a certificate
/// for `access` signed by the account key.
pub fn grant(whole: &WholeKey, device: &Device, access: Access) -> Result<IdentityGrant, ApiError> {
    let refused = |message: &str| ApiError {
        status: 422,
        message: message.into(),
    };
    if device.current {
        return Err(refused("This device cannot approve itself."));
    }
    if access == Access::Full && device.kind != "device" {
        return Err(refused("Only the desktop app can hold the whole key."));
    }
    let signing = (access == Access::Full).then_some(&whole.signing);
    keys::identity_grant(
        &whole.key,
        &whole.encryption,
        signing,
        &whole.signing,
        &device.public_key,
        Some(&device.id),
    )
    .map_err(|_| refused("The device's key is not a valid public key."))
}

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// `POST /identity_key/grants` with [`grant`]. Nothing is sent when the
    /// grant cannot be made.
    pub async fn approve_device(
        &self,
        whole: &WholeKey,
        device: &Device,
        access: Access,
    ) -> Result<Vec<IdentityGrant>, ApiError> {
        let grants = GrantsRequest {
            grants: vec![grant(whole, device, access)?],
        };
        self.grant_devices(&grants).await
    }
}
