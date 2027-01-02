//! `PUT /extensions/:extension_id/encryption/:collection`,
//! `GET /extensions/aquamarine/encryption/:collection/records`
//! (`Api::V1::ExtensionEncryptionsController`) and what else a move sends:
//! `.../attached` and `.../pages/named_versions`.
//!
//! The PUT moves a collection to a new key: the first time from plain
//! records to end-to-end encryption, after that a re-key. The device sends
//! every record encrypted under the new key with the `updated_at` it read,
//! and the new key wrapped for every key holder that keeps access. In one
//! transaction the server checks nothing changed since, stores the
//! ciphertext as sent, drops the old key versions and signs out the
//! sessions in `revoke_session_ids`. `aquamarine` is the built-in install
//! whose collections are the workspace's pages and its own calendar events.
use std::collections::HashMap;

use aquamarine_core::crypto;
use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDateTime};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use super::about;
use super::agent_instructions;
use super::ai::{self, blocks};
use super::extension_records as records;
use super::extensions::{self, CORE, Install};
use super::identity::{self, deleted::to_seal};
use super::keys::{self, Grants, refuse};
use super::members::lock_account;
use super::pages::{NAME_MAX_CIPHERTEXT_BYTES, like_escape};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::public_form::form;
use crate::{ApiError, AppState, at_rest, meaning, preferences, reminders, time};

pub struct ExtensionEncryptionsController;

impl Controller for ExtensionEncryptionsController {
    const PATH: &'static str = "extension_encryptions";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
    /// A runner reads sealed pages in bulk to find the memory note.
    const RUNNER_READ: Rule = Rule::Own;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/extensions/{extension_id}/encryption/{collection}/attached",
            get(attached),
        )
        .route(
            "/extensions/aquamarine/encryption/{collection}/records",
            get(core_records),
        )
        .route(
            "/extensions/aquamarine/encryption/pages/named_versions",
            get(named_versions),
        )
        .route(
            "/extensions/{extension_id}/encryption/{collection}",
            put(update).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
        )
}

/// Rails takes a body of any size; this server holds one in memory, and a
/// re-key carries every record of the collection.
pub(super) const MAX_BODY_BYTES: usize = 256 * 1024 * 1024;
const PAGE: i64 = 500;
/// `SealedRows::MAX_STAMPS`.
const MAX_STAMPS: i64 = 20_000;
/// `ExtensionRecord::MAX_CIPHERTEXT_BYTES` and `Sealed::MAX_CIPHERTEXT_BYTES`.
const RECORD_MAX_CIPHERTEXT_BYTES: usize = 256 * 1024 * 4 / 3 + 64;
const SEALED_MAX_CIPHERTEXT_BYTES: usize = 8 * 1024 * 1024;

/// A collection of the core install (`ExtensionInstall::CORE_COLLECTIONS`
/// and `CORE_TOOLS`) with the fields `Sealed` seals.
struct Core {
    table: &'static str,
    record_type: &'static str,
    fields: &'static [&'static str],
    /// Narrows the table to the rows the collection holds.
    scope: &'static str,
    /// The tools that return the records' text or keep it for Undo, besides
    /// [`ai::SEALED_TEXT_TOOLS`].
    tools: &'static [&'static str],
}

const PAGES: Core = Core {
    table: "pages",
    record_type: "Page",
    fields: &["title", "body"],
    scope: "",
    tools: &[
        "notes_get",
        "notes_list",
        "search",
        "notes_move",
        "notes_archive",
        "notes_restore",
        "notes_publication_get",
        "notes_unpublish",
        "notes_questions",
        "notes_draft_answer",
        "notes_check_watches",
        "notes_reading_digest",
        "notes_add_results",
        "meetings_tasks",
    ],
};

/// Events from Google stay plain.
const EVENTS: Core = Core {
    table: "calendar_events",
    record_type: "CalendarEvent",
    fields: &[
        "title",
        "location",
        "meeting_url",
        "description",
        "record_refs",
    ],
    scope: " AND source = 'aquamarine'",
    tools: &["events_list", "today", "events_create"],
};

fn core(collection: &str) -> Option<&'static Core> {
    match collection {
        "pages" => Some(&PAGES),
        "calendar_events" => Some(&EVENTS),
        _ => None,
    }
}

const RUNNER_REFUSED: &str = "a runner reads only the sealed notes here";

pub(super) fn conflict() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "records changed since they were read; read them again and retry",
    )
}

/// The objects of a re-key's list parameter by their `id`; 409 for an item
/// that is not an object.
fn sent_by_id(list: Option<&Value>) -> Result<HashMap<String, Map<String, Value>>, ApiError> {
    let mut sent = HashMap::new();
    for raw in keys::array(list) {
        let Value::Object(raw) = raw else {
            return Err(conflict());
        };
        sent.insert(text(&raw, "id"), raw);
    }
    Ok(sent)
}

/// `raw[key].to_s`.
fn text(raw: &Map<String, Value>, key: &str) -> String {
    raw.get(key).map(params::to_s).unwrap_or_default()
}

/// 409 unless `raw` was read at `at`, to the millisecond.
fn read_at(raw: &Map<String, Value>, at: NaiveDateTime) -> Result<(), ApiError> {
    let read = parse_millis(&text(raw, "updated_at")).ok_or_else(conflict)?;
    if read != at.and_utc().timestamp_millis() {
        return Err(conflict());
    }
    Ok(())
}

