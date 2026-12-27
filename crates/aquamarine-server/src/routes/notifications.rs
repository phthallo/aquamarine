//! `/notifications` (`Api::V1::NotificationsController` and the
//! `Notification` model). A notification is for one member, or for every
//! member when `user_id` is null; each member marks it read for themselves
//! in `notification_reads`. A member's quiet hours and digest hold a new one
//! back from them in `notification_holds` until it is released.
use std::collections::{BTreeMap, HashMap};

use aquamarine_core::api::notifications::Notification;
use axum::extract::{Path, State};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{NaiveDateTime, NaiveTime, TimeDelta, TimeZone};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::ai::auto_offer;
use super::workflow_notices;
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::webhooks::Events;
use crate::{ApiError, AppState, preferences, presence, push, time};

pub struct NotificationsController;

impl Controller for NotificationsController {
    const PATH: &'static str = "notifications";
    const READ: Rule = Rule::All(&["read:notifications"]);
    const WRITE: Rule = Rule::All(&["write:notifications"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/notifications", get(index))
        .route("/notifications/read_all", post(read_all))
        .route("/notifications/{id}", patch(update).put(update))
}

/// A task's reminder (`crate::reminders`).
pub(crate) const TASK_REMINDER: &str = "task_reminder";
/// An event's reminder (`crate::reminders`).
pub(crate) const EVENT_REMINDER: &str = "event_reminder";
/// The notifications a member's digest bundled ([`release_due`]).
pub(crate) const DIGEST: &str = "digest";
/// A hold's reason (`notification_holds.reason`) when quiet hours hold it.
/// [`DIGEST`] names a hold for the digest.
const QUIET: &str = "quiet";
/// Kinds tied to a time, which a digest never waits for.
const URGENT: &[&str] = &[TASK_REMINDER, EVENT_REMINDER];
/// Kinds that devices show as a system notification: here by web push, and
/// by the client's own list in `reminder_alerts.ts`, which must match.
pub(crate) const ALERTED: &[&str] = &[
    TASK_REMINDER,
    EVENT_REMINDER,
    DIGEST,
    "workflow_review",
    WORKFLOW_NOTICE,
    WORKFLOW_PAUSED,
];
/// An invited person joined; sent to the owner and admins (`accounts`).
pub(crate) const MEMBER_JOINED: &str = "member_joined";

/// An installed extension's new version (`extensions::update`).
pub(crate) const EXTENSION_UPDATED: &str = "extension_updated";
/// What a workflow's `notify_me` step tells its owner.
pub(crate) const WORKFLOW_NOTICE: &str = "workflow_notice";
/// A workflow was paused because its runs kept failing (`workflows`).
pub(crate) const WORKFLOW_PAUSED: &str = "workflow_paused";

/// A recurring job of the server stopped or works again; sent to the
/// operators (`crate::recurring_watch`).
pub(crate) const RECURRING_JOB: &str = "recurring_job";

/// What a notification for one member says.
pub(crate) struct ForMember<'a> {
    pub(crate) account: Uuid,
    pub(crate) user: Uuid,
    pub(crate) kind: &'a str,
    pub(crate) title: &'a str,
    pub(crate) body: Option<&'a str>,
    pub(crate) path: &'a str,
}

/// Saves a notification only `user` sees, and answers its id. A row without
/// `user_id` is shown to every member ([`VISIBLE`]). Call it in a
/// transaction.
pub(crate) async fn notify_member(
    conn: &mut PgConnection,
    n: ForMember<'_>,
) -> Result<Uuid, sqlx::Error> {
    let id = insert(
        conn,
        n.account,
        Some(n.user),
        n.kind,
        n.title,
        n.body,
        n.path,
    )
    .await?;
    if INTERRUPTING.contains(&n.kind) {
        let held: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM notification_holds WHERE notification_id = $1)",
        )
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
        // A held one counts when it is released ([`release_due`]).
        if !held {
            interrupt(conn, n.account, n.user, id).await?;
        }
    }
    Ok(id)
}

/// Adds `title` to the notice that `run` already gave `user` with
/// `notify_me`, while they have not read it, so that one run gives one
/// notification with a count. One that was already delivered alerts again,
/// once: `more` marks that it did, and tells a device that it has new text.
/// Answers its id; `None` when there is none.
pub(crate) async fn add_to_notice(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    run: Uuid,
    title: &str,
) -> Result<Option<Uuid>, sqlx::Error> {
    let told: Vec<(Uuid, String, Option<String>)> = sqlx::query_as(
        "SELECT n.id, btrim(a.arguments ->> 'title'), btrim(a.arguments ->> 'body') \
         FROM ai_actions a \
         JOIN notifications n ON n.id::text = a.result ->> 'id' \
         WHERE a.ai_run_id = $1 AND a.tool = 'notify_me' AND a.status = 'applied' \
         AND n.account_id = $2 AND n.user_id = $3 AND NOT EXISTS (SELECT 1 \
          FROM notification_reads r WHERE r.notification_id = n.id AND r.user_id = $3) \
         ORDER BY a.applied_at, a.id",
    )
    .bind(run)
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let Some((id, first, body)) = told.first() else {
        return Ok(None);
    };
    let others: Vec<&str> = told[1..]
        .iter()
        .map(|(_, title, _)| title.as_str())
        .chain([title])
        .collect();
    let first: String = first.chars().take(150).collect();
    let counted = format!("{first} and {} more", others.len());
    let body = joined(body.as_deref().unwrap_or_default(), &others);
    let alerts: bool = sqlx::query_scalar(
        "SELECT NOT COALESCE(data, '{}'::jsonb) ? 'more' \
         AND NOT EXISTS (SELECT 1 FROM notification_holds \
         WHERE notification_id = $1 AND user_id = $2 AND released_at IS NULL) \
         FROM notifications WHERE id = $1",
    )
    .bind(id)
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    if alerts {
        sqlx::query(
            "UPDATE notifications SET created_at = $2, \
             data = COALESCE(data, '{}'::jsonb) || jsonb_build_object('more', $3::int) \
             WHERE id = $1",
        )
        .bind(id)
        .bind(time::now())
        .bind(i32::try_from(others.len()).unwrap_or(i32::MAX))
        .execute(&mut *conn)
        .await?;
        sqlx::query("DELETE FROM notification_holds WHERE notification_id = $1 AND user_id = $2")
            .bind(id)
            .bind(user)
            .execute(&mut *conn)
            .await?;
        hold(conn, account, *id).await?;
    }
    reword(conn, account, *id, &counted, Some(&body), None).await?;
    if alerts {
        push::enqueue(conn, *id, None).await?;
    }
    Ok(Some(*id))
}

