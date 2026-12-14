// The desktop app's keys for end-to-end encrypted collections. The webview
// fetches from the server and posts what these commands answer; the
// private keys (the account key's halves and every collection key) stay in
// this process, and every server value is checked against keys this device
// trusts before use (trust.rs). Approving a device, verifying a member,
// replacing the account key and making a token that carries keys each ask
// in a native dialog, which the webview cannot draw or answer.
#[cfg(target_os = "android")]
pub(crate) mod android_keystore;
#[cfg(target_os = "android")]
mod android_recovery;
mod crypto;
#[cfg(any(target_os = "android", test))]
mod key_file;
mod messages;
pub(crate) mod store;
mod trust;
mod types;
mod workflow_key;

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};

use p256::elliptic_curve::Generate;
use p256::SecretKey;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use zeroize::Zeroizing;

pub use store::Error;
use store::Result;
use trust::Pin;
use types::{CollectionGrant, CollectionIndex, Device, IdentityGrant, IdentityIndex, IdentityKey};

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
    index: Option<IdentityIndex>,
    session_id: Option<String>,
    unlocked: Option<Unlocked>,
    // Keys this device trusts: its own chain, then verified members'.
    trusted: Vec<IdentityKey>,
    // A key the server says approved this device, waiting for the person to
    // compare codes.
    awaiting: Option<IdentityKey>,
    pending: Option<Pending>,
    collection: HashMap<String, Zeroizing<[u8; crypto::KEY_BYTES]>>,
    // Keys opened from unsigned grants wrapped to this device itself, from
    // before account keys. The server may have chosen them, so nothing new is
    // sealed with them.
    legacy: HashSet<String>,
}

#[derive(Default)]
pub struct Keys(Mutex<Inner>);

pub fn init(app: &AppHandle) {
    app.manage(Keys::default());
    app.manage(RecoveryEntry::default());
}

const RECOVERY_WINDOW: &str = "recovery";

// Where the recovery window hands the code it was given to `keys_recover`.
#[derive(Default)]
pub struct RecoveryEntry(Mutex<Option<std::sync::mpsc::SyncSender<Zeroizing<String>>>>);

// A phone has one window, so the code is typed into a native dialog instead,
// which the webview cannot read either.
#[cfg(target_os = "android")]
fn ask_recovery_code(_app: &AppHandle) -> Result<Zeroizing<String>> {
    match android_recovery::ask() {
        Ok(Some(code)) => Ok(code),
        Ok(None) => Err(Error { kind: "declined", message: "No recovery code was entered.".into() }),
        Err(e) => Err(Error::other(e)),
    }
}

#[cfg(all(mobile, not(target_os = "android")))]
fn ask_recovery_code(_app: &AppHandle) -> Result<Zeroizing<String>> {
    Err(Error { kind: "declined", message: "Recover the account key with its recovery code in the desktop app, then approve this device from there.".into() })
}

// The code is typed into a window of its own whose capability allows only
// `keys_recovery_code`, so the main webview never holds it.
#[cfg(desktop)]
fn ask_recovery_code(app: &AppHandle) -> Result<Zeroizing<String>> {
    if let Some(window) = app.get_webview_window(RECOVERY_WINDOW) {
        let _ = window.set_focus();
        return Err(Error::other("the recovery code window is already open"));
    }
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    *app.state::<RecoveryEntry>().0.lock().map_err(Error::other)? = Some(sender);
    // Incognito, with its own data folder, so the window runs in a web
    // process of its own that ends when it closes, and keeps nothing typed.
    let data = app.path().app_cache_dir().map_err(Error::other)?.join("recovery-webview");
    let window = tauri::WebviewWindowBuilder::new(app, RECOVERY_WINDOW, tauri::WebviewUrl::App("recovery.html".into()))
        .incognito(true)
        .data_directory(data)
        .title("Recovery code")
        .inner_size(440.0, 200.0)
        .resizable(false)
        .focused(true)
        .build()
        .map_err(Error::other)?;
    let handle = app.clone();
    // Closing the window drops the sender, which ends the wait below.
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            if let Ok(mut entry) = handle.state::<RecoveryEntry>().0.lock() {
                entry.take();
            }
        }
    });
    let code = receiver.recv().map_err(|_| Error { kind: "declined", message: "No recovery code was entered.".into() });
    let _ = window.destroy();
    code
}

// Called only by the recovery window (capabilities/recovery.json).
#[tauri::command]
pub fn keys_recovery_code(window: tauri::WebviewWindow, entry: State<RecoveryEntry>, code: String) -> Result<()> {
    let code = Zeroizing::new(code);
    if window.label() != RECOVERY_WINDOW {
        return Err(Error::other("only the recovery code window can send the code"));
    }
    let sender = entry.0.lock().map_err(Error::other)?.take().ok_or_else(|| Error::other("no recovery is waiting for a code"))?;
    sender.send(code).map_err(|_| Error::other("the recovery was cancelled"))
}

fn lock(state: &Keys) -> Result<MutexGuard<'_, Inner>> {
    state.0.lock().map_err(|_| Error::other("the key store is unusable after an earlier failure"))
}

fn slot(account_id: &str, extension_id: &str, collection: &str, version: u32) -> String {
    format!("{account_id}|{extension_id}|{collection}|{version}")
}

fn device(app: &AppHandle) -> Result<SecretKey> {
    crate::device_key::secret(app)?.ok_or_else(|| Error::other("this device has no key yet"))
}

fn pin_name(identity_id: &str) -> String {
    format!("identity_pin_{identity_id}")
}

fn read_pin(app: &AppHandle, identity_id: &str) -> Result<Option<Pin>> {
    let Some(bytes) = store::read(app, &pin_name(identity_id))? else { return Ok(None) };
    Ok(serde_json::from_slice(&bytes).ok())
}

fn write_pin(app: &AppHandle, key: &IdentityKey) -> Result<()> {
    let json = serde_json::to_vec(&Pin::of(key)).map_err(Error::other)?;
    store::write(app, &pin_name(&key.identity_id), &json)
}

fn ask(app: &AppHandle, title: &str, text: String, ok: &str) -> Result<()> {
    let yes = app
        .dialog()
        .message(text)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(ok.to_string(), "Cancel".to_string()))
        .blocking_show();
    if yes { Ok(()) } else { Err(Error { kind: "declined", message: "cancelled".into() }) }
}

fn tell(app: &AppHandle, title: &str, text: String) {
    app.dialog().message(text).title(title).kind(MessageDialogKind::Info).buttons(MessageDialogButtons::Ok).blocking_show();
}

fn grant_part_aad(recipient: &str, key: &IdentityKey, part: &str) -> String {
    messages::identity_grant_aad(recipient, &key.identity_id, key.version, part)
}

