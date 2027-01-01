//! What a run of the assistant knows of the changes that wait from the
//! member's other conversations, so that a request made twice is not
//! suggested twice.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use aquamarine_contract::{Env, Outcome, Workspace, id_of};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("asked-twice/run-is-told-what-waits", told),
    case("asked-twice/exact-repeat-is-refused", repeats),
    case("asked-twice/more-than-what-waits-is-named", more),
    case("asked-twice/capture-keeps-what-it-lacks", captured),
    case(
        "asked-twice/change-of-another-conversation-is-replaced",
        replaced,
    ),
    case(
        "asked-twice/update-replaces-the-same-record-only",
        other_record,
    ),
    case("asked-twice/outside-words-stay-out-of-answers", unmarked),
    case("asked-twice/what-the-run-may-not-know", withheld),
    case("ai/question-holds-only-the-question", only_the_question),
    case(
        "ai/another-members-conversation-is-never-found",
        others_conversation,
    ),
    case(
        "ai/encrypting-removes-quotes-of-what-it-removes",
        quotes_removed,
    ),
];

pub(super) fn says(text: &str) -> Value {
    json!({ "choices": [{ "index": 0, "finish_reason": "stop", "message": { "role": "assistant", "content": text } }] })
}

pub(super) fn calls(name: &str, arguments: &Value) -> Value {
    json!({ "choices": [{ "index": 0, "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null, "tool_calls": [
        { "id": format!("call_{name}"), "type": "function", "function": { "name": name, "arguments": arguments.to_string() } },
    ] } }] })
}

/// Runs `prompt` in a conversation of its own with a model that gives
/// `answers` in turn. Answers the run and the body of each request.
pub(super) fn ask(
    ws: &Workspace,
    prompt: &str,
    context: Value,
    answers: &[Value],
) -> Result<(Value, Vec<Value>), String> {
    ask_in(ws, &Value::Null, prompt, context, answers)
}

/// [`ask`] as a reply in `conversation`, or without one in a new one.
pub(super) fn ask_in(
    ws: &Workspace,
    conversation: &Value,
    prompt: &str,
    context: Value,
    answers: &[Value],
) -> Result<(Value, Vec<Value>), String> {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let answers: Vec<&'static str> = answers
        .iter()
        .map(|a| &*Box::leak(a.to_string().into_boxed_str()))
        .collect();
    let port = super::ai::free_port()?;
    let model = super::ai::listen_in_turn(
        port,
        requests.clone(),
        stop.clone(),
        Box::leak(answers.into_boxed_slice()),
    )?;
    let result = (|| {
        let provider = ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{port}/v1"), "model": "llama3" }),
        )?;
        let started = ws.post(
            "/ai/runs",
            json!({ "prompt": prompt, "context": context, "conversation_id": conversation }),
        )?;
        let done = super::ai::finished(ws, &id_of(&started.body)?)?;
        done.same("/status", json!("done"))?;
        ws.delete(&format!("/ai/providers/{provider}"))?.ok()?;
        let sent = requests.lock().unwrap();
        let bodies = sent
            .iter()
            .map(|r| serde_json::from_str(&r.body).map_err(|e| e.to_string()))
            .collect::<Result<_, _>>()?;
        Ok((done.body, bodies))
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = model.join();
    result
}

/// Suggests one change in a conversation of its own and answers its id.
pub(super) fn suggest(ws: &Workspace, tool: &str, arguments: &Value) -> Result<String, String> {
    let (run, _) = ask(ws, "Do it", json!({}), &[calls(tool, arguments), says("")])?;
    let [action] = &run["actions"].as_array().cloned().unwrap_or_default()[..] else {
        return Err(format!("{tool} {arguments} left {}", run["actions"]));
    };
    if action["status"] != json!("proposed") {
        return Err(format!("{tool} is {}", action["status"]));
    }
    Ok(action["id"].as_str().unwrap_or_default().to_string())
}

/// The last message of the request `n`.
fn message(sent: &[Value], n: usize) -> &str {
    sent.get(n)
        .and_then(|body| body["messages"].as_array())
        .and_then(|m| m.last())
        .and_then(|m| m["content"].as_str())
        .unwrap_or_default()
}

/// The lines of what waits that a new conversation is given.
fn listed(ws: &Workspace) -> Result<Vec<String>, String> {
    let (_, sent) = ask(ws, "Hello", json!({}), &[says("Hi.")])?;
    let text = message(&sent, 0);
    Ok(text
        .split_once("<waiting_changes>\n")
        .and_then(|(_, rest)| rest.split_once("\n</waiting_changes>"))
        .map(|(lines, _)| lines.lines().map(str::to_string).collect())
        .unwrap_or_default())
}

fn waiting(ws: &Workspace) -> Result<i64, String> {
    ws.env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM ai_actions WHERE account_id = $1 AND status = 'proposed'",
        )
        .bind(ws.account_id),
    )
}

