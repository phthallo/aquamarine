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
        json!({ "name": name, "instructions": null, "saves": false, "tool": tool,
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
    stays_dismissed(env, &ws, &workflow, offer)
}

/// An event called a final 2 days away, and a Study exam whose title says
/// nothing of one, each get a practice quiz due before them; the Study one
/// links its assessment. A final draft, an exam 10 days away and a sealed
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
    if offers[1]["arguments"]["record_refs"] != json!([format!("study/{assessment}")]) {
        return Err(format!(
            "the quiz does not link its assessment: {}",
            offers[1]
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
