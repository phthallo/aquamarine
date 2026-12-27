//! The check that the recurring jobs still work, and what the operators are
//! told. The suite's own server is a test server, which has no recurring
//! jobs and no operators, so each case starts production servers on a
//! database of its own.
use std::fs::File;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::runner::{Process, built, wait_for};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("recurring/operators-are-told-once", told_once),
    case(
        "recurring/downtime-and-clocks-raise-nothing",
        no_false_notice,
    ),
    case("recurring/failures-keep-only-their-kind", failure_kinds),
    case(
        "recurring/without-operators-only-the-log-says-so",
        only_logged,
    ),
    case("recurring/locks-of-another-server-hold-nothing", held_locks),
];

const OPERATOR: &str = "op@contract.test";
const DAILY: &str = "InstanceStatsJob";
const NAME: &str = "Daily count for server stats";
const DAY: f64 = 86_400.0;

/// A database for one case and the servers it started on it.
struct Site<'e> {
    main: &'e Env,
    database: String,
    dir: PathBuf,
    operators: &'static str,
    servers: Vec<(Process, String)>,
}

impl Drop for Site<'_> {
    fn drop(&mut self) {
        self.servers.clear();
        let drop = format!("DROP DATABASE IF EXISTS {} WITH (FORCE)", self.database);
        let _ = self.main.exec(sqlx::query(&drop));
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl<'e> Site<'e> {
    fn new(main: &'e Env, operators: &'static str) -> Result<Self, String> {
        let database = format!("aquamarine_contract_{}", Uuid::new_v4().simple());
        main.exec(sqlx::query(&format!("CREATE DATABASE {database}")))?;
        let dir = std::env::temp_dir().join(&database);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(Self {
            main,
            database,
            dir,
            operators,
            servers: Vec::new(),
        })
    }

    /// Starts one more server, without waiting for it.
    fn start(&mut self) -> Outcome {
        let url = std::env::var("CONTRACT_DATABASE_URL").map_err(|e| e.to_string())?;
        let (server, _) = url.rsplit_once('/').ok_or("no database in the URL")?;
        let bind = TcpListener::bind("127.0.0.1:0")
            .and_then(|l| l.local_addr())
            .map_err(|e| e.to_string())?
            .to_string();
        let log = File::options()
            .create(true)
            .append(true)
            .open(self.dir.join("log"))
            .map_err(|e| e.to_string())?;
        let child = Command::new(built("aquamarine-server")?)
            .env_clear()
            .env("AQUAMARINE_ENV", "production")
            .env("AQUAMARINE_BIND", &bind)
            .env("AQUAMARINE_DB_POOL", "3")
            .env("AQUAMARINE_FILES_DIR", self.dir.join("files"))
            .env("AQUAMARINE_OPERATOR_EMAILS", self.operators)
            .env("DATABASE_URL", format!("{server}/{}", self.database))
            // Not secrets: the database lives as long as the case.
            .env("SECRET_KEY_BASE", "contract".repeat(8))
            .env("AQUAMARINE_ENCRYPTION_PRIMARY_KEY", "contract".repeat(8))
            .env(
                "AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT",
                "contract".repeat(8),
            )
            .stdout(Stdio::from(log))
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        self.servers
            .push((Process(child), format!("http://{bind}")));
        Ok(())
    }

    /// Waits until every server answers, and answers the last one.
    fn up(&self) -> Result<Env, String> {
        let mut last = None;
        for (_, base) in &self.servers {
            let env = self.main.beside(base, &self.database)?;
            wait_for("a server", || Ok(env.call_raw("GET", "/up").ok()))?;
            last = Some(env);
        }
        last.ok_or_else(|| "no server".into())
    }

    /// Kills the servers and starts `count` at once. A server checks when it
    /// starts, so each has checked when this returns.
    fn restart(&mut self, count: usize) -> Result<Env, String> {
        self.servers.clear();
        let _ = std::fs::write(self.dir.join("log"), "");
        for _ in 0..count {
            self.start()?;
        }
        let env = self.up()?;
        for (_, base) in &self.servers {
            let one = self.main.beside(base, &self.database)?;
            checked(&one, count)?;
        }
        Ok(env)
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.join("log")).unwrap_or_default()
    }
}

