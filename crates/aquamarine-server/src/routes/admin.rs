//! `/admin`: the server stats page's data, for the people listed in
//! `AQUAMARINE_OPERATOR_EMAILS` signed in through the app itself. Everyone
//! else gets 404, so the routes do not show they exist. Stats hold counts
//! and scrubbed crash reports only. The one part that names people is the
//! list of requests for an account (`/admin/signups`): each holds the
//! address and the note the requester sent. The launch list's export
//! (`/admin/launch_signups.csv`) names people too: it holds the addresses
//! left on the homepage. Nothing here reads notes, tags, tasks, captures or
//! extension records.
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{NaiveDate, TimeDelta, Utc};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::Row;
use uuid::Uuid;

use crate::auth::{Controller, Rule, Signed};
use crate::params::{self, Params};
use crate::{ApiError, AppState, instance_stats, launch_signups, recurring_watch, signups};

pub struct AdminController;

impl Controller for AdminController {
    const PATH: &'static str = "admin";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

/// Breakdown cells below this are hidden, so a shared screen or screenshot
/// does not single anyone out. It does not hide anything from someone who
/// can query the database.
pub(crate) const SMALL_COUNT: i64 = 5;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/admin/stats", get(stats))
        .route("/admin/crashes", get(crashes))
        .route("/admin/crashes/{fingerprint}", get(crash))
        .route("/admin/signups", get(show_signups).put(update_signups))
        .route(
            "/admin/access_requests/{id}",
            patch(update_request).delete(destroy_request),
        )
        .route(
            "/admin/launch_signups",
            get(show_launch_list)
                .put(update_launch_list)
                .delete(destroy_launch_signups),
        )
        .route("/admin/launch_signups.csv", get(launch_list_csv))
}

fn require_operator(ctx: &Signed<AdminController>) -> Result<(), ApiError> {
    if ctx.session.app() && crate::auth::operator(&ctx.email_address) {
        Ok(())
    } else {
        Err(ApiError::not_found())
    }
}

fn private(body: Value) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

#[derive(Deserialize)]
struct Range {
    days: Option<i64>,
}

/// `GET /admin/stats?days=30`: one entry per day, oldest first, plus
/// totals over the range, and how the recurring jobs do now. `days` is 1 to
/// 3650; leave it out for 30.
async fn stats(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    Query(range): Query<Range>,
) -> Result<Response, ApiError> {
    require_operator(&ctx)?;
    let days = range.days.unwrap_or(30).clamp(1, 3650);
    let today = Utc::now().date_naive();
    let mut conn = state.pool.acquire().await?;
    instance_stats::build_day(&mut conn, today).await?;
    let from = today - TimeDelta::days(days - 1);
    let rows = sqlx::query(
        "SELECT * FROM instance_daily_stats WHERE day >= $1 AND day <= $2 ORDER BY day",
    )
    .bind(from)
    .bind(today)
    .fetch_all(&mut *conn)
    .await?;
    let mut entries = Vec::new();
    let (mut cohort_1, mut retained_1, mut cohort_4, mut retained_4) = (0, 0, 0, 0);
    let mut signups = 0;
    for row in &rows {
        let day: NaiveDate = row.try_get("day")?;
        let platforms: Value = row.try_get("active_by_platform")?;
        cohort_1 += i64::from(row.try_get::<Option<i32>, _>("cohort_week_1")?.unwrap_or(0));
        retained_1 += i64::from(
            row.try_get::<Option<i32>, _>("retained_week_1")?
                .unwrap_or(0),
        );
        cohort_4 += i64::from(row.try_get::<Option<i32>, _>("cohort_week_4")?.unwrap_or(0));
        retained_4 += i64::from(
            row.try_get::<Option<i32>, _>("retained_week_4")?
                .unwrap_or(0),
        );
        let n = |key: &str| row.try_get::<i32, _>(key).map(i64::from);
        signups += n("signups")?;
        entries.push(json!({
            "day": day.to_string(),
            "signups": n("signups")?,
            "workspaces": n("workspaces")?,
            "onboarded": n("onboarded")?,
            "daily_active": n("daily_active")?,
            "active_by_platform": suppress(&platforms),
        }));
    }
    let latest = rows.last();
    let latest_n = |key: &str| -> Result<i64, ApiError> {
        Ok(latest
            .map(|r| r.try_get::<i32, _>(key))
            .transpose()?
            .map_or(0, i64::from))
    };
    Ok(private(json!({
        "small_count": SMALL_COUNT,
        "days": entries,
        "signups": signups,
        "weekly_active": latest_n("weekly_active")?,
        "monthly_active": latest_n("monthly_active")?,
        "retention_week_1": retention(cohort_1, retained_1),
        "retention_week_4": retention(cohort_4, retained_4),
        "sealed_workspaces": latest_n("sealed_workspaces")?,
        "consent": {
            "granted": latest_n("consent_granted")?,
            "declined": latest_n("consent_declined")?,
            "unasked": latest_n("consent_unasked")?,
        },
        "recurring": recurring_watch::list(&mut conn).await?,
    })))
}

