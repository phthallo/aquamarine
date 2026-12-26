//! /projects.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub color: String,
    /// The word quick capture files a task under this project by.
    pub keyword: Option<String>,
    pub other_names: Vec<String>,
    pub page_id: Option<String>,
    pub position: i64,
    pub archived_at: Option<String>,
    pub updated_at: String,
}
