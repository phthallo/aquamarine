//! The read-only views: `GET /changes`, `/today`, `/search` and `/report`
//! (`Api::V1::ChangesController`, `TodaysController`, `SearchesController`,
//! `ReportsController`, with `Day`, `Week` and `WeeklyReport`).
use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use aquamarine_core::dates::{self, DateOrder};
use aquamarine_core::note_search::other_forms;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Days, NaiveDate, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use regex::Regex;
use serde_json::{Value, json};
use sqlx::postgres::PgRow;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::identity::{self, PROJECT, PROJECT_SHOWN};
use super::pages::{canvas, like_escape};
use super::records::{self, Event};
use super::tasks::{self, Stored, Ws};
use super::{calendar, channels, projects, routines};
use crate::auth::{Controller, Ctx, Rule};
use crate::params::{self, Params};
use crate::recurrence::Span;
use crate::{ApiError, AppState, preferences, presence, recurrence, reminders, reports, time};

mod close;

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

fn bad_date() -> ApiError {
    ApiError::with(
        StatusCode::BAD_REQUEST,
        json!({ "error": "date must be YYYY-MM-DD" }),
    )
}

/// `ApiScope::RECORD_FAMILIES`.
pub(crate) fn family(record_type: &str) -> Option<&'static str> {
    Some(match record_type {
        "Account" => "workspace",
        "Page" | "Attachment" | super::ink::PAGE_INK => "notes",
        "Project" => "projects",
        "Task" | super::ink::TASK_INK => "tasks",
        "CalendarEvent" | super::ink::EVENT_INK | super::ink::DAY_INK => "calendar",
        "FocusSession" => "focus",
        "Routine" | "RoutineStep" | "RoutineRun" => "routines",
        "Tag" => "tags",
        "Notification" => "notifications",
        crate::changes::EXTENSION_RECORD | crate::changes::COLLECTION | super::ink::RECORD_INK => {
            "extensions"
        }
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
        Some(Value::Bool(_) | Value::Array(_) | Value::Object(_)) => {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "since must be a number",
            ));
        }
    };
    let ws = Ws::of(&ctx);
    let mut conn = state.pool.acquire().await?;
    // `active=1`: the app saw the member use this device since its last
    // sync (presence.rs). Tokens, runners and extensions don't count.
    if ctx.session.app() && params.get("active").is_some_and(preferences::boolean) {
        let now = time::now();
        presence::seen(&mut conn, ws.account_id, ctx.user.id, now).await?;
        // `screen=` and `record=`: what the device shows, for `context_now`.
        let screen = params.get("screen").map(params::to_s).and_then(|route| {
            let record = params.get("record").map(params::to_s);
            presence::Screen::parse(&route, record.as_deref())
        });
        presence::showing(&mut conn, ws.account_id, ctx.user.id, screen.as_ref(), now).await?;
    }
    // Every cursor this route and `/me` hand out is one of the workspace's
    // change ids. Once that row is gone, older rows were pruned and the
    // deletions in them can no longer be sent, so the device starts over.
    if since > 0 {
        let kept: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM changes WHERE account_id = $1 AND id = $2)",
        )
        .bind(ws.account_id)
        .bind(since)
        .fetch_one(&mut *conn)
        .await?;
        if !kept {
            let cursor: Option<i64> =
                sqlx::query_scalar("SELECT max(id) FROM changes WHERE account_id = $1")
                    .bind(ws.account_id)
                    .fetch_one(&mut *conn)
                    .await?;
            return Ok(Json(json!({
                "reset": true,
                "cursor": cursor.unwrap_or(0),
                "more": false,
                "changes": [],
            })));
        }
    }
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
    // Each entry carries the whole record as it is now, so of a record's
    // updates only the last of its entries is sent.
    let last: HashMap<(String, Uuid), i64> = visible
        .iter()
        .map(|e| ((e.record_type.clone(), e.record_id), e.id))
        .collect();
    visible.retain(|e| {
        e.action != "updated" || last.get(&(e.record_type.clone(), e.record_id)) == Some(&e.id)
    });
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
    let mut merged: HashMap<Uuid, Uuid> = HashMap::new();
    for (record_type, list) in ids {
        if matches!(record_type, PROJECT | crate::changes::EXTENSION_RECORD) {
            let hidden =
                identity::merged_into(&mut conn, ws.account_id, record_type, &list).await?;
            merged.extend(hidden);
        }
        // Rails' `constantize` raises for a type it has no class for.
        let records = records::by_ids(&mut conn, &ws, Some(ctx.user.id), record_type, &list)
            .await?
            .ok_or_else(ApiError::internal)?;
        found.insert(record_type, records);
    }
    // A record that a merge hides has none either, so that a device drops it,
    // and says which one was kept.
    let entries: Vec<Value> = visible
        .iter()
        .map(|e| {
            let into = merged.get(&e.record_id).filter(|_| wanted(e));
            let record = if wanted(e) && into.is_none() {
                found
                    .get(e.record_type.as_str())
                    .and_then(|records| records.get(&e.record_id))
                    .cloned()
                    .unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            let mut entry = json!({
                "id": e.id,
                "type": e.record_type,
                "record_id": e.record_id.to_string(),
                "action": e.action,
                "at": time::json(e.at, ws.zone),
                "record": record,
            });
            if let Some(into) = into {
                entry["merged_into"] = json!(into);
            }
            entry
        })
        .collect();
    Ok(Json(json!({
        "cursor": cursor,
        "more": rows.len() as i64 == CHANGES_LIMIT,
        "changes": entries,
    })))
}

/// Today's tasks for `user`: those assigned to them or to nobody; every
/// task without a user.
async fn tasks_where(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Option<Uuid>,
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
    let mut found = tasks::rows(&query.fetch_all(&mut *conn).await?)?;
    if let Some(user) = user {
        found.retain(|t| t.f.assignee_id.is_none_or(|a| a == user));
    }
    // A snoozed task is off the day until it wakes.
    let now = time::now();
    found.retain(|t| t.f.snoozed_until.is_none_or(|at| at <= now));
    Ok(found)
}

/// What `GET /today` lists for a date, besides its events.
pub(crate) struct Day {
    /// Scheduled within the day, done or not, by time. A task with several
    /// times is here once for each of them.
    pub(crate) scheduled: Vec<Stored>,
    /// Not done, due on the day with no time.
    pub(crate) due: Vec<Stored>,
    /// Not done, due before the day and with no time on the day or later,
    /// oldest first.
    pub(crate) overdue: Vec<Stored>,
    /// Active routines set for the day's weekday, as rows of
    /// `routines::COLUMNS`.
    pub(crate) routines: Vec<sqlx::postgres::PgRow>,
}

