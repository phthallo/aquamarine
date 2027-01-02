//! Keeps a workflow's notifications true after they were sent.
//!
//! A `workflow_review` notification says that changes of the workflow wait in
//! Needs you, of all its runs, and is marked read when none does. The member
//! sees at most one unread per workflow; while a newer one is held back,
//! the one they see stays. A `workflow_auto` notification is marked read
//! once the workflow has left Auto, which undoing one of the changes it is
//! about also causes (`workflow_levels::step_down`). The newest review and
//! every `workflow_auto` one are also reworded once read, and stay read.
//!
//! [`settle`] recounts from the database, so it may run at any time and any
//! number of times. Triggers queue it (`queue_workflow_notices`) for every
//! write that can change its answer. It only updates rows: no push, no
//! interruption, and no held notification is released.
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::ai::auto_offer::{self, NOTICE};
use super::ai::change_titles::{self, Change};
use super::ai::moved_dates::{MOVES, SHOWN};
use super::ai::{agent, reviewer};
use super::notifications;
use super::workflows::path;
use crate::queue::{self, Failure, Job};
use crate::{jobs, time};

pub(crate) const REVIEW: &str = "workflow_review";
/// How long after a notification is sent its workflow is counted again. A
/// change decided just before the notification's transaction committed found
/// no notification to correct.
const RECOUNT_AFTER: TimeDelta = TimeDelta::seconds(3);

/// The proposed changes that wait for the member, by `ai_actions` row `a`.
/// Left out are those the app applies without asking, those only shown in a
/// note's margin or where they apply (a workflow on Suggest), and the sets
/// the Reviewer held back, and of a move the half that skips the date.
pub(crate) fn waits_sql() -> String {
    format!(
        "a.status = 'proposed' AND {SHOWN} AND NOT a.margin_only \
         AND (a.ai_run_id IS NOT NULL OR a.suggested) \
         AND NOT {} AND NOT {} \
         AND NOT EXISTS (SELECT 1 FROM ai_runs sr JOIN workflows sw ON sw.id = sr.workflow_id \
           WHERE sr.id = a.ai_run_id AND sw.suggest_only)",
        agent::auto_apply_sql(),
        reviewer::HELD_SQL
    )
}

/// What a workflow's review notification says.
pub(crate) struct Review {
    pub(crate) title: String,
    /// Up to three of the changes, those of the newest run first, then how
    /// many more wait.
    pub(crate) body: String,
}

/// The review notification of `workflow` as it should be now; `None` when
/// none of its changes waits. An offer of Auto is a question, not a change.
pub(crate) async fn review(
    conn: &mut PgConnection,
    workflow: Uuid,
) -> Result<Option<Review>, sqlx::Error> {
    let (name, preferences): (String, Value) = sqlx::query_as(
        "SELECT w.name, a.preferences FROM workflows w JOIN accounts a ON a.id = w.account_id \
         WHERE w.id = $1",
    )
    .bind(workflow)
    .fetch_one(&mut *conn)
    .await?;
    type Row = (
        Uuid,
        String,
        String,
        Value,
        bool,
        Option<String>,
        Option<Value>,
        i64,
    );
    let waiting: Vec<Row> = sqlx::query_as(&format!(
        "SELECT a.account_id, a.tool, a.summary, a.arguments, \
           a.remote_mcp_server_id IS NOT NULL OR a.tool LIKE '%\\_\\_%', s.name, {MOVES}, count(*) OVER () \
         FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         LEFT JOIN remote_mcp_servers s ON s.id = a.remote_mcp_server_id \
         WHERE r.workflow_id = $1 AND a.tool NOT IN {} AND {} \
         ORDER BY r.created_at DESC, r.id, a.created_at, a.id LIMIT 3",
        auto_offer::OFFERS_SQL,
        waits_sql()
    ))
    .bind(workflow)
    .fetch_all(&mut *conn)
    .await?;
    let Some((.., count)) = waiting.first() else {
        return Ok(None);
    };
    // `SENTENCES` in clients/app/src/notification_rows.ts reads this.
    let title = format!("{name} in Needs you");
    let mut changes = Vec::new();
    for (account, tool, summary, arguments, remote, server, moves, _) in &waiting {
        let change = Change {
            tool,
            summary,
            arguments,
            remote: *remote,
            server: server.as_deref(),
            moves: moves.as_ref(),
        };
        // Read on a later day too, so it doesn't say "today".
        changes.push(change_titles::title(conn, *account, &preferences, &change, false).await?);
    }
    let more = count - changes.len() as i64;
    if more > 0 {
        changes.push(format!("and {more} more"));
    }
    let body = changes.join(", ");
    Ok(Some(Review { title, body }))
}

