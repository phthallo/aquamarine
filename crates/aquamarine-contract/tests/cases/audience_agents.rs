//! The audience agents (WP 7.9, G39): Study, Dev and Studio rule passes run
//! as a workflow's one tool with no model. Each proposes its changes once:
//! a second run proposes nothing new, and a dismissed change stays
//! dismissed. Sealed records are skipped and counted.
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::{Days, NaiveDate, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("audience-agents/study-lecture-cards", lecture_cards),
    case("audience-agents/study-exam-practice", exam_practice),
    case("audience-agents/study-sessions", study_sessions),
    case("audience-agents/studio-image-palettes", image_palettes),
    case("audience-agents/studio-moodboard-offers", moodboard_offers),
    case("audience-agents/dev-log", dev_log),
    case("audience-agents/pull-requests", pull_requests),
    case("audience-agents/what-i-shipped", shipped),
    case("audience-agents/ai-off-passes-call-no-model", ai_off),
];

fn uuid(text: &str) -> Result<Uuid, String> {
    Uuid::parse_str(text).map_err(|e| e.to_string())
}

fn day(offset: u64) -> NaiveDate {
    Utc::now().date_naive() + Days::new(offset)
}

/// A workflow whose one step is the pass `tool`, waiting for the member.
fn pass(ws: &Workspace, name: &str, tool: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": name, "instructions": null, "level": "ask", "tool": tool,
            "tool_arguments": {} }),
    )
}

/// Runs the workflow and answers its newest run once it ended as done.
fn run(ws: &Workspace, workflow: &str) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        runs.ok()?;
        let first = runs.body.get(0).cloned().unwrap_or(Value::Null);
        if first["status"] != json!("running") && !first.is_null() {
            if first["status"] != json!("done") {
                return Err(format!("the pass ended as {first}"));
            }
            return Ok(first);
        }
        if std::time::Instant::now() > deadline {
            return Err("the workflow's run did not end".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// The changes the workflow's runs proposed, whatever became of them.
fn proposed(env: &Env, workflow: &str) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id \
             WHERE r.workflow_id = $1",
        )
        .bind(uuid(workflow)?),
    )
}

fn waiting(ws: &Workspace, tool: &str) -> Result<Vec<Value>, String> {
    let needs = ws.get("/needs")?;
    needs.ok()?;
    Ok(needs.body["items"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| item["actions"].as_array().cloned().unwrap_or_default())
        .filter(|a| a["tool"] == json!(tool))
        .collect())
}

/// What I shipped writes nothing in an empty week. Then it adds one section
/// to today's daily note, with the finished tasks and a dev log line that has
/// no task, and none on a second run, also once the week has a note.
fn shipped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "What I shipped", "instructions": null, "level": "auto",
            "tool": "dev_shipped", "tool_arguments": {} }),
    )?;
    ws.create("/tasks", json!({ "title": "Still open" }))?;
    let says = |when: &str, want: &str| -> Outcome {
        let done = run(&ws, &workflow)?;
        match done["reply"].as_str() {
            Some(reply) if reply.starts_with(want) => Ok(()),
            _ => Err(format!("{when}: the run answered {done}")),
        }
    };
    says("in an empty week", "Nothing finished this week.")?;
    for (title, notes) in [
        (
            "Fix login",
            "Draft PR: https://github.com/owner/repo/pull/7",
        ),
        ("Water #plants", ""),
    ] {
        let id = ws.create("/tasks", json!({ "title": title, "notes": notes }))?;
        ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
    }
    let daily = ws.get("/pages/daily")?;
    daily.ok()?;
    let id = daily.at("/id").as_str().unwrap_or_default().to_string();
    let log = |n: u32| format!("Done: [Pull {n}](https://github.com/owner/repo/pull/{n})");
    ws.put(
        &format!("/pages/{id}"),
        json!({ "body": format!("## Journal\n\n**09:00** {}\n\n**10:00** {}", log(7), log(8)) }),
    )?
    .ok()?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET updated_at = updated_at - interval '1 hour', \
             edited_at = edited_at - interval '1 hour' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    says("with finished work", "Done: Add “What I shipped” to ")?;
    let body = || -> Result<String, String> {
        let note = ws.get(&format!("/pages/{id}"))?;
        Ok(note.at("/body").as_str().unwrap_or_default().to_string())
    };
    let section = "## What I shipped\n\n- [Fix login](https://github.com/owner/repo/pull/7)\n\
        - Water \\#plants\n- [Pull 8](https://github.com/owner/repo/pull/8)";
    let first = body()?;
    if !first.contains(section) {
        return Err(format!("not the section: {first}"));
    }
    let week: String = env.scalar(sqlx::query_scalar(
        "SELECT to_char(now() AT TIME ZONE 'UTC', 'IYYY\"-W\"IW')",
    ))?;
    ws.create("/pages", json!({ "title": week, "body": "Plans" }))?;
    says("on a second run", "This week is written already.")?;
    if body()? != first {
        return Err("the second run changed the note".into());
    }
    Ok(())
}

