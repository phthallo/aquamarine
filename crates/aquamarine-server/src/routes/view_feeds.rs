//! A saved view shared as a calendar feed (B17).
//!
//! `/view_feeds` makes, stops and resumes the member's feeds; the view
//! itself is their `saved_views` preference. The feed is
//! `GET /feeds/views/<secret>.ics`, which needs no sign-in: the secret is
//! the password, shown once when the feed is made and kept only as its
//! SHA-256. Only tasks and calendar events make feeds, and never encrypted
//! events: the server cannot read them, and the feed must not make it.
use aquamarine_core::api::tasks::Task;
use aquamarine_core::ics::{self, Event};
use aquamarine_core::views::{Clock, TaskFilter};
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::{Days, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::{calendar, identity, sealed, tasks};
use crate::auth::{Account, Controller, Ctx, Rule, token_digest};
use crate::params::Params;
use crate::{ApiError, AppState, preferences, recurrence, site, time, token};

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
    Tasks(Box<TaskFilter>),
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
        "tasks" => Source::Tasks(Box::new(TaskFilter::read(
            view.get("filter").unwrap_or(&Value::Null),
        ))),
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
        return Err(ApiError::unprocessable("Name a saved view."));
    }
    let Some((_, source)) = view_source(&ctx.account.preferences, &view_id) else {
        return Err(ApiError::unprocessable(
            "Only a saved view of tasks or events can be a calendar feed.",
        ));
    };
    let mut tx = state.pool.begin().await?;
    if matches!(source, Source::Events { .. })
        && sealed::current_version(&mut tx, ctx.account.id, "calendar_events")
            .await?
            .is_some()
    {
        return Err(ApiError::unprocessable(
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

/// The member's tasks that pass the view's filter and have a day, as the
/// app's Lists shows them to that member.
async fn task_events(
    conn: &mut PgConnection,
    account: &Account,
    user: Uuid,
    zone: Tz,
    filter: &TaskFilter,
) -> Result<Vec<Event>, ApiError> {
    let merges = identity::standing(conn, account.id).await?;
    let filter = &TaskFilter {
        project_id: merges.kept(&filter.project_id).to_string(),
        ..filter.clone()
    };
    let ws = tasks::Ws::new(account, zone);
    let shared: i64 = sqlx::query_scalar("SELECT count(*) FROM memberships WHERE account_id = $1")
        .bind(account.id)
        .fetch_one(&mut *conn)
        .await?;
    let only_mine = shared > 1
        && preferences::get(&account.preferences, "task_owner").as_str() != Some("everyone");
    let clock = clock_of(&account.preferences, zone, time::now());
    let mine = only_mine.then_some(user);
    let stored = matching(conn, account.id, mine, filter, &clock).await?;
    let me = user.to_string();
    let found = tasks::serialize(conn, &ws, &stored).await?;
    Ok(found
        .iter()
        .filter(|t| !only_mine || t.assignee_id.as_deref().is_none_or(|a| a == me))
        .filter_map(|t| passing_event(t, filter, &clock))
        .collect())
}

/// The tasks with a day that `filter` may pass at `clock`, by day: with `mine`,
/// that member's and unassigned ones. None that passes is left out.
/// [`passing_event`] decides on those that SQL can't: a day in the workspace's
/// zone, and text that isn't ASCII, which SQL may lower otherwise.
async fn matching(
    conn: &mut PgConnection,
    account: Uuid,
    mine: Option<Uuid>,
    filter: &TaskFilter,
    clock: &Clock,
) -> Result<Vec<tasks::Stored>, sqlx::Error> {
    let mut statuses = match filter.status.as_str() {
        "open" => vec!["inbox", "planned"],
        "all" => vec!["inbox", "planned", "done", "wont_do"],
        "done" => vec!["done", "wont_do"],
        status => vec![status],
    };
    if filter.when == "overdue" {
        statuses.retain(|status| !["done", "wont_do"].contains(status));
    }
    let priority: i64 = filter.priority.trim().parse().unwrap_or(0);
    // Tasks answer their times to the millisecond.
    let awake = clock.now.naive_utc() + TimeDelta::seconds(1);
    let (from, to) = filter.days(clock);
    let day = |text: String| {
        let day = NaiveDate::parse_from_str(&text, "%Y-%m-%d").ok()?;
        (day.to_string() == text).then_some(day)
    };
    // A time is stored in UTC, where its day can be the one before or after.
    let from = day(from).and_then(|day| day.pred_opt());
    let to = day(to).and_then(|day| day.succ_opt());
    let by = match filter.by.as_str() {
        "due" => "due_on",
        _ => "coalesce(scheduled_at::date, due_on)",
    };
    let tags = "FROM taggings tg JOIN tags t ON t.id = tg.tag_id \
                WHERE tg.taggable_type = 'Task' AND tg.taggable_id = tasks.id";
    let rows = sqlx::query(&format!(
        "SELECT {} FROM tasks WHERE account_id = $1 \
         AND (due_on IS NOT NULL OR scheduled_at IS NOT NULL) \
         AND ($2::uuid IS NULL OR assignee_id IS NULL OR assignee_id = $2) \
         AND status = ANY($3) \
         AND ($4 = 'all' OR status IN ('done', 'wont_do') OR snoozed_until IS NULL \
              OR snoozed_until <= $5) \
         AND ($6 = '' OR EXISTS (SELECT 1 {tags} AND t.name = $6)) \
         AND ($7 = '' OR project_id::text = $7) \
         AND ($8::bigint = 0 OR coalesce(priority, 0) >= $8) \
         AND (NOT $9 OR created_by IS NOT NULL) \
         AND ($10::date IS NULL OR {by} >= $10) AND ($11::date IS NULL OR {by} <= $11) \
         AND ($12 = '' OR (SELECT strpos(lower(words COLLATE \"C\"), $12) > 0 \
              OR octet_length(words) > char_length(words) \
              FROM concat_ws(E'\\n', nullif(title, ''), nullif(notes, ''), nullif(location, ''), \
                   nullif(category, ''), (SELECT string_agg(t.name, E'\\n' ORDER BY tg.created_at, \
                   tg.id) {tags})) words)) \
         ORDER BY coalesce(scheduled_at::date, due_on), id LIMIT {FEED_LIMIT}",
        tasks::COLUMNS
    ))
    .bind(account)
    .bind(mine)
    .bind(statuses)
    .bind(&filter.status)
    .bind(awake)
    .bind(&filter.tag)
    .bind(&filter.project_id)
    .bind(priority)
    .bind(filter.made_by == "agents")
    .bind(from)
    .bind(to)
    .bind(filter.text.trim().to_lowercase())
    .fetch_all(&mut *conn)
    .await?;
    tasks::rows(&rows)
}

/// What the view's filter reads the time by at `now`, a UTC time.
fn clock_of(prefs: &Value, zone: Tz, now: NaiveDateTime) -> Clock {
    Clock {
        now: now.and_utc(),
        today: time::date_in(now, zone),
        sunday: preferences::get(prefs, "week_start") == "sunday",
    }
}

/// A task that passes `filter` as an event.
fn passing_event(t: &Task, filter: &TaskFilter, clock: &Clock) -> Option<Event> {
    let task = serde_json::to_value(t).ok()?;
    let day = ics::task_day(&task)?.to_string();
    if !filter.matches(t, Some(&day), clock) {
        return None;
    }
    ics::task_event(&task, &site::host())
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
        calendar::occurring_json(conn, account.id, (from, to), (zone, zone), FEED_LIMIT, None)
            .await?;
    Ok(found
        .into_iter()
        .filter_map(|e| event_of(e, tag, zone))
        .collect())
}

/// One occurrence as an iCalendar event; none for an encrypted event or
/// one without the view's tag. One without a zone is in `home`.
fn event_of(mut e: Value, tag: &str, home: Tz) -> Option<Event> {
    recurrence::name_days(&mut e, home);
    ics::calendar_event(&e, tag, &site::host())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aquamarine_core::ics::When;

    const SYDNEY: Tz = Tz::Australia__Sydney;

    /// A task as the feed turns it into an event.
    fn task_event(t: &Task) -> Option<Event> {
        ics::task_event(&serde_json::to_value(t).ok()?, &site::host())
    }

    fn task(extra: Value) -> Task {
        let mut t = json!({"id": "t1", "title": "Pay rent", "notes": "", "status": "planned", "priority": 0,
            "duration_minutes": null, "due_on": null, "scheduled_at": null, "recurrence": null,
            "board_column": 0, "location": null, "category": null, "record_refs": [], "project_id": null,
            "parent_id": null, "page_id": null, "completed_at": null, "paused_at": null, "position": 0,
            "created_at": "2026-12-01T09:00:00.000+11:00", "updated_at": "2026-12-02T09:30:00.000+11:00",
            "tags": [], "scheduled_end": null});
        for (k, v) in extra.as_object().unwrap() {
            t[k] = v.clone();
        }
        serde_json::from_value(t).unwrap()
    }

    #[test]
    fn a_view_of_this_week_moves_on_at_the_workspaces_midnight() {
        let filter = TaskFilter::read(&json!({"when": "this_week"}));
        // Friday 1 January 2027, and a snooze that ends on it.
        let friday = task(json!({"due_on": "2027-01-01"}));
        let snoozed = task(json!({"due_on": "2027-01-01",
            "snoozed_until": "2027-01-01T00:00:00.000+11:00"}));
        let shown = |t: &Task, start: &str, at: &str| {
            let now = NaiveDateTime::parse_from_str(at, "%Y-%m-%d %H:%M").unwrap();
            let clock = clock_of(&json!({"week_start": start}), SYDNEY, now);
            passing_event(t, &filter, &clock).is_some()
        };
        // Midnight in Sydney is 13:00 UTC the day before.
        for (start, at, expected) in [
            ("monday", "2026-12-27 12:59", false),
            ("monday", "2026-12-27 13:00", true),
            ("monday", "2027-01-03 12:59", true),
            ("monday", "2027-01-03 13:00", false),
            ("sunday", "2026-12-26 12:59", false),
            ("sunday", "2026-12-26 13:00", true),
        ] {
            assert_eq!(shown(&friday, start, at), expected, "{start} {at}");
        }
        assert!(!shown(&snoozed, "monday", "2026-12-31 12:59"));
        assert!(shown(&snoozed, "monday", "2026-12-31 13:00"));
    }

    /// The feed's whole document, byte for byte, so moving where its
    /// events are made can't change what subscribers get.
    #[test]
    fn feed_document_bytes() {
        let tasks = [
            task(
                json!({"id": "t1", "title": "Pay rent, water", "due_on": "2026-12-24", "notes": "Ask about the deposit;\nthen sign"}),
            ),
            task(
                json!({"id": "t2", "title": "Call the plumber", "scheduled_at": "2026-12-21T09:00:00.000+11:00",
                "scheduled_end": "2026-12-21T09:30:00.000+11:00", "location": "Home"}),
            ),
            task(json!({"id": "t3", "title": "No day"})),
        ];
        let occurrences = [
            json!({"id": "e1", "title": "Holiday", "all_day": true, "starts_at": "2026-12-24T00:00:00.000+11:00",
                "ends_at": "2026-12-26T00:00:00.000+11:00", "series_starts_at": null,
                "updated_at": "2026-12-03T10:00:00.000+11:00"}),
            json!({"id": "e2", "title": "Standup", "all_day": false, "starts_at": "2026-12-21T09:00:00.000+11:00",
                "ends_at": "2026-12-21T09:15:00.000+11:00", "series_starts_at": "2026-12-01T09:00:00.000+11:00",
                "description": "Daily", "location": "Room 2", "meeting_url": "https://meet.example/abc",
                "updated_at": "2026-12-04T10:00:00.000+11:00"}),
        ];
        let mut events: Vec<Event> = tasks.iter().filter_map(task_event).collect();
        events.extend(
            occurrences
                .into_iter()
                .filter_map(|e| event_of(e, "", SYDNEY)),
        );
        let host = site::host();
        let expected = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//Aquamarine//Saved view//EN",
            "CALSCALE:GREGORIAN",
            "METHOD:PUBLISH",
            "X-WR-CALNAME:Bills",
            "BEGIN:VEVENT",
            &format!("UID:task-t1@{host}"),
            "DTSTAMP:20261201T223000Z",
            "DTSTART;VALUE=DATE:20261224",
            "DTEND;VALUE=DATE:20261225",
            "SUMMARY:Pay rent\\, water",
            "DESCRIPTION:Ask about the deposit\\;\\nthen sign",
            "TRANSP:TRANSPARENT",
            "END:VEVENT",
            "BEGIN:VEVENT",
            &format!("UID:task-t2@{host}"),
            "DTSTAMP:20261201T223000Z",
            "DTSTART:20261220T220000Z",
            "DTEND:20261220T223000Z",
            "SUMMARY:Call the plumber",
            "LOCATION:Home",
            "TRANSP:TRANSPARENT",
            "END:VEVENT",
            "BEGIN:VEVENT",
            &format!("UID:event-e1@{host}"),
            "DTSTAMP:20261202T230000Z",
            "DTSTART;VALUE=DATE:20261224",
            "DTEND;VALUE=DATE:20261226",
            "SUMMARY:Holiday",
            "TRANSP:TRANSPARENT",
            "END:VEVENT",
            "BEGIN:VEVENT",
            &format!("UID:event-e2-2026-12-21@{host}"),
            "DTSTAMP:20261203T230000Z",
            "DTSTART:20261220T220000Z",
            "DTEND:20261220T221500Z",
            "SUMMARY:Standup",
            "DESCRIPTION:Daily",
            "LOCATION:Room 2",
            "URL:https://meet.example/abc",
            "TRANSP:TRANSPARENT",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ]
        .join("\r\n");
        assert_eq!(ics::write("Bills", &events), expected);
    }

    #[test]
    fn events_keep_their_day_and_skip_unreadable_or_untagged_ones() {
        let all_day = json!({"id": "e1", "title": "Holiday", "all_day": true,
            "starts_at": "2026-12-24T00:00:00.000+11:00", "ends_at": "2026-12-26T00:00:00.000+11:00",
            "tags": ["home"], "series_starts_at": null});
        let day = |d| NaiveDate::from_ymd_opt(2026, 12, d).unwrap();
        // The zone the event is in, its times as the API gives them in Sydney,
        // and its first and last day.
        for (zone, starts, ends, first, last) in [
            (Value::Null, "24T00:00:00.000", "26T00:00:00.000", 24, 25),
            (
                json!("Pacific/Kiritimati"),
                "29T21:00:00.000",
                "30T21:00:00.000",
                30,
                30,
            ),
            (
                json!("America/New_York"),
                "24T16:00:00.000",
                "26T16:00:00.000",
                24,
                25,
            ),
            (
                json!("Australia/Sydney"),
                "24T00:00:00.000",
                "24T00:00:00.000",
                24,
                24,
            ),
        ] {
            let mut e = all_day.clone();
            e["timezone"] = zone.clone();
            e["starts_at"] = json!(format!("2026-12-{starts}+11:00"));
            e["ends_at"] = json!(format!("2026-12-{ends}+11:00"));
            let e = event_of(e, "", SYDNEY).unwrap();
            assert_eq!(e.when, When::Days(day(first), day(last)), "{zone}");
        }
        assert!(event_of(all_day.clone(), "work", SYDNEY).is_none());
        let mut sealed = all_day.clone();
        sealed["title"] = Value::Null;
        assert!(event_of(sealed, "", SYDNEY).is_none());
        let timed = json!({"id": "e2", "title": "Standup", "all_day": false,
            "starts_at": "2026-12-21T09:00:00.000+11:00", "ends_at": "2026-12-21T09:15:00.000+11:00",
            "series_starts_at": "2026-12-01T09:00:00.000+11:00"});
        let e = event_of(timed, "", SYDNEY).unwrap();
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
