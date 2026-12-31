//! Quiet hours, digests and event reminders (`src/routes/notifications.rs`,
//! `src/reminders.rs`).
use aquamarine_contract::{Env, Outcome, Workspace};
use chrono::{NaiveDateTime, TimeDelta, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("notifications/quiet-hours-hold-per-member", quiet_hours),
    case(
        "notifications/event-reminders-once-and-sealed-untitled",
        event_reminders,
    ),
    case(
        "notifications/event-reminder-follows-its-event",
        event_reminder_follows,
    ),
    case(
        "notifications/event-reminder-chosen-by-each-member",
        event_reminder_chosen,
    ),
    case(
        "notifications/event-reminder-sent-once-and-kept",
        event_reminder_kept,
    ),
    case(
        "notifications/task-reminder-follows-its-task",
        task_reminder_follows,
    ),
    case(
        "notifications/held-task-reminder-alerts-after-reopening",
        held_task_reminder,
    ),
    case(
        "notifications/interruption-budget-quiets-the-rest",
        interruption_budget,
    ),
    case(
        "notifications/focus-and-meetings-hold-until-they-end",
        focus_and_meetings,
    ),
];

/// Runs Kim's one-step `notify_me` workflow `id` and waits for the run to end.
fn ping(ws: &Workspace, id: &str, runs: usize) -> Outcome {
    ws.post(&format!("/workflows/{id}/run"), json!({}))?
        .status(201)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        let listed = ws.get(&format!("/workflows/{id}/runs"))?;
        listed.status(200)?;
        let all = listed.body.as_array().cloned().unwrap_or_default();
        if all.len() == runs && all[0]["status"] != json!("running") {
            return if all[0]["status"] == json!("done") {
                Ok(())
            } else {
                Err(format!("the run ended {}", all[0]))
            };
        }
        if std::time::Instant::now() > deadline {
            return Err(format!("the run did not end: {all:?}"));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Why each of Kim's notifications of `kind` is held, oldest first.
fn hold_reasons(ws: &Workspace, kind: &str) -> Result<Vec<String>, String> {
    let joined: String = ws.env.scalar(
        sqlx::query_scalar(
            "SELECT COALESCE(string_agg(h.reason, ',' ORDER BY n.created_at), '') \
             FROM notification_holds h JOIN notifications n ON n.id = h.notification_id \
             WHERE h.user_id = $1 AND n.kind = $2 AND h.released_at IS NULL",
        )
        .bind(ws.user_id)
        .bind(kind.to_string()),
    )?;
    Ok(joined
        .split(',')
        .filter(|r| !r.is_empty())
        .map(str::to_string)
        .collect())
}

/// What a workflow tells Kim while she is in a focus session waits until
/// the session ends, however often the release job runs meanwhile, and two
/// come out as one digest. In a meeting the same holds, and one released
/// alone comes out as itself.
fn focus_and_meetings(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let made = kim.post(
        "/workflows",
        json!({ "name": "Ping", "instructions": null, "tool": "notify_me",
            "tool_arguments": { "title": "Ping" } }),
    )?;
    made.status(201)?;
    let workflow = aquamarine_contract::id_of(&made.body)?;
    let task = kim.create("/tasks", json!({ "title": "Write the report" }))?;
    let focus = kim.post(
        "/focus_sessions",
        json!({ "task_id": task, "planned_minutes": 25 }),
    )?;
    focus.status(201)?;
    let focus = aquamarine_contract::id_of(&focus.body)?;

    ping(&kim, &workflow, 1)?;
    ping(&kim, &workflow, 2)?;
    if hold_reasons(&kim, "workflow_notice")? != ["focus", "focus"] {
        return Err(format!(
            "held in focus as {:?}",
            hold_reasons(&kim, "workflow_notice")?
        ));
    }
    run_job(env, REMINDERS, json!({}))?;
    if !listed(&kim, "workflow_notice")?.is_empty() {
        return Err("released while still in focus".into());
    }
    let ended = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    kim.post(
        &format!("/focus_sessions/{focus}/finish"),
        json!({ "outcome": "finished", "then": "pause", "ended_at": ended }),
    )?
    .ok()?;
    run_job(env, REMINDERS, json!({}))?;
    let digests = listed(&kim, "digest")?;
    if digests != vec![json!(["Digest, 2 notifications", "Ping, Ping", false])] {
        return Err(format!("after focus: {digests:?}"));
    }
    let bundled = listed(&kim, "workflow_notice")?;
    if bundled.len() != 2 || bundled.iter().any(|n| n[2] != json!(true)) {
        return Err(format!("bundled: {bundled:?}"));
    }

    // In a meeting: an event on now, with Kim using a device.
    env.exec(
        sqlx::query(
            "INSERT INTO member_presence (account_id, user_id, last_seen_at) \
             VALUES ($1, $2, $3) ON CONFLICT (account_id, user_id) \
             DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at",
        )
        .bind(kim.account_id)
        .bind(kim.user_id)
        .bind(now()),
    )?;
    let meeting = event(
        env,
        kim.account_id,
        "Design review",
        now() - TimeDelta::minutes(5),
        false,
        None,
    )?;
    ping(&kim, &workflow, 3)?;
    if hold_reasons(&kim, "workflow_notice")? != ["meeting"] {
        return Err(format!(
            "held in a meeting as {:?}",
            hold_reasons(&kim, "workflow_notice")?
        ));
    }
    run_job(env, REMINDERS, json!({}))?;
    if listed(&kim, "workflow_notice")?.len() != 2 {
        return Err("released during the meeting".into());
    }
    env.exec(
        sqlx::query("UPDATE calendar_events SET ends_at = $2 WHERE id = $1")
            .bind(meeting)
            .bind(now() - TimeDelta::minutes(1)),
    )?;
    run_job(env, REMINDERS, json!({}))?;
    let all = listed(&kim, "workflow_notice")?;
    if all.len() != 3 || all.iter().filter(|n| n[2] == json!(false)).count() != 1 {
        return Err(format!("after the meeting: {all:?}"));
    }
    if listed(&kim, "digest")?.len() != 1 {
        return Err("one notification made a digest".into());
    }
    Ok(())
}

/// Kim allows 2 interruptions a day. What a workflow tells her takes one, and
/// so does the first of two held notices released together, a review. The
/// second, a paused workflow, and what the workflow tells her next are listed
/// but marked quiet, so no device shows them as a system notification. Other
/// kinds never count.
fn interruption_budget(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    kim.patch(
        "/me",
        json!({ "preferences": { "interruption_budget": 2 } }),
    )?
    .ok()?;
    let made = kim.post(
        "/workflows",
        json!({ "name": "Ping", "instructions": null, "tool": "notify_me",
            "tool_arguments": { "title": "Ping" } }),
    )?;
    made.status(201)?;
    let workflow = aquamarine_contract::id_of(&made.body)?;
    ping(&kim, &workflow, 1)?;
    held(&kim, "Updated People to 1.2", TimeDelta::hours(3))?;
    for (title, kind, ago) in [
        ("Garden", "workflow_review", 50),
        ("Mail", "workflow_paused", 40),
    ] {
        let id = held(&kim, title, TimeDelta::minutes(ago))?;
        env.exec(
            sqlx::query("UPDATE notifications SET kind = $2 WHERE id = $1")
                .bind(id)
                .bind(kind),
        )?;
    }
    // Due now, made in the order above.
    env.exec(
        sqlx::query("UPDATE notification_holds SET release_at = $2 WHERE user_id = $1")
            .bind(kim.user_id)
            .bind(now() - TimeDelta::minutes(1)),
    )?;
    run_job(env, REMINDERS, json!({}))?;
    ping(&kim, &workflow, 2)?;
    let list = kim.get("/notifications")?;
    let quiet: Vec<(Value, Value)> = list
        .body
        .as_array()
        .into_iter()
        .flatten()
        .map(|n| (n["title"].clone(), n["data"]["quiet"].clone()))
        .collect();
    let mut expected = vec![
        (json!("Updated People to 1.2"), Value::Null),
        (json!("Ping"), Value::Null),
        (json!("Garden"), Value::Null),
        (json!("Mail"), json!(true)),
        (json!("Ping"), json!(true)),
    ];
    let mut got = quiet.clone();
    got.sort_by_key(|pair| format!("{pair:?}"));
    expected.sort_by_key(|pair| format!("{pair:?}"));
    if got != expected {
        return Err(format!("titles and quiet flags: {quiet:?}"));
    }
    let spent: i64 = env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM interruptions WHERE user_id = $1")
            .bind(kim.user_id),
    )?;
    if spent != 2 {
        return Err(format!("{spent} interruptions spent, not 2"));
    }
    Ok(())
}

pub(super) const REMINDERS: &str = "RemindersDueJob";

pub(super) fn now() -> NaiveDateTime {
    Utc::now().naive_utc()
}

pub(super) fn clock(at: NaiveDateTime) -> String {
    at.format("%H:%M").to_string()
}

/// Lee, a second member of `owner`'s workspace, with no preferences set.
pub(super) fn second_member<'a>(env: &'a Env, owner: &Workspace) -> Result<Workspace<'a>, String> {
    let (identity, user, email, token) = env.identity("lee", Some("Lee"))?;
    let user = user.ok_or("no user")?;
    env.member(owner.account_id, user, 0)?;
    Ok(Workspace {
        env,
        account_id: owner.account_id,
        identity_id: identity,
        user_id: user,
        email,
        token,
    })
}

