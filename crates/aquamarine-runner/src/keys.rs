//! The account key's decrypting half, as a desktop granted it to this
//! runner, and the notes keys it opens. Like the web app's backend
//! (`webBackend` in `clients/app/src/account_keys.ts`): it trusts only the
//! pinned account key and the rotations signed from it, and opens only
//! collection keys that one of those keys signed. Everything stays in
//! memory.
use std::collections::HashMap;

use aquamarine_core::crypto::{self, SecretKey};
use aquamarine_core::trust::{self, Pin};
use aquamarine_core::{IdentityKey, messages};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::api::Api;

pub const CORE: &str = "aquamarine";
pub const PAGES: &str = "pages";
pub const PEOPLE: &str = "people";

/// What `GET /identity_key` says about this runner.
pub enum Approval {
    /// No desktop approved it yet. `code` is the pairing code for the
    /// current account key, which `key` is.
    Waiting { code: String, key: IdentityKey },
    /// Approved under `key`, which is not pinned yet.
    Approved { key: IdentityKey },
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn identity_keys(identity: &Value) -> Vec<IdentityKey> {
    identity
        .get("keys")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|k| serde_json::from_value(k.clone()).ok())
        .collect()
}

/// Whether `identity`'s grant to this session is certified by `key` for
/// the decrypting half only.
fn certified(identity: &Value, key: &IdentityKey, device_public_key: &str) -> bool {
    let grant = &identity["grant"];
    let session = identity
        .get("devices")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|d| d.get("current").and_then(Value::as_bool) == Some(true))
        .map(|d| text(d, "id"))
        .unwrap_or("");
    let signing = !text(grant, "wrapped_signing_key").is_empty();
    !grant.is_null()
        && !signing
        && crypto::verify(
            &key.signing_public_key,
            text(grant, "certificate"),
            &messages::device(
                &key.identity_id,
                key.version,
                session,
                device_public_key,
                false,
            ),
        )
}

pub async fn approval(api: &Api, device: &SecretKey) -> Result<Approval, String> {
    let identity = api.get("/identity_key").await.map_err(|e| e.to_string())?;
    let keys = identity_keys(&identity);
    let current = keys
        .into_iter()
        .find(|k| k.retired_at.is_none())
        .ok_or("your account has no account key yet; set up encryption on a desktop first")?;
    let device_public_key = crypto::public_key_of(device);
    if certified(&identity, &current, &device_public_key) {
        Ok(Approval::Approved { key: current })
    } else {
        Ok(Approval::Waiting {
            code: trust::pairing_code(&current.signing_public_key, &device_public_key),
            key: current,
        })
    }
}

/// One collection's keys by version.
pub type Versions = HashMap<u32, Zeroizing<Vec<u8>>>;

/// The notes keys by version, and the workspace they belong to.
pub struct Keys {
    pub account_id: String,
    pub pages: Versions,
    /// Each end-to-end encrypted extension collection's keys, by
    /// `(extension, collection)`.
    pub records: HashMap<(String, String), Versions>,
}

impl Keys {
    /// Notes are end-to-end encrypted in this workspace.
    pub fn sealed(&self) -> bool {
        !self.pages.is_empty()
    }

    /// This runner holds a key for the extension's collection, which is
    /// then end-to-end encrypted.
    pub fn holds(&self, extension: &str, collection: &str) -> bool {
        self.records
            .get(&(extension.to_string(), collection.to_string()))
            .is_some_and(|held| !held.is_empty())
    }

    /// A sealed page's `{ title, body }`, or `None` when it does not open.
    pub fn open_page(&self, id: &str, version: u32, ciphertext: &str) -> Option<Value> {
        let plain = self.open(CORE, PAGES, id, version, ciphertext)?;
        serde_json::from_slice(&plain).ok()
    }

    /// A sealed record's JSON text as it was sealed.
    pub fn open(
        &self,
        extension: &str,
        collection: &str,
        id: &str,
        version: u32,
        ciphertext: &str,
    ) -> Option<Zeroizing<Vec<u8>>> {
        let held = match (extension, collection) {
            (CORE, PAGES) => &self.pages,
            (CORE, _) => return None,
            _ => self
                .records
                .get(&(extension.to_string(), collection.to_string()))?,
        };
        let key = held.get(&version)?;
        let aad = messages::record_aad(&self.account_id, extension, collection, id, version);
        crypto::decrypt(key, ciphertext, &aad).ok()
    }

