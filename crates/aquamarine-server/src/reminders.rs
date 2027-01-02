//! Task and event reminders: the `REMINDERS_DUE` job sends each task's
//! reminder as a notification once its time comes. A task's time is its
//! scheduled time, or the workspace's "Work starts" time in its zone on its
//! due date; the reminder comes `reminder_minutes` before it. Each member
//! is also reminded of every event that starts at a time, as long before it as
//! the member chose for that event, or else in `event_reminder`. The same job releases notifications
//! held for quiet hours and digests.
use std::collections::HashMap;

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::queue::Failure;
use crate::routes::calendar;
use crate::routes::notifications::{self, ForMember};
use crate::routes::tasks::{MAX_REMINDER_MINUTES, Stored};
use crate::{ApiError, preferences, time};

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
    if let Err(error) = crate::routes::tasks::times::settle_due(pool).await {
        tracing::error!(?error, "the next times of tasks were not moved on");
    }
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
           t.other_times <> '[]' AS several, \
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
        // A time that waited behind an earlier one of its task can be due
        // since long before it became the next.
        let waited = row.try_get("several")? && scheduled_at.is_some_and(|start| start > now);
        if now - at <= LATE || waited {
            let title: String = row.try_get("title")?;
            let body = when(scheduled_at, due_on, now, zone, &stored);
            let path = task_path(account, id);
            let to = recipient(&mut tx, account, row.try_get("reminded_user")?).await?;
            sent = to.is_some();
            let notification = match to {
                Some(Some(user)) => {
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
                None => None,
                Some(None) => {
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

/// Keeps a sent reminder true to its task, about to be saved as `task` over
/// `before`: it takes a new title, and goes once the task is closed, its time
/// or lead changes, or another member is to be reminded.
pub(crate) async fn follow_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    before: &Stored,
    task: &mut Stored,
) -> Result<(), sqlx::Error> {
    let time = |t: &Stored| {
        let day = t.f.due_on.filter(|_| t.f.scheduled_at.is_none());
        (t.f.scheduled_at, day, t.f.reminder_minutes)
    };
    let person = |t: &Stored| t.f.assignee_id.or(t.f.reminder_user_id);
    let reminds = |t: &Stored| t.f.reminder_minutes.is_some();
    let moved = time(before) != time(task);
    let handed = reminds(before) && reminds(task) && person(before) != person(task);
    let closed = task.closed() && !before.closed();
    let reopened = before.closed() && !task.closed();
    let renamed = before.f.title != task.f.title;
    if handed {
        withdraw_task(conn, changes, task.id).await?;
        // The times sent for were the other member's.
        sqlx::query("UPDATE tasks SET reminded_for = '{}' WHERE id = $1")
            .bind(task.id)
            .execute(&mut *conn)
            .await?;
        task.f.reminded_at = None;
    } else if moved || closed {
        let gone = withdraw_task(conn, changes, task.id).await?;
        // A time that made way for another of the task's can be the next one
        // again, as after an undo. It isn't reminded of twice.
        let stays = |at| task.f.other_times.iter().any(|t| t.starts() == at);
        if gone.unread && (gone.held || !before.f.scheduled_at.is_some_and(stays)) {
            forget_time(conn, task.id).await?;
            // A closed task keeps `reminded_at`, which `list_again` looks
            // for, unless nobody was alerted yet: then it is sent again.
            if moved || gone.held {
                task.f.reminded_at = None;
            }
        }
        return Ok(());
    }
    if reopened && !handed {
        list_again(conn, changes, account, task.id).await?;
    }
    if renamed {
        lock(conn, task.id).await?;
        let sent: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM notifications WHERE account_id = $1 AND kind = 'task_reminder' \
             AND path = $2",
        )
        .bind(account)
        .bind(task_path(account, task.id))
        .fetch_all(&mut *conn)
        .await?;
        let title = task.f.title.as_deref().unwrap_or_default();
        for id in sent {
            notifications::reword_in(conn, changes, id, title, None, None).await?;
        }
    }
    Ok(())
}

/// Waits for [`send_tasks`], which holds the task while it sends the
/// reminder, so the caller sees that one too.
async fn lock(conn: &mut PgConnection, task: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE")
        .bind(task)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// What [`withdraw_task`] deleted.
pub(crate) struct Withdrawn {
    /// Nobody had read one of the reminders.
    unread: bool,
    /// One was still held back from a member.
    held: bool,
}

/// Deletes a task's reminders from the list.
pub(crate) async fn withdraw_task(
    conn: &mut PgConnection,
    changes: &mut Changes,
    task: Uuid,
) -> Result<Withdrawn, sqlx::Error> {
    lock(conn, task).await?;
    let gone: Vec<(Uuid, bool, bool)> = sqlx::query_as(
        "DELETE FROM notifications n USING tasks t \
         WHERE t.id = $1 AND n.account_id = t.account_id AND n.kind = 'task_reminder' \
         AND n.path = '/' || t.account_id || '/tasks/' || t.id \
         RETURNING n.id, \
           NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id), \
           EXISTS (SELECT 1 FROM notification_holds h \
             WHERE h.notification_id = n.id AND h.released_at IS NULL)",
    )
    .bind(task)
    .fetch_all(&mut *conn)
    .await?;
    for (id, ..) in &gone {
        changes.deleted("Notification", *id);
    }
    Ok(Withdrawn {
        unread: gone.iter().any(|(_, unread, _)| *unread),
        held: gone.iter().any(|(.., held)| *held),
    })
}

/// Before a merge or a delete stores and deletes a task: withdraws its reminder,
/// and forgets one that nobody read, so that undoing it sends the reminder
/// again, or lists it ([`list_restored`]).
pub(crate) async fn withdraw_merged(
    conn: &mut PgConnection,
    changes: &mut Changes,
    task: Uuid,
) -> Result<(), sqlx::Error> {
    if withdraw_task(conn, changes, task).await?.unread {
        forget_time(conn, task).await?;
        sqlx::query("UPDATE tasks SET reminded_at = NULL WHERE id = $1")
            .bind(task)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Takes the task's stored time out of `reminded_for`.
async fn forget_time(conn: &mut PgConnection, task: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE tasks t SET reminded_for = array_remove(t.reminded_for, {REMINDS_FOR}) \
         WHERE t.id = $1"
    ))
    .bind(task)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// After an undone merge or delete made a task again: lists its reminder when its
/// start has passed ([`list_again`]).
pub(crate) async fn list_restored(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    task: Uuid,
) -> Result<(), sqlx::Error> {
    // With `reminded_at` set, the reminder was read before the merge.
    let waits: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM tasks WHERE id = $1 AND reminded_at IS NULL \
         AND status NOT IN ('done', 'wont_do'))",
    )
    .bind(task)
    .fetch_one(&mut *conn)
    .await?;
    if waits {
        list_again(conn, changes, account, task).await?;
    }
    Ok(())
}

/// The times a member was reminded of a task, without one whose reminder
/// nobody has read. A merge and its undo carry them to the other task, so
/// that the same member isn't reminded of a time twice.
#[derive(Serialize, Deserialize, sqlx::FromRow)]
pub(crate) struct Sent {
    /// Nobody when every member is reminded.
    user: Option<Uuid>,
    times: Vec<String>,
}

pub(crate) async fn sent(conn: &mut PgConnection, task: Uuid) -> Result<Sent, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT COALESCE(t.assignee_id, t.reminder_user_id) AS \"user\", \
           CASE WHEN EXISTS (SELECT 1 FROM notifications n WHERE n.account_id = t.account_id \
             AND n.kind = 'task_reminder' AND n.path = '/' || t.account_id || '/tasks/' || t.id \
             AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.notification_id = n.id)) \
           THEN array_remove(t.reminded_for, {REMINDS_FOR}) ELSE t.reminded_for END AS times \
         FROM tasks t WHERE t.id = $1"
    ))
    .bind(task)
    .fetch_one(conn)
    .await
}

