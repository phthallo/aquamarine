//! Change marks (`/records/{kind}/{id}/marks`, `/seen`, `/records/unseen`)
//! and edit etiquette (`/viewing`, `ai/etiquette.rs`): an agent's write to a
//! note in use is held and saved once the note is idle.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("marks/an-open-note-holds-an-agents-write", open_note),
    case(
        "marks/a-note-changed-while-held-gets-a-proposal",
        changed_meanwhile,
    ),
    case("marks/a-locked-note-waits-for-the-other-run", locked),
    case(
        "marks/a-finished-run-leaves-the-note-to-the-next",
        back_to_back,
    ),
    case("marks/a-later-step-waits-for-an-open-note", step_waits),
    case(
        "marks/a-change-the-app-has-not-loaded-stays-unseen",
        seen_up_to,
    ),
];

const BODY: &str = "Sponsors: Northside Robotics confirmed.";

/// A note made more than 5 minutes ago, so its own edit no longer holds
/// writes, and a workflow that appends a line to it at once.
fn setup(env: &Env) -> Result<(Workspace<'_>, String, String), String> {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon", "body": BODY }),
    )?;
    age_edits(env, &ws, 10)?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Link gardener", "instructions": null, "level": "auto", "tool": "notes_append",
            "tool_arguments": { "id": note, "text": "MARK-LINE" } }),
    )?;
    Ok((ws, note, workflow))
}

fn age_edits(env: &Env, ws: &Workspace, minutes: i32) -> Outcome {
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - make_interval(mins => $2) \
             WHERE account_id = $1",
        )
        .bind(ws.account_id)
        .bind(minutes),
    )?;
    Ok(())
}

/// Runs the workflow and answers its newest run once it ended.
fn run(ws: &Workspace, workflow: &str, count: usize) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        let runs = runs.body.as_array().cloned().unwrap_or_default();
        if runs.len() == count
            && (runs[0]["status"] != json!("running") || std::time::Instant::now() > deadline)
        {
            return Ok(runs[0].clone());
        }
        if std::time::Instant::now() > deadline {
            return Err(format!("the workflow has {} runs, not {count}", runs.len()));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn body(ws: &Workspace, note: &str) -> Result<String, String> {
    let page = ws.get(&format!("/pages/{note}"))?;
    page.ok()?;
    Ok(page.body["body"].as_str().unwrap_or_default().to_string())
}

fn held(run: &Value, why: &str) -> Outcome {
    let reply = run["reply"].as_str().unwrap_or_default();
    if run["actions"][0]["status"] != json!("proposed")
        || !reply.starts_with("Waiting: ")
        || !reply.ends_with(why)
    {
        return Err(format!("the write was not held ({why}): {run}"));
    }
    Ok(())
}

fn pending(env: &Env, action: &str) -> Result<bool, String> {
    let at: Option<chrono::NaiveDateTime> = env.scalar(
        sqlx::query_scalar("SELECT agent_pending FROM ai_actions WHERE id = $1")
            .bind(Uuid::parse_str(action).map_err(|e| e.to_string())?),
    )?;
    Ok(at.is_some())
}

/// A note edited in the last 5 minutes, or open on screen, holds the
/// workflow's write. The held write is no proposal yet: Needs you and the
/// marks leave it out. Once nobody has the note open the job saves it, and
/// it shows as an unseen mark until the member opens the marks.
fn open_note(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon", "body": BODY }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Link gardener", "instructions": null, "level": "auto", "tool": "notes_append",
            "tool_arguments": { "id": note, "text": "MARK-LINE" } }),
    )?;
    let edited = run(&ws, &workflow, 1)?;
    held(
        &edited,
        "It is saved once the record has gone 5 minutes without an edit.",
    )?;
    ws.post(
        &format!(
            "/ai/actions/{}/reject",
            edited["actions"][0]["id"].as_str().unwrap_or_default()
        ),
        json!({}),
    )?
    .ok()?;

    age_edits(env, &ws, 10)?;
    ws.put(
        &format!("/records/page/{note}/viewing"),
        json!({ "focused": true }),
    )?
    .status(204)?;
    let open = run(&ws, &workflow, 2)?;
    held(&open, "It is saved once nobody has the record open.")?;
    let action = open["actions"][0]["id"]
        .as_str()
        .ok_or("the change has no id")?
        .to_string();
    let needs = ws.get("/needs")?;
    needs.ok()?;
    if needs.body.to_string().contains(&action) {
        return Err(format!("a held write is in Needs you: {}", needs.body));
    }
    let marks = format!("/records/page/{note}/marks");
    ws.get(&marks)?.same("/marks", json!([]))?;

    run_job(env, "AgentPendingJob", json!({}))?;
    if body(&ws, &note)?.contains("MARK-LINE") || !pending(env, &action)? {
        return Err("the job saved a write to a note still open".into());
    }

    ws.delete(&format!("/records/page/{note}/viewing"))?
        .status(204)?;
    run_job(env, "AgentPendingJob", json!({}))?;
    if !body(&ws, &note)?.contains("MARK-LINE") {
        return Err("the held write was not saved once the note was closed".into());
    }
    let shown = ws.get(&marks)?;
    shown.ok()?;
    shown.same("/unseen", json!(1))?;
    shown.same("/marks/0/id", json!(action))?;
    shown.same("/marks/0/kind", json!("change"))?;
    shown.same("/marks/0/seen", json!(false))?;
    shown.same("/marks/0/before", json!(BODY))?;
    shown.same(
        "/marks/0/writer",
        json!({ "kind": "workflow", "name": "Link gardener" }),
    )?;
    ws.get("/records/unseen")?.same(
        "/pages",
        json!([{ "id": note, "count": 1, "writer_kind": "workflow" }]),
    )?;

    ws.post(&format!("/records/page/{note}/seen"), json!({}))?
        .status(204)?;
    let after = ws.get(&marks)?;
    after.same("/unseen", json!(0))?;
    after.same("/marks", json!([]))?;
    ws.get("/records/unseen")?.same("/pages", json!([]))?;
    // The note's Changes button still shows it, with the text it left.
    let again = ws.get(&format!("{marks}?seen=1"))?;
    again.same("/unseen", json!(0))?;
    again.same("/marks/0/id", json!(action))?;
    again.same("/marks/0/seen", json!(true))?;
    again.same("/marks/0/after", json!(body(&ws, &note)?))?;
    // History keeps a seen change.
    let history = ws.get(&format!("/activity?record_type=Page&record_id={note}"))?;
    history.ok()?;
    if !history.body["receipts"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|r| r["writer"]["name"] == json!("Link gardener"))
    {
        return Err(format!("Activity lost the seen change: {}", history.body));
    }
    Ok(())
}

