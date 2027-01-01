//! `/ai/providers` (`Api::V1::Ai::ProvidersController`): the model
//! endpoints a user set up: Anthropic, or anything that speaks the OpenAI
//! chat completions API. The key leaves the server only to the member's own
//! signed-in device, for a workflow run that device drives (`key`).
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use aquamarine_core::api::ai::{Provider, TestResult};
use aquamarine_core::failure::Failure;
use aquamarine_core::provider_error::{self, Endpoint};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::agent::Failed;
use super::{
    base_url, base_url_problem, decrypt, http_config, internal, key_hint, require_ai_enabled,
    set_secret, stream, stream_http_config, text_param,
};
use crate::auth::{Controller, Ctx, Rule, Session};
use crate::params::{self, Params, Patch};
use crate::{ApiError, AppState, encryption, outbound, time};

/// What a provider write may set, besides the key.
#[derive(Deserialize, Default)]
#[serde(default)]
struct ProviderPatch {
    name: Patch<String>,
    kind: Patch<String>,
    base_url: Patch<String>,
    model: Patch<String>,
    selected: Patch<bool>,
    local: Patch<bool>,
}

/// What a provider write sends for the key.
#[derive(Deserialize, Default)]
#[serde(default)]
struct KeyPatch {
    #[serde(deserialize_with = "super::scalar")]
    api_key: Option<Value>,
    #[serde(deserialize_with = "super::flag")]
    clear_key: bool,
}

pub struct ProvidersController;

impl Controller for ProvidersController {
    const PATH: &'static str = "ai/providers";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

/// `GET /ai/providers/:id/key`, which a self-hosted runner reaches too.
pub struct ProviderKeyController;

impl Controller for ProviderKeyController {
    const PATH: &'static str = ProvidersController::PATH;
    const READ: Rule = ProvidersController::READ;
    const WRITE: Rule = ProvidersController::WRITE;
    const RUNNER_READ: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/providers", get(index).post(create))
        .route(
            "/ai/providers/{id}",
            patch(update).put(update).delete(destroy),
        )
        .route("/ai/providers/{id}/test", post(test))
        .route("/ai/providers/{id}/key", get(key))
}

const KINDS: &[&str] = &["anthropic", "openai"];

/// `AiProvider::DEFAULT_BASE_URLS`.
fn default_base_url(kind: &str) -> &'static str {
    if kind == "anthropic" {
        "https://api.anthropic.com"
    } else {
        "https://api.openai.com/v1"
    }
}

/// `AiProvider::REQUEST_PATHS`: what the clients append to the base URL.
fn request_path(kind: &str) -> Option<&'static str> {
    match kind {
        "anthropic" => Some("/v1/messages"),
        "openai" => Some("/chat/completions"),
        _ => None,
    }
}

const COLUMNS: &str = "id, name, kind, base_url, model, api_key, selected, local, created_at";

/// A provider as stored, or as a request left it before validation. Holds
/// the clear key, so it has no `Debug`.
#[derive(Clone)]
pub(crate) struct Stored {
    pub(crate) id: Uuid,
    name: Option<String>,
    kind: Option<String>,
    base_url: Option<String>,
    model: Option<String>,
    api_key: Option<String>,
    selected: bool,
    /// The member's device calls it and the server never does, so its
    /// address may be one only that device reaches, such as localhost.
    pub(crate) local: bool,
    created_at: NaiveDateTime,
    /// The connection of its last streamed request, for the next step of the
    /// run that loaded it.
    kept: outbound::Kept,
}

impl Stored {
    fn from(row: &PgRow) -> Result<Self, ApiError> {
        Ok(Self {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            kind: row.try_get("kind")?,
            base_url: row.try_get("base_url")?,
            model: row.try_get("model")?,
            api_key: decrypt(row.try_get("api_key")?)?,
            selected: row.try_get("selected")?,
            local: row.try_get("local")?,
            created_at: row.try_get("created_at")?,
            kept: outbound::Kept::default(),
        })
    }

    pub(super) fn kind(&self) -> &str {
        self.kind.as_deref().unwrap_or("")
    }

    pub(crate) fn name(&self) -> &str {
        self.name.as_deref().unwrap_or("")
    }

