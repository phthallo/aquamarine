//! A client that lost the answer to `tasks_create`, `notes_create` or
//! `events_create` sends the same call again and gets the item that the first
//! one made, or the suggestion that waits, instead of a second one.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace, excerpt};
use serde_json::{Value, json};
use uuid::Uuid;

use super::agent_access::{BURST, CHANGES, SUGGESTS, call, decide_set, direct, fill, suggest};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("repeated-creates/answer-with-the-first-item", first_item),
    case("repeated-creates/leave-no-trace", no_trace),
    case("repeated-creates/at-the-same-moment", at_once),
    case("repeated-creates/do-not-wait-for-other-clients", no_waiting),
    case("repeated-creates/of-the-same-client-only", same_client),
    case("repeated-creates/need-the-first-item", item_needed),
    case("repeated-creates/an-unknown-argument", unknown_argument),
    case("repeated-creates/a-separate-one", separate),
    case("repeated-creates/a-waiting-suggestion", suggestions),
    case("repeated-creates/at-the-limit", at_the_limit),
    case("repeated-creates/start-no-workflow", no_workflow),
];

const ALL: &[&str] = &[
    "read:notes",
    "write:notes",
    "read:tasks",
    "write:tasks",
    "read:calendar",
    "write:calendar",
];

/// Each tool with its arguments, its records' path and their table.
fn creates() -> [(&'static str, Value, &'static str, &'static str); 3] {
    [
        (
            "tasks_create",
            json!({ "title": "Water the ferns", "due_on": "2027-01-04", "tags": ["home"] }),
            "/tasks",
            "tasks",
        ),
        (
            "notes_create",
            json!({ "title": "Ferns", "body": "They like shade." }),
            "/pages",
            "pages",
        ),
        (
            "events_create",
            json!({ "title": "Fern fair", "starts_at": "2027-01-04", "ends_at": "2027-01-04" }),
            "/calendar_events",
            "calendar_events",
        ),
    ]
}

fn records(ws: &Workspace, table: &str) -> Result<i64, String> {
    let count = format!("SELECT count(*) FROM {table} WHERE account_id = $1");
    ws.env
        .scalar(sqlx::query_scalar(&count).bind(ws.account_id))
}

fn expect_records(ws: &Workspace, table: &str, expected: i64) -> Outcome {
    match records(ws, table)? {
        n if n == expected => Ok(()),
        n => Err(format!("{n} rows in {table}, not {expected}")),
    }
}

/// The record a create answers with, which must say whether it was already
/// made.
fn made(
    ws: &Workspace,
    token: &str,
    tool: &str,
    args: &Value,
    again: bool,
) -> Result<Value, String> {
    let answer = call(ws, token, tool, args.clone())?;
    let got = answer.at("/result/structuredContent").clone();
    let says = got["already_made"].as_str();
    if answer.at("/result/isError") != &json!(false)
        || !got["id"].is_string()
        || !got["receipt_id"].is_string()
        || says.is_some() != again
        || says.is_some_and(|says| !says.contains("`separate` true"))
    {
        return Err(format!("{tool} answered {}", excerpt(answer.at("/result"))));
    }
    let text = answer.at("/result/content/0/text").as_str();
    let text: Value = serde_json::from_str(text.unwrap_or_default()).map_err(|e| e.to_string())?;
    if text != got {
        return Err(format!("{tool} answered the text {}", excerpt(&text)));
    }
    Ok(got)
}

/// Sends `args` again: the answer must be the item of `first`.
fn repeat(ws: &Workspace, token: &str, tool: &str, args: &Value, first: &Value) -> Outcome {
    same_item(first, &made(ws, token, tool, args, true)?)
}

fn same_item(first: &Value, again: &Value) -> Outcome {
    if first["id"] == again["id"] && first["receipt_id"] == again["receipt_id"] {
        return Ok(());
    }
    Err(format!("{} instead of {}", excerpt(again), excerpt(first)))
}

fn first_item(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(ALL)?;
    for (tool, args, path, table) in creates() {
        let first = made(&ws, &agent, tool, &args, false)?;
        call(&ws, &agent, tool, args.clone())?;
        expect_records(&ws, table, 1)?;
        let mut again = made(&ws, &agent, tool, &args, true)?;
        if let Some(fields) = again.as_object_mut() {
            fields.remove("already_made");
        }
        if again != first {
            return Err(format!("{} after {}", excerpt(&again), excerpt(&first)));
        }
        let id = first["id"].as_str().unwrap_or_default();
        ws.patch(&format!("{path}/{id}"), json!({ "title": "Moss" }))?
            .ok()?;
        if tool == "tasks_create" {
            ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
        }
        let again = made(&ws, &agent, tool, &args, true)?;
        same_item(&first, &again)?;
        if again["title"] != json!("Moss")
            || (tool == "tasks_create" && again["completed_at"].is_null())
        {
            return Err(format!("not as it is now: {}", excerpt(&again)));
        }
        expect_records(&ws, table, 1)?;
        // The title alone does not make a repeat.
        let mut other = args.clone();
        other["tags"] = json!(["garden"]);
        made(&ws, &agent, tool, &other, false)?;
        expect_records(&ws, table, 2)?;
        // Nor does the same call sent ten minutes later.
        env.exec(
            sqlx::query(
                "UPDATE ai_actions SET created_at = created_at - interval '10 minutes' \
                 WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )?;
        made(&ws, &agent, tool, &args, false)?;
        expect_records(&ws, table, 3)?;
    }
    Ok(())
}

/// A repeat adds no row to Activity or to the change log, and does not count
/// towards the limit of 20 changes.
fn no_trace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let args = json!({ "title": "Water the ferns" });
    let first = made(&ws, &agent, "tasks_create", &args, false)?;
    let kept = || -> Result<[i64; 2], String> {
        Ok([records(&ws, "ai_actions")?, records(&ws, "changes")?])
    };
    let before = kept()?;
    for _ in 0..=BURST {
        repeat(&ws, &agent, "tasks_create", &args, &first)?;
    }
    if kept()? != before {
        return Err(format!("{before:?} rows became {:?}", kept()?));
    }
    let id = first["id"].as_str().unwrap_or_default();
    let shown = ws.get(&format!("/activity?record_type=Task&record_id={id}"))?;
    if shown.pluck("/receipts", "id") != [first["receipt_id"].clone()] {
        return Err(format!("Activity shows {}", excerpt(&shown.body)));
    }
    fill(&ws, &agent, BURST - 1)?;
    suggest(&ws, &agent, "tasks_create", json!({ "title": "Next" })).map(drop)
}

/// Sends each of `calls` once the one before waits, while the lock that every
/// change of the member's clients takes is held here, then runs `meanwhile`
/// and lets them go on.
fn held<T: Send>(
    env: &Env,
    ws: &Workspace,
    calls: Vec<Box<dyn FnOnce() -> Result<T, String> + Send + '_>>,
    meanwhile: impl FnOnce() -> Outcome,
) -> Result<Vec<T>, String> {
    let mut tx = env.begin()?;
    env.exec_in(
        &mut tx,
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('suggestions:' || $1, 0))")
            .bind(ws.user_id.to_string()),
    )?;
    std::thread::scope(|scope| {
        let mut sent = Vec::new();
        let mut waited = Ok(());
        for call in calls {
            sent.push(scope.spawn(call));
            for _ in 0..200 {
                waited = match env.waiting_behind(&mut tx) {
                    Ok(n) if n >= sent.len() as i64 => Ok(()),
                    Ok(_) => Err(format!("call {} did not wait", sent.len())),
                    Err(error) => Err(error),
                };
                if waited.is_ok() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
        let done = waited.and_then(|()| meanwhile());
        env.commit(tx)?;
        let answers: Result<Vec<T>, String> = sent
            .into_iter()
            .map(|call| call.join().unwrap_or_else(|_| Err("panicked".into())))
            .collect();
        done.and(answers)
    })
}

/// Two identical calls that arrive together make one item or one suggestion,
/// whatever the token's level.
fn at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(ALL)?;
    for (tool, args, _, table) in creates() {
        let send = || -> Box<dyn FnOnce() -> Result<Resp, String> + Send + '_> {
            Box::new(|| call(&ws, &agent, tool, args.clone()))
        };
        let answers = held(env, &ws, vec![send(), send()], || Ok(()))?;
        expect_records(&ws, table, 1)?;
        let [a, b] = [0, 1].map(|n| answers[n].at("/result/structuredContent"));
        same_item(a, b)?;
    }
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    for (tool, args, ..) in creates() {
        let send = || -> Box<dyn FnOnce() -> Result<String, String> + Send + '_> {
            Box::new(|| suggest(&ws, &agent, tool, args.clone()))
        };
        let ids = held(env, &ws, vec![send(), send()], || Ok(()))?;
        if ids[0] != ids[1] {
            return Err(format!("{tool} left two suggestions"));
        }
    }
    expect_records(&ws, "ai_actions", 3)
}