/// The tasks and routines of `user`'s Today on `date`.
pub(crate) async fn day(
    conn: &mut PgConnection,
    ws: &Ws,
    user: Option<Uuid>,
    date: NaiveDate,
) -> Result<Day, sqlx::Error> {
    let (from, to) = tasks::day_range(date, ws.zone);
    let scheduled = tasks_where(
        conn,
        ws,
        user,
        &format!(
            "(scheduled_at BETWEEN $2 AND $3 {})",
            tasks::times::OR_OTHER_IN_RANGE
        ),
        None,
        Some((from, to)),
    )
    .await?;
    let scheduled = tasks::times::in_range(scheduled, ws, (from, to));
    let due = tasks_where(
        conn,
        ws,
        user,
        "status NOT IN ('done', 'wont_do') AND scheduled_at IS NULL AND due_on = $2 \
         ORDER BY position, created_at",
        Some(date),
        None,
    )
    .await?;
    let mut overdue = tasks_where(
        conn,
        ws,
        user,
        "status NOT IN ('done', 'wont_do') AND due_on < $2 ORDER BY due_on",
        Some(date),
        None,
    )
    .await?;
    overdue.retain(|t| t.f.scheduled_at.is_none_or(|at| at < from));
    let weekday = date.format("%A").to_string().to_lowercase();
    let routines = sqlx::query(&format!(
        "SELECT {} FROM routines WHERE account_id = $1 AND archived_at IS NULL \
         ORDER BY position, created_at",
        routines::COLUMNS
    ))
    .bind(ws.account_id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .filter(|row| {
        row.try_get::<Vec<String>, _>("days")
            .is_ok_and(|days| days.contains(&weekday))
    })
    .collect();
    Ok(Day {
        scheduled,
        due,
        overdue,
        routines,
    })
}

/// `CalendarEvent.occurring`: the one-off events `span` holds and each
/// repeating event's occurrences in it, by start.
async fn occurring(
    conn: &mut PgConnection,
    ws: &Ws,
    span: Span,
) -> Result<Vec<Event>, sqlx::Error> {
    let (from, to) = span.reach();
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
    let shown = calendar::shown(conn, ws.account_id, "id").await?;
    let repeating = sqlx::query(&format!(
        "SELECT {} FROM calendar_events WHERE account_id = $1 AND recurrence IS NOT NULL \
         AND starts_at < $2 {shown}",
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
    for row in repeating {
        let event = Event::from(row)?;
        let rule: Option<String> = event.row.try_get("recurrence")?;
        let excluded: String = event.row.try_get("excluded_dates")?;
        let timezone: Option<String> = event.row.try_get("timezone")?;
        for (starts_at, ends_at) in recurrence::occurrences(
            rule.as_deref(),
            &excluded,
            (event.starts_at, event.ends_at),
            event.row.try_get("all_day")?,
            (from, to),
            recurrence::zone(timezone.as_deref(), ws.zone),
        ) {
            events.push(Event {
                row: event.row.clone(),
                starts_at,
                ends_at,
            });
        }
    }
    let mut on = Vec::with_capacity(events.len());
    for event in events {
        let timezone: Option<String> = event.row.try_get("timezone")?;
        let times = (event.starts_at, event.ends_at);
        if span.holds(times, event.row.try_get("all_day")?, timezone.as_deref()) {
            on.push(event);
        }
    }
    on.sort_by_cached_key(|e| (e.starts_at, e.row.get::<Uuid, _>("id")));
    Ok(on)
}

/// `GET /today`: the date's schedule (`Day`).
async fn today(
    ctx: Ctx<TodaysController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let date = date_param(&params, "date")
        .map_err(|()| bad_date())?
        .unwrap_or_else(|| time::today(ws.zone));
    let mut conn = state.pool.acquire().await?;
    let (from, to) = tasks::day_range(date, ws.zone);
    let me = ctx.user.id;
    let Day {
        scheduled,
        due,
        overdue,
        routines: routine_rows,
    } = day(&mut conn, &ws, Some(me), date).await?;
    let span = Span {
        from,
        to,
        zone: ws.zone,
        home: ws.home,
    };
    let events = occurring(&mut conn, &ws, span).await?;
    let inbox_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tasks WHERE account_id = $1 AND parent_id IS NULL AND status = 'inbox' \
         AND (assignee_id IS NULL OR assignee_id = $2)",
    )
    .bind(ws.account_id)
    .bind(me)
    .fetch_one(&mut *conn)
    .await?;
    let now = time::now();
    let next = scheduled.iter().position(|t| {
        !t.closed()
            && t.f
                .scheduled_at
                .is_some_and(|at| at + TimeDelta::minutes(t.effective_duration(&ws)) > now)
    });
    let scheduled = tasks::serialize(&mut conn, &ws, &scheduled).await?;
    let due = tasks::serialize(&mut conn, &ws, &due).await?;
    let overdue = tasks::serialize(&mut conn, &ws, &overdue).await?;
    let mut events = records::events(&mut conn, ws.account_id, ws.zone, &events).await?;
    reminders::show_choices(&mut conn, ctx.user.id, &mut events).await?;
    let next_task = next
        .map(|i| &scheduled[i])
        .or(due.first())
        .or(overdue.first())
        .map_or(Value::Null, |task| json!(task));
    Ok(Json(json!({
        "date": date.to_string(),
        "scheduled": scheduled,
        "due": due,
        "overdue": overdue,
        "events": events,
        "routines": records::routines(&mut conn, ws.zone, &routine_rows).await?,
        "inbox_count": inbox_count,
        "next_task": next_task,
    })))
}

const SEARCH_LIMIT: i64 = 20;
/// Characters a search snippet keeps before and after the match. When fewer
/// follow the match, more are kept before it, and the app leaves out the
/// start of the line where the row is too narrow for it.
const SNIPPET_BEFORE: usize = 20;
const SNIPPET_AFTER: usize = 80;

/// Quote and list marks, then a heading's or a checkbox. A # with no space
/// after it is a tag.
static MARKS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*[>*-]*(?:(?:#+|\s*\[[ xX]\])(?:\s|$))?").unwrap());
/// The hidden part of a link: a note's name before "|".
static ALIASED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[\[[^\[\]|]*\|").unwrap());
static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"!?\[([^\[\]]*)\]\((?:[^()]|\([^()]*\))*\)").unwrap());
/// A word of one or two Latin letters, which is inside many others.
static SHORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{Latin}{1,2}$").unwrap());
/// What a short word is inside another word after. Chinese, Japanese and Thai
/// put no space before a Latin word.
static LATIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{Latin}\p{N}]").unwrap());
/// `char::is_alphanumeric` also takes vowel signs and emoji such as 🅰, which
/// the app's pattern doesn't.
static LETTER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]").unwrap());

static QUOTE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[\s>]*").unwrap());
/// List marks before a table's first row or a code block.
static ITEM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:(?:[*+-]|\d+[.)])\s+)*").unwrap());
static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#{1,6}(?:\s|$)").unwrap());
/// The row under a table's first one, such as "| --- | :-: |".
static SEPARATOR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$").unwrap());

