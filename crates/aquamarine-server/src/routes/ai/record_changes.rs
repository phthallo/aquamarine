//! What an update of an extension's record changes, in the words of its
//! summary: "Priya Raman, 22 Dec: date to 21 Dec".
use std::collections::HashMap;

use chrono::{Datelike, NaiveDate, TimeZone};
use chrono_tz::Tz;
use serde_json::{Map, Value};

use crate::{params, time};

/// The longest text `toolbox::quoted` leaves whole.
const LINE: usize = 80;
const NAME: usize = 40;
const VALUE: usize = 40;

/// What an update does to its record, as far as the server can read it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Effect {
    /// The record is encrypted or not there.
    Unknown,
    Nothing,
    Changes,
    /// A list ends up without an item it had.
    DropsItems,
}

/// One changed field, in full and without its new value.
struct Change {
    full: String,
    short: String,
    drops: bool,
}

/// How values are written: the collection's field schemas, the names of the
/// records an id can stand for, and the member's time zone.
pub(super) struct Words<'a> {
    pub(super) fields: &'a Value,
    pub(super) names: &'a HashMap<String, String>,
    pub(super) zone: Tz,
}

/// The record's `name`, then each field of `args` that differs from
/// `before`. What a list loses comes first, and values are left out before
/// the line is cut, so that a change never goes unseen.
pub(super) fn line(
    name: Option<&str>,
    before: &Map<String, Value>,
    args: &Map<String, Value>,
    words: &Words,
) -> (String, Effect) {
    let changes = words.changes(before, args);
    let head = name
        .map(|name| format!("{}: ", cut(name, NAME)))
        .unwrap_or_default();
    if changes.is_empty() {
        return (format!("{head}no changes"), Effect::Nothing);
    }
    let effect = if changes.iter().any(|change| change.drops) {
        Effect::DropsItems
    } else {
        Effect::Changes
    };
    let mut texts: Vec<&str> = changes.iter().map(|c| c.short.as_str()).collect();
    for (at, change) in changes.iter().enumerate() {
        texts[at] = &change.full;
        if head.chars().count() + texts.join(", ").chars().count() > LINE {
            texts[at] = &change.short;
        }
    }
    (head + &texts.join(", "), effect)
}

/// A value's text and, for an object, its date, kind or the like.
type Shown = (String, Option<String>);

fn with_detail((text, detail): &Shown) -> String {
    match detail {
        Some(detail) => format!("{text} ({detail})"),
        None => text.clone(),
    }
}

