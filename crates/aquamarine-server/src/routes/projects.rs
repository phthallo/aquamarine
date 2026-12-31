//! `/projects` (`Api::V1::ProjectsController`). Writes log changes; the
//! provider push Rails' `Synced` enqueues is not ported yet (see
//! docs/server-routes.md).
use aquamarine_core::api::projects::Project;
use aquamarine_core::identity;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::NaiveDateTime;
use chrono_tz::Tz;
use serde::Deserialize;
use serde_json::Value;
use sqlx::postgres::PgRow;
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

use super::client_ids;
use super::identity::{self as merges, PROJECT, PROJECT_SHOWN};
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
use crate::{ApiError, AppState, time};

pub struct ProjectsController;

impl Controller for ProjectsController {
    const PATH: &'static str = "projects";
    const READ: Rule = Rule::All(&["read:projects"]);
    const WRITE: Rule = Rule::All(&["write:projects"]);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/projects", get(index).post(create))
        .route("/projects/reorder", post(reorder))
        .route(
            "/projects/{id}",
            get(show).patch(update).put(update).delete(destroy),
        )
        .route("/projects/{id}/archive", post(archive))
        .route("/projects/{id}/restore", post(restore))
}

/// `Project::COLORS` (`Tag::COLORS`).
pub(crate) const COLORS: &[&str] = &["gray", "blue", "teal", "green", "amber", "rose", "violet"];

pub(crate) const COLUMNS: &str =
    "id, name, color, keyword, other_names, page_id, position, archived_at, updated_at";

/// SQL for the text that search reads besides a project's name.
pub(crate) const SEARCHED_NAMES: &str = "array_to_string(other_names, E'\\n')";

/// A project as stored, or as a request left it before validation.
#[derive(Clone, FromRow)]
pub(crate) struct Stored {
    pub(crate) id: Uuid,
    pub(crate) name: Option<String>,
    pub(crate) color: Option<String>,
    pub(crate) keyword: Option<String>,
    pub(crate) other_names: Vec<String>,
    pub(crate) page_id: Option<Uuid>,
    position: i32,
    pub(crate) archived_at: Option<NaiveDateTime>,
    pub(crate) updated_at: NaiveDateTime,
}

impl Stored {
    pub(crate) fn from(row: &PgRow) -> Result<Self, sqlx::Error> {
        Self::from_row(row)
    }

    fn same(&self, other: &Self) -> bool {
        (
            &self.name,
            &self.color,
            &self.keyword,
            &self.other_names,
            self.page_id,
            self.position,
            self.archived_at,
        ) == (
            &other.name,
            &other.color,
            &other.keyword,
            &other.other_names,
            other.page_id,
            other.position,
            other.archived_at,
        )
    }

    pub(crate) fn json(&self, zone: Tz) -> Project {
        Project {
            id: self.id.to_string(),
            name: self.name.clone().unwrap_or_default(),
            color: self.color.clone().unwrap_or_default(),
            keyword: self.keyword.clone(),
            other_names: self.other_names.clone(),
            page_id: self.page_id.map(|id| id.to_string()),
            position: self.position.into(),
            archived_at: self.archived_at.map(|at| time::json(at, zone)),
            updated_at: time::json(self.updated_at, zone),
        }
    }

