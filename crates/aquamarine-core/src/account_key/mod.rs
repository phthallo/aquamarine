//! The person's account key on this device, and the collection keys it
//! opens (docs/behaviour/encryption). The private keys never leave this
//! module: callers get states, codes to compare and opened records, and the
//! recovery code once, when a key is made. Every key the server sends is
//! checked against keys this device trusts ([`crate::trust`]) before use.
//!
//! The server calls the account key the identity key. The flows match the
//! desktop app's (clients/app/src-tauri/src/keys and
//! clients/app/src/collection_keys.ts) request for request, and keep the
//! device key and pins in the same secret slots, so either app reads what
//! the other wrote.
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::future::Future;

use p256::SecretKey;
use rand_core::OsRng;
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use crate::api::extensions::{ExtensionInstall, Reencrypted};
use crate::api::keys::{
    CollectionGrant, CollectionIndex, CollectionRef, CreateIdentityKey, Device, GrantSignature,
    IdentityGrant, IdentityIndex, NewIdentityKey, NewSignature, RotateIdentityKey,
};
use crate::api::settings::KeyToken;
use crate::approval::{self, WholeKey};
use crate::crypto::{self, KEY_BYTES};
use crate::keys::{identity_grant, new_key, open_identity_grant, signed_grant};
use crate::sealed::{CollectionKey, EventText, PageText};
use crate::store::ApiError;
use crate::trust::{self, Pin};
use crate::{Error, IdentityKey, messages};

mod flows;

/// The secret slot of this device's P-256 key, as PKCS8 DER.
pub const DEVICE_SLOT: &str = "collection_device_key";

/// The extension id the app's own collections (pages and calendar events)
/// are encrypted under.
pub const CORE: &str = "aquamarine";

pub const LOST_DEVICE_KEY: &str = "This session's key is not on this device. If you keep it in a password manager or keychain app, start or unlock it and reopen Aquamarine; otherwise sign in again to use encryption here.";

/// Where the device key and the pins are kept: the system keychain. The
/// error is a message to show; it never holds a secret.
pub trait Secrets {
    /// `None` when the slot is empty.
    fn read(&self, name: &str) -> impl Future<Output = Result<Option<Zeroizing<Vec<u8>>>, String>>;
    fn write(&self, name: &str, bytes: &[u8]) -> impl Future<Output = Result<(), String>>;
}

