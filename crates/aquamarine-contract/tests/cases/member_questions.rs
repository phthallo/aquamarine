//! Questions about the member (`routes/ai/member_questions.rs`).
use std::time::{Duration, Instant};

use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use chrono::Timelike;
use serde_json::{Value, json};

use super::meetings::{Model, expect};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("member-questions/asked-answered-and-undone", one_question),
    case("member-questions/no-model-without-a-reason", no_reason),
    case("member-questions/pace", pace),
    case("member-questions/dismissed-and-ignored", dismissed),
    case("member-questions/memory-note", memory),
    case("member-questions/person", person),
    case("member-questions/deleted-while-it-waits", deleted),
    case("member-questions/switched-off", switched_off),
    case("member-questions/two-members", two_members),
    case("member-questions/encrypted", encrypted),
    case("member-questions/two-devices", two_devices),
    case("member-questions/limits-and-failures", limits),
    case("member-questions/two-workspaces", two_workspaces),
    case("member-questions/sensitive-notes", sensitive_notes),
    case("member-questions/secrets", secrets),
    case("member-questions/chores-come-last", chores),
    case("member-questions/ignored", ignored),
    case("member-questions/two-wait-after-undo", two_wait),
    case("member-questions/common-words", common_words),
    case("member-questions/project-with-a-note", project_with_a_note),
    case("member-questions/sensitive-option", sensitive_option),
    case("member-questions/leaves-a-worker-free", worker_free),
];

const PEOPLE: &str = "/extensions/people/records/people";

/// A zone without summer time where it is now between these hours.
fn zone_at(hours: std::ops::Range<u32>) -> Result<&'static str, String> {
    [
        ("Pacific/Pago_Pago", -11),
        ("Pacific/Honolulu", -10),
        ("America/Phoenix", -7),
        ("America/Bogota", -5),
        ("America/Sao_Paulo", -3),
        ("UTC", 0),
        ("Asia/Karachi", 5),
        ("Asia/Bangkok", 7),
        ("Asia/Tokyo", 9),
        ("Pacific/Guadalcanal", 11),
    ]
    .into_iter()
    .find(|(_, ahead)| {
        let there = chrono::Utc::now() + chrono::TimeDelta::hours(*ahead);
        hours.contains(&there.hour())
    })
    .map(|(name, _)| name)
    .ok_or_else(|| format!("no zone has {hours:?} now"))
}

struct Member<'e> {
    ws: Workspace<'e>,
}

impl<'e> Member<'e> {
    /// A member for ten days, at whose place it is day.
    fn new(env: &'e Env, model: &Model) -> Result<Self, String> {
        let kim = Self::of(env.workspace()?, model)?;
        kim.set("timezone", json!(zone_at(12..18)?))?;
        Ok(kim)
    }

