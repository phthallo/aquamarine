//! Task and event reminders: the `REMINDERS_DUE` job sends each task's
//! reminder as a notification once its time comes. A task's time is its
//! scheduled time, or the workspace's "Work starts" time in its zone on its
//! due date; the reminder comes `reminder_minutes` before it. Each member
//! is also reminded of every event that starts at a time, the member's
//! `event_reminder` minutes before it. The same job releases notifications
//! held for quiet hours and digests.
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::queue::Failure;
use crate::routes::calendar;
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
/// The time a task's reminder is for and how long before it, as text. Each
/// one sent is kept in `reminded_for`, so a task moved away and back is not
/// reminded of the same time twice.
const REMINDS_FOR: &str =
    "(COALESCE(t.scheduled_at::text, t.due_on::text) || ' ' || t.reminder_minutes)";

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
pub(crate) fn work_start(stored: &serde_json::Value) -> NaiveTime {
    let text = preferences::text(&preferences::get(stored, "work_start"));
    NaiveTime::parse_from_str(&text, "%H:%M").unwrap_or(DAY_START)
}

/// "Starts at 14:30", or "Starts at 2:30 pm", by the workspace's zone and
/// `time_format`.
fn starts_at(at: NaiveDateTime, zone: Tz, workspace: &Value) -> String {
    let clock = if preferences::get(workspace, "time_format") == json!("12h") {
        "%-I:%M %P"
    } else {
        "%H:%M"
    };
    let local = zone.from_utc_datetime(&at).naive_local();
    format!("Starts at {}", local.format(clock))
}

/// What a reminder sent at `now` says under the task's title: when the task
/// is. A time on another day names the day.
fn when(
    scheduled_at: Option<NaiveDateTime>,
    due_on: Option<NaiveDate>,
    now: NaiveDateTime,
    zone: Tz,
    workspace: &Value,
) -> String {
    let named = |day: NaiveDate| day.format("%a %-d %b");
    let local = |at: NaiveDateTime| zone.from_utc_datetime(&at).date_naive();
    match (scheduled_at, due_on) {
        (Some(at), _) if local(at) == local(now) => starts_at(at, zone, workspace),
        (Some(at), _) => format!("{} on {}", starts_at(at, zone, workspace), named(local(at))),
        (None, Some(day)) => format!("Due {}", named(day)),
        (None, None) => String::new(),
    }
}

/// Clients word a reminder by the start in its `data`, as past once that
/// has passed.
async fn set_data(conn: &mut PgConnection, id: Uuid, data: Value) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE notifications SET data = $2 WHERE id = $1")
        .bind(id)
        .bind(data)
        .execute(conn)
        .await?;
    Ok(())
}

/// The `REMINDERS_DUE` job, once a minute.
pub(crate) async fn send_due(pool: &PgPool) -> Result<(), Failure> {
    // Released first, so a failure in either kind of reminder never keeps
    // held notifications waiting.
    notifications::release_due(pool).await?;
    send_tasks(pool).await?;
    withdraw_moved(pool).await?;
    send_events(pool).await?;
    Ok(())
}