/// The Pull requests step as a runner sends it, with AI off: a merged pull
/// request completes its task, one with failing checks gets one "Fix CI on"
/// task, and neither is proposed twice, also once it was dismissed or while
/// an open task has the title. Without what a runner reads nothing changes.
fn pull_requests(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = |title: &str, number: u32| {
        let notes = format!("Draft PR: https://github.com/owner/repo/pull/{number}");
        ws.create("/tasks", json!({ "title": title, "notes": notes }))
    };
    let merged = task("Fix login", 1)?;
    task("Tidy docs", 2)?;
    task("Tidy more docs", 2)?;
    task("Speed up", 3)?;
    task("Elsewhere", 4)?;
    ws.create("/tasks", json!({ "title": "fix ci on speed" }))?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Pull requests", "instructions": null, "level": "ask", "runs_on": "device",
            "tool": "dev_pull_requests", "tool_arguments": {} }),
    )?;
    let step = |read: Value| -> Result<String, String> {
        let started = ws.post(
            &format!("/workflows/{workflow}/run"),
            json!({ "asked": true, "loop": "device" }),
        )?;
        started.status(201)?;
        let offered = started.at("/pull_requests").as_array().map(Vec::len);
        if offered != Some(4) {
            return Err(format!("not each address once: {}", started.body));
        }
        let run = started.at("/run_id").as_str().ok_or("no run_id")?;
        let done = ws.post(
            &format!("/ai/runs/{run}/tool_calls"),
            json!({ "calls": [{ "id": "step-1", "name": "dev_pull_requests", "arguments": {},
                "step": 0, "outputs": [], "pull_requests": read }] }),
        )?;
        done.same("/results/0/is_error", json!(false))?;
        let reply = done.at("/results/0/content").as_str().unwrap_or_default();
        ws.post(&format!("/ai/runs/{run}/finish"), json!({ "reply": reply }))?
            .same("/status", json!("done"))?;
        Ok(reply.to_string())
    };
    let without = step(Value::Null)?;
    if without != "This needs a runner set up for code changes." || proposed(env, &workflow)? != 0 {
        return Err(format!("without a runner's read it answered {without}"));
    }
    let pull = |number: u32, state: &str, branch: &str, checks: &str| {
        json!({ "url": format!("https://github.com/owner/repo/pull/{number}"), "state": state,
            "draft": true, "branch": branch, "checks": checks, "failing_checks": ["lint\n# *all*"] })
    };
    let read = json!([
        pull(1, "merged", "login", "failing"),
        pull(2, "open", "docs", "failing"),
        pull(3, "open", "speed", "failing"),
        pull(9, "merged", "other", "none"),
    ]);
    let reply = step(read.clone())?;
    if reply
        != "1 pull request merged. 1 pull request with failing checks. 1 pull request could not be read."
    {
        return Err(format!("the step answered {reply}"));
    }
    let completes = waiting(&ws, "tasks_complete")?;
    let creates = waiting(&ws, "tasks_create")?;
    let ([complete], [create]) = (completes.as_slice(), creates.as_slice()) else {
        return Err(format!("not one of each: {completes:?} {creates:?}"));
    };
    if complete["arguments"] != json!({ "id": merged })
        || create["arguments"]
            != json!({ "title": "Fix CI on docs",
                "notes": "Pull request: https://github.com/owner/repo/pull/2\n\nFailing: lint # \\*all\\*" })
    {
        return Err(format!("not the changes: {complete} {create}"));
    }
    for when in ["while it waits", "once dismissed"] {
        step(read.clone())?;
        if proposed(env, &workflow)? != 2 {
            return Err(format!("a change was proposed again {when}"));
        }
        dismiss(&ws, create)?;
    }
    Ok(())
}