/// Counts checks by a trigger that the case puts on the table, and waits
/// for `count` of them since the last call to [`seed`].
fn checked(env: &Env, count: usize) -> Outcome {
    let exists: bool = env.scalar(sqlx::query_scalar(
        "SELECT to_regclass('contract_checks') IS NOT NULL",
    ))?;
    if !exists {
        return Ok(());
    }
    wait_for("the checks", || {
        let done: i64 = env.scalar(sqlx::query_scalar("SELECT count(*) FROM contract_checks"))?;
        Ok((done >= count as i64).then_some(()))
    })
}

fn count_checks(env: &Env) -> Outcome {
    env.exec_script(
        "CREATE TABLE contract_checks (at timestamptz);
         CREATE FUNCTION contract_checked() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN INSERT INTO contract_checks VALUES (now()); RETURN NULL; END $$;
         CREATE TRIGGER contract_checked AFTER UPDATE OF checked_at ON queue_recurring_tasks
         FOR EACH STATEMENT EXECUTE FUNCTION contract_checked();",
    )
}

/// Runs `sql` while no server runs, for the next start to find.
fn seed(site: &mut Site, env: &Env, sql: &str) -> Outcome {
    site.servers.clear();
    env.exec_script(&format!("{sql}; DELETE FROM contract_checks;"))
}

/// The operator, with an app session and two workspaces.
fn operator(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(
        sqlx::query("UPDATE identities SET email_address = $2 WHERE id = $1")
            .bind(ws.identity_id)
            .bind(OPERATOR),
    )?;
    env.account("Second", ws.user_id)?;
    Ok(ws)
}

fn titles(env: &Env) -> Result<Vec<String>, String> {
    env.scalar(sqlx::query_scalar(
        "SELECT array_agg(title::text ORDER BY created_at) FILTER (WHERE title IS NOT NULL) \
         FROM (SELECT title, created_at FROM notifications WHERE kind = 'recurring_job') n",
    ))
    .map(|t: Option<Vec<String>>| t.unwrap_or_default())
}

fn expect<T: PartialEq + std::fmt::Debug>(what: &str, got: T, want: T) -> Outcome {
    if got == want {
        Ok(())
    } else {
        Err(format!("{what}: got {got:?}, want {want:?}"))
    }
}

fn job(ws: &Workspace, base: &Env, name: &str) -> Result<(usize, Value), String> {
    let stats = base.call(
        "GET",
        "/admin/stats",
        Some(&ws.token),
        Some(&ws.account()),
        Body::None,
    )?;
    stats.ok()?;
    let jobs = stats.body["recurring"].as_array().ok_or("no jobs")?.clone();
    let found = jobs.iter().find(|j| j["name"] == json!(name)).cloned();
    Ok((jobs.len(), found.ok_or("the job is missing")?))
}

fn told_once(main: &Env) -> Outcome {
    let mut site = Site::new(main, OPERATOR)?;
    let env = site.restart(1)?;
    count_checks(&env)?;
    let ws = operator(&env)?;
    env.workspace()?;
    let (jobs, daily) = job(&ws, &env, NAME)?;
    expect("the jobs of a new server", jobs, 11)?;
    expect("a new job is stopped", &daily["stopped"], &json!(false))?;
    expect(
        "a new job's success",
        &daily["last_succeeded_at"],
        &Value::Null,
    )?;

    // One second short of two days and the 5 minutes the job may take.
    let left = 2.0 * DAY + 5.0 * 60.0 - 1.0;
    seed(
        &mut site,
        &env,
        &format!(
            "UPDATE queue_recurring_tasks SET seconds_without_success = 0, checked_at = now() AT TIME ZONE 'UTC' + interval '1 hour'; \
             UPDATE queue_recurring_tasks SET last_succeeded_at = '2025-12-24 03:00', \
             seconds_without_success = {left} WHERE job = '{DAILY}'"
        ),
    )?;
    site.restart(1)?;
    expect("notices within the time", titles(&env)?, vec![])?;

    // Two servers that start together, then one that starts again.
    let stop = format!(
        "UPDATE queue_recurring_tasks SET checked_at = checked_at - interval '10 seconds' \
         WHERE job = '{DAILY}'"
    );
    seed(&mut site, &env, &stop)?;
    let server = site.restart(2)?;
    let stopped =
        "The daily count for server stats hasn't worked since 24 December 2025".to_string();
    expect("notices once stopped", titles(&env)?, vec![stopped.clone()])?;
    expect(
        "stopped",
        &job(&ws, &server, NAME)?.1["stopped"],
        &json!(true),
    )?;
    let (user, path): (Uuid, String) = (
        env.scalar(sqlx::query_scalar(
            "SELECT user_id FROM notifications WHERE kind = 'recurring_job'",
        ))?,
        env.scalar(sqlx::query_scalar(
            "SELECT path::text FROM notifications WHERE kind = 'recurring_job'",
        ))?,
    );
    expect("the one told", user, ws.user_id)?;
    expect("the link", path, format!("/{}/server-stats", ws.account()))?;
    seed(&mut site, &env, "SELECT 1")?;
    let server = site.restart(1)?;
    expect(
        "notices after a restart",
        titles(&env)?,
        vec![stopped.clone()],
    )?;

    run_job(&server, DAILY, json!({}))?;
    seed(&mut site, &env, "SELECT 1")?;
    let server = site.restart(2)?;
    let again = "The daily count for server stats works again".to_string();
    expect("notices once it works", titles(&env)?, vec![stopped, again])?;
    let daily = job(&ws, &server, NAME)?.1;
    expect("stopped", &daily["stopped"], &json!(false))?;
    let kept = daily["last_succeeded_at"].as_str().unwrap_or_default();
    if kept.starts_with("2025") || kept.is_empty() {
        return Err(format!("the success was not stored: {daily}"));
    }

    let several = "job IN ('InstanceStatsJob', 'SessionCleanupJob', 'WeeklyReportJob')";
    for (seconds, notice) in [
        ("1e6", "3 recurring jobs have stopped"),
        ("0", "3 recurring jobs work again"),
    ] {
        seed(
            &mut site,
            &env,
            &format!(
                "DELETE FROM notifications; UPDATE queue_recurring_tasks \
                 SET seconds_without_success = {seconds} WHERE {several}"
            ),
        )?;
        site.restart(1)?;
        expect("one notice for several", titles(&env)?, vec![notice.into()])?;
    }
    Ok(())
}

