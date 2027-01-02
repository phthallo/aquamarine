//! Edit etiquette (G11): an agent never writes to a record someone has open
//! on screen, that a person edited in the last few minutes, or that another
//! run is writing. Such a write is held (`ai_actions.agent_pending`) and the
//! `HELD_DUE` job saves it once the record is idle. If the record changed
//! while it waited, it stays as a proposal for the member instead.
//!
//! Only writes a run saves without asking are held: a change the member
//! accepts is their own choice. A record on screen is never written, so a
//! write never lands above the viewport.
use chrono::{NaiveDateTime, TimeDelta};
use serde_json::Value;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::actions::{self, ActionStatus};
use super::workspace::versions::{Overwrite, VERSION};
use super::{agent, executor, moved_dates, note_edits};
use crate::queue::Failure;
use crate::routes::goal_keeper;
use crate::routes::tasks::Ws;
use crate::time;

/// How long a report that a record is on screen lasts; the app renews it
/// while the member uses the record.
pub(crate) const VIEW_LEASE: TimeDelta = TimeDelta::seconds(90);
/// A record a person edited this recently is still in use.
pub(crate) const EDITED_WITHIN: TimeDelta = TimeDelta::minutes(5);
/// How long a run keeps a record after writing it, at most: the lock ends
/// sooner, as soon as its run is no longer running (`HOLDER_DONE`).
pub(crate) const LOCK_LEASE: TimeDelta = TimeDelta::seconds(60);
/// A lock whose run has finished, failed or been stopped holds nothing. Read
/// here rather than released by each way a run ends.
const HOLDER_DONE: &str = "NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.id = record_locks.holder AND r.status = 'running')";
/// A write held this long becomes a proposal.
const HELD_AT_MOST: TimeDelta = TimeDelta::hours(24);
/// Held writes the job looks at each minute.
const BATCH: i64 = 100;

/// The record an agent's write changes in place: a change to an existing
/// note, task or event. Writes that make new records never move text
/// anyone is reading, so they are not held.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Target {
    pub(crate) record_type: &'static str,
    pub(crate) id: Uuid,
}

pub(crate) fn target(tool: &str, arguments: &Value) -> Option<Target> {
    let record_type = match tool {
        "notes_update"
        | "notes_append"
        | "notes_upsert"
        | "notes_replace_section"
        | "notes_replace_line"
        | "notes_insert_after"
        | "notes_merge"
        | "notes_add_card"
        | "notes_edit_canvas"
        | "notes_add_results"
        | "notes_move" => "Page",
        "tasks_update" | "tasks_complete" | "tasks_reopen" | "tasks_pause" | "tasks_resume"
        | "tasks_unschedule" | "tasks_merge" => "Task",
        "events_update" => "CalendarEvent",
        _ => return None,
    };
    let id = Uuid::parse_str(arguments.get("id")?.as_str()?).ok()?;
    Some(Target { record_type, id })
}

/// Why a record is in use.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Busy {
    Open,
    Edited,
    Locked,
}

impl Busy {
    fn reason(self) -> &'static str {
        match self {
            Self::Open => "It is saved once nobody has the record open.",
            Self::Edited => "It is saved once the record has gone 5 minutes without an edit.",
            Self::Locked => "It is saved once another run has finished with the record.",
        }
    }
}

/// Whether `t` is in use at `now` for the run `holder`.
async fn busy(
    conn: &mut PgConnection,
    account: Uuid,
    holder: Uuid,
    t: Target,
    now: NaiveDateTime,
) -> Result<Option<Busy>, sqlx::Error> {
    let sql = format!(
        "SELECT \
         EXISTS (SELECT 1 FROM record_views WHERE account_id = $1 AND record_type = $2 \
         AND record_id = $3 AND expires_at > $5) AS open, \
         EXISTS (SELECT 1 FROM changes WHERE account_id = $1 AND record_type = $2 \
         AND record_id = $3 AND origin IS NULL AND client IS NULL AND writer_id IS NOT NULL \
         AND writer_scopes IS NULL AND created_at > $6) AS edited, \
         EXISTS (SELECT 1 FROM record_locks WHERE account_id = $1 AND record_type = $2 \
         AND record_id = $3 AND holder <> $4 AND expires_at > $5 AND NOT {HOLDER_DONE}) AS locked"
    );
    let row = sqlx::query(&sql)
        .bind(account)
        .bind(t.record_type)
        .bind(t.id)
        .bind(holder)
        .bind(now)
        .bind(now - EDITED_WITHIN)
        .fetch_one(&mut *conn)
        .await?;
    Ok(if row.try_get("open")? {
        Some(Busy::Open)
    } else if row.try_get("edited")? {
        Some(Busy::Edited)
    } else if row.try_get("locked")? {
        Some(Busy::Locked)
    } else {
        None
    })
}

