//! /settings: devices, webhooks, members, invitations, passkeys, Ask, tags,
//! import and connections.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("settings/devices", devices),
    case(
        "settings/devices-cannot-grant-missing-scopes",
        device_scopes,
    ),
    case("settings/webhooks", webhooks),
    case("settings/members-and-invitations", members),
    case("settings/passkeys", passkeys),
    case("settings/ask", ask),
    case("settings/tags", tags),
    case("settings/import", import),
    case("settings/export", export),
    case("settings/connections", connections),
];

fn devices(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let resp = ws.post(
        "/settings/devices",
        json!({ "name": "Raycast", "scopes": ["read:tasks", "write:tasks"] }),
    )?;
    env.expect(&resp, "settings_devices_create")?;
    resp.same("/scopes", json!(["read:tasks", "write:tasks"]))?;
    let token = resp.at("/token").as_str().ok_or("no token")?.to_string();
    env.call(
        "GET",
        "/tasks",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .status(200)?;
    let spare = ws.create("/settings/devices", json!({ "name": "Old phone" }))?;
    ws.delete(&format!("/settings/devices/{spare}"))?
        .status(204)?;
    let index = ws.get("/settings/devices")?;
    env.expect(&index, "settings_devices_index")?;
    let names = index.pluck("", "name");
    if names.contains(&json!("Old phone")) || !names.contains(&json!("Raycast")) {
        return Err(format!("devices: {names:?}"));
    }
    Ok(())
}

fn device_scopes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let token = ws.scoped(&["write:settings", "read:tasks"])?;
    let body = json!({ "name": "Greedy", "scopes": ["read:tasks", "read:notes"] });
    env.call(
        "POST",
        "/settings/devices",
        Some(&token),
        Some(&ws.account()),
        Body::Json(&body),
    )?
    .status(403)
}

fn webhooks(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let created = ws.post(
        "/settings/webhooks",
        json!({ "url": "https://hooks.example.com/aq", "events": ["task.created", "page.updated"] }),
    )?;
    env.expect(&created, "settings_webhooks_create")?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let updated = ws.patch(
        &format!("/settings/webhooks/{id}"),
        json!({ "enabled": false }),
    )?;
    env.expect(&updated, "settings_webhooks_update")?;
    updated.same("/enabled", json!(false))?;
    let spare = ws.create(
        "/settings/webhooks",
        json!({ "url": "https://hooks.example.com/old", "events": [] }),
    )?;
    ws.delete(&format!("/settings/webhooks/{spare}"))?
        .status(204)?;
    let index = ws.get("/settings/webhooks")?;
    env.expect(&index, "settings_webhooks_index")?;
    if index.pluck("", "id") != vec![json!(id)] {
        return Err(format!("webhooks: {:?}", index.pluck("", "url")));
    }
    Ok(())
}

fn members(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let (_, ana, _, _) = env.identity("ana", Some("Ana"))?;
    let (_, cy, _, _) = env.identity("cy", Some("Cy"))?;
    env.member(ws.account_id, ana.expect("a user"), 0)?;
    let cy_membership = env.member(ws.account_id, cy.expect("a user"), 0)?;
    ws.delete(&format!("/settings/members/{cy_membership}"))?
        .status(204)?;
    let invited = ws.post(
        "/settings/invitations",
        json!({ "email_address": format!("zoe-{}@contract.test", Uuid::new_v4().simple()) }),
    )?;
    env.expect(&invited, "settings_invitations_create")?;
    let index = ws.get("/settings/members")?;
    env.expect(&index, "settings_members_index")?;
    let names = index.pluck("/members", "name");
    if names != vec![json!("Kim"), json!("Ana")] {
        return Err(format!("members: {names:?}"));
    }
    let invitation = index
        .at("/invitations/0/id")
        .as_str()
        .ok_or("no pending invitation")?
        .to_string();
    ws.delete(&format!("/settings/invitations/{invitation}"))?
        .status(204)?;
    ws.get("/settings/members")?.same("/invitations", json!([]))
}

fn passkey(ws: &Workspace, name: &str) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO passkeys (identity_id, external_id, public_key, name, created_at, updated_at) VALUES ($1, $2, 'fake', $3, now(), now()) RETURNING id")
            .bind(ws.identity_id)
            .bind(format!("contract-{}", Uuid::new_v4().simple()))
            .bind(name.to_string()),
    )
}

