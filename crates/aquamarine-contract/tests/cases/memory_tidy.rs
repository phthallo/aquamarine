//! Tidy-ups of the note titled "Memory" (`routes/ai/memory_tidy.rs`).
use std::time::{Duration, Instant};

use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::meetings::{Model, expect};
use super::member_questions::{Member, zone_at};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("memory-tidy/changes-one-line", one_line),
    case("memory-tidy/sensitive-notes-stay", sensitive_notes),
];

/// Its last sections have what no pass may send or take out: rules, the same
/// fact about two people, and lines with a secret above them.
const MEMORY: &str = "Sam\r\n\r\n- Prefers trains over flights for work trips\r\n- Works at Acme as a designer\n\
     *  prefers trains over flights for work trips\n\n\n## Later\n- Never call before ten\n- Plays chess  \n\n\
     ## Do\n- Ring Acme at the front desk\n\n## Do not\n- Ring Acme at the front desk\n\n\
     ## Avoid\n- Lunch at Acme by the canal\n\n## Things to avoid\n- Dinner at Acme by the pond\n\n\
     ## Team\n**Anna**\n\n- Sings in the Acme choir\n\n**Ben**\n\n- Sings in the Acme choir\n\n## Acme door code 4417\n- Acme has a roof garden\n\n\
     ## Office\n- Acme key: 4417\n  - Acme has a back stair\n\tlast";

/// A member at whose place it is night, with tidy-ups on and a Memory note
/// that is `days` days old. Answers the note's id.
fn sam<'e>(env: &'e Env, model: &Model, days: i32) -> Result<(Member<'e>, String), String> {
    let sam = Member::of(env.workspace()?, model)?;
    sam.set("timezone", json!(zone_at(2..8)?))?;
    sam.set("memory_tidy", json!(true))?;
    let note = sam.note("Memory", MEMORY)?;
    age(&sam, &note, days)?;
    Ok((sam, note))
}

pub(super) fn age(sam: &Member, note: &str, days: i32) -> Outcome {
    sam.ws.env.exec(
        sqlx::query(
            "UPDATE pages SET created_at = created_at - make_interval(days => $2), \
             updated_at = updated_at - make_interval(days => $2), \
             edited_at = edited_at - make_interval(days => $2) WHERE id::text = $1",
        )
        .bind(note.to_string())
        .bind(days),
    )?;
    Ok(())
}

fn pass(sam: &Member) -> Outcome {
    look(sam, "MemoryTidyDueJob", "MemoryTidyJob")
}

