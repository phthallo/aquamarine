//! /working (`src/routes/working.rs`): AI work in progress, and Stop.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("working/running-runs-with-steps-and-target", running),
    case("working/last-finished-runs", finished),
    case("working/finished-follow-up-question", follow_up),
    case(
        "working/finished-with-a-dismissed-question",
        dismissed_question,
    ),
    case("working/finished-with-a-failed-change", failed_change),
    case("working/stop-ends-a-run-and-its-session", stop),
];

fn run(
    ws: &Workspace,
    prompt: &str,
    context: Value,
    workflow: Option<Uuid>,
) -> Result<Uuid, String> {
    let id = Uuid::new_v4();
    ws.env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, context, status, workflow_id, created_at, updated_at) VALUES ($1, $2, $3, $1, $4, $5, 'running', $6, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC')")
            .bind(id)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(prompt.to_string())
            .bind(context)
            .bind(workflow),
    )?;
    Ok(id)
}

fn workflow(ws: &Workspace, name: &str) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO workflows (account_id, user_id, name, instructions, created_at, updated_at) VALUES ($1, $2, $3, 'Recap', now(), now()) RETURNING id")
            .bind(ws.account_id)
            .bind(ws.user_id)
            .bind(name.to_string()),
    )
}

/// A run that started a day ago and ended `minutes` ago.
fn ended(
    ws: &Workspace,
    prompt: &str,
    context: Value,
    workflow: Option<Uuid>,
    status: &str,
    minutes: i32,
) -> Result<Uuid, String> {
    let id = run(ws, prompt, context, workflow)?;
    ws.env.exec(
        sqlx::query(
            "UPDATE ai_runs SET status = $2, created_at = now() AT TIME ZONE 'UTC' - interval '1 day', \
             updated_at = now() AT TIME ZONE 'UTC' - make_interval(mins => $3) WHERE id = $1",
        )
        .bind(id)
        .bind(status.to_string())
        .bind(minutes),
    )?;
    Ok(id)
}

fn action(ws: &Workspace, run: Uuid, status: &str, summary: &str) -> Outcome {
    ws.env.exec(
        sqlx::query("INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, status, created_at, updated_at) VALUES ($1, $2, $3, 'tasks_create', '{}', $5, $4, clock_timestamp(), now())")
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(status.to_string())
            .bind(summary.to_string()),
    )?;
    Ok(())
}

/// The `finished` rows, each cut to `fields`.
fn rows(ws: &Workspace, fields: &[&str]) -> Result<Vec<Value>, String> {
    let resp = ws.get("/working")?;
    resp.ok()?;
    let list = resp.at("/finished").as_array().ok_or("no finished list")?;
    Ok(list
        .iter()
        .map(|row| json!(fields.iter().map(|f| row[*f].clone()).collect::<Vec<_>>()))
        .collect())
}

fn expect(got: Vec<Value>, wanted: Vec<Value>) -> Outcome {
    if got != wanted {
        return Err(format!("expected {wanted:?}, got {got:?}"));
    }
    Ok(())
}

/// A conversation's row is titled with its first message, or with the journal
/// entry its last run is about, and says how that run ended, so an earlier
/// run's change is on it only while the member has yet to decide it.
fn follow_up(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let earlier = ["rejected", "applied", "failed", "undone", "proposed"];
    let task = json!({ "tool": "tasks_create", "remote": false, "summary": "Create task Read" });
    let mut wanted = vec![];
    for (minutes, status) in (1..).zip(earlier) {
        let asked = ended(&ws, "Add a task", json!({}), None, "done", 60)?;
        action(&ws, asked, status, "Create task Read")?;
        let next = ended(&ws, "How many are due?", json!({}), None, "done", minutes)?;
        env.exec(
            sqlx::query("UPDATE ai_runs SET conversation_id = $2 WHERE id = $1")
                .bind(next)
                .bind(asked),
        )?;
        let (proposed, change) = match status {
            "proposed" => (1, task.clone()),
            _ => (0, Value::Null),
        };
        let [next, asked] = [next, asked].map(|id| id.to_string());
        wanted.push(json!([
            next,
            asked,
            "Add a task",
            0,
            0,
            0,
            0,
            proposed,
            change
        ]));
    }
    // A day's journal entries share a conversation, and a reply names the run it answers.
    let entry = json!({ "capture": true });
    let first = ended(&ws, "Walked home with Sam", entry.clone(), None, "done", 62)?;
    let second = ended(&ws, "Lunch with Leo", entry, None, "done", 61)?;
    let answer = json!({ "capture": true, "answers": second });
    let reply = ended(&ws, "Leo Park", answer, None, "done", 6)?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET conversation_id = $1 WHERE id IN ($2, $3)")
            .bind(first)
            .bind(second)
            .bind(reply),
    )?;
    let [reply, first] = [reply, first].map(|id| id.to_string());
    let title = "Lunch with Leo";
    wanted.push(json!([reply, first, title, 0, 0, 0, 0, 0, null]));
    let fields = "id group_id title made undone dismissed failed proposed change";
    let fields: Vec<&str> = fields.split(' ').collect();
    expect(rows(&ws, &fields)?, wanted)
}