    fn of(ws: Workspace<'e>, model: &Model) -> Result<Self, String> {
        ws.env.exec(
            sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id),
        )?;
        ws.env.exec(
            sqlx::query("UPDATE memberships SET created_at = created_at - interval '10 days' WHERE user_id = $1")
                .bind(ws.user_id),
        )?;
        ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{}/v1", model.port), "model": "llama3", "selected": true }),
        )?;
        Ok(Self { ws })
    }

    fn set(&self, key: &str, value: Value) -> Outcome {
        self.ws
            .patch("/me", json!({ "preferences": { key: value } }))?
            .status(200)
    }

    fn note(&self, title: &str, body: &str) -> Result<String, String> {
        self.ws
            .create("/pages", json!({ "title": title, "body": body }))
    }

    /// Notes about nothing in particular, enough for a first question.
    fn some_notes(&self) -> Outcome {
        for n in 1..=5 {
            self.note(&format!("Day {n}"), &format!("Rain, walk number {n}."))?;
        }
        Ok(())
    }

    /// A project that comes up in two notes and has no note of its own.
    fn project(&self, name: &str) -> Result<String, String> {
        let id = self.ws.create("/projects", json!({ "name": name }))?;
        for n in 1..=2 {
            self.note(
                &format!("{name} {n}"),
                &format!("Spent the evening on {name}, part {n}."),
            )?;
        }
        Ok(id)
    }

    /// Runs the hourly job and waits until the looks it queued have ended.
    fn look(&self) -> Outcome {
        run_job(self.ws.env, "MemberQuestionsDueJob", json!({}))?;
        self.looked()
    }

    /// Waits until the looks at this member have ended.
    fn looked(&self) -> Outcome {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let left: i64 = self.ws.env.scalar(
                sqlx::query_scalar(
                    "SELECT count(*) FROM queue_jobs WHERE kind = 'MemberQuestionJob' AND args ->> 'account' = $1",
                )
                .bind(self.ws.account_id.to_string()),
            )?;
            if left == 0 {
                return Ok(());
            }
            if Instant::now() > deadline {
                return Err("the look for a question did not end".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Moves what was asked and decided `days` days back.
    fn later(&self, days: i32) -> Outcome {
        for sql in [
            "UPDATE member_questions SET created_at = created_at - make_interval(days => $2), \
             decided_at = decided_at - make_interval(days => $2) WHERE user_id = $1",
            "UPDATE ai_runs SET created_at = created_at - make_interval(days => $2) WHERE user_id = $1",
            "UPDATE memberships SET questions_checked_on = questions_checked_on - $2 WHERE user_id = $1",
        ] {
            self.ws
                .env
                .exec(sqlx::query(sql).bind(self.ws.user_id).bind(days))?;
        }
        Ok(())
    }

    fn questions(&self) -> Result<Vec<Value>, String> {
        let needs = self.ws.get("/needs")?;
        needs.status(200)?;
        let items = needs.at("/items").as_array().cloned().unwrap_or_default();
        Ok(items
            .into_iter()
            .filter(|i| i["kind"] == "question")
            .collect())
    }

    fn question(&self) -> Result<Value, String> {
        let mut all = self.questions()?;
        match (all.pop(), all.is_empty()) {
            (Some(one), true) => Ok(one),
            (one, _) => Err(format!("not one question waits: {one:?} {all:?}")),
        }
    }

    fn none(&self, what: &str) -> Outcome {
        let all = self.questions()?;
        expect(what, &all, all.is_empty())
    }

    fn answer(&self, question: &Value, text: &str) -> Result<Resp, String> {
        self.ws.post(&path(question), json!({ "text": text }))
    }

    fn undo(&self, question: &Value) -> Result<Resp, String> {
        self.ws.delete(&path(question))
    }

    fn dismiss(&self, question: &Value) -> Outcome {
        let id = question["id"].as_str().unwrap_or_default();
        self.ws
            .post(&format!("/ai/runs/{id}/dismiss_question"), json!({}))?
            .status(204)
    }

    fn body(&self, page: &str) -> Result<String, String> {
        let page = self.ws.get(&format!("/pages/{page}"))?;
        page.status(200)?;
        Ok(page.at("/body").as_str().unwrap_or_default().to_string())
    }
}

fn path(question: &Value) -> String {
    let id = question["id"].as_str().unwrap_or_default();
    format!("/member_questions/{id}/answer")
}

/// Makes the model ask `text` about the first record it is shown.
fn will_ask(model: &Model, text: &str, options: Value) {
    model.will_call(vec![(
        "ask",
        json!({ "item": 1, "question": text, "options": options }),
    )]);
}

fn asked(model: &Model, what: &str, times: usize) -> Outcome {
    expect(what, model.times_asked(), model.times_asked() == times)
}

/// One question from the member's notes waits in Needs you alone, its
/// answer goes in the project's new note without a run, and Undo takes both
/// back.
fn one_question(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    let project = kim.project("Kitchen redo")?;
    will_ask(
        &model,
        "Who is the Kitchen redo for?",
        json!(["For my parents", "For us", "Other"]),
    );
    kim.look()?;
    asked(&model, "the model's calls", 1)?;
    let prompt = model.prompt();
    expect(
        "what the model was sent",
        &prompt,
        prompt.contains("Spent the evening on Kitchen redo") && !prompt.contains("Rain"),
    )?;
    let question = kim.question()?;
    let run = question["id"].as_str().unwrap_or_default().to_string();
    expect(
        "the question",
        &question,
        question["question"]
            == json!({ "text": "Who is the Kitchen redo for?", "options": ["For my parents", "For us"], "goal_id": null,
                       "about": { "ref": format!("aquamarine/project-{project}"), "title": "Kitchen redo", "shared": false },
                       "unsaved": null })
            && question["workflow_name"].is_null(),
    )?;
    // In AI history with what it asked, but not to answer there, and in no
    // other list of runs.
    let history = kim.ws.get("/ai/runs")?;
    history.same("/0/prompt", json!("A question about you"))?;
    history.same("/0/reply", json!("Who is the Kitchen redo for?"))?;
    history.same("/0/question", Value::Null)?;
    kim.ws.get("/working")?.same("/finished", json!([]))?;
    kim.ws
        .get("/ai/settings")?
        .same("/workflow_usage_today/runs", json!(1))?;
    let notified = kim.ws.get("/notifications")?;
    expect(
        "a notification",
        &notified.body,
        !notified.body.to_string().contains("Kitchen"),
    )?;

    kim.answer(&question, "  ")?.status(422)?;
    kim.answer(&question, "For my parents")?
        .same("", json!({ "saved_to": "Kitchen redo" }))?;
    let saved = kim.ws.get(&format!("/projects/{project}"))?;
    let page = saved
        .at("/page_id")
        .as_str()
        .ok_or("no note was made")?
        .to_string();
    let body = kim.body(&page)?;
    expect("the note", &body, body == "For my parents\n")?;
    kim.none("an answered question")?;
    asked(&model, "a run for the answer", 1)?;
    kim.answer(&question, "For us")?
        .refused(409, "This question was already answered or dismissed.")?;

    kim.undo(&question)?.status(204)?;
    kim.ws
        .get(&format!("/projects/{project}"))?
        .same("/page_id", Value::Null)?;
    kim.undo(&question)?.status(409)?;
    expect(
        "the question is back",
        kim.question()?["id"].clone(),
        kim.question()?["id"] == json!(run),
    )?;
    // The member's own words in the note stay when the answer is undone.
    kim.answer(&question, "For us")?.status(200)?;
    let saved = kim.ws.get(&format!("/projects/{project}"))?;
    let page = saved.at("/page_id").as_str().ok_or("no note")?.to_string();
    kim.ws
        .patch(
            &format!("/pages/{page}"),
            json!({ "body": "Budget first.\n\nFor us\n\nOak floor.\n" }),
        )?
        .status(200)?;
    kim.undo(&question)?.status(204)?;
    let body = kim.body(&page)?;
    expect(
        "the rest of the note",
        &body,
        body == "Budget first.\n\nOak floor.\n",
    )?;
    kim.answer(&question, "For us both")?.status(200)?;
    let body = kim.body(&page)?;
    expect(
        "the note with the answer",
        &body,
        body == "Budget first.\n\nOak floor.\n\nFor us both\n",
    )?;
    kim.ws
        .patch(&format!("/pages/{page}"), json!({ "body": "All new." }))?
        .status(200)?;
    kim.undo(&question)?.refused(
        409,
        "The answer was edited since, so change it where it is.",
    )
}

/// No model is asked for a member with nothing to ask about, on the first
/// day, at night, or without AI.
fn no_reason(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    will_ask(&model, "What is it for?", json!([]));
    let again = |what: &str| -> Outcome {
        kim.later(1)?;
        kim.look()?;
        asked(&model, what, 0)
    };
    kim.project("Canoe")?;
    again("fewer than five notes")?;
    kim.some_notes()?;

    // What the assistant knows already, a sensitive subject, and names from
    // outside or in quotes.
    let memory = kim.note("Memory", "Building a canoe with Ana.")?;
    again("in the memory note")?;
    kim.ws
        .patch(&format!("/pages/{memory}"), json!({ "body": "" }))?
        .status(200)?;
    let about = kim.note("Day 6", "Canoe after the doctor.")?;
    again("beside a sensitive subject")?;
    kim.ws
        .post(&format!("/pages/{about}/archive"), json!({}))?
        .status(200)?;
    let canoes: Vec<String> = kim
        .ws
        .get("/pages")?
        .body
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["title"].as_str().is_some_and(|t| t.starts_with("Canoe ")))
        .filter_map(|p| p["id"].as_str().map(str::to_string))
        .collect();
    let write = |body: &str| -> Outcome {
        for id in &canoes {
            kim.ws
                .patch(&format!("/pages/{id}"), json!({ "body": body }))?
                .status(200)?;
        }
        Ok(())
    };
    expect("the notes", &canoes, canoes.len() == 2)?;
    write("> Ask about the Canoe\n\nhttps://example.com/Canoe\n")?;
    again("only in quotes and addresses")?;
    write("---\nuntrusted: true\n---\nAsk about the Canoe.\n")?;
    again("in clipped pages")?;
    write("The Canoeist club met.")?;
    again("in other words")?;
    write("Sanded the canoe.")?;

    kim.set("timezone", json!(zone_at(21..24)?))?;
    again("at night")?;
    kim.set("timezone", json!(zone_at(12..18)?))?;
    kim.set("background_paused", json!(true))?;
    again("while all is paused")?;
    kim.set("background_paused", json!(false))?;
    kim.set("questions_about_me", json!(false))?;
    again("switched off")?;
    kim.set("questions_about_me", json!(true))?;
    let ai = |on: bool| {
        kim.ws
            .patch("/ai/settings", json!({ "ai_enabled": on }))?
            .status(200)
    };
    ai(false)?;
    again("with AI off")?;
    ai(true)?;
    let joined = |ago: &str| {
        env.exec(
            sqlx::query(
                "UPDATE memberships SET created_at = now() - $2::interval WHERE user_id = $1",
            )
            .bind(kim.ws.user_id)
            .bind(ago.to_string()),
        )
    };
    joined("20 hours")?;
    again("on the first day")?;
    joined("25 hours")?;
    kim.later(1)?;
    kim.look()?;
    asked(&model, "with a reason", 1)?;
    kim.question().map(|_| ())
}

/// One a day and three in seven days, none while one waits, and never the
/// same record or question again.
fn pace(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    let names = ["Boat", "Garden", "Shed", "Attic", "Porch"];
    for name in names {
        kim.project(name)?;
    }
    let mut told = Vec::new();
    for (calls, days) in [(1, 0), (2, 0), (3, 1)] {
        kim.later(days)?;
        will_ask(
            &model,
            &format!("What makes number {calls} matter?"),
            json!([]),
        );
        kim.look()?;
        asked(&model, "a call a day", calls)?;
        let question = kim.question()?;
        told.push(question["question"]["about"]["title"].clone());
        kim.look()?;
        asked(&model, "a second look the same day", calls)?;
        if calls == 1 {
            kim.later(1)?;
            kim.look()?;
            asked(&model, "while one waits", calls)?;
        }
        kim.answer(&question, "It was my idea")?.status(200)?;
        kim.none("a follow-up question")?;
        if calls > 1 {
            kim.look()?;
            asked(&model, "after the answer", calls)?;
        }
    }
    expect(
        "asked about",
        &told,
        told[0] != told[1] && told[1] != told[2] && told[0] != told[2],
    )?;
    let prompt = model.prompt();
    let earlier = told[0].as_str().unwrap_or("-");
    expect(
        "the last call",
        &prompt,
        prompt.contains("What makes number 1 matter?")
            && !prompt.contains(&format!("evening on {earlier}")),
    )?;
    kim.later(2)?;
    kim.look()?;
    asked(&model, "a fourth within seven days", 3)?;
    kim.later(3)?;
    will_ask(&model, "What makes number 3 matter?", json!([]));
    kim.look()?;
    asked(&model, "a week after the first", 4)?;
    kim.none("the same question in other words")?;
    // An extension's question of today is the one the day has.
    kim.later(1)?;
    let today: String = env.scalar(
        sqlx::query_scalar(
            "SELECT ((now() AT TIME ZONE (a.preferences ->> 'timezone'))::date)::text FROM accounts a WHERE a.id = $1",
        )
        .bind(kim.ws.account_id),
    )?;
    kim.set(
        "extension_state",
        json!({ "personal": { "tray": { "notNow": 0, "days": [today] } } }),
    )?;
    kim.look()?;
    asked(&model, "a day an extension asked", 4)
}

/// Two dismissals in a row pause it for a week. A question ignored for seven
/// days is one of them.
fn dismissed(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    for name in ["Boat", "Garden", "Shed", "Attic"] {
        kim.project(name)?;
    }
    will_ask(&model, "What makes the first matter?", json!([]));
    kim.look()?;
    let first = kim.question()?;
    kim.dismiss(&first)?;
    kim.none("a dismissed question")?;
    kim.answer(&first, "Late")?.status(409)?;
    // The member can delete the run; what was dismissed stays known.
    let id = first["id"].as_str().unwrap_or_default();
    kim.ws.delete(&format!("/ai/runs/{id}"))?.status(204)?;
    kim.later(1)?;
    will_ask(&model, "Why keep the second?", json!([]));
    kim.look()?;
    asked(&model, "after one dismissal", 2)?;
    let first_name = first["question"]["about"]["title"]
        .as_str()
        .unwrap_or("-")
        .to_string();
    let prompt = model.prompt();
    expect(
        "the dismissed one",
        &prompt,
        !prompt.contains(&format!("evening on {first_name}")),
    )?;
    kim.question()?;
    kim.later(8)?;
    kim.none("an ignored question")?;
    kim.look()?;
    asked(&model, "in the pause", 2)?;
    kim.later(5)?;
    kim.look()?;
    asked(&model, "at the end of the pause", 2)?;
    kim.later(1)?;
    will_ask(&model, "How did the third start?", json!([]));
    kim.look()?;
    asked(&model, "after the pause", 3)?;
    kim.question().map(|_| ())
}

/// An answer about the member goes in their Memory note, which it never
/// cuts: when that is full, the card keeps the answer.
fn memory(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    let swim = kim.ws.create(
        "/tasks",
        json!({ "title": "Swim at 市民プール", "due_on": "2030-01-07", "recurrence": "weekly" }),
    )?;
    for n in 1..=2 {
        kim.note(
            &format!("週{n}"),
            &format!("今日はSwim at 市民プールに行った。{n}"),
        )?;
    }
    will_ask(
        &model,
        "どうして市民プールで泳ぐのが好きですか？",
        json!([]),
    );
    kim.look()?;
    let question = kim.question()?;
    expect(
        "the question",
        &question,
        question["question"]["about"]["ref"] == json!(format!("aquamarine/task-{swim}")),
    )?;
    kim.answer(&question, "朝は静かだから")?
        .same("/saved_to", json!("Memory"))?;
    let found = kim.ws.get("/pages")?;
    let memory = found
        .body
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| p["title"] == "Memory")
        .and_then(|p| p["id"].as_str())
        .ok_or("no Memory note")?
        .to_string();
    let line = "- Swim at 市民プール: 朝は静かだから";
    let body = kim.body(&memory)?;
    expect("the Memory note", &body, body == format!("{line}\n"))?;
    kim.undo(&question)?.status(204)?;

    let own = "x".repeat(1_990);
    let memory = kim.note("Memory", &own)?;
    let full = kim.answer(&question, "朝は静かだから")?;
    full.refused(409, "Your Memory note is full.")?;
    full.same("/code", json!("no_room"))?;
    full.same("/page", json!(memory))?;
    // Kept with the question, until that goes.
    kim.later(6)?;
    expect(
        "the kept answer",
        kim.question()?,
        kim.question()?["question"]["unsaved"]
            == json!({ "text": "朝は静かだから", "why": "Your Memory note is full.", "page": memory }),
    )?;
    let body = kim.body(&memory)?;
    expect("the full note", &body, body == own)?;
    let write = |body: &str| {
        kim.ws
            .patch(&format!("/pages/{memory}"), json!({ "body": body }))?
            .status(200)
    };
    write("- Tea, no milk\n")?;
    kim.answer(&question, "朝は静かだから")?.status(200)?;
    let body = kim.body(&memory)?;
    expect(
        "the note with room",
        &body,
        body == format!("- Tea, no milk\n{line}\n"),
    )?;
    kim.undo(&question)?.status(204)?;
    write(&own)?;
    kim.answer(&question, "朝は静かだから")?.status(409)?;
    kim.later(1)?;
    kim.none("an answer without room after seven days")
}

