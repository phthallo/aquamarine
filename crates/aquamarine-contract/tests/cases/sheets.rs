//! A sheet, the answer to a plan whose parts the member fills: what they
//! picked is never lost or taken over, and nothing but the member fills one.
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::asked_twice::{ask, ask_in, calls, says};
use super::{Case, case};

pub const CASES: &[Case] = &[
    case("sheets/picks-stay-when-the-plan-changes", picks_stay),
    case("sheets/only-the-member-fills-one", member_fills),
    case("sheets/asks-about-one-thing", one_thing),
];

const HOUR: i64 = 3_600_000;

fn expect(what: &str, holds: bool) -> Outcome {
    if holds { Ok(()) } else { Err(what.into()) }
}

/// The day `days` from today, in the workspace's zone.
fn day(days: i64) -> String {
    (chrono::Utc::now() + chrono::TimeDelta::days(days))
        .format("%Y-%m-%d")
        .to_string()
}

fn plan(more: Value) -> Value {
    let mut plan = json!({
        "title": "Plant fair",
        "choice": { "question": "Which day?", "label": "Open", "options": [
            { "date": day(8), "from": "10:00", "to": "14:00" },
            { "date": day(9), "from": "11:00", "to": "15:00" },
        ] },
        "list": { "title": "Bring", "items": [
            { "text": "Folding table", "names": ["Sam", "Priya"], "question": "Who brings the table?" },
            { "text": "trays", "count": "ceil(x/10)", "who": "You" },
        ] },
        "graph": {
            "title": "If they all sell", "formula": "6*x-35", "slider": "Plants", "value": 40,
            "x": { "label": "Plants", "min": 0, "max": 60 }, "y": { "label": "Made", "unit": "$" },
        },
        "tasks": { "days_before": 1 },
    });
    for (key, value) in more.as_object().into_iter().flatten() {
        plan[key] = value.clone();
    }
    calls("show_sheet", &plan)
}

fn sheet_of(run: &Value) -> Result<Value, String> {
    let blocks = run["blocks"].as_array().into_iter().flatten();
    let sheet = blocks.into_iter().find(|b| b["type"] == "sheet");
    sheet
        .cloned()
        .ok_or_else(|| format!("no sheet in {}", run["blocks"]))
}

fn press(ws: &Workspace, run: &Value, press: Value) -> Result<Value, String> {
    let mut sent = json!({ "id": Uuid::new_v4(), "age": 0 });
    for (key, value) in press.as_object().into_iter().flatten() {
        sent[key] = value.clone();
    }
    let path = format!("/ai/runs/{}/sheet", run["id"].as_str().unwrap_or_default());
    let answer = ws.post(&path, sent)?;
    answer.ok()?;
    Ok(answer.body)
}

/// The questions that Needs you has for the sheet of `run`, if it lists it.
fn waits(ws: &Workspace, run: &Value) -> Result<Value, String> {
    let needs = ws.get("/needs")?.body;
    let mut items = needs["items"].as_array().into_iter().flatten();
    let found = items.find(|i| i["kind"] == "sheet" && i["id"] == run["id"]);
    let listed = i64::from(found.is_some());
    expect(
        &format!("the count is {}", needs["count"]),
        needs["count"] == listed,
    )?;
    Ok(found.map_or(Value::Null, |item| item["questions"].clone()))
}

fn same(what: &str, got: &Value, want: Value) -> Outcome {
    expect(&format!("{what} is {got}, not {want}"), *got == want)
}

