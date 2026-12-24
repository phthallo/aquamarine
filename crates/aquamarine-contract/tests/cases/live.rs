//! `GET /live`: the event stream the app syncs from instead of asking every
//! few seconds, and the device-driven run of a local model it follows.
use aquamarine_contract::{Env, Events, Outcome};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("live/changes-notice-ids-and-kinds", changes_notice),
    case("live/changes-follow-token-scopes", changes_follow_scopes),
    case("live/run-text-for-its-member-with-ai-on", run_text),
    case("live/working-notice-for-its-member", working_notice),
    case("live/refusals", refusals),
    case("live/local-model-runs-on-the-device", local_model),
];

/// A write sends the newest change id and the record type, never its text.
fn changes_notice(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let mut events = env.events("/live", &ws.token, &ws.account())?;
    events.next_named("ready")?;
    ws.create("/tasks", json!({ "title": "Water the ferns" }))?;
    let notice = events.next_named("changes")?;
    if notice.to_string().contains("ferns") {
        return Err(format!("the notice holds the task's text: {notice}"));
    }
    if notice["types"] != json!(["Task"]) {
        return Err(format!("expected types [\"Task\"], got {notice}"));
    }
    let feed = ws.get("/changes?since=0")?;
    if notice["cursor"] != *feed.at("/cursor") {
        return Err(format!(
            "notice cursor {} is not the feed's {}",
            notice["cursor"],
            feed.at("/cursor")
        ));
    }
    Ok(())
}

/// A token that reads only tasks hears nothing of a note.
fn changes_follow_scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = ws.scoped(&["read:tasks"])?;
    let mut events = env.events("/live", &token, &ws.account())?;
    events.next_named("ready")?;
    ws.create("/pages", json!({ "title": "Diary", "body": "x" }))?;
    ws.create("/tasks", json!({ "title": "Weed" }))?;
    let notice = events.next_named("changes")?;
    if notice["types"] != json!(["Task"]) {
        return Err(format!("expected only the task's notice, got {notice}"));
    }
    Ok(())
}

/// A run's reply goes to its member's stream, the new text only after the
/// first event; with AI off it does not go at all.
fn run_text(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let insert_run = |user: Uuid| {
        let run = Uuid::new_v4();
        env.exec(
            sqlx::query(
                "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, \
                 status, created_at, updated_at) VALUES ($1, $2, $3, $1, 'Hi', 'Hel', 'running', \
                 now(), now())",
            )
            .bind(run)
            .bind(user)
            .bind(ws.account_id),
        )
        .map(|_| run)
    };
    let set_reply = |run: Uuid, reply: &str| {
        env.exec(
            sqlx::query("UPDATE ai_runs SET reply = $2 WHERE id = $1")
                .bind(run)
                .bind(reply.to_string()),
        )
    };

    // AI off: the run's write sends only the notice that holds no text.
    let mut off = env.events("/live", &ws.token, &ws.account())?;
    off.next_named("ready")?;
    insert_run(ws.user_id)?;
    ws.create("/tasks", json!({ "title": "Weed" }))?;
    next_is(&mut off, "working")?;
    next_is(&mut off, "changes")?;
    drop(off);

    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let mut on = env.events("/live", &ws.token, &ws.account())?;
    on.next_named("ready")?;
    let run = insert_run(ws.user_id)?;
    let started = on.next_named("run")?;
    expect(
        &started,
        json!({ "id": run.to_string(), "status": "running", "at": 0, "text": "Hel", "actions": 0 }),
    )?;
    set_reply(run, "Hello")?;
    let grown = on.next_named("run")?;
    expect(&grown, json!({ "at": 3, "text": "lo" }))?;
    Ok(())
}

