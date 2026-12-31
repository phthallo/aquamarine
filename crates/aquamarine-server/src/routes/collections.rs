//! `/collections`: collections that members and agents make without an
//! extension's code (`aquamarine_core::own_collections`). Each is an install
//! with the id `own-<8 hex>`, so its records, tools, search and encryption are
//! those of an extension's collection. Any member may change one, as every
//! part of a change can be taken back.
//!
//! A change of the fields locks the install's row before it touches a record,
//! and a write of a record locks that row first too (`extension_records::hold`),
//! so each sees the fields as the other left them.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use aquamarine_core::own_collections::{COLLECTION, Kind, Shape, Step, own, stamp};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::extension_encryptions as encryptions;
use super::extension_records::{self, Records};
use super::extensions::{self, Install};
use super::sealed;
use crate::auth::{Controller, Ctx, Rule, reads_decrypted_notes};
use crate::changes::{COLLECTION as CHANGED, Changes};
use crate::params::{self, Params, Patch};
use crate::public_form::form;
use crate::queue::Failure;
use crate::webhooks::Events;
use crate::{ApiError, AppState, at_rest, encryption, time};

pub struct CollectionsController;

impl Controller for CollectionsController {
    const PATH: &'static str = "collections";
    // The broad scopes: a token for one collection's records changes no fields.
    const READ: Rule = Rule::All(&["read:extensions"]);
    const WRITE: Rule = Rule::All(&["write:extensions"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/collections", get(index).post(create))
        .route(
            "/collections/{id}",
            patch(update)
                .delete(destroy)
                // A change of a type carries every sealed record.
                .layer(DefaultBodyLimit::max(encryptions::MAX_BODY_BYTES)),
        )
        .route("/collections/{id}/restore", post(restore))
}

const MAX_COLLECTIONS: i64 = 20;
/// The most records one call makes.
const MAX_RECORDS: usize = 100;
/// How long a removed field's values and a deleted collection can come back.
const KEPT: chrono::TimeDelta = chrono::TimeDelta::days(30);
/// `changes.fields` of a change that took fields out of sight or put them back.
const SHOWN: &str = "shown";
/// The longest that a device takes to read a collection and seal it.
const SEALING: chrono::TimeDelta = chrono::TimeDelta::minutes(5);
/// The records of a change of fields that are in memory at once, of up to
/// 256 KB each.
const BATCH: usize = 200;

fn refused(message: String) -> ApiError {
    ApiError::unprocessable(message)
}

/// An extension's token reaches its own records only, whatever its scopes.
fn refuse_extensions(ctx: &Ctx<CollectionsController>) -> Result<(), ApiError> {
    if ctx.session.kind() == "extension" {
        return Err(ApiError::forbidden(
            "an extension's token can't use collections made without an extension",
        ));
    }
    Ok(())
}

async fn manager(
    conn: &mut PgConnection,
    ctx: &Ctx<CollectionsController>,
) -> Result<bool, ApiError> {
    let role = super::role(conn, ctx.user.id, ctx.account.id).await?;
    Ok(role.is_some_and(|role| role >= super::ADMIN))
}

fn json(install: &Install, ctx: &Ctx<CollectionsController>, manager: bool) -> Value {
    let declared = &install.declaration["collections"][COLLECTION];
    json!({
        "id": install.extension_id,
        "name": install.name,
        "singular": declared["listing"]["singular"],
        "icon": declared["listing"]["icon"],
        "listing": declared["listing"],
        "schema": declared["schema"],
        "order": declared["order"],
        "tools": install.declaration["tools"],
        "references": install.declaration["references"],
        "removed": declared["removed"],
        // Null when it is not end-to-end encrypted, 0 while it waits for a key.
        "key_version": install.key_version(COLLECTION),
        "can_delete": manager || install.made_by == Some(ctx.user.id),
    })
}

/// `GET /collections`, by name.
async fn index(
    ctx: Ctx<CollectionsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, ApiError> {
    refuse_extensions(&ctx)?;
    let mut conn = state.pool.acquire().await?;
    let manager = manager(&mut conn, &ctx).await?;
    let mut installs = extensions::all(&mut conn, ctx.account.id).await?;
    installs.retain(Install::own);
    installs.sort_by_cached_key(|install| install.name.to_lowercase());
    Ok(Json(
        installs
            .iter()
            .map(|install| json(install, &ctx, manager))
            .collect(),
    ))
}

#[derive(Deserialize)]
struct Field {
    name: String,
    r#type: String,
    #[serde(default)]
    due: bool,
}

#[derive(Deserialize)]
struct Made {
    name: String,
    singular: String,
    icon: Option<String>,
    fields: Vec<Field>,
    #[serde(default)]
    records: Vec<Vec<Value>>,
}

#[derive(Deserialize)]
struct Change {
    field: String,
    name: Option<String>,
    r#type: Option<String>,
    due: Option<bool>,
    /// The field it comes after; null is right after the first.
    #[serde(default)]
    after: Patch<String>,
}

/// What `PATCH /collections/:id` does, in the order of these fields but for
/// `add`, which comes after `change`. Each names one field, so that changes
/// of two devices at once both stay.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Ops {
    name: Option<String>,
    singular: Option<String>,
    icon: Option<String>,
    remove: Vec<String>,
    restore: Vec<String>,
    change: Vec<Change>,
    add: Vec<Field>,
    records: Vec<Vec<Value>>,
    /// Changes nothing, and answers what would no longer be seen.
    dry: bool,
    sealed: Option<Converted>,
}

/// The records of an end-to-end encrypted collection after a change of its
/// fields' types, which only a device that has the key can make.
#[derive(Deserialize)]
struct Converted {
    key_version: i64,
    /// The field that the values of each changed one are in now, in the order
    /// that [`apply`] changes them.
    into: Vec<String>,
    /// Every record, with the `updated_at` the device read.
    records: Vec<ConvertedRecord>,
}

#[derive(Deserialize)]
struct ConvertedRecord {
    id: Uuid,
    updated_at: String,
    /// Absent where nothing changed.
    ciphertext: Option<String>,
}

/// What a change of the fields takes out of sight.
#[derive(Default)]
struct Loses {
    values: usize,
    /// The first three records with one.
    titles: Vec<String>,
}

/// Before anything that counts the workspace's own collections. Not `FOR
/// UPDATE`, which would wait for every write that logs a change.
async fn lock_count(conn: &mut PgConnection, account: Uuid) -> Result<(), ApiError> {
    sqlx::query("SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE")
        .bind(account)
        .execute(&mut *conn)
        .await?;
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM extension_installs WHERE account_id = $1 \
         AND starts_with(extension_id, 'own-')",
    )
    .bind(account)
    .fetch_one(&mut *conn)
    .await?;
    if count >= MAX_COLLECTIONS {
        return Err(refused(format!(
            "This workspace has {MAX_COLLECTIONS} collections of its own already"
        )));
    }
    Ok(())
}

/// An id that no collection has or had here.
async fn new_id(conn: &mut PgConnection, account: Uuid) -> Result<String, ApiError> {
    loop {
        let random = Uuid::new_v4().simple().to_string();
        let id = format!("own-{}", &random[..8]);
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM extension_installs WHERE account_id = $1 AND extension_id = $2) \
             OR EXISTS (SELECT 1 FROM removed_collections WHERE account_id = $1 AND extension_id = $2)",
        )
        .bind(account)
        .bind(&id)
        .fetch_one(&mut *conn)
        .await?;
        if !taken {
            return Ok(id);
        }
    }
}

