//! `/ai/web_search` (`Api::V1::Ai::WebSearchesController`): the one search
//! API a user's AI calls through the web_search tool. The key is
//! write-only. A blank key keeps the saved one unless the kind changes, so
//! one service's key is never sent to another.
use std::time::Duration;

use aquamarine_core::api::ai::{TestResult, WebSearch};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{
    answer, base_url, base_url_problem, decrypt, http_config, internal, key_hint,
    require_ai_enabled, set_secret, text_param,
};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, encryption, outbound, time};

pub struct WebSearchesController;

impl Controller for WebSearchesController {
    const PATH: &'static str = "ai/web_searches";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/web_search", patch(update).put(update).delete(destroy))
        .route("/ai/web_search/test", post(test))
}

const KINDS: &[&str] = &["brave", "tavily", "exa", "serper", "searxng"];

/// `WebSearchProvider::DEFAULT_BASE_URLS`; SearXNG has none.
fn default_base_url(kind: &str) -> Option<&'static str> {
    match kind {
        "brave" => Some("https://api.search.brave.com/res/v1"),
        "tavily" => Some("https://api.tavily.com"),
        "exa" => Some("https://api.exa.ai"),
        "serper" => Some("https://google.serper.dev"),
        _ => None,
    }
}

/// `WebSearchProvider::REQUEST_PATHS`.
fn request_path(kind: &str) -> Option<&'static str> {
    match kind {
        "brave" => Some("/web/search"),
        "tavily" | "exa" | "serper" | "searxng" => Some("/search"),
        _ => None,
    }
}

/// The saved search, or one a request left before validation. Holds the
/// clear key, so it has no `Debug`.
#[derive(Clone, PartialEq)]
pub(super) struct Stored {
    id: Option<Uuid>,
    kind: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
}

impl Stored {
    fn kind(&self) -> &str {
        self.kind.as_deref().unwrap_or("")
    }

    fn endpoint(&self) -> Option<String> {
        self.base_url
            .clone()
            .or_else(|| default_base_url(self.kind()).map(str::to_string))
    }

    /// The host queries go to.
    pub(super) fn host(&self) -> Option<String> {
        self.endpoint().map(|url| super::providers::url_host(&url))
    }

    /// What a workflow key copy keeps of the search it was given with: a
    /// seal of its kind, address and key, as `providers::Stored::seal` seals
    /// the model's provider.
    fn seal(&self) -> Result<String, ApiError> {
        let parts = self.sealed_parts();
        let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
        crate::key_ring::seal(&parts)
    }

    fn sealed_parts(&self) -> [String; 4] {
        [
            "workflow-search".into(),
            self.kind().into(),
            self.endpoint().unwrap_or_default(),
            self.api_key.clone().unwrap_or_default(),
        ]
    }

    /// Whether `stored` is [`Stored::seal`] of this search as it is now.
    pub(super) fn sealed_as(&self, stored: &str) -> Result<bool, ApiError> {
        let parts = self.sealed_parts();
        let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
        crate::key_ring::sealed(stored, &parts)
    }

    pub(super) fn json(&self) -> WebSearch {
        WebSearch {
            kind: self.kind().into(),
            base_url: self.base_url.clone(),
            endpoint: self.endpoint().unwrap_or_default(),
            key_set: self.api_key.as_deref().is_some_and(|k| !params::blank(k)),
            key_hint: key_hint(self.api_key.as_deref()),
        }
    }

