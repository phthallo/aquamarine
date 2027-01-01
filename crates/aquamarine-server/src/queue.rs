//! The background job queue that replaces Solid Queue: rows in
//! `queue_jobs`, claimed by a worker loop in the server process with
//! `FOR UPDATE SKIP LOCKED`, so more than one process can share a database.
//!
//! - A job that succeeds is deleted.
//! - A job that asks to be retried runs again after `retry_delay`, until it
//!   has used its attempts; then, or when it fails outright, it is marked
//!   failed and kept with its last error.
//! - A job that waits because a service asked for that runs again at that time.
//!   It uses no attempt.
//! - A worker beats its claims every 30 seconds. A claim with no beat for
//!   five minutes belongs to a process that died, so it is released to run
//!   again, or marked failed if that was its last attempt (Solid Queue
//!   fails it).
//! - On a graceful stop, running jobs get a few seconds, then their claims
//!   are released without using an attempt.
//!
//! Job arguments are ids and plain values, never secrets: they sit in the
//! table in clear text.
use std::collections::HashMap;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use chrono::{NaiveDateTime, TimeDelta, Timelike};
use serde_json::Value;
use sqlx::{PgConnection, PgPool, Row};
use tokio::sync::{Notify, Semaphore, watch};
use uuid::Uuid;

use crate::{jobs, recurring_watch, site, time};

/// Solid Queue's worker `threads: 3` (config/queue.yml).
const THREADS: usize = 3;
/// How many of them may look for a question about a member at once. Each hour
/// queues those together, and each waits for a model, so the rest is kept for
/// other jobs.
const LOOKS: i64 = 2;
/// The first wait of a worker that found no job. Each further one is twice as
/// long, up to `IDLE_POLL`: the longest a due job waits for a free worker.
const POLL: Duration = Duration::from_secs(1);
const IDLE_POLL: Duration = Duration::from_secs(5);
const HEARTBEAT: Duration = Duration::from_secs(30);
/// Solid Queue's `process_alive_threshold`.
const STALE: TimeDelta = TimeDelta::minutes(5);
const MAINTENANCE: Duration = Duration::from_secs(60);
const SCHEDULER: Duration = Duration::from_secs(10);
/// How long a graceful stop waits for running jobs. Docker kills a container
/// 10 seconds after it asked it to stop, and the claims are released before.
pub const STOP_GRACE: Duration = Duration::from_secs(8);

/// A future that is kept on the heap.
pub(crate) type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The future that `make` returns, on the heap. A debug build gives an
/// `async fn` a stack frame that holds several copies of every future it
/// awaits, and the frames of one job add up to more than a worker thread's
/// 2 MB. This function is never inlined, so its own copy of the future is off
/// the stack before the future runs.
#[inline(never)]
pub(crate) fn boxed<'a, F>(make: impl FnOnce() -> F) -> Boxed<'a, F::Output>
where
    F: Future + Send + 'a,
{
    Box::pin(make())
}

/// One job to enqueue.
pub(crate) struct Job {
    kind: &'static str,
    args: Value,
    max_attempts: i32,
    run_at: Option<NaiveDateTime>,
}

impl Job {
    /// A job of `kind` (the Rails job or mailer it replaces) that runs once.
    pub(crate) fn new(kind: &'static str, args: Value) -> Self {
        Self {
            kind,
            args,
            max_attempts: 1,
            run_at: None,
        }
    }

    /// `retry_on ..., attempts: n`: runs at most `n` times when it asks to
    /// be retried.
    pub(crate) fn attempts(mut self, n: i32) -> Self {
        self.max_attempts = n;
        self
    }

    /// `set(wait_until:)`.
    pub(crate) fn at(mut self, at: NaiveDateTime) -> Self {
        self.run_at = Some(at);
        self
    }
}

/// Why a job did not succeed. The message is stored as the job's last
/// error, so it must not hold secrets.
#[derive(Debug)]
pub(crate) enum Failure {
    /// A `retry_on` error: run again while attempts remain.
    Retry(String),
    /// A service asked to wait this long: run again then, without using an
    /// attempt.
    Wait(String, Duration),
    /// Any other error: the job is failed at once.
    Fail(String),
}

/// Why the queue gave a job up for good.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum GaveUp {
    /// The server running it stopped.
    ServerStopped,
    /// It failed, panicked or ran over its time limit.
    Failed,
}

