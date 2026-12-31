//! `views_create` and `views_update`: a member's saved view, made and changed
//! from their own chat. The view itself is an entry of their `saved_views`
//! preference (`clients/app/src/views/generic/types.ts`).
//!
//! The app knows the fields of every source, so it sends them with the
//! question (`views` in the run's context, `views/generic/ask.ts`): each
//! field's name, type, choices and what it can be used for. A call is checked
//! against that list, so no list of fields is kept here. Only the fields of a
//! collection made without an extension are read here (`own_source`), as the
//! same answer can make it or change them. The app checks the layout again with
//! the fields it has when it draws the card.
use std::collections::BTreeSet;

use aquamarine_core::own_collections::{self, Kind, Shape};
use aquamarine_core::views::TaskFilter;
use chrono::NaiveDate;
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::executor::Failure;
use super::workspace::array;
use crate::changes::Changes;
use crate::params;
use crate::routes::{extensions, onboarding, sealed, tasks};
use crate::{ApiError, preferences, time};

pub(super) const CREATE: &str = "views_create";
pub(super) const UPDATE: &str = "views_update";
/// Why there is no view of a deleted collection made without an extension.
const DELETED: &str = "This collection was deleted.";
/// The undo of both.
pub(super) const UNDO: &str = "saved_view";
/// The run context key with what the app sent.
pub(super) const CONTEXT: &str = "views";

/// What the app may send, as JSON. All the fields of 40 collections are a
/// third of it.
const CONTEXT_BYTES: usize = 80_000;
/// `MAX_VIEWS`, `NAME_MAX` and `VIEW_PARTS` in the app.
const MAX_VIEWS: usize = 100;
const NAME_CHARS: usize = 80;
const PARTS: usize = 8;
const COLUMNS: usize = 20;
/// As `preferences::cast` cuts a task filter's values.
const FILTER_CHARS: usize = 200;

const KINDS: &[&str] = &[
    "table", "board", "gallery", "timeline", "calendar", "chart", "custom",
];
const ARRANGE: &[&str] = &["list", "shelf", "days"];
const SIZES: &[&str] = &["small", "medium", "large"];
const SHAPES: &[&str] = &["wide", "square", "tall"];
/// The settings that name one field, and what the field must be of use for.
const NAMING: &[&str] = &["group", "date", "end", "subtitle", "measure"];
/// The settings that a change can take away.
const CLEARED: &[&str] = &["group", "end", "subtitle", "measure", "sort", "filter"];

pub(super) const CREATE_DESCRIPTION: &str = "Propose a saved view: the user's own records of one source, arranged from fixed parts. <views> has the sources and their fields. The app draws it for the user to add, so never describe it.";
pub(super) const UPDATE_DESCRIPTION: &str = "Propose a change to a saved view: the one in <views>, unless the user names another. Send only what changes; what you leave out stays. The app draws the result, so never describe it.";

fn settings() -> Map<String, Value> {
    let field = |what: &str| json!({ "type": "string", "description": what });
    let settings = json!({
        "name": { "type": "string", "maxLength": NAME_CHARS, "description": "Short, about the arrangement. Never words from a note" },
        "kind": { "type": "string", "enum": KINDS },
        "group": field("Field of a board's columns, a chart's bars or a shelf's headings"),
        "date": field("Date field of a calendar, a timeline or days"),
        "end": field("Date field where a timeline's bars end"),
        "subtitle": field("Field under a board card's title"),
        "measure": field("Number field a chart sums; it counts without one"),
        "columns": { "type": "array", "items": { "type": "string" }, "description": "A table's fields" },
        "sort": { "type": "object", "properties": { "field": { "type": "string" }, "desc": { "type": "boolean" } }, "required": ["field"] },
        "filter": { "type": "object", "additionalProperties": { "type": "string" }, "description": "`tag`, or a field with choices, to one value. Tasks: status (open, all, inbox, planned, done), tag, project_id, when (overdue, today, tomorrow, this_week, next_week, this_month, next_month), priority, text (only words the user typed)" },
        "layout": {
            "type": "object",
            "description": "For gallery and custom. arrange is for custom: list has rows, shelf has tall covers under headings, days has a heading per day",
            "properties": {
                "arrange": { "type": "string", "enum": ARRANGE },
                "size": { "type": "string", "enum": SIZES },
                "parts": {
                    "type": "array",
                    "maxItems": PARTS,
                    "description": "All that an item shows, in order",
                    "items": {
                        "type": "object",
                        "properties": {
                            "part": { "type": "string", "enum": ["title", "picture", "field", "row"], "description": "row: its `parts` side by side" },
                            "field": { "type": "string" },
                            "shape": { "type": "string", "enum": SHAPES },
                            "as": { "type": "string", "enum": ["text", "bar"] },
                            "label": { "type": "boolean" },
                            "parts": { "type": "array", "items": { "type": "object" } },
                        },
                        "required": ["part"],
                    },
                },
            },
        },
    });
    match settings {
        Value::Object(settings) => settings,
        _ => Map::new(),
    }
}

