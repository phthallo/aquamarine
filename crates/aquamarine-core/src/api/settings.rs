//! /settings: devices and tokens, passkeys, tags, webhooks, connections and
//! Ask.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::keys::HeldKey;

/// A device or API token of the signed-in person (`GET /settings/devices`),
/// also sent as the key holders of `GET /collection_keys`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Session {
    pub id: String,
    /// "browser", "device" or "extension".
    pub kind: String,
    pub name: Option<String>,
    pub user_agent: Option<String>,
    pub ip_address: Option<String>,
    pub last_used_at: Option<String>,
    pub last_used_ip: Option<String>,
    pub created_at: String,
    pub expires_at: Option<String>,
    /// Null for full access.
    pub scopes: Option<Vec<String>>,
    pub extension_id: Option<String>,
    /// The device's key, or a key token's own key.
    pub public_key: Option<String>,
    /// For a token that carries keys: signed by `token_signer_id`, an
    /// identity key id.
    pub token_certificate: Option<String>,
    pub token_signer_id: Option<String>,
    pub current: bool,
    pub carries_keys: bool,
    /// The keys this session holds in the current workspace.
    pub collection_keys: Vec<HeldKey>,
    /// A token an MCP client may call `context_now` with; left out when off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub share_context: bool,
    /// For an outside agent, one made as a token or over OAuth: `level`
    /// ("none", "read", "suggest", "change", or "full" for a token without
    /// a scope list) and `areas`, the areas whose level differs from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access: Option<Value>,
    /// After how many days without use an outside agent's token is signed
    /// out, 0 for never; left out for a session this never applies to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_days: Option<i32>,
    /// What the member answered the agent's requests for more access, one for each
    /// area and project (`/agent_access`); left out where there is none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed: Vec<Value>,
}

/// `POST /settings/devices` (201): a new token. Only a token that does not
/// carry keys answers its `token`; one that does is built on the device
/// from its secret.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewSession {
    #[serde(flatten)]
    pub session: Session,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// `GET /settings/sign_in_methods`: the ways the signed-in person can sign
/// in on this server.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SignInMethodList {
    /// The account's address, which emailed codes go to.
    pub email_address: String,
    /// Whether this server sends emailed codes.
    pub email_codes: bool,
    pub passkeys: i64,
    pub github: LinkedProvider,
    pub google: LinkedProvider,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LinkedProvider {
    /// Whether this server has the provider's credentials.
    pub offered: bool,
    pub linked: bool,
    /// The GitHub login or the Google address, when linked.
    pub account: Option<String>,
    /// False when it is not linked, or disconnecting would leave no way to
    /// sign in.
    pub can_disconnect: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Passkey {
    pub id: String,
    pub name: String,
    pub created_at: String,
}

/// A tag in settings, with how many records use it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TagUse {
    pub id: String,
    pub name: String,
    pub color: String,
    pub uses: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Webhook {
    pub id: String,
    pub url: String,
    pub events: Vec<String>,
    pub enabled: bool,
    pub last_delivered_at: Option<String>,
    pub last_status: Option<i64>,
    pub created_at: String,
    /// Sent once, when the webhook is made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
}

/// An integration the server offers (`GET /settings/connections`), with
/// the workspace's connection to it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Connection {
    pub provider: String,
    pub name: String,
    pub summary: String,
    /// The server has the provider's OAuth credentials.
    pub configured: bool,
    pub settings: Vec<ConnectionSetting>,
    pub connection: Option<ConnectionState>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ConnectionSetting {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub default: Value,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ConnectionState {
    pub status: String,
    pub connected: bool,
    pub team_name: Option<String>,
    pub last_synced_at: Option<String>,
    pub last_error: Option<String>,
    /// Setting key to value.
    pub settings: Map<String, Value>,
    /// The signed-in member connected it and hasn't chosen yet what it does.
    #[serde(default)]
    pub offers_jobs: bool,
}

/// `POST /settings/connections`: the provider's sign-in page.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Redirect {
    pub url: String,
}

/// `GET /settings/ask`: whether the signed-in member has Use AI on, and
/// which of their own models answers questions on the Search page; `None`
/// when they have none set up.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AskSettings {
    pub ai_enabled: bool,
    pub answering: Option<AskModel>,
}

/// A member's model as `AskSettings` names it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AskModel {
    pub id: String,
    pub name: String,
    pub model: String,
}
