//! `.aquamarine/index.json`: what the app last wrote to each note's file.
//! The earlier client wrote the same file, so its keys are kept.
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::files::INDEX;
use super::{Folder, FolderError};

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(super) struct Index {
    /// By page id.
    #[serde(default)]
    pub pages: BTreeMap<String, Entry>,
    /// The workspace the folder belongs to.
    #[serde(default)]
    pub account: Option<String>,
    /// The earlier client's task and section records, kept as they are.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub(super) struct Entry {
    pub path: String,
    /// [`hash`](super::files::hash) of the file as last written or read.
    pub hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub parent: Option<String>,
    /// Hash of the note body the file was last in step with. Indexes the
    /// earlier client wrote have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

impl Index {
    /// The folder's index, or an empty one when there is none, it cannot
    /// be read, or it belongs to another workspace.
    pub async fn read(folder: &impl Folder, account: &str) -> Result<Index, FolderError> {
        let found = folder
            .read(INDEX)
            .await?
            .and_then(|text| serde_json::from_str::<Index>(&text).ok())
            .filter(|index| index.account.as_deref() == Some(account));
        Ok(found.unwrap_or_else(|| Index {
            account: Some(account.to_string()),
            ..Index::default()
        }))
    }

    /// Writes the index when it differs from the folder's.
    pub async fn write(&self, folder: &impl Folder) -> Result<(), FolderError> {
        let text = serde_json::to_string(self).expect("an index serializes");
        if folder.read(INDEX).await?.as_deref() == Some(text.as_str()) {
            return Ok(());
        }
        folder.write(INDEX, &text).await
    }

    /// The id whose file is at `path`.
    pub fn at(&self, path: &str) -> Option<String> {
        self.pages
            .iter()
            .find(|(_, e)| e.path == path)
            .map(|(id, _)| id.clone())
    }
}

/// The workspace a folder belongs to, from its index, so a client can
/// refuse a folder another workspace uses.
pub async fn owner(folder: &impl Folder) -> Result<Option<String>, FolderError> {
    Ok(folder
        .read(INDEX)
        .await?
        .and_then(|text| serde_json::from_str::<Index>(&text).ok())
        .and_then(|index| index.account))
}
