//! `/ai/servers` (`Api::V1::Ai::ServersController`): a user's own
//! third-party MCP servers. Secrets (the header value, an OAuth client
//! secret, tokens) are write-only: the answer says whether they are set.
use std::collections::HashSet;
use std::sync::OnceLock;

use aquamarine_core::api::ai::{self as api, McpServer, RefreshFailed, SignIn};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::catalog::{self, Service};
use super::mcp::{self, Client, Failure};
use super::{
    decrypt, github, http_config, internal, left_off, mail, oauth, origins, require_ai_enabled,
    service_jobs, set_secret, settings, sources, text_param,
};
use crate::auth::{Controller, Ctx, Rule};
use crate::outbound::{self, Uri};
use crate::params::{self, Params, Patch};
use crate::{ApiError, AppState, encryption, site, time, verifier};

/// The secrets a server write sends.
#[derive(Deserialize, Default)]
#[serde(default)]
struct SecretsPatch {
    #[serde(deserialize_with = "super::scalar")]
    header_value: Option<Value>,
    #[serde(deserialize_with = "super::scalar")]
    oauth_client_secret: Option<Value>,
}

/// What a server write may set, besides its secrets; nulls among the
/// allowed tools are dropped.
#[derive(Deserialize, Default)]
#[serde(default)]
struct ServerPatch {
    name: Patch<String>,
    url: Patch<String>,
    auth_kind: Patch<String>,
    header_name: Patch<String>,
    oauth_client_id: Patch<String>,
    enabled: Patch<bool>,
    allowed_tools: Option<Vec<Option<Value>>>,
}

pub struct ServersController;

impl Controller for ServersController {
    const PATH: &'static str = "ai/servers";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/servers", get(index).post(create))
        .route(
            "/ai/servers/{id}",
            patch(update).put(update).delete(destroy),
        )
        .route("/ai/services", get(services))
        .route("/ai/services/{key}/jobs", post(service_jobs::set))
        .route("/ai/servers/{id}/refresh", post(refresh))
        .route("/ai/servers/{id}/sign_in", post(sign_in))
}

const ONLY_READS: &str = "Allowed tools can only name tools that read";
const AUTH_KINDS: &[&str] = &["none", "header", "oauth"];
/// `RemoteMcpServer::TOOL_LIMIT`.
const TOOL_LIMIT: usize = 100;

const COLUMNS: &str = "id, name, url, preset, enabled, auth_kind, header_name, header_value, \
                       oauth_client_id, oauth_client_secret, oauth_tokens, \
                       oauth_client_information, account, tools, allowed_tools, offers_jobs";

/// A server as stored, or as a request left it before validation. Holds
/// clear secrets, so it has no `Debug`.
#[derive(Clone)]
pub(super) struct Stored {
    pub(super) id: Uuid,
    name: Option<String>,
    url: String,
    /// The key of the listed service this is, `None` for a custom URL.
    preset: Option<String>,
    pub(super) enabled: bool,
    auth_kind: Option<String>,
    header_name: Option<String>,
    header_value: Option<String>,
    oauth_client_id: Option<String>,
    oauth_client_secret: Option<String>,
    oauth_tokens: Option<String>,
    /// Clear, as `OauthStorage` reads it.
    oauth_client_information: Option<String>,
    /// What `github::account` answered.
    account: Option<Value>,
    pub(super) tools: Value,
    allowed_tools: Value,
    /// Its page asks which jobs to turn on (`service_jobs`).
    offers_jobs: bool,
}

impl Stored {
    /// `slug`: a short prefix that keeps this server's tool names apart.
    pub(super) fn slug(&self) -> String {
        slug(self.name(), self.id)
    }

    /// `allowed_tool?`. A tool allowed before it was known to message people
    /// asks all the same.
    pub(super) fn allowed_tool(&self, name: &Value) -> bool {
        self.allowed_tools
            .as_array()
            .is_some_and(|names| names.contains(name))
            && !self.always_asks(name.as_str().unwrap_or(""))
    }

    /// `catalog::always_asks` for a tool of this server.
    pub(super) fn always_asks(&self, name: &str) -> bool {
        catalog::always_asks(self.preset.as_deref(), &self.url, name)
    }

    fn from(row: &PgRow) -> Result<Self, ApiError> {
        Ok(Self {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            url: row.try_get("url")?,
            preset: row.try_get("preset")?,
            enabled: row.try_get("enabled")?,
            auth_kind: row.try_get("auth_kind")?,
            header_name: row.try_get("header_name")?,
            header_value: decrypt(row.try_get("header_value")?)?,
            oauth_client_id: row.try_get("oauth_client_id")?,
            oauth_client_secret: decrypt(row.try_get("oauth_client_secret")?)?,
            oauth_tokens: decrypt(row.try_get("oauth_tokens")?)?,
            oauth_client_information: decrypt(row.try_get("oauth_client_information")?)?,
            account: row.try_get("account")?,
            tools: row.try_get("tools")?,
            allowed_tools: row.try_get("allowed_tools")?,
            offers_jobs: row.try_get("offers_jobs")?,
        })
    }

    pub(super) fn name(&self) -> &str {
        self.name.as_deref().unwrap_or("")
    }

    pub(super) fn url(&self) -> &str {
        &self.url
    }

    /// Whether `error`, from `call_tool`, says that no call was made because
    /// the member has to sign in.
    pub(super) fn signed_out(&self, error: &str) -> bool {
        error == format!("Sign in to {} first.", self.name())
            || error == format!("{} needs you to sign in again.", self.name())
    }

    /// What `call_tool` answers when the server refuses the call with a 401
    /// or 403 that no new token helps with.
    pub(super) fn denied(&self) -> String {
        let name = self.name();
        match self.auth_kind() {
            "oauth" => mail::no_permission(name),
            "header" => format!("{name} refused its key."),
            _ => format!("{name} refused access."),
        }
    }

    pub(super) fn host(&self) -> String {
        super::providers::url_host(&self.url)
    }

