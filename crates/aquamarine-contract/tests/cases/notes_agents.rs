//! The notes agents' rule passes (`routes/ai/rule_passes.rs`), run as a
//! workflow's one tool with no model: the link gardener, the line check
//! and template spotting, and the merge finder and homes and tags with the
//! merges they propose.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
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
    case(
        "notes-agents/a-note-inside-another-merges-and-undo-restores-every-note",
        merge_notes,
    ),
    case(
        "notes-agents/tasks-with-one-title-merge-and-undo-brings-the-deleted-task-back",
        merge_tasks,
    ),
    case(
        "notes-agents/opposite-merges-lock-records-in-one-order",
        merge_lock_order,
    ),
    case(
        "notes-agents/a-note-another-member-just-edited-is-not-merged",
        merge_held_for_member,
    ),
    case(
        "notes-agents/a-homeless-note-gets-a-folder-and-links",
        homes,
    ),
    case(
        "notes-agents/near-duplicate-tags-merge-and-undo-splits-them-again",
        merge_tags,
    ),
];

fn undo(ws: &Workspace, action: &str) -> Outcome {
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()
}

fn waiting_with(ws: &Workspace, tool: &str) -> Result<Vec<Value>, String> {
    Ok(waiting_in_needs(ws)?
        .into_iter()
        .filter(|a| a["tool"] == json!(tool))
        .collect())
}

/// Forty-odd words, so that a note holding them is mostly this.
const HALL: &str = "Book the town hall for the spring hackathon in March and ask the council \
    about parking for the visitors who drive in from out of town on the day, and check that the \
    hall has enough tables, chairs, power points and wifi for two hundred people working late";
/// What the plan holds besides [`HALL`], so that it is not inside the
/// booking.
const PIZZA: &str = "Order pizza for forty people, and drinks and snacks from the corner shop \
    before six on the night, with a few vegan boxes.";

/// "Hall booking" is mostly inside "Hackathon plan", which stays though it
/// is newer. Accepting moves the one line it lacks, points the link in
/// "Budget" at the plan and archives the booking; Undo puts all three
/// back, and the pair is not proposed again.
fn merge_notes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let booking = ws.create(
        "/pages",
        json!({ "title": "Hall booking", "body": format!("{HALL}.\n\nCall the council on Monday.") }),
    )?;
    let plan = ws.create(
        "/pages",
        json!({ "title": "Hackathon plan", "body": format!("# Plan\n\n{HALL}.\n\n{PIZZA}") }),
    )?;
    let budget = ws.create(
        "/pages",
        json!({ "title": "Budget", "body": "Hall costs: see [[Hall booking|the booking]]." }),
    )?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", false)?;
    let done = run(&ws, &finder, 1)?;
    let offers = waiting_with(&ws, "notes_merge")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one merge offer: {done} {offers:?}"));
    };
    if offer["arguments"] != json!({ "id": plan, "from": booking }) {
        return Err(format!("the plan does not survive: {offer}"));
    }
    let before = (body(&ws, &plan)?, body(&ws, &budget)?);
    decide(&ws, offer["id"].as_str().unwrap_or_default(), "accept")?;
    let merged = body(&ws, &plan)?;
    if merged != format!("# Plan\n\n{HALL}.\n\n{PIZZA}\n\nCall the council on Monday.\n") {
        return Err(format!(
            "the booking's new line did not move alone: {merged:?}"
        ));
    }
    let linked = body(&ws, &budget)?;
    if linked != "Hall costs: see [[Hackathon plan|the booking]]." {
        return Err(format!("the link was not rewritten: {linked:?}"));
    }
    let gone = ws.get(&format!("/pages/{booking}"))?;
    if gone.body["archived_at"].is_null() {
        return Err(format!("the booking was not archived: {}", gone.body));
    }
    undo(&ws, offer["id"].as_str().unwrap_or_default())?;
    if (body(&ws, &plan)?, body(&ws, &budget)?) != before {
        return Err("undo did not put both notes back".into());
    }
    let back = ws.get(&format!("/pages/{booking}"))?;
    if !back.body["archived_at"].is_null() {
        return Err(format!(
            "undo did not bring the booking back: {}",
            back.body
        ));
    }
    let again = run(&ws, &finder, 2)?;
    if again["reply"] != json!("Nothing to change.") {
        return Err(format!("the pair was proposed again: {again}"));
    }
    Ok(())
}

