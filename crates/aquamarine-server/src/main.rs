use std::net::SocketAddr;
use std::process::ExitCode;

use aquamarine_server::{
    Config, app, check, meaning, migrate, queue, sweep_files, warn_of_private_hosts,
    warn_of_push_settings,
};
use sqlx::Executor;
use sqlx::postgres::PgPoolOptions;
use tracing_subscriber::filter::{LevelFilter, Targets};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

mod init;

#[tokio::main]
async fn main() -> ExitCode {
    let mut args = std::env::args().skip(1).peekable();
    if args.peek().is_some_and(|arg| arg == "init") {
        return init::main(args.skip(1));
    }
    if args.peek().is_some_and(|arg| arg == "check") {
        return check::main(args.skip(1)).await;
    }
    // AQUAMARINE_LOG is a level (error, warn, info, debug, trace), optionally
    // followed by target=level overrides, as in `info,tower_http=debug`.
    let filter = std::env::var("AQUAMARINE_LOG")
        .ok()
        .and_then(|filter| filter.parse::<Targets>().ok())
        .unwrap_or_else(|| Targets::new().with_default(LevelFilter::INFO));
    tracing_subscriber::fmt()
        .with_max_level(LevelFilter::TRACE)
        .finish()
        .with(filter)
        .init();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let config = Config::from_env()?;
    warn_of_private_hosts();
    warn_of_push_settings();
    let pool = PgPoolOptions::new()
        .max_connections(config.pool_size)
        // Compiling these queries takes longer than running them. Set here
        // because a connection pooler may refuse it as a startup option.
        .after_connect(|conn, _| {
            Box::pin(async move { conn.execute("SET jit = off").await.map(|_| ()) })
        })
        .connect(&config.database_url)
        .await
        .map_err(|e| format!("cannot reach the database: {e}"))?;
    let applied = migrate::run(&pool)
        .await
        .map_err(|e| format!("cannot apply the server's migrations: {e}"))?;
    if applied > 0 {
        tracing::info!(applied, "applied migrations");
    }
    let listener = tokio::net::TcpListener::bind(config.bind)
        .await
        .map_err(|e| format!("cannot listen on {}: {e}", config.bind))?;
    let worker = queue::start(pool.clone());
    sweep_files(pool.clone(), config.files.clone());
    meaning::start(pool.clone(), config.meaning);
    tracing::info!(address = %config.bind, "listening");
    let served = axum::serve(
        listener,
        app(pool, config.at_rest, config.files).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        use tokio::signal::unix::{SignalKind, signal};
        match signal(SignalKind::terminate()) {
            Ok(mut terminate) => {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {}
                    _ = terminate.recv() => {}
                }
            }
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    })
    .await
    .map_err(|e| e.to_string());
    worker.stop().await;
    served
}
