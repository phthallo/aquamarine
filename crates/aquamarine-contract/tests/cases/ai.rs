//! /ai: per-user settings, model providers, web search, MCP servers, runs and
//! proposed actions. Nothing here reaches a model: starting a run and the
//! provider and web search tests call third parties, so they have no case.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("ai/settings", settings),
    case("ai/providers", providers),
    case("ai/web-search", web_search),
    case("ai/servers", servers),
    case("ai/runs", runs),
    case("ai/actions", actions),
    case("ai/refuses-scoped-tokens", scoped),
    case("ai/needs-ai-on", needs_ai_on),
];

/// Tool arguments and results: each tool has its own shape.
const FREE: &[&str] = &[
    "/arguments",
    "/result",
    "/*/arguments",
    "/*/result",
    "/actions/*/arguments",
    "/actions/*/result",
    "/*/actions/*/arguments",
    "/*/actions/*/result",
];

/// A workspace whose user has turned AI on.
fn enabled(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    Ok(ws)
}

fn needs_ai_on(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // Listing and cleaning up stay open; anything that runs a model or a
    // remote tool does not.
    let server = ws.create(
        "/ai/servers",
        json!({ "name": "Local tools", "url": "http://127.0.0.1:9/mcp" }),
    )?;
    ws.post(&format!("/ai/servers/{server}/refresh"), json!({}))?
        .refused(403, "Turn on AI in Settings > AI first.")?;
    let (_, second) = conversation(&ws)?;
    ws.get(&format!("/ai/runs/{second}"))?
        .refused(403, "Turn on AI in Settings > AI first.")?;
    ws.get("/ai/runs")?.status(200)?;
    ws.get("/ai/actions")?.status(200)
}

fn settings(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let updated = ws.patch("/ai/settings", json!({ "ai_enabled": true }))?;
    env.expect(&updated, "ai_settings_update")?;
    updated.same("/ai_enabled", json!(true))?;
    updated.same("/ready", json!(false))?;
    ws.create("/ai/providers", json!({ "name": "Claude", "kind": "anthropic", "model": "claude-sonnet-4-5", "api_key": "sk-contract-5678" }))?;
    let shown = ws.get("/ai/settings")?;
    env.expect(&shown, "ai_settings_show")?;
    shown.same("/providers/0/name", json!("Claude"))
}

fn providers(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let created = ws.post(
        "/ai/providers",
        json!({ "name": "Claude", "kind": "anthropic", "model": "claude-sonnet-4-5", "api_key": "sk-contract-5678" }),
    )?;
    env.expect(&created, "ai_providers_create")?;
    created.same("/key_set", json!(true))?;
    let id = aquamarine_contract::id_of(&created.body)?;
    // An empty key keeps the old one.
    let updated = ws.patch(
        &format!("/ai/providers/{id}"),
        json!({ "model": "claude-opus-4-1", "api_key": "" }),
    )?;
    env.expect(&updated, "ai_providers_update")?;
    updated.same("/model", json!("claude-opus-4-1"))?;
    updated.same("/key_set", json!(true))?;
    let spare = ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3" }),
    )?;
    ws.delete(&format!("/ai/providers/{spare}"))?.status(204)?;
    let index = ws.get("/ai/providers")?;
    env.expect(&index, "ai_providers_index")?;
    if index.pluck("", "id") != vec![json!(id)] {
        return Err(format!("providers: {:?}", index.pluck("", "name")));
    }
    if index.body.to_string().contains("sk-contract-5678") {
        return Err("the provider key came back in full".into());
    }
    Ok(())
}

fn web_search(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let updated = ws.patch(
        "/ai/web_search",
        json!({ "kind": "searxng", "base_url": "http://127.0.0.1:9", "api_key": "" }),
    )?;
    env.expect(&updated, "ai_web_search_update")?;
    updated.same("/kind", json!("searxng"))?;
    ws.delete("/ai/web_search")?.status(204)?;
    ws.get("/ai/settings")?.same("/web_search", Value::Null)
}

fn servers(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let created = ws.post(
        "/ai/servers",
        json!({ "name": "Local tools", "url": "http://127.0.0.1:9/mcp", "auth_kind": "header", "header_name": "X-Key", "header_value": "contract" }),
    )?;
    env.expect(&created, "ai_servers_create")?;
    created.same("/header_set", json!(true))?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let updated = ws.patch(
        &format!("/ai/servers/{id}"),
        json!({ "enabled": false, "allowed_tools": [] }),
    )?;
    env.expect(&updated, "ai_servers_update")?;
    updated.same("/enabled", json!(false))?;
    // Nothing answers MCP on port 9, so the refresh fails.
    let refreshed = ws.post(&format!("/ai/servers/{id}/refresh"), json!({}))?;
    env.expect(&refreshed, "ai_servers_refresh")?;
    let oauth = ws.create(
        "/ai/servers",
        json!({ "name": "Wiki", "url": "http://127.0.0.1:9/oauth-mcp", "auth_kind": "oauth", "oauth_client_id": "aquamarine" }),
    )?;
    let sign_in = ws.post(&format!("/ai/servers/{oauth}/sign_in"), json!({}))?;
    env.expect(&sign_in, "ai_servers_sign_in")?;
    let index = ws.get("/ai/servers")?;
    env.expect(&index, "ai_servers_index")?;
    ws.delete(&format!("/ai/servers/{oauth}"))?.status(204)?;
    if ws.get("/ai/servers")?.pluck("", "id") != vec![json!(id)] {
        return Err("deleting a server left it listed".into());
    }
    Ok(())
}

