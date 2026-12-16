//! Closed sign-ups. While an operator has sign-ups closed, a signed-in
//! identity can make an account (the `users` row, in `accounts::set_up`)
//! only when its address is an operator's, has a request an operator
//! approved, or has a workspace invitation waiting. Identities are still
//! made for every address that signs in, so the sign-in pages answer the
//! same for every address.
use chrono::TimeDelta;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{ApiError, auth, time};

/// The longest note a request keeps.
pub(crate) const NOTE_MAX: usize = 500;
/// Pending requests kept at once; past this, new ones are answered as
/// usual and not stored.
const PENDING_MAX: i64 = 200;
pub(crate) const PENDING_LIFETIME: TimeDelta = TimeDelta::days(90);
pub(crate) const APPROVED_LIFETIME: TimeDelta = TimeDelta::days(30);
/// Identities with no user and nothing else are deleted after this.
pub(crate) const USERLESS_LIFETIME: TimeDelta = TimeDelta::days(30);

const SETTING: &str = "signups";

pub(crate) const CLOSED: &str = "Sign-ups on this server are closed.";

/// How a request's address is stored and matched.
pub(crate) fn normalize(email: &str) -> String {
    email.trim().to_lowercase()
}

/// `AQUAMARINE_SIGNUPS`: `closed` closes sign-ups until an operator opens
/// them on the server stats page; anything else, or unset, leaves them open.
fn open_by_default(env: Option<&str>) -> bool {
    !env.is_some_and(|v| v.trim().eq_ignore_ascii_case("closed"))
}

/// `AQUAMARINE_HOSTED`: this server is the public hosted one, so the
/// request page can point people at hosting their own.
pub(crate) fn hosted() -> bool {
    std::env::var("AQUAMARINE_HOSTED").is_ok_and(|v| v.trim().eq_ignore_ascii_case("true"))
}

/// Whether anyone can make an account: the operators' setting, or the
/// environment's default when they have not set one.
pub(crate) async fn open(conn: &mut PgConnection) -> Result<bool, sqlx::Error> {
    Ok(switch(conn, SETTING)
        .await?
        .unwrap_or_else(|| open_by_default(std::env::var("AQUAMARINE_SIGNUPS").ok().as_deref())))
}

pub(crate) async fn set_open(
    conn: &mut PgConnection,
    open: bool,
    by: Uuid,
) -> Result<(), sqlx::Error> {
    set_switch(conn, SETTING, open, by).await
}

/// An operator's on/off setting from `server_settings`, or `None` when no
/// operator has set it.
pub(crate) async fn switch(
    conn: &mut PgConnection,
    key: &str,
) -> Result<Option<bool>, sqlx::Error> {
    Ok(
        sqlx::query_scalar("SELECT (value->>'open')::boolean FROM server_settings WHERE key = $1")
            .bind(key)
            .fetch_optional(&mut *conn)
            .await?
            .flatten(),
    )
}

pub(crate) async fn set_switch(
    conn: &mut PgConnection,
    key: &str,
    open: bool,
    by: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO server_settings (key, value, updated_at, updated_by) \
         VALUES ($1, jsonb_build_object('open', $2::boolean), $3, $4) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, \
         updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by",
    )
    .bind(key)
    .bind(open)
    .bind(time::now())
    .bind(by)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Whether an identity without an account may make one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Access {
    Admitted,
    /// Closed, and the address has a request no operator has approved.
    Pending,
    /// Closed, and the address has no request.
    Closed,
}

impl Access {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Access::Admitted => "admitted",
            Access::Pending => "pending",
            Access::Closed => "closed",
        }
    }
}

/// What [`access`] found about an address.
#[derive(Clone, Copy, Default)]
struct Facts {
    open: bool,
    operator: bool,
    invited: bool,
    /// `Some(approved)` when the address has a request.
    request: Option<bool>,
}

fn decide(f: Facts) -> Access {
    if f.open || f.operator || f.invited || f.request == Some(true) {
        Access::Admitted
    } else if f.request.is_some() {
        Access::Pending
    } else {
        Access::Closed
    }
}

/// Whether the proven address `email` may make an account now.
pub(crate) async fn access(conn: &mut PgConnection, email: &str) -> Result<Access, ApiError> {
    let email = normalize(email);
    let open = open(conn).await?;
    let operator = auth::operator(&email);
    if open || operator {
        return Ok(decide(Facts {
            open,
            operator,
            ..Facts::default()
        }));
    }
    let invited: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM invitations WHERE accepted_at IS NULL AND lower(email_address) = $1)",
    )
    .bind(&email)
    .fetch_one(&mut *conn)
    .await?;
    let request: Option<bool> = sqlx::query_scalar(
        "SELECT approved_at IS NOT NULL FROM access_requests WHERE email_address = $1",
    )
    .bind(&email)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(decide(Facts {
        open,
        operator,
        invited,
        request,
    }))
}

/// Why `request` stored nothing. Callers answer every outcome the same, so
/// the answer shows nothing about the address.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Refused {
    Invalid,
    NoteTooLong,
}

