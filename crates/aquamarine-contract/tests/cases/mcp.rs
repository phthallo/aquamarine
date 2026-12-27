//! `/mcp`, the workspace's MCP server: one JSON-RPC message per POST,
//! answered as JSON. Tool text is pretty JSON whose key order differs
//! between the servers, so results are compared by `structuredContent` and
//! the parsed text.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, excerpt};
use serde_json::{Value, json};
use uuid::Uuid;

use super::integrations::{location, query_param, redirects_to_path};
use super::signin::{Browser, encode, page};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("mcp/refusals", refusals),
    case("mcp/initialize", initialize),
    case("mcp/json-rpc-errors", json_rpc_errors),
    case("mcp/scopes", scopes),
    case("mcp/tool-calls", tool_calls),
    case(
        "mcp/projects-tags-and-note-moves",
        projects_tags_and_note_moves,
    ),
    case("mcp/project-writes", project_writes),
    case("mcp/today", today),
    case("mcp/tasks-list-limit", tasks_list_limit),
    case("mcp/tasks-list-days", tasks_list_days),
    case("mcp/tasks-assignee", tasks_assignee),
    case("mcp/tasks-blocked-and-snoozed", tasks_blocked_snoozed),
    case("mcp/members-list", members_list),
    case("mcp/starred-notes", starred_notes),
    case("mcp/notifications", notifications),
    case("mcp/notes-list-query-is-literal-text", notes_list_query),
    case("mcp/search-answers-the-passage", search_passage),
    case("mcp/canvas-notes", canvas_notes),
    case("mcp/canvas-add-card", canvas_add_card),
    case("mcp/canvas-edit-cards", canvas_edit_cards),
    case("mcp/canvas-long-card", canvas_long_card),
    case("mcp/canvas-card-left-out", canvas_card_left_out),
    case("mcp/an-overwrite-needs-the-text-it-read", overwrite_read),
    case("mcp/an-overwrite-never-shows-unread-text", overwrite_unread),
    case("mcp/overwrites-at-once-save-one", overwrites_at_once),
    case(
        "mcp/a-waiting-overwrite-is-checked-on-accept",
        overwrite_accepted,
    ),
    case(
        "mcp/the-in-app-agent-redoes-a-refused-overwrite",
        overwrite_redone,
    ),
    case(
        "mcp/a-saved-section-edit-gives-no-version-of-unread-text",
        overwrite_waited,
    ),
    case("mcp/a-tasks-link-keeps-a-save-made-meanwhile", link_waits),
    case("mcp/writes-are-recorded", writes_are_recorded),
    case("mcp/hours-without-ai", hours_without_ai),
    case(
        "mcp/saved-tasks-and-events-name-their-day",
        saved_name_their_day,
    ),
    case("mcp/resources", resources),
    case("mcp/publication-tools", publication_tools),
    case("mcp/extension-tools", extension_tools),
    case("mcp/oauth-sign-in", oauth_sign_in),
];

/// The tools a full token lists, in order: `McpWorkspace::TOOLS` without
/// the assistant-only tools.
const ALL_TOOLS: &[&str] = &[
    "notes_list",
    "notes_get",
    "notes_create",
    "notes_update",
    "notes_append",
    "notes_upsert",
    "notes_replace_section",
    "notes_archive",
    "notes_publication_get",
    "notes_publish",
    "notes_unpublish",
    "tasks_list",
    "tasks_get",
    "tasks_create",
    "tasks_update",
    "tasks_complete",
    "tasks_reopen",
    "routines_list",
    "routines_get",
    "routines_start",
    "events_list",
    "events_create",
    "events_update",
    "events_delete",
    "today",
    "reports_time",
    "meetings_tasks",
    "search",
    "about",
    "workflows_list",
    "workflows_run",
    "workflows_propose",
    "agents_list",
    "ask_agent",
    "notes_move",
    "notes_restore",
    "projects_list",
    "projects_create",
    "projects_update",
    "tags_list",
    "members_list",
    "activity_list",
    "notifications_list",
    "notifications_read",
    "notes_add_card",
    "notes_edit_canvas",
];

pub(super) fn post(
    env: &Env,
    token: Option<&str>,
    account: Option<&str>,
    body: &str,
) -> Result<Resp, String> {
    let bearer = token.map(|t| format!("Bearer {t}"));
    let mut headers = vec![
        ("Content-Type", "application/json"),
        ("Accept", "application/json, text/event-stream"),
    ];
    if let Some(bearer) = &bearer {
        headers.push(("Authorization", bearer));
    }
    if let Some(account) = account {
        headers.push(("X-Aquamarine-Account", account));
    }
    env.call_out("POST", "/mcp", &headers, Some(body.as_bytes()))
}

pub(super) fn rpc(
    ws: &Workspace,
    token: &str,
    method: &str,
    params: Value,
) -> Result<Resp, String> {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let resp = post(ws.env, Some(token), Some(&ws.account()), &body.to_string())?;
    resp.status(200)?;
    Ok(resp)
}

/// A call that `token` lacks the scope for.
pub(super) fn denied(ws: &Workspace, token: &str, name: &str, why: &str) -> Outcome {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": name, "arguments": {} } });
    post(ws.env, Some(token), Some(&ws.account()), &body.to_string())?.refused(403, why)
}

pub(super) fn call_tool(ws: &Workspace, name: &str, arguments: Value) -> Result<Resp, String> {
    rpc(
        ws,
        &ws.token,
        "tools/call",
        json!({ "name": name, "arguments": arguments }),
    )
}

/// A tool result's `structuredContent`, which must equal its parsed text
/// (a list's text is the bare array, its structured content `{items}`).
fn structured(resp: &Resp) -> Result<Value, String> {
    resp.same("/result/isError", json!(false))?;
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .unwrap_or_default();
    let parsed: Value = serde_json::from_str(text).map_err(|e| format!("tool text: {e}"))?;
    let parsed = if parsed.is_array() {
        json!({ "items": parsed })
    } else {
        parsed
    };
    let structured = resp.at("/result/structuredContent").clone();
    if parsed != structured {
        return Err(format!(
            "tool text {} differs from structuredContent {}",
            excerpt(&parsed),
            excerpt(&structured)
        ));
    }
    Ok(structured)
}

/// A write's result: the record the API answers, plus the id of the
/// write's receipt in Activity.
fn written(resp: &Resp) -> Result<Value, String> {
    let mut made = structured(resp)?;
    let receipt = made.as_object_mut().and_then(|m| m.remove("receipt_id"));
    if !receipt
        .as_ref()
        .and_then(Value::as_str)
        .is_some_and(|r| r.starts_with("a:"))
    {
        return Err(format!("a write answered receipt_id {receipt:?}"));
    }
    Ok(made)
}

/// A tool's error result: its text, and no `structuredContent`.
fn tool_error(resp: &Resp, text: &str) -> Outcome {
    resp.same("/result/isError", json!(true))?;
    resp.same("/result/content", json!([{ "type": "text", "text": text }]))?;
    resp.same("/result/structuredContent", Value::Null)
}

/// The version `notes_get` gives of a note's text, or of one section's.
pub(super) fn version(ws: &Workspace, id: &str, heading: Option<&str>) -> Result<String, String> {
    let mut arguments = json!({ "id": id });
    if let Some(heading) = heading {
        arguments["heading"] = json!(heading);
    }
    let read = structured(&call_tool(ws, "notes_get", arguments)?)?;
    read["version"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("notes_get gave no version: {}", excerpt(&read)))
}

/// What an overwrite's refusal shows after its message.
fn overwrite_refused(resp: &Resp) -> Result<Value, String> {
    resp.same("/result/isError", json!(true))?;
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .unwrap_or_default();
    let (message, shown) = text.split_once('\n').unwrap_or((text, "{}"));
    if !message.starts_with("Nothing was saved") {
        return Err(format!("refused with {text:?}"));
    }
    serde_json::from_str(shown).map_err(|e| format!("refusal: {e}"))
}

fn error(resp: &Resp, code: i64, message: &str, data: Value) -> Outcome {
    resp.same(
        "/error",
        json!({ "code": code, "message": message, "data": data }),
    )
}

fn refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let ping = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    post(env, None, None, ping)?.refused(401, "unauthenticated")?;
    let bearer = format!("Bearer {}", ws.token);
    env.call_out(
        "POST",
        "/mcp?token=aqm_anything",
        &[
            ("Content-Type", "application/json"),
            ("Authorization", &bearer),
        ],
        Some(ping.as_bytes()),
    )?
    .refused(
        400,
        "send the token in the Authorization header, not the URL",
    )?;
    for method in ["GET", "DELETE"] {
        env.call_out(method, "/mcp", &[("Authorization", &bearer)], None)?
            .refused(405, "only POST is supported")?;
        env.call_out(method, "/mcp", &[], None)?
            .refused(401, "unauthenticated")?;
    }
    post(env, Some(&ws.token), Some(&ws.account()), "[]")?
        .refused(400, "one JSON-RPC message per request")?;

    let (_, _, _, no_user) = env.identity("nouser", None)?;
    post(env, Some(&no_user), None, ping)?.refused(403, "profile incomplete")?;
    let (_, _, _, no_workspace) = env.identity("noworkspace", Some("Nell"))?;
    post(env, Some(&no_workspace), None, ping)?.refused(403, "no workspace")?;
    post(
        env,
        Some(&ws.token),
        Some(&Uuid::new_v4().to_string()),
        ping,
    )?
    .refused(403, "no workspace")
}

fn initialize(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let instructions = "Notes, tasks, routines and extension records of the Aquamarine workspace \"Kim's workspace\". Dates are in UTC. Writes here may start the owner's workflows. Call workflows_list before writing in response to a change you observed.";
    let capabilities = json!({
        "tools": { "listChanged": true },
        "prompts": { "listChanged": true },
        "resources": { "listChanged": true },
        "logging": {},
    });
    let cases = [
        ("2025-06-18", "2025-06-18", true, true),
        ("2099-01-01", "2025-11-25", true, true),
        ("2025-03-26", "2025-03-26", false, true),
        ("2024-11-05", "2024-11-05", false, false),
    ];
    for (asked, version, titled, instructed) in cases {
        let resp = rpc(
            &ws,
            &ws.token,
            "initialize",
            json!({
                "protocolVersion": asked,
                "capabilities": {},
                "clientInfo": { "name": "contract", "version": "1" },
            }),
        )?;
        let mut server_info = json!({ "name": "aquamarine", "version": "1" });
        if titled {
            server_info["title"] = json!("Kim's workspace");
        }
        let mut expected = json!({
            "protocolVersion": version,
            "capabilities": capabilities,
            "serverInfo": server_info,
        });
        if instructed {
            expected["instructions"] = json!(instructions);
        }
        resp.same("/result", expected)?;
    }
    let resp = rpc(&ws, &ws.token, "server/discover", Value::Null)?;
    resp.same(
        "/result",
        json!({
            "supportedVersions": ["2026-07-28"],
            "capabilities": { "tools": {}, "prompts": {}, "resources": {}, "logging": {} },
            "instructions": instructions,
            "_meta": {
                "io.modelcontextprotocol/serverInfo": {
                    "name": "aquamarine",
                    "title": "Kim's workspace",
                    "version": "1",
                },
            },
            "ttlMs": 0,
            "cacheScope": "private",
            "resultType": "complete",
        }),
    )?;

    // A tool-less extension the member turned on is listed to a token that
    // may read notes, and not to one that may not.
    ws.put(
        "/extensions/personal",
        json!({ "name": "Personal", "version": "2.0.3", "collections": {}, "tools": [],
            "workflows": [], "scopes": ["read:notes"], "description": "Notes tagged personal" }),
    )?
    .status(200)?;
    ws.patch(
        "/me",
        json!({ "extension_approvals": {
            "personal": { "scopes": ["read:notes"], "source": "official" } } }),
    )?
    .status(200)?;
    let listed =
        "<installed_extensions>\n- Personal: Notes tagged personal\n</installed_extensions>";
    let told = |token: &str| -> Result<String, String> {
        let resp = rpc(&ws, token, "server/discover", Value::Null)?;
        Ok(resp
            .at("/result/instructions")
            .as_str()
            .unwrap_or_default()
            .to_string())
    };
    let full = told(&ws.token)?;
    if !full.starts_with(instructions) || !full.ends_with(listed) {
        return Err(format!("full token instructions: {full}"));
    }
    let tasks = told(&ws.scoped(&["read:tasks"])?)?;
    if tasks.contains("Personal") {
        return Err(format!("read:tasks token instructions: {tasks}"));
    }
    Ok(())
}

