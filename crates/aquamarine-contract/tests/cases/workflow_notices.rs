//! A workflow's notifications after they were sent
//! (`src/routes/workflow_notices.rs`): they follow the changes they are
//! about, and never interrupt again.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use chrono::TimeDelta;
use serde_json::{Value, json};
use uuid::Uuid;

use super::notifications::{REMINDERS, clock, listed, now};
use super::reviewer::{run, with_model};
use super::workspace::wait_for_jobs;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("workflow-notices/review-follows-its-changes", review),
    case(
        "workflow-notices/read-ones-wait-until-dealt-with",
        waiting_when_read,
    ),
    case("workflow-notices/held-review-is-not-released", held),
    case("workflow-notices/auto-ends-with-an-undo", auto),
];

const REVIEW: &str = "workflow_review";
const AUTO: &str = "workflow_auto";

/// A workflow on Ask that the member's device runs.
pub(super) fn asking(ws: &Workspace, name: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": name, "instructions": "Propose today's changes.",
            "runs_on": "device", "level": "ask" }),
    )
}

/// Runs `workflow` once, proposing a task for each of `titles`, and answers
/// the changes' ids in that order.
pub(super) fn proposes(
    ws: &Workspace,
    workflow: &str,
    titles: &[&str],
) -> Result<Vec<Uuid>, String> {
    let calls: Vec<Value> = titles
        .iter()
        .map(
            |title| json!({ "id": title, "name": "tasks_create", "arguments": { "title": title } }),
        )
        .collect();
    let run = run(ws, workflow, json!(calls), || Ok(()))?;
    counted(ws.env, workflow)?;
    titles
        .iter()
        .map(|title| {
            ws.env.scalar(
                sqlx::query_scalar(
                    "SELECT id FROM ai_actions WHERE ai_run_id = $1::uuid \
                     AND arguments->>'title' = $2",
                )
                .bind(run.clone())
                .bind(title.to_string()),
            )
        })
        .collect()
}

/// `decision` is `accept` or `skip`.
pub(super) fn decide(ws: &Workspace, workflow: &str, ids: &[Uuid], decision: &str) -> Outcome {
    let ids: Vec<String> = ids.iter().map(Uuid::to_string).collect();
    let answer = ws.post(
        "/ai/actions/batch",
        json!({ "ids": ids, "decision": decision }),
    )?;
    answer.ok()?;
    if answer.pluck("/results", "status") != vec![json!(200); ids.len()] {
        return Err(format!("{decision}: {}", answer.body));
    }
    counted(ws.env, workflow)
}

/// Waits for every recount of `workflow` that is queued.
fn counted(env: &Env, workflow: &str) -> Outcome {
    // One after a notification is put off for a few seconds.
    env.exec(
        sqlx::query(
            "UPDATE queue_jobs SET run_at = now() AT TIME ZONE 'UTC' \
             WHERE kind = 'WorkflowNoticesJob' AND args->>'workflow' = $1 \
             AND claimed_at IS NULL AND failed_at IS NULL AND run_at > now() AT TIME ZONE 'UTC'",
        )
        .bind(workflow.to_string()),
    )?;
    wait_for_jobs(
        env,
        "kind = 'WorkflowNoticesJob' AND args->>'workflow' = $1",
        workflow,
    )
}

/// The unread reviews, newest first, each with how many changes it waits for.
fn expect_reviews(ws: &Workspace, after: &str, expected: &[(&str, usize)]) -> Outcome {
    expect_unread(
        ws,
        after,
        &expected.iter().map(|(title, _)| *title).collect::<Vec<_>>(),
    )?;
    let list = ws.get("/notifications")?;
    let waiting: Vec<usize> = list
        .body
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["kind"] == json!(REVIEW) && n["read_at"].is_null())
        .map(|n| n["change_ids"].as_array().map_or(0, Vec::len))
        .collect();
    if waiting == expected.iter().map(|(_, n)| *n).collect::<Vec<_>>() {
        Ok(())
    } else {
        Err(format!("{after}: {waiting:?} wait, not {expected:?}"))
    }
}

/// The titles of the unread ones, newest first.
fn unread(ws: &Workspace, kind: &str) -> Result<Vec<Value>, String> {
    Ok(listed(ws, kind)?
        .into_iter()
        .filter(|n| n[2] == json!(false))
        .map(|n| n[0].clone())
        .collect())
}

fn expect_unread(ws: &Workspace, after: &str, expected: &[&str]) -> Outcome {
    let found = unread(ws, REVIEW)?;
    if json!(found) == json!(expected) {
        Ok(())
    } else {
        Err(format!("{after}: unread {found:?}, not {expected:?}"))
    }
}

