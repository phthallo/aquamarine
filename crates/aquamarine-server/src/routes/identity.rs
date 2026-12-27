//! `/merges`: two records that are one person, organisation, place or
//! project, merged and separated again. The one merged is hidden and stays
//! whole; the kept one gets what it lacked (`identity::merged` in
//! aquamarine-core). A merge locks as every other write does: the tasks, then
//! the records, each by id, then the change log.
use std::collections::HashMap;
use std::sync::Arc;

use aquamarine_core::identity::{self, Merges, Record as Compared};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use super::extension_records::{self as records, Records};
use super::extensions::{self, CORE, Install};
use super::projects;
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::{self, Changes, EXTENSION_RECORD};
use crate::params::{self, Params};
use crate::webhooks::Events;
use crate::{ApiError, AppState, tags, time};

pub struct MergesController;

/// Only the app itself ([`own`]).
impl Controller for MergesController {
    const PATH: &'static str = "merges";
    const READ: Rule = Rule::Refused;
    const WRITE: Rule = Rule::Refused;
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/merges", get(index).post(merge))
        .route("/merges/{id}/undo", post(undo))
        .route("/merges/pairs", put(pair))
}

pub(crate) const PROJECT: &str = "Project";

/// SQL for the rows of `projects` and of `extension_records` that no merge
/// hides, for every list that people, the AI or MCP clients read. Re-keying,
/// export, sync and deletes read them all.
pub(crate) const PROJECT_SHOWN: &str = "NOT EXISTS (SELECT 1 FROM record_merges hides \
    WHERE hides.account_id = projects.account_id AND hides.record_type = 'Project' \
    AND hides.from_id = projects.id AND hides.undone_at IS NULL)";
pub(crate) const RECORD_SHOWN: &str = "NOT EXISTS (SELECT 1 FROM record_merges hides \
    WHERE hides.account_id = extension_records.account_id \
    AND hides.record_type = 'ExtensionRecord' \
    AND hides.from_id = extension_records.id AND hides.undone_at IS NULL)";

/// SQL for the rows of `taggings g` whose record no merge hides, for a tag's
/// count.
pub(crate) const TAGGING_SHOWN: &str = "NOT EXISTS (SELECT 1 FROM record_merges hides \
    WHERE hides.account_id = g.account_id AND hides.record_type = g.taggable_type \
    AND hides.from_id = g.taggable_id AND hides.undone_at IS NULL)";

/// The collections whose records can be merged.
const COLLECTIONS: [(&str, &str); 2] = [("people", "people"), ("entities", "entities")];

/// How many transactions a request gets when each ends in a deadlock: a task
/// can join the old project after its tasks were locked.
pub(super) const TRIES: usize = 3;

const COLUMNS: &str = "id, record_type, from_id, into_id, data, task_ids, left_fields, \
    created_at, undone_at";

#[derive(sqlx::FromRow)]
struct Merge {
    id: Uuid,
    record_type: String,
    from_id: Uuid,
    into_id: Uuid,
    data: Option<String>,
    task_ids: Vec<Uuid>,
    left_fields: Vec<String>,
    created_at: NaiveDateTime,
    undone_at: Option<NaiveDateTime>,
}

impl Merge {
    fn json(&self, zone: Tz) -> Value {
        let mut json = json!({
            "id": self.id,
            "record_type": self.record_type,
            "from_id": self.from_id,
            "into_id": self.into_id,
            "created_at": time::json(self.created_at, zone),
        });
        if let Some(at) = self.undone_at {
            json["undone_at"] = json!(time::json(at, zone));
            json["left"] = json!(self.left_fields);
        }
        json
    }
}

/// The merges that stand in the workspace, for a reader to follow its links by.
/// Read once for a whole answer, and seldom any.
pub(crate) async fn standing(
    conn: &mut PgConnection,
    account: Uuid,
) -> Result<Merges, sqlx::Error> {
    let merges: Vec<(String, String)> = sqlx::query_as(
        "SELECT from_id::text, into_id::text FROM record_merges \
         WHERE account_id = $1 AND undone_at IS NULL",
    )
    .bind(account)
    .fetch_all(conn)
    .await?;
    Ok(Merges::new(merges))
}

/// The links of a task or an event as its readers get them.
pub(crate) fn follow_refs(merges: &Merges, refs: &mut Vec<String>) {
    let mut links = json!(refs);
    merges.follow("", &mut links);
    *refs = strings(&links);
}

/// Puts the links in `stored` that `sent` still has back as they were stored.
pub(crate) fn unfollow_refs(merges: &Merges, stored: &[String], sent: &mut Vec<String>) {
    let mut links = json!(sent);
    merges.unfollow("", &json!(stored), &mut links);
    *sent = strings(&links);
}

/// The record that `id` stands for.
pub(crate) fn kept_id(merges: &Merges, id: Uuid) -> Uuid {
    let kept = merges.kept(&id.to_string()).parse();
    kept.unwrap_or(id)
}

