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
    case("people-pages/logged-once", logged_once),
    case("people-pages/waits-once", waits_once),
    case("people-pages/corrected-once", corrected_once),
    case("people-pages/update-summary", update_summary),
    case("people-pages/drop-waits", drop_waits),
    case("people-pages/accepted-once", accepted_once),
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
        json!({ "name": "People pages", "instructions": null, "level": "ask",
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
    let lena = person(&ws, "Lena Ortiz")?;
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
    // Yesterday in its own zone began the day before in UTC.
    let fair = ws.create(
        "/calendar_events",
        json!({ "title": "Fair", "all_day": true, "timezone": "Pacific/Kiritimati",
            "starts_at": ago(1).to_string(), "ends_at": today.to_string() }),
    )?;
    note(
        env,
        &ws,
        "Fair notes",
        &format!("Lena Ortiz ran a stall [event](aquamarine:aquamarine/event-{fair})\n"),
    )?;
    let flow = workflow(&ws)?;
    let done = run(&ws, &flow)?;
    let found = proposed(&ws)?;
    if done["reply"].as_str() != Some("5 talks to log.") || found.len() != 5 {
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
    if for_person(&found, &lena).is_none_or(|(_, _, a)| a["date"] != json!(ago(1).to_string())) {
        return Err(format!("Lena's talk is not on the event's day: {found:?}"));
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
    if again["reply"].as_str() != Some("1 talk to log.") || after.len() != 4 {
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

const LOG: &str = "people_log_interaction";
const INTERACTIONS: &str = "/extensions/people/records/interactions";

pub fn with_model(env: &Env) -> Result<Workspace<'_>, String> {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    ws.patch("/ai/settings", json!({ "ai_enabled": true }))?
        .ok()?;
    ws.create(
        "/ai/providers",
        json!({ "name": "Local", "kind": "openai", "base_url": "http://127.0.0.1:9/v1", "model": "llama3", "api_key": "sk-x" }),
    )?;
    Ok(ws)
}

fn talk(who: &str, kind: &str, summary: &str) -> Value {
    json!({ "person_ids": [who], "date": "2026-12-18", "kind": kind, "summary": summary })
}

fn talks_workflow(ws: &Workspace, saves: bool) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "Log talks", "instructions": "Log my talks.", "runs_on": "device", "level": if saves { "auto" } else { "ask" } }),
    )
}

/// Starts a run whose tool calls the test sends, as a device does.
pub fn device_run(ws: &Workspace, workflow: &str) -> Result<String, String> {
    let started = ws.post(
        &format!("/workflows/{workflow}/run"),
        json!({ "asked": true, "loop": "device" }),
    )?;
    started.status(201)?;
    let run = started.at("/run_id").as_str();
    Ok(run.ok_or("the answer has no run_id")?.to_string())
}

/// What the run is told about one tool call.
pub fn call(ws: &Workspace, run: &str, name: &str, arguments: Value) -> Result<String, String> {
    let answered = ws.post(
        &format!("/ai/runs/{run}/tool_calls"),
        json!({ "calls": [{ "id": "a", "name": name, "arguments": arguments }] }),
    )?;
    answered.status(200)?;
    answered.same("/results/0/is_error", json!(false))?;
    let told = answered.at("/results/0/content").as_str();
    Ok(told.unwrap_or_default().to_string())
}

fn logged(env: &Env, ws: &Workspace) -> Result<i64, String> {
    env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM extension_records WHERE account_id = $1 \
             AND extension_id = 'people' AND collection = 'interactions'",
        )
        .bind(ws.account_id),
    )
}

