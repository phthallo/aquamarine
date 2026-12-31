//! `/mcp` (`McpController` and `McpWorkspace`): the workspace's MCP server,
//! streamable HTTP without a server-to-client stream. Each POST carries one
//! JSON-RPC message, answered in full as JSON. Only a bearer token signs
//! in, never the browser cookie. The token, workspace and scope checks run
//! here before `rmcp` sees the message, so a missing scope is an HTTP 403
//! with the REST API's body.
//!
//! A write goes through `Ai::Executor`, so the user can see and undo it in
//! the app, except in an end-to-end encrypted collection, where only the
//! tool and the record's id are kept.
use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use chrono::TimeDelta;
use chrono_tz::Tz;
#[allow(deprecated)]
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ErrorCode, InitializeRequestParams,
    InitializeResult, ListResourceTemplatesResult, ListResourcesResult, ListToolsResult,
    PaginatedRequestParams, ProtocolVersion, ReadResourceRequestParams, ReadResourceResponse,
    ReadResourceResult, ServerConfig, SetLevelRequestParams, SubscribeRequestParams,
    UnsubscribeRequestParams,
};
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::session::never::NeverSessionManager;
use rmcp::transport::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::actions::{self, ActionStatus};
use super::executor::{self, Failure};
use super::extension_tools::{self, Declared};
use super::own_collections::Trial;
use super::workspace::{self, AI_TOOLS, ANY_READ, ANY_WRITE, Reply, Writes, handoff};
use super::{
    clock_words, context, corrections, existing_records, left_off, own_collections, runs, toolbox,
};
use crate::access::Level;
use crate::auth::{self, ALL_SCOPES, Account, Grant, READ_SCOPES, Session, User};
use crate::changes::{self, Maker};
use crate::key_ring::KeySource;
use crate::queue::boxed;
use crate::routes::agent_access::{self, Held};
use crate::routes::identity::standing;
use crate::routes::pages::publications::Publisher;
use crate::routes::sealed;
use crate::routes::tasks::Ws;
use crate::routes::{
    about, activity, agent_instructions, agents, client_ids, extensions, mcp_oauth, notifications,
    workflows,
};
use crate::{ApiError, AppState, params, preferences, time};

pub(crate) mod access;
pub(super) mod channel_tools;

const URI_PREFIX: &str = "aquamarine://";
/// `aquamarine://activity`: the newest page of Activity.
const ACTIVITY: &str = "activity";
/// `McpWorkspace::RESOURCES`: each family, its record type and its scope.
const RESOURCES: &[(&str, &str, &str, &str)] = &[
    ("notes", "pages", "Page", "read:notes"),
    ("tasks", "tasks", "Task", "read:tasks"),
    ("routines", "routines", "Routine", "read:routines"),
];
/// The versions the mcp gem negotiates with `initialize`, newest first.
const HANDSHAKE_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const BODY_LIMIT: usize = 16 * 1024 * 1024;

pub fn router() -> Router<AppState> {
    let service = Arc::new(StreamableHttpService::new(
        || Ok(Handler),
        Arc::new(NeverSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_legacy_session_mode(false)
            .with_json_response(true)
            .with_max_request_body_bytes(BODY_LIMIT)
            // Only a bearer token signs in, so a rebound host name gains a
            // page nothing.
            .disable_allowed_hosts(),
    ));
    Router::new().route(
        "/mcp",
        post(move |state: State<AppState>, request: Request| create(state, service, request))
            .get(unsupported)
            .delete(unsupported)
            .fallback(crate::routes::not_found),
    )
}

/// The signed-in client a message runs for, carried to [`Handler`] in the
/// request's extensions.
struct Caller {
    state: AppState,
    session: Session,
    /// `Session#name`, which names the client in the change list.
    session_name: Option<String>,
    user: User,
    account: Account,
    zone: Tz,
    /// The server's address as the client reached it.
    origin: String,
    /// What the member allowed beside the token's own scopes, as this request began.
    held: Vec<Held>,
    /// The one of these that a write goes by, with `session` lent its scopes.
    lent: Option<Held>,
}

impl Caller {
    /// `McpWorkspace#allowed?`.
    fn allowed(&self, scope: &str) -> bool {
        match scope {
            ANY_READ => READ_SCOPES.iter().any(|s| self.session.allows(s)),
            ANY_WRITE => any_write_or_workflows(&self.session),
            access::ANY_TOKEN => true,
            _ => self.grant(scope) != Grant::Denied,
        }
    }

    /// Whether the token may use `tool`, by its scopes or by what the member allowed.
    fn offers(&self, tool: &workspace::Tool) -> bool {
        self.allowed(tool.scope) || access::serves(&self.held, tool.name)
    }

    /// This caller for one write that [`access::way`] lets go by `held`.
    fn lent(&self, held: Held) -> Self {
        let area = &held.area;
        let mut scopes = vec![match held.level {
            Level::Change => format!("write:{area}"),
            _ => format!("suggest:{area}"),
        }];
        // Who overwrites a note is shown the text that it has now.
        if area == "notes" {
            scopes.push("read:notes".into());
        }
        Self {
            state: self.state.clone(),
            session: self.session.lent(&scopes),
            session_name: self.session_name.clone(),
            user: User {
                id: self.user.id,
                name: self.user.name.clone(),
                ai_enabled: self.user.ai_enabled,
            },
            account: Account {
                id: self.account.id,
                name: self.account.name.clone(),
                preferences: self.account.preferences.clone(),
                onboarded_at: self.account.onboarded_at,
            },
            zone: self.zone,
            origin: self.origin.clone(),
            held: Vec::new(),
            lent: Some(held),
        }
    }

    /// What the token may do with a tool of `scope`: the least that any of
    /// the scopes it needs allows.
    fn grant(&self, scope: &str) -> Grant {
        workspace::each_scope(scope)
            .map(|s| self.session.grant(s))
            .min()
            .unwrap_or(Grant::Denied)
    }

    fn ws(&self) -> Ws {
        Ws::new(&self.account, self.zone)
    }

    /// `data` as this caller may read it: a token without keys gets a note
    /// that a sealed record is encrypted instead of its ciphertext, which it
    /// could not open.
    fn readable(&self, data: Value) -> Value {
        if self.session.token_secret().is_some() {
            data
        } else {
            workspace::without_ciphertext(&data)
        }
    }

    fn readable_reply(&self, mut reply: Reply) -> Reply {
        if reply.error || !reply.text.contains("\"ciphertext\"") {
            return reply;
        }
        if let Ok(data) = serde_json::from_str::<Value>(&reply.text) {
            reply.text = serde_json::to_string(&self.readable(data)).unwrap_or_default();
        }
        reply.structured = reply.structured.map(|s| self.readable(s));
        reply
    }

    fn timezone(&self) -> String {
        preferences::get(&self.account.preferences, "timezone")
            .as_str()
            .unwrap_or("UTC")
            .to_string()
    }

    async fn instructions(&self) -> Result<String, ApiError> {
        let mut text = format!(
            "Notes, tasks, routines and extension records of the Aquamarine workspace \"{}\". Dates are in {}.",
            self.account.name,
            self.timezone()
        );
        if any_write(&self.session) {
            text.push_str(
                " Writes here may start the owner's workflows. Call workflows_list before \
                 writing in response to a change you observed.",
            );
        }
        if suggests(&self.session) || self.session.outside() && any_write(&self.session) {
            text.push_str(
                " Some changes you make here wait for the person to accept them; the answer then \
                 has the status \"waiting\", and nothing has changed yet.",
            );
        }
        text.push_str(&access::listing(&self.held));
        let listing = self.extension_listing().await?;
        if !listing.is_empty() {
            text.push_str("\n\n");
            text.push_str(listing.trim_end());
        }
        if self.allowed("read:notes")
            && let Some(block) =
                agent_instructions::approved(&self.state.pool, self.account.id, self.user.id).await
        {
            text.push_str("\n\n");
            text.push_str(&block);
        }
        Ok(text)
    }

    /// The extensions the member turned on that this token may know of, as
    /// `Toolbox::extension_listing` decides for a run.
    async fn extension_listing(&self) -> Result<String, ApiError> {
        let mut conn = self.state.pool.acquire().await?;
        let member: Option<Value> = sqlx::query_scalar(
            "SELECT preferences FROM memberships WHERE account_id = $1 AND user_id = $2",
        )
        .bind(self.account.id)
        .bind(self.user.id)
        .fetch_optional(&mut *conn)
        .await?;
        let member = member.unwrap_or(Value::Null);
        let offered: Vec<String> = extension_tools::declared(&mut conn, self.account.id)
            .await?
            .into_iter()
            .filter(|d| self.allowed(&d.extension_scope()))
            .map(|d| d.install.extension_id)
            .collect();
        let installs = extensions::all(&mut conn, self.account.id).await?;
        let shown: Vec<&extensions::Install> = installs
            .iter()
            .filter(|install| {
                let id = &install.extension_id;
                extensions::enabled_for(&member, id)
                    && extensions::visible(
                        install,
                        self.session.token_extension_id() == Some(id.as_str()),
                        offered.contains(id),
                        |scope| self.session.allows(scope),
                    )
            })
            .collect();
        Ok(extensions::listing(&shown, false))
    }

    /// The mcp gem's `server/discover` result.
    async fn discovery(&self) -> Result<Value, ApiError> {
        Ok(json!({
            "supportedVersions": ["2026-07-28"],
            "capabilities": { "tools": {}, "prompts": {}, "resources": {}, "logging": {} },
            "instructions": self.instructions().await?,
            "_meta": {
                "io.modelcontextprotocol/serverInfo": {
                    "name": "aquamarine",
                    "title": self.account.name,
                    "version": "1",
                },
            },
            "ttlMs": 0,
            "cacheScope": "private",
            "resultType": "complete",
        }))
    }
}

/// Whether the token has a write scope of any family.
fn any_write(session: &Session) -> bool {
    ALL_SCOPES
        .iter()
        .any(|scope| scope.starts_with("write:") && session.allows(scope))
}

/// Whether the token can suggest a change somewhere it can't make it.
fn suggests(session: &Session) -> bool {
    let held = session.scopes().unwrap_or_default();
    held.iter().any(|scope| scope.starts_with("suggest:"))
}

/// [`ANY_WRITE`]: a write scope, or `run:workflows`. `propose:workflows`
/// alone does not list the member's workflows.
fn any_write_or_workflows(session: &Session) -> bool {
    any_write(session) || session.allows("run:workflows")
}

/// `GET` and `DELETE /mcp`, after the token check.
async fn unsupported(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    let (parts, _) = request.into_parts();
    auth::refuse_token_in_query(&parts)?;
    if let Err(error) = auth::authenticate(&parts, &state, auth::remote_ip(&parts)).await {
        return Ok(mcp_oauth::challenge(&parts.headers, error));
    }
    Err(ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "only POST is supported",
    ))
}