/// How deep `line` is quoted, and its text.
fn unquoted(line: &str) -> (usize, &str) {
    let marks = QUOTE.find(line).map_or(0, |marks| marks.end());
    let depth = line[..marks].matches('>').count();
    (depth, line[marks..].trim_end())
}

/// The cells in a table's row. A "\|" is text in one.
fn cells(row: &str) -> usize {
    let row = row.replace(r"\|", "");
    let row = row.strip_prefix('|').unwrap_or(&row);
    row.strip_suffix('|').unwrap_or(row).matches('|').count() + 1
}

/// The mark and length of the code fence that `text` opens with.
fn fence(text: &str) -> Option<(char, usize)> {
    let mark = text.chars().next().filter(|c| ['`', '~'].contains(c))?;
    let length = text.chars().take_while(|c| *c == mark).count();
    (length >= 3 && !(mark == '`' && text[length..].contains('`'))).then_some((mark, length))
}

/// The lines of `body` without quote, list and heading marks. A table's row
/// has a space for each edge of a cell, and its separator row is left out.
fn unmarked(body: &str) -> Vec<Cow<'_, str>> {
    let lines: Vec<&str> = body.lines().collect();
    let mut out = Vec::with_capacity(lines.len());
    let mut code: Option<(char, usize)> = None;
    // How deep the table that goes on is quoted.
    let mut table: Option<usize> = None;
    let mut at = 0;
    while let Some(line) = lines.get(at) {
        at += 1;
        let words = &line[MARKS.find(line).map_or(0, |marks| marks.end())..];
        let (depth, text) = unquoted(line);
        if let Some((mark, length)) = code {
            if text.chars().count() >= length && text.chars().all(|c| c == mark) {
                code = None;
            }
            out.push(Cow::Borrowed(words));
            continue;
        }
        let item = &text[ITEM.find(text).map_or(0, |marks| marks.end())..];
        code = fence(item);
        let row = code.is_none() && !text.is_empty() && !HEADING.is_match(item);
        if !row || table != Some(depth) || item.len() != text.len() {
            table = None;
        }
        if row && table.is_none() && item.contains('|') {
            let (under, separator) = lines.get(at).map_or((0, ""), |next| unquoted(next));
            if under == depth
                && separator.contains('|')
                && SEPARATOR.is_match(separator)
                && cells(separator) == cells(item)
            {
                table = Some(depth);
                at += 1;
            }
        }
        out.push(if table.is_some() {
            let parts = ALIASED.replace_all(item, "");
            let parts: Vec<_> = parts.split(r"\|").map(|p| p.replace('|', " ")).collect();
            Cow::Owned(parts.join("|"))
        } else {
            Cow::Borrowed(words)
        });
    }
    out
}

/// Markdown as one line of its words: without frontmatter, heading and quote
/// marks, checkboxes, emphasis, code ticks, wiki-link brackets, the edges of
/// tables or the addresses of links.
fn plain(text: &str) -> String {
    let body = text
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---").map(|(_, after)| after))
        .unwrap_or(text);
    let lines = unmarked(body);
    let words: Vec<&str> = lines
        .iter()
        .flat_map(|line| line.split_whitespace())
        .collect();
    let line = words.join(" ");
    let line = ALIASED.replace_all(&line, "");
    let mut line = LINK.replace_all(&line, "$1").into_owned();
    for mark in ["**", "__", "`", "[[", "]]"] {
        line = line.replace(mark, "");
    }
    line
}

/// One lowercase character for each character. `str::to_lowercase` can make
/// text longer (İ), and writes Σ differently at the end of a word.
fn folded(text: &str) -> Vec<char> {
    text.chars()
        .map(|c| c.to_lowercase().next().unwrap_or(c))
        .collect()
}

/// The different words of a query as typed, without the punctuation after
/// them. One without a letter or digit counts only when no word has any.
/// Search finds the records that hold all of them.
fn words(query: &str) -> Vec<&str> {
    let mut words: Vec<&str> = Vec::new();
    for typed in query.split_whitespace() {
        let word = match typed.trim_end_matches([',', '.', ';', ':', '!', '?']) {
            "" => typed,
            word => word,
        };
        if !words.iter().any(|w| folded(w) == folded(word)) {
            words.push(word);
        }
    }
    let named = |word: &&str| LETTER.is_match(word);
    if words.iter().any(named) {
        words.retain(named);
    }
    words
}

/// Whether `text` holds `word`, both `folded`.
fn holds(text: &[char], word: &[char]) -> bool {
    text.windows(word.len()).any(|part| part == word)
}

/// Text to look for, `folded`, and its other forms, which count only as
/// whole words.
struct Sought {
    text: Vec<char>,
    forms: Vec<Vec<char>>,
}

impl Sought {
    /// The words of `query`.
    fn words(query: &str) -> Vec<Self> {
        let forms = other_forms(query);
        words(query)
            .into_iter()
            .map(|word| Self {
                text: folded(word),
                forms: forms
                    .get(&word.to_lowercase())
                    .map(|forms| forms.iter().map(|form| folded(form)).collect())
                    .unwrap_or_default(),
            })
            .collect()
    }

    /// The length of the match that starts at `at` in `text`.
    fn length_at(&self, text: &[char], at: usize) -> Option<usize> {
        let rest = &text[at..];
        if rest.starts_with(&self.text) {
            return Some(self.text.len());
        }
        let letter = |c: &char| LETTER.is_match(c.encode_utf8(&mut [0; 4]));
        self.forms
            .iter()
            .find(|form| {
                rest.starts_with(form)
                    && !rest.get(form.len()).is_some_and(letter)
                    && !text[..at].last().is_some_and(letter)
            })
            .map(Vec::len)
    }

    fn within(&self, text: &[char]) -> bool {
        (0..text.len()).any(|at| self.length_at(text, at).is_some())
    }
}

