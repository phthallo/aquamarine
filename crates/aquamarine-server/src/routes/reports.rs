//! `GET /reports/time`: minutes by day, project and tag from focus
//! sessions and done tasks ([`crate::reports::time`]).
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Days, NaiveDate};
use serde_json::{Value, json};

use super::tasks::Ws;
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, reports, time};

/// The longest range one report covers, in days.
pub(crate) const MAX_DAYS: u64 = 366;
const DEFAULT_DAYS: u64 = 7;

pub struct TimeReportsController;

impl Controller for TimeReportsController {
    const PATH: &'static str = "reports/time";
    const READ: Rule = Rule::All(&["read:tasks", "read:focus"]);
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/reports/time", get(show))
}

fn refused(message: &str) -> ApiError {
    ApiError::with(StatusCode::BAD_REQUEST, json!({ "error": message }))
}

fn date(params: &Params, key: &str) -> Result<Option<NaiveDate>, ApiError> {
    match params.get(key) {
        Some(value) if params::present(value) => value
            .as_str()
            .and_then(time::parse_date)
            .map(Some)
            .ok_or_else(|| refused(&format!("{key} must be YYYY-MM-DD"))),
        _ => Ok(None),
    }
}

/// The range `from` to `to`, both included: the last 7 days ending today
/// when neither is given, and at most [`MAX_DAYS`].
pub(crate) fn range(
    from: Option<NaiveDate>,
    to: Option<NaiveDate>,
    today: NaiveDate,
) -> Result<(NaiveDate, NaiveDate), ApiError> {
    let to = to.unwrap_or(today);
    let from = from.unwrap_or(to - Days::new(DEFAULT_DAYS - 1));
    if from > to {
        return Err(refused("from must not be after to"));
    }
    if (to - from).num_days() as u64 >= MAX_DAYS {
        return Err(refused("A report covers at most 366 days"));
    }
    Ok((from, to))
}

pub(crate) fn json(report: &reports::TimeReport) -> Value {
    json!({
        "from": report.from.to_string(),
        "to": report.to.to_string(),
        "minutes": report.total,
        "by_day": report.by_day.iter().map(|(d, m)| json!({ "date": d.to_string(), "minutes": m })).collect::<Vec<_>>(),
        "by_project": report.by_project.iter().map(|p| json!({
            "project_id": p.id.map(|id| id.to_string()),
            "name": p.project.name,
            "keyword": p.project.keyword,
            "archived": p.project.archived,
            "minutes": p.minutes,
            "tasks": p.tasks,
        })).collect::<Vec<_>>(),
        "by_tag": report.by_tag.iter().map(|(tag, m)| json!({ "tag": tag, "minutes": m })).collect::<Vec<_>>(),
    })
}

async fn show(
    ctx: Ctx<TimeReportsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let (from, to) = range(
        date(&params, "from")?,
        date(&params, "to")?,
        time::today(ws.zone),
    )?;
    let mut conn = state.pool.acquire().await?;
    let report = reports::time(&mut conn, &ws, from, to).await?;
    Ok(Json(json(&report)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_covers_the_last_week_by_default_and_at_most_366_days() {
        let day = |y: i32, m: u32, d: u32| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        let today = day(2026, 12, 19);
        assert_eq!(
            range(None, None, today).unwrap(),
            (day(2026, 12, 13), today)
        );
        assert_eq!(
            range(None, Some(day(2026, 12, 1)), today).unwrap(),
            (day(2026, 11, 25), day(2026, 12, 1))
        );
        assert!(range(Some(day(2025, 12, 19)), None, today).is_ok());
        assert!(range(Some(day(2025, 12, 18)), None, today).is_err());
        assert!(range(Some(day(2026, 12, 20)), None, today).is_err());
    }
}