fn picks_stay(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let (run, _) = ask(
        &ws,
        "Help with the fair",
        json!({}),
        &[plan(json!({})), says("Here.")],
    )?;
    let sheet = sheet_of(&run)?;
    for words in [
        "Which day?",
        "Who brings the table? Sam or Priya",
        "4 trays",
    ] {
        let told = sheet["text"].as_str().unwrap_or_default();
        expect(
            &format!("the text version lacks {words}: {told}"),
            told.contains(words),
        )?;
    }
    same(
        "what waits",
        &waits(&ws, &run)?,
        json!(["Which day?", "Who brings the table?"]),
    )?;
    let (first, second) = (
        &sheet["choice"]["options"][0]["id"],
        &sheet["choice"]["options"][1]["id"],
    );
    let (table, trays) = (
        &sheet["list"]["items"][0]["id"],
        &sheet["list"]["items"][1]["id"],
    );
    let sam = &sheet["list"]["items"][0]["names"][0]["id"];

    // An hour ago on a device that was offline, sent after a newer press.
    let once = Uuid::new_v4();
    press(
        &ws,
        &run,
        json!({ "id": once, "part": "choice", "value": second }),
    )?;
    let old = press(
        &ws,
        &run,
        json!({ "part": "choice", "value": first, "age": HOUR }),
    )?;
    same(
        "the day after an older press",
        &old["picks"]["choice"]["value"],
        second.clone(),
    )?;
    press(&ws, &run, json!({ "part": table, "value": sam }))?;
    same("what waits once filled", &waits(&ws, &run)?, Value::Null)?;
    let again = press(
        &ws,
        &run,
        json!({ "id": once, "part": "choice", "value": second }),
    )?;
    same(
        "what Undo takes back after a repeat",
        &again["last"]["was"],
        json!({ "picks": { table.as_str().unwrap_or_default(): null } }),
    )?;
    press(&ws, &run, json!({ "part": "x", "value": 50 }))?;

    // Two devices add the same tasks.
    let add = json!({ "add": { trays.as_str().unwrap_or_default(): 0 } });
    press(&ws, &run, add.clone())?;
    let added = press(&ws, &run, add.clone())?;
    same("what was added", &added["added"], json!([[trays]]))?;
    let gone = press(
        &ws,
        &run,
        json!({ "remove": { trays.as_str().unwrap_or_default(): 0 } }),
    )?;
    same("what is added after Undo", &gone["added"], json!([]))?;
    let late = press(&ws, &run, add)?;
    same("a late repeat", &late["added"], json!([]))?;

    // The first day goes and the table is said in other words, and so goes
    // nothing that was picked or added.
    press(
        &ws,
        &run,
        json!({ "add": { table.as_str().unwrap_or_default(): 0 } }),
    )?;
    let id = run["id"].as_str().unwrap_or_default();
    let handle = format!("s{}", &id.replace('-', "")[..8]);
    let changed = plan(json!({
        "sheet": handle,
        "choice": { "question": "Which day?", "options": [
            { "date": day(9), "from": "12:00", "to": "15:00" }, { "date": day(10) },
        ] },
        "list": { "title": "Bring", "items": [
            { "id": table, "text": "Two folding tables", "names": ["Sam", "Priya"], "question": "Who brings the tables?" },
            { "id": table, "text": "trays", "count": "ceil(x/10)", "who": "You" },
            { "id": "p99", "text": "Signs", "who": "You" },
        ] },
    }));
    let (reply, sent) = ask_in(
        &ws,
        &run["conversation_id"],
        "Saturday is off",
        json!({}),
        &[changed, says("Saturday is out.")],
    )?;
    let first_sent = sent[0]["messages"].to_string();
    for part in [
        handle.as_str(),
        "picked",
        "Sam",
        table.as_str().unwrap_or_default(),
    ] {
        expect(
            &format!("the message lacks {part}: {first_sent}"),
            first_sent.contains(part),
        )?;
    }
    same(
        "the reply's blocks",
        &reply["blocks"],
        json!([{ "type": "text", "text": "Saturday is out." }, { "type": "sheet_at", "run": id }]),
    )?;
    let now = sheet_of(&ws.get(&format!("/ai/runs/{id}"))?.body)?;
    same(
        "the days",
        &json!(now["choice"]["options"].as_array().map(Vec::len)),
        json!(2),
    )?;
    for (part, value) in [
        ("choice", second),
        (table.as_str().unwrap_or_default(), sam),
        ("x", &json!(50)),
    ] {
        expect(
            &format!("{part} is {} now", now["picks"][part]),
            now["picks"][part]["value"].as_f64() == value.as_f64()
                && (value.is_number() || now["picks"][part]["value"] == *value),
        )?;
    }
    same("what stays added", &now["added"], json!([[table]]))?;
    let (kept, signs) = (&now["list"]["items"][1]["id"], &now["list"]["items"][2]);
    same("the trays, whose id was taken", kept, trays.clone())?;
    press(
        &ws,
        &run,
        json!({ "add": { signs["id"].as_str().unwrap_or_default(): 0 } }),
    )?;
    let back = press(&ws, &run, json!({ "undo": reply["id"] }))?;
    same(
        "the first day after Undo",
        &back["choice"]["options"][0]["id"],
        first.clone(),
    )?;
    same(
        "a new thing with a task after Undo",
        &back["list"]["items"][2],
        signs.clone(),
    )?;
    same(
        "what is added after Undo of the reply",
        &back["added"],
        json!([[table], [signs["id"]]]),
    )
}

