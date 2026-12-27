//! Tags on records (Rails' `Taggable` concern and `Tag` model).
use std::collections::HashMap;

use sqlx::{PgConnection, Row};
use uuid::Uuid;

use crate::changes::Changes;
use crate::{ApiError, params, time};

/// `Taggable#tag_names=`: comma-separated names, each stripped of spaces
/// and a leading "#", blanks and repeats dropped.
pub fn split(text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for name in text.split(',') {
        let name = params::strip(name);
        let name = name.strip_prefix('#').unwrap_or(name);
        if !params::blank(name) && !names.iter().any(|n| n == name) {
            names.push(name.to_string());
        }
    }
    names
}

/// The names a request's `tags` list or `tag_names` text gives, or `None`
/// when it gives neither.
pub fn requested(params: &params::Params) -> Option<Vec<String>> {
    let text = match params.list("tags") {
        Some(items) => items.iter().map(params::to_s).collect::<Vec<_>>().join(","),
        None => params::to_s(params.scalar("tag_names")?),
    };
    Some(split(&text))
}

/// `Tag`'s `normalizes :name`.
pub fn normalize(name: &str) -> String {
    params::strip(name).to_lowercase().replace(' ', "-")
}

/// The workspace's tags with these names, made (and logged) when missing,
/// in the order given. A name may repeat once normalized.
pub async fn find_or_create(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    names: &[String],
) -> Result<Vec<Uuid>, ApiError> {
    let mut ids = Vec::with_capacity(names.len());
    for name in names {
        let name = normalize(name);
        let found: Option<Uuid> =
            sqlx::query_scalar("SELECT id FROM tags WHERE account_id = $1 AND name = $2")
                .bind(account_id)
                .bind(&name)
                .fetch_optional(&mut *conn)
                .await?;
        if let Some(id) = found {
            ids.push(id);
            continue;
        }
        let mut errors = Vec::new();
        if params::blank(&name) {
            errors.push("Name can't be blank".to_string());
        }
        if name.chars().count() > 40 {
            errors.push("Name is too long (maximum is 40 characters)".to_string());
        }
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM tags WHERE account_id = $1 AND lower(name) = lower($2))",
        )
        .bind(account_id)
        .bind(&name)
        .fetch_one(&mut *conn)
        .await?;
        if taken {
            errors.push("Name has already been taken".to_string());
        }
        if !errors.is_empty() {
            return Err(params::invalid(&errors));
        }
        let now = time::now();
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO tags (account_id, name, created_at, updated_at) VALUES ($1, $2, $3, $3) RETURNING id",
        )
        .bind(account_id)
        .bind(&name)
        .bind(now)
        .fetch_one(&mut *conn)
        .await?;
        changes.created("Tag", id);
        ids.push(id);
    }
    Ok(ids)
}

pub fn repeats(ids: &[Uuid]) -> bool {
    ids.iter().enumerate().any(|(i, id)| ids[..i].contains(id))
}

/// Sets a record's tags to the workspace's tags named `names`, made when
/// missing, and answers its tag names after.
pub async fn set_names(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    taggable_type: &'static str,
    taggable_id: Uuid,
    names: &[String],
) -> Result<Vec<String>, ApiError> {
    let mut ids: Vec<Uuid> = Vec::with_capacity(names.len());
    for id in find_or_create(conn, changes, account_id, names).await? {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    replace(conn, changes, account_id, taggable_type, taggable_id, &ids).await?;
    Ok(self::names(conn, taggable_type, &[taggable_id])
        .await?
        .remove(&taggable_id)
        .unwrap_or_default())
}

/// Sets a record's tags to `tag_ids`, keeping the taggings it already has
/// for any of them, and notes the added ones in `changes`. `tag_ids` must not
/// repeat. Answers whether that changed any.
pub async fn replace(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account_id: Uuid,
    taggable_type: &'static str,
    taggable_id: Uuid,
    tag_ids: &[Uuid],
) -> Result<bool, sqlx::Error> {
    let removed = sqlx::query(
        "DELETE FROM taggings WHERE taggable_type = $1 AND taggable_id = $2 AND NOT (tag_id = ANY($3))",
    )
    .bind(taggable_type)
    .bind(taggable_id)
    .bind(tag_ids)
    .execute(&mut *conn)
    .await?;
    let mut changed = removed.rows_affected() > 0;
    for tag_id in tag_ids {
        let added = sqlx::query(
            "INSERT INTO taggings (account_id, tag_id, taggable_type, taggable_id, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, $5, $5) ON CONFLICT (tag_id, taggable_type, taggable_id) DO NOTHING",
        )
        .bind(account_id)
        .bind(tag_id)
        .bind(taggable_type)
        .bind(taggable_id)
        .bind(time::now())
        .execute(&mut *conn)
        .await?;
        if added.rows_affected() > 0 {
            changes.tag_added(taggable_type, taggable_id, *tag_id);
            changed = true;
        }
    }
    Ok(changed)
}

pub async fn remove_all(
    conn: &mut PgConnection,
    taggable_type: &str,
    taggable_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM taggings WHERE taggable_type = $1 AND taggable_id = $2")
        .bind(taggable_type)
        .bind(taggable_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Each record's tag names, in the order they were added.
pub async fn names(
    conn: &mut PgConnection,
    taggable_type: &str,
    ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<String>>, sqlx::Error> {
    let rows = sqlx::query(
        "SELECT tg.taggable_id, t.name FROM taggings tg JOIN tags t ON t.id = tg.tag_id \
         WHERE tg.taggable_type = $1 AND tg.taggable_id = ANY($2) ORDER BY tg.created_at, tg.id",
    )
    .bind(taggable_type)
    .bind(ids)
    .fetch_all(&mut *conn)
    .await?;
    let mut names: HashMap<Uuid, Vec<String>> = HashMap::new();
    for row in rows {
        names
            .entry(row.try_get("taggable_id")?)
            .or_default()
            .push(row.try_get("name")?);
    }
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_split_like_tag_names() {
        assert_eq!(
            split(" work, #home ,, work, Big Tag"),
            ["work", "home", "Big Tag"]
        );
        assert_eq!(normalize(" Big Tag "), "big-tag");
    }
}