/// A run that logs an interaction of a kind its person already has that
/// day is told which one that is and changes nothing, unless both have a
/// time and the times differ. Another kind or person is logged. The one
/// already there can be corrected, and deleting it waits for the member in
/// a run that saves at once.
fn logged_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let maya = person(&ws, "Maya Chen")?;
    let sam = person(&ws, "Sam Ito")?;
    let dinner = ws.create(
        INTERACTIONS,
        json!({ "data": talk(&maya, "meal", "Dinner at the harbour") }),
    )?;
    let run = device_run(&ws, &talks_workflow(&ws, true)?)?;
    let call = |name: &str, arguments: Value| call(&ws, &run, name, arguments);
    let count = || logged(env, &ws);

    let mut later = talk(&maya, "meal", "Supper after the show");
    later["time"] = json!("21:30");
    for again in [
        talk(&maya, "meal", "Dinner near the harbour"),
        later.clone(),
    ] {
        let told = call(LOG, again)?;
        if !told.contains(&dinner) || !told.contains("Dinner at the harbour") {
            return Err(format!("the repeat was answered {told:?}"));
        }
    }
    if count()? != 1 {
        return Err(format!("{} interactions after the repeats", count()?));
    }

    call(LOG, talk(&maya, "call", "Lift home"))?;
    call(LOG, talk(&sam, "meal", "Lunch"))?;
    call(
        "people_update_interaction",
        json!({ "id": dinner, "time": "18:00" }),
    )?;
    ws.get(&format!("{INTERACTIONS}/{dinner}"))?
        .same("/data/time", json!("18:00"))?;
    call(LOG, later)?;
    if count()? != 4 {
        return Err(format!("{} interactions, not 4", count()?));
    }

    call("people_delete_interaction", json!({ "id": dinner }))?;
    let delete: String = env.scalar(
        sqlx::query_scalar(
            "SELECT status || ' ' || summary FROM ai_actions \
             WHERE ai_run_id = $1 AND tool = 'people_delete_interaction'",
        )
        .bind(uuid(&run)?),
    )?;
    if delete != "proposed People: delete interaction “Maya Chen, 18 Dec: Dinner at the harbour”"
        || count()? != 4
    {
        return Err(format!("the delete was recorded as {delete:?}"));
    }
    let step = ws.create(
        "/workflows",
        json!({ "name": "Drop dinner", "instructions": null, "level": "auto",
            "tool": "people_delete_interaction", "tool_arguments": { "id": dinner } }),
    )?;
    self::run(&ws, &step)?;
    if count()? != 4 {
        return Err("a workflow's own step deleted the dinner without asking".into());
    }
    Ok(())
}

/// A talk that waits for the member is not proposed again by another
/// workflow, and one the same workflow proposes again replaces it. It can't
/// be accepted once the member logged the talk by hand.
fn waits_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let maya = person(&ws, "Maya Chen")?;
    let first = talks_workflow(&ws, false)?;
    let run = device_run(&ws, &first)?;
    call(&ws, &run, LOG, talk(&maya, "meal", "Lunch"))?;
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": "Done" }),
    )?
    .status(200)?;

    let other = device_run(&ws, &talks_workflow(&ws, false)?)?;
    let told = call(&ws, &other, LOG, talk(&maya, "meal", "Had lunch"))?;
    let waiting = proposed(&ws)?;
    if !told.contains("already waits") || waiting.len() != 1 || waiting[0].2["summary"] != "Lunch" {
        return Err(format!(
            "another run was told {told:?}, waiting: {waiting:?}"
        ));
    }

    let again = device_run(&ws, &first)?;
    call(
        &ws,
        &again,
        LOG,
        talk(&maya, "meal", "Lunch, pottery class"),
    )?;
    let waiting = proposed(&ws)?;
    if waiting.len() != 1
        || waiting[0].1 != "People: log interaction “Maya Chen, 18 Dec: Lunch, pottery class”"
    {
        return Err(format!("after the second run, waiting: {waiting:?}"));
    }

    ws.create(
        INTERACTIONS,
        json!({ "data": talk(&maya, "meal", "Lunch by the river") }),
    )?;
    ws.post(&format!("/ai/actions/{}/apply", waiting[0].0), json!({}))?
        .refused(409, "People already has this one: “Lunch by the river”.")?;
    Ok(())
}

/// A proposal that corrects the day of one that waits takes its place, from
/// a later run or the same one. Another workflow's change can't be replaced.
fn corrected_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let maya = person(&ws, "Maya Chen")?;
    let on = |day: &str| {
        let mut talk = talk(&maya, "meal", "Lunch");
        talk["date"] = json!(day);
        talk
    };
    let correcting = |day: &str, change: &str| {
        let mut talk = on(day);
        talk["replaces_change"] = json!(change);
        talk
    };
    let first = talks_workflow(&ws, false)?;
    let run = device_run(&ws, &first)?;
    call(&ws, &run, LOG, on("2026-12-21"))?;
    ws.post(
        &format!("/ai/runs/{run}/finish"),
        json!({ "reply": "Done" }),
    )?
    .status(200)?;

    let mut waiting = proposed(&ws)?;
    let again = device_run(&ws, &first)?;
    for day in ["2026-12-20", "2026-12-19"] {
        call(&ws, &again, LOG, correcting(day, &waiting[0].0))?;
        waiting = proposed(&ws)?;
        if waiting.len() != 1 || waiting[0].2 != on(day) {
            return Err(format!("corrected to {day}, waiting: {waiting:?}"));
        }
    }

    let other = device_run(&ws, &talks_workflow(&ws, false)?)?;
    let refused = ws.post(
        &format!("/ai/runs/{other}/tool_calls"),
        json!({ "calls": [{ "id": "a", "name": LOG, "arguments": correcting("2026-12-18", &waiting[0].0) }] }),
    )?;
    refused.same("/results/0/is_error", json!(true))?;
    if proposed(&ws)? != waiting {
        return Err(format!("another workflow left {:?}", proposed(&ws)?));
    }
    Ok(())
}

