//! Rails' `Day` and `WeeklyReport` figures that `GET /report` and the
//! report emails share, and the hourly `DailyReportJob` and
//! `WeeklyReportJob` that send those emails.
use std::collections::HashMap;

use chrono::{Datelike, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Timelike};
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::auth::Account;
use crate::queue::{self, Failure, Job};
use crate::routes::tasks::{self, Stored, Ws};
use crate::{integrations, jobs, preferences, time};

/// `FocusSession::FLOW_MINIMUM`, in seconds.
pub(crate) const FLOW_SECONDS: f64 = 1500.0;

pub(crate) fn elapsed(from: NaiveDateTime, to: NaiveDateTime) -> f64 {
    (to - from).num_microseconds().unwrap_or(0) as f64 / 1_000_000.0
}

fn minutes(seconds: f64) -> i64 {
    (seconds / 60.0).round() as i64
}

/// `WeeklyReport` for the week holding `anchor`.
pub(crate) struct Week {
    pub start: NaiveDate,
    /// Each finished session's local start date and length in seconds.
    pub sessions: Vec<(NaiveDate, f64)>,
    pub completed: Vec<Stored>,
    /// The finished routine runs: id, routine_id, started_at, finished_at.
    pub runs: Vec<PgRow>,
    /// Date, focus minutes, flow sessions, tasks done.
    pub by_day: Vec<(NaiveDate, i64, usize, usize)>,
    pub peak_day: Option<NaiveDate>,
    /// Project name, task minutes, task count; most minutes first.
    pub by_project: Vec<(String, i64, usize)>,
    pub flow_efficiency: i64,
}

impl Week {
    pub fn flow(session: &(NaiveDate, f64)) -> bool {
        session.1 >= FLOW_SECONDS
    }

    pub fn flow_sessions(&self) -> usize {
        self.sessions.iter().filter(|s| Self::flow(s)).count()
    }

    pub fn focus_minutes(&self) -> i64 {
        minutes(self.sessions.iter().map(|s| s.1).sum())
    }

    pub fn empty(&self) -> bool {
        self.sessions.is_empty() && self.completed.is_empty() && self.runs.is_empty()
    }
}

