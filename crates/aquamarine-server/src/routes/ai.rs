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

mod action_items;
pub mod actions;
pub(crate) mod agent;
pub mod ask;
pub(crate) mod asks_words;
pub(crate) mod auto_offer;
pub(crate) mod blocks;
pub mod browser;
pub(super) mod catalog;
pub(crate) mod change_titles;
mod changes_since;
mod checks;
mod clock_words;
mod context;
pub(crate) mod corrections;
mod decision;
mod device_asks;
pub(crate) mod device_passes;
mod drawing;
pub mod endpoint;
pub(crate) mod etiquette;
mod executor;
pub(crate) mod existing_records;
mod extension_tools;
pub(crate) mod fact_doubts;
pub(crate) mod fact_look;
pub(crate) mod fact_tidy;
mod filing_places;
pub(crate) mod first_names;
pub(crate) mod fixed_step;
mod github;
mod history;
pub(crate) mod left_off;
pub(crate) mod line_changes;
mod mail;
mod mcp;
pub(crate) mod meeting_notes;
mod member_memory;
pub(crate) mod member_questions;
mod member_rules;
pub(crate) mod memory_tidy;
pub(crate) mod merges;
pub(crate) mod moved_dates;
pub mod near_tasks;
pub(crate) mod note_conflicts;
pub(crate) mod note_edits;
pub(crate) mod oauth;
mod old_instructions;
pub mod onboarding;
mod origins;
pub(crate) mod own_collections;
mod own_style;
pub(crate) mod past_failures;
pub mod people;
mod person_details;
mod pictures;
pub mod providers;
mod record_changes;
mod references;
mod relied;
mod reply_check;
pub(crate) mod reviewer;
pub(crate) mod rule_passes;
pub mod runs;
mod same_section;
mod saved_views;
pub(crate) mod sealed_changes;
pub(crate) mod self_tuning;
pub mod servers;
pub(crate) mod service_jobs;
pub mod settings;
mod settled;
pub(crate) mod sheet;
mod sign_in_offer;
mod slack_names;
pub(crate) mod sources;
mod step;
mod step_records;
mod stream;
pub mod suggestions;
pub(crate) mod tool_offer;
mod toolbox;
pub(crate) mod unable;
pub(crate) mod usage;
mod values;
pub(crate) mod web_fetch;
pub mod web_search;
pub(crate) mod whats_new;
mod which_person;
mod workflow_draft;
pub(crate) mod workspace;
mod written;
pub(crate) use workspace::research;
pub(crate) use workspace::task_agents;

pub(crate) use history::RECORDS_HISTORY;
pub(crate) use toolbox::SEALED_TEXT_TOOLS;
pub(crate) use toolbox::device::{
    Context as DeviceContext, is_memory, people_sealed, reach as device_reach,
};
pub(crate) use workspace::found::conversations::forget_quotes;

/// What the listed service `key` is called.
pub(crate) fn service_name(key: &str) -> Option<&'static str> {
    catalog::service(key).map(|service| service.name)
}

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
        .merge(filing_places::router())
        .merge(pictures::router())
        .merge(actions::router())
        .merge(device_passes::router())
        .merge(device_asks::router())
        .merge(left_off::router())
        .merge(member_questions::router())
        .merge(corrections::router())
        .merge(browser::router())
        .merge(ask::router())
        .merge(suggestions::router())
        .merge(people::router())
        .merge(near_tasks::made::router())
        .merge(action_items::router())
        .merge(onboarding::router())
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
pub(super) fn flag<'de, D: Deserializer<'de>>(sent: D) -> Result<bool, D::Error> {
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

/// How long a connection may wait for the next request. Common model servers
/// close one after 5 seconds, and a request sent just then would fail.
const KEPT_FOR: Duration = Duration::from_secs(4);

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
        .max_idle_connections(1)
        .max_idle_age(KEPT_FOR)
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