/// The checks that an extension's declaration passes too.
async fn check(
    conn: &mut PgConnection,
    account: Uuid,
    install: Option<Uuid>,
    id: &str,
    shape: &Shape,
) -> Result<Value, ApiError> {
    let declaration = shape.declaration();
    let name = Some(shape.name.as_str());
    let errors = extensions::validate(
        conn,
        account,
        install,
        id,
        name,
        Some(VERSION),
        &declaration,
    )
    .await?;
    if errors.is_empty() {
        Ok(declaration)
    } else {
        Err(params::invalid(&errors))
    }
}

const VERSION: &str = "1.0.0";

async fn add_records(
    conn: &mut PgConnection,
    ctx: &Ctx<CollectionsController>,
    state: &AppState,
    install: &Install,
    shape: &Shape,
    changes: &mut Changes,
    rows: &[Vec<Value>],
) -> Result<(), ApiError> {
    if rows.is_empty() {
        return Ok(());
    }
    if rows.len() > MAX_RECORDS {
        return Err(refused(format!(
            "One call can add at most {MAX_RECORDS} records"
        )));
    }
    let records = Records {
        account_id: ctx.account.id,
        zone: ctx.zone,
        install: install.clone(),
        collection: COLLECTION.into(),
        keys: None,
        at_rest: state.at_rest.clone(),
        merges: Arc::default(),
    };
    for (at, row) in rows.iter().enumerate() {
        let data = shape.row(row).map_err(refused)?;
        extension_records::create(conn, &records, changes, data, None)
            .await
            .map_err(|error| match error.body()["error"].as_str() {
                Some(why) if error.status() == StatusCode::UNPROCESSABLE_ENTITY => {
                    refused(format!("Record {}: {why}", at + 1))
                }
                _ => error,
            })?;
    }
    Ok(())
}

