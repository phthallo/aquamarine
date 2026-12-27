//! What a run read and chose not to propose, kept for its member to add
//! later: the `left_off` tool a run reports it with, the items `GET /needs`
//! lists, and `POST /ai/left_off/:id/add`, which makes the task.
//!
//! Where notes are end-to-end encrypted, the member's device seals the text
//! before it sends the call on, so the server only ever holds a ciphertext.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use aquamarine_core::untrusted;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::actions::{self, ActionStatus, ActionsController};
use super::executor::{self, Failure};
use super::sources::{self, By, Checked, Key, Kind, Made};
use super::toolbox::{self, Outside, Tool};
use super::{agent, blocks, catalog, require_ai_enabled, workspace};
use crate::auth::Ctx;
use crate::changes::{Changes, Maker};
use crate::params::{self, Params};
use crate::routes::pages::publications::Publisher;
use crate::routes::sealed;
use crate::routes::tasks::{self, Ws};
use crate::{ApiError, AppState, time};

pub(super) const TOOL: &str = "left_off";
/// `changes.record_type` of an item.
pub(crate) const LEFT_OFF: &str = "LeftOffItem";
/// Set by the server on a run whose device seals the items it reports.
pub(crate) const SEALS: &str = "seals_left_off";
/// How long an item is listed and kept.
pub(crate) const KEPT: TimeDelta = TimeDelta::days(14);

const REASONS: [&str; 4] = ["unsure", "other_person", "done", "duplicate"];
const PER_RUN: usize = 10;
const LISTED: i64 = 100;
const TITLE_CHARS: usize = 120;
const NAME_CHARS: usize = 80;
const SOURCE_CHARS: usize = 500;
const CIPHERTEXT_BYTES: usize = 4 * 1024;

pub fn router() -> Router<AppState> {
    Router::new().route("/ai/left_off/{id}/add", post(add))
}

/// Sent with every request of a run that can propose tasks, so it is short.
pub(super) fn definition() -> Value {
    json!({
        "name": TOOL,
        "description": "Beside your last changes, list what you read that could be a task but that you didn't propose. Leave out anything nobody would do.",
        "input_schema": {
            "type": "object",
            "properties": { "items": { "type": "array", "maxItems": PER_RUN, "items": {
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "As a short task" },
                    "reason": { "type": "string", "enum": REASONS },
                    "name": { "type": "string", "description": "Who does it, or what it repeats" },
                    "record": { "type": "string", "description": "Id of the record it repeats" },
                    "source": { "type": "string", "description": "Id or link of what you read" },
                },
                "required": ["title", "reason"],
            } } },
            "required": ["items"],
        },
    })
}

/// Who may read the text of what a run of `account` leaves off.
#[derive(Clone, Copy, PartialEq)]
enum Text {
    Plain,
    /// Notes are end-to-end encrypted, so a device seals it.
    Sealed,
    /// Another collection is, whose text the run may hold; nothing is kept.
    Nobody,
}

async fn text_of(conn: &mut PgConnection, account: Uuid) -> Result<Text, ApiError> {
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok(Text::Sealed);
    }
    let any: bool = sqlx::query_scalar(&format!("SELECT {}", encrypted_sql("$1")))
        .bind(account)
        .fetch_one(conn)
        .await?;
    Ok(if any { Text::Nobody } else { Text::Plain })
}

/// SQL for whether any collection of `account` is end-to-end encrypted.
fn encrypted_sql(account: &str) -> String {
    format!(
        "EXISTS (SELECT 1 FROM extension_installs i, jsonb_each(CASE \
         WHEN jsonb_typeof(i.encrypted_collections) = 'object' THEN i.encrypted_collections \
         ELSE '{{}}'::jsonb END) c WHERE i.account_id = {account} AND c.value <> 'null'::jsonb)"
    )
}

/// SQL for the finished runs, by `ai_runs` row `r`, whose transcript holds a
/// call of the tool with its readable titles.
const TOLD: &str = "r.status <> 'running' AND r.transcript::text LIKE '%\"left\\_off\"%'";

/// Clears the transcript of the finished `run` when its workspace was
/// encrypted since the run reported items in it.
pub(super) async fn forget_transcript(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "UPDATE ai_runs r SET transcript = '[]'::jsonb WHERE r.id = $1 AND {TOLD} AND {}",
        encrypted_sql("r.account_id")
    ))
    .bind(run)
    .execute(conn)
    .await?;
    Ok(())
}

