//! A saved view shared as a calendar feed (B17).
//!
//! `/view_feeds` makes, stops and resumes the member's feeds; the view
//! itself is their `saved_views` preference. The feed is
//! `GET /feeds/views/<secret>.ics`, which needs no sign-in: the secret is
//! the password, shown once when the feed is made and kept only as its
//! SHA-256. Only tasks and calendar events make feeds, and never encrypted
//! events: the server cannot read them, and the feed must not make it.
use aquamarine_core::api::tasks::Task;
use aquamarine_core::ics::{self, Event, When};
use aquamarine_core::views::TaskFilter;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{DateTime, Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{calendar, sealed, tasks};
use crate::auth::{Account, Controller, Ctx, Rule, token_digest};
use crate::params::Params;
use crate::{ApiError, AppState, preferences, site, time, token};

pub struct ViewFeedsController;

impl Controller for ViewFeedsController {
    const PATH: &'static str = "view_feeds";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

type FeedCtx = Ctx<ViewFeedsController>;

/// `/api/v1` routes.
pub fn router() -> Router<AppState> {
    Router::new()
        .route("/view_feeds", get(index).post(create))
        .route("/view_feeds/{view_id}", delete(stop))
        .route("/view_feeds/{view_id}/resume", post(resume))
}

/// The feed itself, outside `/api/v1`.
pub fn public_router() -> Router<AppState> {
    Router::new().route("/feeds/views/{file}", get(feed))
}

/// The path prefix whose rest is a feed's secret, for the request log.
pub const FEED_PATH: &str = "/feeds/views/";

const TOKEN_LENGTH: usize = 32;
const VIEW_ID_LIMIT: usize = 64;
/// The most records one feed holds.
const FEED_LIMIT: usize = 2000;
/// How far back and ahead a feed places events.
const PAST_DAYS: u64 = 60;
const AHEAD_DAYS: u64 = 400;
/// A fetch is written down at most this often.
const FETCH_NOTE: TimeDelta = TimeDelta::hours(1);

fn unprocessable(message: &str) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, message)
}

async fn membership(conn: &mut PgConnection, ctx: &FeedCtx) -> Result<Uuid, ApiError> {
    sqlx::query_scalar("SELECT id FROM memberships WHERE user_id = $1 AND account_id = $2")
        .bind(ctx.user.id)
        .bind(ctx.account.id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| ApiError::forbidden("only a member of this workspace has feeds"))
}

fn row_json(row: &sqlx::postgres::PgRow, zone: Tz) -> Result<Value, sqlx::Error> {
    let fetched: Option<NaiveDateTime> = row.try_get("fetched_at")?;
    Ok(json!({
        "view_id": row.try_get::<String, _>("view_id")?,
        "created_at": time::json(row.try_get("created_at")?, zone),
        "fetched_at": fetched.map(|f| time::json(f, zone)),
    }))
}

/// `GET /view_feeds`: the member's running feeds, without their links.
async fn index(ctx: FeedCtx, State(state): State<AppState>) -> Result<Json<Vec<Value>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let member = membership(&mut conn, &ctx).await?;
    let rows = sqlx::query(
        "SELECT view_id, created_at, fetched_at FROM view_feeds \
         WHERE membership_id = $1 AND stopped_at IS NULL ORDER BY created_at, id",
    )
    .bind(member)
    .fetch_all(&mut *conn)
    .await?;
    let out = rows
        .iter()
        .map(|r| row_json(r, ctx.zone))
        .collect::<Result<_, _>>()?;
    Ok(Json(out))
}

/// What a saved view feeds, from the member's preference.
#[derive(Debug, PartialEq)]
enum Source {
    Tasks(TaskFilter),
    Events { tag: String },
}

/// The view named `view_id` in merged preferences `prefs`, with its name,
/// when it is one a feed can show.
fn view_source(prefs: &Value, view_id: &str) -> Option<(String, Source)> {
    let view = preferences::get(prefs, "saved_views").get(view_id)?.clone();
    let name = view
        .get("name")
        .and_then(Value::as_str)
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("Saved view")
        .to_string();
    let source = match view.pointer("/source/kind").and_then(Value::as_str)? {
        "tasks" => Source::Tasks(TaskFilter::read(view.get("filter").unwrap_or(&Value::Null))),
        "events" => Source::Events {
            tag: view
                .get("tag")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
        },
        _ => return None,
    };
    Some((name, source))
}

