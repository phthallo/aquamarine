//! One moved date of a repeating event, proposed as two changes and decided as
//! one (`src/routes/ai/moved_dates.rs`).
use aquamarine_contract::{Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};

use super::ai::{enabled, proposed_by};
use super::keys::encrypt_core;
use super::notifications::listed;
use super::reviewer::{run, with_model};
use super::workflow_notices::asking;
use super::workspace::wait_for_jobs;
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("moved-dates/one-change", one_change),
    case("moved-dates/both-or-neither", both_or_neither),
    case("moved-dates/other-changes-stay-apart", apart),
    case("moved-dates/two-dates-of-one-series", two_dates),
    case("moved-dates/auto-saves-each-half", auto),
    case("moved-dates/auto-later-update", auto_later_update),
    case("moved-dates/auto-edited-between", auto_edited_between),
    case("moved-dates/auto-one-half-waits", auto_one_waits),
    case("moved-dates/auto-encrypted-calendar", auto_encrypted),
    case(
        "moved-dates/auto-edited-while-saved",
        auto_edited_while_saved,
    ),
    case("moved-dates/auto-after-asking", auto_after_asking),
    case("moved-dates/accepted-during-its-run", accepted_during_run),
    case("moved-dates/two-messages", two_messages),
    case("moved-dates/same-date-again", same_date),
    case("moved-dates/other-date-cancelled", cancelled),
    case("moved-dates/decided-twice-at-once", at_once),
    case("moved-dates/counted-once", counted_once),
    case("moved-dates/undone-in-either-order", undone_in_order),
    case("moved-dates/restored-and-moved", restored_and_moved),
    case("moved-dates/series-changed-since", series_changed),
];

const TITLE: &str = "Toy library swap";

/// Every day at 10:00 from 10 January 2027.
fn series(ws: &Workspace) -> Result<String, String> {
    ws.create(
        "/calendar_events",
        json!({ "title": TITLE, "starts_at": "2027-01-10T10:00:00Z", "ends_at": "2027-01-10T11:00:00Z",
                "recurrence": "FREQ=DAILY" }),
    )
}

fn skip(series: &str, days: &[&str]) -> Value {
    json!({ "id": "skip", "name": "events_update", "arguments": { "id": series, "excluded_dates": days } })
}

fn replace(series: &str, from: &str, to: &str) -> Value {
    json!({ "id": format!("to {to}"), "name": "events_create", "arguments": {
        "title": TITLE, "starts_at": format!("{to}T10:00:00Z"), "ends_at": format!("{to}T11:00:00Z"),
        "series_id": series, "original_date": from } })
}

fn proposed(ws: &Workspace, calls: Value) -> Result<Vec<Value>, String> {
    let workflow = asking(ws, "Swap planner")?;
    let run = run(ws, &workflow, calls, || Ok(()))?;
    actions(ws, &run)
}

fn actions(ws: &Workspace, run: &str) -> Result<Vec<Value>, String> {
    let shown = ws.get(&format!("/ai/runs/{run}"))?;
    shown.ok()?;
    Ok(shown.body["actions"]
        .as_array()
        .cloned()
        .unwrap_or_default())
}

/// The two halves of a move, in the order the AI sends them.
fn halves(series: &str, from: &str, to: &str, skip_first: bool) -> Vec<Value> {
    let mut calls = vec![skip(series, &[from]), replace(series, from, to)];
    if !skip_first {
        calls.reverse();
    }
    calls
}

fn workflow(ws: &Workspace, level: &str) -> Result<String, String> {
    ws.create(
        "/workflows",
        json!({ "name": "Swap planner", "instructions": "Move it.", "runs_on": "device", "level": level }),
    )
}

/// A series that nobody edited lately, and a workflow.
fn quiet(env: &Env, ws: &Workspace, level: &str) -> Result<(String, String), String> {
    let series = series(ws)?;
    env.exec(sqlx::query("DELETE FROM changes WHERE account_id = $1").bind(ws.account_id))?;
    Ok((series, workflow(ws, level)?))
}

/// One more call of the run of `workflow` that is going on.
fn call(env: &Env, ws: &Workspace, workflow: &str, call: &Value) -> Result<Resp, String> {
    let run: String = env.scalar(
        sqlx::query_scalar(
            "SELECT id::text FROM ai_runs WHERE workflow_id = $1::uuid AND status = 'running'",
        )
        .bind(workflow.to_string()),
    )?;
    let calls = json!({ "calls": [call] });
    ws.post(&format!("/ai/runs/{run}/tool_calls"), calls)
}

/// Locks the calendar event `id` until `tx` ends.
fn hold(
    env: &Env,
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    id: &str,
) -> Result<u64, String> {
    let lock = "SELECT 1 FROM calendar_events WHERE id = $1::uuid FOR UPDATE";
    env.exec_in(tx, sqlx::query(lock).bind(id.to_string()))
}