    pub(super) fn service(&self) -> Option<&'static Service> {
        catalog::service(self.preset.as_deref()?)
    }

    /// The listed service this server's calls reach, also when it was added
    /// by that service's address.
    pub(super) fn reached(&self) -> Option<&'static Service> {
        catalog::reached(self.preset.as_deref(), &self.url)
    }

    /// The entry of the tool `name` when this is a listed service that may
    /// offer to always allow it.
    pub(super) fn offers(&self, name: &str) -> Option<&'static catalog::Offered> {
        self.service()?.offers(name)
    }

    /// Whether the member accepted the offer to always allow `name`. A tool
    /// that can be offered gets into `allowed_tools` in no other way.
    pub(super) fn always_allowed(&self, name: &str) -> bool {
        self.offers(name).is_some()
            && self
                .allowed_tools
                .as_array()
                .is_some_and(|names| names.iter().any(|allowed| allowed == name))
    }

    /// Whether `name` may be among `allowed_tools`. For a listed service only
    /// a tool listed as one that reads, or one allowed by an offer, whatever
    /// the service itself says about its tools. For a server added by its address
    /// any tool but one that may message people.
    fn may_allow(&self, name: &Value) -> bool {
        match self.preset {
            None => !self.always_asks(name.as_str().unwrap_or("")),
            Some(_) => name
                .as_str()
                .is_some_and(|name| self.only_reads(name) || self.offers(name).is_some()),
        }
    }

    /// Whether this is a listed service and `name` a tool listed as one that
    /// only reads.
    pub(super) fn only_reads(&self, name: &str) -> bool {
        self.service().is_some_and(|s| s.only_reads(name))
    }

    /// What a run is told when it calls a listed read the member has not
    /// allowed, or `None` for any other tool.
    pub(super) fn read_is_off(&self, name: &str) -> Option<String> {
        let service = self.service()?;
        let switch = service.read_switch(name)?;
        let service = service.name;
        Some(format!(
            "Not done: \"{switch}\" is off for {service}. Tell the person that they can turn it on under \
             \"Allowed without asking\" in Settings › Integrations › {service}."
        ))
    }

    /// The GitHub username, or the team a Slack sign-in answered with.
    pub(super) fn account(&self) -> Option<String> {
        if let Some(name) = self.account.as_ref().and_then(|a| a["name"].as_str()) {
            return Some(name.to_string());
        }
        let tokens: Value = serde_json::from_str(self.oauth_tokens.as_deref()?).ok()?;
        tokens["team"]["name"].as_str().map(str::to_string)
    }

    /// The member's own app, which needs both its id and its secret.
    fn app_problem(&self, service: &Service) -> Option<String> {
        let present = |value: &Option<String>| value.as_deref().is_some_and(|v| !params::blank(v));
        match (
            present(&self.oauth_client_id),
            present(&self.oauth_client_secret),
        ) {
            (true, true) => None,
            (true, false) => Some("Client secret can't be blank".into()),
            (false, true) => Some("Client id can't be blank".into()),
            (false, false) if service.app() && !service.server_app() => {
                Some(format!("{} is not set up on this server", service.name))
            }
            (false, false) => None,
        }
    }

    fn auth_kind(&self) -> &str {
        self.auth_kind.as_deref().unwrap_or("")
    }

    /// `server_params` assigned, then `before_validation`. The caller
    /// decides about the two secrets.
    fn assign(&mut self, params: &Params) -> Result<(), ApiError> {
        let p: ServerPatch = params.parse()?;
        p.name.set(&mut self.name);
        p.auth_kind.set(&mut self.auth_kind);
        p.header_name.set(&mut self.header_name);
        p.oauth_client_id.set(&mut self.oauth_client_id);
        if let Some(url) = p.url.sent() {
            self.url = url.unwrap_or_default();
        }
        self.url = params::strip(&self.url).to_string();
        // A null changes nothing: the column cannot hold one.
        if let Some(Some(enabled)) = p.enabled.sent() {
            self.enabled = enabled;
        }
        if let Some(allowed) = p.allowed_tools {
            let by_offer = |name: &str| self.offers(name).is_some() && !self.always_allowed(name);
            let mut names = allowed.iter().flatten().filter_map(Value::as_str);
            if names.any(by_offer) {
                return Err(params::invalid(&[ONLY_READS.into()]));
            }
            self.allowed_tools = json!(allowed.into_iter().flatten().collect::<Vec<_>>());
        }
        Ok(())
    }

    /// `RemoteMcpServer`'s validations, in the order Rails runs them.
    async fn validate(&self) -> Result<(), ApiError> {
        let mut errors = Vec::new();
        let name = self.name.as_deref().unwrap_or("");
        if params::blank(name) {
            errors.push("Name can't be blank".to_string());
        }
        if name.chars().count() > 80 {
            errors.push("Name is too long (maximum is 80 characters)".to_string());
        }
        if params::blank(&self.url) {
            errors.push("Url can't be blank".to_string());
        }
        if self.url.chars().count() > 500 {
            errors.push("Url is too long (maximum is 500 characters)".to_string());
        }
        if !AUTH_KINDS.contains(&self.auth_kind()) {
            errors.push("Auth kind is not included in the list".to_string());
        }
        if self.auth_kind() == "header" {
            let header_name = self.header_name.as_deref().unwrap_or("");
            let well_formed = (1..=64).contains(&header_name.len())
                && header_name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-');
            if !well_formed {
                errors.push("Header name is invalid".to_string());
            }
            let value = self.header_value.as_deref().unwrap_or("");
            if params::blank(value) {
                errors.push("Header value can't be blank".to_string());
            }
            if value.chars().count() > 4_000 {
                errors.push("Header value is too long (maximum is 4000 characters)".to_string());
            }
        }
        if self
            .oauth_client_id
            .as_deref()
            .is_some_and(|id| id.chars().count() > 300)
        {
            errors.push("Oauth client is too long (maximum is 300 characters)".to_string());
        }
        if self.preset.is_none() {
            let url = self.url.clone();
            let problem = tokio::task::spawn_blocking(move || outbound::problem(&url))
                .await
                .map_err(|_| internal("the URL check panicked"))?;
            if let Some(problem) = problem {
                errors.push(format!("Url {problem}"));
            }
            if let Some(service) = self.reached().filter(|s| !s.own.is_empty()) {
                errors.push(format!("Connect {} from Integrations", service.name));
            }
        }
        if let Some(service) = self.service() {
            errors.extend(self.app_problem(service));
        }
        let names = tool_names(&self.tools);
        let allowed = self.allowed_tools.as_array();
        if !allowed.is_some_and(|allowed| allowed.iter().all(|name| names.contains(&name))) {
            errors.push("Allowed tools can only name tools this server lists".to_string());
        } else if !allowed.is_some_and(|allowed| allowed.iter().all(|name| self.may_allow(name))) {
            errors.push(ONLY_READS.to_string());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// `oauth_client_information` as `reset_oauth` writes it, encrypted.
    fn client_information(&self) -> Result<Option<String>, ApiError> {
        // `catalog` reads a service's client where it is set.
        if self.preset.is_some() {
            return Ok(None);
        }
        let Some(id) = self
            .oauth_client_id
            .as_deref()
            .filter(|id| !params::blank(id))
        else {
            return Ok(None);
        };
        let mut info = json!({ "client_id": id });
        if let Some(secret) = self
            .oauth_client_secret
            .as_deref()
            .filter(|s| !params::blank(s))
        {
            info["client_secret"] = json!(secret);
        }
        Ok(Some(encryption::encrypt(&info.to_string())?))
    }

    /// `authorized?`.
    pub(super) fn authorized(&self) -> bool {
        self.auth_kind() != "oauth" || self.access_token().is_some()
    }

    fn access_token(&self) -> Option<String> {
        self.token("access_token")
    }

    fn token(&self, key: &str) -> Option<String> {
        let tokens: Value = serde_json::from_str(self.oauth_tokens.as_deref()?).ok()?;
        let token = tokens.get(key)?;
        params::present(token).then(|| params::to_s(token))
    }

    /// The member's own id on the service, which Slack gives with the token.
    pub(super) fn member(&self) -> Option<String> {
        let tokens: Value = serde_json::from_str(self.oauth_tokens.as_deref()?).ok()?;
        tokens.get("user_id")?.as_str().map(str::to_string)
    }

    /// Which sign-in the connection has, so that a run can tell that the
    /// member signed in again, maybe with another account.
    pub(super) fn signed_in_at(&self) -> Option<&str> {
        self.account.as_ref()?["signed_in_at"].as_str()
    }

    /// `oauth_provider` over the stored tokens and client information.
    fn oauth_provider(&self) -> oauth::Provider {
        let read = |stored: &Option<String>| {
            stored
                .as_deref()
                .and_then(|clear| serde_json::from_str::<Value>(clear).ok())
        };
        let with_secret = self
            .oauth_client_secret
            .as_deref()
            .is_some_and(|s| !params::blank(s));
        let stored = read(&self.oauth_client_information);
        let client = match self.service() {
            Some(service) => service.client_information(
                self.oauth_client_id.as_deref(),
                self.oauth_client_secret.as_deref(),
                stored,
            ),
            None => stored,
        };
        oauth::Provider::new(
            &self.url,
            self.preset.is_some(),
            self.service().is_none_or(|s| s.names_resource),
            with_secret,
            read(&self.oauth_tokens),
            client,
        )
    }
}

/// `tool_list`'s names.
fn tool_names(tools: &Value) -> Vec<&Value> {
    tools
        .as_array()
        .into_iter()
        .flatten()
        .map(|tool| tool.get("name").unwrap_or(&Value::Null))
        .collect()
}

fn encrypted(clear: Option<&str>) -> Result<Option<String>, ApiError> {
    Ok(clear.map(encryption::encrypt).transpose()?)
}

async fn find(conn: &mut PgConnection, user: Uuid, id: &str) -> Result<Stored, ApiError> {
    find_with(conn, user, id, "").await
}

async fn find_with(
    conn: &mut PgConnection,
    user: Uuid,
    id: &str,
    lock: &str,
) -> Result<Stored, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM remote_mcp_servers WHERE user_id = $1 AND id = $2 {lock}"
    ))
    .bind(user)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Stored::from(&row)
}