/// Adds the times that `row`, a deleted task as [`withdraw_merged`] left it,
/// was reminded of to the task made again from it, when that reminds the same
/// member. Every member had a reminder that named nobody.
pub(crate) async fn add_kept(
    conn: &mut PgConnection,
    task: Uuid,
    row: &Value,
) -> Result<(), sqlx::Error> {
    let times = match &row["reminded_for"] {
        Value::Array(times) => times.iter().filter_map(Value::as_str),
        _ => return Ok(()),
    };
    let times: Vec<String> = times.map(str::to_string).collect();
    if times.is_empty() {
        return Ok(());
    }
    let id = |field: &str| Uuid::parse_str(row[field].as_str()?).ok();
    let user = match id("assignee_id").or_else(|| id("reminder_user_id")) {
        Some(user) => Some(user),
        None => {
            sqlx::query_scalar(
                "SELECT COALESCE(assignee_id, reminder_user_id) FROM tasks WHERE id = $1",
            )
            .bind(task)
            .fetch_one(&mut *conn)
            .await?
        }
    };
    add_sent(conn, task, &Sent { user, times }).await
}

/// Adds the times of `sent` to the task's own when it reminds the same
/// member.
pub(crate) async fn add_sent(
    conn: &mut PgConnection,
    task: Uuid,
    sent: &Sent,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE tasks SET reminded_for = \
           reminded_for || ARRAY(SELECT unnest($3::text[]) EXCEPT SELECT unnest(reminded_for)) \
         WHERE id = $1 AND COALESCE(assignee_id, reminder_user_id) IS NOT DISTINCT FROM $2",
    )
    .bind(task)
    .bind(sent.user)
    .bind(&sent.times)
    .execute(conn)
    .await?;
    Ok(())
}

