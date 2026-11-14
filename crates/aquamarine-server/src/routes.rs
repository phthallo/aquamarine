//! The routes ported so far; docs/server-routes.md lists the rest.
use std::collections::HashMap;

use aquamarine_core::api::AccountRef;
use aquamarine_core::api::projects::Project;
use aquamarine_core::api::workspace::{Account, Me, User};
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use chrono::NaiveDateTime;
use serde_json::{Map, Value};
use sqlx::Row;

use crate::auth::{Controller, Ctx, Rule};
use crate::{ApiError, AppState, preferences, time};

/// Rails' `/up`: the process answers.
pub async fn health() -> StatusCode {
    StatusCode::OK
}

pub async fn not_found() -> ApiError {
    ApiError::not_found()
}

pub struct MeController;

impl Controller for MeController {
    const PATH: &'static str = "me";
    const READ: Rule = Rule::All(&["read:workspace"]);
    const WRITE: Rule = Rule::All(&["write:settings"]);
}

/// `GET /me`.
pub async fn me(
    ctx: Ctx<MeController>,
    State(state): State<AppState>,
) -> Result<Json<Me>, ApiError> {
    let accounts = sqlx::query(
        "SELECT a.id, a.name FROM accounts a JOIN memberships m ON m.account_id = a.id \
         WHERE m.user_id = $1 ORDER BY m.created_at, a.id",
    )
    .bind(ctx.user.id)
    .fetch_all(&state.pool)
    .await?
    .iter()
    .map(|row| {
        Ok(AccountRef {
            id: row.try_get::<uuid::Uuid, _>("id")?.to_string(),
            name: row.try_get("name")?,
        })
    })
    .collect::<Result<Vec<_>, sqlx::Error>>()?;
    let cursor: Option<i64> =
        sqlx::query_scalar("SELECT max(id) FROM changes WHERE account_id = $1")
            .bind(ctx.account.id)
            .fetch_one(&state.pool)
            .await?;
    // Gray is the default, so only the tags given a colour are listed.
    let mut tag_colors = Map::new();
    if ctx.session.allows("read:tags") {
        let rows =
            sqlx::query("SELECT name, color FROM tags WHERE account_id = $1 AND color <> 'gray'")
                .bind(ctx.account.id)
                .fetch_all(&state.pool)
                .await?;
        for row in rows {
            tag_colors.insert(row.try_get("name")?, Value::String(row.try_get("color")?));
        }
    }
    Ok(Json(Me {
        user: User {
            id: ctx.user.id.to_string(),
            name: ctx.user.name,
            email_address: ctx.email_address,
            ai_enabled: ctx.user.ai_enabled,
        },
        account: Account {
            id: ctx.account.id.to_string(),
            name: ctx.account.name,
            onboarded: ctx.account.onboarded_at.is_some(),
            preferences: preferences::all(&ctx.account.preferences),
        },
        accounts,
        cursor: cursor.unwrap_or(0),
        tag_colors,
    }))
}

pub struct ProjectsController;

impl Controller for ProjectsController {
    const PATH: &'static str = "projects";
    const READ: Rule = Rule::All(&["read:projects"]);
    const WRITE: Rule = Rule::All(&["write:projects"]);
}

/// `GET /projects`: active projects; `archived=1` lists the archived ones
/// with them.
pub async fn projects(
    ctx: Ctx<ProjectsController>,
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Vec<Project>>, ApiError> {
    let archived = params.get("archived").is_some_and(|v| !v.trim().is_empty());
    let filter = if archived {
        ""
    } else {
        "AND archived_at IS NULL"
    };
    let rows = sqlx::query(&format!(
        "SELECT id, name, color, keyword, page_id, position, archived_at, updated_at FROM projects \
         WHERE account_id = $1 {filter} ORDER BY position, created_at"
    ))
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    let projects = rows
        .iter()
        .map(|row| {
            Ok(Project {
                id: row.try_get::<uuid::Uuid, _>("id")?.to_string(),
                name: row.try_get("name")?,
                color: row.try_get("color")?,
                keyword: row.try_get("keyword")?,
                page_id: row
                    .try_get::<Option<uuid::Uuid>, _>("page_id")?
                    .map(|id| id.to_string()),
                position: row.try_get::<i32, _>("position")?.into(),
                archived_at: row
                    .try_get::<Option<NaiveDateTime>, _>("archived_at")?
                    .map(|at| time::json(at, ctx.zone)),
                updated_at: time::json(row.try_get("updated_at")?, ctx.zone),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
    Ok(Json(projects))
}
