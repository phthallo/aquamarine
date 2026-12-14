//! Which people used the app on which UTC day and platform, for the
//! server stats page. Only sessions a person signed in to count: runners,
//! extensions, key tokens and scoped tokens poll on their own.
use std::collections::HashSet;
use std::sync::Mutex;

use axum::http::request::Parts;
use chrono::{NaiveDate, Utc};
use sqlx::PgPool;
use uuid::Uuid;

use crate::auth::Session;

/// The header the app sends to say which build it is.
pub(crate) const CLIENT_HEADER: &str = "x-aquamarine-client";

/// How long `activity_days` rows are kept: monthly actives and week-4
/// retention both fit inside it.
pub(crate) const KEEP_DAYS: i64 = 35;

/// The (user, platform) pairs already written today, so each pair costs
/// one insert a day per process.
type Seen = (NaiveDate, HashSet<(Uuid, &'static str)>);
static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

pub(crate) fn platform(parts: &Parts) -> &'static str {
    match parts
        .headers
        .get(CLIENT_HEADER)
        .and_then(|v| v.to_str().ok())
    {
        Some("web") => "web",
        Some("desktop") => "desktop",
        Some("android") => "android",
        _ => "other",
    }
}

/// True the first time this process sees `(user, platform)` on `day`.
fn first_today(day: NaiveDate, user: Uuid, platform: &'static str) -> bool {
    let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    match seen.as_mut() {
        Some((d, set)) if *d == day => set.insert((user, platform)),
        _ => {
            *seen = Some((day, HashSet::from([(user, platform)])));
            true
        }
    }
}

/// Notes that `user` used the app today. A failed write is logged and
/// never fails the request.
pub(crate) async fn record(pool: &PgPool, session: &Session, user: Uuid, platform: &'static str) {
    if !session.app() || session.runner() {
        return;
    }
    let day = Utc::now().date_naive();
    if !first_today(day, user, platform) {
        return;
    }
    let written = sqlx::query(
        "INSERT INTO activity_days (user_id, day, platform) VALUES ($1, $2, $3) \
         ON CONFLICT DO NOTHING",
    )
    .bind(user)
    .bind(day)
    .bind(platform)
    .execute(pool)
    .await;
    if let Err(e) = written {
        tracing::warn!("activity_days insert failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pair_is_written_once_a_day() {
        let user = Uuid::new_v4();
        let day = NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        assert!(first_today(day, user, "web"));
        assert!(!first_today(day, user, "web"));
        assert!(first_today(day, user, "desktop"));
        let next = day.succ_opt().unwrap();
        assert!(first_today(next, user, "web"));
    }
}