pub(crate) async fn week(
    conn: &mut PgConnection,
    ws: &Ws,
    prefs: &Value,
    anchor: NaiveDate,
) -> Result<Week, sqlx::Error> {
    let back = if preferences::get(prefs, "week_start").as_str() == Some("sunday") {
        anchor.weekday().num_days_from_sunday()
    } else {
        anchor.weekday().num_days_from_monday()
    };
    let start = anchor - Days::new(back.into());
    let dates: Vec<NaiveDate> = (0..7).map(|i| start + Days::new(i)).collect();
    let from = time::local(ws.zone, start.and_time(NaiveTime::MIN));
    let to = time::local(ws.zone, (start + Days::new(7)).and_time(NaiveTime::MIN));

    let sessions: Vec<(NaiveDate, f64)> = sqlx::query(
        "SELECT started_at, ended_at FROM focus_sessions WHERE account_id = $1 \
         AND ended_at IS NOT NULL AND started_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: NaiveDateTime = row.try_get("ended_at")?;
        Ok((time::date_in(started, ws.zone), elapsed(started, ended)))
    })
    .collect::<Result<_, sqlx::Error>>()?;

    let completed = tasks::rows(
        &sqlx::query(&format!(
            "SELECT {} FROM tasks WHERE account_id = $1 AND status = 'done' \
             AND completed_at BETWEEN $2 AND $3",
            tasks::COLUMNS
        ))
        .bind(ws.account_id)
        .bind(from)
        .bind(to)
        .fetch_all(&mut *conn)
        .await?,
    )?;
    let project_ids: Vec<Uuid> = completed.iter().filter_map(|t| t.f.project_id).collect();
    let project_names = project_names(conn, &project_ids).await?;

    let runs = sqlx::query(
        "SELECT id, routine_id, started_at, finished_at FROM routine_runs WHERE account_id = $1 \
         AND status = 'finished' AND finished_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;

    let by_day: Vec<(NaiveDate, i64, usize, usize)> = dates
        .iter()
        .map(|date| {
            let day: Vec<_> = sessions.iter().filter(|s| s.0 == *date).collect();
            let done = completed
                .iter()
                .filter(|t| {
                    t.f.completed_at
                        .is_some_and(|at| time::date_in(at, ws.zone) == *date)
                })
                .count();
            (
                *date,
                minutes(day.iter().map(|s| s.1).sum()),
                day.iter().filter(|s| Week::flow(s)).count(),
                done,
            )
        })
        .collect();
    let mut peak: Option<&(NaiveDate, i64, usize, usize)> = None;
    for day in &by_day {
        if peak.is_none_or(|p| day.1 > p.1) {
            peak = Some(day);
        }
    }
    let peak_day = peak.filter(|p| p.1 > 0).map(|p| p.0);

    let mut by_project: Vec<(String, i64, usize)> = Vec::new();
    for task in &completed {
        let name = task
            .f
            .project_id
            .and_then(|id| project_names.get(&id).cloned())
            .unwrap_or_else(|| "No project".to_string());
        let minutes = task.effective_duration(ws);
        match by_project.iter_mut().find(|p| p.0 == name) {
            Some(group) => {
                group.1 += minutes;
                group.2 += 1;
            }
            None => by_project.push((name, minutes, 1)),
        }
    }
    by_project.sort_by_key(|p| -p.1);

    let flow_seconds: f64 = sessions.iter().filter(|s| Week::flow(s)).map(|s| s.1).sum();
    let work_days = preferences::get(prefs, "work_days");
    let work_days: Vec<&str> = work_days
        .as_array()
        .map(|days| days.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let hours = preferences::integer(&preferences::get(prefs, "work_end"))
        - preferences::integer(&preferences::get(prefs, "work_start"));
    let working = dates
        .iter()
        .filter(|d| work_days.contains(&d.format("%A").to_string().to_lowercase().as_str()))
        .count() as i64;
    let work_minutes = working * hours * 60;
    let flow_efficiency = if work_minutes == 0 {
        0
    } else {
        ((flow_seconds / 60.0) / work_minutes as f64 * 100.0).round() as i64
    };

    Ok(Week {
        start,
        sessions,
        completed,
        runs,
        by_day,
        peak_day,
        by_project,
        flow_efficiency,
    })
}

async fn project_names(
    conn: &mut PgConnection,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, String>, sqlx::Error> {
    sqlx::query("SELECT id, name FROM projects WHERE id = ANY($1)")
        .bind(ids)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(|row| Ok((row.try_get("id")?, row.try_get("name")?)))
        .collect()
}

/// What `ReportMailer#daily` reads from `Day`.
pub(crate) struct Day {
    /// Each root task done that day: title and project name.
    pub done: Vec<(String, Option<String>)>,
    pub focus_minutes: i64,
    /// Overdue then due open task titles.
    pub still_open: Vec<String>,
}

pub(crate) async fn day(
    conn: &mut PgConnection,
    ws: &Ws,
    date: NaiveDate,
) -> Result<Day, sqlx::Error> {
    let (from, to) = tasks::day_range(date, ws.zone);
    let done = sqlx::query(
        "SELECT tasks.title, projects.name FROM tasks \
         LEFT JOIN projects ON projects.id = tasks.project_id \
         WHERE tasks.account_id = $1 AND tasks.parent_id IS NULL AND tasks.status = 'done' \
         AND tasks.completed_at BETWEEN $2 AND $3 ORDER BY tasks.completed_at",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| Ok((row.try_get("title")?, row.try_get("name")?)))
    .collect::<Result<_, sqlx::Error>>()?;
    let now = time::now();
    let focus_seconds: f64 = sqlx::query(
        "SELECT started_at, ended_at FROM focus_sessions WHERE account_id = $1 \
         AND ended_at IS NOT NULL AND started_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: Option<NaiveDateTime> = row.try_get("ended_at")?;
        Ok(elapsed(started, ended.unwrap_or(now)) / 60.0)
    })
    .sum::<Result<f64, sqlx::Error>>()?;
    let mut still_open: Vec<String> = sqlx::query_scalar(
        "SELECT title FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND status <> 'done' AND due_on < $2 ORDER BY due_on",
    )
    .bind(ws.account_id)
    .bind(date)
    .fetch_all(&mut *conn)
    .await?;
    still_open.extend(
        sqlx::query_scalar::<_, String>(
            "SELECT title FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
             AND status <> 'done' AND scheduled_at IS NULL AND due_on = $2 \
             ORDER BY position, created_at",
        )
        .bind(ws.account_id)
        .bind(date)
        .fetch_all(&mut *conn)
        .await?,
    );
    Ok(Day {
        done,
        focus_minutes: focus_seconds.round() as i64,
        still_open,
    })
}

/// The onboarded workspaces, each with its zone.
pub(crate) async fn onboarded(pool: &PgPool) -> Result<Vec<(Account, Ws)>, sqlx::Error> {
    sqlx::query(
        "SELECT id, name, preferences, onboarded_at FROM accounts \
         WHERE onboarded_at IS NOT NULL ORDER BY id",
    )
    .fetch_all(pool)
    .await?
    .iter()
    .map(|row| {
        let account = Account {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            preferences: row.try_get("preferences")?,
            onboarded_at: row.try_get("onboarded_at")?,
        };
        let zone = time::zone(&preferences::text(&preferences::get(
            &account.preferences,
            "timezone",
        )));
        let ws = Ws::new(&account, zone);
        Ok((account, ws))
    })
    .collect()
}

pub(crate) async fn member_ids(pool: &PgPool, account_id: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT user_id FROM memberships WHERE account_id = $1 ORDER BY created_at, id",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await
}

fn local_now(ws: &Ws) -> NaiveDateTime {
    ws.zone.from_utc_datetime(&time::now()).naive_local()
}

/// `DailyReportJob`: once the workday has ended in a workspace's zone, its
/// members get the day's report when it is switched on, and Slack gets the
/// next day's plan.
pub(crate) async fn daily(pool: &PgPool) -> Result<(), Failure> {
    for (account, ws) in onboarded(pool).await? {
        let now = local_now(&ws);
        let work_end = preferences::integer(&preferences::get(&account.preferences, "work_end"));
        if i64::from(now.hour()) != work_end {
            continue;
        }
        let date = now.date();
        if preferences::boolean(&preferences::get(
            &account.preferences,
            "daily_report_email",
        )) {
            for user in member_ids(pool, account.id).await? {
                let args =
                    json!({ "user_id": user, "account_id": account.id, "date": date.to_string() });
                queue::enqueue_now(pool, Job::new(jobs::DAILY_REPORT_MAIL, args)).await?;
            }
        }
        if let Some(tomorrow) = date.succ_opt() {
            // Rails rescues nothing here, so one workspace's Slack error
            // stops the run; logging it lets the others go on.
            if let Err(error) = integrations::post_daily_plan(pool, account.id, tomorrow).await {
                tracing::warn!(account = %account.id, ?error, "daily plan not posted");
            }
        }
    }
    Ok(())
}

/// `WeeklyReportJob`: Sunday at 18:00 in the workspace's zone.
pub(crate) async fn weekly(pool: &PgPool) -> Result<(), Failure> {
    for (account, ws) in onboarded(pool).await? {
        if !preferences::boolean(&preferences::get(
            &account.preferences,
            "weekly_report_email",
        )) {
            continue;
        }
        let now = local_now(&ws);
        if !(now.weekday() == chrono::Weekday::Sun && now.hour() == 18) {
            continue;
        }
        let date = ending_week_day(&account.preferences, now.date());
        for user in member_ids(pool, account.id).await? {
            let args =
                json!({ "user_id": user, "account_id": account.id, "date": date.to_string() });
            queue::enqueue_now(pool, Job::new(jobs::WEEKLY_REPORT_MAIL, args)).await?;
        }
    }
    Ok(())
}

/// A day in the week that is ending on `sunday`: a week that starts on
/// Sunday began that day, so its report covers the week before.
fn ending_week_day(prefs: &Value, sunday: NaiveDate) -> NaiveDate {
    if preferences::get(prefs, "week_start").as_str() == Some("sunday") {
        sunday - Days::new(1)
    } else {
        sunday
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_weekly_report_covers_the_week_ending_on_its_sunday() {
        let sunday = NaiveDate::from_ymd_opt(2026, 11, 29).unwrap();
        let saturday = NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        for (week_start, expected) in [("sunday", saturday), ("monday", sunday)] {
            let prefs = json!({ "week_start": week_start });
            assert_eq!(ending_week_day(&prefs, sunday), expected, "{week_start}");
        }
    }
}