pub(super) fn create_schema() -> Value {
    let mut properties = settings();
    properties.insert(
        "source".into(),
        json!({ "type": "string", "description": "A source's key in <views>, or <id>/records for a collection made here" }),
    );
    Value::Object(properties)
}

pub(super) fn update_schema() -> Value {
    let mut properties = settings();
    properties.insert(
        "id".into(),
        json!({ "type": "string", "description": "Leave out for the view in <views>" }),
    );
    properties.insert(
        "clear".into(),
        json!({ "type": "array", "items": { "type": "string", "enum": CLEARED }, "description": "Settings to take away" }),
    );
    Value::Object(properties)
}

/// What the app sent, when it is of the right shape.
pub(super) fn permitted(sent: &Value) -> Option<Value> {
    let fits = sent["sources"].is_array() && sent.to_string().len() <= CONTEXT_BYTES;
    fits.then(|| json!({ "sources": sent["sources"], "view": sent["view"] }))
}

/// Whether the run may change a view: it was sent one.
pub(super) fn has_view(context: &Map<String, Value>) -> bool {
    context
        .get(CONTEXT)
        .is_some_and(|v| v["view"]["id"].is_string())
}

/// `views` for the model: the view asked about, the fields of the sources
/// that the app picked, and the keys of the others.
pub(super) fn block(context: &Map<String, Value>) -> Option<String> {
    let views = context.get(CONTEXT)?;
    let mut lines = Vec::new();
    if views["view"].is_object() {
        lines.push(format!("Saved view: {}", views["view"]));
    }
    let (told, others): (Vec<Value>, Vec<Value>) = array(views.get("sources"))
        .into_iter()
        .partition(|source| source["told"] == true);
    lines.extend(told.iter().map(described));
    if !others.is_empty() {
        let keys: Vec<String> = others.iter().map(|s| params::to_s(&s["key"])).collect();
        lines.push(format!("Other sources: {}", keys.join(", ")));
    }
    // A name with `</views>` in it must not end the block.
    let lines: Vec<String> = lines
        .iter()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    let text = lines.join("\n").replace('<', "‹");
    Some(format!("<views>\n{text}\n</views>"))
}

/// One source's fields on a line: `reading/books: title text, rating "Rating"
/// choice (1, 2)`.
fn described(source: &Value) -> String {
    let fields: Vec<String> = array(source.get("fields"))
        .iter()
        .map(|field| {
            let text = |key: &str| params::to_s(&field[key]);
            let label = field["label"].as_str().map(|l| format!(" \"{l}\""));
            let options: Vec<String> = array(field.get("options"))
                .iter()
                .map(|o| match o["label"].as_str() {
                    Some(label) => format!("{} \"{label}\"", params::to_s(&o["value"])),
                    None => params::to_s(&o["value"]),
                })
                .collect();
            let options = match options.is_empty() {
                true => String::new(),
                false => format!(" ({})", options.join(", ")),
            };
            let label = label.unwrap_or_default();
            format!("{}{label} {}{options}", text("id"), text("type"))
        })
        .collect();
    format!("{}: {}", params::to_s(&source["key"]), fields.join(", "))
}

/// A field of the source a call is about, as the app sent it.
struct Fields(Vec<Value>);

impl Fields {
    fn find(&self, id: &str) -> Option<&Value> {
        self.0.iter().find(|field| field["id"] == *id)
    }

    /// Whether the app lists `id` for `role`: a setting's name, or `picture`
    /// or `field` for a part.
    fn fits(&self, id: &str, role: &str) -> bool {
        self.find(id)
            .is_some_and(|field| array(field.get("for")).iter().any(|r| *r == role))
    }

    fn of(&self, role: &str) -> Vec<String> {
        let ids = self.0.iter().map(|field| params::to_s(&field["id"]));
        ids.filter(|id| self.fits(id, role)).collect()
    }
}

/// A call as it is proposed, and what was left out of it, for the model.
pub(super) struct Checked {
    pub(super) args: Map<String, Value>,
    pub(super) left_out: String,
    /// The change in one line.
    pub(super) summary: String,
}

