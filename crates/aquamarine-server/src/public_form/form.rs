//! A note published as a form (publication kind `form`): fields from an
//! extension collection's schema, and a visitor's answers, which become a
//! record of that collection marked as outside text. A collection the
//! server holds only as ciphertext can take no answers, since the server
//! cannot seal them.
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

use chrono::NaiveDate;
use regex::Regex;
use serde_json::{Map, Number, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::changes::Changes;
use crate::json_schema::jsonb_order;
use crate::params::{self, Params};
use crate::routes::extension_records::{self, Records};
use crate::routes::extensions::{self, Install};
use crate::webhooks::Events;
use crate::{ApiError, AppState, time};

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

impl Input {
    /// The name the form posts for it, which tells a later Send whether the
    /// visitor answered the question as it is now.
    pub(crate) fn kind(&self) -> &'static str {
        match self {
            Self::Text { .. } => "text",
            Self::Typed(kind) => kind,
            Self::Number { .. } => "number",
            Self::Check => CHECK,
            Self::Choice(_) => CHOICE,
        }
    }

    /// The label of each choice that isn't its value, as the form posts them:
    /// a later Send names a choice the question no longer has with it.
    pub(crate) fn labels(&self) -> Option<String> {
        let Self::Choice(choices) = self else {
            return None;
        };
        let labels: Map<String, Value> = choices
            .iter()
            .filter(|(value, label)| value != label)
            .map(|(value, label)| (value.clone(), json!(label)))
            .collect();
        (!labels.is_empty()).then(|| Value::Object(labels).to_string())
    }
}

const CHECK: &str = "check";
const CHOICE: &str = "choice";
/// What a ticked box sends.
pub(crate) const TICKED: &str = "1";
/// The error of a field that is not the one the visitor answered.
pub(crate) const CHANGED: &str = "This question has changed.";

/// What a visitor sent, by field key.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Sent {
    values: Map<String, Value>,
    /// The kind of the field each value was typed in ([`Input::kind`]).
    kinds: Map<String, Value>,
    /// The [`Input::labels`] of the choices it was picked from.
    labels: Map<String, Value>,
    /// An earlier answer that the field could not show ([`Sent::given`]).
    given: Map<String, Value>,
}

impl Sent {
    pub(crate) fn of(params: &Params) -> Self {
        let map = |name| {
            params
                .get(name)
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default()
        };
        Self {
            values: map("field"),
            kinds: map("shown"),
            labels: map("labels"),
            given: map("given"),
        }
    }

    pub(crate) fn value(&self, key: &str) -> String {
        self.values.get(key).map(params::to_s).unwrap_or_default()
    }

    fn kind(&self, key: &str) -> Option<&str> {
        self.kinds.get(key).and_then(Value::as_str)
    }

    /// The value as the visitor would read it, or the earlier one when they
    /// left the field empty since.
    fn text(&self, key: &str) -> String {
        let value = self.value(key).trim().to_string();
        match self.kind(key) {
            _ if value.is_empty() => {
                let given = self.given.get(key).map(params::to_s);
                given.unwrap_or_default().trim().to_string()
            }
            Some(CHECK) if value == TICKED => "Yes".into(),
            Some(CHOICE) => self.picked(key).unwrap_or(value),
            _ => value,
        }
    }

    /// The label the visitor picked, when the field was a choice.
    fn picked(&self, key: &str) -> Option<String> {
        if self.kind(key) != Some(CHOICE) {
            return None;
        }
        let value = self.value(key);
        let labels = self
            .labels
            .get(key)
            .and_then(Value::as_str)
            .and_then(|labels| serde_json::from_str::<Value>(labels).ok());
        let label = labels.and_then(|labels| Some(labels.get(&value)?.as_str()?.to_string()));
        Some(label.unwrap_or(value))
    }

    /// The answer to show beside `field`, when its control doesn't hold it.
    pub(crate) fn given(&self, field: &Field) -> Option<String> {
        let shown = !self.value(&field.key).is_empty() && self.fits(field);
        Some(self.text(&field.key)).filter(|text| !shown && !text.is_empty())
    }