/// The change line Needs you shows for `action`.
fn says(action: &Value, want: &str) -> Outcome {
    if action["summary"].as_str() != Some(want) {
        return Err(format!("not the line {want:?}: {action}"));
    }
    Ok(())
}

fn dismiss(ws: &Workspace, action: &Value) -> Outcome {
    ws.post(
        "/ai/actions/batch",
        json!({ "ids": [action["id"]], "decision": "skip" }),
    )?
    .ok()
}

/// Runs the workflow twice more around dismissing `action`: neither run
/// proposes anything, so a dismissed change is not made again.
fn stays_dismissed(env: &Env, ws: &Workspace, workflow: &str, action: &Value) -> Outcome {
    let before = proposed(env, workflow)?;
    run(ws, workflow)?;
    if proposed(env, workflow)? != before {
        return Err("a second run proposed the same change again".into());
    }
    dismiss(ws, action)?;
    run(ws, workflow)?;
    if proposed(env, workflow)? != before {
        return Err("a dismissed change was proposed again".into());
    }
    Ok(())
}

/// A lecture note's definition lines are proposed as cards in its
/// Flashcards section; a term the note already has a card for, and a note
/// that is not a lecture, get none. A sealed note is counted.
fn lecture_cards(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let folder = ws.create("/pages", json!({ "title": "Lectures", "kind": "folder" }))?;
    let lecture = ws.create(
        "/pages",
        json!({ "title": "Week 4", "parent_id": folder,
            "body": "Date: Monday in room 4\n- **Osmosis**: water moving across a membrane\n\
                     - Diffusion - particles spreading from high to low concentration\n\
                     Mitosis :: division into two cells\nMitosis: cell division into two identical cells" }),
    )?;
    ws.create(
        "/pages",
        json!({ "title": "Groceries", "body": "Milk: two litres of oat milk" }),
    )?;
    env.exec(
        sqlx::query(
            "UPDATE pages SET updated_at = now() - interval '5 minutes' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    env.exec(
        sqlx::query(
            "INSERT INTO pages (account_id, title, body, ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, '', '', 'sealed', 1, now(), now())",
        )
        .bind(ws.account_id),
    )?;
    let workflow = pass(&ws, "Lecture flashcards", "lecture_flashcards")?;
    let done = run(&ws, &workflow)?;
    if !done["reply"]
        .as_str()
        .is_some_and(|r| r.ends_with("1 encrypted notes skipped."))
    {
        return Err(format!("the sealed note was not counted: {done}"));
    }
    let offers = waiting(&ws, "notes_upsert")?;
    let [offer] = offers.as_slice() else {
        return Err(format!("not one card offer: {offers:?}"));
    };
    let want = json!({ "id": lecture, "section": "Flashcards", "entries": [
        "Osmosis :: water moving across a membrane",
        "Diffusion :: particles spreading from high to low concentration",
    ] });
    if offer["arguments"] != want {
        return Err(format!("not the lecture's cards: {offer}"));
    }
    says(offer, "Add entries to “Week 4”: “Flashcards”")?;
    stays_dismissed(env, &ws, &workflow, offer)
}

/// An event called a final 2 days away, and a Study exam whose title says
/// nothing of one, each get a practice quiz due before them; the Study one
/// links its assessment. An all-day exam tomorrow in a zone where that day has
/// already begun gets one too. A final draft, an exam 10 days away and a sealed
/// event get none; the sealed one is counted.
fn exam_practice(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "study")?;
    let assessment = ws.create(
        "/extensions/study/records/assessments",
        json!({ "data": { "course_id": "biol", "title": "Week 6 assessment", "kind": "exam" } }),
    )?;
    let at = |offset: u64, hour: u32| format!("{}T{hour:02}:00:00Z", day(offset));
    for (title, offset, extra) in [
        ("BIOL1001 Fianl", 2, json!({})),
        ("Final draft due", 2, json!({})),
        ("Exam", 10, json!({})),
        (
            "Physics exam",
            1,
            json!({ "all_day": true, "timezone": "Pacific/Kiritimati",
                "starts_at": day(1).to_string(), "ends_at": day(2).to_string() }),
        ),
        (
            "Week 6 assessment · BIOL",
            2,
            json!({ "extension_id": "study", "record_id": assessment }),
        ),
    ] {
        let mut body =
            json!({ "title": title, "starts_at": at(offset, 12), "ends_at": at(offset, 13) });
        if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
            body.extend(extra.clone());
        }
        ws.create("/calendar_events", body)?;
    }
    env.exec(
        sqlx::query(
            "INSERT INTO calendar_events (account_id, title, starts_at, ends_at, ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, '', now() + interval '2 days', now() + interval '2 days 1 hour', 'sealed', 1, now(), now())",
        )
        .bind(ws.account_id),
    )?;
    let workflow = pass(&ws, "Exam practice", "exam_practice_quiz")?;
    let done = run(&ws, &workflow)?;
    if !done["reply"]
        .as_str()
        .is_some_and(|r| r.ends_with("1 encrypted events skipped."))
    {
        return Err(format!("the sealed event was not counted: {done}"));
    }
    let mut offers = waiting(&ws, "tasks_create")?;
    offers.sort_by_key(|o| {
        o["arguments"]["title"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    });
    let titles: Vec<&str> = offers
        .iter()
        .filter_map(|o| o["arguments"]["title"].as_str())
        .collect();
    if titles
        != [
            "Practice quiz: BIOL1001 Fianl",
            "Practice quiz: Physics exam",
            "Practice quiz: Week 6 assessment",
        ]
    {
        return Err(format!("not a quiz for each exam: {offers:?}"));
    }
    for offer in &offers {
        let due = offer["arguments"]["due_on"].as_str().unwrap_or_default();
        if due.is_empty()
            || due >= day(2).to_string().as_str()
            || offer["arguments"]["duration_minutes"] != json!(45)
        {
            return Err(format!("not a 45-minute quiz before the exam: {offer}"));
        }
    }
    let tomorrow = day(1).format("For Physics exam on %A %-d %B.").to_string();
    if offers[1]["arguments"]["notes"] != json!(tomorrow) {
        return Err(format!("not on the exam's own day: {}", offers[1]));
    }
    if offers[2]["arguments"]["record_refs"] != json!([format!("study/{assessment}")]) {
        return Err(format!(
            "the quiz does not link its assessment: {}",
            offers[2]
        ));
    }
    stays_dismissed(env, &ws, &workflow, &offers[0])
}

