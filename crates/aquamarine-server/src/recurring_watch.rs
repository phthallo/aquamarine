//! Tells the operators when a recurring job (`queue::recurring`) stops
//! working, and when it works again.
//!
//! A job has stopped when a server has run for two of its intervals plus its
//! time limit, and at least an hour, without it succeeding. The check counts
//! that time itself, in `queue_recurring_tasks`, so a server that was down, or
//! a clock that was set, doesn't add to it, and a restart doesn't start it
//! over.
//!
//! The check is a loop of its own in every server process, not a job. It
//! can't tell anyone while no server runs or the database can't be reached.
use std::sync::Arc;
use std::time::Duration;

use chrono::{Datelike, NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::postgres::PgArguments;
use sqlx::query::Query;
use sqlx::{PgConnection, PgPool, Postgres, Row, Transaction};
use tokio::sync::watch;
use uuid::Uuid;

use crate::changes::Changes;
use crate::queue::{Recurring, recurring};
use crate::routes::notifications;
use crate::{auth, jobs, preferences, site, time};

const EVERY: Duration = Duration::from_secs(60);
const LIMIT: Duration = Duration::from_secs(30);
/// The most one check adds to the time without success. A longer gap since
/// the last check means that no server ran, or that the clock was set.
const LONGEST_STEP_SECONDS: f64 = 120.0;

/// A transaction in which Postgres ends a wait for a lock. A wait that is
/// only dropped here would keep its connection until the lock is free.
async fn begin(pool: &PgPool) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

async fn save(pool: &PgPool, query: Query<'_, Postgres, PgArguments>) -> Result<(), sqlx::Error> {
    let mut tx = begin(pool).await?;
    query.execute(&mut *tx).await?;
    tx.commit().await
}

/// Records that a job of `kind` succeeded, if it is a recurring one.
pub(crate) async fn succeeded(pool: &PgPool, kind: &str) {
    let query = sqlx::query(
        "UPDATE queue_recurring_tasks SET last_succeeded_at = now() AT TIME ZONE 'UTC', \
         seconds_without_success = 0 WHERE job = $1",
    )
    .bind(kind);
    if let Err(error) = save(pool, query).await {
        tracing::error!(kind, %error, "could not record that a recurring job succeeded");
    }
}

/// Records that a job of `kind` failed for good, if it is a recurring one.
/// `at` is its row's `failed_at`, which [`check`] compares.
pub(crate) async fn failed(pool: &PgPool, kind: &str, at: NaiveDateTime, failure: &str) {
    let query = sqlx::query(
        "UPDATE queue_recurring_tasks SET last_failed_at = $2, last_failure = $3 WHERE job = $1",
    )
    .bind(kind)
    .bind(at)
    .bind(failure);
    if let Err(error) = save(pool, query).await {
        tracing::error!(kind, %error, "could not record that a recurring job failed");
    }
}

pub(crate) async fn watch(pool: PgPool, tasks: Vec<Recurring>, stopped: watch::Receiver<bool>) {
    if tasks.is_empty() {
        return;
    }
    let tasks = Arc::new(tasks);
    repeat(EVERY, stopped, || {
        let (pool, tasks) = (pool.clone(), tasks.clone());
        async move { check(&pool, &tasks).await }
    })
    .await;
}

async fn repeat<F>(every: Duration, mut stopped: watch::Receiver<bool>, check: impl Fn() -> F)
where
    F: Future<Output = Result<(), sqlx::Error>> + Send + 'static,
{
    loop {
        // A task of its own, so that a panic ends one check, not the loop.
        let running = tokio::spawn(check());
        let abort = running.abort_handle();
        let problem = match tokio::time::timeout(LIMIT, running).await {
            Ok(Ok(Ok(()))) => None,
            Ok(Ok(Err(error))) => Some(error.to_string()),
            Ok(Err(_)) => Some("the check panicked".into()),
            Err(_) => {
                abort.abort();
                Some(format!("it ran longer than {} seconds", LIMIT.as_secs()))
            }
        };
        if let Some(error) = problem {
            tracing::error!(%error, "could not check whether the recurring jobs work");
        }
        tokio::select! {
            _ = tokio::time::sleep(every) => {}
            _ = stopped.changed() => return,
        }
    }
}

/// What the operators are told about a job.
enum News {
    /// It last worked at this time, or `new` and never since then.
    Stopped {
        since: NaiveDateTime,
        new: bool,
    },
    WorksAgain,
}

/// How long `task` may go without success before it counts as stopped. AI
/// runs can hold every worker thread, one after another, so never under an
/// hour.
fn allowance(task: &Recurring) -> TimeDelta {
    let limit = i64::try_from(jobs::timeout(task.kind).as_secs()).unwrap_or(i64::MAX);
    (task.every.interval() * 2 + TimeDelta::seconds(limit)).max(TimeDelta::hours(1))
}

/// One check of all `tasks`. The notices and the record that they were sent
/// are one transaction, and server processes check one at a time, so each
/// notice is sent once.
async fn check(pool: &PgPool, tasks: &[Recurring]) -> Result<(), sqlx::Error> {
    let kinds: Vec<&str> = tasks.iter().map(|t| t.kind).collect();
    let mut tx = begin(pool).await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('recurring-watch', 0))")
        .execute(&mut *tx)
        .await?;
    // `now()` is from before the wait for the lock.
    let now: NaiveDateTime = sqlx::query_scalar("SELECT clock_timestamp() AT TIME ZONE 'UTC'")
        .fetch_one(&mut *tx)
        .await?;
    // One that is switched off counts as new when it is switched on again.
    sqlx::query("DELETE FROM queue_recurring_tasks WHERE job <> ALL($1)")
        .bind(&kinds)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO queue_recurring_tasks (job, first_seen_at, checked_at) \
         SELECT job, $2, $2 FROM unnest($1::text[]) AS job ON CONFLICT DO NOTHING",
    )
    .bind(&kinds)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    // The queue calls `failed` for every failure but that of a job whose
    // process died, so a later failed row is one of those.
    sqlx::query(
        "UPDATE queue_recurring_tasks r SET last_failed_at = q.at, last_failure = 'interrupted' \
         FROM (SELECT kind, max(failed_at) AS at FROM queue_jobs \
               WHERE failed_at IS NOT NULL AND kind = ANY($1) GROUP BY kind) q \
         WHERE q.kind = r.job AND q.at > COALESCE(r.last_failed_at, r.first_seen_at)",
    )
    .bind(&kinds)
    .execute(&mut *tx)
    .await?;
    let rows = sqlx::query(
        "UPDATE queue_recurring_tasks SET checked_at = $1, \
         seconds_without_success = seconds_without_success \
         + LEAST(GREATEST(EXTRACT(EPOCH FROM $1 - checked_at)::float8, 0), $2) \
         RETURNING job, seconds_without_success, stopped_at IS NOT NULL AS told, \
         COALESCE(last_succeeded_at, first_seen_at) AS since, last_succeeded_at IS NULL AS new",
    )
    .bind(now)
    .bind(LONGEST_STEP_SECONDS)
    .fetch_all(&mut *tx)
    .await?;
    let (mut stops, mut returns) = (Vec::new(), Vec::new());
    for task in tasks {
        let Some(row) = rows.iter().find(|r| r.get::<&str, _>("job") == task.kind) else {
            continue;
        };
        let waited: f64 = row.try_get("seconds_without_success")?;
        let stopped = waited > allowance(task).as_seconds_f64();
        if stopped == row.try_get::<bool, _>("told")? {
            continue;
        }
        sqlx::query("UPDATE queue_recurring_tasks SET stopped_at = $2 WHERE job = $1")
            .bind(task.kind)
            .bind(stopped.then_some(now))
            .execute(&mut *tx)
            .await?;
        if stopped {
            let news = News::Stopped {
                since: row.try_get("since")?,
                new: row.try_get("new")?,
            };
            stops.push((task, news));
        } else {
            returns.push((task, News::WorksAgain));
        }
    }
    let told_stops = tell_operators(&mut tx, &stops, now).await?;
    let told_returns = tell_operators(&mut tx, &returns, now).await?;
    tx.commit().await?;
    for (task, _) in stops {
        tracing::error!(
            job = task.kind,
            operators_told = told_stops,
            "a recurring job has stopped"
        );
    }
    for (task, _) in returns {
        tracing::info!(
            job = task.kind,
            operators_told = told_returns,
            "a recurring job works again"
        );
    }
    Ok(())
}