/// Checks a call of either tool, `sent`, against what the app sent. `Err`:
/// why nothing is proposed.
pub(super) async fn check(
    conn: &mut PgConnection,
    account: Uuid,
    (tool, prompt): (&str, &str),
    context: &Map<String, Value>,
    sent: &Map<String, Value>,
    stored: &Value,
) -> Result<Result<Checked, String>, ApiError> {
    let views = context.get(CONTEXT).unwrap_or(&Value::Null);
    let sources = array(views.get("sources"));
    let by_key = |key: &str| sources.iter().find(|source| source["key"] == *key);
    let text = |key: &str| sent.get(key).map(params::to_s).unwrap_or_default();
    let mut args = Map::new();
    // The view as it stands, for what a change leaves as it is.
    let mut now = Map::new();
    let source = if tool == UPDATE {
        let asked = &views["view"];
        let id = match text("id") {
            id if id.is_empty() => params::to_s(&asked["id"]),
            id => id,
        };
        let view = if asked["id"] == *id {
            asked
        } else {
            &stored[id.as_str()]
        };
        let Some(view) = view.as_object().filter(|_| stored[id.as_str()].is_object()) else {
            return Ok(Err(format!("There is no saved view {id}.")));
        };
        now.clone_from(view);
        args.insert("id".into(), json!(id));
        source_key(&stored[id.as_str()]["source"])
    } else {
        text("source")
    };
    let sent_source = by_key(&source);
    // One that the app didn't list was made since, and its fields told.
    let told = sent_source.is_none_or(|source| source["told"] == true);
    let own = match own_id(&source) {
        Some(id) => match own_source(conn, account, id).await? {
            Some(own) => Some(own),
            None => return Ok(Err(DELETED.into())),
        },
        None => None,
    };
    let Some(source) = own.as_ref().or(sent_source) else {
        let keys: Vec<String> = sources.iter().map(|s| params::to_s(&s["key"])).collect();
        return Ok(Err(format!(
            "No source fits. There are: {}.",
            keys.join(", ")
        )));
    };
    if tool == CREATE && !told {
        return Ok(Err(format!(
            "Choose from the fields of this source and call again. {}",
            described(source)
        )));
    }
    let fields = Fields(array(source.get("fields")));
    let mut left: Vec<String> = Vec::new();

    let name: String = text("name")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if tool == CREATE {
        args.insert("source".into(), source["key"].clone());
        if name.is_empty() {
            return Ok(Err("Give the view a name.".into()));
        }
    }
    if !name.is_empty() {
        let name: String = name.chars().take(NAME_CHARS).collect();
        args.insert("name".into(), json!(name));
    }
    if let Some(kind) = one_of(sent.get("kind"), KINDS) {
        args.insert("kind".into(), kind);
    } else if tool == CREATE {
        return Ok(Err(format!("kind is one of {}.", KINDS.join(", "))));
    }
    for key in NAMING {
        let id = text(key);
        if id.is_empty() {
            continue;
        }
        if fields.fits(&id, key) {
            args.insert((*key).into(), json!(id));
        } else {
            left.push(format!("{key} {id} (fits: {})", fields.of(key).join(", ")));
        }
    }
    let columns = array(sent.get("columns"));
    let (fit, unfit): (Vec<Value>, Vec<Value>) = columns
        .into_iter()
        .partition(|id| fields.fits(id.as_str().unwrap_or_default(), "columns"));
    left.extend(
        unfit
            .iter()
            .map(|id| format!("column {}", params::to_s(id))),
    );
    if !fit.is_empty() {
        let fit: Vec<Value> = fit.into_iter().take(COLUMNS).collect();
        args.insert("columns".into(), Value::Array(fit));
    }
    if let Some(sort) = sent.get("sort").filter(|sort| sort.is_object()) {
        let id = params::to_s(&sort["field"]);
        if fields.fits(&id, "sort") {
            let desc = sort["desc"] == true;
            args.insert(
                "sort".into(),
                if desc {
                    json!({ "field": id, "desc": true })
                } else {
                    json!({ "field": id })
                },
            );
        } else {
            left.push(format!("sort {id}"));
        }
    }
    if let Some(filter) = sent.get("filter").and_then(Value::as_object) {
        let key = params::to_s(&source["key"]);
        let kept = filtered(conn, account, (&key, prompt), &fields, filter, &mut left).await?;
        if !kept.is_empty() {
            args.insert("filter".into(), Value::Object(kept));
        }
    }
    if let Some(layout) = sent.get("layout").and_then(Value::as_object) {
        // A stored layout needs its parts, so the first change of one starts
        // from what the app draws.
        let id = args.get("id").and_then(Value::as_str).unwrap_or_default();
        let unsaved = !stored[id]["layout"].is_object();
        match laid_out(layout, now.get("layout"), unsaved, &fields, &mut left) {
            Ok(Some(layout)) => {
                args.insert("layout".into(), layout);
            }
            Ok(None) => {}
            Err(why) => return Ok(Err(why)),
        }
    }
    // What a view made by hand starts with, such as the open tasks only.
    if tool == CREATE
        && let Some(start) = source["start"].as_object()
    {
        for (key, value) in start {
            match (args.get_mut(key), value) {
                // One that was asked for and doesn't fit gets no other in its place.
                (None, _) if key == "filter" || !sent.get(key).is_some_and(params::present) => {
                    args.insert(key.clone(), value.clone());
                }
                (Some(Value::Object(set)), Value::Object(start)) if key == "filter" => {
                    for (key, value) in start {
                        set.entry(key.clone()).or_insert_with(|| value.clone());
                    }
                }
                _ => {}
            }
        }
    }
    let clear: Vec<Value> = array(sent.get("clear"))
        .into_iter()
        .filter(|key| key.as_str().is_some_and(|k| CLEARED.contains(&k)))
        .filter(|key| !args.contains_key(key.as_str().unwrap_or_default()))
        .collect();
    if tool == UPDATE && !clear.is_empty() {
        args.insert("clear".into(), Value::Array(clear));
    }
    let left_out = left.join("; ");
    if tool == UPDATE && args.len() < 2 {
        return Ok(Err(match left_out.is_empty() {
            true => "Say what changes.".into(),
            false => format!("Nothing was proposed. The view's source doesn't have: {left_out}."),
        }));
    }
    let summary = summary(tool, &args, stored, now.get("layout"));
    for (key, value) in args.iter().filter(|(key, _)| *key != "id") {
        now.insert(key.clone(), value.clone());
    }
    let arranges = ["kind", "group", "date", "layout"];
    if arranges.iter().any(|key| args.contains_key(*key))
        && let Some(why) = unusable(&now, &fields)
    {
        return Ok(Err(why));
    }
    Ok(Ok(Checked {
        args,
        left_out,
        summary,
    }))
}

