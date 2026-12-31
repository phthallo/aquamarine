//! What an agent asks its member for with `access_request`, and what a yes lets it do:
//! one project, always or for an hour, and nothing else on any way in.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, excerpt};
use serde_json::{Value, json};
use uuid::Uuid;

use super::agent_access::call;
use super::mcp::{post, rpc};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("agent-asks/tasks-of-one-project-only", tasks_only),
    case("agent-asks/notes-of-one-project-only", notes_only),
    case("agent-asks/every-other-way-in-refuses", other_ways),
    case("agent-asks/an-hour-ends", hour_ends),
    case("agent-asks/a-changed-project-ends-it", project_changes),
    case("agent-asks/what-the-card-said-is-what-counts", as_shown),
    case("agent-asks/only-the-member-in-the-app-answers", only_member),
    case("agent-asks/a-no-lasts", no_lasts),
    case("agent-asks/one-card-and-a-limit", one_card),
    case("agent-asks/a-suggestion-in-one-project-waits", suggests),
    case("agent-asks/deletes-only-the-named-events", deletes),
    case("agent-asks/the-calendar-without-deleting", calendar),
];

/// A token that reaches nothing which the cases look at.
fn agent(ws: &Workspace) -> Result<String, String> {
    ws.scoped(&["read:focus"])
}

fn asked(ws: &Workspace, token: &str, args: Value) -> Result<String, String> {
    let mut args = args;
    if args["reason"].is_null() {
        args["reason"] = json!("I fill in the rota.");
    }
    let answer = call(ws, token, "access_request", args)?;
    match answer.at("/result/structuredContent/status").as_str() {
        Some(status) => Ok(status.to_string()),
        None => Ok(text(&answer)),
    }
}

fn text(answer: &Resp) -> String {
    let text = answer.at("/result/content/0/text").as_str();
    text.unwrap_or_default().to_string()
}

fn waits(ws: &Workspace, token: &str, args: Value) -> Outcome {
    match asked(ws, token, args)?.as_str() {
        "waiting" => Ok(()),
        other => Err(format!("expected a request that waits, got {other:?}")),
    }
}

/// The cards for access in Needs you.
fn cards(ws: &Workspace) -> Result<Vec<Value>, String> {
    let needs = ws.get("/needs")?;
    needs.status(200)?;
    let items = needs.at("/items").as_array().cloned().unwrap_or_default();
    let cards = items.into_iter().filter(|item| item["kind"] == "access");
    Ok(cards.map(|item| item["access"].clone()).collect())
}

fn rows(card: &Value) -> Vec<Value> {
    let rows = card["requests"].as_array().into_iter().flatten();
    rows.map(
        |row| json!({ "id": row["id"], "version": row["version"], "said": row["project"]["name"] }),
    )
    .collect()
}

/// Answers all that waits, and the key of the answer.
fn answer(ws: &Workspace, how: &str) -> Result<String, String> {
    let key = Uuid::new_v4().to_string();
    for card in cards(ws)? {
        let sent = json!({ "rows": rows(&card), "answer": how, "key": key });
        ws.post("/agent_access/answer", sent)?.status(200)?;
    }
    Ok(key)
}

fn refused(answer: &Resp) -> Outcome {
    if answer.at("/result/isError") == &json!(true) {
        return Ok(());
    }
    Err(format!("expected a refusal, got {}", excerpt(&answer.body)))
}

fn done(answer: &Resp) -> Outcome {
    if answer.at("/result/isError") == &json!(false) {
        return Ok(());
    }
    Err(format!("expected an answer, got {}", excerpt(&answer.body)))
}

/// A call that the token has no access for: the 403 of a missing scope.
fn denied(ws: &Workspace, token: &str, name: &str, args: Value) -> Outcome {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": name, "arguments": args } });
    post(ws.env, Some(token), Some(&ws.account()), &body.to_string())?
        .status(403)
        .map_err(|e| format!("{name}: {e}"))
}

/// Fails when an answer has a word of what lies outside.
fn hides(what: &str, answer: &Resp, secrets: &[&str]) -> Outcome {
    let text = answer.body.to_string();
    match secrets.iter().find(|secret| text.contains(**secret)) {
        Some(secret) => Err(format!(
            "{what} answered {secret}: {}",
            excerpt(&answer.body)
        )),
        None => Ok(()),
    }
}

struct Place {
    sale: String,
    other: String,
    task: String,
    subtask: String,
    away: String,
    secret: String,
    loose: String,
}

fn place(ws: &Workspace) -> Result<Place, String> {
    let sale = ws.create("/projects", json!({ "name": "Bake sale" }))?;
    let other = ws.create("/projects", json!({ "name": "Driftwood Hack" }))?;
    let secret = ws.create(
        "/tasks",
        json!({ "title": "HIDDEN prizes", "project_id": other }),
    )?;
    let loose = ws.create("/tasks", json!({ "title": "HIDDEN dentist" }))?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Fill in the rota", "project_id": sale, "blocked_by": [secret] }),
    )?;
    let subtask = ws.create(
        "/tasks",
        json!({ "title": "Ask Theo", "parent_id": task, "project_id": sale }),
    )?;
    let away = ws.create(
        "/tasks",
        json!({ "title": "HIDDEN subtask", "parent_id": task, "project_id": other }),
    )?;
    Ok(Place {
        sale,
        other,
        task,
        subtask,
        away,
        secret,
        loose,
    })
}