/// Lists the reminder of a task that is open again, without another alert:
/// the unread one that closing it withdrew (the task has `reminded_at`, but
/// its time is not in `reminded_for`), or one never sent whose start has
/// passed. One not sent yet for a start to come is left to [`send_tasks`].
/// One never sent that came due in quiet hours that still last is held, and
/// alerts at their end.
async fn list_again(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    task: Uuid,
) -> Result<(), sqlx::Error> {
    let row = sqlx::query(&format!(
        "SELECT t.title, t.scheduled_at, t.due_on, t.reminder_minutes, t.reminded_at, \
           COALESCE(t.assignee_id, t.reminder_user_id) AS reminded_user \
         FROM tasks t WHERE t.id = $1 AND t.reminder_minutes IS NOT NULL \
           AND {REMINDS_FOR} <> ALL (t.reminded_for) FOR UPDATE"
    ))
    .bind(task)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(());
    };
    let now = time::now();
    let stored = preferences::of_account(conn, account).await?;
    let zone = time::zone_of(&stored);
    let scheduled_at: Option<NaiveDateTime> = row.try_get("scheduled_at")?;
    let due_on: Option<NaiveDate> = row.try_get("due_on")?;
    let minutes = i64::from(row.try_get::<i32, _>("reminder_minutes")?);
    let Some(due) = due_at(scheduled_at, due_on, minutes, zone, work_start(&stored)) else {
        return Ok(());
    };
    let sent_at: Option<NaiveDateTime> = row.try_get("reminded_at")?;
    // As for an event, a few minutes past the start still alert.
    let started = now > due + TimeDelta::minutes(minutes) + EVENT_LATE;
    if now - due > LATE || (sent_at.is_none() && !started) {
        return Ok(());
    }
    let Some(user) = recipient(conn, account, row.try_get("reminded_user")?).await? else {
        return Ok(());
    };
    let title: String = row.try_get("title")?;
    let id = notifications::insert_row(
        conn,
        account,
        user,
        notifications::TASK_REMINDER,
        &title,
        Some(&when(scheduled_at, due_on, now, zone, &stored)),
        &task_path(account, task),
    )
    .await?;
    sqlx::query("UPDATE notifications SET created_at = $2 WHERE id = $1")
        .bind(id)
        .bind(sent_at.unwrap_or(due))
        .execute(&mut *conn)
        .await?;
    let mut held = false;
    if sent_at.is_none() {
        // Reads `created_at`, so a hold may be over already.
        notifications::hold(conn, account, id).await?;
        sqlx::query(
            "DELETE FROM notification_holds WHERE notification_id = $1 AND release_at <= $2",
        )
        .bind(id)
        .bind(now)
        .execute(&mut *conn)
        .await?;
        held = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM notification_holds WHERE notification_id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    }
    let mut data = json!({ "quiet": !held });
    if let Some(at) = scheduled_at {
        data["starts_at"] = json!(time::json(at, zone));
    }
    set_data(conn, id, data).await?;
    changes.created("Notification", id);
    sqlx::query(&format!(
        "UPDATE tasks t SET reminded_for = t.reminded_for || {REMINDS_FOR} WHERE t.id = $1"
    ))
    .bind(task)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Who gets a task's reminder: `person`, the assignee or else the member who
