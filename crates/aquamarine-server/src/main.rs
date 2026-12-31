use std::net::SocketAddr;
use std::process::ExitCode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use aquamarine_server::{
    Config, app, check, close_streams, meaning, migrate, production, queue, sweep_files,
    warn_of_private_hosts, warn_of_push_settings,
};
use axum::extract::Request;
use axum::middleware::{Next, from_fn};
use axum::response::Response;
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
    let site = app(pool, config.at_rest, config.files).layer(from_fn(count));
    axum::serve(
        listener,
        site.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        let linger = stop_signal().await;
        let asked = Instant::now();
        close_streams();
        // The jobs stop first: a request that takes long must not keep them
        // from being released before the host kills the process.
        tokio::join!(worker.stop(), tokio::time::sleep(linger));
        while IN_FLIGHT.load(Ordering::Relaxed) > 0 && asked.elapsed() < queue::STOP_GRACE {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// How long the server goes on answering after SIGTERM: during a deploy the
/// proxy sends requests to the old server for a moment after the new one runs.
const LINGER: Duration = Duration::from_secs(3);

/// Waits for the signal to stop, and answers how long to linger after it:
/// not after ctrl-c, which a person presses, nor outside production, where
/// no proxy is in front and a restart or a test waits for the end.
async fn stop_signal() -> Duration {
    use tokio::signal::unix::{SignalKind, signal};
    if let Ok(mut terminate) = signal(SignalKind::terminate()) {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = terminate.recv() => if production() { return LINGER },
        }
    } else {
        let _ = tokio::signal::ctrl_c().await;
    }
    Duration::ZERO
}

/// The requests whose answer has not started. While there are some, the port
/// stays open, so that others sent meanwhile are not refused.
static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

/// Counted until dropped, also when the client goes away.
struct Counted;

impl Drop for Counted {
    fn drop(&mut self) {
        IN_FLIGHT.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn count(request: Request, next: Next) -> Response {
    if request.method() == "POST" && request.uri().path().ends_with("/ai/runs") {
        aquamarine_server::measure::mark("http");
    }
    IN_FLIGHT.fetch_add(1, Ordering::Relaxed);
    let _counted = Counted;
    next.run(request).await
}
