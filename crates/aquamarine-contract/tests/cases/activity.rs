//! /activity and /needs (`src/routes/activity.rs`, `src/routes/needs.rs`).
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("activity/writes-are-receipts-newest-first", receipts),
    case("activity/pages-by-cursor", pages),
    case("activity/ai-changes-carry-their-actions", ai_changes),
    case("activity/filters-by-writer-and-record", filters),
    case("activity/scoped-token-sees-what-it-reads", scoped),
    case("needs/proposals-and-questions", needs),
    case("activity/mcp-writes-answer-their-receipt", mcp_receipts),
    case("activity/extension-records-are-named", extension_records),
    case("activity/writes-for-an-extension", writes_for_extension),
];

/// A write the app makes for an extension's code through the member's own
/// session names the extension; an extension's token can't claim another.
fn writes_for_extension(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let bearer = format!("Bearer {}", ws.token);
    let account = ws.account();
    let body = json!({ "title": "Renews: Music", "starts_at": "2026-12-24T09:00:00+11:00", "ends_at": "2026-12-24T09:30:00+11:00" }).to_string();
    let made = env.call_out(
        "POST",
        "/api/v1/calendar_events",
        &[
            ("Authorization", &bearer),
            ("X-Aquamarine-Account", &account),
            ("Content-Type", "application/json"),
            ("X-Aquamarine-Extension", "subscriptions"),
        ],
        Some(body.as_bytes()),
    )?;
    made.status(201)?;
    let id = aquamarine_contract::id_of(&made.body)?;
    let resp = ws.get(&format!(
        "/activity?record_type=CalendarEvent&record_id={id}"
    ))?;
    resp.same("/receipts/0/writer/kind", json!("extension"))?;
    resp.same("/receipts/0/writer/name", json!("subscriptions"))?;
    resp.same("/receipts/0/writer/extension_id", json!("subscriptions"))?;
    // Without the header the same session, sending its client kind as the
    // app does, is the member.
    let lunch = json!({ "title": "Lunch", "starts_at": "2026-12-24T12:00:00+11:00", "ends_at": "2026-12-24T13:00:00+11:00" }).to_string();
    let own = env.call_out(
        "POST",
        "/api/v1/calendar_events",
        &[
            ("Authorization", &bearer),
            ("X-Aquamarine-Account", &account),
            ("Content-Type", "application/json"),
            ("X-Aquamarine-Client", "web"),
        ],
        Some(lunch.as_bytes()),
    )?;
    own.status(201)?;
    let own = aquamarine_contract::id_of(&own.body)?;
    ws.get(&format!(
        "/activity?record_type=CalendarEvent&record_id={own}"
    ))?
    .same("/receipts/0/writer/kind", json!("you"))?;
    // Each is listed under its own writer chip.
    let listed = |writer: &str| -> Result<Vec<String>, String> {
        let body = ws.get(&format!("/activity?writer={writer}"))?.body;
        Ok(body["receipts"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|r| r["items"].as_array().cloned().unwrap_or_default())
            .filter_map(|i| i["record_id"].as_str().map(str::to_string))
            .collect())
    };
    let extensions = listed("extensions")?;
    let you = listed("you")?;
    if !extensions.contains(&id) || extensions.contains(&own) {
        return Err(format!("writer=extensions listed {extensions:?}"));
    }
    if !you.contains(&own) || you.contains(&id) {
        return Err(format!("writer=you listed {you:?}"));
    }
    Ok(())
}

/// An extension record held in plain is named by its `name`, though the
/// server keeps its data encrypted at rest.
fn extension_records(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let id = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Sam Okafor" } }),
    )?;
    let resp = ws.get(&format!(
        "/activity?record_type=ExtensionRecord&record_id={id}"
    ))?;
    resp.same("/receipts/0/items/0/title", json!("Sam Okafor"))?;
    resp.same("/receipts/0/items/0/collection", json!("people"))?;
    if resp.body["receipts"][0]["items"][0].get("sealed").is_some() {
        return Err(format!("marked sealed: {}", resp.body));
    }
    Ok(())
}

/// An MCP write answers the id of its receipt, which `activity_list` and
/// `aquamarine://activity` list with the change.
fn mcp_receipts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = super::mcp::rpc(
        &ws,
        &ws.token,
        "tools/call",
        json!({ "name": "tasks_create", "arguments": { "title": "Book the venue" } }),
    )?;
    made.same("/result/isError", json!(false))?;
    let receipt = made
        .at("/result/structuredContent/receipt_id")
        .as_str()
        .ok_or("no receipt_id")?
        .to_string();
    let listed = super::mcp::rpc(
        &ws,
        &ws.token,
        "tools/call",
        json!({ "name": "activity_list", "arguments": { "writer": "clients" } }),
    )?;
    listed.same("/result/structuredContent/receipts/0/id", json!(receipt))?;
    listed.same(
        "/result/structuredContent/receipts/0/writer/kind",
        json!("mcp"),
    )?;
    listed.same(
        "/result/structuredContent/receipts/0/actions/0/summary",
        json!("Create task “Book the venue”"),
    )?;
    let read = super::mcp::rpc(
        &ws,
        &ws.token,
        "resources/read",
        json!({ "uri": "aquamarine://activity" }),
    )?;
    let text = read
        .at("/result/contents/0/text")
        .as_str()
        .unwrap_or_default();
    let page: Value = serde_json::from_str(text).map_err(|e| format!("resource text: {e}"))?;
    if page["receipts"][0]["id"] != json!(receipt) {
        return Err(format!(
            "the resource's first receipt is {}",
            page["receipts"][0]["id"]
        ));
    }
    Ok(())
}