fn pin_slot(identity_id: &str) -> String {
    format!("identity_pin_{identity_id}")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyState {
    /// The person has no account key yet.
    None,
    /// Approve this device from another; compare `pairing_code`.
    Unapproved,
    /// Another device approved this one; compare `pairing_code`, then
    /// [`AccountKeys::trust_approval`].
    Confirm,
    /// The account key was replaced by one this device cannot follow from
    /// the one it trusted; as `Confirm`.
    Reset,
    Approved,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemberStatus {
    pub identity_id: String,
    /// The member's current key, if they have one.
    pub identity_key_id: Option<String>,
    pub verified: bool,
}

/// What this device made of the account key on its last load.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Status {
    pub state: KeyState,
    /// Holds the signing half too: can approve devices and share keys.
    pub full: bool,
    pub device_public_key: String,
    pub pairing_code: Option<String>,
    /// Collection keys the server sent that no trusted key signed.
    pub skipped: usize,
    pub members: Vec<MemberStatus>,
}

/// Why a key action failed. Every message is safe to show and log: none
/// holds key material or a recovery code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KeyError {
    Refused(ApiError),
    /// The keychain's message.
    Keychain(String),
    Crypto(Error),
    Untrusted(&'static str),
    Failed(String),
}

impl KeyError {
    pub fn message(&self) -> String {
        match self {
            KeyError::Refused(e) => e.message.clone(),
            KeyError::Keychain(m) | KeyError::Failed(m) => m.clone(),
            KeyError::Crypto(e) => e.to_string(),
            KeyError::Untrusted(m) => (*m).to_string(),
        }
    }
}

impl std::fmt::Display for KeyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

impl From<ApiError> for KeyError {
    fn from(e: ApiError) -> Self {
        KeyError::Refused(e)
    }
}

impl From<Error> for KeyError {
    fn from(e: Error) -> Self {
        KeyError::Crypto(e)
    }
}

fn failed(message: &str) -> KeyError {
    KeyError::Failed(message.to_string())
}

type Secret = Zeroizing<[u8; KEY_BYTES]>;

struct Unlocked {
    key: IdentityKey,
    encryption: SecretKey,
    signing: Option<SecretKey>,
}

// A key made here that the server has not stored yet.
struct Pending {
    key: IdentityKey,
    encryption: SecretKey,
    signing: SecretKey,
    recovery_code: Option<Zeroizing<String>>,
}

#[derive(Default)]
struct Inner {
    device: Option<SecretKey>,
    installs: Vec<ExtensionInstall>,
    status: Option<Status>,
    lost_device_key: bool,
    to_rekey: Vec<CollectionRef>,
    /// The server has had a key for this person, or this device pinned
    /// one: making a key replaces it.
    replacing: bool,
    index: Option<IdentityIndex>,
    session_id: Option<String>,
    unlocked: Option<Unlocked>,
    // Keys this device trusts: its own chain, then verified members'.
    trusted: Vec<IdentityKey>,
    // A key the server says approved this device, waiting for the person
    // to compare codes.
    awaiting: Option<IdentityKey>,
    pending: Option<Pending>,
    collection: HashMap<String, Secret>,
    // Keys opened from unsigned grants wrapped to this device itself, from
    // before account keys. The server may have chosen them, so nothing new
    // is sealed with them.
    legacy: HashSet<String>,
}

/// This device's account key and collection keys. Held for the signed-in
/// person; [`forget`](Self::forget) on sign-out.
#[derive(Default)]
pub struct AccountKeys {
    inner: RefCell<Inner>,
    /// Bumped by each load, so an older load that ends later is dropped.
    loads: Cell<u64>,
    rekeying: Cell<bool>,
}

fn slot(account_id: &str, extension_id: &str, collection: &str, version: u32) -> String {
    format!("{account_id}|{extension_id}|{collection}|{version}")
}

/// A key token's parts for `POST /settings/devices` (`key_token`), with
/// `expires_at` left to the caller, and the secret to show once as
/// `aqm_<id>.<secret>`.
pub struct KeyTokenParts {
    pub secret: Zeroizing<String>,
    pub token: KeyToken,
}

impl AccountKeys {
    pub fn status(&self) -> Option<Status> {
        self.inner.borrow().status.clone()
    }

    pub fn identity(&self) -> Option<IdentityIndex> {
        self.inner.borrow().index.clone()
    }

    pub fn installs(&self) -> Vec<ExtensionInstall> {
        self.inner.borrow().installs.clone()
    }

    /// The server has a key for this session that this device does not
    /// hold, so nothing wrapped to it opens here.
    pub fn lost_device_key(&self) -> bool {
        self.inner.borrow().lost_device_key
    }

    /// Making a key now replaces one: ask first.
    pub fn replacing(&self) -> bool {
        self.inner.borrow().replacing
    }

    /// The key version `extension_id`'s `collection` is encrypted with, or
    /// `None` while it is not end-to-end encrypted.
    pub fn version(&self, extension_id: &str, collection: &str) -> Option<u32> {
        version_in(&self.inner.borrow().installs, extension_id, collection)
    }

    /// Whether this device holds the key of the collection's current
    /// version.
    pub fn holds(&self, account_id: &str, extension_id: &str, collection: &str) -> bool {
        let inner = self.inner.borrow();
        version_in(&inner.installs, extension_id, collection).is_some_and(|v| {
            inner
                .collection
                .contains_key(&slot(account_id, extension_id, collection, v))
        })
    }

    /// The key of the workspace's pages at `version`. `sealing` refuses a
    /// key from before account keys, which only opens.
    pub fn page_key(
        &self,
        account_id: &str,
        version: u32,
        sealing: bool,
    ) -> Option<CollectionKey<PageText>> {
        let inner = self.inner.borrow();
        let bytes = inner.core_key(account_id, "pages", version, sealing)?;
        CollectionKey::new(account_id, version, bytes.as_ref()).ok()
    }

    /// As [`page_key`](Self::page_key), for calendar events.
    pub fn event_key(
        &self,
        account_id: &str,
        version: u32,
        sealing: bool,
    ) -> Option<CollectionKey<EventText>> {
        let inner = self.inner.borrow();
        let bytes = inner.core_key(account_id, "calendar_events", version, sealing)?;
        CollectionKey::new(account_id, version, bytes.as_ref()).ok()
    }

    /// An extension record's JSON, or `None` where this device cannot open
    /// it.
    pub fn open_record(
        &self,
        account_id: &str,
        extension_id: &str,
        collection: &str,
        id: &str,
        key_version: u32,
        ciphertext: &str,
    ) -> Option<Zeroizing<Vec<u8>>> {
        let inner = self.inner.borrow();
        let key = inner
            .held(account_id, extension_id, collection, key_version)
            .ok()?;
        let aad = messages::record_aad(account_id, extension_id, collection, id, key_version);
        crypto::decrypt(key.as_ref(), ciphertext, &aad).ok()
    }

    /// `json` sealed as record `id` under the collection's current key.
    pub fn seal_record(
        &self,
        account_id: &str,
        extension_id: &str,
        collection: &str,
        id: &str,
        json: &str,
    ) -> Result<(String, u32), KeyError> {
        let inner = self.inner.borrow();
        let version = version_in(&inner.installs, extension_id, collection).ok_or_else(|| {
            KeyError::Failed(format!(
                "{extension_id}'s {collection} are not end-to-end encrypted"
            ))
        })?;
        if inner
            .legacy
            .contains(&slot(account_id, extension_id, collection, version))
        {
            return Err(KeyError::Untrusted(
                "this collection still uses a key from before account keys; set up an account key and move it to a new key first",
            ));
        }
        let key = inner.held(account_id, extension_id, collection, version)?;
        let aad = messages::record_aad(account_id, extension_id, collection, id, version);
        Ok((
            crypto::encrypt(key.as_ref(), json.as_bytes(), &aad)?,
            version,
        ))
    }

    /// The safety number with member `identity_id`, to read to them.
    pub fn safety_number(&self, identity_id: &str) -> Result<String, KeyError> {
        let inner = self.inner.borrow();
        let mine = &inner
            .unlocked
            .as_ref()
            .ok_or_else(|| failed("this device does not hold the account key"))?
            .key;
        let theirs = inner.member_key(identity_id)?;
        Ok(trust::safety_number(mine, theirs))
    }

    /// The member's name and safety number for the verify confirm. Fails
    /// unless their key is signed by itself.
    pub fn verification(&self, identity_id: &str) -> Result<(String, String), KeyError> {
        let inner = self.inner.borrow();
        let (unlocked, _) = inner.signer()?;
        let member = inner
            .index()?
            .members
            .iter()
            .find(|m| m.identity_id == identity_id)
            .ok_or_else(|| failed("not a member of this workspace"))?;
        let theirs = inner.member_key(identity_id)?;
        if theirs.identity_id != identity_id
            || !crypto::verify(
                &theirs.signing_public_key,
                &theirs.self_signature,
                &messages::identity_key(theirs),
            )
        {
            return Err(KeyError::Untrusted(
                "their account key is not signed by itself",
            ));
        }
        let name = member
            .name
            .clone()
            .or(member.email_address.clone())
            .unwrap_or_else(|| "this person".into());
        Ok((name, trust::safety_number(&unlocked.key, theirs)))
    }

    /// The device's name and the code it must show, for the approve
    /// confirm.
    pub fn approval(&self, device_id: &str) -> Result<(String, String), KeyError> {
        let inner = self.inner.borrow();
        let (unlocked, _) = inner.signer()?;
        let device = inner.device_entry(device_id)?;
        let name = device.name.clone().unwrap_or_else(|| "this device".into());
        let code = approval::pairing_code(&unlocked.key, device);
        Ok((name, code))
    }

    /// The parts of a token that carries the keys of `collections`
    /// (extension, collection) at their current versions.
    pub fn key_token(
        &self,
        account_id: &str,
        collections: &[(String, String)],
    ) -> Result<KeyTokenParts, KeyError> {
        let inner = self.inner.borrow();
        let (unlocked, signing) = inner.signer()?;
        let secret = crypto::random::<32>();
        let pair = SecretKey::random(&mut OsRng);
        let public_key = crypto::public_key_of(&pair);
        let certificate = crypto::sign(signing, &messages::key_token(account_id, &public_key));
        let token_key = crypto::token_key(secret.as_ref(), &public_key);
        let encrypted_private_key = crypto::encrypt(
            token_key.as_ref(),
            &crypto::pkcs8(&pair),
            &messages::token_aad(&public_key),
        )?;
        let mut grants = Vec::with_capacity(collections.len());
        for (extension_id, collection) in collections {
            let version =
                version_in(&inner.installs, extension_id, collection).ok_or_else(|| {
                    KeyError::Failed(format!(
                        "{extension_id}'s {collection} are not end-to-end encrypted"
                    ))
                })?;
            let key = inner.held(account_id, extension_id, collection, version)?;
            grants.push(wrapped_to_token(
                key.as_ref(),
                &public_key,
                extension_id,
                collection,
                version,
                None,
                None,
            )?);
        }
        Ok(KeyTokenParts {
            secret: Zeroizing::new(crypto::encode(secret.as_ref())),
            token: KeyToken {
                secret_digest: crypto::sha256_hex(secret.as_ref()),
                public_key,
                encrypted_private_key,
                expires_at: None,
                certificate,
                signer_id: unlocked.key.id.clone(),
                grants,
            },
        })
    }

    /// Drops every key held in memory, on sign-out.
    pub fn forget(&self) {
        *self.inner.borrow_mut() = Inner::default();
        self.loads.set(self.loads.get() + 1);
    }
}

fn version_in(installs: &[ExtensionInstall], extension_id: &str, collection: &str) -> Option<u32> {
    installs
        .iter()
        .find(|i| i.extension_id == extension_id)
        .and_then(|i| i.encrypted_collections.get(collection).copied())
}

fn wrapped_to_token(
    key: &[u8],
    public_key: &str,
    extension_id: &str,
    collection: &str,
    version: u32,
    session_id: Option<String>,
    token_public_key: Option<String>,
) -> Result<CollectionGrant, KeyError> {
    let aad = messages::collection_grant_aad(public_key, extension_id, collection, version);
    let (ephemeral_public_key, wrapped_key) = crypto::wrap(key, public_key, &aad)?;
    Ok(CollectionGrant {
        id: None,
        identity_key_id: None,
        session_id,
        token_public_key,
        account_id: None,
        extension_id: extension_id.to_string(),
        collection: collection.to_string(),
        key_version: version,
        ephemeral_public_key,
        wrapped_key,
        signer_id: None,
        signature: None,
    })
}

/// A record as a move to a new key reads it: `data` while plain, else the
/// ciphertext, with fields sealed after the record was still in `data`.
#[derive(serde::Deserialize)]
struct Row {
    id: String,
    updated_at: String,
    #[serde(default)]
    data: Option<Value>,
    #[serde(default)]
    ciphertext: Option<String>,
    #[serde(default)]
    key_version: Option<u32>,
}

/// A key token that holds the collection's current key: one of the
/// person's own (`id`), or another member's, named by its public key.
struct TokenHolder {
    id: Option<String>,
    public_key: String,
    certificate: Option<String>,
    signer_id: Option<String>,
}

struct Rekeyed {
    key_version: u32,
    records: Vec<Reencrypted>,
    grants: Vec<CollectionGrant>,
    /// Tokens left without the new key: no trusted key signed them.
    uncertified: usize,
}

// A sealed row can come with `data` too: fields sealed after the row was,
// still plain on the server (a page's title). They join the decrypted
// ones, which win when both have a field.
fn with_plain_fields(
    opened: &[u8],
    plain: &Map<String, Value>,
) -> Result<Zeroizing<Vec<u8>>, KeyError> {
    let mut fields: Map<String, Value> =
        serde_json::from_slice(opened).map_err(|_| KeyError::Crypto(Error::Malformed))?;
    for (k, v) in plain {
        fields.entry(k.clone()).or_insert_with(|| v.clone());
    }
    let json = serde_json::to_vec(&fields).map_err(|_| KeyError::Crypto(Error::Malformed))?;
    Ok(Zeroizing::new(json))
}

impl Inner {
    fn index(&self) -> Result<&IdentityIndex, KeyError> {
        self.index
            .as_ref()
            .ok_or_else(|| failed("load the account key first"))
    }

    fn signer(&self) -> Result<(&Unlocked, &SecretKey), KeyError> {
        let unlocked = self
            .unlocked
            .as_ref()
            .ok_or_else(|| failed("this device does not hold the account key"))?;
        let signing = unlocked.signing.as_ref().ok_or_else(|| {
            failed("only a desktop device that holds the whole account key can do this")
        })?;
        Ok((unlocked, signing))
    }

    fn member_key(&self, identity_id: &str) -> Result<&IdentityKey, KeyError> {
        let member = self
            .index()?
            .members
            .iter()
            .find(|m| m.identity_id == identity_id)
            .ok_or_else(|| failed("not a member of this workspace"))?;
        member
            .keys
            .iter()
            .find(|k| k.retired_at.is_none())
            .ok_or_else(|| failed("they have not set up an account key yet"))
    }

    fn held(
        &self,
        account_id: &str,
        extension_id: &str,
        collection: &str,
        version: u32,
    ) -> Result<&Secret, KeyError> {
        self.collection
            .get(&slot(account_id, extension_id, collection, version))
            .ok_or_else(|| {
                KeyError::Failed(format!(
                    "this device has no key for {extension_id}'s {collection}; approve it from a device that has, or ask a member who holds the key to share it"
                ))
            })
    }

    fn core_key(
        &self,
        account_id: &str,
        collection: &str,
        version: u32,
        sealing: bool,
    ) -> Option<&Secret> {
        let id = slot(account_id, CORE, collection, version);
        if sealing && self.legacy.contains(&id) {
            return None;
        }
        self.collection.get(&id)
    }

    /// Checks what the server sent for the signed-in person and the open
    /// workspace, and opens what it can. Answers the pin to write, when
    /// the trusted key moved on along its chain, and the countersignatures
    /// to send.
    fn open(
        &mut self,
        account_id: &str,
        identity: IdentityIndex,
        collections: &CollectionIndex,
        device: &SecretKey,
        pin: Option<Pin>,
    ) -> Result<(Option<IdentityKey>, Vec<GrantSignature>), KeyError> {
        let device_public_key = crypto::public_key_of(device);
        if self
            .index
            .as_ref()
            .is_some_and(|i| i.identity_id != identity.identity_id)
        {
            let device = self.device.take();
            *self = Inner {
                device,
                ..Inner::default()
            };
        }
        self.session_id = identity
            .devices
            .iter()
            .find(|d| d.current)
            .map(|d| d.id.clone());
        self.unlocked = None;
        self.awaiting = None;
        self.trusted.clear();
        self.replacing = !identity.keys.is_empty() || pin.is_some();

        let own: Vec<IdentityKey> = pin
            .as_ref()
            .map(|p| trust::own(&identity, p).into_iter().cloned().collect())
            .unwrap_or_default();
        let mut write_pin = None;
        let mut status = Status {
            state: KeyState::None,
            full: false,
            device_public_key: device_public_key.clone(),
            pairing_code: None,
            skipped: 0,
            members: vec![],
        };
        if let Some(current) = identity.current().cloned() {
            let code = trust::pairing_code(&current.signing_public_key, &device_public_key);
            let session = self.session_id.as_deref().unwrap_or_default();
            let certified = identity.grant.as_ref().is_some_and(|g| {
                let message = messages::device(
                    &current.identity_id,
                    current.version,
                    session,
                    &device_public_key,
                    g.wrapped_signing_key.is_some(),
                );
                g.certificate
                    .as_deref()
                    .is_some_and(|c| crypto::verify(&current.signing_public_key, c, &message))
            });
            let follows = own.last().is_some_and(|k| k.id == current.id);
            status.state = match (certified, follows) {
                (false, _) => KeyState::Unapproved,
                (true, true) => KeyState::Approved,
                (true, false) if pin.is_some() => KeyState::Reset,
                (true, false) => KeyState::Confirm,
            };
            match (status.state, identity.grant.as_ref()) {
                (KeyState::Approved, Some(grant)) => {
                    let (encryption, signing) = open_identity_grant(grant, device, &current)?;
                    status.full = signing.is_some();
                    if pin.as_ref().is_some_and(|p| p.version != current.version) {
                        write_pin = Some(current.clone());
                    }
                    self.unlocked = Some(Unlocked {
                        key: current,
                        encryption,
                        signing,
                    });
                }
                (KeyState::Confirm | KeyState::Reset, _) => {
                    self.awaiting = Some(current);
                    status.pairing_code = Some(code);
                }
                _ => status.pairing_code = Some(code),
            }
        }

        let own_refs: Vec<&IdentityKey> = own.iter().collect();
        let member_keys: Vec<IdentityKey> = if self.unlocked.is_some() {
            trust::members(&identity, &own_refs)
                .into_iter()
                .cloned()
                .collect()
        } else {
            vec![]
        };
        status.members = identity
            .members
            .iter()
            .map(|m| {
                let current = m.keys.iter().find(|k| k.retired_at.is_none());
                MemberStatus {
                    identity_id: m.identity_id.clone(),
                    identity_key_id: current.map(|k| k.id.clone()),
                    verified: current.is_some_and(|c| member_keys.iter().any(|k| k.id == c.id)),
                }
            })
            .collect();
        self.trusted = own.into_iter().chain(member_keys).collect();
        self.index = Some(identity);
        let countersign = self.open_collection_keys(
            &mut status,
            account_id,
            collections,
            device,
            &device_public_key,
        );
        self.status = Some(status);
        Ok((write_pin, countersign))
    }

    fn open_collection_keys(
        &mut self,
        status: &mut Status,
        account_id: &str,
        collections: &CollectionIndex,
        device: &SecretKey,
        device_public_key: &str,
    ) -> Vec<GrantSignature> {
        let prefix = format!("{account_id}|");
        self.collection.retain(|k, _| !k.starts_with(&prefix));
        self.legacy.retain(|k| !k.starts_with(&prefix));
        let trusted: Vec<&IdentityKey> = self.trusted.iter().collect();
        let own_ids: HashSet<&str> = self
            .index
            .as_ref()
            .map(|i| i.keys.iter().map(|k| k.id.as_str()).collect())
            .unwrap_or_default();
        let mut opened: Vec<(String, Zeroizing<Vec<u8>>, bool)> = vec![];
        let mut countersign = vec![];

        for grant in &collections.keys {
            let id = slot(
                account_id,
                &grant.extension_id,
                &grant.collection,
                grant.key_version,
            );
            let result = match (
                &self.unlocked,
                grant.identity_key_id.as_deref(),
                grant.session_id.as_deref(),
            ) {
                (Some(unlocked), Some(holder), _) if holder == unlocked.key.id => {
                    let public = &unlocked.key.encryption_public_key;
                    if !trust::grant_signed(grant, account_id, public, &trusted) {
                        None
                    } else {
                        let aad = messages::collection_grant_aad(
                            public,
                            &grant.extension_id,
                            &grant.collection,
                            grant.key_version,
                        );
                        let key = crypto::unwrap(
                            &unlocked.encryption,
                            &grant.ephemeral_public_key,
                            &grant.wrapped_key,
                            &aad,
                        )
                        .ok();
                        if let (Some(signing), Some(signer), Some(grant_id), true) = (
                            unlocked.signing.as_ref(),
                            grant.signer_id.as_deref(),
                            grant.id.as_deref(),
                            key.is_some(),
                        ) && !own_ids.contains(signer)
                        {
                            countersign.push(GrantSignature {
                                id: grant_id.to_string(),
                                signature: crypto::sign(
                                    signing,
                                    &trust::grant_message(grant, account_id, public),
                                ),
                            });
                        }
                        key.map(|k| (k, false))
                    }
                }
                // From before account keys: wrapped to this device,
                // unsigned. The server can wrap a key of its own to this
                // device's public key, so these only open and are never
                // taken once an account key is open.
                (None, None, Some(_)) => {
                    let aad = messages::collection_grant_aad(
                        device_public_key,
                        &grant.extension_id,
                        &grant.collection,
                        grant.key_version,
                    );
                    crypto::unwrap(
                        device,
                        &grant.ephemeral_public_key,
                        &grant.wrapped_key,
                        &aad,
                    )
                    .ok()
                    .map(|k| (k, true))
                }
                _ => None,
            };
            match result {
                Some((bytes, legacy)) if bytes.len() == KEY_BYTES => {
                    opened.push((id, bytes, legacy))
                }
                _ => status.skipped += 1,
            }
        }

        for (id, bytes, legacy) in opened {
            let mut key = Zeroizing::new([0u8; KEY_BYTES]);
            key.copy_from_slice(&bytes);
            if legacy {
                self.legacy.insert(id.clone());
            }
            self.collection.insert(id, key);
        }
        countersign
    }

    /// A new account key for `POST /identity_key`: the first one, or a new
    /// one after a reset. Kept aside until [`Inner::commit`].
    fn create(&mut self, device: &SecretKey, replace: bool) -> Result<CreateIdentityKey, KeyError> {
        let index = self.index()?;
        if index.current().is_some() && !replace {
            return Err(failed("an account key already exists"));
        }
        let session_id = self
            .session_id
            .clone()
            .ok_or_else(|| failed("this session is not a registered device"))?;
        let newest = index.keys.iter().map(|k| k.version).max().unwrap_or(0);
        let version = newest
            .checked_add(1)
            .ok_or_else(|| failed("the account key version is out of range"))?;
        let identity_id = index.identity_id.clone();
        let encryption = SecretKey::random(&mut OsRng);
        let signing = SecretKey::random(&mut OsRng);
        let code = crypto::recovery_code();
        let (recovery, check) = crypto::recovery_keys(&code)?;
        let recovery_public_key = crypto::public_key_of(&recovery);
        let mut key = new_key(
            &identity_id,
            version,
            &encryption,
            &signing,
            recovery_public_key.clone(),
        );
        key.recovery_check = Some(crypto::hmac(check.as_ref(), &messages::identity_key(&key)));
        let device_public_key = crypto::public_key_of(device);
        let grant = identity_grant(
            &key,
            &encryption,
            Some(&signing),
            &signing,
            &device_public_key,
            Some(&session_id),
        )?;
        let recovery_grant = identity_grant(
            &key,
            &encryption,
            Some(&signing),
            &signing,
            &recovery_public_key,
            None,
        )?;
        let body = CreateIdentityKey {
            key: NewIdentityKey::from(&key),
            // The server takes the grant for the signed-in session.
            grant: IdentityGrant {
                session_id: None,
                ..grant
            },
            recovery_grant,
            collection_keys: None,
        };
        self.pending = Some(Pending {
            key,
            encryption,
            signing,
            recovery_code: Some(code),
        });
        Ok(body)
    }

    /// Checks that the key the server stored is the pending one.
    fn check_pending(&self, stored: &IdentityKey) -> Result<(), KeyError> {
        let pending = self
            .pending
            .as_ref()
            .ok_or_else(|| failed("no new account key is waiting"))?;
        let same = pending.key.identity_id == stored.identity_id
            && pending.key.version == stored.version
            && pending.key.encryption_public_key == stored.encryption_public_key
            && pending.key.signing_public_key == stored.signing_public_key
            && pending.key.recovery_public_key == stored.recovery_public_key;
        if same {
            Ok(())
        } else {
            Err(KeyError::Untrusted(
                "the server stored a different account key than this device made",
            ))
        }
    }

    /// Trusts the stored key once its pin is written, and answers a new
    /// key's recovery code.
    fn commit(&mut self, stored: IdentityKey) -> Result<Option<Zeroizing<String>>, KeyError> {
        let pending = self
            .pending
            .take()
            .ok_or_else(|| failed("no new account key is waiting"))?;
        self.trusted.retain(|k| k.identity_id != stored.identity_id);
        self.trusted.push(stored.clone());
        self.unlocked = Some(Unlocked {
            key: stored,
            encryption: pending.encryption,
            signing: Some(pending.signing),
        });
        Ok(pending.recovery_code)
    }

    /// The whole account key and device `device_id`, for
    /// [`Store::approve_device`](crate::store::Store::approve_device).
    fn approving(&self, device_id: &str) -> Result<(WholeKey, Device), KeyError> {
        let (unlocked, signing) = self.signer()?;
        let whole = WholeKey {
            key: unlocked.key.clone(),
            encryption: unlocked.encryption.clone(),
            signing: signing.clone(),
        };
        Ok((whole, self.device_entry(device_id)?.clone()))
    }

    fn device_entry(&self, device_id: &str) -> Result<&Device, KeyError> {
        self.index()?
            .devices
            .iter()
            .find(|d| d.id == device_id)
            .ok_or_else(|| failed("unknown device"))
    }

    /// A new version of the account key for `PUT /identity_key/rotate`,
    /// granted to every approved device except `revoke`. Kept aside until
    /// [`Inner::commit`].
    fn rotate(
        &mut self,
        device: &SecretKey,
        revoke: &[String],
    ) -> Result<RotateIdentityKey, KeyError> {
        let device_public_key = crypto::public_key_of(device);
        let (unlocked, old_signing) = self.signer()?;
        let old = &unlocked.key;
        let index = self.index()?;
        let encryption = SecretKey::random(&mut OsRng);
        let signing = SecretKey::random(&mut OsRng);
        let version = old
            .version
            .checked_add(1)
            .ok_or_else(|| failed("the account key version is out of range"))?;
        let mut key = new_key(
            &old.identity_id,
            version,
            &encryption,
            &signing,
            old.recovery_public_key.clone(),
        );
        key.rotation_signature = Some(crypto::sign(old_signing, &messages::rotation(&key)));

        let mut grants = vec![];
        for d in index
            .devices
            .iter()
            .filter(|d| d.approved && !revoke.contains(&d.id))
        {
            // Only a device the old key certified gets the new one.
            let message = messages::device(
                &old.identity_id,
                old.version,
                &d.id,
                &d.public_key,
                d.signing,
            );
            if !d
                .certificate
                .as_deref()
                .is_some_and(|c| crypto::verify(&old.signing_public_key, c, &message))
            {
                continue;
            }
            let full = d.signing || d.public_key == device_public_key;
            grants.push(identity_grant(
                &key,
                &encryption,
                full.then_some(&signing),
                &signing,
                &d.public_key,
                Some(&d.id),
            )?);
        }
        let recovery_grant = identity_grant(
            &key,
            &encryption,
            Some(&signing),
            &signing,
            &key.recovery_public_key,
            None,
        )?;

        let trusted: Vec<&IdentityKey> = self.trusted.iter().collect();
        let mut collection_keys = vec![];
        for grant in &index.collection_keys {
            let Some(account_id) = grant.account_id.as_deref() else {
                continue;
            };
            if !trust::grant_signed(grant, account_id, &old.encryption_public_key, &trusted) {
                continue;
            }
            let aad = messages::collection_grant_aad(
                &old.encryption_public_key,
                &grant.extension_id,
                &grant.collection,
                grant.key_version,
            );
            let Ok(secret) = crypto::unwrap(
                &unlocked.encryption,
                &grant.ephemeral_public_key,
                &grant.wrapped_key,
                &aad,
            ) else {
                continue;
            };
            collection_keys.push(signed_grant(
                &secret,
                &key,
                &signing,
                account_id,
                &grant.extension_id,
                &grant.collection,
                grant.key_version,
            )?);
        }
        let signatures = self
            .trusted
            .iter()
            .filter(|k| k.identity_id != old.identity_id && k.retired_at.is_none())
            .map(|k| NewSignature {
                subject_id: k.id.clone(),
                signature: crypto::sign(&signing, &messages::verification(k)),
            })
            .collect();
        let body = RotateIdentityKey {
            key: NewIdentityKey::from(&key),
            grants,
            recovery_grant,
            collection_keys: Some(collection_keys),
            signatures: Some(signatures),
            revoke_session_ids: Some(revoke.to_vec()),
        };
        self.pending = Some(Pending {
            key,
            encryption,
            signing,
            recovery_code: None,
        });
        Ok(body)
    }

    /// Opens the account key with the recovery code: checks the code
    /// against the key's root, then answers a grant for this device and the
    /// opened key, to hold once its pin is written.
    fn recover(
        &self,
        device: &SecretKey,
        code: &str,
    ) -> Result<(IdentityGrant, Unlocked), KeyError> {
        let device_public_key = crypto::public_key_of(device);
        let (recovery, check) = crypto::recovery_keys(code)?;
        let recovery_public_key = crypto::public_key_of(&recovery);
        let index = self.index()?;
        let current = index
            .current()
            .cloned()
            .ok_or_else(|| failed("there is no account key to recover"))?;
        let session_id = self
            .session_id
            .clone()
            .ok_or_else(|| failed("this session is not a registered device"))?;
        // The newest root at or before the current key, and the chain from
        // it.
        let root = index
            .keys
            .iter()
            .filter(|k| k.version <= current.version && k.recovery_check.is_some())
            .max_by_key(|k| k.version)
            .ok_or(KeyError::Untrusted("the account key has no root"))?;
        let reaches = trust::chain(&index.keys, root)
            .last()
            .is_some_and(|k| k.id == current.id);
        let matches = root.recovery_public_key == recovery_public_key
            && current.recovery_public_key == recovery_public_key
            && crypto::hmac_matches(
                check.as_ref(),
                &messages::identity_key(root),
                root.recovery_check.as_deref().unwrap_or_default(),
            );
        if !matches {
            return Err(failed("that recovery code does not match this account key"));
        }
        if !reaches {
            return Err(KeyError::Untrusted(
                "the current account key does not follow from the one the recovery code made",
            ));
        }
        let grant = index
            .recovery_grant
            .as_ref()
            .ok_or_else(|| failed("the server has no recovery copy of the account key"))?;
        let (encryption, signing) = open_identity_grant(grant, &recovery, &current)?;
        let signing = signing.ok_or(KeyError::Untrusted(
            "the recovery copy lacks the signing key",
        ))?;
        let own = identity_grant(
            &current,
            &encryption,
            Some(&signing),
            &signing,
            &device_public_key,
            Some(&session_id),
        )?;
        Ok((
            own,
            Unlocked {
                key: current,
                encryption,
                signing: Some(signing),
            },
        ))
    }

    /// A signature that makes member `identity_id`'s current key trusted.
    fn verify_member(&self, identity_id: &str) -> Result<NewSignature, KeyError> {
        let (_, signing) = self.signer()?;
        let theirs = self.member_key(identity_id)?;
        Ok(NewSignature {
            subject_id: theirs.id.clone(),
            signature: crypto::sign(signing, &messages::verification(theirs)),
        })
    }

    /// Every key this device holds in the workspace, wrapped to verified
    /// member key `identity_key_id`.
    fn share(
        &self,
        account_id: &str,
        identity_key_id: &str,
    ) -> Result<Vec<CollectionGrant>, KeyError> {
        let (_, signing) = self.signer()?;
        let holder = self
            .trusted
            .iter()
            .find(|k| k.id == identity_key_id && k.retired_at.is_none())
            .ok_or(KeyError::Untrusted(
                "verify this member before sharing keys with them",
            ))?;
        let prefix = format!("{account_id}|");
        let mut grants = vec![];
        for (id, secret) in self
            .collection
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
        {
            let [_, extension_id, collection, version] = id.splitn(4, '|').collect::<Vec<_>>()[..]
            else {
                continue;
            };
            let Ok(version) = version.parse() else {
                continue;
            };
            let mut grant = signed_grant(
                secret.as_ref(),
                holder,
                signing,
                account_id,
                extension_id,
                collection,
                version,
            )?;
            grant.account_id = None;
            grants.push(grant);
        }
        Ok(grants)
    }

    /// Moves a collection to a new key (or turns its encryption on): every
    /// record re-encrypted, the new key wrapped to this person, the members
    /// `people` (identity key ids, each verified) and the key `tokens`.
    #[allow(clippy::too_many_arguments)]
    fn rekey(
        &self,
        account_id: &str,
        extension_id: &str,
        collection: &str,
        current_version: Option<u32>,
        records: &[Row],
        people: &[String],
        tokens: &[TokenHolder],
    ) -> Result<Rekeyed, KeyError> {
        let (unlocked, signing) = self.signer()?;
        let mut holders = vec![&unlocked.key];
        for id in people {
            if *id == unlocked.key.id {
                continue;
            }
            let key = self
                .trusted
                .iter()
                .find(|k| k.id == *id && k.retired_at.is_none())
                .ok_or(KeyError::Untrusted(
                    "verify every member before encrypting for them",
                ))?;
            holders.push(key);
        }
        let version = current_version
            .unwrap_or(0)
            .checked_add(1)
            .ok_or_else(|| failed("the key version is out of range"))?;
        if self
            .collection
            .contains_key(&slot(account_id, extension_id, collection, version))
        {
            return Err(KeyError::Failed(format!(
                "{extension_id}'s {collection} already has a newer key; reload and try again"
            )));
        }
        let key = crypto::random::<KEY_BYTES>();
        let mut out = Vec::with_capacity(records.len());
        for row in records {
            let plain = match (&row.ciphertext, row.key_version) {
                (Some(ciphertext), Some(v)) => {
                    let old = self.held(account_id, extension_id, collection, v)?;
                    let aad =
                        messages::record_aad(account_id, extension_id, collection, &row.id, v);
                    let opened = crypto::decrypt(old.as_ref(), ciphertext, &aad)?;
                    match &row.data {
                        Some(Value::Object(plain)) => with_plain_fields(&opened, plain)?,
                        _ => opened,
                    }
                }
                _ => {
                    let empty = Value::Object(Map::new());
                    let json = serde_json::to_vec(row.data.as_ref().unwrap_or(&empty))
                        .map_err(|_| KeyError::Crypto(Error::Malformed))?;
                    Zeroizing::new(json)
                }
            };
            let aad = messages::record_aad(account_id, extension_id, collection, &row.id, version);
            out.push(Reencrypted {
                id: row.id.clone(),
                updated_at: row.updated_at.clone(),
                ciphertext: crypto::encrypt(key.as_ref(), &plain, &aad)?,
            });
        }
        let mut grants = vec![];
        for holder in holders {
            let mut grant = signed_grant(
                key.as_ref(),
                holder,
                signing,
                account_id,
                extension_id,
                collection,
                version,
            )?;
            grant.account_id = None;
            grants.push(grant);
        }
        let mut uncertified = 0;
        for token in tokens {
            let certified = trust::token_certified(
                &token.public_key,
                token.certificate.as_deref(),
                token.signer_id.as_deref(),
                account_id,
                &self.trusted,
            );
            if !certified {
                uncertified += 1;
                continue;
            }
            let token_public_key = token.id.is_none().then(|| token.public_key.clone());
            grants.push(wrapped_to_token(
                key.as_ref(),
                &token.public_key,
                extension_id,
                collection,
                version,
                token.id.clone(),
                token_public_key,
            )?);
        }
        // Not held until the server takes the change and the next load
        // opens its grant.
        Ok(Rekeyed {
            key_version: version,
            records: out,
            grants,
            uncertified,
        })
    }
}
