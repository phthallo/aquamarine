//! Ask in place (G38): the member selects text in a note, types `@` and
//! picks an agent, and that agent's instructions workflow runs on the
//! selection (`workflows::ask_in_place`). Every change it makes waits as a
//! proposal shown only in the note's margin: an edit as
//! `notes_replace_line`, new text as [`INSERT_AFTER`].
//!
//! The selection reaches the run as the note's own lines, read on the
//! server from the blocks the app names, so that `notes_replace_line` can
//! match them exactly whatever the editor showed.
pub(crate) use aquamarine_core::note_agents::in_place::{
    ASK_CHARS, EDIT_CHARS, INSERT_AFTER, blocks, edited, insert_after, selection, taken_back,
    written_on,
};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::routes::sealed;
use crate::{ApiError, params};

const SEALED_ASK: &str = "Notes here are end-to-end encrypted, so an agent can't read the \
     selection. Ask from the assistant instead.";

/// `asked` with the note's title and lines as they are now. The inner error
/// says why the note can't be asked about.
pub(crate) async fn read(
    conn: &mut PgConnection,
    account: Uuid,
    asked: InPlace,
) -> Result<Result<InPlace, ApiError>, ApiError> {
    // Checked before the note is read: the server has no text to send.
    if sealed::current_version(conn, account, "pages")
        .await?
        .is_some()
    {
        return Ok(Err(ApiError::new(StatusCode::CONFLICT, SEALED_ASK)));
    }
    let note: Option<(Option<String>, Option<String>, String)> = sqlx::query_as(
        "SELECT title, body, kind FROM pages WHERE id = $1 AND account_id = $2 \
         AND archived_at IS NULL",
    )
    .bind(asked.page_id)
    .bind(account)
    .fetch_optional(conn)
    .await?;
    let Some((title, body, kind)) = note else {
        return Ok(Err(ApiError::not_found()));
    };
    if kind == "canvas" {
        let why = "A canvas has no lines to ask about".to_string();
        return Ok(Err(params::invalid(&[why])));
    }
    let body = body.unwrap_or_default();
    let lines = match asked.edit {
        true => whole(body),
        false => selection(&body, asked.block_from, asked.block_to),
    };
    Ok(match lines {
        Ok(lines) => Ok(InPlace {
            lines,
            title: title.unwrap_or_default(),
            ..asked
        }),
        Err(why) => Err(params::invalid(&[why.to_string()])),
    })
}

pub(crate) const INSERT_DESCRIPTION: &str = "Add new text to a note below one of its lines, \
     leaving the rest as it is. `after` is a line exactly as the note has it, and must occur \
     once; the text goes after the end of that line's paragraph or list.";

/// The whole text of a note to edit, or why an agent can't.
pub(crate) fn whole(body: String) -> Result<String, &'static str> {
    if blocks(&body).is_empty() {
        return Err("The note has no text to edit.");
    }
    if body.chars().count() > EDIT_CHARS {
        return Err("The note is too long to edit: at most 400,000 characters.");
    }
    Ok(body)
}

/// What a run asked in place keeps in `context.in_place`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct InPlace {
    pub(crate) page_id: Uuid,
    pub(crate) block_from: usize,
    pub(crate) block_to: usize,
    /// The member's words after the pick; none when left empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ask: Option<String>,
    /// Asked to edit the whole note (`ai/note_edits.rs`), not about a selection.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) edit: bool,
    /// The note's lines in those blocks, which only the prompt holds.
    #[serde(skip)]
    pub(crate) lines: String,
    #[serde(skip)]
    pub(crate) title: String,
}

impl InPlace {
    /// The ask a run's context holds, if it was asked in place.
    pub(crate) fn of(context: &Value) -> Option<Self> {
        serde_json::from_value(context.get("in_place")?.clone()).ok()
    }

    /// Whether `prompt` was made for the same lines of the note.
    pub(crate) fn selected_in(&self, prompt: &str) -> bool {
        prompt.contains(&aquamarine_core::note_agents::in_place::selected(
            &self.lines,
        ))
    }

    /// What follows the workflow's instructions in the run's prompt.
    pub(crate) fn prompt(&self) -> String {
        if self.edit {
            return aquamarine_core::note_agents::in_place::edit_prompt(
                &self.title,
                &self.page_id.to_string(),
                self.ask.as_deref().unwrap_or_default(),
                &self.lines,
            );
        }
        aquamarine_core::note_agents::in_place::prompt(
            &self.title,
            &self.page_id.to_string(),
            self.ask.as_deref(),
            &self.lines,
        )
    }
}