/// `POST /view_feeds` with `view_id`: a feed for one of the member's saved
/// views. Answers its link, the only time the link is shown.
async fn create(
    ctx: FeedCtx,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    if !ctx.session.app() {
        return Err(ApiError::forbidden("feeds are made in the app"));
    }
    let view_id = params.text("view_id");
    if view_id.is_empty() || view_id.chars().count() > VIEW_ID_LIMIT {
        return Err(unprocessable("Name a saved view."));
    }
    let Some((_, source)) = view_source(&ctx.account.preferences, &view_id) else {
        return Err(unprocessable(
            "Only a saved view of tasks or events can be a calendar feed.",
        ));
    };
    let mut tx = state.pool.begin().await?;
    if matches!(source, Source::Events { .. })
        && sealed::current_version(&mut tx, ctx.account.id, "calendar_events")
            .await?
            .is_some()
    {
        return Err(unprocessable(
            "Your calendar is end-to-end encrypted, so it can't be shared as a feed.",
        ));
    }
    let member = membership(&mut tx, &ctx).await?;
    let running: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM view_feeds WHERE membership_id = $1 AND view_id = $2 \
         AND stopped_at IS NULL)",
    )
    .bind(member)
    .bind(&view_id)
    .fetch_one(&mut *tx)
    .await?;
    if running {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This view already has a feed. Stop it to make a new link.",
        ));
    }
    let secret = token::secure_token(TOKEN_LENGTH)?;
    let now = time::now();
    let row = sqlx::query(
        "INSERT INTO view_feeds (membership_id, view_id, token_digest, created_at) \
         VALUES ($1, $2, $3, $4) \
         ON CONFLICT (membership_id, view_id) DO UPDATE SET token_digest = EXCLUDED.token_digest, \
         stopped_at = NULL, fetched_at = NULL, created_at = EXCLUDED.created_at \
         RETURNING view_id, created_at, fetched_at",
    )
    .bind(member)
    .bind(&view_id)
    .bind(token_digest(&secret))
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut out = row_json(&row, ctx.zone)?;
    out["url"] = json!(format!("{}{FEED_PATH}{secret}.ics", site::origin()));
    Ok((StatusCode::CREATED, Json(out)))
}

/// `DELETE /view_feeds/:view_id`: the link stops working. The row stays,
/// so `resume` can bring the same link back.
async fn stop(
    ctx: FeedCtx,
    State(state): State<AppState>,
    Path(view_id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let member = membership(&mut conn, &ctx).await?;
    let done = sqlx::query(
        "UPDATE view_feeds SET stopped_at = $3 WHERE membership_id = $1 AND view_id = $2 \
         AND stopped_at IS NULL",
    )
    .bind(member)
    .bind(&view_id)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `POST /view_feeds/:view_id/resume`: a stopped feed's link works again.
async fn resume(
    ctx: FeedCtx,
    State(state): State<AppState>,
    Path(view_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let member = membership(&mut conn, &ctx).await?;
    let row = sqlx::query(
        "UPDATE view_feeds SET stopped_at = NULL WHERE membership_id = $1 AND view_id = $2 \
         AND stopped_at IS NOT NULL RETURNING view_id, created_at, fetched_at",
    )
    .bind(member)
    .bind(&view_id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Json(row_json(&row, ctx.zone)?))
}

fn missing() -> Response {
    (StatusCode::NOT_FOUND, "Not found").into_response()
}

/// `GET /feeds/views/<secret>.ics`.
async fn feed(
    State(state): State<AppState>,
    Path(file): Path<String>,
) -> Result<Response, ApiError> {
    let Some(secret) = file.strip_suffix(".ics") else {
        return Ok(missing());
    };
    if secret.len() != TOKEN_LENGTH || !secret.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Ok(missing());
    }
    let mut conn = state.pool.acquire().await?;
    let Some(row) = sqlx::query(
        "SELECT f.id, f.view_id, f.fetched_at, m.user_id, m.account_id, m.preferences AS member, \
         a.name AS account_name, a.preferences AS workspace, a.onboarded_at \
         FROM view_feeds f JOIN memberships m ON m.id = f.membership_id \
         JOIN accounts a ON a.id = m.account_id \
         WHERE f.token_digest = $1 AND f.stopped_at IS NULL",
    )
    .bind(token_digest(secret))
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(missing());
    };
    let workspace: Value = row.try_get("workspace")?;
    let member: Value = row.try_get("member")?;
    let prefs = preferences::merge(&workspace, &member);
    let view_id: String = row.try_get("view_id")?;
    let Some((name, source)) = view_source(&prefs, &view_id) else {
        return Ok(missing());
    };
    let account = Account {
        id: row.try_get("account_id")?,
        name: row.try_get("account_name")?,
        preferences: prefs,
        onboarded_at: row.try_get("onboarded_at")?,
    };
    let user: Uuid = row.try_get("user_id")?;
    let zone = time::zone_of(&account.preferences);
    let events = match source {
        Source::Tasks(filter) => task_events(&mut conn, &account, user, zone, &filter).await?,
        Source::Events { tag } => calendar_events(&mut conn, &account, zone, &tag).await?,
    };
    let fetched: Option<NaiveDateTime> = row.try_get("fetched_at")?;
    let now = time::now();
    if fetched.is_none_or(|f| now - f >= FETCH_NOTE) {
        sqlx::query("UPDATE view_feeds SET fetched_at = $2 WHERE id = $1")
            .bind(row.try_get::<Uuid, _>("id")?)
            .bind(now)
            .execute(&mut *conn)
            .await?;
    }
    let mut response = ics::write(&name, &events).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/calendar; charset=utf-8"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=300"),
    );
    headers.insert("x-robots-tag", HeaderValue::from_static("noindex"));
    Ok(response)
}