    /// `WebSearchProvider`'s validations, in the order Rails runs them.
    async fn validate(&mut self) -> Result<(), ApiError> {
        self.base_url = base_url(self.base_url.as_deref(), request_path(self.kind()));
        let searxng = self.kind() == "searxng";
        let key = self.api_key.as_deref().unwrap_or("");
        let mut errors = Vec::new();
        if !KINDS.contains(&self.kind()) {
            errors.push("Kind is not included in the list".to_string());
        }
        if key.chars().count() > 2_000 {
            errors.push("Api key is too long (maximum is 2000 characters)".to_string());
        }
        if !searxng && params::blank(key) {
            errors.push("Api key can't be blank".to_string());
        }
        if searxng && self.base_url.is_none() {
            errors.push("Base url is required for SearXNG".to_string());
        }
        if let Some(problem) = base_url_problem(self.base_url.clone()).await? {
            errors.push(problem);
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }
}

pub(super) async fn find(conn: &mut PgConnection, user: Uuid) -> Result<Option<Stored>, ApiError> {
    let row = sqlx::query(
        "SELECT id, kind, base_url, api_key FROM web_search_providers WHERE user_id = $1",
    )
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    row.map(|row| {
        Ok(Stored {
            id: Some(row.try_get("id")?),
            kind: row.try_get("kind")?,
            base_url: row.try_get("base_url")?,
            api_key: decrypt(row.try_get("api_key")?)?,
        })
    })
    .transpose()
}

/// The host the user's web search sends queries to, if they have one.
pub(crate) async fn host(conn: &mut PgConnection, user: Uuid) -> Result<Option<String>, ApiError> {
    Ok(find(conn, user).await?.and_then(|search| search.host()))
}

/// The host of the user's web search with its [`Stored::seal`], for a
/// workflow key copy given with web search.
pub(crate) async fn host_and_seal(
    conn: &mut PgConnection,
    user: Uuid,
) -> Result<Option<(String, String)>, ApiError> {
    let Some(search) = find(conn, user).await? else {
        return Ok(None);
    };
    let Some(host) = search.host() else {
        return Ok(None);
    };
    Ok(Some((host, search.seal()?)))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct SearchPatch {
    #[serde(deserialize_with = "super::scalar")]
    kind: Option<Value>,
    #[serde(deserialize_with = "super::scalar")]
    base_url: Option<Value>,
    #[serde(deserialize_with = "super::scalar")]
    api_key: Option<Value>,
}

/// `PATCH` and `PUT /ai/web_search`: creates or replaces the search.
async fn update(
    ctx: Ctx<WebSearchesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<WebSearch>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.user.id).await?;
    let mut search = before.clone().unwrap_or(Stored {
        id: None,
        kind: None,
        base_url: None,
        api_key: None,
    });
    let p: SearchPatch = params.parse()?;
    if let Some(kind) = p.kind.as_ref().filter(|k| params::present(k))
        && params::string(kind) != search.kind
    {
        search.api_key = None;
    }
    if let Some(kind) = text_param(p.kind) {
        search.kind = kind;
    }
    if let Some(url) = text_param(p.base_url) {
        search.base_url = url;
    }
    set_secret(p.api_key, &mut search.api_key);
    search.validate().await?;
    let now = time::now();
    match before {
        None => {
            let key = search
                .api_key
                .as_deref()
                .map(encryption::encrypt)
                .transpose()?;
            sqlx::query(
                "INSERT INTO web_search_providers (user_id, kind, base_url, api_key, created_at, \
                 updated_at) VALUES ($1, $2, $3, $4, $5, $5)",
            )
            .bind(ctx.user.id)
            .bind(&search.kind)
            .bind(&search.base_url)
            .bind(key)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        Some(before) if before != search => {
            let key_changed = before.api_key != search.api_key;
            let key = match &search.api_key {
                Some(key) if key_changed => Some(encryption::encrypt(key)?),
                _ => None,
            };
            sqlx::query(
                "UPDATE web_search_providers SET kind = $2, base_url = $3, \
                 api_key = CASE WHEN $4 THEN $5 ELSE api_key END, updated_at = $6 WHERE id = $1",
            )
            .bind(search.id)
            .bind(&search.kind)
            .bind(&search.base_url)
            .bind(key_changed)
            .bind(key)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        Some(_) => {}
    }
    tx.commit().await?;
    Ok(Json(search.json()))
}

async fn destroy(
    ctx: Ctx<WebSearchesController>,
    State(state): State<AppState>,
) -> Result<StatusCode, ApiError> {
    sqlx::query("DELETE FROM web_search_providers WHERE user_id = $1")
        .bind(ctx.user.id)
        .execute(&state.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /ai/web_search/test`: one search for three results. Answers an
/// empty 404 when no search is saved.
async fn test(
    ctx: Ctx<WebSearchesController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    require_ai_enabled(&ctx.user)?;
    let search = {
        let mut conn = state.pool.acquire().await?;
        find(&mut conn, ctx.user.id).await?
    };
    let Some(search) = search else {
        return Ok(StatusCode::NOT_FOUND.into_response());
    };
    let result = tokio::task::spawn_blocking(move || run(&search, "Aquamarine gemstone", 3))
        .await
        .map_err(|_| internal("the web search test panicked"))?;
    Ok(match result {
        Ok(hits) => Json(TestResult {
            ok: true,
            reply: None,
            count: Some(hits.len() as i64),
            error: None,
        })
        .into_response(),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(TestResult {
                ok: false,
                reply: None,
                count: None,
                error: Some(error),
            }),
        )
            .into_response(),
    })
}

const TIMEOUT: Duration = Duration::from_secs(30);
const OPEN_TIMEOUT: Duration = Duration::from_secs(10);
const SNIPPET_LIMIT: u32 = 1_000;
pub(super) const MAX_RESULTS: i64 = 10;

/// `WebSearchProvider::Result`.
pub(super) struct Hit {
    pub(super) title: String,
    pub(super) url: String,
    pub(super) snippet: String,
}

/// `WebSearchProvider#search`: at most `count` results, or its `Error`
/// message. Blocks on DNS and HTTP.
pub(super) fn run(search: &Stored, query: &str, count: usize) -> Result<Vec<Hit>, String> {
    let endpoint = search.endpoint().unwrap_or_default();
    let key = search.api_key.clone().unwrap_or_default();
    let (path, field) = match search.kind() {
        "brave" => ("web/search", "/web/results"),
        "exa" => ("search", "/results"),
        "serper" => ("search", "/organic"),
        _ => ("search", "/results"),
    };
    let url = format!("{endpoint}/{path}");
    let agent = outbound::agent(&url, http_config(TIMEOUT, OPEN_TIMEOUT))?;
    let n = count.to_string();
    let post = |auth: (&str, String), body: Value| {
        agent
            .post(&url)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .header(auth.0, &auth.1)
            .send(body.to_string().as_str())
    };
    let result = match search.kind() {
        "brave" => agent
            .get(&url)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json")
            .header("X-Subscription-Token", &key)
            .query("q", query)
            .query("count", &n)
            .call(),
        "tavily" => post(
            ("Authorization", format!("Bearer {key}")),
            json!({ "query": query, "max_results": count }),
        ),
        // Exa proxies such as Hack Club AI take the key as a bearer token.
        "exa" if search.base_url.is_some() => post(
            ("Authorization", format!("Bearer {key}")),
            json!({
                "query": query,
                "numResults": count,
                "contents": { "text": { "maxCharacters": SNIPPET_LIMIT } },
            }),
        ),
        "exa" => post(
            ("x-api-key", key),
            json!({
                "query": query,
                "numResults": count,
                "contents": { "text": { "maxCharacters": SNIPPET_LIMIT } },
            }),
        ),
        "serper" => post(("X-API-KEY", key), json!({ "q": query, "num": count })),
        _ => {
            let mut request = agent
                .get(&url)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json");
            if !params::blank(&key) {
                request = request.header("Authorization", &format!("Bearer {key}"));
            }
            request.query("q", query).query("format", "json").call()
        }
    };
    let (status, text) =
        answer(result).ok_or_else(|| "Could not reach the web search API.".to_string())?;
    if !(200..300).contains(&status) {
        return Err(match status {
            401 | 403 => {
                "The web search API rejected the key. Check it in Settings > Models and tools."
                    .into()
            }
            404 => format!("The web search API was not found at {endpoint}. Check the base URL."),
            429 => "The web search API is rate limiting requests. Try again in a minute.".into(),
            status => format!("The web search API returned an error ({status})."),
        });
    }
    let unreadable = || "The web search API sent an answer that could not be read.".to_string();
    let body: Value = serde_json::from_str(&text).map_err(|_| unreadable())?;
    // Ruby's `body.dig` and `body["results"]` raise on anything but a hash.
    if !body.is_object() {
        return Err(unreadable());
    }
    let (title_key, url_key, snippet_key) = match search.kind() {
        "brave" => ("title", "url", "description"),
        "exa" => ("title", "url", "text"),
        "serper" => ("title", "link", "snippet"),
        _ => ("title", "url", "content"),
    };
    let rows = body.pointer(field).and_then(Value::as_array);
    Ok(rows
        .into_iter()
        .flatten()
        .filter(|row| row.get(url_key).is_some_and(params::present))
        .take(count)
        .map(|row| {
            let text = |key: &str| clean(&row.get(key).map(params::to_s).unwrap_or_default());
            Hit {
                title: text(title_key),
                url: params::to_s(&row[url_key]),
                snippet: text(snippet_key)
                    .chars()
                    .take(SNIPPET_LIMIT as usize)
                    .collect(),
            }
        })
        .collect())
}

/// `clean`: tags dropped, entities decoded, white space squished. Brave
/// and SearXNG mark matched words with HTML.
fn clean(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut in_tag = false;
    for c in text.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            c if !in_tag => plain.push(c),
            _ => {}
        }
    }
    decoded(&plain)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// `text` with its HTML entities decoded.
pub(crate) fn decoded(text: &str) -> String {
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        decoded.push_str(&rest[..at]);
        rest = &rest[at..];
        let named = rest[1..]
            .find(';')
            .filter(|end| *end <= 10)
            .and_then(|end| Some((entity(&rest[1..1 + end])?, end + 2)));
        match named {
            Some((c, len)) => {
                decoded.push(c);
                rest = &rest[len..];
            }
            None => {
                decoded.push('&');
                rest = &rest[1..];
            }
        }
    }
    decoded.push_str(rest);
    decoded
}

/// The character an HTML entity (without `&` and `;`) names.
fn entity(name: &str) -> Option<char> {
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some('\u{a0}'),
        _ => {
            let number = name.strip_prefix('#')?;
            let code = match number.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => number.parse().ok()?,
            };
            char::from_u32(code)
        }
    }
}
