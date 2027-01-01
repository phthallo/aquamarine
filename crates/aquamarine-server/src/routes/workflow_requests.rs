//! Runs of workflows that their owner asked for and that have not started
//! (`workflow_requests`). A request for a workflow that runs on a device
//! waits for one of the owner's devices to claim it, as a due start does,
//! and then for the server where it can do the run. One for a server
//! workflow waits only for the run before it to end. Like "Run now", a
//! request starts a paused workflow and ignores "Pause all background work"
//! and the clock conditions. One that has not started by its `start_by`
//! never does: it waits for its owner's Run in Needs you.
use chrono::{Days, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::ai::providers;
use super::members::AgentRun;
use super::workflows::{
    CLAIM_FOR, CLAIMABLE, MAX_START_FAILURES, MODEL_FREE, ON_DEVICE, Started,
    notify_first_fallback, save_not_started, start_requested,
};
use super::{client_ids, journal_runs};
use crate::{ApiError, time};

/// How long a request waits for a device before the server may take it.
const UNCLAIMED_FOR: TimeDelta = TimeDelta::minutes(2);
/// How long after it was asked a run may start, also past midnight.
const START_WITHIN: TimeDelta = TimeDelta::minutes(15);
/// The requests of one member that may wait at once, to start by themselves
/// and, counted apart, for the member's Run.
pub(super) const MAX_WAITING: i64 = 20;
/// The requests one job starts, and the late ones it ends. The rest are left
/// for the next minute.
const PER_JOB: i64 = 100;
const NOT_STARTED: &str = "This workflow could not be started 3 times in a row.";

/// Until when a run asked for at `asked` may start by itself: the end of
/// that day in the workspace's `zone`, or `START_WITHIN` later when that is
/// past it.
pub(super) fn start_by(asked: NaiveDateTime, zone: Tz) -> NaiveDateTime {
    let tomorrow = time::date_in(asked, zone) + Days::new(1);
    let day_ends = time::local(zone, tomorrow.and_time(chrono::NaiveTime::MIN));
    day_ends.max(asked + START_WITHIN)
}

/// Asks for the run `run` of the member's workflow, to start before
/// `start_by`, and answers the id of the run to look for: that of the request
/// which waited before, if there is one, which then has until the later of the
/// two times, and otherwise `run`, also when that run was already made. `None`
/// when `MAX_WAITING` of the member's wait already. The caller has checked
/// that the workflow is the member's own and no proposal.
pub(super) async fn add(
    conn: &mut PgConnection,
    (workflow, user): (Uuid, Uuid),
    run: Uuid,
    start_by: NaiveDateTime,
) -> Result<Option<Uuid>, sqlx::Error> {
    // Two at once would each count the others.
    client_ids::xact_lock(conn, &format!("workflow_requests:{user}")).await?;
    client_ids::xact_lock(conn, &run.to_string()).await?;
    if made_here(conn, workflow, run).await? == Some(true) {
        return Ok(Some(run));
    }
    let now = time::now();
    let before: Option<(Uuid, NaiveDateTime)> =
        sqlx::query_as("SELECT run_id, start_by FROM workflow_requests WHERE workflow_id = $1")
            .bind(workflow)
            .fetch_optional(&mut *conn)
            .await?;
    if let Some((earlier, until)) = before {
        if until > now {
            sqlx::query("UPDATE workflow_requests SET start_by = $2 WHERE run_id = $1")
                .bind(earlier)
                .bind(until.max(start_by))
                .execute(&mut *conn)
                .await?;
            return Ok(Some(earlier));
        }
        // Too late to start by itself, as `run_waiting` would find.
        leave_to_member(conn, earlier).await?;
    }
    let waiting: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM workflow_requests q JOIN workflows w ON w.id = q.workflow_id \
         WHERE w.user_id = $1",
    )
    .bind(user)
    .fetch_one(&mut *conn)
    .await?;
    if waiting >= MAX_WAITING {
        return Ok(None);
    }
    sqlx::query(
        "INSERT INTO workflow_requests (run_id, workflow_id, asked_at, start_by) \
         VALUES ($1, $2, $3, $4)",
    )
    .bind(run)
    .bind(workflow)
    .bind(now)
    .bind(start_by)
    .execute(&mut *conn)
    .await?;
    Ok(Some(run))
}

