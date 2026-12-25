//! The /api/v1 server. It owns the schema in migrations/, applied by
//! [`migrate::run`].
use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::http::{Extensions, HeaderMap, HeaderValue, Request, StatusCode, Version, header};
use axum::response::Response;
use axum::routing::get;
use sqlx::PgPool;
use tower_http::compression::CompressionLayer;
use tower_http::trace::TraceLayer;

#[macro_use]
mod text_column;

mod activity;
pub mod at_rest;
pub mod auth;
mod browser;
mod changes;
pub mod check;
mod cors;
mod dns;
mod embed;
mod encryption;
mod error;
pub mod files;
mod google_sign_in;
mod instance_stats;
mod integrations;
mod jobs;
mod json_schema;
mod key_ring;
mod launch_signups;
mod link_preview;
mod mailer;
pub mod migrate;
mod outbound;
mod params;
mod preferences;
mod presence;
mod public_form;
mod push;
pub mod queue;
mod recurrence;
mod reminders;
mod reports;
mod routes;
mod signups;
mod site;
mod tags;
mod time;
mod token;
mod verifier;
mod version;
mod webauthn;
mod webhooks;
mod zones;

pub use error::ApiError;
pub use push::warn_of_settings as warn_of_push_settings;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub throttle: Arc<auth::Throttle>,
    pub rate_limits: Arc<auth::RateLimits>,
    pub suggestions: Arc<routes::ai::suggestions::Cache>,
    /// Opens and seals the columns Rails encrypts at rest.
    pub at_rest: at_rest::Key,
    pub files: Arc<files::Files>,
}

/// Logs, once at start, each setting that lets the server request addresses
/// inside its own network.
pub fn warn_of_private_hosts() {
    if outbound::private_hosts_allowed() {
        tracing::warn!(
            "AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS is on: model providers, web search, MCP servers \
             and integrations may use http and local or private addresses"
        );
    }
    if outbound::webhook_private_hosts_allowed() {
        tracing::warn!(
            "AQUAMARINE_WEBHOOKS_ALLOW_PRIVATE_HOSTS is on: webhooks may be delivered to local \
             or private addresses"
        );
    }
}

/// In production, deletes unused attachment bytes at start and then daily
/// (`routes::attachments::sweep`). Elsewhere the files folder may be shared
/// with another database, whose files would look unused.
pub fn sweep_files(pool: PgPool, files: Arc<files::Files>) {
    if !site::production() {
        return;
    }
    tokio::spawn(async move {
        loop {
            if let Err(error) = routes::attachments::sweep(&pool, &files).await {
                tracing::warn!(%error, "file sweep");
            }
            tokio::time::sleep(std::time::Duration::from_secs(24 * 60 * 60)).await;
        }
    });
}