/// The record that each of `ids` is merged into, the last of a chain. One
/// that no merge hides is left out.
pub(crate) async fn merged_into(
    conn: &mut PgConnection,
    account: Uuid,
    record_type: &str,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Uuid>, sqlx::Error> {
    let found: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "WITH RECURSIVE standing AS (SELECT from_id, into_id FROM record_merges \
           WHERE account_id = $1 AND record_type = $2 AND undone_at IS NULL), \
         up(id, into_id) AS (SELECT from_id, into_id FROM standing WHERE from_id = ANY($3) \
           UNION ALL SELECT up.id, s.into_id FROM up JOIN standing s ON s.from_id = up.into_id) \
         SELECT id, into_id FROM up \
         WHERE NOT EXISTS (SELECT 1 FROM standing s WHERE s.from_id = up.into_id)",
    )
    .bind(account)
    .bind(record_type)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    Ok(found.into_iter().collect())
}

/// The workspace's project `id`, or the one that it is merged into, for a task
/// that is about to be put in it. The lock keeps a merge from moving the old
/// project's tasks before this one is saved.
pub(crate) async fn project_for_task(
    conn: &mut PgConnection,
    account: Uuid,
    id: Uuid,
) -> Result<Option<Uuid>, sqlx::Error> {
    let found: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM projects WHERE account_id = $1 AND id = $2 FOR KEY SHARE",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?;
    let into = merged_into(conn, account, PROJECT, &[id]).await?;
    Ok(found.map(|id| into.get(&id).copied().unwrap_or(id)))
}

fn hidden(into: Uuid) -> ApiError {
    ApiError::with(
        StatusCode::CONFLICT,
        json!({
            "error": format!("This record was merged into {into}. Change that one instead."),
            "merged_into": into,
        }),
    )
}

/// Refuses a write to a record that a merge hides, where nobody would see
/// it. The record stays locked, so that none is merged before the write.
pub(crate) async fn refuse_hidden(
    conn: &mut PgConnection,
    account: Uuid,
    record_type: &str,
    id: Uuid,
) -> Result<(), ApiError> {
    sqlx::query(&format!(
        "SELECT 1 FROM {} WHERE id = $1 FOR NO KEY UPDATE",
        table(record_type)
    ))
    .bind(id)
    .execute(&mut *conn)
    .await?;
    match merged_into(conn, account, record_type, &[id])
        .await?
        .get(&id)
    {
        Some(into) => Err(hidden(*into)),
        None => Ok(()),
    }
}

fn table(record_type: &str) -> &'static str {
    match record_type {
        PROJECT => "projects",
        _ => "extension_records",
    }
}

/// Locks the records of `ids` that the workspace has, by id, and answers
/// how many there are.
async fn lock(
    conn: &mut PgConnection,
    account: Uuid,
    record_type: &str,
    ids: &[Uuid],
) -> Result<u64, sqlx::Error> {
    let locked = sqlx::query(&format!(
        "SELECT 1 FROM {} WHERE account_id = $1 AND id = ANY($2) ORDER BY id FOR UPDATE",
        table(record_type)
    ))
    .bind(account)
    .bind(ids)
    .execute(conn)
    .await?;
    Ok(locked.rows_affected())
}

/// `id` and every record merged into it, however far down, by id.
pub(crate) async fn group(
    conn: &mut PgConnection,
    account: Uuid,
    record_type: &str,
    id: Uuid,
) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar(
        "WITH RECURSIVE down(id) AS (SELECT $3::uuid UNION ALL \
           SELECT m.from_id FROM record_merges m JOIN down ON m.into_id = down.id \
           WHERE m.account_id = $1 AND m.record_type = $2 AND m.undone_at IS NULL) \
         SELECT id FROM down ORDER BY id",
    )
    .bind(account)
    .bind(record_type)
    .bind(id)
    .fetch_all(conn)
    .await
}

