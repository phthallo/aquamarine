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
    ASK_CHARS, INSERT_AFTER, insert_after, selection,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub(crate) const INSERT_DESCRIPTION: &str = "Add new text to a note below one of its lines, \
     leaving the rest as it is. `after` is a line exactly as the note has it, and must occur \
     once; the text goes after the end of that line's paragraph or list.";

/// What a run asked in place keeps in `context.in_place`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct InPlace {
    pub(crate) page_id: Uuid,
    pub(crate) block_from: usize,
    pub(crate) block_to: usize,
    /// The member's words after the pick; none when left empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ask: Option<String>,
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

    /// What follows the workflow's instructions in the run's prompt.
    pub(crate) fn prompt(&self) -> String {
        aquamarine_core::note_agents::in_place::prompt(
            &self.title,
            &self.page_id.to_string(),
            self.ask.as_deref(),
            &self.lines,
        )
    }
}