/// The line of `text` that matched, with "…" where it was cut: around the
/// first place it holds `query`, or else around the place with the most of
/// its separate words. None when `text` holds none of it, and for separate
/// words also when `title` has them all or `title` and `text` lack one.
fn snippet(title: &str, text: &str, query: &str) -> Option<String> {
    let line = plain(text);
    let chars: Vec<char> = line.chars().collect();
    let lower = folded(&line);
    let phrase = folded(query);
    if phrase.is_empty() {
        return None;
    }
    let sought = if holds(&lower, &phrase) {
        vec![Sought {
            text: phrase,
            forms: Vec::new(),
        }]
    } else {
        let title = folded(title);
        let mut words = Sought::words(query);
        let missing: Vec<&Sought> = words.iter().filter(|w| !w.within(&title)).collect();
        if missing.is_empty() || missing.iter().any(|w| !w.within(&lower)) {
            return None;
        }
        words.sort_by_key(|word| Reverse(word.text.len()));
        words
    };
    let (at, len) = most_words(&lower, &sought)?;
    // A line with little after the match has room for more before it.
    let after = chars.len() - at - len;
    let before = (SNIPPET_BEFORE + SNIPPET_AFTER)
        .saturating_sub(after)
        .max(SNIPPET_BEFORE);
    // From the first whole word in reach.
    let reach = at.saturating_sub(before);
    let start = if reach == 0 || chars[reach - 1] == ' ' {
        reach
    } else {
        chars[reach..at]
            .iter()
            .position(|c| *c == ' ')
            .map_or(reach, |space| reach + space + 1)
    };
    let end = (at + len + SNIPPET_AFTER).min(chars.len());
    let mut out: String = chars[start..end].iter().collect();
    if start > 0 {
        out.insert(0, '…');
    }
    if end < chars.len() {
        out.push('…');
    }
    Some(out)
}

/// Each place `text` holds one of `words`, which come longest first, which
/// word it is and how long. Places don't overlap, so "party" holds no "art".
/// A short word counts inside another only when no word starts with it.
fn places(text: &[char], words: &[Sought]) -> Vec<(usize, usize, usize)> {
    let short: Vec<bool> = words
        .iter()
        .map(|word| SHORT.is_match(&word.text.iter().collect::<String>()))
        .collect();
    let inside = |&(at, w, _): &(usize, usize, usize)| {
        short[w] && at > 0 && LATIN.is_match(text[at - 1].encode_utf8(&mut [0; 4]))
    };
    let mut places = Vec::new();
    let mut starts = vec![false; words.len()];
    let mut at = 0;
    while at < text.len() {
        let found = words
            .iter()
            .enumerate()
            .find_map(|(w, word)| Some((at, w, word.length_at(text, at)?)));
        match found {
            Some(place) => {
                starts[place.1] |= !inside(&place);
                places.push(place);
                at += place.2;
            }
            None => at += 1,
        }
    }
    places.retain(|place| !starts[place.1] || !inside(place));
    places
}

/// Where the stretch of `text` that holds the most different `words` starts,
/// the shortest of equals, and the length of the word there.
fn most_words(text: &[char], words: &[Sought]) -> Option<(usize, usize)> {
    let places = places(text, words);
    let all = (0..words.len())
        .filter(|w| places.iter().any(|(_, word, _)| word == w))
        .count();
    let mut best = None;
    let mut most = (0, Reverse(0));
    for (i, &(at, _, length)) in places.iter().enumerate() {
        let mut seen = vec![false; words.len()];
        let (mut different, mut end) = (0, at);
        for &(place, w, length) in &places[i..] {
            if place >= at + SNIPPET_AFTER || different == all {
                break;
            }
            if !seen[w] {
                seen[w] = true;
                different += 1;
                end = end.max(place + length);
            }
        }
        let stretch = (different, Reverse(end - at));
        if stretch > most {
            most = stretch;
            best = Some((at, length));
        }
    }
    best
}

/// The filters `GET /search` narrows by besides its text. Pages and tasks
/// carry tags; only tasks carry a status, so a tag or status filter leaves
/// the families without them empty.
#[derive(Default)]
struct SearchFilter {
    /// Only this family: `pages`, `tasks`, `projects` or `routines`.
    kind: Option<String>,
    /// A tag the record has (`tag`) or has not (`not_tag`).
    tag: Option<(String, bool)>,
    /// Changed within this many days (`updated=day|week|month`).
    days: Option<u32>,
    /// Tasks done (`status=done`) or not (`status=open`).
    done: Option<bool>,
    /// Only archived pages, projects and routines (`archived=1`); tasks
    /// are never archived, so they are left out.
    archived: bool,
}

impl SearchFilter {
    fn read(params: &Params) -> Result<Self, ApiError> {
        let given = |key: &str| {
            Some(params.text(key))
                .filter(|v| !params::blank(v))
                .map(|v| params::strip(&v).to_string())
        };
        let kind = given("kind");
        if kind
            .as_deref()
            .is_some_and(|k| !["pages", "tasks", "projects", "routines"].contains(&k))
        {
            return Err(params::bad_request());
        }
        let tag = match (given("tag"), given("not_tag")) {
            (Some(_), Some(_)) => return Err(params::bad_request()),
            (Some(t), None) => Some((t.trim_start_matches('#').to_string(), false)),
            (None, Some(t)) => Some((t.trim_start_matches('#').to_string(), true)),
            (None, None) => None,
        };
        let days = match given("updated").as_deref() {
            None => None,
            Some("day") => Some(1),
            Some("week") => Some(7),
            Some("month") => Some(30),
            Some(_) => return Err(params::bad_request()),
        };
        let done = match given("status").as_deref() {
            None => None,
            Some("done") => Some(true),
            Some("open") => Some(false),
            Some(_) => return Err(params::bad_request()),
        };
        let archived = match given("archived").as_deref() {
            None | Some("0") => false,
            Some("1") => true,
            Some(_) => return Err(params::bad_request()),
        };
        Ok(Self {
            kind,
            tag,
            days,
            done,
            archived,
        })
    }

    fn any(&self) -> bool {
        self.kind.is_some()
            || self.tag.is_some()
            || self.days.is_some()
            || self.done.is_some()
            || self.archived
    }

    /// Events, extension records and messages are never archived either.
    fn wants(&self, family: &str, tagged: bool, has_status: bool) -> bool {
        self.kind.as_deref().is_none_or(|k| k == family)
            && (tagged || self.tag.is_none())
            && (has_status || self.done.is_none())
            && !(self.archived && ["tasks", "events", "records", "messages"].contains(&family))
    }

