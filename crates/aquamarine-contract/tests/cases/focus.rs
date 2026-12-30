//! /focus_sessions and /notifications.
use aquamarine_contract::{Env, Outcome, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Case, case, meanwhile, run_job, today};

pub const CASES: &[Case] = &[
    case("focus/create-update-finish", focus),
    case("focus/one-running-and-clamped", focus_running),
    case("focus/block-under-way", focus_block),
    case("focus/auto-extend-applies-once", focus_extend_once),
    case("focus/stretch-sent-again", stretch_again),
    case("focus/auto-extend-while-closed", focus_extend_closed),
    case("focus/offline-times", focus_offline),
    case("focus/notifications", notifications),
    case("focus/notifications-per-member", notifications_per_member),
    case("focus/finished-webhook", finished_webhook),
    case("focus/finished-meanwhile", finished_meanwhile),
    case("focus/paused-meanwhile", paused_meanwhile),
];

/// Ending a session sends one signed focus_session.finished carrying the
/// session as GET /focus_sessions/:id shows it; later saves send none.
fn finished_webhook(env: &Env) -> Outcome {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    let deliveries = Arc::new(Mutex::new(Vec::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let port = super::ai::free_port()?;
    let listener = super::settings::listen(port, deliveries.clone(), stop.clone())?;
    let result = (|| {
        let ws = env.workspace()?;
        let hook = ws.made(
            "POST",
            "/settings/webhooks",
            json!({ "url": format!("http://127.0.0.1:{port}/hook"), "events": ["focus_session.finished", "task.created"] }),
        )?;
        let secret = hook["secret"].as_str().ok_or("no secret")?.to_string();
        let hook = aquamarine_contract::id_of(&hook)?;
        let id = ws.create("/focus_sessions", json!({ "planned_minutes": 25 }))?;
        ws.patch(&format!("/focus_sessions/{id}"), json!({ "delta": 5 }))?
            .ok()?;
        ws.post(
            &format!("/focus_sessions/{id}/finish"),
            json!({ "outcome": "finished" }),
        )?
        .ok()?;
        ws.patch(
            &format!("/focus_sessions/{id}"),
            json!({ "auto_extend": true }),
        )?
        .ok()?;
        let shown = ws.get(&format!("/focus_sessions/{id}"))?;
        // A later event: once it is here and no delivery is queued, a wrong
        // second one of the session would be here too.
        ws.create("/tasks", json!({ "title": "Read" }))?;
        let last =
            |d: &super::settings::Delivery| d.header("x-aquamarine-event") == Some("task.created");
        let deadline = Instant::now() + Duration::from_secs(30);
        while !deliveries.lock().unwrap().iter().any(last) {
            if Instant::now() > deadline {
                return Err("the task's delivery did not come".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        super::workspace::wait_for_jobs(env, "args ->> 'webhook_id' = $1", &hook)?;
        let deliveries = deliveries.lock().unwrap();
        let finished: Vec<_> = deliveries.iter().filter(|d| !last(d)).collect();
        let [delivery] = finished.as_slice() else {
            return Err(format!("{} deliveries, not 1", finished.len()));
        };
        if delivery.header("x-aquamarine-event") != Some("focus_session.finished") {
            return Err(format!(
                "event: {:?}",
                delivery.header("x-aquamarine-event")
            ));
        }
        if !delivery.signed_with(&secret) {
            return Err("the signature does not match the body".into());
        }
        let payload: serde_json::Value =
            serde_json::from_str(&delivery.body).map_err(|e| format!("payload: {e}"))?;
        let record = &payload["record"];
        let pairs = [
            (&payload["event"], json!("focus_session.finished")),
            (&payload["record_type"], json!("FocusSession")),
            (&payload["record_id"], json!(id)),
            (&record["id"], json!(id)),
            (&record["outcome"], json!("finished")),
            (&record["planned_minutes"], json!(30)),
            (&record["ended_at"], shown.at("/ended_at").clone()),
        ];
        for (got, want) in pairs {
            if *got != want {
                return Err(format!("{got} is not {want}"));
            }
        }
        let keys = |v: &serde_json::Value| {
            let mut keys: Vec<String> = v
                .as_object()
                .map(|o| o.keys().cloned().collect())
                .unwrap_or_default();
            keys.sort();
            keys
        };
        if keys(record) != keys(&shown.body) {
            return Err(format!("record keys: {:?}", keys(record)));
        }
        Ok(())
    })();
    stop.store(true, Ordering::Relaxed);
    let _ = listener.join();
    result
}

fn between(from: &serde_json::Value, to: &serde_json::Value) -> Result<chrono::TimeDelta, String> {
    let at = |v: &serde_json::Value| {
        v.as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .ok_or_else(|| format!("not a time: {v}"))
    };
    Ok(at(to)? - at(from)?)
}

/// A session finished with "done" while another member renames its task:
/// the task is done and keeps the new title.
fn finished_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = ws.create("/tasks", json!({ "title": "Write" }))?;
    let started = ws.post("/focus_sessions", json!({ "task_id": task }))?;
    let id = aquamarine_contract::id_of(&started.body)?;
    meanwhile(
        env,
        "tasks",
        &task,
        "UPDATE tasks SET title = 'Write the intro' WHERE id = $1",
        || {
            ws.post(
                &format!("/focus_sessions/{id}/finish"),
                json!({ "outcome": "finished", "then": "done" }),
            )
        },
    )?
    .ok()?;
    let now = ws.get(&format!("/tasks/{task}"))?;
    now.same("/title", json!("Write the intro"))?;
    now.same("/status", json!("done"))
}

/// Starting a session on a paused task while another member renames it, and
/// pausing it again at the finish while they rename it once more: the task
/// keeps each new title.
fn paused_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = ws.create("/tasks", json!({ "title": "Read" }))?;
    ws.post(&format!("/tasks/{task}/pause"), json!({}))?.ok()?;
    let started = meanwhile(
        env,
        "tasks",
        &task,
        "UPDATE tasks SET title = 'Read chapter one' WHERE id = $1",
        || ws.post("/focus_sessions", json!({ "task_id": task })),
    )?;
    started.status(201)?;
    let id = aquamarine_contract::id_of(&started.body)?;
    let now = ws.get(&format!("/tasks/{task}"))?;
    now.same("/title", json!("Read chapter one"))?;
    now.same("/paused_at", Value::Null)?;

    meanwhile(
        env,
        "tasks",
        &task,
        "UPDATE tasks SET title = 'Read chapter two' WHERE id = $1",
        || {
            ws.post(
                &format!("/focus_sessions/{id}/finish"),
                json!({ "outcome": "stopped", "then": "pause" }),
            )
        },
    )?
    .ok()?;
    let now = ws.get(&format!("/tasks/{task}"))?;
    now.same("/title", json!("Read chapter two"))?;
    if now.at("/paused_at").is_null() {
        return Err("the task was not paused".into());
    }
    Ok(())
}

fn focus_running(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Write", "duration_minutes": 30 }),
    )?;
    let first = ws.post("/focus_sessions", json!({ "task_id": task }))?;
    first.status(201)?;
    first.same("/planned_minutes", json!(30))?;
    first.same("/task_title", json!("Write"))?;
    let id = aquamarine_contract::id_of(&first.body)?;
    let again = ws.post("/focus_sessions", json!({ "planned_minutes": 10 }))?;
    again.status(200)?;
    again.same("/id", json!(id))?;

    let path = format!("/focus_sessions/{id}");
    ws.put(&path, json!({ "delta": 5 }))?
        .same("/planned_minutes", json!(35))?;
    ws.patch(&path, json!({ "delta": -300 }))?
        .same("/planned_minutes", json!(1))?;
    ws.post(
        &format!("{path}/finish"),
        json!({ "outcome": "finished", "then": "done" }),
    )?
    .same("/outcome", json!("finished"))?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/status", json!("done"))?;

    let second = ws.post("/focus_sessions", json!({ "planned_minutes": 500 }))?;
    second.status(201)?;
    second.same("/planned_minutes", json!(240))?;
    second.same("/task_id", json!(null))?;
    let second = aquamarine_contract::id_of(&second.body)?;
    let index = ws.get("/focus_sessions")?;
    if index.pluck("", "id") != vec![json!(second), json!(id)] {
        return Err(format!("sessions: {:?}", index.pluck("", "id")));
    }
    Ok(())
}

fn focus_block(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let started = (chrono::Utc::now() - chrono::TimeDelta::minutes(20))
        .format("%Y-%m-%dT%H:%M:00Z")
        .to_string();
    let task = ws.create(
        "/tasks",
        json!({ "title": "Draft", "scheduled_at": started, "duration_minutes": 60 }),
    )?;
    let near = |value: &serde_json::Value, target: i64| {
        value.as_i64().is_some_and(|v| (v - target).abs() <= 1)
    };
    let created = ws.post("/focus_sessions", json!({ "task_id": task }))?;
    if !near(created.at("/planned_minutes"), 40) {
        return Err(format!(
            "the session should end with the block: {}",
            created.at("/planned_minutes")
        ));
    }
    let id = aquamarine_contract::id_of(&created.body)?;
    let stretched = ws.patch(
        &format!("/focus_sessions/{id}"),
        json!({ "delta": 15, "auto_extend": true }),
    )?;
    stretched.same("/auto_extend", json!(true))?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/duration_minutes", json!(75))?;

    ws.post(
        &format!("/focus_sessions/{id}/finish"),
        json!({ "outcome": "finished", "then": "done_now" }),
    )?
    .ok()?;
    let done = ws.get(&format!("/tasks/{task}"))?;
    done.same("/status", json!("done"))?;
    if !near(done.at("/duration_minutes"), 20) {
        return Err(format!(
            "the block should end at completion: {}",
            done.at("/duration_minutes")
        ));
    }
    Ok(())
}

/// Two devices auto-extending the same end: the second request finds the
/// session already extended and changes neither it nor the task's block.
fn focus_extend_once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let started = (chrono::Utc::now() - chrono::TimeDelta::minutes(20))
        .format("%Y-%m-%dT%H:%M:00Z")
        .to_string();
    let task = ws.create(
        "/tasks",
        json!({ "title": "Draft", "scheduled_at": started, "duration_minutes": 60 }),
    )?;
    let created = ws.post("/focus_sessions", json!({ "task_id": task }))?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let planned = created
        .at("/planned_minutes")
        .as_i64()
        .ok_or("no planned minutes")?;
    let path = format!("/focus_sessions/{id}");
    let extend = json!({ "delta": 15, "if_planned_minutes": planned });
    ws.patch(&path, extend.clone())?
        .same("/planned_minutes", json!(planned + 15))?;
    ws.patch(&path, extend)?
        .same("/planned_minutes", json!(planned + 15))?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/duration_minutes", json!(75))
}

/// A stretch whose answer was lost is sent again, after another device
/// stretched the session as well: each adds its time once.
fn stretch_again(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let created = ws.post("/focus_sessions", json!({ "planned_minutes": 25 }))?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let path = format!("/focus_sessions/{id}");
    let lost = json!({ "delta": 15, "stretch_id": "0b5a3f0e-55a5-4a53-9a5c-0a4b1f0c7d11" });
    let other = json!({ "delta": 15, "stretch_id": "7c1d2e3f-8b9a-4c5d-8e6f-1a2b3c4d5e6f" });
    ws.patch(&path, lost.clone())?
        .same("/planned_minutes", json!(40))?;
    ws.patch(&path, other)?
        .same("/planned_minutes", json!(55))?;
    ws.patch(&path, lost)?.same("/planned_minutes", json!(55))
}

/// With no app open, the server adds 15 minutes at a time to a session
/// with auto-extend on whose time ran out, and stretches its task's block;
/// an app sending the same extension late adds nothing. A session without
/// auto-extend keeps its time.
fn focus_extend_closed(env: &Env) -> Outcome {
    let started = (chrono::Utc::now() - chrono::TimeDelta::minutes(40))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let ws = env.workspace()?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Draft", "scheduled_at": started, "duration_minutes": 25 }),
    )?;
    let created = ws.post(
        "/focus_sessions",
        json!({ "task_id": task, "planned_minutes": 25, "started_at": started }),
    )?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let path = format!("/focus_sessions/{id}");
    ws.patch(&path, json!({ "auto_extend": true }))?.ok()?;
    let plain = env.workspace()?;
    let other = plain.post(
        "/focus_sessions",
        json!({ "planned_minutes": 25, "started_at": started }),
    )?;
    let other = format!(
        "/focus_sessions/{}",
        aquamarine_contract::id_of(&other.body)?
    );

    run_job(env, "FocusExtendDueJob", json!({}))?;
    ws.get(&path)?.same("/planned_minutes", json!(55))?;
    ws.get(&format!("/tasks/{task}"))?
        .same("/duration_minutes", json!(55))?;
    plain.get(&other)?.same("/planned_minutes", json!(25))?;
    ws.patch(&path, json!({ "delta": 15, "if_planned_minutes": 25 }))?
        .same("/planned_minutes", json!(55))
}