/// A repeat is answered while another client's create of the same member is
/// not finished.
fn no_waiting(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(ALL)?;
    let other = ws.create_token(json!({ "name": "Other", "scopes": ALL }))?;
    let args = json!({ "title": "Water the ferns" });
    let first = made(&ws, &other, "tasks_create", &args, false)?;
    let create = || made(&ws, &agent, "tasks_create", &args, false);
    held(env, &ws, vec![Box::new(create)], || {
        repeat(&ws, &other, "tasks_create", &args, &first)
    })?;
    expect_records(&ws, "tasks", 2)
}

/// The client is known by its token's name, as for the limit of 20 changes.
/// Nobody else is told that the item exists.
fn same_client(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(&[ALL, &["write:settings"]].concat())?;
    let (_, ana, _, ana_token) = env.identity("ana", Some("Ana"))?;
    let ana = ana.ok_or("a user")?;
    env.member(ws.account_id, ana, 0)?;
    let as_ana = Workspace {
        env,
        account_id: ws.account_id,
        identity_id: env
            .scalar(sqlx::query_scalar("SELECT identity_id FROM users WHERE id = $1").bind(ana))?,
        user_id: ana,
        email: String::new(),
        token: ana_token,
    };
    let second = Workspace {
        env,
        account_id: env.account("Second", ws.user_id)?,
        identity_id: ws.identity_id,
        user_id: ws.user_id,
        email: String::new(),
        token: ws.token.clone(),
    };
    let other = ws.create_token(json!({ "name": "Other", "scopes": ALL }))?;
    let blind = ws.scoped(&["write:tasks", "write:notes", "write:calendar"])?;
    let new_session = ws.scoped(ALL)?;
    // A token that the client made for itself, under another client's name.
    let child = env.call(
        "POST",
        "/settings/devices",
        Some(&agent),
        Some(&ws.account()),
        Body::Json(&json!({ "name": "Other", "scopes": ALL })),
    )?;
    child.status(201)?;
    let child = child.at("/token").as_str().unwrap_or_default();
    let anas = as_ana.scoped(ALL)?;
    for (tool, args, _, table) in creates() {
        let first = made(&ws, &agent, tool, &args, false)?;
        repeat(&ws, &new_session, tool, &args, &first)?;
        repeat(&ws, child, tool, &args, &first)?;
        expect_records(&ws, table, 1)?;
        made(&second, &agent, tool, &args, false)?;
        made(&as_ana, &anas, tool, &args, false)?;
        made(&ws, &ws.token, tool, &args, false)?;
        // It may add, but not read what is here.
        made(&ws, &blind, tool, &args, false)?;
        made(&ws, &other, tool, &args, false)?;
        expect_records(&ws, table, 5)?;
    }
    // Signing the token out does not make its client another one, nor the
    // child's name its own.
    let args = json!({ "title": "By the child" });
    let first = made(&ws, child, "tasks_create", &args, false)?;
    env.exec(
        sqlx::query("DELETE FROM sessions WHERE token = $1")
            .bind(aquamarine_contract::token_digest(child)),
    )?;
    repeat(&ws, &new_session, "tasks_create", &args, &first)?;
    made(&ws, &other, "tasks_create", &args, false).map(drop)
}