/// Locks `group`, from [`group`], whose records are about to be deleted with
/// `id`, and deletes what is kept of their merges and pairs. Refuses a record
/// that a merge hides: only the kept one can be deleted.
pub(crate) async fn forget(
    conn: &mut PgConnection,
    account: Uuid,
    record_type: &str,
    id: Uuid,
    group: &[Uuid],
) -> Result<(), ApiError> {
    lock(conn, account, record_type, group).await?;
    refuse_hidden(conn, account, record_type, id).await?;
    if self::group(conn, account, record_type, id).await? != group {
        return Err(meanwhile());
    }
    for sql in [
        "DELETE FROM record_merges WHERE account_id = $1 AND record_type = $2 \
         AND (from_id = ANY($3) OR into_id = ANY($3))",
        "DELETE FROM record_pairs WHERE account_id = $1 AND record_type = $2 \
         AND (low_id = ANY($3) OR high_id = ANY($3))",
    ] {
        sqlx::query(sql)
            .bind(account)
            .bind(record_type)
            .bind(group)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Ends the merges into project `id`, which is about to be deleted because
/// Todoist deleted it: those projects are still there. Each is shown again
/// and gets back the tasks that moved with it.
pub(crate) async fn separate(
    conn: &mut PgConnection,
    changes: &mut Changes,
    id: Uuid,
) -> Result<(), sqlx::Error> {
    let account = changes.account();
    let group = group(conn, account, PROJECT, id).await?;
    lock(conn, account, PROJECT, &group).await?;
    // A task that two of them moved goes back to where the last one found it.
    let ended: Vec<(Uuid, Vec<Uuid>)> = sqlx::query_as(
        "WITH ended AS (DELETE FROM record_merges WHERE account_id = $1 AND record_type = $2 \
         AND into_id = $3 AND undone_at IS NULL RETURNING from_id, task_ids, created_at) \
         SELECT from_id, task_ids FROM ended ORDER BY created_at DESC",
    )
    .bind(account)
    .bind(PROJECT)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for (from, tasks) in ended {
        move_tasks(conn, changes, (id, from), Some(&tasks)).await?;
        changes.updated(PROJECT, from);
        changes.changed_fields(PROJECT, from, &["merged_into"]);
    }
    Ok(())
}

fn meanwhile() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "One of these records was being changed. Try again.",
    )
}

/// Refuses, before anything is looked up, every session but the app's own,
/// and a request that the app makes for an extension's code.
fn own(ctx: &Ctx<MergesController>) -> Result<(), ApiError> {
    if ctx.session.app() && changes::current_made_for().is_none() {
        return Ok(());
    }
    Err(ApiError::forbidden(
        "only the app itself can merge or separate records",
    ))
}

/// What a request names: two records of one type.
struct Two {
    record_type: &'static str,
    ids: [Uuid; 2],
}

impl Two {
    fn new(record_type: &str, a: &str, b: &str) -> Result<Self, ApiError> {
        let record_type = match record_type {
            PROJECT => PROJECT,
            EXTENSION_RECORD => EXTENSION_RECORD,
            _ => {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "record_type must be Project or ExtensionRecord",
                ));
            }
        };
        let id = |text: &str| Uuid::parse_str(text).map_err(|_| ApiError::not_found());
        let ids = [id(a)?, id(b)?];
        if ids[0] == ids[1] {
            return Err(ApiError::unprocessable(
                "A record can't be merged with itself.",
            ));
        }
        Ok(Self { record_type, ids })
    }

    /// The collection that both records are in, or none for projects. Both
    /// it and the workspace's notes must be plain, and stay so until the
    /// transaction ends.
    async fn place(
        &self,
        conn: &mut PgConnection,
        account: Uuid,
    ) -> Result<Option<(Install, String)>, ApiError> {
        let mut place = None;
        if self.record_type == EXTENSION_RECORD {
            let found: Vec<(String, String)> = sqlx::query_as(
                "SELECT extension_id, collection FROM extension_records \
                 WHERE account_id = $1 AND id = ANY($2)",
            )
            .bind(account)
            .bind(self.ids)
            .fetch_all(&mut *conn)
            .await?;
            let [first, second] = <[_; 2]>::try_from(found).map_err(|_| ApiError::not_found())?;
            if first != second {
                return Err(two_kinds());
            }
            if !COLLECTIONS.contains(&(&first.0, &first.1)) {
                return Err(ApiError::unprocessable(
                    "Only people, organisations, places and projects can be merged.",
                ));
            }
            place = Some(first);
        }
        // A move of the collection to a new key locks this before the records.
        let sealed: Vec<(String, Value)> = sqlx::query_as(
            "SELECT extension_id, encrypted_collections FROM extension_installs \
             WHERE account_id = $1 AND extension_id = ANY($2) ORDER BY id FOR SHARE",
        )
        .bind(account)
        .bind(vec![CORE, place.as_ref().map_or(CORE, |(id, _)| id)])
        .fetch_all(&mut *conn)
        .await?;
        for (extension, collections) in &sealed {
            let mut versions = collections.as_object().into_iter().flatten();
            let own = place.as_ref().map(|(_, collection)| collection);
            if versions.any(|(name, version)| {
                !version.is_null() && (extension == CORE || Some(name) == own)
            }) {
                return Err(ApiError::unprocessable(
                    "Records can't be merged or separated yet where data is end-to-end encrypted.",
                ));
            }
        }
        let Some((extension, collection)) = place else {
            return Ok(None);
        };
        let install = extensions::find(conn, account, &extension)
            .await?
            .filter(|install| install.collection(&collection))
            .ok_or_else(ApiError::not_found)?;
        Ok(Some((install, collection)))
    }
}

fn two_kinds() -> ApiError {
    ApiError::unprocessable("Only two records of one kind can be merged.")
}

