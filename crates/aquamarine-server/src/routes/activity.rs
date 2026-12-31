//! `GET /activity`: a receipt for every write, newest first. A receipt is
//! one save of the change log (`changes`, one transaction by one writer) or
//! one AI run's or MCP call's changes (`ai_actions`), whose undo it carries.
use std::collections::HashMap;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::ai::actions;
use super::collections::RESTORABLE;
use super::deleted_items;
use super::identity::{PROJECT_SHOWN, RECORD_SHOWN};
use super::views::family;
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::{COLLECTION, EXTENSION_RECORD};
use crate::params::Params;
use crate::{ApiError, AppState, at_rest, presence, time};

pub struct ActivityController;

impl Controller for ActivityController {
    const PATH: &'static str = "activity";
    const READ: Rule = Rule::AnyRead;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new().route("/activity", get(index))
}

pub(crate) const DEFAULT_LIMIT: i64 = 50;
pub(crate) const MAX_LIMIT: i64 = 200;
/// The records a receipt lists; the rest are counted.
const ITEMS: i64 = 50;
/// The record types Activity lists. Settings, tags, reads and focus timers
/// change too often to be worth a receipt each.
const TYPES: &[&str] = &[
    "Task",
    "Page",
    "CalendarEvent",
    "Project",
    "Routine",
    "Attachment",
    EXTENSION_RECORD,
    // Only its delete ([`list`]).
    COLLECTION,
];
/// Saves of one record by one writer this close together are one receipt,
/// so typing in a note is not a receipt per keystroke.
const MERGE_WITHIN: TimeDelta = TimeDelta::minutes(10);
/// A change the app's AI or an MCP client made is listed with its
/// `ai_actions` row when one was applied or undone this close to it.
const COVERED_WITHIN: &str = "5 seconds";

/// The writer filters, as `?writer=` names them, and the kinds each keeps.
const WRITERS: &[(&str, &[&str])] = &[
    ("you", &["you"]),
    ("members", &["member"]),
    ("ai", &["ai"]),
    ("workflows", &["workflow"]),
    ("agents", &["agent"]),
    ("clients", &["mcp", "client"]),
    ("extensions", &["extension"]),
    ("sync", &["sync"]),
];

/// Who reads Activity: the REST route's session or an MCP client's.
pub(crate) struct Reader<'a> {
    pub(crate) account_id: Uuid,
    pub(crate) user_id: Uuid,
    pub(crate) identity_id: Uuid,
    pub(crate) zone: chrono_tz::Tz,
    /// A session with every scope, which alone sees the AI's changes, as
    /// `/ai/actions` answers only to one.
    pub(crate) full: bool,
    /// The record types the session can read, from [`readable`].
    pub(crate) types: Vec<&'a str>,
    /// Opens an extension record's data, kept encrypted at rest, for its title.
    pub(crate) at_rest: &'a at_rest::Key,
    /// The app itself, which alone hears what was deleted and can come back.
    pub(crate) app: bool,
}

/// The record types Activity lists that a session reading with `allows`
/// can read.
pub(crate) fn readable(allows: impl Fn(&str) -> bool) -> Vec<&'static str> {
    TYPES
        .iter()
        .copied()
        .filter(|t| family(t).is_some_and(|f| allows(&format!("read:{f}"))))
        .collect()
}

/// What a request asks of Activity: `?after=`, `?writer=`,
/// `?record_type=` with `?record_id=`, and `?q=`.
#[derive(Deserialize, Default)]
#[serde(default)]
pub(crate) struct Sent {
    after: Option<String>,
    limit: Option<Value>,
    writer: Option<String>,
    record_type: Option<String>,
    record_id: Option<String>,
    q: Option<String>,
    /// For `context_now`: only receipts after this.
    #[serde(skip)]
    pub(crate) since: Option<NaiveDateTime>,
    /// For `context_now`: without the reader's own writes.
    #[serde(skip)]
    pub(crate) not_yours: bool,
}

