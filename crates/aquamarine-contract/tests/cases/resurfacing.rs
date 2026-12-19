//! Resurfacing and people (WP 7.7): related notes for Today's Now item and
//! an event's prep, with no model.
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::{TimeDelta, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("resurfacing/related", related),
    case("resurfacing/prep-line", prep_line),
];

fn uuid(text: &str) -> Result<Uuid, String> {
    Uuid::parse_str(text).map_err(|e| e.to_string())
}

/// Kim with AI on and Resurfacing added at `tier`.
fn with_resurfacing<'e>(env: &'e Env, tier: &str) -> Result<Workspace<'e>, String> {
    let ws = env.workspace()?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    let made = ws.post(
        "/settings/agents",
        json!({ "name": "Resurfacing", "slug": "resurfacing" }),
    )?;
    made.status(201)?;
    let agent = made.body["agents"]
        .as_array()
        .and_then(|a| a.iter().find(|a| a["name"] == json!("Resurfacing")))
        .and_then(|a| a["user_id"].as_str())
        .ok_or_else(|| format!("no agent in {}", made.body))?
        .to_string();
    ws.put(&format!("/agents/{agent}/tiers"), json!({ "tier": tier }))?
        .ok()?;
    Ok(ws)
}

fn titles(answer: &Value) -> Vec<String> {
    answer["notes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|n| n["title"].as_str().unwrap_or("?").to_string())
        .collect()
}

/// A note whose body links `refs`, as the editor writes a link to a record.
fn note(ws: &Workspace, title: &str, body: &str, refs: &[String]) -> Result<String, String> {
    let links: String = refs
        .iter()
        .map(|r| format!(" [link](aquamarine:{r})"))
        .collect();
    ws.create(
        "/pages",
        json!({ "title": title, "body": format!("{body}{links}") }),
    )
}

/// Links first, then shared people, then the project, then the title's
/// words; daily notes, archived notes and passing mentions never show.
/// Nothing shows without Resurfacing or with it Off.
fn related(env: &Env) -> Outcome {
    let ws = with_resurfacing(env, "off")?;
    let project = ws.create("/projects", json!({ "name": "Open day" }))?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Venue walkthrough", "project_id": project, "record_refs": ["people/maya"] }),
    )?;
    let off = ws.get(&format!("/related?ref=task:{task}"))?;
    off.ok()?;
    off.same("/on", json!(false))?;

    note(
        &ws,
        "Hall options",
        "Three halls.",
        &[format!("aquamarine/task-{task}")],
    )?;
    note(
        &ws,
        "Maya",
        "Likes early starts.",
        &["people/maya".to_string()],
    )?;
    note(
        &ws,
        "Open day plan",
        "Stalls.",
        &[format!("aquamarine/project-{project}")],
    )?;
    note(&ws, "Walkthrough checklist", "Keys, lights.", &[])?;
    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Venue walkthrough", "starts_at": format!("{}T10:00:00Z", Utc::now().date_naive()),
            "ends_at": format!("{}T11:00:00Z", Utc::now().date_naive()) }),
    )?;
    note(
        &ws,
        "Floor plan",
        "The venue has two floors. Walkthrough route: the venue lobby, then the walkthrough of the hall.",
        &[],
    )?;
    note(&ws, "Cafe", "Coffee near the venue.", &[])?;
    let daily = note(&ws, "Venue walkthrough day", "venue walkthrough", &[])?;
    let archived = note(&ws, "Venue walkthrough old", "venue walkthrough", &[])?;
    env.exec(
        sqlx::query("UPDATE pages SET note_date = '2026-12-01' WHERE id = $1").bind(uuid(&daily)?),
    )?;
    env.exec(
        sqlx::query("UPDATE pages SET archived_at = now() WHERE id = $1").bind(uuid(&archived)?),
    )?;

    // Set to Off, nothing shows.
    let off = ws.get(&format!("/related?ref=task:{task}"))?;
    off.same("/notes", json!([]))?;

    let agent: Uuid = env.scalar(
        sqlx::query_scalar("SELECT id FROM users WHERE is_agent AND account_id = $1")
            .bind(ws.account_id),
    )?;
    ws.put(&format!("/agents/{agent}/tiers"), json!({ "tier": "auto" }))?
        .ok()?;
    let task_answer = ws.get(&format!("/related?ref=task:{task}"))?;
    task_answer.ok()?;
    task_answer.same("/on", json!(true))?;
    let got = titles(&task_answer.body);
    if got != ["Hall options", "Maya", "Open day plan"] {
        return Err(format!("the task's related notes are {got:?}"));
    }
    let event_answer = ws.get(&format!("/related?ref=event:{event}"))?;
    let got = titles(&event_answer.body);
    if got != ["Walkthrough checklist", "Floor plan"] {
        return Err(format!("the event's related notes are {got:?}"));
    }
    ws.get(&format!("/related?ref=task:{}", Uuid::new_v4()))?
        .status(404)?;
    ws.get("/related?ref=note:x")?.status(404)
}

/// 30 minutes before an event, its note's Prep section gets one line
/// naming the related notes, once however often the pass runs.
fn prep_line(env: &Env) -> Outcome {
    let ws = with_resurfacing(env, "auto")?;
    note(&ws, "Walkthrough checklist", "Keys, lights.", &[])?;
    let prep = note(
        &ws,
        "Venue walkthrough",
        "## Prep\n- bring keys\n\n## Notes\n",
        &[],
    )?;
    // Written 10 minutes ago, so edit etiquette doesn't hold the line.
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE record_id = $1",
        )
        .bind(uuid(&prep)?),
    )?;
    let starts = Utc::now() + TimeDelta::minutes(20);
    ws.create(
        "/calendar_events",
        json!({ "title": "Venue walkthrough", "starts_at": starts.format("%Y-%m-%dT%H:%M:00Z").to_string(),
            "ends_at": (starts + TimeDelta::hours(1)).format("%Y-%m-%dT%H:%M:00Z").to_string(),
            "record_refs": [format!("aquamarine/note-{prep}")] }),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Resurfacing", "instructions": null, "saves": true, "tool": "resurface_notes",
            "tool_arguments": {} }),
    )?;
    for _ in 0..2 {
        ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
            .status(201)?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
            if runs.body[0]["status"] != json!("running") && !runs.body[0].is_null() {
                if runs.body[0]["status"] != json!("done") {
                    return Err(format!("the pass ended as {}", runs.body[0]));
                }
                break;
            }
            if std::time::Instant::now() > deadline {
                return Err("the pass did not end".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    let body: String =
        env.scalar(sqlx::query_scalar("SELECT body FROM pages WHERE id = $1").bind(uuid(&prep)?))?;
    let line = "Related: [[Walkthrough checklist]]";
    let prep_part = body.split("## Notes").next().unwrap_or_default();
    if !prep_part.contains(line) || body.matches(line).count() != 1 {
        return Err(format!("the note reads {body:?}"));
    }
    Ok(())
}
