//! The look for moments to ask about, once a day for each member, from 08:00
//! on their clock. What counts as a moment is
//! `aquamarine_core::moments`; here is what the server knows, and who is asked.
//! Where the server can't read everything it does nothing, and the member's
//! device looks (`clients/app/src/device_moments.ts`).
//!
//! `AsksDueJob` finds the members, and `AskLookJob` looks for one. It runs
//! again each hour while a card waits, to take back one that has a plan since.
use std::sync::Arc;

use aquamarine_core::moments::{self, Event, Facts, Moment, Project, Rec, Task};
use aquamarine_core::recurrence::{Freq, Rule};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, Timelike};
use chrono_tz::Tz;
use futures_util::TryStreamExt;
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, PgPool};
use uuid::Uuid;

use super::{Ask, Taken};
use crate::queue::{self, Failure, Job};
use crate::routes::ai::{asks_words, left_off, member_questions};
use crate::routes::extension_records::{self, Records};
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::notifications::{self, ForMember};
use crate::routes::{calendar, extensions, identity};
use crate::{ApiError, jobs, preferences, recurrence, time};

/// The hours on the member's clock in which a card may come.
const HOURS: std::ops::Range<u32> = 8..20;
/// Those in which someone who is away is told of a birthday.
const EARLY: std::ops::Range<u32> = 8..10;
/// Nobody who has not opened the app for this long is asked: the cards would
/// pile up.
const AWAY_DAYS: i64 = 3;
const NEW_DAYS: i64 = 1;
/// A member is asked about a month or a year after this many days, with this
/// many tasks and notes.
const SETTLED_DAYS: i64 = 7;
const SETTLED_RECORDS: i64 = 5;
/// How far back closed tasks are read, and which days of the calendar.
const TASK_DAYS: i64 = 60;
const EVENTS_BACK: i64 = 7;
const EVENTS_AHEAD: i64 = 31;
const EVENTS: usize = 2_000;

#[derive(FromRow)]
struct Row {
    account_id: Uuid,
    user_id: Uuid,
    workspace: Value,
    member: Value,
    joined: NaiveDateTime,
    seen: Option<NaiveDateTime>,
    checked: Option<NaiveDate>,
    waits: bool,
}

struct Member {
    account: Uuid,
    user: Uuid,
    preferences: Value,
    zone: Tz,
    joined: NaiveDateTime,
    seen: Option<NaiveDateTime>,
    checked: Option<NaiveDate>,
    /// Whether a card waits.
    waits: bool,
}

impl From<Row> for Member {
    fn from(row: Row) -> Self {
        let preferences = preferences::merge(&row.workspace, &row.member);
        Self {
            account: row.account_id,
            user: row.user_id,
            zone: time::zone_of(&preferences),
            preferences,
            joined: row.joined,
            seen: row.seen,
            checked: row.checked,
            waits: row.waits,
        }
    }
}

impl Member {
    fn away(&self, now: NaiveDateTime) -> bool {
        self.seen
            .is_some_and(|at| at < now - TimeDelta::days(AWAY_DAYS))
    }

    fn due(&self, now: NaiveDateTime) -> bool {
        let hour = time::wall(now, self.zone).hour();
        let today = time::date_in(now, self.zone);
        self.joined <= now - TimeDelta::days(NEW_DAYS)
            && match self.away(now) {
                true => EARLY.contains(&hour),
                false => {
                    HOURS.contains(&hour)
                        && (self.waits || self.checked.is_none_or(|day| day < today))
                }
            }
    }

    fn uses(&self, extension: &str) -> bool {
        extensions::enabled_for(&self.preferences, extension)
    }
}

