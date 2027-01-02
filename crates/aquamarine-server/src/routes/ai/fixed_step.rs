//! A workflow's fixed step: one tool run with the arguments its owner saved,
//! with no model. The owner chose the tool and each argument in the form, so
//! in "Save at once" the step runs tools an AI run would leave waiting.
//! The tools listed for the form, the check when a workflow is saved and the
//! run all resolve a tool here, so they agree on what may be chosen.
use aquamarine_core::api::tasks::TaskSource;
use aquamarine_core::labels::{Kind, Rule};
use aquamarine_core::provider_error::Cause;
use serde_json::{Map, Value, json};
use sqlx::{Connection, PgConnection, PgPool, Row};
use uuid::Uuid;

use super::executor::{self, Failure};
use super::toolbox::{self, Tool, Toolbox, Wrong};
use super::workspace::versions;
use super::{
    actions, agent, clock_words, origins, own_collections, servers, step_records, whats_new,
};
use crate::queue::boxed;
use crate::routes::tasks::Ws;
use crate::webhooks::Events;
use crate::{ApiError, params, time};

/// A fixed step that an error of the server's own stopped.
pub(super) const BROKEN: &str = "The step could not be run.";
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
    super::merges::NOTES_MERGE,
    super::merges::TASKS_MERGE,
    super::merges::TAGS_MERGE,
];

const NOT_ALLOWED: &str =
    "Waits for you because this tool isn't allowed without asking (Settings › Integrations).";

/// Whether a fixed step's change waits for the member although its
/// workflow saves at once. Another service's tool does only when the service
/// has listed reads and it is none of them: the server cannot tell what the
/// others change, and the member chose it by name.
fn waits(tool: &Tool) -> bool {
    match &tool.server {
        Some(server) => server.always_asks(tool.remote_name.as_deref().unwrap_or("")),
        None => tool.deletes() || WAITS.contains(&tool.name.as_str()),
    }
}

/// What the form calls a tool of the workspace.
const LABELS: &[(&str, &str)] = &[
    ("notes_create", "Create a note"),
    ("notes_update", "Change a note"),
    ("notes_append", "Add to a note"),
    ("notes_upsert", "Add entries to a note section"),
    ("notes_replace_section", "Replace a section of a note"),
    ("notes_archive", "Archive a note"),
    ("notes_publish", "Publish a note"),
    ("notes_unpublish", "Unpublish a note"),
    ("notes_move", "Move a note"),
    ("notes_restore", "Restore a note"),
    ("notes_add_card", "Add a card to a canvas"),
    ("notes_edit_canvas", "Change a canvas's cards"),
    ("tasks_create", "Create a task"),
    ("tasks_update", "Change a task"),
    ("tasks_complete", "Complete a task"),
    ("tasks_reopen", "Reopen a task"),
    ("tasks_pause", "Pause a task"),
    ("tasks_resume", "Resume a task"),
    ("tasks_unschedule", "Unschedule a task"),
    ("routines_start", "Start a routine"),
    (super::workspace::NOTIFY_ME, "Notify me"),
    ("routines_advance", "Finish a routine's step"),
    ("routines_defer", "Put off a routine's step"),
    ("routines_abandon", "Stop a routine"),
    ("events_create", "Create an event"),
    ("events_update", "Change an event"),
    ("events_delete", "Delete an event"),
    ("projects_create", "Create a project"),
    ("projects_update", "Change a project"),
    ("projects_archive", "Archive a project"),
    ("notes_draft_answer", "Draft an answer to a question"),
    ("notes_check_watches", "Check watched pages"),
    ("notes_reading_digest", "Write the reading digest"),
    (
        super::rule_passes::GARDEN_LINKS,
        "Link mentions of notes, people and projects",
    ),
    (super::rule_passes::CHECK_LINES, "Find out-of-date lines"),
    (
        super::rule_passes::DISTIL,
        "Gather daily-note lines into their notes",
    ),
    (
        super::rule_passes::SPOT_TEMPLATES,
        "Offer templates for repeated notes",
    ),
    (super::rule_passes::FIND_MERGES, "Find notes to merge"),
    (
        super::rule_passes::FIND_HOMES,
        "Find homes for notes and merge tags",
    ),
    ("tasks_find_stuck", "Find stuck tasks"),
    ("tasks_close_out", "Close out the workday"),
    ("tasks_find_commitments", "Find promises in notes"),
    ("tasks_draft_follow_ups", "Draft follow-ups"),
    ("tasks_best_hours", "Find your best hours"),
    ("events_defend_focus", "Keep focus time on the calendar"),
    (
        super::workspace::study_agents::LECTURE_CARDS,
        "Draft flashcards from lecture notes",
    ),
    (
        super::workspace::study_agents::EXAM_PRACTICE,
        "Add practice quizzes before exams",
    ),
    (
        super::workspace::study_agents::BOOK_SESSIONS,
        "Book study sessions",
    ),
    (
        super::workspace::studio_agents::IMAGE_PALETTES,
        "Find palettes for new images",
    ),
    (
        super::workspace::studio_agents::MOODBOARD_OFFERS,
        "Offer new images to moodboards",
    ),
    (
        super::workspace::dev_agents::DEV_LOG,
        "Log finished pull requests",
    ),
    (super::workspace::dev_agents::PULLS, "Follow pull requests"),
    (
        super::workspace::dev_agents::SHIPPED,
        "List what you shipped this week",
    ),
];

