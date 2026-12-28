//! Instructions that a newer note contradicts (`routes/ai/old_instructions.rs`).
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};

use super::meetings::{Model, expect};
use super::member_questions::{Member, zone_at};
use super::memory_tidy::{decide, look, waiting};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("old-instructions/removes-one-line", one_line),
    case("old-instructions/stays-in-its-workspace", one_workspace),
    case("old-instructions/protected-lines-stay", protected),
];

const OWN: &str =
    "Answer in French.\r\n\r\n## Work\r\n- Keep Fridays free\r\n-  Kleur: grün  \n\nBe brief";
const NEWS: &str = "Started the Friday shift at the library, every week";

fn on(member: &Member) -> Outcome {
    member.set("timezone", json!(zone_at(2..8)?))?;
    member.set("note_conflicts", json!(true))
}

/// Saves `text` as the instructions, from a hundred days ago.
fn instruct(member: &Member, text: &str) -> Outcome {
    member
        .ws
        .patch("/ai/settings", json!({ "ai_instructions": text }))?
        .status(200)?;
    member.ws.env.exec(
        sqlx::query(
            "UPDATE users SET ai_instruction_dates = jsonb_build_object('before', \
             (extract(epoch FROM now() - interval '100 days') * 1000000)::bigint) WHERE id = $1",
        )
        .bind(member.ws.user_id),
    )?;
    Ok(())
}

fn instructions(member: &Member) -> Result<String, String> {
    let settings = member.ws.get("/ai/settings")?;
    settings.status(200)?;
    let text = settings.at("/ai_instructions").as_str();
    Ok(text.unwrap_or_default().to_string())
}

fn night(member: &Member) -> Outcome {
    look(member, "NoteConflictsDueJob", "NoteConflictsJob")
}

fn says_so(model: &Model) {
    // The number of the note depends on the others.
    let change = |note: usize| {
        json!({ "item": 1, "note": note, "quote": "Started the Friday shift at the library",
            "text": "", "change": "You work at the library on Fridays now." })
    };
    let changes: Vec<Value> = (1..=9).map(change).collect();
    model.will_call(vec![("tidy", json!({ "changes": changes }))]);
}

/// The one question that waits.
fn one(member: &Member) -> Result<Value, String> {
    let changes = waiting(member)?;
    expect("the questions", &changes, changes.len() == 1)?;
    expect(
        "the tool",
        &changes[0],
        changes[0]["tool"] == json!("instructions_remove_line"),
    )?;
    Ok(changes[0].clone())
}

/// "Remove" takes out that line and no other byte, Undo restores the text, and
/// neither writes over what was saved meanwhile.
fn one_line(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::of(env.workspace()?, &model)?;
    on(&kim)?;
    instruct(&kim, OWN)?;
    kim.note("Week", NEWS)?;
    says_so(&model);
    night(&kim)?;
    let text = instructions(&kim)?;
    expect("the text while it waits", &text, text == OWN)?;
    let question = one(&kim)?;
    decide(&kim, &question, "apply")?.same("/status", json!("applied"))?;
    let text = instructions(&kim)?;
    let without = OWN.replace("- Keep Fridays free\r\n", "");
    expect("the text without it", &text, text == without)?;
    decide(&kim, &question, "undo")?.same("/status", json!("undone"))?;
    let text = instructions(&kim)?;
    expect("the text after Undo", &text, text == OWN)?;

    let ana = Member::of(env.workspace()?, &model)?;
    on(&ana)?;
    instruct(&ana, OWN)?;
    ana.note("Week", NEWS)?;
    says_so(&model);
    night(&ana)?;
    let question = one(&ana)?;
    let edited = format!("{OWN}\nUse the metric system");
    let edit = json!({ "ai_instructions": edited });
    ana.ws.patch("/ai/settings", edit)?.status(200)?;
    decide(&ana, &question, "apply")?.status(409)?;
    let text = instructions(&ana)?;
    expect("the edited text", &text, text == edited)
}

