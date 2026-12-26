//! `/settings/tags` (`Api::V1::Settings::TagsController`): every tag with
//! how many records use it, renamed, recoloured or deleted.
use aquamarine_core::api::settings::TagUse;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use serde::Deserialize;
use sqlx::{PgConnection, Row};
use uuid::Uuid;

use super::agent_note;
use super::pages::{like_escape, text};
use super::projects::COLORS;
use crate::auth::{Controller, Ctx, Rule};
use crate::changes::Changes;
use crate::params::{self, Params, Patch};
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

/// `PATCH` and `PUT /settings/tags/:id`: `name` and `color`. A note save
/// can take the tag and the note in the other order from this, so when
/// Postgres ends a deadlock between the two this tries once more and then
/// answers 409.
async fn update(
    ctx: Ctx<TagsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
    params: Params,
) -> Result<Json<TagUse>, ApiError> {
    match update_once(&ctx, &state, &id, &params).await {
        Err(error) if error.deadlock() => once_more(update_once(&ctx, &state, &id, &params).await),
        done => done,
    }
}

/// The second try after a deadlock: a deadlock again answers 409.
fn once_more<T>(done: Result<T, ApiError>) -> Result<T, ApiError> {
    match done {
        Err(error) if error.deadlock() => Err(tag_changed()),
        done => done,
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct TagPatch {
    name: Patch<String>,
    color: Patch<String>,
}

async fn update_once(
    ctx: &Ctx<TagsController>,
    state: &AppState,
    id: &str,
    params: &Params,
) -> Result<Json<TagUse>, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (tag_id, before) = find(&mut tx, ctx.account.id, id).await?;
    let p: TagPatch = params.parse()?;
    // `normalizes :name` skips nil.
    let name = match p.name.sent() {
        Some(sent) => sent.map(|name| params::strip(&name).to_lowercase().replace(' ', "-")),
        None => Some(before.name.clone()),
    };
    let mut color = Some(before.color.clone());
    p.color.set(&mut color);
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
    // After the notes and tasks: a note or task update locks its row before
    // it makes the row's tags, and taking the new name first would wait for
    // that row while holding what its save waits for. Other saves make the
    // tag first, so a deadlock with one is still possible; `update` tries
    // again.
    if name != before.name || color != before.color {
        let renamed = sqlx::query(
            "UPDATE tags SET name = $2, color = $3, updated_at = $4 WHERE id = $1 AND name = $5 \
             AND color = $6",
        )
        .bind(tag_id)
        .bind(&name)
        .bind(&color)
        .bind(time::now())
        .bind(&before.name)
        .bind(&before.color)
        .execute(&mut *tx)
        .await;
        let taken = "Name has already been taken".to_string();
        match renamed {
            // Renamed or deleted by another request since it was read.
            Ok(done) if done.rows_affected() == 0 => return Err(tag_changed()),
            Ok(_) => {}
            // A note saved since the check above made a tag with that name.
            Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
                return Err(params::invalid(&[taken]));
            }
            Err(e) => return Err(e.into()),
        }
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

/// `DELETE /settings/tags/:id`: its taggings go with it. Tried once more
/// after a deadlock with a note save, as `update` is.
async fn destroy(
    ctx: Ctx<TagsController>,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match destroy_once(&ctx, &state, &id).await {
        Err(error) if error.deadlock() => once_more(destroy_once(&ctx, &state, &id).await),
        done => done,
    }
}

async fn destroy_once(
    ctx: &Ctx<TagsController>,
    state: &AppState,
    id: &str,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    let (tag_id, tag) = find(&mut tx, ctx.account.id, id).await?;
    let mut changes = Changes::new(ctx.account.id);
    retag(&mut tx, &mut changes, ctx.account.id, &tag.name, None).await?;
    sqlx::query("DELETE FROM taggings WHERE tag_id = $1")
        .bind(tag_id)
        .execute(&mut *tx)
        .await?;
    // Renamed since it was read: the text was retagged under the old name.
    let deleted = sqlx::query("DELETE FROM tags WHERE id = $1 AND name = $2")
        .bind(tag_id)
        .bind(&tag.name)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(tag_changed());
    }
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
    retag_logged(conn, changes, account, old, new)
        .await
        .map(|_| ())
}

/// A text [`retag_logged`] rewrote: its row and column, and what it read
/// before and after.
pub(crate) struct Rewritten {
    pub(crate) table: &'static str,
    pub(crate) column: &'static str,
    pub(crate) id: Uuid,
    pub(crate) before: Option<String>,
    pub(crate) after: String,
}

/// [`retag`], answering each text it rewrote, so that a tag merge can put
/// them back.
pub(crate) async fn retag_logged(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    old: &str,
    new: Option<&str>,
) -> Result<Vec<Rewritten>, ApiError> {
    let mut log = Vec::new();
    // Read without a lock: each row is written only if it still holds what
    // was read here, so a note or task saved in the meantime is not
    // overwritten, and only the rows that change are locked.
    let pages: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id, body FROM pages WHERE account_id = $1 AND COALESCE(btrim(ciphertext), '') = '' \
         AND body ILIKE $2 ORDER BY id",
    )
    .bind(account)
    .bind(format!("%{}%", like_escape(old)))
    .fetch_all(&mut *conn)
    .await?;
    let ids: Vec<Uuid> = pages.iter().map(|(id, _)| *id).collect();
    let mut chosen = agent_note::chosen(conn, account, &ids).await?;
    chosen.retain(|note| {
        let body = pages.iter().find(|(id, _)| id == note);
        let body = body.and_then(|(_, body)| body.as_deref());
        text::retag_body(body.unwrap_or_default(), old, new).is_some()
    });
    agent_note::guard(conn, account, &chosen).await?;
    let tasks: Vec<(Uuid, Option<String>)> = sqlx::query_as(
        "SELECT id, title FROM tasks WHERE account_id = $1 AND title ILIKE $2 ORDER BY id",
    )
    .bind(account)
    .bind(format!("%#{}%", like_escape(old)))
    .fetch_all(&mut *conn)
    .await?;
    let now = time::now();
    let note = TextColumn {
        table: "pages",
        column: "body",
        plain: "AND COALESCE(btrim(ciphertext), '') = ''",
    };
    for (id, body) in pages {
        let edit = |b: &str| text::retag_body(b, old, new);
        if let Some((before, after)) = rewrite(conn, &note, id, body, now, edit).await? {
            if chosen.contains(&id) {
                agent_note::approve(conn, account, id, before.as_deref(), &after).await?;
            }
            changes.updated("Page", id);
            log.push(Rewritten {
                table: note.table,
                column: note.column,
                id,
                before,
                after,
            });
        }
    }
    let task = TextColumn {
        table: "tasks",
        column: "title",
        plain: "",
    };
    for (id, title) in tasks {
        let edit = |t: &str| text::retag_inline(t, old, new);
        if let Some((before, after)) = rewrite(conn, &task, id, title, now, edit).await? {
            changes.updated("Task", id);
            log.push(Rewritten {
                table: task.table,
                column: task.column,
                id,
                before,
                after,
            });
        }
    }
    Ok(log)
}