/// Whether a run with `context` is offered the tool, given that it can
/// propose tasks. A capture's text is the member's own words, a try saves
/// nothing, and a run asked in a note's margin answers only there.
pub(super) async fn offered(
    conn: &mut PgConnection,
    account: Uuid,
    context: &Map<String, Value>,
) -> Result<bool, ApiError> {
    if ["capture", "replay", "in_place"]
        .iter()
        .any(|key| context.contains_key(*key))
    {
        return Ok(false);
    }
    let set = |key: &str| context.get(key) == Some(&Value::Bool(true));
    Ok(match text_of(conn, account).await? {
        Text::Plain => true,
        Text::Sealed => set("device_loop") && set(SEALS),
        Text::Nobody => false,
    })
}

/// `text` as one visible line of at most `limit` characters.
fn line(text: Option<&Value>, limit: usize) -> String {
    let clean = untrusted::clean(&text.map(params::to_s).unwrap_or_default());
    let line = blocks::squished(Some(&Value::from(clean)), limit + 1);
    if line.chars().count() <= limit {
        return line;
    }
    let cut: String = line.chars().take(limit - 1).collect();
    format!("{}…", cut.trim_end())
}

/// An item as reported, with its text plain or sealed.
struct Item {
    id: Uuid,
    reason: String,
    data: Option<Value>,
    sealed: Option<(String, i32)>,
    fingerprint: Vec<u8>,
}

/// The item in `raw`, or why it is not kept, which never quotes it.
fn read(
    raw: &Value,
    text: Text,
    key_version: Option<i64>,
    user: Uuid,
) -> Result<Item, &'static str> {
    let reason = raw["reason"].as_str().unwrap_or_default();
    if !REASONS.contains(&reason) {
        return Err("its reason must be unsure, other_person, done or duplicate");
    }
    let reason = reason.to_string();
    if text == Text::Plain {
        let title = line(raw.get("title"), TITLE_CHARS);
        if title.is_empty() {
            return Err("it needs a title");
        }
        let name = Some(line(raw.get("name"), NAME_CHARS)).filter(|name| !name.is_empty());
        return Ok(Item {
            id: Uuid::new_v4(),
            reason,
            fingerprint: sources::hashed(user, &Key::new(TOOL, title.to_lowercase())),
            data: Some(json!({ "title": title, "name": name })),
            sealed: None,
        });
    }
    let unsealed = "the device did not encrypt it";
    if text != Text::Sealed || raw.get("title").is_some() || raw.get("name").is_some() {
        return Err(unsealed);
    }
    let sent = |key: &str| raw[key].as_str().unwrap_or_default();
    let version = raw["key_version"].as_i64();
    let ciphertext = sent("ciphertext");
    let (Ok(id), Some(Ok(at))) = (Uuid::parse_str(sent("id")), version.map(i32::try_from)) else {
        return Err(unsealed);
    };
    let whole = version == key_version
        && ciphertext.len() <= CIPHERTEXT_BYTES
        && aquamarine_core::crypto::well_formed(ciphertext);
    if !whole {
        return Err(unsealed);
    }
    Ok(Item {
        id,
        reason,
        data: None,
        sealed: Some((ciphertext.to_string(), at)),
        fingerprint: id.as_bytes().to_vec(),
    })
}

/// Holds the workspaces' rows, which turning encryption on and removing a
/// member lock before they lock runs and items. So it comes first here too.
pub(super) async fn lock_accounts(
    conn: &mut PgConnection,
    accounts: &[Uuid],
) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT 1 FROM accounts WHERE id = ANY($1) ORDER BY id FOR KEY SHARE")
        .bind(accounts)
        .execute(conn)
        .await?;
    Ok(())
}

/// [`lock_accounts`] for the workspaces that hold what was read from a service
/// of `of`. A disconnect calls it before it writes anything, for the same
/// reason.
pub(crate) async fn lock_accounts_of(
    conn: &mut PgConnection,
    of: sources::Of,
) -> Result<(), sqlx::Error> {
    let (user, account) = of.ids();
    let accounts: Vec<Uuid> = sqlx::query_scalar(&format!("SELECT id FROM ({OF}) a (id)"))
        .bind(user)
        .bind(account)
        .fetch_all(&mut *conn)
        .await?;
    lock_accounts(conn, &accounts).await
}

/// SQL for the workspaces of the member `$1`, or the workspace `$2`.
const OF: &str = "SELECT account_id FROM memberships WHERE user_id = $1 \
     UNION SELECT $2::uuid WHERE $2 IS NOT NULL";