// The key's halves wrapped to `recipient`, with a certificate when it is a
// device (session_id) rather than the recovery key.
fn identity_grant(key: &IdentityKey, encryption: &SecretKey, signing: Option<&SecretKey>, signer: &SecretKey, recipient: &str, session_id: Option<&str>) -> Result<IdentityGrant> {
    let enc = crypto::pkcs8(encryption);
    let enc_aad = grant_part_aad(recipient, key, "encryption");
    let sign_aad = grant_part_aad(recipient, key, "signing");
    let sign_der = signing.map(crypto::pkcs8);
    let mut parts: Vec<(&[u8], &str)> = vec![(enc.as_slice(), enc_aad.as_str())];
    if let Some(der) = sign_der.as_ref() {
        parts.push((der.as_slice(), sign_aad.as_str()));
    }
    let (ephemeral_public_key, mut wrapped) = crypto::wrap_parts(&parts, recipient)?;
    let certificate = session_id.map(|id| crypto::sign(signer, &messages::device(&key.identity_id, key.version, id, recipient, signing.is_some())));
    Ok(IdentityGrant {
        session_id: session_id.map(str::to_string),
        ephemeral_public_key,
        wrapped_signing_key: if signing.is_some() { Some(wrapped.remove(1)) } else { None },
        wrapped_key: wrapped.remove(0),
        certificate,
    })
}

fn open_identity_grant(grant: &IdentityGrant, holder: &SecretKey, key: &IdentityKey) -> Result<(SecretKey, Option<SecretKey>)> {
    let recipient = crypto::public_key_of(holder);
    let enc = crypto::unwrap(holder, &grant.ephemeral_public_key, &grant.wrapped_key, &grant_part_aad(&recipient, key, "encryption"))?;
    let encryption = crypto::from_pkcs8(&enc)?;
    if crypto::public_key_of(&encryption) != key.encryption_public_key {
        return Err(Error::untrusted("the account key sent to this device does not match its public key"));
    }
    let signing = match grant.wrapped_signing_key.as_deref() {
        Some(wrapped) => {
            let der = crypto::unwrap(holder, &grant.ephemeral_public_key, wrapped, &grant_part_aad(&recipient, key, "signing"))?;
            let signing = crypto::from_pkcs8(&der)?;
            if crypto::public_key_of(&signing) != key.signing_public_key {
                return Err(Error::untrusted("the account key sent to this device does not match its public key"));
            }
            Some(signing)
        }
        None => None,
    };
    Ok((encryption, signing))
}

// A collection key wrapped to an identity key, signed by `signer`.
fn signed_grant(secret: &[u8], holder: &IdentityKey, signer: &SecretKey, account_id: &str, extension_id: &str, collection: &str, version: u32) -> Result<CollectionGrant> {
    let aad = messages::collection_grant_aad(&holder.encryption_public_key, extension_id, collection, version);
    let (ephemeral_public_key, wrapped_key) = crypto::wrap(secret, &holder.encryption_public_key, &aad)?;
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
    grant.signature = Some(crypto::sign(signer, &trust::grant_message(&grant, account_id, &holder.encryption_public_key)));
    Ok(grant)
}

