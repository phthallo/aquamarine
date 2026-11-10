// The device's P-256 key for end-to-end encrypted collections. The private
// key lives in the OS keychain (Secret Service, macOS Keychain, Windows
// Credential Manager) and never reaches the webview: the webview asks for
// the ECDH shared secret with a grant's one-time public key instead. Must
// match clients/app/src/collection_crypto.ts: SPKI DER public keys, base64url
// without padding, and the shared secret is the 32-byte x-coordinate that
// WebCrypto's deriveBits returns.
//
// The commands run off the main thread (`async`): reading the keychain can
// wait on an unlock prompt.
use std::sync::{Mutex, MutexGuard};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::elliptic_curve::zeroize::Zeroizing;
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use p256::{PublicKey, SecretKey};
use rand_core::OsRng;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

// `kind` tells the webview what to do: "unavailable" (this system has no
// keychain; keep the key in app storage), "locked" (the keychain refused
// access or the unlock prompt was dismissed; ask again), "conflict" (the
// keychain holds another key) or "other".
#[derive(Serialize)]
pub struct Error {
    kind: &'static str,
    message: String,
}

impl Error {
    fn other(e: impl ToString) -> Self {
        Error { kind: "other", message: e.to_string() }
    }
}

impl From<keyring::Error> for Error {
    fn from(e: keyring::Error) -> Self {
        let kind = match e {
            keyring::Error::PlatformFailure(_) => "unavailable",
            keyring::Error::NoStorageAccess(_) => "locked",
            _ => "other",
        };
        Error { kind, message: e.to_string() }
    }
}

type Result<T> = std::result::Result<T, Error>;

// A dev build runs at another origin than the installed app and so had its
// own localStorage key; it keeps its own keychain entry too.
const ACCOUNT: &str = if cfg!(debug_assertions) { "collection_device_key_dev" } else { "collection_device_key" };

#[derive(Default)]
pub struct DeviceKey(Mutex<Option<SecretKey>>);

fn entry(app: &AppHandle) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(&app.config().identifier, ACCOUNT)?)
}

fn public_key(secret: &SecretKey) -> Result<String> {
    let der = secret.public_key().to_public_key_der().map_err(Error::other)?;
    Ok(URL_SAFE_NO_PAD.encode(der.as_bytes()))
}

fn store(app: &AppHandle, secret: &SecretKey) -> Result<()> {
    let der = secret.to_pkcs8_der().map_err(Error::other)?;
    Ok(entry(app)?.set_secret(der.as_bytes())?)
}

// The held key, read from the keychain on first use. The lock stays held so
// two commands cannot each make a key.
fn loaded<'a>(app: &AppHandle, state: &'a DeviceKey) -> Result<MutexGuard<'a, Option<SecretKey>>> {
    let mut held = state.0.lock().map_err(Error::other)?;
    if held.is_none() {
        match entry(app)?.get_secret() {
            Ok(der) => {
                let der = Zeroizing::new(der);
                *held = Some(SecretKey::from_pkcs8_der(&der).map_err(Error::other)?);
            }
            Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(held)
}

// This device's public key, or None before one is made.
#[tauri::command(async)]
pub fn device_key_public(app: AppHandle, state: State<DeviceKey>) -> Result<Option<String>> {
    loaded(&app, &state)?.as_ref().map(public_key).transpose()
}

// Makes the key, unless one exists already, and answers its public key.
#[tauri::command(async)]
pub fn device_key_create(app: AppHandle, state: State<DeviceKey>) -> Result<String> {
    let mut held = loaded(&app, &state)?;
    if let Some(secret) = held.as_ref() {
        return public_key(secret);
    }
    let secret = SecretKey::random(&mut OsRng);
    store(&app, &secret)?;
    let public = public_key(&secret)?;
    *held = Some(secret);
    Ok(public)
}

// Moves a key the webview kept in localStorage (PKCS8, base64url) into the
// keychain. Refuses to replace a different key already there, since grants
// may be wrapped to it.
#[tauri::command(async)]
pub fn device_key_import(app: AppHandle, state: State<DeviceKey>, pkcs8: String) -> Result<String> {
    let pkcs8 = Zeroizing::new(pkcs8);
    let der = Zeroizing::new(URL_SAFE_NO_PAD.decode(pkcs8.as_bytes()).map_err(Error::other)?);
    let secret = SecretKey::from_pkcs8_der(&der).map_err(Error::other)?;
    let public = public_key(&secret)?;
    let mut held = loaded(&app, &state)?;
    if let Some(existing) = held.as_ref() {
        if public_key(existing)? == public {
            return Ok(public);
        }
        return Err(Error { kind: "conflict", message: "the keychain already holds another device key".into() });
    }
    store(&app, &secret)?;
    *held = Some(secret);
    Ok(public)
}

// The ECDH shared secret with `peer` (an SPKI public key, base64url).
#[tauri::command(async)]
pub fn device_key_derive(app: AppHandle, state: State<DeviceKey>, peer: String) -> Result<String> {
    let der = URL_SAFE_NO_PAD.decode(peer).map_err(Error::other)?;
    let peer = PublicKey::from_public_key_der(&der).map_err(Error::other)?;
    let held = loaded(&app, &state)?;
    let secret = held.as_ref().ok_or_else(|| Error::other("this device has no key"))?;
    let shared = p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), peer.as_affine());
    Ok(URL_SAFE_NO_PAD.encode(shared.raw_secret_bytes()))
}

pub fn init(app: &AppHandle) {
    app.manage(DeviceKey::default());
}
