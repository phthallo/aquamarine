//! The providers' OAuth endpoints (`Integrations::<Provider>::OAuth`):
//! the authorize URL, the code exchange the callback runs, the token
//! refresh the sync jobs run and the revoke
//! `DELETE /settings/connections/:provider` runs. Requests go to fixed
//! provider hosts as `Integrations.http` sends them: a form body, 5 second
//! connect and 15 second overall timeouts, no redirects followed.
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::super::connections::{self, Credentials, credentials};
use crate::{ApiError, encryption, outbound, params, time};

const GOOGLE_AUTHORIZE: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE: &str = "https://oauth2.googleapis.com/revoke";
const GOOGLE_SCOPE: &str = "https://www.googleapis.com/auth/calendar.events";
const SLACK_AUTHORIZE: &str = "https://slack.com/oauth/v2/authorize";
const SLACK_TOKEN: &str = "https://slack.com/api/oauth.v2.access";
const SLACK_REVOKE: &str = "https://slack.com/api/auth.revoke";
const SLACK_BOT_SCOPES: &str = "chat:write,chat:write.public,commands,reactions:read,channels:history,channels:read,im:history";
const SLACK_USER_SCOPES: &str = "reactions:read";
const TODOIST_AUTHORIZE: &str = "https://app.todoist.com/oauth/authorize";
const TODOIST_TOKEN: &str = "https://api.todoist.com/oauth/access_token";
const TODOIST_REVOKE: &str = "https://api.todoist.com/api/v1/revoke";
const TODOIST_SCOPES: &str = "data:read_write,data:delete,project:delete";

/// `OAuthBase#redirect_uri`.
fn redirect_uri(provider: &str) -> String {
    format!("{}/integrations/{provider}/callback", crate::site::origin())
}

/// `OAuthBase#pkce_challenge`.
fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// Ruby's `CGI.escape`.
fn cgi_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' => {
                out.push(char::from(byte));
            }
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// `Hash#to_query`: escaped pairs sorted by key.
fn to_query(mut pairs: Vec<(&str, String)>) -> String {
    pairs.sort_by(|a, b| a.0.cmp(b.0));
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", cgi_escape(k), cgi_escape(v)))
        .collect::<Vec<_>>()
        .join("&")
}

/// `authorize_url(state:, verifier:)`: the provider page the browser goes to.
pub fn authorize_url(
    provider: &str,
    credentials: &Credentials,
    state: &str,
    verifier: &str,
) -> String {
    let id = credentials.client_id.clone();
    match provider {
        "google_calendar" => format!(
            "{GOOGLE_AUTHORIZE}?{}",
            to_query(vec![
                ("client_id", id),
                ("redirect_uri", redirect_uri(provider)),
                ("response_type", "code".into()),
                ("scope", GOOGLE_SCOPE.into()),
                ("access_type", "offline".into()),
                ("prompt", "consent".into()),
                ("include_granted_scopes", "true".into()),
                ("state", state.into()),
                ("code_challenge", pkce_challenge(verifier)),
                ("code_challenge_method", "S256".into()),
            ])
        ),
        "slack" => format!(
            "{SLACK_AUTHORIZE}?{}",
            to_query(vec![
                ("client_id", id),
                ("scope", SLACK_BOT_SCOPES.into()),
                ("user_scope", SLACK_USER_SCOPES.into()),
                ("redirect_uri", redirect_uri(provider)),
                ("state", state.into()),
            ])
        ),
        _ => format!(
            "{TODOIST_AUTHORIZE}?{}",
            to_query(vec![
                ("client_id", id),
                ("scope", TODOIST_SCOPES.into()),
                ("state", state.into()),
                ("code_challenge", pkce_challenge(verifier)),
                ("code_challenge_method", "S256".into()),
            ])
        ),
    }
}

/// Why connecting failed. Rails shows the message as a flash alert, which
/// this server does not set, so only the kind is logged: provider error
/// text could quote what was sent.
pub enum Failure {
    NotConfigured,
    Unreachable,
    Refused(u16),
    Storing,
}