/// "Book venue" and "book venue." are one task: the older stays and takes
/// the newer one's notes, tag and subtask, and the newer one is deleted.
/// Undo brings it back with its id, tag and subtask, and lists its unread
/// reminder again, without an alert since its start has passed.
fn merge_tasks(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let started = (chrono::Utc::now() - chrono::Duration::minutes(20))
        .format("%Y-%m-%dT%H:%M:00Z")
        .to_string();
    // Whether each reminder in the list is quiet.
    let reminded = |step: &str, want: &[bool]| -> Outcome {
        super::run_job(env, "RemindersDueJob", json!({}))?;
        let list = ws.get("/notifications")?;
        let got: Vec<bool> = list
            .body
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| n["kind"] == json!("task_reminder"))
            .map(|n| n["data"]["quiet"] == json!(true))
            .collect();
        if got != want {
            return Err(format!("{step}: reminders {got:?}, not {want:?}"));
        }
        Ok(())
    };
    let older = ws.create(
        "/tasks",
        json!({ "title": "Book venue", "notes": "Town hall" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE tasks SET created_at = created_at - interval '2 days' WHERE id = $1::uuid",
        )
        .bind(&older),
    )?;
    let newer = ws.create(
        "/tasks",
        json!({ "title": "book venue.", "notes": "Ask about parking", "tags": ["errands"],
            "scheduled_at": started, "reminder_minutes": 30 }),
    )?;
    let child = ws.create(
        "/tasks",
        json!({ "title": "Call the hall", "parent_id": newer }),
    )?;
    reminded("sent", &[false])?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", false)?;
    let done = run(&ws, &finder, 1)?;
    let offers = waiting_with(&ws, "tasks_merge")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one task merge: {done} {offers:?}"));
    };
    if offer["arguments"] != json!({ "id": older, "from": newer }) {
        return Err(format!("the older task does not survive: {offer}"));
    }
    let id = offer["id"].as_str().unwrap_or_default().to_string();
    decide(&ws, &id, "accept")?;
    let kept = ws.get(&format!("/tasks/{older}"))?;
    kept.ok()?;
    if kept.body["notes"] != json!("Town hall\n\nAsk about parking")
        || kept.body["tags"] != json!(["errands"])
    {
        return Err(format!(
            "the survivor did not take notes and tag: {}",
            kept.body
        ));
    }
    ws.get(&format!("/tasks/{newer}"))?.status(404)?;
    ws.get(&format!("/tasks/{child}"))?
        .same("/parent_id", json!(older))?;
    reminded("merged", &[])?;
    // A merge accepted before `tasks` had this column stored a row without it.
    let stripped = env.exec(
        sqlx::query(
            "UPDATE ai_actions SET undo = undo #- '{steps,-1,row,reminded_for}' \
             WHERE id = $1::uuid AND undo #> '{steps,-1,row,reminded_for}' IS NOT NULL",
        )
        .bind(&id),
    )?;
    if stripped != 1 {
        return Err("the stored task has no reminded_for".into());
    }
    undo(&ws, &id)?;
    reminded("undone", &[true])?;
    let back = ws.get(&format!("/tasks/{newer}"))?;
    back.ok()?;
    back.same("/title", json!("book venue."))?;
    back.same("/tags", json!(["errands"]))?;
    ws.get(&format!("/tasks/{child}"))?
        .same("/parent_id", json!(newer))?;
    let kept = ws.get(&format!("/tasks/{older}"))?;
    kept.same("/notes", json!("Town hall"))?;
    kept.same("/tags", json!([]))?;
    Ok(())
}

/// A merge that waits for the record with the lower id holds nothing on the
/// other, whichever of the two it keeps, so that the opposite merge can't
/// wait for it in turn.
fn merge_lock_order(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (_, run) = super::ai::conversation(&ws)?;
    for (table, tool) in [("pages", "notes_merge"), ("tasks", "tasks_merge")] {
        let mut ids = [
            ws.create(&format!("/{table}"), json!({ "title": "Book venue" }))?,
            ws.create(&format!("/{table}"), json!({ "title": "Book the venue" }))?,
        ];
        ids.sort();
        let [low, high] = ids;
        let merge = super::ai::proposed(&ws, run, tool, json!({ "id": high, "from": low }))?;
        let lock_other =
            format!("SELECT 1 FROM {table} WHERE id <> $1 AND id = '{high}' FOR UPDATE NOWAIT");
        super::meanwhile(env, table, &low, &lock_other, || {
            ws.post(&format!("/ai/actions/{merge}/apply"), json!({}))
        })
        .map_err(|e| format!("{tool}: {e}"))?
        .ok()?;
    }
    Ok(())
}

