//! Where attachment bytes are kept: an S3-compatible bucket when
//! `AQUAMARINE_S3_BUCKET` is set, otherwise a directory on this machine.
//! An object's key is `<account id>/<sha256 of its bytes>`, so a workspace
//! keeps one copy of a file it holds twice.
use std::sync::Arc;

use axum::body::Bytes;
use chrono::{DateTime, Utc};
use futures_util::{Stream, StreamExt};
use object_store::aws::AmazonS3Builder;
use object_store::buffered::BufWriter;
use object_store::local::LocalFileSystem;
use object_store::path::Path;
use object_store::{ObjectStore, ObjectStoreExt};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const DEFAULT_DIR: &str = "storage/files";
const DEFAULT_MAX_MB: u64 = 25;
/// 5 GB.
const DEFAULT_WORKSPACE_MB: u64 = 5 * 1024;

pub struct Files {
    store: Arc<dyn ObjectStore>,
    /// The largest file an upload may hold, in bytes.
    pub max_bytes: u64,
    /// What one workspace's attachments and extension files may hold
    /// together, in bytes (`routes::attachments::stored_bytes`).
    pub workspace_bytes: u64,
}

/// An upload written under a temporary key, before [`Files::promote`].
pub struct Upload {
    temp: Path,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug)]
pub enum PutError {
    /// The body passed `max_bytes`; nothing was kept.
    TooLarge,
    /// The client's body broke off.
    Body,
    Store(object_store::Error),
}

impl From<object_store::Error> for PutError {
    fn from(e: object_store::Error) -> Self {
        Self::Store(e)
    }
}

impl Files {
    /// The S3 settings, else `AQUAMARINE_FILES_DIR` (default
    /// `storage/files` under the working directory), and
    /// `AQUAMARINE_ATTACHMENT_MAX_MB` (default 25) and
    /// `AQUAMARINE_WORKSPACE_FILES_MB` (default 5120, 5 GB).
    pub fn from_env() -> Result<Self, String> {
        Self::from_vars(|name| std::env::var(name).ok().filter(|v| !v.is_empty()))
    }

    fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let megabytes = |name: &str, default: u64| match var(name) {
            Some(mb) => mb
                .parse::<u64>()
                .ok()
                .filter(|mb| *mb > 0)
                .ok_or_else(|| format!("{name} is not a number: {mb}")),
            None => Ok(default),
        };
        let max_bytes = megabytes("AQUAMARINE_ATTACHMENT_MAX_MB", DEFAULT_MAX_MB)? * 1024 * 1024;
        let workspace_bytes =
            megabytes("AQUAMARINE_WORKSPACE_FILES_MB", DEFAULT_WORKSPACE_MB)? * 1024 * 1024;
        let store: Arc<dyn ObjectStore> = match var("AQUAMARINE_S3_BUCKET") {
            Some(bucket) => Arc::new(s3(&var, &bucket)?),
            None => {
                let dir = var("AQUAMARINE_FILES_DIR").unwrap_or_else(|| DEFAULT_DIR.into());
                std::fs::create_dir_all(&dir)
                    .map_err(|e| format!("cannot make AQUAMARINE_FILES_DIR {dir}: {e}"))?;
                Arc::new(
                    LocalFileSystem::new_with_prefix(&dir)
                        .map_err(|e| format!("cannot use AQUAMARINE_FILES_DIR {dir}: {e}"))?,
                )
            }
        };
        Ok(Self {
            store,
            max_bytes,
            workspace_bytes,
        })
    }

    #[cfg(test)]
    pub fn in_memory(max_bytes: u64) -> Self {
        Self {
            store: Arc::new(object_store::memory::InMemory::new()),
            max_bytes,
            workspace_bytes: DEFAULT_WORKSPACE_MB * 1024 * 1024,
        }
    }

    pub fn key(account: Uuid, sha256: &str) -> Path {
        Path::from(format!("{account}/{sha256}"))
    }

    /// Streams `body` under a temporary key while hashing it, and stops
    /// once it passes `max_bytes`.
    pub async fn put<S, E>(&self, account: Uuid, body: S) -> Result<Upload, PutError>
    where
        S: Stream<Item = Result<Bytes, E>>,
    {
        let temp = Path::from(format!("{account}/uploads/{}", Uuid::new_v4()));
        let mut writer = BufWriter::new(self.store.clone(), temp.clone());
        let mut hasher = Sha256::new();
        let mut size = 0u64;
        let mut body = std::pin::pin!(body);
        while let Some(chunk) = body.next().await {
            let failed = match chunk {
                Err(_) => Some(PutError::Body),
                Ok(chunk) => {
                    size += chunk.len() as u64;
                    if size > self.max_bytes {
                        Some(PutError::TooLarge)
                    } else {
                        hasher.update(&chunk);
                        writer.put(chunk).await.err().map(PutError::Store)
                    }
                }
            };
            if let Some(error) = failed {
                let _ = writer.abort().await;
                let _ = self.store.delete(&temp).await;
                return Err(error);
            }
        }
        if let Err(e) = tokio::io::AsyncWriteExt::shutdown(&mut writer).await {
            let _ = self.store.delete(&temp).await;
            return Err(PutError::Store(object_store::Error::Generic {
                store: "upload",
                source: Box::new(e),
            }));
        }
        Ok(Upload {
            temp,
            sha256: crate::auth::hex(&hasher.finalize()),
            size,
        })
    }

    /// Moves an upload to its key, or drops it when the workspace already
    /// holds those bytes. The caller holds the lock for that key.
    pub async fn promote(&self, account: Uuid, upload: &Upload) -> object_store::Result<()> {
        let key = Self::key(account, &upload.sha256);
        match self.store.head(&key).await {
            Ok(_) => self.discard(upload).await,
            Err(object_store::Error::NotFound { .. }) => {
                self.store.rename(&upload.temp, &key).await
            }
            Err(e) => Err(e),
        }
    }

    pub async fn discard(&self, upload: &Upload) -> object_store::Result<()> {
        match self.store.delete(&upload.temp).await {
            Err(object_store::Error::NotFound { .. }) => Ok(()),
            other => other,
        }
    }

    /// The object's bytes as a stream, `None` when there is none.
    pub async fn get(
        &self,
        account: Uuid,
        sha256: &str,
    ) -> object_store::Result<Option<impl Stream<Item = object_store::Result<Bytes>> + use<>>> {
        match self.store.get(&Self::key(account, sha256)).await {
            Ok(found) => Ok(Some(found.into_stream())),
            Err(object_store::Error::NotFound { .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// The object's bytes, read whole, for exports.
    pub async fn read(&self, account: Uuid, sha256: &str) -> object_store::Result<Option<Bytes>> {
        match self.store.get(&Self::key(account, sha256)).await {
            Ok(found) => Ok(Some(found.bytes().await?)),
            Err(object_store::Error::NotFound { .. }) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Deletes the object. The caller holds the lock for that key and has
    /// checked that no attachment still names it.
    pub async fn delete(&self, account: Uuid, sha256: &str) -> object_store::Result<()> {
        match self.store.delete(&Self::key(account, sha256)).await {
            Err(object_store::Error::NotFound { .. }) => Ok(()),
            other => other,
        }
    }

    /// Every object, or every object of `account`, as its key and when it
    /// was written.
    pub async fn list(
        &self,
        account: Option<Uuid>,
    ) -> object_store::Result<Vec<(String, DateTime<Utc>)>> {
        let prefix = account.map(|a| Path::from(a.to_string()));
        let mut out = Vec::new();
        let mut objects = self.store.list(prefix.as_ref());
        while let Some(meta) = objects.next().await {
            let meta = meta?;
            out.push((meta.location.to_string(), meta.last_modified));
        }
        Ok(out)
    }

    /// Deletes the object at `key`, as [`Files::list`] gives it.
    pub async fn remove(&self, key: &str) -> object_store::Result<()> {
        match self.store.delete(&Path::from(key)).await {
            Err(object_store::Error::NotFound { .. }) => Ok(()),
            other => other,
        }
    }
}

/// Path-style requests, which MinIO needs; plain http only when the
/// endpoint says so.
fn s3(
    var: &impl Fn(&str) -> Option<String>,
    bucket: &str,
) -> Result<object_store::aws::AmazonS3, String> {
    // reqwest is built without a crypto provider of its own.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let required = |name: &str| var(name).ok_or_else(|| format!("{name} is not set"));
    let mut builder = AmazonS3Builder::new()
        .with_bucket_name(bucket)
        .with_region(var("AQUAMARINE_S3_REGION").unwrap_or_else(|| "us-east-1".into()))
        .with_access_key_id(required("AQUAMARINE_S3_ACCESS_KEY_ID")?)
        .with_secret_access_key(required("AQUAMARINE_S3_SECRET_ACCESS_KEY")?)
        .with_virtual_hosted_style_request(false)
        // An upload waits on this, so a bucket that is down fails it in
        // seconds rather than the default three minutes.
        .with_retry(object_store::RetryConfig {
            max_retries: 3,
            retry_timeout: std::time::Duration::from_secs(15),
            ..Default::default()
        });
    if let Some(endpoint) = var("AQUAMARINE_S3_ENDPOINT") {
        builder = builder
            .with_allow_http(endpoint.starts_with("http://"))
            .with_endpoint(endpoint);
    }
    builder
        .build()
        .map_err(|e| format!("cannot use the S3 bucket {bucket}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunks(parts: &[&'static [u8]]) -> impl Stream<Item = Result<Bytes, std::io::Error>> {
        futures_util::stream::iter(
            parts
                .iter()
                .map(|p| Ok(Bytes::from_static(p)))
                .collect::<Vec<_>>(),
        )
    }

    async fn round_trip(files: &Files) {
        let account = Uuid::new_v4();
        let upload = files
            .put(account, chunks(&[b"hello ", b"world"]))
            .await
            .unwrap();
        assert_eq!(upload.size, 11);
        assert_eq!(
            upload.sha256,
            "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
        );
        assert!(files.get(account, &upload.sha256).await.unwrap().is_none());
        files.promote(account, &upload).await.unwrap();
        let read = files.read(account, &upload.sha256).await.unwrap().unwrap();
        assert_eq!(&read[..], b"hello world");

        // The same bytes again keep the one object, and the upload is gone.
        let again = files.put(account, chunks(&[b"hello world"])).await.unwrap();
        files.promote(account, &again).await.unwrap();
        assert!(files.store.head(&again.temp).await.is_err());

        // Another workspace's key is separate.
        assert!(
            files
                .read(Uuid::new_v4(), &upload.sha256)
                .await
                .unwrap()
                .is_none()
        );
        // The sweep and a workspace's deletion find objects by listing.
        let keys: Vec<String> = files
            .list(Some(account))
            .await
            .unwrap()
            .into_iter()
            .map(|(key, _)| key)
            .collect();
        assert_eq!(keys, [format!("{account}/{}", upload.sha256)]);
        assert!(files.list(Some(Uuid::new_v4())).await.unwrap().is_empty());

        files.delete(account, &upload.sha256).await.unwrap();
        assert!(files.read(account, &upload.sha256).await.unwrap().is_none());
        files.delete(account, &upload.sha256).await.unwrap();
    }

    async fn refuses_too_large(files: &Files) {
        let account = Uuid::new_v4();
        let error = files
            .put(account, chunks(&[b"12345", b"67890", b"x"]))
            .await
            .err()
            .unwrap();
        assert!(matches!(error, PutError::TooLarge));
        let left = files
            .store
            .list(Some(&Path::from(account.to_string())))
            .next()
            .await;
        assert!(left.is_none(), "an upload past the limit leaves nothing");
        let exact = files
            .put(account, chunks(&[b"12345", b"67890"]))
            .await
            .unwrap();
        assert_eq!(exact.size, 10);
    }

    #[tokio::test]
    async fn in_memory_store_keeps_files_by_workspace_and_hash() {
        round_trip(&Files::in_memory(1024)).await;
        refuses_too_large(&Files::in_memory(10)).await;
    }

    fn local(dir: &std::path::Path, max_mb: &str) -> Files {
        let dir = dir.to_str().unwrap().to_owned();
        let max_mb = max_mb.to_owned();
        Files::from_vars(move |name| match name {
            "AQUAMARINE_FILES_DIR" => Some(dir.clone()),
            "AQUAMARINE_ATTACHMENT_MAX_MB" => Some(max_mb.clone()),
            _ => None,
        })
        .unwrap()
    }

    #[tokio::test]
    async fn local_directory_keeps_files_on_disk() {
        let dir = std::env::temp_dir().join(format!("aquamarine-files-{}", Uuid::new_v4()));
        let files = local(&dir.join("nested"), "1");
        assert_eq!(files.max_bytes, 1024 * 1024);
        assert_eq!(files.workspace_bytes, 5 * 1024 * 1024 * 1024);
        round_trip(&files).await;

        let account = Uuid::new_v4();
        let upload = files.put(account, chunks(&[b"on disk"])).await.unwrap();
        files.promote(account, &upload).await.unwrap();
        let path = dir
            .join("nested")
            .join(account.to_string())
            .join(&upload.sha256);
        assert_eq!(std::fs::read(path).unwrap(), b"on disk");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn settings_are_checked_at_start() {
        let vars = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == name)
                    .map(|(_, v)| (*v).to_owned())
            }
        };
        let error = Files::from_vars(vars(&[("AQUAMARINE_ATTACHMENT_MAX_MB", "lots")]))
            .err()
            .unwrap();
        assert_eq!(error, "AQUAMARINE_ATTACHMENT_MAX_MB is not a number: lots");
        let error = Files::from_vars(vars(&[("AQUAMARINE_WORKSPACE_FILES_MB", "0")]))
            .err()
            .unwrap();
        assert_eq!(error, "AQUAMARINE_WORKSPACE_FILES_MB is not a number: 0");
        let error = Files::from_vars(vars(&[
            ("AQUAMARINE_S3_BUCKET", "notes"),
            ("AQUAMARINE_S3_ACCESS_KEY_ID", "key"),
        ]))
        .err()
        .unwrap();
        assert_eq!(error, "AQUAMARINE_S3_SECRET_ACCESS_KEY is not set");
    }

    // Without a crypto provider, reqwest panics on its first TLS client.
    #[tokio::test]
    async fn s3_store_answers_an_error_when_the_bucket_is_unreachable() {
        let files = Files::from_vars(|name| {
            Some(
                match name {
                    "AQUAMARINE_S3_BUCKET" => "notes",
                    "AQUAMARINE_S3_ENDPOINT" => "https://127.0.0.1:9",
                    "AQUAMARINE_S3_ACCESS_KEY_ID" => "key",
                    "AQUAMARINE_S3_SECRET_ACCESS_KEY" => "secret",
                    _ => return None,
                }
                .to_owned(),
            )
        })
        .unwrap();
        let found = files.store.head(&Files::key(Uuid::new_v4(), "abc")).await;
        assert!(found.is_err());
    }
}