/// `Time#iso8601(3)` in UTC, as the device echoes it back.
fn millis(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// `Time.iso8601(text)` truncated to the millisecond, or `None` where Ruby
/// raises.
pub(super) fn parse_millis(text: &str) -> Option<i64> {
    let text = text.trim();
    let at = DateTime::parse_from_rfc3339(text)
        .map(|t| t.naive_utc())
        .or_else(|_| NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f"))
        .ok()?;
    Some(at.and_utc().timestamp_millis())
}

/// `ExtensionInstall.core_for`: the workspace's built-in install, made on
/// first use with the encryption its stored keys name.
async fn core_for(pool: &PgPool, account: Uuid) -> Result<Install, ApiError> {
    let mut conn = pool.acquire().await?;
    if let Some(install) = extensions::find(&mut conn, account, CORE).await? {
        return Ok(install);
    }
    let encrypted = extensions::restored_encryption(&mut conn, account, CORE).await?;
    let schema = json!({ "schema": { "type": "object" } });
    let declaration = json!({
        "collections": { "pages": schema, "calendar_events": schema },
        "tools": [],
    });
    sqlx::query(
        "INSERT INTO extension_installs (account_id, extension_id, name, version, declaration, \
         encrypted_collections, created_at, updated_at) VALUES ($1, $2, 'Aquamarine', '1.0.0', $3, $4, $5, $5) \
         ON CONFLICT (account_id, extension_id) DO NOTHING",
    )
    .bind(account)
    .bind(CORE)
    .bind(&declaration)
    .bind(&encrypted)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    extensions::find(&mut conn, account, CORE)
        .await?
        .ok_or_else(ApiError::internal)
}

/// `GET /extensions/aquamarine/encryption/:collection/records`: every page
/// or app calendar event as moving to a new key reads extension records,
/// the sealed fields as `data` when plain, else the ciphertext. `stamps`
/// and `ids` work as they do for records.
async fn core_records(
    ctx: Ctx<ExtensionEncryptionsController>,
    State(state): State<AppState>,
    Path(collection): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    // A runner reads sealed notes here and nothing else: never a plain
    // record, and never calendar events.
    let runner = ctx.session.runner();
    if runner && collection != "pages" {
        return Err(ApiError::forbidden(RUNNER_REFUSED));
    }
    let install = core_for(&state.pool, ctx.account.id).await?;
    let core = core(&collection)
        .filter(|_| install.collection(&collection))
        .ok_or_else(ApiError::not_found)?;
    let table = core.table;
    let scope = if runner {
        format!(
            "{} AND ciphertext IS NOT NULL AND ciphertext <> ''",
            core.scope
        )
    } else {
        core.scope.to_string()
    };

    if params.present("stamps") {
        let rows = sqlx::query(&format!(
            "SELECT id, updated_at FROM {table} WHERE account_id = $1{scope} \
             AND ciphertext IS NOT NULL AND ciphertext <> '' ORDER BY id LIMIT {MAX_STAMPS}"
        ))
        .bind(ctx.account.id)
        .fetch_all(&state.pool)
        .await?;
        return Ok(Json(records::stamps(&rows)?));
    }

    let columns = format!(
        "id, updated_at, ciphertext, key_version, {}",
        core.fields.join(", ")
    );
    let rows = if params.has("ids") {
        let ids = records::batch_ids(&params.text("ids"));
        sqlx::query(&format!(
            "SELECT {columns} FROM {table} WHERE account_id = $1{scope} AND id = ANY($2) ORDER BY id"
        ))
        .bind(ctx.account.id)
        .bind(&ids)
        .fetch_all(&state.pool)
        .await?
    } else {
        let offset = params.get("offset").map_or(0, records::to_i).max(0);
        sqlx::query(&format!(
            "SELECT {columns} FROM {table} WHERE account_id = $1{scope} ORDER BY id LIMIT {PAGE} OFFSET $2"
        ))
        .bind(ctx.account.id)
        .bind(offset)
        .fetch_all(&state.pool)
        .await?
    };

    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let updated_at: NaiveDateTime = row.try_get("updated_at")?;
        let ciphertext: Option<String> = row.try_get("ciphertext")?;
        let mut fields = Map::new();
        for field in core.fields {
            fields.insert(
                (*field).to_string(),
                json!(row.try_get::<Option<String>, _>(*field)?),
            );
        }
        let mut item = json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "updated_at": millis(updated_at),
        });
        if ciphertext.as_deref().is_some_and(|c| !params::blank(c)) {
            item["ciphertext"] = json!(ciphertext);
            item["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
            // A field sealed before it joined the sealed ones (a page's
            // title) is still plain; the device adds it to what it
            // re-encrypts.
            fields.retain(|_, v| v.as_str().is_some_and(|s| !s.is_empty()));
            if !fields.is_empty() && !runner {
                item["data"] = Value::Object(fields);
            }
        } else {
            item["data"] = Value::Object(fields);
        }
        out.push(item);
    }
    Ok(Json(Value::Array(out)))
}

/// The `:extension_id` and `:collection` of the PUT, with the route
/// constraint checked before authentication as Rails' router does.
struct Target {
    extension_id: String,
    collection: String,
}

impl FromRequestParts<AppState> for Target {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let Path((extension_id, collection)) =
            Path::<(String, String)>::from_request_parts(parts, state)
                .await
                .map_err(|_| ApiError::not_found())?;
        if !extensions::routable(&extension_id) {
            return Err(ApiError::not_found());
        }
        Ok(Self {
            extension_id,
            collection,
        })
    }
}

/// A member whose account key held the old key, or who gets the first.
#[derive(sqlx::FromRow)]
struct Person {
    #[sqlx(rename = "id")]
    key_id: Uuid,
    name: String,
}

/// A member's key token that held the old key.
#[derive(sqlx::FromRow)]
struct Token {
    id: Uuid,
    name: Option<String>,
}

/// The workspace members' identities, for `account.users`.
const MEMBER_IDENTITIES: &str = "SELECT u.identity_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.account_id = $1";

/// Names as `identity.user&.name || identity.email_address`.
const PERSON_COLUMNS: &str = "k.id, COALESCE(u.name, i.email_address) AS name FROM identity_keys k \
    JOIN identities i ON i.id = k.identity_id LEFT JOIN users u ON u.identity_id = i.id";

/// `previous_people`: members whose current account key held `version`.
async fn previous_people(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    collection: &str,
    version: i32,
) -> Result<Vec<Person>, ApiError> {
    Ok(sqlx::query_as(&format!(
        "SELECT {PERSON_COLUMNS} WHERE k.retired_at IS NULL AND k.identity_id IN ({MEMBER_IDENTITIES}) \
         AND k.id IN (SELECT identity_key_id FROM collection_keys WHERE account_id = $1 \
         AND extension_id = $2 AND collection = $3 AND key_version = $4) ORDER BY k.created_at"
    ))
    .bind(account)
    .bind(extension_id)
    .bind(collection)
    .bind(version)
    .fetch_all(&mut *conn)
    .await?)
}

/// `everyone`: every member's current account key; refused while a member
/// has none.
async fn everyone(conn: &mut PgConnection, account: Uuid) -> Result<Vec<Person>, ApiError> {
    let lacking: Vec<Option<String>> = sqlx::query_scalar(
        "SELECT u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.account_id = $1 \
         AND NOT EXISTS (SELECT 1 FROM identity_keys k WHERE k.identity_id = u.identity_id \
         AND k.retired_at IS NULL) ORDER BY m.created_at",
    )
    .bind(account)
    .fetch_all(&mut *conn)
    .await?;
    if !lacking.is_empty() {
        let names: Vec<String> = lacking.into_iter().map(Option::unwrap_or_default).collect();
        return Err(refuse(format!(
            "{} must set up an account key before this workspace can encrypt",
            names.join(", ")
        )));
    }
    Ok(sqlx::query_as(&format!(
        "SELECT {PERSON_COLUMNS} WHERE k.retired_at IS NULL AND k.identity_id IN ({MEMBER_IDENTITIES}) \
         ORDER BY k.created_at"
    ))
    .bind(account)
    .fetch_all(&mut *conn)
    .await?)
}

