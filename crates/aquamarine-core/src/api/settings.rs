//! /settings: devices and tokens, members, passkeys, tags, webhooks,
//! connections, Ask and import.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::keys::{CollectionGrant, HeldKey};
use super::{Empty, NO_BODY};
use crate::store::{ApiError, Clock, Keys, Method, Storage, Store, Transport};

// Not here: `GET /settings/export` answers a zip or JSON file and
// `POST /settings/import` takes a multipart upload; `Transport` carries JSON
// text only. Preferences are a store write, `Write::Preferences`.
impl<S: Storage, T: Transport, K: Keys, C: Clock> Store<S, T, K, C> {
    /// Every session of the signed-in person; this one has `current`.
    pub async fn devices(&self) -> Result<Vec<Session>, ApiError> {
        self.request(Method::Get, "/settings/devices", &[], NO_BODY)
            .await
    }

    /// `POST /settings/devices`: a new token, answered only here.
    pub async fn create_device(&self, input: &SessionInput) -> Result<NewSession, ApiError> {
        self.request(Method::Post, "/settings/devices", &[], Some(input))
            .await
    }

    pub async fn delete_device(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/settings/devices/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    pub async fn webhooks(&self) -> Result<Vec<Webhook>, ApiError> {
        self.request(Method::Get, "/settings/webhooks", &[], NO_BODY)
            .await
    }

    /// The webhook's secret is answered only here.
    pub async fn create_webhook(&self, input: &WebhookInput) -> Result<Webhook, ApiError> {
        self.request(Method::Post, "/settings/webhooks", &[], Some(input))
            .await
    }

    pub async fn update_webhook(
        &self,
        id: &str,
        input: &WebhookInput,
    ) -> Result<Webhook, ApiError> {
        let path = format!("/settings/webhooks/{id}");
        self.request(Method::Patch, &path, &[], Some(input)).await
    }

    pub async fn delete_webhook(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/settings/webhooks/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    pub async fn members(&self) -> Result<Members, ApiError> {
        self.request(Method::Get, "/settings/members", &[], NO_BODY)
            .await
    }

    pub async fn remove_member(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/settings/members/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    /// `POST /settings/invitations`: an address with a profile joins at
    /// once, any other is emailed. Answers the members.
    pub async fn invite(&self, email_address: &str) -> Result<Members, ApiError> {
        let body = NewInvitation {
            email_address: email_address.into(),
        };
        self.request(Method::Post, "/settings/invitations", &[], Some(&body))
            .await
    }

    pub async fn delete_invitation(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/settings/invitations/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    pub async fn passkeys(&self) -> Result<Vec<Passkey>, ApiError> {
        self.request(Method::Get, "/settings/passkeys", &[], NO_BODY)
            .await
    }

    /// The WebAuthn creation options for registering a passkey.
    pub async fn passkey_options(&self) -> Result<PasskeyOptions, ApiError> {
        self.request(
            Method::Post,
            "/settings/passkeys/options",
            &[],
            Some(&Empty {}),
        )
        .await
    }

    /// `POST /settings/passkeys`: the authenticator's credential, with the
    /// options' `challenge_token`.
    pub async fn register_passkey(&self, passkey: &NewPasskey) -> Result<Passkey, ApiError> {
        self.request(Method::Post, "/settings/passkeys", &[], Some(passkey))
            .await
    }

    pub async fn rename_passkey(&self, id: &str, name: &str) -> Result<Passkey, ApiError> {
        let path = format!("/settings/passkeys/{id}");
        let body = RenamePasskey { name: name.into() };
        self.request(Method::Patch, &path, &[], Some(&body)).await
    }

    pub async fn delete_passkey(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/settings/passkeys/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    pub async fn ask_settings(&self) -> Result<AskSettings, ApiError> {
        self.request(Method::Get, "/settings/ask", &[], NO_BODY)
            .await
    }

    /// A blank key keeps the saved one; `clear_key` removes it.
    pub async fn update_ask_settings(
        &self,
        input: &AskSettingsInput,
    ) -> Result<AskSettings, ApiError> {
        self.request(Method::Patch, "/settings/ask", &[], Some(input))
            .await
    }

    /// Every tag with how many records use it.
    pub async fn tag_uses(&self) -> Result<Vec<TagUse>, ApiError> {
        self.request(Method::Get, "/settings/tags", &[], NO_BODY)
            .await
    }

    pub async fn update_tag(&self, id: &str, input: &TagInput) -> Result<TagUse, ApiError> {
        let path = format!("/settings/tags/{id}");
        self.request(Method::Patch, &path, &[], Some(input)).await
    }

    pub async fn delete_tag(&self, id: &str) -> Result<(), ApiError> {
        let path = format!("/settings/tags/{id}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }

    pub async fn connections(&self) -> Result<Vec<Connection>, ApiError> {
        self.request(Method::Get, "/settings/connections", &[], NO_BODY)
            .await
    }

    /// `POST /settings/connections`: the page that starts the provider's
    /// OAuth flow, to open in the browser.
    pub async fn connect(&self, provider: &str) -> Result<Redirect, ApiError> {
        let body = Connect {
            provider: provider.into(),
        };
        self.request(Method::Post, "/settings/connections", &[], Some(&body))
            .await
    }

    pub async fn update_connection(
        &self,
        provider: &str,
        update: &ConnectionUpdate,
    ) -> Result<Connection, ApiError> {
        let path = format!("/settings/connections/{provider}");
        self.request(Method::Patch, &path, &[], Some(update)).await
    }

    /// Starts a sync with the provider (202); it runs on the server.
    pub async fn sync_connection(&self, provider: &str) -> Result<(), ApiError> {
        let path = format!("/settings/connections/{provider}/sync");
        self.request_unread(Method::Post, &path, Some(&Empty {}))
            .await
    }

    pub async fn disconnect(&self, provider: &str) -> Result<(), ApiError> {
        let path = format!("/settings/connections/{provider}");
        self.request_unread(Method::Delete, &path, NO_BODY).await
    }
}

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
