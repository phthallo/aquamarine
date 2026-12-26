//! An outside agent's level in each area: Suggest keeps a write as a change
//! that waits for the member, on every way in, and only the signed-in app
//! changes a level.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, excerpt};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("agent-access/a-suggestion-waits", waits),
    case("agent-access/a-suggestion-is-checked-first", checked_first),
    case("agent-access/accept-dismiss-and-undo", decided),
    case(
        "agent-access/accept-checks-the-record-again",
        checked_on_accept,
    ),
    case("agent-access/rest-writes-are-refused", rest_refused),
    case(
        "agent-access/publishing-and-extension-records-wait",
        publishing_and_records,
    ),
    case("agent-access/encrypted-data-is-refused", encrypted),
    case("agent-access/only-the-member-decides", only_the_member),
    case("agent-access/levels-change-in-the-app-only", levels),
    case("agent-access/tokens-made-before-keep-theirs", made_before),
    case("agent-access/unused-agents-are-signed-out", unused),
];

const SUGGESTS: &[&str] = &[
    "read:notes",
    "suggest:notes",
    "read:tasks",
    "suggest:tasks",
    "read:calendar",
    "suggest:calendar",
    "read:extensions",
    "suggest:extensions",
    "suggest:publishing",
];

fn call(ws: &Workspace, token: &str, name: &str, arguments: Value) -> Result<Resp, String> {
    let sent = json!({ "name": name, "arguments": arguments });
    super::mcp::rpc(ws, token, "tools/call", sent)
}

/// The id of the change that `name` left waiting. Its answer must not read
/// as done.
fn suggest(ws: &Workspace, token: &str, name: &str, args: Value) -> Result<String, String> {
    let answer = call(ws, token, name, args)?;
    let got = answer.at("/result/structuredContent");
    let says = got["message"].as_str().unwrap_or_default();
    if answer.at("/result/isError") != &json!(false)
        || got["status"] != json!("waiting")
        || got["applied"] != json!(false)
        || !says.starts_with("Nothing has changed yet.")
        || !got["receipt_id"].is_null()
    {
        return Err(format!("{name} answered {}", excerpt(answer.at("/result"))));
    }
    got["suggestion_id"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| "no suggestion_id".into())
}

fn refusal(resp: &Resp, part: &str) -> Outcome {
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .unwrap_or_default();
    if resp.at("/result/isError") == &json!(true) && text.contains(part) {
        return Ok(());
    }
    Err(format!("expected {part:?}, got {}", excerpt(&resp.body)))
}

fn waiting(ws: &Workspace) -> Result<Vec<Value>, String> {
    let listed = ws.get("/ai/actions?status=proposed")?;
    listed.status(200)?;
    Ok(listed.body.as_array().cloned().unwrap_or_default())
}

fn stored(ws: &Workspace) -> Result<i64, String> {
    ws.env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM ai_actions WHERE account_id = $1")
            .bind(ws.account_id),
    )
}

fn waits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let id = suggest(
        &ws,
        &agent,
        "tasks_create",
        json!({ "title": "Water <b>plants</b>" }),
    )?;
    if !ws.get("/tasks")?.pluck("", "id").is_empty() {
        return Err("the task was made before it was accepted".into());
    }
    let listed = waiting(&ws)?;
    if listed.len() != 1
        || listed[0]["id"] != json!(id)
        || listed[0]["client"] != json!("Contract")
        || listed[0]["arguments"]["title"] != json!("Water <b>plants</b>")
    {
        return Err(format!("waiting: {}", excerpt(&json!(listed))));
    }
    let needs = ws.get("/needs")?;
    needs.same("/count", json!(1))?;
    needs.same("/items/0/kind", json!("changes"))?;
    needs.same("/items/0/id", json!(id))?;
    needs.same("/items/0/actions/0/id", json!(id))?;
    // What clients changed lists it only once it is applied.
    ws.get("/ai/actions")?.same("", json!([]))?;
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    ws.get("/ai/actions")?.same("/0/id", json!(id))?;
    ws.get("/needs")?.same("/count", json!(0))
}

