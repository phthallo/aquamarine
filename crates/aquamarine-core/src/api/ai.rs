//! /ai (runs, actions, providers, MCP servers, web search) and /ask.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// A tool call the assistant proposed or made.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Action {
    pub id: String,
    pub tool: String,
    pub summary: String,
    pub arguments: Map<String, Value>,
    /// "proposed", "applied", "rejected", "undone" or "failed".
    pub status: String,
    pub error: Option<String>,
    /// What the tool answered, in the tool's own shape.
    pub result: Value,
    /// Run on one of the person's own MCP servers, named by `server`.
    pub remote: bool,
    pub server: Option<String>,
    pub undoable: bool,
    pub applied_at: Option<String>,
    /// The MCP client that made it, for actions from outside the app.
    pub client: Option<String>,
    pub created_at: String,
}

/// `POST /ai/actions/:id/apply`. For an action that makes a calendar event
/// in a sealed collection, the event's ciphertext, made on the device.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ApplyAction {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sealed: Option<SealedRow>,
}

/// The ciphertext of a row an action makes, with the id it is bound to.
/// The collection is the action's, so this is not a
/// [`Sealed`](crate::sealed::Sealed) of one collection.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SealedRow {
    pub id: String,
    pub ciphertext: String,
    pub key_version: u32,
}

/// A 409 from `POST /ai/actions/:id/apply` when the action is no longer
/// proposed: the action as it is now.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ActionConflict {
    pub error: String,
    pub action: Action,
}

/// One prompt and the assistant's turn.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Run {
    pub id: String,
    pub conversation_id: String,
    pub prompt: String,
    pub reply: Option<String>,
    /// "running", "done", "waiting", "failed" or "expired".
    pub status: String,
    pub error: Option<String>,
    /// A question the assistant asks before it goes on.
    pub question: Option<Question>,
    /// The answer in display order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<Block>,
    pub actions: Vec<Action>,
    pub created_at: String,
}

/// One part of a run's answer. A client shows the `text` of a type it does
/// not know.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Block {
    Text {
        text: String,
    },
    Records {
        title: String,
        empty: Option<String>,
        items: Vec<RecordItem>,
    },
    Proposals,
    Question {
        text: String,
        options: Vec<String>,
    },
    Actions {
        items: Vec<NextStep>,
    },
    #[serde(other)]
    Unknown,
}

/// A task, event or note the assistant showed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RecordItem {
    /// "task", "event" or "note".
    pub kind: String,
    pub id: String,
    pub title: Option<String>,
    /// A task's scheduled time or due date, an event's start.
    pub when: Option<String>,
    pub all_day: bool,
    pub status: Option<String>,
}

/// A follow-up button: its label and the prompt it sends.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NextStep {
    pub label: String,
    pub prompt: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Question {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<String>>,
}

/// A conversation in `GET /ai/runs`: its first run, without actions.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Conversation {
    pub id: String,
    pub conversation_id: String,
    pub prompt: String,
    pub reply: Option<String>,
    pub status: String,
    pub error: Option<String>,
    pub question: Option<Question>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<Block>,
    pub created_at: String,
    /// How many runs the conversation has.
    pub runs: i64,
}

/// `POST /ai/runs` (202): answers the [`Run`], which goes on in the
/// background.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct NewRun {
    pub prompt: String,
    /// Continues this conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<RunContext>,
}

/// What the person is looking at, for the assistant.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct RunContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_ids: Option<Vec<String>>,
}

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
    pub key_set: bool,
    pub key_hint: Option<String>,
    pub created_at: String,
}

/// `POST /ai/providers` and `PATCH /ai/providers/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ProviderInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected: Option<bool>,
    /// Update only: removes the key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clear_key: Option<bool>,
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

/// `POST /ai/servers` and `PATCH /ai/servers/:id`. On update, a blank
/// `header_value` or `oauth_client_secret` keeps the one set.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct McpServerInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header_value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth_client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth_client_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_tools: Option<Vec<String>>,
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

/// `PATCH /ai/web_search`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct WebSearchInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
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
    /// Added to the assistant's system prompt; the default ones until the
    /// user saves their own.
    pub ai_instructions: String,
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
}

fn system_one() -> String {
    "system_one".into()
}

/// `PATCH /ai/settings`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AiSettingsInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_instructions: Option<String>,
    /// Blank means the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_format: Option<String>,
    /// Blank means the format's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_base_url: Option<String>,
    /// Blank means the format's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_model: Option<String>,
    /// A blank key keeps the saved one; `clear_decision_key` removes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clear_decision_key: Option<bool>,
}

/// `POST /ask`: a question answered from the workspace's notes.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AskRequest {
    pub question: String,
}

/// `POST /ask`: the answer, or (422) `error`, with the pages it drew on.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Answer {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub sources: Vec<Source>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Source {
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
}