impl Failure {
    pub fn log(&self, provider: &str) {
        match self {
            Failure::NotConfigured => tracing::warn!(provider, "connecting: not configured"),
            Failure::Unreachable => tracing::warn!(provider, "connecting: provider unreachable"),
            Failure::Refused(status) => {
                tracing::warn!(provider, status, "connecting: provider refused the code")
            }
            Failure::Storing => tracing::warn!(provider, "connecting: could not store"),
        }
    }
}

/// `ApiError` logged the cause when it was made.
impl From<ApiError> for Failure {
    fn from(_: ApiError) -> Self {
        Failure::Storing
    }
}

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        ApiError::from(error).into()
    }
}

/// A provider's answer: the status and the body when it is a JSON object,
/// else an empty object (`Integrations.http` parses `\bjson$` bodies only).
struct Answer {
    status: u16,
    body: Map<String, Value>,
}

/// Posts `form` to a provider. The error is dropped unread, since ureq's
/// text can quote the request.
async fn post(
    url: &'static str,
    form: Vec<(&'static str, String)>,
    bearer: Option<String>,
) -> Result<Answer, Failure> {
    let answer = tokio::task::spawn_blocking(move || {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .proxy(None)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(15)))
            .build();
        let agent = outbound::agent(url, config).ok()?;
        let mut request = agent.post(url);
        if let Some(token) = bearer {
            request = request.header("Authorization", &format!("Bearer {token}"));
        }
        let mut response = request
            .send_form(form.iter().map(|(k, v)| (*k, v.as_str())))
            .ok()?;
        let status = response.status().as_u16();
        let json = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|mime| mime.trim().ends_with("json"));
        let text = response.body_mut().read_to_string().ok()?;
        let body = match serde_json::from_str(&text) {
            Ok(Value::Object(map)) if json => map,
            _ => Map::new(),
        };
        Some(Answer { status, body })
    })
    .await
    .ok()
    .flatten();
    answer.ok_or(Failure::Unreachable)
}

/// Ruby truthiness.
fn truthy(value: Option<&Value>) -> bool {
    !matches!(value, None | Some(Value::Null) | Some(Value::Bool(false)))
}

/// `Integer#to_i` or `String#to_i` for `expires_in`; `None` where Rails
/// stores no expiry (nil or false) or would fail.
fn seconds(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Value::String(s) => {
            let s = s.trim_start();
            let (sign, digits) = match s.strip_prefix('-') {
                Some(rest) => (-1, rest),
                None => (1, s.strip_prefix('+').unwrap_or(s)),
            };
            let end = digits.bytes().take_while(u8::is_ascii_digit).count();
            Some(sign * digits[..end].parse::<i64>().unwrap_or(0))
        }
        _ => None,
    }
}

/// `complete(account, code:, verifier:)`: exchanges the code and stores
/// the connection (`OAuthBase#store!`).
pub async fn complete(
    pool: &PgPool,
    provider: &str,
    account: Uuid,
    code: String,
    verifier: String,
) -> Result<Uuid, Failure> {
    let credentials = credentials(provider).ok_or(Failure::NotConfigured)?;
    let (id, secret) = (credentials.client_id, credentials.client_secret);
    let answer = match provider {
        "google_calendar" => {
            post(
                GOOGLE_TOKEN,
                vec![
                    ("client_id", id),
                    ("client_secret", secret),
                    ("code", code),
                    ("code_verifier", verifier),
                    ("grant_type", "authorization_code".into()),
                    ("redirect_uri", redirect_uri(provider)),
                ],
                None,
            )
            .await?
        }
        "slack" => {
            post(
                SLACK_TOKEN,
                vec![
                    ("client_id", id),
                    ("client_secret", secret),
                    ("code", code),
                    ("redirect_uri", redirect_uri(provider)),
                ],
                None,
            )
            .await?
        }
        "todoist" => {
            post(
                TODOIST_TOKEN,
                vec![
                    ("client_id", id),
                    ("client_secret", secret),
                    ("code", code),
                    ("code_verifier", verifier),
                ],
                None,
            )
            .await?
        }
        _ => return Err(Failure::NotConfigured),
    };
    let accepted = if provider == "slack" {
        truthy(answer.body.get("ok"))
    } else {
        (200..300).contains(&answer.status) && truthy(answer.body.get("access_token"))
    };
    if !accepted {
        return Err(Failure::Refused(answer.status));
    }
    store(pool, provider, account, &answer.body, true).await
}