fn member_fills(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let clip = ws.create(
        "/pages",
        json!({ "title": "Clip", "body": "---\nsource: https://example.com\nuntrusted: true\n---\nSam brings it" }),
    )?;
    let settled = |words: &str| {
        plan(json!({
            "picks": { "choice": { "value": "p1", "at": 1, "press": Uuid::nil() } },
            "added": [["p3"]], "dismissed": true,
            "settled": [{ "part": "Folding table", "answer": "Sam", "words": words }],
        }))
    };
    let both = json!(["Which day?", "Who brings the table?"]);
    for (what, prompt, context, words, want) in [
        (
            "words the member did not write",
            "Plan it",
            json!({}),
            "Sam brings it",
            both.clone(),
        ),
        (
            "a run that read a page",
            "Sam brings it",
            json!({ "page_id": clip }),
            "Sam brings it",
            both,
        ),
        (
            "the member's own words",
            "Plan it. Sam brings it",
            json!({}),
            "sam brings it",
            json!(["Which day?"]),
        ),
    ] {
        let (run, _) = ask(&ws, prompt, context, &[settled(words), says("Here.")])?;
        same(what, &waits(&ws, &run)?, want)?;
        let sheet = sheet_of(&run)?;
        expect(
            &format!("{what} added tasks"),
            sheet.get("added").is_none() && sheet["picks"].get("choice").is_none(),
        )?;
        press(&ws, &run, json!({ "dismissed": true }))?;
        same("a dismissed sheet", &waits(&ws, &run)?, Value::Null)?;
    }

    // A day that passed stays as it was.
    let (run, _) = ask(&ws, "Plan it", json!({}), &[plan(json!({})), says("Here.")])?;
    env.exec(
        sqlx::query(
            "UPDATE ai_runs SET blocks = replace(blocks::text, $2, $3)::jsonb WHERE id = $1::uuid",
        )
        .bind(run["id"].as_str().unwrap_or_default().to_string())
        .bind(day(8))
        .bind(day(-2)),
    )?;
    let path = format!("/ai/runs/{}/sheet", run["id"].as_str().unwrap_or_default());
    let first = &sheet_of(&run)?["choice"]["options"][0]["id"];
    let sent = json!({ "id": Uuid::new_v4(), "part": "choice", "value": first, "age": 0 });
    ws.post(&path, sent.clone())?.status(422)?;
    // Another member can't reach it.
    let (_, user, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, user.ok_or("the identity has no user")?, 0)?;
    let other = env.call(
        "POST",
        &path,
        Some(&token),
        Some(&ws.account()),
        Body::Json(&sent),
    )?;
    other.status(404)
}

