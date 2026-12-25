//! A workflow's level: how much its runs do without the member.
//!
//! It is stored as three columns of `workflows`: `enabled`, `suggest_only`
//! and `saves`, never the last two together. Pausing a workflow leaves
//! `suggest_only` and `saves`, so resuming it returns to its earlier level.
use axum::http::StatusCode;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{ApiError, time};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Level {
    /// It doesn't start.
    Off,
    /// Its changes wait as proposals shown only where they apply.
    Suggest,
    /// Its changes wait in Needs you.
    Ask,
    /// Its changes are saved, each with a receipt.
    Auto,
}

pub(crate) const UNKNOWN: &str = "Level must be off, suggest, ask or auto";

impl Level {
    pub(crate) fn parse(text: &str) -> Option<Self> {
        match text {
            "off" => Some(Self::Off),
            "suggest" => Some(Self::Suggest),
            "ask" => Some(Self::Ask),
            "auto" => Some(Self::Auto),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Suggest => "suggest",
            Self::Ask => "ask",
            Self::Auto => "auto",
        }
    }

    pub(crate) fn of(enabled: bool, suggest_only: bool, saves: bool) -> Self {
        match (enabled, suggest_only, saves) {
            (false, ..) => Self::Off,
            (true, true, _) => Self::Suggest,
            (true, false, true) => Self::Auto,
            (true, false, false) => Self::Ask,
        }
    }

    /// The one level of `levels` that are not Off: Off when all are, None
    /// when they differ.
    pub(crate) fn shared(levels: &[Self]) -> Option<Self> {
        let mut on = levels.iter().filter(|level| **level != Self::Off);
        let Some(first) = on.next() else {
            return Some(Self::Off);
        };
        on.all(|level| level == first).then_some(*first)
    }
}

/// Moves workflow `id` of member `owner` in workspace `account` from the
/// level `from` to `to`, and answers its name. Refused when it is no longer
/// on `from`.
pub(crate) async fn change(
    conn: &mut PgConnection,
    (account, owner): (Uuid, Uuid),
    id: Uuid,
    from: Level,
    to: Level,
) -> Result<String, ApiError> {
    let (name, enabled, suggest_only, saves): (String, bool, bool, bool) = sqlx::query_as(
        "SELECT name, enabled, suggest_only, saves FROM workflows \
         WHERE id = $1 AND account_id = $2 AND user_id = $3 AND proposed_by IS NULL FOR UPDATE",
    )
    .bind(id)
    .bind(account)
    .bind(owner)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if Level::of(enabled, suggest_only, saves) != from {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!("{name}'s level was changed since."),
        ));
    }
    set(conn, id, to).await?;
    Ok(name)
}

async fn set(conn: &mut PgConnection, id: Uuid, level: Level) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE workflows SET enabled = $2, \
         suggest_only = CASE WHEN $2 THEN $3 ELSE suggest_only END, \
         saves = CASE WHEN $2 THEN $4 ELSE saves END, \
         auto_since = CASE WHEN NOT $2 THEN auto_since \
           WHEN $4 THEN COALESCE(auto_since, $5) END, \
         updated_at = $5 WHERE id = $1",
    )
    .bind(id)
    .bind(level != Level::Off)
    .bind(level == Level::Suggest)
    .bind(level == Level::Auto)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

/// After the member undid change `action`: when a workflow on Auto saved it
/// without asking, that workflow drops to Ask. Nothing ever moves up. A
/// left-off item was added by the member.
pub(crate) async fn step_down(conn: &mut PgConnection, action: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE workflows w SET saves = false, auto_since = NULL, updated_at = $2 \
         FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
         WHERE a.id = $1 AND NOT a.left_off AND w.id = r.workflow_id AND w.saves \
         AND r.context @> '{\"unattended\": true, \"saves\": true}'::jsonb",
    )
    .bind(action)
    .bind(time::now())
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_paused_workflow_is_off_and_levels_that_differ_share_none() {
        assert_eq!(Level::of(false, true, false), Level::Off);
        assert_eq!(Level::of(false, false, true), Level::Off);
        assert_eq!(Level::shared(&[]), Some(Level::Off));
        assert_eq!(Level::shared(&[Level::Auto, Level::Off]), Some(Level::Auto));
        assert_eq!(Level::shared(&[Level::Auto, Level::Ask]), None);
    }
}