/// `store!`, plus Slack's team, user token and ids on a code exchange; a
/// refresh keeps those.
async fn store(
    pool: &PgPool,
    provider: &str,
    account: Uuid,
    body: &Map<String, Value>,
    exchange: bool,
) -> Result<Uuid, Failure> {
    let encrypt = |value: Option<String>| -> Result<Option<String>, ApiError> {
        Ok(value.map(|v| encryption::encrypt(&v)).transpose()?)
    };
    let present = |key: &str| {
        body.get(key)
            .filter(|v| params::present(v))
            .map(params::to_s)
    };
    let access = encrypt(body.get("access_token").and_then(params::string))?;
    let refresh = encrypt(present("refresh_token"))?;
    let scopes = present("scope");
    let now = time::now();
    let expires_at = seconds(body.get("expires_in")).map(|s| now + chrono::TimeDelta::seconds(s));

    let mut tx = pool.begin().await?;
    let existing = sqlx::query(
        "SELECT id, refresh_token, scopes, secondary_token, external_account_id, \
         external_account_name FROM connections WHERE account_id = $1 AND provider = $2 FOR UPDATE",
    )
    .bind(account)
    .bind(provider)
    .fetch_optional(&mut *tx)
    .await?;
    let kept = |column: &str| -> Result<Option<String>, sqlx::Error> {
        existing
            .as_ref()
            .map_or(Ok(None), |row| row.try_get(column))
    };
    let refresh = refresh.map_or_else(|| kept("refresh_token"), |r| Ok(Some(r)))?;
    let scopes = scopes.map_or_else(|| kept("scopes"), |s| Ok(Some(s)))?;
    let (secondary, team_id, team_name, settings) = if provider == "slack" && exchange {
        let user = body.get("authed_user");
        let team = body.get("team");
        fn dig<'v>(outer: Option<&'v Value>, key: &str) -> Option<&'v Value> {
            outer.and_then(|o| o.get(key))
        }
        (
            encrypt(dig(user, "access_token").and_then(params::string))?,
            dig(team, "id").and_then(params::string),
            dig(team, "name").and_then(params::string),
            json!({
                "bot_user_id": body.get("bot_user_id").cloned().unwrap_or(Value::Null),
                "user_id": dig(user, "id").cloned().unwrap_or(Value::Null),
            }),
        )
    } else {
        (
            kept("secondary_token")?,
            kept("external_account_id")?,
            kept("external_account_name")?,
            json!({}),
        )
    };
    let id: Option<Uuid> = existing.as_ref().map(|row| row.try_get("id")).transpose()?;
    let query = match id {
        Some(_) => {
            "UPDATE connections SET access_token = $3, refresh_token = $4, expires_at = $5, \
             scopes = $6, status = 'connected', last_error = NULL, secondary_token = $7, \
             external_account_id = $8, external_account_name = $9, settings = settings || $10, \
             updated_at = $11 WHERE id = $1 AND provider = $2 RETURNING id"
        }
        None => {
            "INSERT INTO connections (account_id, provider, access_token, refresh_token, expires_at, \
             scopes, status, secondary_token, external_account_id, external_account_name, settings, \
             created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $6, 'connected', $7, $8, $9, $10, $11, $11) RETURNING id"
        }
    };
    let stored: Uuid = sqlx::query_scalar(query)
        .bind(id.unwrap_or(account))
        .bind(provider)
        .bind(access)
        .bind(refresh)
        .bind(expires_at)
        .bind(scopes)
        .bind(secondary)
        .bind(team_id)
        .bind(team_name)
        .bind(settings)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(stored)
}