/// `?after=`: the `at` and tie-break of the last receipt of the page before.
fn cursor(text: &str) -> Option<(NaiveDateTime, String)> {
    let (micros, tie) = text.split_once('_')?;
    let at = DateTime::from_timestamp_micros(micros.parse().ok()?)?.naive_utc();
    (tie.starts_with("c:") || tie.starts_with("a:")).then(|| (at, tie.to_string()))
}

fn cursor_of(at: NaiveDateTime, tie: &str) -> String {
    format!("{}_{tie}", at.and_utc().timestamp_micros())
}

pub(crate) fn limit_of(value: Option<&Value>) -> Result<i64, ApiError> {
    let limit = match value {
        None | Some(Value::Null) => DEFAULT_LIMIT,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
        Some(_) => 0,
    };
    if limit < 1 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "limit must be a number from 1",
        ));
    }
    Ok(limit.min(MAX_LIMIT))
}

fn bad(message: &str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, message)
}

/// One receipt as the query finds it, before its records are read.
struct Found {
    at: NaiveDateTime,
    tie: String,
    count: i64,
    kind: String,
    name: Option<String>,
    extension_id: Option<String>,
    changes: Vec<i64>,
    actions: Vec<Uuid>,
}

async fn index(
    ctx: Ctx<ActivityController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    let mut sent: Sent = params.parse()?;
    let limit = limit_of(params.get("limit"))?;
    sent.not_yours = params.get("others").and_then(crate::params::boolean) == Some(true);
    let mut conn = state.pool.acquire().await?;
    // "While you were away": since the member was last seen before now,
    // without their own writes. Nothing while they have not been away.
    if params.get("away").and_then(crate::params::boolean) == Some(true) {
        // The cutoff tells when the member was last seen, which only
        // `/presence`'s scope reads.
        if !ctx.session.allows("read:workspace") {
            return Err(ApiError::with(
                StatusCode::FORBIDDEN,
                json!({ "error": "scope read:workspace required", "scopes": ["read:workspace"] }),
            ));
        }
        let now = time::now();
        let me = presence::of(&mut conn, ctx.account.id, ctx.user.id, now).await?;
        let Some(since) = me.away_since else {
            return Ok(Json(json!({ "receipts": [], "next": null })));
        };
        sent.since = Some(since);
        sent.not_yours = true;
    }
    let reader = Reader {
        account_id: ctx.account.id,
        user_id: ctx.user.id,
        identity_id: ctx.session.identity_id,
        zone: ctx.zone,
        full: ctx.session.full(),
        types: readable(|scope| ctx.session.allows(scope)),
        at_rest: &state.at_rest,
        app: ctx.session.app(),
    };
    Ok(Json(list(&mut conn, &reader, &sent, limit).await?))
}