/// A record of a merge, locked.
struct Side {
    id: Uuid,
    /// The fields that a merge reads and writes.
    data: Value,
    /// By id: a new name for a tag is no edit of the record.
    tags: Vec<Uuid>,
    untrusted: bool,
    archived: bool,
    project: Option<projects::Stored>,
}

/// The collection both records are in, unless they are projects.
type Place = Option<Records>;

fn records_of(
    ctx: &Ctx<MergesController>,
    state: &AppState,
    place: Option<(Install, String)>,
) -> Place {
    place.map(|(install, collection)| Records {
        account_id: ctx.account.id,
        zone: ctx.zone,
        install,
        collection,
        keys: None,
        at_rest: state.at_rest.clone(),
        merges: Arc::default(),
    })
}

/// Reads a record that [`lock`] has locked.
async fn read(
    conn: &mut PgConnection,
    account: Uuid,
    place: &Place,
    id: Uuid,
) -> Result<Side, ApiError> {
    let Some(records) = place else {
        let project = projects::find(conn, account, &id.to_string()).await?;
        return Ok(Side {
            id,
            data: json!({
                "name": project.name,
                "keyword": project.keyword,
                "other_names": project.other_names,
                "page_id": project.page_id,
            }),
            tags: Vec::new(),
            untrusted: false,
            archived: project.archived_at.is_some(),
            project: Some(project),
        });
    };
    let record = records::find(conn, records, Some(&id.to_string())).await?;
    let data = record.payload(records)?;
    let tags = sqlx::query_scalar(
        "SELECT tag_id FROM taggings WHERE taggable_type = $1 AND taggable_id = $2 \
         ORDER BY created_at, id",
    )
    .bind(EXTENSION_RECORD)
    .bind(id)
    .fetch_all(conn)
    .await?;
    Ok(Side {
        id,
        archived: data["archived"] == true,
        data,
        untrusted: record.untrusted,
        tags,
        project: None,
    })
}

/// Saves `side` with the fields of `changed`, of which a null one goes, and
/// `tags`. Its `updated_at` moves in any case, so that the AI's Undo of an
/// earlier change sees that the record isn't as that change left it.
async fn write(
    conn: &mut PgConnection,
    changes: &mut Changes,
    place: &Place,
    side: &Side,
    changed: Map<String, Value>,
    tags: Option<Vec<Uuid>>,
) -> Result<(), ApiError> {
    if let Some(before) = &side.project {
        let mut project = before.clone();
        for (field, value) in changed {
            let text = value.as_str().map(String::from);
            match field.as_str() {
                "keyword" => project.keyword = text,
                "page_id" => project.page_id = text.and_then(|id| Uuid::parse_str(&id).ok()),
                _ => project.other_names = strings(&value),
            }
        }
        projects::write(conn, changes, before, project).await?;
        return Ok(());
    }
    let Some(records) = place else {
        return Err(ApiError::internal());
    };
    let mut data = side.data.as_object().cloned().unwrap_or_default();
    data.extend(changed);
    data.retain(|_, value| !value.is_null());
    if let Some(tags) = tags {
        // Not in `changes`: a merge and its Undo move tags that a record
        // already had, which start no workflow.
        let mut moved = Changes::new(records.account_id);
        tags::replace(
            conn,
            &mut moved,
            records.account_id,
            EXTENSION_RECORD,
            side.id,
            &tags,
        )
        .await?;
    }
    records::replace(conn, records, changes, side.id, &Value::Object(data)).await?;
    Ok(())
}

fn strings(value: &Value) -> Vec<String> {
    let items = value.as_array().into_iter().flatten();
    items
        .filter_map(|item| item.as_str().map(String::from))
        .collect()
}

/// A list with more items than its collection or a project may hold is
/// refused by its name; so is anything else that the schema refuses.
fn check(place: &Place, into: &Side, changed: &Map<String, Value>) -> Result<(), ApiError> {
    let schema = place
        .as_ref()
        .and_then(|records| records.install.schema_for(&records.collection));
    for (field, value) in changed {
        let most = match schema {
            Some(schema) => schema["properties"][field]["maxItems"].as_u64(),
            None => (field == "other_names").then_some(identity::MAX_OTHER_NAMES as u64),
        };
        let count = value.as_array().map_or(0, Vec::len) as u64;
        if let Some(most) = most.filter(|most| count > *most) {
            let error = format!(
                "Together they have {count} {}, and one record holds at most {most}. Remove some first.",
                field.replace('_', " ")
            );
            return Err(ApiError::with(
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({ "error": error, "field": field }),
            ));
        }
    }
    if let Some(records) = place {
        let mut data = into.data.as_object().cloned().unwrap_or_default();
        data.extend(changed.clone());
        let problems = records::data_problems(records, &data);
        if !problems.is_empty() {
            return Err(params::invalid(&problems));
        }
    }
    Ok(())
}