const HIDDEN: &[&str] = &["HIDDEN"];

fn tasks_only(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let at = place(&ws)?;
    let listed = rpc(&ws, &token, "tools/list", json!({}))?;
    if !listed
        .pluck("/result/tools", "name")
        .contains(&json!("access_request"))
    {
        return Err("access_request isn't listed".into());
    }
    let ask = json!({ "area": "tasks", "level": "change", "project": "bake sale" });
    waits(&ws, &token, ask)?;
    // Asking opens nothing.
    denied(&ws, &token, "tasks_list", json!({}))?;
    denied(
        &ws,
        &token,
        "tasks_update",
        json!({ "id": at.task, "title": "x" }),
    )?;
    answer(&ws, "always")?;
    let ids = [&at.secret, &at.loose, &at.away, &at.other];
    let secrets: Vec<&str> = HIDDEN
        .iter()
        .copied()
        .chain(ids.map(String::as_str))
        .collect();

    let list = call(&ws, &token, "tasks_list", json!({ "assignee": "everyone" }))?;
    if list.pluck("/result/structuredContent/items", "id") != [json!(at.task)] {
        return Err(format!("tasks_list: {}", excerpt(&list.body)));
    }
    hides("tasks_list", &list, &secrets)?;
    let one = call(&ws, &token, "tasks_get", json!({ "id": at.task }))?;
    one.same("/result/structuredContent/title", json!("Fill in the rota"))?;
    if one.pluck("/result/structuredContent/subtasks", "id") != [json!(at.subtask)] {
        return Err(format!("tasks_get: {}", excerpt(&one.body)));
    }
    hides("tasks_get", &one, &secrets)?;
    let found = call(&ws, &token, "search", json!({ "query": "a" }))?;
    done(&found)?;
    hides("search", &found, &secrets)?;
    let names = call(
        &ws,
        &token,
        "tasks_list",
        json!({ "assignee": "Nobody here" }),
    )?;
    refused(&names)?;
    hides("tasks_list", &names, &["Kim"])?;
    for id in [&at.secret, &at.loose, &at.away] {
        let gone = call(&ws, &token, "tasks_get", json!({ "id": id }))?;
        refused(&gone)?;
        hides("tasks_get", &gone, HIDDEN)?;
        for (name, more) in [
            ("tasks_update", json!({ "title": "x" })),
            ("tasks_update", json!({ "project_id": at.sale })),
            ("tasks_complete", json!({})),
            ("tasks_reopen", json!({})),
        ] {
            let mut args = more.clone();
            args["id"] = json!(id);
            let no = call(&ws, &token, name, args)?;
            refused(&no).map_err(|e| format!("{name} {more}: {e}"))?;
            hides(name, &no, HIDDEN)?;
        }
    }
    // One that only waits for a task of the project would be in none.
    refused(&call(
        &ws,
        &token,
        "tasks_create",
        json!({ "title": "Nowhere", "blocked_by": [at.subtask] }),
    )?)?;
    // Out of the project, or a link to what is outside it.
    let note = ws.create("/pages", json!({ "title": "Diary" }))?;
    for more in [
        json!({ "project_id": at.other }),
        json!({ "parent_id": at.loose }),
        json!({ "blocked_by": [at.loose] }),
        json!({ "blocked_by": at.loose }),
        json!({ "page_id": note }),
        json!({ "record_refs": [format!("aquamarine/note-{note}")] }),
        json!({ "assignee": "Kim" }),
        json!({ "assignee": null }),
        json!({ "tags": ["new"] }),
        json!({ "status": "done" }),
    ] {
        let mut args = more.clone();
        args["id"] = json!(at.task);
        refused(&call(&ws, &token, "tasks_update", args)?).map_err(|e| format!("{more}: {e}"))?;
        let mut args = more.clone();
        args["title"] = json!("New");
        if more["status"].is_null() {
            refused(&call(&ws, &token, "tasks_create", args)?)
                .map_err(|e| format!("create {more}: {e}"))?;
        }
    }
    refused(&call(
        &ws,
        &token,
        "tasks_create",
        json!({ "title": "Nowhere" }),
    )?)?;
    // A subtask is in another project, and it waits for a task there.
    let no = call(&ws, &token, "tasks_complete", json!({ "id": at.task }))?;
    refused(&no)?;
    hides("tasks_complete", &no, HIDDEN)?;

    let made = call(
        &ws,
        &token,
        "tasks_create",
        json!({ "title": "Bring forks", "project_id": at.sale }),
    )?;
    done(&made)?;
    let id = made
        .at("/result/structuredContent/id")
        .as_str()
        .unwrap_or_default()
        .to_string();
    ws.get(&format!("/tasks/{id}"))?
        .same("/project_id", json!(at.sale))?;
    done(&call(
        &ws,
        &token,
        "tasks_update",
        json!({ "id": id, "due_on": "2027-01-15" }),
    )?)?;
    done(&call(&ws, &token, "tasks_complete", json!({ "id": id }))?)?;
    ws.get(&format!("/tasks/{id}"))?
        .same("/status", json!("done"))?;
    done(&call(
        &ws,
        &token,
        "tasks_update",
        json!({ "id": at.subtask, "title": "Ask Ana" }),
    )?)?;
    // Nothing outside is as much as touched.
    for (id, title) in [
        (&at.secret, "HIDDEN prizes"),
        (&at.loose, "HIDDEN dentist"),
        (&at.away, "HIDDEN subtask"),
    ] {
        let task = ws.get(&format!("/tasks/{id}"))?;
        task.same("/title", json!(title))?;
        if task.at("/status") == &json!("done") {
            return Err(format!("{title} was finished"));
        }
    }
    // One that a person moves in is in, and one that they move out is out.
    ws.patch(
        &format!("/tasks/{}", at.loose),
        json!({ "project_id": at.sale }),
    )?
    .ok()?;
    done(&call(&ws, &token, "tasks_get", json!({ "id": at.loose }))?)?;
    ws.patch(&format!("/tasks/{id}"), json!({ "project_id": at.other }))?
        .ok()?;
    refused(&call(&ws, &token, "tasks_get", json!({ "id": id }))?)?;
    refused(&call(
        &ws,
        &token,
        "tasks_update",
        json!({ "id": id, "title": "Mine" }),
    )?)
}