/// A finished run and a follow-up that asks a question, written straight
/// to the database since starting a run calls a model.
fn conversation(ws: &Workspace) -> Result<(Uuid, Uuid), String> {
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();
    for (id, prompt, reply, question) in [
        (first, "Plan my garden week", "Here is a plan.", Value::Null),
        (
            second,
            "Add watering",
            "Which days?",
            json!({ "text": "Which days?", "options": ["Mon", "Thu"] }),
        ),
    ] {
        ws.env.exec(
            sqlx::query("INSERT INTO ai_runs (id, user_id, account_id, conversation_id, prompt, reply, status, question, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 'done', $7, now(), now())")
                .bind(id)
                .bind(ws.user_id)
                .bind(ws.account_id)
                .bind(first)
                .bind(prompt.to_string())
                .bind(reply.to_string())
                .bind(if question.is_null() { None } else { Some(question) }),
        )?;
    }
    Ok((first, second))
}

fn proposal(ws: &Workspace, run: Option<Uuid>, title: &str) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, created_at, updated_at) VALUES ($1, $2, $3, 'tasks_create', $4, $5, now(), now()) RETURNING id")
            .bind(run)
            .bind(ws.user_id)
            .bind(ws.account_id)
            .bind(json!({ "title": title }))
            .bind(format!("Create task {title}")),
    )
}

fn runs(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let (first, second) = conversation(&ws)?;
    proposal(&ws, Some(second), "Water beds")?;
    let index = ws.get("/ai/runs")?;
    env.expect_free(&index, "ai_runs_index", FREE)?;
    let shown = ws.get(&format!("/ai/runs/{second}"))?;
    env.expect_free(&shown, "ai_runs_show", FREE)?;
    shown.same("/question/options", json!(["Mon", "Thu"]))?;
    let thread = ws.get(&format!("/ai/runs/{second}/conversation"))?;
    env.expect_free(&thread, "ai_runs_conversation", FREE)?;
    if thread.pluck("", "id") != vec![json!(first.to_string()), json!(second.to_string())] {
        return Err(format!("conversation: {:?}", thread.pluck("", "prompt")));
    }
    ws.delete(&format!("/ai/runs/{first}"))?.status(204)?;
    ws.get(&format!("/ai/runs/{first}"))?
        .refused(404, "not found")
}

fn actions(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let (_, second) = conversation(&ws)?;
    let water = proposal(&ws, Some(second), "Water beds")?;
    let weed = proposal(&ws, Some(second), "Weed")?;
    let applied = ws.post(&format!("/ai/actions/{water}/apply"), json!({}))?;
    env.expect_free(&applied, "ai_actions_apply", FREE)?;
    applied.same("/status", json!("applied"))?;
    if ws.get("/tasks")?.pluck("", "title") != vec![json!("Water beds")] {
        return Err("applying tasks_create made no task".into());
    }
    let rejected = ws.post(&format!("/ai/actions/{weed}/reject"), json!({}))?;
    env.expect_free(&rejected, "ai_actions_reject", FREE)?;
    rejected.same("/status", json!("rejected"))?;
    let undone = ws.post(&format!("/ai/actions/{water}/undo"), json!({}))?;
    env.expect_free(&undone, "ai_actions_undo", FREE)?;
    undone.same("/status", json!("undone"))?;
    ws.get("/tasks")?.same("", json!([]))?;
    let index = ws.get("/ai/actions")?;
    env.expect_free(&index, "ai_actions_index", FREE)
}

fn scoped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let every: Vec<String> = [
        "notes",
        "tasks",
        "projects",
        "routines",
        "tags",
        "calendar",
        "focus",
        "notifications",
        "workspace",
        "settings",
        "extensions",
    ]
    .iter()
    .flat_map(|f| [format!("read:{f}"), format!("write:{f}")])
    .collect();
    let token = ws.scoped(&every.iter().map(String::as_str).collect::<Vec<_>>())?;
    for path in [
        "/ai/settings",
        "/ai/providers",
        "/ai/runs",
        "/collection_keys",
        "/identity_key",
    ] {
        env.call(
            "GET",
            path,
            Some(&token),
            Some(&ws.account()),
            aquamarine_contract::Body::None,
        )?
        .status(403)?;
    }
    Ok(())
}