fn hash(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

/// What Undo needs of one changed field.
fn kept(before: &Value, after: &Value) -> Value {
    json!({ "before": before, "after": hash(after) })
}

fn sorted(tags: &[Uuid]) -> Value {
    let mut tags = tags.to_vec();
    tags.sort();
    json!(tags)
}

/// `tags`, then those of `more` that it lacks.
fn joined(tags: &[Uuid], more: &[Uuid]) -> Vec<Uuid> {
    let mut all = tags.to_vec();
    all.extend(more.iter().filter(|tag| !tags.contains(tag)));
    all
}

/// The ids in a list that [`sorted`] made.
fn ids(value: &Value) -> Vec<Uuid> {
    let items = value.as_array().into_iter().flatten();
    items
        .filter_map(|item| Uuid::parse_str(item.as_str()?).ok())
        .collect()
}

/// Moves the tasks of project `from`, or those of `named` that are in it, to
/// project `to`, and answers them.
async fn move_tasks(
    conn: &mut PgConnection,
    changes: &mut Changes,
    (from, to): (Uuid, Uuid),
    named: Option<&[Uuid]>,
) -> Result<Vec<Uuid>, sqlx::Error> {
    let moved: Vec<Uuid> = sqlx::query_scalar(&format!(
        "UPDATE tasks SET project_id = $4, updated_at = $5 WHERE id IN ({TASKS}) RETURNING id"
    ))
    .bind(changes.account())
    .bind(from)
    .bind(named)
    .bind(to)
    .bind(time::now())
    .fetch_all(conn)
    .await?;
    for task in &moved {
        changes.updated("Task", *task);
        changes.changed_fields("Task", *task, &["project_id"]);
    }
    Ok(moved)
}

/// The tasks of project `$2`, or those of `$3` that are in it, locked by id.
const TASKS: &str = "SELECT id FROM tasks WHERE account_id = $1 AND project_id = $2 \
    AND ($3::uuid[] IS NULL OR id = ANY($3)) ORDER BY id FOR UPDATE";

async fn lock_tasks(
    conn: &mut PgConnection,
    account: Uuid,
    project: Uuid,
    named: Option<&[Uuid]>,
) -> Result<(), sqlx::Error> {
    sqlx::query(TASKS)
        .bind(account)
        .bind(project)
        .bind(named)
        .execute(conn)
        .await?;
    Ok(())
}

/// What Undo needs of `merge`.
fn undo_of(state: &AppState, merge: &Merge) -> Result<Value, ApiError> {
    merge
        .data
        .as_deref()
        .and_then(|data| state.at_rest.decrypt(data).ok())
        .and_then(|clear| serde_json::from_str(&clear).ok())
        .ok_or_else(ApiError::internal)
}

/// A merge into the same record, made after the one that is undone.
struct Later {
    id: Uuid,
    undo: Value,
    from: Side,
}

/// The value of one field, or of the tags, without the merge that has `was` in
/// its Undo: the value from before it with what each of `later` gives, by
/// `join`. `part` finds the field in a later merge's Undo, which then says what
/// that merge changes without this one. None when the field was edited since:
/// a value isn't the one that the merge before left.
fn without(
    was: &Value,
    now: &Value,
    later: &mut [Later],
    part: impl Fn(&mut Value) -> &mut Value,
    join: impl Fn(&Value, &Side) -> Option<Value>,
) -> Option<Value> {
    let mut left = &was["after"];
    for merge in later.iter_mut() {
        let own = &*part(&mut merge.undo);
        if !own.is_null() {
            if *left != hash(&own["before"]) {
                return None;
            }
            left = &own["after"];
        }
    }
    if *left != hash(now) {
        return None;
    }
    let mut value = was["before"].clone();
    for merge in later {
        let joined = join(&value, &merge.from);
        *part(&mut merge.undo) = joined
            .as_ref()
            .map_or(Value::Null, |after| kept(&value, after));
        value = joined.unwrap_or(value);
    }
    Some(value)
}

/// What a transaction leaves to answer and to send.
type Done = (StatusCode, Merge, Option<Events>);

async fn commit(
    mut tx: sqlx::Transaction<'static, sqlx::Postgres>,
    changes: Changes,
    status: StatusCode,
    merge: Merge,
) -> Result<Done, ApiError> {
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    Ok((status, merge, Some(events)))
}

enum Step {
    Merge(Two),
    Undo(Uuid),
}

/// Runs `step`, again when it ends in a deadlock.
async fn answer(
    ctx: &Ctx<MergesController>,
    state: &AppState,
    step: Step,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let mut tries = 1;
    let (status, merge, events) = loop {
        let done = match &step {
            Step::Merge(two) => merge_once(ctx, state, two).await,
            Step::Undo(id) => undo_once(ctx, state, *id).await,
        };
        match done {
            Err(error) if error.deadlock() && tries < TRIES => tries += 1,
            Err(error) if error.deadlock() => return Err(meanwhile()),
            done => break done?,
        }
    };
    if let Some(events) = events {
        events.send(&state.pool);
    }
    Ok((status, Json(merge.json(ctx.zone))))
}

/// `GET /merges`: the merges that stand and the pairs that are not the same,
/// of the projects and the extensions that are installed.
async fn index(
    ctx: Ctx<MergesController>,
    State(state): State<AppState>,
) -> Result<Json<Value>, ApiError> {
    own(&ctx)?;
    let installed = |id: &str| {
        format!(
            "(record_type = 'Project' OR EXISTS (SELECT 1 FROM extension_records r \
             JOIN extension_installs i ON i.account_id = r.account_id \
             AND i.extension_id = r.extension_id WHERE r.id = {id}))"
        )
    };
    let merges: Vec<Merge> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM record_merges WHERE account_id = $1 AND undone_at IS NULL \
         AND {} ORDER BY created_at, id",
        installed("from_id")
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let pairs: Vec<(String, Uuid, Uuid)> = sqlx::query_as(&format!(
        "SELECT record_type, low_id, high_id FROM record_pairs WHERE account_id = $1 \
         AND {} ORDER BY created_at, low_id, high_id",
        installed("low_id")
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let merges: Vec<Value> = merges.iter().map(|merge| merge.json(ctx.zone)).collect();
    let pairs: Vec<Value> = pairs
        .iter()
        .map(|(kind, low, high)| json!({ "record_type": kind, "ids": [low, high] }))
        .collect();
    Ok(Json(json!({ "merges": merges, "pairs": pairs })))
}

/// `POST /merges`: merges `from` into `into`, two records of `record_type`.
/// Two that are merged already, either way round, answer that merge with 200.
async fn merge(
    ctx: Ctx<MergesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    own(&ctx)?;
    let two = Two::new(
        &params.text("record_type"),
        &params.text("from"),
        &params.text("into"),
    )?;
    answer(&ctx, &state, Step::Merge(two)).await
}

async fn merge_once(
    ctx: &Ctx<MergesController>,
    state: &AppState,
    two: &Two,
) -> Result<Done, ApiError> {
    let account = ctx.account.id;
    let (record_type, [from, into]) = (two.record_type, two.ids);
    let mut tx = state.pool.begin().await?;
    let place = records_of(ctx, state, two.place(&mut tx, account).await?);
    if place.is_none() {
        lock_tasks(&mut tx, account, from, None).await?;
    }
    if lock(&mut tx, account, record_type, &two.ids).await? != 2 {
        return Err(ApiError::not_found());
    }
    let standing: Option<Merge> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM record_merges WHERE account_id = $1 AND record_type = $2 \
         AND undone_at IS NULL AND from_id = ANY($3) AND into_id = ANY($3)"
    ))
    .bind(account)
    .bind(record_type)
    .bind(two.ids)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(standing) = standing {
        return Ok((StatusCode::OK, standing, None));
    }
    let gone = merged_into(&mut tx, account, record_type, &two.ids).await?;
    if let Some(last) = gone.get(&from).or(gone.get(&into)) {
        return Err(hidden(*last));
    }
    let from = read(&mut tx, account, &place, from).await?;
    let into = read(&mut tx, account, &place, into).await?;
    if from.archived || into.archived {
        return Err(ApiError::unprocessable(
            "An archived record can't be merged. Restore it first.",
        ));
    }
    if from.data["kind"] != into.data["kind"] {
        return Err(two_kinds());
    }

    let kept_id = into.id.to_string();
    let changed = identity::merged(
        &from.data,
        Compared {
            id: &kept_id,
            data: &into.data,
        },
    );
    check(&place, &into, &changed)?;
    let mut undo = json!({ "untrusted": into.untrusted, "fields": {} });
    for (field, value) in &changed {
        undo["fields"][field] = kept(&into.data[field], value);
    }
    let tags = joined(&into.tags, &from.tags);
    let retagged = tags.len() > into.tags.len();
    if retagged {
        undo["tags"] = kept(&sorted(&into.tags), &sorted(&tags));
    }

    let mut changes = Changes::new(account);
    let tasks = match &place {
        None => move_tasks(&mut tx, &mut changes, (from.id, into.id), None).await?,
        Some(_) => Vec::new(),
    };
    write(
        &mut tx,
        &mut changes,
        &place,
        &into,
        changed,
        retagged.then_some(tags),
    )
    .await?;
    if from.untrusted {
        records::mark_untrusted(&mut tx, into.id).await?;
    }
    // Undo finds the later merges by their time, and a clock can be set back.
    let made: Merge = sqlx::query_as(&format!(
        "INSERT INTO record_merges (account_id, record_type, from_id, into_id, data, task_ids, \
         created_at) VALUES ($1, $2, $3, $4, $5, $6, GREATEST($7, (SELECT max(created_at) \
           + interval '1 microsecond' FROM record_merges \
           WHERE account_id = $1 AND record_type = $2 AND into_id = $4))) RETURNING {COLUMNS}"
    ))
    .bind(account)
    .bind(record_type)
    .bind(from.id)
    .bind(into.id)
    .bind(state.at_rest.encrypt(&undo.to_string()))
    .bind(&tasks)
    .bind(time::now())
    .fetch_one(&mut *tx)
    .await?;
    set_apart(&mut tx, account, two, false).await?;
    changes.updated(record_type, from.id);
    changes.changed_fields(record_type, from.id, &["merged_into"]);
    commit(tx, changes, StatusCode::CREATED, made).await
}

/// `POST /merges/:id/undo`: shows the hidden record again. Of the kept one,
/// each field that nobody edited since the merge gets the value that it would
/// have without it; `left` names the others. The tasks that moved and are still
/// in the kept project go back. The two then count as not the same. A repeat
/// answers as the first one did.
async fn undo(
    ctx: Ctx<MergesController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    own(&ctx)?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::not_found())?;
    answer(&ctx, &state, Step::Undo(id)).await
}