pub fn app(pool: PgPool, at_rest: at_rest::Key, files: Arc<files::Files>) -> Router {
    let api = Router::new()
        .route("/me", get(routes::me).patch(routes::update_me))
        .merge(routes::projects::router())
        .merge(routes::tasks::router())
        .merge(routes::pages::router())
        .merge(routes::attachments::router())
        .merge(routes::suggestion_decisions::router())
        .merge(routes::page_ai_comments::router())
        .merge(routes::ink::router())
        .merge(routes::publishing_domains::router())
        .merge(routes::routines::router())
        .merge(routes::settings_tags::router())
        .merge(routes::settings_webhooks::router())
        .merge(routes::settings_ask::router())
        .merge(routes::captures::router())
        .merge(routes::journal::router())
        .merge(routes::journal_runs::router())
        .merge(routes::views::router())
        .merge(routes::calendar::router())
        .merge(routes::calendar_feeds::router())
        .merge(routes::view_feeds::router())
        .merge(routes::focus::router())
        .merge(routes::web_read::router())
        .merge(routes::web_watches::router())
        .merge(routes::notifications::router())
        .merge(routes::push_subscriptions::router())
        .merge(routes::activity::router())
        .merge(routes::agents::router())
        .merge(routes::needs::router())
        .merge(routes::task_agents::router())
        .merge(routes::related::router())
        .merge(routes::about::router())
        .merge(routes::working::router())
        .merge(routes::presence::router())
        .merge(routes::reports::router())
        .merge(routes::marks::router())
        .merge(routes::rates::router())
        .merge(routes::members::router())
        .merge(routes::export::router())
        .merge(routes::sessions::router())
        .merge(routes::accounts::router())
        .merge(routes::onboarding::router())
        .merge(routes::keys::router())
        .merge(routes::ai::router())
        .merge(routes::workflow_keys::router())
        .merge(routes::workflows::router())
        .merge(routes::workflow_tries::router())
        .merge(routes::workflow_versions::router())
        .merge(routes::settings_passkeys::router())
        .merge(routes::settings_sign_in::router())
        .merge(routes::settings_devices::router())
        .merge(routes::settings_runners::router())
        .merge(routes::capture_token::router())
        .merge(routes::extensions::router())
        .merge(routes::extension_records::router())
        .merge(routes::connections::router())
        .merge(routes::extension_files::router())
        .merge(routes::extension_encryptions::router())
        .merge(routes::admin::router())
        .merge(routes::access_requests::router())
        .merge(routes::diagnostics::router())
        .merge(routes::live::router())
        .layer(CompressionLayer::new().compress_when(large_json))
        // Rails routes by method and path together, so a known path with
        // another method is a 404 too.
        .method_not_allowed_fallback(routes::not_found);
    let state = AppState {
        pool,
        throttle: Arc::default(),
        rate_limits: Arc::default(),
        suggestions: Arc::default(),
        at_rest,
        files,
    };
    let site = Router::new()
        .route("/up", get(routes::health))
        .route("/version", get(version::show))
        .merge(routes::site_assets::router())
        .merge(routes::live_reload::router())
        .merge(routes::integrations::router())
        .merge(routes::sign_in::router())
        .merge(routes::docs::router())
        .merge(routes::download::router())
        .merge(routes::changelog::router())
        .merge(routes::home::router())
        .merge(routes::launch_signups::router())
        .merge(routes::web_app::router())
        .merge(routes::community::router())
        .merge(routes::published::router())
        .merge(routes::view_feeds::public_router())
        .merge(routes::ai::endpoint::router())
        .merge(routes::ai::browser::site_router())
        .merge(routes::mcp_oauth::router())
        .nest("/api/v1", api)
        .fallback(routes::not_found)
        .with_state(state.clone());
    // A verified domain's requests are routed before this server's own
    // routes see them, so the domain check wraps the whole site.
    Router::new()
        .fallback_service(site)
        .layer(axum::middleware::from_fn_with_state(
            state,
            routes::published::custom_domain,
        ))
        .layer(axum::middleware::from_fn(cors::cors))
        .layer(axum::middleware::from_fn(hsts))
        // Method and path only: a query string can carry a token.
        .layer(TraceLayer::new_for_http().make_span_with(|request: &Request<_>| {
            let id = request
                .headers()
                .get("x-request-id")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default();
            let path = logged_path(request.uri().path());
            tracing::info_span!("request", method = %request.method(), path = %path, request_id = %id)
        }))
        // Outside the trace layer, so its span has the id.
        .layer(axum::middleware::from_fn(version::request_id))
        .layer(axum::middleware::from_fn(writer_slot))
}

/// Gives each request room for the session that signs it in, which the
/// changes it saves record.
async fn writer_slot(request: Request<axum::body::Body>, next: axum::middleware::Next) -> Response {
    changes::with_writer_slot(next.run(request)).await
}

/// Whether an answer is worth compressing. A download keeps its length and
/// the live stream is not held back.
fn large_json(_: StatusCode, _: Version, headers: &HeaderMap, _: &Extensions) -> bool {
    let header = |name| {
        headers
            .get(name)
            .and_then(|v: &HeaderValue| v.to_str().ok())
    };
    !headers.contains_key(header::CONTENT_DISPOSITION)
        && header(header::CONTENT_TYPE).is_some_and(|kind| kind.starts_with("application/json"))
        && header(header::CONTENT_LENGTH)
            .and_then(|length| length.parse::<usize>().ok())
            .is_none_or(|length| length > 1024)
}

/// The path as logged: a sign-in link's code signs its holder in, and a
/// view feed's secret reads the member's tasks or events.
fn logged_path(path: &str) -> &str {
    if path.starts_with("/session/magic_link/") && path != "/session/magic_link/new" {
        "/session/magic_link/[FILTERED]"
    } else if path.starts_with(routes::view_feeds::FEED_PATH) {
        "/feeds/views/[FILTERED]"
    } else {
        path
    }
}

/// Strict-Transport-Security for the app's own https host. The proxy
/// terminates TLS, so there is no redirect (`assume_ssl`). A day and no
/// `includeSubDomains`, so a browser forgets it quickly if https breaks
/// and other hosts under this domain are not pinned. Publishing domains
/// get none.
async fn hsts(request: Request<axum::body::Body>, next: axum::middleware::Next) -> Response {
    let own_host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|h| h.split(':').next() == Some(site::host().as_str()));
    let mut response = next.run(request).await;
    if own_host && site::origin().starts_with("https:") {
        response.headers_mut().insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=86400"),
        );
    }
    response
}

/// Settings from the environment. `DATABASE_URL` holds a password, so this
/// type has no `Debug`.
pub struct Config {
    pub database_url: String,
    pub bind: SocketAddr,
    pub pool_size: u32,
    pub at_rest: at_rest::Key,
    pub files: Arc<files::Files>,
}

