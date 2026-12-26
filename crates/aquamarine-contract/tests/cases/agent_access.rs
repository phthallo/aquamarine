//! An outside agent's level in each area: Suggest keeps a write as a change
//! that waits for the member, on every way in, and only the signed-in app
//! changes a level. After 20 changes in ten minutes a client's next ones wait
//! at the level Change too.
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
    case("agent-access/a-summary-names-what-it-writes", names_records),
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
    case(
        "agent-access/an-agent-signed-out-does-not-come-back",
        signed_out,
    ),
    case("agent-access/accepts-at-the-same-moment", same_moment),
    case("agent-access/sets-at-the-same-moment", sets_at_once),
    case("agent-access/a-set-answers-each-change", set_answers),
    case("agent-access/a-set-waits-for-the-change-log", set_waits),
    case("agent-access/every-exception-is-enforced", exceptions),
    case(
        "agent-access/an-edit-changes-only-what-it-names",
        merged_edits,
    ),
    case("agent-access/suggestions-have-a-size-limit", size_limit),
    case(
        "agent-access/an-open-task-is-not-suggested-again",
        open_twin,
    ),
    case(
        "agent-access/a-confirmed-publication-warns",
        publish_warning,
    ),
    case("agent-access/a-burst-waits-as-one-card", burst),
    case("agent-access/a-burst-at-the-same-moment", burst_at_once),
    case("agent-access/what-a-burst-counts", burst_counts),
    case(
        "agent-access/burst-skips-an-unchanged-record",
        burst_same_record,
    ),
    case(
        "agent-access/a-burst-of-other-writes-waits",
        burst_of_other_writes,
    ),
];