fn json_rpc_errors(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let send = |body: Value| post(env, Some(&ws.token), Some(&ws.account()), &body.to_string());
    let invalid = |body: Value, id: Value, data: &str| -> Outcome {
        let resp = send(body)?;
        resp.status(200)?;
        resp.same("/id", id)?;
        error(&resp, -32600, "Invalid Request", json!(data))
    };
    invalid(
        json!({ "jsonrpc": "1.0", "id": 1, "method": "ping" }),
        json!(1),
        "JSON-RPC version must be 2.0",
    )?;
    invalid(
        json!({ "jsonrpc": "2.0", "id": null, "method": "ping" }),
        Value::Null,
        "Request ID must not be null",
    )?;
    invalid(
        json!({ "jsonrpc": "2.0", "id": 1.5, "method": "ping" }),
        Value::Null,
        "Request ID must be a string or an integer",
    )?;
    invalid(
        json!({ "jsonrpc": "2.0", "id": "a", "method": "rpc.ping" }),
        json!("a"),
        "Method name must be a string and not start with \"rpc.\"",
    )?;
    let resp = send(json!({ "jsonrpc": "2.0", "id": 2, "method": "ping", "params": "x" }))?;
    error(
        &resp,
        -32602,
        "Invalid params",
        json!("Method parameters must be an array or an object or null"),
    )?;
    let resp = send(json!({ "jsonrpc": "2.0", "id": 3, "method": "nothing/here" }))?;
    resp.same("/id", json!(3))?;
    error(&resp, -32601, "Method not found", json!("nothing/here"))?;

    rpc(&ws, &ws.token, "prompts/list", json!({}))?.same("/result", json!({ "prompts": [] }))?;
    let resp = rpc(&ws, &ws.token, "prompts/get", json!({ "name": "x" }))?;
    error(
        &resp,
        -32602,
        "Prompt not found x",
        json!("Prompt not found x"),
    )?;
    let resp = rpc(
        &ws,
        &ws.token,
        "completion/complete",
        json!({ "ref": { "type": "ref/prompt", "name": "x" }, "argument": { "name": "a", "value": "b" } }),
    )?;
    error(
        &resp,
        -32601,
        "Method not found",
        json!("Server does not support completions (required for completion/complete)"),
    )?;
    let resp = send(json!({ "jsonrpc": "2.0", "id": 4, "method": "ping" }))?;
    resp.same("/result", json!({}))?;
    rpc(
        &ws,
        &ws.token,
        "logging/setLevel",
        json!({ "level": "info" }),
    )?
    .same("/result", json!({}))?;
    for method in ["resources/subscribe", "resources/unsubscribe"] {
        let resp = rpc(
            &ws,
            &ws.token,
            method,
            json!({ "uri": "aquamarine://notes/x" }),
        )?;
        let data = format!("Server does not support resources.subscribe (required for {method})");
        error(&resp, -32601, "Method not found", json!(data))?;
    }
    send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))?.status(202)
}

fn scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let names = |token: &str| -> Result<Vec<Value>, String> {
        Ok(rpc(&ws, token, "tools/list", json!({}))?.pluck("/result/tools", "name"))
    };
    let full = names(&ws.token)?;
    if full != ALL_TOOLS.iter().map(|n| json!(n)).collect::<Vec<_>>() {
        return Err(format!("a full token lists {full:?}"));
    }
    let tools = rpc(&ws, &ws.token, "tools/list", json!({}))?;
    tools.same(
        "/result/tools/0/inputSchema/$schema",
        json!("https://json-schema.org/draft/2020-12/schema"),
    )?;

    let tasks = ws.scoped(&["read:tasks"])?;
    let listed = names(&tasks)?;
    if listed
        != vec![
            json!("tasks_list"),
            json!("tasks_get"),
            json!("search"),
            json!("about"),
            json!("activity_list"),
        ]
    {
        return Err(format!("a read:tasks token lists {listed:?}"));
    }
    let templates = rpc(&ws, &tasks, "resources/templates/list", json!({}))?;
    if templates.pluck("/result/resourceTemplates", "name") != vec![json!("tasks")] {
        return Err(format!(
            "a read:tasks token lists templates {}",
            excerpt(templates.at("/result"))
        ));
    }
    rpc(&ws, &tasks, "resources/list", json!({}))?.same(
        "/result/resources",
        json!([{ "uri": "aquamarine://activity", "name": "Activity", "mimeType": "application/json" }]),
    )?;

    let body = |method: &str, params: Value| {
        json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string()
    };
    let denied = post(
        env,
        Some(&tasks),
        Some(&ws.account()),
        &body(
            "tools/call",
            json!({ "name": "tasks_create", "arguments": { "title": "x" } }),
        ),
    )?;
    denied.refused(403, "scope write:tasks required")?;
    denied.same("/scopes", json!(["write:tasks"]))?;
    post(
        env,
        Some(&tasks),
        Some(&ws.account()),
        &body("resources/read", json!({ "uri": "aquamarine://notes/x" })),
    )?
    .refused(403, "scope read:notes required")?;
    let none = ws.scoped(&["write:tasks"])?;
    let denied = post(
        env,
        Some(&none),
        Some(&ws.account()),
        &body(
            "tools/call",
            json!({ "name": "search", "arguments": { "query": "x" } }),
        ),
    )?;
    denied.refused(403, "a read scope is required")?;
    // A tool no token may call is not denied but unknown.
    let resp = rpc(
        &ws,
        &tasks,
        "tools/call",
        json!({ "name": "tasks_pause", "arguments": {} }),
    )?;
    error(
        &resp,
        -32602,
        "Invalid params",
        json!("Tool not found: tasks_pause"),
    )
}

/// An MCP client can find the project ids and tag names that tasks take,
/// file a note in a folder, and bring back an archived note.
fn projects_tags_and_note_moves(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let project = ws.create("/projects", json!({ "name": "Garden", "color": "green" }))?;
    ws.create(
        "/tasks",
        json!({ "title": "Water the ferns", "tags": ["outside"] }),
    )?;
    let projects = structured(&call_tool(&ws, "projects_list", json!({}))?)?;
    if projects["items"]
        .as_array()
        .map(|p| p.iter().map(|p| p["id"].clone()).collect::<Vec<_>>())
        != Some(vec![json!(project)])
    {
        return Err(format!("projects_list answered {}", excerpt(&projects)));
    }
    let tags = structured(&call_tool(&ws, "tags_list", json!({}))?)?;
    if tags["items"].as_array().map(|t| {
        t.iter()
            .map(|t| (t["name"].clone(), t["uses"].clone()))
            .collect::<Vec<_>>()
    }) != Some(vec![(json!("outside"), json!(1))])
    {
        return Err(format!("tags_list answered {}", excerpt(&tags)));
    }

    let folder = ws.create("/pages", json!({ "title": "Plans", "kind": "folder" }))?;
    let note = ws.create("/pages", json!({ "title": "Beds", "body": "Raise them." }))?;
    structured(&call_tool(
        &ws,
        "notes_move",
        json!({ "id": note, "parent_id": folder }),
    )?)?;
    ws.get(&format!("/pages/{note}"))?
        .same("/parent_id", json!(folder))?;
    ws.post(&format!("/pages/{note}/archive"), json!({}))?
        .ok()?;
    structured(&call_tool(&ws, "notes_restore", json!({ "id": note }))?)?;
    ws.get(&format!("/pages/{note}"))?
        .same("/archived_at", Value::Null)
}

/// `projects_create` and `projects_update` make and change a project as
/// `POST` and `PATCH /projects` do, with their validation and scope, and
/// each change is recorded so the app can undo it. Archiving stays in the
/// app.
fn project_writes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = written(&call_tool(
        &ws,
        "projects_create",
        json!({ "name": "Garden", "color": "green", "keyword": "Garden" }),
    )?)?;
    let id = made["id"].as_str().unwrap_or_default().to_string();
    let rest = ws.get(&format!("/projects/{id}"))?;
    rest.ok()?;
    if made != rest.body || rest.body["keyword"] != json!("garden") {
        return Err(format!(
            "projects_create answered {}, the API {}",
            excerpt(&made),
            excerpt(&rest.body)
        ));
    }
    for (arguments, message) in [
        (json!({ "name": " " }), "Name can't be blank"),
        (
            json!({ "name": "Allotment", "keyword": "garden" }),
            "Keyword has already been taken",
        ),
    ] {
        let resp = call_tool(&ws, "projects_create", arguments.clone())?;
        let text = resp
            .at("/result/content/0/text")
            .as_str()
            .unwrap_or_default();
        if resp.at("/result/isError") != &json!(true) || !text.contains(message) {
            return Err(format!("projects_create {arguments} answered {text:?}"));
        }
    }

    let renamed = structured(&call_tool(
        &ws,
        "projects_update",
        json!({ "id": id, "name": "Allotment" }),
    )?)?;
    if renamed["name"] != json!("Allotment") || renamed["color"] != json!("green") {
        return Err(format!("projects_update answered {}", excerpt(&renamed)));
    }
    let undo = |tool: &str, project: &str| -> Outcome {
        let action: Uuid = env.insert(
            sqlx::query(
                "SELECT id FROM ai_actions WHERE account_id = $1 AND tool = $2 \
                 AND status = 'applied' AND client = 'Contract' AND result->>'id' = $3",
            )
            .bind(ws.account_id)
            .bind(tool)
            .bind(project),
        )?;
        let resp = ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?;
        if resp.status != 200 {
            return Err(format!("undo {tool}: {}", resp.body["error"]));
        }
        Ok(())
    };
    undo("projects_update", &id)?;
    ws.get(&format!("/projects/{id}"))?
        .same("/name", json!("Garden"))?;
    let shed = structured(&call_tool(
        &ws,
        "projects_create",
        json!({ "name": "Shed" }),
    )?)?;
    let shed = shed["id"].as_str().unwrap_or_default().to_string();
    undo("projects_create", &shed)?;
    ws.get(&format!("/projects/{shed}"))?.status(404)?;

    let resp = call_tool(&ws, "projects_archive", json!({ "id": id }))?;
    error(
        &resp,
        -32602,
        "Invalid params",
        json!("Tool not found: projects_archive"),
    )?;
    let reads = ws.scoped(&["read:projects"])?;
    let denied = post(
        env,
        Some(&reads),
        Some(&ws.account()),
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                 "params": { "name": "projects_create", "arguments": { "name": "x" } } })
        .to_string(),
    )?;
    denied.refused(403, "scope write:projects required")?;
    denied.same("/scopes", json!(["write:projects"]))
}

/// `today` lists what `GET /today` does for a day, briefly: the day's
/// tasks, the oldest 20 overdue ones with their count, its events and the
/// routines set for its weekday. It needs every read scope `/today` needs
/// but the workspace's. The workspace is in UTC; 2026-12-16 is a Wednesday.
fn today(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Standup", "scheduled_at": "2026-12-16T09:30:00Z" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Pay rent", "due_on": "2026-12-16" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Book flights", "due_on": "2026-12-17" }),
    )?;
    ws.create("/tasks", json!({ "title": "Someday" }))?;
    let done = ws.create("/tasks", json!({ "title": "Old", "due_on": "2026-12-01" }))?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?
        .ok()?;
    for day in 1..=21 {
        ws.create(
            "/tasks",
            json!({ "title": format!("Late {day}"), "due_on": format!("2026-11-{day:02}") }),
        )?;
    }
    ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": "2026-12-16T14:00:00Z", "ends_at": "2026-12-16T15:00:00Z" }),
    )?;
    ws.create(
        "/calendar_events",
        json!({ "title": "Party", "starts_at": "2026-12-17T19:00:00Z", "ends_at": "2026-12-17T22:00:00Z" }),
    )?;
    for (name, day) in [("Morning", "wednesday"), ("Long run", "saturday")] {
        ws.made(
            "POST",
            "/routines",
            json!({ "name": name, "color": "blue", "days": [day],
                    "steps_attributes": [{ "name": "Start", "estimated_seconds": 60 }] }),
        )?;
    }

    let got = structured(&call_tool(&ws, "today", json!({ "date": "2026-12-16" }))?)?;
    let rest = ws.get("/today?date=2026-12-16")?;
    rest.ok()?;
    let ids = |list: &Value| -> Vec<Value> {
        list.as_array()
            .into_iter()
            .flatten()
            .map(|r| r["id"].clone())
            .collect()
    };
    let rest_tasks: Vec<Value> = ids(&rest.body["scheduled"])
        .into_iter()
        .chain(ids(&rest.body["due"]))
        .collect();
    let rest_overdue: Vec<Value> = ids(&rest.body["overdue"]).into_iter().take(20).collect();
    if got["date"] != json!("2026-12-16")
        || ids(&got["tasks"]) != rest_tasks
        || ids(&got["overdue"]) != rest_overdue
        || got["overdue_count"] != json!(21)
        || ids(&got["events"]) != ids(&rest.body["events"])
        || ids(&got["routines"]) != ids(&rest.body["routines"])
    {
        return Err(format!(
            "today answered {}, GET /today {}",
            excerpt(&got),
            excerpt(&rest.body)
        ));
    }
    let titles = |list: &Value, key: &str| -> Vec<Value> {
        list.as_array()
            .into_iter()
            .flatten()
            .map(|r| r[key].clone())
            .collect()
    };
    if titles(&got["tasks"], "title") != [json!("Standup"), json!("Pay rent")]
        || got["overdue"][0]["title"] != json!("Late 1")
        || titles(&got["events"], "title") != [json!("Dentist")]
        || titles(&got["routines"], "name") != [json!("Morning")]
    {
        return Err(format!("today listed {}", excerpt(&got)));
    }
    // Brief: no notes, tags or steps, and each task names its day in words.
    let standup = &got["tasks"][0];
    if standup.get("notes").is_some()
        || standup.get("tags").is_some()
        || !standup["when"]
            .as_str()
            .is_some_and(|w| w.ends_with("at 09:30"))
        || got["routines"][0]["steps"] != json!(1)
    {
        return Err(format!("today's entries: {}", excerpt(&got)));
    }
    let resp = call_tool(&ws, "today", json!({ "date": "16/12/2026" }))?;
    resp.same("/result/isError", json!(true))?;

    let names = |token: &str| -> Result<Vec<Value>, String> {
        Ok(rpc(&ws, token, "tools/list", json!({}))?.pluck("/result/tools", "name"))
    };
    let reads = ws.scoped(&["read:tasks", "read:calendar", "read:routines"])?;
    if !names(&reads)?.contains(&json!("today")) {
        return Err(format!("a token with the reads lists {:?}", names(&reads)?));
    }
    let partial = ws.scoped(&["read:tasks", "read:calendar"])?;
    let denied = post(
        env,
        Some(&partial),
        Some(&ws.account()),
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                 "params": { "name": "today", "arguments": {} } })
        .to_string(),
    )?;
    denied.refused(403, "scope read:routines required")?;
    denied.same("/scopes", json!(["read:routines"]))
}

