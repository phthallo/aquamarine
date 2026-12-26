use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

/// An error answer: `{"error": ...}` plus any extra fields, as the Rails
/// controllers render them.
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    body: Value,
    /// See [`deadlock`]: the request may be tried again in a new transaction.
    deadlock: bool,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self::with(status, json!({ "error": message.into() }))
    }

    pub fn with(status: StatusCode, body: Value) -> Self {
        Self {
            status,
            body,
            deadlock: false,
        }
    }

    pub fn deadlock(&self) -> bool {
        self.deadlock
    }

    /// What `ActiveRecord::RecordNotFound` becomes.
    pub fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not found")
    }

    pub fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
    }

    pub fn unauthenticated() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthenticated")
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }

    pub fn unprocessable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, message)
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    pub fn body(&self) -> &Value {
        &self.body
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}

/// Postgres stopped the transaction to end a deadlock (40P01), or because it
/// waited for a lock longer than its own `lock_timeout` (55P03).
pub fn deadlock(error: &sqlx::Error) -> bool {
    matches!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("40P01" | "55P03")
    )
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        tracing::error!(%error, "database error");
        Self {
            deadlock: deadlock(&error),
            ..Self::internal()
        }
    }
}