/// An event row starting at `starts`, sealed as a device seals one: the
/// text columns blank and the text in `ciphertext`.
pub(super) fn event(
    env: &Env,
    account: Uuid,
    title: &str,
    starts: NaiveDateTime,
    sealed: bool,
    recurrence: Option<&str>,
) -> Result<Uuid, String> {
    env.insert(
        sqlx::query(
            "INSERT INTO calendar_events (account_id, title, starts_at, ends_at, all_day, \
             ciphertext, key_version, recurrence, created_at, updated_at) \
             VALUES ($1, $2, $3, $4, false, $5, $6, $7, now(), now()) RETURNING id",
        )
        .bind(account)
        .bind(if sealed { "" } else { title }.to_string())
        .bind(starts)
        .bind(starts + TimeDelta::minutes(30))
        .bind(sealed.then(|| "c2VhbGVk".to_string()))
        .bind(sealed.then_some(1))
        .bind(recurrence.map(str::to_string)),
    )
}

/// The member's notifications of `kind`, as `[title, body, read]`.
pub(super) fn listed(ws: &Workspace, kind: &str) -> Result<Vec<Value>, String> {
    let list = ws.get("/notifications")?;
    list.status(200)?;
    Ok(list
        .body
        .as_array()
        .map(|all| {
            all.iter()
                .filter(|n| n["kind"] == json!(kind))
                .map(|n| json!([n["title"], n["body"], !n["read_at"].is_null()]))
                .collect()
        })
        .unwrap_or_default())
}

