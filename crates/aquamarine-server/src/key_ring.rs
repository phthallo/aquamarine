//! `KeyRing`: the collection keys an aqm_ token carries, unwrapped with the
//! token's private key for one request, or the copies a workflow's owner
//! gave the server, unwrapped with the server's holder key for one read of a
//! keyed run. Nothing here is written anywhere, and none of it has `Debug`,
//! so no key reaches a log.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

use aquamarine_core::crypto::SecretKey;
use aquamarine_core::messages::AfterRead;
use aquamarine_core::{crypto, messages};
use chrono::NaiveDateTime;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::ApiError;
use crate::at_rest;
use crate::auth::Session;
use crate::time;

/// Where the keys of a read come from: the request's aqm_ token, or the
/// copies held for the workflow whose keyed run makes the read, with the
/// run's flag that is set once a copy opened. Only `Toolbox::call` names a
/// workflow.
#[derive(Clone, Copy)]
pub(crate) enum KeySource<'a> {
    Token(&'a Session),
    Workflow(Uuid, &'a AtomicBool),
}

const PRIMARY_KEY: &str = "AQUAMARINE_ENCRYPTION_PRIMARY_KEY";
const HOLDER_INFO: &str = "aquamarine workflow key holder v1";
const SEAL_INFO: &str = "aquamarine workflow seal v1";

fn primary() -> Result<String, ApiError> {
    at_rest::setting(PRIMARY_KEY).map_err(|_| {
        ApiError::new(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            "internal error",
        )
    })
}

/// The key pair the server holds workflow key copies with, derived from the
/// at-rest primary key, so that it is never stored.
fn holder_secret() -> Result<SecretKey, ApiError> {
    Ok(crypto::derived_secret(primary()?.as_bytes(), HOLDER_INFO))
}

/// HMAC-SHA-256 of `parts`, as a JSON array so that no two lists of parts
/// give the same input, in hex.
fn mac(key: &[u8], parts: &[&str]) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(key).expect("any key length");
    mac.update(serde_json::to_string(parts).unwrap_or_default().as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// What a workflow key copy stores of what it was given for, sealed with a
/// key derived from the primary key, so that someone who can write to the
/// database but cannot read that key cannot make a matching value.
pub(crate) fn seal(parts: &[&str]) -> Result<String, ApiError> {
    let key = crypto::derived_key(primary()?.as_bytes(), SEAL_INFO);
    Ok(mac(key.as_ref(), parts))
}

/// Whether `stored` is [`seal`] of `parts`, compared in constant time.
pub(crate) fn sealed(stored: &str, parts: &[&str]) -> Result<bool, ApiError> {
    let fresh = seal(parts)?;
    Ok(crate::auth::constant_time_eq(
        stored.as_bytes(),
        fresh.as_bytes(),
    ))
}

/// The holder key's public half, SPKI in base64url, which a desktop wraps
/// workflow key copies to.
pub(crate) fn holder_public_key() -> Result<String, ApiError> {
    Ok(crypto::public_key_of(&holder_secret()?))
}

/// Whether the primary key is the fixed one used outside production, which
/// anyone can compute.
pub(crate) fn holder_from_fallback() -> bool {
    std::env::var(PRIMARY_KEY)
        .ok()
        .is_none_or(|value| value.is_empty())
}

/// `expires_at` as the AAD of a workflow key copy writes it.
pub(crate) fn expiry_text(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// One stored workflow key copy, as `workflow_keys` holds it.
pub(crate) struct StoredCopy<'a> {
    pub(crate) account: Uuid,
    pub(crate) workflow: Uuid,
    pub(crate) extension_id: &'a str,
    pub(crate) collection: &'a str,
    pub(crate) version: i32,
    pub(crate) expires_at: NaiveDateTime,
    pub(crate) provider_host: &'a str,
    pub(crate) search_host: &'a str,
    pub(crate) web_search: bool,
    pub(crate) after_read: AfterRead,
    pub(crate) ephemeral: &'a str,
    pub(crate) wrapped: &'a str,
}

/// The collection key in `copy`, unwrapped with an AAD built from what the
/// row says it is for.
fn open_copy(holder: &SecretKey, copy: &StoredCopy<'_>) -> Option<Vec<u8>> {
    let aad = messages::workflow_key_aad(
        &copy.account.to_string(),
        &copy.workflow.to_string(),
        copy.extension_id,
        copy.collection,
        u32::try_from(copy.version).ok()?,
        &expiry_text(copy.expires_at),
        copy.provider_host,
        copy.search_host,
        copy.web_search,
        copy.after_read,
    );
    let key = crypto::unwrap(holder, copy.ephemeral, copy.wrapped, &aad).ok()?;
    Some(key.to_vec())
}

/// Whether the server's holder key opens `copy` for what the row says it is
/// for. It does not once the primary key has changed.
pub(crate) fn opens(copy: &StoredCopy<'_>) -> Result<bool, ApiError> {
    Ok(open_copy(&holder_secret()?, copy)
        .map(|mut key| key.fill(0))
        .is_some())
}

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

    /// The keys `source` holds for a collection, as [`Keys::load`] or
    /// [`Keys::for_workflow`] answers them.
    pub(crate) async fn from_source(
        conn: &mut PgConnection,
        source: KeySource<'_>,
        account: Uuid,
        extension_id: &str,
        collection: &str,
    ) -> Result<Option<Self>, ApiError> {
        match source {
            KeySource::Token(session) => {
                Self::load(conn, session, account, extension_id, collection).await
            }
            KeySource::Workflow(workflow, read) => {
                let keys =
                    Self::for_workflow(conn, workflow, account, extension_id, collection).await?;
                // Set before anything is decrypted, so that a call failing
                // after it still counts as a read.
                if keys.is_some() {
                    read.store(true, Ordering::SeqCst);
                }
                Ok(keys)
            }
        }
    }

    /// The copy of a collection's current key that the server holds for
    /// `workflow`, or `None` when there is no copy that is unexpired, of the
    /// current key, and opens. The AAD is built from the row itself, so a
    /// row moved to another workflow, collection or version, or given a
    /// later expiry, does not open. Only [`Keys::from_source`] calls it, so
    /// that every opened copy sets its run's flag.
    async fn for_workflow(
        conn: &mut PgConnection,
        workflow: Uuid,
        account: Uuid,
        extension_id: &str,
        collection: &str,
    ) -> Result<Option<Self>, ApiError> {
        let row = sqlx::query(
            "SELECT w.key_version, w.ephemeral_public_key, w.wrapped_key, w.expires_at, \
             w.provider_host, w.search_host, w.web_search, w.search_after_read, \
             w.save_after_read FROM workflow_keys w JOIN extension_installs i ON i.account_id = w.account_id \
             AND i.extension_id = w.extension_id \
             WHERE w.workflow_id = $1 AND w.account_id = $2 AND w.extension_id = $3 \
             AND w.collection = $4 AND w.wrapped_key IS NOT NULL AND w.expires_at > $5 \
             AND (i.encrypted_collections ->> w.collection) = w.key_version::text",
        )
        .bind(workflow)
        .bind(account)
        .bind(extension_id)
        .bind(collection)
        .bind(time::now())
        .fetch_optional(&mut *conn)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let version: i32 = row.try_get("key_version")?;
        let ephemeral: Option<String> = row.try_get("ephemeral_public_key")?;
        let wrapped: Option<String> = row.try_get("wrapped_key")?;
        let expires_at: NaiveDateTime = row.try_get("expires_at")?;
        let provider_host: String = row.try_get("provider_host")?;
        let search_host: String = row.try_get("search_host")?;
        let (Some(ephemeral), Some(wrapped)) = (ephemeral, wrapped) else {
            return Ok(None);
        };
        let copy = StoredCopy {
            account,
            workflow,
            extension_id,
            collection,
            version,
            expires_at,
            provider_host: &provider_host,
            search_host: &search_host,
            web_search: row.try_get("web_search")?,
            after_read: AfterRead {
                search: row.try_get("search_after_read")?,
                save: row.try_get("save_after_read")?,
            },
            ephemeral: &ephemeral,
            wrapped: &wrapped,
        };
        Ok(open_copy(&holder_secret()?, &copy).map(|key| Self {
            account,
            extension_id: extension_id.to_string(),
            collection: collection.to_string(),
            keys: HashMap::from([(version, key)]),
        }))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_opens_only_for_everything_it_was_wrapped_for() {
        let holder = crypto::derived_secret(b"contract primary key", HOLDER_INFO);
        let (account, workflow) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let expires_at = NaiveDateTime::parse_from_str("2027-01-06 00:00:00", "%Y-%m-%d %H:%M:%S")
            .expect("a time");
        let key = [7u8; 32];
        let aad = messages::workflow_key_aad(
            &account.to_string(),
            &workflow.to_string(),
            "aquamarine",
            "pages",
            1,
            "2027-01-06T00:00:00Z",
            "api.anthropic.com",
            "api.search.brave.com",
            true,
            AfterRead::default(),
        );
        let (ephemeral, wrapped) =
            crypto::wrap(&key, &crypto::public_key_of(&holder), &aad).expect("wrapped");
        let stored = StoredCopy {
            account,
            workflow,
            extension_id: "aquamarine",
            collection: "pages",
            version: 1,
            expires_at,
            provider_host: "api.anthropic.com",
            search_host: "api.search.brave.com",
            web_search: true,
            after_read: AfterRead::default(),
            ephemeral: &ephemeral,
            wrapped: &wrapped,
        };
        assert_eq!(open_copy(&holder, &stored).as_deref(), Some(&key[..]));
        let moved = [
            StoredCopy {
                account: Uuid::from_u128(9),
                ..stored
            },
            StoredCopy {
                workflow: Uuid::from_u128(9),
                ..stored
            },
            StoredCopy {
                collection: "calendar_events",
                ..stored
            },
            StoredCopy {
                extension_id: "com.example.people",
                ..stored
            },
            StoredCopy {
                version: 2,
                ..stored
            },
            StoredCopy {
                expires_at: expires_at + chrono::TimeDelta::days(30),
                ..stored
            },
            StoredCopy {
                provider_host: "models.example.com",
                ..stored
            },
            StoredCopy {
                search_host: "search.example.com",
                ..stored
            },
            StoredCopy {
                web_search: false,
                ..stored
            },
            StoredCopy {
                after_read: AfterRead {
                    search: true,
                    save: false,
                },
                ..stored
            },
            StoredCopy {
                after_read: AfterRead {
                    search: false,
                    save: true,
                },
                ..stored
            },
        ];
        for copy in &moved {
            assert!(open_copy(&holder, copy).is_none());
        }
        let other = crypto::derived_secret(b"another primary key", HOLDER_INFO);
        assert!(open_copy(&other, &stored).is_none());
    }

    #[test]
    fn a_seal_depends_on_the_key_and_on_how_the_parts_are_split() {
        let key = crypto::derived_key(b"contract primary key", SEAL_INFO);
        let base = mac(key.as_ref(), &["Summarise|my notes.", "true"]);
        assert_eq!(base.len(), 64);
        let other = crypto::derived_key(b"another primary key", SEAL_INFO);
        for changed in [
            mac(other.as_ref(), &["Summarise|my notes.", "true"]),
            mac(key.as_ref(), &["Summarise", "my notes.|true"]),
            mac(key.as_ref(), &["Summarise|my notes.true"]),
            crypto::sha256_hex(b"Summarise|my notes.|true"),
        ] {
            assert_ne!(base, changed);
        }
    }
}