/// `previous_tokens`: members' key tokens that held `version`, less the
/// revoked ones. A token from before certificates is left out: the device
/// re-keying cannot tell it from one the server added.
async fn previous_tokens(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    collection: &str,
    version: i32,
    revoked: &[Uuid],
) -> Result<Vec<Token>, ApiError> {
    Ok(sqlx::query_as(&format!(
        "SELECT s.id, s.name FROM sessions s WHERE s.identity_id IN ({MEMBER_IDENTITIES}) \
         AND s.secret_digest IS NOT NULL AND s.public_key IS NOT NULL AND s.token_certificate IS NOT NULL \
         AND s.id IN (SELECT session_id FROM collection_keys WHERE account_id = $1 \
         AND extension_id = $2 AND collection = $3 AND key_version = $4) \
         AND NOT (s.id = ANY($5)) ORDER BY s.created_at"
    ))
    .bind(account)
    .bind(extension_id)
    .bind(collection)
    .bind(version)
    .bind(revoked)
    .fetch_all(&mut *conn)
    .await?)
}

/// `PUT /extensions/:extension_id/encryption/:collection`.
async fn update(
    target: Target,
    ctx: Ctx<ExtensionEncryptionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    match update_once(&target, &ctx, &state, &params).await {
        Err(error) if error.deadlock() => {
            super::goal_keeper::again(update_once(&target, &ctx, &state, &params).await)
        }
        done => done,
    }
}