/// A note the member edits while a write waits gets that write as a
/// proposal, never written over their edit.
fn changed_meanwhile(env: &Env) -> Outcome {
    let (ws, note, workflow) = setup(env)?;
    ws.put(&format!("/records/page/{note}/viewing"), json!({}))?
        .status(204)?;
    let open = run(&ws, &workflow, 1)?;
    held(&open, "It is saved once nobody has the record open.")?;
    let action = open["actions"][0]["id"]
        .as_str()
        .ok_or("the change has no id")?
        .to_string();
    ws.patch(
        &format!("/pages/{note}"),
        json!({ "body": "Sponsors: Northside Robotics and Pebblebed confirmed." }),
    )?
    .ok()?;
    ws.delete(&format!("/records/page/{note}/viewing"))?
        .status(204)?;
    // The edit came after the hold and is now more than 5 minutes old.
    env.exec(
        sqlx::query(
            "UPDATE ai_actions SET agent_pending = agent_pending - interval '20 minutes' \
             WHERE id = $1",
        )
        .bind(Uuid::parse_str(&action).map_err(|e| e.to_string())?),
    )?;
    age_edits(env, &ws, 10)?;
    run_job(env, "AgentPendingJob", json!({}))?;
    if body(&ws, &note)?.contains("MARK-LINE") || pending(env, &action)? {
        return Err("a write to a note changed meanwhile was saved or still held".into());
    }
    let marks = ws.get(&format!("/records/page/{note}/marks"))?;
    marks.same("/marks/0/id", json!(action))?;
    marks.same("/marks/0/kind", json!("suggestion"))?;
    marks.same("/marks/0/status", json!("proposed"))
}

/// Two runs never write one note at once: while another run holds it, the
/// write waits for the lease to end.
/// A second workflow writing the same note, and the id of its first run.
fn other_writer(ws: &Workspace, note: &str) -> Result<(String, String), String> {
    let other = ws.create(
        "/workflows",
        json!({ "name": "Budget watcher", "instructions": null, "level": "auto", "tool": "notes_append",
            "tool_arguments": { "id": note, "text": "OTHER-LINE" } }),
    )?;
    let first = run(ws, &other, 1)?;
    if first["actions"][0]["status"] != json!("applied") {
        return Err(format!("the first workflow's write was not saved: {first}"));
    }
    let id = first["id"].as_str().ok_or("the run has no id")?.to_string();
    Ok((other, id))
}

fn set_run_status(env: &Env, run: &str, status: &str) -> Outcome {
    env.exec(
        sqlx::query("UPDATE ai_runs SET status = $2 WHERE id = $1")
            .bind(Uuid::parse_str(run).map_err(|e| e.to_string())?)
            .bind(status),
    )?;
    Ok(())
}