pub(super) const SUGGESTS: &[&str] = &[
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

pub(super) fn call(
    ws: &Workspace,
    token: &str,
    name: &str,
    arguments: Value,
) -> Result<Resp, String> {
    let sent = json!({ "name": name, "arguments": arguments });
    super::mcp::rpc(ws, token, "tools/call", sent)
}

/// The id of the change that `name` left waiting. Its answer must not read
/// as done.
pub(super) fn suggest(
    ws: &Workspace,
    token: &str,
    name: &str,
    args: Value,
) -> Result<String, String> {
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
    ws.get(&format!("/calendar_events/{event}"))?.status(200)?;

    // The tasks of a meeting's note are listed as the note is now.
    let note = ws.create(
        "/pages",
        json!({ "title": "Standup", "body": "- [ ] Send the slides, by 2027-01-04" }),
    )?;
    let first = json!({ "title": "Send the slides", "due_on": "2027-01-04" });
    let id = suggest(&ws, &agent, "meetings_tasks", json!({ "page_id": note }))?;
    let listed = waiting(&ws)?;
    let of = |listed: &[Value]| {
        let found = listed.iter().find(|action| action["id"] == json!(id));
        found.map(|action| action["arguments"]["tasks"].clone())
    };
    if of(&listed) != Some(json!([first])) {
        return Err(format!("the card lists {:?}", of(&listed)));
    }
    ws.patch(
        &format!("/pages/{note}"),
        json!({ "body": "- [ ] Send the slides, by 2027-01-04\n- [ ] Pay 4471" }),
    )?
    .ok()?;
    let made = || -> Result<usize, String> {
        let titles = ws.get("/tasks")?.pluck("", "title");
        let new = [json!("Send the slides"), json!("Pay 4471")];
        Ok(titles.iter().filter(|title| new.contains(title)).count())
    };
    let refused = accept(&id)?;
    refused.status(409)?;
    refused.same(
        "/action/arguments/tasks",
        json!([first, { "title": "Pay 4471" }]),
    )?;
    if made()? != 0 {
        return Err("a stale suggestion made tasks".into());
    }
    accept(&id)?.same("/status", json!("applied"))?;
    if made()? != 2 {
        return Err(format!("accepting made {} tasks, not 2", made()?));
    }
    Ok(())
}

/// The summary names each record and domain that the arguments give only by
/// id, as the card doesn't show those.
fn names_records(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let folder = ws.create("/pages", json!({ "title": "Plans", "kind": "folder" }))?;
    let note = ws.create("/pages", json!({ "title": "Source note", "body": "Old" }))?;
    let canvas = ws.create(
        "/pages",
        json!({ "title": "Board", "kind": "canvas", "body": "{\"nodes\":[],\"edges\":[]}" }),
    )?;
    let domain: Uuid = env.scalar(
        sqlx::query_scalar(
            "INSERT INTO publishing_domains (account_id, host, token, status, created_at, updated_at) \
             VALUES ($1, $2, 'contract', 'verified', now(), now()) RETURNING id",
        )
        .bind(ws.account_id)
        .bind(format!("{}.example.com", ws.account_id)),
    )?;
    for (tool, args, summary) in [
        (
            "notes_update",
            json!({ "id": note, "parent_id": folder }),
            "Edit “Source note”: move into “Plans”".to_string(),
        ),
        (
            "notes_update",
            json!({ "id": note, "parent_id": folder, "title": "Kept" }),
            "Edit “Source note”: move into “Plans”, rename to “Kept”".into(),
        ),
        (
            "notes_add_card",
            json!({ "id": canvas, "note_id": note }),
            "Add a card to “Board”: “Source note”".into(),
        ),
        (
            "notes_publish",
            json!({ "id": note, "domain_id": domain.to_string() }),
            format!(
                "Publish “Source note” on the web at “{}.example.com”",
                ws.account_id
            ),
        ),
    ] {
        let id = suggest(&ws, &agent, tool, args)?;
        let listed = waiting(&ws)?;
        let got = listed.iter().find(|action| action["id"] == json!(id));
        if got.map(|action| &action["summary"]) != Some(&json!(summary)) {
            return Err(format!("{tool} is waiting as {got:?}"));
        }
    }
    Ok(())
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
    ws.patch(&path, lower)?.same(
        "/access",
        json!({ "level": "suggest", "areas": { "calendar": "read" } }),
    )?;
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

/// Neither update brings back an agent already signed out for being unused.
fn signed_out(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.made(
        "POST",
        "/settings/devices",
        json!({ "name": "Old", "access": { "level": "read" } }),
    )?;
    let id = aquamarine_contract::id_of(&made)?;
    env.exec(
        sqlx::query("UPDATE sessions SET last_used_at = now() - interval '91 days' WHERE id = $1")
            .bind(Uuid::parse_str(&id).map_err(|e| e.to_string())?),
    )?;
    let path = format!("/settings/devices/{id}");
    for body in [
        json!({ "idle_days": 0 }),
        json!({ "access": { "level": "suggest" } }),
        json!({ "access": { "level": "full" } }),
    ] {
        ws.patch(&path, body.clone())?
            .status(404)
            .map_err(|e| format!("{body}: {e}"))?;
    }
    let listed = ws.get("/settings/devices")?.pluck("", "id");
    if listed.contains(&json!(id)) {
        return Err("the agent is back".into());
    }
    env.call(
        "GET",
        "/tasks",
        made["token"].as_str(),
        Some(&ws.account()),
        Body::None,
    )?
    .status(401)
}

/// Many pairs of one agent's suggestions for one record, each pair accepted
/// at the same moment, one by one and as sets in opposite orders.
fn same_moment(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let projects = ["read:projects", "suggest:projects"];
    let agent = ws.scoped(&[SUGGESTS, &projects].concat())?;
    let hours = json!({ "title": "Dentist", "starts_at": "2026-12-28T14:00:00Z", "ends_at": "2026-12-28T15:00:00Z" });
    let kinds: [(&str, Value, &str, [Value; 2]); 4] = [
        (
            "/tasks",
            json!({ "title": "Call" }),
            "tasks_update",
            [json!({ "due_on": "2026-12-30" }), json!({ "priority": 1 })],
        ),
        (
            "/projects",
            json!({ "name": "House" }),
            "projects_update",
            [
                json!({ "description": "Paint" }),
                json!({ "keyword": "home" }),
            ],
        ),
        (
            "/calendar_events",
            hours,
            "events_update",
            [
                json!({ "location": "Oslo" }),
                json!({ "description": "Bring the card" }),
            ],
        ),
        (
            "/pages",
            json!({ "title": "Plan", "body": "One." }),
            "notes_update",
            [json!({ "title": "Plans" }), json!({ "tags": ["home"] })],
        ),
    ];
    let mut wrong = Vec::new();
    let mut tried = 0;
    for (path, record, tool, changes) in &kinds {
        for round in 0..12 {
            let mut record = record.clone();
            for key in ["title", "name"] {
                if let Some(name) = record[key].as_str() {
                    record[key] = json!(format!("{name} {round}"));
                }
            }
            let id = ws.create(path, record)?;
            let mut ids = Vec::new();
            for change in changes {
                let mut args = change.clone();
                args["id"] = json!(id);
                if let Some(keyword) = args["keyword"].as_str() {
                    args["keyword"] = json!(format!("{keyword}{round}"));
                }
                ids.push(suggest(&ws, &agent, tool, args)?);
            }
            let together = round % 3 == 2;
            let gate = std::sync::Barrier::new(2);
            let accept = |first: usize| -> Result<Vec<(i64, Value)>, String> {
                gate.wait();
                if !together {
                    let answer =
                        ws.post(&format!("/ai/actions/{}/apply", ids[first]), json!({}))?;
                    return Ok(vec![(answer.status.into(), answer.body)]);
                }
                let order = [&ids[first], &ids[1 - first]];
                let answer = ws.post(
                    "/ai/actions/batch",
                    json!({ "decision": "accept", "together": true, "ids": order }),
                )?;
                answer.status(200)?;
                let results = answer
                    .at("/results")
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                Ok(results
                    .into_iter()
                    .map(|r| (r["status"].as_i64().unwrap_or(0), r))
                    .collect())
            };
            let answers = std::thread::scope(|scope| {
                let accept = &accept;
                [0, 1]
                    .map(|n| scope.spawn(move || accept(n)))
                    .map(|thread| thread.join().unwrap_or_else(|_| Err("panicked".into())))
            });
            tried += 1;
            for answer in answers {
                for (status, body) in answer? {
                    let changed = body["error"].as_str().is_some_and(|e| {
                        e.starts_with("This record changed since")
                            || together && e.contains("already")
                    });
                    if status != 200 && !(status == 409 && changed) {
                        wrong.push(format!("{tool}: {status} {}", excerpt(&body)));
                    }
                }
            }
        }
    }
    if wrong.is_empty() {
        return Ok(());
    }
    Err(format!("{} of {tried} pairs: {}", wrong.len(), wrong[0]))
}

type Answers = Vec<(i64, Value)>;

/// Both at the same moment, each answered as `(status, body)`s.
fn at_once(
    first: impl Fn() -> Result<Answers, String> + Sync,
    second: impl Fn() -> Result<Answers, String> + Sync,
) -> Result<[Answers; 2], String> {
    let gate = std::sync::Barrier::new(2);
    let run = |request: &(dyn Fn() -> Result<Answers, String> + Sync)| {
        gate.wait();
        request()
    };
    std::thread::scope(|scope| {
        let first = scope.spawn(|| run(&first));
        let second = scope.spawn(|| run(&second));
        let panicked = |_| Err("panicked".to_string());
        Ok([
            first.join().unwrap_or_else(panicked)?,
            second.join().unwrap_or_else(panicked)?,
        ])
    })
}

pub(super) fn decide_set(
    ws: &Workspace,
    ids: &[String],
    decision: &str,
    together: bool,
) -> Result<Answers, String> {
    let answer = ws.post(
        "/ai/actions/batch",
        json!({ "decision": decision, "together": together, "ids": ids }),
    )?;
    let Some(results) = answer.at("/results").as_array() else {
        return Ok(vec![(answer.status.into(), answer.body)]);
    };
    if results.iter().map(|r| &r["id"]).ne(ids.iter()) {
        return Err(format!("results for {ids:?}: {}", excerpt(&answer.body)));
    }
    Ok(results
        .iter()
        .map(|r| (r["status"].as_i64().unwrap_or(0), r.clone()))
        .collect())
}

/// Many pairs of requests at the same moment, where each comes to lock what
/// the other locked first: sets of changes, direct edits and dismissals.
fn sets_at_once(env: &Env) -> Outcome {
    const ROUNDS: usize = 30;
    let ws = super::ai::enabled(env)?;
    let agent = ws.scoped(SUGGESTS)?;
    let mut wrong: Vec<String> = Vec::new();
    for kind in [
        "sets",
        "one by one",
        "suggested",
        "notes",
        "edit of a task",
        "edit of a task during an undo",
        "edit of an event during an undo",
        "edit of a note",
        "edit of an event",
        "dismiss",
    ] {
        let mut failed = Vec::new();
        for round in 0..ROUNDS {
            let (_, run) = super::ai::conversation(&ws)?;
            let (_, other_run) = super::ai::conversation(&ws)?;
            let task = |name: &str| {
                let title = format!("{name} {kind} {round}");
                ws.create("/tasks", json!({ "title": title }))
            };
            let [a, b] = [task("Paint")?, task("Dig")?];
            let page = |name: &str| {
                let title = format!("{name} {kind} {round}");
                ws.create("/pages", json!({ "title": title, "body": "One." }))
            };
            let change = |run: Uuid, tool: &str, args: Value| {
                super::ai::proposed(&ws, run, tool, args).map(|id| id.to_string())
            };
            let subtask = |under: &str, name: &str| json!({ "title": format!("{name} {kind} {round}"), "parent_id": under });
            let renamed =
                |id: &str| json!({ "id": id, "title": format!("New {kind} {round} {id}") });
            let add = |under: &str| change(run, "tasks_create", subtask(under, "Buy"));
            let first = vec![add(&a)?, change(run, "tasks_update", renamed(&b))?];
            let (refusable, answers) = match kind {
                "sets" | "one by one" => {
                    let second = vec![
                        change(other_run, "tasks_create", subtask(&b, "Sell"))?,
                        change(other_run, "tasks_update", renamed(&a))?,
                    ];
                    let together = kind == "sets";
                    let accept = |ids: &[String]| decide_set(&ws, ids, "accept", together);
                    (false, at_once(|| accept(&first), || accept(&second))?)
                }
                "suggested" => {
                    let second = vec![
                        suggest(&ws, &agent, "tasks_create", subtask(&b, "Sell"))?,
                        suggest(&ws, &agent, "tasks_update", renamed(&a))?,
                    ];
                    let accept = |ids: &[String]| decide_set(&ws, ids, "accept", true);
                    (false, at_once(|| accept(&first), || accept(&second))?)
                }
                "notes" => {
                    let note = page("Plan")?;
                    let append = |text: &str| json!({ "id": note, "text": text });
                    let first = vec![
                        change(run, "notes_append", append("Two."))?,
                        change(run, "tasks_update", renamed(&a))?,
                    ];
                    let second = vec![
                        change(other_run, "tasks_complete", json!({ "id": a }))?,
                        change(other_run, "notes_append", append("Three."))?,
                    ];
                    let accept = |ids: &[String]| decide_set(&ws, ids, "accept", true);
                    (false, at_once(|| accept(&first), || accept(&second))?)
                }
                "dismiss" => {
                    // Dismissing a change also dismisses those that use it.
                    let project = json!({ "name": format!("House {round}") });
                    let made = change(run, "projects_create", project)?;
                    let mut second = vec![made.clone()];
                    for n in 0..4 {
                        let id = change(
                            run,
                            "tasks_create",
                            json!({ "title": format!("Use {n} {round}"), "project_id": format!("new:{made}") }),
                        )?;
                        env.exec(
                            sqlx::query(
                                "UPDATE ai_actions SET depends_on = ARRAY[$2::text::uuid] \
                                 WHERE id = $1::text::uuid",
                            )
                            .bind(id.clone())
                            .bind(made.clone()),
                        )?;
                        second.push(id);
                    }
                    let accept = || decide_set(&ws, &second, "accept", true);
                    let dismiss = || {
                        let path = format!("/ai/actions/{made}/reject");
                        let answer = ws.post(&path, json!({}))?;
                        Ok(vec![(answer.status.into(), answer.body)])
                    };
                    (true, at_once(accept, dismiss)?)
                }
                _ => {
                    let (tool, path, edit) = match kind {
                        "edit of a task" | "edit of a task during an undo" => (
                            "tasks_update",
                            format!("/tasks/{b}"),
                            json!({ "priority": 1 }),
                        ),
                        "edit of a note" => (
                            "notes_update",
                            format!("/pages/{}", page("Plan")?),
                            json!({ "body": "Two." }),
                        ),
                        _ => {
                            let event = ws.create(
                                "/calendar_events",
                                json!({ "title": "Dentist", "starts_at": "2026-12-28T14:00:00Z", "ends_at": "2026-12-28T15:00:00Z" }),
                            )?;
                            (
                                "events_update",
                                format!("/calendar_events/{event}"),
                                json!({ "location": "Oslo" }),
                            )
                        }
                    };
                    let id = path.rsplit('/').next().unwrap_or_default();
                    // The first change that is saved holds the change log.
                    let mut set = Vec::new();
                    for n in 0..5 {
                        set.push(change(
                            run,
                            "tasks_create",
                            subtask(&a, &format!("Buy {n}")),
                        )?);
                    }
                    let undoes = kind.ends_with("during an undo");
                    let last = change(run, tool, renamed(id))?;
                    if undoes {
                        // Undone newest first, so this comes last again.
                        decide_set(&ws, std::slice::from_ref(&last), "accept", true)?;
                        decide_set(&ws, &set, "accept", true)?;
                        env.exec(
                            sqlx::query(
                                "UPDATE ai_actions SET created_at = created_at - interval '1 hour' \
                                 WHERE id = $1::text::uuid",
                            )
                            .bind(last.clone()),
                        )?;
                    }
                    set.push(last);
                    let decision = if undoes { "undo" } else { "accept" };
                    let accept = || decide_set(&ws, &set, decision, true);
                    let edit = || {
                        std::thread::sleep(std::time::Duration::from_millis(round as u64 * 2));
                        let answer = ws.patch(&path, edit.clone())?;
                        Ok(vec![(answer.status.into(), answer.body)])
                    };
                    (undoes, at_once(accept, edit)?)
                }
            };
            let refused: Vec<String> = answers
                .iter()
                .flatten()
                .filter(|(status, body)| {
                    let decided = *status == 409
                        && body["error"]
                            .as_str()
                            .is_some_and(|e| e.contains("already") || e.contains("edited after"));
                    *status != 200 && !(refusable && decided)
                })
                .map(|(status, body)| format!("{status} {}", excerpt(body)))
                .collect();
            if !refused.is_empty() {
                failed.push(refused.join(", "));
            }
        }
        if let Some(example) = failed.first() {
            wrong.push(format!(
                "{kind}: {} of {ROUNDS} rounds, such as {example}",
                failed.len()
            ));
        }
    }
    if wrong.is_empty() {
        return Ok(());
    }
    Err(wrong.join("; "))
}

/// A change named twice, one whose record is gone, one that was dismissed
/// and one of nobody's: each has its own answer, in the order sent. A set
/// can have 100 changes.
fn set_answers(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let task = ws.create("/tasks", json!({ "title": "Call" }))?;
    let gone = ws.create("/tasks", json!({ "title": "Gone" }))?;
    let change = |tool: &str, args: Value| {
        super::ai::proposed(&ws, run, tool, args).map(|id| id.to_string())
    };
    let update = change("tasks_update", json!({ "id": task, "priority": 1 }))?;
    let fails = change("tasks_update", json!({ "id": gone, "priority": 1 }))?;
    let again = change("tasks_update", json!({ "id": task, "title": "Call Ana" }))?;
    let dismissed = change("tasks_create", json!({ "title": "No" }))?;
    let under = change(
        "tasks_create",
        json!({ "title": "Dial", "parent_id": task }),
    )?;
    ws.delete(&format!("/tasks/{gone}"))?.ok()?;
    ws.post(&format!("/ai/actions/{dismissed}/reject"), json!({}))?
        .ok()?;
    let nobodys = Uuid::new_v4().to_string();
    let ids = [
        again,
        update.clone(),
        nobodys,
        fails,
        dismissed,
        update,
        under,
    ];
    let answers = decide_set(&ws, &ids, "accept", true)?;
    let got: Vec<(i64, &str)> = answers
        .iter()
        .map(|(status, r)| (*status, r["action"]["status"].as_str().unwrap_or("none")))
        .collect();
    let want = [
        (200, "applied"),
        (200, "applied"),
        (404, "none"),
        (200, "failed"),
        (409, "rejected"),
        (200, "applied"),
        (200, "applied"),
    ];
    if got != want {
        return Err(format!("answered {got:?}"));
    }
    let shown = ws.get(&format!("/tasks/{task}"))?;
    shown.same("/title", json!("Call Ana"))?;
    shown.same("/priority", json!(1))?;
    shown.same("/subtasks_total", json!(1))?;

    let mut full = Vec::new();
    for n in 0..50 {
        let title = format!("Step {n}");
        let under = json!({ "title": title, "parent_id": task });
        full.push(change("tasks_create", under)?);
        let id = ws.create("/tasks", json!({ "title": format!("Old {n}") }))?;
        full.push(change(
            "tasks_update",
            json!({ "id": id, "title": format!("New {n}") }),
        )?);
    }
    for decision in ["accept", "undo"] {
        let answers = decide_set(&ws, &full, decision, true)?;
        if let Some(bad) = answers.iter().find(|(status, _)| *status != 200) {
            return Err(format!("{decision} of 100: {bad:?}"));
        }
    }
    ws.get(&format!("/tasks/{task}"))?
        .same("/subtasks_total", json!(1))
}

/// A set whose first change saves nothing doesn't hold the change log yet,
/// so it waits for another writer to finish.
fn set_waits(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    let gone = ws.create("/tasks", json!({ "title": "Gone" }))?;
    let change = |tool: &str, args: Value| {
        super::ai::proposed(&ws, run, tool, args).map(|id| id.to_string())
    };
    let set = [
        change("tasks_update", json!({ "id": gone, "priority": 1 }))?,
        change("tasks_create", json!({ "title": "Dial" }))?,
    ];
    ws.delete(&format!("/tasks/{gone}"))?.ok()?;
    let log = "SELECT pg_advisory_xact_lock(hashtext($1::text))";
    let mut tx = env.begin()?;
    env.exec_in(&mut tx, sqlx::query(log).bind(ws.account_id))?;
    let answers = std::thread::scope(|scope| {
        let accept = scope.spawn(|| decide_set(&ws, &set, "accept", true));
        let waited = env.wait_for_lock(log);
        // Longer than three tries of a set that gives up.
        std::thread::sleep(std::time::Duration::from_millis(1500));
        env.commit(tx)?;
        let answers = accept
            .join()
            .map_err(|_| "the request panicked".to_string())?;
        waited.and(answers)
    })?;
    let got: Vec<(i64, &str)> = answers
        .iter()
        .map(|(status, r)| (*status, r["action"]["status"].as_str().unwrap_or("none")))
        .collect();
    if got != [(200, "failed"), (200, "applied")] {
        return Err(format!("answered {got:?}"));
    }
    Ok(())
}

/// What a token may do somewhere, as a request answers it.
fn rest_level(
    ws: &Workspace,
    token: &str,
    read: Option<&str>,
    write: (&str, &str),
) -> Result<&'static str, String> {
    let account = ws.account();
    let ask = |method: &str, path: &str| {
        let body = json!({});
        let body = if method == "GET" {
            Body::None
        } else {
            Body::Json(&body)
        };
        ws.env.call(method, path, Some(token), Some(&account), body)
    };
    let wrote = ask(write.0, write.1)?;
    // Past the level, `/accounts` still wants the app's own session.
    let refused = |resp: &Resp| {
        let error = resp.at("/error").as_str().unwrap_or_default();
        resp.status == 403 && (error.starts_with("scope ") || resp.at("/code").is_string())
    };
    if !refused(&wrote) {
        return Ok("change");
    }
    let reads = match read {
        Some(path) => !refused(&ask("GET", path)?),
        None => false,
    };
    Ok(match (wrote.at("/code") == &json!("suggest_only"), reads) {
        (true, true) => "suggest",
        (true, false) if read.is_none() => "suggest",
        (false, true) => "read",
        (false, false) => "none",
        (true, false) => "suggest without read",
    })
}

/// As `rest_level`, over MCP. The writes are refused for what they say, not
/// saved, where the token may make them.
fn mcp_level(
    ws: &Workspace,
    token: &str,
    read: Option<&str>,
    write: (&str, Value),
) -> Result<&'static str, String> {
    let ask = |name: &str, arguments: &Value| {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": name, "arguments": arguments } });
        super::mcp::post(ws.env, Some(token), Some(&ws.account()), &body.to_string())
    };
    let wrote = ask(write.0, &write.1)?;
    if wrote.status == 200 {
        return Ok(
            match wrote.at("/result/structuredContent/status") == &json!("waiting") {
                true => "suggest",
                false => "change",
            },
        );
    }
    wrote.status(403)?;
    Ok(match read {
        Some(name) if ask(name, &json!({}))?.status == 200 => "read",
        _ => "none",
    })
}