/// What the write would refuse is refused at once, and nothing waits.
fn checked_first(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let note = ws.create("/pages", json!({ "title": "Plan", "body": "One." }))?;
    for (name, args, part) in [
        (
            "tasks_update",
            json!({ "id": Uuid::new_v4(), "title": "x" }),
            "not found",
        ),
        ("tasks_create", json!({ "title": " " }), "Title"),
        (
            "notes_update",
            json!({ "id": note, "body": "Two." }),
            "version",
        ),
    ] {
        refusal(&call(&ws, &agent, name, args)?, part)?;
    }
    match stored(&ws)? {
        0 => Ok(()),
        n => Err(format!("{n} refused changes were kept")),
    }
}

fn decided(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let task = ws.create("/tasks", json!({ "title": "Call Ana" }))?;
    let decide = |id: &str, step: &str| ws.post(&format!("/ai/actions/{id}/{step}"), json!({}));
    let title =
        || -> Result<Value, String> { Ok(ws.get(&format!("/tasks/{task}"))?.at("/title").clone()) };
    let rename = json!({ "id": task, "title": "Call Ben" });

    let id = suggest(&ws, &agent, "tasks_update", rename.clone())?;
    decide(&id, "reject")?.same("/status", json!("rejected"))?;
    decide(&id, "apply")?.status(409)?;
    if title()? != json!("Call Ana") {
        return Err("a dismissed change was applied".into());
    }

    let id = suggest(&ws, &agent, "tasks_update", rename)?;
    // The agent runs without the app's AI, so a member without it decides too.
    env.exec(sqlx::query("UPDATE users SET ai_enabled = false WHERE id = $1").bind(ws.user_id))?;
    decide(&id, "apply")?.same("/status", json!("applied"))?;
    if title()? != json!("Call Ben") {
        return Err("the accepted change is not there".into());
    }
    let undoable = ws.get("/ai/actions?status=undoable")?.pluck("", "id");
    if undoable != [json!(id)] {
        return Err(format!("undoable: {undoable:?}"));
    }
    let origin: (Option<String>, Option<String>) = env
        .scalar::<Value>(
            sqlx::query_scalar(
                "SELECT jsonb_build_object('o', origin, 'c', client) FROM changes \
                 WHERE account_id = $1 AND record_id = $2 ORDER BY id DESC LIMIT 1",
            )
            .bind(ws.account_id)
            .bind(Uuid::parse_str(&task).map_err(|e| e.to_string())?),
        )
        .map(|v| {
            let text = |k: &str| v[k].as_str().map(str::to_string);
            (text("o"), text("c"))
        })?;
    if origin != (Some("mcp".into()), Some("Contract".into())) {
        return Err(format!("the change is marked {origin:?}"));
    }
    decide(&id, "undo")?.same("/status", json!("undone"))?;
    if title()? != json!("Call Ana") {
        return Err("undo left the change".into());
    }
    Ok(())
}

fn checked_on_accept(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let accept = |id: &str| ws.post(&format!("/ai/actions/{id}/apply"), json!({}));
    let task = ws.create("/tasks", json!({ "title": "Call Ana" }))?;
    let path = format!("/tasks/{task}");
    let id = suggest(
        &ws,
        &agent,
        "tasks_update",
        json!({ "id": task, "title": "Call Ben" }),
    )?;
    ws.patch(&path, json!({ "title": "Call Cy" }))?.ok()?;
    let refused = accept(&id)?;
    refused.refused(
        409,
        "This record changed since the change was suggested. Check the change again.",
    )?;
    refused.same("/action/status", json!("proposed"))?;
    ws.get(&path)?.same("/title", json!("Call Cy"))?;
    // Checked again, so accepting it now is meant.
    accept(&id)?.same("/status", json!("applied"))?;
    ws.get(&path)?.same("/title", json!("Call Ben"))?;

    // Accepting one of an agent's changes to a record leaves its others good.
    let first = suggest(
        &ws,
        &agent,
        "tasks_update",
        json!({ "id": task, "due_on": "2026-12-30" }),
    )?;
    let second = suggest(
        &ws,
        &agent,
        "tasks_update",
        json!({ "id": task, "priority": 1 }),
    )?;
    accept(&first)?.same("/status", json!("applied"))?;
    accept(&second)?.same("/status", json!("applied"))?;

    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": "2026-12-28T14:00:00Z", "ends_at": "2026-12-28T15:00:00Z" }),
    )?;
    let id = suggest(&ws, &agent, "events_delete", json!({ "id": event }))?;
    ws.patch(
        &format!("/calendar_events/{event}"),
        json!({ "title": "Dentist, moved" }),
    )?
    .ok()?;
    accept(&id)?.status(409)?;
    ws.get(&format!("/calendar_events/{event}"))?.status(200)
}