    pub(crate) fn model(&self) -> &str {
        self.model.as_deref().unwrap_or("")
    }

    /// The same endpoint and key with another model.
    pub(super) fn with_model(&self, model: &str) -> Self {
        Self {
            model: Some(model.into()),
            ..self.clone()
        }
    }

    /// `params.permit(:name, :kind, :base_url, :model, :api_key, :selected)`,
    /// assigned, then `before_validation`. The caller decides about the key.
    fn assign(&mut self, params: &Params) -> Result<(), ApiError> {
        let p: ProviderPatch = params.parse()?;
        p.name.set(&mut self.name);
        p.kind.set(&mut self.kind);
        p.base_url.set(&mut self.base_url);
        p.model.set(&mut self.model);
        // A null changes nothing: the column cannot hold one.
        if let Some(Some(selected)) = p.selected.sent() {
            self.selected = selected;
        }
        if let Some(Some(local)) = p.local.sent() {
            self.local = local;
        }
        Ok(())
    }

    /// `AiProvider`'s validations, in the order Rails runs them.
    async fn validate(&mut self) -> Result<(), ApiError> {
        self.base_url = base_url(self.base_url.as_deref(), request_path(self.kind()));
        let mut errors = Vec::new();
        let name = self.name.as_deref().unwrap_or("");
        if params::blank(name) {
            errors.push("Name can't be blank".to_string());
        }
        if name.chars().count() > 80 {
            errors.push("Name is too long (maximum is 80 characters)".to_string());
        }
        if !KINDS.contains(&self.kind()) {
            errors.push("Kind is not included in the list".to_string());
        }
        let model = self.model.as_deref().unwrap_or("");
        if params::blank(model) {
            errors.push("Model can't be blank".to_string());
        }
        if model.chars().count() > 120 {
            errors.push("Model is too long (maximum is 120 characters)".to_string());
        }
        if model.is_empty()
            || !model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.:/@-".contains(&c))
        {
            errors.push("Model is invalid".to_string());
        }
        if self.api_key.as_deref().unwrap_or("").chars().count() > 2_000 {
            errors.push("Api key is too long (maximum is 2000 characters)".to_string());
        }
        // The server never requests a local model's address, so it need not
        // be public or https; every request the server makes checks its URL
        // again anyway (`outbound::agent`).
        let problem = if self.local {
            self.base_url.as_deref().and_then(local_url_problem)
        } else {
            base_url_problem(self.base_url.clone()).await?
        };
        if let Some(problem) = problem {
            errors.push(problem);
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    pub(super) fn endpoint(&self) -> String {
        self.base_url
            .clone()
            .unwrap_or_else(|| default_base_url(self.kind()).into())
    }

    /// The host requests go to, which a workflow key copy is given for.
    pub(crate) fn host(&self) -> String {
        url_host(&self.endpoint())
    }

    /// What a workflow key copy keeps of the provider it was given for: a
    /// seal of its id, kind, address, key and model, so that pointing the
    /// same provider row at another server, account or model no longer
    /// matches.
    pub(crate) fn seal(&self) -> Result<String, ApiError> {
        let parts = self.sealed_parts();
        let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
        crate::key_ring::seal(&parts)
    }

    fn sealed_parts(&self) -> [String; 6] {
        [
            "workflow-provider".into(),
            self.id.to_string(),
            self.kind().into(),
            self.endpoint(),
            self.api_key.clone().unwrap_or_default(),
            self.model.clone().unwrap_or_default(),
        ]
    }

    /// Whether `stored` is [`Stored::seal`] of this provider as it is now.
    pub(crate) fn sealed_as(&self, stored: &str) -> Result<bool, ApiError> {
        let parts = self.sealed_parts();
        let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
        crate::key_ring::sealed(stored, &parts)
    }

    /// Whether requests go out over https.
    pub(crate) fn https(&self) -> bool {
        url::Url::parse(&self.endpoint()).is_ok_and(|url| url.scheme() == "https")
    }

    fn json(&self, zone: Tz) -> Provider {
        Provider {
            id: self.id.to_string(),
            name: self.name.clone().unwrap_or_default(),
            kind: self.kind().into(),
            base_url: self.base_url.clone(),
            endpoint: self.endpoint(),
            model: self.model.clone().unwrap_or_default(),
            selected: self.selected,
            local: self.local,
            key_set: self.api_key.as_deref().is_some_and(|k| !params::blank(k)),
            key_hint: key_hint(self.api_key.as_deref()),
            created_at: time::json(self.created_at, zone),
        }
    }
}

/// What is wrong with a local model's address, which only the member's
/// device requests: any http or https URL without a user name or password.
fn local_url_problem(url: &str) -> Option<String> {
    let problem = match outbound::parse(url) {
        outbound::Uri::Http { userinfo: true, .. } => "must not contain a user name or password",
        outbound::Uri::Http { .. } => return None,
        outbound::Uri::Other => "must be an http or https URL",
        outbound::Uri::Invalid => "is not a valid URL",
    };
    Some(format!("Base url {problem}"))
}

/// The user's providers, oldest first (`ordered`).
pub(super) async fn all(
    conn: &mut PgConnection,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<Provider>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ai_providers WHERE user_id = $1 ORDER BY created_at, id"
    ))
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    rows.iter()
        .map(|row| Ok(Stored::from(row)?.json(zone)))
        .collect()
}