/// Why a view with these settings would show nothing of use.
fn unusable(view: &Map<String, Value>, fields: &Fields) -> Option<String> {
    let kind = view.get("kind").and_then(Value::as_str).unwrap_or_default();
    let days = kind == "custom" && view.get("layout").is_some_and(|l| l["arrange"] == "days");
    if kind == "gallery" && !view.contains_key("layout") {
        return Some("Nothing was proposed. A gallery needs layout.parts.".into());
    }
    let needs = match kind {
        "board" | "chart" => "group",
        "calendar" | "timeline" => "date",
        _ if days => "date",
        _ => return None,
    };
    let id = view.get(needs).and_then(Value::as_str).unwrap_or_default();
    // Days without a field of their own take the first date.
    if fields.fits(id, needs) || (days && !fields.of(needs).is_empty()) {
        return None;
    }
    let which = if days { "days" } else { kind };
    Some(match fields.of(needs).join(", ") {
        ids if ids.is_empty() => {
            format!(
                "Nothing was proposed. This source has no field for the {needs} that {which} needs. Use another kind."
            )
        }
        ids => format!("Nothing was proposed. {which} needs {needs}, one of: {ids}."),
    })
}

fn one_of(value: Option<&Value>, choices: &[&str]) -> Option<Value> {
    let value = value?.as_str()?;
    choices.contains(&value).then(|| json!(value))
}

/// The layout with only what the app can draw. `Ok(None)`: nothing of it.
/// `drawn`: the one the app draws now, which goes in whole when it is
/// `unsaved`.
fn laid_out(
    sent: &Map<String, Value>,
    drawn: Option<&Value>,
    unsaved: bool,
    fields: &Fields,
    left: &mut Vec<String>,
) -> Result<Option<Value>, String> {
    let mut layout = Map::new();
    for (key, choices) in [("arrange", ARRANGE), ("size", SIZES)] {
        if let Some(value) = one_of(sent.get(key), choices) {
            layout.insert(key.into(), value);
        }
    }
    let asked = array(sent.get("parts"));
    let mut room = PARTS;
    let parts = parts_of(&asked, fields, left, &mut room, false);
    if !parts.is_empty() {
        layout.insert("parts".into(), Value::Array(parts));
    } else if !asked.is_empty() {
        return Err(format!(
            "Nothing was proposed. The source doesn't have: {}. Its fields: {}.",
            left.join("; "),
            fields.of("field").join(", ")
        ));
    }
    if layout.is_empty() {
        return Ok(None);
    }
    if unsaved {
        for (key, value) in drawn.and_then(Value::as_object).into_iter().flatten() {
            layout.entry(key.clone()).or_insert_with(|| value.clone());
        }
        if !layout.contains_key("parts") {
            return Err("Nothing was proposed. Give layout.parts too.".into());
        }
    }
    Ok(Some(Value::Object(layout)))
}

