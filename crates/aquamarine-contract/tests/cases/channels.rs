//! Channels and claims (`routes/channels.rs`): what other programs rely on, so
//! that no message is shown to the wrong reader, lost or posted twice, and no
//! task is taken by two agents.
use aquamarine_contract::{Env, Outcome, Resp, Workspace, excerpt, token_digest};
use serde_json::{Value, json};
use uuid::Uuid;

use super::agent_access::call;
use super::agents::{add_agent, agent_workflow};
use super::ai::workflows_job;
use super::interrupted_runs::{self, Holding};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("channels/only-where-the-token-may", only_where_allowed),
    case("channels/what-the-screen-reads", screen_reads),
    case("channels/a-reader-misses-no-message", no_message_missed),
    case("channels/a-request-sent-again", sent_again),
    case("channels/a-wait-ends-with-a-mention", wait_for_mention),
    case("channels/agents-alone-stop", agents_alone),
    case("channels/claims-at-the-same-moment", claims_at_once),
    case("channels/a-member-ends-a-claim", member_ends_claim),
    case("channels/leaving-and-deleting", leaving),
    case("channels/a-wait-key-only-waits", key_only_waits),
    case("channels/a-lost-answer-comes-again", lost_answer),
    case("channels/a-member-is-heard-behind-agents", member_heard),
    case("channels/what-ends-a-wait-key", key_ends),
    case("channels/a-message-for-a-subagent", for_subagent),
    case(
        "channels/an-undone-answer-reaches-no-agent",
        undone_or_given,
    ),
    case("channels/two-answers-leave-one", one_answer),
    case("channels/a-changed-task-is-seen-first", change_seen),
    case("channels/a-question-holds-its-task", question_holds),
    case("channels/only-a-member-answers", member_answers),
    case("channels/a-question-is-in-one-members-needs", ones_needs),
    case(
        "channels/plans-and-work-in-one-members-needs",
        waits_for_one,
    ),
    case(
        "channels/an-orchestrator-works-for-one-member",
        for_one_member,
    ),
    case("channels/no-wider-agent-gets-a-task", none_wider),
    case("channels/only-the-member-approves-a-plan", member_approves),
    case("channels/a-reply-to-a-plan-is-no-approval", plan_refused),
    case(
        "channels/a-search-finds-only-what-may-be-read",
        found_by_member,
    ),
    case("channels/finished-work-has-its-own-records", own_records),
    case("channels/a-sheet-is-sent-as-it-was-seen", sheet_sent),
    case("channels/a-quote-is-of-an-agent", quote_of_agent),
    case("channels/a-choice-and-a-call-at-once", choice_at_once),
    case(
        "channels/an-orchestrator-and-a-changed-task",
        orchestrator_change_seen,
    ),
    case("channels/a-given-task-is-kept-two-hours", given_not_taken),
    case("channels/a-given-task-wakes-its-agent", given_heard),
    case("channels/a-narrower-sign-in-does-not-lead", narrow_lead),
    case(
        "channels/only-the-member-closes-checked-work",
        member_closes,
    ),
    case("channels/a-finish-and-a-close-at-once", finish_at_once),
    case("channels/a-check-fails-twice", fails_twice),
    case("channels/who-may-check", who_checks),
    case("channels/a-checker-that-never-answers", never_checked),
    case(
        "channels/a-task-moved-while-it-is-checked",
        moved_while_checked,
    ),
    case("channels/a-reassigned-task-is-not-taken", reassigned),
    case("channels/a-given-task-needs-a-finish", needs_finish),
    case("channels/a-member-gives-only-their-agents", given_to_own),
    case("channels/a-task-that-a-member-gave", given_by_member),
    case(
        "channels/a-check-while-notes-are-encrypted",
        check_encrypted,
    ),
    case("channels/what-came-while-a-member-was-away", since_left),
    case("channels/an-own-agent-leads-for-its-owner", own_leads),
    case("channels/an-own-agent-starts-once", own_starts_once),
    case("channels/an-own-agent-leaves-its-task", own_leaves),
    case(
        "channels/an-own-agent-knows-its-owners-answer",
        own_answered,
    ),
    case("channels/an-own-agent-waits-at-a-limit", own_waits),
    case("channels/own-agents-make-no-endless-work", own_ends),
];

const CHANGES: &[&str] = &["read:tasks", "write:tasks"];

/// What a tool answered, when it did not refuse.
fn answered(resp: &Resp) -> Result<Value, String> {
    if resp.at("/result/isError") != &json!(false) {
        return Err(format!("refused: {}", excerpt(&resp.body)));
    }
    Ok(resp.at("/result/structuredContent").clone())
}

fn tool(ws: &Workspace, token: &str, name: &str, args: Value) -> Result<Value, String> {
    answered(&call(ws, token, name, args)?).map_err(|e| format!("{name} {e}"))
}

fn refused(ws: &Workspace, token: &str, name: &str, args: Value, part: &str) -> Outcome {
    let resp = call(ws, token, name, args)?;
    let text = resp.at("/result/content/0/text").as_str();
    if resp.at("/result/isError") == &json!(true) && text.is_some_and(|t| t.contains(part)) {
        return Ok(());
    }
    Err(format!(
        "{name}: expected {part:?}, got {}",
        excerpt(&resp.body)
    ))
}

/// A project whose channel is on.
fn project(ws: &Workspace) -> Result<String, String> {
    let id = ws.create("/projects", json!({ "name": "Garden" }))?;
    ws.put(&format!("/channels/{id}"), json!({ "on": true }))?
        .same("/on", json!(true))?;
    Ok(id)
}

/// A task of `project` in Next.
fn next_task(ws: &Workspace, project: &str, title: &str) -> Result<String, String> {
    let task = json!({ "title": title, "project_id": project, "board_column": 1 });
    ws.create("/tasks", task)
}

fn texts(answer: &Value) -> Vec<String> {
    let messages = answer["messages"].as_array().into_iter().flatten();
    messages
        .filter_map(|m| m["text"].as_str().map(str::to_string))
        .collect()
}

fn stored(ws: &Workspace) -> Result<i64, String> {
    ws.env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM channel_messages WHERE account_id = $1")
            .bind(ws.account_id),
    )
}

fn only_where_allowed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let said = json!({ "text": "The gate code is 4471" });
    let path = format!("/channels/{garden}/messages");
    ws.post(&path, said)?.status(201)?;
    let say = |channel: &str| json!({ "channel": channel, "text": "Hello" });

    // Another workspace's member, with every scope there.
    let other = env.workspace()?;
    let theirs = other.scoped(CHANGES)?;
    for name in ["channel_read", "channel_post"] {
        refused(&other, &theirs, name, say(&garden), "not found")?;
    }
    other.get(&path)?.status(404)?;
    let task = next_task(&ws, &garden, "Weed")?;
    let take = json!({ "action": "claim", "task": task });
    refused(&other, &theirs, "tasks_claim", take, "not found")?;

    // A token without the scopes, one that only reads and one that suggests.
    let sent = |name: &str| json!({ "name": name, "arguments": say(&garden) });
    let blind = ws.scoped(&["read:notes", "write:notes"])?;
    let (reading, writing) = ("scope read:tasks required", "scope write:tasks required");
    super::mcp::denied(&ws, &blind, "channel_read", reading)?;
    super::mcp::denied(&ws, &blind, "channel_wait", reading)?;
    super::mcp::denied(&ws, &blind, "channel_post", writing)?;
    super::mcp::denied(&ws, &blind, "tasks_claim", writing)?;
    let reads = ws.scoped(&["read:tasks"])?;
    super::mcp::denied(&ws, &reads, "channel_post", writing)?;
    let suggests = ws.scoped(&["read:tasks", "suggest:tasks"])?;
    super::mcp::rpc(&ws, &suggests, "tools/call", sent("channel_post"))?
        .same("/result/isError", json!(true))?;
    // An outside token never writes as the member.
    let agent = ws.scoped(CHANGES)?;
    let account = ws.account();
    let body = json!({ "text": "Approved" });
    env.call(
        "POST",
        &path,
        Some(&agent),
        Some(&account),
        aquamarine_contract::Body::Json(&body),
    )?
    .status(403)?;
    let posted = tool(&ws, &agent, "channel_post", say(&garden))?;
    if posted["author"]["kind"] != json!("agent") || posted["author"]["name"] != json!("Contract") {
        return Err(format!("the author is {}", posted["author"]));
    }

    // Off, archived and end-to-end encrypted.
    let shed = ws.create("/projects", json!({ "name": "Shed" }))?;
    for name in ["channel_read", "channel_post"] {
        refused(&ws, &agent, name, say(&shed), "is off")?;
    }
    ws.post(&format!("/projects/{garden}/archive"), json!({}))?
        .ok()?;
    refused(&ws, &agent, "channel_post", say(&garden), "read only")?;
    let read = json!({ "channel": garden, "after": 0 });
    if texts(&tool(&ws, &agent, "channel_read", read)?).len() != 2 {
        return Err("an archived project's channel could not be read".into());
    }
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, \
             declaration, encrypted_collections, created_at, updated_at) \
             VALUES ($1, 'aquamarine', 'Aquamarine', '1', '{}', '{\"pages\": 1}', now(), now())",
        )
        .bind(ws.account_id),
    )?;
    for name in ["channel_read", "channel_post"] {
        refused(&ws, &agent, name, say("general"), "notes are encrypted")?;
    }
    ws.get("/channels")?.status(422)?;
    match stored(&ws)? {
        2 => Ok(()),
        n => Err(format!("{n} messages were kept, not 2")),
    }
}

/// What only the screen asks for: another workspace's member gets none of it
/// and a token has no such route. The report of a channel that is off is left
/// out, and its claim is not.
fn screen_reads(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    let task = next_task(&ws, &garden, "Weed")?;
    let take = json!({ "action": "claim", "task": task, "session": "a" });
    let claim = tool(&ws, &agent, "tasks_claim", take)?["claim"].clone();
    let report = json!({ "action": "report", "claim": claim, "session": "a", "text": "Half done" });
    tool(&ws, &agent, "tasks_claim", report)?;
    let (chat, people) = (
        format!("/channels/{garden}/messages?chat=true"),
        format!("/channels/{garden}/people"),
    );
    let shown = ws.get(&chat)?;
    shown.same("/messages/0/task/title", json!("Weed"))?;
    ws.get("/channels/claims")?
        .same("/0/report", json!("Half done"))?;
    ws.get(&people)?.same("/recent/0/name", json!("Contract"))?;

    let other = env.workspace()?;
    other.get(&chat)?.status(404)?;
    other.get(&people)?.status(404)?;
    other.get("/channels/claims")?.same("", json!([]))?;
    let account = ws.account();
    for path in [chat.as_str(), &people, "/channels/claims"] {
        let none = aquamarine_contract::Body::None;
        env.call("GET", path, Some(&agent), Some(&account), none)?
            .status(403)?;
    }
    ws.put(&format!("/channels/{garden}"), json!({ "on": false }))?
        .ok()?;
    ws.get(&chat)?.status(422)?;
    ws.get(&people)?.status(422)?;
    let off = ws.get("/channels/claims")?;
    off.same("/0/task_id", json!(task))?;
    off.same("/0/report", Value::Null)
}

/// While several post at once, a reader that keeps only its place gets every
/// message once, in order.
fn no_message_missed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    let (base, account) = (ws.token.clone(), ws.account());
    let read = json!({ "channel": garden, "session": "reader" });
    tool(&ws, &agent, "channel_read", read.clone())?;
    let mut seen: Vec<i64> = Vec::new();
    let mut take = |answer: Value| {
        let messages = answer["messages"].as_array().cloned().unwrap_or_default();
        seen.extend(messages.iter().filter_map(|m| m["number"].as_i64()));
    };
    let path = format!("/channels/{garden}/messages");
    const WRITERS: usize = 4;
    const EACH: usize = 8;
    std::thread::scope(|scope| {
        let writers: Vec<_> = (0..WRITERS)
            .map(|_| {
                let (path, base, account) = (&path, &base, &account);
                scope.spawn(move || -> Outcome {
                    // `Env` is of one thread.
                    let env = Env::from_env()?.ok_or("no server")?;
                    for _ in 0..EACH {
                        let body = json!({ "text": "x" });
                        let body = aquamarine_contract::Body::Json(&body);
                        env.call("POST", path, Some(base), Some(account), body)?
                            .status(201)?;
                    }
                    Ok(())
                })
            })
            .collect();
        while writers.iter().any(|w| !w.is_finished()) {
            take(tool(&ws, &agent, "channel_read", read.clone())?);
        }
        for writer in writers {
            writer.join().map_err(|_| "a writer panicked")??;
        }
        Ok::<(), String>(())
    })?;
    take(tool(&ws, &agent, "channel_read", read.clone())?);
    let all: Vec<i64> = (1..=(WRITERS * EACH) as i64).collect();
    if seen != all {
        return Err(format!("the reader got {seen:?}"));
    }
    Ok(())
}

fn sent_again(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let say = |text: &str, session: &str| {
        let args =
            json!({ "channel": "general", "text": text, "request_id": "1", "session": session });
        tool(&ws, &agent, "channel_post", args)
    };
    let first = say("Done", "a")?;
    let again = say("Done, again", "a")?;
    if again["id"] != first["id"] || again["text"] != json!("Done") {
        return Err(format!("the second answer is {}", excerpt(&again)));
    }
    if say("Done", "b")?["id"] == first["id"] {
        return Err("another session got the first one's message".into());
    }
    match stored(&ws)? {
        2 => Ok(()),
        n => Err(format!("{n} messages were kept, not 2")),
    }
}

fn wait_for_mention(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let post = |text: &str| {
        let args = json!({ "channel": "general", "text": text, "session": "blue" });
        tool(&ws, &agent, "channel_post", args)
    };
    post("@Contract/blue I am here")?;
    let wait = |seconds: i64| {
        let args = json!({ "session": "blue", "seconds": seconds });
        tool(&ws, &agent, "channel_wait", args)
    };
    // Neither its own mention of itself nor a message to nobody ends it.
    ws.post("/channels/general/messages", json!({ "text": "Hello all" }))?
        .status(201)?;
    let quiet = wait(1)?;
    if !texts(&quiet).is_empty() {
        return Err(format!("a wait ended with {}", excerpt(&quiet)));
    }
    let (token, account) = (ws.token.clone(), ws.account());
    let began = std::time::Instant::now();
    let heard = std::thread::scope(|scope| {
        let writer = scope.spawn(move || -> Outcome {
            let env = Env::from_env()?.ok_or("no server")?;
            std::thread::sleep(std::time::Duration::from_secs(1));
            let body = json!({ "text": "@contract/blue please look" });
            let body = aquamarine_contract::Body::Json(&body);
            let path = "/channels/general/messages";
            env.call("POST", path, Some(&token), Some(&account), body)?
                .status(201)
        });
        let heard = wait(25)?;
        writer.join().map_err(|_| "the writer panicked")??;
        Ok::<Value, String>(heard)
    })?;
    if texts(&heard) != ["@contract/blue please look"] || began.elapsed().as_secs() > 15 {
        return Err(format!("the wait answered {}", excerpt(&heard)));
    }
    Ok(())
}