/// The body of a notice with several titles: the first one's own body, then
/// as many of the other titles as fit and how many are left out.
fn joined(body: &str, others: &[&str]) -> String {
    let short = |text: &str, most: usize| -> String {
        match text.chars().count() > most {
            true => text.chars().take(most - 1).chain(['…']).collect(),
            false => text.to_string(),
        }
    };
    let mut start = short(body, 100);
    if !start.is_empty() {
        if !start.ends_with(['.', '!', '?', '…', ':']) {
            start.push('.');
        }
        start.push_str(" Also: ");
    }
    let titles: Vec<String> = others.iter().map(|title| short(title, 60)).collect();
    let listing = |listed: usize| {
        let left = match titles.len() - listed {
            0 => String::new(),
            left => format!(" and {left} more"),
        };
        format!("{start}{}{left}", titles[..listed].join(", "))
    };
    // One title always fits.
    (1..=titles.len())
        .rev()
        .map(listing)
        .find(|text| text.chars().count() <= 200)
        .unwrap_or_default()
}

/// Kinds from background work that devices show as a system notification
/// (`reminder_alerts.ts`), so each takes one of the member's interruptions.
/// Changes saved without asking never notify, so they never interrupt.
const INTERRUPTING: &[&str] = &["workflow_review", WORKFLOW_NOTICE, WORKFLOW_PAUSED];

/// The member preference for how many times a day background work may
/// interrupt them.
const BUDGET: &str = "interruption_budget";

/// Interruptions are kept this long, for the Agents screen's week.
const INTERRUPTIONS_KEPT_DAYS: i64 = 8;

/// Spends one of `user`'s interruptions for today, in their zone, on
/// notification `id`. Over the budget the notification stays in the list
/// and in Needs you but is marked `quiet`, so no device shows it as a
/// system notification. Answers whether it may interrupt.
pub(crate) async fn interrupt(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    id: Uuid,
) -> Result<bool, sqlx::Error> {
    // One member's spends wait for each other, so two can't both take the
    // last one.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7))")
        .bind(user)
        .execute(&mut *conn)
        .await?;
    let workspace = preferences::of_account(conn, account).await?;
    let member: Option<Value> = sqlx::query_scalar(
        "SELECT preferences FROM memberships WHERE account_id = $1 AND user_id = $2",
    )
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?;
    let stored = preferences::merge(&workspace, &member.unwrap_or(Value::Null));
    let budget = preferences::integer(&preferences::get(&stored, BUDGET));
    let zone = time::zone_of(&stored);
    let now = time::now();
    let midnight = time::local(
        zone,
        zone.from_utc_datetime(&now)
            .date_naive()
            .and_time(NaiveTime::MIN),
    );
    let spent: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM interruptions WHERE user_id = $1 AND created_at >= $2",
    )
    .bind(user)
    .bind(midnight)
    .fetch_one(&mut *conn)
    .await?;
    if spent >= budget {
        sqlx::query(
            "UPDATE notifications SET data = COALESCE(data, '{}'::jsonb) || '{\"quiet\": true}' \
             WHERE id = $1",
        )
        .bind(id)
        .execute(&mut *conn)
        .await?;
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO interruptions (account_id, user_id, notification_id, created_at) \
         VALUES ($1, $2, $3, $4)",
    )
    .bind(account)
    .bind(user)
    .bind(id)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(true)
}

/// Saves a notification every member of `account` sees. Call it in a
/// transaction.
pub(crate) async fn notify_all(
    conn: &mut PgConnection,
    account: Uuid,
    kind: &str,
    title: &str,
    body: Option<&str>,
    path: &str,
) -> Result<Uuid, sqlx::Error> {
    insert(conn, account, None, kind, title, body, path).await
}

/// The first 200 characters, as many as a title or body holds.
fn cut(text: &str) -> String {
    text.chars().take(200).collect()
}

async fn insert(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    kind: &str,
    title: &str,
    body: Option<&str>,
    path: &str,
) -> Result<Uuid, sqlx::Error> {
    let id = insert_row(conn, account, user, kind, title, body, path).await?;
    logged(conn, account, id).await?;
    Ok(id)
}

/// Saves a notification without holding, logging or pushing it. The caller
/// logs it in its own [`Changes`].
pub(crate) async fn insert_row(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    kind: &str,
    title: &str,
    body: Option<&str>,
    path: &str,
) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO notifications (account_id, user_id, kind, title, body, path, created_at, \
         updated_at, waits) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8) RETURNING id",
    )
    .bind(account)
    .bind(user)
    .bind(kind)
    .bind(cut(title))
    .bind(body.map(cut))
    .bind(path)
    .bind(time::now())
    .bind(kind == workflow_notices::REVIEW)
    .fetch_one(&mut *conn)
    .await
}