/// Those of the connections and tool servers `ids` that are still connected.
/// They stay locked, so that a disconnect waits for this transaction and then
/// finds the items it saved.
async fn connected(conn: &mut PgConnection, ids: &[Uuid]) -> Result<HashSet<Uuid>, sqlx::Error> {
    let mut found = HashSet::new();
    for table in ["connections", "remote_mcp_servers"] {
        let there: Vec<Uuid> = sqlx::query_scalar(&format!(
            "SELECT id FROM {table} WHERE id = ANY($1) ORDER BY id FOR KEY SHARE"
        ))
        .bind(ids)
        .fetch_all(&mut *conn)
        .await?;
        found.extend(there);
    }
    Ok(found)
}

/// SQL for the titles that the member `$2` of `$1` has as a task, an event or
/// a change that waited, and until when an item seen is one of them. Not
/// grouped, as Postgres then takes them for few and loops over them all for
/// each item.
const KNOWN: &str = "known AS MATERIALIZED (\
     SELECT lower(btrim(had.title)) AS title, had.until FROM (\
      SELECT t.title, CASE WHEN t.status IN ('done', 'wont_do') THEN t.updated_at \
        ELSE 'infinity' END AS until \
       FROM tasks t WHERE t.account_id = $1 AND t.parent_id IS NULL \
      UNION ALL SELECT e.title, CASE WHEN e.recurrence IS NULL THEN e.ends_at \
        ELSE 'infinity' END \
       FROM calendar_events e WHERE e.account_id = $1 \
      UNION ALL SELECT a.arguments ->> 'title', 'infinity' FROM ai_actions a \
       WHERE a.account_id = $1 AND a.user_id = $2 \
       AND a.tool IN ('tasks_create', 'events_create') \
       AND a.status IN ('proposed', 'rejected')) had)";

/// Those of `titles` that the member already has at `now`.
async fn known(
    conn: &mut PgConnection,
    by: By,
    titles: &[String],
    now: NaiveDateTime,
) -> Result<HashSet<String>, sqlx::Error> {
    let known: Vec<String> = sqlx::query_scalar(&format!(
        "WITH {KNOWN} SELECT n.title FROM unnest($3::text[]) AS n (title) WHERE EXISTS (\
         SELECT 1 FROM known k WHERE k.title = lower(btrim(n.title)) AND k.until >= $4)"
    ))
    .bind(by.account)
    .bind(by.user)
    .bind(titles)
    .bind(now)
    .fetch_all(conn)
    .await?;
    Ok(known.into_iter().collect())
}

/// Those of the servers `ids` that reach one of `services`.
async fn reached(
    conn: &mut PgConnection,
    ids: &[Uuid],
    services: &BTreeSet<&str>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let servers: Vec<(Uuid, Option<String>, String)> =
        sqlx::query_as("SELECT id, preset, url FROM remote_mcp_servers WHERE id = ANY($1)")
            .bind(ids)
            .fetch_all(conn)
            .await?;
    let reaches = |preset: Option<&str>, url: &str| {
        catalog::reached(preset, url).is_some_and(|service| services.contains(service.key))
    };
    Ok(servers
        .into_iter()
        .filter(|(_, preset, url)| reaches(preset.as_deref(), url))
        .map(|(id, ..)| id)
        .collect())
}

/// The type of the task, event or note `id` names in the workspace.
async fn record(
    conn: &mut PgConnection,
    account: Uuid,
    id: Option<&Value>,
) -> Result<Option<(String, Uuid)>, sqlx::Error> {
    let Some(id) = id.and_then(|id| Uuid::parse_str(params::to_s(id).trim()).ok()) else {
        return Ok(None);
    };
    let found: Option<String> = sqlx::query_scalar(&format!("SELECT {}", type_sql("$2", "$1")))
        .bind(account)
        .bind(id)
        .fetch_one(conn)
        .await?;
    Ok(found.map(|kind| (kind, id)))
}

/// SQL for the type of the record `id` of `account`, null when it is gone.
fn type_sql(id: &str, account: &str) -> String {
    format!(
        "(SELECT 'Task' FROM tasks WHERE id = {id} AND account_id = {account} \
          UNION ALL SELECT 'CalendarEvent' FROM calendar_events WHERE id = {id} AND account_id = {account} \
          UNION ALL SELECT 'Page' FROM pages WHERE id = {id} AND account_id = {account} LIMIT 1)"
    )
}