/// `User#ai_provider`: the selected provider, or else the oldest.
pub(crate) async fn chosen(conn: &mut PgConnection, user: Uuid) -> Result<Option<Uuid>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM ai_providers WHERE user_id = $1 ORDER BY selected DESC, created_at, id LIMIT 1",
    )
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?)
}

/// The user's provider with id `picked`, or their [`chosen`] one when it
/// names none of theirs.
pub(crate) async fn own_or_chosen(
    conn: &mut PgConnection,
    user: Uuid,
    picked: &str,
) -> Result<Option<Stored>, ApiError> {
    if let Ok(id) = Uuid::parse_str(picked) {
        let row = sqlx::query(&format!(
            "SELECT {COLUMNS} FROM ai_providers WHERE user_id = $1 AND id = $2"
        ))
        .bind(user)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(row) = row {
            return Stored::from(&row).map(Some);
        }
    }
    match chosen(conn, user).await? {
        Some(id) => load(conn, id).await,
        None => Ok(None),
    }
}

/// The host of a URL with its port when it has one, or the URL itself when
/// it does not parse.
pub(crate) fn url_host(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(parsed) => match (parsed.host_str(), parsed.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            _ => url.to_string(),
        },
        Err(_) => url.to_string(),
    }
}

/// The host of the user's chosen provider, if they have one.
pub(crate) async fn chosen_host(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<Option<String>, ApiError> {
    let Some(id) = chosen(conn, user).await? else {
        return Ok(None);
    };
    Ok(load(conn, id).await?.map(|provider| provider.host()))
}

/// A provider by id, whoever owns it.
pub(crate) async fn load(conn: &mut PgConnection, id: Uuid) -> Result<Option<Stored>, ApiError> {
    let row = sqlx::query(&format!("SELECT {COLUMNS} FROM ai_providers WHERE id = $1"))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    row.as_ref().map(Stored::from).transpose()
}

async fn find(conn: &mut PgConnection, user: Uuid, id: &str) -> Result<Stored, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM ai_providers WHERE user_id = $1 AND id = $2"
    ))
    .bind(user)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Stored::from(&row)
}