fn expect_interruptions(ws: &Workspace, expected: i64) -> Outcome {
    let taken: i64 = ws.env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM interruptions WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if taken == expected {
        Ok(())
    } else {
        Err(format!("{taken} interruptions taken, not {expected}"))
    }
}

/// Two runs leave one unread review with the total of both. It follows each
/// decision, is read after the last one, never tells a change that failed as
/// dealt with, and goes with its workflow. Only the runs interrupt.
fn review(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let garden = asking(&ws, "Garden")?;
    let first = proposes(&ws, &garden, &["Water", "Weed"])?;
    expect_reviews(&ws, "one run", &[("Garden in Needs you", 2)])?;
    let second = proposes(&ws, &garden, &["Prune", "Mow"])?;
    expect_reviews(&ws, "two runs", &[("Garden in Needs you", 4)])?;
    let body = listed(&ws, REVIEW)?[0][1].to_string();
    if !body.ends_with(", and 1 more\"") {
        return Err(format!("of four changes the notification names {body}"));
    }
    decide(&ws, &garden, &first, "accept")?;
    expect_reviews(&ws, "a run accepted", &[("Garden in Needs you", 2)])?;
    let mow = ws.create("/tasks", json!({ "title": "Mow" }))?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET tool = 'tasks_update', summary = 'Change task “Mow”: due on', arguments = $2 WHERE id = $1")
            .bind(second[1])
            .bind(json!({ "id": mow, "due_on": "2040-01-02" })),
    )?;
    decide(&ws, &garden, &second[..1], "skip")?;
    expect_reviews(&ws, "one dismissed", &[("Garden in Needs you", 1)])?;
    let body = listed(&ws, REVIEW)?[0][1].to_string();
    if !body.contains("Move “Mow” to Mon 2 Jan 2040") || body.contains("Prune") {
        return Err(format!("the notification still names {body}"));
    }
    decide(&ws, &garden, &second[1..], "accept")?;
    expect_unread(&ws, "all decided", &[])?;
    expect_interruptions(&ws, 2)?;
    // One whose record is gone fails when it is accepted.
    let third = proposes(&ws, &garden, &["Rake"])?;
    env.exec(
        sqlx::query("UPDATE ai_actions SET tool = 'tasks_complete', arguments = $2 WHERE id = $1")
            .bind(third[0])
            .bind(json!({ "id": Uuid::new_v4() })),
    )?;
    decide(&ws, &garden, &third, "accept")?;
    let title = &listed(&ws, REVIEW)?[0][0];
    if title != &json!("Garden has 1 change that failed") {
        return Err(format!("the notification of a failed change says {title}"));
    }
    ws.delete(&format!("/workflows/{garden}"))?.ok()?;
    match listed(&ws, REVIEW)?.len() {
        0 => Ok(()),
        left => Err(format!("{left} reviews of a deleted workflow are listed")),
    }
}

/// Reading a review or the question about limited access doesn't settle it:
/// each waits until its changes are decided or its access is chosen, also when
/// 50 newer notifications came since.
fn waiting_when_read(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let garden = asking(&ws, "Garden")?;
    let ids = proposes(&ws, &garden, &["Water", "Weed"])?;
    let note = ws.create("/pages", json!({ "title": "Plan", "body": "Beans" }))?;
    let share = ws.create(
        "/workflows",
        json!({ "name": "Share", "instructions": null, "tool": "notes_publish",
            "tool_arguments": { "id": note, "confirm": true },
            "starts": [{ "kind": "change", "on_record": "Task", "on_action": "created" }] }),
    )?;
    let client = ws.scoped(&["read:tasks", "write:tasks"])?;
    env.call(
        "POST",
        "/tasks",
        Some(&client),
        Some(&ws.account()),
        Body::Json(&json!({ "title": "From the client" })),
    )?
    .status(201)?;
    run_job(env, "WorkflowsDueJob", json!({}))?;
    ws.post("/notifications/read_all", json!({}))?.ok()?;
    env.exec(
        sqlx::query(
            "INSERT INTO notifications (account_id, user_id, kind, title, created_at, updated_at) \
             SELECT $1, $2, 'member_joined', 'Ana joined', now() + interval '1 hour', now() \
             FROM generate_series(1, 50)",
        )
        .bind(ws.account_id)
        .bind(ws.user_id),
    )?;
    let one = |kind: &str| -> Result<Value, String> {
        let list = ws.get("/notifications")?;
        list.status(200)?;
        let found = list.body.as_array().into_iter().flatten();
        Ok(json!(
            found
                .filter(|n| n["kind"] == json!(kind))
                .collect::<Vec<_>>()
        ))
    };
    let expect = |kind: &str, waits: bool, ids: &[Uuid]| -> Outcome {
        let found = one(kind)?;
        let row = &found[0];
        if row["read_at"].is_null()
            || row["waits"] != json!(waits)
            || row["change_ids"] != json!(ids.iter().map(Uuid::to_string).collect::<Vec<_>>())
        {
            return Err(format!("{kind}, which should have waits {waits}: {found}"));
        }
        Ok(())
    };
    expect(REVIEW, true, &ids)?;
    expect("workflow_limited", true, &[])?;
    decide(&ws, &garden, &ids[..1], "accept")?;
    expect(REVIEW, true, &ids[1..])?;
    decide(&ws, &garden, &ids[1..], "skip")?;
    let client_id = one("workflow_limited")?[0]["data"]["client"]["id"]
        .as_str()
        .ok_or("the question names no client")?
        .to_string();
    ws.put(
        &format!("/workflows/{share}/clients/{client_id}"),
        json!({ "access": "limited" }),
    )?
    .status(200)?;
    let left = [one(REVIEW)?, one("workflow_limited")?];
    if left != [json!([]), json!([])] {
        return Err(format!("dealt with, but still listed: {left:?}"));
    }
    Ok(())
}

