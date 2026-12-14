//! /admin and /diagnostics: server stats for the people who run the server,
//! and crash reports from people who agreed to send them.
use aquamarine_contract::{Body, Env, Outcome};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("diagnostics/admin-hidden-from-other-people", admin_hidden),
    case("diagnostics/consent-set-by-the-app-only", consent_app_only),
    case(
        "diagnostics/crash-reports-need-consent",
        reports_need_consent,
    ),
    case("diagnostics/crash-reports-are-scrubbed", reports_scrubbed),
];

fn report(id: Uuid, error_name: &str, message: &str) -> Value {
    json!({
        "id": id.to_string(),
        "error_name": error_name,
        "message": message,
        "frames": [{ "function": "save", "file": "index-3f9a.js", "line": 10, "column": 4 }],
        "screen": "page",
        "breadcrumbs": [{ "method": "PATCH", "path": "/pages/0b1e1c1a-9d0e-4e44-8a51-6c1d5f0f2b11", "status": 500, "ms": 80 }],
        "app_version": "0.1.0",
        "app_commit": "abc1234",
        "platform": "web",
        "os": "Linux",
        "browser": "Firefox 140",
        "pages_sealed": true
    })
}

// The contract server runs without AQUAMARINE_OPERATOR_EMAILS, so nobody
// is an operator there: the routes answer as if they did not exist.
fn admin_hidden(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/admin/stats")?.status(404)?;
    ws.get("/admin/crashes")?.status(404)?;
    let scoped = ws.scoped(&["read:settings"])?;
    env.call(
        "GET",
        "/admin/stats",
        Some(&scoped),
        Some(&ws.account()),
        Body::None,
    )?
    .refused(403, "this token cannot use admin")
}

fn consent_app_only(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.get("/me")?
        .same("/user/diagnostics_consent", Value::Null)?;
    let scoped = ws.scoped(&["write:settings"])?;
    let body = json!({ "diagnostics_consent": "granted" });
    env.call(
        "PATCH",
        "/me",
        Some(&scoped),
        Some(&ws.account()),
        Body::Json(&body),
    )?
    .refused(
        403,
        "only the app itself can change whether crash reports are sent",
    )?;
    ws.patch("/me", json!({ "diagnostics_consent": "maybe" }))?
        .status(422)?;
    ws.patch("/me", body)?.ok()?;
    ws.get("/me")?
        .same("/user/diagnostics_consent", json!("granted"))
}

fn reports_need_consent(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = Uuid::new_v4();
    ws.post(
        "/diagnostics/crash_reports",
        report(id, "TypeError", "x is undefined"),
    )?
    .refused(403, "crash reports are off for this person")?;
    ws.patch("/me", json!({ "diagnostics_consent": "declined" }))?
        .ok()?;
    ws.post(
        "/diagnostics/crash_reports",
        report(id, "TypeError", "x is undefined"),
    )?
    .refused(403, "crash reports are off for this person")?;
    let kept: i64 = env
        .scalar(sqlx::query_scalar("SELECT count(*) FROM crash_reports WHERE id = $1").bind(id))?;
    if kept != 0 {
        return Err(format!("a refused report was stored: {kept}"));
    }
    Ok(())
}

// Text planted in a message, a path and a file name never reaches the
// table, and nothing in the table points back at the person.
fn reports_scrubbed(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch("/me", json!({ "diagnostics_consent": "granted" }))?
        .ok()?;
    let planted = "Diary of Sam Example";
    let mut sent = report(
        Uuid::new_v4(),
        "Error",
        &format!("could not save \"{planted}\""),
    );
    sent["frames"][0]["file"] = json!(format!("/home/sam/{planted}.md"));
    ws.post("/diagnostics/crash_reports", sent.clone())?
        .status(204)?;
    let engine = Uuid::new_v4();
    ws.post(
        "/diagnostics/crash_reports",
        report(
            engine,
            "TypeError",
            &format!("\"{planted}\" is not a function"),
        ),
    )?
    .status(204)?;

    let stored: Value = env.scalar(
        sqlx::query_scalar("SELECT to_jsonb(r) FROM crash_reports r WHERE id = ANY($1)").bind(
            vec![
                Uuid::parse_str(sent["id"].as_str().unwrap_or_default())
                    .map_err(|e| e.to_string())?,
            ],
        ),
    )?;
    if stored["message"] != Value::Null || stored["frames"][0]["file"] != json!("?") {
        return Err(format!(
            "a report that is not an engine error kept its message or file: {stored}"
        ));
    }
    let breadcrumb = stored["breadcrumbs"][0]["path"]
        .as_str()
        .unwrap_or_default();
    if breadcrumb != "/pages/:id" {
        return Err(format!("a breadcrumb kept its record id: {breadcrumb}"));
    }
    let text: String = env.scalar(
        sqlx::query_scalar("SELECT coalesce(string_agg(to_jsonb(r)::text, ' '), '') FROM crash_reports r WHERE id = $1").bind(engine),
    )?;
    if text.contains(planted) || text.contains(&ws.user_id.to_string()) || text.contains(&ws.email)
    {
        return Err(format!(
            "an engine error kept planted or personal text: {text}"
        ));
    }
    if !text.contains("is not a function") {
        return Err(format!("an engine error lost its message: {text}"));
    }
    Ok(())
}