/// Two agents can't answer each other forever: after 20 messages a member has
/// to write in the thread.
fn agents_alone(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let path = "/channels/general/messages";
    let first = ws.post(path, json!({ "text": "Talk" }))?;
    first.status(201)?;
    let thread = first.at("/id").clone();
    let reply = |n: usize| json!({ "channel": "general", "text": "Yes", "thread": thread, "session": format!("{}", n % 2) });
    for n in 0..20 {
        tool(&ws, &agent, "channel_post", reply(n))?;
    }
    refused(
        &ws,
        &agent,
        "channel_post",
        reply(0),
        "after a member writes",
    )?;
    ws.post(path, json!({ "text": "Go on", "thread": thread }))?
        .status(201)?;
    tool(&ws, &agent, "channel_post", reply(0))?;
    Ok(())
}

fn claims_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    for round in 0..5 {
        let task = next_task(&ws, &garden, &format!("Bed {round}"))?;
        let gate = std::sync::Barrier::new(4);
        let answers: Vec<Result<bool, String>> = std::thread::scope(|scope| {
            let claims: Vec<_> = (0..4)
                .map(|n| {
                    let (gate, task, agent) = (&gate, &task, &agent);
                    let account = ws.account();
                    scope.spawn(move || {
                        let env = Env::from_env();
                        gate.wait();
                        let env = env?.ok_or("no server")?;
                        let args =
                            json!({ "action": "claim", "task": task, "session": format!("s{n}") });
                        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": { "name": "tasks_claim", "arguments": args } });
                        let resp =
                            super::mcp::post(&env, Some(agent), Some(&account), &body.to_string())?;
                        resp.status(200)?;
                        let text = resp.at("/result/content/0/text").to_string();
                        match resp.at("/result/isError") {
                            Value::Bool(false) => Ok(true),
                            _ if text.contains("has this task until") => Ok(false),
                            _ => Err(text),
                        }
                    })
                })
                .collect();
            claims
                .into_iter()
                .map(|c| c.join().unwrap_or_else(|_| Err("panicked".into())))
                .collect()
        });
        let answers = answers.into_iter().collect::<Result<Vec<_>, _>>()?;
        let won = answers.iter().filter(|won| **won).count();
        if won != 1 {
            return Err(format!("{won} of 4 claims won in round {round}"));
        }
        ws.get(&format!("/tasks/{task}"))?
            .same("/board_column", json!(2))?;
    }
    Ok(())
}

/// What a member does with a claimed task stands: the agent hears of it, and
/// its finish changes nothing. A claim that ran out frees the task. Turning the
/// channel off loses no work.
fn member_ends_claim(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    let claims = |session: &str, args: Value| {
        let mut args = args;
        args["session"] = json!(session);
        call(&ws, &agent, "tasks_claim", args)
    };
    let take = |session: &str, task: &str| -> Result<Value, String> {
        let answer = answered(&claims(
            session,
            json!({ "action": "claim", "task": task }),
        )?)?;
        Ok(answer["claim"].clone())
    };
    let shed = ws.create("/projects", json!({ "name": "Shed" }))?;
    let (_, lee, _, _) = env.identity("lee", Some("Lee"))?;
    let lee = lee.ok_or("no user")?;
    env.member(ws.account_id, lee, 0)?;
    for change in [
        json!({ "board_column": 0 }),
        json!({ "project_id": shed }),
        json!({ "assignee_id": lee }),
        json!({ "status": "wont_do" }),
    ] {
        let task = next_task(&ws, &garden, "Prune")?;
        let claim = take("a", &task)?;
        let after = ws.made("PATCH", &format!("/tasks/{task}"), change.clone())?;
        let finish = json!({ "action": "finish", "claim": claim, "text": "Done" });
        let resp = claims("a", finish)?;
        resp.same("/result/isError", json!(true))
            .map_err(|e| format!("after {change}: {e}"))?;
        let now = ws.get(&format!("/tasks/{task}"))?;
        for field in ["status", "board_column", "updated_at"] {
            if now.body[field] != after[field] {
                return Err(format!("after {change} the finish changed {field}"));
            }
        }
        let heard = tool(
            &ws,
            &agent,
            "channel_wait",
            json!({ "session": "a", "seconds": 1 }),
        )?;
        if heard["your_tasks"][0]["ended"] != json!(true) {
            return Err(format!(
                "after {change} the agent heard {}",
                excerpt(&heard)
            ));
        }
    }
    if stored(&ws)? != 0 {
        return Err("a refused finish posted its text".into());
    }
    // Deleted while claimed.
    let task = next_task(&ws, &garden, "Mow")?;
    let claim = take("a", &task)?;
    ws.delete(&format!("/tasks/{task}"))?.ok()?;
    claims("a", json!({ "action": "finish", "claim": claim }))?
        .same("/result/isError", json!(true))?;

    // Another agent takes it over once the first is silent for two hours.
    let task = next_task(&ws, &garden, "Water")?;
    let first = take("a", &task)?;
    env.exec(
        sqlx::query("UPDATE task_claims SET expires_at = now() AT TIME ZONE 'UTC' WHERE id = $1")
            .bind(Uuid::parse_str(first.as_str().unwrap_or_default()).map_err(|e| e.to_string())?),
    )?;
    let second = take("b", &task)?;
    claims("a", json!({ "action": "finish", "claim": first }))?
        .same("/result/isError", json!(true))?;
    answered(&claims(
        "b",
        json!({ "action": "finish", "claim": second, "text": "Watered" }),
    )?)?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/status", json!("done"))?;

    // The channel is turned off while two tasks are claimed: the work is saved,
    // nothing is posted, and no new claim is made.
    let (dig, sow) = (
        next_task(&ws, &garden, "Dig")?,
        next_task(&ws, &garden, "Sow")?,
    );
    let (dug, sown) = (take("a", &dig)?, take("a", &sow)?);
    ws.put(&format!("/channels/{garden}"), json!({ "on": false }))?
        .same("/on", json!(false))?;
    for (action, claim) in [("report", &dug), ("finish", &dug), ("give_back", &sown)] {
        let args = json!({ "action": action, "claim": claim, "text": "Dug" });
        let answer = answered(&claims("a", args)?).map_err(|e| format!("{action} {e}"))?;
        let why = answer["text_not_posted"].as_str().unwrap_or_default();
        if !why.contains("is off") {
            return Err(format!("{action} answered {}", excerpt(&answer)));
        }
    }
    ws.get(&format!("/tasks/{dig}"))?
        .same("/status", json!("done"))?;
    ws.get(&format!("/tasks/{sow}"))?
        .same("/board_column", json!(1))?;
    let again = json!({ "action": "claim", "task": sow });
    refused(&ws, &agent, "tasks_claim", again, "is off")?;
    match stored(&ws)? {
        1 => Ok(()),
        n => Err(format!("{n} messages were kept, not 1")),
    }
}

/// The messages of a member who left stay with their name, their agents' tasks
/// are free, the export has it all, and a deleted project takes its channel.
fn leaving(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let (identity, lee, _, token) = env.identity("lee", Some("Lee"))?;
    let membership = env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let agent = env.session(identity, Some(CHANGES), Some(ws.account_id))?;
    let path = format!("/channels/{garden}/messages");
    let body = json!({ "text": "Bye" });
    let body = aquamarine_contract::Body::Json(&body);
    env.call("POST", &path, Some(&token), Some(&ws.account()), body)?
        .status(201)?;
    let task = next_task(&ws, &garden, "Rake")?;
    let take = json!({ "action": "claim", "task": task });
    tool(&ws, &agent, "tasks_claim", take.clone())?;
    let mine = ws.scoped(CHANGES)?;
    refused(&ws, &mine, "tasks_claim", take.clone(), "has this task")?;
    ws.delete(&format!("/settings/members/{membership}"))?
        .ok()?;
    tool(&ws, &mine, "tasks_claim", take)?;
    let export = ws.get("/settings/export.json")?;
    let message = export.at("/channels/0/messages/0");
    if message["text"] != json!("Bye") || message["author"]["name"] != json!("Lee") {
        return Err(format!(
            "the export has {}",
            excerpt(export.at("/channels"))
        ));
    }
    ws.delete(&format!("/projects/{garden}"))?.ok()?;
    match stored(&ws)? {
        0 => Ok(()),
        n => Err(format!("{n} messages outlived their channel")),
    }
}

/// The code of an `aq wait` for `session` of the agent with `token`.
fn code(ws: &Workspace, token: &str, session: &str) -> Result<String, String> {
    let args = json!({ "session": session, "command": true });
    let answer = tool(ws, token, "channel_wait", args)?;
    let command = answer["command"].as_str().unwrap_or_default();
    match command.split(' ').collect::<Vec<_>>()[..] {
        ["aq", "wait", _, code] => Ok(code.to_string()),
        _ => Err(format!("the command is {command:?}")),
    }
}

fn traded(env: &Env, code: &str) -> Result<Resp, String> {
    let body = json!({ "code": code });
    let body = aquamarine_contract::Body::Json(&body);
    env.call("POST", "/channel_waits", None, None, body)
}

fn wait_key(ws: &Workspace, token: &str, session: &str) -> Result<String, String> {
    let resp = traded(ws.env, &code(ws, token, session)?)?;
    resp.status(200)?;
    Ok(resp.at("/key").as_str().unwrap_or_default().to_string())
}

fn looked(env: &Env, key: &str) -> Result<Resp, String> {
    let body = json!({ "seconds": 1 });
    let body = aquamarine_contract::Body::Json(&body);
    env.call("POST", "/channel_waits/look", Some(key), None, body)
}

fn mark_seen(env: &Env, key: &str, seen: &Value) -> Outcome {
    let body = json!({ "seen": seen });
    let body = aquamarine_contract::Body::Json(&body);
    env.call("POST", "/channel_waits/seen", Some(key), None, body)?
        .status(204)
}

fn say(ws: &Workspace, text: &str) -> Outcome {
    ws.post("/channels/general/messages", json!({ "text": text }))?
        .status(201)
}

/// The key of one session hears that session and nothing else, no other route
/// takes it, and its code works once.
fn key_only_waits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let other = code(&ws, &agent, "other")?;
    let mine = code(&ws, &agent, "mine")?;
    let gate = std::sync::Barrier::new(2);
    let trades: Vec<Result<Resp, String>> = std::thread::scope(|scope| {
        let trades: Vec<_> = (0..2)
            .map(|_| {
                scope.spawn(|| {
                    let env = Env::from_env()?.ok_or("no server")?;
                    gate.wait();
                    traded(&env, &mine)
                })
            })
            .collect();
        trades
            .into_iter()
            .map(|t| t.join().unwrap_or_else(|_| Err("panicked".into())))
            .collect()
    });
    let trades = trades.into_iter().collect::<Result<Vec<_>, _>>()?;
    let won: Vec<&Resp> = trades.iter().filter(|t| t.status(200).is_ok()).collect();
    let [won] = won[..] else {
        return Err(format!("{} of 2 trades won", won.len()));
    };
    traded(env, &mine)?.status(401)?;
    env.exec(
        sqlx::query("UPDATE channel_waiters SET code_until = now() AT TIME ZONE 'UTC' WHERE account_id = $1 AND session = 'other'")
            .bind(ws.account_id),
    )?;
    traded(env, &other)?.status(401)?;
    let key = won.at("/key").as_str().unwrap_or_default();

    say(&ws, "@Contract/other this is not for mine")?;
    looked(env, key)?.same("/messages", json!([]))?;
    say(&ws, "@Contract/mine this is")?;
    let heard = looked(env, key)?;
    if texts(&heard.body) != ["@Contract/mine this is"] {
        return Err(format!("the key heard {}", excerpt(&heard.body)));
    }

    let account = ws.account();
    let text = json!({ "text": "Hello" });
    for (method, path) in [
        ("GET", "/channels"),
        ("GET", "/channels/general/messages"),
        ("POST", "/channels/general/messages"),
        ("GET", "/tasks"),
        ("GET", "/pages"),
        ("GET", "/me"),
        ("GET", "/live"),
    ] {
        let body = match method {
            "GET" => aquamarine_contract::Body::None,
            _ => aquamarine_contract::Body::Json(&text),
        };
        env.call(method, path, Some(key), Some(&account), body)?
            .status(401)
            .map_err(|e| format!("{method} {path}: {e}"))?;
    }
    let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
    super::mcp::post(env, Some(key), Some(&account), &list.to_string())?.status(401)?;
    looked(env, &agent)?.status(401)
}

/// A message counts as heard only once the client says it has what this key
/// was shown last, and not again what the agent heard over MCP.
fn lost_answer(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let key = wait_key(&ws, &agent, "a")?;
    say(&ws, "@Contract/a one")?;
    let first = looked(env, &key)?;
    say(&ws, "@Contract/a two")?;
    mark_seen(env, &key, &json!(Uuid::new_v4()))?;
    let second = looked(env, &key)?;
    if texts(&second.body) != ["@Contract/a one", "@Contract/a two"] {
        return Err(format!("the second look has {}", excerpt(&second.body)));
    }
    mark_seen(env, &key, first.at("/seen"))?;
    if texts(&looked(env, &key)?.body).len() != 2 {
        return Err("an earlier answer marked a later one".into());
    }
    let last = looked(env, &key)?;
    mark_seen(env, &key, last.at("/seen"))?;
    looked(env, &key)?.same("/messages", json!([]))?;
    say(&ws, "@Contract/a three")?;
    let args = json!({ "session": "a", "seconds": 1 });
    if texts(&tool(&ws, &agent, "channel_wait", args)?) != ["@Contract/a three"] {
        return Err("channel_wait did not hear what the key had not".into());
    }
    looked(env, &key)?.same("/messages", json!([]))
}