/// `after_save :deselect_others`, when the save selected this provider.
async fn deselect_others(conn: &mut PgConnection, user: Uuid, id: Uuid) -> Result<(), ApiError> {
    sqlx::query("UPDATE ai_providers SET selected = false WHERE user_id = $1 AND id <> $2")
        .bind(user)
        .bind(id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

async fn index(
    ctx: Ctx<ProvidersController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Provider>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(all(&mut conn, ctx.user.id, ctx.zone).await?))
}

/// `POST /ai/providers`. The user's first provider is selected.
async fn create(
    ctx: Ctx<ProvidersController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Provider>), ApiError> {
    let now = time::now();
    let mut provider = Stored {
        id: Uuid::nil(),
        name: None,
        kind: None,
        base_url: None,
        model: None,
        api_key: text_param(params.parse::<KeyPatch>()?.api_key).flatten(),
        selected: false,
        local: false,
        created_at: now,
        kept: outbound::Kept::default(),
    };
    provider.assign(&params)?;
    let mut tx = state.pool.begin().await?;
    let any: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM ai_providers WHERE user_id = $1)")
            .bind(ctx.user.id)
            .fetch_one(&mut *tx)
            .await?;
    if !any {
        provider.selected = true;
    }
    provider.validate().await?;
    let key = provider
        .api_key
        .as_deref()
        .map(encryption::encrypt)
        .transpose()?;
    provider.id = sqlx::query_scalar(
        "INSERT INTO ai_providers (user_id, name, kind, base_url, model, api_key, selected, \
         created_at, updated_at, local) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9) \
         RETURNING id",
    )
    .bind(ctx.user.id)
    .bind(&provider.name)
    .bind(&provider.kind)
    .bind(&provider.base_url)
    .bind(&provider.model)
    .bind(key)
    .bind(provider.selected)
    .bind(now)
    .bind(provider.local)
    .fetch_one(&mut *tx)
    .await?;
    if provider.selected {
        deselect_others(&mut tx, ctx.user.id, provider.id).await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(provider.json(ctx.zone))))
}

/// `PATCH` and `PUT /ai/providers/:id`. A blank `api_key` leaves the saved
/// key alone; `clear_key` removes it.
async fn update(
    ctx: Ctx<ProvidersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Provider>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.user.id, &id).await?;
    let mut provider = before.clone();
    provider.assign(&params)?;
    let key: KeyPatch = params.parse()?;
    set_secret(key.api_key, &mut provider.api_key);
    if key.clear_key {
        provider.api_key = None;
    }
    provider.validate().await?;
    let key_changed = provider.api_key != before.api_key;
    let changed = key_changed
        || provider.name != before.name
        || provider.kind != before.kind
        || provider.base_url != before.base_url
        || provider.model != before.model
        || provider.selected != before.selected
        || provider.local != before.local;
    if changed {
        let key = match &provider.api_key {
            Some(key) if key_changed => Some(encryption::encrypt(key)?),
            _ => None,
        };
        sqlx::query(
            "UPDATE ai_providers SET name = $2, kind = $3, base_url = $4, model = $5, \
             api_key = CASE WHEN $6 THEN $7 ELSE api_key END, selected = $8, updated_at = $9, \
             local = $10 WHERE id = $1",
        )
        .bind(provider.id)
        .bind(&provider.name)
        .bind(&provider.kind)
        .bind(&provider.base_url)
        .bind(&provider.model)
        .bind(key_changed)
        .bind(key)
        .bind(provider.selected)
        .bind(time::now())
        .bind(provider.local)
        .execute(&mut *tx)
        .await?;
        if provider.selected && !before.selected {
            deselect_others(&mut tx, ctx.user.id, provider.id).await?;
        }
    }
    tx.commit().await?;
    Ok(Json(provider.json(ctx.zone)))
}

/// `DELETE /ai/providers/:id`. Deleting the selected provider selects the
/// oldest one left.
async fn destroy(
    ctx: Ctx<ProvidersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let provider = find(&mut tx, ctx.user.id, &id).await?;
    sqlx::query("DELETE FROM ai_providers WHERE id = $1")
        .bind(provider.id)
        .execute(&mut *tx)
        .await?;
    if provider.selected {
        let next: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM ai_providers WHERE user_id = $1 ORDER BY created_at, id LIMIT 1",
        )
        .bind(ctx.user.id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(next) = next {
            sqlx::query("UPDATE ai_providers SET selected = true, updated_at = $2 WHERE id = $1")
                .bind(next)
                .bind(time::now())
                .execute(&mut *tx)
                .await?;
            deselect_others(&mut tx, ctx.user.id, next).await?;
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Whether `session` may take a provider's key, to call the provider from
/// the member's own device or self-hosted runner in a workflow run that
/// device drives. A token the member made for a script never does.
fn takes_key(session: &Session) -> bool {
    session.app() || session.runner()
}

/// `GET /ai/providers/:id/key`: `{ kind, base_url, model, api_key }` of
/// the member's own provider, for a device that runs a workflow's loop.
async fn key(
    ctx: Ctx<ProviderKeyController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    if !takes_key(&ctx.session) {
        return Err(ApiError::forbidden(
            "this token cannot take a provider's key",
        ));
    }
    require_ai_enabled(&ctx.user)?;
    let provider = {
        let mut conn = state.pool.acquire().await?;
        find(&mut conn, ctx.user.id, &id).await?
    };
    Ok(Json(json!({
        "kind": provider.kind(),
        "base_url": provider.endpoint(),
        "model": provider.model(),
        "api_key": provider.api_key,
    })))
}

/// `POST /ai/providers/:id/test`: one short request with the saved
/// settings, so a wrong key, model or base URL shows up in settings rather
/// than on the first real question.
async fn test(
    ctx: Ctx<ProvidersController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<TestResult>), ApiError> {
    let provider = {
        let mut conn = state.pool.acquire().await?;
        find(&mut conn, ctx.user.id, &id).await?
    };
    require_ai_enabled(&ctx.user)?;
    if provider.local {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "The server doesn't call a local model. Ask it something in the AI bar to test it.",
        ));
    }
    let result = tokio::task::spawn_blocking(move || ping(&provider))
        .await
        .map_err(|_| internal("the provider test panicked"))?;
    Ok(match result {
        Ok(reply) => (
            StatusCode::OK,
            Json(TestResult {
                ok: true,
                reply: Some(reply.chars().take(100).collect()),
                count: None,
                error: None,
            }),
        ),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(TestResult {
                ok: false,
                reply: None,
                count: None,
                error: Some(error),
            }),
        ),
    })
}

