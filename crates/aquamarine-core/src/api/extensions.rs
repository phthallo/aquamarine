//! /extensions: installs, records, files, and moving a collection to a new
//! key (`/extensions/:id/encryption/:collection`).
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::NO_BODY;
use super::keys::CollectionGrant;
use crate::sealed::{EventText, PageText, Sealed};
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

// Sealed extension records are sealed and opened by the extension host;
// these calls carry their ciphertext as given.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    pub async fn extensions(&self) -> Result<Vec<ExtensionInstall>, ApiError> {
        self.request(Method::Get, "/extensions", &[], NO_BODY).await
    }

    /// `PUT /extensions/:id`: installs or updates an extension.
    pub async fn install_extension(
        &self,
        id: &str,
        install: &InstallRequest,
    ) -> Result<ExtensionInstall, ApiError> {
        let path = format!("/extensions/{id}");
        self.request(Method::Put, &path, &[], Some(install)).await
    }

    pub async fn uninstall_extension(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/extensions/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    /// `PUT /extensions/:id/encryption/:collection`: moves a collection to
    /// a new key; `aquamarine` for pages and calendar events.
    pub async fn move_collection_key(
        &self,
        extension_id: &str,
        collection: &str,
        update: &EncryptionUpdate,
    ) -> Result<ExtensionInstall, ApiError> {
        let path = format!("/extensions/{extension_id}/encryption/{collection}");
        self.request(Method::Put, &path, &[], Some(update)).await
    }

    /// Up to 500 pages from `offset`, as a move to a new key reads them.
    pub async fn page_core_records(
        &self,
        offset: usize,
    ) -> Result<Vec<CoreRecord<PageText>>, ApiError> {
        self.core_records("pages", offset).await
    }

    /// Up to 500 of the app's calendar events from `offset`.
    pub async fn event_core_records(
        &self,
        offset: usize,
    ) -> Result<Vec<CoreRecord<EventText>>, ApiError> {
        self.core_records("calendar_events", offset).await
    }

    async fn core_records<R: serde::de::DeserializeOwned>(
        &self,
        collection: &str,
        offset: usize,
    ) -> Result<Vec<R>, ApiError> {
        let path = format!("/extensions/aquamarine/encryption/{collection}/records");
        let offset = offset.to_string();
        self.request(Method::Get, &path, &[("offset", &offset)], NO_BODY)
            .await
    }

    pub async fn extension_records(
        &self,
        extension_id: &str,
        collection: &str,
        query: &RecordQuery,
    ) -> Result<Vec<ExtensionRecord>, ApiError> {
        let path = records_path(extension_id, collection);
        let filter = query
            .filter
            .as_ref()
            .map(|f| Value::Object(f.clone()).to_string());
        let ids = query.ids.as_ref().map(|ids| ids.join(","));
        let limit = query.limit.map(|n| n.to_string());
        let offset = query.offset.map(|n| n.to_string());
        let pairs = super::optional(&[
            ("query", query.query.as_deref()),
            ("filter", filter.as_deref()),
            ("ids", ids.as_deref()),
            ("tag", query.tag.as_deref()),
            ("limit", limit.as_deref()),
            ("offset", offset.as_deref()),
        ]);
        self.request(Method::Get, &path, &pairs, NO_BODY).await
    }

    /// `GET .../records?stamps=1`.
    pub async fn record_stamps(
        &self,
        extension_id: &str,
        collection: &str,
    ) -> Result<Vec<RecordStamp>, ApiError> {
        let path = records_path(extension_id, collection);
        self.request(Method::Get, &path, &[("stamps", "1")], NO_BODY)
            .await
    }

    pub async fn extension_record(
        &self,
        extension_id: &str,
        collection: &str,
        id: &str,
    ) -> Result<ExtensionRecord, ApiError> {
        let path = format!("{}/{id}", records_path(extension_id, collection));
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    pub async fn create_extension_record(
        &self,
        extension_id: &str,
        collection: &str,
        input: &RecordInput,
    ) -> Result<ExtensionRecord, ApiError> {
        let path = records_path(extension_id, collection);
        self.request(Method::Post, &path, &[], Some(input)).await
    }

    pub async fn update_extension_record(
        &self,
        extension_id: &str,
        collection: &str,
        id: &str,
        input: &RecordInput,
    ) -> Result<ExtensionRecord, ApiError> {
        let path = format!("{}/{id}", records_path(extension_id, collection));
        self.request(Method::Patch, &path, &[], Some(input)).await
    }

    pub async fn delete_extension_record(
        &self,
        extension_id: &str,
        collection: &str,
        id: &str,
    ) -> Result<(), ApiError> {
        let path = format!("{}/{id}", records_path(extension_id, collection));
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    pub async fn create_extension_file(
        &self,
        extension_id: &str,
        file: &NewFile,
    ) -> Result<ExtensionFile, ApiError> {
        let path = format!("/extensions/{extension_id}/files");
        self.request(Method::Post, &path, &[], Some(file)).await
    }

    pub async fn extension_file(
        &self,
        extension_id: &str,
        id: &str,
    ) -> Result<ExtensionFile, ApiError> {
        let path = format!("/extensions/{extension_id}/files/{id}");
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    pub async fn delete_extension_file(
        &self,
        extension_id: &str,
        id: &str,
    ) -> Result<(), ApiError> {
        let path = format!("/extensions/{extension_id}/files/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }
}

fn records_path(extension_id: &str, collection: &str) -> String {
    format!("/extensions/{extension_id}/records/{collection}")
}

/// `GET /extensions/:id/records/:collection`. With `ids` only those
/// records come; a sealed collection takes no `query` or `filter`, as it
/// is searched on the device.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct RecordQuery {
    pub query: Option<String>,
    /// Field name to value.
    pub filter: Option<Map<String, Value>>,
    pub ids: Option<Vec<String>>,
    /// Only records with the tag of this name; sealed collections take it.
    pub tag: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

/// An installed extension (`GET /extensions`, `PUT /extensions/:id`), or
/// the app's own (`aquamarine`) after its pages or events move to a new key.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ExtensionInstall {
    pub extension_id: String,
    pub name: String,
    pub version: String,
    pub updated_at: String,
    /// Collection name to the key version its records are sealed with.
    pub encrypted_collections: BTreeMap<String, u32>,
    pub collections: Vec<String>,
    /// Tool names.
    pub tools: Vec<String>,
}

/// `PUT /extensions/:id`: installs or updates an extension.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct InstallRequest {
    pub name: String,
    pub version: String,
    /// Collection name to its declaration: a description and a JSON Schema.
    pub collections: Map<String, Value>,
    /// Tool declarations, each with at least a `name`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<Value>>,
}

/// A record of an extension's collection. The server opens a sealed record
/// for a token that carries its key and answers `data`; otherwise it
/// answers the ciphertext.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ExtensionRecord {
    pub id: String,
    pub extension_id: String,
    pub collection: String,
    pub created_at: String,
    pub updated_at: String,
    /// The workspace tags it carries, shared with pages and tasks and never
    /// sealed.
    pub tags: Vec<String>,
    #[serde(flatten)]
    pub content: RecordContent,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub enum RecordContent {
    Sealed {
        ciphertext: String,
        key_version: u32,
    },
    Plain {
        data: Map<String, Value>,
    },
}

/// `POST .../records` and `PATCH .../records/:id`. A sealed record is
/// encrypted with its id in the associated data, so a new one sends the id.
/// `tags`, when given, replaces the record's tags.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub enum RecordInput {
    Sealed {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        ciphertext: String,
        key_version: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tags: Option<Vec<String>>,
    },
    Plain {
        data: Map<String, Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tags: Option<Vec<String>>,
    },
}

/// `GET .../records?stamps=1`: every record's id and when it last changed,
/// so a device re-reads only what changed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RecordStamp {
    pub id: String,
    pub updated_at: String,
}

/// An extension's encrypted file. `ciphertext` is left out of the answer to
/// `POST .../files`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ExtensionFile {
    pub id: String,
    pub byte_size: i64,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ciphertext: Option<String>,
}