async fn index(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<McpServer>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        settings::servers(&mut conn, ctx.user.id, ctx.zone).await?,
    ))
}

/// `GET /ai/services`: the services Settings lists, each with the user's
/// connection to it.
async fn services(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<api::Service>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let stored = of_user(&mut conn, ctx.user.id).await?;
    let mut servers = settings::servers(&mut conn, ctx.user.id, ctx.zone).await?;
    let jobs = service_jobs::Own::load(&mut conn, ctx.account.id, ctx.user.id).await?;
    let asking: Vec<Uuid> = (stored.iter().filter(|s| s.offers_jobs))
        .map(|s| s.id)
        .collect();
    let read = service_jobs::read_of(&mut conn, ctx.user.id, &asking).await?;
    let services = catalog::offered()
        .map(|service| {
            let of_service = |preset: &Option<String>| preset.as_deref() == Some(service.key);
            let own = stored.iter().find(|s| of_service(&s.preset));
            let installed = own
                .and_then(|s| s.account.as_ref())
                .and_then(|a| a["installed"].as_bool());
            // One allowed by an offer has a switch, which stops allowing it.
            let allowed: Vec<&catalog::Offered> = (service.offered.iter())
                .filter(|o| own.is_some_and(|s| s.always_allowed(o.tool)))
                .collect();
            let jobs = jobs.of(service, own);
            api::Service {
                key: service.key.into(),
                name: service.name.into(),
                summary: service.summary.into(),
                needs_app: service.app() && !service.server_app(),
                manifest: service.manifest(&oauth::callback_url()),
                reads: service
                    .reads
                    .iter()
                    .map(|r| api::ServiceReads {
                        label: r.label.into(),
                        tools: r.tools.iter().map(ToString::to_string).collect(),
                    })
                    .chain(allowed.iter().map(|o| api::ServiceReads {
                        label: o.label.into(),
                        tools: vec![o.tool.into()],
                    }))
                    .collect(),
                asks: service
                    .asks
                    .iter()
                    .filter(|label| !allowed.iter().any(|o| o.label == **label))
                    .map(ToString::to_string)
                    .collect(),
                account: own.and_then(Stored::account),
                installed,
                install_url: own
                    .filter(|_| service.key == github::KEY)
                    .and_then(|s| github::install_url(s.oauth_client_id.is_some(), installed)),
                server: servers
                    .iter()
                    .position(|s| of_service(&s.preset))
                    .map(|at| servers.swap_remove(at)),
                offers_jobs: own.is_some_and(|s| s.offers_jobs) && !jobs.is_empty(),
                was_read: own.is_some_and(|s| read.contains(&s.id)),
                jobs,
            }
        })
        .collect();
    Ok(Json(services))
}