/// A note another member edited in the last day is theirs to tidy: no
/// merge is proposed for it until the day is over.
fn merge_held_for_member(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.create(
        "/pages",
        json!({ "title": "Venue options", "body": "Town hall" }),
    )?;
    let theirs = ws.create(
        "/pages",
        json!({ "title": "venue options", "body": "Library" }),
    )?;
    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    env.call(
        "PUT",
        &format!("/pages/{theirs}"),
        Some(&token),
        Some(&ws.account()),
        Body::Json(&json!({ "body": "Library, 80 people" })),
    )?
    .ok()?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_merges", false)?;
    let held = run(&ws, &finder, 1)?;
    if held["reply"] != json!("Nothing to change.") {
        return Err(format!("a note Lee just edited was merged: {held}"));
    }
    // A day on, and the notes changed since the last run.
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '2 days' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query("UPDATE pages SET updated_at = now() WHERE account_id = $1")
            .bind(ws.account_id),
    )?;
    let later = run(&ws, &finder, 2)?;
    if waiting_with(&ws, "notes_merge")?.len() != 1 {
        return Err(format!("the pair was not proposed after the day: {later}"));
    }
    Ok(())
}

/// A week-old note at the top level with no links or tags gets the
/// folder its closest notes share and links to them. A sealed note is
/// skipped and counted.
fn homes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let events = ws.create("/pages", json!({ "title": "Events", "kind": "folder" }))?;
    ws.create(
        "/pages",
        json!({ "title": "Hackathon venue", "parent_id": events,
            "body": "Town hall booking, catering for the hackathon, judges table" }),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Hackathon judges", "parent_id": events,
            "body": "Judges for the hackathon, catering, prizes" }),
    )?;
    let lost = ws.create(
        "/pages",
        json!({ "title": "Hackathon catering", "body": "Catering quotes for the hackathon judges and the venue" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET created_at = created_at - interval '8 days' WHERE id = $1::uuid",
        )
        .bind(&lost),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO pages (account_id, title, body, ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, '', '', 'sealed', 1, now(), now())",
        )
        .bind(ws.account_id),
    )?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_homes", false)?;
    let done = run(&ws, &finder, 1)?;
    if !done["reply"]
        .as_str()
        .is_some_and(|r| r.ends_with("1 encrypted notes skipped."))
    {
        return Err(format!("the sealed note was not counted: {done}"));
    }
    let moves = waiting_with(&ws, "notes_move")?;
    let [moved] = moves.as_slice() else {
        return Err(format!("not one folder offer: {done} {moves:?}"));
    };
    if moved["arguments"] != json!({ "id": lost, "parent_id": events }) {
        return Err(format!("not the Events folder: {moved}"));
    }
    let links = waiting_with(&ws, "notes_append")?;
    let [link] = links.as_slice() else {
        return Err(format!("not one links offer: {links:?}"));
    };
    let text = link["arguments"]["text"].as_str().unwrap_or_default();
    if link["arguments"]["id"] != json!(lost)
        || !text.starts_with("Related: [[")
        || !text.contains("[[Hackathon venue]]")
    {
        return Err(format!("not links to its closest notes: {link}"));
    }
    Ok(())
}

/// "#meeting" and "#meetings" are one tag: the more used one stays. The
/// merge retags note text and records; Undo makes "meeting" again with its
/// records and text.
fn merge_tags(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Standup", "body": "Notes #meeting" }),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Retro", "body": "Went well #meetings" }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Book room", "tags": ["meetings"] }),
    )?;
    age_edits(env, &ws)?;
    let finder = workflow(&ws, "notes_find_homes", false)?;
    let done = run(&ws, &finder, 1)?;
    let offers = waiting_with(&ws, "tags_merge")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one tag merge: {done} {offers:?}"));
    };
    if offer["arguments"] != json!({ "from": "meeting", "into": "meetings" }) {
        return Err(format!("not meeting into meetings: {offer}"));
    }
    let id = offer["id"].as_str().unwrap_or_default().to_string();
    decide(&ws, &id, "accept")?;
    if body(&ws, &note)? != "Notes #meetings" {
        return Err(format!(
            "the text was not retagged: {:?}",
            body(&ws, &note)?
        ));
    }
    let names = |ws: &Workspace| -> Result<Vec<Value>, String> {
        Ok(ws.get("/settings/tags")?.pluck("", "name"))
    };
    if names(&ws)? != vec![json!("meetings")] {
        return Err(format!("meeting was not folded in: {:?}", names(&ws)?));
    }
    undo(&ws, &id)?;
    if body(&ws, &note)? != "Notes #meeting" {
        return Err(format!(
            "undo did not put the text back: {:?}",
            body(&ws, &note)?
        ));
    }
    let tags = ws.get("/settings/tags")?;
    let meeting = tags
        .body
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["name"] == json!("meeting"))
        .ok_or_else(|| format!("undo did not make the tag again: {}", tags.body))?;
    if meeting["uses"] != json!(1) {
        return Err(format!("the tag's note was not tagged again: {meeting}"));
    }
    Ok(())
}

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
        json!({ "name": tool, "instructions": null, "level": if saves { "auto" } else { "ask" }, "tool": tool, "tool_arguments": {} }),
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