/// Gives a notification a new title, and a new body unless it is `None`
/// (an empty one removes it), logged as an update when either differs.
/// `waits` is whether it now waits for the member, where the caller counts
/// that; a change of it is logged too. Nothing is pushed.
pub(crate) async fn reword(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
    title: &str,
    body: Option<&str>,
    waits: Option<bool>,
) -> Result<(), sqlx::Error> {
    let mut changes = Changes::new(account);
    reword_in(conn, &mut changes, id, title, body, waits).await?;
    let _ = changes.save(conn).await?;
    Ok(())
}

/// [`reword`], logged in the caller's `changes`.
pub(crate) async fn reword_in(
    conn: &mut PgConnection,
    changes: &mut Changes,
    id: Uuid,
    title: &str,
    body: Option<&str>,
    waits: Option<bool>,
) -> Result<(), sqlx::Error> {
    let changed = sqlx::query(
        "UPDATE notifications SET title = $2, body = NULLIF(COALESCE($3, body), ''), \
         waits = COALESCE($5, waits), updated_at = $4 WHERE id = $1 \
         AND (title, body, waits) IS DISTINCT FROM \
         ($2, NULLIF(COALESCE($3, body), ''), COALESCE($5, waits))",
    )
    .bind(id)
    .bind(cut(title))
    .bind(body.map(cut))
    .bind(time::now())
    .bind(waits)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if changed > 0 {
        changes.updated("Notification", id);
    }
    Ok(())
}

/// Marks `user`'s notifications `ids` read because what they are about is
/// dealt with. One still held loses its hold, so [`release_due`] never
/// pushes it, counts it as an interruption or names it in a digest.
pub(crate) async fn retire(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    ids: &[Uuid],
) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "DELETE FROM notification_holds WHERE notification_id = ANY($1) AND user_id = $2 \
         AND released_at IS NULL",
    )
    .bind(ids)
    .bind(user)
    .execute(&mut *conn)
    .await?;
    let read: Vec<Uuid> = sqlx::query_scalar(
        "INSERT INTO notification_reads (notification_id, user_id, read_at) \
         SELECT id, $2, $3 FROM notifications WHERE id = ANY($1) ORDER BY id \
         ON CONFLICT DO NOTHING RETURNING notification_id",
    )
    .bind(ids)
    .bind(user)
    .bind(time::now())
    .fetch_all(&mut *conn)
    .await?;
    let mut changes = Changes::new(account);
    for id in read {
        changes.updated("Notification", id);
    }
    let _ = changes.save(conn).await?;
    Ok(())
}

/// Logs deleted notifications, each with its workspace, in the change feed.
pub(crate) async fn log_deleted(
    conn: &mut PgConnection,
    deleted: Vec<(Uuid, Uuid)>,
) -> Result<(), sqlx::Error> {
    let mut by_account: BTreeMap<Uuid, Vec<Uuid>> = BTreeMap::new();
    for (account, id) in deleted {
        by_account.entry(account).or_default().push(id);
    }
    for (account, ids) in by_account {
        let mut changes = Changes::new(account);
        for id in ids {
            changes.deleted("Notification", id);
        }
        // As in `logged`: notifications reach no webhook.
        let _ = changes.save(&mut *conn).await?;
    }
    Ok(())
}

/// Holds a new notification back from each member whose quiet hours or
/// digest it falls in ([`hold`]), and logs it in `changes`, so that a
/// client that syncs shows it without reloading, and queues its pushes.
/// No workflow watches notifications.
pub(crate) async fn logged(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    hold(conn, account, id).await?;
    let mut changes = Changes::new(account);
    changes.created("Notification", id);
    // A notification causes no webhook event and no provider push.
    let _ = changes.save(conn).await?;
    push::enqueue(conn, id, None).await
}

/// The notifications member `$2` of workspace `$1` sees, with their own
/// `read_at`. One held back from them is left out until it is released,
/// and is then dated from its release.
pub(crate) const VISIBLE: &str = "SELECT n.id, n.kind, n.title, n.body, n.path, n.data, \
     r.read_at, COALESCE(h.released_at, n.created_at) AS created_at \
     FROM notifications n LEFT JOIN notification_reads r \
     ON r.notification_id = n.id AND r.user_id = $2 \
     LEFT JOIN notification_holds h ON h.notification_id = n.id AND h.user_id = $2 \
     WHERE n.account_id = $1 AND (n.user_id IS NULL OR n.user_id = $2) \
     AND (h.notification_id IS NULL OR h.released_at IS NOT NULL)";

/// The rows of `from`, a query built on [`VISIBLE`], as [`json`] reads them:
/// with the changes a review waits for and whether the question about limited
/// access is unanswered.
fn with_waiting(from: &str) -> String {
    format!(
        "SELECT v.*, \
         ARRAY(SELECT a.id::text FROM workflows w JOIN ai_runs run ON run.workflow_id = w.id \
           JOIN ai_actions a ON a.ai_run_id = run.id \
           WHERE v.kind = '{review}' AND w.account_id = $1 \
           AND v.path = '/' || w.account_id || '/settings/ai?workflow=' || w.id \
           AND a.tool <> '{offer}' AND {waits} ORDER BY a.created_at, a.id) AS change_ids, \
         v.kind = 'workflow_limited' AND (EXISTS (SELECT 1 FROM workflow_clients c \
           WHERE c.access = 'told' AND c.workflow_id::text = v.data->>'workflow_id' \
           AND c.session_id::text = v.data->'client'->>'id') \
         OR EXISTS (SELECT 1 FROM workflow_integrations i \
           WHERE i.access = 'told' AND i.workflow_id::text = v.data->>'workflow_id' \
           AND i.provider = v.data->'integration'->>'provider')) AS unanswered \
         FROM ({from}) v",
        review = workflow_notices::REVIEW,
        offer = auto_offer::TOOL,
        waits = workflow_notices::waits_sql(),
    )
}