/// Waits until each of `requests` has its answer or waits behind `tx`.
fn settled(
    env: &Env,
    tx: &mut sqlx::Transaction<'static, sqlx::Postgres>,
    requests: &[&std::thread::ScopedJoinHandle<Outcome>],
) -> Outcome {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let open = requests.iter().filter(|r| !r.is_finished()).count();
        if env.waiting_behind(tx)? >= i64::try_from(open).map_err(|e| e.to_string())? {
            return Ok(());
        }
        if std::time::Instant::now() > deadline {
            return Err("a request neither ended nor waited for the lock".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

fn joined(request: std::thread::ScopedJoinHandle<Outcome>) -> Outcome {
    request.join().map_err(|_| "the request panicked")?
}

/// What a message of a conversation proposes, as its run lists it, and the
/// conversation's id.
fn message(
    ws: &Workspace,
    calls: &[Value],
    conversation: Option<&Value>,
) -> Result<(Vec<Value>, Value), String> {
    let calls: Vec<(&str, Value)> = calls
        .iter()
        .map(|call| {
            let name = call["name"].as_str().unwrap_or_default();
            (name, call["arguments"].clone())
        })
        .collect();
    let mut sent = json!({ "prompt": "Move the swap" });
    if let Some(conversation) = conversation {
        sent["conversation_id"] = conversation.clone();
    }
    let run = proposed_by(ws, &calls, sent)?;
    let shown = run.body["actions"].as_array().filter(|a| !a.is_empty());
    let shown = shown.ok_or_else(|| {
        format!(
            "the run proposed nothing: it answered {}: {}",
            run.status, run.body
        )
    })?;
    Ok((shown.clone(), run.body["conversation_id"].clone()))
}

/// The changes that wait for the member.
fn waiting(ws: &Workspace) -> Result<Vec<Value>, String> {
    let waiting = ws.get("/ai/actions?status=proposed")?;
    waiting.ok()?;
    Ok(waiting.body.as_array().cloned().unwrap_or_default())
}

/// The day each of `changes` moves and the day it moves to.
fn moves(changes: &[Value]) -> Value {
    let mut moves: Vec<[&str; 2]> = changes
        .iter()
        .map(|a| ["from", "to"].map(|key| a["moves"][key].as_str().unwrap_or_default()))
        .collect();
    moves.sort_unstable();
    json!(moves)
}

/// The days that have the event: those the series still has from 16 to 18
/// January, and those of the events in place of one.
fn days(ws: &Workspace, series: &str) -> Result<Value, String> {
    let event = ws.get(&format!("/calendar_events/{series}"))?;
    let new = ws.get(&format!("/calendar_events?series_id={series}"))?;
    event.ok()?;
    new.ok()?;
    let skipped = event.body["excluded_dates"].to_string();
    let mut days: Vec<String> = ["2027-01-16", "2027-01-17", "2027-01-18"]
        .into_iter()
        .filter(|day| !skipped.contains(day))
        .map(str::to_string)
        .collect();
    let starts = new.body.as_array().into_iter().flatten();
    days.extend(starts.map(|e| {
        let at = e["starts_at"].as_str().unwrap_or_default();
        at.chars().take(10).collect::<String>()
    }));
    days.sort_unstable();
    Ok(json!(days))
}

fn decide(ws: &Workspace, action: &Value, verb: &str) -> Result<Resp, String> {
    let id = action["id"].as_str().ok_or("the change has no id")?;
    ws.post(&format!("/ai/actions/{id}/{verb}"), json!({}))
}

/// The dates the series skips and the starts of the events that replace one.
fn calendar(ws: &Workspace, series: &str) -> Result<Value, String> {
    let event = ws.get(&format!("/calendar_events/{series}"))?;
    let new = ws.get(&format!("/calendar_events?series_id={series}"))?;
    event.ok()?;
    new.ok()?;
    let starts: Vec<Value> = new
        .body
        .as_array()
        .into_iter()
        .flatten()
        .map(|e| e["original_date"].clone())
        .collect();
    Ok(json!([event.body["excluded_dates"], starts]))
}

fn is(found: &Value, expected: Value, what: &str) -> Outcome {
    if *found == expected {
        return Ok(());
    }
    Err(format!("{what}: {found}, not {expected}"))
}

/// The run and the waiting list show one change, and accepting, undoing,
/// dismissing and putting it back each decide both halves.
fn one_change(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let series = series(&ws)?;
    // The new event first, as a model can send them in either order.
    let calls = json!([
        replace(&series, "2027-01-16", "2027-01-18"),
        skip(&series, &["2027-01-16"])
    ]);
    let shown = proposed(&ws, calls)?;
    is(&json!(shown.len()), json!(1), "changes in the run")?;
    let moves = &shown[0]["moves"];
    is(&moves["from"], json!("2027-01-16"), "from")?;
    is(&moves["to"], json!("2027-01-18"), "to")?;
    is(&moves["title"], json!(TITLE), "title")?;
    is(&moves["at"], Value::Null, "times that don't change")?;
    let times = |day: &str| {
        json!([
            format!("{day}T10:00:00.000Z"),
            format!("{day}T11:00:00.000Z")
        ])
    };
    is(&moves["old"], times("2027-01-16"), "the times until now")?;
    is(&moves["new"], times("2027-01-18"), "the new times")?;
    let waiting = ws.get("/ai/actions?status=proposed")?;
    is(
        &json!(waiting.body.as_array().map(Vec::len)),
        json!(1),
        "waiting",
    )?;

    let both = json!([["2027-01-16"], ["2027-01-16"]]);
    let neither = json!([[], []]);
    decide(&ws, &shown[0], "apply")?.same("/status", json!("applied"))?;
    is(&calendar(&ws, &series)?, both, "accepted")?;
    let undoable = ws.get("/ai/actions?status=undoable")?;
    is(
        &json!(undoable.body.as_array().map(Vec::len)),
        json!(1),
        "undoable",
    )?;
    decide(&ws, &shown[0], "undo")?.same("/status", json!("undone"))?;
    is(&calendar(&ws, &series)?, neither, "undone")?;

    // A device's run keeps nothing of a dismissed change to put back.
    let ws = enabled(env)?;
    let series = self::series(&ws)?;
    let (shown, _) = message(
        &ws,
        &halves(&series, "2027-01-16", "2027-01-18", true),
        None,
    )?;
    decide(&ws, &shown[0], "reject")?.same("/status", json!("rejected"))?;
    let half = shown[0]["moves"].clone();
    decide(&ws, &half, "apply")?.refused(409, "This change was already rejected.")?;
    decide(&ws, &shown[0], "reopen")?.same("/status", json!("proposed"))?;
    // Both ids, as an app that showed the first half before the second came.
    let batch = ws.post(
        "/ai/actions/batch",
        json!({ "ids": [half["id"], shown[0]["id"]], "decision": "accept", "together": true }),
    )?;
    batch.same("/results/0/status", json!(200))?;
    batch.same("/results/1/status", json!(200))?;
    let both = json!([["2027-01-16"], ["2027-01-16"]]);
    is(&calendar(&ws, &series)?, both, "accepted by both ids")
}

/// The series changed since: a date skipped meanwhile stays skipped, and a
/// move that can't be made whole changes nothing and still waits.
fn both_or_neither(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let series = series(&ws)?;
    let path = format!("/calendar_events/{series}");
    let days = |days: &[&str]| json!({ "excluded_dates": days });
    let shown = proposed(
        &ws,
        json!([
            skip(&series, &["2027-01-16"]),
            replace(&series, "2027-01-16", "2027-01-18")
        ]),
    )?;
    let gone = "The repeating event no longer has this date.";
    for change in [
        days(&["2027-01-16"]),
        json!({ "excluded_dates": [], "recurrence": "FREQ=DAILY;UNTIL=20270112" }),
    ] {
        ws.patch(&path, change)?.ok()?;
        let refused = decide(&ws, &shown[0], "apply")?;
        refused.refused(409, gone)?;
        refused.same("/action/status", json!("proposed"))?;
    }
    ws.patch(&path, json!({ "recurrence": "FREQ=DAILY" }))?
        .ok()?;
    ws.patch(&path, days(&["2027-01-12"]))?.ok()?;

    // The new event is refused after the date was skipped.
    let edit = |ends: &str| {
        let mut args = shown[0]["arguments"].clone();
        args["ends_at"] = json!(ends);
        let id = shown[0]["id"].as_str().unwrap_or_default();
        ws.patch(&format!("/ai/actions/{id}"), json!({ "arguments": args }))
    };
    edit("2027-01-18T09:00:00Z")?.ok()?;
    let refused = decide(&ws, &shown[0], "apply")?;
    refused.status(409)?;
    refused.same("/action/status", json!("proposed"))?;
    is(
        &calendar(&ws, &series)?,
        json!([["2027-01-12"], []]),
        "refused",
    )?;

    edit("2027-01-18T12:00:00Z")?.same("/moves/at", json!(["10:00", "12:00"]))?;
    decide(&ws, &shown[0], "apply")?.same("/status", json!("applied"))?;
    is(
        &calendar(&ws, &series)?,
        json!([["2027-01-12", "2027-01-16"], ["2027-01-16"]]),
        "accepted after another date was skipped",
    )
}

fn apart(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let one = series(&ws)?;
    let other = series(&ws)?;
    let third = series(&ws)?;
    let mut placed = skip(&one, &["2027-01-16"]);
    placed["arguments"]["location"] = json!("Hall");
    let to = |series: &str| replace(series, "2027-01-16", "2027-01-18");
    let mut second = to(&one);
    second["arguments"]["title"] = json!("Toy library, part two");
    for (name, calls, count) in [
        (
            "several dates",
            json!([skip(&one, &["2027-01-16", "2027-01-17"]), to(&one)]),
            2,
        ),
        ("another field", json!([placed, to(&one)]), 2),
        (
            "another date",
            json!([skip(&one, &["2027-01-17"]), to(&one)]),
            2,
        ),
        (
            "another series",
            json!([skip(&one, &["2027-01-16"]), to(&other)]),
            2,
        ),
        ("no new event", json!([skip(&one, &["2027-01-16"])]), 1),
        (
            "two new events",
            json!([skip(&one, &["2027-01-16"]), to(&one), second]),
            3,
        ),
    ] {
        // Beside a real move, which alone is shown as one.
        let mut calls = calls.as_array().cloned().unwrap_or_default();
        calls.extend(halves(&third, "2027-01-16", "2027-01-18", true));
        let shown = proposed(&ws, json!(calls))?;
        is(&json!(shown.len()), json!(count + 1), name)?;
        let moved: Vec<&Value> = shown
            .iter()
            .filter(|a| !a["moves"].is_null())
            .map(|a| &a["moves"]["series"])
            .collect();
        is(&json!(moved), json!([third]), name)?;
    }
    // The halves in two runs.
    let first = proposed(&ws, json!([skip(&one, &["2027-01-16"])]))?;
    let then = proposed(&ws, json!([to(&one)]))?;
    is(&first[0]["moves"], Value::Null, "the skip of one run")?;
    is(&then[0]["moves"], Value::Null, "the new event of another")
}

/// Two dates of one series, each its own change: the second update sends the
/// first one's date too, and dismissing the first keeps that date.
fn two_dates(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let series = series(&ws)?;
    let shown = proposed(
        &ws,
        json!([
            skip(&series, &["2027-01-16"]),
            replace(&series, "2027-01-16", "2027-01-18"),
            skip(&series, &["2027-01-16", "2027-01-17"]),
            replace(&series, "2027-01-17", "2027-01-19")
        ]),
    )?;
    let from: Vec<&Value> = shown.iter().map(|a| &a["moves"]["from"]).collect();
    is(
        &json!(from),
        json!(["2027-01-16", "2027-01-17"]),
        "two moves",
    )?;
    decide(&ws, &shown[0], "reject")?.ok()?;
    decide(&ws, &shown[1], "apply")?.same("/status", json!("applied"))?;
    is(
        &calendar(&ws, &series)?,
        json!([["2027-01-17"], ["2027-01-17"]]),
        "the second alone",
    )
}

/// On Auto each half is saved at once. The lists then show the two as one, whose
/// Undo takes back both, or only the skipped date once the new event was edited.
fn auto(env: &Env) -> Outcome {
    for (skip_first, since) in [
        (true, "nothing"),
        (false, "nothing"),
        (true, "new event edited"),
        (true, "new event deleted"),
        (false, "series renamed"),
        (true, "series ended"),
    ] {
        let ws = with_model(env)?;
        let (series, workflow) = quiet(env, &ws, "auto")?;
        let calls = halves(&series, "2027-01-16", "2027-01-18", skip_first);
        let run = run(&ws, &workflow, json!([calls[0]]), || {
            let first = [json!([["2027-01-16"], []]), json!([[], ["2027-01-16"]])];
            let saved = &first[usize::from(!skip_first)];
            is(&calendar(&ws, &series)?, saved.clone(), "the first half")?;
            call(env, &ws, &workflow, &calls[1])?.ok()
        })?;
        let both = json!([["2027-01-16"], ["2027-01-16"]]);
        is(&calendar(&ws, &series)?, both.clone(), "saved")?;
        let shown = actions(&ws, &run)?;
        let found: Vec<Value> = shown
            .iter()
            .map(|a| json!([a["status"], a["moves"]["from"], a["moves"]["to"]]))
            .collect();
        let line = json!([["applied", "2027-01-16", "2027-01-18"]]);
        is(&json!(found), line, "the changes")?;

        let new = ws.get(&format!("/calendar_events?series_id={series}"))?;
        let new = format!(
            "/calendar_events/{}",
            new.body[0]["id"].as_str().unwrap_or_default()
        );
        let changed = match since {
            "new event edited" => ws.patch(&new, json!({ "location": "Hall" }))?.ok(),
            "new event deleted" => ws.delete(&new)?.status(204),
            "series renamed" => ws
                .patch(
                    &format!("/calendar_events/{series}"),
                    json!({ "title": "Book swap" }),
                )?
                .ok(),
            "series ended" => ws
                .patch(
                    &format!("/calendar_events/{series}"),
                    json!({ "recurrence": "FREQ=DAILY;UNTIL=20270112" }),
                )?
                .ok(),
            _ => Ok(()),
        };
        changed?;
        let undone = decide(&ws, &shown[0], "undo")?;
        let left = match since {
            "new event edited" => {
                let kept = format!("{} record", shown[0]["id"].as_str().unwrap_or_default());
                undone.same("/left", json!([kept]))?;
                json!([[], ["2027-01-16"]])
            }
            "series ended" => {
                undone.status(409)?;
                both
            }
            _ => {
                undone.status(200)?;
                json!([[], []])
            }
        };
        is(&calendar(&ws, &series)?, left, since)?;
    }
    // A later run that asks moves another date, and its list leaves out the first.
    let ws = with_model(env)?;
    let (series, workflow) = quiet(env, &ws, "auto")?;
    let first = halves(&series, "2027-01-16", "2027-01-19", true);
    run(&ws, &workflow, json!(first), || Ok(()))?;
    ws.patch(&format!("/workflows/{workflow}"), json!({ "level": "ask" }))?
        .ok()?;
    let then = halves(&series, "2027-01-17", "2027-01-20", true);
    run(&ws, &workflow, json!(then), || Ok(()))?;
    let left = waiting(&ws)?;
    is(
        &moves(&left),
        json!([["2027-01-17", "2027-01-20"]]),
        "waiting",
    )?;
    decide(&ws, &left[0], "apply")?.same("/status", json!("applied"))?;
    is(
        &days(&ws, &series)?,
        json!(["2027-01-18", "2027-01-19", "2027-01-20"]),
        "both dates moved",
    )
}

/// On Auto a later update of the run isn't overwritten by an earlier skip.
fn auto_later_update(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let both = ["2027-01-16", "2027-01-17"];
    let mut wrong = Vec::new();
    for (days, location) in [(&both[..], json!("Hall")), (&[], Value::Null)] {
        let (series, workflow) = quiet(env, &ws, "auto")?;
        let mut then = skip(&series, days);
        if !location.is_null() {
            then["arguments"]["location"] = location.clone();
        }
        let calls = json!([skip(&series, &["2027-01-16"]), then]);
        run(&ws, &workflow, calls, || Ok(()))?;
        let event = ws.get(&format!("/calendar_events/{series}"))?.body;
        let found = json!([event["excluded_dates"], event["location"]]);
        wrong.extend(is(&found, json!([days, location]), "the later update").err());
    }
    is(&json!(wrong), json!([]), "wrong")
}

/// On Auto the member skips another date between the two halves.
fn auto_edited_between(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (series, workflow) = quiet(env, &ws, "auto")?;
    let calls = halves(&series, "2027-01-16", "2027-01-19", true);
    run(&ws, &workflow, json!([calls[0]]), || {
        let path = format!("/calendar_events/{series}");
        let mut skipped = ws.get(&path)?.at("/excluded_dates").clone();
        if let Some(days) = skipped.as_array_mut() {
            days.push(json!("2027-01-17"));
        }
        ws.patch(&path, json!({ "excluded_dates": skipped }))?
            .ok()?;
        call(env, &ws, &workflow, &calls[1])?.ok()
    })?;
    is(
        &days(&ws, &series)?,
        json!(["2027-01-18", "2027-01-19"]),
        "both dates skipped and the new event",
    )?;
    is(&json!(waiting(&ws)?.len()), json!(0), "waiting")
}

/// Whether the workspace's run that is going on saves its next changes.
fn saves(env: &Env, ws: &Workspace, at_once: bool) -> Result<u64, String> {
    env.exec(
        sqlx::query(
            "UPDATE ai_runs SET context = context || jsonb_build_object('saves', $2) \
             WHERE account_id = $1 AND status = 'running'",
        )
        .bind(ws.account_id)
        .bind(at_once),
    )
}

/// Makes the workspace's edits old enough that no change is held for them.
fn quiet_since(env: &Env, ws: &Workspace) -> Result<u64, String> {
    env.exec(
        sqlx::query(
            "UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )
}

/// Only the change with `tool` waits, in sight and not as a move.
fn alone(ws: &Workspace, tool: &str) -> Outcome {
    let left: Vec<Value> = waiting(ws)?
        .iter()
        .map(|a| json!([a["tool"], a["moves"]]))
        .collect();
    is(&json!(left), json!([[tool, null]]), "waiting")?;
    ws.get("/needs")?.same("/count", json!(1))
}

/// On Auto one half can wait, for the member or while the event was just
/// edited. The other is saved, and neither is hidden.
fn auto_one_waits(env: &Env) -> Outcome {
    for (skip_first, first_saves) in [(true, false), (false, true)] {
        let ws = with_model(env)?;
        let level = if first_saves { "auto" } else { "ask" };
        let (series, workflow) = quiet(env, &ws, level)?;
        let calls = halves(&series, "2027-01-16", "2027-01-18", skip_first);
        run(&ws, &workflow, json!([calls[0]]), || {
            saves(env, &ws, !first_saves)?;
            call(env, &ws, &workflow, &calls[1])?.ok()
        })?;
        let (saved, waits) = if skip_first == first_saves {
            (json!([["2027-01-16"], []]), "events_create")
        } else {
            (json!([[], ["2027-01-16"]]), "events_update")
        };
        is(&calendar(&ws, &series)?, saved, "one half saved")?;
        alone(&ws, waits)?;
    }
    for skip_first in [true, false] {
        let ws = with_model(env)?;
        let series = self::series(&ws)?;
        let workflow = self::workflow(&ws, "auto")?;
        let calls = halves(&series, "2027-01-16", "2027-01-18", skip_first);
        run(&ws, &workflow, json!(calls), || Ok(()))?;
        is(
            &calendar(&ws, &series)?,
            json!([[], ["2027-01-16"]]),
            "held",
        )?;
        quiet_since(env, &ws)?;
        run_job(env, "AgentPendingJob", json!({}))?;
        let both = json!([["2027-01-16"], ["2027-01-16"]]);
        is(&calendar(&ws, &series)?, both, "after the hold")?;
    }
    // A held skip is no half of a new event that waits for the member.
    let ws = with_model(env)?;
    let series = series(&ws)?;
    let workflow = workflow(&ws, "auto")?;
    let calls = halves(&series, "2027-01-16", "2027-01-18", true);
    run(&ws, &workflow, json!([calls[0]]), || {
        saves(env, &ws, false)?;
        call(env, &ws, &workflow, &calls[1])?.ok()
    })?;
    quiet_since(env, &ws)?;
    run_job(env, "AgentPendingJob", json!({}))?;
    is(
        &calendar(&ws, &series)?,
        json!([["2027-01-16"], []]),
        "held skip",
    )?;
    alone(&ws, "events_create")
}

/// On Auto the new event for an encrypted calendar waits for the app.
fn auto_encrypted(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (series, workflow) = quiet(env, &ws, "auto")?;
    encrypt_core(env, &ws, "calendar_events")?;
    let event = replace(&series, "2027-01-16", "2027-01-18");
    run(&ws, &workflow, json!([event]), || Ok(()))?;
    alone(&ws, "events_create")
}

/// An edit of the new event, which waits, while the skip is being saved
/// doesn't make them one.
fn auto_edited_while_saved(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (series, workflow) = quiet(env, &ws, "ask")?;
    let calls = halves(&series, "2027-01-16", "2027-01-18", false);
    run(&ws, &workflow, json!([calls[0]]), || {
        saves(env, &ws, true)?;
        let left = waiting(&ws)?;
        let id = left[0]["id"].as_str().unwrap_or_default();
        let edit = json!({ "arguments": left[0]["arguments"] });
        let mut tx = env.begin()?;
        hold(env, &mut tx, &series)?;
        std::thread::scope(|scope| {
            let (ws, workflow, next) = (&ws, &workflow, &calls[1]);
            let saved = scope.spawn(move || call(env, ws, workflow, next)?.ok());
            let waited = env.wait_for_lock_of(&mut tx);
            let edited = scope.spawn(move || ws.patch(&format!("/ai/actions/{id}"), edit)?.ok());
            // Answered already, or waiting for the change being saved.
            let settled = settled(env, &mut tx, &[&saved, &edited]);
            env.commit(tx)?;
            settled?;
            waited?;
            joined(edited)?;
            joined(saved)
        })
    })?;
    is(
        &calendar(&ws, &series)?,
        json!([["2027-01-16"], []]),
        "saved",
    )?;
    alone(&ws, "events_create")
}

/// A run on Auto makes a move again that waits from when the workflow asked:
/// no half of the earlier one is left hidden.
fn auto_after_asking(env: &Env) -> Outcome {
    for sent in [&[0, 1][..], &[1, 0], &[1]] {
        let ws = with_model(env)?;
        let (series, workflow) = quiet(env, &ws, "ask")?;
        let first = halves(&series, "2027-01-16", "2027-01-19", true);
        run(&ws, &workflow, json!(first), || Ok(()))?;
        is(&json!(waiting(&ws)?.len()), json!(1), "the move waits")?;
        ws.patch(
            &format!("/workflows/{workflow}"),
            json!({ "level": "auto" }),
        )?
        .ok()?;
        let calls = halves(&series, "2027-01-16", "2027-01-20", true);
        let calls: Vec<&Value> = sent.iter().map(|at| &calls[*at]).collect();
        run(&ws, &workflow, json!(calls), || Ok(()))?;
        let left = waiting(&ws)?;
        // Without a new skip the earlier one waits by itself.
        is(&json!(left.len()), json!(2 - sent.len()), "waiting")?;
        for skip in &left {
            is(&skip["moves"], Value::Null, "shown as a move")?;
            decide(&ws, skip, "apply")?.same("/status", json!("applied"))?;
        }
        is(
            &days(&ws, &series)?,
            json!(["2027-01-17", "2027-01-18", "2027-01-20"]),
            "the later move",
        )?;
    }
    Ok(())
}

/// A move is accepted while its run proposes another change of the event.
fn accepted_during_run(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let (series, workflow) = quiet(env, &ws, "ask")?;
    let calls = halves(&series, "2027-01-16", "2027-01-19", true);
    run(&ws, &workflow, json!(calls), || {
        let shown = waiting(&ws)?;
        let mut tx = env.begin()?;
        hold(env, &mut tx, &series)?;
        std::thread::scope(|scope| {
            let next = skip(&series, &["2027-01-17"]);
            let (ws, workflow, shown) = (&ws, &workflow, &shown[0]);
            let proposed = scope.spawn(move || call(env, ws, workflow, &next)?.ok());
            // First in the queue for the event, if it waits for it at all.
            let first = settled(env, &mut tx, &[&proposed]);
            let accepted =
                scope.spawn(move || decide(ws, shown, "apply")?.same("/status", json!("applied")));
            let both = settled(env, &mut tx, &[&proposed, &accepted]);
            env.commit(tx)?;
            first.and(both)?;
            joined(accepted)?;
            joined(proposed)
        })
    })?;
    let left = waiting(&ws)?;
    is(&json!(left.len()), json!(1), "the other change waits")?;
    decide(&ws, &left[0], "apply")?.same("/status", json!("applied"))?;
    is(
        &days(&ws, &series)?,
        json!(["2027-01-18", "2027-01-19"]),
        "both accepted",
    )
}

/// A second date moved in a later message is a move of its own, however the
/// AI lists the dates, and the two are decided in any order.
fn two_messages(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    for (skips, skip_first, order) in [
        (&["2027-01-17"][..], true, [1, 0]),
        (&["2027-01-16", "2027-01-17"], false, [0, 1]),
    ] {
        let series = series(&ws)?;
        let first = halves(&series, "2027-01-16", "2027-01-19", true);
        let (first, conversation) = message(&ws, &first, None)?;
        let mut then = halves(&series, "2027-01-17", "2027-01-20", skip_first);
        then[usize::from(!skip_first)] = skip(&series, skips);
        let (second, _) = message(&ws, &then, Some(&conversation))?;
        let both = [first[0].clone(), second[0].clone()];
        is(
            &moves(&waiting(&ws)?),
            json!([["2027-01-16", "2027-01-19"], ["2027-01-17", "2027-01-20"]]),
            "two moves wait",
        )?;
        for at in order {
            decide(&ws, &both[at], "apply")?.same("/status", json!("applied"))?;
        }
        is(
            &days(&ws, &series)?,
            json!(["2027-01-18", "2027-01-19", "2027-01-20"]),
            "both accepted",
        )?;
        decide(&ws, &both[order[1]], "undo")?.same("/status", json!("undone"))?;
        decide(&ws, &both[order[1]], "reopen")?.status(409)?;
        let kept = [
            json!(["2027-01-17", "2027-01-18", "2027-01-19"]),
            json!(["2027-01-16", "2027-01-18", "2027-01-20"]),
        ];
        is(&days(&ws, &series)?, kept[order[0]].clone(), "one undone")?;
    }
    // The first was accepted before the second, whose list leaves it out.
    let series = series(&ws)?;
    let first = halves(&series, "2027-01-16", "2027-01-19", true);
    let (first, conversation) = message(&ws, &first, None)?;
    decide(&ws, &first[0], "apply")?.same("/status", json!("applied"))?;
    let then = halves(&series, "2027-01-17", "2027-01-20", true);
    let (second, _) = message(&ws, &then, Some(&conversation))?;
    decide(&ws, &second[0], "apply")?.same("/status", json!("applied"))?;
    is(
        &days(&ws, &series)?,
        json!(["2027-01-18", "2027-01-19", "2027-01-20"]),
        "accepted between the messages",
    )
}

/// A later message about the same date takes the place of the earlier move,
/// also with another title or without the skip, which waits already.
fn same_date(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    for sent in ["no skip", "all dates", "no skip, from another conversation"] {
        let series = series(&ws)?;
        let mut first = halves(&series, "2027-01-16", "2027-01-19", true);
        first.extend([
            skip(&series, &["2027-01-16", "2027-01-17"]),
            replace(&series, "2027-01-17", "2027-01-20"),
        ]);
        let (shown, conversation) = message(&ws, &first, None)?;
        let elsewhere = sent.ends_with("conversation");
        let mut then = halves(&series, "2027-01-16", "2027-01-21", true);
        for call in &mut then {
            if call["name"] == "events_create" {
                call["arguments"]["title"] = json!("Toy swap");
                if elsewhere {
                    call["arguments"]["replaces_change"] = shown[0]["id"].clone();
                }
            }
        }
        if sent.starts_with("no skip") {
            then.remove(0);
        } else {
            then[0] = skip(&series, &["2027-01-16", "2027-01-17"]);
        }
        message(&ws, &then, Some(&conversation).filter(|_| !elsewhere))?;
        let left = waiting(&ws)?;
        is(
            &moves(&left),
            json!([["2027-01-16", "2027-01-21"], ["2027-01-17", "2027-01-20"]]),
            sent,
        )?;
        for change in &left {
            decide(&ws, change, "apply")?.same("/status", json!("applied"))?;
        }
        is(
            &days(&ws, &series)?,
            json!(["2027-01-18", "2027-01-20", "2027-01-21"]),
            sent,
        )?;
    }
    Ok(())
}

/// A later message only takes out another date. The move still waits, and
/// neither change undoes the other.
fn cancelled(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    for (dates, move_first) in [
        (&["2027-01-17"][..], true),
        (&["2027-01-16", "2027-01-17"], false),
    ] {
        let series = series(&ws)?;
        let first = halves(&series, "2027-01-16", "2027-01-19", true);
        let (first, conversation) = message(&ws, &first, None)?;
        let (then, _) = message(&ws, &[skip(&series, dates)], Some(&conversation))?;
        let mut both = [&first[0], &then[0]];
        if !move_first {
            both.reverse();
        }
        for change in both {
            decide(&ws, change, "apply")?.same("/status", json!("applied"))?;
        }
        is(
            &days(&ws, &series)?,
            json!(["2027-01-18", "2027-01-19"]),
            "a move and a cancelled date",
        )?;
    }
    Ok(())
}

/// Two requests at the same time, one by each half's id: one decides the
/// move and the other is refused.
fn at_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    for _ in 0..8 {
        let series = series(&ws)?;
        let calls = halves(&series, "2027-01-16", "2027-01-18", true);
        let shown = proposed(&ws, json!(calls))?;
        let halves = [shown[0].clone(), shown[0]["moves"].clone()];
        let mut answers = std::thread::scope(|scope| {
            halves
                .iter()
                .map(|half| scope.spawn(|| Ok(decide(&ws, half, "apply")?.status)))
                .collect::<Vec<_>>()
                .into_iter()
                .map(|answer| answer.join().map_err(|_| "panicked".to_string())?)
                .collect::<Result<Vec<u16>, String>>()
        })?;
        answers.sort_unstable();
        is(&json!(answers), json!([200, 409]), "answers")?;
        let both = json!([["2027-01-16"], ["2027-01-16"]]);
        is(&calendar(&ws, &series)?, both, "decided once")?;
    }
    Ok(())
}

/// The notification, Needs you, the workflow and the list of runs count one.
fn counted_once(env: &Env) -> Outcome {
    let ws = with_model(env)?;
    let series = series(&ws)?;
    let workflow = asking(&ws, "Swap planner")?;
    let calls = json!([
        skip(&series, &["2031-01-16"]),
        replace(&series, "2031-01-16", "2031-01-18")
    ]);
    run(&ws, &workflow, calls, || Ok(()))?;
    wait_for_jobs(
        env,
        "kind = 'WorkflowNoticesJob' AND args->>'workflow' = $1",
        &workflow,
    )?;
    // Titles leave out the current year and say "today" for near dates.
    let title = "Move “Toy library swap” from Thu 16 Jan 2031 to Sat 18 Jan 2031";
    is(
        &json!(listed(&ws, "workflow_review")?),
        json!([["Swap planner in Needs you", title, false]]),
        "the notification",
    )?;
    let needs = ws.get("/needs")?;
    needs.same("/items/0/count", json!(1))?;
    needs.same("/items/0/title", json!(title))?;
    let working = ws.get("/working")?;
    let ended = &working.body["finished"][0];
    is(&ended["proposed"], json!(1), "the list of runs")?;
    is(
        &ended["change"]["moves"]["from"],
        json!("2031-01-16"),
        "its change",
    )?;
    let workflows = ws.get("/workflows")?;
    let of = |w: &&Value| w["id"] == json!(workflow);
    let listed = workflows.body.as_array().and_then(|w| w.iter().find(of));
    is(
        &listed.map_or(Value::Null, |w| w["waiting"].clone()),
        json!(1),
        "the workflow",
    )
}

/// Two accepted moves of one series are undone in either order, and the dates
/// that the member skipped or brought back since stay as they are.
fn undone_in_order(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    for (first_undone, edited) in [(0, false), (1, false), (0, true), (1, true)] {
        let series = series(&ws)?;
        let mut calls = halves(&series, "2027-01-16", "2027-01-19", true);
        calls.extend([
            skip(&series, &["2027-01-16", "2027-01-17"]),
            replace(&series, "2027-01-17", "2027-01-20"),
        ]);
        let (shown, _) = message(&ws, &calls, None)?;
        for change in &shown {
            decide(&ws, change, "apply")?.same("/status", json!("applied"))?;
        }
        if edited {
            let skipped = json!({ "excluded_dates": ["2027-01-12", "2027-01-16", "2027-01-17"] });
            ws.patch(&format!("/calendar_events/{series}"), skipped)?
                .ok()?;
        }
        for at in [first_undone, 1 - first_undone] {
            decide(&ws, &shown[at], "undo")?
                .same("/status", json!("undone"))
                .map_err(|e| format!("{at} of {first_undone}, edited {edited}: {e}"))?;
        }
        let kept = if edited { vec!["2027-01-12"] } else { vec![] };
        is(&calendar(&ws, &series)?, json!([kept, []]), "both undone")?;
        decide(&ws, &shown[0], "undo")?.status(409)?;
    }
    Ok(())
}

/// One update brings a moved date back and skips another: both show, and the
/// date comes back.
fn restored_and_moved(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    let series = series(&ws)?;
    let (first, conversation) = message(
        &ws,
        &halves(&series, "2027-01-16", "2027-01-19", true),
        None,
    )?;
    decide(&ws, &first[0], "apply")?.same("/status", json!("applied"))?;
    let moved = ws.get(&format!("/calendar_events?series_id={series}"))?;
    let moved = moved.body[0]["id"].clone();
    for deleted_first in [true, false] {
        let mut calls = vec![
            json!({ "name": "events_delete", "arguments": { "id": moved } }),
            skip(&series, &["2027-01-17"]),
            replace(&series, "2027-01-17", "2027-01-20"),
        ];
        if !deleted_first {
            calls.rotate_left(1);
        }
        let (shown, _) = message(&ws, &calls, Some(&conversation))?;
        is(&json!(shown.len()), json!(3), "changes")?;
        if deleted_first {
            continue;
        }
        for change in &shown {
            decide(&ws, change, "apply")?.same("/status", json!("applied"))?;
        }
    }
    is(
        &calendar(&ws, &series)?,
        json!([["2027-01-17"], ["2027-01-17"]]),
        "one date back and the other moved",
    )
}

/// The series got another name, or another end, after a move was accepted.
fn series_changed(env: &Env) -> Outcome {
    let ws = enabled(env)?;
    for (change, works) in [
        (json!({ "title": "Book swap" }), true),
        (json!({ "recurrence": "FREQ=DAILY;UNTIL=20270301" }), true),
        (json!({ "recurrence": "FREQ=DAILY;UNTIL=20270112" }), false),
    ] {
        let series = series(&ws)?;
        let calls = halves(&series, "2027-01-16", "2027-01-18", true);
        let (shown, _) = message(&ws, &calls, None)?;
        let applied = decide(&ws, &shown[0], "apply")?;
        applied.same("/moves/title", json!(TITLE))?;
        ws.patch(&format!("/calendar_events/{series}"), change.clone())?
            .ok()?;
        let run = applied.body["run_id"].as_str().unwrap_or_default();
        is(
            &actions(&ws, run)?[0]["moves"]["title"],
            json!(TITLE),
            "title",
        )?;
        let undone = decide(&ws, &shown[0], "undo")?;
        let left = if works {
            undone.same("/status", json!("undone"))?;
            json!([[], []])
        } else {
            undone.refused(409, "The repeating event no longer has this date.")?;
            json!([["2027-01-16"], ["2027-01-16"]])
        };
        is(&calendar(&ws, &series)?, left, &change.to_string())?;
        let event = ws.get(&format!("/calendar_events/{series}"))?;
        for (key, value) in change.as_object().into_iter().flatten() {
            is(&event.body[key], value.clone(), key)?;
        }
    }
    Ok(())
}