/// `members_list` names the members a task's `assignee_id` points at, and
/// the invitations not yet accepted, under the scope `GET /settings/members`
/// takes; a member's email address is not in it.
fn members_list(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ben, _, _) = env.identity("ben", Some("Ben Okafor"))?;
    let ben = ben.ok_or("no user")?;
    env.member(ws.account_id, ben, 0)?;
    ws.post(
        "/settings/invitations",
        json!({ "email_address": "lee@example.com" }),
    )?
    .status(201)?;
    let got = structured(&call_tool(&ws, "members_list", json!({}))?)?;
    let expected = json!([
        { "user_id": ws.user_id.to_string(), "name": "Kim", "role": "owner", "you": true },
        { "user_id": ben.to_string(), "name": "Ben Okafor", "role": "member", "you": false },
    ]);
    if got["members"] != expected {
        return Err(format!("members_list members: {}", excerpt(&got)));
    }
    let invited: Vec<Value> = got["invitations"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|i| i["email_address"].clone())
        .collect();
    if invited != [json!("lee@example.com")] || got["invitations"][0]["created_at"].is_null() {
        return Err(format!("members_list invitations: {}", excerpt(&got)));
    }

    let tasks = ws.scoped(&["read:tasks"])?;
    let denied = post(
        env,
        Some(&tasks),
        Some(&ws.account()),
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                 "params": { "name": "members_list", "arguments": {} } })
        .to_string(),
    )?;
    denied.refused(403, "scope read:settings required")?;
    denied.same("/scopes", json!(["read:settings"]))
}

/// `notes_list` with `starred: true` lists the starred notes, and
/// `notes_update` stars and unstars a note as the app's star does.
fn starred_notes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let budget = ws.create("/pages", json!({ "title": "Budget" }))?;
    let trip = ws.create("/pages", json!({ "title": "Trip" }))?;
    ws.post(&format!("/pages/{budget}/favorite"), json!({}))?
        .ok()?;
    let starred = || -> Result<Vec<Value>, String> {
        let mut ids: Vec<Value> =
            structured(&call_tool(&ws, "notes_list", json!({ "starred": true }))?)?["items"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|n| n["id"].clone())
                .collect();
        ids.sort_by_key(Value::to_string);
        Ok(ids)
    };
    if starred()? != [json!(budget)] {
        return Err(format!("starred notes: {:?}", starred()?));
    }
    structured(&call_tool(
        &ws,
        "notes_update",
        json!({ "id": trip, "starred": true }),
    )?)?;
    ws.get(&format!("/pages/{trip}"))?
        .same("/favorite", json!(true))?;
    structured(&call_tool(
        &ws,
        "notes_update",
        json!({ "id": budget, "starred": false }),
    )?)?;
    if starred()? != [json!(trip)] {
        return Err(format!("starred after changes: {:?}", starred()?));
    }
    // Undo of the unstar puts the star back.
    let action: Uuid = env.insert(
        sqlx::query(
            "SELECT id FROM ai_actions WHERE account_id = $1 AND tool = 'notes_update' \
             AND arguments->>'id' = $2 AND status = 'applied'",
        )
        .bind(ws.account_id)
        .bind(&budget),
    )?;
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()?;
    ws.get(&format!("/pages/{budget}"))?
        .same("/favorite", json!(true))
}

/// `notifications_list` answers the caller's notifications and the ones for
/// everyone, as `GET /notifications` does, and `notifications_read` marks
/// one or all of them read for the caller alone.
fn notifications(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ben, _, _) = env.identity("ben", Some("Ben"))?;
    let ben = ben.ok_or("no user")?;
    env.member(ws.account_id, ben, 0)?;
    let notify = |user: Option<Uuid>, title: &str| -> Result<String, String> {
        env.insert(
            sqlx::query(
                "INSERT INTO notifications (account_id, user_id, kind, title, created_at, updated_at) \
                 VALUES ($1, $2, 'task_reminder', $3, now(), now()) RETURNING id",
            )
            .bind(ws.account_id)
            .bind(user)
            .bind(title.to_string()),
        )
        .map(|id| id.to_string())
    };
    let gate = notify(Some(ws.user_id), "Fix the gate")?;
    notify(None, "Bins go out")?;
    notify(Some(ben), "Ben's dentist")?;
    let unread = |arguments: Value| -> Result<Vec<Value>, String> {
        let mut titles: Vec<Value> = structured(&call_tool(&ws, "notifications_list", arguments)?)?
            ["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| n["read_at"].is_null())
            .map(|n| n["title"].clone())
            .collect();
        titles.sort_by_key(Value::to_string);
        Ok(titles)
    };
    if unread(json!({}))? != [json!("Bins go out"), json!("Fix the gate")] {
        return Err(format!("notifications_list: {:?}", unread(json!({}))?));
    }
    structured(&call_tool(
        &ws,
        "notifications_read",
        json!({ "id": gate }),
    )?)?;
    if unread(json!({ "unread": true }))? != [json!("Bins go out")] {
        return Err(format!("after reading one: {:?}", unread(json!({}))?));
    }
    structured(&call_tool(
        &ws,
        "notifications_read",
        json!({ "all": true }),
    )?)?;
    if !unread(json!({}))?.is_empty() {
        return Err(format!("after reading all: {:?}", unread(json!({}))?));
    }
    let bens: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT COUNT(*) FROM notification_reads r JOIN notifications n \
             ON n.id = r.notification_id WHERE n.account_id = $1 AND r.user_id = $2",
        )
        .bind(ws.account_id)
        .bind(ben),
    )?;
    if bens != 0 {
        return Err("reading all marked the shared notification read for Ben too".into());
    }
    tool_error(
        &call_tool(&ws, "notifications_read", json!({}))?,
        "give id, or all: true",
    )
}

/// `tasks_list` answers at most `limit` tasks.
fn tasks_list_limit(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for title in ["Water the ferns", "Repot the fig", "Sow the beans"] {
        ws.create("/tasks", json!({ "title": title }))?;
    }
    let listed = structured(&call_tool(&ws, "tasks_list", json!({ "limit": 2 }))?)?;
    if listed["items"].as_array().map(Vec::len) != Some(2) {
        return Err(format!("tasks_list answered {}", excerpt(&listed)));
    }
    let listed = structured(&call_tool(&ws, "tasks_list", json!({}))?)?;
    if listed["items"].as_array().map(Vec::len) != Some(3) {
        return Err(format!("tasks_list answered {}", excerpt(&listed)));
    }
    Ok(())
}

/// `tasks_list` with `date`, and `to`, lists the tasks scheduled or due on
/// those days, so a task due with no time is in a week's list.
/// In a shared workspace `tasks_create` makes a task the caller's unless
/// `assignee` names a member, "me" or nobody, and `tasks_list` lists the
/// caller's and unassigned tasks unless asked for others'.
/// `blocked_by` and `snoozed_until` are set through `tasks_update`;
/// `tasks_complete` refuses a blocked task until `anyway`, and `tasks_list`
/// leaves snoozed tasks out unless asked. `tasks_update` with
/// `status: "wont_do"` closes a task as won't do.
fn tasks_blocked_snoozed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = |title: &str| -> Result<String, String> {
        let task = structured(&call_tool(&ws, "tasks_create", json!({ "title": title }))?)?;
        Ok(task["id"].as_str().unwrap_or_default().to_string())
    };
    let venue = made("Book the venue")?;
    let invites = made("Send invitations")?;
    let wake = format!("{}T09:00:00Z", super::today() + chrono::Days::new(3));
    let updated = structured(&call_tool(
        &ws,
        "tasks_update",
        json!({ "id": invites, "blocked_by": [venue], "snoozed_until": wake }),
    )?)?;
    if updated["blocked_by"] != json!([venue]) || updated["snoozed_until"].is_null() {
        return Err(format!("tasks_update answered {}", excerpt(&updated)));
    }
    let titles = |arguments: Value| -> Result<Vec<String>, String> {
        let items = structured(&call_tool(&ws, "tasks_list", arguments)?)?;
        let mut titles: Vec<String> = items["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t["title"].as_str().map(str::to_string))
            .collect();
        titles.sort_unstable();
        Ok(titles)
    };
    if titles(json!({}))? != ["Book the venue"] {
        return Err("tasks_list listed a snoozed task".into());
    }
    if titles(json!({ "include_snoozed": true }))? != ["Book the venue", "Send invitations"] {
        return Err("tasks_list with include_snoozed left a task out".into());
    }
    tool_error(
        &call_tool(&ws, "tasks_complete", json!({ "id": invites }))?,
        "Blocked by Book the venue; pass anyway to complete it",
    )?;
    let done = structured(&call_tool(
        &ws,
        "tasks_complete",
        json!({ "id": invites, "anyway": true }),
    )?)?;
    if done["status"] != json!("done") {
        return Err(format!("tasks_complete answered {}", excerpt(&done)));
    }
    // `status: "wont_do"` closes a task without finishing it.
    let skipped = structured(&call_tool(
        &ws,
        "tasks_update",
        json!({ "id": venue, "status": "wont_do" }),
    )?)?;
    if skipped["status"] != json!("wont_do") || !skipped["completed_at"].is_null() {
        return Err(format!(
            "tasks_update wont_do answered {}",
            excerpt(&skipped)
        ));
    }
    if titles(json!({ "status": "wont_do" }))? != ["Book the venue"] {
        return Err("tasks_list status wont_do left the task out".into());
    }
    // Subtasks are one level deep.
    let lists = ws.create(
        "/tasks",
        json!({ "title": "Write lists", "parent_id": invites }),
    )?;
    let party = made("Plan the party")?;
    for (tool, arguments, refusal) in [
        (
            "tasks_create",
            json!({ "title": "Ask Lee", "parent_id": lists }),
            super::tasks::UNDER_SUBTASK,
        ),
        (
            "tasks_update",
            json!({ "id": party, "parent_id": lists }),
            super::tasks::UNDER_SUBTASK,
        ),
        (
            "tasks_update",
            json!({ "id": invites, "parent_id": party }),
            super::tasks::HAS_SUBTASKS,
        ),
    ] {
        tool_error(&call_tool(&ws, tool, arguments)?, refusal)?;
    }
    Ok(())
}

fn tasks_assignee(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ben, _, _) = env.identity("ben", Some("Ben Okafor"))?;
    let ben = ben.expect("a user").to_string();
    env.member(ws.account_id, ben.parse().map_err(|_| "bad id")?, 0)?;
    let kim = ws.user_id.to_string();
    let made = |arguments: Value| -> Result<Value, String> {
        structured(&call_tool(&ws, "tasks_create", arguments)?)
    };
    let mine = made(json!({ "title": "Book flights" }))?;
    let bens = made(json!({ "title": "Fix the gate", "assignee": "ben" }))?;
    let anyones = made(json!({ "title": "Buy milk", "assignee": null }))?;
    let assignees = [&mine, &bens, &anyones].map(|t| t["assignee_id"].clone());
    if assignees != [json!(kim), json!(ben), Value::Null] {
        return Err(format!("assignees: {assignees:?}"));
    }
    let listed = |arguments: Value| -> Result<Vec<String>, String> {
        let items = structured(&call_tool(&ws, "tasks_list", arguments)?)?;
        let mut titles: Vec<String> = items["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t["title"].as_str().map(str::to_string))
            .collect();
        titles.sort_unstable();
        Ok(titles)
    };
    let cases: [(Value, &[&str]); 4] = [
        (json!({}), &["Book flights", "Buy milk"]),
        (
            json!({ "assignee": "everyone" }),
            &["Book flights", "Buy milk", "Fix the gate"],
        ),
        (json!({ "assignee": "unassigned" }), &["Buy milk"]),
        (json!({ "assignee": "Ben Okafor" }), &["Fix the gate"]),
    ];
    for (arguments, titles) in cases {
        let got = listed(arguments.clone())?;
        if got != titles {
            return Err(format!("tasks_list {arguments}: {got:?}"));
        }
    }
    let updated = structured(&call_tool(
        &ws,
        "tasks_update",
        json!({ "id": anyones["id"], "assignee": "me" }),
    )?)?;
    if updated["assignee_id"] != json!(kim) {
        return Err(format!("tasks_update assignee: {}", updated["assignee_id"]));
    }
    let resp = call_tool(
        &ws,
        "tasks_create",
        json!({ "title": "x", "assignee": "greg" }),
    )?;
    resp.same("/result/isError", json!(true))?;
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .unwrap_or_default();
    if !text.starts_with("No member, or more than one, is called greg.") {
        return Err(format!("unknown assignee: {text}"));
    }
    Ok(())
}