/// Notifies each operator of the jobs in `news`, which all stopped or all
/// work again, in the workspace they joined first. Answers how many were told.
async fn tell_operators(
    conn: &mut PgConnection,
    news: &[(&Recurring, News)],
    now: NaiveDateTime,
) -> Result<usize, sqlx::Error> {
    if news.is_empty() {
        return Ok(0);
    }
    let people: Vec<(String, Uuid, Uuid)> = sqlx::query_as(
        "SELECT DISTINCT ON (u.id) i.email_address, u.id, m.account_id FROM identities i \
         JOIN users u ON u.identity_id = i.id JOIN memberships m ON m.user_id = u.id \
         ORDER BY u.id, m.created_at, m.id",
    )
    .fetch_all(&mut *conn)
    .await?;
    let mut told = 0;
    for (email, user, account) in people {
        if !auth::operator(&email) {
            continue;
        }
        let workspace = preferences::of_account(conn, account).await?;
        // Not `notify_member`: quiet hours and digests would hold it until
        // the reminders job releases it, which may be the one that stopped.
        let id = notifications::insert_row(
            conn,
            account,
            Some(user),
            notifications::RECURRING_JOB,
            &title(news, now, &workspace),
            None,
            &format!("/{account}/server-stats"),
        )
        .await?;
        let mut changes = Changes::new(account);
        changes.created("Notification", id);
        let _ = changes.save(conn).await?;
        told += 1;
    }
    Ok(told)
}

