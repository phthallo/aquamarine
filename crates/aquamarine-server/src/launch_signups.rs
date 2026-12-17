//! The launch list: addresses left on the homepage by people who want an
//! email when the hosted server launches. The homepage shows the form, and
//! the server takes addresses, only while an operator has it turned on.
//! Nothing is mailed from here; operators export the list from the server
//! stats page.
use chrono::{NaiveDateTime, TimeDelta};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::routes::sessions::valid_email;
use crate::signups::{self, normalize};
use crate::time;

/// Addresses kept at once; past this, new ones are answered as usual and
/// not stored.
pub(crate) const MAX: i64 = 10_000;
/// An address is deleted this long after it was left.
pub(crate) const LIFETIME: TimeDelta = TimeDelta::days(365);

const SETTING: &str = "launch_signups";

/// Whether the homepage shows the form and the server takes addresses: off
/// until an operator turns it on from the server stats page.
pub(crate) async fn enabled(conn: &mut PgConnection) -> Result<bool, sqlx::Error> {
    Ok(signups::switch(conn, SETTING).await?.unwrap_or(false))
}

pub(crate) async fn set_enabled(
    conn: &mut PgConnection,
    on: bool,
    by: Uuid,
) -> Result<(), sqlx::Error> {
    signups::set_switch(conn, SETTING, on, by).await
}

/// Keeps `email`, and answers whether it was an email address. An address
/// already on the list, or one past [`MAX`], is answered the same and not
/// stored again.
pub(crate) async fn add(conn: &mut PgConnection, email: &str) -> Result<bool, sqlx::Error> {
    let email = normalize(email);
    if email.chars().count() > 254 || !valid_email(&email) {
        return Ok(false);
    }
    if count(conn).await? >= MAX {
        return Ok(true);
    }
    sqlx::query(
        "INSERT INTO launch_signups (email_address, created_at) VALUES ($1, $2) \
         ON CONFLICT (email_address) DO NOTHING",
    )
    .bind(&email)
    .bind(time::now())
    .execute(&mut *conn)
    .await?;
    Ok(true)
}

pub(crate) async fn count(conn: &mut PgConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT count(*) FROM launch_signups")
        .fetch_one(&mut *conn)
        .await
}

/// Whether the list holds `email`, which is then removed.
pub(crate) async fn remove(conn: &mut PgConnection, email: &str) -> Result<bool, sqlx::Error> {
    let deleted = sqlx::query("DELETE FROM launch_signups WHERE email_address = $1")
        .bind(normalize(email))
        .execute(&mut *conn)
        .await?;
    Ok(deleted.rows_affected() > 0)
}

pub(crate) async fn clear(conn: &mut PgConnection) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query("DELETE FROM launch_signups")
        .execute(&mut *conn)
        .await?
        .rows_affected())
}

/// The list as CSV, oldest first.
pub(crate) async fn csv(conn: &mut PgConnection) -> Result<String, sqlx::Error> {
    let rows: Vec<(String, NaiveDateTime)> =
        sqlx::query_as("SELECT email_address, created_at FROM launch_signups ORDER BY created_at")
            .fetch_all(&mut *conn)
            .await?;
    Ok(to_csv(&rows))
}

fn to_csv(rows: &[(String, NaiveDateTime)]) -> String {
    let mut out = String::from("email_address,created_at\r\n");
    for (email, at) in rows {
        out.push_str(&cell(email));
        out.push(',');
        out.push_str(&at.and_utc().to_rfc3339());
        out.push_str("\r\n");
    }
    out
}

/// One CSV value. A spreadsheet runs a value starting with `=`, `+`, `-`,
/// `@`, a tab or a carriage return as a formula, so those start with `'`.
fn cell(value: &str) -> String {
    let value = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_string()
    };
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value
    }
}

/// The clean-up job's part: addresses older than [`LIFETIME`].
pub(crate) async fn clean_up(pool: &PgPool) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM launch_signups WHERE created_at < $1")
        .bind(time::now() - LIFETIME)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_export_keeps_spreadsheets_from_running_addresses_as_formulas() {
        let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 16)
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap();
        let rows = [
            ("mira@fastmail.com", at),
            ("=hyperlink(\"x\")@a.io", at),
            ("+1@a.io", at),
            ("-a@a.io", at),
            ("@a@a.io", at),
            ("a,b@a.io", at),
        ]
        .map(|(e, t)| (e.to_string(), t));
        assert_eq!(
            to_csv(&rows),
            "email_address,created_at\r\n\
             mira@fastmail.com,2026-12-16T09:30:00+00:00\r\n\
             \"'=hyperlink(\"\"x\"\")@a.io\",2026-12-16T09:30:00+00:00\r\n\
             '+1@a.io,2026-12-16T09:30:00+00:00\r\n\
             '-a@a.io,2026-12-16T09:30:00+00:00\r\n\
             '@a@a.io,2026-12-16T09:30:00+00:00\r\n\
             \"a,b@a.io\",2026-12-16T09:30:00+00:00\r\n"
        );
    }
}