async fn undo_once(
    ctx: &Ctx<MergesController>,
    state: &AppState,
    id: Uuid,
) -> Result<Done, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let find = format!("SELECT {COLUMNS} FROM record_merges WHERE account_id = $1 AND id = $2");
    let named: Merge = sqlx::query_as(&find)
        .bind(account)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let two = Two::new(
        &named.record_type,
        &named.from_id.to_string(),
        &named.into_id.to_string(),
    )?;
    let (record_type, [from, into]) = (two.record_type, two.ids);
    let place = records_of(ctx, state, two.place(&mut tx, account).await?);
    if place.is_none() {
        lock_tasks(&mut tx, account, into, Some(&named.task_ids)).await?;
    }
    lock(&mut tx, account, record_type, &two.ids).await?;
    // Another Undo, or a delete, can have ended while this one waited.
    let merge: Merge = sqlx::query_as(&find)
        .bind(account)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;
    if merge.undone_at.is_some() {
        return Ok((StatusCode::OK, merge, None));
    }
    let gone = merged_into(&mut tx, account, record_type, &[into]).await?;
    if let Some(last) = gone.get(&into) {
        return Err(ApiError::with(
            StatusCode::CONFLICT,
            json!({
                "error": "The record that was kept is itself merged into another one. Undo that merge first.",
                "merged_into": last,
            }),
        ));
    }
    let undo = undo_of(state, &merge)?;
    let side = read(&mut tx, account, &place, into).await?;
    let standing: Vec<Merge> = sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM record_merges WHERE account_id = $1 AND record_type = $2 \
         AND into_id = $3 AND undone_at IS NULL AND created_at > $4 ORDER BY created_at"
    ))
    .bind(account)
    .bind(record_type)
    .bind(into)
    .bind(merge.created_at)
    .fetch_all(&mut *tx)
    .await?;
    let outside = place.is_some() && read(&mut tx, account, &place, from).await?.untrusted;
    let mut later = Vec::new();
    for merge in &standing {
        later.push(Later {
            id: merge.id,
            undo: undo_of(state, merge)?,
            from: read(&mut tx, account, &place, merge.from_id).await?,
        });
    }
    let kept_id = into.to_string();
    let mut left = Vec::new();
    let mut back = Map::new();
    for (field, was) in undo["fields"].as_object().into_iter().flatten() {
        if was.is_null() {
            continue;
        }
        let join = |value: &Value, from: &Side| {
            let data = json!({ "name": side.data["name"], field: value });
            let into = Compared {
                id: &kept_id,
                data: &data,
            };
            identity::merged(&json!({ field: from.data[field] }), into).remove(field)
        };
        let now = &side.data[field];
        match without(
            was,
            now,
            &mut later,
            |undo| &mut undo["fields"][field],
            join,
        ) {
            Some(value) => {
                back.insert(field.clone(), value);
            }
            None => left.push(field.clone()),
        }
    }
    let was = &undo["tags"];
    let mut tags = None;
    if !was.is_null() {
        let join = |value: &Value, from: &Side| {
            let tags = sorted(&joined(&ids(value), &from.tags));
            (tags != *value).then_some(tags)
        };
        let now = sorted(&side.tags);
        match without(was, &now, &mut later, |undo| &mut undo["tags"], join) {
            Some(value) => tags = Some(ids(&value)),
            None => left.push("tags".into()),
        }
    }
    for merge in &later {
        sqlx::query("UPDATE record_merges SET data = $2 WHERE id = $1")
            .bind(merge.id)
            .bind(state.at_rest.encrypt(&merge.undo.to_string()))
            .execute(&mut *tx)
            .await?;
    }

    let mut changes = Changes::new(account);
    if place.is_none() {
        // A task that a later merge brought was elsewhere before that one.
        let named: Vec<Uuid> = merge
            .task_ids
            .iter()
            .filter(|task| !standing.iter().any(|later| later.task_ids.contains(task)))
            .copied()
            .collect();
        move_tasks(&mut tx, &mut changes, (into, from), Some(&named)).await?;
        let elsewhere: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM tasks WHERE account_id = $1 AND id = ANY($2) \
             AND project_id IS DISTINCT FROM $3)",
        )
        .bind(account)
        .bind(&merge.task_ids)
        .bind(from)
        .fetch_one(&mut *tx)
        .await?;
        if elsewhere {
            left.push("tasks".into());
        }
    }
    write(&mut tx, &mut changes, &place, &side, back, tags).await?;
    let undone: Merge = sqlx::query_as(&format!(
        "UPDATE record_merges SET undone_at = $2, left_fields = $3, data = NULL WHERE id = $1 \
         RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(time::now())
    .bind(&left)
    .fetch_one(&mut *tx)
    .await?;
    // The outside text of a record that is still merged into this one keeps
    // the mark. So does any edit since the merge, which can have moved the text
    // to another field.
    if outside && undo["untrusted"] == false && !edited_since(&mut tx, account, from, into).await? {
        sqlx::query(
            "UPDATE extension_records SET untrusted = false WHERE id = $1 AND NOT EXISTS \
             (SELECT 1 FROM record_merges m JOIN extension_records r ON r.id = m.from_id \
             WHERE m.account_id = $2 AND m.record_type = $3 AND m.into_id = $1 \
             AND m.undone_at IS NULL AND r.untrusted)",
        )
        .bind(into)
        .bind(account)
        .bind(record_type)
        .execute(&mut *tx)
        .await?;
    }
    set_apart(&mut tx, account, &two, true).await?;
    changes.updated(record_type, from);
    changes.changed_fields(record_type, from, &["merged_into"]);
    commit(tx, changes, StatusCode::OK, undone).await
}

/// Whether `into` was edited after `from` was merged into it, by the change
/// log. Another merge or its Undo is no edit: it logs `merged_into` of the
/// record that it hides or shows in the same save. The log is kept for 90 days,
/// and without the merge's own row the answer is yes.
async fn edited_since(
    conn: &mut PgConnection,
    account: Uuid,
    from: Uuid,
    into: Uuid,
) -> Result<bool, sqlx::Error> {
    let merged: Option<i64> = sqlx::query_scalar(
        "SELECT max(id) FROM changes WHERE account_id = $1 AND record_id = $2 \
         AND 'merged_into' = ANY(fields)",
    )
    .bind(account)
    .bind(from)
    .fetch_one(&mut *conn)
    .await?;
    let Some(merged) = merged else {
        return Ok(true);
    };
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM changes c WHERE account_id = $1 AND record_id = $2 \
         AND id > $3 AND NOT EXISTS (SELECT 1 FROM changes m WHERE m.account_id = $1 \
         AND m.created_at = c.created_at AND 'merged_into' = ANY(m.fields)))",
    )
    .bind(account)
    .bind(into)
    .bind(merged)
    .fetch_one(conn)
    .await
}

