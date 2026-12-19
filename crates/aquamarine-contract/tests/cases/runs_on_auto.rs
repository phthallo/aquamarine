use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("workflows/runs-on-auto", posts),
    case("workflows/runs-on-auto-notes", notes),
];

fn enabled(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    Ok(ws)
}

fn planner(scopes: Value) -> Value {
    json!({
        "name": "Planner", "version": "1.0.0",
        "collections": {
            "posts": { "schema": { "type": "object", "properties": { "caption": { "type": "string" } } } },
        },
        "tools": [
            { "name": "posts_list", "collection": "posts", "action": "list", "description": "List posts." },
            { "name": "posts_update", "collection": "posts", "action": "update", "description": "Change a post's caption." },
        ],
        "scopes": scopes,
        "workflows": [{
            "id": "captions", "name": "Get posts ready", "purpose": "draft captions",
            "instructions": "Caption the posts.", "trigger": "schedule", "days": "daily",
            "run_at": "08:00", "runs_on": "auto",
        }],
    })
}

fn made_due(env: &Env, workflow: &str) -> Outcome {
    env.exec(
        sqlx::query(
            "UPDATE workflow_starts SET next_run_at = now() AT TIME ZONE 'UTC' - interval '1 minute' \
             WHERE workflow_id = $1",
        )
        .bind(Uuid::parse_str(workflow).map_err(|e| e.to_string())?),
    )?;
    Ok(())
}

fn due_ids(ws: &Workspace) -> Result<Vec<Value>, String> {
    Ok(ws.get("/workflows/due")?.pluck("", "id"))
}

/// A manifest's `runs_on: "auto"` workflow runs on the server while its
/// collection is plain, and on a device while it is end-to-end encrypted:
/// listed as due for devices and told, on its claim, to send the posts'
/// records. Only a manifest may say "auto".
fn posts(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.put("/extensions/planner", planner(json!([])))?
        .status(200)?;
    let workflow = ws.put("/workflows/extensions/planner/captions", json!({}))?;
    workflow.same("/runs_on", json!("server"))?;
    workflow.same("/runs_on_auto", json!(true))?;
    let id = aquamarine_contract::id_of(&workflow.body)?;
    made_due(env, &id)?;
    if due_ids(&ws)?.contains(&json!(id)) {
        return Err("a plain auto workflow was listed as due for a device".into());
    }

    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"posts\": 1}' \
             WHERE account_id = $1 AND extension_id = 'planner'",
        )
        .bind(ws.account_id),
    )?;
    // Reads never move it.
    ws.get("/workflows")?.same("/0/runs_on", json!("server"))?;
    ws.put("/extensions/planner", planner(json!([])))?
        .status(200)?;
    let listed = ws.get("/workflows")?;
    listed.same("/0/runs_on", json!("device"))?;
    listed.same("/0/runs_on_auto", json!(true))?;
    listed.same("/0/device_context/records", json!([["planner", "posts"]]))?;
    // The server's job may have taken the start while it ran there.
    made_due(env, &id)?;
    if !due_ids(&ws)?.contains(&json!(id)) {
        return Err("an encrypted auto workflow was not listed as due for a device".into());
    }
    ws.post(&format!("/workflows/{id}/claim"), json!({}))?
        .same("/device_context/records", json!([["planner", "posts"]]))?;

    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{}' \
             WHERE account_id = $1 AND extension_id = 'planner'",
        )
        .bind(ws.account_id),
    )?;
    ws.put("/extensions/planner", planner(json!([])))?
        .status(200)?;
    ws.get("/workflows")?.same("/0/runs_on", json!("server"))?;

    let mine = ws.create(
        "/workflows",
        json!({ "name": "Mine", "instructions": "Do it.", "runs_on": "server" }),
    )?;
    let patched = ws.patch(&format!("/workflows/{mine}"), json!({ "runs_on": "auto" }))?;
    let made = ws.post(
        "/workflows",
        json!({ "name": "Also mine", "instructions": "Do it.", "runs_on": "auto" }),
    )?;
    for refused in [patched, made] {
        refused.status(422)?;
        if !refused
            .body
            .to_string()
            .contains("Runs on must be server or device")
        {
            return Err(format!("\"auto\" was refused with {}", refused.body));
        }
    }
    Ok(())
}

/// The workflow reaches notes through `read:notes`: turning on notes'
/// end-to-end encryption moves it to a device in the same request.
fn notes(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.put("/extensions/planner", planner(json!(["read:notes"])))?
        .status(200)?;
    let workflow = ws.put(
        "/workflows/extensions/planner/captions",
        json!({ "scopes": ["read:notes"] }),
    )?;
    workflow.same("/runs_on", json!("server"))?;
    super::keys::encrypt_pages(env, &ws)?;
    ws.get("/workflows")?.same("/0/runs_on", json!("device"))
}
