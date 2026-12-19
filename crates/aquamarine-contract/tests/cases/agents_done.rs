//! Checks from the proactive agents plan's Done list that span several
//! agents (docs/audit/2026-12-20-agents-done-sweep.md).
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::{Days, Utc};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[case(
    "agents-done/ai-off-rule-passes-run-and-call-no-model",
    ai_off,
)];

/// Runs the workflow and answers its newest run once it ended.
fn run(ws: &Workspace, workflow: &str) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        let first = runs.body.get(0).cloned().unwrap_or(Value::Null);
        if first["status"] != json!("running") && !first.is_null() {
            return Ok(first);
        }
        if std::time::Instant::now() > deadline {
            return Err(format!("{workflow}'s run did not end"));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn tool_workflow(ws: &Workspace, tool: &str, saves: bool) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": tool, "instructions": null, "saves": saves, "tool": tool, "tool_arguments": {} }),
    )
}

/// With AI off and a provider still selected, the rule passes of the Link
/// gardener (exact links), Homes and tags, the Stuck detector, Close-out
/// and Page watchers each do their work, and no request reaches the
/// provider, which answers every model request with a failure.
fn ai_off(env: &Env) -> Outcome {
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};

    let ws = env.workspace()?;
    let port = super::ai::free_port()?;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let listener = super::ai::listen_raw(port, requests.clone(), stop.clone(), |request, _| {
        let fetched = |text: &str| {
            let body =
                format!("<html><head><title>Fair</title></head><body><p>{text}</p></body></html>");
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
        };
        if request.head.starts_with("GET /fair") {
            fetched("The open day is on Saturday.")
        } else {
            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_string()
        }
    })?;
    let result = (|| {
        env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Fails", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"),
                "model": "fails", "selected": true }),
        )?;
        ws.patch("/ai/settings", json!({ "ai_enabled": false }))?
            .ok()?;

        // G16: an exact title.
        ws.create(
            "/pages",
            json!({ "title": "Venue options", "body": "Hall A" }),
        )?;
        let linked = ws.create(
            "/pages",
            json!({ "title": "Spring hackathon", "body": "See Venue options first." }),
        )?;
        // G20: a note with no folder or links after 7 days, beside a folder
        // of notes like it.
        let events = ws.create("/pages", json!({ "title": "Events", "kind": "folder" }))?;
        for (title, body) in [
            (
                "Hackathon venue",
                "Town hall booking, catering for the hackathon, judges table",
            ),
            (
                "Hackathon judges",
                "Judges for the hackathon, catering, prizes",
            ),
        ] {
            ws.create(
                "/pages",
                json!({ "title": title, "parent_id": events, "body": body }),
            )?;
        }
        let homeless = ws.create(
            "/pages",
            json!({ "title": "Hackathon catering", "body": "Catering quotes for the hackathon judges and the venue" }),
        )?;
        env.exec(
            sqlx::query(
                "UPDATE pages SET created_at = created_at - interval '8 days' WHERE id = $1::uuid",
            )
            .bind(&homeless),
        )?;
        // G22: a task moved 3 times.
        let day = |offset: u64| (Utc::now().date_naive() + Days::new(offset)).to_string();
        let moved = ws.create(
            "/tasks",
            json!({ "title": "Venue walkthrough", "due_on": day(1) }),
        )?;
        for offset in [2, 3, 4] {
            ws.patch(&format!("/tasks/{moved}"), json!({ "due_on": day(offset) }))?
                .ok()?;
        }
        // G25: an unfinished task today, the workday over and the member away.
        ws.patch(
            "/me",
            json!({ "preferences": { "timezone": "UTC", "work_start": "00:00", "work_end": "00:00",
                "work_days": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] } }),
        )?
        .ok()?;
        let unfinished = ws.create(
            "/tasks",
            json!({ "title": "Draft contract", "due_on": day(0) }),
        )?;
        env.exec(
            sqlx::query(
                "INSERT INTO member_presence (account_id, user_id, last_seen_at) \
                 VALUES ($1, $2, now() - interval '3 hours')",
            )
            .bind(ws.account_id)
            .bind(ws.user_id),
        )?;
        // G30: a watched page whose text changed since the last check.
        env.exec(
            sqlx::query(
                "INSERT INTO web_watches (account_id, user_id, url, site, last_text, last_hash, created_at) \
                 VALUES ($1, $2, $3, '127.0.0.1', 'The open day is on Friday.', 'before', now())",
            )
            .bind(ws.account_id)
            .bind(ws.user_id)
            .bind(format!("http://127.0.0.1:{port}/fair")),
        )?;
        // Edit etiquette holds an agent's write to a record edited in the
        // last 5 minutes.
        env.exec(
            sqlx::query(
                "UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )?;

        for (tool, saves) in [
            ("notes_garden_links", true),
            ("notes_find_homes", false),
            ("tasks_find_stuck", false),
            ("tasks_close_out", true),
            ("notes_check_watches", true),
        ] {
            let ran = run(&ws, &tool_workflow(&ws, tool, saves)?)?;
            if ran["status"] != json!("done") {
                return Err(format!("{tool} ended as {ran}"));
            }
        }
        let page = ws.get(&format!("/pages/{linked}"))?;
        if !page.body["body"]
            .as_str()
            .is_some_and(|b| b.contains("[[Venue options]]"))
        {
            return Err(format!("the exact title was not linked: {}", page.body));
        }
        let needs = ws.get("/needs")?;
        needs.ok()?;
        let offered_home = needs.body["items"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|item| item["actions"].as_array().cloned().unwrap_or_default())
            .any(|a| a["tool"] == json!("notes_move") && a["arguments"]["id"] == json!(homeless));
        if !offered_home {
            return Err(format!("no folder was offered: {}", needs.body));
        }
        let stuck = ws.get("/stuck_tasks")?;
        if !stuck.body["stuck"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|s| s["task_id"] == json!(moved))
        {
            return Err(format!("the moved task was not flagged: {}", stuck.body));
        }
        ws.get(&format!("/tasks/{unfinished}"))?
            .same("/due_on", json!(day(1)))?;
        let diffs: i64 = env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM pages WHERE account_id = $1 AND body LIKE '%Saturday%' \
                 AND body LIKE '%Friday%'",
            )
            .bind(ws.account_id),
        )?;
        if diffs != 1 {
            return Err(format!("{diffs} notes hold the page's change, not 1"));
        }

        let heads: Vec<String> = requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.head.lines().next().unwrap_or_default().to_string())
            .collect();
        if heads.iter().any(|h| !h.starts_with("GET /fair")) {
            return Err(format!("a request reached the provider: {heads:?}"));
        }
        if heads.is_empty() {
            return Err("the watched page was never read".into());
        }
        Ok(())
    })();
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let _ = listener.join();
    result
}
