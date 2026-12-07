//! A workflow's fixed step: one tool run with the arguments its owner saved,
//! with no model. The owner chose the tool and each argument in the form, so
//! in "Save at once" the step runs tools an AI run would leave waiting.
//! The tools listed for the form, the check when a workflow is saved and the
//! run all resolve a tool here, so they agree on what may be chosen.
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::executor::{self, Failure};
use super::toolbox::{self, Tool, Wrong};
use super::{actions, agent, servers};
use crate::routes::tasks::Ws;
use crate::{ApiError, params, preferences, time};

/// A fixed step that an error of the server's own stopped.
pub(super) const BROKEN: &str = "The step could not be run. Try again.";
const NAME_LIMIT: usize = 200;
/// The most characters of JSON a step's arguments may take.
const ARGUMENTS_LIMIT: usize = 20_000;

/// Changes a fixed step leaves for the member in "Save at once" too,
/// besides every delete: each removes or publishes something.
const WAITS: &[&str] = &[
    "notes_archive",
    "notes_publish",
    "notes_unpublish",
    "projects_archive",
];

/// Whether a fixed step's change waits for the member although its
/// workflow saves at once. Another service's tool never does: the server
/// cannot tell what it changes, and the member chose it by name.
fn waits(tool: &Tool) -> bool {
    tool.server.is_none() && (tool.name.ends_with("_delete") || WAITS.contains(&tool.name.as_str()))
}

/// What the form calls a tool of the workspace.
const LABELS: &[(&str, &str)] = &[
    ("notes_create", "Create a note"),
    ("notes_update", "Change a note"),
    ("notes_append", "Add to a note"),
    ("notes_replace_section", "Replace a section of a note"),
    ("notes_archive", "Archive a note"),
    ("notes_publish", "Publish a note"),
    ("notes_unpublish", "Unpublish a note"),
    ("notes_move", "Move a note"),
    ("notes_restore", "Restore a note"),
    ("tasks_create", "Create a task"),
    ("tasks_update", "Change a task"),
    ("tasks_complete", "Complete a task"),
    ("tasks_reopen", "Reopen a task"),
    ("tasks_pause", "Pause a task"),
    ("tasks_resume", "Resume a task"),
    ("tasks_unschedule", "Unschedule a task"),
    ("routines_start", "Start a routine"),
    ("routines_advance", "Finish a routine's step"),
    ("routines_defer", "Put off a routine's step"),
    ("routines_abandon", "Stop a routine"),
    ("events_create", "Create an event"),
    ("events_update", "Change an event"),
    ("events_delete", "Delete an event"),
    ("projects_create", "Create a project"),
    ("projects_update", "Change a project"),
    ("projects_archive", "Archive a project"),
];

/// A short name for the form's select: the table's for a workspace tool,
/// and the tool's own name in words for an extension's or another service's.
fn label(tool: &Tool) -> String {
    let name = tool.remote_name.as_deref().unwrap_or(&tool.name);
    if tool.server.is_none()
        && tool.extension.is_none()
        && let Some((_, label)) = LABELS.iter().find(|(known, _)| *known == name)
    {
        return (*label).to_string();
    }
    let words = name.replace(['_', '-'], " ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => words,
    }
}

/// The tools of another service as a fixed step names them: by the server's
/// id, which stays when the server is renamed.
fn remote_tools(server: &servers::Stored) -> Vec<Tool> {
    let mut tools = Vec::new();
    for tool in server.tools.as_array().into_iter().flatten() {
        let remote = tool.get("name").map(params::to_s).unwrap_or_default();
        if params::blank(&remote) {
            continue;
        }
        tools.push(Tool {
            name: format!("{}__{remote}", server.id),
            description: tool
                .get("description")
                .map(params::to_s)
                .unwrap_or_default(),
            input_schema: tool
                .get("input_schema")
                .filter(|schema| !schema.is_null())
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object" })),
            write: true,
            server: Some(server.clone()),
            remote_name: Some(remote),
            extension: None,
        });
    }
    tools
}

/// The workspace's tools a fixed step may run: those the app's AI is
/// offered here that change something. A read is left out, as nobody would
/// see what it answers.
async fn own_tools(conn: &mut PgConnection, account: Uuid) -> Result<Vec<Tool>, ApiError> {
    let mut tools = toolbox::own_tools(conn, account).await?;
    tools.retain(|tool| tool.write);
    Ok(tools)
}

