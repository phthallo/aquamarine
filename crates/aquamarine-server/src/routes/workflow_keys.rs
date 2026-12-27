//! Workflow keys: a copy of a collection key that a workflow's owner gives
//! the server from a desktop, so that the workflow's runs can read that
//! end-to-end encrypted collection while no device is on. The desktop wraps
//! each key to the server's holder key (`key_ring`) with an AAD that binds
//! the workspace, workflow, collection, key version, expiry, the provider's
//! host, web search and what a run may still do after reading encrypted
//! data; the server stores the wrapped copy and nothing that
//! signs in anywhere. A keyed run opens it for reads only
//! (`Keys::for_workflow`), and only while the workflow, its owner, the
//! provider and the run's own row are what the copy was given for
//! ([`for_run`]).
use std::collections::HashMap;

use aquamarine_core::crypto;
use aquamarine_core::messages::AfterRead;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, put};
use axum::{Json, Router};
use chrono::{NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::ai::{providers, web_search};
use super::keys;
use super::notifications::{self, ForMember};
use super::workflows::WorkflowsController;
use super::{ADMIN, OWNER};
use crate::auth::Ctx;
use crate::key_ring;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/workflows/key_holder", get(key_holder))
        .route("/workflows/keys", get(index))
        .route("/workflows/{id}/key", put(update).delete(destroy))
}

/// The longest a copy may be kept: 90 days, with an hour for the device's
/// clock.
const MAX_AHEAD: TimeDelta = TimeDelta::hours(90 * 24 + 1);
/// How long before a copy expires its workflow's owner is told.
const ENDING_NOTICE: TimeDelta = TimeDelta::days(3);

pub(crate) const NO_OUTBOUND: &str =
    "A workflow that reads encrypted data can't fetch web pages or use remote servers.";
const NO_TOOL: &str =
    "A workflow that runs a tool or has more than one step can't read encrypted data.";
const NOT_A_DESKTOP: &str = "Only the app on a desktop that holds the whole account key can give \
    the server a key.";
const SHARED: &str = "Ask an owner or admin: this gives the server a key to everyone's notes.";
const PROPOSED: &str = "A proposed workflow can't hold a key copy. Review and save it first.";
const NO_HOLDER: &str = "This server has no encryption key of its own \
    (AQUAMARINE_ENCRYPTION_PRIMARY_KEY), so it can't hold a key for a workflow.";
const CHANGED: &str = "This workflow's Changes setting changed since you confirmed. Confirm again.";
/// A running run's error when its copies are deleted.
pub(crate) const REMOVED: &str = "Access to encrypted data was removed during the run.";
/// A run's error when the workflow changed after the copy was given.
pub(crate) const REDEFINED: &str = "This workflow changed after it was given access to encrypted \
    data. Confirm it again in Workflows.";

/// A run's error when its provider is reached over plain http.
pub(crate) const PLAIN_HTTP: &str = "This workflow reads encrypted data, so its AI model must be \
    reached over https. Change the model's address in Settings > Models and tools.";
const NOT_OPENED: &str =
    "Wrapped key does not open for this workflow, collection, key version, expiry and hosts";

/// What a run's error says when the server can no longer open the copies,
/// because its encryption key changed.
fn key_changed_message(labels: &str) -> String {
    format!(
        "This server's encryption key changed, so this workflow's access to {labels} no longer \
         works. Confirm it again in Workflows."
    )
}

/// Whether a provider reached over plain http may receive what a keyed run
/// reads: only in tests, or where private hosts are allowed.
fn plain_http_allowed() -> bool {
    crate::site::test() || crate::outbound::private_hosts_allowed()
}

/// What a run's error says when its workflow's copies expired.
pub(crate) fn expired_message(labels: &str, expires_at: NaiveDateTime, zone: Tz) -> String {
    format!(
        "This workflow's access to {labels} ended on {}. Renew it in Workflows.",
        day(expires_at, zone)
    )
}

/// What a run's error says when its provider is not the one the copy was
/// given for.
pub(crate) fn other_host_message(host: &str) -> String {
    format!("This workflow's access was given for {host}. Confirm it again in Workflows.")
}

fn day(at: NaiveDateTime, zone: Tz) -> String {
    use chrono::TimeZone;
    zone.from_utc_datetime(&at).format("%-d %b %Y").to_string()
}

/// What the workflow is, as far as a copy depends on it.
pub(crate) struct Definition<'a> {
    pub(crate) instructions: Option<&'a str>,
    pub(crate) saves: bool,
    pub(crate) tool: bool,
    pub(crate) fetches: bool,
    pub(crate) remote_servers: bool,
}

/// Where what a keyed run reads may go besides the workflow's owner.
#[derive(Clone, Copy)]
struct Hosts<'a> {
    provider_host: &'a str,
    search_host: &'a str,
    web_search: bool,
    after_read: AfterRead,
}

/// What `definition_digest` seals: the workflow, its owner, its
/// instructions, the "Changes" mode, web search, what a run may still do
/// after reading, and the hosts. A run whose workflow or copy no longer
/// matches does not read.
fn definition_parts(
    workflow: Uuid,
    owner: Uuid,
    instructions: Option<&str>,
    saves: bool,
    hosts: &Hosts<'_>,
) -> Vec<String> {
    vec![
        "workflow-definition".into(),
        workflow.to_string(),
        owner.to_string(),
        saves.to_string(),
        hosts.web_search.to_string(),
        hosts.after_read.search.to_string(),
        hosts.after_read.save.to_string(),
        hosts.provider_host.into(),
        hosts.search_host.into(),
        instructions.unwrap_or_default().into(),
    ]
}

/// A copy's permissions as its row stores them.
fn after_read_of(row: &sqlx::postgres::PgRow) -> Result<AfterRead, sqlx::Error> {
    Ok(AfterRead {
        search: row.try_get("search_after_read")?,
        save: row.try_get("save_after_read")?,
    })
}

fn as_strs(parts: &[String]) -> Vec<&str> {
    parts.iter().map(String::as_str).collect()
}