async fn update_once(
    target: &Target,
    ctx: &Ctx<ExtensionEncryptionsController>,
    state: &AppState,
    params: &Params,
) -> Result<Json<Value>, ApiError> {
    let Target {
        extension_id,
        collection,
    } = target;
    let account = ctx.account.id;
    let install = if extension_id == CORE {
        core_for(&state.pool, account).await?
    } else {
        let mut conn = state.pool.acquire().await?;
        extensions::find(&mut conn, account, extension_id)
            .await?
            .ok_or_else(ApiError::not_found)?
    };
    if !install.collection(collection) {
        return Err(ApiError::not_found());
    }

    let mut tx = state.pool.begin().await?;
    // Adding a member takes the same lock, so no member joins between this
    // check and the commit.
    lock_account(&mut tx, account).await?;
    sqlx::query("SELECT id FROM extension_installs WHERE id = $1 FOR UPDATE")
        .bind(install.id)
        .execute(&mut *tx)
        .await?;
    let install = extensions::find(&mut tx, account, extension_id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    // A new own collection that waits for its first key, empty.
    let waited = install.waits_for_key(collection);
    let current = install
        .key_version(collection)
        .filter(|v| !v.is_null() && !waited)
        .map(preferences::integer);

    let identity = ctx.session.identity_id;
    let mine = keys::current_key(&mut tx, identity).await?;
    let full = match &mine {
        Some(key) => keys::full_grant(&mut tx, key.id, ctx.session.id).await?,
        None => false,
    };
    let Some(mine) = mine.filter(|_| full) else {
        return Err(refuse(
            "only a desktop device that holds the whole account key can change a collection's encryption",
        ));
    };
    let version = current.unwrap_or(0) + 1;
    if params.get("key_version").map_or(0, records::to_i) != version {
        return Err(refuse(format!("key version must be {version}")));
    }
    let version_column =
        i32::try_from(version).map_err(|_| refuse(format!("key version must be {version}")))?;
    if let Some(current) = current
        && !keys::holds(
            &mut tx,
            ctx.session.id,
            identity,
            account,
            extension_id,
            collection,
            current,
        )
        .await?
    {
        return Err(refuse(
            "only a device that holds the current key can move the collection to a new one",
        ));
    }

    if version == 1 && install.own() && !waited {
        super::collections::refuse_just_changed(&mut tx, account, &install).await?;
    }

    let revoked = keys::revoked(&mut tx, ctx, params).await?;
    // Turning encryption on gives every member the key; a re-key keeps
    // everyone who held the old one, except revoked tokens. A collection that
    // waits takes no record until this is done, so it doesn't wait for every
    // member's account key as well: the device wraps it for the members it
    // has verified, and the others get it as they get the notes' key.
    let (people, tokens) = match current {
        Some(current) => {
            let current = i32::try_from(current).unwrap_or(i32::MAX);
            (
                previous_people(&mut tx, account, extension_id, collection, current).await?,
                previous_tokens(
                    &mut tx,
                    account,
                    extension_id,
                    collection,
                    current,
                    &revoked,
                )
                .await?,
            )
        }
        None if waited => (Vec::new(), Vec::new()),
        None => (everyone(&mut tx, account).await?, Vec::new()),
    };

    let closed = form::closed_over(&mut tx, account, extension_id).await?;
    sqlx::query(
        "UPDATE extension_installs SET encrypted_collections = encrypted_collections || \
         jsonb_build_object($2::text, $3::integer), updated_at = $4 WHERE id = $1",
    )
    .bind(install.id)
    .bind(collection)
    .bind(version_column)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;

    // Another member's token gets the new key only if it held the old one.
    let token_ids: Vec<Uuid> = tokens.iter().map(|t| t.id).collect();
    let raws = keys::array(Some(params.require("grants")?));
    let grants = Grants {
        account,
        identity,
        granter: None,
        signer: Some(&mine),
        tokens: &token_ids,
    }
    .add(&mut tx, &raws)
    .await?;
    let missing: Vec<String> = people
        .iter()
        .filter(|p| !grants.iter().any(|g| g.identity_key_id == Some(p.key_id)))
        .map(|p| p.name.clone())
        .chain(
            tokens
                .iter()
                .filter(|t| !grants.iter().any(|g| g.session_id == Some(t.id)))
                .map(|t| t.name.clone().unwrap_or_else(|| "a token".into())),
        )
        .collect();
    if !missing.is_empty() {
        return Err(refuse(format!(
            "the new key must be wrapped for {} too",
            missing.join(", ")
        )));
    }
    if !grants.iter().any(|g| g.identity_key_id == Some(mine.id)) {
        return Err(refuse("the new key must be wrapped for your account key"));
    }

    let mut changes = Changes::new(account);
    form::note_closed(&mut tx, account, extension_id, &closed, &mut changes).await?;
    rewrite_records(
        &mut tx,
        account,
        &install,
        collection,
        version_column,
        params,
        &mut changes,
    )
    .await?;
    // `rewrite_records` locked the pages, so no vector is saved after this.
    let vectors = install.core()
        && collection == PAGES.table
        && meaning::forget_workspace(&mut tx, account).await?;
    if version == 1 || (install.core() && collection == PAGES.table) {
        ai::left_off::forget_account(&mut tx, account, &mut changes).await?;
    }
    if version == 1 {
        // The device sealed what it was shown. What the records kept of removed
        // fields is gone, as the server keeps no readable copy.
        if let Some(mut shape) = install.shape() {
            if !waited {
                shape.forget(&shape.removed_before(None));
                extensions::declare(&mut tx, install.id, &shape.name, &shape.declaration()).await?;
            }
            changes.updated(crate::changes::COLLECTION, install.id);
        }
        redact_ai_history(&mut tx, account, &install, collection).await?;
        sqlx::query(
            "UPDATE changes SET title = NULL WHERE account_id = $1 AND title IS NOT NULL \
             AND (extension_id = $2 AND collection = $3 OR record_type = $4)",
        )
        .bind(account)
        .bind(extension_id)
        .bind(collection)
        .bind((install.core() && collection == "calendar_events").then_some("CalendarEvent"))
        .execute(&mut *tx)
        .await?;
        ai::member_questions::forget_text(&mut tx, account).await?;
        super::asks::forget_text(&mut tx, account).await?;
        super::goal_keeper::collection_encrypted(&mut tx, account, (extension_id, collection))
            .await?;
        if install.core() && collection == PAGES.table {
            ai::line_changes::forget(&mut tx, account).await?;
            super::facts::forget(&mut tx, account).await?;
        }
        if install.core() && collection == EVENTS.table {
            reminders::forget_event_titles(&mut tx, account, &mut changes).await?;
        }
        super::facts::forget_collection(&mut tx, account, extension_id, collection).await?;
        ai::corrections::forget_collection(&mut tx, account, (extension_id, collection)).await?;
    }
    rewrite_attached(
        &mut tx,
        &state.at_rest,
        account,
        extension_id,
        collection,
        version_column,
        params,
    )
    .await?;
    if install.core() {
        super::deleted_items::forget_collection(&mut tx, account, collection).await?;
    }
    if install.core() && collection == PAGES.table {
        // An earlier ciphertext kept for the Undo of an AI change is under
        // the key this move drops.
        sqlx::query(
            "UPDATE ai_actions SET undo = NULL WHERE account_id = $1 AND undo ->> 'kind' = $2",
        )
        .bind(account)
        .bind(super::ai::actions::SEALED_PAGE_UNDO)
        .execute(&mut *tx)
        .await?;
        rewrite_named_versions(&mut tx, account, version_column, params).await?;
        // Other earlier text of a page is plain, or sealed under the key
        // this move drops.
        sqlx::query("DELETE FROM page_versions WHERE account_id = $1 AND named_at IS NULL")
            .bind(account)
            .execute(&mut *tx)
            .await?;
        rewrite_attachments(&mut tx, account, version_column, params).await?;
        // Earlier versions of a file are plain, or sealed under the key
        // this move drops; their bytes go in the next file sweep.
        sqlx::query("DELETE FROM attachment_versions WHERE account_id = $1")
            .bind(account)
            .execute(&mut *tx)
            .await?;
    }
    super::workflow_keys::delete_of_collection(
        &mut tx,
        account,
        extension_id,
        collection,
        &install.name,
    )
    .await?;
    sqlx::query(
        "DELETE FROM collection_keys WHERE account_id = $1 AND extension_id = $2 \
         AND collection = $3 AND key_version < $4",
    )
    .bind(account)
    .bind(extension_id)
    .bind(collection)
    .bind(version_column)
    .execute(&mut *tx)
    .await?;
    // Grants and collection keys to these sessions go with them (foreign
    // keys cascade, as `Session` `dependent: :delete_all` does).
    sqlx::query("DELETE FROM sessions WHERE id = ANY($1)")
        .bind(&revoked)
        .execute(&mut *tx)
        .await?;
    let rekey: Value =
        sqlx::query_scalar("SELECT collections_to_rekey FROM accounts WHERE id = $1")
            .bind(account)
            .fetch_one(&mut *tx)
            .await?;
    let rekey: Vec<Value> = match rekey {
        Value::Array(items) => items
            .into_iter()
            .filter(|item| {
                !(item.get("extension_id").and_then(Value::as_str) == Some(extension_id.as_str())
                    && item.get("collection").and_then(Value::as_str) == Some(collection.as_str()))
            })
            .collect(),
        _ => Vec::new(),
    };
    sqlx::query("UPDATE accounts SET collections_to_rekey = $2 WHERE id = $1")
        .bind(account)
        .bind(Value::Array(rekey))
        .execute(&mut *tx)
        .await?;
    let install = extensions::find(&mut tx, account, extension_id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    super::workflows::resolve_auto(&mut tx, &state.pool, account).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    if vectors {
        meaning::vacuum(&state.pool).await;
    }
    Ok(Json(install.json(ctx.zone)))
}

/// One stored record of the collection, locked for the move.
#[derive(sqlx::FromRow)]
struct Stored {
    id: Uuid,
    updated_at: NaiveDateTime,
    /// A page whose body was plain text, whose links go with it.
    had_body: bool,
}

/// `rewrite_records`: every record of the collection, as sent, read at the
/// `updated_at` it still has, else 409. The ciphertext is stored as sent
/// and the plain fields are blanked.
async fn rewrite_records(
    tx: &mut PgConnection,
    account: Uuid,
    install: &Install,
    collection: &str,
    version: i32,
    params: &Params,
    changes: &mut Changes,
) -> Result<(), ApiError> {
    let sent = sent_by_id(params.get("records"))?;
    let core = if install.core() {
        core(collection)
    } else {
        None
    };
    let stored: Vec<Stored> = match core {
        Some(core) => {
            let body = if core.table == "pages" {
                "body <> ''"
            } else {
                "false"
            };
            sqlx::query_as(&format!(
                "SELECT id, updated_at, {body} AS had_body FROM {} WHERE account_id = $1{} ORDER BY id FOR UPDATE",
                core.table, core.scope
            ))
            .bind(account)
            .fetch_all(&mut *tx)
            .await?
        }
        None => sqlx::query_as(
            "SELECT id, updated_at, false AS had_body FROM extension_records WHERE account_id = $1 \
                 AND extension_id = $2 AND collection = $3 ORDER BY id FOR UPDATE",
        )
        .bind(account)
        .bind(&install.extension_id)
        .bind(collection)
        .fetch_all(&mut *tx)
        .await?,
    };

    let mut ids: Vec<String> = stored.iter().map(|r| r.id.to_string()).collect();
    ids.sort();
    let mut named: Vec<&String> = sent.keys().collect();
    named.sort();
    if ids.iter().ne(named.iter().copied()) {
        return Err(conflict());
    }
    for record in &stored {
        read_at(&sent[&record.id.to_string()], record.updated_at)?;
    }

    let now = time::now();
    for record in &stored {
        let ciphertext = text(&sent[&record.id.to_string()], "ciphertext");
        let (limit, too_large) = match core {
            Some(_) => (
                SEALED_MAX_CIPHERTEXT_BYTES,
                "Ciphertext is larger than 8 MB",
            ),
            None => (
                RECORD_MAX_CIPHERTEXT_BYTES,
                "Ciphertext is larger than 256 KB",
            ),
        };
        let mut errors = Vec::new();
        if ciphertext.len() > limit {
            errors.push(too_large.to_string());
        } else if !crypto::well_formed(&ciphertext) {
            errors.push("Ciphertext is not an encrypted value".to_string());
        }
        // An event whose ciphertext is blank is not sealed, so its title
        // must be present.
        if core.is_some_and(|c| c.table == "calendar_events") && params::blank(&ciphertext) {
            errors.push("Title can't be blank".to_string());
        }
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let (sql, record_type) = match core {
            Some(core) if core.table == "pages" => (
                // A daily note's plain date would give its title away.
                "UPDATE pages SET title = '', body = '', record_refs = '{}', \
                 note_date = NULLIF(note_date, title), ciphertext = $2, \
                 key_version = $3, updated_at = $4 WHERE id = $1",
                core.record_type,
            ),
            Some(core) => (
                "UPDATE calendar_events SET title = '', location = '', meeting_url = '', \
                 description = '', record_refs = '', ciphertext = $2, key_version = $3, updated_at = $4 WHERE id = $1",
                core.record_type,
            ),
            None => (
                "UPDATE extension_records SET data = NULL, ciphertext = $2, key_version = $3, \
                 updated_at = $4 WHERE id = $1",
                crate::changes::EXTENSION_RECORD,
            ),
        };
        sqlx::query(sql)
            .bind(record.id)
            .bind(&ciphertext)
            .bind(version)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        // `refresh_links`: a sealed page links nowhere the server can see.
        if record.had_body {
            sqlx::query("DELETE FROM page_links WHERE source_page_id = $1")
                .bind(record.id)
                .execute(&mut *tx)
                .await?;
        }
        changes.updated(record_type, record.id);
    }
    Ok(())
}

/// Rows sealed under a collection's key beside its records, each a table
/// and the condition that narrows it to the collection, with `$1` the
/// account, `$2` the extension and `$3` the collection. Beside the pages:
/// what each member did with a note suggestion, the answers kept on notes,
/// what the changes that the app proposed say, and the handwriting on notes and tasks. Beside calendar events: the
/// handwriting on events and days. Beside an extension collection: the
/// handwriting on its records, and what Undo of a merge of two of them needs.
fn attached_sources(
    extension_id: &str,
    collection: &str,
) -> &'static [(&'static str, &'static str)] {
    match (extension_id, collection) {
        (CORE, "pages") => &[
            (
                "suggestion_decisions",
                " AND (page_id IS NOT NULL OR ciphertext IS NOT NULL)",
            ),
            ("page_ai_comments", ""),
            ("sealed_changes", ""),
            ("ink", " AND target_kind IN ('page', 'task')"),
        ],
        (CORE, "calendar_events") => &[("ink", " AND target_kind IN ('event', 'day')")],
        (CORE, _) => &[],
        _ => &[
            (
                "ink",
                " AND target_kind = 'record' AND target_id IN (SELECT id FROM extension_records \
                 WHERE account_id = $1 AND extension_id = $2 AND collection = $3)",
            ),
            (
                MERGES,
                " AND record_type = 'ExtensionRecord' AND data IS NOT NULL AND undone_at IS NULL \
                 AND from_id IN (SELECT id FROM extension_records \
                 WHERE account_id = $1 AND extension_id = $2 AND collection = $3)",
            ),
            (
                DELETED,
                " AND extension_id = $2 AND collection = $3 AND (kind IN ('record', 'ink') \
                 OR kind = 'merge' AND data IS NOT NULL AND stored ->> 'undone_at' IS NULL)",
            ),
        ],
    }
}
const MERGES: &str = "record_merges";
/// What Undo of a delete needs (`identity/deleted.rs`).
const DELETED: &str = "deleted_merges";

/// A row's `updated_at` and `data` in `table`. What a merge keeps is encrypted
/// at rest, and only changes in a save of the record that it kept, whose own
/// `updated_at` then moves.
fn attached_columns(table: &str) -> (&'static str, &'static str) {
    match table {
        MERGES => ("created_at AS updated_at", "to_jsonb(data) AS data"),
        DELETED => (
            "created_at AS updated_at",
            "jsonb_build_array(kind, data) AS data",
        ),
        _ => ("updated_at", "data"),
    }
}
const ATTACHED_MAX_CIPHERTEXT_BYTES: usize = 128 * 1024;

fn attached_ciphertext(table: &str, ciphertext: &str) -> Result<(), ApiError> {
    let most = match table {
        MERGES | DELETED => RECORD_MAX_CIPHERTEXT_BYTES,
        _ => ATTACHED_MAX_CIPHERTEXT_BYTES,
    };
    if ciphertext.len() > most || !crypto::well_formed(ciphertext) {
        return Err(params::invalid(&[
            "Ciphertext is not an encrypted value".into()
        ]));
    }
    Ok(())
}

/// One query over every source of `attached_sources`, or `None` when the
/// collection has none. `columns` are its columns, given the `updated_at` and
/// `data` of its table.
fn attached_union(
    extension_id: &str,
    collection: &str,
    columns: impl Fn(&str, &str) -> String,
) -> Option<String> {
    let sources = attached_sources(extension_id, collection);
    (!sources.is_empty()).then(|| {
        sources
            .iter()
            .map(|(t, scope)| {
                let (at, data) = attached_columns(t);
                let columns = columns(at, data);
                format!("SELECT {columns} FROM {t} WHERE account_id = $1{scope}")
            })
            .collect::<Vec<_>>()
            .join(" UNION ALL ")
    })
}

/// `GET /extensions/:extension_id/encryption/:collection/attached`: every
/// member's rows of `attached_sources`, as `core_records` answers pages,
/// for the device moving the collection to a new key to re-seal them too.
async fn attached(
    target: Target,
    ctx: Ctx<ExtensionEncryptionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    if ctx.session.runner() {
        return Err(ApiError::forbidden(RUNNER_REFUSED));
    }
    let columns = |at: &str, data: &str| {
        format!("id, {at}, {data}, ciphertext, key_version, tableoid::regclass::text AS source")
    };
    let Some(union) = attached_union(&target.extension_id, &target.collection, columns) else {
        return Ok(Json(json!([])));
    };
    let offset = params.get("offset").map_or(0, records::to_i).max(0);
    let rows = sqlx::query(&format!(
        "SELECT * FROM ({union}) a ORDER BY id LIMIT {PAGE} OFFSET $4"
    ))
    .bind(ctx.account.id)
    .bind(&target.extension_id)
    .bind(&target.collection)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let ciphertext: Option<String> = row.try_get("ciphertext")?;
        let mut item = json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "updated_at": millis(row.try_get("updated_at")?),
        });
        if ciphertext.as_deref().is_some_and(|c| !params::blank(c)) {
            item["ciphertext"] = json!(ciphertext);
            item["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
        } else {
            let data = row.try_get::<Option<Value>, _>("data")?;
            // What a device seals for these rows is `{"data": ...}`, and for a
            // deleted record its data.
            item["data"] = match row.try_get::<String, _>("source")?.as_str() {
                MERGES => to_seal(
                    &state.at_rest,
                    "merge",
                    data.as_ref().and_then(Value::as_str),
                )?,
                DELETED => {
                    let data = data.unwrap_or_default();
                    let kind = data[0].as_str().unwrap_or_default();
                    to_seal(&state.at_rest, kind, data[1].as_str())?
                }
                _ => json!({ "data": data }),
            };
        }
        out.push(item);
    }
    Ok(Json(Value::Array(out)))
}