    /// The archive state the families with one must be in.
    fn archive_clause(&self) -> &'static str {
        if self.archived {
            "archived_at IS NOT NULL"
        } else {
            "archived_at IS NULL"
        }
    }

    /// The SQL the filters add for a table, `taggable` naming its records in
    /// `taggings`. The tag, when there is one, is bound as `bound`.
    fn clauses(&self, table: &str, taggable: &str, bound: &str) -> String {
        let mut sql = String::new();
        if let Some((_, negated)) = &self.tag {
            sql.push_str(&format!(
                " AND {}EXISTS (SELECT 1 FROM taggings tg JOIN tags t ON t.id = tg.tag_id \
                 WHERE tg.taggable_type = '{taggable}' AND tg.taggable_id = {table}.id \
                 AND t.account_id = $1 AND lower(t.name) = lower({bound}))",
                if *negated { "NOT " } else { "" }
            ));
        }
        if let Some(days) = self.days {
            sql.push_str(&format!(
                " AND {table}.updated_at >= (now() AT TIME ZONE 'UTC') - interval '{days} days'"
            ));
        }
        match self.done {
            // Won't-do tasks count as done here, as in the task filters.
            Some(true) => sql.push_str(&format!(" AND {table}.status IN ('done', 'wont_do')")),
            Some(false) => sql.push_str(&format!(" AND {table}.status NOT IN ('done', 'wont_do')")),
            None => {}
        }
        sql
    }
}

/// The patterns a search binds: for ILIKE `$2`, the whole query, and `$5`,
/// one for each of its words, and for `~*` `$6`, one for each word or another
/// form of it, or none when no word has another form.
fn patterns(query: &str) -> (String, Vec<String>, Option<Vec<String>>) {
    let pattern = |text: &str| format!("%{}%", like_escape(text));
    let words = words(query);
    let forms = other_forms(query);
    let either = |word: &&str| {
        let typed = regex::escape(word);
        match forms.get(&word.to_lowercase()) {
            Some(forms) => format!(
                "{typed}|(?:^|[^[:alnum:]])(?:{})(?:[^[:alnum:]]|$)",
                forms.join("|")
            ),
            None => typed,
        }
    };
    (
        pattern(query),
        words.iter().map(|word| pattern(word)).collect(),
        (!forms.is_empty()).then(|| words.iter().map(either).collect()),
    )
}

/// SQL for the records whose `title` and `text` together hold every word of
/// the query (`$5`) or, when `$6` isn't null, each word or another form of
/// it. Those that hold the whole query are among them. Only one of the two
/// runs, since each reads the full text of every record.
fn matches(title: &str, text: &str) -> String {
    let both = format!("concat_ws(E'\\n', {title}, {text})");
    format!(
        "CASE WHEN $6::text[] IS NULL THEN {both} ILIKE ALL($5::text[]) \
         ELSE {both} ~* ALL($6::text[]) END"
    )
}

/// How well a record matches, as SQL: 0 when `title` is the query (`$4`), 1
/// when it starts with it, 2 when it holds it (`$2`), 3 when `text` holds
/// it, 4 when `title` holds each of its words (`$5`), and 5 when `title` and
/// `text` hold them together. With another form of a word (`$6`) it is 6 or
/// 7 in the same way. The device ranks the same way
/// (clients/app/src/store/shared.ts `matchRank`).
fn match_rank(title: &str, text: &str) -> String {
    format!(
        "CASE WHEN lower({title}) = lower($4) THEN 0 \
         WHEN starts_with(lower({title}), lower($4)) THEN 1 \
         WHEN {title} ILIKE $2 THEN 2 \
         WHEN {text} ILIKE $2 THEN 3 \
         WHEN {title} ILIKE ALL($5::text[]) THEN 4 \
         WHEN concat_ws(E'\\n', {title}, {text}) ILIKE ALL($5::text[]) THEN 5 \
         WHEN {title} ~* ALL($6::text[]) THEN 6 ELSE 7 END"
    )
}

/// `match_rank` for pages, with the daily notes `days` (a bound `uuid[]`,
/// from `daily_notes_on`) ranked as titles that start with the query.
fn page_rank(days: &str) -> String {
    format!(
        "LEAST({}, CASE WHEN id = ANY({days}) THEN 1 END)",
        match_rank("title", canvas::SEARCHED_BODY)
    )
}

/// The same order as `match_rank` for a title and other names read in Rust
/// that hold every word of the query or another form of it.
fn rank_of(title: &str, others: &str, query: &str) -> u8 {
    let (title, query) = (title.to_lowercase(), query.to_lowercase());
    let both = format!("{title}\n{}", others.to_lowercase());
    let each = |text: &str| words(&query).iter().all(|word| text.contains(word));
    if title == query {
        0
    } else if title.starts_with(&query) {
        1
    } else if title.contains(&query) {
        2
    } else if both.contains(&query) {
        3
    } else if each(&title) {
        4
    } else if each(&both) {
        5
    } else {
        6
    }
}

/// Events whose title and location hold the words of `query`, best match
/// first, then latest start first. `clauses` narrows them further and must
/// not bind past `$6`. A sealed event's title and location are not readable
/// here, so the device searches those.
async fn matching_events(
    conn: &mut PgConnection,
    ws: &Ws,
    query: &str,
    clauses: &str,
    limit: i64,
) -> Result<Vec<Value>, ApiError> {
    let (pattern, words, forms) = patterns(query);
    let shown = calendar::shown(conn, ws.account_id, "id").await?;
    let rows = sqlx::query(&format!(
        "SELECT {} FROM calendar_events WHERE account_id = $1 \
         AND (ciphertext IS NULL OR ciphertext = '') {shown} \
         AND {}{clauses} \
         ORDER BY {}, starts_at DESC LIMIT $3",
        records::EVENT_COLUMNS,
        matches("title", "location"),
        match_rank("title", "location")
    ))
    .bind(ws.account_id)
    .bind(pattern)
    .bind(limit)
    .bind(query)
    .bind(words)
    .bind(forms)
    .fetch_all(&mut *conn)
    .await?;
    let events = rows
        .into_iter()
        .map(Event::from)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(records::events(conn, ws.account_id, ws.zone, &events).await?)
}