/// Keeps what the run `by` reports with a call of the tool, and answers the
/// model. `tool` is `tasks_create`, and `made` what the run made so far. A
/// failure is told to the model and never ends the run.
pub(super) async fn report(
    pool: &PgPool,
    by: By,
    tool: &Tool,
    made: &Made,
    input: &Value,
) -> (String, bool) {
    match kept(pool, by, tool, made, input).await {
        Ok(told) => told,
        Err(error) => {
            let error = error.body();
            tracing::error!(run = %by.run, %error, "what a run left off could not be kept");
            ("This could not be kept. Go on without it.".into(), true)
        }
    }
}

async fn kept(
    pool: &PgPool,
    by: By,
    tool: &Tool,
    made: &Made,
    input: &Value,
) -> Result<(String, bool), ApiError> {
    let Some(items) = input["items"].as_array() else {
        return Ok(("Give the items as a list.".into(), true));
    };
    let mut tx = pool.begin().await?;
    // What is read of the workspace next holds until the items are saved.
    lock_accounts(&mut tx, &[by.account]).await?;
    let text = text_of(&mut tx, by.account).await?;
    let key_version = sealed::current_version(&mut tx, by.account, "pages").await?;
    let running: Option<Value> = sqlx::query_scalar(
        "SELECT COALESCE(r.context, '{}'::jsonb) FROM ai_runs r WHERE r.id = $1 AND r.status = 'running' \
         AND EXISTS (SELECT 1 FROM memberships m \
          WHERE m.account_id = r.account_id AND m.user_id = r.user_id) FOR UPDATE OF r",
    )
    .bind(by.run)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(context) = running.filter(|_| text != Text::Nobody) else {
        return Ok(("Nothing was kept. Go on without it.".into(), false));
    };
    let read_from = Outside::of_context(context.as_object().unwrap_or(&Map::new())).connections();
    let named = items
        .iter()
        .take(PER_RUN)
        .filter_map(|raw| Uuid::parse_str(params::to_s(raw.get("source")?).trim()).ok());
    let named: Vec<Uuid> = named.collect();
    let mut services = Outside::synced(&mut tx, by.account, &named)
        .await?
        .connections();
    services.extend(&read_from);
    // Before any item is touched: a disconnect locks its service first too.
    let connected = connected(&mut tx, &services).await?;
    let before: i64 =
        sqlx::query_scalar("SELECT count(*) FROM left_off_items WHERE ai_run_id = $1")
            .bind(by.run)
            .fetch_one(&mut *tx)
            .await?;
    let left = PER_RUN.saturating_sub(usize::try_from(before).unwrap_or(PER_RUN));
    let now = time::now();
    let had = if text == Text::Plain {
        let titles = items.iter().take(PER_RUN);
        let titles: Vec<String> = titles
            .map(|raw| line(raw.get("title"), TITLE_CHARS))
            .collect();
        known(&mut tx, by, &titles, now).await?
    } else {
        HashSet::new()
    };
    let mut changes = Changes::new(by.account);
    changes.by_agent();
    let mut saved = 0;
    let mut problems: Vec<String> = Vec::new();
    for (at, raw) in items.iter().take(PER_RUN).enumerate() {
        if saved == left {
            break;
        }
        let item = match read(raw, text, key_version, by.user) {
            Ok(item) => item,
            Err(why) => {
                problems.push(format!("Item {} was not kept: {why}.", at + 1));
                continue;
            }
        };
        let source = record(&mut tx, by.account, raw.get("source")).await?;
        let mut service = None;
        let mut service_keys = Vec::new();
        let mut from = match &source {
            Some((_, id)) => Outside::synced(&mut tx, by.account, &[*id])
                .await?
                .connections(),
            None => read_from.clone(),
        };
        if source.is_none() && text == Text::Plain {
            let named = line(raw.get("source"), SOURCE_CHARS);
            let about = json!({ sources::ABOUT: [&named] });
            let item = match about.as_object().filter(|_| !named.is_empty()) {
                Some(args) => sources::about(&mut tx, by, None, args).await?,
                None => Default::default(),
            };
            let services = item.services();
            if !services.is_empty() {
                let told = reached(&mut tx, &read_from, &item.reporters()).await?;
                if !told.is_empty() {
                    from = told;
                }
                // The member has, or dismissed, a change about this item.
                let mut known = false;
                for kind in [Kind::Task, Kind::Event] {
                    let checked =
                        sources::check(&mut tx, by, (tool, kind), &about, made, false).await;
                    known |= matches!(checked, Checked::Repeat { .. });
                }
                if known {
                    continue;
                }
                // An earlier run may have put the same item in other words.
                let keys: Vec<Vec<u8>> = item.keys().map(<[u8]>::to_vec).collect();
                let older: Vec<Uuid> = sqlx::query_scalar(
                    "DELETE FROM left_off_items WHERE account_id = $1 AND user_id = $2 \
                     AND ai_run_id <> $3 AND added_at IS NULL AND service_keys && $4 \
                     RETURNING id",
                )
                .bind(by.account)
                .bind(by.user)
                .bind(by.run)
                .bind(&keys)
                .fetch_all(&mut *tx)
                .await?;
                for id in older {
                    changes.deleted(LEFT_OFF, id);
                }
                service = Some((named, services));
                service_keys = keys;
            }
        }
        if !from.iter().all(|id| connected.contains(id)) {
            continue;
        }
        let title = item.data.as_ref().and_then(|data| data["title"].as_str());
        if title.is_some_and(|title| had.contains(title)) {
            continue;
        }
        let about = record(&mut tx, by.account, raw.get("record")).await?;
        let (source_type, source_id) = source.unzip();
        let (record_type, record_id) = about.unzip();
        let (service_item, services) = service.unzip();
        let (ciphertext, version) = item.sealed.unzip();
        let new: Option<Uuid> = sqlx::query_scalar(
            "INSERT INTO left_off_items (id, account_id, user_id, ai_run_id, reason, data, \
             ciphertext, key_version, fingerprint, source_type, source_id, service_item, services, \
             record_type, record_id, created_at, updated_at, read_from, service_keys) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, \
             COALESCE($13, '{}'::text[]), $14, $15, $16, $16, $17, $18) \
             ON CONFLICT DO NOTHING RETURNING id",
        )
        .bind(item.id)
        .bind(by.account)
        .bind(by.user)
        .bind(by.run)
        .bind(&item.reason)
        .bind(&item.data)
        .bind(ciphertext)
        .bind(version)
        .bind(&item.fingerprint)
        .bind(source_type)
        .bind(source_id)
        .bind(service_item)
        .bind(services)
        .bind(record_type)
        .bind(record_id)
        .bind(now)
        .bind(from)
        .bind(service_keys)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(id) = new {
            changes.created(LEFT_OFF, id);
            saved += 1;
        }
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    if saved == 0 && !problems.is_empty() {
        return Ok((problems.join(" "), true));
    }
    let noted = "Noted for the person to look at later. Don't list these in your reply.";
    problems.insert(0, noted.into());
    Ok((problems.join(" "), false))
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    ai_run_id: Uuid,
    reason: String,
    data: Option<Value>,
    ciphertext: Option<String>,
    key_version: Option<i32>,
    source_type: Option<String>,
    source_id: Option<Uuid>,
    service_item: Option<String>,
    services: Vec<String>,
    /// Null once the record is gone.
    record_type: Option<String>,
    /// As saved, also once the record is gone.
    named_type: Option<String>,
    record_id: Option<Uuid>,
    ai_action_id: Option<Uuid>,
    added_at: Option<NaiveDateTime>,
    created_at: NaiveDateTime,
    workflow: Option<String>,
    outside: bool,
}

fn row_sql() -> String {
    format!(
        "SELECT i.id, i.ai_run_id, i.reason, i.data, i.ciphertext, i.key_version, i.source_type, \
         i.source_id, i.service_item, i.services, {} AS record_type, \
         i.record_type AS named_type, i.record_id, i.ai_action_id, \
         i.added_at, i.created_at, w.name AS workflow, r.context ? 'untrusted_read' AS outside \
         FROM left_off_items i JOIN ai_runs r ON r.id = i.ai_run_id \
         LEFT JOIN workflows w ON w.id = r.workflow_id \
         WHERE i.account_id = $1 AND i.user_id = $2",
        type_sql("i.record_id", "i.account_id")
    )
}

impl Row {
    fn json(&self, zone: Tz) -> Value {
        let record = |kind: &Option<String>, id: Option<Uuid>| {
            kind.as_ref()
                .zip(id)
                .map(|(kind, id)| json!({ "type": kind, "id": id.to_string() }))
        };
        json!({
            "id": self.id.to_string(),
            "run_id": self.ai_run_id.to_string(),
            "workflow_name": self.workflow,
            "reason": self.reason,
            "data": self.data,
            "ciphertext": self.ciphertext,
            "key_version": self.key_version,
            "source": record(&self.source_type, self.source_id),
            "service": self.services.first(),
            "record": record(&self.record_type, self.record_id),
            "deleted_record": self.named_type.as_ref().filter(|_| self.record_type.is_none()),
            "outside": self.outside,
            "added_at": self.added_at.map(|at| time::json(at, zone)),
            "at": time::json(self.created_at, zone),
        })
    }
}

/// What `user` can still add, newest first: nothing they added, have as a
/// record or were asked about, and nothing read in a record that is gone.
pub(crate) async fn list(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "WITH {KNOWN} {} AND i.added_at IS NULL AND i.created_at > $3 \
         AND (i.source_id IS NULL OR {} IS NOT NULL) \
         AND NOT EXISTS (SELECT 1 FROM known k \
          WHERE k.title = lower(btrim(i.data ->> 'title')) AND k.until >= i.created_at) \
         ORDER BY i.created_at DESC, i.id DESC LIMIT {LISTED}",
        row_sql(),
        type_sql("i.source_id", "i.account_id"),
    ))
    .bind(account)
    .bind(user)
    .bind(time::now() - KEPT)
    .fetch_all(conn)
    .await?;
    Ok(rows.iter().map(|row| row.json(zone)).collect())
}

