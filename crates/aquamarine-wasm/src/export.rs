//! The files clients/app/src/exports.ts makes, written as the server
//! writes them: CSV, and iCalendar documents like a saved view's feed.
use aquamarine_core::{csv, ics};
use serde_json::Value;
use wasm_bindgen::prelude::wasm_bindgen;

/// `rows` is a JSON list of rows, each a list of strings, the header
/// first. Anything else writes an empty file.
#[wasm_bindgen]
pub fn csv_write(rows: &str) -> String {
    let Ok(rows) = serde_json::from_str::<Vec<Vec<String>>>(rows) else {
        return String::new();
    };
    let Some((header, rows)) = rows.split_first() else {
        return String::new();
    };
    csv::write(header, rows)
}

/// The tasks with a day and the event occurrences, both JSON lists, as
/// `ics::task_event` and `ics::calendar_event` read them, as one calendar
/// named `name`. `host` ends each UID.
#[wasm_bindgen]
pub fn ics_write(name: &str, tasks: &str, events: &str, host: &str) -> String {
    let list = |text: &str| serde_json::from_str::<Vec<Value>>(text).unwrap_or_default();
    let mut found: Vec<ics::Event> = list(tasks)
        .iter()
        .filter_map(|t| ics::task_event(t, host))
        .collect();
    found.extend(
        list(events)
            .iter()
            .filter_map(|e| ics::calendar_event(e, "", host)),
    );
    ics::write(name, &found)
}