fn notes_only(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let root = ws.create(
        "/pages",
        json!({ "title": "Sale plan", "body": "See [[Diary]]." }),
    )?;
    let under = ws.create(
        "/pages",
        json!({ "title": "Allergies", "body": "Ana: nuts.", "parent_id": root }),
    )?;
    let diary = ws.create(
        "/pages",
        json!({ "title": "Diary", "body": "HIDDEN words." }),
    )?;
    let sale = ws.create("/projects", json!({ "name": "Bake sale", "page_id": root }))?;
    ws.create("/projects", json!({ "name": "Empty" }))?;
    // A note that a task of the project links isn't the project's.
    ws.create(
        "/tasks",
        json!({ "title": "Read", "project_id": sale, "page_id": diary }),
    )?;
    waits(
        &ws,
        &token,
        json!({ "area": "notes", "level": "read", "project": sale }),
    )?;
    answer(&ws, "always")?;
    let list = call(&ws, &token, "notes_list", json!({}))?;
    let mut ids = list.pluck("/result/structuredContent/items", "id");
    ids.sort_by_key(Value::to_string);
    let mut both = vec![json!(root), json!(under)];
    both.sort_by_key(Value::to_string);
    if ids != both {
        return Err(format!("notes_list: {}", excerpt(&list.body)));
    }
    let one = call(&ws, &token, "notes_get", json!({ "id": under }))?;
    one.same("/result/structuredContent/body", json!("Ana: nuts."))?;
    for args in [json!({ "query": "words" }), json!({ "query": "Diary" })] {
        let found = call(&ws, &token, "search", args)?;
        hides("search", &found, &[HIDDEN[0], &diary])?;
    }
    refused(&call(&ws, &token, "notes_get", json!({ "id": diary }))?)?;
    denied(
        &ws,
        &token,
        "notes_append",
        json!({ "id": under, "text": "x" }),
    )?;
    denied(&ws, &token, "tasks_list", json!({}))?;

    waits(
        &ws,
        &token,
        json!({ "area": "notes", "level": "change", "project": sale }),
    )?;
    answer(&ws, "always")?;
    done(&call(
        &ws,
        &token,
        "notes_append",
        json!({ "id": under, "text": "Theo: eggs." }),
    )?)?;
    let add = json!({ "title": "Prices", "body": "Cake 2.", "parent_id": root });
    done(&call(&ws, &token, "notes_create", add)?)?;
    for (name, args) in [
        ("notes_append", json!({ "id": diary, "text": "x" })),
        ("notes_append", json!({ "date": "today", "text": "x" })),
        ("notes_update", json!({ "id": diary, "title": "x" })),
        ("notes_update", json!({ "id": under, "parent_id": diary })),
        ("notes_create", json!({ "title": "Loose" })),
        (
            "notes_create",
            json!({ "title": "Loose", "parent_id": diary }),
        ),
    ] {
        let no = call(&ws, &token, name, args.clone())?;
        refused(&no).map_err(|e| format!("{name} {args}: {e}"))?;
        hides(name, &no, HIDDEN)?;
    }
    for name in [
        "notes_archive",
        "notes_move",
        "notes_add_card",
        "notes_publish",
    ] {
        denied(&ws, &token, name, json!({ "id": under }))?;
    }
    ws.get(&format!("/pages/{diary}"))?
        .same("/body", json!("HIDDEN words."))?;
    // Another note of the project isn't what the member allowed.
    ws.patch(&format!("/projects/{sale}"), json!({ "page_id": diary }))?
        .ok()?;
    denied(&ws, &token, "notes_get", json!({ "id": diary }))?;
    denied(&ws, &token, "notes_get", json!({ "id": under }))?;
    ws.patch(&format!("/projects/{sale}"), json!({ "page_id": root }))?
        .ok()?;
    // One archived above it takes it out.
    done(&call(&ws, &token, "notes_get", json!({ "id": under }))?)?;
    ws.post(&format!("/pages/{under}/archive"), json!({}))?
        .ok()?;
    refused(&call(&ws, &token, "notes_get", json!({ "id": under }))?)
}

