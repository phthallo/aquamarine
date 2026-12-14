//! `POST /diagnostics/crash_reports`: a crash report from the app of a
//! person who agreed to send them. The report is scrubbed again here
//! ([`aquamarine_core::api::crash::scrub`]) and stored with no user,
//! workspace, session or address: the session is read only to check the
//! person's consent and to limit how often it sends.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use aquamarine_core::api::crash::{self, CrashReport};
use axum::Router;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::post;
use chrono::{DurationRound, TimeDelta};
use serde_json::{Value, json};
use sqlx::Row;
use sqlx::postgres::PgRow;
use uuid::Uuid;

use crate::auth::{Controller, Rule, Signed};
use crate::{ApiError, AppState};

pub struct CrashReportsController;

impl Controller for CrashReportsController {
    const PATH: &'static str = "diagnostics/crash_reports";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

/// The largest report body accepted.
const MAX_BYTES: usize = 16 * 1024;
const PER_HOUR: u32 = 20;

pub fn router() -> Router<AppState> {
    Router::new().route("/diagnostics/crash_reports", post(create))
}

/// Reports per session in the current hour, in memory: a restart clears it.
static SENT: Mutex<Option<HashMap<Uuid, (u32, Instant)>>> = Mutex::new(None);

fn over_limit(session: Uuid) -> bool {
    let mut sent = SENT.lock().unwrap_or_else(|e| e.into_inner());
    let map = sent.get_or_insert_with(HashMap::new);
    let hour = Duration::from_secs(3600);
    map.retain(|_, (_, since)| since.elapsed() < hour);
    let entry = map.entry(session).or_insert((0, Instant::now()));
    entry.0 += 1;
    entry.0 > PER_HOUR
}

async fn create(
    ctx: Signed<CrashReportsController>,
    State(state): State<AppState>,
    body: Bytes,
) -> Result<StatusCode, ApiError> {
    if !ctx.session.app() {
        return Err(ApiError::forbidden(
            "only the app itself can send crash reports",
        ));
    }
    let user = ctx
        .user
        .as_ref()
        .ok_or_else(|| ApiError::forbidden("profile incomplete"))?;
    let consent: Option<String> =
        sqlx::query_scalar("SELECT diagnostics_consent FROM users WHERE id = $1")
            .bind(user.id)
            .fetch_one(&state.pool)
            .await?;
    if consent.as_deref() != Some("granted") {
        return Err(ApiError::forbidden("crash reports are off for this person"));
    }
    if body.len() > MAX_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "crash report is too large",
        ));
    }
    let report: CrashReport = serde_json::from_slice(&body).map_err(|_| {
        crate::params::invalid(&["Crash report is not in the expected shape".into()])
    })?;
    let report = crash::scrub(report).map_err(|why| crate::params::invalid(&[why]))?;
    if over_limit(ctx.session.id) {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many crash reports, try again later",
        ));
    }
    let hour = crate::time::now()
        .duration_trunc(TimeDelta::hours(1))
        .unwrap_or_else(|_| crate::time::now());
    let id = Uuid::parse_str(&report.id).map_err(|_| ApiError::not_found())?;
    sqlx::query(
        "INSERT INTO crash_reports (id, fingerprint, error_name, message, status, frames, screen, \
         breadcrumbs, app_version, app_commit, platform, os, browser, pages_sealed, received_hour) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) \
         ON CONFLICT (id) DO NOTHING",
    )
    .bind(id)
    .bind(crash::fingerprint(&report))
    .bind(&report.error_name)
    .bind(&report.message)
    .bind(report.status.map(i32::from))
    .bind(serde_json::to_value(&report.frames).unwrap_or(Value::Array(vec![])))
    .bind(&report.screen)
    .bind(serde_json::to_value(&report.breadcrumbs).unwrap_or(Value::Array(vec![])))
    .bind(&report.app_version)
    .bind(&report.app_commit)
    .bind(&report.platform)
    .bind(&report.os)
    .bind(&report.browser)
    .bind(report.pages_sealed)
    .bind(hour)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// A stored report as the stats page shows it.
pub(crate) fn report_json(row: &PgRow) -> Result<Value, ApiError> {
    Ok(json!({
        "id": row.try_get::<Uuid, _>("id")?.to_string(),
        "fingerprint": row.try_get::<String, _>("fingerprint")?,
        "error_name": row.try_get::<String, _>("error_name")?,
        "message": row.try_get::<Option<String>, _>("message")?,
        "status": row.try_get::<Option<i32>, _>("status")?,
        "frames": row.try_get::<Value, _>("frames")?,
        "screen": row.try_get::<String, _>("screen")?,
        "breadcrumbs": row.try_get::<Value, _>("breadcrumbs")?,
        "app_version": row.try_get::<String, _>("app_version")?,
        "app_commit": row.try_get::<String, _>("app_commit")?,
        "platform": row.try_get::<String, _>("platform")?,
        "os": row.try_get::<String, _>("os")?,
        "browser": row.try_get::<Option<String>, _>("browser")?,
        "pages_sealed": row.try_get::<bool, _>("pages_sealed")?,
        "received_hour": row
            .try_get::<chrono::NaiveDateTime, _>("received_hour")?
            .and_utc()
            .to_rfc3339(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_may_send_twenty_reports_an_hour() {
        let session = Uuid::new_v4();
        for _ in 0..PER_HOUR {
            assert!(!over_limit(session));
        }
        assert!(over_limit(session));
        assert!(!over_limit(Uuid::new_v4()));
    }
}