fn new_key(identity_id: &str, version: u32, encryption: &SecretKey, signing: &SecretKey, recovery_public_key: String) -> IdentityKey {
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

// The version after `old`, signed by `old_signing`. With `code` it sets the
// recovery key that code makes, and a recovery check only the code's holder
// can make; without, it keeps the old recovery key.
fn rotated_key(old: &IdentityKey, old_signing: &SecretKey, encryption: &SecretKey, signing: &SecretKey, code: Option<&str>) -> Result<IdentityKey> {
    let recovery = code.map(crypto::recovery_keys).transpose()?;
    let recovery_public_key = recovery.as_ref().map_or_else(|| old.recovery_public_key.clone(), |(secret, _)| crypto::public_key_of(secret));
    let version = old.version.checked_add(1).ok_or_else(|| Error::other("the account key version is out of range"))?;
    let mut key = new_key(&old.identity_id, version, encryption, signing, recovery_public_key);
    if let Some((_, check)) = recovery {
        key.recovery_check = Some(crypto::hmac(check.as_ref(), &messages::identity_key(&key)));
    }
    key.rotation_signature = Some(crypto::sign(old_signing, &messages::rotation(&key)));
    Ok(key)
}

// The newest version up to `current` with a recovery check (the first key,
// a reset, or a rotation that set a new code) must hold this code's
// recovery key and check, and `current` must still hold that recovery key,
// so a code that a later rotation replaced no longer opens the key.
// Rotation signatures must lead from the newest root through that version
// to `current`.
fn check_recovery(keys: &[IdentityKey], current: &IdentityKey, recovery_public_key: &str, check: &[u8]) -> Result<()> {
    let checked: Vec<&IdentityKey> = keys.iter().filter(|k| k.version <= current.version && k.recovery_check.is_some()).collect();
    let root = checked
        .iter()
        .filter(|k| k.rotation_signature.is_none())
        .max_by_key(|k| k.version)
        .ok_or_else(|| Error::untrusted("the account key has no root"))?;
    let setter = checked.iter().max_by_key(|k| k.version).expect("the root has a recovery check");
    let matches = setter.recovery_public_key == recovery_public_key
        && current.recovery_public_key == recovery_public_key
        && crypto::hmac_matches(check, &messages::identity_key(setter), setter.recovery_check.as_deref().unwrap_or_default());
    if !matches {
        return Err(Error::other("that recovery code does not match this account key"));
    }
    let chain = trust::chain(keys, root);
    if !(chain.last().is_some_and(|k| k.id == current.id) && chain.iter().any(|k| k.id == setter.id)) {
        return Err(Error::untrusted("the current account key does not follow from the one the recovery code made"));
    }
    Ok(())
}

fn signer_of(inner: &Inner) -> Result<(&Unlocked, &SecretKey)> {
    let unlocked = inner.unlocked.as_ref().ok_or_else(|| Error::other("this device does not hold the account key"))?;
    let signing = unlocked
        .signing
        .as_ref()
        .ok_or_else(|| Error::other("only a desktop device that holds the whole account key can do this"))?;
    Ok((unlocked, signing))
}

fn index(inner: &Inner) -> Result<&IdentityIndex> {
    inner.index.as_ref().ok_or_else(|| Error::other("load the account key first"))
}

#[derive(Serialize)]
pub struct HeldKey {
    account_id: String,
    extension_id: String,
    collection: String,
    key_version: u32,
}

#[derive(Serialize)]
pub struct Countersignature {
    id: String,
    signature: String,
}

#[derive(Serialize)]
pub struct MemberStatus {
    identity_id: String,
    identity_key_id: Option<String>,
    verified: bool,
}

// `state`: "no_device_key", "none" (no account key yet), "unapproved"
// (show `pairing_code` and approve this device from another), "confirm"
// (another device approved this one; compare codes with keys_trust_approval),
// "reset" (the account key was replaced by one this device cannot follow;
// approve it again) or "approved". `countersign` is for the webview to post
// to /collection_keys/countersign.
#[derive(Serialize)]
pub struct Status {
    state: &'static str,
    full: bool,
    device_public_key: Option<String>,
    pairing_code: Option<String>,
    held: Vec<HeldKey>,
    skipped: usize,
    members: Vec<MemberStatus>,
    countersign: Vec<Countersignature>,
    // This system has no keychain, so keys sit in a file a disk copy reads.
    no_keychain: bool,
}

impl Status {
    fn new(state: &'static str) -> Self {
        Status {
            state,
            no_keychain: store::keychain_unavailable(),
            full: false,
            device_public_key: None,
            pairing_code: None,
            held: vec![],
            skipped: 0,
            members: vec![],
            countersign: vec![],
        }
    }
}

// Checks what the server sent for the signed-in person (GET /identity_key)
// and the open workspace (GET /collection_keys) and opens what it can.
#[tauri::command(async)]
pub fn keys_load(app: AppHandle, state: State<Keys>, account_id: Option<String>, identity: IdentityIndex, collections: Option<CollectionIndex>) -> Result<Status> {
    let Some(device_secret) = crate::device_key::secret(&app)? else { return Ok(Status::new("no_device_key")) };
    let device_public_key = crypto::public_key_of(&device_secret);
    let pin = read_pin(&app, &identity.identity_id)?;
    let mut inner = lock(&state)?;
    if inner.index.as_ref().is_some_and(|i| i.identity_id != identity.identity_id) {
        *inner = Inner::default();
    }
    inner.session_id = identity.devices.iter().find(|d| d.current).map(|d| d.id.clone());
    inner.unlocked = None;
    inner.awaiting = None;
    inner.trusted.clear();

    let own: Vec<IdentityKey> = pin.as_ref().map(|p| trust::own(&identity, p).into_iter().cloned().collect()).unwrap_or_default();
    let mut status = match identity.current().cloned() {
        None => Status::new("none"),
        Some(current) => {
            let code = trust::pairing_code(&current.signing_public_key, &device_public_key);
            let certified = identity.grant.as_ref().is_some_and(|g| {
                let session = inner.session_id.as_deref().unwrap_or_default();
                let message = messages::device(&current.identity_id, current.version, session, &device_public_key, g.wrapped_signing_key.is_some());
                g.certificate.as_deref().is_some_and(|c| crypto::verify(&current.signing_public_key, c, &message))
            });
            let follows = own.last().is_some_and(|k| k.id == current.id);
            let mut status = if !certified {
                Status::new("unapproved")
            } else if follows {
                Status::new("approved")
            } else {
                inner.awaiting = Some(current.clone());
                Status::new(if pin.is_some() { "reset" } else { "confirm" })
            };
            if status.state == "approved" {
                let (encryption, signing) = open_identity_grant(identity.grant.as_ref().expect("certified"), &device_secret, &current)?;
                status.full = signing.is_some();
                if pin.as_ref().is_some_and(|p| p.version != current.version) {
                    write_pin(&app, &current)?;
                }
                inner.unlocked = Some(Unlocked { key: current, encryption, signing });
            } else {
                status.pairing_code = Some(code);
            }
            status
        }
    };
    status.device_public_key = Some(device_public_key.clone());

    let own_refs: Vec<&IdentityKey> = own.iter().collect();
    let member_keys: Vec<IdentityKey> = if inner.unlocked.is_some() { trust::members(&identity, &own_refs).into_iter().cloned().collect() } else { vec![] };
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
    inner.trusted = own.into_iter().chain(member_keys).collect();
    inner.index = Some(identity);

    if let (Some(account_id), Some(collections)) = (account_id, collections) {
        open_collection_keys(&mut inner, &mut status, &account_id, &collections, &device_secret, &device_public_key)?;
    }
    Ok(status)
}

fn open_collection_keys(inner: &mut Inner, status: &mut Status, account_id: &str, collections: &CollectionIndex, device_secret: &SecretKey, device_public_key: &str) -> Result<()> {
    let prefix = format!("{account_id}|");
    inner.collection.retain(|k, _| !k.starts_with(&prefix));
    inner.legacy.retain(|k| !k.starts_with(&prefix));
    let trusted: Vec<&IdentityKey> = inner.trusted.iter().collect();
    let own_ids: HashSet<&str> = inner.index.as_ref().map(|i| i.keys.iter().map(|k| k.id.as_str()).collect()).unwrap_or_default();
    let mut opened: Vec<(String, Zeroizing<[u8; crypto::KEY_BYTES]>, bool)> = vec![];

    for grant in &collections.keys {
        let id = slot(account_id, &grant.extension_id, &grant.collection, grant.key_version);
        let result = match (&inner.unlocked, grant.identity_key_id.as_deref(), grant.session_id.as_deref()) {
            (Some(unlocked), Some(holder), _) if holder == unlocked.key.id => {
                let public = &unlocked.key.encryption_public_key;
                if !trust::grant_signed(grant, account_id, public, &trusted) {
                    None
                } else {
                    let aad = messages::collection_grant_aad(public, &grant.extension_id, &grant.collection, grant.key_version);
                    let key = crypto::unwrap(&unlocked.encryption, &grant.ephemeral_public_key, &grant.wrapped_key, &aad).ok();
                    if let (Some(signing), Some(signer), Some(grant_id)) = (unlocked.signing.as_ref(), grant.signer_id.as_deref(), grant.id.as_deref()) {
                        if key.is_some() && !own_ids.contains(signer) {
                            let signature = crypto::sign(signing, &trust::grant_message(grant, account_id, public));
                            status.countersign.push(Countersignature { id: grant_id.to_string(), signature });
                        }
                    }
                    key.map(|k| (k, false))
                }
            }
            // From before account keys: wrapped to this device, unsigned. The
            // server can wrap a key of its own to this device's public key,
            // so these are read only and never taken once an account key is
            // open.
            (None, None, Some(_)) => {
                let aad = messages::collection_grant_aad(device_public_key, &grant.extension_id, &grant.collection, grant.key_version);
                crypto::unwrap(device_secret, &grant.ephemeral_public_key, &grant.wrapped_key, &aad).ok().map(|k| (k, true))
            }
            _ => None,
        };
        match result {
            Some((bytes, legacy)) if bytes.len() == crypto::KEY_BYTES => {
                let mut key = Zeroizing::new([0u8; crypto::KEY_BYTES]);
                key.copy_from_slice(&bytes);
                opened.push((id, key, legacy));
            }
            _ => status.skipped += 1,
        }
    }

    for (id, key, legacy) in opened {
        if legacy {
            inner.legacy.insert(id.clone());
        }
        inner.collection.insert(id, key);
    }

    status.held = inner
        .collection
        .keys()
        .filter(|k| k.starts_with(&prefix))
        .filter_map(|k| {
            let [account_id, extension_id, collection, version] = k.splitn(4, '|').collect::<Vec<_>>()[..] else { return None };
            Some(HeldKey { account_id: account_id.into(), extension_id: extension_id.into(), collection: collection.into(), key_version: version.parse().ok()? })
        })
        .collect();
    Ok(())
}

// The person compares the code the approving device showed with this one;
// on a match this device trusts the key from now on.
#[tauri::command(async)]
pub fn keys_trust_approval(app: AppHandle, state: State<Keys>) -> Result<()> {
    let device_public_key = crypto::public_key_of(&device(&app)?);
    let key = lock(&state)?.awaiting.clone().ok_or_else(|| Error::other("no approval is waiting"))?;
    let code = trust::pairing_code(&key.signing_public_key, &device_public_key);
    ask(
        &app,
        "Trust this account key?",
        format!("Another device approved this one. Did it show this code?\n\n{code}\n\nIf the codes differ, cancel: someone else may have approved this device."),
        "The codes match",
    )?;
    write_pin(&app, &key)
}

#[derive(Serialize)]
pub struct CreateBody {
    key: IdentityKey,
    grant: IdentityGrant,
    recovery_grant: IdentityGrant,
}

// A new account key for POST /identity_key: the first one, or a new one
// after a reset. Kept aside until keys_commit.
#[tauri::command(async)]
pub fn keys_create(app: AppHandle, state: State<Keys>, replace: bool) -> Result<CreateBody> {
    let device_secret = device(&app)?;
    let device_public_key = crypto::public_key_of(&device_secret);
    let (identity_id, version, had_keys, session_id) = {
        let inner = lock(&state)?;
        let index = index(&inner)?;
        if index.current().is_some() && !replace {
            return Err(Error::other("an account key already exists"));
        }
        let session_id = inner.session_id.clone().ok_or_else(|| Error::other("this session is not a registered device"))?;
        let newest = index.keys.iter().map(|k| k.version).max().unwrap_or(0);
        let version = newest.checked_add(1).ok_or_else(|| Error::other("the account key version is out of range"))?;
        (index.identity_id.clone(), version, !index.keys.is_empty(), session_id)
    };
    // The webview chooses what it passes to keys_load, so the pin is what
    // shows that this device already trusts a key.
    let replacing = replace || had_keys || read_pin(&app, &identity_id)?.is_some();
    if replacing {
        ask(
            &app,
            "Make a new account key?",
            "Your account key was reset. A new key replaces it: every other device must be approved again, and keys only the old one held are lost.".into(),
            "Make a new key",
        )?;
    }
    let encryption = SecretKey::generate();
    let signing = SecretKey::generate();
    let code = crypto::recovery_code();
    let (recovery, check) = crypto::recovery_keys(&code)?;
    let recovery_public_key = crypto::public_key_of(&recovery);
    let mut key = new_key(&identity_id, version, &encryption, &signing, recovery_public_key.clone());
    key.recovery_check = Some(crypto::hmac(check.as_ref(), &messages::identity_key(&key)));
    let grant = identity_grant(&key, &encryption, Some(&signing), &signing, &device_public_key, Some(&session_id))?;
    let recovery_grant = identity_grant(&key, &encryption, Some(&signing), &signing, &recovery_public_key, None)?;
    lock(&state)?.pending = Some(Pending { key: key.clone(), encryption, signing, recovery_code: Some(code) });
    // The server takes the grant for the signed-in session.
    Ok(CreateBody { key, grant: IdentityGrant { session_id: None, ..grant }, recovery_grant })
}

// The key the server stored after keys_create or keys_rotate: this device
// trusts it from now on, and a new key's recovery code is shown once.
#[tauri::command(async)]
pub fn keys_commit(app: AppHandle, state: State<Keys>, key: IdentityKey) -> Result<()> {
    {
        let inner = lock(&state)?;
        let pending = inner.pending.as_ref().ok_or_else(|| Error::other("no new account key is waiting"))?;
        let same = pending.key.identity_id == key.identity_id
            && pending.key.version == key.version
            && pending.key.encryption_public_key == key.encryption_public_key
            && pending.key.signing_public_key == key.signing_public_key
            && pending.key.recovery_public_key == key.recovery_public_key;
        if !same {
            return Err(Error::untrusted("the server stored a different account key than this device made"));
        }
    }
    // The pending key and its recovery code stay until the pin is written,
    // so a dismissed keychain prompt can be retried.
    write_pin(&app, &key)?;
    let pending = lock(&state)?.pending.take().ok_or_else(|| Error::other("no new account key is waiting"))?;
    if let Some(code) = pending.recovery_code.as_ref() {
        let replaced = if pending.key.rotation_signature.is_some() { " Your old recovery code no longer works." } else { "" };
        tell(
            &app,
            "Your recovery code",
            format!("Write this code down and keep it somewhere safe. It is the only way back into your encrypted data if you lose every device, and it is not shown again.{replaced}\n\n{}", code.as_str()),
        );
    }
    let mut inner = lock(&state)?;
    inner.trusted.retain(|k| k.identity_id != key.identity_id);
    inner.trusted.push(key.clone());
    inner.unlocked = Some(Unlocked { key, encryption: pending.encryption, signing: Some(pending.signing) });
    Ok(())
}

// A grant for POST /identity_key/grants that lets device `device_id` open
// the account key; `full` adds the signing half (desktop only, never a
// runner, which the server refuses it for).
#[tauri::command(async)]
pub fn keys_approve(app: AppHandle, state: State<Keys>, device_id: String, full: bool) -> Result<IdentityGrant> {
    let (device, key, signing, encryption) = {
        let inner = lock(&state)?;
        let (unlocked, signing) = signer_of(&inner)?;
        let device = index(&inner)?.devices.iter().find(|d| d.id == device_id).cloned().ok_or_else(|| Error::other("unknown device"))?;
        (device, unlocked.key.clone(), signing.clone(), unlocked.encryption.clone())
    };
    let runner = device.kind == "runner";
    let half = signing_half(&device, full, &signing)?;
    let code = trust::pairing_code(&key.signing_public_key, &device.public_key);
    let name = device.name.as_deref().unwrap_or("this device");
    let (title, reach) = if runner {
        ("Approve a runner?", "It gets only the decrypting half of the account key: it can read your encrypted data to run your workflows, and can't approve devices or share keys")
    } else if full {
        ("Approve a device?", "It will be able to read, change and share your encrypted data, and approve other devices")
    } else {
        ("Approve a device?", "It will be able to read and change your encrypted data")
    };
    ask(
        &app,
        title,
        format!("Approve “{name}”? {reach}.\n\nCheck that it shows this code:\n\n{code}\n\nIf the codes differ, cancel."),
        "Approve",
    )?;
    identity_grant(&key, &encryption, half, &signing, &device.public_key, Some(&device.id))
}

// The signing half an approval of `device` wraps: only with `full`, which a
// runner never gets.
fn signing_half<'a, T>(device: &Device, full: bool, signing: &'a T) -> Result<Option<&'a T>> {
    if device.kind == "runner" && full {
        return Err(Error::other("A runner gets only the decrypting half of the account key"));
    }
    Ok(full.then_some(signing))
}