fn parts_of(
    asked: &[Value],
    fields: &Fields,
    left: &mut Vec<String>,
    room: &mut usize,
    in_row: bool,
) -> Vec<Value> {
    let mut out = Vec::new();
    for part in asked {
        if part["part"] == "row" && !in_row {
            let inside = parts_of(&array(part.get("parts")), fields, left, room, true);
            if !inside.is_empty() {
                out.push(json!({ "part": "row", "parts": inside }));
            }
            continue;
        }
        if *room == 0 {
            break;
        }
        let id = params::to_s(&part["field"]);
        let clean = match part["part"].as_str() {
            Some("title") => json!({ "part": "title" }),
            Some("field") if id == "title" => json!({ "part": "title" }),
            Some("picture") if fields.fits(&id, "picture") => {
                let shape = one_of(part.get("shape"), SHAPES).unwrap_or(json!(SHAPES[0]));
                json!({ "part": "picture", "field": id, "shape": shape })
            }
            Some("field") if fields.fits(&id, "field") => {
                let bar = part["as"] == "bar" && fields.fits(&id, "measure");
                json!({ "part": "field", "field": id, "as": if bar { "bar" } else { "text" }, "label": part["label"] == true })
            }
            _ => {
                left.push(format!("part {id}"));
                continue;
            }
        };
        *room -= 1;
        out.push(clean);
    }
    out
}

/// The filter a member could set in the app: for tasks the task filter, for
/// events a tag, else a tag that exists and a choice that a field offers. The
/// map is stored in plain, so where notes are end-to-end encrypted a task
/// filter's text must be words of the member's own message.
async fn filtered(
    conn: &mut PgConnection,
    account: Uuid,
    (source, prompt): (&str, &str),
    fields: &Fields,
    sent: &Map<String, Value>,
    left: &mut Vec<String>,
) -> Result<Map<String, Value>, ApiError> {
    let of_tasks = source == "tasks";
    let mut kept = Map::new();
    for (key, value) in sent {
        let value: String = params::to_s(value)
            .trim()
            .chars()
            .take(FILTER_CHARS)
            .collect();
        let offered = |key: &str| {
            fields.find(key).is_some_and(|field| {
                let yes_or_no = field["type"] == "boolean" && ["true", "false"].contains(&&*value);
                let mut options = array(field.get("options")).into_iter();
                yes_or_no || options.any(|option| option["value"] == *value)
            })
        };
        let exists = async |conn: &mut PgConnection, table: &str| -> Result<bool, ApiError> {
            let column = if table == "tags" { "name" } else { "id::text" };
            let sql = format!(
                "SELECT EXISTS (SELECT 1 FROM {table} WHERE account_id = $1 AND {column} = $2)"
            );
            Ok(sqlx::query_scalar(&sql)
                .bind(account)
                .bind(&value)
                .fetch_one(conn)
                .await?)
        };
        let fits = match key.as_str() {
            // An events view keeps nothing else (`placed`).
            _ if source == "events" && key != "tag" => false,
            // An empty value takes the filter off.
            _ if value.is_empty() && of_tasks => preferences::filters_tasks(key),
            _ if value.is_empty() => key == "tag" || fields.find(key).is_some(),
            "tag" => exists(conn, "tags").await?,
            "project_id" if of_tasks => exists(conn, "projects").await?,
            "folder" if !of_tasks && fields.find("folder").is_some() && !offered("folder") => {
                exists(conn, "pages").await?
            }
            "text" if of_tasks => {
                prompt.to_lowercase().contains(&value.to_lowercase())
                    || sealed::current_version(conn, account, "pages")
                        .await?
                        .is_none()
            }
            _ if of_tasks => task_choice(key, &value),
            _ => offered(key),
        };
        if fits {
            kept.insert(key.clone(), json!(value));
        } else {
            left.push(format!("filter {key}"));
        }
    }
    Ok(kept)
}

