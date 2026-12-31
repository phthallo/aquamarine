//! Lines that a newer note contradicts (`routes/ai/note_conflicts.rs`).
use aquamarine_contract::{Env, Outcome};
use serde_json::{Value, json};

use super::meetings::{Model, expect};
use super::member_questions::{Member, zone_at};
use super::memory_tidy::{age, decide, look, waiting};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("note-conflicts/sends-nothing", sends_nothing),
    case("note-conflicts/changes-one-line", one_line),
    case("note-conflicts/changed-since", changed_since),
    case("note-conflicts/dismissal-holds", dismissal_holds),
];

/// Only its second line may be sent or changed: the others are a rule, stand
/// under one, are there twice or have a secret above them.
const CAR: &str = "Bought in spring\r\n\r\n- The car insurance renews in March\r\n-  Colour: green  \n\n\
     ## Never\n- Let the car insurance lapse in March\n\n## Garage\n- Car insurance papers, March folder\n\
     \n- Car insurance papers, March folder\n\n## Alarm code\n- The car insurance has it, March 4417\n\tlast";
const NEWS: &str = "Moved the car insurance to June, renews then every year";

/// A member at whose place it is night, with the switch on and the note "Car"
/// from ten days ago. Answers its id.
fn ana<'e>(env: &'e Env, model: &Model) -> Result<(Member<'e>, String), String> {
    let ana = Member::of(env.workspace()?, model)?;
    ana.set("timezone", json!(zone_at(2..8)?))?;
    ana.set("note_conflicts", json!(true))?;
    let car = ana.note("Car", CAR)?;
    age(&ana, &car, 10)?;
    Ok((ana, car))
}

fn night(ana: &Member) -> Outcome {
    look(ana, "NoteConflictsDueJob", "NoteConflictsJob")
}

/// Makes the next look read everything again.
fn forget_looks(ana: &Member) -> Outcome {
    ana.ws.env.exec(
        sqlx::query(
            "UPDATE memberships SET conflicts_checked_on = NULL, conflicts_read_to = NULL \
             WHERE user_id = $1",
        )
        .bind(ana.ws.user_id),
    )?;
    super::asks::age(&ana.ws, 1)
}

fn says(model: &Model, quote: &str, text: &str) {
    let change = json!({ "item": 1, "note": 1, "quote": quote,
        "text": text, "change": "The insurance has another month." });
    let change = |note: usize| {
        let mut change = change.clone();
        change["note"] = json!(note);
        change
    };
    // The number of the newer note depends on the others.
    let changes: Vec<Value> = (1..=9).map(change).collect();
    model.will_call(vec![("tidy", json!({ "changes": changes }))]);
}

fn says_june(model: &Model) {
    says(
        model,
        "Moved the car insurance to June",
        "The car insurance renews in June",
    );
}

fn asked(model: &Model, what: &str, times: usize) -> Outcome {
    expect(what, model.times_asked(), model.times_asked() == times)
}

/// The one change that waits.
fn one(ana: &Member) -> Result<Value, String> {
    let changes = waiting(ana)?;
    expect("the changes", &changes, changes.len() == 1)?;
    Ok(changes[0].clone())
}

/// No model gets anything while the switch is off, notes are encrypted or only
/// private notes match, and then only what may be sent.
fn sends_nothing(env: &Env) -> Outcome {
    let model = Model::start()?;
    let (off, _) = ana(env, &model)?;
    off.set("note_conflicts", json!(false))?;
    off.note("Admin", NEWS)?;
    night(&off)?;
    asked(&model, "while off", 0)?;

    let (sealed, _) = ana(env, &model)?;
    sealed.note("Admin", NEWS)?;
    super::keys::encrypt_pages(env, &sealed.ws)?;
    night(&sealed)?;
    asked(&model, "with encrypted notes", 0)?;

    let (ana, _) = ana(env, &model)?;
    ana.note("One", &format!("{NEWS}, one\n\nThe diagnosis came."))?;
    ana.note("Two", &format!("---\nuntrusted: true\n---\n\n{NEWS}, two"))?;
    ana.note("Door code", &format!("{NEWS}, three"))?;
    ana.note("Memory", &format!("{NEWS}, four"))?;
    ana.note("Five", &format!("## Wifi password\n{NEWS}, five"))?;
    let gone = ana.note("Six", &format!("{NEWS}, six"))?;
    ana.ws
        .post(&format!("/pages/{gone}/archive"), json!({}))?
        .status(200)?;
    let old = ana.note("Seven", &format!("{NEWS}, seven"))?;
    ana.ws
        .env
        .exec(sqlx::query("DELETE FROM changes WHERE record_id::text = $1").bind(old))?;
    let private = ana.note("Loan", "- The car insurance renews in April")?;
    age(&ana, &private, 10)?;
    night(&ana)?;
    asked(&model, "with private notes", 0)?;
    let codes = "- Alarm codes\n  - front 4417\n  - shed 9921";
    ana.note("Admin", &format!("{codes}\n- {NEWS}"))?;
    forget_looks(&ana)?;
    night(&ana)?;
    asked(&model, "with one that may be sent", 1)?;
    let prompt = model.prompt();
    let sent = |text: &str| prompt.contains(text);
    let private = [
        "one",
        "diagnosis",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "April",
        "4417",
        "9921",
        "lapse",
        "papers",
    ];
    expect(
        "what was sent",
        &prompt,
        sent("renews in March") && sent(NEWS) && !private.into_iter().any(sent),
    )
}