/// A dismissed question waits no more, here or in Needs you. Only the member
/// who was asked can dismiss it.
fn dismissed_question(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let asked = ended(&ws, "Move the dentist", json!({}), None, "done", 1)?;
    let plain = ended(&ws, "Plan the week", json!({}), None, "done", 2)?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET question = $2, created_at = now() AT TIME ZONE 'UTC' - interval '1 hour' WHERE id = $1")
            .bind(asked)
            .bind(json!({ "text": "Which one?", "options": ["Dr Lee"] })),
    )?;
    // Only a member with AI on can read the run itself.
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let path = format!("/ai/runs/{asked}/dismiss_question");
    let (_, user, _, other) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, user.ok_or("the identity has no user")?, 0)?;
    env.call(
        "POST",
        &path,
        Some(&other),
        Some(&ws.account()),
        Body::Json(&json!({})),
    )?
    .status(404)?;
    ws.post(&format!("/ai/runs/{plain}/dismiss_question"), json!({}))?
        .refused(422, "This run asked no question")?;
    ws.get("/needs")?
        .same("/items/0/id", json!(asked.to_string()))?;
    ws.post(&path, json!({}))?.status(204)?;
    ws.get("/needs")?.same("/count", json!(0))?;
    ws.get(&format!("/ai/runs/{asked}"))?.same(
        "/question",
        json!({ "text": "Which one?", "options": ["Dr Lee"], "dismissed": true }),
    )?;
    expect(
        rows(&ws, &["id", "asks"])?,
        vec![
            json!([asked.to_string(), false]),
            json!([plain.to_string(), false]),
        ],
    )
}

/// A change that could not be made is counted and named, and its run is not
/// one of those that left nothing.
fn failed_change(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let recap = workflow(&ws, "Lecture recap")?;
    let broken = ended(&ws, "Recap", json!({}), Some(recap), "done", 1)?;
    action(&ws, broken, "applied", "Create task Read")?;
    action(&ws, broken, "failed", "Create task Write")?;
    let only = ended(&ws, "Recap", json!({}), Some(recap), "done", 2)?;
    action(&ws, only, "failed", "Create task Rest")?;
    let idle = ended(&ws, "Recap", json!({}), Some(recap), "done", 3)?;
    let change =
        |summary: &str| json!({ "tool": "tasks_create", "remote": false, "summary": summary });
    expect(
        rows(&ws, &["id", "made", "failed", "change"])?,
        vec![
            json!([broken.to_string(), 1, 1, change("Create task Write")]),
            json!([only.to_string(), 0, 1, change("Create task Rest")]),
            json!([idle.to_string(), 0, 0, null]),
        ],
    )
}