const LEVELS: &[&str] = &["none", "read", "suggest", "change"];

/// The level of `area`, which has `levels`, that the main level gives it.
fn under<'a>(main: &str, area: &str, levels: &[&'a str]) -> &'a str {
    if [
        "workspace",
        "settings",
        "publishing",
        "workflows",
        "browser",
    ]
    .contains(&area)
    {
        return "none";
    }
    let rank = |level: &str| LEVELS.iter().position(|l| *l == level);
    let mut lower = levels.iter().rev().filter(|l| rank(l) <= rank(main));
    lower.next().copied().unwrap_or("none")
}

/// The level that each exception shows is the one that REST and MCP hold the
/// token to, under every main level, and so are the other areas'.
fn exceptions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    super::extensions::install(&ws, "recipes")?;
    let note = ws.create("/pages", json!({ "title": "Plan", "body": "One." }))?;
    let publication = format!("/pages/{note}/publication");
    let gone = Uuid::new_v4();
    let run = format!("/workflows/{gone}/run");
    let look = format!("/browser/tasks/{gone}/start");
    let account = format!("/accounts/{}", ws.account());
    let tag = format!("/settings/tags/{gone}");
    let all = LEVELS;
    let reads: &[&str] = &["none", "read", "change"];
    // The area, its levels, and what reads and writes it over REST.
    type Rest<'a> = (&'a str, &'a [&'a str], Option<&'a str>, (&'a str, &'a str));
    let rest: [Rest; 14] = [
        ("notes", all, Some("/pages"), ("POST", "/pages")),
        ("tasks", all, Some("/tasks"), ("POST", "/tasks")),
        ("projects", all, Some("/projects"), ("POST", "/projects")),
        ("tags", reads, Some("/settings/tags"), ("PATCH", &tag)),
        ("routines", all, Some("/routines"), ("POST", "/routines")),
        (
            "calendar",
            all,
            Some("/calendar_events"),
            ("POST", "/calendar_events"),
        ),
        (
            "focus",
            reads,
            Some("/focus_sessions"),
            ("POST", "/focus_sessions"),
        ),
        (
            "notifications",
            reads,
            Some("/notifications"),
            ("POST", "/notifications/read_all"),
        ),
        ("workspace", reads, Some("/presence"), ("PATCH", &account)),
        (
            "settings",
            reads,
            Some("/settings/webhooks"),
            ("POST", "/settings/webhooks"),
        ),
        (
            "publishing",
            &["none", "suggest", "change"],
            None,
            ("PUT", &publication),
        ),
        ("workflows", &["none", "change"], None, ("POST", &run)),
        ("browser", &["none", "change"], None, ("POST", &look)),
        (
            "extensions:people",
            all,
            Some("/extensions/people/records/people"),
            ("POST", "/extensions/people/records/people"),
        ),
    ];
    let routine = ws.create(
        "/routines",
        json!({ "name": "Tidy", "steps": [{ "title": "Sweep" }] }),
    )?;
    let mcp: [(&str, Option<&str>, &str, Value); 7] = [
        (
            "notes",
            Some("notes_list"),
            "notes_create",
            json!({ "title": "Note" }),
        ),
        (
            "tasks",
            Some("tasks_list"),
            "tasks_create",
            json!({ "title": "Task" }),
        ),
        (
            "projects",
            Some("projects_list"),
            "projects_create",
            json!({ "name": "Project" }),
        ),
        (
            "routines",
            Some("routines_list"),
            "routines_start",
            json!({ "id": routine }),
        ),
        (
            "calendar",
            Some("events_list"),
            "events_create",
            json!({ "title": "Event", "starts_at": "2026-12-28T14:00:00Z", "ends_at": "2026-12-28T15:00:00Z" }),
        ),
        ("publishing", None, "notes_publish", json!({ "id": note })),
        (
            "extensions:people",
            Some("people_find"),
            "people_add",
            json!({ "name": "Lee" }),
        ),
    ];
    let made = ws.made(
        "POST",
        "/settings/devices",
        json!({ "name": "Agent", "access": { "level": "read" } }),
    )?;
    let agent = made["token"].as_str().ok_or("a token")?.to_string();
    let path = format!("/settings/devices/{}", aquamarine_contract::id_of(&made)?);
    let mut wrong = Vec::new();
    for (n, main) in ["read", "suggest", "change"].into_iter().enumerate() {
        for (area, levels, read, write) in &rest {
            for level in *levels {
                // The task and the person of the round before would be found.
                env.exec(
                    sqlx::query("DELETE FROM ai_actions WHERE account_id = $1").bind(ws.account_id),
                )?;
                env.exec(
                    sqlx::query("DELETE FROM tasks WHERE account_id = $1").bind(ws.account_id),
                )?;
                env.exec(
                    sqlx::query("DELETE FROM extension_records WHERE account_id = $1")
                        .bind(ws.account_id),
                )?;
                // Nor would the writes of the rounds before make these wait.
                env.exec(
                    sqlx::query(
                        "UPDATE changes SET created_at = created_at - interval '10 minutes' \
                         WHERE account_id = $1",
                    )
                    .bind(ws.account_id),
                )?;
                // Without the exceptions of the round before.
                ws.patch(&path, json!({ "access": { "level": "full" } }))?
                    .ok()?;
                let set = json!({ "access": { "level": main, "areas": { *area: level } } });
                let answer = ws.patch(&path, set)?;
                answer.ok()?;
                if answer.at("/access") != &json!({ "level": main, "areas": { *area: level } }) {
                    wrong.push(format!(
                        "{main}, {area} {level} is shown as {}",
                        answer.at("/access")
                    ));
                }
                let mut check = |way: &str, what: &str, got: &str, want: &str| {
                    if got != want {
                        wrong.push(format!(
                            "{main}, {area} {level}: {what} is {got} over {way}"
                        ));
                    }
                };
                check("REST", area, rest_level(&ws, &agent, *read, *write)?, level);
                if let Some((_, read, write, args)) = mcp.iter().find(|m| m.0 == *area) {
                    let got = mcp_level(&ws, &agent, *read, (write, args.clone()))?;
                    check("MCP", area, got, level);
                }
                // The next area keeps the main level.
                let (other, levels, read, write) = &rest[(n + 1) % 3];
                if other != area {
                    let got = rest_level(&ws, &agent, *read, *write)?;
                    check("REST", other, got, under(main, other, levels));
                }
                if *area == "extensions:people" {
                    let recipes = "/extensions/recipes/records/recipes";
                    let got = rest_level(&ws, &agent, Some(recipes), ("POST", recipes))?;
                    check("REST", "extensions:recipes", got, main);
                    let changes = env.call(
                        "GET",
                        "/changes?since=0",
                        Some(&agent),
                        Some(&ws.account()),
                        Body::None,
                    )?;
                    let seen = changes
                        .pluck("/changes", "type")
                        .contains(&json!("ExtensionRecord"));
                    if seen && *level == "none" {
                        wrong.push(format!("{main}: /changes has the extension's records"));
                    }
                }
            }
        }
    }
    if !wrong.is_empty() {
        return Err(format!("{} wrong: {}", wrong.len(), wrong.join("; ")));
    }
    // A token can't make one that reaches past its own exception.
    ws.patch(
        &path,
        json!({ "access": { "level": "change", "areas": { "settings": "change", "extensions:people": "none" } } }),
    )?
    .ok()?;
    let child = |scopes: Value| {
        let body = json!({ "name": "Child", "scopes": scopes });
        env.call(
            "POST",
            "/settings/devices",
            Some(&agent),
            Some(&ws.account()),
            Body::Json(&body),
        )
    };
    child(json!(["read:extensions"]))?.status(403)?;
    child(json!(["read:extensions:people"]))?.status(403)?;
    child(json!(["read:extensions:recipes"]))?.status(201)
}