/// Study's open sessions and practice quizzes with no time get one from
/// the scheduler; a task Study did not make, and one with a time, do not.
fn study_sessions(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "study")?;
    let assessment = ws.create(
        "/extensions/study/records/assessments",
        json!({ "data": { "course_id": "biol", "title": "Final", "kind": "exam" } }),
    )?;
    let study_ref = format!("study/{assessment}");
    let session = ws.create(
        "/tasks",
        json!({ "title": "Study for Final (1/2)", "due_on": day(6).to_string(),
            "duration_minutes": 60, "record_refs": [study_ref] }),
    )?;
    let quiz = ws.create(
        "/tasks",
        json!({ "title": "Practice quiz: Final", "due_on": day(5).to_string(), "duration_minutes": 45 }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Study for fun", "due_on": day(5).to_string() }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Study for Final (2/2)", "due_on": day(6).to_string(),
            "scheduled_at": format!("{}T10:00", day(3)), "record_refs": [study_ref] }),
    )?;
    let workflow = pass(&ws, "Study sessions", "book_study_sessions")?;
    run(&ws, &workflow)?;
    let offers = waiting(&ws, "tasks_update")?;
    let mut booked: Vec<&str> = offers
        .iter()
        .filter_map(|o| o["arguments"]["id"].as_str())
        .collect();
    booked.sort();
    let mut want = vec![session.as_str(), quiz.as_str()];
    want.sort();
    if booked != want {
        return Err(format!("not the two sessions: {offers:?}"));
    }
    if offers.iter().any(|o| {
        o["arguments"]["scheduled_at"]
            .as_str()
            .is_none_or(str::is_empty)
    }) {
        return Err(format!("a session has no time: {offers:?}"));
    }
    stays_dismissed(env, &ws, &workflow, &offers[0])
}

