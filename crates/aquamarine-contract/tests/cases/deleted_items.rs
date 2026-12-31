//! A deleted task or event comes back from Activity for 30 days
//! (`src/routes/deleted_items.rs`), and shows nowhere until then.
use aquamarine_contract::{Body, Env, Outcome, Resp, Workspace};
use serde_json::{Value, json};
use uuid::Uuid;

use super::keys::{encrypt_core, encrypt_pages};
use super::{Case, case, run_job};

pub const CASES: &[Case] = &[
    case("deleted/a-task-comes-back-whole", task_whole),
    case("deleted/a-series-comes-back-whole", series_whole),
    case("deleted/shows-only-in-activity", only_in_activity),
    case("deleted/only-who-can-delete-restores", rights),
    case("deleted/what-is-gone-is-left-out", gone_meanwhile),
    case("deleted/comes-back-once", once),
    case("deleted/kept-while-its-id-is-taken", id_taken),
    case("deleted/a-collection-comes-back", collection),
    case("deleted/encryption-drops-what-was-kept", encrypted),
    case("deleted/erased-after-30-days", erased),
];

/// All that is stored of the workspace's tasks and events, without the times
/// of their last save.
fn stored(ws: &Workspace) -> Result<Value, String> {
    ws.env.scalar(
        sqlx::query_scalar(
            "SELECT jsonb_build_object( \
             'tasks', (SELECT jsonb_agg(to_jsonb(t) - 'updated_at' ORDER BY id) FROM tasks t WHERE account_id = $1), \
             'events', (SELECT jsonb_agg(to_jsonb(e) - 'updated_at' ORDER BY id) FROM calendar_events e WHERE account_id = $1), \
             'taggings', (SELECT jsonb_agg(to_jsonb(g) ORDER BY id) FROM taggings g WHERE account_id = $1), \
             'focus', (SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM focus_sessions f WHERE account_id = $1), \
             'follow_ups', (SELECT jsonb_agg(to_jsonb(f) ORDER BY id) FROM follow_ups f WHERE account_id = $1), \
             'ink', (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM ink i WHERE account_id = $1))",
        )
        .bind(ws.account_id),
    )
}

fn same(ws: &Workspace, before: &Value) -> Outcome {
    let after = stored(ws)?;
    for (part, was) in before.as_object().into_iter().flatten() {
        if after[part] != *was {
            return Err(format!("{part} came back as {} from {was}", after[part]));
        }
    }
    Ok(())
}

fn kept(ws: &Workspace) -> Result<i64, String> {
    ws.env.scalar(
        sqlx::query_scalar("SELECT count(*) FROM deleted_items WHERE account_id = $1")
            .bind(ws.account_id),
    )
}

fn restore(ws: &Workspace, kind: &str, id: &str) -> Result<Resp, String> {
    ws.post(&format!("/{kind}/{id}/restore"), json!({}))
}

fn ink(ws: &Workspace, kind: &str, id: &str, field: &str) -> Outcome {
    let anchor = json!({ "quote": "beans", "prefix": "Grow ", "suffix": " in spring", "start": 5 });
    let data = json!({ "v": 1, "mode": "text", "anchor": anchor, "strokes": "AQABAgA=", "size": 0.125, "color": null });
    ws.create(
        "/ink",
        json!({ "target_kind": kind, "target_id": id, "field": field, "data": data }),
    )
    .map(|_| ())
}

fn event(ws: &Workspace, fields: Value) -> Result<String, String> {
    let mut body = json!({ "title": "Swim", "starts_at": "2027-03-01T09:00:00Z", "ends_at": "2027-03-01T10:00:00Z" });
    for (key, value) in fields.as_object().into_iter().flatten() {
        body[key] = value.clone();
    }
    ws.create("/calendar_events", body)
}