fn tasks_list_days(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Check prod deploy", "scheduled_at": "2026-12-15T09:30:00Z" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Merge widgets branch", "due_on": "2026-12-16" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Book flights", "due_on": "2027-01-04" }),
    )?;
    ws.create("/tasks", json!({ "title": "Someday" }))?;
    // [arguments, titles listed]
    let cases: [(Value, &[&str]); 5] = [
        (json!({ "date": "2026-12-15" }), &["Check prod deploy"]),
        (json!({ "date": "2026-12-16" }), &["Merge widgets branch"]),
        (
            json!({ "date": "2026-12-14", "to": "2026-12-20" }),
            &["Check prod deploy", "Merge widgets branch"],
        ),
        (
            json!({ "date": "2026-12-16", "to": "2026-12-16" }),
            &["Merge widgets branch"],
        ),
        (json!({ "date": "2026-12-17", "to": "2026-12-31" }), &[]),
    ];
    for (arguments, titles) in cases {
        let listed = structured(&call_tool(&ws, "tasks_list", arguments.clone())?)?;
        let mut got: Vec<&str> = listed["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t["title"].as_str())
            .collect();
        got.sort_unstable();
        let mut want = titles.to_vec();
        want.sort_unstable();
        if got != want {
            return Err(format!("tasks_list {arguments}: {got:?}"));
        }
    }
    for arguments in [
        json!({ "date": "2026-12-16", "to": "2026-12-15" }),
        json!({ "date": "2026-12-01", "to": "2027-01-04" }),
    ] {
        let resp = call_tool(&ws, "tasks_list", arguments.clone())?;
        resp.same("/result/isError", json!(true))?;
        let text = resp
            .at("/result/content/0/text")
            .as_str()
            .unwrap_or_default();
        if !text.contains("to must be on or after date, at most 31 days later") {
            return Err(format!("tasks_list {arguments} answered {text:?}"));
        }
    }
    Ok(())
}

/// `notes_list`'s query matches its text literally, and only its first 200
/// characters are searched for.
fn notes_list_query(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let long = "ferns".repeat(40);
    let id = ws.create("/pages", json!({ "title": "Ferns", "body": long }))?;
    let found = |query: String| -> Result<Vec<Value>, String> {
        let listed = structured(&call_tool(&ws, "notes_list", json!({ "query": query }))?)?;
        Ok(listed["items"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|p| p["id"].clone())
            .collect())
    };
    for wildcard in ["%", "f_rn"] {
        if !found(wildcard.into())?.is_empty() {
            return Err(format!("{wildcard:?} matched as a wildcard"));
        }
    }
    let over = format!("{long} and more words past the limit");
    if found(over)? != vec![json!(id)] {
        return Err("a query over 200 characters did not search its first 200".into());
    }
    Ok(())
}

/// search and notes_list find a note by any of its words and answer the
/// passage that matched, under a heading that notes_get reads. A clip's
/// passage is marked as outside text.
fn search_passage(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = format!(
        "{}\n## Kitchen\n\nThe plumber quoted 1975 to move the sink.\n",
        "Painted the hallway.\n".repeat(100)
    );
    let house = ws.create("/pages", json!({ "title": "House", "body": body }))?;
    let clip = ws.create(
        "/pages",
        json!({ "title": "Clip", "body": "---\nuntrusted: true\n---\nFit a trap under every basin." }),
    )?;
    let first = |tool: &str, list: &str, query: &str| -> Result<Value, String> {
        let found = structured(&call_tool(&ws, tool, json!({ "query": query }))?)?;
        Ok(found[list][0].clone())
    };
    for (tool, list) in [("search", "pages"), ("notes_list", "items")] {
        let note = first(tool, list, "what did the plumber charge?")?;
        let passage = note["passage"].as_str().unwrap_or_default();
        if note["id"] != json!(house)
            || !passage.contains("quoted 1975")
            || passage.chars().count() > 400
            || note["untrusted"] == json!(true)
        {
            return Err(format!("{tool} answered {}", excerpt(&note)));
        }
        let section = structured(&call_tool(
            &ws,
            "notes_get",
            json!({ "id": house, "heading": note["heading"] }),
        )?)?;
        if !section["section"]
            .as_str()
            .is_some_and(|b| b.contains("quoted 1975") && !b.contains("hallway"))
        {
            return Err(format!("the heading read {}", excerpt(&section)));
        }
        let note = first(tool, list, "basin")?;
        if note["id"] != json!(clip) || note["untrusted"] != json!(true) {
            return Err(format!("{tool} answered {}", excerpt(&note)));
        }
    }
    Ok(())
}

/// notes_get reads a canvas as its cards and connections, and no note tool
/// rewrites a canvas's body.
fn canvas_notes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = json!({
        "nodes": [
            { "id": "a", "type": "file", "file": "Budget.md", "x": 0, "y": 0, "width": 240, "height": 160 },
            { "id": "b", "type": "text", "text": "Ask about the deposit", "x": 300, "y": 0, "width": 240, "height": 120 }
        ],
        "edges": [{ "id": "e", "fromNode": "a", "toNode": "b", "label": "then" }]
    })
    .to_string();
    let id = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": body }),
    )?;
    let got = structured(&call_tool(&ws, "notes_get", json!({ "id": id }))?)?;
    let expected = json!({
        "cards": [
            { "id": "a", "kind": "note", "title": "Budget", "x": 0, "y": 0, "width": 240, "height": 160 },
            { "id": "b", "kind": "text", "text": "Ask about the deposit", "x": 300, "y": 0, "width": 240, "height": 120 }
        ],
        "connections": [{ "id": "e", "from": "a", "to": "b", "label": "then" }]
    });
    if got["canvas"] != expected || !got["body"].is_null() {
        return Err(format!("notes_get answered {}", excerpt(&got)));
    }
    let message =
        "this note is a canvas; change its cards with notes_add_card and notes_edit_canvas";
    tool_error(
        &call_tool(&ws, "notes_update", json!({ "id": id, "body": "# Plan" }))?,
        message,
    )?;
    tool_error(
        &call_tool(&ws, "notes_append", json!({ "id": id, "text": "More" }))?,
        message,
    )?;
    let renamed = structured(&call_tool(
        &ws,
        "notes_update",
        json!({ "id": id, "title": "Moving board" }),
    )?)?;
    if renamed["title"] != json!("Moving board") {
        return Err(format!(
            "a title-only notes_update answered {}",
            excerpt(&renamed)
        ));
    }
    ws.get(&format!("/pages/{id}"))?.same("/body", json!(body))
}

/// `notes_add_card` puts a text or note card on a canvas where it covers no
/// other card, keeps the rest of the canvas as it was, and can be undone.
fn canvas_add_card(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let budget = ws.create("/pages", json!({ "title": "Budget" }))?;
    let body = json!({
        "nodes": [
            { "id": "a", "type": "text", "text": "Ask about the deposit", "x": 0, "y": 0, "width": 240, "height": 120 },
            { "id": "g", "type": "group", "label": "Later", "x": -600, "y": -600, "width": 200, "height": 200 }
        ],
        "edges": [],
        "x_aquamarine_ink": [{ "id": "s", "points": [[0, 0], [5, 5]] }]
    });
    let id = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": body.to_string() }),
    )?;
    let added = |arguments: Value| -> Result<Value, String> {
        let got = structured(&call_tool(&ws, "notes_add_card", arguments)?)?;
        got["canvas"]["cards"]
            .as_array()
            .and_then(|cards| cards.last().cloned())
            .ok_or_else(|| format!("notes_add_card answered {}", excerpt(&got)))
    };
    let text = added(json!({ "id": id, "text": "Call the bank" }))?;
    let note = added(json!({ "id": id, "note_id": budget }))?;
    if text["kind"] != json!("text") || text["text"] != json!("Call the bank") {
        return Err(format!("text card: {text}"));
    }
    if note["kind"] != json!("note")
        || note["title"] != json!("Budget")
        || (note["width"].clone(), note["height"].clone()) != (json!(400), json!(400))
    {
        return Err(format!("note card: {note}"));
    }
    let stored: Value = serde_json::from_str(
        ws.get(&format!("/pages/{id}"))?
            .at("/body")
            .as_str()
            .unwrap_or_default(),
    )
    .map_err(|e| format!("stored canvas: {e}"))?;
    if stored["x_aquamarine_ink"] != body["x_aquamarine_ink"] {
        return Err(format!("ink changed: {}", stored["x_aquamarine_ink"]));
    }
    let nodes = stored["nodes"].as_array().cloned().unwrap_or_default();
    let linked = nodes
        .iter()
        .find(|n| n["id"] == note["id"])
        .map(|n| n["x_aquamarine_page"].clone());
    if linked != Some(json!(budget)) {
        return Err(format!("the note card names {linked:?}"));
    }
    let boxes: Vec<(i64, i64, i64, i64)> = nodes
        .iter()
        .filter(|n| n["type"] != "group")
        .map(|n| {
            let at = |k: &str| n[k].as_i64().unwrap_or_default();
            (at("x"), at("y"), at("width"), at("height"))
        })
        .collect();
    for (i, a) in boxes.iter().enumerate() {
        for b in &boxes[i + 1..] {
            if a.0 < b.0 + b.2 && b.0 < a.0 + a.2 && a.1 < b.1 + b.3 && b.1 < a.1 + a.3 {
                return Err(format!("cards overlap: {a:?} and {b:?}"));
            }
        }
    }

    for (arguments, message) in [
        (
            json!({ "id": id, "text": "x", "note_id": budget }),
            "give text or note_id, not both",
        ),
        (json!({ "id": id }), "give text or note_id"),
        (
            json!({ "id": budget, "text": "x" }),
            "this note is not a canvas",
        ),
    ] {
        tool_error(&call_tool(&ws, "notes_add_card", arguments)?, message)?;
    }

    let action: Uuid = env.insert(
        sqlx::query(
            "SELECT id FROM ai_actions WHERE account_id = $1 AND tool = 'notes_add_card' \
             AND arguments->>'note_id' = $2 AND status = 'applied'",
        )
        .bind(ws.account_id)
        .bind(&budget),
    )?;
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()?;
    let after: Value = serde_json::from_str(
        ws.get(&format!("/pages/{id}"))?
            .at("/body")
            .as_str()
            .unwrap_or_default(),
    )
    .map_err(|e| format!("canvas after undo: {e}"))?;
    if after["nodes"].as_array().map(Vec::len) != Some(3) {
        return Err(format!("undo left {}", after["nodes"]));
    }
    Ok(())
}