/// REST, sync, export, resources, channels, attachments and new tokens know nothing of it.
fn other_ways(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = ws.scoped(&["read:focus", "write:settings"])?;
    let at = place(&ws)?;
    let note = ws.create("/pages", json!({ "title": "Plan", "body": "Words." }))?;
    ws.patch(
        &format!("/projects/{}", at.sale),
        json!({ "page_id": note }),
    )?
    .ok()?;
    ws.put(&format!("/channels/{}", at.sale), json!({ "on": true }))?;
    for area in ["tasks", "notes", "calendar"] {
        let mut args = json!({ "area": area, "level": "change" });
        if area != "calendar" {
            args["project"] = json!(at.sale);
        }
        waits(&ws, &token, args)?;
    }
    answer(&ws, "always")?;
    done(&call(&ws, &token, "tasks_get", json!({ "id": at.task }))?)?;
    let account = ws.account();
    let rest = |method: &str, path: &str, body: Value| {
        let body = if method == "GET" {
            Body::None
        } else {
            Body::Json(&body)
        };
        ws.env
            .call(method, path, Some(&token), Some(&account), body)
    };
    for path in [
        "/tasks".to_string(),
        format!("/tasks/{}", at.task),
        "/today".into(),
        "/pages".into(),
        format!("/pages/{note}"),
        "/calendar_events?from=2027-01-01&to=2027-01-31".into(),
        "/projects".into(),
        "/attachments".into(),
        "/export".into(),
        "/needs".into(),
        "/channels".into(),
        format!("/channels/{}/messages", at.sale),
        format!("/agent_access?project={}", at.sale),
    ] {
        let got = rest("GET", &path, Value::Null)?;
        if got.status < 400 {
            return Err(format!(
                "GET {path} answered {}: {}",
                got.status,
                excerpt(&got.body)
            ));
        }
    }
    // The change feed names records by their type only for who may read it.
    let feed = rest("GET", "/changes?since=0", Value::Null)?;
    hides("/changes", &feed, &[&at.task, &note])?;
    for (method, path, body) in [
        (
            "PATCH",
            format!("/tasks/{}", at.task),
            json!({ "title": "x" }),
        ),
        ("DELETE", format!("/tasks/{}", at.task), json!({})),
        (
            "POST",
            "/tasks".into(),
            json!({ "title": "x", "project_id": at.sale }),
        ),
        ("PATCH", format!("/pages/{note}"), json!({ "body": "x" })),
        ("POST", "/calendar_events".into(), json!({ "title": "x" })),
    ] {
        rest(method, &path, body)?
            .status(403)
            .map_err(|e| format!("{method} {path}: {e}"))?;
    }
    for name in [
        "channel_read",
        "channel_post",
        "channel_wait",
        "channel_ask",
        "tasks_claim",
        "today",
        "projects_list",
        "projects_update",
        "meetings_tasks",
        "events_delete",
        "reports_time",
    ] {
        denied(&ws, &token, name, json!({}))?;
    }
    for uri in [format!("tasks/{}", at.task), format!("notes/{note}")] {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/read",
            "params": { "uri": format!("aquamarine://{uri}") } });
        post(ws.env, Some(&token), Some(&account), &body.to_string())?.status(403)?;
    }
    let log = call(&ws, &token, "activity_list", json!({}))?;
    hides("activity_list", &log, &["HIDDEN", "rota", "Words"])?;
    // A token that it makes has none of it, and can't ask in its place.
    rest(
        "POST",
        "/settings/devices",
        json!({ "name": "Child", "scopes": ["write:tasks"] }),
    )?
    .status(403)?;
    let child = rest(
        "POST",
        "/settings/devices",
        json!({ "name": "Child", "scopes": ["read:focus"] }),
    )?;
    let child = child.at("/token").as_str().ok_or("no token")?.to_string();
    denied(&ws, &child, "tasks_get", json!({ "id": at.task }))?;
    let ask = json!({ "area": "tasks", "level": "change", "project": at.other });
    if asked(&ws, &child, ask)? == "waiting" {
        return Err("a token that an agent made could ask".into());
    }
    // Nor does it follow the token into another workspace of the member.
    let second = ws.env.account("Second", ws.user_id)?;
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "tasks_get", "arguments": { "id": at.task } } });
    post(
        ws.env,
        Some(&token),
        Some(&second.to_string()),
        &body.to_string(),
    )?
    .status(403)
}

fn sql(ws: &Workspace, text: &str) -> Outcome {
    let changed = ws.env.exec(sqlx::query(text).bind(ws.account_id))?;
    if changed == 0 {
        Err(format!("{text}: changed nothing"))
    } else {
        Ok(())
    }
}

