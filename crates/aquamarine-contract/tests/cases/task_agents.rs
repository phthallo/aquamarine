//! The task agents (WP 7.5): their rule passes run as workflow tool steps
//! with no model, and what they leave for the member outside change sets.
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::{Datelike, Days, NaiveDate, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case};

pub const CASES: &[Case] = &[
    case("task-agents/stuck", stuck),
    case("task-agents/stuck-while-reordered", stuck_while_reordered),
    case("task-agents/close-out", close_out),
    case("task-agents/commitments", commitments),
    case("task-agents/follow-ups", follow_ups),
    case("task-agents/best-hours", best_hours),
    case("task-agents/week-defender", week_defender),
];

fn uuid(text: &str) -> Result<Uuid, String> {
    Uuid::parse_str(text).map_err(|e| e.to_string())
}

fn day(offset: i64) -> NaiveDate {
    let today = Utc::now().date_naive();
    if offset >= 0 {
        today + Days::new(offset as u64)
    } else {
        today - Days::new(offset.unsigned_abs())
    }
}

/// Runs the workflow and answers its newest run once it ended.
fn run(ws: &Workspace, workflow: &str) -> Result<Value, String> {
    ws.post(&format!("/workflows/{workflow}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let runs = ws.get(&format!("/workflows/{workflow}/runs"))?;
        let first = runs.body.get(0).cloned().unwrap_or(Value::Null);
        if first["status"] != json!("running") && !first.is_null() {
            return Ok(first);
        }
        if std::time::Instant::now() > deadline {
            return Err("the workflow's run did not end".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

fn move_to(ws: &Workspace, task: &str, offset: i64) -> Outcome {
    ws.patch(
        &format!("/tasks/{task}"),
        json!({ "due_on": day(offset).to_string() }),
    )?
    .ok()
}

/// The flagged tasks as (id, reason, moves), in the route's order.
fn flagged(ws: &Workspace) -> Result<Vec<(String, String, i64)>, String> {
    let listed = ws.get("/stuck_tasks")?;
    listed.ok()?;
    Ok(listed.body["stuck"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|s| {
            (
                s["task_id"].as_str().unwrap_or_default().to_string(),
                s["reason"].as_str().unwrap_or_default().to_string(),
                s["moves"].as_i64().unwrap_or_default(),
            )
        })
        .collect())
}

/// A task moved 3 times, or 14 days past due and untouched, is flagged;
/// a done one is not. The pass never waits in Needs you, whatever the
/// tier. A kept task comes back only after 3 more moves.
fn stuck(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let moved = ws.create(
        "/tasks",
        json!({ "title": "Venue walkthrough", "due_on": day(1).to_string() }),
    )?;
    for offset in [2, 3, 4] {
        move_to(&ws, &moved, offset)?;
    }
    let idle = ws.create(
        "/tasks",
        json!({ "title": "Renew passport", "due_on": day(-20).to_string() }),
    )?;
    env.exec(
        sqlx::query("UPDATE tasks SET updated_at = now() - interval '15 days' WHERE id = $1")
            .bind(uuid(&idle)?),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Fresh", "due_on": day(1).to_string() }),
    )?;
    let done = ws.create(
        "/tasks",
        json!({ "title": "Done", "due_on": day(1).to_string() }),
    )?;
    for offset in [2, 3, 4] {
        move_to(&ws, &done, offset)?;
    }
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?
        .ok()?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Stuck", "instructions": null, "level": "ask", "tool": "tasks_find_stuck",
            "tool_arguments": {} }),
    )?;
    let ran = run(&ws, &workflow)?;
    if ran["status"] != json!("done") {
        return Err(format!("the pass ended as {ran}"));
    }
    let mut found = flagged(&ws)?;
    found.sort();
    let mut want = vec![
        (moved.clone(), "moved".to_string(), 3),
        (idle.clone(), "idle".to_string(), 0),
    ];
    want.sort();
    if found != want {
        return Err(format!("flagged {found:?}"));
    }
    ws.get("/needs")?.same("/count", json!(0))?;

    ws.post(&format!("/stuck_tasks/{moved}/keep"), json!({}))?
        .status(204)?;
    run(&ws, &workflow)?;
    move_to(&ws, &moved, 5)?;
    move_to(&ws, &moved, 6)?;
    run(&ws, &workflow)?;
    if flagged(&ws)?.iter().any(|f| f.0 == moved) {
        return Err("a kept task came back before 3 more moves".into());
    }
    move_to(&ws, &moved, 7)?;
    run(&ws, &workflow)?;
    if !flagged(&ws)?.contains(&(moved.clone(), "moved".to_string(), 6)) {
        return Err(format!("after 3 more moves: {:?}", flagged(&ws)?));
    }

    ws.post(&format!("/stuck_tasks/{}/keep", Uuid::new_v4()), json!({}))?
        .status(404)?;
    let split = || ws.post(&format!("/stuck_tasks/{idle}/split"), json!({}));
    split()?.status(403)?;
    ws.patch(&format!("/tasks/{idle}"), json!({ "parent_id": moved }))?
        .ok()?;
    let mut parents = ws.get("/stuck_tasks")?.pluck("/stuck", "parent_id");
    parents.sort_by_key(Value::is_null);
    if parents != [json!(moved), Value::Null] {
        return Err(format!("the flagged tasks are under {parents:?}"));
    }
    env.exec(sqlx::query("UPDATE users SET ai_enabled = true WHERE id = $1").bind(ws.user_id))?;
    split()?.refused(422, "Subtasks can't be split.")?;
    Ok(())
}

/// Close-out waits while the member is here; once they are away after the
/// workday, on Ask it proposes moving today's and overdue timed tasks to
/// the same time tomorrow, never their due dates, names untimed ones as
/// slipped in tomorrow's daily note, and saves nothing. One whose time is in
/// the hours without AI stays where it is. A second run that
/// day does nothing.
fn close_out(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch(
        "/me",
        json!({ "preferences": { "timezone": "UTC", "work_start": "00:00", "work_end": "00:00",
            "work_days": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
            "ai_off_start": "21:00", "ai_off_end": "23:30" } }),
    )?
    .ok()?;
    let today = ws.create(
        "/tasks",
        json!({ "title": "Draft contract", "due_on": day(0).to_string(), "priority": 2 }),
    )?;
    let overdue = ws.create(
        "/tasks",
        json!({ "title": "Book trains", "due_on": day(-3).to_string() }),
    )?;
    let timed = ws.create(
        "/tasks",
        json!({ "title": "Call Sam", "due_on": day(0).to_string(), "scheduled_at": format!("{}T00:00:00Z", day(0)) }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Stretch", "due_on": day(-1).to_string(), "scheduled_at": format!("{}T21:30:00Z", day(-1)) }),
    )?;
    let later = ws.create(
        "/tasks",
        json!({ "title": "Later", "due_on": day(3).to_string() }),
    )?;
    let repeating = ws.create(
        "/tasks",
        json!({ "title": "Water plants", "due_on": day(0).to_string(), "recurrence": "daily" }),
    )?;
    let done = ws.create(
        "/tasks",
        json!({ "title": "Sent invoice", "due_on": day(0).to_string() }),
    )?;
    ws.post(&format!("/tasks/{done}/complete"), json!({}))?
        .ok()?;
    // Edit etiquette holds an agent's write to a record edited in the last
    // 5 minutes.
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Close-out", "instructions": null, "level": "ask", "tool": "tasks_close_out",
            "tool_arguments": {} }),
    )?;
    let task = |task: &str| -> Result<Value, String> {
        let got = ws.get(&format!("/tasks/{task}"))?;
        got.ok()?;
        Ok(json!([got.body["due_on"], got.body["scheduled_at"]]))
    };
    let tasks = [&today, &overdue, &timed, &later, &repeating];
    let before = tasks
        .iter()
        .map(|t| task(t))
        .collect::<Result<Vec<_>, _>>()?;

    env.exec(
        sqlx::query(
            "INSERT INTO member_presence (account_id, user_id, last_seen_at) VALUES ($1, $2, now())",
        )
        .bind(ws.account_id)
        .bind(ws.user_id),
    )?;
    let here = run(&ws, &workflow)?;
    if here["actions"] != json!([]) {
        return Err(format!(
            "Close-out proposed while the member was here: {here}"
        ));
    }

    env.exec(
        sqlx::query(
            "UPDATE member_presence SET last_seen_at = now() - interval '3 hours' \
             WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    let closed = run(&ws, &workflow)?;
    let after = tasks
        .iter()
        .map(|t| task(t))
        .collect::<Result<Vec<_>, _>>()?;
    if after != before {
        return Err(format!(
            "the Ask tier saved changes: {before:?} became {after:?}"
        ));
    }
    let proposed: Vec<(Value, Value)> = closed["actions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["status"] == json!("proposed"))
        .map(|a| (a["tool"].clone(), a["arguments"].clone()))
        .collect();
    let note = "## Close-out\n\nYesterday: 1 task done\nMoved here: Call Sam\n\
        Slipped: Draft contract, Book trains\nFirst up: Call Sam\n";
    let want = vec![
        (
            json!("tasks_update"),
            json!({ "id": timed, "scheduled_at": format!("{}T00:00", day(1)) }),
        ),
        (
            json!("notes_append"),
            json!({ "date": day(1).to_string(), "text": note }),
        ),
    ];
    if proposed != want || closed["actions"].as_array().map(Vec::len) != Some(2) {
        return Err(format!("the run proposed {}", closed["actions"]));
    }

    let again = run(&ws, &workflow)?;
    if again["actions"] != json!([]) {
        return Err(format!("a second run proposed again: {again}"));
    }
    Ok(())
}

/// Commitment catcher, with AI off: a promise to one person in People
/// becomes a task waiting on its line of the note, linked to the person.
/// Questions, promises to two people and lines with no promise are left,
/// a line is read once, and a promise whose task is already open or linked
/// on the line is left.
fn commitments(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let maya = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Maya Okafor" } }),
    )?;
    let sam = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Sam Chen" } }),
    )?;
    let note = ws.create(
        "/pages",
        json!({ "title": "Monday", "body": "- ill send maya the budget by friday\n\
            Will Maya send the budget?\n\
            I'll email Sam and Maya the notes\n\
            Lunch with Sam was good\n\
            Good call. i promised to review sam's draft\n" }),
    )?;
    // Notes still being written wait; this one was written 10 minutes ago.
    // In a workspace of one, the server records no editor.
    env.exec(
        sqlx::query("UPDATE pages SET updated_at = now() - interval '10 minutes' WHERE id = $1")
            .bind(uuid(&note)?),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Commitment catcher", "instructions": null, "level": "ask",
            "tool": "tasks_find_commitments", "tool_arguments": {} }),
    )?;
    run(&ws, &workflow)?;

    let marks = format!("/records/page/{note}/marks");
    let shown = ws.get(&marks)?;
    shown.ok()?;
    let found: Vec<(Value, Value, Value)> = shown.body["marks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|m| {
            (
                m["arguments"]["title"].clone(),
                m["arguments"]["record_refs"].clone(),
                m["arguments"]["source_text"].clone(),
            )
        })
        .collect();
    let want = vec![
        (
            json!("Send maya the budget"),
            json!([format!("people/{maya}")]),
            json!("ill send maya the budget by friday"),
        ),
        (
            json!("Review sam's draft"),
            json!([format!("people/{sam}")]),
            json!("i promised to review sam's draft"),
        ),
    ];
    if found != want {
        return Err(format!("drafted {found:?}"));
    }
    shown.same("/marks/0/kind", json!("suggestion"))?;
    let due = shown.body["marks"][0]["arguments"]["due_on"]
        .as_str()
        .and_then(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .ok_or("the budget task has no due day")?;
    if due.weekday() != chrono::Weekday::Fri || due < day(0) || due > day(7) {
        return Err(format!(
            "the budget task is due {due}, not the coming Friday"
        ));
    }
    if shown.body["marks"][1]["arguments"].get("due_on").is_some() {
        return Err("a promise with no day got a due day".into());
    }

    run(&ws, &workflow)?;
    let again = ws.get(&marks)?;
    again.ok()?;
    if again.body["marks"].as_array().map(Vec::len) != Some(2) {
        return Err(format!("a second run drafted again: {}", again.body));
    }

    // A new line whose task is already open drafts nothing.
    ws.create("/tasks", json!({ "title": "Send Sam the slides" }))?;
    ws.patch(
        &format!("/pages/{note}"),
        json!({ "body": "- ill send maya the budget by friday\n\
            Good call. i promised to review sam's draft\n\
            i'll send sam the slides\n" }),
    )?
    .ok()?;
    env.exec(
        sqlx::query("UPDATE pages SET updated_at = now() - interval '10 minutes' WHERE id = $1")
            .bind(uuid(&note)?),
    )?;
    run(&ws, &workflow)?;
    let third = ws.get(&marks)?;
    third.ok()?;
    if third.body["marks"].as_array().map(Vec::len) != Some(2) {
        return Err(format!("an open task was drafted again: {}", third.body));
    }

    // An added task's link changes its line, which is not a new promise,
    // even when the task is done.
    let budget = third.body["marks"][0]["id"].as_str().unwrap_or_default();
    ws.post(&format!("/ai/actions/{budget}/apply"), json!({}))?
        .ok()?;
    let body = ws.get(&format!("/pages/{note}"))?.body["body"].clone();
    if !body
        .as_str()
        .is_some_and(|b| b.starts_with("- ill [Send maya the budget]("))
    {
        return Err(format!("the promise was not linked: {body}"));
    }
    env.exec(
        sqlx::query(
            "UPDATE tasks SET status = 'done', completed_at = now() WHERE title = $1 \
             AND account_id = (SELECT account_id FROM pages WHERE id = $2)",
        )
        .bind("Send maya the budget")
        .bind(uuid(&note)?),
    )?;
    env.exec(
        sqlx::query("UPDATE pages SET updated_at = now() - interval '10 minutes' WHERE id = $1")
            .bind(uuid(&note)?),
    )?;
    run(&ws, &workflow)?;
    let fourth = ws.get(&marks)?;
    fourth.ok()?;
    let waiting: Vec<&Value> = fourth.body["marks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["kind"] == json!("suggestion"))
        .map(|m| &m["arguments"]["title"])
        .collect();
    if waiting != [&json!("Review sam's draft")] {
        return Err(format!("a linked promise was drafted again: {waiting:?}"));
    }
    Ok(())
}

/// Waiting-on, with AI off: a paused task linked to a person and waiting
/// 3 days gets one drafted follow-up, never sent; Mark sent clears it and
/// no new one comes for 3 more days. Tasks with no person, or paused a day
/// ago, get none.
fn follow_ups(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    super::extensions::install(&ws, "people")?;
    let maya = ws.create(
        "/extensions/people/records/people",
        json!({ "data": { "name": "Maya Okafor" } }),
    )?;
    let person = format!("people/{maya}");
    let task = |title: &str, refs: Value| -> Result<String, String> {
        let id = ws.create("/tasks", json!({ "title": title, "record_refs": refs }))?;
        ws.post(&format!("/tasks/{id}/pause"), json!({}))?.ok()?;
        Ok(id)
    };
    let waiting = task("Contract back from Maya.", json!([person]))?;
    let alone = task("Hear back from the bank", json!([]))?;
    // Paused just now: not waiting long enough.
    task("Photos from Maya", json!([person]))?;
    env.exec(
        sqlx::query(
            "UPDATE tasks SET paused_at = now() - interval '4 days', updated_at = now() - interval '4 days' \
             WHERE id = ANY($1)",
        )
        .bind(vec![uuid(&waiting)?, uuid(&alone)?]),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Waiting-on", "instructions": null, "level": "ask",
            "tool": "tasks_draft_follow_ups", "tool_arguments": {} }),
    )?;
    run(&ws, &workflow)?;

    let listed = ws.get("/follow_ups")?;
    listed.ok()?;
    let drafts = listed.body["follow_ups"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if drafts.len() != 1 {
        return Err(format!("drafted {}", listed.body));
    }
    listed.same("/follow_ups/0/task_id", json!(waiting))?;
    listed.same("/follow_ups/0/person", json!("Maya Okafor"))?;
    listed.same(
        "/follow_ups/0/text",
        json!("Hi Maya, just checking in on \"Contract back from Maya\". Any news?"),
    )?;
    let id = drafts[0]["id"].as_str().ok_or("no id")?.to_string();

    run(&ws, &workflow)?;
    let again = ws.get("/follow_ups")?;
    if again.body["follow_ups"].as_array().map(Vec::len) != Some(1) {
        return Err(format!("a second run drafted again: {}", again.body));
    }
    ws.post(&format!("/follow_ups/{id}/sent"), json!({}))?
        .status(204)?;
    ws.post(&format!("/follow_ups/{id}/sent"), json!({}))?
        .status(404)?;
    run(&ws, &workflow)?;
    ws.get("/follow_ups")?.same("/follow_ups", json!([]))?;
    Ok(())
}