fn task_whole(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let project = ws.create("/projects", json!({ "name": "Garden" }))?;
    let page = ws.create("/pages", json!({ "title": "Plan", "body": "Plan" }))?;
    let first = ws.create("/tasks", json!({ "title": "Buy seeds" }))?;
    let id = ws.create(
        "/tasks",
        json!({
            "title": "Plant beans", "notes": "Grow beans in spring", "project_id": project,
            "page_id": page, "tags": ["garden", "spring"], "priority": 2, "due_on": "2027-03-01",
            "scheduled_at": "2027-03-01T09:00:00Z", "duration_minutes": 45, "recurrence": "weekly",
            "reminder_minutes": 10, "blocked_by": [first], "location": "Shed",
            "record_refs": ["people/7b0c1d5e-0000-4000-8000-000000000001"],
        }),
    )?;
    ws.create(
        "/tasks",
        json!({ "title": "Dig", "parent_id": id, "tags": ["garden"] }),
    )?;
    ws.create("/tasks", json!({ "title": "Water", "parent_id": id }))?;
    ws.create("/tasks", json!({ "title": "Harvest", "blocked_by": [id] }))?;
    ink(&ws, "task", &id, "notes")?;
    let block = event(&ws, json!({ "title": "Planting", "tags": ["garden"] }))?;
    for sql in [
        "UPDATE calendar_events SET task_id = $1 WHERE id = $2",
        "INSERT INTO focus_sessions (account_id, task_id, started_at, ended_at, created_at, updated_at) \
         SELECT account_id, $1, now(), now(), now(), now() FROM calendar_events WHERE id = $2",
    ] {
        let ids = [&id, &block].map(|id| Uuid::parse_str(id).expect("an id"));
        env.exec(sqlx::query(sql).bind(ids[0]).bind(ids[1]))?;
    }
    env.exec(
        sqlx::query(
            "INSERT INTO follow_ups (account_id, user_id, task_id, person_ref, text, created_at) \
             VALUES ($1, $2, $3::uuid, 'people/1', 'Any news on the beans?', now())",
        )
        .bind(ws.account_id)
        .bind(ws.user_id)
        .bind(id.clone()),
    )?;
    let before = stored(&ws)?;
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    let line = ws.get("/activity")?;
    line.same("/receipts/0/restore/0/record_id", json!(id))?;
    line.same("/receipts/0/restore/0/title", json!("Plant beans"))?;
    restore(&ws, "tasks", &id)?.status(204)?;
    same(&ws, &before)?;
    if kept(&ws)? != 0 {
        return Err("what came back is still kept".into());
    }
    let feed = ws.get(&format!("/activity?record_type=Task&record_id={id}"))?;
    if feed.body["receipts"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|r| r.get("restore").is_some())
    {
        return Err(format!("offered again: {}", feed.body));
    }
    Ok(())
}

fn series_whole(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = event(
        &ws,
        json!({ "recurrence": "weekly", "excluded_dates": ["2027-03-08"], "tags": ["sport"],
            "description": "Bring goggles", "location": "Pool", "timezone": "Australia/Sydney" }),
    )?;
    event(
        &ws,
        json!({ "title": "Swim far", "series_id": id, "original_date": "2027-03-15",
            "starts_at": "2027-03-15T12:00:00Z", "ends_at": "2027-03-15T13:00:00Z", "tags": ["sport"] }),
    )?;
    ink(&ws, "event", &id, "description")?;
    let before = stored(&ws)?;
    ws.delete(&format!("/calendar_events/{id}"))?.status(204)?;
    ws.get("/activity")?
        .same("/receipts/0/restore/0/title", json!("Swim"))?;
    restore(&ws, "calendar_events", &id)?.status(204)?;
    same(&ws, &before)
}

