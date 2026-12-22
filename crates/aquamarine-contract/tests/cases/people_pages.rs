//! People pages (WP 7.7, G35): notes that mention someone in People propose
//! a "last talked" interaction on their page, with no model.
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::{Days, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("people-pages/proposes-once", proposes_once),
    case("people-pages/sealed-skipped", sealed_skipped),
];

fn uuid(text: &str) -> Result<Uuid, String> {
    Uuid::parse_str(text).map_err(|e| e.to_string())
}

fn person(ws: &Workspace, name: &str) -> Result<String, String> {
    ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": name } }),
    )
}

/// A note written 10 minutes ago: newer ones are still being written. In a
/// workspace of one the server records no editor.
fn note(env: &Env, ws: &Workspace, title: &str, body: &str) -> Result<String, String> {
    let id = ws.create("/pages", json!({ "title": title, "body": body }))?;
    aged(env, &id)?;
    Ok(id)
}

fn aged(env: &Env, page: &str) -> Outcome {
    env.exec(
        sqlx::query("UPDATE pages SET updated_at = now() - interval '10 minutes' WHERE id = $1")
            .bind(uuid(page)?),
    )?;
    Ok(())
}

fn workflow(ws: &Workspace) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "People pages", "instructions": null, "saves": false,
            "tool": "people_last_talked", "tool_arguments": {} }),
    )
}

/// Runs the workflow and answers its run once it ended.
fn run(ws: &Workspace, workflow: &str) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        let first = runs.body.get(0).cloned().unwrap_or(Value::Null);
        if first["status"] != json!("running") && !first.is_null() {
            if first["status"] != json!("done") {
                return Err(format!("the pass ended as {first}"));
            }
            return Ok(first);
        }
        if std::time::Instant::now() > deadline {
            return Err("the pass did not end".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// The waiting interactions, as (id, summary line, arguments).
fn proposed(ws: &Workspace) -> Result<Vec<(String, String, Value)>, String> {
    let needs = ws.get("/needs")?;
    needs.ok()?;
    Ok(needs.body["items"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| item["actions"].as_array().cloned().unwrap_or_default())
        .filter(|a| {
            a["tool"] == json!("people_log_interaction") && a["status"] == json!("proposed")
        })
        .map(|a| {
            (
                a["id"].as_str().unwrap_or_default().to_string(),
                a["summary"].as_str().unwrap_or_default().to_string(),
                a["arguments"].clone(),
            )
        })
        .collect())
}

fn for_person<'a>(
    found: &'a [(String, String, Value)],
    id: &str,
) -> Option<&'a (String, String, Value)> {
    found
        .iter()
        .find(|(_, _, args)| args["person_ids"] == json!([id]))
}