/// The `attached` rows of a re-key, each sealed under the new key:
/// refused, like the records, unless they are exactly the rows stored now
/// with the `updated_at` the device read.
async fn rewrite_attached(
    tx: &mut PgConnection,
    at_rest: &at_rest::Key,
    account: Uuid,
    extension_id: &str,
    collection: &str,
    version: i32,
    params: &Params,
) -> Result<(), ApiError> {
    let sent = sent_by_id(params.get("attached"))?;
    let sources = attached_sources(extension_id, collection);
    for (table, scope) in sources {
        sqlx::query(&format!(
            "SELECT id FROM {table} WHERE account_id = $1{scope} ORDER BY id FOR UPDATE"
        ))
        .bind(account)
        .bind(extension_id)
        .bind(collection)
        .execute(&mut *tx)
        .await?;
    }
    let rows: Vec<(Uuid, NaiveDateTime, String)> =
        match attached_union(extension_id, collection, |at, _| {
            format!("id, {at}, tableoid::regclass::text AS source")
        }) {
            Some(union) => {
                sqlx::query_as(&format!("SELECT * FROM ({union}) a ORDER BY id"))
                    .bind(account)
                    .bind(extension_id)
                    .bind(collection)
                    .fetch_all(&mut *tx)
                    .await?
            }
            None => Vec::new(),
        };
    if rows.len() != sent.len() {
        return Err(conflict());
    }
    let now = time::now();
    for (id, at, source) in rows {
        let raw = sent.get(&id.to_string()).ok_or_else(conflict)?;
        read_at(raw, at)?;
        let ciphertext = text(raw, "ciphertext");
        let table = sources
            .iter()
            .map(|(t, _)| t)
            .find(|t| **t == source)
            .ok_or_else(conflict)?;
        attached_ciphertext(table, &ciphertext)?;
        if *table == DELETED {
            let sealed = sqlx::query(
                "UPDATE deleted_merges SET data = NULL, ciphertext = $2, key_version = $3 \
                 WHERE id = $1 AND kind <> 'merge'",
            )
            .bind(id)
            .bind(&ciphertext)
            .bind(version)
            .execute(&mut *tx)
            .await?;
            if sealed.rows_affected() > 0 {
                continue;
            }
        }
        if matches!(*table, MERGES | DELETED) {
            identity::seal_undo(tx, at_rest, table, id, &ciphertext, version).await?;
            continue;
        }
        sqlx::query(&format!(
            "UPDATE {table} SET data = NULL, ciphertext = $2, key_version = $3, updated_at = $4 \
             WHERE id = $1"
        ))
        .bind(id)
        .bind(&ciphertext)
        .bind(version)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// `GET /extensions/aquamarine/encryption/pages/named_versions`: the named
/// versions of every page, for the device moving the pages to a new key to
/// re-seal them too. The text is sealed for its page's id and the name for
/// the version's. With `counts`, only how many versions have a name, and what
/// the move deletes: how many do not, and the earlier versions of files.
async fn named_versions(
    ctx: Ctx<ExtensionEncryptionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    if ctx.session.runner() {
        return Err(ApiError::forbidden(RUNNER_REFUSED));
    }
    if params.present("counts") {
        let (named, unnamed, files): (i64, i64, i64) = sqlx::query_as(
            "SELECT count(named_at), count(*) - count(named_at), \
             (SELECT count(*) FROM attachment_versions WHERE account_id = $1) \
             FROM page_versions WHERE account_id = $1",
        )
        .bind(ctx.account.id)
        .fetch_one(&state.pool)
        .await?;
        return Ok(Json(
            json!({ "named": named, "unnamed": unnamed, "files": files }),
        ));
    }
    let offset = params.get("offset").map_or(0, records::to_i).max(0);
    let rows = sqlx::query(&format!(
        "SELECT id, page_id, named_at, title, body, ciphertext, key_version, name, name_ciphertext \
         FROM page_versions WHERE account_id = $1 AND named_at IS NOT NULL \
         ORDER BY id LIMIT {PAGE} OFFSET $2"
    ))
    .bind(ctx.account.id)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut item = json!({
            "id": row.try_get::<Uuid, _>("id")?.to_string(),
            "page_id": row.try_get::<Uuid, _>("page_id")?.to_string(),
            "updated_at": millis(row.try_get("named_at")?),
        });
        match row.try_get::<Option<String>, _>("ciphertext")? {
            Some(ciphertext) => {
                item["ciphertext"] = json!(ciphertext);
                item["name_ciphertext"] =
                    json!(row.try_get::<Option<String>, _>("name_ciphertext")?);
                item["key_version"] = json!(row.try_get::<Option<i32>, _>("key_version")?);
            }
            None => {
                item["data"] = json!({
                    "title": row.try_get::<String, _>("title")?,
                    "body": row.try_get::<String, _>("body")?,
                });
                item["name"] = json!(row.try_get::<Option<String>, _>("name")?);
            }
        }
        out.push(item);
    }
    Ok(Json(Value::Array(out)))
}

/// The named versions of a pages re-key, each text and name sealed under
/// the new key: refused, like the records, unless they are exactly the ones
/// stored now with the names the device read. `rewrite_records` locked
/// their pages, so none is named or renamed until the move commits.
async fn rewrite_named_versions(
    tx: &mut PgConnection,
    account: Uuid,
    version: i32,
    params: &Params,
) -> Result<(), ApiError> {
    let sent = sent_by_id(params.get("named_versions"))?;
    let rows: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, named_at FROM page_versions WHERE account_id = $1 AND named_at IS NOT NULL \
         ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .fetch_all(&mut *tx)
    .await?;
    if rows.len() != sent.len() {
        return Err(conflict());
    }
    for (id, named_at) in rows {
        let raw = sent.get(&id.to_string()).ok_or_else(conflict)?;
        read_at(raw, named_at)?;
        let ciphertext = text(raw, "ciphertext");
        let name = text(raw, "name_ciphertext");
        if ciphertext.len() > SEALED_MAX_CIPHERTEXT_BYTES
            || name.len() > NAME_MAX_CIPHERTEXT_BYTES
            || !crypto::well_formed(&ciphertext)
            || !crypto::well_formed(&name)
        {
            return Err(params::invalid(&[
                "Ciphertext is not an encrypted value".into()
            ]));
        }
        sqlx::query(
            "UPDATE page_versions SET title = '', body = '', name = NULL, ciphertext = $2, \
             name_ciphertext = $3, key_version = $4 WHERE id = $1",
        )
        .bind(id)
        .bind(&ciphertext)
        .bind(&name)
        .bind(version)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// The sealed attachments of a pages re-key, each name, type and file key
/// sealed under the new key; the bytes stay under their own file keys.
/// Attachments never change once made, so the device must send exactly
/// the sealed ones stored now.
async fn rewrite_attachments(
    tx: &mut PgConnection,
    account: Uuid,
    version: i32,
    params: &Params,
) -> Result<(), ApiError> {
    let sent = sent_by_id(params.get("attachments"))?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM attachments WHERE account_id = $1 AND sealed ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .fetch_all(&mut *tx)
    .await?;
    if ids.len() != sent.len() {
        return Err(conflict());
    }
    for id in ids {
        let ciphertext = text(
            sent.get(&id.to_string()).ok_or_else(conflict)?,
            "ciphertext",
        );
        attached_ciphertext("attachments", &ciphertext)?;
        sqlx::query("UPDATE attachments SET ciphertext = $2, key_version = $3 WHERE id = $1")
            .bind(id)
            .bind(&ciphertext)
            .bind(version)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

/// Sets the columns of a run whose answer read what is now sealed. `$2` is
/// [`removed`] and `$3` the time. A failed workflow's error starts with the
/// replies of its earlier steps, so only the reason stays, unless a model
/// wrote it (`ai::unable`).
pub(crate) const REMOVED: &str = "transcript = '[]'::jsonb, question = NULL, \
     blocks = '[]'::jsonb, \
     context = context - 'search_first' - 'held_reply' - 'quoted_conversations', \
     reply = $2, updated_at = $3, \
     error = CASE WHEN failure ->> 'cause' = 'unable' THEN 'What it asks for can’t be done.' ELSE \
     coalesce(substring(btrim(error) from '(?:^|\\n)(Step [0-9]+ stopped: [^\\n]*)$'), \
     split_part(btrim(error), E'\\n', 1)) END";

/// Sets the columns of a run that keeps its reply and the question it
/// shows, but not what it was told.
pub(crate) const UNTOLD: &str = "transcript = '[]'::jsonb, \
     question = CASE WHEN jsonb_typeof(question) = 'object' \
     THEN question - 'results' - 'call_id' ELSE question END";

/// How a reply that [`REMOVED`] replaced starts.
pub(crate) const REMOVED_REPLY: &str = "Removed: this answer read ";

pub(crate) fn removed(name: &str) -> String {
    format!("{REMOVED_REPLY}{name} records that are now end-to-end encrypted.")
}

/// `ExtensionInstall#redact_ai_history`: earlier AI changes to a collection
/// that is now end-to-end encrypted kept its data in their arguments,
/// summary, result and undo snapshot, and a run that called one of its
/// tools kept what they returned in its transcript. Any answer may show its
/// records.
async fn redact_ai_history(
    tx: &mut PgConnection,
    account: Uuid,
    install: &Install,
    collection: &str,
) -> Result<(), ApiError> {
    blocks::forget_collection(tx, account, &install.extension_id, collection).await?;
    ai::past_failures::forget_collection(tx, account, &install.extension_id, collection).await?;
    // A run still going clears its own when it ends (`agent::forget_sealed_text`);
    // clearing it here would take the prompt from a run not yet started, or
    // from the retry that a failed one waits for.
    if install.core() && collection == PAGES.table {
        sqlx::query(
            "UPDATE ai_runs SET prompt = CASE WHEN context ? 'retrying' THEN prompt ELSE '' END, \
             context = context - 'selection' WHERE account_id = $1 AND status <> 'running'",
        )
        .bind(account)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE ai_actions SET source_around = NULL \
             WHERE account_id = $1 AND source_around IS NOT NULL",
        )
        .bind(account)
        .execute(&mut *tx)
        .await?;
        agent_instructions::forget_account(tx, account).await?;
        sqlx::query(
            "UPDATE pages SET meeting_record = NULL \
             WHERE account_id = $1 AND meeting_record IS NOT NULL",
        )
        .bind(account)
        .execute(&mut *tx)
        .await?;
    }
    ai::first_names::forget_words(tx, account).await?;
    let names = tools_of(install, collection);
    // Without its folder, a waiting `notes_move` would move the note to the
    // top level, and without its consent a `notes_unpublish` would be refused.
    // In an extension's tool these can be fields with text.
    let kept: &[&str] = if install.core() {
        &["id", "page_id", "parent_id", "position", "confirm_takedown"]
    } else {
        &["id"]
    };
    let prefix = format!("{}_", install.extension_id.replace('-', "_"));
    for name in &names {
        let short = name.strip_prefix(&prefix).unwrap_or(name).replace('_', " ");
        sqlx::query(
            "UPDATE ai_actions SET arguments = CASE WHEN jsonb_typeof(arguments) = 'object' \
             THEN (SELECT COALESCE(jsonb_object_agg(key, value), '{}') FROM jsonb_each(arguments) \
               WHERE key = ANY($4)) ELSE '{}'::jsonb END, \
             result = NULL, error = NULL, undo = NULL, summary = $3 \
             WHERE account_id = $1 AND tool = $2",
        )
        .bind(account)
        .bind(name)
        .bind(format!(
            "{}: {short} (end-to-end encrypted record)",
            install.name
        ))
        .bind(kept)
        .execute(&mut *tx)
        .await?;
    }
    remove_answers(tx, ("account_id", account), install, collection).await?;
    if install.own() {
        // The fields that they made or change stay readable, as the
        // collection's declaration is.
        sqlx::query(&format!(
            "UPDATE ai_actions a SET arguments = a.arguments - 'records' - 'why' \
             WHERE a.account_id = $1 AND {}",
            ai::own_collections::of_collection("$2")
        ))
        .bind(account)
        .bind(&install.extension_id)
        .execute(&mut *tx)
        .await?;
    }
    // A collection that waits to be made is encrypted from the start now, and
    // takes no records from the server.
    if install.core() && collection == PAGES.table {
        sqlx::query(
            "UPDATE ai_actions SET arguments = arguments - 'records' - 'from' \
             WHERE account_id = $1 AND tool = $2",
        )
        .bind(account)
        .bind(ai::own_collections::CREATE)
        .execute(&mut *tx)
        .await?;
    }
    untell(tx, ("account_id", account), install, collection).await?;
    // A run still going then saves no further step either (`agent::save_steps`).
    // Changes are locked before such a run (`agent::hold_running`).
    sqlx::query(
        "UPDATE ai_runs SET steps_done = NULL WHERE account_id = $1 AND steps_done IS NOT NULL",
    )
    .bind(account)
    .execute(&mut *tx)
    .await?;
    ai::forget_quotes(tx, "account_id", account).await?;
    // The prompts and quotes cleared above are in the transcripts too. After
    // the statements above, so an answer that read notes still says so.
    if install.core() && collection == PAGES.table {
        sqlx::query(&format!(
            "UPDATE ai_runs SET {UNTOLD} WHERE account_id = $1 AND status <> 'running'"
        ))
        .bind(account)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// The names of the tools that read or write `collection`.
fn tools_of(install: &Install, collection: &str) -> Vec<String> {
    match core(collection).filter(|_| install.core()) {
        Some(core) => ai::SEALED_TEXT_TOOLS
            .iter()
            .filter(|(_, table)| *table == core.table)
            .map(|(name, _)| name)
            .chain(core.tools)
            .map(|name| (*name).to_string())
            .collect(),
        None if install.core() => Vec::new(),
        None => match install.declaration.get("tools") {
            Some(Value::Array(tools)) => tools
                .iter()
                .filter(|t| t.get("collection").and_then(Value::as_str) == Some(collection))
                .map(|t| extensions::tool_name(&install.extension_id, t))
                .collect(),
            _ => Vec::new(),
        },
    }
}

/// Removes the answers of the runs whose `column` is `id` and that read or
/// changed `collection` with a tool.
async fn remove_answers(
    conn: &mut PgConnection,
    (column, id): (&'static str, Uuid),
    install: &Install,
    collection: &str,
) -> Result<(), sqlx::Error> {
    // Every provider's transcript names a tool as a JSON string. A removed
    // answer without `search_first` isn't labelled "Not from your notes".
    let named = |name: &str| format!("%{}%", like_escape(&Value::from(name).to_string()));
    let patterns: Vec<String> = tools_of(install, collection)
        .iter()
        .map(|name| named(name))
        .collect();
    // These read every collection, so they count only with a record of this
    // one. Beside an `ask_user` their answer is in the question.
    let mut shared: Vec<(&str, String)> = Vec::new();
    if let Some(told) = about::kept_in_transcripts(&install.extension_id, collection) {
        shared.push((about::TOOL, told));
    }
    match collection {
        "pages" if install.core() => {
            shared.push((ai::RECORDS_HISTORY, r#"%"kind_":_"page_"%"#.into()));
        }
        "calendar_events" if install.core() => {
            shared.push((ai::RECORDS_HISTORY, r#"%"kind_":_"event_"%"#.into()));
            shared.push(("search", r#"%"events_":[{%"#.into()));
        }
        _ => {}
    }
    let (tools, records): (Vec<String>, Vec<String>) = shared
        .into_iter()
        .map(|(tool, record)| (named(tool), record))
        .unzip();
    sqlx::query(&format!(
        "UPDATE ai_runs SET {REMOVED} WHERE {column} = $1 AND (transcript::text LIKE ANY($4) \
         OR EXISTS (SELECT 1 FROM unnest($5::text[], $6::text[]) AS s (tool, record) \
         WHERE transcript::text LIKE s.tool \
         AND (transcript::text LIKE s.record OR question::text LIKE s.record)))"
    ))
    .bind(id)
    .bind(removed(&install.name))
    .bind(time::now())
    .bind(&patterns)
    .bind(&tools)
    .bind(&records)
    .execute(&mut *conn)
    .await?;
    if install.own() {
        sqlx::query(&format!(
            "UPDATE ai_runs r SET {REMOVED} WHERE r.{column} = $1 AND (EXISTS (SELECT 1 \
             FROM ai_actions a WHERE a.ai_run_id = r.id AND a.account_id = r.account_id AND {}) \
             OR transcript::text LIKE $5 AND transcript::text LIKE '%collections\\_c%')",
            ai::own_collections::of_collection("$4")
        ))
        .bind(id)
        .bind(removed(&install.name))
        .bind(time::now())
        .bind(&install.extension_id)
        // A call that was refused, or changed nothing, is in no change.
        .bind(format!("%{}%", install.extension_id.replace('-', "_")))
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Clears what the runs whose `column` is `id` were told of `collection` at
/// the start. They may not have used it, so the reply stays.
async fn untell(
    conn: &mut PgConnection,
    (column, id): (&'static str, Uuid),
    install: &Install,
    collection: &str,
) -> Result<(), sqlx::Error> {
    let Some(told) = about::kept_in_transcripts(&install.extension_id, collection) else {
        return Ok(());
    };
    sqlx::query(&format!(
        "UPDATE ai_runs SET {UNTOLD} WHERE {column} = $1 \
         AND (transcript::text LIKE $2 OR question::text LIKE $2)"
    ))
    .bind(id)
    .bind(told)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Does to `run`, which has ended, what [`redact_ai_history`] does to the
/// others, for each collection that was encrypted while it went on. It wrote
/// its transcript and reply after that.
pub(crate) async fn forget_run(conn: &mut PgConnection, run: Uuid) -> Result<(), sqlx::Error> {
    let found: Option<(Uuid, Value, bool)> = sqlx::query_as(
        "SELECT account_id, context -> $2, transcript = '[]'::jsonb \
         AND COALESCE(reply, '') NOT LIKE $3 \
         AND (COALESCE(reply, context ->> 'held_reply', '') <> '' \
           OR failure ->> 'cause' = 'unable') \
         FROM ai_runs WHERE id = $1 AND status <> 'running' AND context ? $2",
    )
    .bind(run)
    .bind(blocks::SEALED_MEANWHILE)
    .bind(format!("{REMOVED_REPLY}%"))
    .fetch_optional(&mut *conn)
    .await?;
    let Some((account, sealed, unknown)) = found else {
        return Ok(());
    };
    let sealed: Vec<(String, String)> = serde_json::from_value(sealed).unwrap_or_default();
    let mut installs = Vec::new();
    for (extension, collection) in sealed {
        if let Some(install) = extensions::stored(conn, account, &extension).await? {
            installs.push((install, collection));
        }
    }
    for (install, collection) in &installs {
        remove_answers(conn, ("id", run), install, collection).await?;
    }
    // Without a transcript nothing says what the reply was written from.
    if unknown && let Some((install, _)) = installs.first() {
        sqlx::query(&format!("UPDATE ai_runs SET {REMOVED} WHERE id = $1"))
            .bind(run)
            .bind(removed(&install.name))
            .bind(time::now())
            .execute(&mut *conn)
            .await?;
    }
    for (install, collection) in &installs {
        untell(conn, ("id", run), install, collection).await?;
        if install.core() && collection == PAGES.table {
            // An unattended run's prompt is its workflow's instructions, which
            // its retry starts from.
            sqlx::query(&format!(
                "UPDATE ai_runs SET {UNTOLD}, context = context - 'selection', \
                 prompt = CASE WHEN context -> 'unattended' = 'true' THEN prompt ELSE '' END \
                 WHERE id = $1"
            ))
            .bind(run)
            .execute(&mut *conn)
            .await?;
        }
    }
    // A retry starts from this context.
    sqlx::query("UPDATE ai_runs SET context = context - $2::text WHERE id = $1")
        .bind(run)
        .bind(blocks::SEALED_MEANWHILE)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn times_compare_to_the_millisecond_as_ruby_prints_them() {
        let at = parse_millis("2026-11-12T09:11:57.252Z");
        assert_eq!(at, parse_millis("2026-11-12T09:11:57.252999Z"));
        assert_eq!(at, parse_millis("2026-11-12T10:11:57.252+01:00"));
        assert_ne!(at, parse_millis("2026-11-12T09:11:57.253Z"));
        assert_eq!(parse_millis("yesterday"), None);
        assert_eq!(parse_millis(""), None);
    }
}