fn uid(kind: &str, id: &str, extra: Option<&str>) -> String {
    match extra {
        Some(extra) => format!("{kind}-{id}-{extra}@{}", site::host()),
        None => format!("{kind}-{id}@{}", site::host()),
    }
}

/// An API time string as UTC.
fn utc(text: &str) -> Option<NaiveDateTime> {
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.naive_utc())
}

/// The day an API time string falls on in its own offset.
fn local_day(text: &str) -> Option<NaiveDate> {
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|t| t.date_naive())
}

/// The day a task sits on, as the app's views place it: the day it is
/// scheduled for in the workspace's zone, else the day it is due.
fn task_day(task: &Task) -> Option<NaiveDate> {
    match &task.scheduled_at {
        Some(at) => local_day(at),
        None => task
            .due_on
            .as_deref()
            .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()),
    }
}

/// The member's tasks that pass the view's filter and have a day, as the
/// app's Lists shows them to that member.
async fn task_events(
    conn: &mut PgConnection,
    account: &Account,
    user: Uuid,
    zone: Tz,
    filter: &TaskFilter,
) -> Result<Vec<Event>, ApiError> {
    let rows = sqlx::query(&format!(
        "SELECT {} FROM tasks WHERE account_id = $1 \
         AND (due_on IS NOT NULL OR scheduled_at IS NOT NULL) \
         ORDER BY coalesce(scheduled_at::date, due_on), id LIMIT {FEED_LIMIT}",
        tasks::COLUMNS
    ))
    .bind(account.id)
    .fetch_all(&mut *conn)
    .await?;
    let stored = rows
        .iter()
        .map(tasks::Stored::from)
        .collect::<Result<Vec<_>, _>>()?;
    let ws = tasks::Ws::new(account, zone);
    let shared: i64 = sqlx::query_scalar("SELECT count(*) FROM memberships WHERE account_id = $1")
        .bind(account.id)
        .fetch_one(&mut *conn)
        .await?;
    let only_mine = shared > 1
        && preferences::get(&account.preferences, "task_owner").as_str() != Some("everyone");
    let me = user.to_string();
    let found = tasks::serialize(conn, &ws, &stored).await?;
    Ok(found
        .iter()
        .filter(|t| !only_mine || t.assignee_id.as_deref().is_none_or(|a| a == me))
        .filter_map(|t| {
            let day = task_day(t)?;
            let day_text = day.format("%Y-%m-%d").to_string();
            if !filter.matches(t, Some(&day_text)) {
                return None;
            }
            let when = match (&t.scheduled_at, &t.scheduled_end) {
                (Some(start), end) => {
                    let start = utc(start)?;
                    let end = end.as_deref().and_then(utc).unwrap_or(start);
                    When::Utc(start, end)
                }
                (None, _) => When::Days(day, day),
            };
            Some(Event {
                uid: uid("task", &t.id, None),
                summary: t.title.clone(),
                when,
                description: Some(t.notes.clone()),
                location: t.location.clone(),
                url: None,
                stamp: utc(&t.updated_at).unwrap_or_default(),
            })
        })
        .collect())
}