/// The key in a failed job's arguments that says `GaveUp::ServerStopped`. It
/// is saved with the failure, so that it is known when this server stops
/// before `jobs::discarded` is done.
pub(crate) const SERVER_STOPPED: &str = "server_stopped";

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        tracing::error!(%error, "database error in a job");
        Failure::Fail("database error".into())
    }
}

impl From<crate::ApiError> for Failure {
    fn from(error: crate::ApiError) -> Self {
        let message = error.body()["error"]
            .as_str()
            .unwrap_or("error")
            .to_string();
        Failure::Fail(message)
    }
}

fn wake() -> &'static Notify {
    static WAKE: OnceLock<Notify> = OnceLock::new();
    WAKE.get_or_init(Notify::new)
}

/// `perform_later`: adds the job inside the caller's transaction, so it
/// runs only if that commits.
pub(crate) async fn enqueue(conn: &mut PgConnection, job: Job) -> Result<(), sqlx::Error> {
    let now = time::now();
    sqlx::query(
        "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) \
         VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(job.kind)
    .bind(&job.args)
    .bind(job.run_at.unwrap_or(now))
    .bind(job.max_attempts)
    .bind(now)
    .execute(conn)
    .await?;
    // The caller's transaction usually commits within this delay; if not,
    // the worker finds the job on its next poll.
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        wake().notify_one();
    });
    Ok(())
}

/// Wakes the worker without that delay. Called after the commit of a job
/// that a person waits for.
pub(crate) fn wake_now() {
    wake().notify_one();
}

/// [`enqueue`] outside a transaction.
pub(crate) async fn enqueue_now(pool: &PgPool, job: Job) -> Result<(), sqlx::Error> {
    let mut conn = pool.acquire().await?;
    enqueue(&mut conn, job).await
}

/// Ruby `wait: :polynomially_longer`: executions⁴ + 2 seconds, plus up to
/// 15% jitter.
pub(crate) fn retry_delay(executions: u32) -> Duration {
    let base = f64::from(executions.saturating_pow(4));
    let mut byte = [0u8; 1];
    let fraction = match getrandom::fill(&mut byte) {
        Ok(()) => f64::from(byte[0]) / 255.0,
        Err(_) => 0.0,
    };
    Duration::from_secs_f64(base + base * 0.15 * fraction + 2.0)
}

struct Claimed {
    id: i64,
    kind: String,
    args: Value,
    attempts: i32,
    max_attempts: i32,
}

/// The running worker; [`Worker::stop`] ends it.
pub struct Worker {
    pool: PgPool,
    id: Uuid,
    stop: watch::Sender<bool>,
    slots: Arc<Semaphore>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

/// Starts the worker, its heartbeat, the stale-claim sweep, and the
/// recurring schedule for this environment with the check that it works.
pub fn start(pool: PgPool) -> Worker {
    let id = Uuid::new_v4();
    let (stop, stopped) = watch::channel(false);
    let slots = Arc::new(Semaphore::new(THREADS));
    let tasks = vec![
        tokio::spawn(work(pool.clone(), id, slots.clone(), stopped.clone())),
        tokio::spawn(heartbeat(pool.clone(), id, stopped.clone())),
        tokio::spawn(maintain(pool.clone(), stopped.clone())),
        tokio::spawn(schedule(
            pool.clone(),
            recurring(&site::environment()),
            stopped.clone(),
        )),
        tokio::spawn(recurring_watch::watch(
            pool.clone(),
            recurring(&site::environment()),
            stopped,
        )),
    ];
    Worker {
        pool,
        id,
        stop,
        slots,
        tasks,
    }
}

impl Worker {
    /// Stops claiming, waits a little for running jobs, then releases the
    /// claims of those still running so another process (or the next
    /// start) runs them again. An AI run is failed instead: running it
    /// again would apply its actions twice. One that can't be failed keeps
    /// its claim, so that a sweep fails it.
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        for task in self.tasks {
            let _ = task.await;
        }
        let all = u32::try_from(THREADS).unwrap_or(u32::MAX);
        let _ = tokio::time::timeout(STOP_GRACE, self.slots.acquire_many(all)).await;
        if let Err(error) = fail_runs_in_flight(&self.pool, self.id).await {
            tracing::error!(%error, "could not fail running AI runs");
        }
        let released = sqlx::query(
            "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
             attempts = GREATEST(attempts - 1, 0) WHERE claimed_by = $1 AND kind <> $2",
        )
        .bind(self.id)
        .bind(jobs::AI_RUN)
        .execute(&self.pool)
        .await;
        match released {
            Ok(done) if done.rows_affected() > 0 => {
                tracing::info!(jobs = done.rows_affected(), "released running jobs")
            }
            Ok(_) => {}
            Err(error) => tracing::error!(%error, "could not release running jobs"),
        }
    }
}