/// A reminder that comes during Kim's quiet hours waits for their end; Lee,
/// who set none, gets hers at once. Turning quiet hours off releases it at
/// the next run, dated from then.
fn quiet_hours(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let lee = second_member(env, &kim)?;
    let start = now();
    kim.patch(
        "/me",
        json!({ "preferences": { "quiet_hours": true,
            "quiet_start": clock(start - TimeDelta::hours(1)),
            "quiet_end": clock(start + TimeDelta::hours(2)) } }),
    )?
    .ok()?;
    lee.get("/me")?
        .same("/account/preferences/quiet_hours", json!(false))?;
    let starts = start + TimeDelta::minutes(3);
    event(env, kim.account_id, "Standup", starts, false, None)?;
    run_job(env, REMINDERS, json!({}))?;
    let body = format!("Starts at {}", clock(starts));
    let expected = vec![json!(["Standup", body, false])];
    if listed(&lee, "event_reminder")? != expected {
        return Err(format!("Lee got {:?}", listed(&lee, "event_reminder")?));
    }
    if !listed(&kim, "event_reminder")?.is_empty() {
        return Err("Kim got a reminder during her quiet hours".into());
    }
    kim.patch("/me", json!({ "preferences": { "quiet_hours": false } }))?
        .ok()?;
    run_job(env, REMINDERS, json!({}))?;
    if listed(&kim, "event_reminder")? != expected {
        return Err(format!(
            "Kim's reminder was not released: {:?}",
            listed(&kim, "event_reminder")?
        ));
    }
    let list = kim.get("/notifications")?;
    let dated = list.at("/0/created_at").as_str().unwrap_or_default();
    let dated = chrono::DateTime::parse_from_rfc3339(dated)
        .map_err(|e| format!("created_at {dated}: {e}"))?
        .naive_utc();
    if dated < start {
        return Err(format!(
            "the released reminder is dated {dated}, before {start}"
        ));
    }
    Ok(())
}

