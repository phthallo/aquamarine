//! The notes agents' rule passes (`routes/ai/rule_passes.rs`), run as a
//! workflow's one tool with no model: the link gardener, the line check
//! and template spotting.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::{Case, case};

pub const CASES: &[Case] = &[
    case(
        "notes-agents/exact-links-save-and-near-ones-wait-in-the-margin",
        garden,
    ),
    case(
        "notes-agents/a-newer-linked-note-settles-a-tbd-line",
        settled,
    ),
    case(
        "notes-agents/three-notes-with-one-structure-offer-a-template",
        template,
    ),
];

/// Makes edits older than edit etiquette's 5 minutes, so a write saves.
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

fn workflow(ws: &Workspace, tool: &str, saves: bool) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": tool, "instructions": null, "saves": saves, "tool": tool, "tool_arguments": {} }),
    )
}

/// Runs the workflow and answers its newest run once it ended.
fn run(ws: &Workspace, workflow: &str, count: usize) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        let runs = runs.body.as_array().cloned().unwrap_or_default();
        if runs.len() == count && runs[0]["status"] != json!("running") {
            return Ok(runs[0].clone());
        }
        if std::time::Instant::now() > deadline {
            return Err(format!(
                "the workflow has {} runs, not {count}: {runs:?}",
                runs.len()
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn body(ws: &Workspace, note: &str) -> Result<String, String> {
    let page = ws.get(&format!("/pages/{note}"))?;
    page.ok()?;
    Ok(page.body["body"].as_str().unwrap_or_default().to_string())
}

fn marks(ws: &Workspace, note: &str) -> Result<Vec<Value>, String> {
    let marks = ws.get(&format!("/records/page/{note}/marks"))?;
    marks.ok()?;
    Ok(marks.body["marks"].as_array().cloned().unwrap_or_default())
}

fn waiting_in_needs(ws: &Workspace) -> Result<Vec<Value>, String> {
    let needs = ws.get("/needs")?;
    needs.ok()?;
    Ok(needs.body["items"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| item["actions"].as_array().cloned().unwrap_or_default())
        .collect())
}

fn decide(ws: &Workspace, id: &str, decision: &str) -> Outcome {
    ws.post(
        "/ai/actions/batch",
        json!({ "ids": [id], "decision": decision }),
    )?
    .ok()?;
    Ok(())
}

/// An exact, unique title becomes a link at once. A near one ("caterng")
/// waits as a suggestion mark with its reason, never in Needs you, and is
/// not proposed again after the member ignores it.
fn garden(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/pages",
        json!({ "title": "Venue options", "body": "Hall A" }),
    )?;
    ws.create("/pages", json!({ "title": "Catering", "body": "Quotes" }))?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon",
            "body": "See Venue options first.\n\n`Venue options` in code\n\nCaterng is booked." }),
    )?;
    age_edits(env, &ws)?;
    let gardener = workflow(&ws, "notes_garden_links", true)?;
    let first = run(&ws, &gardener, 1)?;
    let text = body(&ws, &note)?;
    if !text.contains("See [[Venue options]] first.") || !text.contains("`Venue options` in code") {
        return Err(format!(
            "the exact title was not linked once, outside code: {text:?} {first}"
        ));
    }
    if text.contains("[[Catering") {
        return Err(format!("the near title was saved without asking: {text:?}"));
    }
    let shown = marks(&ws, &note)?;
    let suggestion = shown
        .iter()
        .find(|m| m["kind"] == json!("suggestion"))
        .ok_or_else(|| format!("no suggestion mark: {shown:?}"))?;
    if suggestion["tool"] != json!("notes_replace_line")
        || suggestion["arguments"]["link"] != json!("Catering")
        || suggestion["arguments"]["text"] != json!("[[Catering|Caterng]] is booked.")
        || suggestion["arguments"]["reason"] != json!("Close to “Catering”")
    {
        return Err(format!("the suggestion is not the near link: {suggestion}"));
    }
    let id = suggestion["id"].as_str().unwrap_or_default().to_string();
    if waiting_in_needs(&ws)?.iter().any(|a| a["id"] == json!(id)) {
        return Err("a margin suggestion is in Needs you".into());
    }
    decide(&ws, &id, "skip")?;
    // A change to the note starts another pass; the ignored link stays out.
    ws.put(
        &format!("/pages/{note}"),
        json!({ "body": format!("{}\n\nMore.", body(&ws, &note)?) }),
    )?
    .ok()?;
    age_edits(env, &ws)?;
    let second = run(&ws, &gardener, 2)?;
    if second["reply"] != json!("Nothing to change.") {
        return Err(format!("the second pass proposed again: {second}"));
    }
    Ok(())
}

/// "Venue: TBD" in a note that links to a newer note saying "Venue
/// confirmed: Town Hall" gets a margin suggestion with Update line's text;
/// accepting it rewrites only that line.
fn settled(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let plan = ws.create(
        "/pages",
        json!({ "title": "Spring hackathon", "body": "See [[Venue confirmed]].\n\nVenue: TBD" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET updated_at = updated_at - interval '1 day' WHERE id = $1::uuid",
        )
        .bind(&plan),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Venue confirmed", "body": "Venue confirmed: Town Hall." }),
    )?;
    age_edits(env, &ws)?;
    let check = workflow(&ws, "notes_check_lines", false)?;
    let done = run(&ws, &check, 1)?;
    let shown = marks(&ws, &plan)?;
    let line = shown
        .iter()
        .find(|m| m["kind"] == json!("suggestion"))
        .ok_or_else(|| format!("no suggestion: {done} {shown:?}"))?;
    if line["arguments"]["line"] != json!("Venue: TBD")
        || line["arguments"]["text"] != json!("Venue: Town Hall")
        || !line["arguments"]["reason"]
            .as_str()
            .is_some_and(|r| r.starts_with("Newer: Venue confirmed ("))
    {
        return Err(format!("the suggestion does not settle the line: {line}"));
    }
    decide(&ws, line["id"].as_str().unwrap_or_default(), "accept")?;
    let text = body(&ws, &plan)?;
    if text != "See [[Venue confirmed]].\n\nVenue: Town Hall" {
        return Err(format!("the line was not updated alone: {text:?}"));
    }
    Ok(())
}

/// Three notes with the same headings, their dates aside, get one template
/// offer in Needs you; a fourth pass offers nothing more.
fn template(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    for day in ["12 Dec", "19 Dec", "26 Dec"] {
        ws.create(
            "/pages",
            json!({ "title": format!("Standup {day}"),
                "body": format!("# Standup {day}\n## Done\n- x\n## Next\n## Blockers") }),
        )?;
    }
    let spotting = workflow(&ws, "notes_spot_templates", false)?;
    run(&ws, &spotting, 1)?;
    let waiting = waiting_in_needs(&ws)?;
    let offer = waiting
        .iter()
        .find(|a| a["tool"] == json!("notes_create"))
        .ok_or_else(|| format!("no template offer: {waiting:?}"))?;
    let args = &offer["arguments"];
    if args["template"] != json!(true)
        || args["title"] != json!("Standup template")
        || args["body"] != json!("# Standup {{date}}\n\n## Done\n\n## Next\n\n## Blockers\n")
    {
        return Err(format!("the offer is not the template: {offer}"));
    }
    let again = run(&ws, &spotting, 2)?;
    if again["reply"] != json!("Nothing to change.") {
        return Err(format!("the template was offered twice: {again}"));
    }
    Ok(())
}