/// Fails this worker's claimed AI runs at shutdown.
async fn fail_runs_in_flight(pool: &PgPool, me: Uuid) -> Result<(), sqlx::Error> {
    let rows = sqlx::query(&format!(
        "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
         failed_at = $3, last_error = 'the server stopped while it ran', \
         args = args || '{{\"{SERVER_STOPPED}\": true}}' \
         WHERE claimed_by = $1 AND kind = $2 RETURNING id, args",
    ))
    .bind(me)
    .bind(jobs::AI_RUN)
    .bind(time::now())
    .fetch_all(pool)
    .await?;
    for row in rows {
        let id: i64 = row.try_get("id")?;
        tracing::warn!(job = id, "AI run failed: the server stopped while it ran");
        let args = row.try_get("args")?;
        jobs::discarded(pool, jobs::AI_RUN, &args, GaveUp::ServerStopped).await;
    }
    Ok(())
}

async fn work(pool: PgPool, me: Uuid, slots: Arc<Semaphore>, mut stopped: watch::Receiver<bool>) {
    let mut wait = POLL;
    loop {
        let permit = tokio::select! {
            permit = slots.clone().acquire_owned() => match permit {
                Ok(permit) => permit,
                Err(_) => return,
            },
            _ = stopped.changed() => return,
        };
        if *stopped.borrow() {
            return;
        }
        match claim(&pool, me).await {
            Ok(Some(job)) => {
                wait = POLL;
                let pool = pool.clone();
                tokio::spawn(async move {
                    run(&pool, me, job).await;
                    drop(permit);
                });
            }
            Ok(None) => {
                drop(permit);
                tokio::select! {
                    // A job whose transaction commits after its wake is found
                    // within a second.
                    _ = wake().notified() => wait = POLL,
                    _ = tokio::time::sleep(wait) => wait = (wait * 2).min(IDLE_POLL),
                    _ = stopped.changed() => return,
                }
            }
            Err(error) => {
                drop(permit);
                tracing::error!(%error, "could not claim a job");
                tokio::select! {
                    _ = tokio::time::sleep(IDLE_POLL) => {}
                    _ = stopped.changed() => return,
                }
            }
        }
    }
}

async fn claim(pool: &PgPool, me: Uuid) -> Result<Option<Claimed>, sqlx::Error> {
    let now = time::now();
    let row = sqlx::query(
        "UPDATE queue_jobs SET claimed_by = $1, claimed_at = $2, heartbeat_at = $2, \
         attempts = attempts + 1 \
         WHERE id = (SELECT id FROM queue_jobs WHERE claimed_at IS NULL AND failed_at IS NULL \
         AND run_at <= $2 AND (kind <> ALL($3) OR $4 > (SELECT count(*) FROM queue_jobs l \
           WHERE l.kind = ANY($3) AND l.claimed_at IS NOT NULL)) \
         ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) \
         RETURNING id, kind, args, attempts, max_attempts",
    )
    .bind(me)
    .bind(now)
    .bind(
        [
            jobs::MEMBER_QUESTION,
            jobs::MEMORY_TIDY,
            jobs::NOTE_CONFLICTS,
            jobs::FACT_LOOK,
        ]
        .as_slice(),
    )
    .bind(LOOKS)
    .fetch_optional(pool)
    .await?;
    row.map(|row| {
        Ok(Claimed {
            id: row.try_get("id")?,
            kind: row.try_get("kind")?,
            args: row.try_get("args")?,
            attempts: row.try_get("attempts")?,
            max_attempts: row.try_get("max_attempts")?,
        })
    })
    .transpose()
}

/// Runs `job` for at most `limit`. The second answer is what a failure is
/// stored as for a recurring job (`recurring_watch::failed`).
async fn attempt(
    limit: Duration,
    job: impl Future<Output = Result<(), Failure>> + Send + 'static,
) -> (Result<(), Failure>, &'static str) {
    let task = tokio::spawn(job);
    let abort = task.abort_handle();
    match tokio::time::timeout(limit, task).await {
        Ok(Ok(outcome)) => (outcome, "error"),
        Ok(Err(_)) => (Err(Failure::Fail("the job panicked".into())), "panic"),
        Err(_) => {
            // Dropping the handle would leave the job running.
            abort.abort();
            let error = format!("the job ran longer than {} seconds", limit.as_secs());
            (Err(Failure::Retry(error)), "timeout")
        }
    }
}