/// A run still going keeps the note it wrote: another workflow's write
/// waits, and the job leaves it waiting. Once that run ends the write is
/// saved, with no wait for the lock's lease, and the saving run holds the
/// note.
fn locked(env: &Env) -> Outcome {
    let (ws, note, workflow) = setup(env)?;
    let (_, other_run) = other_writer(&ws, &note)?;
    set_run_status(env, &other_run, "running")?;
    let waiting = run(&ws, &workflow, 1)?;
    held(
        &waiting,
        "It is saved once another run has finished with the record.",
    )?;
    run_job(env, "AgentPendingJob", json!({}))?;
    if body(&ws, &note)?.contains("MARK-LINE") {
        return Err("the write went ahead while another run held the note".into());
    }
    set_run_status(env, &other_run, "done")?;
    run_job(env, "AgentPendingJob", json!({}))?;
    if !body(&ws, &note)?.contains("MARK-LINE") {
        return Err("the write was not saved once the other run ended".into());
    }
    // Both runs have ended, so the job left no lock behind.
    let locks: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM record_locks WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if locks != 0 {
        return Err(format!("{locks} locks are left after both runs ended"));
    }
    Ok(())
}

/// Two workflows write the same note one after the other: the first run
/// has ended, so the second saves at once instead of waiting out the lock.
fn back_to_back(env: &Env) -> Outcome {
    let (ws, note, workflow) = setup(env)?;
    other_writer(&ws, &note)?;
    let second = run(&ws, &workflow, 1)?;
    if second["actions"][0]["status"] != json!("applied") {
        return Err(format!("the second write waited: {second}"));
    }
    let text = body(&ws, &note)?;
    if !text.contains("OTHER-LINE") || !text.contains("MARK-LINE") {
        return Err(format!("the note does not have both lines: {text}"));
    }
    Ok(())
}

/// The app loads a note's marks, and another change lands before the member
/// opens them: only the loaded one counts as seen. Without `texts` the list
/// names each change but carries no copy of the note.
fn seen_up_to(env: &Env) -> Outcome {
    let (ws, note, workflow) = setup(env)?;
    other_writer(&ws, &note)?;
    let marks = format!("/records/page/{note}/marks");
    let loaded = ws.get(&format!("{marks}?seen=1&texts=0"))?;
    loaded.same("/unseen", json!(1))?;
    loaded.same("/marks/0/writer/name", json!("Budget watcher"))?;
    loaded.same("/marks/0/before", json!(null))?;
    loaded.same("/marks/0/after", json!(null))?;
    loaded.same("/marks/0/arguments", json!({}))?;
    run(&ws, &workflow, 1)?;
    ws.post(
        &format!("/records/page/{note}/seen"),
        json!({ "at": loaded.at("/marks/0/at") }),
    )?
    .status(204)?;
    let left = ws.get(&marks)?;
    left.same("/unseen", json!(1))?;
    left.same("/marks/0/writer/name", json!("Link gardener"))?;
    left.same("/marks/1", json!(null))
}

/// In a workflow of steps, a later step that writes a note open on screen
/// waits like a single step, while the earlier step's write is saved. The
/// job saves the waiting write once the note is closed.
fn step_waits(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon", "body": BODY }),
    )?;
    let log = ws.create("/pages", json!({ "title": "Gardener log", "body": "Log" }))?;
    age_edits(env, &ws, 10)?;
    let tool = |id: &str, text: &str| json!({ "kind": "tool", "tool": "notes_append", "arguments": { "id": id, "text": text } });
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Link gardener", "level": "auto",
            "steps": [tool(&log, "LOG-LINE"), tool(&note, "MARK-LINE")] }),
    )?;
    ws.put(
        &format!("/records/page/{note}/viewing"),
        json!({ "focused": false }),
    )?
    .status(204)?;
    let ran = run(&ws, &workflow, 1)?;
    let actions = ran["actions"].as_array().cloned().unwrap_or_default();
    let reply = ran["reply"].as_str().unwrap_or_default();
    if actions.len() != 2
        || actions[0]["status"] != json!("applied")
        || actions[1]["status"] != json!("proposed")
        || !reply.contains("Step 2: Waiting: ")
    {
        return Err(format!("the second step did not wait: {ran}"));
    }
    let waiting = actions[1]["id"].as_str().unwrap_or_default().to_string();
    if !pending(env, &waiting)? || !body(&ws, &log)?.contains("LOG-LINE") {
        return Err("the first step was not saved, or the second is not held".into());
    }
    ws.delete(&format!("/records/page/{note}/viewing"))?
        .status(204)?;
    run_job(env, "AgentPendingJob", json!({}))?;
    if !body(&ws, &note)?.contains("MARK-LINE") {
        return Err("the second step's write was not saved once the note closed".into());
    }
    Ok(())
}
