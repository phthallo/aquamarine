//! A note published as a form (publication kind `form`): fields from an
//! extension collection's schema, and a visitor's answers, which become a
//! record of that collection marked as outside text. A collection the
//! server holds only as ciphertext can take no answers, since the server
//! cannot seal them.
use std::sync::LazyLock;

use chrono::NaiveDate;
use regex::Regex;
use serde_json::{Map, Number, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::changes::Changes;
use crate::json_schema::jsonb_order;
use crate::params;
use crate::routes::extension_records::{self, Records};
use crate::routes::extensions::{self, Install};
use crate::webhooks::Events;
use crate::{ApiError, AppState};

pub(crate) const KIND: &str = "form";
/// The most fields one form shows.
const MAX_FIELDS: usize = 30;
/// The longest text a visitor may send in one field, whatever the schema
/// allows.
const TEXT_LIMIT: usize = 5000;
/// Text longer than this gets a text area.
const LONG_TEXT: u64 = 200;
pub(crate) const SEALED: &str =
    "This collection is end-to-end encrypted, so a public form can't add to it";
static KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_-]{1,64}$").unwrap());

/// How a field takes its value.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Input {
    Text {
        long: bool,
        max: usize,
    },
    /// `date`, `email` or `url`.
    Typed(&'static str),
    Number {
        integer: bool,
        min: Option<f64>,
        max: Option<f64>,
    },
    Check,
    /// Each choice's value and label.
    Choice(Vec<(String, String)>),
}

/// One field of a form, from one property of the collection's schema.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Field {
    pub(crate) key: String,
    pub(crate) label: String,
    pub(crate) input: Input,
    pub(crate) required: bool,
}

/// The property's type: `type` itself, or the first besides "null" in a
/// list of types, as the app's `viewField` reads it. None is a string.
fn single_type(property: &Value) -> &str {
    match property.get("type") {
        Some(Value::String(kind)) => kind,
        Some(Value::Array(kinds)) => kinds
            .iter()
            .filter_map(Value::as_str)
            .find(|k| *k != "null")
            .unwrap_or("null"),
        _ => "string",
    }
}

/// An `enum`'s choices with their `x-labels`, when every value is text.
fn choices(property: &Value) -> Option<Option<Vec<(String, String)>>> {
    let all = property.get("enum")?.as_array()?;
    let labels = property.get("x-labels");
    Some(
        all.iter()
            .map(|v| {
                let value = v.as_str()?;
                let label = labels
                    .and_then(|l| l.get(value))
                    .and_then(Value::as_str)
                    .unwrap_or(value);
                Some((value.to_string(), label.to_string()))
            })
            .collect::<Option<Vec<_>>>()
            .filter(|c| !c.is_empty()),
    )
}

/// The field a property makes, when a form can show it. Follows the app's
/// `viewField` (`views/generic/model.js`) for labels and which properties
/// are fields.
fn field(key: &str, property: &Value, required: bool) -> Option<Field> {
    if !KEY.is_match(key) || !property.is_object() || property.get("$ref").is_some() {
        return None;
    }
    // Hidden, an image a form has no way to fill, or a link to a record,
    // which only a member may make.
    if property.get("x-ref").is_some()
        || property
            .get("x-input")
            .is_some_and(|i| ["hidden", "image", "note"].contains(&i.as_str().unwrap_or("")))
    {
        return None;
    }
    let input = match (single_type(property), choices(property)) {
        (_, Some(None)) => return None,
        (_, Some(Some(choices))) => Input::Choice(choices),
        ("string", None) => match property.get("format").and_then(Value::as_str) {
            Some("date") => Input::Typed("date"),
            Some("email") => Input::Typed("email"),
            Some("uri") => Input::Typed("url"),
            _ => {
                let max = property.get("maxLength").and_then(Value::as_u64);
                Input::Text {
                    long: max.is_none_or(|m| m > LONG_TEXT),
                    max: max.map_or(TEXT_LIMIT, |m| {
                        usize::try_from(m).unwrap_or(TEXT_LIMIT).min(TEXT_LIMIT)
                    }),
                }
            }
        },
        (kind @ ("number" | "integer"), _) => Input::Number {
            integer: kind == "integer",
            min: property.get("minimum").and_then(Value::as_f64),
            max: property.get("maximum").and_then(Value::as_f64),
        },
        ("boolean", _) => Input::Check,
        _ => return None,
    };
    Some(Field {
        key: key.to_string(),
        label: label(key, property),
        input,
        required,
    })
}

fn label(key: &str, property: &Value) -> String {
    property
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map_or_else(|| humanize(key), str::to_string)
}