const SYSTEM: &str = "Reply with the single word OK.";
const MAX_TOKENS: u32 = 16;
const TIMEOUT: Duration = Duration::from_secs(120);
const OPEN_TIMEOUT: Duration = Duration::from_secs(10);
/// The time after which `runs::show` fails a run that is still going.
const STREAM_LIMIT: Duration = Duration::from_secs(15 * 60);

/// The longest wait that a provider can ask for before the retry. Someone may be
/// watching, so after a longer one they get the error at once.
const ASKED_WAIT: Duration = Duration::from_secs(10);

/// Waits on this thread, which is one for blocking work. Fails once `stop` is set.
fn pause(wait: Duration, stop: &AtomicBool) -> Result<(), String> {
    let until = Instant::now() + wait;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(stream::STOPPED.into());
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(());
        }
        std::thread::sleep(left.min(Duration::from_millis(250)));
    }
}

/// The agent for one request to `url`. Only streamed ones, the steps of a run,
/// use the connection in `kept`. The provider can close that one just as the
/// request arrives, so pass it only where a lost request is sent again.
///
/// A streamed reply can run to `agent::MAX_TOKENS`, so it fails when the
/// provider sends nothing for a while, not after a fixed time. Each read
/// may wait as long as the first; `stream::read` holds later ones shorter.
fn agent_for(
    kept: Option<&outbound::Kept>,
    url: &str,
    streams: bool,
) -> Result<ureq::Agent, String> {
    if !streams {
        return outbound::agent(url, http_config(TIMEOUT, OPEN_TIMEOUT));
    }
    let config = stream_http_config(stream::FIRST_PIECE, STREAM_LIMIT, OPEN_TIMEOUT);
    match kept {
        Some(kept) => kept.agent(url, config),
        None => outbound::agent(url, config),
    }
}

fn streams(body: &Value) -> bool {
    body.get("stream") == Some(&Value::Bool(true))
}

/// The reply text, or an `Ai::ProviderError` message.
fn ping(provider: &Stored) -> Result<String, String> {
    let ask = Asked {
        system: SYSTEM,
        user: "ping",
        max_tokens: MAX_TOKENS,
        stream: false,
    };
    if provider.kind() == "anthropic" {
        anthropic(provider, &ask)
    } else {
        openai(provider, &ask)
    }
}

/// One question for [`text_reply`] or the test.
struct Asked<'a> {
    system: &'a str,
    user: &'a str,
    max_tokens: u32,
    stream: bool,
}