/// Takes `t` for `holder` for `LOCK_LEASE`; false when another run has it.
async fn lock(
    conn: &mut PgConnection,
    account: Uuid,
    holder: Uuid,
    t: Target,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let sql = format!(
        "INSERT INTO record_locks (account_id, record_type, record_id, holder, expires_at) \
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (account_id, record_type, record_id) \
         DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at \
         WHERE record_locks.holder = EXCLUDED.holder OR record_locks.expires_at <= $6 \
         OR {HOLDER_DONE}"
    );
    let taken = sqlx::query(&sql)
        .bind(account)
        .bind(t.record_type)
        .bind(t.id)
        .bind(holder)
        .bind(now + LOCK_LEASE)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    Ok(taken.rows_affected() == 1)
}

struct Held {
    account: Uuid,
    user: Uuid,
    holder: Uuid,
    target: Option<Target>,
    /// Of a run that edits the note for the member (`note_edits.rs`).
    edits: bool,
    /// The member stopped that run.
    stopped: bool,
}

async fn load(conn: &mut PgConnection, action: Uuid) -> Result<Option<Held>, sqlx::Error> {
    let Some(row) = sqlx::query(&format!(
        "SELECT a.account_id, a.user_id, COALESCE(a.ai_run_id, a.id) AS holder, a.tool, \
         a.arguments, a.margin_only AND {} AS edits, \
         (r.status = 'cancelled') IS TRUE AS stopped \
         FROM ai_actions a LEFT JOIN ai_runs r ON r.id = a.ai_run_id WHERE a.id = $1",
        note_edits::EDITS
    ))
    .bind(action)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(None);
    };
    let tool: String = row.try_get("tool")?;
    let arguments: Value = row.try_get("arguments")?;
    Ok(Some(Held {
        account: row.try_get("account_id")?,
        user: row.try_get("user_id")?,
        holder: row.try_get("holder")?,
        target: target(&tool, &arguments),
        edits: row.try_get("edits")?,
        stopped: row.try_get("stopped")?,
    }))
}

/// Before a run saves `action` without asking: `None` to go ahead, with the
/// record now locked for the run; or why it waits, with the change held.
pub(crate) async fn hold(
    conn: &mut PgConnection,
    action: Uuid,
) -> Result<Option<&'static str>, sqlx::Error> {
    let Some(Held {
        account,
        holder,
        target: Some(t),
        ..
    }) = load(conn, action).await?
    else {
        return Ok(None);
    };
    let now = time::now();
    let why = match busy(conn, account, holder, t, now).await? {
        Some(why) => Some(why),
        None if !lock(conn, account, holder, t, now).await? => Some(Busy::Locked),
        None => None,
    };
    if let Some(why) = why {
        sqlx::query("UPDATE ai_actions SET agent_pending = $2 WHERE id = $1")
            .bind(action)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        return Ok(Some(why.reason()));
    }
    Ok(None)
}

/// Lets go of a held change, which then waits for the member as a proposal.
async fn release(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE ai_actions SET agent_pending = NULL WHERE id = $1")
        .bind(action)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The `HELD_DUE` job, once a minute: saves each held change whose record
/// is idle, and turns into a proposal one whose record changed meanwhile or
/// that waited too long.
pub(crate) async fn save_held(pool: &PgPool) -> Result<(), Failure> {
    let held: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, agent_pending FROM ai_actions WHERE agent_pending IS NOT NULL \
         AND status = 'proposed' ORDER BY agent_pending, created_at LIMIT $1",
    )
    .bind(BATCH)
    .fetch_all(pool)
    .await?;
    for (id, since) in held {
        save_one(pool, id, since).await?;
    }
    // A change decided some other way keeps no hold.
    sqlx::query(
        "UPDATE ai_actions SET agent_pending = NULL WHERE agent_pending IS NOT NULL \
         AND status <> 'proposed'",
    )
    .execute(pool)
    .await?;
    sqlx::query(&format!(
        "DELETE FROM record_locks WHERE expires_at <= $1 OR {HOLDER_DONE}"
    ))
    .bind(time::now())
    .execute(pool)
    .await?;
    sqlx::query("DELETE FROM record_views WHERE expires_at <= $1")
        .bind(time::now())
        .execute(pool)
        .await?;
    Ok(())
}