/// Messages in the channels that a member can open which hold the words of
/// `query`, best match first, then newest first, each with the line around the
/// match. None while notes are encrypted, as channels are off then.
async fn matching_messages(
    conn: &mut PgConnection,
    ws: &Ws,
    query: &str,
    days: Option<u32>,
) -> Result<Vec<Value>, ApiError> {
    let (pattern, words, forms) = patterns(query);
    let since = days.map_or(String::new(), |days| {
        format!(" AND m.created_at >= (now() AT TIME ZONE 'UTC') - interval '{days} days'")
    });
    type Row = (
        Uuid,
        i64,
        Uuid,
        Option<Uuid>,
        String,
        String,
        String,
        String,
        NaiveDateTime,
    );
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "SELECT m.id, m.number, COALESCE(m.thread_id, m.id), c.project_id, \
           COALESCE((SELECT name FROM projects WHERE projects.id = c.project_id), 'General'), \
           CASE WHEN m.author_kind = 'member' THEN 'member' ELSE 'agent' END, \
           COALESCE(NULLIF(m.client, ''), m.author_name), m.body, m.created_at \
         FROM channel_messages m JOIN channels c ON c.id = m.channel_id \
         WHERE m.account_id = $1 AND {} AND {} AND {}{since} \
         ORDER BY {}, m.created_at DESC, m.id LIMIT $3",
        channels::shown(),
        channels::questions::readable_sql("m"),
        matches("NULL", "m.body"),
        match_rank("NULL::text", "m.body")
    ))
    .bind(ws.account_id)
    .bind(pattern)
    .bind(SEARCH_LIMIT)
    .bind(query)
    .bind(words)
    .bind(forms)
    .fetch_all(conn)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(id, number, thread, project, channel, kind, name, body, at)| {
                // What matched can be in a mark that the line leaves out.
                let line = snippet("", &body, query).unwrap_or_else(|| {
                    let start = SNIPPET_BEFORE + SNIPPET_AFTER;
                    plain(&body).chars().take(start).collect()
                });
                json!({
                    "id": id,
                    "number": number,
                    "thread": thread,
                    "channel": channels::key(project),
                    "channel_name": channel,
                    "author": { "kind": kind, "name": name },
                    "snippet": line,
                    "at": time::json(at, ws.zone),
                })
            },
        )
        .collect())
}

/// How many of a collection's newest records a search reads, since their
/// data is decrypted here to find the title.
const RECORDS_SCANNED: i64 = 500;

/// The first `SEARCH_LIMIT` of `titled_records`, best match first, then
/// newest first.
async fn matching_records(
    conn: &mut PgConnection,
    ws: &Ws,
    at_rest: &crate::at_rest::Key,
    preferences: &Value,
    query: &str,
    days: Option<u32>,
    may_read: impl Fn(&str) -> bool,
) -> Result<Vec<Value>, ApiError> {
    let mut found = titled_records(conn, ws, at_rest, preferences, query, days, may_read).await?;
    // Stable: each collection's records are newest first already.
    found.sort_by_key(|(title, others, _)| rank_of(title, others, query));
    Ok(found
        .into_iter()
        .take(SEARCH_LIMIT as usize)
        .map(|(.., json)| json)
        .collect())
}

/// Extension records whose title field, as the manifest's `references`
/// names it, and other names hold every word of `query` or another form of
/// it, each with that title and those names, one a line, newest first within
/// a collection. Only the enabled extensions the token may read are
/// searched, and not their end-to-end encrypted collections, which the
/// device searches. Each result carries the title and
/// not the record's data.
/// `may_read` says whether the caller may read an extension's records.
pub(crate) async fn titled_records(
    conn: &mut PgConnection,
    ws: &Ws,
    at_rest: &crate::at_rest::Key,
    preferences: &Value,
    query: &str,
    days: Option<u32>,
    may_read: impl Fn(&str) -> bool,
) -> Result<Vec<(String, String, Value)>, ApiError> {
    let words = Sought::words(query);
    let mut found = Vec::new();
    for install in super::extensions::all(conn, ws.account_id).await? {
        if install.core()
            || !super::extensions::enabled_for(preferences, &install.extension_id)
            || !may_read(&install.extension_id)
        {
            continue;
        }
        let mut seen = Vec::new();
        let references = install
            .declaration
            .get("references")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for reference in &references {
            let (Some(collection), Some(field)) = (
                reference.get("collection").and_then(Value::as_str),
                reference.get("title").and_then(Value::as_str),
            ) else {
                continue;
            };
            // Only a collection that can be mentioned (`@`, `%`) has records
            // that stand on their own; the others hang off one of those.
            if reference.get("prefix").is_none()
                || seen.contains(&collection)
                || !install.collection(collection)
                || install.encrypted(collection)
            {
                continue;
            }
            seen.push(collection);
            let records = super::extension_records::Records {
                account_id: ws.account_id,
                zone: ws.zone,
                install: install.clone(),
                collection: collection.to_string(),
                keys: None,
                at_rest: at_rest.clone(),
                merges: Arc::default(),
            };
            let view = reference.get("view").and_then(Value::as_str);
            for (record, title, others) in super::extension_records::titled(
                conn,
                &records,
                field,
                |title| {
                    let title = folded(title);
                    words.iter().all(|word| word.within(&title))
                },
                days,
                RECORDS_SCANNED,
            )
            .await?
            {
                let mut json = record;
                json["title"] = json!(title);
                json["view"] = json!(view);
                found.push((title, others, json));
            }
        }
    }
    Ok(found)
}

/// The daily notes, titled YYYY-MM-DD, on the date `query` names however it
/// is written ("december", "14 dec", "14/12"), or none when it names no
/// date. Sealed notes have no readable title here; the device finds those.
pub(crate) async fn daily_notes_on(
    conn: &mut PgConnection,
    account_id: Uuid,
    archive_clause: &str,
    query: &str,
    order: Option<DateOrder>,
) -> Result<Vec<Uuid>, ApiError> {
    let patterns = dates::day_patterns(query, order);
    if patterns.is_empty() {
        return Ok(Vec::new());
    }
    let rows = sqlx::query(&format!(
        "SELECT id, title FROM pages WHERE account_id = $1 AND {archive_clause} \
         AND kind = 'page' AND title ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$'"
    ))
    .bind(account_id)
    .fetch_all(&mut *conn)
    .await?;
    let mut ids = Vec::new();
    for row in rows {
        let title: String = row.try_get("title")?;
        if dates::daily_title_matches(&title, &patterns) {
            ids.push(row.try_get("id")?);
        }
    }
    Ok(ids)
}

/// The notes and canvases of `rows` as search answers them. The body stays out;
/// the `line` of it that matched goes in.
async fn shown_pages(
    conn: &mut PgConnection,
    zone: Tz,
    rows: &[PgRow],
    line: impl Fn(&str, &str) -> Option<String>,
) -> Result<Vec<Value>, ApiError> {
    let mut pages = records::pages(conn, zone, rows, false).await?;
    for (page, row) in pages.iter_mut().zip(rows) {
        let mut body: Option<String> = row.try_get("body")?;
        let kind: String = row.try_get("kind")?;
        let title: String = row.try_get("title")?;
        if kind == canvas::KIND {
            body = body.map(|b| canvas::search_text(&b));
        }
        if let Some(line) = body.as_deref().and_then(|b| line(&title, b))
            && let Some(page) = page.as_object_mut()
        {
            page.insert("snippet".into(), json!(line));
        }
    }
    Ok(pages)
}