fn encrypt(ws: &Workspace, collection: &str) -> Outcome {
    let sealed = json!({ collection: 1 });
    ws.env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, \
             declaration, encrypted_collections, created_at, updated_at) \
             VALUES ($1, 'aquamarine', 'Aquamarine', '1', '{}', $2, now(), now())",
        )
        .bind(ws.account_id)
        .bind(sealed),
    )?;
    Ok(())
}

fn hour_ends(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let at = place(&ws)?;
    let read = json!({ "area": "tasks", "level": "read", "project": at.sale });
    waits(&ws, &token, read)?;
    answer(&ws, "always")?;
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "change", "project": at.sale }),
    )?;
    answer(&ws, "hour")?;
    let rename = |title: &str| json!({ "id": at.task, "title": title });
    done(&call(
        &ws,
        &token,
        "tasks_update",
        rename("Within the hour"),
    )?)?;
    let left: f64 = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT extract(epoch FROM until - now() AT TIME ZONE 'UTC')::float8 \
             FROM agent_access WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if !(3500.0..=3600.0).contains(&left) {
        return Err(format!("the hour has {left} seconds left"));
    }
    sql(
        &ws,
        "UPDATE agent_access SET until = now() AT TIME ZONE 'UTC' - interval '1 second' \
         WHERE account_id = $1",
    )?;
    // What was always allowed goes on.
    denied(&ws, &token, "tasks_update", rename("After it"))?;
    done(&call(&ws, &token, "tasks_get", json!({ "id": at.task }))?)?;
    ws.get(&format!("/tasks/{}", at.task))?
        .same("/title", json!("Within the hour"))?;
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "change", "project": at.sale }),
    )?;
    // A request that nobody answered in a week waits no more.
    sql(
        &ws,
        "UPDATE agent_access SET asked_at = asked_at - interval '8 days' WHERE account_id = $1",
    )?;
    match cards(&ws)?.len() {
        0 => Ok(()),
        n => Err(format!("{n} cards after a week")),
    }
}

fn project_changes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let at = place(&ws)?;
    let get = json!({ "id": at.task });
    let ask = json!({ "area": "tasks", "level": "change", "project": at.sale });
    waits(&ws, &token, ask.clone())?;
    answer(&ws, "always")?;
    let project = format!("/projects/{}", at.sale);
    // The same project under another name is the one that the member allowed.
    ws.patch(&project, json!({ "name": "Cake sale" }))?.ok()?;
    done(&call(&ws, &token, "tasks_get", get.clone())?)?;
    ws.post(&format!("{project}/archive"), json!({}))?.ok()?;
    denied(&ws, &token, "tasks_get", get.clone())?;
    ws.post(&format!("{project}/restore"), json!({}))?.ok()?;
    done(&call(&ws, &token, "tasks_get", get.clone())?)?;
    // A project of its name that is made later is another one.
    let later = ws.create("/projects", json!({ "name": "Bake sale" }))?;
    let new = ws.create("/tasks", json!({ "title": "Later", "project_id": later }))?;
    refused(&call(&ws, &token, "tasks_get", json!({ "id": new }))?)?;
    ws.delete(&project)?.ok()?;
    denied(&ws, &token, "tasks_get", get)?;

    // A member who left and comes back hasn't allowed anything.
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "read", "project": later }),
    )?;
    answer(&ws, "always")?;
    done(&call(&ws, &token, "tasks_get", json!({ "id": new }))?)?;
    ws.env
        .exec(sqlx::query("DELETE FROM memberships WHERE account_id = $1").bind(ws.account_id))?;
    ws.env.member(ws.account_id, ws.user_id, 2)?;
    denied(&ws, &token, "tasks_get", json!({ "id": new }))?;

    // Nor does it outlast notes that become encrypted.
    let note = ws.create("/pages", json!({ "title": "Plan" }))?;
    ws.patch(&format!("/projects/{later}"), json!({ "page_id": note }))?
        .ok()?;
    let notes = json!({ "area": "notes", "level": "read", "project": later });
    waits(&ws, &token, notes.clone())?;
    answer(&ws, "always")?;
    done(&call(&ws, &token, "notes_get", json!({ "id": note }))?)?;
    encrypt(&ws, "pages")?;
    denied(&ws, &token, "notes_get", json!({ "id": note }))?;
    let second = ws.scoped(&["read:focus", "read:projects"])?;
    if !asked(&ws, &second, notes)?.contains("end-to-end encrypted") {
        return Err("encrypted notes could be asked for".into());
    }
    Ok(())
}