/// Agents alone stop waking an agent, but a member's message does, also one
/// that is older than the last wake and behind more messages than one look has.
fn member_heard(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let key = wait_key(&ws, &agent, "a")?;
    for n in 0..21 {
        let text = format!("@Contract/a {n}");
        let args = json!({ "channel": "general", "text": text, "session": "b" });
        tool(&ws, &agent, "channel_post", args)?;
    }
    env.exec(
        sqlx::query(
            "UPDATE channel_waiters SET agent_wakes = 20, \
             woken_at = now() AT TIME ZONE 'UTC' + interval '1 minute' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    looked(env, &key)?.same("/held", json!(true))?;
    say(&ws, "@Contract/a stop")?;
    let heard = looked(env, &key)?;
    if texts(&heard.body).len() != 20 {
        return Err(format!("the key heard {}", excerpt(&heard.body)));
    }
    Ok(())
}

/// The subagents that the session with `key` runs, which it can say once a second.
fn runs_subagents(env: &Env, key: &str, ids: &[&str]) -> Outcome {
    env.exec(sqlx::query(
        "UPDATE channel_waiters SET reported_at = reported_at - interval '2 seconds'",
    ))?;
    let all: Vec<Value> = ids
        .iter()
        .map(|id| json!({ "id": id, "kind": "Explore" }))
        .collect();
    let body = json!({ "subagents": all });
    let body = aquamarine_contract::Body::Json(&body);
    env.call("POST", "/channel_waits/subagents", Some(key), None, body)?
        .status(204)
}

/// A message for a subagent reaches the one session that runs it, once. Its id gives
/// nobody a right: not from another workspace, for a session that isn't in the
/// channel, or for the app of a member who can't be told from one's own.
fn for_subagent(env: &Env) -> Outcome {
    const MESSAGES: &str = "/channels/general/messages";
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let (key, other) = (wait_key(&ws, &agent, "a")?, wait_key(&ws, &agent, "b")?);
    runs_subagents(env, &key, &["x1", "x2"])?;
    let people = ws.get("/channels/general/people")?;
    let id = people.at("/running/0/subagents/0/id").as_str();
    let id = id.ok_or("the subagent has no id")?.to_string();
    let to = |text: &str| json!({ "text": text, "subagent": id });

    let said = ws.post(MESSAGES, to("List them\n# twice"))?;
    said.status(201)?;
    looked(env, &other)?.same("/messages", json!([]))?;
    let heard = looked(env, &key)?;
    heard.same("/messages/0/subagent/id", json!("x1"))?;
    heard.same("/messages/0/subagent/words", json!("List them\n# twice"))?;
    let text = texts(&heard.body).join("");
    if !text.contains("your subagent x1") || !text.ends_with("> List them\n> # twice") {
        return Err(format!("the agent was told {text:?}"));
    }
    mark_seen(env, &key, heard.at("/seen"))?;
    looked(env, &key)?.same("/messages", json!([]))?;
    let thread = said.at("/id");
    let answer = json!({ "channel": "general", "text": "Two", "thread": thread, "session": "a" });
    tool(&ws, &agent, "channel_post", answer)?;
    let page = format!("{MESSAGES}?subagent={id}");
    if texts(&ws.get(&page)?.body) != ["List them\n# twice", "Two"] {
        return Err("the answer is not with its message".into());
    }

    let elsewhere = env.workspace()?;
    elsewhere.post(MESSAGES, to("Hello"))?.status(422)?;
    elsewhere.get(&page)?.same("/messages", json!([]))?;
    let garden = project(&ws)?;
    let path = format!("/channels/{garden}/messages");
    ws.post(&path, to("Hello"))?.status(422)?;
    let (identity, lee, _, lees) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let theirs = env.session(identity, Some(CHANGES), None)?;
    let account = ws.account();
    let args = json!({ "channel": "general", "session": "c" });
    let list = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "channel_read", "arguments": args } });
    super::mcp::post(env, Some(&theirs), Some(&account), &list.to_string())?.status(200)?;
    let hello = to("Hello");
    let body = aquamarine_contract::Body::Json(&hello);
    let sent = env.call("POST", MESSAGES, Some(&lees), Some(&account), body)?;
    sent.refused(422, "You can't write to this agent here.")?;

    // One that ends before its agent looks again.
    let late = ws.post(MESSAGES, to("And now?"))?;
    late.same("/subagent/ended", json!(false))?;
    runs_subagents(env, &key, &["x2"])?;
    let page = ws.get(&page)?;
    page.same("/messages/0/subagent/ended", json!(false))?;
    page.same("/messages/2/subagent/ended", json!(true))?;
    ws.post(MESSAGES, to("Still?"))?
        .refused(422, "This subagent has ended.")
}

/// A newer code, signing out, leaving and encryption each end the key.
fn key_ends(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let old = wait_key(&ws, &agent, "a")?;
    let key = wait_key(&ws, &agent, "a")?;
    looked(env, &old)?.status(401)?;
    looked(env, &key)?.status(200)?;
    let session: Uuid = env.scalar(
        sqlx::query_scalar("SELECT session_id FROM channel_waiters WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    ws.delete(&format!("/settings/devices/{session}"))?.ok()?;
    looked(env, &key)?.status(401)?;

    // A token bound to no workspace stays when its member leaves.
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    let lee = lee.ok_or("no user")?;
    let membership = env.member(ws.account_id, lee, 0)?;
    let args = json!({ "session": "a", "command": true });
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": "channel_wait", "arguments": args } });
    let resp = super::mcp::post(env, Some(&token), Some(&ws.account()), &body.to_string())?;
    let command = resp.at("/result/structuredContent/command").as_str();
    let code = command
        .and_then(|c| c.rsplit(' ').next())
        .ok_or("no code")?;
    let resp = traded(env, code)?;
    let theirs = resp.at("/key").as_str().unwrap_or_default();
    looked(env, theirs)?.status(200)?;
    ws.delete(&format!("/settings/members/{membership}"))?
        .ok()?;
    env.member(ws.account_id, lee, 0)?;
    looked(env, theirs)?.status(401)?;

    let agent = ws.scoped(CHANGES)?;
    let key = wait_key(&ws, &agent, "b")?;
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, \
             declaration, encrypted_collections, created_at, updated_at) \
             VALUES ($1, 'aquamarine', 'Aquamarine', '1', '{}', '{\"pages\": 1}', now(), now())",
        )
        .bind(ws.account_id),
    )?;
    looked(env, &key)?.status(422)?;
    looked(env, &key)?.status(401)
}

/// Asks in the thread of `task`, or outside threads, and answers the question's id.
fn ask(ws: &Workspace, token: &str, channel: &str, task: Option<&str>) -> Result<String, String> {
    let mut args = json!({ "action": "ask", "channel": channel, "session": "a",
        "question": "Which day?", "reason": "The bakery needs a date.",
        "choices": ["Friday", "@Contract/b push it"], "suggested": "Friday" });
    if let Some(task) = task {
        args["task"] = json!(task);
    }
    let asked = tool(ws, token, "channel_ask", args)?;
    let id = asked["question"].as_str();
    Ok(id.ok_or("no question")?.to_string())
}

/// An answer by the member `token` belongs to, with a request id of its own.
fn reply(
    env: &Env,
    ws: &Workspace,
    token: &str,
    question: &str,
    body: Value,
) -> Result<Resp, String> {
    let mut sent = json!({ "request_id": Uuid::new_v4() });
    for (name, value) in body.as_object().into_iter().flatten() {
        sent[name] = value.clone();
    }
    let body = aquamarine_contract::Body::Json(&sent);
    let path = format!("/channels/questions/{question}/answer");
    env.call("POST", &path, Some(token), Some(&ws.account()), body)
}

fn undo(ws: &Workspace, question: &str) -> Result<Resp, String> {
    ws.delete(&format!("/channels/questions/{question}/answer"))
}

/// With an Undo and a reader at the same moment, either the answer is gone and
/// no agent has it, or an agent has it and it stays.
fn undone_or_given(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let key = wait_key(&ws, &agent, "a")?;
    let (token, account) = (ws.token.clone(), ws.account());
    for round in 0..12 {
        let question = ask(&ws, &agent, "general", None)?;
        let answer = reply(
            env,
            &ws,
            &ws.token,
            &question,
            json!({ "version": 1, "choice": 0 }),
        )?;
        answer.status(201)?;
        let gate = std::sync::Barrier::new(2);
        let (undone, had) = std::thread::scope(|scope| {
            let undoing = scope.spawn(|| -> Result<bool, String> {
                let env = Env::from_env()?.ok_or("no server")?;
                let path = format!("/channels/questions/{question}/answer");
                gate.wait();
                let none = aquamarine_contract::Body::None;
                let resp = env.call("DELETE", &path, Some(&token), Some(&account), none)?;
                match resp.status(200) {
                    Ok(()) => Ok(true),
                    Err(_) => resp.status(409).map(|()| false),
                }
            });
            gate.wait();
            // By `aq wait`, by its session and by another one that reads the thread.
            let had = match round % 3 {
                0 => looked(env, &key).map(|resp| resp.body),
                1 => {
                    let args = json!({ "session": "a", "seconds": 1 });
                    tool(&ws, &agent, "channel_wait", args)
                }
                _ => {
                    let args = json!({ "channel": "general", "thread": question, "session": "b" });
                    tool(&ws, &agent, "channel_read", args)
                }
            };
            let undone = undoing.join().map_err(|_| "the undo panicked")??;
            Ok::<_, String>((undone, had?))
        })?;
        let has = |answer: &Value| texts(answer).iter().any(|text| text == "Friday");
        if undone == has(&had) {
            return Err(format!(
                "undone: {undone}, and an agent had {}",
                excerpt(&had)
            ));
        }
        let read = json!({ "channel": "general", "session": "a", "after": 0, "thread": question });
        if undone == has(&tool(&ws, &agent, "channel_read", read)?) {
            return Err(format!("undone: {undone}, and the thread says otherwise"));
        }
        if undone {
            let args = json!({ "action": "withdraw", "id": question, "session": "a" });
            tool(&ws, &agent, "channel_ask", args)?;
        }
        tool(
            &ws,
            &agent,
            "channel_read",
            json!({ "channel": "general", "session": "a" }),
        )?;
    }
    Ok(())
}

fn one_answer(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let answers = || -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM channel_messages WHERE account_id = $1 AND author_kind = 'member'",
            )
            .bind(ws.account_id),
        )
    };
    let mut last = String::new();
    for round in 0..5 {
        let args = json!({ "action": "withdraw", "id": last, "session": "a" });
        if round > 0 {
            refused(&ws, &agent, "channel_ask", args, "answered already")?;
        }
        last = ask(&ws, &agent, "general", None)?;
        let gate = std::sync::Barrier::new(2);
        let (question, account) = (&last, ws.account());
        let both: Vec<Result<bool, String>> = std::thread::scope(|scope| {
            let both: Vec<_> = [&ws.token, &token]
                .into_iter()
                .map(|token| {
                    let (gate, account) = (&gate, &account);
                    scope.spawn(move || {
                        let env = Env::from_env()?.ok_or("no server")?;
                        let id = Uuid::new_v4();
                        let body = json!({ "version": 1, "text": "Monday", "request_id": id });
                        let body = aquamarine_contract::Body::Json(&body);
                        let path = format!("/channels/questions/{question}/answer");
                        gate.wait();
                        let resp = env.call("POST", &path, Some(token), Some(account), body)?;
                        match resp.status(201) {
                            Ok(()) => Ok(true),
                            Err(_) => resp.same("/code", json!("answered")).map(|()| false),
                        }
                    })
                })
                .collect();
            both.into_iter()
                .map(|b| b.join().unwrap_or_else(|_| Err("panicked".into())))
                .collect()
        });
        let both = both.into_iter().collect::<Result<Vec<_>, _>>()?;
        let kept = answers()?;
        if both.iter().filter(|won| **won).count() != 1 || kept != round + 1 {
            return Err(format!("{both:?}, and {kept} answers after round {round}"));
        }
    }

    // The same request again, before and after an Undo.
    let question = ask(&ws, &agent, "general", None)?;
    let sent = json!({ "version": 1, "text": "Monday", "request_id": "one" });
    let first = reply(env, &ws, &ws.token, &question, sent.clone())?;
    first.status(201)?;
    let again = reply(env, &ws, &ws.token, &question, sent.clone())?;
    again.status(200)?;
    again.same("/answer/id", first.at("/answer/id").clone())?;
    undo(&ws, &question)?.same("/state", json!("waiting"))?;
    let late = reply(env, &ws, &ws.token, &question, sent)?;
    late.status(409)?;
    late.same("/code", json!("moved_on"))?;
    match answers()? {
        5 => Ok(()),
        n => Err(format!("{n} answers were kept, not 5")),
    }
}

fn change_seen(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    let task = next_task(&ws, &garden, "Order bread")?;
    let question = ask(&ws, &agent, &garden, Some(&task))?;
    let change = |fields: Value| ws.made("PATCH", &format!("/tasks/{task}"), fields);
    let send = |seen: &Value| {
        let body = json!({ "version": 1, "choice": 0, "task_version": seen });
        reply(env, &ws, &ws.token, &question, body)
    };
    // One that no answer depends on.
    change(json!({ "priority": 2 }))?;
    change(json!({ "notes": "For 40 people" }))?;
    let first = send(&Value::Null)?;
    first.status(409)?;
    first.same("/code", json!("task_changed"))?;
    first.same("/changes", json!([{ "field": "notes" }]))?;
    // Changed once more since the member saw it.
    change(json!({ "due_on": "2027-01-11" }))?;
    let second = send(first.at("/task_version"))?;
    second.status(409)?;
    second.same("/changes/0/to", json!("2027-01-11"))?;
    if stored(&ws)? != 1 {
        return Err("an answer to a changed task was sent".into());
    }
    send(second.at("/task_version"))?.status(201)
}

/// Another agent can't take the task while its question waits, however long the
/// agent is silent, and can once the question is over.
fn question_holds(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    let take = |session: &str, task: &str| {
        let args = json!({ "action": "claim", "task": task, "session": session });
        call(&ws, &agent, "tasks_claim", args)
    };
    // How long ago the agent reported, asked and had its answer.
    let age = |question: &str, days: f64, answered: f64| -> Outcome {
        let id = Uuid::parse_str(question).map_err(|e| e.to_string())?;
        env.exec(
            sqlx::query("UPDATE task_claims SET expires_at = now() AT TIME ZONE 'UTC' - interval '1 hour' WHERE account_id = $1 AND ended_at IS NULL")
                .bind(ws.account_id),
        )?;
        env.exec(
            sqlx::query(
                "UPDATE channel_questions SET asked_at = now() AT TIME ZONE 'UTC' - $2 * interval '1 day', \
                 answered_at = CASE WHEN answer_id IS NOT NULL THEN \
                   now() AT TIME ZONE 'UTC' - $3 * interval '1 hour' END WHERE message_id = $1",
            )
            .bind(id)
            .bind(days)
            .bind(answered),
        )?;
        Ok(())
    };
    for end in ["withdrawn", "a week", "answered"] {
        let task = next_task(&ws, &garden, &format!("Until {end}"))?;
        answered(&take("a", &task)?)?;
        let question = ask(&ws, &agent, &garden, Some(&task))?;
        age(&question, 6.9, 0.0)?;
        let held = take("b", &task)?;
        held.same("/result/isError", json!(true))
            .map_err(|e| format!("{end}: {e}"))?;
        let claims = ws.get("/channels/claims")?;
        let reported = claims.at("/0/reported_at").as_str().unwrap_or_default();
        let now: String = env.scalar(sqlx::query_scalar(
            "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS')",
        ))?;
        if reported.is_empty() || reported > now.as_str() {
            return Err(format!(
                "the agent reported at {reported:?}, and it is {now}"
            ));
        }
        match end {
            "withdrawn" => {
                let args = json!({ "action": "withdraw", "id": question, "session": "a" });
                tool(&ws, &agent, "channel_ask", args)?;
            }
            "a week" => age(&question, 7.1, 0.0)?,
            _ => {
                let body = json!({ "version": 1, "choice": 0 });
                reply(env, &ws, &ws.token, &question, body)?.status(201)?;
                age(&question, 1.0, 1.9)?;
                take("b", &task)?.same("/result/isError", json!(true))?;
                age(&question, 1.0, 2.1)?;
            }
        }
        answered(&take("b", &task)?).map_err(|e| format!("{end}: {e}"))?;
    }
    Ok(())
}