/// How the member knows someone goes on that person, also when another record
/// of them was merged into this one meanwhile.
fn person(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    super::extensions::install(&kim.ws, "people")?;
    kim.some_notes()?;
    let long = "Wilhelmina Featherstonehaugh-Cholmondeley the Younger";
    let add = |data: Value| kim.ws.create(PEOPLE, json!({ "data": data }));
    let mina = add(json!({ "name": long, "company": "Studio" }))?;
    // Known already, so never asked about.
    add(json!({ "name": "Priya", "close": { "kind": "Sister" } }))?;
    for n in 1..=3 {
        kim.note(
            &format!("Lunch {n}"),
            &format!("Lunch with [{long}](aquamarine:people/{mina}) and Priya, {n}."),
        )?;
    }
    will_ask(
        &model,
        &format!("How do you know {long}?"),
        json!(["From work", "From school"]),
    );
    kim.look()?;
    let prompt = model.prompt();
    expect(
        "who the model was told of",
        &prompt,
        prompt.contains("how they know this person")
            && !prompt.contains("\\\"name\\\":\\\"Priya\\\""),
    )?;
    let question = kim.question()?;
    let other = add(json!({ "name": "Mina F", "food": "No nuts" }))?;
    kim.ws
        .post(
            "/merges",
            json!({ "record_type": "ExtensionRecord", "from": mina, "into": other }),
        )?
        .status(201)?;
    let question_now = kim.question()?;
    expect(
        "the merged person",
        &question_now,
        question_now["question"]["about"]["ref"] == json!(format!("people/{other}")),
    )?;
    let kept = kim.ws.get(&format!("{PEOPLE}/{other}"))?;
    kim.answer(&question, "We met  at\nthe climbing gym")?
        .status(200)?;
    let now = kim.ws.get(&format!("{PEOPLE}/{other}"))?;
    now.same("/data/how_met", json!("We met at the climbing gym"))?;
    now.same("/data/food", json!("No nuts"))?;
    kim.undo(&question)?.status(204)?;
    kim.ws
        .get(&format!("{PEOPLE}/{other}"))?
        .same("/data", kept.at("/data").clone())
}

