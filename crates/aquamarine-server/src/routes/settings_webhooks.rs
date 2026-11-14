//! `/settings/webhooks` (`Api::V1::Settings::WebhooksController`). The
//! signing secret is in the create answer only; crate::webhooks sends them.
use aquamarine_core::api::settings::Webhook;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::webhooks::EVENTS;
use crate::{ApiError, AppState, time};

pub struct WebhooksController;

impl Controller for WebhooksController {
    const PATH: &'static str = "settings/webhooks";
    const READ: Rule = Rule::All(&["read:settings"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/settings/webhooks", get(index).post(create))
        .route(
            "/settings/webhooks/{id}",
            patch(update).put(update).delete(destroy),
        )
}

const COLUMNS: &str = "id, url, events, enabled, last_delivered_at, last_status, created_at";

/// A webhook as stored, or as a request left it before validation.
#[derive(Clone)]
struct Stored {
    id: Uuid,
    url: Option<String>,
    /// `None` items are elements the string array cast to nil.
    events: Vec<Option<String>>,
    enabled: Option<bool>,
    last_delivered_at: Option<NaiveDateTime>,
    last_status: Option<i32>,
    created_at: NaiveDateTime,
}

impl Stored {
    fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: row.try_get("id")?,
            url: row.try_get("url")?,
            events: row
                .try_get::<Vec<String>, _>("events")?
                .into_iter()
                .map(Some)
                .collect(),
            enabled: row.try_get("enabled")?,
            last_delivered_at: row.try_get("last_delivered_at")?,
            last_status: row.try_get("last_status")?,
            created_at: row.try_get("created_at")?,
        })
    }

    /// `params.permit(:url, :enabled, events: [])`, assigned.
    fn assign(&mut self, params: &Params) {
        if let Some(url) = params.scalar("url") {
            self.url = params::string(url);
        }
        if let Some(enabled) = params.scalar("enabled") {
            self.enabled = params::boolean(enabled);
        }
        if let Some(events) = params.list("events") {
            // Rails' deep_munge drops nils from arrays in the request.
            self.events = events
                .iter()
                .filter(|e| !e.is_null())
                .map(params::string)
                .collect();
        }
    }

    /// `Webhook`'s validations, in the order Rails runs them.
    fn validate(&self) -> Result<(), ApiError> {
        let url = self.url.as_deref().unwrap_or("");
        let mut errors = Vec::new();
        if params::blank(url) {
            errors.push("Url can't be blank".to_string());
        }
        if url.chars().count() > 2000 {
            errors.push("Url is too long (maximum is 2000 characters)".to_string());
        }
        match ruby_uri(url) {
            Uri::Http => {}
            Uri::Other => errors.push("Url must start with http:// or https://".to_string()),
            Uri::Invalid => errors.push("Url is not a valid address".to_string()),
        }
        if self
            .events
            .iter()
            .any(|e| !e.as_deref().is_some_and(|e| EVENTS.contains(&e)))
        {
            errors.push("Events contains an unknown event".to_string());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// The columns to write; a null `enabled` breaks the NOT NULL
    /// constraint, which Rails answers with a 500.
    fn columns(&self) -> Result<(&str, Vec<&str>, bool), ApiError> {
        let enabled = self.enabled.ok_or_else(|| {
            tracing::error!("webhook enabled is null");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        let events = self.events.iter().flatten().map(String::as_str).collect();
        Ok((self.url.as_deref().unwrap_or(""), events, enabled))
    }

    fn json(&self, zone: Tz) -> Webhook {
        Webhook {
            id: self.id.to_string(),
            url: self.url.clone().unwrap_or_default(),
            events: self.events.iter().flatten().cloned().collect(),
            enabled: self.enabled.unwrap_or(false),
            last_delivered_at: self.last_delivered_at.map(|t| time::json(t, zone)),
            last_status: self.last_status.map(i64::from),
            created_at: time::json(self.created_at, zone),
            secret: None,
        }
    }
}

/// How Ruby's `URI.parse` (RFC 3986 parser) reads a string.
#[derive(Debug, PartialEq)]
enum Uri {
    /// `URI::HTTP` or `URI::HTTPS` with a host.
    Http,
    /// Parses, but is something else.
    Other,
    /// Raises `URI::InvalidURIError`.
    Invalid,
}

fn ruby_uri(text: &str) -> Uri {
    if !text.is_ascii() {
        return Uri::Invalid;
    }
    if let Some((scheme, host)) = absolute(text) {
        let http = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
        return if http && host.is_some_and(|h| !h.is_empty()) {
            Uri::Http
        } else {
            Uri::Other
        };
    }
    if relative(text) {
        Uri::Other
    } else {
        Uri::Invalid
    }
}

/// The length of the longest run of `allowed` bytes and `%XX` escapes at
/// the start of `s`.
fn run(s: &str, allowed: fn(u8) -> bool) -> usize {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 < b.len() && b[i + 1].is_ascii_hexdigit() && b[i + 2].is_ascii_hexdigit() {
                i += 3;
                continue;
            }
            break;
        }
        if !allowed(b[i]) {
            break;
        }
        i += 1;
    }
    i
}

/// `[!$&-.0-9;=A-Z_a-z~]`: unreserved and sub-delims.
fn plain(c: u8) -> bool {
    c.is_ascii_alphanumeric() || b"!$&'()*+,-.;=_~".contains(&c)
}

fn userinfo(c: u8) -> bool {
    plain(c) || c == b':'
}

fn segment(c: u8) -> bool {
    plain(c) || b":@/".contains(&c)
}

fn segment_nc(c: u8) -> bool {
    plain(c) || c == b'@'
}

fn fragment(c: u8) -> bool {
    segment(c) || c == b'?'
}

/// `(?:\?[^#]*)?(?:#fragment)?\z`.
fn query_and_fragment(s: &str) -> bool {
    let s = match s.strip_prefix('?') {
        Some(rest) => &rest[rest.find('#').unwrap_or(rest.len())..],
        None => s,
    };
    match s.strip_prefix('#') {
        Some(rest) => run(rest, fragment) == rest.len(),
        None => s.is_empty(),
    }
}

/// `//authority path-abempty` and what follows, answering the host.
fn authority(s: &str) -> Option<&str> {
    let s = s.strip_prefix("//")?;
    let user = run(s, userinfo);
    let s = match s[user..].strip_prefix('@') {
        Some(rest) => rest,
        None => s,
    };
    let host_len = if s.starts_with('[') {
        let end = s.find(']')?;
        ip_literal(&s[1..end]).then_some(end + 1)?
    } else {
        run(s, plain)
    };
    let (host, mut s) = s.split_at(host_len);
    if let Some(rest) = s.strip_prefix(':') {
        s = rest.trim_start_matches(|c: char| c.is_ascii_digit());
    }
    if s.starts_with('/') {
        s = &s[run(s, segment)..];
    }
    query_and_fragment(s).then_some(host)
}

fn ip_literal(inner: &str) -> bool {
    if let Some(future) = inner.strip_prefix('v') {
        let Some((version, rest)) = future.split_once('.') else {
            return false;
        };
        return !version.is_empty()
            && version.bytes().all(|c| c.is_ascii_hexdigit())
            && !rest.is_empty()
            && rest.bytes().all(userinfo);
    }
    inner.parse::<std::net::Ipv6Addr>().is_ok()
}

/// The scheme and (with an authority) host of an absolute URI.
fn absolute(s: &str) -> Option<(&str, Option<&str>)> {
    let colon = s.find(':')?;
    let scheme = &s[..colon];
    let mut chars = scheme.bytes();
    if !chars.next()?.is_ascii_alphabetic()
        || !chars.all(|c| c.is_ascii_alphanumeric() || b"+-.".contains(&c))
    {
        return None;
    }
    let rest = &s[colon + 1..];
    if rest.starts_with("//") {
        return authority(rest).map(|host| (scheme, Some(host)));
    }
    query_and_fragment(&rest[run(rest, segment)..]).then_some((scheme, None))
}

fn relative(s: &str) -> bool {
    if s.starts_with("//") {
        return authority(s).is_some();
    }
    if s.starts_with('/') {
        return query_and_fragment(&s[run(s, segment)..]);
    }
    let mut rest = &s[run(s, segment_nc)..];
    if rest.len() < s.len() && rest.starts_with('/') {
        rest = &rest[run(rest, segment)..];
    }
    query_and_fragment(rest)
}

/// `has_secure_token`: 24 base58 characters.
fn secure_token() -> Result<String, ApiError> {
    const ALPHABET: &[u8] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut token = String::with_capacity(24);
    let mut buf = [0u8; 64];
    while token.len() < 24 {
        getrandom::getrandom(&mut buf).map_err(|_| {
            tracing::error!("no system randomness for a webhook secret");
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
        })?;
        // 58 * 4 = 232: bytes past it would favour the first characters.
        for b in buf.iter().filter(|&&b| b < 232) {
            if token.len() == 24 {
                break;
            }
            token.push(char::from(ALPHABET[usize::from(b % 58)]));
        }
    }
    Ok(token)
}

async fn find(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Stored, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM webhooks WHERE account_id = $1 AND id = $2"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Stored::from(&row)?)
}

async fn index(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Webhook>>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM webhooks WHERE account_id = $1 ORDER BY created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let hooks = rows
        .iter()
        .map(|row| Ok(Stored::from(row)?.json(ctx.zone)))
        .collect::<Result<_, sqlx::Error>>()?;
    Ok(Json(hooks))
}

async fn create(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Webhook>), ApiError> {
    let now = time::now();
    let mut hook = Stored {
        id: Uuid::nil(),
        url: None,
        events: Vec::new(),
        enabled: Some(true),
        last_delivered_at: None,
        last_status: None,
        created_at: now,
    };
    hook.assign(&params);
    hook.validate()?;
    let (url, events, enabled) = hook.columns()?;
    let secret = secure_token()?;
    let row = sqlx::query(&format!(
        "INSERT INTO webhooks (account_id, url, secret, events, enabled, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING {COLUMNS}"
    ))
    .bind(ctx.account.id)
    .bind(url)
    .bind(&secret)
    .bind(events)
    .bind(enabled)
    .bind(now)
    .fetch_one(&state.pool)
    .await?;
    let mut json = Stored::from(&row)?.json(ctx.zone);
    json.secret = Some(secret);
    Ok((StatusCode::CREATED, Json(json)))
}

/// `PATCH` and `PUT /settings/webhooks/:id`.
async fn update(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Webhook>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find(&mut tx, ctx.account.id, &id).await?;
    let mut hook = before.clone();
    hook.assign(&params);
    hook.validate()?;
    let (url, events, enabled) = hook.columns()?;
    let changed =
        hook.url != before.url || hook.events != before.events || hook.enabled != before.enabled;
    if changed {
        sqlx::query(
            "UPDATE webhooks SET url = $2, events = $3, enabled = $4, updated_at = $5 WHERE id = $1",
        )
        .bind(hook.id)
        .bind(url)
        .bind(events)
        .bind(enabled)
        .bind(time::now())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Json(hook.json(ctx.zone)))
}

async fn destroy(
    ctx: Ctx<WebhooksController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let hook = find(&mut tx, ctx.account.id, &id).await?;
    sqlx::query("DELETE FROM webhooks WHERE id = $1")
        .bind(hook.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Expected readings are Ruby 3.4's `URI.parse` on the same strings.
    #[test]
    fn urls_parse_like_ruby() {
        let cases = [
            ("https://hooks.example.com/aq", Uri::Http),
            ("HTTP://example.com:8080/a/b?x=1 2#top", Uri::Http),
            ("http://user:pw@[::1]:3989/hook", Uri::Http),
            ("http://exa_mple.com", Uri::Http),
            ("http:///path", Uri::Other),
            ("http://", Uri::Other),
            ("ftp://example.com", Uri::Other),
            ("example.com/hook", Uri::Other),
            ("", Uri::Other),
            ("mailto:a@b.c", Uri::Other),
            ("http://exa mple.com", Uri::Invalid),
            ("http://example.com/%zz", Uri::Invalid),
            ("http://[::1/hook", Uri::Invalid),
            ("http://exämple.com", Uri::Invalid),
            ("not a url", Uri::Invalid),
            ("http://[v1.x]/", Uri::Http),
            ("http://[V1.x]/", Uri::Invalid),
            ("//host/x", Uri::Other),
        ];
        for (text, expected) in cases {
            assert_eq!(ruby_uri(text), expected, "{text}");
        }
    }
}