/// The name a member sees for a collection.
fn label(extension_id: &str, collection: &str, install: Option<&str>) -> String {
    match (extension_id, collection) {
        ("aquamarine", "pages") => "Notes".into(),
        ("aquamarine", "calendar_events") => "Calendar".into(),
        _ => format!(
            "{} {}",
            install.unwrap_or(extension_id),
            collection.replace('_', " ")
        ),
    }
}

/// Labels joined as a sentence: "Notes and Calendar".
fn labels(names: &[String]) -> String {
    params::sentence(names)
}

/// The collections a workflow's copies are for, as `(extension, collection,
/// label, version)`, with the earliest expiry, whether every copy is
/// unexpired, whether the holder key opens every one, web search and the
/// hosts.
struct Copies {
    collections: Vec<(String, String, String, i32)>,
    expires_at: NaiveDateTime,
    unexpired: bool,
    opens: bool,
    /// Whether some copy still holds a wrapped key, and whether the holder
    /// key opens at least one of those.
    wrapped: bool,
    any_opens: bool,
    web_search: bool,
    after_read: AfterRead,
    provider_host: String,
    search_host: String,
}

impl Copies {
    /// The server's primary key changed: no wrapped copy opens. Every seal
    /// is keyed from the same key, so none of them matches either.
    fn rotated(&self) -> bool {
        self.wrapped && !self.any_opens
    }

    fn labels(&self) -> String {
        labels(
            &self
                .collections
                .iter()
                .map(|(_, _, label, _)| label.clone())
                .collect::<Vec<_>>(),
        )
    }
}

/// The copies of each workflow in `workflows`.
async fn copies(
    conn: &mut PgConnection,
    workflows: &[Uuid],
) -> Result<HashMap<Uuid, Copies>, ApiError> {
    if workflows.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query(
        "SELECT k.workflow_id, k.account_id, k.extension_id, k.collection, k.key_version, \
         k.expires_at, k.ephemeral_public_key, k.wrapped_key, \
         k.wrapped_key IS NOT NULL AND k.expires_at > $2 AS unexpired, k.web_search, \
         k.search_after_read, k.save_after_read, k.provider_host, k.search_host, i.name AS install FROM workflow_keys k \
         LEFT JOIN extension_installs i \
         ON i.account_id = k.account_id AND i.extension_id = k.extension_id \
         WHERE k.workflow_id = ANY($1) ORDER BY k.extension_id = 'aquamarine' DESC, \
         k.extension_id, k.collection",
    )
    .bind(workflows)
    .bind(time::now())
    .fetch_all(&mut *conn)
    .await?;
    let mut out: HashMap<Uuid, Copies> = HashMap::new();
    for row in rows {
        let workflow: Uuid = row.try_get("workflow_id")?;
        let extension_id: String = row.try_get("extension_id")?;
        let collection: String = row.try_get("collection")?;
        let install: Option<String> = row.try_get("install")?;
        let named = label(&extension_id, &collection, install.as_deref());
        let version: i32 = row.try_get("key_version")?;
        let expires_at: NaiveDateTime = row.try_get("expires_at")?;
        let unexpired: bool = row.try_get("unexpired")?;
        let web_search: bool = row.try_get("web_search")?;
        let after_read = after_read_of(&row)?;
        let provider_host: String = row.try_get("provider_host")?;
        let search_host: String = row.try_get("search_host")?;
        let ephemeral: Option<String> = row.try_get("ephemeral_public_key")?;
        let wrapped: Option<String> = row.try_get("wrapped_key")?;
        let held = wrapped.is_some();
        // An expired copy has nothing left to open.
        let opens = match (ephemeral, wrapped) {
            (Some(ephemeral), Some(wrapped)) => key_ring::opens(&key_ring::StoredCopy {
                account: row.try_get("account_id")?,
                workflow,
                extension_id: &extension_id,
                collection: &collection,
                version,
                expires_at,
                provider_host: &provider_host,
                search_host: &search_host,
                web_search,
                after_read,
                ephemeral: &ephemeral,
                wrapped: &wrapped,
            })?,
            _ => true,
        };
        let copies = out.entry(workflow).or_insert(Copies {
            collections: Vec::new(),
            expires_at,
            unexpired,
            opens,
            wrapped: false,
            any_opens: false,
            web_search,
            after_read,
            provider_host,
            search_host,
        });
        copies.expires_at = copies.expires_at.min(expires_at);
        copies.unexpired &= unexpired;
        copies.opens &= opens;
        copies.wrapped |= held;
        copies.any_opens |= held && opens;
        copies
            .collections
            .push((extension_id, collection, named, version));
    }
    Ok(out)
}

/// `key` in a workflow's JSON for each of `workflows` that has copies.
pub(crate) async fn json_of(
    conn: &mut PgConnection,
    workflows: &[Uuid],
    zone: Tz,
) -> Result<HashMap<Uuid, Value>, ApiError> {
    Ok(copies(conn, workflows)
        .await?
        .into_iter()
        .map(|(id, copies)| {
            let collections: Vec<Value> = copies
                .collections
                .iter()
                .map(|(extension_id, collection, label, version)| {
                    json!({
                        "extension_id": extension_id,
                        "collection": collection,
                        "key_version": version,
                        "label": label,
                    })
                })
                .collect();
            let key = json!({
                "collections": collections,
                "expires_at": time::json(copies.expires_at, zone),
                "expired": !(copies.unexpired && copies.opens),
                "web_search": copies.web_search,
                "search_after_read": copies.after_read.search,
                "save_after_read": copies.after_read.save,
                "provider_host": copies.provider_host,
                "search_host": copies.web_search.then_some(copies.search_host),
            });
            (id, key)
        })
        .collect())
}

/// What a keyed run may read with: the collections of the copies, and
/// whether web search is allowed, to which host, and the seal of the search
/// provider the copies were given with.
pub(crate) struct Held {
    pub(crate) collections: Vec<(String, String)>,
    pub(crate) web_search: bool,
    /// What the run may still do once it has read with a copy.
    pub(crate) after_read: AfterRead,
    pub(crate) search_host: String,
    pub(crate) search_seal: String,
}

/// How a run stands with its workflow's copies.
pub(crate) enum Start {
    /// No copies: the run is not keyed.
    None,
    /// The run reads with the copies.
    Keyed(Held),
    /// The copies were given for another workflow, owner, definition or
    /// hosts.
    Redefined,
    /// The run fails with this error.
    Refused(String),
}