/// A server that froze can hold the check's lock or the jobs' rows for as
/// long as its connection lasts.
fn held_locks(main: &Env) -> Outcome {
    let mut site = Site::new(main, OPERATOR)?;
    let env = site.restart(1)?;
    wait_for("the first check", || {
        let rows: i64 = env.scalar(sqlx::query_scalar(
            "SELECT count(*) FROM queue_recurring_tasks",
        ))?;
        Ok((rows > 0).then_some(()))
    })?;

    // As many failing jobs as worker threads, then one that succeeds.
    env.exec(sqlx::query(
        "ALTER TABLE instance_daily_stats RENAME TO gone",
    ))?;
    let mut frozen = env.begin()?;
    env.exec_in(
        &mut frozen,
        sqlx::query("SELECT 1 FROM queue_recurring_tasks FOR UPDATE"),
    )?;
    env.exec(sqlx::query(
        "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at) \
         SELECT CASE WHEN n < 4 THEN 'InstanceStatsJob' ELSE 'SessionCleanupJob' END, '{}', \
         now() AT TIME ZONE 'UTC' - interval '1 day' + n * interval '1 second', 1, now() \
         FROM generate_series(1, 4) n",
    ))?;
    let ended = wait_for("the jobs, with their rows held", || {
        let left: i64 = env.scalar(sqlx::query_scalar(
            "SELECT count(*) FROM queue_jobs WHERE kind = 'SessionCleanupJob'",
        ))?;
        Ok((left == 0).then_some(()))
    });
    env.commit(frozen)?;
    ended?;

    site.servers.clear();
    let mut frozen = env.begin()?;
    env.exec_in(
        &mut frozen,
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('recurring-watch', 0))"),
    )?;
    site.start()?;
    let ended = wait_for("the log line", || {
        let log = site.log();
        Ok(log
            .contains("could not check whether the recurring jobs work")
            .then_some(()))
    });
    let kept = env.waiting_behind(&mut frozen);
    env.commit(frozen)?;
    ended?;
    expect("connections kept by the check", kept?, 0)
}