/// Arguments of the workspace's tools that the form leaves out unless the
/// tool requires them: record ids a person would have to look up, and
/// confirmations meant for MCP clients. A step saved through the API may
/// still hold them.
const HIDDEN: &[&str] = &[
    "confirm",
    "confirm_takedown",
    "domain_id",
    "original_date",
    "page_id",
    "parent_id",
    "project_id",
    "record_refs",
    "series_id",
    "source_anchor",
    "source_text",
];

const A_TIME: &str = "A date and time, such as 2026-12-08T09:00";

/// The form's hint for an argument of the workspace's tools, in place of
/// the one written for the model.
const ARGUMENT_HINTS: &[(&str, &str)] = &[
    (
        "due_on",
        "The day the task is for, such as 2026-12-08. Without one it shows on Today.",
    ),
    (
        "date",
        "In place of a note: the day of a daily note, such as 2026-12-08, or today. The note is made when missing.",
    ),
    (
        "recurrence",
        "How the event repeats, as an iCalendar RRULE such as FREQ=WEEKLY;BYDAY=MO,WE",
    ),
    (
        "excluded_dates",
        "The days of the occurrences the event skips, such as 2026-12-08. Replaces the whole list.",
    ),
    ("starts_at", A_TIME),
    ("ends_at", A_TIME),
    ("scheduled_at", A_TIME),
    ("expires_at", A_TIME),
    ("password", "4 to 72 characters"),
];

/// The form's description of a workspace tool whose own one speaks to the
/// model.
const TOOL_HINTS: &[(&str, &str)] = &[
    (
        "notes_append",
        "Add Markdown to the end of a note or of a day's daily note. Text under a heading the note already has goes into that section, without what it already holds.",
    ),
    (
        "notes_upsert",
        "Add list items to one section of a note or of a day's daily note. An item for a day the section already has, or with nearly the same words, is left out.",
    ),
    (
        "notes_update",
        "Change a note's title, body, parent, tags or star. A new body replaces the whole note. A canvas's body cannot be changed.",
    ),
    (
        "notes_replace_section",
        "Replace the text under one heading of a note, up to the next heading of the same or a higher level. The heading line stays.",
    ),
    (
        "notes_edit_canvas",
        "Move, resize, remove, connect or disconnect the cards of a canvas, named by their ids. A change that names a missing card or connection changes nothing.",
    ),
    (
        "notes_publish",
        "Publish a note, or republish it with its current text. It fails when links in it would not work for visitors.",
    ),
    (
        "notes_unpublish",
        "Take a published note offline. It fails when other published notes link to it.",
    ),
    ("notes_restore", "Bring back an archived page or folder."),
    ("projects_create", "Create a project."),
];

/// A tool's description and input schema as the form shows them. A remote
/// or extension tool's are as given; a workspace tool's lose [`HIDDEN`]
/// arguments and speak to the person, not the model.
fn for_form(tool: &Tool) -> (String, Value) {
    if tool.server.is_some() || tool.extension.is_some() {
        return (tool.description.clone(), tool.input_schema.clone());
    }
    let description = TOOL_HINTS
        .iter()
        .find(|(name, _)| *name == tool.name)
        .map(|(_, hint)| (*hint).to_string())
        .unwrap_or_else(|| {
            let sealed = format!(" {}", toolbox::SEALED_WRITE_NOTE);
            let own = tool.description.as_str();
            own.strip_suffix(&sealed).unwrap_or(own).to_string()
        });
    let mut schema = tool.input_schema.clone();
    let required: Vec<String> = schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    if let Some(Value::Object(properties)) = schema.get_mut("properties") {
        properties.retain(|key, _| required.contains(key) || !HIDDEN.contains(&key.as_str()));
        for (key, hint) in ARGUMENT_HINTS {
            if let Some(Value::Object(property)) = properties.get_mut(*key) {
                property.insert("description".into(), json!(hint));
            }
        }
    }
    (description, schema)
}