async fn members(
    conn: &mut PgConnection,
    one: Option<(Uuid, Uuid)>,
) -> Result<Vec<Member>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT m.account_id, m.user_id, a.preferences AS workspace, m.preferences AS member, \
           m.created_at AS joined, m.asks_checked_on AS checked, \
           (SELECT p.last_seen_at FROM member_presence p \
             WHERE p.account_id = m.account_id AND p.user_id = m.user_id) AS seen, \
           EXISTS (SELECT 1 FROM asks k WHERE k.account_id = m.account_id AND k.user_id = m.user_id \
             AND k.card IS NOT NULL AND k.outcome IS NULL AND k.until >= current_date - 1) AS waits \
         FROM memberships m JOIN accounts a ON a.id = m.account_id JOIN users u ON u.id = m.user_id \
         WHERE NOT u.is_agent AND ($1::uuid IS NULL OR m.account_id = $1 AND m.user_id = $2)",
    )
    .bind(one.map(|(account, _)| account))
    .bind(one.map(|(_, user)| user))
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(Member::from).collect())
}

/// `AsksDueJob`, each hour.
pub(crate) async fn queue_due(pool: &PgPool) -> Result<(), Failure> {
    let mut conn = pool.acquire().await?;
    let now = time::now();
    for member in members(&mut conn, None).await? {
        if member.due(now) {
            let args = json!({ "account": member.account, "user": member.user });
            queue::enqueue(&mut conn, Job::new(jobs::ASK_LOOK, args)).await?;
        }
    }
    Ok(())
}

/// `AskLookJob`: looks for moments of `args.user`.
pub(crate) async fn look(pool: &PgPool, args: &Value) -> Result<(), Failure> {
    let id = |key: &str| args[key].as_str().and_then(|id| Uuid::parse_str(id).ok());
    let (Some(account), Some(user)) = (id("account"), id("user")) else {
        return Ok(());
    };
    let mut conn = pool.acquire().await?;
    let now = time::now();
    let member = members(&mut conn, Some((account, user))).await?.pop();
    let Some(member) = member.filter(|member| member.due(now)) else {
        return Ok(());
    };
    if super::sealed(&mut conn, account).await? {
        return Ok(());
    }
    let facts = gather(&mut conn, &member, now).await?;
    let mut found = moments::find(&facts);
    drop_sad(&mut conn, &member, &mut found).await?;
    withdraw(&mut conn, &member, &found, now).await?;
    let asleep = preferences::get(&member.preferences, "background_paused") == json!(true);
    let away = member.away(now);
    if asleep || !away && !first_today(&mut conn, &member, now).await? {
        return Ok(());
    }
    let paused = super::pauses(&mut conn, account, user, member.zone, now).await?;
    let mut new = Vec::new();
    for moment in found {
        let kind = json!(moment.kind);
        let kind = kind.as_str().unwrap_or_default();
        if away && moment.tell.is_none()
            || paused.contains_key(kind)
            || !super::on(&member.preferences, kind)
            || sad(&mut conn, account, &moment.names).await?
        {
            continue;
        }
        let card = json!(moment.card);
        let ask = Ask {
            kind,
            key: &moment.key,
            after: moment.after.as_deref(),
            card: Some(&card),
            until: Some(moment.until),
        };
        let mut tx = pool.begin().await?;
        // Encrypted meanwhile: no words of it are kept.
        left_off::lock_accounts(&mut tx, &[account]).await?;
        if super::sealed(&mut tx, account).await? {
            return Ok(());
        }
        match super::take(&mut tx, (account, user), member.zone, now, ask).await? {
            Taken::Full => break,
            Taken::Before => continue,
            Taken::Yes(id) => {
                if let Some(title) = &moment.tell {
                    let n = ForMember {
                        account,
                        user,
                        kind: notifications::BIRTHDAY,
                        title,
                        body: None,
                        path: &format!("/{account}/today"),
                    };
                    notifications::notify_member(&mut tx, n).await?;
                }
                member_questions::tell(&mut tx, account, user).await?;
                tx.commit().await?;
                new.push((id, moment));
            }
        }
    }
    drop(conn);
    // The card shows as it is until the model has answered.
    for (id, moment) in new {
        asks_words::word(pool, (account, user), id, &moment, facts.today).await?;
    }
    Ok(())
}