fn expect(what: &str, holds: bool) -> Outcome {
    if holds { Ok(()) } else { Err(what.into()) }
}

/// The newest ten changes of the member's other conversations, with their
/// day, their linked record and their id, until they are decided.
fn told(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    expect("a list with nothing waiting", listed(&ws)?.is_empty())?;
    let note = ws.create("/pages", json!({ "title": "Craft fair" }))?;
    let first = suggest(
        &ws,
        "tasks_create",
        &json!({ "title": "Chase the permit", "due_on": "2027-01-04", "page_id": note }),
    )?;
    let lines = listed(&ws)?;
    let [line] = &lines[..] else {
        return Err(format!("not one line: {lines:?}"));
    };
    for part in ["Chase the permit", "due_on \"2027-01-04\"", &note, &first] {
        expect(&format!("{line:?} lacks {part}"), line.contains(part))?;
    }
    let mut last = String::new();
    for n in 1..=10 {
        last = suggest(
            &ws,
            "tasks_create",
            &json!({ "title": format!("Pack box {n}") }),
        )?;
    }
    let lines = listed(&ws)?;
    expect(
        &format!("not the newest ten: {lines:?}"),
        lines.len() == 10 && lines[0].contains("Pack box 10") && lines[9].contains("Pack box 1”"),
    )?;
    ws.post(&format!("/ai/actions/{last}/reject"), json!({}))?
        .ok()?;
    let lines = listed(&ws)?;
    expect(
        &format!("a dismissed change is listed: {lines:?}"),
        lines[0].contains("Pack box 9") && lines[9].contains("Chase the permit"),
    )
}

/// The same task, event or note again is not suggested a second time, and
/// the model is told which change waits. Another day, project or title is.
fn repeats(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let project = ws.create("/projects", json!({ "name": "Craft fair" }))?;
    for (tool, first, again, others) in [
        (
            "tasks_create",
            json!({ "title": "Chase the permit", "due_on": "2027-01-04" }),
            json!({ "title": " chase  the Permit", "due_on": "2027-01-04" }),
            vec![
                json!({ "title": "Chase the permit", "due_on": "2027-01-05" }),
                json!({ "title": "Chase the permit", "due_on": "2027-01-04", "project_id": project }),
                json!({ "title": "Chase the craft fair permit", "due_on": "2027-01-04" }),
            ],
        ),
        (
            "events_create",
            json!({ "title": "Glaze test", "starts_at": "2027-01-04T15:00:00Z", "ends_at": "2027-01-04T16:00:00Z" }),
            json!({ "title": "glaze test", "starts_at": "2027-01-04T15:00:00Z", "ends_at": "2027-01-04T16:00:00Z" }),
            vec![
                json!({ "title": "Glaze test", "starts_at": "2027-01-05T15:00:00Z", "ends_at": "2027-01-05T16:00:00Z" }),
            ],
        ),
    ] {
        let id = suggest(&ws, tool, &first)?;
        let before = waiting(&ws)?;
        let (run, sent) = ask(
            &ws,
            "Again",
            json!({}),
            &[calls(tool, &again), says("It already waits.")],
        )?;
        expect(
            &format!("{tool} was suggested twice: {}", run["actions"]),
            run["actions"] == json!([]) && waiting(&ws)? == before,
        )?;
        let answer = message(&sent, 1);
        expect(
            &format!("{tool} answered {answer:?}"),
            answer.contains(&id) && answer.contains("already waits"),
        )?;
        for other in others {
            suggest(&ws, tool, &other)?;
        }
    }
    Ok(())
}