    /// `Project`'s validations, in order. A keyword names one project of the
    /// workspace, archived ones included, so "#keyword" and a restore never
    /// meet two.
    async fn validate(&self, conn: &mut PgConnection, account_id: Uuid) -> Result<(), ApiError> {
        let taken: bool = match &self.keyword {
            Some(keyword) => {
                sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM projects WHERE account_id = $1 AND keyword = $2 AND id <> $3)",
                )
                .bind(account_id)
                .bind(keyword)
                .bind(self.id)
                .fetch_one(&mut *conn)
                .await?
            }
            None => false,
        };
        self.check(taken)
    }

    fn check(&self, keyword_taken: bool) -> Result<(), ApiError> {
        let mut errors = Vec::new();
        let name = self.name.as_deref().unwrap_or("");
        if params::blank(name) {
            errors.push("Name can't be blank".to_string());
        }
        if name.chars().count() > 80 {
            errors.push("Name is too long (maximum is 80 characters)".to_string());
        }
        if !self.color.as_deref().is_some_and(|c| COLORS.contains(&c)) {
            errors.push("Color is not included in the list".to_string());
        }
        if self
            .keyword
            .as_deref()
            .is_some_and(|k| k.chars().count() > 40)
        {
            errors.push("Keyword is too long (maximum is 40 characters)".to_string());
        }
        if self.other_names.len() > identity::MAX_OTHER_NAMES {
            errors.push(format!(
                "Other names are too many (maximum is {})",
                identity::MAX_OTHER_NAMES
            ));
        }
        if self.other_names.iter().any(|n| n.chars().count() > 80) {
            errors.push("Other names are too long (maximum is 80 characters)".to_string());
        }
        if keyword_taken {
            errors.push("Keyword has already been taken".to_string());
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(params::invalid(&errors))
        }
    }

    /// `project_params`: name, color, keyword (stripped, lowercased, nil
    /// when blank), other names and a page of this workspace.
    pub(crate) async fn assign(
        &mut self,
        params: &Params,
        conn: &mut PgConnection,
        account_id: Uuid,
    ) -> Result<(), ApiError> {
        let p: ProjectPatch = params.parse()?;
        p.name.set(&mut self.name);
        p.color.set(&mut self.color);
        if let Some(keyword) = p.keyword.sent() {
            self.keyword = params::filled(keyword).map(|k| params::strip(&k).to_lowercase());
        }
        if let Some(names) = p.other_names.sent() {
            self.other_names = names.unwrap_or_default();
        }
        let own = self.name.as_deref().unwrap_or_default();
        self.other_names = identity::clean_other_names(&self.other_names, own);
        if let Some(page) = p.page_id.sent() {
            self.page_id = match params::filled(page) {
                Some(id) => Some(page_of(conn, account_id, &Value::String(id)).await?),
                None => None,
            };
        }
        Ok(())
    }
}

/// What a project write may set.
#[derive(Deserialize, Default)]
#[serde(default)]
struct ProjectPatch {
    name: Patch<String>,
    color: Patch<String>,
    keyword: Patch<String>,
    other_names: Patch<Vec<String>>,
    page_id: Patch<String>,
}

/// The id of the workspace's page a parameter names (`account.pages.find`).
pub(crate) async fn page_of(
    conn: &mut PgConnection,
    account_id: Uuid,
    value: &Value,
) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(&params::to_s(value)).map_err(|_| ApiError::not_found())?;
    sqlx::query_scalar("SELECT id FROM pages WHERE account_id = $1 AND id = $2")
        .bind(account_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(ApiError::not_found)
}

/// `account.projects.find(id)`.
pub(crate) async fn find(
    conn: &mut PgConnection,
    account_id: Uuid,
    id: &str,
) -> Result<Stored, ApiError> {
    find_with(conn, account_id, id, "").await
}

/// `find` for a change: `save` writes every column back, so a merge or
/// another change waits instead of being overwritten with what was read here.
pub(crate) async fn find_for_update(
    conn: &mut PgConnection,
    account_id: Uuid,
    id: &str,
) -> Result<Stored, ApiError> {
    find_with(conn, account_id, id, " FOR NO KEY UPDATE").await
}

async fn find_with(
    conn: &mut PgConnection,
    account_id: Uuid,
    id: &str,
    lock: &str,
) -> Result<Stored, ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM projects WHERE account_id = $1 AND id = $2{lock}"
    ))
    .bind(account_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Stored::from(&row)?)
}

/// Saves `project` over `before`, touching `updated_at` only when something
/// changed, and logs the update either way, as `update!` does.
pub(crate) async fn save(
    conn: &mut PgConnection,
    changes: &mut Changes,
    before: &Stored,
    project: Stored,
) -> Result<Stored, ApiError> {
    merges::refuse_hidden(conn, changes.account(), PROJECT, project.id).await?;
    if project.keyword.is_some() && project.keyword != before.keyword {
        let account_id = sqlx::query_scalar("SELECT account_id FROM projects WHERE id = $1")
            .bind(project.id)
            .fetch_one(&mut *conn)
            .await?;
        project.validate(conn, account_id).await?;
    } else {
        project.check(false)?;
    }
    if project.archived_at.is_some() && before.archived_at.is_none() {
        super::tasks::refuse_checked_in(conn, changes, &[project.id]).await?;
    }
    if project.same(before) {
        changes.resaved("Project", project.id);
        return Ok(project);
    }
    write(conn, changes, before, project).await
}