/// The service a create names, for `preset`.
#[derive(Deserialize, Default)]
#[serde(default)]
struct ServicePatch {
    #[serde(deserialize_with = "super::scalar")]
    preset: Option<Value>,
}

/// `POST /ai/servers`. With `preset`, the listed service of that key: its
/// name, address and sign-in come from the list.
async fn create(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<McpServer>), ApiError> {
    let secrets: SecretsPatch = params.parse()?;
    let ServicePatch { preset } = params.parse()?;
    let service = match text_param(preset).flatten() {
        Some(key) => Some(
            catalog::offered()
                .find(|s| s.key == key)
                .ok_or_else(|| params::invalid(&["Preset is not included in the list".into()]))?,
        ),
        None => None,
    };
    let mut server = Stored {
        id: Uuid::nil(),
        name: None,
        url: String::new(),
        preset: service.map(|s| s.key.to_string()),
        enabled: true,
        auth_kind: Some("none".into()),
        header_name: None,
        header_value: text_param(secrets.header_value).flatten(),
        oauth_client_id: None,
        oauth_client_secret: text_param(secrets.oauth_client_secret).flatten(),
        oauth_tokens: None,
        oauth_client_information: None,
        account: None,
        tools: json!([]),
        allowed_tools: json!([]),
        offers_jobs: false,
    };
    server.assign(&params)?;
    if let Some(service) = service {
        server.name = Some(service.name.into());
        server.url = service.url.into();
        server.auth_kind = Some("oauth".into());
        server.header_name = None;
        server.header_value = None;
    }
    server.validate().await?;
    let now = time::now();
    let mut conn = state.pool.acquire().await?;
    let id: Option<Uuid> = sqlx::query_scalar(
        "INSERT INTO remote_mcp_servers (user_id, name, url, enabled, auth_kind, header_name, \
         header_value, oauth_client_id, oauth_client_secret, oauth_client_information, \
         allowed_tools, created_at, updated_at, preset) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $13) \
         ON CONFLICT (user_id, preset) WHERE preset IS NOT NULL DO NOTHING RETURNING id",
    )
    .bind(ctx.user.id)
    .bind(&server.name)
    .bind(&server.url)
    .bind(server.enabled)
    .bind(&server.auth_kind)
    .bind(&server.header_name)
    .bind(encrypted(server.header_value.as_deref())?)
    .bind(&server.oauth_client_id)
    .bind(encrypted(server.oauth_client_secret.as_deref())?)
    .bind(server.client_information()?)
    .bind(&server.allowed_tools)
    .bind(now)
    .bind(&server.preset)
    .fetch_optional(&mut *conn)
    .await?;
    let id =
        id.ok_or_else(|| params::invalid(&[format!("{} is already connected", server.name())]))?;
    let json = settings::one_server(&mut conn, id, ctx.zone).await?;
    Ok((StatusCode::CREATED, Json(json)))
}

