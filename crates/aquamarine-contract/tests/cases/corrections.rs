//! What a member refused on one surface is known on the others
//! (`routes/ai/corrections.rs`).
use aquamarine_contract::{Body, Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::agent_access::{SUGGESTS, call, suggest};
use super::asked_twice::{ask, calls, says};
use super::extensions::install;
use super::meetings::{Model, expect};
use super::{Case, case, member_questions, run_job};

pub const CASES: &[Case] = &[
    case("corrections/hold-on-every-surface", everywhere),
    case("corrections/an-edit-refuses-the-value-it-replaced", edits),
    case("corrections/three-alike-ask-once-for-a-rule", rule),
    case("corrections/are-the-members-own", own),
    case("corrections/another-one-of-the-same-name", others),
    case("corrections/encryption-leaves-none-in-plain", encrypted),
];

/// What a run of its own that proposes `args` left, and its answer.
fn propose(
    ws: &Workspace,
    prompt: &str,
    tool: &str,
    args: &Value,
) -> Result<(Vec<Value>, String), String> {
    let (run, _) = ask(ws, prompt, json!({}), &[calls(tool, args), says("Done.")])?;
    let made = run["actions"].as_array().cloned().unwrap_or_default();
    Ok((made, run["reply"].as_str().unwrap_or_default().to_string()))
}

fn proposed(ws: &Workspace, tool: &str, args: &Value) -> Result<String, String> {
    let (made, _) = propose(ws, "Do it", tool, args)?;
    let id = made.first().and_then(|action| action["id"].as_str());
    id.map(str::to_string)
        .ok_or_else(|| format!("{tool} {args} was left out"))
}

fn left_out(ws: &Workspace, tool: &str, args: &Value) -> Outcome {
    let (made, reply) = propose(ws, "Do it", tool, args)?;
    let says = "Done.\n\nLeft out 1 suggestion that you refused before.";
    expect(
        &format!("{tool} {args}"),
        (&made, &reply),
        made.is_empty() && reply == says,
    )
}

fn decide(ws: &Workspace, action: &str, step: &str) -> Outcome {
    ws.post(&format!("/ai/actions/{action}/{step}"), json!({}))?
        .status(200)
}

fn listed(ws: &Workspace) -> Result<Vec<Value>, String> {
    let list = ws.get("/corrections")?;
    list.status(200)?;
    Ok(list.body.as_array().cloned().unwrap_or_default())
}

/// A suggestion dismissed in a note, then a change dismissed in a chat, each
/// held against the other surfaces.
fn everywhere(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let agent = ws.scoped(SUGGESTS)?;
    let page = ws.create("/pages", json!({ "title": "Monday", "body": "" }))?;
    let lease = json!({ "title": "Call Sam about the lease" });
    ws.post(
        &format!("/pages/{page}/suggestion_decisions"),
        json!({ "kind": "task", "decision": "dismissed", "data": {
            "key": "ai|task|call sam about the lease", "text": "Call Sam about the lease",
            "about": { "title": "Call Sam about the lease", "day": null, "time": null, "said": "Call Sam about the lease" },
        } }),
    )?
    .status(201)?;
    // Said in other words, it is the same.
    let again = json!({ "title": "Call Sam re: lease" });
    left_out(&ws, "tasks_create", &again)?;
    let refused = call(&ws, &agent, "tasks_create", lease.clone())?;
    refused.same("/result/isError", json!(true))?;
    let text = refused.at("/result/content/0/text").to_string();
    expect("the answer to the client", &text, !text.contains("Sam"))?;
    // Another person, or something else about the same one, is not.
    for title in ["Call Tim about the lease", "Call Sam"] {
        proposed(&ws, "tasks_create", &json!({ "title": title }))?;
    }
    // What the member asks for is done.
    let (made, reply) = propose(
        &ws,
        "Add a task to call Sam about the lease",
        "tasks_create",
        &lease,
    )?;
    expect(
        "what was asked for",
        (&made, &reply),
        made.len() == 1 && !reply.contains("Left out"),
    )?;

    let task = ws.create("/tasks", json!({ "title": "Paint the fence" }))?;
    let raise = json!({ "id": task, "priority": 3 });
    let action = proposed(&ws, "tasks_update", &raise)?;
    decide(&ws, &action, "reject")?;
    let gate = json!({ "title": "Paint the gate" });
    decide(&ws, &proposed(&ws, "tasks_create", &gate)?, "reject")?;
    left_out(&ws, "tasks_create", &gate)?;
    proposed(&ws, "tasks_create", &json!({ "title": "Mend the gate" }))?;
    left_out(&ws, "tasks_update", &raise)?;
    call(&ws, &agent, "tasks_update", raise.clone())?.same("/result/isError", json!(true))?;
    suggest(
        &ws,
        &agent,
        "tasks_update",
        json!({ "id": task, "priority": 1 }),
    )?;
    // Undo of the dismissal takes it back.
    decide(&ws, &action, "reopen")?;
    decide(&ws, &action, "apply")?;
    decide(&ws, &action, "undo")?;
    left_out(&ws, "tasks_update", &raise)?;

    // A note that has gone takes what was refused in it along.
    ws.env
        .exec(sqlx::query("DELETE FROM pages WHERE id = $1").bind(uuid(&page)?))?;
    ws.env
        .exec(sqlx::query("DELETE FROM tasks WHERE id = $1").bind(uuid(&task)?))?;
    expect("what is left", listed(&ws)?, listed(&ws)?.len() == 1)
}

fn uuid(id: &str) -> Result<Uuid, String> {
    Uuid::parse_str(id).map_err(|e| e.to_string())
}

/// Only the value that was replaced is refused, and only once it is accepted.
fn edits(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let dentist = json!({ "title": "Dentist", "due_on": "2027-03-01", "priority": 2 });
    let action = proposed(&ws, "tasks_create", &dentist)?;
    let edited = json!({ "title": "Dentist", "due_on": "2027-03-08", "priority": 2 });
    ws.patch(
        &format!("/ai/actions/{action}"),
        json!({ "arguments": edited }),
    )?
    .status(200)?;
    expect(
        "before it is accepted",
        listed(&ws)?,
        listed(&ws)?.is_empty(),
    )?;
    decide(&ws, &action, "apply")?;
    let task = ws.get(&format!("/ai/actions/{action}"));
    let task = match task {
        Ok(found) if found.status == 200 => found.at("/created_id").clone(),
        _ => json!(
            env.scalar::<String>(
                sqlx::query_scalar("SELECT id::text FROM tasks WHERE account_id = $1")
                    .bind(ws.account_id),
            )?
        ),
    };
    let rows = listed(&ws)?;
    let fields: Vec<&Value> = rows.iter().map(|row| &row["data"]["fields"]).collect();
    expect(
        "the values refused",
        &rows,
        fields == [&json!({ "due_on": "2027-03-01" })],
    )?;
    left_out(
        &ws,
        "tasks_update",
        &json!({ "id": task, "due_on": "2027-03-01" }),
    )?;
    proposed(
        &ws,
        "tasks_update",
        &json!({ "id": task, "due_on": "2027-03-02" }),
    )?;
    proposed(&ws, "tasks_update", &json!({ "id": task, "priority": 3 }))?;
    Ok(())
}

fn dismiss_on(ws: &Workspace, day: &str) -> Outcome {
    let args = json!({ "title": "Water the ferns", "due_on": day });
    decide(ws, &proposed(ws, "tasks_create", &args)?, "reject")
}

/// Three alike ask once whether they make a rule. "No" is final for it, and a
/// rule that holds covers what none of the three did.
fn rule(env: &Env) -> Outcome {
    let model = Model::start()?;
    let kim = member_questions::Member::of(env.workspace()?, &model)?;
    let ws = &kim.ws;
    kim.set("timezone", json!(member_questions::zone_at(12..18)?))?;
    ws.env
        .exec(sqlx::query("DELETE FROM ai_providers WHERE user_id = $1").bind(ws.user_id))?;
    let look = || -> Result<Vec<Value>, String> {
        ws.env.exec(
            sqlx::query("UPDATE memberships SET questions_checked_on = NULL WHERE user_id = $1")
                .bind(ws.user_id),
        )?;
        ws.env.exec(
            sqlx::query("UPDATE member_questions SET created_at = created_at - interval '9 days' WHERE user_id = $1")
                .bind(ws.user_id),
        )?;
        let provider = ws.create(
            "/ai/providers",
            json!({ "name": "Local", "kind": "openai", "base_url": format!("http://127.0.0.1:{}/v1", model.port), "model": "llama3", "selected": true }),
        )?;
        run_job(
            ws.env,
            "MemberQuestionJob",
            json!({ "account": ws.account_id, "user": ws.user_id }),
        )?;
        let needs = ws.get("/needs")?;
        ws.delete(&format!("/ai/providers/{provider}"))?.ok()?;
        let items = needs.at("/items").as_array().cloned().unwrap_or_default();
        Ok(items
            .into_iter()
            .filter(|i| i["kind"] == "question")
            .collect())
    };
    let answer = |question: &Value| {
        let id = question["id"].as_str().unwrap_or_default();
        format!("/member_questions/{id}/answer")
    };
    dismiss_on(ws, "2027-03-01")?;
    dismiss_on(ws, "2027-03-02")?;
    expect("after two", look()?, look()?.is_empty())?;
    dismiss_on(ws, "2027-03-03")?;
    let asked = look()?;
    let text = "Never suggest the task “Water the ferns” again?";
    expect(
        "after three",
        &asked,
        asked.len() == 1 && asked[0]["question"]["text"] == text,
    )?;
    ws.post(&answer(&asked[0]), json!({ "text": "Maybe" }))?
        .status(422)?;
    ws.post(&answer(&asked[0]), json!({ "text": "No" }))?
        .status(200)?;
    proposed(
        ws,
        "tasks_create",
        &json!({ "title": "Water the ferns", "due_on": "2027-03-04" }),
    )?;
    expect("asked again after No", look()?, look()?.is_empty())?;

    ws.delete(&answer(&asked[0]))?.status(204)?;
    ws.post(&answer(&asked[0]), json!({ "text": "Yes" }))?
        .status(200)?;
    left_out(
        ws,
        "tasks_create",
        &json!({ "title": "Water the ferns", "due_on": "2027-03-05" }),
    )?;
    let rows = listed(ws)?;
    let rule = rows.first().cloned().unwrap_or_default();
    expect(
        "the rule comes first",
        &rows,
        rule["data"]["rule"] == "title" && rows.len() == 4,
    )?;
    let id = rule["id"].as_str().unwrap_or_default();
    ws.delete(&format!("/corrections/{id}"))?.status(204)?;
    proposed(
        ws,
        "tasks_create",
        &json!({ "title": "Water the ferns", "due_on": "2027-03-06" }),
    )?;
    expect(
        "asked again after it was taken out",
        look()?,
        look()?.is_empty(),
    )
}

/// Neither another member nor a token learns of them.
fn own(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    let page = ws.create("/pages", json!({ "title": "Garden", "body": "" }))?;
    let task = json!({ "title": "Prune the roses", "page_id": page });
    decide(&ws, &proposed(&ws, "tasks_create", &task)?, "reject")?;
    expect(
        "the member's own list",
        listed(&ws)?,
        listed(&ws)?.len() == 1,
    )?;

    let read = |path: &str, token: &str| {
        env.call("GET", path, Some(token), Some(&ws.account()), Body::None)
    };
    let notes = ws.scoped(&["read:notes", "write:notes"])?;
    let all = ws.create_token(json!({ "name": "Script" }))?;
    for path in [
        format!("/pages/{page}/suggestion_decisions"),
        "/suggestion_decisions/people".to_string(),
        "/suggestion_decisions/counts".to_string(),
    ] {
        let seen = read(&path, &notes)?;
        seen.status(200)?;
        let empty = seen.body == json!([]) || seen.body == json!({});
        expect(&format!("{path} for a token for notes"), &seen.body, empty)?;
    }
    let apart = json!({ "title": "Oil the gate" });
    decide(&ws, &proposed(&ws, "tasks_create", &apart)?, "reject")?;
    for token in [&notes, &all] {
        read("/suggestion_decisions/people", token)?.same("", json!([]))?;
        read("/corrections", token)?.status(403)?;
    }

    let (_, lee, _, token) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, lee.ok_or("no user")?, 0)?;
    for path in [
        "/corrections".to_string(),
        format!("/pages/{page}/suggestion_decisions"),
    ] {
        read(&path, &token)?.same("", json!([]))?;
    }
    Ok(())
}