fn as_shown(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let at = place(&ws)?;
    let ask = json!({ "area": "tasks", "level": "read", "project": at.sale });
    waits(&ws, &token, ask.clone())?;
    // What waits stays as it was asked, whatever is asked meanwhile.
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "change", "project": at.sale, "reason": "Other words." }),
    )?;
    let card = cards(&ws)?.remove(0);
    let request = &card["requests"][0];
    if request["level"] != "read" || request["reason"] != "I fill in the rota." {
        return Err(format!("the card changed: {}", excerpt(&card)));
    }
    let send = |rows: Vec<Value>, how: &str, key: &str| {
        ws.post(
            "/agent_access/answer",
            json!({ "rows": rows, "answer": how, "key": key }),
        )
    };
    let shown = rows(&card);
    ws.patch(
        &format!("/projects/{}", at.sale),
        json!({ "name": "Cake sale" }),
    )?
    .ok()?;
    send(shown.clone(), "always", &Uuid::new_v4().to_string())?.status(409)?;
    denied(&ws, &token, "tasks_get", json!({ "id": at.task }))?;
    let shown = rows(&cards(&ws)?.remove(0));
    // Two devices at once: one answer stands, and it is the one that was told so.
    let (yes, no) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    let (first, second) = std::thread::scope(|scope| {
        let first = scope.spawn(|| send(shown.clone(), "always", &yes));
        let second = scope.spawn(|| send(shown.clone(), "no", &no));
        (first.join(), second.join())
    });
    let panicked = |_| "a request panicked".to_string();
    let (first, second) = (first.map_err(panicked)??, second.map_err(panicked)??);
    let mut both = [first.status, second.status];
    both.sort_unstable();
    if both != [200, 409] {
        return Err(format!("two answers at once: {both:?}"));
    }
    if first.status == 200 {
        done(&call(&ws, &token, "tasks_get", json!({ "id": at.task }))?)?;
        // Sent again, it answers the same and changes nothing.
        send(shown, "always", &yes)?.status(200)?;
    } else {
        denied(&ws, &token, "tasks_get", json!({ "id": at.task }))?;
        send(shown, "no", &no)?.status(200)?;
    }
    let key = if first.status == 200 { yes } else { no };
    ws.post("/agent_access/undo", json!({ "key": key }))?
        .status(204)?;
    denied(&ws, &token, "tasks_get", json!({ "id": at.task }))?;
    ws.post("/agent_access/undo", json!({ "key": key }))?
        .status(409)?;
    match cards(&ws)?.len() {
        1 => Ok(()),
        n => Err(format!("{n} cards after Undo")),
    }
}

fn only_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let at = place(&ws)?;
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "change", "project": at.sale }),
    )?;
    let card = cards(&ws)?.remove(0);
    let sent = json!({ "rows": rows(&card), "answer": "always", "key": Uuid::new_v4() });
    let account = ws.account();
    let full = ws.env.session(ws.identity_id, None, Some(ws.account_id))?;
    let scopes = [
        "read:settings",
        "write:settings",
        "read:tasks",
        "write:tasks",
    ];
    let scoped = ws.scoped(&scopes)?;
    let (_, theo, _, theirs) = ws.env.identity("theo", Some("Theo"))?;
    ws.env.member(ws.account_id, theo.expect("a user"), 1)?;
    let as_who = |token: &str, method: &str, path: &str, body: &Value| {
        let body = if method == "GET" {
            Body::None
        } else {
            Body::Json(body)
        };
        ws.env.call(method, path, Some(token), Some(&account), body)
    };
    for agents in [&token, &full, &scoped] {
        as_who(agents, "POST", "/agent_access/answer", &sent)?.status(403)?;
    }
    // Another member sees whose it is, and can't answer.
    let seen = as_who(
        &theirs,
        "GET",
        &format!("/agent_access?project={}", at.sale),
        &Value::Null,
    )?;
    seen.same("/waiting/0/member", json!("Kim"))?;
    seen.same("/waiting/0/user_id", json!(ws.user_id))?;
    as_who(&theirs, "POST", "/agent_access/answer", &sent)?.status(409)?;
    as_who(&theirs, "GET", "/needs", &Value::Null)?.same("/count", json!(0))?;
    denied(&ws, &token, "tasks_get", json!({ "id": at.task }))?;
    ws.post("/agent_access/answer", sent.clone())?.status(200)?;
    done(&call(&ws, &token, "tasks_get", json!({ "id": at.task }))?)?;
    let id = card["requests"][0]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let undo = json!({ "key": sent["key"] });
    for (who, status) in [(&full, 403), (&scoped, 403), (&theirs, 409)] {
        as_who(who, "POST", "/agent_access/undo", &undo)?.status(status)?;
        let end = format!("/agent_access/{id}?part=always&key={}", Uuid::new_v4());
        as_who(who, "DELETE", &end, &json!({}))?.status(status)?;
    }
    // Signing the agent out takes it all along.
    let device: Uuid = ws.env.scalar(
        sqlx::query_scalar("SELECT session_id FROM agent_access WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    ws.delete(&format!("/settings/devices/{device}"))?.ok()?;
    let left: i64 = ws.env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM agent_access WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if left == 0 {
        Ok(())
    } else {
        Err(format!("{left} rows of a token that is gone"))
    }
}

/// The rows of the token in Settings.
fn settings(ws: &Workspace) -> Result<Vec<Value>, String> {
    let devices = ws.get("/settings/devices")?;
    let all = devices.body.as_array().cloned().unwrap_or_default();
    Ok(all
        .iter()
        .filter_map(|d| d["allowed"].as_array())
        .flatten()
        .cloned()
        .collect())
}

fn no_lasts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let at = place(&ws)?;
    let ask = json!({ "area": "tasks", "level": "change", "project": at.sale });
    waits(&ws, &token, ask.clone())?;
    answer(&ws, "no")?;
    for level in ["change", "read"] {
        let again = json!({ "area": "tasks", "level": level, "project": at.sale });
        if !asked(&ws, &token, again)?.contains("said no") {
            return Err(format!("it could ask to {level} after a no"));
        }
    }
    if !cards(&ws)?.is_empty() {
        return Err("a card after a no".into());
    }
    let row = settings(&ws)?.pop().ok_or("Settings has no row")?;
    if row["refused_at"].is_null() || !row["level"].is_null() {
        return Err(format!("Settings: {}", excerpt(&row)));
    }
    let id = row["id"].as_str().unwrap_or_default().to_string();
    let end = |part: &str| {
        ws.delete(&format!(
            "/agent_access/{id}?part={part}&key={}",
            Uuid::new_v4()
        ))
    };
    end("no")?.status(204)?;
    waits(&ws, &token, ask)?;
    let key = answer(&ws, "always")?;
    // Told once, after any call.
    let heard = call(
        &ws,
        &token,
        "access_request",
        json!({ "area": "calendar", "level": "read", "reason": "x" }),
    )?;
    let line = heard
        .at("/result/content/1/text")
        .as_str()
        .unwrap_or_default();
    if !line.contains("allowed your request") || !line.contains(&at.sale) {
        return Err(format!("the agent heard {line:?}"));
    }
    done(&call(&ws, &token, "tasks_get", json!({ "id": at.task }))?)?;
    ws.patch(
        &format!("/agent_access/{id}"),
        json!({ "level": "read", "key": Uuid::new_v4() }),
    )?
    .status(204)?;
    denied(
        &ws,
        &token,
        "tasks_update",
        json!({ "id": at.task, "title": "x" }),
    )?;
    // The answer's Undo is of an answer that was changed since.
    ws.post("/agent_access/undo", json!({ "key": key }))?
        .status(409)?;
    end("always")?.status(204)?;
    denied(&ws, &token, "tasks_get", json!({ "id": at.task }))?;
    end("always")?.status(409)
}

