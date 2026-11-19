//! /ai (runs, actions, providers, MCP servers, web search) and /ask.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{Empty, NO_BODY};
use crate::sealed::EventText;
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

/// The tool whose action makes a calendar event, sealed on the device while
/// the workspace encrypts its calendar.
const EVENTS_CREATE: &str = "events_create";

impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    pub async fn ai_settings(&self) -> Result<AiSettings, ApiError> {
        self.request(Method::Get, "/ai/settings", &[], NO_BODY)
            .await
    }

    pub async fn update_ai_settings(
        &self,
        input: &AiSettingsInput,
    ) -> Result<AiSettings, ApiError> {
        self.request(Method::Patch, "/ai/settings", &[], Some(input))
            .await
    }

    pub async fn ai_providers(&self) -> Result<Vec<Provider>, ApiError> {
        self.request(Method::Get, "/ai/providers", &[], NO_BODY)
            .await
    }

    pub async fn create_ai_provider(&self, input: &ProviderInput) -> Result<Provider, ApiError> {
        self.request(Method::Post, "/ai/providers", &[], Some(input))
            .await
    }

    /// A blank `api_key` keeps the saved one; `clear_key` removes it.
    pub async fn update_ai_provider(
        &self,
        id: &str,
        input: &ProviderInput,
    ) -> Result<Provider, ApiError> {
        let path = format!("/ai/providers/{id}");
        self.request(Method::Patch, &path, &[], Some(input)).await
    }

    pub async fn delete_ai_provider(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/ai/providers/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    /// `POST /ai/providers/:id/test`: a failed test is a result with `ok`
    /// false, not an error.
    pub async fn test_ai_provider(&self, id: &str) -> Result<TestResult, ApiError> {
        let path = format!("/ai/providers/{id}/test");
        self.tested(&path).await
    }

    pub async fn save_web_search(&self, input: &WebSearchInput) -> Result<WebSearch, ApiError> {
        self.request(Method::Patch, "/ai/web_search", &[], Some(input))
            .await
    }

    pub async fn delete_web_search(&self) -> Result<(), ApiError> {
        self.request_unread(Method::Delete, "/ai/web_search", NO_BODY)
            .await
    }

    /// As [`test_ai_provider`](Self::test_ai_provider).
    pub async fn test_web_search(&self) -> Result<TestResult, ApiError> {
        self.tested("/ai/web_search/test").await
    }

    async fn tested(&self, path: &str) -> Result<TestResult, ApiError> {
        self.request_or(Method::Post, path, &[], Some(&Empty {}), 422)
            .await
            .map(|answer| answer.unwrap_or_else(|failed| failed))
    }

    pub async fn mcp_servers(&self) -> Result<Vec<McpServer>, ApiError> {
        self.request(Method::Get, "/ai/servers", &[], NO_BODY).await
    }

    pub async fn create_mcp_server(&self, input: &McpServerInput) -> Result<McpServer, ApiError> {
        self.request(Method::Post, "/ai/servers", &[], Some(input))
            .await
    }

    pub async fn update_mcp_server(
        &self,
        id: &str,
        input: &McpServerInput,
    ) -> Result<McpServer, ApiError> {
        let path = format!("/ai/servers/{id}");
        self.request(Method::Patch, &path, &[], Some(input)).await
    }

    pub async fn delete_mcp_server(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/ai/servers/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    /// Connects and lists the server's tools again. A failed connection
    /// (422) answers the error with the server as it recorded it.
    pub async fn refresh_mcp_server(
        &self,
        id: &str,
    ) -> Result<Result<McpServer, RefreshFailed>, ApiError> {
        let path = format!("/ai/servers/{id}/refresh");
        self.request_or(Method::Post, &path, &[], Some(&Empty {}), 422)
            .await
    }

    /// The OAuth page to open in the browser.
    pub async fn mcp_server_sign_in(&self, id: &str) -> Result<SignIn, ApiError> {
        let path = format!("/ai/servers/{id}/sign_in");
        self.request(Method::Post, &path, &[], Some(&Empty {}))
            .await
    }

    /// `POST /ai/runs`: the run comes back "running"; poll it with
    /// [`ai_run`](Self::ai_run).
    pub async fn start_ai_run(&self, run: &NewRun) -> Result<Run, ApiError> {
        self.request(Method::Post, "/ai/runs", &[], Some(run)).await
    }

    pub async fn ai_run(&self, id: &str) -> Result<Run, ApiError> {
        let path = format!("/ai/runs/{id}");
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    pub async fn ai_conversations(&self) -> Result<Vec<Conversation>, ApiError> {
        self.request(Method::Get, "/ai/runs", &[], NO_BODY).await
    }

    /// Every run of the conversation `id` belongs to.
    pub async fn ai_conversation(&self, id: &str) -> Result<Vec<Run>, ApiError> {
        let path = format!("/ai/runs/{id}/conversation");
        self.request(Method::Get, &path, &[], NO_BODY).await
    }

    pub async fn delete_ai_conversation(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/ai/runs/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    /// `GET /ai/actions`: what MCP clients changed, newest first.
    pub async fn ai_actions(&self) -> Result<Vec<Action>, ApiError> {
        self.request(Method::Get, "/ai/actions", &[], NO_BODY).await
    }

    /// `POST /ai/actions/:id/apply`. A proposed event on an encrypted
    /// calendar is sealed here under an id this device picks, so the
    /// server never sees its text. An action no longer proposed is refused
    /// (409) with the action as it is now.
    pub async fn apply_ai_action(
        &self,
        action: &Action,
    ) -> Result<Result<Action, ActionConflict>, ApiError> {
        let sealed = if action.tool == EVENTS_CREATE {
            self.seal_new_event(&proposed_event(&action.arguments))?
        } else {
            None
        };
        let path = format!("/ai/actions/{}/apply", action.id);
        self.request_or(Method::Post, &path, &[], Some(&ApplyAction { sealed }), 409)
            .await
    }

    pub async fn reject_ai_action(
        &self,
        id: &str,
    ) -> Result<Result<Action, ActionConflict>, ApiError> {
        self.ai_action(id, "reject").await
    }

    pub async fn undo_ai_action(
        &self,
        id: &str,
    ) -> Result<Result<Action, ActionConflict>, ApiError> {
        self.ai_action(id, "undo").await
    }

    async fn ai_action(
        &self,
        id: &str,
        verb: &str,
    ) -> Result<Result<Action, ActionConflict>, ApiError> {
        let path = format!("/ai/actions/{id}/{verb}");
        self.request_or(Method::Post, &path, &[], Some(&Empty {}), 409)
            .await
    }

    /// `POST /ask`: a question answered from the workspace's notes. A
    /// question it could not answer is an [`Answer`] with `error` set.
    pub async fn ask(&self, question: &str) -> Result<Answer, ApiError> {
        let body = AskRequest {
            question: question.into(),
        };
        self.request_or(Method::Post, "/ask", &[], Some(&body), 422)
            .await
            .map(|answer| answer.unwrap_or_else(|failed| failed))
    }
}

// The text fields of an events_create action's arguments; refs may come as
// a list or joined with commas.
fn proposed_event(arguments: &Map<String, Value>) -> EventText {
    let text = |name: &str| {
        arguments
            .get(name)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let record_refs = match arguments.get("record_refs") {
        Some(Value::Array(refs)) => refs
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(refs)) if !refs.is_empty() => {
            refs.split(',').map(str::to_string).collect()
        }
        _ => Vec::new(),
    };
    EventText {
        title: text("title"),
        location: text("location"),
        meeting_url: text("meeting_url"),
        description: text("description"),
        record_refs: Some(record_refs),
    }
}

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