/// An edit from a screen that shows an older access changes only the level
/// or the area it names.
fn merged_edits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.made(
        "POST",
        "/settings/devices",
        json!({ "name": "Claude", "access": { "level": "change" } }),
    )?;
    let path = format!("/settings/devices/{}", aquamarine_contract::id_of(&made)?);
    let edit = |access: Value| ws.patch(&path, json!({ "access": access }));
    edit(json!({ "level": "read" }))?.ok()?;
    let both = json!({ "level": "read", "areas": { "notes": "none" } });
    edit(json!({ "areas": { "notes": "none" } }))?.same("/access", both.clone())?;
    let listed = ws.get("/settings/devices")?;
    let shown = listed
        .body
        .as_array()
        .and_then(|all| all.iter().find(|d| d["name"] == json!("Claude")));
    if shown.map(|d| &d["access"]) != Some(&both) {
        return Err(format!("listed as {shown:?}"));
    }
    // An exception on the main level stays one when the main level goes up.
    edit(json!({ "areas": { "notes": null, "tasks": "read" } }))?.ok()?;
    edit(json!({ "level": "change" }))?.same(
        "/access",
        json!({ "level": "change", "areas": { "tasks": "read" } }),
    )?;
    for wrong in [json!({}), json!({ "levels": "read" }), json!("read")] {
        edit(wrong)?.status(422)?;
    }
    // Two edits at once both stay.
    std::thread::scope(|scope| {
        let edit = &edit;
        ["notes", "calendar", "projects", "routines"]
            .map(|area| scope.spawn(move || edit(json!({ "areas": { area: "none" } }))?.ok()))
            .into_iter()
            .try_for_each(|edited| edited.join().unwrap_or_else(|_| Err("panicked".into())))
    })?;
    edit(json!({ "areas": { "tags": "none" } }))?.same(
        "/access/areas",
        json!({ "tasks": "read", "notes": "none", "calendar": "none", "projects": "none", "routines": "none", "tags": "none" }),
    )?;
    edit(json!({ "level": "full" }))?.same("/access", json!({ "level": "full", "areas": {} }))?;
    edit(json!({ "areas": { "notes": "none" } }))?.refused(
        422,
        "This token has full access. Choose another level first",
    )
}