impl Words<'_> {
    fn changes(&self, before: &Map<String, Value>, args: &Map<String, Value>) -> Vec<Change> {
        let mut lost = Vec::new();
        let mut rest = Vec::new();
        for (key, value) in args.iter().filter(|(key, _)| *key != "id") {
            let old = before.get(key).unwrap_or(&Value::Null);
            if old == value || (!params::present(old) && !params::present(value)) {
                continue;
            }
            let schema = &self.fields[key.as_str()];
            let label = label(key, schema);
            if let Value::Array(items) = value {
                let had = old.as_array().map(Vec::as_slice).unwrap_or_default();
                let mut gone = self.only_in(had, items, &schema["items"]);
                let (edited, new): (Vec<_>, Vec<_>) = self
                    .only_in(items, had, &schema["items"])
                    .into_iter()
                    .partition(|item| {
                        let same = |g: &Option<Shown>| match (g, item) {
                            (Some(g), Some(item)) => g.0 == item.0,
                            _ => false,
                        };
                        let at = gone.iter().position(same);
                        at.map(|at| gone.remove(at)).is_some()
                    });
                if gone.is_empty() && edited.is_empty() && new.is_empty() {
                    rest.push(changed(&label));
                }
                let brief = |(text, _): &Shown| text.clone();
                lost.extend(
                    list_change(&gone, brief, &format!("removed from {label}")).map(|change| {
                        Change {
                            drops: true,
                            ..change
                        }
                    }),
                );
                rest.extend(list_change(
                    &edited,
                    with_detail,
                    &format!("changed in {label}"),
                ));
                rest.extend(list_change(&new, with_detail, &format!("added to {label}")));
                continue;
            }
            if !params::present(value) && !value.is_boolean() {
                lost.push(Change {
                    full: format!("{label} removed"),
                    short: format!("{label} removed"),
                    drops: old.is_array(),
                });
                continue;
            }
            let text = self
                .value(value, schema)
                .filter(|text| self.value(old, schema).as_ref() != Some(text));
            rest.push(match text {
                Some(text) => Change {
                    full: format!("{label} to {}", with_detail(&text)),
                    short: label,
                    drops: false,
                },
                None => changed(&label),
            });
        }
        lost.extend(rest);
        lost
    }

    /// The items of `list` that `other` lacks.
    fn only_in(&self, list: &[Value], other: &[Value], schema: &Value) -> Vec<Option<Shown>> {
        list.iter()
            .filter(|item| !other.contains(item))
            .map(|item| self.value(item, schema))
            .collect()
    }

    /// `None` for an id with no known name and an object with no text.
    fn value(&self, value: &Value, schema: &Value) -> Option<Shown> {
        let text = match value {
            Value::Bool(true) => "yes".into(),
            Value::Bool(false) => "no".into(),
            Value::Number(number) => number.to_string(),
            Value::String(text) => self.text(text, schema)?,
            Value::Object(item) => {
                let shown = |key: &str| {
                    let text = item.get(key)?.as_str()?;
                    self.text(text, &schema["properties"][key])
                };
                let ids = item.keys().map(String::as_str);
                let text = ids
                    .filter(|key| key.ends_with("_id"))
                    .chain(["name", "title", "value", "handle", "label", "kind"])
                    .chain(item.keys().map(String::as_str))
                    .find_map(shown)?;
                let detail = ["date", "kind"].into_iter().find_map(shown);
                return Some((text.clone(), detail.filter(|detail| *detail != text)));
            }
            _ => return None,
        };
        Some((text, None))
    }

    fn text(&self, text: &str, schema: &Value) -> Option<String> {
        if uuid::Uuid::parse_str(text).is_ok() {
            return self.names.get(text).map(|name| cut(name, VALUE));
        }
        if let Some(label) = schema["x-labels"][text].as_str() {
            return Some(cut(label, VALUE));
        }
        if schema["enum"].is_array() {
            return Some(cut(&text.replace('_', " "), VALUE));
        }
        if let Ok(day) = NaiveDate::parse_from_str(text, "%Y-%m-%d") {
            return Some(self.day(day));
        }
        // A day of any year, as People keeps a birthday; 2000 has 29 February.
        if let Some(day) = text
            .strip_prefix("--")
            .and_then(|day| NaiveDate::parse_from_str(&format!("2000-{day}"), "%Y-%m-%d").ok())
        {
            return Some(day.format("%-d %b").to_string());
        }
        if schema["format"] == "date-time"
            && let Some(at) = time::parse_time(text, self.zone)
        {
            let at = self.zone.from_utc_datetime(&at);
            return Some(format!(
                "{} {}",
                self.day(at.date_naive()),
                at.format("%H:%M")
            ));
        }
        Some(cut(text, VALUE)).filter(|text| !text.is_empty())
    }

    fn day(&self, day: NaiveDate) -> String {
        let this_year = day.year() == time::today(self.zone).year();
        day.format(if this_year { "%-d %b" } else { "%-d %b %Y" })
            .to_string()
    }
}

/// What happened to `items` of a list, by name in full and as a count in
/// short; none when there are none.
fn list_change(
    items: &[Option<Shown>],
    show: impl Fn(&Shown) -> String,
    what: &str,
) -> Option<Change> {
    let short = format!("{} {what}", items.len());
    let texts: Option<Vec<String>> = items.iter().map(|i| i.as_ref().map(&show)).collect();
    let full = texts.map_or_else(
        || short.clone(),
        |texts| format!("{} {what}", texts.join(" and ")),
    );
    (!items.is_empty()).then_some(Change {
        full,
        short,
        drops: false,
    })
}

fn changed(label: &str) -> Change {
    let text = format!("{label} changed");
    Change {
        full: text.clone(),
        short: text,
        drops: false,
    }
}