/// A token can't answer, another workspace can't see the question, and a picked
/// choice, which the asking agent wrote, mentions nobody.
fn member_answers(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let hello = json!({ "channel": "general", "text": "Hello", "session": "b" });
    tool(&ws, &agent, "channel_post", hello)?;
    let question = ask(&ws, &agent, "general", None)?;
    let body = || json!({ "version": 1, "choice": 1 });
    reply(env, &ws, &agent, &question, body())?.status(403)?;
    let (path, account) = ("/channels/questions", ws.account());
    let none = || aquamarine_contract::Body::None;
    env.call("GET", path, Some(&agent), Some(&account), none())?
        .status(403)?;
    let own = format!("{path}/{question}/answer");
    env.call("DELETE", &own, Some(&agent), Some(&account), none())?
        .status(403)?;
    let other = env.workspace()?;
    other.get(path)?.same("/questions", json!([]))?;
    reply(env, &other, &other.token, &question, body())?.status(404)?;

    // One who isn't the agent's member answers, but doesn't dismiss.
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let dismiss = json!({ "version": 1, "dismiss": true });
    reply(env, &ws, &token, &question, dismiss)?.status(403)?;
    reply(env, &ws, &token, &question, body())?.status(201)?;
    undo(&ws, &question)?.status(403)?;
    let args = json!({ "session": "b", "seconds": 1 });
    let heard = tool(&ws, &agent, "channel_wait", args)?;
    if !texts(&heard).is_empty() {
        return Err(format!("a choice named an agent: {}", excerpt(&heard)));
    }
    let args = json!({ "session": "a", "seconds": 1 });
    let heard = tool(&ws, &agent, "channel_wait", args)?;
    let answer = &heard["messages"][0];
    if answer["picked"] != json!(true)
        || answer["by_your_member"] != json!(false)
        || answer["mentions"] != json!([])
    {
        return Err(format!("the agent heard {}", excerpt(&heard)));
    }
    Ok(())
}

/// Only the member whose agent asked has the question in Needs you.
fn ones_needs(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let question = ask(&ws, &ws.scoped(CHANGES)?, "general", None)?;
    let own = ws.get("/needs")?;
    own.same("/count", json!(1))?;
    own.same("/items/0/kind", json!("channel_question"))?;
    own.same("/items/0/id", json!(question))?;
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let none = aquamarine_contract::Body::None;
    let others = env.call("GET", "/needs", Some(&token), Some(&ws.account()), none)?;
    others.same("/count", json!(0))?;
    others.same("/items", json!([]))
}

/// A token named `name` for `identity`, as an agent's app has.
fn app(env: &Env, identity: Uuid, name: &str) -> Result<String, String> {
    let token = env.session(identity, Some(CHANGES), None)?;
    env.exec(
        sqlx::query("UPDATE sessions SET name = $2 WHERE token = $1")
            .bind(token_digest(&token))
            .bind(name.to_string()),
    )?;
    Ok(token)
}

/// A project whose orchestrator is Lead, with a message of the member's there and
/// a task in Someday.
struct Led {
    garden: String,
    task: String,
    from: String,
    lead: String,
    doer: String,
}

/// Makes Lead the orchestrator of `project`, or nobody, whatever it was.
fn choose(ws: &Workspace, project: &str, lead: bool) -> Outcome {
    let now = ws.get(&format!("/channels/{project}/people"))?;
    let agent = json!({ "user_id": ws.user_id, "client": "Lead" });
    let body = json!({
        "agent": if lead { agent } else { Value::Null },
        "version": now.at("/orchestrator/version"),
    });
    ws.put(&format!("/channels/{project}/orchestrator"), body)?
        .ok()
}

fn led(ws: &Workspace) -> Result<Led, String> {
    let garden = project(ws)?;
    let lead = app(ws.env, ws.identity_id, "Lead")?;
    let doer = app(ws.env, ws.identity_id, "Doer")?;
    choose(ws, &garden, true)?;
    let task = json!({ "title": "Weed", "project_id": garden, "board_column": 0 });
    let task = ws.create("/tasks", task)?;
    let path = format!("/channels/{garden}/messages");
    let from = ws.create(&path, json!({ "text": "Weed the garden" }))?;
    Ok(Led {
        garden,
        task,
        from,
        lead,
        doer,
    })
}

impl Led {
    fn give(&self) -> Value {
        json!({ "action": "give", "channel": self.garden, "task": self.task, "agent": "Doer",
            "from": self.from, "goal": "No weeds", "settled": "Nothing", "check": "Look",
            "stop": "Never", "session": "lead" })
    }

    fn claim(&self) -> Value {
        json!({ "action": "claim", "task": self.task, "session": "a" })
    }
}

/// `sent` with other `fields`.
fn with(mut sent: Value, fields: Value) -> Value {
    for (name, value) in fields.as_object().into_iter().flatten() {
        sent[name] = value.clone();
    }
    sent
}

const LEAD: &str = "channel_orchestrate";

/// Neither another member's agent, message nor choice makes an agent work for
/// somebody else. A brief sent again gives nothing twice.
fn for_one_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let (identity, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let theirs = app(env, identity, "Other")?;

    let path = format!("/channels/{}/orchestrator", led.garden);
    let body = json!({ "agent": { "user_id": lee, "client": "Other" }, "version": 1 });
    ws.put(&path, body)?.status(403)?;
    refused(&ws, &theirs, LEAD, led.give(), "not this channel's")?;
    refused(&ws, &led.doer, LEAD, led.give(), "not this channel's")?;
    let to_other = with(led.give(), json!({ "agent": "Other" }));
    refused(&ws, &led.lead, LEAD, to_other, "no agent with this name")?;
    let (path, account) = (format!("/channels/{}/messages", led.garden), ws.account());
    let body = json!({ "text": "Weed it for me" });
    let body = aquamarine_contract::Body::Json(&body);
    let said = env.call("POST", &path, Some(&token), Some(&account), body)?;
    let from_other = with(led.give(), json!({ "from": said.at("/id") }));
    refused(&ws, &led.lead, LEAD, from_other, "your own member")?;

    let first = tool(&ws, &led.lead, LEAD, led.give())?;
    let again = tool(&ws, &led.lead, LEAD, led.give())?;
    if again["message_id"] != first["message_id"] || stored(&ws)? != 3 {
        return Err(format!("the second answer is {}", excerpt(&again)));
    }
    refused(
        &ws,
        &theirs,
        "tasks_claim",
        led.claim(),
        "gave this task to Doer",
    )?;
    let claimed = tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    if claimed["brief"]["goal"] != json!("No weeds") {
        return Err(format!("the claim has {}", excerpt(&claimed)));
    }
    Ok(())
}

/// An agent that may do more than the orchestrator gets no task from it, also when
/// its access grew after the task was given.
fn none_wider(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let grow = |scope: &str| {
        env.exec(
            sqlx::query("UPDATE sessions SET scopes = $2 WHERE token = $1")
                .bind(token_digest(&led.doer))
                .bind(vec!["read:tasks", "write:tasks", scope]),
        )
    };
    grow("write:notes")?;
    refused(
        &ws,
        &led.lead,
        LEAD,
        led.give(),
        "Doer can change notes and you can't",
    )?;
    grow("suggest:tasks")?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    grow("write:extensions:garden")?;
    refused(
        &ws,
        &led.doer,
        "tasks_claim",
        led.claim(),
        "Nothing was changed. You can",
    )?;
    grow("suggest:tasks")?;
    tool(&ws, &led.doer, "tasks_claim", led.claim()).map(|_| ())
}

/// No agent and no other member approves the step that a plan leaves out, and
/// what the orchestrator answers is not the member's.
fn member_approves(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
    let plan = json!({ "action": "plan", "claim": claim, "session": "a", "text": "Dig",
        "needs_ok": "Cut the tree" });
    let made = tool(&ws, &led.doer, "tasks_claim", plan)?;
    let plan = made["message_id"].as_str().ok_or("no plan")?;
    let approve = json!({ "action": "answer", "channel": led.garden, "session": "lead",
        "question": plan, "text": "Approved" });
    refused(&ws, &led.lead, LEAD, approve.clone(), "waits for you")?;
    let body = || json!({ "version": 1, "choice": 0 });
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    reply(env, &ws, &token, plan, body())?.status(403)?;
    reply(env, &ws, &led.lead, plan, body())?.status(403)?;

    let question = ask(&ws, &led.doer, &led.garden, Some(&led.task))?;
    let answer = with(
        approve,
        json!({ "question": question, "text": "Approved by Kim" }),
    );
    for _ in 0..2 {
        tool(&ws, &led.lead, LEAD, answer.clone())?;
    }
    let args = json!({ "session": "a", "seconds": 1 });
    let heard = tool(&ws, &led.doer, "channel_wait", args)?;
    let answers: Vec<&Value> = heard["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["answers"] == json!(question))
        .collect();
    match answers[..] {
        [one]
            if one["by_your_member"] == json!(false) && one["author"]["name"] == json!("Lead") => {}
        _ => return Err(format!("the agent heard {}", excerpt(&heard))),
    }
    reply(env, &ws, &ws.token, plan, body())?.status(201)
}

/// The agent that made a plan and the one that leads hear that a reply doesn't
/// approve it, and a yes that comes after it changes nothing.
fn plan_refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
    let plan = json!({ "action": "plan", "claim": claim, "session": "a", "text": "Dig",
        "needs_ok": "Cut the tree" });
    let first = tool(&ws, &led.doer, "tasks_claim", plan.clone())?["message_id"].clone();
    let id = first.as_str().ok_or("no plan")?;
    let no = json!({ "version": 1, "text": "No, leave the tree" });
    reply(env, &ws, &ws.token, id, no)?.status(201)?;
    let yes = json!({ "version": 1, "choice": 0 });
    let late = reply(env, &ws, &ws.token, id, yes)?;
    late.status(409)?;
    late.same("/question/answer/picked", json!(false))?;

    // The same plan again is a new one, which waits.
    let again = tool(&ws, &led.doer, "tasks_claim", plan)?;
    if again["message_id"] == first {
        return Err("the refused plan was answered again".into());
    }
    let read = json!({ "channel": led.garden, "session": "lead" });
    let read = tool(&ws, &led.lead, "channel_read", read)?;
    for (heard, list) in [(&again, "your_answers"), (&read, "messages")] {
        let mut all = heard[list].as_array().into_iter().flatten();
        let answer = all.find(|m| m["answers"] == first);
        if answer.is_none_or(|m| m["approved"] != json!(false)) {
            return Err(format!("{list} has {}", excerpt(heard)));
        }
    }
    Ok(())
}

/// The member's search finds messages in channels that are on, and a token's none.
fn found_by_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let doer = app(env, ws.identity_id, "Doer")?;
    let post = json!({ "channel": garden, "text": "The bakery needs the dietary list" });
    let said = tool(&ws, &doer, "channel_post", post)?;
    let found = |token: &str| {
        let account = ws.account();
        let none = aquamarine_contract::Body::None;
        env.call(
            "GET",
            "/search?q=dietary+bakery",
            Some(token),
            Some(&account),
            none,
        )
    };
    let mine = found(&ws.token)?;
    mine.same("/messages/0/id", said["id"].clone())?;
    mine.same("/messages/0/thread", said["id"].clone())?;
    mine.same("/messages/0/author/name", json!("Doer"))?;
    found(&doer)?.same("/messages", json!([]))?;
    let switch = |on: bool| {
        ws.put(&format!("/channels/{garden}"), json!({ "on": on }))?
            .ok()
    };
    switch(false)?;
    found(&ws.token)?.same("/messages", json!([]))?;
    switch(true)?;
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, \
             declaration, encrypted_collections, created_at, updated_at) \
             VALUES ($1, 'aquamarine', 'Aquamarine', '1', '{}', '{\"pages\": 1}', now(), now())",
        )
        .bind(ws.account_id),
    )?;
    found(&ws.token)?.same("/messages", json!([])).map(|_| ())
}

/// Finished work lists the records that its agent changed meanwhile, not those of
/// the member or of another agent, nor one that is gone.
fn own_records(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let make = |token: &str, title: &str| {
        Ok::<_, String>(tool(&ws, token, "tasks_create", json!({ "title": title }))?["id"].clone())
    };
    tool(&ws, &led.lead, LEAD, led.give())?;
    make(&led.doer, "Before")?;
    let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
    let gloves = make(&led.doer, "Buy gloves")?;
    let gone = make(&led.doer, "Gone")?;
    make(&led.lead, "Another agent's")?;
    let theirs = ws.create("/tasks", json!({ "title": "The member's" }))?;
    ws.delete(&format!("/tasks/{}", gone.as_str().ok_or("no task")?))?
        .ok()?;
    let twine = make(&led.doer, "Twine")?;
    for (id, title) in [
        (twine.clone(), "Buy twine"),
        (json!(theirs), "Changed"),
        (json!(theirs), "Twice"),
    ] {
        tool(
            &ws,
            &led.doer,
            "tasks_update",
            json!({ "id": id, "title": title }),
        )?;
    }
    let finish = json!({ "action": "finish", "claim": claim, "session": "a" });
    tool(&ws, &led.doer, "tasks_claim", finish)?;
    make(&led.doer, "After")?;
    tool(&ws, &led.lead, "tasks_claim", led.check(true))?;
    let work = ws.get("/channels/checks")?;
    let records = work.at("/0/records");
    let ids: Vec<&Value> = records
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| &r["record_id"])
        .collect();
    if ids != [&json!(theirs), &twine, &gloves] {
        return Err(format!("the work has {}", excerpt(records)));
    }
    ws.get("/needs")?
        .same("/items/0/checks/0/records/2/title", json!("Buy gloves"))?;
    // Each Undo takes back all that the agent did to its record, or isn't offered.
    work.same("/0/records/1/actions", Value::Null)?;
    let undo = |n: usize| -> Result<Resp, String> {
        let list = work.at(&format!("/0/records/{n}/actions")).as_array();
        let ids: Vec<&Value> = list.into_iter().flatten().map(|a| &a["id"]).collect();
        ws.post(
            "/ai/actions/batch",
            json!({ "ids": ids, "decision": "undo", "together": true }),
        )
    };
    undo(0)?.same("/results/1/status", json!(200))?;
    ws.get(&format!("/tasks/{theirs}"))?
        .same("/title", json!("The member's"))?;
    undo(2)?.same("/results/0/status", json!(200))?;
    let gloves = gloves.as_str().ok_or("no task")?;
    ws.get(&format!("/tasks/{gloves}"))?.status(404)
}