fn kinds(resp: &aquamarine_contract::Resp) -> Vec<Value> {
    resp.at("/receipts")
        .as_array()
        .map(|list| list.iter().map(|r| r["writer"]["kind"].clone()).collect())
        .unwrap_or_default()
}

fn titles(resp: &aquamarine_contract::Resp) -> Vec<Value> {
    resp.at("/receipts")
        .as_array()
        .map(|list| {
            list.iter()
                .map(|r| r["items"][0]["title"].clone())
                .collect()
        })
        .unwrap_or_default()
}

fn task(ws: &Workspace, title: &str) -> Result<String, String> {
    ws.create("/tasks", json!({ "title": title }))
}

/// A run of the app's AI with one change of `status` that made `title`.
fn ai_change(ws: &Workspace, title: &str, status: &str) -> Result<(Uuid, Uuid), String> {
    let run = Uuid::new_v4();
    ws.env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, status, created_at, updated_at) VALUES ($1, $2, $3, $1, 'Plan', 'OK', 'done', now(), now())")
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id),
    )?;
    let action = ws.env.insert(
        sqlx::query("INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, status, applied_at, created_at, updated_at) VALUES ($1, $2, $3, 'tasks_create', $4, $5, $6, CASE WHEN $6 = 'applied' THEN now() END, now(), now()) RETURNING id")
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(json!({ "title": title }))
            .bind(format!("Create task {title}"))
            .bind(status.to_string()),
    )?;
    Ok((run, action))
}

fn receipts(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let first = task(&ws, "Venue walkthrough")?;
    task(&ws, "Order lanyards")?;
    let resp = ws.get("/activity")?;
    resp.ok()?;
    if titles(&resp) != vec![json!("Order lanyards"), json!("Venue walkthrough")] {
        return Err(format!("titles: {:?}", titles(&resp)));
    }
    resp.same("/receipts/1/writer/kind", json!("you"))?;
    resp.same("/receipts/1/writer/name", json!("Kim"))?;
    resp.same("/receipts/1/items/0/record_type", json!("Task"))?;
    resp.same("/receipts/1/items/0/record_id", json!(first))?;
    resp.same("/receipts/1/items/0/action", json!("created"))?;
    resp.same("/receipts/1/items/0/present", json!(true))?;
    resp.same("/next", Value::Null)?;
    // A deleted record's receipts stay, and say it is gone.
    ws.delete(&format!("/tasks/{first}"))?.status(204)?;
    let after = ws.get(&format!("/activity?record_type=Task&record_id={first}"))?;
    after.same("/receipts/0/items/0/action", json!("deleted"))?;
    after.same("/receipts/0/items/0/present", json!(false))?;
    after.same("/receipts/1/items/0/action", json!("created"))?;
    Ok(())
}

fn pages(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for title in ["One", "Two", "Three"] {
        task(&ws, title)?;
    }
    let first = ws.get("/activity?limit=2")?;
    if titles(&first) != vec![json!("Three"), json!("Two")] {
        return Err(format!("first page: {:?}", titles(&first)));
    }
    let next = first
        .at("/next")
        .as_str()
        .ok_or("no next cursor")?
        .to_string();
    let second = ws.get(&format!("/activity?limit=2&after={next}"))?;
    if titles(&second) != vec![json!("One")] {
        return Err(format!("second page: {:?}", titles(&second)));
    }
    second.same("/next", Value::Null)?;
    ws.get("/activity?after=nonsense")?
        .refused(400, "after is not a cursor this route gave")?;
    ws.get("/activity?limit=0")?
        .refused(400, "limit must be a number from 1")?;
    Ok(())
}

fn ai_changes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, applied) = ai_change(&ws, "Ask Prof. Lee", "applied")?;
    ai_change(&ws, "Still waiting", "proposed")?;
    let resp = ws.get("/activity?writer=ai")?;
    resp.ok()?;
    if kinds(&resp) != vec![json!("ai")] {
        return Err(format!("writers: {:?}", kinds(&resp)));
    }
    resp.same("/receipts/0/actions/0/id", json!(applied.to_string()))?;
    resp.same("/receipts/0/actions/0/status", json!("applied"))?;
    resp.same("/receipts/0/count", json!(1))?;
    // Another member's AI changes are theirs.
    let (_, lee_user, _, lee) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee_user.ok_or("no user")?, 0)?;
    let theirs = env.call(
        "GET",
        "/activity?writer=ai",
        Some(&lee),
        Some(&ws.account()),
        Body::None,
    )?;
    theirs.same("/receipts", json!([]))?;
    Ok(())
}