fn one_card(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let mut first = String::new();
    for n in 0..9 {
        let id = ws.create("/projects", json!({ "name": format!("Project {n}") }))?;
        let ask = json!({ "area": "tasks", "level": "change", "project": id });
        for _ in 0..2 {
            let status = asked(&ws, &token, ask.clone())?;
            if (n < 8) != (status == "waiting") {
                return Err(format!("request {n}: {status}"));
            }
        }
        if n == 0 {
            first = id;
        }
    }
    let all = cards(&ws)?;
    if all.len() != 1 || rows(&all[0]).len() != 8 {
        return Err(format!("{} cards: {}", all.len(), excerpt(&json!(all))));
    }
    ws.get("/needs")?.same("/count", json!(1))?;
    let key = format!("access:{}", all[0]["id"].as_str().unwrap_or_default());
    let tomorrow = (chrono::Utc::now() + chrono::Duration::days(1))
        .date_naive()
        .to_string();
    ws.put(
        &format!("/needs/snoozes/{key}"),
        json!({ "back_on": tomorrow }),
    )?
    .status(204)?;
    ws.get("/needs")?.same("/count", json!(0))?;
    // Asked again, it stays put off.
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "change", "project": first }),
    )?;
    ws.get("/needs")?.same("/count", json!(0))?;
    // A token that can't read projects isn't told which there are.
    let there = call(
        &ws,
        &token,
        "access_request",
        json!({ "area": "tasks", "level": "change", "project": "No such", "reason": "x" }),
    )?;
    let other = agent(&ws)?;
    let real = call(
        &ws,
        &other,
        "access_request",
        json!({ "area": "tasks", "level": "change", "project": "Project 1", "reason": "x" }),
    )?;
    if text(&there) != text(&real) {
        return Err(format!("{} differs from {}", text(&there), text(&real)));
    }
    for args in [
        json!({ "area": "tasks", "level": "change", "reason": "x" }),
        json!({ "area": "settings", "level": "change", "reason": "x" }),
        json!({ "area": "tasks", "level": "change", "project": first, "reason": " " }),
        json!({ "area": "tasks", "level": "delete", "items": [first], "reason": "x" }),
    ] {
        refused(&call(&ws, &other, "access_request", args)?)?;
    }
    Ok(())
}

fn suggests(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // It may suggest everywhere, and change one project.
    let token = ws.scoped(&["read:tasks", "suggest:tasks"])?;
    let narrow = agent(&ws)?;
    let at = place(&ws)?;
    waits(
        &ws,
        &narrow,
        json!({ "area": "tasks", "level": "suggest", "project": at.sale }),
    )?;
    answer(&ws, "always")?;
    waits(
        &ws,
        &token,
        json!({ "area": "tasks", "level": "change", "project": at.sale }),
    )?;
    answer(&ws, "always")?;
    let status = "/result/structuredContent/status";
    let update = |token: &str, id: &str, title: &str| {
        call(
            &ws,
            token,
            "tasks_update",
            json!({ "id": id, "title": title }),
        )
    };
    update(&narrow, &at.task, "Suggested")?.same(status, json!("waiting"))?;
    refused(&update(&narrow, &at.loose, "Suggested")?)?;
    update(&token, &at.loose, "Suggested")?.same(status, json!("waiting"))?;
    done(&update(&token, &at.task, "Changed")?)?;
    ws.get(&format!("/tasks/{}", at.task))?
        .same("/title", json!("Changed"))?;
    ws.get(&format!("/tasks/{}", at.loose))?
        .same("/title", json!("HIDDEN dentist"))?;
    // It isn't told that a task of this title is open elsewhere.
    let twin = json!({ "title": "HIDDEN dentist", "project_id": at.sale });
    call(&ws, &narrow, "tasks_create", twin)?.same(status, json!("waiting"))
}