/// An update that waits names its record and what changes in it, with the
/// life event that a shorter list would lose.
fn update_summary(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let day = |date: &str| {
        chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .map(|day| day.format("%-d %b").to_string())
            .map_err(|e| e.to_string())
    };
    let maya = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Maya Chen", "life_events": [
            { "label": "Moved to Leeds", "date": "2019-03-01" },
            { "label": "New job", "date": "2020-05-02" },
        ] } }),
    )?;
    let ben = person(&ws, "Ben Okafor")?;
    let lunch = ws.create(
        INTERACTIONS,
        json!({ "data": talk(&maya, "meal", "Lunch") }),
    )?;
    let run = device_run(&ws, &talks_workflow(&ws, false)?)?;
    let cases = [
        (
            "people_update_interaction",
            json!({ "id": lunch, "person_ids": [maya, ben], "kind": "meal", "summary": "Dinner" }),
            format!(
                "People: update interaction “Maya Chen, {}: Ben Okafor added to people, summary to Dinner”",
                day("2026-12-18")?
            ),
        ),
        (
            "people_update",
            json!({ "id": maya, "life_events": [{ "label": "New job", "date": "2020-05-02" }] }),
            "People: update “Maya Chen: Moved to Leeds removed from life events”".to_string(),
        ),
    ];
    for (tool, arguments, want) in cases {
        call(&ws, &run, tool, arguments)?;
        let summary: String = env.scalar(
            sqlx::query_scalar(
                "SELECT summary FROM ai_actions WHERE account_id = $1 AND tool = $2 AND status = 'proposed'",
            )
            .bind(ws.account_id)
            .bind(tool),
        )?;
        if summary != want {
            return Err(format!("{tool} reads {summary:?}, not {want:?}"));
        }
    }
    Ok(())
}

/// In a run that saves at once, an update that takes an item out of a list
/// waits, until the run sends the whole list. One that changes nothing is
/// neither saved nor proposed.
fn drop_waits(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let moved = json!({ "label": "Moved to Leeds", "date": "2019-03-01" });
    let job = json!({ "label": "New job", "date": "2020-05-02" });
    let maya = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Maya Chen", "life_events": [moved] } }),
    )?;
    let run = device_run(&ws, &talks_workflow(&ws, true)?)?;
    let update = |events: Value| {
        call(
            &ws,
            &run,
            "people_update",
            json!({ "id": maya, "life_events": events }),
        )
    };
    let events = || -> Result<Value, String> {
        let record = ws.get(&format!("/extensions/people/records/people/{maya}"))?;
        record.ok()?;
        Ok(record.at("/data/life_events").clone())
    };
    let statuses = || -> Result<Vec<String>, String> {
        env.scalar(
            sqlx::query_scalar(
                "SELECT COALESCE(array_agg(status::text ORDER BY created_at), '{}') FROM ai_actions WHERE account_id = $1",
            )
            .bind(ws.account_id),
        )
    };

    let told = update(json!([moved]))?;
    if !told.contains("already says this") || !statuses()?.is_empty() {
        return Err(format!(
            "the same list was told {told:?}: {:?}",
            statuses()?
        ));
    }
    let told = update(json!([job]))?;
    if !told.starts_with("Waiting") || events()? != json!([moved]) {
        return Err(format!("a shorter list was told {told:?}: {}", events()?));
    }
    update(json!([moved, job]))?;
    if events()? != json!([moved, job]) || statuses()? != ["replaced", "applied"] {
        return Err(format!(
            "the whole list left {}: {:?}",
            events()?,
            statuses()?
        ));
    }
    Ok(())
}

/// Of two waiting proposals of one talk accepted together, the first is
/// logged and the second is refused and still waits.
fn accepted_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let maya = person(&ws, "Maya Chen")?;
    let run = device_run(&ws, &talks_workflow(&ws, false)?)?;
    call(&ws, &run, LOG, talk(&maya, "meal", "Lunch"))?;
    // Two runs that propose at the same moment don't see each other.
    env.exec(
        sqlx::query(
            "INSERT INTO ai_actions (ai_run_id, user_id, account_id, tool, arguments, summary, created_at, updated_at) \
             SELECT ai_run_id, user_id, account_id, tool, arguments, summary, \
             created_at + interval '1 second', updated_at FROM ai_actions WHERE ai_run_id = $1",
        )
        .bind(uuid(&run)?),
    )?;
    let ids: Vec<String> = proposed(&ws)?.into_iter().map(|(id, _, _)| id).collect();
    let answer = ws.post(
        "/ai/actions/batch",
        json!({ "ids": ids, "decision": "accept", "together": true }),
    )?;
    answer.ok()?;
    let mut statuses: Vec<i64> = answer.body["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| r["status"].as_i64())
        .collect();
    statuses.sort_unstable();
    if statuses != [200, 409] || logged(env, &ws)? != 1 || proposed(&ws)?.len() != 1 {
        return Err(format!("accepting both answered {}", answer.body));
    }
    Ok(())
}
