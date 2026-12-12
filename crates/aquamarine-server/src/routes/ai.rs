//! `/ai` (`Api::V1::Ai::*`): everything here belongs to the signed-in
//! user, not the workspace, so other members never see a user's providers,
//! keys or servers. `ApiScope` has no rule for these controllers, so every
//! scoped token is refused. Keys are stored with ActiveRecord encryption
//! and only their last four characters are ever answered.
use std::time::Duration;

use axum::Router;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

use crate::{ApiError, AppState, encryption, outbound, params};

/// An enum for a text column with a fixed set of values: `as_str` to bind
/// and answer it, `parse`, and a decode that fails on any other text.
macro_rules! text_column {
    ($(#[$doc:meta])* $name:ident { $($variant:ident = $text:literal),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub(crate) enum $name {
            $($variant),+
        }

        impl $name {
            pub(crate) fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }

            pub(crate) fn parse(text: &str) -> Option<Self> {
                match text {
                    $($text => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }

        impl sqlx::Type<sqlx::Postgres> for $name {
            fn type_info() -> sqlx::postgres::PgTypeInfo {
                <&str as sqlx::Type<sqlx::Postgres>>::type_info()
            }

            fn compatible(ty: &sqlx::postgres::PgTypeInfo) -> bool {
                <&str as sqlx::Type<sqlx::Postgres>>::compatible(ty)
            }
        }

        impl<'r> sqlx::Decode<'r, sqlx::Postgres> for $name {
            fn decode(
                value: sqlx::postgres::PgValueRef<'r>,
            ) -> Result<Self, sqlx::error::BoxDynError> {
                let text = <&str as sqlx::Decode<sqlx::Postgres>>::decode(value)?;
                Ok(Self::parse(text).ok_or(concat!("not a ", stringify!($name)))?)
            }
        }
    };
}

pub mod actions;
pub(crate) mod agent;
pub mod ask;
mod blocks;
mod checks;
mod decision;
pub mod endpoint;
mod executor;
mod extension_tools;
pub(crate) mod fixed_step;
mod mcp;
pub(crate) mod oauth;
pub mod providers;
mod references;
pub mod runs;
pub mod servers;
pub mod settings;
mod stream;
pub mod suggestions;
mod toolbox;
mod values;
mod web_fetch;
pub mod web_search;
mod workspace;

pub(crate) use toolbox::device::{
    Context as DeviceContext, is_memory, people_sealed, reach as device_reach,
};

/// `McpWorkspace::AGENT_TOOLS`' names, AI-only tools included.
pub(crate) fn agent_tool_names() -> Vec<&'static str> {
    workspace::tools().iter().map(|tool| tool.name).collect()
}

pub fn router() -> Router<AppState> {
    Router::new()
        .merge(settings::router())
        .merge(providers::router())
        .merge(servers::router())
        .merge(web_search::router())
        .merge(runs::router())
        .merge(actions::router())
        .merge(ask::router())
        .merge(suggestions::router())
}

/// `Api::V1::Ai::BaseController#require_ai_enabled`.
pub(crate) fn require_ai_enabled(user: &crate::auth::User) -> Result<(), ApiError> {
    if user.ai_enabled {
        Ok(())
    } else {
        Err(ApiError::forbidden(
            "Turn on Use AI in Settings > Behaviour first.",
        ))
    }
}

/// An encrypted column's clear text.
fn decrypt(stored: Option<String>) -> Result<Option<String>, ApiError> {
    Ok(stored.map(|s| encryption::decrypt(&s)).transpose()?)
}

/// `key_hint`: "…" and the key's last four characters, for a present key.
fn key_hint(key: Option<&str>) -> Option<String> {
    let key = key.filter(|k| !params::blank(k))?;
    let chars: Vec<char> = key.chars().collect();
    let last: String = chars[chars.len().saturating_sub(4)..].iter().collect();
    Some(format!("…{last}"))
}

/// The models' `before_validation`: a pasted request URL cut back to the
/// base the request path is appended to, with no trailing slash, or
/// `None` when blank.
fn base_url(value: Option<&str>, request_path: Option<&str>) -> Option<String> {
    let url = params::strip(value.unwrap_or(""));
    let url = url.strip_suffix('/').unwrap_or(url);
    let url = request_path
        .and_then(|path| url.strip_suffix(path))
        .unwrap_or(url);
    let url = url.strip_suffix('/').unwrap_or(url);
    (!params::blank(url)).then(|| url.to_string())
}

/// `base_url_is_reachable_from_here`, run off the async workers since it
/// can resolve the host.
async fn base_url_problem(base_url: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(url) = base_url else { return Ok(None) };
    let problem = tokio::task::spawn_blocking(move || outbound::problem(&url))
        .await
        .map_err(|_| internal("the URL check panicked"))?;
    Ok(problem.map(|p| format!("Base url {p}")))
}

/// A field `permit(:key)` lets through: a scalar or null. An array or an
/// object counts as not sent.
fn scalar<'de, D: Deserializer<'de>>(sent: D) -> Result<Option<Value>, D::Error> {
    Ok(Some(Value::deserialize(sent)?).filter(|v| !v.is_array() && !v.is_object()))
}

/// A field `ActiveModel::Type::Boolean` casts: set only when the cast is
/// true.
fn flag<'de, D: Deserializer<'de>>(sent: D) -> Result<bool, D::Error> {
    Ok(params::boolean(&Value::deserialize(sent)?) == Some(true))
}

/// A field as Ruby's `to_s.strip` reads it: "" when not sent.
fn stripped<'de, D: Deserializer<'de>>(sent: D) -> Result<String, D::Error> {
    Ok(params::strip(&params::to_s(&Value::deserialize(sent)?)).to_string())
}

/// `ActiveModel::Type::String` for a permitted parameter: `None` when it
/// was not sent.
fn text_param(value: Option<Value>) -> Option<Option<String>> {
    value.as_ref().map(params::string)
}

/// A secret as a write sends it: a blank one, or none, keeps the saved one.
fn set_secret(sent: Option<Value>, saved: &mut Option<String>) {
    if let Some(value) = sent.filter(params::present) {
        *saved = params::string(&value);
    }
}

fn internal(reason: &'static str) -> ApiError {
    tracing::error!(reason, "ai route failed");
    ApiError::internal()
}

/// An agent config for a user's endpoint: no redirects followed, any
/// status answered, no proxy.
fn http_config(timeout: Duration, open_timeout: Duration) -> ureq::config::Config {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .proxy(None)
        .user_agent("Aquamarine")
        .timeout_connect(Some(open_timeout))
        .timeout_global(Some(timeout))
        .build()
}

/// `http_config` for a streamed answer: it fails when nothing arrives for
/// `idle`, or once the whole call passes `limit`.
fn stream_http_config(
    idle: Duration,
    limit: Duration,
    open_timeout: Duration,
) -> ureq::config::Config {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .proxy(None)
        .user_agent("Aquamarine")
        .timeout_connect(Some(open_timeout))
        .timeout_per_read(Some(idle))
        .timeout_global(Some(limit))
        .build()
}

/// The status and body of an answer from a user's endpoint, or `None` for
/// a transport error or timeout. The error itself is dropped unlogged: it
/// can quote the request.
fn answer(result: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Option<(u16, String)> {
    let mut response = result.ok()?;
    let status = response.status().as_u16();
    let body = response.body_mut().read_to_string().ok()?;
    Some((status, body))
}