/// The tasks of `rows` as search answers them, with the `line` of the notes
/// that matched.
async fn shown_tasks(
    conn: &mut PgConnection,
    ws: &Ws,
    rows: &[PgRow],
    line: impl Fn(&str, &str) -> Option<String>,
) -> Result<Vec<Value>, ApiError> {
    let stored = tasks::rows(rows)?;
    let found = tasks::serialize(conn, ws, &stored).await?;
    let mut found: Vec<Value> = found.iter().map(|t| json!(t)).collect();
    for (task, row) in found.iter_mut().zip(rows) {
        let notes: Option<String> = row.try_get("notes")?;
        let title: String = row.try_get("title")?;
        if let Some(line) = notes.as_deref().and_then(|n| line(&title, n))
            && let Some(task) = task.as_object_mut()
        {
            task.insert("snippet".into(), json!(line));
        }
    }
    Ok(found)
}

/// `GET /search?q=`: pages, tasks, projects, routines, events, extension
/// records and messages in channels matching the text and the filters, each
/// section empty for a family the token cannot read. Only the app's own session
/// finds messages. Blank text finds everything the filters allow, but no records
/// or messages; blank text and no filter finds nothing. When nothing matches,
/// the answer has what comes close (`close.rs`) and `close: true`, unless
/// `close=0` was asked.
async fn search(
    ctx: Ctx<SearchesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let text = params.text("q");
    let query = params::strip(&text);
    let filter = SearchFilter::read(&params)?;
    if params::blank(query) && !filter.any() {
        return Ok(Json(json!({
            "query": query, "pages": [], "tasks": [], "projects": [], "routines": [],
            "events": [], "records": [], "messages": [],
        })));
    }
    let ws = Ws::of(&ctx);
    let (pattern, words, forms) = patterns(query);
    let tag = filter.tag.as_ref().map(|(name, _)| name.clone());
    let mut conn = state.pool.acquire().await?;
    let mut pages = Vec::new();
    if can_read(&ctx, Some("notes")) && filter.wants("pages", true, false) {
        let days = daily_notes_on(
            &mut conn,
            ws.account_id,
            filter.archive_clause(),
            query,
            tasks::date_order(&ctx.account.preferences),
        )
        .await?;
        let on = if tag.is_some() { "$8" } else { "$7" };
        let sql = format!(
            "SELECT {} FROM pages WHERE account_id = $1 AND {} AND kind IN ('page', 'canvas') \
             AND ({} OR id = ANY({on})){} \
             ORDER BY {}, updated_at DESC LIMIT $3",
            records::PAGE_COLUMNS,
            filter.archive_clause(),
            matches("title", canvas::SEARCHED_BODY),
            filter.clauses("pages", "Page", "$7"),
            page_rank(on)
        );
        let mut select = sqlx::query(&sql)
            .bind(ws.account_id)
            .bind(&pattern)
            .bind(SEARCH_LIMIT)
            .bind(query)
            .bind(&words)
            .bind(&forms);
        if let Some(tag) = &tag {
            select = select.bind(tag);
        }
        select = select.bind(&days);
        let rows = select.fetch_all(&mut *conn).await?;
        let line = |title: &str, body: &str| snippet(title, body, query);
        pages = shown_pages(&mut conn, ws.zone, &rows, line).await?;
    }
    let mut found_tasks = Vec::new();
    if can_read(&ctx, Some("tasks")) && filter.wants("tasks", true, true) {
        // Open tasks before done ones that match as well.
        let sql = format!(
            "SELECT {} FROM tasks WHERE account_id = $1 AND {}{} \
             ORDER BY {}, status IN ('done', 'wont_do'), updated_at DESC LIMIT $3",
            tasks::COLUMNS,
            matches("title", "notes"),
            filter.clauses("tasks", "Task", "$7"),
            match_rank("title", "notes")
        );
        let mut select = sqlx::query(&sql)
            .bind(ws.account_id)
            .bind(&pattern)
            .bind(SEARCH_LIMIT)
            .bind(query)
            .bind(&words)
            .bind(&forms);
        if let Some(tag) = &tag {
            select = select.bind(tag);
        }
        let rows = select.fetch_all(&mut *conn).await?;
        let line = |title: &str, notes: &str| snippet(title, notes, query);
        found_tasks = shown_tasks(&mut conn, &ws, &rows, line).await?;
    }
    let mut found_projects = Vec::new();
    if can_read(&ctx, Some("projects")) && filter.wants("projects", false, false) {
        let rows = sqlx::query(&format!(
            "SELECT {} FROM projects WHERE account_id = $1 AND {} AND {}{} AND {PROJECT_SHOWN} \
             ORDER BY {}, position, created_at LIMIT $3",
            projects::COLUMNS,
            filter.archive_clause(),
            matches("name", projects::SEARCHED_NAMES),
            filter.clauses("projects", "Project", "$7"),
            match_rank("name", projects::SEARCHED_NAMES)
        ))
        .bind(ws.account_id)
        .bind(&pattern)
        .bind(None::<i64>)
        .bind(query)
        .bind(&words)
        .bind(&forms)
        .fetch_all(&mut *conn)
        .await?;
        for row in &rows {
            found_projects.push(json!(projects::Stored::from(row)?.json(ws.zone)));
        }
    }
    let mut found_routines = Vec::new();
    if can_read(&ctx, Some("routines")) && filter.wants("routines", false, false) {
        let rows = sqlx::query(&format!(
            "SELECT {} FROM routines WHERE account_id = $1 AND {} AND {}{} \
             ORDER BY {}, position, created_at LIMIT $3",
            routines::COLUMNS,
            filter.archive_clause(),
            matches("name", "NULL"),
            filter.clauses("routines", "Routine", "$7"),
            match_rank("name", "NULL")
        ))
        .bind(ws.account_id)
        .bind(&pattern)
        .bind(None::<i64>)
        .bind(query)
        .bind(&words)
        .bind(&forms)
        .fetch_all(&mut *conn)
        .await?;
        found_routines = records::routines(&mut conn, ws.zone, &rows).await?;
    }
    let mut found_events = Vec::new();
    if can_read(&ctx, Some("calendar")) && filter.wants("events", false, false) {
        let clauses = filter.clauses("calendar_events", "CalendarEvent", "$7");
        found_events = matching_events(&mut conn, &ws, query, &clauses, SEARCH_LIMIT).await?;
        reminders::show_choices(&mut conn, ctx.user.id, &mut found_events).await?;
    }
    let mut found_records = Vec::new();
    if !params::blank(query) && filter.wants("records", false, false) {
        let may_read = |id: &str| {
            super::extension_records::require_extension_data_scope(&ctx, id, true).is_ok()
        };
        found_records = matching_records(
            &mut conn,
            &ws,
            &state.at_rest,
            &ctx.account.preferences,
            query,
            filter.days,
            may_read,
        )
        .await?;
    }
    let mut found_messages = Vec::new();
    if ctx.session.app() && !params::blank(query) && filter.wants("messages", false, false) {
        found_messages = matching_messages(&mut conn, &ws, query, filter.days).await?;
    }
    let mut answer = json!({
        "query": query,
        "pages": pages,
        "tasks": found_tasks,
        "projects": found_projects,
        "routines": found_routines,
        "events": found_events,
        "records": found_records,
        "messages": found_messages,
    });
    let found = |section: &Value| section.as_array().is_some_and(|rows| !rows.is_empty());
    if params.text("close") != "0"
        && let Some(answer) = answer.as_object_mut()
        && !answer.values().any(found)
    {
        drop(conn);
        let close = close::look(&ctx, &state, query, &filter).await?;
        if !close.is_empty() {
            answer.extend(close);
            answer.insert("close".into(), json!(true));
        }
    }
    Ok(Json(answer))
}