const SUGGEST_ONLY: &str = "Nothing was changed. This token can only suggest changes here, and this request can't wait as a suggestion. Suggest it with an MCP tool.";

fn rest_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let agent = ws.scoped(SUGGESTS)?;
    let account = ws.account();
    let task = ws.create("/tasks", json!({ "title": "Call Ana" }))?;
    let note = ws.create("/pages", json!({ "title": "Plan", "body": "One." }))?;
    for (method, path, body) in [
        ("POST", "/tasks".to_string(), json!({ "title": "New" })),
        (
            "PATCH",
            format!("/tasks/{task}"),
            json!({ "title": "Changed" }),
        ),
        ("DELETE", format!("/tasks/{task}"), json!({})),
        ("POST", "/pages".into(), json!({ "title": "New" })),
        ("PUT", format!("/pages/{note}/publication"), json!({})),
        (
            "POST",
            "/extensions/people/records/people".into(),
            json!({ "data": { "name": "Lee" } }),
        ),
    ] {
        let resp = env.call(
            method,
            &path,
            Some(&agent),
            Some(&account),
            Body::Json(&body),
        )?;
        resp.refused(403, SUGGEST_ONLY)
            .map_err(|e| format!("{method} {path}: {e}"))?;
        resp.same("/code", json!("suggest_only"))?;
    }
    env.call(
        "GET",
        &format!("/tasks/{task}"),
        Some(&agent),
        Some(&account),
        Body::None,
    )?
    .same("/title", json!("Call Ana"))?;
    let records = ws.get("/extensions/people/records/people")?;
    let publication = ws.get(&format!("/pages/{note}/publication"))?;
    if !records.pluck("", "id").is_empty()
        || publication.status == 200 && publication.body.is_object()
    {
        return Err("a refused write was saved".into());
    }
    if stored(&ws)? != 0 {
        return Err("a refused write left a change".into());
    }
    Ok(())
}

fn publishing_and_records(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let agent = ws.scoped(SUGGESTS)?;
    let note = ws.create("/pages", json!({ "title": "Recipes", "body": "Flour." }))?;
    let published = || -> Result<bool, String> {
        let state = call(
            &ws,
            &ws.token,
            "notes_publication_get",
            json!({ "id": note }),
        )?;
        Ok(!state.at("/result/structuredContent/publication").is_null())
    };
    refusal(
        &call(
            &ws,
            &agent,
            "notes_publish",
            json!({ "id": note, "password": "a long password" }),
        )?,
        "password",
    )?;
    let id = suggest(&ws, &agent, "notes_publish", json!({ "id": note }))?;
    if published()? {
        return Err("the note was published before the member accepted".into());
    }
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    if !published()? {
        return Err("accepting did not publish the note".into());
    }

    let records = || ws.get("/extensions/people/records/people");
    let id = suggest(&ws, &agent, "people_add", json!({ "name": "Lee" }))?;
    records()?.same("", json!([]))?;
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    records()?.same("/0/data/name", json!("Lee"))?;

    // One extension's records on Suggest say nothing of another's.
    let narrow = ws.scoped(&["read:extensions:people", "suggest:extensions:people"])?;
    suggest(&ws, &narrow, "people_add", json!({ "name": "Mo" }))?;
    // Workflows wait in their own form, and starting one is not suggested.
    let proposes = ws.scoped(&["read:tasks", "propose:workflows"])?;
    super::mcp::denied(
        &ws,
        &proposes,
        "workflows_run",
        "scope run:workflows required",
    )
}

