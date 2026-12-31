//! The facts' part of "Memory tidy-ups" (`routes/ai/fact_tidy.rs`), for a
//! member who has no "Memory" note.
use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::about::read_facts;
use super::meetings::{Model, expect};
use super::member_questions::{Member, zone_at};
use super::memory_tidy::{age, look};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("fact-tidy/only-proposes", only_proposes),
    case("fact-tidy/keeps-every-line-and-day", keeps),
    case("fact-tidy/a-failed-pass-is-tried-three-times", failed),
    case("fact-tidy/a-find-without-a-place-comes-later", no_place),
];

/// Runs the pass as if none had been made today.
fn night(kim: &Member) -> Outcome {
    super::asks::age(&kim.ws, 1)?;
    kim.ws.env.exec(
        sqlx::query("UPDATE memberships SET memory_checked_on = NULL WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    look(kim, "MemoryTidyDueJob", "MemoryTidyJob")
}

fn facts(kim: &Member) -> Result<Vec<Value>, String> {
    let list = kim.ws.get("/facts?ref=me")?;
    list.status(200)?;
    Ok(list.body["facts"].as_array().cloned().unwrap_or_default())
}

fn cards(kim: &Member) -> Result<Vec<Value>, String> {
    let needs = kim.ws.get("/needs")?;
    needs.status(200)?;
    let items = needs.at("/items").as_array().cloned().unwrap_or_default();
    Ok(items
        .iter()
        .flat_map(|card| card["actions"].as_array().cloned().unwrap_or_default())
        .collect())
}

fn write(kim: &Member, title: &str, line: &str, days_ago: i32) -> Outcome {
    let page = kim.note(title, line)?;
    read_facts(kim.ws.env)?;
    kim.ws.env.exec(
        sqlx::query("UPDATE facts SET said_on = said_on - $2 WHERE page_id::text = $1")
            .bind(page)
            .bind(days_ago),
    )?;
    Ok(())
}

fn change(kind: &str, fact: usize, other: usize) -> (&'static str, Value) {
    let one = json!({ "item": 1, "change": kind, "fact": fact, "other": other });
    ("tidy", json!({ "changes": [one] }))
}

fn decide(kim: &Member, action: &Value, step: &str) -> Outcome {
    let id = action["id"].as_str().unwrap_or_default();
    kim.ws
        .post(&format!("/ai/actions/{id}/{step}"), json!({}))?
        .status(200)
}

/// Nothing is asked while it is off or no fact is new. What it finds waits, a
/// merged fact has both notes, Undo parts them, and it doesn't come back.
fn only_proposes(env: &Env) -> Outcome {
    let model = Model::start()?;
    // Newest first: Globex Ltd, Globex, Acme.
    model.will_call(vec![change("same", 2, 1)]);
    let kim = Member::of(env.workspace()?, &model)?;
    kim.set("timezone", json!(zone_at(2..8)?))?;
    write(&kim, "First", "I work at Acme", 40)?;
    write(&kim, "Second", "I work at Globex", 20)?;
    write(&kim, "Third", "I work at Globex Ltd", 0)?;
    let asked =
        |what: &str, times: usize| expect(what, model.times_asked(), model.times_asked() == times);
    night(&kim)?;
    asked("while off", 0)?;
    kim.set("memory_tidy", json!(true))?;
    night(&kim)?;
    asked("once on", 1)?;
    let before = facts(&kim)?;
    expect("nothing changes by itself", &before, before.len() == 3)?;
    let waiting = cards(&kim)?;
    let summary = "Merge “I work at Globex Ltd” into “I work at Globex”";
    expect(
        "the card",
        &waiting,
        waiting.len() == 1 && waiting[0]["summary"] == summary,
    )?;
    night(&kim)?;
    asked("with no new fact", 1)?;

    decide(&kim, &waiting[0], "apply")?;
    let merged = facts(&kim)?;
    let one = merged.iter().find(|fact| fact["value"] == "Globex");
    let one = one.cloned().unwrap_or_default();
    expect(
        "the merged fact",
        &merged,
        merged.len() == 2
            && one["source"]["title"] == "Second"
            && one["also"][0]["title"] == "Third",
    )?;
    decide(&kim, &waiting[0], "undo")?;
    expect("after Undo", facts(&kim)?, facts(&kim)?.len() == 3)?;

    // The model says it again, the other way round.
    write(&kim, "Fourth", "I live in Hobart", 0)?;
    kim.ws.env.exec(
        sqlx::query("UPDATE memberships SET facts_tidied_to = NULL WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    model.will_call(vec![change("same", 1, 2)]);
    night(&kim)?;
    asked("again", 2)?;
    expect(
        "after it was refused",
        cards(&kim)?,
        cards(&kim)?.is_empty(),
    )?;
    let said: String = env.scalar(
        sqlx::query_scalar(
            "SELECT reply FROM ai_runs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
        )
        .bind(kim.ws.user_id),
    )?;
    let left_out = said.ends_with("Left out 1 suggestion that you refused before.");
    expect("the run's answer", &said, left_out)?;

    kim.ws.env.exec(
        sqlx::query("UPDATE memberships SET facts_tidied_to = NULL WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    model.will_call(vec![change("old", 3, 1)]);
    night(&kim)?;
    let waiting = cards(&kim)?;
    expect(
        "an old fact",
        &waiting,
        waiting.len() == 1 && waiting[0]["tool"] == "facts_retire",
    )?;
    // Its line is gone, and so is the card.
    let first = kim.ws.get("/facts?ref=me")?.body["facts"]
        .as_array()
        .and_then(|all| all.iter().find(|fact| fact["value"] == "Acme").cloned())
        .unwrap_or_default();
    let page = first["source"]["id"].as_str().unwrap_or_default();
    kim.ws
        .patch(&format!("/pages/{page}"), json!({ "body": "Rain" }))?
        .status(200)?;
    read_facts(env)?;
    expect("once a fact changed", cards(&kim)?, cards(&kim)?.is_empty())
}

/// The place that was read up to stays after a failure, so the facts go again,
/// three times in all.
fn failed(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::of(env.workspace()?, &model)?;
    kim.set("timezone", json!(zone_at(2..8)?))?;
    kim.set("memory_tidy", json!(true))?;
    write(&kim, "First", "I work at Acme", 9)?;
    write(&kim, "Second", "I work at Globex", 0)?;
    for _ in 0..4 {
        model.will_call(vec![("tidy", json!({ "nothing": true }))]);
        night(&kim)?;
    }
    expect("the calls", model.times_asked(), model.times_asked() == 3)?;
    let to: Option<chrono::NaiveDateTime> = env.scalar(
        sqlx::query_scalar("SELECT facts_tidied_to FROM memberships WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    expect("nothing was read", to, to.is_none())
}

/// Two lines of one note stay two links, and a fact with a day of its own is not
/// merged into one without it.
fn keeps(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::of(env.workspace()?, &model)?;
    kim.set("timezone", json!(zone_at(2..8)?))?;
    kim.set("memory_tidy", json!(true))?;
    write(&kim, "Jobs", "I work at Globex Ltd\n\nI work at Globex", 0)?;
    model.will_call(vec![change("same", 1, 2)]);
    night(&kim)?;
    let waiting = cards(&kim)?;
    expect("the card", &waiting, waiting.len() == 1)?;
    decide(&kim, &waiting[0], "apply")?;
    let merged = facts(&kim)?;
    let lines = [&merged[0]["quote"], &merged[0]["also"][0]["quote"]];
    expect(
        "the lines",
        &merged,
        merged.len() == 1 && lines[0] != lines[1] && lines[1].is_string(),
    )?;

    write(&kim, "Since", "I work at Globex Inc since 2024", 0)?;
    model.will_call(vec![change("same", 2, 1)]);
    night(&kim)?;
    expect("one with a day", cards(&kim)?, cards(&kim)?.is_empty())?;
    expect("the calls", model.times_asked(), model.times_asked() == 2)
}

/// The look at the "Memory" note takes the one place of the night, so what the
/// look at the facts found is found again the next night.
fn no_place(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::of(env.workspace()?, &model)?;
    kim.set("timezone", json!(zone_at(2..8)?))?;
    kim.set("memory_tidy", json!(true))?;
    let memory = kim.note("Memory", "- Plays chess\n- Rides a bike\n- plays chess")?;
    age(&kim, &memory, 10)?;
    write(&kim, "First", "I work at Globex", 20)?;
    write(&kim, "Second", "I work at Globex Ltd", 0)?;
    for cards_then in [1, 2] {
        model.will_call(vec![change("same", 1, 2)]);
        night(&kim)?;
        expect(
            "the calls",
            model.times_asked(),
            model.times_asked() == cards_then,
        )?;
        let waiting = cards(&kim)?;
        expect("the cards", &waiting, waiting.len() == cards_then)?;
    }
    Ok(())
}