/// `POST /mcp`: `set_account`, `read_message` and `require_scope`, then the
/// message goes to `rmcp`.
async fn create(
    State(state): State<AppState>,
    service: Arc<StreamableHttpService<Handler, NeverSessionManager>>,
    request: Request,
) -> Result<Response, ApiError> {
    let (mut parts, body) = request.into_parts();
    let caller = match sign_in(&parts, state).await {
        Ok(caller) => caller,
        Err(error) => return Ok(mcp_oauth::challenge(&parts.headers, error)),
    };
    let bytes = to_bytes(body, BODY_LIMIT)
        .await
        .map_err(|_| ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "request too large"))?;
    let message: Value = serde_json::from_slice(&bytes)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid JSON"))?;
    let Value::Object(message) = message else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "one JSON-RPC message per request",
        ));
    };
    if let Some(error) = malformed(&message) {
        return Ok(Json(error).into_response());
    }
    if let Some(denial) = denial(&message, &caller).await? {
        return Err(ApiError::with(StatusCode::FORBIDDEN, denial));
    }
    // `rmcp` refuses a discovery without the 2026-07-28 request `_meta`,
    // which the gem does not ask for.
    if message.get("method").and_then(Value::as_str) == Some("server/discover") {
        let Some(id) = message.get("id") else {
            return Ok(StatusCode::ACCEPTED.into_response());
        };
        let result = caller.discovery().await?;
        return Ok(Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response());
    }
    // The transport wants a client that takes a stream too; this one is
    // always answered in JSON.
    parts.headers.insert(
        header::ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    parts.headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    // The gem ignores the header; `rmcp` answers 400 for a version it
    // does not know.
    let known = parts
        .headers
        .get("mcp-protocol-version")
        .and_then(|v| v.to_str().ok())
        .is_none_or(|v| v == "2026-07-28" || HANDSHAKE_VERSIONS.contains(&v));
    if !known {
        parts.headers.remove("mcp-protocol-version");
    }
    parts.extensions.insert(Arc::new(caller));
    let response = service
        .handle(Request::from_parts(parts, Body::from(bytes)))
        .await;
    Ok(response.map(Body::new))
}

/// `Authentication` and `set_account`.
async fn sign_in(parts: &Parts, state: AppState) -> Result<Caller, ApiError> {
    auth::refuse_token_in_query(parts)?;
    let session = auth::authenticate(parts, &state, auth::remote_ip(parts)).await?;
    if session.runner() {
        return Err(ApiError::forbidden("a runner cannot use mcp"));
    }
    if session.capture() {
        return Err(ApiError::forbidden("the capture box cannot use mcp"));
    }
    let (_, user) = auth::identity_user(&state.pool, session.identity_id).await?;
    let user = user.ok_or_else(|| ApiError::forbidden("profile incomplete"))?;
    let requested = auth::requested_account(parts);
    let account =
        match auth::workspace_for(&state.pool, &session, user.id, requested.as_deref()).await {
            Ok(Some(account)) => account,
            Ok(None) => return Err(ApiError::forbidden("no workspace")),
            Err(error) if error.status() == StatusCode::NOT_FOUND => {
                return Err(ApiError::forbidden("no workspace"));
            }
            Err(error) => return Err(error),
        };
    let session_name: Option<String> =
        sqlx::query_scalar("SELECT name FROM sessions WHERE id = $1")
            .bind(session.id)
            .fetch_one(&state.pool)
            .await?;
    let held = if session.asks() {
        let mut conn = state.pool.acquire().await?;
        agent_access::held(&mut conn, account.id, session.id).await?
    } else {
        Vec::new()
    };
    let zone = time::zone_of(&account.preferences);
    Ok(Caller {
        state,
        session,
        session_name,
        user,
        account,
        zone,
        origin: crate::site::request_origin(&parts.headers),
        held,
        lent: None,
    })
}

/// `JsonRpcHandler#process_request`'s checks before a method runs, which
/// `rmcp` makes differently: the error to answer, if any.
fn malformed(message: &Map<String, Value>) -> Option<Value> {
    let id = message.get("id");
    let valid_id =
        |id: Option<&Value>| id.is_none_or(|id| id.is_string() || id.is_i64() || id.is_u64());
    let method_ok = message
        .get("method")
        .and_then(Value::as_str)
        .is_some_and(|m| !m.starts_with("rpc."));
    let error = if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        Some((
            ErrorCode::INVALID_REQUEST,
            "Invalid Request",
            "JSON-RPC version must be 2.0",
        ))
    } else if id.is_some_and(Value::is_null) {
        Some((
            ErrorCode::INVALID_REQUEST,
            "Invalid Request",
            "Request ID must not be null",
        ))
    } else if !valid_id(id) {
        Some((
            ErrorCode::INVALID_REQUEST,
            "Invalid Request",
            "Request ID must be a string or an integer",
        ))
    } else if !method_ok {
        Some((
            ErrorCode::INVALID_REQUEST,
            "Invalid Request",
            "Method name must be a string and not start with \"rpc.\"",
        ))
    } else if !matches!(
        message.get("params"),
        None | Some(Value::Null | Value::Array(_) | Value::Object(_))
    ) {
        Some((
            ErrorCode::INVALID_PARAMS,
            "Invalid params",
            "Method parameters must be an array or an object or null",
        ))
    } else {
        None
    };
    let (code, text, data) = error?;
    let mut response = json!({
        "jsonrpc": "2.0",
        "error": { "code": code.0, "message": text, "data": data },
    });
    if let Some(id) = id.filter(|id| !id.is_null() && valid_id(Some(id))) {
        response["id"] = id.clone();
    }
    Some(response)
}

/// `McpWorkspace.denial`: the 403 body when the token lacks the scope a
/// message needs. A message the server refuses anyway (an unknown tool or
/// URI) needs none.
async fn denial(message: &Map<String, Value>, caller: &Caller) -> Result<Option<Value>, ApiError> {
    let session = &caller.session;
    if session.full() {
        return Ok(None);
    }
    let empty = Map::new();
    let params = message
        .get("params")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let field = |key: &str| params.get(key).map(params::to_s).unwrap_or_default();
    let scope = match message.get("method").and_then(Value::as_str) {
        Some("tools/call") => {
            let name = field("name");
            let core = workspace::tools()
                .into_iter()
                .find(|t| t.name == name && !AI_TOOLS.contains(&t.name));
            match core {
                Some(tool)
                    if tool.scope == access::ANY_TOKEN
                        || access::serves(&caller.held, tool.name) =>
                {
                    return Ok(None);
                }
                Some(tool) if tool.scope == ANY_READ => {
                    return Ok((!READ_SCOPES.iter().any(|s| session.allows(s))).then(
                        || json!({ "error": "a read scope is required", "scopes": READ_SCOPES }),
                    ));
                }
                Some(tool) if tool.scope == ANY_WRITE => {
                    return Ok((!any_write_or_workflows(session)).then(
                        || json!({ "error": "a write scope or run:workflows is required" }),
                    ));
                }
                Some(tool) => tool.scope,
                None => {
                    let mut conn = caller.state.pool.acquire().await?;
                    let declared = extension_tools::declared(&mut conn, caller.account.id).await?;
                    let Some(tool) = declared.into_iter().find(|d| d.name == name) else {
                        return Ok(None);
                    };
                    let scope = tool.scope();
                    return Ok((session.grant(&tool.extension_scope()) == Grant::Denied).then(
                        || json!({ "error": format!("scope {scope} required"), "scopes": [scope] }),
                    ));
                }
            }
        }
        Some("resources/read") => {
            let uri = field("uri");
            let family = uri.strip_prefix(URI_PREFIX).unwrap_or(&uri);
            let family = family.split('/').next().unwrap_or_default();
            match RESOURCES.iter().find(|r| r.0 == family) {
                Some(resource) => resource.3,
                None if family == ACTIVITY => {
                    return Ok((!READ_SCOPES.iter().any(|s| session.allows(s))).then(
                        || json!({ "error": "a read scope is required", "scopes": READ_SCOPES }),
                    ));
                }
                None => return Ok(None),
            }
        }
        _ => return Ok(None),
    };
    let missing: Vec<&str> = workspace::each_scope(scope)
        .filter(|s| session.grant(s) == Grant::Denied)
        .collect();
    Ok((!missing.is_empty()).then(|| {
        let names = missing.join(", ");
        json!({ "error": format!("scope {names} required"), "scopes": missing })
    }))
}