/// Whether the run `run` is one of the workflow's workspace; `None` when no
/// workspace has it.
async fn made_here(
    conn: &mut PgConnection,
    workflow: Uuid,
    run: Uuid,
) -> Result<Option<bool>, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT r.account_id = w.account_id FROM ai_runs r, workflows w \
         WHERE r.id = $1 AND w.id = $2",
    )
    .bind(run)
    .bind(workflow)
    .fetch_optional(&mut *conn)
    .await
}

/// Whether the request `q` of the workflow `w` can be claimed at `$3`.
fn claimable() -> String {
    format!("({ON_DEVICE} AND q.start_by > $3 AND {CLAIMABLE})")
}

/// Whether the server may start the request `q` of the workflow `w` at `$3`,
/// as far as the time and the claims go; see [`server_can`].
fn left_to_server() -> String {
    format!(
        "(q.start_by > $3 AND {CLAIMABLE} \
         AND (NOT {ON_DEVICE} OR q.asked_at <= $3 - make_interval(mins => {})))",
        UNCLAIMED_FOR.num_minutes()
    )
}

/// The member's workflows with a request that a device can claim, by id and
/// name, the one asked for first at the top.
pub(super) async fn waiting(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    now: NaiveDateTime,
) -> Result<Vec<(Uuid, String)>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT w.id, w.name FROM workflow_requests q JOIN workflows w ON w.id = q.workflow_id \
         WHERE w.account_id = $1 AND w.user_id = $2 AND {} ORDER BY q.asked_at, w.id",
        claimable()
    ))
    .bind(account)
    .bind(user)
    .bind(now)
    .fetch_all(&mut *conn)
    .await
}

/// Gives the workflow's request to the session for `CLAIM_FOR`, and answers
/// the id its run gets; `None` when there is none to give. The caller holds
/// the workflow's row, so that of two devices one gets it.
pub(super) async fn claim(
    conn: &mut PgConnection,
    workflow: Uuid,
    session: Uuid,
    now: NaiveDateTime,
) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar(&format!(
        "UPDATE workflow_requests q SET claimed_by = $2, claimed_until = $4 FROM workflows w \
         WHERE w.id = $1 AND q.workflow_id = w.id AND {} RETURNING q.run_id",
        claimable()
    ))
    .bind(workflow)
    .bind(session)
    .bind(now)
    .bind(now + CLAIM_FOR)
    .fetch_optional(&mut *conn)
    .await
}

/// The id of the run asked for, if the session holds the workflow's request:
/// the one for the run `sent`, or with no id sent whichever waits. Locks the
/// id until the transaction ends, so that the server, which takes the same
/// lock, waits and then finds the run made.
pub(super) async fn claimed(
    conn: &mut PgConnection,
    workflow: Uuid,
    sent: Option<Uuid>,
    session: Uuid,
    now: NaiveDateTime,
) -> Result<Option<Uuid>, sqlx::Error> {
    let held = async |conn: &mut PgConnection, run: Option<Uuid>| {
        sqlx::query_scalar::<_, Uuid>(
            "SELECT run_id FROM workflow_requests WHERE workflow_id = $1 \
             AND ($2::uuid IS NULL OR run_id = $2) \
             AND claimed_by = $3 AND claimed_until > $4 AND start_by > $4",
        )
        .bind(workflow)
        .bind(run)
        .bind(session)
        .bind(now)
        .fetch_optional(conn)
        .await
    };
    let Some(run) = held(conn, sent).await? else {
        return Ok(None);
    };
    client_ids::xact_lock(conn, &run.to_string()).await?;
    // The run may have been made while this waited for the lock.
    held(conn, Some(run)).await
}

/// Lets go of a claimed request whose run could not start because another
/// run of the workflow is going.
pub(super) async fn release(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE workflow_requests SET claimed_by = NULL, claimed_until = NULL WHERE run_id = $1",
    )
    .bind(run)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Deletes the request that the run `run` answers, if one asked for it.