fn only_in_activity(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Zebra crossing", "due_on": "2027-03-01", "tags": ["zebra"] }),
    )?;
    let swim = event(&ws, json!({ "title": "Zebra talk" }))?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    ws.delete(&format!("/calendar_events/{swim}"))?
        .status(204)?;
    let token = ws.create_token(json!({ "name": "Script" }))?;
    let outside = |path: &str| env.call("GET", path, Some(&token), Some(&ws.account()), Body::None);
    for path in [
        "/tasks",
        "/calendar_events?tag=zebra",
        "/calendar?from=2027-02-28&to=2027-03-02",
        "/today",
        "/settings/export.json",
        "/activity",
        "/activity?q=zebra",
    ] {
        let resp = outside(path)?;
        resp.ok()?;
        let body = resp.body.to_string();
        // The tag stays the workspace's.
        if body.contains("Zebra") || body.contains("\"restore\"") {
            return Err(format!("{path} answered {body}"));
        }
    }
    let listed = super::mcp::rpc(
        &ws,
        &token,
        "tools/call",
        json!({ "name": "activity_list", "arguments": {} }),
    )?;
    if listed.body.to_string().contains("Zebra") {
        return Err(format!("activity_list answered {}", listed.body));
    }
    let stored: String = env.scalar(
        sqlx::query_scalar(
            "SELECT string_agg(d::text, '') FROM deleted_items d WHERE account_id = $1",
        )
        .bind(ws.account_id),
    )?;
    if stored.contains("Zebra") {
        return Err("kept in plain text".into());
    }
    let found = ws.get("/activity?q=zebra")?;
    found.same("/receipts/0/restore/0/record_id", json!(swim))?;
    found.same("/receipts/1/restore/0/record_id", json!(task))
}

fn rights(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let task = ws.create("/tasks", json!({ "title": "Mine" }))?;
    let swim = event(&ws, json!({}))?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    ws.delete(&format!("/calendar_events/{swim}"))?
        .status(204)?;
    let paths = [
        (format!("/tasks/{task}/restore"), "write:calendar"),
        (format!("/calendar_events/{swim}/restore"), "write:tasks"),
    ];
    for (path, wrong) in &paths {
        other.post(path, json!({}))?.status(404)?;
        let token = ws.scoped(&["read:tasks", "read:calendar", wrong])?;
        env.call("POST", path, Some(&token), Some(&ws.account()), Body::None)?
            .status(403)?;
        env.call(
            "POST",
            path,
            Some(&ws.token),
            Some(&other.account()),
            Body::None,
        )?
        .status(404)?;
    }
    // The id of one kind names nothing of the other.
    restore(&ws, "tasks", &swim)?.status(404)?;
    // A calendar's event is deleted there.
    let pulled = event(&ws, json!({}))?;
    env.exec(
        sqlx::query("UPDATE calendar_events SET source = 'google' WHERE id = $1")
            .bind(Uuid::parse_str(&pulled).map_err(|e| e.to_string())?),
    )?;
    ws.delete(&format!("/calendar_events/{pulled}"))?
        .status(204)?;
    if kept(&ws)? != 2 {
        return Err("kept an event of a connected calendar".into());
    }
    restore(&ws, "tasks", &task)?.status(204)?;
    restore(&ws, "calendar_events", &swim)?.status(204)
}