/// 4×4 PNGs: three columns #1d3557 and one #e63946, and two columns
/// #2a9d8f and two #e9c46a.
const DUSK_PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 2, 0,
    0, 0, 38, 147, 9, 41, 0, 0, 0, 19, 73, 68, 65, 84, 120, 218, 99, 144, 53, 13, 135, 160, 103,
    150, 110, 12, 196, 113, 0, 81, 211, 13, 129, 249, 143, 225, 242, 0, 0, 0, 0, 73, 69, 78, 68,
    174, 66, 96, 130,
];
const HARBOUR_PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 2, 0,
    0, 0, 38, 147, 9, 41, 0, 0, 0, 21, 73, 68, 65, 84, 120, 218, 99, 208, 154, 219, 15, 68, 47,
    143, 100, 1, 17, 3, 113, 28, 0, 183, 154, 27, 105, 17, 164, 124, 55, 0, 0, 0, 0, 73, 69, 78,
    68, 174, 66, 96, 130,
];

const REFERENCES: &str = "/extensions/studio/records/references";

/// A library image: the file uploaded, then a reference showing it.
fn reference(ws: &Workspace, title: &str, png: &[u8], tags: &[&str]) -> Result<String, String> {
    let made = super::attachments::upload(
        ws,
        &Uuid::new_v4().to_string(),
        &format!("{title}.png"),
        "image/png",
        png,
    )?;
    made.status(201)?;
    let file = made.at("/name").clone();
    ws.create(
        REFERENCES,
        json!({ "data": { "title": title, "file": file, "kind": "photo" }, "tags": tags }),
    )
}

/// A sealed reference, which the server can't read.
fn sealed_reference(env: &Env, ws: &Workspace) -> Outcome {
    env.exec(
        sqlx::query(
            "INSERT INTO extension_records (account_id, extension_id, collection, ciphertext, \
             key_version, created_at, updated_at) \
             VALUES ($1, 'studio', 'references', 'sealed', 1, now(), now())",
        )
        .bind(ws.account_id),
    )?;
    Ok(())
}

/// A new image whose colours match a saved palette is offered that
/// palette's name as a tag, keeping its other tags once accepted. One no
/// palette matches is offered its colours as a palette named after it. A
/// sealed reference is counted.
fn image_palettes(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "studio")?;
    ws.create(
        "/extensions/studio/records/palettes",
        json!({ "data": { "name": "Harbour", "colors": ["#2b9e90 Sea", "#e8c36b Sand", "#264653"] } }),
    )?;
    let dusk = reference(&ws, "Dusk street", DUSK_PNG, &[])?;
    let harbour = reference(&ws, "Harbour wall", HARBOUR_PNG, &["photos"])?;
    sealed_reference(env, &ws)?;
    let workflow = pass(&ws, "Image palettes", "image_palettes")?;
    let done = run(&ws, &workflow)?;
    let want = "1 image tagged with a palette, 1 new palette. 1 encrypted images skipped.";
    if done["reply"].as_str() != Some(want) {
        return Err(format!("the run answered {done}"));
    }
    let palettes = waiting(&ws, "studio_palettes_add")?;
    let [palette] = palettes.as_slice() else {
        return Err(format!("not one palette offer: {palettes:?}"));
    };
    let want = json!({ "name": "Dusk street", "colors": ["#1d3557 Dark blue", "#e63946 Red"] });
    if palette["arguments"] != want {
        return Err(format!("not the image's colours: {palette} for {dusk}"));
    }
    says(palette, "Add a palette from “Dusk street”")?;
    let tags = waiting(&ws, "studio_references_update")?;
    let [tag] = tags.as_slice() else {
        return Err(format!("not one tag offer: {tags:?}"));
    };
    if tag["arguments"] != json!({ "id": harbour, "tags": ["photos", "Harbour"] }) {
        return Err(format!("not the palette's tag: {tag}"));
    }
    says(tag, "Tag “Harbour wall” with the “Harbour” palette")?;
    ws.post(
        "/ai/actions/batch",
        json!({ "ids": [tag["id"]], "decision": "accept" }),
    )?
    .ok()?;
    ws.get(&format!("{REFERENCES}/{harbour}"))?
        .same("/tags", json!(["photos", "harbour"]))?;
    stays_dismissed(env, &ws, &workflow, palette)
}

