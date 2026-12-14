//! /admin and /diagnostics: server stats for the people who run the server,
//! and crash reports from people who agreed to send them.
use aquamarine_contract::{Body, Env, Outcome};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("diagnostics/admin-hidden-from-other-people", admin_hidden),
    case("diagnostics/consent-set-by-the-app-only", consent_app_only),
    case(
        "diagnostics/crash-reports-need-consent",
        reports_need_consent,
    ),
    case("diagnostics/crash-reports-are-scrubbed", reports_scrubbed),
    case(
        "diagnostics/crash-reports-have-no-user-columns",
        no_user_columns,
    ),
    case(
        "diagnostics/only-the-app-counts-as-activity",
        only_app_activity,
    ),
    case(
        "diagnostics/stats-job-keeps-one-row-a-day-and-prunes",
        stats_job,
    ),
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

// Nothing in a stored crash report can be joined back to a person: no
// column names one, and no key points at another table.
fn no_user_columns(env: &Env) -> Outcome {
    let columns: Vec<String> = env.scalar(sqlx::query_scalar(
        "SELECT coalesce(array_agg(column_name::text), '{}') FROM information_schema.columns \
         WHERE table_schema = current_schema() AND table_name = 'crash_reports'",
    ))?;
    if !columns.iter().any(|c| c == "fingerprint") {
        return Err(format!("crash_reports was not found: {columns:?}"));
    }
    let personal = [
        "user",
        "identity",
        "account",
        "workspace",
        "email",
        "session",
        "token",
        "address",
        "ip",
    ];
    let named: Vec<&String> = columns
        .iter()
        .filter(|c| c.split('_').any(|word| personal.contains(&word)))
        .collect();
    if !named.is_empty() {
        return Err(format!(
            "crash_reports has a column that names a person: {named:?}"
        ));
    }
    let keys: i64 = env.scalar(sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.table_constraints \
         WHERE table_schema = current_schema() AND table_name = 'crash_reports' \
         AND constraint_type = 'FOREIGN KEY'",
    ))?;
    if keys != 0 {
        return Err(format!("crash_reports has {keys} foreign keys"));
    }
    Ok(())
}

fn activity_rows(env: &Env, user: Uuid) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM activity_days WHERE user_id = $1").bind(user),
    )
}

// Extensions, key tokens and scoped tokens call on their own, so their
// requests never mark a person active; the app's own session does.
fn only_app_activity(env: &Env) -> Outcome {
    let extension = env.workspace()?;
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())[..36].to_string();
    env.exec(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, name, scopes, extension_id, account_id, interactive, created_at, updated_at) VALUES ($1, $2, 'extension', 'People', $3, 'people', $4, true, now(), now())")
            .bind(extension.identity_id)
            .bind(aquamarine_contract::token_digest(&token))
            .bind(vec!["read:tasks".to_string()])
            .bind(extension.account_id),
    )?;
    env.call(
        "GET",
        "/tasks",
        Some(&token),
        Some(&extension.account()),
        Body::None,
    )?
    .ok()?;

    let keyed = env.workspace()?;
    let secret = Uuid::new_v4().as_bytes().repeat(2);
    let digest: String = Sha256::digest(&secret)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let id = env.insert(
        sqlx::query("INSERT INTO sessions (identity_id, token, kind, account_id, secret_digest, interactive, expires_at, created_at, updated_at) VALUES ($1, $2, 'device', $3, $4, true, now() + interval '30 days', now(), now()) RETURNING id")
            .bind(keyed.identity_id)
            .bind(Uuid::new_v4().simple().to_string())
            .bind(keyed.account_id)
            .bind(digest),
    )?;
    let token = format!("aqm_{id}.{}", URL_SAFE_NO_PAD.encode(&secret));
    env.call(
        "GET",
        "/pages",
        Some(&token),
        Some(&keyed.account()),
        Body::None,
    )?
    .ok()?;

    let scoped = env.workspace()?;
    let token = scoped.scoped(&["read:tasks"])?;
    env.call(
        "GET",
        "/tasks",
        Some(&token),
        Some(&scoped.account()),
        Body::None,
    )?
    .ok()?;

    for (who, ws) in [
        ("an extension", &extension),
        ("a key token", &keyed),
        ("a scoped token", &scoped),
    ] {
        let rows = activity_rows(env, ws.user_id)?;
        if rows != 0 {
            return Err(format!(
                "a request from {who} marked the person active: {rows} rows"
            ));
        }
    }
    scoped.get("/tasks")?.ok()?;
    let rows = activity_rows(env, scoped.user_id)?;
    if rows != 1 {
        return Err(format!(
            "a request from the app wrote {rows} activity rows, not 1"
        ));
    }
    Ok(())
}

// Running the nightly job twice leaves one row per day, and it deletes
// activity older than 35 days and crash reports older than 90.
fn stats_job(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for (days, platform) in [(36, "web"), (34, "web")] {
        env.exec(
            sqlx::query("INSERT INTO activity_days (user_id, day, platform) VALUES ($1, (now() AT TIME ZONE 'UTC')::date - $2, $3)")
                .bind(ws.user_id)
                .bind(days)
                .bind(platform),
        )?;
    }
    let (old, kept) = (Uuid::new_v4(), Uuid::new_v4());
    for (id, days) in [(old, 91), (kept, 89)] {
        env.exec(
            sqlx::query("INSERT INTO crash_reports (id, fingerprint, error_name, screen, app_version, app_commit, platform, os, pages_sealed, received_hour) VALUES ($1, 'contract', 'TypeError', 'page', '0.1.0', 'abc1234', 'web', 'Linux', false, date_trunc('hour', now() AT TIME ZONE 'UTC') - make_interval(days => $2))")
                .bind(id)
                .bind(days),
        )?;
    }

    run_job(env, "InstanceStatsJob", json!({}))?;
    run_job(env, "InstanceStatsJob", json!({}))?;

    let rows: i64 = env.scalar(sqlx::query_scalar(
        "SELECT count(*) FROM instance_daily_stats WHERE day = (now() AT TIME ZONE 'UTC')::date",
    ))?;
    if rows != 1 {
        return Err(format!("two runs left {rows} rows for today, not 1"));
    }
    let days: Vec<i32> = env.scalar(
        sqlx::query_scalar(
            "SELECT coalesce(array_agg((now() AT TIME ZONE 'UTC')::date - day ORDER BY day), '{}') \
             FROM activity_days WHERE user_id = $1",
        )
        .bind(ws.user_id),
    )?;
    if days != [34] {
        return Err(format!(
            "activity left after pruning, in days ago: {days:?}, not [34]"
        ));
    }
    let reports: Vec<Uuid> = env.scalar(
        sqlx::query_scalar(
            "SELECT coalesce(array_agg(id), '{}') FROM crash_reports WHERE id = ANY($1)",
        )
        .bind(vec![old, kept]),
    )?;
    if reports != [kept] {
        return Err(format!(
            "crash reports left after pruning: {reports:?}, not only the 89-day-old one"
        ));
    }
    Ok(())
}
