//! /routines and their runs.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("routines/create", create),
    case("routines/refused", refused),
    case("routines/update", update),
    case("routines/edit-steps", edit_steps),
    case("routines/archive-restore-destroy", archive),
    case("routines/show-and-index", show_index),
    case("routines/runs", runs),
    case("routines/runs-finish", runs_finish),
    case("routines/predictions", predictions),
    case("routines/change-feed", change_feed),
];

/// A page seeded by SQL, so these cases do not depend on the pages routes.
fn page(ws: &Workspace, title: &str) -> Result<String, String> {
    let id = ws.env.insert(
        sqlx::query(
            "INSERT INTO pages (account_id, title, created_at, updated_at) \
             VALUES ($1, $2, now(), now()) RETURNING id",
        )
        .bind(ws.account_id)
        .bind(title.to_string()),
    )?;
    Ok(id.to_string())
}

/// Morning, with a step that opens a page; answers the routine.
fn morning(ws: &Workspace) -> Result<Value, String> {
    let diary = page(ws, "Diary")?;
    ws.made(
        "POST",
        "/routines",
        json!({ "name": "Morning", "icon": "☀", "color": "blue", "days": ["monday", "tuesday", "wednesday", "thursday", "friday"],
            "finish_by": "08:30",
            "steps_attributes": [{ "name": "Stretch", "estimated_seconds": 300 },
                { "name": "Journal", "estimated_minutes": 10, "page_id": diary, "optional": true }] }),
    )
}

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let diary = page(&ws, "Diary")?;
    let resp = ws.post(
        "/routines",
        json!({ "name": "Morning", "icon": "☀", "color": "blue", "days": ["monday", "tuesday", "wednesday", "thursday", "friday"],
            "finish_by": "08:30",
            "steps_attributes": [{ "name": "Stretch", "estimated_seconds": 300 },
                { "name": "Journal", "estimated_minutes": 10, "page_id": diary, "optional": true }] }),
    )?;
    env.expect(&resp, "routines_create")?;
    resp.same("/predicted_seconds", json!(900))?;
    resp.same("/finish_by", json!("08:30"))?;
    resp.same("/steps/1/page_id", json!(diary))?;
    // A step may not open another workspace's page.
    let other = env.workspace()?;
    let theirs = page(&other, "Their notes")?;
    ws.post(
        "/routines",
        json!({ "name": "Sneaky", "steps_attributes": [{ "name": "Peek", "page_id": theirs }] }),
    )?
    .refused(404, "not found")
}

/// Validation messages, steps' first, and routines of other workspaces.
fn refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.post("/routines", json!({ "name": "", "color": "amber" }))?
        .refused(422, "Name can't be blank")?;
    ws.post(
        "/routines",
        json!({ "name": "Odd", "color": "plaid", "days": ["someday"],
            "steps_attributes": [{ "name": "", "estimated_seconds": 5 }] }),
    )?
    .refused(
        422,
        "Steps name can't be blank, Steps estimated seconds must be in 10..28800, \
         Color is not included in the list, and Days must be weekday names",
    )?;
    let id = ws.create("/routines", json!({ "name": "Evening" }))?;
    // A step id must be one of this routine's steps.
    ws.patch(
        &format!("/routines/{id}"),
        json!({ "steps_attributes": [{ "id": "00000000-0000-4000-8000-000000000000", "name": "Ghost" }] }),
    )?
    .refused(404, "not found")?;
    let other = env.workspace()?;
    other
        .get(&format!("/routines/{id}"))?
        .refused(404, "not found")?;
    other
        .post(&format!("/routines/{id}/runs"), json!({}))?
        .refused(404, "not found")
}

fn update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let routine = morning(&ws)?;
    let id = routine["id"].as_str().unwrap_or_default();
    let resp = ws.patch(
        &format!("/routines/{id}"),
        json!({ "steps_attributes": [{ "id": routine["steps"][0]["id"], "name": "Stretch well" },
            { "name": "Tea", "estimated_seconds": 120 }] }),
    )?;
    env.expect(&resp, "routines_update")?;
    let names = resp.pluck("/steps", "name");
    if !names.contains(&json!("Stretch well")) || !names.contains(&json!("Tea")) {
        return Err(format!("steps: {names:?}"));
    }
    Ok(())
}