/// A new image is offered to each board whose library tag it has, as a
/// file card on the board's canvas. A board whose canvas shows it already,
/// a board with another tag, and an untagged image get nothing; a sealed
/// canvas is counted. A file the workspace doesn't hold is refused.
fn moodboard_offers(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "studio")?;
    let boards = "/extensions/studio/records/boards";
    let canvas = |title: &str, body: Value| {
        ws.create(
            "/pages",
            json!({ "title": title, "kind": "canvas", "body": body.to_string() }),
        )
    };
    let harbour = reference(&ws, "Harbour wall", HARBOUR_PNG, &["Coast"])?;
    reference(&ws, "Dusk street", DUSK_PNG, &["coast"])?;
    reference(&ws, "Untagged", DUSK_PNG, &[])?;
    let wall_file = ws
        .get(&format!("{REFERENCES}/{harbour}"))?
        .at("/data/file")
        .clone();
    let open = canvas("Coast", json!({ "nodes": [], "edges": [] }))?;
    ws.create(
        boards,
        json!({ "data": { "title": "Coast", "tag": "coast", "note_id": open } }),
    )?;
    let shown = canvas(
        "Coast again",
        json!({ "nodes": [{ "id": "a", "type": "file", "file": wall_file, "x": 0, "y": 0,
            "width": 320, "height": 320 }], "edges": [] }),
    )?;
    ws.create(
        boards,
        json!({ "data": { "title": "Coast again", "tag": "Coast", "note_id": shown } }),
    )?;
    let forest = canvas("Forest", json!({ "nodes": [], "edges": [] }))?;
    ws.create(
        boards,
        json!({ "data": { "title": "Forest", "tag": "forest", "note_id": forest } }),
    )?;
    let sealed: Uuid = env.insert(
        sqlx::query(
            "INSERT INTO pages (account_id, title, body, kind, ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, '', '', 'canvas', 'sealed', 1, now(), now()) RETURNING id",
        )
        .bind(ws.account_id),
    )?;
    ws.create(
        boards,
        json!({ "data": { "title": "Sealed", "tag": "coast", "note_id": sealed.to_string() } }),
    )?;
    let workflow = pass(&ws, "Moodboard offers", "moodboard_offers")?;
    let done = run(&ws, &workflow)?;
    let want = "3 images offered to moodboards. 1 encrypted moodboards skipped.";
    if done["reply"].as_str() != Some(want) {
        return Err(format!("the run answered {done}"));
    }
    let mut offers = waiting(&ws, "notes_add_card")?;
    offers.sort_by_key(|o| {
        (
            o["arguments"]["id"] == json!(open),
            o["arguments"]["file"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        )
    });
    let got: Vec<&Value> = offers.iter().map(|o| &o["arguments"]).collect();
    let want = [
        json!({ "id": shown, "file": "Dusk street.png" }),
        json!({ "id": open, "file": "Dusk street.png" }),
        json!({ "id": open, "file": "Harbour wall.png" }),
    ];
    if got != want.iter().collect::<Vec<_>>() {
        return Err(format!(
            "not the tagged images on the coast boards: {got:?}"
        ));
    }
    says(&offers[2], "Add “Harbour wall” to the “Coast” moodboard")?;
    ws.post(
        "/ai/actions/batch",
        json!({ "ids": [offers[2]["id"]], "decision": "accept" }),
    )?
    .ok()?;
    let cards = ws.get(&format!("/pages/{open}"))?;
    let body: Value =
        serde_json::from_str(cards.at("/body").as_str().unwrap_or_default()).unwrap_or_default();
    let card = &body["nodes"][0];
    if card["type"] != json!("file")
        || card["file"] != json!("Harbour wall.png")
        || card["width"] != json!(320)
    {
        return Err(format!("not a file card for the image: {body}"));
    }
    let refused = super::mcp::rpc(
        &ws,
        &ws.token,
        "tools/call",
        json!({ "name": "notes_add_card", "arguments": { "id": open, "file": "Missing.png" } }),
    )?;
    refused.same("/result/isError", json!(true))?;
    refused.same(
        "/result/content/0/text",
        json!("file names no file in this workspace"),
    )?;
    stays_dismissed(env, &ws, &workflow, &offers[0])
}