/// One page of receipts, newest first, with the cursor of the next.
pub(crate) async fn list(
    conn: &mut PgConnection,
    reader: &Reader<'_>,
    sent: &Sent,
    limit: i64,
) -> Result<Value, ApiError> {
    let after = match sent.after.as_deref().filter(|a| !a.is_empty()) {
        None => None,
        Some(text) => {
            Some(cursor(text).ok_or_else(|| bad("after is not a cursor this route gave"))?)
        }
    };
    let kinds: Option<Vec<&str>> = match sent.writer.as_deref().filter(|w| !w.is_empty()) {
        None | Some("everyone") => None,
        Some(writer) => Some(
            WRITERS
                .iter()
                .find(|(name, _)| *name == writer)
                .ok_or_else(|| bad("writer must be everyone, you, members, ai, workflows, agents, clients, extensions or sync"))?
                .1
                .to_vec(),
        ),
    };
    let record = match (sent.record_type.as_deref(), sent.record_id.as_deref()) {
        (None, None) => None,
        (Some(kind), Some(id)) if TYPES.contains(&kind) => Some((
            kind.to_string(),
            Uuid::parse_str(id).map_err(|_| bad("record_id must be a record's id"))?,
        )),
        _ => {
            return Err(bad(
                "record_type and record_id go together, and record_type must be a kind Activity lists",
            ));
        }
    };
    let types = &reader.types;
    let q = sent
        .q
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| format!("%{}%", super::pages::like_escape(q)));
    let rows = sqlx::query(&format!(
        "WITH c_groups AS ( \
           SELECT c.created_at AS at, 'c:' || max(c.id) AS tie, c.origin, c.client, \
             c.writer_id, c.writer_identity_id, count(*) AS n, \
             bool_or(c.writer_scopes IS NOT NULL) AS scoped, \
             (array_agg(c.id ORDER BY c.id))[1:{ITEMS}] AS change_ids \
           FROM changes c \
           WHERE c.account_id = $1 AND c.record_type = ANY($3) \
             AND (c.record_type <> '{COLLECTION}' OR c.action = 'deleted') \
             AND ($6::text IS NULL OR (c.record_type = $6 AND c.record_id = $7)) \
             AND ($8::text IS NULL OR c.record_id IN ( \
               SELECT id FROM tasks WHERE account_id = $1 AND title ILIKE $8 \
               UNION ALL SELECT id FROM pages WHERE account_id = $1 AND title ILIKE $8 \
               UNION ALL SELECT id FROM calendar_events WHERE account_id = $1 AND title ILIKE $8 \
               UNION ALL SELECT id FROM projects WHERE account_id = $1 AND name ILIKE $8 \
               UNION ALL SELECT id FROM extension_installs WHERE account_id = $1 \
                 AND name ILIKE $8 \
               UNION ALL SELECT r.id FROM removed_collections r WHERE $15 AND r.account_id = $1 \
                 AND r.name ILIKE $8 AND {RESTORABLE}) \
               OR ($15 AND c.action = 'deleted' AND c.title ILIKE $8 AND EXISTS ( \
                 SELECT 1 FROM deleted_items d WHERE d.account_id = $1 \
                 AND c.record_id = ANY(d.record_ids) AND c.created_at >= d.deleted_at))) \
             AND (c.origin IS NULL OR c.origin NOT IN ('agent', 'mcp') OR NOT EXISTS ( \
               SELECT 1 FROM ai_actions a WHERE a.account_id = c.account_id \
               AND (a.applied_at BETWEEN c.created_at - interval '{COVERED_WITHIN}' \
                 AND c.created_at + interval '{COVERED_WITHIN}' \
                 OR (a.status = 'undone' AND a.updated_at BETWEEN \
                   c.created_at - interval '{COVERED_WITHIN}' \
                   AND c.created_at + interval '{COVERED_WITHIN}')))) \
           GROUP BY c.created_at, c.origin, c.client, c.writer_id, c.writer_identity_id \
         ), c_kinds AS ( \
           SELECT g.at, g.tie, g.n, g.change_ids, NULL::uuid[] AS action_ids, \
             CASE WHEN g.origin = 'agent' THEN 'ai' \
               WHEN g.origin = 'mcp' THEN 'mcp' \
               WHEN g.origin = 'sync' THEN 'sync' \
               WHEN s.extension_id IS NOT NULL OR s.kind = 'extension' \
                 OR (g.origin IS NULL AND g.client IS NOT NULL) THEN 'extension' \
               WHEN g.writer_identity_id IS NULL THEN 'server' \
               WHEN g.scoped THEN 'client' \
               WHEN g.writer_identity_id = $4 THEN 'you' \
               ELSE 'member' END AS kind, \
             CASE WHEN g.origin IN ('mcp', 'sync') THEN g.client \
               WHEN g.origin = 'agent' THEN NULL \
               WHEN s.extension_id IS NOT NULL OR s.kind = 'extension' THEN s.extension_id \
               WHEN g.origin IS NULL AND g.client IS NOT NULL THEN g.client \
               WHEN g.scoped THEN COALESCE(s.name, 'API client') \
               ELSE u.name END AS name, \
             COALESCE(s.extension_id, CASE WHEN g.origin IS NULL THEN g.client END) AS extension_id \
           FROM c_groups g \
           LEFT JOIN sessions s ON s.id = g.writer_id \
           LEFT JOIN users u ON u.identity_id = g.writer_identity_id \
         ), a_groups AS ( \
           SELECT max(COALESCE(a.applied_at, a.created_at)) AS at, \
             'a:' || COALESCE(a.ai_run_id, a.id) AS tie, count(*) AS n, \
             NULL::bigint[] AS change_ids, \
             (array_agg(a.id ORDER BY a.created_at, a.id))[1:{ITEMS}] AS action_ids, \
             CASE WHEN bool_or(ag.id IS NOT NULL) THEN 'agent' \
               WHEN bool_or(w.id IS NOT NULL) THEN 'workflow' \
               WHEN bool_or(a.client IS NOT NULL) THEN 'mcp' ELSE 'ai' END AS kind, \
             COALESCE(max(ag.name), max(w.name), max(a.client)) AS name, \
             NULL::text AS extension_id \
           FROM ai_actions a \
           LEFT JOIN ai_runs r ON r.id = a.ai_run_id \
           LEFT JOIN workflows w ON w.id = r.workflow_id \
           LEFT JOIN users ag ON ag.id = w.agent_id AND ag.is_agent \
           WHERE $5 AND a.account_id = $1 AND a.user_id = $2 \
             AND a.status IN ('applied', 'undone', 'failed') AND a.moved_with IS NULL \
             AND ($7::uuid IS NULL OR (a.arguments::text || COALESCE(a.result::text, '') \
               || COALESCE(a.undo::text, '')) LIKE '%' || $7::text || '%') \
             AND ($8::text IS NULL OR a.summary ILIKE $8) \
           GROUP BY COALESCE(a.ai_run_id, a.id) \
         ) \
         SELECT * FROM (SELECT * FROM c_kinds UNION ALL SELECT * FROM a_groups) g \
         WHERE ($9::text[] IS NULL OR g.kind = ANY($9)) \
           AND ($10::timestamp IS NULL OR (g.at, g.tie COLLATE \"C\") < ($10, $11 COLLATE \"C\")) \
           AND ($13::timestamp IS NULL OR g.at > $13) AND (NOT $14 OR g.kind <> 'you') \
         ORDER BY g.at DESC, g.tie COLLATE \"C\" DESC LIMIT $12"
    ))
    .bind(reader.account_id)
    .bind(reader.user_id)
    .bind(types)
    .bind(reader.identity_id)
    .bind(reader.full)
    .bind(record.as_ref().map(|r| r.0.as_str()))
    .bind(record.as_ref().map(|r| r.1))
    .bind(q.as_deref())
    .bind(kinds.as_deref())
    .bind(after.as_ref().map(|a| a.0))
    .bind(after.as_ref().map(|a| a.1.as_str()))
    .bind(limit + 1)
    .bind(sent.since)
    .bind(sent.not_yours)
    .bind(reader.app)
    .fetch_all(&mut *conn)
    .await?;
    let more = rows.len() as i64 > limit;
    let mut found = Vec::new();
    for row in rows.iter().take(limit as usize) {
        found.push(Found {
            at: row.try_get("at")?,
            tie: row.try_get("tie")?,
            count: row.try_get("n")?,
            kind: row.try_get("kind")?,
            name: row.try_get("name")?,
            extension_id: row.try_get("extension_id")?,
            changes: row
                .try_get::<Option<Vec<i64>>, _>("change_ids")?
                .unwrap_or_default(),
            actions: row
                .try_get::<Option<Vec<Uuid>>, _>("action_ids")?
                .unwrap_or_default(),
        });
    }
    let next = more
        .then(|| found.last().map(|f| cursor_of(f.at, &f.tie)))
        .flatten();
    let receipts = receipts(conn, reader, found).await?;
    Ok(json!({ "receipts": receipts, "next": next }))
}