fn focus_offline(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let started = (chrono::Utc::now() - chrono::TimeDelta::hours(2))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let created = ws.post(
        "/focus_sessions",
        json!({ "planned_minutes": 25, "started_at": started }),
    )?;
    created.status(201)?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let ended = (chrono::DateTime::parse_from_rfc3339(&started).map_err(|e| e.to_string())?
        + chrono::TimeDelta::minutes(25))
    .to_rfc3339();
    let finished = ws.post(
        &format!("/focus_sessions/{id}/finish"),
        json!({ "outcome": "finished", "ended_at": ended }),
    )?;
    if between(created.at("/started_at"), finished.at("/ended_at"))?
        != chrono::TimeDelta::minutes(25)
        || between(&json!(started), created.at("/started_at"))? != chrono::TimeDelta::zero()
    {
        return Err(format!(
            "times: {} to {}",
            created.at("/started_at"),
            finished.at("/ended_at")
        ));
    }

    let future = (chrono::Utc::now() + chrono::TimeDelta::days(1)).to_rfc3339();
    let next = ws.post("/focus_sessions", json!({ "started_at": future }))?;
    next.status(201)?;
    if between(
        next.at("/started_at"),
        &json!(chrono::Utc::now().to_rfc3339()),
    )? < chrono::TimeDelta::zero()
    {
        return Err(format!("started in the future: {}", next.at("/started_at")));
    }
    Ok(())
}

