//! The date phrase parser for clients/app/src/date_phrases.ts. Notes are
//! parsed on the device, so their text never goes to the server for this.
//! Offsets in and out are UTF-16 code units, as JavaScript strings count.
use aquamarine_core::dates::{DateOrder, DatePhrase, phrases};
use chrono::NaiveDate;
use serde_json::{Value, json};
use wasm_bindgen::prelude::wasm_bindgen;

/// The phrases in `text` as a JSON array of `DatePhrase` (date_phrases.ts).
/// `today` is YYYY-MM-DD; `order` is "mdy", "dmy" or empty.
#[wasm_bindgen]
pub fn date_phrases(text: &str, today: &str, order: &str) -> String {
    let Ok(today) = NaiveDate::parse_from_str(today, "%Y-%m-%d") else {
        return "[]".into();
    };
    let order = match order {
        "mdy" => Some(DateOrder::MonthDay),
        "dmy" => Some(DateOrder::DayMonth),
        _ => None,
    };
    let units = Utf16Offsets::new(text);
    let found: Vec<Value> = phrases(text, today, order)
        .iter()
        .map(|p| to_json(p, &units))
        .collect();
    Value::Array(found).to_string()
}

fn to_json(p: &DatePhrase, units: &Utf16Offsets) -> Value {
    let clock = |t: chrono::NaiveTime| t.format("%H:%M").to_string();
    let mut out = json!({
        "from": units.at(p.from),
        "to": units.at(p.to),
        "date": p.date.map(|d| d.format("%Y-%m-%d").to_string()),
        "time": p.time.map(clock),
        "day": p.day.map(|d| d.as_str()),
    });
    if let Some(end) = p.end {
        out["end"] = json!(clock(end));
    }
    out
}

/// UTF-16 offsets of a string's byte offsets.
struct Utf16Offsets {
    /// (byte offset, UTF-16 offset) at each character that is not ASCII.
    marks: Vec<(usize, usize)>,
}

impl Utf16Offsets {
    fn new(text: &str) -> Self {
        let mut marks = Vec::new();
        let mut shift = 0;
        for (at, ch) in text.char_indices() {
            if !ch.is_ascii() {
                shift += ch.len_utf8() - ch.len_utf16();
                marks.push((at + ch.len_utf8(), at + ch.len_utf8() - shift));
            }
        }
        Self { marks }
    }

    fn at(&self, byte: usize) -> usize {
        match self.marks.partition_point(|&(at, _)| at <= byte) {
            0 => byte,
            i => {
                let (at, unit) = self.marks[i - 1];
                unit + (byte - at)
            }
        }
    }
}