fn filters(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mine = task(&ws, "Mine")?;
    task(&ws, "Other")?;
    ai_change(&ws, "From the AI", "applied")?;
    let you = ws.get("/activity?writer=you")?;
    if kinds(&you) != vec![json!("you"), json!("you")] {
        return Err(format!("you: {:?}", kinds(&you)));
    }
    let others = ws.get("/activity?others=1")?;
    if kinds(&others) != vec![json!("ai")] {
        return Err(format!("others: {:?}", kinds(&others)));
    }
    let one = ws.get(&format!("/activity?record_type=Task&record_id={mine}"))?;
    if titles(&one) != vec![json!("Mine")] {
        return Err(format!("one record: {:?}", titles(&one)));
    }
    let found = ws.get("/activity?q=oth")?;
    if titles(&found) != vec![json!("Other")] {
        return Err(format!("search: {:?}", titles(&found)));
    }
    ws.get("/activity?writer=robots")?.status(400)?;
    ws.get("/activity?record_type=Task")?.status(400)?;
    Ok(())
}

fn scoped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    task(&ws, "A task")?;
    ws.create("/pages", json!({ "title": "A note" }))?;
    ai_change(&ws, "From the AI", "applied")?;
    let tasks_only = ws.scoped(&["read:tasks"])?;
    let resp = env.call(
        "GET",
        "/activity",
        Some(&tasks_only),
        Some(&ws.account()),
        Body::None,
    )?;
    resp.ok()?;
    let types: Vec<Value> = resp
        .at("/receipts")
        .as_array()
        .ok_or("no receipts")?
        .iter()
        .map(|r| r["items"][0]["record_type"].clone())
        .collect();
    if types != vec![json!("Task")] {
        return Err(format!("a read:tasks token saw {types:?}"));
    }
    Ok(())
}

fn needs(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (run, waiting) = ai_change(&ws, "Order lanyards", "proposed")?;
    ai_change(&ws, "Already in", "applied")?;
    let asked = Uuid::new_v4();
    env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, status, question, created_at, updated_at) VALUES ($1, $2, $3, $1, 'Plan judging', 'Which room?', 'done', $4, now(), now())")
            .bind(asked)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(json!({ "text": "Main hall or the side rooms?", "options": ["Main hall", "Side rooms"] })),
    )?;
    let resp = ws.get("/needs")?;
    resp.ok()?;
    resp.same("/count", json!(2))?;
    resp.same("/items/0/kind", json!("question"))?;
    resp.same(
        "/items/0/question/options",
        json!(["Main hall", "Side rooms"]),
    )?;
    resp.same("/items/1/kind", json!("changes"))?;
    resp.same("/items/1/id", json!(run.to_string()))?;
    resp.same("/items/1/actions/0/id", json!(waiting.to_string()))?;
    resp.same("/items/1/title", json!("Create task Order lanyards"))?;
    // A weekly event's title names its new day and repeat, not its fields.
    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Standup: team", "starts_at": "2040-01-02T10:00", "ends_at": "2040-01-02T11:00", "recurrence": "FREQ=WEEKLY;BYDAY=MO" }),
    )?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET tool = 'events_update', summary = 'Change event “Standup: team”: ends at, recurrence, starts at', arguments = $2 WHERE id = $1")
            .bind(waiting)
            .bind(json!({ "id": event, "starts_at": "2040-01-03T10:00", "ends_at": "2040-01-03T11:00", "recurrence": "FREQ=WEEKLY;BYDAY=TU" })),
    )?;
    ws.get("/needs")?.same(
        "/items/1/title",
        json!("Move “Standup: team” to Tue 3 Jan 2040, every week on Tue"),
    )?;
    let first = ws.get("/needs?limit=1")?;
    let next = first
        .at("/next")
        .as_str()
        .ok_or("no next cursor")?
        .to_string();
    ws.get(&format!("/needs?limit=1&after={next}"))?
        .same("/items/0/kind", json!("changes"))?;
    // An answer in the conversation takes the question away.
    env.exec(
        sqlx::query("INSERT INTO ai_runs (user_id, account_id, conversation_id, prompt, reply, status, created_at, updated_at) VALUES ($1, $2, $3, 'Main hall', 'OK', 'done', now() + interval '1 second', now())")
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(asked),
    )?;
    ws.get("/needs")?.same("/count", json!(1))?;
    let token = ws.scoped(&["read:tasks"])?;
    env.call(
        "GET",
        "/needs",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .refused(403, "this token cannot use needs")?;
    Ok(())
}