#[derive(Serialize)]
pub struct Signature {
    subject_id: String,
    signature: String,
}

#[derive(Serialize)]
pub struct RotateBody {
    key: IdentityKey,
    grants: Vec<IdentityGrant>,
    recovery_grant: IdentityGrant,
    collection_keys: Vec<CollectionGrant>,
    signatures: Vec<Signature>,
    revoke_session_ids: Vec<String>,
}

// A new version of the account key for PUT /identity_key/rotate, granted to
// every approved device except `revoke`. With `new_recovery_code` the new
// version gets a new recovery code, shown once by keys_commit. Kept aside
// until keys_commit.
#[tauri::command(async)]
pub fn keys_rotate(app: AppHandle, state: State<Keys>, revoke: Vec<String>, new_recovery_code: bool) -> Result<RotateBody> {
    let names: Vec<String> = {
        let inner = lock(&state)?;
        let devices = &index(&inner)?.devices;
        revoke.iter().map(|id| devices.iter().find(|d| &d.id == id).and_then(|d| d.name.clone()).unwrap_or_else(|| "a device with no name".into())).collect()
    };
    let removed = if names.is_empty() {
        "No device is removed.".to_string()
    } else {
        format!("These devices are removed and lose access to your encrypted data:\n\n{}", names.join("\n"))
    };
    // The webview chooses `new_recovery_code`, so the native dialog says it.
    let recovery = if new_recovery_code { "\n\nYou also get a new recovery code, and the current one stops working." } else { "" };
    ask(
        &app,
        "Replace the account key?",
        format!("This makes a new account key for your encrypted data. {removed}{recovery}\n\nIf you did not ask for this, cancel."),
        "Replace",
    )?;
    let device_public_key = crypto::public_key_of(&device(&app)?);
    let mut inner = lock(&state)?;
    let (unlocked, old_signing) = signer_of(&inner)?;
    let old = &unlocked.key;
    let index = index(&inner)?;
    let encryption = SecretKey::generate();
    let signing = SecretKey::generate();
    let code = new_recovery_code.then(crypto::recovery_code);
    let key = rotated_key(old, old_signing, &encryption, &signing, code.as_deref().map(String::as_str))?;

    let mut grants = vec![];
    for d in index.devices.iter().filter(|d| d.approved && !revoke.contains(&d.id)) {
        // Only a device the old key certified gets the new one.
        let message = messages::device(&old.identity_id, old.version, &d.id, &d.public_key, d.signing);
        if !d.certificate.as_deref().is_some_and(|c| crypto::verify(&old.signing_public_key, c, &message)) {
            continue;
        }
        let full = d.signing || d.public_key == device_public_key;
        grants.push(identity_grant(&key, &encryption, full.then_some(&signing), &signing, &d.public_key, Some(&d.id))?);
    }
    let recovery_grant = identity_grant(&key, &encryption, Some(&signing), &signing, &key.recovery_public_key, None)?;

    let trusted: Vec<&IdentityKey> = inner.trusted.iter().collect();
    let mut collection_keys = vec![];
    for grant in &index.collection_keys {
        let Some(account_id) = grant.account_id.as_deref() else { continue };
        if !trust::grant_signed(grant, account_id, &old.encryption_public_key, &trusted) {
            continue;
        }
        let aad = messages::collection_grant_aad(&old.encryption_public_key, &grant.extension_id, &grant.collection, grant.key_version);
        let Ok(secret) = crypto::unwrap(&unlocked.encryption, &grant.ephemeral_public_key, &grant.wrapped_key, &aad) else { continue };
        collection_keys.push(signed_grant(&secret, &key, &signing, account_id, &grant.extension_id, &grant.collection, grant.key_version)?);
    }
    let signatures = inner
        .trusted
        .iter()
        .filter(|k| k.identity_id != old.identity_id && k.retired_at.is_none())
        .map(|k| Signature { subject_id: k.id.clone(), signature: crypto::sign(&signing, &messages::verification(k)) })
        .collect();
    inner.pending = Some(Pending { key: key.clone(), encryption, signing, recovery_code: code });
    Ok(RotateBody { key, grants, recovery_grant, collection_keys, signatures, revoke_session_ids: revoke })
}