pub(super) async fn answered(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM workflow_requests WHERE run_id = $1")
        .bind(run)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Deletes the member's request for the run `run`, which then never starts, and
/// answers whether it still waited. The lock has a start that is under way end
/// first, which takes the request with it.
pub(super) async fn withdraw(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    run: Uuid,
) -> Result<bool, sqlx::Error> {
    client_ids::xact_lock(conn, &run.to_string()).await?;
    let deleted = sqlx::query(
        "DELETE FROM workflow_requests q USING workflows w WHERE q.run_id = $1 \
         AND w.id = q.workflow_id AND w.account_id = $2 AND w.user_id = $3",
    )
    .bind(run)
    .bind(account)
    .bind(user)
    .execute(&mut *conn)
    .await?;
    Ok(deleted.rows_affected() > 0)
}

/// Ends each request that is too late, and starts each that is the server's
/// to start. One whose start fails is tried again the next minute; see
/// [`failed`].
pub(super) async fn run_waiting(pool: &PgPool, now: NaiveDateTime) -> Result<(), sqlx::Error> {
    let late: Vec<Uuid> = sqlx::query_scalar(
        "SELECT run_id FROM workflow_requests WHERE start_by <= $1 \
         ORDER BY start_by, run_id LIMIT $2",
    )
    .bind(now)
    .bind(PER_JOB)
    .fetch_all(pool)
    .await?;
    for run in late {
        if let Err(error) = end_late(pool, run).await {
            tracing::error!(%run, %error, "a run asked for too long ago could not be ended");
        }
    }
    let waiting: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT q.run_id FROM workflow_requests q JOIN workflows w ON w.id = q.workflow_id \
         WHERE {} ORDER BY q.left_at NULLS FIRST, q.asked_at, q.run_id LIMIT $2",
        left_to_server().replace("$3", "$1")
    ))
    .bind(now)
    .bind(PER_JOB)
    .fetch_all(pool)
    .await?;
    for run in waiting {
        start_waiting(pool, run, now).await;
    }
    Ok(())
}

/// Starts the run `run` when it was asked for and is the server's to start.
pub(super) async fn start_waiting(pool: &PgPool, run: Uuid, now: NaiveDateTime) {
    if let Err(error) = start_one(pool, run, now).await {
        let error = error.body();
        tracing::error!(%run, %error, "a run asked for could not be started");
        if let Err(error) = failed(pool, run, now).await {
            let error = error.body();
            tracing::error!(%run, %error, "the failed start could not be saved");
        }
    }
}