/// `PUT` removes, renames and adds steps and clears the finish time.
fn edit_steps(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.made(
        "POST",
        "/routines",
        json!({ "name": "Morning", "color": "amber", "finish_by": "08:30", "days": ["monday", "tuesday"],
            "steps_attributes": [{ "name": "Stretch", "estimated_seconds": 120 },
                { "name": "Coffee", "estimated_minutes": 5, "optional": true, "position": 1 },
                { "name": "Skipped", "_destroy": true }] }),
    )?;
    if made["steps"].as_array().map(Vec::len) != Some(2) {
        return Err(format!("a new step marked _destroy was added: {made}"));
    }
    let id = aquamarine_contract::id_of(&made)?;
    let reading = page(&ws, "Reading list")?;
    let resp = ws.put(
        &format!("/routines/{id}"),
        json!({ "name": "Early morning", "finish_by": "", "days": [],
            "steps_attributes": [{ "id": made["steps"][0]["id"], "_destroy": true },
                { "id": made["steps"][1]["id"], "name": "Tea" },
                { "name": "Read", "estimated_seconds": 600, "position": 2, "page_id": reading }] }),
    )?;
    env.expect(&resp, "routines_update")?;
    resp.same("/name", json!("Early morning"))?;
    resp.same("/finish_by", Value::Null)?;
    resp.same("/days", json!([]))?;
    resp.same("/steps/0/name", json!("Tea"))?;
    resp.same("/steps/0/estimated_seconds", json!(300))?;
    resp.same("/steps/0/page_id", Value::Null)?;
    resp.same("/steps/1/name", json!("Read"))?;
    resp.same("/steps/1/page_id", json!(reading))?;
    if resp.at("/steps").as_array().map(Vec::len) != Some(2) {
        return Err(format!("steps: {:?}", resp.pluck("/steps", "name")));
    }
    Ok(())
}

fn archive(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/routines", json!({ "name": "Evening", "color": "violet" }))?;
    let archived = ws.post(&format!("/routines/{id}/archive"), json!({}))?;
    env.expect(&archived, "routines_archive")?;
    ws.get("/routines")?.same("", json!([]))?;
    let restored = ws.post(&format!("/routines/{id}/restore"), json!({}))?;
    env.expect(&restored, "routines_restore")?;
    restored.same("/archived_at", Value::Null)?;
    ws.delete(&format!("/routines/{id}"))?.status(204)?;
    ws.get(&format!("/routines/{id}"))?
        .refused(404, "not found")
}

fn show_index(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let routine = morning(&ws)?;
    let id = routine["id"].as_str().unwrap_or_default();
    let shown = ws.get(&format!("/routines/{id}"))?;
    env.expect(&shown, "routines_show")?;
    shown.same("/name", json!("Morning"))?;
    let spare = ws.create("/routines", json!({ "name": "Evening" }))?;
    ws.made("POST", &format!("/routines/{spare}/archive"), json!({}))?;
    let index = ws.get("/routines?archived=1")?;
    env.expect(&index, "routines_index")?;
    if index.at("").as_array().map(Vec::len) != Some(2) {
        return Err(format!("routines: {:?}", index.pluck("", "name")));
    }
    if ws.get("/routines")?.pluck("", "name") != vec![json!("Morning")] {
        return Err("archived routines are listed without archived=1".into());
    }
    Ok(())
}

fn runs(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let routine = morning(&ws)?;
    let id = routine["id"].as_str().unwrap_or_default();
    let base = format!("/routines/{id}/runs");
    // Ahead of now at any hour, as a fixed time today is not after 23:30.
    let finish_by = chrono::Utc::now() + chrono::TimeDelta::hours(2);
    let run = ws.post(
        &base,
        json!({ "finish_by": finish_by.format("%Y-%m-%dT%H:%M:%SZ").to_string() }),
    )?;
    env.expect(&run, "routine_runs_create")?;
    run.same("/status", json!("running"))?;
    let run_id = aquamarine_contract::id_of(&run.body)?;
    let advanced = ws.post(
        &format!("{base}/{run_id}/advance"),
        json!({ "outcome": "done" }),
    )?;
    env.expect(&advanced, "routine_runs_advance")?;
    let deferred = ws.post(&format!("{base}/{run_id}/defer"), json!({}))?;
    env.expect(&deferred, "routine_runs_defer")?;
    let shown = ws.get(&format!("{base}/{run_id}"))?;
    env.expect(&shown, "routine_runs_show")?;
    let abandoned = ws.post(&format!("{base}/{run_id}/abandon"), json!({}))?;
    env.expect(&abandoned, "routine_runs_abandon")?;
    abandoned.same("/status", json!("abandoned"))
}

