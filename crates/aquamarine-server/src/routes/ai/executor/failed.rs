//! Why a change failed, as its row says it to the member.
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use super::super::actions::{Action, with_day_labels};
use super::super::line_changes::REMOVE;
use super::super::{merges, rule_passes};
use crate::changes::EXTENSION_RECORD;
use crate::routes::workflow_conditions::sealed_kind;
use crate::routes::workflows::again::noun;
use crate::{ApiError, params, preferences, time};

/// `text`, which a tool answered, or a sentence in place of a bare code.
pub(super) async fn sentence(
    conn: &mut PgConnection,
    action: &Action,
    text: &str,
) -> Result<String, ApiError> {
    Ok(match text {
        "not found" => gone(conn, action).await?,
        "Bad Request" => "This change has a value that can't be read.".into(),
        _ => text.to_string(),
    })
}

/// What `service` answered: its own words, as those.
pub(super) fn answered(service: &str, text: &str) -> String {
    match text {
        "(no content)" => format!("{service} refused this change and didn't say why."),
        _ if text.starts_with(service) => text.to_string(),
        _ => format!("{service} answered with an error: {text}"),
    }
}

/// The record that a change needs and that is not there: its kind, and its
/// name where the server may know that.
async fn gone(conn: &mut PgConnection, action: &Action) -> Result<String, ApiError> {
    let own = match action.arguments.get("id") {
        Some(_) => "id",
        None => "page_id",
    };
    for (key, kind, id) in named(action) {
        let (there, known): (bool, bool) = sqlx::query_as(&format!(
            "SELECT EXISTS (SELECT 1 FROM {} WHERE account_id = $1 AND id = $2), \
             EXISTS (SELECT 1 FROM changes WHERE account_id = $1 AND record_id = $2)",
            table(kind)
        ))
        .bind(action.account_id)
        .bind(id)
        .fetch_one(&mut *conn)
        .await?;
        // The id of another tool's change can be of anything.
        if there || (kind == EXTENSION_RECORD && !known) {
            continue;
        }
        let noun = noun(kind);
        // The summary names the record it changes, and whether an extension's
        // is encrypted is not known here.
        let named = key == own && kind != EXTENSION_RECORD;
        let name = match named && !sealed_kind(conn, action.account_id, kind).await? {
            true => name(action),
            false => None,
        };
        let Some(name) = name else {
            return Ok(match known {
                true => format!("The {noun} that this change needs was deleted."),
                false => format!("The {noun} that this change needs doesn't exist."),
            });
        };
        let preferences = preferences::of_account(conn, action.account_id).await?;
        let today = time::today(time::zone_of(&preferences));
        let said = format!("The {noun} “{name}” was deleted.");
        return Ok(with_day_labels(&said, &preferences, today));
    }
    Ok("Something that this change needs no longer exists.".into())
}

fn table(kind: &str) -> &'static str {
    match kind {
        "Task" => "tasks",
        "CalendarEvent" => "calendar_events",
        "Page" => "pages",
        "Project" => "projects",
        "Routine" => "routines",
        _ => "extension_records",
    }
}

/// The records that the change's arguments name, by kind and id: first the one
/// it changes.
fn named(action: &Action) -> Vec<(&'static str, &'static str, Uuid)> {
    let own = match family(action) {
        "tasks" => "Task",
        "events" => "CalendarEvent",
        "notes" | "meetings" => "Page",
        "projects" => "Project",
        "routines" => "Routine",
        _ => EXTENSION_RECORD,
    };
    let parent = match own {
        "Task" => "Task",
        _ => "Page",
    };
    [
        ("id", own),
        ("page_id", "Page"),
        ("from", own),
        ("parent_id", parent),
        ("note_id", "Page"),
        ("project_id", "Project"),
    ]
    .into_iter()
    .filter_map(|(key, kind)| {
        let id = params::to_s(action.arguments.get(key)?);
        Some((key, kind, Uuid::parse_str(id.trim()).ok()?))
    })
    .collect()
}

fn family(action: &Action) -> &str {
    action.tool.split('_').next().unwrap_or_default()
}

/// The name that the change's summary quotes first, where that is the name of
/// the record it changes and the server had it in the clear.
fn name(action: &Action) -> Option<&str> {
    let tool = action.tool.as_str();
    let quotes_another = match tool {
        merges::NOTES_MERGE | merges::TASKS_MERGE => true,
        rule_passes::REPLACE_LINE => action.arguments.get(REMOVE) == Some(&Value::Bool(true)),
        // A new one's parent or project is the first record it names.
        _ => tool.ends_with("_create"),
    };
    if quotes_another || action.sealed.is_some() || action.read_on_device {
        return None;
    }
    let name = first_quoted(action.summary())?;
    let stands_in = name.starts_with("unknown ") || name.eq_ignore_ascii_case("untitled");
    (!stands_in).then_some(name)
}

/// What stands in the first “ ” of `text`, with any quotes inside it.
fn first_quoted(text: &str) -> Option<&str> {
    let (_, rest) = text.split_once('“')?;
    let mut depth = 1;
    for (at, c) in rest.char_indices() {
        match c {
            '“' => depth += 1,
            '”' => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return Some(&rest[..at]);
        }
    }
    None
}
