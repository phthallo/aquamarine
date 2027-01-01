//! The arguments of a workflow's tool step that name a record. Each is marked
//! with `x-ref` in its schema, as a collection's linked fields are, so the
//! form lists the records, and the step is checked against them when it is
//! saved and again when it runs.
use aquamarine_core::{record_links, workflow_steps};
use serde_json::{Map, Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

use super::change_titles::singular;
use super::toolbox::{Tool, adds_to_note};
use crate::{ApiError, params};

/// Which notes the form offers for an argument (`PAGES` in the client's
/// `record_field.tsx`); only notes without it.
const PAGES: &str = "x-pages";

/// What a write answers when a record it needs is gone.
pub(super) const NOT_FOUND: &str = "not found";

/// Names and marks the arguments of `tool` that hold a record's id.
pub(super) fn mark(tool: &mut Tool) {
    if tool.server.is_some() {
        return;
    }
    let deletes = tool.deletes();
    let of_extension = tool.extension.as_ref().map(|declared| {
        let collection = declared.collection();
        (
            format!("{}/{collection}", declared.install.extension_id),
            kind_of(&collection),
            declared.updates() || deletes,
        )
    });
    let Some(Value::Object(properties)) = tool.input_schema.get_mut("properties") else {
        return;
    };
    if let Some((target, kind, names_one)) = of_extension {
        if let Some(Value::Object(id)) = properties.get_mut("id").filter(|_| names_one) {
            id.insert("x-ref".into(), json!(target));
            id.insert("title".into(), json!(capital(&kind)));
            id.remove("description");
        }
        // "Person" for a linked `person_id` without a title.
        for (key, property) in properties {
            if let (Some(name), Value::Object(property)) = (key.strip_suffix("_id"), property)
                && property.contains_key("x-ref")
                && !property.contains_key("title")
            {
                property.insert("title".into(), json!(capital(&name.replace('_', " "))));
            }
        }
        return;
    }
    for (key, property) in properties {
        let (Some((kind, title)), Value::Object(property)) = (own(&tool.name, key), property)
        else {
            continue;
        };
        property.insert("x-ref".into(), json!(kind));
        property.insert("title".into(), json!(title));
        if property.get("description") == Some(&json!("The record's id")) {
            property.remove("description");
        }
        if let Some(pages) = pages(&tool.name, key).filter(|_| kind == "note") {
            property.insert(PAGES.into(), json!(pages));
        }
    }
}

/// The kind of record the argument `key` of a workspace tool names, and what
/// the form calls it.
fn own(tool: &str, key: &str) -> Option<(&'static str, &'static str)> {
    let kind = match key {
        "id" | "from" | "parent_id" => match tool.split('_').next()? {
            "notes" => "note",
            "tasks" => "task",
            "events" if key == "id" => "event",
            "projects" if key == "id" => "project",
            "routines" if key == "id" => "routine",
            _ => return None,
        },
        "page_id" | "note_id" => "note",
        "project_id" => "project",
        "series_id" => "event",
        _ => return None,
    };
    let title = match (tool, key) {
        (super::merges::NOTES_MERGE, "id") => "Note to keep",
        (super::merges::NOTES_MERGE, "from") => "Note to merge",
        (super::merges::TASKS_MERGE, "id") => "Task to keep",
        (super::merges::TASKS_MERGE, "from") => "Task to merge",
        // The tasks and events tools that have a "from" read a span of days.
        (_, "from") => return None,
        ("notes_add_card" | "notes_edit_canvas", "id") => "Canvas",
        (_, "parent_id") if kind == "note" => "Parent",
        (_, "parent_id") => "Parent task",
        (_, "series_id") => "Repeating event",
        _ => match kind {
            "note" => "Note",
            "task" => "Task",
            "event" => "Event",
            "project" => "Project",
            _ => "Routine",
        },
    };
    Some((kind, title))
}

fn pages(tool: &str, key: &str) -> Option<&'static str> {
    match (tool, key) {
        ("notes_add_card" | "notes_edit_canvas", "id") => Some("canvas"),
        (_, "parent_id") => Some("parent"),
        ("notes_restore", "id") => Some("archived"),
        (
            "notes_update" | "notes_move" | "notes_archive" | "notes_publish" | "notes_unpublish",
            "id",
        ) => Some("any"),
        _ => None,
    }
}