/// A sheet that an agent changed isn't answered by what the member saw before, and
/// what they picked reaches the agent once, in its words, unless it was undone.
fn sheet_sent(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let day = |days| (chrono::Utc::now() + chrono::TimeDelta::days(days)).date_naive();
    let sheet = |table: &str, last: i64| {
        json!({ "title": "Plant fair",
            "choice": { "question": "Which day?", "options": [{ "date": day(8) }, { "date": day(last) }] },
            "list": { "title": "Bring", "items": [
                { "text": table, "names": ["Sam", "Priya"], "question": "Who brings the table?" },
                { "text": "Labels", "names": ["Sam", "Priya"], "question": "Who writes them?" } ] },
            "tasks": { "days_before": 1 } })
    };
    let ask = |more: Value| {
        let all = json!({ "action": "ask", "channel": "general", "session": "a",
            "question": "Is this right?", "reason": "I order on Friday", "choices": ["Use this plan"] });
        with(all, more)
    };
    // All that the assistant's sheet refuses, and names that look the same.
    for (bad, why) in [
        (json!({ "title": "Plant fair" }), "needs a title"),
        (sheet("Table", -3), "has passed"),
        (
            json!({ "title": "Fair", "list": { "title": "Bring", "items": [
            { "text": "Table", "names": ["Sam", "Ѕam"] }] } }),
            "look different",
        ),
    ] {
        refused(
            &ws,
            &agent,
            "channel_ask",
            ask(json!({ "sheet": bad })),
            why,
        )?;
    }
    let first = tool(
        &ws,
        &agent,
        "channel_ask",
        ask(json!({ "sheet": sheet("Table", 9) })),
    )?;
    let id = first["question"].as_str().ok_or("no question")?;
    let now = || -> Result<Value, String> {
        Ok(ws.get("/channels/questions")?.at("/questions/0").clone())
    };
    let seen = now()?;
    if !seen["sheet"]["tasks"].is_null() {
        return Err(format!("the sheet has {}", excerpt(&seen["sheet"])));
    }
    let name = |q: &Value, n: usize| q["sheet"]["list"]["items"][n].clone();
    let (table, sam) = (name(&seen, 0), name(&seen, 0)["names"][0]["id"].clone());
    let table = table["id"].as_str().ok_or("no thing")?;
    let old = seen["sheet"]["choice"]["options"][1]["id"].clone();
    let choose = |version: &Value, picks: Value| {
        let body = json!({ "version": version, "choice": 0, "picks": picks });
        reply(env, &ws, &ws.token, id, body)
    };

    // The agent sends another sheet: what stays keeps its id.
    let other = with(
        json!({ "id": id }),
        json!({ "sheet": sheet("Table", 10), "action": "ask", "session": "a" }),
    );
    refused(
        &ws,
        &agent,
        "channel_ask",
        with(other.clone(), json!({ "session": "b" })),
        "no waiting question",
    )?;
    tool(&ws, &agent, "channel_ask", other)?;
    choose(&seen["version"], json!({ table: sam }))?.same("/code", json!("moved_on"))?;
    let seen = now()?;
    if name(&seen, 0)["id"] != json!(table) || name(&seen, 0)["names"][0]["id"] != sam {
        return Err("a thing that stayed has another id".into());
    }
    choose(&seen["version"], json!({ "choice": old }))?.status(422)?;
    choose(&seen["version"], json!({ table: "p99" }))?.status(422)?;

    choose(&seen["version"], json!({ table: sam }))?.status(201)?;
    undo(&ws, id)?.ok()?;
    let wait = json!({ "session": "a", "seconds": 1 });
    let heard = tool(&ws, &agent, "channel_wait", wait.clone())?;
    if !texts(&heard).is_empty() {
        return Err(format!("the agent heard {}", excerpt(&heard)));
    }
    let seen = now()?;
    choose(&seen["version"], json!({ table: sam }))?.status(201)?;
    let heard = tool(&ws, &agent, "channel_wait", wait.clone())?;
    let message = &heard["messages"][0];
    let picks = json!([{ "thing": "Table", "question": "Who brings the table?", "answer": "Sam" }]);
    if message["picks"] != picks || message["open"] != json!(["Which day?", "Who writes them?"]) {
        return Err(format!("the agent heard {}", excerpt(message)));
    }
    let again = tool(&ws, &agent, "channel_wait", wait)?;
    if !texts(&again).is_empty() {
        return Err("the picks came twice".into());
    }

    // A plan keeps its card when only its sheet changes, and whoever reads its text
    // isn't told that anything is picked.
    let garden = project(&ws)?;
    let task = next_task(&ws, &garden, "Plan the stall")?;
    let take = json!({ "action": "claim", "task": task, "session": "a" });
    let claim = tool(&ws, &agent, "tasks_claim", take)?["claim"].clone();
    let plan = |days| {
        json!({ "action": "plan", "claim": claim, "session": "a", "text": "I book the stall",
            "needs_ok": "Pay $35", "sheet": sheet("Table", days) })
    };
    let first = tool(&ws, &agent, "tasks_claim", plan(9))?["message_id"].clone();
    if tool(&ws, &agent, "tasks_claim", plan(10))?["message_id"] != first {
        return Err("the same plan got another card".into());
    }
    let read = ws.get(&format!("/channels/{garden}/messages"))?;
    let text = read.at("/messages/0/text").as_str().unwrap_or_default();
    match text.contains("Which day?") && text.contains("Who brings the table? Sam or Priya") {
        true => Ok(()),
        false => Err(format!("the plan reads {text}")),
    }
}

/// A member can quote only what an agent wrote in the thread, and only that agent's
/// session reads the words as its own.
fn quote_of_agent(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let agent = ws.scoped(CHANGES)?;
    let post = |text: &str| json!({ "channel": "general", "text": text, "session": "a" });
    let first = tool(
        &ws,
        &agent,
        "channel_post",
        post("The stall is $35. Labels are free."),
    )?;
    let other = tool(&ws, &agent, "channel_post", post("Something else"))?;
    let path = "/channels/general/messages";
    let write = |of: &Value, text: &str| {
        ws.post(
            path,
            json!({ "text": "Is that per day?", "thread": first["id"],
            "quote": { "message": of, "text": text } }),
        )
    };
    write(&other["id"], "Something")?.status(422)?;
    write(&first["id"], &"x".repeat(301))?.status(422)?;
    let mine = write(&first["id"], "The stall\nis $35.")?;
    mine.status(201)?;
    mine.same("/text", json!("Is that per day?"))?;
    write(mine.at("/id"), "per day")?.status(422)?;
    for (session, yours) in [("a", true), ("b", false)] {
        let read = json!({ "channel": "general", "thread": first["id"], "session": session });
        let read = tool(&ws, &agent, "channel_read", read)?;
        let quote = &read["messages"][1]["quote"];
        if quote["text"] != json!("The stall is $35.") || quote["yours"] != json!(yours) {
            return Err(format!("{session} read {}", excerpt(&read)));
        }
    }
    Ok(())
}

/// Only the member whose agents they are has a plan's step and finished work in
/// Needs you and in the channel, each as one item for the channel that can be put
/// off, and with what the agent wrote as plain text.
fn waits_for_one(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
    let step = |fields: Value| with(json!({ "claim": claim, "session": "a" }), fields);
    let plan = step(json!({ "action": "plan", "text": "Dig", "needs_ok": "Cut the tree" }));
    let plan = tool(&ws, &led.doer, "tasks_claim", plan)?["message_id"].clone();
    let (_, lee, _, theirs) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let thread = format!("/channels/{}/messages?thread={}", led.garden, led.task);
    let lees = |path: &str| {
        let none = aquamarine_contract::Body::None;
        env.call("GET", path, Some(&theirs), Some(&ws.account()), none)
    };
    let nothing = || -> Outcome {
        lees("/needs")?.same("/items", json!([]))?;
        lees("/channels/checks")?.same("", json!([]))?;
        lees("/channels/questions")?.same("/questions", json!([]))?;
        let seen = lees(&thread)?;
        if seen.body["messages"].as_array().is_none_or(Vec::is_empty)
            || seen.body.to_string().contains("needs_ok")
            || seen.body["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|m| !m["question"].is_null())
        {
            return Err(format!("the other member read {}", excerpt(&seen.body)));
        }
        Ok(())
    };
    let own = ws.get("/needs")?;
    own.same("/count", json!(1))?;
    own.same("/items/0/kind", json!("channel_plans"))?;
    own.same("/items/0/channel", json!(led.garden))?;
    own.same("/items/0/plans/0/id", plan.clone())?;
    own.same("/items/0/plans/0/reason", json!("Cut the tree"))?;
    nothing()?;
    // Put off, the card is back once another plan comes.
    let day = env.scalar(sqlx::query_scalar::<_, String>(
        "SELECT ((now() AT TIME ZONE 'UTC')::date + 1)::text",
    ))?;
    let put_off = |kind: &str, own: &Resp| {
        let id = own.at("/items/0/id").as_str().ok_or("no id")?.to_string();
        ws.put(
            &format!("/needs/snoozes/{kind}:{id}"),
            json!({ "back_on": day }),
        )?
        .status(204)?;
        ws.get("/needs")?.same("/count", json!(0))?;
        Ok::<_, String>(id)
    };
    put_off("plans", &own)?;
    let plan = step(json!({ "action": "plan", "text": "Dig", "needs_ok": "Move the tree" }));
    let plan = tool(&ws, &led.doer, "tasks_claim", plan)?["message_id"].clone();
    ws.get("/needs")?
        .same("/items/0/plans/0/id", plan.clone())?;
    let plan = plan.as_str().unwrap_or_default().to_string();
    let approved = json!({ "version": 1, "choice": 0 });
    reply(env, &ws, &ws.token, &plan, approved)?.status(201)?;
    ws.get("/needs")?.same("/items", json!([]))?;

    let finish = step(json!({ "action": "finish", "text": "It is\u{200b} **dug**" }));
    tool(&ws, &led.doer, "tasks_claim", finish)?;
    ws.get("/needs")?.same("/items", json!([]))?;
    tool(&ws, &led.lead, "tasks_claim", led.check(true))?;
    let own = ws.get("/needs")?;
    own.same("/count", json!(1))?;
    own.same("/items/0/kind", json!("channel_check"))?;
    own.same("/items/0/checks/0/task_id", json!(led.task))?;
    own.same("/items/0/checks/0/said", json!("It is **dug**"))?;
    own.same("/items/0/checks/0/why", json!("passed"))?;
    nothing()?;
    let id = put_off("check", &own)?;
    let own = ws.get("/needs")?;
    own.same("/count", json!(0))?;
    own.same("/snoozed/0/key", json!(format!("check:{id}")))?;
    // The channel still has it.
    ws.get("/channels/checks")?
        .same("/0/task_id", json!(led.task))?;
    let task = json!({ "title": "Rake", "project_id": led.garden, "board_column": 0 });
    let more = Led {
        task: ws.create("/tasks", task)?,
        ..led
    };
    tool(&ws, &more.lead, LEAD, more.give())?;
    more.finish(&ws)?;
    ws.get("/needs")?.same("/count", json!(0))?;
    tool(&ws, &more.lead, "tasks_claim", more.check(true))?;
    ws.get("/needs")?
        .same("/items/0/checks/1/task_id", json!(more.task))?;
    ws.put(
        &format!("/channels/{}", more.garden),
        json!({ "on": false }),
    )?;
    ws.get("/channels/checks")?.same("", json!([]))
}

/// With a change of the choice and a call of the old orchestrator at the same
/// moment, the call comes before the change or is refused.
fn choice_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let (base, account) = (ws.token.clone(), ws.account());
    let path = format!("/channels/{}/orchestrator", led.garden);
    for round in 0..10 {
        let version = ws
            .get(&format!("/channels/{}/people", led.garden))?
            .at("/orchestrator/version")
            .clone();
        let gate = std::sync::Barrier::new(2);
        let goal = with(led.give(), json!({ "goal": format!("Round {round}") }));
        let given = std::thread::scope(|scope| {
            let change = scope.spawn(|| -> Outcome {
                let env = Env::from_env()?.ok_or("no server")?;
                let body = json!({ "agent": null, "version": version });
                let body = aquamarine_contract::Body::Json(&body);
                gate.wait();
                env.call("PUT", &path, Some(&base), Some(&account), body)?
                    .ok()
            });
            gate.wait();
            let given = call(&ws, &led.lead, LEAD, goal);
            change.join().map_err(|_| "the change panicked")??;
            given
        })?;
        let after: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM task_briefs b JOIN channel_orchestrators o \
                 USING (channel_id) WHERE b.account_id = $1 AND b.goal = $2 \
                 AND b.changed_at > o.changed_at",
            )
            .bind(ws.account_id)
            .bind(format!("Round {round}")),
        )?;
        if after != 0 {
            return Err(format!("given after the change: {}", excerpt(&given.body)));
        }
        refused(&ws, &led.lead, LEAD, led.give(), "not this channel's")?;
        choose(&ws, &led.garden, true)?;
    }
    Ok(())
}

/// The orchestrator's answer to a question whose task changed isn't sent, and the
/// member has the question.
fn orchestrator_change_seen(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    let question = ask(&ws, &led.doer, &led.garden, Some(&led.task))?;
    ws.get("/needs")?.same("/count", json!(0))?;
    let path = format!("/tasks/{}", led.task);
    ws.made("PATCH", &path, json!({ "due_on": "2027-01-11" }))?;
    let before = stored(&ws)?;
    let answer = json!({ "action": "answer", "channel": led.garden, "session": "lead",
        "question": question, "text": "Friday" });
    refused(&ws, &led.lead, LEAD, answer, "changed since")?;
    if stored(&ws)? != before {
        return Err("an answer to a changed task was sent".into());
    }
    ws.get("/needs")?
        .same("/items/0/channel_question/id", json!(question))
}

