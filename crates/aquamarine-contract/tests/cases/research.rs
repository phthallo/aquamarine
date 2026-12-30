//! The research agents (WP 7.6): watched pages, discarded and drafted
//! questions, and the weekly reading digest.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("research/watches", watches),
    case("research/draft-answer-and-discard", questions),
    case("research/reading-digest", digest),
    case("research/kickoff-once", kickoff_once),
];

/// Kickoff's `tag {added: true}` condition starts a run when a note is made
/// with the tag or the tag is added, and not on a later edit that adds no
/// tag. A project made in the app starts one too, once with its note's tag,
/// and a project from an import starts none.
fn kickoff_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Kickoff", "instructions": null, "level": "ask", "tool": "tasks_create",
            "tool_arguments": { "title": "First step" },
            "starts": [
                { "kind": "change", "on_record": "Page", "on_action": "created" },
                { "kind": "change", "on_record": "Page", "on_action": "updated" },
                { "kind": "change", "on_record": "Project", "on_action": "created" },
            ],
            "conditions": { "match": "all",
                "items": [{ "kind": "tag", "tag": "project", "added": true }] } }),
    )?;
    let runs = |want: usize, when: &str| -> Outcome {
        super::run_job(env, "WorkflowsDueJob", json!({}))?;
        let found = ws
            .get(&format!("/workflows/{workflow}/runs"))?
            .body
            .as_array()
            .map_or(0, Vec::len);
        if found != want {
            return Err(format!("{when}: the workflow has {found} runs, not {want}"));
        }
        env.exec(
            sqlx::query(
                "UPDATE ai_runs SET created_at = created_at - interval '6 minutes' \
                 WHERE workflow_id = $1",
            )
            .bind(uuid::Uuid::parse_str(&workflow).map_err(|e| e.to_string())?),
        )?;
        Ok(())
    };
    runs(0, "before any note")?;
    let plans = ws.create(
        "/pages",
        json!({ "title": "Shed", "body": "Build a shed #project" }),
    )?;
    runs(1, "after a note made with the tag")?;
    ws.patch(
        &format!("/pages/{plans}"),
        json!({ "body": "Build a shed #project\n\nTimber first." }),
    )?
    .ok()?;
    runs(1, "after an edit that adds no tag")?;
    let garden = ws.create("/pages", json!({ "title": "Garden", "body": "Beds" }))?;
    runs(1, "after a note made without the tag")?;
    ws.patch(
        &format!("/pages/{garden}"),
        json!({ "body": "Beds #project" }),
    )?
    .ok()?;
    runs(2, "after the tag was added")?;
    ws.create("/projects", json!({ "name": "Garden", "page_id": garden }))?;
    runs(2, "after a project was made for the tagged note")?;
    let trip = ws.create("/pages", json!({ "title": "Trip", "body": "Lisbon" }))?;
    ws.create("/projects", json!({ "name": "Trip", "page_id": trip }))?;
    runs(3, "after a project was made")?;
    ws.patch(
        &format!("/pages/{trip}"),
        json!({ "body": "Lisbon #project" }),
    )?
    .ok()?;
    runs(3, "after the project's note was tagged")?;
    ws.create("/projects", json!({ "name": "Moved", "imported": true }))?;
    runs(3, "after an import made a project")
}

/// A member watches https pages only, each once, read at most every 6
/// hours, and at most 50 of them.
fn watches(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let made = ws.post(
        "/web/watches",
        json!({ "url": "https://www.example.com/changelog" }),
    )?;
    made.status(201)?;
    made.same("/site", json!("example.com"))?;
    made.same("/every_hours", json!(24))?;
    made.same("/failing", json!(false))?;
    let id = made.body["id"].as_str().unwrap_or_default().to_string();
    ws.post(
        "/web/watches",
        json!({ "url": "https://www.example.com/changelog" }),
    )?
    .status(200)?;
    ws.post("/web/watches", json!({ "url": "http://example.com/" }))?
        .status(422)?;
    ws.post(
        "/web/watches",
        json!({ "url": "https://example.com/a", "every_hours": 2 }),
    )?
    .status(422)?;
    ws.get("/web/watches")?
        .same("/0/url", json!("https://www.example.com/changelog"))?;

    env.exec(
        sqlx::query(
            "INSERT INTO web_watches (account_id, user_id, url, site, created_at) \
             SELECT $1, $2, 'https://example.org/' || n, 'example.org', now() \
             FROM generate_series(1, 49) n",
        )
        .bind(ws.account_id)
        .bind(ws.user_id),
    )?;
    let full = ws.post("/web/watches", json!({ "url": "https://example.net/" }))?;
    full.status(422)?;
    full.same("/error", json!("You can watch at most 50 pages"))?;

    ws.delete(&format!("/web/watches/{id}"))?.status(204)?;
    ws.delete(&format!("/web/watches/{id}"))?.status(404)?;
    ws.post("/web/watches", json!({ "url": "https://example.net/" }))?
        .status(201)?;
    Ok(())
}