/// A new note proposes `talked` about its title; a daily note and a line
/// that names its day about the line, on that day; a meeting's note `met`
/// about the event. An old note edited today, a line that names several
/// days or one long ago, a person with an interaction that day, a second
/// run, a dismissed proposal and a second note the same day propose
/// nothing.
fn proposes_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let maya = person(&ws, "Maya Chen")?;
    let jordan = person(&ws, "Jordan Blake")?;
    let sam = person(&ws, "Sam Ito")?;
    let ana = person(&ws, "Ana Silva")?;
    let priya = person(&ws, "Priya Rao")?;
    let noor = person(&ws, "Noor Haddad")?;
    let today = Utc::now().date_naive();
    let ago = |days| today - Days::new(days);
    for (who, day) in [(&ana, today), (&priya, ago(5))] {
        ws.create(
            "/extensions/people/records/interactions",
            json!({ "data": { "person_ids": [who], "date": day.to_string(), "kind": "call" } }),
        )?;
    }

    let logged = format!(
        "- [[{}|{}]]: dinner with Priya\n",
        ago(5),
        ago(5).format("%-d %B")
    );
    let written = format!("- {}: museum with Priya\n", ago(4).format("%-d %B %Y"));
    let unclear = format!(
        "- [[{}]] and [[{}]]: camping with Noor\n- [[{}]]: lunch with Noor\n",
        ago(4),
        ago(3),
        ago(60)
    );
    let yearly = note(
        env,
        &ws,
        &today.format("%Y").to_string(),
        &format!("{logged}{written}{unclear}"),
    )?;
    let old = note(env, &ws, "Moving house", "Noor lent me boxes\n")?;
    env.exec(
        sqlx::query("UPDATE pages SET created_at = now() - interval '40 days' WHERE id = $1")
            .bind(uuid(&old)?),
    )?;

    let budget = note(
        env,
        &ws,
        "Budget",
        "# Maya Chen\nLunch with maya, numbers look fine\nMaya's draft is in\nAna called too\n",
    )?;
    note(
        env,
        &ws,
        &ago(3).to_string(),
        "- coffee with Jordon about the venue move and parking for next week\n",
    )?;
    let starts = format!("{}T09:00:00Z", today - Days::new(1));
    let ends = format!("{}T10:00:00Z", today - Days::new(1));
    let event = ws.create(
        "/calendar_events",
        json!({ "title": "Venue walkthrough", "starts_at": starts, "ends_at": ends }),
    )?;
    let meeting = note(
        env,
        &ws,
        "Walkthrough notes",
        &format!("Sam Ito liked the hall [event](aquamarine:aquamarine/event-{event})\n"),
    )?;
    let flow = workflow(&ws)?;
    let done = run(&ws, &flow)?;
    let found = proposed(&ws)?;
    if done["reply"].as_str() != Some("4 talks to log.") || found.len() != 4 {
        return Err(format!("the run answered {done}, proposed {found:?}"));
    }
    let (priya_change, _, args) =
        for_person(&found, &priya).ok_or_else(|| format!("nothing for Priya: {found:?}"))?;
    if args["date"] != json!(ago(4).to_string())
        || args["kind"] != json!("talked")
        || args["summary"] != json!("museum with Priya")
        || args["refs"] != json!([format!("aquamarine/note-{yearly}")])
    {
        return Err(format!("Priya's talk is {args}"));
    }
    if for_person(&found, &noor).is_some() {
        return Err(format!("Noor's lines and old note name no day: {found:?}"));
    }
    let (maya_change, line, args) =
        for_person(&found, &maya).ok_or_else(|| format!("nothing for Maya: {found:?}"))?;
    // The note's day in the workspace's zone, which may differ from UTC's.
    let day = args["date"].as_str().unwrap_or_default().to_string();
    let near = [today - Days::new(1), today, today + Days::new(1)];
    if !near.iter().any(|d| d.to_string() == day) {
        return Err(format!("Maya's talk is dated {day}"));
    }
    let shown = chrono::NaiveDate::parse_from_str(&day, "%Y-%m-%d")
        .map_err(|e| e.to_string())?
        .format("%-d %b");
    if *line != format!("Maya Chen · last talked about: Budget, {shown}") {
        return Err(format!("Maya's line reads {line:?}"));
    }
    if args["kind"] != json!("talked")
        || args["summary"] != json!("Budget")
        || args["refs"] != json!([format!("aquamarine/note-{budget}")])
    {
        return Err(format!("Maya's talk is {args}"));
    }
    let (_, line, args) =
        for_person(&found, &jordan).ok_or_else(|| format!("nothing for Jordan: {found:?}"))?;
    if *line
        != format!(
            "Jordan Blake · last talked about: coffee with Jordon about the venue move and, {}",
            ago(3).format("%-d %b")
        )
        || args["date"] != json!(ago(3).to_string())
        || args["kind"] != json!("talked")
    {
        return Err(format!("Jordan's talk is {line:?} {args}"));
    }
    let (_, line, args) =
        for_person(&found, &sam).ok_or_else(|| format!("nothing for Sam: {found:?}"))?;
    if args["kind"] != json!("met")
        || args["summary"] != json!("Venue walkthrough")
        || args["date"] != json!((today - Days::new(1)).to_string())
        || args["refs"] != json!([format!("aquamarine/note-{meeting}")])
    {
        return Err(format!("Sam's talk is {line:?} {args}"));
    }
    if for_person(&found, &ana).is_some() {
        return Err("Ana got a second interaction on a day she has one".into());
    }

    // Dismissed, Maya's and Priya's don't come back: not on the next run,
    // not when the note is edited, not from another note the same day. A
    // line for another day in Priya's note is still proposed.
    for change in [maya_change, priya_change] {
        ws.post(&format!("/ai/actions/{change}/reject"), json!({}))?
            .ok()?;
    }
    let added = format!("- [[{}]]: ice cream with Priya\n", ago(2));
    ws.patch(
        &format!("/pages/{yearly}"),
        json!({ "body": format!("{logged}{written}{unclear}{added}") }),
    )?
    .ok()?;
    aged(env, &yearly)?;
    ws.patch(
        &format!("/pages/{budget}"),
        json!({ "body": "Lunch with maya, numbers look fine\nMaya again after lunch\n" }),
    )?
    .ok()?;
    aged(env, &budget)?;
    note(env, &ws, "Hiring", "Maya Chen joined the interview\n")?;
    let again = run(&ws, &flow)?;
    let after = proposed(&ws)?;
    if again["reply"].as_str() != Some("1 talk to log.") || after.len() != 3 {
        return Err(format!(
            "the second run answered {again}, waiting: {after:?}"
        ));
    }
    if for_person(&after, &priya).is_none_or(|(_, _, a)| a["date"] != json!(ago(2).to_string())) {
        return Err(format!("Priya's added line is not waiting: {after:?}"));
    }
    Ok(())
}

/// Encrypted notes and people can't be read on the server: they are left
/// out and counted in the run's line, and the plain ones still propose.
fn sealed_skipped(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let maya = person(&ws, "Maya Chen")?;
    env.exec(
        sqlx::query(
            "UPDATE extension_installs SET encrypted_collections = '{\"people\": 1}' \
             WHERE account_id = $1 AND extension_id = 'people'",
        )
        .bind(ws.account_id),
    )?;
    ws.post(
        "/extensions/people/records/people",
        json!({ "id": Uuid::new_v4().to_string(), "ciphertext": super::keys::blob()?, "key_version": 1 }),
    )?
    .status(201)?;
    env.exec(
        sqlx::query(
            "INSERT INTO pages (account_id, title, body, ciphertext, key_version, created_at, updated_at) \
             VALUES ($1, '', '', 'sealed', 1, now(), now() - interval '10 minutes')",
        )
        .bind(ws.account_id),
    )?;
    note(env, &ws, "Budget", "Lunch with Maya\n")?;
    let flow = workflow(&ws)?;
    let done = run(&ws, &flow)?;
    let want = "1 talk to log. Skipped 1 encrypted note and 1 encrypted person.";
    if done["reply"].as_str() != Some(want) {
        return Err(format!("the run answered {done}"));
    }
    let found = proposed(&ws)?;
    if found.len() != 1 || for_person(&found, &maya).is_none() {
        return Err(format!("proposed {found:?}"));
    }
    Ok(())
}
