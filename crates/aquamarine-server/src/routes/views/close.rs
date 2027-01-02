//! The second look of `GET /search`, for a query that no record holds: what
//! comes close by the rules of the assistant's `search` (`ai/workspace/found.rs`).
//! It reads only what the first look reads, and finds no messages.
use std::time::Duration;

use aquamarine_core::note_search::Query;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    SEARCH_LIMIT, SearchFilter, SearchesController, can_read, plain, shown_pages, shown_tasks,
    snippet, titled_records,
};
use crate::auth::Ctx;
use crate::routes::ai::workspace::found::{self, Notes};
use crate::routes::identity::PROJECT_SHOWN;
use crate::routes::pages::canvas;
use crate::routes::records::{self, Event};
use crate::routes::tasks::{self, Ws};
use crate::routes::{calendar, extension_records, projects, routines};
use crate::{ApiError, AppState, reminders};

/// The longest a second look holds up the answer. One that takes longer finds
/// nothing.
const LONGEST: Duration = Duration::from_secs(2);
const LIMIT: usize = SEARCH_LIMIT as usize;

/// The sections with close matches for `text`, or none when there are none, it
/// is not worth a look or the look took too long. The caller holds no
/// connection.
pub(super) async fn look(
    ctx: &Ctx<SearchesController>,
    state: &AppState,
    text: &str,
    filter: &SearchFilter,
) -> Result<Map<String, Value>, ApiError> {
    if Query::close(text, Ws::of(ctx).date_order).is_none() {
        return Ok(Map::new());
    }
    match tokio::time::timeout(LONGEST, sections(ctx, state, text, filter)).await {
        Ok(found) => found,
        Err(_) => Ok(Map::new()),
    }
}