/// Locks the request's id, as `client_ids::made` does, and then its
/// workflow's row, as a device's claim does, until the transaction ends.
/// Answers the workflow and its workspace; `None` when the request is gone.
async fn hold(conn: &mut PgConnection, run: Uuid) -> Result<Option<(Uuid, Uuid)>, sqlx::Error> {
    client_ids::xact_lock(conn, &run.to_string()).await?;
    sqlx::query_as(
        "SELECT w.id, w.account_id FROM workflow_requests q JOIN workflows w \
         ON w.id = q.workflow_id WHERE q.run_id = $1 FOR UPDATE OF w",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await
}

async fn start_one(pool: &PgPool, run: Uuid, now: NaiveDateTime) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    let Some((workflow, account)) = hold(&mut tx, run).await? else {
        return Ok(());
    };
    if client_ids::made(&mut tx, "ai_runs", account, run).await? {
        answered(&mut tx, run).await?;
        tx.commit().await?;
        return Ok(());
    }
    // Read again under the locks: a device may have claimed it. An agent's
    // run never reads with a key copy (`begin`).
    let row = sqlx::query(&format!(
        "SELECT w.user_id, w.name, w.agent_id, {ON_DEVICE} AS on_device, \
         {MODEL_FREE} AS model_free, w.agent_id IS NULL AND EXISTS (SELECT 1 FROM workflow_keys k \
         WHERE k.workflow_id = w.id AND k.wrapped_key IS NOT NULL AND k.expires_at > $3) AS key_copy \
         FROM workflow_requests q JOIN workflows w ON w.id = q.workflow_id \
         WHERE q.run_id = $1 AND w.account_id = $2 AND {}",
        left_to_server()
    ))
    .bind(run)
    .bind(account)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        return Ok(());
    };
    let user: Uuid = row.try_get("user_id")?;
    let on_device: bool = row.try_get("on_device")?;
    let key_copy: bool = row.try_get("key_copy")?;
    let mut can = true;
    if on_device && !key_copy {
        let agent = row.try_get("agent_id")?;
        let model_free = row.try_get("model_free")?;
        can = server_can(&mut tx, (account, user), agent, model_free).await?;
    }
    let started = if can {
        start_requested(&mut tx, workflow, now, run).await?
    } else {
        None
    };
    match started {
        Some(Started::Run(_)) if on_device && key_copy => {
            let name: String = row.try_get("name")?;
            notify_first_fallback(&mut tx, account, user, workflow, &name).await?;
        }
        Some(Started::Run(_) | Started::Failed { .. }) => {}
        // Neither is a failed start, so the next one counts from 1.
        Some(Started::AlreadyRunning) => {
            sqlx::query("UPDATE workflow_requests SET failures = 0 WHERE run_id = $1")
                .bind(run)
                .execute(&mut *tx)
                .await?;
        }
        None => {
            sqlx::query(
                "UPDATE workflow_requests SET failures = 0, left_at = $2 WHERE run_id = $1",
            )
            .bind(run)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

/// Whether the server can do the run of a device workflow with no key copy:
/// the workspace keeps nothing end-to-end encrypted, as a member's own
/// workflow may read any of it, and the model is not one that only the
/// member's own device can call.
async fn server_can(
    conn: &mut PgConnection,
    (account, user): (Uuid, Uuid),
    agent: Option<Uuid>,
    model_free: bool,
) -> Result<bool, ApiError> {
    let sealed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM extension_installs i, \
         jsonb_each(i.encrypted_collections) c \
         WHERE i.account_id = $1 AND c.value <> 'null'::jsonb)",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    if sealed {
        return Ok(false);
    }
    if model_free {
        return Ok(true);
    }
    let agent = match agent {
        Some(id) => AgentRun::load(conn, account, user, id).await?,
        None => None,
    };
    let provider = match agent.and_then(|a| a.provider) {
        Some(id) => Some(id),
        None => providers::chosen(conn, user).await?,
    };
    // With no model at all the run is saved as failed, which tells the member.
    Ok(match provider {
        Some(id) => !providers::load(conn, id).await?.is_some_and(|p| p.local),
        None => true,
    })
}

/// Counts a start that failed. The `MAX_START_FAILURES`th in a row ends the
/// request with a failed run, so that its owner is told: left where it was,
/// it would fail the same way every minute.
async fn failed(pool: &PgPool, run: Uuid, now: NaiveDateTime) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    let Some((workflow, _)) = hold(&mut tx, run).await? else {
        return Ok(());
    };
    let failures: i32 = sqlx::query_scalar(
        "UPDATE workflow_requests SET failures = failures + 1 WHERE run_id = $1 \
         RETURNING failures",
    )
    .bind(run)
    .fetch_one(&mut *tx)
    .await?;
    if failures >= MAX_START_FAILURES {
        answered(&mut tx, run).await?;
        // Another workspace's run with the id is one way for every start to fail.
        let id = match made_here(&mut tx, workflow, run).await? {
            Some(true) => None,
            Some(false) => Some(Uuid::new_v4()),
            None => Some(run),
        };
        if let Some(id) = id {
            save_not_started(&mut tx, workflow, id, NOT_STARTED, now).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

async fn end_late(pool: &PgPool, run: Uuid) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    leave_to_member(&mut tx, run).await?;
    tx.commit().await
}

/// Leaves a run whose time to start has passed to the member's Run in Needs
/// you, unless it was made after all.
async fn leave_to_member(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    if let Some((workflow, _)) = hold(conn, run).await? {
        answered(conn, run).await?;
        if made_here(conn, workflow, run).await? != Some(true) {
            journal_runs::wait_for_member(conn, run, workflow).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_may_start_until_its_day_ends_where_the_workspace_is_or_for_15_minutes() {
        let utc = |text: &str| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        let sydney = chrono_tz::Australia::Sydney;
        // 09:00 on the 24th in Sydney, whose day ends at 13:00 UTC.
        let morning = start_by(utc("2026-12-23 22:00"), sydney);
        assert_eq!(morning, utc("2026-12-24 13:00"));
        // 23:50 there.
        let late = start_by(utc("2026-12-24 12:50"), sydney);
        assert_eq!(late, utc("2026-12-24 13:05"));
    }
}
