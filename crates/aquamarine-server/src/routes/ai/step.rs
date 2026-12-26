//! What a running AI run is doing, as one line such as "Searching Gmail" or
//! "Reading 3 notes". It names the tool and the service, never what a call's
//! arguments hold, because encrypted runs store it too.

use std::collections::HashSet;

use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use super::catalog::Service;
use super::toolbox::{Tool, WEB_FETCH, WEB_SEARCH, kind_label};

/// The verb and plural of a line for several calls.
type Several = Option<(&'static str, &'static str)>;

/// Tools with a line of their own. Any other write is "Preparing a change".
const LINES: &[(&str, &str, Several)] = &[
    (WEB_SEARCH, "Searching the web", None),
    (
        WEB_FETCH,
        "Reading a web page",
        Some(("Reading", "web pages")),
    ),
    ("search", "Searching the workspace", None),
    (
        crate::routes::about::TOOL,
        "Looking up connected records",
        None,
    ),
    ("notes_list", "Looking through notes", None),
    ("notes_get", "Reading a note", Some(("Reading", "notes"))),
    (
        "notes_publication_get",
        "Checking whether a note is published",
        None,
    ),
    ("notes_questions", "Looking for questions in notes", None),
    ("tasks_list", "Looking through tasks", None),
    ("tasks_get", "Reading a task", Some(("Reading", "tasks"))),
    ("routines_list", "Looking through routines", None),
    (
        "routines_get",
        "Reading a routine",
        Some(("Reading", "routines")),
    ),
    ("events_list", "Looking through the calendar", None),
    ("today", "Reading the day's plan", None),
    (
        super::context::TOOL,
        "Checking what you're working on",
        None,
    ),
    ("reports_time", "Adding up time spent", None),
    ("projects_list", "Looking through projects", None),
    ("tags_list", "Looking through tags", None),
    ("members_list", "Looking through members", None),
    (
        super::history::RECORDS_HISTORY,
        "Reading earlier changes",
        None,
    ),
    ("meetings_tasks", "Finding tasks in meeting notes", None),
    ("notes_check_watches", "Checking watched pages", None),
    ("notes_reading_digest", "Preparing the reading digest", None),
    (
        crate::routes::workflow_sessions::TOOL,
        "Planning the next run",
        None,
    ),
    (
        super::workspace::NOTIFY_ME,
        "Preparing a notification",
        None,
    ),
];

/// The line for a read that `LINES` lacks.
const OTHER_READ: &str = "Looking through the workspace";

/// The line for `count` different calls of `tool`, or of tools with the same
/// line. A change may still wait for the member, so it is only "prepared".
fn line(tool: &Tool, count: usize) -> String {
    if let Some(server) = &tool.server {
        let remote = tool.remote_name.as_deref().unwrap_or_default();
        return service_line(server.name(), server.reached(), remote);
    }
    match LINES.iter().find(|(name, ..)| *name == tool.name) {
        Some((_, _, Some((verb, plural)))) if count > 1 => {
            return format!("{verb} {count} {plural}");
        }
        Some((_, one, _)) => return (*one).into(),
        None => {}
    }
    if tool.write {
        return match count {
            0 | 1 => "Preparing a change".into(),
            n => format!("Preparing {n} changes"),
        };
    }
    match &tool.extension {
        Some(declared) => {
            let kind = kind_label(&declared.install.extension_id, &declared.collection());
            format!("Looking through {kind}")
        }
        None => OTHER_READ.into(),
    }
}

/// The line for a connected service's tool. `name` is what the member called
/// the server, `service` the listed one it reaches.
pub(super) fn service_line(name: &str, service: Option<&Service>, tool: &str) -> String {
    let Some(service) = service else {
        return if name.is_empty() {
            "Using a connected service".into()
        } else {
            format!("Using {name}")
        };
    };
    let name = service.name;
    if service.sends.is_some_and(|sends| sends.tool == tool) {
        return format!("Preparing a message in {name}");
    }
    let label = service
        .reads
        .iter()
        .find(|reads| reads.tools.contains(&tool))
        .and_then(|reads| reads.label.split(' ').next());
    match label {
        Some("Search") => format!("Searching {name}"),
        Some("Read") => format!("Reading {name}"),
        Some("Look") => format!("Looking up people in {name}"),
        _ => format!("Using {name}"),
    }
}