/// The write of [`save`], without its checks.
pub(crate) async fn write(
    conn: &mut PgConnection,
    changes: &mut Changes,
    before: &Stored,
    project: Stored,
) -> Result<Stored, ApiError> {
    changes.updated("Project", project.id);
    let changed: Vec<&'static str> = [
        ("name", project.name != before.name),
        ("color", project.color != before.color),
        ("keyword", project.keyword != before.keyword),
        ("other_names", project.other_names != before.other_names),
        ("page_id", project.page_id != before.page_id),
        ("archived_at", project.archived_at != before.archived_at),
    ]
    .into_iter()
    .filter(|(_, changed)| *changed)
    .map(|(name, _)| name)
    .collect();
    changes.changed_fields("Project", project.id, &changed);
    let row = sqlx::query(&format!(
        "UPDATE projects SET name = $2, color = $3, keyword = $4, page_id = $5, position = $6, \
         archived_at = $7, updated_at = $8, other_names = $9 WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(project.id)
    .bind(&project.name)
    .bind(&project.color)
    .bind(&project.keyword)
    .bind(project.page_id)
    .bind(project.position)
    .bind(project.archived_at)
    .bind(time::now())
    .bind(&project.other_names)
    .fetch_one(&mut *conn)
    .await?;
    Ok(Stored::from(&row)?)
}

/// `GET /projects`: active projects; `archived=1` lists the archived ones
/// with them.
async fn index(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<Json<Vec<Project>>, ApiError> {
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct IndexParams {
        archived: Option<String>,
    }
    let p: IndexParams = params.parse()?;
    let filter = if params::filled(p.archived).is_some() {
        ""
    } else {
        "AND archived_at IS NULL"
    };
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM projects WHERE account_id = $1 {filter} AND {PROJECT_SHOWN} \
         ORDER BY position, created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let projects = rows
        .iter()
        .map(|row| Ok(Stored::from(row)?.json(ctx.zone)))
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(Json(projects))
}

async fn show(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Project>, ApiError> {
    let mut conn = state.pool.acquire().await?;
    Ok(Json(
        find(&mut conn, ctx.account.id, &id).await?.json(ctx.zone),
    ))
}

/// `POST /projects`: placed after every other project, archived ones too.
/// A repeat of a create with the same client `id` answers the project it
/// made with 200. `imported: true` says that an import makes it, so that it
/// starts no workflow.
async fn create(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let account = ctx.account.id;
    let id = client_ids::requested(&params)?;
    let mut tx = state.pool.begin().await?;
    if let Some(id) = id
        && client_ids::made(&mut tx, "projects", account, id).await?
    {
        let project = find(&mut tx, account, &id.to_string()).await?;
        return Ok((StatusCode::OK, Json(project.json(ctx.zone))));
    }
    let mut changes = Changes::new(account);
    if params.get("imported").and_then(params::boolean) == Some(true) {
        changes.by_import();
    }
    let id = id.unwrap_or_else(Uuid::new_v4);
    let project = build(&mut tx, &mut changes, account, id, &params).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok((StatusCode::CREATED, Json(project.json(ctx.zone))))
}

/// A project made from `params`, placed after every other project,
/// archived ones too.
pub(crate) async fn create_from(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    params: &Params,
) -> Result<Stored, ApiError> {
    build(conn, changes, account_id, Uuid::new_v4(), params).await
}

async fn build(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    id: Uuid,
    params: &Params,
) -> Result<Stored, ApiError> {
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM projects WHERE account_id = $1")
        .bind(account_id)
        .fetch_one(&mut *conn)
        .await?;
    let mut project = Stored {
        id,
        name: None,
        color: Some("blue".into()),
        keyword: None,
        other_names: Vec::new(),
        page_id: None,
        position: i32::try_from(count).unwrap_or(i32::MAX),
        archived_at: None,
        updated_at: time::now(),
    };
    project.assign(params, conn, account_id).await?;
    insert(conn, changes, account_id, &project).await
}

/// `create!`.
async fn insert(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    project: &Stored,
) -> Result<Stored, ApiError> {
    project.validate(conn, account_id).await?;
    let row = sqlx::query(&format!(
        "INSERT INTO projects (id, account_id, name, color, keyword, page_id, position, created_at, updated_at, other_names) \
         VALUES ($8, $1, $2, $3, $4, $5, $6, $7, $7, $9) RETURNING {COLUMNS}"
    ))
    .bind(account_id)
    .bind(&project.name)
    .bind(&project.color)
    .bind(&project.keyword)
    .bind(project.page_id)
    .bind(project.position)
    .bind(time::now())
    .bind(project.id)
    .bind(&project.other_names)
    .fetch_one(&mut *conn)
    .await?;
    let project = Stored::from(&row)?;
    changes.created("Project", project.id);
    Ok(project)
}

/// `account.projects.create!(name:, position:)` with the column defaults.
pub(crate) async fn create_named(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    name: &str,
    position: i32,
) -> Result<Uuid, ApiError> {
    let project = Stored {
        id: Uuid::new_v4(),
        name: Some(name.into()),
        color: Some("blue".into()),
        keyword: None,
        other_names: Vec::new(),
        page_id: None,
        position,
        archived_at: None,
        updated_at: time::now(),
    };
    insert(conn, changes, account_id, &project).await?;
    Ok(project.id)
}

/// `PATCH` and `PUT /projects/:id`.
async fn update(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<Project>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find_for_update(&mut tx, ctx.account.id, &id).await?;
    let mut project = before.clone();
    project.assign(&params, &mut tx, ctx.account.id).await?;
    let mut changes = Changes::new(ctx.account.id);
    let project = save(&mut tx, &mut changes, &before, project).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(project.json(ctx.zone)))
}

/// `DELETE /projects/:id`: its tasks stay, without a project.
async fn destroy(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let project = find(&mut tx, ctx.account.id, &id).await?;
    let mut changes = Changes::new(ctx.account.id);
    delete(&mut tx, &mut changes, project.id).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes a project and those merged into it; their tasks stay, without a
/// project.
pub(crate) async fn delete(
    conn: &mut PgConnection,
    changes: &mut Changes,
    id: Uuid,
) -> Result<(), ApiError> {
    let group = merges::group(conn, changes.account(), PROJECT, id).await?;
    if !changes.by_member() {
        sqlx::query("SELECT 1 FROM tasks WHERE project_id = ANY($1) ORDER BY id FOR UPDATE")
            .bind(&group)
            .execute(&mut *conn)
            .await?;
        super::tasks::refuse_checked_in(conn, changes, &group).await?;
    }
    let tasks: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE tasks SET project_id = NULL, updated_at = $2 WHERE id IN \
         (SELECT id FROM tasks WHERE project_id = ANY($1) ORDER BY id FOR UPDATE) RETURNING id",
    )
    .bind(&group)
    .bind(time::now())
    .fetch_all(&mut *conn)
    .await?;
    for task in tasks {
        changes.updated("Task", task);
    }
    merges::forget(conn, changes.account(), PROJECT, id, &group, None).await?;
    sqlx::query("DELETE FROM projects WHERE id = ANY($1)")
        .bind(&group)
        .execute(&mut *conn)
        .await?;
    for id in group {
        changes.deleted("Project", id);
    }
    Ok(())
}

async fn archive(
    ctx: Ctx<ProjectsController>,
    state: State<AppState>,
    id: Path<String>,
) -> Result<Json<Project>, ApiError> {
    set_archived(ctx, state, id, Some(time::now())).await
}

async fn restore(
    ctx: Ctx<ProjectsController>,
    state: State<AppState>,
    id: Path<String>,
) -> Result<Json<Project>, ApiError> {
    set_archived(ctx, state, id, None).await
}

async fn set_archived(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    archived_at: Option<NaiveDateTime>,
) -> Result<Json<Project>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let before = find_for_update(&mut tx, ctx.account.id, &id).await?;
    let mut project = before.clone();
    project.archived_at = archived_at;
    let mut changes = Changes::new(ctx.account.id);
    let project = save(&mut tx, &mut changes, &before, project).await?;
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(project.json(ctx.zone)))
}