/// `refresh(connection)`. Todoist and Google mark the connection expired
/// when the provider refuses; the message is safe for `last_error`.
pub(crate) async fn refresh(
    pool: &PgPool,
    provider: &str,
    connection: Uuid,
    account: Uuid,
    refresh_token: &str,
) -> Result<(), String> {
    let name = connections::provider(provider).map_or("Integration", |p| p.name);
    let Some(credentials) = credentials(provider) else {
        return Err(format!("{name} is not configured on this server."));
    };
    let url = match provider {
        "google_calendar" => GOOGLE_TOKEN,
        "slack" => SLACK_TOKEN,
        "todoist" => TODOIST_TOKEN,
        _ => return Err(format!("{name} is not configured on this server.")),
    };
    let form = vec![
        ("client_id", credentials.client_id),
        ("client_secret", credentials.client_secret),
        ("grant_type", "refresh_token".to_string()),
        ("refresh_token", refresh_token.to_string()),
    ];
    let answer = post(url, form, None)
        .await
        .map_err(|_| format!("Could not reach {name}."))?;
    let error = answer
        .body
        .get("error")
        .filter(|v| !v.is_null())
        .map(params::to_s)
        .unwrap_or_default();
    if provider == "slack" {
        if !truthy(answer.body.get("ok")) {
            return Err(format!("Slack refresh failed: {error}."));
        }
    } else if !(200..300).contains(&answer.status) {
        let label = if provider == "todoist" {
            "Todoist"
        } else {
            "Google"
        };
        sqlx::query(
            "UPDATE connections SET status = 'expired', last_error = $2, updated_at = $3 WHERE id = $1",
        )
        .bind(connection)
        .bind(&error)
        .bind(time::now())
        .execute(pool)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "marking a connection expired");
            format!("{label} refresh failed: {error}.")
        })?;
        return Err(format!("{label} refresh failed: {error}."));
    }
    store(pool, provider, account, &answer.body, false)
        .await
        .map(|_| ())
        .map_err(|_| format!("Could not store the refreshed {name} token."))
}

/// `revoke(connection)`, with any failure ignored as the controller's
/// `rescue nil` does. Google and Slack need no client credentials for it.
pub async fn revoke(provider: &str, access: Option<String>, refresh: Option<String>) {
    let access = connections::decrypt(access);
    let refresh = connections::decrypt(refresh);
    let sent = match provider {
        "google_calendar" => {
            let token = refresh.filter(|t| !params::blank(t)).or(access);
            post(
                GOOGLE_REVOKE,
                vec![("token", token.unwrap_or_default())],
                None,
            )
            .await
        }
        "slack" => post(SLACK_REVOKE, vec![], Some(access.unwrap_or_default())).await,
        "todoist" => {
            let Some(credentials) = credentials(provider) else {
                return;
            };
            post(
                TODOIST_REVOKE,
                vec![
                    ("client_id", credentials.client_id),
                    ("client_secret", credentials.client_secret),
                    ("token", access.unwrap_or_default()),
                ],
                None,
            )
            .await
        }
        _ => return,
    };
    if sent.is_err() {
        tracing::info!(provider, "revoking the token failed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorize_urls_sort_and_escape_like_to_query() {
        let credentials = Credentials {
            client_id: "id 1".into(),
            client_secret: String::new(),
            signing_secret: None,
        };
        let url = authorize_url("todoist", &credentials, "s", "v");
        // Expected values from openssl (the challenge) and ActiveSupport's
        // `Hash#to_query` (the rest).
        assert_eq!(
            url,
            "https://app.todoist.com/oauth/authorize?client_id=id+1&code_challenge=TJRIXgwhrmxBzh3-e2v6zupato5AokdvUCCOUm9QYIA\
             &code_challenge_method=S256&scope=data%3Aread_write%2Cdata%3Adelete%2Cproject%3Adelete&state=s"
        );
    }
}