/// `GET /workflows/tools`: the tools the member may choose for a fixed step
/// in this workspace. After the workspace's come all the tools, reads too, of
/// the member's own servers that are turned on and signed in.
pub(crate) async fn listed(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Value>, ApiError> {
    let mut tools = own_tools(conn, account).await?;
    for server in servers::of_user(conn, user).await? {
        if server.enabled && server.authorized() {
            tools.extend(remote_tools(&server));
        }
    }
    Ok(tools
        .iter()
        .map(|tool| {
            json!({
                "name": tool.name,
                "label": label(tool),
                "description": tool.description,
                "input_schema": tool.input_schema,
                "server": tool.server.as_ref().map(servers::Stored::name),
                "server_id": tool.server.as_ref().map(|server| server.id.to_string()),
            })
        })
        .collect())
}

/// The tool a fixed step names, when `user` may run it now in `account`
/// with the servers in `allowed`; otherwise why not, in words for the
/// member.
async fn resolve(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    name: &str,
    allowed: &[Uuid],
) -> Result<Result<Tool, String>, ApiError> {
    let remote = name
        .split_once("__")
        .and_then(|(server, tool)| Some((Uuid::parse_str(server).ok()?, tool)));
    let Some((server, remote)) = remote else {
        let tool = own_tools(conn, account)
            .await?
            .into_iter()
            .find(|tool| tool.name == name);
        return Ok(tool.ok_or_else(|| {
            format!(
                "The tool {} can't be run here",
                servers::first(name, NAME_LIMIT)
            )
        }));
    };
    let Some((server, _)) = servers::load(conn, server)
        .await?
        .filter(|(_, owner)| *owner == user)
    else {
        return Ok(Err("The tool's server was removed".into()));
    };
    let server_name = server.name();
    if !allowed.contains(&server.id) {
        return Ok(Err(format!(
            "Remote servers must include {server_name} to run its tool"
        )));
    }
    if !server.enabled {
        return Ok(Err(format!("{server_name} is turned off")));
    }
    if !server.authorized() {
        return Ok(Err(format!("Sign in to {server_name} first")));
    }
    let tool = remote_tools(&server)
        .into_iter()
        .find(|tool| tool.remote_name.as_deref() == Some(remote));
    Ok(tool.ok_or_else(|| {
        format!(
            "{server_name} does not list the tool {}",
            servers::first(remote, NAME_LIMIT)
        )
    }))
}

/// What is wrong with a fixed step's arguments for its tool, naming the
/// argument. An argument the tool does not declare is refused, not dropped
/// as a model's would be: the member typed it, so it is a mistake to show.
fn arguments_problem(tool: &Tool, args: &Map<String, Value>) -> Option<String> {
    if let Some(Value::Object(properties)) = tool.input_schema.get("properties") {
        let unknown: Vec<&str> = args
            .keys()
            .filter(|key| !properties.contains_key(*key))
            .map(String::as_str)
            .collect();
        if !unknown.is_empty() {
            return Some(format!(
                "Tool arguments can't include {}",
                servers::first(&unknown.join(", "), NAME_LIMIT)
            ));
        }
    }
    Some(match toolbox::arguments_wrong(&tool.input_schema, args)? {
        Wrong::Missing(names) => format!("Tool arguments must include {}", names.join(", ")),
        Wrong::Invalid(problems) => {
            format!("Tool arguments are not valid: {}", problems.join(", "))
        }
    })
}

/// What stops `user` saving a workflow in `account` whose fixed step runs
/// `tool` with `arguments`, given the servers the workflow may use.
pub(crate) async fn problem(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    tool: &str,
    arguments: &Value,
    allowed: &[Uuid],
) -> Result<Option<String>, ApiError> {
    let Value::Object(arguments) = arguments else {
        return Ok(Some("Tool arguments must be an object".into()));
    };
    if Value::Object(arguments.clone()).to_string().chars().count() > ARGUMENTS_LIMIT {
        return Ok(Some(format!(
            "Tool arguments is too long (maximum is {ARGUMENTS_LIMIT} characters)"
        )));
    }
    Ok(match resolve(conn, account, user, tool, allowed).await? {
        Ok(tool) => arguments_problem(&tool, arguments),
        Err(message) => Some(message),
    })
}

/// The prompt of a fixed step's run, which the run view shows: the tool by
/// its own name, without the id of the server it is on.
pub(crate) fn prompt(tool: &str) -> String {
    let name = match tool.split_once("__") {
        Some((server, remote)) if Uuid::parse_str(server).is_ok() => remote,
        _ => tool,
    };
    format!("Run one tool: {}", servers::first(name, NAME_LIMIT))
}

/// A fixed step as its workflow's row holds it when the run is performed.
pub(super) struct Step {
    tool: String,
    arguments: Value,
    saves: bool,
    servers: Vec<Uuid>,
}

/// The fixed step of the workflow that `run` is a run of; `None` for a run
/// of a workflow with instructions and for a run that is no workflow's. The
/// workflow's row says which, never the run's context, and it is read
/// without a lock: the step may then call another service.
pub(super) async fn of_run(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<Option<Step>, sqlx::Error> {
    let row: Option<(String, Option<Value>, bool, Vec<Uuid>)> = sqlx::query_as(
        "SELECT w.tool, w.tool_arguments, w.saves, w.remote_server_ids FROM ai_runs r \
         JOIN workflows w ON w.id = r.workflow_id WHERE r.id = $1 AND w.tool IS NOT NULL",
    )
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(row.map(|(tool, arguments, saves, servers)| Step {
        tool,
        arguments: arguments.unwrap_or_else(|| json!({})),
        saves,
        servers,
    }))
}

/// Runs a fixed step for the run `by` (its id, user and workspace) and
/// answers the run's reply, or the error it failed with. The tool and its
/// arguments are checked again first: the tool may be gone or take other
/// arguments since the workflow was saved. The step then leaves one change.
/// It stays proposed in "Ask me first", for a tool that [`waits`], and where
/// only the app can save it; otherwise it is applied now, and the run fails
/// when the tool does.
pub(super) async fn run(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    step: Step,
) -> Result<Result<String, String>, ApiError> {
    let (_, user, account) = by;
    let mut conn = pool.acquire().await?;
    let tool = match resolve(&mut conn, account, user, &step.tool, &step.servers).await? {
        Ok(tool) => tool,
        Err(message) => return Ok(Err(format!("{message}."))),
    };
    let sent = step.arguments.as_object().cloned().unwrap_or_default();
    if let Some(problem) = arguments_problem(&tool, &sent) {
        return Ok(Err(format!(
            "{problem}. The tool changed since this step was saved."
        )));
    }
    let workspace = agent::account(&mut conn, account).await?;
    let zone = preferences::get(&workspace.preferences, "timezone");
    let ws = Ws::new(&workspace, time::zone(zone.as_str().unwrap_or("UTC")));
    let mut args = tool.sent_args(&Value::Object(sent));
    if let Err(message) = agent::keep_day(&tool, &mut args, ws.zone) {
        return Ok(Err(format!("The step could not be run: {message}.")));
    }
    let summary = toolbox::summary(&mut conn, &tool, &args, account, ws.zone, None).await?;
    let sealed_note =
        tool.server.is_none() && toolbox::seals_note(&mut conn, account, &tool.name).await?;
    let args = Value::Object(args);
    let action = agent::propose(&mut conn, by, &tool, args, &summary, time::now()).await?;
    if !step.saves || waits(&tool) {
        return Ok(Ok(format!("Waiting for you: {summary}.")));
    }
    // The server holds no key for the notes, so it never saves this itself.
    if sealed_note {
        return Ok(Ok(format!("Waiting for one of your devices: {summary}.")));
    }
    drop(conn);
    let mut tx = pool.begin().await?;
    let row = actions::locked(&mut tx, user, account, &action.to_string()).await?;
    match executor::apply_fixed(&mut tx, &row, &ws).await {
        Ok(events) => {
            let row = actions::reload(&mut tx, action).await?;
            tx.commit().await?;
            events.send(pool);
            Ok(if row.status == "applied" {
                Ok(format!("Done: {summary}."))
            } else {
                Err(row
                    .error
                    .filter(|error| !params::blank(error))
                    .unwrap_or_else(|| "The tool failed.".into()))
            })
        }
        // As for an AI run that saves at once: the change stays for the
        // member, who sees why when accepting it.
        Err(Failure::Refused(message)) => {
            tx.rollback().await?;
            Ok(Ok(format!("Waiting for you: {summary}. {message}")))
        }
        Err(Failure::Api(error)) if error.status().is_client_error() => {
            tx.rollback().await?;
            let reason = error.body()["error"].as_str().unwrap_or("it was refused");
            Ok(Ok(format!(
                "Not saved ({reason}). It waits for you: {summary}."
            )))
        }
        Err(Failure::Api(error)) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace_tool(name: &str) -> Tool {
        Tool {
            name: name.into(),
            description: String::new(),
            input_schema: json!({
                "type": "object",
                "properties": { "id": { "type": "string" }, "finish_by": { "type": "string" } },
                "required": ["id"],
            }),
            write: true,
            server: None,
            remote_name: None,
            extension: None,
        }
    }

    #[test]
    fn a_saving_fixed_step_runs_what_its_owner_chose_except_deletes_archives_and_publishing() {
        for name in [
            "routines_start",
            "routines_abandon",
            "notes_move",
            "notes_append",
            "tasks_create",
        ] {
            assert!(!waits(&workspace_tool(name)), "{name}");
        }
        for name in [
            "events_delete",
            "people_delete",
            "notes_archive",
            "projects_archive",
            "notes_publish",
            "notes_unpublish",
        ] {
            assert!(waits(&workspace_tool(name)), "{name}");
        }
    }

    #[test]
    fn arguments_are_refused_by_name() {
        let tool = workspace_tool("routines_start");
        let problem = |args: Value| arguments_problem(&tool, args.as_object().unwrap());
        assert_eq!(problem(json!({ "id": "r1", "finish_by": "18:00" })), None);
        assert_eq!(
            problem(json!({})).as_deref(),
            Some("Tool arguments must include id")
        );
        assert_eq!(
            problem(json!({ "id": 7 })).as_deref(),
            Some("Tool arguments are not valid: value at `/id` is not a string")
        );
        assert_eq!(
            problem(json!({ "id": "r1", "when": "now" })).as_deref(),
            Some("Tool arguments can't include when")
        );
    }

    #[test]
    fn a_run_is_described_by_its_tool_without_the_server_id() {
        assert_eq!(prompt("routines_start"), "Run one tool: routines_start");
        let remote = format!("{}__add_item", Uuid::nil());
        assert_eq!(prompt(&remote), "Run one tool: add_item");
        assert_eq!(prompt("people__add"), "Run one tool: people__add");
    }
}