    /// Whether the visitor answered another kind of field than `field` is
    /// now, or picked a choice that has another label now. A box counts
    /// without a value, since an unticked one is an answer.
    pub(crate) fn changed(&self, field: &Field) -> bool {
        let value = self.value(&field.key);
        let was = self.kind(&field.key);
        let boxed = field.input == Input::Check;
        let picked = self.picked(&field.key);
        let relabelled = |(choice, label): &(String, String)| {
            *choice == value && picked.as_ref().is_some_and(|picked| picked != label)
        };
        matches!(&field.input, Input::Choice(choices) if choices.iter().any(relabelled))
            || (was != Some(field.input.kind())
                && (boxed || was == Some(CHECK) || !value.trim().is_empty()))
            || (boxed && !value.is_empty() && value != TICKED)
    }

    /// Whether the control of `field` can show the value as the visitor read
    /// it. A browser leaves a date, number or choice empty when it can't read
    /// the value.
    pub(crate) fn fits(&self, field: &Field) -> bool {
        let value = self.value(&field.key);
        let was_box = self.kind(&field.key) == Some(CHECK);
        let picked = self.picked(&field.key);
        value.is_empty()
            || match &field.input {
                Input::Check => was_box && value == TICKED,
                _ if was_box => false,
                Input::Choice(choices) => choices.iter().any(|(choice, label)| {
                    *choice == value && picked.as_ref().is_none_or(|picked| picked == label)
                }),
                _ if picked.as_ref().is_some_and(|picked| *picked != value) => false,
                Input::Text { long: true, .. } => true,
                Input::Text { .. } | Input::Typed("email" | "url") => !value.contains(['\r', '\n']),
                Input::Typed(_) => NaiveDate::parse_from_str(&value, "%Y-%m-%d").is_ok(),
                Input::Number { .. } => {
                    !value.starts_with('+') && value.parse::<f64>().is_ok_and(f64::is_finite)
                }
            }
    }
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
/// when it names none. Past [`MAX_FIELDS`], optional ones are left out first.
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
    let mut fields: Vec<Field> = if chosen.is_empty() {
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
    let mut room = MAX_FIELDS.saturating_sub(fields.iter().filter(|f| f.required).count());
    fields.retain(|f| {
        let fits = f.required || room > 0;
        if !f.required {
            room = room.saturating_sub(1);
        }
        fits
    });
    fields.truncate(MAX_FIELDS);
    fields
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
fn answerable(schema: &Value, chosen: &[String]) -> Vec<Field> {
    let fields = fields_of(schema, chosen);
    if missing(schema, &fields).is_empty() {
        fields
    } else {
        Vec::new()
    }
}

/// The keys a form of `chosen` fields has after the collection's schema
/// changed: the chosen ones a form can still show, then those the schema has
/// come to require.
fn renewed(schema: &Value, chosen: &[String]) -> Vec<String> {
    if chosen.is_empty() {
        return Vec::new();
    }
    let required = missing(schema, &fields_of(schema, chosen));
    let keys: Vec<String> = chosen
        .iter()
        .cloned()
        .chain(required.into_iter().map(str::to_string))
        .collect();
    fields_of(schema, &keys)
        .into_iter()
        .map(|f| f.key)
        .collect()
}

/// The labels of the fields the form gets when its note is published again,
/// when none of the chosen ones are left and it would get every field.
pub(crate) async fn replacements(
    conn: &mut PgConnection,
    account: Uuid,
    options: &Options,
) -> Result<Vec<String>, ApiError> {
    let Ok(install) = collection(conn, account, options).await? else {
        return Ok(Vec::new());
    };
    let Some(schema) = install.schema_for(&options.collection) else {
        return Ok(Vec::new());
    };
    if options.fields.is_empty() || !renewed(schema, &options.fields).is_empty() {
        return Ok(Vec::new());
    }
    let fields = answerable(schema, &[]);
    Ok(fields.into_iter().map(|f| f.label).collect())
}

/// The fields a published form of `options` shows and reads, or nothing
/// while it can take no answers. A form none of whose chosen fields are left
/// closes unless the schema has come to require one it can show, since the
/// publisher chose none of the others.
fn open_fields(schema: &Value, options: &Options) -> Vec<Field> {
    let keys = renewed(schema, &options.fields);
    if keys.is_empty() && !options.fields.is_empty() {
        return Vec::new();
    }
    answerable(schema, &keys)
}

/// The collection's schema (null while the form can't add to it) and
/// [`open_fields`].
pub(crate) async fn current(
    conn: &mut PgConnection,
    account: Uuid,
    options: &Options,
) -> Result<(Value, Vec<Field>), ApiError> {
    let schema = collection(conn, account, options)
        .await?
        .ok()
        .and_then(|install| install.schema_for(&options.collection).cloned())
        .unwrap_or(Value::Null);
    let fields = open_fields(&schema, options);
    Ok((schema, fields))
}

/// What a visitor sent for fields that are not among `fields`, as labels and
/// values in the form's order. A label comes from the schema only for a
/// chosen field a form can show, since other titles are not public.
pub(crate) fn unshown(
    schema: &Value,
    options: &Options,
    fields: &[Field],
    sent: &Sent,
) -> Vec<(String, String)> {
    let chosen = &options.fields;
    let earlier = sent.given.keys();
    let mut keys: Vec<&String> = sent
        .values
        .keys()
        .chain(earlier.filter(|key| !sent.values.contains_key(*key)))
        .filter(|key| KEY.is_match(key) && !fields.iter().any(|f| f.key == **key))
        .collect();
    keys.sort_by_key(|key| chosen.iter().position(|c| c == *key).unwrap_or(usize::MAX));
    keys.into_iter()
        .filter_map(|key| {
            let value = sent.text(key);
            if value.is_empty() {
                return None;
            }
            let label = schema["properties"]
                .get(key)
                .filter(|_| chosen.contains(key))
                .and_then(|property| field(key, property, false))
                .map_or_else(|| humanize(key), |field| field.label);
            Some((label, value))
        })
        .collect()
}

/// Those of `pages` published as a form that can take no answers.
pub(crate) async fn closed(
    conn: &mut PgConnection,
    pages: &[Uuid],
) -> Result<HashSet<Uuid>, ApiError> {
    let forms: Vec<(Uuid, Uuid, Value)> = sqlx::query_as(
        "SELECT page_id, account_id, options FROM publications WHERE page_id = ANY($1) \
         AND kind = $2 AND taken_down_at IS NULL AND (expires_at IS NULL OR expires_at > $3)",
    )
    .bind(pages)
    .bind(KIND)
    .bind(time::now())
    .fetch_all(&mut *conn)
    .await?;
    let mut installs: HashMap<(Uuid, String), Option<Install>> = HashMap::new();
    let mut out = HashSet::new();
    for (page, account, options) in forms {
        let options = Options::of(&options);
        let key = (account, options.extension_id.clone());
        if !installs.contains_key(&key) {
            let install = installed(conn, account, &options.extension_id).await?;
            installs.insert(key.clone(), install);
        }
        let open = usable(installs[&key].as_ref(), &options)
            .ok()
            .and_then(|install| install.schema_for(&options.collection))
            .is_some_and(|schema| !open_fields(schema, &options).is_empty());
        if !open {
            out.insert(page);
        }
    }
    Ok(out)
}

/// [`closed`], among the notes of `account` whose form adds to a collection
/// of `extension_id`.
pub(crate) async fn closed_over(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
) -> Result<HashSet<Uuid>, ApiError> {
    let pages: Vec<Uuid> = sqlx::query_scalar(
        "SELECT page_id FROM publications WHERE account_id = $1 AND kind = $2 \
         AND options->>'extension_id' = $3 AND page_id IS NOT NULL",
    )
    .bind(account)
    .bind(KIND)
    .bind(extension_id)
    .fetch_all(&mut *conn)
    .await?;
    closed(conn, &pages).await
}

/// Adds to `changes` each note whose form closed or opened since `before`
/// ([`closed_over`]), so the app shows its state.
pub(crate) async fn note_closed(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
    before: &HashSet<Uuid>,
    changes: &mut Changes,
) -> Result<(), ApiError> {
    let after = closed_over(conn, account, extension_id).await?;
    for page in before.symmetric_difference(&after) {
        changes.updated("Page", *page);
    }
    Ok(())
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
    let install = installed(conn, account, &options.extension_id).await?;
    Ok(usable(install.as_ref(), options).cloned())
}

async fn installed(
    conn: &mut PgConnection,
    account: Uuid,
    extension_id: &str,
) -> Result<Option<Install>, ApiError> {
    if extensions::routable(extension_id) {
        extensions::find(conn, account, extension_id).await
    } else {
        Ok(None)
    }
}

/// `install`, while a form of `options` can add to it.
fn usable<'a>(install: Option<&'a Install>, options: &Options) -> Result<&'a Install, String> {
    let install = install
        .filter(|i| !i.core() && i.collection(&options.collection))
        .ok_or("Choose a collection of an installed extension for the form")?;
    if install.encrypted(&options.collection) {
        return Err(SEALED.into());
    }
    Ok(install)
}