/// A gift with the same name is another gift for another person, and a routine
/// is started again on another day.
fn others(env: &Env) -> Outcome {
    let ws = super::ai::enabled(env)?;
    install(&ws, "people")?;
    let [ana, leo] = [Uuid::new_v4(), Uuid::new_v4()].map(|id| id.to_string());
    let gift = |to: &str| json!({ "title": "Book", "person_id": to, "status": "idea" });
    decide(
        &ws,
        &proposed(&ws, "people_add_gift", &gift(&ana))?,
        "reject",
    )?;
    left_out(&ws, "people_add_gift", &gift(&ana))?;
    proposed(&ws, "people_add_gift", &gift(&leo))?;

    let routine = ws.create(
        "/routines",
        json!({ "name": "Morning", "steps": [{ "title": "Stretch", "minutes": 5 }] }),
    )?;
    let start = json!({ "id": routine });
    decide(&ws, &proposed(&ws, "routines_start", &start)?, "reject")?;
    proposed(&ws, "routines_start", &start)?;
    Ok(())
}

/// Once a kind of record is end-to-end encrypted, the server has no words about
/// one in a correction, and keeps none that it is sent.
fn encrypted(env: &Env) -> Outcome {
    for (extension, collection) in [("aquamarine", "pages"), ("people", "people")] {
        let ws = super::ai::enabled(env)?;
        install(&ws, "people")?;
        let lee = json!({ "data": { "name": "Lee Park" } });
        let lee = ws.create("/extensions/people/records/people", lee)?;
        let page = ws.create("/pages", json!({ "title": "Monday", "body": "" }))?;
        let task = json!({ "title": "Call Lee Park", "page_id": page });
        decide(&ws, &proposed(&ws, "tasks_create", &task)?, "reject")?;
        let kept = json!({ "title": "Oil the gate" });
        decide(&ws, &proposed(&ws, "tasks_create", &kept)?, "reject")?;
        // Of a fact about them, one that they lead, and a tidy-up of both.
        for (key, of, about, fields) in [
            (
                "fact|1",
                "people/people",
                format!("people/{lee}"),
                json!({ "company": "Acme" }),
            ),
            (
                "fact|2",
                "project",
                format!("aquamarine/project-{lee}"),
                json!({ "led_by": "Lee Park" }),
            ),
            (
                "facts_merge",
                "fact",
                format!("people/{lee}"),
                json!({ "merge": ["Lee Park", "Lee"] }),
            ),
        ] {
            let data = json!({ "key": key, "text": "Lee Park", "of": of, "fields": fields,
                "about": { "record": about, "title": "Lee Park" } });
            env.exec(
                sqlx::query(
                    "INSERT INTO suggestion_decisions (account_id, user_id, kind, decision, data, \
                       created_at, updated_at) VALUES ($1, $2, 'change', 'dismissed', $3, now(), now())",
                )
                .bind(ws.account_id)
                .bind(ws.user_id)
                .bind(data),
            )?;
        }
        super::keys::encrypt(env, &ws, extension, collection)?;
        let plain = || -> Result<Vec<String>, String> {
            env.scalar(
                sqlx::query_scalar(
                    "SELECT COALESCE(array_agg(data ->> 'text' ORDER BY data ->> 'text'), '{}') \
                     FROM suggestion_decisions WHERE account_id = $1 AND data IS NOT NULL",
                )
                .bind(ws.account_id),
            )
        };
        // A task may name a person.
        let left = plain()?;
        let expected: &[&str] = match collection {
            "pages" => &[],
            _ => &["Create task “Call Lee Park”", "Create task “Oil the gate”"],
        };
        expect(collection, &left, left == expected)?;
        if collection == "pages" {
            let note = json!({ "title": "Trip to Leeds", "body": "By train" });
            decide(&ws, &proposed(&ws, "notes_create", &note)?, "reject")?;
            expect("a refused note", plain()?, plain()?.is_empty())?;
        }
    }
    Ok(())
}