/// The share of a signup cohort that came back, or null when the cohort
/// is smaller than [`SMALL_COUNT`].
fn retention(cohort: i64, retained: i64) -> Value {
    if cohort < SMALL_COUNT {
        Value::Null
    } else {
        json!({ "cohort": cohort, "retained": retained })
    }
}

/// A breakdown with each count from 1 to `SMALL_COUNT - 1` set to null.
/// When that hides exactly one cell, the next smallest is hidden too, so
/// the hidden one cannot be worked out from the day's total.
pub(crate) fn suppress(cells: &Value) -> Value {
    let Some(cells) = cells.as_object() else {
        return Value::Object(Map::new());
    };
    let small = |n: i64| n > 0 && n < SMALL_COUNT;
    let counts: Vec<(&String, i64)> = cells
        .iter()
        .map(|(k, v)| (k, v.as_i64().unwrap_or(0)))
        .collect();
    let mut hidden: Vec<&String> = counts
        .iter()
        .filter(|(_, n)| small(*n))
        .map(|(k, _)| *k)
        .collect();
    if hidden.len() == 1
        && let Some((k, _)) = counts
            .iter()
            .filter(|(k, n)| !hidden.contains(k) && *n > 0)
            .min_by_key(|(_, n)| *n)
    {
        hidden.push(k);
    }
    Value::Object(
        counts
            .iter()
            .map(|(k, n)| {
                let v = if hidden.contains(k) {
                    Value::Null
                } else {
                    Value::from(*n)
                };
                ((*k).clone(), v)
            })
            .collect(),
    )
}