/// set it, or every member (`Some(None)`) when nobody is named. `None` when
/// `person` is not a member of the workspace.
async fn recipient(
    conn: &mut PgConnection,
    account: Uuid,
    person: Option<Uuid>,
) -> Result<Option<Option<Uuid>>, sqlx::Error> {
    let Some(user) = person else {
        return Ok(Some(None));
    };
    let member: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM memberships WHERE account_id = $1 AND user_id = $2)",
    )
    .bind(account)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    Ok(member.then_some(Some(user)))
}

fn task_path(account: Uuid, task: Uuid) -> String {
    format!("/{account}/tasks/{task}")
}

/// The longest `event_reminder` lead, in minutes. A member can choose up to
/// [`MAX_REMINDER_MINUTES`] for one event.
const EVENT_LEAD_MAX: i32 = 60;
/// An event reminder found this long after the event started is not sent.
const EVENT_LATE: TimeDelta = TimeDelta::minutes(5);
/// What an event's reminder is titled when the server cannot read its
/// title: a sealed event's is end-to-end encrypted.
const UNTITLED_EVENT: &str = "Event";

/// A member's `event_reminder`: minutes before an event starts, or `None`
/// when off.
pub(crate) fn event_lead(stored: &Value) -> Option<i64> {
    preferences::text(&preferences::get(stored, "event_reminder"))
        .parse()
        .ok()
}

/// When a member is reminded of one event: minutes before it starts, or `None`
/// for no reminder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Choice(Option<i32>);

impl Choice {
    /// As the API writes it, in the words of `event_reminder`.
    fn text(self) -> String {
        self.0.map_or_else(|| "off".into(), |m| m.to_string())
    }

    /// The `reminder` that `params` sends for an event. Null follows the
    /// member's setting again.
    pub(crate) fn sent(params: &Params) -> Result<Patch<Self>, ApiError> {
        let Some(value) = params.get("reminder") else {
            return Ok(Patch::Keep);
        };
        let text = params::to_s(value);
        match text.trim() {
            "" => Ok(Patch::Clear),
            "off" => Ok(Patch::Set(Self(None))),
            text => match text.parse::<i32>() {
                Ok(m) if (0..=MAX_REMINDER_MINUTES).contains(&i64::from(m)) => {
                    Ok(Patch::Set(Self(Some(m))))
                }
                _ => Err(params::invalid(&[format!(
                    "Reminder must be off or 0 to {MAX_REMINDER_MINUTES} minutes"
                )])),
            },
        }
    }

    /// Keeps `sent` as `user`'s own for `event`. The job then sends, or takes
    /// back, what no longer fits it ([`withdraw_moved`]).
    pub(crate) async fn keep(
        sent: Patch<Self>,
        conn: &mut PgConnection,
        (account, user): (Uuid, Uuid),
        event: Uuid,
    ) -> Result<(), sqlx::Error> {
        match sent.sent() {
            None => {}
            Some(None) => {
                sqlx::query(
                    "DELETE FROM event_reminder_choices WHERE event_id = $1 AND user_id = $2",
                )
                .bind(event)
                .bind(user)
                .execute(conn)
                .await?;
            }
            Some(Some(Self(minutes))) => {
                sqlx::query(
                    "INSERT INTO event_reminder_choices \
                       (event_id, user_id, account_id, minutes, updated_at) \
                     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id, user_id) \
                     DO UPDATE SET minutes = excluded.minutes, updated_at = excluded.updated_at",
                )
                .bind(event)
                .bind(user)
                .bind(account)
                .bind(minutes)
                .bind(time::now())
                .execute(conn)
                .await?;
            }
        }
        Ok(())
    }
}