/// `POST /collections`, with up to 100 records, each a list of values in the
/// order of `fields`.
async fn create(
    ctx: Ctx<CollectionsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    refuse_extensions(&ctx)?;
    let sent: Made = params.parse()?;
    let mut shape = Shape::new(&sent.name, &sent.singular).map_err(refused)?;
    if let Some(icon) = &sent.icon {
        shape.draw(icon).map_err(refused)?;
    }
    if sent.fields.is_empty() {
        return Err(refused("A collection needs a field".into()));
    }
    for (at, field) in sent.fields.iter().enumerate() {
        let kind = Kind::parse(&field.r#type).map_err(refused)?;
        shape.add(&field.name, kind, field.due).map_err(refused)?;
        // `add` answers a field that is there, which would shift the values.
        if shape.order().len() != at + 1 {
            return Err(refused(format!(
                "{} already has {}",
                shape.name,
                field.name.trim()
            )));
        }
    }
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    lock_count(&mut tx, account).await?;
    let id = new_id(&mut tx, account).await?;
    let declaration = check(&mut tx, account, None, &id, &shape).await?;
    // End-to-end encrypted where the notes are. The server can't make a key,
    // so it takes no record until a device has.
    let waits = sealed::current_version(&mut tx, account, "pages")
        .await?
        .is_some();
    let encrypted = if waits {
        json!({ COLLECTION: 0 })
    } else {
        json!({})
    };
    let install = extensions::insert(
        &mut tx,
        account,
        (Uuid::new_v4(), &id, &shape.name),
        (&declaration, &encrypted),
        Some(ctx.user.id),
    )
    .await?;
    let mut changes = Changes::new(account);
    changes.created(CHANGED, install.id);
    if !waits {
        add_records(
            &mut tx,
            &ctx,
            &state,
            &install,
            &shape,
            &mut changes,
            &sent.records,
        )
        .await?;
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    let mut made = json(&install, &ctx, true);
    if waits && !sent.records.is_empty() {
        made["records_added"] = json!(0);
        made["note"] = json!(format!(
            "The records were not added. Notes are end-to-end encrypted here, so this collection is too. {}.",
            install.waiting()
        ));
    }
    Ok((StatusCode::CREATED, Json(made)))
}

/// The own collection `id`, its row locked against changes of its fields and
/// writes of its records.
async fn locked(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Install, ApiError> {
    if !own(id) {
        return Err(ApiError::not_found());
    }
    extensions::find_locked(conn, account, id, "FOR UPDATE")
        .await?
        .filter(Install::own)
        .ok_or_else(ApiError::not_found)
}

fn shape_of(install: &Install) -> Result<Shape, ApiError> {
    install.shape().ok_or_else(ApiError::internal)
}

/// `PATCH /collections/:id`. All of it is saved, or nothing.
async fn update(
    ctx: Ctx<CollectionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    refuse_extensions(&ctx)?;
    let ops: Ops = params.parse()?;
    match update_once(&ctx, &state, &id, &ops).await {
        Err(error) if error.deadlock() => {
            super::goal_keeper::again(update_once(&ctx, &state, &id, &ops).await)
        }
        done => done,
    }
}

async fn update_once(
    ctx: &Ctx<CollectionsController>,
    state: &AppState,
    id: &str,
    ops: &Ops,
) -> Result<Json<Value>, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let install = locked(&mut tx, account, id).await?;
    let before = shape_of(&install)?;
    let mut shape = before.clone();
    let steps = apply(&mut shape, ops).map_err(refused)?;
    let sealed = install.encrypted(COLLECTION);
    let writes = steps.iter().any(Step::writes);
    if !sealed
        && !ops.records.is_empty()
        && reads_decrypted_notes(&mut tx, &ctx.session, account).await?
    {
        return Err(ApiError::forbidden(format!(
            "notes are end-to-end encrypted, so {} must be encrypted before this token writes to it",
            install.name
        )));
    }
    if ops.dry && sealed {
        // Not 0: the server can't tell.
        return Ok(Json(
            json!({ "values": null, "titles": [], "encrypted": true }),
        ));
    }
    if sealed && writes {
        // One that waits for its key has no records.
        if !install.waits_for_key(COLLECTION) {
            let converted = ops.sealed.as_ref().ok_or_else(|| {
                refused(format!(
                    "{} is end-to-end encrypted, so only the app can change the type of a field with its values",
                    install.name
                ))
            })?;
            save_converted(&mut tx, account, &install, &steps, converted).await?;
        }
    } else if writes || ops.dry {
        let loses = run(&mut tx, state, account, &install, steps, !ops.dry).await?;
        if ops.dry {
            return Ok(Json(
                json!({ "values": loses.values, "titles": loses.titles }),
            ));
        }
    }
    let mut changes = Changes::new(account);
    let install = if shape == before {
        install
    } else {
        let declaration = check(&mut tx, account, Some(install.id), id, &shape).await?;
        changes.updated(CHANGED, install.id);
        if shape.removed() != before.removed() {
            changes.changed_fields(CHANGED, install.id, &[SHOWN]);
        }
        extensions::declare(&mut tx, install.id, &shape.name, &declaration).await?
    };
    add_records(
        &mut tx,
        ctx,
        state,
        &install,
        &shape,
        &mut changes,
        &ops.records,
    )
    .await?;
    let manager = manager(&mut tx, ctx).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    let gone: Vec<String> = shape
        .removed()
        .keys()
        .filter(|id| !before.removed().contains_key(*id))
        .cloned()
        .collect();
    // The change is saved, so it isn't answered as failed.
    if let Err(error) = forget_shown(&state.pool, account, (id, &install.name), &gone).await {
        tracing::error!(error = %error.body(), "earlier AI changes still show a removed field");
    }
    Ok(Json(json(&install, ctx, manager)))
}

/// Before a plain collection takes the records that a device sealed: refused
/// where a value came into sight or changed fields since the device can have
/// read them, as the records' `updated_at` doesn't tell and the server is about
/// to drop its own copy.
pub(crate) async fn refuse_just_changed(
    conn: &mut PgConnection,
    account: Uuid,
    install: &Install,
) -> Result<(), ApiError> {
    let changed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM changes WHERE account_id = $1 AND created_at > $2 \
         AND record_type = $3 AND record_id = $4 AND $5 = ANY(fields))",
    )
    .bind(account)
    .bind(time::now() - SEALING)
    .bind(CHANGED)
    .bind(install.id)
    .bind(SHOWN)
    .fetch_one(&mut *conn)
    .await?;
    if changed {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!(
                "The fields of {} changed a moment ago. Try again in {} minutes.",
                install.name,
                SEALING.num_minutes()
            ),
        ));
    }
    Ok(())
}