/// `PATCH` and `PUT /ai/servers/:id`. A blank secret leaves the saved one
/// alone. A new URL forgets the allowed tools, and a new URL, kind or
/// client forgets the OAuth tokens and any sign-in in progress.
async fn update(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<McpServer>, ApiError> {
    let mut tx = state.pool.begin().await?;
    // Locked, since all of `allowed_tools` is written back below: a refresh
    // may be changing it.
    let before = find_with(&mut tx, ctx.user.id, &id, "FOR UPDATE").await?;
    let mut server = before.clone();
    server.assign(&params)?;
    let secrets: SecretsPatch = params.parse()?;
    set_secret(secrets.header_value, &mut server.header_value);
    set_secret(secrets.oauth_client_secret, &mut server.oauth_client_secret);
    if server.preset.is_some() {
        if server.name != before.name
            || server.url != before.url
            || server.auth_kind != before.auth_kind
            || server.header_name != before.header_name
            || server.header_value != before.header_value
        {
            return Err(params::invalid(&[format!(
                "{}'s name, address and sign-in can't be changed",
                before.name()
            )]));
        }
        // Without its id, the member's app is gone and its secret with it.
        if params::blank(server.oauth_client_id.as_deref().unwrap_or("")) {
            server.oauth_client_id = None;
            server.oauth_client_secret = None;
        }
    }
    server.validate().await?;
    let url_changed = server.url != before.url;
    if url_changed {
        server.allowed_tools = json!([]);
    }
    let reset_oauth = url_changed
        || server.auth_kind != before.auth_kind
        || server.oauth_client_id != before.oauth_client_id
        || server.oauth_client_secret != before.oauth_client_secret;
    let header_changed = server.header_value != before.header_value;
    let secret_changed = server.oauth_client_secret != before.oauth_client_secret;
    let changed = reset_oauth
        || header_changed
        || server.name != before.name
        || server.enabled != before.enabled
        || server.header_name != before.header_name
        || server.allowed_tools != before.allowed_tools;
    if changed {
        let header_value = match header_changed {
            true => encrypted(server.header_value.as_deref())?,
            false => None,
        };
        let secret = match secret_changed {
            true => encrypted(server.oauth_client_secret.as_deref())?,
            false => None,
        };
        let information = match reset_oauth {
            true => server.client_information()?,
            false => None,
        };
        sqlx::query(
            "UPDATE remote_mcp_servers SET name = $2, url = $3, enabled = $4, auth_kind = $5, \
             header_name = $6, \
             header_value = CASE WHEN $7 THEN $8 ELSE header_value END, \
             oauth_client_id = $9, \
             oauth_client_secret = CASE WHEN $10 THEN $11 ELSE oauth_client_secret END, \
             oauth_client_information = CASE WHEN $12 THEN $13 ELSE oauth_client_information END, \
             oauth_tokens = CASE WHEN $12 THEN NULL ELSE oauth_tokens END, \
             oauth_pending = CASE WHEN $12 THEN NULL ELSE oauth_pending END, \
             account = CASE WHEN $12 THEN NULL ELSE account END, \
             allowed_tools = $14, updated_at = $15 WHERE id = $1",
        )
        .bind(server.id)
        .bind(&server.name)
        .bind(&server.url)
        .bind(server.enabled)
        .bind(&server.auth_kind)
        .bind(&server.header_name)
        .bind(header_changed)
        .bind(header_value)
        .bind(&server.oauth_client_id)
        .bind(secret_changed)
        .bind(secret)
        .bind(reset_oauth)
        .bind(information)
        .bind(&server.allowed_tools)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    if reset_oauth
        || header_changed
        || server.header_name != before.header_name
        || (server.enabled && !before.enabled)
    {
        super::past_failures::reconnected(&mut tx, server.id).await?;
    }
    let json = settings::one_server(&mut tx, server.id, ctx.zone).await?;
    tx.commit().await?;
    Ok(Json(json))
}

/// `DELETE /ai/servers/:id`. The foreign key nulls the server on the
/// actions that used it, as `dependent: :nullify` does. The user's
/// workflows stop naming it; a workflow may only name a server that exists.
/// Disconnecting a listed service also skips the changes waiting for it and
/// revokes the token.
async fn destroy(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let of = sources::Of::Member(ctx.user.id);
    left_off::lock_accounts_of(&mut tx, of).await?;
    let server = find(&mut tx, ctx.user.id, &id).await?;
    // Before the workflows below: it takes runs before their workflows, as a
    // run that finishes does.
    if let Some(service) = server.service() {
        service_jobs::disconnected(&mut tx, ctx.user.id, service.key).await?;
    }
    sqlx::query(
        "UPDATE workflows SET remote_server_ids = array_remove(remote_server_ids, $1) \
         WHERE user_id = $2 AND $1 = ANY(remote_server_ids)",
    )
    .bind(server.id)
    .bind(ctx.user.id)
    .execute(&mut *tx)
    .await?;
    if server.preset.is_some() {
        super::actions::skip_of_server(&mut tx, server.id).await?;
        super::tool_offer::withdraw_all(&mut tx, server.id).await?;
    }
    sqlx::query("DELETE FROM remote_mcp_servers WHERE id = $1")
        .bind(server.id)
        .execute(&mut *tx)
        .await?;
    left_off::forget_service(&mut tx, server.id, of).await?;
    if let Some(service) = server.reached() {
        sources::forget(&mut tx, service.key, of).await?;
    } else {
        origins::forget_unlisted(&mut tx, ctx.user.id, server.name()).await?;
    }
    tx.commit().await?;
    // Only for the member's own app: the operator's Slack app may also hold
    // the workspace's connection, which revoking could end. The operator's
    // Gmail app is a Google project of its own.
    if let Some(service) = server.service()
        && service.app()
        && (server.oauth_client_id.is_some() || service.google)
        && let Some(token) = server.access_token()
    {
        let token = encrypted(Some(&token))?;
        // Google ends the sign-in by either token, and an access token may
        // have expired.
        let (provider, refresh) = match service.google {
            true => (
                crate::integrations::google::KEY,
                encrypted(server.token("refresh_token").as_deref())?,
            ),
            false => (service.key, None),
        };
        crate::routes::integrations::oauth::revoke(provider, token, refresh).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /ai/servers/:id/refresh` (`Ai::RemoteSession#refresh_tools!`):
/// lists the server's tools and caches them. A tool keeps its permission
/// only while it is listed with the same input schema, and for a service that
/// `follows_descriptions` the same description. A failure is saved
/// as the server's last error and answered with the server.
async fn refresh(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let server = {
        let mut conn = state.pool.acquire().await?;
        find(&mut conn, ctx.user.id, &id).await?
    };
    require_ai_enabled(&ctx.user)?;
    let refreshed = refresh_tools(&state.pool, server.clone()).await?;
    let mut conn = state.pool.acquire().await?;
    let json = settings::one_server(&mut conn, server.id, ctx.zone).await?;
    Ok(match refreshed {
        Ok(()) => Json(json).into_response(),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(RefreshFailed {
                error,
                server: json,
            }),
        )
            .into_response(),
    })
}

/// `Ai::RemoteSession#refresh_tools!`: caches the tools the server lists,
/// or saves the error as the server's last error and answers it.
pub(super) async fn refresh_tools(
    pool: &PgPool,
    server: Stored,
) -> Result<Result<(), String>, ApiError> {
    let (listed, server) = in_session(pool, server, |client| client.tools()).await?;
    let now = time::now();
    let listed = match listed {
        Ok(listed) => listed,
        Err(NoAnswer { message: error, .. }) => {
            let mut tx = pool.begin().await?;
            let mut current = server.clone();
            let tokens: Option<Option<String>> = sqlx::query_scalar(
                "SELECT oauth_tokens FROM remote_mcp_servers WHERE id = $1 FOR UPDATE",
            )
            .bind(server.id)
            .fetch_optional(&mut *tx)
            .await?;
            current.oauth_tokens = decrypt(tokens.flatten())?;
            // Another server process may have saved renewed tokens since.
            let signed_in =
                current.access_token().is_some() && current.access_token() != server.access_token();
            if !(signed_in && server.signed_out(&error)) {
                sqlx::query(
                    "UPDATE remote_mcp_servers SET last_error = $2, updated_at = $3 WHERE id = $1",
                )
                .bind(server.id)
                .bind(first(&error, 250))
                .bind(now)
                .execute(&mut *tx)
                .await?;
            }
            tx.commit().await?;
            return Ok(Err(error));
        }
    };
    let tools: Vec<Value> = match server.reached().filter(|s| !s.own.is_empty()) {
        Some(service) => {
            let names: Vec<&str> = listed.iter().filter_map(|t| t["name"].as_str()).collect();
            service.own_tools(&names)
        }
        None => {
            // A run is given only the first tool of a name, so a second one
            // must not keep a permission that was given for it.
            let mut names = HashSet::new();
            let first = |tool: &&Value| names.insert(tool["name"].to_string());
            let own = listed.iter().filter(first);
            own.take(TOOL_LIMIT).map(cached).collect()
        }
    };
    let may_stay: Vec<&Value> = tools
        .iter()
        .filter(|tool| server.may_allow(&tool["name"]))
        .collect();
    let may_stay = json!(may_stay);
    let descriptions = server.reached().is_some_and(|s| s.follows_descriptions);
    // Only at the listed address: a server standing in for GitHub in a test
    // has no token that GitHub knows.
    let on_github = server
        .service()
        .is_some_and(|s| s.key == github::KEY && s.url == server.url);
    let account = match server.access_token() {
        Some(token) if on_github => tokio::task::spawn_blocking(move || github::account(&token))
            .await
            .map_err(|_| internal("reading the GitHub account panicked"))?,
        _ => json!({}),
    };
    // From the row as it is now: while the server answered, the member may
    // have allowed a tool, with the inputs the row lists, or stopped allowing
    // one.
    sqlx::query(
        "UPDATE remote_mcp_servers SET tools = $2, allowed_tools = \
         (SELECT COALESCE(jsonb_agg(tool), '[]') FROM jsonb_array_elements(allowed_tools) \
         AS kept (tool) WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(tools) AS a (was), \
         jsonb_array_elements($3) AS b (stays) WHERE was -> 'name' = tool \
         AND stays -> 'name' = tool AND was -> 'input_schema' = stays -> 'input_schema' \
         AND (NOT $6 OR was -> 'description' = stays -> 'description'))), \
         tools_refreshed_at = $4, last_error = NULL, updated_at = $4, \
         account = COALESCE(account, '{}') || $5 WHERE id = $1",
    )
    .bind(server.id)
    .bind(Value::Array(tools))
    .bind(may_stay)
    .bind(now)
    .bind(account)
    .bind(descriptions)
    .execute(pool)
    .await?;
    Ok(Ok(()))
}

fn slug(name: &str, id: Uuid) -> String {
    let lower = name.to_lowercase();
    let mut base = String::new();
    let mut gap = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if gap && !base.is_empty() {
                base.push('_');
            }
            gap = false;
            base.push(c);
        } else {
            gap = true;
        }
    }
    let base: String = base.chars().take(16).collect();
    let base = if base.is_empty() { "mcp".into() } else { base };
    let id: String = id.simple().to_string().chars().take(4).collect();
    format!("{base}_{id}")
}

/// The start of a server's tool names and the listed service it reaches.
pub(super) type Reached = (String, Option<&'static Service>);

/// The servers of the member that `run` is for.
pub(super) async fn reached_in(pool: &PgPool, run: Uuid) -> Result<Vec<Reached>, sqlx::Error> {
    let servers: Vec<(Uuid, Option<String>, String, Option<String>)> = sqlx::query_as(
        "SELECT s.id, s.name, s.url, s.preset FROM remote_mcp_servers s \
         JOIN ai_runs r ON r.user_id = s.user_id WHERE r.id = $1",
    )
    .bind(run)
    .fetch_all(pool)
    .await?;
    Ok(servers
        .into_iter()
        .map(|(id, name, url, preset)| {
            let service = catalog::reached(preset.as_deref(), &url);
            (slug(name.as_deref().unwrap_or(""), id), service)
        })
        .collect())
}

pub(super) fn first(text: &str, chars: usize) -> String {
    text.chars().take(chars).collect()
}

/// One listed tool as the server caches it.
fn cached(tool: &Value) -> Value {
    let schema = tool
        .get("inputSchema")
        .filter(|s| params::present(s))
        .cloned()
        .unwrap_or_else(|| json!({ "type": "object" }));
    let read_only =
        tool.get("annotations").and_then(|a| a.get("readOnlyHint")) == Some(&Value::Bool(true));
    json!({
        "name": tool.get("name").cloned().unwrap_or(Value::Null),
        "description": first(&tool.get("description").map(params::to_s).unwrap_or_default(), 2_000),
        "input_schema": schema,
        "read_only": read_only,
    })
}

/// The user's servers, oldest first (`ordered`).
pub(super) async fn of_user(conn: &mut PgConnection, user: Uuid) -> Result<Vec<Stored>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM remote_mcp_servers WHERE user_id = $1 ORDER BY created_at, id"
    ))
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter().map(Stored::from).collect()
}