/// Whether a run of `workflow` (owned by `owner` in `account`, defined as
/// `definition`) with `provider` may read with its copies now. The holder
/// key must open the copies and they must be unexpired; each copy's seal
/// must match the live workflow and its hosts; the provider must be the one
/// they were given for, unchanged and reached over https. A changed primary
/// key is told apart first: it also breaks every seal, and the copies must
/// not then be deleted as if the workflow had changed.
pub(crate) async fn verdict(
    conn: &mut PgConnection,
    (workflow, owner, account): (Uuid, Uuid, Uuid),
    definition: &Definition<'_>,
    provider: Option<&providers::Stored>,
    zone: Tz,
) -> Result<Start, ApiError> {
    let rows = sqlx::query(
        "SELECT account_id, user_id, web_search, search_after_read, save_after_read, \
         provider_host, search_host, provider_id, provider_seal, search_seal, definition_digest \
         FROM workflow_keys WHERE workflow_id = $1",
    )
    .bind(workflow)
    .fetch_all(&mut *conn)
    .await?;
    if rows.is_empty() || definition.tool {
        return Ok(Start::None);
    }
    let Some(copies) = copies(conn, &[workflow]).await?.remove(&workflow) else {
        return Ok(Start::None);
    };
    // The provider's seal is keyed from the same primary key: while it still
    // matches, copies that do not open were changed in the database, not
    // left behind by a new primary key.
    let primary_kept = match provider {
        Some(provider) => {
            let given: Uuid = rows[0].try_get("provider_id")?;
            let seal: String = rows[0].try_get("provider_seal")?;
            provider.id == given && provider.sealed_as(&seal)?
        }
        None => false,
    };
    if copies.rotated() && !primary_kept {
        return Ok(Start::Refused(key_changed_message(&copies.labels())));
    }
    if !copies.unexpired {
        return Ok(Start::Refused(expired_message(
            &copies.labels(),
            copies.expires_at,
            zone,
        )));
    }
    for row in &rows {
        let provider_host: String = row.try_get("provider_host")?;
        let search_host: String = row.try_get("search_host")?;
        let hosts = Hosts {
            provider_host: &provider_host,
            search_host: &search_host,
            web_search: row.try_get("web_search")?,
            after_read: after_read_of(row)?,
        };
        let parts = definition_parts(
            workflow,
            owner,
            definition.instructions,
            definition.saves,
            &hosts,
        );
        let digest: String = row.try_get("definition_digest")?;
        if row.try_get::<Uuid, _>("account_id")? != account
            || row.try_get::<Uuid, _>("user_id")? != owner
            || !key_ring::sealed(&digest, &as_strs(&parts))?
        {
            return Ok(Start::Redefined);
        }
    }
    if let Some(provider) = provider {
        for row in &rows {
            let given: Uuid = row.try_get("provider_id")?;
            let seal: String = row.try_get("provider_seal")?;
            if provider.id != given || !provider.sealed_as(&seal)? {
                return Ok(Start::Refused(other_host_message(&copies.provider_host)));
            }
        }
        if !provider.https() && !plain_http_allowed() {
            return Ok(Start::Refused(PLAIN_HTTP.into()));
        }
    }
    if !copies.opens {
        return Ok(Start::Refused(key_changed_message(&copies.labels())));
    }
    let search_seal: String = rows[0].try_get("search_seal")?;
    Ok(Start::Keyed(Held {
        collections: copies
            .collections
            .into_iter()
            .map(|(extension_id, collection, _, _)| (extension_id, collection))
            .collect(),
        web_search: copies.web_search,
        after_read: copies.after_read,
        search_host: copies.search_host,
        search_seal,
    }))
}

/// The keys of a keyed run's context: exactly those `begin` writes, and
/// `read_encrypted`, which `agent` adds once a keyed read opened a copy.
const RUN_CONTEXT: &[&str] = &[
    "unattended",
    "saves",
    "remote_servers",
    "fetches",
    "keyed",
    "ran_on",
    "started_by_client",
    "budget",
    "read_encrypted",
    "notes_through",
    "presence",
    "reached",
    "asked",
    super::workflows::HELD_SCOPES,
    "wait_reason",
];

/// The row of a keyed run, as `drive` read it.
pub(crate) struct KeyedRun<'a> {
    pub(crate) id: Uuid,
    pub(crate) user: Uuid,
    pub(crate) account: Uuid,
    pub(crate) conversation: Uuid,
    pub(crate) prompt: &'a str,
    pub(crate) context: &'a Map<String, Value>,
}

/// For `drive`, before the run reads and before each turn: what the run may
/// read with, or its error. The run's row is not trusted alone: it must be
/// one that `begin` would have made from the workflow as it is now, and the
/// copies must pass [`verdict`] with the run's provider.
pub(crate) async fn for_run(
    conn: &mut PgConnection,
    workflow: Uuid,
    run: &KeyedRun<'_>,
    provider: &providers::Stored,
    zone: Tz,
) -> Result<Result<Held, String>, ApiError> {
    let row = sqlx::query(
        "SELECT account_id, user_id, instructions, saves, \
         (tool IS NOT NULL OR steps IS NOT NULL) AS tool, fetches, \
         cardinality(remote_server_ids) > 0 AS remote FROM workflows WHERE id = $1",
    )
    .bind(workflow)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else {
        return Ok(Err(REMOVED.into()));
    };
    let owner: Uuid = row.try_get("user_id")?;
    let account: Uuid = row.try_get("account_id")?;
    let instructions: Option<String> = row.try_get("instructions")?;
    let saves: bool = row.try_get("saves")?;
    let made_by_begin = run.user == owner
        && run.account == account
        && run.conversation == run.id
        && super::workflows::begun_with(instructions.as_deref().unwrap_or_default(), run.prompt)
        && run
            .context
            .keys()
            .all(|key| RUN_CONTEXT.contains(&key.as_str()))
        // A tag's start may hold a run to less than its workflow.
        && (saves || run.context.get("saves") == Some(&Value::Bool(false)));
    if !made_by_begin {
        return Ok(Err(REDEFINED.into()));
    }
    let definition = Definition {
        instructions: instructions.as_deref(),
        saves,
        tool: row.try_get("tool")?,
        fetches: row.try_get("fetches")?,
        remote_servers: row.try_get("remote")?,
    };
    let by = (workflow, owner, account);
    Ok(
        match verdict(conn, by, &definition, Some(provider), zone).await? {
            Start::Keyed(held) => Ok(held),
            Start::None => Err(REMOVED.into()),
            Start::Redefined => Err(REDEFINED.into()),
            Start::Refused(message) => Err(message),
        },
    )
}