/// Each task is claimed in the transaction that sends its notification, so
/// two servers never send one twice.
async fn send_tasks(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let mut tx = pool.begin().await?;
    // Due dates are read a day ahead: the zone decides the exact time.
    let rows = sqlx::query(&format!(
        "SELECT t.id, t.account_id, t.title, t.scheduled_at, t.due_on, t.reminder_minutes, \
           COALESCE(t.assignee_id, t.reminder_user_id) AS reminded_user, a.preferences \
         FROM tasks t JOIN accounts a ON a.id = t.account_id \
         WHERE t.reminder_minutes IS NOT NULL AND t.reminded_at IS NULL \
           AND {REMINDS_FOR} <> ALL (t.reminded_for) \
           AND t.status NOT IN ('done', 'wont_do') \
           AND ((t.scheduled_at IS NOT NULL \
                 AND t.scheduled_at - make_interval(mins => t.reminder_minutes) <= $1) \
             OR (t.scheduled_at IS NULL AND t.due_on <= ($1::date + 1 + t.reminder_minutes / 1440))) \
         ORDER BY t.scheduled_at NULLS LAST, t.due_on LIMIT $2 \
         FOR UPDATE OF t SKIP LOCKED"
    ))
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
        let mut sent = false;
        if now - at <= LATE {
            let title: String = row.try_get("title")?;
            let body = when(scheduled_at, due_on, now, zone, &stored);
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
            sent = user.is_none() || member.is_some();
            let notification = match (user, member) {
                (Some(_), Some(user)) => {
                    let id = notifications::notify_member(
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
                    Some(id)
                }
                (Some(_), None) => None,
                (None, _) => {
                    let id = notifications::notify_all(
                        &mut tx,
                        account,
                        notifications::TASK_REMINDER,
                        &title,
                        Some(&body),
                        &path,
                    )
                    .await?;
                    Some(id)
                }
            };
            if let (Some(id), Some(at)) = (notification, scheduled_at) {
                let data = json!({ "starts_at": time::json(at, zone) });
                set_data(&mut tx, id, data).await?;
            }
        }
        sqlx::query(&format!(
            "UPDATE tasks t SET reminded_at = $2, reminded_for = CASE WHEN $3 \
               THEN reminded_for || {REMINDS_FOR} ELSE reminded_for END \
             WHERE id = $1"
        ))
        .bind(id)
        .bind(now)
        .bind(sent)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// The longest `event_reminder` lead, in minutes.
const EVENT_LEAD_MAX: i64 = 60;
/// An event reminder found this long after the event started is not sent.
const EVENT_LATE: TimeDelta = TimeDelta::minutes(5);
/// What an event's reminder is titled when the server cannot read its
/// title: a sealed event's is end-to-end encrypted.
const UNTITLED_EVENT: &str = "Event";

/// A member's `event_reminder`: minutes before an event starts, or `None`
/// when off.
fn event_lead(stored: &Value) -> Option<i64> {
    preferences::text(&preferences::get(stored, "event_reminder"))
        .parse()
        .ok()
}

/// Whether an occurrence starting at `starts` is due its reminder `lead`
/// minutes before, at `now`: from that time until shortly after it starts.
fn event_due(starts: NaiveDateTime, lead: i64, now: NaiveDateTime) -> bool {
    starts - TimeDelta::minutes(lead) <= now && now <= starts + EVENT_LATE
}

/// What an event's reminder is titled. Nothing of a sealed event's text
/// reaches it.
fn event_title(event: &calendar::Starting) -> &str {
    match event.title.as_deref() {
        Some(title) if !event.sealed && !title.trim().is_empty() => title,
        _ => UNTITLED_EVENT,
    }
}

/// The occurrences that a member may be reminded of at `now`.
fn soon(now: NaiveDateTime) -> (NaiveDateTime, NaiveDateTime) {
    (now - EVENT_LATE, now + TimeDelta::minutes(EVENT_LEAD_MAX))
}

/// Deletes the reminders of occurrences that no longer start when they say,
/// because the event was moved, deleted or made all-day. One for a start more
/// than [`EVENT_LATE`] ago stays. The claim goes too, so an event moved back
/// is reminded of again.
async fn withdraw_moved(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let (from, to) = soon(now);
    // No reminder of a start after `from` was made before this.
    let since = from - TimeDelta::minutes(EVENT_LEAD_MAX);
    let accounts: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT account_id FROM notifications \
         WHERE kind = 'event_reminder' AND created_at >= $1",
    )
    .bind(since)
    .fetch_all(pool)
    .await?;
    for account in accounts {
        let mut tx = pool.begin().await?;
        let zone = time::zone_of(&preferences::of_account(&mut tx, account).await?);
        let events = calendar::starting(&mut tx, account, (from, to), zone).await?;
        let sent: Vec<(Uuid, Option<Uuid>, Value)> = sqlx::query_as(
            "SELECT id, user_id, data FROM notifications \
             WHERE account_id = $1 AND kind = 'event_reminder' AND created_at >= $2 \
             AND data ? 'event_id'",
        )
        .bind(account)
        .bind(since)
        .fetch_all(&mut *tx)
        .await?;
        let mut moved = Vec::new();
        for (id, user, data) in sent {
            let text = |key: &str| data[key].as_str().unwrap_or_default();
            let (Ok(event), Ok(starts)) = (
                Uuid::parse_str(text("event_id")),
                DateTime::parse_from_rfc3339(text("starts_at")),
            ) else {
                continue;
            };
            // `data` keeps the start to the millisecond.
            let starts = starts.naive_utc();
            let next = starts + TimeDelta::milliseconds(1);
            let stands = events
                .iter()
                .any(|e| e.id == event && !e.all_day && (starts..next).contains(&e.starts_at));
            if starts < from || stands {
                continue;
            }
            sqlx::query(
                "DELETE FROM event_reminders WHERE event_id = $1 AND user_id = $2 \
                 AND starts_at >= $3 AND starts_at < $4",
            )
            .bind(event)
            .bind(user)
            .bind(starts)
            .bind(next)
            .execute(&mut *tx)
            .await?;
            moved.push(id);
        }
        let deleted: Vec<(Uuid, Uuid)> =
            sqlx::query_as("DELETE FROM notifications WHERE id = ANY($1) RETURNING account_id, id")
                .bind(&moved)
                .fetch_all(&mut *tx)
                .await?;
        notifications::log_deleted(&mut tx, deleted).await?;
        tx.commit().await?;
    }
    Ok(())
}

/// Reminds each member of the events starting soon. All-day events get
/// none, nor does an event made for a task that has a reminder of its own.
/// A repeating event's occurrences are each reminded once: the
/// `event_reminders` row is claimed in the transaction that sends it.
async fn send_events(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let (from, to) = soon(now);
    sqlx::query("DELETE FROM event_reminders WHERE starts_at < $1")
        .bind(now - TimeDelta::days(1))
        .execute(pool)
        .await?;
    let accounts: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT account_id FROM calendar_events WHERE all_day = false \
           AND (recurrence IS NOT NULL OR (starts_at >= $1 AND starts_at <= $2))",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await?;
    for account in accounts {
        let mut tx = pool.begin().await?;
        let workspace = preferences::of_account(&mut tx, account).await?;
        let zone = time::zone_of(&workspace);
        let members: Vec<(Uuid, i64)> =
            sqlx::query("SELECT user_id, preferences FROM memberships WHERE account_id = $1")
                .bind(account)
                .fetch_all(&mut *tx)
                .await?
                .iter()
                .map(|row| {
                    let stored = preferences::merge(&workspace, &row.try_get("preferences")?);
                    Ok((row.try_get("user_id")?, event_lead(&stored)))
                })
                .collect::<Result<Vec<(Uuid, Option<i64>)>, sqlx::Error>>()?
                .into_iter()
                .filter_map(|(user, lead)| lead.map(|lead| (user, lead)))
                .collect();
        if members.is_empty() {
            continue;
        }
        let events = calendar::starting(&mut tx, account, (from, to), zone).await?;
        let tasks: Vec<Uuid> = events.iter().filter_map(|e| e.task_id).collect();
        let reminded_tasks: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM tasks WHERE id = ANY($1) AND reminder_minutes IS NOT NULL",
        )
        .bind(&tasks)
        .fetch_all(&mut *tx)
        .await?;
        for event in events {
            if event.all_day || event.task_id.is_some_and(|t| reminded_tasks.contains(&t)) {
                continue;
            }
            for &(user, lead) in &members {
                if !event_due(event.starts_at, lead, now) {
                    continue;
                }
                let claimed = sqlx::query(
                    "INSERT INTO event_reminders (event_id, user_id, starts_at, created_at) \
                     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
                )
                .bind(event.id)
                .bind(user)
                .bind(event.starts_at)
                .bind(now)
                .execute(&mut *tx)
                .await?
                .rows_affected()
                    > 0;
                if !claimed {
                    continue;
                }
                let id = notifications::notify_member(
                    &mut tx,
                    ForMember {
                        account,
                        user,
                        kind: notifications::EVENT_REMINDER,
                        title: event_title(&event),
                        body: Some(&starts_at(event.starts_at, zone, &workspace)),
                        path: &format!("/{account}/today"),
                    },
                )
                .await?;
                let starts = time::json(event.starts_at, zone);
                let data = json!({ "starts_at": starts, "event_id": event.id });
                set_data(&mut tx, id, data).await?;
            }
        }
        tx.commit().await?;
    }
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
    fn a_tasks_reminder_names_the_day_when_the_task_starts_on_another_one() {
        let zone = time::zone("Australia/Sydney");
        let now = at("2026-12-16 05:00");
        let cases = [
            ("2026-12-16 12:30", "Starts at 23:30"),
            // The same day in UTC, the next one in Sydney.
            ("2026-12-16 13:30", "Starts at 00:30 on Thu 17 Dec"),
            ("2026-12-18 05:00", "Starts at 16:00 on Fri 18 Dec"),
        ];
        for (starts, body) in cases {
            let said = when(Some(at(starts)), None, now, zone, &json!({}));
            assert_eq!(said, body, "{starts}");
        }
    }

    #[test]
    fn an_event_is_reminded_from_the_members_lead_until_just_after_it_starts() {
        let starts = at("2026-12-18 05:00");
        let lead = |stored: serde_json::Value| event_lead(&stored);
        assert_eq!(lead(serde_json::json!({})), Some(10));
        assert_eq!(lead(serde_json::json!({ "event_reminder": "off" })), None);
        assert_eq!(lead(serde_json::json!({ "event_reminder": "0" })), Some(0));
        let cases = [
            (10, "2026-12-18 04:49", false),
            (10, "2026-12-18 04:50", true),
            (0, "2026-12-18 04:59", false),
            (0, "2026-12-18 05:00", true),
            (60, "2026-12-18 05:05", true),
            (60, "2026-12-18 05:06", false),
        ];
        for (lead, now, due) in cases {
            assert_eq!(event_due(starts, lead, at(now)), due, "{lead} min, {now}");
        }
    }

    #[test]
    fn a_sealed_events_reminder_carries_none_of_its_text() {
        let event = |title: Option<&str>, sealed| calendar::Starting {
            id: Uuid::nil(),
            task_id: None,
            title: title.map(str::to_string),
            sealed,
            starts_at: at("2026-12-18 05:00"),
            all_day: false,
        };
        assert_eq!(event_title(&event(Some("Dentist"), false)), "Dentist");
        assert_eq!(event_title(&event(Some("Dentist"), true)), UNTITLED_EVENT);
        assert_eq!(event_title(&event(Some(""), true)), UNTITLED_EVENT);
        assert_eq!(event_title(&event(None, false)), UNTITLED_EVENT);
    }

    #[test]
    fn a_task_with_no_time_has_no_reminder() {
        assert_eq!(due_at(None, None, 0, time::zone("UTC"), DAY_START), None);
    }
}
