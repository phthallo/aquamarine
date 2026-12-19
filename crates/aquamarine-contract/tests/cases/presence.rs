//! /presence (`src/presence.rs`) and the `active=1` heartbeat on /changes.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("presence/app-use-makes-a-member-active", app_use),
    case("presence/a-token-does-not-count-as-use", token_use),
    case("presence/focus-comes-first", focus),
    case("presence/idle-minutes-is-a-members-own", idle_minutes),
];

/// No night, so a case reads the same at any hour.
fn no_night(ws: &Workspace) -> Outcome {
    ws.patch(
        "/me",
        json!({ "preferences": { "quiet_start": "00:00", "quiet_end": "00:00" } }),
    )?
    .status(200)
}

fn app_use(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    no_night(&ws)?;
    let before = ws.get("/presence")?;
    before.ok()?;
    before.same("/state", json!("away"))?;
    before.same("/last_seen_at", Value::Null)?;
    before.same("/idle_minutes", json!(120))?;
    // A sync without `active` is not use.
    ws.get("/changes")?.ok()?;
    ws.get("/presence")?.same("/last_seen_at", Value::Null)?;
    ws.get("/changes?active=1")?.ok()?;
    let after = ws.get("/presence")?;
    after.same("/state", json!("active"))?;
    if after.body["last_seen_at"].is_null() {
        return Err("last_seen_at stayed null after active=1".into());
    }
    Ok(())
}

fn token_use(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    no_night(&ws)?;
    let token = ws.scoped(&["read:workspace", "read:tasks"])?;
    let account = ws.account();
    env.call(
        "GET",
        "/changes?active=1",
        Some(&token),
        Some(&account),
        Body::None,
    )?
    .ok()?;
    let seen = env.call("GET", "/presence", Some(&token), Some(&account), Body::None)?;
    seen.ok()?;
    seen.same("/last_seen_at", Value::Null)?;
    seen.same("/state", json!("away"))
}

fn focus(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    no_night(&ws)?;
    ws.get("/changes?active=1")?.ok()?;
    ws.create("/focus_sessions", json!({ "planned_minutes": 25 }))?;
    ws.get("/presence")?.same("/state", json!("in_focus"))?;
    // A session left running past its planned end no longer counts.
    env.exec(
        sqlx::query("UPDATE focus_sessions SET started_at = started_at - interval '1 hour' WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    ws.get("/presence")?.same("/state", json!("active"))
}

fn idle_minutes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch("/me", json!({ "preferences": { "idle_minutes": 5 } }))?
        .status(422)?;
    ws.patch("/me", json!({ "preferences": { "idle_minutes": 30 } }))?
        .status(200)?;
    ws.get("/presence")?.same("/idle_minutes", json!(30))?;
    let stored: Value = env.scalar(
        sqlx::query_scalar("SELECT preferences FROM memberships WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    if stored["idle_minutes"] != json!(30) {
        return Err(format!(
            "idle_minutes not stored on the membership: {stored}"
        ));
    }
    Ok(())
}