/// An item that was undone, deleted or archived is made again, and that one
/// is then the first.
fn item_needed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(ALL)?;
    for (tool, args, path, _) in creates() {
        let first = made(&ws, &agent, tool, &args, false)?;
        let receipt = first["receipt_id"].as_str().unwrap_or_default();
        let action = receipt.trim_start_matches("a:");
        ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
            .same("/status", json!("undone"))?;
        let second = made(&ws, &agent, tool, &args, false)?;
        repeat(&ws, &agent, tool, &args, &second)?;
        let id = second["id"].as_str().unwrap_or_default();
        if tool == "notes_create" {
            ws.post(&format!("{path}/{id}/archive"), json!({}))?.ok()?;
        } else {
            ws.delete(&format!("{path}/{id}"))?.ok()?;
        }
        let third = made(&ws, &agent, tool, &args, false)?;
        repeat(&ws, &agent, tool, &args, &third)?;
    }
    Ok(())
}

/// An argument the tool doesn't have is not kept, so calls that differ in one
/// can't be told apart and each makes its item.
fn unknown_argument(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(ALL)?;
    for (tool, args, _, table) in creates() {
        for unknown in ["Anna", "Bob"] {
            let mut said = args.clone();
            said["remark"] = json!(unknown);
            made(&ws, &agent, tool, &said, false)?;
        }
        expect_records(&ws, table, 2)?;
    }
    Ok(())
}