/// Takes today's look. Only one a day gets it, also when it is queued twice.
async fn first_today(
    conn: &mut PgConnection,
    member: &Member,
    now: NaiveDateTime,
) -> Result<bool, sqlx::Error> {
    let mine = sqlx::query(
        "UPDATE memberships SET asks_checked_on = $3 WHERE account_id = $1 AND user_id = $2 \
         AND (asks_checked_on IS NULL OR asks_checked_on < $3)",
    )
    .bind(member.account)
    .bind(member.user)
    .bind(time::date_in(now, member.zone))
    .execute(conn)
    .await?;
    Ok(mine.rows_affected() > 0)
}

/// Takes those out of `found` that wait with a card and that a note since made
/// sad. The others are held against the notes before they are asked about.
async fn drop_sad(
    conn: &mut PgConnection,
    member: &Member,
    found: &mut Vec<Moment>,
) -> Result<(), sqlx::Error> {
    let waiting: Vec<String> = sqlx::query_scalar(
        "SELECT key FROM asks WHERE account_id = $1 AND user_id = $2 AND card IS NOT NULL \
         AND outcome IS NULL",
    )
    .bind(member.account)
    .bind(member.user)
    .fetch_all(&mut *conn)
    .await?;
    for key in waiting {
        let at = found.iter().position(|m| m.key == key);
        if let Some(at) = at
            && sad(conn, member.account, &found[at].names).await?
        {
            found.remove(at);
        }
    }
    Ok(())
}

/// Takes back the cards whose moment is gone, such as with a plan made since.
/// Nobody decided on them, so that is no dismissal.
async fn withdraw(
    conn: &mut PgConnection,
    member: &Member,
    found: &[Moment],
    now: NaiveDateTime,
) -> Result<(), sqlx::Error> {
    let keys: Vec<&str> = found.iter().map(|m| m.key.as_str()).collect();
    let gone = sqlx::query(
        "UPDATE asks SET outcome = 'withdrawn', decided_at = $4 WHERE account_id = $1 \
         AND user_id = $2 AND card IS NOT NULL AND outcome IS NULL AND key <> ALL($3)",
    )
    .bind(member.account)
    .bind(member.user)
    .bind(&keys)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    if gone.rows_affected() > 0 {
        member_questions::tell(conn, member.account, member.user).await?;
    }
    Ok(())
}

