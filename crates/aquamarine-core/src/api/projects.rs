//! /projects.
use serde::{Deserialize, Serialize};

use super::nullable;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub color: String,
    /// The word quick capture files a task under this project by.
    pub keyword: Option<String>,
    pub page_id: Option<String>,
    pub position: i64,
    pub archived_at: Option<String>,
    pub updated_at: String,
}

/// `POST /projects` and `PATCH /projects/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ProjectInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub keyword: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "nullable",
        skip_serializing_if = "Option::is_none"
    )]
    pub page_id: Option<Option<String>>,
}