/// Notes that two records are not the same, or takes that back.
async fn set_apart(
    conn: &mut PgConnection,
    account: Uuid,
    two: &Two,
    distinct: bool,
) -> Result<(), sqlx::Error> {
    let sql = if distinct {
        "INSERT INTO record_pairs (account_id, record_type, low_id, high_id, created_at) \
         VALUES ($1, $2, $3, $4, now() AT TIME ZONE 'UTC') ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM record_pairs WHERE account_id = $1 AND record_type = $2 AND low_id = $3 \
         AND high_id = $4"
    };
    sqlx::query(sql)
        .bind(account)
        .bind(two.record_type)
        .bind(two.ids.iter().min())
        .bind(two.ids.iter().max())
        .execute(conn)
        .await?;
    Ok(())
}

/// `PUT /merges/pairs`: whether the two records `ids` of `record_type` are
/// `distinct`, for everyone in the workspace. A merge takes it back.
async fn pair(
    ctx: Ctx<MergesController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    #[derive(Deserialize)]
    struct Sent {
        record_type: String,
        ids: [String; 2],
        distinct: bool,
    }
    own(&ctx)?;
    let sent: Sent = params.parse()?;
    let two = Two::new(&sent.record_type, &sent.ids[0], &sent.ids[1])?;
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let place = records_of(&ctx, &state, two.place(&mut tx, account).await?);
    if lock(&mut tx, account, two.record_type, &two.ids).await? != 2 {
        return Err(ApiError::not_found());
    }
    let gone = merged_into(&mut tx, account, two.record_type, &two.ids).await?;
    if let Some(last) = gone.values().next() {
        return Err(hidden(*last));
    }
    let [a, b] = two.ids;
    let a = read(&mut tx, account, &place, a).await?;
    if a.data["kind"] != read(&mut tx, account, &place, b).await?.data["kind"] {
        return Err(two_kinds());
    }
    set_apart(&mut tx, account, &two, sent.distinct).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "record_type": two.record_type,
        "ids": [two.ids.iter().min(), two.ids.iter().max()],
        "distinct": sent.distinct,
    })))
}