/// What the form calls an argument: its schema's `title`, else its name with
/// a capital and each run of `_` or `-` as a space, as `labelOf` in the
/// client's `tool_fields.tsx` does.
fn argument_label(schema: &Value, key: &str) -> String {
    if let Some(title) = schema
        .pointer(&format!(
            "/properties/{}",
            key.replace('~', "~0").replace('/', "~1")
        ))
        .and_then(|property| property.get("title"))
        .and_then(Value::as_str)
        .filter(|title| !title.is_empty())
    {
        return title.to_string();
    }
    let mut chars = key.chars();
    let capital: String = match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    };
    let mut out = String::new();
    for c in capital.chars() {
        if c == '_' || c == '-' {
            if !out.ends_with(' ') {
                out.push(' ');
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// A schema problem as `json_schema::problems` words it ("value at `/tags`
/// is not an array"), with the argument named by its label.
fn labelled(schema: &Value, problem: &str) -> String {
    let Some(rest) = problem.strip_prefix("value at `/") else {
        return problem.to_string();
    };
    let Some((pointer, what)) = rest.split_once("` ") else {
        return problem.to_string();
    };
    let mut steps = pointer.split('/');
    let key = steps
        .next()
        .unwrap_or_default()
        .replace("~1", "/")
        .replace("~0", "~");
    let label = argument_label(schema, &key);
    if steps.next().is_some() {
        format!("{label} has a value that {what}")
    } else {
        format!("{label} {what}")
    }
}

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
    in_words(name)
}

/// A tool's name as a label: its words, the first with a capital.
fn in_words(name: &str) -> String {
    let words = servers::first(name, NAME_LIMIT).replace(['_', '-'], " ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => words,
    }
}

/// The tools a fixed step may run for `user` in `account`, under the names
/// the app's AI is given them. First the workspace's that change something:
/// a read is left out, as nobody would see what it answers. Then all the
/// tools, reads too, of the member's own servers that are turned on and
/// signed in.
async fn tools(conn: &mut PgConnection, account: Uuid, user: Uuid) -> Result<Vec<Tool>, ApiError> {
    let mut own = toolbox::own_tools(conn, account).await?;
    // Whether a change of a collection waits is told by what it would do, which
    // a step doesn't look at.
    own.retain(|tool| !own_collections::is(tool));
    let mut remote = toolbox::server_tools(conn, user, &own).await?;
    for tool in &mut remote {
        // The model's description starts with the server's name, which the
        // form shows beside the tool.
        let prefix = tool
            .server
            .as_ref()
            .map(|server| format!("[{}] ", server.name()));
        if let Some(rest) = prefix.and_then(|prefix| tool.description.strip_prefix(&prefix)) {
            tool.description = rest.to_string();
        }
    }
    let mut tools: Vec<Tool> = own.into_iter().filter(|tool| tool.write).collect();
    for tool in tools.iter_mut().filter(|tool| tool.extension.is_none()) {
        versions::without_version(&mut tool.input_schema);
    }
    tools.iter_mut().for_each(step_records::mark);
    tools.extend(passes());
    tools.extend(remote);
    Ok(tools)
}

/// The rule passes a fixed step may run. A pass records each change it
/// makes with one of the workspace's own tools.
pub(super) fn passes() -> Vec<Tool> {
    let mut tools = super::rule_passes::tools();
    tools.extend(super::workspace::task_agents::tools());
    tools.extend(super::workspace::resurfacing::tools());
    tools.extend(super::workspace::people_pages::tools());
    tools.extend(super::workspace::study_agents::tools());
    tools.extend(super::workspace::studio_agents::tools());
    tools.extend(super::workspace::dev_agents::tools());
    tools
}

/// `GET /workflows/tools`: the tools the member may choose for a fixed step
/// in this workspace. "What's new" isn't among them: the form has its own
/// choice for it.
pub(crate) async fn listed(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
) -> Result<Vec<Value>, ApiError> {
    Ok(tools(conn, account, user)
        .await?
        .iter()
        .map(|tool| {
            let (description, input_schema) = for_form(tool);
            json!({
                "name": tool.name,
                "label": label(tool),
                "description": description,
                "input_schema": input_schema,
                "server": tool.server.as_ref().map(|server| server.name()),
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
    let found = tools(conn, account, user)
        .await?
        .into_iter()
        .find(|tool| tool.name == name);
    let Some(tool) = found else {
        return Ok(Err(missing(conn, user, name).await?));
    };
    if let Some(server) = &tool.server
        && !allowed.contains(&server.id)
    {
        return Ok(Err(format!(
            "Remote servers must include {} to run its tool",
            server.name()
        )));
    }
    Ok(Ok(tool))
}

/// Why no tool named `name` can be run: its server is turned off or signed
/// out, or the tool is not there. A server's tool is named after the
/// server, so one whose server was renamed or removed is not there either.
async fn missing(conn: &mut PgConnection, user: Uuid, name: &str) -> Result<String, ApiError> {
    for server in servers::of_user(conn, user).await? {
        if !name.starts_with(&format!("{}__", server.slug())) {
            continue;
        }
        if !server.enabled {
            return Ok(format!("{} is turned off", server.name()));
        }
        if !server.authorized() {
            return Ok(format!("Sign in to {} first", server.name()));
        }
    }
    let shown = servers::first(name, NAME_LIMIT);
    Ok(if name.contains("__") {
        format!("The tool {shown} is no longer available")
    } else {
        format!("The tool {shown} can't be run here")
    })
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
    let schema = &tool.input_schema;
    Some(match toolbox::arguments_wrong(schema, args)? {
        Wrong::Missing(names) => {
            let labels: Vec<String> = names.iter().map(|n| argument_label(schema, n)).collect();
            match labels.as_slice() {
                [one] => format!("{one} is required"),
                [first @ .., last] => format!("{} and {last} are required", first.join(", ")),
                [] => "Tool arguments are missing".into(),
            }
        }
        Wrong::Invalid(problems) => problems
            .iter()
            .map(|problem| labelled(schema, problem))
            .collect::<Vec<_>>()
            .join(", "),
    })
}

/// What is wrong with a fixed step's arguments whatever the tool.
pub(crate) fn shape_problem(arguments: &Value) -> Option<String> {
    if !arguments.is_object() {
        return Some("Tool arguments must be an object".into());
    }
    (arguments.to_string().chars().count() > ARGUMENTS_LIMIT)
        .then(|| format!("Tool arguments is too long (maximum is {ARGUMENTS_LIMIT} characters)"))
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
    if let Some(problem) = shape_problem(arguments) {
        return Ok(Some(problem));
    }
    if tool == whats_new::TOOL {
        return Ok(whats_new::problem(arguments));
    }
    let Value::Object(arguments) = arguments else {
        return Ok(None);
    };
    let tool = match resolve(conn, account, user, tool, allowed).await? {
        Ok(tool) => tool,
        Err(message) => return Ok(Some(message)),
    };
    if let Some(problem) = arguments_problem(&tool, arguments) {
        return Ok(Some(problem));
    }
    // The form shows it at the argument it starts with.
    let gone = step_records::gone(conn, account, &tool, arguments).await?;
    Ok(gone.map(|gone| {
        let label = argument_label(&tool.input_schema, &gone.key);
        format!("{label}: {}", gone.text)
    }))
}

/// What a tool step that a device runs is told when a record its arguments
/// name is gone, as [`run`] fails then.
pub(super) async fn gone(
    conn: &mut PgConnection,
    account: Uuid,
    tool: &str,
    arguments: &Map<String, Value>,
) -> Result<Option<String>, ApiError> {
    let own = toolbox::own_tools(conn, account).await?;
    let Some(mut tool) = own.into_iter().find(|own| own.name == tool) else {
        return Ok(None);
    };
    step_records::mark(&mut tool);
    let gone = step_records::gone(conn, account, &tool, arguments).await?;
    Ok(gone.map(|gone| gone.text))
}

/// The prompt of a fixed step's run, which the run view shows as its first
/// line: the tool's label, as `GET /workflows/tools` answers it. A tool that
/// is no longer there is named by its own words.
pub(crate) async fn prompt(
    conn: &mut PgConnection,
    account: Uuid,
    user: Uuid,
    name: &str,
) -> Result<String, ApiError> {
    let found = tools(conn, account, user)
        .await?
        .into_iter()
        .find(|tool| tool.name == name);
    Ok(found.map_or_else(|| missing_label(name), |tool| label(&tool)))
}

fn missing_label(name: &str) -> String {
    in_words(name.split_once("__").map_or(name, |(_, tool)| tool))
}

/// SQL for whether the run `r` was started as a fixed step: `start` in
/// `routes/workflows.rs` writes the marker, and `POST /ai/runs` drops it
/// from what a client sends.
const MARKED: &str = "r.context @> '{\"fixed\": true}'::jsonb";

/// SQL for whether the run `r` reached no model: a fixed step, or steps
/// that are all tools, so its owner reads and decides it with AI off.
pub(crate) const RUN_IS_FIXED: &str = "(r.context @> '{\"fixed\": true}'::jsonb \
     OR (r.context ? 'steps' AND NOT jsonb_path_exists(r.context -> 'steps', \
     '$[*] ? (@.kind == \"ai\")')))";

/// Whether the fixed step `tool` sends something out of the workspace: a
/// tool of another service, or publishing a note. A tool that is not the
/// workspace's own counts as another service's, so the remote servers are
/// not asked.
pub(crate) async fn reaches_out(
    conn: &mut PgConnection,
    account: Uuid,
    tool: &str,
) -> Result<bool, ApiError> {
    if tool == "notes_publish" {
        return Ok(true);
    }
    if super::rule_passes::is_pass(tool) {
        return Ok(false);
    }
    let own = toolbox::own_tools(conn, account).await?;
    Ok(!own.iter().any(|own| own.name == tool))
}

/// The marker in the context of a run of a workflow that has a `tool`.
pub(crate) fn mark(context: &mut Value) {
    context["fixed"] = json!(true);
}

/// A fixed step: the tool, arguments and servers as the workflow's row
/// holds them when the run is performed, and `saves` as the run was started.
pub(super) struct Step {
    pub(super) tool: String,
    pub(super) arguments: Value,
    pub(super) saves: bool,
    servers: Vec<Uuid>,
    /// For arguments that can hold outside text the run read, or what a model
    /// made of it: the rules for a model's own call then.
    rules: Option<Toolbox>,
    /// The arguments hold an earlier step's output.
    pub(super) filled: bool,
}

impl Step {
    /// One of a workflow's tool steps, its arguments filled in.
    pub(super) fn new(
        tool: String,
        arguments: Value,
        saves: bool,
        servers: Vec<Uuid>,
        rules: Option<Toolbox>,
    ) -> Self {
        Self {
            tool,
            arguments,
            saves,
            servers,
            rules,
            filled: false,
        }
    }
}

/// Why a fixed step failed. Without a cause, the same step may work later.
pub(super) struct Failed {
    pub(super) message: String,
    pub(super) cause: Option<Cause>,
    /// The step's tool was not called, because of what the run or any workflow
    /// of the member may do.
    pub(super) not_made: bool,
}

impl From<String> for Failed {
    fn from(message: String) -> Self {
        Self {
            message,
            cause: None,
            not_made: false,
        }
    }
}

impl Failed {
    /// The step fails again until it is changed.
    fn as_saved(message: String) -> Self {
        Self {
            message,
            cause: Some(Cause::Step),
            not_made: false,
        }
    }

    fn not_made(self) -> Self {
        Self {
            not_made: true,
            ..self
        }
    }

    /// From the error `message` of `tool`. Another service's counts as
    /// passing unless the service itself refused the call, and not for
    /// trouble of its own.
    fn of(tool: &Tool, message: String) -> Self {
        const PASSES: &[&str] = &[
            "again",
            "internal",
            "limit",
            "overload",
            "quota",
            "temporar",
            "timed out",
            "timeout",
            "too many",
            "unavailable",
        ];
        let refused = tool.server.as_ref().is_none_or(|server| {
            let said = message.strip_prefix(server.name()).unwrap_or_default();
            let words = said.to_lowercase();
            (said.starts_with(" answered with an error") || said.starts_with(" refused this"))
                && !PASSES.iter().any(|word| words.contains(word))
        });
        match refused {
            true => Self::as_saved(message),
            false => message.into(),
        }
    }
}

const NO_LONGER_A_STEP: &str =
    "This workflow was changed to follow instructions before the run began. Run it again.";

/// The fixed step that `run` was started to perform; `None` for any other
/// run, whatever its workflow holds now. `Err` when the workflow has had its
/// tool taken away since. The run's context says whether it is a fixed step
/// and whether it saves, so its changes' `auto_apply` and its reply agree.
/// The workflow's row is read without a lock: the step may then call another
/// service.
pub(super) async fn of_run(
    conn: &mut PgConnection,
    run: Uuid,
) -> Result<Option<Result<Step, &'static str>>, sqlx::Error> {
    let row = sqlx::query(&format!(
        "SELECT w.tool, w.tool_arguments, (r.context @> '{{\"saves\": true}}'::jsonb \
         OR (w.tool = '{notify}' AND NOT r.context ?| array['replay', 'limited_to'])) AS saves, \
         w.remote_server_ids FROM ai_runs r JOIN workflows w ON w.id = r.workflow_id \
         WHERE r.id = $1 AND {MARKED}",
        notify = super::workspace::NOTIFY_ME
    ))
    .bind(run)
    .fetch_optional(&mut *conn)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let Some(tool) = row.try_get::<Option<String>, _>("tool")? else {
        return Ok(Some(Err(NO_LONGER_A_STEP)));
    };
    Ok(Some(Ok(Step {
        tool,
        arguments: row
            .try_get::<Option<Value>, _>("tool_arguments")?
            .unwrap_or_else(|| json!({})),
        saves: row.try_get("saves")?,
        servers: row.try_get("remote_server_ids")?,
        rules: None,
        filled: false,
    })))
}

/// Runs a fixed step for the run `by` (its id, user and workspace) and
/// answers the run's reply, or the error it failed with. The tool and its
/// arguments are checked again first: the tool may be gone or take other
/// arguments since the workflow was saved. The step then leaves one change.
/// It stays proposed in "Ask me first", for a tool that [`waits`], where the
/// step's `rules` hold it, and where only the app can save it; otherwise it
/// is applied now, and the run fails when the tool does.
pub(super) async fn run(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    step: Step,
) -> Result<Result<String, Failed>, ApiError> {
    let (_, user, account) = by;
    let mut conn = pool.acquire().await?;
    let tool = match resolve(&mut conn, account, user, &step.tool, &step.servers).await? {
        Ok(tool) => tool,
        Err(message) => return Ok(Err(Failed::as_saved(format!("{message}.")).not_made())),
    };
    let sent = step.arguments.as_object().cloned().unwrap_or_default();
    if let Some(problem) = arguments_problem(&tool, &sent) {
        return Ok(Err(Failed::as_saved(format!(
            "{problem}. The tool changed since this step was saved."
        ))));
    }
    if let Some(gone) = boxed(|| step_records::gone(&mut conn, account, &tool, &sent)).await? {
        return Ok(Err(Failed::as_saved(gone.text)));
    }
    let mut saves = step.saves;
    let mut held = None;
    if let Some(rules) = &step.rules {
        let verdict = rules.verdict(&tool, false);
        let why = rules.reason(verdict);
        match verdict.rule {
            Rule::Block => {
                let why = why.unwrap_or_else(|| "This run can't send anything out.".into());
                return Ok(Err(Failed::as_saved(format!("Not done. {why}")).not_made()));
            }
            Rule::Ask => {
                saves = false;
                held = why;
            }
            // A model calls a tool that needs no approval at once.
            Rule::Allow
                if step.saves
                    && tool.write
                    && !agent::saves_at_once(&tool)
                    && !matches!(tool.kind(), Kind::Offered(_)) =>
            {
                saves = false;
                held = tool.server.is_some().then(|| NOT_ALLOWED.to_string());
            }
            Rule::Allow => {}
        }
    }
    super::step::store_one(&mut conn, by.0, &tool).await;
    let name = tool.name.as_str();
    if super::rule_passes::is_pass(name) {
        drop(conn);
        return Ok(boxed(|| super::rule_passes::run(pool, by, name, saves))
            .await?
            .map_err(Failed::from));
    }
    let workspace = agent::account(&mut conn, account).await?;
    let ws = Ws::new(&workspace, time::zone_of(&workspace.preferences));
    // A task agent's rule pass works out its changes itself and records
    // each one as this step would, so the pass never waits for the member.
    if super::workspace::task_agents::SCANS.contains(&name) {
        drop(conn);
        return Ok(
            boxed(|| super::workspace::task_agents::scan(pool, by, name, saves, &ws))
                .await?
                .map_err(Failed::from),
        );
    }
    if super::workspace::resurfacing::SCANS.contains(&name) {
        drop(conn);
        return Ok(
            boxed(|| super::workspace::resurfacing::scan(pool, by, name, saves, &ws))
                .await?
                .map_err(Failed::from),
        );
    }
    if super::workspace::people_pages::SCANS.contains(&name) {
        drop(conn);
        return Ok(
            boxed(|| super::workspace::people_pages::scan(pool, by, name, saves, &ws))
                .await?
                .map_err(Failed::from),
        );
    }
    if super::workspace::study_agents::SCANS.contains(&name) {
        drop(conn);
        return Ok(
            boxed(|| super::workspace::study_agents::scan(pool, by, name, saves, &ws))
                .await?
                .map_err(Failed::from),
        );
    }
    if super::workspace::studio_agents::SCANS.contains(&name) {
        drop(conn);
        return Ok(
            boxed(|| super::workspace::studio_agents::scan(pool, by, name, saves, &ws))
                .await?
                .map_err(Failed::from),
        );
    }
    if super::workspace::dev_agents::SCANS.contains(&name) {
        drop(conn);
        return Ok(
            boxed(|| super::workspace::dev_agents::scan(pool, by, name, saves, &ws))
                .await?
                .map_err(Failed::from),
        );
    }
    let mut args = tool.sent_args(&Value::Object(sent));
    if let Err(message) = agent::keep_day(&tool, &mut args, ws.zone) {
        return Ok(Err(Failed::as_saved(format!(
            "The step could not be run: {message}."
        ))));
    }
    agent::keep_zone(&mut conn, &ws, false, &tool, &mut args).await?;
    if step.filled {
        toolbox::whole_days(&tool, &mut args, ws.zone);
        if let Some(refused) = clock_words::refused(&mut conn, &ws, user, &tool, &args).await? {
            return Ok(Err(Failed::from(refused).not_made()));
        }
    }
    let older = if tool.server.is_none() {
        let workflow: Option<Uuid> = sqlx::query_scalar(
            "SELECT workflow_id FROM ai_runs WHERE id = $1 AND NOT context ? 'replay'",
        )
        .bind(by.0)
        .fetch_optional(&mut *conn)
        .await?
        .flatten();
        super::same_section::waiting(&mut conn, &ws, (by.0, user, workflow), name, &args).await?
    } else {
        Vec::new()
    };
    let done = boxed(|| {
        record_held(
            pool, conn, by, &tool, args, saves, &ws, None, held, true, None,
        )
    })
    .await?;
    // Only now, so that the older change still waits when this one fails.
    if done.is_ok() && !older.is_empty() {
        replace(pool, account, name, &older).await?;
    }
    Ok(done.map_err(|message| Failed::of(&tool, message)))
}

/// Takes back waiting changes to a section of a note that a new one of the
/// same tool says again.
async fn replace(pool: &PgPool, account: Uuid, tool: &str, ids: &[Uuid]) -> Result<(), ApiError> {
    let mut tx = pool.begin().await?;
    // The server keeps no text of an encrypted note once it is decided.
    let forget = toolbox::seals_note(&mut tx, account, tool).await?;
    sqlx::query(
        "UPDATE ai_actions SET status = 'replaced', updated_at = $2, \
         arguments = CASE WHEN $3 THEN '{}'::jsonb ELSE arguments END, \
         result = CASE WHEN $3 THEN NULL ELSE result END \
         WHERE id = ANY($1) AND status = 'proposed'",
    )
    .bind(ids)
    .bind(time::now())
    .bind(forget)
    .execute(&mut *tx)
    .await?;
    actions::forget_keyed(&mut tx, ids).await?;
    tx.commit().await?;
    Ok(())
}

/// Records `tool` with `args` as a change of run `by`, and saves it at once
/// when `saves` and nothing holds it. Answers what became of it.
pub(super) async fn record(
    pool: &PgPool,
    conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
    by: (Uuid, Uuid, Uuid),
    tool: &Tool,
    args: Map<String, Value>,
    saves: bool,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    record_as(pool, conn, by, tool, args, saves, ws, None).await
}

/// [`record`], with the change's line given rather than worked out from
/// the tool, for a pass that knows better words for it.
#[allow(clippy::too_many_arguments)]
pub(super) async fn record_as(
    pool: &PgPool,
    conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
    by: (Uuid, Uuid, Uuid),
    tool: &Tool,
    args: Map<String, Value>,
    saves: bool,
    ws: &Ws,
    summary: Option<String>,
) -> Result<Result<String, String>, ApiError> {
    record_found(pool, conn, by, tool, args, saves, ws, summary, None).await
}

/// [`record_as`], for a change that waits because of `held`, if anything.
#[allow(clippy::too_many_arguments)]
pub(super) async fn record_found(
    pool: &PgPool,
    mut conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
    by: (Uuid, Uuid, Uuid),
    tool: &Tool,
    args: Map<String, Value>,
    saves: bool,
    ws: &Ws,
    summary: Option<String>,
    held: Option<String>,
) -> Result<Result<String, String>, ApiError> {
    // The pass chose the time, unlike a step whose owner wrote it in the form.
    if let Some(refused) = clock_words::refused(&mut conn, ws, by.1, tool, &args).await? {
        return Ok(Err(refused));
    }
    record_held(
        pool, conn, by, tool, args, saves, ws, summary, held, true, None,
    )
    .await
}

/// [`record`], for a run that is made as done, with its changes to follow:
/// each waits for the member.
pub(super) async fn record_of_done(
    pool: &PgPool,
    conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
    by: (Uuid, Uuid, Uuid),
    tool: &Tool,
    args: Map<String, Value>,
    ws: &Ws,
) -> Result<Result<String, String>, ApiError> {
    record_held(
        pool, conn, by, tool, args, false, ws, None, None, false, None,
    )
    .await
}

/// [`record`], for a task made from `source`.
#[allow(clippy::too_many_arguments)]
pub(super) async fn record_from(
    pool: &PgPool,
    conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
    by: (Uuid, Uuid, Uuid),
    tool: &Tool,
    args: Map<String, Value>,
    saves: bool,
    ws: &Ws,
    source: Option<Box<TaskSource>>,
) -> Result<Result<String, String>, ApiError> {
    record_held(
        pool, conn, by, tool, args, saves, ws, None, None, true, source,
    )
    .await
}

/// [`record_as`], for a change that waits because of `held`, if anything.
/// `running`: a server performs the run, and nothing is written once the run
/// has ended.
#[allow(clippy::too_many_arguments)]
async fn record_held(
    pool: &PgPool,
    mut conn: sqlx::pool::PoolConnection<sqlx::Postgres>,
    by: (Uuid, Uuid, Uuid),
    tool: &Tool,
    mut args: Map<String, Value>,
    saves: bool,
    ws: &Ws,
    summary: Option<String>,
    held: Option<String>,
    running: bool,
    source: Option<Box<TaskSource>>,
) -> Result<Result<String, String>, ApiError> {
    let account = by.2;
    let tool = tool.clone();
    toolbox::whole_days(&tool, &mut args, ws.zone);
    if tool.server.is_none()
        && let Some(refused) =
            agent::link_step_images(&mut conn, by.0, account, &tool, &mut args).await?
    {
        return Ok(Err(refused));
    }
    if tool.server.is_none()
        && let Some(problem) =
            super::executor::depth_problem(&mut conn, account, &tool.name, &args).await?
    {
        return Ok(Err(problem.to_string()));
    }
    let summary = match summary {
        Some(summary) => summary,
        None => toolbox::summary(&mut conn, &tool, &args, account, ws.zone, None).await?,
    };
    // Only the server can make these writes, and it can't once notes are
    // sealed: nothing is proposed for a device to apply.
    if tool.server.is_none()
        && super::workspace::research::SERVER_NOTE_WRITES.contains(&tool.name.as_str())
        && crate::routes::sealed::current_version(&mut conn, account, "pages")
            .await?
            .is_some()
    {
        return Ok(Ok(super::workspace::research::SEALED_WAIT.to_string()));
    }
    let sealed_note =
        tool.server.is_none() && toolbox::seals_note(&mut conn, account, &tool.name).await?;
    let args = Value::Object(args);
    let mut tx = conn.begin().await?;
    if running && !agent::hold_running(&mut tx, by.0).await? {
        return Err(agent::run_ended());
    }
    let mut replies = Vec::new();
    if let (Some(server), Some(name), Some(args)) =
        (&tool.server, &tool.remote_name, args.as_object())
    {
        let (run, user, account) = by;
        let reader = super::sources::By { run, user, account };
        match origins::waiting_replies(&mut tx, reader, server, name, args).await? {
            origins::Waiting::Older(older) => replies = older,
            origins::Waiting::Kept(_) => {
                return Ok(Ok(
                    "A reply to this message already waits for you.".to_string()
                ));
            }
        }
    }
    let action = agent::propose(&mut tx, by, &tool, args, &summary, time::now(), None).await?;
    if !replies.is_empty() {
        origins::replace_replies(&mut tx, &replies, action).await?;
    }
    let made_from = source.is_some();
    if let Some(source) = source {
        origins::set(&mut tx, action, &source).await?;
    }
    if let Some(why) = held {
        sqlx::query("UPDATE ai_actions SET wait_reason = $2 WHERE id = $1")
            .bind(action)
            .bind(&why)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(Ok(format!("Waiting: {summary}. {why}")));
    }
    tx.commit().await?;
    if made_from {
        origins::slack_name(pool, action);
    }
    if saves && matches!(tool.kind(), Kind::Offered(_)) {
        drop(conn);
        return Ok(Ok(
            match actions::reply::save_allowed(pool, action).await? {
                true => format!("Done: {summary}."),
                false => format!("Waiting for you: {summary}."),
            },
        ));
    }
    if !saves || waits(&tool) {
        return Ok(Ok(format!("Waiting for you: {summary}.")));
    }
    // The server holds no key for the notes, so it never saves this itself.
    if sealed_note {
        return Ok(Ok(format!("Waiting for one of your devices: {summary}.")));
    }
    drop(conn);
    Ok(match save_now(pool, by, action, ws).await? {
        Saved::Done => Ok(format!("Done: {summary}.")),
        Saved::Held(why) => Ok(format!("Waiting: {summary}. {why}")),
        Saved::Failed(error) => Err(error),
        Saved::Refused(message) => Ok(format!("Waiting for you: {summary}. {message}")),
        Saved::Rejected(reason) => Ok(format!(
            "Not saved ({reason}). It waits for you: {summary}."
        )),
    })
}

/// What became of a proposed change a step saves at once.
pub(super) enum Saved {
    Done,
    /// Edit etiquette holds it while its record is in use; why.
    Held(String),
    /// The tool failed; its error.
    Failed(String),
    /// The executor would not save it unasked; it waits, for this reason.
    Refused(String),
    /// The workspace refused it; it waits, for this reason.
    Rejected(String),
}

/// Saves the proposed change `action` of the run `by` (its id, user and
/// workspace) now, while the run goes on, unless edit etiquette holds it
/// (etiquette.rs). As for an AI run that saves at once, a change the executor
/// or the workspace refuses stays for the member, who sees why when accepting
/// it.
pub(super) async fn save_now(
    pool: &PgPool,
    by: (Uuid, Uuid, Uuid),
    action: Uuid,
    ws: &Ws,
) -> Result<Saved, ApiError> {
    let mut tx = pool.begin().await?;
    let Some(row) = actions::locked_for_run(&mut tx, by, action).await? else {
        return Err(agent::run_ended());
    };
    if let Some(why) = super::etiquette::hold(&mut tx, action).await? {
        tx.commit().await?;
        return Ok(Saved::Held(why.to_string()));
    }
    // The member chose the tool and its arguments, so another service's tool
    // is called too.
    let mut claimed = None;
    let applied = if row.remote() {
        executor::claim_remote(&mut tx, &row, None, false)
            .await
            .map(|claim| {
                claimed = Some(claim);
                Events::new(by.2)
            })
    } else {
        boxed(|| executor::apply_fixed(&mut tx, &row, ws)).await
    };
    match applied {
        Ok(events) => {
            tx.commit().await?;
            events.send(pool);
            if row.tool.starts_with("events_") {
                super::moved_dates::join_saved(pool, ws, by.0).await;
            }
            if let Some(claimed) = claimed {
                executor::call_claimed(pool, claimed).await?;
            }
            let row = actions::reload(&mut *pool.acquire().await?, action).await?;
            Ok(if row.status == actions::ActionStatus::Applied {
                Saved::Done
            } else {
                Saved::Failed(
                    row.error
                        .filter(|error| !params::blank(error))
                        .unwrap_or_else(|| "The tool failed.".into()),
                )
            })
        }
        Err(Failure::Refused(message)) => {
            tx.rollback().await?;
            Ok(Saved::Refused(message))
        }
        Err(Failure::Api(error)) if error.status().is_client_error() => {
            tx.rollback().await?;
            let reason = error.body()["error"].as_str().unwrap_or("it was refused");
            Ok(Saved::Rejected(reason.to_string()))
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
        assert_eq!(problem(json!({})).as_deref(), Some("Id is required"));
        assert_eq!(
            problem(json!({ "id": 7 })).as_deref(),
            Some("Id is not a string")
        );
        assert_eq!(
            problem(json!({ "id": "r1", "when": "now" })).as_deref(),
            Some("Tool arguments can't include when")
        );
    }

    #[test]
    fn the_form_leaves_out_ids_and_confirmations_unless_required() {
        let tools = super::super::workspace::tools();
        let schema = |name: &str| {
            let tool = tools.iter().find(|t| t.name == name).unwrap();
            let tool = Tool {
                description: tool.description.into(),
                input_schema: tool.input_schema.clone(),
                ..workspace_tool(name)
            };
            for_form(&tool)
        };
        let keys = |name: &str| -> Vec<String> {
            schema(name).1["properties"]
                .as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect()
        };
        for name in [
            "tasks_create",
            "events_update",
            "notes_create",
            "notes_publish",
        ] {
            let hidden: Vec<String> = keys(name)
                .into_iter()
                .filter(|key| HIDDEN.contains(&key.as_str()))
                .collect();
            assert!(hidden.is_empty(), "{name} shows {hidden:?}");
        }
        assert!(keys("events_update").contains(&"id".to_string()));
        // Required, so kept.
        assert!(keys("notes_move").contains(&"parent_id".to_string()));
        let (_, tasks) = schema("tasks_create");
        assert!(!tasks.to_string().contains("whenever the user"), "{tasks}");
        let (described, _) = schema("notes_publish");
        assert!(!described.contains("confirm"), "{described}");
    }
}