fn passkeys(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = passkey(&ws, "YubiKey")?;
    let options = ws.post("/settings/passkeys/options", json!({}))?;
    env.expect(&options, "settings_passkeys_options")?;
    options.same("/user/displayName", json!("Kim"))?;
    let renamed = ws.patch(
        &format!("/settings/passkeys/{id}"),
        json!({ "name": "Blue key" }),
    )?;
    env.expect(&renamed, "settings_passkeys_update")?;
    let index = ws.get("/settings/passkeys")?;
    env.expect(&index, "settings_passkeys_index")?;
    index.same("/0/name", json!("Blue key"))?;
    ws.delete(&format!("/settings/passkeys/{id}"))?
        .status(204)?;
    ws.get("/settings/passkeys")?.same("", json!([]))
}

fn ask(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let updated = ws.patch(
        "/settings/ask",
        json!({ "ai_enabled": true, "ai_model": "claude-sonnet-4-5", "ai_api_key": "sk-contract-1234" }),
    )?;
    env.expect(&updated, "settings_ask_update")?;
    updated.same("/key_set", json!(true))?;
    let shown = ws.get("/settings/ask")?;
    env.expect(&shown, "settings_ask_show")?;
    shown.same("/ai_model", json!("claude-sonnet-4-5"))?;
    if shown.body.to_string().contains("sk-contract-1234") {
        return Err("the model key came back in full".into());
    }
    Ok(())
}

fn tags(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/tasks",
        json!({ "title": "Plant tomatoes", "tags": ["garden", "outside"] }),
    )?;
    let index = ws.get("/settings/tags")?;
    env.expect(&index, "settings_tags_index")?;
    let garden = index
        .at("")
        .as_array()
        .and_then(|tags| tags.iter().find(|t| t["name"] == "garden"))
        .cloned()
        .ok_or("no garden tag")?;
    if garden["uses"] != json!(1) {
        return Err(format!("garden: {garden}"));
    }
    let id = garden["id"].as_str().unwrap_or_default();
    let updated = ws.patch(&format!("/settings/tags/{id}"), json!({ "color": "green" }))?;
    env.expect(&updated, "settings_tags_update")?;
    updated.same("/color", json!("green"))?;
    let outside = index
        .at("")
        .as_array()
        .and_then(|tags| tags.iter().find(|t| t["name"] == "outside"))
        .and_then(|t| t["id"].as_str())
        .ok_or("no outside tag")?
        .to_string();
    ws.delete(&format!("/settings/tags/{outside}"))?
        .status(204)?;
    let names = ws.get("/settings/tags")?.pluck("", "name");
    if names != vec![json!("garden")] {
        return Err(format!("tags: {names:?}"));
    }
    Ok(())
}

fn import(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let parts = [(
        "notes[]",
        "Imported.md",
        "# Imported\n\nA note from elsewhere.\n",
    )];
    let resp = ws.call("POST", "/settings/import", Body::Multipart(&parts))?;
    env.expect(&resp, "settings_import")?;
    resp.same("/created", json!(1))?;
    let titles = ws.get("/pages")?.pluck("", "title");
    if titles != vec![json!("Imported")] {
        return Err(format!("pages after import: {titles:?}"));
    }
    Ok(())
}

/// No fixture: the export is a zip of the workspace.
fn export(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/pages", json!({ "title": "Ideas", "body": "Grow beans" }))?;
    ws.get("/settings/export")?.status(200)
}

fn connections(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let refused = ws.post("/settings/connections", json!({ "provider": "todoist" }))?;
    env.expect(&refused, "settings_connections_create")?;
    env.exec(
        sqlx::query("INSERT INTO connections (account_id, provider, external_account_name, created_at, updated_at) VALUES ($1, 'todoist', 'Kim', now(), now())")
            .bind(ws.account_id),
    )?;
    let updated = ws.patch("/settings/connections/todoist", json!({ "settings": {} }))?;
    env.expect(&updated, "settings_connections_update")?;
    updated.same("/connection/connected", json!(true))?;
    let index = ws.get("/settings/connections")?;
    env.expect(&index, "settings_connections_index")?;
    let todoist: Vec<Value> = index
        .at("")
        .as_array()
        .map(|all| {
            all.iter()
                .filter(|c| c["provider"] == "todoist")
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    if todoist.len() != 1 || todoist[0]["connection"].is_null() {
        return Err(format!("todoist: {todoist:?}"));
    }
    Ok(())
}