/// Gives the event `to` what every member chose for the events `from` that it
/// is made from, also ones that are deleted by now, and the reminders already
/// sent of a start that is now its own, so that none is sent twice.
pub(crate) async fn take_over(
    conn: &mut PgConnection,
    account: Uuid,
    from: &[Uuid],
    to: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO event_reminder_choices (event_id, user_id, account_id, minutes, updated_at) \
         SELECT DISTINCT ON (user_id) $3, user_id, account_id, minutes, $4 \
         FROM event_reminder_choices WHERE account_id = $1 AND event_id = ANY($2) \
         ORDER BY user_id, updated_at DESC \
         ON CONFLICT (event_id, user_id) DO UPDATE SET minutes = excluded.minutes",
    )
    .bind(account)
    .bind(from)
    .bind(to)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    // `data` keeps the start to the millisecond, `event_reminders` as the event
    // has it. A deleted event's rows there are gone.
    sqlx::query(
        "WITH sent AS (SELECT n.id, e.starts_at, e.recurrence, \
             date_trunc('milliseconds', e.starts_at) AS first, \
             (n.data->>'starts_at')::timestamptz AT TIME ZONE 'utc' AS starts \
           FROM notifications n JOIN calendar_events e ON e.id = $3 \
           WHERE n.account_id = $1 AND n.kind = 'event_reminder' \
             AND n.data->>'event_id' = ANY($2::uuid[]::text[])), \
         moved AS (UPDATE notifications n \
           SET data = n.data || jsonb_build_object('event_id', $3::uuid) FROM sent s \
           WHERE n.id = s.id \
             AND (s.starts = s.first OR (s.starts > s.first AND s.recurrence IS NOT NULL)) \
           RETURNING n.user_id, s.starts, s.starts + (s.starts_at - s.first) AS exact), \
         given AS (DELETE FROM event_reminders r USING moved m WHERE r.event_id = ANY($2) \
           AND r.user_id = m.user_id AND date_trunc('milliseconds', r.starts_at) = m.starts) \
         INSERT INTO event_reminders (event_id, user_id, starts_at, created_at) \
         SELECT $3, user_id, exact, $4 FROM moved WHERE user_id IS NOT NULL \
         ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(from)
    .bind(to)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// Adds `reminder` to each of `events`, as the API answers them, that `user`
/// chose one for. Nobody else sees it.
pub(crate) async fn show_choices<'a>(
    conn: &mut PgConnection,
    user: Uuid,
    events: impl IntoIterator<Item = &'a mut Value>,
) -> Result<(), sqlx::Error> {
    let mut events: Vec<(Uuid, &mut Value)> = events
        .into_iter()
        .filter_map(|e| Some((Uuid::parse_str(e["id"].as_str()?).ok()?, e)))
        .collect();
    if events.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = events.iter().map(|(id, _)| *id).collect();
    let chosen: HashMap<Uuid, Option<i32>> = sqlx::query_as(
        "SELECT event_id, minutes FROM event_reminder_choices \
         WHERE user_id = $1 AND event_id = ANY($2)",
    )
    .bind(user)
    .bind(&ids)
    .fetch_all(conn)
    .await?
    .into_iter()
    .collect();
    for (id, event) in &mut events {
        if let Some(minutes) = chosen.get(id) {
            event["reminder"] = json!(Choice(*minutes).text());
        }
    }
    Ok(())
}

/// How long before an event each member of a workspace is reminded.
struct Leads {
    /// By member: their `event_reminder`.
    settings: HashMap<Uuid, Option<i64>>,
    /// By event and member: what they chose for it.
    choices: HashMap<(Uuid, Uuid), Option<i32>>,
}

impl Leads {
    async fn of(
        conn: &mut PgConnection,
        account: Uuid,
        workspace: &Value,
    ) -> Result<Self, sqlx::Error> {
        let members: Vec<(Uuid, Value)> =
            sqlx::query_as("SELECT user_id, preferences FROM memberships WHERE account_id = $1")
                .bind(account)
                .fetch_all(&mut *conn)
                .await?;
        let settings = members
            .into_iter()
            .map(|(user, own)| (user, event_lead(&preferences::merge(workspace, &own))))
            .collect();
        let choices: Vec<(Uuid, Uuid, Option<i32>)> = sqlx::query_as(
            "SELECT event_id, user_id, minutes FROM event_reminder_choices WHERE account_id = $1",
        )
        .bind(account)
        .fetch_all(&mut *conn)
        .await?;
        let choices = choices
            .into_iter()
            .map(|(event, user, minutes)| ((event, user), minutes))
            .collect();
        Ok(Self { settings, choices })
    }

    fn get(&self, event: Uuid, user: Uuid) -> Option<i64> {
        match self.choices.get(&(event, user)) {
            Some(minutes) => minutes.map(i64::from),
            None => self.settings.get(&user).copied().flatten(),
        }
    }