fn task(ws: &Workspace) -> Result<String, String> {
    ws.create(
        "/tasks",
        json!({ "title": "Plant tomatoes", "scheduled_at": format!("{}T09:00:00Z", today()), "duration_minutes": 45 }),
    )
}

fn focus(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = task(&ws)?;
    let created = ws.post(
        "/focus_sessions",
        json!({ "task_id": task, "planned_minutes": 25 }),
    )?;
    env.expect(&created, "focus_sessions_create")?;
    created.same("/task_id", json!(task))?;
    let id = aquamarine_contract::id_of(&created.body)?;
    let updated = ws.patch(
        &format!("/focus_sessions/{id}"),
        json!({ "delta": 5, "auto_extend": true }),
    )?;
    env.expect(&updated, "focus_sessions_update")?;
    updated.same("/planned_minutes", json!(30))?;
    let ended = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let finished = ws.post(
        &format!("/focus_sessions/{id}/finish"),
        json!({ "outcome": "finished", "then": "pause", "ended_at": ended }),
    )?;
    env.expect(&finished, "focus_sessions_finish")?;
    finished.same("/outcome", json!("finished"))?;
    let ended = finished.at("/ended_at").clone();
    ws.get(&format!("/tasks/{task}"))?
        .same("/paused_at", ended.clone())?;

    // Paused on a device that didn't know the session had ended.
    ws.post(&format!("/tasks/{task}/resume"), json!({}))?.ok()?;
    ws.post(
        &format!("/focus_sessions/{id}/finish"),
        json!({ "outcome": "stopped", "then": "pause", "ended_at": chrono::Utc::now().to_rfc3339() }),
    )?
    .same("/ended_at", ended.clone())?;
    ws.get(&format!("/tasks/{task}"))?.same("/paused_at", ended)
}