fn gone_meanwhile(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let project = ws.create("/projects", json!({ "name": "Garden" }))?;
    let parent = ws.create("/tasks", json!({ "title": "Garden" }))?;
    let blocker = ws.create("/tasks", json!({ "title": "Buy" }))?;
    let sub = ws.create(
        "/tasks",
        json!({ "title": "Dig", "parent_id": parent, "project_id": project, "tags": ["soil"], "blocked_by": [blocker] }),
    )?;
    let waits = ws.create("/tasks", json!({ "title": "Sow", "blocked_by": [sub] }))?;
    ws.delete(&format!("/tasks/{sub}"))?.status(204)?;
    // What it waited for waits for what waited for it.
    ws.patch(
        &format!("/tasks/{blocker}"),
        json!({ "blocked_by": [waits] }),
    )?
    .ok()?;
    ws.delete(&format!("/tasks/{parent}"))?.status(204)?;
    ws.delete(&format!("/projects/{project}"))?.status(204)?;
    env.exec(sqlx::query("DELETE FROM tags WHERE account_id = $1").bind(ws.account_id))?;
    restore(&ws, "tasks", &sub)?.same("/left_out", json!(["parent_id", "project_id", "tags"]))?;
    let back = ws.get(&format!("/tasks/{sub}"))?;
    back.same("/title", json!("Dig"))?;
    back.same("/parent_id", Value::Null)?;
    back.same("/project_id", Value::Null)?;
    back.same("/tags", json!([]))?;
    back.same("/blocked_by", json!([blocker]))?;
    ws.get(&format!("/tasks/{waits}"))?
        .same("/blocked_by", json!([]))?;
    // The parent comes back without the subtask that was deleted before it.
    restore(&ws, "tasks", &parent)?.status(204)?;

    let series = event(&ws, json!({ "recurrence": "weekly" }))?;
    let moved = json!({ "title": "Swim far", "series_id": series, "original_date": "2027-03-08" });
    let first = event(&ws, moved.clone())?;
    ws.delete(&format!("/calendar_events/{first}"))?
        .status(204)?;
    event(&ws, moved)?;
    restore(&ws, "calendar_events", &first)?.same("/left_out", json!(["series_id"]))?;
    ws.get(&format!("/calendar_events/{first}"))?
        .same("/series_id", Value::Null)
}

fn once(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let id = ws.create("/tasks", json!({ "title": "Call" }))?;
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    // Another device brought it back already.
    restore(&ws, "tasks", &id)?.status(204)?;
    restore(&ws, "tasks", &id)?.status(204)?;
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    // Undo in the app makes it again from its own copy.
    ws.create("/tasks", json!({ "title": "Call", "made_from": [id] }))?;
    restore(&ws, "tasks", &id)?.refused(404, "This can't be brought back any more.")?;
    // One made again without its subtask still offers it.
    let id = ws.create("/tasks", json!({ "title": "Move" }))?;
    ws.create("/tasks", json!({ "title": "Pack", "parent_id": id }))?;
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    ws.create("/tasks", json!({ "title": "Move", "made_from": [id] }))?;
    restore(&ws, "tasks", &id)?.status(204)
}

/// Another workspace's new record can have the id by then.
fn id_taken(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let other = env.workspace()?;
    let id = ws.create("/tasks", json!({ "title": "Call" }))?;
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    other.create("/tasks", json!({ "id": id, "title": "Theirs" }))?;
    restore(&ws, "tasks", &id)?.status(409)?;
    if kept(&ws)? != 1 {
        return Err("no longer kept".into());
    }
    other.delete(&format!("/tasks/{id}"))?.status(204)?;
    restore(&ws, "tasks", &id)?.status(204)?;
    ws.get(&format!("/tasks/{id}"))?
        .same("/title", json!("Call"))?;
    // Each has what it deleted itself.
    ws.delete(&format!("/tasks/{id}"))?.status(204)?;
    restore(&other, "tasks", &id)?.status(204)?;
    other
        .get(&format!("/tasks/{id}"))?
        .same("/title", json!("Theirs"))
}