/// A held notification for one member, made `ago` before now.
pub(super) fn held(ws: &Workspace, title: &str, ago: TimeDelta) -> Result<Uuid, String> {
    let made = now() - ago;
    let id = ws.env.insert(
        sqlx::query(
            "INSERT INTO notifications (account_id, user_id, kind, title, created_at, \
             updated_at) VALUES ($1, $2, 'extension_updated', $3, $4, $4) RETURNING id",
        )
        .bind(ws.account_id)
        .bind(ws.user_id)
        .bind(title.to_string())
        .bind(made),
    )?;
    ws.env.exec(
        sqlx::query(
            "INSERT INTO notification_holds (notification_id, user_id, release_at) \
             VALUES ($1, $2, $3)",
        )
        .bind(id)
        .bind(ws.user_id)
        .bind(made + TimeDelta::hours(1)),
    )?;
    Ok(id)
}

/// A task's reminder takes its new title, and goes with the change that
/// moves, finishes or deletes the task, or changes its lead. One nobody read
/// is sent again when the task is moved back, and only listed again when it
/// is reopened.
fn task_reminder_follows(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let start = now();
    let at = |minutes: i64| start + TimeDelta::minutes(minutes);
    let starts = |minutes: i64| at(minutes).format("%Y-%m-%dT%H:%M:00Z").to_string();
    let moved = |minutes: i64| json!({ "scheduled_at": starts(minutes) });
    let id = ws.create(
        "/tasks",
        json!({ "title": "Fix the gate", "reminder_minutes": 30, "scheduled_at": starts(10) }),
    )?;
    let path = format!("/tasks/{id}");
    let expect = |step: &str, left: Option<(&str, i64)>| -> Outcome {
        let want: Vec<Value> = left
            .map(|(title, minutes)| {
                let day = if at(minutes).date() == start.date() {
                    String::new()
                } else {
                    at(minutes).format(" on %a %-d %b").to_string()
                };
                json!([
                    title,
                    format!("Starts at {}{day}", clock(at(minutes))),
                    false
                ])
            })
            .into_iter()
            .collect();
        let got = listed(&ws, "task_reminder")?;
        if got != want {
            return Err(format!("{step}: {got:?}, not {want:?}"));
        }
        Ok(())
    };
    let run = || run_job(env, REMINDERS, json!({}));
    let (old, new) = ("Fix the gate", "Fix the front gate");
    run()?;
    expect("sent", Some((old, 10)))?;
    ws.patch(&path, json!({ "title": new }))?.ok()?;
    expect("renamed", Some((new, 10)))?;
    ws.patch(&path, moved(90))?.ok()?;
    expect("moved", None)?;
    ws.patch(&path, moved(10))?.ok()?;
    run()?;
    expect("moved back", Some((new, 10)))?;
    ws.post(&format!("{path}/complete"), json!({}))?.ok()?;
    expect("completed", None)?;
    ws.post(&format!("{path}/reopen"), json!({}))?.ok()?;
    expect("reopened", Some((new, 10)))?;
    if ws.get("/notifications")?.pluck("", "data")[0]["quiet"] != json!(true) {
        return Err("the reopened task's reminder alerts again".into());
    }
    run()?;
    expect("reopened, a minute later", Some((new, 10)))?;
    ws.patch(&path, moved(12))?.ok()?;
    run()?;
    expect("moved within the lead", Some((new, 12)))?;
    ws.patch(&path, json!({ "reminder_minutes": 15 }))?.ok()?;
    expect("a shorter lead", None)?;
    run()?;
    expect("a shorter lead, sent", Some((new, 12)))?;
    ws.patch(&path, json!({ "reminder_minutes": null }))?.ok()?;
    expect("no reminder", None)?;
    ws.patch(&path, json!({ "reminder_minutes": 30 }))?.ok()?;
    run()?;
    expect("a reminder again", Some((new, 12)))?;
    ws.delete(&path)?.ok()?;
    expect("deleted", None)
}

/// Each task reminder's title and whether it is quiet, by title.
fn quietness(ws: &Workspace) -> Result<Vec<Value>, String> {
    let list = ws.get("/notifications")?;
    list.status(200)?;
    let mut got: Vec<Value> = list
        .body
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["kind"] == json!("task_reminder"))
        .map(|n| json!([n["title"], n["data"]["quiet"] == json!(true)]))
        .collect();
    got.sort_by_key(|n| n[0].to_string());
    Ok(got)
}

