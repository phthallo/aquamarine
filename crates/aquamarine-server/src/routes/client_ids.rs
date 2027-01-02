//! Ids a device picks for the records it creates. A create sent again after
//! a timeout or a lost response carries the same id, so it finds the record
//! the first attempt made instead of making a second one.
use axum::http::StatusCode;
use sqlx::PgConnection;
use uuid::Uuid;

use super::{deleted_items, sealed};
use crate::ApiError;
use crate::params::Params;

/// The `id` a create request sent, if any; a malformed one is a 400.
pub(crate) fn requested(params: &Params) -> Result<Option<Uuid>, ApiError> {
    if !params.present("id") {
        return Ok(None);
    }
    sealed::client_id(params).map(Some)
}

/// Waits for, then holds until the transaction ends, the advisory lock
/// named `key`.
pub(crate) async fn xact_lock(conn: &mut PgConnection, key: &str) -> Result<(), sqlx::Error> {
    // Every caller binds text: a connection caches the statement with the
    // first caller's parameter type, and a Uuid's bytes sent as text are
    // refused as invalid UTF-8.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
        .bind(key)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Whether `account` already has the record `id` in `table`, which makes
/// this create a repeat. Another workspace's record with the id is a 409,
/// and one this workspace made and then deleted is a 410, so a retry sent
/// after another device deleted the record does not bring it back. The
/// change log keeps deletes for 90 days. Locks the id until the
/// transaction ends, so two attempts at once wait for each other instead
/// of failing on the primary key.
pub(crate) async fn made(
    conn: &mut PgConnection,
    table: &'static str,
    account: Uuid,
    id: Uuid,
) -> Result<bool, ApiError> {
    xact_lock(conn, &id.to_string()).await?;
    let owner: Option<Uuid> =
        sqlx::query_scalar(&format!("SELECT account_id FROM {table} WHERE id = $1"))
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
    let deleted = owner.is_none()
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM changes \
             WHERE account_id = $1 AND record_id = $2 AND action = 'deleted')",
        )
        .bind(account)
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
    repeat(owner, deleted, account)
}

/// The most records a create may name in `made_from`.
const MADE_FROM_LIMIT: usize = 200;

/// The records that the request's `made_from` lists.
pub(crate) fn made_from(params: &Params) -> Vec<Uuid> {
    let from = params
        .get("made_from")
        .and_then(serde_json::Value::as_array);
    from.into_iter()
        .flatten()
        .filter_map(|id| Uuid::parse_str(id.as_str()?).ok())
        .take(MADE_FROM_LIMIT)
        .collect()
}

/// Keeps the mark of a service's text (`outside_from`) on the new record `id`
/// in `table` when the request lists in `made_from` the tasks and events that
/// it is made from, also ones that are deleted by now. Only ever sets the
/// mark; an id that isn't one of the workspace's records changes nothing. A
/// deleted one of the same kind is no longer kept to bring back.
pub(crate) async fn keep_outside_from(
    conn: &mut PgConnection,
    table: &'static str,
    account: Uuid,
    id: Uuid,
    params: &Params,
) -> Result<(), sqlx::Error> {
    let from = made_from(params);
    if from.is_empty() {
        return Ok(());
    }
    sqlx::query(&format!(
        "UPDATE {table} SET outside_from = (SELECT all_outside(o.outside_from) \
         FROM unnest($3::uuid[]) record \
         CROSS JOIN LATERAL (SELECT outside_text_from($2, record) UNION ALL \
            SELECT outside_from FROM deleted_outside \
            WHERE account_id = $2 AND record_id = record) AS o (outside_from)) \
         WHERE id = $1 AND account_id = $2 AND outside_from IS NULL"
    ))
    .bind(id)
    .bind(account)
    .bind(&from)
    .execute(&mut *conn)
    .await?;
    let record_type = if table == "tasks" {
        deleted_items::TASK
    } else {
        deleted_items::EVENT
    };
    if record_type == deleted_items::TASK {
        deleted_items::keep_sent(conn, account, id, &from).await?;
    }
    deleted_items::made_again(conn, account, record_type, &from).await
}

fn repeat(owner: Option<Uuid>, deleted: bool, account: Uuid) -> Result<bool, ApiError> {
    match owner {
        None if deleted => Err(ApiError::new(
            StatusCode::GONE,
            "the record with that id was deleted",
        )),
        None => Ok(false),
        Some(owner) if owner == account => Ok(true),
        Some(_) => Err(ApiError::new(
            StatusCode::CONFLICT,
            "a record with that id already exists",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_is_new_repeated_deleted_or_taken_by_another_workspace() {
        let here = Uuid::from_u128(1);
        let there = Uuid::from_u128(2);
        assert!(!repeat(None, false, here).unwrap());
        assert!(repeat(Some(here), false, here).unwrap());
        assert_eq!(
            repeat(None, true, here).unwrap_err().status(),
            StatusCode::GONE
        );
        assert_eq!(
            repeat(Some(there), false, here).unwrap_err().status(),
            StatusCode::CONFLICT
        );
    }
}