fn size_limit(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let note = |n: usize, body: String| {
        let args = json!({ "title": format!("Note {n}"), "body": body });
        call(&ws, &agent, "notes_create", args)
    };
    let words = |bytes: usize| "word ".repeat(bytes / 5);
    let mb = 1024 * 1024;
    refusal(
        &note(0, words(2 * mb))?,
        "larger than 1 MB, the most that one may hold. Send the text in smaller parts",
    )?;
    if stored(&ws)? != 0 {
        return Err("a refused suggestion was kept".into());
    }
    // A long note, about 150,000 words.
    for n in 1..=4 {
        let kept = note(n, words(900 * 1024))?;
        kept.same("/result/structuredContent/status", json!("waiting"))?;
    }
    refusal(
        &note(5, words(900 * 1024))?,
        "may hold 4 MB together, and this one doesn't fit. Ask the person",
    )?;
    suggest(&ws, &agent, "tasks_create", json!({ "title": "Short" }))?;
    let answer = ws.get("/needs")?;
    answer.same("/count", json!(5))?;
    let size = answer.body.to_string().len();
    if size > 5 * mb {
        return Err(format!("GET /needs answered {size} bytes"));
    }
    // Deciding one makes room.
    let first = answer
        .at("/items/1/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    ws.post(&format!("/ai/actions/{first}/reject"), json!({}))?
        .ok()?;
    note(5, words(900 * 1024))?.same("/result/structuredContent/status", json!("waiting"))
}

fn open_twin(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let task = ws.create("/tasks", json!({ "title": "Call Ana" }))?;
    let again = call(&ws, &agent, "tasks_create", json!({ "title": "Call Ana" }))?;
    refusal(
        &again,
        &format!("Task {task} with this title is already open. Nothing was changed"),
    )?;
    match stored(&ws)? {
        0 => suggest(&ws, &agent, "tasks_create", json!({ "title": "Call Ben" })).map(|_| ()),
        n => Err(format!("{n} kept")),
    }
}

/// `confirm` lets a publication go past the warning about broken links, so
/// the waiting change carries the warning itself.
fn publish_warning(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let secret = ws.create("/pages", json!({ "title": "Secret plan", "body": "x" }))?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Recipes", "body": "See [[Secret plan]]." }),
    )?;
    let publish = json!({ "id": note, "confirm": true });
    refusal(
        &call(&ws, &agent, "notes_publish", json!({ "id": note }))?,
        "Some links will not work for visitors",
    )?;
    let id = suggest(&ws, &agent, "notes_publish", publish)?;
    let listed = waiting(&ws)?;
    if listed[0]["wait_reason"] != json!("Some links will not work for visitors: Secret plan.") {
        return Err(format!("waits with {}", listed[0]["wait_reason"]));
    }
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    // A `confirm` that skipped nothing is not kept: accepting says what
    // stopped working since.
    let id = suggest(
        &ws,
        &agent,
        "notes_publish",
        json!({ "id": secret, "confirm": true }),
    )?;
    let listed = waiting(&ws)?;
    if !listed[0]["wait_reason"].is_null() || !listed[0]["arguments"]["confirm"].is_null() {
        return Err(format!("kept as {}", excerpt(&listed[0])));
    }
    ws.post(&format!("/ai/actions/{id}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    // Recipes links to Secret plan, which is published now.
    ws.put(&format!("/pages/{note}/publication"), json!({}))?
        .ok()?;
    let down = json!({ "id": secret, "confirm_takedown": true });
    suggest(&ws, &agent, "notes_unpublish", down)?;
    let listed = waiting(&ws)?;
    if listed[0]["wait_reason"] != json!("Other published notes link to this one: Recipes.") {
        return Err(format!("waits with {}", listed[0]["wait_reason"]));
    }
    Ok(())
}

pub(super) const CHANGES: &[&str] = &[
    "read:notes",
    "write:notes",
    "read:tasks",
    "write:tasks",
    "read:extensions",
    "write:extensions",
    "publish:notes",
];
/// `BURST` in the server's routes/ai/endpoint.rs.
pub(super) const BURST: usize = 20;

/// Whether `name` was made at once; a waiting one must answer as [`suggest`].
pub(super) fn direct(ws: &Workspace, token: &str, name: &str, args: Value) -> Result<bool, String> {
    let answer = call(ws, token, name, args)?;
    let got = answer.at("/result/structuredContent");
    match (answer.at("/result/isError"), got["status"].as_str()) {
        (Value::Bool(false), Some("waiting")) => Ok(false),
        (Value::Bool(false), _) if got["receipt_id"].is_string() => Ok(true),
        _ => Err(format!("{name} answered {}", excerpt(&answer.body))),
    }
}

pub(super) fn fill(ws: &Workspace, token: &str, calls: usize) -> Outcome {
    for n in 0..calls {
        // Its own title each time, or it would be a repeat.
        let title = format!("Filler {}", Uuid::new_v4());
        if !direct(ws, token, "tasks_create", json!({ "title": title }))? {
            return Err(format!("change {} waits", n + 1));
        }
    }
    Ok(())
}

/// The cards of changes in Needs you, each with the ids that it lists.
fn cards(ws: &Workspace) -> Result<Vec<Vec<Value>>, String> {
    let needs = ws.get("/needs")?;
    let items = needs.at("/items").as_array().cloned().unwrap_or_default();
    needs.same("/count", json!(items.len()))?;
    let ids = |item: &Value| {
        let actions = item["actions"].as_array().cloned().unwrap_or_default();
        actions.iter().map(|a| a["id"].clone()).collect()
    };
    Ok(items.iter().map(ids).collect())
}

/// Two tokens of one client share the limit and the card. Accepting the card
/// refuses only what was edited since, and what waits stays as the limit ends.
fn burst(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let tokens = [ws.scoped(CHANGES)?, ws.scoped(CHANGES)?];
    let mut tasks = Vec::new();
    for n in 0..3 {
        tasks.push(ws.create("/tasks", json!({ "title": format!("Chore {n}") }))?);
    }
    fill(&ws, &tokens[0], BURST - 1)?;
    fill(&ws, &tokens[1], 1)?;
    let mut ids = Vec::new();
    for (n, task) in tasks.iter().enumerate() {
        ids.push(suggest(
            &ws,
            &tokens[n % 2],
            "tasks_complete",
            json!({ "id": task }),
        )?);
    }
    let sent = tasks.iter().map(|id| ws.get(&format!("/tasks/{id}")));
    for task in sent {
        task?.same("/completed_at", Value::Null)?;
    }
    let listed = waiting(&ws)?;
    let card = listed[0]["burst_id"].clone();
    if !card.is_string() || listed.iter().any(|a| a["burst_id"] != card) {
        return Err(format!(
            "in cards of their own: {}",
            excerpt(&json!(listed))
        ));
    }
    if cards(&ws)? != [ids.iter().map(|id| json!(id)).collect::<Vec<_>>()] {
        return Err(format!("the cards are {:?}", cards(&ws)?));
    }
    // Put off and back as one.
    let snooze = format!(
        "/needs/snoozes/changes:{}",
        card.as_str().unwrap_or_default()
    );
    let day = chrono::Utc::now().date_naive() + chrono::TimeDelta::days(1);
    ws.put(&snooze, json!({ "back_on": day.to_string() }))?
        .ok()?;
    ws.get("/needs")?.same("/count", json!(0))?;
    ws.delete(&snooze)?.ok()?;

    ws.patch(
        &format!("/tasks/{}", tasks[1]),
        json!({ "title": "Chore 1b" }),
    )?
    .ok()?;
    let answers = decide_set(&ws, &ids, "accept", true)?;
    let statuses: Vec<i64> = answers.iter().map(|(status, _)| *status).collect();
    if statuses != [200, 409, 200] {
        return Err(format!("accepting answered {statuses:?}"));
    }
    let why = answers[1].1["error"].as_str().unwrap_or_default();
    if !why.starts_with("This record changed since") {
        return Err(format!("refused with {why:?}"));
    }
    if cards(&ws)? != [[json!(ids[1])]] {
        return Err(format!("then the cards are {:?}", cards(&ws)?));
    }
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    // Those the member accepted do not count.
    fill(&ws, &tokens[1], BURST)?;
    let next = suggest(
        &ws,
        &tokens[0],
        "tasks_create",
        json!({ "title": "One more" }),
    )?;
    if cards(&ws)? != [[json!(ids[1]), json!(next)]] {
        return Err(format!("at last the cards are {:?}", cards(&ws)?));
    }
    Ok(())
}

/// Calls of two tokens of one client that all arrive together.
fn burst_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let tokens = [ws.scoped(CHANGES)?, ws.scoped(CHANGES)?];
    let gate = std::sync::Barrier::new(2 * BURST);
    let made = std::thread::scope(|scope| {
        let (ws, tokens, gate) = (&ws, &tokens, &gate);
        let calls: Vec<_> = (0..2 * BURST)
            .map(|n| {
                scope.spawn(move || {
                    let args = json!({ "title": format!("Task {n}") });
                    gate.wait();
                    direct(ws, &tokens[n % 2], "tasks_create", args)
                })
            })
            .collect();
        let join = |call: std::thread::ScopedJoinHandle<_>| {
            call.join().unwrap_or_else(|_| Err("panicked".into()))
        };
        calls.into_iter().map(join).collect::<Result<Vec<_>, _>>()
    })?;
    let at_once = made.iter().filter(|direct| **direct).count();
    let tasks = ws.get("/tasks")?.pluck("", "id").len();
    let cards = cards(&ws)?;
    if (at_once, tasks) != (BURST, BURST) || cards.len() != 1 || cards[0].len() != BURST {
        return Err(format!(
            "{at_once} said to be made, {tasks} made, and {} cards wait",
            cards.len()
        ));
    }
    Ok(())
}

/// Requests to the REST API count but never wait. Reads, refusals and changes
/// of nothing don't count, nor do another client's or the member's own.
fn burst_counts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let other = ws.create_token(json!({ "name": "Other", "scopes": CHANGES }))?;
    let account = ws.account();
    let rest = |n: usize| {
        let sent = json!({ "title": format!("Sent {n}") });
        env.call(
            "POST",
            "/tasks",
            Some(&agent),
            Some(&account),
            Body::Json(&sent),
        )
    };
    let made = rest(0)?;
    made.status(201)?;
    let id = made.at("/id").clone();
    fill(&ws, &agent, BURST - 2)?;
    for _ in 0..3 {
        call(&ws, &agent, "tasks_list", json!({}))?;
        refusal(
            &call(&ws, &agent, "tasks_create", json!({ "title": " " }))?,
            "Title",
        )?;
        let same = json!({ "id": id, "title": "Sent 0" });
        if !direct(&ws, &agent, "tasks_update", same)? {
            return Err("a change of nothing waits".into());
        }
    }
    if !direct(
        &ws,
        &agent,
        "tasks_update",
        json!({ "id": id, "title": "Last" }),
    )? {
        return Err("change 20 waits".into());
    }
    suggest(
        &ws,
        &agent,
        "tasks_update",
        json!({ "id": id, "title": "Next" }),
    )?;
    rest(1)?.status(201)?;
    fill(&ws, &other, 1)?;
    for n in 0..=BURST {
        let title = format!("Mine {n}");
        if !direct(&ws, &ws.token, "tasks_create", json!({ "title": title }))? {
            return Err("the member's own change waits".into());
        }
    }
    // Signing a token out does not give its client a new start.
    env.exec(
        sqlx::query("DELETE FROM sessions WHERE token = $1")
            .bind(aquamarine_contract::token_digest(&agent)),
    )?;
    let again = ws.scoped(CHANGES)?;
    suggest(&ws, &again, "tasks_create", json!({ "title": "Again" }))?;
    // Nor does a token that it makes itself, under another name.
    let maker = ws.scoped(&[CHANGES, &["write:settings"]].concat())?;
    let sent = json!({ "name": "Someone else", "scopes": CHANGES });
    let child = env.call(
        "POST",
        "/settings/devices",
        Some(&maker),
        Some(&account),
        Body::Json(&sent),
    )?;
    child.status(201)?;
    let child = child.at("/token").as_str().unwrap_or_default();
    suggest(&ws, child, "tasks_create", json!({ "title": "By another" }))?;
    if cards(&ws)?.len() != 1 {
        return Err(format!("one client has {} cards", cards(&ws)?.len()));
    }
    // Nor does the web app's token, when a client opens the app's page.
    let full = ws.create_token(json!({ "name": "Full" }))?;
    fill(&ws, &full, BURST)?;
    let mut browser = super::signin::Browser::new(env);
    browser.bearer = Some(full);
    let opened = browser.get(&format!("/{account}/app"))?;
    let token = super::site::boot(&opened)?["token"].clone();
    let token = token.as_str().unwrap_or_default();
    let page = json!({ "title": "By the page" });
    suggest(&ws, token, "tasks_create", page).map(drop)
}