/// Best hours, with AI off: none until there are 8 focus sessions and done
/// tasks over 3 days; then the 2 hours holding the most focus, on the
/// workspace's clock. Sessions are made through the API, as the app makes
/// them, and only moved back in time here.
fn best_hours(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    ws.patch(
        "/me",
        json!({ "preferences": { "timezone": "Australia/Sydney" } }),
    )?
    .ok()?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Best hours", "instructions": null, "level": "ask",
            "tool": "tasks_best_hours", "tool_arguments": {} }),
    )?;
    ws.get("/best_hours")?.same("/best_hours", Value::Null)?;
    // 09:00 to 11:00 in Sydney (UTC+11) is 22:00 to 00:00 UTC.
    for days_ago in 1..=4 {
        let id = ws.create("/focus_sessions", json!({ "planned_minutes": 90 }))?;
        ws.post(
            &format!("/focus_sessions/{id}/finish"),
            json!({ "outcome": "finished" }),
        )?
        .ok()?;
        env.exec(
            sqlx::query(
                "UPDATE focus_sessions SET started_at = date_trunc('day', now() AT TIME ZONE 'UTC') \
                   - make_interval(days => $2) - interval '2 hours', \
                 ended_at = date_trunc('day', now() AT TIME ZONE 'UTC') \
                   - make_interval(days => $2) WHERE id = $1",
            )
            .bind(uuid(&id)?)
            .bind(days_ago),
        )?;
    }
    // An afternoon of done tasks counts less than the mornings of focus.
    for days_ago in 1..=3 {
        let task = ws.create("/tasks", json!({ "title": "Expenses" }))?;
        ws.post(&format!("/tasks/{task}/complete"), json!({}))?
            .ok()?;
        env.exec(
            sqlx::query(
                "UPDATE tasks SET completed_at = date_trunc('day', now() AT TIME ZONE 'UTC') \
                   - make_interval(days => $2) + interval '4 hours' WHERE id = $1",
            )
            .bind(uuid(&task)?)
            .bind(days_ago),
        )?;
    }
    run(&ws, &workflow)?;
    ws.get("/best_hours")?.same("/best_hours", Value::Null)?;

    let task = ws.create("/tasks", json!({ "title": "Expenses" }))?;
    ws.post(&format!("/tasks/{task}/complete"), json!({}))?
        .ok()?;
    let ran = run(&ws, &workflow)?;
    if ran["status"] != json!("done") {
        return Err(format!("the pass ended as {ran}"));
    }
    ws.get("/best_hours")?
        .same("/best_hours", json!({ "start": "09:00", "end": "11:00" }))?;
    ws.get("/needs")?.same("/count", json!(0))?;
    Ok(())
}