/// What tells one call of a tool from another: the record it names, else all
/// it was sent. Only compared, never shown.
pub(super) fn about(input: &Value) -> String {
    input
        .get("id")
        .and_then(Value::as_str)
        .map_or_else(|| input.to_string(), str::to_string)
}

/// The line for each of a turn's calls, given as the tool and what the call
/// is [`about`]. Calls that read as the same step share one line with their
/// count, in which a record read twice counts once.
pub(super) fn lines(calls: &[Option<(&Tool, String)>]) -> Vec<Option<String>> {
    calls
        .iter()
        .map(|call| {
            let (tool, _) = call.as_ref()?;
            let one = line(tool, 1);
            let same: HashSet<(&str, &str)> = calls
                .iter()
                .flatten()
                .filter(|(other, _)| line(other, 1) == one)
                .map(|(other, about)| (other.name.as_str(), about.as_str()))
                .collect();
            Some(line(tool, same.len()))
        })
        .collect()
}

/// Stores the line of the one call a workflow's tool step makes.
pub(super) async fn store_one(conn: &mut PgConnection, run: Uuid, tool: &Tool) {
    store(conn, run, &line(tool, 1)).await;
}

/// Stores the line on the run, whose triggers tell the open streams. A run
/// goes on when its line can't be stored.
pub(super) async fn store(conn: &mut PgConnection, run: Uuid, line: &str) {
    let stored = sqlx::query(
        "UPDATE ai_runs SET step = $2 \
         WHERE id = $1 AND status = 'running' AND step IS DISTINCT FROM $2",
    )
    .bind(run)
    .bind(line)
    .execute(conn)
    .await;
    if let Err(error) = stored {
        tracing::warn!(%run, %error, "a run's step could not be stored");
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::routes::ai::{catalog, toolbox, workspace};

    fn tools() -> Vec<Tool> {
        workspace::tools()
            .into_iter()
            .map(toolbox::from_workspace)
            .collect()
    }

    fn told(calls: &[(&str, Value)]) -> Vec<String> {
        let tools = tools();
        let calls: Vec<_> = calls
            .iter()
            .map(|(name, input)| {
                let tool = tools.iter().find(|t| t.name == *name).unwrap();
                Some((tool, about(input)))
            })
            .collect();
        lines(&calls).into_iter().flatten().collect()
    }

    #[test]
    fn a_turn_counts_the_records_it_reads_and_the_changes_it_prepares() {
        assert_eq!(
            told(&[("notes_get", json!({ "id": "a" }))]),
            ["Reading a note"]
        );
        assert_eq!(
            told(&[
                ("notes_get", json!({ "id": "a" })),
                ("tasks_create", json!({ "title": "x" })),
                ("notes_get", json!({ "id": "b" })),
                ("notes_get", json!({ "id": "a" })),
                ("tasks_complete", json!({ "id": "a" })),
            ]),
            [
                "Reading 2 notes",
                "Preparing 2 changes",
                "Reading 2 notes",
                "Reading 2 notes",
                "Preparing 2 changes",
            ]
        );
    }

    #[test]
    fn a_search_is_told_without_what_it_looks_for() {
        assert_eq!(
            told(&[
                ("search", json!({ "query": "divorce lawyer" })),
                ("search", json!({ "query": "rent" })),
            ]),
            ["Searching the workspace", "Searching the workspace"]
        );
    }

    #[test]
    fn every_read_of_the_workspace_has_a_line_of_its_own() {
        let without: Vec<String> = tools()
            .into_iter()
            .filter(|tool| !workspace::MCP_TOOLS.contains(&tool.name.as_str()))
            .filter(|tool| line(tool, 1) == OTHER_READ)
            .map(|tool| tool.name)
            .collect();
        assert_eq!(without, Vec::<String>::new());
    }

    #[test]
    fn a_service_is_named_with_what_the_tool_does_there() {
        for (preset, name, tool, expected) in [
            (
                Some("gmail"),
                "Work mail",
                "gmail_search_threads",
                "Searching Gmail",
            ),
            (Some("slack"), "", "slack_read_thread", "Reading Slack"),
            (
                Some("slack"),
                "",
                "slack_search_users",
                "Looking up people in Slack",
            ),
            (
                Some("slack"),
                "",
                "slack_send_message",
                "Preparing a message in Slack",
            ),
            (None, "Shop", "search_all", "Using Shop"),
            (None, "", "search_all", "Using a connected service"),
        ] {
            let service = catalog::reached(preset, "https://tools.example.com/mcp");
            assert_eq!(service_line(name, service, tool), expected);
        }
    }
}