/// The model's text answer to one question, from either kind of provider,
/// or the message the user sees. It streams, so a long answer fails only
/// when the provider stops sending.
pub(super) fn text_reply(
    provider: &Stored,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Result<String, String> {
    let ask = Asked {
        system,
        user,
        max_tokens,
        stream: true,
    };
    if provider.kind() == "anthropic" {
        anthropic(provider, &ask)
    } else {
        openai(provider, &ask)
    }
}

/// `Ai::AnthropicClient#turn` through the Messages API, as the anthropic
/// gem sends it: the key as a bearer token (none when blank), one retry on
/// a transport error, 408, 409, 429 or 5xx, and no redirects.
fn anthropic(provider: &Stored, ask: &Asked) -> Result<String, String> {
    let mut body = json!({
        "model": provider.model(),
        "max_tokens": ask.max_tokens,
        "system": ask.system,
        "messages": [{ "role": "user", "content": ask.user }],
    });
    if ask.stream {
        body["stream"] = Value::Bool(true);
    }
    let message = anthropic_messages(provider, &body)?;
    if message.get("stop_reason").and_then(Value::as_str) == Some("refusal") {
        return Err("The model declined to do that.".into());
    }
    Ok(message
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
        .map(|block| params::to_s(block.get("text").unwrap_or(&Value::Null)))
        .collect::<Vec<_>>()
        .join("\n"))
}

/// One Messages API request as the anthropic gem sends it: the key as a
/// bearer token (none when blank), one retry on a transport error, 408,
/// 409, 429 or 5xx, and no redirects. Answers the parsed message or an
/// `Ai::ProviderError` message.
pub(super) fn anthropic_messages(provider: &Stored, body: &Value) -> Result<Value, String> {
    anthropic_messages_streamed(provider, body, &mut |_| {}, &AtomicBool::new(false))
        .map_err(|error| error.message)
}

/// One request that isn't streamed, in the format of the provider's kind.
pub(super) fn whole(provider: &Stored, body: &Value) -> Result<Value, Failed> {
    let ask = match provider.kind() {
        "anthropic" => anthropic_messages_streamed,
        _ => openai_chat_streamed,
    };
    ask(provider, body, &mut |_| {}, &AtomicBool::new(false))
}

/// `anthropic_messages`, read as events when the body asks for a stream.
/// `on_text` gets each new piece of reply text; setting `stop` ends the
/// read. The retry happens only before any of the answer is read, after the time
/// that the provider asked for, if that is at most [`ASKED_WAIT`].
pub(super) fn anthropic_messages_streamed(
    provider: &Stored,
    body: &Value,
    on_text: &mut dyn FnMut(&str),
    stop: &AtomicBool,
) -> Result<Value, Failed> {
    let name = provider.name();
    let url = format!("{}/v1/messages", provider.endpoint());
    let streams = streams(body);
    let body = body.to_string();
    let mut attempt = 0;
    let reply = loop {
        let agent = agent_for(Some(&provider.kept), &url, streams)?;
        let mut request = agent
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("anthropic-version", "2026-10-21");
        if let Some(key) = provider.api_key.as_deref().filter(|k| !k.is_empty()) {
            request = request.header("Authorization", &format!("Bearer {key}"));
        }
        let got = stream::reply(request.send(body.as_str()));
        let retry = match &got {
            None => true,
            Some(reply) => matches!(reply.status(), 408 | 409 | 429 | 500..),
        };
        let asked = got.as_ref().and_then(stream::Reply::wait);
        let wait = asked.unwrap_or(Duration::from_millis(500));
        if retry && attempt == 0 && wait <= ASKED_WAIT {
            attempt += 1;
            pause(wait, stop)?;
            continue;
        }
        break got.ok_or_else(|| format!("Could not reach {name}."))?;
    };
    match reply.status() {
        200..=299 => stream::read(reply, stream::Anthropic::new(name), name, on_text, stop)
            .map_err(Failed::cut_short),
        300..=399 => Err(String::from(
            "The endpoint answered with a redirect, which is not followed.",
        )
        .into()),
        _ => {
            let to = Endpoint {
                name,
                model: provider.model(),
                anthropic: true,
            };
            Err(refused(&to, &reply, &body))
        }
    }
}

/// The error for an error answer to the request `body`. The log gets no text
/// of the answer, which can quote the prompt.
fn refused(to: &Endpoint, reply: &stream::Reply, body: &str) -> Failed {
    let (text, request_id) = match reply {
        stream::Reply::Whole {
            text, request_id, ..
        } => (text.as_str(), request_id.as_deref()),
        stream::Reply::Events(..) => ("", None),
    };
    let status = reply.status();
    let error = provider_error::read(to, status, text, Some(body), request_id);
    tracing::warn!(
        status,
        kind = error.kind,
        request_id = error.request_id,
        "an AI provider answered with an error"
    );
    Failed {
        failure: Box::new(Failure::of(&error, status)),
        message: error.message,
        cut_short: false,
        wait: reply.wait(),
    }
}

/// `Ai::OpenaiClient#turn` for one question.
fn openai(provider: &Stored, ask: &Asked) -> Result<String, String> {
    let mut body = json!({
        "model": provider.model(),
        "max_tokens": ask.max_tokens,
        "messages": [
            { "role": "system", "content": ask.system },
            { "role": "user", "content": ask.user },
        ],
    });
    if ask.stream {
        body["stream"] = Value::Bool(true);
    }
    let answer = openai_chat(provider, &body)?;
    let choice = answer
        .pointer("/choices/0")
        .filter(|c| !c.is_null())
        .ok_or_else(|| format!("{} sent an empty answer.", provider.name()))?;
    Ok(choice
        .pointer("/message/content")
        .map(params::to_s)
        .unwrap_or_default())
}

/// One chat completions request with the key as a bearer token when one
/// is set. Answers the parsed answer or an `Ai::ProviderError` message.
pub(super) fn openai_chat(provider: &Stored, body: &Value) -> Result<Value, String> {
    openai_chat_streamed(provider, body, &mut |_| {}, &AtomicBool::new(false))
        .map_err(|error| error.message)
}

/// `openai_chat`, read as events when the body asks for a stream and the
/// endpoint sends one. `on_text` gets each new piece of reply text;
/// setting `stop` ends the read.
pub(super) fn openai_chat_streamed(
    provider: &Stored,
    body: &Value,
    on_text: &mut dyn FnMut(&str),
    stop: &AtomicBool,
) -> Result<Value, Failed> {
    let name = provider.name();
    let url = format!("{}/chat/completions", provider.endpoint());
    let agent = agent_for(None, &url, streams(body))?;
    let body = body.to_string();
    let mut request = agent.post(&url).header("Content-Type", "application/json");
    if let Some(key) = provider.api_key.as_deref().filter(|k| !params::blank(k)) {
        request = request.header("Authorization", &format!("Bearer {key}"));
    }
    let reply = stream::reply(request.send(body.as_str()))
        .ok_or_else(|| format!("Could not reach {name}."))?;
    if (200..300).contains(&reply.status()) {
        return stream::read(reply, stream::OpenAi::new(name), name, on_text, stop)
            .map_err(Failed::cut_short);
    }
    let to = Endpoint {
        name,
        model: provider.model(),
        anthropic: false,
    };
    Err(refused(&to, &reply, &body))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(kind: &str, base_url: Option<&str>) -> Stored {
        Stored {
            id: Uuid::new_v4(),
            name: None,
            kind: Some(kind.into()),
            base_url: base_url.map(Into::into),
            model: None,
            api_key: None,
            selected: true,
            local: false,
            created_at: NaiveDateTime::default(),
            kept: outbound::Kept::default(),
        }
    }

    #[test]
    fn an_error_status_and_not_the_providers_text_decides_whether_it_may_pass() {
        let to = Endpoint {
            name: "Local",
            model: "m",
            anthropic: false,
        };
        for (status, said, passing) in [
            (
                400,
                "Could not reach the image: its host is overloaded",
                false,
            ),
            (500, "The worker stopped: out of memory", true),
        ] {
            let reply = stream::Reply::Whole {
                status,
                text: json!({ "error": { "message": said } }).to_string(),
                request_id: None,
                wait: None,
            };
            let error = refused(&to, &reply, "{}");
            assert!(error.message.contains(said), "{}", error.message);
            assert_eq!(error.passing(), passing, "{said}");
        }
    }

    #[test]
    fn only_an_https_address_counts_as_https() {
        assert!(provider("anthropic", None).https());
        assert!(provider("openai", None).https());
        assert!(provider("openai", Some("https://models.example.com/v1")).https());
        assert!(!provider("openai", Some("http://models.example.com/v1")).https());
        assert!(!provider("openai", Some("HTTPS models.example.com")).https());
    }
}