fn collection(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let body = json!({ "name": "Lent books", "singular": "book",
        "fields": [{ "name": "Book", "type": "text" }], "records": [["Dune"]] });
    let id = ws.create("/collections", body)?;
    ws.delete(&format!("/collections/{id}"))?.status(204)?;
    let line = ws.get("/activity?q=lent")?;
    line.same("/receipts/0/restore/0/record_type", json!("Collection"))?;
    line.same("/receipts/0/restore/0/extension_id", json!(id))?;
    line.same("/receipts/0/restore/0/title", json!("Lent books"))?;
    // Who can't put it back hears neither its name nor the offer.
    let (_, user, _, member) = env.identity("lee", Some("Lee"))?;
    env.member(ws.account_id, user.ok_or("no user")?, 0)?;
    let script = ws.create_token(json!({ "name": "Script" }))?;
    for token in [&member, &script] {
        let get = |path| env.call("GET", path, Some(token), Some(&ws.account()), Body::None);
        let seen = get("/activity")?;
        seen.same("/receipts/0/items/0/record_type", json!("Collection"))?;
        let found = get("/activity?q=lent")?;
        for body in [seen.body.to_string(), found.body.to_string()] {
            if body.contains("Lent") || body.contains("\"restore\"") {
                return Err(format!("answered {body}"));
            }
        }
    }
    ws.post(&format!("/collections/{id}/restore"), json!({}))?
        .ok()?;
    ws.get(&format!("/extensions/{id}/records/records"))?
        .same("/0/data/title", json!("Dune"))?;
    let back = ws.get("/activity")?;
    back.same("/receipts/0/items/0/present", json!(true))?;
    back.same("/receipts/0/items/0/extension_id", json!(id))?;
    back.same("/receipts/0/restore", Value::Null)
}

fn encrypted(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let alone = event(&ws, json!({}))?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Plant", "notes": "Grow beans in spring" }),
    )?;
    ink(&ws, "task", &task, "notes")?;
    let block = event(&ws, json!({ "title": "Planting" }))?;
    env.exec(
        sqlx::query("UPDATE calendar_events SET task_id = $1::uuid WHERE id = $2::uuid")
            .bind(task.clone())
            .bind(block.clone()),
    )?;
    ws.delete(&format!("/calendar_events/{alone}"))?
        .status(204)?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    encrypt_core(env, &ws, "calendar_events")?;
    restore(&ws, "calendar_events", &alone)?.status(404)?;
    if kept(&ws)? != 1 {
        return Err("the task is no longer kept".into());
    }
    restore(&ws, "tasks", &task)?.same("/left_out", json!(["calendar_events"]))?;
    let after = stored(&ws)?;
    if !after["events"].is_null() || after["ink"].as_array().map(Vec::len) != Some(1) {
        return Err(format!("came back as {after}"));
    }

    let ws = env.workspace()?;
    let task = ws.create(
        "/tasks",
        json!({ "title": "Plant", "notes": "Grow beans in spring" }),
    )?;
    ink(&ws, "task", &task, "notes")?;
    ws.delete(&format!("/tasks/{task}"))?.status(204)?;
    encrypt_pages(env, &ws)?;
    restore(&ws, "tasks", &task)?.same("/left_out", json!(["handwriting"]))?;
    let after = stored(&ws)?;
    if !after["ink"].is_null() {
        return Err(format!("came back as {after}"));
    }
    Ok(())
}

fn erased(env: &Env) -> Outcome {
    let ws = env.workspace()?;
    let [old, new] = ["Old", "New"].map(|title| {
        let id = ws.create("/tasks", json!({ "title": title }))?;
        ws.delete(&format!("/tasks/{id}"))?.status(204)?;
        Ok::<_, String>(id)
    });
    let (old, new) = (old?, new?);
    for (id, days) in [(&old, 31), (&new, 29)] {
        env.exec(
            sqlx::query(
                "UPDATE deleted_items SET deleted_at = deleted_at - make_interval(days => $2) \
                 WHERE id = $1::uuid",
            )
            .bind(id.clone())
            .bind(days),
        )?;
    }
    run_job(env, "SessionCleanupJob", json!({}))?;
    restore(&ws, "tasks", &old)?.status(404)?;
    if kept(&ws)? != 1 {
        return Err("the one of 29 days is gone".into());
    }
    let last = env.account("Second", ws.user_id)?;
    ws.call("DELETE", &format!("/accounts/{}", ws.account()), Body::None)?
        .ok()?;
    let left: i64 = env.scalar(
        sqlx::query_scalar(
            "SELECT count(*) FROM deleted_items WHERE account_id <> $1 AND id = $2::uuid",
        )
        .bind(last)
        .bind(new),
    )?;
    if left != 0 {
        return Err("kept after its workspace was deleted".into());
    }
    Ok(())
}
