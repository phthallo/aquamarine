//! `/collections`: collections that members and agents make without an
//! extension's code (`aquamarine_core::own_collections`). Each is an install
//! with the id `own-<8 hex>`, so its records, tools, search and encryption are
//! those of an extension's collection. Any member may change one, as every
//! part of a change can be taken back.
//!
//! A change of the fields locks the install's row before it touches a record,
//! and a write of a record locks that row first too (`extension_records::hold`),
//! so each sees the fields as the other left them.
use std::sync::Arc;

use aquamarine_core::own_collections::{COLLECTION, Kind, Shape, own};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::extension_records::{self, Records};
use super::extensions::{self, Install};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::{COLLECTION as CHANGED, Changes};
use crate::params::{self, Params, Patch};
use crate::public_form::form;
use crate::webhooks::Events;
use crate::{ApiError, AppState, time};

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
        .route("/collections/{id}", patch(update).delete(destroy))
        .route("/collections/{id}/restore", post(restore))
}

const MAX_COLLECTIONS: i64 = 20;
/// The most records one call makes.
const MAX_RECORDS: usize = 100;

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
    // Plain, as an extension's new collection is.
    let encrypted = json!({});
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
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(json(&install, &ctx, true))))
}

/// The own collection `id`, its row locked against changes of its fields and
/// writes of its records.
async fn locked(conn: &mut PgConnection, account: Uuid, id: &str) -> Result<Install, ApiError> {
    if !own(id) {
        return Err(ApiError::not_found());
    }
    extensions::find_locked(conn, account, id, "FOR UPDATE")
        .await?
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
    apply(&mut shape, ops).map_err(refused)?;
    let mut changes = Changes::new(account);
    let install = if shape == before {
        install
    } else {
        let declaration = check(&mut tx, account, Some(install.id), id, &shape).await?;
        changes.updated(CHANGED, install.id);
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
    if let Err(error) = forget_shown(&state.pool, account, &install, &gone).await {
        tracing::error!(error = %error.body(), "earlier AI changes still show a removed field");
    }
    Ok(Json(json(&install, ctx, manager)))
}

fn apply(shape: &mut Shape, ops: &Ops) -> Result<(), String> {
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
        shape.remove(id, &now)?;
    }
    for id in &ops.restore {
        shape.restore(id)?;
    }
    for change in &ops.change {
        let id = &change.field;
        let was = shape.kind(id)?;
        if let Some(kind) = &change.r#type
            && Kind::parse(kind)? != was
        {
            return Err(format!(
                "The type of {} can't be changed",
                shape.field_name(id)
            ));
        }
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
    Ok(())
}

/// A time as a declaration keeps it. Texts of this form sort by time.
fn stamp(at: NaiveDateTime) -> String {
    at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Takes the values of removed `fields` out of what the AI's earlier changes
/// to the collection show. Undo still has them. Run once the change has
/// committed, never inside its transaction: Undo locks the action's row and
/// then the install's, the other order.
async fn forget_shown(
    pool: &PgPool,
    account: Uuid,
    install: &Install,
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
    .bind(tools_of(&install.extension_id))
    .bind(fields)
    .bind(format!("{}: update", install.name))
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
    closed: &std::collections::HashSet<Uuid>,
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