/// Whether a note of the workspace that names a person touches death or
/// conflict: any note, whoever wrote it and however old.
async fn sad(
    conn: &mut PgConnection,
    account: Uuid,
    names: &[String],
) -> Result<bool, sqlx::Error> {
    if names.is_empty() {
        return Ok(false);
    }
    // Not every database lowers a letter such as É, so it looks for the longest
    // part without one.
    let cased = |c: char| !c.is_ascii() && (c.is_lowercase() || c.is_uppercase());
    let parts: Vec<&str> = names
        .iter()
        .filter_map(|name| name.split(cased).max_by_key(|part| part.len()))
        .collect();
    let mut rows = sqlx::query_scalar::<_, String>(
        "SELECT title || E'\\n' || body FROM pages WHERE account_id = $1 AND ciphertext IS NULL \
         AND EXISTS (SELECT 1 FROM unnest($2::text[]) n WHERE strpos(lower(title || E'\\n' || body), n) > 0)",
    )
    .bind(account)
    .bind(parts)
    .fetch(conn);
    while let Some(text) = rows.try_next().await? {
        if moments::names_any(&text, names) && moments::touchy(&text) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The records of a collection that the member uses, without what came in from
/// outside. None where it isn't there.
async fn records(
    conn: &mut PgConnection,
    member: &Member,
    extension: &str,
    collection: &str,
) -> Result<Vec<Rec>, ApiError> {
    if !member.uses(extension) {
        return Ok(Vec::new());
    }
    let install = extensions::find(conn, member.account, extension).await?;
    let Some(install) = install.filter(|i| i.collection(collection)) else {
        return Ok(Vec::new());
    };
    let records = Records {
        account_id: member.account,
        zone: member.zone,
        install,
        collection: collection.to_string(),
        keys: None,
        at_rest: crate::encryption::key()?.clone(),
        merges: Arc::new(identity::standing(conn, member.account).await?),
    };
    extension_records::scan(conn, &records, None, None, |record| {
        (!record.untrusted).then(|| Rec {
            id: record.id.to_string(),
            data: record.data,
            made: None,
        })
    })
    .await
}

/// Whether the member has the extension on, with `collection`.
async fn has(
    conn: &mut PgConnection,
    member: &Member,
    extension: &str,
    collection: &str,
) -> Result<bool, ApiError> {
    let install = extensions::find(conn, member.account, extension).await?;
    Ok(member.uses(extension) && install.is_some_and(|i| i.collection(collection)))
}

async fn gather(
    conn: &mut PgConnection,
    member: &Member,
    now: NaiveDateTime,
) -> Result<Facts, ApiError> {
    let (account, user, zone) = (member.account, member.user, member.zone);
    let today = time::date_in(now, zone);
    let text = |key: &str| preferences::text(&preferences::get(&member.preferences, key));
    let mut goals = records(conn, member, "goals", "goals").await?;
    let made: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, created_at FROM extension_records WHERE account_id = $1 AND extension_id = 'goals'",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    for goal in &mut goals {
        let at = made.iter().find(|(id, _)| id.to_string() == goal.id);
        goal.made = at.map(|(_, at)| time::date_in(*at, zone));
    }
    let kept_goals: Vec<String> = sqlx::query_scalar(
        "SELECT goal_id::text FROM goal_keepers WHERE account_id = $1 AND user_id = $2 AND active",
    )
    .bind(account)
    .bind(user)
    .fetch_all(&mut *conn)
    .await?;
    let settled: bool = sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM tasks WHERE account_id = $1) \
           + (SELECT count(*) FROM pages WHERE account_id = $1 AND NOT template) >= $2",
    )
    .bind(account)
    .bind(SETTLED_RECORDS)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Facts {
        today,
        month_first: text("date_format").to_lowercase().starts_with('m'),
        twelve_hour: text("time_format") == "12h",
        goals_on: has(conn, member, "goals", "goals").await?,
        study_on: has(conn, member, "study", "courses").await?,
        settled: settled && member.joined <= now - TimeDelta::days(SETTLED_DAYS),
        people: records(conn, member, "people", "people").await?,
        interactions: records(conn, member, "people", "interactions").await?,
        goals,
        kept_goals,
        courses: records(conn, member, "study", "courses").await?,
        assessments: records(conn, member, "study", "assessments").await?,
        // An older Study has none.
        terms: records(conn, member, "study", "terms").await?,
        subscriptions: records(conn, member, "subscriptions", "subscriptions").await?,
        projects: projects(conn, account, zone).await?,
        tasks: tasks(conn, member, now).await?,
        events: events(conn, account, zone, today).await?,
    })
}

async fn projects(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
) -> Result<Vec<Project>, sqlx::Error> {
    let rows: Vec<(Uuid, String, NaiveDateTime)> = sqlx::query_as(&format!(
        "SELECT projects.id, projects.name::text, projects.created_at FROM projects \
         WHERE projects.account_id = $1 AND projects.archived_at IS NULL AND {PROJECT_SHOWN}"
    ))
    .bind(account)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, name, at)| Project {
            id: id.to_string(),
            name,
            made: Some(time::date_in(at, zone)),
        })
        .collect())
}

#[derive(FromRow)]
struct TaskRow {
    id: Uuid,
    title: String,
    project_id: Option<Uuid>,
    tags: Vec<String>,
    record_refs: Vec<String>,
    due_on: Option<NaiveDate>,
    scheduled_at: Option<NaiveDateTime>,
    open: bool,
    touched: Option<NaiveDateTime>,
}

