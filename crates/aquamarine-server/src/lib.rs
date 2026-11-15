//! The /api/v1 server that replaces the Rails app. It owns the schema:
//! migrations/ holds a baseline equal to the one Rails made (db/schema.rb)
//! and the job queue's tables, applied by [`migrate::run`];
//! docs/server-routes.md lists the routes still to port.
use std::net::SocketAddr;
use std::sync::Arc;

use axum::Router;
use axum::http::Request;
use axum::routing::get;
use sqlx::PgPool;
use tower_http::trace::TraceLayer;

pub mod at_rest;
pub mod auth;
mod browser;
mod changes;
mod dns;
mod encryption;
mod error;
mod integrations;
mod jobs;
mod json_schema;
mod key_ring;
mod mailer;
pub mod migrate;
mod outbound;
mod params;
mod preferences;
pub mod queue;
mod reports;
mod routes;
mod site;
mod tags;
mod time;
mod token;
mod verifier;
mod webauthn;
mod webhooks;
mod zones;

pub use error::ApiError;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub throttle: Arc<auth::Throttle>,
    pub rate_limits: Arc<auth::RateLimits>,
    /// Opens and seals the columns Rails encrypts at rest.
    pub at_rest: at_rest::Key,
}

pub fn app(pool: PgPool, at_rest: at_rest::Key) -> Router {
    let api = Router::new()
        .route("/me", get(routes::me).patch(routes::update_me))
        .merge(routes::projects::router())
        .merge(routes::tasks::router())
        .merge(routes::pages::router())
        .merge(routes::publishing_domains::router())
        .merge(routes::routines::router())
        .merge(routes::settings_tags::router())
        .merge(routes::settings_webhooks::router())
        .merge(routes::settings_ask::router())
        .merge(routes::captures::router())
        .merge(routes::views::router())
        .merge(routes::calendar::router())
        .merge(routes::focus::router())
        .merge(routes::notifications::router())
        .merge(routes::members::router())
        .merge(routes::export::router())
        .merge(routes::sessions::router())
        .merge(routes::accounts::router())
        .merge(routes::onboarding::router())
        .merge(routes::keys::router())
        .merge(routes::ai::router())
        .merge(routes::settings_passkeys::router())
        .merge(routes::settings_devices::router())
        .merge(routes::extensions::router())
        .merge(routes::extension_records::router())
        .merge(routes::connections::router())
        .merge(routes::extension_files::router())
        .merge(routes::extension_encryptions::router())
        // Rails routes by method and path together, so a known path with
        // another method is a 404 too.
        .method_not_allowed_fallback(routes::not_found);
    let state = AppState {
        pool,
        throttle: Arc::default(),
        rate_limits: Arc::default(),
        at_rest,
    };
    let site = Router::new()
        .route("/up", get(routes::health))
        .merge(routes::integrations::router())
        .merge(routes::sign_in::router())
        .merge(routes::docs::router())
        .merge(routes::home::router())
        .merge(routes::web_app::router())
        .merge(routes::community::router())
        .merge(routes::published::router())
        .merge(routes::ai::endpoint::router())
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
        // Method and path only: a query string can carry a token.
        .layer(TraceLayer::new_for_http().make_span_with(|request: &Request<_>| {
            tracing::info_span!("request", method = %request.method(), path = %request.uri().path())
        }))
}

/// Settings from the environment. `DATABASE_URL` holds a password, so this
/// type has no `Debug`.
pub struct Config {
    pub database_url: String,
    pub bind: SocketAddr,
    pub pool_size: u32,
    pub at_rest: at_rest::Key,
}

impl Config {
    /// `DATABASE_URL` (required), `AQUAMARINE_BIND` (default
    /// 127.0.0.1:3000), `AQUAMARINE_DB_POOL` (default 5), the at-rest
    /// encryption keys (`at_rest::Key::from_env`) and `SECRET_KEY_BASE`,
    /// which production must set.
    pub fn from_env() -> Result<Self, String> {
        verifier::check_secret_key_base()?;
        let database_url =
            std::env::var("DATABASE_URL").map_err(|_| "DATABASE_URL is not set".to_string())?;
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
        })
    }
}