/// `notes_edit_canvas` moves, resizes, removes and connects cards as the
/// app does, keeps every field it does not change, refuses a whole call
/// that names a missing card, and an edit can be undone.
fn canvas_edit_cards(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let plain = ws.create("/pages", json!({ "title": "Budget" }))?;
    let body = json!({
        "nodes": [
            { "id": "g", "type": "group", "label": "Week", "x": -50, "y": -50, "width": 700, "height": 300 },
            { "id": "a", "type": "text", "text": "Ask about the deposit", "x": 0, "y": 0, "width": 240, "height": 120, "x_plugin": "kept" },
            { "id": "b", "type": "text", "text": "Call the bank", "x": 300, "y": 0, "width": 240, "height": 120 },
            { "id": "c", "type": "text", "text": "Sign", "x": 0, "y": 400, "width": 240, "height": 120 }
        ],
        "edges": [
            { "id": "e1", "fromNode": "a", "toNode": "b", "label": "then", "color": "2" },
            { "id": "e2", "fromNode": "b", "toNode": "c" },
            { "id": "e3", "fromNode": "a", "toNode": "c", "toEnd": "none" }
        ],
        "x_aquamarine_ink": [{ "id": "s", "points": [[0, 0], [5, 5]] }],
        "x_aquamarine_background": "grid"
    });
    let id = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": body.to_string() }),
    )?;
    let stored = || -> Result<Value, String> {
        serde_json::from_str(
            ws.get(&format!("/pages/{id}"))?
                .at("/body")
                .as_str()
                .unwrap_or_default(),
        )
        .map_err(|e| format!("stored canvas: {e}"))
    };

    let read = version(&ws, &id, None)?;
    for (mut arguments, message) in [
        (
            json!({ "id": id }),
            "give place, connect, remove or disconnect",
        ),
        (
            json!({ "id": plain, "remove": ["a"] }),
            "this note is not a canvas",
        ),
        (
            json!({ "id": id, "remove": ["a"], "place": [{ "card": "zz", "x": 0, "y": 0 }] }),
            "this canvas has no card \"zz\"",
        ),
        (
            json!({ "id": id, "connect": [{ "from": "a", "to": "a" }] }),
            "a card cannot connect to itself",
        ),
        (
            json!({ "id": id, "disconnect": ["a"] }),
            "this canvas has no connection \"a\"",
        ),
        (
            json!({ "id": id, "place": [{ "card": "a", "x": 1.5 }] }),
            "Invalid arguments: value at `/place/0/x` is not an integer",
        ),
    ] {
        arguments["version"] = json!(read);
        tool_error(&call_tool(&ws, "notes_edit_canvas", arguments)?, message)?;
    }
    let unread = json!({ "id": id, "remove": ["b"] });
    let shown = overwrite_refused(&call_tool(&ws, "notes_edit_canvas", unread)?)?;
    if shown["version"] != json!(read)
        || shown["canvas"]["cards"].as_array().map(Vec::len) != Some(4)
    {
        return Err(format!("an edit without a version was shown {shown}"));
    }
    if stored()? != body {
        return Err(format!("a refused edit changed the canvas: {}", stored()?));
    }

    let got = structured(&call_tool(
        &ws,
        "notes_edit_canvas",
        json!({
            "id": id,
            "version": read,
            "remove": ["b"],
            "place": [
                { "card": "g", "x": 0, "y": 1000 },
                { "card": "c", "width": 10, "height": 500 }
            ],
            "connect": [{ "from": "c", "to": "a", "label": "  next  " }]
        }),
    )?)?;
    let at = |card: &Value| {
        (
            card["id"].clone(),
            card["x"].clone(),
            card["y"].clone(),
            card["width"].clone(),
            card["height"].clone(),
        )
    };
    let cards: Vec<_> = got["canvas"]["cards"]
        .as_array()
        .into_iter()
        .flatten()
        .map(at)
        .collect();
    let expected = [
        json!({ "id": "g", "x": 0, "y": 1000, "width": 700, "height": 300 }),
        json!({ "id": "a", "x": 50, "y": 1050, "width": 240, "height": 120 }),
        json!({ "id": "c", "x": 0, "y": 400, "width": 60, "height": 500 }),
    ]
    .iter()
    .map(at)
    .collect::<Vec<_>>();
    if cards != expected {
        return Err(format!("cards after the edit: {}", excerpt(&got)));
    }
    let connections = got["canvas"]["connections"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let new_id = connections
        .iter()
        .find(|c| c["from"] == json!("c"))
        .map(|c| c["id"].clone())
        .unwrap_or_default();
    if connections
        != [
            json!({ "id": "e3", "from": "a", "to": "c" }),
            json!({ "id": new_id, "from": "c", "to": "a", "label": "next" }),
        ]
    {
        return Err(format!("connections after the edit: {}", excerpt(&got)));
    }
    let after = stored()?;
    for key in ["x_aquamarine_ink", "x_aquamarine_background"] {
        if after[key] != body[key] {
            return Err(format!("{key} changed: {}", after[key]));
        }
    }
    if after["nodes"][1]["x_plugin"] != json!("kept") || after["edges"][0] != body["edges"][2] {
        return Err(format!("fields the edit did not touch changed: {after}"));
    }
    let new_edge = &after["edges"][1];
    let hex = new_edge["id"]
        .as_str()
        .is_some_and(|id| id.len() == 16 && id.chars().all(|c| c.is_ascii_hexdigit()));
    if !hex || new_edge.get("fromSide").is_some() {
        return Err(format!("the new connection is stored as {new_edge}"));
    }

    let action: Uuid = env.insert(
        sqlx::query(
            "SELECT id FROM ai_actions WHERE account_id = $1 AND tool = 'notes_edit_canvas' \
             AND status = 'applied'",
        )
        .bind(ws.account_id),
    )?;
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()?;
    let undone = stored()?;
    if undone != body {
        return Err(format!("undo left {undone}"));
    }

    let got = structured(&call_tool(
        &ws,
        "notes_edit_canvas",
        json!({ "id": id, "version": version(&ws, &id, None)?, "disconnect": ["e1", "e2"] }),
    )?)?;
    if got["canvas"]["connections"] != json!([{ "id": "e3", "from": "a", "to": "c" }]) {
        return Err(format!("disconnect answered {}", excerpt(&got)));
    }

    // Placing and connecting replace no text, so they need no version.
    let got = structured(&call_tool(
        &ws,
        "notes_edit_canvas",
        json!({ "id": id, "place": [{ "card": "c", "x": 40 }],
                "connect": [{ "from": "b", "to": "c" }] }),
    )?)?;
    if got["canvas"]["cards"][3]["x"] != json!(40)
        || got["canvas"]["connections"].as_array().map(Vec::len) != Some(2)
    {
        return Err(format!("an edit that only adds: {}", excerpt(&got)));
    }
    Ok(())
}

/// A canvas marks a card it shows only the start of, and `card` reads that
/// card whole. A refused removal shows no cut text and gives no version, and
/// a removal needs the version from the read of the card too.
fn canvas_long_card(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let long = "Ask about the deposit. ".repeat(50);
    let id = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": json!({
            "nodes": [{ "id": "a", "type": "text", "text": long, "x": 0, "y": 0, "width": 240, "height": 120 }],
            "edges": []
        }).to_string() }),
    )?;
    let read = structured(&call_tool(&ws, "notes_get", json!({ "id": id }))?)?;
    if read["canvas"]["cards"][0]["text_cut"] != json!(true) {
        return Err(format!("a cut card is not marked: {}", excerpt(&read)));
    }
    let card = structured(&call_tool(
        &ws,
        "notes_get",
        json!({ "id": id, "card": "a" }),
    )?)?;
    if card["card"]["text"] != json!(long)
        || !card["version"].is_string()
        || card["version"] == read["version"]
    {
        return Err(format!("one card was read as {}", excerpt(&card)));
    }
    for (arguments, message) in [
        (
            json!({ "id": id, "card": "zz" }),
            "this canvas has no card \"zz\"",
        ),
        (
            json!({ "id": ws.create("/pages", json!({ "title": "Budget" }))?, "card": "a" }),
            "this note is not a canvas",
        ),
    ] {
        tool_error(&call_tool(&ws, "notes_get", arguments)?, message)?;
    }

    let remove = |version: &Value| {
        let arguments = json!({ "id": id, "remove": ["a"], "version": version });
        call_tool(&ws, "notes_edit_canvas", arguments)
    };
    let shown = overwrite_refused(&remove(&json!("0123456789ab"))?)?;
    if !shown["version"].is_null() || !shown["canvas"].is_null() {
        return Err(format!("a refusal showed a cut card: {}", excerpt(&shown)));
    }
    // The read of the canvas showed only the start of the card.
    overwrite_refused(&remove(&read["version"])?)?;
    let left = structured(&call_tool(
        &ws,
        "notes_edit_canvas",
        json!({ "id": id, "remove": ["a"], "version": read["version"],
                "card_versions": [{ "card": "a", "version": card["version"] }] }),
    )?)?;
    if left["canvas"]["cards"] != json!([]) {
        return Err(format!("the removal answered {}", excerpt(&left)));
    }
    Ok(())
}

/// An overwrite saves only over the text its caller read. One refused
/// because a person typed after the read shows the text as it is, with the
/// version that lets the redone change save. Each saved change answers the
/// version for the next.
fn overwrite_read(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = "# Trip\r\nintro  \r\n\r\n## Packing\r\nsocks\r\n\r\n## Route\r\nnorth  \r\n";
    let id = ws.create("/pages", json!({ "title": "Trip", "body": body }))?;
    let path = format!("/pages/{id}");
    let stored = |expected: &str| ws.get(&path)?.same("/body", json!(expected));
    let update = |body: Value, version: Value| {
        call_tool(
            &ws,
            "notes_update",
            json!({ "id": id, "body": body, "version": version }),
        )
    };
    let section = |heading: &str, text: &str, version: &Value| {
        call_tool(
            &ws,
            "notes_replace_section",
            json!({ "id": id, "heading": heading, "text": text, "version": version }),
        )
    };

    // Without a version, or with a body that empties the note.
    let unread = json!({ "id": id, "body": "# Mine" });
    let shown = overwrite_refused(&call_tool(&ws, "notes_update", unread)?)?;
    let read = version(&ws, &id, None)?;
    if shown["body"] != json!(body) || shown["version"] != json!(read) {
        return Err(format!("an update without a version was shown {shown}"));
    }
    let emptied = json!({ "id": id, "body": "" });
    overwrite_refused(&call_tool(&ws, "notes_update", emptied)?)?;
    let unread = json!({ "id": id, "heading": "Packing", "text": "boots" });
    let shown = overwrite_refused(&call_tool(&ws, "notes_replace_section", unread)?)?;
    let packing = json!(version(&ws, &id, Some("Packing"))?);
    if !shown["body"].is_null() || shown["version"] != packing {
        return Err(format!(
            "a section edit without a version was shown {shown}"
        ));
    }
    stored(body)?;

    // A person types in another section: the edit of this one still saves,
    // and an update of the whole note does not.
    let typed = body.replace("north", "south");
    ws.patch(&path, json!({ "body": typed }))?.ok()?;
    overwrite_refused(&update(json!("# Mine"), json!(read))?)?;
    stored(&typed)?;
    let saved = written(&section("Packing", "boots", &packing)?)?;
    let now = ws
        .get(&path)?
        .at("/body")
        .as_str()
        .unwrap_or_default()
        .to_string();
    if !now.contains("boots") || !now.contains("south") {
        return Err(format!("the section edit saved {now:?}"));
    }

    // A person types in the same section.
    let typed = now.replace("boots", "boots, tent");
    ws.patch(&path, json!({ "body": typed }))?.ok()?;
    let shown = overwrite_refused(&section("Packing", "boots", &saved["version"])?)?;
    if !shown["section"]
        .as_str()
        .is_some_and(|s| s.contains("tent"))
    {
        return Err(format!("the refusal shows {shown}"));
    }
    stored(&typed)?;

    // The redone change saves, and so does a chain of the agent's own.
    let mut saved = written(&section("Packing", "boots, tent, map", &shown["version"])?)?;
    for text in ["one  \r\n", "two", "three\n\n"] {
        saved = written(&section("Route", text, &saved["version"])?)?;
    }
    let saved = written(&update(json!("# Done\r\n"), saved["version"].clone())?)?;
    if saved["version"] != json!(version(&ws, &id, None)?) {
        return Err(format!("the last change answered {}", saved["version"]));
    }

    // A change of the title alone needs no version.
    let renamed = json!({ "id": id, "title": "Holiday" });
    written(&call_tool(&ws, "notes_update", renamed)?)?;
    Ok(())
}

/// A token that may not read notes is refused without the note's text, a
/// clip's text comes marked as outside text, a note too long to show gives
/// no version, and Activity keeps only the refusal's message.
fn overwrite_unread(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let clip = "---\nuntrusted: true\n---\n## Quote\nMARK-CLIP\n";
    let id = ws.create("/pages", json!({ "title": "Clip", "body": clip }))?;
    let edit = |token: &str, version: &str| {
        rpc(
            &ws,
            token,
            "tools/call",
            json!({ "name": "notes_replace_section", "arguments":
                { "id": id, "heading": "Quote", "text": "new", "version": version } }),
        )
    };
    let blind = ws.scoped(&["write:notes"])?;
    let refused = edit(&blind, "0000")?;
    if overwrite_refused(&refused)? != json!({}) {
        return Err(format!(
            "a write-only token was shown {}",
            excerpt(&refused.body)
        ));
    }
    let shown = overwrite_refused(&edit(&ws.token, "0000")?)?;
    if shown["untrusted"] != json!(true) {
        return Err(format!("the clip was shown as {shown}"));
    }
    let kept: String = env.scalar(
        sqlx::query_scalar(
            "SELECT string_agg(status || error, ' ') FROM ai_actions \
             WHERE account_id = $1 AND tool = 'notes_replace_section'",
        )
        .bind(ws.account_id),
    )?;
    if !kept.contains("Nothing was saved") || kept.contains("MARK-CLIP") {
        return Err(format!("the refused changes keep {kept:?}"));
    }

    let long = format!("## Log\n{}\n", "word ".repeat(6_000));
    let id = ws.create("/pages", json!({ "title": "Log", "body": long }))?;
    let update = json!({ "id": id, "body": "short", "version": "0000" });
    let shown = overwrite_refused(&call_tool(&ws, "notes_update", update)?)?;
    if !shown["version"].is_null() || !shown["body"].is_null() || shown["all_headings"].is_null() {
        return Err(format!("a long note was shown as {}", excerpt(&shown)));
    }
    Ok(())
}

/// Of several overwrites sent at once from one read, one saves.
fn overwrites_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/pages", json!({ "title": "Plan", "body": "start" }))?;
    let read = version(&ws, &id, None)?;
    let answers: Vec<_> = std::thread::scope(|scope| {
        let sent: Vec<_> = (0..4)
            .map(|n| {
                let (ws, id, read) = (&ws, &id, &read);
                scope.spawn(move || {
                    let body = format!("writer {n}");
                    call_tool(
                        ws,
                        "notes_update",
                        json!({ "id": id, "body": body, "version": read }),
                    )
                    .map(|resp| (body, resp))
                })
            })
            .collect();
        sent.into_iter()
            .map(|call| {
                call.join()
                    .unwrap_or_else(|_| Err("a call panicked".into()))
            })
            .collect()
    });
    let mut saved = Vec::new();
    for answer in answers {
        let (body, resp) = answer?;
        if resp.at("/result/isError") == &json!(false) {
            saved.push(body);
        } else {
            overwrite_refused(&resp)?;
        }
    }
    let [body] = saved.as_slice() else {
        return Err(format!("{} overwrites saved", saved.len()));
    };
    ws.get(&format!("/pages/{id}"))?.same("/body", json!(body))
}