    /// Whether a reminder of `event` that `user` got before `now` still fits
    /// what they chose for it. A change of the setting takes none back.
    fn stands(&self, event: Uuid, user: Uuid, starts: NaiveDateTime, now: NaiveDateTime) -> bool {
        self.choices.get(&(event, user)).is_none_or(|minutes| {
            minutes.is_some_and(|lead| starts - TimeDelta::minutes(lead.into()) <= now)
        })
    }
}

/// Whether an occurrence starting at `starts` is due its reminder `lead`
/// minutes before, at `now`: from that time until shortly after it starts. One
/// of a repeating event is not when that time is long past, or a long lead
/// would remind of several occurrences at once.
fn event_due(starts: NaiveDateTime, lead: i64, repeats: bool, now: NaiveDateTime) -> bool {
    let due = starts - TimeDelta::minutes(lead);
    due <= now && (!repeats || now - due <= LATE) && now <= starts + EVENT_LATE
}

/// What an event's reminder is titled. Nothing of a sealed event's text
/// reaches it.
fn event_title(event: &calendar::Starting) -> &str {
    match event.title.as_deref() {
        Some(title) if !event.sealed && !title.trim().is_empty() => title,
        _ => UNTITLED_EVENT,
    }
}

/// Takes the titles of the workspace's own events out of the reminders
/// already sent, once its events are encrypted. A digest's list goes whole:
/// it can name such a reminder, and doesn't say which.
pub(crate) async fn forget_event_titles(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
) -> Result<(), sqlx::Error> {
    let sent: Vec<Uuid> = sqlx::query_scalar(
        "SELECT n.id FROM notifications n WHERE n.account_id = $1 AND n.kind = 'event_reminder' \
         AND NOT EXISTS (SELECT 1 FROM calendar_events e WHERE e.account_id = n.account_id \
         AND e.id::text = n.data->>'event_id' AND e.source <> 'aquamarine') ORDER BY n.id",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    for id in sent {
        notifications::reword_in(conn, changes, id, UNTITLED_EVENT, None, None).await?;
    }
    let digests: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, title FROM notifications WHERE account_id = $1 AND kind = $2 \
         AND body IS NOT NULL ORDER BY id",
    )
    .bind(account)
    .bind(notifications::DIGEST)
    .fetch_all(&mut *conn)
    .await?;
    for (id, title) in digests {
        notifications::reword_in(conn, changes, id, &title, Some(""), None).await?;
    }
    Ok(())
}