/// Saves the held change `id`, or lets go of it, unless its record is in use.
/// A line an agent edits for the member is their own wish, so it doesn't wait
/// for the note to be idle, only for the member to close it.
pub(super) async fn save_one(pool: &PgPool, id: Uuid, since: NaiveDateTime) -> Result<(), Failure> {
    let mut tx = pool.begin().await?;
    let Some(Held {
        account,
        user,
        holder,
        target,
        edits,
        stopped,
    }) = load(&mut tx, id).await?
    else {
        return Ok(());
    };
    let row = actions::locked(&mut tx, user, account, &id.to_string()).await?;
    if row.status != ActionStatus::Proposed {
        return Ok(());
    }
    if edits && stopped {
        note_edits::drop_held(&mut tx, id).await?;
        tx.commit().await?;
        return Ok(());
    }
    let Some(t) = target else {
        release(&mut tx, id).await?;
        tx.commit().await?;
        return Ok(());
    };
    let now = time::now();
    // Agents' own saves meanwhile, such as an earlier held change of the
    // same run, don't count: the lock keeps two runs apart.
    let changed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM changes WHERE account_id = $1 AND record_type = $2 \
         AND record_id = $3 AND created_at > $4 AND origin IS DISTINCT FROM 'agent')",
    )
    .bind(account)
    .bind(t.record_type)
    .bind(t.id)
    .bind(since)
    .fetch_one(&mut *tx)
    .await?;
    if (changed && !edits) || now - since > HELD_AT_MOST {
        release(&mut tx, id).await?;
        tx.commit().await?;
        return Ok(());
    }
    let in_use = match edits {
        true => note_edits::open(&mut tx, account, user, t.id).await?,
        false => busy(&mut tx, account, holder, t, now).await?.is_some(),
    };
    if in_use || !lock(&mut tx, account, holder, t, now).await? {
        return Ok(());
    }
    release(&mut tx, id).await?;
    let workspace = agent::account(&mut tx, account).await?;
    let ws = Ws::new(&workspace, time::zone_of(&workspace.preferences));
    // A fixed step names no version: the member chose its arguments.
    let overwrite = if row.arguments.get(VERSION).is_some() {
        Overwrite::Checked {
            shows: false,
            fitted: true,
        }
    } else {
        Overwrite::Unchecked
    };
    match executor::apply_now(&mut tx, &row, &ws, overwrite).await {
        Ok((_, Some(failed))) if failed.outdated => {
            tx.rollback().await?;
            release_alone(pool, id).await?;
        }
        Ok((events, _)) => {
            goal_keeper::saved_itself(&mut tx, id).await?;
            tx.commit().await?;
            events.send(pool);
            if let Some(run) = row.ai_run_id.filter(|_| row.tool == "events_update") {
                moved_dates::join_saved(pool, &ws, run).await;
            }
        }
        // Refused here, it waits for the member, who sees why on accepting.
        Err(executor::Failure::Refused(_)) => {
            tx.rollback().await?;
            release_alone(pool, id).await?;
        }
        Err(executor::Failure::Api(error)) if error.status().is_client_error() => {
            tx.rollback().await?;
            release_alone(pool, id).await?;
        }
        Err(executor::Failure::Api(error)) => return Err(error.into()),
    }
    Ok(())
}

async fn release_alone(pool: &PgPool, id: Uuid) -> Result<(), sqlx::Error> {
    let mut conn = pool.acquire().await?;
    release(&mut conn, id).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn writes_in_place_name_their_record() {
        let id = Uuid::new_v4();
        let args = json!({ "id": id.to_string(), "content": "More" });
        assert_eq!(
            target("notes_append", &args),
            Some(Target {
                record_type: "Page",
                id
            })
        );
        assert_eq!(
            target("tasks_complete", &args).map(|t| t.record_type),
            Some("Task")
        );
        assert_eq!(
            target("events_update", &args).map(|t| t.record_type),
            Some("CalendarEvent")
        );
    }

    #[test]
    fn new_records_and_unnamed_records_are_not_held() {
        let id = Uuid::new_v4().to_string();
        assert_eq!(target("notes_create", &json!({ "id": id })), None);
        assert_eq!(
            target("tasks_create", &json!({ "title": "Call Sam" })),
            None
        );
        // A daily note named by its date is found when the change is saved.
        assert_eq!(
            target("notes_append", &json!({ "date": "2026-12-19" })),
            None
        );
        assert_eq!(target("notes_append", &json!({ "id": "not-an-id" })), None);
    }
}
