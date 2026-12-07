//! What the app's outbox and change feed rely on: retried creates, the
//! change feed's reset and page saves checked against what a device read.
use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, today};

pub const CASES: &[Case] = &[
    case("sync/create-repeats-answer-the-record", create_repeats),
    case("sync/page-update-refuses-stale-base", page_stale_base),
    case("sync/changes-reset-after-prune", changes_reset),
    case(
        "sync/changes-answer-no-record-of-another-workspace",
        changes_of_another_workspace,
    ),
];

/// A create sent twice with one client id makes one record and answers it
/// both times; another workspace cannot reuse the id.
fn create_repeats(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let creates: [(&str, Value); 6] = [
        ("/tasks", json!({ "title": "Weed" })),
        ("/projects", json!({ "name": "Garden" })),
        ("/pages", json!({ "title": "Plan", "body": "a" })),
        ("/routines", json!({ "name": "Evening" })),
        (
            "/calendar_events",
            json!({ "title": "Lunch", "starts_at": format!("{}T12:00:00Z", today()),
                "ends_at": format!("{}T13:00:00Z", today()) }),
        ),
        ("/captures", json!({ "text": "Buy milk" })),
    ];
    for (path, body) in creates {
        let id = Uuid::new_v4().to_string();
        let mut body = body;
        body["id"] = json!(id);
        let first = ws.post(path, body.clone())?;
        first.status(201)?;
        let repeat = ws.post(path, body.clone())?;
        repeat.status(200)?;
        if path == "/captures" {
            repeat.same("/tasks/0/id", first.at("/tasks/0/id").clone())?;
        } else {
            first.same("/id", json!(id))?;
            repeat.same("/id", json!(id))?;
        }
        other.post(path, body)?.status(409)?;
    }
    // One task from `POST /tasks` and one from the capture.
    let tasks = ws.get("/tasks")?;
    if tasks.body.as_array().map(Vec::len) != Some(2) {
        return Err(format!("expected 2 tasks, got {}", tasks.body));
    }
    Ok(())
}

/// A cursor whose change was pruned answers `reset`; one still kept does not.
fn changes_reset(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    let cursor = ws.get("/me")?.at("/cursor").clone();
    let kept = ws.get(&format!("/changes?since={cursor}"))?;
    kept.same("/reset", json!(null))?;
    let newest = ws.create("/projects", json!({ "name": "Taxes" }))?;
    env.exec(
        sqlx::query("DELETE FROM changes WHERE account_id = $1 AND id <= $2")
            .bind(ws.account_id)
            .bind(cursor.as_i64().unwrap_or_default()),
    )?;
    let resp = ws.get(&format!("/changes?since={cursor}"))?;
    resp.same("/reset", json!(true))?;
    resp.same("/changes", json!([]))?;
    let after = ws.get("/changes?since=0")?;
    after.same("/changes/0/record_id", json!(newest))?;
    resp.same("/cursor", after.at("/cursor").clone())
}

/// A change row that names another workspace's record answers it as null.
fn changes_of_another_workspace(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let cursor = ws.get("/me")?.at("/cursor").as_i64().unwrap_or_default();
    let records = [
        (
            "Task",
            other.create("/tasks", json!({ "title": "Secret task" }))?,
        ),
        (
            "Project",
            other.create("/projects", json!({ "name": "Secret project" }))?,
        ),
        (
            "Page",
            other.create("/pages", json!({ "title": "Secret page", "body": "x" }))?,
        ),
        (
            "Routine",
            other.create("/routines", json!({ "name": "Secret routine" }))?,
        ),
        (
            "CalendarEvent",
            other.create(
                "/calendar_events",
                json!({ "title": "Secret event", "starts_at": format!("{}T12:00:00Z", today()),
                    "ends_at": format!("{}T13:00:00Z", today()) }),
            )?,
        ),
    ];
    for (record_type, id) in &records {
        env.exec(
            sqlx::query(
                "INSERT INTO changes (account_id, record_type, record_id, action, created_at) \
                 VALUES ($1, $2, $3, 'updated', now())",
            )
            .bind(ws.account_id)
            .bind(*record_type)
            .bind(Uuid::parse_str(id).map_err(|e| e.to_string())?),
        )?;
    }
    let resp = ws.get(&format!("/changes?since={cursor}"))?;
    let changes = resp.at("/changes").as_array().cloned().unwrap_or_default();
    if changes.len() != records.len() {
        return Err(format!("expected {} changes: {}", records.len(), resp.body));
    }
    for change in &changes {
        if !change["record"].is_null() {
            return Err(format!("another workspace's record: {change}"));
        }
    }
    Ok(())
}

fn page_stale_base(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let page = ws.made("POST", "/pages", json!({ "title": "Plan", "body": "a" }))?;
    let path = format!("/pages/{}", page["id"].as_str().unwrap_or_default());
    let resp = ws.patch(
        &path,
        json!({ "body": "b", "base_updated_at": "2000-01-01T00:00:00Z" }),
    )?;
    resp.status(409)?;
    resp.same("/page/body", json!("a"))?;
    let resp = ws.patch(
        &path,
        json!({ "body": "b", "base_updated_at": page["updated_at"] }),
    )?;
    resp.status(200)?;
    resp.same("/body", json!("b"))
}