/// Deletes the reminders of occurrences that no longer start when they say,
/// because the event was moved, deleted or made all-day, and those that come
/// later or not at all since the member chose another time for the event. Gives
/// the others their event's title. One for a start more than [`EVENT_LATE`] ago stays as
/// it is. The claim goes too, so an event moved back is reminded of again.
async fn withdraw_moved(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let from = now - EVENT_LATE;
    // No reminder of a start after `from` was made before this.
    let since = from - TimeDelta::minutes(MAX_REMINDER_MINUTES);
    // A day's room for the zone that `starts_at` is written in.
    let on = (from.date() - TimeDelta::days(1)).to_string();
    let accounts: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT account_id FROM notifications \
         WHERE kind = 'event_reminder' AND created_at >= $1 AND data->>'starts_at' >= $2",
    )
    .bind(since)
    .bind(&on)
    .fetch_all(pool)
    .await?;
    for account in accounts {
        let mut tx = pool.begin().await?;
        let rows: Vec<(Uuid, Option<Uuid>, Value)> = sqlx::query_as(
            "SELECT id, user_id, data FROM notifications \
             WHERE account_id = $1 AND kind = 'event_reminder' AND created_at >= $2 \
             AND data->>'starts_at' >= $3 AND data ? 'event_id'",
        )
        .bind(account)
        .bind(since)
        .bind(&on)
        .fetch_all(&mut *tx)
        .await?;
        let sent: Vec<(Uuid, Option<Uuid>, Uuid, NaiveDateTime)> = rows
            .into_iter()
            .filter_map(|(id, user, data)| {
                let event = Uuid::parse_str(data["event_id"].as_str()?).ok()?;
                let starts = DateTime::parse_from_rfc3339(data["starts_at"].as_str()?).ok()?;
                Some((id, user, event, starts.naive_utc()))
            })
            .filter(|(.., starts)| *starts >= from)
            .collect();
        let Some(last) = sent.iter().map(|(.., starts)| *starts).max() else {
            continue;
        };
        let workspace = preferences::of_account(&mut tx, account).await?;
        let zone = time::zone_of(&workspace);
        // `data` keeps the start to the millisecond.
        let end = |starts: NaiveDateTime| starts + TimeDelta::milliseconds(1);
        let events = calendar::starting(&mut tx, account, (from, end(last)), zone).await?;
        let leads = Leads::of(&mut tx, account, &workspace).await?;
        let mut changes = Changes::new(account);
        for (id, user, event, starts) in sent {
            let next = end(starts);
            let stands = events
                .iter()
                .find(|e| e.id == event && !e.all_day && (starts..next).contains(&e.starts_at))
                .filter(|_| user.is_none_or(|user| leads.stands(event, user, starts, now)));
            if let Some(event) = stands {
                let title = event_title(event);
                notifications::reword_in(&mut tx, &mut changes, id, title, None, None).await?;
                continue;
            }
            // Another server that took it back may have sent the next one.
            let deleted = sqlx::query(
                "DELETE FROM notifications WHERE id = $1 AND data->>'event_id' = $2::text",
            )
            .bind(id)
            .bind(event)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if deleted == 0 {
                continue;
            }
            changes.deleted("Notification", id);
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
        }
        // Notifications reach no webhook.
        let _ = changes.save(&mut tx).await?;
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
    let from = now - EVENT_LATE;
    sqlx::query("DELETE FROM event_reminders WHERE starts_at < $1")
        .bind(now - TimeDelta::days(1))
        .execute(pool)
        .await?;
    // Each workspace is read as far ahead as the longest that one of its
    // members chose.
    let accounts: Vec<(Uuid, Value, i32)> = sqlx::query_as(
        "SELECT a.id, a.preferences, l.minutes FROM accounts a \
         CROSS JOIN LATERAL (SELECT GREATEST(max(c.minutes), $3) AS minutes \
           FROM event_reminder_choices c WHERE c.account_id = a.id) l \
         WHERE EXISTS (SELECT 1 FROM calendar_events e WHERE e.account_id = a.id \
           AND e.all_day = false AND (e.recurrence IS NOT NULL OR (e.starts_at >= $1 \
             AND e.starts_at <= $2 + make_interval(mins => l.minutes))))",
    )
    .bind(from)
    .bind(now)
    .bind(EVENT_LEAD_MAX)
    .fetch_all(pool)
    .await?;
    for (account, workspace, longest) in accounts {
        let zone = time::zone_of(&workspace);
        let to = now + TimeDelta::minutes(longest.into());
        let mut conn = pool.acquire().await?;
        let events = calendar::starting(&mut conn, account, (from, to), zone).await?;
        if events.is_empty() {
            continue;
        }
        let mut tx = conn.begin().await?;
        let leads = Leads::of(&mut tx, account, &workspace).await?;
        let tasks: Vec<Uuid> = events.iter().filter_map(|e| e.task_id).collect();
        let reminded_tasks: Vec<Uuid> = sqlx::query_scalar(
            "SELECT id FROM tasks WHERE id = ANY($1) AND reminder_minutes IS NOT NULL",
        )
        .bind(&tasks)
        .fetch_all(&mut *tx)
        .await?;
        for event in events {
            if event.all_day
                || event.done
                || event.task_id.is_some_and(|t| reminded_tasks.contains(&t))
            {
                continue;
            }
            for &user in leads.settings.keys() {
                let lead = leads.get(event.id, user);
                if !lead.is_some_and(|lead| event_due(event.starts_at, lead, event.repeats, now)) {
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
                        body: Some(&when(Some(event.starts_at), None, now, zone, &workspace)),
                        path: &format!("/{account}/today"),
                    },
                )
                .await?;
                let data = json!({
                    "starts_at": time::json(event.starts_at, zone),
                    "ends_at": time::json(event.ends_at, zone),
                    "event_id": event.id,
                });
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
            (1440, "2026-12-17 17:00", true),
            (1440, "2026-12-17 17:01", false),
        ];
        for (lead, now, due) in cases {
            let found = event_due(starts, lead, true, at(now));
            assert_eq!(found, due, "{lead} min, {now}");
        }
        assert!(event_due(starts, 1440, false, at("2026-12-17 17:01")));
    }
}
