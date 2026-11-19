//! The requests each key action makes, in the order the desktop app makes
//! them (clients/app/src/collection_keys.ts).
use std::collections::HashSet;

use p256::SecretKey;
use p256::elliptic_curve::Generate;

use super::{
    AccountKeys, CORE, DEVICE_SLOT, Inner, KeyError, KeyState, LOST_DEVICE_KEY, Row, Secrets,
    TokenHolder, failed, pin_slot,
};
use crate::api::NO_BODY;
use crate::api::extensions::{EncryptionUpdate, ExtensionInstall};
use crate::api::keys::{
    CollectionGrantsRequest, CollectionIndex, Countersign, GrantsRequest, HeldKey,
    SignaturesRequest,
};
use crate::approval::Access;
use crate::crypto;
use crate::store::{Clock, Keys, Method, Storage, Store, Transport};
use crate::trust::Pin;
use crate::{Error, IdentityKey};
use zeroize::Zeroizing;

/// Records read per request while moving a collection to a new key.
const PAGE: usize = 500;

async fn write_pin(secrets: &impl Secrets, key: &IdentityKey) -> Result<(), KeyError> {
    let json = serde_json::to_vec(&Pin::of(key)).map_err(|_| KeyError::Crypto(Error::Malformed))?;
    secrets
        .write(&pin_slot(&key.identity_id), &json)
        .await
        .map_err(KeyError::Keychain)
}

async fn read_pin(secrets: &impl Secrets, identity_id: &str) -> Result<Option<Pin>, KeyError> {
    let bytes = secrets
        .read(&pin_slot(identity_id))
        .await
        .map_err(KeyError::Keychain)?;
    Ok(bytes.and_then(|b| serde_json::from_slice(&b).ok()))
}

impl AccountKeys {
    /// The device key, read from `secrets` once. With none stored, one is
    /// made, unless the server has a key for this session (`server_key`):
    /// then the stored one is missing, and `None` comes back.
    async fn device(
        &self,
        secrets: &impl Secrets,
        server_key: Option<&str>,
    ) -> Result<Option<SecretKey>, KeyError> {
        if let Some(device) = self.inner.borrow().device.clone() {
            return Ok(Some(device));
        }
        let stored = secrets
            .read(DEVICE_SLOT)
            .await
            .map_err(KeyError::Keychain)?;
        let device = match stored {
            Some(der) => crypto::from_pkcs8(&der)?,
            None if server_key.is_some() => return Ok(None),
            None => {
                let device = SecretKey::generate();
                secrets
                    .write(DEVICE_SLOT, &crypto::pkcs8(&device))
                    .await
                    .map_err(KeyError::Keychain)?;
                device
            }
        };
        // Another load may have read or made it meanwhile; the first wins.
        let mut inner = self.inner.borrow_mut();
        Ok(Some(inner.device.get_or_insert(device).clone()))
    }

    // With nothing encrypted, a keychain that cannot be read only means
    // there is no key to load.
    async fn has_device_key(&self, secrets: &impl Secrets) -> bool {
        self.inner.borrow().device.is_some()
            || matches!(secrets.read(DEVICE_SLOT).await, Ok(Some(_)))
    }