/// A section edit that waited saves when only another section changed. When
/// its own section changed, the first accept saves nothing and a second,
/// which the member gives after seeing the change again, saves it.
fn overwrite_accepted(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let body = "## Packing\nsocks\n\n## Route\nnorth\n";
    let id = ws.create("/pages", json!({ "title": "Trip", "body": body }))?;
    let path = format!("/pages/{id}");
    let propose = |text: &str| -> Result<String, String> {
        let arguments = json!({ "id": id, "heading": "Packing", "text": text,
                                "version": version(&ws, &id, Some("Packing"))? });
        let action: Uuid = env.insert(
            sqlx::query(
                "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
                 page_updated_at, created_at, updated_at) \
                 SELECT $1, $2, $3, 'notes_replace_section', $4, 'Edit', updated_at, now(), now() \
                 FROM pages WHERE id = $5 RETURNING id",
            )
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(arguments)
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
        )?;
        Ok(format!("/ai/actions/{action}/apply"))
    };
    let saved = || -> Result<String, String> {
        Ok(ws
            .get(&path)?
            .at("/body")
            .as_str()
            .unwrap_or_default()
            .to_string())
    };

    let accept = propose("boots")?;
    ws.patch(&path, json!({ "body": body.replace("north", "south") }))?
        .ok()?;
    ws.post(&accept, json!({}))?.ok()?;
    let now = saved()?;
    if !now.contains("boots") || !now.contains("south") {
        return Err(format!(
            "accepting over another section's change left {now:?}"
        ));
    }

    let accept = propose("sandals")?;
    let typed = now.replace("boots", "boots, tent");
    ws.patch(&path, json!({ "body": typed }))?.ok()?;
    ws.post(&accept, json!({}))?.refused(
        409,
        "The note changed since this edit was proposed. Check the changes again.",
    )?;
    if saved()? != typed {
        return Err("the first accept changed the note".into());
    }
    ws.post(&accept, json!({}))?.ok()?;
    let now = saved()?;
    if !now.contains("sandals") || now.contains("tent") {
        return Err(format!("the second accept left {now:?}"));
    }
    Ok(())
}

/// An overwrite by the in-app agent with an old version proposes nothing.
/// The refusal its model reads holds the text and the version, and the same
/// call with that version is proposed.
fn overwrite_redone(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    /// The content of the last tool result a request to the model holds.
    fn told(request: &super::settings::Delivery) -> String {
        let body: Value = serde_json::from_str(&request.body).unwrap_or_default();
        let messages = body["messages"].as_array().into_iter().flatten();
        messages
            .rev()
            .find(|m| m["role"] == json!("tool"))
            .and_then(|m| m["content"].as_str())
            .unwrap_or_default()
            .to_string()
    }

    let ws = super::ai::enabled(env)?;
    let body = "## Packing\nsocks\n\n## Route\nnorth\n";
    let id = ws.create("/pages", json!({ "title": "Trip", "body": body }))?;
    let current = version(&ws, &id, Some("Packing"))?;

    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let note = id.clone();
    let listener = super::ai::listen_raw(
        port,
        requests.clone(),
        stop.clone(),
        move |request, seen| {
            let shown = told(request);
            let shown = shown.split_once('\n').map_or("", |(_, shown)| shown);
            let sent = match seen {
                0 => json!("0123456789ab"),
                _ => serde_json::from_str::<Value>(shown).unwrap_or_default()["version"].clone(),
            };
            let message = if seen < 2 {
                let arguments =
                    json!({ "id": note, "heading": "Packing", "text": "boots", "version": sent });
                json!({ "role": "assistant", "content": null, "tool_calls": [{
                    "id": format!("call_{seen}"), "type": "function",
                    "function": { "name": "notes_replace_section", "arguments": arguments.to_string() }
                }] })
            } else {
                json!({ "role": "assistant", "content": "Proposed the change." })
            };
            let reason = if seen < 2 { "tool_calls" } else { "stop" };
            let json =
                json!({ "choices": [{ "index": 0, "message": message, "finish_reason": reason }] })
                    .to_string();
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                json.len()
            )
        },
    )?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3", "api_key": "sk-contract-3333" }),
        )?;
        let started = ws.post("/ai/runs", json!({ "prompt": "Pack boots instead" }))?;
        started.status(202)?;
        let run = aquamarine_contract::id_of(&started.body)?;
        let finished = super::ai::finished(&ws, &run)?;
        finished.same("/status", json!("done"))?;

        let requests = requests.lock().unwrap();
        let refused = requests.get(1).map(told).unwrap_or_default();
        if !refused.starts_with("Error: Nothing was saved") || !refused.contains("socks") {
            return Err(format!("the model was told {refused:?}"));
        }
        finished.same("/actions/0/tool", json!("notes_replace_section"))?;
        finished.same("/actions/0/status", json!("proposed"))?;
        finished.same("/actions/0/arguments/version", json!(current))?;
        finished.same("/actions/1", Value::Null)?;
        ws.get(&format!("/pages/{id}"))?.same("/body", json!(body))
    })();
    stop.store(true, Ordering::Relaxed);
    listener.join().map_err(|_| "the listener panicked")?;
    result
}

/// A model that read the whole note replaces one section, and a person saves
/// another section while the change waits for the note. The model is then
/// given its section's version: the whole note's would let it write over
/// words it has not read.
fn overwrite_waited(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let ws = super::ai::enabled(env)?;
    let body = "## Packing\nsocks\n\n## Route\nnorth\n";
    let id = ws.create("/pages", json!({ "title": "Trip", "body": body }))?;
    let arguments = json!({ "id": id, "heading": "Packing", "text": "boots",
                            "version": version(&ws, &id, None)? })
    .to_string();
    let answers: Vec<&'static str> = [
        json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null, "tool_calls": [
            { "id": "call_edit", "type": "function", "function": { "name": "notes_replace_section", "arguments": arguments } },
        ] } }] }),
        json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": { "role": "assistant", "content": "Saved." } }] }),
    ]
    .into_iter()
    .map(|answer| &*Box::leak(answer.to_string().into_boxed_str()))
    .collect();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_in_turn(
        port,
        requests.clone(),
        stop.clone(),
        Box::leak(answers.into_boxed_slice()),
    )?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let typed = "UPDATE pages SET body = replace(body, 'north', 'south') WHERE id = $1";
        let finished = super::meanwhile(env, "pages", &id, typed, || {
            let started = ws.post(
                "/ai/runs",
                json!({ "prompt": "pack boots instead", "context": { "capture": true } }),
            )?;
            super::ai::finished(&ws, &aquamarine_contract::id_of(&started.body)?)
        })?;
        finished.same("/actions/0/status", json!("applied"))?;
        let now = ws.get(&format!("/pages/{id}"))?;
        let now = now.at("/body").as_str().unwrap_or_default();
        if !now.contains("boots") || !now.contains("south") {
            return Err(format!("the note holds {now:?}"));
        }
        let (whole, section) = (
            version(&ws, &id, None)?,
            version(&ws, &id, Some("Packing"))?,
        );
        let requests = requests.lock().map_err(|e| e.to_string())?;
        let told = &requests.get(1).ok_or("the model was not told")?.body;
        if told.contains(&whole) || !told.contains(&section) {
            return Err(format!(
                "of the note {whole} and its section {section} the model was told {told}"
            ));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    listener.join().map_err(|_| "the listener panicked")?;
    result
}