/// "The daily clean-up hasn't worked since 24 December", with the time for a
/// job that runs more often than daily, or "The daily clean-up works again".
/// Several jobs are only counted.
fn title(news: &[(&Recurring, News)], now: NaiveDateTime, workspace: &Value) -> String {
    let (task, news) = match news {
        [(task, news)] => (task, news),
        [(_, News::Stopped { .. }), ..] => {
            return format!("{} recurring jobs have stopped", news.len());
        }
        _ => return format!("{} recurring jobs work again", news.len()),
    };
    let (first, rest) = task.name.split_at(1);
    let name = format!("The {}{rest}", first.to_lowercase());
    let News::Stopped { since, new } = *news else {
        return format!("{name} works again");
    };
    let zone = time::zone_of(workspace);
    let since = time::wall(since, zone);
    let mut format = String::from("%-d %B");
    if since.year() != time::wall(now, zone).year() {
        format.push_str(" %Y");
    }
    if task.every.interval() < TimeDelta::days(1) {
        let twelve = preferences::get(workspace, "time_format") == json!("12h");
        format.push_str(if twelve { " at %-I:%M %P" } else { " at %H:%M" });
    }
    let least = if new { "at least " } else { "" };
    format!(
        "{name} hasn't worked since {least}{}",
        since.format(&format)
    )
}

