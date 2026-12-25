//! `records_history`: a record's change rows for the app's AI, newest
//! first, with who made each and the names of the fields it changed.
use axum::http::StatusCode;
use chrono::{NaiveDate, NaiveDateTime, TimeDelta};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::workspace;
use crate::auth::CAPTURE;
use crate::routes::tasks::Ws;
use crate::{ApiError, params, recurrence, time};

pub(super) const RECORDS_HISTORY: &str = "records_history";
pub(super) const HISTORY_LIMIT: i64 = 20;
const DEFAULT_LIMIT: i64 = 10;
/// How much of a field's current text is answered.
const VALUE_CHARS: usize = 500;
/// How far back the previous occurrence of a repeating event is looked for.
const OCCURRENCE_REACH: TimeDelta = TimeDelta::days(400);
const AGENT: &str = "Aquamarine AI";

/// The tool's answer for `args`: `kind`, `id` and `limit`.
pub(super) async fn history(
    conn: &mut PgConnection,
    ws: &Ws,
    args: &Map<String, Value>,
) -> Result<Value, ApiError> {
    let kind = args.get("kind").map(params::to_s).unwrap_or_default();
    let (record_type, table) = match kind.as_str() {
        "task" => ("Task", "tasks"),
        "event" => ("CalendarEvent", "calendar_events"),
        "page" => ("Page", "pages"),
        "project" => ("Project", "projects"),
        _ => {
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "kind must be task, event, page or project",
            ));
        }
    };
    let id = args.get("id").map(params::to_s).unwrap_or_default();
    let id = workspace::find_id(conn, table, ws.account_id, &id).await?;
    let limit = args
        .get("limit")
        .map_or(DEFAULT_LIMIT, workspace::to_i)
        .clamp(1, HISTORY_LIMIT);
    let rows = sqlx::query(
        "SELECT c.created_at, c.action, c.origin, c.client, c.fields, u.name AS user_name, \
         s.kind AS session_kind, s.name AS session_name, s.extension_id AS session_extension \
         FROM changes c \
         LEFT JOIN users u ON u.identity_id = c.writer_identity_id \
         LEFT JOIN sessions s ON s.id = c.writer_id \
         WHERE c.account_id = $1 AND c.record_type = $2 AND c.record_id = $3 \
         ORDER BY c.id DESC LIMIT $4",
    )
    .bind(ws.account_id)
    .bind(record_type)
    .bind(id)
    .bind(limit)
    .fetch_all(&mut *conn)
    .await?;
    let mut changed: Vec<String> = Vec::new();
    let mut changes = Vec::new();
    for row in rows {
        let at: NaiveDateTime = row.try_get("created_at")?;
        let fields: Option<Vec<String>> = row.try_get("fields")?;
        let mut change = json!({
            "at": time::json(at, ws.zone),
            "action": row.try_get::<String, _>("action")?,
        });
        let (by, client) = maker(&row)?;
        if let Some(by) = by {
            change["by"] = json!(by);
        }
        if let Some(client) = client {
            change["client"] = json!(client);
        }
        if let Some(fields) = fields.filter(|f| !f.is_empty()) {
            for field in &fields {
                if !changed.contains(field) {
                    changed.push(field.clone());
                }
            }
            change["fields"] = json!(fields);
        }
        changes.push(change);
    }
    let record = workspace::one(conn, ws, record_type, id).await?;
    let sealed = record.get("ciphertext").is_some_and(|c| !c.is_null());
    let mut out = json!({ "kind": kind, "id": id, "changes": changes });
    if sealed {
        out["encrypted"] = json!(true);
    } else {
        let current: Map<String, Value> = changed
            .iter()
            .filter_map(|field| Some((field.clone(), cut(record.get(field)?))))
            .collect();
        if !current.is_empty() {
            out["current_values"] = Value::Object(current);
        }
    }
    if kind == "event"
        && let Some(previous) = previous_occurrence(conn, ws, id).await?
    {
        out["previous_occurrence"] = previous;
    }
    Ok(out)
}