/// After `workflow` got a notification, in the same transaction: its older
/// review notifications are done, and it is counted again once this commits.
///
/// This transaction already holds the change feed's lock, which every other
/// writer of these rows takes last. Waiting for one of them could deadlock,
/// so this gives up after a moment and leaves the work to the recount.
pub(crate) async fn sent(conn: &mut PgConnection, workflow: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SAVEPOINT workflow_notices")
        .execute(&mut *conn)
        .await?;
    sqlx::query("SET LOCAL lock_timeout = '200ms'")
        .execute(&mut *conn)
        .await?;
    // Rolling back also restores the timeout.
    let after = match settle(conn, workflow).await {
        Ok(()) => "SET LOCAL lock_timeout TO DEFAULT",
        Err(error) => {
            tracing::warn!(%workflow, %error, "a workflow's notifications are left to the recount");
            "ROLLBACK TO SAVEPOINT workflow_notices"
        }
    };
    sqlx::query(after).execute(&mut *conn).await?;
    sqlx::query("RELEASE SAVEPOINT workflow_notices")
        .execute(&mut *conn)
        .await?;
    let job = Job::new(
        jobs::WORKFLOW_NOTICES,
        json!({ "workflow": workflow.to_string() }),
    );
    queue::enqueue(conn, job.attempts(3).at(time::now() + RECOUNT_AFTER)).await
}

/// After the held `notifications` were released, in the same transaction:
/// their workflows are counted again, which marks read the older review
/// that stayed unread until now.
pub(crate) async fn released(
    conn: &mut PgConnection,
    notifications: &[Uuid],
) -> Result<(), sqlx::Error> {
    if notifications.is_empty() {
        return Ok(());
    }
    let workflows: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT w.id FROM notifications n JOIN workflows w \
         ON w.account_id = n.account_id \
         AND n.path = '/' || w.account_id || '/settings/ai?workflow=' || w.id \
         WHERE n.id = ANY($1) AND n.kind = 'workflow_review'",
    )
    .bind(notifications)
    .fetch_all(&mut *conn)
    .await?;
    for workflow in workflows {
        let job = Job::new(
            jobs::WORKFLOW_NOTICES,
            json!({ "workflow": workflow.to_string() }),
        );
        queue::enqueue(&mut *conn, job.attempts(3)).await?;
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Workflow {
    account_id: Uuid,
    user_id: Uuid,
    name: String,
    /// On Auto, and since when.
    auto_since: Option<NaiveDateTime>,
}

#[derive(sqlx::FromRow)]
struct Sent {
    id: Uuid,
    kind: String,
    title: String,
    created_at: NaiveDateTime,
    unread: bool,
    /// Held back from the member and not released yet.
    held: bool,
}

/// Makes the notifications of `workflow` say what is true now: marks read
/// those that are dealt with, and rewords the reviews left, the newest one
/// the member can see and all those about Auto, read or not. When the only
/// changes left are ones the count leaves out, a review keeps its words and
/// waits no longer, which is logged for the devices that show it.
pub(crate) async fn settle(conn: &mut PgConnection, workflow: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('workflow-notices:' || $1, 0))")
        .bind(workflow.to_string())
        .execute(&mut *conn)
        .await?;
    let found: Option<Workflow> = sqlx::query_as(
        "SELECT account_id, user_id, name, \
         CASE WHEN enabled AND saves THEN auto_since END AS auto_since \
         FROM workflows WHERE id = $1",
    )
    .bind(workflow)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(owner) = found else { return Ok(()) };
    let account = owner.account_id;
    let sent: Vec<Sent> = sqlx::query_as(
        "SELECT n.id, n.kind, n.title, n.created_at, \
         NOT EXISTS (SELECT 1 FROM notification_reads r \
           WHERE r.notification_id = n.id AND r.user_id = n.user_id) AS unread, \
         EXISTS (SELECT 1 FROM notification_holds h WHERE h.notification_id = n.id \
           AND h.user_id = n.user_id AND h.released_at IS NULL) AS held \
         FROM notifications n \
         WHERE n.path = $1 AND n.kind IN ('workflow_review', 'workflow_auto') \
         AND n.account_id = $2 AND n.user_id = $3 \
         ORDER BY n.created_at DESC, n.id DESC",
    )
    .bind(path(account, workflow))
    .bind(account)
    .bind(owner.user_id)
    .fetch_all(&mut *conn)
    .await?;
    let (autos, reviews): (Vec<Sent>, Vec<Sent>) = sent.into_iter().partition(|n| n.kind == NOTICE);
    let now = match reviews.is_empty() {
        true => None,
        false => review(conn, workflow).await?,
    };
    let left = match now {
        Some(_) => waiting(&reviews),
        None => Vec::new(),
    };
    let done: Vec<Uuid> = autos
        .iter()
        .filter(|n| owner.auto_since.is_none_or(|since| since > n.created_at))
        .chain(reviews.iter().filter(|n| !left.contains(&n.id)))
        .filter(|n| n.unread)
        .map(|n| n.id)
        .collect();
    // The holds first: `notifications::release_due` locks them before it
    // writes to a notification.
    notifications::retire(conn, account, owner.user_id, &done).await?;
    // Without a hold a retired one shows, so it may now be the newest shown.
    let shown = reviews
        .iter()
        .find(|n| !n.held || done.contains(&n.id))
        .map(|n| n.id);
    let waits = now.is_some();
    let now = match now {
        None if shown.is_some() && !any_proposed(conn, workflow).await? => {
            let since = reviews.iter().find(|n| shown == Some(n.id));
            let failed = match since {
                Some(review) => failed_since(conn, workflow, review.created_at).await?,
                None => 0,
            };
            let left = match failed {
                0 => "nothing left to review".to_string(),
                1 => "1 change that failed".to_string(),
                n => format!("{n} changes that failed"),
            };
            Some(Review {
                title: format!("{} has {left}", owner.name),
                body: String::new(),
            })
        }
        now => now,
    };
    for n in &reviews {
        if left.contains(&n.id) || shown == Some(n.id) {
            let (title, body) = match &now {
                Some(now) => (&now.title, Some(now.body.as_str())),
                None => (&n.title, None),
            };
            notifications::reword(conn, account, n.id, title, body, Some(waits)).await?;
        }
    }
    // Each is about a run of its own. One whose run was deleted stays, because
    // `auto_offer::first_auto_run` would tell of a first run again without it.
    for n in &autos {
        let (title, body) = auto_offer::first_auto_text(conn, workflow, &owner.name, n.id)
            .await?
            .unwrap_or_else(|| (n.title.clone(), String::new()));
        notifications::reword(conn, account, n.id, &title, Some(&body), None).await?;
    }
    Ok(())
}

