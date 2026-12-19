//! /reports/time (`src/reports.rs`, `src/routes/reports.rs`) and the
//! `reports_time` MCP tool.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("reports/time-by-project-and-tag", by_project_and_tag),
    case("reports/time-refused", refused),
    case("reports/time-mcp-tool", mcp_tool),
];

/// A task "Essay" in project Thesis (keyword thesis) tagged writing and uni with a 50-minute
/// session on 14 Dec, and a task "Lab" done on 15 Dec with no session,
/// 30 minutes long, tagged uni.
fn seed(env: &Env, ws: &Workspace) -> Result<(), String> {
    let project = ws.create(
        "/projects",
        json!({ "name": "Thesis", "keyword": "thesis" }),
    )?;
    let essay = ws.create(
        "/tasks",
        json!({ "title": "Essay", "project_id": project, "tags": ["writing", "uni"] }),
    )?;
    let lab = ws.create(
        "/tasks",
        json!({ "title": "Lab", "tags": ["uni"], "duration_minutes": 30 }),
    )?;
    let session = ws.create(
        "/focus_sessions",
        json!({ "task_id": essay, "planned_minutes": 50 }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE focus_sessions SET started_at = '2026-12-14 09:00', ended_at = '2026-12-14 09:50' WHERE id = $1",
        )
        .bind(Uuid::parse_str(&session).map_err(|e| e.to_string())?),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE tasks SET status = 'done', completed_at = '2026-12-15 16:00' WHERE id = $1",
        )
        .bind(Uuid::parse_str(&lab).map_err(|e| e.to_string())?),
    )?;
    Ok(())
}

fn expected(report: &Value) -> Outcome {
    let check = |pointer: &str, want: Value| -> Outcome {
        if report.pointer(pointer) == Some(&want) {
            Ok(())
        } else {
            Err(format!("{pointer}: wanted {want}, got {report}"))
        }
    };
    check("/minutes", json!(80))?;
    check("/by_day/0", json!({ "date": "2026-12-14", "minutes": 50 }))?;
    check("/by_day/1", json!({ "date": "2026-12-15", "minutes": 30 }))?;
    check("/by_project/0/name", json!("Thesis"))?;
    check("/by_project/0/keyword", json!("thesis"))?;
    check("/by_project/0/archived", json!(false))?;
    check("/by_project/0/minutes", json!(50))?;
    check("/by_project/0/tasks", json!(1))?;
    check("/by_project/1/project_id", Value::Null)?;
    check("/by_project/1/name", json!("No project"))?;
    check("/by_project/1/keyword", Value::Null)?;
    check("/by_project/1/minutes", json!(30))?;
    check(
        "/by_tag",
        json!([{ "tag": "uni", "minutes": 80 }, { "tag": "writing", "minutes": 50 }]),
    )
}

fn by_project_and_tag(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    seed(env, &ws)?;
    let report = ws.get("/reports/time?from=2026-12-14&to=2026-12-20")?;
    report.ok()?;
    report.same("/from", json!("2026-12-14"))?;
    report.same("/to", json!("2026-12-20"))?;
    expected(&report.body)?;
    if report.body["by_day"].as_array().map(Vec::len) != Some(7) {
        return Err(format!("by_day should list 7 days: {}", report.body));
    }
    // Outside the range nothing counts.
    ws.get("/reports/time?from=2026-12-16&to=2026-12-20")?
        .same("/minutes", json!(0))
}

fn refused(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/reports/time?from=2026-12-20&to=2026-12-14")?
        .status(400)?;
    ws.get("/reports/time?from=2025-01-01&to=2026-12-14")?
        .status(400)?;
    ws.get("/reports/time?from=14/12/2026")?.status(400)?;
    let tasks_only = ws.scoped(&["read:tasks"])?;
    let account = ws.account();
    env.call(
        "GET",
        "/reports/time",
        Some(&tasks_only),
        Some(&account),
        Body::None,
    )?
    .status(403)?;
    let both = ws.scoped(&["read:tasks", "read:focus"])?;
    env.call(
        "GET",
        "/reports/time",
        Some(&both),
        Some(&account),
        Body::None,
    )?
    .ok()
}

fn mcp_tool(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    seed(env, &ws)?;
    let resp = super::mcp::rpc(
        &ws,
        &ws.token,
        "tools/call",
        json!({ "name": "reports_time", "arguments": { "from": "2026-12-14", "to": "2026-12-20" } }),
    )?;
    resp.same("/result/isError", json!(false))?;
    let text = resp
        .at("/result/content/0/text")
        .as_str()
        .ok_or("reports_time answered no text")?;
    let report: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    expected(&report)
}