// After the person compares safety numbers with `identity_id`, a signature
// for POST /identity_key/signatures that makes their current key trusted.
#[tauri::command(async)]
pub fn keys_verify_member(app: AppHandle, state: State<Keys>, identity_id: String) -> Result<Signature> {
    let (mine, theirs, name, signing) = {
        let inner = lock(&state)?;
        let (unlocked, signing) = signer_of(&inner)?;
        let member = index(&inner)?.members.iter().find(|m| m.identity_id == identity_id).ok_or_else(|| Error::other("not a member of this workspace"))?;
        let theirs = member.keys.iter().find(|k| k.retired_at.is_none()).cloned().ok_or_else(|| Error::other("they have not set up an account key yet"))?;
        let name = member.name.clone().or(member.email_address.clone()).unwrap_or_else(|| "this person".into());
        (unlocked.key.clone(), theirs, name, signing.clone())
    };
    if theirs.identity_id != identity_id || !crypto::verify(&theirs.signing_public_key, &theirs.self_signature, &messages::identity_key(&theirs)) {
        return Err(Error::untrusted("their account key is not signed by itself"));
    }
    let number = trust::safety_number(&mine, &theirs);
    ask(
        &app,
        "Verify a member",
        format!("Compare this number with {name}, in person or on a call you trust. Their app shows the same number for you.\n\n{number}\n\nOnly confirm if every digit matches."),
        "The numbers match",
    )?;
    Ok(Signature { subject_id: theirs.id.clone(), signature: crypto::sign(&signing, &messages::verification(&theirs)) })
}