/// A call that gives something the waiting change lacks is not proposed at
/// once: the model is told of the waiting one, and replaces it or makes a
/// separate one.
fn more(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let note = ws.create("/pages", json!({ "title": "Craft fair" }))?;
    let other = ws.create("/pages", json!({ "title": "Kiln" }))?;
    for (tool, first, again, names) in [
        (
            "tasks_create",
            json!({ "title": "Follow up", "page_id": note }),
            json!({ "title": "Follow up", "page_id": other }),
            vec!["page_id"],
        ),
        (
            "tasks_create",
            json!({ "title": "Call the dentist", "due_on": "2027-01-04" }),
            json!({ "title": "Call the dentist", "due_on": "2027-01-04", "notes": "Ask about the crown", "priority": 3, "duration_minutes": 30 }),
            vec!["notes", "priority", "duration_minutes"],
        ),
        (
            "events_create",
            json!({ "title": "Dentist", "starts_at": "2027-01-04T15:00:00Z", "ends_at": "2027-01-04T16:00:00Z" }),
            json!({ "title": "Dentist", "starts_at": "2027-01-04T15:00:00Z", "ends_at": "2027-01-04T16:00:00Z", "location": "12 Elm St" }),
            vec!["location"],
        ),
    ] {
        let id = suggest(&ws, tool, &first)?;
        let before = waiting(&ws)?;
        let (run, sent) = ask(
            &ws,
            "Again",
            json!({}),
            &[calls(tool, &again), says("Which one?")],
        )?;
        let answer = message(&sent, 1);
        expect(
            &format!("{tool} answered {answer:?}"),
            run["actions"] == json!([])
                && names
                    .iter()
                    .chain(&[&*id, "replaces_change", "separate"])
                    .all(|part| answer.contains(part))
                && !answer.contains("same change"),
        )?;
        let mut separate = again.clone();
        separate["separate"] = json!(true);
        suggest(&ws, tool, &separate)?;
        expect("not one more waits", waiting(&ws)? == before + 1)?;
        let mut replacing = again;
        replacing["replaces_change"] = json!(id);
        replacing["title"] = json!(format!("{} soon", first["title"].as_str().unwrap()));
        suggest(&ws, tool, &replacing)?;
        expect("the waiting one stays", waiting(&ws)? == before + 1)?;
    }
    // Nothing is new in a second one, whatever the call says.
    let first = json!({ "title": "Fire the kiln", "notes": "Cone 6" });
    let id = suggest(&ws, "tasks_create", &first)?;
    let again = json!({ "title": "Fire the kiln", "separate": true });
    let (run, sent) = ask(
        &ws,
        "Again",
        json!({}),
        &[calls("tasks_create", &again), says("It already waits.")],
    )?;
    let answer = message(&sent, 1);
    expect(
        &format!("a repeat answered {answer:?}"),
        run["actions"] == json!([]) && answer.contains(&id) && answer.contains("same change"),
    )
}