fn notify(ws: &Workspace, kind: &str, title: &str, body: Option<&str>) -> Result<Uuid, String> {
    notify_member(ws, None, kind, title, body)
}

/// A notification for `user`, or for every member without one.
fn notify_member(
    ws: &Workspace,
    user: Option<Uuid>,
    kind: &str,
    title: &str,
    body: Option<&str>,
) -> Result<Uuid, String> {
    ws.env.insert(
        sqlx::query("INSERT INTO notifications (account_id, user_id, kind, title, body, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, now(), now()) RETURNING id")
            .bind(ws.account_id)
            .bind(user)
            .bind(kind.to_string())
            .bind(title.to_string())
            .bind(body.map(str::to_string)),
    )
}

/// Each member reads a shared notification for themselves, and sees only
/// the notifications meant for them.
fn notifications_per_member(env: &Env) -> Outcome {
    let kim = env.workspace()?;
    let (identity, user, email, token) = env.identity("lee", Some("Lee"))?;
    let user = user.ok_or("no user")?;
    env.member(kim.account_id, user, 0)?;
    let lee = Workspace {
        env,
        account_id: kim.account_id,
        identity_id: identity,
        user_id: user,
        email,
        token,
    };
    let shared = notify(&kim, "sync_error", "Todoist sync failed", None)?;
    let only_lee = notify_member(
        &kim,
        Some(user),
        "routine_due",
        "Evening review is due",
        None,
    )?;
    let unread = |ws: &Workspace| -> Result<usize, String> {
        let list = ws.get("/notifications")?;
        Ok(list
            .pluck("", "read_at")
            .iter()
            .filter(|v| v.is_null())
            .count())
    };
    if unread(&kim)? != 1 || unread(&lee)? != 2 {
        return Err("each member should see the shared one, and Lee her own".into());
    }
    kim.patch(&format!("/notifications/{shared}"), json!({ "read": true }))?
        .ok()?;
    if unread(&kim)? != 0 || unread(&lee)? != 2 {
        return Err("Kim's read changed Lee's unread count".into());
    }
    // The change feed shows each member their own read state.
    let feed_record = |ws: &Workspace, id: Uuid| -> Result<Value, String> {
        let feed = ws.get("/changes?since=0")?;
        feed.at("/changes")
            .as_array()
            .and_then(|all| {
                all.iter()
                    .rev()
                    .find(|c| c["record_id"] == json!(id.to_string()))
            })
            .map(|c| c["record"].clone())
            .ok_or_else(|| format!("no change for notification {id}"))
    };
    if !feed_record(&lee, shared)?["read_at"].is_null() {
        return Err("Lee's change feed shows Kim's read".into());
    }
    kim.patch(
        &format!("/notifications/{only_lee}"),
        json!({ "read": true }),
    )?
    .refused(404, "not found")?;
    lee.post("/notifications/read_all", json!({}))?.ok()?;
    if unread(&lee)? != 0 {
        return Err("read_all left one of Lee's unread".into());
    }
    if !feed_record(&kim, only_lee)?.is_null() {
        return Err("Kim's change feed shows Lee's own notification".into());
    }
    kim.put(
        &format!("/notifications/{shared}"),
        json!({ "read": false }),
    )?
    .ok()?;
    if unread(&kim)? != 1 || unread(&lee)? != 0 {
        return Err("Kim marking it unread changed Lee's".into());
    }
    Ok(())
}