/// A completed task with a "Draft PR:" line gets a line in the Journal of
/// its day's daily note, stamped when it was completed; an open one and
/// one with no pull request get none. Accepted, the line is in the note.
fn dev_log(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch(
        "/me",
        json!({ "preferences": { "timezone": "Pacific/Tongatapu" } }),
    )?
    .ok()?;
    let task = |title: &str, notes: &str, complete: bool| -> Result<String, String> {
        let id = ws.create("/tasks", json!({ "title": title, "notes": notes }))?;
        if complete {
            ws.post(&format!("/tasks/{id}/complete"), json!({}))?.ok()?;
        }
        Ok(id)
    };
    task(
        "Fix login",
        "Draft PR: https://github.com/owner/repo/pull/7\n\nAdded a check.",
        true,
    )?;
    task(
        "Tidy [docs]",
        "Draft PR: https://github.com/owner/repo/pull/8",
        true,
    )?;
    task("Buy milk", "From the shop", true)?;
    task(
        "Still open",
        "Draft PR: https://github.com/owner/repo/pull/9",
        false,
    )?;
    let workflow = pass(&ws, "Dev log", "dev_log")?;
    let done = run(&ws, &workflow)?;
    if done["reply"].as_str() != Some("2 finished pull requests for the dev log.") {
        return Err(format!("the run answered {done}"));
    }
    let ends = [
        "Done: [Fix login](https://github.com/owner/repo/pull/7)",
        "Done: [Tidy docs](https://github.com/owner/repo/pull/8)",
    ];
    let mut offers = waiting(&ws, "notes_append")?;
    offers.sort_by_key(|o| {
        !o["arguments"]["text"]
            .as_str()
            .is_some_and(|t| t.ends_with(ends[0]))
    });
    let lines: Vec<&str> = offers
        .iter()
        .filter_map(|o| o["arguments"]["text"].as_str())
        .collect();
    if lines.len() != 2
        || lines
            .iter()
            .zip(ends)
            .any(|(line, end)| !line.starts_with("## Journal\n\n**") || !line.ends_with(end))
    {
        return Err(format!(
            "not a Journal line for each pull request: {lines:?}"
        ));
    }
    says(&offers[0], "Add “Fix login” to the dev log")?;
    let day = offers[0]["arguments"]["date"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    // Tonga is 13 hours ahead of UTC all year.
    let finished: String = env.scalar(
        sqlx::query_scalar(
            "SELECT to_char(completed_at + interval '13 hours', 'YYYY-MM-DD **HH24:MI**') \
             FROM tasks WHERE account_id = $1 AND title = 'Fix login'",
        )
        .bind(ws.account_id),
    )?;
    let stamp = lines[0].trim_start_matches("## Journal\n\n");
    if !format!("{day} {stamp}").starts_with(&finished) {
        return Err(format!("finished at {finished}, logged at {day} {stamp}"));
    }
    ws.post(
        "/ai/actions/batch",
        json!({ "ids": [offers[0]["id"]], "decision": "accept" }),
    )?
    .ok()?;
    let body: String = env.scalar(
        sqlx::query_scalar(
            "SELECT body FROM pages WHERE account_id = $1 AND title = $2 AND kind = 'page'",
        )
        .bind(ws.account_id)
        .bind(&day),
    )?;
    let entry = lines[0].trim_start_matches("## Journal\n\n");
    if !body.contains(&format!("## Journal\n\n{entry}")) {
        return Err(format!("the daily note's Journal has no line: {body:?}"));
    }
    stays_dismissed(env, &ws, &workflow, &offers[1])?;

    // Sealed daily notes can't be written here: a new pull request waits
    // for a device, with nothing proposed.
    task(
        "Ship search",
        "Draft PR: https://github.com/owner/repo/pull/10",
        true,
    )?;
    super::keys::install(env, ws.account_id, json!({ "pages": 1 }))?;
    let before = proposed(env, &workflow)?;
    let done = run(&ws, &workflow)?;
    if done["reply"].as_str()
        != Some("Daily notes are encrypted, so the dev log waits for a device.")
    {
        return Err(format!("the sealed run answered {done}"));
    }
    if proposed(env, &workflow)? != before {
        return Err("a line was proposed for a sealed daily note".into());
    }
    Ok(())
}

/// With AI off and a provider still selected, each Study, Dev and Studio
/// pass proposes its change, and no request reaches the provider, which
/// answers every request with a failure.
fn ai_off(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    let ws = env.workspace()?;
    let port = super::ai::free_port()?;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let listener = super::ai::listen_raw(port, requests.clone(), stop.clone(), |_, _| {
        "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            .to_string()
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
        super::extensions::install(&ws, "study")?;
        super::extensions::install(&ws, "studio")?;

        let folder = ws.create("/pages", json!({ "title": "Lectures", "kind": "folder" }))?;
        ws.create(
            "/pages",
            json!({ "title": "Week 4", "parent_id": folder,
                "body": "Osmosis: water moving across a membrane" }),
        )?;
        env.exec(
            sqlx::query(
                "UPDATE pages SET updated_at = now() - interval '5 minutes' WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )?;
        let at = |offset: u64, hour: u32| format!("{}T{hour:02}:00:00Z", day(offset));
        ws.create(
            "/calendar_events",
            json!({ "title": "Midterm", "starts_at": at(2, 12), "ends_at": at(2, 13) }),
        )?;
        ws.create(
            "/tasks",
            json!({ "title": "Practice quiz: Finals", "due_on": day(5).to_string(), "duration_minutes": 45 }),
        )?;
        let pr = ws.create(
            "/tasks",
            json!({ "title": "Fix login", "notes": "Draft PR: https://github.com/owner/repo/pull/7" }),
        )?;
        ws.post(&format!("/tasks/{pr}/complete"), json!({}))?.ok()?;
        reference(&ws, "Dusk street", DUSK_PNG, &["coast"])?;
        let board = ws.create(
            "/pages",
            json!({ "title": "Coast", "kind": "canvas", "body": json!({ "nodes": [], "edges": [] }).to_string() }),
        )?;
        ws.create(
            "/extensions/studio/records/boards",
            json!({ "data": { "title": "Coast", "tag": "coast", "note_id": board } }),
        )?;

        for tool in [
            "lecture_flashcards",
            "exam_practice_quiz",
            "book_study_sessions",
            "dev_log",
            "image_palettes",
            "moodboard_offers",
        ] {
            let workflow = pass(&ws, tool, tool)?;
            run(&ws, &workflow)?;
            if proposed(env, &workflow)? == 0 {
                return Err(format!("{tool} proposed nothing with AI off"));
            }
        }
        let heads: Vec<String> = requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.head.lines().next().unwrap_or_default().to_string())
            .collect();
        if !heads.is_empty() {
            return Err(format!("a request reached the provider: {heads:?}"));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}
