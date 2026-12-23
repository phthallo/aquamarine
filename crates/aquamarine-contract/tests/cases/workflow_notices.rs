//! A workflow's notifications after they were sent
//! (`src/routes/workflow_notices.rs`): they follow the changes they are
//! about, and never interrupt again.
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::TimeDelta;
use serde_json::{Value, json};
use uuid::Uuid;

use super::notifications::{REMINDERS, clock, listed, now};
use super::reviewer::{run, with_model};
use super::workspace::wait_for_jobs;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("workflow-notices/review-follows-its-changes", review),
    case("workflow-notices/held-review-is-not-released", held),
    case(
        "workflow-notices/visible-review-stays-while-a-newer-is-held",
        behind,
    ),
    case("workflow-notices/opened-review-follows-too", opened),
    case("workflow-notices/auto-ends-with-an-undo", auto),
    case("workflow-notices/each-auto-follows-its-run", autos),
    case("workflow-notices/stored-ones-are-corrected", stored),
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
    wait_for_jobs(
        env,
        "kind = 'WorkflowNoticesJob' AND args->>'workflow' = $1",
        workflow,
    )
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
/// decision, is read after the last one, and goes with its workflow. Only
/// the runs interrupt.
fn review(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let garden = asking(&ws, "Garden")?;
    let first = proposes(&ws, &garden, &["Water", "Weed"])?;
    expect_unread(&ws, "one run", &["Garden has 2 changes to review"])?;
    let second = proposes(&ws, &garden, &["Prune", "Mow"])?;
    expect_unread(&ws, "two runs", &["Garden has 4 changes to review"])?;
    decide(&ws, &garden, &first, "accept")?;
    expect_unread(&ws, "a run accepted", &["Garden has 2 changes to review"])?;
    decide(&ws, &garden, &second[..1], "skip")?;
    expect_unread(&ws, "one dismissed", &["Garden has 1 change to review"])?;
    let body = listed(&ws, REVIEW)?[0][1].to_string();
    if !body.contains("Mow") || body.contains("Prune") {
        return Err(format!("the notification still names {body}"));
    }
    decide(&ws, &garden, &second[1..], "accept")?;
    expect_unread(&ws, "all decided", &[])?;
    expect_interruptions(&ws, 2)?;
    ws.delete(&format!("/workflows/{garden}"))?.ok()?;
    match listed(&ws, REVIEW)?.len() {
        0 => Ok(()),
        left => Err(format!("{left} reviews of a deleted workflow are listed")),
    }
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
    expect_unread(&ws, "released", &["Garden has 2 changes to review"])?;
    expect_interruptions(&ws, 1)
}

/// A review held for quiet hours leaves the one the member already sees
/// unread, with the total of both, until it is released itself.
fn behind(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let garden = asking(&ws, "Garden")?;
    proposes(&ws, &garden, &["Water"])?;
    quiet(&ws, true)?;
    let second = proposes(&ws, &garden, &["Weed", "Mow"])?;
    expect_unread(&ws, "one held", &["Garden has 3 changes to review"])?;
    decide(&ws, &garden, &second[..1], "skip")?;
    expect_unread(&ws, "one dismissed", &["Garden has 2 changes to review"])?;
    quiet(&ws, false)?;
    run_job(env, REMINDERS, json!({}))?;
    counted(env, &garden)?;
    let read: Vec<Value> = listed(&ws, REVIEW)?.iter().map(|n| n[2].clone()).collect();
    if read != [json!(false), json!(true)] {
        return Err(format!("released: read {read:?}, newest first"));
    }
    expect_unread(&ws, "released", &["Garden has 2 changes to review"])?;
    expect_interruptions(&ws, 2)
}