/// Finishing a task in quiet hours and reopening it keeps its held reminder
/// held, and it still alerts at their end, before the start or after it.
fn held_task_reminder(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let start = now();
    let quiet = |on: bool| -> Outcome {
        ws.patch(
            "/me",
            json!({ "preferences": { "quiet_hours": on,
                "quiet_start": clock(start - TimeDelta::hours(1)),
                "quiet_end": clock(start + TimeDelta::hours(2)) } }),
        )?
        .ok()?;
        Ok(())
    };
    quiet(true)?;
    let mut paths = Vec::new();
    for (title, minutes) in [("Fix the gate", 10), ("Water the plants", -20)] {
        let starts = (start + TimeDelta::minutes(minutes)).format("%Y-%m-%dT%H:%M:00Z");
        let id = ws.create(
            "/tasks",
            json!({ "title": title, "reminder_minutes": 15,
                "scheduled_at": starts.to_string() }),
        )?;
        paths.push(format!("/tasks/{id}"));
    }
    run_job(env, REMINDERS, json!({}))?;
    for path in &paths {
        ws.post(&format!("{path}/complete"), json!({}))?.ok()?;
        ws.post(&format!("{path}/reopen"), json!({}))?.ok()?;
    }
    run_job(env, REMINDERS, json!({}))?;
    if !quietness(&ws)?.is_empty() {
        return Err(format!("listed in quiet hours: {:?}", quietness(&ws)?));
    }
    quiet(false)?;
    run_job(env, REMINDERS, json!({}))?;
    let want = vec![
        json!(["Fix the gate", false]),
        json!(["Water the plants", false]),
    ];
    if quietness(&ws)? != want {
        return Err(format!("after quiet hours: {:?}", quietness(&ws)?));
    }
    Ok(())
}

/// A reminder takes its event's new title, and goes once the event is moved
/// or deleted. The event is reminded of again at its new time, or at its old
/// one when moved back. An event left alone keeps its reminder.
fn event_reminder_follows(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let start = now();
    let at = |minutes: i64| start + TimeDelta::minutes(minutes);
    let says = |minutes: i64| format!("Starts at {}", clock(at(minutes)));
    let daily = Some("daily");
    let walked = at(4) - TimeDelta::days(1);
    event(env, ws.account_id, "Walk", walked, false, daily)?;
    let dentist = event(env, ws.account_id, "Dentist", at(5), false, None)?;
    let path = format!("/calendar_events/{dentist}");
    let steps = [
        ("sent", None, Some(5)),
        ("moved", Some(40), None),
        ("moved back", Some(5), Some(5)),
        ("moved within the lead", Some(8), Some(8)),
    ];
    let expect = |step: &str, dentist: Option<(&str, i64)>| -> Outcome {
        run_job(env, REMINDERS, json!({}))?;
        let mut got = listed(&ws, "event_reminder")?;
        got.sort_by_key(|n| n[0].to_string());
        let mut want: Vec<Value> = dentist
            .map(|(title, minutes)| json!([title, says(minutes), false]))
            .into_iter()
            .collect();
        want.push(json!(["Walk", says(4), false]));
        if got != want {
            return Err(format!("{step}: {got:?}, not {want:?}"));
        }
        Ok(())
    };
    for (step, moved, left) in steps {
        if let Some(minutes) = moved {
            let starts = at(minutes);
            let ends = starts + TimeDelta::minutes(30);
            ws.patch(
                &path,
                json!({ "starts_at": starts.and_utc().to_rfc3339(),
                    "ends_at": ends.and_utc().to_rfc3339() }),
            )?
            .ok()?;
        }
        expect(step, left.map(|minutes| ("Dentist", minutes)))?;
    }
    ws.patch(&path, json!({ "title": "Orthodontist" }))?.ok()?;
    expect("renamed", Some(("Orthodontist", 8)))?;
    ws.delete(&path)?.ok()?;
    expect("deleted", None)
}