/// `GET /report`: the figures for the week holding `date` (`WeeklyReport`).
async fn report(
    ctx: Ctx<ReportsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let ws = Ws::of(&ctx);
    let anchor = date_param(&params, "date")
        .map_err(|()| bad_date())?
        .unwrap_or_else(|| time::today(ws.zone));
    let mut conn = state.pool.acquire().await?;
    let now = time::now();
    let week = reports::week(&mut conn, &ws, &ctx.account.preferences, anchor).await?;
    let runs = &week.runs;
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
                "actual_seconds": routines::seconds(finished.unwrap_or(now), started),
            }))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;

    let start = week.start;
    Ok(Json(json!({
        "week": {
            "start": start.to_string(),
            "end": (start + Days::new(6)).to_string(),
            "previous": (start - Days::new(7)).to_string(),
            "next": (start + Days::new(7)).to_string(),
        },
        "empty": week.empty(),
        "focus_minutes": week.focus_minutes(),
        "flow_sessions": week.flow_sessions(),
        "tasks_done": week.completed.len(),
        "flow_efficiency": week.flow_efficiency,
        "unended_sessions": week.unended,
        "routines_finished": runs.len(),
        "peak_day": week.peak_day.map(|day| day.to_string()),
        "by_day": week.by_day.iter().map(|(date, minutes, flows, done)| json!({
            "date": date.to_string(),
            "focus_minutes": minutes,
            "flow_sessions": flows,
            "tasks_done": done,
        })).collect::<Vec<_>>(),
        "by_project": week.by_project.iter().map(|p| json!({
            "project_id": p.id.map(|id| id.to_string()),
            "name": p.project.name,
            "keyword": p.project.keyword,
            "archived": p.project.archived,
            "minutes": p.minutes,
            "tasks": p.tasks,
        })).collect::<Vec<_>>(),
        "routine_runs": routine_runs,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Postgres folds the case of a pattern itself, and finds neither "ΟΔΟΣ"
    /// by "οδος" nor "İstanbul" by "i̇stanbul".
    #[test]
    fn words_are_searched_as_typed_without_the_punctuation_after_them() {
        let words = |query: &str| patterns(query).1;
        assert_eq!(words("ΟΔΟΣ İstanbul οδοσ"), ["%ΟΔΟΣ%", "%İstanbul%"]);
        assert_eq!(words("dentist, Friday? friday"), ["%dentist%", "%Friday%"]);
        assert_eq!(words("c++ c# .env - ?"), ["%c++%", "%c#%", "%.env%"]);
        assert_eq!(words("- ?"), ["%-%", "%?%"]);
    }

    #[test]
    fn snippets_cut_around_the_first_match_on_one_line() {
        let snippet = |text: &str, query: &str| snippet("", text, query);
        assert_eq!(
            snippet("Ring the\n\nvenue first", "VENUE").as_deref(),
            Some("Ring the venue first")
        );
        let long = format!("{} Café booking {}", "a ".repeat(40), "b ".repeat(60));
        let line = snippet(&long, "café").unwrap();
        assert!(line.starts_with('…') && line.ends_with('…'), "{line}");
        assert!(line.contains("Café booking"), "{line}");
        // A few whole words, then the match, when enough follows it.
        let walk = "Working on my thesis draft and moving flats in January";
        let rest = "b".repeat(90);
        assert_eq!(
            snippet(&format!("{walk} {rest}"), "flats"),
            Some(format!(
                "…draft and moving flats in January {}…",
                &rest[..68]
            ))
        );
        // More of them when little does.
        assert_eq!(snippet(walk, "flats").as_deref(), Some(walk));
        assert_eq!(snippet("Only the title matched", "venue"), None);
        assert_eq!(
            snippet(
                "---\ntags: venue\n---\n## Plan\n- Ring the **venue** about [[Hall]]",
                "venue"
            )
            .as_deref(),
            Some("Plan Ring the venue about Hall")
        );
        // The same body and line as search.test.tsx's "tags, links and checkboxes".
        assert_eq!(
            snippet(
                "- [ ] See [two](https://a.example/b_(c)) for [[Homes|home]]\n#flats soon",
                "#flats"
            )
            .as_deref(),
            Some("See two for home #flats soon")
        );
    }

    /// The same notes and lines as search.test.tsx's "separate words".
    #[test]
    fn snippets_of_separate_words_show_the_place_with_the_most_of_them() {
        let far = "x ".repeat(60);
        let body = format!("Friday drinks. {far}Friday: ring the dentist");
        let line = snippet("Week", &body, "dentist friday").unwrap();
        assert!(line.ends_with("x Friday: ring the dentist"), "{line}");
        assert!(!line.contains("drinks"), "{line}");
        // The shortest of two places with as many.
        let body = format!(
            "Friday drinks with the whole team, then a long list of other plans. \
             Friday: dentist at three {far}"
        );
        let line = snippet("Week", &body, "dentist, friday").unwrap();
        assert!(
            line.starts_with("…of other plans. Friday: dentist"),
            "{line}"
        );
        // The title has them all, and the text holds the whole query.
        assert_eq!(
            snippet("Friday: dentist", "A dentist Friday", "dentist friday").as_deref(),
            Some("A dentist Friday")
        );
    }

    /// The table that search.test.tsx tests the app's own lines with too.
    #[test]
    fn snippets_are_the_lines_the_app_makes() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("snippet_cases.json")).expect("cases are JSON");
        let lines = cases.iter().map(|case| {
            let field = |key: &str| case[key].as_str().unwrap();
            let line = snippet(field("title"), field("body"), field("query"));
            (field("name"), line)
        });
        let expected = cases.iter().map(|case| {
            let line = case["line"].as_str().map(String::from);
            (case["name"].as_str().unwrap(), line)
        });
        let wrong: Vec<_> = lines.zip(expected).filter(|(a, b)| a != b).collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }
}