/// The items `user` was left in an encrypted workspace, those they added too,
/// for the device that drives a run to open: only it can tell that the run
/// leaves off the same one again.
pub(super) async fn sealed_of(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    zone: Tz,
) -> Result<Vec<Value>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!(
        "{} AND i.ciphertext IS NOT NULL AND i.created_at > $3 ORDER BY i.created_at DESC, i.id DESC",
        row_sql()
    ))
    .bind(account)
    .bind(user)
    .bind(time::now() - KEPT)
    .fetch_all(conn)
    .await?;
    Ok(rows.iter().map(|row| row.json(zone)).collect())
}

/// `user`'s own items among `ids`, for the change feed.
pub(crate) async fn by_ids(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    zone: Tz,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Value>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(&format!("{} AND i.id = ANY($3)", row_sql()))
        .bind(account)
        .bind(user)
        .bind(ids)
        .fetch_all(conn)
        .await?;
    Ok(rows.iter().map(|row| (row.id, row.json(zone))).collect())
}

/// `POST /ai/left_off/:id/add`: makes the task and marks the item, once
/// however often it is asked, and answers the item with the change, whose
/// `POST /ai/actions/:id/undo` takes both back. A device sends the `title`
/// of an item it sealed.
async fn add(
    ctx: Ctx<ActionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    require_ai_enabled(&ctx.user)?;
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Sent {
        title: Option<Value>,
    }
    let sent: Sent = params.parse()?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    let ws = Ws::of(&ctx);
    let mut tx = state.pool.begin().await?;
    lock_accounts(&mut tx, &[ctx.account.id]).await?;
    let item: Row = sqlx::query_as(&format!("{} AND i.id = $3 FOR UPDATE OF i", row_sql()))
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;
    if let Some(action) = item.ai_action_id.filter(|_| item.added_at.is_some()) {
        let action = actions::reload(&mut tx, action).await?;
        return Ok(Json(
            json!({ "item": item.json(ctx.zone), "action": action.json(ctx.zone) }),
        ));
    }
    let title = match &item.data {
        Some(data) => line(data.get("title"), TITLE_CHARS),
        None => line(sent.title.as_ref(), TITLE_CHARS),
    };
    if title.is_empty() {
        return Err(params::invalid(&["Title can't be blank".into()]));
    }
    let mut args = Map::from_iter([("title".to_string(), json!(title))]);
    if item.source_type.as_deref() == Some("Page")
        && let Some((kind, page)) = record(
            &mut tx,
            ctx.account.id,
            item.source_id.map(|id| json!(id)).as_ref(),
        )
        .await?
        && kind == "Page"
    {
        args.insert("page_id".into(), json!(page.to_string()));
    }
    let tool = workspace::tools()
        .into_iter()
        .find(|tool| tool.name == "tasks_create")
        .map(toolbox::from_workspace)
        .ok_or_else(ApiError::internal)?;
    let summary = toolbox::summary(&mut tx, &tool, &args, ctx.account.id, ctx.zone, None).await?;
    let by = By {
        run: item.ai_run_id,
        user: ctx.user.id,
        account: ctx.account.id,
    };
    let now = time::now();
    let run = (by.run, by.user, by.account);
    let action = agent::propose(
        &mut tx,
        run,
        &tool,
        Value::Object(args),
        &summary,
        now,
        None,
    )
    .await?;
    if let Some(named) = &item.service_item {
        let named = Map::from_iter([(sources::ABOUT.to_string(), json!([named]))]);
        let about = sources::about(&mut tx, by, None, &named).await?;
        sources::made(&mut tx, by, Kind::Task, &about, action).await;
    }
    let publisher = Publisher {
        account_id: ctx.account.id,
        preferences: &ctx.account.preferences,
        user_id: ctx.user.id,
        user_name: &ctx.user.name,
        zone: ctx.zone,
        full_session: ctx.session.full(),
        maker: Maker::agent(),
    };
    let proposed = actions::reload(&mut tx, action).await?;
    let apart = sources::tasks_apart(&mut tx, ctx.account.id, &proposed).await?;
    if let Some(args) = proposed.arguments.as_object()
        && tasks::open_twin(&mut tx, ctx.account.id, args, &apart)
            .await?
            .is_some()
    {
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({ "error": "You already have an open task with this title.", "code": "title_open" }),
        ));
    }
    let mut events = match executor::apply(&mut tx, &proposed, &ws, None, &publisher).await {
        Ok(events) => events,
        Err(Failure::Api(error)) => return Err(error),
        Err(Failure::Refused(why)) => return Err(ApiError::new(StatusCode::CONFLICT, why)),
    };
    let done = actions::reload(&mut tx, action).await?;
    if done.status != ActionStatus::Applied {
        let why = done
            .error
            .unwrap_or_else(|| "The task was not made.".into());
        return Err(params::invalid(&[why]));
    }
    sqlx::query(
        "UPDATE left_off_items SET added_at = $2, ai_action_id = $3, updated_at = $2 WHERE id = $1",
    )
    .bind(id)
    .bind(now)
    .bind(action)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE ai_actions SET left_off = true WHERE id = $1")
        .bind(action)
        .execute(&mut *tx)
        .await?;
    let context: Option<Value> = sqlx::query_scalar("SELECT context FROM ai_runs WHERE id = $1")
        .bind(by.run)
        .fetch_one(&mut *tx)
        .await?;
    let read = Outside::of_context(
        context
            .as_ref()
            .and_then(Value::as_object)
            .unwrap_or(&Map::new()),
    );
    let task = done.result.as_ref().and_then(|made| made["id"].as_str());
    if let (Some(mark), Some(task)) = (read.mark(), task.and_then(|id| Uuid::parse_str(id).ok())) {
        sqlx::query("UPDATE tasks SET outside_from = $2 WHERE id = $1")
            .bind(task)
            .bind(mark)
            .execute(&mut *tx)
            .await?;
    }
    let mut changes = Changes::new(ctx.account.id);
    changes.by_agent();
    changes.updated(LEFT_OFF, id);
    events.extend(changes.save(&mut tx).await?);
    let item = by_ids(&mut tx, ctx.account.id, Some(ctx.user.id), ctx.zone, &[id])
        .await?
        .remove(&id);
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(json!({ "item": item, "action": done.json(ctx.zone) })))
}

