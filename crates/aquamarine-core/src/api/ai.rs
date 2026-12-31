//! /ai: providers, MCP servers and web search.
use serde::{Deserialize, Serialize};

/// A model provider the person added. The key never leaves the server.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub base_url: Option<String>,
    /// The URL requests go to, from `kind` and `base_url`.
    pub endpoint: String,
    pub model: String,
    pub selected: bool,
    /// The member's device calls it, never the server.
    #[serde(default)]
    pub local: bool,
    pub key_set: bool,
    pub key_hint: Option<String>,
    pub created_at: String,
}

/// `POST /ai/providers/:id/test` and `POST /ai/web_search/test`: `ok`,
/// with the start of the model's reply or the result count, or the error
/// (422).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TestResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// One of the person's own MCP servers. Secrets never leave the server;
/// `header_set` and `oauth_client_secret_set` say whether they are set.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub url: String,
    /// The key of the listed service this is; left out for a custom URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
    pub enabled: bool,
    /// "none", "header" or "oauth".
    pub auth_kind: String,
    pub header_name: Option<String>,
    pub header_set: bool,
    pub oauth_client_id: Option<String>,
    pub oauth_client_secret_set: bool,
    pub status: String,
    pub last_error: Option<String>,
    pub tools: Vec<McpTool>,
    pub tools_refreshed_at: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct McpTool {
    pub name: String,
    pub description: Option<String>,
    pub read_only: Option<bool>,
    /// The assistant may call it.
    pub allowed: bool,
}

/// A service Settings lists, from `GET /ai/services`, with the person's
/// connection to it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Service {
    pub key: String,
    pub name: String,
    pub summary: String,
    /// Connecting needs the person's own app, as this server has none.
    pub needs_app: bool,
    /// What the person pastes to make their own app: Slack's manifest, or
    /// the redirect address for Gmail and GitHub; null for a service that
    /// needs no app.
    pub manifest: Option<String>,
    pub reads: Vec<ServiceReads>,
    /// What asks every time.
    pub asks: Vec<String>,
    /// The Slack team or GitHub username that is signed in to.
    pub account: Option<String>,
    /// Whether the GitHub App is installed on any repository; null while
    /// unknown and for every other service.
    pub installed: Option<bool>,
    /// Where on GitHub to install the app or choose its repositories.
    pub install_url: Option<String>,
    pub server: Option<McpServer>,
    /// What the service can do for the person in this workspace. Empty for a
    /// service without such jobs.
    #[serde(default)]
    pub jobs: Vec<ServiceJob>,
    /// The person signed in to it and hasn't chosen among `jobs` yet.
    #[serde(default)]
    pub offers_jobs: bool,
    /// Whether a run read something from it, told only while `offers_jobs`.
    #[serde(default)]
    pub was_read: bool,
}

/// A ready-made workflow over what a service tells.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ServiceJob {
    pub key: String,
    pub title: String,
    pub example: String,
    /// The labels of the `reads` it needs, which turning it on allows.
    pub reads: Vec<String>,
    pub on: bool,
    /// Null until it was turned on once.
    pub workflow_id: Option<String>,
}

/// `POST /ai/services/:key/jobs`: the first runs it started.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ServiceJobsSet {
    pub runs: Vec<ServiceJobRun>,
}

/// The first run of a job, with the error of one that couldn't start.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ServiceJobRun {
    pub job: String,
    pub run_id: String,
    pub error: Option<String>,
}

/// Tools that only read, allowed to run without asking or not together.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ServiceReads {
    pub label: String,
    pub tools: Vec<String>,
}

/// A 422 from `POST /ai/servers/:id/refresh`: the error, and the server
/// with it recorded.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RefreshFailed {
    pub error: String,
    pub server: McpServer,
}

/// `POST /ai/servers/:id/sign_in`: the OAuth page to open.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignIn {
    pub url: String,
}

/// The person's web search provider. The key never leaves the server.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WebSearch {
    pub kind: String,
    pub base_url: Option<String>,
    pub endpoint: String,
    pub key_set: bool,
    pub key_hint: Option<String>,
}