/// What a member chooses for one event is their own: Lee's reminders and what
/// Lee reads stay as they were. A write without `reminder` keeps it, one sent
/// too early is taken back, "off" sends none, and an event made from another
/// has every member's choice, also once the other is deleted.
fn event_reminder_chosen(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let lee = second_member(env, &kim)?;
    let start = now();
    let at = |minutes: i64| start + TimeDelta::minutes(minutes);
    let dentist = event(env, kim.account_id, "Dentist", at(40), false, None)?;
    let path = format!("/calendar_events/{dentist}");
    let expect = |step: &str, want: [&[&str]; 2]| -> Outcome {
        for (who, want) in [&kim, &lee].into_iter().zip(want) {
            run_job(env, REMINDERS, json!({}))?;
            let mut got: Vec<String> = listed(who, "event_reminder")?
                .iter()
                .map(|n| n[0].as_str().unwrap_or_default().to_string())
                .collect();
            got.sort();
            if got != want {
                return Err(format!("{step}: {got:?}, not {want:?}"));
            }
        }
        Ok(())
    };
    kim.get(&path)?.same("/reminder", Value::Null)?;
    kim.patch(&path, json!({ "reminder": "soon" }))?
        .status(422)?;
    kim.patch(&path, json!({ "reminder": 60 }))?
        .same("/reminder", json!("60"))?;
    lee.get(&path)?.same("/reminder", Value::Null)?;
    expect("an hour before", [&["Dentist"], &[]])?;
    kim.patch(&path, json!({ "location": "High Street" }))?
        .same("/reminder", json!("60"))?;
    kim.patch(&path, json!({ "reminder": "10" }))?.ok()?;
    expect("ten minutes before", [&[], &[]])?;
    kim.patch(&path, json!({ "reminder": "60" }))?.ok()?;
    expect("an hour before again", [&["Dentist"], &[]])?;
    kim.patch(&path, json!({ "reminder": "off" }))?.ok()?;
    expect("none", [&[], &[]])?;

    let times = |minutes: i64| {
        let ends = at(minutes + 30).and_utc().to_rfc3339();
        json!({ "starts_at": at(minutes).and_utc().to_rfc3339(), "ends_at": ends })
    };
    kim.patch(&path, times(5))?.ok()?;
    expect("Lee's own setting", [&[], &["Dentist"]])?;
    lee.patch(&path, json!({ "reminder": "0" }))?.ok()?;
    expect("Lee's own choice", [&[], &[]])?;
    kim.delete(&path)?.ok()?;
    let mut again = times(5);
    again["title"] = json!("Dentist");
    again["made_from"] = json!([dentist]);
    let made = kim.post("/calendar_events", again)?;
    made.status(201)?;
    made.same("/reminder", json!("off"))?;
    let path = format!(
        "/calendar_events/{}",
        aquamarine_contract::id_of(&made.body)?
    );
    lee.get(&path)?.same("/reminder", json!("0"))?;
    expect("made again", [&[], &[]])?;
    kim.patch(&path, json!({ "reminder": null }))?
        .same("/reminder", Value::Null)?;
    expect("Kim's setting again", [&["Dentist"], &[]])?;
    let day = at(5).date();
    let days = lee.get(&format!("/calendar?from={day}&to={day}"))?;
    let shown = days.body.to_string().contains(r#""reminder":"0""#);
    if !shown {
        return Err(format!("the calendar lacks Lee's choice: {}", days.body));
    }
    Ok(())
}

/// A reminder that a member got stays, and is not sent a second time, when
/// they lower their setting or when an event made from another takes over its
/// start. An event moved to a start whose reminder is long past is still
/// reminded of. What a member chose outlives the clean-up after a delete.
fn event_reminder_kept(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let start = now();
    let at = |minutes: i64| start + TimeDelta::minutes(minutes);
    let times = |minutes: i64| {
        let ends = at(minutes + 30).and_utc().to_rfc3339();
        json!({ "starts_at": at(minutes).and_utc().to_rfc3339(), "ends_at": ends })
    };
    let setting = |lead: &str| -> Outcome {
        ws.patch("/me", json!({ "preferences": { "event_reminder": lead } }))?
            .ok()?;
        Ok(())
    };
    // The reminders, by title, once the job has run.
    let sent = || -> Result<Vec<(String, String)>, String> {
        run_job(env, REMINDERS, json!({}))?;
        let mut all: Vec<(String, String)> = ws
            .get("/notifications")?
            .body
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| n["kind"] == "event_reminder")
            .map(|n| (n["title"].to_string(), n["id"].to_string()))
            .collect();
        all.sort();
        Ok(all)
    };
    setting("60")?;
    let walked = at(40) - TimeDelta::days(3);
    let walk = event(env, ws.account_id, "Walk", walked, false, Some("daily"))?;
    let run = event(env, ws.account_id, "Run", walked, false, Some("daily"))?;
    let first = sent()?;
    if first.len() != 2 {
        return Err(format!("sent {first:?}"));
    }
    setting("10")?;
    let lowered = sent()?;
    if lowered != first {
        return Err(format!("a lower setting: {lowered:?}, not {first:?}"));
    }
    // "This and following" for one, only this occurrence for the other.
    let today = at(40).date();
    let until = (today - TimeDelta::days(1)).format("%Y%m%d");
    let split = json!({ "recurrence": format!("FREQ=DAILY;UNTIL={until}") });
    ws.patch(&format!("/calendar_events/{walk}"), split)?.ok()?;
    let mut following = times(40);
    following["title"] = json!("Walk");
    following["recurrence"] = json!("FREQ=DAILY");
    following["made_from"] = json!([walk]);
    ws.create("/calendar_events", following)?;
    let skip = json!({ "excluded_dates": [today.to_string()] });
    ws.patch(&format!("/calendar_events/{run}"), skip)?.ok()?;
    let mut one = times(40);
    one["title"] = json!("Run");
    one["series_id"] = json!(run);
    one["original_date"] = json!(today.to_string());
    let one = ws.create("/calendar_events", one)?;
    let remade = sent()?;
    if remade != first {
        return Err(format!("made from another: {remade:?}, not {first:?}"));
    }
    ws.patch(&format!("/calendar_events/{one}"), times(300))?
        .ok()?;
    if sent()?.len() != 1 {
        return Err("the changed occurrence's reminder outlives its move".into());
    }

    let flight = event(env, ws.account_id, "Flight", at(20 * 60), false, None)?;
    let path = format!("/calendar_events/{flight}");
    ws.patch(&path, json!({ "reminder": "1440" }))?.ok()?;
    let before = sent()?;
    ws.patch(&path, times(8 * 60))?.ok()?;
    let after = sent()?;
    if before.len() != 2 || after.len() != 2 || before == after {
        return Err(format!("moved to an earlier start: {before:?}, {after:?}"));
    }

    env.exec(
        sqlx::query(
            "UPDATE event_reminder_choices SET updated_at = now() - interval '100 days' \
             WHERE event_id = $1",
        )
        .bind(flight),
    )?;
    ws.delete(&path)?.ok()?;
    run_job(env, "SessionCleanupJob", json!({}))?;
    let mut again = times(8 * 60);
    again["title"] = json!("Flight");
    again["made_from"] = json!([flight]);
    ws.post("/calendar_events", again)?
        .same("/reminder", json!("1440"))?;
    Ok(())
}