/// The tasks of the member and of nobody.
async fn tasks(
    conn: &mut PgConnection,
    member: &Member,
    now: NaiveDateTime,
) -> Result<Vec<Task>, sqlx::Error> {
    let rows: Vec<TaskRow> = sqlx::query_as(
        "SELECT t.id, t.title::text AS title, t.project_id, t.record_refs::text[] AS record_refs, \
           t.due_on, t.scheduled_at, t.status NOT IN ('done', 'wont_do') AS open, \
           ARRAY(SELECT n.name::text FROM taggings g JOIN tags n ON n.id = g.tag_id \
             WHERE g.taggable_type = 'Task' AND g.taggable_id = t.id) AS tags, \
           GREATEST(t.updated_at, t.completed_at, \
             (SELECT max(f.started_at) FROM focus_sessions f WHERE f.task_id = t.id)) AS touched \
         FROM tasks t WHERE t.account_id = $1 AND (t.assignee_id IS NULL OR t.assignee_id = $2) \
           AND (t.status NOT IN ('done', 'wont_do') OR t.updated_at > $3)",
    )
    .bind(member.account)
    .bind(member.user)
    .bind(now - TimeDelta::days(TASK_DAYS))
    .fetch_all(conn)
    .await?;
    let day = |at: NaiveDateTime| time::date_in(at, member.zone);
    Ok(rows
        .into_iter()
        .map(|t| Task {
            id: t.id.to_string(),
            title: t.title,
            project_id: t.project_id.map(|id| id.to_string()),
            tags: t.tags,
            refs: t.record_refs,
            on: t.scheduled_at.map(day).or(t.due_on),
            open: t.open,
            touched: t.touched.map(day),
        })
        .collect())
}

async fn events(
    conn: &mut PgConnection,
    account: Uuid,
    zone: Tz,
    today: NaiveDate,
) -> Result<Vec<Event>, sqlx::Error> {
    let midnight =
        |by: i64| time::local(zone, (today + TimeDelta::days(by)).and_time(NaiveTime::MIN));
    let days = (midnight(-EVENTS_BACK), midnight(EVENTS_AHEAD));
    let found = calendar::occurring_json(conn, account, days, (zone, zone), EVENTS, None).await?;
    Ok(found.into_iter().map(|e| event(e, zone)).collect())
}

/// An event as `GET /calendar` answers it.
fn event(mut e: Value, zone: Tz) -> Event {
    recurrence::name_days(&mut e, zone);
    let text = |key: &str| e[key].as_str().unwrap_or_default().to_string();
    let day = |key: &str| {
        text(key)
            .get(..10)
            .and_then(|d| d.parse::<NaiveDate>().ok())
    };
    let clock = |key: &str| {
        let text = text(key);
        let (h, m) = text.get(11..16)?.split_once(':')?;
        Some(h.parse::<u32>().ok()? * 60 + m.parse::<u32>().ok()?)
    };
    let all_day = e["all_day"] == json!(true);
    let first = day("starts_at");
    let last = day("ends_at").map(|end| match all_day {
        true => end - TimeDelta::days(1),
        false => end,
    });
    let to = clock("ends_at").map(|to| match last > first {
        true => 24 * 60,
        false => to,
    });
    let refs = e["record_refs"].as_array().into_iter().flatten();
    let refs = refs.chain([&e["record_id"]]).filter_map(Value::as_str);
    let filled = |key: &str| Some(text(key)).filter(|t| !t.is_empty());
    let rule = filled("recurrence").map(|rule| match Rule::parse(&rule) {
        Some(rule) if rule.freq == Freq::Weekly && rule.interval == 1 => "weekly",
        Some(rule) if rule.freq == Freq::Yearly => "yearly",
        _ => "other",
    });
    Event {
        id: text("id"),
        title: text("title"),
        first,
        last,
        from: clock("starts_at").filter(|_| !all_day),
        to: to.filter(|_| !all_day),
        location: filled("location").is_some(),
        repeats: rule.map(str::to_string),
        since: day("series_starts_at"),
        refs: refs.map(str::to_string).collect(),
        extension: filled("extension_id"),
        feed: e["feed"]["name"].as_str().map(str::to_string),
    }
}