/// Whether the task filter `key` has the choice `value`.
fn task_choice(key: &str, value: &str) -> bool {
    let read = TaskFilter::read(&json!({ key: value }));
    match key {
        "status" => read.status == value,
        "when" => read.when == value,
        "by" => read.by == value,
        "from" | "to" => value
            .parse()
            .is_ok_and(|day: NaiveDate| day.to_string() == value),
        "priority" => ["1", "2", "3"].contains(&value),
        "made_by" => value == "agents",
        _ => false,
    }
}

/// The id of the collection made without an extension that a source's key names.
fn own_id(key: &str) -> Option<&str> {
    let (id, collection) = key.split_once('/')?;
    (own_collections::own(id) && collection == own_collections::COLLECTION).then_some(id)
}

/// The collection `id` as the app would send it (`views/generic/ask.ts`), with
/// the fields it has now. None once it is deleted.
async fn own_source(
    conn: &mut PgConnection,
    account: Uuid,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let install = extensions::find(conn, account, id).await?;
    let shape = install.and_then(|install| install.shape());
    Ok(shape.map(|shape| own_fields(id, &shape)))
}

fn own_fields(id: &str, shape: &Shape) -> Value {
    let mut fields = Vec::new();
    let mut start = json!({ "group": "tags" });
    let mut columns = Vec::new();
    for field in shape.order() {
        if field == own_collections::TITLE {
            fields.push(json!({ "id": field, "type": "text", "label": shape.field_name(field), "for": ["sort"] }));
            continue;
        }
        let (kind, uses, starts) = match shape.kind(field) {
            Ok(Kind::Text | Kind::Person) => ("text", &["group"][..], "subtitle"),
            Ok(Kind::Date) => ("date", &["date", "end"][..], "date"),
            Ok(Kind::Number) => ("number", &["measure"][..], ""),
            Ok(Kind::Checkbox) => ("boolean", &["group"][..], "group"),
            Err(_) => continue,
        };
        if !starts.is_empty() && (start[starts].is_null() || start[starts] == "tags") {
            start[starts] = json!(field);
        }
        // `defaultPick` in the app.
        if kind == "boolean" && field == "archived" {
            start["filter"] = json!({ "archived": "false" });
        }
        columns.push(json!(field));
        let uses = [uses, &["sort", "subtitle", "columns", "field"]].concat();
        fields.push(
            json!({ "id": field, "type": kind, "label": shape.field_name(field), "for": uses }),
        );
    }
    columns.truncate(4);
    start["columns"] = Value::Array(columns);
    fields.push(json!({ "id": "tags", "type": "tags", "for": ["group", "sort", "subtitle", "columns", "field"] }));
    json!({ "key": format!("{id}/{}", own_collections::COLLECTION), "fields": fields, "start": start })
}

/// `reading/books`, or `tasks`, `notes` and `events`.
fn source_key(source: &Value) -> String {
    match source["kind"].as_str() {
        Some("records") => format!(
            "{}/{}",
            params::to_s(&source["extension"]),
            params::to_s(&source["collection"])
        ),
        kind => kind.unwrap_or_default().into(),
    }
}

fn source_of(key: &str) -> Value {
    match key.split_once('/') {
        Some((extension, collection)) => {
            json!({ "kind": "records", "extension": extension, "collection": collection })
        }
        None => json!({ "kind": key }),
    }
}

/// The stored saved views of merged preferences `prefs`.
pub(super) fn stored(prefs: &Value) -> Value {
    preferences::get(prefs, "saved_views")
}

/// The change in one line. `drawn`: the layout as it is, of which only what
/// changes is named.
pub(super) fn summary(
    tool: &str,
    args: &Map<String, Value>,
    stored: &Value,
    drawn: Option<&Value>,
) -> String {
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    if tool == CREATE {
        return format!("Add saved view {}", super::toolbox::quoted(&text("name")));
    }
    let view = &stored[text("id").as_str()];
    let name = super::toolbox::quoted(&params::to_s(&view["name"]));
    let mut changed: BTreeSet<String> = args
        .iter()
        .filter(|(key, value)| {
            !["id", "clear", "layout"].contains(&key.as_str())
                && view.get(key.as_str()) != Some(*value)
        })
        .map(|(key, _)| key.clone())
        .collect();
    let within = args.get("layout").and_then(Value::as_object);
    let differs = |(key, value): &(&String, &Value)| {
        drawn.and_then(|drawn| drawn.get(key.as_str())) != Some(*value)
    };
    let within = within.into_iter().flatten().filter(differs);
    changed.extend(within.map(|(key, _)| key.clone()));
    let cleared = array(args.get("clear"));
    changed.extend(cleared.iter().map(params::to_s));
    // Another kind brings its own settings, so only what any kind has is named.
    let to = match changed.remove("kind") {
        true => {
            changed.retain(|key| ["name", "filter", "sort"].contains(&key.as_str()));
            match text("kind").as_str() {
                "custom" => " to a custom view".into(),
                kind => format!(" to a {kind}"),
            }
        }
        false => String::new(),
    };
    let words: Vec<&str> = changed.iter().map(|key| setting_word(key)).collect();
    match words.is_empty() {
        true => format!("Change saved view {name}{to}"),
        false => format!("Change saved view {name}{to}: {}", words.join(", ")),
    }
}