/// `POST /extensions/:id/files`. The id is made on the device, which
/// encrypts the file with it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewFile {
    pub id: String,
    pub ciphertext: String,
}

/// A page or the app's calendar event as
/// `GET /extensions/aquamarine/encryption/:collection/records` sends it to a
/// device that moves the collection to a new key: the sealed fields as
/// `data` while plain, else the ciphertext.
#[derive(Serialize, Deserialize, Clone)]
#[serde(bound = "")]
pub struct CoreRecord<T> {
    pub id: String,
    pub updated_at: String,
    #[serde(flatten)]
    pub content: CoreContent<T>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(untagged, bound = "")]
pub enum CoreContent<T> {
    Sealed {
        #[serde(flatten)]
        sealed: Sealed<T>,
        /// Fields that joined the sealed ones after the row was sealed (a
        /// page's title), still plain, to fold into the new ciphertext.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        data: Option<Map<String, Value>>,
    },
    Plain {
        data: Map<String, Value>,
    },
}

/// `PUT /extensions/:id/encryption/:collection`: every record of the
/// collection under key `key_version`, and the key wrapped for everyone
/// who keeps access. Answers the [`ExtensionInstall`].
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct EncryptionUpdate {
    /// One more than the collection's current version.
    pub key_version: u32,
    pub records: Vec<Reencrypted>,
    pub grants: Vec<CollectionGrant>,
    /// Tokens that lose access; their sessions end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoke_session_ids: Option<Vec<String>>,
}

/// A record under the new key. The server refuses the whole update (409)
/// when `updated_at` is not the record's own, as another device changed it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Reencrypted {
    pub id: String,
    pub updated_at: String,
    pub ciphertext: String,
}
