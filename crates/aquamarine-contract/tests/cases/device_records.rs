use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[case("device_records/sealed-collection", sealed_collection)];

fn enabled(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    Ok(ws)
}

/// Where an extension's own collection is end-to-end encrypted, its device
/// workflow is told to send that collection's records, and its run its
/// device drives takes them by id only. The run is offered the collection's
/// update for the records sent: an update of one waits for a device to seal
/// it, against the record as the device read it; one of a record not sent
/// is refused. Record text, and records with a run sent text, are refused.
fn sealed_collection(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    ws.put(
        "/extensions/planner",
        json!({
            "name": "Planner", "version": "1.0.0",
            "collections": {
                "posts": { "schema": { "type": "object", "properties": { "title": { "type": "string" }, "caption": { "type": "string" } } } },
                "drafts": { "schema": { "type": "object", "properties": { "title": { "type": "string" } } } },
            },
            "tools": [
                { "name": "posts_list", "collection": "posts", "action": "list", "description": "List posts." },
                { "name": "posts_update", "collection": "posts", "action": "update", "description": "Change a post's caption." },
                { "name": "drafts_add", "collection": "drafts", "action": "create", "description": "Add a draft." },
            ],
            "scopes": [],
            "workflows": [{
                "id": "captions", "name": "Get posts ready", "purpose": "draft captions",
                "instructions": "Caption the posts.", "trigger": "schedule", "days": "daily",
                "run_at": "08:00", "runs_on": "device",
            }],
        }),
    )?
    .status(200)?;
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"posts\": 1}' \
             WHERE account_id = $1 AND extension_id = 'planner'",
        )
        .bind(ws.account_id),
    )?;
    let workflow = ws.put("/workflows/extensions/planner/captions", json!({}))?;
    let id = aquamarine_contract::id_of(&workflow.body)?;
    ws.patch(&format!("/workflows/{id}"), json!({ "level": "auto" }))?
        .same("/level", json!("auto"))?;
    // The drafts are not encrypted, and its tools only add to them.
    ws.get("/workflows")?
        .same("/0/device_context/records", json!([["planner", "posts"]]))?;

    let posts = "/extensions/planner/records/posts";
    let mut sent = Vec::new();
    for _ in 0..2 {
        let post = Uuid::new_v4().to_string();
        ws.post(
            posts,
            json!({ "id": post, "ciphertext": super::keys::blob()?, "key_version": 1 }),
        )?
        .status(201)?;
        let read = ws
            .get(&format!("{posts}/{post}"))?
            .at("/updated_at")
            .clone();
        sent.push((post, read));
    }
    let record = |(post, read): &(String, Value), collection: &str| json!({ "extension": "planner", "collection": collection, "id": post, "updated_at": read });
    let run = format!("/workflows/{id}/run");
    let mut with_text = record(&sent[0], "posts");
    with_text["data"] = json!({ "caption": "POST-TEXT" });
    ws.post(
        &run,
        json!({ "asked": true, "loop": "device", "context": { "records": [with_text] } }),
    )?
    .status(422)?;
    ws.post(
        &run,
        json!({ "asked": true, "notes": [], "since": null, "through": null, "more": false,
                "context": { "records": [record(&sent[0], "posts")] } }),
    )?
    .status(422)?;

    let unsent = (Uuid::new_v4().to_string(), sent[1].1.clone());
    let started = ws.post(
        &run,
        json!({ "asked": true, "loop": "device", "context": { "records": [
            record(&sent[0], "posts"),
            // Dropped: the workflow's tools do not reach drafts' records.
            record(&unsent, "drafts"),
        ] } }),
    )?;
    started.status(201)?;
    let offered: Vec<&str> = started
        .at("/tools")
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t["name"].as_str())
        .collect();
    if !offered.contains(&"planner_posts_update") {
        return Err(format!("the run was offered {offered:?}"));
    }
    let run_id = started.at("/run_id").as_str().ok_or("no run_id")?;
    let system = started.at("/system_prompt").as_str().unwrap_or_default();
    if !system.contains("This run has read encrypted data") {
        return Err(format!("the device was not told its saves wait: {system}"));
    }

    let update = |call: &str, post: &str, caption: &str| json!({ "id": call, "name": "planner_posts_update", "arguments": { "id": post, "caption": caption } });
    let answered = ws.post(
        &format!("/ai/runs/{run_id}/tool_calls"),
        json!({ "calls": [
            update("u", &sent[0].0, "MARK-SENT"),
            update("x", &sent[1].0, "MARK-UNSENT"),
        ] }),
    )?;
    answered.same("/results/0/is_error", json!(false))?;
    answered.same("/results/1/is_error", json!(true))?;
    let refused = answered
        .at("/results/1/content")
        .as_str()
        .unwrap_or_default();
    if !refused.contains("You can change only the posts records inside <device_context>") {
        return Err(format!("the unsent post's update was answered {refused:?}"));
    }
    let action: Uuid = env.scalar(
        sqlx::query_scalar(
            "SELECT id FROM ai_actions WHERE ai_run_id = $1 AND tool = 'planner_posts_update' \
             AND status = 'proposed' AND arguments->>'caption' = 'MARK-SENT'",
        )
        .bind(Uuid::parse_str(run_id).map_err(|e| e.to_string())?),
    )?;
    let accept = |base: Value| {
        ws.post(
            &format!("/ai/actions/{action}/apply"),
            json!({ "sealed": {
                "id": sent[0].0, "ciphertext": super::keys::blob()?, "key_version": 1,
                "base_updated_at": base,
            } }),
        )
    };
    accept(json!("2020-01-01T00:00:00Z"))?.status(409)?;
    accept(sent[0].1.clone())?.same("/status", json!("applied"))?;
    ws.post(
        &format!("/ai/runs/{run_id}/finish"),
        json!({ "reply": "Done." }),
    )?
    .same("/status", json!("done"))
}