/// A field's title in its schema, or its key as words. It stands inside a
/// line, so only an abbreviation such as "DOI" keeps its capital.
fn label(key: &str, schema: &Value) -> String {
    if key == "person_ids" {
        return "people".into();
    }
    let title = schema["title"].as_str().filter(|t| !params::blank(t));
    let words = title.map_or_else(
        || {
            key.trim_end_matches("_ids")
                .trim_end_matches("_id")
                .replace(['_', '-'], " ")
        },
        String::from,
    );
    let mut chars = words.chars();
    match (chars.next(), chars.next()) {
        (Some(_), Some(second)) if second.is_uppercase() => words,
        (Some(first), _) => first.to_lowercase().chain(words.chars().skip(1)).collect(),
        _ => words,
    }
}

/// `text` on one line, at most `most` characters, without the marks that
/// `quoted` puts around the whole.
fn cut(text: &str, most: usize) -> String {
    let line = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(['“', '”'], "\"");
    if line.chars().count() <= most {
        return line;
    }
    let kept: String = line.chars().take(most - 3).collect();
    format!("{}...", kept.trim_end())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const ANA: &str = "0b0f2a53-2f6e-4a0e-9a4e-1f2f3c4d5e6f";

    #[test]
    fn the_line_names_each_changed_field_and_what_a_list_loses() {
        let fields = json!({
            "date": { "type": "string" },
            "due": { "type": "string", "title": "Due" },
            "doi": { "type": "string", "title": "DOI" },
            "kind": { "enum": ["met", "in_person"], "x-labels": { "met": "Met up" } },
            "life_events": { "type": "array" },
        });
        let names = HashMap::from([(ANA.to_string(), "Ana Silva".to_string())]);
        let words = Words {
            fields: &fields,
            names: &names,
            zone: chrono_tz::UTC,
        };
        let moved = json!({ "label": "Moved to Leeds", "date": "2019-03-01" });
        let job = json!({ "label": "New job", "date": "2020-05-02" });
        let long = "a very long note about the weekend away in the hills";
        let cases = [
            (
                json!({ "date": "2019-12-22", "summary": "Called" }),
                json!({ "id": ANA, "date": "2019-12-21", "summary": "Called" }),
                "Maya: date to 21 Dec 2019",
            ),
            (
                json!({ "life_events": [moved] }),
                json!({ "life_events": [moved, job] }),
                "Maya: New job (2 May 2020) added to life events",
            ),
            (
                json!({ "life_events": [moved], "due": "2019-01-01" }),
                json!({ "due": "2019-01-02", "life_events": [job] }),
                "Maya: Moved to Leeds removed from life events, due, 1 added to life events",
            ),
            (
                json!({ "life_events": [moved] }),
                json!({ "life_events": [{ "label": "Moved to Leeds", "date": "2019-03-08" }] }),
                "Maya: Moved to Leeds (8 Mar 2019) changed in life events",
            ),
            (
                json!({ "person_ids": [] }),
                json!({ "person_ids": [ANA] }),
                "Maya: Ana Silva added to people",
            ),
            (
                json!({ "person_ids": [ANA] }),
                json!({ "person_ids": ["1b0f2a53-2f6e-4a0e-9a4e-1f2f3c4d5e6f"] }),
                "Maya: Ana Silva removed from people, 1 added to people",
            ),
            (
                json!({ "kind": "in_person", "doi": "10.1/a", "food": "Nuts" }),
                json!({ "kind": "met", "doi": "10.1/b", "food": null }),
                "Maya: food removed, DOI to 10.1/b, kind to Met up",
            ),
            (
                json!({ "birthday": "--05-01", "settled": true }),
                json!({ "birthday": "--05-12", "settled": false }),
                "Maya: birthday to 12 May, settled to no",
            ),
            (
                json!({}),
                json!({ "notes": long, "pets": long }),
                "Maya: notes to a very long note about the weekend aw..., pets",
            ),
            (
                json!({ "close": { "kind": "friend" } }),
                json!({ "close": { "kind": "friend", "summary": "Old friends" } }),
                "Maya: close changed",
            ),
            (
                json!({ "date": "2019-12-22" }),
                json!({ "date": "2019-12-22", "notes": "" }),
                "Maya: no changes",
            ),
        ];
        for (before, args, want) in cases {
            let (line, _) = line(
                Some("Maya"),
                before.as_object().unwrap(),
                args.as_object().unwrap(),
                &words,
            );
            assert_eq!(line, want);
        }
    }
}
