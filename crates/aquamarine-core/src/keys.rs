//! Making and opening the account key's grants, and wrapping collection
//! keys to an account key.
use p256::SecretKey;

use crate::api::keys::{CollectionGrant, IdentityGrant};
use crate::{Error, IdentityKey, Result, crypto, messages, trust};

pub fn grant_part_aad(recipient: &str, key: &IdentityKey, part: &str) -> String {
    messages::identity_grant_aad(recipient, &key.identity_id, key.version, part)
}

/// The key's halves wrapped to `recipient`, with a certificate when it is a
/// device (`session_id`) rather than the recovery key.
pub fn identity_grant(
    key: &IdentityKey,
    encryption: &SecretKey,
    signing: Option<&SecretKey>,
    signer: &SecretKey,
    recipient: &str,
    session_id: Option<&str>,
) -> Result<IdentityGrant> {
    let enc = crypto::pkcs8(encryption);
    let enc_aad = grant_part_aad(recipient, key, "encryption");
    let sign_aad = grant_part_aad(recipient, key, "signing");
    let sign_der = signing.map(crypto::pkcs8);
    let mut parts: Vec<(&[u8], &str)> = vec![(enc.as_slice(), enc_aad.as_str())];
    if let Some(der) = sign_der.as_ref() {
        parts.push((der.as_slice(), sign_aad.as_str()));
    }
    let (ephemeral_public_key, mut wrapped) = crypto::wrap_parts(&parts, recipient)?;
    let certificate = session_id.map(|id| {
        let message = messages::device(
            &key.identity_id,
            key.version,
            id,
            recipient,
            signing.is_some(),
        );
        crypto::sign(signer, &message)
    });
    Ok(IdentityGrant {
        session_id: session_id.map(str::to_string),
        ephemeral_public_key,
        wrapped_signing_key: if signing.is_some() {
            Some(wrapped.remove(1))
        } else {
            None
        },
        wrapped_key: wrapped.remove(0),
        certificate,
        ..IdentityGrant::default()
    })
}

/// Opens a grant to `holder`. [`Error::Untrusted`] when a half is not the
/// one `key` names.
pub fn open_identity_grant(
    grant: &IdentityGrant,
    holder: &SecretKey,
    key: &IdentityKey,
) -> Result<(SecretKey, Option<SecretKey>)> {
    let recipient = crypto::public_key_of(holder);
    let open = |wrapped: &str, part: &str, public_key: &str| -> Result<SecretKey> {
        let aad = grant_part_aad(&recipient, key, part);
        let der = crypto::unwrap(holder, &grant.ephemeral_public_key, wrapped, &aad)?;
        let secret = crypto::from_pkcs8(&der)?;
        if crypto::public_key_of(&secret) != public_key {
            return Err(Error::Untrusted);
        }
        Ok(secret)
    };
    let encryption = open(&grant.wrapped_key, "encryption", &key.encryption_public_key)?;
    let signing = grant
        .wrapped_signing_key
        .as_deref()
        .map(|wrapped| open(wrapped, "signing", &key.signing_public_key))
        .transpose()?;
    Ok((encryption, signing))
}

/// A collection key wrapped to an identity key, signed by `signer`.
pub fn signed_grant(
    secret: &[u8],
    holder: &IdentityKey,
    signer: &SecretKey,
    account_id: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
) -> Result<CollectionGrant> {
    let aad = messages::collection_grant_aad(
        &holder.encryption_public_key,
        extension_id,
        collection,
        version,
    );
    let (ephemeral_public_key, wrapped_key) =
        crypto::wrap(secret, &holder.encryption_public_key, &aad)?;
    let mut grant = CollectionGrant {
        id: None,
        identity_key_id: Some(holder.id.clone()),
        session_id: None,
        token_public_key: None,
        account_id: Some(account_id.to_string()),
        extension_id: extension_id.to_string(),
        collection: collection.to_string(),
        key_version: version,
        ephemeral_public_key,
        wrapped_key,
        signer_id: None,
        signature: None,
    };
    let message = trust::grant_message(&grant, account_id, &holder.encryption_public_key);
    grant.signature = Some(crypto::sign(signer, &message));
    Ok(grant)
}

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