/// The MCP server of one request's workspace; [`Caller`] comes with the
/// request.
struct Handler;

fn caller(context: &RequestContext<RoleServer>) -> Result<Arc<Caller>, ErrorData> {
    context
        .extensions
        .get::<Parts>()
        .and_then(|parts| parts.extensions.get::<Arc<Caller>>())
        .cloned()
        .ok_or_else(internal_error)
}

/// `JsonRpcHandler`'s answer to an unexpected error, which keeps the cause
/// from the client.
fn internal_error() -> ErrorData {
    ErrorData::new(ErrorCode::INTERNAL_ERROR, "Internal error", None)
}

fn internal(error: ApiError) -> ErrorData {
    tracing::error!(status = %error.status(), "mcp request failed");
    internal_error()
}

fn invalid_params(data: String) -> ErrorData {
    ErrorData::new(
        ErrorCode::INVALID_PARAMS,
        "Invalid params",
        Some(json!(data)),
    )
}

fn method_not_found(method: &str) -> ErrorData {
    ErrorData::new(
        ErrorCode::METHOD_NOT_FOUND,
        "Method not found",
        Some(json!(method)),
    )
}

/// The capabilities leave out `resources.subscribe`, so the gem refuses it.
fn no_subscriptions(method: &str) -> ErrorData {
    ErrorData::new(
        ErrorCode::METHOD_NOT_FOUND,
        "Method not found",
        Some(json!(format!(
            "Server does not support resources.subscribe (required for {method})"
        ))),
    )
}

/// One of `rmcp`'s result types, written in the mcp gem's shape.
fn result<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, ErrorData> {
    serde_json::from_value(value).map_err(|_| internal_error())
}

fn capabilities() -> Value {
    json!({
        "tools": { "listChanged": true },
        "prompts": { "listChanged": true },
        "resources": { "listChanged": true },
        "logging": {},
    })
}