/// A waiting change would hold readable text on the server, so a suggestion
/// for encrypted data is refused, and nothing of it is kept.
fn encrypted(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    super::keys::install(
        env,
        ws.account_id,
        json!({ "pages": 1, "calendar_events": 1 }),
    )?;
    for (name, args) in [
        (
            "notes_create",
            json!({ "title": "Secret", "body": "Secret" }),
        ),
        (
            "events_create",
            json!({ "title": "Secret", "starts_at": "2026-12-28T14:00:00Z", "ends_at": "2026-12-28T15:00:00Z" }),
        ),
        ("notes_publish", json!({ "id": Uuid::new_v4() })),
    ] {
        refusal(&call(&ws, &agent, name, args)?, "end-to-end encrypted")
            .map_err(|e| format!("{name}: {e}"))?;
    }
    if stored(&ws)? != 0 {
        return Err("a refused suggestion was stored".into());
    }
    suggest(&ws, &agent, "tasks_create", json!({ "title": "Plain" })).map(|_| ())
}

fn only_the_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let id = suggest(&ws, &agent, "tasks_create", json!({ "title": "Mine" }))?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    env.member(ws.account_id, ana.ok_or("a user")?, 0)?;
    let other = env.workspace()?;
    // Kim's own second workspace.
    let second = env.account("Second", ws.user_id)?.to_string();
    let first = ws.account();
    env.exec(
        sqlx::query("UPDATE users SET ai_enabled = true WHERE id = ANY($1)").bind(vec![
            ws.user_id,
            other.user_id,
            ana.ok_or("a user")?,
        ]),
    )?;
    for (token, account) in [
        (&ana_token, &first),
        (&other.token, &other.account()),
        (&ws.token, &second),
    ] {
        for step in ["apply", "reject", "undo"] {
            env.call(
                "POST",
                &format!("/ai/actions/{id}/{step}"),
                Some(token),
                Some(account),
                Body::Json(&json!({})),
            )?
            .status(404)?;
        }
        env.call(
            "PATCH",
            &format!("/ai/actions/{id}"),
            Some(token),
            Some(account),
            Body::Json(&json!({ "arguments": { "title": "Theirs" } })),
        )?
        .status(404)?;
        env.call(
            "GET",
            "/ai/actions?status=proposed",
            Some(token),
            Some(account),
            Body::None,
        )?
        .same("", json!([]))?;
    }
    // Nor can the agent accept its own.
    env.call(
        "POST",
        &format!("/ai/actions/{id}/apply"),
        Some(&agent),
        Some(&first),
        Body::Json(&json!({})),
    )?
    .status(403)?;
    match waiting(&ws)?.as_slice() {
        [one] if one["arguments"]["title"] == json!("Mine") => Ok(()),
        others => Err(format!("waiting: {}", excerpt(&json!(others)))),
    }
}