/// `POST /projects/reorder`: `ids` in their new order; ids of other
/// workspaces are skipped.
async fn reorder(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    params: Params,
) -> Result<StatusCode, ApiError> {
    let ids = id_list(params.get("ids"));
    let uuids: Vec<Uuid> = ids
        .iter()
        .filter_map(|id| Uuid::parse_str(id).ok())
        .collect();
    let mut tx = state.pool.begin().await?;
    // On its own, as a query that waited for a merge wouldn't see it.
    sqlx::query(
        "SELECT 1 FROM projects WHERE account_id = $1 AND id = ANY($2) \
         ORDER BY id FOR NO KEY UPDATE",
    )
    .bind(ctx.account.id)
    .bind(&uuids)
    .execute(&mut *tx)
    .await?;
    let rows = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM projects WHERE account_id = $1 AND id = ANY($2) \
         AND {PROJECT_SHOWN}"
    ))
    .bind(ctx.account.id)
    .bind(&uuids)
    .fetch_all(&mut *tx)
    .await?;
    let mut changes = Changes::new(ctx.account.id);
    for row in &rows {
        let before = Stored::from(row)?;
        let Some(position) = ids.iter().position(|id| *id == before.id.to_string()) else {
            continue;
        };
        let mut project = before.clone();
        project.position = i32::try_from(position).unwrap_or(i32::MAX);
        save(&mut tx, &mut changes, &before, project).await?;
    }
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// `Array(params[:ids])` as strings: a lone id counts as a list of one.
pub(crate) fn id_list(value: Option<&Value>) -> Vec<String> {
    match value {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(items)) => items.iter().map(params::to_s).collect(),
        Some(other) => vec![params::to_s(other)],
    }
}