// The safety number with a member, for the webview to show beside them.
#[tauri::command(async)]
pub fn keys_safety_number(state: State<Keys>, identity_id: String) -> Result<String> {
    let inner = lock(&state)?;
    let mine = &inner.unlocked.as_ref().ok_or_else(|| Error::other("this device does not hold the account key"))?.key;
    let member = index(&inner)?.members.iter().find(|m| m.identity_id == identity_id).ok_or_else(|| Error::other("not a member of this workspace"))?;
    let theirs = member.keys.iter().find(|k| k.retired_at.is_none()).ok_or_else(|| Error::other("they have not set up an account key yet"))?;
    Ok(trust::safety_number(mine, theirs))
}

// Opens the account key with the recovery code, asked for in its own
// window: checks the code with check_recovery, then answers a grant for
// this device for POST /identity_key/grants.
#[tauri::command(async)]
pub fn keys_recover(app: AppHandle, state: State<Keys>) -> Result<IdentityGrant> {
    let code = ask_recovery_code(&app)?;
    let device_public_key = crypto::public_key_of(&device(&app)?);
    let (recovery, check) = crypto::recovery_keys(&code)?;
    let recovery_public_key = crypto::public_key_of(&recovery);
    let mut inner = lock(&state)?;
    let index = index(&inner)?;
    let current = index.current().cloned().ok_or_else(|| Error::other("there is no account key to recover"))?;
    let session_id = inner.session_id.clone().ok_or_else(|| Error::other("this session is not a registered device"))?;
    check_recovery(&index.keys, &current, &recovery_public_key, check.as_ref())?;
    let grant = index.recovery_grant.as_ref().ok_or_else(|| Error::other("the server has no recovery copy of the account key"))?;
    let (encryption, signing) = open_identity_grant(grant, &recovery, &current)?;
    let signing = signing.ok_or_else(|| Error::untrusted("the recovery copy lacks the signing key"))?;
    let own = identity_grant(&current, &encryption, Some(&signing), &signing, &device_public_key, Some(&session_id))?;
    write_pin(&app, &current)?;
    inner.unlocked = Some(Unlocked { key: current, encryption, signing: Some(signing) });
    Ok(own)
}

fn held<'a>(inner: &'a Inner, account_id: &str, extension_id: &str, collection: &str, version: u32) -> Result<&'a [u8; crypto::KEY_BYTES]> {
    inner
        .collection
        .get(&slot(account_id, extension_id, collection, version))
        .map(|k| &**k)
        .ok_or_else(|| Error::other(format!("this device has no key for {extension_id}'s {collection}; open it on a device that does and send the keys here")))
}

#[derive(Deserialize)]
pub struct Sealed {
    id: String,
    extension_id: String,
    collection: String,
    key_version: u32,
    ciphertext: String,
}

// Each record's JSON, or null where this device cannot open it.
#[tauri::command(async)]
pub fn keys_open(state: State<Keys>, account_id: String, records: Vec<Sealed>) -> Result<Vec<Option<String>>> {
    let inner = lock(&state)?;
    Ok(open_records(&inner, &account_id, &records))
}

fn open_records(inner: &Inner, account_id: &str, records: &[Sealed]) -> Vec<Option<String>> {
    records
        .iter()
        .map(|r| {
            let key = held(inner, account_id, &r.extension_id, &r.collection, r.key_version).ok()?;
            let aad = messages::record_aad(account_id, &r.extension_id, &r.collection, &r.id, r.key_version);
            let plain = crypto::decrypt(key, &r.ciphertext, &aad).ok()?;
            String::from_utf8(plain.to_vec()).ok()
        })
        .collect()
}

#[tauri::command(async)]
pub fn keys_seal(state: State<Keys>, account_id: String, extension_id: String, collection: String, id: String, key_version: u32, json: String) -> Result<String> {
    let inner = lock(&state)?;
    if inner.legacy.contains(&slot(&account_id, &extension_id, &collection, key_version)) {
        return Err(Error::untrusted(format!("{extension_id}'s {collection} still uses a key from before account keys; set up an account key and move it to a new key first")));
    }
    let key = held(&inner, &account_id, &extension_id, &collection, key_version)?;
    Ok(crypto::encrypt(key, json.as_bytes(), &messages::record_aad(&account_id, &extension_id, &collection, &id, key_version))?)
}

#[derive(Deserialize)]
pub struct Row {
    id: String,
    updated_at: String,
    data: Option<serde_json::Value>,
    ciphertext: Option<String>,
    key_version: Option<u32>,
}

// A sealed row can come with `data` too: fields sealed after the row was,
// still plain on the server (a page's title). They join the decrypted ones,
// which win when both have a field.
fn with_plain_fields(opened: &[u8], plain: &serde_json::Map<String, serde_json::Value>) -> Result<Zeroizing<Vec<u8>>> {
    let mut fields: serde_json::Map<String, serde_json::Value> = serde_json::from_slice(opened).map_err(Error::other)?;
    for (k, v) in plain {
        fields.entry(k.clone()).or_insert_with(|| v.clone());
    }
    Ok(Zeroizing::new(serde_json::to_vec(&fields).map_err(Error::other)?))
}

#[derive(Deserialize)]
pub struct TokenHolder {
    // None for another member's token, which the server lists without an id.
    id: Option<String>,
    public_key: String,
    // Signed by the account key of the desktop that made the token; None
    // for a token from before certificates.
    certificate: Option<String>,
    signer_id: Option<String>,
}

// True when a key this device trusts signed `token` for the workspace, so
// the server did not add it.
fn certified(token: &TokenHolder, account_id: &str, trusted: &[IdentityKey]) -> bool {
    let (Some(certificate), Some(signer_id)) = (token.certificate.as_deref(), token.signer_id.as_deref()) else { return false };
    trusted
        .iter()
        .find(|k| k.id == signer_id)
        .is_some_and(|k| crypto::verify(&k.signing_public_key, certificate, &messages::key_token(account_id, &token.public_key)))
}

#[derive(Serialize)]
pub struct Rekeyed {
    id: String,
    updated_at: String,
    ciphertext: String,
}

#[derive(Serialize)]
pub struct RekeyBody {
    key_version: u32,
    records: Vec<Rekeyed>,
    grants: Vec<CollectionGrant>,
    // Public keys of tokens left without the new key: no trusted key
    // signed them.
    uncertified_tokens: Vec<String>,
}