fn notifications(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    notify(&ws, "routine_due", "Plant tomatoes is due", None)?;
    let report = notify(
        &ws,
        "sync_error",
        "Calendar sync failed",
        Some("Sign in again"),
    )?;
    let index = ws.get("/notifications")?;
    env.expect(&index, "notifications_index")?;
    if index.at("").as_array().map(Vec::len) != Some(2) {
        return Err(format!("notifications: {:?}", index.pluck("", "title")));
    }
    let read = ws.patch(&format!("/notifications/{report}"), json!({ "read": true }))?;
    env.expect(&read, "notifications_update")?;
    if read.at("/read_at").is_null() {
        return Err("marking read left read_at empty".into());
    }
    // Unread first, even when the read one is newer.
    ws.get("/notifications")?
        .same("/0/title", json!("Plant tomatoes is due"))?;
    ws.put(
        &format!("/notifications/{report}"),
        json!({ "read": false }),
    )?
    .same("/read_at", json!(null))?;
    ws.patch(&format!("/notifications/{report}"), json!({}))?
        .ok()?;
    let all = ws.post("/notifications/read_all", json!({}))?;
    env.expect(&all, "notifications_read_all")?;
    if all.pluck("", "read_at").iter().any(|v| v.is_null()) {
        return Err("read_all left a notification unread".into());
    }
    Ok(())
}
