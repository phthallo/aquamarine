//! What the client (`clients/app/src/wasm_runs.ts`) needs for an AI run that
//! it drives itself where notes are end-to-end encrypted. Its own module, so
//! that no start of the app loads it. Values are JSON; input that can't be
//! read finds nothing.
use aquamarine_core::browser_task::{self, driver::Driver, results, turn};
use aquamarine_core::note_agents::{in_place, passes};
use serde_json::{Value, json};
use wasm_bindgen::JsError;
use wasm_bindgen::prelude::wasm_bindgen;

/// A browser task that this app runs.
#[wasm_bindgen]
pub struct BrowserTaskDriver(Driver);

#[wasm_bindgen]
impl BrowserTaskDriver {
    /// `start` is `{ run, title, sites, own }` and `now` milliseconds since
    /// 1970. Fails on anything else.
    #[wasm_bindgen(constructor)]
    pub fn new(start: &str, now: f64) -> Result<BrowserTaskDriver, JsError> {
        Driver::new(start, now as i64)
            .map(Self)
            .ok_or_else(|| JsError::new("not a browser task"))
    }

    /// `Driver::step`: what happened and what comes of it.
    pub fn step(&mut self, happened: &str, now: f64) -> String {
        self.0.step(happened, now as i64).to_string()
    }

    /// The sites and choices the task starts with, for the model.
    pub fn choices(&self) -> String {
        self.0.choices()
    }
}

/// What a browser task's model is told first: `{ system, tools }`.
#[wasm_bindgen]
pub fn browser_task_offer() -> String {
    json!({ "system": turn::SYSTEM, "tools": browser_task::tools() }).to_string()
}

/// `turn::shorten` of a transcript, an array of messages.
#[wasm_bindgen]
pub fn browser_task_shorten(transcript: &str) -> String {
    let mut transcript: Vec<Value> = serde_json::from_str(transcript).unwrap_or_default();
    turn::shorten(&mut transcript);
    json!(transcript).to_string()
}

/// `results::place`: a canvas's body with the `cards` (an array of Markdown)
/// in a group named `title`, or an empty string when `body` is no canvas.
#[wasm_bindgen]
pub fn browser_task_place(body: &str, title: &str, cards: &str) -> String {
    let cards: Vec<String> = serde_json::from_str(cards).unwrap_or_default();
    results::place(body, title, &cards).unwrap_or_default()
}

/// `passes::over`: what a notes agent's rule pass `tool` proposes over the
/// notes this app opened (device_passes.ts), `opened` being a
/// `passes::Opened`. Answers an array of `passes::Proposal`.
#[wasm_bindgen]
pub fn note_pass(tool: &str, opened: &str) -> String {
    let opened = serde_json::from_str(opened).unwrap_or_default();
    json!(passes::over(tool, opened)).to_string()
}

/// `passes::replace_line`: fails with why the line can't be changed.
#[wasm_bindgen]
pub fn note_replace_line(body: &str, line: &str, text: &str) -> Result<String, JsError> {
    passes::replace_line(body, line, text).map_err(JsError::new)
}

/// `in_place::selection`: the lines of blocks `from` to `to` of `body`.
/// Fails with why there are none.
#[wasm_bindgen]
pub fn ask_selection(body: &str, from: usize, to: usize) -> Result<String, JsError> {
    in_place::selection(body, from, to).map_err(JsError::new)
}

/// `in_place::prompt`: what an agent asked about `lines` is told after its
/// instructions. An empty `ask` is none.
#[wasm_bindgen]
pub fn ask_prompt(title: &str, id: &str, ask: &str, lines: &str) -> String {
    in_place::prompt(title, id, Some(ask).filter(|a| !a.is_empty()), lines)
}

/// `in_place::changed`: fails with why the agent can't propose the change.
#[wasm_bindgen]
pub fn ask_changed(
    body: &str,
    lines: &str,
    tool: &str,
    line: &str,
    text: &str,
) -> Result<String, JsError> {
    in_place::changed(body, lines, tool, (line, text)).map_err(JsError::new)
}

/// `in_place::insert_after`: fails with why the text can't be added.
#[wasm_bindgen]
pub fn note_insert_after(body: &str, after: &str, text: &str) -> Result<String, JsError> {
    in_place::insert_after(body, after, text).map_err(JsError::new)
}