fn json(row: &PgRow, zone: Tz) -> Result<Notification, sqlx::Error> {
    let change_ids: Vec<String> = row.try_get("change_ids")?;
    Ok(Notification {
        waits: !change_ids.is_empty() || row.try_get("unanswered")?,
        change_ids,
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        kind: row.try_get("kind")?,
        title: row.try_get("title")?,
        body: row.try_get("body")?,
        path: row.try_get("path")?,
        data: row.try_get("data")?,
        read_at: row
            .try_get::<Option<NaiveDateTime>, _>("read_at")?
            .map(|t| time::json(t, zone)),
        created_at: time::json(row.try_get("created_at")?, zone),
    })
}

/// The 50 latest, unread first, then newest. An older one that is read but
/// still waits for the member is added: it stays until it is dealt with.
pub(crate) async fn list(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<Notification>, sqlx::Error> {
    // Only a workflow's latest review can wait; counting for all of them
    // would read every change once for each.
    let from = format!(
        "WITH shown AS ({VISIBLE}), \
         latest AS (SELECT id FROM shown ORDER BY read_at IS NULL DESC, created_at DESC LIMIT 50), \
         reviews AS (SELECT DISTINCT ON (path) id FROM shown WHERE kind = '{}' \
           ORDER BY path, created_at DESC) \
         SELECT s.*, s.id IN (SELECT id FROM latest) AS recent FROM shown s \
         WHERE s.id IN (SELECT id FROM latest) OR s.id IN (SELECT id FROM reviews) \
         OR s.kind = 'workflow_limited'",
        workflow_notices::REVIEW
    );
    sqlx::query(&format!(
        "SELECT * FROM ({}) l WHERE recent OR unanswered OR cardinality(change_ids) > 0 \
         ORDER BY read_at IS NULL DESC, created_at DESC",
        with_waiting(&from)
    ))
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| json(row, zone))
    .collect()
}

/// The visible ones of `ids`, each with its id, for the change feed.
pub(crate) async fn by_ids(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    zone: Tz,
    ids: &[Uuid],
) -> Result<Vec<(Uuid, Value)>, sqlx::Error> {
    sqlx::query(&with_waiting(&format!("{VISIBLE} AND n.id = ANY($3)")))
        .bind(account)
        .bind(user)
        .bind(ids)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(|row| Ok((row.try_get("id")?, serde_json::json!(json(row, zone)?))))
        .collect()
}

/// After the member chose the access of `starters` (clients' ids or a
/// provider's key) to `workflow`: the notifications that asked are done. Each
/// is logged, read before or not, since it waits no longer.
pub(crate) async fn answered(
    conn: &mut PgConnection,
    workflow: Uuid,
    starters: &[String],
) -> Result<(), sqlx::Error> {
    let asked: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "SELECT id, account_id, user_id FROM notifications \
         WHERE kind = 'workflow_limited' AND user_id IS NOT NULL AND data->>'workflow_id' = $1 \
         AND COALESCE(data->'client'->>'id', data->'integration'->>'provider') = ANY($2)",
    )
    .bind(workflow.to_string())
    .bind(starters)
    .fetch_all(&mut *conn)
    .await?;
    for (id, account, user) in asked {
        retire(conn, account, user, &[id]).await?;
        let mut changes = Changes::new(account);
        changes.updated("Notification", id);
        let _ = changes.save(&mut *conn).await?;
    }
    Ok(())
}