/// `due_date` as "Due date", as the app's `viewHumanize` writes it
/// (`dueDate` stays "DueDate").
fn humanize(key: &str) -> String {
    let words = key
        .split(['_', '-'])
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = words.chars();
    chars.next().map_or_else(
        || key.to_string(),
        |first| first.to_uppercase().chain(chars).collect(),
    )
}

/// The fields of `schema` a form can show: those named in `chosen`, in
/// that order, or all of them in the order a stored schema keeps its keys
/// when it names none.
pub(crate) fn fields_of(schema: &Value, chosen: &[String]) -> Vec<Field> {
    let required: Vec<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|r| r.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let Some(properties) = schema.get("properties").and_then(Value::as_object) else {
        return Vec::new();
    };
    let make =
        |key: &String, property: &Value| field(key, property, required.contains(&key.as_str()));
    let fields: Vec<Field> = if chosen.is_empty() {
        jsonb_order(properties)
            .into_iter()
            .filter_map(|(key, property)| make(key, property))
            .collect()
    } else {
        let mut seen = Vec::new();
        chosen
            .iter()
            .filter(|key| {
                let first = !seen.contains(key);
                seen.push(*key);
                first
            })
            .filter_map(|key| make(key, properties.get(key)?))
            .collect()
    };
    fields.into_iter().take(MAX_FIELDS).collect()
}

/// The required fields of `schema` that `fields` leaves out.
fn missing<'a>(schema: &'a Value, fields: &[Field]) -> Vec<&'a str> {
    schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|name| !fields.iter().any(|f| f.key == *name))
        .collect()
}

/// `fields_of`, or nothing when they leave out a field the collection
/// requires, since the schema would refuse every answer.
pub(crate) fn answerable(schema: &Value, chosen: &[String]) -> Vec<Field> {
    let fields = fields_of(schema, chosen);
    if missing(schema, &fields).is_empty() {
        fields
    } else {
        Vec::new()
    }
}

/// The collections of `install` a form can add to.
pub(crate) fn collections(install: &Install) -> Vec<&String> {
    let mut names = install.collection_names();
    names.retain(|name| {
        !install.core()
            && !install.encrypted(name)
            && install
                .schema_for(name)
                .is_some_and(|schema| !answerable(schema, &[]).is_empty())
    });
    names
}

/// A form's settings, from the publication's `options`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Options {
    pub(crate) extension_id: String,
    pub(crate) collection: String,
    pub(crate) fields: Vec<String>,
}

