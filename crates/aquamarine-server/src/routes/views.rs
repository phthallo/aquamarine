//! The read-only views: `GET /changes`, `/today`, `/search` and `/report`
//! (`Api::V1::ChangesController`, `TodaysController`, `SearchesController`,
//! `ReportsController`, with `Day`, `Week` and `WeeklyReport`).
use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Datelike, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::projects;
use super::records::{self, Event};
use super::tasks::{self, Stored, Ws};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::{ApiError, AppState, preferences, time};

pub struct ChangesController;

impl Controller for ChangesController {
    const PATH: &'static str = "changes";
    const READ: Rule = Rule::AnyRead;
    const WRITE: Rule = Rule::Refused;
}

pub struct TodaysController;

impl Controller for TodaysController {
    const PATH: &'static str = "todays";
    const READ: Rule = Rule::All(&[
        "read:workspace",
        "read:tasks",
        "read:calendar",
        "read:routines",
    ]);
    const WRITE: Rule = Rule::Refused;
}

pub struct SearchesController;

impl Controller for SearchesController {
    const PATH: &'static str = "searches";
    const READ: Rule = Rule::AnyRead;
    const WRITE: Rule = Rule::Refused;
}

pub struct ReportsController;

impl Controller for ReportsController {
    const PATH: &'static str = "reports";
    const READ: Rule = Rule::All(&[
        "read:workspace",
        "read:tasks",
        "read:focus",
        "read:routines",
    ]);
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/changes", get(changes))
        .route("/today", get(today))
        .route("/search", get(search))
        .route("/report", get(report))
}

fn internal() -> ApiError {
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
}

/// `ApiScope::RECORD_FAMILIES`.
fn family(record_type: &str) -> Option<&'static str> {
    Some(match record_type {
        "Account" => "workspace",
        "Page" => "notes",
        "Project" => "projects",
        "Task" => "tasks",
        "CalendarEvent" => "calendar",
        "FocusSession" => "focus",
        "Routine" | "RoutineStep" | "RoutineRun" => "routines",
        "Tag" => "tags",
        "Notification" => "notifications",
        "ExtensionRecord" => "extensions",
        _ => return None,
    })
}

fn can_read<C>(ctx: &Ctx<C>, family: Option<&str>) -> bool {
    match family {
        Some(family) => ctx.session.allows(&format!("read:{family}")),
        None => ctx.session.full(),
    }
}

/// `params[key].present? ? Date.parse(params[key]) : nil`; `Err` for a value
/// `Date.parse` refuses.
fn date_param(params: &Params, key: &str) -> Result<Option<NaiveDate>, ()> {
    match params.get(key) {
        Some(value) if params::present(value) => value
            .as_str()
            .and_then(time::parse_date)
            .map(Some)
            .ok_or(()),
        _ => Ok(None),
    }
}

const CHANGES_LIMIT: i64 = 500;