/// Deletes the copies `rows` (ids of `workflow_keys`), fails the keyed runs
/// of their workflows that are running, and answers the workflows that lost
/// copies with their account, owner and name.
async fn delete(
    conn: &mut PgConnection,
    rows: &[Uuid],
) -> Result<Vec<(Uuid, Uuid, Uuid, String)>, ApiError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let workflows: Vec<Uuid> = sqlx::query_scalar(
        "WITH gone AS (DELETE FROM workflow_keys WHERE id = ANY($1) RETURNING workflow_id) \
         SELECT DISTINCT workflow_id FROM gone",
    )
    .bind(rows)
    .fetch_all(&mut *conn)
    .await?;
    if workflows.is_empty() {
        return Ok(Vec::new());
    }
    let now = time::now();
    let stopped: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE ai_runs SET status = 'failed', error = $2, updated_at = $3, failure = $4 \
         WHERE workflow_id = ANY($1) AND status = 'running' \
         AND context @> '{\"keyed\": true}'::jsonb RETURNING id",
    )
    .bind(&workflows)
    .bind(REMOVED)
    .bind(now)
    .bind(super::workflows::said_failure(REMOVED, now))
    .fetch_all(&mut *conn)
    .await?;
    for run in stopped {
        super::ai::agent::forget_sealed_text(conn, run).await?;
        super::workflows::ended(conn, run).await?;
    }
    let rows = sqlx::query(
        "SELECT id, account_id, user_id, name FROM workflows WHERE id = ANY($1) ORDER BY id",
    )
    .bind(&workflows)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows
        .iter()
        .map(|row| {
            Ok((
                row.try_get("id")?,
                row.try_get("account_id")?,
                row.try_get("user_id")?,
                row.try_get("name")?,
            ))
        })
        .collect::<Result<_, sqlx::Error>>()?)
}

/// The ids of the copies of one workflow.
async fn rows_of_workflow(conn: &mut PgConnection, workflow: Uuid) -> Result<Vec<Uuid>, ApiError> {
    Ok(
        sqlx::query_scalar("SELECT id FROM workflow_keys WHERE workflow_id = $1")
            .bind(workflow)
            .fetch_all(&mut *conn)
            .await?,
    )
}

/// A workflow's copies, when it is edited so that they no longer apply or
/// someone removes them.
pub(crate) async fn delete_of_workflow(
    conn: &mut PgConnection,
    workflow: Uuid,
) -> Result<(), ApiError> {
    let rows = rows_of_workflow(conn, workflow).await?;
    delete(conn, &rows).await?;
    Ok(())
}

/// The copies a member gave in a workspace, when they stop being an admin.
pub(crate) async fn delete_of_member(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<(), ApiError> {
    let rows: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM workflow_keys WHERE account_id = $1 AND user_id = $2")
            .bind(account)
            .bind(user)
            .fetch_all(&mut *conn)
            .await?;
    delete(conn, &rows).await?;
    Ok(())
}

/// Every copy a user gave, in any workspace, when they turn AI off.
pub(crate) async fn delete_of_user(conn: &mut PgConnection, user: Uuid) -> Result<(), ApiError> {
    let rows: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM workflow_keys WHERE user_id = $1")
        .bind(user)
        .fetch_all(&mut *conn)
        .await?;
    delete(conn, &rows).await?;
    Ok(())
}

/// Every copy the users of an identity gave, when its account key is reset.
pub(crate) async fn delete_of_identity(
    conn: &mut PgConnection,
    identity: Uuid,
) -> Result<(), ApiError> {
    let rows: Vec<Uuid> = sqlx::query_scalar(
        "SELECT k.id FROM workflow_keys k JOIN users u ON u.id = k.user_id \
         WHERE u.identity_id = $1",
    )
    .bind(identity)
    .fetch_all(&mut *conn)
    .await?;
    delete(conn, &rows).await?;
    Ok(())
}

/// Every copy of a collection's key, whatever its version, in the
/// transaction that moves the collection to a new key. Each workflow's
/// owner is told.
pub(crate) async fn delete_of_collection(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    collection: &str,
    install: &str,
) -> Result<(), ApiError> {
    let rows: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM workflow_keys WHERE account_id = $1 AND extension_id = $2 \
         AND collection = $3",
    )
    .bind(account)
    .bind(extension_id)
    .bind(collection)
    .fetch_all(&mut *conn)
    .await?;
    let named = label(extension_id, collection, Some(install));
    for (id, account, user, name) in delete(conn, &rows).await? {
        notifications::notify_member(
            conn,
            ForMember {
                account,
                user,
                kind: "workflow_key_removed",
                title: &format!("{name} can no longer read {named}: they moved to a new key."),
                body: None,
                path: &super::workflows::path(account, id),
            },
        )
        .await?;
    }
    Ok(())
}