/// The workspace's calendar events from `PAST_DAYS` ago to `AHEAD_DAYS`
/// ahead, each occurrence of a repeating one on its own, less any this
/// server cannot read.
async fn calendar_events(
    conn: &mut PgConnection,
    account: &Account,
    zone: Tz,
    tag: &str,
) -> Result<Vec<Event>, ApiError> {
    let today = time::today(zone);
    let from = time::local(
        zone,
        (today - Days::new(PAST_DAYS)).and_time(NaiveTime::MIN),
    );
    let to = time::local(
        zone,
        (today + Days::new(AHEAD_DAYS)).and_time(NaiveTime::MIN),
    );
    let found =
        calendar::occurring_json(conn, account.id, (from, to), zone, FEED_LIMIT, None).await?;
    Ok(found.iter().filter_map(|e| event_of(e, tag)).collect())
}

/// One occurrence as an iCalendar event; none for an encrypted event or
/// one without the view's tag.
fn event_of(e: &Value, tag: &str) -> Option<Event> {
    let title = e.get("title")?.as_str()?;
    if !tag.is_empty()
        && !e
            .get("tags")
            .and_then(Value::as_array)
            .is_some_and(|t| t.iter().any(|t| t.as_str() == Some(tag)))
    {
        return None;
    }
    let id = e.get("id")?.as_str()?;
    let starts = e.get("starts_at")?.as_str()?;
    let ends = e.get("ends_at")?.as_str()?;
    let when = if e.get("all_day").and_then(Value::as_bool) == Some(true) {
        let first = local_day(starts)?;
        // An all-day event ends at the midnight after its last day.
        let last = DateTime::parse_from_rfc3339(ends)
            .ok()
            .map(|t| (t - TimeDelta::seconds(1)).date_naive())?;
        When::Days(first, last.max(first))
    } else {
        When::Utc(utc(starts)?, utc(ends)?)
    };
    let text = |key: &str| e.get(key).and_then(Value::as_str).map(str::to_string);
    let repeats = e.get("series_starts_at").is_some_and(|s| !s.is_null());
    let occurrence = repeats.then(|| starts.get(..10).unwrap_or(starts));
    Some(Event {
        uid: uid("event", id, occurrence),
        summary: title.to_string(),
        when,
        description: text("description"),
        location: text("location"),
        url: text("meeting_url"),
        stamp: text("updated_at")
            .as_deref()
            .and_then(utc)
            .unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_task_and_event_views_feed() {
        let prefs = json!({"saved_views": {
            "a": {"name": "Bills", "source": {"kind": "tasks"}, "filter": {"tag": "bills"}},
            "b": {"name": "Talks", "source": {"kind": "events"}, "tag": "talk"},
            "c": {"name": "Books", "source": {"kind": "records", "extension": "x", "collection": "y"}},
            "d": {"source": {"kind": "tasks"}}
        }});
        let (name, source) = view_source(&prefs, "a").unwrap();
        assert_eq!(name, "Bills");
        assert!(matches!(source, Source::Tasks(f) if f.tag == "bills" && f.status == "open"));
        assert_eq!(
            view_source(&prefs, "b").unwrap().1,
            Source::Events { tag: "talk".into() }
        );
        assert!(view_source(&prefs, "c").is_none());
        assert!(view_source(&prefs, "missing").is_none());
        assert_eq!(view_source(&prefs, "d").unwrap().0, "Saved view");
    }

    #[test]
    fn events_keep_their_day_and_skip_unreadable_or_untagged_ones() {
        let all_day = json!({"id": "e1", "title": "Holiday", "all_day": true,
            "starts_at": "2026-12-24T00:00:00.000+11:00", "ends_at": "2026-12-26T00:00:00.000+11:00",
            "tags": ["home"], "series_starts_at": null});
        let e = event_of(&all_day, "").unwrap();
        assert_eq!(
            e.when,
            When::Days(
                NaiveDate::from_ymd_opt(2026, 12, 24).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 25).unwrap()
            )
        );
        assert!(event_of(&all_day, "work").is_none());
        let mut sealed = all_day.clone();
        sealed["title"] = Value::Null;
        assert!(event_of(&sealed, "").is_none());
        let timed = json!({"id": "e2", "title": "Standup", "all_day": false,
            "starts_at": "2026-12-21T09:00:00.000+11:00", "ends_at": "2026-12-21T09:15:00.000+11:00",
            "series_starts_at": "2026-12-01T09:00:00.000+11:00"});
        let e = event_of(&timed, "").unwrap();
        assert!(e.uid.starts_with("event-e2-2026-12-21@"));
        assert_eq!(
            e.when,
            When::Utc(
                NaiveDateTime::parse_from_str("2026-12-20 22:00", "%Y-%m-%d %H:%M").unwrap(),
                NaiveDateTime::parse_from_str("2026-12-20 22:15", "%Y-%m-%d %H:%M").unwrap()
            )
        );
    }
}