/// Stores a request for `email`, or updates its note. Nothing is stored
/// while sign-ups are open, for an address that already has an account,
/// or past [`PENDING_MAX`]. `verified` marks an address proven by sign-in;
/// a typed one stays unverified until that address signs in itself.
pub(crate) async fn request(
    conn: &mut PgConnection,
    email: &str,
    note: &str,
    verified: bool,
) -> Result<Result<(), Refused>, ApiError> {
    let email = normalize(email);
    if email.chars().count() > 254 || !crate::routes::sessions::valid_email(&email) {
        return Ok(Err(Refused::Invalid));
    }
    let note = note.trim();
    if note.chars().count() > NOTE_MAX {
        return Ok(Err(Refused::NoteTooLong));
    }
    let note = (!note.is_empty()).then_some(note);
    if open(conn).await? {
        return Ok(Ok(()));
    }
    let has_account: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM identities i JOIN users u ON u.identity_id = i.id \
         WHERE lower(i.email_address) = $1)",
    )
    .bind(&email)
    .fetch_one(&mut *conn)
    .await?;
    if has_account {
        return Ok(Ok(()));
    }
    let now = time::now();
    let updated = sqlx::query(
        "UPDATE access_requests SET note = coalesce($2, note), verified = verified OR $3, \
         updated_at = $4 WHERE email_address = $1",
    )
    .bind(&email)
    .bind(note)
    .bind(verified)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    if updated.rows_affected() > 0 {
        return Ok(Ok(()));
    }
    let pending: i64 =
        sqlx::query_scalar("SELECT count(*) FROM access_requests WHERE approved_at IS NULL")
            .fetch_one(&mut *conn)
            .await?;
    if pending >= PENDING_MAX {
        return Ok(Ok(()));
    }
    sqlx::query(
        "INSERT INTO access_requests (email_address, note, verified, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $4) ON CONFLICT (email_address) DO NOTHING",
    )
    .bind(&email)
    .bind(note)
    .bind(verified)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(Ok(()))
}

/// The request an account was just made from is done with.
pub(crate) async fn forget(conn: &mut PgConnection, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM access_requests WHERE email_address = $1")
        .bind(normalize(email))
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The clean-up job's part: old requests, and identities that never made
/// an account and hold nothing else.
pub(crate) async fn clean_up(pool: &sqlx::PgPool) -> Result<(), sqlx::Error> {
    let now = time::now();
    sqlx::query("DELETE FROM access_requests WHERE approved_at IS NULL AND created_at < $1")
        .bind(now - PENDING_LIFETIME)
        .execute(pool)
        .await?;
    sqlx::query("DELETE FROM access_requests WHERE approved_at < $1")
        .bind(now - APPROVED_LIFETIME)
        .execute(pool)
        .await?;
    sqlx::query(
        "DELETE FROM identities i WHERE i.created_at < $1 \
         AND NOT EXISTS (SELECT 1 FROM users WHERE identity_id = i.id) \
         AND NOT EXISTS (SELECT 1 FROM sessions WHERE identity_id = i.id) \
         AND NOT EXISTS (SELECT 1 FROM magic_links WHERE identity_id = i.id) \
         AND NOT EXISTS (SELECT 1 FROM pending_sign_ins WHERE identity_id = i.id) \
         AND NOT EXISTS (SELECT 1 FROM passkeys WHERE identity_id = i.id) \
         AND NOT EXISTS (SELECT 1 FROM identity_keys WHERE identity_id = i.id) \
         AND NOT EXISTS (SELECT 1 FROM identity_key_signatures WHERE identity_id = i.id)",
    )
    .bind(now - USERLESS_LIFETIME)
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn closed() -> Facts {
        Facts::default()
    }

    #[test]
    fn closed_sign_ups_refuse_an_address_without_approval() {
        assert_eq!(decide(closed()), Access::Closed);
        let pending = Facts {
            request: Some(false),
            ..closed()
        };
        assert_eq!(decide(pending), Access::Pending);
    }

    #[test]
    fn approved_operator_and_invited_addresses_are_admitted_while_closed() {
        for admitted in [
            Facts {
                request: Some(true),
                ..closed()
            },
            Facts {
                operator: true,
                ..closed()
            },
            Facts {
                invited: true,
                ..closed()
            },
        ] {
            assert_eq!(decide(admitted), Access::Admitted);
        }
    }

    #[test]
    fn open_sign_ups_admit_everyone() {
        let open = Facts {
            open: true,
            ..closed()
        };
        assert_eq!(decide(open), Access::Admitted);
    }

    #[test]
    fn addresses_match_trimmed_and_ignoring_case() {
        assert_eq!(
            normalize("  Ana.Lima@FastMail.com "),
            "ana.lima@fastmail.com"
        );
    }

    #[test]
    fn only_closed_in_the_environment_closes_sign_ups_by_default() {
        assert!(open_by_default(None));
        assert!(open_by_default(Some("open")));
        assert!(open_by_default(Some("")));
        assert!(!open_by_default(Some(" Closed ")));
    }
}
