//! Facts: what a record's own fields say about it, and what the lines of a note
//! say about whoever wrote it, a person or a project ([`Reader`]).
use serde_json::Value;

mod outdated;
mod period;
mod read;
mod told;

pub use outdated::{Dated, outdated_by, upsets};
pub use read::{Fact, Reader, Subject, key_of, plain, words_of};
pub use told::{Claim, RELATIONS, Told};

pub const VALUE_CHARS: usize = 200;
/// The most of a record's yearly and other dates that are facts.
const DATES: usize = 10;

/// What one field of a record says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Own {
    pub relation: &'static str,
    /// For `part_of`, the reference of the other record.
    pub value: String,
    /// As the record has it: a day, a month, a year or `--MM-DD`.
    pub from: Option<String>,
    /// It happened on a day, and holds no longer than that.
    pub event: bool,
}

/// The fields with a fact in a text, by the kind of record. What isn't in
/// here, such as contacts, debts and food, is not told as a fact.
const FIELDS: [(&str, &str, &str); 6] = [
    ("people/people", "company", "works_at"),
    ("people/people", "job", "job"),
    ("people/people", "birthday", "birthday"),
    ("entities/entities", "category", "category"),
    ("entities/entities", "address", "address"),
    ("entities/entities", "part_of", "part_of"),
];

/// The facts in the fields of a record of `kind`, `<extension>/<collection>`,
/// what happened last, the newest first.
pub fn of_record(kind: &str, data: &Value) -> Vec<Own> {
    let text = |value: &Value| one_line(value.as_str().unwrap_or_default());
    let own = |relation, value: &Value, from: &Value, event| Own {
        relation,
        value: text(value),
        from: Some(text(from)).filter(|from| !from.is_empty()),
        event,
    };
    let list = |field: &str| data[field].as_array().into_iter().flatten();
    let mut found: Vec<Own> = FIELDS
        .iter()
        .filter(|(of, ..)| *of == kind)
        .map(|(_, field, relation)| own(relation, &data[field], &Value::Null, false))
        .collect();
    if kind == "people/people" {
        let close = &data["close"];
        found.push(own("close", &close["kind"], &close["since"], false));
        let dates = list("dates").take(DATES);
        found.extend(dates.map(|date| own("date", &date["label"], &date["date"], false)));
        let mut events: Vec<Own> = list("life_events")
            .map(|event| own("life_event", &event["label"], &event["date"], true))
            .collect();
        events.sort_by(|a, b| b.from.cmp(&a.from));
        found.extend(events);
    }
    found.retain(|fact| !fact.value.is_empty());
    found
}

/// `text` on one line, cut to the length of a value.
pub fn one_line(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(VALUE_CHARS - 1) {
        Some((at, _)) if text.chars().count() > VALUE_CHARS => format!("{}…", &text[..at]),
        _ => text,
    }
}