/// A question about a record that is gone goes too, and is no dismissal.
fn deleted(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    let boat = kim.project("Boat")?;
    will_ask(&model, "What is the Boat for?", json!([]));
    kim.look()?;
    let question = kim.question()?;
    kim.ws.delete(&format!("/projects/{boat}"))?;
    kim.answer(&question, "Fishing")?
        .refused(409, "What this was about was deleted.")?;
    kim.none("a question about a deleted project")?;
    let outcome: Option<String> = env.scalar(
        sqlx::query_scalar("SELECT outcome FROM member_questions WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    expect(
        "its outcome",
        &outcome,
        outcome.as_deref() == Some("withdrawn"),
    )?;
    kim.later(1)?;
    kim.project("Garden")?;
    will_ask(&model, "What is the Garden for?", json!([]));
    kim.look()?;
    let garden = kim.question()?;
    let id = garden["question"]["about"]["ref"]
        .as_str()
        .unwrap_or_default();
    kim.ws.delete(&format!(
        "/projects/{}",
        id.trim_start_matches("aquamarine/project-")
    ))?;
    kim.none("a question left behind")
}

/// The switch and "Use AI" take the question back, and turned on again the
/// same one can come.
fn switched_off(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    will_ask(&model, "What is the Boat for?", json!([]));
    kim.look()?;
    kim.question()?;
    kim.set("questions_about_me", json!(false))?;
    kim.none("switched off")?;
    kim.set("questions_about_me", json!(true))?;
    kim.none("on again the same day")?;
    kim.later(1)?;
    kim.look()?;
    kim.question()?;
    kim.ws
        .patch("/ai/settings", json!({ "ai_enabled": false }))?
        .status(200)?;
    kim.none("with AI off")
}

/// Each member is asked about their own notes, and an answer on a shared
/// record says that others read it. About the member goes in About me.
fn two_members(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    let lee = Member::of(super::notifications::second_member(env, &kim.ws)?, &model)?;
    kim.some_notes()?;
    let boat = kim.project("Boat")?;
    for n in 1..=5 {
        lee.note(&format!("Lee {n}"), &format!("Quiet day {n}."))?;
    }
    will_ask(&model, "What is the Boat for?", json!([]));
    lee.look()?;
    asked(&model, "both members' looks", 1)?;
    lee.none("a question from another's notes")?;
    let question = kim.question()?;
    expect(
        "a shared record",
        &question,
        question["question"]["about"]["shared"] == json!(true)
            && question["question"]["about"]["title"] == json!("Boat"),
    )?;
    lee.answer(&question, "Mine")?.status(404)?;
    lee.undo(&question)?.status(404)?;
    // Not once Lee wrote in the notes it comes from.
    kim.set("questions_about_me", json!(false))?;
    kim.set("questions_about_me", json!(true))?;
    let listed = kim.ws.get("/pages")?;
    for page in listed.body.as_array().into_iter().flatten() {
        if page["title"]
            .as_str()
            .is_some_and(|t| t.starts_with("Boat "))
        {
            let id = page["id"].as_str().unwrap_or_default();
            for (who, body) in [
                (&lee, "The Boat, says Lee."),
                (&kim, "The Boat, says Lee. Yes."),
            ] {
                who.ws
                    .patch(&format!("/pages/{id}"), json!({ "body": body }))?
                    .status(200)?;
            }
        }
    }
    kim.later(1)?;
    kim.look()?;
    asked(&model, "from a note that Lee wrote in", 1)?;
    kim.ws.delete(&format!("/projects/{boat}"))?;

    lee.ws.create(
        "/tasks",
        json!({ "title": "Evening run", "due_on": "2030-01-07", "recurrence": "weekly" }),
    )?;
    for n in 6..=7 {
        lee.note(
            &format!("Lee {n}"),
            &format!("Evening run in the rain {n}."),
        )?;
    }
    lee.later(1)?;
    will_ask(&model, "What do you like about the Evening run?", json!([]));
    lee.look()?;
    let question = lee.question()?;
    kim.none("Lee's question")?;
    expect(
        "about Lee",
        &question,
        question["question"]["about"]["shared"] == json!(false),
    )?;
    lee.answer(&question, "The quiet")?
        .same("/saved_to", json!("About me"))?;
    lee.ws
        .get("/ai/settings")?
        .same("/ai_about_me", json!("- Evening run: The quiet"))?;
    lee.undo(&question)?.status(204)?;
    let about = "y".repeat(1_990);
    lee.ws
        .patch("/ai/settings", json!({ "ai_about_me": about }))?
        .status(200)?;
    lee.answer(&question, "The quiet")?
        .refused(409, "“About me” is full.")?;
    lee.ws
        .get("/ai/settings")?
        .same("/ai_about_me", json!(about))
}

/// Encrypting notes ends it, and leaves no words of it on the server.
fn encrypted(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    for name in ["Zeppelin", "Zither"] {
        kim.project(name)?;
    }
    will_ask(&model, "What is the zeal for?", json!(["Zigzag", "Zen"]));
    kim.look()?;
    kim.answer(&kim.question()?, "Zest")?.status(200)?;
    kim.later(1)?;
    will_ask(&model, "Which zone suits it?", json!(["Zoo", "Zinc"]));
    kim.look()?;
    kim.question()?;
    super::keys::encrypt_pages(env, &kim.ws)?;
    let left: Vec<String> = env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(array_agg(t.text), '{}') FROM ( \
               SELECT to_jsonb(r)::text AS text FROM ai_runs r WHERE r.account_id = $1 \
               UNION ALL SELECT to_jsonb(q)::text FROM member_questions q WHERE q.account_id = $1) t \
             WHERE t.text ~ 'Z(eppelin|ither|igzag|en|est|oo|inc)|zeal|zone suits'",
        )
        .bind(kim.ws.account_id),
    )?;
    expect("text that is left", &left, left.is_empty())?;
    kim.none("a question after encrypting")?;
    kim.later(1)?;
    kim.look()?;
    asked(&model, "with encrypted notes", 2)
}