fn running(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = Uuid::new_v4();
    let asked = run(
        &ws,
        "Plan the hackathon schedule\nwith rooms",
        json!({ "task_ids": [task.to_string()] }),
        None,
    )?;
    env.exec(
        sqlx::query("INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, status, created_at, updated_at) VALUES ($1, $2, $3, 'notes_create', '{}', 'Create note “Run of show”', 'applied', now(), now())")
            .bind(asked)
            .bind(ws.user_id)
            .bind(ws.account_id),
    )?;
    env.exec(sqlx::query("UPDATE ai_runs SET step = 'Reading 2 notes' WHERE id = $1").bind(asked))?;
    // A finished run is not working.
    env.exec(
        sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, status, created_at, updated_at) VALUES ($3, $1, $2, $3, 'Done already', 'done', now(), now())")
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(Uuid::new_v4()),
    )?;
    let recap = workflow(&ws, "Lecture recap")?;
    env.exec(
        sqlx::query("UPDATE workflows SET session_id = gen_random_uuid(), session_next_at = now() AT TIME ZONE 'UTC' + interval '1 minute' WHERE id = $1")
            .bind(recap),
    )?;
    let resp = ws.get("/working")?;
    resp.ok()?;
    resp.same("/count", json!(2))?;
    resp.same("/items/0/kind", json!("waiting"))?;
    resp.same("/items/0/id", json!(recap.to_string()))?;
    resp.same(
        "/items/0/writer",
        json!({ "kind": "workflow", "name": "Lecture recap" }),
    )?;
    resp.same("/items/0/run_number", json!(1))?;
    resp.same("/items/1/kind", json!("run"))?;
    resp.same("/items/1/title", json!("Plan the hackathon schedule"))?;
    resp.same("/items/1/writer/kind", json!("ai"))?;
    resp.same(
        "/items/1/target",
        json!({ "kind": "task", "id": task.to_string() }),
    )?;
    resp.same("/items/1/steps", json!(["Create note “Run of show”"]))?;
    resp.same("/items/1/step_count", json!(1))?;
    resp.same("/items/1/step", json!("Reading 2 notes"))?;
    let first = ws.get("/working?limit=1")?;
    let next = first
        .at("/next")
        .as_str()
        .ok_or("no next cursor")?
        .to_string();
    ws.get(&format!("/working?limit=1&after={next}"))?
        .same("/items/0/id", json!(asked.to_string()))?;
    // Another member sees none of it.
    let (_, lee_user, _, lee) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee_user.ok_or("no user")?, 0)?;
    env.call(
        "GET",
        "/working",
        Some(&lee),
        Some(&ws.account()),
        Body::None,
    )?
    .same("/count", json!(0))?;
    let token = ws.scoped(&["read:tasks"])?;
    env.call(
        "GET",
        "/working",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .refused(403, "this token cannot use working")?;
    Ok(())
}