/// `separate` makes a second item, is listed for these tools alone and is
/// not kept with the arguments.
fn separate(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(ALL)?;
    let listed = super::mcp::rpc(&ws, &agent, "tools/list", json!({}))?;
    let tools = listed.at("/result/tools").as_array().cloned();
    let offer: Vec<Value> = tools
        .unwrap_or_default()
        .into_iter()
        .filter(|tool| tool["inputSchema"]["properties"]["separate"].is_object())
        .map(|tool| tool["name"].clone())
        .collect();
    if offer != ["notes_create", "tasks_create", "events_create"] {
        return Err(format!("`separate` is offered by {offer:?}"));
    }
    for (tool, args, _, table) in creates() {
        let first = made(&ws, &agent, tool, &args, false)?;
        let mut said = args.clone();
        said["separate"] = json!(true);
        made(&ws, &agent, tool, &said, false)?;
        expect_records(&ws, table, 2)?;
        said["separate"] = json!(false);
        repeat(&ws, &agent, tool, &said, &first)?;
        repeat(&ws, &agent, tool, &args, &first)?;
    }
    let kept: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ai_actions WHERE account_id = $1 AND arguments ? 'separate'",
        )
        .bind(ws.account_id),
    )?;
    match kept {
        0 => Ok(()),
        n => Err(format!("{n} changes keep `separate`")),
    }
}

