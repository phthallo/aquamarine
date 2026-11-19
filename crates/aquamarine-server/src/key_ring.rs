//! `KeyRing`: the collection keys an aqm_ token carries, unwrapped with the
//! token's private key for one request. Nothing here is written anywhere,
//! and none of it has `Debug`, so no key reaches a log.
use std::collections::HashMap;

use aquamarine_core::{crypto, messages};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::ApiError;
use crate::auth::Session;

/// The secret half of an aqm_ token, kept for the request it signs in.
pub struct TokenSecret(Vec<u8>);

impl TokenSecret {
    pub(crate) fn new(bytes: Vec<u8>) -> Self {
        Self(bytes)
    }

    pub(crate) fn bytes(&self) -> &[u8] {
        &self.0
    }
}

impl Drop for TokenSecret {
    fn drop(&mut self) {
        self.0.fill(0);
    }
}

/// The keys one token holds for one collection, by key version.
pub struct Keys {
    account: Uuid,
    extension_id: String,
    collection: String,
    keys: HashMap<i32, Vec<u8>>,
}

impl Drop for Keys {
    fn drop(&mut self) {
        self.keys.values_mut().for_each(|k| k.fill(0));
    }
}

impl Keys {
    /// The ring's keys for a collection, or `None` when the session is not
    /// an aqm_ token. A grant that does not unwrap counts as not held.
    pub async fn load(
        conn: &mut PgConnection,
        session: &Session,
        account: Uuid,
        extension_id: &str,
        collection: &str,
    ) -> Result<Option<Self>, ApiError> {
        let Some(secret) = session.token_secret() else {
            return Ok(None);
        };
        let mut keys = Self {
            account,
            extension_id: extension_id.to_string(),
            collection: collection.to_string(),
            keys: HashMap::new(),
        };
        let row =
            sqlx::query("SELECT public_key, encrypted_private_key FROM sessions WHERE id = $1")
                .bind(session.id)
                .fetch_one(&mut *conn)
                .await?;
        let public_key: Option<String> = row.try_get("public_key")?;
        let sealed: Option<String> = row.try_get("encrypted_private_key")?;
        let (Some(public_key), Some(sealed)) = (public_key, sealed) else {
            return Ok(Some(keys));
        };
        let token_key = crypto::token_key(&secret.0, &public_key);
        let Ok(der) = crypto::decrypt(
            token_key.as_ref(),
            &sealed,
            &messages::token_aad(&public_key),
        ) else {
            return Ok(Some(keys));
        };
        let Ok(private_key) = crypto::from_pkcs8(&der) else {
            return Ok(Some(keys));
        };
        let grants = sqlx::query(
            "SELECT key_version, ephemeral_public_key, wrapped_key FROM collection_keys \
             WHERE session_id = $1 AND extension_id = $2 AND collection = $3",
        )
        .bind(session.id)
        .bind(extension_id)
        .bind(collection)
        .fetch_all(&mut *conn)
        .await?;
        for grant in grants {
            let version: i32 = grant.try_get("key_version")?;
            let ephemeral: String = grant.try_get("ephemeral_public_key")?;
            let wrapped: String = grant.try_get("wrapped_key")?;
            let aad = messages::collection_grant_aad(
                &public_key,
                extension_id,
                collection,
                u32::try_from(version).unwrap_or(0),
            );
            if let Ok(key) = crypto::unwrap(&private_key, &ephemeral, &wrapped, &aad) {
                keys.keys.insert(version, key.to_vec());
            }
        }
        Ok(Some(keys))
    }

    pub fn holds(&self, version: Option<i32>) -> bool {
        version.is_some_and(|v| self.keys.contains_key(&v))
    }

    fn aad(&self, record: Uuid, version: i32) -> String {
        messages::record_aad(
            &self.account.to_string(),
            &self.extension_id,
            &self.collection,
            &record.to_string(),
            u32::try_from(version).unwrap_or(0),
        )
    }

    /// A record's ciphertext opened, or `None` without its key or when it
    /// does not decrypt.
    pub fn open(&self, record: Uuid, version: Option<i32>, ciphertext: &str) -> Option<String> {
        let version = version?;
        let key = self.keys.get(&version)?;
        let clear = crypto::decrypt(key, ciphertext, &self.aad(record, version)).ok()?;
        String::from_utf8(clear.to_vec()).ok()
    }

    /// Text sealed for a record under `version`, which the ring must hold.
    pub fn seal(&self, record: Uuid, version: i32, text: &str) -> Result<String, ApiError> {
        let internal = || {
            ApiError::new(
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                "internal error",
            )
        };
        let key = self.keys.get(&version).ok_or_else(internal)?;
        crypto::encrypt(key, text.as_bytes(), &self.aad(record, version)).map_err(|_| internal())
    }
}