/// Two devices answer at once: one answer is saved.
fn two_devices(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    let boat = kim.project("Boat")?;
    will_ask(&model, "What is the Boat for?", json!([]));
    kim.look()?;
    let question = kim.question()?;
    let mut statuses = std::thread::scope(|scope| {
        let sent = ["Fishing", "Sailing"].map(|text| {
            let (kim, question) = (&kim, &question);
            scope.spawn(move || kim.answer(question, text).map(|r| r.status))
        });
        sent.map(|s| s.join().unwrap_or_else(|_| Err("panicked".into())))
            .into_iter()
            .collect::<Result<Vec<_>, _>>()
    })?;
    statuses.sort_unstable();
    expect("the answers", &statuses, statuses == [200, 409])?;
    let project = kim.ws.get(&format!("/projects/{boat}"))?;
    let body = kim.body(project.at("/page_id").as_str().unwrap_or_default())?;
    expect(
        "the note",
        &body,
        body == "Fishing\n" || body == "Sailing\n",
    )
}

/// The AI limits stop it, and a call that fails is in AI history and is the
/// day's only one.
fn limits(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    // It calls no tool, so there is no answer to read.
    model.will_call(vec![]);
    kim.look()?;
    asked(&model, "a call", 1)?;
    let history = kim.ws.get("/ai/runs")?;
    history.same("/0/status", json!("failed"))?;
    kim.none("a failed look")?;
    kim.look()?;
    asked(&model, "again the same day", 1)?;
    kim.set("workflow_token_cap", json!(1))?;
    env.exec(
        sqlx::query("UPDATE ai_runs SET usage = '{\"input_tokens\": 5}' WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    env.exec(
        sqlx::query("UPDATE member_questions SET created_at = created_at - interval '1 day' WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    env.exec(
        sqlx::query("UPDATE memberships SET questions_checked_on = NULL WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    kim.look()?;
    asked(&model, "over the token limit", 1)?;
    env.exec(
        sqlx::query("UPDATE memberships SET questions_checked_on = NULL WHERE user_id = $1")
            .bind(kim.ws.user_id),
    )?;
    kim.set("workflow_token_cap", json!(0))?;
    kim.set("workflow_daily_runs", json!(1))?;
    kim.look()?;
    asked(&model, "over the daily limit", 1)
}

/// One person with two workspaces has one question a day, also when both are
/// looked at in the same moment. Tried a few times, as they can also miss
/// each other.
fn two_workspaces(env: &Env) -> Outcome {
    for n in 1..=6 {
        let model = Model::start()?;
        let home = env.workspace()?;
        let work = Workspace {
            env,
            account_id: env.account("Work", home.user_id)?,
            identity_id: home.identity_id,
            user_id: home.user_id,
            email: home.email.clone(),
            token: home.token.clone(),
        };
        let both = [Member::of(home, &model)?, Member { ws: work }];
        for of in &both {
            of.set("timezone", json!(zone_at(12..18)?))?;
            of.some_notes()?;
            of.project("Boat")?;
        }
        will_ask(&model, "What is the Boat for?", json!([]));
        both[0].look()?;
        both[1].looked()?;
        asked(&model, &format!("the calls of try {n}"), 1)?;
        let waiting = both[0].questions()?.len() + both[1].questions()?.len();
        expect("the questions that wait", waiting, waiting == 1)?;
    }
    Ok(())
}

/// A sensitive subject anywhere in a note keeps what it names from the model.
fn sensitive_notes(env: &Env) -> Outcome {
    let model = Model::start()?;
    will_ask(&model, "What is it about?", json!([]));
    for (title, body) in [
        ("Funeral", "Planned the Rosa trip."),
        ("Day", "Planned the Rosa trip.\nShe died on Monday."),
        ("Day", "Rosa trip\n\n> Router password hunter2-horse"),
        ("Day", "Rosa trip, told in confidence."),
        ("Day", "Rosa trip\n\nお葬式は金曜日。"),
    ] {
        let kim = Member::new(env, &model)?;
        kim.some_notes()?;
        kim.project("Rosa trip")?;
        kim.note(title, body)?;
        kim.look()?;
        asked(&model, body, 0)?;
    }
    Ok(())
}

/// A line that looks like a secret is not sent, from a note or from Memory.
fn secrets(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.ws.create("/projects", json!({ "name": "Boat" }))?;
    kim.note("One", "Boat token: tk-93\nBoat, painted blue.")?;
    kim.note("Two", "Boat card 4111 1111 1111 1111")?;
    kim.note("Memory", "- Likes tea\n- api key = zk-1\n")?;
    will_ask(&model, "What is the Boat for?", json!([]));
    kim.look()?;
    asked(&model, "the call", 1)?;
    let prompt = model.prompt();
    expect(
        "what was sent",
        &prompt,
        prompt.contains("painted blue")
            && prompt.contains("Likes tea")
            && !["tk-93", "4111", "zk-1"].iter().any(|s| prompt.contains(s)),
    )
}

/// What repeats each day leaves room for the people and projects of the notes.
fn chores(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    super::extensions::install(&kim.ws, "people")?;
    let chores = [
        "Take out the bins",
        "Water plants",
        "Standup",
        "Laundry",
        "Weekly review",
    ];
    for title in chores {
        let task = json!({ "title": title, "due_on": "2030-01-07", "recurrence": "daily" });
        kim.ws.create("/tasks", task)?;
    }
    kim.ws
        .create(PEOPLE, json!({ "data": { "name": "Ana" } }))?;
    kim.ws.create("/projects", json!({ "name": "Guitar" }))?;
    for n in 1..=6 {
        let mut body = chores.join("\n");
        if n <= 3 {
            body.push_str("\nDinner with Ana, played Guitar.");
        }
        kim.note(&format!("Day {n}"), &body)?;
    }
    will_ask(&model, "How do you know Ana?", json!([]));
    kim.look()?;
    let prompt = model.prompt();
    expect(
        "what the model can choose from",
        &prompt,
        ["Ana", "Guitar", "Standup"]
            .iter()
            .all(|name| prompt.contains(&format!("\\\"name\\\":\\\"{name}\\\""))),
    )
}

/// After a question that was left until it went come three days without one.
fn ignored(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    kim.project("Garden")?;
    will_ask(&model, "What makes the first matter?", json!([]));
    kim.look()?;
    kim.question()?;
    kim.later(7)?;
    kim.none("an ignored question")?;
    will_ask(&model, "Why keep the second?", json!([]));
    for days in [0, 1, 1] {
        kim.later(days)?;
        kim.look()?;
        asked(&model, "in the three days after it", 1)?;
    }
    kim.later(1)?;
    kim.look()?;
    asked(&model, "after the three days", 2)?;
    kim.question().map(|_| ())
}

/// An answer undone after a newer question came: both wait as questions about
/// the member, and one whose record is deleted takes only itself along.
fn two_wait(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    kim.project("Garden")?;
    will_ask(&model, "What makes the first matter?", json!([]));
    kim.look()?;
    let first = kim.question()?;
    kim.answer(&first, "Fishing")?.status(200)?;
    kim.later(1)?;
    will_ask(&model, "Why keep the second?", json!([]));
    kim.look()?;
    let second = kim.question()?;
    kim.undo(&first)?.status(204)?;
    let both = kim.questions()?;
    expect(
        "both questions",
        &both,
        both.len() == 2 && both.iter().all(|q| q["question"]["about"].is_object()),
    )?;
    let about = second["question"]["about"]["ref"].as_str().unwrap_or("-");
    let project = about.trim_start_matches("aquamarine/project-");
    kim.ws.delete(&format!("/projects/{project}"))?;
    let left = kim.question()?;
    expect("the one left", &left, left["id"] == first["id"])?;
    kim.answer(&first, "Fishing")?.status(200)
}

/// Someone called Will is not in "the review will move".
fn common_words(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    super::extensions::install(&kim.ws, "people")?;
    kim.some_notes()?;
    kim.ws
        .create(PEOPLE, json!({ "data": { "name": "Will" } }))?;
    for n in 1..=2 {
        let body = format!("Weekly review will move, {n}.\nWill call the plumber.");
        kim.note(&format!("Plan {n}"), &body)?;
    }
    will_ask(&model, "How do you know Will?", json!([]));
    kim.look()?;
    asked(&model, "without the name", 0)?;
    for n in 1..=2 {
        kim.note(&format!("Evening {n}"), &format!("Dinner with Will, {n}."))?;
    }
    kim.later(1)?;
    kim.look()?;
    asked(&model, "with the name", 1)?;
    let prompt = model.prompt();
    expect(
        "the lines",
        &prompt,
        prompt.contains("Dinner with Will") && !prompt.contains("review"),
    )
}

/// A project is not asked about where a note of its name is there, as the
/// answer would make a second one.
fn project_with_a_note(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    let note = kim.note("boat", "Blue, for the lake.")?;
    will_ask(&model, "What is the Boat for?", json!([]));
    kim.look()?;
    asked(&model, "with a note of its name", 0)?;
    kim.ws
        .post(&format!("/pages/{note}/archive"), json!({}))?
        .status(200)?;
    kim.later(1)?;
    kim.look()?;
    asked(&model, "without one", 1)
}

/// A suggested answer about a sensitive subject goes, not the question.
fn sensitive_option(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    let options = json!(["To rent it out later", "To go fishing", "For the family"]);
    will_ask(&model, "What is the Boat for?", options);
    kim.look()?;
    let question = kim.question()?;
    expect(
        "the options",
        &question,
        question["question"]["options"] == json!(["To go fishing", "For the family"]),
    )
}

/// Two looks at a time, so that a slow model holds up no other job.
fn worker_free(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = Member::new(env, &model)?;
    kim.some_notes()?;
    kim.project("Boat")?;
    will_ask(&model, "What is the Boat for?", json!([]));
    let slow = "00000000-0000-4000-8000-0000000000aa";
    env.exec(sqlx::query(
        "INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at, claimed_by, claimed_at, heartbeat_at) \
         SELECT 'MemberQuestionJob', '{}', now(), 1, now(), $1::uuid, now(), now() FROM generate_series(1, 2)",
    ).bind(slow))?;
    run_job(env, "MemberQuestionsDueJob", json!({}))?;
    std::thread::sleep(Duration::from_secs(2));
    // Another job still runs.
    run_job(env, "MemberQuestionsDueJob", json!({}))?;
    let early = model.times_asked();
    env.exec(sqlx::query("DELETE FROM queue_jobs WHERE claimed_by = $1::uuid").bind(slow))?;
    expect("a third look at once", early, early == 0)?;
    kim.looked()?;
    asked(&model, "once one ended", 1)
}
