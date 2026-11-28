//! /collection_keys.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Hash)]
pub struct HeldKey {
    pub extension_id: String,
    pub collection: String,
    pub key_version: u32,
}
