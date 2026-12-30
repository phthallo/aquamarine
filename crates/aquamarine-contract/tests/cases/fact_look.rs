//! "Find facts in my notes" (`routes/ai/fact_look.rs`).
use aquamarine_contract::{Env, Outcome};
use serde_json::json;

use super::about::read_facts;
use super::meetings::{Model, expect};
use super::member_questions::{Member, zone_at};
use super::memory_tidy::look;
use super::{Case, case};

pub const CASES: &[Case] = &[case("fact-look/sends-a-line-once", sends_a_line_once)];

const HOME: &str = "My new home is in Hobart";

/// Runs the look as if none had been made today.
fn night(kim: &Member) -> Outcome {
    kim.ws.env.exec(
        sqlx::query("UPDATE memberships SET facts_asked_on = NULL WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    look(kim, "FactLookDueJob", "FactLookJob")
}

/// Nothing is sent while the switch is off, before and after. A line goes once,
/// also after it was moved to another note and the switch was turned on again,
/// and what was found in it stays.
fn sends_a_line_once(env: &Env) -> Outcome {
    let model = Model::start()?;
    let fact = json!({ "line": 1, "about": "me", "relation": "lives_in", "value": "Hobart",
        "when": "", "quote": HOME });
    model.will_call(vec![("facts", json!({ "facts": [fact], "clashes": [] }))]);
    let kim = Member::of(env.workspace()?, &model)?;
    kim.set("timezone", json!(zone_at(2..8)?))?;
    kim.note("Week", &format!("{HOME}\n\nThe diagnosis is in Hobart too"))?;
    let week = kim.note("Moving", &format!("Boxes everywhere.\n\n- {HOME}"))?;
    let asked =
        |what: &str, times: usize| expect(what, model.times_asked(), model.times_asked() == times);
    read_facts(env)?;
    night(&kim)?;
    asked("while off", 0)?;

    kim.set("fact_look", json!(true))?;
    night(&kim)?;
    asked("once on", 1)?;
    let prompt = model.prompt();
    expect(
        "what was sent",
        &prompt,
        prompt.matches(HOME).count() == 1
            && !prompt.contains("diagnosis")
            && !prompt.contains("Boxes"),
    )?;
    let lives_in = || {
        let list = kim.ws.get("/facts?ref=me")?;
        list.status(200)?;
        let found = &list.body["facts"];
        expect(
            "the facts",
            found,
            found.as_array().is_some_and(|facts| facts.len() == 1) && found[0]["value"] == "Hobart",
        )
    };
    lives_in()?;

    kim.set("fact_look", json!(false))?;
    let body = format!("- {HOME}\n\nBoxes everywhere, still.");
    kim.ws
        .patch(&format!("/pages/{week}"), json!({ "body": body }))?
        .status(200)?;
    kim.note("Other", HOME)?;
    read_facts(env)?;
    night(&kim)?;
    asked("while off again", 1)?;
    lives_in()?;
    kim.set("fact_look", json!(true))?;
    night(&kim)?;
    asked("once on again", 1)
}