fn levels(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let made = ws.post(
        "/settings/devices",
        json!({ "name": "Claude", "access": { "level": "change", "areas": { "calendar": "read" } } }),
    )?;
    made.status(201)?;
    made.same("/access/level", json!("change"))?;
    made.same("/access/areas", json!({ "calendar": "read" }))?;
    let agent = made.at("/token").as_str().ok_or("a token")?.to_string();
    let path = format!(
        "/settings/devices/{}",
        aquamarine_contract::id_of(&made.body)?
    );
    let create = |title: &str| {
        env.call(
            "POST",
            "/tasks",
            Some(&agent),
            Some(&account),
            Body::Json(&json!({ "title": title })),
        )
    };
    create("Directly")?.status(201)?;

    // No token changes a level, its own or another's, whatever it holds.
    let full = ws.create_token(json!({ "name": "Script" }))?;
    let settings = ws.scoped(&["write:settings"])?;
    let lower = json!({ "access": { "level": "suggest" } });
    for token in [&agent, &full, &settings] {
        let raise = json!({ "access": { "level": "change", "areas": { "settings": "change" } } });
        env.call(
            "PATCH",
            &path,
            Some(token),
            Some(&account),
            Body::Json(&raise),
        )?
        .status(403)?;
    }
    let other = env.workspace()?;
    other.patch(&path, lower.clone())?.status(404)?;
    // Nor the app's own sessions'.
    let own = ws
        .get("/settings/devices")?
        .body
        .as_array()
        .and_then(|all| all.iter().find(|d| d["current"] == json!(true)).cloned())
        .ok_or("no current device")?;
    if !own["access"].is_null() {
        return Err("the app's own session has an agent's level".into());
    }
    ws.patch(
        &format!("/settings/devices/{}", aquamarine_contract::id_of(&own)?),
        lower.clone(),
    )?
    .status(404)?;

    // The next request is held to the lower level.
    ws.patch(&path, lower)?
        .same("/access", json!({ "level": "suggest", "areas": {} }))?;
    create("Not directly")?.refused(403, SUGGEST_ONLY)?;
    suggest(&ws, &agent, "tasks_create", json!({ "title": "Suggested" }))?;
    ws.patch(
        &path,
        json!({ "access": { "level": "suggest", "areas": { "tasks": "none" } } }),
    )?
    .ok()?;
    env.call("GET", "/tasks", Some(&agent), Some(&account), Body::None)?
        .status(403)?;
    ws.patch(
        &path,
        json!({ "access": { "level": "read", "areas": { "tags": "suggest" } } }),
    )?
    .refused(422, "tags can't have the level suggest")?;
    ws.patch(&path, json!({ "access": { "level": "all" } }))?
        .status(422)?;
    ws.post(
        "/settings/devices",
        json!({ "name": "Nothing", "access": { "level": "none" } }),
    )?
    .refused(422, "Choose at least one kind of access")
}

/// Tokens made before levels existed reach what they reached, and one
/// without a scope list keeps every workspace until its level is changed.
fn made_before(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let writes = ws.scoped(&["read:tasks", "write:tasks", "run:workflows"])?;
    let made = call(&ws, &writes, "tasks_create", json!({ "title": "At once" }))?;
    made.same("/result/structuredContent/title", json!("At once"))?;
    let reads = ws.scoped(&["read:tasks"])?;
    env.call(
        "POST",
        "/tasks",
        Some(&reads),
        Some(&account),
        Body::Json(&json!({ "title": "x" })),
    )?
    .refused(403, "scope write:tasks required")?;

    let device = ws.post("/settings/devices", json!({ "name": "Script" }))?;
    device.same("/scopes", Value::Null)?;
    device.same("/access/level", json!("full"))?;
    let full = device.at("/token").as_str().ok_or("a token")?.to_string();
    let second = env.account("Second", ws.user_id)?.to_string();
    let reaches = |account: &str| {
        Ok::<_, String>(
            env.call("GET", "/tasks", Some(&full), Some(account), Body::None)?
                .status,
        )
    };
    if (reaches(&account)?, reaches(&second)?) != (200, 200) {
        return Err("a full token lost a workspace".into());
    }
    ws.patch(
        &format!(
            "/settings/devices/{}",
            aquamarine_contract::id_of(&device.body)?
        ),
        json!({ "access": { "level": "read" } }),
    )?
    .ok()?;
    if (reaches(&account)?, reaches(&second)?) != (200, 404) {
        return Err("a lowered token is not held to its workspace".into());
    }
    Ok(())
}