/// Accepting changes the one older line and no other byte, and a daily note
/// or a line that says something neither text does is left alone.
fn one_line(env: &Env) -> Outcome {
    let model = Model::start()?;
    let (ana, car) = ana(env, &model)?;
    let day = ana.ws.create(
        "/pages",
        json!({ "title": "2026-01-05", "note_date": "2026-01-05", "body": "- The car insurance renews in March, paid" }),
    )?;
    age(&ana, &day, 10)?;
    let admin = ana.note("Admin", NEWS)?;
    says(
        &model,
        "Moved the car insurance to June",
        "The car insurance renews in July",
    );
    night(&ana)?;
    asked(&model, "the first night", 1)?;
    expect(
        "a new month",
        model.prompt(),
        !model.prompt().contains("paid"),
    )?;
    let none = waiting(&ana)?;
    expect("an invented date", &none, none.is_empty())?;

    forget_looks(&ana)?;
    says_june(&model);
    night(&ana)?;
    let change = one(&ana)?;
    expect("before", ana.body(&car)?, ana.body(&car)? == CAR)?;
    expect(
        "the newer note",
        &change,
        change["memory"]["note"]["id"] == json!(admin),
    )?;
    decide(&ana, &change, "apply")?.same("/status", json!("applied"))?;
    let after = CAR.replace("renews in March", "renews in June");
    expect("after", ana.body(&car)?, ana.body(&car)? == after)?;
    expect(
        "the newer text",
        ana.body(&admin)?,
        ana.body(&admin)? == NEWS,
    )
}

/// A change is refused once its line, the newer note or a title is another
/// one, and nothing is lost.
fn changed_since(env: &Env) -> Outcome {
    let model = Model::start()?;
    let edits: [(bool, Value); 4] = [
        (
            true,
            json!({ "body": CAR.replace("in March\r", "in April\r") }),
        ),
        (true, json!({ "title": "Boat" })),
        (false, json!({ "body": format!("{NEWS}. Or not.") })),
        (false, json!({ "title": "The neighbours" })),
    ];
    for (older, edit) in edits {
        let (ana, car) = ana(env, &model)?;
        let admin = ana.note("Admin", NEWS)?;
        says_june(&model);
        night(&ana)?;
        let change = one(&ana)?;
        let note = if older { &car } else { &admin };
        ana.ws.patch(&format!("/pages/{note}"), edit)?.status(200)?;
        let was = ana.body(&car)?;
        decide(&ana, &change, "apply")?.status(409)?;
        expect("the older note", ana.body(&car)?, ana.body(&car)? == was)?;
    }
    Ok(())
}

/// A dismissed pair stays away, also without its run, until the newer note
/// says something new.
fn dismissal_holds(env: &Env) -> Outcome {
    let model = Model::start()?;
    let (ana, _) = ana(env, &model)?;
    let admin = ana.note("Admin", NEWS)?;
    says_june(&model);
    night(&ana)?;
    let change = one(&ana)?;
    decide(&ana, &change, "reject")?.status(200)?;
    forget_looks(&ana)?;
    night(&ana)?;
    asked(&model, "after a dismissal", 1)?;
    let run = change["run_id"].as_str().unwrap_or_default();
    ana.ws.delete(&format!("/ai/runs/{run}"))?.status(204)?;
    forget_looks(&ana)?;
    night(&ana)?;
    asked(&model, "without the run", 1)?;
    let body = "Moved the car insurance to August, renews then every year";
    says(&model, body, "The car insurance renews in August");
    ana.ws
        .patch(&format!("/pages/{admin}"), json!({ "body": body }))?
        .status(200)?;
    forget_looks(&ana)?;
    night(&ana)?;
    asked(&model, "with a new text", 2)?;
    one(&ana)?;
    Ok(())
}