/// Whether any change of `workflow` is still proposed, also one that
/// [`waits_sql`] leaves out, but not an offer of Auto.
async fn any_proposed(conn: &mut PgConnection, workflow: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE r.workflow_id = $1 AND a.tool NOT IN {} AND a.status = 'proposed')",
        auto_offer::OFFERS_SQL
    ))
    .bind(workflow)
    .fetch_one(conn)
    .await
}

/// How many changes of `workflow` the member accepted since a review was sent
/// `at` and could not be made. A run that failed has a notification of its own.
async fn failed_since(
    conn: &mut PgConnection,
    workflow: Uuid,
    at: NaiveDateTime,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(*) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE r.workflow_id = $1 AND r.status = 'done' AND a.status = 'failed' \
         AND a.updated_at >= $2",
    )
    .bind(workflow)
    .bind(at)
    .fetch_one(conn)
    .await
}

/// The unread ones of `reviews`, newest first, that stay unread while
/// changes wait: the newest that shows, and a newer one that is held, since
/// the member sees nothing of that one yet.
fn waiting(reviews: &[Sent]) -> Vec<Uuid> {
    let mut left = Vec::new();
    for n in reviews.iter().filter(|n| n.unread) {
        if !n.held {
            left.push(n.id);
            break;
        }
        if left.is_empty() {
            left.push(n.id);
        }
    }
    left
}

/// The `WORKFLOW_NOTICES` job: one workflow's notifications, or with no
/// `workflow` those of every workflow, and those left by deleted ones.
pub(crate) async fn perform(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    recount(pool, args)
        .await
        .map_err(|error| Failure::Retry(error.to_string()))
}

async fn recount(pool: &PgPool, args: &Value) -> Result<(), sqlx::Error> {
    let workflows = match args.get("workflow") {
        Some(id) => id
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok())
            .into_iter()
            .collect(),
        None => {
            forget_deleted(pool).await?;
            sqlx::query_scalar(
                "SELECT w.id FROM workflows w WHERE EXISTS (SELECT 1 FROM notifications n \
                 WHERE n.kind IN ('workflow_review', 'workflow_auto') \
                 AND n.path = '/' || w.account_id || '/settings/ai?workflow=' || w.id)",
            )
            .fetch_all(pool)
            .await?
        }
    };
    for workflow in workflows {
        let mut tx = pool.begin().await?;
        settle(&mut tx, workflow).await?;
        tx.commit().await?;
    }
    Ok(())
}

async fn forget_deleted(pool: &PgPool) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let gone: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "DELETE FROM notifications n WHERE n.kind IN ('workflow_review', 'workflow_auto') \
         AND n.path LIKE '%/settings/ai?workflow=%' \
         AND NOT EXISTS (SELECT 1 FROM workflows w WHERE w.account_id = n.account_id \
           AND n.path = '/' || w.account_id || '/settings/ai?workflow=' || w.id) \
         RETURNING n.account_id, n.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    notifications::log_deleted(&mut tx, gone).await?;
    tx.commit().await
}