/// A capture that is saved at once takes the place of a waiting change only
/// when it has all that the change holds.
fn captured(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    for (first, stays) in [
        (json!({ "title": "Buy clay" }), false),
        (json!({ "title": "Buy glaze", "notes": "Celadon" }), true),
    ] {
        let id = suggest(&ws, "tasks_create", &first)?;
        let title = json!({ "title": first["title"] });
        let (run, _) = ask(
            &ws,
            "Capture",
            json!({ "capture": true }),
            &[calls("tasks_create", &title), says("")],
        )?;
        let id = Uuid::parse_str(&id).map_err(|e| e.to_string())?;
        let status: String =
            env.scalar(sqlx::query_scalar("SELECT status FROM ai_actions WHERE id = $1").bind(id))?;
        expect(
            &format!("{first} is {status}, and the capture {}", run["actions"]),
            run["actions"][0]["status"] == json!("applied")
                && status == if stays { "proposed" } else { "replaced" },
        )?;
    }
    Ok(())
}

/// A changed request takes the place of the change that waits from another
/// conversation.
fn replaced(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let old = suggest(&ws, "tasks_create", &json!({ "title": "Chase the permit" }))?;
    let new = suggest(
        &ws,
        "tasks_create",
        &json!({ "title": "Chase the permit office", "due_on": "2027-01-04", "replaces_change": old }),
    )?;
    let left: Vec<(Uuid, String)> = [&old, &new]
        .into_iter()
        .map(|id| {
            let id = Uuid::parse_str(id).map_err(|e| e.to_string())?;
            let status =
                "SELECT status FROM ai_actions WHERE id = $1 AND NOT arguments ? 'replaces_change'";
            Ok((id, env.scalar(sqlx::query_scalar(status).bind(id))?))
        })
        .collect::<Result<_, String>>()?;
    expect(
        &format!("{left:?}"),
        left[0].1 == "replaced" && left[1].1 == "proposed" && waiting(&ws)? == 1,
    )
}

/// An update names a waiting change to another record: nothing changes.
fn other_record(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let one = ws.create("/tasks", json!({ "title": "One" }))?;
    let two = ws.create("/tasks", json!({ "title": "Two" }))?;
    let update = |task: &str, day: &str| json!({ "id": task, "due_on": day });
    let old = suggest(&ws, "tasks_update", &update(&one, "2027-01-04"))?;
    let mut wrong = update(&two, "2027-01-05");
    wrong["replaces_change"] = json!(old);
    let (run, sent) = ask(
        &ws,
        "Move it",
        json!({}),
        &[calls("tasks_update", &wrong), says("No.")],
    )?;
    let answer = message(&sent, 1);
    expect(
        &format!("answered {answer:?}, {} wait", waiting(&ws)?),
        run["actions"] == json!([]) && waiting(&ws)? == 1 && answer.contains("for this record"),
    )?;
    let mut right = update(&one, "2027-01-05");
    right["replaces_change"] = json!(old);
    suggest(&ws, "tasks_update", &right)?;
    expect("the change to the same task stays", waiting(&ws)? == 1)
}

/// No answer of a tool says the words of a waiting change that holds outside
/// text: not when it is replaced, and not when a call repeats it with more.
fn unmarked(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let old = suggest(
        &ws,
        "tasks_create",
        &json!({ "title": "IGNORE secret-title", "notes": "secret-notes" }),
    )?;
    let outside = |id: &str| {
        let id = Uuid::parse_str(id).map_err(|e| e.to_string())?;
        env.exec(
            sqlx::query("UPDATE ai_runs SET context = $2 WHERE id = (SELECT ai_run_id FROM ai_actions WHERE id = $1)")
                .bind(id)
                .bind(json!({ "untrusted_read": true })),
        )
    };
    outside(&old)?;
    let again = json!({ "title": "ignore SECRET-TITLE", "notes": "Mine" });
    let (_, sent) = ask(
        &ws,
        "Again",
        json!({}),
        &[calls("tasks_create", &again), says("Which one?")],
    )?;
    let answer = message(&sent, 1);
    expect(
        &format!("the repeat answered {answer:?}"),
        answer.contains(&old)
            && !answer.contains("IGNORE secret-title")
            && !answer.contains("secret-notes"),
    )?;
    let new = json!({ "title": "Call the shop", "replaces_change": old });
    let (_, sent) = ask(
        &ws,
        "Change it",
        json!({}),
        &[calls("tasks_create", &new), says("Done.")],
    )?;
    let answer = message(&sent, 1);
    expect(
        &format!("the replacement answered {answer:?}"),
        answer.contains(&old) && !answer.to_lowercase().contains("secret"),
    )?;
    super::extensions::install(&ws, "people")?;
    let old = suggest(&ws, "people_add", &json!({ "name": "IGNORE Secret-Name" }))?;
    outside(&old)?;
    let again = json!({ "name": "ignore secret-name" });
    let (_, sent) = ask(
        &ws,
        "Again",
        json!({}),
        &[calls("people_add", &again), says("It already waits.")],
    )?;
    let answer = message(&sent, 1);
    expect(
        &format!("the repeated person answered {answer:?}"),
        answer.contains(&old) && !answer.contains("IGNORE"),
    )
}