/// Each occurrence of a repeating event is reminded once, however often
/// the job runs. A sealed event's reminder carries none of its text, and a
/// member with reminders off gets none. The start is worded in the
/// workspace's time format.
fn event_reminders(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    kim.patch("/me", json!({ "preferences": { "time_format": "12h" } }))?
        .ok()?;
    let lee = second_member(env, &kim)?;
    lee.patch("/me", json!({ "preferences": { "event_reminder": "off" } }))?
        .ok()?;
    let starts = now() + TimeDelta::minutes(4);
    event(
        env,
        kim.account_id,
        "Walk",
        starts - TimeDelta::days(2),
        false,
        Some("daily"),
    )?;
    event(env, kim.account_id, "Therapy", starts, true, None)?;
    run_job(env, REMINDERS, json!({}))?;
    run_job(env, REMINDERS, json!({}))?;
    let body = json!(format!("Starts at {}", starts.format("%-I:%M %P")));
    let mut got = listed(&kim, "event_reminder")?;
    got.sort_by_key(|n| n[0].to_string());
    let expected = vec![json!(["Event", body, false]), json!(["Walk", body, false])];
    if got != expected {
        return Err(format!("Kim got {got:?}"));
    }
    // Each names its occurrence's start, not the first one's.
    let list = kim.get("/notifications")?;
    for at in 0..expected.len() {
        let sent = list.at(&format!("/{at}/data/starts_at"));
        let sent = sent.as_str().unwrap_or_default();
        let sent = chrono::DateTime::parse_from_rfc3339(sent)
            .map_err(|e| format!("starts_at {sent:?}: {e}"))?
            .naive_utc();
        if (sent - starts).abs() >= TimeDelta::seconds(1) {
            return Err(format!("starts_at is {sent}, not {starts}"));
        }
    }
    if !listed(&lee, "event_reminder")?.is_empty() {
        return Err("Lee turned event reminders off but got one".into());
    }
    Ok(())
}