/// This server's recurring jobs for `GET /admin/stats`, in the schedule's
/// order.
pub(crate) async fn list(conn: &mut PgConnection) -> Result<Vec<Value>, sqlx::Error> {
    let rows = sqlx::query("SELECT * FROM queue_recurring_tasks")
        .fetch_all(conn)
        .await?;
    recurring(&site::environment())
        .iter()
        .map(|task| {
            let row = rows.iter().find(|r| r.get::<&str, _>("job") == task.kind);
            let at = |key: &str| -> Result<Option<NaiveDateTime>, sqlx::Error> {
                let at = row.map(|r| r.try_get::<Option<NaiveDateTime>, _>(key));
                Ok(at.transpose()?.flatten())
            };
            let succeeded = at("last_succeeded_at")?;
            // An older failure says nothing about the last try.
            let failed = at("last_failed_at")? > succeeded;
            let failure = row
                .filter(|_| failed)
                .map(|r| r.try_get::<Option<String>, _>("last_failure"));
            Ok(json!({
                "name": task.name,
                "last_succeeded_at": succeeded.map(|t| t.and_utc().to_rfc3339()),
                "last_failure": failure.transpose()?.flatten(),
                "stopped": at("stopped_at")?.is_some(),
            }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    fn task(kind: &str) -> Recurring {
        let mut all = recurring("production").into_iter();
        all.find(|t| t.kind == kind).unwrap()
    }

    #[test]
    fn a_job_may_miss_two_intervals_and_its_time_limit_or_an_hour() {
        let minutes = |kind| allowance(&task(kind)).num_minutes();
        assert_eq!(minutes(jobs::SESSION_CLEANUP), 2 * 24 * 60 + 15);
        assert_eq!(minutes(jobs::WEEKLY_REPORT), 2 * 60 + 15);
        for task in recurring("production") {
            assert!(minutes(task.kind) >= 60, "{}", task.kind);
        }
    }

    #[tokio::test]
    async fn checks_go_on_after_one_that_panics() {
        let (_stop, stopped) = watch::channel(false);
        let (checked, mut checks) = tokio::sync::mpsc::unbounded_channel();
        let running = tokio::spawn(repeat(Duration::from_millis(1), stopped, move || {
            checked.send(()).unwrap();
            async { panic!("a check that panics") }
        }));
        for _ in 0..3 {
            let next = tokio::time::timeout(Duration::from_secs(5), checks.recv()).await;
            assert_eq!(next, Ok(Some(())));
        }
        running.abort();
    }

    #[test]
    fn a_notice_names_the_job_and_the_day_in_the_operators_zone() {
        let berlin = json!({ "timezone": "Europe/Berlin" });
        let now = at("2026-12-27 01:00");
        let said = |kind, since, new, workspace: &Value| {
            let since = at(since);
            title(
                &[(&task(kind), News::Stopped { since, new })],
                now,
                workspace,
            )
        };
        assert_eq!(
            said(jobs::SESSION_CLEANUP, "2026-12-23 23:30", false, &berlin),
            "The daily clean-up hasn't worked since 24 December"
        );
        assert_eq!(
            said(jobs::SESSION_CLEANUP, "2025-12-24 03:00", true, &berlin),
            "The daily clean-up hasn't worked since at least 24 December 2025"
        );
        assert_eq!(
            said(jobs::REMINDERS_DUE, "2026-12-26 13:05", false, &berlin),
            "The sending of reminders hasn't worked since 26 December at 14:05"
        );
        let twelve = json!({ "timezone": "UTC", "time_format": "12h" });
        assert_eq!(
            said(jobs::REMINDERS_DUE, "2026-12-26 13:05", false, &twelve),
            "The sending of reminders hasn't worked since 26 December at 1:05 pm"
        );
        assert_eq!(
            title(
                &[(&task(jobs::SESSION_CLEANUP), News::WorksAgain)],
                now,
                &berlin
            ),
            "The daily clean-up works again"
        );
        let all = recurring("production");
        let since = at("2026-12-26 13:05");
        let stopped: Vec<_> = all[..5]
            .iter()
            .map(|t| (t, News::Stopped { since, new: false }))
            .collect();
        assert_eq!(
            title(&stopped, now, &berlin),
            "5 recurring jobs have stopped"
        );
        let again: Vec<_> = all[..2].iter().map(|t| (t, News::WorksAgain)).collect();
        assert_eq!(title(&again, now, &berlin), "2 recurring jobs work again");
    }
}