    /// A note's `{ title, body }` sealed under the newest notes key, with
    /// that key's version.
    pub fn seal_page(&self, id: &str, title: &str, body: &str) -> Option<(String, u32)> {
        let (&version, key) = self.pages.iter().max_by_key(|(v, _)| **v)?;
        let aad = messages::record_aad(&self.account_id, CORE, PAGES, id, version);
        let plain = Zeroizing::new(
            serde_json::to_vec(&serde_json::json!({ "title": title, "body": body })).ok()?,
        );
        let sealed = crypto::encrypt(key, &plain, &aad).ok()?;
        Some((sealed, version))
    }
}

/// The keys this runner may open now. Refuses when it is not approved, or
/// when the current account key is not one the pin leads to (a reset,
/// which needs `init` again).
pub async fn load(api: &Api, device: &SecretKey, pin: &Pin) -> Result<Keys, String> {
    let identity = api.get("/identity_key").await.map_err(|e| e.to_string())?;
    let keys = identity_keys(&identity);
    let own = trust::chain(&keys, pin);
    let current = keys
        .iter()
        .find(|k| k.retired_at.is_none())
        .ok_or("the account has no account key")?;
    if own.last().map(|k| &k.id) != Some(&current.id) {
        return Err(
            "the account key was replaced without a rotation this runner can follow; run init again"
                .into(),
        );
    }
    let device_public_key = crypto::public_key_of(device);
    if !certified(&identity, current, &device_public_key) {
        return Err("this runner is not approved; approve it on a desktop".into());
    }
    let grant = &identity["grant"];
    let pkcs8 = crypto::unwrap(
        device,
        text(grant, "ephemeral_public_key"),
        text(grant, "wrapped_key"),
        &messages::identity_grant_aad(
            &device_public_key,
            &current.identity_id,
            current.version,
            "encryption",
        ),
    )
    .map_err(|_| "the account key sent to this runner does not open")?;
    let encryption = crypto::from_pkcs8(&pkcs8).map_err(|_| "the account key is not a key")?;
    if crypto::public_key_of(&encryption) != current.encryption_public_key {
        return Err("the account key sent to this runner does not match its public key".into());
    }

    // `/collection_keys` lists this workspace's keys; `/identity_key` names
    // their workspace.
    let here = api
        .get("/collection_keys")
        .await
        .map_err(|e| e.to_string())?;
    let ids: Vec<&str> = here
        .get("keys")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|g| text(g, "id"))
        .collect();
    let mut account_id = String::new();
    let mut pages = HashMap::new();
    let mut records: HashMap<(String, String), Versions> = HashMap::new();
    for g in identity
        .get("collection_keys")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (extension, collection) = (text(g, "extension_id"), text(g, "collection"));
        if extension == CORE && collection != PAGES {
            continue;
        }
        if !ids.contains(&text(g, "id")) || text(g, "identity_key_id") != current.id {
            continue;
        }
        let Some(version) = g
            .get("key_version")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
        else {
            continue;
        };
        let account = text(g, "account_id");
        let signed = own.iter().any(|k| {
            k.id == text(g, "signer_id")
                && crypto::verify(
                    &k.signing_public_key,
                    text(g, "signature"),
                    &messages::collection_grant(
                        account,
                        extension,
                        collection,
                        version,
                        &current.encryption_public_key,
                        text(g, "ephemeral_public_key"),
                        text(g, "wrapped_key"),
                    ),
                )
        });
        if !signed {
            continue;
        }
        let Ok(key) = crypto::unwrap(
            &encryption,
            text(g, "ephemeral_public_key"),
            text(g, "wrapped_key"),
            &messages::collection_grant_aad(
                &current.encryption_public_key,
                extension,
                collection,
                version,
            ),
        ) else {
            continue;
        };
        if key.len() == crypto::KEY_BYTES {
            account_id = account.to_string();
            let held = if extension == CORE {
                &mut pages
            } else {
                records
                    .entry((extension.to_string(), collection.to_string()))
                    .or_default()
            };
            held.insert(version, key);
        }
    }
    Ok(Keys {
        account_id,
        pages,
        records,
    })
}