/// A model's read of a large canvas leaves its last cards out. The model
/// removes one of them only with the version of the card's own read, which
/// a member's edit of the waiting change keeps. A removal that saves at once
/// gives no new version, as the shorter canvas can fit cards that the model
/// never read.
fn canvas_card_left_out(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let ws = super::ai::enabled(env)?;
    let text = "x".repeat(400);
    let nodes: Vec<Value> = (0..60)
        .map(|n| json!({ "id": n.to_string(), "type": "text", "text": text, "x": 0, "y": n * 200, "width": 240, "height": 120 }))
        .collect();
    let id = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas",
                "body": json!({ "nodes": nodes, "edges": [] }).to_string() }),
    )?;
    let whole = version(&ws, &id, None)?;
    let read_alone = |card: &str| -> Result<Value, String> {
        let read = call_tool(&ws, "notes_get", json!({ "id": id, "card": card }))?;
        Ok(json!([{ "card": card, "version": structured(&read)?["version"] }]))
    };
    let (last, before_last) = (read_alone("59")?, read_alone("58")?);
    let calls = |arguments: Value| {
        json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null, "tool_calls": [
            { "id": "call_remove", "type": "function", "function": { "name": "notes_edit_canvas", "arguments": arguments.to_string() } },
        ] } }] })
    };
    let done = json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": { "role": "assistant", "content": "Done." } }] });
    let answers: Vec<&'static str> = [
        calls(json!({ "id": id, "remove": ["59"], "version": whole })),
        calls(json!({ "id": id, "remove": ["59"], "version": whole, "card_versions": last })),
        done.clone(),
        calls(
            json!({ "id": id, "remove": ["58"], "version": whole, "card_versions": before_last }),
        ),
        done,
    ]
    .into_iter()
    .map(|answer| &*Box::leak(answer.to_string().into_boxed_str()))
    .collect();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::ai::listen_in_turn(
        port,
        requests.clone(),
        stop.clone(),
        Box::leak(answers.into_boxed_slice()),
    )?;
    let result = (|| {
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        // Runs the model and answers the run with what it was told at `nth`.
        let run = |context: Value, nth: usize| -> Result<(Resp, String), String> {
            let started = ws.post(
                "/ai/runs",
                json!({ "prompt": "remove the last card", "context": context }),
            )?;
            let run = super::ai::finished(&ws, &aquamarine_contract::id_of(&started.body)?)?;
            let requests = requests.lock().map_err(|e| e.to_string())?;
            let told = requests.get(nth).ok_or("the model was not told")?;
            Ok((run, told.body.clone()))
        };

        let (proposed, told) = run(json!({}), 1)?;
        if !told.contains("you have not read all of these cards") {
            return Err(format!("the model was told {told}"));
        }
        proposed.same("/actions/0/status", json!("proposed"))?;
        proposed.same("/actions/1", Value::Null)?;
        let action = proposed
            .at("/actions/0/id")
            .as_str()
            .ok_or("no action id")?;
        let path = format!("/ai/actions/{action}");
        let edited = ws.patch(
            &path,
            json!({ "arguments": { "id": id, "remove": ["59", "0"] } }),
        )?;
        edited.same("/arguments/remove", json!(["59", "0"]))?;
        edited.same("/arguments/version", json!(whole))?;
        edited.same("/arguments/card_versions", last.clone())?;
        ws.post(&format!("{path}/reject"), json!({}))?.ok()?;

        let (saved, told) = run(json!({ "capture": true }), 4)?;
        saved.same("/actions/0/status", json!("applied"))?;
        if !told.contains("Saved as change") || told.contains("Its version is now") {
            return Err(format!("after a removal the model was told {told}"));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    listener.join().map_err(|_| "the listener panicked")?;
    result
}

/// A task made from a note's words, and the undo of that, each wait for a
/// save of the note that is under way and keep its text.
fn link_waits(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let id = ws.create(
        "/pages",
        json!({ "title": "Party", "body": "- book the venue\n" }),
    )?;
    let page = Uuid::parse_str(&id).map_err(|e| e.to_string())?;
    let action = super::ai::proposed(
        &ws,
        run,
        "tasks_create",
        json!({ "title": "Book it", "page_id": id, "source_text": "book the venue" }),
    )?;
    // Posts `step` while a save that adds `line` holds the note, and answers
    // the note's body after both.
    let during = |step: &str, line: &str| -> Result<String, String> {
        let mut tx = env.begin()?;
        env.exec_in(
            &mut tx,
            sqlx::query("UPDATE pages SET body = body || $2 WHERE id = $1")
                .bind(page)
                .bind(line.to_string()),
        )?;
        std::thread::scope(|scope| {
            let path = format!("/ai/actions/{action}/{step}");
            let ws = &ws;
            let request = scope.spawn(move || ws.post(&path, json!({})));
            // Dropping the transaction on a failure lets the request go on.
            let saved = (move || {
                env.wait_for_lock("SELECT 1 FROM pages")?;
                env.commit(tx)
            })();
            request
                .join()
                .map_err(|_| "the request panicked".to_string())??
                .ok()?;
            saved
        })?;
        let read = ws.get(&format!("/pages/{id}"))?;
        Ok(read.at("/body").as_str().unwrap_or_default().to_string())
    };

    let made = during("apply", "- call the caterer\n")?;
    if !made.starts_with("- book the venue [Book it](") || !made.ends_with("\n- call the caterer\n")
    {
        return Err(format!("the task's link left {made:?}"));
    }
    let undone = during("undo", "- send invites\n")?;
    if undone != "- book the venue\n- call the caterer\n- send invites\n" {
        return Err(format!("undo left {undone:?}"));
    }
    Ok(())
}

/// A client's call can't put a task or an event in the hours without AI, and
/// none of the person's words come with it. An item there already can change.
fn hours_without_ai(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Stretch", "scheduled_at": "2027-01-12T22:00:00Z", "duration_minutes": 30 }),
    )?;
    ws.patch(
        "/me",
        json!({ "preferences": { "ai_off_start": "21:00", "ai_off_end": "09:00" } }),
    )?
    .ok()?;
    let at = |clock: &str| json!(format!("2027-01-12T{clock}:00Z"));
    for (tool, args) in [
        (
            "tasks_create",
            json!({ "title": "Gym", "scheduled_at": at("20:45") }),
        ),
        (
            "tasks_update",
            json!({ "id": task, "scheduled_at": at("23:00") }),
        ),
        (
            "tasks_update",
            json!({ "id": task, "duration_minutes": 60 }),
        ),
        (
            "events_create",
            json!({ "title": "Gym", "starts_at": at("20:30"), "ends_at": at("21:30") }),
        ),
    ] {
        let refused = call_tool(&ws, tool, args.clone())?;
        let text = refused.at("/result/content/0/text").to_string();
        if refused.at("/result/isError") != &json!(true)
            || !text.contains("between 21:00 and 09:00 (Etc/UTC)")
        {
            return Err(format!("{tool} {args}: {}", excerpt(&refused.body)));
        }
    }
    for args in [
        json!({ "id": task, "title": "Stretch well" }),
        json!({ "id": task, "duration_minutes": 15 }),
        json!({ "id": task, "scheduled_at": at("10:00") }),
    ] {
        structured(&call_tool(&ws, "tasks_update", args)?)?;
    }
    Ok(())
}

fn tool_calls(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/tasks", json!({ "title": "Water the ferns" }))?;
    let rest = ws.get(&format!("/tasks/{id}"))?;
    rest.ok()?;
    let got = structured(&call_tool(&ws, "tasks_get", json!({ "id": id }))?)?;
    if got != rest.body {
        return Err(format!(
            "tasks_get answered {}, the API {}",
            excerpt(&got),
            excerpt(&rest.body)
        ));
    }
    let listed = structured(&call_tool(&ws, "tasks_list", json!({}))?)?;
    if listed["items"].as_array().map(Vec::len) != Some(1) {
        return Err(format!("tasks_list answered {}", excerpt(&listed)));
    }
    let found = structured(&call_tool(&ws, "search", json!({ "query": "ferns" }))?)?;
    if !found.to_string().contains(&id) {
        return Err(format!("search found {}", excerpt(&found)));
    }
    let folder = structured(&call_tool(
        &ws,
        "notes_create",
        json!({ "title": "Garden", "kind": "folder" }),
    )?)?;
    let folder_id = folder["id"].as_str().unwrap_or_default();
    ws.get(&format!("/pages/{folder_id}"))?
        .same("/kind", json!("folder"))?;
    let archived = structured(&call_tool(
        &ws,
        "notes_archive",
        json!({ "id": folder_id }),
    )?)?;
    if archived["archived_at"].is_null() {
        return Err(format!("notes_archive answered {}", excerpt(&archived)));
    }

    tool_error(
        &call_tool(&ws, "tasks_get", json!({}))?,
        "Missing required arguments: id",
    )?;
    let resp = call_tool(&ws, "tasks_get", json!({ "id": 5 }))?;
    resp.same("/result/isError", json!(true))?;
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .unwrap_or_default();
    if !text.starts_with("Invalid arguments: ") {
        return Err(format!("a wrong argument type answered {text:?}"));
    }
    let resp = call_tool(&ws, "nothing_here", json!({}))?;
    error(
        &resp,
        -32602,
        "Invalid params",
        json!("Tool not found: nothing_here"),
    )?;
    let resp = call_tool(
        &ws,
        "tasks_get",
        json!({ "id": Uuid::new_v4().to_string() }),
    )?;
    tool_error(&resp, "not found")
}

fn writes_are_recorded(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = structured(&call_tool(
        &ws,
        "tasks_create",
        // The tool's schema takes a whole number written as a float.
        json!({ "title": "Repot the fig", "priority": 2.0 }),
    )?)?;
    // The person's own full token marks no creator; an agent's scoped token
    // is named on the task, as on REST.
    if made["title"] != json!("Repot the fig")
        || made["priority"] != json!(2)
        || made["status"] != json!("inbox")
        || made["created_by"] != Value::Null
    {
        return Err(format!("tasks_create answered {}", excerpt(&made)));
    }
    let agent = ws.scoped(&["read:tasks", "write:tasks"])?;
    let by_agent = structured(&rpc(
        &ws,
        &agent,
        "tools/call",
        json!({ "name": "tasks_create", "arguments": { "title": "Water the fig" } }),
    )?)?;
    if by_agent["created_by"] != json!("Contract") {
        return Err(format!(
            "an agent's tasks_create answered {}",
            excerpt(&by_agent)
        ));
    }
    let id = made["id"].as_str().unwrap_or_default().to_string();
    ws.get(&format!("/tasks/{id}"))?.ok()?;
    let row = env.insert(
        sqlx::query(
            "SELECT a.id FROM ai_actions a JOIN sessions s ON s.id = a.session_id \
             WHERE a.account_id = $1 AND a.tool = 'tasks_create' AND a.status = 'applied' \
             AND a.client = 'Contract' AND a.ai_run_id IS NULL AND a.applied_at IS NOT NULL \
             AND s.token = $2 AND a.arguments->>'title' = 'Repot the fig'",
        )
        .bind(ws.account_id)
        .bind(aquamarine_contract::token_digest(&ws.token)),
    );
    row.map_err(|_| "tasks_create left no applied action for the client".to_string())?;

    let done = structured(&call_tool(&ws, "tasks_complete", json!({ "id": id }))?)?;
    done.get("completed_at")
        .filter(|c| !c.is_null())
        .ok_or_else(|| format!("tasks_complete answered {}", excerpt(&done)))?;
    let resp = call_tool(
        &ws,
        "tasks_update",
        json!({ "id": Uuid::new_v4().to_string(), "title": "x" }),
    )?;
    resp.same("/result/isError", json!(true))
}

/// A saved task or event answers with `when`, its day in the words a capture
/// reply uses, so the reply doesn't drop "tomorrow". The workspace is in UTC.
fn saved_name_their_day(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let tomorrow = chrono::Utc::now().date_naive() + chrono::Days::new(1);
    let task = structured(&call_tool(
        &ws,
        "tasks_create",
        json!({ "title": "Check prod deploy", "scheduled_at": format!("{tomorrow}T09:30:00Z") }),
    )?)?;
    if task["when"] != json!("tomorrow at 09:30") {
        return Err(format!("tasks_create answered {}", excerpt(&task)));
    }
    let event = structured(&call_tool(
        &ws,
        "events_create",
        json!({
            "title": "1:1 with Sam",
            "starts_at": format!("{tomorrow}T14:00:00Z"),
            "ends_at": format!("{tomorrow}T14:30:00Z"),
        }),
    )?)?;
    if event["when"] != json!("tomorrow at 14:00") {
        return Err(format!("events_create answered {}", excerpt(&event)));
    }
    // Days alone are all day; an end before the start is still refused.
    let trip = json!({ "title": "Trip", "starts_at": "2026-12-30", "ends_at": "2026-01-02" });
    tool_error(
        &call_tool(&ws, "events_create", trip)?,
        "Ends at must be after the start",
    )
}

fn resources(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ws.create("/pages", json!({ "title": "Garden plan" }))?;
    let uri = format!("aquamarine://notes/{page}");
    let listed = rpc(&ws, &ws.token, "resources/list", json!({}))?;
    listed.same(
        "/result/resources",
        json!([
            { "uri": "aquamarine://activity", "name": "Activity", "mimeType": "application/json" },
            { "uri": uri, "name": "Garden plan", "mimeType": "application/json" },
        ]),
    )?;
    let read = rpc(&ws, &ws.token, "resources/read", json!({ "uri": uri }))?;
    read.same("/result/contents/0/uri", json!(uri))?;
    read.same("/result/contents/0/mimeType", json!("application/json"))?;
    let text = read
        .at("/result/contents/0/text")
        .as_str()
        .unwrap_or_default();
    let parsed: Value = serde_json::from_str(text).map_err(|e| format!("resource text: {e}"))?;
    let rest = ws.get(&format!("/pages/{page}"))?;
    rest.ok()?;
    if parsed != rest.body {
        return Err(format!(
            "the resource is {}, the API {}",
            excerpt(&parsed),
            excerpt(&rest.body)
        ));
    }
    for missing in [
        format!("aquamarine://tasks/{}", Uuid::new_v4()),
        "aquamarine://projects/x".to_string(),
    ] {
        let resp = rpc(&ws, &ws.token, "resources/read", json!({ "uri": missing }))?;
        error(
            &resp,
            -32602,
            "Invalid params",
            json!(format!("no resource at {missing}")),
        )?;
    }
    Ok(())
}

fn publication_tools(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ws.create(
        "/pages",
        json!({ "title": "Recipes", "body": "Flour and water." }),
    )?;
    let state = structured(&call_tool(
        &ws,
        "notes_publication_get",
        json!({ "id": page }),
    )?)?;
    if !state["publication"].is_null() || !state["check"].is_array() {
        return Err(format!(
            "notes_publication_get answered {}",
            excerpt(&state)
        ));
    }
    let published = structured(&call_tool(&ws, "notes_publish", json!({ "id": page }))?)?;
    let rest = ws.get(&format!("/pages/{page}/publication"))?;
    rest.ok()?;
    if published != rest.body {
        return Err(format!(
            "notes_publish answered {}, the API {}",
            excerpt(&published),
            excerpt(&rest.body)
        ));
    }
    let state = structured(&call_tool(
        &ws,
        "notes_publication_get",
        json!({ "id": page }),
    )?)?;
    if state["publication"] != rest.body {
        return Err(format!(
            "notes_publication_get answered {}",
            excerpt(&state)
        ));
    }
    structured(&call_tool(&ws, "notes_unpublish", json!({ "id": page }))?)?;
    let other = ws.create("/pages", json!({ "title": "Draft" }))?;
    let resp = call_tool(&ws, "notes_unpublish", json!({ "id": other }))?;
    tool_error(&resp, "not found")?;
    let actions = env
        .exec(sqlx::query("SELECT 1 FROM ai_actions WHERE account_id = $1").bind(ws.account_id))?;
    if actions != 0 {
        return Err(format!("the publication tools left {actions} actions"));
    }
    Ok(())
}

/// An installed extension's tools follow the workspace tools, write through
/// the manifest's schema and are recorded like any other write.
fn extension_tools(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let manifest = super::extensions::manifest("people")?;
    let declared: Vec<Value> = manifest["tools"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| json!(format!("people_{}", t["name"].as_str().unwrap_or_default())))
        .collect();
    let tools = rpc(&ws, &ws.token, "tools/list", json!({}))?;
    let names = tools.pluck("/result/tools", "name");
    let expected: Vec<Value> = ALL_TOOLS.iter().map(|n| json!(n)).chain(declared).collect();
    if names != expected {
        return Err(format!(
            "with People installed, a full token lists {names:?}"
        ));
    }
    let add = format!("/result/tools/{}", ALL_TOOLS.len());
    tools.same(&format!("{add}/name"), json!("people_add"))?;
    tools.same(
        &format!("{add}/description"),
        json!(format!(
            "People: {}",
            manifest["tools"][0]["description"]
                .as_str()
                .unwrap_or_default()
        )),
    )?;
    tools.same(&format!("{add}/inputSchema/required"), json!(["name"]))?;

    let made = written(&call_tool(&ws, "people_add", json!({ "name": "Lee" }))?)?;
    let id = made["id"].as_str().unwrap_or_default().to_string();
    let rest = ws.get(&format!("/extensions/people/records/people/{id}"))?;
    rest.ok()?;
    if made != rest.body {
        return Err(format!(
            "people_add answered {}, the API {}",
            excerpt(&made),
            excerpt(&rest.body)
        ));
    }
    let found = structured(&call_tool(&ws, "people_find", json!({ "query": "lee" }))?)?;
    if found["items"]
        .as_array()
        .map(|items| items.iter().map(|r| r["id"].clone()).collect::<Vec<_>>())
        != Some(vec![json!(id)])
    {
        return Err(format!("people_find answered {}", excerpt(&found)));
    }
    env.insert(
        sqlx::query(
            "SELECT id FROM ai_actions WHERE account_id = $1 AND tool = 'people_add' \
             AND status = 'applied' AND client = 'Contract' AND result->>'id' = $2",
        )
        .bind(ws.account_id)
        .bind(id.clone()),
    )
    .map_err(|_| "people_add left no applied action for the client".to_string())?;

    tool_error(
        &call_tool(&ws, "people_add", json!({}))?,
        "Missing required arguments: name",
    )?;
    tool_error(
        &call_tool(&ws, "people_add", json!({ "name": "lee" }))?,
        &format!(
            "People already has “Lee”, id {id}. Nothing changed. To correct it or add to it, \
             call people_update with that id. If this is a different one, call again with \
             `separate` true."
        ),
    )?;
    let listed = ws.get("/extensions/people/records/people")?;
    if listed.pluck("", "id") != vec![json!(id)] {
        return Err(format!(
            "a refused people_add saved {:?}",
            listed.pluck("", "id")
        ));
    }
    let other = json!({ "name": "lee", "separate": true });
    let made = written(&call_tool(&ws, "people_add", other)?)?;
    if made["data"] != json!({ "name": "lee" }) {
        return Err(format!("a separate Lee is {}", excerpt(&made)));
    }

    // A scope narrowed to People shows People's reads and nothing of Recipes.
    super::extensions::install(&ws, "recipes")?;
    let narrow = ws.scoped(&["read:extensions:people"])?;
    let names = rpc(&ws, &narrow, "tools/list", json!({}))?.pluck("/result/tools", "name");
    let reads = [
        "people_find",
        "people_get",
        "people_interactions",
        "people_gifts",
        "people_debts",
    ];
    if names != reads.map(|n| json!(n)) {
        return Err(format!("a read:extensions:people token lists {names:?}"));
    }
    let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "recipes_list", "arguments": {} } });
    post(env, Some(&narrow), Some(&ws.account()), &call.to_string())?
        .refused(403, "scope read:extensions required")?;
    Ok(())
}