    /// Reads the encrypted collections, the account key and the collection
    /// keys, and opens what this device can. Nothing past the encrypted
    /// collections is read while nothing is encrypted, no device key is
    /// stored and `make_device` is false. A load that ends after a later
    /// one started changes nothing.
    pub async fn load<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
        make_device: bool,
    ) -> Result<(), KeyError> {
        let load = self.loads.get() + 1;
        self.loads.set(load);
        let stale = || self.loads.get() != load;

        let installs = store.extensions().await?;
        let encrypted = installs.iter().any(|i| !i.encrypted_collections.is_empty());
        if !make_device && !encrypted && !self.has_device_key(secrets).await {
            if !stale() {
                let mut inner = self.inner.borrow_mut();
                inner.installs = installs;
                inner.status = None;
                inner.lost_device_key = false;
                inner.to_rekey.clear();
            }
            return Ok(());
        }
        let account_id = store
            .account()
            .ok_or_else(|| failed("no workspace is open"))?;
        let mut index = store.collection_keys().await?;
        let Some(device) = self.device(secrets, index.public_key.as_deref()).await? else {
            return self.lost(installs, load);
        };
        let device_public_key = crypto::public_key_of(&device);
        if index.public_key.is_none() {
            store.register_device_key(&device_public_key).await?;
            index = store.collection_keys().await?;
        }
        if index.public_key.as_deref() != Some(device_public_key.as_str()) {
            return self.lost(installs, load);
        }
        let identity = store.identity_keys().await?;
        let pin = read_pin(secrets, &identity.identity_id).await?;
        if stale() {
            return Ok(());
        }
        let (write, countersign) = {
            let mut inner = self.inner.borrow_mut();
            inner.installs = installs;
            inner.lost_device_key = false;
            inner.to_rekey = index.collections_to_rekey.clone();
            inner.open(&account_id, identity, &index, &device, pin)?
        };
        if let Some(key) = write {
            write_pin(secrets, &key).await?;
        }
        if !countersign.is_empty() {
            // Best effort: the next load tries again.
            let _ = store
                .countersign_grants(&Countersign {
                    signatures: countersign,
                })
                .await;
        }
        Ok(())
    }

    // The server has a key for this session that this device does not
    // hold. Keys opened before stay closed too.
    fn lost(&self, installs: Vec<ExtensionInstall>, load: u64) -> Result<(), KeyError> {
        if self.loads.get() == load {
            let mut inner = self.inner.borrow_mut();
            *inner = Inner {
                device: inner.device.take(),
                installs,
                lost_device_key: true,
                ..Inner::default()
            };
        }
        Ok(())
    }

    async fn ensure_approved<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
    ) -> Result<(), KeyError> {
        self.load(store, secrets, true).await?;
        if self.lost_device_key() {
            return Err(failed(LOST_DEVICE_KEY));
        }
        match self.status() {
            Some(s) if s.state == KeyState::Approved => Ok(()),
            _ => Err(failed(
                "set up or approve your account key in Settings first",
            )),
        }
    }

    /// Makes the person's first account key on this device, or a new one
    /// that replaces a key no device here can open (ask first when
    /// [`replacing`](Self::replacing)), and answers its recovery code, to
    /// show once.
    pub async fn set_up<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
    ) -> Result<Zeroizing<String>, KeyError> {
        self.load(store, secrets, true).await?;
        if self.lost_device_key() {
            return Err(failed(LOST_DEVICE_KEY));
        }
        let device = self
            .device(secrets, None)
            .await?
            .ok_or_else(|| failed("this device has no key yet"))?;
        let (body, replace) = {
            let mut inner = self.inner.borrow_mut();
            let replace = inner.index()?.current().is_some();
            (inner.create(&device, replace)?, replace)
        };
        if replace {
            store.delete_identity_key().await?;
        }
        let stored = store.create_identity_key(&body).await?;
        let code = self.commit(secrets, stored).await?;
        self.load(store, secrets, false).await?;
        code.ok_or_else(|| failed("no recovery code was made"))
    }

    async fn commit(
        &self,
        secrets: &impl Secrets,
        stored: IdentityKey,
    ) -> Result<Option<Zeroizing<String>>, KeyError> {
        self.inner.borrow().check_pending(&stored)?;
        // The pending key stays until the pin is written, so a refused
        // keychain prompt can be retried.
        write_pin(secrets, &stored).await?;
        self.inner.borrow_mut().commit(stored)
    }

    /// Trusts the key that approved this device, once the person saw the
    /// same pairing code on the device that approved it.
    pub async fn trust_approval<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
    ) -> Result<(), KeyError> {
        let key = self
            .inner
            .borrow()
            .awaiting
            .clone()
            .ok_or_else(|| failed("no approval is waiting"))?;
        write_pin(secrets, &key).await?;
        self.load(store, secrets, false).await
    }

    /// Lets device `device_id` open the account key, after the person
    /// compared [`approval`](Self::approval)'s code. `full` adds the
    /// signing half, for a desktop.
    pub async fn approve<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
        device_id: &str,
        full: bool,
    ) -> Result<(), KeyError> {
        let (whole, device) = self.inner.borrow().approving(device_id)?;
        let access = if full {
            Access::Full
        } else {
            Access::ReadWrite
        };
        store.approve_device(&whole, &device, access).await?;
        self.load(store, secrets, false).await
    }

    /// Signs device `device_id` out and replaces the account key, then
    /// moves every encrypted collection this device holds to a new key, so
    /// the keys the device kept open nothing written later.
    pub async fn revoke<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
        device_id: &str,
    ) -> Result<(), KeyError> {
        self.ensure_approved(store, secrets).await?;
        let device = self
            .device(secrets, None)
            .await?
            .ok_or_else(|| failed("this device has no key yet"))?;
        let body = self
            .inner
            .borrow_mut()
            .rotate(&device, &[device_id.to_string()])?;
        let stored = store.rotate_identity_key(&body).await?;
        self.commit(secrets, stored).await?;
        self.load(store, secrets, false).await?;
        let account_id = store
            .account()
            .ok_or_else(|| failed("no workspace is open"))?;
        for (extension_id, collection) in self.encrypted_collections() {
            if self.holds(&account_id, &extension_id, &collection) {
                self.move_to_new_key(store, secrets, &extension_id, &collection, &[])
                    .await?;
            }
        }
        Ok(())
    }

    /// Opens the account key with the recovery code and approves this
    /// device with it.
    pub async fn recover<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
        code: &str,
    ) -> Result<(), KeyError> {
        self.load(store, secrets, true).await?;
        let device = self
            .device(secrets, None)
            .await?
            .ok_or_else(|| failed("this device has no key yet"))?;
        let (grant, unlocked) = self.inner.borrow().recover(&device, code)?;
        write_pin(secrets, &unlocked.key).await?;
        self.inner.borrow_mut().unlocked = Some(unlocked);
        store
            .grant_devices(&GrantsRequest {
                grants: vec![grant],
            })
            .await?;
        self.load(store, secrets, false).await
    }

    /// After the safety numbers matched, trusts member `identity_id`'s key
    /// and gives it every key this device holds in the workspace.
    pub async fn verify_member<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
        identity_id: &str,
    ) -> Result<(), KeyError> {
        let signature = self.inner.borrow().verify_member(identity_id)?;
        let subject = signature.subject_id.clone();
        store
            .sign_member_keys(&SignaturesRequest {
                signatures: vec![signature],
            })
            .await?;
        self.load(store, secrets, false).await?;
        self.share_with(store, &subject).await?;
        Ok(())
    }

    /// Gives verified member key `identity_key_id` every key this device
    /// holds in the workspace; answers how many.
    pub async fn share_with<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        identity_key_id: &str,
    ) -> Result<usize, KeyError> {
        let account_id = store
            .account()
            .ok_or_else(|| failed("no workspace is open"))?;
        let grants = self.inner.borrow().share(&account_id, identity_key_id)?;
        let count = grants.len();
        if count > 0 {
            store
                .grant_collection_keys(&CollectionGrantsRequest { grants })
                .await?;
        }
        Ok(count)
    }

    /// Every encrypted collection, as (extension, collection).
    pub fn encrypted_collections(&self) -> Vec<(String, String)> {
        self.inner
            .borrow()
            .installs
            .iter()
            .flat_map(|i| {
                i.encrypted_collections
                    .keys()
                    .map(|c| (i.extension_id.clone(), c.clone()))
            })
            .collect()
    }

    /// Turns on end-to-end encryption for a collection, or moves it to a
    /// new key, signing out the key tokens in `revoke`. Turning it on gives
    /// every member's account key the key; a move keeps everyone who held
    /// the old one. Answers how many tokens were left without the new key
    /// because no trusted key signed them. The server refuses the change if
    /// a record changed while it ran.
    pub async fn move_to_new_key<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
        extension_id: &str,
        collection: &str,
        revoke: &[String],
    ) -> Result<usize, KeyError> {
        if extension_id == CORE {
            // Writes still in the outbox would be refused once the
            // collection is sealed, or sealed under the old key.
            store.flush().await;
        }
        self.ensure_approved(store, secrets).await?;
        let account_id = store
            .account()
            .ok_or_else(|| failed("no workspace is open"))?;
        let current = self.version(extension_id, collection);
        if current.is_some() && !self.holds(&account_id, extension_id, collection) {
            return Err(failed(
                "this device has no key for the collection, so it cannot re-encrypt it",
            ));
        }
        let index = store.collection_keys().await?;
        let (people, tokens) = holders(&index, extension_id, collection, current, revoke);
        let records = read_all(store, extension_id, collection).await?;
        let rekeyed = self.inner.borrow().rekey(
            &account_id,
            extension_id,
            collection,
            current,
            &records,
            &people,
            &tokens,
        )?;
        let update = EncryptionUpdate {
            key_version: rekeyed.key_version,
            records: rekeyed.records,
            grants: rekeyed.grants,
            revoke_session_ids: Some(revoke.to_vec()),
        };
        store
            .move_collection_key(extension_id, collection, &update)
            .await?;
        self.load(store, secrets, false).await?;
        Ok(rekeyed.uncertified)
    }

    /// After a member left, or once a collection seals more fields, moves
    /// each listed collection this device holds to a new key. Only a device
    /// that holds the whole account key does; another may get there first,
    /// and a failure is tried again on the next load. Answers the
    /// collections moved because a member left.
    pub async fn rekey_listed<S: Storage, T: Transport, K: Keys, C: Clock>(
        &self,
        store: &Store<S, T, K, C>,
        secrets: &impl Secrets,
    ) -> Vec<String> {
        let full = self.status().is_some_and(|s| s.full);
        if self.rekeying.get() || !full {
            return vec![];
        }
        let Some(account_id) = store.account() else {
            return vec![];
        };
        let entries = self.inner.borrow().to_rekey.clone();
        self.rekeying.set(true);
        let mut moved = vec![];
        let mut done = HashSet::new();
        for entry in &entries {
            let id = (entry.extension_id.clone(), entry.collection.clone());
            if done.contains(&id)
                || !self.holds(&account_id, &entry.extension_id, &entry.collection)
            {
                continue;
            }
            done.insert(id);
            let result = self
                .move_to_new_key(store, secrets, &entry.extension_id, &entry.collection, &[])
                .await;
            let left = entries.iter().any(|e| {
                e.extension_id == entry.extension_id
                    && e.collection == entry.collection
                    && e.reason.is_none()
            });
            if result.is_ok() && left {
                moved.push(entry.collection.clone());
            }
        }
        self.rekeying.set(false);
        moved
    }
}