/// `MCP::Tool::Response#to_h`. Each of `also` follows the tool's answer as a
/// text block of its own, so the answer's own text stays the JSON it was.
fn tool_result(reply: Reply, also: Vec<String>) -> Result<CallToolResponse, ErrorData> {
    let mut content = vec![json!({ "type": "text", "text": reply.text })];
    content.extend(
        also.into_iter()
            .map(|text| json!({ "type": "text", "text": text })),
    );
    let mut out = json!({
        "content": content,
        "isError": reply.error,
    });
    if !reply.error
        && let Some(structured) = reply.structured
    {
        out["structuredContent"] = structured;
    }
    Ok(CallToolResponse::from(result::<CallToolResult>(out)?))
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        serde_json::from_value(json!({
            "protocolVersion": HANDSHAKE_VERSIONS[0],
            "capabilities": capabilities(),
            "serverInfo": { "name": "aquamarine", "version": "1" },
        }))
        .unwrap_or_default()
    }

    fn supported_protocol_versions(&self) -> std::borrow::Cow<'static, [ProtocolVersion]> {
        std::borrow::Cow::Owned(vec![
            ProtocolVersion::V_2026_07_28,
            ProtocolVersion::V_2025_11_25,
            ProtocolVersion::V_2025_06_18,
            ProtocolVersion::V_2025_03_26,
            ProtocolVersion::V_2024_11_05,
        ])
    }

    /// `MCP::Server#init`: the version asked for when the gem knows it,
    /// else its newest, with the fields that version has.
    async fn initialize(
        &self,
        request: InitializeRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<InitializeResult, ErrorData> {
        let caller = caller(&context)?;
        let asked = request.protocol_version.as_str();
        let version = HANDSHAKE_VERSIONS
            .iter()
            .find(|v| **v == asked)
            .unwrap_or(&HANDSHAKE_VERSIONS[0]);
        let mut server_info = json!({ "name": "aquamarine", "version": "1" });
        if *version > "2025-03-26" {
            server_info["title"] = json!(caller.account.name);
        }
        let mut out = json!({
            "protocolVersion": version,
            "capabilities": capabilities(),
            "serverInfo": server_info,
        });
        if *version != "2024-11-05" {
            out["instructions"] = json!(caller.instructions().await.map_err(internal)?);
        }
        result(out)
    }

    /// The mcp gem still answers `logging/setLevel`.
    #[allow(deprecated)]
    async fn set_level(
        &self,
        _request: SetLevelRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<(), ErrorData> {
        Ok(())
    }

    async fn subscribe(
        &self,
        _request: SubscribeRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<(), ErrorData> {
        Err(no_subscriptions("resources/subscribe"))
    }

    async fn unsubscribe(
        &self,
        _request: UnsubscribeRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<(), ErrorData> {
        Err(no_subscriptions("resources/unsubscribe"))
    }

    async fn get_prompt(
        &self,
        request: rmcp::model::GetPromptRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::GetPromptResponse, ErrorData> {
        let message = format!("Prompt not found {}", request.name);
        Err(ErrorData::new(
            ErrorCode::INVALID_PARAMS,
            message.clone(),
            Some(json!(message)),
        ))
    }

    /// The capabilities leave out `completions`, so the gem refuses it.
    async fn complete(
        &self,
        _request: rmcp::model::CompleteRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::CompleteResult, ErrorData> {
        Err(ErrorData::new(
            ErrorCode::METHOD_NOT_FOUND,
            "Method not found",
            Some(json!(
                "Server does not support completions (required for completion/complete)"
            )),
        ))
    }

    async fn on_custom_request(
        &self,
        request: rmcp::model::CustomRequest,
        _context: RequestContext<RoleServer>,
    ) -> Result<rmcp::model::CustomResult, ErrorData> {
        Err(method_not_found(&request.method))
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let caller = caller(&context)?;
        // `context_now` is listed only for a token that shares context; a
        // call from any other is refused with how to turn it on.
        let mut conn = caller
            .state
            .pool
            .acquire()
            .await
            .map_err(|e| internal(e.into()))?;
        let shares = context::shares(&mut conn, caller.session.id)
            .await
            .map_err(internal)?;
        drop(conn);
        let tools: Vec<Value> = served_tools(&caller)
            .await
            .map_err(internal)?
            .into_iter()
            .filter(|tool| shares || tool.name() != context::TOOL)
            .map(|tool| {
                let mut schema = tool.input_schema();
                schema["$schema"] = json!("https://json-schema.org/draft/2020-12/schema");
                json!({ "name": tool.name(), "description": tool.description(), "inputSchema": schema })
            })
            .collect();
        result(json!({ "tools": tools }))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let caller = caller(&context)?;
        let name = request.name.to_string();
        let Some(tool) = served_tools(&caller)
            .await
            .map_err(internal)?
            .into_iter()
            .find(|t| t.name() == name)
        else {
            return Err(invalid_params(match name.as_str() {
                handoff::TOOL => handoff::NOT_AN_AGENT_RUN.to_string(),
                _ => format!("Tool not found: {name}"),
            }));
        };
        let args = request.arguments.unwrap_or_default();
        let mut schema = tool.input_schema();
        if matches!(tool, Served::Core(_)) {
            workspace::versions::leave_to_tool(&mut schema);
        }
        if let Some(text) = toolbox::argument_problem(&schema, &args) {
            return tool_result(workspace::failure(&text, Map::new()), Vec::new());
        }
        // `rmcp` may serve the call in a task of its own, which the request's
        // writer does not reach.
        let writer = caller.session.writer();
        let reply = changes::as_writer(writer, async {
            match tool {
                Served::Core(tool) if channel_tools::has(tool.name) => {
                    let gone = context.ct.cancelled();
                    channel_tools::call(&caller, tool.name, &args, gone).await
                }
                Served::Core(tool) if tool.name == access::TOOL => {
                    let reply = access::request(&caller, &args).await;
                    reply.map(|reply| (reply, Vec::new()))
                }
                // Boxed, as it is deep.
                Served::Core(tool) => boxed(|| call_allowed(&caller, &tool, args)).await,
                Served::Extension(declared) => call_extension(&caller, &declared, args).await,
            }
        })
        .await;
        let (reply, mut also) = reply.map_err(internal)?;
        if !reply.error && !channel_tools::has(&name) {
            also.extend(channel_tools::unread(&caller).await);
        }
        also.extend(access::outcomes(&caller).await);
        tool_result(caller.readable_reply(reply), also)
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, ErrorData> {
        let caller = caller(&context)?;
        let activity = json!({ "uri": format!("{URI_PREFIX}{ACTIVITY}"), "name": "Activity", "mimeType": "application/json" });
        if !caller.allowed("read:notes") {
            let listed = if caller.allowed(ANY_READ) {
                vec![activity]
            } else {
                vec![]
            };
            return result(json!({ "resources": listed }));
        }
        let rows: Vec<(Uuid, String)> = sqlx::query_as(
            "SELECT id, title FROM pages WHERE account_id = $1 AND archived_at IS NULL \
             ORDER BY updated_at DESC LIMIT 200",
        )
        .bind(caller.account.id)
        .fetch_all(&caller.state.pool)
        .await
        .map_err(|error| internal(error.into()))?;
        let resources: Vec<Value> = std::iter::once(activity)
            .chain(rows.into_iter().map(|(id, title)| {
                json!({ "uri": format!("{URI_PREFIX}notes/{id}"), "name": title, "mimeType": "application/json" })
            }))
            .collect();
        result(json!({ "resources": resources }))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListResourceTemplatesResult, ErrorData> {
        let caller = caller(&context)?;
        let templates: Vec<Value> = RESOURCES
            .iter()
            .filter(|(.., scope)| caller.allowed(scope))
            .map(|(family, ..)| {
                json!({
                    "uriTemplate": format!("{URI_PREFIX}{family}/{{id}}"),
                    "name": family,
                    "description": format!("One {} as JSON, the same shape the REST API answers.", family.trim_end_matches('s')),
                    "mimeType": "application/json",
                })
            })
            .collect();
        result(json!({ "resourceTemplates": templates }))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, ErrorData> {
        let caller = caller(&context)?;
        let uri = request.uri;
        let rest = uri.strip_prefix(URI_PREFIX).unwrap_or(&uri);
        let (family, id) = rest.split_once('/').unwrap_or((rest, ""));
        let not_found = || invalid_params(format!("no resource at {uri}"));
        if family == ACTIVITY && id.is_empty() {
            let mut conn = caller
                .state
                .pool
                .acquire()
                .await
                .map_err(|error| internal(error.into()))?;
            let page = activity_of(&mut conn, &caller, &Map::new())
                .await
                .map_err(internal)?;
            let text = serde_json::to_string_pretty(&page).map_err(|_| internal_error())?;
            let read: ReadResourceResult = result(json!({
                "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }],
            }))?;
            return Ok(read.into());
        }
        let Some((_, table, record_type, _)) = RESOURCES.iter().find(|r| r.0 == family) else {
            return Err(not_found());
        };
        let mut conn = caller
            .state
            .pool
            .acquire()
            .await
            .map_err(|error| internal(error.into()))?;
        let record = match find_record(&mut conn, &caller, table, record_type, id).await {
            Ok(record) => record,
            Err(error) if error.status() == StatusCode::NOT_FOUND => return Err(not_found()),
            Err(error) => return Err(internal(error)),
        };
        let text =
            serde_json::to_string_pretty(&caller.readable(record)).map_err(|_| internal_error())?;
        let read: ReadResourceResult = result(json!({
            "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }],
        }))?;
        Ok(read.into())
    }
}

/// `activity_list`, and the `aquamarine://activity` resource with no
/// arguments: Activity as `GET /activity` answers this client's token.
async fn activity_of(
    conn: &mut PgConnection,
    caller: &Caller,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let sent: activity::Sent =
        serde_json::from_value(Value::Object(args.clone())).map_err(|_| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "after, writer, record_type, record_id and q are text",
            )
        })?;
    let limit = activity::limit_of(args.get("limit"))?;
    let reader = activity::Reader {
        account_id: caller.account.id,
        user_id: caller.user.id,
        identity_id: caller.session.identity_id,
        zone: caller.zone,
        full: caller.session.full(),
        types: activity::readable(|scope| caller.session.allows(scope)),
        at_rest: &caller.state.at_rest,
        app: false,
    };
    activity::list(conn, &reader, &sent, limit).await
}

async fn find_record(
    conn: &mut PgConnection,
    caller: &Caller,
    table: &'static str,
    record_type: &str,
    id: &str,
) -> Result<Value, ApiError> {
    let merges = standing(conn, caller.account.id).await?;
    let id = workspace::find_id(conn, table, caller.account.id, merges.kept(id)).await?;
    let record = workspace::one(conn, &caller.ws(), record_type, id).await?;
    if record_type != "Page" {
        return Ok(record);
    }
    let keys = sealed::keys(
        conn,
        KeySource::Token(&caller.session),
        caller.account.id,
        "pages",
    )
    .await?;
    Ok(workspace::opened(record, keys.as_ref()))
}

/// A tool the MCP server lists: one of `TOOLS`, or an extension's.
enum Served {
    Core(workspace::Tool),
    Extension(Declared),
}

impl Served {
    fn name(&self) -> &str {
        match self {
            Self::Core(tool) => tool.name,
            Self::Extension(declared) => &declared.name,
        }
    }

    fn description(&self) -> String {
        match self {
            Self::Core(tool) => tool.description.to_string(),
            Self::Extension(declared) => {
                format!("{}: {}", declared.install.name, declared.description())
            }
        }
    }

    /// The input schema, an object unless it says otherwise.
    fn input_schema(&self) -> Value {
        match self {
            Self::Core(tool) => {
                let mut schema = tool.input_schema.clone();
                offer_separate(tool.name, &mut schema);
                schema
            }
            Self::Extension(declared) => {
                let mut schema = declared.input();
                if schema.get("type").is_none() {
                    schema["type"] = json!("object");
                }
                existing_records::offer_separate(declared, &mut schema);
                schema
            }
        }
    }
}

/// The tools `McpWorkspace#server` lists for the token: `TOOLS`, then the
/// extension tools, that it has the scope for.
async fn served_tools(caller: &Caller) -> Result<Vec<Served>, ApiError> {
    let mut tools: Vec<Served> = workspace::tools()
        .into_iter()
        .filter(|t| !AI_TOOLS.contains(&t.name) && caller.offers(t))
        .map(Served::Core)
        .collect();
    let mut conn = caller.state.pool.acquire().await?;
    tools.extend(
        extension_tools::declared(&mut conn, caller.account.id)
            .await?
            .into_iter()
            .filter(|d| caller.allowed(&d.extension_scope()))
            .map(Served::Extension),
    );
    Ok(tools)
}

/// `McpWorkspace#call` of an extension tool: a read runs now; a write to an
/// end-to-end encrypted collection runs as `call_encrypted`, and any other
/// write goes through `Ai::Executor`. A write answers, as [`call`] does, the
/// workflows it starts.
async fn call_extension(
    caller: &Caller,
    declared: &Declared,
    args: Map<String, Value>,
) -> Result<(Reply, Vec<String>), ApiError> {
    let pool = &caller.state.pool;
    let ws = caller.ws();
    let session = Some(&caller.session);
    if !declared.write() {
        let mut conn = pool.acquire().await?;
        // Reads only: whatever a read logs is dropped.
        let mut writes = Writes::new(ws.account_id);
        let reply = extension_tools::run(
            &mut conn,
            ws.account_id,
            ws.zone,
            session.map(KeySource::Token),
            &mut writes.changes,
            declared,
            &args,
        )
        .await?;
        return Ok((reply, Vec::new()));
    }
    let mut tx = pool.begin().await?;
    let waits = waits(caller, &mut tx, &declared.extension_scope()).await?;
    let key_ring = caller.session.token_secret().is_some();
    let tool =
        toolbox::workspace_tool(&mut tx, ws.account_id, &declared.name, key_ring, false).await?;
    if let Some(waits) = waits {
        if declared.encrypted() {
            return Ok((workspace::failure(waits.sealed(), Map::new()), Vec::new()));
        }
        let tool = tool.ok_or_else(ApiError::not_found)?;
        let input = Value::Object(args);
        let args = tool.sent_args(&input);
        if !existing_records::separate(declared, &input)
            && let Some(existing) =
                existing_records::find(&mut tx, ws.account_id, declared, &args).await?
        {
            return Ok((
                workspace::failure(&existing.answer(), Map::new()),
                Vec::new(),
            ));
        }
        let suggested = suggest(caller, tx, &tool, args, (waits, None)).await?;
        return Ok((suggested, Vec::new()));
    }
    let (events, reply) = match tool {
        Some(tool) if !declared.encrypted() => {
            let input = Value::Object(args);
            let args = tool.sent_args(&input);
            if !existing_records::separate(declared, &input)
                && let Some(existing) =
                    existing_records::find(&mut tx, ws.account_id, declared, &args).await?
            {
                return Ok((
                    workspace::failure(&existing.answer(), Map::new()),
                    Vec::new(),
                ));
            }
            let summary =
                toolbox::summary(&mut tx, &tool, &args, ws.account_id, ws.zone, session).await?;
            let name = tool.name.as_str();
            let id = record(
                &mut tx,
                caller,
                name,
                Value::Object(args),
                &summary,
                ActionStatus::Proposed,
            )
            .await?;
            let action = actions::reload(&mut tx, id).await?;
            match executor::apply_for_client(&mut tx, &action, &ws, &caller.session).await {
                Ok((events, Some(reply))) => (events, with_receipt(reply, id)),
                Ok((events, None)) => (events, workspace::failure("not found", Map::new())),
                // Dropping the transaction drops the proposed action too.
                Err(Failure::Refused(message)) => {
                    return Ok((workspace::failure(&message, Map::new()), Vec::new()));
                }
                Err(Failure::Api(error)) => return Err(error),
            }
        }
        _ => {
            // Without a key ring the tool is refused before it writes.
            let tool = toolbox::Tool::of_extension(declared.clone());
            left_off::lock_accounts(&mut tx, &[ws.account_id]).await?;
            let (events, reply, _) =
                executor::run_unlogged(&mut tx, &ws, caller.user.id, &caller.session, &tool, &args)
                    .await?;
            if !reply.error && declared.encrypted() {
                let summary = format!(
                    "{}: {} (end-to-end encrypted record)",
                    declared.install.name,
                    declared.tool_name().replace('_', " ")
                );
                let id = args
                    .get("id")
                    .filter(|id| !id.is_null())
                    .or_else(|| reply.structured.as_ref().and_then(|s| s.get("id")))
                    .cloned();
                let arguments = match id {
                    Some(id) => json!({ "id": id }),
                    None => json!({}),
                };
                let id = record(
                    &mut tx,
                    caller,
                    &declared.name,
                    arguments,
                    &summary,
                    ActionStatus::Applied,
                )
                .await?;
                (events, with_receipt(reply, id))
            } else {
                (events, reply)
            }
        }
    };
    let starts = workflows::started_by_write(
        &mut tx,
        ws.account_id,
        caller.user.id,
        caller.session.client_name(),
        events.changed(),
    )
    .await?;
    tx.commit().await?;
    events.send(pool);
    Ok((reply, starts))
}

const SEALED_LOSS: &str = "This workspace is end-to-end encrypted, so this change keeps no \
    copy to undo it with. Show the person what will be lost, then call again with \
    `confirm: true`.";
const SEALED_NOTE_LOSS: &str = "Notes here are end-to-end encrypted. The earlier text is kept \
    for 24 hours or until the note changes again, and only the person can put it back, with \
    Undo in Aquamarine. Show the person what will be lost, then call again with `confirm: true`.";
/// What a client is told after a change to a sealed collection that the
/// person can undo.
const SEALED_UNDO: &str = "You can't undo this. The person can, with Undo in Aquamarine, for 24 \
    hours or until it is changed again.";

/// A change in an end-to-end encrypted collection that would lose text for
/// good, at once or after a day, sent without `confirm: true`.
fn unconfirmed_loss(name: &str, args: &Map<String, Value>) -> bool {
    let loses = match name {
        "events_delete" | "notes_replace_section" => true,
        "notes_update" => args.contains_key("body"),
        "notes_edit_canvas" => workspace::versions::removes_from_canvas(args),
        _ => false,
    };
    loses && args.get("confirm") != Some(&Value::Bool(true))
}

/// [`call`], by the token's own scopes or by what its member allowed beside them.
async fn call_allowed(
    caller: &Caller,
    tool: &workspace::Tool,
    args: Map<String, Value>,
) -> Result<(Reply, Vec<String>), ApiError> {
    if tool.name == "search" && access::serves(&caller.held, tool.name) {
        let own = match caller.allowed(tool.scope) {
            true => Some(boxed(|| call(caller, tool, args.clone())).await?.0),
            false => None,
        };
        if own.as_ref().is_some_and(|own| own.error) {
            return Ok((
                own.unwrap_or_else(|| workspace::failure("", Map::new())),
                Vec::new(),
            ));
        }
        let own = own.and_then(|own| own.structured);
        let found = boxed(|| access::search(caller, &args, own)).await;
        return Ok((workspace::reply(found)?, Vec::new()));
    }
    match boxed(|| access::way(caller, tool, &args)).await? {
        access::Way::Own => boxed(|| call(caller, tool, args)).await,
        access::Way::Read => Ok((
            boxed(|| access::read(caller, tool.name, &args)).await?,
            Vec::new(),
        )),
        access::Way::Refused(why) => Ok((workspace::failure(&why, Map::new()), Vec::new())),
        access::Way::Write(held) => {
            let lent = caller.lent(held.clone());
            // The workflows that it starts are the member's, and not in the project.
            let (reply, _) = boxed(|| call(&lent, tool, args)).await?;
            let reply = access::trimmed_reply(caller, &held, reply).await?;
            Ok((reply, Vec::new()))
        }
    }
}

/// `McpWorkspace#call`: a read runs now; a write goes through
/// `Ai::Executor`, so it is recorded with what undo needs. With a write's
/// answer comes a line for each of the token owner's workflows it starts.
async fn call(
    caller: &Caller,
    tool: &workspace::Tool,
    mut args: Map<String, Value>,
) -> Result<(Reply, Vec<String>), ApiError> {
    let pool = &caller.state.pool;
    let ws = caller.ws();
    let name = tool.name;
    let alone = |reply: Reply| (reply, Vec::new());
    match name {
        "notes_publish" | "notes_unpublish" => {
            let mut tx = pool.begin().await?;
            let Some(waits) = waits(caller, &mut tx, tool.scope).await? else {
                let by = publisher(caller);
                return workspace::publication_in(pool, tx, &by, name, &args)
                    .await
                    .map(alone);
            };
            if sealed_collection(&mut tx, ws.account_id, name).await? {
                return Ok(alone(workspace::failure(waits.sealed(), Map::new())));
            }
            if args.get("password").is_some_and(params::present) {
                return Ok(alone(workspace::failure(SUGGESTED_PASSWORD, Map::new())));
            }
            let tool = toolbox::workspace_tool(&mut tx, ws.account_id, name, false, false)
                .await?
                .ok_or_else(ApiError::not_found)?;
            let args = tool.sent_args(&Value::Object(args));
            return boxed(|| suggest(caller, tx, &tool, args, (waits, None)))
                .await
                .map(alone);
        }
        "notes_publication_get" => {
            return workspace::publication(pool, &publisher(caller), name, &args)
                .await
                .map(alone);
        }
        "search" => {
            let reads_notes = caller.allowed("read:notes");
            let asked =
                workspace::found::asked(pool, ws.account_id, name, &args, reads_notes).await?;
            let _turn = workspace::found::turn().await;
            let mut conn = pool.acquire().await?;
            let query = args.get("query").map(params::to_s).unwrap_or_default();
            let reads = |scope: &str| caller.allowed(scope);
            let found = workspace::search(&mut conn, &ws, &query, reads, &asked).await;
            return workspace::reply(found).map(alone);
        }
        about::TOOL => {
            let _turn = about::turn().await;
            let mut conn = pool.acquire().await?;
            let reader = about::Reader {
                user: caller.user.id,
                preferences: &caller.account.preferences,
                allows: &|scope| caller.allowed(scope),
            };
            let found = about::answer(&mut conn, &ws, &reader, &args).await;
            return workspace::reply(found).map(alone);
        }
        "activity_list" => {
            let mut conn = pool.acquire().await?;
            let listed = activity_of(&mut conn, caller, &args).await;
            return workspace::reply(listed).map(alone);
        }
        context::TOOL => {
            let mut conn = pool.acquire().await?;
            let now = context::for_token(&mut conn, &ws, &caller.session, caller.user.id).await;
            return workspace::reply(now).map(alone);
        }
        "notifications_list" => {
            let mut conn = pool.acquire().await?;
            let unread = args.get("unread") == Some(&Value::Bool(true));
            let listed =
                notifications::list(&mut conn, ws.account_id, caller.user.id, ws.zone).await?;
            let listed = listed
                .into_iter()
                .filter(|n| !unread || n.read_at.is_none())
                .map(|n| serde_json::to_value(n).unwrap_or_default())
                .collect();
            return workspace::reply(Ok(Value::Array(listed))).map(alone);
        }
        "notifications_read" => {
            let id = args.get("id").map(params::to_s).unwrap_or_default();
            let all = args.get("all") == Some(&Value::Bool(true));
            let read = async {
                let id = match (id.is_empty(), all) {
                    (false, _) => Some(Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?),
                    (true, true) => None,
                    (true, false) => {
                        return Err(ApiError::new(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            "give id, or all: true",
                        ));
                    }
                };
                let user = caller.user.id;
                let mut tx = pool.begin().await?;
                if let Some(id) = id {
                    let mine = sqlx::query(&format!("{} AND n.id = $3", notifications::VISIBLE))
                        .bind(ws.account_id)
                        .bind(user)
                        .bind(id)
                        .fetch_optional(&mut *tx)
                        .await?;
                    if mine.is_none() {
                        return Err(ApiError::not_found());
                    }
                }
                let events = notifications::mark_read(&mut tx, ws.account_id, user, id).await?;
                let listed = notifications::list(&mut tx, ws.account_id, user, ws.zone).await?;
                tx.commit().await?;
                events.send(pool);
                Ok(Value::Array(
                    listed
                        .into_iter()
                        .map(|n| serde_json::to_value(n).unwrap_or_default())
                        .collect(),
                ))
            };
            return workspace::reply(read.await).map(alone);
        }
        "workflows_list" => {
            let mut conn = pool.acquire().await?;
            let listed = workflows::watching(
                &mut conn,
                ws.account_id,
                caller.user.id,
                caller.session.allows("read:tags"),
            )
            .await?;
            return workspace::reply(Ok(Value::Array(listed))).map(alone);
        }
        "workflows_run" => {
            let asked = async {
                let input = workflows::call_input(args.get("input"))?;
                let workflow = args.get("workflow").map(params::to_s).unwrap_or_default();
                runs::rate_limited(&caller.state, caller.user.id)?;
                let run = workflows::ask(
                    pool,
                    &caller.session,
                    ws.account_id,
                    &caller.user,
                    &workflow,
                    input,
                )
                .await?;
                Ok(json!({ "run_id": run.to_string() }))
            };
            return workspace::reply(asked.await).map(alone);
        }
        "agents_list" => {
            let mut conn = pool.acquire().await?;
            let listed = agents::for_client(&mut conn, ws.account_id, caller.user.id).await;
            return workspace::reply(listed.map(Value::Array)).map(alone);
        }
        "ask_agent" => {
            let asked = async {
                let input = workflows::call_input(args.get("input"))?;
                let agent = args.get("agent").map(params::to_s).unwrap_or_default();
                runs::rate_limited(&caller.state, caller.user.id)?;
                let run = agents::ask_from_outside(
                    pool,
                    &caller.session,
                    ws.account_id,
                    &caller.user,
                    &agent,
                    input,
                )
                .await?;
                Ok(json!({ "run_id": run.to_string() }))
            };
            return workspace::reply(asked.await).map(alone);
        }
        "workflows_propose" => {
            let params = params::Params(args.clone());
            let session = &caller.session;
            let user = &caller.user;
            let proposed =
                workflows::propose(pool, session, ws.account_id, user, ws.zone, &params).await;
            return workspace::reply(proposed).map(alone);
        }
        _ if !tool.write => {
            let asked = workspace::found::asked(pool, ws.account_id, name, &args, true).await?;
            let query = args.get("query").map(params::to_s).unwrap_or_default();
            let _turn = match name {
                "notes_list" if !query.is_empty() => workspace::found::turn().await,
                _ => None,
            };
            let mut conn = pool.acquire().await?;
            // Reads only: whatever a read logs is dropped.
            let mut writes = Writes::of(ws.account_id, caller.user.id);
            let keys_from = Some(KeySource::Token(&caller.session));
            return workspace::run(&mut conn, &ws, keys_from, &mut writes, name, &args, &asked)
                .await
                .map(alone);
        }
        _ => {}
    }
    let mut tx = pool.begin().await?;
    // Before `waits`, which would hold the repeat of a change already made.
    if let Some(reply) = repeated(caller, &mut tx, tool, &args).await? {
        return Ok(alone(reply));
    }
    let waits = waits(caller, &mut tx, tool.scope).await?;
    if let Some(held) = &caller.lent {
        left_off::lock_accounts(&mut tx, &[ws.account_id]).await?;
        let checked = boxed(|| access::check(&mut tx, &ws, held, name, &args, true)).await?;
        if let Err(why) = checked {
            let why = why.unwrap_or_else(|| "It is no longer in the project.".into());
            let why = format!("Nothing was changed. {why}");
            return Ok(alone(workspace::failure(&why, Map::new())));
        }
    }
    let sealed = sealed_collection(&mut tx, ws.account_id, name).await?;
    if sealed && let Some(waits) = waits {
        return Ok(alone(workspace::failure(waits.sealed(), Map::new())));
    }
    let key_ring = caller.session.token_secret().is_some();
    let tool = toolbox::workspace_tool(&mut tx, ws.account_id, name, key_ring, false)
        .await?
        .ok_or_else(ApiError::not_found)?;
    toolbox::whole_days(&tool, &mut args, ws.zone);
    if let Some(refused) = clock_words::refused(&mut tx, &ws, caller.user.id, &tool, &args).await? {
        return Ok(alone(workspace::failure(&refused, Map::new())));
    }
    let mut args = tool.sent_args(&Value::Object(args));
    let mut loses = None;
    if own_collections::named(name) {
        if name == own_collections::CHANGE
            && args.get("records").is_some_and(params::present)
            && auth::reads_decrypted_notes(&mut tx, &caller.session, ws.account_id).await?
        {
            return Ok(alone(workspace::failure(SEALED_RECORDS, Map::new())));
        }
        let user = caller.user.id;
        match boxed(|| own_collections::trial(&mut tx, &ws, user, name, &mut args)).await {
            Ok(Trial::Goes(why)) => loses = why,
            Ok(Trial::Same(as_it_is)) => return workspace::reply(Ok(as_it_is)).map(alone),
            Err(error) => {
                let sent = (name, &args);
                let told =
                    boxed(|| own_collections::told(&mut tx, ws.account_id, sent, error)).await?;
                return Ok(alone(workspace::failure(&told, Map::new())));
            }
        }
    }
    if let Some(waits) = waits.or(loses.map(|_| Waits::Loses)) {
        return boxed(|| suggest(caller, tx, &tool, args, (waits, loses)))
            .await
            .map(alone);
    }
    // Only for the card of a change that waits.
    if own_collections::named(name) {
        args.remove("why");
    }
    if sealed && unconfirmed_loss(name, &args) {
        let why = match name.starts_with("notes_") {
            true => SEALED_NOTE_LOSS,
            false => SEALED_LOSS,
        };
        return Ok(alone(workspace::failure(why, Map::new())));
    }
    let (events, reply) = if sealed {
        left_off::lock_accounts(&mut tx, &[ws.account_id]).await?;
        let (events, reply, undo) =
            executor::run_unlogged(&mut tx, &ws, caller.user.id, &caller.session, &tool, &args)
                .await?;
        if reply.error {
            (events, reply)
        } else {
            let id = args
                .get("id")
                .filter(|id| !id.is_null())
                .or_else(|| reply.structured.as_ref().and_then(|s| s.get("id")))
                .cloned();
            let arguments = match id {
                Some(id) => json!({ "id": id }),
                None => json!({}),
            };
            let summary = format!("{} (end-to-end encrypted)", name.replace('_', " "));
            let id = record(
                &mut tx,
                caller,
                name,
                arguments,
                &summary,
                ActionStatus::Applied,
            )
            .await?;
            let mut reply = with_receipt(reply, id);
            if let Some(undo) = undo {
                sqlx::query("UPDATE ai_actions SET undo = $2 WHERE id = $1")
                    .bind(id)
                    .bind(undo)
                    .execute(&mut *tx)
                    .await?;
                reply = with_field(reply, "undo", json!(SEALED_UNDO));
            }
            (events, reply)
        }
    } else {
        let summary = toolbox::summary(
            &mut tx,
            &tool,
            &args,
            ws.account_id,
            ws.zone,
            Some(&caller.session),
        )
        .await?;
        let id = record(
            &mut tx,
            caller,
            name,
            Value::Object(args),
            &summary,
            ActionStatus::Proposed,
        )
        .await?;
        let action = actions::reload(&mut tx, id).await?;
        match executor::apply_for_client(&mut tx, &action, &ws, &caller.session).await {
            Ok((events, Some(reply))) => (events, with_receipt(reply, id)),
            Ok((events, None)) => (events, workspace::failure("not found", Map::new())),
            // Dropping the transaction drops the proposed action too.
            Err(Failure::Refused(message)) => {
                return Ok(alone(workspace::failure(&message, Map::new())));
            }
            Err(Failure::Api(error)) => return Err(error),
        }
    };
    let starts = workflows::started_by_write(
        &mut tx,
        ws.account_id,
        caller.user.id,
        caller.session.client_name(),
        events.changed(),
    )
    .await?;
    tx.commit().await?;
    events.send(pool);
    Ok((reply, starts))
}

/// The tools whose repeated calls answer with the first item, with the item's
/// table and the scope that reads it.
const REPEATABLE: &[(&str, &str, &str)] = &[
    ("tasks_create", "tasks", "read:tasks"),
    ("notes_create", "pages", "read:notes"),
    ("events_create", "calendar_events", "read:calendar"),
];
/// For how long a client's same call counts as sent again.
const REPEAT_WINDOW: TimeDelta = TimeDelta::minutes(10);

const ALREADY_MADE: &str = "An earlier call with the same arguments made this, so nothing was \
    added. To make a second one, call again with `separate` true.";
const ALREADY_WAITING: &str = "Nothing has changed yet. The same change already waits for the \
    person to accept it in Aquamarine. Don't send it again. To suggest a second one, call again \
    with `separate` true.";

/// Adds `separate` to the schema of a tool in [`REPEATABLE`]. The tool's own
/// schema lacks it, so `sent_args` keeps it out of the stored arguments.
fn offer_separate(name: &str, schema: &mut Value) {
    if REPEATABLE.iter().any(|(tool, ..)| *tool == name) {
        schema["properties"][existing_records::SEPARATE] = json!({ "type": "boolean", "description": "Only after an answer said that the same call was already made, and you want a second one: true." });
    }
}

/// The answer to a create that this client sent before within
/// [`REPEAT_WINDOW`], most likely because it lost the first answer: the item
/// it made, or the suggestion that waits. A client is known as `changes::calls`
/// knows it.
///
/// Takes the client's own lock, so that the same call sent twice at once waits
/// for the first. It is always taken before `actions::suggestions_lock` and any
/// row lock, and nothing that holds one of those takes it.
async fn repeated(
    caller: &Caller,
    conn: &mut PgConnection,
    tool: &workspace::Tool,
    args: &Map<String, Value>,
) -> Result<Option<Reply>, ApiError> {
    let (ws, name) = (caller.ws(), tool.name);
    let Some((_, table, read)) = REPEATABLE.iter().find(|(tool, ..)| *tool == name) else {
        return Ok(None);
    };
    if existing_records::says_separate(args.get(existing_records::SEPARATE))
        || sealed_collection(conn, ws.account_id, name).await?
    {
        return Ok(None);
    }
    let Some(tool) = toolbox::workspace_tool(conn, ws.account_id, name, false, false).await? else {
        return Ok(None);
    };
    let mut args = args.clone();
    toolbox::whole_days(&tool, &mut args, ws.zone);
    let sent = tool.sent_args(&Value::Object(args.clone()));
    // An argument the tool doesn't have isn't kept, so it can't be compared.
    if args
        .keys()
        .any(|key| key != existing_records::SEPARATE && !sent.contains_key(key))
    {
        return Ok(None);
    }
    let args = Value::Object(sent);
    let session = &caller.session;
    let client = session.outside().then(|| session.client());
    let holder = client.map_or_else(|| session.id.to_string(), str::to_string);
    let lock = format!("creates:{}:{}:{holder}", ws.account_id, caller.user.id);
    client_ids::xact_lock(conn, &lock).await?;
    let since = time::now() - REPEAT_WINDOW;
    // What it made may have left the project that a lent caller is kept in.
    if session.allows(read) && caller.lent.is_none() {
        let active = if *table == "pages" {
            "AND i.archived_at IS NULL"
        } else {
            ""
        };
        // The change log has the client's name even after its token is gone. An
        // accepted suggestion is logged as the member's, so its token says.
        // `recent` and a plan made for these values keep the planner on the
        // index by time: it else reads every change of the member.
        let first: Option<(Uuid, Uuid)> = sqlx::query_as(&format!(
            "WITH recent AS MATERIALIZED (SELECT * FROM ai_actions WHERE account_id = $1 \
               AND client IS NOT NULL AND created_at > $5 AND tool = $3 AND status = 'applied') \
             SELECT a.id, i.id FROM recent a \
             JOIN {table} i ON i.id = (a.result ->> 'id')::uuid {active} \
             WHERE a.user_id = $2 AND a.arguments = $4 AND (a.session_id = $6 \
               OR EXISTS (SELECT 1 FROM changes c WHERE c.account_id = $1 AND c.record_id = i.id \
                 AND c.action = 'created' AND c.caller = $7) \
               OR (a.suggested AND {OF_CLIENT})) \
             ORDER BY a.created_at, a.id LIMIT 1"
        ))
        .bind(ws.account_id)
        .bind(caller.user.id)
        .bind(name)
        .bind(&args)
        .bind(since)
        .bind(session.id)
        .bind(client)
        .persistent(false)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some((action, item)) = first {
            match workspace::created(conn, &ws, name, item).await {
                Ok(mut data) => {
                    data["already_made"] = json!(ALREADY_MADE);
                    return Ok(Some(with_receipt(workspace::reply(Ok(data))?, action)));
                }
                // Deleted just now.
                Err(error) if error.status() == StatusCode::NOT_FOUND => {}
                Err(error) => return Err(error),
            }
        }
    }
    let waiting: Option<Uuid> = sqlx::query_scalar(&format!(
        "SELECT a.id FROM ai_actions a WHERE a.account_id = $1 AND a.user_id = $2 \
         AND a.tool = $3 AND a.arguments = $4 AND a.created_at > $5 \
         AND a.suggested AND a.status = 'proposed' AND (a.session_id = $6 OR {OF_CLIENT}) \
         ORDER BY a.created_at, a.id LIMIT 1"
    ))
    .bind(ws.account_id)
    .bind(caller.user.id)
    .bind(name)
    .bind(&args)
    .bind(since)
    .bind(session.id)
    .bind(client)
    .fetch_optional(&mut *conn)
    .await?;
    waiting
        .map(|id| workspace::reply(Ok(waiting_answer(id, ALREADY_WAITING))))
        .transpose()
}

/// Whether a token of the client `$7` left the suggestion `a`.
const OF_CLIENT: &str = "EXISTS (SELECT 1 FROM sessions s WHERE s.id = a.session_id \
    AND COALESCE(s.client, a.client) = $7)";

/// Whether the notes or events that the workspace tool `name` works on are
/// end-to-end encrypted.
async fn sealed_collection(
    conn: &mut PgConnection,
    account: Uuid,
    name: &str,
) -> Result<bool, ApiError> {
    let collection = match name.split('_').next() {
        Some("notes") => "pages",
        Some("events") => "calendar_events",
        _ => return Ok(false),
    };
    Ok(sealed::current_version(conn, account, collection)
        .await?
        .is_some())
}

/// The changes that one client of a member may make in a workspace within
/// [`BURST_WINDOW`] before the next ones wait.
const BURST: i64 = 20;
const BURST_WINDOW: TimeDelta = TimeDelta::minutes(10);

/// Why a client's write waits for the member.
#[derive(Clone, Copy)]
enum Waits {
    /// The client may only suggest there.
    Level,
    /// It made [`BURST`] changes within [`BURST_WINDOW`].
    Burst,
    /// It would take values of a collection out of sight.
    Loses,
}

impl Waits {
    /// The refusal of a write to end-to-end encrypted data, which can't wait.
    fn sealed(self) -> &'static str {
        match self {
            Self::Level => SEALED_SUGGESTION,
            Self::Burst => SEALED_BURST,
            Self::Loses => SEALED_LOSES,
        }
    }
}

/// Whether a write that needs `scope` waits, asked before `conn`'s transaction
/// locks anything but what [`repeated`] does. The lock is held until a direct
/// write is committed, so that calls at the same moment count one another.
async fn waits(
    caller: &Caller,
    conn: &mut PgConnection,
    scope: &str,
) -> Result<Option<Waits>, ApiError> {
    if caller.grant(scope) == Grant::Suggest {
        return Ok(Some(Waits::Level));
    }
    if !caller.session.outside() {
        return Ok(None);
    }
    actions::suggestions_lock(conn, caller.user.id).await?;
    let since = time::now() - BURST_WINDOW;
    let made = changes::calls(conn, caller.account.id, &caller.session.writer(), since).await?;
    Ok((made >= BURST).then_some(Waits::Burst))
}

const SEALED_BURST: &str = "Nothing was changed. You made many changes in a short time, so your \
    next ones wait for the person, and a change to end-to-end encrypted data can't wait. Try \
    again in ten minutes.";
const SEALED_LOSES: &str = "Nothing was changed. This would take values out of sight, so it must \
    wait for the person, and a change that waits would be kept here as readable text. Ask the \
    person to make it.";
const SEALED_RECORDS: &str = "Nothing was changed. Notes are end-to-end encrypted, so a collection \
    must be encrypted before this token adds records to it. Use the collection's own tools then.";
const SEALED_SUGGESTION: &str = "Nothing was changed. This data is end-to-end encrypted, and a \
    change that waits for the person would be kept here as readable text. Ask the person to make \
    the change, or to let you change this data.";
/// Names nothing, as the token may not reach what the refusal was about.
const REFUSED_BEFORE: &str = "Nothing was changed. The person doesn't want this suggestion, so \
    don't make it again.";
const SUGGESTED_PASSWORD: &str = "Nothing was changed. A suggestion can't hold a password. \
    Suggest publishing without it, and ask the person to set the password.";
const WAITING: &str = "Nothing has changed yet. This change waits for the person to accept it in \
    Aquamarine. Don't send it again.";
/// The suggestions of outside agents that may wait for one member, and the
/// bytes of JSON that one, and all of them, may hold: `GET /needs` answers
/// them whole.
const MAX_WAITING: i64 = 100;
const MAX_SUGGESTION_BYTES: usize = 1024 * 1024;
const MAX_WAITING_BYTES: usize = 4 * MAX_SUGGESTION_BYTES;

/// Keeps a write that `waits` as a waiting change. The
/// write runs first and is rolled back, so what it would refuse is refused
/// now, and only what can be saved waits. `why`: what its card says of that.
async fn suggest(
    caller: &Caller,
    mut tx: sqlx::Transaction<'static, sqlx::Postgres>,
    tool: &toolbox::Tool,
    mut fields: Map<String, Value>,
    (waits, why): (Waits, Option<&'static str>),
) -> Result<Reply, ApiError> {
    let ws = caller.ws();
    let refused = |text: &str| Ok(workspace::failure(text, Map::new()));
    // Its text would be readable here, though its caller can read notes that
    // the server can't.
    if auth::reads_decrypted_notes(&mut tx, &caller.session, ws.account_id).await? {
        return refused(waits.sealed());
    }
    let size = json!(fields).to_string().len();
    if size > MAX_SUGGESTION_BYTES {
        return refused(&format!(
            "Nothing was changed. This suggestion is larger than {} MB, the most that one may \
             hold. Send the text in smaller parts, each as its own suggestion.",
            MAX_SUGGESTION_BYTES >> 20
        ));
    }
    actions::suggestions_lock(&mut tx, caller.user.id).await?;
    // Recording the change holds the workspace's row, which removing a member
    // locks before the records.
    left_off::lock_accounts(&mut tx, &[ws.account_id]).await?;
    let (waiting, bytes): (i64, i64) = sqlx::query_as(
        "SELECT count(*), COALESCE(sum(octet_length(arguments::text)), 0)::bigint \
         FROM ai_actions WHERE account_id = $1 AND user_id = $2 AND suggested \
         AND status = 'proposed'",
    )
    .bind(ws.account_id)
    .bind(caller.user.id)
    .fetch_one(&mut *tx)
    .await?;
    if waiting >= MAX_WAITING {
        return refused(&format!(
            "Nothing was changed. {MAX_WAITING} suggested changes already wait for the person. \
             Try again once they have decided some of them."
        ));
    }
    if usize::try_from(bytes).unwrap_or(usize::MAX) + size > MAX_WAITING_BYTES {
        return refused(&format!(
            "Nothing was changed. The suggested changes that wait for the person may hold {} MB \
             together, and this one doesn't fit. Ask the person to decide some of them, or \
             suggest less text.",
            MAX_WAITING_BYTES >> 20
        ));
    }
    let session = Some(&caller.session);
    let warning = publication_warning(&mut tx, caller, &tool.name, &mut fields).await?;
    let summary = toolbox::summary(&mut tx, tool, &fields, ws.account_id, ws.zone, session).await?;
    let args = Value::Object(fields.clone());
    let base = actions::suggestion_base(&mut tx, &ws, &tool.name, &args).await?;
    // Under the lock on the note, so the list is of the text it is checked for.
    if let Err(error) = actions::list_tasks(&mut tx, &ws, &tool.name, &mut fields).await {
        return workspace::reply(Err(error));
    }
    let args = Value::Object(fields.clone());
    let by = (ws.account_id, caller.user.id);
    if corrections::was_refused(&mut tx, by, (tool, &args, &summary)).await? {
        return refused(REFUSED_BEFORE);
    }
    let proposed = ActionStatus::Proposed;
    let id = record(&mut tx, caller, &tool.name, args, &summary, proposed).await?;
    sqlx::query("SAVEPOINT suggestion")
        .execute(&mut *tx)
        .await?;
    let tried = if workspace::PUBLICATION_TOOLS.contains(&tool.name.as_str()) {
        let by = publisher(caller);
        match workspace::change_publication(&mut tx, &by, &tool.name, &fields).await {
            Ok(_) => None,
            Err(error) => Some(workspace::reply(Err(error))?),
        }
    } else {
        let action = actions::reload(&mut tx, id).await?;
        // The twin can be in another project, which this caller may not hear of.
        let twin = match caller.lent {
            Some(_) => Ok(()),
            None => executor::refuse_twin(&mut tx, &action, &ws).await,
        };
        match twin {
            Ok(()) => {}
            Err(Failure::Refused(message)) => {
                return refused(&format!(
                    "{message} Nothing was changed; don't suggest it again."
                ));
            }
            Err(Failure::Api(error)) => return Err(error),
        }
        match boxed(|| executor::apply_for_client(&mut tx, &action, &ws, &caller.session)).await {
            Ok((_, Some(reply))) => reply.error.then_some(reply),
            Ok((_, None)) => return refused("not found"),
            Err(Failure::Refused(message)) => return refused(&message),
            Err(Failure::Api(error)) => return Err(error),
        }
    };
    // Dropping the transaction drops the waiting change too.
    if let Some(refusal) = tried {
        return Ok(refusal);
    }
    sqlx::query("ROLLBACK TO SAVEPOINT suggestion")
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE ai_actions SET suggested = true, page_updated_at = $2, wait_reason = $3, \
         burst_id = md5(account_id || '/' || user_id || '/' || $4)::uuid \
         WHERE id = $1",
    )
    .bind(id)
    .bind(base)
    .bind(warning.or(why.map(str::to_string)))
    .bind(matches!(waits, Waits::Burst).then(|| caller.session.client()))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    workspace::reply(Ok(waiting_answer(id, WAITING)))
}

fn waiting_answer(suggestion: Uuid, message: &str) -> Value {
    json!({
        "status": "waiting",
        "applied": false,
        "suggestion_id": suggestion.to_string(),
        "message": message,
    })
}

/// The titles a suggestion's warning names; the rest are counted.
const WARNED: usize = 5;

/// What an agent's `confirm` would let a suggested publication skip, for the
/// member to read before accepting. One that skips nothing now is left out
/// of `args`, so accepting still says what stopped working since.
async fn publication_warning(
    conn: &mut sqlx::PgConnection,
    caller: &Caller,
    name: &str,
    args: &mut Map<String, Value>,
) -> Result<Option<String>, ApiError> {
    let (key, listed, warning) = match name {
        "notes_publish" => ("confirm", "items", "Some links will not work for visitors"),
        "notes_unpublish" => (
            "confirm_takedown",
            "linked_from",
            "Other published notes link to this one",
        ),
        _ => return Ok(None),
    };
    let Some(confirm) = args.remove(key) else {
        return Ok(None);
    };
    sqlx::query("SAVEPOINT unconfirmed")
        .execute(&mut *conn)
        .await?;
    let tried = workspace::change_publication(conn, &publisher(caller), name, args).await;
    sqlx::query("ROLLBACK TO SAVEPOINT unconfirmed")
        .execute(&mut *conn)
        .await?;
    let Err(error) = tried else {
        return Ok(None);
    };
    let mut titles: Vec<&str> = Vec::new();
    for item in error.body()[listed].as_array().into_iter().flatten() {
        let title = item["title"].as_str().unwrap_or_default();
        if item["blocking"] != json!(false) && !titles.contains(&title) {
            titles.push(title);
        }
    }
    if titles.is_empty() {
        return Ok(None);
    }
    args.insert(key.into(), confirm);
    let more = titles.len().saturating_sub(WARNED);
    titles.truncate(WARNED);
    let more = if more > 0 {
        format!(" and {more} more")
    } else {
        String::new()
    };
    Ok(Some(format!("{warning}: {}{more}.", titles.join(", "))))
}

/// A write's answer with the id of its receipt in Activity, which is its
/// change's own: an MCP client's change belongs to no run.
fn with_receipt(reply: Reply, action: Uuid) -> Reply {
    with_field(reply, "receipt_id", json!(format!("a:{action}")))
}

fn with_field(mut reply: Reply, key: &str, value: Value) -> Reply {
    // A list's text is the bare array, which has no room for it.
    let Ok(Value::Object(mut data)) = serde_json::from_str::<Value>(&reply.text) else {
        return reply;
    };
    if reply.error {
        return reply;
    }
    data.insert(key.into(), value);
    reply.text = serde_json::to_string(&data).unwrap_or_default();
    reply.structured = Some(Value::Object(data));
    reply
}

/// An MCP client's change in the change list (`AiAction`).
async fn record(
    conn: &mut PgConnection,
    caller: &Caller,
    tool: &str,
    arguments: Value,
    summary: &str,
    status: ActionStatus,
) -> Result<Uuid, ApiError> {
    let client = caller
        .session_name
        .as_deref()
        .filter(|n| !params::blank(n))
        .unwrap_or("MCP client");
    let now = time::now();
    let applied_at = (status == ActionStatus::Applied).then_some(now);
    Ok(sqlx::query_scalar(
        "INSERT INTO ai_actions (user_id, account_id, session_id, client, tool, arguments, \
         summary, status, applied_at, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING id",
    )
    .bind(caller.user.id)
    .bind(caller.account.id)
    .bind(caller.session.id)
    .bind(client)
    .bind(tool)
    .bind(arguments)
    .bind(summary)
    .bind(status.as_str())
    .bind(applied_at)
    .bind(now)
    .fetch_one(&mut *conn)
    .await?)
}

fn publisher(caller: &Caller) -> Publisher<'_> {
    Publisher {
        account_id: caller.account.id,
        preferences: &caller.account.preferences,
        user_id: caller.user.id,
        user_name: &caller.user.name,
        zone: caller.zone,
        full_session: caller.session.full(),
        maker: Maker::mcp_client(caller.session.client_name()),
    }
}

/// The MCP tools and resources as /docs/mcp lists them, built from the
/// served definitions. Required arguments come first.
pub(crate) fn reference() -> (Vec<Value>, Vec<Value>) {
    let tools = workspace::tools()
        .into_iter()
        .filter(|t| !AI_TOOLS.contains(&t.name))
        .map(|tool| {
            let mut schema = tool.input_schema;
            offer_separate(tool.name, &mut schema);
            let required = schema["required"].as_array().cloned().unwrap_or_default();
            let mut arguments: Vec<(bool, Value)> = schema["properties"]
                .as_object()
                .map(|properties| {
                    properties
                        .iter()
                        .map(|(name, property)| {
                            let needed = required.contains(&json!(name));
                            let argument = json!({
                                "name": name,
                                "type": schema_type(property),
                                "required": needed,
                                "description": property["description"],
                            });
                            (needed, argument)
                        })
                        .collect()
                })
                .unwrap_or_default();
            arguments.sort_by_key(|(needed, _)| !needed);
            let scope = match tool.scope {
                ANY_READ => "any_read",
                ANY_WRITE => "any_write",
                access::ANY_TOKEN => "any_token",
                scope => scope,
            };
            json!({
                "name": tool.name,
                "scope": scope,
                "description": tool.description,
                "arguments": arguments.into_iter().map(|(_, a)| a).collect::<Vec<_>>(),
            })
        })
        .collect();
    let resources = RESOURCES
        .iter()
        .map(|(family, _, _, scope)| {
            json!({
                "uri": format!("{URI_PREFIX}{family}/{{id}}"),
                "singular": family.trim_end_matches('s'),
                "scope": scope,
            })
        })
        .collect();
    (tools, resources)
}

/// `DocsHelper#schema_type`.
fn schema_type(schema: &Value) -> String {
    if let Some(values) = schema["enum"].as_array() {
        let values: Vec<&str> = values.iter().filter_map(Value::as_str).collect();
        return format!("one of {}", values.join(", "));
    }
    // A nullable argument's type is `[type, "null"]`.
    let mut kind = match &schema["type"] {
        Value::Array(types) => types
            .iter()
            .filter_map(Value::as_str)
            .find(|t| *t != "null")
            .unwrap_or_default(),
        other => other.as_str().unwrap_or_default(),
    }
    .to_string();
    if kind == "array"
        && let Some(items) = schema["items"]["type"].as_str()
    {
        kind = format!("array of {items}");
    }
    if let (Some(min), Some(max)) = (schema["minimum"].as_i64(), schema["maximum"].as_i64()) {
        kind = format!("{kind} {min}\u{2013}{max}");
    }
    kind
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_encrypted_change_that_loses_text_needs_confirm() {
        let cases = [
            ("events_delete", json!({ "id": "e" }), true),
            (
                "events_delete",
                json!({ "id": "e", "confirm": true }),
                false,
            ),
            (
                "events_delete",
                json!({ "id": "e", "confirm": "true" }),
                true,
            ),
            ("notes_update", json!({ "id": "p", "body": "new" }), true),
            ("notes_update", json!({ "id": "p", "title": "x" }), false),
            (
                "notes_replace_section",
                json!({ "id": "p", "heading": "h", "text": "t" }),
                true,
            ),
            ("notes_append", json!({ "id": "p", "text": "t" }), false),
            (
                "notes_edit_canvas",
                json!({ "id": "p", "remove": ["a"] }),
                true,
            ),
            (
                "notes_edit_canvas",
                json!({ "id": "p", "disconnect": ["e"], "confirm": true }),
                false,
            ),
            (
                "notes_edit_canvas",
                json!({ "id": "p", "place": [{ "card": "a", "x": 0 }], "remove": [] }),
                false,
            ),
            ("events_update", json!({ "id": "e", "title": "x" }), false),
        ];
        for (name, args, expected) in cases {
            assert_eq!(
                unconfirmed_loss(name, args.as_object().unwrap()),
                expected,
                "{name} {args}"
            );
        }
    }
}