/// `GET /ai/settings` and `PATCH /ai/settings`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AiSettings {
    pub ai_enabled: bool,
    /// AI is on and a provider is selected.
    pub ready: bool,
    pub providers: Vec<Provider>,
    pub servers: Vec<McpServer>,
    pub web_search: Option<WebSearch>,
    /// What the user saved; empty when they saved nothing or cleared it, and
    /// then the assistant follows `ai_instructions_default`.
    pub ai_instructions: String,
    /// The instructions the assistant follows while `ai_instructions` is
    /// empty.
    #[serde(default)]
    pub ai_instructions_default: String,
    /// What the user wrote about themselves for the assistant; empty when
    /// they wrote nothing.
    #[serde(default)]
    pub ai_about_me: String,
    /// The decision model that labels note paragraphs: `system_one` or
    /// `cloudflare`.
    #[serde(default = "system_one")]
    pub decision_format: String,
    /// The endpoint the user set; null means the format's default.
    #[serde(default)]
    pub decision_base_url: Option<String>,
    /// The model the user set; null means the format's default.
    #[serde(default)]
    pub decision_model: Option<String>,
    /// The user saved a key for the decision model. The key itself is never
    /// answered.
    #[serde(default)]
    pub decision_key_set: bool,
    /// The kinds of trigger a workflow may have on this server.
    #[serde(default)]
    pub workflow_triggers: Vec<String>,
    /// The record kinds, actions and condition kinds a workflow's starts and
    /// conditions may name on this server.
    #[serde(default)]
    pub workflow_blocks: WorkflowBlocks,
    /// The member's workflow runs today that the daily run limit counts
    /// (reached a model, not started by the member), and the tokens all of
    /// today's workflow runs used, beside the limits in Settings.
    #[serde(default)]
    pub workflow_usage_today: WorkflowUsage,
}

/// `workflow_usage_today` of `GET /ai/settings`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct WorkflowUsage {
    pub runs: i64,
    pub tokens: i64,
    /// Some model call came back without token counts, so `tokens` is too low.
    pub unreported: bool,
}

/// `workflow_blocks` of `GET /ai/settings`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct WorkflowBlocks {
    pub records: Vec<WorkflowRecord>,
    /// The kinds of condition the server checks.
    pub conditions: Vec<WorkflowCondition>,
}

/// A kind of condition a workflow may have.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WorkflowCondition {
    /// As a condition's `kind` names it, such as `tag`.
    pub kind: String,
    /// `clock`, checked whatever started the workflow; `maker`, checked for
    /// each change; or `record`, checked for each changed record.
    pub group: String,
    /// The record kinds it is checked for; every kind for `maker`, none for
    /// `clock`.
    pub records: Vec<String>,
    /// It reads the record's title, so it is refused for a record kind whose
    /// collection is end-to-end encrypted.
    pub reads_text: bool,
    pub fields: Vec<WorkflowConditionField>,
}

/// A field a condition is sent with.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WorkflowConditionField {
    pub field: String,
    /// `time` (`HH:MM`), `days` (a list of `mon` to `sun`), `choice` (one of
    /// `values`), `number` (a whole number from `min` to `max`), `bool`,
    /// `text`, `tag` (a tag's name), `project` or `note` (an id).
    #[serde(rename = "type")]
    pub kind: String,
    pub optional: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<i64>,
}

/// A kind of record whose changes may start a workflow.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WorkflowRecord {
    /// As `changes.record_type` names it: `Task`, `CalendarEvent`, `Page`,
    /// or `ExtensionRecord` once per installed extension's collection.
    pub record: String,
    pub label: String,
    /// What may happen to it: `created`, `updated`, `deleted`, and
    /// `completed` for a task.
    pub actions: Vec<String>,
    /// It has tags, so an action may also be `tagged:` and a tag's name.
    #[serde(default)]
    pub tagged: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    /// The kind's collection is end-to-end encrypted in this workspace.
    pub sealed: bool,
    /// An extension collection's fields that `record_field` may test; none
    /// while it is end-to-end encrypted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<WorkflowRecordField>>,
}

/// A field of an extension collection's declared schema.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WorkflowRecordField {
    pub field: String,
    /// The schema's `title`, else the field's name.
    pub label: String,
    /// `text`, `number`, `bool` or `date`.
    #[serde(rename = "type")]
    pub kind: String,
}

fn system_one() -> String {
    "system_one".into()
}