/// A call that finds a record as it asks for it is not a change.
fn burst_same_record(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let agent = ws.scoped(CHANGES)?;
    let name = "Ana Sample";
    direct(&ws, &agent, "people_add", json!({ "name": name }))?;
    let people = ws.get("/extensions/people/records/people")?;
    let id = people.pluck("", "id").first().cloned().ok_or("a person")?;
    for _ in 0..=BURST {
        let same = json!({ "id": id, "name": name });
        call(&ws, &agent, "people_update", same)?.same("/result/isError", json!(false))?;
    }
    fill(&ws, &agent, BURST - 1)?;
    suggest(
        &ws,
        &agent,
        "people_update",
        json!({ "id": id, "name": "Ana Example" }),
    )
    .map(drop)
}

/// Every tool that writes has the limit: a publication and an extension's
/// record wait too, and encrypted data, which can't wait, is refused.
fn burst_of_other_writes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let agent = ws.scoped(CHANGES)?;
    let note = ws.create("/pages", json!({ "title": "Plan", "body": "One." }))?;
    fill(&ws, &agent, BURST - 2)?;
    if !direct(&ws, &agent, "people_add", json!({ "name": "Lee" }))? {
        return Err("change 19 waits".into());
    }
    let published = || -> Result<bool, String> {
        let state = call(
            &ws,
            &ws.token,
            "notes_publication_get",
            json!({ "id": note }),
        )?;
        Ok(!state.at("/result/structuredContent/publication").is_null())
    };
    call(&ws, &agent, "notes_publish", json!({ "id": note }))?
        .same("/result/isError", json!(false))?;
    if !published()? {
        return Err("change 20 was not made".into());
    }
    suggest(&ws, &agent, "notes_unpublish", json!({ "id": note }))?;
    suggest(&ws, &agent, "people_add", json!({ "name": "Mo" }))?;
    let people = ws.get("/extensions/people/records/people")?;
    if !published()? || people.pluck("", "id").len() != 1 {
        return Err("a change over the limit was made".into());
    }
    super::keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    let secret = json!({ "title": "Secret", "body": "Secret" });
    refusal(
        &call(&ws, &agent, "notes_create", secret)?,
        "Try again in ten minutes",
    )?;
    match waiting(&ws)?.len() {
        2 => Ok(()),
        n => Err(format!("{n} changes wait")),
    }
}