/// Each write that changes what `GET /working` answers a member sends their
/// full sessions one notice, with AI off too; a write of the reply sends
/// none, and neither a scoped token nor another member hears any.
fn working_notice(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let account = ws.account();
    let (_, lee_user, _, lee_token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee_user.ok_or("no user")?, 0)?;
    let mut mine = env.events("/live", &ws.token, &account)?;
    expect(&mine.next_named("ready")?, json!({ "working": true }))?;
    let mut scoped = env.events("/live", &ws.scoped(&["read:tasks"])?, &account)?;
    expect(&scoped.next_named("ready")?, json!({ "working": false }))?;
    let mut lee = env.events("/live", &lee_token, &account)?;
    lee.next_named("ready")?;

    let run = Uuid::new_v4();
    env.exec(
        sqlx::query(
            "INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, status, \
             created_at, updated_at) VALUES ($1, $2, $3, $1, 'Hi', 'running', now(), now())",
        )
        .bind(run)
        .bind(ws.user_id)
        .bind(ws.account_id),
    )?;
    next_is(&mut mine, "working")?;
    env.exec(sqlx::query("UPDATE ai_runs SET reply = 'Hello' WHERE id = $1").bind(run))?;
    ws.create("/tasks", json!({ "title": "Weed" }))?;
    next_is(&mut mine, "changes")?;
    next_is(&mut scoped, "changes")?;
    next_is(&mut lee, "changes")?;

    env.exec(sqlx::query("UPDATE ai_runs SET step = 'Reading a note' WHERE id = $1").bind(run))?;
    next_is(&mut mine, "working")?;
    env.exec(
        sqlx::query(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
             status, created_at, updated_at) VALUES ($1, $2, $3, 'tasks_create', '{}', \
             'Create task', 'proposed', now(), now())",
        )
        .bind(run)
        .bind(ws.user_id)
        .bind(ws.account_id),
    )?;
    next_is(&mut mine, "working")?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET status = 'dismissed' WHERE ai_run_id = $1").bind(run),
    )?;
    next_is(&mut mine, "working")?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET status = 'done', question = $2 WHERE id = $1")
            .bind(run)
            .bind(json!({ "text": "Which one?", "options": [] })),
    )?;
    next_is(&mut mine, "working")?;
    ws.post(&format!("/ai/runs/{run}/dismiss_question"), json!({}))?
        .status(204)?;
    next_is(&mut mine, "working")?;
    let workflow: Uuid = env.insert(
        sqlx::query(
            "INSERT INTO workflows (account_id, user_id, name, instructions, created_at, \
             updated_at) VALUES ($1, $2, 'Recap', 'Recap', now(), now()) RETURNING id",
        )
        .bind(ws.account_id)
        .bind(ws.user_id),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE workflows SET session_next_at = now() + interval '1 minute' WHERE id = $1",
        )
        .bind(workflow),
    )?;
    next_is(&mut mine, "working")
}

/// The stream's next event, skipping none, is `name`.
fn next_is(events: &mut Events, name: &str) -> Outcome {
    let (got, data) = events.event()?;
    if got != name {
        return Err(format!("expected a {name} event, got {got}: {data}"));
    }
    Ok(())
}

/// Each `key` in `wanted` has the same value in `got`.
fn expect(got: &Value, wanted: Value) -> Outcome {
    for (key, value) in wanted.as_object().into_iter().flatten() {
        if got[key] != *value {
            return Err(format!("{key}: expected {value}, got {got}"));
        }
    }
    Ok(())
}

/// No session, no stream; one session holds four streams at most.
fn refusals(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    env.call(
        "GET",
        "/live",
        None,
        Some(&ws.account()),
        aquamarine_contract::Body::None,
    )?
    .status(401)?;
    let open: Vec<_> = (0..4)
        .map(|_| env.events("/live", &ws.token, &ws.account()))
        .collect::<Result<_, _>>()?;
    ws.get("/live")?.status(429)?;
    drop(open);
    Ok(())
}

/// A local model accepts any http address, is never tested by the server,
/// and a run with it is handed to the app that asked, with no job queued.
fn local_model(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch("/ai/settings", json!({ "ai_enabled": true }))?
        .ok()?;
    let made = ws.post(
        "/ai/providers",
        json!({ "name": "Ollama", "kind": "openai", "model": "llama3.1",
            "base_url": "http://localhost:11434/v1", "local": true }),
    )?;
    made.status(201)?;
    made.same("/local", json!(true))?;
    let provider = made.at("/id").as_str().unwrap_or_default().to_string();
    ws.post(&format!("/ai/providers/{provider}/test"), json!({}))?
        .refused(
            422,
            "The server doesn't call a local model. Ask it something in the AI bar to test it.",
        )?;

    let bound = env.session(ws.identity_id, None, Some(ws.account_id))?;
    env.call(
        "POST",
        "/ai/runs",
        Some(&bound),
        Some(&ws.account()),
        aquamarine_contract::Body::Json(&json!({ "prompt": "Hi" })),
    )?
    .refused(
        422,
        "Your model is a local one, which only the app can use.",
    )?;

    let run = ws.post("/ai/runs", json!({ "prompt": "What's on today?" }))?;
    run.status(202)?;
    let id = run.at("/id").clone();
    run.same("/device_loop/run_id", id.clone())?;
    run.same("/device_loop/provider_id", json!(provider))?;
    if !run.at("/device_loop/tools").is_array() || !run.at("/device_loop/system_prompt").is_string()
    {
        return Err(format!(
            "expected tools and a system prompt in {}",
            run.body
        ));
    }
    let queued: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM queue_jobs WHERE args->>'run_id' = $1")
            .bind(id.as_str().unwrap_or_default().to_string()),
    )?;
    if queued != 0 {
        return Err(format!("a local model's run queued {queued} server jobs"));
    }
    Ok(())
}