/// A row of `changes` a receipt lists.
struct Item {
    record_type: String,
    record_id: Uuid,
    action: String,
    finished: bool,
    fields: Vec<String>,
    extension_id: Option<String>,
    collection: Option<String>,
    /// What a deleted record was called.
    title: Option<String>,
}

/// What a record is called now, and whether it is still there and no merge
/// hides it. `None` for a record that is gone.
struct Named {
    title: Option<String>,
    sealed: bool,
    present: bool,
}

/// The rows `ids` of `changes`, by their id.
async fn items(
    conn: &mut PgConnection,
    account: Uuid,
    ids: &[i64],
) -> Result<HashMap<i64, Item>, sqlx::Error> {
    let mut items: HashMap<i64, Item> = HashMap::new();
    for row in sqlx::query(
        "SELECT id, record_type, record_id, action, finished, fields, \
         COALESCE(extension_id, (SELECT i.extension_id FROM extension_installs i \
           WHERE i.id = record_id AND i.account_id = $1)) AS extension_id, collection, title \
         FROM changes WHERE account_id = $1 AND id = ANY($2)",
    )
    .bind(account)
    .bind(ids)
    .fetch_all(conn)
    .await?
    {
        items.insert(
            row.try_get("id")?,
            Item {
                record_type: row.try_get("record_type")?,
                record_id: row.try_get("record_id")?,
                action: row.try_get("action")?,
                finished: row.try_get("finished")?,
                fields: row
                    .try_get::<Option<Vec<String>>, _>("fields")?
                    .unwrap_or_default(),
                extension_id: row.try_get("extension_id")?,
                collection: row.try_get("collection")?,
                title: row.try_get("title")?,
            },
        );
    }
    Ok(items)
}