async fn run(pool: &PgPool, me: Uuid, job: Claimed) {
    let (outcome, failure) = {
        let pool = pool.clone();
        let kind = job.kind.clone();
        let args = job.args.clone();
        let limit = jobs::timeout(&kind);
        attempt(
            limit,
            async move { jobs::perform(&pool, &kind, args).await },
        )
        .await
    };
    let now = time::now();
    let saved = match &outcome {
        Ok(()) => {
            recurring_watch::succeeded(pool, &job.kind).await;
            sqlx::query("DELETE FROM queue_jobs WHERE id = $1 AND claimed_by = $2")
                .bind(job.id)
                .bind(me)
                .execute(pool)
                .await
                .map(|_| ())
        }
        Err(Failure::Retry(error)) if job.attempts < job.max_attempts => {
            let delay = retry_delay(u32::try_from(job.attempts).unwrap_or(1));
            let run_at = now + TimeDelta::from_std(delay).unwrap_or(TimeDelta::seconds(2));
            tracing::info!(job = job.id, kind = job.kind, attempt = job.attempts, %error, "job will retry");
            sqlx::query(
                "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
                 run_at = $3, last_error = $4 WHERE id = $1 AND claimed_by = $2",
            )
            .bind(job.id)
            .bind(me)
            .bind(run_at)
            .bind(error)
            .execute(pool)
            .await
            .map(|_| ())
        }
        Err(Failure::Wait(error, wait)) => {
            let run_at = now + TimeDelta::from_std(*wait).unwrap_or(TimeDelta::days(1));
            tracing::info!(job = job.id, kind = job.kind, %run_at, %error, "job waits");
            sqlx::query(
                "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
                 attempts = GREATEST(attempts - 1, 0), run_at = $3, last_error = $4 \
                 WHERE id = $1 AND claimed_by = $2",
            )
            .bind(job.id)
            .bind(me)
            .bind(run_at)
            .bind(error)
            .execute(pool)
            .await
            .map(|_| ())
        }
        Err(Failure::Retry(error) | Failure::Fail(error)) => {
            tracing::warn!(job = job.id, kind = job.kind, %error, "job failed");
            let failed = sqlx::query(
                "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
                 failed_at = $3, last_error = $4 WHERE id = $1 AND claimed_by = $2",
            )
            .bind(job.id)
            .bind(me)
            .bind(now)
            .bind(error)
            .execute(pool)
            .await;
            recurring_watch::failed(pool, &job.kind, now, failure).await;
            if failed.as_ref().is_ok_and(|done| done.rows_affected() > 0) {
                jobs::discarded(pool, &job.kind, &job.args, GaveUp::Failed).await;
            }
            failed.map(|_| ())
        }
    };
    if let Err(error) = saved {
        tracing::error!(job = job.id, %error, "could not record how a job ended");
    }
}

async fn heartbeat(pool: PgPool, me: Uuid, mut stopped: watch::Receiver<bool>) {
    loop {
        tokio::select! {
            _ = tokio::time::sleep(HEARTBEAT) => {}
            _ = stopped.changed() => return,
        }
        let beat = sqlx::query("UPDATE queue_jobs SET heartbeat_at = $2 WHERE claimed_by = $1")
            .bind(me)
            .bind(time::now())
            .execute(&pool)
            .await;
        if let Err(error) = beat {
            tracing::error!(%error, "queue heartbeat failed");
        }
    }
}

/// Releases claims whose process stopped beating, and drops old recurring
/// slots.
async fn maintain(pool: PgPool, mut stopped: watch::Receiver<bool>) {
    loop {
        if let Err(error) = sweep(&pool).await {
            tracing::error!(%error, "queue sweep failed");
        }
        tokio::select! {
            _ = tokio::time::sleep(MAINTENANCE) => {}
            _ = stopped.changed() => return,
        }
    }
}

