//! Rails' `Day` and `WeeklyReport` figures that `GET /report` and the
//! report emails share, and the `DailyReportJob` and `WeeklyReportJob` that
//! send those emails.
use std::collections::HashMap;

use chrono::{Datelike, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Timelike};
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::auth::Account;
use crate::queue::{self, Failure, Job};
use crate::routes::tasks::{self, Stored, Ws};
use crate::{integrations, jobs, preferences, time};

/// `FocusSession::FLOW_MINIMUM`, in seconds.
pub(crate) const FLOW_SECONDS: f64 = 1500.0;

pub(crate) fn elapsed(from: NaiveDateTime, to: NaiveDateTime) -> f64 {
    (to - from).num_microseconds().unwrap_or(0) as f64 / 1_000_000.0
}

fn minutes(seconds: f64) -> i64 {
    (seconds / 60.0).round() as i64
}

/// `WeeklyReport` for the week holding `anchor`.
pub(crate) struct Week {
    pub start: NaiveDate,
    /// Each finished session's local start date and length in seconds.
    pub sessions: Vec<(NaiveDate, f64)>,
    pub completed: Vec<Stored>,
    /// The finished routine runs: id, routine_id, started_at, finished_at.
    pub runs: Vec<PgRow>,
    /// Date, focus minutes, flow sessions, tasks done.
    pub by_day: Vec<(NaiveDate, i64, usize, usize)>,
    pub peak_day: Option<NaiveDate>,
    /// Done tasks' minutes and count by project; most minutes first.
    pub by_project: Vec<ProjectTime>,
    pub flow_efficiency: i64,
    /// Sessions started this week that were never ended, so not counted.
    pub unended: i64,
}

impl Week {
    pub fn flow(session: &(NaiveDate, f64)) -> bool {
        session.1 >= FLOW_SECONDS
    }

    pub fn flow_sessions(&self) -> usize {
        self.sessions.iter().filter(|s| Self::flow(s)).count()
    }

    pub fn focus_minutes(&self) -> i64 {
        minutes(self.sessions.iter().map(|s| s.1).sum())
    }

    pub fn empty(&self) -> bool {
        self.sessions.is_empty()
            && self.completed.is_empty()
            && self.runs.is_empty()
            && self.unended == 0
    }
}

pub(crate) async fn week(
    conn: &mut PgConnection,
    ws: &Ws,
    prefs: &Value,
    anchor: NaiveDate,
) -> Result<Week, sqlx::Error> {
    let back = if preferences::get(prefs, "week_start").as_str() == Some("sunday") {
        anchor.weekday().num_days_from_sunday()
    } else {
        anchor.weekday().num_days_from_monday()
    };
    let start = anchor - Days::new(back.into());
    let dates: Vec<NaiveDate> = (0..7).map(|i| start + Days::new(i)).collect();
    let from = time::local(ws.zone, start.and_time(NaiveTime::MIN));
    let to = time::local(ws.zone, (start + Days::new(7)).and_time(NaiveTime::MIN));

    let sessions: Vec<(NaiveDate, f64)> = sqlx::query(
        "SELECT started_at, ended_at FROM focus_sessions WHERE account_id = $1 \
         AND ended_at IS NOT NULL AND started_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: NaiveDateTime = row.try_get("ended_at")?;
        Ok((time::date_in(started, ws.zone), elapsed(started, ended)))
    })
    .collect::<Result<_, sqlx::Error>>()?;

    let completed = tasks::rows(
        &sqlx::query(&format!(
            "SELECT {} FROM tasks WHERE account_id = $1 AND status = 'done' \
             AND completed_at BETWEEN $2 AND $3",
            tasks::COLUMNS
        ))
        .bind(ws.account_id)
        .bind(from)
        .bind(to)
        .fetch_all(&mut *conn)
        .await?,
    )?;
    let project_ids: Vec<Uuid> = completed.iter().filter_map(|t| t.f.project_id).collect();
    let project_labels = project_labels(conn, &project_ids).await?;

    let runs = sqlx::query(
        "SELECT id, routine_id, started_at, finished_at FROM routine_runs WHERE account_id = $1 \
         AND status = 'finished' AND finished_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;

    let by_day: Vec<(NaiveDate, i64, usize, usize)> = dates
        .iter()
        .map(|date| {
            let day: Vec<_> = sessions.iter().filter(|s| s.0 == *date).collect();
            let done = completed
                .iter()
                .filter(|t| {
                    t.f.completed_at
                        .is_some_and(|at| time::date_in(at, ws.zone) == *date)
                })
                .count();
            (
                *date,
                minutes(day.iter().map(|s| s.1).sum()),
                day.iter().filter(|s| Week::flow(s)).count(),
                done,
            )
        })
        .collect();
    let mut peak: Option<&(NaiveDate, i64, usize, usize)> = None;
    for day in &by_day {
        if peak.is_none_or(|p| day.1 > p.1) {
            peak = Some(day);
        }
    }
    let peak_day = peak.filter(|p| p.1 > 0).map(|p| p.0);

    let by_project = week_projects(
        completed
            .iter()
            .map(|t| (t.f.project_id, t.effective_duration(ws))),
        &project_labels,
    );

    let flow_seconds: f64 = sessions.iter().filter(|s| Week::flow(s)).map(|s| s.1).sum();
    let hours = preferences::integer(&preferences::get(prefs, "work_end"))
        - preferences::integer(&preferences::get(prefs, "work_start"));
    let working = dates
        .iter()
        .filter(|d| preferences::work_day(prefs, **d))
        .count() as i64;
    let work_minutes = working * hours * 60;
    let flow_efficiency = if work_minutes == 0 {
        0
    } else {
        ((flow_seconds / 60.0) / work_minutes as f64 * 100.0).round() as i64
    };

    // One still within its planned time is running, not left.
    let unended: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM focus_sessions WHERE account_id = $1 AND ended_at IS NULL \
         AND started_at BETWEEN $2 AND $3 \
         AND started_at + make_interval(mins => planned_minutes) < $4",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .bind(time::now())
    .fetch_one(&mut *conn)
    .await?;

    Ok(Week {
        unended,
        start,
        sessions,
        completed,
        runs,
        by_day,
        peak_day,
        by_project,
        flow_efficiency,
    })
}