fn hash(question: &str) -> String {
    Sha256::digest(question.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn age_edits(env: &Env, ws: &Workspace) -> Outcome {
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    Ok(())
}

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
            return Err("the workflow's run did not end".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn body(ws: &Workspace, note: &str) -> Result<String, String> {
    let page = ws.get(&format!("/pages/{note}"))?;
    page.ok()?;
    Ok(page.body["body"].as_str().unwrap_or_default().to_string())
}

/// A draft answer goes under its question as a draft callout whose text
/// cannot link or tag, and its question is kept as drafted. Discarding
/// keeps a question as discarded; a hash that is not 16 hex digits is
/// refused.
fn questions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Garden", "body": "Beds\n? when do tomatoes ripen\nMore" }),
    )?;
    age_edits(env, &ws)?;
    let q = hash("? when do tomatoes ripen");
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Answer", "instructions": null, "level": "auto", "tool": "notes_draft_answer",
            "tool_arguments": { "page_id": note, "hash": q,
                "answer": "Late summer [[Sneaky]]\nAbout 60 days #tag", "sources": ["https://example.com/t"] } }),
    )?;
    run(&ws, &workflow)?;
    let text = body(&ws, &note)?;
    let want = format!(
        "Beds\n? when do tomatoes ripen\n\n> [!draft|q-{q}] Late summer \\[\\[Sneaky\\]\\]\n> About 60 days \\#tag\n>\n> Sources: <https://example.com/t>\n\nMore"
    );
    if text != want {
        return Err(format!("the note reads {text:?}"));
    }
    let status: String = env.scalar(
        sqlx::query_scalar(
            "SELECT status FROM agent_questions WHERE account_id = $1 AND hash = $2",
        )
        .bind(ws.account_id)
        .bind(&q),
    )?;
    if status != "drafted" {
        return Err(format!("the question is {status}"));
    }

    ws.post(
        "/agent_questions/discard",
        json!({ "page_id": note, "hash": q }),
    )?
    .status(204)?;
    let status: String = env.scalar(
        sqlx::query_scalar(
            "SELECT status FROM agent_questions WHERE account_id = $1 AND hash = $2",
        )
        .bind(ws.account_id)
        .bind(&q),
    )?;
    if status != "discarded" {
        return Err(format!("the discarded question is {status}"));
    }
    ws.post(
        "/agent_questions/discard",
        json!({ "page_id": note, "hash": "nope" }),
    )?
    .status(422)?;
    ws.post(
        "/agent_questions/discard",
        json!({ "page_id": uuid::Uuid::new_v4().to_string(), "hash": q }),
    )?
    .status(404)?;
    Ok(())
}

/// The digest lists the week's clips under the project each names, then
/// the rest, in "Reading digests"; a clip older than a week is left out.
fn digest(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create("/projects", json!({ "name": "Garden" }))?;
    let folder = ws.create("/pages", json!({ "title": "Saved", "kind": "folder" }))?;
    ws.create(
        "/pages",
        json!({ "title": "Tomato care", "parent_id": folder, "body": "Water the garden beds." }),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Rust news", "parent_id": folder, "body": "A release." }),
    )?;
    let old = ws.create(
        "/pages",
        json!({ "title": "Old clip", "parent_id": folder, "body": "garden" }),
    )?;
    env.exec(
        sqlx::query("UPDATE pages SET created_at = created_at - interval '8 days' WHERE id = $1")
            .bind(uuid::Uuid::parse_str(&old).map_err(|e| e.to_string())?),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Digest", "instructions": null, "level": "auto", "tool": "notes_reading_digest",
            "tool_arguments": {} }),
    )?;
    let ran = run(&ws, &workflow)?;
    let note: String = env
        .scalar(
            sqlx::query_scalar(
                "SELECT c.id::text FROM pages c JOIN pages f ON f.id = c.parent_id \
             WHERE c.account_id = $1 AND f.title = 'Reading digests' AND c.title LIKE 'Week of %'",
            )
            .bind(ws.account_id),
        )
        .map_err(|e| format!("{e}; the run was {ran}"))?;
    let text = body(&ws, &note)?;
    let want = "## Garden\n\n- [[Tomato care]]\n\n## Other reading\n\n- [[Rust news]]\n";
    if text != want {
        return Err(format!("the digest reads {text:?}"));
    }
    Ok(())
}