async fn sweep(pool: &PgPool) -> Result<(), sqlx::Error> {
    let now = time::now();
    let rows = sqlx::query(&format!(
        "UPDATE queue_jobs SET claimed_by = NULL, claimed_at = NULL, heartbeat_at = NULL, \
         failed_at = CASE WHEN attempts >= max_attempts THEN $2 END, \
         last_error = CASE WHEN attempts >= max_attempts THEN 'the process running it stopped' \
         ELSE last_error END, \
         args = CASE WHEN attempts >= max_attempts \
         THEN args || '{{\"{SERVER_STOPPED}\": true}}' ELSE args END \
         WHERE claimed_at IS NOT NULL AND heartbeat_at < $1 \
         RETURNING id, kind, args, failed_at IS NOT NULL AS failed",
    ))
    .bind(now - STALE)
    .bind(now)
    .fetch_all(pool)
    .await?;
    for row in rows {
        let id: i64 = row.try_get("id")?;
        let kind: String = row.try_get("kind")?;
        if row.try_get("failed")? {
            tracing::warn!(job = id, kind, "job failed: the process running it stopped");
            let args = row.try_get("args")?;
            jobs::discarded(pool, &kind, &args, GaveUp::ServerStopped).await;
        } else {
            tracing::info!(job = id, kind, "released a job whose process stopped");
        }
    }
    sqlx::query("DELETE FROM queue_recurring_runs WHERE run_at < $1")
        .bind(now - TimeDelta::days(1))
        .execute(pool)
        .await?;
    Ok(())
}

/// A recurring schedule from config/recurring.yml, in UTC (Rails'
/// `config.time_zone`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Every {
    /// "every N minutes": on the minutes divisible by N.
    Minutes(u32),
    /// "every hour at minute M".
    HourAt(u32),
    /// "every day at Ham".
    DayAt(u32),
}

impl Every {
    /// The first slot after `at`.
    fn next_after(self, at: NaiveDateTime) -> NaiveDateTime {
        let minute = at
            .with_second(0)
            .and_then(|t| t.with_nanosecond(0))
            .unwrap_or(at);
        let mut slot = minute + TimeDelta::minutes(1);
        loop {
            let due = match self {
                Every::Minutes(n) => slot.minute().is_multiple_of(n),
                Every::HourAt(m) => slot.minute() == m,
                Every::DayAt(h) => slot.hour() == h && slot.minute() == 0,
            };
            if due {
                return slot;
            }
            slot += TimeDelta::minutes(1);
        }
    }

    pub(crate) fn interval(self) -> TimeDelta {
        match self {
            Every::Minutes(n) => TimeDelta::minutes(n.into()),
            Every::HourAt(_) => TimeDelta::hours(1),
            Every::DayAt(_) => TimeDelta::days(1),
        }
    }
}

/// How a recurring job's `slot` argument is written, in UTC.
pub(crate) const SLOT_FORMAT: &str = "%Y-%m-%dT%H:%M:%SZ";

pub(crate) struct Recurring {
    task: &'static str,
    /// Its name for the operators, which also reads after "The".
    pub(crate) name: &'static str,
    pub(crate) kind: &'static str,
    pub(crate) every: Every,
}

/// config/recurring.yml and, last, the start of due workflows: production
/// runs every task, development the five-minute one, test none.
pub(crate) fn recurring(environment: &str) -> Vec<Recurring> {
    let all = [
        (
            "sync_connections",
            "Start of syncs with connected services",
            jobs::SYNC_ALL,
            Every::Minutes(5),
        ),
        (
            "daily_reports",
            "Start of the daily reports",
            jobs::DAILY_REPORT,
            Every::Minutes(crate::reports::DAILY_EVERY_MINUTES),
        ),
        (
            "weekly_reports",
            "Start of the weekly reports",
            jobs::WEEKLY_REPORT,
            Every::HourAt(10),
        ),
        (
            "cleanup",
            "Daily clean-up",
            jobs::SESSION_CLEANUP,
            Every::DayAt(3),
        ),
        (
            "instance_stats",
            "Daily count for server stats",
            jobs::INSTANCE_STATS,
            Every::DayAt(0),
        ),
        (
            "workflows",
            "Start of scheduled workflows",
            jobs::WORKFLOWS_DUE,
            Every::Minutes(1),
        ),
        (
            "reminders",
            "Sending of reminders",
            jobs::REMINDERS_DUE,
            Every::Minutes(1),
        ),
        (
            "focus_extend",
            "Extra time for focus sessions",
            jobs::FOCUS_EXTEND_DUE,
            Every::Minutes(1),
        ),
        (
            "agent_pending",
            "Saving of agents' waiting changes",
            jobs::HELD_DUE,
            Every::Minutes(1),
        ),
        (
            "agents_weekly",
            "Weekly report on agents",
            jobs::AGENTS_WEEKLY,
            Every::Minutes(15),
        ),
        (
            "browser_tasks",
            "Time limit for browser tasks",
            jobs::BROWSER_DUE,
            Every::Minutes(1),
        ),
        // Ahead of the questions about members, as a date can't wait.
        (
            "asks",
            "Search for moments to ask members about",
            jobs::ASKS_DUE,
            Every::HourAt(10),
        ),
        (
            "member_questions",
            "Search for questions about members",
            jobs::MEMBER_QUESTIONS_DUE,
            Every::HourAt(20),
        ),
        (
            "memory_tidy",
            "Tidy-ups of Memory notes",
            jobs::MEMORY_TIDY_DUE,
            Every::HourAt(40),
        ),
        (
            "note_conflicts",
            "Search for notes that contradict each other",
            jobs::NOTE_CONFLICTS_DUE,
            Every::HourAt(50),
        ),
        (
            "fact_look",
            "Search for facts in notes",
            jobs::FACT_LOOK_DUE,
            Every::HourAt(55),
        ),
        (
            "facts",
            "Reading of facts in edited notes",
            jobs::FACTS,
            Every::Minutes(1),
        ),
    ];
    let count = match environment {
        "production" => all.len(),
        "development" => 1,
        _ => 0,
    };
    all.into_iter()
        .take(count)
        .map(|(task, name, kind, every)| Recurring {
            task,
            name,
            kind,
            every,
        })
        .collect()
}