/// One the member has opened follows the changes too, and stays read. One
/// whose change is left undecided on Suggest is read and keeps its words.
fn opened(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let garden = asking(&ws, "Garden")?;
    let ids = proposes(&ws, &garden, &["Water", "Weed"])?;
    ws.post("/notifications/read_all", json!({}))?.ok()?;
    decide(&ws, &garden, &ids[..1], "accept")?;
    let left = json!(listed(&ws, REVIEW)?);
    if left[0][0] != json!("Garden has 1 change to review") || left[0][2] != json!(true) {
        return Err(format!("one accepted: {left}"));
    }
    decide(&ws, &garden, &ids[1..], "accept")?;
    let none = json!(listed(&ws, REVIEW)?);
    if none != json!([["Garden has nothing left to review", null, true]]) {
        return Err(format!("both accepted: {none}"));
    }
    proposes(&ws, &garden, &["Mow"])?;
    ws.patch(
        &format!("/workflows/{garden}"),
        json!({ "level": "suggest" }),
    )?
    .ok()?;
    counted(env, &garden)?;
    let suggested = json!(listed(&ws, REVIEW)?);
    if suggested[0][0] != json!("Garden has 1 change to review") || suggested[0][2] != json!(true) {
        return Err(format!("on Suggest with one undecided: {suggested}"));
    }
    Ok(())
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

/// Each time a workflow goes to Auto its first run is told of. The older
/// notification follows its own run too: an undo after the newer one was
/// sent, and the run's deletion, which leaves nothing to undo.
fn autos(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let log = logging(&ws)?;
    let (first_run, first) = saves(&ws, &log)?;
    let undo = |action: Uuid| -> Outcome {
        ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
            .ok()?;
        counted(env, &log)
    };
    let bodies = || -> Result<Value, String> {
        Ok(listed(&ws, AUTO)?.iter().map(|n| n[1].clone()).collect())
    };
    ws.patch(&format!("/workflows/{log}"), json!({ "level": "ask" }))?
        .ok()?;
    ws.patch(&format!("/workflows/{log}"), json!({ "level": "auto" }))?
        .ok()?;
    let (_, second) = saves(&ws, &log)?;
    let has_undo = "It has Undo in Activity.";
    undo(first)?;
    let older = bodies()?;
    if older != json!([has_undo, "It was undone."]) {
        return Err(format!("after the older run's undo they tell {older}"));
    }
    undo(second)?;
    ws.delete(&format!("/ai/runs/{first_run}"))?.status(204)?;
    counted(env, &log)?;
    let deleted = json!(listed(&ws, AUTO)?);
    let title = "Log saved a change without asking";
    if deleted != json!([[title, "It was undone.", true], [title, null, true]]) {
        return Err(format!("with the older run deleted they tell {deleted}"));
    }
    Ok(())
}

/// The job the migration queues, which names no workflow, corrects what an
/// older server left: more than one unread review, a wrong number, one with
/// nothing waiting, and one of a workflow that is gone.
fn stored(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (garden, mail) = (asking(&ws, "Garden")?, asking(&ws, "Mail")?);
    proposes(&ws, &garden, &["Water"])?;
    let gone = Uuid::new_v4().to_string();
    for (workflow, title) in [(&garden, "Garden"), (&mail, "Mail"), (&gone, "Gone")] {
        env.exec(
            sqlx::query(
                "INSERT INTO notifications (account_id, user_id, kind, title, path, created_at, \
                 updated_at) VALUES ($1, $2, 'workflow_review', $3, $4, $5, $5)",
            )
            .bind(ws.account_id)
            .bind(ws.user_id)
            .bind(format!("{title} has 9 changes to review"))
            .bind(format!(
                "/{}/settings/ai?workflow={workflow}",
                ws.account_id
            ))
            .bind(now()),
        )?;
    }
    run_job(env, "WorkflowNoticesJob", json!({}))?;
    expect_unread(&ws, "after the job", &["Garden has 1 change to review"])?;
    match listed(&ws, REVIEW)?
        .iter()
        .find(|n| n[0] == json!("Gone has 9 changes to review"))
    {
        None => expect_interruptions(&ws, 1),
        Some(left) => Err(format!("{left} belongs to no workflow")),
    }
}