/// For the one-minute job: clears the wrapped copies that expired, keeping
/// their rows so that the owner can renew them, and tells each owner once
/// when their workflow's copies end within three days.
pub(crate) async fn expire(conn: &mut PgConnection) -> Result<(), ApiError> {
    let now = time::now();
    sqlx::query(
        "UPDATE workflow_keys SET wrapped_key = NULL, ephemeral_public_key = NULL \
         WHERE wrapped_key IS NOT NULL AND expires_at <= $1",
    )
    .bind(now)
    .execute(&mut *conn)
    .await?;
    let ending: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE workflow_keys SET expiry_notified_at = $1 WHERE expiry_notified_at IS NULL \
         AND wrapped_key IS NOT NULL AND expires_at <= $2 RETURNING workflow_id",
    )
    .bind(now)
    .bind(now + ENDING_NOTICE)
    .fetch_all(&mut *conn)
    .await?;
    let mut ending = ending;
    ending.sort();
    ending.dedup();
    let mut found = copies(conn, &ending).await?;
    for workflow in ending {
        let Some(copies) = found.remove(&workflow) else {
            continue;
        };
        let row = sqlx::query(
            "SELECT w.account_id, w.user_id, w.name, a.preferences FROM workflows w \
             JOIN accounts a ON a.id = w.account_id WHERE w.id = $1",
        )
        .bind(workflow)
        .fetch_one(&mut *conn)
        .await?;
        let account: Uuid = row.try_get("account_id")?;
        let name: String = row.try_get("name")?;
        let zone = time::zone_of(&row.try_get("preferences")?);
        notifications::notify_member(
            conn,
            ForMember {
                account,
                user: row.try_get("user_id")?,
                kind: "workflow_key_ending",
                title: &format!(
                    "{name} can read {} until {}",
                    copies.labels(),
                    day(copies.expires_at, zone)
                ),
                body: Some("Renew it in Workflows to keep it running."),
                path: &super::workflows::path(account, workflow),
            },
        )
        .await?;
    }
    Ok(())
}