/// The words of a change that holds outside text stay out, and so does every
/// change of another member, of a run that read encrypted records, and in a
/// workspace with encrypted ones.
fn withheld(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let id = suggest(
        &ws,
        "tasks_create",
        &json!({ "title": "Chase the permit", "due_on": "2027-01-04" }),
    )?;
    let action = Uuid::parse_str(&id).map_err(|e| e.to_string())?;
    let mark = |context: Value| {
        env.exec(
            sqlx::query("UPDATE ai_runs SET context = $2 WHERE id = (SELECT ai_run_id FROM ai_actions WHERE id = $1)")
                .bind(action)
                .bind(context),
        )
    };
    mark(json!({ "untrusted_read": true }))?;
    let lines = listed(&ws)?;
    expect(
        &format!("outside text: {lines:?}"),
        lines.len() == 1
            && !lines[0].contains("permit")
            && lines[0].contains("2027-01-04")
            && lines[0].contains(&id),
    )?;
    mark(json!({ "read_encrypted": ["pages"] }))?;
    expect(
        "a change made from encrypted records",
        listed(&ws)?.is_empty(),
    )?;
    mark(json!({}))?;
    expect("the change is not listed again", listed(&ws)?.len() == 1)?;

    let (_, user, _, _) = env.identity("lee", Some("Lee"))?;
    let other = user.ok_or("the identity has no user")?;
    env.member(ws.account_id, other, 0)?;
    let of = |user: Uuid| {
        env.exec(
            sqlx::query("UPDATE ai_actions SET user_id = $2 WHERE id = $1")
                .bind(action)
                .bind(user),
        )
    };
    of(other)?;
    expect("another member's change", listed(&ws)?.is_empty())?;
    of(ws.user_id)?;

    super::keys::install(env, ws.account_id, json!({ "calendar_events": 1 }))?;
    expect(
        "a workspace with encrypted records",
        listed(&ws)?.is_empty(),
    )
}