/// A given task that its agent never takes is free for another one after two hours.
fn given_not_taken(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let other = app(env, ws.identity_id, "Other")?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    let path = format!("/tasks/{}", led.task);
    ws.made("PATCH", &path, json!({ "board_column": 1 }))?;
    let claim = || led.claim();
    refused(
        &ws,
        &other,
        "tasks_claim",
        claim(),
        "gave this task to Doer",
    )?;
    env.exec(
        sqlx::query(
            "UPDATE task_briefs SET created_at = created_at - interval '2 hours' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    tool(&ws, &other, "tasks_claim", claim()).map(|_| ())
}

/// Agents alone stop waking an agent, but the task it is given and the answer to
/// its question still do, and no other session.
fn given_heard(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let read = |session: &str| {
        let args = json!({ "channel": led.garden, "session": session });
        tool(&ws, &led.doer, "channel_read", args).map(|_| ())
    };
    read("a")?;
    read("b")?;
    let (key, other) = (
        wait_key(&ws, &led.doer, "a")?,
        wait_key(&ws, &led.doer, "b")?,
    );
    let tired = || {
        env.exec(
            sqlx::query(
                "UPDATE channel_waiters SET agent_wakes = 20, \
                 woken_at = now() AT TIME ZONE 'UTC' WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )
    };
    let hears = |message: &Value| -> Outcome {
        let heard = looked(env, &key)?;
        if heard.at("/messages/0/id") != message {
            return Err(format!("the key heard {}", excerpt(&heard.body)));
        }
        mark_seen(env, &key, heard.at("/seen"))?;
        looked(env, &other)?.same("/messages", json!([]))
    };
    tired()?;
    let give = with(led.give(), json!({ "agent": "Doer/a" }));
    hears(&tool(&ws, &led.lead, LEAD, give)?["message_id"])?;
    tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    let question = ask(&ws, &led.doer, &led.garden, Some(&led.task))?;
    tired()?;
    let answer = json!({ "action": "answer", "channel": led.garden, "session": "lead",
        "question": question, "text": "Friday" });
    tool(&ws, &led.lead, LEAD, answer)?;
    let message: Uuid = env.scalar(
        sqlx::query_scalar("SELECT answer_id FROM channel_questions WHERE message_id = $1::uuid")
            .bind(question),
    )?;
    hears(&json!(message))
}

/// Another sign-in of the orchestrator's app that may only read, or only write,
/// neither sees what the orchestrator does nor gives a task.
fn narrow_lead(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let read = json!({ "channel": led.garden, "session": "lead" });
    let seen = tool(&ws, &led.lead, "channel_read", read.clone())?;
    if !seen["orchestrator"].is_object() {
        return Err(format!("the orchestrator read {}", excerpt(&seen)));
    }
    let only = |scope: &str| {
        let token = env.session(ws.identity_id, Some(&[scope]), None)?;
        env.exec(
            sqlx::query("UPDATE sessions SET name = 'Lead' WHERE token = $1")
                .bind(token_digest(&token)),
        )?;
        Ok::<_, String>(token)
    };
    let seen = tool(&ws, &only("read:tasks")?, "channel_read", read)?;
    if !seen["orchestrator"].is_null() {
        return Err(format!("a reader read {}", excerpt(&seen)));
    }
    let writer = only("write:tasks")?;
    refused(&ws, &writer, LEAD, led.give(), "may not read tasks")
}

impl Led {
    /// Doer finishes the task, which Lead checks.
    fn finish(&self, ws: &Workspace) -> Outcome {
        let claim = tool(ws, &self.doer, "tasks_claim", self.claim())?["claim"].clone();
        let finish = json!({ "action": "finish", "claim": claim, "session": "a" });
        for _ in 0..2 {
            let done = tool(ws, &self.doer, "tasks_claim", finish.clone())?;
            if done["checked_by"] != json!("Lead/lead") {
                return Err(format!("the finish answered {}", excerpt(&done)));
            }
        }
        Ok(())
    }

    fn check(&self, ok: bool) -> Value {
        json!({ "action": "check", "task": self.task, "session": "lead", "ok": ok,
            "text": "The path" })
    }

    fn state(&self, ws: &Workspace) -> Result<(String, String), String> {
        ws.env
            .scalar(
                sqlx::query_scalar(
                    "SELECT (b.state, t.status)::text FROM task_briefs b JOIN tasks t \
                 ON t.id = b.task_id WHERE t.id = $1::uuid ORDER BY b.created_at DESC LIMIT 1",
                )
                .bind(self.task.clone()),
            )
            .map(|row: String| {
                let row = row.trim_matches(['(', ')']).to_string();
                let (state, status) = row.split_once(',').unwrap_or_default();
                (state.to_string(), status.to_string())
            })
    }

    fn is(&self, ws: &Workspace, state: &str, status: &str) -> Outcome {
        let now = self.state(ws)?;
        if now == (state.to_string(), status.to_string()) {
            return Ok(());
        }
        Err(format!("expected {state} and {status}, got {now:?}"))
    }

    /// The member's route for the newest check.
    fn card(&self, ws: &Workspace) -> Result<(String, i64), String> {
        let id: Uuid = ws.env.scalar(
            sqlx::query_scalar(
                "SELECT c.id FROM task_checks c JOIN task_briefs b ON b.id = c.brief_id \
                 WHERE b.task_id = $1::uuid ORDER BY c.asked_at DESC LIMIT 1",
            )
            .bind(self.task.clone()),
        )?;
        let version = ws.env.scalar(
            sqlx::query_scalar(
                "SELECT b.version FROM task_checks c JOIN task_briefs b ON b.id = c.brief_id \
                 WHERE c.id = $1",
            )
            .bind(id),
        )?;
        Ok((format!("/channels/checks/{id}"), version))
    }
}

/// While finished work is checked and while it waits for the member, no token and
/// no other member closes it, moves it away or deletes it. The member does it once,
/// also when it is sent twice, and a repeating task then makes one next task.
fn member_closes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let path = format!("/tasks/{}", led.task);
    let repeats = json!({ "recurrence": "daily", "due_on": "2027-01-11" });
    ws.made("PATCH", &path, repeats)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    led.finish(&ws)?;
    let shed = ws.create("/projects", json!({ "name": "Shed" }))?;
    // With every scope, and no session of the app.
    let full = env.session(ws.identity_id, None, None)?;
    env.exec(
        sqlx::query("UPDATE sessions SET interactive = false WHERE token = $1")
            .bind(token_digest(&full)),
    )?;
    let account = ws.account();
    let nobody = || -> Outcome {
        for token in [&led.doer, &led.lead, &full] {
            for (name, args) in [
                ("tasks_complete", json!({ "id": led.task, "anyway": true })),
                (
                    "tasks_update",
                    json!({ "id": led.task, "status": "wont_do" }),
                ),
                (
                    "tasks_update",
                    json!({ "id": led.task, "project_id": shed }),
                ),
            ] {
                refused(&ws, token, name, args, "waits for the person")?;
            }
            let ids = json!({ "ids": [led.task], "board_column": 3 });
            for (method, path, body) in [
                ("POST", format!("{path}/complete"), json!({})),
                ("POST", format!("{path}/wont_do"), json!({})),
                ("PATCH", path.clone(), json!({ "project_id": null })),
                ("PATCH", path.clone(), json!({ "assignee_id": ws.user_id })),
                ("DELETE", path.clone(), json!({})),
                ("POST", "/tasks/reorder".into(), ids),
            ] {
                let body = aquamarine_contract::Body::Json(&body);
                env.call(method, &path, Some(token), Some(&account), body)?
                    .status(422)
                    .map_err(|e| format!("{method} {path}: {e}"))?;
            }
        }
        let garden = format!("/projects/{}", led.garden);
        for (method, path) in [
            ("POST", format!("{garden}/archive")),
            ("DELETE", garden.clone()),
        ] {
            let none = aquamarine_contract::Body::None;
            env.call(method, &path, Some(&full), Some(&account), none)?
                .status(422)?;
        }
        Ok(())
    };
    nobody()?;
    led.is(&ws, "checking", "inbox")?;
    for _ in 0..2 {
        let passed = tool(&ws, &led.lead, "tasks_claim", led.check(true))?;
        if passed["to_member"] != json!(true) {
            return Err(format!("the check answered {}", excerpt(&passed)));
        }
    }
    nobody()?;
    led.is(&ws, "yours", "inbox")?;

    let (card, version) = led.card(&ws)?;
    let done = json!({ "done": true, "version": version, "request_id": "done" });
    let (_, lee, _, theirs) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    for token in [&theirs, &full, &led.lead] {
        let body = aquamarine_contract::Body::Json(&done);
        env.call("POST", &card, Some(token), Some(&account), body)?
            .status(403)?;
    }
    let next = || -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM tasks WHERE spawned_from_id = $1::uuid")
                .bind(led.task.clone()),
        )
    };
    ws.post(&card, done.clone())?
        .same("/state", json!("ended"))?;
    ws.delete(&card)?.same("/state", json!("yours"))?;
    led.is(&ws, "yours", "inbox")?;
    // The first request, late.
    ws.post(&card, done)?.same("/state", json!("yours"))?;
    if next()? != 0 {
        return Err("the undone task left its next one".into());
    }
    let (_, version) = led.card(&ws)?;
    for request in ["again", "again", "another"] {
        let done = json!({ "done": true, "version": version, "request_id": request });
        ws.post(&card, done)?.same("/state", json!("ended"))?;
    }
    led.is(&ws, "ended", "done")?;
    match next()? {
        1 => {}
        n => return Err(format!("{n} next tasks")),
    }
    // In another project the work couldn't wait for the member any more.
    ws.made("PATCH", &path, json!({ "project_id": shed }))?;
    ws.delete(&card)?.status(409)?;
    ws.made("PATCH", &path, json!({ "project_id": led.garden }))?;
    ws.made(
        "POST",
        &format!("/projects/{}/archive", led.garden),
        json!({}),
    )?;
    ws.delete(&card)?.status(409)?;
    led.is(&ws, "ended", "done")
}

/// With another agent that completes the task at the same moment as its finish and
/// as the verdict, the work still waits and is not closed.
fn finish_at_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let other = app(env, ws.identity_id, "Other")?;
    for round in 0..12 {
        let task = json!({ "title": "Weed", "project_id": led.garden, "board_column": 0 });
        let task = ws.create("/tasks", task)?;
        let led = Led {
            task: task.clone(),
            garden: led.garden.clone(),
            from: led.from.clone(),
            lead: led.lead.clone(),
            doer: led.doer.clone(),
        };
        tool(&ws, &led.lead, LEAD, led.give())?;
        let verdict = round % 2 == 1;
        let (token, args) = if verdict {
            led.finish(&ws)?;
            (&led.lead, led.check(true))
        } else {
            let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
            let finish = json!({ "action": "finish", "claim": claim, "session": "a" });
            (&led.doer, finish)
        };
        let gate = std::sync::Barrier::new(2);
        let account = ws.account();
        let (closed, stepped) = std::thread::scope(|scope| {
            let close = scope.spawn(|| -> Result<bool, String> {
                let env = Env::from_env()?.ok_or("no server")?;
                let path = format!("/tasks/{task}/complete");
                gate.wait();
                let none = aquamarine_contract::Body::None;
                let resp = env.call("POST", &path, Some(&other), Some(&account), none)?;
                match resp.status(200) {
                    Ok(()) => Ok(true),
                    Err(_) => resp.status(422).map(|()| false),
                }
            });
            gate.wait();
            let stepped = call(&ws, token, "tasks_claim", args);
            let closed = close.join().map_err(|_| "the close panicked")??;
            Ok::<_, String>((closed, answered(&stepped?).is_ok()))
        })?;
        if closed || !stepped {
            return Err(format!("round {round}: closed {closed}, step {stepped}"));
        }
        led.is(&ws, if verdict { "yours" } else { "checking" }, "inbox")?;
    }
    Ok(())
}

/// The first failed check gives the task back to the session that did it, with what
/// is wrong. The second goes to the member, who can send the work back.
fn fails_twice(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    led.finish(&ws)?;
    let path = format!("/tasks/{}", led.task);
    ws.made("PATCH", &path, json!({ "notes": "Also the path" }))?;
    let fails = || led.check(false);
    refused(&ws, &led.lead, "tasks_claim", fails(), "finished: notes")?;
    let resp = call(&ws, &led.lead, "tasks_claim", fails())?;
    let text = resp.at("/result/content/0/text").as_str().unwrap_or("");
    let version = text.split('"').nth(1).ok_or("no task_version")?.to_string();
    let fails = with(fails(), json!({ "task_version": version }));
    for _ in 0..2 {
        let failed = tool(&ws, &led.lead, "tasks_claim", fails.clone())?;
        if failed["back_to"] != json!("Doer/a") {
            return Err(format!("the check answered {}", excerpt(&failed)));
        }
    }
    led.is(&ws, "given", "inbox")?;
    let wait = |session: &str| {
        let args = json!({ "session": session, "seconds": 1 });
        tool(&ws, &led.doer, "channel_wait", args)
    };
    let heard = wait("a")?;
    if heard["your_tasks"][0]["wrong"] != json!("The path") {
        return Err(format!("the agent heard {}", excerpt(&heard)));
    }
    if wait("a")?["your_tasks"] != json!([]) || wait("b")?["your_tasks"] != json!([]) {
        return Err("the agent heard it twice, or in another session".into());
    }
    let other = with(led.claim(), json!({ "session": "b" }));
    refused(&ws, &led.doer, "tasks_claim", other, "Nothing was changed")?;

    led.finish(&ws)?;
    refused(&ws, &led.lead, "tasks_claim", led.check(false), "recommend")?;
    let second = with(led.check(false), json!({ "recommend": "Do it by hand" }));
    for _ in 0..2 {
        tool(&ws, &led.lead, "tasks_claim", second.clone())?;
    }
    led.is(&ws, "yours", "inbox")?;
    let (card, version) = led.card(&ws)?;
    let before = stored(&ws)?;
    let back = json!({ "text": "Only the beds", "version": version, "request_id": "back" });
    for _ in 0..2 {
        ws.post(&card, back.clone())?
            .same("/why", json!("failed"))?;
    }
    ws.delete(&card)?.same("/state", json!("yours"))?;
    if stored(&ws)? != before {
        return Err("the undone message is still there".into());
    }
    let (_, version) = led.card(&ws)?;
    let back = with(back, json!({ "version": version, "request_id": "back 2" }));
    ws.post(&card, back)?.ok()?;
    let claimed = tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    if claimed["brief"]["your_member_said"] != json!("Only the beds") {
        return Err(format!("the claim has {}", excerpt(&claimed)));
    }
    ws.delete(&card)?.status(409)?;
    led.finish(&ws)?;
    let first = with(led.check(false), json!({ "text": "The beds" }));
    let failed = tool(&ws, &led.lead, "tasks_claim", first)?;
    if failed["round"] != json!(1) {
        return Err(format!("the new check answered {}", excerpt(&failed)));
    }
    Ok(())
}

/// Neither the session that did the work, nor another member's agent, nor one that
/// may do more by now ends a check. Without another agent the member has the work.
fn who_checks(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let checker = app(env, ws.identity_id, "Checker")?;
    let (identity, lee, _, _) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let theirs = app(env, identity, "Checker")?;
    let grow = |scope: &str| {
        env.exec(
            sqlx::query("UPDATE sessions SET scopes = $2 WHERE token = $1")
                .bind(token_digest(&checker))
                .bind(vec!["read:tasks", "write:tasks", scope]),
        )
    };
    let same = with(led.give(), json!({ "checker": "Doer" }));
    refused(&ws, &led.lead, LEAD, same, "must be another agent")?;
    let named = with(led.give(), json!({ "checker": "Checker" }));
    grow("write:notes")?;
    refused(
        &ws,
        &led.lead,
        LEAD,
        named.clone(),
        "Checker can change notes",
    )?;
    grow("suggest:tasks")?;
    tool(&ws, &led.lead, LEAD, named)?;
    let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
    let finish = json!({ "action": "finish", "claim": claim, "session": "a" });
    let done = tool(&ws, &led.doer, "tasks_claim", finish.clone())?;
    if done["checked_by"] != json!("Checker") {
        return Err(format!("the finish answered {}", excerpt(&done)));
    }
    let pass = |session: &str| with(led.check(true), json!({ "session": session }));
    for (token, session) in [(&led.doer, "a"), (&led.lead, "lead"), (&theirs, "x")] {
        refused(
            &ws,
            token,
            "tasks_claim",
            pass(session),
            "waits for your check",
        )?;
    }
    let claim = with(led.claim(), json!({ "session": "x" }));
    refused(&ws, &checker, "tasks_claim", claim, "is being checked")?;
    refused(&ws, &led.lead, LEAD, led.give(), "is being checked")?;
    let wait = json!({ "session": "x", "seconds": 1 });
    let heard = tool(&ws, &checker, "channel_wait", wait)?;
    if heard["your_tasks"][0]["check"]["goal"] != json!("No weeds") {
        return Err(format!("the checker heard {}", excerpt(&heard)));
    }
    grow("write:notes")?;
    refused(&ws, &checker, "tasks_claim", pass("x"), "change notes")?;
    led.is(&ws, "yours", "inbox")?;

    // The orchestrator did the work itself, in its only session.
    let task = json!({ "title": "Dig", "project_id": led.garden, "board_column": 0 });
    let own = Led {
        task: ws.create("/tasks", task)?,
        ..led
    };
    let give = with(own.give(), json!({ "agent": "Lead" }));
    tool(&ws, &own.lead, LEAD, give)?;
    let claim = with(own.claim(), json!({ "session": "lead" }));
    let claim = tool(&ws, &own.lead, "tasks_claim", claim)?["claim"].clone();
    let finish = json!({ "action": "finish", "claim": claim, "session": "lead" });
    let done = tool(&ws, &own.lead, "tasks_claim", finish)?;
    if !done["checked_by"].is_null() {
        return Err(format!("the finish answered {}", excerpt(&done)));
    }
    refused(
        &ws,
        &own.lead,
        "tasks_claim",
        own.check(true),
        "waits for your check",
    )?;
    own.is(&ws, "yours", "inbox")
}