/// The user's connection to the listed service `key`.
pub(super) async fn of_service(
    conn: &mut PgConnection,
    user: Uuid,
    key: &str,
) -> Result<Option<Stored>, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM remote_mcp_servers WHERE user_id = $1 AND preset = $2"
    ))
    .bind(user)
    .bind(key)
    .fetch_optional(&mut *conn)
    .await?;
    row.as_ref().map(Stored::from).transpose()
}

/// A server by id with its owner.
pub(super) async fn load(
    conn: &mut PgConnection,
    id: Uuid,
) -> Result<Option<(Stored, Uuid)>, ApiError> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS}, user_id FROM remote_mcp_servers WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    row.map(|row| Ok((Stored::from(&row)?, row.try_get("user_id")?)))
        .transpose()
}

/// Why a call gave no answer.
pub(super) struct NoAnswer {
    /// The session's error message.
    pub(super) message: String,
    /// The call went out, so the server may have carried it out.
    pub(super) unknown: bool,
}

impl From<String> for NoAnswer {
    fn from(message: String) -> Self {
        Self {
            message,
            unknown: false,
        }
    }
}

/// `call`, for a caller that needs only the message of a failure.
pub(super) async fn call_tool(
    pool: &PgPool,
    server: &Stored,
    name: &str,
    arguments: Value,
) -> Result<Result<(String, bool), String>, ApiError> {
    let called = call(pool, server, name, arguments).await?;
    Ok(called.map_err(|failed| failed.message))
}