/// `GET /admin/crashes?days=30`: reports grouped by fingerprint, most
/// recent first. Reports carry no person, so counts are not hidden.
async fn crashes(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    Query(range): Query<Range>,
) -> Result<Response, ApiError> {
    require_operator(&ctx)?;
    let days = range
        .days
        .unwrap_or(30)
        .clamp(1, instance_stats::CRASH_KEEP_DAYS);
    let since = Utc::now().naive_utc() - TimeDelta::days(days);
    let rows = sqlx::query(
        "SELECT fingerprint, max(error_name) AS error_name, \
         (array_agg(frames->0 ORDER BY received_hour DESC))[1] AS top_frame, \
         count(*) AS reports, max(received_hour) AS last_seen, \
         array_agg(DISTINCT app_version) AS versions, \
         array_agg(DISTINCT platform) AS platforms \
         FROM crash_reports WHERE received_hour >= $1 \
         GROUP BY fingerprint ORDER BY max(received_hour) DESC LIMIT 200",
    )
    .bind(since)
    .fetch_all(&state.pool)
    .await?;
    let groups = rows
        .iter()
        .map(|row| {
            Ok(json!({
                "fingerprint": row.try_get::<String, _>("fingerprint")?,
                "error_name": row.try_get::<String, _>("error_name")?,
                "top_frame": row.try_get::<Option<Value>, _>("top_frame")?,
                "reports": row.try_get::<i64, _>("reports")?,
                "last_seen": row.try_get::<chrono::NaiveDateTime, _>("last_seen")?
                    .and_utc()
                    .to_rfc3339(),
                "versions": row.try_get::<Vec<String>, _>("versions")?,
                "platforms": row.try_get::<Vec<String>, _>("platforms")?,
            }))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(private(json!({ "groups": groups })))
}

/// `GET /admin/crashes/:fingerprint`: the newest report of a group, as
/// stored.
async fn crash(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    Path(fingerprint): Path<String>,
) -> Result<Response, ApiError> {
    require_operator(&ctx)?;
    let row = sqlx::query(
        "SELECT * FROM crash_reports WHERE fingerprint = $1 ORDER BY received_hour DESC LIMIT 1",
    )
    .bind(&fingerprint)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(private(crate::routes::diagnostics::report_json(&row)?))
}

/// An operator's write: an unrestricted app session with a user, who is
/// recorded as the one who changed it.
fn writer(ctx: &Signed<AdminController>) -> Result<Uuid, ApiError> {
    require_operator(ctx)?;
    ctx.session.require_unrestricted()?;
    ctx.user
        .as_ref()
        .map(|u| u.id)
        .ok_or_else(|| ApiError::forbidden("profile incomplete"))
}

/// `GET /admin/signups`: whether sign-ups are open, and the requests for an
/// account, those waiting first, newest first.
async fn show_signups(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    require_operator(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    let open = signups::open(&mut conn).await?;
    let rows = sqlx::query(
        "SELECT id, email_address, note, verified, approved_at, created_at FROM access_requests \
         ORDER BY approved_at IS NOT NULL, created_at DESC",
    )
    .fetch_all(&mut *conn)
    .await?;
    let requests = rows
        .iter()
        .map(|row| {
            let at = |key: &str| -> Result<Option<String>, sqlx::Error> {
                Ok(row
                    .try_get::<Option<chrono::NaiveDateTime>, _>(key)?
                    .map(|t| t.and_utc().to_rfc3339()))
            };
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?,
                "email": row.try_get::<String, _>("email_address")?,
                "note": row.try_get::<Option<String>, _>("note")?,
                "verified": row.try_get::<bool, _>("verified")?,
                "approved_at": at("approved_at")?,
                "created_at": at("created_at")?,
            }))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(private(json!({ "open": open, "requests": requests })))
}

/// `PUT /admin/signups` with `open`.
async fn update_signups(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let by = writer(&ctx)?;
    let open = params
        .get("open")
        .and_then(params::boolean)
        .ok_or_else(|| params::invalid(&["Open must be true or false".to_string()]))?;
    let mut conn = state.pool.acquire().await?;
    signups::set_open(&mut conn, open, by).await?;
    Ok(private(json!({ "open": open })))
}

fn request_id(id: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(id).map_err(|_| ApiError::not_found())
}

/// `PATCH /admin/access_requests/:id` with `approved`. Approving lets the
/// address make an account once it signs in; nothing is sent to it.
async fn update_request(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Response, ApiError> {
    let by = writer(&ctx)?;
    let id = request_id(&id)?;
    let approved = params
        .get("approved")
        .and_then(params::boolean)
        .ok_or_else(|| params::invalid(&["Approved must be true or false".to_string()]))?;
    let now = crate::time::now();
    let updated = sqlx::query(
        "UPDATE access_requests SET approved_at = CASE WHEN $2 THEN coalesce(approved_at, $3) END, \
         approved_by = CASE WHEN $2 THEN coalesce(approved_by, $4) END, updated_at = $3 WHERE id = $1",
    )
    .bind(id)
    .bind(approved)
    .bind(now)
    .bind(by)
    .execute(&state.pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `DELETE /admin/access_requests/:id`: dismisses a request, or takes an
/// approval back.
async fn destroy_request(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    writer(&ctx)?;
    let id = request_id(&id)?;
    let deleted = sqlx::query("DELETE FROM access_requests WHERE id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `GET /admin/launch_signups`: how many addresses the launch list holds,
/// how many it keeps at most, and whether the homepage takes more.
async fn show_launch_list(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    require_operator(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    let count = launch_signups::count(&mut conn).await?;
    let enabled = launch_signups::enabled(&mut conn).await?;
    Ok(private(
        json!({ "count": count, "max": launch_signups::MAX, "enabled": enabled }),
    ))
}

/// `PUT /admin/launch_signups` with `enabled`: shows or hides the homepage
/// form.
async fn update_launch_list(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Response, ApiError> {
    let by = writer(&ctx)?;
    let enabled = params
        .get("enabled")
        .and_then(params::boolean)
        .ok_or_else(|| params::invalid(&["Enabled must be true or false".to_string()]))?;
    let mut conn = state.pool.acquire().await?;
    launch_signups::set_enabled(&mut conn, enabled, by).await?;
    Ok(private(json!({ "enabled": enabled })))
}

/// `GET /admin/launch_signups.csv`: every address and when it was left.
async fn launch_list_csv(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
) -> Result<Response, ApiError> {
    require_operator(&ctx)?;
    let csv = launch_signups::csv(&mut *state.pool.acquire().await?).await?;
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                r#"attachment; filename="launch-list.csv""#,
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        csv,
    )
        .into_response())
}

#[derive(Deserialize)]
struct LaunchSignup {
    email: Option<String>,
}

/// `DELETE /admin/launch_signups?email=`: removes one address, or with no
/// `email` the whole list.
async fn destroy_launch_signups(
    ctx: Signed<AdminController>,
    State(state): State<AppState>,
    Query(which): Query<LaunchSignup>,
) -> Result<Response, ApiError> {
    writer(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    match which.email {
        Some(email) => {
            if !launch_signups::remove(&mut conn, &email).await? {
                return Err(ApiError::not_found());
            }
        }
        None => {
            launch_signups::clear(&mut conn).await?;
        }
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_cells_and_one_partner_are_hidden() {
        let out = suppress(&json!({ "web": 12, "desktop": 2, "android": 7 }));
        assert_eq!(out, json!({ "web": 12, "desktop": null, "android": null }));
        let out = suppress(&json!({ "web": 12, "desktop": 2, "android": 3 }));
        assert_eq!(out, json!({ "web": 12, "desktop": null, "android": null }));
        let out = suppress(&json!({ "web": 12, "android": 7 }));
        assert_eq!(out, json!({ "web": 12, "android": 7 }));
        let out = suppress(&json!({ "web": 1 }));
        assert_eq!(out, json!({ "web": null }));
    }

    /// The tables a source file's SQL names after FROM, JOIN, INTO or UPDATE,
    /// up to its tests.
    fn tables(source: &str) -> std::collections::BTreeSet<&str> {
        let code = source.split("#[cfg(test)]").next().unwrap_or(source);
        ["FROM ", "JOIN ", "INTO ", "UPDATE "]
            .iter()
            .flat_map(|keyword| {
                code.match_indices(keyword)
                    .map(|(at, k)| &code[at + k.len()..])
            })
            .filter_map(|rest| {
                rest.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .next()
            })
            // Keywords, as in `DO UPDATE SET`, are upper case; tables are not.
            .filter(|name| !name.is_empty() && !name.chars().any(|c| c.is_ascii_uppercase()))
            .collect()
    }

    // The stats page and the nightly job behind it read counts from these
    // tables only, never notes, tags, tasks, captures or extension records.
    // `access_requests` holds what requesters typed, not workspace content.
    #[test]
    fn the_stats_read_no_content_tables() {
        let allowed = [
            "access_requests",
            "accounts",
            "activity_days",
            "crash_reports",
            "extension_installs",
            "instance_daily_stats",
            "users",
        ];
        for (file, source) in [
            ("routes/admin.rs", include_str!("admin.rs")),
            ("instance_stats.rs", include_str!("../instance_stats.rs")),
        ] {
            let read = tables(source);
            assert!(
                read.contains("instance_daily_stats") || read.contains("crash_reports"),
                "{file}: no SQL found"
            );
            let other: Vec<_> = read.iter().filter(|t| !allowed.contains(t)).collect();
            assert!(other.is_empty(), "{file} reads {other:?}");
        }
    }
}