/// Sets quiet hours around now, and ends them.
pub(super) fn quiet(ws: &Workspace, on: bool) -> Outcome {
    let at = now();
    ws.patch(
        "/me",
        json!({ "preferences": { "quiet_hours": on,
            "quiet_start": clock(at - TimeDelta::hours(1)),
            "quiet_end": clock(at + TimeDelta::hours(2)) } }),
    )?
    .ok()
}

/// Of the reviews held for quiet hours, one whose changes were decided
/// meanwhile never comes out, and of a workflow's two only the newer does,
/// with the total.
fn held(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (garden, mail) = (asking(&ws, "Garden")?, asking(&ws, "Mail")?);
    quiet(&ws, true)?;
    proposes(&ws, &garden, &["Water"])?;
    proposes(&ws, &garden, &["Weed"])?;
    let answered = proposes(&ws, &mail, &["Reply to Maya"])?;
    decide(&ws, &mail, &answered, "accept")?;
    expect_unread(&ws, "in quiet hours", &[])?;
    expect_interruptions(&ws, 0)?;
    quiet(&ws, false)?;
    run_job(env, REMINDERS, json!({}))?;
    expect_reviews(&ws, "released", &[("Garden in Needs you", 2)])?;
    expect_interruptions(&ws, 1)
}

/// A workflow on Auto that saves one task each run.
fn logging(ws: &Workspace) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "Log", "instructions": null, "level": "auto",
            "tool": "tasks_create", "tool_arguments": { "title": "Stretch" } }),
    )
}

/// Runs `workflow` once, and answers its run and the change it saved.
fn saves(ws: &Workspace, workflow: &str) -> Result<(Uuid, Uuid), String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    wait_for_jobs(
        ws.env,
        "kind = 'Ai::RunJob' AND args->>'run_id' IN \
         (SELECT id::text FROM ai_runs WHERE workflow_id = $1::uuid)",
        workflow,
    )?;
    counted(ws.env, workflow)?;
    let ids: Vec<Uuid> = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT ARRAY[r.id, a.id] FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
             WHERE r.workflow_id = $1::uuid AND a.status = 'applied' \
             ORDER BY r.created_at DESC LIMIT 1",
        )
        .bind(workflow.to_string()),
    )?;
    Ok((ids[0], ids[1]))
}

/// Undoing a change saved without asking takes the workflow off Auto, so
/// "Back to Ask" has nothing left to do. A margin suggestion of the same run
/// that the member accepts wasn't saved without asking.
fn auto(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let log = logging(&ws)?;
    let (_, saved) = saves(&ws, &log)?;
    let told = json!(listed(&ws, AUTO)?);
    let margin: Uuid = env.scalar(
        sqlx::query_scalar(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, \
             margin_only, created_at, updated_at) \
             SELECT ai_run_id, user_id, account_id, tool, $2, summary, true, created_at, \
             updated_at FROM ai_actions WHERE id = $1 RETURNING id",
        )
        .bind(saved)
        .bind(json!({ "title": "Walk" })),
    )?;
    decide(&ws, &log, &[margin], "accept")?;
    ws.post(&format!("/ai/actions/{saved}/undo"), json!({}))?
        .ok()?;
    counted(env, &log)?;
    let undone = json!(listed(&ws, AUTO)?);
    let title = "Log saved a change without asking";
    if told != json!([[title, "It has Undo in Activity.", false]]) {
        return Err(format!("the first run on Auto told {told}"));
    }
    if undone != json!([[title, "It was undone.", true]]) {
        return Err(format!("after the undo it tells {undone}"));
    }
    expect_interruptions(&ws, 0)
}
