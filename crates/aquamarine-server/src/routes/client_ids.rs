//! Ids a device picks for the records it creates. A create sent again after
//! a timeout or a lost response carries the same id, so it finds the record
//! the first attempt made instead of making a second one.
use axum::http::StatusCode;
use sqlx::PgConnection;
use uuid::Uuid;

use super::sealed;
use crate::ApiError;
use crate::params::Params;

/// The `id` a create request sent, if any; a malformed one is a 400.
pub(crate) fn requested(params: &Params) -> Result<Option<Uuid>, ApiError> {
    if !params.present("id") {
        return Ok(None);
    }
    sealed::client_id(params).map(Some)
}

/// Whether `account` already has the record `id` in `table`, which makes
/// this create a repeat. Another workspace's record with the id is a 409.
/// Locks the id until the transaction ends, so two attempts at once wait
/// for each other instead of failing on the primary key.
pub(crate) async fn made(
    conn: &mut PgConnection,
    table: &'static str,
    account: Uuid,
    id: Uuid,
) -> Result<bool, ApiError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    let owner: Option<Uuid> =
        sqlx::query_scalar(&format!("SELECT account_id FROM {table} WHERE id = $1"))
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
    repeat(owner, account)
}

fn repeat(owner: Option<Uuid>, account: Uuid) -> Result<bool, ApiError> {
    match owner {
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
    fn an_id_is_new_repeated_or_taken_by_another_workspace() {
        let here = Uuid::from_u128(1);
        let there = Uuid::from_u128(2);
        assert!(!repeat(None, here).unwrap());
        assert!(repeat(Some(here), here).unwrap());
        assert_eq!(
            repeat(Some(there), here).unwrap_err().status(),
            StatusCode::CONFLICT
        );
    }
}