/// Who made a change: the member, or the AI, MCP client or connected
/// calendar; and the token or extension a member's change came through.
fn maker(row: &sqlx::postgres::PgRow) -> Result<(Option<String>, Option<String>), sqlx::Error> {
    let origin: Option<String> = row.try_get("origin")?;
    let client: Option<String> = row.try_get("client")?;
    Ok(match origin.as_deref() {
        Some("agent") => (Some(AGENT.into()), None),
        Some(_) => (client, None),
        None => {
            let kind: Option<String> = row.try_get("session_kind")?;
            // The member's own devices, such as a phone and its capture box.
            let through = if matches!(kind.as_deref(), Some("browser" | "device" | CAPTURE)) {
                None
            } else {
                row.try_get::<Option<String>, _>("session_extension")?
                    .or(row.try_get("session_name")?)
            };
            (row.try_get("user_name")?, through)
        }
    })
}

/// `value` with its text cut to `VALUE_CHARS`.
fn cut(value: &Value) -> Value {
    match value {
        Value::String(text) if text.chars().count() > VALUE_CHARS => {
            json!(text.chars().take(VALUE_CHARS).collect::<String>())
        }
        other => other.clone(),
    }
}

/// The date of the last occurrence of the repeating event `id` that began
/// before now, and a note linked to the event for that day: one that links
/// to it or that it links to, dated that day or made on it.
async fn previous_occurrence(
    conn: &mut PgConnection,
    ws: &Ws,
    id: Uuid,
) -> Result<Option<Value>, ApiError> {
    let row = sqlx::query(
        "SELECT starts_at, ends_at, all_day, recurrence, excluded_dates, timezone, record_refs \
         FROM calendar_events WHERE account_id = $1 AND id = $2",
    )
    .bind(ws.account_id)
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let recurrence: Option<String> = row.try_get("recurrence")?;
    let (Some(rule), Some(starts), Some(ends)) = (
        recurrence.filter(|r| !params::blank(r)),
        row.try_get::<Option<NaiveDateTime>, _>("starts_at")?,
        row.try_get::<Option<NaiveDateTime>, _>("ends_at")?,
    ) else {
        return Ok(None);
    };
    let zone = recurrence::zone(
        row.try_get::<Option<String>, _>("timezone")?.as_deref(),
        ws.home,
    );
    let now = time::now();
    let excluded: String = row.try_get("excluded_dates")?;
    let Some((start, _)) = recurrence::occurrences(
        Some(&rule),
        &excluded,
        (starts, ends),
        row.try_get("all_day")?,
        (now - OCCURRENCE_REACH, now),
        zone,
    )
    .into_iter()
    .rfind(|(start, _)| *start < now) else {
        return Ok(None);
    };
    let date: NaiveDate = time::date_in(start, zone);
    let refs: String = row.try_get("record_refs")?;
    let linked: Vec<Uuid> = refs
        .split(',')
        .filter_map(|r| r.trim().strip_prefix("aquamarine/note-"))
        .filter_map(|r| Uuid::parse_str(r).ok())
        .collect();
    let note = sqlx::query(
        "SELECT id, title, ciphertext IS NOT NULL AS sealed FROM pages \
         WHERE account_id = $1 AND archived_at IS NULL \
         AND ($2 = ANY(record_refs) OR id = ANY($3)) \
         AND (note_date = $4 OR (created_at AT TIME ZONE 'UTC' AT TIME ZONE $5)::date = $6) \
         ORDER BY updated_at DESC LIMIT 1",
    )
    .bind(ws.account_id)
    .bind(format!("aquamarine/event-{id}"))
    .bind(&linked)
    .bind(date.to_string())
    .bind(zone.name())
    .bind(date)
    .fetch_optional(&mut *conn)
    .await?;
    let mut previous = json!({ "date": date.to_string() });
    if let Some(note) = note {
        let mut linked = json!({ "id": note.try_get::<Uuid, _>("id")? });
        if !note.try_get::<bool, _>("sealed")? {
            linked["title"] = json!(note.try_get::<String, _>("title")?);
        }
        previous["note"] = linked;
    }
    Ok(Some(previous))
}