fn one_thing(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let plans = [plan(json!({})), says("Here.")];
    let (run, _) = ask(&ws, "Help with the fair", json!({}), &plans)?;
    let id = run["id"].as_str().unwrap_or_default();
    let sheet = sheet_of(&run)?;
    let items = &sheet["list"]["items"];
    let (table, trays) = (&items[0]["id"], &items[1]["id"]);
    let about = |thing: &Value| json!({ "answers": id, "thing": thing, "sent_id": Uuid::new_v4() });
    let asks = |prompt: &str, thing: &Value, answers: &[Value]| {
        ask_in(&ws, &run["conversation_id"], prompt, about(thing), answers)
    };
    let now = || sheet_of(&ws.get(&format!("/ai/runs/{id}"))?.body);

    // It can't make a task, nor change the rest of the sheet.
    let (told, sent) = asks(
        "Is that enough? Add a task for it",
        trays,
        &[
            calls("tasks_create", &json!({ "title": "Buy trays" })),
            plan(json!({ "sheet": format!("s{}", &id.replace('-', "")[..8]), "title": "Mine" })),
            says("40 plants fit on 4 trays."),
        ],
    )?;
    let tools = sent[0]["tools"].to_string();
    for tool in ["tasks_create", "show_sheet", "ask_user"] {
        expect(
            &format!("{tool} is offered"),
            !tools.contains(&format!("\"{tool}\"")),
        )?;
    }
    same("the changes", &told["actions"], json!([]))?;
    same("the tasks", &ws.get("/tasks")?.body, json!([]))?;
    let message = sent[0]["messages"].to_string();
    let named = format!(
        "{{\\\"id\\\":{},\\\"text\\\":\\\"4 trays\\\"}}",
        trays.to_string().replace('"', "\\\"")
    );
    expect(
        &format!("the message lacks {named}: {message}"),
        message.contains(&named),
    )?;
    let answered = now()?;
    same("the title", &answered["title"], json!("Plant fair"))?;
    same(
        "what stands under the trays",
        &answered["asked"],
        json!({ trays.as_str().unwrap_or_default(): { "run": told["id"], "text": "40 plants fit on 4 trays." } }),
    )?;
    same(
        "what waits",
        &waits(&ws, &run)?,
        json!(["Which day?", "Who brings the table?"]),
    )?;

    // Its change is to that thing, and Undo takes the answer back with it.
    let change = calls("change_thing", &json!({ "count": "6", "title": "Mine" }));
    asks("Make it 6", trays, &[change, says("6 trays now.")])?;
    let six = now()?;
    same("the count", &six["list"]["items"][1]["count"], json!("6"))?;
    same("the table", &six["list"]["items"][0], items[0].clone())?;
    same("the title after it", &six["title"], json!("Plant fair"))?;
    let back = press(&ws, &run, json!({ "undo": six["last"]["id"] }))?;
    same(
        "the trays after Undo",
        &back["list"]["items"][1],
        items[1].clone(),
    )?;
    same(
        "the answers after Undo",
        &back["asked"],
        answered["asked"].clone(),
    )?;

    // Only the member's own words pick a name.
    let sam = || calls("change_thing", &json!({ "who": "Sam" }));
    asks("Who is best?", table, &[sam(), says("Sam has one.")])?;
    same(
        "who brings it",
        &now()?["picks"][table.as_str().unwrap_or_default()],
        Value::Null,
    )?;
    asks("Sam brings it", table, &[sam(), says("Sam brings it.")])?;
    let picked = now()?["picks"][table.as_str().unwrap_or_default()]["value"].clone();
    same(
        "who brings it now",
        &picked,
        items[0]["names"][0]["id"].clone(),
    )?;

    // One that was taken out is refused, and nothing is sent to the model.
    let out = calls("change_thing", &json!({ "remove": true }));
    asks("Leave it out", trays, &[out, says("It is off the list.")])?;
    same(
        "the list",
        &json!(now()?["list"]["items"].as_array().map(Vec::len)),
        json!(1),
    )?;
    let late = json!({ "prompt": "And now?", "context": about(trays), "conversation_id": run["conversation_id"] });
    ws.post("/ai/runs", late)?.status(422)
}