fn setting_word(key: &str) -> &str {
    match key {
        "group" => "grouping",
        "end" => "end date",
        "subtitle" => "what cards show",
        "measure" => "what is summed",
        "parts" => "fields",
        "arrange" => "arrangement",
        _ => key,
    }
}

/// The settings that a change sets, each by its name, or by `layout.<key>` or
/// `filter.<key>`; null takes one away.
fn patch(args: &Map<String, Value>, view: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (key, value) in args {
        match (key.as_str(), value) {
            ("id" | "clear", _) => {}
            ("layout" | "filter", Value::Object(inside))
                if view.get(key).is_some_and(Value::is_object) =>
            {
                for (part, value) in inside {
                    out.insert(format!("{key}.{part}"), value.clone());
                }
            }
            _ => {
                out.insert(key.clone(), value.clone());
            }
        }
    }
    for key in array(args.get("clear")) {
        out.insert(params::to_s(&key), Value::Null);
    }
    out
}

fn at(view: &Map<String, Value>, path: &str) -> Value {
    match path.split_once('.') {
        Some((key, part)) => view.get(key).map(|v| v[part].clone()).unwrap_or_default(),
        None => view.get(path).cloned().unwrap_or_default(),
    }
}

fn put(view: &mut Map<String, Value>, path: &str, value: Value) {
    let (map, key) = match path.split_once('.') {
        Some((key, part)) => match view.get_mut(key) {
            Some(Value::Object(inside)) => (inside, part),
            _ => return,
        },
        None => (view, path),
    };
    if value.is_null() {
        map.remove(key);
    } else {
        map.insert(key.into(), value);
    }
}

/// The arguments with an events view's tag where such a view keeps it.
fn placed(args: &Map<String, Value>, source: &Value) -> Map<String, Value> {
    let mut args = args.clone();
    if source["kind"] == "events" {
        if let Some(filter) = args.remove("filter") {
            args.insert("tag".into(), filter["tag"].clone());
        }
        for key in args
            .get_mut("clear")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            if *key == "filter" {
                *key = json!("tag");
            }
        }
    }
    args
}

/// The member's views after the change, with the view's id and its undo.
/// `Err`: why it can't be made now.
async fn made(
    conn: &mut PgConnection,
    account: Uuid,
    args: &Map<String, Value>,
    prefs: &Value,
) -> Result<Result<(Value, String, Value), String>, ApiError> {
    let views = stored(prefs);
    let mut views = views.as_object().cloned().unwrap_or_default();
    let text = |key: &str| args.get(key).map(params::to_s).unwrap_or_default();
    let key = match args.get("source") {
        Some(source) => params::to_s(source),
        None => source_key(&views.get(&text("id")).unwrap_or(&Value::Null)["source"]),
    };
    if let Some(own) = own_id(&key)
        && extensions::find(conn, account, own).await?.is_none()
    {
        return Ok(Err(DELETED.into()));
    }
    let (id, view, undo) = if let Some(source) = args.get("source") {
        let source = source_of(&params::to_s(source));
        if source["kind"] == "records" {
            let (extension, collection) = (&source["extension"], &source["collection"]);
            let found = extensions::find(conn, account, &params::to_s(extension)).await?;
            let has = |install: &extensions::Install| {
                install
                    .collection_names()
                    .iter()
                    .any(|name| *collection == **name)
            };
            if !found.is_some_and(|install| has(&install)) {
                return Ok(Err(
                    "The extension that keeps these records was removed.".into()
                ));
            }
        }
        if views.len() >= MAX_VIEWS {
            return Ok(Err(format!(
                "You have {MAX_VIEWS} saved views. Delete one to add another."
            )));
        }
        let mut view = placed(args, &source);
        view.insert("source".into(), source);
        let created = time::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
        view.insert("created_at".into(), json!(created));
        let undo = json!({ "after": view });
        (format!("v{}", Uuid::new_v4().simple()), view, undo)
    } else {
        let id = text("id");
        let Some(Value::Object(before)) = views.get(&id).cloned() else {
            return Ok(Err("This view was deleted.".into()));
        };
        let after = patch(&placed(args, &before["source"]), &before);
        let mut view = before.clone();
        for (path, value) in &after {
            put(&mut view, path, value.clone());
        }
        let was: Map<String, Value> = after
            .keys()
            .map(|path| (path.clone(), at(&before, path)))
            .collect();
        (id, view, json!({ "before": was, "after": after }))
    };
    let mut view = view;
    view.insert(preferences::VIEW_REV.into(), json!(preferences::view_rev()));
    views.insert(id.clone(), Value::Object(view));
    let mut next = prefs.clone();
    preferences::write(&mut next, "saved_views", Value::Object(views));
    // As `PATCH /me` refuses it.
    if preferences::errors(&next)
        .iter()
        .any(|e| e.starts_with("Saved views"))
    {
        return Ok(Err(
            "Your saved views take up too much space. Delete one to add another.".into(),
        ));
    }
    Ok(Ok((next, id, undo)))
}