/// A finish time scales the steps; starting again answers the run in
/// progress; advancing past the last step finishes the run.
fn runs_finish(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/routines",
        json!({ "name": "Evening", "steps_attributes": [{ "name": "Tidy", "estimated_seconds": 300 },
            { "name": "Read", "estimated_seconds": 600 }] }),
    )?;
    let base = format!("/routines/{id}/runs");
    let finish_by = chrono::Utc::now() + chrono::TimeDelta::minutes(10);
    let run = ws.post(
        &base,
        json!({ "finish_by": finish_by.format("%Y-%m-%dT%H:%M:%SZ").to_string() }),
    )?;
    env.expect(&run, "routine_runs_create")?;
    let predicted = run.pluck("/steps", "predicted_seconds");
    let near = |i: usize, want: i64| {
        predicted
            .get(i)
            .and_then(Value::as_i64)
            .is_some_and(|p| (p - want).abs() <= 2)
    };
    if !near(0, 200) || !near(1, 400) {
        return Err(format!(
            "predictions not scaled to the finish time: {predicted:?}"
        ));
    }
    let run_id = aquamarine_contract::id_of(&run.body)?;
    let again = ws.post(&base, json!({}))?;
    again.status(201)?;
    again.same("/id", json!(run_id))?;
    ws.get(&format!("/routines/{id}"))?
        .same("/running_run_id", json!(run_id))?;
    ws.post(
        &format!("{base}/{run_id}/advance"),
        json!({ "outcome": "skipped" }),
    )?
    .same("/steps/0/outcome", json!("skipped"))?;
    // An outcome other than done or skipped counts as done.
    let finished = ws.post(
        &format!("{base}/{run_id}/advance"),
        json!({ "outcome": "later" }),
    )?;
    finished.status(200)?;
    finished.same("/status", json!("finished"))?;
    finished.same("/steps/1/outcome", json!("done"))?;
    finished.same("/current_step_run_id", Value::Null)?;
    finished.same("/predicted_finish_at", Value::Null)?;
    finished.same("/behind_seconds", Value::Null)?;
    if finished.at("/finished_at").is_null() {
        return Err("a finished run has no finished_at".into());
    }
    ws.get(&format!("/routines/{id}"))?
        .same("/running_run_id", Value::Null)?;
    // Abandoning a run that has ended leaves it as it is.
    ws.post(&format!("{base}/{run_id}/abandon"), json!({}))?
        .same("/status", json!("finished"))
}

/// Two completed runs replace a step's estimate with their median, in the
/// list and in a single routine.
fn predictions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create(
        "/routines",
        json!({ "name": "Quick", "steps_attributes": [{ "name": "Stretch", "estimated_seconds": 300 }] }),
    )?;
    for _ in 0..2 {
        let run = ws.made("POST", &format!("/routines/{id}/runs"), json!({}))?;
        let run_id = aquamarine_contract::id_of(&run)?;
        ws.post(&format!("/routines/{id}/runs/{run_id}/advance"), json!({}))?
            .same("/status", json!("finished"))?;
    }
    // Each run took well under a second.
    let shown = ws.get(&format!("/routines/{id}"))?;
    shown.same("/steps/0/estimated_seconds", json!(300))?;
    shown.same("/steps/0/predicted_seconds", json!(0))?;
    shown.same("/predicted_seconds", json!(0))?;
    ws.get("/routines")?
        .same("/0/steps/0/predicted_seconds", json!(0))
}

/// Routines, their steps and runs each log their writes.
fn change_feed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.made(
        "POST",
        "/routines",
        json!({ "name": "Evening", "steps_attributes": [{ "name": "Tidy" }, { "name": "Read" }] }),
    )?;
    let id = aquamarine_contract::id_of(&made)?;
    ws.patch(
        &format!("/routines/{id}"),
        json!({ "steps_attributes": [{ "id": made["steps"][0]["id"], "_destroy": "1" }] }),
    )?
    .status(200)?;
    let run = ws.made("POST", &format!("/routines/{id}/runs"), json!({}))?;
    let run_id = aquamarine_contract::id_of(&run)?;
    ws.post(&format!("/routines/{id}/runs/{run_id}/abandon"), json!({}))?
        .status(200)?;
    ws.delete(&format!("/routines/{id}"))?.status(204)?;
    let rows = |record_type: &str, action: &str| {
        ws.env.exec(
            sqlx::query(
                "SELECT 1 FROM changes WHERE account_id = $1 AND record_type = $2 AND action = $3",
            )
            .bind(ws.account_id)
            .bind(record_type.to_string())
            .bind(action.to_string()),
        )
    };
    let logged = [
        ("Routine", "created", rows("Routine", "created")?, 1),
        ("Routine", "updated", rows("Routine", "updated")?, 1),
        ("Routine", "deleted", rows("Routine", "deleted")?, 1),
        ("RoutineStep", "created", rows("RoutineStep", "created")?, 2),
        ("RoutineStep", "updated", rows("RoutineStep", "updated")?, 0),
        ("RoutineStep", "deleted", rows("RoutineStep", "deleted")?, 2),
        ("RoutineRun", "created", rows("RoutineRun", "created")?, 1),
        ("RoutineRun", "updated", rows("RoutineRun", "updated")?, 1),
        ("RoutineRun", "deleted", rows("RoutineRun", "deleted")?, 1),
    ];
    if logged.iter().any(|(_, _, got, want)| got != want) {
        return Err(format!(
            "changes logged (type, action, got, want): {logged:?}"
        ));
    }
    Ok(())
}
