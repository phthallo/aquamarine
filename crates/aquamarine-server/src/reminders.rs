//! Task reminders: the `REMINDERS_DUE` job sends each task's reminder as a
//! notification once its time comes. A task's time is its scheduled time,
//! or the workspace's "Work starts" time in its zone on its due date; the reminder
//! comes `reminder_minutes` before it.
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::queue::Failure;
use crate::routes::notifications::{self, ForMember};
use crate::{preferences, time};

/// The time a task with a due date and no scheduled time is reminded at
/// when the workspace's `work_start` doesn't read.
const DAY_START: NaiveTime = NaiveTime::from_hms_opt(9, 0, 0).expect("a valid time");
/// A reminder found later than this after its time (the server was down,
/// or the reminder was set for a time already past) is not sent.
const LATE: TimeDelta = TimeDelta::hours(12);
/// At most this many reminders a run, so one run stays short.
const BATCH: i64 = 500;

/// When a task's reminder is due, in UTC.
pub(crate) fn due_at(
    scheduled_at: Option<NaiveDateTime>,
    due_on: Option<NaiveDate>,
    minutes: i64,
    zone: Tz,
    day_start: NaiveTime,
) -> Option<NaiveDateTime> {
    let at = match (scheduled_at, due_on) {
        (Some(at), _) => at,
        (None, Some(day)) => time::local(zone, day.and_time(day_start)),
        (None, None) => return None,
    };
    Some(at - TimeDelta::minutes(minutes))
}

/// The workspace's "Work starts" time.
fn work_start(stored: &serde_json::Value) -> NaiveTime {
    let text = preferences::text(&preferences::get(stored, "work_start"));
    NaiveTime::parse_from_str(&text, "%H:%M").unwrap_or(DAY_START)
}

/// What a reminder says under the task's title: when the task is.
fn when(scheduled_at: Option<NaiveDateTime>, due_on: Option<NaiveDate>, zone: Tz) -> String {
    match (scheduled_at, due_on) {
        (Some(at), _) => {
            let local = zone.from_utc_datetime(&at).naive_local();
            format!("Starts at {}", local.format("%H:%M"))
        }
        (None, Some(day)) => format!("Due {}", day.format("%a %-d %b")),
        (None, None) => String::new(),
    }
}

/// The `REMINDERS_DUE` job, once a minute. Each task is claimed in the
/// transaction that sends its notification, so two servers never send one
/// twice.
pub(crate) async fn send_due(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let mut tx = pool.begin().await?;
    // Due dates are read a day ahead: the zone decides the exact time.
    let rows = sqlx::query(
        "SELECT t.id, t.account_id, t.title, t.scheduled_at, t.due_on, t.reminder_minutes, \
           COALESCE(t.assignee_id, t.reminder_user_id) AS reminded_user, a.preferences \
         FROM tasks t JOIN accounts a ON a.id = t.account_id \
         WHERE t.reminder_minutes IS NOT NULL AND t.reminded_at IS NULL AND t.status <> 'done' \
           AND ((t.scheduled_at IS NOT NULL \
                 AND t.scheduled_at - make_interval(mins => t.reminder_minutes) <= $1) \
             OR (t.scheduled_at IS NULL AND t.due_on <= ($1::date + 1 + t.reminder_minutes / 1440))) \
         ORDER BY t.scheduled_at NULLS LAST, t.due_on LIMIT $2 \
         FOR UPDATE OF t SKIP LOCKED",
    )
    .bind(now)
    .bind(BATCH)
    .fetch_all(&mut *tx)
    .await?;
    for row in rows {
        let id: Uuid = row.try_get("id")?;
        let account: Uuid = row.try_get("account_id")?;
        let scheduled_at: Option<NaiveDateTime> = row.try_get("scheduled_at")?;
        let due_on: Option<NaiveDate> = row.try_get("due_on")?;
        let minutes = i64::from(row.try_get::<i32, _>("reminder_minutes")?);
        let stored: serde_json::Value = row.try_get("preferences")?;
        let zone = time::zone(&preferences::text(&preferences::get(&stored, "timezone")));
        let Some(at) = due_at(scheduled_at, due_on, minutes, zone, work_start(&stored)) else {
            continue;
        };
        if at > now {
            continue;
        }
        if now - at <= LATE {
            let title: String = row.try_get("title")?;
            let body = when(scheduled_at, due_on, zone);
            let path = format!("/{account}/tasks/{id}");
            // The assignee is reminded, else the member who set the
            // reminder. A member who left the workspace gets nothing; with
            // no member named, every member is reminded.
            let user: Option<Uuid> = row.try_get("reminded_user")?;
            let member = match user {
                Some(user) => sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS (SELECT 1 FROM memberships WHERE account_id = $1 AND user_id = $2)",
                )
                .bind(account)
                .bind(user)
                .fetch_one(&mut *tx)
                .await?
                .then_some(user),
                None => None,
            };
            match (user, member) {
                (Some(_), Some(user)) => {
                    notifications::notify_member(
                        &mut tx,
                        ForMember {
                            account,
                            user,
                            kind: notifications::TASK_REMINDER,
                            title: &title,
                            body: Some(&body),
                            path: &path,
                        },
                    )
                    .await?;
                }
                (Some(_), None) => {}
                (None, _) => {
                    notifications::notify_all(
                        &mut tx,
                        account,
                        notifications::TASK_REMINDER,
                        &title,
                        Some(&body),
                        &path,
                    )
                    .await?;
                }
            }
        }
        sqlx::query("UPDATE tasks SET reminded_at = $2 WHERE id = $1")
            .bind(id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn a_scheduled_task_is_reminded_before_its_scheduled_time() {
        let zone = time::zone("Australia/Sydney");
        assert_eq!(
            due_at(Some(at("2026-12-11 05:00")), None, 15, zone, DAY_START),
            Some(at("2026-12-11 04:45"))
        );
    }

    #[test]
    fn a_task_with_only_a_due_date_is_reminded_before_work_starts_in_the_workspace_zone() {
        let zone = time::zone("Australia/Sydney");
        let day = NaiveDate::from_ymd_opt(2026, 12, 11);
        let start = work_start(&serde_json::json!({ "work_start": "08:30" }));
        // 08:30 in Sydney (UTC+11 in December) is 21:30 UTC the day before.
        assert_eq!(
            due_at(None, day, 0, zone, start),
            Some(at("2026-12-10 21:30"))
        );
        assert_eq!(
            due_at(None, day, 60, zone, start),
            Some(at("2026-12-10 20:30"))
        );
        assert_eq!(work_start(&serde_json::json!({})), DAY_START);
    }

    #[test]
    fn a_task_with_no_time_has_no_reminder() {
        assert_eq!(due_at(None, None, 0, time::zone("UTC"), DAY_START), None);
    }
}