/// Why a waiting change can't be accepted now. It keeps waiting, so the
/// member can accept it once that is put right.
pub(super) async fn refusal(
    conn: &mut PgConnection,
    account: Uuid,
    member: Uuid,
    action: (&str, &Value),
) -> Result<Option<String>, ApiError> {
    let (tool, args) = action;
    let Some(args) = args
        .as_object()
        .filter(|_| [CREATE, UPDATE].contains(&tool))
    else {
        return Ok(None);
    };
    let before = onboarding::load(conn, account, member).await?;
    Ok(made(conn, account, args, &before.preferences).await?.err())
}

/// Saves the view for the member who asked. Answers the undo.
pub(super) async fn apply(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    member: Option<Uuid>,
    args: &Map<String, Value>,
) -> Result<(Value, Value), ApiError> {
    let member = member.ok_or_else(ApiError::not_found)?;
    let before = onboarding::load(conn, account, member).await?;
    let (prefs, id, mut undo) = made(conn, account, args, &before.preferences)
        .await?
        .map_err(ApiError::unprocessable)?;
    let mut after = before.clone();
    after.preferences = prefs;
    onboarding::save(conn, changes, account, &before, &after, true).await?;
    undo["kind"] = json!(UNDO);
    undo["id"] = json!(id);
    undo["member"] = json!(member);
    Ok((json!({ "id": id }), undo))
}

/// Takes the change back. What the member changed since stays: a view that
/// was made and then changed is kept, and of a change only the settings that
/// still are as it left them go back. Answers the settings left.
pub(super) async fn revert(
    conn: &mut PgConnection,
    changes: &mut Changes,
    account: Uuid,
    undo: &Value,
) -> Result<Vec<String>, Failure> {
    let edited = || Failure::Refused(tasks::EDITED_SINCE.into());
    let member = undo["member"]
        .as_str()
        .and_then(|m| Uuid::parse_str(m).ok());
    let member = member.ok_or_else(ApiError::not_found)?;
    let id = params::to_s(&undo["id"]);
    let before = onboarding::load(conn, account, member).await?;
    let mut views = stored(&before.preferences);
    let mut view = views[id.as_str()]
        .as_object()
        .cloned()
        .ok_or_else(ApiError::not_found)?;
    let set = undo["after"].as_object().cloned().unwrap_or_default();
    let mut left = Vec::new();
    if let Some(was) = undo["before"].as_object() {
        for (path, value) in was {
            if at(&view, path) == set[path] {
                put(&mut view, path, value.clone());
            } else {
                left.push(path.clone());
            }
        }
        if left.len() == was.len() {
            return Err(edited());
        }
        view.insert(preferences::VIEW_REV.into(), json!(preferences::view_rev()));
        views[id.as_str()] = Value::Object(view);
    } else {
        view.remove(preferences::VIEW_REV);
        if view != set {
            return Err(edited());
        }
        if let Some(views) = views.as_object_mut() {
            views.remove(&id);
        }
    }
    let mut after = before.clone();
    preferences::write(&mut after.preferences, "saved_views", views);
    onboarding::save(conn, changes, account, &before, &after, true).await?;
    Ok(left)
}