/// The records that the changes `ids` are of, by the change, in the form that a
/// receipt has them, but for those that are gone.
pub(crate) async fn records(
    conn: &mut PgConnection,
    account: Uuid,
    key: &at_rest::Key,
    ids: &[i64],
) -> Result<HashMap<i64, Value>, ApiError> {
    let items = items(conn, account, ids).await?;
    let names = names(conn, account, key, items.values()).await?;
    let records = items.iter().filter_map(|(id, item)| {
        let named = names.get(&(item.record_type.clone(), item.record_id));
        let named = named.filter(|named| named.present)?;
        Some((*id, item_json(item, Some(named))))
    });
    Ok(records.collect())
}

async fn receipts(
    conn: &mut PgConnection,
    reader: &Reader<'_>,
    found: Vec<Found>,
) -> Result<Vec<Value>, ApiError> {
    let change_ids: Vec<i64> = found.iter().flat_map(|f| f.changes.clone()).collect();
    let action_ids: Vec<Uuid> = found.iter().flat_map(|f| f.actions.clone()).collect();
    let items = items(conn, reader.account_id, &change_ids).await?;
    let names = names(conn, reader.account_id, reader.at_rest, items.values()).await?;
    let mut by_action: HashMap<String, Value> = HashMap::new();
    for action in actions::json_of(conn, reader.user_id, &action_ids, reader.zone).await? {
        if let Some(id) = action["id"].as_str() {
            by_action.insert(id.to_string(), action);
        }
    }
    let offers = if reader.app {
        let deleted = items.values().filter(|item| item.action == "deleted");
        let mut ids: Vec<Uuid> = deleted.map(|item| item.record_id).collect();
        ids.extend(by_action.values().filter_map(deleted_event));
        deleted_items::offers(conn, reader.account_id, reader.user_id, &ids).await?
    } else {
        Vec::new()
    };
    let mut out: Vec<Value> = Vec::new();
    // The last receipt kept, to fold the next into when both save the same
    // record by the same writer.
    let mut last: Option<(NaiveDateTime, String, Option<String>, Vec<Uuid>)> = None;
    for f in found {
        let writer = json!({ "kind": f.kind, "name": f.name, "extension_id": f.extension_id });
        if f.changes.is_empty() {
            let list: Vec<Value> = f
                .actions
                .iter()
                .filter_map(|id| by_action.remove(&id.to_string()))
                .collect();
            // Only a line whose every change can be taken back.
            let gone: Vec<Uuid> = list.iter().filter_map(deleted_event).collect();
            let kept = offers.iter().filter(|offer| gone.contains(&offer.id));
            let kept: Vec<Value> = kept.map(offer_json).collect();
            let whole = !kept.is_empty() && kept.len() as i64 == f.count;
            let mut receipt = json!({
                "id": f.tie,
                "at": time::json(f.at, reader.zone),
                "writer": writer,
                "count": f.count,
                "items": [],
                "actions": list,
            });
            if whole {
                receipt["restore"] = Value::Array(kept);
            }
            out.push(receipt);
            last = None;
            continue;
        }
        let mut list: Vec<Value> = f
            .changes
            .iter()
            .filter_map(|id| items.get(id))
            .map(|item| item_json(item, names.get(&(item.record_type.clone(), item.record_id))))
            .collect();
        // A later delete of the same record is another line's.
        let mut restore = Vec::new();
        for offer in offers.iter().filter(|offer| offer.deleted_at <= f.at) {
            let mut here = false;
            for (item, shown) in f
                .changes
                .iter()
                .filter_map(|id| items.get(id))
                .zip(&mut list)
            {
                if item.action == "deleted" && offer.record_ids.contains(&item.record_id) {
                    let own = item.record_id == offer.id;
                    shown["title"] = json!(if own { &offer.title } else { &item.title });
                    here = true;
                }
            }
            if here {
                restore.push(offer_json(offer));
            }
        }
        let ids: Vec<Uuid> = f
            .changes
            .iter()
            .filter_map(|id| items.get(id))
            .map(|i| i.record_id)
            .collect();
        let updates_only = f
            .changes
            .iter()
            .filter_map(|id| items.get(id))
            .all(|i| i.action == "updated");
        // Newest first: a fold reaches back to an earlier save of the same
        // record by the same writer, and counts it.
        if updates_only
            && ids.len() == 1
            && let Some((at, kind, name, record)) = &last
            && *record == ids
            && *kind == f.kind
            && *name == f.name
            && *at - f.at <= MERGE_WITHIN
            && let Some(prev) = out.last_mut()
        {
            prev["saves"] = json!(prev["saves"].as_i64().unwrap_or(1) + 1);
            let mut fields: Vec<Value> = prev["items"][0]["fields"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for field in list[0]["fields"].as_array().into_iter().flatten() {
                if !fields.contains(field) {
                    fields.push(field.clone());
                }
            }
            prev["items"][0]["fields"] = Value::Array(fields);
            last = Some((f.at, f.kind, f.name, ids));
            continue;
        }
        out.push(json!({
            "id": f.tie,
            "at": time::json(f.at, reader.zone),
            "writer": writer,
            "count": f.count,
            "items": list,
            "actions": [],
        }));
        if let Some(receipt) = out.last_mut().filter(|_| !restore.is_empty()) {
            receipt["restore"] = Value::Array(restore);
        }
        last = updates_only.then_some((f.at, f.kind, f.name, ids));
    }
    Ok(out)
}

/// The event that a change of the AI or an MCP client deleted, once that change
/// has no undo of its own.
fn deleted_event(action: &Value) -> Option<Uuid> {
    let stands = action["tool"] == "events_delete"
        && action["status"] == "applied"
        && action["undoable"] != true;
    let id = action["arguments"]["id"].as_str().filter(|_| stands)?;
    Uuid::parse_str(id).ok()
}

/// What Undo of a delete brings back, in the form of a receipt's record.
fn offer_json(offer: &deleted_items::Offer) -> Value {
    let mut out = json!({
        "record_type": offer.record_type,
        "record_id": offer.id.to_string(),
        "action": "deleted",
        "fields": [],
        "title": offer.title,
        "present": false,
    });
    if offer.title.is_none() {
        out["sealed"] = json!(true);
    }
    if let Some(collection) = &offer.extension_id {
        out["extension_id"] = json!(collection);
    }
    out
}

fn item_json(item: &Item, named: Option<&Named>) -> Value {
    let action = if item.finished {
        "completed"
    } else {
        item.action.as_str()
    };
    let mut out = json!({
        "record_type": item.record_type,
        "record_id": item.record_id.to_string(),
        "action": action,
        "fields": item.fields,
        "title": named.and_then(|n| n.title.clone()),
        "present": named.is_some_and(|n| n.present),
    });
    if named.is_some_and(|n| n.sealed) {
        out["sealed"] = json!(true);
    }
    if let Some(extension) = &item.extension_id {
        out["extension_id"] = json!(extension);
        out["collection"] = json!(item.collection);
    }
    out
}

/// The current title of each record `items` name, read in plain only where
/// the record is not end-to-end encrypted: a sealed one's title is the
/// device's to open.
async fn names<'a>(
    conn: &mut PgConnection,
    account: Uuid,
    key: &at_rest::Key,
    items: impl Iterator<Item = &'a Item>,
) -> Result<HashMap<(String, Uuid), Named>, ApiError> {
    let mut by_type: HashMap<&str, Vec<Uuid>> = HashMap::new();
    for item in items {
        let list = by_type.entry(item.record_type.as_str()).or_default();
        if !list.contains(&item.record_id) {
            list.push(item.record_id);
        }
    }
    let mut out = HashMap::new();
    for (record_type, ids) in by_type {
        let sql = match record_type {
            "Task" => {
                "SELECT id, title, false AS sealed, true AS present \
                 FROM tasks WHERE account_id = $1 AND id = ANY($2)"
            }
            "Page" => {
                "SELECT id, title, ciphertext IS NOT NULL AS sealed, archived_at IS NULL AS present \
                 FROM pages WHERE account_id = $1 AND id = ANY($2)"
            }
            "CalendarEvent" => {
                "SELECT id, title, ciphertext IS NOT NULL AS sealed, true AS present \
                 FROM calendar_events WHERE account_id = $1 AND id = ANY($2)"
            }
            "Project" => &format!(
                "SELECT id, name AS title, false AS sealed, \
                     archived_at IS NULL AND {PROJECT_SHOWN} AS present \
                     FROM projects WHERE account_id = $1 AND id = ANY($2)"
            ),
            "Routine" => {
                "SELECT id, name AS title, false AS sealed, archived_at IS NULL AS present \
                 FROM routines WHERE account_id = $1 AND id = ANY($2)"
            }
            "Attachment" => {
                "SELECT id, name AS title, ciphertext IS NOT NULL AS sealed, true AS present \
                 FROM attachments WHERE account_id = $1 AND id = ANY($2)"
            }
            COLLECTION => {
                "SELECT id, name AS title, false AS sealed, true AS present \
                 FROM extension_installs WHERE account_id = $1 AND id = ANY($2)"
            }
            EXTENSION_RECORD => &format!(
                "SELECT id, CASE WHEN ciphertext IS NULL THEN data END AS title, \
                 ciphertext IS NOT NULL AS sealed, {RECORD_SHOWN} AS present \
                 FROM extension_records WHERE account_id = $1 AND id = ANY($2) \
                 AND NOT EXISTS (SELECT 1 FROM removed_collections gone \
                 WHERE gone.account_id = $1 AND gone.extension_id = extension_records.extension_id)"
            ),
            _ => continue,
        };
        for row in sqlx::query(sql)
            .bind(account)
            .bind(&ids)
            .fetch_all(&mut *conn)
            .await?
        {
            let sealed: bool = row.try_get("sealed")?;
            let mut title: Option<String> = row.try_get("title")?;
            if record_type == EXTENSION_RECORD {
                title = title
                    .and_then(|stored| key.decrypt(&stored).ok())
                    .as_deref()
                    .and_then(record_title);
            }
            out.insert(
                (record_type.to_string(), row.try_get("id")?),
                Named {
                    title: title.filter(|t| !sealed && !t.is_empty()),
                    sealed,
                    present: row.try_get("present")?,
                },
            );
        }
    }
    Ok(out)
}

/// An extension record's `title` or `name`, from its stored data.
pub(crate) fn record_title(data: &str) -> Option<String> {
    let value: Value = serde_json::from_str(data).ok()?;
    ["title", "name"]
        .iter()
        .find_map(|key| value.get(key).and_then(Value::as_str))
        .map(|t| t.chars().take(200).collect())
}