async fn sections(
    ctx: &Ctx<SearchesController>,
    state: &AppState,
    text: &str,
    filter: &SearchFilter,
) -> Result<Map<String, Value>, ApiError> {
    let _turn = found::turn().await;
    let mut conn = state.pool.acquire().await?;
    let conn = &mut *conn;
    let ws = Ws::of(ctx);
    let account = ws.account_id;
    let tag = filter.tag.as_ref().map(|(name, _)| name.as_str());
    let archive = filter.archive_clause();
    let mut out = Map::new();
    let mut add = |section: &str, rows: Vec<Value>| {
        if !rows.is_empty() {
            out.insert(section.into(), json!(rows));
        }
    };
    let close = async |conn: &mut PgConnection, sql: String| -> Result<Option<Notes>, ApiError> {
        let Some(query) = Query::close(text, ws.date_order) else {
            return Ok(None);
        };
        let found = found::close(conn, account, query, &sql, tag, LIMIT).await?;
        Ok(Some(found).filter(|found| !found.ids.is_empty()))
    };
    if can_read(ctx, Some("notes")) && filter.wants("pages", true, false) {
        let sql = format!(
            "SELECT id, title, {} AS text, kind = 'page' AS daily FROM pages \
             WHERE account_id = $1 AND {archive} AND kind IN ('page', 'canvas'){} \
             ORDER BY updated_at DESC",
            canvas::SEARCHED_BODY,
            filter.clauses("pages", "Page", "$2")
        );
        if let Some(found) = close(&mut *conn, sql).await? {
            let rows = read(conn, account, "pages", records::PAGE_COLUMNS, &found.ids).await?;
            let line = |title: &str, body: &str| line(&found, title, body);
            add("pages", shown_pages(conn, ws.zone, &rows, line).await?);
        }
    }
    if can_read(ctx, Some("tasks")) && filter.wants("tasks", true, true) {
        let sql = format!(
            "SELECT id, title, notes AS text, false AS daily FROM tasks WHERE account_id = $1{} \
             ORDER BY status IN ('done', 'wont_do'), updated_at DESC",
            filter.clauses("tasks", "Task", "$2")
        );
        if let Some(found) = close(&mut *conn, sql).await? {
            let rows = read(conn, account, "tasks", tasks::COLUMNS, &found.ids).await?;
            let line = |title: &str, notes: &str| line(&found, title, notes);
            add("tasks", shown_tasks(conn, &ws, &rows, line).await?);
        }
    }
    if can_read(ctx, Some("projects")) && filter.wants("projects", false, false) {
        let sql = format!(
            "SELECT id, name AS title, {} AS text, false AS daily FROM projects \
             WHERE account_id = $1 AND {archive}{} AND {PROJECT_SHOWN} \
             ORDER BY position, created_at",
            projects::SEARCHED_NAMES,
            filter.clauses("projects", "Project", "$2")
        );
        if let Some(found) = close(&mut *conn, sql).await? {
            let rows = read(conn, account, "projects", projects::COLUMNS, &found.ids).await?;
            let shown = rows
                .iter()
                .map(|row| Ok(json!(projects::Stored::from(row)?.json(ws.zone))))
                .collect::<Result<_, ApiError>>()?;
            add("projects", shown);
        }
    }
    if can_read(ctx, Some("routines")) && filter.wants("routines", false, false) {
        let sql = format!(
            "SELECT id, name AS title, NULL AS text, false AS daily FROM routines \
             WHERE account_id = $1 AND {archive}{} ORDER BY position, created_at",
            filter.clauses("routines", "Routine", "$2")
        );
        if let Some(found) = close(&mut *conn, sql).await? {
            let rows = read(conn, account, "routines", routines::COLUMNS, &found.ids).await?;
            add("routines", records::routines(conn, ws.zone, &rows).await?);
        }
    }
    if can_read(ctx, Some("calendar")) && filter.wants("events", false, false) {
        let sql = format!(
            "SELECT id, title, location AS text, false AS daily FROM calendar_events \
             WHERE account_id = $1 AND (ciphertext IS NULL OR ciphertext = '') {}{} \
             ORDER BY starts_at DESC",
            calendar::shown(conn, account, "id").await?,
            filter.clauses("calendar_events", "CalendarEvent", "$2")
        );
        if let Some(found) = close(&mut *conn, sql).await? {
            let columns = records::EVENT_COLUMNS;
            let rows = read(conn, account, "calendar_events", columns, &found.ids).await?;
            let events = rows.into_iter().map(Event::from);
            let events = events.collect::<Result<Vec<_>, _>>()?;
            let mut shown = records::events(conn, account, ws.zone, &events).await?;
            reminders::show_choices(conn, ctx.user.id, &mut shown).await?;
            add("events", shown);
        }
    }
    if filter.wants("records", false, false)
        && let Some(query) = Query::close(text, ws.date_order)
    {
        let may_read =
            |id: &str| extension_records::require_extension_data_scope(ctx, id, true).is_ok();
        let preferences = &ctx.account.preferences;
        let all = titled_records(
            conn,
            &ws,
            &state.at_rest,
            preferences,
            "",
            filter.days,
            may_read,
        )
        .await?;
        let named = all.iter().filter_map(|(title, others, record)| {
            let id: Uuid = record["id"].as_str()?.parse().ok()?;
            Some((id, title.clone(), others.clone()))
        });
        let ids = found::matching(query, named.collect()).await?;
        let record = |id: &Uuid| {
            let id = id.to_string();
            let found = all.iter().find(|(.., record)| record["id"] == *id);
            found.map(|(.., record)| record.clone())
        };
        add(
            "records",
            ids.iter().take(LIMIT).filter_map(record).collect(),
        );
    }
    Ok(out)
}

/// The rows of `table` with these `ids`, in their order.
async fn read(
    conn: &mut PgConnection,
    account: Uuid,
    table: &str,
    columns: &str,
    ids: &[Uuid],
) -> Result<Vec<sqlx::postgres::PgRow>, sqlx::Error> {
    sqlx::query(&format!(
        "SELECT {columns} FROM {table} WHERE account_id = $1 AND id = ANY($2) \
         ORDER BY array_position($2, id)"
    ))
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await
}

/// The line of `text` around the words that matched, or none when the title has
/// them all.
fn line(found: &Notes, title: &str, text: &str) -> Option<String> {
    snippet("", text, &found.matched(title, &plain(text)))
}