/// The runs that ended, the latest first, one per conversation, with what
/// each left; none that are only records of changes or stand for another. A
/// workflow's runs that changed and sent nothing are one row, at the latest's
/// place.
fn finished(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let ended = |prompt: &str, context, workflow, status: &str, minutes| {
        ended(&ws, prompt, context, workflow, status, minutes)
    };
    let action = |id, status: &str, summary: &str| action(&ws, id, status, summary);
    let recap = workflow(&ws, "Lecture recap")?;
    let lecture = Uuid::new_v4();
    let failed = ended(
        &format!("Recap\n\n<changed_records>\nPage {lecture} updated\n</changed_records>"),
        json!({}),
        Some(recap),
        "failed",
        1,
    )?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET error = E'No model.\\nAdd one.' WHERE id = $1")
            .bind(failed),
    )?;
    // A workflow on Suggest shows its changes where they apply, not in Needs you.
    action(failed, "proposed", "Create task Read")?;
    env.exec(
        sqlx::query("UPDATE workflows SET suggest_only = true, saves = false WHERE id = $1")
            .bind(recap),
    )?;
    let asked = ended("Plan the week\nwith rooms", json!({}), None, "done", 2)?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET reply = E'\\nPlanned **four** days.\\nMore' WHERE id = $1")
            .bind(asked),
    )?;
    action(asked, "applied", "Create task Book")?;
    for room in ["Mon", "Tue", "Wed", "Thu"] {
        action(asked, "proposed", &format!("Create event {room}"))?;
    }
    action(asked, "rejected", "Create event Sun")?;
    let stopped = ended("Sort the inbox", json!({}), None, "cancelled", 3)?;
    action(stopped, "applied", "Move to Bills")?;
    // More runs than the list holds, so one is folded before the list is cut.
    let people = workflow(&ws, "People pages")?;
    let checked = ended("Check", json!({}), Some(people), "done", 4)?;
    for minutes in 5..17 {
        ended("Check", json!({}), Some(people), "done", minutes)?;
    }
    let notified = ended("Check", json!({}), Some(people), "done", 17)?;
    action(notified, "applied", "Notify you: “Call Sam”")?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET tool = 'notify_me' WHERE ai_run_id = $1").bind(notified),
    )?;
    let logged = ended("Check", json!({}), Some(people), "done", 18)?;
    action(logged, "applied", "Log a call with Sam")?;
    let earlier = ended("The question before", json!({}), None, "done", 19)?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET conversation_id = $2 WHERE id = $1")
            .bind(earlier)
            .bind(asked),
    )?;
    ended("A try", json!({ "replay": true }), Some(recap), "done", 5)?;
    ended("A booking", json!({ "booking": "x" }), None, "done", 5)?;
    ended(
        "Retried",
        json!({ "retried": true }),
        Some(recap),
        "failed",
        5,
    )?;
    ended("Long ago", json!({}), None, "done", 60 * 24 * 8)?;
    // A row the server made only to hold changes, which never ran.
    env.exec(
        sqlx::query("UPDATE ai_runs SET status = 'done' WHERE id = $1").bind(run(
            &ws,
            "Review waiting changes",
            json!({}),
            None,
        )?),
    )?;

    let resp = ws.get("/working")?;
    resp.ok()?;
    resp.same("/count", json!(0))?;
    let list = resp.at("/finished").as_array().ok_or("no finished list")?;
    let ids: Vec<&str> = list.iter().filter_map(|r| r["id"].as_str()).collect();
    let wanted = [failed, asked, stopped, checked, notified, logged].map(|id| id.to_string());
    if ids != wanted {
        return Err(format!("expected {wanted:?}, got {list:?}"));
    }
    resp.same(
        "/finished/0/writer",
        json!({ "kind": "workflow", "name": "Lecture recap" }),
    )?;
    resp.same(
        "/finished/0/target",
        json!({ "kind": "note", "id": lecture.to_string() }),
    )?;
    resp.same("/finished/0/workflow_id", json!(recap.to_string()))?;
    resp.same("/finished/0/status", json!("failed"))?;
    resp.same("/finished/0/waiting", json!(0))?;
    resp.same("/finished/0/proposed", json!(1))?;
    resp.same("/finished/0/change/summary", json!("Create task Read"))?;
    resp.same("/finished/0/summary", json!("No model."))?;
    resp.same("/finished/1/title", json!("Plan the week"))?;
    resp.same("/finished/1/status", json!("done"))?;
    resp.same("/finished/1/made", json!(1))?;
    resp.same("/finished/1/waiting", json!(4))?;
    resp.same("/finished/1/proposed", json!(4))?;
    resp.same(
        "/finished/1/change",
        json!({ "tool": "tasks_create", "remote": false, "summary": "Create event Mon" }),
    )?;
    resp.same("/finished/1/summary", json!(""))?;
    resp.same("/finished/2/status", json!("stopped"))?;
    resp.same("/finished/2/change/summary", json!("Move to Bills"))?;
    resp.same("/finished/3/runs", json!(13))?;
    resp.same("/finished/3/change", json!(null))?;
    // A notification is no change, but the run that sent it did something.
    resp.same("/finished/4/sent", json!(1))?;
    resp.same("/finished/4/made", json!(0))?;
    resp.same("/finished/4/change", json!(null))?;
    resp.same("/finished/5/runs", json!(1))?;
    resp.same("/finished/5/sent", json!(0))?;

    let (_, lee_user, _, lee) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee_user.ok_or("no user")?, 0)?;
    env.call(
        "GET",
        "/working",
        Some(&lee),
        Some(&ws.account()),
        Body::None,
    )?
    .same("/finished", json!([]))?;
    Ok(())
}

fn stop(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let recap = workflow(&ws, "Lecture recap")?;
    let session = Uuid::new_v4();
    let id = run(&ws, "Recap", json!({}), Some(recap))?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET session_id = $2 WHERE id = $1")
            .bind(id)
            .bind(session),
    )?;
    env.exec(
        sqlx::query("UPDATE workflows SET session_id = $2, session_next_at = now() AT TIME ZONE 'UTC' + interval '1 hour' WHERE id = $1")
            .bind(recap)
            .bind(session),
    )?;
    ws.get("/working")?
        .same("/items/0/kind", json!("session"))?;
    ws.post(&format!("/working/{id}/stop"), json!({}))?
        .same("/stopped", json!(true))?;
    let status: String =
        env.scalar(sqlx::query_scalar("SELECT status FROM ai_runs WHERE id = $1").bind(id))?;
    if status != "cancelled" {
        return Err(format!("the run is {status}"));
    }
    let next: Option<chrono::NaiveDateTime> = env.scalar(
        sqlx::query_scalar("SELECT session_next_at FROM workflows WHERE id = $1").bind(recap),
    )?;
    if next.is_some() {
        return Err("the session's next run is still due".into());
    }
    ws.get("/working")?.same("/count", json!(0))?;
    // Stopping twice finds nothing to stop.
    ws.post(&format!("/working/{id}/stop"), json!({}))?
        .status(404)?;
    Ok(())
}