/// Marks `row` read or unread for `user`. The update is logged either way.
async fn set_read_at(
    conn: &mut PgConnection,
    changes: &mut Changes,
    row: &PgRow,
    user: Uuid,
    read_at: Option<NaiveDateTime>,
) -> Result<(), sqlx::Error> {
    let id: Uuid = row.try_get("id")?;
    changes.updated("Notification", id);
    if row.try_get::<Option<NaiveDateTime>, _>("read_at")? == read_at {
        return Ok(());
    }
    match read_at {
        Some(at) => {
            sqlx::query(
                "INSERT INTO notification_reads (notification_id, user_id, read_at) \
                 VALUES ($1, $2, $3) ON CONFLICT (notification_id, user_id) \
                 DO UPDATE SET read_at = EXCLUDED.read_at",
            )
            .bind(id)
            .bind(user)
            .bind(at)
            .execute(&mut *conn)
            .await?;
        }
        None => {
            sqlx::query(
                "DELETE FROM notification_reads WHERE notification_id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

async fn index(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Notification>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        list(&mut conn, ctx.account.id, ctx.user.id, ctx.zone).await?,
    ))
}

async fn find(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    id: Uuid,
) -> Result<Option<PgRow>, sqlx::Error> {
    sqlx::query(&with_waiting(&format!("{VISIBLE} AND n.id = $3")))
        .bind(account)
        .bind(user)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await
}

/// What a push of notification `id` tells `user`'s device, and when it
/// became visible to them. `None` when it should not alert them: it is gone,
/// held back, read or quietened, or of a kind that never alerts.
pub(crate) async fn alert(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    id: Uuid,
) -> Result<Option<(Value, NaiveDateTime)>, sqlx::Error> {
    let Some(row) = find(conn, account, user, id).await? else {
        return Ok(None);
    };
    let read = row
        .try_get::<Option<NaiveDateTime>, _>("read_at")?
        .is_some();
    let quiet = row
        .try_get::<Option<Value>, _>("data")?
        .is_some_and(|data| data["quiet"] == Value::Bool(true));
    if read || quiet || !ALERTED.contains(&row.try_get::<String, _>("kind")?.as_str()) {
        return Ok(None);
    }
    let payload = serde_json::json!({
        "id": id,
        "title": row.try_get::<String, _>("title")?,
        "body": row.try_get::<Option<String>, _>("body")?,
        "path": row.try_get::<Option<String>, _>("path")?,
    });
    Ok(Some((payload, row.try_get("created_at")?)))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct UpdateParams {
    /// Cast like a boolean column, so "0" and "false" count.
    read: Patch<Value>,
}

/// `PATCH` and `PUT /notifications/:id`: marks it read, or unread again
/// with `read: false`.
async fn update(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Notification>, ApiError> {
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.pool.begin().await?;
    let row = find(&mut tx, ctx.account.id, ctx.user.id, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    // `params.fetch(:read, true)`: a key sent as null reads as false.
    let read = params
        .parse::<UpdateParams>()?
        .read
        .sent()
        .is_none_or(|read| read.as_ref().and_then(params::boolean) == Some(true));
    let read_at = if read {
        Some(
            row.try_get::<Option<NaiveDateTime>, _>("read_at")?
                .unwrap_or_else(time::now),
        )
    } else {
        None
    };
    let mut changes = Changes::new(ctx.account.id);
    set_read_at(&mut tx, &mut changes, &row, ctx.user.id, read_at).await?;
    let events = changes.save(&mut tx).await?;
    let row = find(&mut tx, ctx.account.id, ctx.user.id, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let body = json(&row, ctx.zone)?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// `POST /notifications/read_all`: row by row, so each change reaches the
/// change feed.
async fn read_all(
    ctx: Ctx<NotificationsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Notification>>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let events = mark_read(&mut tx, ctx.account.id, ctx.user.id, None).await?;
    let body = list(&mut tx, ctx.account.id, ctx.user.id, ctx.zone).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(body))
}

/// Marks `user`'s unread notifications read: the one `id` names, or all of
/// them. Row by row, so each change reaches the change feed.
pub(crate) async fn mark_read(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    id: Option<Uuid>,
) -> Result<Events, ApiError> {
    let now = time::now();
    let unread = sqlx::query(&format!(
        "{VISIBLE} AND r.read_at IS NULL AND ($3::uuid IS NULL OR n.id = $3) ORDER BY n.id"
    ))
    .bind(account)
    .bind(user)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let mut changes = Changes::new(account);
    for row in &unread {
        set_read_at(conn, &mut changes, row, user, Some(now)).await?;
    }
    Ok(changes.save(conn).await?)
}

/// A member's quiet hours and digest, read in the workspace's zone.
pub(crate) struct Delivery {
    zone: Tz,
    /// From and until, local times; an end before the start is the next
    /// day's.
    quiet: Option<(NaiveTime, NaiveTime)>,
    digest: Option<NaiveTime>,
}

impl Delivery {
    /// From the workspace's preferences and the member's own.
    pub(crate) fn of(workspace: &Value, member: &Value) -> Self {
        let stored = preferences::merge(workspace, member);
        let on = |key| preferences::get(&stored, key) == Value::Bool(true);
        let clock = |key| {
            NaiveTime::parse_from_str(&preferences::text(&preferences::get(&stored, key)), "%H:%M")
                .ok()
        };
        let quiet = match (clock("quiet_start"), clock("quiet_end")) {
            (Some(from), Some(until)) if on("quiet_hours") && from != until => Some((from, until)),
            _ => None,
        };
        Self {
            zone: time::zone_of(&stored),
            quiet,
            digest: clock("digest_at").filter(|_| on("digest")),
        }
    }

    /// When a notification of `kind` made at `at` (UTC) reaches the member,
    /// in UTC: at the next digest when it waits for one, moved on to the
    /// end of quiet hours when that falls in them; `at` when nothing holds
    /// it.
    pub(crate) fn release_at(&self, at: NaiveDateTime, kind: &str) -> NaiveDateTime {
        self.release(at, kind).0
    }

    /// [`Self::release_at`], with the hold reason that names what moved
    /// it: `digest` when it waits for one, else `quiet`.
    fn release(&self, at: NaiveDateTime, kind: &str) -> (NaiveDateTime, &'static str) {
        let made = self.zone.from_utc_datetime(&at).naive_local();
        let mut local = made;
        let mut reason = QUIET;
        if let Some(digest) = self.digest.filter(|_| !URGENT.contains(&kind)) {
            local = made.date().and_time(digest);
            if local < made {
                local += TimeDelta::days(1);
            }
            reason = DIGEST;
        }
        if let Some(until) = self.quiet_end(local) {
            local = until;
        }
        if local == made {
            (at, reason)
        } else {
            (time::local(self.zone, local).max(at), reason)
        }
    }

    /// The end of the quiet hours `now` (UTC) falls in, in UTC, if it does.
    /// A hold for focus or a meeting that ended waits for it.
    fn quiet_until(&self, now: NaiveDateTime) -> Option<NaiveDateTime> {
        let local = self.zone.from_utc_datetime(&now).naive_local();
        self.quiet_end(local)
            .map(|end| time::local(self.zone, end).max(now))
    }

    /// The end of the quiet hours local time `at` falls in, if it does.
    fn quiet_end(&self, at: NaiveDateTime) -> Option<NaiveDateTime> {
        let (from, until) = self.quiet?;
        let clock = at.time();
        let day = at.date();
        if from < until {
            (from <= clock && clock < until).then(|| day.and_time(until))
        } else if clock >= from {
            Some((day + TimeDelta::days(1)).and_time(until))
        } else {
            (clock < until).then(|| day.and_time(until))
        }
    }
}

/// Why a member in `state` has notifications held back for as long as it
/// lasts: in a focus session or in a meeting.
fn busy_reason(state: presence::State) -> Option<&'static str> {
    match state {
        presence::State::InFocus => Some(FOCUS),
        presence::State::InMeeting => Some(MEETING),
        _ => None,
    }
}

/// How long a focus or meeting hold is expected to last, kept as its
/// `release_at`. Presence decides when it is released, not this.
const BUSY_ESTIMATE: TimeDelta = TimeDelta::minutes(30);

/// Holds notification `id` back from each member it is for who is in focus
/// or in a meeting, or whose quiet hours or digest it falls in. Reminders,
/// which are tied to a time, are not held for focus or a meeting.
/// [`release_due`] releases it.
pub(crate) async fn hold(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let row = sqlx::query("SELECT user_id, kind, created_at FROM notifications WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    let user: Option<Uuid> = row.try_get("user_id")?;
    let kind: String = row.try_get("kind")?;
    let at: NaiveDateTime = row.try_get("created_at")?;
    let workspace = preferences::of_account(conn, account).await?;
    let members = sqlx::query(
        "SELECT user_id, preferences FROM memberships \
         WHERE account_id = $1 AND ($2::uuid IS NULL OR user_id = $2)",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    for member in members {
        let user: Uuid = member.try_get("user_id")?;
        let busy = if URGENT.contains(&kind.as_str()) {
            None
        } else {
            busy_reason(presence::of(conn, account, user, at).await?.state)
        };
        let (release, reason) = match busy {
            Some(reason) => (at + BUSY_ESTIMATE, reason),
            None => Delivery::of(&workspace, &member.try_get("preferences")?).release(at, &kind),
        };
        if release > at {
            sqlx::query(
                "INSERT INTO notification_holds (notification_id, user_id, release_at, reason) \
                 VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            )
            .bind(id)
            .bind(user)
            .bind(release)
            .bind(reason)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

/// At most this many held notifications a run.
const RELEASE_BATCH: i64 = 2000;

/// Releases the held notifications whose time came, read again against
/// each member's preferences now, so that turning quiet hours or the
/// digest off releases what they held at the next run. When a member's
/// digest, or the end of their focus or meeting, releases two or more at
/// once, they are marked read for that member and one `digest`
/// notification names them. Runs with the reminders job, once a minute.
pub(crate) async fn release_due(pool: &sqlx::PgPool) -> Result<(), sqlx::Error> {
    let now = time::now();
    let mut tx = pool.begin().await?;
    let rows = sqlx::query(
        "SELECT h.notification_id, h.user_id, h.release_at, h.reason, n.account_id, n.kind, \
           n.title, \
           n.created_at, a.preferences AS workspace, m.preferences AS member \
         FROM notification_holds h JOIN notifications n ON n.id = h.notification_id \
         JOIN accounts a ON a.id = n.account_id \
         LEFT JOIN memberships m ON m.account_id = n.account_id AND m.user_id = h.user_id \
         WHERE h.released_at IS NULL \
         ORDER BY h.release_at, n.created_at LIMIT $1 \
         FOR UPDATE OF h SKIP LOCKED",
    )
    .bind(RELEASE_BATCH)
    .fetch_all(&mut *tx)
    .await?;
    let mut due: Vec<Due> = Vec::new();
    let mut states: HashMap<(Uuid, Uuid), presence::State> = HashMap::new();
    for row in &rows {
        let id: Uuid = row.try_get("notification_id")?;
        let user: Uuid = row.try_get("user_id")?;
        let Some(member) = row.try_get::<Option<Value>, _>("member")? else {
            // The member left.
            sqlx::query(
                "DELETE FROM notification_holds WHERE notification_id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(user)
            .execute(&mut *tx)
            .await?;
            continue;
        };
        let delivery = Delivery::of(&row.try_get("workspace")?, &member);
        let kind: String = row.try_get("kind")?;
        let account: Uuid = row.try_get("account_id")?;
        let held_until: NaiveDateTime = row.try_get("release_at")?;
        let reason: String = row.try_get("reason")?;
        let for_busy = reason == FOCUS || reason == MEETING;
        // Held for focus or a meeting: kept while the member is in either,
        // then released at once, or at the end of quiet hours that began
        // meanwhile. The digest time isn't waited for: they come out as a
        // digest of their own.
        let release = if for_busy {
            let state = match states.get(&(account, user)) {
                Some(state) => *state,
                None => {
                    let state = presence::of(&mut tx, account, user, now).await?.state;
                    states.insert((account, user), state);
                    state
                }
            };
            if busy_reason(state).is_none() {
                delivery.quiet_until(now).unwrap_or(now)
            } else if held_until > now {
                held_until
            } else {
                now + BUSY_ESTIMATE
            }
        } else {
            delivery.release_at(row.try_get("created_at")?, &kind)
        };
        if release > now {
            if release != held_until {
                sqlx::query(
                    "UPDATE notification_holds SET release_at = $3 \
                     WHERE notification_id = $1 AND user_id = $2",
                )
                .bind(id)
                .bind(user)
                .bind(release)
                .execute(&mut *tx)
                .await?;
            }
            continue;
        }
        due.push(Due {
            id,
            account,
            user,
            bundled: for_busy || (delivery.digest.is_some() && !URGENT.contains(&kind.as_str())),
            interrupting: INTERRUPTING.contains(&kind.as_str()),
            title: row.try_get("title")?,
        });
    }
    // A stable sort keeps each member's in the order they were made.
    due.sort_by_key(|d| (d.account, d.user));
    for group in due.chunk_by(|a, b| (a.account, a.user) == (b.account, b.user)) {
        let (account, user) = (group[0].account, group[0].user);
        let bundled: Vec<&Due> = group.iter().filter(|d| d.bundled).collect();
        let digest = bundled.len() >= 2;
        let mut changes = Changes::new(account);
        for d in group {
            sqlx::query(
                "UPDATE notification_holds SET released_at = $3 \
                 WHERE notification_id = $1 AND user_id = $2",
            )
            .bind(d.id)
            .bind(user)
            .bind(now)
            .execute(&mut *tx)
            .await?;
            if digest && d.bundled {
                sqlx::query(
                    "INSERT INTO notification_reads (notification_id, user_id, read_at) \
                     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
                )
                .bind(d.id)
                .bind(user)
                .bind(now)
                .execute(&mut *tx)
                .await?;
            } else {
                if d.interrupting {
                    interrupt(&mut tx, account, user, d.id).await?;
                }
                push::enqueue(&mut tx, d.id, Some(user)).await?;
            }
            changes.created("Notification", d.id);
        }
        if digest {
            let (title, body) = digest_text(bundled.iter().map(|d| d.title.as_str()));
            // Inserted without `logged`: the digest is never held itself.
            let id: Uuid = sqlx::query_scalar(
                "INSERT INTO notifications (account_id, user_id, kind, title, body, path, \
                 created_at, updated_at) VALUES ($1, $2, $3, $4, $5, NULL, $6, $6) RETURNING id",
            )
            .bind(account)
            .bind(user)
            .bind(DIGEST)
            .bind(cut(&title))
            .bind(cut(&body))
            .bind(now)
            .fetch_one(&mut *tx)
            .await?;
            push::enqueue(&mut tx, id, Some(user)).await?;
            changes.created("Notification", id);
        }
        let _ = changes.save(&mut tx).await?;
    }
    let released: Vec<Uuid> = due.iter().map(|d| d.id).collect();
    workflow_notices::released(&mut tx, &released).await?;
    sqlx::query("DELETE FROM interruptions WHERE created_at < $1")
        .bind(now - TimeDelta::days(INTERRUPTIONS_KEPT_DAYS))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Why notifications made for `user` since `since` were kept from them,
/// with how many, in this order: held for quiet hours, the digest, focus or
/// a meeting, released or not, and quietened by the interruption budget
/// (`data.quiet`, [`interrupt`]). Reasons with none are left out.
pub(crate) async fn held_since(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    since: NaiveDateTime,
) -> Result<Vec<(String, i64)>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT reason, count FROM (\
           SELECT h.reason, COUNT(*) AS count FROM notification_holds h \
           JOIN notifications n ON n.id = h.notification_id \
           WHERE n.account_id = $1 AND h.user_id = $2 AND n.created_at >= $3 GROUP BY h.reason \
           UNION ALL \
           SELECT 'budget', COUNT(*) FROM notifications n \
           WHERE n.account_id = $1 AND n.user_id = $2 AND n.created_at >= $3 \
           AND n.kind <> 'task_reminder' \
           AND n.data @> '{\"quiet\": true}'::jsonb) held WHERE count > 0",
    )
    .bind(account)
    .bind(user)
    .bind(since)
    .fetch_all(&mut *conn)
    .await?;
    let mut held: Vec<(String, i64)> = rows
        .iter()
        .map(|r| Ok((r.try_get("reason")?, r.try_get("count")?)))
        .collect::<Result<_, sqlx::Error>>()?;
    held.sort_by_key(|(reason, _)| {
        HOLD_REASONS
            .iter()
            .position(|r| r == reason)
            .unwrap_or(HOLD_REASONS.len())
    });
    Ok(held)
}

/// Every hold reason, in the order `GET /presence/away` lists them.
pub(crate) const HOLD_REASONS: &[&str] = &[QUIET, DIGEST, FOCUS, MEETING, "budget"];

/// A hold's reason while the member is in a focus session or a meeting.
pub(crate) const FOCUS: &str = "focus";
pub(crate) const MEETING: &str = "meeting";

/// A held notification whose time came.
struct Due {
    id: Uuid,
    account: Uuid,
    user: Uuid,
    /// Whether the member's digest waited for it.
    bundled: bool,
    /// Whether it takes one of the member's interruptions ([`INTERRUPTING`]).
    interrupting: bool,
    title: String,
}

/// A digest's title and body: how many it bundles, and their titles.
fn digest_text<'a>(titles: impl ExactSizeIterator<Item = &'a str>) -> (String, String) {
    let count = titles.len();
    let body = titles.collect::<Vec<_>>().join(" · ");
    (format!("Digest · {count} notifications"), body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    /// When a notification made at local time `made` in `zone` reaches a
    /// member with preferences `member`, as a local time.
    fn reaches(zone: &str, member: Value, made: &str, kind: &str) -> String {
        let delivery = Delivery::of(&json!({ "timezone": zone }), &member);
        let utc = time::local(time::zone(zone), at(made));
        let release = delivery.release_at(utc, kind);
        time::zone(zone)
            .from_utc_datetime(&release)
            .naive_local()
            .format("%Y-%m-%d %H:%M")
            .to_string()
    }

    const OTHER: &str = MEMBER_JOINED;

    #[test]
    fn quiet_hours_hold_a_notification_until_they_end_in_the_workspace_zone() {
        let night = json!({ "quiet_hours": true, "quiet_start": "22:00", "quiet_end": "07:00" });
        let lunch = json!({ "quiet_hours": true, "quiet_start": "13:00", "quiet_end": "14:00" });
        let cases = [
            (&night, "2026-12-18 23:30", "2026-12-19 07:00"),
            (&night, "2026-12-18 03:00", "2026-12-18 07:00"),
            (&night, "2026-12-18 22:00", "2026-12-19 07:00"),
            (&night, "2026-12-18 07:00", "2026-12-18 07:00"),
            (&night, "2026-12-18 12:00", "2026-12-18 12:00"),
            (&lunch, "2026-12-18 13:30", "2026-12-18 14:00"),
            (&lunch, "2026-12-18 14:00", "2026-12-18 14:00"),
        ];
        for (member, made, expected) in cases {
            assert_eq!(
                reaches("Australia/Sydney", member.clone(), made, OTHER),
                expected,
                "{made}"
            );
        }
        // Reminders are held too: quiet means quiet.
        assert_eq!(
            reaches(
                "Australia/Sydney",
                night.clone(),
                "2026-12-18 23:30",
                TASK_REMINDER
            ),
            "2026-12-19 07:00"
        );
    }

    #[test]
    fn quiet_hours_and_digest_are_the_members_own_and_off_unless_turned_on() {
        let made = "2026-12-18 23:30";
        // Off by default, with a start equal to the end, or set on the
        // workspace rather than the member.
        assert_eq!(reaches("UTC", json!({}), made, OTHER), made);
        let empty = json!({ "quiet_hours": true, "quiet_start": "22:00", "quiet_end": "22:00" });
        assert_eq!(reaches("UTC", empty, made, OTHER), made);
        let workspace = json!({ "timezone": "UTC", "quiet_hours": true, "digest": true });
        let delivery = Delivery::of(&workspace, &json!({}));
        assert_eq!(delivery.release_at(at(made), OTHER), at(made));
    }

    #[test]
    fn a_digest_holds_what_is_not_urgent_until_the_next_digest_time() {
        let digest = json!({ "digest": true, "digest_at": "08:00" });
        let zone = "Australia/Sydney";
        assert_eq!(
            reaches(zone, digest.clone(), "2026-12-18 09:00", OTHER),
            "2026-12-19 08:00"
        );
        assert_eq!(
            reaches(zone, digest.clone(), "2026-12-18 07:00", OTHER),
            "2026-12-18 08:00"
        );
        for kind in [TASK_REMINDER, EVENT_REMINDER] {
            assert_eq!(
                reaches(zone, digest.clone(), "2026-12-18 09:00", kind),
                "2026-12-18 09:00"
            );
        }
        // A digest time inside quiet hours waits for their end.
        let both = json!({ "digest": true, "digest_at": "06:00",
            "quiet_hours": true, "quiet_start": "22:00", "quiet_end": "07:00" });
        assert_eq!(
            reaches(zone, both, "2026-12-18 12:00", OTHER),
            "2026-12-19 07:00"
        );
    }

    #[test]
    fn a_hold_is_named_for_the_digest_when_it_waits_for_one_else_for_quiet_hours() {
        let zone = json!({ "timezone": "Australia/Sydney" });
        let reason = |member: Value, made: &str, kind: &str| {
            let utc = time::local(time::zone("Australia/Sydney"), at(made));
            Delivery::of(&zone, &member).release(utc, kind).1
        };
        let night = json!({ "quiet_hours": true, "quiet_start": "22:00", "quiet_end": "07:00" });
        let both = json!({ "digest": true, "digest_at": "06:00",
            "quiet_hours": true, "quiet_start": "22:00", "quiet_end": "07:00" });
        assert_eq!(reason(night, "2026-12-18 23:30", OTHER), QUIET);
        assert_eq!(reason(both.clone(), "2026-12-18 12:00", OTHER), DIGEST);
        // A reminder skips the digest, so only quiet hours hold it.
        assert_eq!(reason(both, "2026-12-18 23:30", TASK_REMINDER), QUIET);
    }

    #[test]
    fn a_hold_for_focus_that_ended_waits_only_for_quiet_hours() {
        let zone = time::zone("Australia/Sydney");
        let member = json!({ "digest": true, "digest_at": "18:00",
            "quiet_hours": true, "quiet_start": "22:00", "quiet_end": "07:00" });
        let delivery = Delivery::of(&json!({ "timezone": "Australia/Sydney" }), &member);
        let until = |ended: &str| {
            delivery
                .quiet_until(time::local(zone, at(ended)))
                .map(|end| zone.from_utc_datetime(&end).naive_local())
        };
        // Focus ran past the 18:00 digest: out now, not at tomorrow's.
        assert_eq!(until("2026-12-18 19:00"), None);
        // Focus ended in quiet hours that began meanwhile: out at their end.
        assert_eq!(until("2026-12-18 22:30"), Some(at("2026-12-19 07:00")));
    }

    #[test]
    fn hold_times_follow_daylight_saving_changes() {
        // London springs forward on 29 March 2026: 08:00 that day is 07:00
        // UTC, 22 hours after 09:00 GMT the day before.
        let digest = json!({ "digest": true, "digest_at": "08:00" });
        let delivery = Delivery::of(&json!({ "timezone": "Europe/London" }), &digest);
        assert_eq!(
            delivery.release_at(at("2026-03-28 09:00"), OTHER),
            at("2026-03-29 07:00")
        );
        // Sydney skips 02:00 to 03:00 on 4 October 2026: a quiet end of
        // 02:30 is read an hour later, 03:30 AEDT. Made at 01:30 AEST.
        let quiet = json!({ "quiet_hours": true, "quiet_start": "01:00", "quiet_end": "02:30" });
        let delivery = Delivery::of(&json!({ "timezone": "Australia/Sydney" }), &quiet);
        assert_eq!(
            delivery.release_at(at("2026-10-03 15:30"), OTHER),
            at("2026-10-03 16:30")
        );
        // Sydney repeats 02:00 to 03:00 on 5 April 2026: the first 02:30,
        // still AEDT, ends quiet hours. Made at 01:30 AEDT.
        assert_eq!(
            delivery.release_at(at("2026-04-04 14:30"), OTHER),
            at("2026-04-04 15:30")
        );
    }

    #[test]
    fn a_digest_names_how_many_it_bundles_and_their_titles() {
        let (title, body) = digest_text(["Updated People to 1.2", "Lee joined"].into_iter());
        assert_eq!(title, "Digest · 2 notifications");
        assert_eq!(body, "Updated People to 1.2 · Lee joined");
    }
}
