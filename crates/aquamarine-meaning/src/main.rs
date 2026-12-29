//! Turns texts into vectors for search by meaning. It keeps no text and logs
//! none, and has no access to the database or the internet.
//!
//! `POST /vectors` takes `{"kind": "question", "texts": ["..."]}`, or kind
//! "passage" with several texts, and answers `{"model": "...", "vectors":
//! [[...]]}`. 503 means busy: try again later. `GET /up` is the health check.
mod line;
mod model;

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Instant;

use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::http::header::RETRY_AFTER;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use tokio::signal::unix::{SignalKind, signal};

use line::Line;
use model::Model;

/// Texts in one request. A question comes alone, so that none waits long.
const TEXTS: usize = 16;
/// Characters in one text.
const LENGTH: usize = 4_000;
/// Bytes in one request: every character may be written as `\ud83d\ude00`.
const BODY: usize = TEXTS * LENGTH * 12 + 1_024;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Question,
    Passage,
}

#[derive(Deserialize)]
struct Ask {
    kind: Kind,
    texts: Vec<String>,
}

struct Service {
    line: Line,
    model: Model,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    // The message of a panic can quote the text that caused it.
    std::panic::set_hook(Box::new(|panic| match panic.location() {
        Some(at) => eprintln!("panicked at {at}"),
        None => eprintln!("panicked"),
    }));
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn setting(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.into())
}

async fn run() -> Result<(), String> {
    let bind = setting("AQUAMARINE_MEANING_BIND", "127.0.0.1:3100");
    let folder = PathBuf::from(setting("AQUAMARINE_MEANING_MODEL", "model"));
    let threads = setting("AQUAMARINE_MEANING_THREADS", "1")
        .parse::<usize>()
        .ok()
        .filter(|threads| (1..=64).contains(threads))
        .ok_or("AQUAMARINE_MEANING_THREADS must be a number from 1 to 64")?;
    let mut terminate = signal(SignalKind::terminate()).map_err(|e| e.to_string())?;

    let from = Instant::now();
    let model = Model::load(&folder)?;
    eprintln!("loaded {} in {:.1?}", model.name, from.elapsed());
    let service = Arc::new(Service {
        line: Line::default(),
        model,
    });
    let listener = tokio::net::TcpListener::bind(&bind)
        .await
        .map_err(|e| format!("cannot listen on {bind}: {e}"))?;
    let workers: Vec<_> = (0..threads)
        .map(|_| {
            let service = Arc::clone(&service);
            std::thread::spawn(move || service.line.work(&service.model))
        })
        .collect();
    eprintln!("listening on {bind}");

    let app = Router::new()
        .route("/up", get(|| async { "ok" }))
        .route("/vectors", post(vectors))
        .layer(DefaultBodyLimit::max(BODY))
        .with_state(Arc::clone(&service));
    let served = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
            service.line.stop();
        })
        .await;
    for worker in workers {
        let _ = worker.join();
    }
    served.map_err(|e| e.to_string())
}

fn refuse(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

fn busy(error: &str) -> Response {
    let mut response = refuse(StatusCode::SERVICE_UNAVAILABLE, error);
    response.headers_mut().insert(RETRY_AFTER, 1.into());
    response
}

async fn vectors(
    State(service): State<Arc<Service>>,
    body: Result<Json<Ask>, JsonRejection>,
) -> Response {
    let Json(Ask { kind, texts }) = match body {
        Ok(body) => body,
        // Its own message can quote the request.
        Err(rejection) => {
            let status = rejection.status();
            let error = if status == StatusCode::PAYLOAD_TOO_LARGE {
                "the request is too large"
            } else {
                "send JSON with kind, question or passage, and texts, a list of strings"
            };
            return refuse(status, error);
        }
    };
    let question = matches!(kind, Kind::Question);
    let most = if question { 1 } else { TEXTS };
    if texts.is_empty() || texts.len() > most {
        return refuse(
            StatusCode::UNPROCESSABLE_ENTITY,
            &format!("send at least 1 and at most {most} of this kind"),
        );
    }
    for (at, text) in texts.iter().enumerate() {
        if text.trim().is_empty() {
            return refuse(
                StatusCode::UNPROCESSABLE_ENTITY,
                &format!("text {at} is empty"),
            );
        }
        if text.chars().count() > LENGTH {
            return refuse(
                StatusCode::PAYLOAD_TOO_LARGE,
                &format!("text {at} is longer than {LENGTH} characters"),
            );
        }
    }
    let Some(answer) = service.line.join(question, texts) else {
        return busy("busy");
    };
    match answer.await {
        Ok(Ok(vectors)) => {
            Json(json!({ "model": service.model.name, "vectors": vectors })).into_response()
        }
        Ok(Err(error)) => refuse(StatusCode::INTERNAL_SERVER_ERROR, error),
        Err(_) => busy("stopping"),
    }
}