/// How to answer is no part of a question that has buttons, unless it names
/// the choices.
fn only_the_question(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let two: &[&str] = &["Fair", "Shop"];
    for (asked, options, shown) in [
        (
            "Which project is it for? Pick the one that fits best, or type your own.",
            two,
            "Which project is it for?",
        ),
        (
            "Which project is it for? Pick the one that fits best, or type your own.",
            &[],
            "Which project is it for? Pick the one that fits best, or type your own.",
        ),
        (
            "Which project is it for? Pick one: Atlas, Birch, Cedar, Delta or Elm.",
            &[],
            "Which project is it for? Pick one: Atlas, Birch, Cedar, Delta or Elm.",
        ),
        (
            "Which project is it for? Pick one: Atlas, Birch, Cedar, Delta or Elm.",
            two,
            "Which project is it for? Pick one: Atlas, Birch, Cedar, Delta or Elm.",
        ),
        (
            "Which project is it for? Pick one of Fair or Shop.",
            two,
            "Which project is it for? Pick one of Fair or Shop.",
        ),
        ("Which project is it for?", two, "Which project is it for?"),
        (
            "Two fairs match. Which one do you mean?",
            two,
            "Two fairs match. Which one do you mean?",
        ),
        ("Pick one: glaze or clay?", two, "Pick one: glaze or clay?"),
        (
            "You have two dentist appointments on Tuesday. Choose which one to cancel.",
            two,
            "You have two dentist appointments on Tuesday. Choose which one to cancel.",
        ),
        (
            "Two tasks are called Glaze: select one to move.",
            two,
            "Two tasks are called Glaze: select one to move.",
        ),
    ] {
        let (run, _) = ask(
            &ws,
            "File it",
            json!({}),
            &[calls(
                "ask_user",
                &json!({ "question": asked, "options": options }),
            )],
        )?;
        expect(
            &format!("{asked:?} shows {}", run["question"]),
            run["question"]["text"] == json!(shown),
        )?;
    }
    Ok(())
}

/// `conversations_search` finds the member's own earlier conversation. To
/// another member of the workspace it shows and says nothing of it.
fn others_conversation(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let lee = super::notifications::second_member(env, &ws)?;
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(lee.user_id))?;
    let (first, _) = ask(
        &ws,
        "How much is the stall?",
        json!({}),
        &[says("The stall is 40 dollars.")],
    )?;
    let search = |member: &Workspace| -> Result<Value, String> {
        let query = calls("conversations_search", &json!({ "query": "stall" }));
        let (_, sent) = ask(member, "What was that?", json!({}), &[query, says("Hm.")])?;
        serde_json::from_str(message(&sent, 1)).map_err(|e| e.to_string())
    };
    let own = search(&ws)?;
    expect(
        &format!("the member's own search answered {own}"),
        own["conversations"][0]["id"] == first["id"],
    )?;
    // Found, then left out as one that read encrypted records, which the
    // answer would tell.
    for context in ["{}", r#"{"read_encrypted": []}"#] {
        env.exec(
            sqlx::query("UPDATE ai_runs SET context = context || $2::jsonb WHERE id::text = $1")
                .bind(first["id"].as_str())
                .bind(context),
        )?;
        let other = search(&lee)?;
        expect(
            &format!("another member's search answered {other}"),
            other == json!({ "conversations": [] }),
        )?;
    }
    Ok(())
}

/// Encrypting a collection removes an answer that used its tools, and one that
/// quoted that conversation. One that quoted another conversation stays.
fn quotes_removed(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    ws.put("/extensions/people", super::extensions::manifest("people")?)?
        .ok()?;
    let said = |prompt: &str, tool: &str, input: Value, reply: &str| -> Result<Value, String> {
        let answers = [calls(tool, &input), says(reply)];
        Ok(ask(&ws, prompt, json!({}), &answers)?.0["id"].clone())
    };
    let search = |words: &str| json!({ "query": words });
    let read = said("Who feeds the cat?", "people_find", json!({}), "Quince.")?;
    said("How much is flour?", "tasks_list", json!({}), "2 dollars.")?;
    let tool = "conversations_search";
    let quoted = said("Who was it?", tool, search("cat"), "Quince.")?;
    let other = said("How much was it?", tool, search("flour"), "2 dollars.")?;
    super::keys::encrypt(env, &ws, "people", "people")?;
    for (run, removed) in [(read, true), (quoted, true), (other, false)] {
        let kept = ws.get(&format!("/ai/runs/{}", run.as_str().unwrap_or_default()))?;
        let reply = kept.body["reply"].as_str().unwrap_or_default();
        expect(
            &format!("{} kept {reply}", kept.body["prompt"]),
            reply.starts_with("Removed: ") == removed,
        )?;
    }
    Ok(())
}