fn event(ws: &Workspace, title: &str, day: &str) -> Result<String, String> {
    ws.create(
        "/calendar_events",
        json!({ "title": title, "starts_at": format!("2027-01-{day}T14:00:00Z"), "ends_at": format!("2027-01-{day}T15:00:00Z") }),
    )
}

fn deletes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = ws.scoped(&["read:calendar"])?;
    let tasting = event(&ws, "Tasting afternoon", "09")?;
    let setup = event(&ws, "Bake sale set-up", "15")?;
    let other = event(&ws, "Dentist", "16")?;
    let ask = |ids: &[&String]| json!({ "area": "calendar", "level": "delete", "items": ids });
    waits(&ws, &token, ask(&[&tasting, &setup]))?;
    denied(&ws, &token, "events_delete", json!({ "id": tasting }))?;
    let there = |id: &String| -> Result<bool, String> {
        Ok(ws.get(&format!("/calendar_events/{id}"))?.status == 200)
    };
    let send = |how: &str, items: &[&String]| -> Result<(Resp, String), String> {
        let key = Uuid::new_v4().to_string();
        let card = cards(&ws)?.pop().ok_or("no card")?;
        let sent = json!({ "rows": rows(&card), "answer": how, "key": key, "items": items });
        Ok((ws.post("/agent_access/answer", sent)?, key))
    };
    // Only what the card names, and only as it named it.
    send("delete", &[&other])?.0.status(400)?;
    send("always", &[])?.0.status(409)?;
    ws.patch(
        &format!("/calendar_events/{tasting}"),
        json!({ "title": "Tasting evening" }),
    )?
    .ok()?;
    send("delete", &[&tasting])?.0.status(409)?;
    if !there(&tasting)? {
        return Err("an event that changed was deleted".into());
    }
    let (deleted, key) = send("delete", &[&tasting])?;
    deleted.status(200)?;
    if there(&tasting)? || !there(&setup)? || !there(&other)? {
        return Err("not only the ticked event was deleted".into());
    }
    // The yes was for that, and the one it kept can't be asked for again.
    denied(&ws, &token, "events_delete", json!({ "id": setup }))?;
    if !asked(&ws, &token, ask(&[&setup]))?.contains("said no") {
        return Err("it could ask again for what was kept".into());
    }
    ws.post("/agent_access/undo", json!({ "key": key }))?
        .status(204)?;
    let back: i64 = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM calendar_events WHERE account_id = $1 \
             AND title = 'Tasting evening'",
        )
        .bind(ws.account_id),
    )?;
    if back != 1 {
        return Err("Undo didn't bring it back".into());
    }
    let card = cards(&ws)?.pop().ok_or("no card after Undo")?;
    if card["requests"][0]["items"].as_array().map(Vec::len) != Some(2) {
        return Err(format!("the card after Undo: {}", excerpt(&card)));
    }
    send("keep", &[])?.0.status(200)?;
    if !there(&setup)? {
        return Err("a kept event is gone".into());
    }
    Ok(())
}

fn calendar(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = agent(&ws)?;
    let id = event(&ws, "Tasting afternoon", "09")?;
    let task = ws.create("/tasks", json!({ "title": "Linked" }))?;
    let tied = ws.create(
        "/calendar_events",
        json!({ "title": "Work", "starts_at": "2027-01-10T14:00:00Z", "ends_at": "2027-01-10T15:00:00Z", "record_refs": [format!("aquamarine/task-{task}")] }),
    )?;
    waits(
        &ws,
        &token,
        json!({ "area": "calendar", "level": "change" }),
    )?;
    answer(&ws, "hour")?;
    let listed = call(
        &ws,
        &token,
        "events_list",
        json!({ "from": "2027-01-01", "to": "2027-01-31" }),
    )?;
    done(&listed)?;
    hides("events_list", &listed, &[&task])?;
    done(&call(
        &ws,
        &token,
        "events_update",
        json!({ "id": id, "location": "Hall" }),
    )?)?;
    done(&call(
        &ws,
        &token,
        "events_update",
        json!({ "id": tied, "location": "Hall" }),
    )?)?;
    for more in [
        json!({ "excluded_dates": ["2027-01-09"] }),
        json!({ "recurrence": "FREQ=DAILY;COUNT=1" }),
        json!({ "record_refs": [] }),
    ] {
        let mut args = more.clone();
        args["id"] = json!(id);
        refused(&call(&ws, &token, "events_update", args)?).map_err(|e| format!("{more}: {e}"))?;
    }
    denied(&ws, &token, "events_delete", json!({ "id": id }))?;
    denied(&ws, &token, "tasks_list", json!({}))
}