/// Week defender, with AI off, started by calendar changes: a Focus block
/// already on the calendar counts toward the 6 hours, so the one proposed is
/// the hour still needed. While it waits a new change proposes nothing.
/// Accepting it is a calendar change too, and starts no run; the next
/// change of the member's finds the week's 6 hours.
fn week_defender(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    // Every day is a work day of 00:00 to 23:59, and the week starts today
    // when today is a Sunday, so the week always has a free hour ahead.
    let sunday = day(0).weekday() == chrono::Weekday::Sun;
    ws.patch(
        "/me",
        json!({ "preferences": {
            "work_start": "00:00", "work_end": "23:59",
            "work_days": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
            "week_start": if sunday { "sunday" } else { "monday" } } }),
    )?
    .ok()?;
    let first = day(-i64::from(if sunday {
        0
    } else {
        day(0).weekday().num_days_from_monday()
    }));
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Week defender", "instructions": null, "level": "ask",
            "tool": "events_defend_focus", "tool_arguments": {},
            "starts": [
                { "kind": "change", "on_record": "CalendarEvent", "on_action": "created" },
                { "kind": "change", "on_record": "CalendarEvent", "on_action": "updated" },
            ] }),
    )?;
    // Starts the change-started runs due; answers the newest once it ended.
    let runs = |want: usize, when: &str| -> Result<Value, String> {
        super::run_job(env, "WorkflowsDueJob", json!({}))?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        let newest = loop {
            let found = ws.get(&format!("/workflows/{workflow}/runs"))?.body;
            let count = found.as_array().map_or(0, Vec::len);
            if count != want {
                return Err(format!("{when}: the workflow has {count} runs, not {want}"));
            }
            let newest = found.get(0).cloned().unwrap_or(Value::Null);
            if newest["status"] != json!("running") {
                break newest;
            }
            if std::time::Instant::now() > deadline {
                return Err(format!("{when}: the run did not end"));
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        // Past the wait between two change-started runs of one workflow.
        env.exec(
            sqlx::query(
                "UPDATE ai_runs SET created_at = created_at - interval '6 minutes' \
                 WHERE workflow_id = $1",
            )
            .bind(uuid(&workflow)?),
        )?;
        Ok(newest)
    };

    ws.create(
        "/calendar_events",
        json!({ "title": "Focus", "starts_at": format!("{first}T00:00:00Z"),
            "ends_at": format!("{first}T05:00:00Z") }),
    )?;
    let asked = runs(1, "after a Focus block was added")?;
    let action = &asked["actions"][0];
    let minutes = |key: &str| {
        chrono::DateTime::parse_from_str(
            action["arguments"][key].as_str().unwrap_or(""),
            "%Y-%m-%dT%H:%M%:z",
        )
        .map(|at| at.naive_local())
        .map_err(|e| format!("{key} of {action}: {e}"))
    };
    if asked["status"] != json!("done")
        || action["tool"] != json!("events_create")
        || action["status"] != json!("proposed")
        || action["arguments"]["title"] != json!("Focus")
        || (minutes("ends_at")? - minutes("starts_at")?).num_minutes() != 60
        || !asked["actions"][1].is_null()
    {
        return Err(format!("the first run: {asked}"));
    }
    let block_day = minutes("starts_at")?.date();
    let action = action["id"]
        .as_str()
        .ok_or("the block has no id")?
        .to_string();

    let dentist = ws.create(
        "/calendar_events",
        json!({ "title": "Dentist", "starts_at": format!("{}T10:00:00Z", day(1)),
            "ends_at": format!("{}T11:00:00Z", day(1)) }),
    )?;
    let waiting = runs(2, "after another event while the block waits")?;
    if waiting["reply"] != json!("A Focus block is waiting for you.")
        || waiting["actions"] != json!([])
    {
        return Err(format!("the run while the block waits: {waiting}"));
    }

    ws.post(&format!("/ai/actions/{action}/apply"), json!({}))?
        .same("/status", json!("applied"))?;
    runs(2, "after the block was accepted")?;

    ws.patch(
        &format!("/calendar_events/{dentist}"),
        json!({ "title": "Dentist, Dr Lee" }),
    )?
    .ok()?;
    let met = runs(3, "after the member's next change")?;
    if met["reply"] != json!("This week has 6 h of Focus blocks.") || met["actions"] != json!([]) {
        return Err(format!("the run once the week has 6 hours: {met}"));
    }

    // An undone block keeps the agent off its day.
    ws.post(&format!("/ai/actions/{action}/undo"), json!({}))?
        .ok()?;
    ws.patch(
        &format!("/calendar_events/{dentist}"),
        json!({ "title": "Dentist" }),
    )?
    .ok()?;
    let again = runs(4, "after the block was undone")?;
    let starts = again["actions"][0]["arguments"]["starts_at"].as_str();
    let elsewhere = match starts {
        Some(starts) => !starts.starts_with(&block_day.to_string()),
        None => again["reply"] == json!("No free hour left in this week's work hours."),
    };
    if !elsewhere {
        return Err(format!(
            "the run after the undo, block on {block_day}: {again}"
        ));
    }
    Ok(())
}

/// Flagging a task locks it, and the tasks are not in id order in the table.
fn stuck_while_reordered(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let [low, middle, high] = super::tasks::low_ids();
    for id in [&high, &middle, &low] {
        let idle = json!({ "id": id, "title": id, "due_on": day(-20).to_string() });
        ws.create("/tasks", idle)?;
    }
    env.exec(
        sqlx::query(
            "UPDATE tasks SET updated_at = now() - interval '15 days' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    let workflow = ws.create(
        "/workflows",
        json!({ "name": "Stuck", "instructions": null, "level": "ask", "tool": "tasks_find_stuck",
            "tool_arguments": {} }),
    )?;
    let (ran, reordered) = super::crossed(
        env,
        &middle,
        || run(&ws, &workflow),
        || ws.post("/tasks/reorder", json!({ "ids": [high, low] })),
    )?;
    reordered.ok()?;
    if ran["status"] != json!("done") || flagged(&ws)?.len() != 3 {
        return Err(format!("the pass ended as {ran}"));
    }
    Ok(())
}
