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
    /// Something still waits for the member, read or not: a workflow's
    /// changes to review, or the question about limited access.
    #[serde(default)]
    pub waits: bool,
    /// The changes a `workflow_review` waits for, by their action's id.
    #[serde(default)]
    pub change_ids: Vec<String>,
    pub read_at: Option<String>,
    pub created_at: String,
}