/// What one record of `collection` is called: "person" for "people".
fn kind_of(collection: &str) -> String {
    let words = collection.replace('_', " ");
    singular(&words).unwrap_or(words)
}

fn capital(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// What is told of a record of `kind` that the workspace doesn't have.
pub(super) fn missing(kind: &str) -> String {
    format!("This {kind} wasn't found. It may have been deleted.")
}

/// What a change that found no record says: which kind is gone, as far as the
/// arguments of its `tool` tell.
pub(super) async fn not_found(
    conn: &mut PgConnection,
    account: Uuid,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<String, ApiError> {
    let mut tool = tool.clone();
    mark(&mut tool);
    let gone = gone(conn, account, &tool, args).await?;
    Ok(gone.map_or_else(|| NOT_FOUND.to_string(), |gone| gone.text))
}

/// What is wrong with an argument that should name a record.
pub(super) struct Gone {
    /// The argument.
    pub(super) key: String,
    pub(super) text: String,
}

/// The first argument in `args` that names a record `account` doesn't have,
/// or the note when a tool that adds to one is given neither it nor a day.
/// One that waits for an earlier step's output is left for the run. Empty
/// ones name none, and a list of records is not looked at.
pub(super) async fn gone(
    conn: &mut PgConnection,
    account: Uuid,
    tool: &Tool,
    args: &Map<String, Value>,
) -> Result<Option<Gone>, ApiError> {
    if tool.server.is_some() {
        return Ok(None);
    }
    let Some(Value::Object(properties)) = tool.input_schema.get("properties") else {
        return Ok(None);
    };
    let named = |key: &str| args.get(key).is_some_and(params::present);
    if adds_to_note(&tool.name) && !named("id") && !named("date") {
        return Ok(Some(Gone {
            key: "id".into(),
            text: "Choose a note or enter a date.".into(),
        }));
    }
    for (key, property) in properties {
        let target = match (&property["x-ref"], &property["x-input"]) {
            (Value::String(target), _) if target != "any" => target.as_str(),
            (Value::Null, Value::String(input)) if input == "note" => "note",
            _ => continue,
        };
        let Some(text) = args.get(key).and_then(Value::as_str) else {
            continue;
        };
        if params::blank(text) || !workflow_steps::references(text).is_empty() {
            continue;
        }
        let id = id_in(tool, key, property, text);
        let found = match id {
            Some(id) => found(conn, account, target, id).await?,
            None => false,
        };
        if !found {
            let collection = target.split_once('/').map(|(_, collection)| collection);
            let kind = collection.map_or_else(|| target.to_string(), kind_of);
            return Ok(Some(Gone {
                key: key.clone(),
                text: missing(&kind),
            }));
        }
    }
    Ok(None)
}

/// The id that the value `text` of the argument `key` names. A tool looks up
/// an id of its own record; an extension's linked field also takes the full
/// reference.
fn id_in(tool: &Tool, key: &str, property: &Value, text: &str) -> Option<Uuid> {
    if tool.extension.is_none() || key == "id" {
        return Uuid::parse_str(text).ok();
    }
    let schema = json!({ "properties": { key: property } });
    let link = record_links::links("", &schema, &json!({ key: text })).pop()?;
    let (extension, id) = link.to.split_once('/')?;
    let id = match extension {
        "aquamarine" => id.split_once('-')?.1,
        _ => id,
    };
    Uuid::parse_str(id).ok()
}

async fn found(
    conn: &mut PgConnection,
    account: Uuid,
    target: &str,
    id: Uuid,
) -> Result<bool, ApiError> {
    if let Some((extension, collection)) = target.split_once('/') {
        return Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM extension_records WHERE account_id = $1 \
             AND extension_id = $2 AND collection = $3 AND id = $4)",
        )
        .bind(account)
        .bind(extension)
        .bind(collection)
        .bind(id)
        .fetch_one(&mut *conn)
        .await?);
    }
    let table = match target {
        "note" => "pages",
        "task" => "tasks",
        "event" => "calendar_events",
        "project" => "projects",
        "routine" => "routines",
        _ => return Ok(true),
    };
    Ok(sqlx::query_scalar(&format!(
        "SELECT EXISTS (SELECT 1 FROM {table} WHERE account_id = $1 AND id = $2)"
    ))
    .bind(account)
    .bind(id)
    .fetch_one(&mut *conn)
    .await?)
}