impl Config {
    /// `DATABASE_URL` (or the `AQUAMARINE_DATABASE_*` parts, see
    /// `database_url`), `AQUAMARINE_BIND` (default 127.0.0.1:3000),
    /// `AQUAMARINE_DB_POOL` (default 5), the at-rest encryption keys
    /// (`at_rest::Key::from_env`), the attachment store
    /// (`files::Files::from_env`) and `SECRET_KEY_BASE`, which production
    /// must set.
    pub fn from_env() -> Result<Self, String> {
        verifier::check_secret_key_base()?;
        let database_url = database_url(|name| std::env::var(name).ok())?;
        let bind = std::env::var("AQUAMARINE_BIND").unwrap_or_else(|_| "127.0.0.1:3000".into());
        let bind = bind
            .parse()
            .map_err(|_| format!("AQUAMARINE_BIND is not an address: {bind}"))?;
        let pool_size = match std::env::var("AQUAMARINE_DB_POOL") {
            Ok(size) => size
                .parse()
                .map_err(|_| format!("AQUAMARINE_DB_POOL is not a number: {size}"))?,
            Err(_) => 5,
        };
        Ok(Self {
            database_url,
            bind,
            pool_size,
            at_rest: at_rest::Key::from_env()?,
            files: Arc::new(files::Files::from_env()?),
        })
    }
}

/// `DATABASE_URL`, or else a URL built from the variables the Rails app
/// reads: `AQUAMARINE_DATABASE_HOST`, `_USER` and `_PASSWORD` (required),
/// `_PORT` (default 5432) and `_NAME` (default `aquamarine_production`).
/// Errors never include the password.
fn database_url(var: impl Fn(&str) -> Option<String>) -> Result<String, String> {
    if let Some(url) = var("DATABASE_URL") {
        return Ok(url);
    }
    let Some(host) = var("AQUAMARINE_DATABASE_HOST") else {
        return Err("DATABASE_URL is not set".into());
    };
    let required = |name: &str| var(name).ok_or_else(|| format!("{name} is not set"));
    let user = required("AQUAMARINE_DATABASE_USER")?;
    let password = required("AQUAMARINE_DATABASE_PASSWORD")?;
    let port = match var("AQUAMARINE_DATABASE_PORT") {
        Some(port) => port
            .parse::<u16>()
            .map_err(|_| format!("AQUAMARINE_DATABASE_PORT is not a port: {port}"))?,
        None => 5432,
    };
    let name = var("AQUAMARINE_DATABASE_NAME").unwrap_or_else(|| "aquamarine_production".into());
    let mut url = url::Url::parse(&format!("postgres://{host}"))
        .map_err(|_| format!("AQUAMARINE_DATABASE_HOST is not a host name: {host}"))?;
    // The setters percent-encode, so a password with `@` or `/` stays intact.
    let parts_ok = url.set_username(&user).is_ok()
        && url.set_password(Some(&password)).is_ok()
        && url.set_port(Some(port)).is_ok();
    if !parts_ok {
        return Err("AQUAMARINE_DATABASE_* does not form a URL".into());
    }
    url.set_path(&name);
    Ok(url.into())
}

#[cfg(test)]
mod logged_path_tests {
    use super::logged_path;

    #[test]
    fn sign_in_codes_are_filtered() {
        assert_eq!(
            logged_path("/session/magic_link/ABC123"),
            "/session/magic_link/[FILTERED]"
        );
        assert_eq!(
            logged_path("/session/magic_link/new"),
            "/session/magic_link/new"
        );
        assert_eq!(logged_path("/api/v1/pages"), "/api/v1/pages");
    }

    #[test]
    fn view_feed_secrets_are_filtered() {
        assert_eq!(
            logged_path("/feeds/views/abcdefghijkmnopqrstuvwxyz1234567.ics"),
            "/feeds/views/[FILTERED]"
        );
    }
}

#[cfg(test)]
mod database_url_tests {
    use super::database_url;
    use std::collections::HashMap;

    fn from(pairs: &[(&str, &str)]) -> Result<String, String> {
        let vars: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        database_url(|name| vars.get(name).cloned())
    }

    #[test]
    fn database_url_wins_over_parts() {
        let url = from(&[
            ("DATABASE_URL", "postgres://a/b"),
            ("AQUAMARINE_DATABASE_HOST", "h"),
        ]);
        assert_eq!(url.unwrap(), "postgres://a/b");
    }

    #[test]
    fn builds_from_parts_and_encodes_the_password() {
        let url = from(&[
            ("AQUAMARINE_DATABASE_HOST", "db.internal"),
            ("AQUAMARINE_DATABASE_USER", "aqua"),
            ("AQUAMARINE_DATABASE_PASSWORD", "p@ss/w:rd"),
        ])
        .unwrap();
        assert_eq!(
            url,
            "postgres://aqua:p%40ss%2Fw%3Ard@db.internal:5432/aquamarine_production"
        );
    }

    #[test]
    fn missing_password_names_the_variable_only() {
        let err = from(&[
            ("AQUAMARINE_DATABASE_HOST", "h"),
            ("AQUAMARINE_DATABASE_USER", "u"),
        ])
        .unwrap_err();
        assert_eq!(err, "AQUAMARINE_DATABASE_PASSWORD is not set");
    }

    #[test]
    fn nothing_set_asks_for_database_url() {
        assert_eq!(from(&[]).unwrap_err(), "DATABASE_URL is not set");
    }
}
