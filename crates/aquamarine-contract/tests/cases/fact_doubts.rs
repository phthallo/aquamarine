//! "Still true?" about a fact that a newer one casts doubt on
//! (`routes/ai/fact_doubts.rs`).
use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::about::read_facts;
use super::meetings::{Model, expect};
use super::member_questions::{Member, zone_at};
use super::memory_tidy::{age, decide, look, waiting};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("fact-doubts/asked-once", asked_once),
    case("fact-doubts/an-answer-outlives-its-note", outlives_its_note),
];

const GYM: &str = "My gym is the one in Newtown";

/// Makes the next look read everything again, and looks.
fn night(kim: &Member) -> Outcome {
    kim.ws.env.exec(
        sqlx::query(
            "UPDATE memberships SET conflicts_checked_on = NULL, conflicts_read_to = NULL \
             WHERE user_id = $1",
        )
        .bind(kim.ws.user_id),
    )?;
    look(kim, "NoteConflictsDueJob", "NoteConflictsJob")
}

/// The gyms on the member's list, with whether each is over, and whether
/// `about` gives one as doubtful.
fn gym(kim: &Member) -> Result<(Vec<Value>, bool), String> {
    let of = |answer: &Value| -> Vec<Value> {
        let facts = answer["facts"].as_array().cloned().unwrap_or_default();
        let gym = facts.into_iter().filter(|f| f["relation"] == "goes_to");
        gym.collect()
    };
    let list = kim.ws.get("/facts?ref=me")?;
    list.status(200)?;
    let told = super::about::about(&kim.ws, &kim.ws.token, "me")?;
    told.status(200)?;
    let doubted = |fact: &Value| fact["maybe_outdated"]["because"] == "lives in Hobart";
    Ok((of(&list.body), of(&told.body).iter().any(doubted)))
}

/// An answer about a fact that two notes state stays when the one it was given
/// on is deleted.
fn outlives_its_note(env: &Env) -> Outcome {
    let model = Model::start()?;
    let changes: Vec<Value> = (1..=9)
        .map(|note| {
            json!({ "item": 1, "note": note, "quote": "I moved to Hobart", "text": "",
                "change": "You live in Hobart now." })
        })
        .collect();
    model.will_call(vec![("tidy", json!({ "changes": changes }))]);
    let kim = Member::of(env.workspace()?, &model)?;
    kim.set("timezone", json!(zone_at(2..8)?))?;
    kim.set("note_conflicts", json!(true))?;
    let other = kim.note("Old week", GYM)?;
    age(&kim, &other, 25)?;
    let asked = kim.note("Week", GYM)?;
    age(&kim, &asked, 20)?;
    kim.note("Moving", "I moved to Hobart")?;
    read_facts(env)?;
    night(&kim)?;
    let cards = waiting(&kim)?;
    expect("the cards", &cards, cards.len() == 1)?;
    decide(&kim, &cards[0], "reject")?.status(200)?;
    let page = format!("/pages/{asked}");
    kim.ws
        .post(&format!("{page}/archive"), json!({}))?
        .status(200)?;
    kim.ws.delete(&page)?.status(204)?;
    let (gyms, doubted) = gym(&kim)?;
    expect("the other line", &gyms, gyms.len() == 1 && !doubted)?;
    night(&kim)?;
    expect("the cards later", waiting(&kim)?, waiting(&kim)?.is_empty())
}

/// A question that was answered or ran out never comes again. "Keep" takes the
/// mark away, "Not any more" ends the fact, and "Not right" counts over both,
/// until its Undo.
fn asked_once(env: &Env) -> Outcome {
    let model = Model::start()?;
    let changes: Vec<Value> = (1..=9)
        .map(|note| {
            json!({ "item": 1, "note": note, "quote": "I moved to Hobart", "text": "",
                "change": "You live in Hobart now." })
        })
        .collect();
    for how in ["reject", "apply", "nothing"] {
        let kim = Member::of(env.workspace()?, &model)?;
        kim.set("timezone", json!(zone_at(2..8)?))?;
        kim.set("note_conflicts", json!(true))?;
        let old = kim.note("Week", GYM)?;
        age(&kim, &old, 20)?;
        kim.note("Moving", "I moved to Hobart")?;
        read_facts(env)?;
        expect("the mark", gym(&kim)?, gym(&kim)?.1)?;
        model.will_call(vec![("tidy", json!({ "changes": changes }))]);
        let before = model.times_asked();
        night(&kim)?;
        expect(
            "the call",
            model.prompt(),
            model.times_asked() == before + 1,
        )?;
        let cards = waiting(&kim)?;
        expect("the cards", &cards, cards.len() == 1)?;
        let card = &cards[0];
        expect(
            "the card",
            card,
            card["tool"] == "facts_end"
                && card["summary"] == json!(format!("Mark “{GYM}” as no longer true")),
        )?;
        match how {
            "nothing" => {
                env.exec(
                    sqlx::query(
                        "UPDATE ai_actions SET memory = jsonb_set(memory, '{at}', \
                         to_jsonb((memory ->> 'at')::bigint - 7 * 86400000000)) \
                         WHERE account_id = $1 AND memory ? 'fact'",
                    )
                    .bind(kim.ws.account_id),
                )?;
                expect("after a week", waiting(&kim)?, waiting(&kim)?.is_empty())?;
                decide(&kim, card, "apply")?.status(409)?;
            }
            how => {
                decide(&kim, card, how)?.status(200)?;
                // Another device.
                decide(&kim, card, how)?.status(409)?;
            }
        }
        let (gyms, doubted) = gym(&kim)?;
        let ended = how == "apply";
        expect(
            how,
            (&gyms, doubted),
            gyms.len() == 1
                && (gyms[0]["earlier"] == true) == ended
                && doubted == (how == "nothing"),
        )?;
        let key = gyms[0]["key"].as_str().unwrap_or_default();
        let answer = format!("/facts/answers/{key}");
        let kept = gym(&kim)?;
        kim.ws.put(&answer, json!({ "ref": "me" }))?.status(204)?;
        let hidden = gym(&kim)?;
        expect("after Not right", &hidden, hidden.0.is_empty())?;
        kim.ws.delete(&answer)?.status(204)?;
        // A second Undo takes no other answer back.
        kim.ws.delete(&answer)?.status(204)?;
        let back = gym(&kim)?;
        expect("after its Undo", &back, back == kept)?;

        night(&kim)?;
        // Also once history has nothing of it, and in another note.
        env.exec(sqlx::query("DELETE FROM ai_runs WHERE account_id = $1").bind(kim.ws.account_id))?;
        let again = kim.note("Again", &format!("Rain today\n\n{GYM}"))?;
        age(&kim, &again, 10)?;
        read_facts(env)?;
        night(&kim)?;
        expect("the cards later", waiting(&kim)?, waiting(&kim)?.is_empty())?;
        expect("the calls", how, model.times_asked() == before + 1)?;
        if ended {
            kim.note("New year", GYM)?;
            read_facts(env)?;
            let (gyms, _) = gym(&kim)?;
            let now = gyms.iter().filter(|fact| fact["earlier"] != true).count();
            expect("written anew", &gyms, now == 1 && gyms.len() == 2)?;
        }
    }
    Ok(())
}
