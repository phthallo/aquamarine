//! /presence (`src/presence.rs`) and the `active=1` heartbeat on /changes.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("presence/app-use-makes-a-member-active", app_use),
    case("presence/a-token-does-not-count-as-use", token_use),
    case("presence/focus-comes-first", focus),
    case("presence/idle-minutes-is-a-members-own", idle_minutes),
    case("presence/while-you-were-away", while_away),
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

/// `away_since` and Activity's `away=1`: others' changes since the member
/// last used a device before their latest time away.
fn while_away(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    no_night(&ws)?;
    ws.get("/presence")?.same("/away_since", Value::Null)?;
    ws.get("/activity?away=1")?.same("/receipts", json!([]))?;
    ws.create("/tasks", json!({ "title": "Mine" }))?;
    let token = ws.scoped(&["read:tasks", "write:tasks"])?;
    // The cutoff tells when the member was last seen.
    env.call(
        "GET",
        "/activity?away=1",
        Some(&token),
        Some(&ws.account()),
        Body::None,
    )?
    .refused(403, "scope read:workspace required")?;
    env.call(
        "POST",
        "/tasks",
        Some(&token),
        Some(&ws.account()),
        Body::Json(&json!({ "title": "Filed while away" })),
    )?
    .status(201)?;
    // Last seen three hours ago, then back now.
    ws.get("/changes?active=1")?.ok()?;
    env.exec(
        sqlx::query(
            "UPDATE member_presence SET last_seen_at = last_seen_at - interval '3 hours' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    ws.get("/changes?active=1")?.ok()?;
    let presence = ws.get("/presence")?;
    let (Some(since), Some(seen)) = (
        presence.body["away_since"].as_str(),
        presence.body["last_seen_at"].as_str(),
    ) else {
        return Err(format!("no away_since or last_seen_at: {}", presence.body));
    };
    let hours = |text: &str| {
        chrono::DateTime::parse_from_rfc3339(text).map_err(|e| format!("{text:?}: {e}"))
    };
    if hours(seen)? - hours(since)? < chrono::TimeDelta::hours(2) {
        return Err(format!(
            "away_since {since} is not before the break, last seen {seen}"
        ));
    }
    let titles: Vec<Value> = ws.get("/activity?away=1")?.body["receipts"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|r| r["items"].as_array().cloned().unwrap_or_default())
        .map(|item| item["title"].clone())
        .collect();
    if titles != vec![json!("Filed while away")] {
        return Err(format!(
            "away=1 did not keep only others' changes: {titles:?}"
        ));
    }
    Ok(())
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