/// What the publisher sent, checked against the collection: the fields
/// must be ones a form can show, and include every field the schema
/// requires. The extension may have changed since `stored` options were
/// checked: fields that can no longer be shown are left out, and newly
/// required ones are added. When that leaves none, the form gets every
/// field, as a new one does.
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
        options.fields = renewed(schema, &options.fields);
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
    sent: &Sent,
) -> Result<Map<String, Value>, Vec<(String, String)>> {
    let mut data = Map::new();
    let mut errors = Vec::new();
    for field in fields {
        let raw = sent.value(&field.key);
        let wrong = |message: &str| (field.key.clone(), message.to_string());
        if sent.changed(field) {
            errors.push(wrong(CHANGED));
            continue;
        }
        if field.input == Input::Check {
            data.insert(field.key.clone(), json!(!raw.is_empty()));
            continue;
        }
        // Compared before cleaning, which could change a choice's own value.
        if let Input::Choice(choices) = &field.input {
            if !raw.is_empty() && choices.iter().any(|(value, _)| *value == raw) {
                data.insert(field.key.clone(), json!(raw));
            } else if !raw.trim().is_empty() {
                errors.push(wrong("Pick one of the choices."));
            } else if field.required {
                errors.push(wrong("Fill this in."));
            }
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
            Input::Check | Input::Choice(_) => unreachable!("handled above"),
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
    let mut records = Records {
        account_id: account,
        zone: chrono_tz::UTC,
        install,
        collection: options.collection.clone(),
        keys: None,
        at_rest: state.at_rest.clone(),
        merges: Arc::default(),
    };
    match extension_records::hold(conn, &mut records).await {
        Err(error) if error.status() == axum::http::StatusCode::NOT_FOUND => {
            return Ok(Answered::Closed);
        }
        held => held?,
    }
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
        let mut schema = schema();
        // Cleaning would change this choice.
        schema["properties"]["size"]["enum"][2] = json!("Extra  large ");
        let fields = fields_of(&schema, &[]);
        let sent = |values: Value| Sent {
            values: values.as_object().unwrap().clone(),
            kinds: fields
                .iter()
                .map(|f| (f.key.clone(), json!(f.input.kind())))
                .collect(),
            labels: fields
                .iter()
                .filter_map(|f| Some((f.key.clone(), json!(f.input.labels()?))))
                .collect(),
            ..Sent::default()
        };
        let given = sent(json!({
            "name": " Sam\u{200b} Lee ", "size": "Extra  large ", "guests": "2", "vegan": "1",
            "notes": "Line one\r\n<!-- hide -->Line two", "dueDate": ""
        }));
        let data = read(&fields, &given).unwrap();
        assert_eq!(
            Value::Object(data),
            json!({ "name": "Sam Lee", "size": "Extra  large ", "guests": 2, "vegan": true, "notes": "Line one\nLine two" })
        );

        let wrong =
            json!({ "name": "x".repeat(81), "size": "XL", "guests": "2.5", "dueDate": "soon" });
        let errors = read(&fields, &sent(wrong)).unwrap_err();
        let keys: Vec<&str> = errors.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, ["name", "size", "guests", "dueDate"]);
        let out_of_range = json!({ "name": "Sam", "size": "S", "guests": "9" });
        let errors = read(&fields, &sent(out_of_range)).unwrap_err();
        assert_eq!(
            errors,
            [(
                "guests".to_string(),
                "Enter a number from 0 to 4.".to_string()
            )]
        );
    }
}
