//! Changes that the member's app proposes where notes are end-to-end
//! encrypted, from text that the server can't read. The change is a row of
//! `ai_actions` with the note's id and a summary without any text, so that it
//! waits, is saved and is undone as any other. What it says is sealed with
//! the notes' key in `sealed_changes`, which the app opens
//! (`clients/app/src/sealing.ts`) and builds the note from.
use aquamarine_core::crypto;
use chrono::NaiveDateTime;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::agent;
use super::browser::results;
use super::rule_passes::REPLACE_LINE;
use super::toolbox::workspace_tool;
use super::workspace::in_place::INSERT_AFTER;
use crate::routes::sealed;
use crate::{ApiError, params};

/// What a sealed change holds at most, as a move to a new key sends it.
const CIPHERTEXT_BYTES: usize = 128 * 1024;

/// SQL for the sealed part of the action `a`, or null.
pub(crate) const SEALED: &str = "(SELECT jsonb_build_object('id', x.id, 'ciphertext', \
     x.ciphertext, 'key_version', x.key_version) FROM sealed_changes x WHERE x.action_id = a.id)";

/// Text that only the app reads, bound to `id`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sealed {
    pub(super) id: Uuid,
    pub(super) ciphertext: String,
    pub(super) key_version: i64,
}

impl Sealed {
    pub(super) fn json(&self) -> Value {
        json!({ "id": self.id, "ciphertext": self.ciphertext, "key_version": self.key_version })
    }

    /// Why the server doesn't take it, `current` being the notes' key now.
    pub(super) fn problem(&self, current: Option<i64>) -> Option<ApiError> {
        if self.ciphertext.len() > CIPHERTEXT_BYTES || !crypto::well_formed(&self.ciphertext) {
            return Some(params::invalid(&[
                "Ciphertext is not an encrypted value".into()
            ]));
        }
        (current != Some(self.key_version)).then(|| {
            ApiError::new(
                axum::http::StatusCode::CONFLICT,
                "The notes moved to a new key. Encrypt this again.",
            )
        })
    }
}

/// What the change shows as until the app has opened it.
fn summary(tool: &str) -> Option<&'static str> {
    Some(match tool {
        results::TOOL => "Add results to a canvas",
        REPLACE_LINE => "Change a line of a note",
        INSERT_AFTER => "Add new text to a note",
        "notes_upsert" => "Add entries to a note",
        "notes_append" => "Add to a note",
        "notes_create" => "Add a note",
        "notes_move" => "Move a note",
        _ => return None,
    })
}

/// Proposes a change by `tool` for the run `by` (its id, user and workspace).
/// `args` holds what of it is no text: the ids. Answers the change's id.
pub(super) async fn propose(
    conn: &mut PgConnection,
    by: (Uuid, Uuid, Uuid),
    tool: &str,
    args: Value,
    says: &Sealed,
    now: NaiveDateTime,
) -> Result<Uuid, ApiError> {
    let account = by.2;
    if let Some(problem) = says.problem(sealed::current_version(conn, account, "pages").await?) {
        return Err(problem);
    }
    let refused = || params::invalid(&["Tool is not one the app proposes".to_string()]);
    let summary = summary(tool).ok_or_else(refused)?;
    let tool = workspace_tool(conn, account, tool, false, true)
        .await?
        .ok_or_else(refused)?;
    let action = agent::propose(conn, by, &tool, args, summary, now, None).await?;
    sqlx::query(
        "INSERT INTO sealed_changes (id, account_id, action_id, ciphertext, key_version, \
         created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $6)",
    )
    .bind(says.id)
    .bind(account)
    .bind(action)
    .bind(&says.ciphertext)
    .bind(i32::try_from(says.key_version).map_err(|_| refused())?)
    .bind(now)
    .execute(&mut *conn)
    .await?;
    Ok(action)
}