/// Puts the item that the change `action` added back in the list, once the
/// change is undone.
pub(super) async fn put_back(
    conn: &mut PgConnection,
    action: Uuid,
    changes: &mut Changes,
) -> Result<(), sqlx::Error> {
    let item: Option<Uuid> = sqlx::query_scalar(
        "UPDATE left_off_items SET added_at = NULL, ai_action_id = NULL, updated_at = $2 \
         WHERE ai_action_id = $1 RETURNING id",
    )
    .bind(action)
    .bind(time::now())
    .fetch_optional(conn)
    .await?;
    if let Some(id) = item {
        changes.updated(LEFT_OFF, id);
    }
    Ok(())
}

/// Deletes the items of every member when a collection becomes end-to-end
/// encrypted or the pages move to a new key: their text is plain, or sealed
/// under the key that goes, and only their own member may read them. So do
/// the transcripts of the runs that reported them.
pub(crate) async fn forget_account(
    conn: &mut PgConnection,
    account: Uuid,
    changes: &mut Changes,
) -> Result<(), sqlx::Error> {
    let gone: Vec<Uuid> =
        sqlx::query_scalar("DELETE FROM left_off_items WHERE account_id = $1 RETURNING id")
            .bind(account)
            .fetch_all(&mut *conn)
            .await?;
    for id in gone {
        changes.deleted(LEFT_OFF, id);
    }
    sqlx::query(&format!(
        "UPDATE ai_runs r SET transcript = '[]'::jsonb WHERE r.account_id = $1 AND {TOLD}"
    ))
    .bind(account)
    .execute(conn)
    .await?;
    Ok(())
}