fn suggestions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(SUGGESTS)?;
    let new_session = ws.scoped(SUGGESTS)?;
    let other = ws.create_token(json!({ "name": "Other", "scopes": SUGGESTS }))?;
    for (tool, args, ..) in creates() {
        let kept = records(&ws, "ai_actions")?;
        let decide = |id: &str, step: &str| {
            ws.post(&format!("/ai/actions/{id}/{step}"), json!({}))?
                .ok()
                .map(drop)
        };
        let first = suggest(&ws, &agent, tool, args.clone())?;
        for token in [&agent, &new_session] {
            let again = call(&ws, token, tool, args.clone())?;
            again.same("/result/structuredContent/suggestion_id", json!(first))?;
            let says = again.at("/result/structuredContent/message").as_str();
            if !says.is_some_and(|says| says.contains("`separate` true")) {
                return Err(format!("{tool} says {says:?}"));
            }
        }
        expect_records(&ws, "ai_actions", kept + 1)?;
        let theirs = suggest(&ws, &other, tool, args.clone())?;
        let mut said = args.clone();
        said["separate"] = json!(true);
        let second = suggest(&ws, &agent, tool, said)?;
        if theirs == first || second == first {
            return Err(format!("{tool} answered with {first} again"));
        }
        for id in [&first, &second, &theirs] {
            decide(id, "reject")?;
        }
        // It stays dismissed for each of them until that is undone.
        for token in [&agent, &other] {
            call(&ws, token, tool, args.clone())?.same("/result/isError", json!(true))?;
        }
        for id in [&second, &theirs, &first] {
            decide(id, "reopen")?;
        }
        for id in [&second, &theirs] {
            ws.env
                .exec(sqlx::query("DELETE FROM ai_actions WHERE id::text = $1").bind(id.clone()))?;
        }
        let after = first;
        // Accepted since: the client gets the item.
        decide(&after, "apply")?;
        let item = made(&ws, &agent, tool, &args, true)?;
        if item["receipt_id"] != json!(format!("a:{after}")) {
            return Err(format!("{tool} answered {}", excerpt(&item)));
        }
    }
    Ok(())
}

/// Over the limit a repeat still gets the item, and a repeat of what waits
/// gets that.
fn at_the_limit(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    fill(&ws, &agent, BURST - 1)?;
    let args = json!({ "title": "Water the ferns" });
    let first = made(&ws, &agent, "tasks_create", &args, false)?;
    let next = json!({ "title": "Feed the ferns" });
    let waits = suggest(&ws, &agent, "tasks_create", next.clone())?;
    repeat(&ws, &agent, "tasks_create", &args, &first)?;
    if suggest(&ws, &agent, "tasks_create", next.clone())? != waits {
        return Err("a second change waits".into());
    }
    let answers = decide_set(&ws, &[waits], "accept", true)?;
    if answers.iter().any(|(status, _)| *status != 200) {
        return Err(format!("accepting answered {answers:?}"));
    }
    made(&ws, &agent, "tasks_create", &next, true)?;
    if direct(&ws, &agent, "tasks_create", json!({ "title": "More" }))? {
        return Err("a change over the limit was made".into());
    }
    Ok(())
}

fn no_workflow(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let workflow = ws.create(
        "/workflows",
        json!({
            "name": "Log",
            "tool": "notes_create",
            "tool_arguments": { "title": "A task came in" },
            "starts": [{ "kind": "change", "on_record": "Task", "on_action": "created" }],
        }),
    )?;
    let agent = ws.scoped(ALL)?;
    let args = json!({ "title": "Water the ferns" });
    let send = || call(&ws, &agent, "tasks_create", args.clone());
    let line = json!("This starts the workflow \"Log\".");
    send()?.same("/result/content/1/text", line)?;
    super::ai::workflows_job(env)?;
    super::ai::newest_run(&ws, &workflow, 1)?;
    send()?.same("/result/content/1", Value::Null)?;
    // Past the five minutes between two runs that changes start.
    env.exec(
        sqlx::query(
            "UPDATE ai_runs SET created_at = created_at - interval '6 minutes' \
             WHERE workflow_id = $1",
        )
        .bind(Uuid::parse_str(&workflow).map_err(|e| e.to_string())?),
    )?;
    super::ai::workflows_job(env)?;
    super::ai::newest_run(&ws, &workflow, 1).map(drop)
}
