//! A browser task's course apart from the database: what the extension's
//! Task tab and the server say to each other (`actions.json`), what each
//! message changes, what the model is told, and its results. The server runs
//! it (`routes/ai/browser.rs`), except where notes are end-to-end encrypted:
//! there the member's app does, through [`driver`], and the server only
//! passes on what the two have encrypted.
use serde_json::{Value, json};

use crate::agent::Call;
use results::{Read, SAVE_CARD};
use task::{Task, refusal};

pub mod driver;
mod progress;
pub mod protocol;
pub mod results;
pub mod task;
pub mod turn;

/// Takes the model's answer to a running task. `reads` are the pages it has
/// read, and `refused` why no action may be sent, by the member's send
/// settings.
pub fn take_answer(
    task: &mut Task,
    calls: Vec<Call>,
    text: &str,
    reads: &[Read],
    refused: Option<&str>,
) {
    task.take_calls(calls, text, |state, call| {
        if call.name == SAVE_CARD {
            return Some(
                match results::save(&mut state.findings, reads, &call.input) {
                    Ok(said) => json!({ "id": call.id, "content": said, "error": false }),
                    Err(why) => refusal(&call.id, &why),
                },
            );
        }
        if !protocol::is_action(&call.name) {
            let why = format!("There is no tool called {}.", call.name);
            return Some(refusal(&call.id, &why));
        }
        let why = refused.filter(|_| call.name != "finish")?;
        Some(refusal(&call.id, why))
    });
}

/// The browser actions and [`SAVE_CARD`] as tools for the model.
pub fn tools() -> Vec<Value> {
    let mut tools = protocol::tools();
    tools.push(results::definition());
    tools
}