/// How many times [`rewrite`] reads a row again after a save got there
/// first.
const REWRITE_TRIES: usize = 3;

/// The text column [`rewrite`] changes, and the condition that keeps it to
/// rows the server can read.
struct TextColumn {
    table: &'static str,
    column: &'static str,
    plain: &'static str,
}

/// Writes `edit` of `read` to row `id` if the row still holds `read`, and
/// otherwise reads it again, up to [`REWRITE_TRIES`] times. What it read
/// and wrote, when it was written; a row that is gone, sealed or unchanged
/// by `edit` is left as it is. A row saved again on every try answers 409,
/// so that the rename, rolled back, does not leave that row with the old
/// tag in its text.
async fn rewrite(
    conn: &mut PgConnection,
    row: &TextColumn,
    id: Uuid,
    mut read: Option<String>,
    now: chrono::NaiveDateTime,
    edit: impl Fn(&str) -> Option<String>,
) -> Result<Option<(Option<String>, String)>, ApiError> {
    let TextColumn {
        table,
        column,
        plain,
    } = row;
    for _ in 0..REWRITE_TRIES {
        let Some(edited) = edit(read.as_deref().unwrap_or_default()) else {
            return Ok(None);
        };
        let written = sqlx::query(&format!(
            "UPDATE {table} SET {column} = $2, updated_at = $3 \
             WHERE id = $1 AND {column} IS NOT DISTINCT FROM $4 {plain}"
        ))
        .bind(id)
        .bind(&edited)
        .bind(now)
        .bind(&read)
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if written > 0 {
            return Ok(Some((read, edited)));
        }
        let again: Option<Option<String>> = sqlx::query_scalar(&format!(
            "SELECT {column} FROM {table} WHERE id = $1 {plain}"
        ))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
        let Some(again) = again else {
            return Ok(None);
        };
        read = again;
    }
    Err(tag_changed())
}

/// 409: a tag, or a note or task that holds it, changed while it was being
/// renamed or deleted.
fn tag_changed() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        "The tag or a record that uses it changed meanwhile. Try again.",
    )
}