// Moves a collection to a new key (or turns its encryption on) for PUT
// /extensions/:id/encryption/:collection: every record re-encrypted, the
// new key wrapped to this person, the members `people` (identity key ids,
// each verified) and the key tokens `tokens`.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn keys_rekey(
    state: State<Keys>,
    account_id: String,
    extension_id: String,
    collection: String,
    current_version: Option<u32>,
    records: Vec<Row>,
    people: Vec<String>,
    tokens: Vec<TokenHolder>,
) -> Result<RekeyBody> {
    let inner = lock(&state)?;
    rekey(&inner, &account_id, &extension_id, &collection, current_version, &records, &people, &tokens)
}

#[allow(clippy::too_many_arguments)]
fn rekey(
    inner: &Inner,
    account_id: &str,
    extension_id: &str,
    collection: &str,
    current_version: Option<u32>,
    records: &[Row],
    people: &[String],
    tokens: &[TokenHolder],
) -> Result<RekeyBody> {
    let (account_id, extension_id, collection) = (account_id.to_string(), extension_id.to_string(), collection.to_string());
    let (unlocked, signing) = signer_of(inner)?;
    let mut holders = vec![&unlocked.key];
    for id in people {
        if *id == unlocked.key.id {
            continue;
        }
        let key = inner
            .trusted
            .iter()
            .find(|k| k.id == *id && k.retired_at.is_none())
            .ok_or_else(|| Error::untrusted("verify every member before encrypting for them"))?;
        holders.push(key);
    }
    let version = current_version.unwrap_or(0).checked_add(1).ok_or_else(|| Error::other("the key version is out of range"))?;
    if inner.collection.contains_key(&slot(&account_id, &extension_id, &collection, version)) {
        return Err(Error::other(format!("{extension_id}'s {collection} already has a newer key; reload and try again")));
    }
    let key = crypto::random::<{ crypto::KEY_BYTES }>();
    let mut out = Vec::with_capacity(records.len());
    for row in records {
        let plain = match (&row.ciphertext, row.key_version) {
            (Some(ciphertext), Some(v)) => {
                let old = held(inner, &account_id, &extension_id, &collection, v)?;
                let opened = crypto::decrypt(old, ciphertext, &messages::record_aad(&account_id, &extension_id, &collection, &row.id, v))?;
                match &row.data {
                    Some(serde_json::Value::Object(plain)) => with_plain_fields(&opened, plain)?,
                    _ => opened,
                }
            }
            _ => Zeroizing::new(serde_json::to_vec(row.data.as_ref().unwrap_or(&serde_json::json!({}))).map_err(Error::other)?),
        };
        let ciphertext = crypto::encrypt(key.as_ref(), &plain, &messages::record_aad(&account_id, &extension_id, &collection, &row.id, version))?;
        out.push(Rekeyed { id: row.id.clone(), updated_at: row.updated_at.clone(), ciphertext });
    }
    let mut grants = holders
        .iter()
        .map(|h| signed_grant(key.as_ref(), h, signing, &account_id, &extension_id, &collection, version))
        .collect::<Result<Vec<_>>>()?;
    let mut uncertified_tokens = vec![];
    for token in tokens {
        if !certified(token, &account_id, &inner.trusted) {
            uncertified_tokens.push(token.public_key.clone());
            continue;
        }
        let aad = messages::collection_grant_aad(&token.public_key, &extension_id, &collection, version);
        let (ephemeral_public_key, wrapped_key) = crypto::wrap(key.as_ref(), &token.public_key, &aad)?;
        grants.push(CollectionGrant {
            id: None,
            identity_key_id: None,
            session_id: token.id.clone(),
            token_public_key: token.id.is_none().then(|| token.public_key.clone()),
            account_id: None,
            extension_id: extension_id.clone(),
            collection: collection.clone(),
            key_version: version,
            ephemeral_public_key,
            wrapped_key,
            signer_id: None,
            signature: None,
        });
    }
    for g in grants.iter_mut() {
        g.account_id = None;
    }
    // Not held until the server takes the change and the next load opens
    // its grant.
    Ok(RekeyBody { key_version: version, records: out, grants, uncertified_tokens })
}

// Every key this device holds in the workspace, wrapped to verified member
// key `identity_key_id`, for POST /collection_keys.
#[tauri::command(async)]
pub fn keys_share(state: State<Keys>, account_id: String, identity_key_id: String) -> Result<Vec<CollectionGrant>> {
    let inner = lock(&state)?;
    let (_, signing) = signer_of(&inner)?;
    let holder = inner
        .trusted
        .iter()
        .find(|k| k.id == identity_key_id && k.retired_at.is_none())
        .ok_or_else(|| Error::untrusted("verify this member before sharing keys with them"))?;
    let prefix = format!("{account_id}|");
    inner
        .collection
        .iter()
        .filter(|(k, _)| k.starts_with(&prefix))
        .map(|(k, secret)| {
            let [_, extension_id, collection, version] = k.splitn(4, '|').collect::<Vec<_>>()[..] else { unreachable!("slot has four parts") };
            let mut grant = signed_grant(secret.as_ref(), holder, signing, &account_id, extension_id, collection, version.parse().unwrap_or_default())?;
            grant.account_id = None;
            Ok(grant)
        })
        .collect()
}

#[derive(Serialize)]
pub struct KeyTokenBody {
    secret: String,
    secret_digest: String,
    public_key: String,
    encrypted_private_key: String,
    certificate: String,
    signer_id: String,
    grants: Vec<CollectionGrant>,
}