/// Runs the hourly job `due` and waits until each `job` it queued has ended.
pub(super) fn look(sam: &Member, due: &str, job: &str) -> Outcome {
    run_job(sam.ws.env, due, json!({}))?;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let left: i64 = sam.ws.env.scalar(
            sqlx::query_scalar(
                "SELECT count(*) FROM queue_jobs WHERE kind = $2 AND args ->> 'account' = $1",
            )
            .bind(sam.ws.account_id.to_string())
            .bind(job.to_string()),
        )?;
        if left == 0 {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err("the pass did not end".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The changes that wait, from the one card they are in.
pub(super) fn waiting(sam: &Member) -> Result<Vec<Value>, String> {
    let needs = sam.ws.get("/needs")?;
    needs.status(200)?;
    let items = needs.at("/items").as_array().cloned().unwrap_or_default();
    expect("the cards", &items, items.len() <= 1)?;
    let card = items.first().map(|card| card["actions"].clone());
    Ok(card.and_then(|a| a.as_array().cloned()).unwrap_or_default())
}

pub(super) fn decide(
    sam: &Member,
    change: &Value,
    how: &str,
) -> Result<aquamarine_contract::Resp, String> {
    let id = change["id"].as_str().unwrap_or_default();
    sam.ws.post(&format!("/ai/actions/{id}/{how}"), json!({}))
}

fn says_globex(model: &Model) {
    let change = json!({ "item": 1, "note": 1, "quote": "I left Acme for good",
        "text": "Works at Globex as a designer", "change": "You moved to Globex." });
    model.will_call(vec![("tidy", json!({ "changes": [change] }))]);
}

/// Accepting takes out the repeated line, or rewords the one that a newer
/// note contradicts, and every other byte of the note stays. A line that
/// became a rule since stays too.
fn one_line(env: &Env) -> Outcome {
    let model = Model::start()?;
    let (ruled, note) = sam(env, &model, 10)?;
    ruled.note("Monday", "First week at Globex, I left Acme for good.")?;
    says_globex(&model);
    pass(&ruled)?;
    let changes = waiting(&ruled)?;
    expect("the changes", &changes, changes.len() == 2)?;
    let never = MEMORY.replace("- Works at", "## Never\n- Works at");
    ruled
        .ws
        .patch(&format!("/pages/{note}"), json!({ "body": never }))?
        .status(200)?;
    decide(&ruled, &changes[1], "apply")?.status(409)?;
    expect("the rule", ruled.body(&note)?, ruled.body(&note)? == never)?;

    let (sam, note) = sam(env, &model, 10)?;
    // A line written today is left alone, and the others are still a week old.
    let fresh = json!({ "body": format!("- Acme painted its front door\n\n{MEMORY}") });
    sam.ws
        .patch(&format!("/pages/{note}"), fresh)?
        .status(200)?;
    let was = sam.body(&note)?;
    let newer = sam.note("Monday", "First week at Globex, I left Acme for good.")?;
    says_globex(&model);
    pass(&sam)?;
    expect("the note before", sam.body(&note)?, sam.body(&note)? == was)?;
    let changes = waiting(&sam)?;
    expect("the changes", &changes, changes.len() == 2)?;
    expect(
        "the note named",
        &changes[1],
        changes[1]["memory"]["note"]["id"] == json!(newer),
    )?;

    decide(&sam, &changes[0], "apply")?.same("/status", json!("applied"))?;
    let without = was.replace("*  prefers trains over flights for work trips\n", "");
    expect(
        "the shorter note",
        sam.body(&note)?,
        sam.body(&note)? == without && without != was,
    )?;
    decide(&sam, &changes[1], "apply")?.same("/status", json!("applied"))?;
    let reworded = without.replace("Works at Acme", "Works at Globex");
    expect(
        "the reworded note",
        sam.body(&note)?,
        sam.body(&note)? == reworded,
    )
}

/// No note that touches a sensitive subject anywhere, came from outside or
/// can't be told to be the member's own goes to the model, nor does a rule or
/// a secret.
fn sensitive_notes(env: &Env) -> Outcome {
    let model = Model::start()?;
    let (sam, _) = sam(env, &model, 10)?;
    sam.note("One", "Acme was loud today.\n\nThe diagnosis came by post.")?;
    sam.note("Doctor", "Acme called twice.")?;
    sam.note(
        "Two",
        "---\nuntrusted: true\n---\n\nAcme closes its studio.",
    )?;
    sam.note("Three", "Acme laptop password: hunter2")?;
    let gone = sam.note("Four", "Acme in the bin.")?;
    sam.ws
        .post(&format!("/pages/{gone}/archive"), json!({}))?
        .status(200)?;
    sam.note("Acme wifi key 4417", "Acme has new wifi.")?;
    let old = sam.note("Six", "Acme was quiet.")?;
    sam.ws
        .env
        .exec(sqlx::query("DELETE FROM changes WHERE record_id::text = $1").bind(old.clone()))?;
    sam.ws
        .patch(&format!("/pages/{old}"), json!({ "body": "Acme rang." }))?
        .status(200)?;
    pass(&sam)?;
    expect("a call", model.prompt(), model.times_asked() == 0)?;
    sam.note(
        "Five",
        "Acme moved to the pier.\nAcme lunch, garden, stair, canal, pond\n\n- Acme door codes\n  \
         - front 4417\n  - Acme shed 9921",
    )?;
    sam.ws.env.exec(
        sqlx::query(
            "UPDATE memberships SET memory_checked_on = memory_checked_on - 1 WHERE user_id = $1",
        )
        .bind(sam.ws.user_id),
    )?;
    super::asks::age(&sam.ws, 1)?;
    pass(&sam)?;
    let prompt = model.prompt();
    let sent = |text: &str| prompt.contains(text);
    expect(
        "what was sent",
        &prompt,
        sent("Acme moved to the pier")
            && ![
                "loud",
                "called",
                "closes",
                "hunter2",
                "bin",
                "4417",
                "9921",
                "wifi",
                "rang",
                "front desk",
                "by the canal",
                "by the pond",
            ]
            .into_iter()
            .any(sent),
    )
}