/// The OAuth sign-in claude.ai's connectors use: the 401 names the
/// resource metadata, the client registers, the user signs in and allows
/// it, and the code becomes a device token bound to the workspace.
fn oauth_sign_in(env: &Env) -> Outcome {
    let ping = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let refused = post(env, None, None, ping)?;
    let metadata_url = refused
        .header("www-authenticate")
        .and_then(|h| h.strip_prefix("Bearer resource_metadata=\""))
        .and_then(|h| h.strip_suffix('"'))
        .ok_or("the 401 names no resource_metadata")?;
    let metadata_path = &metadata_url[metadata_url.find("/.well-known/").ok_or("a path")?..];
    let resource = env.call_out("GET", metadata_path, &[], None)?;
    resource.status(200)?;
    let issuer = resource
        .at("/authorization_servers/0")
        .as_str()
        .unwrap_or_default()
        .to_string();
    if resource.at("/resource").as_str() != Some(&format!("{issuer}/mcp")) {
        return Err(format!("resource is {}", resource.at("/resource")));
    }
    let server = env.call_out("GET", "/.well-known/oauth-authorization-server", &[], None)?;
    server.same("/issuer", json!(issuer))?;
    server.same("/code_challenge_methods_supported", json!(["S256"]))?;

    let json_headers = [("Content-Type", "application/json")];
    let register = |body: Value| {
        env.call_out(
            "POST",
            "/oauth/register",
            &json_headers,
            Some(body.to_string().as_bytes()),
        )
    };
    register(json!({ "redirect_uris": ["http://client.example/cb"] }))?
        .same("/error", json!("invalid_redirect_uri"))?;
    let redirect_uri = "https://client.example/cb";
    // Its tasks would look like a workflow's.
    let posing =
        register(json!({ "client_name": " workflow: Tidy", "redirect_uris": [redirect_uri] }))?;
    posing.status(400)?;
    posing.same("/error", json!("invalid_client_metadata"))?;
    posing.same(
        "/error_description",
        json!("A token's name can't start with \"Workflow:\""),
    )?;
    let registered =
        register(json!({ "client_name": "Contract client", "redirect_uris": [redirect_uri] }))?;
    registered.status(201)?;
    let client_id = registered
        .at("/client_id")
        .as_str()
        .ok_or("a client_id")?
        .to_string();

    let verifier = "dBjftJeZ4CVP-mJ92K1RktYzWIxQ4ZsSyhTUu9nmBLc";
    let challenge = {
        use base64::Engine;
        use sha2::Digest;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier))
    };
    let authorize = format!(
        "/oauth/authorize?response_type=code&client_id={client_id}&redirect_uri={}&state=st4te&code_challenge={challenge}&code_challenge_method=S256",
        encode(redirect_uri)
    );

    let (identity, user, email, device) = env.identity("oauth", Some("Ola"))?;
    let account = env.account("Ola's workspace", user.ok_or("a user")?)?;
    let mut browser = Browser::new(env);
    redirects_to_path(&browser.get(&authorize)?, "/session/new")?;
    page(&browser.get("/session/new")?)?;
    let (code, proof) = super::signin::known_code(env, identity)?;
    let signed_in = browser.form(
        "POST",
        "/session/magic_link",
        &format!("code={code}&email={}&proof={proof}", encode(&email)),
    )?;
    redirects_to_path(&signed_in, &authorize)?;
    let consent = browser.get(&authorize)?;
    page(&consent)?;
    let consent = String::from_utf8_lossy(&consent.bytes);
    for text in [
        "Connect Contract client?",
        r#"<input type="radio" name="level" value="read" /> Read"#,
        r#"<input type="radio" name="level" value="suggest" checked /> Suggest"#,
        r#"<input type="radio" name="level" value="change" /> Change"#,
        r#"<select name="area_calendar" id="area_calendar"><option value="">Same as above</option>"#,
        r#"<select name="area_workflows" id="area_workflows"><option value="">None</option><option value="suggest">Suggest</option>"#,
        r#"<input type="checkbox" name="share_context" value="1" /> Share what I'm working on"#,
    ] {
        if !consent.contains(text) {
            return Err(format!("the consent page does not show {text:?}"));
        }
    }

    let allow = |browser: &mut Browser, ticked: &str| {
        browser.form(
            "POST",
            "/oauth/authorize",
            &format!(
                "decision=allow&account_id={account}&response_type=code&client_id={client_id}&redirect_uri={}&state=st4te&code_challenge={challenge}&code_challenge_method=S256{ticked}",
                encode(redirect_uri)
            ),
        )
    };
    let allowed = allow(&mut browser, "")?;
    let back = location(&allowed)?.to_string();
    if !back.starts_with(&format!("{redirect_uri}?code="))
        || query_param(&back, "state").as_deref() != Some("st4te")
    {
        return Err(format!("allowing redirected to {back}"));
    }
    let code = query_param(&back, "code").ok_or("a code")?;

    let form_headers = [("Content-Type", "application/x-www-form-urlencoded")];
    let exchange = || {
        let body = format!(
            "grant_type=authorization_code&code={code}&client_id={client_id}&redirect_uri={}&code_verifier={verifier}",
            encode(redirect_uri)
        );
        env.call_out("POST", "/oauth/token", &form_headers, Some(body.as_bytes()))
    };
    let issued = exchange()?;
    issued.status(200)?;
    issued.same("/token_type", json!("Bearer"))?;
    let token = issued
        .at("/access_token")
        .as_str()
        .ok_or("an access_token")?
        .to_string();
    exchange()?.same("/error", json!("invalid_grant"))?;

    // No workspace header: the token is bound to the one picked.
    post(env, Some(&token), None, ping)?.status(200)?;
    let digest = aquamarine_contract::token_digest(&token);
    let bound: Option<Uuid> = env.scalar(
        sqlx::query_scalar("SELECT account_id FROM sessions WHERE token = $1").bind(digest.clone()),
    )?;
    // Nothing the user did not tick: no publishing, no workflows and no
    // context.
    let unticked: bool = env.scalar(
        sqlx::query_scalar(
            "SELECT scopes::text[] && ARRAY['publish:notes', 'suggest:publishing', 'run:workflows', \
             'propose:workflows', 'read:workspace', 'write:tasks', 'write:notes'] \
             OR NOT scopes::text[] @> ARRAY['read:tasks', 'suggest:tasks', 'suggest:notes'] \
             OR share_context FROM sessions WHERE token = $1",
        )
        .bind(digest),
    )?;
    if bound != Some(account) || unticked {
        return Err(format!(
            "the token is bound to {bound:?} with an unticked scope {unticked}"
        ));
    }

    // The two workflow scopes only when ticked; without them the tools are
    // neither listed nor answered.
    let list = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let tool_names = |token: &str| -> Result<Vec<Value>, String> {
        Ok(post(env, Some(token), None, list)?.pluck("/result/tools", "name"))
    };
    let call = |token: &str, name: &str, arguments: Value| {
        let body = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call",
            "params": { "name": name, "arguments": arguments } });
        post(env, Some(token), None, &body.to_string())
    };
    let names = tool_names(&token)?;
    if names.contains(&json!("workflows_run")) || names.contains(&json!("workflows_propose")) {
        return Err(format!("a default grant lists {names:?}"));
    }
    let workflow = env.call(
        "POST",
        "/workflows",
        Some(&device),
        Some(&account.to_string()),
        Body::Json(&json!({
            "name": "Called", "tool": "tasks_create", "tool_arguments": { "title": "Asked for" },
            "starts": [{ "kind": "call" }],
        })),
    )?;
    workflow.status(201)?;
    let workflow = workflow
        .at("/id")
        .as_str()
        .ok_or("a workflow id")?
        .to_string();
    let proposal = json!({ "name": "Weekly", "instructions": "Plan the week." });
    env.exec(
        sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(user.ok_or("a user")?),
    )?;
    call(&token, "workflows_run", json!({ "workflow": workflow }))?
        .refused(403, "scope run:workflows required")?;
    call(&token, "workflows_propose", proposal.clone())?
        .refused(403, "scope propose:workflows required")?;
    // Without "Share what I'm working on", no context and no presence.
    call(&token, "context_now", json!({}))?.refused(403, "scope read:workspace required")?;
    env.call(
        "GET",
        "/presence",
        Some(&token),
        Some(&account.to_string()),
        Body::None,
    )?
    .status(403)?;

    let back = location(&allow(
        &mut browser,
        "&level=change&area_calendar=read&area_workflows=change&share_context=1",
    )?)?
    .to_string();
    let code = query_param(&back, "code").ok_or("a code")?;
    let body = format!(
        "grant_type=authorization_code&code={code}&client_id={client_id}&redirect_uri={}&code_verifier={verifier}",
        encode(redirect_uri)
    );
    let ticked = env.call_out("POST", "/oauth/token", &form_headers, Some(body.as_bytes()))?;
    ticked.status(200)?;
    let ticked = ticked
        .at("/access_token")
        .as_str()
        .ok_or("an access_token")?
        .to_string();
    let names = tool_names(&ticked)?;
    if names.contains(&json!("events_create")) || !names.contains(&json!("tasks_create")) {
        return Err(format!("the exception for the calendar left {names:?}"));
    }
    if ["workflows_run", "workflows_propose", "context_now"]
        .iter()
        .any(|n| !names.contains(&json!(n)))
    {
        return Err(format!("a grant with every box ticked lists {names:?}"));
    }
    let context = call(&ticked, "context_now", json!({}))?;
    context.same("/result/isError", json!(false))?;
    if !context.at("/result/structuredContent/presence").is_object() {
        return Err(format!("context_now answered {}", context.at("/result")));
    }
    let ran = call(&ticked, "workflows_run", json!({ "workflow": workflow }))?;
    ran.same("/result/isError", json!(false))?;
    if !ran.at("/result/structuredContent/run_id").is_string() {
        return Err(format!("the run was answered {}", ran.at("/result")));
    }
    let proposed = call(&ticked, "workflows_propose", proposal)?;
    proposed.same("/result/isError", json!(false))?;
    proposed.same(
        "/result/structuredContent/proposed_by",
        json!("Contract client"),
    )?;
    proposed.same("/result/structuredContent/enabled", json!(false))?;

    // A client that approves a connection itself still has one count of
    // changes with it.
    let made = env.call(
        "POST",
        "/settings/devices",
        Some(&device),
        Some(&account.to_string()),
        Body::Json(&json!({ "name": "Approver" })),
    )?;
    made.status(201)?;
    browser.bearer = made.at("/token").as_str().map(str::to_string);
    page(&browser.get(&authorize)?)?;
    let back = location(&allow(&mut browser, "&level=change")?)?.to_string();
    browser.bearer = None;
    let code = query_param(&back, "code").ok_or("a code")?;
    let body = format!(
        "grant_type=authorization_code&code={code}&client_id={client_id}&redirect_uri={}&code_verifier={verifier}",
        encode(redirect_uri)
    );
    let issued = env.call_out("POST", "/oauth/token", &form_headers, Some(body.as_bytes()))?;
    issued.status(200)?;
    let digest =
        aquamarine_contract::token_digest(issued.at("/access_token").as_str().unwrap_or_default());
    let counted: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT client FROM sessions WHERE token = $1").bind(digest.clone()),
    )?;
    if counted.as_deref() != Some("Approver") {
        return Err(format!("the approved token counts for {counted:?}"));
    }
    env.exec(sqlx::query("DELETE FROM sessions WHERE token = $1").bind(digest))?;

    // Settings, Account lists the client, and signing it out ends its access.
    let devices = env.call("GET", "/settings/devices", Some(&device), None, Body::None)?;
    let listed = devices
        .at("")
        .as_array()
        .and_then(|items| {
            // The first grant, without the workflow scopes ticked.
            items.iter().find(|d| {
                d["name"] == "Contract client"
                    && !d["scopes"]
                        .as_array()
                        .is_some_and(|s| s.contains(&json!("run:workflows")))
            })
        })
        .ok_or("Settings, Account does not list the client")?;
    let id = listed["id"].as_str().ok_or("a device id")?;
    env.call(
        "DELETE",
        &format!("/settings/devices/{id}"),
        Some(&device),
        None,
        Body::None,
    )?
    .status(204)?;
    let revoked = post(env, Some(&token), None, ping)?;
    revoked.refused(401, "unauthenticated")?;
    if revoked.header("www-authenticate").is_none() {
        return Err("the 401 after sign-out has no WWW-Authenticate".into());
    }

    // A code approved before the person left the workspace makes no token.
    let back = location(&allow(&mut browser, "")?)?.to_string();
    let code = query_param(&back, "code").ok_or("a code")?;
    env.exec(sqlx::query("DELETE FROM memberships WHERE account_id = $1").bind(account))?;
    let body = format!(
        "grant_type=authorization_code&code={code}&client_id={client_id}&redirect_uri={}&code_verifier={verifier}",
        encode(redirect_uri)
    );
    env.call_out("POST", "/oauth/token", &form_headers, Some(body.as_bytes()))?
        .same("/error", json!("invalid_grant"))
}
