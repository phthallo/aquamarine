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