/// Work whose checker says nothing for two hours, or is signed out, waits for the
/// member, and so does work that a check gave back when its agent never goes on.
fn never_checked(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    led.finish(&ws)?;
    let look = || super::run_job(env, "WorkflowsDueJob", json!({}));
    look()?;
    led.is(&ws, "checking", "inbox")?;
    env.exec(
        sqlx::query(
            "UPDATE channel_messages SET created_at = created_at - interval '2 hours' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE task_checks c SET asked_at = asked_at - interval '2 hours' \
             FROM task_briefs b WHERE b.id = c.brief_id AND b.account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    look()?;
    led.is(&ws, "yours", "inbox")?;
    refused(
        &ws,
        &led.lead,
        "tasks_claim",
        led.check(true),
        "waits for your check",
    )?;
    let (card, version) = led.card(&ws)?;
    let back = json!({ "text": "Again", "version": version, "request_id": "back" });
    ws.post(&card, back)?.same("/why", json!("silent"))?;
    led.finish(&ws)?;
    tool(&ws, &led.lead, "tasks_claim", led.check(false))?;
    look()?;
    led.is(&ws, "given", "inbox")?;
    env.exec(
        sqlx::query(
            "UPDATE task_briefs SET changed_at = changed_at - interval '2 hours', \
             created_at = created_at - interval '2 hours' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    look()?;
    led.is(&ws, "yours", "inbox")?;
    let (card, version) = led.card(&ws)?;
    let back = json!({ "text": "Again", "version": version, "request_id": "back 2" });
    ws.post(&card, back)?.same("/why", json!("failed"))?;
    led.finish(&ws)?;
    env.exec(sqlx::query("DELETE FROM sessions WHERE token = $1").bind(token_digest(&led.lead)))?;
    look()?;
    led.is(&ws, "yours", "inbox")
}

/// The member can move a task on the Board while it is checked. It stays there, the
/// verdict changes nothing, and both agents hear it once.
fn moved_while_checked(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    led.finish(&ws)?;
    let path = format!("/tasks/{}", led.task);
    ws.made("PATCH", &path, json!({ "board_column": 1 }))?;
    let pass = led.check(true);
    refused(&ws, &led.lead, "tasks_claim", pass, "waits for your check")?;
    ws.get(&path)?.same("/board_column", json!(1))?;
    led.is(&ws, "ended", "inbox")?;
    for (token, session) in [(&led.lead, "lead"), (&led.doer, "a")] {
        let args = || json!({ "session": session, "seconds": 1 });
        let heard = tool(&ws, token, "channel_wait", args())?;
        if heard["your_tasks"][0]["why"] != json!("someone moved the task") {
            return Err(format!("{session} heard {}", excerpt(&heard)));
        }
        if tool(&ws, token, "channel_wait", args())?["your_tasks"] != json!([]) {
            return Err(format!("{session} heard it twice"));
        }
    }
    Ok(())
}

/// A given task that nobody took can't be taken once a member assigned it to
/// somebody else.
fn reassigned(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let (_, lee, _, _) = env.identity("lee", Some("Lee"))?;
    let lee = lee.ok_or("no user")?;
    env.member(ws.account_id, lee, 0)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    let path = format!("/tasks/{}", led.task);
    let to_lee = json!({ "assignee_id": lee, "board_column": 1 });
    ws.made("PATCH", &path, to_lee)?;
    let claim = led.claim();
    refused(&ws, &led.doer, "tasks_claim", claim, "somebody else")
}

/// An agent that was given a task can't close it another way than with a finish,
/// which is checked, also not after it gave the task back. The member can.
fn needs_finish(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    let account = ws.account();
    let close = || -> Outcome {
        let args = json!({ "id": led.task });
        refused(&ws, &led.doer, "tasks_complete", args, "`finish`")?;
        let path = format!("/tasks/{}/wont_do", led.task);
        let none = aquamarine_contract::Body::None;
        env.call("POST", &path, Some(&led.doer), Some(&account), none)?
            .status(422)
    };
    close()?;
    let claim = tool(&ws, &led.doer, "tasks_claim", led.claim())?["claim"].clone();
    close()?;
    let back = json!({ "action": "give_back", "claim": claim, "session": "a" });
    tool(&ws, &led.doer, "tasks_claim", back)?;
    for session in ["a", "b"] {
        let claim = with(led.claim(), json!({ "session": session }));
        refused(&ws, &led.doer, "tasks_claim", claim, "gave this task back")?;
    }
    tool(&ws, &led.lead, LEAD, led.give())?;
    tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    led.is(&ws, "working", "inbox")?;
    ws.post(&format!("/tasks/{}/complete", led.task), json!({}))?
        .ok()?;
    led.is(&ws, "ended", "done")
}

/// Gives `task` to the app `client`, as the member does in the app.
fn hand(ws: &Workspace, task: &str, client: &str) -> Result<Resp, String> {
    ws.put(
        &format!("/channels/given/{task}"),
        json!({ "client": client }),
    )
}

/// A member gives a task only to an agent signed in for them that may change tasks,
/// and never in a channel that is off. A token gives nothing, and a refusal takes the
/// task from nobody.
fn given_to_own(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let task = next_task(&ws, &garden, "Weed")?;
    let doer = app(env, ws.identity_id, "Doer")?;
    let (identity, lee, _, _) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    app(env, identity, "Theirs")?;
    let reader = env.session(ws.identity_id, Some(&["read:tasks"]), None)?;
    env.exec(
        sqlx::query("UPDATE sessions SET name = 'Reader' WHERE token = $1")
            .bind(token_digest(&reader)),
    )?;
    hand(&ws, &task, "Doer")?.ok()?;
    for client in ["Theirs", "Reader", ""] {
        hand(&ws, &task, client)?.status(422)?;
    }
    let (path, account) = (format!("/channels/given/{task}"), ws.account());
    for method in ["PUT", "DELETE"] {
        let body = json!({ "client": "Doer" });
        let body = aquamarine_contract::Body::Json(&body);
        env.call(method, &path, Some(&doer), Some(&account), body)?
            .status(403)?;
    }
    ws.get("/channels/claims?all=true")?
        .same("/0/agent", json!("Doer"))?;
    ws.put(&format!("/channels/{garden}"), json!({ "on": false }))?
        .ok()?;
    let other = next_task(&ws, &garden, "Dig")?;
    let off = hand(&ws, &other, "Doer")?;
    off.status(422)?;
    off.same("/code", json!("channel_off"))
}

/// The agent hears of the task in a channel that it never used, with the member's words
/// as the goal. No other agent takes it, and it can't once it was taken back. What it
/// finishes waits for the member.
fn given_by_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let other = app(env, ws.identity_id, "Other")?;
    let path = format!("/tasks/{}", led.task);
    let notes = json!({ "notes": "All of it. @Other", "board_column": 1 });
    ws.made("PATCH", &path, notes)?;
    for _ in 0..2 {
        hand(&ws, &led.task, "Doer")?.same("/state", json!("given"))?;
    }
    let wait = json!({ "session": "a", "seconds": 1 });
    let heard = tool(&ws, &led.doer, "channel_wait", wait.clone())?;
    if heard["messages"].as_array().map(Vec::len) != Some(1) {
        return Err(format!("the agent heard {}", excerpt(&heard)));
    }
    let from = with(led.give(), json!({ "from": heard["messages"][0]["id"] }));
    refused(&ws, &led.lead, LEAD, from, "Your member gave this task")?;
    let none = tool(&ws, &other, "channel_wait", wait)?;
    if none["messages"] != json!([]) {
        return Err(format!("another agent heard {}", excerpt(&none)));
    }
    let gave = "gave this task to Doer";
    refused(&ws, &other, "tasks_claim", led.claim(), gave)?;

    let given = format!("/channels/given/{}", led.task);
    ws.delete(&given)?.status(204)?;
    let back = "took this task back";
    refused(&ws, &led.doer, "tasks_claim", led.claim(), back)?;
    hand(&ws, &led.task, "Doer")?.ok()?;
    let mine = tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    if mine["brief"]["goal"] != json!("Weed\n\nAll of it. @Other") {
        return Err(format!("the claim answered {}", excerpt(&mine)));
    }
    hand(&ws, &led.task, "Doer")?.ok()?;
    led.is(&ws, "working", "inbox")?;
    ws.delete(&given)?.status(204)?;
    let finish = json!({ "action": "finish", "claim": mine["claim"], "session": "a" });
    refused(&ws, &led.doer, "tasks_claim", finish, "took the task back")?;

    hand(&ws, &led.task, "Doer")?.ok()?;
    let mine = tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    let finish = json!({ "action": "finish", "claim": mine["claim"], "session": "a" });
    tool(&ws, &led.doer, "tasks_claim", finish)?;
    led.is(&ws, "yours", "inbox")?;
    ws.get("/needs")?
        .same("/items/0/kind", json!("channel_check"))
}

/// A check that ends while notes are encrypted keeps nothing of what its checker
/// wrote.
fn check_encrypted(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    tool(&ws, &led.lead, LEAD, led.give())?;
    led.finish(&ws)?;
    env.exec(
        sqlx::query(
            "INSERT INTO extension_installs (account_id, extension_id, name, version, \
             declaration, encrypted_collections, created_at, updated_at) \
             VALUES ($1, 'aquamarine', 'Aquamarine', '1', '{}', '{\"pages\": 1}', now(), now())",
        )
        .bind(ws.account_id),
    )?;
    let failed = tool(&ws, &led.lead, "tasks_claim", led.check(false))?;
    if failed["text_not_posted"].is_null() {
        return Err(format!("the check answered {}", excerpt(&failed)));
    }
    led.is(&ws, "given", "inbox")?;
    let kept: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM task_checks c JOIN task_briefs b ON b.id = c.brief_id \
             WHERE b.account_id = $1 AND (c.wrong IS NOT NULL OR c.recommend IS NOT NULL)",
        )
        .bind(ws.account_id),
    )?;
    match kept {
        0 => Ok(()),
        _ => Err("the checker's words were kept".into()),
    }
}

/// What a member reads on coming back is so now: a question that was answered and a
/// task that was reopened aren't told, and it stays when another device looks.
fn since_left(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let agent = ws.scoped(CHANGES)?;
    let path = format!("/channels/{garden}");
    let said = json!({ "text": "Weed the garden" });
    ws.post(&format!("{path}/messages"), said)?.status(201)?;
    let question = ask(&ws, &agent, &garden, None)?;
    let left = |expected: &[&str]| -> Outcome {
        let now = ws.get(&format!("{path}/messages?chat=true&left=true"))?;
        let lines = now.at("/left/lines").as_array().cloned();
        let kinds: Vec<Value> = lines.iter().flatten().map(|l| l["kind"].clone()).collect();
        if kinds == expected {
            return Ok(());
        }
        Err(format!("expected {expected:?}, got {}", excerpt(&now.body)))
    };
    let read = || {
        let read = ws.post(&format!("{path}/read"), json!({ "number": 1 }))?;
        read.status(204)
    };
    let earlier = |column: &str| {
        let sql = format!(
            "UPDATE channel_places SET {column} = {column} - interval '3 hours' \
             WHERE reader_id = $1 AND client = ''"
        );
        env.exec(sqlx::query(&sql).bind(ws.user_id)).map(|_| ())
    };
    // Never here before, then only just.
    left(&[])?;
    read()?;
    left(&[])?;
    earlier("used_at")?;
    let claim = |title: &str| -> Result<(String, Value), String> {
        let task = next_task(&ws, &garden, title)?;
        let args = json!({ "action": "claim", "task": task, "session": "a" });
        Ok((task, tool(&ws, &agent, "tasks_claim", args)?))
    };
    claim("Water")?;
    let (weeded, claimed) = claim("Weed")?;
    let finish = json!({ "action": "finish", "claim": claimed["claim"], "session": "a" });
    tool(&ws, &agent, "tasks_claim", finish)?;
    left(&["asked", "finished", "started"])?;
    read()?;
    left(&["asked", "finished", "started"])?;
    reply(
        env,
        &ws,
        &ws.token,
        &question,
        json!({ "choice": 0, "version": 1 }),
    )?
    .status(201)?;
    left(&["finished", "started"])?;
    ws.post(&format!("/tasks/{weeded}/reopen"), json!({}))?
        .ok()?;
    left(&["started"])?;
    // Still here, long after coming back.
    earlier("back_at")?;
    left(&[])
}

/// Scout, an own agent on Auto whose model is on `port`: its id and its workflow.
fn scout(ws: &Workspace, port: u16) -> Result<(String, Uuid), String> {
    let on = sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id);
    ws.env.exec(on)?;
    let url = format!("http://127.0.0.1:{port}/v1");
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": url, "model": "llama3" }),
    )?;
    let agent = add_agent(
        ws,
        json!({ "name": "Scout", "instructions": "The code is 4711." }),
    )?;
    let workflow = agent_workflow(ws, &agent)?;
    level(ws, workflow, "auto")?;
    Ok((agent, workflow))
}

fn level(ws: &Workspace, workflow: Uuid, level: &str) -> Outcome {
    ws.patch(&format!("/workflows/{workflow}"), json!({ "level": level }))?
        .ok()
}

/// Asks for `agent` as the orchestrator of `project`.
fn choose_own(ws: &Workspace, project: &str, agent: &str) -> Result<Resp, String> {
    let now = ws.get(&format!("/channels/{project}/people"))?;
    let agent = json!({ "user_id": agent, "client": "Scout" });
    let body = json!({ "agent": agent, "version": now.at("/orchestrator/version") });
    ws.put(&format!("/channels/{project}/orchestrator"), body)
}

/// The runs of `workflow`: how many, and the newest one.
fn runs(ws: &Workspace, workflow: Uuid) -> Result<(i64, Value), String> {
    let count = sqlx::query_scalar("SELECT count(*) FROM ai_runs WHERE workflow_id = $1");
    let newest = "SELECT COALESCE((SELECT jsonb_build_object('id', id, 'context', context, \
         'prompt', prompt, 'status', status) FROM ai_runs WHERE workflow_id = $1 \
         ORDER BY created_at DESC LIMIT 1), 'null')";
    Ok((
        ws.env.scalar(count.bind(workflow))?,
        ws.env.scalar(sqlx::query_scalar(newest).bind(workflow))?,
    ))
}

/// Ends the runs of `workflow`, long enough ago for the next one to start.
fn over(ws: &Workspace, workflow: Uuid) -> Outcome {
    ws.env.exec(
        sqlx::query(
            "UPDATE ai_runs SET status = 'done', created_at = created_at - interval '6 minutes' \
             WHERE workflow_id = $1",
        )
        .bind(workflow),
    )?;
    Ok(())
}

/// Runs the job of each minute, and expects that `workflow` has `count` runs then.
fn minute(ws: &Workspace, workflow: Uuid, count: i64) -> Result<Value, String> {
    workflows_job(ws.env)?;
    let (now, newest) = runs(ws, workflow)?;
    if now == count {
        return Ok(newest);
    }
    Err(format!("{now} runs, not {count}: {}", excerpt(&newest)))
}