/// `Ai::RemoteSession#call`: the tool's text content and whether the
/// server marked it an error, or why it gave no answer. The OAuth
/// columns are read again first, as an earlier call may have refreshed the
/// tokens, and what the session wrote to them is saved. Every remote call
/// goes through here, so a tool that `catalog` does not list for a service
/// with its own list is refused here, before anything is sent. A caller
/// holds no connection meanwhile, as the server may take a minute. Its own
/// errors come before the call is sent.
pub(super) async fn call(
    pool: &PgPool,
    server: &Stored,
    name: &str,
    arguments: Value,
) -> Result<Result<(String, bool), NoAnswer>, ApiError> {
    let service = server.reached();
    let structured = service.is_some_and(Service::mail);
    let (name, arguments) = match service {
        Some(service) => match service.call(name, arguments) {
            Ok(call) => call,
            Err(refused) => return Ok(Err(refused.into())),
        },
        None => (name.to_string(), arguments),
    };
    let mut server = server.clone();
    let stored: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT oauth_tokens, oauth_client_information FROM remote_mcp_servers WHERE id = $1",
    )
    .bind(server.id)
    .fetch_optional(pool)
    .await?;
    let Some((tokens, information)) = stored else {
        let gone = format!("{} is no longer connected.", server.name());
        return Ok(Err(gone.into()));
    };
    server.oauth_tokens = decrypt(tokens)?;
    server.oauth_client_information = decrypt(information)?;
    let work = move |client: &mut Client| client.call_tool(&name, &arguments);
    let (called, _) = in_session(pool, server, work).await?;
    Ok(called.map(|response| tool_text(&response, structured)))
}

/// Runs `work` in a session and saves what the session wrote, answering
/// `server` with its present tokens. When the tokens were refused, so that
/// nothing ran, and another request has saved newer ones, it runs once more
/// with those. Work that may have been carried out never runs again.
async fn in_session<T: Send + 'static>(
    pool: &PgPool,
    mut server: Stored,
    work: impl Fn(&mut Client) -> Result<T, Failure> + Clone + Send + 'static,
) -> Result<(Result<T, NoAnswer>, Stored), ApiError> {
    let pool = pool.clone();
    let asked = server.clone();
    // Its own task: GitHub takes a refresh token once, so a client that goes
    // away must not stop the new one from being saved.
    tokio::spawn(async move {
        let mut first_try = true;
        loop {
            let (remote, work) = (server.clone(), work.clone());
            let (answered, writes) = tokio::task::spawn_blocking(move || session(&remote, work))
                .await
                .map_err(|_| internal("the MCP session panicked"))?;
            let renewed = writes.renewed();
            let newer = oauth::save_or_keep(&pool, server.id, writes).await;
            let not_run = answered.as_ref().is_err_and(|failed| !failed.unknown);
            let again = first_try && not_run && newer.is_some();
            if let Some(tokens) = newer.or(renewed) {
                server.oauth_tokens = Some(tokens.to_string());
            }
            if !again {
                return Ok((answered, server));
            }
            first_try = false;
        }
    })
    .await
    .unwrap_or_else(|_| {
        // The call may have gone out before the panic.
        let message = "the MCP session panicked".into();
        Ok((
            Err(NoAnswer {
                message,
                unknown: true,
            }),
            asked,
        ))
    })
}

/// The text and error flag of a `tools/call` answer, with the text of
/// embedded resources, which is where GitHub puts a file. Its structured
/// content stands in for a blank text, or for any text when `structured`.
fn tool_text(response: &Value, structured: bool) -> (String, bool) {
    let empty = json!({});
    let result = response
        .get("result")
        .filter(|r| r.is_object())
        .unwrap_or(&empty);
    let mut text = super::workspace::array(result.get("content"))
        .iter()
        .filter_map(|c| match c.get("type").and_then(Value::as_str) {
            Some("text") => c.get("text"),
            Some("resource") => c.get("resource")?.get("text"),
            _ => None,
        })
        .filter(|t| !t.is_null())
        .map(params::to_s)
        .collect::<Vec<_>>()
        .join("\n");
    let error = result.get("isError") == Some(&Value::Bool(true));
    if (params::blank(&text) || (structured && !error))
        && let Some(content) = result.get("structuredContent").filter(|s| !s.is_null())
    {
        text = content.to_string();
    }
    (
        if params::blank(&text) {
            "(no content)".into()
        } else {
            text
        },
        error,
    )
}

/// One connection to the server, used by `work`, with the session's
/// errors as Rails words them, and what the OAuth flow wrote to the
/// server's storage on the way. Blocks on DNS and HTTP.
fn session<T>(
    server: &Stored,
    work: impl FnOnce(&mut Client) -> Result<T, Failure>,
) -> (Result<T, NoAnswer>, oauth::Writes) {
    let mut provider = (server.auth_kind() == "oauth").then(|| server.oauth_provider());
    let answered = connected(server, provider.as_mut(), work);
    (answered, provider.map(|p| p.writes).unwrap_or_default())
}

fn connected<T>(
    server: &Stored,
    provider: Option<&mut oauth::Provider>,
    work: impl FnOnce(&mut Client) -> Result<T, Failure>,
) -> Result<T, NoAnswer> {
    let name = server.name();
    if !server.authorized() {
        return Err(format!("Sign in to {name} first.").into());
    }
    let agent = outbound::agent(&server.url, http_config(mcp::TIMEOUT, mcp::OPEN_TIMEOUT))?;
    let answered_with =
        |message: &str| format!("{name} answered with an error: {}", first(message, 200));
    if provider.is_some() && !secure_url(&server.url) {
        return Err(answered_with(&format!(
            "MCP URL {:?} must use https or be a loopback http URL when an oauth provider is set; \
             sending bearer tokens over plain http to a remote host would leak them on the wire.",
            origin_and_path(&server.url)
        ))
        .into());
    }
    let headers: Vec<(String, String)> = match server.auth_kind() {
        "header" => vec![(
            server.header_name.clone().unwrap_or_default(),
            server.header_value.clone().unwrap_or_default(),
        )],
        _ => Vec::new(),
    };
    let mut connected = false;
    let answered =
        Client::connect(agent, &server.url, &headers, provider).and_then(|mut client| {
            connected = true;
            client.run(work)
        });
    answered.map_err(|failure| NoAnswer {
        // Without a connection the work itself was never sent.
        unknown: connected && matches!(failure, Failure::NoAnswer(_)),
        message: match failure {
            Failure::SignIn => format!("{name} needs you to sign in again."),
            Failure::Refused(message) => message,
            Failure::Denied => server.denied(),
            Failure::Message(message) | Failure::NoAnswer(message) => answered_with(&message),
        },
    })
}