/// `GET /changes`: what changed after the `since` cursor. A scoped token
/// gets the families it can read, the cursor still passing the rest.
async fn changes(
    ctx: Ctx<ChangesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let since = match params.get("since") {
        None | Some(Value::Null) => 0,
        Some(value @ (Value::String(_) | Value::Number(_))) => preferences::integer(value),
        Some(Value::Bool(_) | Value::Array(_) | Value::Object(_)) => return Err(internal()),
    };
    let ws = Ws::of(&ctx);
    let mut conn = state.pool.acquire().await?;
    let rows = sqlx::query(
        "SELECT id, record_type, record_id, action, created_at FROM changes \
         WHERE account_id = $1 AND id > $2 ORDER BY id LIMIT $3",
    )
    .bind(ws.account_id)
    .bind(since)
    .bind(CHANGES_LIMIT)
    .fetch_all(&mut *conn)
    .await?;
    let cursor = match rows.last() {
        Some(row) => row.try_get::<i64, _>("id")?,
        None => since,
    };
    struct Entry {
        id: i64,
        record_type: String,
        record_id: Uuid,
        action: String,
        at: NaiveDateTime,
    }
    let mut visible = Vec::new();
    for row in &rows {
        let record_type: String = row.try_get("record_type")?;
        if can_read(&ctx, family(&record_type)) {
            visible.push(Entry {
                id: row.try_get("id")?,
                record_type,
                record_id: row.try_get("record_id")?,
                action: row.try_get("action")?,
                at: row.try_get("created_at")?,
            });
        }
    }
    // `Change#record`: none for a deletion or the account itself.
    let wanted = |e: &Entry| e.action != "deleted" && e.record_type != "Account";
    let mut ids: HashMap<&str, Vec<Uuid>> = HashMap::new();
    for entry in visible.iter().filter(|e| wanted(e)) {
        let list = ids.entry(entry.record_type.as_str()).or_default();
        if !list.contains(&entry.record_id) {
            list.push(entry.record_id);
        }
    }
    let mut found: HashMap<&str, HashMap<Uuid, Value>> = HashMap::new();
    for (record_type, list) in ids {
        // Rails' `constantize` raises for a type it has no class for.
        let records = records::by_ids(&mut conn, &ws, record_type, &list)
            .await?
            .ok_or_else(internal)?;
        found.insert(record_type, records);
    }
    let entries: Vec<Value> = visible
        .iter()
        .map(|e| {
            let record = if wanted(e) {
                found
                    .get(e.record_type.as_str())
                    .and_then(|records| records.get(&e.record_id))
                    .cloned()
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            json!({
                "id": e.id,
                "type": e.record_type,
                "record_id": e.record_id.to_string(),
                "action": e.action,
                "at": time::json(e.at, ws.zone),
                "record": record,
            })
        })
        .collect();
    Ok(Json(json!({
        "cursor": cursor,
        "more": rows.len() as i64 == CHANGES_LIMIT,
        "changes": entries,
    })))
}

async fn tasks_where(
    conn: &mut PgConnection,
    ws: &Ws,
    condition: &str,
    date: Option<NaiveDate>,
    range: Option<(NaiveDateTime, NaiveDateTime)>,
) -> Result<Vec<Stored>, sqlx::Error> {
    let sql = format!(
        "SELECT {} FROM tasks WHERE account_id = $1 AND parent_id IS NULL AND {condition}",
        tasks::COLUMNS
    );
    let mut query = sqlx::query(&sql).bind(ws.account_id);
    if let Some(date) = date {
        query = query.bind(date);
    }
    if let Some((from, to)) = range {
        query = query.bind(from).bind(to);
    }
    tasks::rows(&query.fetch_all(&mut *conn).await?)
}

/// `CalendarEvent.occurring`: the one-off events overlapping the range and
/// each yearly event's occurrences in it, by start.
async fn occurring(
    conn: &mut PgConnection,
    ws: &Ws,
    from: NaiveDateTime,
    to: NaiveDateTime,
) -> Result<Vec<Event>, sqlx::Error> {
    let once = sqlx::query(&format!(
        "SELECT {} FROM calendar_events WHERE account_id = $1 AND recurrence IS NULL \
         AND starts_at < $3 AND ends_at > $2 ORDER BY starts_at",
        records::EVENT_COLUMNS
    ))
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let yearly = sqlx::query(&format!(
        "SELECT {} FROM calendar_events WHERE account_id = $1 AND recurrence IS NOT NULL \
         AND starts_at < $2",
        records::EVENT_COLUMNS
    ))
    .bind(ws.account_id)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let mut events = once
        .into_iter()
        .map(Event::from)
        .collect::<Result<Vec<_>, _>>()?;
    let years = time::date_in(from, ws.zone).year() - 1..=time::date_in(to, ws.zone).year();
    for row in yearly {
        let event = Event::from(row)?;
        let first = time::date_in(event.starts_at, ws.zone).year();
        for year in years.clone() {
            let shift = year - first;
            if shift < 0 {
                continue;
            }
            let starts_at = tasks::advance_years(event.starts_at, shift, ws.zone);
            let ends_at = tasks::advance_years(event.ends_at, shift, ws.zone);
            if starts_at < to && ends_at > from {
                events.push(Event {
                    row: event.row.clone(),
                    starts_at,
                    ends_at,
                });
            }
        }
    }
    events.sort_by_key(|e| e.starts_at);
    Ok(events)
}

/// `GET /today`: the date's schedule (`Day`).
async fn today(
    ctx: Ctx<TodaysController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let date = date_param(&params, "date")
        .map_err(|()| internal())?
        .unwrap_or_else(|| time::today(ws.zone));
    let mut conn = state.pool.acquire().await?;
    let (from, to) = tasks::day_range(date, ws.zone);
    let scheduled = tasks_where(
        &mut conn,
        &ws,
        "scheduled_at BETWEEN $2 AND $3 ORDER BY scheduled_at",
        None,
        Some((from, to)),
    )
    .await?;
    let due = tasks_where(
        &mut conn,
        &ws,
        "status <> 'done' AND scheduled_at IS NULL AND due_on = $2 ORDER BY position, created_at",
        Some(date),
        None,
    )
    .await?;
    let overdue = tasks_where(
        &mut conn,
        &ws,
        "status <> 'done' AND due_on < $2 ORDER BY due_on",
        Some(date),
        None,
    )
    .await?;
    let events = occurring(&mut conn, &ws, from, to).await?;
    let weekday = date.format("%A").to_string().to_lowercase();
    let routine_rows = sqlx::query(&format!(
        "SELECT {} FROM routines WHERE account_id = $1 AND archived_at IS NULL \
         ORDER BY position, created_at",
        records::ROUTINE_COLUMNS
    ))
    .bind(ws.account_id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter(|row| {
        row.try_get::<Vec<String>, _>("days")
            .is_ok_and(|days| days.contains(&weekday))
    })
    .collect::<Vec<_>>();
    let inbox_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tasks WHERE account_id = $1 AND parent_id IS NULL AND status = 'inbox'",
    )
    .bind(ws.account_id)
    .fetch_one(&mut *conn)
    .await?;
    let now = time::now();
    let next = scheduled
        .iter()
        .find(|t| {
            t.f.status != "done"
                && t.f
                    .scheduled_at
                    .is_some_and(|at| at + TimeDelta::minutes(t.effective_duration(&ws)) > now)
        })
        .or(due.first())
        .or(overdue.first());
    let next_task = match next {
        Some(task) => json!(tasks::serialize(&mut conn, &ws, std::slice::from_ref(task)).await?[0]),
        None => Value::Null,
    };
    Ok(Json(json!({
        "date": date.to_string(),
        "scheduled": tasks::serialize(&mut conn, &ws, &scheduled).await?,
        "due": tasks::serialize(&mut conn, &ws, &due).await?,
        "overdue": tasks::serialize(&mut conn, &ws, &overdue).await?,
        "events": records::events(&mut conn, ws.zone, &events).await?,
        "routines": records::routines(&mut conn, ws.zone, &routine_rows).await?,
        "inbox_count": inbox_count,
        "next_task": next_task,
    })))
}

const SEARCH_LIMIT: i64 = 20;

/// `sanitize_sql_like`.
fn like(query: &str) -> String {
    let mut escaped = String::with_capacity(query.len() + 2);
    escaped.push('%');
    for ch in query.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped.push('%');
    escaped
}

/// `GET /search?q=`: pages, tasks, projects and routines matching the
/// text, each section empty for a family the token cannot read.
async fn search(
    ctx: Ctx<SearchesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let text = params.text("q");
    let query = params::strip(&text);
    if params::blank(query) {
        return Ok(Json(json!({
            "query": query, "pages": [], "tasks": [], "projects": [], "routines": [],
        })));
    }
    let ws = Ws::of(&ctx);
    let pattern = like(query);
    let mut conn = state.pool.acquire().await?;
    let mut pages = Vec::new();
    if can_read(&ctx, Some("notes")) {
        let rows = sqlx::query(&format!(
            "SELECT {} FROM pages WHERE account_id = $1 AND archived_at IS NULL AND kind = 'page' \
             AND (title ILIKE $2 OR body ILIKE $2) ORDER BY updated_at DESC LIMIT $3",
            records::PAGE_COLUMNS
        ))
        .bind(ws.account_id)
        .bind(&pattern)
        .bind(SEARCH_LIMIT)
        .fetch_all(&mut *conn)
        .await?;
        pages = records::pages(&mut conn, ws.zone, &rows, false).await?;
    }
    let mut found_tasks = Vec::new();
    if can_read(&ctx, Some("tasks")) {
        let rows = sqlx::query(&format!(
            "SELECT {} FROM tasks WHERE account_id = $1 AND (title ILIKE $2 OR notes ILIKE $2) \
             ORDER BY status ASC, updated_at DESC LIMIT $3",
            tasks::COLUMNS
        ))
        .bind(ws.account_id)
        .bind(&pattern)
        .bind(SEARCH_LIMIT)
        .fetch_all(&mut *conn)
        .await?;
        let stored = tasks::rows(&rows)?;
        found_tasks = tasks::serialize(&mut conn, &ws, &stored)
            .await?
            .iter()
            .map(|t| json!(t))
            .collect();
    }
    let mut found_projects = Vec::new();
    if can_read(&ctx, Some("projects")) {
        let rows = sqlx::query(&format!(
            "SELECT {} FROM projects WHERE account_id = $1 AND archived_at IS NULL AND name ILIKE $2",
            projects::COLUMNS
        ))
        .bind(ws.account_id)
        .bind(&pattern)
        .fetch_all(&mut *conn)
        .await?;
        for row in &rows {
            found_projects.push(json!(projects::Stored::from(row)?.json(ws.zone)));
        }
    }
    let mut found_routines = Vec::new();
    if can_read(&ctx, Some("routines")) {
        let rows = sqlx::query(&format!(
            "SELECT {} FROM routines WHERE account_id = $1 AND archived_at IS NULL AND name ILIKE $2",
            records::ROUTINE_COLUMNS
        ))
        .bind(ws.account_id)
        .bind(&pattern)
        .fetch_all(&mut *conn)
        .await?;
        found_routines = records::routines(&mut conn, ws.zone, &rows).await?;
    }
    Ok(Json(json!({
        "query": query,
        "pages": pages,
        "tasks": found_tasks,
        "projects": found_projects,
        "routines": found_routines,
    })))
}

/// `FocusSession::FLOW_MINIMUM`, in seconds.
const FLOW_SECONDS: f64 = 1500.0;

fn elapsed(from: NaiveDateTime, to: NaiveDateTime) -> f64 {
    (to - from).num_microseconds().unwrap_or(0) as f64 / 1_000_000.0
}

/// `GET /report`: the figures for the week holding `date` (`WeeklyReport`).
async fn report(
    ctx: Ctx<ReportsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let anchor = match params.get("date") {
        // `Date.parse` raises TypeError, not Date::Error, for a non-string.
        Some(value) if params::present(value) && !value.is_string() => return Err(internal()),
        _ => date_param(&params, "date")
            .map_err(|()| {
                ApiError::with(
                    StatusCode::BAD_REQUEST,
                    json!({ "error": "date must be YYYY-MM-DD" }),
                )
            })?
            .unwrap_or_else(|| time::today(ws.zone)),
    };
    let prefs = &ctx.account.preferences;
    let back = if preferences::get(prefs, "week_start").as_str() == Some("sunday") {
        anchor.weekday().num_days_from_sunday()
    } else {
        anchor.weekday().num_days_from_monday()
    };
    let start = anchor - Days::new(back.into());
    let dates: Vec<NaiveDate> = (0..7).map(|i| start + Days::new(i)).collect();
    let from = time::local(ws.zone, start.and_time(NaiveTime::MIN));
    let to = time::local(ws.zone, (start + Days::new(7)).and_time(NaiveTime::MIN));
    let mut conn = state.pool.acquire().await?;
    let now = time::now();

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
    let flow = |s: &(NaiveDate, f64)| s.1 >= FLOW_SECONDS;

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
    let project_names: HashMap<Uuid, String> =
        sqlx::query("SELECT id, name FROM projects WHERE id = ANY($1)")
            .bind(&project_ids)
            .fetch_all(&mut *conn)
            .await?
            .iter()
            .map(|row| Ok((row.try_get("id")?, row.try_get("name")?)))
            .collect::<Result<_, sqlx::Error>>()?;

    let runs = sqlx::query(
        "SELECT id, routine_id, started_at, finished_at FROM routine_runs WHERE account_id = $1 \
         AND status = 'finished' AND finished_at BETWEEN $2 AND $3",
    )
    .bind(ws.account_id)
    .bind(from)
    .bind(to)
    .fetch_all(&mut *conn)
    .await?;
    let routine_ids = runs
        .iter()
        .map(|r| r.try_get("routine_id"))
        .collect::<Result<Vec<Uuid>, _>>()?;
    let routines: HashMap<Uuid, (String, Option<String>)> =
        sqlx::query("SELECT id, name, icon FROM routines WHERE id = ANY($1)")
            .bind(&routine_ids)
            .fetch_all(&mut *conn)
            .await?
            .iter()
            .map(|row| {
                Ok((
                    row.try_get("id")?,
                    (row.try_get("name")?, row.try_get("icon")?),
                ))
            })
            .collect::<Result<_, sqlx::Error>>()?;

    let minutes = |total: f64| (total / 60.0).round() as i64;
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
                day.iter().filter(|s| flow(s)).count(),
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
    let peak_day = peak.filter(|p| p.1 > 0).map(|p| p.0.to_string());

    let mut by_project: Vec<(String, i64, usize)> = Vec::new();
    for task in &completed {
        let name = task
            .f
            .project_id
            .and_then(|id| project_names.get(&id).cloned())
            .unwrap_or_else(|| "No project".to_string());
        let minutes = task.effective_duration(&ws);
        match by_project.iter_mut().find(|p| p.0 == name) {
            Some(group) => {
                group.1 += minutes;
                group.2 += 1;
            }
            None => by_project.push((name, minutes, 1)),
        }
    }
    by_project.sort_by_key(|p| -p.1);

    let flow_seconds: f64 = sessions.iter().filter(|s| flow(s)).map(|s| s.1).sum();
    let work_days = preferences::get(prefs, "work_days");
    let work_days: Vec<&str> = work_days
        .as_array()
        .map(|days| days.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let hours = preferences::integer(&preferences::get(prefs, "work_end"))
        - preferences::integer(&preferences::get(prefs, "work_start"));
    let working = dates
        .iter()
        .filter(|d| work_days.contains(&d.format("%A").to_string().to_lowercase().as_str()))
        .count() as i64;
    let work_minutes = working * hours * 60;
    let flow_efficiency = if work_minutes == 0 {
        0
    } else {
        ((flow_seconds / 60.0) / work_minutes as f64 * 100.0).round() as i64
    };

    let routine_runs = runs
        .iter()
        .map(|row| {
            let routine_id: Uuid = row.try_get("routine_id")?;
            let (name, icon) = routines.get(&routine_id).cloned().unwrap_or_default();
            let started: NaiveDateTime = row.try_get("started_at")?;
            let finished: Option<NaiveDateTime> = row.try_get("finished_at")?;
            Ok(json!({
                "id": row.try_get::<Uuid, _>("id")?.to_string(),
                "routine_id": routine_id.to_string(),
                "name": name,
                "icon": icon,
                "finished_at": finished.map(|at| time::json(at, ws.zone)),
                "actual_seconds": records::seconds(started, finished.unwrap_or(now)),
            }))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;

    Ok(Json(json!({
        "week": {
            "start": start.to_string(),
            "end": (start + Days::new(6)).to_string(),
            "previous": (start - Days::new(7)).to_string(),
            "next": (start + Days::new(7)).to_string(),
        },
        "empty": sessions.is_empty() && completed.is_empty() && runs.is_empty(),
        "focus_minutes": minutes(sessions.iter().map(|s| s.1).sum()),
        "flow_sessions": sessions.iter().filter(|s| flow(s)).count(),
        "tasks_done": completed.len(),
        "flow_efficiency": flow_efficiency,
        "routines_finished": runs.len(),
        "peak_day": peak_day,
        "by_day": by_day.iter().map(|(date, minutes, flows, done)| json!({
            "date": date.to_string(),
            "focus_minutes": minutes,
            "flow_sessions": flows,
            "tasks_done": done,
        })).collect::<Vec<_>>(),
        "by_project": by_project.iter().map(|(name, minutes, count)| json!({
            "name": name, "minutes": minutes, "tasks": count,
        })).collect::<Vec<_>>(),
        "routine_runs": routine_runs,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_patterns_escape_wildcards() {
        assert_eq!(like(r"50%_off\"), r"%50\%\_off\\%");
    }
}
