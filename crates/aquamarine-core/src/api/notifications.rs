//! /notifications.
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Notification {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: Option<String>,
    /// The app path the notification opens.
    pub path: Option<String>,
    pub read_at: Option<String>,
    pub created_at: String,
}

/// `PATCH /notifications/:id`. Without `read` the server marks it read.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct MarkRead {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read: Option<bool>,
}
