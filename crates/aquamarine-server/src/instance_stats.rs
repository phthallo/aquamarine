//! The nightly counts behind the server stats page, one row per UTC day,
//! and the clean-up of the per-person and crash rows they come from.
use chrono::{NaiveDate, TimeDelta, Utc};
use serde_json::{Map, Value};
use sqlx::{PgConnection, PgPool, Row};

use crate::activity;
use crate::queue::Failure;

/// How long crash reports are kept.
pub(crate) const CRASH_KEEP_DAYS: i64 = 90;

/// `InstanceStatsJob`: counts yesterday and today, then prunes.
pub(crate) async fn nightly(pool: &PgPool) -> Result<(), Failure> {
    let today = Utc::now().date_naive();
    let mut conn = pool.acquire().await.map_err(retry)?;
    for day in [today - TimeDelta::days(1), today] {
        build_day(&mut conn, day).await.map_err(retry)?;
    }
    prune(&mut conn, today).await.map_err(retry)
}

fn retry(e: sqlx::Error) -> Failure {
    Failure::Retry(e.to_string())
}

async fn prune(conn: &mut PgConnection, today: NaiveDate) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM activity_days WHERE day < $1")
        .bind(today - TimeDelta::days(activity::KEEP_DAYS))
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM crash_reports WHERE received_hour < $1")
        .bind(Utc::now().naive_utc() - TimeDelta::days(CRASH_KEEP_DAYS))
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Counts `day` into `instance_daily_stats`, replacing an earlier count.
pub(crate) async fn build_day(conn: &mut PgConnection, day: NaiveDate) -> Result<(), sqlx::Error> {
    let count = |sql: &'static str| sqlx::query_scalar::<_, i64>(sql).bind(day);
    let signups = count("SELECT count(*) FROM users WHERE created_at::date = $1 AND NOT is_agent")
        .fetch_one(&mut *conn)
        .await?;
    let workspaces = count("SELECT count(*) FROM accounts WHERE created_at::date = $1")
        .fetch_one(&mut *conn)
        .await?;
    let onboarded = count(
        "SELECT count(*) FROM accounts WHERE created_at::date = $1 AND onboarded_at IS NOT NULL",
    )
    .fetch_one(&mut *conn)
    .await?;
    let active = |days: i64| {
        sqlx::query_scalar::<_, i64>(
            "SELECT count(DISTINCT user_id) FROM activity_days WHERE day > $1 - $2 AND day <= $1",
        )
        .bind(day)
        .bind(i32::try_from(days).unwrap_or(1))
    };
    let daily_active = active(1).fetch_one(&mut *conn).await?;
    let weekly_active = active(7).fetch_one(&mut *conn).await?;
    let monthly_active = active(30).fetch_one(&mut *conn).await?;
    let mut by_platform = Map::new();
    for row in sqlx::query(
        "SELECT platform, count(DISTINCT user_id) AS n FROM activity_days \
         WHERE day = $1 GROUP BY platform",
    )
    .bind(day)
    .fetch_all(&mut *conn)
    .await?
    {
        let n: i64 = row.try_get("n")?;
        by_platform.insert(row.try_get("platform")?, Value::from(n));
    }
    let (cohort_week_1, retained_week_1) = retention(conn, day, 7).await?;
    let (cohort_week_4, retained_week_4) = retention(conn, day, 28).await?;
    let sealed_workspaces: i64 = sqlx::query_scalar(
        "SELECT count(DISTINCT account_id) FROM extension_installs \
         WHERE encrypted_collections <> '{}'::jsonb",
    )
    .fetch_one(&mut *conn)
    .await?;
    let crash_reports = count("SELECT count(*) FROM crash_reports WHERE received_hour::date = $1")
        .fetch_one(&mut *conn)
        .await?;
    let consent = sqlx::query(
        "SELECT count(*) FILTER (WHERE diagnostics_consent = 'granted') AS granted, \
         count(*) FILTER (WHERE diagnostics_consent = 'declined') AS declined, \
         count(*) FILTER (WHERE diagnostics_consent IS NULL) AS unasked FROM users \
         WHERE NOT is_agent",
    )
    .fetch_one(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO instance_daily_stats (day, signups, workspaces, onboarded, daily_active, \
         weekly_active, monthly_active, active_by_platform, retained_week_1, cohort_week_1, \
         retained_week_4, cohort_week_4, sealed_workspaces, crash_reports, consent_granted, \
         consent_declined, consent_unasked, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) \
         ON CONFLICT (day) DO UPDATE SET signups = EXCLUDED.signups, \
         workspaces = EXCLUDED.workspaces, onboarded = EXCLUDED.onboarded, \
         daily_active = EXCLUDED.daily_active, weekly_active = EXCLUDED.weekly_active, \
         monthly_active = EXCLUDED.monthly_active, \
         active_by_platform = EXCLUDED.active_by_platform, \
         retained_week_1 = EXCLUDED.retained_week_1, cohort_week_1 = EXCLUDED.cohort_week_1, \
         retained_week_4 = EXCLUDED.retained_week_4, cohort_week_4 = EXCLUDED.cohort_week_4, \
         sealed_workspaces = EXCLUDED.sealed_workspaces, \
         crash_reports = EXCLUDED.crash_reports, consent_granted = EXCLUDED.consent_granted, \
         consent_declined = EXCLUDED.consent_declined, \
         consent_unasked = EXCLUDED.consent_unasked, updated_at = EXCLUDED.updated_at",
    )
    .bind(day)
    .bind(int(signups))
    .bind(int(workspaces))
    .bind(int(onboarded))
    .bind(int(daily_active))
    .bind(int(weekly_active))
    .bind(int(monthly_active))
    .bind(Value::Object(by_platform))
    .bind(int(retained_week_1))
    .bind(int(cohort_week_1))
    .bind(int(retained_week_4))
    .bind(int(cohort_week_4))
    .bind(int(sealed_workspaces))
    .bind(int(crash_reports))
    .bind(int(consent.try_get("granted")?))
    .bind(int(consent.try_get("declined")?))
    .bind(int(consent.try_get("unasked")?))
    .bind(Utc::now().naive_utc())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The people who signed up `after` days before `day`, and how many of
/// them used the app in the seven days up to `day`.
async fn retention(
    conn: &mut PgConnection,
    day: NaiveDate,
    after: i64,
) -> Result<(i64, i64), sqlx::Error> {
    let row = sqlx::query(
        "SELECT count(*) AS cohort, count(*) FILTER (WHERE EXISTS (\
           SELECT 1 FROM activity_days a WHERE a.user_id = u.id \
           AND a.day > $2 - 7 AND a.day <= $2)) AS retained \
         FROM users u WHERE u.created_at::date = $1 AND NOT u.is_agent",
    )
    .bind(day - TimeDelta::days(after))
    .bind(day)
    .fetch_one(&mut *conn)
    .await?;
    Ok((row.try_get("cohort")?, row.try_get("retained")?))
}

fn int(n: i64) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}