/// Changes `shape`, and answers what that does to the records, in order.
fn apply(shape: &mut Shape, ops: &Ops) -> Result<Vec<Step>, String> {
    let mut steps = Vec::new();
    if let Some(name) = &ops.name {
        shape.rename(name)?;
    }
    if let Some(singular) = &ops.singular {
        shape.call_one(singular)?;
    }
    if let Some(icon) = &ops.icon {
        shape.draw(icon)?;
    }
    let now = stamp(time::now());
    for id in &ops.remove {
        steps.extend(shape.remove(id, &now)?);
    }
    for id in &ops.restore {
        steps.extend(shape.restore(id, &now)?);
    }
    for change in &ops.change {
        shape.kind(&change.field)?;
        let mut id = change.field.clone();
        if let Some(kind) = &change.r#type
            && let Some((new, step)) = shape.retype(&id, Kind::parse(kind)?, &now)?
        {
            id = new;
            steps.push(step);
        }
        let id = &id;
        if let Some(name) = &change.name {
            shape.rename_field(id, name)?;
        }
        if let Some(due) = change.due {
            shape.set_due(id, due)?;
        }
        match &change.after {
            Patch::Keep => {}
            Patch::Clear => shape.place(id, None)?,
            Patch::Set(after) => shape.place(id, Some(after))?,
        }
    }
    for field in &ops.add {
        shape.add(&field.name, Kind::parse(&field.r#type)?, field.due)?;
    }
    Ok(steps)
}

/// Runs `steps` over every record of a collection that the server can read,
/// and with `save` keeps what they leave. The records' `updated_at` stays, or
/// all of them would come first in every list, and no change is logged for
/// each: the app reads the records again on the collection's own.
async fn run(
    conn: &mut PgConnection,
    state: &AppState,
    account: Uuid,
    install: &Install,
    steps: Vec<Step>,
    save: bool,
) -> Result<Loses, ApiError> {
    if steps.is_empty() {
        return Ok(Loses::default());
    }
    let names = people(conn, account, &state.at_rest).await?;
    if save {
        // The ids by which a published form names its fields.
        for step in &steps {
            let (from, to) = match step {
                Step::Hide { .. } => continue,
                Step::Convert { from, to } => (&from.0, &to.0),
                Step::Return { path, .. } => match (path.last(), path.first()) {
                    (Some(from), Some(to)) => (&from.0, &to.0),
                    _ => continue,
                },
            };
            sqlx::query(
                "UPDATE publications SET options = jsonb_set(options, '{fields}', \
                 (SELECT jsonb_agg(CASE WHEN field = to_jsonb($3::text) THEN to_jsonb($4::text) \
                 ELSE field END ORDER BY at) FROM jsonb_array_elements(options -> 'fields') \
                 WITH ORDINALITY list(field, at))) \
                 WHERE account_id = $1 AND kind = 'form' AND options ->> 'extension_id' = $2 \
                 AND options -> 'fields' ? $3",
            )
            .bind(account)
            .bind(&install.extension_id)
            .bind(from)
            .bind(to)
            .execute(&mut *conn)
            .await?;
        }
    }
    let mut loses = Loses::default();
    each_batch(
        conn,
        &state.at_rest,
        (account, &install.extension_id),
        save,
        |saved, data| {
            let mut unseen = 0;
            let renamed = |reference: &str, at: &str| {
                names
                    .get(reference)
                    .is_none_or(|(_, since)| since.as_str() > at)
            };
            let names = |reference: &str| Some(names.get(reference)?.0.clone());
            for step in &steps {
                unseen += usize::from(step.run(data, saved, &names, &renamed));
            }
            if unseen > 0 {
                loses.values += unseen;
                if loses.titles.len() < 3 {
                    let title = data.get("title").and_then(Value::as_str);
                    loses.titles.extend(title.map(str::to_string));
                }
            }
        },
    )
    .await?;
    Ok(loses)
}

/// Stores the records that a device converted for `steps`, or none: 409 when
/// one was saved, added or deleted since it read them, or when the fields
/// changed so that the values belong elsewhere. A record moves by a
/// millisecond, by which a device that merges into an earlier copy of it finds
/// out, and which leaves the order in every list as it was.
async fn save_converted(
    conn: &mut PgConnection,
    account: Uuid,
    install: &Install,
    steps: &[Step],
    converted: &Converted,
) -> Result<(), ApiError> {
    let into: Vec<&str> = steps.iter().filter_map(Step::into).collect();
    let sent: HashMap<Uuid, &ConvertedRecord> =
        converted.records.iter().map(|r| (r.id, r)).collect();
    let stored: Vec<(Uuid, NaiveDateTime)> = sqlx::query_as(
        "SELECT id, updated_at FROM extension_records WHERE account_id = $1 \
         AND extension_id = $2 AND collection = $3 ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(&install.extension_id)
    .bind(COLLECTION)
    .fetch_all(&mut *conn)
    .await?;
    let read = |(id, at): &(Uuid, NaiveDateTime)| {
        sent.get(id).is_some_and(|record| {
            encryptions::parse_millis(&record.updated_at) == Some(at.and_utc().timestamp_millis())
        })
    };
    if into != converted.into || stored.len() != sent.len() || !stored.iter().all(read) {
        return Err(encryptions::conflict());
    }
    let (mut ids, mut texts) = (Vec::new(), Vec::new());
    for record in &converted.records {
        let Some(ciphertext) = &record.ciphertext else {
            continue;
        };
        let version = converted.key_version;
        if let Some(problem) =
            extension_records::ciphertext_problems((install, COLLECTION), ciphertext, version)
        {
            return Err(refused(problem));
        }
        ids.push(record.id);
        texts.push(ciphertext.as_str());
    }
    sqlx::query(
        "UPDATE extension_records r SET data = NULL, ciphertext = x.ciphertext, \
         updated_at = r.updated_at + interval '1 millisecond' \
         FROM unnest($1::uuid[], $2::text[]) x(id, ciphertext) WHERE r.id = x.id",
    )
    .bind(&ids)
    .bind(&texts)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Gives `change` the data of each record in a plain own collection, with the
/// time it was last saved as [`stamp`] writes it, and with `save` stores what
/// it changed. The caller holds the collection's row, so no other write of
/// these records is under way.
async fn each_batch(
    conn: &mut PgConnection,
    at_rest: &at_rest::Key,
    (account, id): (Uuid, &str),
    save: bool,
    mut change: impl FnMut(&str, &mut Map<String, Value>),
) -> Result<(), ApiError> {
    let ids: Vec<Uuid> = sqlx::query_scalar(&format!(
        "SELECT id FROM extension_records WHERE account_id = $1 AND extension_id = $2 \
         AND COALESCE(ciphertext, '') = '' ORDER BY id{}",
        if save { " FOR UPDATE" } else { "" }
    ))
    .bind(account)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for ids in ids.chunks(BATCH) {
        let rows: Vec<(Uuid, Option<String>, NaiveDateTime)> =
            sqlx::query_as("SELECT id, data, updated_at FROM extension_records WHERE id = ANY($1)")
                .bind(ids)
                .fetch_all(&mut *conn)
                .await?;
        let key = at_rest.clone();
        // Decrypting and encrypting would hold up other requests here.
        let clear = tokio::task::spawn_blocking(move || {
            rows.into_iter()
                .map(|(id, data, saved)| {
                    let clear = key.decrypt(&data.unwrap_or_default());
                    let data = clear
                        .ok()
                        .and_then(|clear| serde_json::from_str(&clear).ok());
                    if data.is_none() {
                        tracing::error!(record = %id, "extension record data does not decrypt");
                    }
                    Some((id, saved, data?))
                })
                .collect::<Option<Vec<(Uuid, NaiveDateTime, Map<String, Value>)>>>()
        });
        // Rather nothing changed than a record left out.
        let clear = clear.await.ok().flatten().ok_or_else(ApiError::internal)?;
        let mut changed = Vec::new();
        for (id, saved, before) in clear {
            let mut data = before.clone();
            change(&stamp(saved), &mut data);
            if data != before {
                changed.push((id, data));
            }
        }
        if !save || changed.is_empty() {
            continue;
        }
        let key = at_rest.clone();
        let sealed = tokio::task::spawn_blocking(move || {
            changed
                .into_iter()
                .map(|(id, data)| (id, key.encrypt(&Value::Object(data).to_string())))
                .unzip::<_, _, Vec<Uuid>, Vec<String>>()
        });
        let (ids, data) = sealed.await.map_err(|_| ApiError::internal())?;
        sqlx::query(
            "UPDATE extension_records r SET data = x.data \
             FROM unnest($1::uuid[], $2::text[]) x(id, data) WHERE r.id = x.id",
        )
        .bind(&ids)
        .bind(&data)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// What each person is called, by the reference that a field holds, and when
/// that may last have changed, as [`stamp`] writes it. Nobody, where People is
/// end-to-end encrypted or not installed.
pub(crate) async fn people(
    conn: &mut PgConnection,
    account: Uuid,
    at_rest: &at_rest::Key,
) -> Result<HashMap<String, (String, String)>, ApiError> {
    const PEOPLE: &str = "people";
    let install = extensions::find(conn, account, PEOPLE).await?;
    let Some(install) = install.filter(|i| i.collection(PEOPLE) && !i.encrypted(PEOPLE)) else {
        return Ok(HashMap::new());
    };
    let merges = super::identity::standing(conn, account).await?;
    let records = Records {
        account_id: account,
        zone: chrono_tz::UTC,
        install,
        collection: PEOPLE.into(),
        keys: None,
        at_rest: at_rest.clone(),
        merges: Arc::default(),
    };
    let named = extension_records::scan(conn, &records, None, None, |person| {
        let name = person.data["name"].as_str()?.to_string();
        Some((person.id.to_string(), name, stamp(person.updated_at)))
    })
    .await?;
    let mut names = HashMap::new();
    let now = stamp(time::now());
    for (id, name, saved) in named {
        // A field can still hold the reference of a person merged into this
        // one, who had a name of their own until then.
        for from in merges.group(&id) {
            let since = if from == id { &saved } else { &now };
            names.insert(format!("{PEOPLE}/{from}"), (name.clone(), since.clone()));
        }
    }
    Ok(names)
}

/// The job, once a day: what was removed 30 days ago goes for good. A field's
/// values go from the records, from deleted collections and from what the AI's
/// earlier changes kept, and a deleted collection goes with its records.
pub(crate) async fn clean_up(pool: &PgPool) -> Result<(), Failure> {
    let before = time::now() - KEPT;
    let mut failed = None;
    let gone: Vec<(Uuid, String, String)> = sqlx::query_as(
        "SELECT account_id, extension_id, name FROM removed_collections WHERE removed_at < $1",
    )
    .bind(before)
    .fetch_all(pool)
    .await?;
    for (account, id, name) in gone {
        let collection = (account, id.as_str(), name.as_str());
        let done = match forget_kept(pool, collection, None).await {
            Ok(()) => delete_for_good(pool, (account, &id), before).await,
            failed => failed,
        };
        failed = done.err().or(failed);
    }
    for table in ["extension_installs", "removed_collections"] {
        let kept: Vec<(Uuid, String, String, Value)> = sqlx::query_as(&format!(
            "SELECT account_id, extension_id, name, declaration FROM {table} \
             WHERE starts_with(extension_id, 'own-') \
             AND declaration #> '{{collections,records,removed}}' <> '{{}}'::jsonb"
        ))
        .fetch_all(pool)
        .await?;
        for (account, id, name, declaration) in kept {
            let fields = Shape::of(&name, &declaration)
                .map(|shape| shape.removed_before(Some(&stamp(before))))
                .unwrap_or_default();
            if fields.is_empty() {
                continue;
            }
            let collection = (account, id.as_str(), name.as_str());
            // Not in the transaction, for the reason that `forget_shown` has,
            // and first, so that the job does it again if it stops halfway.
            let done = match forget_kept(pool, collection, Some(&fields)).await {
                Ok(()) => forget_fields(pool, table, collection, before).await,
                failed => failed,
            };
            failed = done.err().or(failed);
        }
    }
    // The other collections are done even so, and the job runs again.
    failed.map_or(Ok(()), |error| Err(Failure::from(error)))
}

async fn forget_fields(
    pool: &PgPool,
    table: &str,
    (account, id, name): (Uuid, &str, &str),
    before: NaiveDateTime,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    let row: Option<(Uuid, Value, Value)> = sqlx::query_as(&format!(
        "SELECT id, declaration, encrypted_collections FROM {table} \
         WHERE account_id = $1 AND extension_id = $2 FOR UPDATE"
    ))
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    // Put back, or deleted, since it was listed.
    let Some((row, declaration, encrypted)) = row else {
        return Ok(());
    };
    let mut shape = Shape::of(name, &declaration).ok_or_else(ApiError::internal)?;
    let fields = shape.removed_before(Some(&stamp(before)));
    if fields.is_empty() {
        return Ok(());
    }
    // The server can't take a field out of a sealed record. A device keeps it
    // there until the field is forgotten here, and the record's next save after
    // that leaves it out (`Shape::settle`).
    if encrypted.get(COLLECTION).is_none() {
        each_batch(
            &mut tx,
            encryption::key()?,
            (account, id),
            true,
            |_, data| {
                data.retain(|field, _| !fields.contains(field));
            },
        )
        .await?;
    }
    shape.forget(&fields);
    sqlx::query(&format!(
        "UPDATE {table} SET declaration = $2 WHERE id = $1"
    ))
    .bind(row)
    .bind(shape.declaration())
    .execute(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    if table == "extension_installs" {
        changes.updated(CHANGED, row);
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(pool);
    Ok(())
}

async fn delete_for_good(
    pool: &PgPool,
    (account, id): (Uuid, &str),
    before: NaiveDateTime,
) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    let gone = sqlx::query(
        "DELETE FROM removed_collections WHERE account_id = $1 AND extension_id = $2 \
         AND removed_at < $3",
    )
    .bind(account)
    .bind(id)
    .bind(before)
    .execute(&mut *tx)
    .await?;
    // Put back since it was listed.
    if gone.rows_affected() == 0 {
        return Ok(());
    }
    for sql in [
        "DELETE FROM taggings WHERE taggable_type = 'ExtensionRecord' AND taggable_id IN \
         (SELECT id FROM extension_records WHERE account_id = $1 AND extension_id = $2)",
        "DELETE FROM extension_records WHERE account_id = $1 AND extension_id = $2",
        "DELETE FROM collection_keys WHERE account_id = $1 AND extension_id = $2",
        "UPDATE changes SET title = NULL WHERE account_id = $1 AND extension_id = $2 \
         AND title IS NOT NULL",
    ] {
        sqlx::query(sql)
            .bind(account)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Takes the values of `fields`, or with `None` all that the collection held,
/// out of the AI's earlier changes to it, their Undo included, and out of what
/// finished runs were told. The answers themselves stay as they were given.
async fn forget_kept(
    pool: &PgPool,
    (account, id, name): (Uuid, &str, &str),
    fields: Option<&[String]>,
) -> Result<(), ApiError> {
    let tools = tools_of(id);
    if let Some(fields) = fields {
        forget_shown(pool, account, (id, name), fields).await?;
        // An Undo that is still offered stays, without these fields.
        sqlx::query(
            "UPDATE ai_actions SET arguments = arguments - $3::text[], \
             undo = CASE WHEN applied_at > $4 THEN \
             (undo #- '{hidden}' #- '{payload}') || jsonb_strip_nulls(jsonb_build_object( \
             'payload', (undo -> 'payload') - $3::text[], 'hidden', (undo -> 'hidden') - $3::text[])) \
             END WHERE account_id = $1 AND starts_with(tool, $2) \
             AND jsonb_typeof(arguments) = 'object' \
             AND (arguments ?| $3::text[] OR undo -> 'payload' ?| $3::text[] \
             OR undo -> 'hidden' ?| $3::text[])",
        )
        .bind(account)
        .bind(&tools)
        .bind(fields)
        .bind(time::now() - super::ai::actions::UNDO_KEPT)
        .execute(pool)
        .await?;
    } else {
        sqlx::query(
            "UPDATE ai_actions SET arguments = '{}', result = NULL, undo = NULL, \
             summary = $3 || replace(substr(tool, length($2) + 1), '_', ' ') \
             WHERE account_id = $1 AND starts_with(tool, $2)",
        )
        .bind(account)
        .bind(&tools)
        .bind(format!("{name}: "))
        .execute(pool)
        .await?;
    }
    let mut conn = pool.acquire().await?;
    super::ai::corrections::forget_collection(&mut conn, account, (id, COLLECTION)).await?;
    sqlx::query(&format!(
        "UPDATE ai_runs SET {} WHERE account_id = $1 AND status <> 'running' \
         AND (transcript::text LIKE $2 OR question::text LIKE $2)",
        super::extension_encryptions::UNTOLD
    ))
    .bind(account)
    // By a tool, or by a record it was shown, which names the id itself: `_`
    // stands for the dash of that too.
    .bind(format!("%{}%", id.replace('-', "_")))
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Takes the values of removed `fields` out of what the AI's earlier changes
/// to the collection show. Undo still has them. Run once the change has
/// committed, never inside its transaction: Undo locks the action's row and
/// then the install's, the other order.
async fn forget_shown(
    pool: &PgPool,
    account: Uuid,
    (id, name): (&str, &str),
    fields: &[String],
) -> Result<(), ApiError> {
    if fields.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE ai_actions SET arguments = arguments - $3::text[], \
         result = CASE WHEN jsonb_typeof(result -> 'data') = 'object' \
         THEN jsonb_set(result, '{data}', (result -> 'data') - $3::text[]) ELSE result END, \
         summary = CASE WHEN tool = $2 || 'update' AND arguments ?| $3::text[] \
         THEN $4 ELSE summary END \
         WHERE account_id = $1 AND starts_with(tool, $2) AND status <> 'proposed' \
         AND jsonb_typeof(arguments) = 'object' \
         AND (arguments ?| $3::text[] OR result -> 'data' ?| $3::text[])",
    )
    .bind(account)
    .bind(tools_of(id))
    .bind(fields)
    .bind(format!("{name}: update"))
    .execute(pool)
    .await?;
    // What a member refused of the AI's changes has the values too.
    sqlx::query(
        "DELETE FROM suggestion_decisions WHERE account_id = $1 AND data ->> 'of' = $2 \
         AND data -> 'fields' ?| $3::text[]",
    )
    .bind(account)
    .bind(format!("{id}/{COLLECTION}"))
    .bind(fields)
    .execute(pool)
    .await?;
    Ok(())
}

/// What the names of the collection's tools start with.
fn tools_of(id: &str) -> String {
    format!("{}_", id.replace('-', "_"))
}

/// `DELETE /collections/:id`, by who made it, an admin or the owner. The
/// records stay for `restore`, and nothing shows them.
async fn destroy(
    ctx: Ctx<CollectionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    refuse_extensions(&ctx)?;
    match destroy_once(&ctx, &state, &id).await {
        Err(error) if error.deadlock() => {
            super::goal_keeper::again(destroy_once(&ctx, &state, &id).await)
        }
        done => done,
    }
}

async fn destroy_once(
    ctx: &Ctx<CollectionsController>,
    state: &AppState,
    id: &str,
) -> Result<StatusCode, ApiError> {
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let install = locked(&mut tx, account, id).await?;
    if install.made_by != Some(ctx.user.id) && !manager(&mut tx, ctx).await? {
        return Err(ApiError::forbidden(format!(
            "Only who made {} or a workspace admin can delete it.",
            install.name
        )));
    }
    let closed = form::closed_over(&mut tx, account, id).await?;
    sqlx::query(
        "WITH gone AS (DELETE FROM extension_installs WHERE id = $1 RETURNING *) \
         INSERT INTO removed_collections (id, account_id, extension_id, name, declaration, \
         encrypted_collections, made_by, removed_by, removed_at) \
         SELECT id, account_id, extension_id, name, declaration, encrypted_collections, made_by, \
         $2, $3 FROM gone",
    )
    .bind(install.id)
    .bind(ctx.user.id)
    .bind(time::now())
    .execute(&mut *tx)
    .await?;
    let mut changes = Changes::new(account);
    changes.deleted(CHANGED, install.id);
    let events = settle_reach(&mut tx, state, id, &closed, changes).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// What else follows from a collection that comes or goes: forms close or
/// open, and workflows that can run in either place choose again.
async fn settle_reach(
    conn: &mut PgConnection,
    state: &AppState,
    id: &str,
    closed: &HashSet<Uuid>,
    mut changes: Changes,
) -> Result<Events, ApiError> {
    let account = changes.account();
    form::note_closed(conn, account, id, closed, &mut changes).await?;
    super::workflows::resolve_auto(conn, &state.pool, account).await?;
    Ok(changes.save(conn).await?)
}

/// `POST /collections/:id/restore`: puts a deleted collection back with its
/// records, for who may delete it. One that is there is answered as it is.
async fn restore(
    ctx: Ctx<CollectionsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    refuse_extensions(&ctx)?;
    if !own(&id) {
        return Err(ApiError::not_found());
    }
    let account = ctx.account.id;
    let mut tx = state.pool.begin().await?;
    let manager = manager(&mut tx, &ctx).await?;
    // Locked against another restore and the job that deletes it for good.
    let gone: Option<(Uuid, String, Value, Value, Option<Uuid>)> = sqlx::query_as(
        "DELETE FROM removed_collections WHERE account_id = $1 AND extension_id = $2 \
         RETURNING id, name, declaration, encrypted_collections, made_by",
    )
    .bind(account)
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((row, name, declaration, encrypted, made_by)) = gone else {
        let install = extensions::find(&mut tx, account, &id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        return Ok(Json(json(&install, &ctx, manager)));
    };
    if made_by != Some(ctx.user.id) && !manager {
        return Err(ApiError::forbidden(format!(
            "Only who made {name} or a workspace admin can put it back."
        )));
    }
    lock_count(&mut tx, account).await?;
    let closed = form::closed_over(&mut tx, account, &id).await?;
    let install = extensions::insert(
        &mut tx,
        account,
        (row, &id, &name),
        (&declaration, &encrypted),
        made_by,
    )
    .await?;
    let mut changes = Changes::new(account);
    changes.created(CHANGED, install.id);
    let events = settle_reach(&mut tx, &state, &id, &closed, changes).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(json(&install, &ctx, manager)))
}
