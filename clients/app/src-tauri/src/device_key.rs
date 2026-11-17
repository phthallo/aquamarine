// The device's P-256 key, which the account key is wrapped to. The private
// key lives in the OS keychain (or, on a system without one, a file only
// this user can read; see keys/store.rs) and never reaches the webview:
// src/keys opens what is wrapped to it. Public keys are SPKI DER, base64url
// without padding.
//
// The commands run off the main thread (`async`): reading the keychain can
// wait on an unlock prompt.
use std::sync::{Mutex, MutexGuard};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey};
use p256::elliptic_curve::Generate;
use p256::SecretKey;
use tauri::{AppHandle, Manager, State};
use zeroize::Zeroizing;

use crate::keys::store;
use crate::keys::Error;

type Result<T> = std::result::Result<T, Error>;

const NAME: &str = "collection_device_key";

#[derive(Default)]
pub struct DeviceKey(Mutex<Option<SecretKey>>);

fn public_key(secret: &SecretKey) -> Result<String> {
    let der = secret.public_key().to_public_key_der().map_err(Error::other)?;
    Ok(URL_SAFE_NO_PAD.encode(der.as_bytes()))
}

fn save(app: &AppHandle, secret: &SecretKey) -> Result<()> {
    let der = secret.to_pkcs8_der().map_err(Error::other)?;
    store::write(app, NAME, der.as_bytes())
}

// The held key, read on first use. The lock stays held so two commands
// cannot each make a key.
fn loaded<'a>(app: &AppHandle, state: &'a DeviceKey) -> Result<MutexGuard<'a, Option<SecretKey>>> {
    let mut held = state.0.lock().map_err(Error::other)?;
    if held.is_none() {
        if let Some(der) = store::read(app, NAME)? {
            *held = Some(SecretKey::from_pkcs8_der(&der).map_err(Error::other)?);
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
    let secret = SecretKey::generate();
    save(&app, &secret)?;
    let public = public_key(&secret)?;
    *held = Some(secret);
    Ok(public)
}

// Moves a key the webview kept in localStorage (PKCS8, base64url) here.
// Refuses to replace a different key already held, since the account key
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
        return Err(Error { kind: "conflict", message: "this device already holds another key".into() });
    }
    save(&app, &secret)?;
    *held = Some(secret);
    Ok(public)
}

// The device's private key for the keys module. None before one is made.
pub(crate) fn secret(app: &AppHandle) -> Result<Option<SecretKey>> {
    let state = app.state::<DeviceKey>();
    let held = loaded(app, &state)?;
    Ok(held.clone())
}

pub fn init(app: &AppHandle) {
    app.manage(DeviceKey::default());
    store::prime(app, NAME);
}