/// An agent nobody used for its days is signed out; an app, a browser, an
/// extension and a runner left as long are not.
fn unused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let add = |body: Value| -> Result<(String, String), String> {
        let made = ws.made("POST", "/settings/devices", body)?;
        let token = made["token"].as_str().ok_or("a token")?.to_string();
        Ok((aquamarine_contract::id_of(&made)?, token))
    };
    let agent = |name: &str| add(json!({ "name": name, "access": { "level": "read" } }));
    let status = |token: &str| -> Result<u16, String> {
        let resp = env.call("GET", "/tasks", Some(token), Some(&account), Body::None)?;
        Ok(resp.status)
    };
    let uuid = |id: &str| Uuid::parse_str(id).map_err(|e| e.to_string());
    let left = |id: &str, days: i32, used: bool| -> Outcome {
        env.exec(
            sqlx::query(
                "UPDATE sessions SET created_at = now() - make_interval(days => $2), \
                 last_used_at = CASE WHEN $3 THEN now() - make_interval(days => $2) END WHERE id = $1",
            )
            .bind(uuid(id)?)
            .bind(days)
            .bind(used),
        )
        .map(|_| ())
    };
    let pick = |id: &str, days: Value| {
        ws.patch(
            &format!("/settings/devices/{id}"),
            json!({ "idle_days": days }),
        )
    };

    let (used, used_token) = agent("Used")?;
    let (never_used, never_used_token) = agent("Never used")?;
    let (kept, kept_token) = agent("Kept")?;
    let (short, short_token) = agent("Short")?;
    let (recent, recent_token) = agent("Recent")?;
    pick(&kept, json!(0))?.status(204)?;
    pick(&short, json!(30))?.status(204)?;
    for wrong in [json!(7), json!("30"), Value::Null] {
        pick(&kept, wrong)?.status(422)?;
    }
    left(&used, 91, true)?;
    left(&never_used, 91, false)?;
    left(&kept, 1000, true)?;
    left(&short, 31, true)?;
    left(&recent, 89, true)?;

    // The app, a token that a phone may have signed in with, and an extension.
    let (phone, phone_token) = add(json!({ "name": "Phone" }))?;
    let (extension, extension_token) = add(
        json!({ "name": "People", "kind": "extension", "extension_id": "people", "scopes": ["read:tasks"] }),
    )?;
    for id in [&phone, &extension] {
        pick(id, json!(30))?.status(404)?;
        left(id, 1000, true)?;
    }
    env.exec(
        sqlx::query("UPDATE sessions SET last_used_at = now() - interval '1000 days' WHERE identity_id = $1 AND interactive")
            .bind(ws.identity_id),
    )?;
    let other = env.workspace()?;
    other
        .patch(
            &format!("/settings/devices/{recent}"),
            json!({ "idle_days": 0 }),
        )?
        .status(404)?;
    let raise = json!({ "idle_days": 0 });
    env.call(
        "PATCH",
        &format!("/settings/devices/{recent}"),
        Some(&phone_token),
        Some(&account),
        Body::Json(&raise),
    )?
    .status(403)?;
    left(&phone, 1000, true)?;

    let got = [
        ("used", status(&used_token)?, 401),
        ("never used", status(&never_used_token)?, 401),
        ("short", status(&short_token)?, 401),
        ("kept", status(&kept_token)?, 200),
        ("recent", status(&recent_token)?, 200),
        ("phone", status(&phone_token)?, 200),
        ("extension", status(&extension_token)?, 200),
        ("app", status(&ws.token)?, 200),
    ];
    if let Some(wrong) = got.iter().find(|(_, got, want)| got != want) {
        return Err(format!("{wrong:?}"));
    }
    let names = ws.get("/settings/devices")?.pluck("", "name");
    if ["Used", "Never used", "Short"]
        .iter()
        .any(|gone| names.contains(&json!(gone)))
        || !["Kept", "Recent", "Phone"]
            .iter()
            .all(|kept| names.contains(&json!(kept)))
    {
        return Err(format!("Settings lists {names:?}"));
    }
    Ok(())
}