impl Options {
    pub(crate) fn of(stored: &Value) -> Self {
        let text = |key: &str| {
            stored
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        Self {
            extension_id: text("extension_id"),
            collection: text("collection"),
            fields: stored
                .get("fields")
                .and_then(Value::as_array)
                .map(|f| {
                    f.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default(),
        }
    }
}

/// The collection a form adds to, while the form can add to it: installed,
/// not the core install, and not end-to-end encrypted.
pub(crate) async fn collection(
    conn: &mut PgConnection,
    account: Uuid,
    options: &Options,
) -> Result<Result<Install, String>, ApiError> {
    let install = if extensions::routable(&options.extension_id) {
        extensions::find(conn, account, &options.extension_id).await?
    } else {
        None
    };
    let Some(install) = install.filter(|i| !i.core() && i.collection(&options.collection)) else {
        return Ok(Err(
            "Choose a collection of an installed extension for the form".into(),
        ));
    };
    if install.encrypted(&options.collection) {
        return Ok(Err(SEALED.into()));
    }
    Ok(Ok(install))
}

/// What the publisher sent, checked against the collection: the fields
/// must be ones a form can show, and include every field the schema
/// requires. The extension may have changed since `stored` options were
/// checked: fields that can no longer be shown are left out, and newly
/// required ones are added.
pub(crate) async fn checked(
    conn: &mut PgConnection,
    account: Uuid,
    sent: &Map<String, Value>,
    stored: bool,
) -> Result<Value, ApiError> {
    let mut options = Options::of(&Value::Object(sent.clone()));
    let install = collection(conn, account, &options)
        .await?
        .map_err(|message| params::invalid(&[message]))?;
    let schema = install
        .schema_for(&options.collection)
        .unwrap_or(&Value::Null);
    if stored {
        let shown = fields_of(schema, &options.fields);
        if !shown.is_empty() {
            let required = missing(schema, &shown);
            let kept = shown.iter().map(|f| f.key.as_str());
            options.fields = kept.chain(required).map(str::to_string).collect();
        }
    }
    let fields = fields_of(schema, &options.fields);
    let missing = missing(schema, &fields);
    let properties = &schema["properties"];
    let hidden: Vec<String> = missing
        .iter()
        .filter(|name| fields_of(schema, &[(**name).to_string()]).is_empty())
        .map(|name| label(name, &properties[*name]))
        .collect();
    if !hidden.is_empty() {
        return Err(params::invalid(&[format!(
            "A form can't show {}, which the collection requires. Choose another collection.",
            hidden.join(", ")
        )]));
    }
    let unknown: Vec<&str> = options
        .fields
        .iter()
        .filter(|name| !fields.iter().any(|f| &f.key == *name))
        .map(String::as_str)
        .collect();
    if !unknown.is_empty() {
        return Err(params::invalid(&[format!(
            "A form can't show {}",
            unknown.join(", ")
        )]));
    }
    if fields.is_empty() {
        return Err(params::invalid(&[
            "This collection has no fields a form can show".to_string(),
        ]));
    }
    if !missing.is_empty() {
        return Err(params::invalid(&[format!(
            "The form must include every required field: {}",
            missing.join(", ")
        )]));
    }
    Ok(json!({
        "extension_id": options.extension_id,
        "collection": options.collection,
        "fields": fields.iter().map(|f| f.key.clone()).collect::<Vec<_>>(),
    }))
}

/// A visitor's answers read against the form's fields: the record's data,
/// or what is wrong, by field key. Text is cleaned of hidden characters.
pub(crate) fn read(
    fields: &[Field],
    sent: &Map<String, Value>,
) -> Result<Map<String, Value>, Vec<(String, String)>> {
    let mut data = Map::new();
    let mut errors = Vec::new();
    for field in fields {
        let raw = sent.get(&field.key).map(params::to_s).unwrap_or_default();
        let wrong = |message: &str| (field.key.clone(), message.to_string());
        if field.input == Input::Check {
            data.insert(field.key.clone(), json!(!raw.is_empty()));
            continue;
        }
        let text = match &field.input {
            Input::Text { long: true, .. } => {
                aquamarine_core::untrusted::clean(&raw.replace("\r\n", "\n"))
                    .trim()
                    .to_string()
            }
            _ => aquamarine_core::untrusted::clean(&raw)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" "),
        };
        if text.is_empty() {
            if field.required {
                errors.push(wrong("Fill this in."));
            }
            continue;
        }
        let value = match &field.input {
            Input::Text { max, .. } => {
                if text.chars().count() > *max {
                    errors.push(wrong(&format!("Use at most {max} characters.")));
                    continue;
                }
                json!(text)
            }
            Input::Typed("date") => match NaiveDate::parse_from_str(&text, "%Y-%m-%d") {
                Ok(_) => json!(text),
                Err(_) => {
                    errors.push(wrong("Enter a date, like 2027-01-31."));
                    continue;
                }
            },
            Input::Typed("email") if !text.contains('@') || text.len() > 254 => {
                errors.push(wrong("Enter an email address, like name@example.com."));
                continue;
            }
            Input::Typed("url")
                if !(text.starts_with("https://") || text.starts_with("http://"))
                    || text.len() > 2000 =>
            {
                errors.push(wrong("Enter an address starting with https://."));
                continue;
            }
            Input::Typed(_) => json!(text),
            Input::Choice(choices) => {
                if !choices.iter().any(|(value, _)| *value == text) {
                    errors.push(wrong("Pick one of the choices."));
                    continue;
                }
                json!(text)
            }
            Input::Number { integer, min, max } => {
                let number = text.parse::<f64>().ok().filter(|n| n.is_finite());
                let number = number.filter(|n| !*integer || n.fract() == 0.0);
                let Some(number) = number else {
                    errors.push(wrong(if *integer {
                        "Enter a whole number."
                    } else {
                        "Enter a number."
                    }));
                    continue;
                };
                if min.is_some_and(|m| number < m) || max.is_some_and(|m| number > m) {
                    let range = match (min, max) {
                        (Some(a), Some(b)) => format!("from {a} to {b}"),
                        (Some(a), None) => format!("of at least {a}"),
                        (None, Some(b)) => format!("of at most {b}"),
                        (None, None) => String::new(),
                    };
                    errors.push(wrong(&format!("Enter a number {range}.")));
                    continue;
                }
                if *integer {
                    json!(number as i64)
                } else {
                    Number::from_f64(number).map_or(Value::Null, Value::Number)
                }
            }
            Input::Check => unreachable!("handled above"),
        };
        data.insert(field.key.clone(), value);
    }
    if errors.is_empty() {
        Ok(data)
    } else {
        Err(errors)
    }
}

/// Where a visitor's answers ended.
pub(crate) enum Answered {
    /// Saved; the events to send once the transaction commits.
    Saved(Events),
    /// The answers break the collection's schema in a way the fields do
    /// not show, or the collection is full.
    Refused(String),
    /// The form can no longer add to its collection.
    Closed,
}

/// Saves `data` as a new record of the form's collection, marked as
/// outside text, on `conn` (a transaction).
pub(crate) async fn save(
    conn: &mut PgConnection,
    state: &AppState,
    account: Uuid,
    options: &Options,
    data: Map<String, Value>,
) -> Result<Answered, ApiError> {
    let Ok(install) = collection(conn, account, options).await? else {
        return Ok(Answered::Closed);
    };
    let records = Records {
        account_id: account,
        zone: chrono_tz::UTC,
        install,
        collection: options.collection.clone(),
        keys: None,
        at_rest: state.at_rest.clone(),
    };
    let mut changes = Changes::new(account);
    let record = match extension_records::create(conn, &records, &mut changes, data, None).await {
        Ok(record) => record,
        Err(error) if error.status().is_client_error() => {
            let message = error.body()["error"]
                .as_str()
                .unwrap_or("The answers could not be saved")
                .to_string();
            return Ok(Answered::Refused(message));
        }
        Err(error) => return Err(error),
    };
    extension_records::mark_untrusted(conn, record.id).await?;
    Ok(Answered::Saved(changes.save(conn).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn schema() -> Value {
        json!({
            "type": "object",
            "required": ["name", "size"],
            "properties": {
                "name": { "type": "string", "maxLength": 80 },
                "dueDate": { "type": "string", "format": "date" },
                "notes": { "type": ["string", "null"] },
                "size": { "type": "string", "enum": ["S", "M", "L"], "title": "Shirt size",
                          "x-labels": { "S": "Small" } },
                "guests": { "type": "integer", "minimum": 0, "maximum": 4 },
                "vegan": { "type": "boolean" },
                "tags": { "type": "array", "items": { "type": "string" } },
                "photo": { "type": "string", "x-input": "image" },
                "host_id": { "type": "string", "x-ref": "people/people" },
                "rank": { "type": "integer", "enum": [1, 2] },
                "bad key": { "type": "string" },
            }
        })
    }

    #[test]
    fn a_schema_gives_the_fields_a_form_can_show_in_stored_key_order() {
        let fields = fields_of(&schema(), &[]);
        let shown: Vec<(&str, &str, bool)> = fields
            .iter()
            .map(|f| (f.key.as_str(), f.label.as_str(), f.required))
            .collect();
        assert_eq!(
            shown,
            [
                ("name", "Name", true),
                ("size", "Shirt size", true),
                ("notes", "Notes", false),
                ("vegan", "Vegan", false),
                ("guests", "Guests", false),
                ("dueDate", "DueDate", false),
            ]
        );
        assert_eq!(
            fields[1].input,
            Input::Choice(vec![
                ("S".into(), "Small".into()),
                ("M".into(), "M".into()),
                ("L".into(), "L".into())
            ])
        );
        assert_eq!(
            fields[0].input,
            Input::Text {
                long: false,
                max: 80
            }
        );
        assert_eq!(
            fields[2].input,
            Input::Text {
                long: true,
                max: TEXT_LIMIT
            }
        );
        let chosen = fields_of(
            &schema(),
            &["size".into(), "name".into(), "size".into(), "tags".into()],
        );
        assert_eq!(
            chosen.iter().map(|f| f.key.as_str()).collect::<Vec<_>>(),
            ["size", "name"]
        );
    }

    #[test]
    fn answers_are_cleaned_and_checked_against_their_fields() {
        let fields = fields_of(&schema(), &[]);
        let sent = json!({
            "name": " Sam\u{200b} Lee ", "size": "M", "guests": "2", "vegan": "1",
            "notes": "Line one\r\n<!-- hide -->Line two", "dueDate": ""
        });
        let data = read(&fields, sent.as_object().unwrap()).unwrap();
        assert_eq!(
            Value::Object(data),
            json!({ "name": "Sam Lee", "size": "M", "guests": 2, "vegan": true, "notes": "Line one\nLine two" })
        );

        let wrong =
            json!({ "name": "x".repeat(81), "size": "XL", "guests": "2.5", "dueDate": "soon" });
        let errors = read(&fields, wrong.as_object().unwrap()).unwrap_err();
        let keys: Vec<&str> = errors.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, ["name", "size", "guests", "dueDate"]);
        let out_of_range = json!({ "name": "Sam", "size": "S", "guests": "9" });
        let errors = read(&fields, out_of_range.as_object().unwrap()).unwrap_err();
        assert_eq!(
            errors,
            [(
                "guests".to_string(),
                "Enter a number from 0 to 4.".to_string()
            )]
        );
    }
}