/// The workspace, owner and name of the workflow of the keyed run `run`.
async fn run_workflow(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<Option<(Uuid, Uuid, Uuid, String)>, sqlx::Error> {
    let row = sqlx::query(
        "SELECT w.id, w.account_id, w.user_id, w.name FROM ai_runs r \
         JOIN workflows w ON w.id = r.workflow_id WHERE r.id = $1",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    row.map(|row| {
        Ok((
            row.try_get("id")?,
            row.try_get("account_id")?,
            row.try_get("user_id")?,
            row.try_get("name")?,
        ))
    })
    .transpose()
}

/// The body of a notice that a run used a permission to act after reading
/// encrypted data.
const AFTER_READ_BODY: &str = "Its runs are listed in Workflows, where editing \
    the workflow can turn this permission off.";

/// The title of the notice that a keyed or device run saved `count` changes
/// outside encrypted collections after it read encrypted data.
pub(crate) fn saved_after_read_title(name: &str, count: usize) -> String {
    let changes = if count == 1 {
        "1 change".to_string()
    } else {
        format!("{count} changes")
    };
    format!("{name} saved {changes} outside encrypted data after reading it")
}

/// Tells the owner of the keyed run `run`'s workflow, once per run, that it
/// searched the web after reading encrypted data. Neither the query nor
/// anything it read is in the notice.
pub(crate) async fn searched_after_read(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<(), sqlx::Error> {
    let Some((workflow, account, user, name)) = run_workflow(conn, run).await? else {
        return Ok(());
    };
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    notifications::notify_member(
        &mut tx,
        ForMember {
            account,
            user,
            kind: "workflow_key_search",
            title: &format!("{name} searched the web after reading encrypted data"),
            body: Some(AFTER_READ_BODY),
            path: &super::workflows::path(account, workflow),
        },
    )
    .await?;
    tx.commit().await
}

/// Tells the owner of the keyed or device run `run`'s workflow that it saved
/// `count` changes outside encrypted collections after reading encrypted
/// data: a new notice for the run's first, `notice` retitled for each one
/// after.
/// Answers the notice.
pub(crate) async fn saved_after_read(
    conn: &mut PgConnection,
    run: Uuid,
    count: usize,
    notice: Option<Uuid>,
) -> Result<Option<Uuid>, sqlx::Error> {
    let Some((workflow, account, user, name)) = run_workflow(conn, run).await? else {
        return Ok(notice);
    };
    let title = saved_after_read_title(&name, count);
    let mut tx = sqlx::Connection::begin(&mut *conn).await?;
    let id = match notice {
        Some(id) => {
            notifications::reword(&mut tx, account, id, &title, None, None).await?;
            id
        }
        None => {
            notifications::notify_member(
                &mut tx,
                ForMember {
                    account,
                    user,
                    kind: "workflow_key_saved",
                    title: &title,
                    body: Some(AFTER_READ_BODY),
                    path: &super::workflows::path(account, workflow),
                },
            )
            .await?
        }
    };
    tx.commit().await?;
    Ok(Some(id))
}

/// `GET /workflows/key_holder`: the public key a desktop wraps copies to,
/// with the hosts the confirmation names: the member's AI model and web
/// search.
async fn key_holder(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    refuse_fallback()?;
    let mut conn = state.pool.acquire().await?;
    Ok(Json(json!({
        "public_key": key_ring::holder_public_key()?,
        "provider_host": providers::chosen_host(&mut conn, ctx.user.id).await?,
        "search_host": web_search::host(&mut conn, ctx.user.id).await?,
    })))
}

/// The fixed key outside production is one anyone can compute.
fn refuse_fallback() -> Result<(), ApiError> {
    if key_ring::holder_from_fallback() && !crate::site::test() {
        return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, NO_HOLDER));
    }
    Ok(())
}

/// `GET /workflows/keys`: every workflow in the workspace whose runs can
/// read encrypted data, for each member's Settings > Encryption. It names
/// the workflow and its owner, never its instructions.
async fn index(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let manager = matches!(
        super::role(&mut conn, ctx.user.id, ctx.account.id).await?,
        Some(ADMIN | OWNER)
    );
    let rows = sqlx::query(
        "SELECT w.id, w.name, w.user_id, u.name AS owner FROM workflows w \
         JOIN users u ON u.id = w.user_id WHERE w.account_id = $1 \
         AND EXISTS (SELECT 1 FROM workflow_keys k WHERE k.workflow_id = w.id) \
         ORDER BY w.created_at, w.id",
    )
    .bind(ctx.account.id)
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = rows
        .iter()
        .map(|row| row.try_get("id"))
        .collect::<Result<_, _>>()?;
    let mut keys = json_of(&mut conn, &ids, ctx.zone).await?;
    let mut out = Vec::new();
    for row in &rows {
        let id: Uuid = row.try_get("id")?;
        let owner: Uuid = row.try_get("user_id")?;
        let Some(Value::Object(key)) = keys.remove(&id) else {
            continue;
        };
        let mut item = Map::new();
        item.insert("workflow_id".into(), json!(id.to_string()));
        item.insert(
            "workflow_name".into(),
            json!(row.try_get::<String, _>("name")?),
        );
        item.insert(
            "owner_name".into(),
            json!(row.try_get::<String, _>("owner")?),
        );
        item.extend(key);
        item.insert("removable".into(), json!(manager || owner == ctx.user.id));
        out.push(Value::Object(item));
    }
    Ok(Json(out))
}

/// The member's own workflow, locked, with what a grant checks of it.
async fn locked_workflow(
    conn: &mut PgConnection,
    account: Uuid,
    user: Option<Uuid>,
    id: &str,
) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    // The workspace before the workflow, as a re-key and a member's removal
    // take them.
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR KEY SHARE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    sqlx::query_scalar(
        "SELECT id FROM workflows WHERE id = $1 AND account_id = $2 \
         AND ($3::uuid IS NULL OR user_id = $3) FOR UPDATE",
    )
    .bind(id)
    .bind(account)
    .bind(user)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// `PUT /workflows/:id/key`: gives the server copies of collection keys for
/// the member's own workflow, replacing any it had. Answers the workflow.
/// It locks the workflow and then fails the runs reading with the copies it
/// replaces, the other order from a run that finishes, so it tries once more
/// when Postgres ended a deadlock between the two.
async fn update(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    match update_once(&ctx, &state, &id, &params).await {
        Err(error) if error.deadlock() => update_once(&ctx, &state, &id, &params).await,
        done => done,
    }
}

async fn update_once(
    ctx: &Ctx<WorkflowsController>,
    state: &AppState,
    id: &str,
    params: &Params,
) -> Result<Json<Value>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let workflow = locked_workflow(&mut tx, ctx.account.id, Some(ctx.user.id), id).await?;
    let row = sqlx::query(
        "SELECT instructions, saves, (tool IS NOT NULL OR steps IS NOT NULL) AS tool, fetches, \
         cardinality(remote_server_ids) > 0 AS remote FROM workflows WHERE id = $1",
    )
    .bind(workflow)
    .fetch_one(&mut *tx)
    .await?;
    let instructions: Option<String> = row.try_get("instructions")?;
    let definition = Definition {
        instructions: instructions.as_deref(),
        saves: row.try_get("saves")?,
        tool: row.try_get("tool")?,
        fetches: row.try_get("fetches")?,
        remote_servers: row.try_get("remote")?,
    };
    let body = Value::Object(params.0.clone());
    grant(&mut tx, ctx, workflow, &definition, &body).await?;
    let out = super::workflows::one(&mut tx, ctx, workflow).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// Checks and stores a grant for `workflow`, which the caller has locked,
/// after the workspace, in this transaction. `body` is the `PUT` body, or
/// `key` of a `PATCH` that edits the workflow in the same request.
pub(crate) async fn grant<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    workflow: Uuid,
    definition: &Definition<'_>,
    body: &Value,
) -> Result<(), ApiError> {
    refuse_fallback()?;
    let session = &ctx.session;
    if !session.full()
        || session.kind() == "extension"
        || session.extension_id().is_some()
        || session.key_token()
    {
        return Err(ApiError::forbidden(NOT_A_DESKTOP));
    }
    let proposed: bool =
        sqlx::query_scalar("SELECT proposed_by IS NOT NULL FROM workflows WHERE id = $1")
            .bind(workflow)
            .fetch_one(&mut *conn)
            .await?;
    if proposed {
        return Err(params::invalid(&[PROPOSED.to_string()]));
    }
    // A reset of the account key waits for this grant, then deletes it.
    sqlx::query("SELECT 1 FROM identities WHERE id = $1 FOR SHARE")
        .bind(session.identity_id)
        .execute(&mut *conn)
        .await?;
    let signer = keys::current_key(&mut *conn, session.identity_id).await?;
    let full = match &signer {
        Some(key) => keys::full_grant(&mut *conn, key.id, session.id).await?,
        None => false,
    };
    if !full {
        return Err(ApiError::forbidden(NOT_A_DESKTOP));
    }
    let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM memberships WHERE account_id = $1")
        .bind(ctx.account.id)
        .fetch_one(&mut *conn)
        .await?;
    // Shared locks: a demotion or turning AI off waits for this grant, then
    // deletes what it stored.
    let role: Option<i32> = sqlx::query_scalar(
        "SELECT role FROM memberships WHERE account_id = $1 AND user_id = $2 FOR SHARE",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_optional(&mut *conn)
    .await?;
    if members > 1 && !matches!(role, Some(ADMIN | OWNER)) {
        return Err(ApiError::forbidden(SHARED));
    }
    let ai_enabled: bool =
        sqlx::query_scalar("SELECT ai_enabled FROM users WHERE id = $1 FOR SHARE")
            .bind(ctx.user.id)
            .fetch_one(&mut *conn)
            .await?;
    if !ai_enabled {
        return Err(ApiError::forbidden(
            "Turn on Use AI in Settings > Behaviour first.",
        ));
    }
    if definition.tool {
        return Err(params::invalid(&[NO_TOOL.to_string()]));
    }
    if definition.fetches || definition.remote_servers {
        return Err(params::invalid(&[NO_OUTBOUND.to_string()]));
    }
    let body = body
        .as_object()
        .ok_or_else(|| keys::refuse("key must be an object"))?;
    let saves = body.get("saves").and_then(Value::as_bool);
    if saves != Some(definition.saves) {
        return Err(ApiError::new(StatusCode::CONFLICT, CHANGED));
    }
    let flag = |name: &str, label: &str| match body.get(name) {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(on)) => Ok(*on),
        Some(_) => Err(keys::refuse(format!("{label} must be true or false"))),
    };
    let web_search = flag("web_search", "Web search")?;
    let after_read = AfterRead {
        search: flag("search_after_read", "Search after read")?,
        save: flag("save_after_read", "Save after read")?,
    };
    let mut errors = Vec::new();
    if after_read.search && !web_search {
        errors.push("Search after read needs web search".to_string());
    }
    if after_read.save && !definition.saves {
        errors.push("Save after read needs a workflow that saves at once".to_string());
    }
    let now = time::now();
    let expires_at = body
        .get("expires_at")
        .and_then(Value::as_str)
        .and_then(|text| NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%SZ").ok())
        .filter(|at| *at > now && *at <= now + MAX_AHEAD);
    if expires_at.is_none() {
        errors.push(
            "Expires at must be a time in UTC such as 2027-01-06T00:00:00Z, within the next 90 days"
                .to_string(),
        );
    }
    let provider_host = body
        .get("provider_host")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let provider = match providers::chosen(&mut *conn, ctx.user.id).await? {
        Some(id) => providers::load(&mut *conn, id).await?,
        None => None,
    };
    match &provider {
        None => errors.push("Add an AI model in Settings > Models and tools first".into()),
        Some(provider) if provider.host() != provider_host => {
            errors.push(format!(
                "Provider host must be {}, the host of your AI model",
                provider.host()
            ));
        }
        Some(provider) if !provider.https() && !plain_http_allowed() => {
            errors.push("Your AI model must be reached over https to read encrypted data".into());
        }
        Some(_) => {}
    }
    let search_host = match body.get("search_host") {
        None | Some(Value::Null) => "",
        Some(Value::String(host)) => host.as_str(),
        Some(_) => return Err(keys::refuse("Search host must be a host name")),
    };
    let mut search_seal = String::new();
    if web_search {
        match web_search::host_and_seal(&mut *conn, ctx.user.id).await? {
            None => {
                errors.push("Add a web search provider in Settings > Models and tools first".into())
            }
            Some((host, _)) if host != search_host => errors.push(format!(
                "Search host must be {host}, the host of your web search"
            )),
            Some((_, seal)) => search_seal = seal,
        }
    } else if !search_host.is_empty() {
        errors.push("Search host must be empty when web search is off".into());
    }
    let sent = match body.get("collections") {
        Some(Value::Array(items)) if !items.is_empty() => items.clone(),
        _ => {
            errors.push("Collections must list at least one collection".into());
            Vec::new()
        }
    };
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let expires_at = expires_at.unwrap_or(now);
    let mut copies: Vec<(String, String, i32, String, String)> = Vec::new();
    for item in &sent {
        let text = |name: &str| item.get(name).and_then(Value::as_str).map(str::to_string);
        let (Some(extension_id), Some(collection)) = (text("extension_id"), text("collection"))
        else {
            return Err(keys::refuse(
                "each collection needs an extension_id and a collection",
            ));
        };
        if copies
            .iter()
            .any(|(e, c, ..)| *e == extension_id && *c == collection)
        {
            return Err(keys::refuse(format!(
                "{extension_id}'s {collection} is listed twice"
            )));
        }
        // Shared lock: a move to a new key waits until this commits, then
        // deletes what it stored; or this waits and reads the new version.
        let current: Option<Option<String>> = sqlx::query_scalar(
            "SELECT encrypted_collections ->> $3 FROM extension_installs \
             WHERE account_id = $1 AND extension_id = $2 FOR SHARE",
        )
        .bind(ctx.account.id)
        .bind(&extension_id)
        .bind(&collection)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(current) = current
            .flatten()
            .and_then(|v| v.parse::<i32>().ok())
            .filter(|v| *v > 0)
        else {
            return Err(keys::refuse(format!(
                "{extension_id}'s {collection} is not end-to-end encrypted"
            )));
        };
        let version = item.get("key_version").and_then(Value::as_i64);
        if version != Some(i64::from(current)) {
            return Err(keys::refuse(format!(
                "key version must be {current}, the collection's current key"
            )));
        }
        let holds = keys::holds(
            &mut *conn,
            session.id,
            session.identity_id,
            ctx.account.id,
            &extension_id,
            &collection,
            i64::from(current),
        )
        .await?;
        if !holds {
            return Err(ApiError::forbidden(
                "this device can only pass on keys it holds",
            ));
        }
        let ephemeral = text("ephemeral_public_key").unwrap_or_default();
        let wrapped = text("wrapped_key").unwrap_or_default();
        if crypto::public_key(&ephemeral).is_err() {
            return Err(keys::refuse(
                "Ephemeral public key is not a P-256 public key",
            ));
        }
        if !crypto::well_formed(&wrapped) {
            return Err(keys::refuse("Wrapped key is not an encrypted value"));
        }
        let opens = key_ring::opens(&key_ring::StoredCopy {
            account: ctx.account.id,
            workflow,
            extension_id: &extension_id,
            collection: &collection,
            version: current,
            expires_at,
            provider_host,
            search_host,
            web_search,
            after_read,
            ephemeral: &ephemeral,
            wrapped: &wrapped,
        })?;
        if !opens {
            return Err(keys::refuse(NOT_OPENED));
        }
        copies.push((extension_id, collection, current, ephemeral, wrapped));
    }
    // The copies this replaces end, with any run reading with them.
    let replaced = rows_of_workflow(conn, workflow).await?;
    delete(conn, &replaced).await?;
    let provider = provider.ok_or_else(ApiError::not_found)?;
    let hosts = Hosts {
        provider_host,
        search_host,
        web_search,
        after_read,
    };
    let parts = definition_parts(
        workflow,
        ctx.user.id,
        definition.instructions,
        definition.saves,
        &hosts,
    );
    let definition_digest = key_ring::seal(&as_strs(&parts))?;
    let provider_seal = provider.seal()?;
    for (extension_id, collection, version, ephemeral, wrapped) in &copies {
        sqlx::query(
            "INSERT INTO workflow_keys (workflow_id, account_id, user_id, extension_id, collection, \
             key_version, ephemeral_public_key, wrapped_key, expires_at, provider_host, web_search, \
             definition_digest, search_seal, created_at, search_host, provider_id, \
             provider_seal, search_after_read, save_after_read) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, \
             $18, $19)",
        )
        .bind(workflow)
        .bind(ctx.account.id)
        .bind(ctx.user.id)
        .bind(extension_id)
        .bind(collection)
        .bind(version)
        .bind(ephemeral)
        .bind(wrapped)
        .bind(expires_at)
        .bind(provider_host)
        .bind(web_search)
        .bind(&definition_digest)
        .bind(&search_seal)
        .bind(now)
        .bind(search_host)
        .bind(provider.id)
        .bind(&provider_seal)
        .bind(after_read.search)
        .bind(after_read.save)
        .execute(&mut *conn)
        .await?;
    }
    tell_members(conn, ctx, workflow, expires_at).await
}

/// Tells every other member of the workspace that the server holds a key
/// for the workflow.
async fn tell_members<C>(
    conn: &mut PgConnection,
    ctx: &Ctx<C>,
    workflow: Uuid,
    expires_at: NaiveDateTime,
) -> Result<(), ApiError> {
    let Some(copies) = copies(conn, &[workflow]).await?.remove(&workflow) else {
        return Ok(());
    };
    let name: String = sqlx::query_scalar("SELECT name FROM workflows WHERE id = $1")
        .bind(workflow)
        .fetch_one(&mut *conn)
        .await?;
    let others: Vec<Uuid> = sqlx::query_scalar(
        "SELECT user_id FROM memberships WHERE account_id = $1 AND user_id <> $2 ORDER BY user_id",
    )
    .bind(ctx.account.id)
    .bind(ctx.user.id)
    .fetch_all(&mut *conn)
    .await?;
    let labels = copies.labels();
    let title = format!(
        "{} gave the server a key to {labels} for the workflow {name}",
        ctx.user.name
    );
    let body = format!(
        "Until {}, the server can read every record in {labels}, other members' too. \
         Settings > Encryption shows it.",
        day(expires_at, ctx.zone)
    );
    for user in others {
        notifications::notify_member(
            conn,
            ForMember {
                account: ctx.account.id,
                user,
                kind: "workflow_key",
                title: &title,
                body: Some(&body),
                path: &format!("/{}/settings/encryption", ctx.account.id),
            },
        )
        .await?;
    }
    Ok(())
}

/// `DELETE /workflows/:id/key`: the workflow's owner, or an owner or admin
/// of the workspace, deletes its copies. A run reading with them fails. It
/// tries once more after a deadlock, as `update` does.
async fn destroy(
    ctx: Ctx<WorkflowsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match destroy_once(&ctx, &state, &id).await {
        Err(error) if error.deadlock() => destroy_once(&ctx, &state, &id).await,
        done => done,
    }
}

async fn destroy_once(
    ctx: &Ctx<WorkflowsController>,
    state: &AppState,
    id: &str,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let manager = matches!(
        super::role(&mut tx, ctx.user.id, ctx.account.id).await?,
        Some(ADMIN | OWNER)
    );
    let mine = (!manager).then_some(ctx.user.id);
    let workflow = locked_workflow(&mut tx, ctx.account.id, mine, id).await?;
    delete_of_workflow(&mut tx, workflow).await?;
    // With the owner's last copy in the workspace gone, as when they turn
    // the server fallback off, a copy given later is told about again on
    // its first server run.
    sqlx::query(
        "UPDATE memberships m SET workflow_fallback_notified_at = NULL FROM workflows w \
         WHERE w.id = $1 AND m.account_id = w.account_id AND m.user_id = w.user_id \
         AND NOT EXISTS (SELECT 1 FROM workflow_keys k \
         WHERE k.account_id = w.account_id AND k.user_id = w.user_id)",
    )
    .bind(workflow)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_digest_seals_the_workflow_owner_definition_and_hosts() {
        let (workflow, owner) = (Uuid::from_u128(1), Uuid::from_u128(2));
        let hosts = |provider_host, search_host, web_search| Hosts {
            provider_host,
            search_host,
            web_search,
            after_read: AfterRead::default(),
        };
        let seal = |workflow, owner, instructions, saves, hosts: Hosts<'_>| {
            let parts = definition_parts(workflow, owner, instructions, saves, &hosts);
            key_ring::seal(&as_strs(&parts)).expect("sealed")
        };
        let text = Some("Summarise my notes.");
        let given = hosts("api.anthropic.com", "api.search.brave.com", true);
        let base = seal(workflow, owner, text, false, given);
        let parts = definition_parts(
            workflow,
            owner,
            text,
            false,
            &hosts("api.anthropic.com", "api.search.brave.com", true),
        );
        assert!(key_ring::sealed(&base, &as_strs(&parts)).expect("compared"));
        for other in [
            seal(Uuid::from_u128(9), owner, text, false, given),
            seal(workflow, Uuid::from_u128(9), text, false, given),
            seal(workflow, owner, Some("Summarise my notes!"), false, given),
            seal(workflow, owner, None, false, given),
            seal(workflow, owner, text, true, given),
            seal(
                workflow,
                owner,
                text,
                false,
                hosts("models.example.com", "api.search.brave.com", true),
            ),
            seal(
                workflow,
                owner,
                text,
                false,
                hosts("api.anthropic.com", "search.example.com", true),
            ),
            seal(
                workflow,
                owner,
                text,
                false,
                hosts("api.anthropic.com", "api.search.brave.com", false),
            ),
            seal(
                workflow,
                owner,
                text,
                false,
                Hosts {
                    after_read: AfterRead {
                        search: true,
                        save: false,
                    },
                    ..given
                },
            ),
            seal(
                workflow,
                owner,
                text,
                false,
                Hosts {
                    after_read: AfterRead {
                        search: false,
                        save: true,
                    },
                    ..given
                },
            ),
        ] {
            assert_ne!(base, other);
        }
    }

    #[test]
    fn a_saved_notice_counts_its_changes() {
        assert_eq!(
            saved_after_read_title("Morning news", 1),
            "Morning news saved 1 change outside encrypted data after reading it"
        );
        assert_eq!(
            saved_after_read_title("Morning news", 3),
            "Morning news saved 3 changes outside encrypted data after reading it"
        );
    }

    #[test]
    fn collections_are_named_as_the_app_names_them() {
        assert_eq!(label("aquamarine", "pages", None), "Notes");
        assert_eq!(label("aquamarine", "calendar_events", None), "Calendar");
        assert_eq!(
            label("com.example.people", "people_notes", Some("People")),
            "People people notes"
        );
    }
}