fn no_false_notice(main: &Env) -> Outcome {
    let mut site = Site::new(main, OPERATOR)?;
    let env = site.restart(1)?;
    count_checks(&env)?;
    operator(&env)?;
    for (what, checked_at) in [
        ("after a day without a server", "- interval '1 day'"),
        ("after the clock went forward a year", "- interval '1 year'"),
        ("after the clock went back a day", "+ interval '1 day'"),
    ] {
        seed(
            &mut site,
            &env,
            &format!(
                "UPDATE queue_recurring_tasks SET seconds_without_success = 0, \
                 checked_at = now() AT TIME ZONE 'UTC' {checked_at}"
            ),
        )?;
        site.restart(1)?;
        expect(what, titles(&env)?, vec![])?;
        let most: f64 = env.scalar(sqlx::query_scalar(
            "SELECT max(seconds_without_success) FROM queue_recurring_tasks",
        ))?;
        if most > 125.0 {
            return Err(format!("{what}: counted {most} seconds"));
        }
    }

    // A job this server doesn't have, as one that settings switched off.
    seed(
        &mut site,
        &env,
        "INSERT INTO queue_recurring_tasks (job, first_seen_at, checked_at, \
         seconds_without_success) SELECT 'GoneJob', first_seen_at, checked_at, 1e9 \
         FROM queue_recurring_tasks LIMIT 1",
    )?;
    site.restart(1)?;
    expect("for a job that is off", titles(&env)?, vec![])?;
    let kept: i64 = env.scalar(sqlx::query_scalar(
        "SELECT count(*) FROM queue_recurring_tasks WHERE job = 'GoneJob'",
    ))?;
    expect("rows of a job that is off", kept, 0)
}

fn failure_kinds(main: &Env) -> Outcome {
    let mut site = Site::new(main, OPERATOR)?;
    let env = site.restart(1)?;
    count_checks(&env)?;
    let ws = operator(&env)?;
    env.exec(sqlx::query(
        "ALTER TABLE instance_daily_stats RENAME TO private_words",
    ))?;
    if run_job(&env, DAILY, json!({})).is_ok() {
        return Err("the job should fail".into());
    }
    env.exec(sqlx::query(
        "ALTER TABLE private_words RENAME TO instance_daily_stats",
    ))?;
    let failed = |env: &Env, failure: &str| {
        let job = job(&ws, env, NAME)?.1;
        expect("the kind of failure", &job["last_failure"], &json!(failure))?;
        expect("a success", &job["last_succeeded_at"], &Value::Null)
    };
    failed(&env, "error")?;
    let row: String = env.scalar(sqlx::query_scalar(
        "SELECT string_agg(r::text, ' ') FROM queue_recurring_tasks r",
    ))?;
    if row.contains("instance_daily") {
        return Err(format!("an error's text was stored: {row}"));
    }

    // A job whose process died: the queue fails it in its next sweep.
    seed(
        &mut site,
        &env,
        "INSERT INTO queue_jobs (kind, run_at, attempts, max_attempts, claimed_by, claimed_at, \
         heartbeat_at, created_at) SELECT 'InstanceStatsJob', t, 1, 1, gen_random_uuid(), t, t, t \
         FROM (SELECT now() AT TIME ZONE 'UTC' - interval '10 minutes' AS t) a",
    )?;
    site.restart(1)?;
    wait_for("the sweep", || {
        let swept: i64 = env.scalar(sqlx::query_scalar(
            "SELECT count(*) FROM queue_jobs WHERE last_error = 'the process running it stopped'",
        ))?;
        Ok((swept == 1).then_some(()))
    })?;
    seed(&mut site, &env, "SELECT 1")?;
    let server = site.restart(1)?;
    failed(&server, "interrupted")?;
    run_job(&server, DAILY, json!({}))?;
    let failure = &job(&ws, &server, NAME)?.1["last_failure"];
    expect("the failure before a success", failure, &Value::Null)
}

fn only_logged(main: &Env) -> Outcome {
    let mut site = Site::new(main, "")?;
    let env = site.restart(1)?;
    count_checks(&env)?;
    operator(&env)?;
    seed(
        &mut site,
        &env,
        "UPDATE queue_recurring_tasks SET seconds_without_success = 1e6 \
         WHERE job = 'InstanceStatsJob'",
    )?;
    site.restart(1)?;
    expect("notices", titles(&env)?, vec![])?;
    wait_for("the log line", || {
        let log = site.log();
        Ok((log.contains("a recurring job has stopped") && log.contains(DAILY)).then_some(()))
    })?;

    // A check that can't run says so.
    seed(
        &mut site,
        &env,
        "DROP TRIGGER contract_checked ON queue_recurring_tasks; DROP TABLE contract_checks; \
         CREATE TABLE contract_checks (at timestamptz); \
         ALTER TABLE queue_recurring_tasks DROP COLUMN checked_at",
    )?;
    site.servers.clear();
    site.start()?;
    wait_for("the log line", || {
        let log = site.log();
        Ok(log
            .contains("could not check whether the recurring jobs work")
            .then_some(()))
    })
}