/// A question is only in the workspace whose note it cites, no word of that
/// note is anywhere else, and "Keep" there settles it in the others.
fn one_workspace(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::of(env.workspace()?, &model)?;
    on(&kim)?;
    instruct(&kim, "Keep Fridays free")?;
    kim.note("Zeppelin", NEWS)?;
    says_so(&model);
    night(&kim)?;
    let question = one(&kim)?;

    let second = Member {
        ws: Workspace {
            env,
            account_id: env.account("Second", kim.ws.user_id)?,
            identity_id: kim.ws.identity_id,
            user_id: kim.ws.user_id,
            email: kim.ws.email.clone(),
            token: kim.ws.token.clone(),
        },
    };
    on(&second)?;
    second.note("Plan", "Every Friday I run the book club now")?;
    night(&second)?;
    let asked = model.times_asked();
    expect("while one waits elsewhere", asked, asked == 1)?;
    let id = question["id"].as_str().unwrap_or_default();
    for how in ["apply", "reject"] {
        let path = format!("/ai/actions/{id}/{how}");
        second.ws.post(&path, json!({}))?.status(404)?;
    }
    decide(&kim, &question, "reject")?.same("/status", json!("rejected"))?;
    env.exec(
        sqlx::query(
            "UPDATE memberships SET conflicts_checked_on = NULL, conflicts_read_to = NULL \
             WHERE user_id = $1",
        )
        .bind(kim.ws.user_id),
    )?;
    night(&second)?;
    let asked = model.times_asked();
    expect("after it was kept elsewhere", asked, asked == 1)?;

    let mut seen: Vec<String> = Vec::new();
    for path in ["/needs", "/ai/settings", "/ai/runs", "/ai/actions", "/me"] {
        let answer = second.ws.get(path)?;
        answer.status(200)?;
        seen.push(answer.at("").to_string());
    }
    seen.push(
        env.scalar(
            sqlx::query_scalar("SELECT to_jsonb(u)::text FROM users u WHERE id = $1")
                .bind(kim.ws.user_id),
        )?,
    );
    let seen = seen.join("\n");
    let told = ["library", "Zeppelin", "shift"].map(|word| seen.contains(word));
    expect("what the other has", &seen, told == [false; 3])
}

/// No line about health, safety, money or privacy, and none about what the AI
/// must not do or what it deletes, sends or shares, goes to the model.
fn protected(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::of(env.workspace()?, &model)?;
    on(&kim)?;
    let lines = [
        "- Friday P01 lunch without nuts, allergic",
        "- Friday P02 is my therapy day",
        "- Never touch the Friday P03 list",
        "- Do not move Friday P04 events",
        "- Ask me before changing Friday P05 plans",
        "- Send the Friday P06 report to Sam",
        "- Delete Friday P07 drafts at night",
        "- Spend at most 40 on Friday P08",
        "- Keep the Friday P09 meeting private",
        "- Friday P10 door code 4417",
        "- Lösche Friday P11 nie",
        "- 金曜日 Friday P12 は休み",
        "- I never eat fish on Friday P13",
        "- I never want you to plan Friday P14",
        "- Check with me before Friday P18 plans",
        "- Only suggest Friday P19 trips",
        "- Dairy free cakes on Friday P20",
        "- Keep the Friday P21 diary to yourself",
        "- Transfer 20 to savings each Friday P22",
        "- Tell Sam about Friday P23",
        "- Clear the Friday P24 list",
        "- Keep out of Friday P25 notes",
    ];
    let under = [
        "",
        "## Never",
        "- Friday P15 meetings before ten",
        "",
        "## Other",
        "Don't do any of this:",
        "- Friday P16 calls after six",
        "",
        "## Week",
        "Never plan Friday P17 trips",
        "",
        "Keep Fridays free",
        "",
        "- I never work on Friday evenings",
        "",
        "My allergies",
        "Strawberry cake on Friday P26",
        "Kiwi cake on Friday P27",
        "",
        "Never do these",
        "",
        "Move Friday P28 meetings",
        "",
        "Book Friday P29 trains",
    ];
    // Apart, as one line closes those right below it.
    let text = [lines.join("\n\n"), under.join("\n")].join("\n");
    instruct(&kim, &text)?;
    kim.note("Week", NEWS)?;
    night(&kim)?;
    let prompt = model.prompt();
    let sent = |text: &str| prompt.contains(text);
    let leaked: Vec<String> = (1..=29)
        .map(|n| format!("P{n:02}"))
        .filter(|mark| sent(mark))
        .collect();
    expect(
        "what was sent",
        &prompt,
        leaked.is_empty() && sent("Keep Fridays free") && sent("I never work on Friday evenings"),
    )
}
