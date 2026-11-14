//! /routines and their runs.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case, today};

pub const CASES: &[Case] = &[
    case("routines/create", create),
    case("routines/update", update),
    case("routines/archive-restore-destroy", archive),
    case("routines/show-and-index", show_index),
    case("routines/runs", runs),
];

/// Morning, with a step that opens a page; answers the routine.
fn morning(ws: &Workspace) -> Result<Value, String> {
    let diary = ws.create("/pages", json!({ "title": "Diary", "body": "" }))?;
    ws.made(
        "POST",
        "/routines",
        json!({ "name": "Morning", "icon": "☀", "color": "blue", "days": ["monday", "tuesday", "wednesday", "thursday", "friday"],
            "finish_by": "08:30", "halfway_cue": true,
            "steps_attributes": [{ "name": "Stretch", "estimated_seconds": 300 },
                { "name": "Journal", "estimated_minutes": 10, "page_id": diary, "optional": true }] }),
    )
}

fn create(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let diary = ws.create("/pages", json!({ "title": "Diary", "body": "" }))?;
    let resp = ws.post(
        "/routines",
        json!({ "name": "Morning", "icon": "☀", "color": "blue", "days": ["monday", "tuesday", "wednesday", "thursday", "friday"],
            "finish_by": "08:30", "halfway_cue": true,
            "steps_attributes": [{ "name": "Stretch", "estimated_seconds": 300 },
                { "name": "Journal", "estimated_minutes": 10, "page_id": diary, "optional": true }] }),
    )?;
    env.expect(&resp, "routines_create")?;
    resp.same("/predicted_seconds", json!(900))?;
    resp.same("/steps/1/page_id", json!(diary))?;
    // A step may not open another workspace's page.
    let other = env.workspace()?;
    let theirs = other.create("/pages", json!({ "title": "Their notes" }))?;
    ws.post(
        "/routines",
        json!({ "name": "Sneaky", "steps_attributes": [{ "name": "Peek", "page_id": theirs }] }),
    )?
    .refused(404, "not found")
}

fn update(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let routine = morning(&ws)?;
    let id = routine["id"].as_str().unwrap_or_default();
    let resp = ws.patch(
        &format!("/routines/{id}"),
        json!({ "sound": false, "steps_attributes": [{ "id": routine["steps"][0]["id"], "name": "Stretch well" },
            { "name": "Tea", "estimated_seconds": 120 }] }),
    )?;
    env.expect(&resp, "routines_update")?;
    resp.same("/sound", json!(false))?;
    let names = resp.pluck("/steps", "name");
    if !names.contains(&json!("Stretch well")) || !names.contains(&json!("Tea")) {
        return Err(format!("steps: {names:?}"));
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
    let run = ws.post(
        &base,
        json!({ "finish_by": format!("{}T23:30:00Z", today()) }),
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
