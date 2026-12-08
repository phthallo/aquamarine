//! `/settings/tags` (`Api::V1::Settings::TagsController`): every tag with
//! how many records use it, renamed, recoloured or deleted.
use aquamarine_core::api::settings::TagUse;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::pages::{like_escape, text};
use super::projects::COLORS;
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params};
use crate::{ApiError, AppState, time};

pub struct TagsController;

impl Controller for TagsController {
    const PATH: &'static str = "settings/tags";
    const READ: Rule = Rule::All(&["read:tags"]);
    const WRITE: Rule = Rule::All(&["write:tags"]);
}

pub fn router() -> Router<AppState> {
    Router::new().route("/settings/tags", get(index)).route(
        "/settings/tags/{id}",
        patch(update).put(update).delete(destroy),
    )
}

async fn find(
    conn: &mut PgConnection,
    account: Uuid,
    id: &str,
) -> Result<(Uuid, TagUse), ApiError> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let row = sqlx::query(
        "SELECT t.id, t.name, t.color, (SELECT COUNT(*) FROM taggings g WHERE g.tag_id = t.id) AS uses \
         FROM tags t WHERE t.account_id = $1 AND t.id = $2",
    )
    .bind(account)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok((id, tag(&row)?))
}

fn tag(row: &sqlx::postgres::PgRow) -> Result<TagUse, sqlx::Error> {
    Ok(TagUse {
        id: row.try_get::<Uuid, _>("id")?.to_string(),
        name: row.try_get("name")?,
        color: row.try_get("color")?,
        uses: row.try_get("uses")?,
    })
}

async fn index(
    ctx: Ctx<TagsController>,
    State(state): State<AppState>,
) -> Result<Json<Vec<TagUse>>, ApiError> {
    let rows = sqlx::query(
        "SELECT t.id, t.name, t.color, COUNT(g.id) AS uses FROM tags t \
         LEFT JOIN taggings g ON g.tag_id = t.id WHERE t.account_id = $1 \
         GROUP BY t.id ORDER BY t.name",
    )
    .bind(ctx.account.id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.iter().map(tag).collect::<Result<_, _>>()?))
}

/// `PATCH` and `PUT /settings/tags/:id`: `name` and `color`.
async fn update(
    ctx: Ctx<TagsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<TagUse>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (tag_id, before) = find(&mut tx, ctx.account.id, &id).await?;
    // `normalizes :name` skips nil.
    let name = match params.scalar("name") {
        Some(value) => {
            params::string(value).map(|name| params::strip(&name).to_lowercase().replace(' ', "-"))
        }
        None => Some(before.name.clone()),
    };
    let color = match params.scalar("color") {
        Some(value) => params::string(value),
        None => Some(before.color.clone()),
    };
    let mut errors = Vec::new();
    match &name {
        None => errors.push("Name can't be blank".to_string()),
        Some(name) => {
            if params::blank(name) {
                errors.push("Name can't be blank".to_string());
            }
            if name.chars().count() > 40 {
                errors.push("Name is too long (maximum is 40 characters)".to_string());
            }
            let taken: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM tags WHERE account_id = $1 AND lower(name) = lower($2) \
                 AND id <> $3)",
            )
            .bind(ctx.account.id)
            .bind(name)
            .bind(tag_id)
            .fetch_one(&mut *tx)
            .await?;
            if taken {
                errors.push("Name has already been taken".to_string());
            }
        }
    }
    if !color.as_deref().is_some_and(|c| COLORS.contains(&c)) {
        errors.push("Color is not included in the list".to_string());
    }
    if !errors.is_empty() {
        return Err(params::invalid(&errors));
    }
    let (name, color) = (name.unwrap_or_default(), color.unwrap_or_default());
    if name != before.name || color != before.color {
        sqlx::query("UPDATE tags SET name = $2, color = $3, updated_at = $4 WHERE id = $1")
            .bind(tag_id)
            .bind(&name)
            .bind(&color)
            .bind(time::now())
            .execute(&mut *tx)
            .await?;
    }
    let mut changes = Changes::new(ctx.account.id);
    if name != before.name {
        retag(
            &mut tx,
            &mut changes,
            ctx.account.id,
            &before.name,
            Some(&name),
        )
        .await?;
    }
    changes.updated("Tag", tag_id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(Json(TagUse {
        name,
        color,
        ..before
    }))
}

/// `DELETE /settings/tags/:id`: its taggings go with it.
async fn destroy(
    ctx: Ctx<TagsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (tag_id, tag) = find(&mut tx, ctx.account.id, &id).await?;
    let mut changes = Changes::new(ctx.account.id);
    retag(&mut tx, &mut changes, ctx.account.id, &tag.name, None).await?;
    sqlx::query("DELETE FROM taggings WHERE tag_id = $1")
        .bind(tag_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tags WHERE id = $1")
        .bind(tag_id)
        .execute(&mut *tx)
        .await?;
    changes.deleted("Tag", tag_id);
    let events = changes.save(&mut tx).await?;
    tx.commit().await?;
    events.send(&state.pool);
    Ok(StatusCode::NO_CONTENT)
}

/// Renames `#old` to `#new` in note bodies and task titles, or drops its
/// `#` when `new` is `None`, so the next save does not bring the old tag
/// back. Sealed notes are skipped: the server cannot read them.
async fn retag(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    old: &str,
    new: Option<&str>,
) -> Result<(), ApiError> {
    let pattern = format!("%{}%", like_escape(old));
    // Locked until the rename commits, so that a note or task saved in the
    // meantime waits for it and is not overwritten with the body read here.
    let pages = sqlx::query(
        "SELECT id, body FROM pages WHERE account_id = $1 AND COALESCE(btrim(ciphertext), '') = '' \
         AND body ILIKE $2 ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(&pattern)
    .fetch_all(&mut *conn)
    .await?;
    let tasks = sqlx::query(
        "SELECT id, title FROM tasks WHERE account_id = $1 AND title ILIKE $2 \
         ORDER BY id FOR UPDATE",
    )
    .bind(account)
    .bind(format!("%#{}%", like_escape(old)))
    .fetch_all(&mut *conn)
    .await?;
    let now = time::now();
    for row in pages {
        let id: Uuid = row.try_get("id")?;
        let body: Option<String> = row.try_get("body")?;
        let Some(body) = text::retag_body(body.as_deref().unwrap_or_default(), old, new) else {
            continue;
        };
        sqlx::query("UPDATE pages SET body = $2, updated_at = $3 WHERE id = $1")
            .bind(id)
            .bind(&body)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        changes.updated("Page", id);
    }
    for row in tasks {
        let id: Uuid = row.try_get("id")?;
        let title: String = row.try_get("title")?;
        let Some(title) = text::retag_inline(&title, old, new) else {
            continue;
        };
        sqlx::query("UPDATE tasks SET title = $2, updated_at = $3 WHERE id = $1")
            .bind(id)
            .bind(&title)
            .bind(now)
            .execute(&mut *conn)
            .await?;
        changes.updated("Task", id);
    }
    Ok(())
}