// The parts of a token that carries the keys of `collections` (extension,
// collection) for POST /settings/devices. The webview shows the secret once.
// The secret opens those collections outside this process, so the person
// agrees in a native dialog first.
#[tauri::command(async)]
pub fn keys_key_token(app: AppHandle, state: State<Keys>, account_id: String, collections: Vec<(String, String, u32)>) -> Result<KeyTokenBody> {
    if !collections.is_empty() {
        let mut names: Vec<String> = collections.iter().map(|(extension, collection, _)| format!("{extension}: {collection}")).collect();
        names.sort();
        names.dedup();
        ask(
            &app,
            "Make a token that reads encrypted data?",
            format!("Whoever holds the token can read these encrypted collections:\n\n{}\n\nIf you did not ask for this, cancel.", names.join("\n")),
            "Make the token",
        )?;
    }
    let inner = lock(&state)?;
    let (unlocked, signing) = signer_of(&inner)?;
    let secret = crypto::random::<32>();
    let pair = SecretKey::generate();
    let public_key = crypto::public_key_of(&pair);
    let certificate = crypto::sign(signing, &messages::key_token(&account_id, &public_key));
    let encrypted_private_key = crypto::encrypt(crypto::token_key(secret.as_ref(), &public_key).as_ref(), &crypto::pkcs8(&pair), &messages::token_aad(&public_key))?;
    let grants = collections
        .iter()
        .map(|(extension_id, collection, version)| {
            let key = held(&inner, &account_id, extension_id, collection, *version)?;
            let aad = messages::collection_grant_aad(&public_key, extension_id, collection, *version);
            let (ephemeral_public_key, wrapped_key) = crypto::wrap(key, &public_key, &aad)?;
            Ok(CollectionGrant {
                id: None,
                identity_key_id: None,
                session_id: None,
                token_public_key: None,
                account_id: None,
                extension_id: extension_id.clone(),
                collection: collection.clone(),
                key_version: *version,
                ephemeral_public_key,
                wrapped_key,
                signer_id: None,
                signature: None,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(KeyTokenBody {
        secret: crypto::encode(secret.as_ref()),
        secret_digest: crypto::sha256_hex(secret.as_ref()),
        public_key,
        encrypted_private_key,
        certificate,
        signer_id: unlocked.key.id.clone(),
        grants,
    })
}

// A copy of the keys of `request.collections` wrapped to the server's
// holder key for one workflow, for PUT /workflows/:id/key or `key` on
// PATCH /workflows/:id. The server can then read those collections, so the
// person confirms a statement of every value sent; nothing is wrapped
// before they agree.
#[tauri::command(async)]
pub fn keys_workflow_key(app: AppHandle, state: State<Keys>, request: workflow_key::Request) -> Result<workflow_key::Body> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(Error::other)?.as_secs();
    let grant = workflow_key::Grant::from_request(&request, now).map_err(Error::other)?;
    crypto::public_key(&request.holder_public_key).map_err(|_| Error::other("the server's holder key is not a P-256 public key"))?;
    {
        let inner = lock(&state)?;
        signer_of(&inner)?;
        for (extension_id, collection, version) in &request.collections {
            held(&inner, &request.account_id, extension_id, collection, *version)?;
        }
    }
    let (title, text) = workflow_key::statement(&grant);
    ask_pinned(&app, &request, &title, text)?;
    let inner = lock(&state)?;
    signer_of(&inner)?;
    wrap_grant(&inner, &request, grant)
}

// As keys_workflow_key for several workflows, asked in one dialog. Every
// request must name the same server, account, holder key and collections;
// statement_many refuses keys that differ in anything else it states.
#[tauri::command(async)]
pub fn keys_workflow_keys(app: AppHandle, state: State<Keys>, requests: Vec<workflow_key::Request>) -> Result<Vec<workflow_key::Body>> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(Error::other)?.as_secs();
    let first = requests.first().ok_or_else(|| Error::other("choose at least one workflow"))?;
    if requests.iter().any(|r| r.server != first.server || r.account_id != first.account_id || r.holder_public_key != first.holder_public_key || r.collections != first.collections) {
        return Err(Error::other("these workflows' keys differ, so confirm them one at a time"));
    }
    let grants = requests.iter().map(|r| workflow_key::Grant::from_request(r, now)).collect::<std::result::Result<Vec<_>, _>>().map_err(Error::other)?;
    crypto::public_key(&first.holder_public_key).map_err(|_| Error::other("the server's holder key is not a P-256 public key"))?;
    {
        let inner = lock(&state)?;
        signer_of(&inner)?;
        for (extension_id, collection, version) in &first.collections {
            held(&inner, &first.account_id, extension_id, collection, *version)?;
        }
    }
    let (title, text) = workflow_key::statement_many(&grants).map_err(Error::other)?;
    ask_pinned(&app, first, &title, text)?;
    let inner = lock(&state)?;
    signer_of(&inner)?;
    requests.iter().zip(grants).map(|(request, grant)| wrap_grant(&inner, request, grant)).collect()
}

// Asks, with a warning first when the server's holder key changed, and pins
// the holder key once the person agrees.
fn ask_pinned(app: &AppHandle, request: &workflow_key::Request, title: &str, text: String) -> Result<()> {
    let pins: workflow_key::Pins = store::read(app, workflow_key::PINS_NAME)?
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let pin = workflow_key::pin(&pins, &request.server, &request.holder_public_key);
    ask(app, title, workflow_key::warned(text, &pin), "Give the server the key")?;
    if pin != workflow_key::Pin::Same {
        let json = serde_json::to_vec(&workflow_key::pinned(pins, &request.server, &request.holder_public_key)).map_err(Error::other)?;
        store::write(app, workflow_key::PINS_NAME, &json)?;
    }
    Ok(())
}

fn wrap_grant(inner: &Inner, request: &workflow_key::Request, grant: workflow_key::Grant) -> Result<workflow_key::Body> {
    let collections = request
        .collections
        .iter()
        .map(|(extension_id, collection, version)| {
            let key = held(inner, &request.account_id, extension_id, collection, *version)?;
            let aad = messages::workflow_key_aad(
                &request.account_id,
                &request.workflow_id,
                extension_id,
                collection,
                *version,
                &grant.expires_at,
                &grant.provider_host,
                grant.search_host.as_deref().unwrap_or_default(),
                grant.search_host.is_some(),
                (grant.search_after_read, grant.save_after_read),
            );
            let (ephemeral_public_key, wrapped_key) = crypto::wrap(key, &request.holder_public_key, &aad)?;
            Ok(workflow_key::WrappedCopy { extension_id: extension_id.clone(), collection: collection.clone(), key_version: *version, ephemeral_public_key, wrapped_key })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(workflow_key::Body {
        collections,
        expires_at: grant.expires_at,
        provider_host: grant.provider_host,
        web_search: grant.search_host.is_some(),
        search_host: grant.search_host,
        saves: grant.saves,
        search_after_read: grant.search_after_read,
        save_after_read: grant.save_after_read,
    })
}

// The JSON of an edit kept sealed to this device's key while the device
// had no collection key to seal it with.
#[tauri::command(async)]
pub fn keys_open_held(app: AppHandle, account_id: String, collection: String, id: String, ephemeral_public_key: String, ciphertext: String) -> Result<String> {
    let secret = device(&app)?;
    let aad = messages::held_aad(&account_id, &collection, &id, &crypto::public_key_of(&secret));
    let plain = crypto::open_held(&secret, &ephemeral_public_key, &ciphertext, &aad)?;
    String::from_utf8(plain.to_vec()).map_err(Error::other)
}

// Drops every key held in memory, on sign-out.
#[tauri::command(async)]
pub fn keys_forget(state: State<Keys>) -> Result<()> {
    *lock(&state)? = Inner::default();
    Ok(())
}

#[cfg(test)]
mod tests;
