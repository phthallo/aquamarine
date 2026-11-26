//! /settings: devices and tokens, members, passkeys, tags, webhooks,
//! connections, Ask and import.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::keys::{CollectionGrant, HeldKey};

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

/// `POST /settings/devices`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct SessionInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Left out, the new token gets this token's scopes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// "device" (the default) or "extension".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_token: Option<KeyToken>,
}

/// A token that carries collection keys, made on a device that holds the
/// account key. The server keeps the private key encrypted under the
/// token's secret, which it never sees.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct KeyToken {
    pub secret_digest: String,
    pub public_key: String,
    pub encrypted_private_key: String,
    pub expires_at: Option<String>,
    pub certificate: String,
    pub signer_id: String,
    pub grants: Vec<CollectionGrant>,
}

/// `GET /settings/members`, and `POST /settings/invitations`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Members {
    pub members: Vec<Member>,
    pub invitations: Vec<Invitation>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Member {
    /// The membership id.
    pub id: String,
    /// "owner", "admin" or "member".
    pub role: String,
    pub user_id: String,
    pub created_at: String,
    pub name: String,
    pub email_address: String,
    pub you: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Invitation {
    pub id: String,
    pub email_address: String,
    pub created_at: String,
}

/// `POST /settings/invitations`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewInvitation {
    pub email_address: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Passkey {
    pub id: String,
    pub name: String,
    pub created_at: String,
}

/// `POST /settings/passkeys/options`: WebAuthn creation options for
/// `navigator.credentials.create`, and the token that names the challenge
/// when the credential is sent back.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct PasskeyOptions {
    pub challenge_token: String,
    #[serde(flatten)]
    pub options: Map<String, Value>,
}

/// `POST /settings/passkeys`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct NewPasskey {
    pub challenge_token: String,
    /// The WebAuthn credential as JSON.
    pub credential: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// `PATCH /settings/passkeys/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RenamePasskey {
    pub name: String,
}

/// A tag in settings, with how many records use it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TagUse {
    pub id: String,
    pub name: String,
    pub color: String,
    pub uses: i64,
}

/// `PATCH /settings/tags/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct TagInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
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

/// `POST /settings/webhooks` and `PATCH /settings/webhooks/:id`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct WebhookInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events: Option<Vec<String>>,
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
}

/// `POST /settings/connections`: starts connecting a provider.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Connect {
    pub provider: String,
}

/// `POST /settings/connections`: the provider's sign-in page.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Redirect {
    pub url: String,
}

/// `PATCH /settings/connections/:provider`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct ConnectionUpdate {
    pub settings: Map<String, Value>,
}

/// `GET /settings/ask` and `PATCH /settings/ask`. The key never leaves the
/// server; `key_hint` is its last four characters.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AskSettings {
    pub ai_enabled: bool,
    pub ai_model: Option<String>,
    pub key_set: bool,
    pub key_hint: Option<String>,
}

/// `PATCH /settings/ask`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct AskSettingsInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clear_key: Option<bool>,
}

/// `POST /settings/import`, a multipart upload of a vault zip (`vault`)
/// or Markdown files (`notes[]`): how many pages it made or changed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Imported {
    pub created: i64,
    pub updated: i64,
    pub skipped: i64,
}