/// Only the owner chooses their own agent, and only on Auto. Its run is marked as one
/// that read outside text and has neither notes about its owner nor other services.
/// An app that has its name isn't it.
fn own_leads(env: &Env) -> Outcome {
    let model = Holding::new(|_| None)?;
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let (agent, workflow) = scout(&ws, model.port)?;
    let (_, mara, _, theirs) = env.identity("mara", Some("Mara"))?;
    env.member(ws.account_id, mara.ok_or("no user")?, 0)?;
    let account = ws.account();
    let as_mara = |method: &str, path: &str, body: Value| {
        let body = aquamarine_contract::Body::Json(&body);
        env.call(method, path, Some(&theirs), Some(&account), body)
    };
    let chosen = json!({ "agent": { "user_id": agent, "client": "Scout" }, "version": 0 });
    let lead = format!("/channels/{garden}/orchestrator");
    as_mara("PUT", &lead, chosen)?.status(403)?;
    level(&ws, workflow, "ask")?;
    choose_own(&ws, &garden, &agent)?.refused(
        422,
        "This agent asks first. Only one on Auto can work in channels.",
    )?;
    level(&ws, workflow, "auto")?;
    let path = format!("/channels/{garden}/messages");
    ws.create(&path, json!({ "text": "@Scout before the choice" }))?;
    choose_own(&ws, &garden, &agent)?.ok()?;
    let same = app(env, ws.identity_id, "Scout")?;
    let give = json!({ "action": "give", "channel": garden, "task": Uuid::new_v4(),
        "agent": "Scout", "from": Uuid::new_v4(), "goal": "a", "settled": "a", "check": "a",
        "stop": "a", "session": "a" });
    let read = tool(
        &ws,
        &same,
        "channel_read",
        json!({ "channel": garden, "session": "a" }),
    )?;
    if !read["orchestrator"].is_null() {
        return Err(format!("an app named Scout leads: {}", excerpt(&read)));
    }
    refused(&ws, &same, LEAD, give, "Nothing was given.")?;

    // Nothing that others write starts it, nor what was said before the choice.
    as_mara("POST", &path, json!({ "text": "@Scout from Mara" }))?.status(201)?;
    let codex = app(env, ws.identity_id, "Codex")?;
    tool(
        &ws,
        &codex,
        "channel_post",
        json!({ "channel": garden, "text": "@Scout from Codex" }),
    )?;
    ws.create(&path, json!({ "text": "Nobody is named" }))?;
    minute(&ws, workflow, 0)?;
    ws.create(&path, json!({ "text": "@Scout weed the garden" }))?;
    let run = minute(&ws, workflow, 1)?;
    let (context, prompt) = (&run["context"], run["prompt"].as_str().unwrap_or_default());
    if context["untrusted_read"] != json!(true)
        || context["fetches"] != json!(false)
        || context["remote_servers"] != json!([])
        || !context["limited_to"].is_array()
    {
        return Err(format!("the run started as {context}"));
    }
    if !prompt.contains("weed the garden") || prompt.contains("before the choice") {
        return Err(format!("the run's prompt: {prompt}"));
    }
    model.holds("weed the garden", 1)?;
    let offered = model.held_body("weed the garden")?;
    for (name, there) in [
        ("channel_post", true),
        ("channel_orchestrate", true),
        ("tasks_list", true),
        ("channel_wait", false),
        ("tasks_hand_off", false),
        ("web_search", false),
        ("events_list", false),
        ("notes_publish", false),
    ] {
        if offered.contains(&format!("\"name\":\"{name}\"")) != there {
            return Err(format!("{name} is offered: {}", !there));
        }
    }
    Ok(())
}

/// What a run was started for starts no second one, whatever became of it, and what it
/// left goes to the member. The limits of its workflow hold.
fn own_starts_once(env: &Env) -> Outcome {
    let model = Holding::new(|_| None)?;
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let (agent, workflow) = scout(&ws, model.port)?;
    choose_own(&ws, &garden, &agent)?.ok()?;
    let path = format!("/channels/{garden}/messages");
    ws.create(&path, json!({ "text": "@Scout look" }))?;
    minute(&ws, workflow, 1)?;
    // One run at a time, and one for all that came meanwhile.
    ws.create(&path, json!({ "text": "@Scout again" }))?;
    ws.create(&path, json!({ "text": "@Scout and again" }))?;
    minute(&ws, workflow, 1)?;
    over(&ws, workflow)?;
    minute(&ws, workflow, 2)?;
    over(&ws, workflow)?;
    minute(&ws, workflow, 2)?;
    env.exec(
        sqlx::query(
            "WITH made AS MATERIALIZED (SELECT gen_random_uuid() AS id FROM generate_series(1, 22)) \
             INSERT INTO ai_runs (id, user_id, account_id, prompt, context, conversation_id, \
             workflow_id, status, transcript, created_at, updated_at, started_by) \
             SELECT made.id, r.user_id, r.account_id, '', '{}', made.id, r.workflow_id, 'done', \
             '[]', now() AT TIME ZONE 'UTC' - interval '1 hour', now(), 'person' \
             FROM made, ai_runs r WHERE r.id = \
             (SELECT id FROM ai_runs WHERE workflow_id = $1 LIMIT 1)",
        )
        .bind(workflow),
    )?;
    ws.create(&path, json!({ "text": "@Scout at the limit" }))?;
    minute(&ws, workflow, 24)?;
    minute(&ws, workflow, 24)?;
    let told: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM notifications WHERE user_id = $1 AND kind = 'workflow_limit'",
        )
        .bind(ws.user_id),
    )?;
    let people = ws.get(&format!("/channels/{garden}/people"))?;
    people.same("/orchestrator/agent/why", json!("capped"))?;
    if told != 1 {
        return Err(format!("the owner was told {told} times of the limit"));
    }
    Ok(())
}

/// An own agent that was given a task and stops before it finished: the member has the
/// work, once, and no token can close it. After it went back to the agent and that was
/// deleted, the member has it again.
fn own_leaves(env: &Env) -> Outcome {
    let model = Holding::new(|_| None)?;
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let (agent, workflow) = scout(&ws, model.port)?;
    let give = with(led.give(), json!({ "agent": "Scout" }));
    // It could read notes for one that may not.
    refused(&ws, &led.lead, LEAD, give.clone(), "Scout can")?;
    // One signed in with Change may do as much.
    let areas = [
        "notes",
        "tasks",
        "projects",
        "tags",
        "routines",
        "calendar",
        "focus",
        "notifications",
        "extensions",
    ];
    let change = areas.map(|area| [format!("read:{area}"), format!("write:{area}")]);
    env.exec(
        sqlx::query("UPDATE sessions SET scopes = $2 WHERE token = $1")
            .bind(token_digest(&led.lead))
            .bind(change.concat()),
    )?;
    let given = tool(&ws, &led.lead, LEAD, give)?;
    if given["to"] != json!("Scout") || given["listens"] != json!(true) {
        return Err(format!("the brief answered {}", excerpt(&given)));
    }
    // It never used the channel before.
    ws.create(
        &format!("/channels/{}/messages", led.garden),
        json!({ "text": "@Scout and the path", "thread": led.task }),
    )?;
    let run = minute(&ws, workflow, 1)?;
    led.is(&ws, "working", "inbox")?;
    let prompt = run["prompt"].as_str().unwrap_or_default();
    if !prompt.contains("No weeds") || !prompt.contains("and the path") {
        return Err(format!("the run's prompt: {prompt}"));
    }
    minute(&ws, workflow, 1)?;
    led.is(&ws, "working", "inbox")?;
    let id = run["id"].as_str().unwrap_or_default().to_string();
    ws.post(&format!("/ai/runs/{id}/cancel"), json!({}))?.ok()?;
    minute(&ws, workflow, 1)?;
    led.is(&ws, "yours", "inbox")?;
    minute(&ws, workflow, 1)?;
    let cards = ws.get("/channels/checks")?;
    cards.same("/0/why", json!("stopped"))?;
    cards.same("/0/agent", json!("Scout"))?;
    let (close, account) = (format!("/tasks/{}/complete", led.task), ws.account());
    let none = aquamarine_contract::Body::None;
    env.call("POST", &close, Some(&led.lead), Some(&account), none)?
        .status(422)?;
    let (card, version) = led.card(&ws)?;
    let back = json!({ "text": "Go on", "version": version, "request_id": "a" });
    ws.post(&card, back)?.ok()?;
    over(&ws, workflow)?;
    minute(&ws, workflow, 2)?;
    led.is(&ws, "working", "inbox")?;
    ws.delete(&format!("/settings/agents/{agent}"))?
        .status(204)?;
    workflows_job(env)?;
    led.is(&ws, "yours", "inbox")?;
    ws.get("/channels/checks")?.same("/0/why", json!("stopped"))
}

/// While AI is off or the owner's runs of the day are used up, what they wrote waits:
/// they are told once, and one run has all of it afterwards.
fn own_waits(env: &Env) -> Outcome {
    let model = Holding::new(|_| None)?;
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let (agent, workflow) = scout(&ws, model.port)?;
    choose_own(&ws, &garden, &agent)?.ok()?;
    let path = format!("/channels/{garden}/messages");
    let told = || -> Result<i64, String> {
        env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM notifications WHERE user_id = $1")
                .bind(ws.user_id),
        )
    };
    let ai = |on: bool| {
        env.exec(
            sqlx::query("UPDATE users SET ai_enabled = $2 WHERE id = $1")
                .bind(ws.user_id)
                .bind(on),
        )
    };
    let most = |runs: i64| {
        ws.patch(
            "/me",
            json!({ "preferences": { "workflow_daily_runs": runs } }),
        )?
        .ok()
    };
    ai(false)?;
    ws.create(&path, json!({ "text": "@Scout the beds" }))?;
    minute(&ws, workflow, 0)?;
    minute(&ws, workflow, 0)?;
    ai(true)?;
    let first = minute(&ws, workflow, 1)?;
    over(&ws, workflow)?;
    most(1)?;
    // Of today, also just after midnight.
    env.exec(
        sqlx::query("UPDATE ai_runs SET created_at = now() AT TIME ZONE 'UTC' WHERE id = $1::uuid")
            .bind(first["id"].as_str().unwrap_or_default().to_string()),
    )?;
    ws.create(&path, json!({ "text": "@Scout the path" }))?;
    minute(&ws, workflow, 1)?;
    minute(&ws, workflow, 1)?;
    if told()? != 2 {
        return Err(format!("the owner was told {} times", told()?));
    }
    most(9)?;
    let second = minute(&ws, workflow, 2)?;
    for (run, text) in [(first, "the beds"), (second, "the path")] {
        if !run["prompt"].as_str().unwrap_or_default().contains(text) {
            return Err(format!("the run's prompt: {}", run["prompt"]));
        }
    }
    Ok(())
}

/// The answer to its question starts an own agent, which is told whether its owner or
/// another member wrote it.
fn own_answered(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let garden = project(&ws)?;
    let channel = garden.clone();
    let model = Holding::new(move |body| {
        let ask = json!({ "action": "ask", "channel": channel, "question": "Cut it?",
            "reason": "It is old", "choices": ["Yes", "No"] });
        Some(
            match body.contains("cut the tree") && !body.contains("call_ask") {
                true => interrupted_runs::call("call_ask", "channel_ask", ask),
                false => interrupted_runs::DONE.into(),
            },
        )
    })?;
    let (agent, workflow) = scout(&ws, model.port)?;
    choose_own(&ws, &garden, &agent)?.ok()?;
    let (_, lee, _, theirs) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    let account = ws.account();
    let path = format!("/channels/{garden}/messages");
    let mut count = 0;
    for (token, owner) in [(&ws.token, true), (&theirs, false)] {
        ws.create(&path, json!({ "text": "@Scout cut the tree" }))?;
        count += 1;
        let run = minute(&ws, workflow, count)?;
        super::ai::finished(&ws, run["id"].as_str().unwrap_or_default())?;
        let asked: Uuid = env.scalar(
            sqlx::query_scalar(
                "SELECT message_id FROM channel_questions WHERE account_id = $1 AND answer_id IS NULL",
            )
            .bind(ws.account_id),
        )?;
        let yes = json!({ "choice": 0, "version": 1, "request_id": "a" });
        let body = aquamarine_contract::Body::Json(&yes);
        let answer = format!("/channels/questions/{asked}/answer");
        env.call("POST", &answer, Some(token), Some(&account), body)?
            .ok()?;
        over(&ws, workflow)?;
        count += 1;
        let run = minute(&ws, workflow, count)?;
        let prompt = run["prompt"].as_str().unwrap_or_default();
        if !prompt.contains(&format!("\"by_your_member\":{owner}")) {
            return Err(format!("the run's prompt: {prompt}"));
        }
        super::ai::finished(&ws, run["id"].as_str().unwrap_or_default())?;
        over(&ws, workflow)?;
    }
    Ok(())
}

/// An own agent that a question started makes a task, but gives it only once its owner
/// wrote again.
fn own_ends(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let led = led(&ws)?;
    let (garden, task, from) = (led.garden.clone(), led.task.clone(), led.from.clone());
    let made = std::sync::Mutex::new(String::new());
    let model = Holding::new(move |body| {
        const MADE: &str = "record's id is ";
        let mut made = made.lock().unwrap();
        if let Some(at) = body.find(MADE) {
            *made = body[at + MADE.len()..].chars().take(36).collect();
        }
        let give = |id: &str, task: &str| {
            let give = json!({ "action": "give", "channel": garden, "task": task, "agent": "Doer",
                "from": from, "goal": "a", "settled": "a", "check": "a", "stop": "a" });
            interrupted_runs::call(id, LEAD, give)
        };
        let new = json!({ "title": "Another", "project_id": garden });
        Some(match body {
            _ if body.contains("call_give") => interrupted_runs::DONE.into(),
            _ if body.contains("@Scout start") => give("call_give", &task),
            _ if body.contains("@Scout go on") || body.contains("call_make") => {
                give("call_give", &made)
            }
            _ => interrupted_runs::call("call_make", "tasks_create", new),
        })
    })?;
    let (agent, workflow) = scout(&ws, model.port)?;
    choose_own(&ws, &led.garden, &agent)?.ok()?;
    env.exec(
        sqlx::query("UPDATE sessions SET account_id = $2 WHERE token = $1")
            .bind(token_digest(&led.doer))
            .bind(ws.account_id),
    )?;
    let path = format!("/channels/{}/messages", led.garden);
    let run = |count: i64, briefs: i64| -> Outcome {
        let run = minute(&ws, workflow, count)?;
        super::ai::finished(&ws, run["id"].as_str().unwrap_or_default())?;
        over(&ws, workflow)?;
        let given: i64 = env.scalar(
            sqlx::query_scalar("SELECT count(*) FROM task_briefs WHERE account_id = $1")
                .bind(ws.account_id),
        )?;
        match given == briefs {
            true => Ok(()),
            false => Err(format!(
                "{given} tasks were given after {count} runs {}",
                run["id"]
            )),
        }
    };
    ws.create(&path, json!({ "text": "@Scout start" }))?;
    run(1, 1)?;
    tool(&ws, &led.doer, "tasks_claim", led.claim())?;
    let ask = json!({ "action": "ask", "channel": led.garden, "task": led.task, "session": "a",
        "question": "Which?", "reason": "Two are there", "choices": ["Left", "Right"] });
    tool(&ws, &led.doer, "channel_ask", ask)?;
    run(2, 1)?;
    ws.create(&path, json!({ "text": "@Scout go on" }))?;
    run(3, 2)
}