/// `MCP::Client::OAuth::Discovery.secure_url?`: https, or http to a
/// loopback host.
pub(super) fn secure_url(url: &str) -> bool {
    let Uri::Http { scheme, host, .. } = outbound::parse(url) else {
        return false;
    };
    if scheme.eq_ignore_ascii_case("https") {
        return true;
    }
    let host = host.to_ascii_lowercase();
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    host == "localhost"
        || bare
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// The URL without its user info, query or fragment, for an error message.
fn origin_and_path(url: &str) -> String {
    let url = &url[..url.find(['?', '#']).unwrap_or(url.len())];
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
            let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
            format!(
                "{}://{}{path}",
                scheme.to_ascii_lowercase(),
                host.to_ascii_lowercase()
            )
        }
        None => url.to_string(),
    }
}

/// `POST /ai/servers/:id/sign_in`: the browser URL that starts the
/// server's OAuth sign-in, built on the host the request came to.
async fn sign_in(
    ctx: Ctx<ServersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let server = {
        let mut conn = state.pool.acquire().await?;
        find(&mut conn, ctx.user.id, &id).await?
    };
    require_ai_enabled(&ctx.user)?;
    if server.auth_kind() != "oauth" {
        return Ok(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "This server does not use OAuth.",
        )
        .into_response());
    }
    let (server_id, user_id, account_id) = (server.id, ctx.user.id, ctx.account.id);
    let web = ctx.session.web_app();
    let token =
        tokio::task::spawn_blocking(move || start_token(server_id, user_id, account_id, web))
            .await
            .map_err(|_| internal("signing the start token panicked"))?;
    let url = format!(
        "{}/integrations/mcp/start?token={token}",
        site::request_origin(&headers)
    );
    Ok(Json(SignIn { url }).into_response())
}

/// `McpOauth.token_for`: the server, user and workspace, and whether the web
/// app started the sign-in, valid for ten minutes. The format is this
/// server's own: the JSON in base64url, "--", and its HMAC-SHA256 in
/// base64url under `verifier::signing_key`.
fn start_token(server: Uuid, user: Uuid, account: Uuid, web: bool) -> String {
    let expires = chrono::Utc::now().timestamp() + 600;
    let payload = URL_SAFE_NO_PAD.encode(
        json!({
            "server_id": server.to_string(),
            "user_id": user.to_string(),
            "account_id": account.to_string(),
            "web": web,
            "exp": expires,
        })
        .to_string(),
    );
    let signature = URL_SAFE_NO_PAD.encode(start_mac(&payload).finalize().into_bytes());
    format!("{payload}--{signature}")
}

fn start_mac(payload: &str) -> Hmac<Sha256> {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    let key = KEY.get_or_init(|| verifier::signing_key("mcp_oauth_start"));
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(payload.as_bytes());
    mac
}

/// What a start token names, once checked.
pub(super) struct StartToken {
    pub(super) server_id: Uuid,
    pub(super) user_id: Uuid,
    pub(super) account_id: Uuid,
    /// The callback goes back to the web app's AI settings.
    pub(super) web: bool,
}

/// `McpOauth.read_token`: the token [`start_token`] signed, if the
/// signature holds and it has not expired.
pub(super) fn read_start_token(token: &str) -> Option<StartToken> {
    // An unpadded base64url HMAC-SHA256 is 43 characters; base64url can
    // itself hold "--", so the split is by length.
    let split = token.len().checked_sub(43)?;
    let signature = URL_SAFE_NO_PAD.decode(token.get(split..)?).ok()?;
    let payload = token.get(..split)?.strip_suffix("--")?;
    start_mac(payload).verify_slice(&signature).ok()?;
    let data: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    if data.get("exp")?.as_i64()? < chrono::Utc::now().timestamp() {
        return None;
    }
    let id = |key: &str| Uuid::parse_str(data.get(key)?.as_str()?).ok();
    Some(StartToken {
        server_id: id("server_id")?,
        user_id: id("user_id")?,
        account_id: id("account_id")?,
        web: data.get("web") == Some(&Value::Bool(true)),
    })
}

#[cfg(test)]
mod tests {
    use aquamarine_core::labels::Kind;

    use super::super::toolbox::Tool;
    use super::*;

    #[test]
    fn the_text_of_an_answer_holds_the_file_it_embeds() {
        let answer = json!({ "result": { "content": [
            { "type": "text", "text": "successfully downloaded text file" },
            { "type": "resource", "resource": {
                "uri": "repo://mona/notes/contents/README.md", "text": "# Notes",
            } },
            { "type": "resource_link", "uri": "https://example.com/large.csv" },
        ] } });
        assert_eq!(
            tool_text(&answer, false),
            (
                "successfully downloaded text file\n# Notes".to_string(),
                false
            )
        );
    }

    #[test]
    fn only_an_allowed_listed_read_counts_as_reading_a_service() {
        let id = Uuid::from_u128(7);
        let kind = |preset: Option<&str>, name: &str, allowed: bool| {
            let server = Stored {
                id,
                name: Some("Slack".into()),
                url: String::new(),
                preset: preset.map(str::to_string),
                enabled: true,
                auth_kind: None,
                header_name: None,
                header_value: None,
                oauth_client_id: None,
                oauth_client_secret: None,
                oauth_tokens: None,
                oauth_client_information: None,
                account: None,
                tools: json!([]),
                allowed_tools: json!([]),
                offers_jobs: false,
            };
            Tool {
                name: format!("slack__{name}"),
                description: String::new(),
                input_schema: json!({}),
                write: !allowed,
                server: Some(server.into()),
                remote_name: Some(name.into()),
                extension: None,
            }
            .kind()
        };
        assert_eq!(
            kind(Some("slack"), "slack_read_thread", true),
            Kind::ServiceRead(7)
        );
        for (preset, name, allowed) in [
            (Some("slack"), "slack_read_thread", false),
            (Some("slack"), "slack_send_message", true),
            (Some("linear"), "slack_read_thread", true),
            (None, "slack_read_thread", true),
        ] {
            assert_eq!(
                kind(preset, name, allowed),
                Kind::Remote,
                "{preset:?} {name} {allowed}"
            );
        }
    }
}