/// `GET /reports/time`: where time went from `from` to `to`, both local
/// dates and included. A task's time is its ended focus sessions in the
/// range; a task done in the range with no session there counts its length
/// instead, so no time is counted twice. A session with no task counts
/// under no project and no tag.
pub(crate) struct TimeReport {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub total: i64,
    /// Each date of the range and its minutes.
    pub by_day: Vec<(NaiveDate, i64)>,
    /// Most minutes first.
    pub by_project: Vec<ProjectTime>,
    /// Tag name and minutes, most first. A task with several tags counts
    /// under each, so these may add up to more than `total`.
    pub by_tag: Vec<(String, i64)>,
}

/// Project names need not be unique, so rows are kept apart by id and carry
/// the keyword (unique in a workspace) and archived state to tell them apart.
#[derive(Debug, PartialEq)]
pub(crate) struct ProjectTime {
    /// None for time with no project.
    pub id: Option<Uuid>,
    pub project: ProjectLabel,
    pub minutes: i64,
    pub tasks: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ProjectLabel {
    pub name: String,
    pub keyword: Option<String>,
    pub archived: bool,
}

async fn project_labels(
    conn: &mut PgConnection,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, ProjectLabel>, sqlx::Error> {
    sqlx::query("SELECT id, name, keyword, archived_at IS NOT NULL AS archived FROM projects WHERE id = ANY($1)")
        .bind(ids)
        .fetch_all(&mut *conn)
        .await?
        .iter()
        .map(|row| {
            Ok((
                row.try_get("id")?,
                ProjectLabel {
                    name: row.try_get("name")?,
                    keyword: row.try_get("keyword")?,
                    archived: row.try_get("archived")?,
                },
            ))
        })
        .collect()
}

/// Labels each (project id, minutes, tasks) group, most minutes first, then
/// by name, then by id so same-named rows keep their order.
fn project_rows(
    groups: impl Iterator<Item = (Option<Uuid>, i64, usize)>,
    names: &HashMap<Uuid, ProjectLabel>,
) -> Vec<ProjectTime> {
    let mut rows: Vec<ProjectTime> = groups
        .map(|(id, minutes, tasks)| ProjectTime {
            id,
            project: id
                .and_then(|id| names.get(&id).cloned())
                .unwrap_or_else(|| ProjectLabel {
                    name: "No project".to_string(),
                    keyword: None,
                    archived: false,
                }),
            minutes,
            tasks,
        })
        .collect();
    rows.sort_by(|a, b| {
        b.minutes
            .cmp(&a.minutes)
            .then_with(|| a.project.name.cmp(&b.project.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    rows
}

/// The weekly report's projects: each done task's length under its project.
fn week_projects(
    done: impl Iterator<Item = (Option<Uuid>, i64)>,
    names: &HashMap<Uuid, ProjectLabel>,
) -> Vec<ProjectTime> {
    let mut groups: Vec<(Option<Uuid>, i64, usize)> = Vec::new();
    for (project, minutes) in done {
        match groups.iter_mut().find(|g| g.0 == project) {
            Some(group) => {
                group.1 += minutes;
                group.2 += 1;
            }
            None => groups.push((project, minutes, 1)),
        }
    }
    project_rows(groups.into_iter(), names)
}

/// A stretch of time counted for a task (or none), on a local date.
struct Spent {
    task: Option<Uuid>,
    date: NaiveDate,
    seconds: f64,
}

pub(crate) async fn time(
    conn: &mut PgConnection,
    ws: &Ws,
    from_date: NaiveDate,
    to_date: NaiveDate,
) -> Result<TimeReport, sqlx::Error> {
    let from = time::local(ws.zone, from_date.and_time(NaiveTime::MIN));
    let to = time::local(ws.zone, (to_date + Days::new(1)).and_time(NaiveTime::MIN));
    let mut spent: Vec<Spent> = sqlx::query(
        "SELECT task_id, started_at, ended_at FROM focus_sessions WHERE account_id = $1 \
         AND ended_at IS NOT NULL AND started_at >= $2 AND started_at < $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: NaiveDateTime = row.try_get("ended_at")?;
        Ok(Spent {
            task: row.try_get("task_id")?,
            date: time::date_in(started, ws.zone),
            seconds: elapsed(started, ended).max(0.0),
        })
    })
    .collect::<Result<_, sqlx::Error>>()?;
    let focused: Vec<Uuid> = spent.iter().filter_map(|s| s.task).collect();
    let done = tasks::rows(
        &sqlx::query(&format!(
            "SELECT {} FROM tasks WHERE account_id = $1 AND status = 'done' \
             AND completed_at >= $2 AND completed_at < $3 AND NOT (id = ANY($4))",
            tasks::COLUMNS
        ))
        .bind(ws.account_id)
        .bind(from)
        .bind(to)
        .bind(&focused)
        .fetch_all(&mut *conn)
        .await?,
    )?;
    for task in &done {
        if let Some(at) = task.f.completed_at {
            spent.push(Spent {
                task: Some(task.id),
                date: time::date_in(at, ws.zone),
                seconds: task.effective_duration(ws) as f64 * 60.0,
            });
        }
    }
    let mut ids: Vec<Uuid> = spent.iter().filter_map(|s| s.task).collect();
    ids.sort();
    ids.dedup();
    let projects: HashMap<Uuid, Uuid> = sqlx::query(
        "SELECT id, project_id FROM tasks WHERE account_id = $1 AND id = ANY($2) \
         AND project_id IS NOT NULL",
    )
    .bind(ws.account_id)
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| Ok((row.try_get("id")?, row.try_get("project_id")?)))
    .collect::<Result<_, sqlx::Error>>()?;
    let project_ids: Vec<Uuid> = projects.values().copied().collect();
    let names = project_labels(conn, &project_ids).await?;
    let tags = crate::tags::names(conn, "Task", &ids).await?;
    Ok(tally(from_date, to_date, &spent, &projects, &names, &tags))
}

fn tally(
    from: NaiveDate,
    to: NaiveDate,
    spent: &[Spent],
    projects: &HashMap<Uuid, Uuid>,
    names: &HashMap<Uuid, ProjectLabel>,
    tags: &HashMap<Uuid, Vec<String>>,
) -> TimeReport {
    let mut by_day: Vec<(NaiveDate, f64)> = from
        .iter_days()
        .take_while(|d| *d <= to)
        .map(|d| (d, 0.0))
        .collect();
    let mut by_project: Vec<(Option<Uuid>, f64, Vec<Uuid>)> = Vec::new();
    let mut by_tag: Vec<(String, f64)> = Vec::new();
    for s in spent {
        if let Some(day) = by_day.iter_mut().find(|d| d.0 == s.date) {
            day.1 += s.seconds;
        }
        let project = s.task.and_then(|t| projects.get(&t).copied());
        let group = match by_project.iter_mut().position(|p| p.0 == project) {
            Some(i) => &mut by_project[i],
            None => {
                by_project.push((project, 0.0, Vec::new()));
                by_project.last_mut().expect("just pushed")
            }
        };
        group.1 += s.seconds;
        if let Some(task) = s.task.filter(|t| !group.2.contains(t)) {
            group.2.push(task);
        }
        for tag in s.task.and_then(|t| tags.get(&t)).into_iter().flatten() {
            match by_tag.iter_mut().find(|g| g.0 == *tag) {
                Some(g) => g.1 += s.seconds,
                None => by_tag.push((tag.clone(), s.seconds)),
            }
        }
    }
    let by_project = project_rows(
        by_project
            .into_iter()
            .map(|(id, seconds, tasks)| (id, minutes(seconds), tasks.len())),
        names,
    );
    let mut by_tag: Vec<(String, i64)> = by_tag
        .into_iter()
        .map(|(tag, seconds)| (tag, minutes(seconds)))
        .collect();
    by_tag.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    TimeReport {
        from,
        to,
        total: minutes(spent.iter().map(|s| s.seconds).sum()),
        by_day: by_day.into_iter().map(|(d, s)| (d, minutes(s))).collect(),
        by_project,
        by_tag,
    }
}

/// What `ReportMailer#daily` reads from `Day`.
pub(crate) struct Day {
    /// Each root task done that day: title and project name.
    pub done: Vec<(String, Option<String>)>,
    pub focus_minutes: i64,
    /// Overdue then due open task titles.
    pub still_open: Vec<String>,
}

pub(crate) async fn day(
    conn: &mut PgConnection,
    ws: &Ws,
    date: NaiveDate,
) -> Result<Day, sqlx::Error> {
    let (from, to) = tasks::day_range(date, ws.zone);
    let done = sqlx::query(
        "SELECT tasks.title, projects.name FROM tasks \
         LEFT JOIN projects ON projects.id = tasks.project_id \
         WHERE tasks.account_id = $1 AND tasks.parent_id IS NULL AND tasks.status = 'done' \
         AND tasks.completed_at BETWEEN $2 AND $3 ORDER BY tasks.completed_at",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| Ok((row.try_get("title")?, row.try_get("name")?)))
    .collect::<Result<_, sqlx::Error>>()?;
    let now = time::now();
    let focus_seconds: f64 = sqlx::query(
        "SELECT started_at, ended_at FROM focus_sessions WHERE account_id = $1 \
         AND ended_at IS NOT NULL AND started_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?
    .iter()
    .map(|row| {
        let started: NaiveDateTime = row.try_get("started_at")?;
        let ended: Option<NaiveDateTime> = row.try_get("ended_at")?;
        Ok(elapsed(started, ended.unwrap_or(now)) / 60.0)
    })
    .sum::<Result<f64, sqlx::Error>>()?;
    let mut still_open: Vec<String> = sqlx::query_scalar(
        "SELECT title FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
         AND status NOT IN ('done', 'wont_do') AND due_on < $2 ORDER BY due_on",
    )
    .bind(ws.account_id)
    .bind(date)
    .fetch_all(&mut *conn)
    .await?;
    still_open.extend(
        sqlx::query_scalar::<_, String>(
            "SELECT title FROM tasks WHERE account_id = $1 AND parent_id IS NULL \
             AND status NOT IN ('done', 'wont_do') AND scheduled_at IS NULL AND due_on = $2 \
             ORDER BY position, created_at",
        )
        .bind(ws.account_id)
        .bind(date)
        .fetch_all(&mut *conn)
        .await?,
    );
    Ok(Day {
        done,
        focus_minutes: focus_seconds.round() as i64,
        still_open,
    })
}

/// The onboarded workspaces, each with its zone.
pub(crate) async fn onboarded(pool: &PgPool) -> Result<Vec<(Account, Ws)>, sqlx::Error> {
    sqlx::query(
        "SELECT id, name, preferences, onboarded_at FROM accounts \
         WHERE onboarded_at IS NOT NULL ORDER BY id",
    )
    .fetch_all(pool)
    .await?
    .iter()
    .map(|row| {
        let account = Account {
            id: row.try_get("id")?,
            name: row.try_get("name")?,
            preferences: row.try_get("preferences")?,
            onboarded_at: row.try_get("onboarded_at")?,
        };
        let zone = time::zone(&preferences::text(&preferences::get(
            &account.preferences,
            "timezone",
        )));
        let ws = Ws::new(&account, zone);
        Ok((account, ws))
    })
    .collect()
}

/// The members of `account_id` who have the report email `key` switched on
/// in their own preferences.
async fn recipients(pool: &PgPool, account_id: Uuid, key: &str) -> Result<Vec<Uuid>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT user_id, preferences FROM memberships WHERE account_id = $1 \
         ORDER BY created_at, id",
    )
    .bind(account_id)
    .fetch_all(pool)
    .await?;
    let mut users = Vec::new();
    for row in rows {
        let prefs: Value = row.try_get("preferences")?;
        if preferences::boolean(&preferences::get(&prefs, key)) {
            users.push(row.try_get("user_id")?);
        }
    }
    Ok(users)
}

/// How often `DailyReportJob` runs (`queue::recurring`).
pub(crate) const DAILY_EVERY_MINUTES: u32 = 15;

/// The day whose workday ended at `work_end` ("HH:MM"), when `now` is the
/// first run at or after that time; an end shortly before midnight is
/// caught by the run after it.
fn workday_just_ended(now: NaiveDateTime, work_end: &str) -> Option<NaiveDate> {
    let end = NaiveTime::parse_from_str(work_end, "%H:%M").ok()?;
    let now = now.with_second(0)?.with_nanosecond(0)?;
    let ended = now.date().and_time(end);
    [ended, ended - Days::new(1)].into_iter().find_map(|at| {
        let after = now - at;
        (after >= chrono::TimeDelta::zero()
            && after < chrono::TimeDelta::minutes(DAILY_EVERY_MINUTES.into()))
        .then(|| at.date())
    })
}

/// How late a report job may run and still send for its slot.
const LATE_LIMIT: chrono::TimeDelta = chrono::TimeDelta::hours(3);

/// The slot (UTC) a recurring job was queued for, from `args.slot`, or
/// `now` for a job queued without one.
fn slot_of(args: &Value, now: NaiveDateTime) -> NaiveDateTime {
    args.get("slot")
        .and_then(Value::as_str)
        .and_then(|at| NaiveDateTime::parse_from_str(at, queue::SLOT_FORMAT).ok())
        .unwrap_or(now)
}

/// The workday a `DailyReportJob` for `slot` (UTC) reports on in `zone`:
/// the one whose end that slot is the first run after, unless the job runs
/// at `now` more than [`LATE_LIMIT`] after its slot.
fn daily_date(
    slot: NaiveDateTime,
    now: NaiveDateTime,
    zone: chrono_tz::Tz,
    work_end: &str,
) -> Option<NaiveDate> {
    if now - slot > LATE_LIMIT {
        return None;
    }
    workday_just_ended(zone.from_utc_datetime(&slot).naive_local(), work_end)
}

/// The Sunday a `WeeklyReportJob` for `slot` (UTC) sends for, when the
/// slot falls on Sunday between 18:00 and 19:00 in `zone`, unless the job
/// runs at `now` more than [`LATE_LIMIT`] after its slot.
fn weekly_date(slot: NaiveDateTime, now: NaiveDateTime, zone: chrono_tz::Tz) -> Option<NaiveDate> {
    if now - slot > LATE_LIMIT {
        return None;
    }
    let local = zone.from_utc_datetime(&slot).naive_local();
    (local.weekday() == chrono::Weekday::Sun && local.hour() == 18).then(|| local.date())
}

/// Queues the `mail` about `date` for each member of `account` who has
/// `kind` switched on, once per `key` day: the record and the mail job are
/// written together.
async fn mail_once(
    pool: &PgPool,
    account: Uuid,
    kind: &str,
    mail: &'static str,
    key: NaiveDate,
    date: NaiveDate,
) -> Result<(), Failure> {
    for user in recipients(pool, account, kind).await? {
        let mut tx = pool.begin().await?;
        if claim_delivery(&mut tx, account, Some(user), key, kind).await? {
            let args = json!({ "user_id": user, "account_id": account, "date": date.to_string() });
            queue::enqueue(&mut tx, Job::new(mail, args)).await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

/// Records that the `kind` report for `date` went to `user` (or, with
/// `None`, to the workspace). False when it already had.
async fn claim_delivery(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    date: NaiveDate,
    kind: &str,
) -> Result<bool, sqlx::Error> {
    let inserted = sqlx::query(
        "INSERT INTO report_deliveries (account_id, user_id, local_date, kind, created_at) \
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
    )
    .bind(account)
    .bind(user)
    .bind(date)
    .bind(kind)
    .bind(time::now())
    .execute(conn)
    .await?
    .rows_affected();
    Ok(inserted > 0)
}

/// `DailyReportJob`: once the workday has ended in a workspace's zone, the
/// members who asked for it get the day's summary, and Slack gets the next
/// day's plan, each once per workday. A job decides from the slot it was
/// queued for (`args.slot`), so one that runs late still sends for it.
pub(crate) async fn daily(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let now = time::now();
    let slot = slot_of(args, now);
    for (account, ws) in onboarded(pool).await? {
        let work_end = preferences::text(&preferences::get(&account.preferences, "work_end"));
        let Some(date) = daily_date(slot, now, ws.zone, &work_end) else {
            continue;
        };
        let (kind, mail) = ("daily_report_email", jobs::DAILY_REPORT_MAIL);
        mail_once(pool, account.id, kind, mail, date, date).await?;
        let claimed: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO report_deliveries (account_id, user_id, local_date, kind, created_at, \
             state, claimed_at) VALUES ($1, NULL, $2, $3, $4, 'sending', $4) \
             ON CONFLICT DO NOTHING RETURNING id",
        )
        .bind(account.id)
        .bind(date)
        .bind(DAILY_PLAN)
        .bind(time::now())
        .fetch_optional(pool)
        .await?;
        if let Some(id) = claimed {
            post_plan(pool, id, account.id, date).await?;
        }
    }
    retry_plans(pool).await
}

const DAILY_PLAN: &str = "daily_plan";

/// How many times a workday's Slack plan is posted before it is given up.
const PLAN_ATTEMPTS: i32 = 3;

/// A plan claimed this long ago and still `sending` was left by a job that
/// stopped, and is tried again.
const ABANDONED_AFTER: chrono::TimeDelta = chrono::TimeDelta::minutes(10);

/// Posts the plan for the day after `date` for a claimed delivery, and marks
/// it `sent` or `failed`.
async fn post_plan(pool: &PgPool, id: Uuid, account: Uuid, date: NaiveDate) -> Result<(), Failure> {
    let posted = match date.succ_opt() {
        Some(tomorrow) => integrations::post_daily_plan(pool, account, tomorrow).await,
        None => Ok(()),
    };
    // Rails rescues nothing here, so one workspace's Slack error stops the
    // run; logging it lets the others go on.
    if let Err(error) = &posted {
        tracing::warn!(%account, ?error, "daily plan not posted");
    }
    sqlx::query("UPDATE report_deliveries SET state = $2 WHERE id = $1")
        .bind(id)
        .bind(if posted.is_ok() { "sent" } else { "failed" })
        .execute(pool)
        .await?;
    Ok(())
}

/// Tries again the plans that failed, or that a stopped job left
/// `sending`, while they are within the late limit of their first claim
/// and have attempts left. Each is claimed again before it is posted, so
/// two jobs never post the same one.
async fn retry_plans(pool: &PgPool) -> Result<(), Failure> {
    let now = time::now();
    let due: Vec<(Uuid, Uuid, NaiveDate)> = sqlx::query_as(
        "UPDATE report_deliveries SET state = 'sending', claimed_at = $1, attempts = attempts + 1 \
         WHERE kind = $2 AND attempts < $3 AND created_at > $4 \
         AND (state = 'failed' OR (state = 'sending' AND claimed_at < $5)) \
         RETURNING id, account_id, local_date",
    )
    .bind(now)
    .bind(DAILY_PLAN)
    .bind(PLAN_ATTEMPTS)
    .bind(now - LATE_LIMIT)
    .bind(now - ABANDONED_AFTER)
    .fetch_all(pool)
    .await?;
    for (id, account, date) in due {
        post_plan(pool, id, account, date).await?;
    }
    Ok(())
}

/// `WeeklyReportJob`: Sunday at 18:00 in the workspace's zone, once per
/// week, decided from the slot the job was queued for as `daily` is.
pub(crate) async fn weekly(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let now = time::now();
    let slot = slot_of(args, now);
    for (account, ws) in onboarded(pool).await? {
        let Some(sunday) = weekly_date(slot, now, ws.zone) else {
            continue;
        };
        let (kind, mail) = ("weekly_report_email", jobs::WEEKLY_REPORT_MAIL);
        // Kept by the Sunday, not the week's last day, so that a
        // `week_start` changed between two slots of that Sunday does not
        // send it again.
        let date = ending_week_day(&account.preferences, sunday);
        mail_once(pool, account.id, kind, mail, sunday, date).await?;
    }
    Ok(())
}

/// A day in the week that is ending on `sunday`: a week that starts on
/// Sunday began that day, so its report covers the week before.
fn ending_week_day(prefs: &Value, sunday: NaiveDate) -> NaiveDate {
    if preferences::get(prefs, "week_start").as_str() == Some("sunday") {
        sunday - Days::new(1)
    } else {
        sunday
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_counts_each_task_once_under_its_project_and_each_of_its_tags() {
        let day = |d: u32| NaiveDate::from_ymd_opt(2026, 12, d).unwrap();
        let (essay, lab, loose, site, draft, old) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let spent = [
            Spent {
                task: Some(essay),
                date: day(14),
                seconds: 50.0 * 60.0,
            },
            Spent {
                task: Some(essay),
                date: day(15),
                seconds: 25.0 * 60.0,
            },
            Spent {
                task: Some(lab),
                date: day(15),
                seconds: 30.0 * 60.0,
            },
            Spent {
                task: Some(loose),
                date: day(16),
                seconds: 20.0 * 60.0,
            },
            Spent {
                task: None,
                date: day(16),
                seconds: 15.0 * 60.0,
            },
            Spent {
                task: Some(draft),
                date: day(17),
                seconds: 10.0 * 60.0,
            },
        ];
        let projects = HashMap::from([(essay, site), (lab, site), (draft, old)]);
        let label = |keyword: Option<&str>, archived| ProjectLabel {
            name: "Thesis".to_string(),
            keyword: keyword.map(str::to_string),
            archived,
        };
        let names = HashMap::from([
            (site, label(Some("thesis"), false)),
            (old, label(None, true)),
        ]);
        let tags = HashMap::from([
            (essay, vec!["writing".to_string(), "uni".to_string()]),
            (lab, vec!["uni".to_string()]),
        ]);
        let report = tally(day(14), day(17), &spent, &projects, &names, &tags);
        assert_eq!(report.total, 150);
        assert_eq!(
            report.by_day,
            [(day(14), 50), (day(15), 55), (day(16), 35), (day(17), 10)]
        );
        let row = |id, project, minutes, tasks| ProjectTime {
            id,
            project,
            minutes,
            tasks,
        };
        let none = ProjectLabel {
            name: "No project".to_string(),
            keyword: None,
            archived: false,
        };
        assert_eq!(
            report.by_project,
            [
                row(Some(site), label(Some("thesis"), false), 105, 2),
                row(None, none, 35, 1),
                row(Some(old), label(None, true), 10, 1),
            ]
        );
        assert_eq!(
            report.by_tag,
            [("uni".to_string(), 105), ("writing".to_string(), 75)]
        );
    }

    #[test]
    fn the_weekly_report_keeps_two_projects_with_one_name_apart() {
        let (thesis, old) = (Uuid::new_v4(), Uuid::new_v4());
        let label = |keyword: Option<&str>, archived| ProjectLabel {
            name: "Thesis".to_string(),
            keyword: keyword.map(str::to_string),
            archived,
        };
        let names = HashMap::from([
            (thesis, label(Some("thesis"), false)),
            (old, label(None, true)),
        ]);
        let done = [
            (Some(thesis), 30),
            (Some(old), 45),
            (None, 20),
            (Some(thesis), 25),
        ];
        let rows = week_projects(done.into_iter(), &names);
        let row = |id, project, minutes, tasks| ProjectTime {
            id,
            project,
            minutes,
            tasks,
        };
        let none = ProjectLabel {
            name: "No project".to_string(),
            keyword: None,
            archived: false,
        };
        assert_eq!(
            rows,
            [
                row(Some(thesis), label(Some("thesis"), false), 55, 2),
                row(Some(old), label(None, true), 45, 1),
                row(None, none, 20, 1),
            ]
        );
    }

    #[test]
    fn the_weekly_report_covers_the_week_ending_on_its_sunday() {
        let sunday = NaiveDate::from_ymd_opt(2026, 11, 29).unwrap();
        let saturday = NaiveDate::from_ymd_opt(2026, 11, 28).unwrap();
        for (week_start, expected) in [("sunday", saturday), ("monday", sunday)] {
            let prefs = json!({ "week_start": week_start });
            assert_eq!(ending_week_day(&prefs, sunday), expected, "{week_start}");
        }
    }

    #[test]
    fn a_weekly_job_reports_on_its_sunday_evening_slot_within_three_hours() {
        let sunday = NaiveDate::from_ymd_opt(2026, 11, 29).unwrap();
        let at = |day: NaiveDate, hm: &str| {
            day.and_time(NaiveTime::parse_from_str(hm, "%H:%M").unwrap())
        };
        let monday = sunday.succ_opt().unwrap();
        let (utc, syd) = (chrono_tz::UTC, chrono_tz::Australia::Sydney);
        for (slot, now, zone, expected) in [
            (at(sunday, "18:00"), at(sunday, "18:00"), utc, Some(sunday)),
            (at(sunday, "18:00"), at(sunday, "20:59"), utc, Some(sunday)),
            (at(sunday, "18:00"), at(sunday, "21:01"), utc, None),
            (at(sunday, "17:00"), at(sunday, "18:00"), utc, None),
            (at(monday, "18:00"), at(monday, "18:00"), utc, None),
            // 07:00 UTC is 18:00 in Sydney (UTC+11).
            (at(sunday, "07:00"), at(sunday, "07:00"), syd, Some(sunday)),
        ] {
            assert_eq!(
                weekly_date(slot, now, zone),
                expected,
                "slot {slot} run at {now} in {zone}"
            );
        }
    }

    #[test]
    fn a_daily_job_reports_on_its_slot_however_late_it_runs_within_three_hours() {
        let day = NaiveDate::from_ymd_opt(2026, 11, 30).unwrap();
        let at = |hm: &str| day.and_time(NaiveTime::parse_from_str(hm, "%H:%M").unwrap());
        let (utc, sydney) = (chrono_tz::UTC, chrono_tz::Australia::Sydney);
        for (slot, now, zone, expected) in [
            ("17:30", "17:30", utc, Some(day)),
            // Busy queue slots: run late, still for the 17:30 slot.
            ("17:30", "20:29", utc, Some(day)),
            ("17:30", "20:31", utc, None),
            // The 17:45 slot is not the first after 17:30, however early it runs.
            ("17:45", "17:45", utc, None),
            // 06:30 UTC is 17:30 in Sydney (UTC+11).
            ("06:30", "06:31", sydney, Some(day)),
        ] {
            let (slot, now) = (at(slot), at(now));
            assert_eq!(
                daily_date(slot, now, zone, "17:30"),
                expected,
                "slot {slot} run at {now} in {zone}"
            );
        }
    }

    #[test]
    fn the_daily_summary_goes_at_the_first_run_after_the_workday_ends() {
        let day = NaiveDate::from_ymd_opt(2026, 11, 30).unwrap();
        let at =
            |d: NaiveDate, hm: &str| d.and_time(NaiveTime::parse_from_str(hm, "%H:%M").unwrap());
        let next = day.succ_opt().unwrap();
        for (work_end, now, expected) in [
            ("17:30", at(day, "17:30"), Some(day)),
            ("17:30", at(day, "17:15"), None),
            ("17:30", at(day, "17:45"), None),
            ("17:20", at(day, "17:30"), Some(day)),
            ("17:00", at(day, "18:00"), None),
            ("23:50", at(next, "00:00"), Some(day)),
            ("23:50", at(day, "23:45"), None),
            ("late", at(day, "17:00"), None),
        ] {
            assert_eq!(
                workday_just_ended(now, work_end),
                expected,
                "{work_end} at {now}"
            );
        }
    }
}
