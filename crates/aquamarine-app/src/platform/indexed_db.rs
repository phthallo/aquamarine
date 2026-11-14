//! IndexedDB and WebCrypto for the web build. One database holds the
//! store's values (`files`), the device key and pins sealed with AES-GCM
//! (`secrets`), and the AES key that seals them (`keys`), which WebCrypto
//! made non-extractable: scripts on the page can use it but never read it.

use std::future::Future;

use js_sys::{Array, Promise, Uint8Array};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use web_sys::{
    AesGcmParams, AesKeyGenParams, CryptoKey, IdbDatabase, IdbRequest, IdbTransaction,
    IdbTransactionMode,
};
use zeroize::Zeroizing;

use super::write_queue::Write;

const NAME: &str = "aquamarine";
const VERSION: u32 = 1;
const FILES: &str = "files";
const SECRETS: &str = "secrets";
const KEYS: &str = "keys";
const WRAP_KEY: &str = "wrap";
const AES_GCM: &str = "AES-GCM";
const IV_LEN: usize = 12;
const TAG_LEN: usize = 16;

/// `name: message` of a `DOMException` or `Error`, which never hold the
/// values that were being written.
fn describe(error: &JsValue) -> String {
    let field = |name: &str| {
        js_sys::Reflect::get(error, &name.into())
            .ok()
            .and_then(|v| v.as_string())
            .filter(|v| !v.is_empty())
    };
    match (field("name"), field("message")) {
        (Some(name), Some(message)) => format!("{name}: {message}"),
        (Some(text), None) | (None, Some(text)) => text,
        (None, None) => "unknown error".to_string(),
    }
}

fn error_of(target: &JsValue) -> String {
    js_sys::Reflect::get(target, &"error".into())
        .ok()
        .filter(|e| !e.is_null() && !e.is_undefined())
        .map_or_else(|| "unknown error".to_string(), |e| describe(&e))
}

/// The request's result. The handlers are set before this returns: a
/// request that finishes while another is awaited fires no event later.
fn settled(request: IdbRequest) -> impl Future<Output = Result<JsValue, String>> {
    let promise = Promise::new(&mut |resolve, reject| {
        request.set_onsuccess(Some(&resolve));
        request.set_onerror(Some(&reject));
    });
    async move {
        match JsFuture::from(promise).await {
            Ok(_) => request.result().map_err(|e| describe(&e)),
            Err(_) => Err(error_of(&request)),
        }
    }
}

/// Settles once every request in `transaction` is written, or it failed.
fn committed(transaction: &IdbTransaction) -> impl Future<Output = Result<(), String>> + use<> {
    let promise = Promise::new(&mut |resolve, reject| {
        transaction.set_oncomplete(Some(&resolve));
        transaction.set_onerror(Some(&reject));
        transaction.set_onabort(Some(&reject));
    });
    let transaction = transaction.clone();
    async move {
        JsFuture::from(promise)
            .await
            .map(drop)
            .map_err(|_| error_of(&transaction))
    }
}

fn transaction(
    db: &IdbDatabase,
    store: &str,
    mode: IdbTransactionMode,
) -> Result<(IdbTransaction, web_sys::IdbObjectStore), String> {
    let transaction = db
        .transaction_with_str_and_mode(store, mode)
        .map_err(|e| describe(&e))?;
    let objects = transaction.object_store(store).map_err(|e| describe(&e))?;
    Ok((transaction, objects))
}

pub(super) async fn open() -> Result<IdbDatabase, String> {
    let factory = web_sys::window()
        .and_then(|w| w.indexed_db().ok().flatten())
        .ok_or_else(|| "IndexedDB is not available".to_string())?;
    let request = factory
        .open_with_u32(NAME, VERSION)
        .map_err(|e| describe(&e))?;
    // Runs only when the database is new: version 1 is the only one.
    let upgrade = {
        let request = request.clone();
        Closure::<dyn FnMut()>::new(move || {
            if let Some(db) = request
                .result()
                .ok()
                .and_then(|r| r.dyn_into::<IdbDatabase>().ok())
            {
                for store in [FILES, SECRETS, KEYS] {
                    let _ = db.create_object_store(store);
                }
            }
        })
    };
    request.set_onupgradeneeded(Some(upgrade.as_ref().unchecked_ref()));
    let opened = settled(IdbRequest::clone(&request)).await;
    request.set_onupgradeneeded(None);
    opened?
        .dyn_into::<IdbDatabase>()
        .map_err(|_| "IndexedDB did not open the database".to_string())
}

/// Every stored value, by key.
pub(super) async fn read_files(db: &IdbDatabase) -> Result<Vec<(String, String)>, String> {
    let (_transaction, store) = transaction(db, FILES, IdbTransactionMode::Readonly)?;
    let keys = settled(store.get_all_keys().map_err(|e| describe(&e))?);
    let values = settled(store.get_all().map_err(|e| describe(&e))?);
    let (keys, values) = (Array::from(&keys.await?), Array::from(&values.await?));
    // Both lists are in key order.
    Ok(keys
        .iter()
        .zip(values.iter())
        .filter_map(|(key, value)| Some((key.as_string()?, value.as_string()?)))
        .collect())
}

/// Writes one batch in one transaction. The transaction and its requests
/// are made before this returns, so a page that is closing still commits
/// them; the future says how it ended.
pub(super) fn write_files(
    db: &IdbDatabase,
    batch: &[Write],
) -> impl Future<Output = Result<(), String>> + use<> {
    let started = start_writes(db, batch);
    async move { started?.await }
}

