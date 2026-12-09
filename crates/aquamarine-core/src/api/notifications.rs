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
    /// What a notification's actions need, for the kinds that have any:
    /// `workflow_limited` names the workflow, the client and what the run
    /// could not reach.
    pub data: Option<serde_json::Value>,
    pub read_at: Option<String>,
    pub created_at: String,
}