/// Enqueues each recurring task at its slots. Like Solid Queue, a slot
/// missed while no server ran is skipped, and a slot is enqueued once
/// however many processes share the database.
async fn schedule(pool: PgPool, tasks: Vec<Recurring>, mut stopped: watch::Receiver<bool>) {
    if tasks.is_empty() {
        return;
    }
    let start = time::now();
    let mut next: HashMap<&'static str, NaiveDateTime> = tasks
        .iter()
        .map(|t| (t.task, t.every.next_after(start)))
        .collect();
    loop {
        tokio::select! {
            _ = tokio::time::sleep(SCHEDULER) => {}
            _ = stopped.changed() => return,
        }
        let now = time::now();
        for task in &tasks {
            let slot = next[task.task];
            if slot > now {
                continue;
            }
            if let Err(error) = enqueue_slot(&pool, task, slot).await {
                tracing::error!(task = task.task, %error, "could not enqueue a recurring job");
                continue;
            }
            next.insert(task.task, task.every.next_after(now));
        }
    }
}

async fn enqueue_slot(
    pool: &PgPool,
    task: &Recurring,
    slot: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    let fresh = sqlx::query(
        "INSERT INTO queue_recurring_runs (task, run_at, created_at) VALUES ($1, $2, $3) \
         ON CONFLICT DO NOTHING",
    )
    .bind(task.task)
    .bind(slot)
    .bind(time::now())
    .execute(&mut *tx)
    .await?
    .rows_affected()
        > 0;
    if fresh {
        // A job that runs late still knows which slot it is for.
        let args = serde_json::json!({ "slot": slot.format(SLOT_FORMAT).to_string() });
        enqueue(&mut tx, Job::new(task.kind, args).at(slot)).await?;
    }
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[tokio::test]
    async fn a_failed_job_is_stored_with_how_it_failed() {
        let long = Duration::from_secs(60);
        let error = attempt(long, async { Err(Failure::Fail("no".into())) }).await;
        assert_eq!(error.1, "error");
        let panicked = attempt(long, async { panic!("a job that panics") }).await;
        assert!(panicked.0.is_err());
        assert_eq!(panicked.1, "panic");
        let late = attempt(Duration::from_millis(1), std::future::pending()).await;
        assert!(late.0.is_err());
        assert_eq!(late.1, "timeout");
    }

    fn at(h: u32, m: u32, s: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 11, 14)
            .unwrap()
            .and_hms_opt(h, m, s)
            .unwrap()
    }

    #[test]
    fn schedules_follow_recurring_yml() {
        assert_eq!(Every::Minutes(5).next_after(at(10, 4, 59)), at(10, 5, 0));
        assert_eq!(Every::Minutes(5).next_after(at(10, 5, 0)), at(10, 10, 0));
        assert_eq!(Every::HourAt(10).next_after(at(10, 10, 30)), at(11, 10, 0));
        assert_eq!(
            Every::DayAt(3).next_after(at(3, 0, 0)),
            at(3, 0, 0) + TimeDelta::days(1)
        );
        assert_eq!(Every::DayAt(3).next_after(at(2, 59, 59)), at(3, 0, 0));
    }
}