fn start_writes(
    db: &IdbDatabase,
    batch: &[Write],
) -> Result<impl Future<Output = Result<(), String>> + use<>, String> {
    let (transaction, store) = transaction(db, FILES, IdbTransactionMode::Readwrite)?;
    let done = committed(&transaction);
    for write in batch {
        let key = JsValue::from_str(&write.key);
        let written = match &write.value {
            Some(value) => store.put_with_key(&JsValue::from_str(value), &key),
            None => store.delete(&key),
        };
        if let Err(e) = written {
            let _ = transaction.abort();
            return Err(describe(&e));
        }
    }
    Ok(done)
}

async fn stored_key(db: &IdbDatabase) -> Result<Option<CryptoKey>, String> {
    let (_transaction, store) = transaction(db, KEYS, IdbTransactionMode::Readonly)?;
    let value = settled(store.get(&WRAP_KEY.into()).map_err(|e| describe(&e))?).await?;
    if value.is_undefined() {
        return Ok(None);
    }
    value
        .dyn_into::<CryptoKey>()
        .map(Some)
        .map_err(|_| "the stored encryption key is not a key".to_string())
}

fn subtle() -> Result<web_sys::SubtleCrypto, String> {
    let window = web_sys::window().ok_or_else(|| "no window".to_string())?;
    Ok(window.crypto().map_err(|e| describe(&e))?.subtle())
}

/// The key that seals the secrets, made the first time.
pub(super) async fn wrap_key(db: &IdbDatabase) -> Result<CryptoKey, String> {
    if let Some(key) = stored_key(db).await? {
        return Ok(key);
    }
    let usages = Array::of2(&"encrypt".into(), &"decrypt".into());
    let made = subtle()?
        .generate_key_with_object(&AesKeyGenParams::new(AES_GCM, 256), false, &usages)
        .map_err(|e| describe(&e))?;
    let made = JsFuture::from(made).await.map_err(|e| describe(&e))?;
    let (_transaction, store) = transaction(db, KEYS, IdbTransactionMode::Readwrite)?;
    // `add`, not `put`: another tab may have stored its key since the read
    // above and sealed secrets with it. Then that key is kept and used.
    let _ = settled(
        store
            .add_with_key(&made, &WRAP_KEY.into())
            .map_err(|e| describe(&e))?,
    )
    .await;
    stored_key(db)
        .await?
        .ok_or_else(|| "the encryption key was not stored".to_string())
}

fn gcm(iv: &[u8], name: &str) -> AesGcmParams {
    let params = AesGcmParams::new(AES_GCM, &Uint8Array::from(iv));
    // Binds each sealed value to its slot, so one cannot be moved to another.
    params.set_additional_data(&Uint8Array::from(name.as_bytes()));
    params
}

/// The secret in slot `name`, `None` when the slot is empty.
pub(super) async fn read_secret(
    db: &IdbDatabase,
    key: &CryptoKey,
    name: &str,
) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
    let (_transaction, store) = transaction(db, SECRETS, IdbTransactionMode::Readonly)?;
    let value = settled(store.get(&name.into()).map_err(|e| describe(&e))?).await?;
    if value.is_undefined() {
        return Ok(None);
    }
    let sealed = value
        .dyn_into::<Uint8Array>()
        .map_err(|_| "a stored key is not in the expected format".to_string())?
        .to_vec();
    if sealed.len() < IV_LEN + TAG_LEN {
        return Err("a stored key is too short".to_string());
    }
    let (iv, data) = sealed.split_at(IV_LEN);
    let opened = subtle()?
        .decrypt_with_object_and_u8_array(&gcm(iv, name), key, data)
        .map_err(|e| describe(&e))?;
    let opened = JsFuture::from(opened)
        .await
        .map_err(|_| "a stored key could not be decrypted".to_string())?;
    let opened = Uint8Array::new(&opened);
    let bytes = Zeroizing::new(opened.to_vec());
    opened.fill(0, 0, opened.length());
    Ok(Some(bytes))
}

/// Seals `bytes` and stores them in slot `name`; returns once written.
pub(super) async fn write_secret(
    db: &IdbDatabase,
    key: &CryptoKey,
    name: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let window = web_sys::window().ok_or_else(|| "no window".to_string())?;
    let mut iv = [0u8; IV_LEN];
    window
        .crypto()
        .map_err(|e| describe(&e))?
        .get_random_values_with_u8_array(&mut iv)
        .map_err(|e| describe(&e))?;
    let sealed = subtle()?
        .encrypt_with_object_and_u8_array(&gcm(&iv, name), key, bytes)
        .map_err(|e| describe(&e))?;
    let sealed = Uint8Array::new(&JsFuture::from(sealed).await.map_err(|e| describe(&e))?);
    let stored = Uint8Array::new_with_length(IV_LEN as u32 + sealed.length());
    stored.set(&Uint8Array::from(&iv[..]), 0);
    stored.set(&sealed, IV_LEN as u32);
    let (transaction, store) = transaction(db, SECRETS, IdbTransactionMode::Readwrite)?;
    let done = committed(&transaction);
    store
        .put_with_key(&stored, &name.into())
        .map_err(|e| describe(&e))?;
    done.await
}