/// Who keeps the collection's key across a move: members' account keys
/// (all of them when it is turned on) and key tokens that held the current
/// version, less the tokens in `revoke`.
fn holders(
    index: &CollectionIndex,
    extension_id: &str,
    collection: &str,
    current: Option<u32>,
    revoke: &[String],
) -> (Vec<String>, Vec<TokenHolder>) {
    let holds = |keys: &[HeldKey]| {
        current.is_some_and(|v| {
            keys.iter().any(|k| {
                k.extension_id == extension_id && k.collection == collection && k.key_version == v
            })
        })
    };
    let people = index
        .people
        .iter()
        .filter(|p| current.is_none() || holds(&p.collection_keys))
        .map(|p| p.id.clone())
        .collect();
    let own = index
        .holders
        .iter()
        .filter(|h| h.carries_keys && !revoke.contains(&h.id) && holds(&h.collection_keys))
        .filter_map(|h| {
            Some(TokenHolder {
                id: Some(h.id.clone()),
                public_key: h.public_key.clone()?,
                certificate: h.token_certificate.clone(),
                signer_id: h.token_signer_id.clone(),
            })
        });
    let members = index
        .member_tokens
        .iter()
        .filter(|t| holds(&t.collection_keys))
        .map(|t| TokenHolder {
            id: None,
            public_key: t.public_key.clone(),
            certificate: t.certificate.clone(),
            signer_id: t.signer_id.clone(),
        });
    (people, own.chain(members).collect())
}

/// Every record of a collection, as a move to a new key reads them.
async fn read_all<S: Storage, T: Transport, K: Keys, C: Clock>(
    store: &Store<S, T, K, C>,
    extension_id: &str,
    collection: &str,
) -> Result<Vec<Row>, KeyError> {
    let path = if extension_id == CORE {
        format!("/extensions/{CORE}/encryption/{collection}/records")
    } else {
        format!("/extensions/{extension_id}/records/{collection}")
    };
    let limit = PAGE.to_string();
    let mut rows = vec![];
    let mut offset = 0;
    loop {
        let at = offset.to_string();
        let page: Vec<Row> = store
            .request(
                Method::Get,
                &path,
                &[("limit", &limit), ("offset", &at)],
                NO_BODY,
            )
            .await?;
        let done = page.len() < PAGE;
        rows.extend(page);
        if done {
            return Ok(rows);
        }
        offset += PAGE;
    }
}
