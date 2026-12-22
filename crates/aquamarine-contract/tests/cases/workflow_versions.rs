use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("workflow_versions/save-pause-restore", save_pause_restore),
    case("workflow_versions/steps-restore", steps_restore),
];

fn enabled(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    Ok(ws)
}

/// A save that changes a workflow keeps the settings it replaced; pausing
/// keeps none. Saving a version's settings as sent restores them and keeps
/// the replaced settings in turn. Another member, and a scoped token's
/// proposal edits, see and keep nothing.
fn save_pause_restore(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let id = ws.create(
        "/workflows",
        json!({ "name": "Weekly review", "instructions": "List what I finished.",
                "starts": [{ "kind": "schedule", "days": "FR", "run_at": "16:00" }] }),
    )?;
    let path = format!("/workflows/{id}");
    let versions = format!("{path}/versions");
    ws.get(&versions)?.same("", json!([]))?;

    ws.patch(
        &path,
        json!({ "name": "Friday review", "instructions": "List what I finished this week." }),
    )?
    .ok()?;
    let listed = ws.get(&versions)?;
    listed.same("/0/settings/name", json!("Weekly review"))?;
    listed.same("/0/settings/instructions", json!("List what I finished."))?;
    listed.same("/0/settings/starts/0/days", json!("FR"))?;
    for state in [
        "id",
        "enabled",
        "level",
        "last_run",
        "next_run_at",
        "writers",
    ] {
        if listed.at(&format!("/0/settings/{state}")) != &Value::Null {
            return Err(format!("a version kept the run state {state}"));
        }
    }
    if listed.at("/0/settings/starts/0/id") != &Value::Null {
        return Err("a version kept a start's id".into());
    }

    ws.patch(&path, json!({ "enabled": false }))?.ok()?;
    ws.patch(&path, json!({ "enabled": true }))?.ok()?;
    ws.patch(&path, json!({ "name": "Friday review" }))?.ok()?;
    let count = |resp: &aquamarine_contract::Resp| resp.at("").as_array().map_or(0, Vec::len);
    let after_pause = ws.get(&versions)?;
    if count(&after_pause) != 1 {
        return Err(format!(
            "pausing or an unchanged save kept a version: {}",
            count(&after_pause)
        ));
    }

    let settings = after_pause.at("/0/settings").clone();
    let restored = ws.patch(&path, settings)?;
    restored.same("/name", json!("Weekly review"))?;
    restored.same("/instructions", json!("List what I finished."))?;
    restored.same("/enabled", json!(true))?;
    let after_restore = ws.get(&versions)?;
    if count(&after_restore) != 2 {
        return Err(format!(
            "a restore kept {} versions, not 2",
            count(&after_restore)
        ));
    }
    after_restore.same("/0/settings/name", json!("Friday review"))?;

    let (_, other, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, other.ok_or("no user")?, 0)?;
    env.call(
        "GET",
        &versions,
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .status(404)?;

    let proposer = ws.scoped(&["propose:workflows"])?;
    let proposal = env.call(
        "POST",
        "/workflows",
        Some(&proposer),
        Some(&ws.account()),
        Body::Json(&json!({ "name": "Tidy", "instructions": "Tidy up." })),
    )?;
    proposal.status(201)?;
    let proposed = proposal
        .at("/id")
        .as_str()
        .ok_or("no proposal id")?
        .to_string();
    env.call(
        "PATCH",
        &format!("/workflows/{proposed}"),
        Some(&proposer),
        Some(&ws.account()),
        Body::Json(&json!({ "instructions": "Tidy up my inbox." })),
    )?
    .ok()?;
    ws.get(&format!("/workflows/{proposed}/versions"))?
        .same("", json!([]))?;
    Ok(())
}

/// A version of a workflow with steps restores those steps, and a version
/// of one step restores that step alone. A version kept before workflows
/// had steps has no `steps` key; restoring it clears the steps.
fn steps_restore(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let id = ws.create(
        "/workflows",
        json!({ "name": "Garden", "instructions": "Check the plants." }),
    )?;
    let path = format!("/workflows/{id}");
    let versions = format!("{path}/versions");
    let steps = json!([
        { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Water the plants" } },
        { "kind": "ai", "instructions": "Say which plants need water: {{step 1}}" },
        { "kind": "tool", "tool": "tasks_create", "arguments": { "title": "Buy soil" } },
    ]);
    ws.patch(&path, json!({ "steps": steps }))?.ok()?;
    ws.patch(&path, json!({ "instructions": "Water the plants." }))?
        .ok()?;
    let listed = ws.get(&versions)?;
    listed.same("/0/settings/steps", steps.clone())?;
    listed.same("/0/settings/instructions", Value::Null)?;
    listed.same(
        "/1/settings/steps",
        json!([{ "kind": "ai", "instructions": "Check the plants." }]),
    )?;

    let restored = ws.patch(&path, listed.at("/0/settings").clone())?;
    restored.same("/steps", steps.clone())?;
    restored.same("/instructions", Value::Null)?;

    let one = ws.patch(&path, listed.at("/1/settings").clone())?;
    one.same("/instructions", json!("Check the plants."))?;
    one.same(
        "/steps",
        json!([{ "kind": "ai", "instructions": "Check the plants." }]),
    )?;

    ws.patch(&path, json!({ "steps": steps }))?.ok()?;
    let mut old = listed.at("/1/settings").clone();
    old.as_object_mut()
        .ok_or("settings are not an object")?
        .remove("steps");
    let cleared = ws.patch(&path, old)?;
    cleared.same("/instructions", json!("Check the plants."))?;
    cleared.same(
        "/steps",
        json!([{ "kind": "ai", "instructions": "Check the plants." }]),
    )?;

    let mismatched = ws.patch(
        &path,
        json!({ "instructions": "Something else.", "steps": steps }),
    )?;
    mismatched.refused(422, "Send steps, or instructions or a tool, not both")?;
    Ok(())
}