/// Deletes the items read from the connection or tool server `service`,
/// which was disconnected, also those of other members' runs that read a task
/// it wrote. After [`lock_accounts_of`] and the deletion of the service's own
/// row: until then a report could still save one.
pub(crate) async fn forget_service(
    conn: &mut PgConnection,
    service: Uuid,
    of: sources::Of,
) -> Result<(), sqlx::Error> {
    let (user, account) = of.ids();
    let gone: Vec<(Uuid, Uuid)> = sqlx::query_as(&format!(
        "DELETE FROM left_off_items WHERE account_id IN ({OF}) AND $3 = ANY(read_from) \
         RETURNING account_id, id"
    ))
    .bind(user)
    .bind(account)
    .bind(service)
    .fetch_all(&mut *conn)
    .await?;
    // Each save locks a workspace's change feed, so they go in a fixed order.
    let mut by_account: BTreeMap<Uuid, Changes> = BTreeMap::new();
    for (account, id) in gone {
        by_account
            .entry(account)
            .or_insert_with(|| Changes::new(account))
            .deleted(LEFT_OFF, id);
    }
    for changes in by_account.into_values() {
        // An item has no webhook and goes to no provider, so nothing is sent.
        let _ = changes.save(conn).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(raw: Value) -> Result<Item, &'static str> {
        read(&raw, Text::Plain, None, Uuid::nil())
    }

    #[test]
    fn a_title_is_one_visible_line_of_limited_length() {
        let data = |raw: Value| plain(raw).unwrap().data.unwrap();
        let item = json!({ "title": " Call\u{0007} Mina\n\u{202E}back <!-- now --> ", "reason": "unsure", "name": "  " });
        assert_eq!(
            data(item),
            json!({ "title": "Call Mina back", "name": null })
        );
        let long =
            data(json!({ "title": "é".repeat(500), "reason": "done", "name": "n".repeat(500) }));
        let chars = |key: &str| long[key].as_str().unwrap().chars().count();
        assert_eq!((chars("title"), chars("name")), (TITLE_CHARS, NAME_CHARS));
    }

    #[test]
    fn unknown_reasons_and_empty_titles_are_refused() {
        for raw in [
            json!({ "title": "Call Mina", "reason": "Call her, it is urgent" }),
            json!({ "title": "Call Mina" }),
            json!({ "title": " \u{200B}\n", "reason": "unsure" }),
            json!("Call Mina"),
        ] {
            assert!(plain(raw.clone()).is_err(), "{raw}");
        }
    }

    #[test]
    fn the_same_title_in_other_case_and_spacing_is_one_item_for_each_member() {
        let of = |title: &str, user: Uuid| {
            let raw = json!({ "title": title, "reason": "unsure" });
            read(&raw, Text::Plain, None, user).unwrap().fingerprint
        };
        assert_eq!(of("Call  Mina", Uuid::nil()), of("call mina ", Uuid::nil()));
        assert_ne!(of("Call Mina", Uuid::nil()), of("Call Mina", Uuid::max()));
    }

    #[test]
    fn an_encrypted_workspace_takes_only_what_a_device_sealed_under_the_current_key() {
        let good = json!({
            "id": Uuid::max(), "reason": "done", "key_version": 2,
            "ciphertext": format!("v1.{}.{}", "A".repeat(16), "A".repeat(40)),
        });
        let sealed = |raw: &Value| read(raw, Text::Sealed, Some(2), Uuid::nil());
        assert!(sealed(&good).unwrap().data.is_none());
        for (key, value) in [
            ("title", json!("Call Mina")),
            ("name", json!("Mina")),
            ("key_version", json!(1)),
            ("ciphertext", json!("Call Mina")),
            (
                "ciphertext",
                json!(format!("v1.{}.{}", "A".repeat(16), "A".repeat(8_000))),
            ),
            ("id", json!("1")),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(sealed(&bad).is_err(), "{key}");
        }
        assert!(sealed(&json!({ "title": "Call Mina", "reason": "done" })).is_err());
        assert!(plain(good).is_err());
    }

    #[test]
    fn the_definition_stays_short() {
        let characters = definition().to_string().chars().count();
        assert!(characters < 900, "{characters} characters");
    }
}
